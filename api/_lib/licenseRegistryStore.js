/**
 * Fase 5 (Task 14.5L) — Partitioned License Registry V2 Store.
 * Menggantikan bottleneck full-array JSON overwrite (`asesmerdeka:admin:license_registry:v1`)
 * dengan struktur Redis terpartisi O(1):
 * - HASH  `asesmerdeka:admin:license_registry:v2:items` (field = CLEAN_CODE, val = JSON entry)
 * - ZSET  `asesmerdeka:admin:license_registry:v2:idx` (member = CLEAN_CODE, score = updatedAtMs)
 * - SET   `asesmerdeka:admin:license_registry:v2:env:<production|staging>`
 * - ZSET  `asesmerdeka:reseller:customers_idx:v1:<RESELLER_ID>` (member = CLEAN_CODE, score = createdAtMs)
 * - META  `asesmerdeka:admin:license_registry:v2:meta`
 *
 * Kompatibilitas mundur: pembacaan melakukan merge deterministik V2 > Legacy V1
 * (sehingga kode yang sudah diperbarui atau `deleted: true` di V2 tidak pernah tertimpa V1).
 */

import { fetchWithTimeout, normalizeCleanCode, maskLicenseCodeForOutput } from './workspaceRetention.js';
import { logRegistryEvent } from './structuredLogger.js';

export const REGISTRY_LEGACY_V1_KEY = 'asesmerdeka:admin:license_registry:v1';
export const REGISTRY_V2_HASH_KEY = 'asesmerdeka:admin:license_registry:v2:items';
export const REGISTRY_V2_INDEX_ZSET_KEY = 'asesmerdeka:admin:license_registry:v2:idx';
export const REGISTRY_V2_ENV_SET_PREFIX = 'asesmerdeka:admin:license_registry:v2:env:';
export const RESELLER_CUSTOMERS_IDX_PREFIX = 'asesmerdeka:reseller:customers_idx:v1:';
export const REGISTRY_V2_META_KEY = 'asesmerdeka:admin:license_registry:v2:meta';

const HMGET_BATCH_SIZE = 50;

export function buildRegistryEnvSetKey(envName) {
  const lower = String(envName || '').trim().toLowerCase();
  if (lower === 'staging' || lower === 'preview') {
    return `${REGISTRY_V2_ENV_SET_PREFIX}staging`;
  }
  return `${REGISTRY_V2_ENV_SET_PREFIX}production`;
}

export function buildResellerCustomersIdxKey(resellerOwnerId) {
  const clean = String(resellerOwnerId || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '_');
  return clean ? `${RESELLER_CUSTOMERS_IDX_PREFIX}${clean}` : '';
}

function isStagingEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const code = normalizeCleanCode(entry.code || entry.licenseCode || '');
  const envStr = String(entry.environment || '').trim().toLowerCase();
  return code.startsWith('ASM-STG1-') || code.startsWith('ASM-STG2-') || envStr === 'staging';
}

function parseTimestampMs(raw, fallbackMs) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.floor(raw);
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallbackMs;
}

function createRedisRegistryError(message, reason = 'REDIS_REGISTRY_READ_FAILED') {
  const err = new Error(message || 'Layanan registri lisensi Redis sementara tidak tersedia.');
  err.name = 'RedisUnavailableError';
  err.statusCode = 503;
  err.reason = reason;
  err.redisUnavailable = true;
  return err;
}

async function execUpstashCommand(creds, commandArgs, errorReason = 'REDIS_REGISTRY_READ_FAILED') {
  const endpoint = String(creds.url || '').replace(/\/$/, '');
  let res;
  try {
    res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(commandArgs),
    });
  } catch {
    throw createRedisRegistryError('Gagal menghubungi Redis untuk registri lisensi.', errorReason);
  }
  if (!res || !res.ok) {
    throw createRedisRegistryError('Respons HTTP Redis tidak valid untuk registri lisensi.', errorReason);
  }
  const data = await res.json().catch(() => null);
  if (!data || data.error) {
    throw createRedisRegistryError('Respons perintah Redis gagal untuk registri lisensi.', errorReason);
  }
  return data.result;
}

async function readLegacyV1Array(creds) {
  const endpoint = `${String(creds.url || '').replace(/\/$/, '')}/get/${encodeURIComponent(
    REGISTRY_LEGACY_V1_KEY
  )}`;
  let res;
  try {
    res = await fetchWithTimeout(endpoint, {
      method: 'GET',
      headers: { Authorization: `Bearer ${creds.token}` },
    });
  } catch {
    throw createRedisRegistryError(
      'Gagal membaca registri lisensi dari Redis.',
      'REDIS_REGISTRY_READ_FAILED'
    );
  }
  if (!res || !res.ok) {
    throw createRedisRegistryError(
      'Gagal membaca registri lisensi dari Redis.',
      'REDIS_REGISTRY_READ_FAILED'
    );
  }
  const data = await res.json().catch(() => null);
  if (!data || data.error) {
    throw createRedisRegistryError(
      'Respons pembacaan registri lisensi dari Redis tidak valid.',
      'REDIS_REGISTRY_READ_FAILED'
    );
  }
  if (data.result === null || data.result === undefined || data.result === '') {
    return [];
  }
  try {
    const parsed = typeof data.result === 'string' ? JSON.parse(data.result) : data.result;
    if (!Array.isArray(parsed)) {
      throw new Error('Registry payload is not an array');
    }
    return parsed;
  } catch {
    throw createRedisRegistryError(
      'Format registri lisensi pada Redis tidak valid.',
      'REDIS_REGISTRY_READ_FAILED'
    );
  }
}

export const LUA_UPSERT_PARTITIONED_REGISTRY_SCRIPT = `
-- ASESMERDEKA_UPSERT_PARTITIONED_REGISTRY_V2
local hashKey = KEYS[1]
local idxKey = KEYS[2]
local envSetKey = KEYS[3] or ''
local resellerIdxKey = KEYS[4] or ''

local patchJson = ARGV[1] or ''
local updatedScoreMs = tonumber(ARGV[2]) or 0
local createdScoreMs = tonumber(ARGV[3]) or updatedScoreMs

local okPatch, patch = pcall(cjson.decode, patchJson)
if not okPatch or type(patch) ~= 'table' or not patch.code or patch.code == '' then
  return {'INVALID_PATCH', ''}
end

local cleanCode = tostring(patch.code)
local existingRaw = redis.call('HGET', hashKey, cleanCode)
local existing = nil
if existingRaw and existingRaw ~= '' then
  local okEx, decodedEx = pcall(cjson.decode, existingRaw)
  if okEx and type(decodedEx) == 'table' then
    existing = decodedEx
  end
end

local target = nil
if patch.replaceEntry and type(patch.replaceEntry) == 'table' then
  target = patch.replaceEntry
elseif existing ~= nil then
  target = existing
  if patch.updatedAt and patch.updatedAt ~= '' then target.updatedAt = patch.updatedAt end
  if patch.label and patch.label ~= '' then target.label = patch.label end
  if patch.planType and patch.planType ~= '' then target.planType = patch.planType end
  if patch.tier and patch.tier ~= '' then target.tier = patch.tier end
  if patch.activatedAt and patch.activatedAt ~= '' and (not target.activatedAt or target.activatedAt == cjson.null or target.activatedAt == '') then
    target.activatedAt = patch.activatedAt
  end
  if patch.hasExpiresAt then target.expiresAt = patch.expiresAt end
  if patch.transactionId and patch.transactionId ~= '' then target.transactionId = patch.transactionId end
  if patch.teacherSeats then target.teacherSeats = patch.teacherSeats end
  if patch.resellerOwnerId and patch.resellerOwnerId ~= '' then target.resellerOwnerId = patch.resellerOwnerId end
  if patch.devices and type(patch.devices) == 'table' then
    if type(target.devices) ~= 'table' then target.devices = {} end
    for _, dev in ipairs(patch.devices) do
      local exists = false
      for _, exDev in ipairs(target.devices) do
        if exDev == dev then exists = true break end
      end
      if not exists then
        table.insert(target.devices, dev)
      end
    end
  end
  if patch.usedSeats ~= nil then target.usedSeats = patch.usedSeats end
  if patch.status ~= nil then target.status = patch.status end
  if patch.lifecycleState ~= nil then target.lifecycleState = patch.lifecycleState end
  if patch.workspaceCleanupState ~= nil then target.workspaceCleanupState = patch.workspaceCleanupState end
  if patch.lastCleanedGeneration ~= nil then target.lastCleanedGeneration = patch.lastCleanedGeneration end
  if patch.lastCleanedAt ~= nil then target.lastCleanedAt = patch.lastCleanedAt end
  if patch.deleted ~= nil then target.deleted = patch.deleted end
elseif patch.newEntry and type(patch.newEntry) == 'table' then
  target = patch.newEntry
else
  target = patch
end

redis.call('HSET', hashKey, cleanCode, cjson.encode(target))
redis.call('ZADD', idxKey, updatedScoreMs, cleanCode)
if envSetKey ~= '' then
  redis.call('SADD', envSetKey, cleanCode)
end
if resellerIdxKey ~= '' then
  if target.deleted then
    redis.call('ZREM', resellerIdxKey, cleanCode)
  else
    redis.call('ZADD', resellerIdxKey, createdScoreMs, cleanCode)
  end
end

return {'OK', cleanCode}
`.trim();

function applyLocalRegistryPatch(localStore, patch) {
  if (!Array.isArray(localStore) || !patch || !patch.code) return;
  const cleanCode = normalizeCleanCode(patch.code);
  const idx = localStore.findIndex(
    (item) => item && normalizeCleanCode(item.code || item.licenseCode) === cleanCode
  );
  if (idx >= 0) {
    if (patch.replaceEntry && typeof patch.replaceEntry === 'object') {
      localStore[idx] = { ...patch.replaceEntry, code: cleanCode };
      return;
    }
    const target = { ...localStore[idx] };
    if (patch.updatedAt) target.updatedAt = patch.updatedAt;
    if (patch.label) target.label = patch.label;
    if (patch.planType) target.planType = patch.planType;
    if (patch.tier) target.tier = patch.tier;
    if (patch.activatedAt && !target.activatedAt) target.activatedAt = patch.activatedAt;
    if (patch.hasExpiresAt) target.expiresAt = patch.expiresAt;
    if (patch.transactionId) target.transactionId = patch.transactionId;
    if (patch.teacherSeats) target.teacherSeats = patch.teacherSeats;
    if (patch.resellerOwnerId) target.resellerOwnerId = patch.resellerOwnerId;
    if (Array.isArray(patch.devices)) {
      const merged = Array.isArray(target.devices) ? [...target.devices] : [];
      for (const dev of patch.devices) {
        if (!merged.includes(dev)) merged.push(dev);
      }
      target.devices = merged;
    }
    if (patch.usedSeats !== undefined) target.usedSeats = patch.usedSeats;
    if (patch.status !== undefined) target.status = patch.status;
    if (patch.lifecycleState !== undefined) target.lifecycleState = patch.lifecycleState;
    if (patch.workspaceCleanupState !== undefined) {
      target.workspaceCleanupState = patch.workspaceCleanupState;
    }
    if (patch.lastCleanedGeneration !== undefined) {
      target.lastCleanedGeneration = patch.lastCleanedGeneration;
    }
    if (patch.lastCleanedAt !== undefined) target.lastCleanedAt = patch.lastCleanedAt;
    if (patch.deleted !== undefined) target.deleted = patch.deleted;
    localStore[idx] = target;
  } else {
    const entry = patch.replaceEntry || patch.newEntry || patch;
    localStore.unshift({ ...entry, code: cleanCode });
  }
}

export async function upsertPartitionedRegistryEntry({
  creds,
  evalScriptFn,
  patch,
  localStore = null,
}) {
  if (!patch || !patch.code) {
    return { ok: false, reason: 'INVALID_PATCH' };
  }
  const cleanCode = normalizeCleanCode(patch.code);
  if (!cleanCode) {
    return { ok: false, reason: 'INVALID_PATCH' };
  }

  const nowMs = Date.now();
  const baseEntry = patch.replaceEntry || patch.newEntry || patch;
  const normalizedPatch = {
    ...patch,
    code: cleanCode,
    updatedAt: patch.updatedAt || baseEntry?.updatedAt || new Date(nowMs).toISOString(),
  };
  if (normalizedPatch.replaceEntry && typeof normalizedPatch.replaceEntry === 'object') {
    normalizedPatch.replaceEntry = {
      ...normalizedPatch.replaceEntry,
      code: cleanCode,
      updatedAt: normalizedPatch.replaceEntry.updatedAt || normalizedPatch.updatedAt,
    };
  }
  if (normalizedPatch.newEntry && typeof normalizedPatch.newEntry === 'object') {
    normalizedPatch.newEntry = {
      ...normalizedPatch.newEntry,
      code: cleanCode,
      updatedAt: normalizedPatch.newEntry.updatedAt || normalizedPatch.updatedAt,
    };
  }

  if (!creds || !creds.configured) {
    if (Array.isArray(localStore)) {
      applyLocalRegistryPatch(localStore, normalizedPatch);
    }
    return { ok: true, configured: false, code: cleanCode };
  }

  const envName = isStagingEntry(baseEntry) ? 'staging' : 'production';
  const envSetKey = buildRegistryEnvSetKey(envName);
  const resellerOwnerId =
    baseEntry?.resellerOwnerId || normalizedPatch.resellerOwnerId || '';
  const resellerIdxKey = resellerOwnerId ? buildResellerCustomersIdxKey(resellerOwnerId) : '';
  const updatedScoreMs = parseTimestampMs(normalizedPatch.updatedAt, nowMs);
  const createdScoreMs = parseTimestampMs(baseEntry?.createdAt, updatedScoreMs);

  let evalRes;
  if (typeof evalScriptFn === 'function') {
    evalRes = await evalScriptFn(
      LUA_UPSERT_PARTITIONED_REGISTRY_SCRIPT,
      [REGISTRY_V2_HASH_KEY, REGISTRY_V2_INDEX_ZSET_KEY, envSetKey, resellerIdxKey],
      [JSON.stringify(normalizedPatch), String(updatedScoreMs), String(createdScoreMs)]
    );
  } else {
    const result = await execUpstashCommand(
      creds,
      [
        'EVAL',
        LUA_UPSERT_PARTITIONED_REGISTRY_SCRIPT,
        '4',
        REGISTRY_V2_HASH_KEY,
        REGISTRY_V2_INDEX_ZSET_KEY,
        envSetKey,
        resellerIdxKey,
        JSON.stringify(normalizedPatch),
        String(updatedScoreMs),
        String(createdScoreMs),
      ],
      'REDIS_REGISTRY_WRITE_FAILED'
    );
    evalRes = { configured: true, result };
  }

  const tag = Array.isArray(evalRes?.result) ? evalRes.result[0] : '';
  if (tag !== 'OK') {
    throw createRedisRegistryError(
      'Gagal memperbarui registri lisensi terpartisi secara atomik di Redis.',
      'REDIS_REGISTRY_WRITE_FAILED'
    );
  }

  logRegistryEvent('info', 'registry_v2_upsert', {
    maskedCode: maskLicenseCodeForOutput(cleanCode),
    environment: envName,
    hasResellerIndex: Boolean(resellerIdxKey),
    deleted: Boolean(baseEntry?.deleted),
  });

  return { ok: true, configured: true, code: cleanCode };
}

export async function getRegistryEntryByCodeFromRedis({
  creds,
  code,
  localStore = null,
}) {
  const cleanCode = normalizeCleanCode(code);
  if (!cleanCode) return null;

  if (!creds || !creds.configured) {
    if (!Array.isArray(localStore)) return null;
    const found = localStore.find(
      (item) => item && normalizeCleanCode(item.code || item.licenseCode) === cleanCode
    );
    return found ? { ...found } : null;
  }

  // 1. O(1) lookup di HASH V2
  const rawV2 = await execUpstashCommand(
    creds,
    ['HGET', REGISTRY_V2_HASH_KEY, cleanCode],
    'REDIS_REGISTRY_READ_FAILED'
  );
  if (rawV2 !== null && rawV2 !== undefined && rawV2 !== '') {
    try {
      const parsed = typeof rawV2 === 'string' ? JSON.parse(rawV2) : rawV2;
      if (parsed && typeof parsed === 'object') {
        return parsed;
      }
    } catch {
      throw createRedisRegistryError(
        'Format entri registri V2 pada Redis tidak valid.',
        'REDIS_REGISTRY_READ_FAILED'
      );
    }
  }

  // 2. Fallback kompatibilitas mundur ke array Legacy V1
  const legacyList = await readLegacyV1Array(creds);
  const foundLegacy = legacyList.find(
    (item) => item && normalizeCleanCode(item.code || item.licenseCode) === cleanCode
  );
  return foundLegacy ? { ...foundLegacy } : null;
}

async function readAllV2EntriesFromRedis(creds) {
  const orderedCodesRaw = await execUpstashCommand(
    creds,
    ['ZREVRANGE', REGISTRY_V2_INDEX_ZSET_KEY, '0', '-1'],
    'REDIS_REGISTRY_READ_FAILED'
  );
  const orderedCodes = Array.isArray(orderedCodesRaw)
    ? orderedCodesRaw.map((c) => normalizeCleanCode(c)).filter(Boolean)
    : [];

  const entries = [];
  if (orderedCodes.length > 0) {
    for (let i = 0; i < orderedCodes.length; i += HMGET_BATCH_SIZE) {
      const chunk = orderedCodes.slice(i, i + HMGET_BATCH_SIZE);
      const rawVals = await execUpstashCommand(
        creds,
        ['HMGET', REGISTRY_V2_HASH_KEY, ...chunk],
        'REDIS_REGISTRY_READ_FAILED'
      );
      if (Array.isArray(rawVals)) {
        for (const rawItem of rawVals) {
          if (!rawItem) continue;
          try {
            const parsed = typeof rawItem === 'string' ? JSON.parse(rawItem) : rawItem;
            if (parsed && typeof parsed === 'object' && parsed.code) {
              entries.push(parsed);
            }
          } catch {
            // Skip malformed single item without breaking entire listing
          }
        }
      }
    }
    return entries;
  }

  // Fallback jika ZSET indeks kosong namun HASH memiliki entri
  const hgetallRaw = await execUpstashCommand(
    creds,
    ['HGETALL', REGISTRY_V2_HASH_KEY],
    'REDIS_REGISTRY_READ_FAILED'
  );
  if (Array.isArray(hgetallRaw)) {
    for (let i = 0; i < hgetallRaw.length; i += 2) {
      const rawVal = hgetallRaw[i + 1];
      if (!rawVal) continue;
      try {
        const parsed = typeof rawVal === 'string' ? JSON.parse(rawVal) : rawVal;
        if (parsed && typeof parsed === 'object' && parsed.code) {
          entries.push(parsed);
        }
      } catch {
        // ignore single corrupt entry
      }
    }
  } else if (hgetallRaw && typeof hgetallRaw === 'object') {
    for (const rawVal of Object.values(hgetallRaw)) {
      if (!rawVal) continue;
      try {
        const parsed = typeof rawVal === 'string' ? JSON.parse(rawVal) : rawVal;
        if (parsed && typeof parsed === 'object' && parsed.code) {
          entries.push(parsed);
        }
      } catch {
        // ignore single corrupt entry
      }
    }
  }
  return entries;
}

/**
 * Membaca seluruh registri terpadu (V2 + fallback Legacy V1).
 * Invarian mutlak: V2 selalu menang atas Legacy V1 (mencegah kebangkitan kode yang sudah dihapus di V2).
 */
export async function readMergedRegistryFromRedis({ creds, localStore = null }) {
  if (!creds || !creds.configured) {
    return Array.isArray(localStore) ? localStore.map((x) => ({ ...x })) : [];
  }

  const [v2Entries, v1Entries] = await Promise.all([
    readAllV2EntriesFromRedis(creds),
    readLegacyV1Array(creds),
  ]);

  const mergedMap = new Map();
  // 1. Masukkan V2 terlebih dahulu agar memiliki prioritas tertinggi (termasuk urutan terbaru)
  for (const item of v2Entries) {
    const cleanCode = normalizeCleanCode(item?.code || item?.licenseCode || '');
    if (cleanCode && !mergedMap.has(cleanCode)) {
      mergedMap.set(cleanCode, { ...item, code: cleanCode });
    }
  }
  // 2. Tambahkan Legacy V1 hanya jika belum ada di V2
  for (const item of v1Entries) {
    const cleanCode = normalizeCleanCode(item?.code || item?.licenseCode || '');
    if (cleanCode && !mergedMap.has(cleanCode)) {
      mergedMap.set(cleanCode, { ...item, code: cleanCode });
    }
  }

  return Array.from(mergedMap.values());
}

export async function listRegistryPaginatedFromRedis({
  creds,
  localStore = null,
  page = 1,
  pageSize = 50,
  resellerOwnerId = '',
  filterEntryFn = null,
}) {
  const safePage = Math.max(1, Math.floor(Number(page) || 1));
  const safePageSize = Math.min(Math.max(1, Math.floor(Number(pageSize) || 50)), 200);
  const cleanResellerId = String(resellerOwnerId || '').trim().toUpperCase();

  let candidates = [];
  if (creds && creds.configured && cleanResellerId) {
    const idxKey = buildResellerCustomersIdxKey(cleanResellerId);
    const indexedCodesRaw = idxKey
      ? await execUpstashCommand(
          creds,
          ['ZREVRANGE', idxKey, '0', '-1'],
          'REDIS_REGISTRY_READ_FAILED'
        )
      : [];
    const indexedCodes = Array.isArray(indexedCodesRaw)
      ? indexedCodesRaw.map((c) => normalizeCleanCode(c)).filter(Boolean)
      : [];

    if (indexedCodes.length > 0) {
      const seen = new Set();
      for (let i = 0; i < indexedCodes.length; i += HMGET_BATCH_SIZE) {
        const chunk = indexedCodes.slice(i, i + HMGET_BATCH_SIZE);
        const vals = await execUpstashCommand(
          creds,
          ['HMGET', REGISTRY_V2_HASH_KEY, ...chunk],
          'REDIS_REGISTRY_READ_FAILED'
        );
        if (Array.isArray(vals)) {
          for (const rawItem of vals) {
            if (!rawItem) continue;
            try {
              const parsed = typeof rawItem === 'string' ? JSON.parse(rawItem) : rawItem;
              const code = normalizeCleanCode(parsed?.code || '');
              if (code && !seen.has(code)) {
                seen.add(code);
                candidates.push({ ...parsed, code });
              }
            } catch {
              // ignore corrupt item
            }
          }
        }
      }
      // Also include any unmigrated legacy V1 entries owned by this reseller
      const legacyList = await readLegacyV1Array(creds);
      for (const item of legacyList) {
        const code = normalizeCleanCode(item?.code || item?.licenseCode || '');
        if (
          code &&
          !seen.has(code) &&
          String(item?.resellerOwnerId || '').trim().toUpperCase() === cleanResellerId
        ) {
          seen.add(code);
          candidates.push({ ...item, code });
        }
      }
    } else {
      const merged = await readMergedRegistryFromRedis({ creds, localStore });
      candidates = merged.filter(
        (item) => String(item?.resellerOwnerId || '').trim().toUpperCase() === cleanResellerId
      );
    }
  } else {
    const merged = await readMergedRegistryFromRedis({ creds, localStore });
    candidates = cleanResellerId
      ? merged.filter(
          (item) => String(item?.resellerOwnerId || '').trim().toUpperCase() === cleanResellerId
        )
      : merged;
  }

  const filtered =
    typeof filterEntryFn === 'function' ? candidates.filter((item) => filterEntryFn(item)) : candidates;
  const totalCount = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / safePageSize));
  const offset = (safePage - 1) * safePageSize;
  const items = filtered.slice(offset, offset + safePageSize);

  return {
    items,
    pagination: {
      page: safePage,
      pageSize: safePageSize,
      totalCount,
      totalPages,
      hasMore: offset + items.length < totalCount,
    },
  };
}

/**
 * Migrasi idempoten & aman (non-destruktif) dari Legacy V1 JSON array ke Partitioned Registry V2.
 * - Tidak pernah menimpa entri yang sudah ada di V2.
 * - Tidak pernah menghapus key Legacy V1.
 */
export async function migrateLegacyRegistryV1ToV2({
  creds,
  evalScriptFn,
  localStore = null,
  dryRun = true,
  batchLimit = 100,
}) {
  const safeLimit = Math.min(Math.max(1, Math.floor(Number(batchLimit) || 100)), 500);
  const nowIso = new Date().toISOString();

  if (!creds || !creds.configured) {
    const list = Array.isArray(localStore) ? localStore : [];
    const valid = list.filter((x) => x && normalizeCleanCode(x.code || x.licenseCode));
    const report = {
      ok: true,
      configured: false,
      dryRun: Boolean(dryRun),
      mutated: false,
      legacyCount: valid.length,
      alreadyInV2Count: valid.length,
      toMigrateCount: 0,
      migratedCount: 0,
      skippedCorruptCount: list.length - valid.length,
      resellerIndexedCount: valid.filter((x) => Boolean(x.resellerOwnerId)).length,
      evaluatedAt: nowIso,
    };
    logRegistryEvent('info', 'registry_v2_migration', report);
    return report;
  }

  const v1List = await readLegacyV1Array(creds);
  const validEntries = [];
  let skippedCorruptCount = 0;
  const seenCodes = new Set();

  for (const item of v1List) {
    if (!item || typeof item !== 'object') {
      skippedCorruptCount += 1;
      continue;
    }
    const cleanCode = normalizeCleanCode(item.code || item.licenseCode || '');
    if (!cleanCode) {
      skippedCorruptCount += 1;
      continue;
    }
    if (seenCodes.has(cleanCode)) continue;
    seenCodes.add(cleanCode);
    validEntries.push({ ...item, code: cleanCode });
  }

  const existingInV2Set = new Set();
  for (let i = 0; i < validEntries.length; i += HMGET_BATCH_SIZE) {
    const chunkCodes = validEntries.slice(i, i + HMGET_BATCH_SIZE).map((e) => e.code);
    const vals = await execUpstashCommand(
      creds,
      ['HMGET', REGISTRY_V2_HASH_KEY, ...chunkCodes],
      'REDIS_REGISTRY_READ_FAILED'
    );
    if (Array.isArray(vals)) {
      for (let j = 0; j < chunkCodes.length; j += 1) {
        if (vals[j] !== null && vals[j] !== undefined && vals[j] !== '') {
          existingInV2Set.add(chunkCodes[j]);
        }
      }
    }
  }

  const toMigrate = validEntries.filter((entry) => !existingInV2Set.has(entry.code));
  let migratedCount = 0;
  let resellerIndexedCount = 0;

  if (!dryRun && toMigrate.length > 0) {
    const slice = toMigrate.slice(0, safeLimit);
    for (const entry of slice) {
      await upsertPartitionedRegistryEntry({
        creds,
        evalScriptFn,
        patch: {
          code: entry.code,
          updatedAt: entry.updatedAt || entry.createdAt || nowIso,
          replaceEntry: entry,
        },
        localStore,
      });
      migratedCount += 1;
      if (entry.resellerOwnerId) {
        resellerIndexedCount += 1;
      }
    }
    await execUpstashCommand(
      creds,
      [
        'SET',
        REGISTRY_V2_META_KEY,
        JSON.stringify({
          schemaVersion: 2,
          lastMigrationAt: nowIso,
          lastMigratedBatchCount: migratedCount,
          legacySourceCount: validEntries.length,
        }),
      ],
      'REDIS_REGISTRY_WRITE_FAILED'
    );
  } else {
    resellerIndexedCount = toMigrate.filter((e) => Boolean(e.resellerOwnerId)).length;
  }

  const report = {
    ok: true,
    configured: true,
    dryRun: Boolean(dryRun),
    mutated: !dryRun && migratedCount > 0,
    legacyCount: validEntries.length,
    alreadyInV2Count: existingInV2Set.size,
    toMigrateCount: toMigrate.length,
    migratedCount,
    skippedCorruptCount,
    resellerIndexedCount,
    evaluatedAt: nowIso,
  };
  logRegistryEvent('info', 'registry_v2_migration', report);
  return report;
}
