import crypto from 'node:crypto';
import {
  RETENTION_CLEANUP_DUE_REDIS_KEY,
  localRetentionCleanupDueZset,
  localWorkspaceOwnedKeysStore,
  clearLocalRetentionStores,
  deriveCustomerIdFromLicenseCode,
  normalizeWorkspaceGeneration,
  computeRetentionDeadlineIso,
  computeCleanupIndexDirective,
  applyCleanupIndexDirectiveLocal,
  syncCleanupIndexInRedis,
  registerRetentionRuntimeDefaults,
  fetchWithTimeout,
} from './_lib/workspaceRetention.js';
import {
  normalizeLynkRefId,
  normalizeEmailAddress,
  hashNormalizedEmail,
  maskEmailAddress,
  timingSafeEqualHexOrString,
  getLynkOrderRecord,
  saveLynkOrderRecord,
  getLynkClaimOtpRecord,
  saveLynkClaimOtpRecord,
  deleteLynkClaimOtpRecord,
  checkLynkClaimRateLimit,
  recordLynkClaimRateLimitAttempt,
} from './_lib/lynkidWebhook.js';
import { sendClaimOtpEmail } from './_lib/emailDelivery.js';
import {
  REGISTRY_V2_HASH_KEY,
  REGISTRY_V2_INDEX_ZSET_KEY,
  RESELLER_CUSTOMERS_IDX_PREFIX,
  LUA_UPSERT_PARTITIONED_REGISTRY_SCRIPT,
  upsertPartitionedRegistryEntry,
  getRegistryEntryByCodeFromRedis,
} from './_lib/licenseRegistryStore.js';

export {
  RETENTION_CLEANUP_DUE_REDIS_KEY,
  localRetentionCleanupDueZset,
  localWorkspaceOwnedKeysStore,
  clearLocalRetentionStores,
  REGISTRY_V2_HASH_KEY,
  REGISTRY_V2_INDEX_ZSET_KEY,
  RESELLER_CUSTOMERS_IDX_PREFIX,
  LUA_UPSERT_PARTITIONED_REGISTRY_SCRIPT,
};

/**
 * Vercel Serverless Function: /api/activate-license
 * 1. Memverifikasi Kode Lisensi Terenkripsi AsesMerdeka (ASM-XXXX-XXXX-XXXX-XXXX)
 * 2. Memverifikasi catatan kursi historis di Redis/Registry AsesMerdeka
 * 3. Mengunci Batas Maksimal Perangkat (Device Seat Lock: 2 perangkat untuk Guru Mandiri, 25 untuk Sekolah)
 *    secara terpusat di Upstash Redis agar kode TIDAK BISA dipakai di perangkat ke-3 (HP/Laptop orang lain).
 */

export class RedisUnavailableError extends Error {
  constructor(message = 'Layanan Redis penyimpanan lisensi dan pembayaran sedang tidak tersedia.', reason = 'REDIS_UNAVAILABLE') {
    super(message);
    this.name = 'RedisUnavailableError';
    this.statusCode = 503;
    this.reason = reason;
  }
}

export class LockContentionError extends Error {
  constructor(message = 'Transaksi sedang diproses oleh instance lain. Silakan coba beberapa saat lagi.', reason = 'LOCK_CONTENTION_TIMEOUT') {
    super(message);
    this.name = 'LockContentionError';
    this.statusCode = 409;
    this.reason = reason;
  }
}

export const localSeatMemoryStore = new Map();
export const localLicenseRegistryStore = [];
export const localWebhookTransactionStore = new Map();
export const localWebhookEventStore = new Map();
export const localPaymentOrderStore = new Map();
export const localMayarInvoiceIndexStore = new Map();
export const localReconcileQueueStore = new Map();
export const localWebhookAuditLog = [];
export const localResellerPaymentRefStore = new Map();
export const localCustomerRenewalRefStore = new Map();

const inProcessMutexLocks = new Map();
let localMonotonicFenceCounter = 0;

export const SERVER_PLAN_CATALOG = {
  regular_annual: {
    planId: 'regular_annual',
    planType: 'regular_annual',
    tier: 'guru',
    entitlementType: 'regular_annual',
    price: 149000,
    validityDays: 365,
    renewalRequired: true,
    resellerRights: false,
    maxSeats: 2,
    pricingAuthority: 'PLATFORM',
  },
  reseller_one_time: {
    planId: 'reseller_one_time',
    planType: 'reseller',
    tier: 'reseller',
    entitlementType: 'reseller_entitlement',
    price: 999000,
    validityDays: null,
    renewalRequired: false,
    resellerRights: true,
    monthlyFee: 0,
    perCustomerFee: 0,
    wholesalePrice: 0,
    platformCommissionRate: 0,
    revenueDeductionRate: 0,
    customerLimit: null,
    pricingAuthority: 'RESELLER',
    maxSeats: 2,
  },
};

export const LEGACY_SERVER_PLAN_CATALOG = {
  pro_individu: { planId: 'pro_individu', planType: 'individu', tier: 'guru', price: 99000, maxSeats: 2, retired: true },
  pro_sekolah: { planId: 'pro_sekolah', planType: 'sekolah', tier: 'sekolah', price: 749000, maxSeats: 25, retired: true },
  pro_ai: { planId: 'pro_ai', planType: 'pro', tier: 'pro', price: 199000, maxSeats: 2, retired: true },
  sekolah_pro: { planId: 'sekolah_pro', planType: 'sekolah_pro', tier: 'sekolah_pro', price: 1499000, maxSeats: 25, retired: true },
};

export function parseValidPaymentAmount(rawAmount) {
  if (rawAmount === null || rawAmount === undefined) return null;
  if (typeof rawAmount === 'boolean') return null;
  if (typeof rawAmount === 'string' && rawAmount.trim() === '') return null;
  if (typeof rawAmount === 'object') return null;
  const numericAmount = Number(rawAmount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) return null;
  return numericAmount;
}

globalThis.__ASESMERDEKA_SERVER_PAYMENT_AUTHORITY__ = {
  verifiedTransactions: localWebhookTransactionStore,
  webhookEvents: localWebhookEventStore,
  paymentOrders: localPaymentOrderStore,
};

const MAX_DEVICES_PER_SCHOOL_TEACHER = 2;
export const STAGING_LICENSE_FORMAT_VERSION = 'STG2';
export const STAGING_SIGNATURE_BITS = 128;
export const STAGING_SIGNATURE_HEX_LENGTH = 32;
export const REQUIRED_STAGING_GIT_BRANCH = 'staging';
export const MIN_STAGING_SIGNING_SECRET_LENGTH = 32;

const LEGACY_PLAN_PREFIXES = ['RG26', 'RS26', 'RC26', 'GM26', 'SK26', 'GP26', 'SP26', 'SL26'];
const STAGING_PLAN_SPECS = {
  RG26: {
    planType: 'regular_annual',
    tier: 'guru',
    entitlementType: 'regular_annual',
    resellerRights: false,
    maxSeats: 2,
  },
  RS26: {
    planType: 'reseller',
    tier: 'reseller',
    entitlementType: 'reseller_entitlement',
    resellerRights: true,
    maxSeats: 2,
  },
  RC26: {
    planType: 'reseller_customer',
    tier: 'guru',
    entitlementType: 'reseller_customer',
    resellerRights: false,
    maxSeats: 2,
  },
  GM26: {
    planType: 'individu',
    tier: 'guru',
    entitlementType: 'legacy',
    resellerRights: false,
    maxSeats: 2,
  },
  SK26: {
    planType: 'sekolah',
    tier: 'sekolah',
    entitlementType: 'legacy',
    resellerRights: false,
    maxSeats: 25,
  },
  GP26: {
    planType: 'individu',
    tier: 'pro',
    entitlementType: 'legacy',
    resellerRights: false,
    maxSeats: 2,
  },
  SP26: {
    planType: 'sekolah_pro',
    tier: 'sekolah_pro',
    entitlementType: 'legacy',
    resellerRights: false,
    maxSeats: 25,
  },
  SL26: {
    planType: 'individu',
    tier: 'guru',
    entitlementType: 'legacy',
    resellerRights: false,
    maxSeats: 1,
  },
};

const KNOWN_WEAK_SECRET_VALUES = new Set([
  'changeme',
  'change-me',
  'default',
  'dev-secret',
  'dev-only-secret-change-in-production',
  'staging-secret',
  'staging-secret-placeholder',
  'test-secret',
  'secret',
  'asesmerdeka_2026_master',
  '4b3a2918_key',
]);

export function timingSafeEqualStrings(aStr, bStr) {
  const rawA = String(aStr ?? '');
  const rawB = String(bStr ?? '');
  const aHash = crypto.createHash('sha256').update(rawA, 'utf8').digest();
  const bHash = crypto.createHash('sha256').update(rawB, 'utf8').digest();
  const equalDigest = crypto.timingSafeEqual(aHash, bHash);
  return equalDigest && rawA.length > 0 && rawA.length === rawB.length;
}

export function resolveLicenseRuntimeEnvironment() {
  const vercelEnv = String(process.env.VERCEL_ENV || '').trim().toLowerCase();
  const nodeEnv = String(process.env.NODE_ENV || '').trim().toLowerCase();
  if (vercelEnv === 'production') return 'production';
  if (vercelEnv === 'preview') return 'preview';
  if (vercelEnv === 'development') return 'development';
  if (vercelEnv) return 'unknown';
  if (nodeEnv === 'production') return 'production';
  const hasVercelRuntimeMarkers = Boolean(
    String(process.env.VERCEL || '').trim() ||
      String(process.env.VERCEL_URL || '').trim() ||
      String(process.env.VERCEL_REGION || '').trim()
  );
  if (hasVercelRuntimeMarkers) return 'unknown';
  return 'local';
}

export function resolveStagingGitBranch() {
  const rawBranch = String(process.env.VERCEL_GIT_COMMIT_REF || '').trim();
  return rawBranch || 'unknown';
}

export function validateStagingBranchContext(options = {}) {
  const rawRuntimeEnv =
    options.runtimeEnv !== undefined
      ? String(options.runtimeEnv || '').trim().toLowerCase()
      : resolveLicenseRuntimeEnvironment();
  const runtimeEnv = rawRuntimeEnv || 'unknown';
  const rawBranchInput =
    options.gitBranch !== undefined
      ? String(options.gitBranch || '').trim()
      : String(process.env.VERCEL_GIT_COMMIT_REF || '').trim();
  const gitBranch = rawBranchInput || 'unknown';
  const isUnverifiedBranch = !rawBranchInput || gitBranch.toLowerCase() === 'unknown';

  if (runtimeEnv === 'production') {
    return {
      allowed: false,
      status: 403,
      runtimeEnv,
      gitBranch,
      reason: 'STAGING_SIGNING_FORBIDDEN_IN_PRODUCTION',
      message: 'Operasi lisensi staging dilarang pada environment Production.',
    };
  }

  if (runtimeEnv === 'preview') {
    if (isUnverifiedBranch) {
      return {
        allowed: false,
        status: 403,
        runtimeEnv,
        gitBranch: 'unknown',
        reason: 'MISSING_STAGING_BRANCH_METADATA',
        message:
          'Operasi lisensi staging pada Vercel Preview ditolak karena metadata branch Git (VERCEL_GIT_COMMIT_REF) kosong.',
      };
    }
    if (gitBranch !== REQUIRED_STAGING_GIT_BRANCH) {
      return {
        allowed: false,
        status: 403,
        runtimeEnv,
        gitBranch,
        reason: 'STAGING_BRANCH_MISMATCH',
        message: `Operasi lisensi staging pada Preview hanya diizinkan pada branch '${REQUIRED_STAGING_GIT_BRANCH}' (terdeteksi '${gitBranch}'). Pastikan Anda membuka deployment Preview resmi dari branch 'staging'.`,
      };
    }
    return { allowed: true, runtimeEnv, gitBranch, isLocalMode: false };
  }

  if (runtimeEnv !== 'local' && runtimeEnv !== 'development') {
    return {
      allowed: false,
      status: 403,
      runtimeEnv,
      gitBranch,
      reason: 'UNVERIFIED_STAGING_RUNTIME_ENVIRONMENT',
      message: `Operasi lisensi staging ditolak (fail-closed) karena environment runtime tidak dapat diverifikasi (terdeteksi '${runtimeEnv}', branch '${gitBranch}').`,
    };
  }

  // Aturan eksplisit local development / test (tanpa fallback secret Production)
  return { allowed: true, runtimeEnv, gitBranch, isLocalMode: true };
}

export function getStagingSigningSecretConfig() {
  const secret = String(process.env.ASESMERDEKA_STAGING_LICENSE_SIGNING_SECRET || '').trim();
  if (!secret) {
    return { configured: false, reason: 'MISSING_SECRET' };
  }
  if (secret.length < MIN_STAGING_SIGNING_SECRET_LENGTH) {
    return { configured: false, reason: 'SECRET_TOO_SHORT' };
  }
  const lowerSecret = secret.toLowerCase();
  if (
    KNOWN_WEAK_SECRET_VALUES.has(lowerSecret) ||
    lowerSecret.includes('placeholder') ||
    lowerSecret.includes('change-in-production') ||
    lowerSecret.startsWith('dev-only') ||
    new Set(secret).size < 6
  ) {
    return { configured: false, reason: 'WEAK_SECRET' };
  }
  return { configured: true, secret };
}

function timingSafeHexSignatureEqual(providedHex, expectedHex) {
  const cleanProvided = String(providedHex || '').trim().toUpperCase();
  const cleanExpected = String(expectedHex || '').trim().toUpperCase();
  const expectedByteLen = STAGING_SIGNATURE_BITS / 8;

  if (
    cleanProvided.length !== STAGING_SIGNATURE_HEX_LENGTH ||
    cleanExpected.length !== STAGING_SIGNATURE_HEX_LENGTH ||
    !/^[A-F0-9]{32}$/.test(cleanProvided) ||
    !/^[A-F0-9]{32}$/.test(cleanExpected)
  ) {
    return false;
  }

  try {
    const providedBuf = Buffer.from(cleanProvided, 'hex');
    const expectedBuf = Buffer.from(cleanExpected, 'hex');
    if (providedBuf.length !== expectedByteLen || expectedBuf.length !== expectedByteLen) {
      return false;
    }
    return crypto.timingSafeEqual(providedBuf, expectedBuf);
  } catch {
    return false;
  }
}

function computeStagingLicenseHmac(
  secret,
  planPrefix,
  nonce,
  envClaim = 'staging',
  branchClaim = REQUIRED_STAGING_GIT_BRANCH
) {
  const canonicalPayload = `ASESMERDEKA:LICENSE:ENV_BOUND:V2|env=${envClaim}|branch=${branchClaim}|plan=${planPrefix}|nonce=${nonce}`;
  return crypto
    .createHmac('sha256', secret)
    .update(canonicalPayload, 'utf8')
    .digest()
    .subarray(0, STAGING_SIGNATURE_BITS / 8)
    .toString('hex')
    .toUpperCase();
}

export function isDeprecatedStagingLicenseCode(rawCode) {
  const cleanCode = normalizeLicenseCode(rawCode);
  if (!cleanCode) return false;
  const parts = cleanCode.split('-');
  return parts[0] === 'ASM' && parts[1] === 'STG1';
}

export function isStagingLicenseCode(rawCode) {
  const cleanCode = normalizeLicenseCode(rawCode);
  if (!cleanCode) return false;
  const parts = cleanCode.split('-');
  return parts[0] === 'ASM' && /^STG[A-Z0-9]*$/.test(parts[1] || '');
}

export function extractLicensePlanPrefix(rawCode) {
  const cleanCode = normalizeLicenseCode(rawCode);
  if (!cleanCode) return '';
  const parts = cleanCode.split('-');
  if (parts.length === 5 && parts[0] === 'ASM') {
    if (parts[1] === STAGING_LICENSE_FORMAT_VERSION) {
      return STAGING_PLAN_SPECS[parts[2]] ? parts[2] : '';
    }
    if (/^STG[A-Z0-9]*$/.test(parts[1] || '')) {
      return '';
    }
    return LEGACY_PLAN_PREFIXES.includes(parts[1]) ? parts[1] : '';
  }
  return '';
}

export function generateStagingLicenseCode(planPrefix = 'GM26', deterministicSeed = '', options = {}) {
  const branchCheck = validateStagingBranchContext(options);
  if (!branchCheck.allowed) {
    const err = new Error(branchCheck.message);
    err.statusCode = branchCheck.status || 403;
    err.reason = branchCheck.reason;
    throw err;
  }

  const secretCfg = getStagingSigningSecretConfig();
  if (!secretCfg.configured) {
    const err = new Error(
      'ASESMERDEKA_STAGING_LICENSE_SIGNING_SECRET wajib dikonfigurasi (min. 32 karakter) untuk menerbitkan lisensi staging.'
    );
    err.statusCode = 503;
    err.reason = 'STAGING_SIGNING_SECRET_NOT_CONFIGURED';
    throw err;
  }

  const upperPrefix = String(planPrefix || 'GM26').trim().toUpperCase();
  const cleanPlan = STAGING_PLAN_SPECS[upperPrefix] ? upperPrefix : 'GM26';
  const cleanSeed = String(deterministicSeed || '').trim().toUpperCase();
  const nonce = cleanSeed
    ? crypto
        .createHash('sha256')
        .update(`ASM_STG2_NONCE:${cleanPlan}:${cleanSeed}`)
        .digest('hex')
        .slice(0, 8)
        .toUpperCase()
    : crypto.randomBytes(4).toString('hex').toUpperCase();

  const sig = computeStagingLicenseHmac(
    secretCfg.secret,
    cleanPlan,
    nonce,
    'staging',
    REQUIRED_STAGING_GIT_BRANCH
  );
  return `ASM-${STAGING_LICENSE_FORMAT_VERSION}-${cleanPlan}-${nonce}-${sig}`;
}

export function verifyStagingLicenseCode(rawCode, options = {}) {
  const branchCheck = validateStagingBranchContext(options);
  if (!branchCheck.allowed) {
    return null;
  }

  const cleanCode = normalizeLicenseCode(rawCode);
  if (!cleanCode) return null;

  const parts = cleanCode.split('-');
  if (parts.length !== 5 || parts[0] !== 'ASM' || parts[1] !== STAGING_LICENSE_FORMAT_VERSION) {
    return null;
  }

  const planPrefix = parts[2];
  const nonce = parts[3];
  const providedSig = parts[4];
  const planSpec = STAGING_PLAN_SPECS[planPrefix];
  if (
    !planSpec ||
    !/^[A-Z0-9]{8}$/.test(nonce) ||
    providedSig.length !== STAGING_SIGNATURE_HEX_LENGTH ||
    !/^[A-F0-9]{32}$/.test(providedSig)
  ) {
    return null;
  }

  const secretCfg = getStagingSigningSecretConfig();
  if (!secretCfg.configured) {
    return null;
  }

  const expectedSig = computeStagingLicenseHmac(
    secretCfg.secret,
    planPrefix,
    nonce,
    'staging',
    REQUIRED_STAGING_GIT_BRANCH
  );
  if (!timingSafeHexSignatureEqual(providedSig, expectedSig)) {
    return null;
  }

  return {
    valid: true,
    planType: planSpec.planType,
    tier: planSpec.tier,
    entitlementType: planSpec.entitlementType || 'legacy',
    resellerRights: Boolean(planSpec.resellerRights),
    maxSeats: planSpec.maxSeats,
    prefix: planPrefix,
    environment: 'staging',
    branch: REQUIRED_STAGING_GIT_BRANCH,
    formatVersion: STAGING_LICENSE_FORMAT_VERSION,
    signatureBits: STAGING_SIGNATURE_BITS,
  };
}

export function validateLicenseEnvironmentBoundary(rawCode, seatRecord = null, options = {}) {
  const runtimeEnv = options.runtimeEnv || resolveLicenseRuntimeEnvironment();
  const cleanCode = normalizeLicenseCode(rawCode);
  const recordEnv = String(seatRecord?.environment || seatRecord?.licenseEnvironment || '')
    .trim()
    .toLowerCase();
  const codeIsStaging = isStagingLicenseCode(cleanCode);
  const codeIsDeprecatedStg1 = isDeprecatedStagingLicenseCode(cleanCode);

  if (runtimeEnv === 'production') {
    if (codeIsStaging || recordEnv === 'staging') {
      return {
        allowed: false,
        status: 403,
        reason: 'STAGING_LICENSE_FORBIDDEN_IN_PRODUCTION',
        message: 'Kode lisensi lingkungan Staging/Preview ditolak pada sistem Production.',
      };
    }
    return { allowed: true, runtimeEnv, expectedCodeEnv: 'production' };
  }

  if (runtimeEnv === 'preview') {
    const branchCheck = validateStagingBranchContext({ ...options, runtimeEnv });
    if (!branchCheck.allowed) {
      return {
        allowed: false,
        status: branchCheck.status || 403,
        runtimeEnv,
        gitBranch: branchCheck.gitBranch,
        reason: branchCheck.reason,
        message: branchCheck.message,
      };
    }

    if ((cleanCode && !codeIsStaging) || recordEnv === 'production') {
      return {
        allowed: false,
        status: 403,
        reason: 'PRODUCTION_LICENSE_FORBIDDEN_IN_PREVIEW',
        message:
          'Lingkungan Preview Staging hanya menerima kode lisensi bertanda staging (ASM-STG2-...).',
      };
    }

    if (
      codeIsDeprecatedStg1 ||
      (codeIsStaging && cleanCode.split('-')[1] !== STAGING_LICENSE_FORMAT_VERSION)
    ) {
      return {
        allowed: false,
        status: 403,
        reason: 'DEPRECATED_STG1_FORMAT_REJECTED',
        message: 'Format kode lisensi staging STG1 sudah tidak berlaku. Gunakan format ASM-STG2-....',
      };
    }

    if (!getStagingSigningSecretConfig().configured) {
      return {
        allowed: false,
        status: 503,
        reason: 'STAGING_SIGNING_SECRET_NOT_CONFIGURED',
        message:
          'ASESMERDEKA_STAGING_LICENSE_SIGNING_SECRET belum dikonfigurasi pada runtime Preview.',
      };
    }
    return {
      allowed: true,
      runtimeEnv,
      gitBranch: branchCheck.gitBranch,
      expectedCodeEnv: 'staging',
    };
  }

  if (runtimeEnv !== 'local' && runtimeEnv !== 'development') {
    const branchCheck = validateStagingBranchContext({ ...options, runtimeEnv });
    return {
      allowed: false,
      status: branchCheck.status || 403,
      runtimeEnv: branchCheck.runtimeEnv,
      gitBranch: branchCheck.gitBranch,
      reason: branchCheck.reason || 'UNVERIFIED_STAGING_RUNTIME_ENVIRONMENT',
      message: branchCheck.message,
    };
  }

  if (
    codeIsDeprecatedStg1 ||
    (codeIsStaging && cleanCode.split('-')[1] !== STAGING_LICENSE_FORMAT_VERSION)
  ) {
    return {
      allowed: false,
      status: 403,
      reason: 'DEPRECATED_STG1_FORMAT_REJECTED',
      message: 'Format kode lisensi staging STG1 sudah tidak berlaku. Gunakan format ASM-STG2-....',
    };
  }

  if (codeIsStaging && !getStagingSigningSecretConfig().configured) {
    return {
      allowed: false,
      status: 503,
      reason: 'STAGING_SIGNING_SECRET_NOT_CONFIGURED',
      message:
        'ASESMERDEKA_STAGING_LICENSE_SIGNING_SECRET wajib dikonfigurasi untuk memverifikasi kode staging.',
    };
  }

  return {
    allowed: true,
    runtimeEnv,
    expectedCodeEnv: codeIsStaging ? 'staging' : 'production',
  };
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

export function normalizeLicenseCode(raw) {
  return String(raw || '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[^A-Za-z0-9-]/g, '')
    .toUpperCase();
}

export function isLicenseExpired(expiresAt, nowMs = Date.now()) {
  if (!expiresAt || typeof expiresAt !== 'string') return false;
  const trimmed = expiresAt.trim();
  if (!trimmed) return false;
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return false;
  return parsed <= nowMs;
}

export function isSchoolLicenseCodeServer(cleanCode, maxSeats = 0, existingRecord = null) {
  if (Number(maxSeats) >= 25 || Number(existingRecord?.maxSeats) >= 25) return true;
  if (existingRecord?.planType === 'sekolah' || existingRecord?.planType === 'sekolah_pro') return true;
  const planPrefix = extractLicensePlanPrefix(cleanCode);
  if (planPrefix === 'SK26' || planPrefix === 'SP26') return true;
  return cleanCode.includes('SEKOLAH');
}

export function normalizeTeacherKeyServer(teacherPinOrId, deviceId) {
  const raw = String(teacherPinOrId || '').trim();
  if (raw) {
    const segment = raw.includes(':') ? raw.split(':')[0] : raw;
    const cleaned = segment
      .replace(/[^A-Za-z0-9_-]/g, '')
      .toUpperCase()
      .slice(0, 48);
    if (cleaned.length >= 2) {
      return cleaned;
    }
  }
  const cleanDev = String(deviceId || '').trim().toUpperCase().replace(/[^A-Za-z0-9_-]/g, '');
  return cleanDev ? `LEGACY_DEV_${cleanDev}` : 'DEFAULT_TEACHER';
}

registerRetentionRuntimeDefaults({
  localSeatStore: localSeatMemoryStore,
  getLocalRegistryList: () => localLicenseRegistryStore,
  resolveRuntimeEnvironment: resolveLicenseRuntimeEnvironment,
  isSchoolCode: isSchoolLicenseCodeServer,
  extractPlanPrefix: extractLicensePlanPrefix,
});

export function getActiveTeacherDevicesUnionServer(teacherSeats) {
  const seen = new Set();
  if (!teacherSeats || typeof teacherSeats !== 'object') return [];
  for (const key of Object.keys(teacherSeats)) {
    const entry = teacherSeats[key];
    if (entry && entry.status === 'active' && Array.isArray(entry.devices)) {
      for (const dev of entry.devices) {
        seen.add(dev);
      }
    }
  }
  return Array.from(seen);
}

export function getEffectiveUsedSeatCount(record) {
  if (!record) return 0;
  if (record.teacherSeats && typeof record.teacherSeats === 'object') {
    return Object.values(record.teacherSeats).filter((t) => t && t.status === 'active').length;
  }
  if (Array.isArray(record.devices)) {
    return record.devices.length;
  }
  return Number(record.usedSeats) || 0;
}

export function evaluateServerLifecycleState(record, revoked = false, nowMs = Date.now()) {
  if (revoked || record?.deleted || record?.revoked || record?.lifecycleState === 'revoked') {
    return 'revoked';
  }
  if (record?.paymentFailed || record?.lifecycleState === 'payment_failed') {
    return 'payment_failed';
  }
  if (record?.suspended || record?.lifecycleState === 'suspended') {
    return 'suspended';
  }
  if (isLicenseExpired(record?.expiresAt, nowMs) || record?.lifecycleState === 'expired') {
    return 'expired';
  }
  if (
    record?.lifecycleState === 'pending_reconciliation' ||
    record?.consistencyState === 'pending_reconciliation'
  ) {
    return 'pending_reconciliation';
  }
  if (
    record?.lifecycleState === 'settling' ||
    record?.consistencyState === 'settling'
  ) {
    return 'settling';
  }
  if (record?.lifecycleState === 'pending_payment') {
    return 'pending_payment';
  }
  const used = getEffectiveUsedSeatCount(record);
  if (used > 0 || record?.status === 'aktif' || record?.lifecycleState === 'active') {
    return 'active';
  }
  return 'paid';
}

export const ALLOWED_VERIFY_LIFECYCLE_STATES = new Set(['paid', 'active']);

export function hasInvalidExpirationContract(expiresAt) {
  if (expiresAt === null || expiresAt === undefined) return false;
  if (typeof expiresAt !== 'string') return true;
  const trimmed = expiresAt.trim();
  if (!trimmed) return false;
  return Number.isNaN(Date.parse(trimmed));
}

export function validateSeatRecordLifecycle(existing, options = {}) {
  if (!existing || typeof existing !== 'object') {
    return { allowed: true };
  }

  const {
    requireExplicitLifecycle = false,
    hasVerifiedPaymentAuthority = false,
    fallbackMaxSeats = 2,
    nowMs = Date.now(),
  } = options;

  const usedSeats = getEffectiveUsedSeatCount(existing);
  const maxSeats = Number(existing.maxSeats) || Number(fallbackMaxSeats) || 2;
  const rawLifecycle =
    typeof existing.lifecycleState === 'string'
      ? existing.lifecycleState.trim().toLowerCase()
      : '';
  const rawConsistency =
    typeof existing.consistencyState === 'string'
      ? existing.consistencyState.trim().toLowerCase()
      : '';

  if (existing.revoked === true || existing.deleted === true || rawLifecycle === 'revoked') {
    return {
      allowed: false,
      revoked: true,
      lifecycleState: 'revoked',
      reason: 'LICENSE_REVOKED',
      usedSeats,
      maxSeats,
      message: 'Kode lisensi ini telah dicabut atau dinonaktifkan oleh Administrator.',
    };
  }

  if (existing.suspended === true || rawLifecycle === 'suspended') {
    return {
      allowed: false,
      suspended: true,
      lifecycleState: 'suspended',
      reason: 'LICENSE_SUSPENDED',
      usedSeats,
      maxSeats,
      message: 'Kode lisensi ini sedang ditangguhkan oleh Administrator.',
    };
  }

  const isUnactivatedRegularAnnual =
    !existing.activatedAt &&
    rawLifecycle === 'paid' &&
    usedSeats === 0 &&
    existing.explicitExpiresAt === false &&
    (existing.entitlementType === 'regular_annual' || existing.planType === 'regular_annual');
  const invalidExpiration = hasInvalidExpirationContract(existing.expiresAt);
  const expiredByDate =
    !isUnactivatedRegularAnnual && !invalidExpiration && isLicenseExpired(existing.expiresAt, nowMs);
  if (rawLifecycle === 'expired' || invalidExpiration || expiredByDate) {
    return {
      allowed: false,
      expired: true,
      lifecycleState: 'expired',
      expiresAt: existing.expiresAt ?? null,
      reason: invalidExpiration ? 'INVALID_EXPIRATION_METADATA' : 'LICENSE_EXPIRED',
      usedSeats,
      maxSeats,
      message: invalidExpiration
        ? 'Metadata masa berlaku kode lisensi tidak valid. Hubungi Administrator.'
        : 'Masa berlaku kode lisensi telah berakhir. Silakan lakukan perpanjangan (renewal) lisensi.',
    };
  }

  if (
    existing.paymentFailed === true ||
    rawLifecycle === 'pending_payment' ||
    rawLifecycle === 'payment_failed' ||
    rawLifecycle === 'pending_reconciliation' ||
    rawLifecycle === 'settling' ||
    rawConsistency === 'pending_reconciliation' ||
    rawConsistency === 'settling'
  ) {
    const effectiveState =
      rawLifecycle ||
      (existing.paymentFailed ? 'payment_failed' : rawConsistency || 'pending_payment');
    const reason =
      effectiveState === 'pending_reconciliation'
        ? 'PAYMENT_PENDING_RECONCILIATION'
        : effectiveState === 'settling'
        ? 'PAYMENT_SETTLING'
        : 'PAYMENT_UNVERIFIED';
    return {
      allowed: false,
      paymentUnverified: true,
      lifecycleState: effectiveState,
      reason,
      usedSeats,
      maxSeats,
      message: 'Pembayaran untuk kode lisensi ini belum selesai, sedang diproses, atau gagal.',
    };
  }

  if (rawLifecycle) {
    if (!ALLOWED_VERIFY_LIFECYCLE_STATES.has(rawLifecycle)) {
      return {
        allowed: false,
        paymentUnverified: true,
        lifecycleState: rawLifecycle,
        reason: 'UNSUPPORTED_LIFECYCLE_STATE',
        usedSeats,
        maxSeats,
        message: `Status lifecycle lisensi '${rawLifecycle}' tidak diizinkan untuk aktivasi.`,
      };
    }
    return { allowed: true, lifecycleState: rawLifecycle };
  }

  if (requireExplicitLifecycle) {
    if (!hasVerifiedPaymentAuthority) {
      return {
        allowed: false,
        paymentUnverified: true,
        lifecycleState: 'unverified',
        reason: 'MISSING_LIFECYCLE_AND_PAYMENT_AUTHORITY',
        usedSeats,
        maxSeats,
        message:
          'Catatan lisensi historis tidak memiliki status lifecycle aktif maupun otoritas pembayaran terverifikasi di server.',
      };
    }
    return { allowed: true, lifecycleState: usedSeats > 0 ? 'active' : 'paid' };
  }

  return { allowed: true };
}

export function getRedisCredentials() {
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

export function assertRedisConfiguredForProduction(creds = getRedisCredentials()) {
  if (!creds || !creds.configured) {
    if (resolveLicenseRuntimeEnvironment() === 'production') {
      throw new RedisUnavailableError(
        'Konfigurasi Redis Production belum tersedia. Operasi ditolak (fail-closed) demi melindungi integritas data.',
        'REDIS_NOT_CONFIGURED_IN_PRODUCTION'
      );
    }
  }
  return creds;
}

const STRICT_LOCAL_FALLBACK_HASH_36 = '2ID3PNQBIO';
const STRICT_LOCAL_FALLBACK_SHA256 = '1b088972675a71586edd3702980f4228826fbb266e8b0efd2e06ab57faf18a8c';
export const localResetSeatsRateLimitStore = new Map();
const MAX_RESET_PIN_ATTEMPTS = 5;
const RESET_PIN_LOCKOUT_MS = 15 * 60 * 1000;

export function clearResetSeatsRateLimitStore() {
  localResetSeatsRateLimitStore.clear();
}

export function isStrictAdminPinRuntime() {
  const runtimeEnv = resolveLicenseRuntimeEnvironment();
  const nodeEnv = String(process.env.NODE_ENV || '').trim().toLowerCase();
  return runtimeEnv !== 'local' || nodeEnv === 'production' || Boolean(process.env.VERCEL);
}

function timingSafeSha256Equals(aStr, bStr) {
  const digestA = crypto.createHash('sha256').update(String(aStr), 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(String(bStr), 'utf8').digest();
  return digestA.length === digestB.length && crypto.timingSafeEqual(digestA, digestB);
}

export function evaluateAdminPinCheck(pin) {
  const strict = isStrictAdminPinRuntime();
  const envPin = String(
    strict ? process.env.ADMIN_PIN || '' : process.env.ADMIN_PIN || process.env.VITE_ADMIN_PIN || ''
  ).trim();

  if (strict && !envPin) {
    return { configured: false, valid: false, reason: 'ADMIN_PIN_NOT_CONFIGURED' };
  }

  if (!pin || typeof pin !== 'string') {
    return { configured: true, valid: false, reason: 'INVALID_ADMIN_PIN' };
  }
  const cleanPin = pin.trim();
  if (cleanPin.length < 4) {
    return { configured: true, valid: false, reason: 'INVALID_ADMIN_PIN' };
  }

  if (envPin) {
    const valid = timingSafeSha256Equals(cleanPin, envPin);
    return { configured: true, valid, reason: valid ? 'OK' : 'INVALID_ADMIN_PIN' };
  }

  // Fallback lokal non-Vercel dev/test ONLY (dilarang di production/preview/unknown/VERCEL)
  const hash36 = computeHash36(`ADMIN_KEYGEN_V1:${cleanPin}:MERDEKA_SALT_2026`);
  if (hash36 === STRICT_LOCAL_FALLBACK_HASH_36) {
    return { configured: true, valid: true, reason: 'OK_LOCAL_DEV' };
  }
  try {
    const inputSha = crypto.createHash('sha256').update(cleanPin).digest('hex');
    const a = Buffer.from(inputSha, 'hex');
    const b = Buffer.from(STRICT_LOCAL_FALLBACK_SHA256, 'hex');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return { configured: true, valid: true, reason: 'OK_LOCAL_DEV' };
    }
  } catch {
    // ignore
  }
  return { configured: true, valid: false, reason: 'INVALID_ADMIN_PIN' };
}

function hasAdminPinInQueryString(req) {
  if (req?.query && Object.prototype.hasOwnProperty.call(req.query, 'adminPin')) {
    return true;
  }
  if (typeof req?.url === 'string' && req.url.includes('?')) {
    try {
      const parsedUrl = new URL(req.url, 'http://localhost');
      return parsedUrl.searchParams.has('adminPin');
    } catch {
      return false;
    }
  }
  return false;
}

function resolveResetSeatsRlKey(req) {
  const fwd = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  const remote = String(req?.socket?.remoteAddress || req?.ip || 'local').trim();
  const clientIp = fwd || remote || 'local';
  return `asesmerdeka:admin:rl:reset_seats:v1:${clientIp}`;
}

async function checkResetSeatsRateLimit(req) {
  const key = resolveResetSeatsRlKey(req);
  const now = Date.now();
  const creds = assertRedisConfiguredForProduction(getRedisCredentials());
  let entry = null;

  if (!creds.configured) {
    entry = localResetSeatsRateLimitStore.get(key) || null;
  } else {
    let res;
    try {
      res = await fetchWithTimeout(`${creds.url.replace(/\/$/, '')}/get/${encodeURIComponent(key)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${creds.token}` },
      });
    } catch {
      throw new RedisUnavailableError(
        'Layanan pembatasan percobaan reset kursi tidak tersedia.',
        'REDIS_RATE_LIMIT_UNAVAILABLE'
      );
    }
    if (!res || !res.ok) {
      throw new RedisUnavailableError(
        'Layanan pembatasan percobaan reset kursi tidak tersedia.',
        'REDIS_RATE_LIMIT_UNAVAILABLE'
      );
    }
    const data = await res.json().catch(() => null);
    if (!data || data.error) {
      throw new RedisUnavailableError(
        'Layanan pembatasan percobaan reset kursi tidak tersedia.',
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

  if (entry && entry.attempts >= MAX_RESET_PIN_ATTEMPTS && now < Number(entry.resetAt || 0)) {
    const retryAfterSeconds = Math.max(1, Math.ceil((Number(entry.resetAt) - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }
  return { allowed: true };
}

async function recordResetSeatsFailure(req) {
  const key = resolveResetSeatsRlKey(req);
  const now = Date.now();
  const prev = localResetSeatsRateLimitStore.get(key);
  const attempts = prev && now < prev.resetAt ? prev.attempts + 1 : 1;
  const resetAt = prev && now < prev.resetAt ? prev.resetAt : now + RESET_PIN_LOCKOUT_MS;
  const record = { attempts, resetAt };
  localResetSeatsRateLimitStore.set(key, record);

  const creds = getRedisCredentials();
  if (creds.configured) {
    const ttlSec = Math.max(60, Math.ceil((resetAt - now) / 1000));
    await fetchWithTimeout(
      `${creds.url.replace(/\/$/, '')}/set/${encodeURIComponent(key)}?EX=${ttlSec}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.token}`,
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify(record),
      }
    ).catch(() => null);
  }
}

async function clearResetSeatsFailure(req) {
  const key = resolveResetSeatsRlKey(req);
  localResetSeatsRateLimitStore.delete(key);
  const creds = getRedisCredentials();
  if (creds.configured) {
    await fetchWithTimeout(`${creds.url.replace(/\/$/, '')}/del/${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${creds.token}` },
    }).catch(() => null);
  }
}

export class FencedWriteConflictError extends Error {
  constructor(message = 'Lock transaksi telah kedaluwarsa atau didahului oleh proses yang lebih baru.', reason = 'STALE_LOCK_FENCE') {
    super(message);
    this.name = 'FencedWriteConflictError';
    this.statusCode = 409;
    this.reason = reason;
  }
}

export const REGISTRY_REDIS_KEY = 'asesmerdeka:admin:license_registry:v1';

export const LUA_ACQUIRE_MULTI_LOCK_SCRIPT = `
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

export const LUA_RELEASE_MULTI_LOCK_SCRIPT = `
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

export const LUA_RENEW_MULTI_LOCK_SCRIPT = `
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

export const LUA_ATOMIC_SEAT_CAS_SCRIPT = `
-- ASESMERDEKA_ATOMIC_SEAT_CAS_V1
local owner = ARGV[1] or ''
local expectedFence = tonumber(ARGV[2]) or 0
local expectedRev = tonumber(ARGV[3]) or 0
local nextJson = ARGV[4]
local maxSeatsLimit = tonumber(ARGV[5]) or 0
local retentionOp = ARGV[6] or ''
local retentionMember = ARGV[7] or ''
local retentionScore = tonumber(ARGV[8])
if owner ~= '' and KEYS[2] ~= '' and KEYS[2] ~= 'asesmerdeka:noop:lock' then
  local curLockOwner = redis.call('GET', KEYS[2])
  if curLockOwner ~= owner then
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
    local curRev = tonumber(current.seatRevision) or 0
    if curRev ~= expectedRev then
      return {'CONFLICT', tostring(curRev)}
    end
  end
elseif expectedRev > 0 then
  return {'CONFLICT', '0'}
end
if maxSeatsLimit > 0 then
  local okNext, nextObj = pcall(cjson.decode, nextJson)
  if okNext and type(nextObj) == 'table' then
    local nextUsed = tonumber(nextObj.usedSeats) or 0
    if nextUsed > maxSeatsLimit then
      return {'QUOTA_EXCEEDED', tostring(nextUsed)}
    end
  end
end
redis.call('SET', KEYS[1], nextJson)
if KEYS[3] and KEYS[3] ~= '' then
  if retentionOp == 'ZADD' and retentionMember ~= '' and retentionScore ~= nil then
    redis.call('ZADD', KEYS[3], retentionScore, retentionMember)
  elseif retentionOp == 'ZREM' and retentionMember ~= '' then
    redis.call('ZREM', KEYS[3], retentionMember)
  end
end
return {'OK', ''}
`.trim();

export const LUA_FENCED_RECORD_WRITE_SCRIPT = `
-- ASESMERDEKA_FENCED_RECORD_WRITE_V1
local owner = ARGV[1] or ''
local expectedFence = tonumber(ARGV[2]) or 0
local nextJson = ARGV[3]
local retentionOp = ARGV[4] or ''
local retentionMember = ARGV[5] or ''
local retentionScore = tonumber(ARGV[6])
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
if KEYS[3] and KEYS[3] ~= '' then
  if retentionOp == 'ZADD' and retentionMember ~= '' and retentionScore ~= nil then
    redis.call('ZADD', KEYS[3], retentionScore, retentionMember)
  elseif retentionOp == 'ZREM' and retentionMember ~= '' then
    redis.call('ZREM', KEYS[3], retentionMember)
  end
end
return {'OK', ''}
`.trim();

export const LUA_UPSERT_ADMIN_REGISTRY_SCRIPT = `
-- ASESMERDEKA_UPSERT_ADMIN_REGISTRY_V1
local entryJson = ARGV[1]
local okEntry, patch = pcall(cjson.decode, entryJson)
if not okEntry or type(patch) ~= 'table' or not patch.code then
  return {'INVALID_PATCH'}
end
local currentRaw = redis.call('GET', KEYS[1])
local list = {}
if currentRaw then
  local okList, decoded = pcall(cjson.decode, currentRaw)
  if okList and type(decoded) == 'table' then
    list = decoded
  end
end
local foundIdx = -1
for i = 1, #list do
  if list[i] and list[i].code == patch.code then
    foundIdx = i
    break
  end
end
if foundIdx > 0 then
  if patch.replaceEntry and type(patch.replaceEntry) == 'table' then
    list[foundIdx] = patch.replaceEntry
  else
    local target = list[foundIdx]
    target.updatedAt = patch.updatedAt
    if patch.label and patch.label ~= '' then target.label = patch.label end
    if patch.planType and patch.planType ~= '' then target.planType = patch.planType end
    if patch.tier and patch.tier ~= '' then target.tier = patch.tier end
    if patch.activatedAt and patch.activatedAt ~= '' and (not target.activatedAt or target.activatedAt == cjson.null or target.activatedAt == '') then target.activatedAt = patch.activatedAt end
    if patch.hasExpiresAt then target.expiresAt = patch.expiresAt end
    if patch.transactionId and patch.transactionId ~= '' then target.transactionId = patch.transactionId end
    if patch.teacherSeats then target.teacherSeats = patch.teacherSeats end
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
    target.usedSeats = patch.usedSeats
    target.status = patch.status
    target.lifecycleState = patch.lifecycleState
    list[foundIdx] = target
  end
else
  if patch.replaceEntry and type(patch.replaceEntry) == 'table' then
    table.insert(list, 1, patch.replaceEntry)
  else
    table.insert(list, 1, patch.newEntry)
  end
end
redis.call('SET', KEYS[1], cjson.encode(list))
return {'OK'}
`.trim();

export async function evalRedisScript(script, keys = [], args = []) {
  const { url, token, configured } = assertRedisConfiguredForProduction(getRedisCredentials());
  if (!configured) {
    return { configured: false, result: null };
  }

  let res;
  try {
    const endpoint = url.replace(/\/$/, '');
    res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([
        'EVAL',
        script,
        String(keys.length),
        ...keys,
        ...args.map((a) => String(a ?? '')),
      ]),
    });
  } catch {
    throw new RedisUnavailableError();
  }

  if (!res || !res.ok) {
    throw new RedisUnavailableError();
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw new RedisUnavailableError();
  }

  if (!data || data.error) {
    throw new RedisUnavailableError();
  }

  return { configured: true, result: data.result };
}

function buildRedisLockKey(name) {
  return `asesmerdeka:lock:v1:${String(name || '').trim().toUpperCase()}`;
}

function buildRedisFenceKey(names) {
  const seatName = (Array.isArray(names) ? names : []).find((n) =>
    String(n || '').trim().toUpperCase().startsWith('SEAT:')
  );
  if (seatName) {
    return `asesmerdeka:fence:v1:${String(seatName).trim().toUpperCase()}`;
  }
  const joined = names.join('|');
  return `asesmerdeka:fence:v1:${computeHash36(joined)}`;
}

async function withLocalMutexChain(sortedNames, task) {
  if (sortedNames.length === 0) {
    localMonotonicFenceCounter += 1;
    return task({
      distributed: false,
      lockKeys: [],
      ownerToken: '',
      fenceToken: localMonotonicFenceCounter,
    });
  }

  const head = sortedNames[0];
  const rest = sortedNames.slice(1);
  const prev = inProcessMutexLocks.get(head) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  inProcessMutexLocks.set(head, chained);

  await prev;
  try {
    return await withLocalMutexChain(rest, task);
  } finally {
    release();
    if (inProcessMutexLocks.get(head) === chained) {
      inProcessMutexLocks.delete(head);
    }
  }
}

export async function withDistributedLock(lockNames, task, options = {}) {
  const normalizedNames = Array.from(
    new Set(
      (Array.isArray(lockNames) ? lockNames : [lockNames])
        .map((n) => String(n || '').trim().toUpperCase())
        .filter(Boolean)
    )
  ).sort();

  const { configured } = assertRedisConfiguredForProduction(getRedisCredentials());
  if (!configured) {
    // Fallback dev/test lokal tanpa Redis: serialisasi dalam proses + fencing token lokal
    return withLocalMutexChain(normalizedNames, task);
  }

  if (normalizedNames.length === 0) {
    return task({ distributed: true, lockKeys: [], ownerToken: '', fenceToken: 0 });
  }

  const lockKeys = normalizedNames.map(buildRedisLockKey);
  const fenceKey = options.fenceNamespace
    ? `asesmerdeka:fence:v1:${String(options.fenceNamespace).trim().toUpperCase()}`
    : buildRedisFenceKey(normalizedNames);
  const ownerToken = `LOCK_${crypto.randomUUID()}`;
  const envTtl = Number(process.env.ASESMERDEKA_LOCK_TTL_MS);
  const ttlMs = Math.max(
    30,
    Number(options.ttlMs) || (Number.isFinite(envTtl) && envTtl > 0 ? envTtl : 10000)
  );
  const envWaitTimeout = Number(process.env.ASESMERDEKA_LOCK_WAIT_TIMEOUT_MS);
  const waitTimeoutMs = Math.max(
    50,
    Number(options.waitTimeoutMs) ||
      (Number.isFinite(envWaitTimeout) && envWaitTimeout > 0 ? envWaitTimeout : 8000)
  );
  const baseRetryMs = Math.max(5, Number(options.retryDelayMs) || 15);
  const deadline = Date.now() + waitTimeoutMs;

  let acquiredFence = 0;
  let acquired = false;

  while (Date.now() <= deadline) {
    const evalRes = await evalRedisScript(
      LUA_ACQUIRE_MULTI_LOCK_SCRIPT,
      [...lockKeys, fenceKey],
      [String(lockKeys.length), ownerToken, String(ttlMs)]
    );
    const resultArr = Array.isArray(evalRes.result) ? evalRes.result : [];
    if (resultArr[0] === 'ACQUIRED') {
      acquired = true;
      acquiredFence = Number(resultArr[1]) || 1;
      break;
    }
    const jitter = Math.floor(Math.random() * 12);
    await new Promise((resolve) => setTimeout(resolve, baseRetryMs + jitter));
  }

  if (!acquired) {
    throw new LockContentionError();
  }

  try {
    return await task({
      distributed: true,
      lockKeys,
      primaryLockKey: lockKeys[0],
      fenceKey,
      ownerToken,
      fenceToken: acquiredFence,
    });
  } finally {
    await evalRedisScript(LUA_RELEASE_MULTI_LOCK_SCRIPT, lockKeys, [ownerToken]).catch(() => null);
  }
}

export function buildSeatRedisKey(cleanCode) {
  return `asesmerdeka:seats:v1:${cleanCode}`;
}

export async function getSeatRecordFromRedis(cleanCode) {
  const key = buildSeatRedisKey(cleanCode);
  const { configured, value } = await fetchRedisJson(key);
  if (!configured) {
    return localSeatMemoryStore.get(key) || null;
  }
  return value;
}

export async function saveSeatRecordToRedis(cleanCode, record, options = {}) {
  const key = buildSeatRedisKey(cleanCode);
  const creds = assertRedisConfiguredForProduction(getRedisCredentials());
  const directive = computeCleanupIndexDirective(cleanCode, record);
  if (!creds.configured) {
    if (options.expectedFenceToken) {
      const existing = localSeatMemoryStore.get(key);
      if (existing?.fenceToken && existing.fenceToken > options.expectedFenceToken) {
        throw new FencedWriteConflictError();
      }
    }
    localSeatMemoryStore.set(key, record);
    applyCleanupIndexDirectiveLocal(directive);
    return;
  }

  if (options.expectedFenceToken || options.lockKey) {
    const keys = [key, options.lockKey || 'asesmerdeka:noop:lock'];
    const args = [options.ownerToken || '', String(options.expectedFenceToken || 0), JSON.stringify(record)];
    if (directive.action === 'ZADD' || directive.action === 'ZREM') {
      keys.push(RETENTION_CLEANUP_DUE_REDIS_KEY);
      args.push(
        directive.action,
        directive.member,
        directive.scoreMs !== null ? String(directive.scoreMs) : ''
      );
    }
    const res = await evalRedisScript(LUA_FENCED_RECORD_WRITE_SCRIPT, keys, args);
    const tag = Array.isArray(res.result) ? res.result[0] : 'OK';
    if (tag === 'LOCK_LOST' || tag === 'STALE_FENCE') {
      throw new FencedWriteConflictError();
    }
    return;
  }

  await writeRedisJson(key, record);
  if (directive.action === 'ZADD' || directive.action === 'ZREM') {
    await syncCleanupIndexInRedis(creds, directive);
  }
}

export async function atomicSaveSeatRecordWithCas({
  cleanCode,
  lockKey = 'asesmerdeka:noop:lock',
  ownerToken = '',
  expectedFenceToken = 0,
  expectedSeatRevision = 0,
  maxSeatsLimit = 0,
  nextRecord,
}) {
  const key = buildSeatRedisKey(cleanCode);
  const { configured } = assertRedisConfiguredForProduction(getRedisCredentials());
  const directive = computeCleanupIndexDirective(cleanCode, nextRecord);
  if (!configured) {
    const existing = localSeatMemoryStore.get(key) || null;
    if (existing) {
      const curFence = Number(existing.fenceToken) || 0;
      if (expectedFenceToken > 0 && curFence > expectedFenceToken) {
        return { ok: false, reason: 'STALE_FENCE' };
      }
      const curRev = Number(existing.seatRevision) || 0;
      if (curRev !== expectedSeatRevision) {
        return { ok: false, reason: 'CONFLICT' };
      }
    } else if (expectedSeatRevision > 0) {
      return { ok: false, reason: 'CONFLICT' };
    }
    localSeatMemoryStore.set(key, nextRecord);
    applyCleanupIndexDirectiveLocal(directive);
    return { ok: true };
  }

  const keys = [key, lockKey || 'asesmerdeka:noop:lock'];
  const args = [
    ownerToken || '',
    String(expectedFenceToken || 0),
    String(expectedSeatRevision || 0),
    JSON.stringify(nextRecord),
    String(maxSeatsLimit || 0),
  ];
  if (directive.action === 'ZADD' || directive.action === 'ZREM') {
    keys.push(RETENTION_CLEANUP_DUE_REDIS_KEY);
    args.push(
      directive.action,
      directive.member,
      directive.scoreMs !== null ? String(directive.scoreMs) : ''
    );
  }

  const evalRes = await evalRedisScript(LUA_ATOMIC_SEAT_CAS_SCRIPT, keys, args);
  const resultArr = Array.isArray(evalRes.result) ? evalRes.result : ['OK'];
  if (resultArr[0] === 'OK') {
    return { ok: true };
  }
  return { ok: false, reason: resultArr[0] || 'CONFLICT', detail: resultArr[1] || '' };
}

export async function deleteSeatRecordFromRedis(cleanCode) {
  const key = buildSeatRedisKey(cleanCode);
  const creds = assertRedisConfiguredForProduction(getRedisCredentials());
  const { url, token, configured } = creds;
  const zremDirective = {
    action: 'ZREM',
    member: String(cleanCode || '').trim().toUpperCase(),
    scoreMs: null,
    retentionDeadline: null,
  };
  if (!configured) {
    localSeatMemoryStore.delete(key);
    applyCleanupIndexDirectiveLocal(zremDirective);
    return;
  }

  let res;
  try {
    const endpoint = `${url.replace(/\/$/, '')}/del/${encodeURIComponent(key)}`;
    res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    throw new RedisUnavailableError();
  }
  if (!res || !res.ok) {
    throw new RedisUnavailableError();
  }
  try {
    await syncCleanupIndexInRedis(creds, zremDirective);
  } catch {
    throw new RedisUnavailableError('Gagal menghapus entri indeks retensi workspace.');
  }
}

async function fetchRedisJson(key) {
  const { url, token, configured } = assertRedisConfiguredForProduction(getRedisCredentials());
  if (!configured) return { configured: false, value: null };

  let res;
  try {
    const endpoint = `${url.replace(/\/$/, '')}/get/${encodeURIComponent(key)}`;
    res = await fetchWithTimeout(endpoint, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    throw new RedisUnavailableError();
  }

  if (!res || !res.ok) {
    throw new RedisUnavailableError();
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw new RedisUnavailableError();
  }

  if (!data || data.error) {
    throw new RedisUnavailableError();
  }

  if (data.result === null || data.result === undefined || data.result === '') {
    return { configured: true, value: null };
  }

  try {
    const parsed = typeof data.result === 'string' ? JSON.parse(data.result) : data.result;
    return { configured: true, value: parsed };
  } catch {
    return { configured: true, value: null };
  }
}

async function writeRedisJson(key, record) {
  const { url, token, configured } = assertRedisConfiguredForProduction(getRedisCredentials());
  if (!configured) return false;

  let res;
  try {
    const endpoint = `${url.replace(/\/$/, '')}/set/${encodeURIComponent(key)}`;
    res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify(record),
    });
  } catch {
    throw new RedisUnavailableError();
  }

  if (!res || !res.ok) {
    throw new RedisUnavailableError();
  }

  const data = await res.json().catch(() => null);
  if (data && data.error) {
    throw new RedisUnavailableError();
  }
  return true;
}

export const RECONCILE_QUEUE_REDIS_KEY = 'asesmerdeka:mayar:reconcile_queue:v1';
export const WEBHOOK_AUDIT_REDIS_KEY = 'asesmerdeka:mayar:webhook_audit:v1';

export function buildMayarInvoiceIndexKey(mayarInvoiceId) {
  return `asesmerdeka:mayar:inv_idx:v1:${String(mayarInvoiceId || '').trim().toUpperCase()}`;
}

export async function getOrderIdByMayarInvoiceId(mayarInvoiceId) {
  const cleanId = String(mayarInvoiceId || '').trim().toUpperCase();
  if (!cleanId) return null;
  const key = buildMayarInvoiceIndexKey(cleanId);
  const { configured, value } = await fetchRedisJson(key);
  const raw = !configured ? localMayarInvoiceIndexStore.get(key) || null : value;
  if (!raw) return null;
  const resolved = typeof raw === 'string' ? raw : raw.orderId || raw.invoiceId || '';
  return String(resolved).trim().toUpperCase() || null;
}

export async function saveMayarInvoiceIndex(mayarInvoiceId, orderId, licenseCode = null) {
  const cleanMayarInv = String(mayarInvoiceId || '').trim().toUpperCase();
  const cleanOrder = String(orderId || '').trim().toUpperCase();
  if (!cleanMayarInv || !cleanOrder) return;
  const key = buildMayarInvoiceIndexKey(cleanMayarInv);
  const record = {
    mayarInvoiceId: cleanMayarInv,
    orderId: cleanOrder,
    licenseCode: licenseCode ? normalizeLicenseCode(licenseCode) : null,
    updatedAt: new Date().toISOString(),
  };
  const { configured } = getRedisCredentials();
  if (!configured) {
    localMayarInvoiceIndexStore.set(key, record);
    return;
  }
  await writeRedisJson(key, record);
}

export async function getReconcileQueueRecords() {
  const { configured, value } = await fetchRedisJson(RECONCILE_QUEUE_REDIS_KEY);
  if (!configured) {
    return Array.from(localReconcileQueueStore.values());
  }
  return Array.isArray(value) ? value : [];
}

export async function enqueueReconcileJob(job) {
  if (!job || typeof job !== 'object') return null;
  const jobKey = String(job.jobKey || job.eventId || job.orderId || '').trim().toUpperCase();
  if (!jobKey) return null;
  const sanitized = {
    jobKey,
    eventId: (job.eventId || job.webhookEventId) ? String(job.eventId || job.webhookEventId).trim().toUpperCase() : null,
    webhookEventId: (job.webhookEventId || job.eventId) ? String(job.webhookEventId || job.eventId).trim().toUpperCase() : null,
    webhookDataId: job.webhookDataId ? String(job.webhookDataId).trim().toUpperCase() : null,
    orderId: job.orderId ? String(job.orderId).trim().toUpperCase() : null,
    mayarInvoiceId: job.mayarInvoiceId ? String(job.mayarInvoiceId).trim().toUpperCase() : null,
    mayarTransactionId: job.mayarTransactionId ? String(job.mayarTransactionId).trim().toUpperCase() : null,
    mayarApiVersion: job.mayarApiVersion || 'hl/v2',
    licenseCode: (job.licenseCode || job.rawLicenseCode) ? normalizeLicenseCode(job.licenseCode || job.rawLicenseCode) : null,
    rawLicenseCode: (job.rawLicenseCode || job.licenseCode) ? normalizeLicenseCode(job.rawLicenseCode || job.licenseCode) : null,
    planType: job.planType || null,
    tier: job.tier || null,
    minExpectedAmount: Number(job.minExpectedAmount) || 0,
    productId: job.productId ? String(job.productId).trim() : null,
    deviceId: (job.deviceId || job.txDeviceId) ? String(job.deviceId || job.txDeviceId).trim().toUpperCase() : null,
    txDeviceId: (job.txDeviceId || job.deviceId) ? String(job.txDeviceId || job.deviceId).trim().toUpperCase() : null,
    expiresAt: job.expiresAt || null,
    customerEmail: job.customerEmail ? String(job.customerEmail).trim() : null,
    customerName: job.customerName ? String(job.customerName).trim() : null,
    verifiedBy: job.verifiedBy || null,
    payloadEvent: job.payloadEvent || job.event || 'payment.received',
    event: job.event || job.payloadEvent || 'payment.received',
    pendingReason: job.pendingReason || job.reason || 'MISSING_TRANSACTION_IDENTIFIER',
    idempotencyStatus: 'pending_reconciliation',
    attempts: Number(job.attempts) || 1,
    createdAt: job.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    nextRetryAt: job.nextRetryAt || new Date().toISOString(),
  };

  return await withDistributedLock(['reconcile_queue:global'], async () => {
    const { configured, value } = await fetchRedisJson(RECONCILE_QUEUE_REDIS_KEY);
    if (!configured) {
      const existing = localReconcileQueueStore.get(jobKey);
      const merged = existing
        ? { ...existing, ...sanitized, createdAt: existing.createdAt || sanitized.createdAt, attempts: (Number(existing.attempts) || 0) + 1 }
        : sanitized;
      localReconcileQueueStore.set(jobKey, merged);
      return merged;
    }
    const list = Array.isArray(value) ? [...value] : [];
    const idx = list.findIndex((item) => item && item.jobKey === jobKey);
    const merged = idx >= 0
      ? { ...list[idx], ...sanitized, createdAt: list[idx].createdAt || sanitized.createdAt, attempts: (Number(list[idx].attempts) || 0) + 1 }
      : sanitized;
    if (idx >= 0) list[idx] = merged;
    else list.push(merged);
    await writeRedisJson(RECONCILE_QUEUE_REDIS_KEY, list);
    return merged;
  });
}

export async function removeReconcileJob(jobKeyOrOrderOrEventId) {
  const cleanKey = String(jobKeyOrOrderOrEventId || '').trim().toUpperCase();
  if (!cleanKey) return false;
  return await withDistributedLock(['reconcile_queue:global'], async () => {
    const { configured, value } = await fetchRedisJson(RECONCILE_QUEUE_REDIS_KEY);
    if (!configured) {
      let deleted = localReconcileQueueStore.delete(cleanKey);
      for (const [k, v] of localReconcileQueueStore.entries()) {
        if (v && (v.eventId === cleanKey || v.orderId === cleanKey)) {
          localReconcileQueueStore.delete(k);
          deleted = true;
        }
      }
      return deleted;
    }
    const list = Array.isArray(value) ? value : [];
    const filtered = list.filter(
      (item) => item && item.jobKey !== cleanKey && item.eventId !== cleanKey && item.orderId !== cleanKey
    );
    if (filtered.length !== list.length) {
      await writeRedisJson(RECONCILE_QUEUE_REDIS_KEY, filtered);
      return true;
    }
    return false;
  });
}

export async function appendSanitizedWebhookAudit(entry) {
  if (!entry || typeof entry !== 'object') return;
  const sanitized = {
    at: new Date().toISOString(),
    webhookEventId: entry.webhookEventId || null,
    orderId: entry.orderId || null,
    mayarInvoiceId: entry.mayarInvoiceId || null,
    transactionId: entry.transactionId || null,
    outcome: entry.outcome || 'unknown',
    idempotencyStatus: entry.idempotencyStatus || null,
    reason: entry.reason || null,
    httpStatus: entry.httpStatus || null,
    source: entry.source || 'webhook',
  };
  const { configured, value } = await fetchRedisJson(WEBHOOK_AUDIT_REDIS_KEY);
  if (!configured) {
    localWebhookAuditLog.unshift(sanitized);
    if (localWebhookAuditLog.length > 100) localWebhookAuditLog.length = 100;
    return;
  }
  const list = Array.isArray(value) ? [...value] : [];
  list.unshift(sanitized);
  if (list.length > 100) list.length = 100;
  await writeRedisJson(WEBHOOK_AUDIT_REDIS_KEY, list);
}

export async function getSanitizedWebhookAuditLog() {
  const { configured, value } = await fetchRedisJson(WEBHOOK_AUDIT_REDIS_KEY);
  if (!configured) {
    return [...localWebhookAuditLog];
  }
  return Array.isArray(value) ? value : [];
}

export function resolveMayarApiV2Config() {
  return {
    ok: false,
    retired: true,
    provider: 'mayar',
    reason: 'MAYAR_DECOMMISSIONED',
    message: 'Integrasi Mayar API telah dipensiunkan permanen dari AsesMerdeka.',
  };
}

export function parseMayarV2ResponseEnvelope(response, body) {
  if (!response || !response.ok) {
    const httpStatus = response?.status || 502;
    const isTransient = httpStatus >= 500 || httpStatus === 429 || httpStatus === 404 || httpStatus === 401;
    return {
      ok: false,
      reason: 'MAYAR_API_HTTP_ERROR',
      httpStatus,
      retryable: isTransient,
    };
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {
      ok: false,
      reason: 'MAYAR_API_INVALID_PAYLOAD',
      httpStatus: 502,
      retryable: true,
    };
  }

  if (body.error === true) {
    return {
      ok: false,
      reason: 'MAYAR_API_ENVELOPE_ERROR',
      httpStatus: Number(body.statusCode) || 502,
      retryable: Number(body.statusCode) >= 500 || Number(body.statusCode) === 429,
    };
  }

  if (body.statusCode === undefined || body.statusCode === null || body.statusCode === '') {
    return {
      ok: false,
      reason: 'MAYAR_API_INCOMPLETE_ENVELOPE',
      httpStatus: 502,
      retryable: true,
    };
  }

  const envelopeStatus = Number(body.statusCode);
  if (!Number.isFinite(envelopeStatus) || envelopeStatus < 200 || envelopeStatus >= 300) {
    const isTransient = envelopeStatus >= 500 || envelopeStatus === 429 || envelopeStatus === 404 || envelopeStatus === 401;
    return {
      ok: false,
      reason: 'MAYAR_API_ENVELOPE_ERROR',
      httpStatus: Number.isFinite(envelopeStatus) ? envelopeStatus : 502,
      retryable: isTransient,
    };
  }

  if (!body.data || typeof body.data !== 'object' || Array.isArray(body.data)) {
    return {
      ok: false,
      reason: 'MAYAR_API_INCOMPLETE_ENVELOPE',
      httpStatus: 502,
      retryable: true,
    };
  }

  const normalizedMsg = String(body.messages || '').trim().toLowerCase();
  if (normalizedMsg === 'error' || normalizedMsg === 'failed') {
    return {
      ok: false,
      reason: 'MAYAR_API_ENVELOPE_ERROR',
      httpStatus: 502,
      retryable: true,
    };
  }

  return {
    ok: true,
    statusCode: envelopeStatus,
    messages: String(body.messages || ''),
    data: body.data,
  };
}

export async function createMayarInvoiceViaApi() {
  return {
    created: false,
    retired: true,
    provider: 'mayar',
    reason: 'MAYAR_DECOMMISSIONED',
    terminal: true,
    message: 'Pembuatan invoice Mayar telah dipensiunkan permanen. Gunakan alur pembelian manual WhatsApp Admin.',
  };
}

export function buildPaymentOrderKey(invoiceId) {
  return `asesmerdeka:mayar:order:v1:${String(invoiceId || '').trim().toUpperCase()}`;
}

export async function getPaymentOrderRecord(invoiceId) {
  const cleanId = String(invoiceId || '').trim().toUpperCase();
  if (!cleanId) return null;
  const key = buildPaymentOrderKey(cleanId);
  const { configured, value } = await fetchRedisJson(key);
  if (!configured) {
    return localPaymentOrderStore.get(key) || null;
  }
  return value;
}

export async function savePaymentOrderRecord(invoiceId, record, options = {}) {
  const cleanId = String(invoiceId || '').trim().toUpperCase();
  if (!cleanId) return;
  const key = buildPaymentOrderKey(cleanId);
  const { configured } = getRedisCredentials();
  if (!configured) {
    if (options.expectedFenceToken) {
      const existing = localPaymentOrderStore.get(key);
      if (existing?.fenceToken && existing.fenceToken > options.expectedFenceToken) {
        throw new FencedWriteConflictError();
      }
    }
    localPaymentOrderStore.set(key, record);
    return;
  }
  if (options.expectedFenceToken || options.lockKey) {
    const res = await evalRedisScript(
      LUA_FENCED_RECORD_WRITE_SCRIPT,
      [key, options.lockKey || 'asesmerdeka:noop:lock'],
      [options.ownerToken || '', String(options.expectedFenceToken || 0), JSON.stringify(record)]
    );
    const tag = Array.isArray(res.result) ? res.result[0] : 'OK';
    if (tag === 'LOCK_LOST' || tag === 'STALE_FENCE') {
      throw new FencedWriteConflictError();
    }
    return;
  }
  await writeRedisJson(key, record);
}

export function buildWebhookTxKey(txId) {
  return `asesmerdeka:mayar:tx:v1:${String(txId || '').trim().toUpperCase()}`;
}

export async function getWebhookTransactionRecord(txId) {
  const cleanTx = String(txId || '').trim().toUpperCase();
  if (!cleanTx) return null;
  const key = buildWebhookTxKey(cleanTx);
  const { configured, value } = await fetchRedisJson(key);
  if (!configured) {
    return localWebhookTransactionStore.get(key) || null;
  }
  return value;
}

export async function saveWebhookTransactionRecord(txId, record, options = {}) {
  const cleanTx = String(txId || '').trim().toUpperCase();
  if (!cleanTx) return;
  const key = buildWebhookTxKey(cleanTx);
  const { configured } = getRedisCredentials();
  if (!configured) {
    if (options.expectedFenceToken) {
      const existing = localWebhookTransactionStore.get(key);
      if (existing?.fenceToken && existing.fenceToken > options.expectedFenceToken) {
        throw new FencedWriteConflictError();
      }
    }
    localWebhookTransactionStore.set(key, record);
    return;
  }
  if (options.expectedFenceToken || options.lockKey) {
    const res = await evalRedisScript(
      LUA_FENCED_RECORD_WRITE_SCRIPT,
      [key, options.lockKey || 'asesmerdeka:noop:lock'],
      [options.ownerToken || '', String(options.expectedFenceToken || 0), JSON.stringify(record)]
    );
    const tag = Array.isArray(res.result) ? res.result[0] : 'OK';
    if (tag === 'LOCK_LOST' || tag === 'STALE_FENCE') {
      throw new FencedWriteConflictError();
    }
    return;
  }
  await writeRedisJson(key, record);
}

export function buildWebhookEventKey(eventId) {
  return `asesmerdeka:mayar:event:v1:${String(eventId || '').trim().toUpperCase()}`;
}

export async function getWebhookEventRecord(eventId) {
  const cleanEventId = String(eventId || '').trim().toUpperCase();
  if (!cleanEventId) return null;
  const key = buildWebhookEventKey(cleanEventId);
  const { configured, value } = await fetchRedisJson(key);
  if (!configured) {
    return localWebhookEventStore.get(key) || null;
  }
  return value;
}

export async function saveWebhookEventRecord(eventId, record, options = {}) {
  const cleanEventId = String(eventId || '').trim().toUpperCase();
  if (!cleanEventId) return;
  const key = buildWebhookEventKey(cleanEventId);
  const { configured } = getRedisCredentials();
  if (!configured) {
    if (options.expectedFenceToken) {
      const existing = localWebhookEventStore.get(key);
      if (existing?.fenceToken && existing.fenceToken > options.expectedFenceToken) {
        throw new FencedWriteConflictError();
      }
    }
    localWebhookEventStore.set(key, record);
    return;
  }
  if (options.expectedFenceToken || options.lockKey) {
    const res = await evalRedisScript(
      LUA_FENCED_RECORD_WRITE_SCRIPT,
      [key, options.lockKey || 'asesmerdeka:noop:lock'],
      [options.ownerToken || '', String(options.expectedFenceToken || 0), JSON.stringify(record)]
    );
    const tag = Array.isArray(res.result) ? res.result[0] : 'OK';
    if (tag === 'LOCK_LOST' || tag === 'STALE_FENCE') {
      throw new FencedWriteConflictError();
    }
    return;
  }
  await writeRedisJson(key, record);
}

export function buildResellerPaymentRefKey(paymentRef) {
  return `asesmerdeka:reseller:payment_ref:v1:${String(paymentRef || '').trim().toUpperCase()}`;
}

export async function getResellerPaymentRefRecord(paymentRef) {
  const cleanRef = String(paymentRef || '').trim().toUpperCase();
  if (!cleanRef) return null;
  const key = buildResellerPaymentRefKey(cleanRef);
  const { configured, value } = await fetchRedisJson(key);
  if (!configured) {
    return localResellerPaymentRefStore.get(key) || null;
  }
  return value;
}

export async function saveResellerPaymentRefRecord(paymentRef, record, options = {}) {
  const cleanRef = String(paymentRef || '').trim().toUpperCase();
  if (!cleanRef) return;
  const key = buildResellerPaymentRefKey(cleanRef);
  const { configured } = getRedisCredentials();
  if (!configured) {
    if (options.expectedFenceToken) {
      const existing = localResellerPaymentRefStore.get(key);
      if (existing?.fenceToken && existing.fenceToken > options.expectedFenceToken) {
        throw new FencedWriteConflictError();
      }
    }
    localResellerPaymentRefStore.set(key, record);
    return;
  }
  if (options.expectedFenceToken || options.lockKey) {
    const res = await evalRedisScript(
      LUA_FENCED_RECORD_WRITE_SCRIPT,
      [key, options.lockKey || 'asesmerdeka:noop:lock'],
      [options.ownerToken || '', String(options.expectedFenceToken || 0), JSON.stringify(record)]
    );
    const tag = Array.isArray(res.result) ? res.result[0] : 'OK';
    if (tag === 'LOCK_LOST' || tag === 'STALE_FENCE') {
      throw new FencedWriteConflictError();
    }
    return;
  }
  await writeRedisJson(key, record);
}

export function buildCustomerRenewalRefKey(renewalRef) {
  return `asesmerdeka:reseller:customer_renewal_ref:v1:${String(renewalRef || '').trim().toUpperCase()}`;
}

export async function getCustomerRenewalRefRecord(renewalRef) {
  const cleanRef = String(renewalRef || '').trim().toUpperCase();
  if (!cleanRef) return null;
  const key = buildCustomerRenewalRefKey(cleanRef);
  const { configured, value } = await fetchRedisJson(key);
  if (!configured) {
    return localCustomerRenewalRefStore.get(key) || null;
  }
  return value;
}

export async function saveCustomerRenewalRefRecord(renewalRef, record, options = {}) {
  const cleanRef = String(renewalRef || '').trim().toUpperCase();
  if (!cleanRef) return;
  const key = buildCustomerRenewalRefKey(cleanRef);
  const { configured } = getRedisCredentials();
  if (!configured) {
    if (options.expectedFenceToken) {
      const existing = localCustomerRenewalRefStore.get(key);
      if (existing?.fenceToken && existing.fenceToken > options.expectedFenceToken) {
        throw new FencedWriteConflictError();
      }
    }
    localCustomerRenewalRefStore.set(key, record);
    return;
  }
  if (options.expectedFenceToken || options.lockKey) {
    const res = await evalRedisScript(
      LUA_FENCED_RECORD_WRITE_SCRIPT,
      [key, options.lockKey || 'asesmerdeka:noop:lock'],
      [options.ownerToken || '', String(options.expectedFenceToken || 0), JSON.stringify(record)]
    );
    const tag = Array.isArray(res.result) ? res.result[0] : 'OK';
    if (tag === 'LOCK_LOST' || tag === 'STALE_FENCE') {
      throw new FencedWriteConflictError();
    }
    return;
  }
  await writeRedisJson(key, record);
}

export function generateOrderLicenseCodeServer(planType, seedId) {
  const cleanType = String(planType || '').trim().toLowerCase();
  const prefix =
    cleanType === 'regular_annual'
      ? 'RG26'
      : cleanType === 'reseller' || cleanType === 'reseller_one_time'
      ? 'RS26'
      : cleanType === 'reseller_customer'
      ? 'RC26'
      : cleanType === 'sekolah_pro'
      ? 'SP26'
      : cleanType === 'sekolah'
      ? 'SK26'
      : cleanType === 'pro'
      ? 'GP26'
      : 'GM26';
  const cleanSeed = String(seedId || 'DEFAULT').trim().toUpperCase();

  if (resolveLicenseRuntimeEnvironment() === 'preview') {
    return generateStagingLicenseCode(prefix, `ORD_${cleanSeed}`);
  }

  const cipher1 = computeHash36(`ASM_ORD_SEED_V1:${prefix}:${cleanSeed}`)
    .replace(/[^A-Z0-9]/g, '')
    .padStart(4, 'A')
    .slice(0, 4);
  const cipher2 = computeHash36(`ASM_ENC_C2_V2:${prefix}:${cipher1}:4B3A2918_KEY`)
    .padStart(4, '9')
    .slice(0, 4);
  const sig = computeHash36(`ASM_HMAC_SIG_V2:${prefix}-${cipher1}-${cipher2}:ASESMERDEKA_2026_MASTER`)
    .padStart(4, 'X')
    .slice(0, 4);
  return `ASM-${prefix}-${cipher1}-${cipher2}-${sig}`;
}

export async function getVerifiedTxRecordForOrder(txId, invoiceId, orderRecord = null) {
  const cleanTxId = String(txId || '').trim().toUpperCase();
  const cleanInv = String(invoiceId || '').trim().toUpperCase();

  if (cleanTxId) {
    const directTx = await getWebhookTransactionRecord(cleanTxId);
    if (directTx) return directTx;
  }

  if (cleanInv) {
    const order = orderRecord || (await getPaymentOrderRecord(cleanInv));
    if (order?.transactionId) {
      const cleanOrderTxId = String(order.transactionId).trim().toUpperCase();
      if (cleanOrderTxId && cleanOrderTxId !== cleanTxId) {
        const orderTx = await getWebhookTransactionRecord(cleanOrderTxId);
        if (orderTx) return orderTx;
      }
    }
    if (order && order.status === 'paid' && (order.transactionId || order.paidAmount || order.amount)) {
      return {
        transactionId: order.transactionId || cleanTxId,
        webhookEventId: order.webhookEventId || null,
        orderId: order.orderId || order.invoiceId || cleanInv,
        invoiceId: order.invoiceId || cleanInv,
        licenseCode: order.licenseCode || null,
        planId: order.planId || null,
        planType: order.planType || null,
        amount:
          order.paidAmount !== undefined
            ? order.paidAmount
            : order.amount !== undefined
            ? order.amount
            : order.baseAmount,
        deviceId: order.deviceId || null,
        customerEmail: order.buyerEmail || null,
        status: 'paid',
        verifiedBy: order.verifiedBy || 'persistent_order_registry',
      };
    }

    const { configured } = getRedisCredentials();
    if (!configured) {
      for (const rec of localWebhookTransactionStore.values()) {
        if (!rec) continue;
        const recInv = String(rec.invoiceId || rec.orderId || '').trim().toUpperCase();
        if (recInv === cleanInv) {
          return rec;
        }
      }
    }
  }
  return null;
}

export async function verifyLegacySeatPaymentAuthority(rawCode, seatRecord, expectedMinPrice) {
  if (!seatRecord || typeof seatRecord !== 'object') return false;
  const txId = String(seatRecord.transactionId || '').trim().toUpperCase();
  const invoiceId = String(seatRecord.invoiceId || seatRecord.orderId || '').trim().toUpperCase();
  if (!txId && !invoiceId) return false;

  const order = invoiceId ? await getPaymentOrderRecord(invoiceId) : null;
  const txProof = await getVerifiedTxRecordForOrder(txId, invoiceId, order);
  if (!txProof || txProof.status !== 'paid') return false;

  const validAmount = parseValidPaymentAmount(txProof.amount);
  if (validAmount === null || validAmount < expectedMinPrice) return false;

  const txLicense = normalizeLicenseCode(txProof.licenseCode || order?.licenseCode || '');
  if (txLicense && txLicense !== rawCode) return false;

  return true;
}

const REVOKED_REDIS_KEY = 'asesmerdeka:admin:revoked_licenses:v1';
const REVOKED_STAGING_REDIS_KEY = 'asesmerdeka:admin:revoked_licenses:staging:v1';
export const localRevokedLicensesSet = new Set();
export const localStagingRevokedLicensesSet = new Set();

function resolveRevocationScope(code) {
  if (isStagingLicenseCode(code) || resolveLicenseRuntimeEnvironment() === 'preview') {
    return {
      isStagingScope: true,
      redisKey: REVOKED_STAGING_REDIS_KEY,
      localSet: localStagingRevokedLicensesSet,
    };
  }
  return {
    isStagingScope: false,
    redisKey: REVOKED_REDIS_KEY,
    localSet: localRevokedLicensesSet,
  };
}

export async function isLicenseRevokedInRedis(cleanCode) {
  const code = normalizeLicenseCode(cleanCode);
  if (!code) return false;

  const runtimeEnv = resolveLicenseRuntimeEnvironment();
  // Pada Production, kode staging ditolak karena environment-bound, bukan karena pencabutan Production.
  if (runtimeEnv === 'production' && isStagingLicenseCode(code)) {
    return false;
  }

  const scope = resolveRevocationScope(code);
  if (scope.localSet.has(code)) return true;

  const localRegDeleted = localLicenseRegistryStore.some(
    (l) =>
      l.code === code &&
      l.deleted &&
      (!l.environment || l.environment === (scope.isStagingScope ? 'staging' : 'production'))
  );
  if (localRegDeleted) return true;

  const { configured } = getRedisCredentials();
  if (!configured) {
    return false;
  }

  // 1. Cek daftar hitam eksplisit sesuai scope environment — fail closed on Redis outage
  const revokedRes = await fetchRedisJson(scope.redisKey);
  if (Array.isArray(revokedRes.value) && revokedRes.value.includes(code)) {
    return true;
  }

  // 2. Cek registri terpartisi V2 secara O(1) dengan fallback Legacy V1 — fail closed on Redis outage
  const item = await getRegistryEntryByCodeFromRedis({
    creds: getRedisCredentials(),
    code,
    localStore: localLicenseRegistryStore,
  });
  if (
    item &&
    item.deleted &&
    (!item.environment || item.environment === (scope.isStagingScope ? 'staging' : 'production'))
  ) {
    return true;
  }

  return false;
}

export async function revokeLicenseInRedis(cleanCode) {
  const code = normalizeLicenseCode(cleanCode);
  if (!code) return;

  const scope = resolveRevocationScope(code);
  scope.localSet.add(code);

  const { configured } = getRedisCredentials();
  if (!configured) return;

  const existingRes = await fetchRedisJson(scope.redisKey);
  const list = Array.isArray(existingRes.value) ? [...existingRes.value] : [];
  if (!list.includes(code)) {
    list.push(code);
  }
  await writeRedisJson(scope.redisKey, list);
}

export function buildResellerPolicyFieldsServer(isReseller = false) {
  if (!isReseller) return {};
  return {
    entitlementType: 'reseller_entitlement',
    resellerRights: true,
    renewalRequired: false,
    monthlyFee: 0,
    perCustomerFee: 0,
    wholesalePrice: 0,
    platformCommissionRate: 0,
    revenueDeductionRate: 0,
    customerLimit: null,
    pricingAuthority: 'RESELLER',
  };
}

export function deriveServerPlanMetadataFromPrefix(planPrefix, existing = null) {
  const upperPrefix = String(planPrefix || '').trim().toUpperCase();
  if (upperPrefix === 'RS26' || existing?.planType === 'reseller' || existing?.entitlementType === 'reseller_entitlement') {
    return {
      planType: existing?.planType || 'reseller',
      tier: existing?.tier || 'reseller',
      entitlementType: 'reseller_entitlement',
      resellerRights: existing ? Boolean(existing.resellerRights) : true,
      renewalRequired: false,
    };
  }
  if (upperPrefix === 'RC26' || existing?.planType === 'reseller_customer' || existing?.entitlementType === 'reseller_customer') {
    return {
      planType: 'reseller_customer',
      tier: existing?.tier || 'guru',
      entitlementType: 'reseller_customer',
      resellerRights: false,
      renewalRequired: false,
    };
  }
  if (upperPrefix === 'RG26' || existing?.planType === 'regular_annual' || existing?.entitlementType === 'regular_annual') {
    return {
      planType: 'regular_annual',
      tier: existing?.tier || 'guru',
      entitlementType: 'regular_annual',
      resellerRights: false,
      renewalRequired: true,
    };
  }
  const fallbackTier =
    existing?.tier ||
    (upperPrefix === 'SP26'
      ? 'sekolah_pro'
      : upperPrefix === 'SK26'
      ? 'sekolah'
      : upperPrefix === 'GP26'
      ? 'pro'
      : 'guru');
  const fallbackPlanType =
    upperPrefix === 'SP26'
      ? 'sekolah_pro'
      : upperPrefix === 'SK26'
      ? 'sekolah'
      : upperPrefix === 'GP26' || upperPrefix === 'SL26' || upperPrefix === 'GM26'
      ? 'individu'
      : existing?.planType === 'pro' || existing?.planType === 'solo'
      ? 'individu'
      : existing?.planType || 'individu';
  return {
    planType: fallbackPlanType,
    tier: fallbackTier,
    entitlementType: existing?.entitlementType || 'legacy',
    resellerRights: false,
    renewalRequired: Boolean(existing?.renewalRequired),
  };
}

export async function checkAndClaimServerSeat(cleanCode, deviceId, maxSeats, options = {}) {
  const normalizedCode = normalizeLicenseCode(cleanCode);
  const planPrefix = extractLicensePlanPrefix(normalizedCode);
  const preEnvCheck = validateLicenseEnvironmentBoundary(normalizedCode, null);
  if (!preEnvCheck.allowed) {
    return {
      allowed: false,
      status: preEnvCheck.status || 403,
      forbiddenEnvironment: true,
      reason: preEnvCheck.reason,
      usedSeats: 0,
      maxSeats: Number(maxSeats) || 2,
      message: preEnvCheck.message,
    };
  }

  const cleanDev = String(deviceId || '').trim().toUpperCase();
  const teacherPinOrId = String(options.teacherPin || options.teacherId || '').trim();
  const claimedResellerId = String(options.claimedResellerId || '').trim().toUpperCase();

  return await withDistributedLock(
    [`seat:${normalizedCode}`],
    async ({ lockKeys, ownerToken, fenceToken }) => {
      const existing = await getSeatRecordFromRedis(normalizedCode);

      const postEnvCheck = validateLicenseEnvironmentBoundary(normalizedCode, existing);
      if (!postEnvCheck.allowed) {
        return {
          allowed: false,
          status: postEnvCheck.status || 403,
          forbiddenEnvironment: true,
          reason: postEnvCheck.reason,
          usedSeats: 0,
          maxSeats: Number(existing?.maxSeats) || Number(maxSeats) || 2,
          message: postEnvCheck.message,
        };
      }

      if (options.requireExistingRecord && !existing) {
        return {
          allowed: false,
          paymentUnverified: true,
          reason: 'LEGACY_RECORD_NOT_FOUND',
          lifecycleState: 'unverified',
          usedSeats: 0,
          maxSeats: Number(maxSeats) || 2,
          message: 'Catatan lisensi historis tidak ditemukan pada server.',
        };
      }

      // Server-authoritative reseller & reseller-customer verification (NEVER client-forged)
      if (planPrefix === 'RS26' || existing?.entitlementType === 'reseller_entitlement' || existing?.planType === 'reseller') {
        if (!existing) {
          return {
            allowed: false,
            status: 403,
            resellerUnauthorized: true,
            reason: 'RESELLER_ENTITLEMENT_NOT_AUTHORIZED',
            lifecycleState: 'unverified',
            usedSeats: 0,
            maxSeats: Number(maxSeats) || 2,
            message: 'Kode akses mitra belum diaktifkan melalui proses otorisasi resmi server.',
          };
        }
        if (existing.resellerRights !== true || existing.entitlementType !== 'reseller_entitlement') {
          return {
            allowed: false,
            status: 403,
            resellerUnauthorized: true,
            reason: 'RESELLER_ENTITLEMENT_INVALID',
            lifecycleState: existing.lifecycleState || 'unverified',
            usedSeats: 0,
            maxSeats: Number(existing.maxSeats) || 2,
            message: 'Catatan lisensi ini tidak memiliki hak kemitraan resmi yang sah.',
          };
        }
        if (
          existing.resellerStatus === 'suspended' ||
          existing.suspended === true ||
          existing.lifecycleState === 'suspended'
        ) {
          return {
            allowed: false,
            status: 403,
            suspended: true,
            resellerStatus: 'suspended',
            lifecycleState: 'suspended',
            reason: 'RESELLER_SUSPENDED',
            usedSeats: getEffectiveUsedSeatCount(existing),
            maxSeats: Number(existing.maxSeats) || 2,
            message: 'Status akun mitra saat ini sedang ditangguhkan oleh Administrator. Hubungi Admin resmi untuk informasi lebih lanjut.',
          };
        }
      }

      if (planPrefix === 'RC26' || existing?.entitlementType === 'reseller_customer' || existing?.planType === 'reseller_customer') {
        if (!existing) {
          return {
            allowed: false,
            status: 403,
            reason: 'CUSTOMER_LICENSE_NOT_PROVISIONED',
            lifecycleState: 'unverified',
            usedSeats: 0,
            maxSeats: Number(maxSeats) || 2,
            message: 'Kode lisensi belum terdaftar atau belum diaktifkan. Hubungi Admin atau mitra tempat Anda membeli.',
          };
        }
        if (existing.entitlementType !== 'reseller_customer' || !existing.resellerOwnerId) {
          return {
            allowed: false,
            status: 403,
            reason: 'CUSTOMER_LICENSE_INVALID_OWNER',
            lifecycleState: existing.lifecycleState || 'unverified',
            usedSeats: 0,
            maxSeats: Number(existing.maxSeats) || 2,
            message: 'Catatan pemilik reseller untuk kode lisensi pelanggan ini tidak valid.',
          };
        }
        if (
          claimedResellerId &&
          claimedResellerId !== String(existing.resellerOwnerId).trim().toUpperCase()
        ) {
          return {
            allowed: false,
            status: 403,
            reason: 'RESELLER_ID_MISMATCH',
            lifecycleState: existing.lifecycleState || 'active',
            usedSeats: getEffectiveUsedSeatCount(existing),
            maxSeats: Number(existing.maxSeats) || 2,
            message:
              'Identitas reseller tidak cocok dengan pemilik resmi kode lisensi pelanggan di server.',
          };
        }
      }

      if (existing) {
        const lifecycleCheck = validateSeatRecordLifecycle(existing, {
          requireExplicitLifecycle: Boolean(options.requireExplicitLifecycle),
          hasVerifiedPaymentAuthority: Boolean(options.hasVerifiedPaymentAuthority),
          fallbackMaxSeats: maxSeats,
        });
        if (!lifecycleCheck.allowed) {
          return lifecycleCheck;
        }
      }

      const planMeta = deriveServerPlanMetadataFromPrefix(planPrefix, existing);
      const serverNowMs = Date.now();
      const serverNowIso = new Date(serverNowMs).toISOString();
      const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;
      const isResellerCustomer = planMeta.entitlementType === 'reseller_customer';
      const isRegularAnnual = planMeta.entitlementType === 'regular_annual';
      const existingActivatedAt =
        typeof existing?.activatedAt === 'string' && existing.activatedAt.trim()
          ? existing.activatedAt.trim()
          : null;
      const existingExpiresAt =
        typeof existing?.expiresAt === 'string' && existing.expiresAt.trim()
          ? existing.expiresAt.trim()
          : null;

      const effectiveExpiresAt = isResellerCustomer
        ? existingExpiresAt
        : existing && existing.expiresAt !== undefined
        ? existing.expiresAt
        : planMeta.entitlementType === 'regular_annual'
        ? new Date(serverNowMs + ONE_YEAR_MS).toISOString()
        : null;

      const entitlementExtras = {
        planType: planMeta.planType,
        tier: planMeta.tier,
        entitlementType: planMeta.entitlementType,
        resellerRights: planMeta.resellerRights,
        renewalRequired: planMeta.renewalRequired,
        workspaceGeneration: normalizeWorkspaceGeneration(existing?.workspaceGeneration),
        ...(existing?.resellerId ? { resellerId: existing.resellerId } : {}),
        ...(existing?.resellerStatus ? { resellerStatus: existing.resellerStatus } : {}),
        ...(existing?.resellerOwnerId ? { resellerOwnerId: existing.resellerOwnerId } : {}),
        ...(existing?.resellerOwnerCode ? { resellerOwnerCode: existing.resellerOwnerCode } : {}),
        ...buildResellerPolicyFieldsServer(planMeta.resellerRights),
      };

      const effectiveMaxSeats = Number(existing?.maxSeats) || Number(maxSeats) || 2;
      const isSchool = isSchoolLicenseCodeServer(cleanCode, effectiveMaxSeats, existing);
      const currentSeatRevision = Number(existing?.seatRevision) || 0;
      const primaryLockKey = lockKeys?.[0] || 'asesmerdeka:noop:lock';

      if (!cleanDev && !teacherPinOrId) {
        return {
          allowed: true,
          usedSeats: Math.max(1, getEffectiveUsedSeatCount(existing)),
          maxSeats: effectiveMaxSeats,
          activatedAt: existingActivatedAt,
          expiresAt: effectiveExpiresAt,
          lifecycleState: existing?.lifecycleState || 'active',
          ...entitlementExtras,
        };
      }

      // Jalur Lisensi Kolektif Sekolah: maks 25 Kursi Guru aktif, tiap guru maks 2 perangkat (Laptop + HP)
      if (isSchool) {
        const teacherSeats = existing?.teacherSeats
          ? JSON.parse(JSON.stringify(existing.teacherSeats))
          : {};

        // Migrasi aman jika record lama memiliki devices[] tanpa teacherSeats
        if (
          Object.keys(teacherSeats).length === 0 &&
          Array.isArray(existing?.devices) &&
          existing.devices.length > 0
        ) {
          const nowIso = new Date().toISOString();
          for (const oldDev of existing.devices) {
            const legacyKey = `LEGACY_DEV_${oldDev}`;
            teacherSeats[legacyKey] = {
              teacherKey: legacyKey,
              teacherLabel: legacyKey,
              status: 'active',
              devices: [oldDev],
              maxDevices: MAX_DEVICES_PER_SCHOOL_TEACHER,
              claimedAt: nowIso,
              updatedAt: nowIso,
            };
          }
        }

        let resolvedKey = teacherPinOrId ? normalizeTeacherKeyServer(teacherPinOrId, cleanDev) : '';
        if (!resolvedKey && cleanDev) {
          for (const k of Object.keys(teacherSeats)) {
            if (teacherSeats[k]?.devices?.includes(cleanDev)) {
              resolvedKey = k;
              break;
            }
          }
          if (!resolvedKey) {
            resolvedKey = normalizeTeacherKeyServer('', cleanDev);
          }
        }

        const activeTeachers = Object.values(teacherSeats).filter((t) => t && t.status === 'active');
        const existingTeacher = teacherSeats[resolvedKey];
        const nowIso = new Date().toISOString();

        if (existingTeacher) {
          if (existingTeacher.status === 'disabled') {
            return {
              allowed: false,
              teacherSeatDisabled: true,
              teacherKey: resolvedKey,
              usedSeats: activeTeachers.length,
              maxSeats: effectiveMaxSeats,
              devices: Array.isArray(existing?.devices) ? existing.devices : [],
              message: `Kursi guru "${resolvedKey}" telah dinonaktifkan oleh Admin Sekolah. Hubungi Admin Sekolah untuk aktivasi kembali.`,
            };
          }

          if (cleanDev && existingTeacher.devices.includes(cleanDev)) {
            const unionDevices = getActiveTeacherDevicesUnionServer(teacherSeats);
            return {
              allowed: true,
              usedSeats: activeTeachers.length,
              maxSeats: effectiveMaxSeats,
              devices: unionDevices,
              teacherKey: resolvedKey,
              teacherUsedDevices: existingTeacher.devices.length,
              teacherMaxDevices: MAX_DEVICES_PER_SCHOOL_TEACHER,
              lifecycleState: 'active',
              expiresAt: existing?.expiresAt ?? null,
            };
          }

          if (existingTeacher.devices.length >= MAX_DEVICES_PER_SCHOOL_TEACHER) {
            return {
              allowed: false,
              seatLimitExceeded: true,
              teacherDeviceLimitExceeded: true,
              teacherKey: resolvedKey,
              teacherUsedDevices: existingTeacher.devices.length,
              teacherMaxDevices: MAX_DEVICES_PER_SCHOOL_TEACHER,
              usedSeats: activeTeachers.length,
              maxSeats: effectiveMaxSeats,
              devices: Array.isArray(existing?.devices) ? existing.devices : [],
              message: `Batas maksimal ${MAX_DEVICES_PER_SCHOOL_TEACHER} perangkat (1 Laptop + 1 HP) untuk guru "${resolvedKey}" telah penuh (${existingTeacher.devices.length}/${MAX_DEVICES_PER_SCHOOL_TEACHER}).`,
            };
          }

          if (cleanDev) {
            existingTeacher.devices.push(cleanDev);
          }
          existingTeacher.updatedAt = nowIso;
          const unionDevices = getActiveTeacherDevicesUnionServer(teacherSeats);

          const updatedRecord = {
            ...(existing || {}),
            licenseCode: normalizedCode,
            customerId: existing?.customerId || deriveCustomerIdFromLicenseCode(cleanCode),
            workspaceGeneration: normalizeWorkspaceGeneration(existing?.workspaceGeneration),
            workspaceCleanupState: existing?.workspaceCleanupState || 'active_or_retained',
            environment: isStagingLicenseCode(normalizedCode) ? 'staging' : existing?.environment || 'production',
            planType: existing?.planType || 'sekolah',
            maxSeats: effectiveMaxSeats,
            maxDevicesPerTeacher: MAX_DEVICES_PER_SCHOOL_TEACHER,
            devices: unionDevices,
            teacherSeats,
            usedSeats: activeTeachers.length,
            lifecycleState: 'active',
            seatRevision: currentSeatRevision + 1,
            fenceToken,
            updatedAt: nowIso,
          };
          const casRes = await atomicSaveSeatRecordWithCas({
            cleanCode,
            lockKey: primaryLockKey,
            ownerToken,
            expectedFenceToken: fenceToken,
            expectedSeatRevision: currentSeatRevision,
            maxSeatsLimit: effectiveMaxSeats,
            nextRecord: updatedRecord,
          });
          if (!casRes.ok) {
            if (casRes.reason === 'LOCK_LOST' || casRes.reason === 'STALE_FENCE') {
              throw new FencedWriteConflictError();
            }
            return {
              allowed: false,
              conflict: true,
              reason: 'CONCURRENT_SEAT_CONFLICT',
              usedSeats: getEffectiveUsedSeatCount(existing),
              maxSeats: effectiveMaxSeats,
              message: 'Terjadi bentrokan klaim kursi secara bersamaan. Silakan muat ulang status lisensi.',
            };
          }

          await autoRegisterLicenseInAdminRegistry({
            code: cleanCode,
            maxSeats: effectiveMaxSeats,
            deviceId: cleanDev,
            teacherSeats,
            usedSeats: activeTeachers.length,
            lifecycleState: 'active',
            expiresAt: existing?.expiresAt ?? null,
          });

          return {
            allowed: true,
            usedSeats: activeTeachers.length,
            maxSeats: effectiveMaxSeats,
            devices: unionDevices,
            teacherKey: resolvedKey,
            teacherUsedDevices: existingTeacher.devices.length,
            teacherMaxDevices: MAX_DEVICES_PER_SCHOOL_TEACHER,
            lifecycleState: 'active',
            workspaceGeneration: normalizeWorkspaceGeneration(existing?.workspaceGeneration),
            expiresAt: existing?.expiresAt ?? null,
          };
        }

        // Guru baru pada lisensi sekolah
        if (activeTeachers.length >= effectiveMaxSeats) {
          return {
            allowed: false,
            seatLimitExceeded: true,
            usedSeats: activeTeachers.length,
            maxSeats: effectiveMaxSeats,
            devices: Array.isArray(existing?.devices) ? existing.devices : [],
            message: `Aktivasi Ditolak! Kuota ${effectiveMaxSeats} kursi guru pada Lisensi Kolektif Sekolah ini sudah penuh (${activeTeachers.length}/${effectiveMaxSeats} guru).`,
          };
        }

        teacherSeats[resolvedKey] = {
          teacherKey: resolvedKey,
          teacherLabel: teacherPinOrId || resolvedKey,
          status: 'active',
          devices: cleanDev ? [cleanDev] : [],
          maxDevices: MAX_DEVICES_PER_SCHOOL_TEACHER,
          claimedAt: nowIso,
          updatedAt: nowIso,
        };

        const nextActiveCount = activeTeachers.length + 1;
        const unionDevices = getActiveTeacherDevicesUnionServer(teacherSeats);
        const updatedRecord = {
          ...(existing || {}),
          licenseCode: normalizedCode,
          customerId: existing?.customerId || deriveCustomerIdFromLicenseCode(cleanCode),
          workspaceGeneration: normalizeWorkspaceGeneration(existing?.workspaceGeneration),
          workspaceCleanupState: existing?.workspaceCleanupState || 'active_or_retained',
          environment: isStagingLicenseCode(normalizedCode) ? 'staging' : existing?.environment || 'production',
          planType: existing?.planType || 'sekolah',
          maxSeats: effectiveMaxSeats,
          maxDevicesPerTeacher: MAX_DEVICES_PER_SCHOOL_TEACHER,
          devices: unionDevices,
          teacherSeats,
          usedSeats: nextActiveCount,
          lifecycleState: 'active',
          seatRevision: currentSeatRevision + 1,
          fenceToken,
          updatedAt: nowIso,
        };
        const casRes = await atomicSaveSeatRecordWithCas({
          cleanCode,
          lockKey: primaryLockKey,
          ownerToken,
          expectedFenceToken: fenceToken,
          expectedSeatRevision: currentSeatRevision,
          maxSeatsLimit: effectiveMaxSeats,
          nextRecord: updatedRecord,
        });
        if (!casRes.ok) {
          if (casRes.reason === 'LOCK_LOST' || casRes.reason === 'STALE_FENCE') {
            throw new FencedWriteConflictError();
          }
          return {
            allowed: false,
            seatLimitExceeded: casRes.reason === 'QUOTA_EXCEEDED',
            conflict: true,
            reason: casRes.reason === 'QUOTA_EXCEEDED' ? 'SEAT_LIMIT_EXCEEDED' : 'CONCURRENT_SEAT_CONFLICT',
            usedSeats: activeTeachers.length,
            maxSeats: effectiveMaxSeats,
            message: 'Kuota kursi guru berubah saat diproses bersamaan. Aktivasi dibatalkan agar kuota tidak terlampaui.',
          };
        }

        await autoRegisterLicenseInAdminRegistry({
          code: cleanCode,
          maxSeats: effectiveMaxSeats,
          deviceId: cleanDev,
          teacherSeats,
          usedSeats: nextActiveCount,
          lifecycleState: 'active',
          expiresAt: existing?.expiresAt ?? null,
        });

        return {
          allowed: true,
          usedSeats: nextActiveCount,
          maxSeats: effectiveMaxSeats,
          devices: unionDevices,
          teacherKey: resolvedKey,
          teacherUsedDevices: cleanDev ? 1 : 0,
          teacherMaxDevices: MAX_DEVICES_PER_SCHOOL_TEACHER,
          lifecycleState: 'active',
          workspaceGeneration: normalizeWorkspaceGeneration(existing?.workspaceGeneration),
          expiresAt: existing?.expiresAt ?? null,
        };
      }

      // Jalur Lisensi Individu / Biasa / Reseller / Pelanggan Reseller (1 atau 2 perangkat pribadi)
      const devices = Array.isArray(existing?.devices) ? [...existing.devices] : [];

      if (devices.includes(cleanDev)) {
        await autoRegisterLicenseInAdminRegistry({
          code: cleanCode,
          maxSeats: effectiveMaxSeats,
          deviceId: cleanDev,
          planType: planMeta.planType,
          tier: planMeta.tier,
          lifecycleState: 'active',
          activatedAt: existingActivatedAt || undefined,
          expiresAt: effectiveExpiresAt,
        });
        return {
          allowed: true,
          usedSeats: devices.length,
          maxSeats: effectiveMaxSeats,
          devices,
          lifecycleState: 'active',
          activatedAt: existingActivatedAt,
          expiresAt: effectiveExpiresAt,
          ...entitlementExtras,
        };
      }

      if (devices.length >= effectiveMaxSeats) {
        return {
          allowed: false,
          seatLimitExceeded: true,
          usedSeats: devices.length,
          maxSeats: effectiveMaxSeats,
          devices,
          message: `Kode lisensi ini telah mencapai batas maksimal perangkat (${devices.length}/${effectiveMaxSeats} perangkat: 1 Laptop + 1 HP). Hubungi Admin atau mitra tempat Anda membeli apabila berganti perangkat.`,
        };
      }

      const devicesCountBeforePush = devices.length;
      devices.push(cleanDev);
      const isAnnualCustomer = isResellerCustomer || isRegularAnnual;
      const resolvedActivatedAt = isAnnualCustomer
        ? existingActivatedAt || serverNowIso
        : existingActivatedAt || undefined;
      const isFirstUnexplicitAnnualActivation =
        isRegularAnnual &&
        devicesCountBeforePush === 0 &&
        !existingActivatedAt &&
        !existing?.explicitExpiresAt;
      const resolvedExpiresAt = isResellerCustomer
        ? existingExpiresAt || new Date(serverNowMs + ONE_YEAR_MS).toISOString()
        : isFirstUnexplicitAnnualActivation
        ? new Date(serverNowMs + ONE_YEAR_MS).toISOString()
        : effectiveExpiresAt;
      const resolvedRetentionDeadline = computeRetentionDeadlineIso(resolvedExpiresAt);

      const updatedRecord = {
        ...(existing || {}),
        licenseCode: normalizedCode,
        customerId: existing?.customerId || deriveCustomerIdFromLicenseCode(cleanCode),
        workspaceGeneration: normalizeWorkspaceGeneration(existing?.workspaceGeneration),
        workspaceCleanupState: existing?.workspaceCleanupState || 'active_or_retained',
        environment: isStagingLicenseCode(normalizedCode) ? 'staging' : existing?.environment || 'production',
        ...entitlementExtras,
        maxSeats: effectiveMaxSeats,
        devices,
        usedSeats: devices.length,
        lifecycleState: 'active',
        ...(resolvedActivatedAt ? { activatedAt: resolvedActivatedAt } : {}),
        ...(resolvedExpiresAt !== undefined
          ? {
              expiresAt: resolvedExpiresAt,
              ...(isFirstUnexplicitAnnualActivation ? { explicitExpiresAt: false } : {}),
            }
          : {}),
        ...(resolvedRetentionDeadline ? { retentionDeadline: resolvedRetentionDeadline } : {}),
        seatRevision: currentSeatRevision + 1,
        fenceToken,
        updatedAt: serverNowIso,
      };
      const casRes = await atomicSaveSeatRecordWithCas({
        cleanCode,
        lockKey: primaryLockKey,
        ownerToken,
        expectedFenceToken: fenceToken,
        expectedSeatRevision: currentSeatRevision,
        maxSeatsLimit: effectiveMaxSeats,
        nextRecord: updatedRecord,
      });
      if (!casRes.ok) {
        if (casRes.reason === 'LOCK_LOST' || casRes.reason === 'STALE_FENCE') {
          throw new FencedWriteConflictError();
        }
        return {
          allowed: false,
          seatLimitExceeded: casRes.reason === 'QUOTA_EXCEEDED',
          conflict: true,
          reason: casRes.reason === 'QUOTA_EXCEEDED' ? 'SEAT_LIMIT_EXCEEDED' : 'CONCURRENT_SEAT_CONFLICT',
          usedSeats: devices.length - 1,
          maxSeats: effectiveMaxSeats,
          message: 'Klaim perangkat gagal karena perubahan bersamaan di server. Silakan coba lagi.',
        };
      }

      await autoRegisterLicenseInAdminRegistry({
        code: cleanCode,
        maxSeats: effectiveMaxSeats,
        deviceId: cleanDev,
        planType: planMeta.planType,
        tier: planMeta.tier,
        lifecycleState: 'active',
        activatedAt: resolvedActivatedAt,
        expiresAt: resolvedExpiresAt,
      });

      return {
        allowed: true,
        usedSeats: devices.length,
        maxSeats: effectiveMaxSeats,
        devices,
        lifecycleState: 'active',
        activatedAt: resolvedActivatedAt ?? null,
        expiresAt: resolvedExpiresAt,
        ...entitlementExtras,
      };
    },
    { ttlMs: options.ttlMs, waitTimeoutMs: options.waitTimeoutMs }
  );
}

export async function autoRegisterLicenseInAdminRegistry({
  code,
  maxSeats,
  deviceId,
  label,
  planType,
  tier,
  teacherSeats,
  usedSeats: explicitUsedSeats,
  lifecycleState,
  activatedAt,
  expiresAt,
  transactionId,
}) {
  const cleanCode = normalizeLicenseCode(code);
  if (!cleanCode) return;

  const envCheck = validateLicenseEnvironmentBoundary(cleanCode, null);
  if (!envCheck.allowed) {
    return;
  }
  const codeEnvironment = isStagingLicenseCode(cleanCode) ? 'staging' : 'production';
  const planPrefix = extractLicensePlanPrefix(cleanCode);

  const derivedPlanType =
    planType ||
    (planPrefix === 'RS26'
      ? 'reseller'
      : planPrefix === 'RC26'
      ? 'reseller_customer'
      : planPrefix === 'RG26'
      ? 'regular_annual'
      : planPrefix === 'SP26'
      ? 'sekolah_pro'
      : planPrefix === 'SK26' || maxSeats >= 25
      ? 'sekolah'
      : planPrefix === 'GP26'
      ? 'pro'
      : planPrefix === 'SL26'
      ? 'solo'
      : 'individu');

  const derivedTier =
    tier ||
    (derivedPlanType === 'reseller'
      ? 'reseller'
      : derivedPlanType === 'sekolah_pro'
      ? 'sekolah_pro'
      : derivedPlanType === 'sekolah'
      ? 'sekolah'
      : derivedPlanType === 'pro'
      ? 'pro'
      : 'guru');

  const derivedMaxSeats = Number(maxSeats) || (derivedPlanType.includes('sekolah') ? 25 : 2);
  const nowIso = new Date().toISOString();

  function applyRegistryUpdate(list) {
    const idx = list.findIndex((l) => l.code === cleanCode);
    if (idx >= 0) {
      const target = list[idx];
      target.updatedAt = nowIso;
      if (label) target.label = label;
      if (planType) target.planType = planType;
      if (tier) target.tier = tier;
      if (activatedAt && !target.activatedAt) target.activatedAt = activatedAt;
      if (expiresAt !== undefined) target.expiresAt = expiresAt;
      if (transactionId) target.transactionId = transactionId;
      if (teacherSeats) target.teacherSeats = teacherSeats;
      if (deviceId) {
        if (!Array.isArray(target.devices)) target.devices = [];
        if (!target.devices.includes(deviceId)) {
          target.devices.push(deviceId);
        }
      }
      target.usedSeats =
        typeof explicitUsedSeats === 'number'
          ? explicitUsedSeats
          : teacherSeats
          ? Object.values(teacherSeats).filter((t) => t && t.status === 'active').length
          : Array.isArray(target.devices)
          ? target.devices.length
          : 0;
      target.status = target.usedSeats > 0 ? 'aktif' : 'belum_aktif';
      target.lifecycleState = lifecycleState || (target.usedSeats > 0 ? 'active' : target.lifecycleState || 'paid');
    } else {
      const initialUsed =
        typeof explicitUsedSeats === 'number' ? explicitUsedSeats : deviceId ? 1 : 0;
      list.unshift({
        code: cleanCode,
        environment: codeEnvironment,
        label: label || `Aktivasi Mandiri (${deviceId || 'Perangkat'})`,
        planType: derivedPlanType,
        tier: derivedTier,
        maxSeats: derivedMaxSeats,
        createdAt: nowIso,
        updatedAt: nowIso,
        usedSeats: initialUsed,
        devices: deviceId ? [deviceId] : [],
        ...(teacherSeats ? { teacherSeats } : {}),
        status: initialUsed > 0 ? 'aktif' : 'belum_aktif',
        lifecycleState: lifecycleState || (initialUsed > 0 ? 'active' : 'paid'),
        ...(activatedAt ? { activatedAt } : {}),
        ...(expiresAt !== undefined ? { expiresAt } : {}),
        ...(transactionId ? { transactionId } : {}),
      });
    }
  }

  const { configured } = assertRedisConfiguredForProduction(getRedisCredentials());
  if (!configured) {
    applyRegistryUpdate(localLicenseRegistryStore);
    return;
  }

  const computedUsed =
    typeof explicitUsedSeats === 'number'
      ? explicitUsedSeats
      : teacherSeats
      ? Object.values(teacherSeats).filter((t) => t && t.status === 'active').length
      : deviceId
      ? 1
      : 0;
  const resolvedLifecycle = lifecycleState || (computedUsed > 0 ? 'active' : 'paid');
  const patchPayload = {
    code: cleanCode,
    updatedAt: nowIso,
    label: label || '',
    planType: planType || '',
    tier: tier || '',
    activatedAt: activatedAt || '',
    hasExpiresAt: expiresAt !== undefined,
    expiresAt: expiresAt !== undefined ? expiresAt : null,
    transactionId: transactionId || '',
    ...(teacherSeats ? { teacherSeats } : {}),
    devices: deviceId ? [deviceId] : [],
    usedSeats: computedUsed,
    status: computedUsed > 0 ? 'aktif' : 'belum_aktif',
    lifecycleState: resolvedLifecycle,
    newEntry: {
      code: cleanCode,
      environment: codeEnvironment,
      label: label || `Aktivasi Mandiri (${deviceId || 'Perangkat'})`,
      planType: derivedPlanType,
      tier: derivedTier,
      maxSeats: derivedMaxSeats,
      createdAt: nowIso,
      updatedAt: nowIso,
      usedSeats: computedUsed,
      devices: deviceId ? [deviceId] : [],
      ...(teacherSeats ? { teacherSeats } : {}),
      status: computedUsed > 0 ? 'aktif' : 'belum_aktif',
      lifecycleState: resolvedLifecycle,
      ...(activatedAt ? { activatedAt } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(transactionId ? { transactionId } : {}),
    },
  };

  await upsertPartitionedRegistryEntry({
    creds: getRedisCredentials(),
    evalScriptFn: evalRedisScript,
    patch: patchPayload,
    localStore: localLicenseRegistryStore,
  });
}

export function verifyLegacyProductionSerialOrDeviceCode(cleanCode, deviceId) {
  const normalized = normalizeLicenseCode(cleanCode);
  if (!normalized) return null;

  // Tolak permanen seluruh kode lama (PRO-MERDEKA-... atau ASES-...)
  if (normalized.startsWith('PRO-MERDEKA-') || normalized.startsWith('ASES-')) {
    return null;
  }

  // Tolak secara eksplisit seluruh format lisensi staging (ASM-STG1-* / ASM-STG2-*) agar tidak pernah lolos verifier legacy
  if (isStagingLicenseCode(normalized)) {
    return null;
  }

  if (deviceId) {
    const cleanDev = String(deviceId).trim().toUpperCase();
    const expectedDevCheck = computeHash36(`ASESMERDEKA-PRO-DEVICE:${cleanDev}:2026`).slice(0, 6);
    if (normalized === `ASM-DV26-${expectedDevCheck}`) {
      return { valid: true, planType: 'individu', tier: 'guru', maxSeats: 1, environment: 'production', formatVersion: 'DV26' };
    }
  }

  const parts = normalized.split('-');

  // Format Terenkripsi Legacy/Production: ASM-<PREFIX>-<CIPHER1>-<CIPHER2>-<SIG>
  if (parts.length === 5 && parts[0] === 'ASM') {
    const prefix = parts[1];
    const cipher1 = parts[2];
    const cipher2 = parts[3];
    const providedSig = parts[4];

    if (
      LEGACY_PLAN_PREFIXES.includes(prefix) &&
      cipher1.length === 4 &&
      cipher2.length === 4 &&
      providedSig.length === 4
    ) {
      const expectedCipher2 = computeHash36(`ASM_ENC_C2_V2:${prefix}:${cipher1}:4B3A2918_KEY`)
        .padStart(4, '9')
        .slice(0, 4);
      const expectedSig = computeHash36(
        `ASM_HMAC_SIG_V2:${prefix}-${cipher1}-${cipher2}:ASESMERDEKA_2026_MASTER`
      )
        .padStart(4, 'X')
        .slice(0, 4);

      if (cipher2 === expectedCipher2 && providedSig === expectedSig) {
        if (prefix === 'RG26') {
          return {
            valid: true,
            planType: 'regular_annual',
            tier: 'guru',
            entitlementType: 'regular_annual',
            resellerRights: false,
            maxSeats: 2,
            environment: 'production',
            formatVersion: 'V2',
          };
        }
        if (prefix === 'RS26') {
          return {
            valid: true,
            planType: 'reseller',
            tier: 'reseller',
            entitlementType: 'reseller_entitlement',
            resellerRights: true,
            maxSeats: 2,
            environment: 'production',
            formatVersion: 'V2',
          };
        }
        if (prefix === 'RC26') {
          return {
            valid: true,
            planType: 'reseller_customer',
            tier: 'guru',
            entitlementType: 'reseller_customer',
            resellerRights: false,
            maxSeats: 2,
            environment: 'production',
            formatVersion: 'V2',
          };
        }
        if (prefix === 'SK26') {
          return { valid: true, planType: 'sekolah', tier: 'sekolah', entitlementType: 'legacy', resellerRights: false, maxSeats: 25, environment: 'production', formatVersion: 'V2' };
        }
        if (prefix === 'SP26') {
          return { valid: true, planType: 'sekolah', tier: 'sekolah_pro', entitlementType: 'legacy', resellerRights: false, maxSeats: 25, environment: 'production', formatVersion: 'V2' };
        }
        if (prefix === 'GP26') {
          return { valid: true, planType: 'individu', tier: 'pro', entitlementType: 'legacy', resellerRights: false, maxSeats: 2, environment: 'production', formatVersion: 'V2' };
        }
        if (prefix === 'SL26') {
          return { valid: true, planType: 'individu', tier: 'guru', entitlementType: 'legacy', resellerRights: false, maxSeats: 1, environment: 'production', formatVersion: 'V2' };
        }
        return { valid: true, planType: 'individu', tier: 'guru', entitlementType: 'legacy', resellerRights: false, maxSeats: 2, environment: 'production', formatVersion: 'V2' };
      }
    }
  }

  return null;
}

export function verifyInternalSerialOrDeviceCode(cleanCode, deviceId, options = {}) {
  const normalized = normalizeLicenseCode(cleanCode);
  if (!normalized) return null;

  const runtimeEnv = options.runtimeEnv || resolveLicenseRuntimeEnvironment();

  if (runtimeEnv === 'production') {
    if (isStagingLicenseCode(normalized)) {
      return null;
    }
    return verifyLegacyProductionSerialOrDeviceCode(normalized, deviceId);
  }

  if (runtimeEnv === 'preview') {
    if (!isStagingLicenseCode(normalized)) {
      return null;
    }
    return verifyStagingLicenseCode(normalized, { ...options, runtimeEnv });
  }

  if (isStagingLicenseCode(normalized)) {
    return verifyStagingLicenseCode(normalized, { ...options, runtimeEnv });
  }

  return verifyLegacyProductionSerialOrDeviceCode(normalized, deviceId);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ valid: false, message: 'Metode HTTP tidak diizinkan. Gunakan POST.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const rawCode = normalizeLicenseCode(body.licenseCode || '');
    const _deviceId = (body.deviceId || '').trim();
    const teacherPin = String(body.teacherPin || body.teacherId || '').trim();
    const action = String(body.action || 'verify').trim().toLowerCase();

    // Action: request_lynk_claim_otp — Self-service OTP email verification untuk klaim pesanan Lynk.id
    if (action === 'request_lynk_claim_otp') {
      const cleanRefId = normalizeLynkRefId(body.refId || body.orderId || '');
      const cleanEmail = normalizeEmailAddress(body.email || body.buyerEmail || '');
      if (!cleanRefId || !cleanEmail) {
        return res.status(400).json({
          ok: false,
          reason: 'INVALID_CLAIM_INPUT',
          message: 'Nomor pesanan (Ref ID) dan email pembelian yang valid wajib diisi.',
        });
      }

      assertRedisConfiguredForProduction(getRedisCredentials());
      const fwdIp = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
      const clientIp = fwdIp || String(req?.socket?.remoteAddress || req?.ip || 'local').trim();
      const rlScope = `${clientIp}:${cleanRefId}`;
      const rlCheck = await checkLynkClaimRateLimit(rlScope, 5, 15 * 60 * 1000);
      if (!rlCheck.allowed) {
        res.setHeader('Retry-After', String(rlCheck.retryAfterSeconds));
        return res.status(429).json({
          ok: false,
          rateLimited: true,
          reason: 'CLAIM_RATE_LIMITED',
          retryAfterSeconds: rlCheck.retryAfterSeconds,
          message: `Terlalu banyak percobaan klaim pesanan. Coba lagi dalam ${rlCheck.retryAfterSeconds} detik.`,
        });
      }
      await recordLynkClaimRateLimitAttempt(rlScope, 15 * 60 * 1000);

      const order = await getLynkOrderRecord(cleanRefId);
      const runtimeEnv = resolveLicenseRuntimeEnvironment();
      const orderEnv = String(order?.environment || 'production').toLowerCase();
      const envMatches =
        runtimeEnv === 'preview'
          ? orderEnv === 'staging'
          : runtimeEnv === 'production'
          ? orderEnv === 'production'
          : true;

      const emailHash = hashNormalizedEmail(cleanEmail);
      const isMatch =
        Boolean(order) &&
        order.status === 'issued' &&
        Boolean(order.licenseCode) &&
        envMatches &&
        Boolean(order.customerEmailHash) &&
        timingSafeEqualHexOrString(emailHash, order.customerEmailHash);

      if (!isMatch) {
        return res.status(404).json({
          ok: false,
          reason: 'ORDER_NOT_FOUND_OR_MISMATCH',
          message: 'Pesanan tidak ditemukan atau email tidak sesuai dengan data pembelian Lynk.id.',
        });
      }

      const otpCode = String(crypto.randomInt(100000, 1000000));
      const otpHash = crypto
        .createHash('sha256')
        .update(`${cleanRefId}:${emailHash}:${otpCode}`, 'utf8')
        .digest('hex');
      const nowMs = Date.now();
      const expiresAt = new Date(nowMs + 10 * 60 * 1000).toISOString();

      await saveLynkClaimOtpRecord(
        cleanRefId,
        {
          refId: cleanRefId,
          emailHash,
          otpHash,
          attempts: 0,
          maxAttempts: 5,
          createdAt: new Date(nowMs).toISOString(),
          expiresAt,
        },
        600
      );

      const delivery = await sendClaimOtpEmail({
        toEmail: cleanEmail,
        customerName: order.customerName || '',
        otpCode,
        refId: cleanRefId,
        expiresMinutes: 10,
      });

      if (delivery.status !== 'sent') {
        await deleteLynkClaimOtpRecord(cleanRefId);
        return res.status(503).json({
          ok: false,
          reason: 'EMAIL_DELIVERY_UNAVAILABLE',
          message:
            'Pengiriman email OTP sedang tidak tersedia. Silakan hubungi Admin melalui WhatsApp dengan menyertakan Nomor Pesanan Anda.',
        });
      }

      return res.status(200).json({
        ok: true,
        otpSent: true,
        refId: cleanRefId,
        recipientMasked: maskEmailAddress(cleanEmail),
        expiresInSeconds: 600,
        message: 'Kode OTP 6 digit telah dikirim ke email pembelian Anda.',
      });
    }

    // Action: verify_lynk_claim_otp — Verifikasi OTP 6 digit sekali pakai & kembalikan kode lisensi pesanan
    if (action === 'verify_lynk_claim_otp') {
      const cleanRefId = normalizeLynkRefId(body.refId || body.orderId || '');
      const cleanEmail = normalizeEmailAddress(body.email || body.buyerEmail || '');
      const cleanOtp = String(body.otpCode || body.otp || '').replace(/\s+/g, '');
      if (!cleanRefId || !cleanEmail || !/^\d{6}$/.test(cleanOtp)) {
        return res.status(400).json({
          ok: false,
          reason: 'INVALID_OTP_INPUT',
          message: 'Nomor pesanan, email pembelian, dan kode OTP 6 digit wajib diisi dengan benar.',
        });
      }

      assertRedisConfiguredForProduction(getRedisCredentials());
      const fwdIp = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
      const clientIp = fwdIp || String(req?.socket?.remoteAddress || req?.ip || 'local').trim();
      const rlScope = `verify:${clientIp}:${cleanRefId}`;
      const rlCheck = await checkLynkClaimRateLimit(rlScope, 5, 15 * 60 * 1000);
      if (!rlCheck.allowed) {
        res.setHeader('Retry-After', String(rlCheck.retryAfterSeconds));
        return res.status(429).json({
          ok: false,
          rateLimited: true,
          reason: 'CLAIM_RATE_LIMITED',
          retryAfterSeconds: rlCheck.retryAfterSeconds,
          message: `Terlalu banyak percobaan verifikasi OTP. Coba lagi dalam ${rlCheck.retryAfterSeconds} detik.`,
        });
      }

      const otpRec = await getLynkClaimOtpRecord(cleanRefId);
      if (!otpRec || !otpRec.otpHash || !otpRec.expiresAt || Date.now() > Date.parse(otpRec.expiresAt)) {
        if (otpRec) await deleteLynkClaimOtpRecord(cleanRefId);
        return res.status(401).json({
          ok: false,
          reason: 'OTP_EXPIRED_OR_NOT_FOUND',
          message: 'Kode OTP tidak ditemukan atau sudah kedaluwarsa. Silakan minta kode OTP baru.',
        });
      }

      const emailHash = hashNormalizedEmail(cleanEmail);
      const expectedOtpHash = crypto
        .createHash('sha256')
        .update(`${cleanRefId}:${emailHash}:${cleanOtp}`, 'utf8')
        .digest('hex');

      const emailOk = timingSafeEqualHexOrString(emailHash, otpRec.emailHash);
      const otpOk = timingSafeEqualHexOrString(expectedOtpHash, otpRec.otpHash);

      if (!emailOk || !otpOk) {
        const nextAttempts = Number(otpRec.attempts || 0) + 1;
        const maxAttempts = Number(otpRec.maxAttempts || 5);
        await recordLynkClaimRateLimitAttempt(rlScope, 15 * 60 * 1000);
        if (nextAttempts >= maxAttempts) {
          await deleteLynkClaimOtpRecord(cleanRefId);
          return res.status(401).json({
            ok: false,
            reason: 'OTP_MAX_ATTEMPTS_EXCEEDED',
            remainingAttempts: 0,
            message: 'Kode OTP salah melebihi batas maksimal. Silakan minta kode OTP baru.',
          });
        }
        await saveLynkClaimOtpRecord(
          cleanRefId,
          { ...otpRec, attempts: nextAttempts },
          Math.max(30, Math.ceil((Date.parse(otpRec.expiresAt) - Date.now()) / 1000))
        );
        return res.status(401).json({
          ok: false,
          reason: 'INVALID_OTP',
          remainingAttempts: maxAttempts - nextAttempts,
          message: `Kode OTP tidak sesuai. Sisa percobaan: ${maxAttempts - nextAttempts}.`,
        });
      }

      // Single-use OTP: delete immediately upon verification
      await deleteLynkClaimOtpRecord(cleanRefId);

      const order = await getLynkOrderRecord(cleanRefId);
      const runtimeEnv = resolveLicenseRuntimeEnvironment();
      const orderEnv = String(order?.environment || 'production').toLowerCase();
      const envMatches =
        runtimeEnv === 'preview'
          ? orderEnv === 'staging'
          : runtimeEnv === 'production'
          ? orderEnv === 'production'
          : true;

      if (
        !order ||
        order.status !== 'issued' ||
        !order.licenseCode ||
        !envMatches ||
        (await isLicenseRevokedInRedis(order.licenseCode))
      ) {
        return res.status(404).json({
          ok: false,
          reason: 'ORDER_UNAVAILABLE',
          message: 'Lisensi untuk pesanan ini tidak tersedia atau telah dicabut. Hubungi Admin.',
        });
      }

      const nowIso = new Date().toISOString();
      await saveLynkOrderRecord(cleanRefId, {
        ...order,
        lastClaimedAt: nowIso,
        updatedAt: nowIso,
      });

      return res.status(200).json({
        ok: true,
        claimed: true,
        refId: cleanRefId,
        planId: order.planId,
        environment: order.environment || 'production',
        licenseCode: order.licenseCode,
        message: 'Verifikasi OTP berhasil. Kode lisensi Anda siap diaktifkan.',
      });
    }

    // Action: create_payment_order — Server menetapkan paket, harga resmi, & invoiceId awal ('pending_payment')
    if (action === 'create_payment_order') {
      const requestedProvider = String(body.provider || '').trim().toLowerCase();
      const requestedMayarInvoiceId = String(body.mayarInvoiceId || '').trim().toUpperCase();
      if (
        body.createMayarInvoice === true ||
        Boolean(requestedMayarInvoiceId) ||
        requestedProvider === 'mayar'
      ) {
        return res.status(410).json({
          ok: false,
          retired: true,
          provider: 'mayar',
          reason: 'MAYAR_DECOMMISSIONED',
          message:
            'Pembuatan transaksi atau invoice Mayar telah dipensiunkan permanen. Pembelian lisensi saat ini dilayani melalui WhatsApp Admin.',
        });
      }

      const planId = String(body.planId || '').trim();
      if (LEGACY_SERVER_PLAN_CATALOG[planId]) {
        return res.status(400).json({
          ok: false,
          retired: true,
          reason: 'LEGACY_PLAN_RETIRED',
          retiredPlanId: planId,
          message: `Paket lama '${planId}' sudah tidak tersedia untuk pembelian baru. Pilih 'regular_annual' (AsesMerdeka Personal) atau 'reseller_one_time' (AsesMerdeka Mitra).`,
        });
      }
      const planSpec = SERVER_PLAN_CATALOG[planId];
      if (!planSpec) {
        return res.status(400).json({
          ok: false,
          reason: 'INVALID_PLAN',
          message: `Paket lisensi '${planId}' tidak dikenal.`,
        });
      }

      const now = new Date();
      const datePart = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
        now.getDate()
      ).padStart(2, '0')}`;
      const generatedInv = `INV-${datePart}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
      const invoiceId = String(body.invoiceId || body.orderId || generatedInv).trim().toUpperCase();

      return await withDistributedLock([`order:${invoiceId}`], async ({ lockKeys, ownerToken, fenceToken }) => {
        const existingOrder = await getPaymentOrderRecord(invoiceId);

        if (existingOrder && existingOrder.planId && existingOrder.planId !== planSpec.planId) {
          return res.status(409).json({
            ok: false,
            reason: 'ORDER_PLAN_CONFLICT',
            message: 'Order ID sudah terdaftar untuk paket berbeda.',
          });
        }

        const resolvedMayarInvoiceId = existingOrder?.mayarInvoiceId
          ? String(existingOrder.mayarInvoiceId).trim().toUpperCase()
          : '';
        const resolvedMayarTransactionId = existingOrder?.mayarTransactionId
          ? String(existingOrder.mayarTransactionId).trim().toUpperCase()
          : '';
        const mayarApiVersion = existingOrder?.mayarApiVersion || null;
        const mayarPaymentUrl = existingOrder?.mayarPaymentUrl || null;
        const mayarExpiredAt = existingOrder?.expiredAt || null;

        const resellerPolicyOrderFields =
          planSpec.resellerRights === true
            ? {
                entitlementType: 'reseller_entitlement',
                resellerRights: true,
                validityDays: null,
                renewalRequired: false,
                monthlyFee: 0,
                perCustomerFee: 0,
                wholesalePrice: 0,
                platformCommissionRate: 0,
                revenueDeductionRate: 0,
                customerLimit: null,
                pricingAuthority: 'RESELLER',
              }
            : {
                entitlementType: planSpec.entitlementType || 'regular_annual',
                resellerRights: false,
                validityDays: planSpec.validityDays ?? 365,
                renewalRequired: planSpec.renewalRequired ?? true,
                pricingAuthority: 'PLATFORM',
              };

        const orderRecord =
          existingOrder && existingOrder.status === 'paid'
            ? {
                ...existingOrder,
                orderId: existingOrder.orderId || invoiceId,
                invoiceId,
                mayarInvoiceId: resolvedMayarInvoiceId || null,
                mayarTransactionId: resolvedMayarTransactionId || existingOrder.mayarTransactionId || null,
                mayarApiVersion,
                mayarPaymentUrl,
                expiredAt: mayarExpiredAt || existingOrder.expiredAt || null,
                planId: existingOrder.planId || planSpec.planId,
                planType: existingOrder.planType || planSpec.planType,
                tier: existingOrder.tier || planSpec.tier,
                ...resellerPolicyOrderFields,
                baseAmount: existingOrder.baseAmount || planSpec.price,
                maxSeats: existingOrder.maxSeats || planSpec.maxSeats,
                deviceId: existingOrder.deviceId || String(body.deviceId || '').trim().toUpperCase() || null,
                buyerName: existingOrder.buyerName || String(body.buyerName || '').trim() || 'Bapak/Ibu Guru',
                buyerEmail: existingOrder.buyerEmail || String(body.buyerEmail || '').trim().toLowerCase() || null,
                status: 'paid',
                fenceToken: Math.max(Number(existingOrder.fenceToken) || 0, fenceToken || 0),
                updatedAt: now.toISOString(),
              }
            : {
                orderId: invoiceId,
                invoiceId,
                mayarInvoiceId: resolvedMayarInvoiceId || null,
                mayarTransactionId: resolvedMayarTransactionId || null,
                mayarApiVersion,
                mayarPaymentUrl,
                expiredAt: mayarExpiredAt,
                planId: planSpec.planId,
                planType: planSpec.planType,
                tier: planSpec.tier,
                ...resellerPolicyOrderFields,
                baseAmount: planSpec.price,
                maxSeats: planSpec.maxSeats,
                deviceId: String(body.deviceId || '').trim().toUpperCase() || null,
                buyerName: String(body.buyerName || '').trim() || 'Bapak/Ibu Guru',
                buyerEmail: String(body.buyerEmail || '').trim().toLowerCase() || null,
                status: 'pending_payment',
                currency: 'IDR',
                fenceToken: fenceToken || 0,
                createdAt: existingOrder?.createdAt || now.toISOString(),
                updatedAt: now.toISOString(),
              };
        await savePaymentOrderRecord(invoiceId, orderRecord, {
          lockKey: lockKeys?.[0] || 'asesmerdeka:noop:lock',
          ownerToken,
          expectedFenceToken: fenceToken,
        });
        return res.status(200).json({
          ok: true,
          order: orderRecord,
        });
      });
    }

    // Action: verify_payment_order — Otorisasi status paid HANYA dari catatan transaksi resmi di server
    if (action === 'verify_payment_order') {
      const invoiceId = String(body.invoiceId || body.orderId || '').trim().toUpperCase();
      const requestedTxId = String(body.transactionId || '').trim().toUpperCase();
      const requestedDeviceId = String(body.deviceId || '').trim().toUpperCase();
      const requestedEmail = String(body.buyerEmail || '').trim().toLowerCase();
      const requestedPlanId = String(body.planId || '').trim();

      const order = invoiceId ? await getPaymentOrderRecord(invoiceId) : null;
      if (order && requestedPlanId && order.planId && order.planId !== requestedPlanId) {
        return res.status(403).json({
          ok: false,
          verified: false,
          activated: false,
          reason: 'PLAN_TAMPERED',
          message: 'Jenis paket tidak sesuai dengan pesanan resmi di server.',
        });
      }

      const effectiveTxId = requestedTxId || String(order?.transactionId || '').trim().toUpperCase();
      const txRecord = await getVerifiedTxRecordForOrder(effectiveTxId, invoiceId, order);
      if (!txRecord) {
        return res.status(200).json({
          ok: false,
          verified: false,
          activated: false,
          status: order?.status || 'pending_payment',
          message: 'Pembayaran belum terkonfirmasi oleh server pembayaran AsesMerdeka.',
        });
      }

      if (txRecord.status !== 'paid') {
        return res.status(200).json({
          ok: false,
          verified: false,
          activated: false,
          status: txRecord.status || 'pending_payment',
          message: `Transaksi berada pada status '${txRecord.status || 'pending_payment'}'.`,
        });
      }

      const requestedPlanSpec = requestedPlanId
        ? SERVER_PLAN_CATALOG[requestedPlanId] || LEGACY_SERVER_PLAN_CATALOG[requestedPlanId]
        : null;
      if (requestedPlanId && !requestedPlanSpec) {
        return res.status(400).json({
          ok: false,
          verified: false,
          activated: false,
          reason: 'INVALID_PLAN',
          message: 'Paket pada pesanan tidak valid.',
        });
      }
      if (requestedPlanSpec && txRecord.planType && txRecord.planType !== requestedPlanSpec.planType) {
        return res.status(403).json({
          ok: false,
          verified: false,
          activated: false,
          reason: 'PLAN_TAMPERED',
          message: 'Jenis paket pada permintaan tidak sesuai dengan catatan transaksi terverifikasi.',
        });
      }

      const inferredPlanId =
        order?.planId ||
        requestedPlanId ||
        txRecord.planId ||
        (txRecord.planType === 'reseller'
          ? 'reseller_one_time'
          : txRecord.planType === 'regular_annual'
          ? 'regular_annual'
          : txRecord.planType === 'sekolah'
          ? 'pro_sekolah'
          : txRecord.planType === 'sekolah_pro'
          ? 'sekolah_pro'
          : txRecord.planType === 'pro'
          ? 'pro_ai'
          : 'pro_individu');
      const planSpec = SERVER_PLAN_CATALOG[inferredPlanId] || LEGACY_SERVER_PLAN_CATALOG[inferredPlanId];
      if (!planSpec) {
        return res.status(400).json({
          ok: false,
          verified: false,
          activated: false,
          reason: 'INVALID_PLAN',
          message: 'Paket pada pesanan tidak valid.',
        });
      }

      const verifiedAmount = parseValidPaymentAmount(txRecord.amount);
      if (verifiedAmount === null || verifiedAmount < planSpec.price) {
        return res.status(400).json({
          ok: false,
          verified: false,
          activated: false,
          reason: 'AMOUNT_MISMATCH',
          message:
            verifiedAmount === null
              ? `Nominal transaksi tidak valid atau tidak tersedia untuk paket resmi (${planSpec.price}).`
              : `Nominal transaksi (${verifiedAmount}) kurang dari harga resmi paket (${planSpec.price}).`,
        });
      }

      const txInvoice = String(txRecord.invoiceId || txRecord.orderId || '').trim().toUpperCase();
      const txDevice = String(txRecord.deviceId || '').trim().toUpperCase();
      const txEmail = String(txRecord.customerEmail || '').trim().toLowerCase();
      const txLicense = normalizeLicenseCode(txRecord.licenseCode || '');

      if (
        (txInvoice && invoiceId && txInvoice !== invoiceId) ||
        (txDevice && requestedDeviceId && txDevice !== requestedDeviceId) ||
        (txEmail && requestedEmail && txEmail !== requestedEmail) ||
        (txLicense && rawCode && txLicense !== rawCode)
      ) {
        return res.status(403).json({
          ok: false,
          verified: false,
          activated: false,
          reason: 'TRANSACTION_OWNERSHIP_MISMATCH',
          message: 'Transaksi ini milik pesanan/pengguna lain.',
        });
      }

      const finalLicenseCode = txLicense || normalizeLicenseCode(order?.licenseCode || '') || rawCode;
      let seatClaim = null;
      if (finalLicenseCode) {
        const orderEnvCheck = validateLicenseEnvironmentBoundary(finalLicenseCode, null);
        if (!orderEnvCheck.allowed) {
          return res.status(orderEnvCheck.status || 403).json({
            ok: false,
            verified: false,
            activated: false,
            forbiddenEnvironment: true,
            reason: orderEnvCheck.reason,
            message: orderEnvCheck.message,
          });
        }
        if (await isLicenseRevokedInRedis(finalLicenseCode)) {
          return res.status(403).json({
            ok: false,
            verified: false,
            activated: false,
            revoked: true,
            reason: 'LICENSE_REVOKED',
            message: 'Kode lisensi ini telah dicabut atau dinonaktifkan oleh Administrator.',
          });
        }
        if (requestedDeviceId) {
          seatClaim = await checkAndClaimServerSeat(finalLicenseCode, requestedDeviceId, planSpec.maxSeats, {
            teacherPin,
          });
          if (!seatClaim.allowed) {
            return res.status(403).json({
              ok: false,
              verified: false,
              activated: false,
              ...seatClaim,
            });
          }
        }
      }

      if (invoiceId) {
        await withDistributedLock([`order:${invoiceId}`], async ({ lockKeys, ownerToken, fenceToken }) => {
          const freshOrder = await getPaymentOrderRecord(invoiceId);
          const nowIso = new Date().toISOString();
          const maxFence = Math.max(
            Number(freshOrder?.fenceToken) || 0,
            Number(txRecord.fenceToken) || 0,
            fenceToken || 0
          );
          await savePaymentOrderRecord(
            invoiceId,
            {
              ...(freshOrder || order || {}),
              orderId: freshOrder?.orderId || order?.orderId || invoiceId,
              invoiceId,
              planId: freshOrder?.planId || order?.planId || planSpec.planId,
              planType: freshOrder?.planType || order?.planType || txRecord.planType || planSpec.planType,
              baseAmount: freshOrder?.baseAmount || order?.baseAmount || planSpec.price,
              paidAmount: verifiedAmount,
              transactionId:
                txRecord.transactionId || effectiveTxId || freshOrder?.transactionId || order?.transactionId || null,
              webhookEventId:
                txRecord.webhookEventId || freshOrder?.webhookEventId || order?.webhookEventId || null,
              licenseCode: finalLicenseCode || freshOrder?.licenseCode || order?.licenseCode || null,
              status: 'paid',
              consistencyState: 'committed',
              fenceToken: maxFence,
              activatedAt: freshOrder?.activatedAt || order?.activatedAt || nowIso,
              lastVerifiedAt: nowIso,
              updatedAt: nowIso,
            },
            {
              lockKey: lockKeys?.[0] || 'asesmerdeka:noop:lock',
              ownerToken,
              expectedFenceToken: maxFence,
            }
          );
        });
      }

      const resolvedExpiresAt =
        seatClaim?.expiresAt !== undefined ? seatClaim.expiresAt : null;

      return res.status(200).json({
        ok: true,
        verified: true,
        status: 'paid',
        authoritySource: getRedisCredentials().configured ? 'redis' : 'local_registry',
        orderId: txInvoice || invoiceId || null,
        invoiceId: txInvoice || invoiceId || null,
        transactionId: txRecord.transactionId || effectiveTxId,
        webhookEventId: txRecord.webhookEventId || order?.webhookEventId || null,
        licenseCode: finalLicenseCode,
        amount: verifiedAmount,
        planId: order?.planId || planSpec.planId,
        planType: txRecord.planType || planSpec.planType,
        tier: seatClaim?.tier || planSpec.tier,
        entitlementType: seatClaim?.entitlementType || planSpec.entitlementType || 'legacy',
        resellerRights: Boolean(seatClaim?.resellerRights ?? planSpec.resellerRights),
        ...(seatClaim?.resellerId ? { resellerId: seatClaim.resellerId } : {}),
        ...(seatClaim?.resellerStatus ? { resellerStatus: seatClaim.resellerStatus } : {}),
        ...(resolvedExpiresAt !== undefined ? { expiresAt: resolvedExpiresAt } : {}),
        ...(!seatClaim && planSpec.planId === 'regular_annual'
          ? {
              activationStartsValidity: true,
              validityNote: 'Masa aktif 365 hari dimulai saat perangkat pertama diaktivasi.',
            }
          : {}),
        ...(seatClaim ? { usedSeats: seatClaim.usedSeats, maxSeats: seatClaim.maxSeats } : {}),
      });
    }

    if (!rawCode) {
      return res.status(400).json({ valid: false, message: 'Kode lisensi tidak boleh kosong.' });
    }

    const preEnvCheck = validateLicenseEnvironmentBoundary(rawCode, null);
    if (!preEnvCheck.allowed) {
      return res.status(preEnvCheck.status || 403).json({
        valid: false,
        ok: false,
        forbiddenEnvironment: true,
        reason: preEnvCheck.reason,
        message: preEnvCheck.message,
      });
    }

    // Tolak permanen jika lisensi ini telah dihapus atau dicabut oleh Administrator
    if (await isLicenseRevokedInRedis(rawCode)) {
      return res.status(403).json({
        valid: false,
        revoked: true,
        lifecycleState: 'revoked',
        message: 'Kode lisensi ini telah dicabut atau dinonaktifkan oleh Administrator.',
      });
    }

    // Action: check_status untuk memvalidasi apakah perangkat / guru pengguna masih sah dan aktif di server
    if (action === 'check_status') {
      const seatRecord = await getSeatRecordFromRedis(rawCode);
      const seatEnvCheck = validateLicenseEnvironmentBoundary(rawCode, seatRecord);
      if (!seatEnvCheck.allowed) {
        return res.status(seatEnvCheck.status || 403).json({
          valid: false,
          forbiddenEnvironment: true,
          reason: seatEnvCheck.reason,
          message: seatEnvCheck.message,
        });
      }
      if (
        (isStagingLicenseCode(rawCode) || resolveLicenseRuntimeEnvironment() === 'preview') &&
        !verifyInternalSerialOrDeviceCode(rawCode, _deviceId)
      ) {
        return res.status(403).json({
          valid: false,
          reason: 'INVALID_STAGING_LICENSE_SIGNATURE',
          message: 'Tanda tangan kode lisensi staging tidak valid.',
        });
      }

      const statusPrefix = extractLicensePlanPrefix(rawCode);
      if (statusPrefix === 'RS26' && (!seatRecord || seatRecord.resellerRights !== true || seatRecord.entitlementType !== 'reseller_entitlement')) {
        return res.status(403).json({
          valid: false,
          resellerUnauthorized: true,
          reason: 'RESELLER_ENTITLEMENT_NOT_AUTHORIZED',
          message: 'Hak reseller tidak terdaftar atau tidak sah di server.',
        });
      }
      if (statusPrefix === 'RC26' && (!seatRecord || seatRecord.entitlementType !== 'reseller_customer' || !seatRecord.resellerOwnerId)) {
        return res.status(403).json({
          valid: false,
          reason: 'CUSTOMER_LICENSE_NOT_PROVISIONED',
          message: 'Kode lisensi belum terdaftar atau belum diaktifkan. Hubungi Admin atau mitra tempat Anda membeli.',
        });
      }

      const claimedStatusResellerId = String(body.resellerId || body.resellerOwnerId || '')
        .trim()
        .toUpperCase();
      if (
        seatRecord &&
        statusPrefix === 'RC26' &&
        claimedStatusResellerId &&
        claimedStatusResellerId !== String(seatRecord.resellerOwnerId || '').trim().toUpperCase()
      ) {
        return res.status(403).json({
          valid: false,
          reason: 'RESELLER_ID_MISMATCH',
          message: 'Identitas reseller tidak cocok dengan catatan pemilik di server.',
        });
      }

      if (seatRecord) {
        const isInternalCode = Boolean(verifyInternalSerialOrDeviceCode(rawCode, _deviceId));
        const isLegacySchoolStatus = isSchoolLicenseCodeServer(rawCode, seatRecord.maxSeats, seatRecord);
        const legacyMinPriceStatus = isLegacySchoolStatus
          ? LEGACY_SERVER_PLAN_CATALOG.pro_sekolah.price
          : LEGACY_SERVER_PLAN_CATALOG.pro_individu.price;
        const hasStatusLifecycle =
          typeof seatRecord.lifecycleState === 'string' && seatRecord.lifecycleState.trim() !== '';
        const hasVerifiedAuthorityStatus =
          !isInternalCode && !hasStatusLifecycle
            ? await verifyLegacySeatPaymentAuthority(rawCode, seatRecord, legacyMinPriceStatus)
            : false;
        const statusLifecycleCheck = validateSeatRecordLifecycle(seatRecord, {
          requireExplicitLifecycle: !isInternalCode,
          hasVerifiedPaymentAuthority: hasVerifiedAuthorityStatus,
          fallbackMaxSeats: seatRecord.maxSeats,
        });
        if (!statusLifecycleCheck.allowed) {
          return res.status(403).json({
            valid: false,
            revoked: Boolean(statusLifecycleCheck.revoked),
            expired: Boolean(statusLifecycleCheck.expired),
            suspended: Boolean(statusLifecycleCheck.suspended),
            paymentUnverified: Boolean(statusLifecycleCheck.paymentUnverified),
            reason: statusLifecycleCheck.reason || null,
            lifecycleState: statusLifecycleCheck.lifecycleState,
            expiresAt: statusLifecycleCheck.expiresAt ?? seatRecord.expiresAt ?? null,
            message: statusLifecycleCheck.message,
          });
        }
      }

      const cleanDev = String(_deviceId || '').trim().toUpperCase();
      const isSchool = Boolean(
        seatRecord && isSchoolLicenseCodeServer(rawCode, seatRecord.maxSeats, seatRecord)
      );

      if (isSchool && seatRecord.teacherSeats) {
        let resolvedKey = teacherPin ? normalizeTeacherKeyServer(teacherPin, cleanDev) : '';
        if (!resolvedKey && cleanDev) {
          for (const k of Object.keys(seatRecord.teacherSeats)) {
            if (seatRecord.teacherSeats[k]?.devices?.includes(cleanDev)) {
              resolvedKey = k;
              break;
            }
          }
        }
        const teacherEntry = resolvedKey ? seatRecord.teacherSeats[resolvedKey] : null;
        if (teacherEntry && teacherEntry.status === 'disabled') {
          return res.status(403).json({
            valid: false,
            teacherSeatDisabled: true,
            lifecycleState: 'suspended',
            message: `Kursi guru "${resolvedKey}" telah dinonaktifkan oleh Admin Sekolah.`,
          });
        }
      }

      const devices = Array.isArray(seatRecord?.devices) ? seatRecord.devices : [];
      if (!seatRecord || (cleanDev && !devices.includes(cleanDev))) {
        return res.status(200).json({
          valid: false,
          unbound: true,
          message: 'Perangkat ini telah dilepas dari kunci lisensi oleh Administrator.',
        });
      }

      const statusMeta = deriveServerPlanMetadataFromPrefix(statusPrefix, seatRecord);
      return res.status(200).json({
        valid: true,
        planType: isSchool ? 'sekolah' : statusMeta.planType,
        tier: statusMeta.tier,
        entitlementType: statusMeta.entitlementType,
        resellerRights: statusMeta.resellerRights,
        renewalRequired: statusMeta.renewalRequired,
        ...(seatRecord?.resellerId ? { resellerId: seatRecord.resellerId } : {}),
        ...(seatRecord?.resellerStatus ? { resellerStatus: seatRecord.resellerStatus } : {}),
        ...(seatRecord?.resellerOwnerId ? { resellerOwnerId: seatRecord.resellerOwnerId } : {}),
        usedSeats: getEffectiveUsedSeatCount(seatRecord),
        maxSeats: seatRecord.maxSeats,
        customerId: seatRecord?.customerId || deriveCustomerIdFromLicenseCode(rawCode),
        workspaceGeneration: normalizeWorkspaceGeneration(seatRecord?.workspaceGeneration),
        workspaceCleanupState: seatRecord?.workspaceCleanupState || 'active_or_retained',
        activatedAt: seatRecord?.activatedAt ?? null,
        expiresAt: seatRecord.expiresAt ?? null,
        retentionDeadline: computeRetentionDeadlineIso(seatRecord.expiresAt),
        lifecycleState: evaluateServerLifecycleState(seatRecord),
      });
    }

    // Tolak permanen kode lisensi versi lama (PRO-MERDEKA-... atau ASES-...) dan instruksikan klien mereset perangkat
    if (rawCode.startsWith('PRO-MERDEKA-') || rawCode.startsWith('ASES-')) {
      return res.status(403).json({
        valid: false,
        seatLimitExceeded: true,
        legacyRevoked: true,
        lifecycleState: 'revoked',
        message:
          'Kode lisensi versi lama sudah tidak berlaku dan telah dinonaktifkan. Silakan gunakan Kode Lisensi Terenkripsi terbaru (ASM-...).',
      });
    }

    // Fitur Admin untuk me-reset daftar perangkat pada kode tertentu di Upstash Redis
    if (action === 'reset_seats') {
      if (hasAdminPinInQueryString(req)) {
        return res.status(400).json({
          ok: false,
          reason: 'QUERY_PIN_FORBIDDEN',
          message: 'PIN Admin tidak diizinkan melalui parameter URL. Gunakan header X-Admin-Pin atau body.',
        });
      }
      const rlCheck = await checkResetSeatsRateLimit(req);
      if (!rlCheck.allowed) {
        res.setHeader('Retry-After', String(rlCheck.retryAfterSeconds));
        return res.status(429).json({
          ok: false,
          rateLimited: true,
          retryAfterSeconds: rlCheck.retryAfterSeconds,
          message: `Terlalu banyak percobaan PIN Admin yang gagal. Coba lagi dalam ${rlCheck.retryAfterSeconds} detik.`,
        });
      }
      const providedAdminPin = String(body.adminPin || req.headers?.['x-admin-pin'] || '').trim();
      const pinCheck = evaluateAdminPinCheck(providedAdminPin);
      if (!pinCheck.configured) {
        return res.status(503).json({
          ok: false,
          reason: 'ADMIN_PIN_NOT_CONFIGURED',
          message: 'Konfigurasi PIN Admin server belum tersedia.',
        });
      }
      if (!pinCheck.valid) {
        await recordResetSeatsFailure(req);
        return res.status(403).json({ ok: false, message: 'PIN Admin tidak valid.' });
      }
      await clearResetSeatsFailure(req);

      const resetOutcome = await withDistributedLock(
        [`seat:${rawCode}`],
        async ({ lockKeys, ownerToken, fenceToken }) => {
          const prevRecord = await getSeatRecordFromRedis(rawCode);
          const resetEnvCheck = validateLicenseEnvironmentBoundary(rawCode, prevRecord);
          if (!resetEnvCheck.allowed) {
            return {
              status: resetEnvCheck.status || 403,
              payload: {
                ok: false,
                forbiddenEnvironment: true,
                reason: resetEnvCheck.reason,
                message: resetEnvCheck.message,
              },
            };
          }
          const prefixFromCode = extractLicensePlanPrefix(rawCode);
          const isSchoolReset = prefixFromCode === 'SK26' || prefixFromCode === 'SP26';
          const nextFenceToken = Math.max(fenceToken || 0, Number(prevRecord?.fenceToken) || 0);
          await saveSeatRecordToRedis(
            rawCode,
            {
              ...(prevRecord || {}),
              licenseCode: rawCode,
              environment: isStagingLicenseCode(rawCode)
                ? 'staging'
                : prevRecord?.environment || 'production',
              maxSeats: prevRecord?.maxSeats || (isSchoolReset ? 25 : 2),
              devices: [],
              ...(prevRecord?.teacherSeats ? { teacherSeats: {} } : {}),
              usedSeats: 0,
              lifecycleState: 'paid',
              fenceToken: nextFenceToken,
              updatedAt: new Date().toISOString(),
            },
            {
              lockKey: lockKeys?.[0],
              ownerToken,
              expectedFenceToken: nextFenceToken,
            }
          );
          return {
            status: 200,
            payload: {
              ok: true,
              message: `Daftar kunci perangkat untuk kode ${rawCode} berhasil di-reset di Cloud Redis.`,
            },
          };
        },
        { fenceNamespace: `SEAT:${rawCode}` }
      );
      return res.status(resetOutcome.status).json(resetOutcome.payload);
    }

    // Jika aktivasi mewajibkan bukti pembayaran (requirePaymentProof / invoiceId / orderId / transactionId), validasi dari Persistent Registry
    if (body.requirePaymentProof === true || body.invoiceId || body.orderId || body.transactionId) {
      const verifyInvoiceId = String(body.invoiceId || body.orderId || '').trim().toUpperCase();
      const verifyTxId = String(body.transactionId || '').trim().toUpperCase();
      const verifyOrder = verifyInvoiceId ? await getPaymentOrderRecord(verifyInvoiceId) : null;
      const txProof = await getVerifiedTxRecordForOrder(verifyTxId, verifyInvoiceId, verifyOrder);
      if (!txProof || txProof.status !== 'paid') {
        return res.status(403).json({
          valid: false,
          paymentUnverified: true,
          reason: 'UNVERIFIED_PAYMENT_TRANSACTION',
          message: 'Bukti pembayaran terverifikasi di server tidak ditemukan untuk aktivasi ini.',
        });
      }
      const proofLicense = normalizeLicenseCode(txProof.licenseCode || verifyOrder?.licenseCode || '');
      if (proofLicense && rawCode && proofLicense !== rawCode) {
        return res.status(403).json({
          valid: false,
          paymentUnverified: true,
          reason: 'TRANSACTION_OWNERSHIP_MISMATCH',
          message: 'Kode lisensi tidak sesuai dengan bukti pembayaran terverifikasi.',
        });
      }

      const proofPrefix = extractLicensePlanPrefix(rawCode);
      const proofPlanId =
        verifyOrder?.planId ||
        txProof.planId ||
        (txProof.planType === 'reseller' || proofPrefix === 'RS26'
          ? 'reseller_one_time'
          : txProof.planType === 'regular_annual' || proofPrefix === 'RG26'
          ? 'regular_annual'
          : txProof.planType === 'sekolah'
          ? 'pro_sekolah'
          : txProof.planType === 'sekolah_pro'
          ? 'sekolah_pro'
          : txProof.planType === 'pro'
          ? 'pro_ai'
          : proofPrefix === 'SK26'
          ? 'pro_sekolah'
          : proofPrefix === 'SP26'
          ? 'sekolah_pro'
          : proofPrefix === 'GP26'
          ? 'pro_ai'
          : 'pro_individu');
      const proofPlanSpec =
        SERVER_PLAN_CATALOG[proofPlanId] || LEGACY_SERVER_PLAN_CATALOG[proofPlanId];
      const proofAmount = parseValidPaymentAmount(txProof.amount);
      if (!proofPlanSpec || proofAmount === null || proofAmount < proofPlanSpec.price) {
        return res.status(400).json({
          valid: false,
          ok: false,
          verified: false,
          activated: false,
          paymentUnverified: true,
          reason: 'AMOUNT_MISMATCH',
          message:
            proofAmount === null
              ? 'Nominal bukti pembayaran tidak valid atau tidak tersedia di server.'
              : `Nominal bukti pembayaran (${proofAmount}) kurang dari harga resmi paket (${proofPlanSpec?.price}).`,
        });
      }
    }

    // 0. Cek apakah kode lisensi adalah Kode Terenkripsi AsesMerdeka (ASM-...)
    const internalMatch = verifyInternalSerialOrDeviceCode(rawCode, _deviceId);
    if (internalMatch) {
      const claimedResellerId = String(body.resellerId || body.resellerOwnerId || '').trim();
      const seatCheck = await checkAndClaimServerSeat(rawCode, _deviceId, internalMatch.maxSeats, {
        teacherPin,
        claimedResellerId,
      });
      if (!seatCheck.allowed) {
        return res.status(403).json({
          valid: false,
          seatLimitExceeded: Boolean(seatCheck.seatLimitExceeded || seatCheck.teacherDeviceLimitExceeded),
          teacherDeviceLimitExceeded: Boolean(seatCheck.teacherDeviceLimitExceeded),
          teacherSeatDisabled: Boolean(seatCheck.teacherSeatDisabled),
          forbiddenEnvironment: Boolean(seatCheck.forbiddenEnvironment),
          reason: seatCheck.reason || null,
          revoked: Boolean(seatCheck.revoked),
          expired: Boolean(seatCheck.expired),
          suspended: Boolean(seatCheck.suspended),
          resellerUnauthorized: Boolean(seatCheck.resellerUnauthorized),
          resellerStatus: seatCheck.resellerStatus,
          paymentUnverified: Boolean(seatCheck.paymentUnverified),
          lifecycleState: seatCheck.lifecycleState,
          expiresAt: seatCheck.expiresAt ?? null,
          teacherKey: seatCheck.teacherKey,
          teacherUsedDevices: seatCheck.teacherUsedDevices,
          teacherMaxDevices: seatCheck.teacherMaxDevices,
          usedSeats: seatCheck.usedSeats,
          maxSeats: seatCheck.maxSeats,
          message: seatCheck.message,
        });
      }

      const resolvedPlanType = seatCheck.planType || internalMatch.planType;
      const resolvedTier = seatCheck.tier || internalMatch.tier;
      const resolvedEntitlement =
        seatCheck.entitlementType || internalMatch.entitlementType || 'legacy';
      const resolvedResellerRights = Boolean(seatCheck.resellerRights);

      let activeMessage = `Lisensi AsesMerdeka aktif (${seatCheck.usedSeats}/${seatCheck.maxSeats} Perangkat).`;
      if (resolvedPlanType === 'sekolah' || resolvedPlanType === 'sekolah_pro') {
        activeMessage = `Lisensi Kolektif Sekolah aktif (${seatCheck.usedSeats}/${seatCheck.maxSeats} Kursi Guru${seatCheck.teacherUsedDevices ? ` • Perangkat Anda: ${seatCheck.teacherUsedDevices}/${seatCheck.teacherMaxDevices}` : ''}).`;
      } else if (resolvedEntitlement === 'reseller_entitlement') {
        activeMessage = `Program AsesMerdeka Mitra & akses pribadi aktif (${seatCheck.usedSeats}/${seatCheck.maxSeats} Perangkat).`;
      } else if (resolvedEntitlement === 'regular_annual') {
        activeMessage = `Lisensi AsesMerdeka Personal (12 Bulan) aktif (${seatCheck.usedSeats}/${seatCheck.maxSeats} Perangkat).`;
      } else if (resolvedEntitlement === 'reseller_customer') {
        activeMessage = `Lisensi AsesMerdeka (12 Bulan) aktif (${seatCheck.usedSeats}/${seatCheck.maxSeats} Perangkat).`;
      }

      return res.status(200).json({
        valid: true,
        environment: internalMatch.environment || 'production',
        planType: resolvedPlanType,
        tier: resolvedTier,
        entitlementType: resolvedEntitlement,
        resellerRights: resolvedResellerRights,
        renewalRequired: Boolean(seatCheck.renewalRequired),
        ...(seatCheck.resellerId ? { resellerId: seatCheck.resellerId } : {}),
        ...(seatCheck.resellerStatus ? { resellerStatus: seatCheck.resellerStatus } : {}),
        ...(seatCheck.resellerOwnerId ? { resellerOwnerId: seatCheck.resellerOwnerId } : {}),
        ...(seatCheck.resellerOwnerCode ? { resellerOwnerCode: seatCheck.resellerOwnerCode } : {}),
        ...(resolvedResellerRights ? buildResellerPolicyFieldsServer(true) : {}),
        usedSeats: seatCheck.usedSeats,
        maxSeats: seatCheck.maxSeats,
        teacherKey: seatCheck.teacherKey,
        teacherUsedDevices: seatCheck.teacherUsedDevices,
        teacherMaxDevices: seatCheck.teacherMaxDevices,
        lifecycleState: seatCheck.lifecycleState || 'active',
        workspaceGeneration: normalizeWorkspaceGeneration(seatCheck.workspaceGeneration),
        activatedAt: seatCheck.activatedAt ?? null,
        expiresAt: seatCheck.expiresAt ?? null,
        retentionDeadline: computeRetentionDeadlineIso(seatCheck.expiresAt),
        message: activeMessage,
        details: rawCode,
      });
    }

    if (rawCode.startsWith('ASM-')) {
      return res.status(403).json({
        valid: false,
        reason: isStagingLicenseCode(rawCode)
          ? 'INVALID_STAGING_LICENSE_SIGNATURE'
          : 'INVALID_LICENSE_SIGNATURE',
        message: 'Kode lisensi tidak sah atau tanda tangan kriptografis tidak cocok.',
      });
    }

    // 1. Cek catatan kursi historis yang sudah tersimpan di Redis/Registry (termasuk lisensi non-ASM-* pelanggan lama)
    // tanpa memanggil endpoint Mayar eksternal.
    const existingSeatRecord = await getSeatRecordFromRedis(rawCode);
    if (existingSeatRecord) {
      const seatEnvCheck = validateLicenseEnvironmentBoundary(rawCode, existingSeatRecord);
      if (!seatEnvCheck.allowed) {
        return res.status(seatEnvCheck.status || 403).json({
          valid: false,
          ok: false,
          forbiddenEnvironment: true,
          reason: seatEnvCheck.reason,
          message: seatEnvCheck.message,
        });
      }

      const isLegacySchool = isSchoolLicenseCodeServer(
        rawCode,
        existingSeatRecord.maxSeats,
        existingSeatRecord
      );
      const legacyMaxSeats = Number(existingSeatRecord.maxSeats) || (isLegacySchool ? 25 : 2);
      const legacyPlanType = isLegacySchool ? 'sekolah' : 'individu';
      const legacyTier = isLegacySchool ? 'sekolah' : 'guru';
      const legacyMinPrice = isLegacySchool
        ? LEGACY_SERVER_PLAN_CATALOG.pro_sekolah.price
        : LEGACY_SERVER_PLAN_CATALOG.pro_individu.price;

      const hasExplicitLifecycle =
        typeof existingSeatRecord.lifecycleState === 'string' &&
        existingSeatRecord.lifecycleState.trim() !== '';
      const hasVerifiedPaymentAuthority = !hasExplicitLifecycle
        ? await verifyLegacySeatPaymentAuthority(rawCode, existingSeatRecord, legacyMinPrice)
        : false;

      const seatCheck = await checkAndClaimServerSeat(rawCode, _deviceId, legacyMaxSeats, {
        ...(isLegacySchool ? { teacherPin } : {}),
        requireExistingRecord: true,
        requireExplicitLifecycle: true,
        hasVerifiedPaymentAuthority,
      });
      if (!seatCheck.allowed) {
        return res.status(403).json({
          valid: false,
          seatLimitExceeded: Boolean(seatCheck.seatLimitExceeded || seatCheck.teacherDeviceLimitExceeded),
          teacherDeviceLimitExceeded: Boolean(seatCheck.teacherDeviceLimitExceeded),
          teacherSeatDisabled: Boolean(seatCheck.teacherSeatDisabled),
          forbiddenEnvironment: Boolean(seatCheck.forbiddenEnvironment),
          reason: seatCheck.reason || null,
          revoked: Boolean(seatCheck.revoked),
          expired: Boolean(seatCheck.expired),
          suspended: Boolean(seatCheck.suspended),
          paymentUnverified: Boolean(seatCheck.paymentUnverified),
          lifecycleState: seatCheck.lifecycleState,
          expiresAt: seatCheck.expiresAt ?? null,
          teacherKey: seatCheck.teacherKey,
          usedSeats: seatCheck.usedSeats,
          maxSeats: seatCheck.maxSeats,
          message: seatCheck.message,
        });
      }

      return res.status(200).json({
        valid: true,
        legacyRecord: true,
        planType: legacyPlanType,
        tier: legacyTier,
        usedSeats: seatCheck.usedSeats,
        maxSeats: seatCheck.maxSeats,
        ...(isLegacySchool
          ? {
              teacherKey: seatCheck.teacherKey,
              teacherUsedDevices: seatCheck.teacherUsedDevices,
              teacherMaxDevices: seatCheck.teacherMaxDevices,
            }
          : {}),
        lifecycleState: seatCheck.lifecycleState || 'active',
        expiresAt: seatCheck.expiresAt ?? null,
        message: isLegacySchool
          ? `Lisensi Kolektif Sekolah (25 Guru) berhasil diverifikasi dan aktif (${seatCheck.usedSeats}/${seatCheck.maxSeats} Kursi Guru).`
          : `Lisensi Guru Mandiri berhasil diverifikasi dan aktif (${seatCheck.usedSeats}/${seatCheck.maxSeats} Perangkat).`,
        details: rawCode,
      });
    }

    // 2. Kode non-ASM-* yang tidak ditemukan di catatan historis server ditolak bersih tanpa fallback Mayar
    return res.status(400).json({
      valid: false,
      reason: 'LICENSE_NOT_FOUND',
      providerRetired: 'mayar',
      message:
        'Kode lisensi tidak ditemukan atau tidak terdaftar pada sistem AsesMerdeka. Silakan periksa kembali kode lisensi Anda atau hubungi Admin melalui WhatsApp.',
    });
  } catch (error) {
    if (
      error instanceof RedisUnavailableError ||
      error?.name === 'RedisUnavailableError' ||
      error?.name === 'LynkRedisError'
    ) {
      return res.status(503).json({
        ok: false,
        valid: false,
        verified: false,
        activated: false,
        redisUnavailable: true,
        reason: error?.reason || 'REDIS_UNAVAILABLE',
        message: error.message,
      });
    }
    if (error instanceof FencedWriteConflictError || error?.name === 'FencedWriteConflictError') {
      return res.status(409).json({
        ok: false,
        valid: false,
        verified: false,
        activated: false,
        staleLockFence: true,
        reason: error.reason || 'STALE_LOCK_FENCE',
        message: error.message,
      });
    }
    if (error instanceof LockContentionError || error?.name === 'LockContentionError') {
      return res.status(409).json({
        ok: false,
        valid: false,
        verified: false,
        activated: false,
        lockContention: true,
        reason: error.reason || 'LOCK_CONTENTION_TIMEOUT',
        message: error.message,
      });
    }
    if (error?.statusCode === 403 || error?.statusCode === 503) {
      return res.status(error.statusCode).json({
        ok: false,
        valid: false,
        verified: false,
        activated: false,
        forbiddenEnvironment: error.statusCode === 403,
        reason: error.reason || (error.statusCode === 403 ? 'FORBIDDEN_ENVIRONMENT' : 'SERVICE_UNAVAILABLE'),
        message: error.message,
      });
    }
    return res.status(500).json({
      valid: false,
      ok: false,
      verified: false,
      activated: false,
      reason: 'INTERNAL_SERVER_ERROR',
      message: 'Terjadi kesalahan internal pada server saat memverifikasi lisensi.',
    });
  }
}
