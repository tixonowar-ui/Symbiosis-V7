import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIXTURE_ATLAS_PATHS } from '../../tests/fixtures/baseline-atlas-patch.js';
import {
  baselineFixtureManifest,
  createBaselineLineageFixture,
  BASELINE_FIXTURE_IDS,
} from '../../tests/fixtures/baseline-lineage.js';
import { BASELINE_LINEAGE_SEALS } from './baseline-lineage-seals.js';
import {
  captureReplayCatalogDigests,
  isApprovedBaselineLineagePair,
  verifyHistoricalBaselineLineage,
  verifyHistoricalBaselineManifest,
} from './baseline-lineage.js';
import {
  loadLocalCharacterExportBaseline,
  isStoredLocalCharacterExportBaselineCompatible,
  resolveStoredLocalCharacterExportBaseline,
  postSaveSha256,
  type LocalCharacterExportBaseline,
} from './local-character-export.js';

const seals = BASELINE_LINEAGE_SEALS;
const verify = (
  manifest: Uint8Array,
  catalogs = seals.replayCatalogDigests,
  tuple = seals.runtimeTuple,
) => verifyHistoricalBaselineLineage(manifest, catalogs, tuple);
let fixture: ReturnType<typeof createBaselineLineageFixture>;
let current: LocalCharacterExportBaseline;
beforeAll(async () => {
  fixture = createBaselineLineageFixture('B1');
  current = await loadLocalCharacterExportBaseline(fixture.projectRoot);
});
afterAll(() => fixture?.close());

describe('verified baseline lineage', () => {
  it('accepts only explicit forward pairs among the reviewed releases', () => {
    const ids = BASELINE_FIXTURE_IDS;
    for (const [from, to] of [
      ['B0', 'B1'],
      ['B0', 'B2'],
      ['B1', 'B2'],
      ['B0', 'B3'],
      ['B1', 'B3'],
      ['B2', 'B3'],
      ['B0', 'B4'],
      ['B1', 'B4'],
      ['B2', 'B4'],
      ['B3', 'B4'],
      ['B0', 'B5'],
      ['B1', 'B5'],
      ['B2', 'B5'],
      ['B3', 'B5'],
      ['B4', 'B5'],
      ['B0', 'B6'],
      ['B1', 'B6'],
      ['B2', 'B6'],
      ['B3', 'B6'],
      ['B4', 'B6'],
      ['B5', 'B6'],
      ['B0', 'B7'],
      ['B1', 'B7'],
      ['B2', 'B7'],
      ['B3', 'B7'],
      ['B4', 'B7'],
      ['B5', 'B7'],
      ['B6', 'B7'],
      ['B0', 'B8'],
      ['B1', 'B8'],
      ['B2', 'B8'],
      ['B3', 'B8'],
      ['B4', 'B8'],
      ['B5', 'B8'],
      ['B6', 'B8'],
      ['B7', 'B8'],
      ['B0', 'B9'],
      ['B1', 'B9'],
      ['B2', 'B9'],
      ['B3', 'B9'],
      ['B4', 'B9'],
      ['B5', 'B9'],
      ['B6', 'B9'],
      ['B7', 'B9'],
      ['B8', 'B9'],
      ['B0', 'B10'],
      ['B1', 'B10'],
      ['B2', 'B10'],
      ['B3', 'B10'],
      ['B4', 'B10'],
      ['B5', 'B10'],
      ['B6', 'B10'],
      ['B7', 'B10'],
      ['B8', 'B10'],
      ['B9', 'B10'],
      ['B0', 'B11'],
      ['B1', 'B11'],
      ['B2', 'B11'],
      ['B3', 'B11'],
      ['B4', 'B11'],
      ['B5', 'B11'],
      ['B6', 'B11'],
      ['B7', 'B11'],
      ['B8', 'B11'],
      ['B9', 'B11'],
      ['B10', 'B11'],
      ['B0', 'B12'],
      ['B1', 'B12'],
      ['B2', 'B12'],
      ['B3', 'B12'],
      ['B4', 'B12'],
      ['B5', 'B12'],
      ['B6', 'B12'],
      ['B7', 'B12'],
      ['B8', 'B12'],
      ['B9', 'B12'],
      ['B10', 'B12'],
      ['B11', 'B12'],
      ['B0', 'B13'],
      ['B1', 'B13'],
      ['B2', 'B13'],
      ['B3', 'B13'],
      ['B4', 'B13'],
      ['B5', 'B13'],
      ['B6', 'B13'],
      ['B7', 'B13'],
      ['B8', 'B13'],
      ['B9', 'B13'],
      ['B10', 'B13'],
      ['B11', 'B13'],
      ['B12', 'B13'],
      ['B0', 'B14'],
      ['B1', 'B14'],
      ['B2', 'B14'],
      ['B3', 'B14'],
      ['B4', 'B14'],
      ['B5', 'B14'],
      ['B6', 'B14'],
      ['B7', 'B14'],
      ['B8', 'B14'],
      ['B9', 'B14'],
      ['B10', 'B14'],
      ['B11', 'B14'],
      ['B12', 'B14'],
      ['B13', 'B14'],
      ['B0', 'B15'],
      ['B1', 'B15'],
      ['B2', 'B15'],
      ['B3', 'B15'],
      ['B4', 'B15'],
      ['B5', 'B15'],
      ['B6', 'B15'],
      ['B7', 'B15'],
      ['B8', 'B15'],
      ['B9', 'B15'],
      ['B10', 'B15'],
      ['B11', 'B15'],
      ['B12', 'B15'],
      ['B13', 'B15'],
      ['B14', 'B15'],
      ['B0', 'B16'],
      ['B1', 'B16'],
      ['B2', 'B16'],
      ['B3', 'B16'],
      ['B4', 'B16'],
      ['B5', 'B16'],
      ['B6', 'B16'],
      ['B7', 'B16'],
      ['B8', 'B16'],
      ['B9', 'B16'],
      ['B10', 'B16'],
      ['B11', 'B16'],
      ['B12', 'B16'],
      ['B13', 'B16'],
      ['B14', 'B16'],
      ['B15', 'B16'],
      ['B0', 'B17'],
      ['B1', 'B17'],
      ['B2', 'B17'],
      ['B3', 'B17'],
      ['B4', 'B17'],
      ['B5', 'B17'],
      ['B6', 'B17'],
      ['B7', 'B17'],
      ['B8', 'B17'],
      ['B9', 'B17'],
      ['B10', 'B17'],
      ['B11', 'B17'],
      ['B12', 'B17'],
      ['B13', 'B17'],
      ['B14', 'B17'],
      ['B15', 'B17'],
      ['B16', 'B17'],
      ['B0', 'B18'],
      ['B1', 'B18'],
      ['B2', 'B18'],
      ['B3', 'B18'],
      ['B4', 'B18'],
      ['B5', 'B18'],
      ['B6', 'B18'],
      ['B7', 'B18'],
      ['B8', 'B18'],
      ['B9', 'B18'],
      ['B10', 'B18'],
      ['B11', 'B18'],
      ['B12', 'B18'],
      ['B13', 'B18'],
      ['B14', 'B18'],
      ['B15', 'B18'],
      ['B16', 'B18'],
      ['B17', 'B18'],
      ['B0', 'B19'],
      ['B1', 'B19'],
      ['B2', 'B19'],
      ['B3', 'B19'],
      ['B4', 'B19'],
      ['B5', 'B19'],
      ['B6', 'B19'],
      ['B7', 'B19'],
      ['B8', 'B19'],
      ['B9', 'B19'],
      ['B10', 'B19'],
      ['B11', 'B19'],
      ['B12', 'B19'],
      ['B13', 'B19'],
      ['B14', 'B19'],
      ['B15', 'B19'],
      ['B16', 'B19'],
      ['B17', 'B19'],
      ['B18', 'B19'],
      ['B0', 'B20'],
      ['B1', 'B20'],
      ['B2', 'B20'],
      ['B3', 'B20'],
      ['B4', 'B20'],
      ['B5', 'B20'],
      ['B6', 'B20'],
      ['B7', 'B20'],
      ['B8', 'B20'],
      ['B9', 'B20'],
      ['B10', 'B20'],
      ['B11', 'B20'],
      ['B12', 'B20'],
      ['B13', 'B20'],
      ['B14', 'B20'],
      ['B15', 'B20'],
      ['B16', 'B20'],
      ['B17', 'B20'],
      ['B18', 'B20'],
      ['B19', 'B20'],
      ['B0', 'B21'],
      ['B1', 'B21'],
      ['B2', 'B21'],
      ['B3', 'B21'],
      ['B4', 'B21'],
      ['B5', 'B21'],
      ['B6', 'B21'],
      ['B7', 'B21'],
      ['B8', 'B21'],
      ['B9', 'B21'],
      ['B10', 'B21'],
      ['B11', 'B21'],
      ['B12', 'B21'],
      ['B13', 'B21'],
      ['B14', 'B21'],
      ['B15', 'B21'],
      ['B16', 'B21'],
      ['B17', 'B21'],
      ['B18', 'B21'],
      ['B19', 'B21'],
      ['B20', 'B21'],
      ['B0', 'B22'],
      ['B1', 'B22'],
      ['B2', 'B22'],
      ['B3', 'B22'],
      ['B4', 'B22'],
      ['B5', 'B22'],
      ['B6', 'B22'],
      ['B7', 'B22'],
      ['B8', 'B22'],
      ['B9', 'B22'],
      ['B10', 'B22'],
      ['B11', 'B22'],
      ['B12', 'B22'],
      ['B13', 'B22'],
      ['B14', 'B22'],
      ['B15', 'B22'],
      ['B16', 'B22'],
      ['B17', 'B22'],
      ['B18', 'B22'],
      ['B19', 'B22'],
      ['B20', 'B22'],
      ['B21', 'B22'],
      ['B0', 'B23'],
      ['B1', 'B23'],
      ['B2', 'B23'],
      ['B3', 'B23'],
      ['B4', 'B23'],
      ['B5', 'B23'],
      ['B6', 'B23'],
      ['B7', 'B23'],
      ['B8', 'B23'],
      ['B9', 'B23'],
      ['B10', 'B23'],
      ['B11', 'B23'],
      ['B12', 'B23'],
      ['B13', 'B23'],
      ['B14', 'B23'],
      ['B15', 'B23'],
      ['B16', 'B23'],
      ['B17', 'B23'],
      ['B18', 'B23'],
      ['B19', 'B23'],
      ['B20', 'B23'],
      ['B21', 'B23'],
      ['B22', 'B23'],
    ] as const) {
      expect(isApprovedBaselineLineagePair(ids[from], ids[to])).toBe(true);
      expect(() =>
        verifyHistoricalBaselineLineage(
          baselineFixtureManifest(to),
          seals.replayCatalogDigests,
          seals.runtimeTuple,
          ids[from],
        ),
      ).not.toThrow();
      expect(isApprovedBaselineLineagePair(ids[to], ids[from])).toBe(false);
      expect(() =>
        verifyHistoricalBaselineLineage(
          baselineFixtureManifest(from),
          seals.replayCatalogDigests,
          seals.runtimeTuple,
          ids[to],
        ),
      ).toThrow('not an approved');
    }
    for (const release of Object.keys(ids) as (keyof typeof ids)[]) {
      expect(isApprovedBaselineLineagePair(ids[release], ids[release])).toBe(true);
      expect(() =>
        verifyHistoricalBaselineLineage(
          baselineFixtureManifest(release),
          seals.replayCatalogDigests,
          seals.runtimeTuple,
          ids[release],
        ),
      ).not.toThrow();
    }
    expect(isApprovedBaselineLineagePair(ids.B1, 'sha256:future')).toBe(false);
    expect(isApprovedBaselineLineagePair('sha256:unknown', ids.B2)).toBe(false);
  });

  it('preserves the B20 to B21 import owner claim change in the historical manifests', () => {
    const historicalManifest = new URL('./baselines/atlas-v1.25.checksums.sha256', import.meta.url);
    const original = readFileSync(historicalManifest);
    expect(original.equals(baselineFixtureManifest('B20'))).toBe(true);
    const successor = readFileSync(
      new URL('./baselines/atlas-v1.26.checksums.sha256', import.meta.url),
    );
    expect(successor.equals(baselineFixtureManifest('B21'))).toBe(true);
    expectOnlyAtlasChanges(original, successor, seals.importOwnerClaimAtlas);
  });

  function expectOnlyAtlasChanges(
    original: Buffer,
    delivered: Buffer,
    atlas: Readonly<Record<string, string>>,
  ) {
    const lines = (bytes: Buffer) => bytes.toString('utf8').trimEnd().split('\n');
    const previous = lines(original);
    const next = lines(delivered);
    expect(next.map((line) => line.slice(66))).toEqual(previous.map((line) => line.slice(66)));
    expect(
      next.filter((line, index) => line !== previous[index]).map((line) => line.slice(66)),
    ).toEqual(Object.keys(atlas));
  }

  it('preserves the B21 to B22 checkpoint audit change in the historical manifests', () => {
    const historicalManifest = new URL('./baselines/atlas-v1.26.checksums.sha256', import.meta.url);
    const original = readFileSync(historicalManifest);
    expect(original.equals(baselineFixtureManifest('B21'))).toBe(true);
    const successor = readFileSync(
      new URL('./baselines/atlas-v1.27.checksums.sha256', import.meta.url),
    );
    expect(successor.equals(baselineFixtureManifest('B22'))).toBe(true);
    expectOnlyAtlasChanges(original, successor, seals.checkpointAuditAtlas);
  });

  it('preserves each original release under B23 and changes only its two Atlas mirrors', async () => {
    const historicalManifest = new URL('./baselines/atlas-v1.27.checksums.sha256', import.meta.url);
    const original = readFileSync(historicalManifest);
    expect(original.equals(baselineFixtureManifest('B22'))).toBe(true);
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const delivered = readFileSync(join(root, 'artifacts/CHECKSUMS.sha256'));
    expect(delivered.equals(baselineFixtureManifest('B23'))).toBe(true);
    expectOnlyAtlasChanges(original, delivered, seals.replicaCustodyAtlas);
    const baseline = await loadLocalCharacterExportBaseline(root);
    expect(baseline.baselineVersion).toBe(BASELINE_FIXTURE_IDS.B23);
    expect(isApprovedBaselineLineagePair(BASELINE_FIXTURE_IDS.B23, baseline.baselineVersion)).toBe(
      true,
    );
    expect(isApprovedBaselineLineagePair('sha256:unknown', baseline.baselineVersion)).toBe(false);
    const foreign = 'sha256:' + '0'.repeat(64);
    expect(isStoredLocalCharacterExportBaselineCompatible(baseline, foreign)).toBe(false);
    expect(() => resolveStoredLocalCharacterExportBaseline(baseline, foreign)).toThrow(
      'unknown stored baseline',
    );
    for (const id of Object.values(BASELINE_FIXTURE_IDS)) {
      const stored = resolveStoredLocalCharacterExportBaseline(baseline, id);
      expect(stored.baselineVersion).toBe(id);
      expect(stored.catalog).toBe(baseline.catalog);
      expect(Object.isFrozen(stored)).toBe(true);
    }
    expect(readFileSync(historicalManifest).equals(original)).toBe(true);
    expect(readFileSync(join(root, 'artifacts/CHECKSUMS.sha256')).equals(delivered)).toBe(true);
  });

  it.each([
    {
      from: 'B21',
      to: 'B22',
      original: seals.importOwnerClaimAtlas,
      successor: seals.checkpointAuditAtlas,
    },
    {
      from: 'B22',
      to: 'B23',
      original: seals.checkpointAuditAtlas,
      successor: seals.replicaCustodyAtlas,
    },
  ] as const)(
    'rejects mixed $from and $to mirrors, changed replay sources and runtime contracts',
    ({ from, to, original, successor }) => {
      const manifest = baselineFixtureManifest(to);
      const id = BASELINE_FIXTURE_IDS[from];
      const text = manifest.toString('utf8');
      const { replayCatalogDigests: catalogs, runtimeTuple: tuple } = seals;
      for (const path of FIXTURE_ATLAS_PATHS) {
        const mixed = Buffer.from(text.replace(successor[path], original[path]));
        expect(() => verifyHistoricalBaselineLineage(mixed, catalogs, tuple, id)).toThrow(
          'not an approved',
        );
      }
      expect(() => verifyHistoricalBaselineLineage(manifest, {}, tuple, id)).toThrow(
        'catalog source seal',
      );
      const changed = { ...tuple, catalogVersion: 'unapproved' };
      expect(() => verifyHistoricalBaselineLineage(manifest, catalogs, changed, id)).toThrow(
        'runtime contract tuple',
      );
    },
  );

  it('registers immutable B0 and B1 views under real B2 bytes without rewriting either manifest', async () => {
    const probe = createBaselineLineageFixture('B2');
    try {
      const next = await loadLocalCharacterExportBaseline(probe.projectRoot);
      expect(next.baselineVersion).toBe(BASELINE_FIXTURE_IDS.B2);
      for (const release of ['B0', 'B1'] as const) {
        const id = BASELINE_FIXTURE_IDS[release];
        expect(isStoredLocalCharacterExportBaselineCompatible(next, id)).toBe(true);
        const historical = resolveStoredLocalCharacterExportBaseline(next, id);
        expect(historical.baselineVersion).toBe(id);
        expect(historical.catalog).toBe(next.catalog);
        expect(Object.isFrozen(historical)).toBe(true);
        expect(resolveStoredLocalCharacterExportBaseline(historical, BASELINE_FIXTURE_IDS.B2)).toBe(
          next,
        );
      }
    } finally {
      probe.close();
    }
  });
  // Full clean01 recorded 31.806s at 30s; 60s is finite case-only headroom.
  it('registers B0/B1/B2 immutable views under exact B3 without losing the old seals', async () => {
    const probe = createBaselineLineageFixture('B3');
    try {
      const next = await loadLocalCharacterExportBaseline(probe.projectRoot);
      expect(next.baselineVersion).toBe(BASELINE_FIXTURE_IDS.B3);
      for (const release of ['B0', 'B1', 'B2'] as const) {
        const prior = resolveStoredLocalCharacterExportBaseline(
          next,
          BASELINE_FIXTURE_IDS[release],
        );
        expect(prior.baselineVersion).toBe(BASELINE_FIXTURE_IDS[release]);
        expect(prior.catalog).toBe(next.catalog);
        expect(Object.isFrozen(prior)).toBe(true);
        expect(() =>
          verifyHistoricalBaselineLineage(
            baselineFixtureManifest('B3'),
            { ...seals.replayCatalogDigests, 'generated/spec/rules/rules.json': '0'.repeat(64) },
            seals.runtimeTuple,
            prior.baselineVersion,
          ),
        ).toThrow('catalog source seal');
      }
      const corrupt = Buffer.concat([baselineFixtureManifest('B3'), Buffer.from('\n')]);
      expect(() =>
        verifyHistoricalBaselineLineage(
          corrupt,
          seals.replayCatalogDigests,
          seals.runtimeTuple,
          BASELINE_FIXTURE_IDS.B2,
        ),
      ).toThrow('not an approved');
    } finally {
      probe.close();
    }
  }, 60_000);

  // Full clean01 recorded 48.464s at 30s; 90s is finite case-only headroom.
  it('refuses unknown current Atlas bytes before a warm fixture cache can overwrite them', () => {
    const probe = createBaselineLineageFixture('B0');
    try {
      probe.apply('B1');
      probe.apply('B0');
      const atlasPath = join(
        probe.projectRoot,
        'artifacts/atlas/Symbiosis_V7_Web_UI_Screen_Atlas_v1.2.json',
      );
      const altered = Buffer.concat([readFileSync(atlasPath), Buffer.from('\n')]);
      const manifestPath = join(probe.projectRoot, 'artifacts/CHECKSUMS.sha256');
      const manifest = readFileSync(manifestPath);
      writeFileSync(atlasPath, altered);
      expect(() => probe.apply('B1')).toThrow('fixture requires exact known Atlas bytes');
      expect(readFileSync(atlasPath).equals(altered)).toBe(true);
      expect(readFileSync(manifestPath).equals(manifest)).toBe(true);
    } finally {
      probe.close();
    }
  }, 90_000);

  it('accepts the two sealed releases with all 24 replay catalogs and the exact tuple', () => {
    expect(Object.keys(seals.replayCatalogDigests)).toHaveLength(24);
    expect(captureReplayCatalogDigests(fixture.projectRoot)).toEqual(seals.replayCatalogDigests);
    expect(() => verify(baselineFixtureManifest('B0'))).not.toThrow();
    expect(() => verify(baselineFixtureManifest('B1'))).not.toThrow();
    const historical = resolveStoredLocalCharacterExportBaseline(current, BASELINE_FIXTURE_IDS.B0);
    expect(historical).not.toBe(current);
    expect(historical.baselineVersion).toBe(BASELINE_FIXTURE_IDS.B0);
    expect(historical.catalog).toBe(current.catalog);
    expect(historical.skillCatalog).toBe(current.skillCatalog);
    expect(Object.isFrozen(historical)).toBe(true);
    expect(resolveStoredLocalCharacterExportBaseline(current, BASELINE_FIXTURE_IDS.B0)).toBe(
      historical,
    );
    expect(resolveStoredLocalCharacterExportBaseline(historical, BASELINE_FIXTURE_IDS.B1)).toBe(
      current,
    );
    expect(current.baselineVersion).toBe(BASELINE_FIXTURE_IDS.B1);
  });

  it('previews registered compatibility without hiding invalid trusted contexts', () => {
    expect(isStoredLocalCharacterExportBaselineCompatible(current, BASELINE_FIXTURE_IDS.B1)).toBe(
      true,
    );
    expect(isStoredLocalCharacterExportBaselineCompatible(current, BASELINE_FIXTURE_IDS.B0)).toBe(
      true,
    );
    expect(isStoredLocalCharacterExportBaselineCompatible(current, 'sha256:unregistered')).toBe(
      false,
    );
    expect(() =>
      isStoredLocalCharacterExportBaselineCompatible({ ...current }, BASELINE_FIXTURE_IDS.B1),
    ).toThrow('unverified');
  });

  it('rejects unknown IDs and structurally identical untrusted contexts', () => {
    expect(() => resolveStoredLocalCharacterExportBaseline(current, 'sha256:unknown')).toThrow(
      'unknown stored baseline',
    );
    expect(() =>
      resolveStoredLocalCharacterExportBaseline({ ...current }, BASELINE_FIXTURE_IDS.B0),
    ).toThrow('unverified');
    expect(() =>
      resolveStoredLocalCharacterExportBaseline(
        { ...current, baselineVersion: BASELINE_FIXTURE_IDS.B0 },
        BASELINE_FIXTURE_IDS.B0,
      ),
    ).toThrow('unverified');
  });

  it('rejects corruption of the historical byte seal', () => {
    const old = baselineFixtureManifest('B0');
    expect(() => verifyHistoricalBaselineManifest(old)).not.toThrow();
    expect(() => verifyHistoricalBaselineManifest(Buffer.concat([old, Buffer.from('\n')]))).toThrow(
      'historical manifest seal',
    );
  });

  it('rejects unapproved Atlas-only successors, non-Atlas changes and changed path sets', () => {
    const text = baselineFixtureManifest('B1').toString('utf8');
    const first = Object.values(seals.successorAtlas)[0]!;
    const nonAtlasDigest = text
      .split(/\r?\n/u)
      .find((line) => line.includes('  registries/'))!
      .slice(0, 64);
    for (const altered of [
      text.replace(first, '0'.repeat(64)),
      text.replace(nonAtlasDigest, '0'.repeat(64)),
      text.replace('atlas/Symbiosis_V7_Web_UI_Screen_Atlas_v1.2.json', 'atlas/renamed.json'),
      `${text}${'0'.repeat(64)}  extra.json\n`,
      text.split('\n').slice(1).join('\n'),
    ])
      expect(() => verify(Buffer.from(altered))).toThrow();
  });

  it('checks every transitive replay source and refuses missing or additional sources', () => {
    const manifest = baselineFixtureManifest('B1');
    for (const path of Object.keys(seals.replayCatalogDigests))
      expect(() =>
        verifyHistoricalBaselineLineage(
          manifest,
          { ...seals.replayCatalogDigests, [path]: '0'.repeat(64) },
          seals.runtimeTuple,
        ),
      ).toThrow('catalog source seal');
    expect(() => verifyHistoricalBaselineLineage(manifest, {}, seals.runtimeTuple)).toThrow(
      'catalog source seal',
    );
    expect(() =>
      verifyHistoricalBaselineLineage(
        manifest,
        { ...seals.replayCatalogDigests, extra: '0'.repeat(64) },
        seals.runtimeTuple,
      ),
    ).toThrow('catalog source seal');
  });

  it('checks every runtime tuple value and disallows extended tuple claims', () => {
    for (const key of Object.keys(seals.runtimeTuple))
      expect(() =>
        verifyHistoricalBaselineLineage(baselineFixtureManifest('B1'), seals.replayCatalogDigests, {
          ...seals.runtimeTuple,
          [key]: 'unapproved',
        }),
      ).toThrow('runtime contract tuple');
    const extended = { ...seals.runtimeTuple, browserApproved: true };
    expect(() =>
      verifyHistoricalBaselineLineage(
        baselineFixtureManifest('B1'),
        seals.replayCatalogDigests,
        extended,
      ),
    ).toThrow('runtime contract tuple');
  });

  it('detects mutable label-map changes even after issuing a historical view', async () => {
    const mutable = await loadLocalCharacterExportBaseline(fixture.projectRoot);
    const historical = resolveStoredLocalCharacterExportBaseline(mutable, BASELINE_FIXTURE_IDS.B0);
    (mutable.classLabels as Map<string, string>).set('UNKNOWN_CLASS', 'forged label');
    expect(() =>
      resolveStoredLocalCharacterExportBaseline(mutable, BASELINE_FIXTURE_IDS.B1),
    ).toThrow('mutated');
    expect(() =>
      resolveStoredLocalCharacterExportBaseline(historical, BASELINE_FIXTURE_IDS.B0),
    ).toThrow('mutated');
  });

  // Full clean01 recorded 31.034s at 30s; 60s is finite case-only headroom.
  it('refuses actual self-checksummed unknown B2 while preserving the current-loader ID algorithm', async () => {
    const path = Object.keys(seals.successorAtlas)[0]!;
    const atlasPath = join(fixture.projectRoot, 'artifacts', path);
    const manifestPath = join(fixture.projectRoot, 'artifacts/CHECKSUMS.sha256');
    const oldAtlas = readFileSync(atlasPath);
    const oldManifest = readFileSync(manifestPath);
    try {
      const bytes = Buffer.concat([oldAtlas, Buffer.from('\n')]);
      writeFileSync(atlasPath, bytes);
      const manifest = Buffer.from(
        oldManifest.toString('utf8').replace(postSaveSha256(oldAtlas), postSaveSha256(bytes)),
      );
      writeFileSync(manifestPath, manifest);
      const other = await loadLocalCharacterExportBaseline(fixture.projectRoot);
      expect(other.baselineVersion).toBe(`sha256:${postSaveSha256(manifest)}`);
      expect(() =>
        resolveStoredLocalCharacterExportBaseline(other, BASELINE_FIXTURE_IDS.B0),
      ).toThrow('not an approved historical successor');
      expect(resolveStoredLocalCharacterExportBaseline(other, other.baselineVersion)).toBe(other);
      expect(isStoredLocalCharacterExportBaselineCompatible(other, BASELINE_FIXTURE_IDS.B0)).toBe(
        false,
      );
      expect(isStoredLocalCharacterExportBaselineCompatible(other, other.baselineVersion)).toBe(
        true,
      );
    } finally {
      writeFileSync(atlasPath, oldAtlas);
      writeFileSync(manifestPath, oldManifest);
    }
  }, 60_000);

  it('refuses a changed item replay source even when current export catalogs still load', async () => {
    const path = join(fixture.projectRoot, 'generated/spec/items/weapon-profiles.json');
    const bytes = readFileSync(path);
    try {
      writeFileSync(path, Buffer.concat([bytes, Buffer.from('\n')]));
      const changed = await loadLocalCharacterExportBaseline(fixture.projectRoot);
      expect(changed.baselineVersion).toBe(BASELINE_FIXTURE_IDS.B1);
      expect(() =>
        resolveStoredLocalCharacterExportBaseline(changed, BASELINE_FIXTURE_IDS.B0),
      ).toThrow('catalog source seal');
      expect(() =>
        isStoredLocalCharacterExportBaselineCompatible(changed, BASELINE_FIXTURE_IDS.B0),
      ).toThrow('catalog source seal');
    } finally {
      writeFileSync(path, bytes);
    }
  });
});
