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
  buildRetentionMetadata,
  buildWorkspaceOwnedKeysRedisKey,
  computeRetentionDeadlineIso,
  computeRetentionDeadlineMs,
  createReadOnlyRetentionClient,
  detectWorkspaceOrphanChunks,
  isValidOwnedWorkspaceKey,
  RETENTION_WINDOW_MS,
  runWorkspaceRetentionDryRun,
  sanitizeDiagnosticText,
  simulateWorkspaceRetentionBackfill,
  syncCleanupIndexInRedis,
} from '../../../api/_lib/workspaceRetention.js';

const MOCK_REDIS_URL = 'https://staging-validation-redis.upstash.test';
const MOCK_REDIS_TOKEN = 'synthetic-upstash-token-145f-secret';
const TEST_ADMIN_PIN = 'ADM_145F_VALIDATE_2026!';
const TEST_CLOUD_PEPPER = 'Task145FCloudSyncPepper_UltraSecure_2026!';
const TEST_STAGING_SECRET = 'Task145F_StagingLicenseSigningSecret_32PlusChars_OK';
const DAY_MS = 24 * 60 * 60 * 1000;

interface RecordedCmd {
  op: string;
  key: string;
  detail?: string;
}

class ValidationRedisSim {
  kv = new Map<string, string>();
  zsets = new Map<string, Map<string, number>>();
  counters = new Map<string, number>();
  partState = createPartitionedMockState(this.kv, this.zsets, this.counters);
  commands: RecordedCmd[] = [];
  onBeforeGet: ((key: string, sim: ValidationRedisSim) => Promise<void> | void) | null = null;
  faultOnGet: ((key: string) => Error | Response | null) | null = null;

  snapshotState() {
    const kvSorted = Array.from(this.kv.entries())
      .filter(([k]) => !k.startsWith('asesmerdeka:admin:rl:'))
      .sort(([a], [b]) => a.localeCompare(b));
    const zsetsSorted = Array.from(this.zsets.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, map]) => [
        k,
        Array.from(map.entries()).sort(([m1], [m2]) => m1.localeCompare(m2)),
      ]);
    return JSON.stringify({ kvSorted, zsetsSorted });
  }

  private getOrCreateZset(key: string): Map<string, number> {
    let z = this.zsets.get(key);
    if (!z) {
      z = new Map<string, number>();
      this.zsets.set(key, z);
    }
    return z;
  }

  private execZsetOp(
    zsetKey: string,
    op: string,
    member: string,
    scoreRaw: string | number | undefined
  ) {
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
      if (this.onBeforeGet) {
        await this.onBeforeGet(key, this);
      }
      if (this.faultOnGet) {
        const fault = this.faultOnGet(key);
        if (fault instanceof Error) throw fault;
        if (fault) return fault;
      }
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
        if (this.onBeforeGet) await this.onBeforeGet(key, this);
        if (this.faultOnGet) {
          const fault = this.faultOnGet(key);
          if (fault instanceof Error) throw fault;
          if (fault) return fault;
        }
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
        const limitCount = limitIdx >= 0 ? Math.max(1, Math.floor(Number(cmd[limitIdx + 2]) || 25)) : 100;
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
            if (this.kv.has(keys[i])) {
              return new Response(JSON.stringify({ result: ['BUSY', keys[i]] }), { status: 200 });
            }
          }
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

        // LUA_ATOMIC_CAS_SCRIPT (KEYS[1]=workspace, KEYS[2]=owned_keys)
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
    headers: { 'x-forwarded-for': '127.0.0.149', ...(options.headers || {}) },
    query: options.query || {},
    socket: { remoteAddress: options.remoteAddress || '127.0.0.149' },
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

function installSimulatorFetch(sim: ValidationRedisSim): () => void {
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
    throw new Error(`Blocked real network call in validation suite: ${urlStr}`);
  }) as typeof fetch;

  return () => {
    globalThis.fetch = prevFetch;
  };
}

async function createLicenseViaAdmin(params: {
  planType: 'regular_annual' | 'individu' | 'sekolah' | 'sekolah_pro' | 'reseller' | 'reseller_customer';
  label: string;
  paymentRef?: string;
  expiresAt?: string;
  resellerId?: string;
}): Promise<string> {
  const res = await invokeHandler(adminPortalHandler, {
    body: {
      adminPin: TEST_ADMIN_PIN,
      action: 'create_license',
      label: params.label,
      planType: params.planType,
      ...(params.expiresAt ? { expiresAt: params.expiresAt } : {}),
      ...(params.paymentRef ? { paymentRef: params.paymentRef } : {}),
      ...(params.resellerId ? { resellerId: params.resellerId } : {}),
      verifiedAmount: params.planType === 'reseller' ? 999000 : 149000,
    },
  });
  expect(res.statusCode).toBe(200);
  expect(Array.isArray(res.body.created)).toBe(true);
  return String(res.body.created[0]?.code || '');
}

function seedCustomerWithWorkspace(
  sim: ValidationRedisSim,
  params: {
    code: string;
    expiresAt: string;
    workspaceGeneration?: number;
    workspaceCleanupState?: 'active_or_retained' | 'cleaned';
    lastCleanedGeneration?: number;
    entries?: Record<string, unknown>;
    extraSeatFields?: Record<string, unknown>;
    indexInZset?: boolean;
  }
) {
  const gen = params.workspaceGeneration ?? 1;
  const genSeg = gen >= 2 ? `:gen_${gen}` : '';
  const baseKey = `asesmerdeka:sync:v1:${params.code}${genSeg}:MAIN`;
  const seat = {
    licenseCode: params.code,
    customerId: `CUST-${params.code.slice(-8)}`,
    planType: 'regular_annual',
    entitlementType: 'regular_annual',
    maxSeats: 2,
    devices: ['DEV-SEED-1'],
    usedSeats: 1,
    lifecycleState: 'active',
    workspaceGeneration: gen,
    workspaceCleanupState: params.workspaceCleanupState || 'active_or_retained',
    ...(params.lastCleanedGeneration ? { lastCleanedGeneration: params.lastCleanedGeneration } : {}),
    expiresAt: params.expiresAt,
    retentionDeadline: computeRetentionDeadlineIso(params.expiresAt),
    fenceToken: 1,
    seatRevision: 1,
    ...(params.extraSeatFields || {}),
  };
  sim.kv.set(`asesmerdeka:seats:v1:${params.code}`, JSON.stringify(seat));

  const workspacePayload = {
    licenseCode: params.code,
    workspaceGeneration: gen,
    revision: 1,
    updatedAt: '2026-11-24T00:00:00.000Z',
    entries: params.entries || { asesmerdeka_school_profile_v1: { namaSekolah: 'SDN Uji 145F' } },
  };
  sim.kv.set(baseKey, JSON.stringify(workspacePayload));
  sim.kv.set(
    buildWorkspaceOwnedKeysRedisKey(params.code, gen),
    JSON.stringify(
      applyOwnershipCommitInJs(null, {
        cleanLicenseCode: params.code,
        customerId: seat.customerId,
        workspaceGeneration: gen,
        baseKey,
        storageFormat: 'inline',
        revision: 1,
        updatedAt: workspacePayload.updatedAt,
        activeChunks: [],
      })
    )
  );

  if (params.indexInZset !== false) {
    const deadlineMs = computeRetentionDeadlineMs(params.expiresAt);
    if (deadlineMs !== null) {
      let z = sim.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY);
      if (!z) {
        z = new Map<string, number>();
        sim.zsets.set(RETENTION_CLEANUP_DUE_REDIS_KEY, z);
      }
      z.set(params.code, deadlineMs);
    }
  }
  return { baseKey, seat };
}

describe('Task 14.5F — Workspace Retention Dry-Run Validation', () => {
  const savedEnv = { ...process.env };
  let sim: ValidationRedisSim;
  let restoreFetch: () => void;

  beforeEach(() => {
    // Fake only Date so server timestamps are 100% deterministic while withDistributedLock retries still progress naturally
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

    sim = new ValidationRedisSim();
    restoreFetch = installSimulatorFetch(sim);
  });

  afterEach(() => {
    restoreFetch();
    vi.useRealTimers();
    process.env = { ...savedEnv };
  });

  it('Section 4 (Scenarios A–F): Enforces exact 90-day retention boundaries across Active, 30d/80d/89d/89d-1ms, exact 90d (now === retentionDeadline), and >90d', async () => {
    const evalNowIso = '2027-03-01T12:00:00.000Z';
    const evalNowMs = Date.parse(evalNowIso);

    const codeA = generateStagingLicenseCode('RG26', 'SCENA_ACTV');
    const codeB = generateStagingLicenseCode('RG26', 'SCENB_30D');
    const codeC = generateStagingLicenseCode('RG26', 'SCENC_80D');
    const codeD = generateStagingLicenseCode('RG26', 'SCEND_89D');
    const codeDExactMinus1 = generateStagingLicenseCode('RG26', 'SCEND_MINUS1');
    const codeE = generateStagingLicenseCode('RG26', 'SCENE_90EQ');
    const codeF = generateStagingLicenseCode('RG26', 'SCENF_120D');

    seedCustomerWithWorkspace(sim, { code: codeA, expiresAt: new Date(evalNowMs + 10 * DAY_MS).toISOString() });
    seedCustomerWithWorkspace(sim, { code: codeB, expiresAt: new Date(evalNowMs - 30 * DAY_MS).toISOString() });
    seedCustomerWithWorkspace(sim, { code: codeC, expiresAt: new Date(evalNowMs - 80 * DAY_MS).toISOString() });
    seedCustomerWithWorkspace(sim, { code: codeD, expiresAt: new Date(evalNowMs - 89 * DAY_MS).toISOString() });
    seedCustomerWithWorkspace(sim, {
      code: codeDExactMinus1,
      expiresAt: new Date(evalNowMs - RETENTION_WINDOW_MS + 1).toISOString(),
    });
    seedCustomerWithWorkspace(sim, {
      code: codeE,
      expiresAt: new Date(evalNowMs - RETENTION_WINDOW_MS).toISOString(),
    });
    seedCustomerWithWorkspace(sim, {
      code: codeF,
      expiresAt: new Date(evalNowMs - 120 * DAY_MS).toISOString(),
    });

    const report = await runWorkspaceRetentionDryRun({
      nowMs: evalNowMs,
      candidateCodes: [codeA, codeB, codeC, codeD, codeDExactMinus1, codeE, codeF],
    });

    expect(report.readOnly).toBe(true);
    expect(report.scannedCount).toBe(7);
    expect(report.activeCount).toBe(1);
    expect(report.retentionCount).toBe(4);
    expect(report.cleanupEligibleCount).toBe(2);

    const byCustomer = new Map<string, { status: string; eligible: boolean; exclusionReason?: string }>(
      report.candidates.map((c: { customerId: string; status: string; eligible: boolean; exclusionReason?: string }) => [
        c.customerId,
        c,
      ])
    );

    expect(byCustomer.get(`CUST-${codeA.slice(-8)}`)?.status).toBe('ACTIVE');
    expect(byCustomer.get(`CUST-${codeA.slice(-8)}`)?.eligible).toBe(false);
    expect(byCustomer.get(`CUST-${codeB.slice(-8)}`)?.status).toBe('RETENTION');
    expect(byCustomer.get(`CUST-${codeC.slice(-8)}`)?.status).toBe('RETENTION');
    expect(byCustomer.get(`CUST-${codeD.slice(-8)}`)?.status).toBe('RETENTION');
    expect(byCustomer.get(`CUST-${codeDExactMinus1.slice(-8)}`)?.status).toBe('RETENTION');
    expect(byCustomer.get(`CUST-${codeDExactMinus1.slice(-8)}`)?.eligible).toBe(false);

    // Exact boundary equality: now === retentionDeadline -> CLEANUP_ELIGIBLE (and included in ZRANGEBYSCORE -inf evalNowMs)
    expect(byCustomer.get(`CUST-${codeE.slice(-8)}`)?.status).toBe('CLEANUP_ELIGIBLE');
    expect(byCustomer.get(`CUST-${codeE.slice(-8)}`)?.eligible).toBe(true);
    expect(byCustomer.get(`CUST-${codeF.slice(-8)}`)?.status).toBe('CLEANUP_ELIGIBLE');
    expect(byCustomer.get(`CUST-${codeF.slice(-8)}`)?.eligible).toBe(true);

    // Verify ZRANGEBYSCORE index consistency at exact boundary: E & F due, D_MINUS_1 excluded!
    const roClient = createReadOnlyRetentionClient();
    const dueMembers = (await roClient.zrangeDueCandidates(evalNowMs, 25)).map(
      (d: { member: string }) => d.member
    );
    expect(dueMembers).toContain(codeE);
    expect(dueMembers).toContain(codeF);
    expect(dueMembers).not.toContain(codeDExactMinus1);

    const metaDMinus1 = buildRetentionMetadata({
      cleanCode: codeDExactMinus1,
      seatRecord: JSON.parse(sim.kv.get(`asesmerdeka:seats:v1:${codeDExactMinus1}`)!),
      nowMs: evalNowMs,
    });
    expect(metaDMinus1.status).toBe('RETENTION');

    const metaE = buildRetentionMetadata({
      cleanCode: codeE,
      seatRecord: JSON.parse(sim.kv.get(`asesmerdeka:seats:v1:${codeE}`)!),
      nowMs: evalNowMs,
    });
    expect(metaE.status).toBe('CLEANUP_ELIGIBLE');
  });

  it('Section 4 (Scenarios G, H, I): Protects workspaces renewed before expiry or in retention, and prevents reviving cleaned workspaces post-deadline', async () => {
    // Activate reseller & provision 3 customers for G, H, I
    const rsRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'activate_reseller',
        label: 'Reseller Validasi 145F',
        paymentRef: 'PAY-RS26-145F-01',
        verifiedAmount: 999000,
      },
    });
    expect(rsRes.statusCode).toBe(200);
    const resellerId = String(rsRes.body.reseller.resellerId);

    const prov = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'provision_reseller_customer',
        resellerId,
        label: 'Pelanggan 145F',
        count: 3,
      },
    });
    const codeG = String(prov.body.created[0].code);
    const codeH = String(prov.body.created[1].code);
    const codeI = String(prov.body.created[2].code);

    for (const [idx, c] of [codeG, codeH, codeI].entries()) {
      const v = await invokeHandler(activateLicenseHandler, {
        body: { action: 'verify', licenseCode: c, deviceId: `DEV-GHI-${idx}` },
      });
      expect(v.statusCode).toBe(200);
      await invokeHandler(cloudSyncHandler, {
        body: {
          action: 'push',
          licenseCode: c,
          deviceId: `DEV-GHI-${idx}`,
          entries: { asesmerdeka_note: `Workspace Data ${c}` },
        },
      });
    }

    // Scenario G: Renew 10 days BEFORE expiry -> serverTimestamp + 365d & keeps Gen 1
    const renewAtGMs = Date.now() + 355 * DAY_MS;
    vi.setSystemTime(renewAtGMs);
    const renG = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        resellerId,
        licenseCode: codeG,
        renewalRef: 'REN-G-145F',
        reason: 'Renewal sebelum expired',
      },
    });
    expect(renG.statusCode).toBe(200);
    expect(renG.body.renewalMode).toBe('before_expiry');
    expect(renG.body.workspaceGeneration).toBe(1);
    expect(renG.body.expiresAt).toBe(new Date(renewAtGMs + 365 * DAY_MS).toISOString());

    // Scenario H: Renew DURING 90-day retention (45 days after expiry) -> Gen 1 preserved & data pulls intact!
    vi.setSystemTime(Date.parse('2026-11-24T00:00:00.000Z') + 410 * DAY_MS);
    const renH = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        resellerId,
        licenseCode: codeH,
        renewalRef: 'REN-H-145F',
        reason: 'Renewal dalam masa retensi',
      },
    });
    expect(renH.statusCode).toBe(200);
    expect(renH.body.renewalMode).toBe('after_expiry');
    expect(renH.body.workspaceGeneration).toBe(1);

    const pullH = await invokeHandler(cloudSyncHandler, {
      body: { action: 'pull', licenseCode: codeH, deviceId: 'DEV-GHI-1', workspaceGeneration: 1 },
    });
    expect(pullH.statusCode).toBe(200);
    expect(pullH.body.found).toBe(true);
    expect(pullH.body.entries.asesmerdeka_note).toBe(`Workspace Data ${codeH}`);

    // Scenario I: Simulate codeI marked cleaned past retentionDeadline, then renewed -> MUST NOT revive cleaned Gen 1 workspace!
    vi.setSystemTime(Date.parse('2026-11-24T00:00:00.000Z') + 460 * DAY_MS);
    const seatIKey = `asesmerdeka:seats:v1:${codeI}`;
    const seatI = JSON.parse(sim.kv.get(seatIKey)!);
    seatI.workspaceCleanupState = 'cleaned';
    seatI.lastCleanedGeneration = 1;
    sim.kv.set(seatIKey, JSON.stringify(seatI));

    const renI = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        resellerId,
        licenseCode: codeI,
        renewalRef: 'REN-I-145F',
        reason: 'Renewal pasca cleanup',
      },
    });
    expect(renI.statusCode).toBe(200);
    expect(renI.body.workspaceGeneration).toBe(2);
    expect(renI.body.reactivatedAfterCleanup).toBe(true);

    // Gen 2 starts completely empty (does NOT revive Gen 1 residual workspace!)
    const pullIGen2 = await invokeHandler(cloudSyncHandler, {
      body: { action: 'pull', licenseCode: codeI, deviceId: 'DEV-GHI-2', workspaceGeneration: 2 },
    });
    expect(pullIGen2.statusCode).toBe(200);
    expect(pullIGen2.body.found).toBe(false);
    expect(pullIGen2.body.workspaceGeneration).toBe(2);

    const dryRun = await runWorkspaceRetentionDryRun({
      nowMs: Date.now() + 2 * DAY_MS,
      candidateCodes: [codeG, codeH, codeI],
    });
    expect(dryRun.cleanupEligibleCount).toBe(0);
    expect(dryRun.activeCount).toBe(3);
    expect(dryRun.candidates.find((c: { workspaceGeneration: number }) => c.workspaceGeneration === 2)?.status).toBe('REACTIVATED');
  });

  it('Section 4 (Scenarios J–N): Protects RS26 resellers, SK26/SP26 school namespaces, Shared Curriculum, and incomplete metadata while applying 90d rule to RG26', async () => {
    // J: RS26 reseller (active & suspended)
    const rsCode = await createLicenseViaAdmin({
      planType: 'reseller',
      label: 'Reseller J 145F',
      paymentRef: 'PAY-RS-J-145F',
    });
    await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: rsCode, deviceId: 'DEV-RS-J' },
    });
    await invokeHandler(adminPortalHandler, {
      body: { adminPin: TEST_ADMIN_PIN, action: 'suspend_reseller', licenseCode: rsCode },
    });

    // K: Regular RG26 follows retention cleanly
    const rgCode = await createLicenseViaAdmin({
      planType: 'regular_annual',
      label: 'Reguler K 145F',
      expiresAt: '2026-06-01T00:00:00.000Z',
    });
    seedCustomerWithWorkspace(sim, { code: rgCode, expiresAt: '2026-06-01T00:00:00.000Z' });

    // L: School SK26 with multiple guru namespaces + foreign school
    const schCode = await createLicenseViaAdmin({
      planType: 'sekolah',
      label: 'SDN L 145F',
      expiresAt: '2027-01-01T00:00:00.000Z',
    });
    const otherSchool = await createLicenseViaAdmin({
      planType: 'sekolah_pro',
      label: 'SMP Foreign 145F',
      expiresAt: '2028-01-01T00:00:00.000Z',
    });
    await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: schCode, deviceId: 'DEV-L1', teacherPin: 'ANI:1122' },
    });
    await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: schCode, deviceId: 'DEV-L2', teacherPin: 'TONO:3344' },
    });
    await invokeHandler(cloudSyncHandler, {
      body: {
        action: 'push',
        licenseCode: schCode,
        deviceId: 'DEV-L1',
        teacherPin: 'ANI:1122',
        entries: { guru: 'ani' },
      },
    });
    await invokeHandler(cloudSyncHandler, {
      body: {
        action: 'push',
        licenseCode: otherSchool,
        deviceId: 'DEV-O1',
        teacherPin: 'DEWI:5566',
        entries: { guru: 'dewi' },
      },
    });

    // M: Shared curriculum untouched
    const sharedKey = 'asesmerdeka:shared:modul:v1:sample';
    const sharedVal = JSON.stringify({ id: 'sample', title: 'Kurikulum Merdeka Umum' });
    sim.kv.set(sharedKey, sharedVal);

    // N: Incomplete seat record (expired workspace, no expiresAt, no owned_keys)
    const incCode = generateStagingLicenseCode('RG26', 'SCENN_INCOMP');
    sim.kv.set(
      `asesmerdeka:seats:v1:${incCode}`,
      JSON.stringify({ licenseCode: incCode, maxSeats: 2, usedSeats: 1, devices: ['DEV-INC'] })
    );
    sim.kv.set(
      `asesmerdeka:sync:v1:${incCode}:MAIN`,
      JSON.stringify({ licenseCode: incCode, revision: 1, entries: { a: 1 } })
    );

    const evalMs = Date.parse('2027-05-01T00:00:00.000Z');
    const report = await runWorkspaceRetentionDryRun({
      nowMs: evalMs,
      candidateCodes: [rsCode, rgCode, schCode, otherSchool, sharedKey, incCode],
    });

    expect(report.resellerExcludedCount).toBe(1);
    expect(report.sharedCurriculumExcludedCount).toBe(1);
    expect(report.cleanupEligibleCount).toBe(2); // rgCode + schCode (both >90d expired at 2027-05-01)
    expect(report.activeCount).toBe(1); // otherSchool
    expect(report.needsManualReviewCount).toBe(1); // incCode
    expect(sim.kv.get(sharedKey)).toBe(sharedVal);

    const schOwned = JSON.parse(sim.kv.get(buildWorkspaceOwnedKeysRedisKey(schCode, 1))!);
    expect(Object.keys(schOwned.baseKeys)).toContain(`asesmerdeka:sync:v1:${schCode}:guru_ANI`);
    expect(Object.keys(schOwned.baseKeys).some((k) => k.includes(otherSchool))).toBe(false);
  });

  it('Section 5: Validates ZSET cleanup_due:v1, owned_keys:v1:<CODE>:gen_<G> scope isolation, and fail-safe handling of malformed/missing/duplicate/inconsistent manifests', async () => {
    const code = generateStagingLicenseCode('RG26', 'SEC5_MANIF');
    const foreignCode = generateStagingLicenseCode('RG26', 'SEC5_OTHER');
    const expIso = '2026-01-01T00:00:00.000Z';
    const evalMs = Date.parse('2026-06-01T00:00:00.000Z');

    // Boundary checks on isValidOwnedWorkspaceKey
    expect(buildWorkspaceOwnedKeysRedisKey(code, 2)).toBe(
      `asesmerdeka:sync:owned_keys:v1:${code}:gen_2`
    );
    expect(isValidOwnedWorkspaceKey(`asesmerdeka:sync:v1:${code}:MAIN`, code, 1)).toBe(true);
    expect(isValidOwnedWorkspaceKey(`asesmerdeka:sync:v1:${code}:gen_2:MAIN`, code, 2)).toBe(true);
    expect(isValidOwnedWorkspaceKey(`asesmerdeka:sync:v1:${code}:gen_2:MAIN`, code, 1)).toBe(false);
    expect(isValidOwnedWorkspaceKey(`asesmerdeka:sync:v1:${code}:MAIN`, code, 2)).toBe(false);
    expect(isValidOwnedWorkspaceKey(`asesmerdeka:sync:v1:${foreignCode}:MAIN`, code, 1)).toBe(false);
    for (const forbidden of [
      'asesmerdeka:shared:curriculum:v1:all',
      `asesmerdeka:seats:v1:${code}`,
      'asesmerdeka:admin:license_registry:v1',
      'asesmerdeka:reseller:payouts:v1',
      'asesmerdeka:retention:cleanup_due:v1',
      `asesmerdeka:lock:v1:SEAT:${code}`,
      'asesmerdeka:fence:v1:abc',
      'asesmerdeka:ratelimit:sync:v1:x',
      'asesmerdeka:feedback_reports:v1',
      'asesmerdeka:staging:diagnostics:v1',
    ]) {
      expect(isValidOwnedWorkspaceKey(forbidden, code, 1)).toBe(false);
    }

    // Revoked license must ZREM from ZSET
    await syncCleanupIndexInRedis(
      { url: MOCK_REDIS_URL, token: MOCK_REDIS_TOKEN, configured: true },
      { action: 'ZADD', member: code, scoreMs: Date.parse(expIso) + RETENTION_WINDOW_MS }
    );
    expect(sim.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY)?.has(code)).toBe(true);
    await syncCleanupIndexInRedis(
      { url: MOCK_REDIS_URL, token: MOCK_REDIS_TOKEN, configured: true },
      { action: 'ZREM', member: code, scoreMs: null }
    );
    expect(sim.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY)?.has(code)).toBe(false);

    // Malformed / missing / inconsistent manifest variants
    const cMalformedJson = generateStagingLicenseCode('RG26', 'MAL_JSON');
    const cNonObject = generateStagingLicenseCode('RG26', 'MAL_ARR');
    const cMissingCodeHdr = generateStagingLicenseCode('RG26', 'MAL_NOCOD');
    const cMismatchedGenHdr = generateStagingLicenseCode('RG26', 'MAL_GEN');
    const cMissingManifest = generateStagingLicenseCode('RG26', 'MAL_NONE');

    for (const c of [cMalformedJson, cNonObject, cMissingCodeHdr, cMismatchedGenHdr, cMissingManifest]) {
      seedCustomerWithWorkspace(sim, { code: c, expiresAt: expIso });
    }
    sim.kv.set(buildWorkspaceOwnedKeysRedisKey(cMalformedJson, 1), '{broken_json');
    sim.kv.set(buildWorkspaceOwnedKeysRedisKey(cNonObject, 1), '[1,2,3]');
    sim.kv.set(
      buildWorkspaceOwnedKeysRedisKey(cMissingCodeHdr, 1),
      JSON.stringify({ schemaVersion: 1, workspaceGeneration: 1, baseKeys: {}, chunkCatalog: {} })
    );
    sim.kv.set(
      buildWorkspaceOwnedKeysRedisKey(cMismatchedGenHdr, 1),
      JSON.stringify({
        schemaVersion: 1,
        cleanLicenseCode: cMismatchedGenHdr,
        workspaceGeneration: 2,
        baseKeys: {},
        chunkCatalog: {},
      })
    );
    sim.kv.delete(buildWorkspaceOwnedKeysRedisKey(cMissingManifest, 1));

    const snapBefore = sim.snapshotState();
    const report = await runWorkspaceRetentionDryRun({
      nowMs: evalMs,
      candidateCodes: [
        cMalformedJson,
        cMalformedJson, // duplicate candidate entry must deduplicate safely
        cNonObject,
        cMissingCodeHdr,
        cMismatchedGenHdr,
        cMissingManifest,
      ],
    });

    expect(report.scannedCount).toBe(5);
    expect(report.cleanupEligibleCount).toBe(0);
    expect(report.needsManualReviewCount).toBe(5);
    expect(report.missingMetadataCount).toBe(1);
    expect(report.candidates.every((c: { status: string; eligible: boolean }) => c.status === 'NEEDS_MANUAL_REVIEW' && !c.eligible)).toBe(true);
    // Dry Run NEVER mutates or repairs manifests
    expect(sim.snapshotState()).toBe(snapBefore);
  });

  it('Section 6 (Race Test A): Renewal acquires lock & extends expiry just before Dry Run evaluates -> candidate becomes PROTECTED (not eligible)', async () => {
    const rsRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'activate_reseller',
        label: 'Reseller Race A',
        paymentRef: 'PAY-RACE-A-RS',
        verifiedAmount: 999000,
      },
    });
    const resellerId = String(rsRes.body.reseller.resellerId);
    const prov = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'provision_reseller_customer',
        resellerId,
        label: 'Customer Race A',
        count: 1,
      },
    });
    const custCode = String(prov.body.created[0].code);
    await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: custCode, deviceId: 'DEV-RACE-A' },
    });
    await invokeHandler(cloudSyncHandler, {
      body: { action: 'push', licenseCode: custCode, deviceId: 'DEV-RACE-A', entries: { saved: true } },
    });

    // Advance clock to 1ms before 90-day retention deadline (expiresAt at t0+365d, retentionDeadline at t0+455d)
    const expIso = JSON.parse(sim.kv.get(`asesmerdeka:seats:v1:${custCode}`)!).expiresAt as string;
    const deadlineMs = computeRetentionDeadlineMs(expIso)!;
    vi.setSystemTime(deadlineMs - 1);

    // Renewal wins first
    const renewRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        resellerId,
        licenseCode: custCode,
        renewalRef: 'REN-RACE-A-01',
        reason: 'Perpanjangan tepat sebelum batas 90 hari',
      },
    });
    expect(renewRes.statusCode).toBe(200);

    // Now step past the OLD retention deadline and evaluate Dry Run
    const dryRun = await runWorkspaceRetentionDryRun({
      nowMs: deadlineMs + 5 * DAY_MS,
      candidateCodes: [custCode],
    });
    expect(dryRun.cleanupEligibleCount).toBe(0);
    expect(dryRun.activeCount).toBe(1);
    expect(dryRun.renewedExcludedCount).toBe(1);
    expect(dryRun.candidates[0]?.eligible).toBe(false);
    expect(dryRun.candidates[0]?.status).toBe('ACTIVE');
  });

  it('Section 6 (Race Test B): Detects mid-evaluation concurrent renewal (TOCTOU guard) and active lock contention without false cleanup decision', async () => {
    // B1: Mid-scan renewal after Dry Run read expired seat
    const rsRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'activate_reseller',
        label: 'Reseller Race B',
        paymentRef: 'PAY-RACE-B-RS',
        verifiedAmount: 999000,
      },
    });
    const resellerId = String(rsRes.body.reseller.resellerId);
    const prov = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'provision_reseller_customer',
        resellerId,
        label: 'Customer Race B',
        count: 1,
      },
    });
    const custCode = String(prov.body.created[0].code);
    await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: custCode, deviceId: 'DEV-RACE-B' },
    });
    await invokeHandler(cloudSyncHandler, {
      body: { action: 'push', licenseCode: custCode, deviceId: 'DEV-RACE-B', entries: { saved: true } },
    });

    const seatKey = `asesmerdeka:seats:v1:${custCode}`;
    const oldExpIso = JSON.parse(sim.kv.get(seatKey)!).expiresAt as string;
    const pastDeadlineMs = computeRetentionDeadlineMs(oldExpIso)! + 5 * DAY_MS;
    vi.setSystemTime(pastDeadlineMs);

    // Trigger real renewal right after Dry Run performs its initial read and begins reading owned_keys!
    let injectedMidScanRenewal = false;
    sim.onBeforeGet = async (key) => {
      if (!injectedMidScanRenewal && key === buildWorkspaceOwnedKeysRedisKey(custCode, 1)) {
        injectedMidScanRenewal = true;
        await invokeHandler(adminPortalHandler, {
          body: {
            adminPin: TEST_ADMIN_PIN,
            action: 'renew_reseller_customer',
            resellerId,
            licenseCode: custCode,
            renewalRef: 'REN-RACE-B-MIDSCAN',
            reason: 'Renewal datang bersamaan saat Dry Run sedang membaca manifest',
          },
        });
      }
    };

    const raceReportB1 = await runWorkspaceRetentionDryRun({
      nowMs: pastDeadlineMs,
      candidateCodes: [custCode],
    });
    sim.onBeforeGet = null;

    expect(injectedMidScanRenewal).toBe(true);
    expect(raceReportB1.cleanupEligibleCount).toBe(0);
    expect(raceReportB1.activeCount).toBe(1);
    expect(raceReportB1.candidates[0]?.eligible).toBe(false);
    expect(raceReportB1.candidates[0]?.exclusionReason).toBe('CONCURRENT_RENEWAL_PROTECTED');

    // B2: Active distributed seat lock held while Dry Run evaluates expired candidate -> fail-safe NEEDS_MANUAL_REVIEW
    const lockedCode = generateStagingLicenseCode('RG26', 'RACE_B2_LK');
    seedCustomerWithWorkspace(sim, { code: lockedCode, expiresAt: '2026-01-01T00:00:00.000Z' });
    sim.kv.set(`asesmerdeka:lock:v1:SEAT:${lockedCode}`, 'concurrent_owner_token');

    const raceReportB2 = await runWorkspaceRetentionDryRun({
      nowMs: Date.parse('2026-06-01T00:00:00.000Z'),
      candidateCodes: [lockedCode],
    });
    expect(raceReportB2.cleanupEligibleCount).toBe(0);
    expect(raceReportB2.needsManualReviewCount).toBe(1);
    expect(raceReportB2.candidates[0]?.status).toBe('NEEDS_MANUAL_REVIEW');
    expect(raceReportB2.candidates[0]?.reviewReasons).toContain('CONCURRENT_SEAT_LOCK_ACTIVE');
  });

  it('Section 6 (Race Test C): Two concurrent renewal requests with identical renewalRef serialize cleanly and produce exactly one +365d extension', async () => {
    const rsRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'activate_reseller',
        label: 'Reseller Race C',
        paymentRef: 'PAY-RACE-C-RS',
        verifiedAmount: 999000,
      },
    });
    const resellerId = String(rsRes.body.reseller.resellerId);
    const prov = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'provision_reseller_customer',
        resellerId,
        label: 'Customer Race C',
        count: 1,
      },
    });
    const custCode = String(prov.body.created[0].code);
    const verifyRes = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: custCode, deviceId: 'DEV-RACE-C' },
    });
    expect(verifyRes.statusCode).toBe(200);
    const renewAtMs = Date.now() + 10 * DAY_MS;
    vi.setSystemTime(renewAtMs);

    const payload = {
      adminPin: TEST_ADMIN_PIN,
      action: 'renew_reseller_customer',
      resellerId,
      licenseCode: custCode,
      renewalRef: 'REN-CONCURRENT-SAME-REF',
      reason: 'Double click renewal test',
    };

    const [r1, r2] = await Promise.all([
      invokeHandler(adminPortalHandler, { body: payload }),
      invokeHandler(adminPortalHandler, { body: payload }),
    ]);

    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    const replays = [r1.body.idempotentReplay, r2.body.idempotentReplay];
    expect(replays.filter((v) => v === false)).toHaveLength(1);
    expect(replays.filter((v) => v === true)).toHaveLength(1);

    // Exactly +365d from renewal server timestamp (NOT double-extended) and identical metadata across both responses
    expect(r1.body.expiresAt).toBe(r2.body.expiresAt);
    expect(r1.body.retentionDeadline).toBe(r2.body.retentionDeadline);
    expect(r1.body.workspaceGeneration).toBe(1);
    expect(r2.body.workspaceGeneration).toBe(1);
    expect(Date.parse(r1.body.expiresAt as string)).toBe(renewAtMs + 365 * DAY_MS);

    const finalSeat = JSON.parse(sim.kv.get(`asesmerdeka:seats:v1:${custCode}`)!);
    expect(finalSeat.renewalHistory).toHaveLength(1);
    expect(sim.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY)?.get(custCode)).toBe(
      renewAtMs + 365 * DAY_MS + RETENTION_WINDOW_MS
    );
  });

  it('Section 6 (Race Test D): Renewal on workspace marked cleaned advances workspaceGeneration to 2 and refuses to expose cleaned Gen 1 data', async () => {
    const code = await createLicenseViaAdmin({
      planType: 'regular_annual',
      label: 'Customer Race D Cleaned',
      expiresAt: '2026-01-01T00:00:00.000Z',
    });
    seedCustomerWithWorkspace(sim, {
      code,
      expiresAt: '2026-01-01T00:00:00.000Z',
      workspaceGeneration: 1,
      workspaceCleanupState: 'cleaned',
      lastCleanedGeneration: 1,
      entries: { old_gen1_residual: 'SHOULD_NOT_REVIVE_IN_GEN2' },
    });

    const renRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_license',
        licenseCode: code,
      },
    });
    expect(renRes.statusCode).toBe(200);
    expect(renRes.body.workspaceGeneration).toBe(2);
    expect(renRes.body.workspaceCleanupState).toBe('active_or_retained');

    const pullGen2 = await invokeHandler(cloudSyncHandler, {
      body: {
        action: 'pull',
        licenseCode: code,
        deviceId: 'DEV-SEED-1',
        workspaceGeneration: 2,
      },
    });
    expect(pullGen2.statusCode).toBe(200);
    expect(pullGen2.body.found).toBe(false);
    expect(pullGen2.body.workspaceGeneration).toBe(2);
  });

  it('Section 7 (Cases 1–7): Validates chunk manifest integrity, orphan detection accuracy, zero false positives, and zero chunk deletion', async () => {
    const code = await createLicenseViaAdmin({
      planType: 'regular_annual',
      label: 'Orphan Validation 145F',
      expiresAt: '2027-11-24T00:00:00.000Z',
    });
    await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: code, deviceId: 'DEV-CHK-1' },
    });

    // Case 1: Active chunks from >600KB chunked_v1 upload (zero false positives)
    const big1 = 'Bab 1 Persamaan Linear Kontekstual '.repeat(22_000);
    const push1 = await invokeHandler(cloudSyncHandler, {
      body: {
        action: 'push',
        licenseCode: code,
        deviceId: 'DEV-CHK-1',
        baseRevision: null,
        requestId: 'req-chk-v1',
        entries: { asesmerdeka_modul_v2__v1: { body: big1, rev: 1 } },
      },
    });
    expect(push1.statusCode).toBe(200);

    const reader = createReadOnlyRetentionClient();
    const seat1 = await reader.getSeat(code);
    const rCase1 = await detectWorkspaceOrphanChunks({
      cleanCode: code,
      workspaceGeneration: 1,
      seatRecord: seat1,
      reader,
    });
    expect(rCase1.ownershipVerified).toBe(true);
    expect(rCase1.currentReferencedChunks.length).toBeGreaterThanOrEqual(1);
    expect(rCase1.unreferencedOrphanChunks).toHaveLength(0);

    // Case 2: Old chunk no longer referenced after revision 2 overwrite -> previousRevisionChunks
    const big2 = 'Bab 2 Statistika dan Peluang Modern  '.repeat(22_000);
    const push2 = await invokeHandler(cloudSyncHandler, {
      body: {
        action: 'push',
        licenseCode: code,
        deviceId: 'DEV-CHK-1',
        baseRevision: 1,
        requestId: 'req-chk-v2',
        entries: { asesmerdeka_modul_v2__v2: { body: big2, rev: 2 } },
      },
    });
    expect(push2.statusCode).toBe(200);

    const baseKey = `asesmerdeka:sync:v1:${code}:MAIN`;
    const ownedKey = buildWorkspaceOwnedKeysRedisKey(code, 1);

    // Case 4: Unfinished pending_write chunk
    const pendingKey = `${baseKey}:chk:pending000011112`;
    sim.kv.set(pendingKey, JSON.stringify({ v: 1, partial: true }));
    sim.kv.set(
      ownedKey,
      JSON.stringify(
        applyPendingChunksInJs(sim.kv.get(ownedKey)!, {
          cleanLicenseCode: code,
          customerId: 'CUST-ORPH',
          workspaceGeneration: 1,
          baseKey,
          pendingRequestId: 'req-aborted',
          updatedAt: '2026-11-24T01:00:00.000Z',
          candidateChunks: [
            {
              key: pendingKey,
              hash: 'pending0000111122223333',
              uncompressedBytes: 30,
              envelopeBytes: 40,
            },
          ],
        })
      )
    );

    const rCase2And4 = await detectWorkspaceOrphanChunks({
      cleanCode: code,
      workspaceGeneration: 1,
      seatRecord: seat1,
      reader,
    });
    expect(rCase2And4.ownershipVerified).toBe(true);
    expect(rCase2And4.currentReferencedChunks.length).toBeGreaterThanOrEqual(1);
    expect(rCase2And4.previousRevisionChunks.length).toBeGreaterThanOrEqual(1);
    expect(rCase2And4.partiallyWrittenChunks).toHaveLength(1);
    expect(rCase2And4.unreferencedOrphanChunks.length).toBe(
      rCase2And4.previousRevisionChunks.length + 1
    );
    // Active chunk keys NEVER overlap with unreferencedOrphanChunks
    const activeKeys = new Set(rCase2And4.currentReferencedChunks.map((c: { key: string }) => c.key));
    for (const orphan of rCase2And4.unreferencedOrphanChunks) {
      expect(activeKeys.has(orphan.key)).toBe(false);
      expect(sim.kv.has(orphan.key)).toBe(true);
    }

    // Case 5: Chunks in different generation are isolated & cross-gen entry flagged without touching active chunks
    const foreignGenChunkKey = `asesmerdeka:sync:v1:${code}:gen_2:MAIN:chk:gen2chunk12345678`;
    sim.kv.set(foreignGenChunkKey, JSON.stringify({ v: 1, gen: 2 }));
    const ownedSnapshot = sim.kv.get(ownedKey)!;
    const ownedWithCrossGen = JSON.parse(ownedSnapshot);
    ownedWithCrossGen.chunkCatalog[foreignGenChunkKey] = {
      baseKey: `asesmerdeka:sync:v1:${code}:gen_2:MAIN`,
      hash: 'gen2chunk12345678',
      state: 'active',
    };
    sim.kv.set(ownedKey, JSON.stringify(ownedWithCrossGen));
    const rCase5 = await detectWorkspaceOrphanChunks({
      cleanCode: code,
      workspaceGeneration: 1,
      seatRecord: seat1,
      reader,
    });
    expect(rCase5.ownershipIssues).toContain('INVALID_CATALOG_CHUNK_SCOPE');
    expect(rCase5.currentReferencedChunks.length).toBeGreaterThanOrEqual(1);

    // Case 3: Revision mismatch (workspace rev != manifest baseKeys.lastRevision) -> NEEDS_MANUAL_REVIEW without orphan false positive
    const ownedRevMismatch = JSON.parse(ownedSnapshot);
    ownedRevMismatch.baseKeys[baseKey].lastRevision = 1;
    sim.kv.set(ownedKey, JSON.stringify(ownedRevMismatch));
    const rCase3 = await detectWorkspaceOrphanChunks({
      cleanCode: code,
      workspaceGeneration: 1,
      seatRecord: seat1,
      reader,
    });
    expect(rCase3.ownershipIssues).toContain('MANIFEST_REVISION_MISMATCH');
    expect(rCase3.currentReferencedChunks.length).toBeGreaterThanOrEqual(1);

    // Case 6: Manifest missing baseKey / activeChunkKeys reference -> NEEDS_MANUAL_REVIEW while keeping active chunks protected
    const ownedMissingRef = JSON.parse(ownedSnapshot);
    ownedMissingRef.baseKeys[baseKey].activeChunkKeys = [];
    sim.kv.set(ownedKey, JSON.stringify(ownedMissingRef));
    const rCase6 = await detectWorkspaceOrphanChunks({
      cleanCode: code,
      workspaceGeneration: 1,
      seatRecord: seat1,
      reader,
    });
    expect(rCase6.ownershipIssues).toContain('MANIFEST_MISSING_ACTIVE_CHUNK_REF');
    expect(rCase6.unreferencedOrphanChunks.some((o: { key: string }) => activeKeys.has(o.key))).toBe(false);

    // Case 7: Metadata inconsistent with actual chunks (hash mismatch on disk + stale active chunk in catalog)
    sim.kv.set(ownedKey, ownedSnapshot);
    const activeChunkKey = Array.from(activeKeys)[0] as string;
    const origChunkRaw = sim.kv.get(activeChunkKey)!;
    const tamperedChunk = JSON.parse(origChunkRaw);
    tamperedChunk.sha256 = 'ffffffffffffffffffffffffffffffff';
    sim.kv.set(activeChunkKey, JSON.stringify(tamperedChunk));
    const rCase7 = await detectWorkspaceOrphanChunks({
      cleanCode: code,
      workspaceGeneration: 1,
      seatRecord: seat1,
      reader,
    });
    expect(rCase7.ownershipVerified).toBe(false);
    expect(rCase7.ownershipIssues).toContain('ACTIVE_CHUNK_HASH_MISMATCH');

    // Expire past 90d and verify Dry Run marks NEEDS_MANUAL_REVIEW with zero deletions
    const seatExp = JSON.parse(sim.kv.get(`asesmerdeka:seats:v1:${code}`)!);
    seatExp.expiresAt = '2026-01-01T00:00:00.000Z';
    sim.kv.set(`asesmerdeka:seats:v1:${code}`, JSON.stringify(seatExp));
    const kvSizeBeforeDryRun = sim.kv.size;
    const dryRun7 = await runWorkspaceRetentionDryRun({
      nowMs: Date.parse('2026-06-01T00:00:00.000Z'),
      candidateCodes: [code],
    });
    expect(dryRun7.cleanupEligibleCount).toBe(0);
    expect(dryRun7.needsManualReviewCount).toBe(1);
    expect(sim.kv.size).toBe(kvSizeBeforeDryRun);
  });

  it('Section 8: Enforces Admin PIN, batchLimit<=25 cap, non-destructive state guarantee, fault isolation, output sanitization, and Production backfill block', async () => {
    // Prepare 30 candidates + 1 faulted candidate + 1 shared curriculum key
    const codes: string[] = [];
    for (let i = 0; i < 30; i += 1) {
      const c = generateStagingLicenseCode('RG26', `BATCH_${String(i).padStart(2, '0')}`);
      codes.push(c);
      seedCustomerWithWorkspace(sim, {
        code: c,
        expiresAt: '2026-01-01T00:00:00.000Z',
        extraSeatFields: { customerName: `Ibu Rahasia PII ${i}` },
      });
    }
    const faultCode = codes[2];
    const sharedKey = 'asesmerdeka:shared:lkpd:v1:common';
    sim.kv.set(sharedKey, JSON.stringify({ title: 'LKPD Bersama' }));

    // Unauthorized PIN rejected
    const badAuth1 = await invokeHandler(adminPortalHandler, {
      body: { action: 'run_workspace_retention_dry_run', adminPin: 'INVALID_PIN' },
    });
    expect([401, 403]).toContain(badAuth1.statusCode);
    const badAuth2 = await invokeHandler(adminPortalHandler, {
      body: { action: 'simulate_workspace_retention_backfill' },
    });
    expect([401, 403]).toContain(badAuth2.statusCode);

    // Snapshot entire Redis state before Dry Run & Backfill
    const stateBefore = sim.snapshotState();
    sim.commands.length = 0;

    // 8.2 & 8.3: batchLimit >= 25 capped strictly to 25 + float floored + zero deletions/mutations
    const dryHttp = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'run_workspace_retention_dry_run',
        batchLimit: 99,
      },
    });
    expect(dryHttp.statusCode).toBe(200);
    expect(dryHttp.body.batchLimit).toBe(25);
    expect(dryHttp.body.scannedCount).toBe(25);

    const backfillHttp = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'simulate_workspace_retention_backfill',
        maxScanLimit: 25,
      },
    });
    expect(backfillHttp.statusCode).toBe(200);
    expect(backfillHttp.body.readOnly).toBe(true);
    expect(backfillHttp.body.mutated).toBe(false);

    // Non-ratelimit state MUST remain byte-for-byte identical!
    expect(sim.snapshotState()).toBe(stateBefore);
    expect(
      sim.commands.filter(
        (c) => ['DEL', 'UNLINK', 'SET', 'EVAL'].includes(c.op) && !c.key.startsWith('asesmerdeka:admin:rl:')
      )
    ).toHaveLength(0);

    // 8.8 Sanitization check: zero unmasked codes, PII, Redis keys, or tokens
    const httpJson = JSON.stringify({ dryHttp: dryHttp.body, backfillHttp: backfillHttp.body });
    for (const c of codes) {
      expect(httpJson).not.toContain(c);
    }
    expect(httpJson).not.toContain('Ibu Rahasia PII');
    expect(httpJson).not.toContain(MOCK_REDIS_TOKEN);
    expect(httpJson).not.toContain('asesmerdeka:sync:');
    expect(httpJson).not.toContain('asesmerdeka:seats:');

    // 8.9 Single-candidate fault isolation + error message sanitization
    sim.faultOnGet = (key) => {
      if (key.includes(faultCode)) {
        return new Error(
          `Upstream failure at https://secret-redis.upstash.io with Bearer tok123 for ${faultCode} on asesmerdeka:sync:v1:${faultCode}:MAIN`
        );
      }
      return null;
    };
    const isolatedReport = await runWorkspaceRetentionDryRun({
      nowMs: Date.parse('2026-06-01T00:00:00.000Z'),
      batchLimit: 5.9,
      candidateCodes: codes.slice(0, 5),
    });
    sim.faultOnGet = null;

    expect(isolatedReport.batchLimit).toBe(5);
    expect(isolatedReport.scannedCount).toBe(5);
    expect(isolatedReport.cleanupEligibleCount).toBe(4);
    expect(isolatedReport.needsManualReviewCount).toBe(1);
    expect(isolatedReport.errors).toHaveLength(1);
    expect(isolatedReport.errors[0]?.message).not.toContain(faultCode);
    expect(isolatedReport.errors[0]?.message).not.toContain('https://secret-redis.upstash.io');
    expect(isolatedReport.errors[0]?.message).not.toContain('tok123');
    expect(isolatedReport.errors[0]?.message).not.toContain(`asesmerdeka:sync:v1:${faultCode}`);

    // Sanitizer unit assertion
    const sanitizedSample = sanitizeDiagnosticText(
      `GET https://upstash.example/x Bearer abc.def ${faultCode} asesmerdeka:seats:v1:${faultCode}`
    );
    expect(sanitizedSample).toContain('[REDACTED_URL]');
    expect(sanitizedSample).toContain('Bearer [REDACTED]');
    expect(sanitizedSample).toContain('[REDACTED_REDIS_KEY]');
    expect(sanitizedSample).not.toContain(faultCode);

    // Production active runtime blocks backfill simulation with HTTP 403
    process.env.VERCEL_ENV = 'production';
    delete process.env.VERCEL_GIT_COMMIT_REF;
    const prodBackfill = await invokeHandler(adminPortalHandler, {
      body: { adminPin: TEST_ADMIN_PIN, action: 'simulate_workspace_retention_backfill' },
    });
    expect(prodBackfill.statusCode).toBe(403);
    expect(prodBackfill.body.reason).toBe('PRODUCTION_BACKFILL_BLOCKED');
    await expect(simulateWorkspaceRetentionBackfill()).rejects.toMatchObject({
      statusCode: 403,
      reason: 'PRODUCTION_BACKFILL_BLOCKED',
    });

    // Double check vercel.json has no cron scheduled
    const vercelCfg = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8')
    ) as { crons?: unknown[] };
    expect(vercelCfg.crons).toBeUndefined();
  });

  it('Section 9: Enforces Gen 1 compatibility, Gen 2 isolation, HTTP 409/410 contracts, auto-sync freeze, explicit init confirmation, and zero localStorage deletion', async () => {
    // 1. Cleaned Gen 1 workspace returns HTTP 410 WORKSPACE_CLEANED_RETENTION_EXPIRED for bound owner device (403 for unbound device)
    const cleanedOnlyCode = await createLicenseViaAdmin({
      planType: 'regular_annual',
      label: 'Guru Cleaned 410',
      expiresAt: '2026-01-01T00:00:00.000Z',
    });
    seedCustomerWithWorkspace(sim, {
      code: cleanedOnlyCode,
      expiresAt: '2026-01-01T00:00:00.000Z',
      workspaceGeneration: 1,
      workspaceCleanupState: 'cleaned',
      lastCleanedGeneration: 1,
    });
    const res410Owner = await invokeHandler(cloudSyncHandler, {
      body: { action: 'pull', licenseCode: cleanedOnlyCode, deviceId: 'DEV-SEED-1' },
    });
    expect(res410Owner.statusCode).toBe(410);
    expect(res410Owner.body.code).toBe('WORKSPACE_CLEANED_RETENTION_EXPIRED');
    expect(res410Owner.body.workspaceCleaned).toBe(true);

    const res403Foreign = await invokeHandler(cloudSyncHandler, {
      body: { action: 'pull', licenseCode: cleanedOnlyCode, deviceId: 'DEV-FOREIGN-ATTACKER' },
    });
    expect(res403Foreign.statusCode).toBe(403);

    // 2. Client Generation 1 <-> Gen 2 mismatch guard, auto-sync suppression, and zero localStorage deletion
    const code = await createLicenseViaAdmin({
      planType: 'regular_annual',
      label: 'Guru Continuity 145F',
    });
    localStorage.setItem('asesmerdeka_device_id', 'DEV-GEN-145F');
    const ver = await licenseManager.verifyLicenseOnline(code, 'DEV-GEN-145F');
    expect(ver.valid).toBe(true);
    const act = licenseManager.activateLicense(code, { expiresAt: ver.expiresAt || undefined });
    expect(act.success).toBe(true);
    expect(getLocalWorkspaceGeneration(code)).toBe(1);

    const profile: SchoolProfile = {
      schoolId: 'sch_145f_cont',
      instansiDinas: 'Dinas Validasi 145F',
      namaSekolah: 'SDN Continuity',
      alamatSekolah: 'Jl. Validasi No. 90',
      jenjang: 'SD/MI',
      kelasUtama: '5',
      rombelAktif: '5A',
      daftarRombel: ['5A'],
      mataPelajaranUtama: 'Matematika',
      namaGuru: 'Pak Hadi',
      nipGuru: '19870101',
      namaKepalaSekolah: 'Kepala Sekolah 145F',
      nipKepalaSekolah: '19700101',
      kotaSekolah: 'Semarang',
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
      basePlan.tpList.slice(0, 1),
      profile
    );
    saveTeacherSyncPin('HADI');

    // Verify Gen 1 backward-compatible :MAIN key works cleanly
    const gen1Push = await pushWorkspaceToCloud(code);
    expect(gen1Push.ok).toBe(true);
    expect(sim.kv.has(`asesmerdeka:sync:v1:${code}:MAIN`)).toBe(true);
    const savedLocalSnapshot = collectWorkspaceSyncEntries();

    // Check client handling of HTTP 410 when workspace transitions to cleaned before renewal
    const seatKey = `asesmerdeka:seats:v1:${code}`;
    const seatCleaned = JSON.parse(sim.kv.get(seatKey)!);
    seatCleaned.workspaceCleanupState = 'cleaned';
    sim.kv.set(seatKey, JSON.stringify(seatCleaned));
    const client410Pull = await pullWorkspaceFromCloud(code);
    expect(client410Pull.ok).toBe(false);
    expect(client410Pull.statusCode).toBe(410);
    expect(client410Pull.workspaceCleaned).toBe(true);
    expect(collectWorkspaceSyncEntries()).toEqual(savedLocalSnapshot);

    // Renew post-clean -> server moves to Gen 2, stale Gen 1 client blocked with 409 without 3-way merge or deleting localStorage
    await invokeHandler(adminPortalHandler, {
      body: { adminPin: TEST_ADMIN_PIN, action: 'renew_license', licenseCode: code },
    });
    expect(JSON.parse(sim.kv.get(seatKey)!).workspaceGeneration).toBe(2);

    const stalePush = await pushWorkspaceToCloud(code);
    expect(stalePush.ok).toBe(false);
    expect(stalePush.statusCode).toBe(409);
    expect(stalePush.conflict).toBe(false);
    expect(stalePush.generationMismatch).toBe(true);
    expect(stalePush.backupWarningRequired).toBe(true);
    expect(getPendingCloudConflict()).toBeNull();
    expect(collectWorkspaceSyncEntries()).toEqual(savedLocalSnapshot);

    // Subsequent auto-sync stays blocked even after local changes
    const autoPushAfterEdit = await pushWorkspaceToCloud(code, undefined, {
      isAutoSync: true,
      entriesOverride: { ...savedLocalSnapshot, extra_note: 'offline edit' },
    });
    expect(autoPushAfterEdit.ok).toBe(false);
    expect(autoPushAfterEdit.generationMismatch).toBe(true);

    // Explicit confirmation + backup acknowledgement gating
    const mismatchStatus = detectWorkspaceGenerationMismatch(code, 2);
    expect(mismatchStatus.mismatch).toBe(true);
    expect(mismatchStatus.backupWarningRequired).toBe(true);

    const denyNoConfirm = initializeNewClientWorkspaceGeneration({
      licenseCode: code,
      targetGeneration: 2,
      userConfirmedNewWorkspace: false,
      backupAcknowledged: true,
    });
    expect(denyNoConfirm.ok).toBe(false);
    expect(getLocalWorkspaceGeneration(code)).toBe(1);

    const confirmBoth = initializeNewClientWorkspaceGeneration({
      licenseCode: code,
      targetGeneration: 2,
      userConfirmedNewWorkspace: true,
      backupAcknowledged: true,
    });
    expect(confirmBoth.ok).toBe(true);
    expect(getLocalWorkspaceGeneration(code)).toBe(2);
    expect(getPreConflictBackup()?.reason).toBe('pre_resolution');
    expect(collectWorkspaceSyncEntries()).toEqual(savedLocalSnapshot);

    // Pushing under Gen 2 uses isolated :gen_2: keyspace while Gen 1 key stays isolated
    const gen2Push = await pushWorkspaceToCloud(code);
    expect(gen2Push.ok).toBe(true);
    expect(gen2Push.workspaceGeneration).toBe(2);
    expect(sim.kv.has(`asesmerdeka:sync:v1:${code}:gen_2:MAIN`)).toBe(true);
  });
});
