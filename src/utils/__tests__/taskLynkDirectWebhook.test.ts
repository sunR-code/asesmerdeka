import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class LocalStorageMock {
  private store = new Map<string, string>();
  get length() {
    return this.store.size;
  }
  key(index: number) {
    return Array.from(this.store.keys())[index] ?? null;
  }
  getItem(key: string) {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.store.set(String(key), String(value));
  }
  removeItem(key: string) {
    this.store.delete(key);
  }
  clear() {
    this.store.clear();
  }
}

const localStorageMock = new LocalStorageMock();
if (typeof globalThis.window === 'undefined') {
  (globalThis as unknown as Record<string, unknown>).window = globalThis;
}
const winAny = globalThis.window as unknown as Record<string, unknown>;
if (typeof winAny.addEventListener !== 'function') winAny.addEventListener = () => {};
if (typeof winAny.removeEventListener !== 'function') winAny.removeEventListener = () => {};
if (typeof winAny.dispatchEvent !== 'function') winAny.dispatchEvent = () => true;
Object.defineProperty(globalThis, 'localStorage', {
  value: localStorageMock,
  writable: true,
});

// @ts-expect-error ESM serverless route
import lynkWebhookHandler from '../../../api/webhooks/lynk/[token].js';
// @ts-expect-error ESM serverless route
import activateLicenseHandler, {
  localSeatMemoryStore,
  localLicenseRegistryStore,
  localResellerPaymentRefStore,
  localRevokedLicensesSet,
  localStagingRevokedLicensesSet,
} from '../../../api/activate-license.js';
// @ts-expect-error ESM serverless helper
import {
  clearLynkMemoryStores,
  computeLynkWebhookSignature,
  getLynkOrderRecord,
  getLynkMessageRecord,
  getLynkClaimOtpRecord,
  localLynkOrderStore,
  verifyLynkOrderViaOpenApi,
} from '../../../api/_lib/lynkidWebhook.js';
// @ts-expect-error ESM serverless helper
import { isValidOwnedWorkspaceKey } from '../../../api/_lib/workspaceRetention.js';
// @ts-expect-error ESM serverless helper
import { isProtectedLogicalKey } from '../../../api/_lib/workspaceRetentionCleanup.js';

import { getLynkCheckoutUrl } from '../paymentGateway';
import { LicenseModal } from '../../components/LicenseModal';

const WEBHOOK_TOKEN = 'lynk_tok_synthetic_0123456789abcdef0123456789abcdef';
const MERCHANT_KEY = 'lynk_mk_synthetic_secret_9876543210';
const STAGING_SIGNING_SECRET = 'synthetic-staging-signing-secret-32chars-xyz';
const PERSONAL_UUID = 'uuid-personal-001-82-1001';
const MITRA_UUID = 'uuid-mitra-002-82-2002';

const ENV_KEYS = [
  'VERCEL_ENV',
  'NODE_ENV',
  'VERCEL_GIT_COMMIT_REF',
  'UPSTASH_REDIS_REST_URL',
  'UPSTASH_REDIS_REST_TOKEN',
  'KV_REST_API_URL',
  'KV_REST_API_TOKEN',
  'ASESMERDEKA_STAGING_LICENSE_SIGNING_SECRET',
  'LYNK_OFFICIAL_WEBHOOK_TOKEN',
  'LYNK_OFFICIAL_MERCHANT_KEY',
  'LYNK_OFFICIAL_API_KEY',
  'LYNK_PRODUCT_PERSONAL_MATCH',
  'LYNK_PRODUCT_MITRA_MATCH',
  'LYNK_PERSONAL_MIN_PRICE',
  'LYNK_MITRA_MIN_PRICE',
  'RESEND_API_KEY',
  'EMAIL_FROM_ADDRESS',
  'APP_PUBLIC_URL',
];

function createMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: Record<string, unknown> = {};
  return {
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
      return this;
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: Record<string, unknown>) {
      body = payload;
      return this;
    },
    end() {
      return this;
    },
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
    get headers() {
      return headers;
    },
  };
}

function makePaymentPayload(overrides: {
  event?: string;
  messageAction?: string;
  messageId?: string;
  refId?: string;
  email?: string;
  name?: string;
  phone?: string;
  items?: Array<Record<string, unknown>>;
  grandTotal?: number;
  customerPay?: number;
  totalItem?: number;
} = {}) {
  const refId = overrides.refId ?? 'LYNKORD20260001';
  const messageId = overrides.messageId ?? 'API_CALL_100001';
  const grandTotal = overrides.grandTotal ?? 149000;
  const customerPay = overrides.customerPay ?? grandTotal + 3500;
  const items = overrides.items ?? [
    {
      title: 'AsesMerdeka Personal',
      price: 149000,
      qty: 1,
      uuid: PERSONAL_UUID,
    },
  ];
  const totalItem =
    overrides.totalItem ??
    items.reduce((sum, item) => sum + Number(item.qty ?? 1), 0);

  return {
    event: overrides.event ?? 'payment.received',
    data: {
      message_action: overrides.messageAction ?? 'SUCCESS',
      message_code: '0',
      message_id: messageId,
      message_data: {
        refId,
        createdAt: '2026-12-28T10:00:00',
        customer: {
          name: overrides.name ?? 'Ibu Sari Sintetis',
          email: overrides.email ?? 'sari.uji@example.test',
          phone: overrides.phone ?? '6281234567890',
        },
        items,
        totals: {
          grandTotal,
          customerPay,
          totalItem,
          totalPrice: items.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.qty ?? 1), 0),
          discount: 0,
          convenienceFee: 0,
        },
      },
    },
  };
}

function signPayload(payload: ReturnType<typeof makePaymentPayload>, merchantKey = MERCHANT_KEY) {
  return computeLynkWebhookSignature({
    grandTotal: payload.data.message_data.totals.grandTotal,
    refId: payload.data.message_data.refId,
    messageId: payload.data.message_id,
    merchantKey,
  });
}

describe('Fase 4B — Lynk.id Direct Sales Webhook, Resend Delivery Proof & OTP Order Claim', () => {
  let savedEnv: Record<string, string | undefined>;
  let originalFetch: typeof globalThis.fetch;
  let sentEmails: Array<Record<string, unknown>>;

  beforeEach(() => {
    savedEnv = {};
    for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
    originalFetch = globalThis.fetch;
    sentEmails = [];

    delete process.env.VERCEL_ENV;
    delete process.env.NODE_ENV;
    delete process.env.VERCEL_GIT_COMMIT_REF;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    delete process.env.LYNK_OFFICIAL_API_KEY;
    delete process.env.LYNK_PERSONAL_MIN_PRICE;
    delete process.env.LYNK_MITRA_MIN_PRICE;

    process.env.VERCEL_ENV = 'development';
    process.env.LYNK_OFFICIAL_WEBHOOK_TOKEN = WEBHOOK_TOKEN;
    process.env.LYNK_OFFICIAL_MERCHANT_KEY = MERCHANT_KEY;
    process.env.LYNK_PRODUCT_PERSONAL_MATCH = `${PERSONAL_UUID},AsesMerdeka Personal`;
    process.env.LYNK_PRODUCT_MITRA_MATCH = `${MITRA_UUID},AsesMerdeka Mitra`;
    process.env.RESEND_API_KEY = 're_synthetic_key_12345';
    process.env.EMAIL_FROM_ADDRESS = 'AsesMerdeka <noreply@example.test>';
    process.env.APP_PUBLIC_URL = 'https://asesmerdeka.vercel.app';
    process.env.ASESMERDEKA_STAGING_LICENSE_SIGNING_SECRET = STAGING_SIGNING_SECRET;

    clearLynkMemoryStores();
    localSeatMemoryStore.clear();
    localLicenseRegistryStore.length = 0;
    localResellerPaymentRefStore.clear();
    localRevokedLicensesSet.clear();
    localStagingRevokedLicensesSet.clear();
    localStorageMock.clear();

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://api.resend.com/emails') {
        const parsed = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        sentEmails.push(parsed);
        return new Response(JSON.stringify({ id: `re_msg_${sentEmails.length}` }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'UNEXPECTED_URL' }), { status: 500 });
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    vi.restoreAllMocks();
  });

  it('1. Valid Personal payment.received issues 1 ASM-RG26-* with expiresAt:null, saves proof log & hides raw code', async () => {
    const payload = makePaymentPayload({ refId: 'ORD_PERS_001', messageId: 'MSG_001' });
    const sig = signPayload(payload);
    const res = createMockRes();

    await lynkWebhookHandler(
      {
        method: 'POST',
        query: { token: WEBHOOK_TOKEN },
        headers: { 'x-lynk-signature': sig },
        body: payload,
      },
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.licenseIssued).toBe(true);
    expect(res.body.planId).toBe('regular_annual');
    expect(res.body.deliveryStatus).toBe('sent');
    expect(res.body.licenseCode).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('sari.uji@example.test');
    expect(JSON.stringify(res.body)).not.toContain(MERCHANT_KEY);
    expect(JSON.stringify(res.body)).not.toContain(WEBHOOK_TOKEN);

    const order = await getLynkOrderRecord('ORD_PERS_001');
    expect(order?.status).toBe('issued');
    expect(String(order?.licenseCode)).toMatch(/^ASM-RG26-/);
    expect(order?.deliveryProof?.status).toBe('sent');
    expect(order?.deliveryProof?.providerMessageId).toBe('re_msg_1');
    expect(localLicenseRegistryStore).toHaveLength(1);
    expect(localLicenseRegistryStore[0].expiresAt).toBeNull();
    expect(localLicenseRegistryStore[0].activatedAt).toBeNull();
    expect(localLicenseRegistryStore[0].lifecycleState).toBe('paid');
    expect(localSeatMemoryStore.get(`asesmerdeka:seats:v1:${order.licenseCode}`)?.expiresAt).toBeNull();
    expect(sentEmails).toHaveLength(1);
    expect(String(sentEmails[0].text)).toContain(String(order.licenseCode));
  });

  it('2. Valid Mitra payment.received issues 1 ASM-RS26-* with resellerRights:true & payment ref index', async () => {
    const payload = makePaymentPayload({
      refId: 'ORD_MITRA_001',
      messageId: 'MSG_002',
      grandTotal: 999000,
      items: [{ title: 'AsesMerdeka Mitra', price: 999000, qty: 1, uuid: MITRA_UUID }],
    });
    const res = createMockRes();

    await lynkWebhookHandler(
      {
        method: 'POST',
        query: { token: WEBHOOK_TOKEN },
        headers: { 'x-lynk-signature': signPayload(payload) },
        body: payload,
      },
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.planId).toBe('reseller_one_time');
    const order = await getLynkOrderRecord('ORD_MITRA_001');
    expect(String(order?.licenseCode)).toMatch(/^ASM-RS26-/);
    expect(localLicenseRegistryStore[0].resellerRights).toBe(true);
    expect(localLicenseRegistryStore[0].expiresAt).toBeNull();
    expect(String(localLicenseRegistryStore[0].resellerId)).toMatch(/^RSL-/);
    expect(localResellerPaymentRefStore.size).toBe(1);
  });

  it('3. Staging Preview issues ASM-STG2-RG26-* and rejects non-staging Preview branch (403)', async () => {
    process.env.VERCEL_ENV = 'preview';
    process.env.VERCEL_GIT_COMMIT_REF = 'staging';
    const payload = makePaymentPayload({ refId: 'ORD_STG_001', messageId: 'MSG_STG_001' });
    const resOk = createMockRes();
    await lynkWebhookHandler(
      {
        method: 'POST',
        query: { token: WEBHOOK_TOKEN },
        headers: { 'x-lynk-signature': signPayload(payload) },
        body: payload,
      },
      resOk
    );
    expect(resOk.statusCode).toBe(200);
    expect(resOk.body.environment).toBe('staging');
    const order = await getLynkOrderRecord('ORD_STG_001');
    expect(String(order?.licenseCode)).toMatch(/^ASM-STG2-RG26-/);

    process.env.VERCEL_GIT_COMMIT_REF = 'feature/other-branch';
    const payload2 = makePaymentPayload({ refId: 'ORD_STG_002', messageId: 'MSG_STG_002' });
    const resBlocked = createMockRes();
    await lynkWebhookHandler(
      {
        method: 'POST',
        query: { token: WEBHOOK_TOKEN },
        headers: { 'x-lynk-signature': signPayload(payload2) },
        body: payload2,
      },
      resBlocked
    );
    expect(resBlocked.statusCode).toBe(403);
    expect(localLicenseRegistryStore).toHaveLength(1);
  });

  it('4. Rejects non-POST (405), missing token config (503), wrong token (401), and invalid signature (401)', async () => {
    const resMethod = createMockRes();
    await lynkWebhookHandler({ method: 'GET', query: { token: WEBHOOK_TOKEN } }, resMethod);
    expect(resMethod.statusCode).toBe(405);

    const resWrongToken = createMockRes();
    await lynkWebhookHandler(
      { method: 'POST', query: { token: 'wrong-token' }, headers: {}, body: {} },
      resWrongToken
    );
    expect(resWrongToken.statusCode).toBe(401);

    delete process.env.LYNK_OFFICIAL_WEBHOOK_TOKEN;
    const resMissingCfg = createMockRes();
    await lynkWebhookHandler(
      { method: 'POST', query: { token: WEBHOOK_TOKEN }, headers: {}, body: {} },
      resMissingCfg
    );
    expect(resMissingCfg.statusCode).toBe(503);

    process.env.LYNK_OFFICIAL_WEBHOOK_TOKEN = WEBHOOK_TOKEN;
    const payload = makePaymentPayload({ refId: 'ORD_SIG_BAD', messageId: 'MSG_SIG_BAD' });
    const resBadSig = createMockRes();
    await lynkWebhookHandler(
      {
        method: 'POST',
        query: { token: WEBHOOK_TOKEN },
        headers: { 'x-lynk-signature': '0'.repeat(64) },
        body: payload,
      },
      resBadSig
    );
    expect(resBadSig.statusCode).toBe(401);
    expect(localLicenseRegistryStore).toHaveLength(0);
  });

  it('5. test_event without signature returns 200 OK and creates zero licenses', async () => {
    const res = createMockRes();
    await lynkWebhookHandler(
      {
        method: 'POST',
        query: { token: WEBHOOK_TOKEN },
        headers: {},
        body: { event: 'test_event' },
      },
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.event).toBe('test_event');
    expect(res.body.licenseIssued).toBe(false);
    expect(localLicenseRegistryStore).toHaveLength(0);
    expect(sentEmails).toHaveLength(0);
  });

  it('6. Idempotency blocks duplicate message_id, manual Resend refId replay, and concurrent deliveries', async () => {
    const payload = makePaymentPayload({ refId: 'ORD_IDEMP_001', messageId: 'MSG_IDEMP_1' });
    const sig1 = signPayload(payload);

    // Concurrent deliveries of same refId
    const resA = createMockRes();
    const resB = createMockRes();
    await Promise.all([
      lynkWebhookHandler(
        { method: 'POST', query: { token: WEBHOOK_TOKEN }, headers: { 'x-lynk-signature': sig1 }, body: payload },
        resA
      ),
      lynkWebhookHandler(
        { method: 'POST', query: { token: WEBHOOK_TOKEN }, headers: { 'x-lynk-signature': sig1 }, body: payload },
        resB
      ),
    ]);
    expect(resA.statusCode).toBe(200);
    expect(resB.statusCode).toBe(200);
    expect(localLicenseRegistryStore).toHaveLength(1);
    expect([resA.body.licenseIssued, resB.body.licenseIssued].filter(Boolean)).toHaveLength(1);

    // Manual Resend with NEW message_id for SAME refId
    const resendPayload = makePaymentPayload({ refId: 'ORD_IDEMP_001', messageId: 'MSG_IDEMP_2' });
    const resReplay = createMockRes();
    await lynkWebhookHandler(
      {
        method: 'POST',
        query: { token: WEBHOOK_TOKEN },
        headers: { 'x-lynk-signature': signPayload(resendPayload) },
        body: resendPayload,
      },
      resReplay
    );
    expect(resReplay.statusCode).toBe(200);
    expect(resReplay.body.idempotentReplay).toBe(true);
    expect(resReplay.body.licenseIssued).toBe(false);
    expect(localLicenseRegistryStore).toHaveLength(1);
    expect(sentEmails).toHaveLength(1);
  });

  it('7-10. Quarantines qty>1 & multi-item, ignores unmapped product, rejects price<=0 or grandTotal<=0', async () => {
    // 7. qty > 1
    const qtyPayload = makePaymentPayload({
      refId: 'ORD_QTY_2',
      messageId: 'MSG_QTY_2',
      items: [{ title: 'AsesMerdeka Personal', price: 149000, qty: 2, uuid: PERSONAL_UUID }],
      grandTotal: 298000,
    });
    const resQty = createMockRes();
    await lynkWebhookHandler(
      { method: 'POST', query: { token: WEBHOOK_TOKEN }, headers: { 'x-lynk-signature': signPayload(qtyPayload) }, body: qtyPayload },
      resQty
    );
    expect(resQty.statusCode).toBe(200);
    expect(resQty.body.quarantined).toBe(true);
    expect(resQty.body.reason).toBe('QUARANTINED_MULTI_QTY');

    // 8. multi-item
    const multiPayload = makePaymentPayload({
      refId: 'ORD_MULTI_ITEM',
      messageId: 'MSG_MULTI_ITEM',
      items: [
        { title: 'AsesMerdeka Personal', price: 149000, qty: 1, uuid: PERSONAL_UUID },
        { title: 'Ebook Lain', price: 25000, qty: 1, uuid: 'other-uuid' },
      ],
      grandTotal: 174000,
    });
    const resMulti = createMockRes();
    await lynkWebhookHandler(
      { method: 'POST', query: { token: WEBHOOK_TOKEN }, headers: { 'x-lynk-signature': signPayload(multiPayload) }, body: multiPayload },
      resMulti
    );
    expect(resMulti.statusCode).toBe(200);
    expect(resMulti.body.quarantined).toBe(true);
    expect(resMulti.body.reason).toBe('QUARANTINED_MULTI_ITEM');

    // 9. unmapped product
    const otherPayload = makePaymentPayload({
      refId: 'ORD_OTHER',
      messageId: 'MSG_OTHER',
      items: [{ title: 'Produk Tidak Terkait', price: 50000, qty: 1, uuid: 'unknown-999' }],
      grandTotal: 50000,
    });
    const resOther = createMockRes();
    await lynkWebhookHandler(
      { method: 'POST', query: { token: WEBHOOK_TOKEN }, headers: { 'x-lynk-signature': signPayload(otherPayload) }, body: otherPayload },
      resOther
    );
    expect(resOther.statusCode).toBe(200);
    expect(resOther.body.ignored).toBe(true);
    expect(resOther.body.reason).toBe('UNMAPPED_PRODUCT');
    expect((await getLynkMessageRecord('MSG_OTHER'))?.status).toBe('ignored');

    // 10. price <= 0
    const zeroPayload = makePaymentPayload({
      refId: 'ORD_ZERO',
      messageId: 'MSG_ZERO',
      items: [{ title: 'AsesMerdeka Personal', price: 0, qty: 1, uuid: PERSONAL_UUID }],
      grandTotal: 0,
    });
    const resZero = createMockRes();
    await lynkWebhookHandler(
      { method: 'POST', query: { token: WEBHOOK_TOKEN }, headers: { 'x-lynk-signature': signPayload(zeroPayload) }, body: zeroPayload },
      resZero
    );
    expect(resZero.statusCode).toBe(400);
    expect(resZero.body.reason).toBe('INVALID_ORDER_AMOUNT');
    expect(localLicenseRegistryStore).toHaveLength(0);
  });

  it('11. Production Redis outage fails closed with 503 so Lynk records failure for manual Resend', async () => {
    process.env.VERCEL_ENV = 'production';
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    const payload = makePaymentPayload({ refId: 'ORD_REDIS_DOWN', messageId: 'MSG_REDIS_DOWN' });
    const res = createMockRes();

    await lynkWebhookHandler(
      { method: 'POST', query: { token: WEBHOOK_TOKEN }, headers: { 'x-lynk-signature': signPayload(payload) }, body: payload },
      res
    );

    expect(res.statusCode).toBe(503);
    expect(res.body.redisUnavailable).toBe(true);
    expect(localLicenseRegistryStore).toHaveLength(0);
  });

  it('12. Email failure preserves issued order; Resend retries email without minting a second license', async () => {
    let failEmail = true;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === 'https://api.resend.com/emails') {
        if (failEmail) {
          return new Response(JSON.stringify({ message: 'temporary outage' }), { status: 500 });
        }
        const parsed = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        sentEmails.push(parsed);
        return new Response(JSON.stringify({ id: 're_retry_ok' }), { status: 200 });
      }
      return new Response('{}', { status: 500 });
    }) as typeof fetch;

    const payload = makePaymentPayload({ refId: 'ORD_EMAIL_RETRY', messageId: 'MSG_EM_1' });
    const res1 = createMockRes();
    await lynkWebhookHandler(
      { method: 'POST', query: { token: WEBHOOK_TOKEN }, headers: { 'x-lynk-signature': signPayload(payload) }, body: payload },
      res1
    );
    expect(res1.statusCode).toBe(200);
    expect(res1.body.licenseIssued).toBe(true);
    expect(res1.body.deliveryStatus).toBe('failed');
    const issuedCode = (await getLynkOrderRecord('ORD_EMAIL_RETRY'))?.licenseCode;
    expect(issuedCode).toBeTruthy();

    failEmail = false;
    const res2 = createMockRes();
    await lynkWebhookHandler(
      { method: 'POST', query: { token: WEBHOOK_TOKEN }, headers: { 'x-lynk-signature': signPayload(payload) }, body: payload },
      res2
    );
    expect(res2.statusCode).toBe(200);
    expect(res2.body.idempotentReplay).toBe(true);
    expect(res2.body.licenseIssued).toBe(false);
    expect(res2.body.emailRetried).toBe(true);
    expect(res2.body.deliveryStatus).toBe('sent');
    expect(localLicenseRegistryStore).toHaveLength(1);
    expect(sentEmails).toHaveLength(1);
    expect(String(sentEmails[0].text)).toContain(String(issuedCode));
  });

  it('13. Optional Open API enrichment validates PAID & quarantines null block_id', async () => {
    const mockFetchPaid = vi.fn(async () =>
      new Response(
        JSON.stringify({
          data: {
            status: 'PAID',
            grand_total: 152500,
            created_at: '2026-12-28T03:00:00Z',
            items: [{ block_id: '82-1001', name: 'AsesMerdeka Personal', quantity: 1, price: 149000 }],
          },
        }),
        { status: 200 }
      )
    );
    const okRes = await verifyLynkOrderViaOpenApi('ORD_API_1', {
      apiKey: 'lynk_sk_test',
      fetchImpl: mockFetchPaid,
    });
    expect(okRes.performed).toBe(true);
    expect(okRes.ok).toBe(true);
    expect(okRes.blockId).toBe('82-1001');

    const mockFetchNullBlock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          data: {
            status: 'PAID',
            items: [{ block_id: null, name: 'AsesMerdeka Personal', quantity: 1, price: 149000 }],
          },
        }),
        { status: 200 }
      )
    );
    const nullRes = await verifyLynkOrderViaOpenApi('ORD_API_2', {
      apiKey: 'lynk_sk_test',
      fetchImpl: mockFetchNullBlock,
    });
    expect(nullRes.performed).toBe(true);
    expect(nullRes.ok).toBe(false);
    expect(nullRes.quarantine).toBe(true);
    expect(nullRes.reason).toBe('QUARANTINED_NULL_BLOCK_ID');
  });

  it('14. Self-service OTP claim validates email, locks after 5 wrong OTPs, enforces single-use & env boundary', async () => {
    const payload = makePaymentPayload({
      refId: 'ORD_CLAIM_001',
      messageId: 'MSG_CLAIM_001',
      email: 'guru.klaim@example.test',
    });
    const resHook = createMockRes();
    await lynkWebhookHandler(
      { method: 'POST', query: { token: WEBHOOK_TOKEN }, headers: { 'x-lynk-signature': signPayload(payload) }, body: payload },
      resHook
    );
    expect(resHook.statusCode).toBe(200);
    const issuedCode = String((await getLynkOrderRecord('ORD_CLAIM_001'))?.licenseCode);

    // Wrong email -> 404 generic
    const resWrongEmail = createMockRes();
    await activateLicenseHandler(
      {
        method: 'POST',
        headers: {},
        body: { action: 'request_lynk_claim_otp', refId: 'ORD_CLAIM_001', email: 'other@example.test' },
      },
      resWrongEmail
    );
    expect(resWrongEmail.statusCode).toBe(404);

    // Valid request -> sends OTP email
    const resReqOtp = createMockRes();
    await activateLicenseHandler(
      {
        method: 'POST',
        headers: {},
        body: { action: 'request_lynk_claim_otp', refId: 'ORD_CLAIM_001', email: 'guru.klaim@example.test' },
      },
      resReqOtp
    );
    expect(resReqOtp.statusCode).toBe(200);
    expect(resReqOtp.body.otpSent).toBe(true);
    const otpEmailText = String(sentEmails[sentEmails.length - 1].text);
    const otpMatch = otpEmailText.match(/\b(\d{6})\b/);
    expect(otpMatch).toBeTruthy();
    const realOtp = otpMatch![1];

    // Wrong OTP 1x -> 401
    const resWrongOtp = createMockRes();
    await activateLicenseHandler(
      {
        method: 'POST',
        headers: {},
        body: {
          action: 'verify_lynk_claim_otp',
          refId: 'ORD_CLAIM_001',
          email: 'guru.klaim@example.test',
          otpCode: realOtp === '000000' ? '111111' : '000000',
        },
      },
      resWrongOtp
    );
    expect(resWrongOtp.statusCode).toBe(401);
    expect(resWrongOtp.body.reason).toBe('INVALID_OTP');

    // Valid OTP -> returns licenseCode & deletes OTP (single-use)
    const resVerifyOk = createMockRes();
    await activateLicenseHandler(
      {
        method: 'POST',
        headers: {},
        body: {
          action: 'verify_lynk_claim_otp',
          refId: 'ORD_CLAIM_001',
          email: 'guru.klaim@example.test',
          otpCode: realOtp,
        },
      },
      resVerifyOk
    );
    expect(resVerifyOk.statusCode).toBe(200);
    expect(resVerifyOk.body.licenseCode).toBe(issuedCode);
    expect(await getLynkClaimOtpRecord('ORD_CLAIM_001')).toBeNull();

    // Replay same OTP -> 401
    const resReplayOtp = createMockRes();
    await activateLicenseHandler(
      {
        method: 'POST',
        headers: {},
        body: {
          action: 'verify_lynk_claim_otp',
          refId: 'ORD_CLAIM_001',
          email: 'guru.klaim@example.test',
          otpCode: realOtp,
        },
      },
      resReplayOtp
    );
    expect(resReplayOtp.statusCode).toBe(401);

    // 5 wrong OTP attempts lock & delete the OTP record (fresh IP)
    const resReqOtp2 = createMockRes();
    await activateLicenseHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.20' },
        body: { action: 'request_lynk_claim_otp', refId: 'ORD_CLAIM_001', email: 'guru.klaim@example.test' },
      },
      resReqOtp2
    );
    expect(resReqOtp2.statusCode).toBe(200);
    const otp2Match = String(sentEmails[sentEmails.length - 1].text).match(/\b(\d{6})\b/);
    const badOtp2 = otp2Match![1] === '222222' ? '333333' : '222222';
    let lastBadRes = createMockRes();
    for (let i = 0; i < 5; i++) {
      lastBadRes = createMockRes();
      await activateLicenseHandler(
        {
          method: 'POST',
          headers: { 'x-forwarded-for': '198.51.100.21' },
          body: {
            action: 'verify_lynk_claim_otp',
            refId: 'ORD_CLAIM_001',
            email: 'guru.klaim@example.test',
            otpCode: badOtp2,
          },
        },
        lastBadRes
      );
    }
    expect(lastBadRes.statusCode).toBe(401);
    expect(lastBadRes.body.reason).toBe('OTP_MAX_ATTEMPTS_EXCEEDED');
    expect(await getLynkClaimOtpRecord('ORD_CLAIM_001')).toBeNull();

    // Cross-env check: preview cannot claim production order
    process.env.VERCEL_ENV = 'preview';
    process.env.VERCEL_GIT_COMMIT_REF = 'staging';
    const resCrossEnv = createMockRes();
    await activateLicenseHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.5' },
        body: { action: 'request_lynk_claim_otp', refId: 'ORD_CLAIM_001', email: 'guru.klaim@example.test' },
      },
      resCrossEnv
    );
    expect(resCrossEnv.statusCode).toBe(404);
    expect(localLynkClaimOtpStoreCheck()).toBe(true);
  });

  it('15. Protects lynkid/marketplace/activation prefixes, sanitizes checkout URLs, and renders claim UI in LicenseModal', () => {
    for (const prefix of ['asesmerdeka:lynkid:', 'asesmerdeka:marketplace:', 'asesmerdeka:activation:']) {
      expect(isProtectedLogicalKey(`${prefix}order:v1:TEST`)).toBe(true);
      expect(isValidOwnedWorkspaceKey(`${prefix}order:v1:TEST`, 'ASMRG26TEST', 1)).toBe(false);
    }

    expect(getLynkCheckoutUrl('regular_annual', 'https://lynk.id/asesmerdeka/personal')).toBe(
      'https://lynk.id/asesmerdeka/personal'
    );
    expect(getLynkCheckoutUrl('regular_annual', 'http://lynk.id/insecure')).toBe('');
    expect(getLynkCheckoutUrl('regular_annual', 'javascript:alert(1)')).toBe('');
    expect(getLynkCheckoutUrl('reseller_one_time', '')).toBe('');

    const html = renderToStaticMarkup(
      React.createElement(LicenseModal, {
        isOpen: true,
        onClose: () => {},
        quota: {
          tier: 'free',
          totalCredits: 0,
          remainingCredits: 0,
          usedCredits: 0,
          isActivated: false,
        },
        onUpdateQuota: () => {},
        initialWhatsAppModalPlanId: 'regular_annual',
      })
    );
    expect(html).toContain('Pembelian Online Sementara Belum Tersedia');
    expect(html).toContain('data-testid="btn-toggle-lynk-claim"');
  });

  it('16. vercel.json excludes /api/ from SPA index.html fallback so dynamic webhook routes are invoked', () => {
    const vercelConfig = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8')
    ) as { rewrites?: Array<{ source: string; destination: string }>; crons?: unknown[] };
    const rewrites = vercelConfig.rewrites || [];
    expect(rewrites.some((r) => r.source === '/(.*)' && r.destination === '/index.html')).toBe(false);
    expect(rewrites).toContainEqual({ source: '/((?!api/).*)', destination: '/index.html' });
    expect(vercelConfig.crons ?? []).toHaveLength(0);
  });
});

function localLynkClaimOtpStoreCheck(): boolean {
  return localLynkOrderStore.size >= 1;
}
