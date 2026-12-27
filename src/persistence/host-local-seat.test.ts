import { seedUnsupportedLifecycle } from '../../tests/fixtures/legacy-campaign-lifecycle.js';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import * as ownerLinks from './gm-character-import.js';
import * as importAdmission from './campaign-admission-import.js';
import type { ImportOwnerReceipt, LocalImportCurrent } from '@shared/import-recipient.js';
import { readHostLocalRoster } from './local-seat-roster.js';
import { openPersistenceDatabase } from './database.js';
import { fenceReplicaFailure } from './replica-storage-witness.js';
import { bootstrapDeviceIdentity, resetDeviceIdentity } from './device-identity.js';
import { ordinaryHandoffPresentAtStartup } from './local-seat-handoff.js';
import {
  ensureDeviceInstallationIdentity,
  readDeviceInstallationIdentity,
} from './network-installation-identity.js';
import type { HostBindingFinal } from '@shared/host-owner-binding.js';
import { campaignQrPayload } from '@shared/campaign-creation.js';
import {
  commitCampaignCreation,
  commitCampaignDraftUpdate,
  createCampaignDraft,
  createLocalGmContext,
  ensureLocalGmProfile,
  navigateCampaignDraft,
  readCampaignDraft,
  type RedactedCampaignDraftRequest,
} from './campaign-creation.js';
import {
  commitLocalCharacterCheckpoint,
  commitNewLocalCharacterCheckpoint,
  loadLocalCharacterCheckpoint,
} from './store.js';
import {
  commitLocalNetworkMutation,
  networkApplicationStorage as storage,
  readLocalNetworkApplication,
  type LocalNetworkMutation,
} from './network-local-application.js';
import {
  commitLocalNetworkTabEntry,
  readOwnedLocalNetworkTab,
  readLocalNetworkTabCloseByCommandId,
} from './network-local-tab.js';
import {
  ackHostLocalSeatHandoff,
  beginHostImportHandoff,
  markHostImportDelivered,
  promoteHostLocalSeat,
  readHostImportAck,
  readHostImportIssuer,
  readHostImportRecipients,
  restoreHostImportCurtain,
  returnHostImportHandoff,
  type HostSeatImport,
  beginHostLocalSeatHandoff,
  createHostSeatProfile,
  hostLocalSeatPresentAtStartup,
  openHostLocalProfileScope,
  openHostLocalSeatSetup,
  readHostLocalCharacterOwner,
  readHostLocalScopeOwner,
  readHostLocalProfileScope,
  hostLocalProfileReturnedBeforeSubmit,
  readHostLocalSeatHandoff,
  recordHostLocalCharacterBirth,
  selectHostLocalFinals,
  selectHostSeatProfile,
  readHostLocalCharacterCursor,
  saveHostLocalCharacterCursor,
  markHostLocalGmDestination,
  returnHostSeatSetup,
  cancelHostLocalCandidateCurtain,
  bindHostLocalFinals,
  deferHostLocalBinding,
  resumeHostLocalBinding,
  selectHostBindingFinals,
  readHostLocalOwnedCharacters,
  readHostBindingContinuations,
  hostLocalCampaignBoundarySafe,
  hostLocalProfileCanReenter,
  hostLocalProfileHasFinal,
  hostLocalProfileHasPendingBinding,
  hostLocalProfileHasPendingImport,
  readHostLocalCampaignRelease,
  type HostLocalSeatTarget,
} from './host-local-seat.js';

const allow = () => undefined;
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

function installSeatIdentity(db: ReturnType<typeof openPersistenceDatabase>) {
  const device = bootstrapDeviceIdentity(db);
  const pair = generateKeyPairSync('ed25519');
  const spki = pair.publicKey.export({ format: 'der', type: 'spki' });
  ensureDeviceInstallationIdentity(
    db,
    {
      schemaVersion: 1,
      algorithm: 'ED25519',
      ownerDeviceId: device,
      publicKeySpkiBase64: spki.toString('base64'),
      privateKeyPkcs8Base64: pair.privateKey
        .export({ format: 'der', type: 'pkcs8' })
        .toString('base64'),
      keyFingerprintSha256: sha(spki),
    },
    allow,
  );
  return device;
}

it('preserves the curtain and BEGIN receipt when the ACK guard freezes the campaign', () => {
  const db = openPersistenceDatabase(':memory:');
  try {
    const device = installSeatIdentity(db);
    const origin = {
      gmContextId: randomUUID(),
      campaignId: randomUUID(),
      returnFormId: 'CMP-009',
      gmDeliveryProof: sha('gm'),
    };
    const profile = { targetLocalOwnerId: randomUUID(), targetProfileLabel: 'Один стол' };
    const state = () => readHostLocalSeatHandoff(db, device);
    const next = () => ({
      commandId: randomUUID(),
      expectedRevision: state().revision,
      activeProof: state().activeProof,
    });
    fenceReplicaFailure(db, randomUUID());
    openHostLocalSeatSetup(db, device, { ...next(), origin, setupProof: sha('setup') }, allow);
    createHostSeatProfile(db, device, { ...next(), origin, profile }, allow);
    const begin = {
      ...next(),
      target: {
        kind: 'CANDIDATE' as const,
        origin,
        profile,
        networkScopeIdOrNull: null,
        requestOrNull: null,
      },
    };
    const started = beginHostLocalSeatHandoff(db, device, begin, allow);
    const pending = state().pending!;
    const ack = {
      commandId: randomUUID(),
      expectedRevision: state().revision,
      role: 'player' as const,
      handoffId: pending.handoffId,
      signedReturnContext: pending.signedReturnContext,
      recipientProof: sha('candidate'),
      decision: 'ACTIVATE_TARGET' as const,
    };
    const before = db.serialize();
    let fenced = false;
    expect(() =>
      ackHostLocalSeatHandoff(db, device, ack, (_state, phase) => {
        if (phase !== 'APPLY') return;
        fenceReplicaFailure(db, origin.campaignId);
        fenced = true;
      }),
    ).toThrow('UNAVAILABLE');
    expect(fenced).toBe(true);
    expect(beginHostLocalSeatHandoff(db, device, begin, allow)).toEqual({
      ...started,
      replayed: true,
    });
    expect(() => ackHostLocalSeatHandoff(db, device, ack, allow)).toThrow('UNAVAILABLE');
    expect(state()).toMatchObject({ active: null, pending });
    expect(db.serialize().equals(before)).toBe(true);
  } finally {
    db.close();
  }
});

it.each([1, 2, 3])(
  'binds %i existing FINALs atomically and resumes the original grant across a file reopen',
  (size) => {
    const dir = mkdtempSync(join(tmpdir(), 'host-owner-binding-'));
    const path = join(dir, 'local.sqlite');
    let db = openPersistenceDatabase(path);
    try {
      const device = installSeatIdentity(db);
      const installationId = readDeviceInstallationIdentity(db, device)!.keyFingerprintSha256;
      const state = () => readHostLocalSeatHandoff(db, device);
      const mutation = () => ({
        commandId: randomUUID(),
        expectedRevision: state().revision,
        activeProof: state().activeProof,
      });
      const origin = {
        campaignId: randomUUID(),
        gmContextId: randomUUID(),
        gmDeliveryProof: sha('gm'),
        returnFormId: 'CMP-009',
      };
      const profile = { targetLocalOwnerId: randomUUID(), targetProfileLabel: 'За столом' };
      const other = { ...profile, targetLocalOwnerId: randomUUID() };
      const selectTarget = { kind: 'SELECTOR', origin, profile } as const;
      const open = () =>
        openHostLocalSeatSetup(
          db,
          device,
          { ...mutation(), setupProof: sha(randomUUID()), origin, mode: 'BIND_EXISTING' },
          allow,
        );
      const ackInput = () => {
        const pending = state().pending!;
        const gm = pending.target.kind === 'GM';
        return {
          commandId: randomUUID(),
          expectedRevision: state().revision,
          handoffId: pending.handoffId,
          signedReturnContext: pending.signedReturnContext,
          recipientProof: sha(randomUUID()),
          role: gm ? ('gm' as const) : ('player' as const),
          decision: gm ? ('RETURN_INITIATOR' as const) : ('ACTIVATE_TARGET' as const),
        };
      };
      const originals: HostBindingFinal[] = Array.from({ length: size }, (_, index) => {
        const sourceUuid = randomUUID();
        const checkpointId = randomUUID();
        commitNewLocalCharacterCheckpoint(
          db,
          sourceUuid,
          checkpointId,
          (create) => create('DRAFT', JSON.stringify({ name: sourceUuid })),
          { bindOwnerToDeviceId: device },
        );
        commitLocalCharacterCheckpoint(db, sourceUuid, checkpointId, (update) =>
          update(
            { lifecycleState: 'FINAL' },
            { stateChanged: true, projectionChanged: true, actorVisibilityChanged: false },
          ),
        );
        return {
          sourceUuid,
          finalSnapshotVersion: 1,
          metadataRevision: index,
          candidateSnapshotChecksum: sha(sourceUuid),
        };
      });
      const sourceBytes = () =>
        JSON.stringify([
          db.prepare('SELECT * FROM local_character ORDER BY local_character_id').all(),
          db.prepare('SELECT * FROM local_character_checkpoint ORDER BY local_character_id').all(),
          db.prepare('SELECT * FROM local_character_owner ORDER BY local_character_id').all(),
        ]);
      const before = sourceBytes();
      open();
      createHostSeatProfile(db, device, { ...mutation(), origin, profile: other }, allow);
      createHostSeatProfile(db, device, { ...mutation(), origin, profile }, allow);
      beginHostLocalSeatHandoff(db, device, { ...mutation(), target: selectTarget }, allow);
      if (size === 1) {
        const curtain = state().pending!;
        cancelHostLocalCandidateCurtain(
          db,
          device,
          {
            commandId: randomUUID(),
            expectedRevision: state().revision,
            handoffId: curtain.handoffId,
            signedReturnContext: curtain.signedReturnContext,
          },
          allow,
        );
        expect(state().pending).toMatchObject({
          bindingPhase: 'GM_RETURN',
          target: { kind: 'GM' },
        });
        ackHostLocalSeatHandoff(db, device, ackInput(), allow);
        expect(readHostLocalOwnedCharacters(db, device, profile.targetLocalOwnerId)).toEqual([]);
        open();
        selectHostSeatProfile(
          db,
          device,
          { ...mutation(), targetLocalOwnerId: profile.targetLocalOwnerId },
          allow,
        );
        beginHostLocalSeatHandoff(db, device, { ...mutation(), target: selectTarget }, allow);
      }
      const firstAck = ackInput();
      ackHostLocalSeatHandoff(db, device, firstAck, allow);
      expect(state().selectorOrNull).toMatchObject({ selectedFinals: [], formId: 'APP-004' });
      const selection = { ...mutation(), selectedFinals: originals };
      expect(() =>
        selectHostBindingFinals(db, device, { ...selection, selectedFinals: [] }, allow),
      ).toThrow();
      expect(() =>
        selectHostBindingFinals(
          db,
          device,
          { ...selection, selectedFinals: [...originals, originals[0]!] },
          allow,
        ),
      ).toThrow();
      selectHostBindingFinals(db, device, selection, allow);
      const selector = state().selectorOrNull!;
      const fields = mutation();
      const payload = {
        commandId: fields.commandId,
        deviceId: device,
        installationId,
        ...profile,
        selectorHandoffReceiptId: selector.selectorHandoffReceiptId,
        signedReturnContext: selector.signedReturnContext,
        selectedFinals: originals,
        selectionRevision: selector.selectionRevision,
        stateRevision: fields.expectedRevision,
        projectionRevision: fields.expectedRevision,
      };
      const command = { ...fields, payload };
      for (const change of [
        { targetLocalOwnerId: other.targetLocalOwnerId },
        { deviceId: randomUUID() },
        { installationId: sha('another installation') },
        { selectorHandoffReceiptId: randomUUID() },
        { signedReturnContext: 'another return' },
        { selectionRevision: 0 },
        { stateRevision: 0 },
        { projectionRevision: 0 },
        ...['candidateSnapshotChecksum', 'finalSnapshotVersion', 'metadataRevision'].map(
          (field) => ({
            selectedFinals: originals.map((row, i) =>
              i === size - 1
                ? { ...row, [field]: field === 'candidateSnapshotChecksum' ? sha('changed') : 17 }
                : row,
            ),
          }),
        ),
      ]) {
        expect(() =>
          bindHostLocalFinals(
            db,
            device,
            { ...command, payload: { ...payload, ...change } },
            allow,
          ),
        ).toThrow();
      }
      const checkedInsideTransaction: string[] = [];
      expect(() =>
        bindHostLocalFinals(db, device, command, (_, phase) => {
          if (phase !== 'APPLY' || !db.inTransaction) throw new Error('missing write transaction');
          for (const row of originals) {
            checkedInsideTransaction.push(row.sourceUuid);
            if (row === originals.at(-1)) throw new Error('changed descriptor');
          }
        }),
      ).toThrow();
      expect(checkedInsideTransaction).toEqual(originals.map((row) => row.sourceUuid));
      // Fail after appendSeatEvent inserted the event, but before its head is committed.
      db.exec(
        "CREATE TEMP TRIGGER fail_binding_head BEFORE UPDATE ON local_seat_handoff_head BEGIN SELECT RAISE(ABORT,'injected head failure'); END",
      );
      expect(() => bindHostLocalFinals(db, device, command, allow)).toThrow();
      db.exec('DROP TRIGGER fail_binding_head');
      expect(state()).toMatchObject({
        revision: fields.expectedRevision,
        selectorOrNull: selector,
        bindingContinuations: [],
      });
      expect(readHostLocalOwnedCharacters(db, device, profile.targetLocalOwnerId)).toEqual([]);
      const bound = bindHostLocalFinals(db, device, command, allow);
      const receipt = bound.receipt.binding!;
      expect(receipt).toMatchObject({
        ...profile,
        selectedFinals: originals,
        bindingReceiptId: bound.receipt.receiptId,
      });
      const continuation = { ...profile, pendingContinuationId: receipt.pendingContinuationId };
      const firstTarget = state().pending!;
      expect(state()).toMatchObject({
        active: null,
        selectorOrNull: null,
        bindingContinuations: [continuation],
        pending: {
          pendingContinuationId: receipt.pendingContinuationId,
          target: { kind: 'CANDIDATE', profile },
        },
      });
      expect(readHostLocalOwnedCharacters(db, device, profile.targetLocalOwnerId)).toEqual(
        originals.map((row) => row.sourceUuid),
      );
      expect(readHostLocalOwnedCharacters(db, device, other.targetLocalOwnerId)).toEqual([]);
      expect(() =>
        bindHostLocalFinals(
          db,
          device,
          { ...command, payload: { ...payload, targetLocalOwnerId: other.targetLocalOwnerId } },
          allow,
        ),
      ).toThrow();
      expect(() =>
        cancelHostLocalCandidateCurtain(
          db,
          device,
          {
            commandId: randomUUID(),
            expectedRevision: state().revision,
            handoffId: firstTarget.handoffId,
            signedReturnContext: firstTarget.signedReturnContext,
          },
          allow,
        ),
      ).toThrow();
      const later = {
        commandId: randomUUID(),
        expectedRevision: state().revision,
        handoffId: firstTarget.handoffId,
        signedReturnContext: firstTarget.signedReturnContext,
        pendingContinuationId: receipt.pendingContinuationId,
      };
      expect(() =>
        deferHostLocalBinding(db, device, { ...later, pendingContinuationId: randomUUID() }, allow),
      ).toThrow();
      deferHostLocalBinding(db, device, later, allow);
      expect(state().pending).toMatchObject({ bindingPhase: 'GM_RETURN', target: { kind: 'GM' } });
      ackHostLocalSeatHandoff(db, device, ackInput(), allow);
      db.close();
      db = openPersistenceDatabase(path);
      expect(state().bindingContinuations).toEqual([continuation]);
      expect(readHostBindingContinuations(db, device, origin)).toEqual([continuation]);
      expect(hostLocalProfileHasFinal(db, device, profile.targetLocalOwnerId)).toBe(true);
      expect(hostLocalProfileHasFinal(db, device, other.targetLocalOwnerId)).toBe(false);
      expect(
        hostLocalProfileHasPendingBinding(
          db,
          device,
          profile.targetLocalOwnerId,
          origin.campaignId,
        ),
      ).toBe(true);
      expect(
        hostLocalProfileHasPendingBinding(db, device, other.targetLocalOwnerId, origin.campaignId),
      ).toBe(false);
      expect(
        readHostBindingContinuations(db, device, { ...origin, campaignId: randomUUID() }),
      ).toEqual([]);
      expect(
        readHostBindingContinuations(db, device, { ...origin, gmDeliveryProof: sha('other') }),
      ).toEqual([]);
      open();
      selectHostSeatProfile(
        db,
        device,
        { ...mutation(), targetLocalOwnerId: profile.targetLocalOwnerId },
        allow,
      );
      const setupBeforeReentry = state();
      expect(() =>
        beginHostLocalSeatHandoff(
          db,
          device,
          {
            ...mutation(),
            target: {
              kind: 'CANDIDATE',
              origin,
              profile,
              basis: 'EXISTING_OWNER_LIBRARY',
              networkScopeIdOrNull: null,
              requestOrNull: null,
            },
          },
          allow,
        ),
      ).toThrow(expect.objectContaining({ code: 'FOREIGN_OWNER' }));
      expect(state()).toEqual(setupBeforeReentry);
      selectHostSeatProfile(
        db,
        device,
        { ...mutation(), targetLocalOwnerId: other.targetLocalOwnerId },
        allow,
      );
      beginHostLocalSeatHandoff(
        db,
        device,
        { ...mutation(), target: { ...selectTarget, profile: other } },
        allow,
      );
      ackHostLocalSeatHandoff(db, device, ackInput(), allow);
      const otherSelector = state();
      expect(() =>
        selectHostBindingFinals(db, device, { ...mutation(), selectedFinals: originals }, allow),
      ).toThrow();
      expect(state()).toEqual(otherSelector);
      beginHostLocalSeatHandoff(
        db,
        device,
        { ...mutation(), target: { kind: 'GM', origin, destinationFormId: origin.returnFormId } },
        allow,
      );
      ackHostLocalSeatHandoff(db, device, ackInput(), allow);
      const resume = { ...mutation(), origin, continuation };
      expect(() =>
        resumeHostLocalBinding(
          db,
          device,
          { ...resume, continuation: { ...continuation, ...other } },
          allow,
        ),
      ).toThrow();
      resumeHostLocalBinding(db, device, resume, allow);
      const returnedTarget = state().pending!;
      expect(returnedTarget.handoffId).not.toBe(firstTarget.handoffId);
      expect(returnedTarget.signedReturnContext).not.toBe(firstTarget.signedReturnContext);
      expect(returnedTarget.pendingContinuationId).toBe(firstTarget.pendingContinuationId);
      const targetAck = ackInput();
      expect(() =>
        ackHostLocalSeatHandoff(
          db,
          device,
          {
            ...targetAck,
            handoffId: firstTarget.handoffId,
            signedReturnContext: firstTarget.signedReturnContext,
          },
          allow,
        ),
      ).toThrow();
      ackHostLocalSeatHandoff(db, device, targetAck, allow);
      const final = state();
      expect(final).toMatchObject({
        active: { kind: 'CANDIDATE', profile },
        candidateSelectionOrNull: { formId: 'APP-004' },
        bindingContinuations: [],
        selectorOrNull: null,
      });
      expect(bindHostLocalFinals(db, device, command, allow)).toEqual({ ...bound, replayed: true });
      expect(ackHostLocalSeatHandoff(db, device, firstAck, allow).replayed).toBe(true);
      expect(state()).toEqual(final);
      db.close();
      db = openPersistenceDatabase(path);
      expect(state().candidateFromBinding).toBe(true);
      expect(() =>
        beginHostLocalSeatHandoff(
          db,
          device,
          { ...mutation(), target: { kind: 'GM', origin, destinationFormId: origin.returnFormId } },
          allow,
        ),
      ).toThrow();
      expect(() =>
        beginHostLocalSeatHandoff(
          db,
          device,
          {
            ...mutation(),
            commandId: 'host-seat-begin:' + randomUUID(),
            target: { kind: 'GM', origin, destinationFormId: 'NET-017' },
          },
          allow,
        ),
      ).toThrow();
      expect(
        hostLocalProfileReturnedBeforeSubmit(
          db,
          device,
          profile.targetLocalOwnerId,
          origin.campaignId,
        ),
      ).toBe(false);
      expect(state()).toEqual(final);
      expect(readHostLocalOwnedCharacters(db, device, profile.targetLocalOwnerId)).toEqual(
        originals.map((row) => row.sourceUuid),
      );
      expect(readHostLocalOwnedCharacters(db, device, other.targetLocalOwnerId)).toEqual([]);
      expect(sourceBytes()).toBe(before);
      expect(db.prepare('SELECT 1 FROM campaign_character_copy').get()).toBeUndefined();
      resetDeviceIdentity(db, allow);
      const reset = installSeatIdentity(db);
      expect(readHostLocalOwnedCharacters(db, reset, profile.targetLocalOwnerId)).toEqual([]);
      expect(readHostLocalSeatHandoff(db, reset).profiles).toEqual([]);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

function storedCampaign(db: ReturnType<typeof openPersistenceDatabase>, owner: string) {
  const gmContextId = randomUUID(),
    campaignId = randomUUID(),
    draftId = randomUUID();
  const master = ensureLocalGmProfile(
    db,
    { ownerDeviceId: owner, masterProfileId: randomUUID() },
    allow,
  );
  createLocalGmContext(
    db,
    {
      ownerDeviceId: owner,
      gmLocalContextId: gmContextId,
      masterProfileId: master.masterProfileId,
    },
    allow,
  );
  const zero = { stateRevision: 0, projectionRevision: 0, actorVisibilityRevision: 0 };
  createCampaignDraft(
    db,
    { gmLocalContextId: gmContextId, campaignDraftId: draftId, expectedRevisions: zero },
    allow,
  );
  const current = () => readCampaignDraft(db, gmContextId, draftId);
  const vector = (row: typeof zero) => ({
    stateRevision: row.stateRevision,
    projectionRevision: row.projectionRevision,
    actorVisibilityRevision: row.actorVisibilityRevision,
  });
  for (const [form, variant, values] of [
    ['CMP-001', 'METADATA', { title: 'Library', description: null, art: null }],
    [
      'CMP-002',
      'HOST',
      {
        activePlayerCapacity: 3,
        hostPort: 31770,
        hostAddress: '127.0.0.1',
        networkInterface: 'loopback',
      },
    ],
    ['CMP-003', 'SECRET', { secretProvided: true }],
    ['CMP-004', 'MODE', { defaultFutureRollMode: 'AUTO' }],
    ['CMP-005', null, null],
  ] as const) {
    let draft = current();
    if (draft.formId !== form) {
      navigateCampaignDraft(
        db,
        {
          gmLocalContextId: gmContextId,
          campaignDraftId: draftId,
          expectedDraftRevision: draft.draftRevision,
          expectedRevisions: vector(draft),
          sourceFormId: draft.formId,
          targetFormId: form,
        },
        allow,
      );
      draft = current();
    }
    if (variant !== null) {
      commitCampaignDraftUpdate(
        db,
        {
          request: {
            protocolVersion: 3,
            messageType: 'campaign.draft.replace',
            draftUpdateId: randomUUID(),
            scope: { gmLocalContextId: gmContextId, campaignDraftId: draftId, sourceFormId: form },
            expectedDraftRevision: draft.draftRevision,
            expectedRevisions: vector(draft),
            variant,
            values,
          } as RedactedCampaignDraftRequest,
          ...(variant === 'SECRET'
            ? {
                secretUpdate: {
                  kind: 'REPLACE' as const,
                  preparedVerifier: { opaqueKdf: 'fixture' },
                },
              }
            : {}),
        },
        allow,
      );
    }
  }
  const draft = current();
  commitCampaignCreation(
    db,
    {
      campaignId,
      receiptId: randomUUID(),
      createdAt: '2026-10-30T10:00:00.000Z',
      baselineVersion: 'fixture',
      qrPayload: campaignQrPayload('127.0.0.1', 31770, campaignId),
      request: {
        protocolVersion: 1,
        messageType: 'command.request',
        role: 'gm',
        commandId: randomUUID(),
        commandKind: 'workflow-command',
        workflowCommandId: 'UI-CMD-CAMPAIGN-CREATE',
        expectedRevisions: vector(draft),
        payload: {
          stage: 'CAMPAIGN_CREATE',
          sourceFormId: 'CMP-005',
          gmLocalContextId: gmContextId,
          campaignDraftId: draftId,
          draftRevision: draft.draftRevision,
          preflightLeaseId: randomUUID(),
        },
      },
    },
    allow,
  );
  return { gmContextId, campaignId, gmDeliveryProof: sha(randomUUID()), returnFormId: 'CMP-009' };
}

it.each(['CANCEL', 'DECLINE', 'GM_REJECT', 'PLAYER_DECLINE', 'ACCEPT'] as const)(
  'reopens the signed local import handoff and limits %s to its addressed proof',
  (outcome) => {
    const dir = mkdtempSync(join(tmpdir(), 'host-import-seat-'));
    const path = join(dir, 'host.sqlite');
    let db = openPersistenceDatabase(path);
    try {
      const device = installSeatIdentity(db);
      const state = () => readHostLocalSeatHandoff(db, device);
      const reopen = () => {
        const previous = state();
        db.close();
        db = openPersistenceDatabase(path);
        expect(state()).toEqual(previous);
      };
      const mutate = () => ({
        commandId: randomUUID(),
        expectedRevision: state().revision,
        activeProof: state().activeProof,
      });
      const ack = () => {
        const pending = state().pending!;
        const gm = pending.target.kind === 'GM';
        const returning =
          pending.importPhase === 'GM_RETURN' ||
          (pending.target.kind === 'GM' && pending.target.destinationFormId === 'CMP-009');
        const message = {
          commandId: randomUUID(),
          expectedRevision: state().revision,
          handoffId: pending.handoffId,
          signedReturnContext: pending.signedReturnContext,
          role: gm ? ('gm' as const) : ('player' as const),
          decision: returning ? ('RETURN_INITIATOR' as const) : ('ACTIVATE_TARGET' as const),
          recipientProof: sha(randomUUID()),
        };
        expect(() =>
          ackHostLocalSeatHandoff(
            db,
            device,
            { ...message, decision: returning ? 'ACTIVATE_TARGET' : 'RETURN_INITIATOR' },
            allow,
          ),
        ).toThrow();
        const { receipt } = ackHostLocalSeatHandoff(db, device, message, allow);
        expect(ackHostLocalSeatHandoff(db, device, message, allow)).toEqual({
          receipt,
          replayed: true,
        });
        const recovered = readHostImportAck(db, device, message.recipientProof, message.commandId);
        if (pending.importPhase || pending.target.kind === 'PLAYER')
          expect(recovered).toEqual(receipt);
        else expect(recovered).toBeNull();
        expect(readHostImportAck(db, device, sha('other'), message.commandId)).toBeNull();
        return message;
      };
      const origin = storedCampaign(db, device);
      const { campaignId } = origin;
      const profile = { targetLocalOwnerId: randomUUID(), targetProfileLabel: 'Shared name' };
      const { targetLocalOwnerId } = profile;
      const isWaiting = () =>
        hostLocalProfileHasPendingImport(db, device, targetLocalOwnerId, campaignId);
      const canReenter = () =>
        hostLocalProfileCanReenter(db, device, targetLocalOwnerId, campaignId);
      const canResume = () =>
        hostLocalProfileReturnedBeforeSubmit(db, device, targetLocalOwnerId, campaignId);
      const ordinary = () =>
        beginHostLocalSeatHandoff(
          db,
          device,
          {
            ...mutate(),
            target: {
              kind: 'CANDIDATE',
              profile,
              origin,
              networkScopeIdOrNull: null,
              requestOrNull: null,
            },
          },
          allow,
        );
      openHostLocalSeatSetup(
        db,
        device,
        { ...mutate(), origin, setupProof: sha(randomUUID()) },
        allow,
      );
      for (const p of [profile, { ...profile, targetLocalOwnerId: randomUUID() }])
        createHostSeatProfile(db, device, { ...mutate(), origin, profile: p }, allow);
      if (outcome === 'GM_REJECT') {
        // Establish both a real pre-SUBMIT return and a re-enterable FINAL before the import.
        selectHostSeatProfile(db, device, { ...mutate(), targetLocalOwnerId }, allow);
        ordinary();
        ack();
        const localCharacterId = randomUUID();
        const checkpointId = randomUUID();
        const candidateAckReceiptId = state().candidateAckReceiptIdOrNull!;
        commitNewLocalCharacterCheckpoint(
          db,
          localCharacterId,
          checkpointId,
          (create) => create('DRAFT', '{}'),
          {
            bindOwnerToDeviceId: device,
            recordHostLocalBirth: () => {
              recordHostLocalCharacterBirth(
                db,
                device,
                { ...mutate(), localCharacterId, checkpointId, candidateAckReceiptId },
                allow,
              );
            },
          },
        );
        commitLocalCharacterCheckpoint(db, localCharacterId, checkpointId, (update) =>
          update(
            { lifecycleState: 'FINAL' },
            { stateChanged: true, projectionChanged: true, actorVisibilityChanged: false },
          ),
        );
        beginHostLocalSeatHandoff(
          db,
          device,
          { ...mutate(), target: { kind: 'GM', origin, destinationFormId: 'CMP-009' } },
          allow,
        );
        ack();
        expect(canReenter()).toBe(true);
        expect(canResume()).toBe(true);
      } else returnHostSeatSetup(db, device, { ...mutate(), formId: 'CMP-009' }, allow);
      const [addressed, other] = readHostImportRecipients(db, campaignId);
      expect(addressed).toMatchObject(profile);
      expect(addressed!.localControllerSeatId).not.toBe(other!.localControllerSeatId);
      const address = {
        returnMode: 'LOCAL_HANDOFF' as const,
        campaignId,
        controllingDeviceId: device,
        controllerSeat: addressed!.localControllerSeatId,
        claimingPlayerId: profile.targetLocalOwnerId,
        label: profile.targetProfileLabel,
      };
      const offer = { candidateId: randomUUID(), offerId: randomUUID(), offerRevision: 1 };
      const imported: HostSeatImport = {
        address,
        ...offer,
        handoffIdOrNull: randomUUID(),
        deliveryId: randomUUID(),
        ownerClaimReceiptIdOrNull: null,
        destinationFormId: 'NET-028',
      };
      // Isolate the signed seat chain from the independent import and admission journals.
      // Every journal read, signature, guard, savepoint and disk reopen of the seat is real.
      const current: LocalImportCurrent = {
        ...offer,
        returnMode: 'LOCAL_HANDOFF',
        returnFormId: 'PLY-030',
        handoffIdOrNull: imported.handoffIdOrNull,
        sourceUuid: randomUUID(),
        documentChecksum: sha('source'),
        signature: Buffer.alloc(64).toString('base64'),
        name: 'Owner only',
        authorityRevision: 0,
        receiptOrNull: null,
      };
      const recipient = vi.spyOn(ownerLinks, 'readLocalImportRecipient').mockReturnValue(current);
      const admission = vi.spyOn(importAdmission, 'readLocalImportResult').mockReturnValue(null);
      const roster = vi.spyOn(importAdmission, 'readLocalImportRoster').mockReturnValue([]);
      const offerCommand = randomUUID();
      const begin = { ...mutate(), imported, commandId: 'host-import:' + offerCommand };
      const wrong = { ...address, controllerSeat: other!.localControllerSeatId };
      expect(() =>
        beginHostImportHandoff(
          db,
          device,
          { ...begin, imported: { ...imported, address: wrong } },
          allow,
        ),
      ).toThrow();
      const previous = state();
      expect(() =>
        db.transaction(() => {
          beginHostImportHandoff(db, device, begin, allow);
          throw new Error('injected offer rollback');
        })(),
      ).toThrow('injected offer rollback');
      expect(state()).toEqual(previous);
      beginHostImportHandoff(db, device, begin, allow);
      expect(state().pending).toMatchObject({
        handoffId: imported.handoffIdOrNull,
        importPhase: 'CLAIM',
        target: { imported, profile },
      });
      expect(readHostImportIssuer(db, device, previous.activeProof!, offerCommand)).toMatchObject({
        role: 'GM',
        revision: previous.revision,
        origin,
        imported,
      });
      expect(readHostImportIssuer(db, device, sha('foreign'), offerCommand)).toBeNull();
      reopen();
      const offered = state();
      const stale = {
        commandId: randomUUID(),
        expectedRevision: offered.revision,
        handoffId: offered.pending!.handoffId,
        signedReturnContext: offered.pending!.signedReturnContext,
        role: 'player' as const,
        decision: 'ACTIVATE_TARGET' as const,
        recipientProof: sha(randomUUID()),
      };
      for (const change of [
        { expectedRevision: offered.revision - 1 },
        { signedReturnContext: 'another signature' },
        { handoffId: randomUUID() },
      ])
        expect(() => ackHostLocalSeatHandoff(db, device, { ...stale, ...change }, allow)).toThrow();
      recipient.mockReturnValueOnce(null);
      expect(() => ackHostLocalSeatHandoff(db, device, stale, allow)).toThrow();
      expect(state()).toEqual(offered);
      const firstAck = ack();
      expect(state().candidateSelectionOrNull).toBeNull();
      expect(() =>
        selectHostLocalFinals(
          db,
          device,
          { ...mutate(), selectedSourceUuids: [], formId: 'APP-004' },
          allow,
        ),
      ).toThrow();
      const deliver = () =>
        markHostImportDelivered(
          db,
          device,
          { ...mutate(), commandId: 'host-import-shown:' + state().activeReceiptIdOrNull! },
          allow,
        );
      deliver();
      reopen();
      expect(state().importDelivered).toBe(true);
      if (outcome === 'CANCEL') {
        restoreHostImportCurtain(db, device, mutate(), allow);
        const pending = state().pending!;
        expect(pending.handoffId).not.toBe(firstAck.handoffId);
        expect(
          readHostImportAck(db, device, firstAck.recipientProof, firstAck.commandId),
        ).toBeNull();
        expect(() => ackHostLocalSeatHandoff(db, device, firstAck, allow)).not.toThrow();
        expect(state().active).toBeNull();
        cancelHostLocalCandidateCurtain(
          db,
          device,
          {
            commandId: randomUUID(),
            expectedRevision: state().revision,
            handoffId: pending.handoffId,
            signedReturnContext: pending.signedReturnContext,
          },
          allow,
        );
        expect(state().pending?.target).toMatchObject({ kind: 'GM', destinationFormId: 'GM-002' });
        ack();
        expect(() =>
          beginHostImportHandoff(db, device, { ...mutate(), imported }, allow),
        ).toThrow();
        return;
      }
      const decision = outcome === 'DECLINE' ? 'DECLINE' : 'CLAIM';
      const receipt: ImportOwnerReceipt = {
        ...offer,
        commandId: randomUUID(),
        requestSha256: sha('request'),
        decision,
        ownerClaimReceiptId: randomUUID(),
        admissionBatchId: decision === 'CLAIM' ? randomUUID() : null,
        campaignCharacterId: decision === 'CLAIM' ? randomUUID() : null,
      };
      const back = { ...mutate(), receipt, commandId: 'host-import:' + receipt.commandId };
      expect(() => returnHostImportHandoff(db, device, back, allow)).toThrow();
      recipient.mockReturnValue({ ...current, receiptOrNull: receipt });
      expect(() => restoreHostImportCurtain(db, device, mutate(), allow)).toThrow();
      const beforeReturn = state();
      expect(() =>
        db.transaction(() => {
          returnHostImportHandoff(db, device, back, allow);
          throw new Error('injected decision rollback');
        })(),
      ).toThrow('injected decision rollback');
      expect(state()).toEqual(beforeReturn);
      expect(
        readHostImportIssuer(db, device, firstAck.recipientProof, receipt.commandId),
      ).toBeNull();
      db.transaction(() => returnHostImportHandoff(db, device, back, allow))();
      reopen();
      expect(state().pending).toMatchObject({
        importPhase: 'GM_RETURN',
        target: {
          kind: 'GM',
          origin,
          destinationFormId: decision === 'CLAIM' ? 'NET-017' : 'GM-002',
        },
      });
      expect(
        readHostImportIssuer(db, device, firstAck.recipientProof, receipt.commandId),
      ).toMatchObject({
        role: 'CANDIDATE',
        revision: back.expectedRevision,
      });
      expect(() =>
        returnHostImportHandoff(
          db,
          device,
          { ...back, receipt: { ...receipt, ownerClaimReceiptId: randomUUID() } },
          allow,
        ),
      ).toThrow();
      ack();
      expect(returnHostImportHandoff(db, device, back, allow).replayed).toBe(true);
      expect(state().active?.kind).toBe('GM');
      expect(isWaiting()).toBe(outcome !== 'DECLINE');
      if (outcome === 'DECLINE') return;
      const second: HostSeatImport = {
        ...imported,
        destinationFormId: outcome === 'GM_REJECT' ? 'NET-007' : 'NET-027',
        ownerClaimReceiptIdOrNull: receipt.ownerClaimReceiptId,
        deliveryId: randomUUID(),
      };
      const next = { ...mutate(), imported: second };
      expect(() => beginHostImportHandoff(db, device, next, allow)).toThrow();
      const gmId = randomUUID();
      admission.mockReturnValue({
        formId: second.destinationFormId === 'NET-007' ? 'NET-007' : 'NET-027',
        decisionReceiptId: gmId,
      });
      const replacement: HostSeatImport = {
        ...imported,
        candidateId: randomUUID(),
        offerId: randomUUID(),
        deliveryId: randomUUID(),
        handoffIdOrNull: randomUUID(),
      };
      const offerAgain = () => {
        recipient.mockReturnValueOnce({
          ...current,
          candidateId: replacement.candidateId,
          offerId: replacement.offerId,
          handoffIdOrNull: replacement.handoffIdOrNull,
        });
        beginHostImportHandoff(db, device, { ...mutate(), imported: replacement }, allow);
      };
      if (outcome === 'GM_REJECT') {
        reopen();
        const waiting = state();
        expect(isWaiting()).toBe(true);
        expect(
          hostLocalProfileHasPendingImport(db, device, other!.targetLocalOwnerId, campaignId),
        ).toBe(false);
        expect(hostLocalProfileHasPendingImport(db, device, targetLocalOwnerId, randomUUID())).toBe(
          false,
        );
        expect(canResume()).toBe(false);
        expect(canReenter()).toBe(false);
        expect(ordinary).toThrow();
        expect(offerAgain).toThrow();
        expect(() =>
          db.transaction(() => {
            openHostLocalSeatSetup(
              db,
              device,
              { ...mutate(), origin, mode: 'BIND_EXISTING', setupProof: sha(randomUUID()) },
              allow,
            );
            expect(() =>
              selectHostSeatProfile(db, device, { ...mutate(), targetLocalOwnerId }, allow),
            ).toThrow();
            selectHostSeatProfile(
              db,
              device,
              { ...mutate(), targetLocalOwnerId: other!.targetLocalOwnerId },
              allow,
            );
            throw new Error('rollback setup probe');
          })(),
        ).toThrow('rollback setup probe');
        expect(state()).toEqual(waiting);
      }
      beginHostImportHandoff(db, device, next, allow);
      expect(state().pending?.importPhase).toBe('ADMISSION');
      expect(state().pending?.handoffId).not.toBe(imported.handoffIdOrNull);
      reopen();
      expect(isWaiting()).toBe(true);
      const admissionAck = ack();
      expect(state().importDelivered).toBe(true);
      expect(isWaiting()).toBe(false);
      const admissionReceiptId = outcome === 'GM_REJECT' ? gmId : randomUUID();
      if (outcome !== 'ACCEPT') {
        admission.mockReturnValue({ formId: 'NET-007', decisionReceiptId: admissionReceiptId });
        expect(() =>
          returnHostImportHandoff(db, device, { ...mutate(), receipt }, allow),
        ).toThrow();
        returnHostImportHandoff(db, device, { ...mutate(), receipt, admissionReceiptId }, allow);
        ack();
        expect(state().active).toEqual({ kind: 'GM', origin, destinationFormId: 'NET-017' });
        if (outcome === 'GM_REJECT') {
          reopen();
          expect(canResume()).toBe(true);
          expect(canReenter()).toBe(true);
          expect(() =>
            beginHostImportHandoff(
              db,
              device,
              { ...mutate(), imported: { ...second, deliveryId: randomUUID() } },
              allow,
            ),
          ).toThrow();
          offerAgain();
          expect(state().pending?.target).toMatchObject({ imported: replacement, profile });
        }
        return;
      }
      admission.mockReturnValue({ formId: 'NET-006', decisionReceiptId: admissionReceiptId });
      const target = {
        kind: 'PLAYER' as const,
        origin,
        profile,
        localControllerSeatId: address.controllerSeat,
        admissionReceiptId,
        imported: second,
        destinationFormId: 'NET-006' as const,
        sceneIdOrNull: null,
        networkScopeId: second.deliveryId,
      };
      expect(() => promoteHostLocalSeat(db, device, { ...mutate(), target }, allow)).toThrow();
      const admitted = {
        ...offer,
        admissionHandoffId: state().activeHandoffIdOrNull!,
        handoffIdOrNull: imported.handoffIdOrNull,
        address,
        binding: {
          campaignId,
          networkScopeId: receipt.admissionBatchId!,
          localControllerSeatId: address.controllerSeat,
          campaignCharacterId: receipt.campaignCharacterId!,
          admissionReceiptId,
        },
        diff: {
          sourceUuid: current.sourceUuid,
          characterName: current.name,
          get afterSheet(): never {
            throw Error('A handoff must not read the mechanical sheet');
          },
        },
        profileOwnerId: profile.targetLocalOwnerId,
        ownerClaimReceiptId: receipt.ownerClaimReceiptId,
      };
      roster.mockReturnValue([{ ...admitted, admissionHandoffId: firstAck.handoffId }]);
      expect(() => promoteHostLocalSeat(db, device, { ...mutate(), target }, allow)).toThrow();
      roster.mockReturnValue([admitted]);
      db.transaction(() => promoteHostLocalSeat(db, device, { ...mutate(), target }, allow))();
      reopen();
      expect(state().active).toEqual(target);
      expect(readHostLocalRoster(db, device, campaignId)[0]?.binding.networkScopeId).toBe(
        second.deliveryId,
      );
      expect(readHostLocalCharacterOwner(db, device, current.sourceUuid)).toBeNull();
      beginHostLocalSeatHandoff(
        db,
        device,
        { ...mutate(), target: { kind: 'GM', origin, destinationFormId: 'NET-016' } },
        allow,
      );
      expect(state().pending?.importPhase).toBeUndefined();
      ack();
      beginHostLocalSeatHandoff(db, device, { ...mutate(), target }, allow);
      const lobbyAck = ack();
      expect(lobbyAck.handoffId).not.toBe(admissionAck.handoffId);
      reopen();
      expect(
        readHostImportAck(db, device, lobbyAck.recipientProof, lobbyAck.commandId),
      ).toMatchObject({
        handoffId: lobbyAck.handoffId,
        receiptId: state().activeReceiptIdOrNull,
      });
      expect(
        readHostImportAck(db, device, admissionAck.recipientProof, admissionAck.commandId),
      ).toBeNull();
    } finally {
      vi.restoreAllMocks();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it('reopens an addressed existing library from creation and preserves earlier receipts without enabling a fresh-bootstrap return', () => {
  const dir = mkdtempSync(join(tmpdir(), 'host-owner-reentry-'));
  const path = join(dir, 'local.sqlite');
  let db = openPersistenceDatabase(path);
  try {
    const device = installSeatIdentity(db);
    const state = () => readHostLocalSeatHandoff(db, device);
    const mutate = () => ({
      commandId: randomUUID(),
      expectedRevision: state().revision,
      activeProof: state().activeProof,
    });
    const originA = storedCampaign(db, device);
    const profile = { targetLocalOwnerId: randomUUID(), targetProfileLabel: 'Same' };
    const other = { ...profile, targetLocalOwnerId: randomUUID() };
    const oldCandidate = {
      kind: 'CANDIDATE',
      origin: originA,
      profile,
      networkScopeIdOrNull: null,
      requestOrNull: null,
    } as const;
    const begin = (target: HostLocalSeatTarget) =>
      beginHostLocalSeatHandoff(db, device, { ...mutate(), target }, allow);
    const ackInput = () => {
      const pending = state().pending!;
      const returning = pending.target.kind === 'GM';
      return {
        commandId: randomUUID(),
        expectedRevision: state().revision,
        handoffId: pending.handoffId,
        signedReturnContext: pending.signedReturnContext,
        recipientProof: sha(randomUUID()),
        role: returning ? ('gm' as const) : ('player' as const),
        decision: returning ? ('RETURN_INITIATOR' as const) : ('ACTIVATE_TARGET' as const),
      };
    };
    openHostLocalSeatSetup(
      db,
      device,
      { ...mutate(), origin: originA, setupProof: sha(randomUUID()) },
      allow,
    );
    for (const p of [profile, other])
      createHostSeatProfile(db, device, { ...mutate(), origin: originA, profile: p }, allow);
    expect(state().setupOrNull?.selectedProfileOrNull).toEqual(other);
    selectHostSeatProfile(
      db,
      device,
      { ...mutate(), targetLocalOwnerId: profile.targetLocalOwnerId },
      allow,
    );
    expect(state().setupOrNull?.selectedProfileOrNull).toEqual(profile);
    begin(oldCandidate);
    const first = ackHostLocalSeatHandoff(db, device, ackInput(), allow);
    const id = randomUUID(),
      checkpointId = randomUUID();
    commitNewLocalCharacterCheckpoint(db, id, checkpointId, (create) => create('DRAFT', '{}'), {
      bindOwnerToDeviceId: device,
      recordHostLocalBirth: () => {
        recordHostLocalCharacterBirth(
          db,
          device,
          {
            ...mutate(),
            localCharacterId: id,
            checkpointId,
            candidateAckReceiptId: first.receipt.receiptId,
          },
          allow,
        );
      },
    });
    begin({ kind: 'GM', origin: originA, destinationFormId: 'CMP-009' });
    ackHostLocalSeatHandoff(db, device, ackInput(), allow);
    const origin = storedCampaign(db, device);
    const gm = { kind: 'GM', origin, destinationFormId: 'CMP-009' } as const;
    const candidate = { ...oldCandidate, origin };
    const existing = { ...candidate, basis: 'EXISTING_OWNER_LIBRARY' } as const;
    const setup = {
      ...mutate(),
      origin,
      setupProof: sha(randomUUID()),
      mode: 'BIND_EXISTING',
    } as const;
    const beforeSwitch = state();
    const oldEvents = () =>
      db
        .prepare(
          'SELECT * FROM local_seat_handoff_event WHERE owner_device_id=? AND revision<=? ORDER BY revision',
        )
        .all(device, beforeSwitch.revision);
    const originalEvents = oldEvents();
    expect(readHostLocalCampaignRelease(db, device, originA)).toBeNull();
    expect(() => openHostLocalSeatSetup(db, device, setup, allow)).toThrow();
    expect(() =>
      openHostLocalSeatSetup(
        db,
        device,
        { ...setup, releaseFrom: { origin: originA, checkpointSha256: sha('not released') } },
        allow,
      ),
    ).toThrow();
    expect(state()).toEqual(beforeSwitch);
    seedUnsupportedLifecycle(db, originA.campaignId, 'COMPLETED');
    const releaseFrom = readHostLocalCampaignRelease(db, device, originA)!;
    expect(releaseFrom.origin).toEqual(originA);
    const scope = { ownerDeviceId: device, networkScopeId: randomUUID() };
    commitLocalNetworkTabEntry(
      db,
      {
        ...scope,
        tabId: randomUUID(),
        entryCommandId: randomUUID(),
        entryReceiptId: randomUUID(),
        sourceContextId: randomUUID(),
        sourceRevisions: { stateRevision: 0, projectionRevision: 0, actorVisibilityRevision: 0 },
      },
      allow,
    );
    const network = (mutation: LocalNetworkMutation) => {
      const current = readLocalNetworkApplication(db, scope);
      return commitLocalNetworkMutation(
        db,
        {
          ...scope,
          eventId: randomUUID(),
          receiptId: randomUUID(),
          expectedDraftRevision: current.draftRevision,
          expectedRevisions: {
            stateRevision: current.stateRevision,
            projectionRevision: current.projectionRevision,
            actorVisibilityRevision: current.actorVisibilityRevision,
          },
          clientRequestJsonOrNull:
            mutation.kind === 'INTENT'
              ? mutation.intent.clientRequestJson
              : mutation.kind === 'ACKNOWLEDGE'
                ? null
                : storage.canonical({ mutation }),
          mutation,
        },
        allow,
      );
    };
    function openOrdinaryRequest(campaignId: string) {
      const attemptId = randomUUID(),
        commandId = randomUUID();
      const semanticBodyJson = storage.canonical({
        operation: 'CONNECTION_OPEN',
        attemptId,
        commandId,
      });
      network({
        kind: 'NAVIGATE',
        targetFormId: 'NET-002',
        plannedAttemptIdOrNull: attemptId,
        singleCandidateOrNull: null,
      });
      network({ kind: 'ADDRESS', addressOrQrPayload: '127.0.0.1:31770' });
      network({
        kind: 'INTENT',
        intent: {
          operation: 'OPEN',
          campaignId,
          commandId,
          attemptId,
          canonicalOrigin: 'http://127.0.0.1:31770',
          semanticBodyJson,
          clientRequestJson: storage.canonical({
            contextId: 'fixture-context',
            sourceFormId: 'NET-002',
          }),
        },
      });
      return {
        commandId,
        settle: () =>
          network({
            kind: 'ACKNOWLEDGE',
            acknowledgement: {
              operation: 'OPEN_FAILURE',
              commandId,
              attemptId,
              semanticBodySha256: sha(semanticBodyJson),
              code: 'PEER_UNAVAILABLE',
              proofKind: 'FENCED_ABSENT',
              verifiedReceipt: { fenced: true, attemptId },
            },
          }),
      };
    }
    const pendingA = openOrdinaryRequest(originA.campaignId);
    db.close();
    db = openPersistenceDatabase(path);
    expect(readHostLocalCampaignRelease(db, device, originA)).toBeNull();
    expect(() => openHostLocalSeatSetup(db, device, { ...setup, releaseFrom }, allow)).toThrow();
    expect(readLocalNetworkApplication(db, scope).pendingCommandIdOrNull).toBe(pendingA.commandId);
    expect(state()).toEqual(beforeSwitch);
    pendingA.settle();
    expect(() =>
      openHostLocalSeatSetup(
        db,
        device,
        { ...setup, origin: { ...origin, gmContextId: originA.gmContextId }, releaseFrom },
        allow,
      ),
    ).toThrow();
    expect(state()).toEqual(beforeSwitch);
    openHostLocalSeatSetup(db, device, { ...setup, releaseFrom }, allow);
    selectHostSeatProfile(
      db,
      device,
      { ...mutate(), targetLocalOwnerId: profile.targetLocalOwnerId },
      allow,
    );
    expect(hostLocalProfileHasFinal(db, device, profile.targetLocalOwnerId)).toBe(false);
    expect(() => begin(existing)).toThrow();
    const { checkpoint: final } = commitLocalCharacterCheckpoint(db, id, checkpointId, (update) =>
      update(
        { lifecycleState: 'FINAL' },
        { stateChanged: true, projectionChanged: true, actorVisibilityChanged: false },
      ),
    );
    expect(hostLocalProfileHasFinal(db, device, profile.targetLocalOwnerId)).toBe(true);
    expect(hostLocalProfileHasFinal(db, device, other.targetLocalOwnerId)).toBe(false);
    expect(() => begin({ ...existing, profile: other })).toThrow();
    expect(() => begin(candidate)).toThrow();
    function withUnresolvedOrdinaryOpen(attempt: () => unknown) {
      const previous = state();
      const pendingB = openOrdinaryRequest(origin.campaignId);
      db.close();
      db = openPersistenceDatabase(path);
      expect(readLocalNetworkApplication(db, scope).pendingCommandIdOrNull).toBe(
        pendingB.commandId,
      );
      expect(hostLocalCampaignBoundarySafe(db, device, origin.campaignId)).toBe(false);
      expect(
        hostLocalProfileCanReenter(db, device, profile.targetLocalOwnerId, origin.campaignId),
      ).toBe(false);
      expect(() => attempt()).toThrow();
      expect(state()).toEqual(previous);
      pendingB.settle();
      expect(hostLocalCampaignBoundarySafe(db, device, origin.campaignId)).toBe(true);
    }
    const entry = { ...mutate(), target: existing };
    withUnresolvedOrdinaryOpen(() => beginHostLocalSeatHandoff(db, device, entry, allow));
    const issued = beginHostLocalSeatHandoff(db, device, entry, allow);
    expect(issued.receipt.ownerLibraryInstallationId).toBe(
      readDeviceInstallationIdentity(db, device)!.keyFingerprintSha256,
    );
    const targetAck = ackInput();
    withUnresolvedOrdinaryOpen(() => ackHostLocalSeatHandoff(db, device, targetAck, allow));
    db.close();
    db = openPersistenceDatabase(path);
    expect(state()).toMatchObject({ active: null, pending: { target: existing } });
    const before = state();
    function withDamagedCheckpoint(attempt: () => unknown) {
      const previous = state();
      const saved = db
        .prepare<[string], { snapshot_json: string }>(
          'SELECT snapshot_json FROM campaign_checkpoint WHERE campaign_id=?',
        )
        .get(origin.campaignId)!;
      const replaceSnapshot = db.prepare(
        'UPDATE campaign_checkpoint SET snapshot_json=? WHERE campaign_id=?',
      );
      replaceSnapshot.run('{}', origin.campaignId);
      expect(attempt).toThrow();
      expect(state()).toEqual(previous);
      replaceSnapshot.run(saved.snapshot_json, origin.campaignId);
    }
    withDamagedCheckpoint(() => ackHostLocalSeatHandoff(db, device, targetAck, allow));
    const pointer = db
      .prepare<[string], { context_id: string; record_json: string; record_sha256: string }>(
        'SELECT context_id,record_json,record_sha256 FROM local_gm_active_context WHERE owner_device_id=?',
      )
      .get(device)!;
    db.prepare('DELETE FROM local_gm_active_context WHERE owner_device_id=?').run(device);
    expect(() => ackHostLocalSeatHandoff(db, device, targetAck, allow)).toThrow();
    expect(state()).toEqual(before);
    db.prepare(
      'INSERT INTO local_gm_active_context(owner_device_id,context_id,record_json,record_sha256) VALUES(?,?,?,?)',
    ).run(device, pointer.context_id, pointer.record_json, pointer.record_sha256);
    const change = db.prepare(
      'UPDATE local_character SET lifecycle_state=? WHERE local_character_id=?',
    );
    change.run('DRAFT', id);
    expect(() => ackHostLocalSeatHandoff(db, device, targetAck, allow)).toThrow();
    expect(state()).toEqual(before);
    change.run('FINAL', id);
    const activated = ackHostLocalSeatHandoff(db, device, targetAck, allow);
    expect(() => begin(gm)).toThrow();
    selectHostLocalFinals(
      db,
      device,
      { ...mutate(), formId: 'APP-003', selectedSourceUuids: [] },
      allow,
    );
    withUnresolvedOrdinaryOpen(() => begin(gm));
    begin(gm);
    const gmAck = ackInput();
    withUnresolvedOrdinaryOpen(() => ackHostLocalSeatHandoff(db, device, gmAck, allow));
    ackHostLocalSeatHandoff(db, device, gmAck, allow);
    db.close();
    db = openPersistenceDatabase(path);
    const after = state();
    expect(
      hostLocalProfileReturnedBeforeSubmit(
        db,
        device,
        profile.targetLocalOwnerId,
        origin.campaignId,
      ),
    ).toBe(false);
    expect(beginHostLocalSeatHandoff(db, device, entry, allow)).toEqual({
      ...issued,
      replayed: true,
    });
    expect(ackHostLocalSeatHandoff(db, device, targetAck, allow)).toEqual({
      ...activated,
      replayed: true,
    });
    expect(state()).toEqual(after);
    expect(oldEvents()).toEqual(originalEvents);
    expect(loadLocalCharacterCheckpoint(db, id)).toEqual(final);
    expect(readHostLocalCharacterOwner(db, device, id)).toBe(profile.targetLocalOwnerId);
    expect(() => begin(candidate)).toThrow();

    openHostLocalSeatSetup(
      db,
      device,
      { ...mutate(), origin, setupProof: sha(randomUUID()), mode: 'BIND_EXISTING' },
      allow,
    );
    selectHostSeatProfile(
      db,
      device,
      { ...mutate(), targetLocalOwnerId: profile.targetLocalOwnerId },
      allow,
    );
    begin(existing);
    const oldAck = ackInput();
    const cancel = {
      commandId: randomUUID(),
      expectedRevision: oldAck.expectedRevision,
      handoffId: oldAck.handoffId,
      signedReturnContext: oldAck.signedReturnContext,
    };
    const cancelled = cancelHostLocalCandidateCurtain(db, device, cancel, allow);
    const returnAck = ackInput();
    expect(returnAck.handoffId).not.toBe(oldAck.handoffId);
    expect(state()).toMatchObject({ active: null, pending: { source: gm, target: gm } });
    expect(() => ackHostLocalSeatHandoff(db, device, oldAck, allow)).toThrow();
    const confirmReturn = () => ackHostLocalSeatHandoff(db, device, returnAck, allow);
    withUnresolvedOrdinaryOpen(confirmReturn);
    expect(cancelHostLocalCandidateCurtain(db, device, cancel, allow)).toEqual({
      ...cancelled,
      replayed: true,
    });
    withDamagedCheckpoint(confirmReturn);
    const confirmed = confirmReturn();
    expect(state()).toMatchObject({ active: gm, pending: null, candidateAckReceiptIdOrNull: null });
    expect(confirmReturn()).toEqual({ ...confirmed, replayed: true });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('confirms a first native GM destination from its exact signed setup return after reopen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'host-seat-gm-native-'));
  const file = join(dir, 'gm.sqlite');
  let db = openPersistenceDatabase(file);
  try {
    const device = installSeatIdentity(db);
    const proof = sha(randomUUID());
    openHostLocalSeatSetup(
      db,
      device,
      {
        commandId: randomUUID(),
        expectedRevision: 0,
        activeProof: null,
        setupProof: proof,
        origin: {
          gmContextId: randomUUID(),
          campaignId: randomUUID(),
          returnFormId: 'CMP-009',
          gmDeliveryProof: proof,
        },
      },
      allow,
    );
    const returned = returnHostSeatSetup(
      db,
      device,
      {
        commandId: randomUUID(),
        expectedRevision: 1,
        activeProof: proof,
        formId: 'PLY-027',
      },
      allow,
    ).receipt;
    db.close();
    db = openPersistenceDatabase(file);
    expect(readHostLocalSeatHandoff(db, device)).toMatchObject({
      gmDestinationConfirmed: false,
      activeReceiptIdOrNull: null,
      activeHandoffIdOrNull: null,
      setupReturnReceiptIdOrNull: returned.receiptId,
    });
    const shown = {
      commandId: 'host-local-setup-shown:' + returned.receiptId,
      expectedRevision: returned.revision,
      activeProof: proof,
      setupReturnReceiptId: returned.receiptId,
    };
    expect(() =>
      markHostLocalGmDestination(db, device, { ...shown, activeProof: sha(randomUUID()) }, allow),
    ).toThrow();
    const foreign = randomUUID();
    expect(() =>
      markHostLocalGmDestination(
        db,
        device,
        {
          ...shown,
          commandId: 'host-local-setup-shown:' + foreign,
          setupReturnReceiptId: foreign,
        },
        allow,
      ),
    ).toThrow();
    const original = markHostLocalGmDestination(db, device, shown, allow);
    db.close();
    db = openPersistenceDatabase(file);
    expect(readHostLocalSeatHandoff(db, device)).toMatchObject({
      gmDestinationConfirmed: true,
      activeReceiptIdOrNull: null,
      activeHandoffIdOrNull: null,
    });
    expect(markHostLocalGmDestination(db, device, shown, allow)).toEqual({
      receipt: original.receipt,
      replayed: true,
    });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('chooses the current signed handoff after a device reset that retained the previous installation journal', () => {
  const db = openPersistenceDatabase(':memory:');
  try {
    const setup = (device: string) =>
      openHostLocalSeatSetup(
        db,
        device,
        {
          commandId: randomUUID(),
          expectedRevision: 0,
          activeProof: null,
          setupProof: sha(randomUUID()),
          origin: {
            gmContextId: randomUUID(),
            campaignId: randomUUID(),
            returnFormId: 'CMP-009',
            gmDeliveryProof: sha(randomUUID()),
          },
        },
        allow,
      );
    const first = installSeatIdentity(db);
    const original = setup(first);
    expect(readHostLocalSeatHandoff(db, first).revision).toBe(original.receipt.revision);
    expect(hostLocalSeatPresentAtStartup(db)).toBe(true);
    resetDeviceIdentity(db, allow);
    const resetBytes = db.serialize();
    expect(ordinaryHandoffPresentAtStartup(db)).toBe(false);
    expect(hostLocalSeatPresentAtStartup(db)).toBe(false);
    expect(db.serialize().equals(resetBytes)).toBe(true);
    const current = installSeatIdentity(db);
    expect(current).not.toBe(first);
    expect(() => readHostLocalSeatHandoff(db, first)).toThrow(
      expect.objectContaining({ code: 'FOREIGN_OWNER' }),
    );
    expect(ordinaryHandoffPresentAtStartup(db)).toBe(false);
    expect(hostLocalSeatPresentAtStartup(db)).toBe(false);
    expect(readHostLocalSeatHandoff(db, current)).toMatchObject({ revision: 0, setupOrNull: null });
    const fresh = setup(current);
    const signedHeads = db
      .prepare('SELECT owner_device_id,command_id FROM local_seat_handoff_head')
      .all();
    expect(signedHeads).toHaveLength(2);
    expect(signedHeads).toContainEqual({
      owner_device_id: first,
      command_id: original.receipt.commandId,
    });
    expect(signedHeads).toContainEqual({
      owner_device_id: current,
      command_id: fresh.receipt.commandId,
    });
    expect(readHostLocalSeatHandoff(db, current).revision).toBe(fresh.receipt.revision);
    expect(hostLocalSeatPresentAtStartup(db)).toBe(true);
    db.prepare('UPDATE local_seat_handoff_head SET record_sha256=? WHERE owner_device_id=?').run(
      '0'.repeat(64),
      current,
    );
    expect(() => hostLocalSeatPresentAtStartup(db)).toThrow(
      expect.objectContaining({ code: 'CORRUPT_STORAGE' }),
    );
  } finally {
    db.close();
  }
});

it('restores a fresh local candidate at each curtain, isolates its checkpoint and returns the original ACK without granting its role again', () => {
  const directory = mkdtempSync(join(tmpdir(), 'symbiosis-host-seat-'));
  const path = join(directory, 'host.sqlite');
  let db = openPersistenceDatabase(path);
  try {
    const device = installSeatIdentity(db);
    const reopen = () => {
      db.close();
      db = openPersistenceDatabase(path);
    };
    const state = () => readHostLocalSeatHandoff(db, device);
    const revision = () => ({
      commandId: randomUUID(),
      expectedRevision: state().revision,
      activeProof: state().activeProof,
    });
    const origin = {
      gmContextId: randomUUID(),
      campaignId: randomUUID(),
      returnFormId: 'CMP-009',
      gmDeliveryProof: sha('gm'),
    };
    const profile = { targetLocalOwnerId: randomUUID(), targetProfileLabel: 'Один стол' };
    const other = {
      targetLocalOwnerId: randomUUID(),
      targetProfileLabel: profile.targetProfileLabel,
    };
    const candidate: HostLocalSeatTarget = {
      kind: 'CANDIDATE',
      origin,
      profile,
      networkScopeIdOrNull: null,
      requestOrNull: null,
    };
    expect(hostLocalSeatPresentAtStartup(db)).toBe(false);
    openHostLocalSeatSetup(db, device, { ...revision(), origin, setupProof: sha('setup') }, allow);
    createHostSeatProfile(db, device, { ...revision(), origin, profile: other }, allow);
    const creation = { ...revision(), origin, profile };
    const created = createHostSeatProfile(db, device, creation, allow);
    expect(createHostSeatProfile(db, device, creation, allow)).toEqual({
      ...created,
      replayed: true,
    });
    expect(() =>
      createHostSeatProfile(db, device, { ...creation, profile: other }, allow),
    ).toThrow();
    beginHostLocalSeatHandoff(db, device, { ...revision(), target: candidate }, allow);
    const pending = state().pending!;
    reopen();
    expect(hostLocalSeatPresentAtStartup(db)).toBe(true);
    expect(state()).toMatchObject({
      active: null,
      activeProof: null,
      pending,
      profiles: [other, profile],
    });
    const ack = {
      role: 'player' as const,
      commandId: randomUUID(),
      expectedRevision: state().revision,
      handoffId: pending.handoffId,
      signedReturnContext: pending.signedReturnContext,
      decision: 'ACTIVATE_TARGET' as const,
      recipientProof: sha('candidate'),
    };
    expect(() =>
      ackHostLocalSeatHandoff(db, device, { ...ack, signedReturnContext: sha('other') }, allow),
    ).toThrow();
    expect(() =>
      ackHostLocalSeatHandoff(db, device, { ...ack, recipientProof: sha('setup') }, allow),
    ).toThrow();
    const activated = ackHostLocalSeatHandoff(db, device, ack, allow);
    const candidateAckReceiptId = activated.receipt.receiptId;
    const firstContext = activated.receipt.candidateContextId;
    expect(firstContext).toEqual(expect.any(String));
    expect([
      profile.targetLocalOwnerId,
      origin.gmContextId,
      pending.handoffId,
      candidateAckReceiptId,
    ]).not.toContain(firstContext);
    reopen();
    expect(state().candidateContextIdOrNull).toBe(firstContext);
    const id = randomUUID(),
      checkpointId = 'opaque-wizard-key';
    const birth = { ...revision(), candidateAckReceiptId, checkpointId, localCharacterId: id };
    expect(() =>
      commitNewLocalCharacterCheckpoint(db, id, checkpointId, (create) => create('DRAFT', '{}'), {
        bindOwnerToDeviceId: device,
        recordHostLocalBirth: () => {
          recordHostLocalCharacterBirth(
            db,
            device,
            { ...birth, activeProof: sha('someone else') },
            allow,
          );
        },
      }),
    ).toThrow();
    expect(
      db.prepare('SELECT 1 FROM local_character WHERE local_character_id=?').get(id),
    ).toBeUndefined();
    expect(readHostLocalCharacterCursor(db, device, profile.targetLocalOwnerId)).toBeNull();
    commitNewLocalCharacterCheckpoint(db, id, checkpointId, (create) => create('DRAFT', '{}'), {
      bindOwnerToDeviceId: device,
      recordHostLocalBirth: () => {
        recordHostLocalCharacterBirth(db, device, birth, allow);
      },
    });
    expect(readHostLocalCharacterOwner(db, device, id)).toBe(profile.targetLocalOwnerId);
    reopen();
    expect(readHostLocalCharacterCursor(db, device, profile.targetLocalOwnerId)).toEqual({
      localCharacterId: id,
      formId: 'CHR-010',
    });
    expect(readHostLocalCharacterCursor(db, device, other.targetLocalOwnerId)).toBeNull();
    expect(readHostLocalCharacterOwner(db, device, id)).toBe(profile.targetLocalOwnerId);
    const otherConnection = openPersistenceDatabase(path);
    try {
      const original = otherConnection
        .prepare<[], { record_sha256: string }>(
          'SELECT record_sha256 FROM local_seat_handoff_event WHERE revision=1',
        )
        .get()!;
      const update = otherConnection.prepare(
        'UPDATE local_seat_handoff_event SET record_sha256=? WHERE revision=1',
      );
      update.run('0'.repeat(64));
      expect(() => readHostLocalCharacterOwner(db, device, id)).toThrow();
      update.run(original.record_sha256);
      expect(readHostLocalCharacterOwner(db, device, id)).toBe(profile.targetLocalOwnerId);
      expect(() =>
        db.transaction(() => {
          db.prepare('UPDATE local_seat_handoff_event SET record_sha256=? WHERE revision=1').run(
            'f'.repeat(64),
          );
          readHostLocalCharacterOwner(db, device, id);
        })(),
      ).toThrow();
      expect(readHostLocalCharacterOwner(db, device, id)).toBe(profile.targetLocalOwnerId);
    } finally {
      otherConnection.close();
    }
    const cursor = { ...revision(), localCharacterId: id, formId: 'CHR-026' };
    const savedCursor = saveHostLocalCharacterCursor(db, device, cursor, allow);
    expect(saveHostLocalCharacterCursor(db, device, cursor, allow)).toEqual({
      ...savedCursor,
      replayed: true,
    });
    const previous = randomUUID();
    commitNewLocalCharacterCheckpoint(
      db,
      previous,
      'unchanged-owner',
      (create) => create('DRAFT', '{}'),
      { bindOwnerToDeviceId: device },
    );
    expect(() =>
      recordHostLocalCharacterBirth(
        db,
        device,
        {
          ...revision(),
          candidateAckReceiptId,
          localCharacterId: previous,
          checkpointId: 'unchanged-owner',
        },
        allow,
      ),
    ).toThrow();
    expect(readHostLocalCharacterOwner(db, device, previous)).toBeNull();
    expect(() =>
      saveHostLocalCharacterCursor(
        db,
        device,
        { ...revision(), localCharacterId: previous, formId: 'CHR-040' },
        allow,
      ),
    ).toThrow();
    expect(readHostLocalCharacterCursor(db, device, profile.targetLocalOwnerId)).toEqual({
      localCharacterId: id,
      formId: 'CHR-026',
    });
    saveHostLocalCharacterCursor(
      db,
      device,
      { ...revision(), localCharacterId: null, formId: 'APP-004' },
      allow,
    );
    expect(readHostLocalCharacterCursor(db, device, profile.targetLocalOwnerId)).toBeNull();
    expect(() =>
      selectHostLocalFinals(
        db,
        device,
        { ...revision(), formId: 'APP-003', selectedSourceUuids: [previous] },
        allow,
      ),
    ).toThrow();
    const networkScopeId = randomUUID(),
      entryCommandId = randomUUID(),
      rev = state().revision;
    const tab = {
      ownerDeviceId: device,
      networkScopeId,
      tabId: randomUUID(),
      entryCommandId,
      entryReceiptId: randomUUID(),
      sourceContextId: profile.targetLocalOwnerId,
      sourceRevisions: {
        stateRevision: rev,
        projectionRevision: rev,
        actorVisibilityRevision: rev,
      },
      applicationEntry: {
        schemaVersion: 1 as const,
        sourceFinalUuidOrNull: null,
        clientRequestJson: storage.canonical({
          messageType: 'navigation.form-action',
          protocolVersion: 2,
          navigationRequestId: entryCommandId,
          sourceFormId: 'APP-003',
          actionKey: 'APP-003::CTA::009',
          expectedProjectionRevision: rev,
        }),
      },
    };
    expect(() => commitLocalNetworkTabEntry(db, tab, allow)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    const attach = {
      ...revision(),
      commandId: 'host-local-scope:' + entryCommandId,
      networkScopeId,
      candidateAckReceiptId,
    };
    expect(() =>
      openHostLocalProfileScope(
        db,
        device,
        { ...attach, candidateAckReceiptId: randomUUID() },
        tab,
        allow,
        allow,
      ),
    ).toThrow();
    expect(() => readOwnedLocalNetworkTab(db, device, networkScopeId)).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    openHostLocalProfileScope(db, device, attach, tab, allow, allow);
    expect(readHostLocalScopeOwner(db, device, networkScopeId)).toBe(profile.targetLocalOwnerId);
    reopen();
    expect(state().candidateSelectionOrNull?.networkEntry).toEqual({
      navigationRequestId: entryCommandId,
      expectedProjectionRevision: rev,
    });
    selectHostLocalFinals(
      db,
      device,
      { ...revision(), formId: 'APP-003', selectedSourceUuids: [] },
      allow,
    );
    const nextNavigation = randomUUID(),
      resumable = {
        ...revision(),
        commandId: 'host-local-network:' + nextNavigation,
        formId: 'NET-003' as const,
        selectedSourceUuids: [],
      };
    selectHostLocalFinals(db, device, resumable, allow);
    reopen();
    expect(state().candidateSelectionOrNull?.networkEntry).toEqual({
      navigationRequestId: nextNavigation,
      expectedProjectionRevision: resumable.expectedRevision,
    });
    const earlyTarget = { kind: 'GM' as const, origin, destinationFormId: 'CMP-009' };
    expect(() =>
      beginHostLocalSeatHandoff(db, device, { ...revision(), target: earlyTarget }, allow),
    ).toThrow(expect.objectContaining({ code: 'FOREIGN_OWNER' }));
    expect(readOwnedLocalNetworkTab(db, device, networkScopeId)?.tabId).toBe(tab.tabId);
    selectHostLocalFinals(
      db,
      device,
      { ...revision(), formId: 'APP-003', selectedSourceUuids: [] },
      allow,
    );
    const early = { ...revision(), target: earlyTarget };
    const begun = beginHostLocalSeatHandoff(db, device, early, allow);
    reopen();
    expect(readOwnedLocalNetworkTab(db, device, networkScopeId)).toBeNull();
    const closure = readLocalNetworkTabCloseByCommandId(
      db,
      device,
      'host-local-pre-submit-close:' + begun.receipt.receiptId,
    );
    expect(closure?.receipt).toMatchObject({
      networkScopeId,
      tabId: tab.tabId,
      activePointerCleared: true,
      result: 'CLOSED',
    });
    expect(begun.receipt.closedTabReceiptSha256).toBe(sha(storage.canonical(closure)));
    expect(
      readHostLocalProfileScope(db, device, profile.targetLocalOwnerId, origin.campaignId),
    ).toBeNull();
    expect(readHostLocalScopeOwner(db, device, networkScopeId)).toBe(profile.targetLocalOwnerId);
    expect(
      hostLocalProfileReturnedBeforeSubmit(
        db,
        device,
        profile.targetLocalOwnerId,
        origin.campaignId,
      ),
    ).toBe(false);
    expect(beginHostLocalSeatHandoff(db, device, early, allow)).toEqual({
      ...begun,
      replayed: true,
    });
    const returning = state().pending!;
    expect(() =>
      ackHostLocalSeatHandoff(
        db,
        device,
        {
          ...ack,
          commandId: randomUUID(),
          expectedRevision: state().revision,
          handoffId: returning.handoffId,
          signedReturnContext: returning.signedReturnContext,
        },
        allow,
      ),
    ).toThrow();
    ackHostLocalSeatHandoff(
      db,
      device,
      {
        ...ack,
        commandId: randomUUID(),
        expectedRevision: state().revision,
        handoffId: returning.handoffId,
        signedReturnContext: returning.signedReturnContext,
        role: 'gm',
        decision: 'RETURN_INITIATOR',
        recipientProof: sha('returned-gm'),
      },
      allow,
    );
    expect(
      hostLocalProfileReturnedBeforeSubmit(
        db,
        device,
        profile.targetLocalOwnerId,
        origin.campaignId,
      ),
    ).toBe(true);
    expect(
      hostLocalProfileReturnedBeforeSubmit(db, device, other.targetLocalOwnerId, origin.campaignId),
    ).toBe(false);
    expect(
      hostLocalProfileReturnedBeforeSubmit(db, device, profile.targetLocalOwnerId, randomUUID()),
    ).toBe(false);
    expect(() =>
      beginHostLocalSeatHandoff(
        db,
        device,
        { ...revision(), target: { ...candidate, profile: other } },
        allow,
      ),
    ).toThrow(expect.objectContaining({ code: 'FOREIGN_OWNER' }));
    const destination = state();
    expect(destination.gmDestinationConfirmed).toBe(false);
    const confirmed = {
      ...revision(),
      commandId: 'host-local-shown:' + destination.activeReceiptIdOrNull!,
      ackReceiptId: destination.activeReceiptIdOrNull!,
    };
    expect(() =>
      markHostLocalGmDestination(
        db,
        device,
        { ...confirmed, ackReceiptId: candidateAckReceiptId },
        allow,
      ),
    ).toThrow();
    const shown = markHostLocalGmDestination(db, device, confirmed, allow);
    const gm = state();
    expect(gm).toMatchObject({ active: { kind: 'GM' }, gmDestinationConfirmed: true });
    expect(markHostLocalGmDestination(db, device, confirmed, allow)).toEqual({
      ...shown,
      replayed: true,
    });
    reopen();
    expect(ackHostLocalSeatHandoff(db, device, ack, allow)).toEqual({
      ...activated,
      replayed: true,
    });
    expect(() =>
      ackHostLocalSeatHandoff(db, device, { ...ack, recipientProof: sha('new') }, allow),
    ).toThrow();
    expect(() => ackHostLocalSeatHandoff(db, device, { ...ack, role: 'gm' }, allow)).toThrow();
    expect(state()).toEqual(gm);
    expect(readHostLocalCharacterOwner(db, device, id)).toBe(profile.targetLocalOwnerId);
    openHostLocalSeatSetup(db, device, { ...revision(), origin, setupProof: sha('setup2') }, allow);
    const setupReturn = returnHostSeatSetup(
      db,
      device,
      { ...revision(), formId: 'PLY-027' },
      allow,
    );
    reopen();
    expect(state()).toMatchObject({
      gmDestinationConfirmed: false,
      active: { kind: 'GM', destinationFormId: 'PLY-027' },
      activeReceiptIdOrNull: gm.activeReceiptIdOrNull,
      activeHandoffIdOrNull: gm.activeHandoffIdOrNull,
      setupReturnReceiptIdOrNull: setupReturn.receipt.receiptId,
    });
    const nextConfirmation = {
      ...revision(),
      setupReturnReceiptId: setupReturn.receipt.receiptId,
      commandId: 'host-local-setup-shown:' + setupReturn.receipt.receiptId,
    };
    const shownAgain = markHostLocalGmDestination(db, device, nextConfirmation, allow);
    expect(shownAgain.receipt.receiptId).not.toBe(shown.receipt.receiptId);
    reopen();
    const gmAgain = state();
    expect(gmAgain).toMatchObject({
      gmDestinationConfirmed: true,
      activeReceiptIdOrNull: gm.activeReceiptIdOrNull,
      activeHandoffIdOrNull: gm.activeHandoffIdOrNull,
      revision: shownAgain.receipt.revision,
    });
    expect(markHostLocalGmDestination(db, device, confirmed, allow)).toEqual({
      ...shown,
      replayed: true,
    });
    expect(markHostLocalGmDestination(db, device, nextConfirmation, allow)).toEqual({
      ...shownAgain,
      replayed: true,
    });
    expect(state()).toEqual(gmAgain);
    openHostLocalSeatSetup(db, device, { ...revision(), origin, setupProof: sha('setup3') }, allow);
    beginHostLocalSeatHandoff(
      db,
      device,
      { ...revision(), target: { ...candidate, profile: other } },
      allow,
    );
    const old = state().pending!;
    const cancellation = {
      commandId: randomUUID(),
      expectedRevision: state().revision,
      handoffId: old.handoffId,
      signedReturnContext: old.signedReturnContext,
    };
    expect(() =>
      cancelHostLocalCandidateCurtain(
        db,
        device,
        { ...cancellation, signedReturnContext: 'forged' },
        allow,
      ),
    ).toThrow();
    const cancelled = cancelHostLocalCandidateCurtain(db, device, cancellation, allow);
    reopen();
    expect(cancelHostLocalCandidateCurtain(db, device, cancellation, allow)).toEqual({
      ...cancelled,
      replayed: true,
    });
    expect(state()).toMatchObject({
      active: null,
      pending: { target: { kind: 'GM', destinationFormId: 'CMP-009' } },
    });
    expect(state().pending!.handoffId).not.toBe(old.handoffId);
    const cancelledReturn = state().pending!;
    ackHostLocalSeatHandoff(
      db,
      device,
      {
        commandId: randomUUID(),
        expectedRevision: state().revision,
        role: 'gm',
        handoffId: cancelledReturn.handoffId,
        signedReturnContext: cancelledReturn.signedReturnContext,
        decision: 'RETURN_INITIATOR',
        recipientProof: sha('cancelled-return'),
      },
      allow,
    );
    expect(state().candidateContextIdOrNull).toBeNull();
    // An older signed journal can contain its first ACK-based confirmation after a return from setup.
    const oldAck = state().activeReceiptIdOrNull!;
    openHostLocalSeatSetup(
      db,
      device,
      { ...revision(), origin, setupProof: sha('legacy-setup') },
      allow,
    );
    returnHostSeatSetup(db, device, { ...revision(), formId: 'CMP-009' }, allow);
    const legacyConfirmation = {
      ...revision(),
      commandId: 'host-local-shown:' + oldAck,
      ackReceiptId: oldAck,
    };
    const legacyShown = markHostLocalGmDestination(db, device, legacyConfirmation, allow);
    reopen();
    expect(state()).toMatchObject({ activeReceiptIdOrNull: oldAck, gmDestinationConfirmed: true });
    expect(markHostLocalGmDestination(db, device, legacyConfirmation, allow)).toEqual({
      ...legacyShown,
      replayed: true,
    });
    openHostLocalSeatSetup(db, device, { ...revision(), origin, setupProof: sha('setup4') }, allow);
    beginHostLocalSeatHandoff(
      db,
      device,
      { ...revision(), target: { ...candidate, profile: other } },
      allow,
    );
    const second = state().pending!;
    const secondAck = ackHostLocalSeatHandoff(
      db,
      device,
      {
        ...ack,
        expectedRevision: state().revision,
        commandId: randomUUID(),
        handoffId: second.handoffId,
        signedReturnContext: second.signedReturnContext,
        recipientProof: sha('other-candidate'),
      },
      allow,
    );
    expect(secondAck.receipt.candidateContextId).toEqual(expect.any(String));
    expect([firstContext, other.targetLocalOwnerId]).not.toContain(
      secondAck.receipt.candidateContextId,
    );
    reopen();
    expect(ackHostLocalSeatHandoff(db, device, ack, allow).receipt.candidateContextId).toBe(
      firstContext,
    );
    expect(state()).toMatchObject({
      active: { kind: 'CANDIDATE', profile: other },
      candidateContextIdOrNull: secondAck.receipt.candidateContextId,
    });
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
