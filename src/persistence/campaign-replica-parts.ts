import type Database from 'better-sqlite3';
import {
  networkApplicationStorage as s,
  type NetworkPublicIdentity,
} from './network-local-application.js';
import { checkPublicImportSeal, sealImport } from './gm-character-import.js';
import { replicaPublicIdentity, replicaPublicKey } from './campaign-replica-version.js';
import type { ReplicaStorageWitness } from './replica-storage-witness.js';
import type { ReplicaVersion } from './campaign-replica-version.js';
import type { ReplicaEntry } from './campaign-replica-content.js';

type Db = Database.Database;
type Row = Record<string, unknown>;
type Side = 'host' | 'peer';

interface Reference {
  readonly family: string;
  readonly sourceHash: string;
  readonly factHash: string;
  readonly partHash: string;
}

function reference(value: unknown) {
  const row = s.object(value, ['family', 'sourceHash', 'factHash', 'partHash']);
  return {
    family: s.text(row['family']),
    sourceHash: s.hash(row['sourceHash']),
    factHash: s.hash(row['factHash']),
    partHash: s.hash(row['partHash']),
  };
}

function manifest(json: string) {
  const value = s.object(s.parseCanonicalObject(json), [
    'campaignId',
    'versionIndex',
    'entries',
    'introduced',
  ]);
  const list = value['entries'],
    introduced = value['introduced'];
  if (!Array.isArray(list) || !Array.isArray(introduced)) return s.fail();
  const entries = (list as unknown[]).map(reference);
  const added = (introduced as unknown[]).map(s.hash);
  const needed = new Set(entries.map((e) => e.partHash));
  if (added.some((hash, i) => !needed.has(hash) || (i > 0 && hash <= added[i - 1]!)))
    return s.fail();
  return {
    campaignId: s.text(value['campaignId']),
    versionIndex: s.integer(value['versionIndex']),
    entries,
    introduced: added,
  };
}

function expand(ref: Reference, body: string) {
  const part = s.object(s.parseCanonicalObject(body), ['family', 'sourceHash', 'fields', 'fact']);
  if (part['family'] !== ref.family || part['sourceHash'] !== ref.sourceHash) return s.fail();
  return { ...part, factHash: ref.factHash };
}

// The per-version manifests may be missing at the same time as some of
// their neighbours. A local placement seal keeps each surviving part tied
// to the exact branch seen at insertion, including across those gaps.
// It is never transmitted, used to reconstruct a row or counted as a STORE.
const PLACEMENT = 'CAMPAIGN-REPLICA-PART/v1';
type Link = readonly [versionHash: string, sourceHash: string];
type Registration = ReplicaStorageWitness['registration'];

function priorLinks(db: Db, side: Side, id: string, index: number): Link[] {
  const links: Link[] = [];
  const sql =
    side === 'host'
      ? `SELECT v.version_index,v.version_hash,r.source_hash
       FROM campaign_checkpoint_version v
       LEFT JOIN campaign_replica_source r USING(campaign_id,version_index)
       WHERE v.campaign_id=? AND v.version_index<? ORDER BY v.version_index`
      : `SELECT version_index,version_json FROM replica_retained_version
       WHERE assignment_id=? AND version_index<? ORDER BY version_index`;
  for (const row of db.prepare<[string, number], Row>(sql).iterate(id, index)) {
    if (row['version_index'] !== links.length + 1) return s.fail('SOURCE_CHANGED');
    if (side === 'host') links.push([s.hash(row['version_hash']), s.hash(row['source_hash'])]);
    else {
      const header = s.parseCanonicalObject(s.text(row['version_json']));
      links.push([s.sha(s.text(header['recordJson'])), s.hash(header['sourceHash'])]);
    }
  }
  if (links.length !== index - 1) return s.fail('SOURCE_CHANGED');
  return links;
}

function appendParts(
  db: Db,
  side: Side,
  id: string,
  registration: Registration,
  links: readonly Link[],
  entries: Iterable<readonly [string, string]>,
) {
  const firstVersion = links.length;
  const { registrationId, ownerDeviceId } = registration;
  const lineageHash = s.sha(s.canonical(links));
  const key = replicaPublicKey(replicaPublicIdentity(db, ownerDeviceId));
  const { read, write } = statements(db);
  for (const [partHash, json] of entries) {
    const body = { side, id, registrationId, firstVersion, partHash, lineageHash };
    const signature = sealImport(db, ownerDeviceId, PLACEMENT, body);
    checkPublicImportSeal(key, PLACEMENT, body, signature);
    const placement = s.canonical({ links, signature });
    if (write.run(side, id, partHash, firstVersion, json, placement).changes !== 1) return s.fail();
    const row = read.get(side, id, partHash);
    if (
      row?.['first_version'] !== firstVersion ||
      row['body_json'] !== json ||
      row['placement_json'] !== placement
    )
      return s.fail('SOURCE_CHANGED');
  }
}

function placements(
  side: Side,
  id: string,
  registrationId: string,
  identity: NetworkPublicIdentity,
) {
  const key = replicaPublicKey(identity);
  const links: Link[] = [];
  const known = new Map<number, string>();
  return {
    add(firstVersion: number, partHash: string, placement: string) {
      const value = s.object(s.parseCanonicalObject(placement), ['links', 'signature']);
      const line = value['links'];
      if (!Array.isArray(line) || line.length !== firstVersion) return s.fail('SOURCE_CHANGED');
      const lineageHash = s.sha(s.canonical(line));
      const body = { side, id, registrationId, firstVersion, partHash, lineageHash };
      try {
        checkPublicImportSeal(key, PLACEMENT, body, s.text(value['signature']));
      } catch {
        return s.fail('SOURCE_CHANGED');
      }
      const previous = known.get(firstVersion);
      if (previous === lineageHash) return;
      if (previous !== undefined) return s.fail('SOURCE_CHANGED');
      for (const [i, pair] of (line as unknown[]).entries()) {
        if (!Array.isArray(pair) || pair.length !== 2) return s.fail();
        const version = s.hash(pair[0]),
          source = s.hash(pair[1]);
        const original = links[i];
        if (!original) links.push([version, source]);
        else if (original[0] !== version || original[1] !== source) return s.fail('SOURCE_CHANGED');
      }
      known.set(firstVersion, lineageHash);
    },
    check(this: void, index: number, versionHash: string, sourceHash: string) {
      const at = links[index - 1];
      if (at && (at[0] !== versionHash || at[1] !== sourceHash)) return s.fail('SOURCE_CHANGED');
    },
    positions(this: void) {
      return links.map(([versionHash, sourceHash], i) => ({
        index: i + 1,
        versionHash,
        sourceHash,
        previousSourceHash: links[i - 1]?.[1] ?? null,
      }));
    },
  };
}

function statements(db: Db) {
  return {
    write: db.prepare(
      'INSERT INTO replica_content_part(side,owner_id,part_hash,first_version,body_json,placement_json) VALUES (?,?,?,?,?,?)',
    ),
    read: db.prepare<[Side, string, string], Row>(
      'SELECT first_version,body_json,placement_json FROM replica_content_part WHERE side=? AND owner_id=? AND part_hash=?',
    ),
  };
}

// A portable row has a stable body even though each occurrence has its own
// version-bound factHash. Keep one copy in each scope and never update it.
export function captureReplicaParts(db: Db, id: string, index: number) {
  if (!db.inTransaction) return s.fail();
  const { read } = statements(db);
  const added = new Map<string, string>();
  function capture({ factHash, ...body }: ReplicaEntry): Reference {
    const json = s.canonical(body);
    const partHash = s.sha(json);
    const row = read.get('host', id, partHash);
    if (!row) {
      if (added.has(partHash) && added.get(partHash) !== json) return s.fail('SOURCE_CHANGED');
      added.set(partHash, json);
    } else {
      const first = s.integer(row['first_version']);
      if (row['body_json'] !== json || !first || first >= index) return s.fail('SOURCE_CHANGED');
    }
    return { family: body.family, sourceHash: body.sourceHash, factHash, partHash };
  }
  function resolve(value: unknown) {
    const ref = reference(value);
    return expand(
      ref,
      added.get(ref.partHash) ?? s.text(read.get('host', id, ref.partHash)?.['body_json']),
    );
  }
  // Compute the manifest before sealing any new row. The original signed
  // manifest and the local placement each have an independent purpose.
  function persist(registration: Registration, versionHash: string, sourceHash: string) {
    const links = priorLinks(db, 'host', id, index);
    links.push([versionHash, sourceHash]);
    appendParts(db, 'host', id, registration, links, added);
  }
  return { capture, resolve, added: () => [...added.keys()].sort(), persist };
}

export function retainReplicaParts(db: Db, id: string, start: number, registration: Registration) {
  if (!db.inTransaction) return s.fail();
  const links = priorLinks(db, 'peer', id, start + 1);
  return (index: number, v: ReplicaVersion) => {
    const { introduced } = manifest(v.contentJson);
    if (index !== links.length + 1 || introduced.length !== v.parts.length) return s.fail();
    const entries = introduced.map((hash, i) => {
      const json = s.text(v.parts[i]);
      if (s.sha(json) !== hash) return s.fail();
      return [hash, json] as const;
    });
    links.push([s.sha(v.recordJson), s.hash(v.sourceHash)]);
    appendParts(db, 'peer', id, registration, links, entries);
    return introduced.length;
  };
}

// Verify surviving bytes even when another version or part is absent. A
// missing row cannot prove divergence. A substituted row or placement can.
export function storedReplicaParts(
  db: Db,
  side: Side,
  id: string,
  registrationId: string,
  identity: NetworkPublicIdentity,
  purpose: 'READ' | 'CHECK' = 'READ',
) {
  const anchors = placements(side, id, registrationId, identity);
  // Mutation gates check every surviving byte but need bodies only when
  // investigating a gap. Reread such a body in the same SQL snapshot.
  const retained = purpose === 'CHECK' && db.inTransaction ? null : new Map<string, string>();
  const byVersion = new Map<number, Set<string>>();
  const location = new Map<string, number>();
  const earlier = new Map<string, number>();
  const rowHashes = new Map<string, string>();
  function bind(family: string, sourceHash: string, partHash: string) {
    const key = family + '/' + sourceHash;
    const previous = rowHashes.get(key);
    if (previous !== undefined && previous !== partHash) return s.fail('SOURCE_CHANGED');
    rowHashes.set(key, partHash);
  }
  for (const row of db
    .prepare<[Side, string], Row>(
      'SELECT CAST(first_version AS TEXT) AS n,part_hash,body_json,placement_json FROM replica_content_part WHERE side=? AND owner_id=? ORDER BY part_hash',
    )
    .iterate(side, id)) {
    const index = s.integer(Number(s.text(row['n'])));
    const hash = s.hash(row['part_hash']);
    const json = s.text(row['body_json']);
    if (!index || s.sha(json) !== hash) return s.fail('SOURCE_CHANGED');
    anchors.add(index, hash, s.text(row['placement_json']));
    let found = byVersion.get(index);
    if (!found) {
      found = new Set();
      byVersion.set(index, found);
    }
    if (found.has(hash)) return s.fail('SOURCE_CHANGED');
    found.add(hash);
    retained?.set(hash, json);
    location.set(hash, index);
  }
  // Sorting only compact keys avoids an SQLite sort of every large payload.
  const indices = [...byVersion.keys()].sort((a, b) => a - b);
  const read = retained
    ? null
    : db.prepare<[Side, string, string], Row>(
        'SELECT first_version,body_json FROM replica_content_part WHERE side=? AND owner_id=? AND part_hash=?',
      );
  function bodyFor(index: number, hash: string) {
    if (retained) return retained.get(hash) ?? s.fail();
    if (!db.inTransaction || !read) return s.fail();
    const row = read.get(side, id, hash);
    const body = s.text(row?.['body_json']);
    if (row?.['first_version'] !== index || s.sha(body) !== hash) return s.fail('SOURCE_CHANGED');
    return body;
  }
  return {
    check: anchors.check,
    positions: anchors.positions,
    indices,
    *bodies() {
      for (const first of indices) {
        for (const hash of byVersion.get(first) ?? s.fail()) {
          const body = s.parseCanonicalObject(bodyFor(first, hash));
          bind(s.text(body['family']), s.hash(body['sourceHash']), hash);
          yield [first, body] as const;
        }
      }
    },
    forVersion(index: number, contentJson: string) {
      const { introduced, entries } = manifest(contentJson);
      const parts = byVersion.get(index) ?? new Set<string>();
      const expected = new Set(introduced);
      // An absent manifest at the recorded location cannot hide a contradiction
      // with another surviving manifest. Introductions are exact; a reference
      // to a previously retained item also bounds its latest possible origin.
      for (const { partHash, family, sourceHash } of entries) {
        bind(family, sourceHash, partHash);
        const first = location.get(partHash);
        // A signed declaration is binding even if the body and its
        // original header were lost. A reference without an introduction
        // requires a strictly earlier version in either traversal order.
        if (expected.has(partHash)) {
          const bound = earlier.get(partHash);
          if ((first !== undefined && first !== index) || (bound !== undefined && index >= bound))
            return s.fail('SOURCE_CHANGED');
          location.set(partHash, index);
        } else {
          if (index === 1 || (first !== undefined && first >= index))
            return s.fail('SOURCE_CHANGED');
          earlier.set(partHash, Math.min(index, earlier.get(partHash) ?? index));
        }
      }
      for (const hash of parts.keys()) if (!expected.has(hash)) return s.fail('SOURCE_CHANGED');
      return { partHashes: [...parts], complete: parts.size === expected.size };
    },
    materialize(index: number, hashes: readonly string[]) {
      if (purpose !== 'READ') return s.fail('INVALID_INPUT');
      const actual = byVersion.get(index) ?? new Set<string>();
      if (hashes.length !== actual.size) return s.fail('SOURCE_CHANGED');
      return Array.from(actual, (hash, i) => {
        if (hashes[i] !== hash) return s.fail('SOURCE_CHANGED');
        return bodyFor(index, hash);
      });
    },
  };
}

export function replicaVersionHeader(v: ReplicaVersion) {
  const { parts, ...header } = v;
  if (!Array.isArray(parts)) return s.fail();
  return header;
}

// Never serialize multiple rows as one string, even while comparing retries
// or describing broken histories. Digests bind the exact order and contents.
export function replicaVersionHash(v: ReplicaVersion) {
  const header = replicaVersionHeader(v);
  return replicaCommitmentHash(
    header,
    v.parts.map((json) => s.sha(s.text(json))),
  );
}

export function replicaCommitmentHash(
  header: Omit<ReplicaVersion, 'parts'>,
  partHashes: readonly string[],
) {
  return s.sha(s.canonical({ header, partHashes }));
}

export function replicaPartReader() {
  const retained = new Map<string, string>();
  return (v: ReplicaVersion) => {
    const { entries, versionIndex, campaignId, introduced } = manifest(v.contentJson);
    if (!Array.isArray(v.parts) || introduced.length !== v.parts.length) return s.fail();
    for (const [i, hash] of introduced.entries()) {
      const json = s.text(v.parts[i]);
      if (retained.has(hash) || s.sha(json) !== hash) return s.fail();
      retained.set(hash, json);
    }
    return {
      content: { campaignId, versionIndex, entries },
      resolve: (value: unknown) => {
        const ref = reference(value);
        return expand(ref, retained.get(ref.partHash) ?? s.fail());
      },
    };
  };
}
