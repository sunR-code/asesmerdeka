/**
 * Fase 5 — Structured Non-PII JSON Logger.
 * Meniru pola api/diagnostics/staging-redis.js dengan sanitasi otomatis untuk mencegah
 * kebocoran kode lisensi penuh, email, PIN, token, atau kredensial Redis di runtime log.
 */

import { maskLicenseCodeForOutput } from './workspaceRetention.js';

const SENSITIVE_KEY_PATTERN =
  /(^pin$|adminpin|teacherpin|pinhash|token|secret|password|authorization|merchantkey|apikey|email|credential|pepper|cookie)/i;

const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const BEARER_PATTERN = /Bearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const RESEND_KEY_PATTERN = /\bre_[A-Za-z0-9_-]{8,}\b/g;
const FULL_LICENSE_CODE_PATTERN = /\bASM-[A-Z0-9*-]{6,}/gi;
const REDIS_URL_PATTERN = /https?:\/\/[^\s"'`]*upstash[^\s"'`]*/gi;

export function sanitizeLogValue(val, keyName = '', depth = 0) {
  if (keyName && SENSITIVE_KEY_PATTERN.test(keyName)) {
    return '[REDACTED]';
  }
  if (depth > 4) {
    return '[TRUNCATED]';
  }
  if (val === null || val === undefined) {
    return val ?? null;
  }
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val === 'boolean') {
    return val;
  }
  if (typeof val === 'string') {
    return val
      .replace(BEARER_PATTERN, 'Bearer [REDACTED]')
      .replace(RESEND_KEY_PATTERN, '[REDACTED_RESEND_KEY]')
      .replace(REDIS_URL_PATTERN, '[REDACTED_REDIS_URL]')
      .replace(EMAIL_PATTERN, '[REDACTED_EMAIL]')
      .replace(FULL_LICENSE_CODE_PATTERN, (match) =>
        match.includes('****')
          ? match.replace(/-([A-Z0-9]{9,})$/i, (_, tail) => `-****${tail.slice(-4)}`)
          : maskLicenseCodeForOutput(match)
      )
      .slice(0, 512);
  }
  if (Array.isArray(val)) {
    return val.slice(0, 50).map((item) => sanitizeLogValue(item, '', depth + 1));
  }
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeLogValue(v, k, depth + 1);
      }
    }
    return out;
  }
  return String(val).slice(0, 128);
}

export function emitStructuredLog(level, domain, eventName, fields = {}) {
  try {
    const normalizedLevel =
      level === 'error' || level === 'warn' || level === 'info' ? level : 'info';
    const safeFields =
      fields && typeof fields === 'object' && !Array.isArray(fields)
        ? sanitizeLogValue(fields)
        : {};
    const record = {
      ts: new Date().toISOString(),
      level: normalizedLevel,
      domain: String(domain || 'asesmerdeka'),
      event: String(eventName || 'event'),
      ...safeFields,
    };
    const line = JSON.stringify(record);
    if (normalizedLevel === 'error') {
      console.error(line);
    } else if (normalizedLevel === 'warn') {
      console.warn(line);
    } else {
      console.info(line);
    }
    return record;
  } catch {
    return null;
  }
}

export function logRegistryEvent(level, eventName, fields = {}) {
  return emitStructuredLog(level, 'license_registry', eventName, fields);
}

export function logCloudSyncEvent(level, eventName, fields = {}) {
  return emitStructuredLog(level, 'cloud_sync', eventName, fields);
}

export function logRetentionBackfillEvent(level, eventName, fields = {}) {
  return emitStructuredLog(level, 'retention_backfill', eventName, fields);
}

export function logRetentionCleanupEvent(level, eventName, fields = {}) {
  const payload =
    eventName === 'cleanup_run_completed'
      ? {
          runId: String(fields.runId || 'unknown'),
          environment: String(fields.environment || 'unknown'),
          scannedCount: Number(fields.scannedCount || 0),
          cleanedCount: Number(fields.cleanedCount || 0),
          skippedCount: Number(fields.skippedCount || 0),
          blockedCount: Number(fields.blockedCount || 0),
          errorCount: Number(fields.errorCount || 0),
          shared_key_touched: Number(fields.shared_key_touched || 0),
          reclaimedBytes: Number(fields.reclaimedBytes || 0),
          budgetExhausted: Boolean(fields.budgetExhausted),
          elapsedMs: Number(fields.elapsedMs || 0),
          ...fields,
        }
      : fields;
  return emitStructuredLog(level, 'retention_cleanup', eventName, payload);
}
