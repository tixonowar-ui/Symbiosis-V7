import type Database from 'better-sqlite3';
import type { JsonObject } from '@shared/wire-protocol.js';
import { admissionMechanicalSheetValue } from '@shared/campaign-admission-sheet.js';
import { admissionReviewStateValue } from '@shared/campaign-admission-review.js';
import type { AdmissionInventoryInstance } from './campaign-admission-decision.js';
import { readArchivedImportInTransaction } from './campaign-admission-import.js';
import {
  readActiveLocalGmContext,
  readCampaignCreationCursor,
  type GmRequestReviewScope,
} from './campaign-creation.js';
import { verifiedCampaignFinish } from './campaign-finish.js';
import type { ImportedClaim } from './gm-character-import.js';
import { readArchivedCampaignCharacterSource } from './local-character-post-save.js';
import { readArchivedSubmissionInTransaction } from './network-device-request.js';
import {
  networkApplicationStorage as s,
  type NetworkPreparedCandidate,
} from './network-local-application.js';

type Db = Database.Database;
type Row = Record<string, unknown>;
export interface FinishedArchiveScope extends GmRequestReviewScope {
  readonly archiveId: string;
  readonly masterAuthorityRevision: number;
}

/** Private input for host-side creation replay. Never part of the archive projection. */
export type FinishedCharacterProof =
  | {
      readonly kind: 'DEVICE_REQUEST';
      readonly ownerDeviceId: string;
      readonly candidate: NetworkPreparedCandidate;
    }
  | { readonly kind: 'MASTER_IMPORT'; readonly claim: ImportedClaim };

function archive(db: Db, value: FinishedArchiveScope) {
  const { ownerDeviceId, gmLocalContextId, campaignId } = value;
  s.owner(db, ownerDeviceId);
  const active = readActiveLocalGmContext(db, ownerDeviceId);
  if (
    active?.gmLocalContextId !== gmLocalContextId ||
    readCampaignCreationCursor(db, gmLocalContextId).kind !== 'MENU'
  )
    return s.fail('FOREIGN_OWNER');
  const scope = { ownerDeviceId, gmLocalContextId, campaignId };
  const saved = verifiedCampaignFinish(db, scope) ?? s.fail('NOT_FOUND');
  if (
    saved.receipt.archiveId !== value.archiveId ||
    saved.masterAuthorityRevision !== value.masterAuthorityRevision ||
    saved.masterProfileId !== active.masterProfileId ||
    saved.contextProjectionRevision >= active.projectionRevision
  )
    return s.fail('FOREIGN_OWNER');
  return { scope, saved };
}

/** Finish signs the exact checkpoint and the admission journals checked before
 * the terminal transition. Only an accepted ACTIVE result could become ARCHIVED. */
function copyAt(
  campaignId: string,
  campaignCharacterId: string,
  sourceUuid: string,
  payloadJson: string,
) {
  const raw = s.parseCanonicalObject(payloadJson);
  s.object(raw, [
    'schemaVersion',
    'campaignId',
    'campaignCharacterId',
    'admissionBatchId',
    'sourceUuid',
    'sourceSnapshotId',
    'sourceSnapshotChecksum',
    'proposalChecksum',
    'ownerDeviceId',
    'sheet',
    'inventoryInstances',
    'admission',
    ...(Object.hasOwn(raw, 'ownerProvenance')
      ? ['ownerProvenance', 'gmDecision']
      : ['reviewCopyId']),
  ]);
  const { sheet: rawSheet, inventoryInstances: instances, admission: result } = raw;
  const admission = s.object(result);
  const binding = s.object(admission['controllerBindingOrNull']);
  const sheet = admissionMechanicalSheetValue(rawSheet);
  const { identity, inventoryReview, massReview, moneyReview } = sheet;
  if (
    raw['schemaVersion'] !== 1 ||
    raw['campaignId'] !== campaignId ||
    raw['campaignCharacterId'] !== campaignCharacterId ||
    raw['sourceUuid'] !== sourceUuid ||
    admission['campaignCharacterId'] !== campaignCharacterId ||
    admission['lifecycleState'] !== 'ACTIVE' ||
    admission['occupiesCampaignPlace'] !== true ||
    binding['campaignCharacterId'] !== campaignCharacterId ||
    binding['deviceId'] !== raw['ownerDeviceId'] ||
    !s.same(admission['locationAssignmentOrNull'], sheet.locationAssignmentOrNull) ||
    massReview.decision !== 'APPROVED' ||
    massReview.massKg !== identity.massKg ||
    moneyReview.status !== 'FINAL' ||
    inventoryReview.status !== 'FINAL' ||
    inventoryReview.unresolvedSourceEntryIds.length !== 0 ||
    !Array.isArray(instances) ||
    instances.length !== inventoryReview.entries.length
  )
    return s.fail();
  const ids = new Set<string>();
  const unique = (value: unknown) => {
    const id = s.uuid(value);
    if (ids.has(id)) return s.fail();
    ids.add(id);
    return id;
  };
  const inventoryInstances = inventoryReview.entries.map<AdmissionInventoryInstance>((entry, i) => {
    const row = s.object(instances[i], ['instanceId', 'reviewItemId', 'weaponProfileOrNull']);
    const { reviewItemId, weaponProfileOrNull: profile } = entry;
    if (row['reviewItemId'] !== reviewItemId) return s.fail();
    const instanceId = unique(row['instanceId']);
    const stored = row['weaponProfileOrNull'];
    if (profile === null) {
      if (stored !== null) return s.fail();
      return { instanceId, reviewItemId, weaponProfileOrNull: null };
    }
    const bound = s.object(stored, ['profileId', 'version', 'profile']);
    if (bound['version'] !== 1 || !s.same(bound['profile'], profile)) return s.fail();
    return {
      instanceId,
      reviewItemId,
      weaponProfileOrNull: { profileId: unique(bound['profileId']), version: 1, profile },
    };
  });
  return {
    raw,
    admission,
    campaignCharacterId,
    sourceUuid,
    admissionBatchId: s.uuid(raw['admissionBatchId']),
    sourceSnapshotId: s.text(raw['sourceSnapshotId']),
    sourceChecksum: s.hash(raw['sourceSnapshotChecksum']),
    proposalChecksum: s.text(raw['proposalChecksum']),
    ownerDeviceId: s.uuid(raw['ownerDeviceId']),
    sheet,
    inventoryInstances,
  };
}
type Copy = ReturnType<typeof copyAt>;

function submission(db: Db, scope: GmRequestReviewScope, copy: Copy): FinishedCharacterProof {
  const { campaignId } = scope;
  const { campaignCharacterId, admissionBatchId, ownerDeviceId, raw, admission } = copy;
  const reviewCopyId = s.uuid(raw['reviewCopyId']);
  const published =
    s.at(db, 'campaign_admission_copy', 'campaign_character_id', campaignCharacterId) ?? s.fail();
  const { admission: _admission, ...original } = raw;
  if (
    published['campaign_id'] !== campaignId ||
    published['admission_batch_id'] !== admissionBatchId ||
    published['source_uuid'] !== copy.sourceUuid ||
    published['review_copy_id'] !== reviewCopyId ||
    !s.checkedEqual(published, original)
  )
    return s.fail();
  const batchRow =
    s.at(db, 'campaign_admission_batch', 'admission_batch_id', admissionBatchId) ?? s.fail();
  const batch = s.object(s.checked(batchRow));
  const initial = admissionReviewStateValue(batch['initialState']);
  const request = readArchivedSubmissionInTransaction(db, scope, initial.requestId);
  const index = initial.copies.findIndex((entry) => entry.reviewCopyId === reviewCopyId);
  const reviewed = initial.copies[index] ?? s.fail();
  const candidate = request.batch.candidates[index] ?? s.fail();
  const player =
    s.at(db, 'campaign_admission_player_decision', 'admission_batch_id', admissionBatchId) ??
    s.fail();
  const receipt = s.object(s.object(s.checked(player))['receipt']);
  const results = receipt['copies'];
  if (
    !s.same(batch['scope'], scope) ||
    batchRow['campaign_id'] !== campaignId ||
    batchRow['request_id'] !== initial.requestId ||
    initial.admissionBatchId !== admissionBatchId ||
    initial.copies.length !== request.batch.candidates.length ||
    batch['submittedBatchSha256'] !== request.batch.batchSha256 ||
    request.principal.peerIdentity.ownerDeviceId !== ownerDeviceId ||
    reviewed.sourceUuid !== copy.sourceUuid ||
    reviewed.sourceSnapshotId !== copy.sourceSnapshotId ||
    reviewed.snapshotChecksum !== copy.sourceChecksum ||
    player['command_id'] !== admission['playerCommandId'] ||
    receipt['decision'] !== 'ACCEPT' ||
    receipt['campaignId'] !== campaignId ||
    receipt['requestId'] !== initial.requestId ||
    receipt['requestOwnerDeviceId'] !== ownerDeviceId ||
    receipt['admissionBatchId'] !== admissionBatchId ||
    receipt['proposalChecksum'] !== copy.proposalChecksum ||
    !Array.isArray(results) ||
    !s.same(admission, { ...s.object(results[index]), playerCommandId: receipt['commandId'] })
  )
    return s.fail();
  const items = db
    .prepare<[string], Row>(
      'SELECT * FROM campaign_admission_inventory WHERE campaign_character_id=?',
    )
    .all(campaignCharacterId);
  if (items.length !== copy.inventoryInstances.length) return s.fail();
  for (const instance of copy.inventoryInstances) {
    const row = items.find((item) => item['instance_id'] === instance.instanceId) ?? s.fail();
    if (
      row['review_item_id'] !== instance.reviewItemId ||
      row['profile_id'] !== (instance.weaponProfileOrNull?.profileId ?? null) ||
      !s.checkedEqual(row, instance)
    )
      return s.fail();
  }
  return { kind: 'DEVICE_REQUEST', ownerDeviceId, candidate };
}

function imported(db: Db, campaignId: string, copy: Copy): FinishedCharacterProof {
  const provenance = s.object(copy.raw['ownerProvenance']);
  const ownerClaimReceiptId = s.uuid(provenance['ownerClaimReceiptId']);
  const { claim, decision, approvalReceiptId, allocations } = readArchivedImportInTransaction(
    db,
    campaignId,
    ownerClaimReceiptId,
  );
  const { claimingPlayerId, controllingDeviceId, controllerSeat } = claim.address;
  if (
    claim.campaignId !== campaignId ||
    claim.campaignCharacterId !== copy.campaignCharacterId ||
    claim.admissionBatchId !== copy.admissionBatchId ||
    claim.sourceUuid !== copy.sourceUuid ||
    controllingDeviceId !== copy.ownerDeviceId ||
    !s.same(provenance, {
      kind: 'MASTER_IMPORT',
      candidateId: claim.candidateId,
      ownerClaimReceiptId,
      claimingPlayerId,
      controllingDeviceId,
      controllerSeat,
    }) ||
    !s.same(copy.raw['gmDecision'], {
      decision: 'ACCEPT',
      receiptId: approvalReceiptId,
      reasonOrNull: null,
    }) ||
    decision.commandId !== copy.admission['playerCommandId'] ||
    decision.proposalChecksum !== copy.proposalChecksum ||
    !s.same(
      allocations,
      copy.inventoryInstances.flatMap((item) =>
        item.weaponProfileOrNull === null
          ? [item.instanceId]
          : [item.instanceId, item.weaponProfileOrNull.profileId],
      ),
    )
  )
    return s.fail();
  return { kind: 'MASTER_IMPORT', claim };
}

export function readFinishedCampaignCharacters(db: Db, value: FinishedArchiveScope) {
  return s.safe(() =>
    db
      .transaction(() => {
        const { scope, saved } = archive(db, value);
        const rows = db
          .prepare<[string], Row>(
            `SELECT campaign_character_id, source_uuid, payload_json FROM campaign_character_copy
       WHERE campaign_id=? AND lifecycle_state='ARCHIVED' ORDER BY campaign_character_id`,
          )
          .all(scope.campaignId);
        if (rows.length !== saved.archive.archivedCopyCount) return s.fail();
        return rows.map((row) => {
          const campaignCharacterId = s.uuid(row['campaign_character_id']);
          const { sheet } = copyAt(
            scope.campaignId,
            campaignCharacterId,
            s.text(row['source_uuid']),
            s.text(row['payload_json']),
          );
          return { campaignCharacterId, name: sheet.identity.name };
        });
      })
      .deferred(),
  );
}

export function readFinishedCampaignCharacterSource(
  db: Db,
  value: FinishedArchiveScope,
  campaignCharacterId: string,
  verify: (proof: FinishedCharacterProof) => JsonObject,
) {
  return s.safe(() =>
    db
      .transaction(() => {
        const { scope, saved } = archive(db, value);
        const { campaignId } = scope;
        const stored = readArchivedCampaignCharacterSource(
          db,
          campaignId,
          s.uuid(campaignCharacterId),
        );
        const copy = copyAt(campaignId, campaignCharacterId, stored.sourceUuid, stored.payloadJson);
        const proof = Object.hasOwn(copy.raw, 'ownerProvenance')
          ? imported(db, campaignId, copy)
          : submission(db, scope, copy);
        if (proof.kind === 'MASTER_IMPORT' && !proof.claim.documentText.endsWith('\n'))
          return s.fail();
        const { descriptor, document } =
          proof.kind === 'MASTER_IMPORT'
            ? {
                descriptor: proof.claim.challenge.descriptor,
                document: s.parseCanonicalObject(proof.claim.documentText.slice(0, -1)),
              }
            : { descriptor: proof.candidate.descriptor, document: proof.candidate.exportDocument };
        if (
          descriptor.sourceUuid !== copy.sourceUuid ||
          descriptor.sourceSnapshotId !== copy.sourceSnapshotId ||
          descriptor.sourceChecksum !== copy.sourceChecksum ||
          s.object(document['metadata'])['name'] !== copy.sheet.identity.name
        )
          return s.fail();
        const exportDocument = structuredClone(document) as JsonObject;
        s.guarded(
          db,
          (input) => {
            if (!s.same(verify(input), exportDocument)) return s.fail();
          },
          proof,
          'REPLAY',
        );
        return {
          ...stored,
          archiveId: saved.receipt.archiveId,
          masterAuthorityRevision: saved.masterAuthorityRevision,
          checkpointId: saved.receipt.checkpointId,
          historySha256: saved.historySha256,
          proof,
          exportDocument,
          sheet: copy.sheet,
          inventoryInstances: copy.inventoryInstances,
          finalCheckpointHash: saved.receipt.finalCheckpointHash,
          baselineVersion: saved.baselineVersion,
        };
      })
      .deferred(),
  );
}
