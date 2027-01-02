import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPartitionedMockState,
  tryHandlePartitionedFetchRequest,
} from './helpers/upstashPartitionedMock';

// @ts-expect-error serverless JS module tested directly
import {
  RETENTION_CLEANUP_DUE_REDIS_KEY,
  RETENTION_WINDOW_MS,
  buildWorkspaceOwnedKeysRedisKey,
  deriveCustomerIdFromLicenseCode,
} from '../../../api/_lib/workspaceRetention.js';
// @ts-expect-error serverless JS module tested directly
import {
  CLEANUP_JOURNAL_ACTIVE_SET_KEY,
  CLEANUP_JOURNAL_TTL_SECONDS,
  createUpstashRedisCleanupClient,
  runRedisWorkspaceRetentionCleanup,
  resumeIncompleteCleanupJournals,
  handleWorkspaceRetentionCleanupCronRequest,
} from '../../../api/_lib/workspaceRetentionRedisCleanup.js';
// @ts-expect-error serverless JS module tested directly
import {
  REGISTRY_V2_HASH_KEY,
  upsertPartitionedRegistryEntry,
} from '../../../api/_lib/licenseRegistryStore.js';
// @ts-expect-error serverless JS module tested directly
import cloudSyncHandler from '../../../api/cloud-sync.js';
// @ts-expect-error serverless JS module tested directly
import { generateStagingLicenseCode } from '../../../api/activate-license.js';

const MOCK_URL = 'https://fase5-task145m.upstash.test';
const MOCK_TOKEN = 'synthetic-token-145m-never-real';
const VALID_CRON_SECRET = 'synth_cron_secret_at_least_32_characters_long_ok';
const DAY_MS = 24 * 60 * 60 * 1000;

function seedExpiredChunkedWorkspace(
  state: ReturnType<typeof createPartitionedMockState>,
  code: string,
  nowMs: number
) {
  const expIso = new Date(nowMs - RETENTION_WINDOW_MS - 10 * DAY_MS).toISOString();
  const baseKey = `asesmerdeka:sync:v1:${code}:MAIN`;
  const chunkHash = 'abcdef1234567890';
  const chunkKey = `${baseKey}:chk:${chunkHash}`;
  const manifestKey = buildWorkspaceOwnedKeysRedisKey(code, 1);

  state.kv.set(
    `asesmerdeka:seats:v1:${code}`,
    JSON.stringify({
      licenseCode: code,
      customerId: deriveCustomerIdFromLicenseCode(code),
      environment: 'staging',
      expiresAt: expIso,
      workspaceGeneration: 1,
      workspaceCleanupState: 'pending',
      fenceToken: 1,
      renewalHistory: [{ ref: 'REN-1' }],
      devices: ['DEV-KEEP'],
    })
  );
  state.kv.set(
    chunkKey,
    JSON.stringify({ sha256: chunkHash, payload: 'compressed-chunk-data' })
  );
  state.kv.set(
    baseKey,
    JSON.stringify({
      licenseCode: code,
      revision: 2,
      storageFormat: 'chunked_v1',
      chunkRefs: [{ hash: chunkHash, bytes: 120 }],
    })
  );
  state.kv.set(
    manifestKey,
    JSON.stringify({
      schemaVersion: 1,
      cleanLicenseCode: code,
      customerId: deriveCustomerIdFromLicenseCode(code),
      workspaceGeneration: 1,
      baseKeys: {
        [baseKey]: {
          storageFormat: 'chunked_v1',
          lastRevision: 2,
          activeChunkKeys: [chunkKey],
        },
      },
      chunkCatalog: {
        [chunkKey]: {
          baseKey,
          hash: chunkHash,
          state: 'active',
        },
      },
      updatedAt: expIso,
    })
  );

  if (!state.zsets.has(RETENTION_CLEANUP_DUE_REDIS_KEY)) {
    state.zsets.set(RETENTION_CLEANUP_DUE_REDIS_KEY, new Map());
  }
  state.zsets
    .get(RETENTION_CLEANUP_DUE_REDIS_KEY)!
    .set(code, Date.parse(expIso) + RETENTION_WINDOW_MS);

  return { expIso, baseKey, chunkKey, manifestKey };
}

function createMockRes() {
  const res: {
    statusCode: number;
    headers: Record<string, string>;
    body: Record<string, unknown>;
    setHeader: (k: string, v: string) => void;
    status: (code: number) => typeof res;
    json: (payload: Record<string, unknown>) => typeof res;
  } = {
    statusCode: 200,
    headers: {},
    body: {},
    setHeader(k: string, v: string) {
      res.headers[k] = v;
    },
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: Record<string, unknown>) {
      res.body = payload;
      return res;
    },
  };
  return res;
}

describe('Fase 5 / Task 14.5M — Upstash Redis Cleanup Client, Lua Locks, 6-Point Crash Recovery & Cron Security', () => {
  const originalFetch = globalThis.fetch;
  const savedEnv = { ...process.env };
  let state: ReturnType<typeof createPartitionedMockState>;
  const creds = { url: MOCK_URL, token: MOCK_TOKEN, configured: true };
  const nowMs = Date.parse('2027-06-01T00:00:00.000Z');

  beforeEach(() => {
    process.env = { ...savedEnv };
    process.env.VERCEL_ENV = 'preview';
    process.env.VERCEL_GIT_COMMIT_REF = 'staging';
    process.env.UPSTASH_REDIS_REST_URL = MOCK_URL;
    process.env.UPSTASH_REDIS_REST_TOKEN = MOCK_TOKEN;
    process.env.CRON_SECRET = VALID_CRON_SECRET;
    process.env.WORKSPACE_CLEANUP_ENABLED = 'true';
    delete process.env.WORKSPACE_CLEANUP_PROD_BACKUP_VERIFIED;

    state = createPartitionedMockState();
    state.kv.set('asesmerdeka:shared:cp:v1', '{"shared":"protected"}');

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input);
      const method = String(init?.method || 'GET').toUpperCase();
      if (method === 'GET' && urlStr.includes('/get/')) {
        const key = decodeURIComponent(urlStr.split('/get/')[1].split('?')[0]);
        return new Response(JSON.stringify({ result: state.kv.get(key) ?? null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'POST') {
        const handled = tryHandlePartitionedFetchRequest(state, urlStr, init?.body);
        if (handled) return handled;
      }
      return new Response(JSON.stringify({ result: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = { ...savedEnv };
    vi.restoreAllMocks();
  });

  it('cleans expired workspace with MGET/UNLINK batching, lease renewal, TTL journal, structured log, and preserves identity & shared keys', async () => {
    const code = 'ASM-STG2-RG26-CLN1-0001';
    const { baseKey, chunkKey, manifestKey } = seedExpiredChunkedWorkspace(state, code, nowMs);
    await upsertPartitionedRegistryEntry({
      creds,
      patch: {
        code,
        replaceEntry: { code, environment: 'staging', status: 'aktif', usedSeats: 1 },
      },
    });

    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const report = await runRedisWorkspaceRetentionCleanup({
      creds,
      runId: 'test_clean_1',
      nowMs,
      batchLimit: 5,
    });

    expect(report.ok).toBe(true);
    expect(report.cleanedCount).toBe(1);
    expect(report.errorCount).toBe(0);
    expect(report.shared_key_touched).toBe(0);
    expect(report.deletedKeyCount).toBe(3);
    expect(state.kv.has(chunkKey)).toBe(false);
    expect(state.kv.has(baseKey)).toBe(false);
    expect(state.kv.has(manifestKey)).toBe(false);
    expect(state.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY)?.has(code)).toBe(false);

    // Seat identity, renewalHistory, devices preserved & registry V2 updated
    const seatAfter = JSON.parse(state.kv.get(`asesmerdeka:seats:v1:${code}`)!);
    expect(seatAfter.workspaceCleanupState).toBe('cleaned');
    expect(seatAfter.renewalHistory).toEqual([{ ref: 'REN-1' }]);
    expect(seatAfter.devices).toEqual(['DEV-KEEP']);
    const regAfter = JSON.parse(state.hashes.get(REGISTRY_V2_HASH_KEY)!.get(code)!);
    expect(regAfter.workspaceCleanupState).toBe('cleaned');

    // Journal persisted with 30-day TTL and removed from active set
    const jKey = `asesmerdeka:retention:cleanup_journal:v1:${code}:gen_1`;
    expect(state.ttlMs?.get(jKey)).toBe(CLEANUP_JOURNAL_TTL_SECONDS * 1000);
    expect(state.sets.get(CLEANUP_JOURNAL_ACTIVE_SET_KEY)?.has(jKey)).toBeFalsy();

    // Shared curriculum untouched
    expect(state.kv.get('asesmerdeka:shared:cp:v1')).toBe('{"shared":"protected"}');

    // Structured log emitted with zero PII/raw license code
    const cleanupLogs = infoSpy.mock.calls
      .map((c) => String(c[0] || ''))
      .filter((l) => l.includes('cleanup_run_completed'));
    expect(cleanupLogs.length).toBeGreaterThanOrEqual(1);
    const parsedLog = JSON.parse(cleanupLogs[cleanupLogs.length - 1]);
    expect(parsedLog.errorCount).toBe(0);
    expect(parsedLog.shared_key_touched).toBe(0);
    expect(cleanupLogs[cleanupLogs.length - 1]).not.toContain(code);
  });

  it('enforces mutual exclusion vs SYNC_WS lock and parallel cleanup vs cleanup', async () => {
    const code = 'ASM-STG2-RG26-LOCK-0001';
    seedExpiredChunkedWorkspace(state, code, nowMs);

    // Hold SYNC_WS lock simulating an active Cloud Sync write
    state.kv.set(`asesmerdeka:lock:v1:SYNC_WS:${code}`, 'LOCK_CLOUDSYNC_WRITER');
    const blockedRes = await runRedisWorkspaceRetentionCleanup({
      creds,
      runId: 'test_sync_lock',
      nowMs,
      candidateCodes: [code],
    });
    expect(blockedRes.cleanedCount).toBe(0);
    expect(blockedRes.skippedCount).toBe(1);
    expect(blockedRes.candidates[0].status).toBe('SKIPPED_LOCK_CONTENTION');

    // Release SYNC_WS lock and run 2 concurrent cleanups
    state.kv.delete(`asesmerdeka:lock:v1:SYNC_WS:${code}`);
    const [r1, r2] = await Promise.all([
      runRedisWorkspaceRetentionCleanup({ creds, runId: 'par_1', nowMs, candidateCodes: [code] }),
      runRedisWorkspaceRetentionCleanup({ creds, runId: 'par_2', nowMs, candidateCodes: [code] }),
    ]);
    expect(r1.cleanedCount + r2.cleanedCount).toBe(1);
    expect(r1.errorCount + r2.errorCount).toBe(0);
  });

  it('recovers cleanly from all 6 crash points via persistent cleanup_journal and resume handler', async () => {
    const crashPoints = [
      'after_lock_acquire',
      'before_delete',
      'partial_chunk_delete',
      'manifest_delete',
      'seat_state_update',
      'retention_index_update',
    ];

    for (let idx = 0; idx < crashPoints.length; idx += 1) {
      const stage = crashPoints[idx];
      const code = `ASM-STG2-RG26-CRSH-000${idx}`;
      const { baseKey, chunkKey, manifestKey } = seedExpiredChunkedWorkspace(state, code, nowMs);

      let thrown = false;
      const failRes = await runRedisWorkspaceRetentionCleanup({
        creds,
        runId: `crash_${idx}`,
        nowMs,
        candidateCodes: [code],
        faultInjector: async (s: string) => {
          if (s === stage && !thrown) {
            thrown = true;
            const err = new Error(`INJECTED_CRASH_${s}`) as Error & { code?: string };
            err.code = `INJECTED_${s.toUpperCase()}`;
            throw err;
          }
        },
      });
      expect(failRes.errorCount).toBe(1);

      const resumeRes = await resumeIncompleteCleanupJournals({
        creds,
        runId: `resume_${idx}`,
        nowMs,
      });
      if (resumeRes.resumedCount === 0) {
        // Crash before journal write or after journal completed (after_lock_acquire / retention_index_update)
        const retryRes = await runRedisWorkspaceRetentionCleanup({
          creds,
          runId: `retry_${idx}`,
          nowMs,
          candidateCodes: [code],
        });
        expect(retryRes.cleanedCount + retryRes.alreadyCleanedCount).toBe(1);
      } else {
        expect(resumeRes.cleanedCount + resumeRes.alreadyCleanedCount).toBe(1);
      }

      expect(state.kv.has(chunkKey)).toBe(false);
      expect(state.kv.has(baseKey)).toBe(false);
      expect(state.kv.has(manifestKey)).toBe(false);
      expect(state.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY)?.has(code)).toBe(false);
      const seatAfter = JSON.parse(state.kv.get(`asesmerdeka:seats:v1:${code}`)!);
      expect(seatAfter.workspaceCleanupState).toBe('cleaned');
    }
  });

  it('halts cleanly when time budget is exhausted', async () => {
    const c1 = 'ASM-STG2-RG26-BUD1-0001';
    const c2 = 'ASM-STG2-RG26-BUD2-0002';
    seedExpiredChunkedWorkspace(state, c1, nowMs);
    seedExpiredChunkedWorkspace(state, c2, nowMs);

    const report = await runRedisWorkspaceRetentionCleanup({
      creds,
      runId: 'budget_test',
      nowMs,
      maxExecutionMs: 100,
      minRemainingBudgetMs: 100,
      candidateCodes: [c1, c2],
    });
    expect(report.budgetExhausted).toBe(true);
    expect(report.cleanedCount).toBe(0);
    expect(state.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY)?.has(c1)).toBe(true);
  });

  it('enforces 4-layer RISK-06 guard blocking shared, seat, admin, lynkid, and foreign keys', async () => {
    const code = 'ASM-STG2-RG26-SAFE-0001';
    const client = createUpstashRedisCleanupClient({ creds, runId: 'risk06' });
    const forbiddenKeys = [
      'asesmerdeka:shared:cp:v1',
      `asesmerdeka:seats:v1:${code}`,
      'asesmerdeka:admin:license_registry:v2:items',
      'asesmerdeka:lynkid:order:v1:abc',
      'asesmerdeka:sync:v1:ASM-OTHER-9999:MAIN',
    ];
    for (const k of forbiddenKeys) {
      await expect(
        client.unlinkValidatedBatch([k], {
          cleanCode: code,
          generation: 1,
          stage: 'chunk_delete',
          allowedLogicalKeySet: new Set([k]),
        })
      ).rejects.toThrow();
    }
    expect(state.kv.get('asesmerdeka:shared:cp:v1')).toBe('{"shared":"protected"}');
  });

  it('protects cron handler: GET-only, query-secret forbidden, fail-closed CRON_SECRET, kill-switch, RISK-08 Prod gate & canary cap', async () => {
    // 1. Non-GET rejected
    const r405 = createMockRes();
    await handleWorkspaceRetentionCleanupCronRequest({ method: 'POST', url: '/api/cron/cleanup', headers: {} }, r405, { creds });
    expect(r405.statusCode).toBe(405);

    // 2. Query secret rejected
    const rQuery = createMockRes();
    await handleWorkspaceRetentionCleanupCronRequest(
      { method: 'GET', url: `/api/cron/cleanup?secret=${VALID_CRON_SECRET}`, headers: {} },
      rQuery,
      { creds }
    );
    expect(rQuery.statusCode).toBe(401);
    expect(rQuery.body.reason).toBe('QUERY_SECRET_FORBIDDEN');

    // 3. Missing CRON_SECRET -> 503
    delete process.env.CRON_SECRET;
    const r503 = createMockRes();
    await handleWorkspaceRetentionCleanupCronRequest(
      { method: 'GET', url: '/api/cron/cleanup', headers: { authorization: `Bearer ${VALID_CRON_SECRET}` } },
      r503,
      { creds }
    );
    expect(r503.statusCode).toBe(503);
    expect(r503.body.reason).toBe('CRON_SECRET_NOT_CONFIGURED');
    process.env.CRON_SECRET = VALID_CRON_SECRET;

    // 4. Wrong bearer -> 401
    const r401 = createMockRes();
    await handleWorkspaceRetentionCleanupCronRequest(
      { method: 'GET', url: '/api/cron/cleanup', headers: { authorization: 'Bearer wrong_token_value_here_32_chars_xx' } },
      r401,
      { creds }
    );
    expect(r401.statusCode).toBe(401);

    // 5. Kill-switch off -> 200 skipped, 0 mutations
    process.env.WORKSPACE_CLEANUP_ENABLED = 'false';
    const rKill = createMockRes();
    await handleWorkspaceRetentionCleanupCronRequest(
      { method: 'GET', url: '/api/cron/cleanup', headers: { authorization: `Bearer ${VALID_CRON_SECRET}` } },
      rKill,
      { creds }
    );
    expect(rKill.statusCode).toBe(200);
    expect(rKill.body.skipped).toBe(true);
    expect(rKill.body.reason).toBe('WORKSPACE_CLEANUP_DISABLED');

    // 6. Production without RISK-08 backup verification -> 403
    process.env.WORKSPACE_CLEANUP_ENABLED = 'true';
    process.env.VERCEL_ENV = 'production';
    delete process.env.WORKSPACE_CLEANUP_PROD_BACKUP_VERIFIED;
    const rProdGate = createMockRes();
    await handleWorkspaceRetentionCleanupCronRequest(
      { method: 'GET', url: '/api/cron/cleanup', headers: { authorization: `Bearer ${VALID_CRON_SECRET}` } },
      rProdGate,
      { creds }
    );
    expect(rProdGate.statusCode).toBe(403);
    expect(rProdGate.body.reason).toBe('PRODUCTION_BACKUP_NOT_VERIFIED');

    // 7. Staging canary cap clamps batchLimit <= 5
    process.env.VERCEL_ENV = 'preview';
    process.env.VERCEL_GIT_COMMIT_REF = 'staging';
    const rCanary = createMockRes();
    await handleWorkspaceRetentionCleanupCronRequest(
      { method: 'GET', url: '/api/cron/cleanup', headers: { authorization: `Bearer ${VALID_CRON_SECRET}` } },
      rCanary,
      { creds, batchLimit: 25, nowMs }
    );
    expect(rCanary.statusCode).toBe(200);
    expect(rCanary.body.batchLimit).toBe(5);
  });

  it('rejects real cloudSyncHandler push with HTTP 409 when SYNC_WS lock is held by active cleanup', async () => {
    process.env.ASESMERDEKA_STAGING_LICENSE_SIGNING_SECRET =
      'Task145M_StagingLicenseSigningSecret_32PlusChars_OK';
    process.env.CLOUD_SYNC_PIN_PEPPER = 'Task145MCloudSyncPepper_32PlusChars_OK!';
    process.env.ASESMERDEKA_LOCK_WAIT_TIMEOUT_MS = '80';

    const code = generateStagingLicenseCode('RG26', 'SYNCLOCKM1');
    const deviceId = 'DEV-SYNC-LOCK-M1';
    const futureExp = new Date(nowMs + 180 * DAY_MS).toISOString();
    state.kv.set(
      `asesmerdeka:seats:v1:${code}`,
      JSON.stringify({
        licenseCode: code,
        environment: 'staging',
        planType: 'regular_annual',
        tier: 'guru',
        maxSeats: 2,
        usedSeats: 1,
        devices: [deviceId],
        expiresAt: futureExp,
        workspaceGeneration: 1,
      })
    );
    // Simulate active cleanup holding SYNC_WS lock
    state.kv.set(`asesmerdeka:lock:v1:SYNC_WS:${code}`, 'LOCK_ACTIVE_CLEANUP_WORKER');

    const res = createMockRes();
    await cloudSyncHandler(
      {
        method: 'POST',
        headers: {},
        body: {
          action: 'push',
          licenseCode: code,
          deviceId,
          teacherPin: 'PINM1',
          expectedRevision: 0,
          entries: { asesmerdeka_test_key: '{"ok":true}' },
        },
      },
      res
    );

    expect(res.statusCode).toBe(409);
    expect(res.body.lockContention).toBe(true);
    expect(res.body.reason).toBe('LOCK_CONTENTION_TIMEOUT');
    expect(state.kv.has(`asesmerdeka:sync:v1:${code}:MAIN`)).toBe(false);
  });

  it('aborts cleanup with ABORTED_RENEWED and updates ZSET deadline when renewal completes before re-read', async () => {
    const code = 'ASM-STG2-RG26-RENW-0001';
    const { baseKey, chunkKey, manifestKey } = seedExpiredChunkedWorkspace(state, code, nowMs);
    const renewedExpIso = new Date(nowMs + 365 * DAY_MS).toISOString();

    const report = await runRedisWorkspaceRetentionCleanup({
      creds,
      runId: 'renewal_race',
      nowMs,
      candidateCodes: [code],
      faultInjector: async (stage: string) => {
        if (stage === 'after_lock_acquire') {
          const cur = JSON.parse(state.kv.get(`asesmerdeka:seats:v1:${code}`)!);
          cur.expiresAt = renewedExpIso;
          state.kv.set(`asesmerdeka:seats:v1:${code}`, JSON.stringify(cur));
        }
      },
    });

    expect(report.ok).toBe(true);
    expect(report.cleanedCount).toBe(0);
    expect(report.skippedCount).toBe(1);
    expect(report.candidates[0].status).toBe('ABORTED_RENEWED');
    expect(state.kv.has(chunkKey)).toBe(true);
    expect(state.kv.has(baseKey)).toBe(true);
    expect(state.kv.has(manifestKey)).toBe(true);
    expect(state.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY)?.get(code)).toBe(
      Date.parse(renewedExpIso) + RETENTION_WINDOW_MS
    );
  });
});
