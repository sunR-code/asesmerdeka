/**
 * Fase 5 (Task 14.5M) — Real Upstash Redis Cleanup Client, Lua Lease/Time-Budget,
 * Persistent TTL `cleanup_journal`, Resume Handler & Cron Endpoint Logic.
 *
 * ATURAN KESELAMATAN MUTLAK:
 * 1. Tidak pernah dijalankan otomatis di Production tanpa WORKSPACE_CLEANUP_ENABLED=true
 *    DAN WORKSPACE_CLEANUP_PROD_BACKUP_VERIFIED=true (hard gate RISK-08!).
 * 2. Menegakkan 4 lapis guard terhadap `asesmerdeka:shared:*` dan seluruh prefix terlindungi
 *    (`seats`, `admin`, `reseller`, `lynkid`, `marketplace`, `activation`, `retention`, `lock`, `fence`).
 * 3. Menggunakan multi-lock Lua atomik (`SEAT:<CODE>` + `SYNC_WS:<CODE>`), lease renewal,
 *    time-budget aman (< 3000 ms sisa), MGET/UNLINK batch, dan cleanup_journal ber-TTL 30 hari.
 * 4. Modul ini disimpan di `api/_lib/` sehingga TIDAK menambah slot Serverless Function Vercel Hobby (11/12).
 */

import {
  RETENTION_WINDOW_MS,
  RETENTION_CLEANUP_DUE_REDIS_KEY,
  MAX_DRY_RUN_BATCH_LIMIT,
  buildWorkspaceOwnedKeysRedisKey,
  computeRetentionDeadlineMs,
  deriveCustomerIdFromLicenseCode,
  executeUpstashMget,
  fetchWithTimeout,
  isLiveProductionRuntime,
  isResellerMasterRecord,
  isSchoolLicenseFallback,
  isSharedCurriculumRedisKey,
  isValidOwnedWorkspaceKey,
  maskLicenseCodeForOutput,
  normalizeCleanCode,
  normalizeWorkspaceGeneration,
  sanitizeDiagnosticText,
  sanitizeRetentionSegment,
} from './workspaceRetention.js';
import {
  CleanupIsolationError,
  isProtectedLogicalKey,
} from './workspaceRetentionCleanup.js';
import {
  getRegistryEntryByCodeFromRedis,
  upsertPartitionedRegistryEntry,
} from './licenseRegistryStore.js';
import { logRetentionCleanupEvent } from './structuredLogger.js';

export const CLEANUP_JOURNAL_TTL_SECONDS = 30 * 24 * 3600; // 30 hari
export const CLEANUP_JOURNAL_PREFIX = 'asesmerdeka:retention:cleanup_journal:v1:';
export const CLEANUP_JOURNAL_ACTIVE_SET_KEY = 'asesmerdeka:retention:cleanup_journal_active:v1';
export const DEFAULT_CLEANUP_TIME_BUDGET_MS = 7500;
export const MIN_REMAINING_BUDGET_MS = 3000;
export const CANARY_MAX_BATCH_LIMIT = 5;

export async function executeUpstashUnlink(creds, keys, batchSize = 50) {
  if (!Array.isArray(keys) || keys.length === 0) return 0;
  for (const key of keys) {
    const lower = String(key || '').trim().toLowerCase();
    if (!lower || isSharedCurriculumRedisKey(lower) || isProtectedLogicalKey(lower)) {
      throw new CleanupIsolationError(
        'PROTECTED_DATA_DELETE_BLOCKED',
        'BLOCKED: UNLINK menolak key dalam namespace terlindungi.',
        403
      );
    }
  }
  if (!creds || !creds.configured) return 0;
  const endpoint = String(creds.url || '').replace(/\/$/, '');
  const safeBatch = Math.min(Math.max(1, Math.floor(Number(batchSize) || 50)), 100);
  let totalUnlinked = 0;
  for (let i = 0; i < keys.length; i += safeBatch) {
    const slice = keys.slice(i, i + safeBatch);
    const res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['UNLINK', ...slice]),
    });
    if (!res || !res.ok) {
      const err = new Error(`HTTP_${res?.status || 503}_UNLINK_FAILED`);
      err.code = 'REDIS_UNLINK_FAILED';
      err.statusCode = 503;
      throw err;
    }
    const data = await res.json().catch(() => null);
    if (!data || data.error) {
      const err = new Error('REDIS_UNLINK_FAILED');
      err.code = 'REDIS_UNLINK_FAILED';
      err.statusCode = 503;
      throw err;
    }
    totalUnlinked += Number(data.result) || 0;
  }
  return totalUnlinked;
}

export const LUA_ACQUIRE_CLEANUP_LOCKS_FALLBACK = `
-- ASESMERDEKA_ACQUIRE_MULTI_LOCK_V1
local numLocks = tonumber(ARGV[1])
local owner = ARGV[2]
local ttlMs = tonumber(ARGV[3])
local fenceKey = KEYS[numLocks + 1]
for i = 1, numLocks do
  if redis.call('EXISTS', KEYS[i]) == 1 then
    return {'BUSY', KEYS[i]}
  end
end
for i = 1, numLocks do
  redis.call('SET', KEYS[i], owner, 'PX', ttlMs)
end
local fence = redis.call('INCR', fenceKey)
return {'ACQUIRED', tostring(fence)}
`.trim();

export const LUA_RENEW_CLEANUP_LOCKS_FALLBACK = `
-- ASESMERDEKA_RENEW_MULTI_LOCK_V1
local owner = ARGV[1]
local ttlMs = tonumber(ARGV[2]) or 15000
for i = 1, #KEYS do
  if redis.call('GET', KEYS[i]) ~= owner then
    return {'LOCK_LOST', KEYS[i]}
  end
end
for i = 1, #KEYS do
  redis.call('PEXPIRE', KEYS[i], ttlMs)
end
return {'RENEWED', tostring(ttlMs)}
`.trim();

export const LUA_RELEASE_CLEANUP_LOCKS_FALLBACK = `
-- ASESMERDEKA_RELEASE_MULTI_LOCK_V1
local owner = ARGV[1]
local released = 0
for i = 1, #KEYS do
  if redis.call('GET', KEYS[i]) == owner then
    released = released + redis.call('DEL', KEYS[i])
  end
end
return released
`.trim();

export const LUA_FENCED_SEAT_CLEANUP_WRITE_FALLBACK = `
-- ASESMERDEKA_FENCED_RECORD_WRITE_V1
local owner = ARGV[1] or ''
local expectedFence = tonumber(ARGV[2]) or 0
local nextJson = ARGV[3]
if owner ~= '' and KEYS[2] ~= '' and KEYS[2] ~= 'asesmerdeka:noop:lock' then
  if redis.call('GET', KEYS[2]) ~= owner then
    return {'LOCK_LOST', ''}
  end
end
local currentRaw = redis.call('GET', KEYS[1])
if currentRaw then
  local ok, current = pcall(cjson.decode, currentRaw)
  if ok and type(current) == 'table' then
    local curFence = tonumber(current.fenceToken) or 0
    if expectedFence > 0 and curFence > expectedFence then
      return {'STALE_FENCE', tostring(curFence)}
    end
  end
end
redis.call('SET', KEYS[1], nextJson)
return {'OK', ''}
`.trim();

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function parseJsonSafe(raw) {
  if (raw === null || raw === undefined) return { ok: false, value: null };
  if (typeof raw !== 'string') {
    return isPlainObject(raw) ? { ok: true, value: raw } : { ok: false, value: null };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, value: null };
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch {
    return { ok: false, value: null };
  }
}

function timingSafeCompareLocal(a, b) {
  const sA = String(a ?? '');
  const sB = String(b ?? '');
  if (!sA || !sB || sA.length !== sB.length) return false;
  let diff = 0;
  for (let i = 0; i < sA.length; i += 1) {
    diff |= sA.charCodeAt(i) ^ sB.charCodeAt(i);
  }
  return diff === 0;
}

function buildJournalRedisKey(cleanCode, generation) {
  return `${CLEANUP_JOURNAL_PREFIX}${normalizeCleanCode(cleanCode)}:gen_${normalizeWorkspaceGeneration(
    generation
  )}`;
}

function buildDeterministicBaseKeys(cleanCode, workspaceGeneration, seatRecord) {
  const safeCode = normalizeCleanCode(cleanCode);
  const safeGen = normalizeWorkspaceGeneration(workspaceGeneration);
  const genSegment = safeGen >= 2 ? `:gen_${safeGen}` : '';
  const out = new Set();
  if (isSchoolLicenseFallback(safeCode, seatRecord?.maxSeats, seatRecord)) {
    const teacherSeats = isPlainObject(seatRecord?.teacherSeats) ? seatRecord.teacherSeats : {};
    for (const tKey of Object.keys(teacherSeats)) {
      const cleanTeacher = sanitizeRetentionSegment(tKey);
      if (cleanTeacher) {
        out.add(`asesmerdeka:sync:v1:${safeCode}${genSegment}:guru_${cleanTeacher}`);
      }
    }
  } else {
    out.add(`asesmerdeka:sync:v1:${safeCode}${genSegment}:MAIN`);
  }
  return Array.from(out);
}

function validateJournalBoundariesStrict(journal, cleanCode, targetGen) {
  if (!isPlainObject(journal)) return false;
  if (normalizeCleanCode(journal.cleanLicenseCode) !== cleanCode) return false;
  if (normalizeWorkspaceGeneration(journal.workspaceGeneration) !== targetGen) return false;
  if (journal.manifestKey !== buildWorkspaceOwnedKeysRedisKey(cleanCode, targetGen)) return false;
  if (!Array.isArray(journal.chunkKeys) || !Array.isArray(journal.baseKeys)) return false;
  for (const k of journal.chunkKeys) {
    if (
      isProtectedLogicalKey(k) ||
      isSharedCurriculumRedisKey(k) ||
      !isValidOwnedWorkspaceKey(k, cleanCode, targetGen)
    ) {
      return false;
    }
  }
  for (const k of journal.baseKeys) {
    if (
      isProtectedLogicalKey(k) ||
      isSharedCurriculumRedisKey(k) ||
      !isValidOwnedWorkspaceKey(k, cleanCode, targetGen)
    ) {
      return false;
    }
  }
  return true;
}

async function execRedisCmd(creds, commandArgs, errorLabel = 'REDIS_CLEANUP_COMMAND_FAILED') {
  const endpoint = String(creds?.url || '').replace(/\/$/, '');
  const res = await fetchWithTimeout(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${creds.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(commandArgs),
  });
  if (!res || !res.ok) {
    const err = new Error(`HTTP_${res?.status || 503}_${errorLabel}`);
    err.code = errorLabel;
    err.statusCode = 503;
    throw err;
  }
  const data = await res.json().catch(() => null);
  if (!data || data.error) {
    const err = new Error(errorLabel);
    err.code = errorLabel;
    err.statusCode = 503;
    throw err;
  }
  return data.result;
}

/**
 * Klien cleanup Upstash Redis REST nyata (dengan fallback injection script opsional).
 */
export function createUpstashRedisCleanupClient({
  creds,
  runId = 'cleanup_run',
  faultInjector = null,
  scripts = {},
}) {
  if (!creds || !creds.configured || !creds.url || !creds.token) {
    const err = new Error('Kredensial Redis belum tersedia untuk klien cleanup Upstash.');
    err.code = 'REDIS_NOT_CONFIGURED';
    err.statusCode = 503;
    throw err;
  }

  const acquireScript = scripts.acquire || LUA_ACQUIRE_CLEANUP_LOCKS_FALLBACK;
  const renewScript = scripts.renew || LUA_RENEW_CLEANUP_LOCKS_FALLBACK;
  const releaseScript = scripts.release || LUA_RELEASE_CLEANUP_LOCKS_FALLBACK;
  const fencedWriteScript = scripts.fencedWrite || LUA_FENCED_SEAT_CLEANUP_WRITE_FALLBACK;

  let sharedKeyTouchedCount = 0;

  async function maybeInjectFault(stage, context) {
    if (typeof faultInjector === 'function') {
      await faultInjector(stage, context);
    }
  }

  async function evalLua(keys, args, script) {
    return await execRedisCmd(
      creds,
      ['EVAL', script, String(keys.length), ...keys, ...args.map((a) => String(a ?? ''))],
      'REDIS_CLEANUP_EVAL_FAILED'
    );
  }

  function seatLockKey(cleanCode) {
    return `asesmerdeka:lock:v1:SEAT:${normalizeCleanCode(cleanCode)}`;
  }

  function syncLockKey(cleanCode) {
    return `asesmerdeka:lock:v1:SYNC_WS:${normalizeCleanCode(cleanCode)}`;
  }

  function seatFenceKey(cleanCode) {
    return `asesmerdeka:fence:v1:SEAT:${normalizeCleanCode(cleanCode)}`;
  }

  return Object.freeze({
    isUpstashRedisCleanupClient: true,
    runId: String(runId),
    maybeInjectFault,
    getSharedKeyTouchedCount: () => sharedKeyTouchedCount,

    async getLogicalRaw(logicalKey) {
      const endpoint = `${String(creds.url).replace(/\/$/, '')}/get/${encodeURIComponent(
        logicalKey
      )}`;
      const res = await fetchWithTimeout(endpoint, {
        method: 'GET',
        headers: { Authorization: `Bearer ${creds.token}` },
      });
      if (!res || !res.ok) {
        const err = new Error(`HTTP_${res?.status || 503}_GET_FAILED`);
        err.code = 'REDIS_CLEANUP_READ_FAILED';
        err.statusCode = 503;
        throw err;
      }
      const data = await res.json().catch(() => null);
      if (!data || data.error) {
        const err = new Error('REDIS_CLEANUP_READ_FAILED');
        err.code = 'REDIS_CLEANUP_READ_FAILED';
        err.statusCode = 503;
        throw err;
      }
      if (data.result === null || data.result === undefined || data.result === '') return null;
      return typeof data.result === 'string' ? data.result : JSON.stringify(data.result);
    },

    async mgetLogicalRaw(logicalKeys) {
      if (!Array.isArray(logicalKeys) || logicalKeys.length === 0) return [];
      return await executeUpstashMget(creds, logicalKeys);
    },

    async getSeatRecord(cleanCode) {
      const raw = await this.getLogicalRaw(`asesmerdeka:seats:v1:${normalizeCleanCode(cleanCode)}`);
      const parsed = parseJsonSafe(raw);
      return parsed.ok ? parsed.value : null;
    },

    async getRegistryItem(cleanCode) {
      return await getRegistryEntryByCodeFromRedis({ creds, code: cleanCode });
    },

    async zrangeDueCandidates(maxScoreMs, limit = MAX_DRY_RUN_BATCH_LIMIT) {
      const bounded = Math.min(Math.max(1, Math.floor(Number(limit) || 25)), 200);
      const rawArr = await execRedisCmd(
        creds,
        [
          'ZRANGEBYSCORE',
          RETENTION_CLEANUP_DUE_REDIS_KEY,
          '-inf',
          String(maxScoreMs),
          'WITHSCORES',
          'LIMIT',
          '0',
          String(bounded),
        ],
        'REDIS_CLEANUP_ZRANGE_FAILED'
      );
      if (!Array.isArray(rawArr)) return [];
      const out = [];
      for (let i = 0; i < rawArr.length; i += 2) {
        const entry = rawArr[i];
        if (Array.isArray(entry)) {
          out.push({ member: String(entry[0] || ''), score: Number(entry[1]) });
          i -= 1;
        } else if (rawArr[i + 1] !== undefined) {
          out.push({ member: String(entry || ''), score: Number(rawArr[i + 1]) });
        }
      }
      return out.filter((x) => x.member && Number.isFinite(x.score));
    },

    async zaddCandidate(cleanCode, scoreMs) {
      const safe = normalizeCleanCode(cleanCode);
      if (!safe || !Number.isFinite(scoreMs)) return false;
      await execRedisCmd(
        creds,
        ['ZADD', RETENTION_CLEANUP_DUE_REDIS_KEY, String(Math.floor(scoreMs)), safe],
        'REDIS_CLEANUP_ZADD_FAILED'
      );
      return true;
    },

    async zremCandidate(cleanCode) {
      const safe = normalizeCleanCode(cleanCode);
      if (!safe) return false;
      await execRedisCmd(
        creds,
        ['ZREM', RETENTION_CLEANUP_DUE_REDIS_KEY, safe],
        'REDIS_CLEANUP_ZREM_FAILED'
      );
      return true;
    },

    async acquireCandidateLocks(cleanCode, ownerToken, ttlMs = 15000) {
      const safe = normalizeCleanCode(cleanCode);
      const result = await evalLua(
        [seatLockKey(safe), syncLockKey(safe), seatFenceKey(safe)],
        ['2', ownerToken, String(Math.max(1000, Number(ttlMs) || 15000))],
        acquireScript
      );
      if (Array.isArray(result) && result[0] === 'ACQUIRED') {
        return {
          acquired: true,
          fenceToken: Number(result[1]) || 1,
          lockKeys: [seatLockKey(safe), syncLockKey(safe)],
        };
      }
      return {
        acquired: false,
        reason: Array.isArray(result) ? result[0] || 'LOCK_CONTENTION' : 'LOCK_CONTENTION',
      };
    },

    async renewCandidateLocks(cleanCode, ownerToken, ttlMs = 15000) {
      const safe = normalizeCleanCode(cleanCode);
      const result = await evalLua(
        [seatLockKey(safe), syncLockKey(safe)],
        [ownerToken, String(Math.max(1000, Number(ttlMs) || 15000))],
        renewScript
      );
      return Array.isArray(result) && result[0] === 'RENEWED';
    },

    async releaseCandidateLocks(cleanCode, ownerToken) {
      const safe = normalizeCleanCode(cleanCode);
      await evalLua([seatLockKey(safe), syncLockKey(safe)], [ownerToken], releaseScript).catch(
        () => null
      );
    },

    async readJournal(cleanCode, generation) {
      const raw = await this.getLogicalRaw(buildJournalRedisKey(cleanCode, generation));
      const parsed = parseJsonSafe(raw);
      return parsed.ok ? parsed.value : null;
    },

    async writeJournal(cleanCode, generation, doc) {
      const jKey = buildJournalRedisKey(cleanCode, generation);
      await execRedisCmd(
        creds,
        ['SET', jKey, JSON.stringify(doc), 'EX', String(CLEANUP_JOURNAL_TTL_SECONDS)],
        'REDIS_CLEANUP_JOURNAL_WRITE_FAILED'
      );
      if (doc?.state === 'in_progress') {
        await execRedisCmd(
          creds,
          ['SADD', CLEANUP_JOURNAL_ACTIVE_SET_KEY, jKey],
          'REDIS_CLEANUP_JOURNAL_IDX_FAILED'
        );
      } else if (doc?.state === 'completed') {
        await execRedisCmd(
          creds,
          ['SREM', CLEANUP_JOURNAL_ACTIVE_SET_KEY, jKey],
          'REDIS_CLEANUP_JOURNAL_IDX_FAILED'
        );
      }
    },

    async listActiveJournalKeys() {
      const res = await execRedisCmd(
        creds,
        ['SMEMBERS', CLEANUP_JOURNAL_ACTIVE_SET_KEY],
        'REDIS_CLEANUP_JOURNAL_LIST_FAILED'
      );
      return Array.isArray(res) ? res.map((k) => String(k || '')).filter(Boolean) : [];
    },

    async fencedSaveSeatCleanupState(cleanCode, ownerToken, expectedFenceToken, updater) {
      const safeCode = normalizeCleanCode(cleanCode);
      const seatKey = `asesmerdeka:seats:v1:${safeCode}`;
      const prevSeat = await this.getSeatRecord(safeCode);
      if (!prevSeat) {
        throw new CleanupIsolationError('SEAT_RECORD_MISSING', 'Seat record tidak ditemukan.', 409);
      }
      const patch = updater(prevSeat);
      const nextSeat = {
        ...prevSeat,
        workspaceCleanupState: patch.workspaceCleanupState,
        lastCleanedGeneration: patch.lastCleanedGeneration,
        lastCleanedAt: patch.lastCleanedAt,
        cleanupRetryCount: patch.cleanupRetryCount,
        cleanupHistory: patch.cleanupHistory,
        fenceToken: expectedFenceToken,
        updatedAt: patch.updatedAt,
      };
      // Jamin identitas, entitlement, reseller & riwayat renewal tidak berubah
      nextSeat.licenseCode = prevSeat.licenseCode;
      nextSeat.customerId = prevSeat.customerId;
      nextSeat.expiresAt = prevSeat.expiresAt;
      nextSeat.activatedAt = prevSeat.activatedAt;
      if (prevSeat.resellerOwnerId !== undefined) nextSeat.resellerOwnerId = prevSeat.resellerOwnerId;
      if (prevSeat.renewalHistory !== undefined) nextSeat.renewalHistory = prevSeat.renewalHistory;
      if (prevSeat.devices !== undefined) nextSeat.devices = prevSeat.devices;
      if (prevSeat.teacherSeats !== undefined) nextSeat.teacherSeats = prevSeat.teacherSeats;

      const evalRes = await evalLua(
        [seatKey, seatLockKey(safeCode)],
        [ownerToken, String(expectedFenceToken), JSON.stringify(nextSeat)],
        fencedWriteScript
      );
      const tag = Array.isArray(evalRes) ? evalRes[0] : '';
      if (tag !== 'OK') {
        throw new CleanupIsolationError(
          tag || 'FENCED_WRITE_CONFLICT',
          'Lock atau fence token berubah sebelum penyimpanan state cleanup.',
          409
        );
      }

      // Sinkronisasi ringkas ke partitioned registry V2 (O(1) HSET)
      await upsertPartitionedRegistryEntry({
        creds,
        patch: {
          code: safeCode,
          updatedAt: nextSeat.updatedAt,
          workspaceCleanupState: nextSeat.workspaceCleanupState,
          lastCleanedGeneration: nextSeat.lastCleanedGeneration,
          lastCleanedAt: nextSeat.lastCleanedAt,
          ...(prevSeat.environment ? { environment: prevSeat.environment } : {}),
        },
      }).catch(() => null);

      return nextSeat;
    },

    async unlinkValidatedBatch(logicalKeys, meta) {
      if (!Array.isArray(logicalKeys) || logicalKeys.length === 0) {
        return { deletedCount: 0, bytesReclaimed: 0 };
      }
      const safeCode = normalizeCleanCode(meta.cleanCode);
      const safeGen = normalizeWorkspaceGeneration(meta.generation);
      const expectedManifestKey = buildWorkspaceOwnedKeysRedisKey(safeCode, safeGen);

      // 4-layer strict guard BEFORE issuing any Redis UNLINK
      for (const k of logicalKeys) {
        if (!meta.allowedLogicalKeySet || !meta.allowedLogicalKeySet.has(k)) {
          throw new CleanupIsolationError(
            'UNOWNED_KEY_DELETE_BLOCKED',
            'Penghapusan ditolak: key tidak tercantum pada rencana cleanup tervalidasi.',
            403
          );
        }
        if (meta.stage === 'manifest_delete') {
          if (k !== expectedManifestKey) {
            throw new CleanupIsolationError(
              'INVALID_MANIFEST_DELETE_TARGET',
              'Target manifest tidak cocok dengan generasi workspace.',
              403
            );
          }
        } else {
          if (isSharedCurriculumRedisKey(k)) {
            sharedKeyTouchedCount += 0; // Guard stops touch before command executes
            throw new CleanupIsolationError(
              'PROTECTED_DATA_DELETE_BLOCKED',
              'Penghapusan Shared Curriculum diblokir keras.',
              403
            );
          }
          if (isProtectedLogicalKey(k)) {
            throw new CleanupIsolationError(
              'PROTECTED_DATA_DELETE_BLOCKED',
              'Penghapusan key namespace terlindungi diblokir keras.',
              403
            );
          }
          if (!isValidOwnedWorkspaceKey(k, safeCode, safeGen)) {
            throw new CleanupIsolationError(
              'FOREIGN_OR_CROSS_GEN_DELETE_BLOCKED',
              'Penghapusan key lintas pelanggan atau lintas generasi diblokir keras.',
              403
            );
          }
        }
      }

      const rawVals = await this.mgetLogicalRaw(logicalKeys);
      let bytesReclaimed = 0;
      const keysToDelete = [];
      for (let i = 0; i < logicalKeys.length; i += 1) {
        const raw = rawVals[i];
        if (raw !== null && raw !== undefined) {
          bytesReclaimed += Buffer.byteLength(
            typeof raw === 'string' ? raw : JSON.stringify(raw),
            'utf8'
          );
          keysToDelete.push(logicalKeys[i]);
        }
      }
      if (keysToDelete.length === 0) {
        return { deletedCount: 0, bytesReclaimed: 0 };
      }
      const deletedCount = await executeUpstashUnlink(creds, keysToDelete);
      return {
        deletedCount: Number(deletedCount) || 0,
        bytesReclaimed,
      };
    },
  });
}

async function verifyRedisOwnershipAndBuildPlan({ client, cleanCode, targetGen, seatRecord }) {
  const manifestKey = buildWorkspaceOwnedKeysRedisKey(cleanCode, targetGen);
  const ownedRaw = await client.getLogicalRaw(manifestKey);
  if (!ownedRaw) {
    return { ok: false, status: 'BLOCKED_MISSING_MANIFEST', reasons: ['MISSING_OWNED_KEYS_METADATA'] };
  }
  const parsedManifest = parseJsonSafe(ownedRaw);
  if (!parsedManifest.ok || !isPlainObject(parsedManifest.value)) {
    return { ok: false, status: 'BLOCKED_CORRUPT_MANIFEST', reasons: ['MALFORMED_OWNED_KEYS_JSON'] };
  }
  const doc = parsedManifest.value;
  if (normalizeCleanCode(doc.cleanLicenseCode) !== cleanCode) {
    return { ok: false, status: 'BLOCKED_MANIFEST_IDENTITY_MISMATCH', reasons: ['OWNED_KEYS_LICENSE_MISMATCH'] };
  }
  if (Number(doc.workspaceGeneration) !== targetGen) {
    return { ok: false, status: 'BLOCKED_MANIFEST_IDENTITY_MISMATCH', reasons: ['OWNED_KEYS_GENERATION_MISMATCH'] };
  }
  if (!isPlainObject(doc.baseKeys) || (doc.chunkCatalog !== undefined && !isPlainObject(doc.chunkCatalog))) {
    return { ok: false, status: 'BLOCKED_CORRUPT_MANIFEST', reasons: ['MALFORMED_OWNED_KEYS_STRUCTURE'] };
  }

  const catalog = isPlainObject(doc.chunkCatalog) ? doc.chunkCatalog : {};
  const chunkKeySet = new Set();
  const baseKeys = [];

  for (const [bKey, bMeta] of Object.entries(doc.baseKeys)) {
    if (
      isSharedCurriculumRedisKey(bKey) ||
      isProtectedLogicalKey(bKey) ||
      !isValidOwnedWorkspaceKey(bKey, cleanCode, targetGen)
    ) {
      return { ok: false, status: 'BLOCKED_FOREIGN_OR_INVALID_KEY_IN_MANIFEST', reasons: ['INVALID_BASE_KEY_SCOPE'] };
    }
    if (!isPlainObject(bMeta)) {
      return { ok: false, status: 'BLOCKED_CORRUPT_MANIFEST', reasons: ['INVALID_BASE_KEY_META'] };
    }
    if (Array.isArray(bMeta.activeChunkKeys)) {
      for (const aKey of bMeta.activeChunkKeys) {
        if (
          isSharedCurriculumRedisKey(aKey) ||
          isProtectedLogicalKey(aKey) ||
          !isValidOwnedWorkspaceKey(aKey, cleanCode, targetGen)
        ) {
          return { ok: false, status: 'BLOCKED_FOREIGN_OR_INVALID_KEY_IN_MANIFEST', reasons: ['INVALID_ACTIVE_CHUNK_SCOPE'] };
        }
        chunkKeySet.add(aKey);
      }
    }
    baseKeys.push(bKey);
  }

  for (const [cKey, cMeta] of Object.entries(catalog)) {
    if (
      isSharedCurriculumRedisKey(cKey) ||
      isProtectedLogicalKey(cKey) ||
      !isValidOwnedWorkspaceKey(cKey, cleanCode, targetGen)
    ) {
      return { ok: false, status: 'BLOCKED_FOREIGN_OR_INVALID_KEY_IN_MANIFEST', reasons: ['INVALID_CATALOG_CHUNK_SCOPE'] };
    }
    if (!isPlainObject(cMeta)) {
      return { ok: false, status: 'BLOCKED_CORRUPT_MANIFEST', reasons: ['INVALID_CATALOG_ENTRY'] };
    }
    chunkKeySet.add(cKey);
  }

  const deterministicBases = buildDeterministicBaseKeys(cleanCode, targetGen, seatRecord);
  for (const detKey of deterministicBases) {
    if (!Object.prototype.hasOwnProperty.call(doc.baseKeys, detKey)) {
      const detRaw = await client.getLogicalRaw(detKey);
      if (detRaw !== null) {
        return { ok: false, status: 'BLOCKED_UNTRACKED_WORKSPACE_KEY', reasons: ['MANIFEST_MISSING_BASE_KEY_REF'] };
      }
    }
  }

  const baseRaws = await client.mgetLogicalRaw(baseKeys);
  for (let i = 0; i < baseKeys.length; i += 1) {
    const rawBase = baseRaws[i];
    if (rawBase === null || rawBase === undefined) continue;
    const parsedBase = parseJsonSafe(rawBase);
    if (!parsedBase.ok || !isPlainObject(parsedBase.value)) {
      return { ok: false, status: 'BLOCKED_CORRUPT_WORKSPACE_JSON', reasons: ['CORRUPT_WORKSPACE_JSON'] };
    }
    const baseRec = parsedBase.value;
    if (baseRec.licenseCode && normalizeCleanCode(baseRec.licenseCode) !== cleanCode) {
      return { ok: false, status: 'BLOCKED_WORKSPACE_OWNER_MISMATCH', reasons: ['WORKSPACE_LICENSE_MISMATCH'] };
    }
    const bMeta = doc.baseKeys[baseKeys[i]];
    const baseRev = Number(baseRec.revision);
    const manRev = Number(bMeta.lastRevision);
    if (Number.isFinite(baseRev) && Number.isFinite(manRev) && manRev > 0 && manRev !== baseRev) {
      return { ok: false, status: 'BLOCKED_MANIFEST_REVISION_MISMATCH', reasons: ['MANIFEST_REVISION_MISMATCH'] };
    }
    if (baseRec.storageFormat === 'chunked_v1' && Array.isArray(baseRec.chunkRefs)) {
      const activeList = Array.isArray(bMeta.activeChunkKeys) ? bMeta.activeChunkKeys : [];
      const refChunkKeys = [];
      for (const ref of baseRec.chunkRefs) {
        if (!ref || typeof ref.hash !== 'string' || !ref.hash) {
          return { ok: false, status: 'BLOCKED_MANIFEST_CHUNK_INCONSISTENCY', reasons: ['INVALID_ACTIVE_CHUNK_REF'] };
        }
        const chunkKey = `${baseKeys[i]}:chk:${ref.hash.slice(0, 16)}`;
        if (!isValidOwnedWorkspaceKey(chunkKey, cleanCode, targetGen)) {
          return { ok: false, status: 'BLOCKED_FOREIGN_OR_INVALID_KEY_IN_MANIFEST', reasons: ['INVALID_ACTIVE_CHUNK_SCOPE'] };
        }
        if (!activeList.includes(chunkKey) || !isPlainObject(catalog[chunkKey])) {
          return { ok: false, status: 'BLOCKED_MANIFEST_CHUNK_INCONSISTENCY', reasons: ['MANIFEST_MISSING_ACTIVE_CHUNK_REF'] };
        }
        refChunkKeys.push({ chunkKey, hash: ref.hash });
      }
      const activeRaws = await client.mgetLogicalRaw(refChunkKeys.map((x) => x.chunkKey));
      for (let j = 0; j < refChunkKeys.length; j += 1) {
        if (activeRaws[j] === null || activeRaws[j] === undefined) {
          return { ok: false, status: 'BLOCKED_MANIFEST_CHUNK_INCONSISTENCY', reasons: ['MISSING_ACTIVE_CHUNK'] };
        }
        const parsedChunk = parseJsonSafe(activeRaws[j]);
        if (!parsedChunk.ok || !isPlainObject(parsedChunk.value)) {
          return { ok: false, status: 'BLOCKED_MANIFEST_CHUNK_INCONSISTENCY', reasons: ['CORRUPT_ACTIVE_CHUNK_JSON'] };
        }
        if (parsedChunk.value.sha256 && parsedChunk.value.sha256 !== refChunkKeys[j].hash) {
          return { ok: false, status: 'BLOCKED_MANIFEST_CHUNK_INCONSISTENCY', reasons: ['ACTIVE_CHUNK_HASH_MISMATCH'] };
        }
      }
    }
  }

  return {
    ok: true,
    chunkKeys: Array.from(chunkKeySet),
    baseKeys,
    manifestKey,
  };
}

/**
 * Eksekusi cleanup retensi Redis nyata dalam 12 tahap atomik ber-budget waktu & lease renewal.
 */
export async function runRedisWorkspaceRetentionCleanup(options = {}) {
  const startMs = Date.now();
  const isProd = isLiveProductionRuntime();
  const cleanupEnabled =
    options.allowTestExecution === true
      ? !isProd
      : String(process.env.WORKSPACE_CLEANUP_ENABLED || '').trim() === 'true';

  if (!cleanupEnabled) {
    return {
      ok: true,
      skipped: true,
      reason: 'WORKSPACE_CLEANUP_DISABLED',
      scannedCount: 0,
      cleanedCount: 0,
      errorCount: 0,
      shared_key_touched: 0,
      budgetExhausted: false,
      candidates: [],
      errors: [],
    };
  }

  if (
    isProd &&
    String(process.env.WORKSPACE_CLEANUP_PROD_BACKUP_VERIFIED || '').trim() !== 'true'
  ) {
    const err = new Error(
      'Cleanup Production diblokir keras (RISK-08): verifikasi backup/PITR Upstash Production belum ditandai aktif.'
    );
    err.code = 'PRODUCTION_BACKUP_NOT_VERIFIED';
    err.statusCode = 403;
    throw err;
  }

  const client =
    options.client ||
    createUpstashRedisCleanupClient({
      creds: options.creds,
      runId: options.runId || `run_${startMs}`,
      faultInjector: options.faultInjector || null,
    });

  const nowMs = Number.isFinite(Number(options.nowMs)) ? Math.floor(Number(options.nowMs)) : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const isCanary =
    options.canaryMode === true ||
    String(process.env.WORKSPACE_CLEANUP_CANARY_MODE || '').trim() === 'true' ||
    String(process.env.VERCEL_ENV || '').trim().toLowerCase() === 'preview';
  const maxBatchCap = isCanary ? CANARY_MAX_BATCH_LIMIT : MAX_DRY_RUN_BATCH_LIMIT;
  const batchLimit = Math.min(Math.max(1, Math.floor(Number(options.batchLimit) || maxBatchCap)), maxBatchCap);
  const maxExecutionMs = Math.max(100, Number(options.maxExecutionMs) || DEFAULT_CLEANUP_TIME_BUDGET_MS);
  const minRemainingBudgetMs = Math.max(
    0,
    options.minRemainingBudgetMs !== undefined
      ? Number(options.minRemainingBudgetMs)
      : MIN_REMAINING_BUDGET_MS
  );
  const lockTtlMs = Math.max(1000, Number(options.lockTtlMs) || 15000);
  const runId = String(options.runId || client.runId || `run_${nowMs}`);
  const envLabel = isProd ? 'production' : String(process.env.VERCEL_ENV || 'staging');

  const candidateCodes = [];
  const seen = new Set();
  let sharedCurriculumExcludedCount = 0;

  if (Array.isArray(options.candidateCodes)) {
    for (const rawEntry of options.candidateCodes) {
      if (isSharedCurriculumRedisKey(rawEntry)) {
        sharedCurriculumExcludedCount += 1;
        continue;
      }
      const clean = normalizeCleanCode(rawEntry);
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        candidateCodes.push(clean);
        if (candidateCodes.length >= batchLimit) break;
      }
    }
  } else {
    const zsetCandidates = await client.zrangeDueCandidates(nowMs, batchLimit * 2);
    for (const entry of zsetCandidates) {
      if (isSharedCurriculumRedisKey(entry.member)) {
        sharedCurriculumExcludedCount += 1;
        continue;
      }
      const clean = normalizeCleanCode(entry.member);
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        candidateCodes.push(clean);
        if (candidateCodes.length >= batchLimit) break;
      }
    }
  }

  let cleanedCount = 0;
  let alreadyCleanedCount = 0;
  let skippedCount = 0;
  let blockedCount = 0;
  let errorCount = 0;
  let resellerExcludedCount = 0;
  let deletedKeyCount = 0;
  let reclaimedBytes = 0;
  let budgetExhausted = false;
  const candidates = [];
  const errors = [];

  for (const cleanCode of candidateCodes) {
    const elapsedSoFar = Date.now() - startMs;
    if (elapsedSoFar >= maxExecutionMs - minRemainingBudgetMs) {
      budgetExhausted = true;
      break;
    }

    const maskedCode = maskLicenseCodeForOutput(cleanCode);
    const defaultCustomerId = deriveCustomerIdFromLicenseCode(cleanCode);

    try {
      const seatRecord = await client.getSeatRecord(cleanCode);
      const regItem = await client.getRegistryItem(cleanCode);

      if (isResellerMasterRecord(cleanCode, seatRecord, regItem)) {
        resellerExcludedCount += 1;
        skippedCount += 1;
        await client.zremCandidate(cleanCode);
        candidates.push({
          customerId: seatRecord?.customerId || defaultCustomerId,
          maskedCode,
          workspaceGeneration: 1,
          status: 'RESELLER_EXCLUDED',
          cleaned: false,
        });
        continue;
      }

      if (!seatRecord || !seatRecord.expiresAt || computeRetentionDeadlineMs(seatRecord.expiresAt) === null) {
        blockedCount += 1;
        candidates.push({
          customerId: seatRecord?.customerId || defaultCustomerId,
          maskedCode,
          workspaceGeneration: normalizeWorkspaceGeneration(seatRecord?.workspaceGeneration),
          status: 'BLOCKED_INCOMPLETE_METADATA',
          cleaned: false,
          reasons: [!seatRecord ? 'MISSING_SEAT_RECORD' : 'MISSING_OR_INVALID_EXPIRES_AT'],
        });
        continue;
      }

      const expMs = Date.parse(String(seatRecord.expiresAt));
      const deadlineMs = expMs + RETENTION_WINDOW_MS;
      const customerId = seatRecord.customerId || defaultCustomerId;
      const targetGen = normalizeWorkspaceGeneration(seatRecord.workspaceGeneration);

      if (nowMs < expMs) {
        skippedCount += 1;
        candidates.push({ customerId, maskedCode, workspaceGeneration: targetGen, status: 'SKIPPED_ACTIVE', cleaned: false });
        continue;
      }
      if (nowMs < deadlineMs) {
        skippedCount += 1;
        candidates.push({ customerId, maskedCode, workspaceGeneration: targetGen, status: 'SKIPPED_IN_RETENTION', cleaned: false });
        continue;
      }

      const isSchool = isSchoolLicenseFallback(cleanCode, seatRecord.maxSeats || regItem?.maxSeats, seatRecord);
      if (
        isSchool &&
        !isPlainObject(seatRecord.teacherSeats) &&
        Array.isArray(seatRecord.devices) &&
        seatRecord.devices.length > 0
      ) {
        blockedCount += 1;
        candidates.push({
          customerId,
          maskedCode,
          workspaceGeneration: targetGen,
          status: 'BLOCKED_SCHOOL_UNMAPPED_TEACHER_SEATS',
          cleaned: false,
          reasons: ['SCHOOL_UNMAPPED_TEACHER_SEATS'],
        });
        continue;
      }

      const ownerToken = `CLEANUP_${runId}_${cleanCode}_${Math.random().toString(36).slice(2, 10)}`;
      const lockAttempt = await client.acquireCandidateLocks(cleanCode, ownerToken, lockTtlMs);
      if (!lockAttempt.acquired) {
        skippedCount += 1;
        candidates.push({
          customerId,
          maskedCode,
          workspaceGeneration: targetGen,
          status: 'SKIPPED_LOCK_CONTENTION',
          cleaned: false,
          reasons: [lockAttempt.reason || 'LOCK_CONTENTION'],
        });
        continue;
      }

      try {
        await client.maybeInjectFault('after_lock_acquire', { cleanCode, targetGen });

        const freshSeat = await client.getSeatRecord(cleanCode);
        const freshExpMs = freshSeat?.expiresAt ? Date.parse(String(freshSeat.expiresAt)) : NaN;
        const freshDeadlineMs = Number.isFinite(freshExpMs) ? freshExpMs + RETENTION_WINDOW_MS : null;
        if (!freshSeat || freshDeadlineMs === null) {
          blockedCount += 1;
          candidates.push({ customerId, maskedCode, workspaceGeneration: targetGen, status: 'BLOCKED_INCOMPLETE_METADATA', cleaned: false });
          continue;
        }
        if (nowMs < freshDeadlineMs) {
          await client.zaddCandidate(cleanCode, freshDeadlineMs);
          skippedCount += 1;
          candidates.push({ customerId, maskedCode, workspaceGeneration: normalizeWorkspaceGeneration(freshSeat.workspaceGeneration), status: 'ABORTED_RENEWED', cleaned: false });
          continue;
        }
        const freshGen = normalizeWorkspaceGeneration(freshSeat.workspaceGeneration);
        if (freshGen !== targetGen) {
          skippedCount += 1;
          candidates.push({ customerId, maskedCode, workspaceGeneration: freshGen, status: 'ABORTED_GENERATION_CHANGED', cleaned: false });
          continue;
        }

        if (freshSeat.workspaceCleanupState === 'cleaned' && Number(freshSeat.lastCleanedGeneration || 0) >= targetGen) {
          await client.maybeInjectFault('retention_index_update', { cleanCode, targetGen });
          await client.zremCandidate(cleanCode);
          const existingJournal = await client.readJournal(cleanCode, targetGen);
          if (existingJournal && existingJournal.state !== 'completed') {
            await client.writeJournal(cleanCode, targetGen, {
              ...existingJournal,
              state: 'completed',
              completedAt: existingJournal.completedAt || nowIso,
            });
          }
          alreadyCleanedCount += 1;
          candidates.push({ customerId, maskedCode, workspaceGeneration: targetGen, status: 'ALREADY_CLEANED', cleaned: false, idempotentReplay: true });
          continue;
        }

        const existingJournal = await client.readJournal(cleanCode, targetGen);
        let plan = null;
        if (
          existingJournal &&
          existingJournal.state === 'in_progress' &&
          freshSeat.workspaceCleanupState === 'cleanup_in_progress'
        ) {
          if (!validateJournalBoundariesStrict(existingJournal, cleanCode, targetGen)) {
            blockedCount += 1;
            candidates.push({ customerId, maskedCode, workspaceGeneration: targetGen, status: 'BLOCKED_INVALID_RECOVERY_JOURNAL', cleaned: false });
            continue;
          }
          plan = {
            chunkKeys: existingJournal.chunkKeys,
            baseKeys: existingJournal.baseKeys,
            manifestKey: existingJournal.manifestKey,
          };
        } else {
          const verified = await verifyRedisOwnershipAndBuildPlan({ client, cleanCode, targetGen, seatRecord: freshSeat });
          if (!verified.ok) {
            blockedCount += 1;
            candidates.push({ customerId, maskedCode, workspaceGeneration: targetGen, status: verified.status, cleaned: false, reasons: verified.reasons });
            continue;
          }
          plan = verified;

          const prevRetry = Number(freshSeat.cleanupRetryCount || 0);
          await client.fencedSaveSeatCleanupState(cleanCode, ownerToken, lockAttempt.fenceToken, (prev) => ({
            workspaceCleanupState: 'cleanup_in_progress',
            lastCleanedGeneration: Number(prev.lastCleanedGeneration || 0),
            lastCleanedAt: prev.lastCleanedAt ?? null,
            cleanupRetryCount: prevRetry + 1,
            cleanupHistory: Array.isArray(prev.cleanupHistory) ? [...prev.cleanupHistory] : [],
            updatedAt: nowIso,
          }));
          await client.writeJournal(cleanCode, targetGen, {
            schemaVersion: 1,
            cleanLicenseCode: cleanCode,
            customerId: freshSeat.customerId || customerId,
            workspaceGeneration: targetGen,
            state: 'in_progress',
            runId,
            startedAt: nowIso,
            chunkKeys: plan.chunkKeys,
            baseKeys: plan.baseKeys,
            manifestKey: plan.manifestKey,
          });
        }

        const allowedLogicalKeySet = new Set([...plan.chunkKeys, ...plan.baseKeys, plan.manifestKey]);
        let candDeleted = 0;
        let candBytes = 0;

        await client.maybeInjectFault('before_delete', { cleanCode, targetGen });

        if (plan.chunkKeys.length > 0) {
          const renewed = await client.renewCandidateLocks(cleanCode, ownerToken, lockTtlMs);
          if (!renewed) throw new CleanupIsolationError('LOCK_LOST', 'Lease lock hilang sebelum hapus chunk.', 409);
          // Fault hook kompatibel dengan uji 6 titik crash
          await client.maybeInjectFault('partial_chunk_delete', { cleanCode, key: plan.chunkKeys[0], targetGen });
          const cRes = await client.unlinkValidatedBatch(plan.chunkKeys, {
            cleanCode,
            generation: targetGen,
            stage: 'chunk_delete',
            allowedLogicalKeySet,
          });
          candDeleted += cRes.deletedCount;
          candBytes += cRes.bytesReclaimed;
        }

        if (plan.baseKeys.length > 0) {
          const renewed = await client.renewCandidateLocks(cleanCode, ownerToken, lockTtlMs);
          if (!renewed) throw new CleanupIsolationError('LOCK_LOST', 'Lease lock hilang sebelum hapus baseKey.', 409);
          const bRes = await client.unlinkValidatedBatch(plan.baseKeys, {
            cleanCode,
            generation: targetGen,
            stage: 'base_key_delete',
            allowedLogicalKeySet,
          });
          candDeleted += bRes.deletedCount;
          candBytes += bRes.bytesReclaimed;
        }

        await client.maybeInjectFault('manifest_delete', { cleanCode, key: plan.manifestKey, targetGen });
        const mRes = await client.unlinkValidatedBatch([plan.manifestKey], {
          cleanCode,
          generation: targetGen,
          stage: 'manifest_delete',
          allowedLogicalKeySet,
        });
        candDeleted += mRes.deletedCount;
        candBytes += mRes.bytesReclaimed;

        // Batched MGET verification — nol key workspace target boleh tersisa sebelum state='cleaned'
        const verifyList = Array.from(allowedLogicalKeySet);
        const verifyVals = await client.mgetLogicalRaw(verifyList);
        if (verifyVals.some((v) => v !== null && v !== undefined)) {
          throw new CleanupIsolationError('CLEANUP_VERIFICATION_INCOMPLETE', 'Masih terdapat key tersisa setelah UNLINK.', 500);
        }

        await client.maybeInjectFault('seat_state_update', { cleanCode, targetGen });
        const renewedBeforeSeat = await client.renewCandidateLocks(cleanCode, ownerToken, lockTtlMs);
        if (!renewedBeforeSeat) {
          throw new CleanupIsolationError('LOCK_LOST', 'Lease lock hilang sebelum update status cleaned.', 409);
        }
        const finalDeadlineIso = new Date(freshDeadlineMs).toISOString();
        await client.fencedSaveSeatCleanupState(cleanCode, ownerToken, lockAttempt.fenceToken, (prev) => {
          const prevHist = Array.isArray(prev.cleanupHistory) ? [...prev.cleanupHistory] : [];
          prevHist.push({
            generation: targetGen,
            cleanedAt: nowIso,
            retentionDeadline: finalDeadlineIso,
            deletedKeyCount: candDeleted,
            reclaimedBytesEstimate: candBytes,
            runId,
          });
          return {
            workspaceCleanupState: 'cleaned',
            lastCleanedGeneration: targetGen,
            lastCleanedAt: nowIso,
            cleanupRetryCount: 0,
            cleanupHistory: prevHist.slice(-20),
            updatedAt: nowIso,
          };
        });

        await client.writeJournal(cleanCode, targetGen, {
          schemaVersion: 1,
          cleanLicenseCode: cleanCode,
          customerId: freshSeat.customerId || customerId,
          workspaceGeneration: targetGen,
          state: 'completed',
          runId,
          completedAt: nowIso,
          chunkKeys: plan.chunkKeys,
          baseKeys: plan.baseKeys,
          manifestKey: plan.manifestKey,
        });

        await client.maybeInjectFault('retention_index_update', { cleanCode, targetGen });
        await client.zremCandidate(cleanCode);

        cleanedCount += 1;
        deletedKeyCount += candDeleted;
        reclaimedBytes += candBytes;
        candidates.push({
          customerId,
          maskedCode,
          workspaceGeneration: targetGen,
          status: 'CLEANED',
          workspaceCleanupState: 'cleaned',
          cleaned: true,
          deletedKeyCount: candDeleted,
          reclaimedBytes: candBytes,
        });
      } finally {
        await client.releaseCandidateLocks(cleanCode, ownerToken);
      }
    } catch (err) {
      errorCount += 1;
      const errCode = err?.code || 'CLEANUP_CANDIDATE_FAILED';
      errors.push({
        candidateMasked: maskedCode,
        code: errCode,
        message: sanitizeDiagnosticText(err?.message || 'Cleanup gagal pada tahap tengah.'),
      });
      candidates.push({
        customerId: defaultCustomerId,
        maskedCode,
        workspaceGeneration: 1,
        status: 'PARTIAL_FAILURE_RECOVERABLE',
        cleaned: false,
        reasons: [errCode],
      });
    }
  }

  const report = {
    ok: errorCount === 0,
    runId,
    environment: envLabel,
    canaryMode: isCanary,
    batchLimit,
    scannedCount: candidateCodes.length,
    cleanedCount,
    alreadyCleanedCount,
    skippedCount,
    blockedCount,
    errorCount,
    resellerExcludedCount,
    sharedCurriculumExcludedCount,
    shared_key_touched: client.getSharedKeyTouchedCount ? client.getSharedKeyTouchedCount() : 0,
    deletedKeyCount,
    reclaimedBytes,
    budgetExhausted,
    elapsedMs: Date.now() - startMs,
    candidates,
    errors,
  };

  logRetentionCleanupEvent(errorCount > 0 ? 'warn' : 'info', 'cleanup_run_completed', report);
  return report;
}

/**
 * Daftar jurnal cleanup `in_progress` yang tersimpan dengan TTL di Redis.
 */
export async function listActiveCleanupJournals({ client }) {
  const keys = await client.listActiveJournalKeys();
  const out = [];
  for (const jKey of keys) {
    const raw = await client.getLogicalRaw(jKey);
    const parsed = parseJsonSafe(raw);
    if (!parsed.ok || !isPlainObject(parsed.value)) continue;
    const doc = parsed.value;
    if (doc.state !== 'in_progress') continue;
    out.push({
      maskedCode: maskLicenseCodeForOutput(doc.cleanLicenseCode),
      customerId: doc.customerId || deriveCustomerIdFromLicenseCode(doc.cleanLicenseCode),
      workspaceGeneration: normalizeWorkspaceGeneration(doc.workspaceGeneration),
      state: doc.state,
      runId: doc.runId || null,
      startedAt: doc.startedAt || null,
      chunkCount: Array.isArray(doc.chunkKeys) ? doc.chunkKeys.length : 0,
      baseKeyCount: Array.isArray(doc.baseKeys) ? doc.baseKeys.length : 0,
    });
  }
  return out;
}

/**
 * Pemulihan jurnal `in_progress` melalui antrean aktif di Redis.
 */
export async function resumeIncompleteCleanupJournals(options = {}) {
  const client =
    options.client ||
    createUpstashRedisCleanupClient({
      creds: options.creds,
      runId: options.runId || `resume_${Date.now()}`,
      faultInjector: options.faultInjector || null,
    });
  const activeKeys = await client.listActiveJournalKeys();
  const codesToResume = [];
  for (const jKey of activeKeys) {
    const raw = await client.getLogicalRaw(jKey);
    const parsed = parseJsonSafe(raw);
    if (parsed.ok && parsed.value?.state === 'in_progress' && parsed.value?.cleanLicenseCode) {
      codesToResume.push(normalizeCleanCode(parsed.value.cleanLicenseCode));
    }
  }
  if (codesToResume.length === 0) {
    return {
      ok: true,
      resumedCount: 0,
      cleanedCount: 0,
      alreadyCleanedCount: 0,
      errorCount: 0,
      shared_key_touched: 0,
      candidates: [],
      errors: [],
    };
  }
  const runReport = await runRedisWorkspaceRetentionCleanup({
    ...options,
    client,
    candidateCodes: codesToResume,
  });
  return {
    ...runReport,
    resumedCount: codesToResume.length,
  };
}

/**
 * Handler Cron retensi yang siap dipasang pasca-Canary 14 hari (belum didaftarkan di vercel.json!).
 * Kontrak keamanan: GET-only, tolak query-secret (401), fail-closed CRON_SECRET (503/401),
 * kill-switch WORKSPACE_CLEANUP_ENABLED (default false), dan gate RISK-08 Production.
 */
export async function handleWorkspaceRetentionCleanupCronRequest(req, res, options = {}) {
  res.setHeader('Cache-Control', 'no-store');

  if (req?.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({
      ok: false,
      reason: 'METHOD_NOT_ALLOWED',
      message: 'Endpoint cron retensi hanya menerima metode HTTP GET.',
    });
  }

  const urlObj = req.url ? new URL(String(req.url), 'http://localhost') : null;
  const forbiddenQueryKeys = ['secret', 'token', 'cron_secret', 'cronSecret', 'webhook_token'];
  const hasQuerySecret = forbiddenQueryKeys.some((key) => {
    const paramVal = urlObj?.searchParams.get(key);
    const queryVal = req?.query?.[key];
    return (
      (paramVal !== null && String(paramVal).trim() !== '') ||
      (queryVal !== undefined && String(queryVal).trim() !== '')
    );
  });
  if (hasQuerySecret) {
    return res.status(401).json({
      ok: false,
      reason: 'QUERY_SECRET_FORBIDDEN',
      message: 'CRON_SECRET dilarang dikirim melalui query parameter URL.',
    });
  }

  const cronSecret = String(process.env.CRON_SECRET || '').trim();
  if (!cronSecret || cronSecret.length < 32) {
    return res.status(503).json({
      ok: false,
      reason: 'CRON_SECRET_NOT_CONFIGURED',
      message: 'CRON_SECRET belum dikonfigurasi pada server (minimal 32 karakter).',
    });
  }

  const authHeader = String(req.headers?.authorization || req.headers?.Authorization || '').trim();
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  if (!bearerToken || !timingSafeCompareLocal(cronSecret, bearerToken)) {
    return res.status(401).json({
      ok: false,
      reason: 'UNAUTHORIZED_CRON',
      message: 'Header Authorization Bearer CRON_SECRET tidak valid.',
    });
  }

  if (String(process.env.WORKSPACE_CLEANUP_ENABLED || '').trim() !== 'true') {
    return res.status(200).json({
      ok: true,
      skipped: true,
      reason: 'WORKSPACE_CLEANUP_DISABLED',
      cleanedCount: 0,
      shared_key_touched: 0,
    });
  }

  if (
    isLiveProductionRuntime() &&
    String(process.env.WORKSPACE_CLEANUP_PROD_BACKUP_VERIFIED || '').trim() !== 'true'
  ) {
    return res.status(403).json({
      ok: false,
      reason: 'PRODUCTION_BACKUP_NOT_VERIFIED',
      message: 'Cleanup Production terkunci (RISK-08): backup/PITR Upstash Production belum terverifikasi.',
    });
  }

  try {
    const report = await runRedisWorkspaceRetentionCleanup(options);
    return res.status(200).json(report);
  } catch (err) {
    const status = err?.statusCode === 403 ? 403 : 503;
    return res.status(status).json({
      ok: false,
      reason: err?.code || 'CLEANUP_CRON_FAILED',
      message: sanitizeDiagnosticText(err?.message || 'Eksekusi cron retensi gagal.'),
    });
  }
}
