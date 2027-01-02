import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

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

if (typeof globalThis.localStorage === 'undefined') {
  (globalThis as unknown as { localStorage: LocalStorageMock }).localStorage = new LocalStorageMock();
}
if (typeof (globalThis as unknown as { window?: unknown }).window === 'undefined') {
  (globalThis as unknown as { window: unknown }).window = globalThis;
}
if (typeof (globalThis as unknown as { addEventListener?: unknown }).addEventListener !== 'function') {
  (globalThis as unknown as { addEventListener: () => void }).addEventListener = () => {};
}
if (typeof (globalThis as unknown as { removeEventListener?: unknown }).removeEventListener !== 'function') {
  (globalThis as unknown as { removeEventListener: () => void }).removeEventListener = () => {};
}
if (typeof (globalThis as unknown as { dispatchEvent?: unknown }).dispatchEvent !== 'function') {
  (globalThis as unknown as { dispatchEvent: () => boolean }).dispatchEvent = () => true;
}

import { LicenseModal } from '../../components/LicenseModal';
import { ADMIN_ACTIVE_PLANS, ADMIN_PLANS } from '../../types/admin';
import type { UserQuota } from '../../types/assessment';
import {
  HIDDEN_AI_PRO_PLAN_IDS,
  ONE_TIME_PLANS,
  PUBLIC_VISIBLE_PLAN_IDS,
  RETIRED_LEGACY_PLAN_IDS,
  buildAdminWhatsAppPurchaseUrl,
  buildWhatsAppPurchaseMessage,
  createPaymentInvoiceSession,
  getAdminWhatsAppNumber,
} from '../paymentGateway';
import {
  activateLicense,
  computeSerialLicenseCode,
  getOrCreateDeviceId,
  getTierDisplayName,
  getUserQuota,
  isLicensed,
  isValidLicenseCode,
  verifyLicenseOnline,
} from '../licenseManager';
// @ts-expect-error serverless JS module tested directly
import { OFFICIAL_SEEDED_LICENSES } from '../../../api/officialSeeds.js';

// @ts-expect-error serverless JS tested directly
import activateLicenseHandler, {
  LEGACY_SERVER_PLAN_CATALOG,
  SERVER_PLAN_CATALOG,
  generateOrderLicenseCodeServer,
  localLicenseRegistryStore,
  localPaymentOrderStore,
  localResellerPaymentRefStore,
  localRevokedLicensesSet,
  localSeatMemoryStore,
  localStagingRevokedLicensesSet,
  localWebhookTransactionStore,
  saveSeatRecordToRedis,
} from '../../../api/activate-license.js';
// @ts-expect-error serverless JS tested directly
import adminPortalHandler, { clearAdminPortalRateLimitStore } from '../../../api/admin-portal.js';
// @ts-expect-error serverless JS tested directly
import geminiHandler from '../../../api/gemini.js';
// @ts-expect-error serverless JS tested directly
import mayarWebhookHandler from '../../../api/mayar-webhook.js';
// @ts-expect-error serverless JS tested directly
import cloudSyncHandler, {
  clearCloudSyncRateLimitStore,
  clearLocalDevCloudSyncStore,
} from '../../../api/cloud-sync.js';
// @ts-expect-error serverless JS tested directly
import sharedCurriculumHandler, {
  localSharedCurriculumStore,
} from '../../../api/shared-curriculum.js';

interface MockResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: any;
  setHeader: (name: string, val: string) => void;
  status: (code: number) => MockResponse;
  json: (data: any) => MockResponse;
  end: () => MockResponse;
}

function createMockRes(): MockResponse {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(name: string, val: string) {
      this.headers[name.toLowerCase()] = val;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(data: any) {
      this.body = data;
      return this;
    },
    end() {
      return this;
    },
  };
}

async function invokeHandler(
  handler: (req: any, res: any) => Promise<any>,
  options: {
    method?: string;
    url?: string;
    body?: any;
    headers?: Record<string, string>;
    query?: Record<string, string>;
    remoteAddress?: string;
  } = {}
): Promise<MockResponse> {
  const req = {
    method: options.method || 'POST',
    url: options.url || '/',
    body: options.body ?? {},
    headers: options.headers || {},
    query: options.query || {},
    socket: { remoteAddress: options.remoteAddress || '127.0.0.145' },
  };
  const res = createMockRes();
  await handler(req, res);
  return res;
}

function makeQuota(overrides: Partial<UserQuota> = {}): UserQuota {
  return {
    tier: 'free',
    remainingCredits: 0,
    maxCredits: 0,
    deviceId: 'DEV-TASK145-TEST',
    ...overrides,
  };
}

const TEST_ADMIN_PIN = 'ADM_145_TEST_2026!';

describe('Task 14.5 — Two-Package Reset & One-Time Unlimited Reseller Entitlement', () => {
  const savedEnv = { ...process.env };
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    localStorage.clear();
    localSeatMemoryStore.clear();
    localLicenseRegistryStore.length = 0;
    localRevokedLicensesSet.clear();
    localStagingRevokedLicensesSet.clear();
    localPaymentOrderStore.clear();
    localWebhookTransactionStore.clear();
    localResellerPaymentRefStore.clear();
    localSharedCurriculumStore.clear();
    clearLocalDevCloudSyncStore();
    clearCloudSyncRateLimitStore();
    clearAdminPortalRateLimitStore();

    process.env = { ...savedEnv };
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    delete process.env.GEMINI_API_KEY;
    delete process.env.VERCEL_ENV;
    process.env.ADMIN_PIN = TEST_ADMIN_PIN;
    process.env.CLOUD_SYNC_PIN_PEPPER = 'Task145CloudSyncPepper_UltraSecure_2026!';

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input);
      if (urlStr.endsWith('/api/activate-license')) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        const mock = await invokeHandler(activateLicenseHandler, { body });
        return {
          ok: mock.statusCode >= 200 && mock.statusCode < 300,
          status: mock.statusCode,
          json: async () => mock.body,
        } as Response;
      }
      throw new Error(`Unexpected network fetch in Task 14.5 offline test: ${urlStr}`);
    }) as typeof fetch;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    process.env = { ...savedEnv };
  });

  // =========================================================================
  // 1. REGULAR PACKAGE (AsesMerdeka Biasa — regular_annual)
  // =========================================================================
  it('1. Regular package: SKU regular_annual, Rp149.000, masa aktif 365 hari, tanpa reseller entitlement, & expiry non-destruktif', async () => {
    expect(ONE_TIME_PLANS.regular_annual.sku).toBe('regular_annual');
    expect(ONE_TIME_PLANS.regular_annual.price).toBe(149000);
    expect(ONE_TIME_PLANS.regular_annual.validityDays).toBe(365);
    expect(ONE_TIME_PLANS.regular_annual.renewalRequired).toBe(true);
    expect(ONE_TIME_PLANS.regular_annual.resellerRights).toBe(false);

    expect(SERVER_PLAN_CATALOG.regular_annual.price).toBe(149000);
    expect(SERVER_PLAN_CATALOG.regular_annual.validityDays).toBe(365);
    expect(SERVER_PLAN_CATALOG.regular_annual.resellerRights).toBe(false);

    // Admin menerbitkan lisensi AsesMerdeka Biasa (RG26)
    const createReg = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'create_license',
        planType: 'regular_annual',
        label: 'Ibu Ratna Reguler',
        count: 1,
      },
    });
    expect(createReg.statusCode).toBe(200);
    expect(createReg.body.ok).toBe(true);
    const createdItem = createReg.body.created[0];
    expect(createdItem.code).toMatch(/^ASM-RG26-/);
    expect(createdItem.entitlementType).toBe('regular_annual');
    expect(createdItem.resellerRights).toBe(false);
    expect(createdItem.renewalRequired).toBe(true);
    // Kebijakan 365 hari: masa aktif belum dimulai saat kode dicetak (baru dimulai saat aktivasi pertama)
    expect(createdItem.expiresAt).toBeNull();

    // Simpan data akademik lokal sebelum aktivasi
    const academicKelas = JSON.stringify([{ id: 'KLS-REG', nama: 'Kelas 7A' }]);
    const academicNilai = JSON.stringify([{ siswa: 'Budi', nilai: 89 }]);
    localStorage.setItem('asesmerdeka_kelas_data_v1', academicKelas);
    localStorage.setItem('asesmerdeka_nilai_v1', academicNilai);

    // Aktivasi online & client untuk paket Regular
    const verifyOnline = await verifyLicenseOnline(createdItem.code, 'DEV-REG-145');
    expect(verifyOnline.valid).toBe(true);
    expect(verifyOnline.planType).toBe('regular_annual');
    expect(verifyOnline.entitlementType).toBe('regular_annual');
    expect(verifyOnline.resellerRights).toBe(false);
    expect(verifyOnline.renewalRequired).toBe(true);
    expect(typeof verifyOnline.expiresAt).toBe('string');
    const expiresMs = Date.parse(verifyOnline.expiresAt as string);
    const diffDays = (expiresMs - Date.now()) / (24 * 60 * 60 * 1000);
    expect(diffDays).toBeGreaterThan(364);
    expect(diffDays).toBeLessThan(366);

    const actClient = activateLicense(createdItem.code, {
      tier: verifyOnline.tier,
      entitlementType: verifyOnline.entitlementType,
      resellerRights: verifyOnline.resellerRights,
      expiresAt: verifyOnline.expiresAt,
    });
    expect(actClient.success).toBe(true);
    expect(actClient.quota.tier).toBe('guru');
    expect(actClient.quota.entitlementType).toBe('regular_annual');
    expect(actClient.quota.resellerRights).toBe(false);
    expect(getTierDisplayName(actClient.quota.tier)).toBe('AsesMerdeka Personal');

    // Simulasi manipulasi localStorage untuk mengangkat akun Biasa -> Reseller ditolak signature check
    const rawQuota = JSON.parse(localStorage.getItem('asesmerdeka_user_quota') || '{}');
    rawQuota.tier = 'reseller';
    rawQuota.resellerRights = true;
    rawQuota.entitlementType = 'reseller_entitlement';
    localStorage.setItem('asesmerdeka_user_quota', JSON.stringify(rawQuota));
    const afterTamper = getUserQuota();
    expect(afterTamper.tier).toBe('free');
    expect(afterTamper.resellerRights).not.toBe(true);

    // Akun reguler DILARANG menerbitkan akses pelanggan reseller
    const regularProvisionAttempt = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'provision_reseller_customer',
        resellerCode: createdItem.code,
        label: 'Pelanggan Ilegal Dari Biasa',
        count: 1,
      },
    });
    expect(regularProvisionAttempt.statusCode).toBe(403);
    expect(regularProvisionAttempt.body.reason).toBe('INVALID_RESELLER_ACCOUNT');

    // Simulasi masa berlaku 365 hari habis -> server & AI menolak (403) tanpa menghapus data akademik
    const existingSeat = localSeatMemoryStore.get(`asesmerdeka:seats:v1:${createdItem.code}`);
    await saveSeatRecordToRedis(createdItem.code, {
      ...existingSeat,
      expiresAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
    });

    const expiredVerify = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: createdItem.code, deviceId: 'DEV-REG-145' },
    });
    expect(expiredVerify.statusCode).toBe(403);
    expect(expiredVerify.body.expired).toBe(true);

    const expiredStatus = await invokeHandler(activateLicenseHandler, {
      body: { action: 'check_status', licenseCode: createdItem.code, deviceId: 'DEV-REG-145' },
    });
    expect(expiredStatus.statusCode).toBe(403);
    expect(expiredStatus.body.expired).toBe(true);

    const expiredGemini = await invokeHandler(geminiHandler, {
      body: { licenseCode: createdItem.code, deviceId: 'DEV-REG-145', prompt: 'Buat 1 soal' },
    });
    expect(expiredGemini.statusCode).toBe(403);
    expect(expiredGemini.body.expired).toBe(true);

    expect(localStorage.getItem('asesmerdeka_kelas_data_v1')).toBe(academicKelas);
    expect(localStorage.getItem('asesmerdeka_nilai_v1')).toBe(academicNilai);
  });

  // =========================================================================
  // 2. RESELLER PACKAGE (AsesMerdeka Reseller — reseller_one_time)
  // =========================================================================
  it('2. Reseller package: SKU reseller_one_time, Rp999.000, bayar sekali idempoten, tanpa renewal/biaya bulanan/komisi, akses pribadi gratis, & anti-forgery', async () => {
    const plan = ONE_TIME_PLANS.reseller_one_time;
    expect(plan.sku).toBe('reseller_one_time');
    expect(plan.price).toBe(999000);
    expect(plan.validityDays).toBeNull();
    expect(plan.renewalRequired).toBe(false);
    expect(plan.resellerRights).toBe(true);
    expect(plan.monthlyFee).toBe(0);
    expect(plan.perCustomerFee).toBe(0);
    expect('wholesalePrice' in plan).toBe(false);
    expect('platformCommissionRate' in plan).toBe(false);
    expect('revenueDeductionRate' in plan).toBe(false);
    expect(plan.customerLimit).toBeNull();
    expect(plan.pricingAuthority).toBe('RESELLER');

    // Nominal kurang dari Rp999.000 ditolak
    const underpaidRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'activate_reseller',
        label: 'Reseller Kurang Bayar',
        paymentRef: 'PAY-RSL-UNDER',
        verifiedAmount: 500000,
      },
    });
    expect(underpaidRes.statusCode).toBe(400);
    expect(underpaidRes.body.reason).toBe('AMOUNT_MISMATCH');

    // Aktivasi sah dengan 1x pembayaran Rp999.000
    const act1 = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'activate_reseller',
        label: 'Ibu Dewi Reseller',
        paymentRef: 'PAY-RSL-145',
        verifiedAmount: 999000,
        verificationNote: 'Transfer BCA Rp999.000 terverifikasi',
      },
    });
    expect(act1.statusCode).toBe(200);
    expect(act1.body.ok).toBe(true);
    expect(act1.body.idempotentReplay).toBe(false);

    const reseller = act1.body.reseller;
    expect(reseller.code).toMatch(/^ASM-RS26-/);
    expect(reseller.resellerId).toMatch(/^RSL-/);
    expect(reseller.resellerStatus).toBe('active');
    expect(reseller.expiresAt).toBeNull();
    expect(reseller.renewalRequired).toBe(false);
    expect(reseller.monthlyFee).toBe(0);
    expect(reseller.perCustomerFee).toBe(0);
    expect(reseller.wholesalePrice).toBe(0);
    expect(reseller.platformCommissionRate).toBe(0);
    expect(reseller.revenueDeductionRate).toBe(0);
    expect(reseller.customerLimit).toBeNull();
    expect(reseller.pricingAuthority).toBe('RESELLER');
    expect(Array.isArray(reseller.statusAuditLog)).toBe(true);
    expect(reseller.statusAuditLog[0].action).toBe('reseller_activated');

    // Duplicate activation dengan paymentRef yang sama wajib idempoten (tidak membuat akun ganda)
    const act2 = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'activate_reseller',
        label: 'Ibu Dewi Reseller',
        paymentRef: 'PAY-RSL-145',
        verifiedAmount: 999000,
      },
    });
    expect(act2.statusCode).toBe(200);
    expect(act2.body.idempotentReplay).toBe(true);
    expect(act2.body.reseller.code).toBe(reseller.code);
    expect(act2.body.reseller.resellerId).toBe(reseller.resellerId);
    expect(localLicenseRegistryStore.filter((item: any) => item.paymentRef === 'PAY-RSL-145')).toHaveLength(1);

    // Renewal pada akun reseller ditolak eksplisit karena reseller bayar sekali tanpa renewal
    const renewReject = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_license',
        licenseCode: reseller.code,
      },
    });
    expect(renewReject.statusCode).toBe(400);
    expect(renewReject.body.reason).toBe('RESELLER_NO_RENEWAL_REQUIRED');

    // Akses aplikasi pribadi termasuk di paket reseller tanpa biaya tambahan
    const resellerOwnDeviceId = getOrCreateDeviceId();
    const verifyResellerOnline = await verifyLicenseOnline(reseller.code, resellerOwnDeviceId);
    expect(verifyResellerOnline.valid).toBe(true);
    expect(verifyResellerOnline.tier).toBe('reseller');
    expect(verifyResellerOnline.entitlementType).toBe('reseller_entitlement');
    expect(verifyResellerOnline.resellerRights).toBe(true);
    expect(verifyResellerOnline.renewalRequired).toBe(false);

    const activateOwnClient = activateLicense(reseller.code, {
      tier: verifyResellerOnline.tier,
      entitlementType: verifyResellerOnline.entitlementType,
      resellerRights: verifyResellerOnline.resellerRights,
      resellerId: verifyResellerOnline.resellerId,
      resellerStatus: verifyResellerOnline.resellerStatus,
    });
    expect(activateOwnClient.success).toBe(true);
    expect(activateOwnClient.quota.tier).toBe('reseller');
    expect(isLicensed(activateOwnClient.quota.tier)).toBe(true);

    const resellerGemini = await invokeHandler(geminiHandler, {
      body: { licenseCode: reseller.code, deviceId: resellerOwnDeviceId, prompt: 'Buat ringkasan IPS' },
    });
    expect(resellerGemini.statusCode).not.toBe(403);
    expect(resellerGemini.body?.code).not.toBe('LICENSE_INVALID');
    expect(resellerGemini.body?.code).not.toBe('LICENSE_REQUIRED');

    // Anti-forgery: kode RS26 palsu yang belum diotorisasi server ditolak di offline client, /api/activate-license, & /api/gemini
    const forgedResellerCode = generateOrderLicenseCodeServer('reseller_one_time', 'FORGED99');
    expect(forgedResellerCode).toMatch(/^ASM-RS26-/);
    expect(isValidLicenseCode(forgedResellerCode, 'DEV-ATTACK-RS')).toBe(false);

    const directForgedAttempt = activateLicense(forgedResellerCode);
    expect(directForgedAttempt.success).toBe(false);

    const serverForgedVerify = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: forgedResellerCode, deviceId: 'DEV-ATTACK-RS' },
    });
    expect(serverForgedVerify.statusCode).toBe(403);
    expect(serverForgedVerify.body.reason).toBe('RESELLER_ENTITLEMENT_NOT_AUTHORIZED');

    const serverForgedStatus = await invokeHandler(activateLicenseHandler, {
      body: { action: 'check_status', licenseCode: forgedResellerCode, deviceId: 'DEV-ATTACK-RS' },
    });
    expect(serverForgedStatus.statusCode).toBe(403);
    expect(serverForgedStatus.body.reason).toBe('RESELLER_ENTITLEMENT_NOT_AUTHORIZED');

    const serverForgedGemini = await invokeHandler(geminiHandler, {
      body: { licenseCode: forgedResellerCode, deviceId: 'DEV-ATTACK-RS', prompt: 'Bypass test' },
    });
    expect(serverForgedGemini.statusCode).toBe(403);
  });

  // =========================================================================
  // 3. UNLIMITED CUSTOMER PROVISIONING & SUSPENSION LIFECYCLE
  // =========================================================================
  it('3. Customer provisioning: tanpa batas kuota (>120 pelanggan), Rp0 biaya per pelanggan, anti-forgery/ID-swap, & suspension mempertahankan pelanggan existing', async () => {
    const resAct = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'activate_reseller',
        label: 'Pak Hendra Reseller',
        paymentRef: 'PAY-HENDRA-145',
        verifiedAmount: 999000,
      },
    });
    const resellerCode = resAct.body.reseller.code as string;
    const resellerId = resAct.body.reseller.resellerId as string;

    // Terbitkan pelanggan ke-1, batch 10 pelanggan, dan >120 pelanggan (total 131) -> semua Rp0 & bebas kuota berbayar
    const p1 = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'provision_reseller_customer',
        resellerId,
        label: 'Pelanggan Pertama',
        count: 1,
      },
    });
    expect(p1.statusCode).toBe(200);
    expect(p1.body.perCustomerFee).toBe(0);
    expect(p1.body.wholesalePrice).toBe(0);
    expect(p1.body.creditDeducted).toBe(0);
    expect(p1.body.billedToReseller).toBe(false);
    const firstCustomerCode = p1.body.created[0].code as string;
    expect(firstCustomerCode).toMatch(/^ASM-RC26-/);

    const p10 = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'provision_reseller_customer',
        resellerId,
        label: 'Batch Sekolah Binaan',
        count: 10,
      },
    });
    expect(p10.statusCode).toBe(200);
    expect(p10.body.created).toHaveLength(10);

    const p60a = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'provision_reseller_customer',
        resellerId,
        label: 'Batch Gelombang A',
        count: 60,
      },
    });
    const p60b = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'provision_reseller_customer',
        resellerId,
        label: 'Batch Gelombang B',
        count: 60,
      },
    });
    expect(p60a.statusCode).toBe(200);
    expect(p60b.statusCode).toBe(200);
    expect(1 + p10.body.created.length + p60a.body.created.length + p60b.body.created.length).toBe(131);

    // Offline bypass sebelum verifikasi server ditolak
    expect(isValidLicenseCode(firstCustomerCode, 'DEV-CUST-1')).toBe(false);

    // Pelanggan sah memverifikasi & mengaktifkan lisensi melalui server -> mendapat akses reguler tanpa hak reseller
    const custDeviceId = getOrCreateDeviceId();
    const verifyCust = await verifyLicenseOnline(firstCustomerCode, custDeviceId);
    expect(verifyCust.valid).toBe(true);
    expect(verifyCust.entitlementType).toBe('reseller_customer');
    expect(verifyCust.resellerRights).toBe(false);
    expect(verifyCust.resellerOwnerId).toBe(resellerId);

    const actCust = activateLicense(firstCustomerCode, {
      tier: verifyCust.tier,
      entitlementType: verifyCust.entitlementType,
      resellerRights: verifyCust.resellerRights,
      resellerOwnerId: verifyCust.resellerOwnerId,
      expiresAt: verifyCust.expiresAt,
    });
    expect(actCust.success).toBe(true);
    expect(actCust.quota.resellerRights).toBe(false);
    expect(actCust.quota.resellerOwnerId).toBe(resellerId);

    // Forgery & Reseller ID Mismatch ditolak
    const forgedCustomer = generateOrderLicenseCodeServer('reseller_customer', 'FORGECUST99');
    expect(isValidLicenseCode(forgedCustomer, 'DEV-FORGE-C')).toBe(false);
    const verifyForgedCust = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: forgedCustomer, deviceId: 'DEV-FORGE-C' },
    });
    expect(verifyForgedCust.statusCode).toBe(403);
    expect(verifyForgedCust.body.reason).toBe('CUSTOMER_LICENSE_NOT_PROVISIONED');

    const geminiForgedCust = await invokeHandler(geminiHandler, {
      body: { licenseCode: forgedCustomer, deviceId: 'DEV-FORGE-C', prompt: 'Test bypass' },
    });
    expect(geminiForgedCust.statusCode).toBe(403);

    const swappedIdVerify = await invokeHandler(activateLicenseHandler, {
      body: {
        action: 'verify',
        licenseCode: firstCustomerCode,
        deviceId: 'DEV-CUST-2',
        resellerId: 'RSL-FAKEOTHER',
      },
    });
    expect(swappedIdVerify.statusCode).toBe(403);
    expect(swappedIdVerify.body.reason).toBe('RESELLER_ID_MISMATCH');

    // Penangguhan tanpa alasan ditolak
    const noReasonSuspend = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'suspend_reseller',
        licenseCode: resellerCode,
        reason: 'no',
      },
    });
    expect(noReasonSuspend.statusCode).toBe(400);
    expect(noReasonSuspend.body.reason).toBe('SUSPENSION_REASON_REQUIRED');

    // Penangguhan dengan alasan sah mencatat audit log, memblokir provisioning baru & akses reseller, TAPI mempertahankan pelanggan existing
    const validSuspend = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'suspend_reseller',
        licenseCode: resellerCode,
        reason: 'Pelanggaran ketentuan merek dagang sesuai audit Admin #007',
      },
    });
    expect(validSuspend.statusCode).toBe(200);
    expect(validSuspend.body.resellerStatus).toBe('suspended');
    expect(validSuspend.body.statusAuditLog).toHaveLength(2);
    expect(validSuspend.body.statusAuditLog[1].action).toBe('reseller_suspended');

    const newProvisionWhileSuspended = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'provision_reseller_customer',
        resellerId,
        label: 'Pelanggan Saat Ditangguhkan',
        count: 1,
      },
    });
    expect(newProvisionWhileSuspended.statusCode).toBe(403);
    expect(newProvisionWhileSuspended.body.reason).toBe('RESELLER_SUSPENDED');

    const suspendedResellerGemini = await invokeHandler(geminiHandler, {
      body: { licenseCode: resellerCode, deviceId: 'DEV-RESELLER-OWN', prompt: 'Blocked test' },
    });
    expect(suspendedResellerGemini.statusCode).toBe(403);
    expect(suspendedResellerGemini.body.suspended).toBe(true);

    // Pelanggan existing tetap AKTIF dan tidak dihapus saat reseller suspended
    const existingCustStatus = await invokeHandler(activateLicenseHandler, {
      body: { action: 'check_status', licenseCode: firstCustomerCode, deviceId: custDeviceId },
    });
    expect(existingCustStatus.statusCode).toBe(200);
    expect(existingCustStatus.body.valid).toBe(true);

    const existingCustVerify = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: firstCustomerCode, deviceId: custDeviceId },
    });
    expect(existingCustVerify.statusCode).toBe(200);
    expect(existingCustVerify.body.valid).toBe(true);

    // Pengaktifan kembali reseller memulihkan hak provisioning & menambah audit log
    const reactivateRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'reactivate_reseller',
        licenseCode: resellerCode,
        reason: 'Klarifikasi dokumen merek dagang telah selesai dan disetujui Admin',
      },
    });
    expect(reactivateRes.statusCode).toBe(200);
    expect(reactivateRes.body.resellerStatus).toBe('active');
    expect(reactivateRes.body.statusAuditLog).toHaveLength(3);
    expect(reactivateRes.body.statusAuditLog[2].action).toBe('reseller_reactivated');

    const postReactivateProvision = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'provision_reseller_customer',
        resellerId,
        label: 'Pelanggan Pasca Pemulihan',
        count: 1,
      },
    });
    expect(postReactivateProvision.statusCode).toBe(200);
    expect(postReactivateProvision.body.created).toHaveLength(1);
  });

  // =========================================================================
  // 4. CATALOG, UI PRICING, WHATSAPP CHECKOUT, ADMIN ROLES & LEGACY
  // =========================================================================
  it('4. Catalog & checkout: tepat 2 paket tampil, SKU lama ditolak untuk pembelian baru, WhatsApp & Admin Portal akurat, Mayar tetap 410, & lisensi historis tetap valid', async () => {
    // Hanya 2 paket publik aktif
    expect(PUBLIC_VISIBLE_PLAN_IDS).toEqual(['regular_annual', 'reseller_one_time']);
    expect(HIDDEN_AI_PRO_PLAN_IDS).toEqual([]);
    expect(ADMIN_ACTIVE_PLANS.map((p) => p.id)).toEqual(['regular_annual', 'reseller', 'reseller_customer']);
    expect(ADMIN_PLANS).toHaveLength(8);

    const pricingHtml = renderToStaticMarkup(
      React.createElement(LicenseModal, {
        isOpen: true,
        onClose: () => {},
        quota: makeQuota(),
        onUpdateQuota: () => {},
      })
    );
    expect((pricingHtml.match(/data-testid="license-plan-card-/g) || [])).toHaveLength(0);
    expect(pricingHtml).not.toContain('Rp 99.000');
    expect(pricingHtml).not.toContain('Rp 749.000');
    expect(pricingHtml).not.toContain('Rp 199.000');
    expect(pricingHtml).not.toContain('Rp 1.499.000');
    expect(pricingHtml.toLowerCase()).not.toContain('mayar');

    const mitraUpgradeHtml = renderToStaticMarkup(
      React.createElement(LicenseModal, {
        isOpen: true,
        onClose: () => {},
        quota: makeQuota(),
        onUpdateQuota: () => {},
        initialWhatsAppModalPlanId: 'reseller_one_time',
      })
    );
    expect(mitraUpgradeHtml).toContain('AsesMerdeka Mitra');
    expect(mitraUpgradeHtml).toContain('Rp999.000');
    expect(mitraUpgradeHtml).toContain('Program Mitra');
    expect(mitraUpgradeHtml).toContain('bukan deposit atau saldo');
    expect(mitraUpgradeHtml).not.toContain('Rp 99.000');
    expect(mitraUpgradeHtml).not.toContain('Rp 749.000');
    expect(mitraUpgradeHtml.toLowerCase()).not.toContain('mayar');

    // panduan.html tidak menampilkan harga paket lama di luar Rp149.000 / Rp999.000
    const panduanHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'panduan.html'), 'utf8');
    expect(panduanHtml).toContain('AsesMerdeka Personal');
    expect(panduanHtml).toContain('Rp149.000');
    expect(panduanHtml).toContain('AsesMerdeka Mitra');
    expect(panduanHtml).toContain('Rp999.000');
    expect(panduanHtml).not.toMatch(/(?<!9)99\.000/);
    expect(panduanHtml).not.toContain('749.000');

    // Frontend & Backend menolak keempat SKU lama untuk pembelian baru
    for (const retiredSku of RETIRED_LEGACY_PLAN_IDS) {
      expect(LEGACY_SERVER_PLAN_CATALOG[retiredSku]?.retired).toBe(true);
      expect(() =>
        createPaymentInvoiceSession({
          planId: retiredSku as any,
          methodId: 'qris',
          buyerName: 'Uji Tolak',
          buyerEmail: 'tolak@sdn.sch.id',
          deviceId: 'DEV-RET',
        })
      ).toThrow(/LEGACY_PLAN_RETIRED/);

      const backendReject = await invokeHandler(activateLicenseHandler, {
        body: {
          action: 'create_payment_order',
          planId: retiredSku,
          invoiceId: `INV-RET-${retiredSku}`,
          deviceId: 'DEV-RET',
        },
      });
      expect(backendReject.statusCode).toBe(400);
      expect(backendReject.body.reason).toBe('LEGACY_PLAN_RETIRED');
      expect(backendReject.body.retired).toBe(true);
    }

    // Backend menerima regular_annual & reseller_one_time
    const okOrderReg = await invokeHandler(activateLicenseHandler, {
      body: {
        action: 'create_payment_order',
        planId: 'regular_annual',
        invoiceId: 'INV-OK-REG-145',
        deviceId: 'DEV-OK-REG',
      },
    });
    expect(okOrderReg.statusCode).toBe(200);
    expect(okOrderReg.body.order.baseAmount).toBe(149000);

    const okOrderRsl = await invokeHandler(activateLicenseHandler, {
      body: {
        action: 'create_payment_order',
        planId: 'reseller_one_time',
        invoiceId: 'INV-OK-RSL-145',
        deviceId: 'DEV-OK-RSL',
      },
    });
    expect(okOrderRsl.statusCode).toBe(200);
    expect(okOrderRsl.body.order.baseAmount).toBe(999000);
    expect(okOrderRsl.body.order.resellerRights).toBe(true);

    // WhatsApp Checkout Admin mempertahankan kontak resmi & menyusun pesan bersih tanpa SKU/istilah Inggris
    expect(getAdminWhatsAppNumber()).toBe('6282114625243');
    const waMsgReg = buildWhatsAppPurchaseMessage('regular_annual');
    expect(waMsgReg).toContain('AsesMerdeka Personal');
    expect(waMsgReg).not.toContain('SKU:');
    expect(waMsgReg).toContain('Rp149.000');
    expect(waMsgReg).toMatch(/12 bulan/i);

    const waMsgRsl = buildWhatsAppPurchaseMessage('reseller_one_time');
    expect(waMsgRsl).toContain('AsesMerdeka Mitra');
    expect(waMsgRsl).not.toContain('SKU:');
    expect(waMsgRsl).toContain('Rp999.000');
    expect(waMsgRsl).toContain('Sekali Bayar');
    expect(waMsgRsl).toContain('bukan deposit atau saldo');
    expect(waMsgRsl).not.toContain('One-time');
    expect(waMsgRsl).not.toContain('Per-customer fee:');

    expect(buildAdminWhatsAppPurchaseUrl('regular_annual')).toMatch(/^https:\/\/wa\.me\/6282114625243\?text=/);
    expect(buildAdminWhatsAppPurchaseUrl('reseller_one_time')).toMatch(/^https:\/\/wa\.me\/6282114625243\?text=/);

    // Admin list_licenses membedakan 4 peran utama + legacy + count pelanggan informasional
    await invokeHandler(adminPortalHandler, {
      body: { adminPin: TEST_ADMIN_PIN, action: 'create_license', planType: 'regular_annual', label: 'Role Regular', count: 1 },
    });
    const rslActiveRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'activate_reseller',
        label: 'Role Active Reseller',
        paymentRef: 'PAY-ROLE-ACT',
        verifiedAmount: 999000,
      },
    });
    const rslSuspRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'activate_reseller',
        label: 'Role Suspended Reseller',
        paymentRef: 'PAY-ROLE-SUSP',
        verifiedAmount: 999000,
      },
    });
    await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'suspend_reseller',
        licenseCode: rslSuspRes.body.reseller.code,
        reason: 'Audit kebijakan untuk pengujian daftar Admin',
      },
    });
    await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'provision_reseller_customer',
        resellerId: rslActiveRes.body.reseller.resellerId,
        label: 'Role Customer',
        count: 2,
      },
    });
    await invokeHandler(adminPortalHandler, {
      body: { adminPin: TEST_ADMIN_PIN, action: 'create_license', planType: 'individu', label: 'Role Legacy', count: 1 },
    });

    const listRes = await invokeHandler(adminPortalHandler, {
      body: { adminPin: TEST_ADMIN_PIN, action: 'list_licenses' },
    });
    expect(listRes.statusCode).toBe(200);
    const items = listRes.body.licenses as any[];
    expect(items.some((x) => x.entitlementType === 'regular_annual' && x.label === 'Role Regular')).toBe(true);
    const activeRslItem = items.find((x) => x.code === rslActiveRes.body.reseller.code);
    expect(activeRslItem.entitlementType).toBe('reseller_entitlement');
    expect(activeRslItem.resellerStatus).toBe('active');
    expect(activeRslItem.provisionedCustomerCount).toBe(2);
    const suspRslItem = items.find((x) => x.code === rslSuspRes.body.reseller.code);
    expect(suspRslItem.entitlementType).toBe('reseller_entitlement');
    expect(suspRslItem.resellerStatus).toBe('suspended');
    expect(items.some((x) => x.entitlementType === 'reseller_customer' && x.resellerOwnerId === activeRslItem.resellerId)).toBe(true);
    expect(items.some((x) => x.entitlementType === 'legacy' && x.label === 'Role Legacy')).toBe(true);

    // Mayar tetap 410 Gone & lisensi historis tetap valid
    const wh410 = await invokeHandler(mayarWebhookHandler, { body: { event: 'payment.received' } });
    expect(wh410.statusCode).toBe(410);
    expect(wh410.body.reason).toBe('MAYAR_DECOMMISSIONED');

    expect(OFFICIAL_SEEDED_LICENSES).toHaveLength(135);
    const legacyCode = computeSerialLicenseCode('HISTGURU2026');
    const legacyVerify = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: legacyCode, deviceId: 'DEV-LEGACY-KEEP' },
    });
    expect(legacyVerify.statusCode).toBe(200);
    expect(legacyVerify.body.valid).toBe(true);
    expect(legacyVerify.body.resellerRights).toBe(false);
  });

  // =========================================================================
  // 5. SERVER-AUTHORITATIVE RS26/RC26 ENFORCEMENT ON CLOUD SYNC & SHARED CURRICULUM
  // =========================================================================
  it('5. Cloud Sync (/api/cloud-sync) & Shared Curriculum (/api/shared-curriculum) menolak RS26/RC26 palsu, menerima akun resmi, & tetap mengizinkan pelanggan saat reseller suspended', async () => {
    const forgedRs26 = generateOrderLicenseCodeServer('reseller_one_time', 'FORGECSYNC1');
    const forgedRc26 = generateOrderLicenseCodeServer('reseller_customer', 'FORGECSYNC2');

    const validDraft = {
      materiPokok: 'Bangun Ruang Sisi Datar',
      pemahamanBermakna: 'Peserta didik memahami luas permukaan dan volume bangun ruang.',
      pertanyaanPemantik: ['Bagaimana menghitung volume prisma segitiga?'],
      langkahPembelajaran: ['Mengidentifikasi alas dan tinggi prisma dalam konteks nyata.'],
    };

    // 1. Kode RS26 & RC26 palsu / belum terotorisasi ditolak 403 di /api/cloud-sync & /api/shared-curriculum
    const forgedSyncRs = await invokeHandler(cloudSyncHandler, {
      body: {
        action: 'push',
        licenseCode: forgedRs26,
        deviceId: 'DEV-ATK-SYNC',
        baseRevision: 0,
        entries: { test_key: 'forged' },
      },
    });
    expect(forgedSyncRs.statusCode).toBe(403);
    expect(forgedSyncRs.body.reason).toBe('RESELLER_ENTITLEMENT_NOT_AUTHORIZED');

    const forgedSyncRc = await invokeHandler(cloudSyncHandler, {
      body: {
        action: 'push',
        licenseCode: forgedRc26,
        deviceId: 'DEV-ATK-SYNC',
        baseRevision: 0,
        entries: { test_key: 'forged' },
      },
    });
    expect(forgedSyncRc.statusCode).toBe(403);
    expect(forgedSyncRc.body.reason).toBe('CUSTOMER_LICENSE_NOT_PROVISIONED');

    const forgedShareRs = await invokeHandler(sharedCurriculumHandler, {
      body: {
        type: 'modul',
        jenjang: 'SMP',
        kelas: '8',
        mapel: 'Matematika',
        tpKode: 'MAT-8.1',
        materiPokok: 'Bangun Ruang',
        licenseCode: forgedRs26,
        deviceId: 'DEV-ATK-SHARE',
        data: validDraft,
      },
    });
    expect(forgedShareRs.statusCode).toBe(403);
    expect(forgedShareRs.body.reason).toBe('RESELLER_ENTITLEMENT_NOT_AUTHORIZED');

    const forgedShareRc = await invokeHandler(sharedCurriculumHandler, {
      body: {
        type: 'modul',
        jenjang: 'SMP',
        kelas: '8',
        mapel: 'Matematika',
        tpKode: 'MAT-8.1',
        materiPokok: 'Bangun Ruang',
        licenseCode: forgedRc26,
        deviceId: 'DEV-ATK-SHARE',
        data: validDraft,
      },
    });
    expect(forgedShareRc.statusCode).toBe(403);
    expect(forgedShareRc.body.reason).toBe('CUSTOMER_LICENSE_NOT_PROVISIONED');

    // 2. Aktivasi reseller resmi + provisioning pelanggan sah lulus /api/cloud-sync & /api/shared-curriculum
    const actRsl = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'activate_reseller',
        label: 'Reseller Cloud Sync QA',
        paymentRef: 'PAY-CSYNC-145',
        verifiedAmount: 999000,
      },
    });
    const rslCode = actRsl.body.reseller.code as string;
    const rslId = actRsl.body.reseller.resellerId as string;

    const provCust = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'provision_reseller_customer',
        resellerId: rslId,
        label: 'Pelanggan Cloud Sync QA',
        count: 1,
      },
    });
    const custCode = provCust.body.created[0].code as string;

    const rslSyncOk = await invokeHandler(cloudSyncHandler, {
      body: {
        action: 'push',
        licenseCode: rslCode,
        deviceId: 'DEV-RSL-CSYNC',
        baseRevision: 0,
        entries: { profile: 'ok' },
      },
    });
    expect(rslSyncOk.statusCode).toBe(200);
    expect(rslSyncOk.body.ok).toBe(true);

    const custSyncOk = await invokeHandler(cloudSyncHandler, {
      body: {
        action: 'push',
        licenseCode: custCode,
        deviceId: 'DEV-CUST-CSYNC',
        baseRevision: 0,
        entries: { profile: 'ok' },
      },
    });
    expect(custSyncOk.statusCode).toBe(200);
    expect(custSyncOk.body.ok).toBe(true);

    const rslShareOk = await invokeHandler(sharedCurriculumHandler, {
      body: {
        type: 'modul',
        jenjang: 'SMP',
        kelas: '8',
        mapel: 'Matematika',
        tpKode: 'MAT-8.1',
        materiPokok: 'Bangun Ruang Reseller',
        licenseCode: rslCode,
        deviceId: 'DEV-RSL-CSYNC',
        data: validDraft,
      },
    });
    expect(rslShareOk.statusCode).toBe(200);

    const custShareOk = await invokeHandler(sharedCurriculumHandler, {
      body: {
        type: 'modul',
        jenjang: 'SMP',
        kelas: '8',
        mapel: 'Matematika',
        tpKode: 'MAT-8.1',
        materiPokok: 'Bangun Ruang Pelanggan',
        licenseCode: custCode,
        deviceId: 'DEV-CUST-CSYNC',
        data: validDraft,
      },
    });
    expect(custShareOk.statusCode).toBe(200);

    // 3. Suspend reseller -> reseller diblokir (403) pada Cloud Sync & Shared Curriculum, TAPI pelanggan existing tetap lolos (200)
    const susp = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'suspend_reseller',
        licenseCode: rslCode,
        reason: 'Audit penangguhan untuk uji cloud sync & shared curriculum',
      },
    });
    expect(susp.statusCode).toBe(200);

    const rslSyncBlocked = await invokeHandler(cloudSyncHandler, {
      body: {
        action: 'push',
        licenseCode: rslCode,
        deviceId: 'DEV-RSL-CSYNC',
        baseRevision: 1,
        entries: { profile: 'blocked' },
      },
    });
    expect(rslSyncBlocked.statusCode).toBe(403);
    expect(rslSyncBlocked.body.suspended).toBe(true);

    const rslShareBlocked = await invokeHandler(sharedCurriculumHandler, {
      body: {
        type: 'modul',
        jenjang: 'SMP',
        kelas: '8',
        mapel: 'Matematika',
        tpKode: 'MAT-8.1',
        materiPokok: 'Bangun Ruang Blocked',
        licenseCode: rslCode,
        deviceId: 'DEV-RSL-CSYNC',
        data: validDraft,
      },
    });
    expect(rslShareBlocked.statusCode).toBe(403);
    expect(rslShareBlocked.body.suspended).toBe(true);

    const custSyncStillOk = await invokeHandler(cloudSyncHandler, {
      body: {
        action: 'push',
        licenseCode: custCode,
        deviceId: 'DEV-CUST-CSYNC',
        baseRevision: custSyncOk.body.revision,
        entries: { profile: 'still_active' },
      },
    });
    expect(custSyncStillOk.statusCode).toBe(200);
    expect(custSyncStillOk.body.ok).toBe(true);

    const custShareStillOk = await invokeHandler(sharedCurriculumHandler, {
      body: {
        type: 'modul',
        jenjang: 'SMP',
        kelas: '8',
        mapel: 'Matematika',
        tpKode: 'MAT-8.1',
        materiPokok: 'Bangun Ruang Pelanggan Aktif',
        licenseCode: custCode,
        deviceId: 'DEV-CUST-CSYNC',
        data: validDraft,
      },
    });
    expect(custShareStillOk.statusCode).toBe(200);
  });
});
