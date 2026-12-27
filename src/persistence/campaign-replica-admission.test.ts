import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createAdmissionStoreFixture } from '../../tests/fixtures/admission-store.js';
import { verifiedCheckpointVersions } from './campaign-checkpoint-ledger.js';
import { readLocalGmProfile } from './campaign-creation.js';
import {
  assertReplicaContent,
  buildReplicaContent,
  type ReplicaContent,
} from './campaign-replica-content.js';
import { createGmImportStore } from './gm-character-import.js';
import { networkApplicationStorage as s } from './network-local-application.js';
import { loadCampaignCheckpoint } from './store.js';

function setup() {
  // The persistence fixture starts after host-side FINAL verification.
  const witness = s.canonical({ private: 'player-local witness', id: randomUUID() });
  return createAdmissionStoreFixture(randomUUID(), 'baseline', [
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
  ]);
}

function capture({ db, scope: { campaignId } }: ReturnType<typeof setup>) {
  return db
    .transaction(() => {
      const checkpoint = loadCampaignCheckpoint(db, campaignId);
      const { frontier, link } = verifiedCheckpointVersions(db, checkpoint);
      const versionIndex = link!.versionIndex;
      const content = buildReplicaContent(db, campaignId, versionIndex, frontier);
      const check = (v: unknown) =>
        assertReplicaContent(v, campaignId, versionIndex, frontier, checkpoint);
      const canonical = s.canonical(content);
      check(JSON.parse(canonical) as unknown);
      return { canonical, check, content, frontier, checkpoint };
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

it('keeps SUBMIT and the preliminary GM decision separate from OPEN and the local witness', () => {
  const site = setup();
  try {
    const { canonical, check, content, frontier, checkpoint } = capture(site);
    expect(canonical).not.toMatch(
      /player-local|canonicalWitnessText|exportDocument|publicKeySpkiBase64/u,
    );
    expect(canonical).toContain(site.preliminary.command.receipt.receiptId);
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
