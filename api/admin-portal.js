import crypto from 'node:crypto';
import {
  getRedisCredentials,
  assertRedisConfiguredForProduction,
  evaluateAdminPinCheck,
  RedisUnavailableError,
  FencedWriteConflictError,
  LockContentionError,
  evalRedisScript,
  getSeatRecordFromRedis,
  saveSeatRecordToRedis,
  deleteSeatRecordFromRedis,
  revokeLicenseInRedis,
  isLicenseRevokedInRedis,
  localLicenseRegistryStore,
  getEffectiveUsedSeatCount,
  evaluateServerLifecycleState,
  normalizeTeacherKeyServer,
  getActiveTeacherDevicesUnionServer,
  isSchoolLicenseCodeServer,
  resolveLicenseRuntimeEnvironment,
  validateStagingBranchContext,
  getStagingSigningSecretConfig,
  generateStagingLicenseCode,
  isStagingLicenseCode,
  isDeprecatedStagingLicenseCode,
  validateLicenseEnvironmentBoundary,
  extractLicensePlanPrefix,
  buildResellerPolicyFieldsServer,
  withDistributedLock,
  getResellerPaymentRefRecord,
  saveResellerPaymentRefRecord,
  getCustomerRenewalRefRecord,
  saveCustomerRenewalRefRecord,
  parseValidPaymentAmount,
} from './activate-license.js';
import { OFFICIAL_SEEDED_LICENSES } from './officialSeeds.js';
import {
  deriveCustomerIdFromLicenseCode,
  normalizeWorkspaceGeneration,
  computeRetentionDeadlineIso,
  computeRenewalGenerationTransition,
  runWorkspaceRetentionDryRun,
  simulateWorkspaceRetentionBackfill,
  sanitizeDryRunReportForHttp,
  fetchWithTimeout,
} from './_lib/workspaceRetention.js';
import {
  readMergedRegistryFromRedis,
  upsertPartitionedRegistryEntry,
  migrateLegacyRegistryV1ToV2,
} from './_lib/licenseRegistryStore.js';
import {
  runWorkspaceRetentionBackfillDiff,
  applyWorkspaceRetentionBackfill,
} from './_lib/workspaceRetentionBackfill.js';
import {
  createUpstashRedisCleanupClient,
  listActiveCleanupJournals,
  resumeIncompleteCleanupJournals,
} from './_lib/workspaceRetentionRedisCleanup.js';

export { localLicenseRegistryStore };

export const localAdminRateLimitStore = new Map();
const MAX_ADMIN_PIN_ATTEMPTS = 5;
const ADMIN_LOCKOUT_WINDOW_MS = 15 * 60 * 1000;

export function clearAdminPortalRateLimitStore() {
  localAdminRateLimitStore.clear();
}

function resolveAdminRateLimitKey(req) {
  const fwd = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  const remote = String(req?.socket?.remoteAddress || req?.ip || 'local').trim();
  const clientIp = fwd || remote || 'local';
  return `asesmerdeka:admin:rl:v1:${clientIp}`;
}

async function checkAdminRateLimit(req) {
  const key = resolveAdminRateLimitKey(req);
  const now = Date.now();
  const { url, token, configured } = assertRedisConfiguredForProduction(getRedisCredentials());
  let entry = null;

  if (!configured) {
    entry = localAdminRateLimitStore.get(key) || null;
  } else {
    let res;
    try {
      res = await fetchWithTimeout(`${url.replace(/\/$/, '')}/get/${encodeURIComponent(key)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      throw new RedisUnavailableError(
        'Layanan rate limit Admin tidak tersedia.',
        'REDIS_RATE_LIMIT_UNAVAILABLE'
      );
    }
    if (!res || !res.ok) {
      throw new RedisUnavailableError(
        'Layanan rate limit Admin tidak tersedia.',
        'REDIS_RATE_LIMIT_UNAVAILABLE'
      );
    }
    const data = await res.json().catch(() => null);
    if (!data || data.error) {
      throw new RedisUnavailableError(
        'Layanan rate limit Admin tidak tersedia.',
        'REDIS_RATE_LIMIT_UNAVAILABLE'
      );
    }
    if (data.result) {
      try {
        entry = typeof data.result === 'string' ? JSON.parse(data.result) : data.result;
      } catch {
        entry = null;
      }
    }
  }

  if (entry && entry.attempts >= MAX_ADMIN_PIN_ATTEMPTS && now < Number(entry.resetAt || 0)) {
    const retryAfterSeconds = Math.max(1, Math.ceil((Number(entry.resetAt) - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }
  return { allowed: true };
}

async function recordFailedAdminAttempt(req) {
  const key = resolveAdminRateLimitKey(req);
  const now = Date.now();
  const prev = localAdminRateLimitStore.get(key);
  const attempts = prev && now < prev.resetAt ? prev.attempts + 1 : 1;
  const resetAt = prev && now < prev.resetAt ? prev.resetAt : now + ADMIN_LOCKOUT_WINDOW_MS;
  const record = { attempts, resetAt };
  localAdminRateLimitStore.set(key, record);

  const { url, token, configured } = getRedisCredentials();
  if (configured) {
    try {
      const ttlSec = Math.max(60, Math.ceil((resetAt - now) / 1000));
      await fetchWithTimeout(`${url.replace(/\/$/, '')}/set/${encodeURIComponent(key)}?EX=${ttlSec}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify(record),
      });
    } catch {
      // ignore write failure during failure logging
    }
  }
}

async function clearAdminFailedAttempts(req) {
  const key = resolveAdminRateLimitKey(req);
  localAdminRateLimitStore.delete(key);
  const { url, token, configured } = getRedisCredentials();
  if (configured) {
    try {
      await fetchWithTimeout(`${url.replace(/\/$/, '')}/del/${encodeURIComponent(key)}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      // ignore cleanup failure
    }
  }
}

function computeHash36(input) {
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const combined = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return combined.toString(36).toUpperCase();
}

function normalizeLicenseCode(raw) {
  return String(raw || '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[^A-Za-z0-9-]/g, '')
    .toUpperCase();
}

// Admin PIN verification centralized via evaluateAdminPinCheck (fail-closed 503 in prod/preview when ADMIN_PIN is missing).

function safeParseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function isStagingRegistryEntry(item) {
  if (!item || typeof item !== 'object') return false;
  return (
    isStagingLicenseCode(item.code) ||
    String(item.environment || '').trim().toLowerCase() === 'staging'
  );
}

async function readRawRegistryFromRedis() {
  const creds = assertRedisConfiguredForProduction(getRedisCredentials());
  return await readMergedRegistryFromRedis({
    creds,
    localStore: localLicenseRegistryStore,
  });
}

async function getRegistryFromRedis() {
  const runtimeEnv = resolveLicenseRuntimeEnvironment();
  if (
    runtimeEnv === 'preview' ||
    (runtimeEnv !== 'production' && runtimeEnv !== 'local' && runtimeEnv !== 'development')
  ) {
    if (!validateStagingBranchContext({ runtimeEnv }).allowed) {
      return [];
    }
  }

  const redisList = await readRawRegistryFromRedis();

  // Gabungkan OFFICIAL_SEEDED_LICENSES dengan redisList hanya pada non-preview/non-unknown
  const map = new Map();
  // 1. Masukkan lisensi dari Redis / Store dinamis terlebih dahulu
  for (const item of redisList) {
    if (item && item.code) {
      map.set(item.code, { ...item });
    }
  }

  // 2. Masukkan master seeds resmi jika belum ada di peta (dilarang pada Preview staging)
  if (runtimeEnv === 'production' || runtimeEnv === 'local' || runtimeEnv === 'development') {
    for (const seed of OFFICIAL_SEEDED_LICENSES) {
      if (!map.has(seed.code)) {
        map.set(seed.code, { ...seed });
      }
    }
  }

  // Filter out any explicitly deleted items, deprecated STG1, or cross-environment leakage
  return Array.from(map.values()).filter((item) => {
    if (!item || item.deleted) return false;
    if (isDeprecatedStagingLicenseCode(item.code)) return false;
    const itemIsStaging = isStagingRegistryEntry(item);
    if (runtimeEnv === 'production' && itemIsStaging) return false;
    if (runtimeEnv === 'preview' && !itemIsStaging) return false;
    return true;
  });
}

async function upsertRegistryEntryAtomic(entry) {
  if (!entry || !entry.code) return;
  const runtimeEnv = resolveLicenseRuntimeEnvironment();
  if (
    runtimeEnv !== 'production' &&
    runtimeEnv !== 'preview' &&
    runtimeEnv !== 'local' &&
    runtimeEnv !== 'development'
  ) {
    return;
  }
  const itemIsStaging = isStagingRegistryEntry(entry);
  if (runtimeEnv === 'preview' && !itemIsStaging) return;
  if (runtimeEnv === 'production' && itemIsStaging) return;

  const creds = assertRedisConfiguredForProduction(getRedisCredentials());
  const normalizedEntry = { ...entry, updatedAt: entry.updatedAt || new Date().toISOString() };
  await upsertPartitionedRegistryEntry({
    creds,
    evalScriptFn: evalRedisScript,
    patch: {
      code: normalizedEntry.code,
      updatedAt: normalizedEntry.updatedAt,
      replaceEntry: normalizedEntry,
    },
    localStore: localLicenseRegistryStore,
  });
}

// Mutasi registri menggunakan upsertPartitionedRegistryEntry (HASH/ZSET/SET V2 atomik O(1)).

function generateOfficialLicenseCode(prefix, seed) {
  const validPrefixes = ['RG26', 'RS26', 'RC26', 'GM26', 'SK26', 'GP26', 'SP26', 'SL26'];
  const cleanPrefix = validPrefixes.includes(prefix) ? prefix : 'GM26';
  const cleanSeed = String(seed || '')
    .replace(/[^A-Z0-9]/gi, '')
    .toUpperCase()
    .slice(0, 12)
    .padEnd(6, 'X');

  const cipher1 = computeHash36(`ASM_ENC_C1_V2:${cleanPrefix}:${cleanSeed}:9F8E7D6C_SALT`)
    .padStart(4, '7')
    .slice(0, 4);
  const cipher2 = computeHash36(`ASM_ENC_C2_V2:${cleanPrefix}:${cipher1}:4B3A2918_KEY`)
    .padStart(4, '9')
    .slice(0, 4);
  const sig = computeHash36(
    `ASM_HMAC_SIG_V2:${cleanPrefix}-${cipher1}-${cipher2}:ASESMERDEKA_2026_MASTER`
  )
    .padStart(4, 'X')
    .slice(0, 4);

  return `ASM-${cleanPrefix}-${cipher1}-${cipher2}-${sig}`;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Admin-Pin');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return res.status(405).json({
      ok: false,
      message: 'Metode HTTP tidak diizinkan. Gunakan POST.',
    });
  }

  try {
    const rateCheck = await checkAdminRateLimit(req);
    if (!rateCheck.allowed) {
      res.setHeader('Retry-After', String(rateCheck.retryAfterSeconds));
      return res.status(429).json({
        ok: false,
        rateLimited: true,
        retryAfterSeconds: rateCheck.retryAfterSeconds,
        message: `Terlalu banyak percobaan PIN Admin yang gagal. Coba lagi dalam ${rateCheck.retryAfterSeconds} detik.`,
      });
    }

    const body = typeof req.body === 'string' ? safeParseJson(req.body) : req.body || {};
    const adminPin = String(body.adminPin || req.headers?.['x-admin-pin'] || '').trim();

    const pinCheck = evaluateAdminPinCheck(adminPin);
    if (!pinCheck.configured) {
      return res.status(503).json({
        ok: false,
        reason: 'ADMIN_PIN_NOT_CONFIGURED',
        message: 'Konfigurasi PIN Admin server belum tersedia.',
      });
    }
    if (!pinCheck.valid) {
      await recordFailedAdminAttempt(req);
      return res.status(403).json({
        ok: false,
        message: 'PIN Admin tidak valid atau tidak memiliki hak akses.',
      });
    }
    await clearAdminFailedAttempts(req);

    const action = String(body.action || '').trim().toLowerCase();

    // 1. Action: auth
    if (action === 'auth') {
      return res.status(200).json({
        ok: true,
        message: 'Autentikasi Admin berhasil.',
      });
    }

    // 2. Action: list_licenses
    if (action === 'list_licenses') {
      const hasPaginationRequest =
        body.page !== undefined ||
        body.pageSize !== undefined ||
        body.resellerOwnerId !== undefined;
      let rawLicenses = await getRegistryFromRedis();

      if (body.resellerOwnerId) {
        const cleanOwnerFilter = String(body.resellerOwnerId).trim().toUpperCase();
        rawLicenses = rawLicenses.filter(
          (item) => String(item?.resellerOwnerId || '').trim().toUpperCase() === cleanOwnerFilter
        );
      }

      let paginationMeta = null;
      if (hasPaginationRequest) {
        rawLicenses.sort((a, b) => {
          const aActive = Number(a?.usedSeats || 0) > 0 || a?.status === 'aktif';
          const bActive = Number(b?.usedSeats || 0) > 0 || b?.status === 'aktif';
          if (aActive && !bActive) return -1;
          if (!aActive && bActive) return 1;
          return (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '');
        });
        const safePage = Math.max(1, Math.floor(Number(body.page) || 1));
        const safePageSize = Math.min(Math.max(1, Math.floor(Number(body.pageSize) || 50)), 200);
        const totalCount = rawLicenses.length;
        const totalPages = Math.max(1, Math.ceil(totalCount / safePageSize));
        const offset = (safePage - 1) * safePageSize;
        rawLicenses = rawLicenses.slice(offset, offset + safePageSize);
        paginationMeta = {
          page: safePage,
          pageSize: safePageSize,
          totalCount,
          totalPages,
          hasMore: offset + rawLicenses.length < totalCount,
        };
      }

      const licenses = await Promise.all(
        rawLicenses.map(async (item) => {
          const seatRecord = await getSeatRecordFromRedis(item.code);
          const devices = Array.isArray(seatRecord?.devices)
            ? seatRecord.devices
            : Array.isArray(item.devices)
            ? item.devices
            : [];
          const teacherSeats = seatRecord?.teacherSeats || item.teacherSeats;
          const maxSeats = Number(seatRecord?.maxSeats) || Number(item.maxSeats) || 1;
          const isSchool = isSchoolLicenseCodeServer(item.code, maxSeats, seatRecord || item);
          const usedSeats = seatRecord
            ? getEffectiveUsedSeatCount(seatRecord)
            : teacherSeats
            ? Object.values(teacherSeats).filter((t) => t && t.status === 'active').length
            : devices.length;
          const expiresAt = seatRecord?.expiresAt !== undefined ? seatRecord.expiresAt : item.expiresAt ?? null;
          const lifecycleState = evaluateServerLifecycleState(
            {
              ...item,
              ...(seatRecord || {}),
              devices,
              usedSeats,
              expiresAt,
            },
            false
          );
          const status = usedSeats > 0 ? 'aktif' : 'belum_aktif';
          const resolvedPlanType = seatRecord?.planType || item.planType || 'individu';
          const resolvedEntitlement =
            seatRecord?.entitlementType ||
            item.entitlementType ||
            (resolvedPlanType === 'reseller'
              ? 'reseller_entitlement'
              : resolvedPlanType === 'reseller_customer'
              ? 'reseller_customer'
              : resolvedPlanType === 'regular_annual'
              ? 'regular_annual'
              : 'legacy');
          const resolvedResellerRights = Boolean(
            seatRecord?.resellerRights ?? item.resellerRights ?? resolvedEntitlement === 'reseller_entitlement'
          );
          const resolvedResellerId = seatRecord?.resellerId || item.resellerId;
          const resolvedResellerStatus =
            seatRecord?.resellerStatus ||
            item.resellerStatus ||
            (resolvedEntitlement === 'reseller_entitlement'
              ? lifecycleState === 'suspended'
                ? 'suspended'
                : 'active'
              : undefined);
          const resolvedOwnerId = seatRecord?.resellerOwnerId || item.resellerOwnerId;
          const resolvedOwnerCode = seatRecord?.resellerOwnerCode || item.resellerOwnerCode;
          const resolvedAuditLog = Array.isArray(seatRecord?.statusAuditLog)
            ? seatRecord.statusAuditLog
            : Array.isArray(item.statusAuditLog)
            ? item.statusAuditLog
            : undefined;
          const resolvedRenewalHistory = Array.isArray(seatRecord?.renewalHistory)
            ? seatRecord.renewalHistory
            : Array.isArray(item.renewalHistory)
            ? item.renewalHistory
            : undefined;

          return {
            ...item,
            planType: resolvedPlanType,
            tier: seatRecord?.tier || item.tier,
            entitlementType: resolvedEntitlement,
            resellerRights: resolvedResellerRights,
            ...(resolvedResellerId ? { resellerId: resolvedResellerId } : {}),
            ...(resolvedResellerStatus ? { resellerStatus: resolvedResellerStatus } : {}),
            ...(resolvedOwnerId ? { resellerOwnerId: resolvedOwnerId } : {}),
            ...(resolvedOwnerCode ? { resellerOwnerCode: resolvedOwnerCode } : {}),
            ...(seatRecord?.paymentRef || item.paymentRef
              ? { paymentRef: seatRecord?.paymentRef || item.paymentRef }
              : {}),
            ...(seatRecord?.paymentVerifiedAt || item.paymentVerifiedAt
              ? { paymentVerifiedAt: seatRecord?.paymentVerifiedAt || item.paymentVerifiedAt }
              : {}),
            ...(seatRecord?.paymentAmount ?? item.paymentAmount
              ? { paymentAmount: seatRecord?.paymentAmount ?? item.paymentAmount }
              : {}),
            ...(seatRecord?.suspensionReason ?? item.suspensionReason
              ? { suspensionReason: seatRecord?.suspensionReason ?? item.suspensionReason }
              : {}),
            ...(resolvedAuditLog ? { statusAuditLog: resolvedAuditLog } : {}),
            ...(resolvedRenewalHistory ? { renewalHistory: resolvedRenewalHistory } : {}),
            ...(seatRecord?.renewalRequired !== undefined || item.renewalRequired !== undefined
              ? { renewalRequired: seatRecord?.renewalRequired ?? item.renewalRequired }
              : {}),
            ...(resolvedResellerRights ? buildResellerPolicyFieldsServer(true) : {}),
            maxSeats,
            usedSeats,
            devices,
            ...(teacherSeats ? { teacherSeats, activeTeacherCount: usedSeats } : {}),
            ...(isSchool ? { maxDevicesPerTeacher: 2 } : {}),
            activatedAt: seatRecord?.activatedAt ?? item.activatedAt ?? null,
            expiresAt,
            renewedAt: seatRecord?.renewedAt || item.renewedAt || null,
            lifecycleState,
            status,
            updatedAt: seatRecord?.updatedAt || item.updatedAt || item.createdAt,
          };
        })
      );

      // Hitung jumlah pelanggan per reseller secara informasional saja (BUKAN quota/limit)
      const customerCountsByReseller = new Map();
      for (const lic of licenses) {
        if (lic.entitlementType === 'reseller_customer' && lic.resellerOwnerId) {
          customerCountsByReseller.set(
            lic.resellerOwnerId,
            (customerCountsByReseller.get(lic.resellerOwnerId) || 0) + 1
          );
        }
      }
      for (const lic of licenses) {
        if (lic.resellerRights && lic.resellerId) {
          lic.provisionedCustomerCount = customerCountsByReseller.get(lic.resellerId) || 0;
        }
      }

      // Urutkan: lisensi aktif di paling atas, kemudian berdasarkan pembaruan terbaru
      licenses.sort((a, b) => {
        if (a.status === 'aktif' && b.status !== 'aktif') return -1;
        if (a.status !== 'aktif' && b.status === 'aktif') return 1;
        return (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '');
      });

      return res.status(200).json({
        ok: true,
        licenses,
        ...(paginationMeta ? { pagination: paginationMeta } : {}),
      });
    }

    // Helper validasi environment penerbitan kode lisensi (shared create_license, activate_reseller, provision_reseller_customer)
    function validateMintEnvironmentContext() {
      const runtimeEnv = resolveLicenseRuntimeEnvironment();
      const requestedTargetEnv = String(body.targetEnvironment || '')
        .trim()
        .toLowerCase();
      if (requestedTargetEnv === 'staging' && runtimeEnv === 'production') {
        return {
          ok: false,
          status: 403,
          payload: {
            ok: false,
            errorCode: 'STAGING_SIGNING_FORBIDDEN_IN_PRODUCTION',
            forbiddenEnvironment: true,
            message: 'Pencetakan lisensi staging ditolak pada environment Production.',
          },
        };
      }

      if (
        runtimeEnv === 'preview' ||
        (runtimeEnv !== 'production' && runtimeEnv !== 'local' && runtimeEnv !== 'development')
      ) {
        const branchCheck = validateStagingBranchContext({ runtimeEnv });
        if (!branchCheck.allowed) {
          return {
            ok: false,
            status: branchCheck.status || 403,
            payload: {
              ok: false,
              errorCode: branchCheck.reason,
              forbiddenEnvironment: true,
              message: branchCheck.message,
            },
          };
        }
      }

      const useStagingFormat =
        runtimeEnv === 'preview' || (runtimeEnv !== 'production' && requestedTargetEnv === 'staging');
      if (useStagingFormat) {
        const stagingSecret = getStagingSigningSecretConfig();
        if (!stagingSecret.configured) {
          return {
            ok: false,
            status: 503,
            payload: {
              ok: false,
              errorCode: 'STAGING_SIGNING_SECRET_UNAVAILABLE',
              message:
                stagingSecret.error ||
                'ASESMERDEKA_STAGING_LICENSE_SIGNING_SECRET belum dikonfigurasi pada Preview (minimal 32 karakter).',
            },
          };
        }
      }

      return { ok: true, useStagingFormat };
    }

    async function activateResellerEntitlementServer({
      label,
      paymentRef,
      verificationNote,
      verifiedAmount,
      customMaxSeats,
      useStagingFormat,
    }) {
      if (
        verifiedAmount !== undefined &&
        verifiedAmount !== null &&
        String(verifiedAmount).trim() !== ''
      ) {
        const numericAmount = parseValidPaymentAmount(verifiedAmount);
        if (numericAmount === null || numericAmount < 999000) {
          return {
            ok: false,
            status: 400,
            payload: {
              ok: false,
              reason: 'AMOUNT_MISMATCH',
              message:
                'Nominal pembayaran terverifikasi untuk AsesMerdeka Reseller minimal Rp999.000.',
            },
          };
        }
      }

      const cleanPaymentRef = String(paymentRef || '').trim().toUpperCase();
      const executeActivation = async () => {
        const currentRegistry = await getRegistryFromRedis();

        if (cleanPaymentRef) {
          const existingRefMapping = await getResellerPaymentRefRecord(cleanPaymentRef);
          const existingCode = existingRefMapping?.licenseCode || '';
          const regByRef = currentRegistry.find(
            (l) =>
              (existingCode && l.code === existingCode) ||
              (l.paymentRef && String(l.paymentRef).trim().toUpperCase() === cleanPaymentRef)
          );
          if (regByRef && !(await isLicenseRevokedInRedis(regByRef.code))) {
            const existingSeat = await getSeatRecordFromRedis(regByRef.code);
            const merged = {
              ...regByRef,
              ...(existingSeat || {}),
              code: regByRef.code,
            };
            return {
              ok: true,
              status: 200,
              payload: {
                ok: true,
                idempotentReplay: true,
                created: [merged],
                reseller: merged,
                message: `Pembayaran ${cleanPaymentRef} sudah teraktivasi sebelumnya (${regByRef.code}). Idempotent replay diterapkan tanpa aktivasi ganda.`,
              },
            };
          }
        }

        const nowIso = new Date().toISOString();
        const entropy = crypto.randomBytes(5).toString('hex').toUpperCase();
        const code = useStagingFormat
          ? generateStagingLicenseCode('RS26', entropy)
          : generateOfficialLicenseCode('RS26', entropy);
        const licenseEnv = isStagingLicenseCode(code) ? 'staging' : 'production';
        const resellerId = `RSL-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
        const finalMaxSeats = customMaxSeats || 2;
        const policyFields = buildResellerPolicyFieldsServer(true);
        const initialAudit = [
          {
            at: nowIso,
            action: 'reseller_activated',
            previousStatus: null,
            nextStatus: 'active',
            reason:
              String(verificationNote || '').trim() ||
              'Pembayaran AsesMerdeka Reseller (Rp999.000) terverifikasi Admin.',
            ...(cleanPaymentRef ? { paymentRef: cleanPaymentRef } : {}),
            actor: 'admin',
          },
        ];

        const resellerItem = {
          code,
          label,
          planType: 'reseller',
          tier: 'reseller',
          environment: licenseEnv,
          ...policyFields,
          resellerId,
          resellerStatus: 'active',
          expiresAt: null,
          maxSeats: finalMaxSeats,
          usedSeats: 0,
          devices: [],
          status: 'belum_aktif',
          lifecycleState: 'paid',
          ...(cleanPaymentRef ? { paymentRef: cleanPaymentRef } : {}),
          paymentVerifiedAt: nowIso,
          paymentAmount: 999000,
          statusAuditLog: initialAudit,
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        await saveSeatRecordToRedis(code, {
          licenseCode: code,
          planType: 'reseller',
          tier: 'reseller',
          environment: licenseEnv,
          ...policyFields,
          resellerId,
          resellerStatus: 'active',
          expiresAt: null,
          maxSeats: finalMaxSeats,
          devices: [],
          lifecycleState: 'paid',
          ...(cleanPaymentRef ? { paymentRef: cleanPaymentRef } : {}),
          paymentVerifiedAt: nowIso,
          paymentAmount: 999000,
          statusAuditLog: initialAudit,
          updatedAt: nowIso,
        });

        await upsertRegistryEntryAtomic(resellerItem);

        if (cleanPaymentRef) {
          await saveResellerPaymentRefRecord(cleanPaymentRef, {
            paymentRef: cleanPaymentRef,
            licenseCode: code,
            resellerId,
            activatedAt: nowIso,
          });
        }

        return {
          ok: true,
          status: 200,
          payload: {
            ok: true,
            idempotentReplay: false,
            created: [resellerItem],
            reseller: resellerItem,
            message: `Hak Reseller (${resellerId}) berhasil diaktifkan dengan pembayaran satu kali (Rp999.000).`,
          },
        };
      };

      if (cleanPaymentRef) {
        return await withDistributedLock([`reseller_pay:${cleanPaymentRef}`], executeActivation);
      }
      return await executeActivation();
    }

    async function provisionResellerCustomerServer({
      resellerCode,
      resellerId,
      label,
      count,
      customMaxSeats,
      expiresAt,
      useStagingFormat,
    }) {
      const cleanResellerCode = normalizeLicenseCode(resellerCode || '');
      const cleanResellerId = String(resellerId || '').trim().toUpperCase();
      if (!cleanResellerCode && !cleanResellerId) {
        return {
          ok: false,
          status: 400,
          payload: {
            ok: false,
            reason: 'RESELLER_IDENTIFIER_REQUIRED',
            message: 'Identitas reseller pemilik (resellerCode atau resellerId) wajib disertakan.',
          },
        };
      }

      if (expiresAt && Number.isNaN(Date.parse(expiresAt))) {
        return {
          ok: false,
          status: 400,
          payload: {
            ok: false,
            reason: 'INVALID_EXPIRES_AT',
            message: 'Format tanggal masa aktif pelanggan (expiresAt) tidak valid.',
          },
        };
      }

      const currentRegistry = await getRegistryFromRedis();
      const resellerEntry = currentRegistry.find(
        (l) =>
          (cleanResellerCode && l.code === cleanResellerCode) ||
          (cleanResellerId && String(l.resellerId || '').trim().toUpperCase() === cleanResellerId)
      );

      if (!resellerEntry) {
        return {
          ok: false,
          status: 403,
          payload: {
            ok: false,
            reason: 'INVALID_RESELLER_ACCOUNT',
            message: 'Akun reseller pemilik tidak ditemukan pada registri server.',
          },
        };
      }

      const resellerSeat = await getSeatRecordFromRedis(resellerEntry.code);
      const isGenuineReseller =
        Boolean(resellerSeat?.resellerRights ?? resellerEntry.resellerRights) &&
        (resellerSeat?.entitlementType === 'reseller_entitlement' ||
          resellerEntry.entitlementType === 'reseller_entitlement' ||
          resellerEntry.planType === 'reseller');
      if (!isGenuineReseller) {
        return {
          ok: false,
          status: 403,
          payload: {
            ok: false,
            reason: 'INVALID_RESELLER_ACCOUNT',
            message: 'Lisensi tersebut bukan akun Reseller resmi yang memiliki hak reseller.',
          },
        };
      }

      if (await isLicenseRevokedInRedis(resellerEntry.code)) {
        return {
          ok: false,
          status: 403,
          payload: {
            ok: false,
            reason: 'RESELLER_REVOKED',
            message: 'Akun reseller telah dicabut dan tidak dapat menerbitkan akses pelanggan baru.',
          },
        };
      }

      const currentResellerStatus =
        resellerSeat?.resellerStatus || resellerEntry.resellerStatus || 'active';
      const isSuspended =
        currentResellerStatus === 'suspended' ||
        Boolean(resellerSeat?.suspended) ||
        resellerSeat?.lifecycleState === 'suspended' ||
        resellerEntry.lifecycleState === 'suspended';
      if (isSuspended) {
        return {
          ok: false,
          status: 403,
          payload: {
            ok: false,
            reason: 'RESELLER_SUSPENDED',
            message:
              'Reseller berstatus ditangguhkan (suspended) sehingga tidak dapat menerbitkan akses pelanggan baru.',
          },
        };
      }

      const ownerResellerId =
        resellerSeat?.resellerId || resellerEntry.resellerId || `RSL-${resellerEntry.code.slice(-6)}`;
      const customerExpiresAt =
        typeof expiresAt === 'string' && expiresAt.trim() ? expiresAt.trim() : null;
      const nowIso = new Date().toISOString();
      const finalMaxSeats = customMaxSeats || 2;
      const created = [];

      // TIDAK ADA counter limit, TIDAK ADA pengecekan saldo/kredit, TIDAK ADA biaya per pelanggan!
      // Masa aktif 365 hari pelanggan dimulai saat First Activation di server (kecuali expiresAt kustom diisi eksplisit).
      for (let i = 0; i < count; i++) {
        const entropy =
          crypto.randomBytes(4).toString('hex').toUpperCase() + String(i).padStart(2, '0');
        const code = useStagingFormat
          ? generateStagingLicenseCode('RC26', entropy)
          : generateOfficialLicenseCode('RC26', entropy);
        const licenseEnv = isStagingLicenseCode(code) ? 'staging' : 'production';

        const customerItem = {
          code,
          label,
          planType: 'reseller_customer',
          tier: 'guru',
          environment: licenseEnv,
          entitlementType: 'reseller_customer',
          resellerRights: false,
          resellerOwnerId: ownerResellerId,
          resellerOwnerCode: resellerEntry.code,
          maxSeats: finalMaxSeats,
          createdAt: nowIso,
          updatedAt: nowIso,
          usedSeats: 0,
          devices: [],
          status: 'belum_aktif',
          lifecycleState: 'paid',
          activatedAt: null,
          expiresAt: customerExpiresAt,
          validityDays: 365,
          renewalRequired: true,
          renewalHistory: [],
          perCustomerFee: 0,
          renewalFeeToReseller: 0,
          wholesalePrice: 0,
          platformCommissionRate: 0,
          revenueDeductionRate: 0,
          creditDeducted: 0,
          billedToReseller: false,
          pricingAuthority: 'RESELLER',
        };

        await saveSeatRecordToRedis(code, {
          licenseCode: code,
          customerId: deriveCustomerIdFromLicenseCode(code),
          workspaceGeneration: 1,
          workspaceCleanupState: 'active_or_retained',
          planType: 'reseller_customer',
          tier: 'guru',
          environment: licenseEnv,
          entitlementType: 'reseller_customer',
          resellerRights: false,
          resellerOwnerId: ownerResellerId,
          resellerOwnerCode: resellerEntry.code,
          maxSeats: finalMaxSeats,
          devices: [],
          lifecycleState: 'paid',
          activatedAt: null,
          expiresAt: customerExpiresAt,
          validityDays: 365,
          renewalRequired: true,
          renewalHistory: [],
          perCustomerFee: 0,
          renewalFeeToReseller: 0,
          wholesalePrice: 0,
          platformCommissionRate: 0,
          revenueDeductionRate: 0,
          creditDeducted: 0,
          billedToReseller: false,
          pricingAuthority: 'RESELLER',
          updatedAt: nowIso,
        });

        created.push(customerItem);
        await upsertRegistryEntryAtomic(customerItem);
      }

      return {
        ok: true,
        status: 200,
        payload: {
          ok: true,
          created,
          resellerOwnerId: ownerResellerId,
          resellerOwnerCode: resellerEntry.code,
          validityDays: 365,
          perCustomerFee: 0,
          renewalFeeToReseller: 0,
          wholesalePrice: 0,
          platformCommissionRate: 0,
          revenueDeductionRate: 0,
          creditDeducted: 0,
          billedToReseller: false,
          pricingAuthority: 'RESELLER',
          message: `${created.length} kode akses pelanggan (365 hari sejak aktivasi pertama) untuk reseller ${ownerResellerId} berhasil diterbitkan tanpa biaya per pelanggan (Rp0).`,
        },
      };
    }

    async function renewResellerCustomerServer(inputBody) {
      const rawCode = String(inputBody?.licenseCode || '').trim();
      if (!rawCode) {
        return {
          ok: false,
          status: 400,
          payload: {
            ok: false,
            reason: 'LICENSE_CODE_REQUIRED',
            message: 'Parameter licenseCode pelanggan wajib disertakan.',
          },
        };
      }

      const cleanCode = normalizeLicenseCode(rawCode);
      const cleanRenewalRef = String(inputBody?.renewalRef || '').trim().toUpperCase();
      if (!cleanRenewalRef) {
        return {
          ok: false,
          status: 400,
          payload: {
            ok: false,
            reason: 'RENEWAL_REF_REQUIRED',
            message:
              'Referensi perpanjangan (renewalRef) wajib diisi untuk mencegah perpanjangan ganda.',
          },
        };
      }

      const cleanReason = String(inputBody?.reason || '').trim();
      if (cleanReason.length < 3) {
        return {
          ok: false,
          status: 400,
          payload: {
            ok: false,
            reason: 'RENEWAL_REASON_REQUIRED',
            message: 'Alasan audit perpanjangan wajib diisi (minimal 3 karakter).',
          },
        };
      }

      const claimedResellerId = String(
        inputBody?.resellerId || inputBody?.resellerOwnerId || ''
      )
        .trim()
        .toUpperCase();
      const claimedResellerCode = normalizeLicenseCode(
        inputBody?.resellerCode || inputBody?.resellerOwnerCode || ''
      );
      const requestedCustomerRef = String(inputBody?.customerRef || '').trim();
      const actor = String(inputBody?.adminActor || inputBody?.actor || 'admin').trim() || 'admin';

      const preSeat = await getSeatRecordFromRedis(cleanCode);
      const envCheck = validateLicenseEnvironmentBoundary(cleanCode, preSeat);
      if (!envCheck.allowed) {
        return {
          ok: false,
          status: envCheck.status || 403,
          payload: {
            ok: false,
            errorCode: envCheck.reason,
            forbiddenEnvironment: true,
            message: envCheck.message,
          },
        };
      }

      return await withDistributedLock(
        [`customer_renew:${cleanRenewalRef}`, `seat:${cleanCode}`],
        async ({ lockKeys, ownerToken, fenceToken }) => {
          const existingRef = await getCustomerRenewalRefRecord(cleanRenewalRef);
          if (existingRef) {
            const sameLicense = existingRef.licenseCode === cleanCode;
            const sameResellerId =
              !claimedResellerId ||
              claimedResellerId === String(existingRef.resellerOwnerId || '').trim().toUpperCase();
            const sameResellerCode =
              !claimedResellerCode ||
              claimedResellerCode === normalizeLicenseCode(existingRef.resellerOwnerCode || '');
            const sameReason = cleanReason === String(existingRef.reason || '').trim();
            const sameCustomerRef =
              requestedCustomerRef === String(existingRef.requestedCustomerRef || '').trim();

            if (sameLicense && sameResellerId && sameResellerCode && sameReason && sameCustomerRef) {
              return {
                ok: true,
                status: 200,
                payload: {
                  ok: true,
                  idempotentReplay: true,
                  renewal: existingRef,
                  licenseCode: existingRef.licenseCode,
                  customerId:
                    existingRef.customerId ||
                    deriveCustomerIdFromLicenseCode(existingRef.licenseCode),
                  workspaceGeneration: normalizeWorkspaceGeneration(
                    existingRef.workspaceGeneration
                  ),
                  workspaceCleanupState:
                    existingRef.workspaceCleanupState || 'active_or_retained',
                  customerRef: existingRef.customerRef,
                  resellerOwnerId: existingRef.resellerOwnerId,
                  resellerOwnerCode: existingRef.resellerOwnerCode || null,
                  previousExpiresAt: existingRef.previousExpiresAt ?? null,
                  expiresAt: existingRef.newExpiresAt,
                  newExpiresAt: existingRef.newExpiresAt,
                  retentionDeadline:
                    existingRef.retentionDeadline ||
                    computeRetentionDeadlineIso(existingRef.newExpiresAt),
                  renewalMode: existingRef.renewalMode,
                  renewalRef: existingRef.renewalRef,
                  renewedAt: existingRef.renewedAt,
                  actor: existingRef.actor,
                  reason: existingRef.reason,
                  perCustomerFee: 0,
                  renewalFeeToReseller: 0,
                  wholesalePrice: 0,
                  platformCommissionRate: 0,
                  revenueDeductionRate: 0,
                  creditDeducted: 0,
                  billedToReseller: false,
                  pricingAuthority: 'RESELLER',
                  message: `Referensi perpanjangan ${cleanRenewalRef} sudah pernah diproses untuk ${existingRef.licenseCode} (idempotent replay — tidak ada penambahan masa aktif ganda).`,
                },
              };
            }

            return {
              ok: false,
              status: 409,
              payload: {
                ok: false,
                conflict: true,
                reason: 'RENEWAL_REF_CONFLICT',
                renewalRef: cleanRenewalRef,
                message: `Konflik referensi perpanjangan ${cleanRenewalRef}: referensi ini sudah tercatat dengan payload berbeda dan ditolak untuk mencegah mutasi ganda atau tidak sah.`,
              },
            };
          }

          const currentRegistry = await getRegistryFromRedis();
          const existingSeat = await getSeatRecordFromRedis(cleanCode);
          const regItem = currentRegistry.find((l) => l.code === cleanCode && !l.deleted);

          if (
            (await isLicenseRevokedInRedis(cleanCode)) ||
            existingSeat?.revoked ||
            existingSeat?.lifecycleState === 'revoked'
          ) {
            return {
              ok: false,
              status: 403,
              payload: {
                ok: false,
                reason: 'LICENSE_REVOKED',
                message: 'Lisensi pelanggan telah dicabut dan tidak dapat diperpanjang.',
              },
            };
          }

          const targetPrefix = extractLicensePlanPrefix(cleanCode);
          const isResellerTarget = Boolean(
            targetPrefix === 'RS26' ||
              existingSeat?.resellerRights ||
              regItem?.resellerRights ||
              existingSeat?.entitlementType === 'reseller_entitlement' ||
              existingSeat?.planType === 'reseller' ||
              regItem?.planType === 'reseller'
          );
          if (isResellerTarget) {
            return {
              ok: false,
              status: 400,
              payload: {
                ok: false,
                reason: 'RESELLER_NO_RENEWAL_REQUIRED',
                message:
                  'Paket AsesMerdeka Reseller berlaku satu kali bayar (Rp999.000) dan tidak memerlukan perpanjangan.',
              },
            };
          }

          if (!existingSeat && !regItem) {
            return {
              ok: false,
              status: 404,
              payload: {
                ok: false,
                reason: 'CUSTOMER_LICENSE_NOT_FOUND',
                message: `Lisensi pelanggan ${cleanCode} tidak ditemukan pada server.`,
              },
            };
          }

          const isCustomerTarget = Boolean(
            targetPrefix === 'RC26' ||
              existingSeat?.entitlementType === 'reseller_customer' ||
              existingSeat?.planType === 'reseller_customer' ||
              regItem?.entitlementType === 'reseller_customer' ||
              regItem?.planType === 'reseller_customer'
          );
          if (!isCustomerTarget) {
            return {
              ok: false,
              status: 400,
              payload: {
                ok: false,
                reason: 'NOT_A_RESELLER_CUSTOMER_LICENSE',
                message: `Lisensi ${cleanCode} bukan lisensi pelanggan reseller.`,
              },
            };
          }

          const ownerResellerId = String(
            existingSeat?.resellerOwnerId || regItem?.resellerOwnerId || ''
          )
            .trim()
            .toUpperCase();
          const ownerResellerCode = normalizeLicenseCode(
            existingSeat?.resellerOwnerCode || regItem?.resellerOwnerCode || ''
          );
          if (!ownerResellerId) {
            return {
              ok: false,
              status: 403,
              payload: {
                ok: false,
                reason: 'CUSTOMER_LICENSE_INVALID_OWNER',
                message: 'Catatan pemilik reseller untuk kode pelanggan ini tidak ditemukan.',
              },
            };
          }

          if (
            (claimedResellerId && claimedResellerId !== ownerResellerId) ||
            (claimedResellerCode && ownerResellerCode && claimedResellerCode !== ownerResellerCode)
          ) {
            return {
              ok: false,
              status: 403,
              payload: {
                ok: false,
                reason: 'RESELLER_OWNERSHIP_MISMATCH',
                message:
                  'Referensi reseller tidak sesuai dengan pemilik resmi lisensi pelanggan di server.',
              },
            };
          }

          // SELALU gunakan jam server UTC saat renewal berhasil sebagai sumber kebenaran;
          // abaikan jam/expiresAt dari klien dan jangan menambahkan ke previousExpiresAt.
          const nowMs = Date.now();
          const nowIso = new Date(nowMs).toISOString();
          const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;
          const previousExpiresAt = existingSeat?.expiresAt ?? regItem?.expiresAt ?? null;
          const prevExpiryMs =
            typeof previousExpiresAt === 'string' && previousExpiresAt.trim()
              ? Date.parse(previousExpiresAt)
              : NaN;
          const isBeforeExpiry = !Number.isNaN(prevExpiryMs) && prevExpiryMs > nowMs;
          const newExpiresAt = new Date(nowMs + ONE_YEAR_MS).toISOString();
          const renewalMode = isBeforeExpiry ? 'before_expiry' : 'after_expiry';

          const resolvedCustomerRef =
            requestedCustomerRef || String(regItem?.label || cleanCode).trim();
          const genTransition = computeRenewalGenerationTransition(existingSeat);
          const customerId =
            existingSeat?.customerId || deriveCustomerIdFromLicenseCode(cleanCode);
          const retentionDeadline = computeRetentionDeadlineIso(newExpiresAt);

          const auditEntry = {
            renewalRef: cleanRenewalRef,
            licenseCode: cleanCode,
            customerId,
            workspaceGeneration: genTransition.workspaceGeneration,
            workspaceCleanupState: genTransition.workspaceCleanupState,
            retentionDeadline,
            customerRef: resolvedCustomerRef,
            requestedCustomerRef,
            resellerOwnerId: ownerResellerId,
            resellerOwnerCode: ownerResellerCode || null,
            previousExpiresAt,
            newExpiresAt,
            renewalMode,
            renewedAt: nowIso,
            actor,
            reason: cleanReason,
            validityDaysAdded: 365,
            perCustomerFee: 0,
            renewalFeeToReseller: 0,
            wholesalePrice: 0,
            platformCommissionRate: 0,
            revenueDeductionRate: 0,
            creditDeducted: 0,
            billedToReseller: false,
            pricingAuthority: 'RESELLER',
            fenceToken,
          };

          const existingHistory = Array.isArray(existingSeat?.renewalHistory)
            ? [...existingSeat.renewalHistory]
            : Array.isArray(regItem?.renewalHistory)
            ? [...regItem.renewalHistory]
            : [];
          const nextRenewalHistory = [...existingHistory, auditEntry];

          const existingDevices = Array.isArray(existingSeat?.devices) ? existingSeat.devices : [];
          const usedSeats = existingSeat
            ? getEffectiveUsedSeatCount(existingSeat)
            : existingDevices.length;
          const nextLifecycle = usedSeats > 0 ? 'active' : 'paid';
          const licenseEnv = isStagingLicenseCode(cleanCode)
            ? 'staging'
            : existingSeat?.environment || regItem?.environment || 'production';

          const nextSeat = {
            ...(existingSeat || {}),
            licenseCode: cleanCode,
            customerId,
            workspaceGeneration: genTransition.workspaceGeneration,
            workspaceCleanupState: genTransition.workspaceCleanupState,
            planType: 'reseller_customer',
            tier: existingSeat?.tier || regItem?.tier || 'guru',
            environment: licenseEnv,
            entitlementType: 'reseller_customer',
            resellerRights: false,
            resellerOwnerId: ownerResellerId,
            ...(ownerResellerCode ? { resellerOwnerCode: ownerResellerCode } : {}),
            maxSeats: existingSeat?.maxSeats || regItem?.maxSeats || 2,
            devices: existingDevices,
            suspended: false,
            activatedAt: existingSeat?.activatedAt ?? regItem?.activatedAt ?? null,
            expiresAt: newExpiresAt,
            explicitExpiresAt: false,
            retentionDeadline,
            renewedAt: nowIso,
            lifecycleState: nextLifecycle,
            renewalHistory: nextRenewalHistory,
            perCustomerFee: 0,
            renewalFeeToReseller: 0,
            wholesalePrice: 0,
            platformCommissionRate: 0,
            revenueDeductionRate: 0,
            creditDeducted: 0,
            billedToReseller: false,
            pricingAuthority: 'RESELLER',
            updatedAt: nowIso,
          };

          const seatLockKey =
            (Array.isArray(lockKeys)
              ? lockKeys.find((k) => String(k).endsWith(`:SEAT:${cleanCode}`))
              : null) || lockKeys?.[0];
          const nextFenceToken = Math.max(fenceToken || 0, Number(existingSeat?.fenceToken) || 0);
          nextSeat.fenceToken = nextFenceToken;

          await saveSeatRecordToRedis(cleanCode, nextSeat, {
            lockKey: seatLockKey,
            ownerToken,
            expectedFenceToken: nextFenceToken,
          });
          if (regItem) {
            regItem.customerId = customerId;
            regItem.workspaceGeneration = genTransition.workspaceGeneration;
            regItem.workspaceCleanupState = genTransition.workspaceCleanupState;
            regItem.expiresAt = newExpiresAt;
            regItem.retentionDeadline = retentionDeadline;
            regItem.renewedAt = nowIso;
            regItem.lifecycleState = nextLifecycle;
            regItem.renewalHistory = nextRenewalHistory;
            regItem.updatedAt = nowIso;
            await upsertRegistryEntryAtomic(regItem);
          }

          await saveCustomerRenewalRefRecord(cleanRenewalRef, auditEntry, {
            lockKey: seatLockKey,
            ownerToken,
            expectedFenceToken: nextFenceToken,
          });

          return {
            ok: true,
            status: 200,
            payload: {
              ok: true,
              idempotentReplay: false,
              renewal: auditEntry,
              licenseCode: cleanCode,
              customerId,
              workspaceGeneration: genTransition.workspaceGeneration,
              workspaceCleanupState: genTransition.workspaceCleanupState,
              reactivatedAfterCleanup: genTransition.reactivatedAfterCleanup,
              customerRef: resolvedCustomerRef,
              resellerOwnerId: ownerResellerId,
              resellerOwnerCode: ownerResellerCode || null,
              previousExpiresAt,
              expiresAt: newExpiresAt,
              newExpiresAt,
              retentionDeadline,
              renewalMode,
              renewalRef: cleanRenewalRef,
              renewedAt: nowIso,
              actor,
              reason: cleanReason,
              lifecycleState: nextLifecycle,
              renewalHistory: nextRenewalHistory,
              perCustomerFee: 0,
              renewalFeeToReseller: 0,
              wholesalePrice: 0,
              platformCommissionRate: 0,
              revenueDeductionRate: 0,
              creditDeducted: 0,
              billedToReseller: false,
              pricingAuthority: 'RESELLER',
              message: `Masa berlaku pelanggan ${cleanCode} diperpanjang 365 hari mulai waktu server perpanjangan (${nowIso}) hingga ${newExpiresAt} (Rp0 biaya ke reseller).`,
            },
          };
        },
        { fenceNamespace: `SEAT:${cleanCode}` }
      );
    }

    // 3. Action: create_license
    if (action === 'create_license') {
      const envCheck = validateMintEnvironmentContext();
      if (!envCheck.ok) {
        return res.status(envCheck.status).json(envCheck.payload);
      }
      const { useStagingFormat } = envCheck;

      const planType = String(body.planType || 'regular_annual').trim().toLowerCase();
      const label = String(body.label || '').trim() || 'Umum';
      const count = Math.max(1, Math.min(100, Number(body.count) || 1));
      const customMaxSeats =
        Number(body.customMaxSeats) > 0 ? Math.round(Number(body.customMaxSeats)) : null;
      const expiresAt =
        typeof body.expiresAt === 'string' && body.expiresAt.trim() ? body.expiresAt.trim() : null;

      if (planType === 'reseller' || planType === 'reseller_one_time') {
        const resResult = await activateResellerEntitlementServer({
          label,
          paymentRef: body.paymentRef,
          verificationNote: body.verificationNote,
          verifiedAmount: body.verifiedAmount,
          customMaxSeats,
          useStagingFormat,
        });
        return res.status(resResult.status).json(resResult.payload);
      }

      if (planType === 'reseller_customer') {
        const custResult = await provisionResellerCustomerServer({
          resellerCode: body.resellerCode,
          resellerId: body.resellerId,
          label,
          count,
          customMaxSeats,
          expiresAt,
          useStagingFormat,
        });
        return res.status(custResult.status).json(custResult.payload);
      }

      let prefix = 'GM26';
      let tier = 'guru';
      let defaultMaxSeats = 2;
      let entitlementType = 'legacy';
      let effectiveExpiresAt = expiresAt;
      let renewalRequired = false;

      if (planType === 'regular_annual') {
        prefix = 'RG26';
        tier = 'guru';
        defaultMaxSeats = 2;
        entitlementType = 'regular_annual';
        renewalRequired = true;
        // Kebijakan 365 hari: masa aktif dimulai saat perangkat pertama diaktivasi, kecuali admin menentukan eksplisit.
        effectiveExpiresAt = expiresAt || null;
      } else if (planType === 'solo') {
        prefix = 'SL26';
        tier = 'guru';
        defaultMaxSeats = 1;
      } else if (planType === 'sekolah') {
        prefix = 'SK26';
        tier = 'sekolah';
        defaultMaxSeats = 25;
      } else if (planType === 'pro') {
        prefix = 'GP26';
        tier = 'pro';
        defaultMaxSeats = 2;
      } else if (planType === 'sekolah_pro') {
        prefix = 'SP26';
        tier = 'sekolah_pro';
        defaultMaxSeats = 25;
      } else {
        // individu / legacy default
        prefix = 'GM26';
        tier = 'guru';
        defaultMaxSeats = 2;
      }

      const finalMaxSeats = customMaxSeats || defaultMaxSeats;
      const nowIso = new Date().toISOString();
      const created = [];

      for (let i = 0; i < count; i++) {
        const entropy =
          crypto.randomBytes(4).toString('hex').toUpperCase() + String(i).padStart(2, '0');
        const code = useStagingFormat
          ? generateStagingLicenseCode(prefix, entropy)
          : generateOfficialLicenseCode(prefix, entropy);
        const licenseEnv = isStagingLicenseCode(code) ? 'staging' : 'production';

        const licenseItem = {
          code,
          label,
          planType,
          tier,
          environment: licenseEnv,
          entitlementType,
          resellerRights: false,
          renewalRequired,
          maxSeats: finalMaxSeats,
          createdAt: nowIso,
          updatedAt: nowIso,
          usedSeats: 0,
          devices: [],
          status: 'belum_aktif',
          lifecycleState: 'paid',
          activatedAt: null,
          expiresAt: effectiveExpiresAt ?? null,
          explicitExpiresAt: Boolean(expiresAt),
        };

        // Simpan catatan kursi awal ke asesmerdeka:seats:v1:<CODE>
        await saveSeatRecordToRedis(code, {
          licenseCode: code,
          customerId: deriveCustomerIdFromLicenseCode(code),
          workspaceGeneration: 1,
          workspaceCleanupState: 'active_or_retained',
          planType,
          tier,
          environment: licenseEnv,
          entitlementType,
          resellerRights: false,
          renewalRequired,
          maxSeats: finalMaxSeats,
          devices: [],
          lifecycleState: 'paid',
          activatedAt: null,
          expiresAt: effectiveExpiresAt ?? null,
          explicitExpiresAt: Boolean(expiresAt),
          updatedAt: nowIso,
        });

        created.push(licenseItem);
        await upsertRegistryEntryAtomic(licenseItem);
      }

      return res.status(200).json({
        ok: true,
        created,
      });
    }

    // 3B. Action: activate_reseller — Verifikasi pembayaran Rp999.000 & aktivasi idempoten hak reseller
    if (action === 'activate_reseller') {
      const paymentRef = String(body.paymentRef || body.transactionId || body.orderId || '').trim();
      if (!paymentRef) {
        return res.status(400).json({
          ok: false,
          reason: 'PAYMENT_REF_REQUIRED',
          message: 'Referensi bukti pembayaran (paymentRef) wajib disertakan untuk aktivasi reseller.',
        });
      }
      const envCheck = validateMintEnvironmentContext();
      if (!envCheck.ok) {
        return res.status(envCheck.status).json(envCheck.payload);
      }
      const resResult = await activateResellerEntitlementServer({
        label: String(body.label || '').trim() || 'Mitra Reseller',
        paymentRef,
        verificationNote: body.verificationNote,
        verifiedAmount: body.verifiedAmount,
        customMaxSeats: Number(body.customMaxSeats) > 0 ? Math.round(Number(body.customMaxSeats)) : null,
        useStagingFormat: envCheck.useStagingFormat,
      });
      return res.status(resResult.status).json(resResult.payload);
    }

    // 3C. Action: provision_reseller_customer — Terbitkan akses pelanggan reseller (tanpa biaya/kuota berbayar)
    if (action === 'provision_reseller_customer') {
      const envCheck = validateMintEnvironmentContext();
      if (!envCheck.ok) {
        return res.status(envCheck.status).json(envCheck.payload);
      }
      const custResult = await provisionResellerCustomerServer({
        resellerCode: body.resellerCode,
        resellerId: body.resellerId,
        label: String(body.label || '').trim() || 'Pelanggan Reseller',
        count: Math.max(1, Math.min(100, Number(body.count) || 1)),
        customMaxSeats: Number(body.customMaxSeats) > 0 ? Math.round(Number(body.customMaxSeats)) : null,
        expiresAt:
          typeof body.expiresAt === 'string' && body.expiresAt.trim() ? body.expiresAt.trim() : null,
        useStagingFormat: envCheck.useStagingFormat,
      });
      return res.status(custResult.status).json(custResult.payload);
    }

    // 3D. Action: renew_reseller_customer — Admin-assisted perpanjangan 365 hari pelanggan reseller (idempoten & server clock)
    if (action === 'renew_reseller_customer') {
      const renewCustRes = await renewResellerCustomerServer(body);
      return res.status(renewCustRes.status).json(renewCustRes.payload);
    }

    // 4. Action: reset_license_seats
    if (action === 'reset_license_seats') {
      const rawCode = String(body.licenseCode || '').trim();
      if (!rawCode) {
        return res.status(400).json({
          ok: false,
          message: 'Parameter licenseCode wajib disertakan.',
        });
      }

      const cleanCode = normalizeLicenseCode(rawCode);
      const existingSeat = await getSeatRecordFromRedis(cleanCode);
      const envCheck = validateLicenseEnvironmentBoundary(cleanCode, existingSeat);
      if (!envCheck.allowed) {
        return res.status(envCheck.status || 403).json({
          ok: false,
          errorCode: envCheck.reason,
          forbiddenEnvironment: true,
          message: envCheck.message,
        });
      }

      const currentRegistry = await getRegistryFromRedis();
      const regItem = currentRegistry.find((l) => l.code === cleanCode);

      const maxSeats = existingSeat?.maxSeats || regItem?.maxSeats || 2;
      const nowIso = new Date().toISOString();
      const licenseEnv = isStagingLicenseCode(cleanCode)
        ? 'staging'
        : existingSeat?.environment || regItem?.environment || 'production';

      await saveSeatRecordToRedis(cleanCode, {
        ...(existingSeat || {}),
        licenseCode: cleanCode,
        environment: licenseEnv,
        maxSeats,
        devices: [],
        ...(existingSeat?.teacherSeats ? { teacherSeats: {} } : {}),
        usedSeats: 0,
        lifecycleState: 'paid',
        updatedAt: nowIso,
      });

      if (regItem) {
        regItem.updatedAt = nowIso;
        regItem.devices = [];
        regItem.usedSeats = 0;
        if (regItem.teacherSeats) regItem.teacherSeats = {};
        regItem.status = 'belum_aktif';
        regItem.lifecycleState = 'paid';
        await upsertRegistryEntryAtomic(regItem);
      }

      return res.status(200).json({
        ok: true,
        message: 'Kunci perangkat berhasil di-reset.',
      });
    }

    // 4B. Actions per Kursi Guru Sekolah: disable_teacher_seat, enable_teacher_seat, reset_teacher_devices
    if (
      action === 'disable_teacher_seat' ||
      action === 'enable_teacher_seat' ||
      action === 'reset_teacher_devices'
    ) {
      const rawCode = String(body.licenseCode || '').trim();
      const rawTeacherKey = String(body.teacherKey || body.teacherPin || '').trim();
      if (!rawCode || !rawTeacherKey) {
        return res.status(400).json({
          ok: false,
          message: 'Parameter licenseCode dan teacherKey wajib disertakan.',
        });
      }

      const cleanCode = normalizeLicenseCode(rawCode);
      const teacherKey = normalizeTeacherKeyServer(rawTeacherKey);
      const seatRecord = await getSeatRecordFromRedis(cleanCode);
      const envCheck = validateLicenseEnvironmentBoundary(cleanCode, seatRecord);
      if (!envCheck.allowed) {
        return res.status(envCheck.status || 403).json({
          ok: false,
          errorCode: envCheck.reason,
          forbiddenEnvironment: true,
          message: envCheck.message,
        });
      }
      if (!seatRecord || !seatRecord.teacherSeats || !seatRecord.teacherSeats[teacherKey]) {
        return res.status(404).json({
          ok: false,
          message: `Kursi guru "${teacherKey}" belum terdaftar pada lisensi ${cleanCode}.`,
        });
      }

      const target = seatRecord.teacherSeats[teacherKey];
      const nowIso = new Date().toISOString();
      const maxSeats = Number(seatRecord.maxSeats) || 25;

      if (action === 'disable_teacher_seat') {
        target.status = 'disabled';
        target.disabledAt = nowIso;
        target.updatedAt = nowIso;
      } else if (action === 'enable_teacher_seat') {
        const activeCount = Object.values(seatRecord.teacherSeats).filter(
          (t) => t && t.status === 'active'
        ).length;
        if (target.status !== 'active' && activeCount >= maxSeats) {
          return res.status(409).json({
            ok: false,
            message: `Kuota ${maxSeats}/${maxSeats} kursi guru sudah penuh.`,
          });
        }
        target.status = 'active';
        target.disabledAt = undefined;
        target.updatedAt = nowIso;
      } else if (action === 'reset_teacher_devices') {
        target.devices = [];
        target.updatedAt = nowIso;
      }

      const unionDevices = getActiveTeacherDevicesUnionServer(seatRecord.teacherSeats);
      const nextUsedSeats = Object.values(seatRecord.teacherSeats).filter(
        (t) => t && t.status === 'active'
      ).length;

      seatRecord.devices = unionDevices;
      seatRecord.usedSeats = nextUsedSeats;
      seatRecord.updatedAt = nowIso;
      await saveSeatRecordToRedis(cleanCode, seatRecord);

      const currentRegistry = await getRegistryFromRedis();
      const regItem = currentRegistry.find((l) => l.code === cleanCode);
      if (regItem) {
        regItem.devices = unionDevices;
        regItem.usedSeats = nextUsedSeats;
        regItem.teacherSeats = seatRecord.teacherSeats;
        regItem.status = nextUsedSeats > 0 ? 'aktif' : 'belum_aktif';
        regItem.updatedAt = nowIso;
        await upsertRegistryEntryAtomic(regItem);
      }

      return res.status(200).json({
        ok: true,
        usedSeats: nextUsedSeats,
        maxSeats,
        teacherKey,
        message:
          action === 'disable_teacher_seat'
            ? `Kursi guru "${teacherKey}" dinonaktifkan. Kuota sekolah kini ${nextUsedSeats}/${maxSeats}.`
            : action === 'enable_teacher_seat'
            ? `Kursi guru "${teacherKey}" diaktifkan kembali (${nextUsedSeats}/${maxSeats}).`
            : `Perangkat guru "${teacherKey}" berhasil di-reset tanpa mengganggu guru lainnya.`,
      });
    }

    // 4C. Actions Lifecycle: renew_license, suspend_license, suspend_reseller, reactivate_reseller
    if (
      action === 'renew_license' ||
      action === 'suspend_license' ||
      action === 'suspend_reseller' ||
      action === 'reactivate_reseller'
    ) {
      const rawCode = String(body.licenseCode || '').trim();
      if (!rawCode) {
        return res.status(400).json({
          ok: false,
          message: 'Parameter licenseCode wajib disertakan.',
        });
      }

      const cleanCode = normalizeLicenseCode(rawCode);
      const nowIso = new Date().toISOString();
      const existingSeat = await getSeatRecordFromRedis(cleanCode);
      const envCheck = validateLicenseEnvironmentBoundary(cleanCode, existingSeat);
      if (!envCheck.allowed) {
        return res.status(envCheck.status || 403).json({
          ok: false,
          errorCode: envCheck.reason,
          forbiddenEnvironment: true,
          message: envCheck.message,
        });
      }

      const currentRegistry = await getRegistryFromRedis();
      const regItem = currentRegistry.find((l) => l.code === cleanCode);
      const licenseEnv = isStagingLicenseCode(cleanCode)
        ? 'staging'
        : existingSeat?.environment || regItem?.environment || 'production';

      const targetPrefix = extractLicensePlanPrefix(cleanCode);
      const isResellerTarget = Boolean(
        existingSeat?.resellerRights ||
          regItem?.resellerRights ||
          existingSeat?.planType === 'reseller' ||
          regItem?.planType === 'reseller' ||
          targetPrefix === 'RS26'
      );

      if (action === 'suspend_license' || action === 'suspend_reseller') {
        const cleanReason = String(body.reason || '').trim();
        if (isResellerTarget && cleanReason.length < 5) {
          return res.status(400).json({
            ok: false,
            reason: 'SUSPENSION_REASON_REQUIRED',
            message:
              'Alasan penangguhan reseller wajib diisi (minimal 5 karakter) untuk jejak audit yang sah.',
          });
        }

        const existingAudit = Array.isArray(existingSeat?.statusAuditLog)
          ? [...existingSeat.statusAuditLog]
          : Array.isArray(regItem?.statusAuditLog)
          ? [...regItem.statusAuditLog]
          : [];
        if (isResellerTarget || cleanReason) {
          existingAudit.push({
            at: nowIso,
            action: 'reseller_suspended',
            previousStatus:
              existingSeat?.resellerStatus ||
              regItem?.resellerStatus ||
              existingSeat?.lifecycleState ||
              'active',
            nextStatus: 'suspended',
            reason: cleanReason || 'Penangguhan administratif oleh Admin.',
            actor: 'admin',
          });
        }

        // Penting: Penangguhan reseller TIDAK menghapus atau menonaktifkan lisensi pelanggan existing.
        const nextSeat = {
          ...(existingSeat || {}),
          licenseCode: cleanCode,
          environment: licenseEnv,
          maxSeats: existingSeat?.maxSeats || regItem?.maxSeats || 2,
          devices: Array.isArray(existingSeat?.devices) ? existingSeat.devices : [],
          suspended: true,
          suspendedAt: nowIso,
          ...(isResellerTarget ? { resellerStatus: 'suspended' } : {}),
          ...(cleanReason ? { suspensionReason: cleanReason } : {}),
          ...(existingAudit.length > 0 ? { statusAuditLog: existingAudit } : {}),
          lifecycleState: 'suspended',
          updatedAt: nowIso,
        };
        await saveSeatRecordToRedis(cleanCode, nextSeat);
        if (regItem) {
          regItem.lifecycleState = 'suspended';
          regItem.suspendedAt = nowIso;
          if (isResellerTarget) regItem.resellerStatus = 'suspended';
          if (cleanReason) regItem.suspensionReason = cleanReason;
          if (existingAudit.length > 0) regItem.statusAuditLog = existingAudit;
          regItem.updatedAt = nowIso;
          await upsertRegistryEntryAtomic(regItem);
        }
        return res.status(200).json({
          ok: true,
          lifecycleState: 'suspended',
          ...(isResellerTarget ? { resellerStatus: 'suspended' } : {}),
          ...(cleanReason ? { suspensionReason: cleanReason } : {}),
          ...(existingAudit.length > 0 ? { statusAuditLog: existingAudit } : {}),
          message: isResellerTarget
            ? `Akun Reseller ${cleanCode} ditangguhkan dengan alasan "${cleanReason}". Pelanggan reseller yang sudah aktif tetap dipertahankan.`
            : `Lisensi ${cleanCode} berhasil ditangguhkan sementara (data akademik pengguna tetap aman).`,
        });
      }

      if (action === 'reactivate_reseller') {
        if (!isResellerTarget) {
          return res.status(400).json({
            ok: false,
            reason: 'NOT_A_RESELLER_LICENSE',
            message: 'Aksi reactivate_reseller hanya berlaku untuk akun AsesMerdeka Reseller.',
          });
        }
        const cleanReason = String(body.reason || '').trim();
        if (cleanReason.length < 3) {
          return res.status(400).json({
            ok: false,
            reason: 'REACTIVATION_REASON_REQUIRED',
            message: 'Alasan pengaktifan kembali reseller wajib diisi (minimal 3 karakter).',
          });
        }

        const existingDevices = Array.isArray(existingSeat?.devices) ? existingSeat.devices : [];
        const usedSeats = existingSeat
          ? getEffectiveUsedSeatCount(existingSeat)
          : existingDevices.length;
        const nextLifecycle = usedSeats > 0 ? 'active' : 'paid';
        const existingAudit = Array.isArray(existingSeat?.statusAuditLog)
          ? [...existingSeat.statusAuditLog]
          : Array.isArray(regItem?.statusAuditLog)
          ? [...regItem.statusAuditLog]
          : [];
        existingAudit.push({
          at: nowIso,
          action: 'reseller_reactivated',
          previousStatus:
            existingSeat?.resellerStatus || regItem?.resellerStatus || 'suspended',
          nextStatus: 'active',
          reason: cleanReason,
          actor: 'admin',
        });

        const nextSeat = {
          ...(existingSeat || {}),
          licenseCode: cleanCode,
          environment: licenseEnv,
          maxSeats: existingSeat?.maxSeats || regItem?.maxSeats || 2,
          devices: existingDevices,
          suspended: false,
          suspensionReason: null,
          resellerStatus: 'active',
          statusAuditLog: existingAudit,
          lifecycleState: nextLifecycle,
          updatedAt: nowIso,
        };
        await saveSeatRecordToRedis(cleanCode, nextSeat);
        if (regItem) {
          regItem.lifecycleState = nextLifecycle;
          regItem.resellerStatus = 'active';
          regItem.suspensionReason = null;
          regItem.statusAuditLog = existingAudit;
          regItem.updatedAt = nowIso;
          await upsertRegistryEntryAtomic(regItem);
        }
        return res.status(200).json({
          ok: true,
          lifecycleState: nextLifecycle,
          resellerStatus: 'active',
          statusAuditLog: existingAudit,
          message: `Hak Reseller ${cleanCode} telah diaktifkan kembali.`,
        });
      }

      // renew_license
      if (isResellerTarget) {
        return res.status(400).json({
          ok: false,
          reason: 'RESELLER_NO_RENEWAL_REQUIRED',
          message:
            'Paket AsesMerdeka Reseller berlaku satu kali bayar (Rp999.000) dan tidak memerlukan perpanjangan berbayar.',
        });
      }

      const isResellerCustomerTarget = Boolean(
        targetPrefix === 'RC26' ||
          existingSeat?.entitlementType === 'reseller_customer' ||
          existingSeat?.planType === 'reseller_customer' ||
          regItem?.entitlementType === 'reseller_customer' ||
          regItem?.planType === 'reseller_customer'
      );
      if (isResellerCustomerTarget) {
        const delegatedCustRenew = await renewResellerCustomerServer(body);
        return res.status(delegatedCustRenew.status).json(delegatedCustRenew.payload);
      }

      const cleanRenewalRef = String(body.renewalRef || '').trim().toUpperCase();
      const rawReason = typeof body.reason === 'string' ? body.reason.trim() : '';
      const cleanReason = rawReason || 'Admin direct renewal';
      const requestedCustomerRef = String(body.customerRef || '').trim();
      const actor = String(body.adminActor || body.actor || 'admin').trim() || 'admin';
      const lockNames = cleanRenewalRef
        ? [`customer_renew:${cleanRenewalRef}`, `seat:${cleanCode}`]
        : [`seat:${cleanCode}`];

      const renewResult = await withDistributedLock(lockNames, async ({ lockKeys, ownerToken, fenceToken }) => {
        if (cleanRenewalRef) {
          const existingRef = await getCustomerRenewalRefRecord(cleanRenewalRef);
          if (existingRef) {
            const sameLicense = existingRef.licenseCode === cleanCode;
            const sameChannel = !existingRef.resellerOwnerId;
            const sameReason = cleanReason === String(existingRef.reason || '').trim();
            const sameCustomerRef =
              requestedCustomerRef === String(existingRef.requestedCustomerRef || '').trim();

            if (sameLicense && sameChannel && sameReason && sameCustomerRef) {
              return {
                status: 200,
                payload: {
                  ok: true,
                  idempotentReplay: true,
                  renewal: existingRef,
                  licenseCode: existingRef.licenseCode,
                  customerId:
                    existingRef.customerId ||
                    deriveCustomerIdFromLicenseCode(existingRef.licenseCode),
                  workspaceGeneration: normalizeWorkspaceGeneration(
                    existingRef.workspaceGeneration
                  ),
                  workspaceCleanupState:
                    existingRef.workspaceCleanupState || 'active_or_retained',
                  previousExpiresAt: existingRef.previousExpiresAt ?? null,
                  expiresAt: existingRef.newExpiresAt,
                  newExpiresAt: existingRef.newExpiresAt,
                  retentionDeadline:
                    existingRef.retentionDeadline ||
                    computeRetentionDeadlineIso(existingRef.newExpiresAt),
                  renewalMode: existingRef.renewalMode,
                  renewalRef: existingRef.renewalRef,
                  renewedAt: existingRef.renewedAt,
                  actor: existingRef.actor,
                  reason: existingRef.reason,
                  message: `Referensi perpanjangan ${cleanRenewalRef} sudah pernah diproses untuk ${existingRef.licenseCode} (idempotent replay — tidak ada penambahan masa aktif ganda).`,
                },
              };
            }

            return {
              status: 409,
              payload: {
                ok: false,
                conflict: true,
                reason: 'RENEWAL_REF_CONFLICT',
                renewalRef: cleanRenewalRef,
                message: `Konflik referensi perpanjangan ${cleanRenewalRef}: referensi ini sudah tercatat dengan payload berbeda.`,
              },
            };
          }
        }

        const freshRegistry = await getRegistryFromRedis();
        const freshSeat = await getSeatRecordFromRedis(cleanCode);
        const freshRegItem = freshRegistry.find((l) => l.code === cleanCode);

        if (
          (await isLicenseRevokedInRedis(cleanCode)) ||
          freshSeat?.revoked ||
          freshSeat?.lifecycleState === 'revoked'
        ) {
          return {
            status: 403,
            payload: {
              ok: false,
              reason: 'LICENSE_REVOKED',
              message: 'Lisensi pelanggan telah dicabut dan tidak dapat diperpanjang.',
            },
          };
        }

        const freshEnv = isStagingLicenseCode(cleanCode)
          ? 'staging'
          : freshSeat?.environment || freshRegItem?.environment || 'production';

        const renewalNowMs = Date.now();
        const renewalNowIso = new Date(renewalNowMs).toISOString();
        const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;
        const previousExpiresAt = freshSeat?.expiresAt ?? freshRegItem?.expiresAt ?? null;
        const prevExpiryMs =
          typeof previousExpiresAt === 'string' && previousExpiresAt.trim()
            ? Date.parse(previousExpiresAt)
            : NaN;
        const isBeforeExpiry = !Number.isNaN(prevExpiryMs) && prevExpiryMs > renewalNowMs;
        const renewalMode = isBeforeExpiry ? 'before_expiry' : 'after_expiry';

        // Kebijakan terbaru: seluruh lisensi berjangka (RG26 maupun legacy) selalu dihitung dari timestamp server UTC saat renewal.
        const newExpiresAt = new Date(renewalNowMs + ONE_YEAR_MS).toISOString();

        const genTransition = computeRenewalGenerationTransition(freshSeat);
        const customerId =
          freshSeat?.customerId || deriveCustomerIdFromLicenseCode(cleanCode);
        const retentionDeadline = computeRetentionDeadlineIso(newExpiresAt);
        const existingDevices = Array.isArray(freshSeat?.devices) ? freshSeat.devices : [];
        const usedSeats = freshSeat ? getEffectiveUsedSeatCount(freshSeat) : existingDevices.length;
        const nextLifecycle = usedSeats > 0 ? 'active' : 'paid';

        const existingHistory = Array.isArray(freshSeat?.renewalHistory)
          ? [...freshSeat.renewalHistory]
          : Array.isArray(freshRegItem?.renewalHistory)
          ? [...freshRegItem.renewalHistory]
          : [];
        const resolvedRef = cleanRenewalRef || `DIRECT-${cleanCode}-${renewalNowMs}`;
        const auditEntry = {
          renewalRef: resolvedRef,
          licenseCode: cleanCode,
          customerId,
          workspaceGeneration: genTransition.workspaceGeneration,
          workspaceCleanupState: genTransition.workspaceCleanupState,
          retentionDeadline,
          customerRef: requestedCustomerRef || String(freshRegItem?.label || cleanCode).trim(),
          requestedCustomerRef,
          resellerOwnerId: null,
          resellerOwnerCode: null,
          previousExpiresAt,
          newExpiresAt,
          renewalMode,
          renewedAt: renewalNowIso,
          actor,
          reason: cleanReason,
          validityDaysAdded: 365,
          fenceToken,
        };
        const nextRenewalHistory = [...existingHistory, auditEntry];

        const seatLockKey =
          (Array.isArray(lockKeys)
            ? lockKeys.find((k) => String(k).endsWith(`:SEAT:${cleanCode}`))
            : null) || lockKeys?.[0];
        const nextFenceToken = Math.max(fenceToken || 0, Number(freshSeat?.fenceToken) || 0);

        const nextSeat = {
          ...(freshSeat || {}),
          licenseCode: cleanCode,
          customerId,
          workspaceGeneration: genTransition.workspaceGeneration,
          workspaceCleanupState: genTransition.workspaceCleanupState,
          environment: freshEnv,
          maxSeats: freshSeat?.maxSeats || freshRegItem?.maxSeats || 2,
          devices: existingDevices,
          suspended: false,
          expiresAt: newExpiresAt,
          explicitExpiresAt: false,
          retentionDeadline,
          renewedAt: renewalNowIso,
          lifecycleState: nextLifecycle,
          renewalHistory: nextRenewalHistory,
          fenceToken: nextFenceToken,
          updatedAt: renewalNowIso,
        };
        await saveSeatRecordToRedis(cleanCode, nextSeat, {
          lockKey: seatLockKey,
          ownerToken,
          expectedFenceToken: nextFenceToken,
        });
        if (freshRegItem) {
          freshRegItem.customerId = customerId;
          freshRegItem.workspaceGeneration = genTransition.workspaceGeneration;
          freshRegItem.workspaceCleanupState = genTransition.workspaceCleanupState;
          freshRegItem.expiresAt = newExpiresAt;
          freshRegItem.retentionDeadline = retentionDeadline;
          freshRegItem.renewedAt = renewalNowIso;
          freshRegItem.lifecycleState = nextLifecycle;
          freshRegItem.renewalHistory = nextRenewalHistory;
          freshRegItem.updatedAt = renewalNowIso;
          await upsertRegistryEntryAtomic(freshRegItem);
        }

        if (cleanRenewalRef && auditEntry) {
          await saveCustomerRenewalRefRecord(cleanRenewalRef, auditEntry, {
            lockKey: seatLockKey,
            ownerToken,
            expectedFenceToken: nextFenceToken,
          });
        }

        return {
          status: 200,
          payload: {
            ok: true,
            idempotentReplay: false,
            customerId,
            workspaceGeneration: genTransition.workspaceGeneration,
            workspaceCleanupState: genTransition.workspaceCleanupState,
            reactivatedAfterCleanup: genTransition.reactivatedAfterCleanup,
            lifecycleState: nextLifecycle,
            previousExpiresAt,
            expiresAt: newExpiresAt,
            newExpiresAt,
            renewedAt: renewalNowIso,
            renewalMode,
            retentionDeadline,
            ...(cleanRenewalRef ? { renewalRef: cleanRenewalRef } : {}),
            ...(auditEntry ? { renewal: auditEntry, renewalHistory: nextRenewalHistory } : {}),
            message: `Masa berlaku lisensi ${cleanCode} berhasil diperpanjang 365 hari mulai ${renewalNowIso} hingga ${newExpiresAt}.`,
          },
        };
      }, { fenceNamespace: `SEAT:${cleanCode}` });

      return res.status(renewResult.status).json(renewResult.payload);
    }

    // 5. Action: delete_license
    if (action === 'delete_license') {
      const rawCode = String(body.licenseCode || '').trim();
      if (!rawCode) {
        return res.status(400).json({
          ok: false,
          message: 'Parameter licenseCode wajib disertakan.',
        });
      }

      const cleanCode = normalizeLicenseCode(rawCode);
      const existingSeat = await getSeatRecordFromRedis(cleanCode);
      const envCheck = validateLicenseEnvironmentBoundary(cleanCode, existingSeat);
      if (!envCheck.allowed) {
        return res.status(envCheck.status || 403).json({
          ok: false,
          errorCode: envCheck.reason,
          forbiddenEnvironment: true,
          message: envCheck.message,
        });
      }

      const deletedEnv = isStagingLicenseCode(cleanCode)
        ? 'staging'
        : existingSeat?.environment || 'production';

      // 1. Hapus data kursi di Redis
      await deleteSeatRecordFromRedis(cleanCode);

      // 2. Masukkan ke daftar hitam pencabutan lisensi terisolasi (staging vs production)
      await revokeLicenseInRedis(cleanCode);

      // 3. Hapus dari registri dan tandai terhapus agar master seeds tidak memunculkan kembali
      await upsertRegistryEntryAtomic({
        code: cleanCode,
        deleted: true,
        environment: deletedEnv,
        updatedAt: new Date().toISOString(),
      });

      return res.status(200).json({
        ok: true,
        message: 'Lisensi berhasil dihapus.',
      });
    }

    // 6. Action: run_workspace_retention_dry_run (Structurally Read-Only; Admin PIN required)
    if (action === 'run_workspace_retention_dry_run') {
      const report = await runWorkspaceRetentionDryRun({
        batchLimit: body.batchLimit,
      });
      return res.status(200).json({
        ok: true,
        ...sanitizeDryRunReportForHttp(report),
      });
    }

    // 7. Action: simulate_workspace_retention_backfill (Read-Only Simulation; Blocked on Production)
    if (action === 'simulate_workspace_retention_backfill') {
      const simulation = await simulateWorkspaceRetentionBackfill({
        maxScanLimit: body.maxScanLimit,
      });
      return res.status(200).json({
        ok: true,
        ...simulation,
      });
    }

    // 8. Action: migrate_license_registry_v2 (Default dryRun=true; Non-Destructive V1 -> V2 Partitioned Index)
    if (action === 'migrate_license_registry_v2') {
      const creds = assertRedisConfiguredForProduction(getRedisCredentials());
      const report = await migrateLegacyRegistryV1ToV2({
        creds,
        evalScriptFn: evalRedisScript,
        localStore: localLicenseRegistryStore,
        dryRun: body.dryRun !== false,
        batchLimit: body.batchLimit,
      });
      return res.status(200).json(report);
    }

    // 9. Action: run_workspace_retention_backfill_diff (Read-Only L1-L4 Diff Report)
    if (action === 'run_workspace_retention_backfill_diff') {
      const diffReport = await runWorkspaceRetentionBackfillDiff({
        maxScanLimit: body.maxScanLimit,
        maxScanIterations: body.maxScanIterations,
        candidateCodes: body.candidateCodes,
        teacherSeatMapping: body.teacherSeatMapping,
      });
      return res.status(200).json({
        ok: true,
        ...diffReport,
      });
    }

    // 10. Action: apply_workspace_retention_backfill (Non-Destructive L2 SET NX + ZADD; Blocked in Prod unless flag enabled)
    if (action === 'apply_workspace_retention_backfill') {
      const creds = assertRedisConfiguredForProduction(getRedisCredentials());
      const applyReport = await applyWorkspaceRetentionBackfill({
        creds,
        withDistributedLockFn: withDistributedLock,
        evalScriptFn: evalRedisScript,
        confirmBackfill: body.confirmBackfill === true,
        batchLimit: body.batchLimit,
        maxScanLimit: body.maxScanLimit,
        candidateCodes: body.candidateCodes,
      });
      return res.status(200).json(applyReport);
    }

    // 11. Action: list_cleanup_journals (Read-Only list of active in_progress cleanup journals)
    if (action === 'list_cleanup_journals') {
      const creds = assertRedisConfiguredForProduction(getRedisCredentials());
      if (!creds.configured) {
        return res.status(200).json({ ok: true, journals: [] });
      }
      const cleanupClient = createUpstashRedisCleanupClient({ creds, runId: 'admin_list_journals' });
      const journals = await listActiveCleanupJournals({ client: cleanupClient });
      return res.status(200).json({ ok: true, journals });
    }

    // 12. Action: resume_workspace_cleanup_journal (Respects WORKSPACE_CLEANUP_ENABLED & RISK-08 Production Gate)
    if (action === 'resume_workspace_cleanup_journal') {
      if (String(process.env.WORKSPACE_CLEANUP_ENABLED || '').trim() !== 'true') {
        return res.status(200).json({
          ok: true,
          skipped: true,
          reason: 'WORKSPACE_CLEANUP_DISABLED',
          resumedCount: 0,
        });
      }
      const creds = assertRedisConfiguredForProduction(getRedisCredentials());
      const resumeReport = await resumeIncompleteCleanupJournals({
        creds,
        batchLimit: body.batchLimit,
      });
      return res.status(200).json(resumeReport);
    }

    return res.status(400).json({
      ok: false,
      message: `Aksi '${action}' tidak dikenal.`,
    });
  } catch (error) {
    if (error instanceof RedisUnavailableError || error?.name === 'RedisUnavailableError' || error?.statusCode === 503) {
      return res.status(503).json({
        ok: false,
        redisUnavailable: true,
        reason: error?.reason || 'REDIS_UNAVAILABLE',
        message: error?.message || 'Layanan penyimpanan server sementara tidak tersedia.',
      });
    }
    if (
      error instanceof FencedWriteConflictError ||
      error instanceof LockContentionError ||
      error?.statusCode === 409
    ) {
      return res.status(409).json({
        ok: false,
        conflict: true,
        reason: error?.reason || 'CONFLICT',
        message: error?.message || 'Terjadi konflik pembaruan data. Silakan coba lagi.',
      });
    }
    if (error?.statusCode === 403 || error?.reason === 'PRODUCTION_BACKFILL_BLOCKED') {
      return res.status(403).json({
        ok: false,
        reason: error.reason || 'FORBIDDEN',
        message: error.message,
      });
    }
    return res.status(500).json({
      ok: false,
      reason: 'INTERNAL_SERVER_ERROR',
      message: 'Terjadi kesalahan internal pada server.',
    });
  }
}
