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
if (typeof (globalThis as unknown as { removeEventListener?: unknown }).removeEventListener !== 'function') {
  (globalThis as unknown as { removeEventListener: () => void }).removeEventListener = () => {};
}
if (typeof (globalThis as unknown as { dispatchEvent?: unknown }).dispatchEvent !== 'function') {
  (globalThis as unknown as { dispatchEvent: () => boolean }).dispatchEvent = () => true;
}

import * as licenseManager from '../licenseManager';
import {
  jenjangToDefaultFase,
  saveSchoolProfile,
  saveCustomTPList,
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
  REGISTRY_REDIS_KEY,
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
  computeRetentionDeadlineIso,
  computeRetentionDeadlineMs,
  createReadOnlyRetentionClient,
  detectWorkspaceOrphanChunks,
  isValidOwnedWorkspaceKey,
  RETENTION_WINDOW_MS,
  runWorkspaceRetentionDryRun,
  sanitizeDryRunReportForHttp,
  simulateWorkspaceRetentionBackfill,
  syncCleanupIndexInRedis,
} from '../../../api/_lib/workspaceRetention.js';

const MOCK_REDIS_URL = 'https://staging-retention-redis.upstash.test';
const MOCK_REDIS_TOKEN = 'synthetic-upstash-token-145e-do-not-leak';
const TEST_ADMIN_PIN = 'ADM_145E_RETENTION_2026!';
const TEST_CLOUD_PEPPER = 'Task145ECloudSyncPepper_UltraSecure_2026!';
const TEST_STAGING_SECRET = 'Task145E_StagingLicenseSigningSecret_32PlusChars_OK';
const DAY_MS = 24 * 60 * 60 * 1000;

interface RecordedRedisCommand {
  op: string;
  key: string;
  detail?: string;
}

class UpstashRetentionRedisSim {
  kv = new Map<string, string>();
  ttlMap = new Map<string, number>();
  zsets = new Map<string, Map<string, number>>();
  counters = new Map<string, number>();
  partState = createPartitionedMockState(this.kv, this.zsets, this.counters);
  commands: RecordedRedisCommand[] = [];

  private getOrCreateZset(key: string): Map<string, number> {
    let z = this.zsets.get(key);
    if (!z) {
      z = new Map<string, number>();
      this.zsets.set(key, z);
    }
    return z;
  }

  private execZsetOp(zsetKey: string, op: string, member: string, scoreRaw: string | number | undefined) {
    if (!zsetKey || !member) return;
    const z = this.getOrCreateZset(zsetKey);
    if (op === 'ZADD') {
      const score = Number(scoreRaw);
      if (Number.isFinite(score)) {
        z.set(member, score);
      }
    } else if (op === 'ZREM') {
      z.delete(member);
    }
  }

  async handleRedisFetch(urlStr: string, init?: RequestInit): Promise<Response> {
    if (urlStr.includes('/get/')) {
      const encoded = urlStr.split('/get/')[1]?.split('?')[0] || '';
      const key = decodeURIComponent(encoded);
      this.commands.push({ op: 'GET', key });
      return new Response(JSON.stringify({ result: this.kv.get(key) ?? null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr.includes('/set/')) {
      const rest = urlStr.split('/set/')[1]?.split('?')[0] || '';
      const slashIdx = rest.indexOf('/');
      const key = decodeURIComponent(slashIdx >= 0 ? rest.slice(0, slashIdx) : rest);
      const val =
        slashIdx >= 0
          ? decodeURIComponent(rest.slice(slashIdx + 1))
          : init?.body
          ? String(init.body)
          : '';
      this.commands.push({ op: 'SET', key });
      this.kv.set(key, val);
      return new Response(JSON.stringify({ result: 'OK' }), { status: 200 });
    }

    if (urlStr.includes('/del/')) {
      const key = decodeURIComponent(urlStr.split('/del/')[1]?.split('?')[0] || '');
      this.commands.push({ op: 'DEL', key });
      const existed = this.kv.delete(key);
      return new Response(JSON.stringify({ result: existed ? 1 : 0 }), { status: 200 });
    }

    if (init?.method === 'POST' && init.body) {
      const cmd = JSON.parse(String(init.body)) as unknown[];
      const opName = String(cmd[0] || '').toUpperCase();

      if (opName === 'GET') {
        const key = String(cmd[1] || '');
        this.commands.push({ op: 'GET', key });
        return new Response(JSON.stringify({ result: this.kv.get(key) ?? null }), { status: 200 });
      }

      if (opName === 'SET') {
        const key = String(cmd[1] || '');
        const val = String(cmd[2] || '');
        this.commands.push({ op: 'SET', key });
        this.kv.set(key, val);
        return new Response(JSON.stringify({ result: 'OK' }), { status: 200 });
      }

      if (opName === 'DEL' || opName === 'UNLINK') {
        const key = String(cmd[1] || '');
        this.commands.push({ op: opName, key });
        let count = 0;
        for (let i = 1; i < cmd.length; i += 1) {
          if (this.kv.delete(String(cmd[i] || ''))) count += 1;
        }
        return new Response(JSON.stringify({ result: count }), { status: 200 });
      }

      if (opName === 'ZRANGEBYSCORE') {
        const key = String(cmd[1] || '');
        const maxExpr = String(cmd[3] || '+inf');
        const limitIdx = cmd.findIndex((x) => String(x).toUpperCase() === 'LIMIT');
        const limitCount = limitIdx >= 0 ? Math.max(1, Number(cmd[limitIdx + 2]) || 25) : 100;
        this.commands.push({ op: 'ZRANGEBYSCORE', key, detail: maxExpr });
        const upper = maxExpr === '+inf' ? Infinity : Number(maxExpr);
        const z = this.zsets.get(key) || new Map<string, number>();
        const rows: { member: string; score: number }[] = [];
        for (const [member, score] of z.entries()) {
          if (score <= upper) {
            rows.push({ member, score });
          }
        }
        rows.sort((a, b) => a.score - b.score || a.member.localeCompare(b.member));
        const sliced = rows.slice(0, limitCount);
        const flat: string[] = [];
        for (const r of sliced) {
          flat.push(r.member, String(r.score));
        }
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
        const keys = cmd.slice(3, 3 + numKeys).map((k) => String(k || ''));
        const args = cmd.slice(3 + numKeys).map((a) => String(a ?? ''));
        const primaryKey = keys[0] || '';
        this.commands.push({
          op: 'EVAL',
          key: primaryKey,
          detail: script.split('\n')[0]?.slice(0, 60) || '',
        });

        if (script.includes('ASESMERDEKA_ACQUIRE_MULTI_LOCK_V1')) {
          const lockCount = Number(args[0]) || 1;
          const owner = args[1] || '';
          const fenceKey = keys[lockCount] || '';
          for (let i = 0; i < lockCount; i += 1) {
            this.kv.set(keys[i], owner);
          }
          const nextFence = (this.counters.get(fenceKey) || 0) + 1;
          this.counters.set(fenceKey, nextFence);
          this.kv.set(fenceKey, String(nextFence));
          return new Response(JSON.stringify({ result: ['ACQUIRED', String(nextFence)] }), {
            status: 200,
          });
        }

        if (script.includes('ASESMERDEKA_RELEASE_MULTI_LOCK_V1')) {
          const owner = args[0] || '';
          let released = 0;
          for (const k of keys) {
            if (this.kv.get(k) === owner) {
              this.kv.delete(k);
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
          const curRaw = this.kv.get(primaryKey);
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
          this.kv.set(primaryKey, nextJson);
          if (keys[2]) {
            this.execZsetOp(keys[2], args[5] || '', args[6] || '', args[7]);
          }
          return new Response(JSON.stringify({ result: ['OK', ''] }), { status: 200 });
        }

        if (script.includes('ASESMERDEKA_FENCED_RECORD_WRITE_V1')) {
          const nextJson = args[2] || '{}';
          this.kv.set(primaryKey, nextJson);
          if (keys[2]) {
            this.execZsetOp(keys[2], args[3] || '', args[4] || '', args[5]);
          }
          return new Response(JSON.stringify({ result: ['OK', ''] }), { status: 200 });
        }

        if (script.includes('ASESMERDEKA_UPSERT_ADMIN_REGISTRY_V1')) {
          const patch = JSON.parse(args[0] || '{}') as Record<string, unknown>;
          const curRaw = this.kv.get(primaryKey);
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
                ...(patch.activatedAt && !list[idx].activatedAt ? { activatedAt: patch.activatedAt } : {}),
                ...(patch.teacherSeats ? { teacherSeats: patch.teacherSeats } : {}),
              };
            }
          } else if (patch.replaceEntry && typeof patch.replaceEntry === 'object') {
            list.unshift(patch.replaceEntry as Record<string, unknown>);
          } else if (patch.newEntry) {
            list.unshift(patch.newEntry as Record<string, unknown>);
          }
          this.kv.set(primaryKey, JSON.stringify(list));
          return new Response(JSON.stringify({ result: ['OK'] }), { status: 200 });
        }

        if (script.includes('ASESMERDEKA_REGISTER_PENDING_CHUNKS_V1')) {
          const payload = JSON.parse(args[0] || '{}');
          const nextOwned = applyPendingChunksInJs(this.kv.get(primaryKey) || null, payload);
          this.kv.set(primaryKey, JSON.stringify(nextOwned));
          return new Response(JSON.stringify({ result: ['OK'] }), { status: 200 });
        }

        if (script.includes('ASESMERDEKA_RATE_LIMIT_V1')) {
          return new Response(JSON.stringify({ result: [0, -1] }), { status: 200 });
        }

        if (script.includes('currentRev ~= expectedRev') && !script.includes('IDEMPOTENT')) {
          const currentRaw = this.kv.get(primaryKey);
          if (!currentRaw) {
            return new Response(JSON.stringify({ result: ['MISSING'] }), { status: 200 });
          }
          const parsed = JSON.parse(currentRaw) as { revision?: number };
          if ((Number(parsed.revision) || 1) !== Number(args[0])) {
            return new Response(JSON.stringify({ result: ['STALE'] }), { status: 200 });
          }
          this.kv.set(primaryKey, args[1] || '{}');
          return new Response(JSON.stringify({ result: ['OK'] }), { status: 200 });
        }

        // LUA_ATOMIC_CAS_SCRIPT (with optional KEYS[2] = ownedKeysKey & ARGV[6] = ownershipCommitJson)
        const expectedRev = Number(args[0]);
        const nextJson = args[1] || '{}';
        const reqId = args[2] || '';
        const reqHash = args[3] || '';
        const reqDevice = args[4] || '';
        const commitRaw = args[5] || '';

        const currentRaw = this.kv.get(primaryKey) || null;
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

        this.kv.set(primaryKey, nextJson);
        if (keys[1] && commitRaw) {
          const commitMeta = JSON.parse(commitRaw);
          const nextOwned = applyOwnershipCommitInJs(
            this.kv.get(keys[1]) || null,
            commitMeta,
            currentParsed
          );
          this.kv.set(keys[1], JSON.stringify(nextOwned));
        }
        return new Response(JSON.stringify({ result: ['OK', nextJson] }), { status: 200 });
      }
    }

    return new Response(JSON.stringify({ error: `Unexpected Redis command for ${urlStr}` }), {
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
    query?: Record<string, string>;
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
    query: options.query || {},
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

function installSimulatorFetch(sim: UpstashRetentionRedisSim): () => void {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr.startsWith(MOCK_REDIS_URL)) {
      return sim.handleRedisFetch(urlStr, init);
    }
    if (urlStr.endsWith('/api/activate-license')) {
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : {};
      const res = await invokeHandler(activateLicenseHandler, { method: 'POST', body: parsedBody });
      return new Response(JSON.stringify(res.body), {
        status: res.statusCode,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (urlStr.endsWith('/api/admin-portal')) {
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : {};
      const res = await invokeHandler(adminPortalHandler, { method: 'POST', body: parsedBody });
      return new Response(JSON.stringify(res.body), {
        status: res.statusCode,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (urlStr.endsWith('/api/cloud-sync')) {
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : {};
      const res = await invokeHandler(cloudSyncHandler, { method: 'POST', body: parsedBody });
      return new Response(JSON.stringify(res.body), {
        status: res.statusCode,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`Blocked real network call in test: ${urlStr}`);
  }) as typeof fetch;

  return () => {
    globalThis.fetch = prevFetch;
  };
}

function buildStagingSignedCode(planPrefix: 'IN26' | 'SK26' | 'SP26' | 'RS26' | 'RC26', seed: string): string {
  return generateStagingLicenseCode(planPrefix, seed);
}

async function createLicenseViaAdmin(params: {
  planType: 'regular_annual' | 'individu' | 'sekolah' | 'sekolah_pro' | 'reseller' | 'reseller_customer';
  customMaxSeats?: number;
  label: string;
  paymentRef?: string;
  expiresAt?: string;
}): Promise<string> {
  const res = await invokeHandler(adminPortalHandler, {
    body: {
      adminPin: TEST_ADMIN_PIN,
      action: 'create_license',
      label: params.label,
      planType: params.planType,
      ...(params.customMaxSeats ? { customMaxSeats: params.customMaxSeats } : {}),
      ...(params.expiresAt ? { expiresAt: params.expiresAt } : {}),
      ...(params.paymentRef ? { paymentRef: params.paymentRef } : {}),
      verifiedAmount: params.planType === 'reseller' ? 999000 : 149000,
    },
  });
  expect(res.statusCode).toBe(200);
  expect(Array.isArray(res.body.created)).toBe(true);
  return String(res.body.created[0]?.code || '');
}

describe('Task 14.5E — Workspace Retention Index, Ownership Tracking & Read-Only Dry-Run', () => {
  const savedEnv = { ...process.env };
  let sim: UpstashRetentionRedisSim;
  let restoreFetch: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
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

    sim = new UpstashRetentionRedisSim();
    restoreFetch = installSimulatorFetch(sim);
  });

  afterEach(() => {
    restoreFetch();
    vi.useRealTimers();
    process.env = { ...savedEnv };
  });

  it('1. Calculates retention deadline as exact expiresAt + 90 days in server UTC', () => {
    const exp1 = '2026-11-24T15:30:45.123Z';
    const deadlineMs1 = computeRetentionDeadlineMs(exp1);
    expect(deadlineMs1).toBe(Date.parse(exp1) + 90 * DAY_MS);
    expect(computeRetentionDeadlineIso(exp1)).toBe(
      new Date(Date.parse(exp1) + RETENTION_WINDOW_MS).toISOString()
    );

    // Leap-year crossing check (2028 has Feb 29)
    const expLeap = '2028-01-01T00:00:00.000Z';
    expect(computeRetentionDeadlineIso(expLeap)).toBe('2028-03-31T00:00:00.000Z');
    expect(computeRetentionDeadlineMs('')).toBeNull();
    expect(computeRetentionDeadlineMs('invalid-date')).toBeNull();
  });

  it('2. Active customer is indexed in cleanup_due:v1 with expiresAt + 90d and is never cleanup eligible', async () => {
    const code = await createLicenseViaAdmin({
      planType: 'regular_annual',
      label: 'Guru Aktif 145E',
      paymentRef: 'PAY-145E-ACTV-1',
    });

    const verifyRes = await invokeHandler(activateLicenseHandler, {
      body: {
        action: 'verify',
        licenseCode: code,
        deviceId: 'DEV-ACTV-01',
      },
    });
    expect(verifyRes.statusCode).toBe(200);
    expect(verifyRes.body.valid).toBe(true);
    expect(verifyRes.body.workspaceGeneration).toBe(1);

    const expectedDeadlineMs = Date.parse(verifyRes.body.expiresAt as string) + RETENTION_WINDOW_MS;
    expect(verifyRes.body.retentionDeadline).toBe(new Date(expectedDeadlineMs).toISOString());

    const zset = sim.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY);
    expect(zset?.get(code)).toBe(expectedDeadlineMs);

    const report = await runWorkspaceRetentionDryRun({
      nowMs: Date.now() + 30 * DAY_MS,
    });
    expect(report.readOnly).toBe(true);
    expect(report.dryRunOnly).toBe(true);
    expect(report.activeCount).toBe(1);
    expect(report.cleanupEligibleCount).toBe(0);
    expect(report.candidates[0]?.status).toBe('ACTIVE');
    expect(report.candidates[0]?.eligible).toBe(false);
  });

  it('3. Expired 30d, 80d, and 89d (89d 23h 59m 59.999s) stay in RETENTION and are not eligible', async () => {
    const code30 = buildStagingSignedCode('IN26', 'RET30DAY01');
    const code80 = buildStagingSignedCode('IN26', 'RET80DAY01');
    const code89 = buildStagingSignedCode('IN26', 'RET89DAY01');

    const baseExpiryIso = '2026-11-24T00:00:00.000Z';
    const baseExpiryMs = Date.parse(baseExpiryIso);
    const fixedDeadlines = [
      { code: code30, expMs: baseExpiryMs + 60 * DAY_MS }, // at +90d, expired 30d
      { code: code80, expMs: baseExpiryMs + 10 * DAY_MS }, // at +90d, expired 80d
      { code: code89, expMs: baseExpiryMs + 1 }, // at +90d, expired 89d 23h 59m 59.999s
    ];

    for (const item of fixedDeadlines) {
      const expIso = new Date(item.expMs).toISOString();
      const seat = {
        licenseCode: item.code,
        planType: 'individu',
        maxSeats: 2,
        devices: ['DEV-1'],
        usedSeats: 1,
        lifecycleState: 'active',
        workspaceGeneration: 1,
        workspaceCleanupState: 'active_or_retained',
        expiresAt: expIso,
      };
      sim.kv.set(`asesmerdeka:seats:v1:${item.code}`, JSON.stringify(seat));
      sim.kv.set(
        `asesmerdeka:sync:v1:${item.code}:MAIN`,
        JSON.stringify({ licenseCode: item.code, revision: 1, entries: { k: 'v' } })
      );
      sim.kv.set(
        buildWorkspaceOwnedKeysRedisKey(item.code, 1),
        JSON.stringify(
          applyOwnershipCommitInJs(null, {
            cleanLicenseCode: item.code,
            customerId: 'CUST-TEST',
            workspaceGeneration: 1,
            baseKey: `asesmerdeka:sync:v1:${item.code}:MAIN`,
            storageFormat: 'inline',
            revision: 1,
            updatedAt: baseExpiryIso,
            activeChunks: [],
          })
        )
      );
      await syncCleanupIndexInRedis(
        { url: MOCK_REDIS_URL, token: MOCK_REDIS_TOKEN, configured: true },
        { action: 'ZADD', member: item.code, scoreMs: item.expMs + RETENTION_WINDOW_MS }
      );
    }
    sim.kv.set(
      REGISTRY_REDIS_KEY,
      JSON.stringify(fixedDeadlines.map((i) => ({ code: i.code, planType: 'individu', expiresAt: new Date(i.expMs).toISOString() })))
    );

    const checkNowMs = baseExpiryMs + 90 * DAY_MS;
    const report = await runWorkspaceRetentionDryRun({
      nowMs: checkNowMs,
      candidateCodes: fixedDeadlines.map((i) => i.code),
    });

    expect(report.scannedCount).toBe(3);
    expect(report.retentionCount).toBe(3);
    expect(report.cleanupEligibleCount).toBe(0);
    expect(report.candidates.every((c: { status: string; eligible: boolean }) => c.status === 'RETENTION' && !c.eligible)).toBe(true);
  });

  it('4. Expired exact 90 days becomes CLEANUP_ELIGIBLE with reclaimable byte estimation and zero deletion', async () => {
    const codeExact = buildStagingSignedCode('IN26', 'ELIG90EX01');
    const expIso = '2026-11-24T00:00:00.000Z';
    const deadlineMs = Date.parse(expIso) + RETENTION_WINDOW_MS;

    const baseKey = `asesmerdeka:sync:v1:${codeExact}:MAIN`;
    const workspaceRaw = JSON.stringify({
      licenseCode: codeExact,
      revision: 2,
      updatedAt: expIso,
      entries: { asesmerdeka_school_profile_v1: { namaSekolah: 'SDN Uji 90 Hari' } },
    });
    sim.kv.set(
      `asesmerdeka:seats:v1:${codeExact}`,
      JSON.stringify({
        licenseCode: codeExact,
        planType: 'individu',
        maxSeats: 2,
        devices: ['DEV-1'],
        usedSeats: 1,
        lifecycleState: 'active',
        workspaceGeneration: 1,
        workspaceCleanupState: 'active_or_retained',
        expiresAt: expIso,
      })
    );
    sim.kv.set(baseKey, workspaceRaw);
    const ownedKey = buildWorkspaceOwnedKeysRedisKey(codeExact, 1);
    const ownedDoc = applyOwnershipCommitInJs(null, {
      cleanLicenseCode: codeExact,
      customerId: 'CUST-ELIG90',
      workspaceGeneration: 1,
      baseKey,
      storageFormat: 'inline',
      revision: 2,
      updatedAt: expIso,
      activeChunks: [],
    });
    const ownedRaw = JSON.stringify(ownedDoc);
    sim.kv.set(ownedKey, ownedRaw);
    await syncCleanupIndexInRedis(
      { url: MOCK_REDIS_URL, token: MOCK_REDIS_TOKEN, configured: true },
      { action: 'ZADD', member: codeExact, scoreMs: deadlineMs }
    );

    const kvCountBefore = sim.kv.size;
    const reportExact = await runWorkspaceRetentionDryRun({ nowMs: deadlineMs });
    expect(reportExact.cleanupEligibleCount).toBe(1);
    expect(reportExact.candidates[0]?.status).toBe('CLEANUP_ELIGIBLE');
    expect(reportExact.candidates[0]?.eligible).toBe(true);
    expect(reportExact.estimatedReclaimableBytes).toBe(
      Buffer.byteLength(workspaceRaw, 'utf8') + Buffer.byteLength(ownedRaw, 'utf8')
    );
    expect(sim.kv.size).toBe(kvCountBefore);
    expect(sim.kv.has(baseKey)).toBe(true);
  });

  it('5. Renewed customer (direct & reseller, before cleanup and after cleanup) is excluded from cleanup and tracks generation cleanly', async () => {
    // 5A: Reseller activation + provision customer + renew during 90d retention preserves Gen 1
    const resellerAct = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'activate_reseller',
        label: 'Reseller Mitra 145E',
        paymentRef: 'PAY-RS26-145E-01',
        verifiedAmount: 999000,
      },
    });
    expect(resellerAct.statusCode).toBe(200);
    const resellerId = resellerAct.body.reseller.resellerId as string;

    const provCust = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'provision_reseller_customer',
        resellerId,
        label: 'Pelanggan Reseller 145E',
        count: 1,
      },
    });
    expect(provCust.statusCode).toBe(200);
    const custCode = provCust.body.created[0].code as string;

    const claimCust = await invokeHandler(activateLicenseHandler, {
      body: {
        action: 'verify',
        licenseCode: custCode,
        deviceId: 'DEV-RC-145E-1',
      },
    });
    expect(claimCust.statusCode).toBe(200);
    const origDeadlineMs = Date.parse(claimCust.body.retentionDeadline as string);

    // Advance 395 days (30 days into 90-day retention) -> still RETENTION
    vi.setSystemTime(Date.now() + 395 * DAY_MS);
    const midRetentionReport = await runWorkspaceRetentionDryRun({
      nowMs: Date.now(),
      candidateCodes: [custCode],
    });
    expect(midRetentionReport.retentionCount).toBe(1);
    expect(midRetentionReport.cleanupEligibleCount).toBe(0);

    // Renew via reseller during retention -> Gen stays 1, index advances to newExpiresAt + 90d
    const renewCust = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        resellerId,
        licenseCode: custCode,
        renewalRef: 'REN-RC-145E-01',
        reason: 'Perpanjangan pelanggan dalam masa retensi 90 hari',
      },
    });
    expect(renewCust.statusCode).toBe(200);
    expect(renewCust.body.workspaceGeneration).toBe(1);
    const newDeadlineMs = Date.parse(renewCust.body.retentionDeadline as string);
    expect(newDeadlineMs).toBeGreaterThan(origDeadlineMs + 300 * DAY_MS);
    expect(sim.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY)?.get(custCode)).toBe(newDeadlineMs);

    // Even if we evaluate slightly past old deadline, renewed customer is excluded from cleanup!
    const afterOrigDeadlineReport = await runWorkspaceRetentionDryRun({
      nowMs: origDeadlineMs + 5 * DAY_MS,
      candidateCodes: [custCode],
    });
    expect(afterOrigDeadlineReport.cleanupEligibleCount).toBe(0);
    expect(afterOrigDeadlineReport.activeCount).toBe(1);
    expect(afterOrigDeadlineReport.renewedExcludedCount).toBe(1);

    // 5B: Customer already cleaned -> direct renew_license increments workspaceGeneration to 2 & classifies REACTIVATED
    const cleanedCode = await createLicenseViaAdmin({
      planType: 'regular_annual',
      label: 'Guru Renew Post-Clean',
      paymentRef: 'PAY-CLNREN-145E',
    });
    const cleanedSeatKey = `asesmerdeka:seats:v1:${cleanedCode}`;
    sim.kv.set(
      cleanedSeatKey,
      JSON.stringify({
        licenseCode: cleanedCode,
        customerId: 'CUST-CLNREN-1',
        planType: 'individu',
        maxSeats: 2,
        devices: ['DEV-OLD'],
        usedSeats: 1,
        workspaceGeneration: 1,
        workspaceCleanupState: 'cleaned',
        lastCleanedGeneration: 1,
        expiresAt: '2026-01-01T00:00:00.000Z',
        lifecycleState: 'active',
      })
    );
    const postCleanRenew = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_license',
        licenseCode: cleanedCode,
      },
    });
    expect(postCleanRenew.statusCode).toBe(200);
    expect(postCleanRenew.body.workspaceGeneration).toBe(2);
    expect(postCleanRenew.body.workspaceCleanupState).toBe('active_or_retained');

    const reactivatedReport = await runWorkspaceRetentionDryRun({
      nowMs: Date.now() + 10 * DAY_MS,
      candidateCodes: [cleanedCode],
    });
    expect(reactivatedReport.activeCount).toBe(1);
    expect(reactivatedReport.cleanupEligibleCount).toBe(0);
    expect(reactivatedReport.candidates[0]?.status).toBe('REACTIVATED');
    expect(reactivatedReport.candidates[0]?.workspaceGeneration).toBe(2);

    // Gen 2 Cloud Sync key isolates from Gen 1
    sim.kv.set(
      `asesmerdeka:sync:v1:${cleanedCode}:MAIN`,
      JSON.stringify({ licenseCode: cleanedCode, revision: 9, entries: { gen1: true } })
    );
    const pushGen2 = await invokeHandler(cloudSyncHandler, {
      body: {
        action: 'push',
        licenseCode: cleanedCode,
        deviceId: 'DEV-OLD',
        workspaceGeneration: 2,
        entries: { gen2_fresh: true },
      },
    });
    expect(pushGen2.statusCode).toBe(200);
    expect(pushGen2.body.workspaceGeneration).toBe(2);
    expect(sim.kv.has(`asesmerdeka:sync:v1:${cleanedCode}:gen_2:MAIN`)).toBe(true);
    expect(sim.kv.has(buildWorkspaceOwnedKeysRedisKey(cleanedCode, 2))).toBe(true);
    expect(JSON.parse(sim.kv.get(`asesmerdeka:sync:v1:${cleanedCode}:MAIN`)!).entries.gen1).toBe(true);
  });

  it('6. Reseller entitlement (RS26, active or suspended) is never indexed and always RESELLER_EXCLUDED while customers stay independent', async () => {
    const rsRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'activate_reseller',
        label: 'Reseller Bebas Cleanup',
        paymentRef: 'PAY-RS-EXCL-145E',
        verifiedAmount: 999000,
      },
    });
    expect(rsRes.statusCode).toBe(200);
    const resellerCode = rsRes.body.reseller.code as string;
    const resellerId = rsRes.body.reseller.resellerId as string;

    const custProv = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'provision_reseller_customer',
        resellerId,
        label: 'Pelanggan Reseller Terpisah',
        count: 1,
      },
    });
    const custCode = custProv.body.created[0].code as string;
    await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: custCode, deviceId: 'DEV-RC-IND-1' },
    });
    const custDeadlineBefore = sim.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY)?.get(custCode);

    await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: resellerCode, deviceId: 'DEV-RS-MASTER-1' },
    });
    await invokeHandler(adminPortalHandler, {
      body: { adminPin: TEST_ADMIN_PIN, action: 'suspend_reseller', licenseCode: resellerCode },
    });

    // Even if someone manually tries to insert RS26 into ZSET, syncCleanupIndexInRedis issues ZREM!
    await syncCleanupIndexInRedis(
      { url: MOCK_REDIS_URL, token: MOCK_REDIS_TOKEN, configured: true },
      {
        action: 'ZREM',
        member: resellerCode,
        scoreMs: null,
      }
    );
    expect(sim.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY)?.has(resellerCode)).toBeFalsy();
    expect(sim.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY)?.get(custCode)).toBe(custDeadlineBefore);

    const dryRunRes = await runWorkspaceRetentionDryRun({
      nowMs: Date.now() + 900 * DAY_MS,
      candidateCodes: [resellerCode],
    });
    expect(dryRunRes.resellerExcludedCount).toBe(1);
    expect(dryRunRes.cleanupEligibleCount).toBe(0);
    expect(dryRunRes.candidates[0]?.status).toBe('RESELLER_EXCLUDED');
  });

  it('7. School (:guru_<NAMESPACE>) workspaces (SK26/SP26 + disabled seat) follow parent expiry and isolate other schools', async () => {
    const schoolA = await createLicenseViaAdmin({
      planType: 'sekolah',
      label: 'SDN Nusantara A',
      paymentRef: 'PAY-SCHA-145E',
      expiresAt: '2027-01-01T00:00:00.000Z',
    });
    const schoolB = await createLicenseViaAdmin({
      planType: 'sekolah_pro',
      label: 'SMP Mandiri B',
      paymentRef: 'PAY-SCHB-145E',
      expiresAt: '2027-11-24T00:00:00.000Z',
    });

    const actA1 = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: schoolA, deviceId: 'DEV-BUDI-1', teacherPin: 'BUDI:1234' },
    });
    const actA2 = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: schoolA, deviceId: 'DEV-SITI-1', teacherPin: 'SITI:5678' },
    });
    const actB1 = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: schoolB, deviceId: 'DEV-ANDI-1', teacherPin: 'ANDI:9999' },
    });
    expect(actA1.statusCode).toBe(200);
    expect(actA2.statusCode).toBe(200);
    expect(actB1.statusCode).toBe(200);

    // Push workspaces for BUDI, SITI, and School B ANDI
    const pushBudi = await invokeHandler(cloudSyncHandler, {
      body: {
        action: 'push',
        licenseCode: schoolA,
        teacherPin: 'BUDI:1234',
        deviceId: 'DEV-BUDI-1',
        entries: { asesmerdeka_school_profile_v1: { namaGuru: 'Budi' } },
      },
    });
    const pushSiti = await invokeHandler(cloudSyncHandler, {
      body: {
        action: 'push',
        licenseCode: schoolA,
        teacherPin: 'SITI:5678',
        deviceId: 'DEV-SITI-1',
        entries: { asesmerdeka_school_profile_v1: { namaGuru: 'Siti' } },
      },
    });
    const pushAndi = await invokeHandler(cloudSyncHandler, {
      body: {
        action: 'push',
        licenseCode: schoolB,
        teacherPin: 'ANDI:9999',
        deviceId: 'DEV-ANDI-1',
        entries: { asesmerdeka_school_profile_v1: { namaGuru: 'Andi Sekolah B' } },
      },
    });
    expect(pushBudi.statusCode).toBe(200);
    expect(pushSiti.statusCode).toBe(200);
    expect(pushAndi.statusCode).toBe(200);

    // Disable SITI teacher seat — workspace remains owned by School A until parent deadline
    const seatA = JSON.parse(sim.kv.get(`asesmerdeka:seats:v1:${schoolA}`)!);
    seatA.teacherSeats.SITI.status = 'disabled';
    seatA.expiresAt = '2027-01-01T00:00:00.000Z';
    sim.kv.set(`asesmerdeka:seats:v1:${schoolA}`, JSON.stringify(seatA));

    // Advance clock 120d past School A expiry (2027-01-01 + 90d = 2027-04-01) while School B (2027-11-24) remains ACTIVE
    const report = await runWorkspaceRetentionDryRun({
      nowMs: Date.parse('2027-05-01T00:00:00.000Z'),
      candidateCodes: [schoolA, schoolB],
    });
    expect(report.scannedCount).toBe(2);
    expect(report.cleanupEligibleCount).toBe(1);
    expect(report.activeCount).toBe(1);

    const sumA = report.candidates.find((c: { maskedCode: string }) => c.maskedCode.includes('SK26'));
    const sumB = report.candidates.find((c: { maskedCode: string }) => c.maskedCode.includes('SP26'));
    expect(sumA?.status).toBe('CLEANUP_ELIGIBLE');
    expect(sumB?.status).toBe('ACTIVE');

    const ownedA = JSON.parse(sim.kv.get(buildWorkspaceOwnedKeysRedisKey(schoolA, 1))!);
    expect(Object.keys(ownedA.baseKeys)).toContain(`asesmerdeka:sync:v1:${schoolA}:guru_BUDI`);
    expect(Object.keys(ownedA.baseKeys)).toContain(`asesmerdeka:sync:v1:${schoolA}:guru_SITI`);
    expect(Object.keys(ownedA.baseKeys).some((k) => k.includes(schoolB))).toBe(false);
  });

  it('8. Shared Curriculum keys (asesmerdeka:shared:*) are strictly excluded from owned_keys, ZSET, and dry-run', async () => {
    const code = buildStagingSignedCode('IN26', 'SHREXCL145');
    expect(isValidOwnedWorkspaceKey('asesmerdeka:shared:curriculum:v1:abc', code, 1)).toBe(false);
    expect(isValidOwnedWorkspaceKey(`asesmerdeka:seats:v1:${code}`, code, 1)).toBe(false);
    expect(isValidOwnedWorkspaceKey(`asesmerdeka:sync:v1:${code}:MAIN`, code, 1)).toBe(true);

    sim.kv.set('asesmerdeka:shared:curriculum:v1:index', JSON.stringify([{ id: 'mod-shared-1' }]));
    const sharedBefore = sim.kv.get('asesmerdeka:shared:curriculum:v1:index');

    const dryRun = await runWorkspaceRetentionDryRun({
      nowMs: Date.now() + 500 * DAY_MS,
      candidateCodes: ['asesmerdeka:shared:curriculum:v1:index', code],
    });
    expect(dryRun.sharedCurriculumExcludedCount).toBe(1);
    expect(dryRun.cleanupEligibleCount).toBe(0);
    expect(sim.kv.get('asesmerdeka:shared:curriculum:v1:index')).toBe(sharedBefore);
  });

  it('9. Detects previous-revision and pending-write orphan chunks with accurate byte estimates and ZERO chunk deletion', async () => {
    const code = await createLicenseViaAdmin({
      planType: 'regular_annual',
      label: 'Guru Chunk Besar',
      paymentRef: 'PAY-ORPHAN-145E',
    });
    await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: code, deviceId: 'DEV-ORPHAN-1' },
    });

    // Push large workspace (>700KB uncompressed > MAX_INLINE_RECORD_BYTES 600KB -> chunked_v1)
    const bigText1 = 'Materi Pembelajaran Revisi Satu '.repeat(25_000);
    const push1 = await invokeHandler(cloudSyncHandler, {
      body: {
        action: 'push',
        licenseCode: code,
        deviceId: 'DEV-ORPHAN-1',
        baseRevision: null,
        requestId: 'req-orphan-rev1',
        entries: { asesmerdeka_modul_v2__big1: { content: bigText1, unique: 1 } },
      },
    });
    expect(push1.statusCode).toBe(200);

    // Overwrite with different large payload (revision 2) -> rev 1 chunks become previousRevisionChunks
    const bigText2 = 'Materi Pembelajaran Revisi Kedua  '.repeat(25_000);
    const push2 = await invokeHandler(cloudSyncHandler, {
      body: {
        action: 'push',
        licenseCode: code,
        deviceId: 'DEV-ORPHAN-1',
        baseRevision: 1,
        requestId: 'req-orphan-rev2',
        entries: { asesmerdeka_modul_v2__big2: { content: bigText2, unique: 2 } },
      },
    });
    expect(push2.statusCode).toBe(200);

    // Simulate failed mid-write (pending_write chunk written to Redis before stale CAS conflict)
    const baseKey = `asesmerdeka:sync:v1:${code}:MAIN`;
    const partialChunkKey = `${baseKey}:chk:deadbeef12345678`;
    const partialPayload = JSON.stringify({ data: 'ABORTED_CHUNK_DATA_123456' });
    sim.kv.set(partialChunkKey, partialPayload);
    const ownedKey = buildWorkspaceOwnedKeysRedisKey(code, 1);
    sim.kv.set(
      ownedKey,
      JSON.stringify(
        applyPendingChunksInJs(sim.kv.get(ownedKey) || null, {
          cleanLicenseCode: code,
          customerId: 'CUST-ORPHAN',
          workspaceGeneration: 1,
          baseKey,
          pendingRequestId: 'req-aborted-midwrite',
          updatedAt: '2026-11-24T01:00:00.000Z',
          candidateChunks: [
            {
              key: partialChunkKey,
              hash: 'deadbeef123456789999',
              uncompressedBytes: Buffer.byteLength(partialPayload, 'utf8'),
              envelopeBytes: Buffer.byteLength(partialPayload, 'utf8'),
            },
          ],
        })
      )
    );

    const reader = createReadOnlyRetentionClient();
    const seat = await reader.getSeat(code);
    const orphanReport = await detectWorkspaceOrphanChunks({
      cleanCode: code,
      workspaceGeneration: 1,
      seatRecord: seat,
      reader,
    });

    expect(orphanReport.currentReferencedChunks.length).toBeGreaterThanOrEqual(1);
    expect(orphanReport.previousRevisionChunks.length).toBeGreaterThanOrEqual(1);
    expect(orphanReport.partiallyWrittenChunks.length).toBe(1);
    expect(orphanReport.unreferencedOrphanChunks.length).toBe(
      orphanReport.previousRevisionChunks.length + orphanReport.partiallyWrittenChunks.length
    );
    expect(orphanReport.estimatedOrphanBytes).toBeGreaterThan(0);

    // Assert NO chunk was deleted after orphan scan or dry-run
    const dryRun = await runWorkspaceRetentionDryRun({
      nowMs: Date.now() + 10 * DAY_MS,
      candidateCodes: [code],
    });
    expect(dryRun.orphanChunkCount).toBe(orphanReport.unreferencedOrphanChunks.length);
    for (const orphan of orphanReport.unreferencedOrphanChunks) {
      expect(sim.kv.has(orphan.key)).toBe(true);
    }
  });

  it('10. Dry-run & Admin HTTP endpoints never call Redis DEL/UNLINK, enforce Admin PIN & batchLimit<=25, and sanitize output', async () => {
    const code = await createLicenseViaAdmin({
      planType: 'regular_annual',
      label: 'Nama PII Guru Rahasia',
      paymentRef: 'PAY-DRYHTTP-145E',
    });
    await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: code, deviceId: 'DEV-DRY-1' },
    });

    // Reject unauthorized PIN
    const unauth = await invokeHandler(adminPortalHandler, {
      body: { adminPin: 'WRONG_PIN', action: 'run_workspace_retention_dry_run' },
    });
    expect([401, 403]).toContain(unauth.statusCode);

    // Direct dry-run & backfill calls must issue ZERO DEL/UNLINK/SET/EVAL commands
    sim.commands.length = 0;
    const directDryRun = await runWorkspaceRetentionDryRun({ batchLimit: 999 });
    expect(directDryRun.readOnly).toBe(true);
    expect(directDryRun.batchLimit).toBe(25);
    const directBackfill = await simulateWorkspaceRetentionBackfill({ maxScanLimit: 25 });
    expect(directBackfill.readOnly).toBe(true);
    expect(
      sim.commands.filter((c) => ['DEL', 'UNLINK', 'SET', 'EVAL'].includes(c.op))
    ).toHaveLength(0);

    // Reset command log right before executing Dry-Run & Backfill HTTP actions
    sim.commands.length = 0;

    const httpDryRun = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'run_workspace_retention_dry_run',
        batchLimit: 999,
      },
    });
    expect(httpDryRun.statusCode).toBe(200);
    expect(httpDryRun.body.readOnly).toBe(true);
    expect(httpDryRun.body.dryRunOnly).toBe(true);
    expect(httpDryRun.body.batchLimit).toBe(25);

    const httpBackfill = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'simulate_workspace_retention_backfill',
        maxScanLimit: 25,
      },
    });
    expect(httpBackfill.statusCode).toBe(200);
    expect(httpBackfill.body.readOnly).toBe(true);
    expect(httpBackfill.body.mutated).toBe(false);

    // Strictly ZERO DEL/UNLINK/SET/EVAL on any workspace, chunk, seat, shared curriculum, or retention key
    // (clearAdminFailedAttempts only clears ephemeral asesmerdeka:admin:rl:* key on PIN login)
    const nonRateLimitWriteOrDeleteOps = sim.commands.filter(
      (c) =>
        ['DEL', 'UNLINK', 'SET', 'EVAL'].includes(c.op) &&
        !c.key.startsWith('asesmerdeka:admin:rl:')
    );
    expect(nonRateLimitWriteOrDeleteOps).toHaveLength(0);

    // HTTP response masks codes and exposes zero raw Redis keys or PII
    const jsonText = JSON.stringify(httpDryRun.body);
    expect(jsonText).not.toContain(code);
    expect(jsonText).not.toContain('asesmerdeka:sync:');
    expect(jsonText).not.toContain('asesmerdeka:seats:');
    expect(jsonText).not.toContain('Nama PII Guru Rahasia');
    expect(httpDryRun.body.candidates[0]?.maskedCode).toContain('****');

    // Static guard: workspaceRetention.js must contain zero DEL or UNLINK commands
    const retentionSource = fs.readFileSync(
      path.resolve(process.cwd(), 'api/_lib/workspaceRetention.js'),
      'utf8'
    );
    expect(retentionSource).not.toMatch(/\b(DEL|UNLINK)\b/);

    // Direct sanitizeDryRunReportForHttp check strips raw cleanLicenseCode
    const sanitized = sanitizeDryRunReportForHttp({
      batchLimit: 10,
      scannedCount: 1,
      candidates: [{ cleanLicenseCode: code, maskedCode: 'ASM-STG2-IN26-****-ABCD', status: 'ACTIVE', eligible: false }],
    });
    expect(JSON.stringify(sanitized)).not.toContain(code);
  });

  it('11. Missing ownership metadata (no owned_keys for >=90d expired workspace) fail-safes to NEEDS_MANUAL_REVIEW', async () => {
    const code = buildStagingSignedCode('IN26', 'MISSOWN145');
    const expIso = '2026-01-01T00:00:00.000Z';
    sim.kv.set(
      `asesmerdeka:seats:v1:${code}`,
      JSON.stringify({
        licenseCode: code,
        planType: 'individu',
        maxSeats: 2,
        devices: ['DEV-OLD'],
        usedSeats: 1,
        workspaceGeneration: 1,
        workspaceCleanupState: 'active_or_retained',
        expiresAt: expIso,
      })
    );
    sim.kv.set(
      `asesmerdeka:sync:v1:${code}:MAIN`,
      JSON.stringify({ licenseCode: code, revision: 1, entries: { data: 1 } })
    );

    const dryRun = await runWorkspaceRetentionDryRun({
      nowMs: Date.parse('2026-06-01T00:00:00.000Z'),
      candidateCodes: [code],
    });
    expect(dryRun.missingMetadataCount).toBe(1);
    expect(dryRun.needsManualReviewCount).toBe(1);
    expect(dryRun.cleanupEligibleCount).toBe(0);
    expect(dryRun.candidates[0]?.status).toBe('NEEDS_MANUAL_REVIEW');
  });

  it('12. Duplicate index updates and duplicate candidate entries remain strictly idempotent', async () => {
    const code = await createLicenseViaAdmin({
      planType: 'regular_annual',
      label: 'Guru Idempoten',
      paymentRef: 'PAY-IDEMP-145E',
    });

    await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: code, deviceId: 'DEV-IDEMP-1' },
    });
    const firstVerify = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: code, deviceId: 'DEV-IDEMP-1' },
    });
    const deadlineMs = Date.parse(firstVerify.body.retentionDeadline as string);

    // Repeated index syncs never duplicate ZSET member
    await syncCleanupIndexInRedis(
      { url: MOCK_REDIS_URL, token: MOCK_REDIS_TOKEN, configured: true },
      { action: 'ZADD', member: code, scoreMs: deadlineMs }
    );
    await syncCleanupIndexInRedis(
      { url: MOCK_REDIS_URL, token: MOCK_REDIS_TOKEN, configured: true },
      { action: 'ZADD', member: code, scoreMs: deadlineMs }
    );

    const zset = sim.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY)!;
    expect(Array.from(zset.keys()).filter((k) => k === code)).toHaveLength(1);

    const dryRun = await runWorkspaceRetentionDryRun({
      nowMs: deadlineMs - DAY_MS,
      candidateCodes: [code, code, code],
    });
    expect(dryRun.scannedCount).toBe(1);
    expect(dryRun.candidates).toHaveLength(1);
  });

  it('13. Partial or ambiguous metadata fail-safes to NEEDS_MANUAL_REVIEW with cleanupEligibleCount=0', async () => {
    const missingExpiryCode = buildStagingSignedCode('IN26', 'AMBIGEXP14');
    const mismatchOwnerCode = buildStagingSignedCode('IN26', 'AMBIGOWN14');
    const missingChunkCode = buildStagingSignedCode('IN26', 'AMBIGCHK14');
    const schoolLegacyCode = buildStagingSignedCode('SK26', 'AMBIGSCH14');

    const oldExp = '2026-01-01T00:00:00.000Z';

    // A. Missing expiresAt
    sim.kv.set(
      `asesmerdeka:seats:v1:${missingExpiryCode}`,
      JSON.stringify({ licenseCode: missingExpiryCode, maxSeats: 2, usedSeats: 1, devices: ['D1'] })
    );

    // B. Mismatched workspaceRecord.licenseCode
    sim.kv.set(
      `asesmerdeka:seats:v1:${mismatchOwnerCode}`,
      JSON.stringify({ licenseCode: mismatchOwnerCode, maxSeats: 2, usedSeats: 1, expiresAt: oldExp })
    );
    sim.kv.set(
      `asesmerdeka:sync:v1:${mismatchOwnerCode}:MAIN`,
      JSON.stringify({ licenseCode: 'ASM-STG2-IN26-OTHER-FFFF', revision: 1, entries: {} })
    );
    sim.kv.set(
      buildWorkspaceOwnedKeysRedisKey(mismatchOwnerCode, 1),
      JSON.stringify(
        applyOwnershipCommitInJs(null, {
          cleanLicenseCode: mismatchOwnerCode,
          customerId: 'CUST-MISM',
          workspaceGeneration: 1,
          baseKey: `asesmerdeka:sync:v1:${mismatchOwnerCode}:MAIN`,
          storageFormat: 'inline',
          revision: 1,
          updatedAt: oldExp,
          activeChunks: [],
        })
      )
    );

    // C. Missing active chunk referenced by chunkRefs
    sim.kv.set(
      `asesmerdeka:seats:v1:${missingChunkCode}`,
      JSON.stringify({ licenseCode: missingChunkCode, maxSeats: 2, usedSeats: 1, expiresAt: oldExp })
    );
    const missingBase = `asesmerdeka:sync:v1:${missingChunkCode}:MAIN`;
    sim.kv.set(
      missingBase,
      JSON.stringify({
        licenseCode: missingChunkCode,
        revision: 1,
        storageFormat: 'chunked_v1',
        chunkRefs: [{ index: 0, hash: '1234567890abcdef1234567890abcdef' }],
      })
    );
    sim.kv.set(
      buildWorkspaceOwnedKeysRedisKey(missingChunkCode, 1),
      JSON.stringify(
        applyOwnershipCommitInJs(null, {
          cleanLicenseCode: missingChunkCode,
          customerId: 'CUST-MCHK',
          workspaceGeneration: 1,
          baseKey: missingBase,
          storageFormat: 'chunked_v1',
          revision: 1,
          updatedAt: oldExp,
          activeChunks: [{ key: `${missingBase}:chk:1234567890abcdef`, hash: '1234567890abcdef1234567890abcdef', uncompressedBytes: 100, envelopeBytes: 120 }],
        })
      )
    );

    // D. Legacy school license with devices array but missing teacherSeats map
    sim.kv.set(
      `asesmerdeka:seats:v1:${schoolLegacyCode}`,
      JSON.stringify({
        licenseCode: schoolLegacyCode,
        planType: 'sekolah',
        maxSeats: 25,
        devices: ['LEGACY-DEV-1'],
        expiresAt: oldExp,
      })
    );

    const dryRun = await runWorkspaceRetentionDryRun({
      nowMs: Date.parse('2026-06-01T00:00:00.000Z'),
      candidateCodes: [missingExpiryCode, mismatchOwnerCode, missingChunkCode, schoolLegacyCode],
    });
    expect(dryRun.scannedCount).toBe(4);
    expect(dryRun.cleanupEligibleCount).toBe(0);
    expect(dryRun.needsManualReviewCount).toBe(4);
    expect(dryRun.candidates.every((c: { status: string; eligible: boolean }) => c.status === 'NEEDS_MANUAL_REVIEW' && !c.eligible)).toBe(true);
  });

  it('14. Rejects stale workspaceGeneration (409 WORKSPACE_GENERATION_MISMATCH) without 3-way merge or deleting localStorage', async () => {
    const code = await createLicenseViaAdmin({
      planType: 'regular_annual',
      label: 'Guru Beda Generasi',
      paymentRef: 'PAY-GENMISM-145E',
    });

    // Activate client on local browser (defaults to workspaceGeneration = 1)
    localStorage.setItem('asesmerdeka_device_id', 'DEV-GEN-CLIENT-1');
    const clientVerify = await licenseManager.verifyLicenseOnline(code, 'DEV-GEN-CLIENT-1');
    expect(clientVerify.valid).toBe(true);
    const clientAct = licenseManager.activateLicense(code, {
      expiresAt: clientVerify.expiresAt || undefined,
    });
    expect(clientAct.success).toBe(true);
    expect(getLocalWorkspaceGeneration(code)).toBe(1);

    // Save valuable academic local data
    const profile: SchoolProfile = {
      schoolId: 'sch_gen_145e',
      instansiDinas: 'Dinas Pendidikan Uji',
      namaSekolah: 'SDN Pelita Harapan',
      alamatSekolah: 'Jl. Merdeka No. 1',
      jenjang: 'SD/MI',
      kelasUtama: '4',
      rombelAktif: '4A',
      daftarRombel: ['4A'],
      mataPelajaranUtama: 'Matematika',
      namaGuru: 'Ibu Sari',
      nipGuru: '19880101',
      namaKepalaSekolah: 'Kepala Sekolah Uji',
      nipKepalaSekolah: '19750101',
      kotaSekolah: 'Bandung',
      semester: '1 (Ganjil)',
      tahunAjaran: '2026/2027',
      tampilkanTandaTangan: true,
      pakaiFormatKopSekolah: true,
    };
    saveSchoolProfile(profile);
    const basePlan = getSemesterCurriculumPlan(
      profile.mataPelajaranUtama,
      jenjangToDefaultFase(profile.jenjang, profile.kelasUtama),
      profile.kelasUtama,
      profile.semester,
      profile
    );
    saveCustomTPList(
      profile.mataPelajaranUtama,
      profile.kelasUtama,
      profile.semester,
      basePlan.tpList.slice(0, 1).map((tp) => ({
        ...tp,
        id: 'tp_gen1_1',
        materiPokok: 'Pecahan Senilai Gen 1',
      })),
      profile
    );
    saveTeacherSyncPin('SARI');
    const localBefore = collectWorkspaceSyncEntries();
    expect(Object.keys(localBefore).length).toBeGreaterThanOrEqual(2);

    // Server advances to workspaceGeneration = 2 (e.g., reactivated after 90-day cleanup)
    const seat = JSON.parse(sim.kv.get(`asesmerdeka:seats:v1:${code}`)!);
    seat.workspaceGeneration = 2;
    seat.workspaceCleanupState = 'active_or_retained';
    sim.kv.set(`asesmerdeka:seats:v1:${code}`, JSON.stringify(seat));

    // Attempt stale Gen 1 push -> rejected with 409 WORKSPACE_GENERATION_MISMATCH, NOT 3-way merge
    const stalePush = await pushWorkspaceToCloud(code);
    expect(stalePush.ok).toBe(false);
    expect(stalePush.statusCode).toBe(409);
    expect(stalePush.conflict).toBe(false);
    expect(stalePush.generationMismatch).toBe(true);
    expect(stalePush.serverWorkspaceGeneration).toBe(2);
    expect(stalePush.clientWorkspaceGeneration).toBe(1);
    expect(stalePush.backupWarningRequired).toBe(true);
    expect(getPendingCloudConflict()).toBeNull();
    expect(collectWorkspaceSyncEntries()).toEqual(localBefore);

    // Even subsequent auto-sync after another local edit stays suppressed until confirmed!
    const staleAutoPush = await pushWorkspaceToCloud(code, undefined, {
      isAutoSync: true,
      entriesOverride: { ...localBefore, extra_local_note: 'Offline edit' },
    });
    expect(staleAutoPush.ok).toBe(false);
    expect(staleAutoPush.generationMismatch).toBe(true);
    expect(staleAutoPush.backupWarningRequired).toBe(true);

    // Attempt stale Gen 1 pull -> also blocked safely without overwriting local data
    const stalePull = await pullWorkspaceFromCloud(code);
    expect(stalePull.ok).toBe(false);
    expect(stalePull.statusCode).toBe(409);
    expect(stalePull.generationMismatch).toBe(true);
    expect(collectWorkspaceSyncEntries()).toEqual(localBefore);

    // Detection helper & explicit confirmation gate
    const mismatchInfo = detectWorkspaceGenerationMismatch(code, 2);
    expect(mismatchInfo.mismatch).toBe(true);
    expect(mismatchInfo.hasLocalWorkspaceData).toBe(true);
    expect(mismatchInfo.backupWarningRequired).toBe(true);

    const rejectedInit = initializeNewClientWorkspaceGeneration({
      licenseCode: code,
      targetGeneration: 2,
      userConfirmedNewWorkspace: true,
      backupAcknowledged: false,
    });
    expect(rejectedInit.ok).toBe(false);
    expect(getLocalWorkspaceGeneration(code)).toBe(1);

    const confirmedInit = initializeNewClientWorkspaceGeneration({
      licenseCode: code,
      targetGeneration: 2,
      userConfirmedNewWorkspace: true,
      backupAcknowledged: true,
    });
    expect(confirmedInit.ok).toBe(true);
    expect(confirmedInit.workspaceGeneration).toBe(2);
    expect(getLocalWorkspaceGeneration(code)).toBe(2);
    expect(collectWorkspaceSyncEntries()).toEqual(localBefore);
    expect(getPreConflictBackup()?.reason).toBe('pre_resolution');

    // Now push succeeds cleanly to :gen_2: namespace without ever deleting local data
    const freshGen2Push = await pushWorkspaceToCloud(code);
    expect(freshGen2Push.ok).toBe(true);
    expect(freshGen2Push.workspaceGeneration).toBe(2);
    expect(sim.kv.has(`asesmerdeka:sync:v1:${code}:gen_2:MAIN`)).toBe(true);
  });

  it('15. Production isolation: no Vercel Cron enabled and backfill simulation blocks live Production runtime and performs zero writes', async () => {
    const vercelConfig = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8')
    ) as { crons?: unknown[] };
    expect(vercelConfig.crons).toBeUndefined();

    // Production runtime refuses backfill simulation
    process.env.VERCEL_ENV = 'production';
    delete process.env.VERCEL_GIT_COMMIT_REF;
    await expect(simulateWorkspaceRetentionBackfill()).rejects.toMatchObject({
      statusCode: 403,
      reason: 'PRODUCTION_BACKFILL_BLOCKED',
    });

    // Staging simulation succeeds read-only with zero mutations
    process.env.VERCEL_ENV = 'preview';
    process.env.VERCEL_GIT_COMMIT_REF = 'staging';

    const okCode = buildStagingSignedCode('IN26', 'SIMOK145E1');
    const missCode = buildStagingSignedCode('IN26', 'SIMMS145E2');
    const rsCode = buildStagingSignedCode('RS26', 'SIMRS145E3');
    const expIso = '2026-12-31T00:00:00.000Z';

    sim.kv.set(
      REGISTRY_REDIS_KEY,
      JSON.stringify([
        { code: okCode, planType: 'individu', expiresAt: expIso },
        { code: missCode, planType: 'individu' },
        { code: rsCode, planType: 'reseller', resellerRights: true },
      ])
    );
    sim.kv.set(
      `asesmerdeka:seats:v1:${okCode}`,
      JSON.stringify({
        licenseCode: okCode,
        planType: 'individu',
        maxSeats: 2,
        devices: ['D1'],
        usedSeats: 1,
        workspaceGeneration: 1,
        expiresAt: expIso,
      })
    );
    sim.kv.set(
      `asesmerdeka:sync:v1:${okCode}:MAIN`,
      JSON.stringify({ licenseCode: okCode, revision: 1, entries: { ok: 1 } })
    );
    sim.kv.set(
      buildWorkspaceOwnedKeysRedisKey(okCode, 1),
      JSON.stringify(
        applyOwnershipCommitInJs(null, {
          cleanLicenseCode: okCode,
          customerId: 'CUST-SIMOK',
          workspaceGeneration: 1,
          baseKey: `asesmerdeka:sync:v1:${okCode}:MAIN`,
          storageFormat: 'inline',
          revision: 1,
          updatedAt: expIso,
          activeChunks: [],
        })
      )
    );
    sim.kv.set(
      `asesmerdeka:seats:v1:${rsCode}`,
      JSON.stringify({ licenseCode: rsCode, planType: 'reseller', resellerRights: true })
    );

    const kvBeforeSize = sim.kv.size;
    const zsetBeforeSize = sim.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY)?.size || 0;
    sim.commands.length = 0;

    const simResult = await simulateWorkspaceRetentionBackfill({
      extraKeysToCheck: ['asesmerdeka:shared:curriculum:v1:catalog'],
    });
    expect(simResult.simulated).toBe(true);
    expect(simResult.readOnly).toBe(true);
    expect(simResult.mutated).toBe(false);
    expect(simResult.mappableCount).toBe(1);
    expect(simResult.incompleteCount).toBe(1);
    expect(simResult.excludedCount).toBe(1);
    expect(simResult.sharedCurriculumExcludedCount).toBe(1);
    expect(sim.kv.size).toBe(kvBeforeSize);
    expect(sim.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY)?.size || 0).toBe(zsetBeforeSize);
    expect(sim.commands.some((c) => ['DEL', 'UNLINK', 'SET', 'EVAL'].includes(c.op))).toBe(false);
  });
});
