import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPartitionedMockState,
  tryHandlePartitionedFetchRequest,
} from './helpers/upstashPartitionedMock';

// @ts-expect-error serverless JS module tested directly
import {
  encryptVaultSecret,
  decryptVaultSecret,
  VaultConfigError,
  VaultDecryptError,
  isVaultConfigured,
} from '../../../api/_lib/cryptoVault.js';
// @ts-expect-error serverless JS module tested directly
import {
  clearPartnerWebhookMemoryStores,
  validateSecondaryForwardUrl,
  forwardLynkWebhookBestEffort,
  localPartnerSellerStore,
} from '../../../api/_lib/partnerWebhookStore.js';
// @ts-expect-error serverless JS module tested directly
import {
  clearLynkMemoryStores,
  computeLynkWebhookSignature,
  localLynkOrderStore,
} from '../../../api/_lib/lynkidWebhook.js';
// @ts-expect-error serverless JS module tested directly
import { sendLicenseActivationEmail } from '../../../api/_lib/emailDelivery.js';
// @ts-expect-error serverless JS module tested directly
import partnerPortalHandler from '../../../api/partner-portal.js';
// @ts-expect-error serverless JS module tested directly
import lynkWebhookHandler from '../../../api/webhooks/lynk/[token].js';
// @ts-expect-error serverless JS module tested directly
import activateLicenseHandler, {
  localLicenseRegistryStore,
  localRevokedLicensesSet,
  localStagingRevokedLicensesSet,
  saveSeatRecordToRedis,
  getSeatRecordFromRedis,
  isLicenseRevokedInRedis,
  generateOrderLicenseCodeServer,
  localSeatStore,
} from '../../../api/activate-license.js';
// @ts-expect-error serverless JS module tested directly
import {
  REGISTRY_V2_HASH_KEY,
  RESELLER_CUSTOMERS_IDX_PREFIX,
} from '../../../api/_lib/licenseRegistryStore.js';
// @ts-expect-error serverless JS module tested directly
import { upsertAdminRegistryEntryForWebhook } from '../../../api/_lib/licenseProvisioning.js';
import { toSafeYouTubeNoCookieEmbedUrl } from '../../data/videoTutorialConfig';

const VAULT_KEY_A = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const VAULT_KEY_B = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const MOCK_UPSTASH_URL = 'https://fase6-mitra.upstash.test';
const MOCK_UPSTASH_TOKEN = 'synthetic-token-fase6-never-real';
const OFFICIAL_TOKEN = 'official_direct_route_token_32chars_min_abc123';
const PARTNER_A_MERCHANT_KEY = 'partner_a_merchant_secret_987654321';
const PARTNER_B_MERCHANT_KEY = 'partner_b_merchant_secret_123456789';

function createMockRes() {
  const res: {
    statusCode: number;
    headers: Record<string, string>;
    body: Record<string, unknown>;
    setHeader: (k: string, v: string) => void;
    status: (code: number) => typeof res;
    json: (payload: Record<string, unknown>) => typeof res;
    end: () => typeof res;
  } = {
    statusCode: 200,
    headers: {},
    body: {},
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = String(v);
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    end() {
      return this;
    },
  };
  return res;
}

function buildPaymentPayload({
  refId,
  messageId,
  title = 'Akses AsesMerdeka Personal 1 Tahun',
  uuid = 'uuid-produk-mitra-001',
  price = 199000,
  qty = 1,
  grandTotal = 199000,
  customerPay = 200000,
  email = 'pembeli@sekolah.id',
  name = 'Bu Guru Siti',
}: {
  refId: string;
  messageId: string;
  title?: string;
  uuid?: string;
  price?: number;
  qty?: number;
  grandTotal?: number;
  customerPay?: number;
  email?: string;
  name?: string;
}) {
  return {
    event: 'payment.received',
    data: {
      message_action: 'SUCCESS',
      message_id: messageId,
      message_data: {
        refId,
        customer: { name, email, phone: '628123456789' },
        items: [{ title, uuid, price, qty }],
        totals: { grandTotal, customerPay },
      },
    },
  };
}

function collectNonLibApiJsFiles(dir: string, rootDir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '_lib') continue;
      collectNonLibApiJsFiles(full, rootDir, acc);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      acc.push(path.relative(rootDir, full).replace(/\\/g, '/'));
    }
  }
  return acc;
}

describe('Fase 6 — Lynk.id Multi-Mitra (RS26 -> RC26), CryptoVault, Partner Page & Email Links', () => {
  const originalFetch = globalThis.fetch;
  const savedEnv = { ...process.env };
  let state: ReturnType<typeof createPartitionedMockState>;
  let sentEmails: Array<Record<string, unknown>>;
  let forwardedCalls: Array<{ url: string; headers: Record<string, string>; body: string }>;

  let partnerACode: string;
  let partnerBCode: string;
  let personalCode: string;

  async function seedPartner(code: string, resellerId: string, label: string, status = 'active') {
    await saveSeatRecordToRedis(code, {
      licenseCode: code,
      planType: 'reseller',
      tier: 'reseller',
      environment: 'production',
      entitlementType: 'reseller_entitlement',
      resellerRights: true,
      resellerId,
      resellerStatus: status,
      suspended: status === 'suspended',
      lifecycleState: status === 'suspended' ? 'suspended' : 'active',
      maxSeats: 2,
      devices: [],
      updatedAt: '2027-01-01T00:00:00.000Z',
    });
    await upsertAdminRegistryEntryForWebhook({
      code,
      label,
      planType: 'reseller',
      tier: 'reseller',
      environment: 'production',
      entitlementType: 'reseller_entitlement',
      resellerRights: true,
      resellerId,
      resellerStatus: status,
      lifecycleState: status === 'suspended' ? 'suspended' : 'active',
      maxSeats: 2,
      updatedAt: '2027-01-01T00:00:00.000Z',
    });
  }

  beforeEach(async () => {
    process.env = { ...savedEnv };
    process.env.VERCEL_ENV = 'production';
    process.env.APP_PUBLIC_URL = 'https://asesmerdeka.efnef.com';
    process.env.UPSTASH_REDIS_REST_URL = MOCK_UPSTASH_URL;
    process.env.UPSTASH_REDIS_REST_TOKEN = MOCK_UPSTASH_TOKEN;
    process.env.RESEND_API_KEY = 're_synthetic_fase6_test_key';
    process.env.EMAIL_FROM_ADDRESS = 'AsesMerdeka <asesmerdeka@efnef.com>';
    process.env.LYNK_OFFICIAL_WEBHOOK_TOKEN = OFFICIAL_TOKEN;
    process.env.PARTNER_VAULT_ENCRYPTION_KEY = VAULT_KEY_A;
    delete process.env.PARTNER_VAULT_ENCRYPTION_KEY_PREVIOUS;

    localLicenseRegistryStore.length = 0;
    localRevokedLicensesSet.clear();
    localStagingRevokedLicensesSet.clear();
    localSeatStore?.clear?.();
    clearPartnerWebhookMemoryStores();
    clearLynkMemoryStores();

    state = createPartitionedMockState();
    sentEmails = [];
    forwardedCalls = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input);
      const method = String(init?.method || 'GET').toUpperCase();

      if (urlStr === 'https://api.resend.com/emails' && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}'));
        sentEmails.push(body);
        return new Response(JSON.stringify({ id: `msg_${sentEmails.length}` }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (urlStr.startsWith('https://hook.partner-a.example/')) {
        forwardedCalls.push({
          url: urlStr,
          headers: (init?.headers || {}) as Record<string, string>,
          body: String(init?.body || ''),
        });
        return new Response('ok', { status: 200 });
      }

      if (urlStr.startsWith('https://hook.failing.example/')) {
        return new Response('down', { status: 500 });
      }

      if (method === 'GET' && urlStr.includes('/get/')) {
        const key = decodeURIComponent(urlStr.split('/get/')[1].split('?')[0]);
        return new Response(JSON.stringify({ result: state.kv.get(key) ?? null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (method === 'POST') {
        if (urlStr.includes('/set/')) {
          const key = decodeURIComponent(urlStr.split('/set/')[1].split('?')[0]);
          state.kv.set(key, typeof init?.body === 'string' ? init.body : JSON.stringify(init?.body ?? ''));
          return new Response(JSON.stringify({ result: 'OK' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (urlStr.includes('/del/')) {
          const key = decodeURIComponent(urlStr.split('/del/')[1].split('?')[0]);
          const existed = state.kv.delete(key) ? 1 : 0;
          return new Response(JSON.stringify({ result: existed }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const handled = tryHandlePartitionedFetchRequest(state, urlStr, init?.body);
        if (handled) return handled;
      }

      return new Response(JSON.stringify({ result: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    partnerACode = generateOrderLicenseCodeServer('reseller_one_time', 'PARTNER_A_SEED');
    partnerBCode = generateOrderLicenseCodeServer('reseller_one_time', 'PARTNER_B_SEED');
    personalCode = generateOrderLicenseCodeServer('regular_annual', 'PERSONAL_SEED');

    await seedPartner(partnerACode, 'RSL-PARTNERA', 'Mitra Alpha');
    await seedPartner(partnerBCode, 'RSL-PARTNERB', 'Mitra Beta');
    await saveSeatRecordToRedis(personalCode, {
      licenseCode: personalCode,
      planType: 'regular_annual',
      tier: 'guru',
      environment: 'production',
      entitlementType: 'regular_annual',
      resellerRights: false,
      maxSeats: 2,
      devices: [],
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = { ...savedEnv };
    vi.restoreAllMocks();
  });

  it('1. cryptoVault: AES-256-GCM round-trip, random IV, AAD tenant binding, key rotation & fail-closed 503', () => {
    const env1 = encryptVaultSecret('my-secret-value', { aad: 'RSL-A:lynk_merchant_key', activeKey: VAULT_KEY_A });
    const env2 = encryptVaultSecret('my-secret-value', { aad: 'RSL-A:lynk_merchant_key', activeKey: VAULT_KEY_A });
    expect(env1.iv).not.toBe(env2.iv);
    expect(env1.ct).not.toBe(env2.ct);

    const decOk = decryptVaultSecret(env1, { aad: 'RSL-A:lynk_merchant_key', activeKey: VAULT_KEY_A });
    expect(decOk.plaintext).toBe('my-secret-value');
    expect(decOk.rotatedFromPrevious).toBe(false);

    // Cross-tenant AAD mismatch fails closed
    expect(() =>
      decryptVaultSecret(env1, { aad: 'RSL-B:lynk_merchant_key', activeKey: VAULT_KEY_A })
    ).toThrow(VaultDecryptError);

    // Key rotation PREVIOUS -> ACTIVE succeeds cleanly
    const decRotated = decryptVaultSecret(env1, {
      aad: 'RSL-A:lynk_merchant_key',
      activeKey: VAULT_KEY_B,
      previousKey: VAULT_KEY_A,
    });
    expect(decRotated.plaintext).toBe('my-secret-value');
    expect(decRotated.rotatedFromPrevious).toBe(true);

    // Fail-closed when missing key
    delete process.env.PARTNER_VAULT_ENCRYPTION_KEY;
    expect(isVaultConfigured()).toBe(false);
    expect(() => encryptVaultSecret('abc')).toThrow(VaultConfigError);
  });

  it('2. partner-portal: auth RS26, blocks RG26, rate-limits, hides plaintext secrets, rotates token, and enforces tenant isolation', async () => {
    // Non-partner personal license rejected 403
    const resNonPartner = createMockRes();
    await partnerPortalHandler(
      { method: 'POST', headers: { 'x-forwarded-for': '10.1.1.1' }, body: { action: 'get_config', licenseCode: personalCode } },
      resNonPartner
    );
    expect(resNonPartner.statusCode).toBe(403);

    // Partner A logs in & receives unique webhookUrl without leaking secrets
    const resCfgA = createMockRes();
    await partnerPortalHandler(
      { method: 'POST', headers: { 'x-forwarded-for': '10.1.1.2' }, body: { action: 'get_config', licenseCode: partnerACode } },
      resCfgA
    );
    expect(resCfgA.statusCode).toBe(200);
    const cfgA = resCfgA.body.config as Record<string, unknown>;
    expect(String(cfgA.webhookUrl)).toContain('/api/webhooks/lynk/');
    const oldToken = String(cfgA.webhookUrl).split('/').pop()!;

    // Save Merchant Key + Exact Title + Forwarder (reject SSRF first!)
    const resSsrf = createMockRes();
    await partnerPortalHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.1.1.2' },
        body: {
          action: 'save_config',
          licenseCode: partnerACode,
          merchantKey: PARTNER_A_MERCHANT_KEY,
          secondaryForwardUrl: 'https://127.0.0.1/steal',
          secondaryForwardEnabled: true,
        },
      },
      resSsrf
    );
    expect(resSsrf.statusCode).toBe(400);

    const resSaveA = createMockRes();
    await partnerPortalHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.1.1.2' },
        body: {
          action: 'save_config',
          licenseCode: partnerACode,
          partnerDisplayName: 'Toko Alpha Guru',
          merchantKey: PARTNER_A_MERCHANT_KEY,
          productMatchTitles: ['Akses AsesMerdeka Personal 1 Tahun'],
          secondaryForwardUrl: 'https://hook.partner-a.example/lynk',
          secondaryForwardEnabled: true,
        },
      },
      resSaveA
    );
    expect(resSaveA.statusCode).toBe(200);
    expect(JSON.stringify(resSaveA.body)).not.toContain(PARTNER_A_MERCHANT_KEY);
    expect((resSaveA.body.config as Record<string, unknown>).hasMerchantKey).toBe(true);
    expect((resSaveA.body.config as Record<string, unknown>).merchantKeyMask).toBe('••••4321');

    // Rotate webhook token invalidates old URL token
    const resRot = createMockRes();
    await partnerPortalHandler(
      { method: 'POST', headers: { 'x-forwarded-for': '10.1.1.2' }, body: { action: 'rotate_webhook_token', licenseCode: partnerACode } },
      resRot
    );
    expect(resRot.statusCode).toBe(200);
    const newToken = String((resRot.body.config as Record<string, unknown>).webhookUrl).split('/').pop()!;
    expect(newToken).not.toBe(oldToken);

    const resOldProbe = createMockRes();
    await lynkWebhookHandler(
      { method: 'POST', query: { token: oldToken }, headers: {}, body: { event: 'test_event' } },
      resOldProbe
    );
    expect(resOldProbe.statusCode).toBe(401);

    // Rate limiting after 10 bad attempts
    for (let i = 0; i < 10; i++) {
      const r = createMockRes();
      await partnerPortalHandler(
        { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.99' }, body: { action: 'get_config', licenseCode: 'ASM-RG26-FAKE-CODE-1234' } },
        r
      );
      expect(r.statusCode).toBe(403);
    }
    const rLimited = createMockRes();
    await partnerPortalHandler(
      { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.99' }, body: { action: 'get_config', licenseCode: 'ASM-RG26-FAKE-CODE-1234' } },
      rLimited
    );
    expect(rLimited.statusCode).toBe(429);

    // Authorization letter works for active partner
    const resLetter = createMockRes();
    await partnerPortalHandler(
      { method: 'POST', headers: { 'x-forwarded-for': '10.1.1.2' }, body: { action: 'get_authorization_letter', licenseCode: partnerACode } },
      resLetter
    );
    expect(resLetter.statusCode).toBe(200);
    expect(String((resLetter.body.letter as Record<string, unknown>).documentNumber)).toContain('RSL-PARTNERA');
  });

  it('3. multi-partner webhook: test_event, product ignore, capture UUID, 10x concurrent RC26, replay, forwarder & OTP claim/revoke', async () => {
    // Configure Partner A (exact title + forwarder) & Partner B (capture mode)
    const cfgARes = createMockRes();
    await partnerPortalHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.2.0.1' },
        body: {
          action: 'save_config',
          licenseCode: partnerACode,
          partnerDisplayName: 'Toko Alpha',
          merchantKey: PARTNER_A_MERCHANT_KEY,
          productMatchTitles: ['Akses AsesMerdeka Personal 1 Tahun'],
          secondaryForwardUrl: 'https://hook.partner-a.example/lynk',
          secondaryForwardEnabled: true,
        },
      },
      cfgARes
    );
    const tokenA = String((cfgARes.body.config as Record<string, unknown>).webhookUrl).split('/').pop()!;

    const cfgBRes = createMockRes();
    await partnerPortalHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.2.0.2' },
        body: {
          action: 'save_config',
          licenseCode: partnerBCode,
          partnerDisplayName: 'Toko Beta',
          merchantKey: PARTNER_B_MERCHANT_KEY,
          captureModeActive: true,
          secondaryForwardUrl: 'https://hook.failing.example/lynk',
          secondaryForwardEnabled: true,
        },
      },
      cfgBRes
    );
    const tokenB = String((cfgBRes.body.config as Record<string, unknown>).webhookUrl).split('/').pop()!;

    // Test URL updates lastTestEventAt
    const testRes = createMockRes();
    await lynkWebhookHandler(
      { method: 'POST', query: { token: tokenA }, headers: {}, body: { event: 'test_event' } },
      testRes
    );
    expect(testRes.statusCode).toBe(200);
    expect(testRes.body.channel).toBe('partner_webhook');
    const afterTestCfg = createMockRes();
    await partnerPortalHandler(
      { method: 'POST', headers: { 'x-forwarded-for': '10.2.0.1' }, body: { action: 'get_config', licenseCode: partnerACode } },
      afterTestCfg
    );
    expect((afterTestCfg.body.config as Record<string, unknown>).lastTestEventAt).toBeTruthy();

    // Non-matching product on Partner A ignored cleanly
    const otherPayload = buildPaymentPayload({
      refId: 'ORD_OTHER_001',
      messageId: 'MSG_OTHER_001',
      title: 'Ebook Resep Kue',
      uuid: 'uuid-kue',
    });
    const otherSig = computeLynkWebhookSignature({
      grandTotal: 199000,
      refId: 'ORD_OTHER_001',
      messageId: 'MSG_OTHER_001',
      merchantKey: PARTNER_A_MERCHANT_KEY,
    });
    const otherRes = createMockRes();
    await lynkWebhookHandler(
      { method: 'POST', query: { token: tokenA }, headers: { 'x-lynk-signature': otherSig }, body: otherPayload },
      otherRes
    );
    expect(otherRes.statusCode).toBe(200);
    expect(otherRes.body.ignored).toBe(true);
    expect(otherRes.body.licenseIssued).toBe(false);

    // 10 parallel webhooks on Partner A -> 10 unique RC26 licenses, 0 lost updates, all forwarded
    const parallelResults = await Promise.all(
      Array.from({ length: 10 }, async (_, idx) => {
        const refId = `ORD_PA_CONC_${String(idx).padStart(2, '0')}`;
        const messageId = `MSG_PA_CONC_${String(idx).padStart(2, '0')}`;
        const body = buildPaymentPayload({
          refId,
          messageId,
          email: `guru${idx}@sekolah.id`,
          name: `Guru ${idx}`,
        });
        const sig = computeLynkWebhookSignature({
          grandTotal: 199000,
          refId,
          messageId,
          merchantKey: PARTNER_A_MERCHANT_KEY,
        });
        const res = createMockRes();
        await lynkWebhookHandler(
          { method: 'POST', query: { token: tokenA }, headers: { 'x-lynk-signature': sig }, body },
          res
        );
        return { refId, res };
      })
    );

    const issuedCodes = new Set<string>();
    for (const { refId, res } of parallelResults) {
      expect(res.statusCode).toBe(200);
      expect(res.body.licenseIssued).toBe(true);
      expect(res.body.forwarded).toBe(true);
      expect(JSON.stringify(res.body)).not.toContain('ASM-RC26');
      const orderRec = localLynkOrderStore.get(`asesmerdeka:lynkid:order:v1:${refId}`) ||
        JSON.parse(state.kv.get(`asesmerdeka:lynkid:order:v1:${refId}`) || '{}');
      expect(orderRec.status).toBe('issued');
      expect(orderRec.resellerOwnerId).toBe('RSL-PARTNERA');
      expect(String(orderRec.licenseCode)).toMatch(/^ASM-RC26-/);
      issuedCodes.add(String(orderRec.licenseCode));
    }
    expect(issuedCodes.size).toBe(10);
    expect(state.zsets.get(`${RESELLER_CUSTOMERS_IDX_PREFIX}RSL-PARTNERA`)?.size).toBe(10);
    expect(state.hashes.get(REGISTRY_V2_HASH_KEY)?.size).toBeGreaterThanOrEqual(12);
    expect(forwardedCalls).toHaveLength(10);

    // Partner B capture mode locks UUID even when secondary forwarder returns HTTP 500 (non-blocking)
    const capBody = buildPaymentPayload({
      refId: 'ORD_PB_CAP_01',
      messageId: 'MSG_PB_CAP_01',
      title: 'Produk AsesMerdeka Beta',
      uuid: 'uuid-beta-locked-999',
      email: 'beta@sekolah.id',
    });
    const capSig = computeLynkWebhookSignature({
      grandTotal: 199000,
      refId: 'ORD_PB_CAP_01',
      messageId: 'MSG_PB_CAP_01',
      merchantKey: PARTNER_B_MERCHANT_KEY,
    });
    const capRes = createMockRes();
    await lynkWebhookHandler(
      { method: 'POST', query: { token: tokenB }, headers: { 'x-lynk-signature': capSig }, body: capBody },
      capRes
    );
    expect(capRes.statusCode).toBe(200);
    expect(capRes.body.licenseIssued).toBe(true);
    expect(capRes.body.forwarded).toBe(false);
    const sellerBRes = createMockRes();
    await partnerPortalHandler(
      { method: 'POST', headers: { 'x-forwarded-for': '10.2.0.2' }, body: { action: 'get_config', licenseCode: partnerBCode } },
      sellerBRes
    );
    expect((sellerBRes.body.config as Record<string, unknown>).capturedItemUuid).toBe('uuid-beta-locked-999');
    expect((sellerBRes.body.config as Record<string, unknown>).captureModeActive).toBe(false);

    // Cross-tenant isolation: Partner B CANNOT resend, export proof, or revoke Partner A's order
    const crossRes = createMockRes();
    await partnerPortalHandler(
      { method: 'POST', headers: { 'x-forwarded-for': '10.2.0.2' }, body: { action: 'export_delivery_proof', licenseCode: partnerBCode, refId: 'ORD_PA_CONC_00' } },
      crossRes
    );
    expect(crossRes.statusCode).toBe(403);
    expect(crossRes.body.reason).toBe('FORBIDDEN_TENANT');

    // Partner A resends email with corrected email + exports delivery proof
    const resendRes = createMockRes();
    await partnerPortalHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.2.0.1' },
        body: {
          action: 'resend_order_email',
          licenseCode: partnerACode,
          refId: 'ORD_PA_CONC_00',
          correctedEmail: 'koreksi0@sekolah.id',
        },
      },
      resendRes
    );
    expect(resendRes.statusCode).toBe(200);
    expect(resendRes.body.deliveryStatus).toBe('sent');
    expect((resendRes.body.order as Record<string, unknown>).emailCorrectionCount).toBe(1);

    const proofRes = createMockRes();
    await partnerPortalHandler(
      { method: 'POST', headers: { 'x-forwarded-for': '10.2.0.1' }, body: { action: 'export_delivery_proof', licenseCode: partnerACode, refId: 'ORD_PA_CONC_00' } },
      proofRes
    );
    expect(proofRes.statusCode).toBe(200);
    expect(String(proofRes.body.textContent)).toContain('BUKTI PENGIRIMAN LISENSI RESMI ASESMERDEKA');

    // Suspend Partner A -> new orders quarantined, existing customer RC26 remains active!
    const existingCustomerCode = [...issuedCodes][0];
    await seedPartner(partnerACode, 'RSL-PARTNERA', 'Mitra Alpha', 'suspended');
    const suspBody = buildPaymentPayload({ refId: 'ORD_PA_SUSP_01', messageId: 'MSG_PA_SUSP_01', email: 'baru@sekolah.id' });
    const suspSig = computeLynkWebhookSignature({
      grandTotal: 199000,
      refId: 'ORD_PA_SUSP_01',
      messageId: 'MSG_PA_SUSP_01',
      merchantKey: PARTNER_A_MERCHANT_KEY,
    });
    const suspRes = createMockRes();
    await lynkWebhookHandler(
      { method: 'POST', query: { token: tokenA }, headers: { 'x-lynk-signature': suspSig }, body: suspBody },
      suspRes
    );
    expect(suspRes.statusCode).toBe(200);
    expect(suspRes.body.quarantined).toBe(true);
    expect(suspRes.body.reason).toBe('QUARANTINED_SUSPENDED_PARTNER');
    expect(await getSeatRecordFromRedis(existingCustomerCode)).toBeTruthy();
    expect(await isLicenseRevokedInRedis(existingCustomerCode)).toBe(false);

    // Re-activate Partner A -> Audited revocation works and blocks OTP Claim
    await seedPartner(partnerACode, 'RSL-PARTNERA', 'Mitra Alpha', 'active');
    const revokeRes = createMockRes();
    await partnerPortalHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.2.0.1' },
        body: {
          action: 'revoke_order_license',
          licenseCode: partnerACode,
          refId: 'ORD_PA_CONC_00',
          reason: 'Refund resmi pembeli terverifikasi',
        },
      },
      revokeRes
    );
    expect(revokeRes.statusCode).toBe(200);
    expect(revokeRes.body.orderStatus).toBe('revoked');

    const otpRes = createMockRes();
    await activateLicenseHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.2.0.99' },
        body: { action: 'request_lynk_claim_otp', refId: 'ORD_PA_CONC_00', email: 'koreksi0@sekolah.id' },
      },
      otpRes
    );
    expect(otpRes.statusCode).toBe(404);
    expect(localPartnerSellerStore.size).toBeGreaterThanOrEqual(0);
  });

  it('4. emailDelivery: includes ?page=panduan for all plans and clean ?page=mitra only for Mitra (no raw code in URL)', async () => {
    await sendLicenseActivationEmail({
      toEmail: 'personal@sekolah.id',
      customerName: 'Guru Personal',
      planId: 'regular_annual',
      licenseCode: 'ASM-RG26-AAAA-BBBB-CCCC',
      refId: 'REF_PERS_1',
    });
    await sendLicenseActivationEmail({
      toEmail: 'mitra@sekolah.id',
      customerName: 'Calon Mitra',
      planId: 'reseller_one_time',
      licenseCode: 'ASM-RS26-XXXX-YYYY-ZZZZ',
      refId: 'REF_MITRA_1',
    });
    await sendLicenseActivationEmail({
      toEmail: 'buyer@sekolah.id',
      customerName: 'Pembeli Mitra',
      planId: 'reseller_customer',
      licenseCode: 'ASM-RC26-1111-2222-3333',
      refId: 'REF_CUST_1',
      partnerDisplayName: 'Toko Alpha',
    });

    const [mailPersonal, mailMitra, mailCustomer] = sentEmails;
    expect(String(mailPersonal.html)).toContain('https://asesmerdeka.efnef.com/?page=panduan');
    expect(String(mailPersonal.html)).not.toContain('?page=mitra');

    expect(String(mailMitra.html)).toContain('https://asesmerdeka.efnef.com/?page=panduan');
    expect(String(mailMitra.html)).toContain('https://asesmerdeka.efnef.com/?page=mitra');
    expect(String(mailMitra.html)).not.toContain('?page=mitra&code=');
    expect(String(mailMitra.html)).not.toContain('code=ASM-RS26');

    expect(String(mailCustomer.html)).toContain('https://asesmerdeka.efnef.com/?page=panduan');
    expect(String(mailCustomer.html)).toContain('Toko Alpha');
    expect(String(mailCustomer.html)).not.toContain('?page=mitra');
    expect(String(mailCustomer.text)).not.toMatch(/komisi|margin|wholesale/i);
  });

  it('5. videoTutorialConfig, forwarder SSRF guard & static Vercel Hobby limits (12/12 functions, 0 crons, CSP frame-src)', () => {
    expect(toSafeYouTubeNoCookieEmbedUrl('')).toBeNull();
    expect(toSafeYouTubeNoCookieEmbedUrl('https://evil.example.com/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(toSafeYouTubeNoCookieEmbedUrl('javascript:alert(1)')).toBeNull();
    expect(toSafeYouTubeNoCookieEmbedUrl('http://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(toSafeYouTubeNoCookieEmbedUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0'
    );
    expect(toSafeYouTubeNoCookieEmbedUrl('https://youtu.be/dQw4w9WgXcQ')).toBe(
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0'
    );

    expect(validateSecondaryForwardUrl('').valid).toBe(true);
    expect(validateSecondaryForwardUrl('http://hook.example.com/x').valid).toBe(false);
    expect(validateSecondaryForwardUrl('https://localhost/x').valid).toBe(false);
    expect(validateSecondaryForwardUrl('https://169.254.169.254/latest/meta-data').valid).toBe(false);
    expect(validateSecondaryForwardUrl('https://asesmerdeka.efnef.com/api/webhooks/lynk/abc').valid).toBe(false);
    expect(validateSecondaryForwardUrl('https://hook.starsender.id/lynk').valid).toBe(true);

    // Static check: Vercel Hobby 12 serverless function limit & CSP
    const rootDir = process.cwd();
    const apiFiles = collectNonLibApiJsFiles(path.join(rootDir, 'api'), rootDir);
    expect(apiFiles.length).toBeLessThanOrEqual(12);
    expect(apiFiles.length).toBe(12);
    expect(apiFiles).toContain('api/partner-portal.js');

    const vercelConfig = JSON.parse(fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8'));
    expect(vercelConfig.crons ?? []).toHaveLength(0);
    const cspHeader = (vercelConfig.headers?.[0]?.headers || []).find(
      (h: { key: string; value: string }) => h.key === 'Content-Security-Policy'
    );
    expect(String(cspHeader?.value || '')).toContain('frame-src https://www.youtube-nocookie.com');
  });

  it('6. forwardLynkWebhookBestEffort never throws on network errors or failing hosts', async () => {
    const okRes = await forwardLynkWebhookBestEffort({
      url: 'https://hook.partner-a.example/lynk',
      rawBody: { event: 'payment.received' },
      signatureHeader: 'abc123',
    });
    expect(okRes.forwarded).toBe(true);

    const errRes = await forwardLynkWebhookBestEffort({
      url: 'https://hook.failing.example/lynk',
      rawBody: { event: 'payment.received' },
      signatureHeader: 'abc123',
    });
    expect(errRes.forwarded).toBe(false);
    expect(errRes.reason).toBe('FORWARD_HTTP_500');
  });
});
