import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPartitionedMockState,
  executePartitionedMockCommand,
  tryHandlePartitionedFetchRequest,
} from './helpers/upstashPartitionedMock';

// @ts-expect-error serverless JS module tested directly
import {
  REGISTRY_LEGACY_V1_KEY,
  REGISTRY_V2_HASH_KEY,
  REGISTRY_V2_INDEX_ZSET_KEY,
  RESELLER_CUSTOMERS_IDX_PREFIX,
  upsertPartitionedRegistryEntry,
  getRegistryEntryByCodeFromRedis,
  readMergedRegistryFromRedis,
  migrateLegacyRegistryV1ToV2,
} from '../../../api/_lib/licenseRegistryStore.js';
// @ts-expect-error serverless JS module tested directly
import {
  MAX_RETAINED_HISTORICAL_CHUNKS_PER_MANIFEST,
  RETENTION_CLEANUP_DUE_REDIS_KEY,
  RETENTION_WINDOW_MS,
  applyOwnershipCommitInJs,
  buildWorkspaceOwnedKeysRedisKey,
  maskLicenseCodeForOutput,
  sanitizeDiagnosticText,
} from '../../../api/_lib/workspaceRetention.js';
// @ts-expect-error serverless JS module tested directly
import { sanitizeLogValue } from '../../../api/_lib/structuredLogger.js';
import {
  fetchAdminLicensesPaginated,
  migrateLicenseRegistryV2,
  runWorkspaceRetentionBackfillDiff as runWorkspaceRetentionBackfillDiffClient,
  listCleanupJournals,
  resumeWorkspaceCleanupJournal,
} from '../adminService';
// @ts-expect-error serverless JS module tested directly
import {
  runWorkspaceRetentionBackfillDiff,
  applyWorkspaceRetentionBackfill,
} from '../../../api/_lib/workspaceRetentionBackfill.js';
// @ts-expect-error serverless JS module tested directly
import adminPortalHandler, { clearAdminPortalRateLimitStore } from '../../../api/admin-portal.js';
// @ts-expect-error serverless JS module tested directly
import {
  isLicenseRevokedInRedis,
  localLicenseRegistryStore,
  localRevokedLicensesSet,
  localStagingRevokedLicensesSet,
  withDistributedLock,
} from '../../../api/activate-license.js';

const MOCK_URL = 'https://fase5-task145l.upstash.test';
const MOCK_TOKEN = 'synthetic-token-145l-never-real';
const TEST_ADMIN_PIN = 'ADM_145L_SYNTH_2027!';
const DAY_MS = 24 * 60 * 60 * 1000;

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

describe('Fase 5 / Task 14.5L — Partitioned License Registry V2, Bounded chunkCatalog Pruning & L1-L4 Backfill', () => {
  const originalFetch = globalThis.fetch;
  const savedEnv = { ...process.env };
  let state: ReturnType<typeof createPartitionedMockState>;
  let fetchOps: string[];

  beforeEach(() => {
    process.env = { ...savedEnv };
    process.env.VERCEL_ENV = 'preview';
    process.env.VERCEL_GIT_COMMIT_REF = 'staging';
    process.env.UPSTASH_REDIS_REST_URL = MOCK_URL;
    process.env.UPSTASH_REDIS_REST_TOKEN = MOCK_TOKEN;
    process.env.ADMIN_PIN = TEST_ADMIN_PIN;
    localLicenseRegistryStore.length = 0;
    localRevokedLicensesSet.clear();
    localStagingRevokedLicensesSet.clear();
    clearAdminPortalRateLimitStore();

    state = createPartitionedMockState();
    fetchOps = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input);
      const method = String(init?.method || 'GET').toUpperCase();
      if (method === 'GET' && urlStr.includes('/get/')) {
        const key = decodeURIComponent(urlStr.split('/get/')[1].split('?')[0]);
        fetchOps.push(`GET:${key}`);
        return new Response(JSON.stringify({ result: state.kv.get(key) ?? null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'POST') {
        const parsed = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
        if (Array.isArray(parsed) && String(parsed[0]).toUpperCase() === 'EVAL' && String(parsed[1]).includes('ASESMERDEKA_RATE_LIMIT_V1')) {
          return new Response(JSON.stringify({ result: [0, -1] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const handled = tryHandlePartitionedFetchRequest(state, urlStr, init?.body);
        if (handled) {
          if (Array.isArray(parsed)) fetchOps.push(`POST:${String(parsed[0])}`);
          return handled;
        }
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

  it('handles 10 concurrent partitioned V2 upserts with zero lost updates and populates reseller index', async () => {
    const creds = { url: MOCK_URL, token: MOCK_TOKEN, configured: true };
    const baseMs = Date.parse('2027-01-10T00:00:00.000Z');

    await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        upsertPartitionedRegistryEntry({
          creds,
          patch: {
            code: `ASM-STG2-RC26-CONC${idx}`,
            updatedAt: new Date(baseMs + idx * 1000).toISOString(),
            newEntry: {
              code: `ASM-STG2-RC26-CONC${idx}`,
              environment: 'staging',
              planType: 'reseller_customer',
              resellerOwnerId: 'MITRA_ALPHA',
              createdAt: new Date(baseMs + idx * 1000).toISOString(),
              updatedAt: new Date(baseMs + idx * 1000).toISOString(),
              status: 'belum_aktif',
              usedSeats: 0,
            },
          },
        })
      )
    );

    const v2Hash = state.hashes.get(REGISTRY_V2_HASH_KEY);
    expect(v2Hash?.size).toBe(10);
    const v2Idx = state.zsets.get(REGISTRY_V2_INDEX_ZSET_KEY);
    expect(v2Idx?.size).toBe(10);
    const resellerIdx = state.zsets.get(`${RESELLER_CUSTOMERS_IDX_PREFIX}MITRA_ALPHA`);
    expect(resellerIdx?.size).toBe(10);
    // Legacy V1 key was NEVER overwritten
    expect(state.kv.has(REGISTRY_LEGACY_V1_KEY)).toBe(false);
  });

  it('uses O(1) HGET for revocation checks and V2 overrides stale V1 (deleted V2 never resurrects)', async () => {
    const creds = { url: MOCK_URL, token: MOCK_TOKEN, configured: true };
    const codeDeleted = 'ASM-STG2-RG26-DELV2-0001';
    const codeLegacyOnly = 'ASM-STG2-RG26-LEG1-0002';

    state.kv.set(
      REGISTRY_LEGACY_V1_KEY,
      JSON.stringify([
        { code: codeDeleted, environment: 'staging', status: 'aktif', deleted: false, updatedAt: '2026-12-01T00:00:00.000Z' },
        { code: codeLegacyOnly, environment: 'staging', status: 'aktif', deleted: false, updatedAt: '2026-12-02T00:00:00.000Z' },
      ])
    );

    await upsertPartitionedRegistryEntry({
      creds,
      patch: {
        code: codeDeleted,
        updatedAt: '2027-01-10T00:00:00.000Z',
        replaceEntry: {
          code: codeDeleted,
          environment: 'staging',
          deleted: true,
          updatedAt: '2027-01-10T00:00:00.000Z',
        },
      },
    });

    fetchOps.length = 0;
    const entry = await getRegistryEntryByCodeFromRedis({ creds, code: codeDeleted });
    expect(entry?.deleted).toBe(true);
    // O(1) HGET succeeded without reading full V1 array
    expect(fetchOps).toEqual(['POST:HGET']);

    fetchOps.length = 0;
    expect(await isLicenseRevokedInRedis(codeDeleted)).toBe(true);
    expect(fetchOps).not.toContain(`GET:${REGISTRY_LEGACY_V1_KEY}`);

    // Merged registry suppresses deleted V2 record while keeping unmigrated legacy V1 entry
    const merged = await readMergedRegistryFromRedis({ creds });
    expect(merged.find((x) => x.code === codeDeleted)?.deleted).toBe(true);
    expect(merged.find((x) => x.code === codeLegacyOnly)?.deleted).toBe(false);
  });

  it('migrates Legacy V1 -> V2 idempotently without overwriting newer V2 entries or deleting V1', async () => {
    const creds = { url: MOCK_URL, token: MOCK_TOKEN, configured: true };
    const codeA = 'ASM-STG2-RG26-MIGA-0001';
    const codeB = 'ASM-STG2-RC26-MIGB-0002';

    state.kv.set(
      REGISTRY_LEGACY_V1_KEY,
      JSON.stringify([
        { code: codeA, environment: 'staging', label: 'OLD_V1', updatedAt: '2026-11-01T00:00:00.000Z' },
        { code: codeB, environment: 'staging', label: 'FROM_V1', resellerOwnerId: 'MITRA_Z', updatedAt: '2026-11-02T00:00:00.000Z' },
      ])
    );

    // Pre-populate newer V2 for codeA
    await upsertPartitionedRegistryEntry({
      creds,
      patch: {
        code: codeA,
        updatedAt: '2027-01-05T00:00:00.000Z',
        replaceEntry: { code: codeA, environment: 'staging', label: 'NEWER_V2', updatedAt: '2027-01-05T00:00:00.000Z' },
      },
    });

    const dryReport = await migrateLegacyRegistryV1ToV2({ creds, dryRun: true });
    expect(dryReport.mutated).toBe(false);
    expect(dryReport.alreadyInV2Count).toBe(1);
    expect(dryReport.toMigrateCount).toBe(1);
    expect(state.hashes.get(REGISTRY_V2_HASH_KEY)?.has(codeB)).toBe(false);

    const applyReport = await migrateLegacyRegistryV1ToV2({ creds, dryRun: false });
    expect(applyReport.mutated).toBe(true);
    expect(applyReport.migratedCount).toBe(1);
    expect(applyReport.resellerIndexedCount).toBe(1);

    // V2 newer entry preserved, V1 retained intact, reseller ZSET indexed
    const entryA = JSON.parse(state.hashes.get(REGISTRY_V2_HASH_KEY)!.get(codeA)!);
    expect(entryA.label).toBe('NEWER_V2');
    expect(state.zsets.get(`${RESELLER_CUSTOMERS_IDX_PREFIX}MITRA_Z`)?.has(codeB)).toBe(true);
    expect(state.kv.has(REGISTRY_LEGACY_V1_KEY)).toBe(true);

    // Second run is a clean no-op
    const replay = await migrateLegacyRegistryV1ToV2({ creds, dryRun: false });
    expect(replay.toMigrateCount).toBe(0);
    expect(replay.migratedCount).toBe(0);
  });

  it('supports paginated list_licenses with resellerOwnerId filter', async () => {
    const creds = { url: MOCK_URL, token: MOCK_TOKEN, configured: true };
    for (let i = 1; i <= 5; i += 1) {
      const code = `ASM-STG2-RC26-PAGE-000${i}`;
      await upsertPartitionedRegistryEntry({
        creds,
        patch: {
          code,
          updatedAt: new Date(Date.parse('2027-01-01T00:00:00.000Z') + i * 60_000).toISOString(),
          replaceEntry: {
            code,
            environment: 'staging',
            planType: 'reseller_customer',
            resellerOwnerId: i <= 4 ? 'MITRA_PAG' : 'MITRA_OTHER',
            status: 'belum_aktif',
            usedSeats: 0,
            updatedAt: new Date(Date.parse('2027-01-01T00:00:00.000Z') + i * 60_000).toISOString(),
          },
        },
      });
    }

    const res = createMockRes();
    await adminPortalHandler(
      {
        method: 'POST',
        headers: {},
        body: {
          adminPin: TEST_ADMIN_PIN,
          action: 'list_licenses',
          resellerOwnerId: 'MITRA_PAG',
          page: 1,
          pageSize: 2,
        },
      },
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.licenses as unknown[]).toHaveLength(2);
    expect(res.body.pagination).toEqual({
      page: 1,
      pageSize: 2,
      totalCount: 4,
      totalPages: 2,
      hasMore: true,
    });
  });

  it('bounds owned_keys chunkCatalog to 64 historical chunks while preserving 100% of active chunks', () => {
    const cleanCode = 'ASM-STG2-RG26-PRUNE-0001';
    const baseKey = `asesmerdeka:sync:v1:${cleanCode}:MAIN`;
    let doc: Record<string, unknown> = {
      schemaVersion: 1,
      cleanLicenseCode: cleanCode,
      workspaceGeneration: 1,
      baseKeys: {},
      chunkCatalog: {},
      updatedAt: '',
    };

    for (let rev = 1; rev <= 80; rev += 1) {
      const hash = rev.toString(16).padStart(16, '0');
      doc = applyOwnershipCommitInJs(doc, {
        cleanLicenseCode: cleanCode,
        customerId: 'CUST-PRUNE',
        workspaceGeneration: 1,
        baseKey,
        storageFormat: 'chunked_v1',
        revision: rev,
        updatedAt: new Date(Date.parse('2027-01-01T00:00:00.000Z') + rev * 1000).toISOString(),
        activeChunks: [
          {
            key: `${baseKey}:chk:${hash}`,
            hash,
            uncompressedBytes: 1000,
            envelopeBytes: 500,
          },
        ],
      });
    }

    const catalog = doc.chunkCatalog as Record<string, { state: string }>;
    const activeEntries = Object.entries(catalog).filter(([, v]) => v.state === 'active');
    const histEntries = Object.entries(catalog).filter(([, v]) => v.state !== 'active');

    expect(activeEntries).toHaveLength(1);
    expect(activeEntries[0][0]).toBe(`${baseKey}:chk:${(80).toString(16).padStart(16, '0')}`);
    expect(histEntries.length).toBe(MAX_RETAINED_HISTORICAL_CHUNKS_PER_MANIFEST);
  });

  it('classifies L1-L4 accurately, excludes shared curriculum, blocks Prod backfill, and applies L2 with SET NX safely', async () => {
    const creds = { url: MOCK_URL, token: MOCK_TOKEN, configured: true };
    const nowMs = Date.parse('2027-01-15T00:00:00.000Z');
    const expIso = new Date(nowMs - 100 * DAY_MS).toISOString();

    const codeL1 = 'ASM-GM26-PERP-0001';
    const codeL2 = 'ASM-STG2-RG26-L2BF-0001';
    const codeL3 = 'ASM-STG2-SK26-L3SH-0001';
    const codeL4 = 'ASM-STG2-RG26-L4PN-0001';

    state.kv.set(
      `asesmerdeka:seats:v1:${codeL1}`,
      JSON.stringify({ licenseCode: codeL1, expiresAt: null })
    );
    state.kv.set(
      `asesmerdeka:seats:v1:${codeL2}`,
      JSON.stringify({ licenseCode: codeL2, expiresAt: expIso, workspaceGeneration: 1 })
    );
    state.kv.set(
      `asesmerdeka:sync:v1:${codeL2}:MAIN`,
      JSON.stringify({ licenseCode: codeL2, revision: 3, storageFormat: 'inline', entries: {} })
    );
    state.kv.set(
      `asesmerdeka:seats:v1:${codeL3}`,
      JSON.stringify({ licenseCode: codeL3, maxSeats: 25, devices: ['DEV-1', 'DEV-2'], expiresAt: expIso })
    );
    state.kv.set(
      `asesmerdeka:seats:v1:${codeL4}`,
      JSON.stringify({ licenseCode: codeL4, expiresAt: expIso, workspaceGeneration: 1 })
    );
    state.kv.set(
      `asesmerdeka:sync:v1:${codeL4}:pin_LEGACY123`,
      JSON.stringify({ licenseCode: codeL4, revision: 1 })
    );
    state.kv.set(
      `asesmerdeka:sync:v1:${codeL4}:MAIN:chk:deadbeef00001111`,
      JSON.stringify({ sha256: 'deadbeef00001111' })
    );
    state.kv.set('asesmerdeka:shared:cp:v1', '{"safe":true}');

    const candidateCodes = [codeL1, codeL2, codeL3, codeL4, 'asesmerdeka:shared:cp:v1'];
    const diff = await runWorkspaceRetentionBackfillDiff({ creds, nowMs, candidateCodes });

    expect(diff.readOnly).toBe(true);
    expect(diff.mutated).toBe(false);
    expect(diff.summary.l1ExemptCount).toBe(1);
    expect(diff.summary.l2MappableCount).toBe(2); // codeL2 + codeL4 missing ZSET
    expect(diff.summary.l3SchoolAuditCount).toBe(1);
    expect(diff.summary.l4LegacyPinCount).toBe(1);
    expect(diff.summary.l4UntrackedOrphanCount).toBe(1);
    expect(diff.summary.sharedCurriculumExcludedCount).toBeGreaterThanOrEqual(1);

    // Confirm production backfill is hard-blocked without WORKSPACE_BACKFILL_ENABLED=true
    process.env.VERCEL_ENV = 'production';
    delete process.env.WORKSPACE_BACKFILL_ENABLED;
    await expect(
      applyWorkspaceRetentionBackfill({ creds, nowMs, candidateCodes, confirmBackfill: true })
    ).rejects.toMatchObject({ statusCode: 403, reason: 'PRODUCTION_BACKFILL_BLOCKED' });

    // Switch back to staging and apply L2 safely (SET NX + ZADD)
    process.env.VERCEL_ENV = 'preview';
    process.env.VERCEL_GIT_COMMIT_REF = 'staging';
    const applyRes = await applyWorkspaceRetentionBackfill({
      creds,
      nowMs,
      candidateCodes,
      confirmBackfill: true,
      withDistributedLockFn: withDistributedLock,
      evalScriptFn: async (script: string, keys: string[], args: string[]) => {
        const res = executePartitionedMockCommand(state, ['EVAL', script, String(keys.length), ...keys, ...args]);
        return { configured: true, result: res.result };
      },
    });
    expect(applyRes.ok).toBe(true);
    expect(applyRes.appliedManifestCount).toBe(1);
    expect(applyRes.appliedZsetCount).toBe(2);

    const manifestKey = buildWorkspaceOwnedKeysRedisKey(codeL2, 1);
    expect(state.kv.has(manifestKey)).toBe(true);
    expect(state.zsets.get(RETENTION_CLEANUP_DUE_REDIS_KEY)?.get(codeL2)).toBe(
      Date.parse(expIso) + RETENTION_WINDOW_MS
    );

    // Shared curriculum untouched
    expect(state.kv.get('asesmerdeka:shared:cp:v1')).toBe('{"safe":true}');

    // Re-running backfill does not overwrite existing manifest (SET NX)
    const replay = await applyWorkspaceRetentionBackfill({
      creds,
      nowMs,
      candidateCodes,
      confirmBackfill: true,
      withDistributedLockFn: withDistributedLock,
    });
    expect(replay.appliedManifestCount).toBe(0);
    expect(replay.appliedZsetCount).toBe(0);
  });

  it('masks long 32-hex staging signatures to last 4 chars and avoids double-masking in structured logs', () => {
    const rawStg2 = 'ASM-STG2-RG26-A27913BD-F96D7E5449534609D181B6AB7193AC7B';
    const rawProd = 'ASM-RG26-A1B2-C3D4-E5F6';
    const expectedStg2 = 'ASM-STG2-RG26-****-****AC7B';

    const maskedStg2 = maskLicenseCodeForOutput(rawStg2);
    expect(maskedStg2).toBe(expectedStg2);
    expect(maskedStg2).not.toContain('F96D7E5449534609D181B6AB7193');
    expect(maskLicenseCodeForOutput(rawProd)).toBe('ASM-RG26-A1B2-****-E5F6');

    const sanitized = sanitizeLogValue({
      licenseCode: rawStg2,
      maskedCode: maskedStg2,
      halfMasked: 'ASM-STG2-RG26-****-F96D7E5449534609D181B6AB7193AC7B',
    });
    expect(sanitized.licenseCode).toBe(expectedStg2);
    expect(sanitized.maskedCode).toBe(expectedStg2);
    expect(sanitized.halfMasked).toBe(expectedStg2);
    expect(String(sanitized.maskedCode)).not.toContain('ASM-****-RG26');
    expect(String(sanitized.halfMasked)).not.toContain('F96D7E5449534609D181B6AB7193');

    const diag = sanitizeDiagnosticText(
      `raw=${rawStg2} masked=${maskedStg2} half=ASM-STG2-RG26-****-F96D7E5449534609D181B6AB7193AC7B`
    );
    expect(diag).toBe(`raw=${expectedStg2} masked=${expectedStg2} half=${expectedStg2}`);
  });

  it('wires all 5 Fase 5 adminService helpers through adminPortalHandler and fails closed on empty PIN', async () => {
    // 1. Fail-closed when PIN is empty
    expect((await fetchAdminLicensesPaginated('')).errorKind).toBe('unauthorized');
    expect((await migrateLicenseRegistryV2('', true)).errorKind).toBe('unauthorized');
    expect((await runWorkspaceRetentionBackfillDiffClient('')).errorKind).toBe('unauthorized');
    expect((await listCleanupJournals('')).errorKind).toBe('unauthorized');
    expect((await resumeWorkspaceCleanupJournal('')).errorKind).toBe('unauthorized');

    // 2. Seed Legacy V1 with 2 staging licenses (not yet in V2)
    const legacyCodeA = 'ASM-STG2-RG26-1111AAAA-2222BBBB3333CCCC4444DDDD5555EEEE';
    const legacyCodeB = 'ASM-STG2-RG26-6666AAAA-7777BBBB8888CCCC9999DDDD0000EEEE';
    state.kv.set(
      REGISTRY_LEGACY_V1_KEY,
      JSON.stringify([
        { code: legacyCodeA, label: 'Legacy A', environment: 'staging', maxSeats: 2, updatedAt: '2027-01-01T00:00:00.000Z' },
        { code: legacyCodeB, label: 'Legacy B', environment: 'staging', maxSeats: 2, updatedAt: '2027-01-01T01:00:00.000Z' },
      ])
    );
    delete process.env.WORKSPACE_CLEANUP_ENABLED;

    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input);
      if (urlStr.endsWith('/api/admin-portal') || urlStr === '/api/admin-portal') {
        const res = createMockRes();
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        await adminPortalHandler(
          { method: 'POST', headers: { 'x-forwarded-for': '127.0.0.1' }, body },
          res
        );
        return new Response(JSON.stringify(res.body), {
          status: res.statusCode,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return baseFetch(input, init);
    }) as typeof fetch;

    // 3. Paginated list
    const paged = await fetchAdminLicensesPaginated(TEST_ADMIN_PIN, { page: 1, pageSize: 5 });
    expect(paged.ok).toBe(true);
    expect(paged.pagination?.page).toBe(1);
    expect(paged.pagination?.pageSize).toBe(5);
    expect(paged.pagination?.totalCount).toBe(2);
    expect(paged.pagination?.hasMore).toBe(false);

    // 4. Dry-run -> Apply #1 -> Apply #2 idempotent
    const dryRun = await migrateLicenseRegistryV2(TEST_ADMIN_PIN, true);
    expect(dryRun.ok).toBe(true);
    expect(dryRun.dryRun).toBe(true);
    expect(dryRun.mutated).toBe(false);
    expect(dryRun.toMigrateCount).toBe(2);
    expect(dryRun.migratedCount).toBe(0);

    const apply1 = await migrateLicenseRegistryV2(TEST_ADMIN_PIN, false);
    expect(apply1.ok).toBe(true);
    expect(apply1.dryRun).toBe(false);
    expect(apply1.mutated).toBe(true);
    expect(apply1.migratedCount).toBe(2);
    expect(state.kv.has(REGISTRY_LEGACY_V1_KEY)).toBe(true);

    const apply2 = await migrateLicenseRegistryV2(TEST_ADMIN_PIN, false);
    expect(apply2.ok).toBe(true);
    expect(apply2.mutated).toBe(false);
    expect(apply2.toMigrateCount).toBe(0);
    expect(apply2.migratedCount).toBe(0);

    // 5. Backfill diff read-only
    const diff = await runWorkspaceRetentionBackfillDiffClient(TEST_ADMIN_PIN);
    expect(diff.ok).toBe(true);
    expect(diff.readOnly).toBe(true);
    expect(diff.mutated).toBe(false);
    expect(diff.errorsCount).toBe(0);

    // 6. List cleanup journals (empty)
    const journals = await listCleanupJournals(TEST_ADMIN_PIN);
    expect(journals.ok).toBe(true);
    expect(journals.journals).toEqual([]);

    // 7. Resume cleanup respects kill-switch
    const resume = await resumeWorkspaceCleanupJournal(TEST_ADMIN_PIN);
    expect(resume.ok).toBe(true);
    expect(resume.skipped).toBe(true);
    expect(resume.reason).toBe('WORKSPACE_CLEANUP_DISABLED');
  });
});
