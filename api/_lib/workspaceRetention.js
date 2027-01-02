/**
 * Task 14.5E — Workspace Retention Index, Ownership Tracking, Orphan Chunk Detection,
 * Backfill Simulation & Structurally Read-Only Dry-Run Engine.
 *
 * ATURAN MUTLAK KEAMANAN TASK 14.5E:
 * - Modul ini TIDAK BOLEH memanggil perintah Redis destruktif apa pun.
 * - Tidak boleh mengubah entitlement aktif, masa berlaku, ataupun menghapus workspace/chunk.
 * - Digunakan bersama oleh /api/activate-license, /api/admin-portal, dan /api/cloud-sync
 *   tanpa impor sirkular.
 */

import { createHash } from 'node:crypto';

export const RETENTION_WINDOW_DAYS = 90;
export const RETENTION_WINDOW_MS = RETENTION_WINDOW_DAYS * 24 * 60 * 60 * 1000; // 7,776,000,000 ms
export const RETENTION_CLEANUP_DUE_REDIS_KEY = 'asesmerdeka:retention:cleanup_due:v1';
export const OWNED_KEYS_REDIS_PREFIX = 'asesmerdeka:sync:owned_keys:v1:';
export const SHARED_CURRICULUM_REDIS_PREFIX = 'asesmerdeka:shared:';
export const DEFAULT_DRY_RUN_BATCH_LIMIT = 25;
export const MAX_DRY_RUN_BATCH_LIMIT = 25;
export const DEFAULT_UPSTASH_FETCH_TIMEOUT_MS = 6000;
export const MAX_RETAINED_HISTORICAL_CHUNKS_PER_MANIFEST = 64;

export async function executeUpstashPipeline(creds, commands, batchSize = 50) {
  if (!creds || !creds.configured) return [];
  if (!Array.isArray(commands) || commands.length === 0) return [];
  const endpoint = `${String(creds.url || '').replace(/\/$/, '')}/pipeline`;
  const safeBatch = Math.min(Math.max(1, Math.floor(Number(batchSize) || 50)), 100);
  const allResults = [];
  for (let i = 0; i < commands.length; i += safeBatch) {
    const slice = commands.slice(i, i + safeBatch);
    const res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(slice),
    });
    if (!res || !res.ok) {
      const err = new Error(`HTTP_${res?.status || 503}_PIPELINE_FAILED`);
      err.code = 'REDIS_PIPELINE_FAILED';
      err.statusCode = 503;
      throw err;
    }
    const data = await res.json().catch(() => null);
    if (!Array.isArray(data)) {
      const err = new Error('REDIS_PIPELINE_INVALID_RESPONSE');
      err.code = 'REDIS_PIPELINE_FAILED';
      err.statusCode = 503;
      throw err;
    }
    for (const item of data) {
      if (item && item.error) {
        const err = new Error('REDIS_PIPELINE_COMMAND_ERROR');
        err.code = 'REDIS_PIPELINE_FAILED';
        err.statusCode = 503;
        throw err;
      }
      allResults.push(item ? item.result : null);
    }
  }
  return allResults;
}

export async function executeUpstashMget(creds, keys, batchSize = 50) {
  if (!Array.isArray(keys) || keys.length === 0) return [];
  if (!creds || !creds.configured) return keys.map(() => null);
  const endpoint = String(creds.url || '').replace(/\/$/, '');
  const safeBatch = Math.min(Math.max(1, Math.floor(Number(batchSize) || 50)), 100);
  const out = [];
  for (let i = 0; i < keys.length; i += safeBatch) {
    const slice = keys.slice(i, i + safeBatch);
    const res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['MGET', ...slice]),
    });
    if (!res || !res.ok) {
      const err = new Error(`HTTP_${res?.status || 503}_MGET_FAILED`);
      err.code = 'REDIS_MGET_FAILED';
      err.statusCode = 503;
      throw err;
    }
    const data = await res.json().catch(() => null);
    if (!data || data.error || !Array.isArray(data.result)) {
      const err = new Error('REDIS_MGET_FAILED');
      err.code = 'REDIS_MGET_FAILED';
      err.statusCode = 503;
      throw err;
    }
    for (const val of data.result) {
      if (val === null || val === undefined) out.push(null);
      else out.push(typeof val === 'string' ? val : JSON.stringify(val));
    }
  }
  return out;
}

export async function executeUpstashScan(
  creds,
  { match = '*', count = 100, maxIterations = 20, maxKeys = 500 } = {}
) {
  if (!creds || !creds.configured) return [];
  const endpoint = String(creds.url || '').replace(/\/$/, '');
  const safeCount = Math.min(Math.max(10, Math.floor(Number(count) || 100)), 500);
  const safeIter = Math.min(Math.max(1, Math.floor(Number(maxIterations) || 20)), 50);
  const safeMaxKeys = Math.min(Math.max(1, Math.floor(Number(maxKeys) || 500)), 2000);
  const collected = new Set();
  let cursor = '0';

  for (let iter = 0; iter < safeIter; iter += 1) {
    const res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['SCAN', cursor, 'MATCH', String(match), 'COUNT', String(safeCount)]),
    });
    if (!res || !res.ok) {
      break;
    }
    const data = await res.json().catch(() => null);
    if (!data || data.error || !Array.isArray(data.result) || data.result.length < 2) {
      break;
    }
    cursor = String(data.result[0] ?? '0');
    const keysBatch = Array.isArray(data.result[1]) ? data.result[1] : [];
    for (const k of keysBatch) {
      if (k) {
        collected.add(String(k));
        if (collected.size >= safeMaxKeys) return Array.from(collected);
      }
    }
    if (cursor === '0') break;
  }
  return Array.from(collected);
}

export async function fetchWithTimeout(url, options = {}, timeoutMs) {
  const envTimeout = Number(process.env.UPSTASH_FETCH_TIMEOUT_MS);
  const resolved =
    Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
      ? Number(timeoutMs)
      : Number.isFinite(envTimeout) && envTimeout > 0
      ? envTimeout
      : DEFAULT_UPSTASH_FETCH_TIMEOUT_MS;
  const effectiveTimeoutMs = Math.max(50, Math.floor(resolved));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), effectiveTimeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: options?.signal || controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

// Store in-memory terisolasi untuk dev lokal & pengujian otomatis tanpa Redis eksternal
export const localRetentionCleanupDueZset = new Map(); // Map<cleanLicenseCode, number>
export const localWorkspaceOwnedKeysStore = new Map(); // Map<ownedKeysRedisKey, string>

// Hook runtime yang didaftarkan oleh modul API terkait untuk menghindari circular import
const registeredRuntimeDefaults = {
  localSeatStore: null,
  getLocalRegistryList: null,
  localSyncStore: null,
  localChunkStore: null,
  resolveRuntimeEnvironment: null,
  validateEnvironmentBoundary: null,
  isSchoolCode: null,
  extractPlanPrefix: null,
};

export function registerRetentionRuntimeDefaults(partial = {}) {
  for (const [k, v] of Object.entries(partial)) {
    if (v !== undefined && Object.prototype.hasOwnProperty.call(registeredRuntimeDefaults, k)) {
      registeredRuntimeDefaults[k] = v;
    }
  }
}

export function clearLocalRetentionStores() {
  localRetentionCleanupDueZset.clear();
  localWorkspaceOwnedKeysStore.clear();
}

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

export function normalizeCleanCode(raw) {
  return String(raw || '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[^A-Za-z0-9-]/g, '')
    .toUpperCase();
}

export function sanitizeRetentionSegment(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '_')
    .slice(0, 64);
}

export function extractPlanPrefixFallback(cleanCode) {
  if (typeof registeredRuntimeDefaults.extractPlanPrefix === 'function') {
    return registeredRuntimeDefaults.extractPlanPrefix(cleanCode);
  }
  const normalized = normalizeCleanCode(cleanCode);
  if (normalized.startsWith('ASM-STG1-') || normalized.startsWith('ASM-STG2-')) {
    return normalized.split('-')[2] || '';
  }
  if (normalized.startsWith('ASM-')) {
    return normalized.split('-')[1] || '';
  }
  return '';
}

export function isSchoolLicenseFallback(cleanCode, maxSeats = 0, seatRecord = null) {
  if (typeof registeredRuntimeDefaults.isSchoolCode === 'function') {
    return registeredRuntimeDefaults.isSchoolCode(cleanCode, maxSeats, seatRecord);
  }
  const code = normalizeCleanCode(cleanCode);
  if (Number(maxSeats) >= 25 || Number(seatRecord?.maxSeats) >= 25) return true;
  if (seatRecord?.planType === 'sekolah' || seatRecord?.planType === 'sekolah_pro') return true;
  const prefix = extractPlanPrefixFallback(code);
  return prefix === 'SK26' || prefix === 'SP26' || code.includes('SEKOLAH') || code.includes('SCH');
}

export function deriveCustomerIdFromLicenseCode(cleanCode) {
  const normalized = normalizeCleanCode(cleanCode);
  if (!normalized) return '';
  const digest = createHash('sha256')
    .update(`asesmerdeka:customer:v1:${normalized}`)
    .digest('hex')
    .slice(0, 16)
    .toUpperCase();
  return `CUST-${digest}`;
}

export function maskLicenseCodeForOutput(cleanCode) {
  const normalized = normalizeCleanCode(cleanCode);
  if (!normalized) return 'ASM-****';
  const parts = normalized.split('-').filter(Boolean);
  if (parts.length >= 3) {
    const rawTail = parts[parts.length - 1];
    const safeTail = rawTail.length > 4 ? `****${rawTail.slice(-4)}` : rawTail;
    return `${parts.slice(0, parts.length - 2).join('-')}-****-${safeTail}`;
  }
  if (normalized.length <= 8) return `${normalized.slice(0, 2)}****`;
  return `${normalized.slice(0, 4)}****${normalized.slice(-4)}`;
}

export function sanitizeDiagnosticText(raw) {
  const str = String(raw || '');
  if (!str) return '';
  return str
    .replace(/https?:\/\/[^\s"'`]+/gi, '[REDACTED_URL]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/asesmerdeka:[A-Za-z0-9_:.*-]+/gi, '[REDACTED_REDIS_KEY]')
    .replace(/\bASM-[A-Z0-9*-]{4,}/gi, (match) =>
      match.includes('****')
        ? match.replace(/-([A-Z0-9]{9,})$/i, (_, tail) => `-****${tail.slice(-4)}`)
        : maskLicenseCodeForOutput(match)
    );
}

export function normalizeWorkspaceGeneration(rawGeneration) {
  const num = Number(rawGeneration);
  if (Number.isInteger(num) && num >= 1) {
    return num;
  }
  return 1;
}

export function computeRetentionDeadlineMs(expiresAt) {
  if (!expiresAt || typeof expiresAt !== 'string') return null;
  const trimmed = expiresAt.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return parsed + RETENTION_WINDOW_MS;
}

export function computeRetentionDeadlineIso(expiresAt) {
  const ms = computeRetentionDeadlineMs(expiresAt);
  return ms !== null ? new Date(ms).toISOString() : null;
}

export function computeRenewalGenerationTransition(existingSeat) {
  const currentGen = normalizeWorkspaceGeneration(existingSeat?.workspaceGeneration);
  const cleanupState = existingSeat?.workspaceCleanupState || 'active_or_retained';
  if (cleanupState === 'cleaned') {
    const baseCleanGen = Math.max(
      currentGen,
      Number.isInteger(Number(existingSeat?.lastCleanedGeneration))
        ? Number(existingSeat.lastCleanedGeneration)
        : currentGen
    );
    return {
      workspaceGeneration: baseCleanGen + 1,
      workspaceCleanupState: 'active_or_retained',
      reactivatedAfterCleanup: true,
    };
  }
  return {
    workspaceGeneration: currentGen,
    workspaceCleanupState: 'active_or_retained',
    reactivatedAfterCleanup: Number(existingSeat?.lastCleanedGeneration || 0) > 0,
  };
}

export function isSharedCurriculumRedisKey(key) {
  return String(key || '').trim().toLowerCase().startsWith(SHARED_CURRICULUM_REDIS_PREFIX);
}

export function isResellerMasterRecord(cleanCode, seatRecord = null, regItem = null) {
  const prefix = extractPlanPrefixFallback(cleanCode);
  return Boolean(
    prefix === 'RS26' ||
      seatRecord?.entitlementType === 'reseller_entitlement' ||
      regItem?.entitlementType === 'reseller_entitlement' ||
      seatRecord?.resellerRights === true ||
      regItem?.resellerRights === true ||
      seatRecord?.planType === 'reseller' ||
      regItem?.planType === 'reseller'
  );
}

export function buildWorkspaceOwnedKeysRedisKey(cleanCode, generation = 1) {
  const safeCode = sanitizeRetentionSegment(normalizeCleanCode(cleanCode));
  const safeGen = normalizeWorkspaceGeneration(generation);
  return `${OWNED_KEYS_REDIS_PREFIX}${safeCode}:gen_${safeGen}`;
}

export function isValidOwnedWorkspaceKey(key, cleanCode, generation = 1) {
  if (typeof key !== 'string') return false;
  const trimmed = key.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();

  // Tolak tegas seluruh namespace non-workspace agar tidak pernah masuk ownership set
  const forbiddenPrefixes = [
    'asesmerdeka:shared:',
    'asesmerdeka:admin:',
    'asesmerdeka:seats:',
    'asesmerdeka:reseller:',
    'asesmerdeka:mayar:',
    'asesmerdeka:retention:',
    'asesmerdeka:lock:',
    'asesmerdeka:fence:',
    'asesmerdeka:ratelimit:',
    'asesmerdeka:feedback_reports:',
    'asesmerdeka:staging:diagnostics:',
    'asesmerdeka:lynkid:',
    'asesmerdeka:marketplace:',
    'asesmerdeka:activation:',
  ];
  if (forbiddenPrefixes.some((p) => lower.startsWith(p))) {
    return false;
  }

  const safeCode = sanitizeRetentionSegment(normalizeCleanCode(cleanCode));
  if (!safeCode) return false;
  const safeGen = normalizeWorkspaceGeneration(generation);
  const codeRootPrefix = `asesmerdeka:sync:v1:${safeCode}:`;
  if (!trimmed.startsWith(codeRootPrefix)) {
    return false;
  }

  const remainder = trimmed.slice(codeRootPrefix.length);
  if (safeGen === 1) {
    return !remainder.startsWith('gen_');
  }
  return remainder.startsWith(`gen_${safeGen}:`);
}

export function resolveRetentionRedisCredentials() {
  const upstashUrl = String(process.env.UPSTASH_REDIS_REST_URL || '').trim();
  const upstashToken = String(process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (upstashUrl && upstashToken) {
    return {
      url: upstashUrl,
      token: upstashToken,
      configured: true,
      source: 'UPSTASH_REDIS_REST_*',
    };
  }

  const hasPartialUpstash = Boolean(upstashUrl || upstashToken);
  const kvUrl = String(process.env.KV_REST_API_URL || '').trim();
  const kvToken = String(process.env.KV_REST_API_TOKEN || '').trim();
  if (!hasPartialUpstash && kvUrl && kvToken) {
    return {
      url: kvUrl,
      token: kvToken,
      configured: true,
      source: 'KV_REST_API_*',
    };
  }

  return { url: '', token: '', configured: false, source: null };
}

export function isLiveProductionRuntime() {
  if (typeof registeredRuntimeDefaults.resolveRuntimeEnvironment === 'function') {
    const env = registeredRuntimeDefaults.resolveRuntimeEnvironment();
    const vercelEnv = String(process.env.VERCEL_ENV || '').trim().toLowerCase();
    return env === 'production' || vercelEnv === 'production';
  }
  const vercelEnv = String(process.env.VERCEL_ENV || '').trim().toLowerCase();
  const nodeEnv = String(process.env.NODE_ENV || '').trim().toLowerCase();
  return vercelEnv === 'production' || (vercelEnv === '' && nodeEnv === 'production');
}

// Script Lua untuk mendaftarkan potongan (chunk) kandidat sebelum ditulis ke Redis
export const LUA_REGISTER_PENDING_CHUNKS_SCRIPT = `
-- ASESMERDEKA_REGISTER_PENDING_CHUNKS_V1
local payloadRaw = ARGV[1]
if not payloadRaw or payloadRaw == '' then
  return {'INVALID_PAYLOAD'}
end
local okP, p = pcall(cjson.decode, payloadRaw)
if not okP or type(p) ~= 'table' or not p.baseKey then
  return {'INVALID_PAYLOAD'}
end

local doc = {
  schemaVersion = 1,
  cleanLicenseCode = p.cleanLicenseCode or '',
  customerId = p.customerId or '',
  workspaceGeneration = tonumber(p.workspaceGeneration) or 1,
  baseKeys = {},
  chunkCatalog = {},
  updatedAt = p.updatedAt or ''
}

local curRaw = redis.call('GET', KEYS[1])
if curRaw and curRaw ~= '' then
  local okC, cur = pcall(cjson.decode, curRaw)
  if okC and type(cur) == 'table' then
    doc = cur
    if type(doc.baseKeys) ~= 'table' then doc.baseKeys = {} end
    if type(doc.chunkCatalog) ~= 'table' then doc.chunkCatalog = {} end
  end
end

doc.cleanLicenseCode = p.cleanLicenseCode or doc.cleanLicenseCode or ''
if p.customerId and p.customerId ~= '' then doc.customerId = p.customerId end
doc.workspaceGeneration = tonumber(p.workspaceGeneration) or tonumber(doc.workspaceGeneration) or 1
doc.updatedAt = p.updatedAt or doc.updatedAt or ''

if not doc.baseKeys[p.baseKey] or type(doc.baseKeys[p.baseKey]) ~= 'table' then
  doc.baseKeys[p.baseKey] = {
    storageFormat = 'chunked_v1',
    lastRevision = 0,
    updatedAt = p.updatedAt or '',
    activeChunkKeys = {}
  }
end

if type(p.candidateChunks) == 'table' then
  for _, c in ipairs(p.candidateChunks) do
    if type(c) == 'table' and c.key and c.key ~= '' then
      local existing = doc.chunkCatalog[c.key]
      if not existing or type(existing) ~= 'table' then
        doc.chunkCatalog[c.key] = {
          baseKey = p.baseKey,
          hash = c.hash or '',
          uncompressedBytes = tonumber(c.uncompressedBytes) or 0,
          envelopeBytes = tonumber(c.envelopeBytes) or 0,
          state = 'pending_write',
          pendingRequestId = p.pendingRequestId or '',
          updatedAt = p.updatedAt or ''
        }
      elseif existing.state ~= 'active' then
        existing.baseKey = p.baseKey
        existing.hash = c.hash or existing.hash or ''
        if tonumber(c.uncompressedBytes) then existing.uncompressedBytes = tonumber(c.uncompressedBytes) end
        if tonumber(c.envelopeBytes) then existing.envelopeBytes = tonumber(c.envelopeBytes) end
        existing.state = 'pending_write'
        existing.pendingRequestId = p.pendingRequestId or ''
        existing.updatedAt = p.updatedAt or ''
        doc.chunkCatalog[c.key] = existing
      end
    end
  end
end

redis.call('SET', KEYS[1], cjson.encode(doc))
return {'OK'}
`.trim();

// Script Lua sinkronisasi indeks Sorted Set retensi (hanya ZADD / ZREM member kode spesifik)
export const LUA_SYNC_RETENTION_ZSET_SCRIPT = `
-- ASESMERDEKA_SYNC_RETENTION_ZSET_V1
local op = ARGV[1] or ''
local member = ARGV[2] or ''
local score = tonumber(ARGV[3])
if op == 'ZADD' and member ~= '' and score ~= nil then
  redis.call('ZADD', KEYS[1], score, member)
  return {'ZADDED', member}
elseif op == 'ZREM' and member ~= '' then
  redis.call('ZREM', KEYS[1], member)
  return {'ZREMOVED', member}
end
return {'NOOP', ''}
`.trim();

export function normalizeOwnedKeysDocument(rawOrObj, defaults = {}) {
  let parsed = null;
  if (typeof rawOrObj === 'string' && rawOrObj.trim()) {
    try {
      parsed = JSON.parse(rawOrObj);
    } catch {
      parsed = null;
    }
  } else if (isPlainObject(rawOrObj)) {
    parsed = rawOrObj;
  }

  const baseKeys = isPlainObject(parsed?.baseKeys) ? { ...parsed.baseKeys } : {};
  for (const [bKey, meta] of Object.entries(baseKeys)) {
    if (isPlainObject(meta)) {
      baseKeys[bKey] = {
        ...meta,
        activeChunkKeys: Array.isArray(meta.activeChunkKeys) ? [...meta.activeChunkKeys] : [],
      };
    }
  }

  return {
    schemaVersion: Number(parsed?.schemaVersion) || 1,
    cleanLicenseCode: String(parsed?.cleanLicenseCode || defaults.cleanLicenseCode || ''),
    customerId: String(parsed?.customerId || defaults.customerId || ''),
    workspaceGeneration: normalizeWorkspaceGeneration(
      parsed?.workspaceGeneration ?? defaults.workspaceGeneration
    ),
    baseKeys,
    chunkCatalog: isPlainObject(parsed?.chunkCatalog) ? { ...parsed.chunkCatalog } : {},
    updatedAt: String(parsed?.updatedAt || defaults.updatedAt || ''),
  };
}

export function validateOwnershipPayloadBoundaries(cleanCode, generation, baseKey, chunks = []) {
  const normalizedCode = normalizeCleanCode(cleanCode);
  const safeGen = normalizeWorkspaceGeneration(generation);
  if (!isValidOwnedWorkspaceKey(baseKey, normalizedCode, safeGen)) {
    throw new Error(`Invalid workspace ownership baseKey for ${normalizedCode} gen ${safeGen}`);
  }
  for (const ch of chunks) {
    const k = typeof ch === 'string' ? ch : ch?.key;
    if (!isValidOwnedWorkspaceKey(k, normalizedCode, safeGen)) {
      throw new Error(`Invalid workspace ownership chunkKey for ${normalizedCode} gen ${safeGen}`);
    }
  }
}

export function applyPendingChunksInJs(existingRawOrObj, payload) {
  const {
    cleanLicenseCode,
    customerId,
    workspaceGeneration,
    baseKey,
    pendingRequestId = '',
    updatedAt = '',
    candidateChunks = [],
  } = payload;

  validateOwnershipPayloadBoundaries(cleanLicenseCode, workspaceGeneration, baseKey, candidateChunks);

  const doc = normalizeOwnedKeysDocument(existingRawOrObj, {
    cleanLicenseCode,
    customerId,
    workspaceGeneration,
    updatedAt,
  });
  doc.cleanLicenseCode = cleanLicenseCode || doc.cleanLicenseCode;
  if (customerId) doc.customerId = customerId;
  doc.workspaceGeneration = normalizeWorkspaceGeneration(workspaceGeneration);
  doc.updatedAt = updatedAt || doc.updatedAt;

  if (!isPlainObject(doc.baseKeys[baseKey])) {
    doc.baseKeys[baseKey] = {
      storageFormat: 'chunked_v1',
      lastRevision: 0,
      updatedAt,
      activeChunkKeys: [],
    };
  }

  for (const c of candidateChunks) {
    if (!c || !c.key) continue;
    const prev = doc.chunkCatalog[c.key];
    if (!isPlainObject(prev)) {
      doc.chunkCatalog[c.key] = {
        baseKey,
        hash: c.hash || '',
        uncompressedBytes: Number(c.uncompressedBytes) || 0,
        envelopeBytes: Number(c.envelopeBytes) || 0,
        state: 'pending_write',
        pendingRequestId,
        updatedAt,
      };
    } else if (prev.state !== 'active') {
      doc.chunkCatalog[c.key] = {
        ...prev,
        baseKey,
        hash: c.hash || prev.hash || '',
        uncompressedBytes: Number(c.uncompressedBytes) || prev.uncompressedBytes || 0,
        envelopeBytes: Number(c.envelopeBytes) || prev.envelopeBytes || 0,
        state: 'pending_write',
        pendingRequestId,
        updatedAt,
      };
    }
  }

  return doc;
}

export function applyOwnershipCommitInJs(existingRawOrObj, commitMeta, oldManifestRecord = null) {
  const {
    cleanLicenseCode,
    customerId,
    workspaceGeneration,
    baseKey,
    storageFormat = 'inline',
    revision = 1,
    updatedAt = '',
    activeChunks = [],
  } = commitMeta;

  validateOwnershipPayloadBoundaries(cleanLicenseCode, workspaceGeneration, baseKey, activeChunks);

  const doc = normalizeOwnedKeysDocument(existingRawOrObj, {
    cleanLicenseCode,
    customerId,
    workspaceGeneration,
    updatedAt,
  });
  doc.cleanLicenseCode = cleanLicenseCode || doc.cleanLicenseCode;
  if (customerId) doc.customerId = customerId;
  doc.workspaceGeneration = normalizeWorkspaceGeneration(workspaceGeneration);
  doc.updatedAt = updatedAt || doc.updatedAt;

  const newActiveKeySet = new Set();
  const newActiveKeysList = [];
  for (const ch of activeChunks) {
    if (ch && ch.key) {
      newActiveKeySet.add(ch.key);
      newActiveKeysList.push(ch.key);
    }
  }

  const prevChunkKeys = new Set();
  const prevBaseEntry = doc.baseKeys[baseKey];
  if (prevBaseEntry && Array.isArray(prevBaseEntry.activeChunkKeys)) {
    for (const k of prevBaseEntry.activeChunkKeys) {
      if (typeof k === 'string' && k) prevChunkKeys.add(k);
    }
  }
  if (oldManifestRecord && Array.isArray(oldManifestRecord.chunkRefs)) {
    for (const ref of oldManifestRecord.chunkRefs) {
      if (ref && typeof ref.hash === 'string' && ref.hash) {
        const legacyRefKey = `${baseKey}:chk:${ref.hash.slice(0, 16)}`;
        if (isValidOwnedWorkspaceKey(legacyRefKey, cleanLicenseCode, workspaceGeneration)) {
          prevChunkKeys.add(legacyRefKey);
        }
      }
    }
  }

  for (const oldKey of prevChunkKeys) {
    if (!newActiveKeySet.has(oldKey)) {
      const prevEntry = isPlainObject(doc.chunkCatalog[oldKey]) ? doc.chunkCatalog[oldKey] : {};
      doc.chunkCatalog[oldKey] = {
        ...prevEntry,
        baseKey,
        state: 'previous_revision',
        supersededByRevision: Number(revision) || 1,
        updatedAt: updatedAt || prevEntry.updatedAt || '',
      };
    }
  }

  for (const ch of activeChunks) {
    if (!ch || !ch.key) continue;
    const prevEntry = isPlainObject(doc.chunkCatalog[ch.key]) ? doc.chunkCatalog[ch.key] : {};
    doc.chunkCatalog[ch.key] = {
      ...prevEntry,
      baseKey,
      hash: ch.hash || prevEntry.hash || '',
      uncompressedBytes: Number(ch.uncompressedBytes) || prevEntry.uncompressedBytes || 0,
      envelopeBytes: Number(ch.envelopeBytes) || prevEntry.envelopeBytes || 0,
      state: 'active',
      firstSeenRevision: Number(prevEntry.firstSeenRevision) || Number(revision) || 1,
      lastReferencedRevision: Number(revision) || 1,
      pendingRequestId: '',
      updatedAt,
    };
  }

  doc.baseKeys[baseKey] = {
    storageFormat,
    lastRevision: Number(revision) || 1,
    updatedAt,
    activeChunkKeys: newActiveKeysList,
  };

  const pruned = pruneOwnedChunkCatalogInJs(doc, {
    maxHistorical: MAX_RETAINED_HISTORICAL_CHUNKS_PER_MANIFEST,
    cleanLicenseCode,
    workspaceGeneration,
  });
  return pruned.doc;
}

export function pruneOwnedChunkCatalogInJs(doc, options = {}) {
  const safeDoc = isPlainObject(doc) ? { ...doc } : { baseKeys: {}, chunkCatalog: {} };
  const catalog = isPlainObject(safeDoc.chunkCatalog) ? { ...safeDoc.chunkCatalog } : {};
  const maxHistorical = Math.max(
    1,
    Math.floor(Number(options.maxHistorical ?? MAX_RETAINED_HISTORICAL_CHUNKS_PER_MANIFEST))
  );
  const cleanCode = normalizeCleanCode(options.cleanLicenseCode || safeDoc.cleanLicenseCode || '');
  const safeGen = normalizeWorkspaceGeneration(
    options.workspaceGeneration ?? safeDoc.workspaceGeneration
  );

  const activeSet = new Set();
  if (isPlainObject(safeDoc.baseKeys)) {
    for (const meta of Object.values(safeDoc.baseKeys)) {
      if (isPlainObject(meta) && Array.isArray(meta.activeChunkKeys)) {
        for (const k of meta.activeChunkKeys) {
          if (typeof k === 'string' && k) activeSet.add(k);
        }
      }
    }
  }

  const historicalEntries = [];
  for (const [key, entry] of Object.entries(catalog)) {
    if (activeSet.has(key) || (isPlainObject(entry) && entry.state === 'active')) {
      continue;
    }
    historicalEntries.push({
      key,
      supersededByRevision: Number(entry?.supersededByRevision) || 0,
      updatedAt: String(entry?.updatedAt || ''),
    });
  }

  if (historicalEntries.length <= maxHistorical) {
    safeDoc.chunkCatalog = catalog;
    return { doc: safeDoc, prunedCount: 0, prunedKeys: [] };
  }

  historicalEntries.sort(
    (a, b) =>
      a.supersededByRevision - b.supersededByRevision ||
      a.updatedAt.localeCompare(b.updatedAt) ||
      a.key.localeCompare(b.key)
  );
  const excessCount = historicalEntries.length - maxHistorical;
  const prunedKeys = [];
  for (let i = 0; i < excessCount; i += 1) {
    const candidateKey = historicalEntries[i].key;
    if (!cleanCode || isValidOwnedWorkspaceKey(candidateKey, cleanCode, safeGen)) {
      delete catalog[candidateKey];
      prunedKeys.push(candidateKey);
    }
  }
  safeDoc.chunkCatalog = catalog;
  return { doc: safeDoc, prunedCount: prunedKeys.length, prunedKeys };
}

export async function registerPendingChunksBeforeWrite({
  creds,
  ownedKeysKey,
  payload,
  localOwnedStore = localWorkspaceOwnedKeysStore,
}) {
  validateOwnershipPayloadBoundaries(
    payload.cleanLicenseCode,
    payload.workspaceGeneration,
    payload.baseKey,
    payload.candidateChunks || []
  );

  if (!creds || !creds.configured) {
    const nextDoc = applyPendingChunksInJs(localOwnedStore.get(ownedKeysKey) || null, payload);
    localOwnedStore.set(ownedKeysKey, JSON.stringify(nextDoc));
    return { configured: false, ok: true };
  }

  let res;
  try {
    const endpoint = creds.url.replace(/\/$/, '');
    res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([
        'EVAL',
        LUA_REGISTER_PENDING_CHUNKS_SCRIPT,
        '1',
        ownedKeysKey,
        JSON.stringify(payload),
      ]),
    });
  } catch {
    const err = new Error('Gagal mencatat kepemilikan potongan workspace sebelum penulisan Cloud.');
    err.statusCode = 503;
    err.isRedisUnavailable = true;
    throw err;
  }

  if (!res || !res.ok) {
    const err = new Error('Gagal mencatat kepemilikan potongan workspace sebelum penulisan Cloud.');
    err.statusCode = 503;
    err.isRedisUnavailable = true;
    throw err;
  }

  const data = await res.json().catch(() => null);
  if (!data || data.error || !Array.isArray(data.result) || data.result[0] !== 'OK') {
    const err = new Error('Respons pencatatan kepemilikan potongan workspace tidak valid.');
    err.statusCode = 503;
    err.isRedisUnavailable = true;
    throw err;
  }

  return { configured: true, ok: true };
}

export function computeCleanupIndexDirective(cleanCode, seatRecord = null, regItem = null) {
  const normalizedCode = normalizeCleanCode(cleanCode);
  if (!normalizedCode || isSharedCurriculumRedisKey(normalizedCode)) {
    return { action: 'NOOP', member: '', scoreMs: null, retentionDeadline: null };
  }

  if (
    isResellerMasterRecord(normalizedCode, seatRecord, regItem) ||
    seatRecord?.revoked === true ||
    seatRecord?.lifecycleState === 'revoked' ||
    seatRecord?.workspaceCleanupState === 'cleaned'
  ) {
    return { action: 'ZREM', member: normalizedCode, scoreMs: null, retentionDeadline: null };
  }

  const expiresAt = seatRecord?.expiresAt ?? regItem?.expiresAt ?? null;
  const deadlineMs = computeRetentionDeadlineMs(expiresAt);
  if (deadlineMs !== null) {
    return {
      action: 'ZADD',
      member: normalizedCode,
      scoreMs: deadlineMs,
      retentionDeadline: new Date(deadlineMs).toISOString(),
    };
  }

  return { action: 'NOOP', member: normalizedCode, scoreMs: null, retentionDeadline: null };
}

export function applyCleanupIndexDirectiveLocal(
  directive,
  localZset = localRetentionCleanupDueZset
) {
  if (!directive || !directive.member) return;
  if (directive.action === 'ZADD' && Number.isFinite(directive.scoreMs)) {
    localZset.set(directive.member, directive.scoreMs);
  } else if (directive.action === 'ZREM') {
    localZset.delete(directive.member);
  }
}

export async function syncCleanupIndexInRedis(creds, directive) {
  if (!directive || directive.action === 'NOOP' || !directive.member) {
    return { synced: false, action: 'NOOP' };
  }

  if (!creds || !creds.configured) {
    applyCleanupIndexDirectiveLocal(directive);
    return { synced: true, configured: false, action: directive.action };
  }

  const endpoint = creds.url.replace(/\/$/, '');
  const res = await fetchWithTimeout(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${creds.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify([
      'EVAL',
      LUA_SYNC_RETENTION_ZSET_SCRIPT,
      '1',
      RETENTION_CLEANUP_DUE_REDIS_KEY,
      directive.action,
      directive.member,
      directive.scoreMs !== null && directive.scoreMs !== undefined ? String(directive.scoreMs) : '',
    ]),
  });

  if (!res || !res.ok) {
    throw new Error('Gagal memperbarui indeks retensi workspace.');
  }
  const data = await res.json().catch(() => null);
  if (!data || data.error) {
    throw new Error('Respons indeks retensi workspace tidak valid.');
  }

  return { synced: true, configured: true, action: directive.action, result: data.result };
}

/**
 * Klien baca-saja mutlak untuk Dry-Run, Backfill Simulation, dan Orphan Detection.
 * Tidak menyediakan operasi tulis ataupun penghapusan kunci Redis sama sekali.
 */
export function createReadOnlyRetentionClient(options = {}) {
  const creds = options.creds || resolveRetentionRedisCredentials();
  const seatStore = options.localSeatStore || registeredRuntimeDefaults.localSeatStore || new Map();
  const getReg =
    typeof options.getLocalRegistryList === 'function'
      ? options.getLocalRegistryList
      : registeredRuntimeDefaults.getLocalRegistryList;
  const syncStore = options.localSyncStore || registeredRuntimeDefaults.localSyncStore || new Map();
  const chunkStore = options.localChunkStore || registeredRuntimeDefaults.localChunkStore || new Map();
  const ownedStore = options.localOwnedStore || localWorkspaceOwnedKeysStore;
  const zsetStore = options.localCleanupZset || localRetentionCleanupDueZset;
  const lockStore = options.localLockStore || new Map();
  const registryRedisKey = 'asesmerdeka:admin:license_registry:v1';

  function lookupLocalRaw(key) {
    if (seatStore.has(key)) {
      const val = seatStore.get(key);
      return typeof val === 'string' ? val : JSON.stringify(val);
    }
    if (ownedStore.has(key)) {
      const val = ownedStore.get(key);
      return typeof val === 'string' ? val : JSON.stringify(val);
    }
    if (syncStore.has(key)) {
      const val = syncStore.get(key);
      return typeof val === 'string' ? val : JSON.stringify(val);
    }
    if (chunkStore.has(key)) {
      const val = chunkStore.get(key);
      return typeof val === 'string' ? val : JSON.stringify(val);
    }
    if (lockStore.has(key)) {
      const val = lockStore.get(key);
      return typeof val === 'string' ? val : JSON.stringify(val);
    }
    return null;
  }

  async function getRawString(key) {
    if (!creds || !creds.configured) {
      return lookupLocalRaw(key);
    }
    const endpoint = `${creds.url.replace(/\/$/, '')}/get/${encodeURIComponent(key)}`;
    const res = await fetchWithTimeout(endpoint, {
      method: 'GET',
      headers: { Authorization: `Bearer ${creds.token}` },
    });
    if (!res || !res.ok) {
      throw new Error(`HTTP_${res?.status || 503}_READING_KEY`);
    }
    const data = await res.json().catch(() => null);
    if (!data || data.error) {
      throw new Error('REDIS_READ_ERROR');
    }
    if (data.result === null || data.result === undefined || data.result === '') {
      return null;
    }
    return typeof data.result === 'string' ? data.result : JSON.stringify(data.result);
  }

  async function getJson(key) {
    const raw = await getRawString(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  async function getRegistry() {
    if (!creds || !creds.configured) {
      if (Array.isArray(options.localRegistryList)) {
        return options.localRegistryList;
      }
      if (typeof getReg === 'function') {
        const list = getReg();
        return Array.isArray(list) ? list : [];
      }
      return [];
    }
    const endpoint = creds.url.replace(/\/$/, '');
    const mergedMap = new Map();
    try {
      const idxRes = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(['ZREVRANGE', 'asesmerdeka:admin:license_registry:v2:idx', '0', '-1']),
      });
      if (idxRes && idxRes.ok) {
        const idxData = await idxRes.json().catch(() => null);
        const codes = Array.isArray(idxData?.result)
          ? idxData.result.map((c) => normalizeCleanCode(c)).filter(Boolean)
          : [];
        for (let i = 0; i < codes.length; i += 50) {
          const slice = codes.slice(i, i + 50);
          const hmRes = await fetchWithTimeout(endpoint, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${creds.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(['HMGET', 'asesmerdeka:admin:license_registry:v2:items', ...slice]),
          });
          if (hmRes && hmRes.ok) {
            const hmData = await hmRes.json().catch(() => null);
            const vals = Array.isArray(hmData?.result) ? hmData.result : [];
            for (const rawItem of vals) {
              if (!rawItem) continue;
              try {
                const parsed = typeof rawItem === 'string' ? JSON.parse(rawItem) : rawItem;
                const clean = normalizeCleanCode(parsed?.code || '');
                if (clean && !mergedMap.has(clean)) mergedMap.set(clean, { ...parsed, code: clean });
              } catch {
                // skip malformed entry
              }
            }
          }
        }
      }
    } catch {
      // ignore optional v2 read hiccup when legacy v1 fallback succeeds below
    }
    const val = await getJson(registryRedisKey);
    if (Array.isArray(val)) {
      for (const item of val) {
        const clean = normalizeCleanCode(item?.code || item?.licenseCode || '');
        if (clean && !mergedMap.has(clean)) {
          mergedMap.set(clean, { ...item, code: clean });
        }
      }
    }
    return Array.from(mergedMap.values());
  }

  async function mgetRawStrings(keys) {
    if (!Array.isArray(keys) || keys.length === 0) return [];
    if (!creds || !creds.configured) {
      return keys.map((k) => lookupLocalRaw(k));
    }
    try {
      return await executeUpstashMget(creds, keys);
    } catch {
      return await Promise.all(keys.map((k) => getRawString(k)));
    }
  }

  async function scanKeys(match, scanOpts = {}) {
    if (!creds || !creds.configured) {
      const pattern = String(match || '*');
      const prefix = pattern.endsWith('*') ? pattern.slice(0, -1) : pattern;
      const matches = new Set();
      for (const k of syncStore.keys()) {
        if (String(k).startsWith(prefix)) matches.add(String(k));
      }
      for (const k of chunkStore.keys()) {
        if (String(k).startsWith(prefix)) matches.add(String(k));
      }
      return Array.from(matches);
    }
    return await executeUpstashScan(creds, { match, ...scanOpts });
  }

  async function getSeat(cleanCode) {
    const normalized = normalizeCleanCode(cleanCode);
    if (!normalized) return null;
    return await getJson(`asesmerdeka:seats:v1:${normalized}`);
  }

  async function readZsetRange(maxScoreExpr, limit = 100) {
    const bounded = Math.min(Math.max(1, Math.floor(Number(limit) || 25)), 500);
    if (!creds || !creds.configured) {
      const upper = maxScoreExpr === '+inf' ? Infinity : Number(maxScoreExpr);
      const entries = [];
      for (const [member, score] of zsetStore.entries()) {
        if (Number.isFinite(score) && score <= upper) {
          entries.push({ member, score });
        }
      }
      entries.sort((a, b) => a.score - b.score || a.member.localeCompare(b.member));
      return entries.slice(0, bounded);
    }

    const endpoint = creds.url.replace(/\/$/, '');
    const res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([
        'ZRANGEBYSCORE',
        RETENTION_CLEANUP_DUE_REDIS_KEY,
        '-inf',
        String(maxScoreExpr),
        'WITHSCORES',
        'LIMIT',
        '0',
        String(bounded),
      ]),
    });
    if (!res || !res.ok) {
      throw new Error(`HTTP_${res?.status || 503}_ZRANGEBYSCORE`);
    }
    const data = await res.json().catch(() => null);
    if (!data || data.error) {
      throw new Error('REDIS_ZRANGEBYSCORE_ERROR');
    }
    const rawArr = Array.isArray(data.result) ? data.result : [];
    const parsed = [];
    for (let i = 0; i < rawArr.length; i += 2) {
      const rawEntry = rawArr[i];
      if (Array.isArray(rawEntry)) {
        parsed.push({ member: String(rawEntry[0] || ''), score: Number(rawEntry[1]) });
        i -= 1;
      } else if (rawArr[i + 1] !== undefined) {
        parsed.push({ member: String(rawEntry || ''), score: Number(rawArr[i + 1]) });
      }
    }
    return parsed.filter((x) => x.member && Number.isFinite(x.score));
  }

  return Object.freeze({
    configured: Boolean(creds && creds.configured),
    getRawString,
    mgetRawStrings,
    scanKeys,
    getJson,
    getRegistry,
    getSeat,
    getSeatLockRaw: (cleanCode) => {
      const normalized = normalizeCleanCode(cleanCode);
      if (!normalized) return Promise.resolve(null);
      return getRawString(`asesmerdeka:lock:v1:SEAT:${normalized}`);
    },
    zrangeDueCandidates: (maxScoreMs, limit = DEFAULT_DRY_RUN_BATCH_LIMIT) =>
      readZsetRange(String(maxScoreMs), limit),
    zrangeAllCandidates: (limit = 200) => readZsetRange('+inf', limit),
  });
}

function buildDeterministicBaseKeysForInspection(cleanCode, workspaceGeneration, seatRecord) {
  const safeCode = normalizeCleanCode(cleanCode);
  const safeGen = normalizeWorkspaceGeneration(workspaceGeneration);
  const genSegment = safeGen >= 2 ? `:gen_${safeGen}` : '';
  const candidates = new Set();

  if (isSchoolLicenseFallback(safeCode, seatRecord?.maxSeats, seatRecord)) {
    const teacherSeats = isPlainObject(seatRecord?.teacherSeats) ? seatRecord.teacherSeats : {};
    for (const tKey of Object.keys(teacherSeats)) {
      const cleanTeacher = sanitizeRetentionSegment(tKey);
      if (cleanTeacher) {
        candidates.add(`asesmerdeka:sync:v1:${safeCode}${genSegment}:guru_${cleanTeacher}`);
      }
    }
  } else {
    candidates.add(`asesmerdeka:sync:v1:${safeCode}${genSegment}:MAIN`);
  }

  return Array.from(candidates);
}

/**
 * Deteksi chunk & base workspace key tanpa pernah menghapus atau mengubah satu byte pun.
 */
export async function detectWorkspaceOrphanChunks({
  cleanCode,
  workspaceGeneration = 1,
  seatRecord = null,
  reader,
}) {
  const safeCode = normalizeCleanCode(cleanCode);
  const safeGen = normalizeWorkspaceGeneration(workspaceGeneration);
  const ownedKeysKey = buildWorkspaceOwnedKeysRedisKey(safeCode, safeGen);
  const ownedRaw = await reader.getRawString(ownedKeysKey);

  const ownershipIssues = [];
  let ownedDoc = null;
  if (ownedRaw) {
    let rawParsedOwned = null;
    try {
      rawParsedOwned = JSON.parse(ownedRaw);
    } catch {
      rawParsedOwned = null;
    }
    if (!isPlainObject(rawParsedOwned)) {
      ownershipIssues.push('MALFORMED_OWNED_KEYS_JSON');
    } else {
      if (!rawParsedOwned.cleanLicenseCode || typeof rawParsedOwned.cleanLicenseCode !== 'string') {
        ownershipIssues.push('MISSING_OWNED_KEYS_LICENSE_CODE');
      } else if (normalizeCleanCode(rawParsedOwned.cleanLicenseCode) !== safeCode) {
        ownershipIssues.push('OWNED_KEYS_LICENSE_MISMATCH');
      }

      const rawGenNum = Number(rawParsedOwned.workspaceGeneration);
      if (
        rawParsedOwned.workspaceGeneration === undefined ||
        !Number.isInteger(rawGenNum) ||
        rawGenNum < 1
      ) {
        ownershipIssues.push('INVALID_OWNED_KEYS_GENERATION');
      } else if (rawGenNum !== safeGen) {
        ownershipIssues.push('OWNED_KEYS_GENERATION_MISMATCH');
      }

      if (rawParsedOwned.baseKeys !== undefined && !isPlainObject(rawParsedOwned.baseKeys)) {
        ownershipIssues.push('MALFORMED_OWNED_KEYS_BASE_MAP');
      }
      if (
        rawParsedOwned.chunkCatalog !== undefined &&
        !isPlainObject(rawParsedOwned.chunkCatalog)
      ) {
        ownershipIssues.push('MALFORMED_OWNED_KEYS_CHUNK_CATALOG');
      }

      ownedDoc = normalizeOwnedKeysDocument(rawParsedOwned, {
        cleanLicenseCode: safeCode,
        workspaceGeneration: safeGen,
      });
    }
  }

  const baseKeySet = new Set(
    buildDeterministicBaseKeysForInspection(safeCode, safeGen, seatRecord)
  );
  if (ownedDoc && isPlainObject(ownedDoc.baseKeys)) {
    for (const k of Object.keys(ownedDoc.baseKeys)) {
      baseKeySet.add(k);
    }
  }

  const activeChunkKeySet = new Set();
  const currentReferencedChunks = [];
  const missingActiveChunks = [];

  let anyWorkspacePresent = false;
  let activeWorkspaceBytes = 0;
  let lastWorkspaceRevision = null;

  for (const baseKey of baseKeySet) {
    if (!isValidOwnedWorkspaceKey(baseKey, safeCode, safeGen)) {
      ownershipIssues.push('INVALID_BASE_KEY_SCOPE');
      continue;
    }

    const rawBase = await reader.getRawString(baseKey);
    if (!rawBase) continue;

    anyWorkspacePresent = true;
    const baseBytes = Buffer.byteLength(rawBase, 'utf8');
    activeWorkspaceBytes += baseBytes;

    let parsedBase = null;
    try {
      parsedBase = JSON.parse(rawBase);
    } catch {
      ownershipIssues.push('CORRUPT_WORKSPACE_JSON');
      continue;
    }

    if (
      parsedBase?.licenseCode &&
      normalizeCleanCode(parsedBase.licenseCode) !== safeCode
    ) {
      ownershipIssues.push('WORKSPACE_LICENSE_MISMATCH');
    }

    const rev = Number(parsedBase?.revision);
    if (Number.isFinite(rev)) {
      lastWorkspaceRevision =
        lastWorkspaceRevision === null ? rev : Math.max(lastWorkspaceRevision, rev);
    }

    const baseManifest =
      ownedDoc && isPlainObject(ownedDoc.baseKeys) && isPlainObject(ownedDoc.baseKeys[baseKey])
        ? ownedDoc.baseKeys[baseKey]
        : null;
    if (ownedDoc) {
      if (!baseManifest) {
        ownershipIssues.push('MANIFEST_MISSING_BASE_KEY_REF');
      } else {
        const manifestRev = Number(baseManifest.lastRevision);
        if (
          Number.isFinite(rev) &&
          Number.isFinite(manifestRev) &&
          manifestRev > 0 &&
          manifestRev !== rev
        ) {
          ownershipIssues.push('MANIFEST_REVISION_MISMATCH');
        }
      }
    }

    if (parsedBase?.storageFormat === 'chunked_v1' && Array.isArray(parsedBase.chunkRefs)) {
      for (const ref of parsedBase.chunkRefs) {
        if (!ref || typeof ref.hash !== 'string' || !ref.hash) {
          ownershipIssues.push('INVALID_ACTIVE_CHUNK_REF');
          continue;
        }
        const chunkKey = `${baseKey}:chk:${ref.hash.slice(0, 16)}`;
        if (!isValidOwnedWorkspaceKey(chunkKey, safeCode, safeGen)) {
          ownershipIssues.push('INVALID_ACTIVE_CHUNK_SCOPE');
          continue;
        }
        // Daftarkan ke activeChunkKeySet terlebih dahulu agar tidak pernah terkena false-positive orphan
        activeChunkKeySet.add(chunkKey);
        const rawChunk = await reader.getRawString(chunkKey);
        if (!rawChunk) {
          missingActiveChunks.push({ key: chunkKey, hash: ref.hash });
          ownershipIssues.push('MISSING_ACTIVE_CHUNK');
        } else {
          const chunkBytes = Buffer.byteLength(rawChunk, 'utf8');
          activeWorkspaceBytes += chunkBytes;
          currentReferencedChunks.push({
            key: chunkKey,
            hash: ref.hash,
            bytes: chunkBytes,
          });

          let parsedChunk = null;
          try {
            parsedChunk = JSON.parse(rawChunk);
          } catch {
            parsedChunk = null;
          }
          if (!isPlainObject(parsedChunk)) {
            ownershipIssues.push('CORRUPT_ACTIVE_CHUNK_JSON');
          } else if (parsedChunk.sha256 && parsedChunk.sha256 !== ref.hash) {
            ownershipIssues.push('ACTIVE_CHUNK_HASH_MISMATCH');
          }
        }

        if (ownedDoc) {
          const activeKeysInManifest = Array.isArray(baseManifest?.activeChunkKeys)
            ? baseManifest.activeChunkKeys
            : [];
          const catEntry = isPlainObject(ownedDoc.chunkCatalog)
            ? ownedDoc.chunkCatalog[chunkKey]
            : null;
          if (!activeKeysInManifest.includes(chunkKey) || !isPlainObject(catEntry)) {
            ownershipIssues.push('MANIFEST_MISSING_ACTIVE_CHUNK_REF');
          } else {
            if (catEntry.state && catEntry.state !== 'active') {
              ownershipIssues.push('MANIFEST_INCONSISTENT_ACTIVE_CHUNK_STATE');
            }
            if (catEntry.hash && catEntry.hash !== ref.hash) {
              ownershipIssues.push('MANIFEST_CHUNK_HASH_MISMATCH');
            }
          }
        }
      }
    }
  }

  const previousRevisionChunks = [];
  const partiallyWrittenChunks = [];
  const unreferencedOrphanChunks = [];
  let estimatedOrphanBytes = 0;

  if (ownedDoc && isPlainObject(ownedDoc.chunkCatalog)) {
    for (const [chunkKey, entry] of Object.entries(ownedDoc.chunkCatalog)) {
      if (!isValidOwnedWorkspaceKey(chunkKey, safeCode, safeGen)) {
        ownershipIssues.push('INVALID_CATALOG_CHUNK_SCOPE');
        continue;
      }
      if (activeChunkKeySet.has(chunkKey)) {
        continue;
      }

      const rawChunk = await reader.getRawString(chunkKey);
      const presentInStorage = rawChunk !== null;
      const actualBytes = presentInStorage
        ? Buffer.byteLength(rawChunk, 'utf8')
        : Number(entry?.envelopeBytes || entry?.uncompressedBytes || 0);

      const state = entry?.state || 'unknown';
      const itemInfo = {
        key: chunkKey,
        hash: entry?.hash || '',
        state,
        presentInStorage,
        bytes: presentInStorage ? actualBytes : 0,
        recordedBytes: actualBytes,
      };

      if (state === 'pending_write') {
        partiallyWrittenChunks.push(itemInfo);
      } else if (state === 'active') {
        ownershipIssues.push('MANIFEST_STALE_ACTIVE_CHUNK_REF');
        if (presentInStorage) {
          previousRevisionChunks.push(itemInfo);
        }
      } else if (state === 'previous_revision' && presentInStorage) {
        previousRevisionChunks.push(itemInfo);
      }

      if (presentInStorage) {
        unreferencedOrphanChunks.push(itemInfo);
        estimatedOrphanBytes += actualBytes;
      }
    }
  }

  const ownedKeysMetadataBytes = ownedRaw ? Buffer.byteLength(ownedRaw, 'utf8') : 0;

  return {
    ownedKeysKey,
    hasOwnedKeysMetadata: Boolean(ownedRaw),
    anyWorkspacePresent,
    lastWorkspaceRevision,
    currentReferencedChunks,
    missingActiveChunks,
    previousRevisionChunks,
    partiallyWrittenChunks,
    unreferencedOrphanChunks,
    chunksRequiredByActiveRevision: currentReferencedChunks,
    activeWorkspaceBytes,
    estimatedOrphanBytes,
    ownedKeysMetadataBytes,
    totalOwnedBytes: activeWorkspaceBytes + estimatedOrphanBytes + ownedKeysMetadataBytes,
    ownershipVerified: ownershipIssues.length === 0,
    ownershipIssues,
    ownedDoc,
  };
}

export function buildRetentionMetadata({
  cleanCode,
  seatRecord = null,
  regItem = null,
  lastWorkspaceRevision = null,
  nowMs = Date.now(),
  hasMissingOrPartialMetadata = false,
}) {
  const safeCode = normalizeCleanCode(cleanCode);
  const customerId =
    seatRecord?.customerId || deriveCustomerIdFromLicenseCode(safeCode);
  const expiresAt = seatRecord?.expiresAt ?? regItem?.expiresAt ?? null;
  const retentionDeadline = computeRetentionDeadlineIso(expiresAt);
  const workspaceGeneration = normalizeWorkspaceGeneration(
    seatRecord?.workspaceGeneration
  );
  const workspaceCleanupState =
    seatRecord?.workspaceCleanupState || 'active_or_retained';
  const lastVerifiedAt = new Date(nowMs).toISOString();

  let status = 'NEEDS_MANUAL_REVIEW';
  if (isResellerMasterRecord(safeCode, seatRecord, regItem)) {
    status = 'RESELLER_EXCLUDED';
  } else if (workspaceCleanupState === 'cleaned') {
    status = 'CLEANED';
  } else if (hasMissingOrPartialMetadata || !seatRecord) {
    status = 'NEEDS_MANUAL_REVIEW';
  } else if (!expiresAt) {
    const hasUsage =
      Number(seatRecord?.usedSeats || 0) > 0 ||
      (Array.isArray(seatRecord?.devices) && seatRecord.devices.length > 0) ||
      lastWorkspaceRevision !== null;
    status = hasUsage ? 'NEEDS_MANUAL_REVIEW' : 'UNACTIVATED';
  } else {
    const expMs = Date.parse(String(expiresAt));
    if (!Number.isFinite(expMs)) {
      status = 'NEEDS_MANUAL_REVIEW';
    } else if (nowMs < expMs) {
      status =
        workspaceGeneration > 1 || Number(seatRecord?.lastCleanedGeneration || 0) > 0
          ? 'REACTIVATED'
          : 'ACTIVE';
    } else if (nowMs < expMs + RETENTION_WINDOW_MS) {
      status = 'RETENTION';
    } else {
      status = 'CLEANUP_ELIGIBLE';
    }
  }

  return {
    customerId,
    cleanLicenseCode: safeCode,
    expiresAt: expiresAt || null,
    retentionDeadline,
    workspaceGeneration,
    workspaceCleanupState,
    lastWorkspaceRevision,
    lastVerifiedAt,
    status,
  };
}

function collectCandidateListForEvaluation(regList, dueEntries, allZsetEntries, explicitCandidates) {
  const candidateMap = new Map(); // cleanCode -> { source, indexedScore, regItem }
  let sharedCurriculumExcludedCount = 0;

  if (Array.isArray(explicitCandidates)) {
    for (const raw of explicitCandidates) {
      const str = String(raw || '').trim();
      if (!str) continue;
      if (isSharedCurriculumRedisKey(str)) {
        sharedCurriculumExcludedCount += 1;
        continue;
      }
      const clean = normalizeCleanCode(str);
      if (clean && !candidateMap.has(clean)) {
        const zMatch = allZsetEntries.find((z) => z.member === clean);
        const regMatch = regList.find((r) => normalizeCleanCode(r?.code || r?.licenseCode) === clean) || null;
        candidateMap.set(clean, {
          source: 'explicit',
          indexedScore: zMatch ? zMatch.score : null,
          regItem: regMatch,
        });
      }
    }
    return { candidateMap, sharedCurriculumExcludedCount };
  }

  const regByCode = new Map();
  for (const item of regList) {
    const code = normalizeCleanCode(item?.code || item?.licenseCode);
    if (code && !regByCode.has(code)) {
      regByCode.set(code, item);
    }
  }

  for (const d of dueEntries) {
    if (isSharedCurriculumRedisKey(d.member)) {
      sharedCurriculumExcludedCount += 1;
      continue;
    }
    const clean = normalizeCleanCode(d.member);
    if (clean && !candidateMap.has(clean)) {
      candidateMap.set(clean, {
        source: 'cleanup_due_zset',
        indexedScore: d.score,
        regItem: regByCode.get(clean) || null,
      });
    }
  }

  for (const z of allZsetEntries) {
    if (isSharedCurriculumRedisKey(z.member)) {
      sharedCurriculumExcludedCount += 1;
      continue;
    }
    const clean = normalizeCleanCode(z.member);
    if (clean && !candidateMap.has(clean)) {
      candidateMap.set(clean, {
        source: 'retention_zset',
        indexedScore: z.score,
        regItem: regByCode.get(clean) || null,
      });
    }
  }

  for (const [clean, item] of regByCode.entries()) {
    if (!candidateMap.has(clean)) {
      candidateMap.set(clean, {
        source: 'registry',
        indexedScore: null,
        regItem: item,
      });
    }
  }

  return { candidateMap, sharedCurriculumExcludedCount };
}

/**
 * Simulasi backfill read-only untuk memetakan lisensi & workspace lama
 * tanpa menyentuh Production dan tanpa menulis atau menghapus Redis.
 */
export async function simulateWorkspaceRetentionBackfill(options = {}) {
  if (isLiveProductionRuntime() && !options.allowSimulatedEnvInTest) {
    const err = new Error(
      'Simulasi backfill diblokir pada environment Production aktif sesuai batas Task 14.5E.'
    );
    err.statusCode = 403;
    err.reason = 'PRODUCTION_BACKFILL_BLOCKED';
    throw err;
  }

  const maxScanLimit = Math.min(Math.max(1, Math.floor(Number(options.maxScanLimit) || 50)), 100);
  const reader = createReadOnlyRetentionClient(options);
  const regList = await reader.getRegistry();
  const zsetAll = await reader.zrangeAllCandidates(maxScanLimit);

  const codeSet = new Set();
  const regByCode = new Map();
  let sharedExcluded = 0;

  for (const item of regList) {
    const clean = normalizeCleanCode(item?.code || item?.licenseCode);
    if (clean && !regByCode.has(clean)) {
      regByCode.set(clean, item);
      codeSet.add(clean);
    }
  }
  for (const z of zsetAll) {
    if (isSharedCurriculumRedisKey(z.member)) {
      sharedExcluded += 1;
      continue;
    }
    const clean = normalizeCleanCode(z.member);
    if (clean) codeSet.add(clean);
  }
  if (Array.isArray(options.extraKeysToCheck)) {
    for (const rawKey of options.extraKeysToCheck) {
      if (isSharedCurriculumRedisKey(rawKey)) {
        sharedExcluded += 1;
      } else {
        const clean = normalizeCleanCode(rawKey);
        if (clean) codeSet.add(clean);
      }
    }
  }

  const mappableRecords = [];
  const incompleteRecords = [];
  const ambiguousRecords = [];
  const excludedRecords = [];

  const codes = Array.from(codeSet).slice(0, maxScanLimit);
  for (const cleanCode of codes) {
    const regItem = regByCode.get(cleanCode) || null;
    const seatRecord = await reader.getSeat(cleanCode);
    const maskedCode = maskLicenseCodeForOutput(cleanCode);

    if (isResellerMasterRecord(cleanCode, seatRecord, regItem)) {
      excludedRecords.push({
        maskedCode,
        reason: 'RESELLER_ENTITLEMENT_EXCLUDED',
        status: 'RESELLER_EXCLUDED',
      });
      continue;
    }

    const gen = normalizeWorkspaceGeneration(seatRecord?.workspaceGeneration);
    const orphanReport = await detectWorkspaceOrphanChunks({
      cleanCode,
      workspaceGeneration: gen,
      seatRecord,
      reader,
    });

    const isSchool = isSchoolLicenseFallback(cleanCode, seatRecord?.maxSeats || regItem?.maxSeats, seatRecord);
    const schoolLegacyDevicesOnly =
      isSchool &&
      !isPlainObject(seatRecord?.teacherSeats) &&
      Array.isArray(seatRecord?.devices) &&
      seatRecord.devices.length > 0;

    if (!seatRecord || !seatRecord.expiresAt || (!orphanReport.hasOwnedKeysMetadata && orphanReport.anyWorkspacePresent)) {
      const reasons = [];
      if (!seatRecord) reasons.push('MISSING_SEAT_RECORD');
      if (!seatRecord?.expiresAt) reasons.push('MISSING_EXPIRES_AT');
      if (!orphanReport.hasOwnedKeysMetadata && orphanReport.anyWorkspacePresent) {
        reasons.push('MISSING_OWNED_KEYS_METADATA');
      }
      incompleteRecords.push({
        maskedCode,
        status: 'NEEDS_MANUAL_REVIEW',
        reasons,
        anyWorkspacePresent: orphanReport.anyWorkspacePresent,
      });
      continue;
    }

    if (!orphanReport.ownershipVerified || schoolLegacyDevicesOnly) {
      ambiguousRecords.push({
        maskedCode,
        status: 'NEEDS_MANUAL_REVIEW',
        reasons: [
          ...orphanReport.ownershipIssues.map((r) => sanitizeDiagnosticText(r)),
          ...(schoolLegacyDevicesOnly ? ['SCHOOL_UNMAPPED_TEACHER_SEATS'] : []),
        ],
      });
      continue;
    }

    mappableRecords.push({
      maskedCode,
      customerId: seatRecord.customerId || deriveCustomerIdFromLicenseCode(cleanCode),
      expiresAt: seatRecord.expiresAt,
      retentionDeadline: computeRetentionDeadlineIso(seatRecord.expiresAt),
      workspaceGeneration: gen,
      lastWorkspaceRevision: orphanReport.lastWorkspaceRevision,
      orphanChunkCount: orphanReport.unreferencedOrphanChunks.length,
    });
  }

  return {
    simulated: true,
    readOnly: true,
    mutated: false,
    scannedCount: codes.length,
    sharedCurriculumExcludedCount: sharedExcluded,
    mappableCount: mappableRecords.length,
    incompleteCount: incompleteRecords.length,
    ambiguousCount: ambiguousRecords.length,
    excludedCount: excludedRecords.length,
    mappableRecords,
    incompleteRecords,
    ambiguousRecords,
    excludedRecords,
  };
}

/**
 * Mesin Dry-Run pembersihan retensi 90 hari (100% read-only secara struktural).
 * Tidak ada jalur penghapusan kunci Redis maupun mutasi state di dalam fungsi ini.
 */
export async function runWorkspaceRetentionDryRun(options = {}) {
  const batchLimit = Math.min(
    Math.max(1, Math.floor(Number(options.batchLimit) || DEFAULT_DRY_RUN_BATCH_LIMIT)),
    MAX_DRY_RUN_BATCH_LIMIT
  );
  const nowMs =
    typeof options.nowMs === 'number' && Number.isFinite(options.nowMs)
      ? options.nowMs
      : Date.now();
  const reader = createReadOnlyRetentionClient(options);

  let regList = [];
  let dueEntries = [];
  let allZsetEntries = [];
  const errors = [];

  try {
    [regList, dueEntries, allZsetEntries] = await Promise.all([
      reader.getRegistry(),
      reader.zrangeDueCandidates(nowMs, batchLimit),
      reader.zrangeAllCandidates(Math.max(batchLimit * 4, 100)),
    ]);
  } catch (err) {
    return {
      readOnly: true,
      dryRunOnly: true,
      batchLimit,
      evaluatedAt: new Date(nowMs).toISOString(),
      scannedCount: 0,
      activeCount: 0,
      retentionCount: 0,
      cleanupEligibleCount: 0,
      resellerExcludedCount: 0,
      renewedExcludedCount: 0,
      orphanChunkCount: 0,
      missingMetadataCount: 0,
      needsManualReviewCount: 0,
      estimatedReclaimableBytes: 0,
      sharedCurriculumExcludedCount: 0,
      candidates: [],
      errors: [
        {
          candidateMasked: 'SYSTEM',
          code: 'DRY_RUN_READ_FAILED',
          message: sanitizeDiagnosticText(err?.message || 'Read error'),
        },
      ],
    };
  }

  const { candidateMap, sharedCurriculumExcludedCount } = collectCandidateListForEvaluation(
    regList,
    dueEntries,
    allZsetEntries,
    options.candidateCodes
  );

  const selectedCandidates = Array.from(candidateMap.entries()).slice(0, batchLimit);

  let scannedCount = 0;
  let activeCount = 0;
  let retentionCount = 0;
  let cleanupEligibleCount = 0;
  let resellerExcludedCount = 0;
  let renewedExcludedCount = 0;
  let orphanChunkCount = 0;
  let missingMetadataCount = 0;
  let needsManualReviewCount = 0;
  let estimatedReclaimableBytes = 0;
  const candidateSummaries = [];

  for (const [cleanCode, meta] of selectedCandidates) {
    scannedCount += 1;
    const maskedCode = maskLicenseCodeForOutput(cleanCode);

    try {
      const seatRecord = await reader.getSeat(cleanCode);
      const regItem = meta.regItem || null;

      if (isResellerMasterRecord(cleanCode, seatRecord, regItem)) {
        resellerExcludedCount += 1;
        candidateSummaries.push({
          ...buildRetentionMetadata({ cleanCode, seatRecord, regItem, nowMs }),
          maskedCode,
          eligible: false,
          exclusionReason: 'RESELLER_ENTITLEMENT_PROTECTED',
          orphanChunks: 0,
          reclaimableBytes: 0,
        });
        continue;
      }

      const workspaceGeneration = normalizeWorkspaceGeneration(seatRecord?.workspaceGeneration);
      const orphanReport = await detectWorkspaceOrphanChunks({
        cleanCode,
        workspaceGeneration,
        seatRecord,
        reader,
      });

      const foundOrphans = orphanReport.unreferencedOrphanChunks.length;
      orphanChunkCount += foundOrphans;

      const expiresAt = seatRecord?.expiresAt ?? null;
      const expMs = expiresAt ? Date.parse(String(expiresAt)) : NaN;
      const deadlineMs = Number.isFinite(expMs) ? expMs + RETENTION_WINDOW_MS : null;

      const isSchool = isSchoolLicenseFallback(cleanCode, seatRecord?.maxSeats || regItem?.maxSeats, seatRecord);
      const missingOwnershipMeta = !orphanReport.hasOwnedKeysMetadata;
      const schoolAmbiguous =
        isSchool &&
        (!isPlainObject(seatRecord?.teacherSeats) ||
          Object.keys(seatRecord.teacherSeats).length === 0) &&
        Array.isArray(seatRecord?.devices) &&
        seatRecord.devices.length > 0;
      const hasPartialOrInvalidMeta =
        !seatRecord ||
        !expiresAt ||
        !Number.isFinite(expMs) ||
        missingOwnershipMeta ||
        !orphanReport.ownershipVerified ||
        orphanReport.missingActiveChunks.length > 0 ||
        schoolAmbiguous;

      const isRenewedAfterIndexOrHistory =
        deadlineMs !== null &&
        deadlineMs > nowMs &&
        ((meta.indexedScore !== null && meta.indexedScore <= nowMs) ||
          (Array.isArray(seatRecord?.renewalHistory) && seatRecord.renewalHistory.length > 0) ||
          Boolean(seatRecord?.renewedAt));

      if (!seatRecord || !expiresAt || !Number.isFinite(expMs)) {
        missingMetadataCount += 1;
        needsManualReviewCount += 1;
        candidateSummaries.push({
          ...buildRetentionMetadata({
            cleanCode,
            seatRecord,
            regItem,
            lastWorkspaceRevision: orphanReport.lastWorkspaceRevision,
            nowMs,
            hasMissingOrPartialMetadata: true,
          }),
          maskedCode,
          eligible: false,
          reviewReasons: [
            !seatRecord ? 'MISSING_SEAT_RECORD' : 'MISSING_OR_INVALID_EXPIRES_AT',
            ...orphanReport.ownershipIssues,
          ],
          orphanChunks: foundOrphans,
          reclaimableBytes: orphanReport.estimatedOrphanBytes,
        });
        estimatedReclaimableBytes += orphanReport.estimatedOrphanBytes;
        continue;
      }

      if (isRenewedAfterIndexOrHistory) {
        renewedExcludedCount += 1;
      }

      if (nowMs < expMs) {
        activeCount += 1;
        if (foundOrphans > 0) {
          estimatedReclaimableBytes += orphanReport.estimatedOrphanBytes;
        }
        candidateSummaries.push({
          ...buildRetentionMetadata({
            cleanCode,
            seatRecord,
            regItem,
            lastWorkspaceRevision: orphanReport.lastWorkspaceRevision,
            nowMs,
          }),
          maskedCode,
          eligible: false,
          exclusionReason: isRenewedAfterIndexOrHistory ? 'RENEWED_ACTIVE' : 'ACTIVE_ENTITLEMENT',
          orphanChunks: foundOrphans,
          reclaimableBytes: orphanReport.estimatedOrphanBytes,
        });
        continue;
      }

      if (nowMs < deadlineMs) {
        retentionCount += 1;
        if (foundOrphans > 0) {
          estimatedReclaimableBytes += orphanReport.estimatedOrphanBytes;
        }
        candidateSummaries.push({
          ...buildRetentionMetadata({
            cleanCode,
            seatRecord,
            regItem,
            lastWorkspaceRevision: orphanReport.lastWorkspaceRevision,
            nowMs,
          }),
          maskedCode,
          eligible: false,
          exclusionReason: isRenewedAfterIndexOrHistory ? 'RENEWED_WITHIN_RETENTION' : 'IN_90_DAY_RETENTION',
          orphanChunks: foundOrphans,
          reclaimableBytes: orphanReport.estimatedOrphanBytes,
        });
        continue;
      }

      // Di titik ini serverNowMs >= retentionDeadline (90 hari pasca-expiry)
      if (seatRecord.workspaceCleanupState === 'cleaned') {
        candidateSummaries.push({
          ...buildRetentionMetadata({
            cleanCode,
            seatRecord,
            regItem,
            lastWorkspaceRevision: orphanReport.lastWorkspaceRevision,
            nowMs,
          }),
          maskedCode,
          eligible: false,
          exclusionReason: 'ALREADY_CLEANED',
          orphanChunks: foundOrphans,
          reclaimableBytes: 0,
        });
        continue;
      }

      if (hasPartialOrInvalidMeta) {
        if (missingOwnershipMeta || !orphanReport.hasOwnedKeysMetadata) {
          missingMetadataCount += 1;
        }
        needsManualReviewCount += 1;
        candidateSummaries.push({
          ...buildRetentionMetadata({
            cleanCode,
            seatRecord,
            regItem,
            lastWorkspaceRevision: orphanReport.lastWorkspaceRevision,
            nowMs,
            hasMissingOrPartialMetadata: true,
          }),
          maskedCode,
          eligible: false,
          reviewReasons: [
            ...(missingOwnershipMeta ? ['MISSING_OWNED_KEYS_METADATA'] : []),
            ...(schoolAmbiguous ? ['SCHOOL_UNMAPPED_TEACHER_SEATS'] : []),
            ...orphanReport.ownershipIssues,
          ],
          orphanChunks: foundOrphans,
          reclaimableBytes: orphanReport.estimatedOrphanBytes,
        });
        estimatedReclaimableBytes += orphanReport.estimatedOrphanBytes;
        continue;
      }

      // Pemeriksaan ulang TOCTOU baca-saja untuk mendeteksi lock atau renewal yang masuk di tengah evaluasi
      const activeLock =
        typeof reader.getSeatLockRaw === 'function' ? await reader.getSeatLockRaw(cleanCode) : null;
      if (activeLock) {
        needsManualReviewCount += 1;
        candidateSummaries.push({
          ...buildRetentionMetadata({
            cleanCode,
            seatRecord,
            regItem,
            lastWorkspaceRevision: orphanReport.lastWorkspaceRevision,
            nowMs,
            hasMissingOrPartialMetadata: true,
          }),
          maskedCode,
          eligible: false,
          reviewReasons: ['CONCURRENT_SEAT_LOCK_ACTIVE'],
          orphanChunks: foundOrphans,
          reclaimableBytes: orphanReport.estimatedOrphanBytes,
        });
        estimatedReclaimableBytes += orphanReport.estimatedOrphanBytes;
        continue;
      }

      const latestSeat = await reader.getSeat(cleanCode);
      const latestExpiresAt = latestSeat?.expiresAt ?? null;
      const latestExpMs = latestExpiresAt ? Date.parse(String(latestExpiresAt)) : NaN;
      if (!latestSeat || !latestExpiresAt || !Number.isFinite(latestExpMs)) {
        missingMetadataCount += 1;
        needsManualReviewCount += 1;
        candidateSummaries.push({
          ...buildRetentionMetadata({
            cleanCode,
            seatRecord: latestSeat || seatRecord,
            regItem,
            lastWorkspaceRevision: orphanReport.lastWorkspaceRevision,
            nowMs,
            hasMissingOrPartialMetadata: true,
          }),
          maskedCode,
          eligible: false,
          reviewReasons: ['CONCURRENT_SEAT_MISSING_OR_INVALID'],
          orphanChunks: foundOrphans,
          reclaimableBytes: orphanReport.estimatedOrphanBytes,
        });
        estimatedReclaimableBytes += orphanReport.estimatedOrphanBytes;
        continue;
      }

      const latestDeadlineMs = latestExpMs + RETENTION_WINDOW_MS;
      if (nowMs < latestDeadlineMs) {
        if (!isRenewedAfterIndexOrHistory) {
          renewedExcludedCount += 1;
        }
        if (nowMs < latestExpMs) {
          activeCount += 1;
          if (foundOrphans > 0) {
            estimatedReclaimableBytes += orphanReport.estimatedOrphanBytes;
          }
          candidateSummaries.push({
            ...buildRetentionMetadata({
              cleanCode,
              seatRecord: latestSeat,
              regItem,
              lastWorkspaceRevision: orphanReport.lastWorkspaceRevision,
              nowMs,
            }),
            maskedCode,
            eligible: false,
            exclusionReason: 'CONCURRENT_RENEWAL_PROTECTED',
            orphanChunks: foundOrphans,
            reclaimableBytes: orphanReport.estimatedOrphanBytes,
          });
          continue;
        }
        retentionCount += 1;
        if (foundOrphans > 0) {
          estimatedReclaimableBytes += orphanReport.estimatedOrphanBytes;
        }
        candidateSummaries.push({
          ...buildRetentionMetadata({
            cleanCode,
            seatRecord: latestSeat,
            regItem,
            lastWorkspaceRevision: orphanReport.lastWorkspaceRevision,
            nowMs,
          }),
          maskedCode,
          eligible: false,
          exclusionReason: 'CONCURRENT_RENEWAL_IN_RETENTION',
          orphanChunks: foundOrphans,
          reclaimableBytes: orphanReport.estimatedOrphanBytes,
        });
        continue;
      }

      if (latestSeat.workspaceCleanupState === 'cleaned') {
        candidateSummaries.push({
          ...buildRetentionMetadata({
            cleanCode,
            seatRecord: latestSeat,
            regItem,
            lastWorkspaceRevision: orphanReport.lastWorkspaceRevision,
            nowMs,
          }),
          maskedCode,
          eligible: false,
          exclusionReason: 'ALREADY_CLEANED',
          orphanChunks: foundOrphans,
          reclaimableBytes: 0,
        });
        continue;
      }

      if (
        Number(latestSeat.fenceToken || 0) !== Number(seatRecord.fenceToken || 0) ||
        Number(latestSeat.seatRevision || 0) !== Number(seatRecord.seatRevision || 0) ||
        normalizeWorkspaceGeneration(latestSeat.workspaceGeneration) !== workspaceGeneration ||
        String(latestSeat.expiresAt || '') !== String(seatRecord.expiresAt || '')
      ) {
        needsManualReviewCount += 1;
        candidateSummaries.push({
          ...buildRetentionMetadata({
            cleanCode,
            seatRecord: latestSeat,
            regItem,
            lastWorkspaceRevision: orphanReport.lastWorkspaceRevision,
            nowMs,
            hasMissingOrPartialMetadata: true,
          }),
          maskedCode,
          eligible: false,
          reviewReasons: ['CONCURRENT_SEAT_MUTATION_DETECTED'],
          orphanChunks: foundOrphans,
          reclaimableBytes: orphanReport.estimatedOrphanBytes,
        });
        estimatedReclaimableBytes += orphanReport.estimatedOrphanBytes;
        continue;
      }

      cleanupEligibleCount += 1;
      estimatedReclaimableBytes += orphanReport.totalOwnedBytes;
      candidateSummaries.push({
        ...buildRetentionMetadata({
          cleanCode,
          seatRecord: latestSeat,
          regItem,
          lastWorkspaceRevision: orphanReport.lastWorkspaceRevision,
          nowMs,
        }),
        maskedCode,
        eligible: true,
        activeChunksCount: orphanReport.currentReferencedChunks.length,
        previousRevisionChunksCount: orphanReport.previousRevisionChunks.length,
        partiallyWrittenChunksCount: orphanReport.partiallyWrittenChunks.length,
        orphanChunks: foundOrphans,
        reclaimableBytes: orphanReport.totalOwnedBytes,
      });
    } catch (err) {
      needsManualReviewCount += 1;
      candidateSummaries.push({
        customerId: deriveCustomerIdFromLicenseCode(cleanCode),
        cleanLicenseCode: cleanCode,
        expiresAt: null,
        retentionDeadline: null,
        workspaceGeneration: 1,
        workspaceCleanupState: 'unknown',
        lastWorkspaceRevision: null,
        lastVerifiedAt: new Date(nowMs).toISOString(),
        status: 'NEEDS_MANUAL_REVIEW',
        maskedCode,
        eligible: false,
        reviewReasons: ['CANDIDATE_EVALUATION_ERROR'],
        orphanChunks: 0,
        reclaimableBytes: 0,
      });
      errors.push({
        candidateMasked: maskedCode,
        code: 'CANDIDATE_EVALUATION_ERROR',
        message: sanitizeDiagnosticText(err?.message || 'Unexpected evaluation error'),
      });
    }
  }

  return {
    readOnly: true,
    dryRunOnly: true,
    batchLimit,
    evaluatedAt: new Date(nowMs).toISOString(),
    scannedCount,
    activeCount,
    retentionCount,
    cleanupEligibleCount,
    resellerExcludedCount,
    renewedExcludedCount,
    orphanChunkCount,
    missingMetadataCount,
    needsManualReviewCount,
    estimatedReclaimableBytes,
    sharedCurriculumExcludedCount,
    candidates: candidateSummaries,
    errors,
  };
}

export function sanitizeDryRunReportForHttp(report) {
  if (!report || typeof report !== 'object') return report;
  const sanitizedCandidates = Array.isArray(report.candidates)
    ? report.candidates.map((c) => ({
        customerId: c.customerId,
        maskedCode: c.maskedCode || maskLicenseCodeForOutput(c.cleanLicenseCode),
        status: c.status,
        eligible: Boolean(c.eligible),
        workspaceGeneration: c.workspaceGeneration,
        workspaceCleanupState: c.workspaceCleanupState,
        expiresAt: c.expiresAt || null,
        retentionDeadline: c.retentionDeadline || null,
        lastWorkspaceRevision: c.lastWorkspaceRevision ?? null,
        orphanChunks: Number(c.orphanChunks || 0),
        reclaimableBytes: Number(c.reclaimableBytes || 0),
        ...(c.exclusionReason ? { exclusionReason: c.exclusionReason } : {}),
        ...(Array.isArray(c.reviewReasons) && c.reviewReasons.length > 0
          ? { reviewReasons: c.reviewReasons.map((r) => sanitizeDiagnosticText(r)) }
          : {}),
      }))
    : [];

  const sanitizedErrors = Array.isArray(report.errors)
    ? report.errors.map((e) => ({
        candidateMasked: e?.candidateMasked || 'SYSTEM',
        code: e?.code || 'DRY_RUN_ERROR',
        message: sanitizeDiagnosticText(e?.message || 'Evaluation error'),
      }))
    : [];

  return {
    readOnly: true,
    dryRunOnly: true,
    batchLimit: report.batchLimit,
    evaluatedAt: report.evaluatedAt,
    scannedCount: report.scannedCount,
    activeCount: report.activeCount,
    retentionCount: report.retentionCount,
    cleanupEligibleCount: report.cleanupEligibleCount,
    resellerExcludedCount: report.resellerExcludedCount,
    renewedExcludedCount: report.renewedExcludedCount,
    orphanChunkCount: report.orphanChunkCount,
    missingMetadataCount: report.missingMetadataCount,
    needsManualReviewCount: report.needsManualReviewCount,
    estimatedReclaimableBytes: report.estimatedReclaimableBytes,
    sharedCurriculumExcludedCount: report.sharedCurriculumExcludedCount || 0,
    candidates: sanitizedCandidates,
    errors: sanitizedErrors,
  };
}

export {
  CleanupIsolationError,
  validateSyntheticCleanupIsolation,
  createIsolatedSyntheticCleanupClient,
  runWorkspaceRetentionCleanup,
  sanitizeCleanupReportForOutput,
} from './workspaceRetentionCleanup.js';
