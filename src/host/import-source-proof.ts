import type Database from 'better-sqlite3';
import { createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import type { CommandReceipt, JsonObject } from '@shared/wire-protocol.js';
import { admissionMechanicalSheetValue } from '@shared/campaign-admission-sheet.js';
import {
  archivedStartingSkills,
  deriveAdmissionMechanicalCores,
} from './campaign-admission-mechanics.js';
import { checkPublicImportSeal } from '../persistence/gm-character-import.js';
import type { PostSaveCommandResult } from '@shared/local-character-post-save.js';
import type {
  ImportSourceChallenge,
  ImportSourceIdentity,
  ImportSourcePeer,
  ImportSourceProof,
} from '../persistence/import-source.js';
import { listSourceExports, sourceSignedInput } from '../persistence/import-source.js';
import { readHostLocalCharacterOwner } from '../persistence/host-local-seat.js';
import {
  archiveCommandBody,
  ARCHIVE_EXPORT_PURPOSE,
  readPostSaveCommandById,
  type PostSaveHead,
} from '../persistence/local-character-post-save.js';
import { loadNetworkInstallation } from './network-installation.js';
import {
  campaignPeerPublicIdentity,
  validateCampaignPeerPublicIdentity,
} from './campaign-peer-identity.js';
import {
  canonicalPostSaveJson,
  postSaveSha256,
  resolveStoredLocalCharacterExportBaseline,
  type LocalCharacterExportBaseline,
} from './local-character-export.js';
import {
  characterCreationMechanics,
  replayFinishedExport,
  validateArchivedLocalExportDocument,
  type ArchivedCharacterExportDependencies,
} from './local-character-archive-export.js';
import {
  metadataForFinal,
  normalizePostSaveRequest,
  postSaveCommon,
  postSaveRevisions,
  postSaveReceiptView,
  validatePostSaveSource,
  type LocalPostSaveDependencies,
} from './local-character-post-save.js';
import {
  prepareOwnedFinalAdmissionCandidate,
  validateFinalAdmissionReviewSource,
  type AdmissionCandidateLimits,
  type ValidatedFinalAdmissionReviewSource,
} from './device-admission-candidate.js';

export type {
  ImportSourceChallenge,
  ImportSourcePeer,
  ImportSourceProof,
} from '../persistence/import-source.js';

export function requireSource(ok: unknown): asserts ok {
  if (!ok) throw new Error('Import source verification failed');
}
export function sameSourceValue(left: unknown, right: unknown) {
  requireSource(canonicalPostSaveJson(left) === canonicalPostSaveJson(right));
}

export function importPeer(identity: ImportSourcePeer): ImportSourcePeer {
  const { ownerDeviceId, keyFingerprintSha256 } = identity;
  requireSource(
    typeof ownerDeviceId === 'string' &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(
        ownerDeviceId,
      ) &&
      typeof keyFingerprintSha256 === 'string' &&
      /^[a-f0-9]{64}$/u.test(keyFingerprintSha256),
  );
  return { ownerDeviceId, keyFingerprintSha256 };
}

export function importHostPeer(db: Database.Database): ImportSourcePeer {
  return importPeer(loadNetworkInstallation(db));
}

type Purpose = 'CHALLENGE' | 'PROOF' | 'CONSENT' | 'PIN' | 'RECEIPT' | 'ARCHIVE';
function signedBytes(purpose: Purpose, body: unknown) {
  return Buffer.from(sourceSignedInput(purpose, canonicalPostSaveJson(body)));
}

export function signSource(db: Database.Database, purpose: Purpose, body: unknown): string {
  const bytes = Buffer.from(loadNetworkInstallation(db).privateKeyPkcs8Base64, 'base64');
  try {
    return sign(
      null,
      signedBytes(purpose, body),
      createPrivateKey({ key: bytes, type: 'pkcs8', format: 'der' }),
    ).toString('base64');
  } finally {
    bytes.fill(0);
  }
}

export function verifySource(
  identity: ImportSourceIdentity,
  purpose: Purpose,
  body: unknown,
  signature: string,
) {
  const signer = validateCampaignPeerPublicIdentity(identity);
  requireSource(typeof signature === 'string' && signature.length === 88);
  const bytes = Buffer.from(signature, 'base64');
  requireSource(
    bytes.length === 64 &&
      bytes.toString('base64') === signature &&
      verify(
        null,
        signedBytes(purpose, body),
        createPublicKey({
          key: Buffer.from(signer.publicKeySpkiBase64, 'base64'),
          type: 'spki',
          format: 'der',
        }),
        bytes,
      ),
  );
}

function exportFacts(documentText: string) {
  const document = JSON.parse(documentText) as JsonObject;
  const sourceKind = document['sourceKind'];
  requireSource(
    ((sourceKind === 'LOCAL_FINAL' && document['ownerContext'] === 'PLAYER_LOCAL') ||
      (sourceKind === 'COMPLETED_CAMPAIGN_COPY' &&
        document['ownerContext'] === 'GM_ARCHIVE_EXPORT')) &&
      documentText === canonicalPostSaveJson(document) + '\n',
  );
  const provenance = document['provenance'] as JsonObject;
  const descriptor = {
    sourceUuid: document['sourceUuid'] as string,
    sourceSnapshotId: document['sourceSnapshotId'] as string,
    finalSnapshotVersion: provenance['finalSnapshotVersion'] as number,
    metadataRevision: document['metadataRevision'] as number,
    sourceChecksum: provenance['sourceChecksum'] as string,
    exportChecksum: document['checksum'] as string,
    exportBytesSha256: postSaveSha256(documentText),
    baselineVersion: document['baselineVersion'] as string,
  };
  return { document, descriptor, sourceKind } as const;
}

/** The caller has validated the signed GM candidate, campaign authority and current reservation. */
export function createImportSourceChallenge(
  db: Database.Database,
  campaignId: string,
  candidateId: string,
  documentText: string,
  source: ImportSourcePeer,
): ImportSourceChallenge {
  const { descriptor, sourceKind } = exportFacts(documentText);
  sameSourceValue(source, importPeer(source));
  const host = importHostPeer(db);
  if (host.ownerDeviceId === source.ownerDeviceId) sameSourceValue(host, source);
  const body = {
    schemaVersion: 1 as const,
    challengeId: randomUUID(),
    campaignId,
    candidateId,
    host,
    source,
    sourceKind,
    descriptor,
  };
  return { ...body, signatureBase64: signSource(db, 'CHALLENGE', body) };
}

export function verifySourceChallenge(
  identity: ImportSourceIdentity,
  source: ImportSourcePeer,
  documentText: string,
  challenge: ImportSourceChallenge,
) {
  const { descriptor, sourceKind } = exportFacts(documentText);
  const { challengeId, campaignId, candidateId, signatureBase64, ...rest } = challenge;
  requireSource(
    [challengeId, campaignId, candidateId].every((id) => typeof id === 'string' && id.length > 0),
  );
  const expected = {
    schemaVersion: 1,
    sourceKind,
    descriptor,
    host: importPeer(identity),
    source: importPeer(source),
  };
  sameSourceValue(rest, expected);
  verifySource(
    identity,
    'CHALLENGE',
    { ...expected, challengeId, campaignId, candidateId },
    signatureBase64,
  );
}

function proofBinding(
  challenge: ImportSourceChallenge,
  proof: Omit<ImportSourceProof, 'signatureBase64'>,
) {
  const {
    challengeId,
    commandId,
    exportCommandId,
    exportReceiptId,
    sourceIdentity,
    canonicalWitnessText,
  } = proof;
  requireSource(
    challengeId === challenge.challengeId &&
      [commandId, exportCommandId, exportReceiptId].every(
        (id) => typeof id === 'string' && id.length > 0,
      ) &&
      new Set([commandId, exportCommandId, exportReceiptId]).size === 3,
  );
  sameSourceValue(proof, {
    challengeId,
    commandId,
    exportCommandId,
    exportReceiptId,
    sourceIdentity,
    canonicalWitnessText,
  });
  return {
    challenge,
    commandId,
    exportCommandId,
    exportReceiptId,
    sourceIdentity,
    witnessSha256: postSaveSha256(canonicalWitnessText),
  };
}

type ArchiveRecord = Parameters<typeof replayFinishedExport>[2] & {
  readonly checkpointId: string;
  readonly historySha256: string;
  readonly previousExportSha256: string;
  readonly previousStepSha256: string;
  readonly unchangedSinceFinish: true;
  readonly keeper: ImportSourceIdentity;
  readonly exportSignature: string;
};
interface ArchiveWitness {
  readonly kind: 'COMPLETED_CAMPAIGN_COPY';
  readonly origin: {
    readonly descriptor: ImportSourceChallenge['descriptor'];
    readonly ownerDeviceId: string;
    readonly canonicalWitnessText: string;
  };
  readonly history: readonly { readonly record: ArchiveRecord; readonly signature: string }[];
}

function historyAt(text: string) {
  const value = JSON.parse(text) as ArchiveWitness;
  requireSource(
    canonicalPostSaveJson(value) === text &&
      value.kind === 'COMPLETED_CAMPAIGN_COPY' &&
      Array.isArray(value.history) &&
      value.history.length > 0,
  );
  const { kind, origin, history } = value;
  const { ownerDeviceId, descriptor, canonicalWitnessText } = origin;
  sameSourceValue(value, {
    kind,
    origin: { ownerDeviceId, descriptor, canonicalWitnessText },
    history,
  });
  return value;
}

// A finished campaign admits immutable copies. Finish verifies and seals all admission
// journals and the actual checkpoint. Only this copy may leave the source installation.
function selectedFinishedExport(
  d: LocalPostSaveDependencies,
  active: PostSaveHead,
  commandId: string,
  archive: ArchivedCharacterExportDependencies,
) {
  const { scope } = active;
  requireSource(
    archive.database === d.database &&
      archive.finished &&
      scope.ownerContext === 'GM_ARCHIVE_EXPORT' &&
      scope.entityKind === 'COMPLETED_CAMPAIGN_COPY' &&
      scope.sourceBinding['archiveId'] === archive.finished.archiveId,
  );
  const found = readPostSaveCommandById(d.database, commandId, scope.ownerDeviceId);
  requireSource(found && found.command.commandKind === 'UI-CMD-CHAR-EXPORT');
  sameSourceValue(active, found.head);
  const authority = archive.readAuthority();
  const finished = archive.finished.read();
  const {
    proof,
    archiveId,
    checkpointId,
    historySha256,
    masterAuthorityRevision,
    finalCheckpointHash: snapshotSha256,
    campaignCharacterId,
    checkpoint,
    sheet,
  } = finished;
  requireSource(
    archiveId === archive.finished.archiveId &&
      snapshotSha256 === postSaveSha256(checkpoint.snapshotJson),
  );
  const { campaignId, stateRevision, projectionRevision, actorVisibilityRevision } = checkpoint;
  sameSourceValue(authority, { campaignId, campaignCharacterId, masterAuthorityRevision });
  const keeper = campaignPeerPublicIdentity(loadNetworkInstallation(d.database));
  const { receiptId, effects, ...command } = found.command;
  const exportSignature = (effects['archiveSeal'] as JsonObject)['signature'] as string;
  const previousExportSha256 = postSaveSha256(
    canonicalPostSaveJson(finished.exportDocument) + '\n',
  );
  const step = {
    keeper,
    archiveId,
    campaignId,
    campaignCharacterId,
    masterAuthorityRevision,
    checkpointId,
    historySha256,
    snapshotSha256,
    copyPayloadSha256: postSaveSha256(finished.payloadJson),
    previousExportSha256,
    unchangedSinceFinish: true as const,
    baseRevisions: { stateRevision, projectionRevision, actorVisibilityRevision },
    sheet: { ...sheet, groupAssignmentOrNull: null, locationAssignmentOrNull: null },
    commandId,
    receiptId,
    exportSignature,
  };
  const expected = replayFinishedExport(
    finished.exportDocument,
    d.baseline,
    step,
    keeper.ownerDeviceId,
  );
  sameSourceValue(scope, expected.scope);
  sameSourceValue({ ...command, receiptId }, expected.command);
  sameSourceValue(postSaveRevisions(active), step.baseRevisions);
  const documentText = expected.contentText;
  archive.finished.validateFile(documentText);
  const { descriptor } = exportFacts(documentText);
  requireSource(active.metadataRevision === descriptor.metadataRevision);
  const witness = (): ArchiveWitness => {
    // An imported ancestor has already passed verifyImportProof in finished.read().
    // Keep the chain flat instead of recursively wrapping past files and approvals.
    const prior: ArchiveWitness =
      proof.kind === 'MASTER_IMPORT' &&
      proof.claim.challenge.sourceKind === 'COMPLETED_CAMPAIGN_COPY'
        ? historyAt(proof.claim.proof.canonicalWitnessText)
        : {
            kind: 'COMPLETED_CAMPAIGN_COPY',
            history: [],
            origin:
              proof.kind === 'DEVICE_REQUEST'
                ? {
                    ownerDeviceId: proof.ownerDeviceId,
                    descriptor: proof.candidate.descriptor,
                    canonicalWitnessText: proof.candidate.canonicalWitnessText,
                  }
                : {
                    ownerDeviceId: proof.claim.proof.sourceIdentity.ownerDeviceId,
                    descriptor: proof.claim.challenge.descriptor,
                    canonicalWitnessText: proof.claim.proof.canonicalWitnessText,
                  },
          };
    const previousStepSha256 = postSaveSha256(
      canonicalPostSaveJson(prior.history.at(-1) ?? prior.origin),
    );
    const record: ArchiveRecord = { ...step, previousStepSha256 };
    return {
      ...prior,
      history: [...prior.history, { record, signature: signSource(d.database, 'ARCHIVE', record) }],
    };
  };
  return { documentText, descriptor, exportReceiptId: receiptId, witness };
}

// The original metadata and creation bytes are preserved by every export. Replay the
// actual FINAL against its own descriptor and witness, never against a GM or recipient ID.
function verifyArchiveWitness(
  documentText: string,
  baseline: LocalCharacterExportBaseline,
  proof: Omit<ImportSourceProof, 'signatureBase64'>,
  limits: AdmissionCandidateLimits,
): ValidatedFinalAdmissionReviewSource {
  const { origin, history } = historyAt(proof.canonicalWitnessText);
  const { document, descriptor, sourceKind } = exportFacts(documentText);
  const snapshot = document['mechanicsSnapshot'] as JsonObject;
  requireSource(
    sourceKind === 'COMPLETED_CAMPAIGN_COPY' && snapshot['kind'] === 'COMPLETED_CAMPAIGN_COPY',
  );
  const { sourceUuid, sourceSnapshotId, sourceChecksum, exportChecksum } = origin.descriptor;
  const original = {
    ...document,
    ownerContext: 'PLAYER_LOCAL',
    sourceKind: 'LOCAL_FINAL',
    sourceUuid,
    sourceSnapshotId,
    mechanicsSnapshot: characterCreationMechanics(snapshot),
    provenance: {
      ...(document['provenance'] as JsonObject),
      sourceUuid,
      sourceSnapshotId,
      sourceChecksum,
    },
    checksum: exportChecksum,
  };
  const verified = validateFinalAdmissionReviewSource(
    origin.canonicalWitnessText,
    origin.ownerDeviceId,
    origin.descriptor,
    original,
    baseline,
    { maxWitnessBytes: limits.maxWitnessBytes },
  );
  const pinned = resolveStoredLocalCharacterExportBaseline(baseline, descriptor.baselineVersion);
  let source: ValidatedFinalAdmissionReviewSource = verified;
  let previous = origin.descriptor.exportBytesSha256;
  let previousStepSha256 = postSaveSha256(canonicalPostSaveJson(origin));
  const seen = new Set([previous]);
  for (const step of history) {
    const { record, signature } = step;
    const {
      keeper,
      archiveId,
      campaignId,
      campaignCharacterId,
      masterAuthorityRevision,
      checkpointId,
      historySha256,
      snapshotSha256,
      copyPayloadSha256,
      baseRevisions,
      sheet,
      commandId,
      receiptId,
      exportSignature,
    } = record;
    const signer = validateCampaignPeerPublicIdentity(keeper);
    const { stateRevision, projectionRevision, actorVisibilityRevision } = baseRevisions;
    requireSource(
      [archiveId, campaignId, campaignCharacterId, checkpointId, commandId, receiptId].every(
        (id) => typeof id === 'string' && id.length > 0,
      ) &&
        commandId !== receiptId &&
        [historySha256, snapshotSha256, copyPayloadSha256].every(
          (value) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value),
        ) &&
        [stateRevision, projectionRevision, actorVisibilityRevision, masterAuthorityRevision].every(
          (revision) => Number.isSafeInteger(revision) && revision >= 0,
        ) &&
        sheet.groupAssignmentOrNull === null &&
        sheet.locationAssignmentOrNull === null,
    );
    sameSourceValue(step, {
      record: {
        keeper: signer,
        archiveId,
        campaignId,
        campaignCharacterId,
        masterAuthorityRevision,
        checkpointId,
        historySha256,
        snapshotSha256,
        copyPayloadSha256,
        previousExportSha256: previous,
        previousStepSha256,
        unchangedSinceFinish: true,
        baseRevisions: { stateRevision, projectionRevision, actorVisibilityRevision },
        sheet: admissionMechanicalSheetValue(sheet),
        commandId,
        receiptId,
        exportSignature,
      },
      signature,
    });
    verifySource(signer, 'ARCHIVE', record, signature);
    previousStepSha256 = postSaveSha256(canonicalPostSaveJson(step));
    // In particular, CORE-081 must start with the previous verified ledger. A sheet
    // cannot supply its own historical maximum as the input used to validate it.
    const { after } = deriveAdmissionMechanicalCores(source, pinned, {
      statAdjustments: sheet.stats.permanentGmAdjustments,
      startingSkills: archivedStartingSkills(sheet.skills.entries),
      massReview: sheet.massReview,
      inventoryReview: {
        ...sheet.inventoryReview,
        entries: sheet.inventoryReview.entries.map(
          ({ weaponProfileOrNull: _profile, equipmentState: _state, ...entry }) => entry,
        ),
      },
    });
    sameSourceValue(sheet, { ...sheet, ...after });
    const rebuilt = replayFinishedExport(
      source.candidate.exportDocument,
      baseline,
      record,
      signer.ownerDeviceId,
    );
    checkPublicImportSeal(
      createPublicKey({
        key: Buffer.from(signer.publicKeySpkiBase64, 'base64'),
        type: 'spki',
        format: 'der',
      }),
      ARCHIVE_EXPORT_PURPOSE,
      archiveCommandBody(rebuilt.scope, rebuilt.command),
      exportSignature,
    );
    previous = postSaveSha256(rebuilt.contentText);
    requireSource(!seen.has(previous));
    seen.add(previous);
    const facts = exportFacts(rebuilt.contentText);
    source = {
      candidate: { descriptor: facts.descriptor, exportDocument: facts.document },
      checkpoint: verified.checkpoint,
      completedSheet: sheet,
    };
  }
  const last = history.at(-1)!.record;
  requireSource(
    last.commandId === proof.exportCommandId &&
      last.receiptId === proof.exportReceiptId &&
      canonicalPostSaveJson(source.candidate.exportDocument) + '\n' === documentText,
  );
  sameSourceValue(last.keeper, proof.sourceIdentity);
  return source;
}

/** Historical admission replay never substitutes the link recipient for the original author. */
export function verifyImportProof(
  db: Database.Database,
  baseline: LocalCharacterExportBaseline,
  documentText: string,
  challenge: ImportSourceChallenge,
  proof: ImportSourceProof,
  limits: AdmissionCandidateLimits,
): ValidatedFinalAdmissionReviewSource {
  const { signatureBase64, ...body } = proof;
  const author = validateCampaignPeerPublicIdentity(body.sourceIdentity);
  verifySourceChallenge(
    campaignPeerPublicIdentity(loadNetworkInstallation(db)),
    author,
    documentText,
    challenge,
  );
  requireSource(
    typeof body.canonicalWitnessText === 'string' &&
      Buffer.byteLength(body.canonicalWitnessText) <= limits.maxWitnessBytes,
  );
  verifySource(author, 'PROOF', proofBinding(challenge, body), signatureBase64);
  if (challenge.sourceKind === 'COMPLETED_CAMPAIGN_COPY')
    return verifyArchiveWitness(documentText, baseline, body, limits);
  return validateFinalAdmissionReviewSource(
    body.canonicalWitnessText,
    author.ownerDeviceId,
    challenge.descriptor,
    JSON.parse(documentText),
    baseline,
    { maxWitnessBytes: limits.maxWitnessBytes },
  );
}

/** An export from an earlier APP-010 visit has its own scope and a possibly older metadata head. */
export function selectedSourceExport(
  d: LocalPostSaveDependencies,
  active: PostSaveHead,
  exportCommandId: string,
  archive?: ArchivedCharacterExportDependencies,
) {
  if (archive) return selectedFinishedExport(d, active, exportCommandId, archive);
  const device = active.scope.ownerDeviceId;
  const found = readPostSaveCommandById(d.database, exportCommandId, device);
  requireSource(
    found &&
      active.scope.entityKind === 'LOCAL_FINAL' &&
      active.scope.ownerContext === 'PLAYER_LOCAL',
  );
  const { command, head } = found;
  requireSource(
    head.scope.entityKind === 'LOCAL_FINAL' &&
      head.scope.entityId === active.scope.entityId &&
      head.scope.baseSnapshotSha256 === active.scope.baseSnapshotSha256 &&
      command.commandKind === 'UI-CMD-CHAR-EXPORT',
  );
  const request = normalizePostSaveRequest(command.request);
  const receipt = command.receipt as unknown as CommandReceipt<PostSaveCommandResult>;
  const common = postSaveCommon(head);
  const revision = receipt.result.localMetadataRevision;
  const file = receipt.result.downloadOrNull;
  requireSource(
    request.commandId === exportCommandId &&
      request.workflowCommandId === 'UI-CMD-CHAR-EXPORT' &&
      revision !== null &&
      revision <= head.metadataRevision &&
      file !== null,
  );
  const expected = {
    ...common,
    stage: 'LOCAL_CHARACTER_POST_SAVE',
    variant: 'EXPORT',
    sourceFormId: 'APP-010',
  };
  sameSourceValue(request.payload, { ...expected, expectedMetadataRevisionOrNull: revision });
  sameSourceValue(command.effects, {});
  const { document, descriptor } = exportFacts(file.contentText);
  requireSource(
    descriptor.metadataRevision === revision &&
      descriptor.sourceUuid === head.scope.entityId &&
      descriptor.sourceChecksum === head.scope.baseSnapshotSha256,
  );
  const pinned = resolveStoredLocalCharacterExportBaseline(d.baseline, descriptor.baselineVersion);
  validateArchivedLocalExportDocument(document, pinned);
  sameSourceValue(receipt, {
    commandId: exportCommandId,
    receiptId: command.receiptId,
    revisions: request.expectedRevisions,
    result: {
      ...expected,
      sourceRevisions: request.expectedRevisions,
      nextFormId: 'APP-010',
      targetEntityId: head.scope.entityId,
      targetRevisions: request.expectedRevisions,
      localMetadataRevision: revision,
      createdVariantUuidOrNull: null,
      restoredCheckpointOrNull: null,
      downloadOrNull: {
        fileName: 'character-' + head.scope.entityId + '.json',
        mediaType: 'application/json',
        contentText: file.contentText,
        bytesSha256: descriptor.exportBytesSha256,
      },
    },
  });
  const historical = postSaveReceiptView(head, receipt);
  const checkpoint = validatePostSaveSource(d, historical);
  requireSource(
    checkpoint &&
      checkpoint.receipt.receiptId === descriptor.sourceSnapshotId &&
      checkpoint.receipt.result.draftRevision === descriptor.finalSnapshotVersion,
  );
  sameSourceValue(metadataForFinal(d, checkpoint, revision).values, document['metadata']);
  return { documentText: file.contentText, descriptor, exportReceiptId: command.receiptId };
}

export function sourceExportChoices(
  d: LocalPostSaveDependencies,
  active: PostSaveHead,
  archive?: ArchivedCharacterExportDependencies,
) {
  return listSourceExports(
    d.database,
    active.scope.ownerDeviceId,
    active.scope.entityId,
    archive ? active.scope.scopeId : undefined,
  ).map((exportCommandId) => {
    const { descriptor, exportReceiptId } = selectedSourceExport(
      d,
      active,
      exportCommandId,
      archive,
    );
    return {
      exportCommandId,
      exportReceiptId,
      metadataRevision: descriptor.metadataRevision,
      exportBytesSha256: descriptor.exportBytesSha256,
      baselineVersion: descriptor.baselineVersion,
    };
  });
}

/** Build only from a real owned FINAL. The normal admission descriptor describes today's
 * metadata, so its immutable witness must be replayed against the selected receipt instead. */
export function prepareImportProof(
  d: LocalPostSaveDependencies,
  active: PostSaveHead,
  targetLocalOwnerId: string | null,
  exportCommandId: string,
  exportReceiptId: string,
  host: ImportSourceIdentity,
  challenge: ImportSourceChallenge,
  commandId: string,
  limits: AdmissionCandidateLimits,
  archive?: ArchivedCharacterExportDependencies,
): ImportSourceProof {
  const read = () => {
    const sourceIdentity = campaignPeerPublicIdentity(loadNetworkInstallation(d.database));
    requireSource(
      active.scope.ownerDeviceId === sourceIdentity.ownerDeviceId &&
        active.presentation['formId'] === 'APP-010' &&
        (archive
          ? targetLocalOwnerId === null
          : readHostLocalCharacterOwner(
              d.database,
              sourceIdentity.ownerDeviceId,
              active.scope.entityId,
            ) === targetLocalOwnerId),
    );
    const selected = selectedSourceExport(d, active, exportCommandId, archive);
    requireSource(selected.exportReceiptId === exportReceiptId);
    verifySourceChallenge(host, sourceIdentity, selected.documentText, challenge);
    const bounds = { maxWitnessBytes: limits.maxWitnessBytes };
    const canonicalWitnessText =
      'witness' in selected
        ? canonicalPostSaveJson(selected.witness())
        : prepareOwnedFinalAdmissionCandidate(
            d,
            sourceIdentity.ownerDeviceId,
            active.scope.entityId,
            bounds,
            targetLocalOwnerId,
          ).canonicalWitnessText;
    requireSource(Buffer.byteLength(canonicalWitnessText) <= limits.maxWitnessBytes);
    const body = {
      challengeId: challenge.challengeId,
      commandId,
      exportCommandId,
      exportReceiptId,
      sourceIdentity,
      canonicalWitnessText,
    };
    if (archive) verifyArchiveWitness(selected.documentText, d.baseline, body, limits);
    else
      validateFinalAdmissionReviewSource(
        canonicalWitnessText,
        sourceIdentity.ownerDeviceId,
        selected.descriptor,
        JSON.parse(selected.documentText),
        d.baseline,
        bounds,
      );
    return {
      ...body,
      signatureBase64: signSource(d.database, 'PROOF', proofBinding(challenge, body)),
    };
  };
  return d.database.inTransaction ? read() : d.database.transaction(read).deferred();
}
