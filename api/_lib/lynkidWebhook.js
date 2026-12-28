import crypto from 'node:crypto';
import {
  resolveRetentionRedisCredentials,
  isLiveProductionRuntime,
  fetchWithTimeout,
} from './workspaceRetention.js';

export const localLynkOrderStore = new Map();
export const localLynkMessageStore = new Map();
export const localLynkClaimOtpStore = new Map();
export const localLynkClaimRateLimitStore = new Map();

export function clearLynkMemoryStores() {
  localLynkOrderStore.clear();
  localLynkMessageStore.clear();
  localLynkClaimOtpStore.clear();
  localLynkClaimRateLimitStore.clear();
}

export class LynkRedisError extends Error {
  constructor(message = 'Layanan Redis Lynk.id sementara tidak tersedia.', reason = 'REDIS_UNAVAILABLE') {
    super(message);
    this.name = 'LynkRedisError';
    this.statusCode = 503;
    this.reason = reason;
    this.redisUnavailable = true;
  }
}

export function normalizeLynkRefId(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return /^[A-Za-z0-9_.:-]{1,128}$/.test(s) ? s : '';
}

export function normalizeLynkMessageId(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return /^[A-Za-z0-9_.:-]{1,160}$/.test(s) ? s : '';
}

export function buildLynkOrderRedisKey(refId) {
  const clean = normalizeLynkRefId(refId);
  return clean ? `asesmerdeka:lynkid:order:v1:${clean}` : '';
}

export function buildLynkMessageRedisKey(messageId) {
  const clean = normalizeLynkMessageId(messageId);
  return clean ? `asesmerdeka:lynkid:msg:v1:${clean}` : '';
}

export function buildLynkClaimOtpRedisKey(refId) {
  const clean = normalizeLynkRefId(refId);
  return clean ? `asesmerdeka:activation:otp:v1:${clean}` : '';
}

export function buildLynkClaimRateLimitKey(scopeKey) {
  const clean = String(scopeKey || '')
    .trim()
    .replace(/[^A-Za-z0-9_.:-]/g, '_')
    .slice(0, 128);
  return `asesmerdeka:activation:rl:v1:${clean || 'unknown'}`;
}

export function normalizeEmailAddress(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s.length > 254) return '';
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : '';
}

export function hashNormalizedEmail(email) {
  const clean = normalizeEmailAddress(email);
  if (!clean) return '';
  return crypto.createHash('sha256').update(clean, 'utf8').digest('hex');
}

export function maskEmailAddress(email) {
  const clean = normalizeEmailAddress(email);
  if (!clean) return '';
  const [local, domain] = clean.split('@');
  if (!local || !domain) return '';
  if (local.length <= 2) {
    return `${local[0] || '*'}***@${domain}`;
  }
  return `${local.slice(0, 1)}***${local.slice(-1)}@${domain}`;
}

export function timingSafeEqualHexOrString(a, b) {
  const strA = String(a ?? '');
  const strB = String(b ?? '');
  if (!strA || !strB) return false;
  const bufA = Buffer.from(strA, 'utf8');
  const bufB = Buffer.from(strB, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Formats grandTotal for Lynk.id X-Lynk-Signature calculation.
 * Official spec: integers must NOT be formatted with trailing ".0" (e.g. 59000 not 59000.0).
 */
export function formatLynkSignatureAmount(raw) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return '';
    return Number.isInteger(raw) ? String(raw) : String(raw);
  }
  const s = String(raw).trim();
  if (!s) return '';
  if (/^-?\d+\.0+$/.test(s)) {
    return s.split('.')[0];
  }
  const parsed = Number(s);
  if (Number.isFinite(parsed) && Number.isInteger(parsed)) {
    return String(parsed);
  }
  return s;
}

/**
 * Official Lynk.id Webhook Signature Formula (OpenAPI v1.0.0):
 * sha256_hex(str(grandTotal) + str(refId) + str(message_id) + merchantKey)
 * Plain SHA-256 hex lowercase (NOT HMAC, NOT raw request body).
 */
export function computeLynkWebhookSignature({ grandTotal, refId, messageId, merchantKey }) {
  const amountStr = formatLynkSignatureAmount(grandTotal);
  const refStr = String(refId ?? '');
  const msgStr = String(messageId ?? '');
  const keyStr = String(merchantKey ?? '');
  if (!amountStr || !refStr || !msgStr || !keyStr) return '';
  return crypto
    .createHash('sha256')
    .update(`${amountStr}${refStr}${msgStr}${keyStr}`, 'utf8')
    .digest('hex');
}

export function verifyLynkWebhookSignature({
  signatureHeader,
  grandTotal,
  refId,
  messageId,
  merchantKey,
}) {
  const received = String(signatureHeader || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(received)) {
    return false;
  }
  const expected = computeLynkWebhookSignature({
    grandTotal,
    refId,
    messageId,
    merchantKey,
  });
  if (!/^[a-f0-9]{64}$/.test(expected)) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(received, 'hex'), Buffer.from(expected, 'hex'));
}

function collapseNormalizedTitle(raw) {
  return String(raw || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function parseLynkWebhookPayload(rawBody) {
  const root = rawBody && typeof rawBody === 'object' ? rawBody : {};
  const data = root.data && typeof root.data === 'object' ? root.data : {};
  const messageData =
    data.message_data && typeof data.message_data === 'object' ? data.message_data : {};
  const customerRaw =
    messageData.customer && typeof messageData.customer === 'object' ? messageData.customer : {};
  const totalsRaw =
    messageData.totals && typeof messageData.totals === 'object' ? messageData.totals : {};
  const rawItems = Array.isArray(messageData.items) ? messageData.items : [];

  const items = rawItems.map((entry) => {
    const obj = entry && typeof entry === 'object' ? entry : {};
    return {
      title: String(obj.title ?? obj.name ?? '').trim(),
      price: Number(obj.price),
      qty: Number(obj.qty ?? obj.quantity ?? 1),
      uuid: String(obj.uuid ?? '').trim(),
      blockId: obj.block_id !== undefined && obj.block_id !== null ? String(obj.block_id).trim() : '',
    };
  });

  return {
    event: String(root.event || '').trim().toLowerCase(),
    messageAction: String(data.message_action || '').trim().toUpperCase(),
    messageId: normalizeLynkMessageId(data.message_id || ''),
    rawMessageId: String(data.message_id || '').trim(),
    refId: normalizeLynkRefId(messageData.refId || ''),
    rawRefId: String(messageData.refId || '').trim(),
    createdAt: String(messageData.createdAt || '').trim() || null,
    customer: {
      name: String(customerRaw.name || '').trim().slice(0, 160),
      email: normalizeEmailAddress(customerRaw.email || ''),
      phone: String(customerRaw.phone || '').replace(/[^\d+]/g, '').slice(0, 32),
    },
    items,
    totals: {
      grandTotalRaw: totalsRaw.grandTotal,
      grandTotal: Number(totalsRaw.grandTotal),
      customerPay: Number(totalsRaw.customerPay),
      totalPrice: Number(totalsRaw.totalPrice),
      totalItem: Number(totalsRaw.totalItem),
      discount: Number(totalsRaw.discount || 0),
      convenienceFee: Number(totalsRaw.convenienceFee || 0),
    },
    voucherCode: String(messageData.voucherCode || '').trim(),
  };
}

export function parseConfiguredProductMatchers(rawEnvValue) {
  return String(rawEnvValue || '')
    .split(/[,|\n]/)
    .map((token) => collapseNormalizedTitle(token))
    .filter(Boolean);
}

export function matchOfficialLynkProduct(item, config = {}) {
  if (!item || typeof item !== 'object') return null;

  const personalTokens = parseConfiguredProductMatchers(
    config.personalMatch !== undefined ? config.personalMatch : process.env.LYNK_PRODUCT_PERSONAL_MATCH
  );
  const mitraTokens = parseConfiguredProductMatchers(
    config.mitraMatch !== undefined ? config.mitraMatch : process.env.LYNK_PRODUCT_MITRA_MATCH
  );

  const itemUuid = collapseNormalizedTitle(item.uuid);
  const itemBlockId = collapseNormalizedTitle(item.blockId);
  const itemTitle = collapseNormalizedTitle(item.title);

  const matchesTokenSet = (tokens) => {
    if (tokens.length === 0) return false;
    if (itemUuid && tokens.includes(itemUuid)) return true;
    if (itemBlockId && tokens.includes(itemBlockId)) return true;
    if (itemTitle && tokens.includes(itemTitle)) return true;
    return false;
  };

  const isPersonal = matchesTokenSet(personalTokens);
  const isMitra = matchesTokenSet(mitraTokens);

  if (isPersonal && isMitra) return 'ambiguous';
  if (isPersonal) return 'regular_annual';
  if (isMitra) return 'reseller_one_time';
  return null;
}

export function evaluateLynkOrderEligibility(parsedPayload, config = {}) {
  const items = Array.isArray(parsedPayload?.items) ? parsedPayload.items : [];
  if (items.length === 0) {
    return { outcome: 'ignore', reason: 'EMPTY_ITEMS' };
  }

  const matches = items.map((item) => ({
    item,
    match: matchOfficialLynkProduct(item, config),
  }));

  if (matches.some((entry) => entry.match === 'ambiguous')) {
    return { outcome: 'quarantine', reason: 'QUARANTINED_AMBIGUOUS_PRODUCT' };
  }

  const matchedEntries = matches.filter((entry) => Boolean(entry.match));
  if (matchedEntries.length === 0) {
    return { outcome: 'ignore', reason: 'UNMAPPED_PRODUCT' };
  }

  if (items.length > 1) {
    return { outcome: 'quarantine', reason: 'QUARANTINED_MULTI_ITEM' };
  }

  const primary = matchedEntries[0];
  const qty = Number(primary.item.qty);
  const totalItemRaw = parsedPayload?.totals?.totalItem;
  const totalItem =
    totalItemRaw !== undefined && totalItemRaw !== null && Number.isFinite(Number(totalItemRaw))
      ? Number(totalItemRaw)
      : qty;

  if (!Number.isFinite(qty) || qty <= 0) {
    return { outcome: 'reject', statusCode: 400, reason: 'INVALID_QUANTITY' };
  }
  if (qty > 1 || totalItem > 1) {
    return { outcome: 'quarantine', reason: 'QUARANTINED_MULTI_QTY' };
  }

  const price = Number(primary.item.price);
  const grandTotal = Number(parsedPayload?.totals?.grandTotal);
  const customerPay = Number(parsedPayload?.totals?.customerPay);
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(grandTotal) || grandTotal <= 0) {
    return { outcome: 'reject', statusCode: 400, reason: 'INVALID_ORDER_AMOUNT' };
  }

  const personalMinRaw =
    config.personalMinPrice !== undefined
      ? config.personalMinPrice
      : process.env.LYNK_PERSONAL_MIN_PRICE;
  const mitraMinRaw =
    config.mitraMinPrice !== undefined
      ? config.mitraMinPrice
      : process.env.LYNK_MITRA_MIN_PRICE;
  const configuredMin =
    primary.match === 'reseller_one_time' ? Number(mitraMinRaw || 0) : Number(personalMinRaw || 0);
  if (Number.isFinite(configuredMin) && configuredMin > 0 && price < configuredMin) {
    return { outcome: 'reject', statusCode: 400, reason: 'AMOUNT_BELOW_MINIMUM' };
  }

  return {
    outcome: 'eligible',
    planId: primary.match,
    itemTitle: primary.item.title,
    itemUuid: primary.item.uuid,
    price,
    qty: 1,
    grandTotal,
    customerPay: Number.isFinite(customerPay) && customerPay > 0 ? customerPay : grandTotal,
  };
}

/**
 * Optional Open API Enrichment (Mode 2 — Non-Blocker).
 * If LYNK_OFFICIAL_API_KEY is not configured, skips cleanly in Webhook-First mode.
 */
export async function verifyLynkOrderViaOpenApi(refId, config = {}) {
  const apiKey = String(
    config.apiKey !== undefined ? config.apiKey : process.env.LYNK_OFFICIAL_API_KEY || ''
  ).trim();
  if (!apiKey) {
    return { performed: false, status: 'skipped_webhook_first', ok: true };
  }

  const cleanRef = normalizeLynkRefId(refId);
  if (!cleanRef) {
    return { performed: true, ok: false, statusCode: 400, reason: 'INVALID_REF_ID' };
  }

  const baseUrl = String(config.apiBaseUrl || 'https://api.lynk.id').replace(/\/$/, '');
  const fetchFn = config.fetchImpl || fetchWithTimeout;

  let res;
  try {
    res = await fetchFn(
      `${baseUrl}/v1/orders/${encodeURIComponent(cleanRef)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
      },
      4000
    );
  } catch {
    return { performed: true, ok: false, statusCode: 503, reason: 'OPEN_API_UNAVAILABLE' };
  }

  if (!res || !res.ok) {
    const code = res?.status === 404 ? 404 : 503;
    return {
      performed: true,
      ok: false,
      statusCode: code,
      reason: res?.status === 404 ? 'OPEN_API_ORDER_NOT_FOUND' : 'OPEN_API_HTTP_ERROR',
    };
  }

  const body = await res.json().catch(() => null);
  const orderData = body && typeof body === 'object' ? body.data : null;
  if (!orderData || typeof orderData !== 'object') {
    return { performed: true, ok: false, statusCode: 502, reason: 'OPEN_API_INVALID_RESPONSE' };
  }

  if (String(orderData.status || '').toUpperCase() !== 'PAID') {
    return {
      performed: true,
      ok: false,
      statusCode: 200,
      ignore: true,
      reason: `OPEN_API_STATUS_${String(orderData.status || 'UNKNOWN').toUpperCase()}`,
    };
  }

  const orderItems = Array.isArray(orderData.items) ? orderData.items : [];
  if (orderItems.length !== 1) {
    return {
      performed: true,
      ok: false,
      quarantine: true,
      reason: 'QUARANTINED_OPEN_API_MULTI_ITEM',
    };
  }

  const item = orderItems[0] || {};
  const blockId = item.block_id !== undefined && item.block_id !== null ? String(item.block_id).trim() : '';
  if (!blockId) {
    return {
      performed: true,
      ok: false,
      quarantine: true,
      reason: 'QUARANTINED_NULL_BLOCK_ID',
    };
  }

  const qty = Number(item.quantity);
  if (!Number.isFinite(qty) || qty !== 1) {
    return {
      performed: true,
      ok: false,
      quarantine: true,
      reason: 'QUARANTINED_OPEN_API_MULTI_QTY',
    };
  }

  const price = Number(item.price);
  if (!Number.isFinite(price) || price <= 0) {
    return {
      performed: true,
      ok: false,
      statusCode: 400,
      reason: 'OPEN_API_INVALID_PRICE',
    };
  }

  return {
    performed: true,
    ok: true,
    status: 'PAID',
    blockId,
    itemName: String(item.name || '').trim(),
    price,
    grandTotal: Number(orderData.grand_total || 0),
    createdAt: orderData.created_at || null,
  };
}

function getValidatedRedisCreds() {
  const creds = resolveRetentionRedisCredentials();
  if (!creds.configured) {
    if (isLiveProductionRuntime()) {
      throw new LynkRedisError(
        'Konfigurasi Redis Production belum tersedia untuk operasi Lynk.id.',
        'REDIS_NOT_CONFIGURED_IN_PRODUCTION'
      );
    }
    return { url: '', token: '', configured: false };
  }
  return creds;
}

async function redisGetJson(key, memoryMap) {
  const creds = getValidatedRedisCreds();
  if (!creds.configured) {
    const raw = memoryMap.get(key);
    if (!raw) return null;
    if (typeof raw === 'object' && raw.__expiresAtMs && Date.now() > raw.__expiresAtMs) {
      memoryMap.delete(key);
      return null;
    }
    return typeof raw === 'string' ? JSON.parse(raw) : raw.value !== undefined ? raw.value : raw;
  }

  let res;
  try {
    res = await fetchWithTimeout(`${creds.url.replace(/\/$/, '')}/get/${encodeURIComponent(key)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${creds.token}` },
    });
  } catch {
    throw new LynkRedisError('Gagal membaca data Lynk.id dari Redis.', 'REDIS_READ_FAILED');
  }
  if (!res || !res.ok) {
    throw new LynkRedisError('Gagal membaca data Lynk.id dari Redis.', 'REDIS_READ_FAILED');
  }
  const data = await res.json().catch(() => null);
  if (!data || data.error) {
    throw new LynkRedisError('Respons Redis Lynk.id tidak valid.', 'REDIS_READ_FAILED');
  }
  if (data.result === null || data.result === undefined || data.result === '') {
    return null;
  }
  try {
    return typeof data.result === 'string' ? JSON.parse(data.result) : data.result;
  } catch {
    return null;
  }
}

async function redisSetJson(key, value, memoryMap, ttlSec = 0) {
  const creds = getValidatedRedisCreds();
  const payload = JSON.stringify(value);
  if (!creds.configured) {
    if (ttlSec > 0) {
      memoryMap.set(key, { value: JSON.parse(payload), __expiresAtMs: Date.now() + ttlSec * 1000 });
    } else {
      memoryMap.set(key, JSON.parse(payload));
    }
    return true;
  }

  const query = ttlSec > 0 ? `?EX=${Math.max(1, Math.round(ttlSec))}` : '';
  let res;
  try {
    res = await fetchWithTimeout(
      `${creds.url.replace(/\/$/, '')}/set/${encodeURIComponent(key)}${query}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.token}`,
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: payload,
      }
    );
  } catch {
    throw new LynkRedisError('Gagal menyimpan data Lynk.id ke Redis.', 'REDIS_WRITE_FAILED');
  }
  if (!res || !res.ok) {
    throw new LynkRedisError('Gagal menyimpan data Lynk.id ke Redis.', 'REDIS_WRITE_FAILED');
  }
  const data = await res.json().catch(() => null);
  if (!data || data.error) {
    throw new LynkRedisError('Respons penyimpanan Redis Lynk.id tidak valid.', 'REDIS_WRITE_FAILED');
  }
  return true;
}

async function redisDelKey(key, memoryMap) {
  const creds = getValidatedRedisCreds();
  if (!creds.configured) {
    memoryMap.delete(key);
    return true;
  }

  let res;
  try {
    res = await fetchWithTimeout(`${creds.url.replace(/\/$/, '')}/del/${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${creds.token}` },
    });
  } catch {
    throw new LynkRedisError('Gagal menghapus key sementara Lynk.id di Redis.', 'REDIS_DELETE_FAILED');
  }
  if (!res || !res.ok) {
    throw new LynkRedisError('Gagal menghapus key sementara Lynk.id di Redis.', 'REDIS_DELETE_FAILED');
  }
  return true;
}

export async function getLynkOrderRecord(refId) {
  const key = buildLynkOrderRedisKey(refId);
  if (!key) return null;
  return await redisGetJson(key, localLynkOrderStore);
}

export async function saveLynkOrderRecord(refId, record) {
  const key = buildLynkOrderRedisKey(refId);
  if (!key) throw new Error('INVALID_LYNK_REF_ID');
  return await redisSetJson(key, record, localLynkOrderStore);
}

export async function getLynkMessageRecord(messageId) {
  const key = buildLynkMessageRedisKey(messageId);
  if (!key) return null;
  return await redisGetJson(key, localLynkMessageStore);
}

export async function saveLynkMessageRecord(messageId, record, ttlSec = 0) {
  const key = buildLynkMessageRedisKey(messageId);
  if (!key) throw new Error('INVALID_LYNK_MESSAGE_ID');
  return await redisSetJson(key, record, localLynkMessageStore, ttlSec);
}

export async function claimLynkMessageNx(messageId, record, ttlSec = 60) {
  const key = buildLynkMessageRedisKey(messageId);
  if (!key) return false;
  const creds = getValidatedRedisCreds();
  const payload = JSON.stringify(record);

  if (!creds.configured) {
    const existing = localLynkMessageStore.get(key);
    if (existing) {
      const expired = existing.__expiresAtMs && Date.now() > existing.__expiresAtMs;
      if (!expired) return false;
    }
    localLynkMessageStore.set(key, {
      value: JSON.parse(payload),
      __expiresAtMs: Date.now() + Math.max(1, Math.round(ttlSec)) * 1000,
    });
    return true;
  }

  let res;
  try {
    res = await fetchWithTimeout(
      `${creds.url.replace(/\/$/, '')}/set/${encodeURIComponent(key)}?NX=true&EX=${Math.max(1, Math.round(ttlSec))}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.token}`,
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: payload,
      }
    );
  } catch {
    throw new LynkRedisError('Gagal mengunci event webhook Lynk.id di Redis.', 'REDIS_WRITE_FAILED');
  }
  if (!res || !res.ok) {
    throw new LynkRedisError('Gagal mengunci event webhook Lynk.id di Redis.', 'REDIS_WRITE_FAILED');
  }
  const data = await res.json().catch(() => null);
  if (!data || data.error) {
    throw new LynkRedisError('Respons klaim event Redis Lynk.id tidak valid.', 'REDIS_WRITE_FAILED');
  }
  return data.result === 'OK';
}

export async function deleteLynkMessageRecord(messageId) {
  const key = buildLynkMessageRedisKey(messageId);
  if (!key) return false;
  return await redisDelKey(key, localLynkMessageStore);
}

export async function getLynkClaimOtpRecord(refId) {
  const key = buildLynkClaimOtpRedisKey(refId);
  if (!key) return null;
  return await redisGetJson(key, localLynkClaimOtpStore);
}

export async function saveLynkClaimOtpRecord(refId, record, ttlSec = 600) {
  const key = buildLynkClaimOtpRedisKey(refId);
  if (!key) throw new Error('INVALID_LYNK_REF_ID');
  return await redisSetJson(key, record, localLynkClaimOtpStore, ttlSec);
}

export async function deleteLynkClaimOtpRecord(refId) {
  const key = buildLynkClaimOtpRedisKey(refId);
  if (!key) return false;
  return await redisDelKey(key, localLynkClaimOtpStore);
}

export async function checkLynkClaimRateLimit(
  scopeKey,
  maxAttempts = 5,
  windowMs = 15 * 60 * 1000
) {
  const key = buildLynkClaimRateLimitKey(scopeKey);
  const now = Date.now();
  const entry = await redisGetJson(key, localLynkClaimRateLimitStore);
  if (entry && Number(entry.attempts) >= maxAttempts && now < Number(entry.resetAt || 0)) {
    const retryAfterSeconds = Math.max(1, Math.ceil((Number(entry.resetAt) - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }
  return { allowed: true, attempts: entry && now < Number(entry.resetAt || 0) ? Number(entry.attempts) : 0, windowMs };
}

export async function recordLynkClaimRateLimitAttempt(scopeKey, windowMs = 15 * 60 * 1000) {
  const key = buildLynkClaimRateLimitKey(scopeKey);
  const now = Date.now();
  const existing = await redisGetJson(key, localLynkClaimRateLimitStore);
  const activeWindow = existing && now < Number(existing.resetAt || 0);
  const attempts = activeWindow ? Number(existing.attempts || 0) + 1 : 1;
  const resetAt = activeWindow ? Number(existing.resetAt) : now + windowMs;
  const ttlSec = Math.max(60, Math.ceil((resetAt - now) / 1000));
  await redisSetJson(key, { attempts, resetAt }, localLynkClaimRateLimitStore, ttlSec);
  return { attempts, resetAt };
}
