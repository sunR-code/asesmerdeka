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
if (typeof winAny.addEventListener !== 'function') {
  winAny.addEventListener = () => {};
}
if (typeof winAny.removeEventListener !== 'function') {
  winAny.removeEventListener = () => {};
}
if (typeof winAny.dispatchEvent !== 'function') {
  winAny.dispatchEvent = () => true;
}
Object.defineProperty(globalThis, 'localStorage', {
  value: localStorageMock,
  writable: true,
});

import {
  ONE_TIME_PLANS,
  buildEmailPurchaseMessage,
  buildWhatsAppPurchaseMessage,
} from '../paymentGateway';
import {
  getTierBadgeLabel,
  getTierDisplayName,
} from '../licenseManager';
import {
  getLocalWorkspaceGeneration,
  initializeNewClientWorkspaceGeneration,
} from '../cloudSyncManager';
import { renewAdminLicense } from '../adminService';
import { LicenseModal } from '../../components/LicenseModal';
import { LegalDocumentsModal } from '../../components/LegalDocumentsModal';
import { AppFooter } from '../../components/AppFooter';
import { AppSidebar } from '../../components/layout/AppSidebar';
import { TopHeader } from '../../components/layout/TopHeader';
import { HelpFeedbackModal } from '../../components/HelpFeedbackModal';
import { LEGAL_DOCUMENTS } from '../../data/legalDocuments';
import { exportBackupDataJson } from '../schoolProfileStorage';
import type { UserQuota } from '../../types/assessment';
import type { SchoolProfile } from '../schoolProfileStorage';

function makeQuota(overrides: Partial<UserQuota> = {}): UserQuota {
  return {
    tier: 'free',
    remainingCredits: 0,
    maxCredits: 0,
    lastResetDate: '2026-12-25',
    deviceId: 'DEV-FASE3-TEST',
    ...overrides,
  };
}

function makeProfile(): SchoolProfile {
  return {
    namaSekolah: 'SDN Uji Fase 3',
    namaGuru: 'Guru Uji',
    nipGuru: '',
    namaKepalaSekolah: '',
    nipKepalaSekolah: '',
    instansiDinas: '',
    jenjang: 'SD',
    kelas: '4',
    fase: 'B',
    semester: 'Ganjil',
    tahunAjaran: '2026/2027',
    mataPelajaranUtama: 'Matematika',
    kota: 'Bandung',
    pakaiFormatKopSekolah: false,
  } as SchoolProfile;
}

describe('Fase 3 — Task 14.5J & 14.5H-Addendum: Copy, Legal Documents, 409/410 Recovery & Direct Renewal', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it('1. OD-AM-03 package naming, immutable SKUs/prices, no client B2B margin keys, and clean WhatsApp/modal copy', () => {
    const personal = ONE_TIME_PLANS.regular_annual;
    const mitra = ONE_TIME_PLANS.reseller_one_time;

    // Immutable SKUs & prices
    expect(personal.sku).toBe('regular_annual');
    expect(personal.price).toBe(149000);
    expect(mitra.sku).toBe('reseller_one_time');
    expect(mitra.price).toBe(999000);

    // Approved public display names
    expect(personal.name).toBe('AsesMerdeka Personal');
    expect(mitra.name).toBe('AsesMerdeka Mitra');
    expect(getTierDisplayName('guru')).toBe('AsesMerdeka Personal');
    expect(getTierDisplayName('biasa')).toBe('AsesMerdeka Personal');
    expect(getTierDisplayName('reseller')).toBe('AsesMerdeka Mitra');
    expect(getTierBadgeLabel('guru')).toBe('PERSONAL');
    expect(getTierBadgeLabel('reseller')).toBe('MITRA');

    // Internal margin fields removed from client catalog model
    for (const plan of [personal, mitra]) {
      expect('wholesalePrice' in plan).toBe(false);
      expect('platformCommissionRate' in plan).toBe(false);
      expect('revenueDeductionRate' in plan).toBe(false);
    }

    // Storefront HTML & WA Confirmation modal free of internal B2B exposure and SKU codes
    const pricingHtml = renderToStaticMarkup(
      React.createElement(LicenseModal, {
        isOpen: true,
        onClose: () => {},
        quota: makeQuota(),
        onUpdateQuota: () => {},
      })
    );
    const waModalHtml = renderToStaticMarkup(
      React.createElement(LicenseModal, {
        isOpen: true,
        onClose: () => {},
        quota: makeQuota(),
        onUpdateQuota: () => {},
        initialWhatsAppModalPlanId: 'reseller_one_time',
      })
    );
    const waPersonal = buildWhatsAppPurchaseMessage('regular_annual');
    const waMitra = buildWhatsAppPurchaseMessage('reseller_one_time');
    const emailPersonal = buildEmailPurchaseMessage('regular_annual');
    const emailMitra = buildEmailPurchaseMessage('reseller_one_time');

    const forbiddenPhrases = [
      'AsesMerdeka Biasa',
      'AsesMerdeka Reseller',
      'SKU:',
      'potongan penjualan',
      'tidak ada komisi',
      'milik reseller',
      'Tidak memiliki hak reseller',
      'Per-customer fee',
      'Monthly fee',
      'One-time',
    ];
    for (const surface of [pricingHtml, waModalHtml, waPersonal, waMitra, emailPersonal, emailMitra]) {
      for (const phrase of forbiddenPhrases) {
        expect(surface.toLowerCase()).not.toContain(phrase.toLowerCase());
      }
    }

    // Legal modal links & single CTA per card (duplicate 3rd CTA removed)
    expect(pricingHtml).toContain('data-testid="license-legal-link-terms"');
    expect(pricingHtml).toContain('data-testid="license-legal-link-privacy"');
    expect(pricingHtml).toContain('data-testid="license-legal-link-partner"');
    expect(pricingHtml).not.toContain('Info Pembelian &amp; WhatsApp Admin');
    expect(waModalHtml).toContain('Baca Ketentuan Program Mitra');
  });

  it('2. Global UI polish: no sentinel 999999 in sidebar, no public Admin button in footer, lazy AdminPortal & clean API copy', () => {
    const sidebarHtml = renderToStaticMarkup(
      React.createElement(AppSidebar, {
        activeTab: 'tp_list',
        onSelectTab: () => {},
        schoolProfile: makeProfile(),
        quota: makeQuota({
          tier: 'guru',
          licenseKey: 'ASM-RG26-TEST-0001-AAAA',
          remainingCredits: 999999,
          maxCredits: 999999,
        }),
        bankCount: 0,
        onOpenClassModal: () => {},
        onOpenSchoolModal: () => {},
        onOpenLicenseModal: () => {},
        onOpenGuideModal: () => {},
        onOpenHelpModal: () => {},
        isMobileOpen: false,
        onCloseMobile: () => {},
      })
    );
    expect(sidebarHtml).toContain('Akses Fitur &amp; Ekspor Penuh Aktif');
    expect(sidebarHtml).not.toContain('999999');

    const footerHtml = renderToStaticMarkup(
      React.createElement(AppFooter, {
        onOpenClassModal: () => {},
        onOpenSchoolModal: () => {},
        onOpenLicenseModal: () => {},
        onOpenLegalModal: () => {},
        onOpenAdminPortal: () => {},
      })
    );
    expect(footerHtml).toContain('Syarat &amp; Ketentuan');
    expect(footerHtml).toContain('Kebijakan Privasi');
    expect(footerHtml).toContain('Program Mitra');
    expect(footerHtml).not.toContain('>Sistem<');

    const headerHtml = renderToStaticMarkup(
      React.createElement(TopHeader, {
        pageSection: 'Perangkat',
        pageTitle: 'Peta TP',
        schoolProfile: makeProfile(),
        onOpenSchoolModal: () => {},
        onOpenLicenseModal: () => {},
        onToggleMobileSidebar: () => {},
        storageStatus: 'unconfigured',
      })
    );
    expect(headerHtml).toContain('Sinkronisasi cloud nonaktif');
    expect(headerHtml).not.toContain('Upstash Redis');

    const helpHtml = renderToStaticMarkup(
      React.createElement(HelpFeedbackModal, {
        isOpen: true,
        onClose: () => {},
        onOpenGuide: () => {},
        schoolProfile: makeProfile(),
        deviceId: 'DEV-FASE3',
        isPro: true,
      })
    );
    expect(helpHtml).toContain('Lisensi Aktif');
    expect(helpHtml).not.toContain('Lisensi PRO Aktif');

    // Static hygiene assertions
    const appSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'App.tsx'), 'utf8');
    expect(appSrc).toContain("import('./components/admin/AdminPortal')");
    expect(appSrc).not.toMatch(/^import\s+\{\s*AdminPortal\s*\}/m);
    expect(appSrc).toContain('<LegalDocumentsModal');

    const geminiSrc = fs.readFileSync(path.join(process.cwd(), 'api', 'gemini.js'), 'utf8');
    expect(geminiSrc).not.toContain('GEMINI_API_KEY belum dikonfigurasi di Environment Variables Vercel');
    expect(geminiSrc).not.toContain('Lisensi Basic');
    expect(geminiSrc).not.toContain('Hak lisensi reseller/pelanggan');

    const cloudSrc = fs.readFileSync(path.join(process.cwd(), 'api', 'cloud-sync.js'), 'utf8');
    expect(cloudSrc).not.toContain('Sinkronisasi Awan');

    const activateSrc = fs.readFileSync(path.join(process.cwd(), 'api', 'activate-license.js'), 'utf8');
    expect(activateSrc).not.toContain('asesmerdeka-git-staging-sun-r.vercel.app');
    expect(activateSrc).not.toContain('existing.suspensionReason');
    expect(activateSrc).not.toContain('pelanggan reseller aktif');

    const viewerSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'components', 'AssessmentViewer.tsx'),
      'utf8'
    );
    expect(viewerSrc).toContain('ASESMERDEKA • MODE PRATINJAU');
    expect(viewerSrc).not.toContain('LISENSI EVALUASI PRIBADI');

    const setupSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'components', 'hub', 'ClassSetupStepView.tsx'),
      'utf8'
    );
    expect(setupSrc).toContain('Sudah punya kode lisensi?');
    expect(setupSrc).not.toContain('Sudah punya lisensi Pro?');
  });

  it('3. LegalDocumentsModal renders all 3 transparent policy documents (Terms, Privacy, Partner)', () => {
    const termsHtml = renderToStaticMarkup(
      React.createElement(LegalDocumentsModal, {
        isOpen: true,
        initialTab: 'terms',
        onClose: () => {},
      })
    );
    expect(termsHtml).toContain('AsesMerdeka Personal');
    expect(termsHtml).toContain('365 hari');
    expect(termsHtml).toContain('maksimal 2 perangkat pribadi');
    expect(termsHtml).toContain('90 hari');

    const privacyHtml = renderToStaticMarkup(
      React.createElement(LegalDocumentsModal, {
        isOpen: true,
        initialTab: 'privacy',
        onClose: () => {},
      })
    );
    expect(privacyHtml).toContain('tidak menggunakan End-to-End Encryption (E2EE)');
    expect(privacyHtml).toContain('HTTPS (TLS)');
    expect(privacyHtml).toContain('Backup Data (.json)');
    expect(privacyHtml).toContain('Zero PII');
    expect(privacyHtml).toContain('90 hari');

    const partnerHtml = renderToStaticMarkup(
      React.createElement(LegalDocumentsModal, {
        isOpen: true,
        initialTab: 'partner',
        onClose: () => {},
      })
    );
    expect(partnerHtml).toContain('Rp999.000');
    expect(partnerHtml).toContain('bukan saldo, deposit');
    expect(partnerHtml).toContain('Rp0 iuran bulanan');
    expect(partnerHtml).toContain('0% potongan penjualan');
    expect(partnerHtml).toContain('distribusi mandiri independen');
    expect(partnerHtml).toContain('tetap berjalan normal');

    expect(Object.keys(LEGAL_DOCUMENTS)).toEqual(['terms', 'privacy', 'partner']);
  });

  it('4. RISK-12: LicenseModal renders 409/410 recovery UI with mandatory Backup JSON & non-destructive generation init', () => {
    const code = 'ASM-RG26-REC1-0001-AAAA';
    const academicKey = 'asesmerdeka_harian_v2__sdn_uji__k4__mtk__2026_ganjil';
    const academicPayload = JSON.stringify({
      daftarSiswa: [{ id: 's1', nama: 'Siswa Sintetis 1' }],
      daftarNilai: [{ siswaId: 's1', nilaiSTS: 88 }],
    });
    localStorage.setItem(academicKey, academicPayload);

    // Seed active quota state for rendering recovery panel
    localStorage.setItem(
      'asesmerdeka_cloud_last_sync_error_detail_v1',
      JSON.stringify({
        kind: 'generation_mismatch',
        statusCode: 409,
        message: 'Ruang kerja cloud pada server telah diperbarui.',
        occurredAt: new Date().toISOString(),
        action: 'push',
        serverWorkspaceGeneration: 2,
        clientWorkspaceGeneration: 1,
        backupWarningRequired: true,
      })
    );

    const activeQuota = makeQuota({
      tier: 'guru',
      licenseKey: code,
      remainingCredits: 999999,
      maxCredits: 999999,
      expiresAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString(),
    });

    const mismatchHtml = renderToStaticMarkup(
      React.createElement(LicenseModal, {
        isOpen: true,
        onClose: () => {},
        quota: activeQuota,
        onUpdateQuota: () => {},
      })
    );
    expect(mismatchHtml).toContain('data-testid="workspace-generation-recovery-panel"');
    expect(mismatchHtml).toContain('data-testid="btn-gen-export-backup"');
    expect(mismatchHtml).toContain('data-testid="chk-gen-confirm-backup"');
    expect(mismatchHtml).toContain('data-testid="btn-gen-init-new-workspace"');
    // Confirm init button starts disabled before backup export + checkbox ack
    expect(mismatchHtml).toMatch(/data-testid="btn-gen-init-new-workspace"[^>]*disabled/);
    // Friendly <=14-day expiry reminder & WIB/UTC timezone label
    expect(mismatchHtml).toContain('data-testid="license-expiry-reminder-badge"');
    expect(mismatchHtml).toContain('WIB (');
    expect(mismatchHtml).toContain('UTC)');

    // Backup export includes real academic entry
    const backupJson = JSON.parse(exportBackupDataJson()) as { entries: Record<string, unknown> };
    expect(backupJson.entries[academicKey]).toBeTruthy();

    // Domain guard rejects without explicit backup acknowledgement
    const rejected = initializeNewClientWorkspaceGeneration({
      licenseCode: code,
      targetGeneration: 2,
      userConfirmedNewWorkspace: true,
      backupAcknowledged: false,
    });
    expect(rejected.ok).toBe(false);
    expect(getLocalWorkspaceGeneration(code)).toBe(1);

    // Explicit confirmed transition advances generation to 2 and preserves 100% of local academic data
    const initialized = initializeNewClientWorkspaceGeneration({
      licenseCode: code,
      targetGeneration: 2,
      userConfirmedNewWorkspace: true,
      backupAcknowledged: true,
    });
    expect(initialized.ok).toBe(true);
    expect(getLocalWorkspaceGeneration(code)).toBe(2);
    expect(localStorage.getItem(academicKey)).toBe(academicPayload);

    // Verify 410 workspace_cleaned panel renders 90-day explanation & Backup button
    localStorage.setItem(
      'asesmerdeka_cloud_last_sync_error_detail_v1',
      JSON.stringify({
        kind: 'workspace_cleaned',
        statusCode: 410,
        message: 'Data sinkronisasi cloud lama telah dihapus setelah 90 hari.',
        occurredAt: new Date().toISOString(),
        action: 'pull',
        serverWorkspaceGeneration: 2,
        clientWorkspaceGeneration: 1,
        backupWarningRequired: true,
      })
    );
    const cleanedHtml = renderToStaticMarkup(
      React.createElement(LicenseModal, {
        isOpen: true,
        onClose: () => {},
        quota: activeQuota,
        onUpdateQuota: () => {},
      })
    );
    expect(cleanedHtml).toContain('Pemulihan Setelah Retensi Cloud 90 Hari');
    expect(cleanedHtml).toContain('data-testid="btn-gen-export-backup"');
  });

  it('5. renewAdminLicense unified payload omits browser expiresAt & sends idempotent renewalRef + reason', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          ok: true,
          idempotentReplay: false,
          renewalRef: 'RNW-DIR-FASE3-001',
          previousExpiresAt: '2026-12-01T00:00:00.000Z',
          newExpiresAt: '2027-12-25T00:00:00.000Z',
          expiresAt: '2027-12-25T00:00:00.000Z',
          renewedAt: '2026-12-25T00:00:00.000Z',
          renewalHistory: [
            {
              renewalRef: 'RNW-DIR-FASE3-001',
              licenseCode: 'ASM-RG26-DIR1-0001-AAAA',
              customerRef: 'Ibu Uji',
              resellerOwnerId: null,
              previousExpiresAt: '2026-12-01T00:00:00.000Z',
              newExpiresAt: '2027-12-25T00:00:00.000Z',
              renewalMode: 'after_expiry',
              renewedAt: '2026-12-25T00:00:00.000Z',
              actor: 'admin',
              reason: 'Konfirmasi transfer perpanjangan tahunan',
              validityDaysAdded: 365,
            },
          ],
          message: 'Masa berlaku lisensi berhasil diperpanjang 365 hari.',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const res = await renewAdminLicense('TESTPIN', 'ASM-RG26-DIR1-0001-AAAA', {
      renewalRef: 'RNW-DIR-FASE3-001',
      reason: 'Konfirmasi transfer perpanjangan tahunan',
    });

    expect(res.ok).toBe(true);
    expect(res.renewalRef).toBe('RNW-DIR-FASE3-001');
    expect(res.renewalHistory).toHaveLength(1);
    expect(res.renewalHistory?.[0].renewalRef).toBe('RNW-DIR-FASE3-001');
    expect(capturedBodies).toHaveLength(1);
    expect(capturedBodies[0].action).toBe('renew_license');
    expect(capturedBodies[0].renewalRef).toBe('RNW-DIR-FASE3-001');
    expect(capturedBodies[0].reason).toBe('Konfirmasi transfer perpanjangan tahunan');
    expect(capturedBodies[0].expiresAt).toBeUndefined();

    // AdminLicenseTab static check: modal confirmation & WIB/UTC formatter present, no browser nextYearIso
    const adminTabSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'components', 'admin', 'AdminLicenseTab.tsx'),
      'utf8'
    );
    expect(adminTabSrc).toContain('data-testid="renew-direct-license-modal"');
    expect(adminTabSrc).toContain('data-testid="input-direct-renewal-ref"');
    expect(adminTabSrc).toContain('data-testid="input-direct-renewal-reason"');
    expect(adminTabSrc).toContain('btn-open-audit-direct-');
    expect(adminTabSrc).toContain('audit-direct-renewal-modal');
    expect(adminTabSrc).toContain('Riwayat Perpanjangan Lisensi');
    expect(adminTabSrc).toContain('WIB (${utcTime} UTC)');
    expect(adminTabSrc).not.toContain('const nextYearIso =');
  });
});
