import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createAdmissionStoreFixture } from '../../tests/fixtures/admission-store.js';
import { replicaProgress } from './campaign-replica-version.js';
import { verifiedCheckpointVersions } from './campaign-checkpoint-ledger.js';
import { gmRequestReviewRefreshEventId, readLocalGmProfile } from './campaign-creation.js';
import {
  assertReplicaContent,
  partialReplicaEvidence,
  buildReplicaContent,
  type ReplicaContent,
  type ReplicaEntry,
} from './campaign-replica-content.js';
import { createGmImportStore } from './gm-character-import.js';
import { commitHostedNetworkCommand, type HostedNetworkInput } from './network-device-request.js';
import { networkApplicationStorage as s } from './network-local-application.js';
import { loadCampaignCheckpoint } from './store.js';

function candidates() {
  // The persistence fixture starts after host-side FINAL verification.
  const witness = s.canonical({ private: 'player-local witness', id: randomUUID() });
  return [
    {
      descriptor: {
        sourceUuid: randomUUID(),
        sourceSnapshotId: randomUUID(),
        finalSnapshotVersion: 1,
        metadataRevision: 0,
        sourceChecksum: s.sha('snapshot'),
        exportChecksum: s.sha('export'),
        exportBytesSha256: s.sha('file'),
        baselineVersion: 'baseline',
      },
      exportDocument: { name: 'player-local document' },
      canonicalWitnessText: witness,
      witnessSha256: s.sha(witness),
      byteLength: Buffer.byteLength(witness),
    },
  ];
}

function setup() {
  return createAdmissionStoreFixture(randomUUID(), 'baseline', candidates());
}

function capture({ db, scope: { campaignId } }: ReturnType<typeof setup>) {
  return db
    .transaction(() => {
      const checkpoint = loadCampaignCheckpoint(db, campaignId);
      const { frontier, link, origin } = verifiedCheckpointVersions(db, checkpoint);
      const versionIndex = link!.versionIndex;
      const content = buildReplicaContent(db, campaignId, versionIndex, frontier);
      const fragment = partialReplicaEvidence(campaignId);
      // This fixture may predate replica registration. The original signed
      // checkpoint history still records the first appearance of each row.
      const first = new Map<string, number>();
      for (const row of db
        .prepare<[string], { record_json: string }>(
          'SELECT record_json FROM campaign_checkpoint_version WHERE campaign_id=? ORDER BY version_index',
        )
        .iterate(campaignId)) {
        const version = replicaProgress(s.parseCanonicalObject(row.record_json));
        for (const [family, hashes] of version.frontier)
          for (const hash of hashes) {
            const key = family + '/' + hash;
            if (!first.has(key)) first.set(key, version.versionIndex);
          }
      }
      const inspect = () => {
        for (const { family, sourceHash, fields, fact } of content.entries.toReversed())
          fragment(
            { family, sourceHash, fields, fact },
            first.get(family + '/' + sourceHash) ?? s.fail(),
          );
      };
      // A migrated first checkpoint includes work predating the ledger.
      // Its archived document is readable, but it cannot prove a new origin.
      if (origin === 'MIGRATED') expect(inspect).toThrow('CORRUPT_STORAGE');
      else {
        expect(origin).toBe('CREATED');
        inspect();
      }
      const check = (v: unknown) =>
        assertReplicaContent(v, campaignId, versionIndex, frontier, checkpoint);
      const canonical = s.canonical(content);
      check(JSON.parse(canonical) as unknown);
      return { canonical, check, content, frontier, checkpoint, first };
    })
    .deferred();
}

// A changed local projection must still agree with its other campaign facts
// even when its own digest was recomputed. The envelope seal is tested separately.
function replaceFact(content: ReplicaContent, family: string, values: Record<string, unknown>) {
  const { campaignId, versionIndex } = content;
  const entries = content.entries.map((entry) => {
    if (entry.family !== family) return entry;
    const { sourceHash, fields } = entry;
    const fact = { ...entry.fact, ...values };
    const body = { family, sourceHash, fields, fact };
    return { ...body, factHash: s.sha(s.canonical({ campaignId, versionIndex, ...body })) };
  });
  return { ...content, entries };
}

function refreshFor(content: ReplicaContent, id: string) {
  const event = content.entries.find(
    (e) =>
      e.family === 'gm_request_queue_event' &&
      e.fields['kind'] === 'REQUEST_REFRESH' &&
      s.object(e.fact?.['mutation'])['causeCommandId'] === id,
  );
  if (!event) throw new Error('Missing request refresh');
  return event;
}

function replaceRefresh(
  content: ReplicaContent,
  id: string,
  replacement: { commandId: string; receiptId: string },
  eventId?: string,
) {
  const { campaignId, versionIndex } = content;
  const original = refreshFor(content, id);
  const { family, sourceHash } = original;
  const fields = eventId ? { ...original.fields, event_id: eventId } : original.fields;
  const mutation = {
    kind: 'REQUEST_REFRESH',
    causeCommandId: replacement.commandId,
    causeReceiptId: replacement.receiptId,
  };
  const body = { family, sourceHash, fields, fact: { ...original.fact, mutation } };
  const factHash = s.sha(s.canonical({ campaignId, versionIndex, ...body }));
  const entries = content.entries.map((e) => (e === original ? { ...body, factHash } : e));
  return { ...content, entries };
}

// Exercise the surviving part bodies without a manifest or other witnesses.
function checkRefreshFragments(
  snapshot: ReturnType<typeof capture>,
  scope: ReturnType<typeof setup>['scope'],
  writer: ReplicaEntry,
  otherReceipt: string,
  originalId = s.text(writer.fields['command_id']),
) {
  const { content, first } = snapshot;
  const commandId = s.text(writer.fields['command_id']);
  const receiptId = s.text(writer.fields['receipt_id']);
  const introduced = first.get(writer.family + '/' + writer.sourceHash) ?? s.fail();
  // A migrated root can contain pre-ledger actions. In a CREATED replica
  // the first possible version for those isolated fragments follows birth.
  const version = introduced === 1 ? 2 : introduced;
  const inspect = (...entries: ReplicaEntry[]) => {
    const accept = partialReplicaEvidence(content.campaignId);
    for (const { family, sourceHash, fields, fact } of entries)
      accept({ family, sourceHash, fields, fact }, version);
  };
  const event = (value: string) => {
    const replacement = { commandId, receiptId: value };
    const eventId = gmRequestReviewRefreshEventId(scope, commandId, value);
    return refreshFor(replaceRefresh(content, originalId, replacement, eventId), commandId);
  };
  const stale = replaceRefresh(content, originalId, { commandId, receiptId: otherReceipt });
  expect(() => inspect(refreshFor(stale, commandId))).toThrow('CORRUPT_STORAGE');
  const valid = originalId === commandId ? refreshFor(content, originalId) : event(receiptId);
  const changed = event(otherReceipt);
  if (originalId === commandId)
    expect(first.get(valid.family + '/' + valid.sourceHash)).toBe(introduced);
  inspect(writer);
  inspect(changed);
  inspect(writer, valid);
  inspect(valid, writer);
  expect(() => inspect(writer, changed)).toThrow('SOURCE_CHANGED');
  expect(() => inspect(changed, writer)).toThrow('SOURCE_CHANGED');
}

it('keeps SUBMIT and the preliminary GM decision separate from OPEN and the local witness', () => {
  const site = setup();
  try {
    const snapshot = capture(site);
    const { canonical, check, content, frontier, checkpoint } = snapshot;
    expect(canonical).not.toMatch(
      /player-local|canonicalWitnessText|exportDocument|publicKeySpkiBase64/u,
    );
    expect(canonical).toContain(site.preliminary.command.receipt.receiptId);
    const gm = site.preliminary.command.receipt;
    const swappedReceipt = { commandId: gm.commandId, receiptId: site.submitted.receipt.receiptId };
    const changed = replaceRefresh(content, gm.commandId, swappedReceipt);
    expect(() => check(changed)).toThrow();
    const decision = content.entries.find((e) => e.family === 'hosted_device_request_decision')!;
    checkRefreshFragments(snapshot, site.scope, decision, swappedReceipt.receiptId);
    const commands = content.entries.filter((e) => e.family === 'hosted_network_command');
    const hash = (op: string) => commands.find((e) => e.fields['operation'] === op)!.sourceHash;
    const accepted = 'hosted_network_command.accepted';
    expect(frontier.find(([name]) => name === accepted)?.[1]).toEqual([hash('SUBMIT')]);
    const swapped = frontier.map(
      ([name, hashes]) => [name, name === accepted ? [hash('OPEN')] : hashes] as const,
    );
    expect(() =>
      assertReplicaContent(content, content.campaignId, content.versionIndex, swapped, checkpoint),
    ).toThrow();
    expect(() =>
      check(replaceFact(content, 'hosted_device_request', { submitReceiptId: randomUUID() })),
    ).toThrow();
    expect(() =>
      check(replaceFact(content, 'hosted_technical_session', { receiptId: randomUUID() })),
    ).toThrow();
    expect(() =>
      check(replaceFact(content, 'hosted_network_peer', { publicKeySpkiBase64: 'local' })),
    ).toThrow();
    expect(() =>
      assertReplicaContent(content, content.campaignId, content.versionIndex, frontier, {
        ...checkpoint,
        stateRevision: checkpoint.stateRevision + 1,
      }),
    ).toThrow();
  } finally {
    site.db.close();
  }
});

it('matches SUBMIT and CANCEL after the GM opens the queue and excludes OPEN as a cause', () => {
  const site = setup();
  const { db, principal, allow, scope } = site;
  try {
    const send = (input: HostedNetworkInput) =>
      commitHostedNetworkCommand(db, principal, input, allow, allow).receipt;
    const technicalSessionId = randomUUID();
    const commandId = randomUUID();
    const attemptId = randomUUID();
    const campaignProof = site.batch.campaignProof;
    const open = send({
      operation: 'OPEN',
      commandId,
      receiptId: randomUUID(),
      attemptId,
      technicalSessionId,
      campaignProof,
      semanticBodyJson: s.canonical({ operation: 'CONNECTION_OPEN', commandId, attemptId }),
    });
    const requestId = randomUUID();
    const body = {
      schemaVersion: 2 as const,
      requestId,
      technicalSessionId,
      localControllerSeatId: randomUUID(),
      connectionRevision: 0,
      campaignProof,
      candidates: candidates(),
    };
    const submitId = randomUUID();
    const submit = send({
      operation: 'SUBMIT',
      commandId: submitId,
      receiptId: randomUUID(),
      requestId,
      technicalSessionId,
      expectedConnectionRevision: 0,
      batch: { ...body, batchSha256: s.sha(s.canonical(body)) },
      semanticBodyJson: s.canonical({
        requestId,
        commandId: submitId,
        candidates: body.candidates,
      }),
    });
    const reason = 'Withdraw the second request';
    const cancel = send({
      operation: 'CANCEL',
      commandId: randomUUID(),
      receiptId: randomUUID(),
      requestId,
      technicalSessionId,
      expectedRequestRevision: 0,
      reason,
      semanticBodyJson: s.canonical({ reason }),
    });
    const snapshot = capture(site);
    const { content, check } = snapshot;
    for (const [command, other] of [
      [submit, cancel],
      [cancel, submit],
    ] as const) {
      const wrong = { commandId: command.commandId, receiptId: other.receiptId };
      const changed = replaceRefresh(content, command.commandId, wrong);
      expect(() => check(changed)).toThrow();
      const writers = content.entries.filter(
        (e) =>
          (e.family === 'hosted_network_command' ||
            e.family === 'hosted_device_request_lane_binding') &&
          e.fields['command_id'] === command.commandId,
      );
      expect(writers).toHaveLength(command === submit ? 2 : 1);
      for (const writer of writers) checkRefreshFragments(snapshot, scope, writer, other.receiptId);
    }
    // Even a consistent event ID cannot turn a connection into a queue operation.
    const eventId = gmRequestReviewRefreshEventId(scope, open.commandId, open.receiptId);
    const unrelated = replaceRefresh(content, submitId, open, eventId);
    expect(() => check(unrelated)).toThrow();
  } finally {
    db.close();
  }
});

it('keeps a legacy lane binding made before the first GM view tied to its campaign', () => {
  const site = createAdmissionStoreFixture(
    randomUUID(),
    'baseline',
    candidates(),
    ':memory:',
    1,
    true,
  );
  try {
    const snapshot = capture(site);
    const { check, content } = snapshot;
    const family = 'hosted_device_request_lane_binding';
    const lane = content.entries.find((e) => e.family === family)!;
    expect(lane.fields['kind']).toBe('BIND_LANE');
    // The real legacy binding predates the queue. Use the independent GM
    // refresh as a template for an otherwise valid surviving lane refresh.
    const gm = site.preliminary.command.receipt;
    checkRefreshFragments(snapshot, site.scope, lane, gm.receiptId, gm.commandId);
    const receipt = s.object(lane.fact?.['receipt']);
    const binding = { ...s.object(receipt['binding']), campaignId: randomUUID() };
    const changed = replaceFact(content, family, { receipt: { ...receipt, binding } });
    expect(() => check(changed)).toThrow();
  } finally {
    site.db.close();
  }
});

it('binds a MASTER_IMPORT candidate to its exact COMMIT result without transferring the private file', () => {
  const site = setup();
  const { db, scope } = site;
  try {
    const prior = capture(site);
    const profile = readLocalGmProfile(db, scope.ownerDeviceId)!;
    const revisions = s.vectorOf(site.preliminary.current);
    const authority = {
      ...scope,
      revisions,
      masterProfileId: profile.masterProfileId,
      masterAuthorityRevision: profile.masterAuthorityRevision,
      parentEntryIdOrNull: randomUUID(),
    };
    const imports = createGmImportStore(
      db,
      () => authority,
      () => '2026-11-02T01:02:03.456Z',
    );
    const panel = imports.openPanel(randomUUID())!;
    const picker = imports.beginImport(randomUUID(), panel.revision)!;
    const documentText = s.canonical({ private: 'master-local import document' });
    const verified = { sourceUuid: randomUUID(), documentChecksum: s.sha(documentText) };
    const request = {
      ...verified,
      origin: picker.origin!,
      commandId: randomUUID(),
      expectedRevisions: revisions,
      documentText,
    };
    const receipt = imports.commit(request, () => verified, picker.revision);
    const { canonical, check, content, frontier } = capture(site);
    expect(canonical).not.toMatch(/master-local|documentText|privateKeyPkcs8Base64/u);
    expect(canonical).toContain(receipt.candidateId);
    expect(canonical).toContain(receipt.receiptId);
    const events = content.entries.filter((e) => e.family === 'gm_import_event');
    const commit = events.find((e) => e.fields['request_id'] === request.commandId)!;
    expect(frontier.find(([name]) => name === 'gm_import_event.accepted')?.[1]).toEqual([
      commit.sourceHash,
    ]);
    expect(() =>
      check(replaceFact(content, 'gm_import_candidate', { fileSha256: s.sha('different file') })),
    ).toThrow();
    expect(() => check(prior.content)).toThrow();
    prior.check(prior.content);
  } finally {
    db.close();
  }
});
