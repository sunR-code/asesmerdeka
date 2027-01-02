/**
 * Layanan Klien Frontend untuk Halaman Onboarding & Integrasi Mitra (/api/partner-portal).
 * Fail-closed: seluruh verifikasi hak Mitra, enkripsi AES-256-GCM Merchant Key, dan
 * aksi pesanan dilakukan eksklusif di sisi server.
 */

export const STORAGE_KEY_PARTNER_SESSION_CODE = 'asesmerdeka_partner_session_code_v1';
const DEFAULT_PARTNER_API_TIMEOUT_MS = 12000;

export interface PartnerCapturedSnapshot {
  uuid: string;
  title: string;
  price: number;
  capturedAt: string;
  capturedBy: string;
}

export interface PartnerConfigData {
  resellerId: string;
  resellerStatus: 'active' | 'suspended' | 'revoked' | string;
  isSuspended: boolean;
  environment: string;
  maskedCode: string;
  partnerDisplayName: string;
  webhookUrl: string | null;
  hasMerchantKey: boolean;
  merchantKeyMask: string | null;
  hasOpenApiKey: boolean;
  openApiKeyMask: string | null;
  productMatchTitles: string[];
  capturedItemUuid: string;
  capturedSnapshot: PartnerCapturedSnapshot | null;
  captureModeActive: boolean;
  secondaryForwardUrl: string;
  secondaryForwardEnabled: boolean;
  lastTestEventAt: string | null;
  lastOrderAt: string | null;
  customerCount: number;
  vaultConfigured: boolean;
}

export interface PartnerOrderDeliveryProof {
  provider: string;
  status: string;
  emailSentAt: string | null;
  providerMessageId: string | null;
  recipientMasked: string | null;
  errorCode: string | null;
  attempts: number;
}

export interface PartnerOrderSummary {
  refId: string;
  status: string;
  quarantineReason: string | null;
  customerName: string;
  customerEmailMasked: string | null;
  itemTitle: string;
  grandTotal: number;
  maskedLicenseCode: string | null;
  deliveryProof: PartnerOrderDeliveryProof | null;
  issuedAt: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  emailCorrectionCount: number;
}

export interface PartnerOrdersPagination {
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  hasMore: boolean;
}

export interface PartnerAuthorizationLetter {
  documentNumber: string;
  issuedDate: string;
  partnerName: string;
  resellerId: string;
  maskedPartnerCode: string;
  partnerStatus: string;
  issuerName: string;
  officialAppUrl: string;
  rightsSummary: string;
}

export interface SavePartnerConfigPayload {
  partnerDisplayName?: string;
  merchantKey?: string;
  openApiKey?: string;
  clearOpenApiKey?: boolean;
  productMatchTitles?: string[];
  captureModeActive?: boolean;
  clearCapturedUuid?: boolean;
  secondaryForwardUrl?: string;
  secondaryForwardEnabled?: boolean;
}

let inMemoryPartnerSessionCode = '';

function getSessionStorage(): Storage | null {
  if (typeof window !== 'undefined' && window.sessionStorage) return window.sessionStorage;
  if (typeof globalThis !== 'undefined' && globalThis.sessionStorage) return globalThis.sessionStorage;
  return null;
}

export function savePartnerSessionCode(code: string): void {
  const clean = (code || '').trim().toUpperCase();
  inMemoryPartnerSessionCode = clean;
  try {
    getSessionStorage()?.setItem(STORAGE_KEY_PARTNER_SESSION_CODE, clean);
  } catch {
    // ignore storage errors
  }
}

export function getPartnerSessionCode(): string {
  try {
    const stored = getSessionStorage()?.getItem(STORAGE_KEY_PARTNER_SESSION_CODE);
    if (stored) return stored;
  } catch {
    // ignore
  }
  return inMemoryPartnerSessionCode;
}

export function clearPartnerSessionCode(): void {
  inMemoryPartnerSessionCode = '';
  try {
    getSessionStorage()?.removeItem(STORAGE_KEY_PARTNER_SESSION_CODE);
  } catch {
    // ignore
  }
}

async function postPartnerPortal<T extends { ok?: boolean; message?: string; reason?: string }>(
  licenseCode: string,
  payload: Record<string, unknown>
): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; reason?: string; message: string }> {
  const cleanCode = (licenseCode || '').trim().toUpperCase();
  if (!cleanCode) {
    return {
      ok: false,
      status: 400,
      reason: 'PARTNER_LICENSE_REQUIRED',
      message: 'Kode lisensi AsesMerdeka Mitra (ASM-RS26-...) wajib diisi.',
    };
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let didTimeout = false;
  const timer = controller
    ? setTimeout(() => {
        didTimeout = true;
        controller.abort();
      }, DEFAULT_PARTNER_API_TIMEOUT_MS)
    : null;

  try {
    const res = await fetch('/api/partner-portal', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Partner-License': cleanCode,
      },
      body: JSON.stringify({
        licenseCode: cleanCode,
        ...payload,
      }),
      ...(controller ? { signal: controller.signal } : {}),
    });
    const data = (await res.json().catch(() => ({}))) as T;
    if (!res.ok || data.ok === false) {
      return {
        ok: false,
        status: res.status,
        reason: data.reason,
        message: data.message || `Permintaan gagal (HTTP ${res.status}).`,
      };
    }
    return { ok: true, status: res.status, data };
  } catch {
    return {
      ok: false,
      status: 0,
      reason: didTimeout ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR',
      message: didTimeout
        ? 'Koneksi ke server Mitra timeout. Silakan coba lagi.'
        : 'Tidak dapat terhubung ke server Mitra. Periksa koneksi internet Anda.',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function fetchPartnerConfig(licenseCode: string) {
  const res = await postPartnerPortal<{
    ok: boolean;
    config?: PartnerConfigData;
    message?: string;
  }>(licenseCode, { action: 'get_config' });
  if (!res.ok || !res.data.config) {
    return { ok: false as const, status: res.status, reason: res.ok ? 'MISSING_CONFIG' : res.reason, message: res.ok ? 'Data konfigurasi Mitra tidak lengkap.' : res.message };
  }
  return { ok: true as const, config: res.data.config, message: res.data.message || 'Konfigurasi dimuat.' };
}

export async function savePartnerConfig(licenseCode: string, payload: SavePartnerConfigPayload) {
  const res = await postPartnerPortal<{
    ok: boolean;
    config?: PartnerConfigData;
    message?: string;
  }>(licenseCode, { action: 'save_config', ...payload });
  if (!res.ok || !res.data.config) {
    return { ok: false as const, status: res.status, reason: res.ok ? 'SAVE_FAILED' : res.reason, message: res.ok ? 'Gagal menyimpan konfigurasi Mitra.' : res.message };
  }
  return { ok: true as const, config: res.data.config, message: res.data.message || 'Konfigurasi tersimpan.' };
}

export async function rotatePartnerWebhookToken(licenseCode: string) {
  const res = await postPartnerPortal<{
    ok: boolean;
    config?: PartnerConfigData;
    message?: string;
  }>(licenseCode, { action: 'rotate_webhook_token' });
  if (!res.ok || !res.data.config) {
    return { ok: false as const, status: res.status, reason: res.ok ? 'ROTATE_FAILED' : res.reason, message: res.ok ? 'Gagal memutar ulang URL Webhook.' : res.message };
  }
  return { ok: true as const, config: res.data.config, message: res.data.message || 'URL Webhook diperbarui.' };
}

export async function fetchPartnerOrders(licenseCode: string, page = 1, pageSize = 20) {
  const res = await postPartnerPortal<{
    ok: boolean;
    orders?: PartnerOrderSummary[];
    pagination?: PartnerOrdersPagination;
    message?: string;
  }>(licenseCode, { action: 'list_orders', page, pageSize });
  if (!res.ok) {
    return { ok: false as const, status: res.status, reason: res.reason, orders: [] as PartnerOrderSummary[], message: res.message };
  }
  return {
    ok: true as const,
    orders: Array.isArray(res.data.orders) ? res.data.orders : [],
    pagination: res.data.pagination,
    message: res.data.message || 'Daftar pesanan dimuat.',
  };
}

export async function resendPartnerOrderEmail(
  licenseCode: string,
  refId: string,
  correctedEmail?: string,
  correctionReason?: string
) {
  const res = await postPartnerPortal<{
    ok: boolean;
    deliveryStatus?: string;
    order?: PartnerOrderSummary;
    message?: string;
  }>(licenseCode, {
    action: 'resend_order_email',
    refId,
    ...(correctedEmail ? { correctedEmail, correctionReason } : {}),
  });
  if (!res.ok) {
    return { ok: false as const, message: res.message, order: undefined };
  }
  return {
    ok: true as const,
    deliveryStatus: res.data.deliveryStatus,
    order: res.data.order,
    message: res.data.message || 'Email aktivasi berhasil dikirim ulang.',
  };
}

export async function exportPartnerDeliveryProof(licenseCode: string, refId: string) {
  const res = await postPartnerPortal<{
    ok: boolean;
    proof?: Record<string, unknown>;
    textContent?: string;
    message?: string;
  }>(licenseCode, { action: 'export_delivery_proof', refId });
  if (!res.ok || !res.data.textContent) {
    return { ok: false as const, message: res.ok ? 'Bukti pengiriman kosong.' : res.message };
  }
  return {
    ok: true as const,
    proof: res.data.proof,
    textContent: res.data.textContent,
    message: res.data.message || 'Bukti pengiriman siap diunduh.',
  };
}

export async function revokePartnerOrderLicense(licenseCode: string, refId: string, reason: string) {
  const res = await postPartnerPortal<{
    ok: boolean;
    orderStatus?: string;
    message?: string;
  }>(licenseCode, { action: 'revoke_order_license', refId, reason });
  if (!res.ok) {
    return { ok: false as const, message: res.message };
  }
  return { ok: true as const, orderStatus: res.data.orderStatus, message: res.data.message || 'Lisensi pelanggan dicabut.' };
}

export async function fetchPartnerAuthorizationLetter(licenseCode: string) {
  const res = await postPartnerPortal<{
    ok: boolean;
    letter?: PartnerAuthorizationLetter;
    message?: string;
  }>(licenseCode, { action: 'get_authorization_letter' });
  if (!res.ok || !res.data.letter) {
    return { ok: false as const, message: res.ok ? 'Surat otorisasi belum tersedia.' : res.message };
  }
  return { ok: true as const, letter: res.data.letter, message: 'Surat otorisasi dimuat.' };
}
