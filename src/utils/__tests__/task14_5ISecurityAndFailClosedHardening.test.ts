import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPartitionedMockState, executePartitionedMockCommand } from './helpers/upstashPartitionedMock';

// @ts-expect-error serverless JS module
import activateLicenseHandler, {
  REGISTRY_REDIS_KEY,
  RETENTION_CLEANUP_DUE_REDIS_KEY,
  clearLocalRetentionStores,
  clearResetSeatsRateLimitStore,
  generateOrderLicenseCodeServer,
  generateStagingLicenseCode,
  localCustomerRenewalRefStore,
  localLicenseRegistryStore,
  localPaymentOrderStore,
  localResellerPaymentRefStore,
  localRevokedLicensesSet,
  localSeatMemoryStore,
  localStagingRevokedLicensesSet,
  localWebhookTransactionStore,
  savePaymentOrderRecord,
  saveWebhookTransactionRecord,
} from '../../../api/activate-license.js';
// @ts-expect-error serverless JS module
import adminPortalHandler, { clearAdminPortalRateLimitStore } from '../../../api/admin-portal.js';
// @ts-expect-error serverless JS module
import cloudSyncHandler, {
  clearCloudSyncRateLimitStore,
  clearLocalDevCloudSyncStore,
} from '../../../api/cloud-sync.js';
// @ts-expect-error serverless JS module
import feedbackReportsHandler, { clearLocalFeedbackStore } from '../../../api/feedback-reports.js';
// @ts-expect-error serverless JS module
import sharedCurriculumHandler, {
  localSharedCurriculumStore,
} from '../../../api/shared-curriculum.js';
// @ts-expect-error serverless JS module
import {
  isLiveProductionRuntime,
  registerRetentionRuntimeDefaults,
} from '../../../api/_lib/workspaceRetention.js';

const MOCK_REDIS_URL = 'https://mock-145i.upstash.test';
const MOCK_REDIS_TOKEN = 'mock-token-145i-never-leak';
const TEST_ADMIN_PIN = 'TEST_PIN_145I_STRONG!';
const TEST_PEPPER = 'Task145ICloudSyncPepper_UltraStrong_2026!';
const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;

interface MockRes {
  statusCode: number;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

async function invokeHandler(
  handler: (req: unknown, res: unknown) => Promise<unknown>,
  reqOverrides: {
    method?: string;
    url?: string;
    query?: Record<string, string>;
    body?: Record<string, unknown>;
    headers?: Record<string, string>;
    socket?: { remoteAddress?: string };
  } = {}
): Promise<MockRes> {
  const out: MockRes = { statusCode: 200, headers: {}, body: null };
  const res = {
    setHeader(k: string, v: string) {
      out.headers[k.toLowerCase()] = String(v);
      return res;
    },
    status(code: number) {
      out.statusCode = code;
      return res;
    },
    json(payload: Record<string, unknown>) {
      out.body = payload;
      return res;
    },
    end() {
      return res;
    },
  };
  await handler(
    {
      method: reqOverrides.method || 'POST',
      url: reqOverrides.url || '/api/test',
      query: reqOverrides.query || {},
      headers: reqOverrides.headers || {},
      body: reqOverrides.body || {},
      socket: reqOverrides.socket || { remoteAddress: '10.14.5.9' },
    },
    res
  );
  return out;
}

class Task145IUpstashSim {
  kv = new Map<string, string>();
  zsets = new Map<string, Map<string, number>>();
  partState = createPartitionedMockState(this.kv, this.zsets);
  fenceKeysSeen: string[] = [];
  lockKeysSeen: string[] = [];
  fencedWritesSeen = 0;
  zremCalls: string[] = [];
  registryLuaCalls = 0;
  forceFailOnGetRegistry = false;
  forceFailOnSet = false;
  forceStaleFenceOnce = false;
  forceHangFetch = false;

  handle = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (this.forceHangFetch) {
      return await new Promise<Response>((_, reject) => {
        const abort = () => {
          const err = new Error('The operation was aborted.');
          err.name = 'AbortError';
          reject(err);
        };
        if (init?.signal?.aborted) {
          abort();
          return;
        }
        init?.signal?.addEventListener('abort', abort, { once: true });
      });
    }

    const url = String(input);
    if (url.includes('/get/')) {
      const key = decodeURIComponent(url.split('/get/')[1].split('?')[0]);
      if (this.forceFailOnGetRegistry && key === REGISTRY_REDIS_KEY) {
        return new Response(JSON.stringify({ error: 'simulated redis get outage' }), {
          status: 503,
        });
      }
      return new Response(JSON.stringify({ result: this.kv.get(key) ?? null }), { status: 200 });
    }
    if (url.includes('/set/')) {
      if (this.forceFailOnSet) {
        return new Response(JSON.stringify({ error: 'simulated redis set outage' }), {
          status: 503,
        });
      }
      const key = decodeURIComponent(url.split('/set/')[1].split('?')[0]);
      this.kv.set(key, String(init?.body || ''));
      return new Response(JSON.stringify({ result: 'OK' }), { status: 200 });
    }
    if (url.includes('/del/')) {
      const key = decodeURIComponent(url.split('/del/')[1].split('?')[0]);
      const existed = this.kv.delete(key) ? 1 : 0;
      return new Response(JSON.stringify({ result: existed }), { status: 200 });
    }

    if (init?.method === 'POST' && init.body) {
      const cmd = JSON.parse(String(init.body)) as unknown[];
      const op = String(cmd[0] || '').toUpperCase();
      if (['HGET', 'HSET', 'HMGET', 'HGETALL', 'SADD', 'SREM', 'SMEMBERS', 'ZREVRANGE', 'ZCARD'].includes(op)) {
        if (this.forceFailOnGetRegistry && (op === 'HGET' || op === 'HMGET' || op === 'HGETALL' || op === 'ZREVRANGE')) {
          return new Response(JSON.stringify({ error: 'simulated redis get outage' }), { status: 503 });
        }
        const pRes = executePartitionedMockCommand(this.partState, cmd);
        return new Response(JSON.stringify({ result: pRes.result }), { status: 200 });
      }
      if (op === 'EVAL') {
        const script = String(cmd[1] || '');
        if (script.includes('ASESMERDEKA_UPSERT_PARTITIONED_REGISTRY_V2')) {
          this.registryLuaCalls += 1;
          const pRes = executePartitionedMockCommand(this.partState, cmd);
          return new Response(JSON.stringify({ result: pRes.result }), { status: 200 });
        }
        const numKeys = Number(cmd[2] || 0);
        const keys = cmd.slice(3, 3 + numKeys).map(String);
        const args = cmd.slice(3 + numKeys).map((v) => String(v ?? ''));

        if (script.includes('ASESMERDEKA_MULTI_LOCK') || (script.includes("redis.call('INCR'") && script.includes("'ACQUIRED'"))) {
          const lockCount = Number(args[0] || 1);
          const lockKeys = keys.slice(0, lockCount);
          const fenceKey = keys[lockCount];
          const owner = args[1] || 'OWNER';
          this.lockKeysSeen.push(...lockKeys);
          if (fenceKey) this.fenceKeysSeen.push(fenceKey);
          for (const lk of lockKeys) {
            this.kv.set(lk, owner);
          }
          const nextFence = (Number(this.kv.get(fenceKey)) || 0) + 1;
          this.kv.set(fenceKey, String(nextFence));
          return new Response(JSON.stringify({ result: ['ACQUIRED', String(nextFence)] }), {
            status: 200,
          });
        }

        if (script.includes('RELEASE') || script.includes("if redis.call('GET', KEYS[i]) == owner")) {
          const owner = args[0] || '';
          for (const lk of keys) {
            if (this.kv.get(lk) === owner) this.kv.delete(lk);
          }
          return new Response(JSON.stringify({ result: 1 }), { status: 200 });
        }

        if (script.includes('ASESMERDEKA_FENCED_RECORD_WRITE')) {
          this.fencedWritesSeen += 1;
          if (this.forceStaleFenceOnce) {
            this.forceStaleFenceOnce = false;
            return new Response(JSON.stringify({ result: ['STALE_FENCE'] }), { status: 200 });
          }
          const [recordKey, lockKey, zsetKey] = keys;
          const [owner, expectedFenceStr, nextJson, retentionOp, retentionMember, retentionScore] =
            args;
          if (lockKey && lockKey !== 'asesmerdeka:noop:lock') {
            if (this.kv.get(lockKey) !== owner) {
              return new Response(JSON.stringify({ result: ['LOCK_LOST'] }), { status: 200 });
            }
          }
          const curRaw = this.kv.get(recordKey);
          if (curRaw && Number(expectedFenceStr) > 0) {
            const curObj = JSON.parse(curRaw) as { fenceToken?: number };
            if ((Number(curObj.fenceToken) || 0) > Number(expectedFenceStr)) {
              return new Response(JSON.stringify({ result: ['STALE_FENCE'] }), { status: 200 });
            }
          }
          this.kv.set(recordKey, nextJson);
          if (zsetKey && retentionOp === 'ZADD' && retentionMember) {
            if (!this.zsets.has(zsetKey)) this.zsets.set(zsetKey, new Map());
            this.zsets.get(zsetKey)!.set(retentionMember, Number(retentionScore));
          } else if (zsetKey && retentionOp === 'ZREM' && retentionMember) {
            this.zsets.get(zsetKey)?.delete(retentionMember);
            this.zremCalls.push(retentionMember);
          }
          return new Response(JSON.stringify({ result: ['OK', ''] }), { status: 200 });
        }

        if (script.includes('ASESMERDEKA_ATOMIC_SEAT_CAS_V1')) {
          const [seatKey, , zsetKey] = keys;
          const nextJson = args[4];
          const retentionOp = args[5];
          const retentionMember = args[6];
          const retentionScore = args[7];
          this.kv.set(seatKey, nextJson);
          if (zsetKey && retentionOp === 'ZADD' && retentionMember) {
            if (!this.zsets.has(zsetKey)) this.zsets.set(zsetKey, new Map());
            this.zsets.get(zsetKey)!.set(retentionMember, Number(retentionScore));
          } else if (zsetKey && retentionOp === 'ZREM' && retentionMember) {
            this.zsets.get(zsetKey)?.delete(retentionMember);
            this.zremCalls.push(retentionMember);
          }
          return new Response(JSON.stringify({ result: ['OK', ''] }), { status: 200 });
        }

        if (script.includes('ASESMERDEKA_SYNC_RETENTION_ZSET_V1')) {
          const zsetKey = keys[0];
          const [zOp, member, score] = args;
          if (!this.zsets.has(zsetKey)) this.zsets.set(zsetKey, new Map());
          if (zOp === 'ZADD' && member) {
            this.zsets.get(zsetKey)!.set(member, Number(score));
          } else if (zOp === 'ZREM' && member) {
            this.zsets.get(zsetKey)!.delete(member);
            this.zremCalls.push(member);
          }
          return new Response(JSON.stringify({ result: ['OK'] }), { status: 200 });
        }

        if (script.includes('ASESMERDEKA_UPSERT_ADMIN_REGISTRY_V1')) {
          this.registryLuaCalls += 1;
          const registryKey = keys[0];
          const patch = JSON.parse(args[0] || '{}') as {
            code?: string;
            replaceEntry?: Record<string, unknown>;
            newEntry?: Record<string, unknown>;
          };
          const curRaw = this.kv.get(registryKey);
          const list = curRaw ? (JSON.parse(curRaw) as Array<Record<string, unknown>>) : [];
          const entry = patch.replaceEntry || patch.newEntry;
          const idx = list.findIndex((item) => item && item.code === patch.code);
          if (idx >= 0) {
            list[idx] = patch.replaceEntry ? (entry as Record<string, unknown>) : { ...list[idx], ...patch };
          } else if (entry) {
            list.unshift(entry);
          }
          this.kv.set(registryKey, JSON.stringify(list));
          return new Response(JSON.stringify({ result: ['OK'] }), { status: 200 });
        }

        if (script.includes('ASESMERDEKA_RATE_LIMIT_V1')) {
          return new Response(JSON.stringify({ result: [0, -1] }), { status: 200 });
        }
      }
    }

    return new Response(JSON.stringify({ result: null }), { status: 200 });
  };
}

describe('Task 14.5I — Data Integrity, Fail-Closed Redis, Atomic Seat Fencing & Admin PIN Hardening', () => {
  const originalFetch = globalThis.fetch;
  const savedEnv = { ...process.env };
  let sim: Task145IUpstashSim;

  function enableMockRedis() {
    process.env.UPSTASH_REDIS_REST_URL = MOCK_REDIS_URL;
    process.env.UPSTASH_REDIS_REST_TOKEN = MOCK_REDIS_TOKEN;
    globalThis.fetch = vi.fn(sim.handle) as typeof fetch;
  }

  function disableRedisEnv() {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
  }

  beforeEach(() => {
    sim = new Task145IUpstashSim();
    localSeatMemoryStore.clear();
    localLicenseRegistryStore.length = 0;
    localRevokedLicensesSet.clear();
    localStagingRevokedLicensesSet.clear();
    localPaymentOrderStore.clear();
    localWebhookTransactionStore.clear();
    localResellerPaymentRefStore.clear();
    localCustomerRenewalRefStore.clear();
    localSharedCurriculumStore.clear();
    clearLocalRetentionStores();
    clearLocalDevCloudSyncStore();
    clearCloudSyncRateLimitStore();
    clearAdminPortalRateLimitStore();
    clearResetSeatsRateLimitStore();
    clearLocalFeedbackStore();

    process.env = { ...savedEnv };
    process.env.ADMIN_PIN = TEST_ADMIN_PIN;
    process.env.CLOUD_SYNC_PIN_PEPPER = TEST_PEPPER;
    process.env.VERCEL_ENV = 'production';
    process.env.NODE_ENV = 'production';
    delete process.env.VERCEL_GIT_COMMIT_REF;
    delete process.env.UPSTASH_FETCH_TIMEOUT_MS;
    disableRedisEnv();
    globalThis.fetch = vi.fn(sim.handle) as typeof fetch;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    process.env = { ...savedEnv };
  });

  it('RISK-04: returns HTTP 503 fail-closed in Production when Redis env is missing across all 5 API routes', async () => {
    const code = generateOrderLicenseCodeServer('regular_annual', 'FAILCL01');

    const activateRes = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: code, deviceId: 'DEV-FC-1' },
    });
    expect(activateRes.statusCode).toBe(503);
    expect(activateRes.body?.reason).toBe('REDIS_NOT_CONFIGURED_IN_PRODUCTION');

    const adminRes = await invokeHandler(adminPortalHandler, {
      body: { action: 'list_licenses', adminPin: TEST_ADMIN_PIN },
    });
    expect(adminRes.statusCode).toBe(503);
    expect(adminRes.body?.reason).toBe('REDIS_NOT_CONFIGURED_IN_PRODUCTION');

    const syncRes = await invokeHandler(cloudSyncHandler, {
      body: { action: 'pull', licenseCode: code, deviceId: 'DEV-FC-1' },
    });
    expect(syncRes.statusCode).toBe(503);
    expect(syncRes.body?.redisUnavailable).toBe(true);

    const sharedRes = await invokeHandler(sharedCurriculumHandler, {
      method: 'GET',
      query: {
        type: 'modul',
        jenjang: 'SD',
        kelas: '4',
        mapel: 'Matematika',
        tpKode: 'TP-1',
        materiPokok: 'Pecahan',
      },
    });
    expect(sharedRes.statusCode).toBe(503);
    expect(sharedRes.body?.redisUnavailable).toBe(true);

    const feedbackRes = await invokeHandler(feedbackReportsHandler, {
      method: 'GET',
      headers: { 'x-admin-pin': TEST_ADMIN_PIN },
    });
    expect(feedbackRes.statusCode).toBe(503);
    expect(feedbackRes.body?.redisUnavailable).toBe(true);
  });

  it('RISK-04 & RISK-07: upstream Redis registry read error fails closed (503) without overwriting existing registry with []', async () => {
    enableMockRedis();
    const existingCode = generateOrderLicenseCodeServer('regular_annual', 'PRESRV01');
    sim.kv.set(
      REGISTRY_REDIS_KEY,
      JSON.stringify([{ code: existingCode, label: 'Existing', environment: 'production' }])
    );

    sim.forceFailOnGetRegistry = true;
    const listFail = await invokeHandler(adminPortalHandler, {
      body: { action: 'list_licenses', adminPin: TEST_ADMIN_PIN },
    });
    expect(listFail.statusCode).toBe(503);
    expect(listFail.body?.reason).toBe('REDIS_REGISTRY_READ_FAILED');

    const persisted = JSON.parse(sim.kv.get(REGISTRY_REDIS_KEY) || '[]') as Array<{ code: string }>;
    expect(persisted.some((r) => r.code === existingCode)).toBe(true);

    sim.forceFailOnGetRegistry = false;
    sim.forceFailOnSet = true;
    const feedbackWriteFail = await invokeHandler(feedbackReportsHandler, {
      method: 'POST',
      body: { category: 'bug', description: 'Redis write outage test' },
    });
    expect(feedbackWriteFail.statusCode).toBe(503);
    expect(feedbackWriteFail.body?.reason).toBe('REDIS_FEEDBACK_WRITE_FAILED');
  });

  it('RISK-02 & RISK-07: renewal uses canonical SEAT fence key, LUA_FENCED_RECORD_WRITE, rejects stale fence (409), and preserves unrelated registry entries atomically', async () => {
    enableMockRedis();
    const unrelatedCode = generateOrderLicenseCodeServer('regular_annual', 'UNREL01');
    sim.kv.set(
      REGISTRY_REDIS_KEY,
      JSON.stringify([{ code: unrelatedCode, label: 'Unrelated', environment: 'production' }])
    );

    const createRes = await invokeHandler(adminPortalHandler, {
      body: {
        action: 'create_license',
        adminPin: TEST_ADMIN_PIN,
        planType: 'regular_annual',
        label: 'Teacher Fenced',
        count: 1,
      },
    });
    expect(createRes.statusCode).toBe(200);
    const createdList = createRes.body!.created as Array<{ code: string }>;
    const createdCode = createdList[0].code;
    expect(sim.registryLuaCalls).toBeGreaterThanOrEqual(1);

    const v2Hash = sim.partState.hashes.get('asesmerdeka:admin:license_registry:v2:items');
    expect(v2Hash?.has(createdCode)).toBe(true);
    const regAfterCreate = JSON.parse(sim.kv.get(REGISTRY_REDIS_KEY) || '[]') as Array<{
      code: string;
    }>;
    expect(regAfterCreate.some((r) => r.code === unrelatedCode)).toBe(true);

    // Activate seat first
    const actRes = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: createdCode, deviceId: 'DEV-FENCE-1' },
    });
    expect(actRes.statusCode).toBe(200);

    // Simulate stale fence conflict during direct renewal
    sim.fencedWritesSeen = 0;
    sim.forceStaleFenceOnce = true;
    const staleRenew = await invokeHandler(adminPortalHandler, {
      body: {
        action: 'renew_license',
        adminPin: TEST_ADMIN_PIN,
        licenseCode: createdCode,
        renewalRef: 'REN-STALE-145I',
      },
    });
    expect(staleRenew.statusCode).toBe(409);
    expect(staleRenew.body?.conflict).toBe(true);
    expect(sim.fencedWritesSeen).toBe(1);
    expect(sim.fenceKeysSeen).toContain(`asesmerdeka:fence:v1:SEAT:${createdCode}`);

    // Clean fenced renewal succeeds with server UTC +365d even if client spoofs expiresAt
    const spoofed = '2099-12-31T23:59:59.000Z';
    const beforeMs = Date.now();
    const okRenew = await invokeHandler(adminPortalHandler, {
      body: {
        action: 'renew_license',
        adminPin: TEST_ADMIN_PIN,
        licenseCode: createdCode,
        renewalRef: 'REN-OK-145I',
        expiresAt: spoofed,
      },
    });
    const afterMs = Date.now();
    expect(okRenew.statusCode).toBe(200);
    const expMs = Date.parse(String(okRenew.body?.expiresAt || ''));
    expect(expMs).toBeGreaterThanOrEqual(beforeMs + ONE_YEAR_MS - 1000);
    expect(expMs).toBeLessThanOrEqual(afterMs + ONE_YEAR_MS + 1000);
    expect(Array.isArray(okRenew.body?.renewalHistory)).toBe(true);

    // Legacy non-RG26 code also ignores spoofed expiresAt and appends renewalHistory
    const legacyCode = generateOrderLicenseCodeServer('individu', 'LEG145I');
    const legBefore = Date.now();
    const legRenew = await invokeHandler(adminPortalHandler, {
      body: {
        action: 'renew_license',
        adminPin: TEST_ADMIN_PIN,
        licenseCode: legacyCode,
        expiresAt: spoofed,
      },
    });
    const legAfter = Date.now();
    expect(legRenew.statusCode).toBe(200);
    const legExpMs = Date.parse(String(legRenew.body?.expiresAt || ''));
    expect(legExpMs).toBeGreaterThanOrEqual(legBefore + ONE_YEAR_MS - 1000);
    expect(legExpMs).toBeLessThanOrEqual(legAfter + ONE_YEAR_MS + 1000);
    const legHistory = legRenew.body!.renewalHistory as unknown[];
    expect(legHistory.length).toBe(1);
  });

  it('RISK-03: regular_annual mints expiresAt=null without ZADD until first activation; verify_payment_order without deviceId returns null; delete_license executes ZREM', async () => {
    enableMockRedis();
    const createRes = await invokeHandler(adminPortalHandler, {
      body: {
        action: 'create_license',
        adminPin: TEST_ADMIN_PIN,
        planType: 'regular_annual',
        label: 'Unactivated Regular',
        count: 1,
      },
    });
    expect(createRes.statusCode).toBe(200);
    const mintedList = createRes.body!.created as Array<{ code: string; expiresAt: string | null }>;
    const code = mintedList[0].code;
    const minted = mintedList[0];
    expect(minted.expiresAt).toBeNull();
    expect(sim.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY)?.has(code) ?? false).toBe(false);

    // First activation starts 365-day clock and indexes in ZSET
    const actRes = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: code, deviceId: 'DEV-FIRST-365' },
    });
    expect(actRes.statusCode).toBe(200);
    expect(typeof actRes.body?.expiresAt).toBe('string');
    expect(sim.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY)?.has(code)).toBe(true);

    // verify_payment_order without deviceId returns expiresAt: null + activationStartsValidity: true
    const orderCode = generateOrderLicenseCodeServer('regular_annual', 'VPO145I');
    await savePaymentOrderRecord('INV-145I-NODEV', {
      orderId: 'INV-145I-NODEV',
      invoiceId: 'INV-145I-NODEV',
      planId: 'regular_annual',
      planType: 'regular_annual',
      baseAmount: 149000,
      status: 'paid',
      transactionId: 'TXN-145I-NODEV',
      licenseCode: orderCode,
      buyerEmail: 'test@sekolah.test',
    });
    await saveWebhookTransactionRecord('TXN-145I-NODEV', {
      transactionId: 'TXN-145I-NODEV',
      orderId: 'INV-145I-NODEV',
      invoiceId: 'INV-145I-NODEV',
      licenseCode: orderCode,
      planType: 'regular_annual',
      amount: 149000,
      status: 'paid',
    });
    const vpoRes = await invokeHandler(activateLicenseHandler, {
      body: {
        action: 'verify_payment_order',
        invoiceId: 'INV-145I-NODEV',
        transactionId: 'TXN-145I-NODEV',
      },
    });
    expect(vpoRes.statusCode).toBe(200);
    expect(vpoRes.body?.expiresAt).toBeNull();
    expect(vpoRes.body?.activationStartsValidity).toBe(true);

    // delete_license executes ZREM on cleanup_due:v1
    const delRes = await invokeHandler(adminPortalHandler, {
      body: { action: 'delete_license', adminPin: TEST_ADMIN_PIN, licenseCode: code },
    });
    expect(delRes.statusCode).toBe(200);
    expect(sim.zremCalls).toContain(code);
    expect(sim.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY)?.has(code) ?? false).toBe(false);
  });

  it('RISK-13: missing ADMIN_PIN in prod/preview fails closed (503) rejecting hardcoded PIN; ?adminPin= rejected (400); reset_seats enforces ADMIN_PIN & rate limit (429)', async () => {
    enableMockRedis();
    const code = generateOrderLicenseCodeServer('regular_annual', 'AUTH145I');

    // 1. Missing ADMIN_PIN in production & preview rejects even legacy hardcoded PIN
    delete process.env.ADMIN_PIN;
    process.env.ASESMERDEKA_STAGING_LICENSE_SIGNING_SECRET =
      'Task145I_Staging_Signing_Secret_TestOnly_2026!';
    for (const envMode of ['production', 'preview'] as const) {
      process.env.VERCEL_ENV = envMode;
      process.env.VERCEL_GIT_COMMIT_REF = envMode === 'preview' ? 'staging' : 'main';
      const targetCode =
        envMode === 'preview' ? generateStagingLicenseCode('RG26', 'AUTH145I') : code;

      const adm = await invokeHandler(adminPortalHandler, {
        body: { action: 'auth', adminPin: '141317!@#' },
      });
      expect(adm.statusCode, envMode).toBe(503);
      expect(adm.body?.reason, envMode).toBe('ADMIN_PIN_NOT_CONFIGURED');

      const fb = await invokeHandler(feedbackReportsHandler, {
        method: 'GET',
        headers: { 'x-admin-pin': '141317!@#' },
      });
      expect(fb.statusCode, envMode).toBe(503);
      expect(fb.body?.reason, envMode).toBe('ADMIN_PIN_NOT_CONFIGURED');

      const rst = await invokeHandler(activateLicenseHandler, {
        body: { action: 'reset_seats', licenseCode: targetCode, adminPin: '141317!@#' },
      });
      expect(rst.statusCode, envMode).toBe(503);
      expect(rst.body?.reason, envMode).toBe('ADMIN_PIN_NOT_CONFIGURED');
    }

    // 2. Query string ?adminPin= rejected (400) even with valid ADMIN_PIN
    process.env.VERCEL_ENV = 'production';
    delete process.env.VERCEL_GIT_COMMIT_REF;
    process.env.ADMIN_PIN = TEST_ADMIN_PIN;

    const fbQuery = await invokeHandler(feedbackReportsHandler, {
      method: 'GET',
      url: `/api/feedback-reports?adminPin=${encodeURIComponent(TEST_ADMIN_PIN)}`,
      query: { adminPin: TEST_ADMIN_PIN },
    });
    expect(fbQuery.statusCode).toBe(400);
    expect(fbQuery.body?.reason).toBe('QUERY_PIN_FORBIDDEN');

    const fbHeader = await invokeHandler(feedbackReportsHandler, {
      method: 'GET',
      headers: { 'x-admin-pin': TEST_ADMIN_PIN },
    });
    expect(fbHeader.statusCode).toBe(200);

    // 3. reset_seats enforces ADMIN_PIN & rate limits after 5 wrong attempts (429)
    for (let i = 0; i < 5; i++) {
      const bad = await invokeHandler(activateLicenseHandler, {
        body: { action: 'reset_seats', licenseCode: code, adminPin: `WRONG-${i}` },
        socket: { remoteAddress: '10.14.5.77' },
      });
      expect(bad.statusCode).toBe(403);
    }
    const locked = await invokeHandler(activateLicenseHandler, {
      body: { action: 'reset_seats', licenseCode: code, adminPin: TEST_ADMIN_PIN },
      socket: { remoteAddress: '10.14.5.77' },
    });
    expect(locked.statusCode).toBe(429);
    expect(locked.body?.rateLimited).toBe(true);

    // Different IP with correct PIN executes fenced reset cleanly
    const okReset = await invokeHandler(activateLicenseHandler, {
      body: { action: 'reset_seats', licenseCode: code, adminPin: TEST_ADMIN_PIN },
      socket: { remoteAddress: '10.14.5.88' },
    });
    expect(okReset.statusCode).toBe(200);
    expect(sim.fencedWritesSeen).toBeGreaterThanOrEqual(1);
  });

  it('RISK-10 & RISK-11: aborts hanging Redis fetch via timeout -> 503, sanitizes catch 500 responses, and fixes isLiveProductionRuntime (||)', async () => {
    // 1. Timeout abort on hanging Redis fetch
    enableMockRedis();
    process.env.UPSTASH_FETCH_TIMEOUT_MS = '60';
    sim.forceHangFetch = true;
    const t0 = Date.now();
    const timedOut = await invokeHandler(adminPortalHandler, {
      body: { action: 'list_licenses', adminPin: TEST_ADMIN_PIN },
    });
    const elapsed = Date.now() - t0;
    expect(timedOut.statusCode).toBe(503);
    expect(elapsed).toBeLessThan(1500);
    sim.forceHangFetch = false;

    // 2. Sanitized catch 500 (never leak raw internal error message/token)
    const secretLeak = `LEAK_${MOCK_REDIS_TOKEN}_INTERNAL_STACK`;
    const throwingBody = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === 'adminPin') return TEST_ADMIN_PIN;
          if (prop === 'action') throw new Error(secretLeak);
          return undefined;
        },
      }
    );
    const act500 = await invokeHandler(activateLicenseHandler, {
      body: throwingBody as Record<string, unknown>,
    });
    expect(act500.statusCode).toBe(500);
    expect(JSON.stringify(act500.body)).not.toContain(secretLeak);
    expect(act500.body?.error).toBeUndefined();

    const adm500 = await invokeHandler(adminPortalHandler, {
      body: throwingBody as Record<string, unknown>,
    });
    expect(adm500.statusCode).toBe(500);
    expect(JSON.stringify(adm500.body)).not.toContain(secretLeak);

    const fbThrowing = new Proxy(
      {},
      {
        get() {
          throw new Error(secretLeak);
        },
      }
    );
    const fb500 = await invokeHandler(feedbackReportsHandler, {
      method: 'POST',
      body: fbThrowing as Record<string, unknown>,
    });
    expect(fb500.statusCode).toBe(500);
    expect(JSON.stringify(fb500.body)).not.toContain(secretLeak);

    const sc500 = await invokeHandler(sharedCurriculumHandler, {
      method: 'POST',
      body: fbThrowing as Record<string, unknown>,
    });
    expect(sc500.statusCode).toBe(500);
    expect(JSON.stringify(sc500.body)).not.toContain(secretLeak);

    // 3. isLiveProductionRuntime() uses OR (||) so non-Vercel NODE_ENV=production is treated as production
    registerRetentionRuntimeDefaults({
      resolveRuntimeEnvironment: () => 'production',
    });
    process.env.NODE_ENV = 'production';
    process.env.VERCEL_ENV = '';
    expect(isLiveProductionRuntime()).toBe(true);
  });
});
