import fs from 'node:fs';
import path from 'node:path';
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

if (typeof globalThis.localStorage === 'undefined') {
  (globalThis as unknown as { localStorage: LocalStorageMock }).localStorage = new LocalStorageMock();
}
if (typeof (globalThis as unknown as { window?: unknown }).window === 'undefined') {
  (globalThis as unknown as { window: unknown }).window = globalThis;
}

import { renewResellerCustomerAdmin } from '../adminService';
import { verifyLicenseOnline } from '../licenseManager';
// @ts-expect-error serverless JS module tested directly
import activateLicenseHandler, {
  generateOrderLicenseCodeServer,
  localCustomerRenewalRefStore,
  localLicenseRegistryStore,
  localPaymentOrderStore,
  localResellerPaymentRefStore,
  localRevokedLicensesSet,
  localSeatMemoryStore,
  localStagingRevokedLicensesSet,
  localWebhookTransactionStore,
  saveSeatRecordToRedis,
} from '../../../api/activate-license.js';
// @ts-expect-error serverless JS module tested directly
import adminPortalHandler, { clearAdminPortalRateLimitStore } from '../../../api/admin-portal.js';
// @ts-expect-error serverless JS module tested directly
import geminiHandler from '../../../api/gemini.js';
// @ts-expect-error serverless JS module tested directly
import cloudSyncHandler, {
  clearCloudSyncRateLimitStore,
  clearLocalDevCloudSyncStore,
} from '../../../api/cloud-sync.js';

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
    socket: { remoteAddress: options.remoteAddress || '127.0.0.146' },
  };
  const res = createMockRes();
  await handler(req, res);
  return res;
}

const TEST_ADMIN_PIN = 'ADM_145A_TEST_2026!';
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const ONE_YEAR_MS = 365 * ONE_DAY_MS;

async function activateTestReseller(label = 'Mitra Reseller 145A', paymentRef = 'PAY-RSL-145A') {
  const resAct = await invokeHandler(adminPortalHandler, {
    body: {
      adminPin: TEST_ADMIN_PIN,
      action: 'activate_reseller',
      label,
      paymentRef,
      verifiedAmount: 999000,
    },
  });
  expect(resAct.statusCode).toBe(200);
  return {
    resellerCode: resAct.body.reseller.code as string,
    resellerId: resAct.body.reseller.resellerId as string,
  };
}

async function provisionTestCustomer(resellerId: string, label = 'Guru Pelanggan 145A') {
  const prov = await invokeHandler(adminPortalHandler, {
    body: {
      adminPin: TEST_ADMIN_PIN,
      action: 'provision_reseller_customer',
      resellerId,
      label,
      count: 1,
    },
  });
  expect(prov.statusCode).toBe(200);
  return prov.body.created[0];
}

describe('Task 14.5A — Reseller Customer Lifecycle & Renewal Policy Finalization', () => {
  const savedEnv = { ...process.env };
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-24T00:00:00.000Z'));

    localStorage.clear();
    localSeatMemoryStore.clear();
    localLicenseRegistryStore.length = 0;
    localRevokedLicensesSet.clear();
    localStagingRevokedLicensesSet.clear();
    localPaymentOrderStore.clear();
    localWebhookTransactionStore.clear();
    localResellerPaymentRefStore.clear();
    localCustomerRenewalRefStore.clear();
    clearLocalDevCloudSyncStore();
    clearCloudSyncRateLimitStore();
    clearAdminPortalRateLimitStore();

    process.env = { ...savedEnv };
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    delete process.env.GEMINI_API_KEY;
    process.env.VERCEL_ENV = 'production';
    process.env.ADMIN_PIN = TEST_ADMIN_PIN;
    process.env.CLOUD_SYNC_PIN_PEPPER = 'Task145ACloudSyncPepper_UltraSecure_2026!';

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
      if (urlStr.endsWith('/api/admin-portal')) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        const headers = (init?.headers as Record<string, string>) || {};
        const mock = await invokeHandler(adminPortalHandler, { body, headers });
        return {
          ok: mock.statusCode >= 200 && mock.statusCode < 300,
          status: mock.statusCode,
          json: async () => mock.body,
        } as Response;
      }
      throw new Error(`Unexpected network fetch in Task 14.5A test: ${urlStr}`);
    }) as typeof fetch;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    process.env = { ...savedEnv };
  });

  it('1. New customer activation sets server activatedAt + 365 days expiresAt, retains resellerOwnerId, and is strictly idempotent', async () => {
    const { resellerCode, resellerId } = await activateTestReseller();
    const customer = await provisionTestCustomer(resellerId, 'Ibu Sari Pertama');
    const customerCode = customer.code as string;

    // Saat provisioning awal (belum diaktivasi), activatedAt & expiresAt null agar 365 hari berjalan penuh sejak First Activation
    expect(customer.activatedAt).toBeNull();
    expect(customer.expiresAt).toBeNull();
    expect(customer.lifecycleState).toBe('paid');
    expect(customer.resellerOwnerId).toBe(resellerId);
    expect(customer.resellerOwnerCode).toBe(resellerCode);

    // Maju 15 hari sebelum pelanggan melakukan First Activation
    const activationTime = new Date('2026-12-09T08:30:00.000Z');
    const expectedFirstExpiry = new Date(activationTime.getTime() + ONE_YEAR_MS).toISOString();
    vi.setSystemTime(activationTime);

    const firstVerify = await verifyLicenseOnline(customerCode, 'DEV-CUST-145A-1');
    expect(firstVerify.valid).toBe(true);
    expect(firstVerify.entitlementType).toBe('reseller_customer');
    expect(firstVerify.resellerOwnerId).toBe(resellerId);
    expect(firstVerify.activatedAt).toBe(activationTime.toISOString());
    expect(firstVerify.expiresAt).toBe(expectedFirstExpiry);

    // Maju 10 hari: replay perangkat ke-1 & aktivasi perangkat ke-2 TIDAK BOLEH menggeser activatedAt atau menambah expiresAt
    vi.setSystemTime(new Date('2026-12-19T12:00:00.000Z'));

    const replayDev1 = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: customerCode, deviceId: 'DEV-CUST-145A-1' },
    });
    expect(replayDev1.statusCode).toBe(200);
    expect(replayDev1.body.activatedAt).toBe(activationTime.toISOString());
    expect(replayDev1.body.expiresAt).toBe(expectedFirstExpiry);

    const claimDev2 = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: customerCode, deviceId: 'DEV-CUST-145A-2' },
    });
    expect(claimDev2.statusCode).toBe(200);
    expect(claimDev2.body.usedSeats).toBe(2);
    expect(claimDev2.body.activatedAt).toBe(activationTime.toISOString());
    expect(claimDev2.body.expiresAt).toBe(expectedFirstExpiry);

    // Check_status juga mencerminkan activatedAt & expiresAt yang konsisten
    const statusRes = await invokeHandler(activateLicenseHandler, {
      body: { action: 'check_status', licenseCode: customerCode, deviceId: 'DEV-CUST-145A-2' },
    });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.body.activatedAt).toBe(activationTime.toISOString());
    expect(statusRes.body.expiresAt).toBe(expectedFirstExpiry);

    // Record historis pre-14.5A yang sudah memiliki expiresAt TIDAK ditimpa saat first activation
    const legacyHistCode = generateOrderLicenseCodeServer('reseller_customer', 'HISTOLD1');
    const historicalExpiry = '2027-08-15T00:00:00.000Z';
    await saveSeatRecordToRedis(legacyHistCode, {
      licenseCode: legacyHistCode,
      planType: 'reseller_customer',
      tier: 'guru',
      environment: 'production',
      entitlementType: 'reseller_customer',
      resellerRights: false,
      resellerOwnerId: resellerId,
      maxSeats: 2,
      devices: [],
      lifecycleState: 'paid',
      expiresAt: historicalExpiry,
    });
    const histAct = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: legacyHistCode, deviceId: 'DEV-HIST-1' },
    });
    expect(histAct.statusCode).toBe(200);
    expect(histAct.body.activatedAt).toBe('2026-12-19T12:00:00.000Z');
    expect(histAct.body.expiresAt).toBe(historicalExpiry);
  });

  it('2. Renewal before expiry sets expiresAt = serverRenewalTimestamp + 365 days (no remaining-days stacking), ignores client clock, and records full audit trail', async () => {
    const { resellerCode, resellerId } = await activateTestReseller('Pak Budi Reseller', 'PAY-BUDI-2');
    const customer = await provisionTestCustomer(resellerId, 'Ibu Dewi Early');
    const customerCode = customer.code as string;

    const activatedAt = new Date('2026-12-01T00:00:00.000Z');
    vi.setSystemTime(activatedAt);
    const v1 = await verifyLicenseOnline(customerCode, 'DEV-EARLY-1');
    const firstExpiryMs = activatedAt.getTime() + ONE_YEAR_MS;
    expect(v1.expiresAt).toBe(new Date(firstExpiryMs).toISOString());

    // Pelanggan memperpanjang 60 hari SEBELUM masa aktif berakhir -> berlaku 365 hari dari timestamp server renewal
    const earlyRenewAt = new Date(firstExpiryMs - 60 * ONE_DAY_MS);
    vi.setSystemTime(earlyRenewAt);
    const expectedExtendedExpiry = new Date(earlyRenewAt.getTime() + ONE_YEAR_MS).toISOString();

    const renewRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: customerCode,
        renewalRef: 'RNW-EARLY-001',
        customerRef: 'CUST-DEWI-SD01',
        resellerId,
        adminActor: 'admin_ops_01',
        reason: 'Pelanggan membayar perpanjangan 1 tahun ke reseller sebelum kedaluwarsa',
        // Uji keamanan: klaim tanggal klien dipastikan diabaikan oleh server
        expiresAt: '2099-12-31T23:59:59.000Z',
      },
    });
    expect(renewRes.statusCode).toBe(200);
    expect(renewRes.body.ok).toBe(true);
    expect(renewRes.body.renewalMode).toBe('before_expiry');
    expect(renewRes.body.previousExpiresAt).toBe(new Date(firstExpiryMs).toISOString());
    expect(renewRes.body.newExpiresAt).toBe(expectedExtendedExpiry);
    expect(renewRes.body.expiresAt).toBe(expectedExtendedExpiry);
    expect(renewRes.body.renewedAt).toBe(earlyRenewAt.toISOString());

    // Semua 8 field audit wajib tercatat lengkap
    expect(renewRes.body.renewal).toMatchObject({
      renewalRef: 'RNW-EARLY-001',
      licenseCode: customerCode,
      customerRef: 'CUST-DEWI-SD01',
      resellerOwnerId: resellerId,
      resellerOwnerCode: resellerCode,
      previousExpiresAt: new Date(firstExpiryMs).toISOString(),
      newExpiresAt: expectedExtendedExpiry,
      renewalMode: 'before_expiry',
      renewedAt: earlyRenewAt.toISOString(),
      actor: 'admin_ops_01',
      reason: 'Pelanggan membayar perpanjangan 1 tahun ke reseller sebelum kedaluwarsa',
    });

    // Terbaca melalui Admin Portal list_licenses & frontend service renewResellerCustomerAdmin
    const listRes = await invokeHandler(adminPortalHandler, {
      body: { adminPin: TEST_ADMIN_PIN, action: 'list_licenses' },
    });
    const listedCust = listRes.body.licenses.find((l: any) => l.code === customerCode);
    expect(listedCust.expiresAt).toBe(expectedExtendedExpiry);
    expect(listedCust.renewalHistory).toHaveLength(1);
    expect(listedCust.renewalHistory[0].renewalRef).toBe('RNW-EARLY-001');

    // Service frontend juga menghitung 365 hari dari server timestamp perpanjangan ke-2
    const nextRenewAt = new Date(earlyRenewAt.getTime() + 5 * ONE_DAY_MS);
    vi.setSystemTime(nextRenewAt);
    const serviceRes = await renewResellerCustomerAdmin(TEST_ADMIN_PIN, {
      licenseCode: customerCode,
      renewalRef: 'RNW-EARLY-002',
      reason: 'Perpanjangan tambahan via service Admin',
      resellerId,
    });
    expect(serviceRes.ok).toBe(true);
    expect(serviceRes.renewalMode).toBe('before_expiry');
    expect(serviceRes.expiresAt).toBe(new Date(nextRenewAt.getTime() + ONE_YEAR_MS).toISOString());
  });

  it('3. Renewal after expiry starts from successfulRenewalTimestamp + 365 days and restores active server validation', async () => {
    const { resellerId } = await activateTestReseller('Bu Siti Reseller', 'PAY-SITI-3');
    const customer = await provisionTestCustomer(resellerId, 'Pak Joko Expired');
    const customerCode = customer.code as string;

    const activatedAt = new Date('2026-11-25T06:00:00.000Z');
    vi.setSystemTime(activatedAt);
    const firstVerify = await verifyLicenseOnline(customerCode, 'DEV-EXP-1');
    const originalExpiryMs = Date.parse(firstVerify.expiresAt as string);

    // Maju waktu melewati tanggal berakhir (20 hari setelah kedaluwarsa)
    const afterExpiryAt = new Date(originalExpiryMs + 20 * ONE_DAY_MS);
    vi.setSystemTime(afterExpiryAt);

    // Saat expired: verify, check_status, gemini, dan cloud-sync menolak (non-destruktif)
    const expiredVerify = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: customerCode, deviceId: 'DEV-EXP-1' },
    });
    expect(expiredVerify.statusCode).toBe(403);
    expect(expiredVerify.body.expired).toBe(true);

    const expiredGemini = await invokeHandler(geminiHandler, {
      body: { licenseCode: customerCode, deviceId: 'DEV-EXP-1', prompt: 'Tes saat expired' },
    });
    expect(expiredGemini.statusCode).toBe(403);
    expect(expiredGemini.body.code).toBe('LICENSE_EXPIRED');

    const expiredCloud = await invokeHandler(cloudSyncHandler, {
      method: 'POST',
      body: {
        action: 'push',
        licenseCode: customerCode,
        deviceId: 'DEV-EXP-1',
        baseRevision: 0,
        entries: { test_key: 'blocked_when_expired' },
      },
    });
    expect(expiredCloud.statusCode).toBe(403);
    expect(expiredCloud.body.expired).toBe(true);

    // Perpanjangan dilakukan setelah kedaluwarsa pada timestamp afterExpiryAt
    const expectedAfterRenewExpiry = new Date(afterExpiryAt.getTime() + ONE_YEAR_MS).toISOString();
    const renewAfterRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: customerCode,
        renewalRef: 'RNW-AFTER-001',
        resellerId,
        reason: 'Pelanggan membeli perpanjangan 365 hari setelah masa aktif berakhir',
      },
    });
    expect(renewAfterRes.statusCode).toBe(200);
    expect(renewAfterRes.body.renewalMode).toBe('after_expiry');
    expect(renewAfterRes.body.previousExpiresAt).toBe(new Date(originalExpiryMs).toISOString());
    expect(renewAfterRes.body.renewedAt).toBe(afterExpiryAt.toISOString());
    expect(renewAfterRes.body.newExpiresAt).toBe(expectedAfterRenewExpiry);
    expect(renewAfterRes.body.expiresAt).toBe(expectedAfterRenewExpiry);

    // Akses pelanggan pulih aktif dan cloud sync kembali HTTP 200
    const restoredVerify = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: customerCode, deviceId: 'DEV-EXP-1' },
    });
    expect(restoredVerify.statusCode).toBe(200);
    expect(restoredVerify.body.valid).toBe(true);
    expect(restoredVerify.body.expiresAt).toBe(expectedAfterRenewExpiry);

    const restoredCloud = await invokeHandler(cloudSyncHandler, {
      method: 'POST',
      body: {
        action: 'push',
        licenseCode: customerCode,
        deviceId: 'DEV-EXP-1',
        baseRevision: 0,
        entries: { test_key: 'restored_after_renewal' },
      },
    });
    expect(restoredCloud.statusCode).toBe(200);
    expect(restoredCloud.body.ok).toBe(true);
  });

  it('4. Duplicate renewal reference does not extend twice', async () => {
    const { resellerId: rslA } = await activateTestReseller('Reseller Idempotent', 'PAY-IDEMP-4');
    const custA = await provisionTestCustomer(rslA, 'Pelanggan Idempotent');
    const codeA = custA.code as string;

    const actA = await verifyLicenseOnline(codeA, 'DEV-IDEMP-4A');
    expect(actA.valid).toBe(true);
    const renewAtMs = Date.now() + 10 * ONE_DAY_MS;
    vi.setSystemTime(new Date(renewAtMs));
    const expectedExpiryA = new Date(renewAtMs + ONE_YEAR_MS).toISOString();

    const firstRenew = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: codeA,
        renewalRef: 'RNW-IDEMP-404',
        resellerId: rslA,
        customerRef: 'CUST-IDEMP-01',
        reason: 'Perpanjangan tahun pertama pelanggan reseller',
      },
    });
    expect(firstRenew.statusCode).toBe(200);
    expect(firstRenew.body.idempotentReplay).toBe(false);
    expect(firstRenew.body.newExpiresAt).toBe(expectedExpiryA);
    expect(firstRenew.body.renewedAt).toBe(new Date(renewAtMs).toISOString());

    vi.setSystemTime(new Date(renewAtMs + 2 * ONE_DAY_MS));
    const replayRenew = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: codeA,
        renewalRef: 'rnw-idemp-404',
        resellerId: rslA,
        customerRef: 'CUST-IDEMP-01',
        reason: 'Perpanjangan tahun pertama pelanggan reseller',
      },
    });
    expect(replayRenew.statusCode).toBe(200);
    expect(replayRenew.body.idempotentReplay).toBe(true);
    expect(replayRenew.body.newExpiresAt).toBe(expectedExpiryA);
    expect(replayRenew.body.renewedAt).toBe(new Date(renewAtMs).toISOString());

    const listAfter = await invokeHandler(adminPortalHandler, {
      body: { adminPin: TEST_ADMIN_PIN, action: 'list_licenses' },
    });
    const finalA = listAfter.body.licenses.find((l: any) => l.code === codeA);
    expect(finalA.expiresAt).toBe(expectedExpiryA);
    expect(finalA.renewalHistory).toHaveLength(1);
  });

  it('5. Same renewal reference with conflicting payload is rejected (HTTP 409) without mutating licenses', async () => {
    const { resellerId: rslA } = await activateTestReseller('Reseller Alpha 5', 'PAY-ALPHA-5');
    const { resellerId: rslB } = await activateTestReseller('Reseller Beta 5', 'PAY-BETA-5');
    const custA = await provisionTestCustomer(rslA, 'Pelanggan Conflict A');
    const custB = await provisionTestCustomer(rslB, 'Pelanggan Conflict B');
    const codeA = custA.code as string;
    const codeB = custB.code as string;

    await verifyLicenseOnline(codeA, 'DEV-CONF-A');
    const expectedExpiryA = new Date(Date.now() + ONE_YEAR_MS).toISOString();

    const firstRenew = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: codeA,
        renewalRef: 'RNW-CONFLICT-505',
        resellerId: rslA,
        customerRef: 'CUST-ALPHA-01',
        reason: 'Perpanjangan resmi pelanggan A',
      },
    });
    expect(firstRenew.statusCode).toBe(200);

    // Konflik licenseCode berbeda
    const conflictOtherLicense = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: codeB,
        renewalRef: 'RNW-CONFLICT-505',
        resellerId: rslB,
        customerRef: 'CUST-ALPHA-01',
        reason: 'Perpanjangan resmi pelanggan A',
      },
    });
    expect(conflictOtherLicense.statusCode).toBe(409);
    expect(conflictOtherLicense.body.ok).toBe(false);
    expect(conflictOtherLicense.body.conflict).toBe(true);
    expect(conflictOtherLicense.body.reason).toBe('RENEWAL_REF_CONFLICT');

    // Konflik reason berbeda
    const conflictReason = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: codeA,
        renewalRef: 'RNW-CONFLICT-505',
        resellerId: rslA,
        customerRef: 'CUST-ALPHA-01',
        reason: 'Alasan diubah diam-diam',
      },
    });
    expect(conflictReason.statusCode).toBe(409);
    expect(conflictReason.body.reason).toBe('RENEWAL_REF_CONFLICT');

    // Konflik resellerId berbeda
    const conflictReseller = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: codeA,
        renewalRef: 'RNW-CONFLICT-505',
        resellerId: rslB,
        customerRef: 'CUST-ALPHA-01',
        reason: 'Perpanjangan resmi pelanggan A',
      },
    });
    expect(conflictReseller.statusCode).toBe(409);
    expect(conflictReseller.body.reason).toBe('RENEWAL_REF_CONFLICT');

    // Konflik customerRef berbeda
    const conflictCustomerRef = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: codeA,
        renewalRef: 'RNW-CONFLICT-505',
        resellerId: rslA,
        customerRef: 'CUST-HIJACK-99',
        reason: 'Perpanjangan resmi pelanggan A',
      },
    });
    expect(conflictCustomerRef.statusCode).toBe(409);
    expect(conflictCustomerRef.body.reason).toBe('RENEWAL_REF_CONFLICT');

    const listAfter = await invokeHandler(adminPortalHandler, {
      body: { adminPin: TEST_ADMIN_PIN, action: 'list_licenses' },
    });
    const finalA = listAfter.body.licenses.find((l: any) => l.code === codeA);
    const finalB = listAfter.body.licenses.find((l: any) => l.code === codeB);
    expect(finalA.expiresAt).toBe(expectedExpiryA);
    expect(finalA.renewalHistory).toHaveLength(1);
    expect(finalB.expiresAt).toBeNull();
    expect(finalB.renewalHistory).toHaveLength(0);
  });

  it('6. Customer renewal does not charge reseller (billedToReseller: false, renewalFeeToReseller: 0, creditDeducted: 0)', async () => {
    const { resellerId } = await activateTestReseller('Reseller ZeroCharge', 'PAY-FEE-6');
    const customer = await provisionTestCustomer(resellerId, 'Pelanggan ZeroCharge');
    const customerCode = customer.code as string;

    expect(customer.billedToReseller).toBe(false);
    expect(customer.creditDeducted).toBe(0);
    expect(customer.renewalFeeToReseller).toBe(0);
    expect(customer.pricingAuthority).toBe('RESELLER');

    await verifyLicenseOnline(customerCode, 'DEV-ZC-6');
    const renewRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: customerCode,
        renewalRef: 'RNW-ZC-06',
        resellerId,
        reason: 'Perpanjangan pelanggan dengan hasil 100% milik reseller',
      },
    });
    expect(renewRes.statusCode).toBe(200);
    expect(renewRes.body.billedToReseller).toBe(false);
    expect(renewRes.body.creditDeducted).toBe(0);
    expect(renewRes.body.renewalFeeToReseller).toBe(0);
    expect(renewRes.body.pricingAuthority).toBe('RESELLER');
    expect(renewRes.body.renewal.billedToReseller).toBe(false);
    expect(renewRes.body.renewal.renewalFeeToReseller).toBe(0);
  });

  it('7. No wholesale price applies on customer provisioning or customer renewal (wholesalePrice: 0)', async () => {
    const { resellerId } = await activateTestReseller('Reseller NoWholesale', 'PAY-WS-7');
    const customer = await provisionTestCustomer(resellerId, 'Pelanggan NoWholesale');
    expect(customer.wholesalePrice).toBe(0);

    await verifyLicenseOnline(customer.code, 'DEV-WS-7');
    const renewRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: customer.code,
        renewalRef: 'RNW-WS-07',
        resellerId,
        reason: 'Verifikasi nol harga wholesale pada perpanjangan',
      },
    });
    expect(renewRes.statusCode).toBe(200);
    expect(renewRes.body.wholesalePrice).toBe(0);
    expect(renewRes.body.renewal.wholesalePrice).toBe(0);
  });

  it('8. No per-customer fee applies on customer provisioning or customer renewal (perCustomerFee: 0)', async () => {
    const { resellerId } = await activateTestReseller('Reseller NoPerCust', 'PAY-PCF-8');
    const customer = await provisionTestCustomer(resellerId, 'Pelanggan NoPerCust');
    expect(customer.perCustomerFee).toBe(0);

    await verifyLicenseOnline(customer.code, 'DEV-PCF-8');
    const renewRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: customer.code,
        renewalRef: 'RNW-PCF-08',
        resellerId,
        reason: 'Verifikasi nol biaya per pelanggan pada perpanjangan',
      },
    });
    expect(renewRes.statusCode).toBe(200);
    expect(renewRes.body.perCustomerFee).toBe(0);
    expect(renewRes.body.renewal.perCustomerFee).toBe(0);
  });

  it('9. No platform commission or revenue deduction applies on customer provisioning or renewal (rates: 0)', async () => {
    const { resellerId } = await activateTestReseller('Reseller NoComm', 'PAY-COMM-9');
    const customer = await provisionTestCustomer(resellerId, 'Pelanggan NoComm');
    expect(customer.platformCommissionRate).toBe(0);
    expect(customer.revenueDeductionRate).toBe(0);

    await verifyLicenseOnline(customer.code, 'DEV-COMM-9');
    const renewRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: customer.code,
        renewalRef: 'RNW-COMM-09',
        resellerId,
        reason: 'Verifikasi nol komisi dan nol potongan platform',
      },
    });
    expect(renewRes.statusCode).toBe(200);
    expect(renewRes.body.platformCommissionRate).toBe(0);
    expect(renewRes.body.revenueDeductionRate).toBe(0);
    expect(renewRes.body.renewal.platformCommissionRate).toBe(0);
    expect(renewRes.body.renewal.revenueDeductionRate).toBe(0);
  });

  it('10. Reseller entitlement remains non-expiring and rejects renewal attempts', async () => {
    const { resellerCode } = await activateTestReseller('Reseller Permanent', 'PAY-PERM-10');

    vi.setSystemTime(new Date('2029-05-01T00:00:00.000Z'));
    const resellerCheckLongAfter = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: resellerCode, deviceId: 'DEV-RSL-LONGTERM' },
    });
    expect(resellerCheckLongAfter.statusCode).toBe(200);
    expect(resellerCheckLongAfter.body.valid).toBe(true);
    expect(resellerCheckLongAfter.body.expiresAt).toBeNull();
    expect(resellerCheckLongAfter.body.renewalRequired).toBe(false);

    const tryRenewReseller = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: resellerCode,
        renewalRef: 'RNW-BAD-RSL-10',
        reason: 'Coba perpanjang akun reseller',
      },
    });
    expect(tryRenewReseller.statusCode).toBe(400);
    expect(tryRenewReseller.body.reason).toBe('RESELLER_NO_RENEWAL_REQUIRED');
  });

  it('11. Suspended reseller cannot provision new customers', async () => {
    const { resellerCode, resellerId } = await activateTestReseller('Reseller Susp 11', 'PAY-SUSP-11');

    const suspendRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'suspend_reseller',
        licenseCode: resellerCode,
        reason: 'Penangguhan administratif sementara untuk verifikasi akun reseller',
      },
    });
    expect(suspendRes.statusCode).toBe(200);
    expect(suspendRes.body.resellerStatus).toBe('suspended');

    const blockedProvision = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'provision_reseller_customer',
        resellerId,
        label: 'Pelanggan Baru Saat Suspend',
        count: 1,
      },
    });
    expect(blockedProvision.statusCode).toBe(403);
    expect(blockedProvision.body.reason).toBe('RESELLER_SUSPENDED');
  });

  it('12. Existing customer licenses survive reseller suspension and unrelated/regular licenses stay protected', async () => {
    // Regression guard: ensure LUA_UPSERT_ADMIN_REGISTRY_SCRIPT uses valid Lua syntax
    const activateSource = fs.readFileSync(
      path.join(process.cwd(), 'api', 'activate-license.js'),
      'utf8'
    );
    expect(activateSource).toContain('if foundIdx > 0 then');
    expect(activateSource).not.toContain('if (foundIdx > 0) {');

    const { resellerCode, resellerId } = await activateTestReseller('Reseller Survive 12', 'PAY-SURV-12');
    const existingCustomer = await provisionTestCustomer(resellerId, 'Pelanggan Eksisting Aman');
    const unrelatedCustomer = await provisionTestCustomer(resellerId, 'Pelanggan Lain Tidak Tersentuh');
    const custCode = existingCustomer.code as string;
    const unrelatedCode = unrelatedCustomer.code as string;

    const createReg = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'create_license',
        planType: 'regular_annual',
        label: 'Guru Biasa Tetap Aman',
        count: 1,
      },
    });
    const regCode = createReg.body.created[0].code as string;
    const regOriginalExpiry = createReg.body.created[0].expiresAt as string;

    await verifyLicenseOnline(custCode, 'DEV-EXIST-CUST-12');

    // Suspend reseller dengan alasan sah
    const suspendRes = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'suspend_reseller',
        licenseCode: resellerCode,
        reason: 'Penangguhan administratif untuk verifikasi dokumen mitra',
      },
    });
    expect(suspendRes.statusCode).toBe(200);

    // Pelanggan existing tetap AKTIF meski reseller suspended
    const survStatus = await invokeHandler(activateLicenseHandler, {
      body: { action: 'check_status', licenseCode: custCode, deviceId: 'DEV-EXIST-CUST-12' },
    });
    expect(survStatus.statusCode).toBe(200);
    expect(survStatus.body.valid).toBe(true);

    const survVerify = await invokeHandler(activateLicenseHandler, {
      body: { action: 'verify', licenseCode: custCode, deviceId: 'DEV-EXIST-CUST-12' },
    });
    expect(survVerify.statusCode).toBe(200);
    expect(survVerify.body.valid).toBe(true);

    // Admin-assisted renewal tetap bisa memperpanjang pelanggan existing tanpa mengubah resellerOwnerId
    const renewWhileResellerSuspended = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: custCode,
        renewalRef: 'RNW-SURVIVE-SUSP-12',
        reason: 'Perpanjangan pelanggan existing meskipun reseller ditangguhkan',
      },
    });
    expect(renewWhileResellerSuspended.statusCode).toBe(200);
    expect(renewWhileResellerSuspended.body.resellerOwnerId).toBe(resellerId);

    // Proteksi mutasi tidak sah: mismatch resellerId, target regular_annual, renew_license tanpa renewalRef, & PIN salah
    const wrongOwnerRenew = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: custCode,
        renewalRef: 'RNW-MISMATCH-OWN',
        resellerId: 'RSL-UNAUTHORIZED-OTHER',
        reason: 'Percobaan ubah kepemilikan reseller',
      },
    });
    expect(wrongOwnerRenew.statusCode).toBe(403);
    expect(wrongOwnerRenew.body.reason).toBe('RESELLER_OWNERSHIP_MISMATCH');

    const regularBlockedFromCustRenew = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_reseller_customer',
        licenseCode: regCode,
        renewalRef: 'RNW-WRONG-REG',
        reason: 'Salah target regular annual',
      },
    });
    expect(regularBlockedFromCustRenew.statusCode).toBe(400);
    expect(regularBlockedFromCustRenew.body.reason).toBe('NOT_A_RESELLER_CUSTOMER_LICENSE');

    const bypassRenewLicense = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: TEST_ADMIN_PIN,
        action: 'renew_license',
        licenseCode: custCode,
      },
    });
    expect(bypassRenewLicense.statusCode).toBe(400);
    expect(bypassRenewLicense.body.reason).toBe('RENEWAL_REF_REQUIRED');

    const unauthorizedPinRenew = await invokeHandler(adminPortalHandler, {
      body: {
        adminPin: 'WRONG-PIN-123',
        action: 'renew_reseller_customer',
        licenseCode: custCode,
        renewalRef: 'RNW-UNAUTH-PIN',
        reason: 'Akses tidak sah',
      },
    });
    expect(unauthorizedPinRenew.statusCode).toBe(403);

    const finalList = await invokeHandler(adminPortalHandler, {
      body: { adminPin: TEST_ADMIN_PIN, action: 'list_licenses' },
    });
    const regCheck = finalList.body.licenses.find((l: any) => l.code === regCode);
    const unrelatedCheck = finalList.body.licenses.find((l: any) => l.code === unrelatedCode);
    const existCheck = finalList.body.licenses.find((l: any) => l.code === custCode);

    expect(regCheck.expiresAt).toBe(regOriginalExpiry);
    expect(unrelatedCheck.activatedAt).toBeNull();
    expect(unrelatedCheck.expiresAt).toBeNull();
    expect(existCheck.resellerOwnerId).toBe(resellerId);
  });
});
