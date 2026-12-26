import { fork, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { Browser } from '@playwright/test';
import {
  createCreationFinalizationSetup,
  creationFinalSaveRequest,
  creationPropertySummaryRequest,
} from './creation-finalization-stage.js';
import { commitCreationFinalization } from '../../src/host/creation-finalization.js';
import { loadNetworkApplicationConfig } from '../../src/host/network-application-config.js';
import { loadNetworkInstallation } from '../../src/host/network-installation.js';
import { readLocalNetworkApplicationEvent } from '../../src/persistence/network-local-application.js';
import {
  localLobbyState,
  readLocalAdmission,
} from '../../src/persistence/local-campaign-admission.js';
import { readHostLocalRoster } from '../../src/persistence/local-seat-roster.js';
import { readCampaignCreationCursor } from '../../src/persistence/campaign-creation.js';
import { readCampaignLobbyLedger } from '../../src/persistence/campaign-lobby.js';
import {
  readHostLocalCharacterOwner,
  readHostLocalSeatHandoff,
} from '../../src/persistence/host-local-seat.js';
import { hostBindingReceiptValue } from '../../src/shared/host-seat.js';
import { inspectGmImportCandidate } from './gm-import-candidate.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
interface Ready {
  readonly kind: 'READY';
  readonly address: string;
  readonly deviceId: string;
  readonly pid: number;
}

/** Each side executes the normal application entry point in its own Node process and disk DB. */
export async function createNetworkBrowserProcess(finalCount: number) {
  const config = await loadNetworkApplicationConfig(ROOT);
  const directory = await mkdtemp(join(tmpdir(), 'symbiosis-network-e2e-'));
  const databasePath = join(directory, 'symbiosis-v7.sqlite');
  const sourceIds: string[] = [];
  let child: ChildProcess | undefined, ready: Ready | undefined;
  let port = 0;
  const errors: string[] = [];
  const start = async () => {
    const environment = { ...process.env };
    delete environment['FORCE_COLOR'];
    const next = fork(
      fileURLToPath(new URL('./network-application-process.ts', import.meta.url)),
      [
        JSON.stringify({
          dataDirectory: directory,
          interface: '127.0.0.1',
          port,
          projectRoot: ROOT,
          staticRoot: join(ROOT, 'dist/web'),
        }),
      ],
      { execArgv: ['--import', 'tsx'], env: environment, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] },
    );
    child = next;
    next.stdout?.on('data', () => undefined);
    next.stderr?.on('data', (data: Buffer) => errors.push(data.toString('utf8')));
    next.on('error', (error) => errors.push(error.message));
    ready = await new Promise<Ready>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        next.off('error', failure);
        next.off('exit', exit);
        next.off('message', message);
      };
      const failure = (error: Error) => {
        cleanup();
        reject(error);
      };
      const exit = (code: number | null) =>
        failure(new Error(`Network host startup exited: ${String(code)}; ${errors.join('')}`));
      const message = (value: unknown) => {
        if (value === null || typeof value !== 'object') return;
        const record = value as Record<string, unknown>;
        if (
          record['kind'] !== 'READY' ||
          typeof record['address'] !== 'string' ||
          typeof record['deviceId'] !== 'string' ||
          typeof record['pid'] !== 'number'
        )
          return;
        cleanup();
        resolve(value as Ready);
      };
      const timer = setTimeout(() => failure(new Error('Network host did not start')), 60_000);
      next.once('error', failure);
      next.once('exit', exit);
      next.on('message', message);
    });
    port = Number(new URL(ready.address).port);
  };
  const stop = async () => {
    const previous = child;
    if (previous === undefined) return;
    if (previous.exitCode !== null || previous.signalCode !== null) {
      if (previous.exitCode === 0) return;
      throw new Error(
        `Network host already exited ${String(previous.exitCode)}/${String(previous.signalCode)}`,
      );
    }
    await new Promise<void>((resolve, reject) => {
      let failure: Error | undefined;
      const timer = setTimeout(() => {
        failure = new Error('Network host failed to release listeners on shutdown');
        previous.kill();
      }, 15_000);
      previous.once('exit', (code, signal) => {
        clearTimeout(timer);
        if (failure !== undefined) reject(failure);
        else if (code === 0) resolve();
        else reject(new Error(`Network host shutdown exited ${String(code)}/${String(signal)}`));
      });
      if (!previous.connected) {
        failure = new Error('Network host IPC disconnected before shutdown');
        previous.kill();
        return;
      }
      previous.send('CLOSE', (error) => {
        if (error !== null) {
          failure = error;
          previous.kill();
        }
      });
    });
  };
  try {
    for (let index = 0; index < finalCount; index++) {
      const sourceUuid = randomUUID();
      const setup = await createCreationFinalizationSetup({
        prefix: `network-source-${String(index)}`,
        characterDraftId: sourceUuid,
        databasePath,
        raceChoice: 'FREE',
        diceInputMode: 'AUTO',
      });
      try {
        const summary = commitCreationFinalization(
          setup.setup.database,
          creationPropertySummaryRequest(setup.current, randomUUID()),
          randomUUID(),
          setup.dependencies,
        );
        commitCreationFinalization(
          setup.setup.database,
          creationFinalSaveRequest(summary, randomUUID()),
          randomUUID(),
          setup.dependencies,
        );
        sourceIds.push(sourceUuid);
      } finally {
        setup.setup.database.close();
      }
    }
    await start();
    return {
      sourceIds,
      errors,
      operationTimeoutMs: config.transfer.timeoutMs + config.channel.rpcTimeoutMs,
      inspectOwnerLink() {
        const db = new Database(databasePath, { readonly: true, fileMustExist: true });
        try {
          return {
            playerEvents: db
              .prepare('SELECT count(*) FROM local_import_recipient_event')
              .pluck()
              .get(),
            links: db
              .prepare<
                [],
                {
                  candidate_id: string;
                  reserved_source_uuid: string | null;
                  status: string;
                  owner_claim_receipt_id: string | null;
                  campaign_character_id: string | null;
                  admission_batch_id: string | null;
                }
              >(
                'SELECT candidate_id,reserved_source_uuid,status,owner_claim_receipt_id,campaign_character_id,admission_batch_id FROM gm_import_link ORDER BY rowid',
              )
              .all(),
            events: db
              .prepare('SELECT command_id,revision FROM gm_import_link_event ORDER BY rowid')
              .all(),
            offers: db
              .prepare(
                'SELECT offer_id FROM gm_import_link_event WHERE offer_id IS NOT NULL ORDER BY rowid',
              )
              .pluck()
              .all(),
            controllers: db
              .prepare(
                'SELECT campaign_character_id,owner_device_id,input_lane_id,local_controller_seat_id FROM master_admission_controller ORDER BY rowid',
              )
              .all(),
          };
        } finally {
          db.close();
        }
      },
      inspectGmImport: (includeJournal = false) =>
        inspectGmImportCandidate(databasePath, includeJournal),
      archiveFingerprints() {
        const db = new Database(databasePath, { readonly: true, fileMustExist: true });
        try {
          // Compare the actual bytes of records and receipts without logging private columns.
          const tables = [
            'campaign',
            'campaign_checkpoint',
            'campaign_character_copy',
            'campaign_private_owner',
            'campaign_creation_command',
            'campaign_creation_cursor',
            'campaign_lifecycle_event',
            'campaign_lifecycle_head',
            'campaign_finish',
            'hosted_network_command',
          ];
          return db.transaction(() =>
            Object.fromEntries(
              tables.map((table) => {
                const rows = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
                const digest = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
                return [table, digest] as const;
              }),
            ),
          )();
        } finally {
          db.close();
        }
      },
      damageArchiveCheckpoint(campaignId: string) {
        const db = new Database(databasePath, { fileMustExist: true });
        try {
          // Preserve valid JSON and its meaning. Only byte verification can detect the edit.
          const change = db
            .prepare(
              "UPDATE campaign_checkpoint SET snapshot_json=snapshot_json || ' ' WHERE campaign_id=? AND EXISTS (SELECT 1 FROM campaign_finish WHERE campaign_id=?)",
            )
            .run(campaignId, campaignId);
          if (change.changes !== 1) throw new Error('Missing archived campaign checkpoint');
        } finally {
          db.close();
        }
      },
      get baseURL() {
        return ready!.address;
      },
      get deviceId() {
        return ready!.deviceId;
      },
      get pid() {
        return ready!.pid;
      },
      publicHostIdentity() {
        const db = new Database(databasePath, { readonly: true, fileMustExist: true });
        try {
          const { ownerDeviceId, keyFingerprintSha256 } = loadNetworkInstallation(db);
          return { ownerDeviceId, keyFingerprintSha256 };
        } finally {
          db.close();
        }
      },
      inspect() {
        const db = new Database(databasePath, { readonly: true, fileMustExist: true });
        try {
          const rows = (table: string) =>
            db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as Record<string, unknown>[];
          return {
            campaigns: rows('campaign'),
            checkpoints: rows('campaign_checkpoint'),
            sources: rows('local_character'),
            copies: rows('campaign_character_copy'),
            requests: rows('hosted_device_request'),
            decisions: rows('hosted_device_request_decision'),
            queueViews: rows('gm_request_queue_view'),
            sessions: rows('hosted_technical_session'),
            commands: rows('hosted_network_command'),
            outbox: rows('local_network_outbox'),
            tabs: rows('local_network_tab'),
          };
        } finally {
          db.close();
        }
      },
      inspectCheckpointHistory() {
        const db = new Database(databasePath, { readonly: true, fileMustExist: true });
        try {
          // Compare bytes, signatures and IDs without putting private records in test diagnostics.
          const digest = (table: string) =>
            createHash('sha256')
              .update(JSON.stringify(db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()))
              .digest('hex');
          return db.transaction(() => ({
            versions: db
              .prepare<
                [],
                {
                  campaignId: string;
                  versionIndex: number;
                  versionHash: string;
                  checkpointHash: string;
                  acceptedReceiptFrontierHash: string;
                }
              >(
                `SELECT campaign_id AS campaignId, version_index AS versionIndex,
                        version_hash AS versionHash,
                        json_extract(record_json, '$.checkpointHash') AS checkpointHash,
                        json_extract(record_json, '$.acceptedReceiptFrontierHash') AS acceptedReceiptFrontierHash
                   FROM campaign_checkpoint_version ORDER BY campaign_id, version_index`,
              )
              .all(),
            history: {
              root: digest('campaign_checkpoint'),
              versions: digest('campaign_checkpoint_version'),
              head: digest('campaign_checkpoint_head'),
              lobby: digest('campaign_lobby_event'),
              lifecycle: digest('campaign_lifecycle_event'),
              decisions: digest('campaign_admission_gm_decision'),
            },
            cursor: digest('campaign_creation_cursor'),
            queue: digest('gm_request_queue_view'),
            events: digest('gm_request_queue_event'),
          }))();
        } finally {
          db.close();
        }
      },
      damageHistoricalCheckpoint(campaignId: string, versionIndex: number) {
        const db = new Database(databasePath, { fileMustExist: true });
        try {
          const change = db
            .prepare(
              `UPDATE campaign_checkpoint_version SET record_json = record_json || ' '
                WHERE campaign_id = ? AND version_index = ?
                  AND version_index < (SELECT version_index FROM campaign_checkpoint_head
                                        WHERE campaign_id = ?)`,
            )
            .run(campaignId, versionIndex, campaignId);
          if (change.changes !== 1) throw new Error('Missing historical checkpoint version');
        } finally {
          db.close();
        }
      },
      inspectAdmissionPublication() {
        const db = new Database(databasePath, { readonly: true, fileMustExist: true });
        try {
          return {
            gmDecisions: db
              .prepare(
                'SELECT admission_batch_id, command_id, receipt_id, decision, record_sha256 FROM campaign_admission_gm_decision ORDER BY rowid',
              )
              .all(),
            ownerPublications: db
              .prepare(
                'SELECT request_id, admission_batch_id, network_scope_id, event_index, record_sha256 FROM local_admission_publication ORDER BY rowid',
              )
              .all(),
          };
        } finally {
          db.close();
        }
      },
      inspectAdmissionHistory() {
        const db = new Database(databasePath, { readonly: true, fileMustExist: true });
        try {
          return db
            .transaction(() => {
              const publications = db
                .prepare<
                  [],
                  {
                    requestId: string;
                    ownerDeviceId: string;
                    networkScopeId: string;
                    recordSha256: string;
                  }
                >(
                  `SELECT request_id AS requestId, owner_device_id AS ownerDeviceId,
              network_scope_id AS networkScopeId, record_sha256 AS recordSha256
              FROM local_admission_publication ORDER BY request_id`,
                )
                .all();
              const eventHashes = db.prepare<[string], { eventId: string; sha256: string }>(
                'SELECT event_id AS eventId, record_sha256 AS sha256 FROM local_admission_event WHERE request_id=? ORDER BY event_index',
              );
              const journals = publications.map(({ requestId, ownerDeviceId, networkScopeId }) => {
                // The production reader verifies each document, its previous hash and the published head.
                const verified = readLocalAdmission(
                  db,
                  { ownerDeviceId, networkScopeId },
                  requestId,
                );
                if (!verified?.receiptOrNull)
                  throw Error('Missing confirmed admission for ' + requestId);
                return {
                  requestId,
                  receipt: verified.receiptOrNull,
                  events: eventHashes.all(requestId),
                  lastEvent: verified.events.at(-1),
                  observations: localLobbyState(verified).observations,
                };
              });
              return {
                publications,
                gmDecisions: db
                  .prepare(
                    'SELECT admission_batch_id, command_id, receipt_id, decision, player_command_id, player_record_sha256, record_sha256 FROM campaign_admission_gm_decision ORDER BY admission_batch_id',
                  )
                  .all(),
                playerDecisions: db
                  .prepare(
                    'SELECT admission_batch_id, command_id, receipt_id, decision, record_sha256 FROM campaign_admission_player_decision ORDER BY admission_batch_id',
                  )
                  .all(),
                identities: db
                  .prepare(
                    'SELECT identity_id, admission_batch_id, kind, record_sha256 FROM campaign_admission_identity ORDER BY identity_id',
                  )
                  .all(),
                journals,
              };
            })
            .deferred();
        } finally {
          db.close();
        }
      },
      inspectOwnerBinding() {
        const db = new Database(databasePath, { readonly: true, fileMustExist: true });
        try {
          const device = ready!.deviceId;
          const state = readHostLocalSeatHandoff(db, device);
          const immutable = createHash('sha256');
          for (const table of [
            'local_character',
            'local_character_owner',
            'local_character_checkpoint',
            'local_character_metadata_revision',
          ]) {
            const rows = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
            immutable.update(JSON.stringify([table, rows]));
          }
          const bindings = db
            .prepare<[], { receipt: string }>(
              "SELECT json_extract(record_json,'$.body.receipt.binding') AS receipt FROM local_seat_handoff_event WHERE json_extract(record_json,'$.body.command.operation')='BIND' ORDER BY revision",
            )
            .all()
            .map((row) => hostBindingReceiptValue(JSON.parse(row.receipt)));
          return {
            originalsSha256: immutable.digest('hex'),
            profiles: state.profiles,
            continuations: state.bindingContinuations,
            memberships: sourceIds.map((sourceUuid) => ({
              sourceUuid,
              ownerId: readHostLocalCharacterOwner(db, device, sourceUuid),
            })),
            bindings,
          };
        } finally {
          db.close();
        }
      },
      inspectLocalTabHead(networkScopeId: string) {
        const db = new Database(databasePath, { readonly: true, fileMustExist: true });
        try {
          const { ownerDeviceId } = loadNetworkInstallation(db);
          const head = db
            .prepare<[string, string], { head_event_id: string }>(
              'SELECT head_event_id FROM local_network_application WHERE owner_device_id=? AND network_scope_id=?',
            )
            .get(ownerDeviceId, networkScopeId);
          if (!head) throw Error('No owned network application head');
          const event = readLocalNetworkApplicationEvent(
            db,
            { ownerDeviceId, networkScopeId },
            head.head_event_id,
          );
          if (!event) throw Error('Application head has no verified journal event');
          return event;
        } finally {
          db.close();
        }
      },
      inspectHostLocalRoster(campaignId: string) {
        const db = new Database(databasePath, { readonly: true, fileMustExist: true });
        try {
          return readHostLocalRoster(db, ready!.deviceId, campaignId).map(
            ({ binding, diff, profileOwnerId }) => ({
              ...binding,
              profileOwnerId,
              diff,
              sourceUuid: diff.sourceUuid,
              location: diff.afterSheet.locationAssignmentOrNull?.location,
              sheet: diff.afterSheet,
            }),
          );
        } finally {
          db.close();
        }
      },
      inspectLobbyReceipt(campaignId: string, commandId: string) {
        const db = new Database(databasePath, { readonly: true, fileMustExist: true });
        try {
          return readCampaignLobbyLedger(db, campaignId).find(
            (event) => event.request.commandId === commandId,
          )?.receipt;
        } finally {
          db.close();
        }
      },
      inspectHostSwitch(campaignId: string) {
        const db = new Database(databasePath, { readonly: true, fileMustExist: true });
        try {
          return db.transaction(() => {
            const ref = db
              .prepare<[string], { context_id: string }>(
                'SELECT context_id FROM campaign_creation_cursor WHERE target_id = ?',
              )
              .get(campaignId);
            const cursor = ref && readCampaignCreationCursor(db, ref.context_id);
            const lastBegin = db
              .prepare<[], { revision: number; command_id: string; handoff_id: string }>(
                "SELECT revision, command_id, handoff_id FROM local_seat_handoff_event WHERE kind = 'BEGIN' ORDER BY revision DESC LIMIT 1",
              )
              .get();
            return {
              gmCursor: cursor
                ? { form: cursor.formId, revision: cursor.revisions.projectionRevision }
                : null,
              lastBegin: lastBegin ?? null,
            };
          })();
        } finally {
          db.close();
        }
      },
      inspectOrdinarySeats() {
        const db = new Database(databasePath, { readonly: true, fileMustExist: true });
        try {
          return {
            controllers: db
              .prepare<
                [],
                {
                  campaign_id: string;
                  campaign_character_id: string;
                  local_controller_seat_id: string;
                  owner_device_id: string;
                  input_lane_id: string;
                }
              >(
                'SELECT campaign_id,campaign_character_id,local_controller_seat_id,owner_device_id,input_lane_id FROM campaign_admission_controller ORDER BY rowid',
              )
              .all(),
            events: db
              .prepare<
                [],
                {
                  revision: number;
                  command_id: string;
                  receipt_id: string;
                  kind: string;
                  handoff_id: string;
                  record_json: string;
                  record_sha256: string;
                }
              >(
                'SELECT revision,command_id,receipt_id,kind,handoff_id,record_json,record_sha256 FROM local_seat_handoff_event ORDER BY revision',
              )
              .all(),
          };
        } finally {
          db.close();
        }
      },
      inspectEnemy() {
        const db = new Database(databasePath, { readonly: true, fileMustExist: true });
        try {
          const rows = (table: string) =>
            db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as Record<string, unknown>[];
          return {
            templates: rows('campaign_enemy_template'),
            versions: rows('campaign_enemy_version'),
            history: rows('campaign_enemy_history'),
            pointers: rows('campaign_enemy_current_version'),
          };
        } finally {
          db.close();
        }
      },
      inspectNpc() {
        const db = new Database(databasePath, { readonly: true, fileMustExist: true });
        try {
          const documents = (table: string) =>
            db
              .prepare<[], { record_json: string }>(
                `SELECT record_json FROM ${table} ORDER BY rowid`,
              )
              .all()
              .map((row) => row.record_json);
          return {
            versions: documents('npc_version'),
            operations: documents('npc_operation'),
            checkpoints: documents('npc_library_checkpoint'),
            heads: db.prepare('SELECT * FROM npc_current_head ORDER BY rowid').all(),
          };
        } finally {
          db.close();
        }
      },
      async restart(whileStopped?: () => Promise<void>) {
        await stop();
        if (whileStopped) await whileStopped();
        await start();
      },
      async startNextOwnerLibraryCampaign(previousId: string) {
        await stop();
        const { prepareNextOwnerLibraryCampaign } =
          await import('./owner-library-campaign-reentry.js');
        const next = await prepareNextOwnerLibraryCampaign(databasePath, port, previousId);
        await start();
        return next;
      },
      async assertOpenOwnerRequestBlocksRelease(campaignId: string) {
        const { assertOpenOwnerRequestBlocksRelease } =
          await import('./owner-library-campaign-reentry.js');
        await assertOpenOwnerRequestBlocksRelease(databasePath, campaignId);
      },
      async close() {
        try {
          await stop();
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    await disposeNetworkResources(
      [stop, () => rm(directory, { recursive: true, force: true })],
      error,
    );
    throw error;
  }
}

/** Preserve caught unknown values; wrapping would replace the original failure identity. */
function rethrowScenarioError(error: unknown): never {
  throw error;
}

export async function disposeNetworkResources(
  resources: readonly (() => Promise<unknown>)[],
  originalError?: unknown,
) {
  const failures: unknown[] = [];
  for (const close of resources) {
    try {
      await close();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0)
    throw new AggregateError(
      originalError === undefined ? failures : [originalError, ...failures],
      'Network test resource cleanup failed',
    );
  if (originalError !== undefined) rethrowScenarioError(originalError);
}

export async function createNetworkBrowserScenario(browser: Browser, finalCount: number) {
  const resources: (() => Promise<unknown>)[] = [];
  try {
    const gm = await createNetworkBrowserProcess(0);
    resources.unshift(() => gm.close());
    const player = await createNetworkBrowserProcess(finalCount);
    resources.unshift(() => player.close());
    const masterContext = await browser.newContext();
    resources.unshift(() => masterContext.close());
    const playerContext = await browser.newContext();
    resources.unshift(() => playerContext.close());
    const masterPage = await masterContext.newPage(),
      playerPage = await playerContext.newPage();
    return {
      gm,
      player,
      masterPage,
      playerPage,
      close: (originalError?: unknown) => disposeNetworkResources(resources, originalError),
    };
  } catch (error) {
    await disposeNetworkResources(resources, error);
    throw error;
  }
}

export async function createHostLocalBrowserScenario(browser: Browser, finalCount: number) {
  const resources: (() => Promise<unknown>)[] = [];
  try {
    const host = await createNetworkBrowserProcess(finalCount);
    resources.unshift(() => host.close());
    const openPage = async () => {
      const context = await browser.newContext();
      resources.unshift(() => context.close());
      const page = await context.newPage();
      page.setDefaultTimeout(host.operationTimeoutMs);
      return page;
    };
    const master = await openPage();
    const participant = await openPage();
    return {
      host,
      master,
      participant,
      openPage,
      close: (originalError?: unknown) => disposeNetworkResources(resources, originalError),
    };
  } catch (error) {
    await disposeNetworkResources(resources, error);
    throw error;
  }
}

export function safeNetworkInspection(
  process: Awaited<ReturnType<typeof createNetworkBrowserProcess>>,
) {
  const keys = [
    'campaign_id',
    'local_character_id',
    'campaign_character_id',
    'request_id',
    'technical_session_id',
    'command_id',
    'tab_id',
    'network_scope_id',
    'retirement_command_id',
    'lifecycle_state',
    'closed',
    'acknowledged',
    'operation',
  ];
  const state = process.inspect();
  return Object.fromEntries(
    Object.entries(state).map(([table, rows]) => [
      table,
      rows.map((row) => ({
        ...Object.fromEntries(
          keys
            .filter((key) => typeof row[key] === 'string' || typeof row[key] === 'number')
            .map((key) => [key, row[key]]),
        ),
        sha256: createHash('sha256').update(JSON.stringify(row)).digest('hex'),
      })),
    ]),
  );
}
