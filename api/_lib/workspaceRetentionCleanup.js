/**
 * Task 14.5G — Isolated Synthetic Workspace Retention Cleanup Engine.
 *
 * ATURAN KESELAMATAN MUTLAK:
 * 1. Modul ini TIDAK BOLEH diimpor oleh public API routes (/api/admin-portal, /api/activate-license,
 *    /api/cloud-sync) maupun Vercel Cron.
 * 2. Hanya boleh dieksekusi dengan injected isolated synthetic client pada environment === 'isolated_test'
 *    dan namespace `qa:task14_5g:<runId>:`.
 * 3. Menolak keras apabila runtime terdeteksi sebagai Production atau terdapat kredensial Redis live di env.
 * 4. Hanya menghapus key yang tervalidasi eksplisit dalam ownership manifest milik workspace target
 *    (`asesmerdeka:sync:v1:<CLEAN_CODE>:...` & manifest `owned_keys`) serta wajib melindungi seluruh data
 *    identitas, kursi, riwayat renewal, reseller master, admin registry, dan Shared Curriculum.
 */

import {
  RETENTION_WINDOW_MS,
  RETENTION_CLEANUP_DUE_REDIS_KEY,
  MAX_DRY_RUN_BATCH_LIMIT,
  normalizeCleanCode,
  sanitizeRetentionSegment,
  deriveCustomerIdFromLicenseCode,
  maskLicenseCodeForOutput,
  sanitizeDiagnosticText,
  normalizeWorkspaceGeneration,
  computeRetentionDeadlineMs,
  isSharedCurriculumRedisKey,
  isResellerMasterRecord,
  isSchoolLicenseFallback,
  buildWorkspaceOwnedKeysRedisKey,
  isValidOwnedWorkspaceKey,
  isLiveProductionRuntime,
} from './workspaceRetention.js';

export const SYNTHETIC_QA_NAMESPACE_REGEX = /^qa:task14_5g:[a-z0-9_-]{3,64}:$/i;

const PROTECTED_LOGICAL_PREFIXES = [
  'asesmerdeka:seats:',
  'asesmerdeka:admin:',
  'asesmerdeka:shared:',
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

export class CleanupIsolationError extends Error {
  constructor(code, message, statusCode = 403) {
    super(message || 'Operasi cleanup terisolasi ditolak oleh guard keselamatan.');
    this.name = 'CleanupIsolationError';
    this.code = code || 'CLEANUP_ISOLATION_BLOCKED';
    this.reason = this.code;
    this.statusCode = statusCode;
    this.blocked = true;
  }
}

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

function isIsolatedMockHost(urlStr) {
  const raw = String(urlStr || '').trim();
  if (!raw) return true;
  try {
    const parsed = new URL(raw);
    const host = String(parsed.hostname || '').toLowerCase();
    return (
      host.endsWith('.test') ||
      host.endsWith('.local') ||
      host === 'localhost' ||
      host === '127.0.0.1'
    );
  } catch {
    return false;
  }
}

export function isProtectedLogicalKey(logicalKey) {
  const lower = String(logicalKey || '').trim().toLowerCase();
  return PROTECTED_LOGICAL_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

/**
 * Validasi berlapis agar eksekusi cleanup mustahil berjalan terhadap data/Redis Production
 * atau tanpa client sintetis terisolasi yang diinjeksi secara eksplisit.
 */
export function validateSyntheticCleanupIsolation(options = {}) {
  const runtimeEnvOpt = String(options?.runtimeEnv || '').trim().toLowerCase();
  const vercelEnv = String(process.env.VERCEL_ENV || '').trim().toLowerCase();

  if (runtimeEnvOpt === 'production' || vercelEnv === 'production' || isLiveProductionRuntime()) {
    throw new CleanupIsolationError(
      'PRODUCTION_CLEANUP_BLOCKED',
      'BLOCKED: Eksekusi cleanup dilarang keras pada environment Production.',
      403
    );
  }

  const upstashUrl = String(process.env.UPSTASH_REDIS_REST_URL || '').trim();
  const kvUrl = String(process.env.KV_REST_API_URL || '').trim();
  const upstashToken = String(process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  const kvToken = String(process.env.KV_REST_API_TOKEN || '').trim();

  if (
    (upstashUrl && !isIsolatedMockHost(upstashUrl)) ||
    (kvUrl && !isIsolatedMockHost(kvUrl)) ||
    (!upstashUrl && upstashToken) ||
    (!kvUrl && kvToken)
  ) {
    throw new CleanupIsolationError(
      'LIVE_REDIS_CREDENTIALS_DETECTED',
      'BLOCKED: Kredensial Redis non-isolasi terdeteksi di environment.',
      403
    );
  }

  if (String(options?.environment || '').trim() !== 'isolated_test') {
    throw new CleanupIsolationError(
      'UNVERIFIED_TEST_ENVIRONMENT',
      'BLOCKED: Parameter environment wajib bernilai "isolated_test".',
      403
    );
  }

  const client = options?.client;
  if (!client || typeof client !== 'object' || client.isIsolatedSyntheticTestClient !== true) {
    throw new CleanupIsolationError(
      'ISOLATION_CLIENT_NOT_INJECTED',
      'BLOCKED: Synthetic cleanup mewajibkan injected isolated test client.',
      403
    );
  }

  const qaNamespace = String(options?.qaNamespace || client.qaNamespace || '').trim();
  if (!SYNTHETIC_QA_NAMESPACE_REGEX.test(qaNamespace)) {
    throw new CleanupIsolationError(
      'INVALID_QA_NAMESPACE',
      'BLOCKED: qaNamespace wajib mengikuti pola qa:task14_5g:<runId>:.',
      403
    );
  }

  if (String(client.qaNamespace || '').trim() !== qaNamespace) {
    throw new CleanupIsolationError(
      'NAMESPACE_CLIENT_MISMATCH',
      'BLOCKED: qaNamespace pada opsi tidak cocok dengan client terisolasi.',
      403
    );
  }

  return {
    verified: true,
    environment: 'isolated_test',
    qaNamespace,
  };
}

function buildDeterministicBaseKeysForVerification(cleanCode, workspaceGeneration, seatRecord) {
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
 * Membangun isolated synthetic client dengan enforcement namespace ketat & audit log penghapusan.
 */
export function createIsolatedSyntheticCleanupClient({
  store,
  qaNamespace,
  runId = 'default_run',
  environment = 'isolated_test',
  faultInjector = null,
}) {
  if (environment !== 'isolated_test') {
    throw new CleanupIsolationError(
      'UNVERIFIED_TEST_ENVIRONMENT',
      'Isolated synthetic client hanya dapat dibuat dengan environment="isolated_test".',
      403
    );
  }
  const normalizedNamespace = String(qaNamespace || '').trim();
  if (!SYNTHETIC_QA_NAMESPACE_REGEX.test(normalizedNamespace)) {
    throw new CleanupIsolationError(
      'INVALID_QA_NAMESPACE',
      'qaNamespace wajib berbentuk qa:task14_5g:<runId>:.',
      403
    );
  }
  if (!store || !(store.kv instanceof Map) || !(store.zsets instanceof Map)) {
    throw new CleanupIsolationError(
      'INVALID_ISOLATED_STORE',
      'Store sintetis terisolasi (kv Map & zsets Map) wajib disediakan.',
      400
    );
  }

  const registryLogicalKey = 'asesmerdeka:admin:license_registry:v1';
  const deletionAuditLog = [];

  function toPhysicalKey(logicalOrPhysical) {
    const raw = String(logicalOrPhysical || '').trim();
    if (!raw) {
      throw new CleanupIsolationError('NAMESPACE_BOUNDARY_VIOLATION', 'Key kosong ditolak.', 403);
    }
    if (raw.startsWith('qa:')) {
      if (!raw.startsWith(normalizedNamespace)) {
        throw new CleanupIsolationError(
          'NAMESPACE_BOUNDARY_VIOLATION',
          `Akses key lintas namespace ditolak: ${raw}`,
          403
        );
      }
      return raw;
    }
    const physical = `${normalizedNamespace}${raw}`;
    if (!physical.startsWith(normalizedNamespace)) {
      throw new CleanupIsolationError(
        'NAMESPACE_BOUNDARY_VIOLATION',
        'Akses key gagal melewati batas namespace QA.',
        403
      );
    }
    return physical;
  }

  function stripQaPrefix(physicalKey) {
    if (!String(physicalKey || '').startsWith(normalizedNamespace)) {
      throw new CleanupIsolationError(
        'NAMESPACE_BOUNDARY_VIOLATION',
        'Key fisik berada di luar namespace QA yang diizinkan.',
        403
      );
    }
    return physicalKey.slice(normalizedNamespace.length);
  }

  function assertAllStoreKeysIsolated() {
    for (const k of store.kv.keys()) {
      if (!String(k).startsWith(normalizedNamespace)) {
        throw new CleanupIsolationError(
          'STORE_ISOLATION_VIOLATION',
          `Ditemukan key di luar namespace QA pada store terisolasi.`,
          403
        );
      }
    }
    for (const zk of store.zsets.keys()) {
      if (!String(zk).startsWith(normalizedNamespace)) {
        throw new CleanupIsolationError(
          'STORE_ISOLATION_VIOLATION',
          `Ditemukan ZSET di luar namespace QA pada store terisolasi.`,
          403
        );
      }
    }
  }

  function getPhysicalRawSync(physicalKey) {
    if (!physicalKey.startsWith(normalizedNamespace)) {
      throw new CleanupIsolationError('NAMESPACE_BOUNDARY_VIOLATION', 'Di luar namespace QA.', 403);
    }
    if (!store.kv.has(physicalKey)) return null;
    const val = store.kv.get(physicalKey);
    return typeof val === 'string' ? val : JSON.stringify(val);
  }

  async function maybeInjectFault(stage, context) {
    if (typeof faultInjector === 'function') {
      await faultInjector(stage, context);
    }
  }

  function seatLockPhysicalKey(cleanCode) {
    return toPhysicalKey(`asesmerdeka:lock:v1:SEAT:${normalizeCleanCode(cleanCode)}`);
  }

  function syncLockPhysicalKey(cleanCode) {
    return toPhysicalKey(`asesmerdeka:lock:v1:SYNC_WS:${normalizeCleanCode(cleanCode)}`);
  }

  function fencePhysicalKey(cleanCode) {
    return toPhysicalKey(`asesmerdeka:fence:v1:SEAT:${normalizeCleanCode(cleanCode)}`);
  }

  function journalPhysicalKey(cleanCode, generation) {
    return toPhysicalKey(
      `asesmerdeka:retention:cleanup_journal:v1:${normalizeCleanCode(cleanCode)}:gen_${normalizeWorkspaceGeneration(generation)}`
    );
  }

  return Object.freeze({
    isIsolatedSyntheticTestClient: true,
    environment: 'isolated_test',
    qaNamespace: normalizedNamespace,
    runId: String(runId),
    deletionAuditLog,
    assertAllStoreKeysIsolated,
    toPhysicalKey,
    maybeInjectFault,

    async getLogicalRaw(logicalKey) {
      const physical = toPhysicalKey(logicalKey);
      return getPhysicalRawSync(physical);
    },

    async getLogicalJson(logicalKey) {
      const raw = await this.getLogicalRaw(logicalKey);
      const parsed = parseJsonSafe(raw);
      return parsed.ok ? parsed.value : null;
    },

    async getSeatRecord(cleanCode) {
      return await this.getLogicalJson(`asesmerdeka:seats:v1:${normalizeCleanCode(cleanCode)}`);
    },

    async getRegistryItem(cleanCode) {
      const safe = normalizeCleanCode(cleanCode);
      const reg = await this.getLogicalJson(registryLogicalKey);
      if (!Array.isArray(reg)) return null;
      return reg.find((item) => normalizeCleanCode(item?.code || item?.licenseCode) === safe && !item?.deleted) || null;
    },

    async zrangeDueCandidates(maxScoreMs, limit = MAX_DRY_RUN_BATCH_LIMIT) {
      const bounded = Math.min(Math.max(1, Math.floor(Number(limit) || 25)), 500);
      const zKey = toPhysicalKey(RETENTION_CLEANUP_DUE_REDIS_KEY);
      const zMap = store.zsets.get(zKey);
      if (!(zMap instanceof Map)) return [];
      const upper = Number(maxScoreMs);
      const out = [];
      for (const [member, score] of zMap.entries()) {
        if (Number.isFinite(score) && score <= upper) {
          out.push({ member, score });
        }
      }
      out.sort((a, b) => a.score - b.score || a.member.localeCompare(b.member));
      return out.slice(0, bounded);
    },

    async zaddCandidate(cleanCode, scoreMs) {
      const safeCode = normalizeCleanCode(cleanCode);
      if (!safeCode || !Number.isFinite(scoreMs)) return false;
      const zKey = toPhysicalKey(RETENTION_CLEANUP_DUE_REDIS_KEY);
      let zMap = store.zsets.get(zKey);
      if (!(zMap instanceof Map)) {
        zMap = new Map();
        store.zsets.set(zKey, zMap);
      }
      zMap.set(safeCode, Number(scoreMs));
      return true;
    },

    async zremCandidate(cleanCode) {
      const safeCode = normalizeCleanCode(cleanCode);
      const zKey = toPhysicalKey(RETENTION_CLEANUP_DUE_REDIS_KEY);
      const zMap = store.zsets.get(zKey);
      if (!(zMap instanceof Map)) return false;
      return zMap.delete(safeCode);
    },

    async acquireCandidateLocks(cleanCode, ownerToken, ttlMs = 15000, nowMs = Date.now()) {
      const safeCode = normalizeCleanCode(cleanCode);
      const sKey = seatLockPhysicalKey(safeCode);
      const wKey = syncLockPhysicalKey(safeCode);
      const fKey = fencePhysicalKey(safeCode);

      for (const lKey of [sKey, wKey]) {
        const existingRaw = getPhysicalRawSync(lKey);
        if (existingRaw) {
          const parsed = parseJsonSafe(existingRaw);
          if (parsed.ok && parsed.value?.owner && parsed.value.expiresAt > nowMs) {
            return { acquired: false, reason: 'LOCK_HELD_BY_ANOTHER_PROCESS' };
          }
          if (!parsed.ok && existingRaw.trim() !== '') {
            return { acquired: false, reason: 'LOCK_HELD_BY_ANOTHER_PROCESS' };
          }
        }
      }

      const lockEnvelope = JSON.stringify({
        owner: ownerToken,
        expiresAt: nowMs + Math.max(1000, Number(ttlMs) || 15000),
      });
      store.kv.set(sKey, lockEnvelope);
      store.kv.set(wKey, lockEnvelope);

      const nextFence = (Number(getPhysicalRawSync(fKey) || 0) || 0) + 1;
      store.kv.set(fKey, String(nextFence));

      // Yield 1 microtask agar panggilan konkuren benar-benar menguji lock contention
      await Promise.resolve();

      const verifyS = parseJsonSafe(getPhysicalRawSync(sKey));
      const verifyW = parseJsonSafe(getPhysicalRawSync(wKey));
      if (verifyS.value?.owner !== ownerToken || verifyW.value?.owner !== ownerToken) {
        return { acquired: false, reason: 'LOCK_CONTENTION' };
      }

      return { acquired: true, fenceToken: nextFence, lockKeys: [sKey, wKey] };
    },

    verifyCandidateLocks(cleanCode, ownerToken) {
      const safeCode = normalizeCleanCode(cleanCode);
      const verifyS = parseJsonSafe(getPhysicalRawSync(seatLockPhysicalKey(safeCode)));
      const verifyW = parseJsonSafe(getPhysicalRawSync(syncLockPhysicalKey(safeCode)));
      return verifyS.value?.owner === ownerToken && verifyW.value?.owner === ownerToken;
    },

    async releaseCandidateLocks(cleanCode, ownerToken) {
      const safeCode = normalizeCleanCode(cleanCode);
      for (const lKey of [seatLockPhysicalKey(safeCode), syncLockPhysicalKey(safeCode)]) {
        const existing = parseJsonSafe(getPhysicalRawSync(lKey));
        if (existing.ok && existing.value?.owner === ownerToken) {
          store.kv.delete(lKey);
        }
      }
    },

    async readJournal(cleanCode, generation) {
      const jKey = journalPhysicalKey(cleanCode, generation);
      const parsed = parseJsonSafe(getPhysicalRawSync(jKey));
      return parsed.ok ? parsed.value : null;
    },

    async writeJournal(cleanCode, generation, doc) {
      const jKey = journalPhysicalKey(cleanCode, generation);
      store.kv.set(jKey, JSON.stringify(doc));
    },

    async fencedSaveSeatCleanupState(cleanCode, ownerToken, expectedFenceToken, updater) {
      const safeCode = normalizeCleanCode(cleanCode);
      if (!this.verifyCandidateLocks(safeCode, ownerToken)) {
        throw new CleanupIsolationError('LOCK_LOST', 'Lock kandidat hilang sebelum menyimpan state seat.', 409);
      }

      const seatPhysKey = toPhysicalKey(`asesmerdeka:seats:v1:${safeCode}`);
      const existingParsed = parseJsonSafe(getPhysicalRawSync(seatPhysKey));
      if (!existingParsed.ok || !isPlainObject(existingParsed.value)) {
        throw new CleanupIsolationError('SEAT_RECORD_MISSING', 'Seat record hilang saat update state cleanup.', 409);
      }
      const prevSeat = existingParsed.value;
      if (Number(prevSeat.fenceToken || 0) > Number(expectedFenceToken || 0)) {
        throw new CleanupIsolationError('STALE_FENCE', 'Fence token stale pada update cleanup state.', 409);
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

      // Jamin field identitas, entitlement & audit tidak pernah termutasi oleh updater
      nextSeat.licenseCode = prevSeat.licenseCode;
      nextSeat.customerId = prevSeat.customerId;
      nextSeat.expiresAt = prevSeat.expiresAt;
      nextSeat.activatedAt = prevSeat.activatedAt;
      if (prevSeat.resellerOwnerId !== undefined) nextSeat.resellerOwnerId = prevSeat.resellerOwnerId;
      if (prevSeat.renewalHistory !== undefined) nextSeat.renewalHistory = prevSeat.renewalHistory;
      if (prevSeat.devices !== undefined) nextSeat.devices = prevSeat.devices;
      if (prevSeat.teacherSeats !== undefined) nextSeat.teacherSeats = prevSeat.teacherSeats;

      store.kv.set(seatPhysKey, JSON.stringify(nextSeat));

      const regRaw = getPhysicalRawSync(toPhysicalKey(registryLogicalKey));
      const regParsed = parseJsonSafe(regRaw);
      if (regParsed.ok && Array.isArray(regParsed.value)) {
        const regList = [...regParsed.value];
        const targetIdx = regList.findIndex(
          (r) => normalizeCleanCode(r?.code || r?.licenseCode) === safeCode && !r?.deleted
        );
        if (targetIdx >= 0) {
          regList[targetIdx] = {
            ...regList[targetIdx],
            workspaceCleanupState: nextSeat.workspaceCleanupState,
            lastCleanedGeneration: nextSeat.lastCleanedGeneration,
            lastCleanedAt: nextSeat.lastCleanedAt,
            updatedAt: nextSeat.updatedAt,
          };
          store.kv.set(toPhysicalKey(registryLogicalKey), JSON.stringify(regList));
        }
      }

      return nextSeat;
    },

    async unlinkOwnedWorkspaceKey(logicalOrPhysicalKey, meta) {
      const physicalKey = toPhysicalKey(logicalOrPhysicalKey);
      const logicalKey = stripQaPrefix(physicalKey);
      const safeCode = normalizeCleanCode(meta.cleanCode);
      const safeGen = normalizeWorkspaceGeneration(meta.generation);

      if (!meta.allowedLogicalKeySet || !meta.allowedLogicalKeySet.has(logicalKey)) {
        throw new CleanupIsolationError(
          'UNOWNED_KEY_DELETE_BLOCKED',
          `Penghapusan ditolak karena key tidak ada pada daftar tervalidasi.`,
          403
        );
      }

      if (meta.stage === 'manifest_delete') {
        const expectedManifestKey = buildWorkspaceOwnedKeysRedisKey(safeCode, safeGen);
        if (logicalKey !== expectedManifestKey) {
          throw new CleanupIsolationError(
            'INVALID_MANIFEST_DELETE_TARGET',
            'Target manifest cleanup tidak cocok dengan key owned_keys generasi terkait.',
            403
          );
        }
      } else {
        if (isProtectedLogicalKey(logicalKey) || isSharedCurriculumRedisKey(logicalKey)) {
          throw new CleanupIsolationError(
            'PROTECTED_DATA_DELETE_BLOCKED',
            'Penghapusan data terlindungi diblokir keras.',
            403
          );
        }
        if (!isValidOwnedWorkspaceKey(logicalKey, safeCode, safeGen)) {
          throw new CleanupIsolationError(
            'FOREIGN_OR_CROSS_GEN_DELETE_BLOCKED',
            'Penghapusan key lintas pelanggan atau lintas generasi diblokir keras.',
            403
          );
        }
      }

      const rawBefore = getPhysicalRawSync(physicalKey);
      const bytesReclaimed = rawBefore !== null ? Buffer.byteLength(rawBefore, 'utf8') : 0;
      const existed = store.kv.delete(physicalKey);

      deletionAuditLog.push({
        timestamp: meta.nowIso || new Date().toISOString(),
        runId: String(runId),
        qaNamespace: normalizedNamespace,
        physicalKey,
        logicalKey,
        customerId: meta.customerId || deriveCustomerIdFromLicenseCode(safeCode),
        maskedCode: meta.maskedCode || maskLicenseCodeForOutput(safeCode),
        workspaceGeneration: safeGen,
        stage: meta.stage || 'workspace_delete',
        deleted: existed,
        bytesReclaimed: existed ? bytesReclaimed : 0,
      });

      return { deleted: existed, bytesReclaimed: existed ? bytesReclaimed : 0 };
    },
  });
}

async function verifyOwnershipAndBuildPlan({ client, cleanCode, targetGen, seatRecord }) {
  const manifestKey = buildWorkspaceOwnedKeysRedisKey(cleanCode, targetGen);
  const ownedRaw = await client.getLogicalRaw(manifestKey);
  if (!ownedRaw) {
    return { ok: false, status: 'BLOCKED_MISSING_MANIFEST', reasons: ['MISSING_OWNED_KEYS_METADATA'] };
  }

  const parsedManifest = parseJsonSafe(ownedRaw);
  if (!parsedManifest.ok || !isPlainObject(parsedManifest.value)) {
    return { ok: false, status: 'BLOCKED_CORRUPT_MANIFEST', reasons: ['MALFORMED_OWNED_KEYS_JSON'] };
  }

  const ownedDoc = parsedManifest.value;
  if (
    !ownedDoc.cleanLicenseCode ||
    typeof ownedDoc.cleanLicenseCode !== 'string' ||
    normalizeCleanCode(ownedDoc.cleanLicenseCode) !== cleanCode
  ) {
    return { ok: false, status: 'BLOCKED_MANIFEST_IDENTITY_MISMATCH', reasons: ['OWNED_KEYS_LICENSE_MISMATCH'] };
  }

  const docGen = Number(ownedDoc.workspaceGeneration);
  if (!Number.isInteger(docGen) || docGen !== targetGen) {
    return { ok: false, status: 'BLOCKED_MANIFEST_IDENTITY_MISMATCH', reasons: ['OWNED_KEYS_GENERATION_MISMATCH'] };
  }

  if (!isPlainObject(ownedDoc.baseKeys) || (ownedDoc.chunkCatalog !== undefined && !isPlainObject(ownedDoc.chunkCatalog))) {
    return { ok: false, status: 'BLOCKED_CORRUPT_MANIFEST', reasons: ['MALFORMED_OWNED_KEYS_STRUCTURE'] };
  }

  const catalog = isPlainObject(ownedDoc.chunkCatalog) ? ownedDoc.chunkCatalog : {};
  const chunkKeysSet = new Set();
  const baseKeysList = [];

  for (const [bKey, bMeta] of Object.entries(ownedDoc.baseKeys)) {
    if (isProtectedLogicalKey(bKey) || !isValidOwnedWorkspaceKey(bKey, cleanCode, targetGen)) {
      return {
        ok: false,
        status: 'BLOCKED_FOREIGN_OR_INVALID_KEY_IN_MANIFEST',
        reasons: ['INVALID_BASE_KEY_SCOPE'],
      };
    }
    if (!isPlainObject(bMeta)) {
      return { ok: false, status: 'BLOCKED_CORRUPT_MANIFEST', reasons: ['INVALID_BASE_KEY_META'] };
    }
    if (Array.isArray(bMeta.activeChunkKeys)) {
      for (const aKey of bMeta.activeChunkKeys) {
        if (isProtectedLogicalKey(aKey) || !isValidOwnedWorkspaceKey(aKey, cleanCode, targetGen)) {
          return {
            ok: false,
            status: 'BLOCKED_FOREIGN_OR_INVALID_KEY_IN_MANIFEST',
            reasons: ['INVALID_ACTIVE_CHUNK_SCOPE'],
          };
        }
        chunkKeysSet.add(aKey);
      }
    }
    baseKeysList.push(bKey);
  }

  for (const [cKey, cMeta] of Object.entries(catalog)) {
    if (isProtectedLogicalKey(cKey) || !isValidOwnedWorkspaceKey(cKey, cleanCode, targetGen)) {
      return {
        ok: false,
        status: 'BLOCKED_FOREIGN_OR_INVALID_KEY_IN_MANIFEST',
        reasons: ['INVALID_CATALOG_CHUNK_SCOPE'],
      };
    }
    if (!isPlainObject(cMeta)) {
      return { ok: false, status: 'BLOCKED_CORRUPT_MANIFEST', reasons: ['INVALID_CATALOG_ENTRY'] };
    }
    chunkKeysSet.add(cKey);
  }

  // Pastikan tidak ada base workspace deterministik yang ada di storage namun absen dari manifest
  const deterministicBases = buildDeterministicBaseKeysForVerification(cleanCode, targetGen, seatRecord);
  for (const detKey of deterministicBases) {
    if (!Object.prototype.hasOwnProperty.call(ownedDoc.baseKeys, detKey)) {
      const detRaw = await client.getLogicalRaw(detKey);
      if (detRaw !== null) {
        return {
          ok: false,
          status: 'BLOCKED_UNTRACKED_WORKSPACE_KEY',
          reasons: ['MANIFEST_MISSING_BASE_KEY_REF'],
        };
      }
    }
  }

  // Verifikasi konsistensi setiap base workspace key terhadap manifest & chunkRefs aktual
  for (const baseKey of baseKeysList) {
    const rawBase = await client.getLogicalRaw(baseKey);
    if (rawBase === null) continue;
    const parsedBase = parseJsonSafe(rawBase);
    if (!parsedBase.ok || !isPlainObject(parsedBase.value)) {
      return { ok: false, status: 'BLOCKED_CORRUPT_WORKSPACE_JSON', reasons: ['CORRUPT_WORKSPACE_JSON'] };
    }
    const baseRec = parsedBase.value;
    if (baseRec.licenseCode && normalizeCleanCode(baseRec.licenseCode) !== cleanCode) {
      return {
        ok: false,
        status: 'BLOCKED_WORKSPACE_OWNER_MISMATCH',
        reasons: ['WORKSPACE_LICENSE_MISMATCH'],
      };
    }

    const bMeta = ownedDoc.baseKeys[baseKey];
    const baseRev = Number(baseRec.revision);
    const manRev = Number(bMeta.lastRevision);
    if (Number.isFinite(baseRev) && Number.isFinite(manRev) && manRev > 0 && manRev !== baseRev) {
      return {
        ok: false,
        status: 'BLOCKED_MANIFEST_REVISION_MISMATCH',
        reasons: ['MANIFEST_REVISION_MISMATCH'],
      };
    }

    if (baseRec.storageFormat === 'chunked_v1' && Array.isArray(baseRec.chunkRefs)) {
      const activeKeysInManifest = Array.isArray(bMeta.activeChunkKeys) ? bMeta.activeChunkKeys : [];
      const activeRefSet = new Set();

      for (const ref of baseRec.chunkRefs) {
        if (!ref || typeof ref.hash !== 'string' || !ref.hash) {
          return {
            ok: false,
            status: 'BLOCKED_MANIFEST_CHUNK_INCONSISTENCY',
            reasons: ['INVALID_ACTIVE_CHUNK_REF'],
          };
        }
        const chunkKey = `${baseKey}:chk:${ref.hash.slice(0, 16)}`;
        if (!isValidOwnedWorkspaceKey(chunkKey, cleanCode, targetGen)) {
          return {
            ok: false,
            status: 'BLOCKED_FOREIGN_OR_INVALID_KEY_IN_MANIFEST',
            reasons: ['INVALID_ACTIVE_CHUNK_SCOPE'],
          };
        }
        activeRefSet.add(chunkKey);
        if (!activeKeysInManifest.includes(chunkKey) || !isPlainObject(catalog[chunkKey])) {
          return {
            ok: false,
            status: 'BLOCKED_MANIFEST_CHUNK_INCONSISTENCY',
            reasons: ['MANIFEST_MISSING_ACTIVE_CHUNK_REF'],
          };
        }
        const rawChunk = await client.getLogicalRaw(chunkKey);
        if (rawChunk === null) {
          return {
            ok: false,
            status: 'BLOCKED_MANIFEST_CHUNK_INCONSISTENCY',
            reasons: ['MISSING_ACTIVE_CHUNK'],
          };
        }
        const parsedChunk = parseJsonSafe(rawChunk);
        if (!parsedChunk.ok || !isPlainObject(parsedChunk.value)) {
          return {
            ok: false,
            status: 'BLOCKED_MANIFEST_CHUNK_INCONSISTENCY',
            reasons: ['CORRUPT_ACTIVE_CHUNK_JSON'],
          };
        }
        if (parsedChunk.value.sha256 && parsedChunk.value.sha256 !== ref.hash) {
          return {
            ok: false,
            status: 'BLOCKED_MANIFEST_CHUNK_INCONSISTENCY',
            reasons: ['ACTIVE_CHUNK_HASH_MISMATCH'],
          };
        }
      }

      for (const aKey of activeKeysInManifest) {
        if (!activeRefSet.has(aKey)) {
          return {
            ok: false,
            status: 'BLOCKED_MANIFEST_CHUNK_INCONSISTENCY',
            reasons: ['MANIFEST_ORPHAN_ACTIVE_REF'],
          };
        }
      }
    }
  }

  return {
    ok: true,
    chunkKeys: Array.from(chunkKeysSet),
    baseKeys: baseKeysList,
    manifestKey,
  };
}

function validateJournalBoundaries(journal, cleanCode, targetGen) {
  if (!isPlainObject(journal)) return false;
  if (normalizeCleanCode(journal.cleanLicenseCode) !== cleanCode) return false;
  if (normalizeWorkspaceGeneration(journal.workspaceGeneration) !== targetGen) return false;
  if (journal.manifestKey !== buildWorkspaceOwnedKeysRedisKey(cleanCode, targetGen)) return false;
  if (!Array.isArray(journal.chunkKeys) || !Array.isArray(journal.baseKeys)) return false;
  for (const k of journal.chunkKeys) {
    if (isProtectedLogicalKey(k) || !isValidOwnedWorkspaceKey(k, cleanCode, targetGen)) return false;
  }
  for (const k of journal.baseKeys) {
    if (isProtectedLogicalKey(k) || !isValidOwnedWorkspaceKey(k, cleanCode, targetGen)) return false;
  }
  return true;
}

export function sanitizeCleanupReportForOutput(report) {
  if (!isPlainObject(report)) return report;
  const sanitizedCandidates = Array.isArray(report.candidates)
    ? report.candidates.map((c) => ({
        customerId: c.customerId,
        maskedCode: c.maskedCode,
        workspaceGeneration: c.workspaceGeneration,
        status: c.status,
        cleaned: Boolean(c.cleaned),
        ...(c.idempotentReplay ? { idempotentReplay: true } : {}),
        ...(c.workspaceCleanupState ? { workspaceCleanupState: c.workspaceCleanupState } : {}),
        ...(c.retentionDeadline ? { retentionDeadline: c.retentionDeadline } : {}),
        deletedKeyCount: Number(c.deletedKeyCount || 0),
        reclaimedBytes: Number(c.reclaimedBytes || 0),
        ...(Array.isArray(c.reasons) && c.reasons.length > 0
          ? { reasons: c.reasons.map((r) => sanitizeDiagnosticText(r)) }
          : {}),
      }))
    : [];

  const sanitizedErrors = Array.isArray(report.errors)
    ? report.errors.map((e) => ({
        candidateMasked: e?.candidateMasked || 'SYSTEM',
        code: e?.code || 'CLEANUP_ERROR',
        message: sanitizeDiagnosticText(e?.message || 'Unexpected cleanup error'),
      }))
    : [];

  return {
    isolatedSyntheticRun: true,
    environment: 'isolated_test',
    qaNamespace: report.qaNamespace,
    runId: report.runId,
    evaluatedAt: report.evaluatedAt,
    batchLimit: report.batchLimit,
    scannedCount: report.scannedCount,
    cleanedCount: report.cleanedCount,
    alreadyCleanedCount: report.alreadyCleanedCount,
    skippedCount: report.skippedCount,
    blockedCount: report.blockedCount,
    errorCount: report.errorCount,
    resellerExcludedCount: report.resellerExcludedCount,
    sharedCurriculumExcludedCount: report.sharedCurriculumExcludedCount,
    deletedKeyCount: report.deletedKeyCount,
    reclaimedBytes: report.reclaimedBytes,
    candidates: sanitizedCandidates,
    errors: sanitizedErrors,
  };
}

/**
 * Eksekusi cleanup workspace terisolasi dalam 12 tahap eksplisit hanya pada environment QA sintetis.
 */
export async function runWorkspaceRetentionCleanup(options = {}) {
  const { qaNamespace } = validateSyntheticCleanupIsolation(options);
  const client = options.client;
  client.assertAllStoreKeysIsolated();

  const nowMs = Number.isFinite(Number(options.nowMs)) ? Math.floor(Number(options.nowMs)) : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const batchLimit = Math.min(Math.max(1, Math.floor(Number(options.batchLimit) || 25)), MAX_DRY_RUN_BATCH_LIMIT);
  const runId = String(options.runId || client.runId || `run_${nowMs}`);
  const lockTtlMs = Math.max(1000, Number(options.lockTtlMs) || 15000);

  const candidateCodes = [];
  const seenCodes = new Set();
  let sharedCurriculumExcludedCount = 0;

  if (Array.isArray(options.candidateCodes)) {
    for (const rawEntry of options.candidateCodes) {
      if (isSharedCurriculumRedisKey(rawEntry)) {
        sharedCurriculumExcludedCount += 1;
        continue;
      }
      const clean = normalizeCleanCode(rawEntry);
      if (!clean || seenCodes.has(clean)) continue;
      seenCodes.add(clean);
      candidateCodes.push(clean);
      if (candidateCodes.length >= batchLimit) break;
    }
  } else {
    const zsetCandidates = await client.zrangeDueCandidates(nowMs, batchLimit * 2);
    for (const entry of zsetCandidates) {
      if (isSharedCurriculumRedisKey(entry.member)) {
        sharedCurriculumExcludedCount += 1;
        continue;
      }
      const clean = normalizeCleanCode(entry.member);
      if (!clean || seenCodes.has(clean)) continue;
      seenCodes.add(clean);
      candidateCodes.push(clean);
      if (candidateCodes.length >= batchLimit) break;
    }
  }

  let cleanedCount = 0;
  let alreadyCleanedCount = 0;
  let skippedCount = 0;
  let blockedCount = 0;
  let errorCount = 0;
  let resellerExcludedCount = 0;
  let totalDeletedKeyCount = 0;
  let totalReclaimedBytes = 0;
  const candidateResults = [];
  const errors = [];

  for (const cleanCode of candidateCodes) {
    const maskedCode = maskLicenseCodeForOutput(cleanCode);
    const defaultCustomerId = deriveCustomerIdFromLicenseCode(cleanCode);

    try {
      // Tahap 2: Validasi eligibility awal dari sumber kebenaran (seats:v1)
      const seatRecord = await client.getSeatRecord(cleanCode);
      const regItem = await client.getRegistryItem(cleanCode);

      if (isResellerMasterRecord(cleanCode, seatRecord, regItem)) {
        resellerExcludedCount += 1;
        skippedCount += 1;
        await client.zremCandidate(cleanCode);
        candidateResults.push({
          customerId: seatRecord?.customerId || defaultCustomerId,
          maskedCode,
          workspaceGeneration: 1,
          status: 'RESELLER_EXCLUDED',
          cleaned: false,
          reasons: ['RESELLER_ENTITLEMENT_PROTECTED'],
        });
        continue;
      }

      if (!seatRecord || !seatRecord.expiresAt || computeRetentionDeadlineMs(seatRecord.expiresAt) === null) {
        blockedCount += 1;
        candidateResults.push({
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
      const deadlineIso = new Date(deadlineMs).toISOString();
      const customerId = seatRecord.customerId || defaultCustomerId;
      const targetGen = normalizeWorkspaceGeneration(seatRecord.workspaceGeneration);

      if (nowMs < expMs) {
        skippedCount += 1;
        candidateResults.push({
          customerId,
          maskedCode,
          workspaceGeneration: targetGen,
          status: 'SKIPPED_ACTIVE',
          cleaned: false,
          retentionDeadline: deadlineIso,
        });
        continue;
      }

      if (nowMs < deadlineMs) {
        skippedCount += 1;
        candidateResults.push({
          customerId,
          maskedCode,
          workspaceGeneration: targetGen,
          status: 'SKIPPED_IN_RETENTION',
          cleaned: false,
          retentionDeadline: deadlineIso,
        });
        continue;
      }

      const isSchool = isSchoolLicenseFallback(cleanCode, seatRecord.maxSeats || regItem?.maxSeats, seatRecord);
      const schoolLegacyDevicesOnly =
        isSchool &&
        !isPlainObject(seatRecord.teacherSeats) &&
        Array.isArray(seatRecord.devices) &&
        seatRecord.devices.length > 0;
      if (schoolLegacyDevicesOnly) {
        blockedCount += 1;
        candidateResults.push({
          customerId,
          maskedCode,
          workspaceGeneration: targetGen,
          status: 'BLOCKED_SCHOOL_UNMAPPED_TEACHER_SEATS',
          cleaned: false,
          retentionDeadline: deadlineIso,
          reasons: ['SCHOOL_UNMAPPED_TEACHER_SEATS'],
        });
        continue;
      }

      // Tahap 4: Akuisisi distributed lock per seat & workspace
      const ownerToken = `CLEANUP_${runId}_${cleanCode}_${Math.random().toString(36).slice(2, 10)}`;
      const lockAttempt = await client.acquireCandidateLocks(cleanCode, ownerToken, lockTtlMs, nowMs);
      if (!lockAttempt.acquired) {
        skippedCount += 1;
        candidateResults.push({
          customerId,
          maskedCode,
          workspaceGeneration: targetGen,
          status: 'SKIPPED_LOCK_CONTENTION',
          cleaned: false,
          retentionDeadline: deadlineIso,
          reasons: [lockAttempt.reason || 'LOCK_CONTENTION'],
        });
        continue;
      }

      try {
        await client.maybeInjectFault('after_lock_acquire', { cleanCode, targetGen });

        // Tahap 5 & 6: Re-read seat, periksa ulang renewal & workspaceGeneration
        const freshSeat = await client.getSeatRecord(cleanCode);
        if (!freshSeat || !freshSeat.expiresAt) {
          blockedCount += 1;
          candidateResults.push({
            customerId,
            maskedCode,
            workspaceGeneration: targetGen,
            status: 'BLOCKED_INCOMPLETE_METADATA',
            cleaned: false,
            reasons: ['CONCURRENT_SEAT_MISSING'],
          });
          continue;
        }

        const freshExpMs = Date.parse(String(freshSeat.expiresAt));
        const freshDeadlineMs = Number.isFinite(freshExpMs) ? freshExpMs + RETENTION_WINDOW_MS : null;
        if (freshDeadlineMs === null) {
          blockedCount += 1;
          candidateResults.push({
            customerId,
            maskedCode,
            workspaceGeneration: targetGen,
            status: 'BLOCKED_INCOMPLETE_METADATA',
            cleaned: false,
            reasons: ['INVALID_FRESH_EXPIRES_AT'],
          });
          continue;
        }

        if (nowMs < freshDeadlineMs) {
          await client.zaddCandidate(cleanCode, freshDeadlineMs);
          skippedCount += 1;
          candidateResults.push({
            customerId: freshSeat.customerId || customerId,
            maskedCode,
            workspaceGeneration: normalizeWorkspaceGeneration(freshSeat.workspaceGeneration),
            status: 'ABORTED_RENEWED',
            cleaned: false,
            retentionDeadline: new Date(freshDeadlineMs).toISOString(),
            reasons: ['RENEWED_BEFORE_OR_DURING_CLEANUP'],
          });
          continue;
        }

        const freshGen = normalizeWorkspaceGeneration(freshSeat.workspaceGeneration);
        if (freshGen !== targetGen) {
          skippedCount += 1;
          candidateResults.push({
            customerId: freshSeat.customerId || customerId,
            maskedCode,
            workspaceGeneration: freshGen,
            status: 'ABORTED_GENERATION_CHANGED',
            cleaned: false,
            retentionDeadline: new Date(freshDeadlineMs).toISOString(),
          });
          continue;
        }

        // Idempotent replay jika generasi ini sudah tuntas dibersihkan
        if (
          freshSeat.workspaceCleanupState === 'cleaned' &&
          Number(freshSeat.lastCleanedGeneration || 0) >= targetGen
        ) {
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
          candidateResults.push({
            customerId: freshSeat.customerId || customerId,
            maskedCode,
            workspaceGeneration: targetGen,
            status: 'ALREADY_CLEANED',
            workspaceCleanupState: 'cleaned',
            cleaned: false,
            idempotentReplay: true,
            retentionDeadline: new Date(freshDeadlineMs).toISOString(),
          });
          continue;
        }

        // Tahap 7: Validasi ownership manifest atau pulihkan dari cleanup journal in_progress
        const existingJournal = await client.readJournal(cleanCode, targetGen);
        let plan = null;
        if (
          existingJournal &&
          existingJournal.state === 'in_progress' &&
          freshSeat.workspaceCleanupState === 'cleanup_in_progress'
        ) {
          if (!validateJournalBoundaries(existingJournal, cleanCode, targetGen)) {
            blockedCount += 1;
            candidateResults.push({
              customerId: freshSeat.customerId || customerId,
              maskedCode,
              workspaceGeneration: targetGen,
              status: 'BLOCKED_INVALID_RECOVERY_JOURNAL',
              cleaned: false,
              reasons: ['INVALID_RECOVERY_JOURNAL_SCOPE'],
            });
            continue;
          }
          plan = {
            chunkKeys: existingJournal.chunkKeys,
            baseKeys: existingJournal.baseKeys,
            manifestKey: existingJournal.manifestKey,
          };
        } else {
          const verifiedPlan = await verifyOwnershipAndBuildPlan({
            client,
            cleanCode,
            targetGen,
            seatRecord: freshSeat,
          });
          if (!verifiedPlan.ok) {
            blockedCount += 1;
            candidateResults.push({
              customerId: freshSeat.customerId || customerId,
              maskedCode,
              workspaceGeneration: targetGen,
              status: verifiedPlan.status,
              cleaned: false,
              retentionDeadline: new Date(freshDeadlineMs).toISOString(),
              reasons: verifiedPlan.reasons,
            });
            continue;
          }
          plan = verifiedPlan;

          const prevRetryCount = Number(freshSeat.cleanupRetryCount || 0);
          await client.fencedSaveSeatCleanupState(
            cleanCode,
            ownerToken,
            lockAttempt.fenceToken,
            (prev) => ({
              workspaceCleanupState: 'cleanup_in_progress',
              lastCleanedGeneration: Number(prev.lastCleanedGeneration || 0),
              lastCleanedAt: prev.lastCleanedAt ?? null,
              cleanupRetryCount: prevRetryCount + 1,
              cleanupHistory: Array.isArray(prev.cleanupHistory) ? [...prev.cleanupHistory] : [],
              updatedAt: nowIso,
            })
          );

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

        // Tahap 8: Penghapusan tervalidasi & bertahap (chunks -> baseKeys -> manifestKey)
        const allowedLogicalKeySet = new Set([
          ...plan.chunkKeys,
          ...plan.baseKeys,
          plan.manifestKey,
        ]);

        let candDeletedCount = 0;
        let candReclaimedBytes = 0;

        await client.maybeInjectFault('before_delete', { cleanCode, targetGen });

        for (let i = 0; i < plan.chunkKeys.length; i += 1) {
          if (!client.verifyCandidateLocks(cleanCode, ownerToken)) {
            throw new CleanupIsolationError('LOCK_LOST', 'Lock kandidat hilang di tengah cleanup chunk.', 409);
          }
          const chunkKey = plan.chunkKeys[i];
          if (i === 0) {
            await client.maybeInjectFault('first_chunk_delete', { cleanCode, key: chunkKey, targetGen });
          }
          const resChunk = await client.unlinkOwnedWorkspaceKey(chunkKey, {
            cleanCode,
            customerId: freshSeat.customerId || customerId,
            maskedCode,
            generation: targetGen,
            stage: 'chunk_delete',
            allowedLogicalKeySet,
            nowIso,
          });
          if (resChunk.deleted) {
            candDeletedCount += 1;
            candReclaimedBytes += resChunk.bytesReclaimed;
          }
          if (i === 0) {
            await client.maybeInjectFault('partial_chunk_delete', { cleanCode, key: chunkKey, targetGen });
          }
        }

        for (const baseKey of plan.baseKeys) {
          if (!client.verifyCandidateLocks(cleanCode, ownerToken)) {
            throw new CleanupIsolationError('LOCK_LOST', 'Lock kandidat hilang sebelum hapus baseKey.', 409);
          }
          const resBase = await client.unlinkOwnedWorkspaceKey(baseKey, {
            cleanCode,
            customerId: freshSeat.customerId || customerId,
            maskedCode,
            generation: targetGen,
            stage: 'base_key_delete',
            allowedLogicalKeySet,
            nowIso,
          });
          if (resBase.deleted) {
            candDeletedCount += 1;
            candReclaimedBytes += resBase.bytesReclaimed;
          }
        }

        await client.maybeInjectFault('manifest_delete', {
          cleanCode,
          key: plan.manifestKey,
          targetGen,
        });
        const resMan = await client.unlinkOwnedWorkspaceKey(plan.manifestKey, {
          cleanCode,
          customerId: freshSeat.customerId || customerId,
          maskedCode,
          generation: targetGen,
          stage: 'manifest_delete',
          allowedLogicalKeySet,
          nowIso,
        });
        if (resMan.deleted) {
          candDeletedCount += 1;
          candReclaimedBytes += resMan.bytesReclaimed;
        }

        // Tahap 9: Verifikasi tidak ada key workspace target tersisa sebelum menandai 'cleaned'
        for (const targetKey of allowedLogicalKeySet) {
          const leftover = await client.getLogicalRaw(targetKey);
          if (leftover !== null) {
            throw new CleanupIsolationError(
              'CLEANUP_VERIFICATION_INCOMPLETE',
              'Key workspace target masih tersisa setelah penghapusan.',
              500
            );
          }
        }

        // Tahap 10: Tandai workspace 'cleaned' & lengkapi cleanupHistory non-PII
        await client.maybeInjectFault('seat_state_update', { cleanCode, targetGen });
        const finalDeadlineIso = new Date(freshDeadlineMs).toISOString();
        await client.fencedSaveSeatCleanupState(
          cleanCode,
          ownerToken,
          lockAttempt.fenceToken,
          (prev) => {
            const prevHist = Array.isArray(prev.cleanupHistory) ? [...prev.cleanupHistory] : [];
            prevHist.push({
              generation: targetGen,
              cleanedAt: nowIso,
              retentionDeadline: finalDeadlineIso,
              deletedKeyCount: candDeletedCount,
              reclaimedBytesEstimate: candReclaimedBytes,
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
          }
        );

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

        // Tahap 11: Perbarui indeks retensi sesuai hasil akhir
        await client.maybeInjectFault('retention_index_update', { cleanCode, targetGen });
        await client.zremCandidate(cleanCode);

        cleanedCount += 1;
        totalDeletedKeyCount += candDeletedCount;
        totalReclaimedBytes += candReclaimedBytes;
        candidateResults.push({
          customerId: freshSeat.customerId || customerId,
          maskedCode,
          workspaceGeneration: targetGen,
          status: 'CLEANED',
          workspaceCleanupState: 'cleaned',
          cleaned: true,
          retentionDeadline: finalDeadlineIso,
          deletedKeyCount: candDeletedCount,
          reclaimedBytes: candReclaimedBytes,
        });
      } finally {
        // Tahap 12: Lepaskan lock dengan aman
        await client.releaseCandidateLocks(cleanCode, ownerToken);
      }
    } catch (err) {
      errorCount += 1;
      const errCode = err?.code || 'CLEANUP_CANDIDATE_FAILED';
      const errMsg = sanitizeDiagnosticText(err?.message || 'Cleanup gagal pada tahap tengah.');
      errors.push({
        candidateMasked: maskedCode,
        code: errCode,
        message: errMsg,
      });
      candidateResults.push({
        customerId: defaultCustomerId,
        maskedCode,
        workspaceGeneration: 1,
        status: 'PARTIAL_FAILURE_RECOVERABLE',
        cleaned: false,
        reasons: [errCode],
      });
    }
  }

  return sanitizeCleanupReportForOutput({
    isolatedSyntheticRun: true,
    environment: 'isolated_test',
    qaNamespace,
    runId,
    evaluatedAt: nowIso,
    batchLimit,
    scannedCount: candidateCodes.length,
    cleanedCount,
    alreadyCleanedCount,
    skippedCount,
    blockedCount,
    errorCount,
    resellerExcludedCount,
    sharedCurriculumExcludedCount,
    deletedKeyCount: totalDeletedKeyCount,
    reclaimedBytes: totalReclaimedBytes,
    candidates: candidateResults,
    errors,
  });
}
