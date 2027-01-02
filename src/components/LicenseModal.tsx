import React, { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import {
  X,
  Key,
  ShieldCheck,
  Sparkles,
  Copy,
  Check,
  CreditCard,
  CheckCircle2,
  ExternalLink,
  Lock,
  MessageCircle,
  Users,
  ArrowLeft,
  Info,
  LogOut,
  Download,
} from 'lucide-react';
import { saveAs } from 'file-saver';
import type { UserQuota } from '../types/assessment';
import { LegalDocumentsModal } from './LegalDocumentsModal';
import type { LegalDocumentTabId } from '../data/legalDocuments';
import { exportBackupDataJson } from '../utils/schoolProfileStorage';
import {
  activateLicense,
  deactivateLicenseOnThisDevice,
  saveGeminiKey,
  getSavedGeminiKey,
  getConfiguredIndividuMaxDevices,
  getLicenseSeatStatus,
  getCloudSeatTrackerUrl,
  verifyAndClaimSeatOnline,
  verifyLicenseOnline,
  isLicensed,
  getTierDisplayName,
  getTierBadgeLabel,
  verifyActiveLicenseWithServer,
  getUserQuota,
  getLastLicenseStatusMetadata,
} from '../utils/licenseManager';
import {
  ONE_TIME_PLANS,
  PUBLIC_VISIBLE_PLAN_IDS,
  buildAdminWhatsAppPurchaseUrl,
  getLynkCheckoutUrl,
  requestLynkOrderClaimOtp,
  verifyLynkOrderClaimOtp,
  type OneTimePlanId,
} from '../utils/paymentGateway';
import {
  getSavedTeacherSyncPin,
  saveTeacherSyncPin,
  getLastCloudSyncAt,
  isSchoolCollectiveLicenseCode,
  pushWorkspaceToCloud,
  pullWorkspaceFromCloud,
  CLOUD_SYNC_STATUS_EVENT,
  getWorkspaceBaseRevision,
  getLocalWorkspaceGeneration,
  initializeNewClientWorkspaceGeneration,
  isCloudBackendConfigured,
  getPendingCloudConflict,
  syncPendingCloudConflictWithLocalState,
  getPendingLegacyPinRecovery,
  submitLegacyPinRecovery,
  getCloudSyncUiStatus,
  getLastCloudSyncErrorDetail,
  getPreConflictBackup,
  resolveCloudConflict,
  restorePreConflictBackup,
  type CloudPendingConflict,
  type CloudPendingPinRecovery,
  type CloudPreConflictBackup,
  type CloudSyncErrorDetail,
  type ConflictChoice,
  type HonestCloudStatus,
} from '../utils/cloudSyncManager';
import {
  isAdminShortcutInput,
  triggerAdminPortalShortcut,
} from '../utils/adminPortalRouting';
import { triggerOpenPartnerPortal } from '../utils/partnerPortalRouting';

function formatLicenseDateWithTz(isoString: string): string {
  try {
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return isoString;
    const wib = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d);
    const utcTime = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d);
    return `${wib} WIB (${utcTime} UTC)`;
  } catch {
    return isoString;
  }
}

function getDaysUntilExpiry(isoString?: string | null): number | null {
  if (!isoString) return null;
  const ms = Date.parse(isoString);
  if (Number.isNaN(ms)) return null;
  return Math.ceil((ms - Date.now()) / (24 * 60 * 60 * 1000));
}

function formatConflictPreviewValue(val: unknown): string {
  if (val === undefined || val === null || val === '') return '(Kosong)';
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (typeof val === 'string') return val.length > 90 ? `${val.slice(0, 87)}...` : val;
  try {
    const json = JSON.stringify(val);
    return json.length > 90 ? `${json.slice(0, 87)}...` : json;
  } catch {
    return String(val);
  }
}

interface LicenseModalProps {
  isOpen: boolean;
  onClose: () => void;
  quota: UserQuota;
  onUpdateQuota: (newQuota: UserQuota) => void;
  onRestoredFromCloud?: () => void;
  initialWhatsAppModalPlanId?: OneTimePlanId | null;
  onOpenLegalModal?: (tab: LegalDocumentTabId) => void;
  onOpenPartnerPortal?: () => void;
}

export const LicenseModal: React.FC<LicenseModalProps> = ({
  isOpen,
  onClose,
  quota,
  onUpdateQuota,
  onRestoredFromCloud,
  initialWhatsAppModalPlanId = null,
  onOpenLegalModal,
  onOpenPartnerPortal,
}) => {
  const [licenseInput, setLicenseInput] = useState('');
  const [teacherPinInput, setTeacherPinInput] = useState(() => getSavedTeacherSyncPin());
  const [isSyncingCloud, setIsSyncingCloud] = useState(false);
  const [lastSyncTime, setLastSyncTime] = useState<string | null>(() => getLastCloudSyncAt());
  const [cloudConfigured, setCloudConfigured] = useState<boolean | null>(() =>
    isCloudBackendConfigured()
  );
  const [baseRevision, setBaseRevision] = useState<number | null>(() =>
    getWorkspaceBaseRevision(quota.licenseKey, getSavedTeacherSyncPin())
  );
  const [pendingConflict, setPendingConflict] = useState<CloudPendingConflict | null>(() =>
    getPendingCloudConflict()
  );
  const [pendingPinRecovery, setPendingPinRecovery] = useState<CloudPendingPinRecovery | null>(
    () => getPendingLegacyPinRecovery()
  );
  const [cloudUiStatus, setCloudUiStatus] = useState<HonestCloudStatus>(() =>
    getCloudSyncUiStatus()
  );
  const [lastSyncErrorDetail, setLastSyncErrorDetail] = useState<CloudSyncErrorDetail | null>(() =>
    getLastCloudSyncErrorDetail()
  );
  const [recoveryMode, setRecoveryMode] = useState<'reverify' | 'replace'>('reverify');
  const [recoveryCurrentPin, setRecoveryCurrentPin] = useState('');
  const [recoveryNewPin, setRecoveryNewPin] = useState('');
  const [recoveryConfirmPin, setRecoveryConfirmPin] = useState('');
  const [recoveryFeedback, setRecoveryFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);
  const [preConflictBackup, setPreConflictBackup] = useState<CloudPreConflictBackup | null>(() =>
    getPreConflictBackup()
  );
  const [conflictChoices, setConflictChoices] = useState<Record<string, ConflictChoice>>({});
  const [apiKeyInput, setApiKeyInput] = useState(() => getSavedGeminiKey());
  const [statusMessage, setStatusMessage] = useState<{ text: string; isError: boolean } | null>(null);
  const [copiedDevice, setCopiedDevice] = useState(false);
  const [copiedLicenseKey, setCopiedLicenseKey] = useState(false);
  const [isActivating, setIsActivating] = useState(false);
  const [showChangeLicense, setShowChangeLicense] = useState(false);
  const [confirmLogoutDevice, setConfirmLogoutDevice] = useState(false);
  const [showOptionalIndividualPinInput, setShowOptionalIndividualPinInput] = useState(false);

  const [selectedPlanId, setSelectedPlanId] = useState<OneTimePlanId>('regular_annual');
  const [whatsAppModalPlanId, setWhatsAppModalPlanId] = useState<OneTimePlanId | null>(
    initialWhatsAppModalPlanId
  );
  const [activeSubTab, setActiveSubTab] = useState<'order' | 'byok'>('order');
  const [internalLegalModal, setInternalLegalModal] = useState<{
    isOpen: boolean;
    tab: LegalDocumentTabId;
  }>({ isOpen: false, tab: 'terms' });
  const [hasExportedGenBackup, setHasExportedGenBackup] = useState(false);
  const [genBackupAcknowledged, setGenBackupAcknowledged] = useState(false);
  const [genRecoveryFeedback, setGenRecoveryFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);
  const [showLynkClaimPanel, setShowLynkClaimPanel] = useState(false);
  const [claimRefId, setClaimRefId] = useState('');
  const [claimEmail, setClaimEmail] = useState('');
  const [claimOtp, setClaimOtp] = useState('');
  const [claimOtpSent, setClaimOtpSent] = useState(false);
  const [claimBusy, setClaimBusy] = useState(false);
  const [claimFeedback, setClaimFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);
  const maxIndividuSeats = getConfiguredIndividuMaxDevices();

  const openLegalDocument = (tab: LegalDocumentTabId) => {
    if (onOpenLegalModal) {
      onOpenLegalModal(tab);
    } else {
      setInternalLegalModal({ isOpen: true, tab });
    }
  };

  const handleExportGenerationBackup = () => {
    try {
      const jsonStr = exportBackupDataJson();
      const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
      saveAs(blob, 'Backup_AsesMerdeka_Pra_RuangKerjaBaru.json');
      setHasExportedGenBackup(true);
      setGenRecoveryFeedback({
        text: 'Backup Data (.json) berhasil diunduh. Simpan berkas tersebut di tempat aman sebelum melanjutkan.',
        isError: false,
      });
    } catch {
      setGenRecoveryFeedback({
        text: 'Gagal membuat berkas Backup Data (.json). Silakan coba lagi sebelum melanjutkan.',
        isError: true,
      });
    }
  };

  const handleConfirmNewWorkspaceGeneration = () => {
    const targetGeneration =
      lastSyncErrorDetail?.serverWorkspaceGeneration ||
      getLocalWorkspaceGeneration(quota.licenseKey) + 1;
    const res = initializeNewClientWorkspaceGeneration({
      licenseCode: quota.licenseKey || '',
      teacherPin: teacherPinInput.trim(),
      targetGeneration,
      userConfirmedNewWorkspace: true,
      backupAcknowledged: true,
    });
    refreshCloudSyncSnapshot();
    if (res.ok) {
      setHasExportedGenBackup(false);
      setGenBackupAcknowledged(false);
      setGenRecoveryFeedback(null);
      setStatusMessage({
        text: `Ruang kerja cloud baru siap digunakan. Seluruh data di perangkat Anda (${res.preservedLocalEntryCount} entri) tetap utuh dan tidak dihapus.`,
        isError: false,
      });
    } else {
      setGenRecoveryFeedback({
        text: res.message,
        isError: true,
      });
    }
  };

  const refreshCloudSyncSnapshot = () => {
    setLastSyncTime(getLastCloudSyncAt());
    setCloudConfigured(isCloudBackendConfigured());
    const q = getUserQuota();
    setBaseRevision(getWorkspaceBaseRevision(q.licenseKey || quota.licenseKey, teacherPinInput));
    const nextConflict = syncPendingCloudConflictWithLocalState() || getPendingCloudConflict();
    setPendingConflict(nextConflict);
    setPendingPinRecovery(getPendingLegacyPinRecovery());
    setCloudUiStatus(getCloudSyncUiStatus());
    setLastSyncErrorDetail(getLastCloudSyncErrorDetail());
    setPreConflictBackup(getPreConflictBackup());
    if (nextConflict && nextConflict.conflicts.length > 0) {
      setConflictChoices((prev) => {
        const next: Record<string, ConflictChoice> = {};
        for (const item of nextConflict.conflicts) {
          next[item.id] = prev[item.id] || item.defaultChoice || 'local';
        }
        return next;
      });
    }
  };

  useEffect(() => {
    if (isOpen) {
      refreshCloudSyncSnapshot();
    }
    const onCloudEvent = () => {
      refreshCloudSyncSnapshot();
    };
    window.addEventListener(CLOUD_SYNC_STATUS_EVENT, onCloudEvent);
    return () => window.removeEventListener(CLOUD_SYNC_STATUS_EVENT, onCloudEvent);
  }, [isOpen, quota.licenseKey]);

  useEffect(() => {
    if (!isOpen) {
      setWhatsAppModalPlanId(null);
      setConfirmLogoutDevice(false);
      setHasExportedGenBackup(false);
      setGenBackupAcknowledged(false);
      setGenRecoveryFeedback(null);
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (whatsAppModalPlanId) {
          setWhatsAppModalPlanId(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose, whatsAppModalPlanId]);

  useEffect(() => {
    setHasExportedGenBackup(false);
    setGenBackupAcknowledged(false);
    setGenRecoveryFeedback(null);
  }, [lastSyncErrorDetail?.occurredAt]);

  // Validasi live ke server apakah lisensi aktif pada perangkat ini masih sah
  // (Mendeteksi seketika jika Admin baru saja menghapus lisensi atau melepas perangkat)
  useEffect(() => {
    if (!isOpen || !isLicensed(quota.tier) || !quota.licenseKey) return;
    let active = true;
    verifyActiveLicenseWithServer(teacherPinInput.trim() || undefined).then((res) => {
      if (!active) return;
      if (!res.valid) {
        onUpdateQuota(getUserQuota());
        setStatusMessage({
          text: res.message || 'Lisensi pada perangkat ini telah dinonaktifkan atau dihapus oleh Administrator.',
          isError: true,
        });
      }
    });
    return () => {
      active = false;
    };
  }, [isOpen, quota.tier, quota.licenseKey, onUpdateQuota]);

  if (!isOpen) return null;

  const isUnlocked = isLicensed(quota.tier);
  const isPro = isUnlocked;
  const safeSelectedPlanId: OneTimePlanId = PUBLIC_VISIBLE_PLAN_IDS.includes(selectedPlanId)
    ? selectedPlanId
    : 'regular_annual';
  const activeSeatInfo = isUnlocked && quota.licenseKey ? getLicenseSeatStatus(quota.licenseKey) : null;
  const lastLicenseStatus = !isUnlocked ? getLastLicenseStatusMetadata() : null;
  const tierName = getTierDisplayName(quota.tier);
  const badgeName = getTierBadgeLabel(quota.tier);

  const whatsAppModalPlan = whatsAppModalPlanId
    ? ONE_TIME_PLANS[whatsAppModalPlanId] || ONE_TIME_PLANS.regular_annual
    : null;
  const whatsAppPurchaseUrl = whatsAppModalPlanId
    ? buildAdminWhatsAppPurchaseUrl(whatsAppModalPlanId)
    : '';
  const lynkCheckoutUrl = whatsAppModalPlanId
    ? getLynkCheckoutUrl(whatsAppModalPlanId)
    : '';

  const handleRequestClaimOtp = async () => {
    setClaimBusy(true);
    setClaimFeedback(null);
    try {
      const res = await requestLynkOrderClaimOtp(claimRefId, claimEmail);
      if (res.ok) {
        setClaimOtpSent(true);
        setClaimOtp('');
        setClaimFeedback({
          text: res.recipientMasked
            ? `Kode OTP 6 digit telah dikirim ke ${res.recipientMasked}. Berlaku 10 menit.`
            : res.message,
          isError: false,
        });
      } else {
        setClaimFeedback({ text: res.message, isError: true });
      }
    } finally {
      setClaimBusy(false);
    }
  };

  const handleVerifyClaimOtp = async () => {
    setClaimBusy(true);
    setClaimFeedback(null);
    try {
      const res = await verifyLynkOrderClaimOtp(claimRefId, claimEmail, claimOtp);
      if (res.ok && res.licenseCode) {
        setLicenseInput(res.licenseCode);
        setClaimOtpSent(false);
        setClaimOtp('');
        setClaimFeedback({
          text: 'Verifikasi berhasil! Kode lisensi sudah dimasukkan ke kolom aktivasi di atas. Klik "Aktivasi & Sinkronkan".',
          isError: false,
        });
      } else {
        setClaimFeedback({ text: res.message, isError: true });
      }
    } finally {
      setClaimBusy(false);
    }
  };

  const handleOpenPurchaseFlow = (planId: OneTimePlanId) => {
    setStatusMessage(null);
    setSelectedPlanId(planId);
    // Arahkan calon pembeli ke modal informasi pembelian manual via WhatsApp Admin.
    setWhatsAppModalPlanId(planId);
  };

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = licenseInput.trim();
    if (!trimmed) return;

    // Pintasan Admin: tutup modal lisensi dan buka Dedicated Admin Portal (Lock Screen)
    if (isAdminShortcutInput(trimmed)) {
      setLicenseInput('');
      setStatusMessage(null);
      setWhatsAppModalPlanId(null);
      triggerAdminPortalShortcut(onClose);
      return;
    }

    setIsActivating(true);
    try {
      const isSchoolLicenseKey = isSchoolCollectiveLicenseCode(trimmed);
      const cleanTeacherPin = teacherPinInput.trim();
      if (isSchoolLicenseKey && cleanTeacherPin.length < 2) {
        setStatusMessage({
          text: 'Lisensi Kolektif Sekolah (25 Guru) mewajibkan Nama Singkat / PIN Pribadi Guru minimal 2 karakter agar kursi (maks. 2 perangkat per guru) tidak bentrok dengan guru lain.',
          isError: true,
        });
        return;
      }

      // 1. Verifikasi kode lisensi ke server Registry AsesMerdeka & klaim seat (Biasa/Reseller/Pelanggan 2 perangkat / Sekolah 25 Guru)
      const licenseVerify = await verifyLicenseOnline(
        trimmed,
        quota.deviceId,
        isSchoolLicenseKey ? cleanTeacherPin : undefined
      );
      if (!licenseVerify.valid) {
        setStatusMessage({
          text:
            licenseVerify.message ||
            'Kode lisensi tidak valid. Pastikan Anda memasukkan kode lisensi resmi dari Admin AsesMerdeka.',
          isError: true,
        });
        return;
      }

      // 2. Jika Cloud Seat Tracker URL diaktifkan, verifikasi kuota kursi perangkat lintas internet terlebih dahulu
      if (getCloudSeatTrackerUrl()) {
        const onlineCheck = await verifyAndClaimSeatOnline(trimmed, quota.deviceId);
        if (!onlineCheck.allowed) {
          setStatusMessage({
            text:
              onlineCheck.message ||
              `Aktivasi Ditolak! Kode lisensi ini sudah mencapai batas maksimal perangkat (${onlineCheck.usedSeats}/${onlineCheck.maxSeats}).`,
            isError: true,
          });
          return;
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
      if (res.success) {
        onUpdateQuota(res.quota);
        setLicenseInput('');
        setShowChangeLicense(false);
        setConfirmLogoutDevice(false);
        if (teacherPinInput.trim()) {
          saveTeacherSyncPin(teacherPinInput.trim());
        }

        // 3. Otomatis cek apakah ada riwayat pengisian dari perangkat sebelumnya (misal dari HP ke Laptop)
        const pullRes = await pullWorkspaceFromCloud(trimmed, teacherPinInput.trim());
        refreshCloudSyncSnapshot();
        if (pullRes.ok && pullRes.found && pullRes.restoredCount > 0) {
          setStatusMessage({
            text: `${res.message} ${pullRes.message}`,
            isError: false,
          });
          if (onRestoredFromCloud) {
            onRestoredFromCloud();
          }
        } else if (pullRes.pinReverificationRequired) {
          setStatusMessage({
            text: `${res.message} ${pullRes.message} Selesaikan verifikasi PIN pada panel pemulihan di bawah (lisensi Anda tetap aktif).`,
            isError: true,
          });
        } else if (!pullRes.ok) {
          if (pullRes.statusCode === 403) {
            setShowOptionalIndividualPinInput(true);
          }
          setStatusMessage({
            text: `${res.message} (${pullRes.message})`,
            isError: true,
          });
        } else {
          // Hanya unggah data awal jika Cloud memang belum memiliki riwayat (pullRes.ok && !pullRes.found)
          const pushRes = await pushWorkspaceToCloud(trimmed, teacherPinInput.trim());
          refreshCloudSyncSnapshot();
          if (pushRes.statusCode === 403) {
            setShowOptionalIndividualPinInput(true);
          }
          if (pushRes.conflict) {
            setStatusMessage({
              text: `${res.message} Konflik sinkronisasi terdeteksi! Silakan pilih strategi penggabungan pada Panel Resolusi Konflik di bawah.`,
              isError: true,
            });
          } else if (pushRes.pinReverificationRequired) {
            setStatusMessage({
              text: `${res.message} ${pushRes.message} Selesaikan verifikasi PIN pada panel pemulihan di bawah (lisensi Anda tetap aktif).`,
              isError: true,
            });
          } else if (pushRes.ok && pushRes.cloudConfigured === false) {
            setStatusMessage({
              text: `${res.message} Catatan: Layanan sinkronisasi cloud belum aktif pada server ini, sehingga data tersimpan aman di perangkat Anda.`,
              isError: false,
            });
          } else if (pushRes.ok && pushRes.cloudConfigured) {
            setStatusMessage({
              text: `${res.message} Sinkronisasi Cloud antar perangkat (HP ↔ Laptop) kini aktif (Revisi #${pushRes.revision || 1})!`,
              isError: false,
            });
          } else {
            setStatusMessage({
              text: `${res.message} (${pushRes.message})`,
              isError: !pushRes.ok,
            });
          }
        }
      } else {
        setStatusMessage({
          text: res.message,
          isError: true,
        });
      }
    } finally {
      setIsActivating(false);
    }
  };

  const handleSubmitLegacyRecovery = async (e: React.FormEvent) => {
    e.preventDefault();
    const submittedCurrentPin = recoveryCurrentPin;
    const submittedNewPin = recoveryNewPin;
    const submittedConfirmPin = recoveryConfirmPin;

    // Segera kosongkan input PIN agar tidak tersimpan atau tampil ulang di state/DOM
    setRecoveryCurrentPin('');
    setRecoveryNewPin('');
    setRecoveryConfirmPin('');
    setRecoveryFeedback(null);
    setIsSyncingCloud(true);

    try {
      const res = await submitLegacyPinRecovery({
        mode: recoveryMode,
        currentPin: submittedCurrentPin,
        newPin: submittedNewPin,
        confirmNewPin: submittedConfirmPin,
        licenseCode: quota.licenseKey,
        resumeAction: pendingPinRecovery?.failedAction || 'pull',
      });
      refreshCloudSyncSnapshot();
      setTeacherPinInput(getSavedTeacherSyncPin());
      setStatusMessage({ text: res.message, isError: !res.ok });
      if (res.ok) {
        setRecoveryFeedback(null);
        if (res.resumedAction === 'pull' && (res.restoredCount || 0) > 0 && onRestoredFromCloud) {
          onRestoredFromCloud();
        }
      } else {
        const extraHint = res.rateLimited
          ? ` (Batas percobaan sementara aktif${res.retryAfterSeconds ? `, tunggu ${res.retryAfterSeconds} detik` : ''}). Data Anda tetap aman.`
          : res.redisUnavailable
          ? ' Data lokal Anda tetap utuh dan tidak dihapus.'
          : '';
        setRecoveryFeedback({
          text: `${res.message}${extraHint}`,
          isError: true,
        });
      }
    } finally {
      setIsSyncingCloud(false);
    }
  };

  const handleSaveApiKey = (e: React.FormEvent) => {
    e.preventDefault();
    saveGeminiKey(apiKeyInput);
    setStatusMessage({
      text: 'API Key Gemini pribadi berhasil disimpan.',
      isError: false,
    });
  };

  const handleCopyDeviceId = () => {
    navigator.clipboard.writeText(quota.deviceId);
    setCopiedDevice(true);
    setTimeout(() => setCopiedDevice(false), 2000);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={
        isUnlocked
          ? quota.resellerRights
            ? 'Program AsesMerdeka Mitra Aktif'
            : `Lisensi ${tierName} Aktif`
          : 'Pilih Paket & Aktivasi Lisensi AsesMerdeka'
      }
      className="modal-overlay"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 14 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 450, damping: 28 }}
        className="modal-content"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 'min(680px, calc(100vw - 24px))',
          maxHeight: '92vh',
          overflowY: 'auto',
          overflowX: 'hidden',
          boxSizing: 'border-box',
        }}
      >
        {/* Modal Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 40,
                height: 40,
                borderRadius: 'var(--radius-md)',
                background: isPro ? '#d1fae5' : '#dbeafe',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {isUnlocked ? <ShieldCheck size={22} color="#059669" /> : <CreditCard size={20} color="#2563eb" />}
            </div>
            <div>
              <h2 style={{ fontSize: 17, fontWeight: 800, color: 'var(--text-main)' }}>
                {isUnlocked
                  ? quota.resellerRights
                    ? 'Program AsesMerdeka Mitra Aktif'
                    : `Lisensi ${tierName} Aktif`
                  : 'Pilih Paket & Aktivasi Lisensi AsesMerdeka'}
              </h2>
              <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {isUnlocked
                  ? `Status: LISENSI ${badgeName} AKTIF • Kode: ${quota.licenseKey || 'RESMI'} (${
                      activeSeatInfo ? `${Math.max(1, activeSeatInfo.usedSeats)}/${activeSeatInfo.maxSeats}` : '1/1'
                    } ${quota.tier === 'sekolah' || quota.tier === 'sekolah_pro' ? 'Guru' : 'Perangkat'})`
                  : 'Mode Pratinjau — Pilih paket AsesMerdeka Personal atau AsesMerdeka Mitra, atau masukkan kode lisensi aktif Anda'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="btn btn-outline btn-sm"
            style={{ padding: 6, borderRadius: '50%' }}
            aria-label="Tutup jendela lisensi"
            title="Tutup jendela lisensi"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {/* Status Message Alert */}
        {statusMessage && (
          <div
            style={{
              padding: '12px 16px',
              borderRadius: 'var(--radius-md)',
              background: statusMessage.isError ? '#fef2f2' : '#f0fdf4',
              border: `1px solid ${statusMessage.isError ? '#ef4444' : '#10b981'}`,
              color: statusMessage.isError ? '#b91c1c' : '#15803d',
              fontSize: 13,
              fontWeight: 600,
              marginBottom: 16,
              lineHeight: 1.5,
            }}
          >
            {statusMessage.text}
          </div>
        )}

        {/* Lifecycle Status Notice when previously licensed (Expired / Revoked / Suspended) */}
        {!isUnlocked &&
          lastLicenseStatus &&
          (lastLicenseStatus.state === 'expired' ||
            lastLicenseStatus.state === 'revoked' ||
            lastLicenseStatus.state === 'suspended') && (
            <div
              data-testid="license-lifecycle-notice"
              style={{
                padding: '12px 16px',
                borderRadius: 'var(--radius-md)',
                background: '#fffbeb',
                border: '1px solid #f59e0b',
                color: '#92400e',
                fontSize: 12.5,
                lineHeight: 1.5,
                marginBottom: 16,
              }}
            >
              <div style={{ fontWeight: 800, marginBottom: 4 }}>
                {lastLicenseStatus.state === 'expired'
                  ? 'Masa Berlaku Lisensi Telah Berakhir'
                  : lastLicenseStatus.state === 'suspended'
                  ? 'Lisensi Sedang Ditangguhkan / Kursi Guru Dinonaktifkan'
                  : 'Lisensi Dinonaktifkan / Dicabut'}
              </div>
              <div>
                {lastLicenseStatus.message ||
                  'Aplikasi beralih ke Mode Pratinjau. Silakan aktivasi ulang atau perpanjang lisensi Anda.'}
              </div>
              <div style={{ marginTop: 6, fontWeight: 700, color: '#065f46' }}>
                Data lokal di perangkat ini tetap utuh 100%; cadangan Cloud disimpan maksimal 90 hari setelah masa aktif berakhir. Hubungi Admin atau mitra Anda untuk memperpanjang akses.
              </div>
            </div>
          )}

        {/* Device ID Card */}
        <div
          style={{
            background: '#f8fafc',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-md)',
            padding: '10px 14px',
            marginBottom: 16,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <div>
            <div style={{ fontSize: 10, color: 'var(--text-dim)', textTransform: 'uppercase', fontWeight: 700 }}>
              ID Perangkat Lisensi • Status:{' '}
              {isUnlocked ? `LISENSI ${badgeName} AKTIF` : 'MODE PRATINJAU (BELUM AKTIVASI)'}
            </div>
            <div style={{ fontSize: 12, fontWeight: 700, color: '#2563eb', fontFamily: 'monospace' }}>
              {quota.deviceId}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              onClick={handleCopyDeviceId}
              className="btn btn-outline btn-sm"
              style={{ fontSize: 11, padding: '5px 10px' }}
              title="Salin ID Perangkat Anda untuk pemesanan lisensi"
            >
              {copiedDevice ? <Check size={12} color="#10b981" /> : <Copy size={12} />}
              {copiedDevice ? 'ID Tersalin' : 'Salin ID Perangkat'}
            </button>
          </div>
        </div>

        {/* Navigation Tabs (Hanya tampil jika sudah aktif untuk pengaturan API Key opsional) */}
        {isPro && (
          <div
            style={{
              display: 'flex',
              gap: 6,
              marginBottom: 16,
              borderBottom: '1px solid var(--border-subtle)',
              paddingBottom: 8,
            }}
          >
            <button
              type="button"
              onClick={() => setActiveSubTab('order')}
              className={`btn btn-sm ${activeSubTab === 'order' ? 'btn-primary' : 'btn-outline'}`}
              style={{ fontSize: 12 }}
            >
              <Sparkles size={13} /> Status Lisensi & Sinkronisasi Cloud
            </button>
            <button
              type="button"
              onClick={() => setActiveSubTab('byok')}
              className={`btn btn-sm ${activeSubTab === 'byok' ? 'btn-primary' : 'btn-outline'}`}
              style={{ fontSize: 12 }}
            >
              <CreditCard size={13} /> Kustom API Key (Opsional)
            </button>
          </div>
        )}

        {/* LAYAR UTAMA: JIKA SUDAH AKTIVASI -> TAMPILKAN SERTIFIKAT LISENSI AKTIF & CLOUD SYNC */}
        {activeSubTab === 'order' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {isUnlocked && (
              <>
                {/* 1. Kartu Sertifikat Lisensi Aktif Permanen */}
                <div
                  style={{
                    background: 'linear-gradient(135deg, #ecfdf5 0%, #f0fdf4 100%)',
                    border: '2px solid #10b981',
                    borderRadius: 'var(--radius-md)',
                    padding: '18px 20px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 14,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                    <div>
                      <span
                        style={{
                          fontSize: 10.5,
                          fontWeight: 800,
                          padding: '3px 10px',
                          borderRadius: 99,
                          background: '#059669',
                          color: '#ffffff',
                          display: 'inline-block',
                          marginBottom: 6,
                          letterSpacing: '0.03em',
                        }}
                      >
                        {quota.resellerRights || quota.tier === 'reseller'
                          ? '✓ PROGRAM MITRA AKTIF • SEKALI BAYAR'
                          : quota.expiresAt
                          ? '✓ TERVERIFIKASI RESMI • AKTIF 12 BULAN'
                          : '✓ TERVERIFIKASI RESMI • LISENSI AKTIF'}
                      </span>
                      <div style={{ fontSize: 17, fontWeight: 900, color: '#064e3b' }}>
                        Paket {tierName}
                        {quota.resellerId ? ` (${quota.resellerId})` : ''}
                      </div>
                      <div style={{ fontSize: 12, color: '#047857', marginTop: 2 }}>
                        {quota.resellerRights || quota.tier === 'reseller' ? (
                          <span>
                            Mencakup akses penuh aplikasi pribadi dan status keanggotaan mitra aktif.{' '}
                            <button
                              type="button"
                              onClick={() => openLegalDocument('partner')}
                              style={{
                                background: 'none',
                                border: 'none',
                                padding: 0,
                                color: '#065f46',
                                fontWeight: 800,
                                textDecoration: 'underline',
                                cursor: 'pointer',
                                fontSize: 12,
                              }}
                            >
                              Panduan &amp; Ketentuan Mitra
                            </button>
                            {' • '}
                            <button
                              type="button"
                              onClick={() => {
                                if (onOpenPartnerPortal) {
                                  onClose();
                                  onOpenPartnerPortal();
                                } else {
                                  triggerOpenPartnerPortal(onClose);
                                }
                              }}
                              style={{
                                background: 'none',
                                border: 'none',
                                padding: 0,
                                color: '#047857',
                                fontWeight: 800,
                                textDecoration: 'underline',
                                cursor: 'pointer',
                                fontSize: 12,
                              }}
                            >
                              Integrasi Lynk.id Mitra
                            </button>
                          </span>
                        ) : (
                          'Seluruh fitur generator AI, dokumen kurikulum, dan unduhan Word (.docx) / ZIP aktif di perangkat terdaftar.'
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Ringkasan Kode Lisensi & Kuota Perangkat */}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                      gap: 10,
                      background: '#ffffff',
                      border: '1px solid #a7f3d0',
                      borderRadius: 10,
                      padding: '12px 14px',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 10.5, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
                        Kode Lisensi Anda (Simpan untuk Perangkat ke-2)
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
                        <code
                          style={{
                            fontSize: 13,
                            fontWeight: 900,
                            color: '#065f46',
                            background: '#ecfdf5',
                            padding: '3px 8px',
                            borderRadius: 6,
                            border: '1px solid #a7f3d0',
                          }}
                        >
                          {quota.licenseKey || 'RESMI'}
                        </code>
                        {quota.licenseKey && (
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(quota.licenseKey || '');
                              setCopiedLicenseKey(true);
                              setTimeout(() => setCopiedLicenseKey(false), 2000);
                            }}
                            className="btn btn-outline btn-sm"
                            style={{ fontSize: 11, padding: '3px 8px', background: '#ffffff' }}
                          >
                            {copiedLicenseKey ? <Check size={12} color="#10b981" /> : <Copy size={12} />}
                            {copiedLicenseKey ? 'Kode Tersalin' : 'Salin Kode'}
                          </button>
                        )}
                      </div>
                    </div>

                    <div>
                      <div style={{ fontSize: 10.5, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
                        Kuota Perangkat & Masa Aktif
                      </div>
                      <div style={{ fontSize: 13.5, fontWeight: 800, color: '#0f172a', marginTop: 5 }}>
                        {activeSeatInfo
                          ? quota.tier === 'sekolah' || quota.tier === 'sekolah_pro'
                            ? `${Math.max(1, activeSeatInfo.usedSeats)} dari ${activeSeatInfo.maxSeats} Kursi Guru Aktif`
                            : `${Math.max(1, activeSeatInfo.usedSeats)} dari ${activeSeatInfo.maxSeats} Perangkat Aktif`
                          : '1 Perangkat Aktif'}
                      </div>
                      <div style={{ fontSize: 11, color: '#059669', fontWeight: 600 }}>
                        {quota.tier === 'sekolah' || quota.tier === 'sekolah_pro'
                          ? 'Lisensi Kolektif Sekolah (Maks. 25 Guru × 2 Perangkat/Guru)'
                          : 'Dapat dipakai di Laptop/Komputer & HP Anda (Maks. 2 Perangkat)'}
                      </div>
                      {quota.expiresAt && (() => {
                        const daysLeft = getDaysUntilExpiry(quota.expiresAt);
                        return (
                          <div style={{ marginTop: 2 }}>
                            <div style={{ fontSize: 11, color: '#475569', fontWeight: 600 }}>
                              Berlaku hingga: {formatLicenseDateWithTz(quota.expiresAt)}
                            </div>
                            {daysLeft !== null && daysLeft > 0 && daysLeft <= 14 && (
                              <div
                                data-testid="license-expiry-reminder-badge"
                                style={{
                                  marginTop: 4,
                                  display: 'inline-block',
                                  fontSize: 10.5,
                                  fontWeight: 700,
                                  padding: '2px 8px',
                                  borderRadius: 99,
                                  background: '#fef3c7',
                                  color: '#92400e',
                                  border: '1px solid #fcd34d',
                                }}
                              >
                                Sisa {daysLeft} hari — segera perpanjang agar layanan tetap aktif
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  </div>

                  {/* Daftar Hak Akses Aktif */}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
                      gap: 8,
                      fontSize: 12,
                      color: '#064e3b',
                      fontWeight: 600,
                    }}
                  >
                    {[
                      'Generator Soal Evaluasi, Kisi-kisi & Kunci Jawaban AI Tanpa Batas',
                      'Generator Rangkuman Materi, LKPD & Modul Ajar Otomatis',
                      'ATP, Prota, Promes, Jurnal Mengajar, Presensi & Nilai Rapor',
                      'Unduh Word (.docx) Resmi & Paket Supervisi (.zip) Tanpa Watermark',
                    ].map((benefit, idx) => (
                      <div key={idx} style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
                        <CheckCircle2 size={14} color="#059669" style={{ marginTop: 2, flexShrink: 0 }} />
                        <span>{benefit}</span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* 2. Panel Sinkronisasi Cloud Antar Perangkat (HP <-> Laptop) */}
                {quota.licenseKey && (
                  <div
                    style={{
                      background: '#f8fafc',
                      border: '1px solid #cbd5e1',
                      borderRadius: 'var(--radius-md)',
                      padding: '14px 16px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                      <span style={{ fontSize: 13, fontWeight: 800, color: '#0f172a' }}>
                        ☁️ Sinkronisasi Riwayat Antar Perangkat (HP ↔ Laptop/Komputer)
                      </span>
                      {pendingConflict ? (
                        <span
                          data-testid="cloud-sync-status-badge"
                          style={{
                            fontSize: 11,
                            color: '#b91c1c',
                            fontWeight: 700,
                            background: '#fef2f2',
                            padding: '2px 8px',
                            borderRadius: 99,
                            border: '1px solid #fecaca',
                          }}
                        >
                          ⚠️ Konflik Revisi #{pendingConflict.serverRevision}
                        </span>
                      ) : pendingPinRecovery ? (
                        <span
                          data-testid="cloud-sync-status-badge"
                          style={{
                            fontSize: 11,
                            color: '#b45309',
                            fontWeight: 700,
                            background: '#fffbeb',
                            padding: '2px 8px',
                            borderRadius: 99,
                            border: '1px solid #fcd34d',
                          }}
                        >
                          🔒 Perlu Verifikasi Ulang PIN Legacy
                        </span>
                      ) : cloudUiStatus === 'sync_error' ? (
                        <span
                          data-testid="cloud-sync-status-badge"
                          style={{
                            fontSize: 11,
                            color: '#b91c1c',
                            fontWeight: 700,
                            background: '#fef2f2',
                            padding: '2px 8px',
                            borderRadius: 99,
                            border: '1px solid #fecaca',
                          }}
                        >
                          ⚠️ Sinkronisasi Terkendala / Server Tidak Tersedia
                        </span>
                      ) : cloudConfigured === false ? (
                        <span
                          data-testid="cloud-sync-status-badge"
                          style={{
                            fontSize: 11,
                            color: '#92400e',
                            fontWeight: 700,
                            background: '#fffbeb',
                            padding: '2px 8px',
                            borderRadius: 99,
                            border: '1px solid #fde68a',
                          }}
                        >
                          Sinkronisasi Cloud Belum Aktif
                        </span>
                      ) : cloudConfigured === true && lastSyncTime ? (
                        <span
                          data-testid="cloud-sync-status-badge"
                          style={{
                            fontSize: 11,
                            color: '#059669',
                            fontWeight: 700,
                            background: '#ecfdf5',
                            padding: '2px 8px',
                            borderRadius: 99,
                            border: '1px solid #a7f3d0',
                          }}
                        >
                          ✓ Tersinkron{baseRevision ? ` (Rev #${baseRevision})` : ''}:{' '}
                          {new Date(lastSyncTime).toLocaleTimeString('id-ID', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      ) : null}
                    </div>

                    <p style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.45, margin: 0 }}>
                      {cloudConfigured === false
                        ? 'Layanan sinkronisasi cloud belum aktif pada server ini. Seluruh data tetap tersimpan aman di peramban perangkat Anda dan dapat dicadangkan via Backup Data (.json).'
                        : 'Identitas sekolah, pengaturan kelas, daftar siswa, nilai harian, dan bank soal Anda tersimpan otomatis agar perubahan dari Laptop dan HP tidak saling menimpa diam-diam.'}
                    </p>

                    {cloudUiStatus === 'sync_error' && lastSyncErrorDetail && (
                      <div
                        data-testid="cloud-sync-error-detail"
                        style={{
                          background: '#fffbeb',
                          border: '1px solid #fcd34d',
                          borderRadius: 'var(--radius-sm)',
                          padding: '10px 12px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                        }}
                      >
                        <div style={{ fontSize: 12, fontWeight: 800, color: '#92400e' }}>
                          {lastSyncErrorDetail.kind === 'payload_too_large'
                            ? 'Ukuran Data Melebihi Batas Sinkronisasi Cloud'
                            : lastSyncErrorDetail.kind === 'partial_sync'
                              ? `Sinkronisasi Bertahap Terhenti${
                                  lastSyncErrorDetail.failedChunkIndex !== undefined &&
                                  lastSyncErrorDetail.totalChunks
                                    ? ` (Bagian ${lastSyncErrorDetail.failedChunkIndex + 1}/${lastSyncErrorDetail.totalChunks})`
                                    : ''
                                }`
                              : lastSyncErrorDetail.kind === 'timeout'
                                ? 'Koneksi Sinkronisasi Melewati Batas Waktu'
                                : lastSyncErrorDetail.kind === 'rate_limited'
                                  ? 'Terlalu Banyak Percobaan — Coba Sebentar Lagi'
                                  : lastSyncErrorDetail.kind === 'generation_mismatch'
                                    ? 'Ruang Kerja Cloud Diperbarui — Perlu Konfirmasi Cadangan'
                                    : lastSyncErrorDetail.kind === 'workspace_cleaned'
                                      ? 'Ruang Kerja Cloud Lama Telah Dibersihkan (Retensi 90 Hari)'
                                      : lastSyncErrorDetail.kind === 'server_unavailable'
                                        ? 'Layanan Sinkronisasi Cloud Sementara Tidak Tersedia'
                                        : 'Kendala Koneksi Sinkronisasi Cloud'}
                        </div>
                        <div style={{ fontSize: 11.5, color: '#78350f', lineHeight: 1.45 }}>
                          {lastSyncErrorDetail.message}
                        </div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: '#065f46' }}>
                          Seluruh draf lokal di peramban Anda dan ekspor dokumen Word (.docx) tetap aman 100%.
                        </div>
                      </div>
                    )}

                    {(lastSyncErrorDetail?.kind === 'generation_mismatch' ||
                      lastSyncErrorDetail?.kind === 'workspace_cleaned') && (
                      <div
                        data-testid="workspace-generation-recovery-panel"
                        style={{
                          background: '#fff7ed',
                          border: '1.5px solid #fb923c',
                          borderRadius: 10,
                          padding: '12px 14px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 10,
                        }}
                      >
                        <div style={{ fontSize: 12.5, fontWeight: 800, color: '#9a3412' }}>
                          {lastSyncErrorDetail.kind === 'workspace_cleaned'
                            ? 'Pemulihan Setelah Retensi Cloud 90 Hari'
                            : 'Pemulihan Ruang Kerja Cloud Baru'}
                        </div>
                        <p style={{ margin: 0, fontSize: 12, color: '#7c2d12', lineHeight: 1.5 }}>
                          {lastSyncErrorDetail.kind === 'workspace_cleaned'
                            ? 'Data sinkronisasi cloud lama telah dihapus permanen karena melewati batas penyimpanan 90 hari setelah masa aktif berakhir. Seluruh data di peramban perangkat ini tetap utuh. Unduh Backup Data (.json) terlebih dahulu, lalu perpanjang lisensi untuk mulai memakai ruang kerja cloud baru.'
                            : 'Ruang kerja cloud pada server telah berganti versi sehingga tidak lagi cocok dengan catatan sinkronisasi di perangkat ini. Unduh Backup Data (.json) terlebih dahulu sebelum mengaktifkan ruang kerja cloud baru. Data di perangkat Anda tidak akan dihapus.'}
                        </p>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          <button
                            type="button"
                            data-testid="btn-gen-export-backup"
                            onClick={handleExportGenerationBackup}
                            className="btn btn-outline btn-sm"
                            style={{
                              alignSelf: 'flex-start',
                              background: '#ffffff',
                              borderColor: hasExportedGenBackup ? '#10b981' : '#f97316',
                              color: hasExportedGenBackup ? '#047857' : '#9a3412',
                              fontWeight: 700,
                              fontSize: 12,
                            }}
                          >
                            <Download size={14} aria-hidden="true" />
                            <span>
                              {hasExportedGenBackup
                                ? '✓ Backup Data (.json) Sudah Diunduh'
                                : '1. Unduh Backup Data Lokal (.json)'}
                            </span>
                          </button>

                          {lastSyncErrorDetail.kind === 'generation_mismatch' && (
                            <>
                              <label
                                style={{
                                  display: 'flex',
                                  alignItems: 'flex-start',
                                  gap: 8,
                                  fontSize: 11.5,
                                  color: hasExportedGenBackup ? '#7c2d12' : '#94a3b8',
                                  lineHeight: 1.45,
                                  cursor: hasExportedGenBackup ? 'pointer' : 'not-allowed',
                                }}
                              >
                                <input
                                  type="checkbox"
                                  data-testid="chk-gen-confirm-backup"
                                  disabled={!hasExportedGenBackup}
                                  checked={genBackupAcknowledged}
                                  onChange={(e) => setGenBackupAcknowledged(e.target.checked)}
                                  style={{ marginTop: 2 }}
                                />
                                <span>
                                  Saya sudah mengunduh Backup Data (.json) dan menyetujui pengaktifan ruang kerja cloud baru tanpa menghapus data di perangkat ini.
                                </span>
                              </label>

                              <button
                                type="button"
                                data-testid="btn-gen-init-new-workspace"
                                disabled={!hasExportedGenBackup || !genBackupAcknowledged}
                                onClick={handleConfirmNewWorkspaceGeneration}
                                className="btn btn-primary btn-sm"
                                style={{
                                  alignSelf: 'flex-start',
                                  fontWeight: 800,
                                  fontSize: 12,
                                  opacity: hasExportedGenBackup && genBackupAcknowledged ? 1 : 0.55,
                                }}
                              >
                                2. Aktifkan Ruang Kerja Cloud Baru
                              </button>
                            </>
                          )}
                        </div>

                        {genRecoveryFeedback && (
                          <div
                            role={genRecoveryFeedback.isError ? 'alert' : 'status'}
                            style={{
                              fontSize: 11.5,
                              fontWeight: 700,
                              color: genRecoveryFeedback.isError ? '#b91c1c' : '#065f46',
                            }}
                          >
                            {genRecoveryFeedback.text}
                          </div>
                        )}
                      </div>
                    )}

                    {(() => {
                      const isSchoolLicenseActive =
                        quota.tier === 'sekolah' ||
                        quota.tier === 'sekolah_pro' ||
                        isSchoolCollectiveLicenseCode(quota.licenseKey);
                      const shouldShowCloudPinInput =
                        isSchoolLicenseActive ||
                        showOptionalIndividualPinInput ||
                        teacherPinInput.trim().length > 0 ||
                        lastSyncErrorDetail?.statusCode === 403;

                      if (!shouldShowCloudPinInput) {
                        return (
                          <div style={{ display: 'flex', alignItems: 'center' }}>
                            <button
                              type="button"
                              data-testid="cloud-sync-show-optional-pin-btn"
                              onClick={() => setShowOptionalIndividualPinInput(true)}
                              style={{
                                background: 'transparent',
                                border: 'none',
                                padding: 0,
                                fontSize: 11.5,
                                fontWeight: 700,
                                color: '#2563eb',
                                cursor: 'pointer',
                                textDecoration: 'underline',
                              }}
                            >
                              Punya PIN Cloud Sync? Masukkan PIN
                            </button>
                          </div>
                        );
                      }

                      return (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 11.5, fontWeight: 700, color: '#475569' }}>
                              {isSchoolLicenseActive
                                ? 'ID/PIN Pribadi Guru:'
                                : 'PIN Cloud Sync (Opsional / Kunci Workspace):'}
                            </span>
                            <input
                              type="password"
                              autoComplete="off"
                              data-testid="cloud-sync-teacher-pin-input"
                              className="form-input"
                              placeholder={
                                isSchoolLicenseActive
                                  ? 'Misal: FAJAR88'
                                  : 'Masukkan PIN jika workspace dikunci PIN'
                              }
                              value={teacherPinInput}
                              onChange={(e) => {
                                setTeacherPinInput(e.target.value);
                                saveTeacherSyncPin(e.target.value);
                              }}
                              style={{ fontSize: 12, padding: '5px 10px', maxWidth: 220 }}
                            />
                          </div>
                          {!isSchoolLicenseActive && lastSyncErrorDetail?.statusCode === 403 && (
                            <span style={{ fontSize: 11, color: '#b45309', lineHeight: 1.4 }}>
                              Workspace Cloud pada lisensi ini sebelumnya dikunci PIN. Masukkan PIN Cloud Sync Anda lalu klik Simpan/Ambil Riwayat.
                            </span>
                          )}
                        </div>
                      );
                    })()}

                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        disabled={isSyncingCloud}
                        onClick={async () => {
                          setRecoveryFeedback(null);
                          setIsSyncingCloud(true);
                          try {
                            const res = await pushWorkspaceToCloud(quota.licenseKey, teacherPinInput);
                            if (!res.ok && res.statusCode === 403) {
                              setShowOptionalIndividualPinInput(true);
                            }
                            refreshCloudSyncSnapshot();
                            setStatusMessage({ text: res.message, isError: !res.ok });
                          } finally {
                            setIsSyncingCloud(false);
                          }
                        }}
                        className="btn btn-sm btn-primary"
                        style={{ fontSize: 12 }}
                      >
                        ☁️ Simpan Riwayat ke Cloud Sekarang
                      </button>

                      <button
                        type="button"
                        disabled={isSyncingCloud}
                        onClick={async () => {
                          setRecoveryFeedback(null);
                          setIsSyncingCloud(true);
                          try {
                            const res = await pullWorkspaceFromCloud(quota.licenseKey, teacherPinInput);
                            if (!res.ok && res.statusCode === 403) {
                              setShowOptionalIndividualPinInput(true);
                            }
                            refreshCloudSyncSnapshot();
                            setStatusMessage({ text: res.message, isError: !res.ok });
                            if (res.ok && res.found && onRestoredFromCloud) {
                              onRestoredFromCloud();
                            }
                          } finally {
                            setIsSyncingCloud(false);
                          }
                        }}
                        className="btn btn-sm btn-outline"
                        style={{ fontSize: 12, background: '#ffffff' }}
                      >
                        🔄 Ambil Riwayat dari Perangkat Lain (HP/Laptop)
                      </button>
                    </div>

                    {/* Panel Pemulihan & Migrasi Keamanan PIN Legacy */}
                    {pendingPinRecovery && (
                      <form
                        onSubmit={handleSubmitLegacyRecovery}
                        data-testid="cloud-pin-recovery-panel"
                        style={{
                          marginTop: 4,
                          padding: '12px 14px',
                          background: '#fffbeb',
                          border: '1px solid #fcd34d',
                          borderRadius: 'var(--radius-sm)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 10,
                          width: '100%',
                          boxSizing: 'border-box',
                        }}
                      >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span style={{ fontSize: 12.5, fontWeight: 800, color: '#92400e', display: 'flex', alignItems: 'center', gap: 6 }}>
                            <Lock size={14} /> Pemulihan &amp; Verifikasi Ulang PIN Cloud Sync
                          </span>
                          <span style={{ fontSize: 11.5, color: '#78350f', lineHeight: 1.5 }}>
                            Masa transisi keamanan PIN lama telah berakhir. Data siswa, presensi, jurnal mengajar, nilai, dan e-Rapor Anda tetap aman dan tidak terhapus. Anda juga tidak perlu mengaktifkan ulang lisensi — silakan verifikasi ulang menggunakan PIN lama atau ganti ke PIN baru untuk melanjutkan sinkronisasi:
                          </span>
                        </div>

                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            data-testid="recovery-mode-reverify"
                            disabled={isSyncingCloud}
                            onClick={() => {
                              setRecoveryMode('reverify');
                              setRecoveryFeedback(null);
                            }}
                            style={{
                              flex: '1 1 165px',
                              padding: '7px 10px',
                              borderRadius: 6,
                              fontSize: 11.5,
                              fontWeight: 700,
                              cursor: 'pointer',
                              border:
                                recoveryMode === 'reverify'
                                  ? '1.5px solid #d97706'
                                  : '1px solid #cbd5e1',
                              background: recoveryMode === 'reverify' ? '#fef3c7' : '#ffffff',
                              color: '#78350f',
                            }}
                          >
                            1. Verifikasi Ulang PIN Lama
                          </button>
                          <button
                            type="button"
                            data-testid="recovery-mode-replace"
                            disabled={isSyncingCloud}
                            onClick={() => {
                              setRecoveryMode('replace');
                              setRecoveryFeedback(null);
                            }}
                            style={{
                              flex: '1 1 165px',
                              padding: '7px 10px',
                              borderRadius: 6,
                              fontSize: 11.5,
                              fontWeight: 700,
                              cursor: 'pointer',
                              border:
                                recoveryMode === 'replace'
                                  ? '1.5px solid #2563eb'
                                  : '1px solid #cbd5e1',
                              background: recoveryMode === 'replace' ? '#eff6ff' : '#ffffff',
                              color: '#1e3a8a',
                            }}
                          >
                            2. Verifikasi &amp; Ganti ke PIN Baru
                          </button>
                        </div>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <label
                              htmlFor="recovery-current-pin"
                              style={{ fontSize: 11.5, fontWeight: 700, color: '#78350f' }}
                            >
                              PIN Guru Lama / Saat Ini
                            </label>
                            <input
                              id="recovery-current-pin"
                              data-testid="recovery-current-pin-input"
                              type="password"
                              autoComplete="off"
                              spellCheck={false}
                              disabled={isSyncingCloud}
                              className="form-input"
                              placeholder="Masukkan PIN lama Anda"
                              value={recoveryCurrentPin}
                              onChange={(e) => setRecoveryCurrentPin(e.target.value)}
                              style={{
                                fontSize: 12,
                                padding: '7px 10px',
                                width: '100%',
                                boxSizing: 'border-box',
                                background: '#ffffff',
                              }}
                            />
                          </div>

                          {recoveryMode === 'replace' && (
                            <div
                              style={{
                                display: 'grid',
                                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                                gap: 8,
                              }}
                            >
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                <label
                                  htmlFor="recovery-new-pin"
                                  style={{ fontSize: 11.5, fontWeight: 700, color: '#1e3a8a' }}
                                >
                                  PIN Guru Baru (Min. 2 karakter)
                                </label>
                                <input
                                  id="recovery-new-pin"
                                  data-testid="recovery-new-pin-input"
                                  type="password"
                                  autoComplete="off"
                                  spellCheck={false}
                                  disabled={isSyncingCloud}
                                  className="form-input"
                                  placeholder="Masukkan PIN baru"
                                  value={recoveryNewPin}
                                  onChange={(e) => setRecoveryNewPin(e.target.value)}
                                  style={{
                                    fontSize: 12,
                                    padding: '7px 10px',
                                    width: '100%',
                                    boxSizing: 'border-box',
                                    background: '#ffffff',
                                  }}
                                />
                              </div>

                              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                <label
                                  htmlFor="recovery-confirm-pin"
                                  style={{ fontSize: 11.5, fontWeight: 700, color: '#1e3a8a' }}
                                >
                                  Konfirmasi PIN Guru Baru
                                </label>
                                <input
                                  id="recovery-confirm-pin"
                                  data-testid="recovery-confirm-pin-input"
                                  type="password"
                                  autoComplete="off"
                                  spellCheck={false}
                                  disabled={isSyncingCloud}
                                  className="form-input"
                                  placeholder="Ulangi PIN baru"
                                  value={recoveryConfirmPin}
                                  onChange={(e) => setRecoveryConfirmPin(e.target.value)}
                                  style={{
                                    fontSize: 12,
                                    padding: '7px 10px',
                                    width: '100%',
                                    boxSizing: 'border-box',
                                    background: '#ffffff',
                                  }}
                                />
                              </div>
                            </div>
                          )}
                        </div>

                        {recoveryFeedback && (
                          <div
                            data-testid="recovery-feedback-alert"
                            style={{
                              padding: '8px 10px',
                              borderRadius: 6,
                              fontSize: 11.5,
                              fontWeight: 600,
                              lineHeight: 1.45,
                              background: recoveryFeedback.isError ? '#fef2f2' : '#ecfdf5',
                              border: `1px solid ${recoveryFeedback.isError ? '#fecaca' : '#a7f3d0'}`,
                              color: recoveryFeedback.isError ? '#b91c1c' : '#065f46',
                            }}
                          >
                            {recoveryFeedback.text}
                          </div>
                        )}

                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                          <button
                            type="submit"
                            data-testid="recovery-submit-button"
                            disabled={isSyncingCloud}
                            className="btn btn-sm btn-primary"
                            style={{ fontSize: 12 }}
                          >
                            {isSyncingCloud
                              ? '⏳ Memproses Verifikasi...'
                              : recoveryMode === 'replace'
                              ? '🔒 Verifikasi, Perbarui PIN & Lanjutkan Sync'
                              : '✓ Verifikasi PIN Lama & Lanjutkan Sync'}
                          </button>
                        </div>
                      </form>
                    )}

                    {/* Panel Resolusi Konflik Sinkronisasi */}
                    {pendingConflict && (
                      <div
                        data-testid="cloud-conflict-panel"
                        style={{
                          marginTop: 4,
                          padding: '12px 14px',
                          background: '#fff1f2',
                          border: '1px solid #fecdd3',
                          borderRadius: 'var(--radius-sm)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 10,
                        }}
                      >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <span style={{ fontSize: 12.5, fontWeight: 800, color: '#9f1239' }}>
                            ⚠️ Panel Resolusi Konflik Sinkronisasi (Server Revisi #{pendingConflict.serverRevision})
                          </span>
                          <span style={{ fontSize: 11.5, color: '#881337', lineHeight: 1.45 }}>
                            Perangkat lain ({pendingConflict.lastDeviceId || 'Perangkat Lain'}) telah menyimpan revisi lebih baru
                            {pendingConflict.serverUpdatedAt
                              ? ` pada ${new Date(pendingConflict.serverUpdatedAt).toLocaleString('id-ID')}`
                              : ''}
                            , sementara perangkat ini berbasis Revisi #{pendingConflict.baseRevision ?? 0}. Pilih cara penyelesaian agar tidak ada data yang hilang diam-diam:
                          </span>
                        </div>

                        {pendingConflict.autoMergedSummary.length > 0 && (
                          <div
                            style={{
                              background: '#ecfdf5',
                              border: '1px solid #a7f3d0',
                              borderRadius: 6,
                              padding: '8px 10px',
                              fontSize: 11,
                              color: '#065f46',
                            }}
                          >
                            <strong>Perubahan non-bentrok siap digabung otomatis:</strong>
                            <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
                              {pendingConflict.autoMergedSummary.map((line, idx) => (
                                <li key={idx}>{line}</li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {pendingConflict.conflicts.length > 0 && (
                          <div
                            style={{
                              maxHeight: 230,
                              overflowY: 'auto',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 8,
                            }}
                          >
                            {pendingConflict.conflicts.map((item) => {
                              const selectedChoice =
                                conflictChoices[item.id] || item.defaultChoice || 'local';
                              return (
                                <div
                                  key={item.id}
                                  data-testid={`conflict-item-${item.id}`}
                                  style={{
                                    background: '#ffffff',
                                    border: '1px solid #fecdd3',
                                    borderRadius: 6,
                                    padding: '8px 10px',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: 6,
                                  }}
                                >
                                  <div style={{ fontSize: 11.5, fontWeight: 700, color: '#1e293b' }}>
                                    {item.label} <span style={{ color: '#64748b', fontWeight: 500 }}>({item.fieldLabel})</span>
                                  </div>
                                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setConflictChoices((prev) => ({
                                          ...prev,
                                          [item.id]: 'local',
                                        }))
                                      }
                                      style={{
                                        flex: '1 1 140px',
                                        textAlign: 'left',
                                        padding: '6px 8px',
                                        borderRadius: 6,
                                        fontSize: 11,
                                        cursor: 'pointer',
                                        border:
                                          selectedChoice === 'local'
                                            ? '1.5px solid #2563eb'
                                            : '1px solid #cbd5e1',
                                        background: selectedChoice === 'local' ? '#eff6ff' : '#f8fafc',
                                        color: '#0f172a',
                                      }}
                                    >
                                      <strong>Versi Perangkat Ini:</strong>{' '}
                                      {formatConflictPreviewValue(item.localValue)}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setConflictChoices((prev) => ({
                                          ...prev,
                                          [item.id]: 'server',
                                        }))
                                      }
                                      style={{
                                        flex: '1 1 140px',
                                        textAlign: 'left',
                                        padding: '6px 8px',
                                        borderRadius: 6,
                                        fontSize: 11,
                                        cursor: 'pointer',
                                        border:
                                          selectedChoice === 'server'
                                            ? '1.5px solid #059669'
                                            : '1px solid #cbd5e1',
                                        background: selectedChoice === 'server' ? '#ecfdf5' : '#f8fafc',
                                        color: '#0f172a',
                                      }}
                                    >
                                      <strong>Versi Cloud:</strong>{' '}
                                      {formatConflictPreviewValue(item.serverValue)}
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            disabled={isSyncingCloud}
                            onClick={async () => {
                              setIsSyncingCloud(true);
                              try {
                                const res = await resolveCloudConflict('merge_safe', {
                                  choices: conflictChoices,
                                  allowDefaultForUnchosen: true,
                                });
                                refreshCloudSyncSnapshot();
                                setStatusMessage({ text: res.message, isError: !res.ok });
                                if (res.ok && onRestoredFromCloud) {
                                  onRestoredFromCloud();
                                }
                              } finally {
                                setIsSyncingCloud(false);
                              }
                            }}
                            className="btn btn-sm btn-primary"
                            style={{ fontSize: 11.5 }}
                          >
                            Gabungkan Aman (Safe Merge)
                          </button>

                          <button
                            type="button"
                            disabled={isSyncingCloud}
                            onClick={async () => {
                              setIsSyncingCloud(true);
                              try {
                                const res = await resolveCloudConflict('use_server');
                                refreshCloudSyncSnapshot();
                                setStatusMessage({ text: res.message, isError: !res.ok });
                                if (res.ok && onRestoredFromCloud) {
                                  onRestoredFromCloud();
                                }
                              } finally {
                                setIsSyncingCloud(false);
                              }
                            }}
                            className="btn btn-sm btn-outline"
                            style={{ fontSize: 11.5, background: '#ffffff' }}
                          >
                            Gunakan Versi Cloud (Rev #{pendingConflict.serverRevision})
                          </button>

                          <button
                            type="button"
                            disabled={isSyncingCloud}
                            onClick={async () => {
                              setIsSyncingCloud(true);
                              try {
                                const res = await resolveCloudConflict('force_local');
                                refreshCloudSyncSnapshot();
                                setStatusMessage({ text: res.message, isError: !res.ok });
                              } finally {
                                setIsSyncingCloud(false);
                              }
                            }}
                            className="btn btn-sm btn-outline"
                            style={{
                              fontSize: 11.5,
                              background: '#ffffff',
                              color: '#9f1239',
                              borderColor: '#fda4af',
                            }}
                          >
                            Pertahankan Versi Perangkat Ini
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Backup Otomatis Pra-Konflik */}
                    {preConflictBackup && (
                      <div
                        data-testid="cloud-preconflict-backup"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          flexWrap: 'wrap',
                          gap: 8,
                          padding: '8px 10px',
                          background: '#f1f5f9',
                          border: '1px solid #cbd5e1',
                          borderRadius: 6,
                          fontSize: 11,
                          color: '#334155',
                        }}
                      >
                        <span>
                          Snapshot cadangan pra-konflik tersedia (
                          {new Date(preConflictBackup.savedAt).toLocaleTimeString('id-ID')})
                        </span>
                        <button
                          type="button"
                          disabled={isSyncingCloud}
                          onClick={() => {
                            const res = restorePreConflictBackup();
                            refreshCloudSyncSnapshot();
                            setStatusMessage({ text: res.message, isError: !res.ok });
                            if (res.ok && onRestoredFromCloud) {
                              onRestoredFromCloud();
                            }
                          }}
                          className="btn btn-sm btn-outline"
                          style={{ fontSize: 11, background: '#ffffff', padding: '3px 8px' }}
                        >
                          Pulihkan Snapshot Pra-Konflik
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* 3. Tombol Selesai & Opsi Ganti Kode / Keluar Lisensi Lokal */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={() => {
                        setShowChangeLicense((prev) => !prev);
                        setConfirmLogoutDevice(false);
                      }}
                      className="btn btn-outline btn-sm"
                      style={{ fontSize: 11.5, color: '#475569' }}
                    >
                      <Key size={13} />
                      {showChangeLicense
                        ? 'Sembunyikan Opsi Ganti Kode / Lihat Paket'
                        : 'Ganti Kode Lisensi / Lihat Paket'}
                    </button>

                    <button
                      type="button"
                      data-testid="license-logout-device-btn"
                      onClick={() => {
                        setConfirmLogoutDevice((prev) => !prev);
                        setShowChangeLicense(false);
                      }}
                      className="btn btn-outline btn-sm"
                      style={{
                        fontSize: 11.5,
                        color: '#9f1239',
                        borderColor: '#fecdd3',
                        background: '#fff1f2',
                      }}
                    >
                      <LogOut size={13} aria-hidden="true" />
                      Keluar Lisensi di Perangkat Ini
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={onClose}
                    className="btn btn-success"
                    style={{ padding: '9px 20px', fontSize: 13, fontWeight: 800 }}
                  >
                    ✓ Selesai & Lanjutkan Buat Perangkat Ajar
                  </button>
                </div>

                {confirmLogoutDevice && (
                  <div
                    data-testid="license-logout-confirm-panel"
                    style={{
                      background: '#fff1f2',
                      border: '1px solid #fecdd3',
                      borderRadius: 'var(--radius-md)',
                      padding: '12px 14px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <div style={{ fontSize: 12.5, fontWeight: 800, color: '#9f1239' }}>
                      Konfirmasi Keluar Lisensi di Peramban Ini
                    </div>
                    <ul
                      style={{
                        margin: 0,
                        paddingLeft: 18,
                        fontSize: 11.5,
                        color: '#881337',
                        lineHeight: 1.5,
                      }}
                    >
                      <li>Peramban ini akan kembali ke <strong>Mode Pratinjau</strong>.</li>
                      <li>
                        Data sekolah, siswa, presensi, jurnal, nilai, dan bank soal lokal <strong>tetap aman</strong> (tidak dihapus).
                      </li>
                      <li>
                        Demi kebijakan anti-berbagi, kuota perangkat pada server tetap tercatat; kode lisensi yang sama dapat diaktifkan kembali di perangkat ini kapan saja.
                      </li>
                    </ul>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        onClick={() => setConfirmLogoutDevice(false)}
                        className="btn btn-outline btn-sm"
                        style={{ fontSize: 11.5, background: '#ffffff' }}
                      >
                        Batal
                      </button>
                      <button
                        type="button"
                        data-testid="license-logout-confirm-btn"
                        onClick={() => {
                          saveTeacherSyncPin('');
                          setTeacherPinInput('');
                          const previewQuota = deactivateLicenseOnThisDevice();
                          onUpdateQuota(previewQuota);
                          setShowChangeLicense(false);
                          setConfirmLogoutDevice(false);
                          refreshCloudSyncSnapshot();
                          setStatusMessage({
                            text: 'Lisensi berhasil dinonaktifkan pada peramban ini (Mode Pratinjau). Data akademik lokal tetap aman dan tidak dihapus.',
                            isError: false,
                          });
                        }}
                        className="btn btn-sm"
                        style={{
                          fontSize: 11.5,
                          fontWeight: 800,
                          background: '#be123c',
                          color: '#ffffff',
                          border: '1px solid #9f1239',
                        }}
                      >
                        Ya, Keluar ke Mode Pratinjau
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}

            {/* TAMPILKAN PILIHAN 2 PAKET RESMI & FORM INPUT KODE HANYA JIKA BELUM AKTIVASI ATAU KLIK "GANTI KODE" */}
            {(!isUnlocked || showChangeLicense) && (
              <>
                {/* 1. Pilihan 2 Paket Resmi (AsesMerdeka Personal & AsesMerdeka Mitra) */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
                  {PUBLIC_VISIBLE_PLAN_IDS.map((planKey) => {
                    const plan = ONE_TIME_PLANS[planKey];
                    const isSelected = safeSelectedPlanId === planKey;
                    const isResellerPlan = planKey === 'reseller_one_time';

                    let cardBorder = '1px solid var(--border-subtle)';
                    let cardBg = '#ffffff';
                    if (isSelected) {
                      cardBorder = isResellerPlan ? '2px solid #059669' : '2px solid #2563eb';
                      cardBg = isResellerPlan ? '#ecfdf5' : '#eff6ff';
                    }

                    return (
                      <div
                        key={plan.id}
                        data-testid={`license-plan-card-${plan.id}`}
                        onClick={() => setSelectedPlanId(plan.id)}
                        style={{
                          border: cardBorder,
                          background: cardBg,
                          padding: '16px',
                          borderRadius: 'var(--radius-md)',
                          cursor: 'pointer',
                          position: 'relative',
                          transition: 'all 0.15s ease',
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'space-between',
                          gap: 12,
                        }}
                      >
                        <div>
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 800,
                              padding: '3px 9px',
                              borderRadius: 99,
                              background: isResellerPlan ? '#d1fae5' : '#dbeafe',
                              color: isResellerPlan ? '#065f46' : '#1e40af',
                              display: 'inline-block',
                              marginBottom: 8,
                            }}
                          >
                            {plan.label}
                          </span>

                          <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--text-main)' }}>{plan.name}</div>

                          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, margin: '6px 0 4px', flexWrap: 'wrap' }}>
                            <span
                              style={{
                                fontSize: 21,
                                fontWeight: 900,
                                color: isResellerPlan ? '#059669' : '#2563eb',
                              }}
                            >
                              {plan.priceFormatted}
                            </span>
                            <span style={{ fontSize: 11, color: '#0f172a', fontWeight: 700 }}>
                              • {isResellerPlan ? 'Sekali Bayar' : '12 Bulan (365 Hari)'}
                            </span>
                          </div>

                          <p style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 8, lineHeight: 1.45 }}>
                            {plan.subtitle}
                          </p>

                          <div
                            style={{
                              fontSize: 11.5,
                              fontWeight: 700,
                              color: isResellerPlan ? '#065f46' : '#1e3a8a',
                              background: isResellerPlan ? '#ecfdf5' : '#f8fafc',
                              border: `1px solid ${isResellerPlan ? '#a7f3d0' : '#e2e8f0'}`,
                              borderRadius: 8,
                              padding: '6px 10px',
                              marginBottom: 10,
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                            }}
                          >
                            <Users size={13} style={{ flexShrink: 0 }} aria-hidden="true" />
                            <span>{plan.targetAudience}</span>
                          </div>

                          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 11.5, color: '#334155' }}>
                            {plan.features.map((feat, idx) => (
                              <div key={idx} style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
                                <CheckCircle2
                                  size={13}
                                  color={isResellerPlan ? '#059669' : '#2563eb'}
                                  style={{ marginTop: 2, flexShrink: 0 }}
                                />
                                <span>{feat}</span>
                              </div>
                            ))}
                          </div>

                          {plan.clarificationNote && (
                            <div
                              data-testid="reseller-non-deposit-clarification"
                              style={{
                                marginTop: 10,
                                padding: '8px 10px',
                                borderRadius: 8,
                                background: '#ffffff',
                                border: '1px solid #6ee7b7',
                                color: '#065f46',
                                fontSize: 11,
                                fontWeight: 600,
                                lineHeight: 1.45,
                              }}
                            >
                              {plan.clarificationNote}{' '}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openLegalDocument('partner');
                                }}
                                style={{
                                  background: 'none',
                                  border: 'none',
                                  padding: 0,
                                  color: '#047857',
                                  fontWeight: 800,
                                  textDecoration: 'underline',
                                  cursor: 'pointer',
                                  fontSize: 11,
                                }}
                              >
                                Lihat Ketentuan Program Mitra
                              </button>
                            </div>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenPurchaseFlow(plan.id);
                          }}
                          className={`btn ${isResellerPlan ? 'btn-success' : 'btn-primary'}`}
                          style={{
                            width: '100%',
                            minHeight: 44,
                            padding: '10px 14px',
                            fontSize: 13,
                            fontWeight: 800,
                            whiteSpace: 'normal',
                            lineHeight: 1.35,
                            textAlign: 'center',
                          }}
                        >
                          <MessageCircle size={15} style={{ flexShrink: 0 }} aria-hidden="true" />
                          <span>
                            {isResellerPlan
                              ? `Gabung Program Mitra (${plan.priceFormatted})`
                              : `Pilih ${plan.name} (${plan.priceFormatted})`}
                          </span>
                        </button>
                      </div>
                    );
                  })}
                </div>

                {/* 2. Info Kanal Pemesanan & Tautan Dokumen Ketentuan */}
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', textAlign: 'center', lineHeight: 1.55 }}>
                  <div>
                    Pemesanan saat ini dilayani melalui WhatsApp Admin resmi. Dengan memesan atau mengaktifkan kode lisensi, Anda menyetujui ketentuan berikut:
                  </div>
                  <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 10, flexWrap: 'wrap', marginTop: 4 }}>
                    <button
                      type="button"
                      data-testid="license-legal-link-terms"
                      onClick={() => openLegalDocument('terms')}
                      style={{ background: 'none', border: 'none', padding: 0, color: '#1d4ed8', fontWeight: 700, textDecoration: 'underline', cursor: 'pointer', fontSize: 11.5 }}
                    >
                      Syarat &amp; Ketentuan
                    </button>
                    <span style={{ color: '#cbd5e1' }}>·</span>
                    <button
                      type="button"
                      data-testid="license-legal-link-privacy"
                      onClick={() => openLegalDocument('privacy')}
                      style={{ background: 'none', border: 'none', padding: 0, color: '#1d4ed8', fontWeight: 700, textDecoration: 'underline', cursor: 'pointer', fontSize: 11.5 }}
                    >
                      Kebijakan Privasi
                    </button>
                    <span style={{ color: '#cbd5e1' }}>·</span>
                    <button
                      type="button"
                      data-testid="license-legal-link-partner"
                      onClick={() => openLegalDocument('partner')}
                      style={{ background: 'none', border: 'none', padding: 0, color: '#047857', fontWeight: 700, textDecoration: 'underline', cursor: 'pointer', fontSize: 11.5 }}
                    >
                      Ketentuan Program Mitra
                    </button>
                  </div>
                </div>

                {/* 3. Kolom Aktivasi Kode Lisensi */}
                <div
                  style={{
                    background: '#f8fafc',
                    border: '1px solid #cbd5e1',
                    borderRadius: 'var(--radius-md)',
                    padding: 16,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                      <Key size={15} color="#2563eb" />
                      <h3 style={{ fontSize: 13.5, fontWeight: 800, color: 'var(--text-main)' }}>
                        {isUnlocked
                          ? 'Ganti Kode Lisensi Resmi:'
                          : 'Sudah Membayar / Punya Kode Lisensi? Masukkan Kode Lisensi:'}
                      </h3>
                    </div>
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 700,
                        background: '#eff6ff',
                        color: '#1e40af',
                        padding: '2px 8px',
                        borderRadius: 99,
                        border: '1px solid #bfdbfe',
                      }}
                    >
                      Maks. {maxIndividuSeats} Perangkat Pribadi
                    </span>
                  </div>
                  <p style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 12 }}>
                    Satu kode dapat digunakan hingga {maxIndividuSeats} perangkat pribadi (misalnya 1 Laptop dan 1 HP).
                  </p>

                  <form onSubmit={handleActivate} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <input
                        type="text"
                        className="form-input"
                        placeholder="Contoh: ASM-RG26-XXXX-XXXX-XXXX"
                        value={licenseInput}
                        onChange={(e) => setLicenseInput(e.target.value)}
                        style={{ fontSize: 13, fontFamily: 'monospace', flex: 1, minWidth: 210 }}
                        required
                      />
                      <button
                        type="submit"
                        disabled={isActivating}
                        className="btn btn-success"
                        style={{ whiteSpace: 'nowrap', padding: '10px 18px', fontWeight: 800 }}
                      >
                        {isActivating ? 'Memverifikasi & Sinkron...' : 'Aktivasi & Sinkronkan'}
                      </button>
                    </div>

                    {/* Jika kode sekolah lama atau currently sekolah tier, tampilkan input Nama/PIN Guru untuk pemisah data Cloud */}
                    {(isSchoolCollectiveLicenseCode(licenseInput) ||
                      quota.tier === 'sekolah' ||
                      quota.tier === 'sekolah_pro') && (
                      <div
                        style={{
                          background: '#ecfdf5',
                          border: '1px solid #a7f3d0',
                          borderRadius: 8,
                          padding: '10px 12px',
                        }}
                      >
                        <label
                          style={{
                            display: 'block',
                            fontSize: 11.5,
                            fontWeight: 800,
                            color: '#065f46',
                            marginBottom: 4,
                          }}
                        >
                          👤 Nama Singkat / PIN Pribadi Guru (Khusus Lisensi Sekolah 25 Guru):
                        </label>
                        <input
                          type="text"
                          className="form-input"
                          placeholder="Contoh: FAJAR_MATEMATIKA atau FAJAR88"
                          value={teacherPinInput}
                          onChange={(e) => {
                            setTeacherPinInput(e.target.value);
                            saveTeacherSyncPin(e.target.value);
                          }}
                          style={{ fontSize: 12.5, padding: '7px 10px', background: '#ffffff' }}
                          required={isSchoolCollectiveLicenseCode(licenseInput)}
                        />
                        <div style={{ fontSize: 11, color: '#047857', marginTop: 4 }}>
                          Digunakan agar riwayat kelas & soal Anda di HP dan Laptop tersinkronisasi khusus milik Anda sendiri tanpa tertukar dengan 24 guru lain di sekolah.
                        </div>
                      </div>
                    )}
                  </form>

                  {/* Self-Service Klaim Pesanan Lynk.id (Ref ID + OTP Email) */}
                  <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px dashed #cbd5e1' }}>
                    <button
                      type="button"
                      data-testid="btn-toggle-lynk-claim"
                      onClick={() => {
                        setShowLynkClaimPanel((prev) => !prev);
                        setClaimFeedback(null);
                      }}
                      style={{
                        background: 'none',
                        border: 'none',
                        padding: 0,
                        fontSize: 11.5,
                        fontWeight: 700,
                        color: '#1d4ed8',
                        textDecoration: 'underline',
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      {showLynkClaimPanel
                        ? 'Sembunyikan panel Klaim Pesanan Lynk.id'
                        : 'Sudah bayar di Lynk.id tapi belum menerima email? Klaim Pesanan dengan Ref ID'}
                    </button>

                    {showLynkClaimPanel && (
                      <div
                        data-testid="lynk-claim-panel"
                        style={{
                          marginTop: 10,
                          background: '#ffffff',
                          border: '1px solid #bfdbfe',
                          borderRadius: 8,
                          padding: 12,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                        }}
                      >
                        <div style={{ fontSize: 12, fontWeight: 800, color: '#1e3a8a' }}>
                          Klaim Mandiri Kode Lisensi Lynk.id
                        </div>
                        <div style={{ fontSize: 11.5, color: '#475569', lineHeight: 1.45 }}>
                          Masukkan Nomor Pesanan (Ref ID) dari bukti pembayaran Lynk.id dan email pembelian Anda untuk menerima kode OTP 6 digit.
                        </div>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          <input
                            type="text"
                            data-testid="input-lynk-claim-ref"
                            className="form-input"
                            placeholder="Nomor Pesanan / Ref ID"
                            value={claimRefId}
                            onChange={(e) => setClaimRefId(e.target.value)}
                            disabled={claimBusy}
                            style={{ fontSize: 12, flex: '1 1 170px', minWidth: 160, fontFamily: 'monospace' }}
                          />
                          <input
                            type="email"
                            data-testid="input-lynk-claim-email"
                            className="form-input"
                            placeholder="Email pembelian di Lynk.id"
                            value={claimEmail}
                            onChange={(e) => setClaimEmail(e.target.value)}
                            disabled={claimBusy}
                            style={{ fontSize: 12, flex: '1 1 190px', minWidth: 180 }}
                          />
                          <button
                            type="button"
                            data-testid="btn-request-lynk-otp"
                            disabled={claimBusy || !claimRefId.trim() || !claimEmail.trim()}
                            onClick={handleRequestClaimOtp}
                            className="btn btn-primary btn-sm"
                            style={{ fontSize: 11.5, whiteSpace: 'nowrap', minHeight: 38 }}
                          >
                            {claimBusy ? 'Memproses...' : 'Kirim Kode OTP ke Email'}
                          </button>
                        </div>

                        {claimOtpSent && (
                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                            <input
                              type="text"
                              inputMode="numeric"
                              maxLength={6}
                              data-testid="input-lynk-claim-otp"
                              className="form-input"
                              placeholder="OTP 6 digit"
                              value={claimOtp}
                              onChange={(e) => setClaimOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                              disabled={claimBusy}
                              style={{ fontSize: 13, fontFamily: 'monospace', letterSpacing: 3, width: 140 }}
                            />
                            <button
                              type="button"
                              data-testid="btn-verify-lynk-otp"
                              disabled={claimBusy || claimOtp.length !== 6}
                              onClick={handleVerifyClaimOtp}
                              className="btn btn-success btn-sm"
                              style={{ fontSize: 11.5, whiteSpace: 'nowrap', minHeight: 38 }}
                            >
                              {claimBusy ? 'Memverifikasi...' : 'Verifikasi & Ambil Kode Lisensi'}
                            </button>
                          </div>
                        )}

                        {claimFeedback && (
                          <div
                            data-testid="lynk-claim-feedback"
                            role={claimFeedback.isError ? 'alert' : 'status'}
                            style={{
                              padding: '7px 10px',
                              borderRadius: 6,
                              fontSize: 11.5,
                              fontWeight: 600,
                              lineHeight: 1.45,
                              background: claimFeedback.isError ? '#fef2f2' : '#ecfdf5',
                              border: `1px solid ${claimFeedback.isError ? '#fecaca' : '#a7f3d0'}`,
                              color: claimFeedback.isError ? '#b91c1c' : '#065f46',
                            }}
                          >
                            {claimFeedback.text}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 2: BYOK (HANYA MUNCUL JIKA SUDAH PRO) */}
        {activeSubTab === 'byok' && isPro && (
          <div
            style={{
              background: '#f8fafc',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              padding: 16,
            }}
          >
            <h3 style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-main)', marginBottom: 6 }}>
              Kustomisasi Google Gemini API Key (Opsional)
            </h3>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12 }}>
              Anda dapat menghubungkan kunci Google Gemini API pribadi untuk kecepatan pemrosesan kustom.
            </p>

            <form onSubmit={handleSaveApiKey} style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
              <input
                type="password"
                className="form-input"
                placeholder="AIzaSy..."
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                style={{ fontSize: 13 }}
              />
              <button type="submit" className="btn btn-secondary" style={{ whiteSpace: 'nowrap', padding: '0 16px' }}>
                Simpan Key
              </button>
            </form>

            <div style={{ fontSize: 11 }}>
              <a
                href="https://aistudio.google.com/app/apikey"
                target="_blank"
                rel="noreferrer"
                style={{ color: '#2563eb', fontWeight: 600, textDecoration: 'none' }}
              >
                Kelola API Key di Google AI Studio &rarr;
              </a>
            </div>
          </div>
        )}
      </motion.div>

      {/* MODAL PEMBERITAHUAN PEMBELIAN WHATSAPP ADMIN */}
      {whatsAppModalPlan && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Pembelian Online Sementara Belum Tersedia"
          data-testid="whatsapp-purchase-modal"
          onClick={() => setWhatsAppModalPlanId(null)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.7)',
            backdropFilter: 'blur(4px)',
            zIndex: 1100,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 14,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: '#ffffff',
              borderRadius: 16,
              border: '1px solid #cbd5e1',
              boxShadow: '0 24px 48px -12px rgba(15, 23, 42, 0.28)',
              maxWidth: 520,
              width: '100%',
              maxHeight: '90dvh',
              overflowY: 'auto',
              padding: '22px 20px',
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
              boxSizing: 'border-box',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                <div
                  style={{
                    width: 40,
                    height: 40,
                    borderRadius: 11,
                    background: '#eff6ff',
                    border: '1px solid #bfdbfe',
                    color: '#1d4ed8',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <Info size={20} aria-hidden="true" />
                </div>
                <div>
                  <h3 style={{ fontSize: 17, fontWeight: 800, color: '#0f172a', margin: 0, lineHeight: 1.3 }}>
                    {lynkCheckoutUrl
                      ? 'Lanjutkan Pembayaran Resmi'
                      : 'Pembelian Online Sementara Belum Tersedia'}
                  </h3>
                  <p style={{ fontSize: 12, color: '#64748b', margin: '3px 0 0' }}>
                    {lynkCheckoutUrl
                      ? 'Checkout aman melalui Lynk.id — kode lisensi dikirim otomatis ke email pembelian'
                      : 'Pemesanan & aktivasi lisensi dibantu langsung oleh Admin resmi AsesMerdeka'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setWhatsAppModalPlanId(null)}
                aria-label="Tutup modal pembelian WhatsApp"
                style={{
                  background: '#f8fafc',
                  border: '1px solid #e2e8f0',
                  borderRadius: '50%',
                  width: 34,
                  height: 34,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  color: '#475569',
                  flexShrink: 0,
                }}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div
              style={{
                background: '#f8fafc',
                border: '1px solid #e2e8f0',
                borderRadius: 12,
                padding: '12px 14px',
                fontSize: 13.5,
                color: '#334155',
                lineHeight: 1.6,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <p style={{ margin: 0 }}>Terima kasih atas minat Anda menggunakan AsesMerdeka.</p>
              {lynkCheckoutUrl ? (
                <>
                  <p style={{ margin: 0 }}>
                    Klik tombol <strong>Bayar Otomatis via Lynk.id</strong> di bawah ini dan pastikan mengisi <strong>Nama, Email aktif, dan Nomor WhatsApp</strong> saat checkout.
                  </p>
                  <p style={{ margin: 0 }}>
                    Kode lisensi akan dikirim otomatis ke email Anda setelah pembayaran terkonfirmasi, atau dapat diambil kembali lewat menu <strong>Klaim Pesanan Lynk.id</strong> di panel aktivasi.
                  </p>
                </>
              ) : (
                <>
                  <p style={{ margin: 0 }}>
                    Saat ini pembayaran otomatis melalui website belum tersedia. Namun, Bapak/Ibu tetap dapat membeli lisensi AsesMerdeka dengan menghubungi Admin melalui WhatsApp.
                  </p>
                  <p style={{ margin: 0 }}>
                    Admin akan membantu menjelaskan paket, proses pembelian, dan aktivasi lisensi.
                  </p>
                </>
              )}
            </div>

            {/* Rincian Paket Pilihan */}
            <div
              data-testid="whatsapp-selected-plan-summary"
              style={{
                border: whatsAppModalPlan.id === 'reseller_one_time' ? '1.5px solid #10b981' : '1.5px solid #3b82f6',
                background: whatsAppModalPlan.id === 'reseller_one_time' ? '#ecfdf5' : '#eff6ff',
                borderRadius: 12,
                padding: '14px 16px',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                <strong style={{ fontSize: 15, color: '#0f172a' }}>{whatsAppModalPlan.name}</strong>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 800,
                    padding: '2px 8px',
                    borderRadius: 99,
                    background: '#ffffff',
                    color: whatsAppModalPlan.id === 'reseller_one_time' ? '#047857' : '#1d4ed8',
                    border: '1px solid currentColor',
                  }}
                >
                  {whatsAppModalPlan.label}
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                <span
                  style={{
                    fontSize: 20,
                    fontWeight: 900,
                    color: whatsAppModalPlan.id === 'reseller_one_time' ? '#047857' : '#1d4ed8',
                  }}
                >
                  {whatsAppModalPlan.priceFormatted}
                </span>
                <span style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>
                  • {whatsAppModalPlan.billingSummary}
                </span>
              </div>

              <div style={{ fontSize: 12.5, fontWeight: 600, color: '#1e293b' }}>
                Cakupan Pengguna: {whatsAppModalPlan.targetAudience}
              </div>

              {whatsAppModalPlan.clarificationNote && (
                <div
                  style={{
                    marginTop: 2,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: '#ffffff',
                    border: '1px solid #6ee7b7',
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: '#065f46',
                    lineHeight: 1.45,
                  }}
                >
                  {whatsAppModalPlan.clarificationNote}{' '}
                  <button
                    type="button"
                    onClick={() => openLegalDocument('partner')}
                    style={{
                      background: 'none',
                      border: 'none',
                      padding: 0,
                      color: '#047857',
                      fontWeight: 800,
                      textDecoration: 'underline',
                      cursor: 'pointer',
                      fontSize: 11.5,
                    }}
                  >
                    Baca Ketentuan Program Mitra
                  </button>
                </div>
              )}
            </div>

            {!whatsAppPurchaseUrl ? (
              <div
                role="alert"
                style={{
                  background: '#fef2f2',
                  border: '1px solid #fecaca',
                  color: '#b91c1c',
                  borderRadius: 10,
                  padding: '10px 12px',
                  fontSize: 12.5,
                  fontWeight: 600,
                }}
              >
                Kontak WhatsApp Admin belum terkonfigurasi. Hubungi pengelola melalui Pusat Bantuan atau periksa konfigurasi helper WhatsApp.
              </div>
            ) : (
              <div style={{ fontSize: 12, color: '#475569', lineHeight: 1.45 }}>
                Pesan otomatis sudah disiapkan dengan nama paket pilihan Anda dan masih dapat dibaca atau diubah sebelum dikirim di WhatsApp.
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {lynkCheckoutUrl && (
                <a
                  href={lynkCheckoutUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="btn-lynk-checkout"
                  className="btn btn-primary"
                  style={{
                    width: '100%',
                    minHeight: 46,
                    padding: '11px 16px',
                    fontSize: 14,
                    fontWeight: 800,
                    whiteSpace: 'normal',
                    lineHeight: 1.35,
                    textAlign: 'center',
                  }}
                >
                  <CreditCard size={17} style={{ flexShrink: 0 }} aria-hidden="true" />
                  <span>Bayar Otomatis via Lynk.id</span>
                  <ExternalLink size={14} style={{ flexShrink: 0 }} aria-hidden="true" />
                </a>
              )}

              {whatsAppPurchaseUrl ? (
                <a
                  href={whatsAppPurchaseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`btn ${lynkCheckoutUrl ? 'btn-outline' : 'btn-success'}`}
                  style={{
                    width: '100%',
                    minHeight: 46,
                    padding: '11px 16px',
                    fontSize: 14,
                    fontWeight: 800,
                    whiteSpace: 'normal',
                    lineHeight: 1.35,
                    textAlign: 'center',
                  }}
                >
                  <MessageCircle size={17} style={{ flexShrink: 0 }} aria-hidden="true" />
                  <span>{lynkCheckoutUrl ? 'Bantuan Admin via WhatsApp' : 'Hubungi Admin via WhatsApp'}</span>
                  <ExternalLink size={14} style={{ flexShrink: 0 }} aria-hidden="true" />
                </a>
              ) : (
                <button
                  type="button"
                  disabled
                  className="btn btn-outline"
                  style={{ width: '100%', minHeight: 46, fontWeight: 700, whiteSpace: 'normal' }}
                >
                  Hubungi Admin via WhatsApp (Kontak Belum Tersedia)
                </button>
              )}

              <button
                type="button"
                onClick={() => setWhatsAppModalPlanId(null)}
                className="btn btn-outline"
                style={{
                  width: '100%',
                  minHeight: 44,
                  padding: '10px 16px',
                  fontSize: 13.5,
                  fontWeight: 700,
                  whiteSpace: 'normal',
                }}
              >
                <ArrowLeft size={15} style={{ flexShrink: 0 }} aria-hidden="true" />
                <span>Kembali / Tutup</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {!onOpenLegalModal && (
        <LegalDocumentsModal
          isOpen={internalLegalModal.isOpen}
          initialTab={internalLegalModal.tab}
          onClose={() => setInternalLegalModal((prev) => ({ ...prev, isOpen: false }))}
        />
      )}
    </div>
  );
};
