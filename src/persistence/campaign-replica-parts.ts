import type Database from 'better-sqlite3';
import { networkApplicationStorage as s } from './network-local-application.js';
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

function statements(db: Db) {
  return {
    write: db.prepare(
      'INSERT INTO replica_content_part(side,owner_id,part_hash,first_version,body_json) VALUES (?,?,?,?,?)',
    ),
    read: db.prepare<[Side, string, string], Row>(
      'SELECT first_version,body_json FROM replica_content_part WHERE side=? AND owner_id=? AND part_hash=?',
    ),
  };
}

// A portable row has a stable body even though each occurrence has its own
// version-bound factHash. Keep one copy in each scope and never update it.
export function captureReplicaParts(db: Db, id: string, index: number) {
  if (!db.inTransaction) return s.fail();
  const { read, write } = statements(db);
  const introduced = new Set<string>();
  function capture({ factHash, ...body }: ReplicaEntry): Reference {
    const json = s.canonical(body);
    const partHash = s.sha(json);
    let row = read.get('host', id, partHash);
    if (!row) {
      if (write.run('host', id, partHash, index, json).changes !== 1) return s.fail();
      introduced.add(partHash);
      row = read.get('host', id, partHash);
    }
    const first = s.integer(row?.['first_version']);
    if (
      row?.['body_json'] !== json ||
      !first ||
      first > index ||
      (first === index) !== introduced.has(partHash)
    )
      return s.fail('SOURCE_CHANGED');
    return { family: body.family, sourceHash: body.sourceHash, factHash, partHash };
  }
  function resolve(value: unknown) {
    const ref = reference(value);
    return expand(ref, s.text(read.get('host', id, ref.partHash)?.['body_json']));
  }
  return { capture, resolve, added: () => [...introduced].sort() };
}

export function retainReplicaParts(db: Db, id: string, index: number, v: ReplicaVersion) {
  const { write, read } = statements(db);
  const { introduced } = manifest(v.contentJson);
  if (!db.inTransaction || introduced.length !== v.parts.length) return s.fail();
  for (const [i, hash] of introduced.entries()) {
    const json = s.text(v.parts[i]);
    if (s.sha(json) !== hash || write.run('peer', id, hash, index, json).changes !== 1)
      return s.fail();
    const row = read.get('peer', id, hash);
    if (row?.['first_version'] !== index || row['body_json'] !== json)
      return s.fail('SOURCE_CHANGED');
  }
  return introduced.length;
}

// Verify surviving bytes even when another version or part is absent. A
// missing row cannot prove divergence. A substituted row or placement can.
export function storedReplicaParts(db: Db, side: Side, id: string) {
  const byVersion = new Map<number, Map<string, string>>();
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
      'SELECT CAST(first_version AS TEXT) AS n,part_hash,body_json FROM replica_content_part WHERE side=? AND owner_id=? ORDER BY first_version,part_hash',
    )
    .iterate(side, id)) {
    const index = s.integer(Number(s.text(row['n'])));
    const hash = s.hash(row['part_hash']);
    const json = s.text(row['body_json']);
    if (!index || s.sha(json) !== hash) return s.fail('SOURCE_CHANGED');
    let found = byVersion.get(index);
    if (!found) {
      found = new Map();
      byVersion.set(index, found);
    }
    found.set(hash, json);
    location.set(hash, index);
  }
  return {
    indices: byVersion.keys(),
    *bodies() {
      for (const [first, rows] of byVersion) {
        for (const [hash, json] of rows) {
          const body = s.parseCanonicalObject(json);
          bind(s.text(body['family']), s.hash(body['sourceHash']), hash);
          yield [first, body] as const;
        }
      }
    },
    forVersion(index: number, contentJson: string) {
      const { introduced, entries } = manifest(contentJson);
      const parts = byVersion.get(index) ?? new Map<string, string>();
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
      return { parts: [...parts.values()], complete: parts.size === expected.size };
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
  return s.sha(s.canonical({ header, partHashes: v.parts.map((json) => s.sha(s.text(json))) }));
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
