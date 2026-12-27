import { randomUUID } from 'node:crypto';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { admissionReviewStateValue } from '@shared/campaign-admission-review.js';
import { createAdmissionStoreFixture } from '../../tests/fixtures/admission-store.js';
import {
  allow,
  directories,
  paired,
  snapshot as snapshotHost,
} from '../../tests/fixtures/replica-sites.js';
import {
  commitAdmissionReviewEdit,
  commitAdmissionReviewOpen,
  type AdmissionReviewRules,
} from './campaign-admission-review.js';
import { commitAdmissionGmDecision } from './campaign-admission-decision.js';
import { inspectRetainedReplica } from './campaign-replica-history.js';
import {
  assertReplicaParticipation,
  assertReplicaWritable,
  readReplicaJournal,
} from './campaign-replica-journal.js';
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
import {
  commitGmDeviceRequestDecision,
  commitGmRequestReviewDraft,
  commitGmRequestReviewNavigation,
  commitHostedNetworkCommand,
  type HostedNetworkInput,
} from './network-device-request.js';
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

// Exercise the real network, review and checkpoint writers. As in the
// admission store fixture, candidate mechanics are outside this test.
function selectedRequest(root?: string) {
  const pair = paired(root, false);
  const { decide } = pair.propose();
  pair.exchange('OFFER');
  decide('ACCEPT');
  pair.exchange('STORE');
  pair.exchange('CONFIRMED');
  const { db } = pair.host;
  const { principal, scope, technicalSessionId } = pair.server;
  const { campaignId, gmLocalContextId } = scope;
  const requestId = randomUUID();
  const commandId = randomUUID();
  const body = {
    schemaVersion: 2 as const,
    requestId,
    technicalSessionId,
    localControllerSeatId: randomUUID(),
    connectionRevision: 0,
    campaignProof: pair.sitesAndSession.receipt.session.campaignProof,
    candidates: candidates(),
  };
  commitHostedNetworkCommand(
    db,
    principal,
    {
      operation: 'SUBMIT',
      commandId,
      receiptId: randomUUID(),
      requestId,
      technicalSessionId,
      expectedConnectionRevision: 0,
      batch: { ...body, batchSha256: s.sha(s.canonical(body)) },
      semanticBodyJson: s.canonical({ requestId, commandId, candidates: body.candidates }),
    },
    allow,
    allow,
  );
  const queue = commitGmRequestReviewNavigation(
    db,
    scope,
    {
      messageType: 'navigation.form-action',
      protocolVersion: 2,
      navigationRequestId: randomUUID(),
      sourceFormId: 'CMP-006',
      actionKey: 'CMP-006::CTA::002',
      expectedProjectionRevision: 0,
    },
    allow,
    allow,
  ).current;
  const selected = commitGmRequestReviewDraft(
    db,
    scope,
    {
      messageType: 'network.gm-request-draft.replace',
      protocolVersion: 3,
      draftUpdateId: randomUUID(),
      scope: { gmLocalContextId, campaignId, sourceFormId: 'NET-017' },
      expectedRevisions: s.vectorOf(queue),
      expectedRequestQueueRevision: queue.requestQueueRevision,
      values: { selectedRequestIdOrNull: requestId, decisionReason: '' },
    },
    allow,
    allow,
  ).current;
  const timestamp = '2026-12-27T02:00:00.000Z';
  const gm = {
    messageType: 'command.request',
    protocolVersion: 1,
    commandKind: 'workflow-command',
    role: 'gm',
  } as const;
  return { pair, selected, requestId, gm, timestamp, body };
}

function acceptForReview(site: ReturnType<typeof selectedRequest>) {
  const { pair, selected, requestId, gm, timestamp } = site;
  const { scope } = pair.server;
  return commitGmDeviceRequestDecision(
    pair.host.db,
    scope,
    {
      request: {
        ...gm,
        commandId: randomUUID(),
        workflowCommandId: 'UI-CMD-DEVICE-REQUEST-ACCEPT-TO-REVIEW',
        expectedRevisions: s.vectorOf(selected),
        payload: { campaignId: scope.campaignId, requestId, requestRevision: 0 },
      },
      receiptId: randomUUID(),
      timestamp,
    },
    allow,
    allow,
  );
}

function editedReview(status: 'PENDING' | 'REJECTED') {
  const site = selectedRequest();
  const { pair, requestId, gm, timestamp, body } = site;
  const { db } = pair.host;
  const { scope } = pair.server;
  const { campaignId } = scope;
  const preliminary = acceptForReview(site);
  const admissionBatchId = randomUUID();
  const initial = admissionReviewStateValue({
    schemaVersion: 1,
    admissionBatchId,
    requestId,
    reviewRevision: 0,
    groupDraftIds: [],
    copies: body.candidates.map(({ descriptor }) => ({
      reviewCopyId: randomUUID(),
      sourceUuid: descriptor.sourceUuid,
      sourceSnapshotId: descriptor.sourceSnapshotId,
      snapshotChecksum: descriptor.sourceChecksum,
      reviewItemIdentities: [],
      weaponDecisions: [],
      inputs: {
        statAdjustments: { S: 0, D: 0, M: 0, Z: 0, I: 0, W: 0, C: 0 },
        startingSkills: { entries: [] },
        massReview: { massKg: 75, decision: 'PENDING_MASTER_APPROVAL' },
        inventoryReview: { status: 'PENDING', entries: [], unresolvedSourceEntryIds: [] },
        moneyReview: { status: 'PENDING', amountOrNull: null },
        weaponDecisionRefs: [],
        groupAssignmentOrNull: null,
        locationAssignmentOrNull: null,
      },
    })),
  });
  const review: AdmissionReviewRules = {
    verifyInitial: (_request, state) => {
      expect(state).toEqual(initial);
    },
    reduce: (_request, before, mutation) => {
      if (mutation.kind !== 'ALLOCATE_GROUP') throw new Error('Unexpected review edit');
      return admissionReviewStateValue({
        ...before,
        reviewRevision: before.reviewRevision + 1,
        groupDraftIds: [...before.groupDraftIds, mutation.groupDraftId],
      });
    },
  };
  // The host must replay these same edits when sealing and delivering the prefix.
  const rules = Object.assign(pair.server.rules, review);
  commitAdmissionReviewOpen(
    db,
    scope,
    {
      request: {
        ...gm,
        commandId: randomUUID(),
        workflowCommandId: 'UI-CMD-ADMISSION-REVIEW-OPEN',
        expectedRevisions: s.vectorOf(preliminary.current),
        payload: { campaignId, requestId, requestRevision: 1 },
      },
      receiptId: randomUUID(),
      timestamp,
    },
    allow,
    rules,
    () => initial,
    allow,
  );
  for (const expectedReviewRevision of [0, 1]) {
    commitAdmissionReviewEdit(
      db,
      scope,
      {
        request: {
          commandId: randomUUID(),
          admissionBatchId,
          expectedReviewRevision,
          intent: { kind: 'ALLOCATE_GROUP' },
        },
        receiptId: randomUUID(),
        timestamp,
      },
      allow,
      rules,
      () => ({ kind: 'ALLOCATE_GROUP', groupDraftId: randomUUID() }),
      allow,
    );
  }
  if (status === 'PENDING') return { pair, review };
  commitAdmissionGmDecision(
    db,
    scope,
    {
      request: {
        commandId: randomUUID(),
        campaignId,
        admissionBatchId,
        reviewRevision: 2,
        expectedCampaignRevision: 0,
        decision: 'REJECT',
        previewChecksumOrNull: null,
        reasonOrNull: 'Decline the reviewed request',
      },
      receiptId: randomUUID(),
      timestamp,
    },
    allow,
    rules,
    randomUUID,
    allow,
  );
  return { pair, review };
}

function reviewPair() {
  const { pair } = editedReview('REJECTED');
  pair.exchange('STORE');
  pair.exchange('CONFIRMED');
  return pair;
}

it.each(['PENDING', 'REJECTED'] as const)(
  'replays the initial state and edits of a %s review before sending its receipts',
  (status) => {
    const { pair, review } = editedReview(status);
    const { db } = pair.host;
    const head = db.transaction(() => readReplicaJournal(db).witness.headHash);
    const original = head.deferred();
    Object.assign(pair.server.rules, {
      verifyInitial: () => {
        throw new Error('Incompatible initial review');
      },
    });
    expect(pair.answer).toThrow('INVALID_INPUT');
    const revisions: number[] = [];
    Object.assign(pair.server.rules, {
      ...review,
      reduce: (request, before, mutation, receiptId) => {
        revisions.push(before.reviewRevision);
        const next = review.reduce(request, before, mutation, receiptId);
        // Preserve the revision but omit the group allocated by the second edit.
        if (before.reviewRevision === 1) return { ...next, groupDraftIds: before.groupDraftIds };
        return next;
      },
    } satisfies AdmissionReviewRules);
    expect(pair.answer).toThrow('CORRUPT_STORAGE');
    expect(revisions).toEqual([0, 1]);
    expect(head.deferred()).toBe(original);
    Object.assign(pair.server.rules, review);
    pair.exchange('STORE');
    pair.exchange('CONFIRMED');
  },
);

function inspectLocal(pair: ReturnType<typeof paired>) {
  const { db } = pair.local;
  return db
    .transaction(() => {
      const [assignment] = readReplicaJournal(db).assignments.values();
      return inspectRetainedReplica(db, assignment!, pair.client.acceptBaseline);
    })
    .deferred();
}

it.each(['gm_request_queue_event', 'hosted_device_request_decision'] as const)(
  'checks a surviving %s against the REQUEST_REFRESH cursor after losing the header',
  (family) => {
    const temp = mkdtempDisposableSync(join(tmpdir(), 'symbiosis-request-refresh-'));
    directories.push(temp);
    const site = selectedRequest(temp.path);
    const { pair } = site;
    const restore = snapshotHost(pair.host);
    const other = acceptForReview(site).command.receipt;
    const fork = pair.source();
    const first = fork.target.point.versionIndex;
    const head = 'gm_request_queue_view';
    const forkParts = fork.versions.at(-1)!.parts;
    const replacement = forkParts.find((part) => s.parseCanonicalObject(part)['family'] === head)!;
    const { scope } = pair.server;
    expect(s.parseCanonicalObject(replacement)).toMatchObject({
      fields: {
        head_event_id: gmRequestReviewRefreshEventId(scope, other.commandId, other.receiptId),
      },
    });
    restore();
    pair.reopen();
    const current = acceptForReview(site).command.receipt;
    expect(current.commandId).not.toBe(other.commandId);
    expect(current.receiptId).not.toBe(other.receiptId);
    pair.exchange('STORE');
    pair.exchange('CONFIRMED');
    const { db } = pair.local;
    expect(
      db.prepare('DELETE FROM replica_retained_version WHERE version_index=?').run(first).changes,
    ).toBe(1);
    // Both branches share SUBMIT and the pending navigation. The decision
    // case loses the refresh itself as well as the other new parts.
    db.prepare(
      `DELETE FROM replica_content_part WHERE side='peer' AND first_version=? AND
       (json_extract(body_json,'$.family') NOT IN (?,?) OR
        (json_extract(body_json,'$.family')='gm_request_queue_event' AND
         json_extract(body_json,'$.fields.kind')<>'REQUEST_REFRESH'))`,
    ).run(first, head, family);
    const rows = db.prepare<[number], { body_json: string }>(
      "SELECT * FROM replica_content_part WHERE side='peer' AND first_version=? ORDER BY part_hash",
    );
    const intact = rows.all(first);
    expect(intact).toHaveLength(2);
    for (const parts of [intact, intact.toReversed()]) {
      const check = partialReplicaEvidence(pair.campaignId);
      for (const part of parts) check(s.parseCanonicalObject(part.body_json), first);
    }
    expect(inspectLocal(pair)).toEqual({ status: 'UNVERIFIED' });
    assertReplicaWritable(pair.host.db, pair.campaignId);
    assertReplicaParticipation(db, pair.campaignId);
    expect(
      db
        .prepare(
          `UPDATE replica_content_part SET part_hash=?,body_json=? WHERE side='peer'
           AND first_version=? AND json_extract(body_json,'$.family')=?`,
        )
        .run(s.sha(replacement), replacement, first, head).changes,
    ).toBe(1);
    const damaged = rows.all(first);
    expect(damaged).not.toEqual(intact);
    for (const parts of [damaged, damaged.toReversed()]) {
      const check = partialReplicaEvidence(pair.campaignId);
      check(s.parseCanonicalObject(parts[0]!.body_json), first);
      expect(() => check(s.parseCanonicalObject(parts[1]!.body_json), first)).toThrow(
        'SOURCE_CHANGED',
      );
    }
    expect(inspectLocal(pair).status).toBe('DIVERGENT');
    const stopped = pair.exchange('DIVERGENT');
    expect(stopped).toMatchObject({ conflict: { body: { side: 'peer' } } });
    expect(rows.all(first)).toEqual(damaged);
    pair.reopen();
    expect(() => assertReplicaWritable(pair.host.db, pair.campaignId)).toThrow('UNAVAILABLE');
    expect(() => assertReplicaParticipation(pair.local.db, pair.campaignId)).toThrow('UNAVAILABLE');
    expect(pair.exchange('DIVERGENT')).toEqual(stopped);
  },
);

it('keeps OPEN, SUBMIT and the review in causal order when their headers are lost', () => {
  const pair = reviewPair();
  const { db } = pair.local;
  db.exec(`
    DELETE FROM replica_retained_version WHERE version_index>1;
    DELETE FROM replica_content_part WHERE first_version>1 AND
      json_extract(body_json,'$.family') NOT IN
        ('hosted_technical_session','hosted_device_request','campaign_admission_batch');
  `);
  const rows = db
    .prepare<[], { first_version: number; body_json: string }>(
      'SELECT first_version,body_json FROM replica_content_part WHERE first_version>1',
    )
    .all()
    .map((row) => ({
      first: row.first_version,
      body: s.parseCanonicalObject(row.body_json),
    }));
  const part = (family: string) => rows.find((row) => row.body['family'] === family)!;
  const open = part('hosted_technical_session');
  const submit = part('hosted_device_request');
  const review = part('campaign_admission_batch');
  expect(open.first).toBe(submit.first);
  expect(review.first).toBe(submit.first + 2);
  expect(inspectLocal(pair)).toEqual({ status: 'UNVERIFIED' });
  const check = (entries: typeof rows) => {
    const accept = partialReplicaEvidence(pair.campaignId);
    for (const { body, first } of entries) accept(body, first);
  };
  for (const [earlier, later] of [
    [open, submit],
    [submit, review],
  ] as const) {
    const moved = { ...earlier, first: later.first + 1 };
    check([earlier, later]);
    check([later, earlier]);
    expect(() => check([moved, later])).toThrow('SOURCE_CHANGED');
    expect(() => check([later, moved])).toThrow('SOURCE_CHANGED');
  }
  // The missing preliminary decision still needs a version of its own.
  expect(() => check([submit, { ...review, first: submit.first + 1 }])).toThrow('SOURCE_CHANGED');
  db.prepare(
    "UPDATE replica_content_part SET first_version=? WHERE json_extract(body_json,'$.family')='hosted_device_request'",
  ).run(review.first + 1);
  expect(inspectLocal(pair).status).toBe('DIVERGENT');
  expect(pair.exchange('DIVERGENT')).toMatchObject({ conflict: { body: { side: 'peer' } } });
  expect(() => assertReplicaWritable(pair.host.db, pair.campaignId)).toThrow('UNAVAILABLE');
});

it('retains the order of two review edits even after losing every post-birth header', () => {
  const pair = reviewPair();
  const { db } = pair.local;
  const inspect = () => inspectLocal(pair);
  const rows = db.prepare<[], { first_version: number; body_json: string }>(
    `SELECT first_version,body_json FROM replica_content_part
     WHERE side='peer' AND first_version>1 ORDER BY first_version,part_hash`,
  );
  db.exec('DELETE FROM replica_retained_version WHERE version_index>1');
  // The terminal flag repeats the final review index in a later version.
  // The earlier nonterminal head, the terminal head and both edits agree.
  expect(inspect()).toEqual({ status: 'UNVERIFIED' });
  const parts = rows.all().map(({ first_version, body_json }) => ({
    first: first_version,
    body: s.parseCanonicalObject(body_json),
  }));
  const batch = parts.find((p) => p.body['family'] === 'campaign_admission_batch')!;
  const edits = parts.filter((p) => p.body['family'] === 'campaign_admission_event');
  expect(edits.map((p) => s.object(p.body['fields'])['event_index'])).toEqual([1, 2]);
  const one = edits[0]!;
  const two = edits[1]!;
  const terminal = parts.find(
    (p) =>
      p.body['family'] === 'campaign_admission_head' &&
      s.object(p.body['fields'])['terminal_command_id'] !== null,
  )!;
  expect(one.first).toBe(batch.first + 1);
  expect(two.first).toBe(one.first + 1);
  expect(terminal.first).toBe(two.first + 1);
  for (const [earlier, later] of [
    [batch, two],
    [one, two],
    [two, terminal],
  ] as const) {
    // OPEN must also leave room for a missing edit 1.
    const moved = { ...earlier, first: earlier.first + 1 };
    for (const [left, right] of [
      [moved, later],
      [later, moved],
    ] as const) {
      const check = partialReplicaEvidence(pair.campaignId);
      check(left.body, left.first);
      expect(() => check(right.body, right.first)).toThrow('SOURCE_CHANGED');
    }
  }
  db.exec(`
    DELETE FROM replica_content_part WHERE first_version>1
      AND json_extract(body_json,'$.family')<>'campaign_admission_event';
  `);
  expect(rows.all()).toHaveLength(2);
  expect(inspect()).toEqual({ status: 'UNVERIFIED' });
  expect(
    db
      .prepare('UPDATE replica_content_part SET first_version=? WHERE first_version=?')
      .run(two.first, one.first).changes,
  ).toBe(1);
  const damaged = rows.all();
  expect(inspect().status).toBe('DIVERGENT');
  expect(pair.exchange('DIVERGENT')).toMatchObject({ conflict: { body: { side: 'peer' } } });
  expect(rows.all()).toEqual(damaged);
});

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

function checkRequestOrder(snapshot: ReturnType<typeof capture>, submitId: string, id: string) {
  const { content, first } = snapshot;
  const submitted = content.entries.find(
    (e) => e.family === 'hosted_network_command' && e.fields['command_id'] === submitId,
  )!;
  const next = content.entries.find(
    (e) =>
      (e.family === 'hosted_network_command' || e.family === 'hosted_device_request_decision') &&
      e.fields['command_id'] === id,
  )!;
  const later = first.get(next.family + '/' + next.sourceHash)!;
  expect(first.get(submitted.family + '/' + submitted.sourceHash)).toBeLessThan(later);
  for (const [left, right] of [
    [submitted, next],
    [next, submitted],
  ] as const) {
    const check = partialReplicaEvidence(content.campaignId);
    const test = ({ family, sourceHash, fields, fact }: ReplicaEntry) =>
      check({ family, sourceHash, fields, fact }, later);
    test(left);
    expect(() => test(right)).toThrow('SOURCE_CHANGED');
  }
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
    checkRequestOrder(snapshot, site.submitted.receipt.commandId, gm.commandId);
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
    checkRequestOrder(snapshot, submit.commandId, cancel.commandId);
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
    const changed = replaceFact(content, 'gm_import_candidate', {
      fileSha256: s.sha('different file'),
    });
    expect(() => check(changed)).toThrow();
    const candidate = (v: ReplicaContent) =>
      v.entries.find((e) => e.family === 'gm_import_candidate')!;
    const fragments = (entries: ReplicaEntry[]) => {
      const accept = partialReplicaEvidence(scope.campaignId);
      for (const { family, sourceHash, fields, fact } of entries)
        accept({ family, sourceHash, fields, fact }, content.versionIndex);
    };
    const original = candidate(content);
    const otherFile = candidate(changed);
    fragments([original, commit]);
    fragments([commit, original]);
    fragments([otherFile]);
    expect(() => fragments([otherFile, commit])).toThrow('SOURCE_CHANGED');
    expect(() => fragments([commit, otherFile])).toThrow('SOURCE_CHANGED');
    expect(() => check(prior.content)).toThrow();
    prior.check(prior.content);
    // OPEN and BEGIN shared the COMMIT boundary. A later RETURN cannot.
    const revision = s.integer(commit.fields['revision']);
    const returned = imports.returnToPanel(randomUUID(), receipt.importId, revision)!;
    const next = imports.beginImport(randomUUID(), returned.revision)!;
    const otherText = s.canonical({ private: 'another document' });
    const other = { sourceUuid: randomUUID(), documentChecksum: s.sha(otherText) };
    imports.commit(
      {
        ...request,
        ...other,
        origin: next.origin!,
        commandId: randomUUID(),
        documentText: otherText,
      },
      () => other,
      next.revision,
    );
    const current = capture(site);
    const navigation = current.content.entries.find(
      (e) => e.family === 'gm_import_event' && e.fields['revision'] === returned.revision,
    )!;
    const at = current.first.get(commit.family + '/' + commit.sourceHash)!;
    expect(current.first.get(navigation.family + '/' + navigation.sourceHash)).toBeGreaterThan(at);
    for (const [left, right] of [
      [commit, navigation],
      [navigation, commit],
    ] as const) {
      const checkPart = partialReplicaEvidence(scope.campaignId);
      const add = ({ family, sourceHash, fields, fact }: ReplicaEntry) =>
        checkPart({ family, sourceHash, fields, fact }, at);
      add(left);
      expect(() => add(right)).toThrow('SOURCE_CHANGED');
    }
  } finally {
    db.close();
  }
});
