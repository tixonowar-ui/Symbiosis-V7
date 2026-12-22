import type Database from 'better-sqlite3';
import { createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import type { CommandReceipt, JsonObject } from '@shared/wire-protocol.js';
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
import { validateArchivedLocalExportDocument } from './local-character-archive-export.js';
import {
  metadataForFinal,
  normalizePostSaveRequest,
  postSaveCommon,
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

type Purpose = 'CHALLENGE' | 'PROOF' | 'CONSENT' | 'PIN' | 'RECEIPT';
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
  requireSource(
    document['sourceKind'] === 'LOCAL_FINAL' &&
      document['ownerContext'] === 'PLAYER_LOCAL' &&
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
  return { document, descriptor };
}

/** The caller has validated the signed GM candidate, campaign authority and current reservation. */
export function createImportSourceChallenge(
  db: Database.Database,
  campaignId: string,
  candidateId: string,
  documentText: string,
  source: ImportSourcePeer,
): ImportSourceChallenge {
  const { descriptor } = exportFacts(documentText);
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
    sourceKind: 'LOCAL_FINAL' as const,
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
  const { descriptor } = exportFacts(documentText);
  const { challengeId, campaignId, candidateId, signatureBase64, ...rest } = challenge;
  requireSource(
    [challengeId, campaignId, candidateId].every((id) => typeof id === 'string' && id.length > 0),
  );
  const expected = {
    schemaVersion: 1,
    sourceKind: 'LOCAL_FINAL',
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
) {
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

export function sourceExportChoices(d: LocalPostSaveDependencies, active: PostSaveHead) {
  return listSourceExports(d.database, active.scope.ownerDeviceId, active.scope.entityId).map(
    (exportCommandId) => {
      const { descriptor, exportReceiptId } = selectedSourceExport(d, active, exportCommandId);
      return {
        exportCommandId,
        exportReceiptId,
        metadataRevision: descriptor.metadataRevision,
        exportBytesSha256: descriptor.exportBytesSha256,
        baselineVersion: descriptor.baselineVersion,
      };
    },
  );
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
): ImportSourceProof {
  const read = () => {
    const sourceIdentity = campaignPeerPublicIdentity(loadNetworkInstallation(d.database));
    requireSource(
      active.scope.ownerDeviceId === sourceIdentity.ownerDeviceId &&
        active.presentation['formId'] === 'APP-010' &&
        readHostLocalCharacterOwner(
          d.database,
          sourceIdentity.ownerDeviceId,
          active.scope.entityId,
        ) === targetLocalOwnerId,
    );
    const selected = selectedSourceExport(d, active, exportCommandId);
    requireSource(selected.exportReceiptId === exportReceiptId);
    verifySourceChallenge(host, sourceIdentity, selected.documentText, challenge);
    const bounds = { maxWitnessBytes: limits.maxWitnessBytes };
    const { canonicalWitnessText } = prepareOwnedFinalAdmissionCandidate(
      d,
      sourceIdentity.ownerDeviceId,
      active.scope.entityId,
      bounds,
      targetLocalOwnerId,
    );
    validateFinalAdmissionReviewSource(
      canonicalWitnessText,
      sourceIdentity.ownerDeviceId,
      selected.descriptor,
      JSON.parse(selected.documentText),
      d.baseline,
      bounds,
    );
    const body = {
      challengeId: challenge.challengeId,
      commandId,
      exportCommandId,
      exportReceiptId,
      sourceIdentity,
      canonicalWitnessText,
    };
    return {
      ...body,
      signatureBase64: signSource(d.database, 'PROOF', proofBinding(challenge, body)),
    };
  };
  return d.database.inTransaction ? read() : d.database.transaction(read).deferred();
}
