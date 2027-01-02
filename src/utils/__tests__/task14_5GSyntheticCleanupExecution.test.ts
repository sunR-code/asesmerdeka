import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPartitionedMockState, executePartitionedMockCommand } from './helpers/upstashPartitionedMock';

class LocalStorageMock {
  private store = new Map<string, string>();
  get length() {
    return this.store.size;
  }
  key(index: number) {
    return Array.from(this.store.keys())[index] ?? null;
  }
  getItem(key: string) {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.store.set(String(key), String(value));
  }
  removeItem(key: string) {
    this.store.delete(key);
  }
  clear() {
    this.store.clear();
  }
}

if (typeof globalThis.localStorage === 'undefined') {
  (globalThis as unknown as { localStorage: LocalStorageMock }).localStorage = new LocalStorageMock();
}
if (typeof (globalThis as unknown as { window?: unknown }).window === 'undefined') {
  (globalThis as unknown as { window: unknown }).window = globalThis;
}
if (typeof (globalThis as unknown as { addEventListener?: unknown }).addEventListener !== 'function') {
  (globalThis as unknown as { addEventListener: () => void }).addEventListener = () => {};
}
if (
  typeof (globalThis as unknown as { removeEventListener?: unknown }).removeEventListener !==
  'function'
) {
  (globalThis as unknown as { removeEventListener: () => void }).removeEventListener = () => {};
}
if (typeof (globalThis as unknown as { dispatchEvent?: unknown }).dispatchEvent !== 'function') {
  (globalThis as unknown as { dispatchEvent: () => boolean }).dispatchEvent = () => true;
}

import * as licenseManager from '../licenseManager';
import { renewAdminLicense } from '../adminService';
import {
  jenjangToDefaultFase,
  saveCustomTPList,
  saveSchoolProfile,
  type SchoolProfile,
} from '../schoolProfileStorage';
import { getSemesterCurriculumPlan } from '../kurikulumCatalog';
import {
  clearCloudSyncAutoRetrySuppression,
  collectWorkspaceSyncEntries,
  detectWorkspaceGenerationMismatch,
  getLocalWorkspaceGeneration,
  getPendingCloudConflict,
  getPreConflictBackup,
  initializeNewClientWorkspaceGeneration,
  pullWorkspaceFromCloud,
  pushWorkspaceToCloud,
  saveTeacherSyncPin,
} from '../cloudSyncManager';

// @ts-expect-error serverless JS module tested directly
import activateLicenseHandler, {
  clearLocalRetentionStores,
  generateStagingLicenseCode,
  localCustomerRenewalRefStore,
  localLicenseRegistryStore,
  localPaymentOrderStore,
  localResellerPaymentRefStore,
  localRevokedLicensesSet,
  localSeatMemoryStore,
  localStagingRevokedLicensesSet,
  localWebhookTransactionStore,
  RETENTION_CLEANUP_DUE_REDIS_KEY,
} from '../../../api/activate-license.js';
// @ts-expect-error serverless JS module tested directly
import adminPortalHandler, { clearAdminPortalRateLimitStore } from '../../../api/admin-portal.js';
// @ts-expect-error serverless JS module tested directly
import cloudSyncHandler, {
  clearCloudSyncRateLimitStore,
  clearLocalDevCloudSyncStore,
} from '../../../api/cloud-sync.js';
// @ts-expect-error serverless JS module tested directly
import {
  applyOwnershipCommitInJs,
  applyPendingChunksInJs,
  buildWorkspaceOwnedKeysRedisKey,
  CleanupIsolationError,
  computeRetentionDeadlineIso,
  computeRetentionDeadlineMs,
  createIsolatedSyntheticCleanupClient,
  RETENTION_WINDOW_MS,
  runWorkspaceRetentionCleanup,
  runWorkspaceRetentionDryRun,
  validateSyntheticCleanupIsolation,
} from '../../../api/_lib/workspaceRetention.js';

const MOCK_REDIS_URL = 'https://staging-cleanup-redis.upstash.test';
const MOCK_REDIS_TOKEN = 'synthetic-upstash-token-145g-isolated';
const TEST_ADMIN_PIN = 'ADM_145G_SYNTH_2026!';
const TEST_CLOUD_PEPPER = 'Task145GCloudSyncPepper_UltraSecure_2026!';
const TEST_STAGING_SECRET = 'Task145G_StagingLicenseSigningSecret_32PlusChars_OK';
const QA_RUN_ID = 'run_145g_01';
const QA_NAMESPACE = `qa:task14_5g:${QA_RUN_ID}:`;
const DAY_MS = 24 * 60 * 60 * 1000;
const YEAR_MS = 365 * DAY_MS;

interface RecordedCmd {
  op: string;
  key: string;
  detail?: string;
}

class NamespacedSyntheticRedisSim {
  readonly qaNamespace: string;
  kv = new Map<string, string>();
  zsets = new Map<string, Map<string, number>>();
  counters = new Map<string, number>();
  partState = createPartitionedMockState();
  commands: RecordedCmd[] = [];
  onBeforeGet: ((logicalKey: string, sim: NamespacedSyntheticRedisSim) => Promise<void> | void) | null =
    null;

  constructor(qaNamespace = QA_NAMESPACE) {
    this.qaNamespace = qaNamespace;
  }

  phys(logicalOrPhysicalKey: string): string {
    return logicalOrPhysicalKey.startsWith(this.qaNamespace)
      ? logicalOrPhysicalKey
      : `${this.qaNamespace}${logicalOrPhysicalKey}`;
  }

  getLogical(logicalKey: string): string | undefined {
    return this.kv.get(this.phys(logicalKey));
  }

  setLogical(logicalKey: string, value: string): void {
    this.kv.set(this.phys(logicalKey), value);
  }

  hasLogical(logicalKey: string): boolean {
    return this.kv.has(this.phys(logicalKey));
  }

  deleteLogical(logicalKey: string): boolean {
    return this.kv.delete(this.phys(logicalKey));
  }

  getZsetMember(zsetLogicalKey: string, member: string): number | undefined {
    return this.zsets.get(this.phys(zsetLogicalKey))?.get(member);
  }

  snapshotLogical(filterFn?: (logicalKey: string) => boolean): string {
    const kvSorted = Array.from(this.kv.entries())
      .map(([k, v]) => [k.startsWith(this.qaNamespace) ? k.slice(this.qaNamespace.length) : k, v] as const)
      .filter(([k]) => !k.startsWith('asesmerdeka:admin:rl:') && (!filterFn || filterFn(k)))
      .sort(([a], [b]) => a.localeCompare(b));

    const zsetsSorted = Array.from(this.zsets.entries())
      .map(
        ([k, map]) =>
          [
            k.startsWith(this.qaNamespace) ? k.slice(this.qaNamespace.length) : k,
            Array.from(map.entries()).sort(([m1], [m2]) => m1.localeCompare(m2)),
          ] as const
      )
      .filter(([k]) => !filterFn || filterFn(k))
      .sort(([a], [b]) => a.localeCompare(b));

    return JSON.stringify({ kvSorted, zsetsSorted });
  }

  private getOrCreateZset(physicalZsetKey: string): Map<string, number> {
    let z = this.zsets.get(physicalZsetKey);
    if (!z) {
      z = new Map<string, number>();
      this.zsets.set(physicalZsetKey, z);
    }
    return z;
  }

  private execZsetOp(
    logicalZsetKey: string,
    op: string,
    member: string,
    scoreRaw: string | number | undefined
  ) {
    if (!logicalZsetKey || !member) return;
    const z = this.getOrCreateZset(this.phys(logicalZsetKey));
    if (op === 'ZADD') {
      const score = Number(scoreRaw);
      if (Number.isFinite(score)) z.set(member, score);
    } else if (op === 'ZREM') {
      z.delete(member);
    }
  }

  async handleRedisFetch(urlStr: string, init?: RequestInit): Promise<Response> {
    if (urlStr.includes('/get/')) {
      const encoded = urlStr.split('/get/')[1]?.split('?')[0] || '';
      const logicalKey = decodeURIComponent(encoded);
      this.commands.push({ op: 'GET', key: logicalKey });
      if (this.onBeforeGet) await this.onBeforeGet(logicalKey, this);
      return new Response(JSON.stringify({ result: this.getLogical(logicalKey) ?? null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr.includes('/set/')) {
      const rest = urlStr.split('/set/')[1]?.split('?')[0] || '';
      const slashIdx = rest.indexOf('/');
      const logicalKey = decodeURIComponent(slashIdx >= 0 ? rest.slice(0, slashIdx) : rest);
      const val =
        slashIdx >= 0
          ? decodeURIComponent(rest.slice(slashIdx + 1))
          : init?.body
          ? String(init.body)
          : '';
      this.commands.push({ op: 'SET', key: logicalKey });
      this.setLogical(logicalKey, val);
      return new Response(JSON.stringify({ result: 'OK' }), { status: 200 });
    }

    if (urlStr.includes('/del/')) {
      const logicalKey = decodeURIComponent(urlStr.split('/del/')[1]?.split('?')[0] || '');
      this.commands.push({ op: 'DEL', key: logicalKey });
      const existed = this.deleteLogical(logicalKey);
      return new Response(JSON.stringify({ result: existed ? 1 : 0 }), { status: 200 });
    }

    if (init?.method === 'POST' && init.body) {
      const cmd = JSON.parse(String(init.body)) as unknown[];
      const opName = String(cmd[0] || '').toUpperCase();

      if (opName === 'GET') {
        const logicalKey = String(cmd[1] || '');
        this.commands.push({ op: 'GET', key: logicalKey });
        if (this.onBeforeGet) await this.onBeforeGet(logicalKey, this);
        return new Response(JSON.stringify({ result: this.getLogical(logicalKey) ?? null }), {
          status: 200,
        });
      }

      if (opName === 'SET') {
        const logicalKey = String(cmd[1] || '');
        const val = String(cmd[2] || '');
        this.commands.push({ op: 'SET', key: logicalKey });
        this.setLogical(logicalKey, val);
        return new Response(JSON.stringify({ result: 'OK' }), { status: 200 });
      }

      if (opName === 'DEL' || opName === 'UNLINK') {
        const logicalKey = String(cmd[1] || '');
        this.commands.push({ op: opName, key: logicalKey });
        let count = 0;
        for (let i = 1; i < cmd.length; i += 1) {
          if (this.deleteLogical(String(cmd[i] || ''))) count += 1;
        }
        return new Response(JSON.stringify({ result: count }), { status: 200 });
      }

      if (opName === 'ZRANGEBYSCORE') {
        const logicalKey = String(cmd[1] || '');
        const maxExpr = String(cmd[3] || '+inf');
        const limitIdx = cmd.findIndex((x) => String(x).toUpperCase() === 'LIMIT');
        const limitCount =
          limitIdx >= 0 ? Math.max(1, Math.floor(Number(cmd[limitIdx + 2]) || 25)) : 100;
        this.commands.push({ op: 'ZRANGEBYSCORE', key: logicalKey, detail: maxExpr });
        const upper = maxExpr === '+inf' ? Infinity : Number(maxExpr);
        const z = this.zsets.get(this.phys(logicalKey)) || new Map<string, number>();
        const rows: { member: string; score: number }[] = [];
        for (const [member, score] of z.entries()) {
          if (score <= upper) rows.push({ member, score });
        }
        rows.sort((a, b) => a.score - b.score || a.member.localeCompare(b.member));
        const sliced = rows.slice(0, limitCount);
        const flat: string[] = [];
        for (const r of sliced) flat.push(r.member, String(r.score));
        return new Response(JSON.stringify({ result: flat }), { status: 200 });
      }

      if (['HGET', 'HSET', 'HMGET', 'HGETALL', 'SADD', 'SREM', 'SMEMBERS', 'ZREVRANGE', 'ZCARD'].includes(opName)) {
        const pRes = executePartitionedMockCommand(this.partState, cmd);
        return new Response(JSON.stringify({ result: pRes.result }), { status: 200 });
      }

      if (opName === 'EVAL') {
        const script = String(cmd[1] || '');
        if (script.includes('ASESMERDEKA_UPSERT_PARTITIONED_REGISTRY_V2')) {
          const pRes = executePartitionedMockCommand(this.partState, cmd);
          return new Response(JSON.stringify({ result: pRes.result }), { status: 200 });
        }
        const numKeys = Number(cmd[2] || 0);
        const logicalKeys = cmd.slice(3, 3 + numKeys).map((k) => String(k || ''));
        const args = cmd.slice(3 + numKeys).map((a) => String(a ?? ''));
        const primaryKey = logicalKeys[0] || '';
        this.commands.push({ op: 'EVAL', key: primaryKey });

        if (script.includes('ASESMERDEKA_ACQUIRE_MULTI_LOCK_V1')) {
          const lockCount = Number(args[0]) || 1;
          const owner = args[1] || '';
          const fenceKey = logicalKeys[lockCount] || '';
          for (let i = 0; i < lockCount; i += 1) {
            if (this.hasLogical(logicalKeys[i])) {
              return new Response(JSON.stringify({ result: ['BUSY', logicalKeys[i]] }), {
                status: 200,
              });
            }
          }
          for (let i = 0; i < lockCount; i += 1) {
            this.setLogical(logicalKeys[i], owner);
          }
          const nextFence = (this.counters.get(this.phys(fenceKey)) || 0) + 1;
          this.counters.set(this.phys(fenceKey), nextFence);
          this.setLogical(fenceKey, String(nextFence));
          return new Response(JSON.stringify({ result: ['ACQUIRED', String(nextFence)] }), {
            status: 200,
          });
        }

        if (script.includes('ASESMERDEKA_RELEASE_MULTI_LOCK_V1')) {
          const owner = args[0] || '';
          let released = 0;
          for (const k of logicalKeys) {
            if (this.getLogical(k) === owner) {
              this.deleteLogical(k);
              released += 1;
            }
          }
          return new Response(JSON.stringify({ result: released }), { status: 200 });
        }

        if (script.includes('ASESMERDEKA_SYNC_RETENTION_ZSET_V1')) {
          const op = args[0] || '';
          const member = args[1] || '';
          const score = args[2];
          if (op === 'ZADD' && member && score !== '') {
            this.execZsetOp(primaryKey, 'ZADD', member, score);
            return new Response(JSON.stringify({ result: ['ZADDED', member] }), { status: 200 });
          }
          if (op === 'ZREM' && member) {
            this.execZsetOp(primaryKey, 'ZREM', member, undefined);
            return new Response(JSON.stringify({ result: ['ZREMOVED', member] }), { status: 200 });
          }
          return new Response(JSON.stringify({ result: ['NOOP', ''] }), { status: 200 });
        }

        if (script.includes('ASESMERDEKA_ATOMIC_SEAT_CAS_V1')) {
          const nextJson = args[3] || '{}';
          const expectedRev = Number(args[2]) || 0;
          const curRaw = this.getLogical(primaryKey);
          if (curRaw) {
            const cur = JSON.parse(curRaw) as { seatRevision?: number };
            if ((Number(cur.seatRevision) || 0) !== expectedRev) {
              return new Response(
                JSON.stringify({ result: ['CONFLICT', String(Number(cur.seatRevision) || 0)] }),
                { status: 200 }
              );
            }
          } else if (expectedRev > 0) {
            return new Response(JSON.stringify({ result: ['CONFLICT', '0'] }), { status: 200 });
          }
          this.setLogical(primaryKey, nextJson);
          if (logicalKeys[2]) {
            this.execZsetOp(logicalKeys[2], args[5] || '', args[6] || '', args[7]);
          }
          return new Response(JSON.stringify({ result: ['OK', ''] }), { status: 200 });
        }

        if (script.includes('ASESMERDEKA_FENCED_RECORD_WRITE_V1')) {
          const nextJson = args[2] || '{}';
          this.setLogical(primaryKey, nextJson);
          if (logicalKeys[2]) {
            this.execZsetOp(logicalKeys[2], args[3] || '', args[4] || '', args[5]);
          }
          return new Response(JSON.stringify({ result: ['OK', ''] }), { status: 200 });
        }

        if (script.includes('ASESMERDEKA_UPSERT_ADMIN_REGISTRY_V1')) {
          const patch = JSON.parse(args[0] || '{}') as Record<string, unknown>;
          const curRaw = this.getLogical(primaryKey);
          const list = curRaw ? (JSON.parse(curRaw) as Record<string, unknown>[]) : [];
          const idx = list.findIndex((item) => item && item.code === patch.code);
          if (idx >= 0) {
            if (patch.replaceEntry && typeof patch.replaceEntry === 'object') {
              list[idx] = patch.replaceEntry as Record<string, unknown>;
            } else {
              list[idx] = {
                ...list[idx],
                updatedAt: patch.updatedAt,
                usedSeats: patch.usedSeats,
                status: patch.status,
                lifecycleState: patch.lifecycleState,
                ...(patch.hasExpiresAt ? { expiresAt: patch.expiresAt } : {}),
                ...(patch.activatedAt && !list[idx].activatedAt
                  ? { activatedAt: patch.activatedAt }
                  : {}),
                ...(patch.teacherSeats ? { teacherSeats: patch.teacherSeats } : {}),
              };
            }
          } else if (patch.replaceEntry && typeof patch.replaceEntry === 'object') {
            list.unshift(patch.replaceEntry as Record<string, unknown>);
          } else if (patch.newEntry) {
            list.unshift(patch.newEntry as Record<string, unknown>);
          }
          this.setLogical(primaryKey, JSON.stringify(list));
          return new Response(JSON.stringify({ result: ['OK'] }), { status: 200 });
        }

        if (script.includes('ASESMERDEKA_REGISTER_PENDING_CHUNKS_V1')) {
          const payload = JSON.parse(args[0] || '{}');
          const nextOwned = applyPendingChunksInJs(this.getLogical(primaryKey) || null, payload);
          this.setLogical(primaryKey, JSON.stringify(nextOwned));
          return new Response(JSON.stringify({ result: ['OK'] }), { status: 200 });
        }

        if (script.includes('ASESMERDEKA_RATE_LIMIT_V1')) {
          return new Response(JSON.stringify({ result: [0, -1] }), { status: 200 });
        }

        // LUA_ATOMIC_CAS_SCRIPT (KEYS[1]=workspace, KEYS[2]=owned_keys)
        const expectedRev = Number(args[0]);
        const nextJson = args[1] || '{}';
        const reqId = args[2] || '';
        const reqHash = args[3] || '';
        const reqDevice = args[4] || '';
        const commitRaw = args[5] || '';

        const currentRaw = this.getLogical(primaryKey) || null;
        let currentParsed: Record<string, unknown> | null = null;
        if (currentRaw) {
          currentParsed = JSON.parse(currentRaw) as Record<string, unknown>;
          const curRev = Number(currentParsed.revision) || 1;
          if (reqId && currentParsed.lastRequestId === reqId) {
            return new Response(
              JSON.stringify({ result: ['IDEMPOTENT', String(curRev), currentRaw] }),
              { status: 200 }
            );
          }
          if (
            reqHash &&
            currentParsed.lastContentHash === reqHash &&
            currentParsed.deviceId === reqDevice &&
            (expectedRev < 0 || curRev === expectedRev + 1)
          ) {
            return new Response(
              JSON.stringify({ result: ['IDEMPOTENT', String(curRev), currentRaw] }),
              { status: 200 }
            );
          }
          if (expectedRev < 0 ? curRev > 0 : curRev !== expectedRev) {
            return new Response(
              JSON.stringify({ result: ['CONFLICT', String(curRev), currentRaw] }),
              { status: 200 }
            );
          }
        } else if (!Number.isNaN(expectedRev) && expectedRev > 0) {
          return new Response(JSON.stringify({ result: ['CONFLICT', '0', ''] }), { status: 200 });
        }

        this.setLogical(primaryKey, nextJson);
        if (logicalKeys[1] && commitRaw) {
          const commitMeta = JSON.parse(commitRaw);
          const nextOwned = applyOwnershipCommitInJs(
            this.getLogical(logicalKeys[1]) || null,
            commitMeta,
            currentParsed
          );
          this.setLogical(logicalKeys[1], JSON.stringify(nextOwned));
        }
        return new Response(JSON.stringify({ result: ['OK', nextJson] }), { status: 200 });
      }
    }

    return new Response(JSON.stringify({ error: `Unexpected Redis request ${urlStr}` }), {
      status: 400,
    });
  }
}

async function invokeHandler(
  handlerFn: (req: Record<string, unknown>, res: Record<string, unknown>) => Promise<unknown>,
  options: {
    method?: string;
    body?: Record<string, unknown>;
    headers?: Record<string, string>;
    remoteAddress?: string;
  } = {}
) {
  let statusCode = 200;
  let body: Record<string, unknown> = {};
  const headers: Record<string, string> = {};
  const req = {
    method: options.method || 'POST',
    url: '/',
    body: options.body || {},
    headers: { 'x-forwarded-for': '127.0.0.145', ...(options.headers || {}) },
    query: {},
    socket: { remoteAddress: options.remoteAddress || '127.0.0.145' },
  };
  const res = {
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v;
      return this;
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: Record<string, unknown>) {
      body = payload;
      return this;
    },
    end() {
      return this;
    },
  };
  await handlerFn(req, res);
  return { statusCode, body, headers };
}

function installSimulatorFetch(sim: NamespacedSyntheticRedisSim): () => void {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr.startsWith(MOCK_REDIS_URL)) {
      return sim.handleRedisFetch(urlStr, init);
    }
    if (urlStr.endsWith('/api/activate-license')) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const res = await invokeHandler(activateLicenseHandler, { body });
      return new Response(JSON.stringify(res.body), {
        status: res.statusCode,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (urlStr.endsWith('/api/admin-portal')) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const res = await invokeHandler(adminPortalHandler, { body });
      return new Response(JSON.stringify(res.body), {
        status: res.statusCode,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (urlStr.endsWith('/api/cloud-sync')) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const res = await invokeHandler(cloudSyncHandler, { body });
      return new Response(JSON.stringify(res.body), {
        status: res.statusCode,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`Blocked real network call in Task 14.5G test: ${urlStr}`);
  }) as typeof fetch;

  return () => {
    globalThis.fetch = prevFetch;
  };
}

function seedSyntheticWorkspace(
  sim: NamespacedSyntheticRedisSim,
  params: {
    code: string;
    expiresAt: string | null;
    activatedAt?: string | null;
    workspaceGeneration?: number;
    workspaceCleanupState?: 'active_or_retained' | 'cleaned' | 'cleanup_in_progress';
    lastCleanedGeneration?: number;
    entries?: Record<string, unknown>;
    extraSeatFields?: Record<string, unknown>;
    indexInZset?: boolean;
  }
) {
  const gen = params.workspaceGeneration ?? 1;
  const genSeg = gen >= 2 ? `:gen_${gen}` : '';
  const baseKey = `asesmerdeka:sync:v1:${params.code}${genSeg}:MAIN`;
  const customerId = `CUST-${params.code.slice(-8)}`;
  const seat = {
    licenseCode: params.code,
    customerId,
    planType: 'regular_annual',
    entitlementType: 'regular_annual',
    maxSeats: 2,
    devices: ['DEV-SYNTH-1'],
    usedSeats: 1,
    lifecycleState: 'active',
    workspaceGeneration: gen,
    workspaceCleanupState: params.workspaceCleanupState || 'active_or_retained',
    ...(params.lastCleanedGeneration ? { lastCleanedGeneration: params.lastCleanedGeneration } : {}),
    activatedAt: params.activatedAt ?? '2025-11-24T00:00:00.000Z',
    expiresAt: params.expiresAt,
    ...(params.expiresAt ? { retentionDeadline: computeRetentionDeadlineIso(params.expiresAt) } : {}),
    fenceToken: 1,
    seatRevision: 1,
    ...(params.extraSeatFields || {}),
  };
  sim.setLogical(`asesmerdeka:seats:v1:${params.code}`, JSON.stringify(seat));

  const workspacePayload = {
    licenseCode: params.code,
    workspaceGeneration: gen,
    revision: 1,
    updatedAt: '2026-11-24T00:00:00.000Z',
    entries: params.entries || { asesmerdeka_note: `Data akademik ${params.code}` },
  };
  sim.setLogical(baseKey, JSON.stringify(workspacePayload));
  const ownedKey = buildWorkspaceOwnedKeysRedisKey(params.code, gen);
  sim.setLogical(
    ownedKey,
    JSON.stringify(
      applyOwnershipCommitInJs(null, {
        cleanLicenseCode: params.code,
        customerId,
        workspaceGeneration: gen,
        baseKey,
        storageFormat: 'inline',
        revision: 1,
        updatedAt: workspacePayload.updatedAt,
        activeChunks: [],
      })
    )
  );

  if (params.indexInZset !== false && params.expiresAt) {
    const deadlineMs = computeRetentionDeadlineMs(params.expiresAt);
    if (deadlineMs !== null) {
      const physZ = sim.phys(RETENTION_CLEANUP_DUE_REDIS_KEY);
      let z = sim.zsets.get(physZ);
      if (!z) {
        z = new Map<string, number>();
        sim.zsets.set(physZ, z);
      }
      z.set(params.code, deadlineMs);
    }
  }
  return { baseKey, ownedKey, seat, customerId };
}

describe('Task 14.5G — Synthetic Cleanup Execution, Timestamp Policy & Data Integrity Validation', () => {
  const savedEnv = { ...process.env };
  let sim: NamespacedSyntheticRedisSim;
  let restoreFetch: () => void;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-24T00:00:00.000Z'));

    localStorage.clear();
    localSeatMemoryStore.clear();
    localLicenseRegistryStore.length = 0;
    localRevokedLicensesSet.clear();
    localStagingRevokedLicensesSet.clear();
    localPaymentOrderStore.clear();
    localWebhookTransactionStore.clear();
    localResellerPaymentRefStore.clear();
    localCustomerRenewalRefStore.clear();
    clearLocalDevCloudSyncStore();
    clearLocalRetentionStores();
    clearCloudSyncRateLimitStore();
    clearAdminPortalRateLimitStore();
    clearCloudSyncAutoRetrySuppression();

    process.env = { ...savedEnv };
    process.env.UPSTASH_REDIS_REST_URL = MOCK_REDIS_URL;
    process.env.UPSTASH_REDIS_REST_TOKEN = MOCK_REDIS_TOKEN;
    process.env.ADMIN_PIN = TEST_ADMIN_PIN;
    process.env.CLOUD_SYNC_PIN_PEPPER = TEST_CLOUD_PEPPER;
    process.env.ASESMERDEKA_STAGING_LICENSE_SIGNING_SECRET = TEST_STAGING_SECRET;
    process.env.VERCEL_ENV = 'preview';
    process.env.VERCEL_GIT_COMMIT_REF = 'staging';
    delete process.env.NODE_ENV;

    sim = new NamespacedSyntheticRedisSim(QA_NAMESPACE);
    restoreFetch = installSimulatorFetch(sim);
  });

  afterEach(() => {
    restoreFetch();
    vi.useRealTimers();
    process.env = { ...savedEnv };
  });

  // =========================================================================
  // 1. SERVER TIMESTAMP FIRST ACTIVATION & RENEWAL POLICY (SECTIONS 4 & 5)
  // =========================================================================
  it('Policy 4–5: Computes 365d from server UTC first activation & server renewal timestamp (before, on, and after expiry), enforces idempotency & 409 conflicts, and keeps RS26 one-time', async () => {
    // 1. Provision RS26 reseller (one-time Rp999.000, no 365d expiry, no renewal)
    const rsRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'activate_reseller',
        label: 'Reseller Policy 145G',
        paymentRef: 'PAY-RS-145G-01',
        verifiedAmount: 999000,
      },
    });
    expect(rsRes.statusCode).toBe(200);
    const resellerCode = String(rsRes.body.reseller.code);
    const resellerId = String(rsRes.body.reseller.resellerId);
    expect(rsRes.body.reseller.expiresAt).toBeNull();
    expect(rsRes.body.reseller.renewalRequired).toBe(false);

    // Rejects renewal on reseller entitlement
    const rsRenewReject = await invokeHandler(adminPortalHandler, {
      body: { adminPin: TEST_ADMIN_PIN, action: 'renew_license', licenseCode: resellerCode },
    });
    expect(rsRenewReject.statusCode).toBe(400);
    expect(rsRenewReject.body.reason).toBe('RESELLER_NO_RENEWAL_REQUIRED');

    // 2. Mint regular RG26 and reseller customer RC26 without client expiry
    const regMint = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'create_license',
        planType: 'regular_annual',
        label: 'Guru Biasa Timestamp',
        count: 1,
      },
    });
    const rgCode = String(regMint.body.created[0].code);

    const rcProv = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'provision_reseller_customer',
        resellerId,
        label: 'Customer Reseller Timestamp',
        count: 1,
      },
    });
    const rcCode = String(rcProv.body.created[0].code);

    // Advance 20 days before first activation & pass spoofed client dates
    const act1Ms = Date.now() + 20 * DAY_MS;
    vi.setSystemTime(act1Ms);

    const verifyRg1 = await invokeHandler(activateLicenseHandler, {
      body: {
        action: 'verify',
        licenseCode: rgCode,
        deviceId: 'DEV-RG-1',
        activatedAt: '2099-01-01T00:00:00.000Z',
        expiresAt: '2099-12-31T23:59:59.000Z',
      },
    });
    expect(verifyRg1.statusCode).toBe(200);
    expect(verifyRg1.body.activatedAt).toBe(new Date(act1Ms).toISOString());
    expect(verifyRg1.body.expiresAt).toBe(new Date(act1Ms + YEAR_MS).toISOString());

    const verifyRc1 = await invokeHandler(activateLicenseHandler, {
      body: {
        action: 'verify',
        licenseCode: rcCode,
        deviceId: 'DEV-RC-1',
        activatedAt: '2099-01-01T00:00:00.000Z',
        expiresAt: '2099-12-31T23:59:59.000Z',
      },
    });
    expect(verifyRc1.statusCode).toBe(200);
    expect(verifyRc1.body.activatedAt).toBe(new Date(act1Ms).toISOString());
    expect(verifyRc1.body.expiresAt).toBe(new Date(act1Ms + YEAR_MS).toISOString());

    // Claiming 2nd device 15 days later MUST NOT shift activatedAt or expiresAt
    vi.setSystemTime(act1Ms + 15 * DAY_MS);
    const verifyRg2 = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: rgCode, deviceId: 'DEV-RG-2' },
    });
    expect(verifyRg2.body.activatedAt).toBe(new Date(act1Ms).toISOString());
    expect(verifyRg2.body.expiresAt).toBe(new Date(act1Ms + YEAR_MS).toISOString());

    // 3. Renewal BEFORE expiry (100 days before expiry) -> MUST be renewalTs + 365d (NO stacking onto previousExpiresAt!)
    const beforeRenewMs = act1Ms + 265 * DAY_MS;
    vi.setSystemTime(beforeRenewMs);

    const rcEarlyRenew = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: rcCode,
        resellerId,
        renewalRef: 'REN-RC-EARLY-01',
        reason: 'Renewal sebelum kedaluwarsa',
        expiresAt: '2099-01-01T00:00:00.000Z',
      },
    });
    expect(rcEarlyRenew.statusCode).toBe(200);
    expect(rcEarlyRenew.body.renewalMode).toBe('before_expiry');
    expect(rcEarlyRenew.body.expiresAt).toBe(new Date(beforeRenewMs + YEAR_MS).toISOString());
    expect(rcEarlyRenew.body.expiresAt).not.toBe(new Date(act1Ms + 2 * YEAR_MS).toISOString());

    // Direct RG26 renewal via renewAdminLicense client service & server renew_license ignores spoofed date
    const rgEarlyViaService = await renewAdminLicense(TEST_ADMIN_PIN, rgCode, '2099-01-01T00:00:00.000Z');
    expect(rgEarlyViaService.ok).toBe(true);
    expect(rgEarlyViaService.expiresAt).toBe(new Date(beforeRenewMs + YEAR_MS).toISOString());

    // 4. Renewal EXACTLY ON expiresAt (now === expiresAt) -> renewalTs + 365d
    const exactExpiryMs = beforeRenewMs + YEAR_MS;
    vi.setSystemTime(exactExpiryMs);
    const rcExactRenew = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: rcCode,
        resellerId,
        renewalRef: 'REN-RC-EXACT-02',
        reason: 'Renewal tepat pada tanggal kedaluwarsa',
      },
    });
    expect(rcExactRenew.statusCode).toBe(200);
    expect(rcExactRenew.body.renewalMode).toBe('after_expiry');
    expect(rcExactRenew.body.expiresAt).toBe(new Date(exactExpiryMs + YEAR_MS).toISOString());

    // 5. Renewal AFTER expiry inside 90d retention (40 days post-expiry) -> renewalTs + 365d
    const inRetentionRenewMs = exactExpiryMs + YEAR_MS + 40 * DAY_MS;
    vi.setSystemTime(inRetentionRenewMs);
    const rcInRetention = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: rcCode,
        resellerId,
        renewalRef: 'REN-RC-RET-03',
        reason: 'Renewal dalam masa retensi 90 hari',
      },
    });
    expect(rcInRetention.statusCode).toBe(200);
    expect(rcInRetention.body.expiresAt).toBe(new Date(inRetentionRenewMs + YEAR_MS).toISOString());
    expect(rcInRetention.body.workspaceGeneration).toBe(1);

    // Direct RG26 renewal with renewalRef idempotency & 409 conflict
    const rgInRetention = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_license',
        licenseCode: rgCode,
        renewalRef: 'REN-RG-IDEMP-01',
        reason: 'Direct renewal reguler',
        expiresAt: '2099-05-05T00:00:00.000Z',
      },
    });
    expect(rgInRetention.statusCode).toBe(200);
    expect(rgInRetention.body.idempotentReplay).toBe(false);
    expect(rgInRetention.body.expiresAt).toBe(new Date(inRetentionRenewMs + YEAR_MS).toISOString());

    // Advance clock 5 days and replay exact same renewalRef -> MUST NOT extend or change renewedAt
    vi.setSystemTime(inRetentionRenewMs + 5 * DAY_MS);
    const rgReplay = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_license',
        licenseCode: rgCode,
        renewalRef: 'ren-rg-idemp-01',
        reason: 'Direct renewal reguler',
      },
    });
    expect(rgReplay.statusCode).toBe(200);
    expect(rgReplay.body.idempotentReplay).toBe(true);
    expect(rgReplay.body.expiresAt).toBe(new Date(inRetentionRenewMs + YEAR_MS).toISOString());
    expect(rgReplay.body.renewedAt).toBe(new Date(inRetentionRenewMs).toISOString());

    const rgConflict = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_license',
        licenseCode: rgCode,
        renewalRef: 'REN-RG-IDEMP-01',
        reason: 'Payload berbeda sengaja',
      },
    });
    expect(rgConflict.statusCode).toBe(409);
    expect(rgConflict.body.reason).toBe('RENEWAL_REF_CONFLICT');
  });

  // =========================================================================
  // 2. ISOLATION GUARDS, PRODUCTION BLOCK, & SECURITY BOUNDARY (SEC 3 & 12)
  // =========================================================================
  it('Guards 3 & 12: Blocks Production runtime, live Redis env, uninjected client, invalid namespace, out-of-namespace deletes, public cleanup API, and sanitizes reports', async () => {
    const client = createIsolatedSyntheticCleanupClient({
      store: { kv: sim.kv, zsets: sim.zsets },
      qaNamespace: QA_NAMESPACE,
      runId: QA_RUN_ID,
      environment: 'isolated_test',
    });

    // 1. Production runtime blocked
    process.env.VERCEL_ENV = 'production';
    delete process.env.VERCEL_GIT_COMMIT_REF;
    await expect(
      runWorkspaceRetentionCleanup({ environment: 'isolated_test', qaNamespace: QA_NAMESPACE, client })
    ).rejects.toMatchObject({ code: 'PRODUCTION_CLEANUP_BLOCKED', blocked: true });

    // Restore preview staging env, test live non-.test Redis URL guard
    process.env.VERCEL_ENV = 'preview';
    process.env.VERCEL_GIT_COMMIT_REF = 'staging';
    process.env.UPSTASH_REDIS_REST_URL = 'https://prod-customer-cluster.upstash.io';
    expect(() =>
      validateSyntheticCleanupIsolation({ environment: 'isolated_test', qaNamespace: QA_NAMESPACE, client })
    ).toThrow(CleanupIsolationError);
    await expect(
      runWorkspaceRetentionCleanup({ environment: 'isolated_test', qaNamespace: QA_NAMESPACE, client })
    ).rejects.toMatchObject({ code: 'LIVE_REDIS_CREDENTIALS_DETECTED' });
    process.env.UPSTASH_REDIS_REST_URL = MOCK_REDIS_URL;

    // 2. Wrong environment, uninjected client, invalid namespace, client mismatch
    await expect(
      runWorkspaceRetentionCleanup({ environment: 'staging' as 'isolated_test', qaNamespace: QA_NAMESPACE, client })
    ).rejects.toMatchObject({ code: 'UNVERIFIED_TEST_ENVIRONMENT' });
    await expect(
      runWorkspaceRetentionCleanup({ environment: 'isolated_test', qaNamespace: QA_NAMESPACE })
    ).rejects.toMatchObject({ code: 'ISOLATION_CLIENT_NOT_INJECTED' });
    await expect(
      runWorkspaceRetentionCleanup({ environment: 'isolated_test', qaNamespace: 'asesmerdeka:prod:', client })
    ).rejects.toMatchObject({ code: 'INVALID_QA_NAMESPACE' });
    await expect(
      runWorkspaceRetentionCleanup({
        environment: 'isolated_test',
        qaNamespace: 'qa:task14_5g:other_run:',
        client,
      })
    ).rejects.toMatchObject({ code: 'NAMESPACE_CLIENT_MISMATCH' });

    // 3. Store isolation check rejects any non-QA key planted in store
    sim.kv.set('asesmerdeka:sync:v1:ASM-PROD-1:MAIN', 'real');
    await expect(
      runWorkspaceRetentionCleanup({ environment: 'isolated_test', qaNamespace: QA_NAMESPACE, client })
    ).rejects.toMatchObject({ code: 'STORE_ISOLATION_VIOLATION' });
    sim.kv.delete('asesmerdeka:sync:v1:ASM-PROD-1:MAIN');

    // 4. Direct unlink boundary rejects cross-namespace or protected key attempts
    const badCode = generateStagingLicenseCode('RG26', 'BOUNDGUARD1');
    await expect(
      client.unlinkOwnedWorkspaceKey(`qa:task14_5g:other:asesmerdeka:sync:v1:${badCode}:MAIN`, {
        cleanCode: badCode,
        generation: 1,
        stage: 'base_key_delete',
        allowedLogicalKeySet: new Set([`asesmerdeka:sync:v1:${badCode}:MAIN`]),
      })
    ).rejects.toMatchObject({ code: 'NAMESPACE_BOUNDARY_VIOLATION' });

    await expect(
      client.unlinkOwnedWorkspaceKey(`asesmerdeka:seats:v1:${badCode}`, {
        cleanCode: badCode,
        generation: 1,
        stage: 'base_key_delete',
        allowedLogicalKeySet: new Set([`asesmerdeka:seats:v1:${badCode}`]),
      })
    ).rejects.toMatchObject({ code: 'PROTECTED_DATA_DELETE_BLOCKED' });

    // 5. Public/admin API MUST NOT expose a cleanup endpoint/action and vercel.json must have zero crons
    const adminAttempt = await invokeHandler(adminPortalHandler, {
      body: { adminPin: TEST_ADMIN_PIN, action: 'run_workspace_retention_cleanup' },
    });
    expect(adminAttempt.statusCode).toBe(400);
    const vercelCfg = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8')
    ) as { crons?: unknown[] };
    expect(vercelCfg.crons).toBeUndefined();

    // 6. Report sanitization strips full codes, PII, Redis keys
    seedSyntheticWorkspace(sim, {
      code: badCode,
      expiresAt: '2026-01-01T00:00:00.000Z',
      extraSeatFields: { customerName: 'PII Guru Rahasia 145G' },
    });
    const report = await runWorkspaceRetentionCleanup({
      environment: 'isolated_test',
      qaNamespace: QA_NAMESPACE,
      runId: QA_RUN_ID,
      client,
      nowMs: Date.parse('2026-06-01T00:00:00.000Z'),
      candidateCodes: [badCode],
    });
    expect(report.cleanedCount).toBe(1);
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(badCode);
    expect(serialized).not.toContain('PII Guru Rahasia 145G');
    expect(serialized).not.toContain('asesmerdeka:sync:');
    expect(serialized).not.toContain('asesmerdeka:seats:');
    expect(report.candidates[0]?.maskedCode).toContain('****');
  });

  // =========================================================================
  // 3. SYNTHETIC CLEANUP SCENARIOS A–T & PROTECTED KEY-BY-KEY AUDIT (SEC 7–8)
  // =========================================================================
  it('Scenarios A–M & Batch Fault Isolation: Validates exact 90d cleanup, protected reseller/school/shared/renewed data, key-by-key integrity, and batch error isolation', async () => {
    const evalNowIso = '2027-06-01T00:00:00.000Z';
    const evalNowMs = Date.parse(evalNowIso);
    vi.setSystemTime(evalNowMs);

    const codeA = generateStagingLicenseCode('RG26', '145G_SCEN_A'); // Active
    const codeB = generateStagingLicenseCode('RG26', '145G_SCEN_B'); // Expired 89d
    const codeC = generateStagingLicenseCode('RG26', '145G_SCEN_C'); // Exact retentionDeadline
    const codeD = generateStagingLicenseCode('RG26', '145G_SCEN_D'); // Expired >90d
    const codeE = generateStagingLicenseCode('RG26', '145G_SCEN_E'); // Renewed before expiry
    const codeF = generateStagingLicenseCode('RG26', '145G_SCEN_F'); // Renewed in retention
    const codeG = generateStagingLicenseCode('RG26', '145G_SCEN_G'); // Already cleaned Gen 1 (plus Gen 2 live)
    const codeH = generateStagingLicenseCode('RS26', '145G_SCEN_H'); // Reseller master
    const codeI = generateStagingLicenseCode('RC26', '145G_SCEN_I'); // Reseller customer expired >90d
    const codeJTarget = generateStagingLicenseCode('SK26', '145G_SCH_TGT'); // Expired school
    const codeJActive = generateStagingLicenseCode('SK26', '145G_SCH_ACT'); // Active school
    const codeJLegacy = generateStagingLicenseCode('SK26', '145G_SCH_LEG'); // Unmapped legacy school
    const codeL = generateStagingLicenseCode('RG26', '145G_SCEN_L'); // Incomplete metadata (no expiresAt)
    const codeM = generateStagingLicenseCode('RG26', '145G_SCEN_M'); // Corrupt manifest
    const sharedKey = 'asesmerdeka:shared:lkpd:v1:matematika_sd';

    const wA = seedSyntheticWorkspace(sim, { code: codeA, expiresAt: new Date(evalNowMs + 20 * DAY_MS).toISOString() });
    const wB = seedSyntheticWorkspace(sim, { code: codeB, expiresAt: new Date(evalNowMs - 89 * DAY_MS).toISOString() });
    const wC = seedSyntheticWorkspace(sim, { code: codeC, expiresAt: new Date(evalNowMs - RETENTION_WINDOW_MS).toISOString() });
    const wD = seedSyntheticWorkspace(sim, {
      code: codeD,
      expiresAt: new Date(evalNowMs - 110 * DAY_MS).toISOString(),
      extraSeatFields: {
        transactionId: 'TX-145G-D',
        paymentRef: 'PAY-145G-D',
        renewalHistory: [{ renewalRef: 'HIST-D-0', newExpiresAt: '2026-01-01T00:00:00.000Z' }],
      },
    });
    const wE = seedSyntheticWorkspace(sim, {
      code: codeE,
      expiresAt: new Date(evalNowMs + 250 * DAY_MS).toISOString(),
      extraSeatFields: {
        lastRenewedMode: 'before_expiry',
        renewedAt: new Date(evalNowMs - 115 * DAY_MS).toISOString(),
      },
    });
    const wF = seedSyntheticWorkspace(sim, {
      code: codeF,
      expiresAt: new Date(evalNowMs + 320 * DAY_MS).toISOString(),
      extraSeatFields: {
        lastRenewedMode: 'after_expiry',
        renewedAt: new Date(evalNowMs - 45 * DAY_MS).toISOString(),
      },
    });

    // Scenario G: cleaned Gen 1 (residual Gen 1 check) + active Gen 2 workspace
    seedSyntheticWorkspace(sim, {
      code: codeG,
      expiresAt: new Date(evalNowMs - 120 * DAY_MS).toISOString(),
      workspaceGeneration: 1,
      workspaceCleanupState: 'cleaned',
      lastCleanedGeneration: 1,
    });
    sim.setLogical(
      `asesmerdeka:sync:v1:${codeG}:gen_2:MAIN`,
      JSON.stringify({ licenseCode: codeG, workspaceGeneration: 2, revision: 1, entries: { freshGen2: true } })
    );

    // Scenario H: RS26 reseller master
    sim.setLogical(
      `asesmerdeka:seats:v1:${codeH}`,
      JSON.stringify({
        licenseCode: codeH,
        customerId: 'CUST-RS-H',
        planType: 'reseller',
        entitlementType: 'reseller_entitlement',
        resellerRights: true,
        resellerId: 'RSL-H-145G',
        expiresAt: null,
        lifecycleState: 'active',
      })
    );

    // Scenario I: expired reseller customer (RC26)
    const wI = seedSyntheticWorkspace(sim, {
      code: codeI,
      expiresAt: new Date(evalNowMs - 95 * DAY_MS).toISOString(),
      extraSeatFields: {
        planType: 'reseller_customer',
        entitlementType: 'reseller_customer',
        resellerOwnerId: 'RSL-H-145G',
        resellerOwnerCode: codeH,
        renewalHistory: [{ renewalRef: 'REN-I-OLD', resellerOwnerId: 'RSL-H-145G' }],
      },
    });

    // Scenario J: Target expired school with teacher namespaces + active school + legacy unmapped school
    const jExp = new Date(evalNowMs - 95 * DAY_MS).toISOString();
    sim.setLogical(
      `asesmerdeka:seats:v1:${codeJTarget}`,
      JSON.stringify({
        licenseCode: codeJTarget,
        customerId: 'CUST-SCH-TGT',
        planType: 'sekolah',
        maxSeats: 25,
        devices: ['DEV-J1', 'DEV-J2'],
        teacherSeats: { ANI: { status: 'active', devices: ['DEV-J1'] }, BUDI: { status: 'active', devices: ['DEV-J2'] } },
        expiresAt: jExp,
        workspaceGeneration: 1,
        workspaceCleanupState: 'active_or_retained',
      })
    );
    const jAniKey = `asesmerdeka:sync:v1:${codeJTarget}:guru_ANI`;
    const jBudiKey = `asesmerdeka:sync:v1:${codeJTarget}:guru_BUDI`;
    sim.setLogical(jAniKey, JSON.stringify({ licenseCode: codeJTarget, revision: 1, entries: { a: 1 } }));
    sim.setLogical(jBudiKey, JSON.stringify({ licenseCode: codeJTarget, revision: 1, entries: { b: 2 } }));
    sim.setLogical(
      buildWorkspaceOwnedKeysRedisKey(codeJTarget, 1),
      JSON.stringify({
        schemaVersion: 1,
        cleanLicenseCode: codeJTarget,
        customerId: 'CUST-SCH-TGT',
        workspaceGeneration: 1,
        baseKeys: {
          [jAniKey]: { storageFormat: 'inline', lastRevision: 1, activeChunkKeys: [] },
          [jBudiKey]: { storageFormat: 'inline', lastRevision: 1, activeChunkKeys: [] },
        },
        chunkCatalog: {},
      })
    );

    const jActKey = `asesmerdeka:sync:v1:${codeJActive}:guru_CITRA`;
    sim.setLogical(
      `asesmerdeka:seats:v1:${codeJActive}`,
      JSON.stringify({
        licenseCode: codeJActive,
        customerId: 'CUST-SCH-ACT',
        planType: 'sekolah',
        maxSeats: 25,
        devices: ['DEV-JA1'],
        teacherSeats: { CITRA: { status: 'active', devices: ['DEV-JA1'] } },
        expiresAt: new Date(evalNowMs + 60 * DAY_MS).toISOString(),
        workspaceGeneration: 1,
      })
    );
    sim.setLogical(jActKey, JSON.stringify({ licenseCode: codeJActive, revision: 1, entries: { c: 3 } }));

    sim.setLogical(
      `asesmerdeka:seats:v1:${codeJLegacy}`,
      JSON.stringify({
        licenseCode: codeJLegacy,
        customerId: 'CUST-SCH-LEG',
        planType: 'sekolah',
        maxSeats: 25,
        devices: ['DEV-LEG-ONLY'],
        expiresAt: jExp,
        workspaceGeneration: 1,
      })
    );
    const jLegWs = `asesmerdeka:sync:v1:${codeJLegacy}:MAIN`;
    sim.setLogical(jLegWs, JSON.stringify({ licenseCode: codeJLegacy, revision: 1, entries: { keep: true } }));

    // Scenario K: Shared curriculum + Protected admin/audit/revocation/payment records
    const protectedKeysAndValues: [string, string][] = [
      [sharedKey, JSON.stringify({ title: 'LKPD Matematika Bersama', zeroPII: true })],
      [`asesmerdeka:admin:revoked_licenses:v1`, JSON.stringify(['ASM-REVOKED-1'])],
      [`asesmerdeka:reseller:payment_ref:v1:PAY-RS-H`, JSON.stringify({ resellerCode: codeH, amount: 999000 })],
      [`asesmerdeka:reseller:customer_renewal_ref:v1:REN-I-OLD`, JSON.stringify({ renewalRef: 'REN-I-OLD', licenseCode: codeI })],
      [
        `asesmerdeka:admin:license_registry:v1`,
        JSON.stringify([
          { code: codeD, customerId: wD.customerId, status: 'expired' },
          { code: codeI, customerId: wI.customerId, resellerOwnerId: 'RSL-H-145G', status: 'expired' },
        ]),
      ],
    ];
    for (const [pk, pv] of protectedKeysAndValues) {
      sim.setLogical(pk, pv);
    }

    // Scenario L & M
    const wL = seedSyntheticWorkspace(sim, { code: codeL, expiresAt: null });
    const wM = seedSyntheticWorkspace(sim, { code: codeM, expiresAt: jExp });
    sim.setLogical(wM.ownedKey, '{broken_json_manifest');

    const client = createIsolatedSyntheticCleanupClient({
      store: { kv: sim.kv, zsets: sim.zsets },
      qaNamespace: QA_NAMESPACE,
      runId: QA_RUN_ID,
      environment: 'isolated_test',
      faultInjector: async (stage, ctx) => {
        if (stage === 'before_delete' && ctx?.cleanCode === codeD) {
          // Allow D to pass normally — batch fault tested right below
        }
      },
    });

    const report = await runWorkspaceRetentionCleanup({
      environment: 'isolated_test',
      qaNamespace: QA_NAMESPACE,
      runId: QA_RUN_ID,
      client,
      nowMs: evalNowMs,
      batchLimit: 25,
      candidateCodes: [
        codeA,
        codeB,
        codeC,
        codeD,
        codeE,
        codeF,
        codeG,
        codeH,
        codeI,
        codeJTarget,
        codeJActive,
        codeJLegacy,
        sharedKey,
        codeL,
        codeM,
      ],
    });

    const byCustomer = new Map(report.candidates.map((c: { customerId: string }) => [c.customerId, c]));
    expect((byCustomer.get(wA.customerId) as { status: string }).status).toBe('SKIPPED_ACTIVE');
    expect((byCustomer.get(wB.customerId) as { status: string }).status).toBe('SKIPPED_IN_RETENTION');
    expect((byCustomer.get(wC.customerId) as { status: string }).status).toBe('CLEANED');
    expect((byCustomer.get(wD.customerId) as { status: string }).status).toBe('CLEANED');
    expect((byCustomer.get(wE.customerId) as { status: string }).status).toBe('SKIPPED_ACTIVE');
    expect((byCustomer.get(wF.customerId) as { status: string }).status).toBe('SKIPPED_ACTIVE');
    expect((byCustomer.get(`CUST-${codeG.slice(-8)}`) as { status: string }).status).toBe('ALREADY_CLEANED');
    expect((byCustomer.get('CUST-RS-H') as { status: string }).status).toBe('RESELLER_EXCLUDED');
    expect((byCustomer.get(wI.customerId) as { status: string }).status).toBe('CLEANED');
    expect((byCustomer.get('CUST-SCH-TGT') as { status: string }).status).toBe('CLEANED');
    expect((byCustomer.get('CUST-SCH-ACT') as { status: string }).status).toBe('SKIPPED_ACTIVE');
    expect((byCustomer.get('CUST-SCH-LEG') as { status: string }).status).toBe('BLOCKED_SCHOOL_UNMAPPED_TEACHER_SEATS');
    expect((byCustomer.get(wL.customerId) as { status: string }).status).toBe('BLOCKED_INCOMPLETE_METADATA');
    expect((byCustomer.get(wM.customerId) as { status: string }).status).toBe('BLOCKED_CORRUPT_MANIFEST');
    expect(report.sharedCurriculumExcludedCount).toBe(1);
    expect(report.resellerExcludedCount).toBe(1);
    expect(report.cleanedCount).toBe(4); // C, D, I, JTarget

    // Target workspaces & manifests removed
    for (const removedKey of [wC.baseKey, wC.ownedKey, wD.baseKey, wD.ownedKey, wI.baseKey, wI.ownedKey, jAniKey, jBudiKey, buildWorkspaceOwnedKeysRedisKey(codeJTarget, 1)]) {
      expect(sim.hasLogical(removedKey)).toBe(false);
    }

    // Active / retention / unmapped / Gen2 / protected keys 100% preserved key-by-key!
    for (const preservedKey of [
      wA.baseKey,
      wB.baseKey,
      wE.baseKey,
      wF.baseKey,
      `asesmerdeka:sync:v1:${codeG}:gen_2:MAIN`,
      jActKey,
      jLegWs,
      wL.baseKey,
      wM.baseKey,
    ]) {
      expect(sim.hasLogical(preservedKey)).toBe(true);
    }

    // Identity, reseller ownership, renewalHistory, transactionId, audit, admin registry & shared curriculum preserved!
    const seatDAfter = JSON.parse(sim.getLogical(`asesmerdeka:seats:v1:${codeD}`)!);
    expect(seatDAfter.workspaceCleanupState).toBe('cleaned');
    expect(seatDAfter.customerId).toBe(wD.customerId);
    expect(seatDAfter.licenseCode).toBe(codeD);
    expect(seatDAfter.transactionId).toBe('TX-145G-D');
    expect(seatDAfter.paymentRef).toBe('PAY-145G-D');
    expect(seatDAfter.renewalHistory).toHaveLength(1);
    expect(seatDAfter.cleanupHistory).toHaveLength(1);

    const seatIAfter = JSON.parse(sim.getLogical(`asesmerdeka:seats:v1:${codeI}`)!);
    expect(seatIAfter.workspaceCleanupState).toBe('cleaned');
    expect(seatIAfter.resellerOwnerId).toBe('RSL-H-145G');
    expect(seatIAfter.resellerOwnerCode).toBe(codeH);

    expect(sim.getLogical(`asesmerdeka:seats:v1:${codeH}`)).toContain('reseller_entitlement');
    expect(sim.getLogical(sharedKey)).toBe(protectedKeysAndValues[0][1]);
    expect(sim.getLogical('asesmerdeka:admin:revoked_licenses:v1')).toBe(protectedKeysAndValues[1][1]);
    expect(sim.getLogical('asesmerdeka:reseller:payment_ref:v1:PAY-RS-H')).toBe(protectedKeysAndValues[2][1]);
    expect(sim.getLogical('asesmerdeka:reseller:customer_renewal_ref:v1:REN-I-OLD')).toBe(protectedKeysAndValues[3][1]);
    expect(client.deletionAuditLog.length).toBeGreaterThanOrEqual(8);

    // Batch fault isolation: 1 candidate fails mid-run, valid peer in same batch STILL succeeds!
    const faultedCode = generateStagingLicenseCode('RG26', '145G_FLT1');
    const peerCode = generateStagingLicenseCode('RG26', '145G_PEER2');
    const wFlt = seedSyntheticWorkspace(sim, { code: faultedCode, expiresAt: jExp });
    const wPeer = seedSyntheticWorkspace(sim, { code: peerCode, expiresAt: jExp });
    const batchFaultClient = createIsolatedSyntheticCleanupClient({
      store: { kv: sim.kv, zsets: sim.zsets },
      qaNamespace: QA_NAMESPACE,
      runId: 'batch_fault',
      environment: 'isolated_test',
      faultInjector: async (stage, ctx) => {
        if (stage === 'before_delete' && ctx?.cleanCode === faultedCode) {
          throw new Error('Injected IO failure on first candidate');
        }
      },
    });
    const batchRes = await runWorkspaceRetentionCleanup({
      environment: 'isolated_test',
      qaNamespace: QA_NAMESPACE,
      runId: 'batch_fault',
      client: batchFaultClient,
      nowMs: evalNowMs,
      candidateCodes: [faultedCode, peerCode],
    });
    expect(batchRes.errorCount).toBe(1);
    expect(batchRes.cleanedCount).toBe(1);
    expect(sim.hasLogical(wFlt.baseKey)).toBe(true);
    expect(sim.hasLogical(wPeer.baseKey)).toBe(false);
  });

  it('Scenarios N, Q, R, S, T: Blocks foreign-key manifests, serializes concurrent cleanups & renewal races, isolates generations, and makes repeat cleanup idempotent', async () => {
    const evalNowMs = Date.parse('2027-06-01T00:00:00.000Z');
    vi.setSystemTime(evalNowMs);
    const oldExp = new Date(evalNowMs - 100 * DAY_MS).toISOString();

    // Scenario N: Manifest containing foreign customer key OR Shared key MUST be blocked with zero deletes
    const nCode = generateStagingLicenseCode('RG26', '145G_SCEN_N');
    const otherCustKey = `asesmerdeka:sync:v1:${generateStagingLicenseCode('RG26', '145G_FOREIGN')}:MAIN`;
    sim.setLogical(otherCustKey, JSON.stringify({ secret: 'foreign' }));
    const wN = seedSyntheticWorkspace(sim, { code: nCode, expiresAt: oldExp });
    const badManifest = JSON.parse(sim.getLogical(wN.ownedKey)!);
    badManifest.baseKeys[otherCustKey] = { storageFormat: 'inline', lastRevision: 1, activeChunkKeys: [] };
    sim.setLogical(wN.ownedKey, JSON.stringify(badManifest));

    const clientN = createIsolatedSyntheticCleanupClient({
      store: { kv: sim.kv, zsets: sim.zsets },
      qaNamespace: QA_NAMESPACE,
      runId: 'scen_n',
      environment: 'isolated_test',
    });
    const resN = await runWorkspaceRetentionCleanup({
      environment: 'isolated_test',
      qaNamespace: QA_NAMESPACE,
      runId: 'scen_n',
      client: clientN,
      nowMs: evalNowMs,
      candidateCodes: [nCode],
    });
    expect(resN.blockedCount).toBe(1);
    expect(resN.cleanedCount).toBe(0);
    expect(resN.candidates[0]?.status).toBe('BLOCKED_FOREIGN_OR_INVALID_KEY_IN_MANIFEST');
    expect(sim.hasLogical(wN.baseKey)).toBe(true);
    expect(sim.hasLogical(otherCustKey)).toBe(true);

    // Scenario S: Generation isolation — cleaning Gen 1 NEVER touches Gen 2 & cross-gen manifest entry is blocked
    const sCode = generateStagingLicenseCode('RG26', '145G_SCEN_S');
    const wSGen1 = seedSyntheticWorkspace(sim, { code: sCode, expiresAt: oldExp, workspaceGeneration: 1 });
    const sGen2Key = `asesmerdeka:sync:v1:${sCode}:gen_2:MAIN`;
    const sGen2Owned = buildWorkspaceOwnedKeysRedisKey(sCode, 2);
    sim.setLogical(sGen2Key, JSON.stringify({ licenseCode: sCode, workspaceGeneration: 2, entries: { keepGen2: true } }));
    sim.setLogical(sGen2Owned, JSON.stringify({ schemaVersion: 1, cleanLicenseCode: sCode, workspaceGeneration: 2, baseKeys: {}, chunkCatalog: {} }));
    const resS = await runWorkspaceRetentionCleanup({
      environment: 'isolated_test',
      qaNamespace: QA_NAMESPACE,
      runId: 'scen_s',
      client: clientN,
      nowMs: evalNowMs,
      candidateCodes: [sCode],
    });
    expect(resS.cleanedCount).toBe(1);
    expect(sim.hasLogical(wSGen1.baseKey)).toBe(false);
    expect(sim.hasLogical(sGen2Key)).toBe(true);
    expect(sim.hasLogical(sGen2Owned)).toBe(true);

    // Scenario T: Repeat cleanup after success is strictly idempotent and preserves identity & audit
    const seatSBeforeRepeat = sim.getLogical(`asesmerdeka:seats:v1:${sCode}`);
    const resT = await runWorkspaceRetentionCleanup({
      environment: 'isolated_test',
      qaNamespace: QA_NAMESPACE,
      runId: 'scen_t_repeat',
      client: clientN,
      nowMs: evalNowMs + DAY_MS,
      candidateCodes: [sCode],
    });
    expect(resT.cleanedCount).toBe(0);
    expect(resT.alreadyCleanedCount).toBe(1);
    expect(resT.candidates[0]?.status).toBe('ALREADY_CLEANED');
    expect(resT.candidates[0]?.idempotentReplay).toBe(true);
    expect(sim.getLogical(`asesmerdeka:seats:v1:${sCode}`)).toBe(seatSBeforeRepeat);

    // Scenario Q: Two concurrent cleanups via Promise.all -> only ONE acquires lock and deletes
    const qCode = generateStagingLicenseCode('RG26', '145G_SCEN_Q');
    seedSyntheticWorkspace(sim, { code: qCode, expiresAt: oldExp });
    const qClient1 = createIsolatedSyntheticCleanupClient({
      store: { kv: sim.kv, zsets: sim.zsets },
      qaNamespace: QA_NAMESPACE,
      runId: 'scen_q1',
      environment: 'isolated_test',
    });
    const qClient2 = createIsolatedSyntheticCleanupClient({
      store: { kv: sim.kv, zsets: sim.zsets },
      qaNamespace: QA_NAMESPACE,
      runId: 'scen_q2',
      environment: 'isolated_test',
    });
    const [qRes1, qRes2] = await Promise.all([
      runWorkspaceRetentionCleanup({ environment: 'isolated_test', qaNamespace: QA_NAMESPACE, runId: 'scen_q1', client: qClient1, nowMs: evalNowMs, candidateCodes: [qCode] }),
      runWorkspaceRetentionCleanup({ environment: 'isolated_test', qaNamespace: QA_NAMESPACE, runId: 'scen_q2', client: qClient2, nowMs: evalNowMs, candidateCodes: [qCode] }),
    ]);
    expect(qRes1.cleanedCount + qRes2.cleanedCount).toBe(1);
    expect(qRes1.skippedCount + qRes2.skippedCount).toBe(1);
    const winner = qRes1.cleanedCount === 1 ? qRes1 : qRes2;
    const loser = qRes1.cleanedCount === 1 ? qRes2 : qRes1;
    expect(winner.candidates[0]?.status).toBe('CLEANED');
    expect(['SKIPPED_LOCK_CONTENTION', 'ALREADY_CLEANED']).toContain(loser.candidates[0]?.status);

    // Scenario R1 & R2: Concurrent renewal vs cleanup NEVER deletes a valid renewed workspace
    const rsRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'activate_reseller',
        label: 'Reseller Race 145G',
        paymentRef: 'PAY-RACE-145G-R',
        verifiedAmount: 999000,
      },
    });
    const resellerId = String(rsRes.body.reseller.resellerId);
    const provR = await invokeHandler(adminPortalHandler, {
      body: { adminPin: TEST_ADMIN_PIN, action: 'provision_reseller_customer', resellerId, label: 'Race R', count: 1 },
    });
    const rCode = String(provR.body.created[0].code);
    await invokeHandler(activateLicenseHandler, { body: { action: 'verify', licenseCode: rCode, deviceId: 'DEV-R-1' } });
    await invokeHandler(cloudSyncHandler, { body: { action: 'push', licenseCode: rCode, deviceId: 'DEV-R-1', entries: { important: 'keep' } } });

    const rPastDeadlineMs = Date.now() + YEAR_MS + 95 * DAY_MS;
    vi.setSystemTime(rPastDeadlineMs);

    // R1: Renewal completes right after lock acquisition during pre-verification (TOCTOU in Stage 5/6)
    let triggeredRenewalInRace = false;
    const rClient = createIsolatedSyntheticCleanupClient({
      store: { kv: sim.kv, zsets: sim.zsets },
      qaNamespace: QA_NAMESPACE,
      runId: 'scen_r',
      environment: 'isolated_test',
      faultInjector: async (stage, ctx) => {
        if (stage === 'after_lock_acquire' && !triggeredRenewalInRace && ctx?.cleanCode === rCode) {
          triggeredRenewalInRace = true;
          // Temporarily release or simulate seat expiry renewal inside seat record (as if committed right before lock check)
          const curSeat = JSON.parse(sim.getLogical(`asesmerdeka:seats:v1:${rCode}`)!);
          curSeat.expiresAt = new Date(rPastDeadlineMs + YEAR_MS).toISOString();
          curSeat.renewedAt = new Date(rPastDeadlineMs).toISOString();
          sim.setLogical(`asesmerdeka:seats:v1:${rCode}`, JSON.stringify(curSeat));
        }
      },
    });
    const resR1 = await runWorkspaceRetentionCleanup({
      environment: 'isolated_test',
      qaNamespace: QA_NAMESPACE,
      runId: 'scen_r',
      client: rClient,
      nowMs: rPastDeadlineMs,
      candidateCodes: [rCode],
    });
    expect(triggeredRenewalInRace).toBe(true);
    expect(resR1.cleanedCount).toBe(0);
    expect(resR1.candidates[0]?.status).toBe('ABORTED_RENEWED');
    expect(sim.hasLogical(`asesmerdeka:sync:v1:${rCode}:MAIN`)).toBe(true);

    // R2: True Promise.all contention between real renew_reseller_customer and cleanup -> strictly serialized by lock without corrupting state
    const r2Code = seedSyntheticWorkspace(sim, {
      code: generateStagingLicenseCode('RC26', '145G_RACE_R2'),
      expiresAt: new Date(rPastDeadlineMs - 95 * DAY_MS).toISOString(),
      extraSeatFields: {
        planType: 'reseller_customer',
        entitlementType: 'reseller_customer',
        resellerOwnerId: resellerId,
      },
    });
    const [concurrentRenew, concurrentCleanup] = await Promise.all([
      invokeHandler(adminPortalHandler, {
        body: {
          adminPin: TEST_ADMIN_PIN,
          action: 'renew_reseller_customer',
          resellerId,
          licenseCode: r2Code.seat.licenseCode,
          renewalRef: 'REN-CONC-145G-R2',
          reason: 'Concurrent renewal vs cleanup',
        },
      }),
      runWorkspaceRetentionCleanup({
        environment: 'isolated_test',
        qaNamespace: QA_NAMESPACE,
        runId: 'scen_r2',
        client: createIsolatedSyntheticCleanupClient({
          store: { kv: sim.kv, zsets: sim.zsets },
          qaNamespace: QA_NAMESPACE,
          runId: 'scen_r2',
          environment: 'isolated_test',
        }),
        nowMs: rPastDeadlineMs,
        candidateCodes: [r2Code.seat.licenseCode],
      }),
    ]);
    expect(concurrentRenew.statusCode).toBe(200);
    // Serialized cleanly: either renewal won lock first (Gen 1 kept, cleanup aborted), OR cleanup won lock first (Gen 1 cleaned, renewal moved cleanly to Gen 2)
    if (concurrentCleanup.cleanedCount === 0) {
      expect(['ABORTED_RENEWED', 'SKIPPED_LOCK_CONTENTION']).toContain(concurrentCleanup.candidates[0]?.status);
      expect(concurrentRenew.body.workspaceGeneration).toBe(1);
      expect(sim.hasLogical(r2Code.baseKey)).toBe(true);
    } else {
      expect(concurrentCleanup.cleanedCount).toBe(1);
      expect(concurrentRenew.body.workspaceGeneration).toBe(2);
      expect(concurrentRenew.body.reactivatedAfterCleanup).toBe(true);
    }

    // R3: While active renewal lock is held on SEAT:<CODE>, cleanup skips safely without touching workspace
    const r3Seed = seedSyntheticWorkspace(sim, {
      code: generateStagingLicenseCode('RC26', '145G_RACE_R3'),
      expiresAt: new Date(rPastDeadlineMs - 95 * DAY_MS).toISOString(),
      extraSeatFields: { planType: 'reseller_customer', entitlementType: 'reseller_customer', resellerOwnerId: resellerId },
    });
    sim.setLogical(`asesmerdeka:lock:v1:SEAT:${r3Seed.seat.licenseCode}`, 'LOCK_ACTIVE_RENEWAL_PROCESS');
    const resR3 = await runWorkspaceRetentionCleanup({
      environment: 'isolated_test',
      qaNamespace: QA_NAMESPACE,
      runId: 'scen_r3_lock',
      client: createIsolatedSyntheticCleanupClient({
        store: { kv: sim.kv, zsets: sim.zsets },
        qaNamespace: QA_NAMESPACE,
        runId: 'scen_r3_lock',
        environment: 'isolated_test',
      }),
      nowMs: rPastDeadlineMs,
      candidateCodes: [r3Seed.seat.licenseCode],
    });
    expect(resR3.cleanedCount).toBe(0);
    expect(resR3.candidates[0]?.status).toBe('SKIPPED_LOCK_CONTENTION');
    expect(sim.hasLogical(r3Seed.baseKey)).toBe(true);
  });

  // =========================================================================
  // 4. CHUNK CLEANUP & ALL 6 FAILURE STAGE RECOVERY (SCENARIOS O, P & SEC 9)
  // =========================================================================
  it('Section 9 (Scenarios O, P & Chunks): Handles active/stale/orphan/pending/cross-gen chunks cleanly and recovers idempotently across all 6 failure stages', async () => {
    const expiredMs = Date.parse('2027-06-01T00:00:00.000Z');
    vi.setSystemTime(Date.parse('2026-11-24T00:00:00.000Z'));

    const code = generateStagingLicenseCode('RG26', '145G_CHUNKS');
    await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'create_license',
        planType: 'regular_annual',
        label: 'Chunk Recovery Guru',
        expiresAt: '2026-12-01T00:00:00.000Z',
      },
    });
    // Use predictable created RG26 code or seed directly into sim via verify -> chunked upload:
    sim.setLogical(
      `asesmerdeka:seats:v1:${code}`,
      JSON.stringify({
        licenseCode: code,
        customerId: `CUST-${code.slice(-8)}`,
        planType: 'regular_annual',
        entitlementType: 'regular_annual',
        maxSeats: 2,
        devices: ['DEV-CHK-145G'],
        usedSeats: 1,
        lifecycleState: 'active',
        workspaceGeneration: 1,
        workspaceCleanupState: 'active_or_retained',
        expiresAt: '2027-01-01T00:00:00.000Z',
      })
    );

    const push1 = await invokeHandler(cloudSyncHandler, {
      body: {
        action: 'push',
        licenseCode: code,
        deviceId: 'DEV-CHK-145G',
        requestId: 'chk-rev-1',
        entries: { mod1: 'Kurikulum Merdeka Chunk 1 '.repeat(25_000) },
      },
    });
    expect(push1.statusCode).toBe(200);

    const push2 = await invokeHandler(cloudSyncHandler, {
      body: {
        action: 'push',
        licenseCode: code,
        deviceId: 'DEV-CHK-145G',
        baseRevision: 1,
        requestId: 'chk-rev-2',
        entries: { mod2: 'Kurikulum Merdeka Chunk 2 Updated '.repeat(24_000) },
      },
    });
    expect(push2.statusCode).toBe(200);

    const baseKey = `asesmerdeka:sync:v1:${code}:MAIN`;
    const ownedKey = buildWorkspaceOwnedKeysRedisKey(code, 1);

    // Add pending_write chunk, unreferenced orphan catalog chunk, AND cross-generation Gen 2 chunk (to remain untouched!)
    const pendingKey = `${baseKey}:chk:pending1234567890`;
    const orphanKey = `${baseKey}:chk:orphan0987654321`;
    const crossGenChunkKey = `asesmerdeka:sync:v1:${code}:gen_2:MAIN:chk:gen2keep11223344`;
    sim.setLogical(pendingKey, JSON.stringify({ v: 1, partial: true }));
    sim.setLogical(orphanKey, JSON.stringify({ v: 1, orphan: true }));
    sim.setLogical(crossGenChunkKey, JSON.stringify({ v: 1, gen2Keep: true }));

    const ownedWithPending = applyPendingChunksInJs(sim.getLogical(ownedKey)!, {
      cleanLicenseCode: code,
      customerId: `CUST-${code.slice(-8)}`,
      workspaceGeneration: 1,
      baseKey,
      pendingRequestId: 'req-aborted-chunk',
      updatedAt: '2026-11-24T02:00:00.000Z',
      candidateChunks: [{ key: pendingKey, hash: 'pending1234567890ab', uncompressedBytes: 25, envelopeBytes: 35 }],
    });
    ownedWithPending.chunkCatalog[orphanKey] = {
      baseKey,
      hash: 'orphan0987654321ab',
      state: 'orphan',
      envelopeBytes: 32,
    };
    sim.setLogical(ownedKey, JSON.stringify(ownedWithPending));

    // Expire past 90-day retention deadline & test invalid manifest ref guard first (without mutating data!)
    const seatForExp = JSON.parse(sim.getLogical(`asesmerdeka:seats:v1:${code}`)!);
    seatForExp.expiresAt = '2026-01-01T00:00:00.000Z';
    sim.setLogical(`asesmerdeka:seats:v1:${code}`, JSON.stringify(seatForExp));

    const validManifestSnapshot = sim.getLogical(ownedKey)!;
    expect(Object.keys(JSON.parse(validManifestSnapshot).chunkCatalog).length).toBeGreaterThanOrEqual(4);
    const tamperedCrossGenManifest = JSON.parse(validManifestSnapshot);
    tamperedCrossGenManifest.chunkCatalog[crossGenChunkKey] = {
      baseKey: `asesmerdeka:sync:v1:${code}:gen_2:MAIN`,
      hash: 'gen2keep11223344',
      state: 'previous_revision',
    };
    sim.setLogical(ownedKey, JSON.stringify(tamperedCrossGenManifest));

    const blockedCrossRes = await runWorkspaceRetentionCleanup({
      environment: 'isolated_test',
      qaNamespace: QA_NAMESPACE,
      runId: 'chk_cross_block',
      client: createIsolatedSyntheticCleanupClient({
        store: { kv: sim.kv, zsets: sim.zsets },
        qaNamespace: QA_NAMESPACE,
        runId: 'chk_cross_block',
        environment: 'isolated_test',
      }),
      nowMs: expiredMs,
      candidateCodes: [code],
    });
    expect(blockedCrossRes.blockedCount).toBe(1);
    expect(sim.hasLogical(baseKey)).toBe(true);
    expect(sim.hasLogical(crossGenChunkKey)).toBe(true);

    // Restore valid manifest & test ALL 6 failure stages cleanly using clean snapshot per stage
    sim.setLogical(ownedKey, validManifestSnapshot);
    const snapshotEntries = Array.from(sim.kv.entries());
    const failureStages = [
      'before_delete',
      'first_chunk_delete',
      'partial_chunk_delete',
      'manifest_delete',
      'seat_state_update',
      'retention_index_update',
    ] as const;

    for (const stageToFail of failureStages) {
      // Restore identical pre-cleanup KV state + ZSET
      sim.kv = new Map(snapshotEntries);
      sim.zsets.set(sim.phys(RETENTION_CLEANUP_DUE_REDIS_KEY), new Map([[code, Date.parse('2026-04-01T00:00:00.000Z')]]));
      vi.setSystemTime(expiredMs);

      let injected = false;
      const failClient = createIsolatedSyntheticCleanupClient({
        store: { kv: sim.kv, zsets: sim.zsets },
        qaNamespace: QA_NAMESPACE,
        runId: `fail_${stageToFail}`,
        environment: 'isolated_test',
        faultInjector: async (stage) => {
          if (stage === stageToFail && !injected) {
            injected = true;
            throw new Error(`Simulated crash at ${stageToFail}`);
          }
        },
      });

      const failRes = await runWorkspaceRetentionCleanup({
        environment: 'isolated_test',
        qaNamespace: QA_NAMESPACE,
        runId: `fail_${stageToFail}`,
        client: failClient,
        nowMs: expiredMs,
        candidateCodes: [code],
      });
      expect(injected).toBe(true);
      expect(failRes.errorCount).toBe(1);
      expect(failRes.cleanedCount).toBe(0);

      const midSeat = JSON.parse(sim.getLogical(`asesmerdeka:seats:v1:${code}`)!);
      if (stageToFail === 'retention_index_update') {
        expect(midSeat.workspaceCleanupState).toBe('cleaned');
        expect(sim.getZsetMember(RETENTION_CLEANUP_DUE_REDIS_KEY, code)).toBeDefined();
      } else {
        // Partial failure MUST NEVER falsely claim 'cleaned'! (Scenario O)
        expect(midSeat.workspaceCleanupState).toBe('cleanup_in_progress');
      }

      // Retry without fault -> MUST recover completely & idempotently! (Scenario P)
      const retryClient = createIsolatedSyntheticCleanupClient({
        store: { kv: sim.kv, zsets: sim.zsets },
        qaNamespace: QA_NAMESPACE,
        runId: `retry_${stageToFail}`,
        environment: 'isolated_test',
      });
      const retryRes = await runWorkspaceRetentionCleanup({
        environment: 'isolated_test',
        qaNamespace: QA_NAMESPACE,
        runId: `retry_${stageToFail}`,
        client: retryClient,
        nowMs: expiredMs + 60_000,
        candidateCodes: [code],
      });
      expect(retryRes.errorCount).toBe(0);
      if (stageToFail === 'retention_index_update') {
        expect(retryRes.alreadyCleanedCount).toBe(1);
      } else {
        expect(retryRes.cleanedCount).toBe(1);
      }

      const doneSeat = JSON.parse(sim.getLogical(`asesmerdeka:seats:v1:${code}`)!);
      expect(doneSeat.workspaceCleanupState).toBe('cleaned');
      expect(doneSeat.lastCleanedGeneration).toBe(1);
      expect(sim.getZsetMember(RETENTION_CLEANUP_DUE_REDIS_KEY, code)).toBeUndefined();
      expect(sim.hasLogical(baseKey)).toBe(false);
      expect(sim.hasLogical(ownedKey)).toBe(false);
      expect(sim.hasLogical(pendingKey)).toBe(false);
      expect(sim.hasLogical(orphanKey)).toBe(false);
      // Gen 2 cross-generation chunk MUST STILL BE PRESENT!
      expect(sim.hasLogical(crossGenChunkKey)).toBe(true);
    }
  });

  // =========================================================================
  // 5. END-TO-END WORKSPACE GENERATION & CONTINUITY LIFECYCLE (SEC 10 & 11)
  // =========================================================================
  it('Section 10 & 11: Verifies full Gen 1 -> retention renewal -> >90d cleanup -> 410/409 -> Gen 2 continuity AND proves Dry Run remains strictly read-only', async () => {
    const startMs = Date.parse('2026-12-01T00:00:00.000Z');
    vi.setSystemTime(startMs);

    const rsRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'activate_reseller',
        label: 'Reseller Continuity 145G',
        paymentRef: 'PAY-CONT-145G',
        verifiedAmount: 999000,
      },
    });
    const resellerId = String(rsRes.body.reseller.resellerId);
    const prov = await invokeHandler(adminPortalHandler, {
      body: { adminPin: TEST_ADMIN_PIN, action: 'provision_reseller_customer', resellerId, label: 'Ibu Continuity', count: 1 },
    });
    const code = String(prov.body.created[0].code);

    // 1. Activate Gen 1 & set up local browser academic workspace + Cloud Sync
    localStorage.setItem('asesmerdeka_device_id', 'DEV-CONT-145G');
    const firstAct = await licenseManager.verifyLicenseOnline(code, 'DEV-CONT-145G');
    expect(firstAct.valid).toBe(true);
    licenseManager.activateLicense(code, { expiresAt: firstAct.expiresAt || undefined });
    expect(getLocalWorkspaceGeneration(code)).toBe(1);

    const profile: SchoolProfile = {
      schoolId: 'sch_145g_e2e',
      instansiDinas: 'Dinas Pendidikan 145G',
      namaSekolah: 'SDN Nusantara 145G',
      alamatSekolah: 'Jl. Retensi No. 1',
      jenjang: 'SD/MI',
      kelasUtama: '5',
      rombelAktif: '5A',
      daftarRombel: ['5A'],
      mataPelajaranUtama: 'Matematika',
      namaGuru: 'Ibu Sari 145G',
      nipGuru: '19880101',
      namaKepalaSekolah: 'Kepala 145G',
      nipKepalaSekolah: '19700101',
      kotaSekolah: 'Yogyakarta',
      semester: '1 (Ganjil)',
      tahunAjaran: '2026/2027',
      tampilkanTandaTangan: true,
      pakaiFormatKopSekolah: true,
    };
    saveSchoolProfile(profile);
    const plan = getSemesterCurriculumPlan(
      profile.mataPelajaranUtama,
      jenjangToDefaultFase(profile.jenjang, profile.kelasUtama),
      profile.kelasUtama,
      profile.semester,
      profile
    );
    saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, plan.tpList.slice(0, 1), profile);
    saveTeacherSyncPin('SARI');

    const push1 = await pushWorkspaceToCloud(code);
    expect(push1.ok).toBe(true);
    expect(sim.hasLogical(`asesmerdeka:sync:v1:${code}:MAIN`)).toBe(true);
    const localSnapshotBefore = collectWorkspaceSyncEntries();

    // 2. Renewal during 90d retention keeps Gen 1 & data intact and computes expiry from server renewal ts
    const renewRetMs = startMs + YEAR_MS + 30 * DAY_MS;
    vi.setSystemTime(renewRetMs);
    const renRet = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        resellerId,
        licenseCode: code,
        renewalRef: 'REN-CONT-RET-1',
        reason: 'Renewal dalam retensi Gen 1',
      },
    });
    expect(renRet.statusCode).toBe(200);
    expect(renRet.body.workspaceGeneration).toBe(1);
    expect(renRet.body.expiresAt).toBe(new Date(renewRetMs + YEAR_MS).toISOString());

    const pullRet = await pullWorkspaceFromCloud(code);
    expect(pullRet.ok).toBe(true);
    expect(pullRet.found).toBe(true);
    expect(pullRet.workspaceGeneration).toBe(1);
    const localAfterRetPull = collectWorkspaceSyncEntries();
    expect(localAfterRetPull).toMatchObject(localSnapshotBefore);

    // 3. Advance past new expiry + 90d retention -> verify Dry Run is 100% read-only first!
    const cleanupDueMs = renewRetMs + YEAR_MS + RETENTION_WINDOW_MS + 5 * DAY_MS;
    vi.setSystemTime(cleanupDueMs);

    const beforeDrySnap = sim.snapshotLogical();
    sim.commands.length = 0;
    const dryReport = await runWorkspaceRetentionDryRun({ nowMs: cleanupDueMs, batchLimit: 25 });
    expect(dryReport.readOnly).toBe(true);
    expect(dryReport.dryRunOnly).toBe(true);
    expect(dryReport.cleanupEligibleCount).toBe(1);
    expect(sim.snapshotLogical()).toBe(beforeDrySnap);
    expect(sim.commands.filter((c) => ['DEL', 'UNLINK', 'SET', 'EVAL'].includes(c.op))).toHaveLength(0);

    // 4. Execute Synthetic Cleanup after retention -> Gen 1 deleted, identity/audit kept, Cloud Sync returns 410, localStorage intact
    const cleanupClient = createIsolatedSyntheticCleanupClient({
      store: { kv: sim.kv, zsets: sim.zsets },
      qaNamespace: QA_NAMESPACE,
      runId: 'e2e_clean',
      environment: 'isolated_test',
    });
    const cleanRes = await runWorkspaceRetentionCleanup({
      environment: 'isolated_test',
      qaNamespace: QA_NAMESPACE,
      runId: 'e2e_clean',
      client: cleanupClient,
      nowMs: cleanupDueMs,
    });
    expect(cleanRes.cleanedCount).toBe(1);
    expect(sim.hasLogical(`asesmerdeka:sync:v1:${code}:MAIN`)).toBe(false);

    const seatPostClean = JSON.parse(sim.getLogical(`asesmerdeka:seats:v1:${code}`)!);
    expect(seatPostClean.workspaceCleanupState).toBe('cleaned');
    expect(seatPostClean.resellerOwnerId).toBe(resellerId);
    expect(seatPostClean.renewalHistory).toHaveLength(1);

    const pull410 = await pullWorkspaceFromCloud(code);
    expect(pull410.ok).toBe(false);
    expect(pull410.statusCode).toBe(410);
    expect(pull410.workspaceCleaned).toBe(true);
    expect(collectWorkspaceSyncEntries()).toEqual(localAfterRetPull);

    const foreign403 = await invokeHandler(cloudSyncHandler, {
      body: { action: 'pull', licenseCode: code, deviceId: 'DEV-FOREIGN-145G' },
    });
    expect(foreign403.statusCode).toBe(403);

    // 5. Renewal after cleanup -> Gen 2 empty workspace, 409 mismatch blocks stale push & auto-sync, explicit confirm + backup required
    const postCleanRenewMs = cleanupDueMs + 2 * DAY_MS;
    vi.setSystemTime(postCleanRenewMs);
    const renGen2 = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        resellerId,
        licenseCode: code,
        renewalRef: 'REN-CONT-GEN2',
        reason: 'Pembelian ulang setelah workspace Gen 1 cleaned',
      },
    });
    expect(renGen2.statusCode).toBe(200);
    expect(renGen2.body.workspaceGeneration).toBe(2);
    expect(renGen2.body.reactivatedAfterCleanup).toBe(true);
    expect(renGen2.body.expiresAt).toBe(new Date(postCleanRenewMs + YEAR_MS).toISOString());

    const stalePush = await pushWorkspaceToCloud(code);
    expect(stalePush.ok).toBe(false);
    expect(stalePush.statusCode).toBe(409);
    expect(stalePush.generationMismatch).toBe(true);
    expect(stalePush.backupWarningRequired).toBe(true);
    expect(getPendingCloudConflict()).toBeNull();
    expect(collectWorkspaceSyncEntries()).toEqual(localAfterRetPull);

    const autoSyncBlocked = await pushWorkspaceToCloud(code, undefined, { isAutoSync: true });
    expect(autoSyncBlocked.ok).toBe(false);
    expect(autoSyncBlocked.generationMismatch).toBe(true);

    expect(detectWorkspaceGenerationMismatch(code, 2).mismatch).toBe(true);
    expect(
      initializeNewClientWorkspaceGeneration({
        licenseCode: code,
        targetGeneration: 2,
        userConfirmedNewWorkspace: true,
        backupAcknowledged: false,
      }).ok
    ).toBe(false);

    const initGen2 = initializeNewClientWorkspaceGeneration({
      licenseCode: code,
      targetGeneration: 2,
      userConfirmedNewWorkspace: true,
      backupAcknowledged: true,
    });
    expect(initGen2.ok).toBe(true);
    expect(getPreConflictBackup()?.reason).toBe('pre_resolution');
    expect(getLocalWorkspaceGeneration(code)).toBe(2);
    expect(collectWorkspaceSyncEntries()).toEqual(localAfterRetPull);

    // Server Gen 2 pulls empty initially (never revives Gen 1), then accepts fresh Gen 2 push into :gen_2:MAIN
    const serverGen2PullBeforePush = await invokeHandler(cloudSyncHandler, {
      body: { action: 'pull', licenseCode: code, deviceId: 'DEV-CONT-145G', workspaceGeneration: 2 },
    });
    expect(serverGen2PullBeforePush.statusCode).toBe(200);
    expect(serverGen2PullBeforePush.body.found).toBe(false);

    const freshGen2Push = await pushWorkspaceToCloud(code);
    expect(freshGen2Push.ok).toBe(true);
    expect(freshGen2Push.workspaceGeneration).toBe(2);
    expect(sim.hasLogical(`asesmerdeka:sync:v1:${code}:gen_2:MAIN`)).toBe(true);
    expect(sim.hasLogical(`asesmerdeka:sync:v1:${code}:MAIN`)).toBe(false);
  });
});
