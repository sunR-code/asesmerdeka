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
if (!winAny.location) {
  winAny.location = { search: '', href: 'https://asesmerdeka.test/' };
}
Object.defineProperty(globalThis, 'localStorage', {
  value: localStorageMock,
  writable: true,
});

import { App } from '../../App';
import { LicenseLoginGate } from '../../components/LicenseLoginGate';
import { LicenseModal } from '../../components/LicenseModal';
import { AppSidebar } from '../../components/layout/AppSidebar';
import * as paymentGateway from '../paymentGateway';
import { executeLicenseActivationFlow } from '../licenseActivationFlow';
import { computeSerialLicenseCode, isLicensed } from '../licenseManager';
import type { UserQuota } from '../../types/assessment';
import type { SchoolProfile } from '../schoolProfileStorage';

function makeQuota(overrides: Partial<UserQuota> = {}): UserQuota {
  return {
    tier: 'free',
    remainingCredits: 0,
    maxCredits: 0,
    deviceId: 'DEV-FASE7-TEST',
    ...overrides,
  };
}

function makeProfile(): SchoolProfile {
  return {
    schoolId: 'sch-fase7-test',
    instansiDinas: 'DINAS PENDIDIKAN TEST',
    namaSekolah: 'SDN Uji Fase 7',
    alamatSekolah: 'Jl. Merdeka No. 7',
    namaGuru: 'Ibu Guru Fase 7',
    nipGuru: '',
    namaKepalaSekolah: '',
    nipKepalaSekolah: '',
    kotaSekolah: 'Jakarta',
    jenjang: 'SD/MI',
    kelasUtama: '4',
    rombelAktif: 'IV A',
    daftarRombel: ['IV A'],
    mataPelajaranUtama: 'Matematika',
    semester: '1 (Ganjil)',
    tahunAjaran: '2026/2027',
    tampilkanTandaTangan: true,
    pakaiFormatKopSekolah: true,
  };
}

describe('Fase 7 — License Login Gate, Removal of 2 Pricing Cards & Upgrade ke Mitra', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('1. App.tsx merender LicenseLoginGate saat belum login (tanpa workspace Mode Pratinjau)', () => {
    const html = renderToStaticMarkup(React.createElement(App));
    expect(html).toContain('data-testid="license-login-form"');
    expect(html).toContain('Masuk ke Workspace AsesMerdeka');
    expect(html).not.toContain('floating-pro-promo-bar');
    expect(html).not.toContain('Mode Pratinjau');
    expect(html).not.toContain('app-sidebar');
    expect(html).not.toContain('license-plan-card-');

    const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src', 'App.tsx'), 'utf8');
    expect(appSrc).toContain('if (!isLicensed(quota.tier))');
    expect(appSrc).toContain('<LicenseLoginGate');
    expect(appSrc).not.toContain('<FloatingProPromoBar');
    // Dedicated routes tetap mendahului Login Gate
    const adminIdx = appSrc.indexOf('if (isAdminPortalOpen)');
    const partnerIdx = appSrc.indexOf('if (isPartnerPortalOpen)');
    const panduanIdx = appSrc.indexOf('if (isPanduanOpen)');
    const loginGateIdx = appSrc.lastIndexOf('if (!isLicensed(quota.tier))');
    expect(adminIdx).toBeGreaterThan(0);
    expect(partnerIdx).toBeGreaterThan(adminIdx);
    expect(panduanIdx).toBeGreaterThan(partnerIdx);
    expect(loginGateIdx).toBeGreaterThan(panduanIdx);
  });

  it('2. LicenseLoginGate mendukung form login, Klaim Lynk.id, link pembelian tipis (Lynk & fallback WA), & lifecycle notice', () => {
    // Fallback Email resmi saat VITE_LYNK_* belum di-set
    vi.stubEnv('VITE_LYNK_PERSONAL_CHECKOUT_URL', '');
    vi.stubEnv('VITE_LYNK_MITRA_CHECKOUT_URL', '');
    const emailFallbackHtml = renderToStaticMarkup(
      React.createElement(LicenseLoginGate, {
        quota: makeQuota(),
        onAuthenticated: () => {},
        onOpenPanduan: () => {},
        onOpenPartnerPortal: () => {},
        onOpenLegalModal: () => {},
      })
    );
    expect(emailFallbackHtml).toContain('data-testid="login-license-input"');
    expect(emailFallbackHtml).toContain('data-testid="login-submit-btn"');
    expect(emailFallbackHtml).toContain('data-testid="btn-toggle-lynk-claim"');
    expect(emailFallbackHtml).toContain('Pesan Personal via Email Admin');
    expect(emailFallbackHtml).toContain('Gabung Mitra via Email Admin');
    expect(emailFallbackHtml).toContain('mailto:bantuan@efnef.com');
    expect(emailFallbackHtml).toContain('data-testid="login-support-email-link"');
    expect(emailFallbackHtml).not.toContain('wa.me');
    expect(emailFallbackHtml).not.toContain('WhatsApp');
    expect(emailFallbackHtml).not.toContain('license-plan-card-');
    expect(emailFallbackHtml).not.toContain('@admin');
    expect(emailFallbackHtml).not.toContain('AdminPortal');

    // Dengan URL Lynk.id HTTPS terkonfigurasi
    vi.spyOn(paymentGateway, 'getLynkCheckoutUrl').mockImplementation((planId) =>
      planId === 'reseller_one_time'
        ? 'https://lynk.id/asesmerdeka/mitra-test'
        : 'https://lynk.id/asesmerdeka/personal-test'
    );
    const lynkHtml = renderToStaticMarkup(
      React.createElement(LicenseLoginGate, {
        quota: makeQuota(),
        onAuthenticated: () => {},
        onOpenPanduan: () => {},
        onOpenPartnerPortal: () => {},
        onOpenLegalModal: () => {},
      })
    );
    expect(lynkHtml).toContain('Beli Personal via Lynk.id');
    expect(lynkHtml).toContain('Gabung Mitra via Lynk.id');
    expect(lynkHtml).toContain('https://lynk.id/asesmerdeka/personal-test');
    expect(lynkHtml).toContain('https://lynk.id/asesmerdeka/mitra-test');

    // Lifecycle notice saat masa aktif habis / dicabut
    localStorage.setItem(
      'asesmerdeka_last_license_status_v1',
      JSON.stringify({
        state: 'expired',
        message: 'Masa berlaku kode lisensi Anda telah berakhir.',
        recordedAt: new Date().toISOString(),
      })
    );
    const expiredHtml = renderToStaticMarkup(
      React.createElement(LicenseLoginGate, {
        quota: makeQuota(),
        onAuthenticated: () => {},
        onOpenPanduan: () => {},
        onOpenPartnerPortal: () => {},
        onOpenLegalModal: () => {},
      })
    );
    expect(expiredHtml).toContain('data-testid="license-lifecycle-notice"');
    expect(expiredHtml).toContain('Masa Berlaku Lisensi Telah Berakhir');
    expect(expiredHtml).toContain('tetap utuh 100%');
  });

  it('3. executeLicenseActivationFlow menangani input kosong, pintasan admin, PIN sekolah, & aktivasi online valid', async () => {
    const emptyRes = await executeLicenseActivationFlow({
      licenseCode: '   ',
      deviceId: 'DEV-FASE7-FLOW',
    });
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.isError).toBe(true);

    const onAdminShortcut = vi.fn();
    const adminRes = await executeLicenseActivationFlow({
      licenseCode: '@admin',
      deviceId: 'DEV-FASE7-FLOW',
      onAdminShortcut,
    });
    expect(adminRes.ok).toBe(true);
    expect(adminRes.handledAsAdminShortcut).toBe(true);
    expect(onAdminShortcut).toHaveBeenCalledTimes(1);

    const schoolCode = `ASM-SK26-${computeSerialLicenseCode('FASE7SCH').slice(9)}`;
    const schoolMissingPin = await executeLicenseActivationFlow({
      licenseCode: schoolCode,
      teacherPin: 'A',
      deviceId: 'DEV-FASE7-FLOW',
    });
    expect(schoolMissingPin.ok).toBe(false);
    expect(schoolMissingPin.statusText).toContain('minimal 2 karakter');

    const validCode = computeSerialLicenseCode('FASE7OK');
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/activate-license')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            valid: true,
            tier: 'guru',
            entitlementType: 'regular_annual',
            resellerRights: false,
            expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
          }),
        } as Response;
      }
      if (url.endsWith('/api/cloud-sync')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            cloudConfigured: false,
            found: false,
          }),
        } as Response;
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const okRes = await executeLicenseActivationFlow({
      licenseCode: validCode,
      deviceId: 'DEV-FASE7-FLOW',
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.quota).toBeDefined();
    expect(isLicensed(okRes.quota?.tier)).toBe(true);
  });

  it('4. LicenseModal & AppSidebar menampilkan Upgrade ke Mitra untuk semua non-Mitra dan menyembunyikannya untuk Mitra', () => {
    const personalQuota = makeQuota({
      tier: 'guru',
      licenseKey: 'ASM-RG26-TEST-7001-AAAA',
      entitlementType: 'regular_annual',
      resellerRights: false,
      remainingCredits: 999999,
      maxCredits: 999999,
    });
    const customerQuota = makeQuota({
      tier: 'guru',
      licenseKey: 'ASM-RC26-TEST-7002-BBBB',
      entitlementType: 'reseller_customer',
      resellerRights: false,
      resellerOwnerId: 'RSL-OWNER01',
      remainingCredits: 999999,
      maxCredits: 999999,
    });
    const mitraQuota = makeQuota({
      tier: 'reseller',
      licenseKey: 'ASM-RS26-TEST-7003-CCCC',
      entitlementType: 'reseller_entitlement',
      resellerRights: true,
      resellerId: 'RSL-MITRA01',
      remainingCredits: 999999,
      maxCredits: 999999,
    });

    for (const q of [personalQuota, customerQuota]) {
      const modalHtml = renderToStaticMarkup(
        React.createElement(LicenseModal, {
          isOpen: true,
          onClose: () => {},
          quota: q,
          onUpdateQuota: () => {},
        })
      );
      expect(modalHtml).toContain('data-testid="btn-license-modal-upgrade-mitra"');
      expect(modalHtml).toContain('Upgrade ke Mitra');
      expect(modalHtml).not.toContain('license-plan-card-');

      const sidebarHtml = renderToStaticMarkup(
        React.createElement(AppSidebar, {
          activeTab: 'tp_list',
          onSelectTab: () => {},
          schoolProfile: makeProfile(),
          quota: q,
          bankCount: 0,
          onOpenClassModal: () => {},
          onOpenSchoolModal: () => {},
          onOpenLicenseModal: () => {},
          onOpenUpgradeMitra: () => {},
        })
      );
      expect(sidebarHtml).toContain('data-testid="sidebar-upgrade-mitra-btn"');
      expect(sidebarHtml).toContain('Upgrade ke Mitra');
    }

    const mitraModalHtml = renderToStaticMarkup(
      React.createElement(LicenseModal, {
        isOpen: true,
        onClose: () => {},
        quota: mitraQuota,
        onUpdateQuota: () => {},
      })
    );
    expect(mitraModalHtml).not.toContain('data-testid="btn-license-modal-upgrade-mitra"');
    expect(mitraModalHtml).toContain('Integrasi Lynk.id Mitra');

    const mitraSidebarHtml = renderToStaticMarkup(
      React.createElement(AppSidebar, {
        activeTab: 'tp_list',
        onSelectTab: () => {},
        schoolProfile: makeProfile(),
        quota: mitraQuota,
        bankCount: 0,
        onOpenClassModal: () => {},
        onOpenSchoolModal: () => {},
        onOpenLicenseModal: () => {},
        onOpenUpgradeMitra: () => {},
      })
    );
    expect(mitraSidebarHtml).not.toContain('data-testid="sidebar-upgrade-mitra-btn"');

    // Modal Upgrade ke Mitra terbuka bersih untuk user Personal aktif
    const upgradeModalHtml = renderToStaticMarkup(
      React.createElement(LicenseModal, {
        isOpen: true,
        onClose: () => {},
        quota: personalQuota,
        onUpdateQuota: () => {},
        initialWhatsAppModalPlanId: 'reseller_one_time',
      })
    );
    expect(upgradeModalHtml).toContain('Upgrade ke AsesMerdeka Mitra');
    expect(upgradeModalHtml).toContain('Rp999.000');
    expect(upgradeModalHtml).toContain('Ganti Kode Lisensi');
    expect(upgradeModalHtml).not.toContain('license-plan-card-');

    // Pastikan tombol konfirmasi logout mengarah ke halaman login (bukan Mode Pratinjau)
    const modalSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'LicenseModal.tsx'),
      'utf8'
    );
    expect(modalSrc).toContain('Ya, Keluar ke Halaman Login');
    expect(modalSrc).not.toContain('Ya, Keluar ke Mode Pratinjau');
  });

  it('5. Invarian infra Fase 7: API count tetap 12/12 Hobby cap, 0 cron, & nol tautan WhatsApp Admin di UI', () => {
    const apiDir = path.resolve(process.cwd(), 'api');
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== '_lib') walk(full);
        } else if (entry.name.endsWith('.js')) {
          found.push(full);
        }
      }
    };
    walk(apiDir);
    expect(found).toHaveLength(12);

    const vercelConfig = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8')
    ) as { crons?: unknown[] };
    expect(vercelConfig.crons ?? []).toHaveLength(0);

    for (const relPath of [
      'src/components/LicenseLoginGate.tsx',
      'src/components/LicenseModal.tsx',
      'src/components/HelpFeedbackModal.tsx',
      'src/components/admin/AdminSettingsTab.tsx',
      'src/data/legalDocuments.ts',
    ]) {
      const content = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
      expect(content, `${relPath} should not contain wa.me`).not.toContain('wa.me');
      const withoutLegacyPropIds = content.replace(
        /\b(?:initialWhatsAppModalPlanId|setWhatsAppModalPlanId|whatsAppModalPlanId|whatsAppModalPlan|whatsapp-purchase-modal|whatsapp-selected-plan-summary)\b/g,
        ''
      );
      expect(withoutLegacyPropIds, `${relPath} should not contain user-visible WhatsApp`).not.toMatch(/WhatsApp/i);
    }
  });
});
