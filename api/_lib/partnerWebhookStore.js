import crypto from 'node:crypto';
import {
  getRedisCredentials,
  assertRedisConfiguredForProduction,
} from '../activate-license.js';
import { fetchWithTimeout } from './workspaceRetention.js';
import {
  LynkRedisError,
  timingSafeEqualHexOrString,
  normalizeEmailAddress,
} from './lynkidWebhook.js';
import { RESELLER_CUSTOMERS_IDX_PREFIX } from './licenseRegistryStore.js';

export const PARTNER_SELLER_KEY_PREFIX = 'asesmerdeka:lynkid:seller:v1:';
export const PARTNER_TOKEN_IDX_PREFIX = 'asesmerdeka:lynkid:token_idx:v1:';
export const PARTNER_ORDERS_ZSET_PREFIX = 'asesmerdeka:lynkid:seller_orders:v1:';
export const PARTNER_RL_PREFIX = 'asesmerdeka:partner:rl:v1:';

const SELF_LOOP_HOSTNAMES = new Set([
  'asesmerdeka.efnef.com',
  'asesmerdeka.vercel.app',
  'asesmerdeka-git-staging-sun-r.vercel.app',
  'asesmerdeka-sun-r.vercel.app',
  'asesmerdeka-git-main-sun-r.vercel.app',
]);

export const localPartnerSellerStore = new Map();
export const localPartnerTokenIdxStore = new Map();
export const localPartnerOrdersZsetStore = new Map();
export const localPartnerRateLimitStore = new Map();

export function clearPartnerWebhookMemoryStores() {
  localPartnerSellerStore.clear();
  localPartnerTokenIdxStore.clear();
  localPartnerOrdersZsetStore.clear();
  localPartnerRateLimitStore.clear();
}

export function hashRouteToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || '').trim(), 'utf8').digest('hex');
}

export function generatePartnerRouteToken() {
  return crypto.randomBytes(24).toString('hex');
}

function normalizeResellerId(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '');
}

export function buildPartnerSellerRedisKey(resellerId) {
  return `${PARTNER_SELLER_KEY_PREFIX}${normalizeResellerId(resellerId)}`;
}

export function buildPartnerTokenIdxRedisKey(tokenHash) {
  return `${PARTNER_TOKEN_IDX_PREFIX}${String(tokenHash || '').trim().toLowerCase()}`;
}

export function buildPartnerOrdersZsetKey(resellerId) {
  return `${PARTNER_ORDERS_ZSET_PREFIX}${normalizeResellerId(resellerId)}`;
}

function buildPartnerRateLimitKey(scopeKey) {
  const hash = crypto.createHash('sha256').update(String(scopeKey || 'local'), 'utf8').digest('hex').slice(0, 32);
  return `${PARTNER_RL_PREFIX}${hash}`;
}

async function execUpstashJson(creds, commandArgs, errorReason = 'REDIS_PARTNER_ERROR') {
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
    throw new LynkRedisError('Layanan Redis mitra sementara tidak tersedia.', errorReason);
  }
  if (!res || !res.ok) {
    throw new LynkRedisError('Layanan Redis mitra sementara tidak tersedia.', errorReason);
  }
  const payload = await res.json().catch(() => null);
  if (!payload || payload.error) {
    throw new LynkRedisError('Perintah Redis mitra gagal dieksekusi.', errorReason);
  }
  return payload.result;
}

export async function getPartnerSellerRecord(resellerId) {
  const cleanId = normalizeResellerId(resellerId);
  if (!cleanId) return null;
  const creds = assertRedisConfiguredForProduction(getRedisCredentials());
  const key = buildPartnerSellerRedisKey(cleanId);
  if (!creds.configured) {
    const raw = localPartnerSellerStore.get(key);
    return raw ? JSON.parse(JSON.stringify(raw)) : null;
  }
  const result = await execUpstashJson(creds, ['GET', key], 'PARTNER_REDIS_READ_FAILED');
  if (!result) return null;
  try {
    return typeof result === 'string' ? JSON.parse(result) : result;
  } catch {
    return null;
  }
}

export async function savePartnerSellerRecord(resellerId, record) {
  const cleanId = normalizeResellerId(resellerId);
  if (!cleanId) return;
  const creds = assertRedisConfiguredForProduction(getRedisCredentials());
  const key = buildPartnerSellerRedisKey(cleanId);
  const safeRecord = { ...record, resellerId: cleanId };
  if (!creds.configured) {
    localPartnerSellerStore.set(key, JSON.parse(JSON.stringify(safeRecord)));
    return;
  }
  await execUpstashJson(
    creds,
    ['SET', key, JSON.stringify(safeRecord)],
    'PARTNER_REDIS_WRITE_FAILED'
  );
}

export async function getPartnerTokenIndex(rawToken) {
  const clean = String(rawToken || '').trim();
  if (!clean || clean.length < 32) return null;
  const tokenHash = hashRouteToken(clean);
  const creds = assertRedisConfiguredForProduction(getRedisCredentials());
  const key = buildPartnerTokenIdxRedisKey(tokenHash);
  if (!creds.configured) {
    const raw = localPartnerTokenIdxStore.get(key);
    return raw ? { ...raw } : null;
  }
  const result = await execUpstashJson(creds, ['GET', key], 'PARTNER_REDIS_READ_FAILED');
  if (!result) return null;
  try {
    return typeof result === 'string' ? JSON.parse(result) : result;
  } catch {
    return null;
  }
}

export async function savePartnerTokenIndex(rawToken, entry) {
  const clean = String(rawToken || '').trim();
  if (!clean || clean.length < 32) return null;
  const tokenHash = hashRouteToken(clean);
  const creds = assertRedisConfiguredForProduction(getRedisCredentials());
  const key = buildPartnerTokenIdxRedisKey(tokenHash);
  const payload = {
    resellerId: normalizeResellerId(entry.resellerId),
    resellerCode: String(entry.resellerCode || '').trim().toUpperCase(),
    environment: String(entry.environment || 'production').trim().toLowerCase(),
    tokenHash,
    updatedAt: entry.updatedAt || new Date().toISOString(),
  };
  if (!creds.configured) {
    localPartnerTokenIdxStore.set(key, { ...payload });
    return tokenHash;
  }
  await execUpstashJson(creds, ['SET', key, JSON.stringify(payload)], 'PARTNER_REDIS_WRITE_FAILED');
  return tokenHash;
}

export async function deletePartnerTokenIndexByHash(tokenHash) {
  const cleanHash = String(tokenHash || '').trim().toLowerCase();
  if (!cleanHash) return;
  const creds = assertRedisConfiguredForProduction(getRedisCredentials());
  const key = buildPartnerTokenIdxRedisKey(cleanHash);
  if (!creds.configured) {
    localPartnerTokenIdxStore.delete(key);
    return;
  }
  await execUpstashJson(creds, ['DEL', key], 'PARTNER_REDIS_WRITE_FAILED');
}

export async function getPartnerSellerByRouteToken(rawToken) {
  const clean = String(rawToken || '').trim();
  if (!clean || clean.length < 32) return null;
  const idx = await getPartnerTokenIndex(clean);
  if (!idx || !idx.resellerId) return null;
  const seller = await getPartnerSellerRecord(idx.resellerId);
  if (!seller || !seller.routeTokenHash) return null;
  const receivedHash = hashRouteToken(clean);
  if (!timingSafeEqualHexOrString(receivedHash, seller.routeTokenHash)) {
    return null;
  }
  return seller;
}

export async function addPartnerOrderToIndex(resellerId, refId, timestampMs = Date.now()) {
  const cleanId = normalizeResellerId(resellerId);
  const cleanRef = String(refId || '').trim();
  if (!cleanId || !cleanRef) return;
  const score = Number.isFinite(Number(timestampMs)) ? Math.floor(Number(timestampMs)) : Date.now();
  const creds = assertRedisConfiguredForProduction(getRedisCredentials());
  const key = buildPartnerOrdersZsetKey(cleanId);
  if (!creds.configured) {
    let map = localPartnerOrdersZsetStore.get(key);
    if (!map) {
      map = new Map();
      localPartnerOrdersZsetStore.set(key, map);
    }
    map.set(cleanRef, score);
    return;
  }
  await execUpstashJson(creds, ['ZADD', key, String(score), cleanRef], 'PARTNER_REDIS_WRITE_FAILED');
}

export async function listPartnerOrderRefIds(resellerId, { offset = 0, limit = 20 } = {}) {
  const cleanId = normalizeResellerId(resellerId);
  if (!cleanId) return { refIds: [], totalCount: 0 };
  const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
  const safeLimit = Math.min(Math.max(1, Math.floor(Number(limit) || 20)), 50);
  const stop = safeOffset + safeLimit - 1;

  const creds = assertRedisConfiguredForProduction(getRedisCredentials());
  const key = buildPartnerOrdersZsetKey(cleanId);
  if (!creds.configured) {
    const map = localPartnerOrdersZsetStore.get(key);
    if (!map) return { refIds: [], totalCount: 0 };
    const sorted = Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
    return {
      refIds: sorted.slice(safeOffset, safeOffset + safeLimit).map(([ref]) => ref),
      totalCount: sorted.length,
    };
  }
  const [totalRaw, itemsRaw] = await Promise.all([
    execUpstashJson(creds, ['ZCARD', key], 'PARTNER_REDIS_READ_FAILED'),
    execUpstashJson(creds, ['ZREVRANGE', key, String(safeOffset), String(stop)], 'PARTNER_REDIS_READ_FAILED'),
  ]);
  return {
    refIds: Array.isArray(itemsRaw) ? itemsRaw.map((x) => String(x || '')).filter(Boolean) : [],
    totalCount: Number(totalRaw || 0),
  };
}

export async function getPartnerCustomerCountFromV2(resellerId) {
  const cleanId = normalizeResellerId(resellerId);
  if (!cleanId) return 0;
  const creds = assertRedisConfiguredForProduction(getRedisCredentials());
  const key = `${RESELLER_CUSTOMERS_IDX_PREFIX}${cleanId}`;
  if (!creds.configured) {
    return 0;
  }
  try {
    const count = await execUpstashJson(creds, ['ZCARD', key], 'PARTNER_REDIS_READ_FAILED');
    return Number(count || 0);
  } catch {
    return 0;
  }
}

export async function checkPartnerRateLimit(
  scopeKey,
  maxAttempts = 10,
  windowMs = 15 * 60 * 1000
) {
  const key = buildPartnerRateLimitKey(scopeKey);
  const now = Date.now();
  const creds = assertRedisConfiguredForProduction(getRedisCredentials());
  let entry = null;

  if (!creds.configured) {
    entry = localPartnerRateLimitStore.get(key) || null;
  } else {
    const raw = await execUpstashJson(creds, ['GET', key], 'PARTNER_RATE_LIMIT_UNAVAILABLE');
    if (raw) {
      try {
        entry = typeof raw === 'string' ? JSON.parse(raw) : raw;
      } catch {
        entry = null;
      }
    }
  }

  if (entry && entry.attempts >= maxAttempts && now < Number(entry.resetAt || 0)) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((Number(entry.resetAt) - now) / 1000)),
    };
  }
  void windowMs;
  return { allowed: true };
}

export async function recordPartnerRateLimitAttempt(scopeKey, windowMs = 15 * 60 * 1000) {
  const key = buildPartnerRateLimitKey(scopeKey);
  const now = Date.now();
  const prev = localPartnerRateLimitStore.get(key);
  const attempts = prev && now < prev.resetAt ? prev.attempts + 1 : 1;
  const resetAt = prev && now < prev.resetAt ? prev.resetAt : now + windowMs;
  const record = { attempts, resetAt };
  localPartnerRateLimitStore.set(key, record);

  const creds = getRedisCredentials();
  if (creds.configured) {
    try {
      const ttlSec = Math.max(60, Math.ceil((resetAt - now) / 1000));
      await execUpstashJson(creds, ['SET', key, JSON.stringify(record), 'EX', String(ttlSec)]);
    } catch {
      // keep failure path best-effort
    }
  }
}

export async function clearPartnerRateLimit(scopeKey) {
  const key = buildPartnerRateLimitKey(scopeKey);
  localPartnerRateLimitStore.delete(key);
  const creds = getRedisCredentials();
  if (creds.configured) {
    try {
      await execUpstashJson(creds, ['DEL', key]);
    } catch {
      // ignore cleanup error
    }
  }
}

function isPrivateOrBlockedHostname(rawHost) {
  const host = String(rawHost || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0') return true;
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) {
    return true;
  }
  if (SELF_LOOP_HOSTNAMES.has(host)) return true;

  const configuredPublic = String(process.env.APP_PUBLIC_URL || '').trim();
  if (configuredPublic) {
    try {
      const pubHost = new URL(configuredPublic).hostname.toLowerCase();
      if (pubHost && host === pubHost) return true;
    } catch {
      // ignore invalid APP_PUBLIC_URL
    }
  }

  // Reject bare IPv6 private/link-local/loopback literals
  if (host.includes(':')) {
    if (
      host.startsWith('fe80:') ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('::ffff:127.') ||
      host.startsWith('::ffff:10.') ||
      host.startsWith('::ffff:192.168.') ||
      host.startsWith('::ffff:169.254.')
    ) {
      return true;
    }
  }

  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
  }
  return false;
}

export function validateSecondaryForwardUrl(rawUrl) {
  const clean = String(rawUrl || '').trim();
  if (!clean) {
    return { valid: true, url: '' };
  }
  if (clean.length > 512) {
    return { valid: false, reason: 'FORWARD_URL_TOO_LONG' };
  }
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    return { valid: false, reason: 'INVALID_FORWARD_URL' };
  }
  if (parsed.protocol !== 'https:') {
    return { valid: false, reason: 'FORWARD_URL_HTTPS_REQUIRED' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'FORWARD_URL_CREDENTIALS_FORBIDDEN' };
  }
  if (isPrivateOrBlockedHostname(parsed.hostname)) {
    return { valid: false, reason: 'FORWARD_URL_HOST_BLOCKED' };
  }
  return { valid: true, url: parsed.toString() };
}

export async function forwardLynkWebhookBestEffort({
  url,
  rawBody,
  signatureHeader = '',
  fetchImpl = null,
  timeoutMs = 2500,
}) {
  const validation = validateSecondaryForwardUrl(url);
  if (!validation.valid || !validation.url) {
    return {
      forwarded: false,
      statusCode: null,
      reason: validation.valid ? 'FORWARD_DISABLED' : validation.reason,
    };
  }

  const doFetch = fetchImpl || fetchWithTimeout;
  const serialized = typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody ?? {});
  const headers = {
    'Content-Type': 'application/json',
    'X-AsesMerdeka-Forwarded': '1',
  };
  if (signatureHeader) {
    headers['X-Lynk-Signature'] = String(signatureHeader);
  }

  try {
    const res = await doFetch(
      validation.url,
      {
        method: 'POST',
        headers,
        body: serialized,
        redirect: 'manual',
      },
      timeoutMs
    );
    const status = Number(res?.status || 0);
    return {
      forwarded: Boolean(res?.ok),
      statusCode: status || null,
      reason: res?.ok ? 'FORWARDED_OK' : `FORWARD_HTTP_${status || 'ERR'}`,
    };
  } catch (err) {
    const isTimeout = err && (err.name === 'AbortError' || err.name === 'TimeoutError');
    return {
      forwarded: false,
      statusCode: null,
      reason: isTimeout ? 'FORWARD_TIMEOUT' : 'FORWARD_NETWORK_ERROR',
    };
  }
}

export function normalizeProductTitle(raw) {
  return String(raw || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function evaluatePartnerLynkOrderEligibility(parsedPayload, sellerConfig = {}) {
  const items = Array.isArray(parsedPayload?.items) ? parsedPayload.items : [];
  if (items.length === 0) {
    return { outcome: 'ignore', reason: 'NO_ITEMS' };
  }

  const item = items[0];
  const itemTitle = String(item?.title || '').trim();
  const normalizedTitle = normalizeProductTitle(itemTitle);
  const itemUuid = String(item?.uuid || '').trim();

  const capturedUuid = String(sellerConfig?.capturedItemUuid || '').trim();
  const matchTitles = Array.isArray(sellerConfig?.productMatchTitles)
    ? sellerConfig.productMatchTitles.map(normalizeProductTitle).filter(Boolean)
    : [];
  const captureModeActive = Boolean(sellerConfig?.captureModeActive);

  let matched = false;
  let shouldCaptureUuid = false;
  let matchedBy = null;

  if (capturedUuid && itemUuid && itemUuid === capturedUuid) {
    matched = true;
    matchedBy = 'captured_uuid';
  } else if (matchTitles.length > 0 && normalizedTitle && matchTitles.includes(normalizedTitle)) {
    matched = true;
    matchedBy = 'exact_title';
    if (itemUuid && (!capturedUuid || captureModeActive)) {
      shouldCaptureUuid = true;
    }
  } else if (captureModeActive && matchTitles.length === 0 && itemUuid) {
    matched = true;
    shouldCaptureUuid = true;
    matchedBy = 'first_order_capture';
  }

  if (!matched) {
    return { outcome: 'ignore', reason: 'PRODUCT_NOT_MATCHED' };
  }

  if (items.length > 1) {
    return { outcome: 'quarantine', reason: 'MULTI_ITEM_ORDER' };
  }

  const qty = Number(item?.qty);
  if (!Number.isFinite(qty) || qty !== 1) {
    return { outcome: 'quarantine', reason: 'QTY_GT_ONE' };
  }

  const price = Number(item?.price);
  const grandTotal = Number(parsedPayload?.totals?.grandTotal);
  const customerPay = Number(parsedPayload?.totals?.customerPay);
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(grandTotal) || grandTotal <= 0) {
    return { outcome: 'quarantine', reason: 'NON_POSITIVE_AMOUNT' };
  }

  const cleanEmail = normalizeEmailAddress(parsedPayload?.customer?.email);
  if (!cleanEmail) {
    return { outcome: 'quarantine', reason: 'MISSING_CUSTOMER_EMAIL' };
  }

  return {
    outcome: 'eligible',
    planId: 'reseller_customer',
    matchedBy,
    shouldCaptureUuid,
    itemTitle,
    itemUuid,
    grandTotal,
    customerPay: Number.isFinite(customerPay) && customerPay >= 0 ? customerPay : grandTotal,
  };
}
