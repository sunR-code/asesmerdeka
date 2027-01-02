/**
 * Layanan Klien Frontend untuk Portal Admin Terpusat (Admin Portal & License Manager)
 * Menangani komunikasi ke serverless API (/api/admin-portal) dengan model fail-closed:
 * - Seluruh autentikasi dan aksi administratif diverifikasi eksklusif oleh server.
 * - Kegagalan jaringan, timeout, atau error 5xx tidak pernah membuka akses Admin lokal.
 */

import type {
  AdminLicenseItem,
  CreateLicensePayload,
  CustomerRenewalAuditEntry,
} from '../types/admin';
import {
  normalizeLicenseCodeInput,
  revokeLicenseToPreviewMode,
  manageLocalSchoolTeacherSeat,
} from './licenseManager';

export const STORAGE_KEY_ADMIN_SESSION_PIN = 'asesmerdeka_admin_session_pin_v1';
export const STORAGE_KEY_OFFLINE_ADMIN_LICENSES = 'asesmerdeka_offline_admin_licenses_v1';
export const STORAGE_KEY_DELETED_LICENSES = 'asesmerdeka_deleted_licenses_v1';
export const DEFAULT_ADMIN_API_TIMEOUT_MS = 12000;

export type AdminApiErrorKind =
  | 'unauthorized'
  | 'rate_limited'
  | 'service_unavailable'
  | 'timeout'
  | 'network'
  | 'request_failed';

export interface AdminRequestOptions {
  timeoutMs?: number;
}

let inMemorySessionPin = '';
const inMemoryLicensesStore: AdminLicenseItem[] = [];

function getSessionStorage(): Storage | null {
  if (typeof window !== 'undefined' && window.sessionStorage) {
    return window.sessionStorage;
  }
  if (typeof globalThis !== 'undefined' && globalThis.sessionStorage) {
    return globalThis.sessionStorage;
  }
  return null;
}

function getLocalStorage(): Storage | null {
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
    return globalThis.localStorage;
  }
  return null;
}

/**
 * Menyimpan PIN sesi Admin terautentikasi ke sessionStorage (dan in-memory fallback).
 * Saat browser/tab ditutup, sesi akan otomatis terkunci.
 */
export function saveAdminSessionPin(pin: string): void {
  const clean = (pin || '').trim();
  inMemorySessionPin = clean;
  try {
    const storage = getSessionStorage();
    if (storage) {
      storage.setItem(STORAGE_KEY_ADMIN_SESSION_PIN, clean);
    }
  } catch {
    // ignore
  }
}

/**
 * Mengambil PIN sesi Admin aktif dari sessionStorage atau in-memory fallback.
 */
export function getAdminSessionPin(): string {
  try {
    const storage = getSessionStorage();
    if (storage) {
      const stored = storage.getItem(STORAGE_KEY_ADMIN_SESSION_PIN);
      if (stored) return stored;
    }
  } catch {
    // ignore
  }
  return inMemorySessionPin;
}

/**
 * Menghapus PIN sesi Admin saat pengguna menekan tombol Kunci Portal atau logout.
 */
export function clearAdminSessionPin(): void {
  inMemorySessionPin = '';
  try {
    const storage = getSessionStorage();
    if (storage) {
      storage.removeItem(STORAGE_KEY_ADMIN_SESSION_PIN);
    }
  } catch {
    // ignore
  }
}

/**
 * Mengambil cache tampilan daftar lisensi terakhir dari localStorage.
 * Tidak pernah dipakai sebagai otoritas akses atau melewati server.
 */
export function getStoredAdminLicenses(): AdminLicenseItem[] {
  try {
    const storage = getLocalStorage();
    if (!storage) return [...inMemoryLicensesStore];
    const raw = storage.getItem(STORAGE_KEY_OFFLINE_ADMIN_LICENSES);
    if (!raw) return [...inMemoryLicensesStore];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AdminLicenseItem[]) : [];
  } catch {
    return [...inMemoryLicensesStore];
  }
}

/**
 * Menyimpan snapshot cache daftar lisensi terverifikasi server ke localStorage.
 */
export function saveStoredAdminLicenses(licenses: AdminLicenseItem[]): void {
  inMemoryLicensesStore.length = 0;
  inMemoryLicensesStore.push(...licenses);
  try {
    const storage = getLocalStorage();
    if (storage) {
      storage.setItem(STORAGE_KEY_OFFLINE_ADMIN_LICENSES, JSON.stringify(licenses));
    }
  } catch {
    // ignore
  }
}

/**
 * Menghapus cache lisensi admin lokal.
 */
export function clearStoredAdminLicenses(): void {
  inMemoryLicensesStore.length = 0;
  try {
    const storage = getLocalStorage();
    if (storage) {
      storage.removeItem(STORAGE_KEY_OFFLINE_ADMIN_LICENSES);
    }
  } catch {
    // ignore
  }
}

type PostAdminPortalResult<T> =
  | { ok: true; status: number; data: T }
  | {
      ok: false;
      status: number;
      errorKind: AdminApiErrorKind;
      rateLimited?: boolean;
      retryAfterSeconds?: number;
      message: string;
    };

/**
 * Helper terpusat untuk memanggil /api/admin-portal secara fail-closed.
 */
async function postAdminPortal<T extends { ok?: boolean; message?: string }>(
  cleanPin: string,
  body: Record<string, unknown>,
  options: AdminRequestOptions = {}
): Promise<PostAdminPortalResult<T>> {
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_ADMIN_API_TIMEOUT_MS;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let didTimeout = false;
  const timer = controller
    ? setTimeout(() => {
        didTimeout = true;
        controller.abort();
      }, timeoutMs)
    : null;

  try {
    const res = await fetch('/api/admin-portal', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-admin-pin': cleanPin,
      },
      ...(controller ? { signal: controller.signal } : {}),
      body: JSON.stringify({
        ...body,
        adminPin: cleanPin,
      }),
    });

    const data = (await res.json().catch(() => null)) as
      | (T & { retryAfterSeconds?: number; rateLimited?: boolean })
      | null;

    if (res.ok && data?.ok) {
      return { ok: true, status: res.status, data };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        status: res.status,
        errorKind: 'unauthorized',
        message: data?.message || 'Autentikasi Admin tidak valid atau tidak memiliki hak akses.',
      };
    }

    if (res.status === 429) {
      return {
        ok: false,
        status: 429,
        errorKind: 'rate_limited',
        rateLimited: true,
        retryAfterSeconds: data?.retryAfterSeconds,
        message:
          data?.message ||
          'Terlalu banyak percobaan autentikasi Admin yang gagal. Silakan tunggu beberapa saat sebelum mencoba lagi.',
      };
    }

    if (res.status >= 500) {
      return {
        ok: false,
        status: res.status,
        errorKind: 'service_unavailable',
        message: 'Layanan Admin sementara tidak tersedia. Silakan coba lagi beberapa saat lagi.',
      };
    }

    return {
      ok: false,
      status: res.status,
      errorKind: 'request_failed',
      message: data?.message || 'Permintaan layanan Admin tidak dapat diproses oleh server.',
    };
  } catch (err) {
    const isAbort = didTimeout || (err instanceof Error && err.name === 'AbortError');
    if (isAbort) {
      return {
        ok: false,
        status: 0,
        errorKind: 'timeout',
        message: 'Koneksi ke server Admin melebihi batas waktu (timeout). Silakan coba lagi.',
      };
    }
    return {
      ok: false,
      status: 0,
      errorKind: 'network',
      message:
        'Koneksi ke server Admin tidak tersedia. Silakan periksa jaringan Anda dan coba lagi.',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Verifikasi PIN Admin secara eksklusif ke server (/api/admin-portal).
 * Fail-closed: kegagalan jaringan, timeout, maupun error server tidak pernah membuka akses Admin.
 */
export async function verifyAdminSession(
  pin: string,
  options?: AdminRequestOptions
): Promise<{
  ok: boolean;
  status?: number;
  errorKind?: AdminApiErrorKind;
  rateLimited?: boolean;
  retryAfterSeconds?: number;
  message: string;
}> {
  const cleanPin = (pin || '').trim();
  if (!cleanPin) {
    return { ok: false, errorKind: 'unauthorized', message: 'PIN Admin wajib diisi.' };
  }

  const res = await postAdminPortal<{ ok: boolean; message?: string }>(
    cleanPin,
    { action: 'auth' },
    options
  );

  if (res.ok) {
    return {
      ok: true,
      status: res.status,
      message: res.data.message || 'Autentikasi Admin berhasil.',
    };
  }

  return {
    ok: false,
    status: res.status,
    errorKind: res.errorKind,
    ...(res.rateLimited ? { rateLimited: true } : {}),
    ...(res.retryAfterSeconds !== undefined ? { retryAfterSeconds: res.retryAfterSeconds } : {}),
    message: res.message,
  };
}

/**
 * Mengambil seluruh registri lisensi resmi dari server (/api/admin-portal).
 * Fail-closed: tidak mengembalikan daftar lokal jika otorisasi/koneksi server gagal.
 */
export async function fetchAdminLicenses(
  pin: string,
  options?: AdminRequestOptions
): Promise<{
  ok: boolean;
  licenses: AdminLicenseItem[];
  errorKind?: AdminApiErrorKind;
  message?: string;
}> {
  const cleanPin = (pin || '').trim();
  if (!cleanPin) {
    return { ok: false, licenses: [], errorKind: 'unauthorized', message: 'PIN Admin wajib diisi.' };
  }

  const res = await postAdminPortal<{ ok: boolean; licenses?: AdminLicenseItem[]; message?: string }>(
    cleanPin,
    { action: 'list_licenses' },
    options
  );

  if (res.ok && Array.isArray(res.data.licenses)) {
    saveStoredAdminLicenses(res.data.licenses);
    return {
      ok: true,
      licenses: res.data.licenses,
      message: 'Daftar lisensi berhasil dimuat.',
    };
  }

  if (res.ok) {
    return {
      ok: false,
      licenses: [],
      errorKind: 'request_failed',
      message: 'Format data registri lisensi dari server tidak valid.',
    };
  }

  return {
    ok: false,
    licenses: [],
    errorKind: res.errorKind,
    message: res.message,
  };
}

/**
 * Membuat satu atau batch lisensi baru melalui otoritas server (/api/admin-portal).
 */
export async function createAdminLicense(
  pin: string,
  payload: CreateLicensePayload,
  options?: AdminRequestOptions
): Promise<{
  ok: boolean;
  created: AdminLicenseItem[];
  idempotentReplay?: boolean;
  errorKind?: AdminApiErrorKind;
  message?: string;
}> {
  const cleanPin = (pin || '').trim();
  if (!cleanPin) {
    return { ok: false, created: [], errorKind: 'unauthorized', message: 'PIN Admin wajib diisi.' };
  }

  const planType = payload.planType || 'regular_annual';
  const label = (payload.label || '').trim() || 'Umum';
  const count = Math.max(1, Math.min(100, Number(payload.count) || 1));
  const customMaxSeats =
    payload.customMaxSeats && payload.customMaxSeats > 0
      ? Math.round(payload.customMaxSeats)
      : undefined;

  const res = await postAdminPortal<{
    ok: boolean;
    created?: AdminLicenseItem[];
    idempotentReplay?: boolean;
    message?: string;
  }>(
    cleanPin,
    {
      action: 'create_license',
      planType,
      label,
      count,
      customMaxSeats,
      ...(payload.expiresAt ? { expiresAt: payload.expiresAt } : {}),
      ...(payload.paymentRef ? { paymentRef: payload.paymentRef } : {}),
      ...(payload.verificationNote ? { verificationNote: payload.verificationNote } : {}),
      ...(payload.resellerId ? { resellerId: payload.resellerId } : {}),
      ...(payload.resellerCode ? { resellerCode: payload.resellerCode } : {}),
    },
    options
  );

  if (res.ok && Array.isArray(res.data.created)) {
    const existing = getStoredAdminLicenses();
    const updated = [
      ...res.data.created,
      ...existing.filter((e) => !res.data.created!.some((c) => c.code === e.code)),
    ];
    saveStoredAdminLicenses(updated);
    return {
      ok: true,
      created: res.data.created,
      ...(res.data.idempotentReplay ? { idempotentReplay: true } : {}),
      message: res.data.message || 'Lisensi berhasil dibuat.',
    };
  }

  if (res.ok) {
    return {
      ok: false,
      created: [],
      errorKind: 'request_failed',
      message: 'Server gagal mengembalikan daftar lisensi yang dibuat.',
    };
  }

  return {
    ok: false,
    created: [],
    errorKind: res.errorKind,
    message: res.message,
  };
}

function resetLocalLicenseSeats(cleanCode: string): void {
  const list = getStoredAdminLicenses();
  const item = list.find((l) => l.code === cleanCode);
  if (item) {
    item.devices = [];
    item.usedSeats = 0;
    item.status = 'belum_aktif';
    item.updatedAt = new Date().toISOString();
    saveStoredAdminLicenses(list);
  }

  try {
    const storage = getLocalStorage();
    if (storage) {
      const rawSeats = storage.getItem('asesmerdeka_license_seats_v1');
      if (rawSeats) {
        const parsed = JSON.parse(rawSeats);
        if (parsed && typeof parsed === 'object' && parsed[cleanCode]) {
          delete parsed[cleanCode];
          storage.setItem('asesmerdeka_license_seats_v1', JSON.stringify(parsed));
        }
      }
    }
  } catch {
    // ignore
  }
}

function maybeRevokeActiveLocalLicense(cleanCode: string, reason: 'unbound' | 'revoked'): void {
  try {
    const storage = getLocalStorage();
    const rawQuota = storage?.getItem('asesmerdeka_user_quota');
    if (rawQuota) {
      const quota = JSON.parse(rawQuota);
      if (normalizeLicenseCodeInput(quota?.licenseKey || '') === cleanCode) {
        revokeLicenseToPreviewMode({ reason, licenseKey: cleanCode });
      }
    }
  } catch {
    // ignore
  }
}

/**
 * Me-reset perangkat terkunci pada suatu kode lisensi melalui otoritas server.
 */
export async function resetAdminLicenseSeats(
  pin: string,
  code: string,
  options?: AdminRequestOptions
): Promise<{ ok: boolean; errorKind?: AdminApiErrorKind; message: string }> {
  const cleanPin = (pin || '').trim();
  const cleanCode = normalizeLicenseCodeInput(code);

  if (!cleanPin) {
    return { ok: false, errorKind: 'unauthorized', message: 'PIN Admin wajib diisi.' };
  }
  if (!cleanCode) {
    return { ok: false, errorKind: 'request_failed', message: 'Kode lisensi wajib diisi.' };
  }

  const res = await postAdminPortal<{ ok: boolean; message?: string }>(
    cleanPin,
    {
      action: 'reset_license_seats',
      licenseCode: cleanCode,
    },
    options
  );

  if (res.ok) {
    maybeRevokeActiveLocalLicense(cleanCode, 'unbound');
    resetLocalLicenseSeats(cleanCode);
    return {
      ok: true,
      message: res.data.message || 'Kunci perangkat berhasil di-reset.',
    };
  }

  return {
    ok: false,
    errorKind: res.errorKind,
    message: res.message,
  };
}

function deleteLocalLicenseCache(cleanCode: string): void {
  const list = getStoredAdminLicenses();
  const next = list.filter((l) => l.code !== cleanCode);
  saveStoredAdminLicenses(next);

  try {
    const storage = getLocalStorage();
    if (storage) {
      const rawSeats = storage.getItem('asesmerdeka_license_seats_v1');
      if (rawSeats) {
        const parsed = JSON.parse(rawSeats);
        if (parsed && typeof parsed === 'object' && parsed[cleanCode]) {
          delete parsed[cleanCode];
          storage.setItem('asesmerdeka_license_seats_v1', JSON.stringify(parsed));
        }
      }
    }
  } catch {
    // ignore
  }
}

/**
 * Mencabut / menghapus kode lisensi dari registri melalui otoritas server.
 */
export async function deleteAdminLicense(
  pin: string,
  code: string,
  options?: AdminRequestOptions
): Promise<{ ok: boolean; errorKind?: AdminApiErrorKind; message: string }> {
  const cleanPin = (pin || '').trim();
  const cleanCode = normalizeLicenseCodeInput(code);

  if (!cleanPin) {
    return { ok: false, errorKind: 'unauthorized', message: 'PIN Admin wajib diisi.' };
  }
  if (!cleanCode) {
    return { ok: false, errorKind: 'request_failed', message: 'Kode lisensi wajib diisi.' };
  }

  const res = await postAdminPortal<{ ok: boolean; message?: string }>(
    cleanPin,
    {
      action: 'delete_license',
      licenseCode: cleanCode,
    },
    options
  );

  if (res.ok) {
    maybeRevokeActiveLocalLicense(cleanCode, 'revoked');
    deleteLocalLicenseCache(cleanCode);
    return {
      ok: true,
      message: res.data.message || 'Lisensi berhasil dihapus.',
    };
  }

  return {
    ok: false,
    errorKind: res.errorKind,
    message: res.message,
  };
}

/**
 * Mengelola kursi guru pada Lisensi Kolektif Sekolah melalui otoritas server.
 */
export async function manageSchoolTeacherSeatAdmin(
  pin: string,
  code: string,
  teacherKey: string,
  seatAction: 'disable' | 'enable' | 'reset_devices',
  options?: AdminRequestOptions
): Promise<{
  ok: boolean;
  usedSeats?: number;
  maxSeats?: number;
  errorKind?: AdminApiErrorKind;
  message: string;
}> {
  const cleanPin = (pin || '').trim();
  const cleanCode = normalizeLicenseCodeInput(code);
  const cleanTeacher = (teacherKey || '').trim();

  if (!cleanPin) {
    return { ok: false, errorKind: 'unauthorized', message: 'PIN Admin wajib diisi.' };
  }
  if (!cleanCode || !cleanTeacher) {
    return {
      ok: false,
      errorKind: 'request_failed',
      message: 'Kode lisensi dan identitas guru wajib diisi.',
    };
  }

  const serverAction =
    seatAction === 'disable'
      ? 'disable_teacher_seat'
      : seatAction === 'enable'
      ? 'enable_teacher_seat'
      : 'reset_teacher_devices';

  const res = await postAdminPortal<{
    ok: boolean;
    usedSeats?: number;
    maxSeats?: number;
    message?: string;
  }>(
    cleanPin,
    {
      action: serverAction,
      licenseCode: cleanCode,
      teacherKey: cleanTeacher,
    },
    options
  );

  if (res.ok) {
    manageLocalSchoolTeacherSeat(cleanCode, cleanTeacher, seatAction);
    return {
      ok: true,
      usedSeats: res.data.usedSeats,
      maxSeats: res.data.maxSeats,
      message: res.data.message || 'Status kursi guru berhasil diperbarui.',
    };
  }

  return {
    ok: false,
    errorKind: res.errorKind,
    message: res.message,
  };
}

/**
 * Memperpanjang masa aktif lisensi melalui otoritas server.
 */
export interface RenewDirectLicensePayload {
  renewalRef: string;
  reason: string;
  customerRef?: string;
  adminActor?: string;
}

export async function renewAdminLicense(
  pin: string,
  code: string,
  expiresAtOrPayload?: string | RenewDirectLicensePayload,
  options?: AdminRequestOptions
): Promise<{
  ok: boolean;
  idempotentReplay?: boolean;
  expiresAt?: string;
  previousExpiresAt?: string | null;
  newExpiresAt?: string;
  renewalRef?: string;
  renewedAt?: string;
  renewalHistory?: CustomerRenewalAuditEntry[];
  conflict?: boolean;
  errorKind?: AdminApiErrorKind;
  message: string;
}> {
  const cleanPin = (pin || '').trim();
  const cleanCode = normalizeLicenseCodeInput(code);
  if (!cleanPin) {
    return { ok: false, errorKind: 'unauthorized', message: 'PIN Admin wajib diisi.' };
  }
  if (!cleanCode) {
    return { ok: false, errorKind: 'request_failed', message: 'Kode lisensi wajib diisi.' };
  }

  const isPayloadObject =
    typeof expiresAtOrPayload === 'object' && expiresAtOrPayload !== null;
  const legacyExpiresAt =
    typeof expiresAtOrPayload === 'string' && expiresAtOrPayload.trim()
      ? expiresAtOrPayload.trim()
      : undefined;

  const requestBody = isPayloadObject
    ? {
        action: 'renew_license',
        licenseCode: cleanCode,
        renewalRef: String(expiresAtOrPayload.renewalRef || '').trim(),
        reason: String(expiresAtOrPayload.reason || '').trim(),
        ...(expiresAtOrPayload.customerRef
          ? { customerRef: String(expiresAtOrPayload.customerRef).trim() }
          : {}),
        ...(expiresAtOrPayload.adminActor
          ? { adminActor: String(expiresAtOrPayload.adminActor).trim() }
          : {}),
      }
    : {
        action: 'renew_license',
        licenseCode: cleanCode,
        ...(legacyExpiresAt ? { expiresAt: legacyExpiresAt } : {}),
      };

  const res = await postAdminPortal<{
    ok: boolean;
    idempotentReplay?: boolean;
    expiresAt?: string;
    previousExpiresAt?: string | null;
    newExpiresAt?: string;
    renewalRef?: string;
    renewedAt?: string;
    renewalHistory?: CustomerRenewalAuditEntry[];
    conflict?: boolean;
    message?: string;
  }>(cleanPin, requestBody, options);

  if (res.ok) {
    const resolvedExpiresAt = res.data.newExpiresAt || res.data.expiresAt || legacyExpiresAt;
    const list = getStoredAdminLicenses();
    const item = list.find((l) => l.code === cleanCode);
    if (item && resolvedExpiresAt) {
      item.expiresAt = resolvedExpiresAt;
      item.renewedAt = res.data.renewedAt || new Date().toISOString();
      item.lifecycleState = item.usedSeats > 0 ? 'active' : 'paid';
      if (Array.isArray(res.data.renewalHistory)) {
        item.renewalHistory = res.data.renewalHistory;
      }
      saveStoredAdminLicenses(list);
    }
    return {
      ok: true,
      idempotentReplay: Boolean(res.data.idempotentReplay),
      expiresAt: resolvedExpiresAt,
      previousExpiresAt: res.data.previousExpiresAt ?? null,
      newExpiresAt: res.data.newExpiresAt || resolvedExpiresAt,
      renewalRef: res.data.renewalRef,
      renewedAt: res.data.renewedAt,
      renewalHistory: res.data.renewalHistory,
      message: res.data.message || 'Masa berlaku lisensi berhasil diperpanjang.',
    };
  }

  return {
    ok: false,
    conflict: res.status === 409,
    errorKind: res.errorKind,
    message: res.message,
  };
}

/**
 * Mengaktifkan hak reseller (Rp999.000 satu kali) secara idempoten berdasarkan referensi pembayaran terverifikasi.
 */
export async function activateResellerAdmin(
  pin: string,
  payload: {
    label: string;
    paymentRef: string;
    verificationNote?: string;
    verifiedAmount?: number;
    customMaxSeats?: number;
  },
  options?: AdminRequestOptions
): Promise<{
  ok: boolean;
  idempotentReplay?: boolean;
  reseller?: AdminLicenseItem;
  created: AdminLicenseItem[];
  errorKind?: AdminApiErrorKind;
  message: string;
}> {
  const cleanPin = (pin || '').trim();
  if (!cleanPin) {
    return { ok: false, created: [], errorKind: 'unauthorized', message: 'PIN Admin wajib diisi.' };
  }
  const res = await postAdminPortal<{
    ok: boolean;
    idempotentReplay?: boolean;
    reseller?: AdminLicenseItem;
    created?: AdminLicenseItem[];
    message?: string;
  }>(
    cleanPin,
    {
      action: 'activate_reseller',
      label: (payload.label || '').trim() || 'Mitra Reseller',
      paymentRef: (payload.paymentRef || '').trim(),
      ...(payload.verificationNote ? { verificationNote: payload.verificationNote } : {}),
      ...(payload.verifiedAmount !== undefined ? { verifiedAmount: payload.verifiedAmount } : {}),
      ...(payload.customMaxSeats ? { customMaxSeats: payload.customMaxSeats } : {}),
    },
    options
  );

  if (res.ok && Array.isArray(res.data.created)) {
    return {
      ok: true,
      idempotentReplay: Boolean(res.data.idempotentReplay),
      reseller: res.data.reseller || res.data.created[0],
      created: res.data.created,
      message: res.data.message || 'Hak Reseller berhasil diaktifkan.',
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      created: [],
      errorKind: res.errorKind,
      message: res.message,
    };
  }

  return {
    ok: false,
    created: [],
    errorKind: 'request_failed',
    message: res.data.message || 'Gagal mengaktifkan hak reseller.',
  };
}
export async function provisionResellerCustomerAdmin(
  pin: string,
  payload: {
    resellerCode?: string;
    resellerId?: string;
    label: string;
    count?: number;
    expiresAt?: string;
  },
  options?: AdminRequestOptions
): Promise<{
  ok: boolean;
  created: AdminLicenseItem[];
  errorKind?: AdminApiErrorKind;
  message: string;
}> {
  const cleanPin = (pin || '').trim();
  if (!cleanPin) {
    return { ok: false, created: [], errorKind: 'unauthorized', message: 'PIN Admin wajib diisi.' };
  }

  const res = await postAdminPortal<{
    ok: boolean;
    created?: AdminLicenseItem[];
    message?: string;
  }>(
    cleanPin,
    {
      action: 'provision_reseller_customer',
      resellerCode: payload.resellerCode,
      resellerId: payload.resellerId,
      label: (payload.label || '').trim() || 'Pelanggan Reseller',
      count: Math.max(1, Math.min(100, Number(payload.count) || 1)),
      ...(payload.expiresAt ? { expiresAt: payload.expiresAt } : {}),
    },
    options
  );

  if (res.ok && Array.isArray(res.data.created)) {
    return {
      ok: true,
      created: res.data.created,
      message: res.data.message || 'Lisensi pelanggan reseller berhasil diterbitkan.',
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      created: [],
      errorKind: res.errorKind,
      message: res.message,
    };
  }

  return {
    ok: false,
    created: [],
    errorKind: 'request_failed',
    message: res.data.message || 'Gagal menerbitkan lisensi pelanggan reseller.',
  };
}

/**
 * Menangguhkan akun reseller berdasarkan kebijakan resmi dengan alasan & jejak audit wajib.
 * Tidak menonaktifkan atau menghapus lisensi pelanggan reseller yang sudah terbit.
 */
export async function suspendResellerAdmin(
  pin: string,
  licenseCode: string,
  reason: string,
  options?: AdminRequestOptions
): Promise<{ ok: boolean; errorKind?: AdminApiErrorKind; message: string }> {
  const cleanPin = (pin || '').trim();
  const cleanCode = normalizeLicenseCodeInput(licenseCode);
  const cleanReason = (reason || '').trim();
  if (!cleanPin) {
    return { ok: false, errorKind: 'unauthorized', message: 'PIN Admin wajib diisi.' };
  }
  if (!cleanCode) {
    return { ok: false, errorKind: 'request_failed', message: 'Kode lisensi wajib diisi.' };
  }
  if (cleanReason.length < 5) {
    return {
      ok: false,
      errorKind: 'request_failed',
      message: 'Alasan penangguhan reseller wajib diisi (minimal 5 karakter).',
    };
  }

  const res = await postAdminPortal<{ ok: boolean; message?: string }>(
    cleanPin,
    {
      action: 'suspend_reseller',
      licenseCode: cleanCode,
      reason: cleanReason,
    },
    options
  );

  return {
    ok: res.ok,
    ...(res.ok ? {} : { errorKind: res.errorKind }),
    message: res.ok ? res.data.message || 'Akun reseller ditangguhkan.' : res.message,
  };
}

/**
 * Mengaktifkan kembali akun reseller yang ditangguhkan dengan catatan alasan audit.
 */
export async function reactivateResellerAdmin(
  pin: string,
  licenseCode: string,
  reason: string,
  options?: AdminRequestOptions
): Promise<{ ok: boolean; errorKind?: AdminApiErrorKind; message: string }> {
  const cleanPin = (pin || '').trim();
  const cleanCode = normalizeLicenseCodeInput(licenseCode);
  const cleanReason = (reason || '').trim();
  if (!cleanPin) {
    return { ok: false, errorKind: 'unauthorized', message: 'PIN Admin wajib diisi.' };
  }
  if (!cleanCode) {
    return { ok: false, errorKind: 'request_failed', message: 'Kode lisensi wajib diisi.' };
  }
  if (cleanReason.length < 3) {
    return {
      ok: false,
      errorKind: 'request_failed',
      message: 'Alasan pengaktifan kembali wajib diisi (minimal 3 karakter).',
    };
  }

  const res = await postAdminPortal<{ ok: boolean; message?: string }>(
    cleanPin,
    {
      action: 'reactivate_reseller',
      licenseCode: cleanCode,
      reason: cleanReason,
    },
    options
  );

  return {
    ok: res.ok,
    ...(res.ok ? {} : { errorKind: res.errorKind }),
    message: res.ok ? res.data.message || 'Akun reseller diaktifkan kembali.' : res.message,
  };
}

/**
 * Memperpanjang akses pelanggan reseller (365 hari, Rp0 biaya ke reseller/platform) melalui otoritas Admin & waktu server.
 * newExpiresAt selalu dihitung = serverRenewalTimestamp + 365 hari (baik sebelum, tepat pada, maupun setelah kedaluwarsa).
 */
export async function renewResellerCustomerAdmin(
  pin: string,
  payload: {
    licenseCode: string;
    renewalRef: string;
    reason: string;
    resellerId?: string;
    resellerCode?: string;
    customerRef?: string;
    adminActor?: string;
  },
  options?: AdminRequestOptions
): Promise<{
  ok: boolean;
  idempotentReplay?: boolean;
  conflict?: boolean;
  expiresAt?: string;
  previousExpiresAt?: string | null;
  renewalMode?: 'before_expiry' | 'after_expiry';
  renewal?: CustomerRenewalAuditEntry;
  errorKind?: AdminApiErrorKind;
  message: string;
}> {
  const cleanPin = (pin || '').trim();
  const cleanCode = normalizeLicenseCodeInput(payload.licenseCode);
  const cleanRenewalRef = (payload.renewalRef || '').trim().toUpperCase();
  const cleanReason = (payload.reason || '').trim();

  if (!cleanPin) {
    return { ok: false, errorKind: 'unauthorized', message: 'PIN Admin wajib diisi.' };
  }
  if (!cleanCode) {
    return { ok: false, errorKind: 'request_failed', message: 'Kode lisensi pelanggan wajib diisi.' };
  }
  if (!cleanRenewalRef) {
    return {
      ok: false,
      errorKind: 'request_failed',
      message: 'Referensi perpanjangan (renewalRef) wajib diisi.',
    };
  }
  if (cleanReason.length < 3) {
    return {
      ok: false,
      errorKind: 'request_failed',
      message: 'Alasan audit perpanjangan wajib diisi (minimal 3 karakter).',
    };
  }

  const res = await postAdminPortal<{
    ok: boolean;
    idempotentReplay?: boolean;
    conflict?: boolean;
    expiresAt?: string;
    previousExpiresAt?: string | null;
    renewalMode?: 'before_expiry' | 'after_expiry';
    renewal?: CustomerRenewalAuditEntry;
    renewalHistory?: CustomerRenewalAuditEntry[];
    message?: string;
  }>(
    cleanPin,
    {
      action: 'renew_reseller_customer',
      licenseCode: cleanCode,
      renewalRef: cleanRenewalRef,
      reason: cleanReason,
      ...(payload.resellerId ? { resellerId: payload.resellerId.trim().toUpperCase() } : {}),
      ...(payload.resellerCode
        ? { resellerCode: normalizeLicenseCodeInput(payload.resellerCode) }
        : {}),
      ...(payload.customerRef ? { customerRef: payload.customerRef.trim() } : {}),
      ...(payload.adminActor ? { adminActor: payload.adminActor.trim() } : {}),
    },
    options
  );

  if (!res.ok) {
    return {
      ok: false,
      errorKind: res.errorKind,
      message: res.message,
    };
  }

  if (res.data.expiresAt) {
    const list = getStoredAdminLicenses();
    const item = list.find((l) => l.code === cleanCode);
    if (item) {
      item.expiresAt = res.data.expiresAt;
      item.renewedAt = res.data.renewal?.renewedAt || new Date().toISOString();
      item.lifecycleState = item.usedSeats > 0 ? 'active' : 'paid';
      if (Array.isArray(res.data.renewalHistory)) {
        item.renewalHistory = res.data.renewalHistory;
      }
      saveStoredAdminLicenses(list);
    }
  }

  return {
    ok: true,
    idempotentReplay: Boolean(res.data.idempotentReplay),
    expiresAt: res.data.expiresAt,
    previousExpiresAt: res.data.previousExpiresAt,
    renewalMode: res.data.renewalMode,
    renewal: res.data.renewal,
    message: res.data.message || 'Masa aktif pelanggan reseller berhasil diperpanjang 365 hari.',
  };
}

export interface AdminLicensesPagination {
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  hasMore: boolean;
}

export interface AdminPaginatedLicensesResult {
  ok: boolean;
  licenses: AdminLicenseItem[];
  pagination?: AdminLicensesPagination;
  errorKind?: AdminApiErrorKind;
  message: string;
}

export interface AdminRegistryMigrationReport {
  ok: boolean;
  configured?: boolean;
  dryRun?: boolean;
  mutated?: boolean;
  legacyCount?: number;
  alreadyInV2Count?: number;
  toMigrateCount?: number;
  migratedCount?: number;
  skippedCorruptCount?: number;
  resellerIndexedCount?: number;
  evaluatedAt?: string;
  errorKind?: AdminApiErrorKind;
  message: string;
}

export interface AdminBackfillDiffSummary {
  totalScanned: number;
  l1ExemptCount: number;
  l2MappableCount: number;
  l2ReviewCount: number;
  l3SchoolAuditCount: number;
  l4LegacyPinCount: number;
  l4UntrackedOrphanCount: number;
  sharedCurriculumExcludedCount: number;
}

export interface AdminBackfillDiffResult {
  ok: boolean;
  readOnly?: boolean;
  dryRun?: boolean;
  mutated?: boolean;
  evaluatedAt?: string;
  summary?: AdminBackfillDiffSummary;
  errorsCount: number;
  errorKind?: AdminApiErrorKind;
  message: string;
}

export interface AdminCleanupJournalSummary {
  maskedCode: string;
  customerId?: string;
  workspaceGeneration?: number;
  state: string;
  runId: string | null;
  startedAt: string | null;
  chunkCount?: number;
  baseKeyCount?: number;
}

export interface AdminCleanupJournalsResult {
  ok: boolean;
  journals: AdminCleanupJournalSummary[];
  errorKind?: AdminApiErrorKind;
  message: string;
}

export interface AdminResumeCleanupResult {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  resumedCount?: number;
  completedCount?: number;
  remainingCount?: number;
  errorKind?: AdminApiErrorKind;
  message: string;
}

/**
 * Mengambil daftar lisensi secara terpaginasi melalui endpoint server /api/admin-portal.
 */
export async function fetchAdminLicensesPaginated(
  pin: string,
  params: { page?: number; pageSize?: number; resellerOwnerId?: string } = {},
  options?: AdminRequestOptions
): Promise<AdminPaginatedLicensesResult> {
  const cleanPin = (pin || '').trim();
  if (!cleanPin) {
    return {
      ok: false,
      licenses: [],
      errorKind: 'unauthorized',
      message: 'PIN Admin wajib diisi.',
    };
  }

  const page = Math.max(1, Math.floor(Number(params.page) || 1));
  const pageSize = Math.min(Math.max(1, Math.floor(Number(params.pageSize) || 5)), 200);
  const res = await postAdminPortal<{
    ok: boolean;
    licenses?: AdminLicenseItem[];
    pagination?: AdminLicensesPagination;
    message?: string;
  }>(
    cleanPin,
    {
      action: 'list_licenses',
      page,
      pageSize,
      ...(params.resellerOwnerId ? { resellerOwnerId: params.resellerOwnerId.trim().toUpperCase() } : {}),
    },
    options
  );

  if (!res.ok) {
    return {
      ok: false,
      licenses: [],
      errorKind: res.errorKind,
      message: res.message,
    };
  }

  return {
    ok: true,
    licenses: Array.isArray(res.data.licenses) ? res.data.licenses : [],
    pagination: res.data.pagination,
    message: res.data.message || 'Daftar lisensi terpaginasi berhasil dimuat.',
  };
}

/**
 * Menjalankan dry-run atau penerapan migrasi non-destruktif Legacy V1 -> Partitioned Registry V2.
 */
export async function migrateLicenseRegistryV2(
  pin: string,
  dryRun = true,
  batchLimit?: number,
  options?: AdminRequestOptions
): Promise<AdminRegistryMigrationReport> {
  const cleanPin = (pin || '').trim();
  if (!cleanPin) {
    return {
      ok: false,
      errorKind: 'unauthorized',
      message: 'PIN Admin wajib diisi.',
    };
  }

  const res = await postAdminPortal<{
    ok: boolean;
    configured?: boolean;
    dryRun?: boolean;
    mutated?: boolean;
    legacyCount?: number;
    alreadyInV2Count?: number;
    toMigrateCount?: number;
    migratedCount?: number;
    skippedCorruptCount?: number;
    resellerIndexedCount?: number;
    evaluatedAt?: string;
    message?: string;
  }>(
    cleanPin,
    {
      action: 'migrate_license_registry_v2',
      dryRun: Boolean(dryRun),
      ...(batchLimit ? { batchLimit } : {}),
    },
    options
  );

  if (!res.ok) {
    return {
      ok: false,
      errorKind: res.errorKind,
      message: res.message,
    };
  }

  return {
    ok: true,
    configured: res.data.configured,
    dryRun: res.data.dryRun,
    mutated: res.data.mutated,
    legacyCount: res.data.legacyCount,
    alreadyInV2Count: res.data.alreadyInV2Count,
    toMigrateCount: res.data.toMigrateCount,
    migratedCount: res.data.migratedCount,
    skippedCorruptCount: res.data.skippedCorruptCount,
    resellerIndexedCount: res.data.resellerIndexedCount,
    evaluatedAt: res.data.evaluatedAt,
    message:
      res.data.message ||
      (dryRun
        ? 'Simulasi (dry-run) migrasi Registry V2 selesai.'
        : 'Penerapan migrasi Registry V2 selesai.'),
  };
}

/**
 * Menjalankan analisis backfill diff L1–L4 secara read-only pada Redis.
 */
export async function runWorkspaceRetentionBackfillDiff(
  pin: string,
  params: { maxScanLimit?: number; maxScanIterations?: number } = {},
  options?: AdminRequestOptions
): Promise<AdminBackfillDiffResult> {
  const cleanPin = (pin || '').trim();
  if (!cleanPin) {
    return {
      ok: false,
      errorsCount: 0,
      errorKind: 'unauthorized',
      message: 'PIN Admin wajib diisi.',
    };
  }

  const res = await postAdminPortal<{
    ok: boolean;
    readOnly?: boolean;
    dryRun?: boolean;
    mutated?: boolean;
    evaluatedAt?: string;
    summary?: AdminBackfillDiffSummary;
    errors?: unknown[];
    message?: string;
  }>(
    cleanPin,
    {
      action: 'run_workspace_retention_backfill_diff',
      ...(params.maxScanLimit ? { maxScanLimit: params.maxScanLimit } : {}),
      ...(params.maxScanIterations ? { maxScanIterations: params.maxScanIterations } : {}),
    },
    options
  );

  if (!res.ok) {
    return {
      ok: false,
      errorsCount: 0,
      errorKind: res.errorKind,
      message: res.message,
    };
  }

  return {
    ok: true,
    readOnly: res.data.readOnly,
    dryRun: res.data.dryRun,
    mutated: res.data.mutated,
    evaluatedAt: res.data.evaluatedAt,
    summary: res.data.summary,
    errorsCount: Array.isArray(res.data.errors) ? res.data.errors.length : 0,
    message: res.data.message || 'Analisis Backfill Diff L1–L4 (read-only) selesai.',
  };
}

/**
 * Membaca daftar jurnal pembersihan workspace yang masih berstatus in_progress.
 */
export async function listCleanupJournals(
  pin: string,
  options?: AdminRequestOptions
): Promise<AdminCleanupJournalsResult> {
  const cleanPin = (pin || '').trim();
  if (!cleanPin) {
    return {
      ok: false,
      journals: [],
      errorKind: 'unauthorized',
      message: 'PIN Admin wajib diisi.',
    };
  }

  const res = await postAdminPortal<{
    ok: boolean;
    journals?: AdminCleanupJournalSummary[];
    message?: string;
  }>(cleanPin, { action: 'list_cleanup_journals' }, options);

  if (!res.ok) {
    return {
      ok: false,
      journals: [],
      errorKind: res.errorKind,
      message: res.message,
    };
  }

  return {
    ok: true,
    journals: Array.isArray(res.data.journals) ? res.data.journals : [],
    message: res.data.message || 'Daftar jurnal cleanup berhasil dimuat.',
  };
}

/**
 * Memeriksa/melanjutkan jurnal cleanup tertunda (patuh terhadap kill-switch WORKSPACE_CLEANUP_ENABLED).
 */
export async function resumeWorkspaceCleanupJournal(
  pin: string,
  batchLimit?: number,
  options?: AdminRequestOptions
): Promise<AdminResumeCleanupResult> {
  const cleanPin = (pin || '').trim();
  if (!cleanPin) {
    return {
      ok: false,
      errorKind: 'unauthorized',
      message: 'PIN Admin wajib diisi.',
    };
  }

  const res = await postAdminPortal<{
    ok: boolean;
    skipped?: boolean;
    reason?: string;
    resumedCount?: number;
    completedCount?: number;
    remainingCount?: number;
    message?: string;
  }>(
    cleanPin,
    {
      action: 'resume_workspace_cleanup_journal',
      ...(batchLimit ? { batchLimit } : {}),
    },
    options
  );

  if (!res.ok) {
    return {
      ok: false,
      errorKind: res.errorKind,
      message: res.message,
    };
  }

  return {
    ok: true,
    skipped: res.data.skipped,
    reason: res.data.reason,
    resumedCount: res.data.resumedCount,
    completedCount: res.data.completedCount,
    remainingCount: res.data.remainingCount,
    message:
      res.data.message ||
      (res.data.skipped
        ? `Resume cleanup dilewati dengan aman (${res.data.reason || 'DISABLED'}).`
        : 'Pemeriksaan resume cleanup selesai.'),
  };
}
