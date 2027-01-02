import type { UserQuota } from '../types/assessment';
import {
  activateLicense,
  getCloudSeatTrackerUrl,
  verifyAndClaimSeatOnline,
  verifyLicenseOnline,
} from './licenseManager';
import {
  isSchoolCollectiveLicenseCode,
  pullWorkspaceFromCloud,
  pushWorkspaceToCloud,
  saveTeacherSyncPin,
} from './cloudSyncManager';
import {
  isAdminShortcutInput,
  triggerAdminPortalShortcut,
} from './adminPortalRouting';

export interface LicenseActivationFlowParams {
  licenseCode: string;
  teacherPin?: string;
  deviceId: string;
  onAdminShortcut?: () => void;
}

export interface LicenseActivationFlowResult {
  ok: boolean;
  handledAsAdminShortcut?: boolean;
  quota?: UserQuota;
  restoredFromCloud?: boolean;
  pinReverificationRequired?: boolean;
  requiresPinInput?: boolean;
  conflict?: boolean;
  cloudConfigured?: boolean;
  revision?: number;
  isError: boolean;
  statusText: string;
}

/**
 * Pipeline aktivasi lisensi terpusat (server-authoritative) yang digunakan oleh
 * halaman Login Gate awal maupun form Ganti Kode di dalam LicenseModal.
 */
export async function executeLicenseActivationFlow(
  params: LicenseActivationFlowParams
): Promise<LicenseActivationFlowResult> {
  const trimmed = String(params.licenseCode || '').trim();
  if (!trimmed) {
    return {
      ok: false,
      isError: true,
      statusText: 'Masukkan kode lisensi Anda terlebih dahulu.',
    };
  }

  // Pintasan Admin: arahkan ke Dedicated Admin Portal (Lock Screen)
  if (isAdminShortcutInput(trimmed)) {
    triggerAdminPortalShortcut(params.onAdminShortcut || (() => {}));
    return {
      ok: true,
      handledAsAdminShortcut: true,
      isError: false,
      statusText: '',
    };
  }

  const isSchoolLicenseKey = isSchoolCollectiveLicenseCode(trimmed);
  const cleanTeacherPin = String(params.teacherPin || '').trim();
  if (isSchoolLicenseKey && cleanTeacherPin.length < 2) {
    return {
      ok: false,
      isError: true,
      statusText:
        'Lisensi Kolektif Sekolah (25 Guru) mewajibkan Nama Singkat / PIN Pribadi Guru minimal 2 karakter agar kursi (maks. 2 perangkat per guru) tidak bentrok dengan guru lain.',
    };
  }

  // 1. Verifikasi kode lisensi ke server Registry AsesMerdeka & klaim seat
  const licenseVerify = await verifyLicenseOnline(
    trimmed,
    params.deviceId,
    isSchoolLicenseKey ? cleanTeacherPin : undefined
  );
  if (!licenseVerify.valid) {
    return {
      ok: false,
      isError: true,
      statusText:
        licenseVerify.message ||
        'Kode lisensi tidak valid. Pastikan Anda memasukkan kode lisensi resmi dari Admin AsesMerdeka.',
    };
  }

  // 2. Jika Cloud Seat Tracker URL diaktifkan, verifikasi kuota kursi perangkat lintas internet terlebih dahulu
  if (getCloudSeatTrackerUrl()) {
    const onlineCheck = await verifyAndClaimSeatOnline(trimmed, params.deviceId);
    if (!onlineCheck.allowed) {
      return {
        ok: false,
        isError: true,
        statusText:
          onlineCheck.message ||
          `Aktivasi Ditolak! Kode lisensi ini sudah mencapai batas maksimal perangkat (${onlineCheck.usedSeats}/${onlineCheck.maxSeats}).`,
      };
    }
  }

  const res = activateLicense(trimmed, {
    teacherPin: isSchoolLicenseKey ? cleanTeacherPin : undefined,
    expiresAt: licenseVerify.expiresAt,
    tier: licenseVerify.tier,
    entitlementType: licenseVerify.entitlementType,
    resellerRights: licenseVerify.resellerRights,
    resellerId: licenseVerify.resellerId,
    resellerStatus: licenseVerify.resellerStatus,
    resellerOwnerId: licenseVerify.resellerOwnerId,
  });

  if (!res.success) {
    return {
      ok: false,
      isError: true,
      statusText: res.message,
    };
  }

  if (cleanTeacherPin) {
    saveTeacherSyncPin(cleanTeacherPin);
  }

  // 3. Otomatis cek apakah ada riwayat pengisian dari perangkat sebelumnya (misal dari HP ke Laptop)
  const pullRes = await pullWorkspaceFromCloud(trimmed, cleanTeacherPin);
  if (pullRes.ok && pullRes.found && pullRes.restoredCount > 0) {
    return {
      ok: true,
      quota: res.quota,
      restoredFromCloud: true,
      isError: false,
      statusText: `${res.message} ${pullRes.message}`,
    };
  }

  if (pullRes.pinReverificationRequired) {
    return {
      ok: true,
      quota: res.quota,
      pinReverificationRequired: true,
      isError: true,
      statusText: `${res.message} ${pullRes.message} Selesaikan verifikasi PIN pada panel pemulihan di bawah (lisensi Anda tetap aktif).`,
    };
  }

  if (!pullRes.ok) {
    return {
      ok: true,
      quota: res.quota,
      requiresPinInput: pullRes.statusCode === 403,
      isError: true,
      statusText: `${res.message} (${pullRes.message})`,
    };
  }

  // Hanya unggah data awal jika Cloud memang belum memiliki riwayat (pullRes.ok && !pullRes.found)
  const pushRes = await pushWorkspaceToCloud(trimmed, cleanTeacherPin);
  if (pushRes.conflict) {
    return {
      ok: true,
      quota: res.quota,
      conflict: true,
      requiresPinInput: pushRes.statusCode === 403,
      isError: true,
      statusText: `${res.message} Konflik sinkronisasi terdeteksi! Silakan pilih strategi penggabungan pada Panel Resolusi Konflik di bawah.`,
    };
  }

  if (pushRes.pinReverificationRequired) {
    return {
      ok: true,
      quota: res.quota,
      pinReverificationRequired: true,
      requiresPinInput: pushRes.statusCode === 403,
      isError: true,
      statusText: `${res.message} ${pushRes.message} Selesaikan verifikasi PIN pada panel pemulihan di bawah (lisensi Anda tetap aktif).`,
    };
  }

  if (pushRes.ok && pushRes.cloudConfigured === false) {
    return {
      ok: true,
      quota: res.quota,
      cloudConfigured: false,
      requiresPinInput: pushRes.statusCode === 403,
      isError: false,
      statusText: `${res.message} Catatan: Layanan sinkronisasi cloud belum aktif pada server ini, sehingga data tersimpan aman di perangkat Anda.`,
    };
  }

  if (pushRes.ok && pushRes.cloudConfigured) {
    return {
      ok: true,
      quota: res.quota,
      cloudConfigured: true,
      revision: pushRes.revision || 1,
      requiresPinInput: pushRes.statusCode === 403,
      isError: false,
      statusText: `${res.message} Sinkronisasi Cloud antar perangkat (HP ↔ Laptop) kini aktif (Revisi #${pushRes.revision || 1})!`,
    };
  }

  return {
    ok: true,
    quota: res.quota,
    requiresPinInput: pushRes.statusCode === 403,
    isError: !pushRes.ok,
    statusText: `${res.message} (${pushRes.message})`,
  };
}
