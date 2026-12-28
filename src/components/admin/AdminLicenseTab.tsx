import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Key,
  Plus,
  RefreshCw,
  Search,
  Copy,
  Check,
  RotateCcw,
  Trash2,
  AlertCircle,
  CheckCircle2,
  Smartphone,
  Sparkles,
  Loader2,
  Layers,
  ShieldAlert,
  History,
  UserCheck,
  Ban,
} from 'lucide-react';
import type {
  AdminLicenseItem,
  AdminPlanType,
  CreateLicensePayload,
} from '../../types/admin';
import { ADMIN_ACTIVE_PLANS, ADMIN_PLANS, ADMIN_PLAN_META } from '../../types/admin';
import {
  fetchAdminLicenses,
  createAdminLicense,
  resetAdminLicenseSeats,
  deleteAdminLicense,
  manageSchoolTeacherSeatAdmin,
  renewAdminLicense,
  activateResellerAdmin,
  provisionResellerCustomerAdmin,
  suspendResellerAdmin,
  reactivateResellerAdmin,
  renewResellerCustomerAdmin,
} from '../../utils/adminService';

export interface AdminLicenseTabProps {
  adminPin: string;
}

function formatDate(isoString: string): string {
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return isoString || '-';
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
    return isoString || '-';
  }
}

function computeRenewalPreview(expiresAt?: string | null): {
  isCurrentlyActive: boolean;
  modeLabel: string;
  estimatedNewIso: string;
} {
  const oneYearMs = 365 * 24 * 60 * 60 * 1000;
  const nowMs = Date.now();
  const parsedMs =
    typeof expiresAt === 'string' && expiresAt.trim() ? Date.parse(expiresAt) : NaN;
  const isCurrentlyActive = !Number.isNaN(parsedMs) && parsedMs > nowMs;
  const estimatedNewIso = new Date(nowMs + oneYearMs).toISOString();
  const modeLabel = isCurrentlyActive
    ? 'Dihitung +365 hari sejak waktu server saat konfirmasi (renewal sebelum kedaluwarsa)'
    : 'Dihitung +365 hari sejak waktu server saat konfirmasi';
  return { isCurrentlyActive, modeLabel, estimatedNewIso };
}

export const AdminLicenseTab: React.FC<AdminLicenseTabProps> = ({ adminPin }) => {
  // Data State
  const [licenses, setLicenses] = useState<AdminLicenseItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [actionNotice, setActionNotice] = useState<{ text: string; isError: boolean } | null>(null);

  // Generator State
  const [selectedPlanType, setSelectedPlanType] = useState<AdminPlanType>('regular_annual');
  const [buyerLabel, setBuyerLabel] = useState('');
  const [paymentRefInput, setPaymentRefInput] = useState('');
  const [verificationNoteInput, setVerificationNoteInput] = useState('');
  const [selectedResellerId, setSelectedResellerId] = useState('');
  const [batchCount, setBatchCount] = useState<number>(1);
  const [customMaxSeats, setCustomMaxSeats] = useState<number | ''>('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [recentlyCreated, setRecentlyCreated] = useState<AdminLicenseItem[]>([]);
  const [copiedBatch, setCopiedBatch] = useState(false);

  // Search & Filter State
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'semua' | 'aktif' | 'belum_aktif'>('semua');
  const [planFilter, setPlanFilter] = useState<'semua' | AdminPlanType>('semua');
  const [roleFilter, setRoleFilter] = useState<
    | 'semua'
    | 'regular_annual'
    | 'reseller_active'
    | 'reseller_suspended'
    | 'reseller_customer'
    | 'legacy'
  >('semua');

  // Interactive Actions State
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [resetConfirmLicense, setResetConfirmLicense] = useState<AdminLicenseItem | null>(null);
  const [deleteConfirmLicense, setDeleteConfirmLicense] = useState<AdminLicenseItem | null>(null);
  const [manageSeatsLicense, setManageSeatsLicense] = useState<AdminLicenseItem | null>(null);
  const [suspendModalLicense, setSuspendModalLicense] = useState<AdminLicenseItem | null>(null);
  const [suspendReasonInput, setSuspendReasonInput] = useState('');
  const [reactivateModalLicense, setReactivateModalLicense] = useState<AdminLicenseItem | null>(null);
  const [reactivateReasonInput, setReactivateReasonInput] = useState('');
  const [auditModalLicense, setAuditModalLicense] = useState<AdminLicenseItem | null>(null);
  const [renewCustomerModalLicense, setRenewCustomerModalLicense] =
    useState<AdminLicenseItem | null>(null);
  const [customerRenewalRefInput, setCustomerRenewalRefInput] = useState('');
  const [customerRenewalReasonInput, setCustomerRenewalReasonInput] = useState('');
  const [customerRenewalCustomerRefInput, setCustomerRenewalCustomerRefInput] = useState('');
  const [customerRenewalResellerIdInput, setCustomerRenewalResellerIdInput] = useState('');
  const [renewCustomerModalError, setRenewCustomerModalError] = useState<string | null>(null);
  const [renewDirectModalLicense, setRenewDirectModalLicense] =
    useState<AdminLicenseItem | null>(null);
  const [directRenewalRefInput, setDirectRenewalRefInput] = useState('');
  const [directRenewalReasonInput, setDirectRenewalReasonInput] = useState('');
  const [renewDirectModalError, setRenewDirectModalError] = useState<string | null>(null);
  const [renewingCode, setRenewingCode] = useState<string | null>(null);
  const [isActionLoading, setIsActionLoading] = useState(false);

  // Load licenses on mount or pin change
  const loadLicenses = useCallback(async () => {
    if (!adminPin) return;
    setIsLoading(true);
    try {
      const res = await fetchAdminLicenses(adminPin);
      if (res.ok) {
        setLicenses(res.licenses || []);
      } else {
        setActionNotice({ text: res.message || 'Gagal memuat registri lisensi.', isError: true });
      }
    } catch (err) {
      setActionNotice({
        text: err instanceof Error ? err.message : 'Terjadi kegagalan jaringan saat memuat lisensi.',
        isError: true,
      });
    } finally {
      setIsLoading(false);
    }
  }, [adminPin]);

  useEffect(() => {
    loadLicenses();
  }, [loadLicenses]);

  // Handle Generator Submission
  const handleGenerateLicense = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanLabel = buyerLabel.trim();
    if (!cleanLabel) {
      setActionNotice({ text: 'Nama atau identifikasi pemesan wajib diisi sebagai identitas lisensi.', isError: true });
      return;
    }

    const count = Math.max(1, Math.min(100, Number(batchCount) || 1));
    const finalCustomSeats = typeof customMaxSeats === 'number' && customMaxSeats > 0 ? customMaxSeats : undefined;

    setIsGenerating(true);
    setActionNotice(null);

    try {
      if (selectedPlanType === 'reseller') {
        const cleanPaymentRef = paymentRefInput.trim();
        const res = cleanPaymentRef
          ? await activateResellerAdmin(adminPin, {
              label: cleanLabel,
              paymentRef: cleanPaymentRef,
              verificationNote: verificationNoteInput.trim() || undefined,
              verifiedAmount: 999000,
              customMaxSeats: finalCustomSeats,
            })
          : await createAdminLicense(adminPin, {
              planType: 'reseller',
              label: cleanLabel,
              count: 1,
              customMaxSeats: finalCustomSeats,
              verificationNote: verificationNoteInput.trim() || undefined,
            });

        if (res.ok && res.created.length > 0) {
          setRecentlyCreated(res.created);
          setBuyerLabel('');
          setPaymentRefInput('');
          setVerificationNoteInput('');
          setBatchCount(1);
          setCustomMaxSeats('');
          setActionNotice({
            text: res.idempotentReplay
              ? `Idempotent Replay: referensi pembayaran ${cleanPaymentRef} sudah terdaftar (${res.created[0].code}).`
              : res.message || `Hak Reseller berhasil diaktifkan untuk "${cleanLabel}"!`,
            isError: false,
          });
          await loadLicenses();
        } else {
          setActionNotice({ text: res.message || 'Gagal mengaktifkan hak reseller.', isError: true });
        }
        return;
      }

      if (selectedPlanType === 'reseller_customer') {
        const cleanResellerId = selectedResellerId.trim();
        if (!cleanResellerId) {
          setActionNotice({
            text: 'Pilih akun Reseller Aktif pemilik terlebih dahulu sebelum menerbitkan akses pelanggan.',
            isError: true,
          });
          return;
        }
        const res = await provisionResellerCustomerAdmin(adminPin, {
          resellerId: cleanResellerId,
          label: cleanLabel,
          count,
        });
        if (res.ok && res.created.length > 0) {
          setRecentlyCreated(res.created);
          setBuyerLabel('');
          setBatchCount(1);
          setCustomMaxSeats('');
          setActionNotice({
            text: res.message || `${res.created.length} kode pelanggan reseller berhasil diterbitkan (Rp0 ke reseller).`,
            isError: false,
          });
          await loadLicenses();
        } else {
          setActionNotice({
            text: res.message || 'Gagal menerbitkan akses pelanggan reseller.',
            isError: true,
          });
        }
        return;
      }

      const payload: CreateLicensePayload = {
        planType: selectedPlanType,
        label: cleanLabel,
        count,
        customMaxSeats: finalCustomSeats,
      };

      const res = await createAdminLicense(adminPin, payload);
      if (res.ok && res.created.length > 0) {
        setRecentlyCreated(res.created);
        setBuyerLabel('');
        setBatchCount(1);
        setCustomMaxSeats('');
        setActionNotice({
          text: `Berhasil membuat ${res.created.length} kode lisensi resmi untuk "${cleanLabel}"!`,
          isError: false,
        });
        await loadLicenses();
      } else {
        setActionNotice({
          text: res.message || 'Gagal membuat lisensi.',
          isError: true,
        });
      }
    } catch (err) {
      setActionNotice({
        text: err instanceof Error ? err.message : 'Terjadi kesalahan sistem saat membuat lisensi.',
        isError: true,
      });
    } finally {
      setIsGenerating(false);
    }
  };

  const handleExecuteSuspendReseller = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!suspendModalLicense) return;
    const reason = suspendReasonInput.trim();
    if (reason.length < 5) {
      setActionNotice({
        text: 'Alasan penangguhan reseller wajib diisi (minimal 5 karakter) untuk jejak audit.',
        isError: true,
      });
      return;
    }
    setIsActionLoading(true);
    setActionNotice(null);
    try {
      const res = await suspendResellerAdmin(adminPin, suspendModalLicense.code, reason);
      setActionNotice({ text: res.message, isError: !res.ok });
      if (res.ok) {
        setSuspendModalLicense(null);
        setSuspendReasonInput('');
        await loadLicenses();
      }
    } finally {
      setIsActionLoading(false);
    }
  };

  const handleExecuteReactivateReseller = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reactivateModalLicense) return;
    const reason = reactivateReasonInput.trim();
    if (reason.length < 3) {
      setActionNotice({
        text: 'Alasan pengaktifan kembali reseller wajib diisi (minimal 3 karakter).',
        isError: true,
      });
      return;
    }
    setIsActionLoading(true);
    setActionNotice(null);
    try {
      const res = await reactivateResellerAdmin(adminPin, reactivateModalLicense.code, reason);
      setActionNotice({ text: res.message, isError: !res.ok });
      if (res.ok) {
        setReactivateModalLicense(null);
        setReactivateReasonInput('');
        await loadLicenses();
      }
    } finally {
      setIsActionLoading(false);
    }
  };

  const handleExecuteRenewCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renewCustomerModalLicense || isActionLoading) return;
    const renewalRef = customerRenewalRefInput.trim().toUpperCase();
    const reason = customerRenewalReasonInput.trim();
    const customerRef = customerRenewalCustomerRefInput.trim();
    const requestedResellerId = customerRenewalResellerIdInput.trim().toUpperCase();

    if (!requestedResellerId) {
      const msg = 'ID Reseller pemilik / pemohon wajib diisi untuk verifikasi otorisasi.';
      setRenewCustomerModalError(msg);
      return;
    }
    if (!renewalRef) {
      const msg = 'Referensi perpanjangan (renewalRef) wajib diisi untuk mencegah duplikasi.';
      setRenewCustomerModalError(msg);
      return;
    }
    if (reason.length < 3) {
      const msg = 'Alasan audit perpanjangan wajib diisi (minimal 3 karakter).';
      setRenewCustomerModalError(msg);
      return;
    }

    const ownerMatches = Boolean(
      renewCustomerModalLicense.resellerOwnerId &&
        requestedResellerId === renewCustomerModalLicense.resellerOwnerId.trim().toUpperCase()
    );

    setRenewCustomerModalError(null);
    setIsActionLoading(true);
    setRenewingCode(renewCustomerModalLicense.code);
    setActionNotice(null);
    try {
      const res = await renewResellerCustomerAdmin(adminPin, {
        licenseCode: renewCustomerModalLicense.code,
        renewalRef,
        reason,
        resellerId: requestedResellerId,
        ...(ownerMatches && renewCustomerModalLicense.resellerOwnerCode
          ? { resellerCode: renewCustomerModalLicense.resellerOwnerCode }
          : {}),
        ...(customerRef ? { customerRef } : {}),
      });
      if (res.ok) {
        setRenewCustomerModalError(null);
        setActionNotice({ text: res.message, isError: false });
        setRenewCustomerModalLicense(null);
        setCustomerRenewalRefInput('');
        setCustomerRenewalReasonInput('');
        setCustomerRenewalCustomerRefInput('');
        setCustomerRenewalResellerIdInput('');
        await loadLicenses();
      } else {
        setRenewCustomerModalError(res.message);
        setActionNotice({ text: res.message, isError: true });
      }
    } finally {
      setIsActionLoading(false);
      setRenewingCode(null);
    }
  };

  // Copy Single Code
  const handleCopyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      setTimeout(() => setCopiedCode(null), 2000);
    } catch {
      // fallback
    }
  };

  // Copy Batch Codes
  const handleCopyBatch = async () => {
    if (!recentlyCreated.length) return;
    try {
      const text = recentlyCreated.map((item) => `${item.code} | ${item.label} | ${item.tier}`).join('\n');
      await navigator.clipboard.writeText(text);
      setCopiedBatch(true);
      setTimeout(() => setCopiedBatch(false), 2500);
    } catch {
      // fallback
    }
  };

  // Confirm Reset Device Seats
  const handleExecuteResetSeats = async () => {
    if (!resetConfirmLicense) return;
    setIsActionLoading(true);
    setActionNotice(null);
    try {
      const res = await resetAdminLicenseSeats(adminPin, resetConfirmLicense.code);
      if (res.ok) {
        setActionNotice({
          text: `Kunci perangkat untuk lisensi ${resetConfirmLicense.code} berhasil di-reset! Pembeli dapat mengikat perangkat baru.`,
          isError: false,
        });
        setResetConfirmLicense(null);
        await loadLicenses();
      } else {
        setActionNotice({ text: res.message, isError: true });
      }
    } catch (err) {
      setActionNotice({
        text: err instanceof Error ? err.message : 'Gagal me-reset kunci perangkat.',
        isError: true,
      });
    } finally {
      setIsActionLoading(false);
    }
  };

  // Manage School Teacher Seat (disable / enable / reset_devices)
  const handleManageTeacherSeat = async (
    licenseCode: string,
    teacherKey: string,
    seatAction: 'disable' | 'enable' | 'reset_devices'
  ) => {
    setIsActionLoading(true);
    setActionNotice(null);
    try {
      const res = await manageSchoolTeacherSeatAdmin(adminPin, licenseCode, teacherKey, seatAction);
      setActionNotice({ text: res.message, isError: !res.ok });
      if (res.ok) {
        await loadLicenses();
        setManageSeatsLicense((prev) => {
          if (!prev || prev.code !== licenseCode) return prev;
          const nextSeats = { ...(prev.teacherSeats || {}) };
          const target = nextSeats[teacherKey];
          if (target) {
            if (seatAction === 'disable') nextSeats[teacherKey] = { ...target, status: 'disabled' };
            if (seatAction === 'enable') nextSeats[teacherKey] = { ...target, status: 'active' };
            if (seatAction === 'reset_devices') nextSeats[teacherKey] = { ...target, devices: [] };
          }
          return { ...prev, teacherSeats: nextSeats };
        });
      }
    } finally {
      setIsActionLoading(false);
    }
  };

  // Renew License (+365 Hari via Modal Konfirmasi • Server Clock UTC • Idempotent renewalRef)
  const handleOpenRenewDirectModal = (item: AdminLicenseItem) => {
    const codeSuffix = item.code.replace(/[^A-Z0-9]/gi, '').slice(-6).toUpperCase();
    const generatedRef = `RNW-DIR-${codeSuffix}-${Date.now().toString(36).toUpperCase()}`;
    setDirectRenewalRefInput(generatedRef);
    setDirectRenewalReasonInput('');
    setRenewDirectModalError(null);
    setRenewDirectModalLicense(item);
  };

  const handleExecuteRenewDirect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renewDirectModalLicense) return;
    const cleanRef = directRenewalRefInput.trim();
    const cleanReason = directRenewalReasonInput.trim();
    if (!cleanRef) {
      setRenewDirectModalError('Referensi perpanjangan unik wajib diisi.');
      return;
    }
    if (cleanReason.length < 3) {
      setRenewDirectModalError('Catatan atau alasan perpanjangan minimal 3 karakter.');
      return;
    }

    setIsActionLoading(true);
    setRenewingCode(renewDirectModalLicense.code);
    setRenewDirectModalError(null);
    setActionNotice(null);
    try {
      const res = await renewAdminLicense(adminPin, renewDirectModalLicense.code, {
        renewalRef: cleanRef,
        reason: cleanReason,
      });
      if (res.ok) {
        const displayMsg = res.idempotentReplay
          ? `Perpanjangan ${renewDirectModalLicense.code} sudah pernah tercatat (replay idempoten — tidak ada penambahan masa aktif ganda).`
          : res.message;
        setActionNotice({ text: displayMsg, isError: false });
        setRenewDirectModalLicense(null);
        setDirectRenewalRefInput('');
        setDirectRenewalReasonInput('');
        await loadLicenses();
      } else {
        setRenewDirectModalError(res.message);
        setActionNotice({ text: res.message, isError: true });
      }
    } finally {
      setRenewingCode(null);
      setIsActionLoading(false);
    }
  };

  // Confirm Delete License
  const handleExecuteDeleteLicense = async () => {
    if (!deleteConfirmLicense) return;
    setIsActionLoading(true);
    setActionNotice(null);
    try {
      const res = await deleteAdminLicense(adminPin, deleteConfirmLicense.code);
      if (res.ok) {
        setActionNotice({
          text: `Lisensi ${deleteConfirmLicense.code} (${deleteConfirmLicense.label}) berhasil dihapus permanen.`,
          isError: false,
        });
        setDeleteConfirmLicense(null);
        await loadLicenses();
      } else {
        setActionNotice({ text: res.message, isError: true });
      }
    } catch (err) {
      setActionNotice({
        text: err instanceof Error ? err.message : 'Gagal menghapus lisensi.',
        isError: true,
      });
    } finally {
      setIsActionLoading(false);
    }
  };

  // Calculated Stats
  const stats = useMemo(() => {
    const total = licenses.length;
    let activeCount = 0;
    let unusedCount = 0;
    let totalLockedDevices = 0;
    let regularCount = 0;
    let activeResellerCount = 0;
    let suspendedResellerCount = 0;
    let customerCount = 0;

    for (const lic of licenses) {
      const used = lic.usedSeats || (lic.devices ? lic.devices.length : 0);
      totalLockedDevices += used;
      if (lic.status === 'aktif' || used > 0) {
        activeCount++;
      } else {
        unusedCount++;
      }
      if (lic.resellerRights || lic.planType === 'reseller') {
        if (lic.resellerStatus === 'suspended' || lic.lifecycleState === 'suspended') {
          suspendedResellerCount++;
        } else {
          activeResellerCount++;
        }
      } else if (lic.entitlementType === 'reseller_customer' || lic.planType === 'reseller_customer') {
        customerCount++;
      } else if (lic.entitlementType === 'regular_annual' || lic.planType === 'regular_annual') {
        regularCount++;
      }
    }

    return {
      total,
      activeCount,
      unusedCount,
      totalLockedDevices,
      regularCount,
      activeResellerCount,
      suspendedResellerCount,
      customerCount,
    };
  }, [licenses]);

  const activeResellers = useMemo(() => {
    return licenses.filter(
      (lic) =>
        Boolean(lic.resellerRights || lic.planType === 'reseller') &&
        lic.resellerStatus !== 'suspended' &&
        lic.lifecycleState !== 'suspended' &&
        lic.lifecycleState !== 'revoked'
    );
  }, [licenses]);

  // Filtered Licenses
  const filteredLicenses = useMemo(() => {
    return licenses.filter((item) => {
      // Query filter
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchCode = item.code.toLowerCase().includes(q);
        const matchLabel = (item.label || '').toLowerCase().includes(q);
        const matchTier = (item.tier || '').toLowerCase().includes(q);
        const matchResellerId = (item.resellerId || '').toLowerCase().includes(q);
        const matchOwnerId = (item.resellerOwnerId || '').toLowerCase().includes(q);
        const matchPaymentRef = (item.paymentRef || '').toLowerCase().includes(q);
        const matchDevices = (item.devices || []).some((d) => d.toLowerCase().includes(q));
        if (
          !matchCode &&
          !matchLabel &&
          !matchTier &&
          !matchResellerId &&
          !matchOwnerId &&
          !matchPaymentRef &&
          !matchDevices
        ) {
          return false;
        }
      }

      // Role filter (Regular, Active Reseller, Suspended Reseller, Reseller Customer, Legacy)
      if (roleFilter !== 'semua') {
        const isResellerItem = Boolean(item.resellerRights || item.planType === 'reseller');
        const isResellerSuspended =
          isResellerItem &&
          (item.resellerStatus === 'suspended' || item.lifecycleState === 'suspended');
        const isResellerCustomer =
          item.entitlementType === 'reseller_customer' || item.planType === 'reseller_customer';
        const isRegularAnnual =
          item.entitlementType === 'regular_annual' || item.planType === 'regular_annual';
        if (roleFilter === 'regular_annual' && !isRegularAnnual) return false;
        if (roleFilter === 'reseller_active' && !(isResellerItem && !isResellerSuspended)) return false;
        if (roleFilter === 'reseller_suspended' && !isResellerSuspended) return false;
        if (roleFilter === 'reseller_customer' && !isResellerCustomer) return false;
        if (roleFilter === 'legacy' && (isRegularAnnual || isResellerItem || isResellerCustomer)) return false;
      }

      // Status filter
      if (statusFilter === 'aktif') {
        const used = item.usedSeats || (item.devices ? item.devices.length : 0);
        if (item.status !== 'aktif' && used === 0) return false;
      } else if (statusFilter === 'belum_aktif') {
        const used = item.usedSeats || (item.devices ? item.devices.length : 0);
        if (item.status === 'aktif' || used > 0) return false;
      }

      // Plan filter
      if (planFilter !== 'semua') {
        if (item.planType !== planFilter) return false;
      }

      return true;
    });
  }, [licenses, searchQuery, statusFilter, planFilter, roleFilter]);

  const activePlanMeta = ADMIN_PLAN_META[selectedPlanType] || ADMIN_PLAN_META.regular_annual;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Notice Message Toast */}
      {actionNotice && (
        <div
          role="status"
          aria-live="polite"
          style={{
            padding: '12px 16px',
            borderRadius: 'var(--radius-md)',
            background: actionNotice.isError ? '#fef2f2' : '#f0fdf4',
            border: `1.5px solid ${actionNotice.isError ? '#ef4444' : '#10b981'}`,
            color: actionNotice.isError ? '#b91c1c' : '#15803d',
            fontSize: 13,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            boxShadow: 'var(--shadow-sm)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {actionNotice.isError ? (
              <AlertCircle size={18} style={{ flexShrink: 0 }} />
            ) : (
              <CheckCircle2 size={18} style={{ flexShrink: 0 }} />
            )}
            <span>{actionNotice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            style={{
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              color: 'inherit',
              fontWeight: 800,
              fontSize: 14,
              padding: '2px 6px',
            }}
          >
            ✕
          </button>
        </div>
      )}

      {/* 1. Live Summary Stats */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
          gap: 12,
        }}
      >
        {/* Total Lisensi */}
        <div
          style={{
            background: '#ffffff',
            borderRadius: 'var(--radius-md)',
            padding: '16px 18px',
            border: '1px solid var(--border-subtle)',
            boxShadow: 'var(--shadow-sm)',
            display: 'flex',
            alignItems: 'center',
            gap: 14,
          }}
        >
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: 12,
              background: '#eff6ff',
              color: '#2563eb',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Key size={22} />
          </div>
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
              Total Lisensi Terdaftar
            </div>
            <div style={{ fontSize: 24, fontWeight: 900, color: 'var(--text-main)', lineHeight: 1.15 }}>
              {stats.total}
            </div>
          </div>
        </div>

        {/* Reseller Aktif */}
        <div
          style={{
            background: '#ffffff',
            borderRadius: 'var(--radius-md)',
            padding: '16px 18px',
            border: '1px solid #a7f3d0',
            boxShadow: 'var(--shadow-sm)',
            display: 'flex',
            alignItems: 'center',
            gap: 14,
          }}
        >
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: 12,
              background: '#ecfdf5',
              color: '#059669',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <UserCheck size={22} />
          </div>
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, color: '#047857', textTransform: 'uppercase' }}>
              Reseller Aktif
            </div>
            <div style={{ fontSize: 24, fontWeight: 900, color: '#064e3b', lineHeight: 1.15 }}>
              {stats.activeResellerCount}
            </div>
          </div>
        </div>

        {/* Reseller Ditangguhkan */}
        <div
          style={{
            background: '#ffffff',
            borderRadius: 'var(--radius-md)',
            padding: '16px 18px',
            border: '1px solid #fde68a',
            boxShadow: 'var(--shadow-sm)',
            display: 'flex',
            alignItems: 'center',
            gap: 14,
          }}
        >
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: 12,
              background: '#fffbeb',
              color: '#d97706',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <ShieldAlert size={22} />
          </div>
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, color: '#b45309', textTransform: 'uppercase' }}>
              Reseller Ditangguhkan
            </div>
            <div style={{ fontSize: 24, fontWeight: 900, color: '#78350f', lineHeight: 1.15 }}>
              {stats.suspendedResellerCount}
            </div>
          </div>
        </div>

        {/* Pelanggan Reseller */}
        <div
          style={{
            background: '#ffffff',
            borderRadius: 'var(--radius-md)',
            padding: '16px 18px',
            border: '1px solid var(--border-subtle)',
            boxShadow: 'var(--shadow-sm)',
            display: 'flex',
            alignItems: 'center',
            gap: 14,
          }}
        >
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: 12,
              background: '#f5f3ff',
              color: '#7c3aed',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Layers size={22} />
          </div>
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, color: '#6d28d9', textTransform: 'uppercase' }}>
              Pelanggan Reseller (Rp0)
            </div>
            <div style={{ fontSize: 24, fontWeight: 900, color: '#4c1d95', lineHeight: 1.15 }}>
              {stats.customerCount}
            </div>
          </div>
        </div>

        {/* Total Perangkat Terkunci */}
        <div
          style={{
            background: '#ffffff',
            borderRadius: 'var(--radius-md)',
            padding: '16px 18px',
            border: '1px solid var(--border-subtle)',
            boxShadow: 'var(--shadow-sm)',
            display: 'flex',
            alignItems: 'center',
            gap: 14,
          }}
        >
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: 12,
              background: '#f1f5f9',
              color: '#475569',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Smartphone size={22} />
          </div>
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
              Perangkat Terkunci ({stats.activeCount} Aktif)
            </div>
            <div style={{ fontSize: 24, fontWeight: 900, color: 'var(--text-main)', lineHeight: 1.15 }}>
              {stats.totalLockedDevices}
            </div>
          </div>
        </div>
      </div>

      {/* 2. Generator Section Card */}
      <div
        style={{
          background: '#ffffff',
          borderRadius: 'var(--radius-lg)',
          border: '1px solid var(--border-subtle)',
          padding: '20px 24px',
          boxShadow: 'var(--shadow-sm)',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: 'var(--radius-md)',
                background: '#eff6ff',
                color: '#2563eb',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Sparkles size={20} />
            </div>
            <div>
              <h3 style={{ fontSize: 16, fontWeight: 800, color: 'var(--text-main)', margin: 0 }}>
                Generator Kode Lisensi Khusus & Pembeli Resmi
              </h3>
              <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '2px 0 0 0' }}>
                Hasilkan kode resmi terenkripsi (ASM-...) yang langsung terdaftar di sistem dengan label identitas pembeli.
              </p>
            </div>
          </div>
        </div>

        <form onSubmit={handleGenerateLicense} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Plan Selector Buttons */}
          <div>
            <label className="form-label" style={{ fontSize: 12, marginBottom: 8, display: 'block' }}>
              Pilih Paket Lisensi:
            </label>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                gap: 8,
              }}
            >
              {ADMIN_ACTIVE_PLANS.map((plan) => {
                const isSelected = selectedPlanType === plan.id;
                return (
                  <button
                    key={plan.id}
                    type="button"
                    onClick={() => {
                      setSelectedPlanType(plan.id);
                      if (plan.id === 'reseller') setBatchCount(1);
                      if (customMaxSeats) setCustomMaxSeats('');
                    }}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'flex-start',
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-md)',
                      border: isSelected ? '2px solid #2563eb' : '1px solid var(--border-subtle)',
                      background: isSelected ? '#eff6ff' : '#ffffff',
                      color: isSelected ? '#1e40af' : 'var(--text-main)',
                      cursor: 'pointer',
                      textAlign: 'left',
                      transition: 'all 0.15s ease',
                      boxShadow: isSelected ? '0 2px 6px rgba(37, 99, 235, 0.15)' : 'none',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', marginBottom: 4 }}>
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 800,
                          padding: '2px 6px',
                          borderRadius: 4,
                          background: isSelected ? '#dbeafe' : '#f1f5f9',
                          color: isSelected ? '#1d4ed8' : '#475569',
                        }}
                      >
                        {plan.badge}
                      </span>
                      <span style={{ fontSize: 11, fontWeight: 700, color: isSelected ? '#2563eb' : '#64748b' }}>
                        {plan.defaultMaxSeats} Perangkat
                      </span>
                    </div>
                    <div style={{ fontSize: 12.5, fontWeight: isSelected ? 800 : 700, lineHeight: 1.3 }}>
                      {plan.name}
                    </div>
                  </button>
                );
              })}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 6 }}>
              📌 {activePlanMeta.description} (Default kursi perangkat pribadi: <strong>{activePlanMeta.defaultMaxSeats} perangkat</strong>)
            </div>
          </div>

          {selectedPlanType === 'reseller' && (
            <div
              style={{
                background: '#ecfdf5',
                border: '1px solid #a7f3d0',
                borderRadius: 'var(--radius-md)',
                padding: '12px 14px',
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: 12,
              }}
            >
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label htmlFor="admin-reseller-payment-ref" className="form-label" style={{ fontSize: 12 }}>
                  Referensi Bukti Pembayaran Rp999.000 (Idempoten)
                </label>
                <input
                  id="admin-reseller-payment-ref"
                  type="text"
                  value={paymentRefInput}
                  onChange={(e) => setPaymentRefInput(e.target.value)}
                  placeholder="Misal: WA-TRF-20261123-001"
                  className="form-input"
                />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label htmlFor="admin-reseller-note" className="form-label" style={{ fontSize: 12 }}>
                  Catatan Verifikasi Pembayaran Admin (Opsional)
                </label>
                <input
                  id="admin-reseller-note"
                  type="text"
                  value={verificationNoteInput}
                  onChange={(e) => setVerificationNoteInput(e.target.value)}
                  placeholder="Misal: Transfer BCA Rp999.000 terverifikasi WA"
                  className="form-input"
                />
              </div>
            </div>
          )}

          {selectedPlanType === 'reseller_customer' && (
            <div
              style={{
                background: '#f5f3ff',
                border: '1px solid #ddd6fe',
                borderRadius: 'var(--radius-md)',
                padding: '12px 14px',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <label htmlFor="admin-reseller-owner-select" className="form-label" style={{ fontSize: 12, marginBottom: 0 }}>
                Pilih Akun Reseller Aktif Pemilik Pelanggan <span style={{ color: '#dc2626' }}>*</span>
              </label>
              <select
                id="admin-reseller-owner-select"
                value={selectedResellerId}
                onChange={(e) => setSelectedResellerId(e.target.value)}
                className="form-select"
              >
                <option value="">-- Pilih Reseller Aktif --</option>
                {activeResellers.map((r) => (
                  <option key={r.code} value={r.resellerId || r.code}>
                    {r.resellerId || r.code} • {r.label} ({r.provisionedCustomerCount ?? 0} pelanggan • Unlimited)
                  </option>
                ))}
              </select>
              <div style={{ fontSize: 11.5, color: '#5b21b6', fontWeight: 600 }}>
                Tanpa biaya per pelanggan (Rp0), tanpa pemotongan saldo/kredit, dan tanpa batasan jumlah pelanggan. Reseller berstatus ditangguhkan tidak muncul dan ditolak oleh server.
              </div>
            </div>
          )}

          {/* Form Inputs: Label, Count, Custom Seats */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 12,
              alignItems: 'flex-end',
            }}
          >
            {/* Buyer Label */}
            <div className="form-group" style={{ marginBottom: 0, flex: 2 }}>
              <label htmlFor="admin-buyer-label" className="form-label" style={{ fontSize: 12 }}>
                Label / Identitas Pemesan <span style={{ color: '#dc2626' }}>*</span>
              </label>
              <input
                id="admin-buyer-label"
                type="text"
                value={buyerLabel}
                onChange={(e) => setBuyerLabel(e.target.value)}
                placeholder={
                  selectedPlanType === 'reseller'
                    ? 'Misal: Pak Budi - Reseller (WA 0812345678)'
                    : selectedPlanType === 'reseller_customer'
                    ? 'Misal: Pelanggan Pak Budi - Ibu Ani S.Pd.'
                    : 'Misal: Bu Rina - SDN 1 Merdeka (WA 0812345678)'
                }
                className="form-input"
                required
              />
            </div>

            {/* Batch Count */}
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label htmlFor="admin-batch-count" className="form-label" style={{ fontSize: 12 }}>
                Jumlah Kode
              </label>
              <input
                id="admin-batch-count"
                type="number"
                min={1}
                max={selectedPlanType === 'reseller' ? 1 : 100}
                disabled={selectedPlanType === 'reseller'}
                value={selectedPlanType === 'reseller' ? 1 : batchCount}
                onChange={(e) => setBatchCount(Math.max(1, Math.min(100, Number(e.target.value) || 1)))}
                className="form-input"
              />
            </div>

            {/* Custom Seats (Optional) */}
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label htmlFor="admin-custom-seats" className="form-label" style={{ fontSize: 12 }}>
                Kustom Kursi (Opsional)
              </label>
              <input
                id="admin-custom-seats"
                type="number"
                min={1}
                max={250}
                value={customMaxSeats}
                onChange={(e) => setCustomMaxSeats(e.target.value === '' ? '' : Number(e.target.value))}
                placeholder={`Bawaan: ${activePlanMeta.defaultMaxSeats}`}
                className="form-input"
              />
            </div>

            {/* Submit Button */}
            <div>
              <button
                type="submit"
                disabled={isGenerating || !buyerLabel.trim()}
                className="btn btn-primary"
                style={{
                  width: '100%',
                  padding: '10px 16px',
                  fontWeight: 800,
                  fontSize: 13,
                  opacity: isGenerating || !buyerLabel.trim() ? 0.6 : 1,
                  cursor: isGenerating || !buyerLabel.trim() ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                }}
              >
                {isGenerating ? (
                  <>
                    <Loader2 size={16} className="animate-spin" />
                    <span>Mencetak Lisensi...</span>
                  </>
                ) : (
                  <>
                    <Plus size={16} />
                    <span>Buat Lisensi Resmi</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </form>

        {/* Recently Created Banner */}
        {recentlyCreated.length > 0 && (
          <div
            style={{
              marginTop: 10,
              background: '#ecfdf5',
              border: '1.5px solid #10b981',
              borderRadius: 'var(--radius-md)',
              padding: '14px 16px',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <CheckCircle2 size={18} color="#059669" />
                <span style={{ fontSize: 13, fontWeight: 800, color: '#064e3b' }}>
                  {recentlyCreated.length} Kode Lisensi Berhasil Dicetak & Terdaftar:
                </span>
              </div>
              <button
                type="button"
                onClick={handleCopyBatch}
                className="btn btn-sm btn-outline"
                style={{ background: '#ffffff', fontSize: 11.5, display: 'inline-flex', alignItems: 'center', gap: 5 }}
              >
                {copiedBatch ? <Check size={13} color="#059669" /> : <Copy size={13} />}
                <span>{copiedBatch ? 'Semua Kode Tersalin!' : 'Salin Semua Kode'}</span>
              </button>
            </div>

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                maxHeight: 180,
                overflowY: 'auto',
                background: '#ffffff',
                padding: '10px 12px',
                borderRadius: 8,
                border: '1px solid #a7f3d0',
              }}
            >
              {recentlyCreated.map((item) => (
                <div
                  key={item.code}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: 12,
                    fontFamily: 'monospace',
                    padding: '4px 0',
                    borderBottom: '1px dashed #e2e8f0',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <strong style={{ color: '#0f172a' }}>{item.code}</strong>
                    <span style={{ color: '#64748b', fontSize: 11 }}>• {item.label}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopyCode(item.code)}
                    className="btn btn-outline btn-sm"
                    style={{ padding: '2px 8px', fontSize: 11 }}
                  >
                    {copiedCode === item.code ? 'Tersalin' : 'Salin'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* 3. Search, Filter & Refresh Bar */}
      <div
        style={{
          background: '#ffffff',
          borderRadius: 'var(--radius-lg)',
          border: '1px solid var(--border-subtle)',
          padding: '14px 18px',
          boxShadow: 'var(--shadow-sm)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        {/* Search Input */}
        <div style={{ position: 'relative', flex: '1 1 240px', minWidth: 200 }}>
          <Search
            size={16}
            style={{
              position: 'absolute',
              left: 12,
              top: '50%',
              transform: 'translateY(-50%)',
              color: 'var(--text-muted)',
            }}
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari kode (ASM-...), pemesan, atau ID perangkat..."
            className="form-input"
            style={{ paddingLeft: 36, fontSize: 13 }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              style={{
                position: 'absolute',
                right: 10,
                top: '50%',
                transform: 'translateY(-50%)',
                background: 'transparent',
                border: 'none',
                color: '#94a3b8',
                cursor: 'pointer',
                fontSize: 13,
                fontWeight: 700,
              }}
            >
              ✕
            </button>
          )}
        </div>

        {/* Filter Pills & Selects */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {/* Status Pills */}
          <div style={{ display: 'flex', alignItems: 'center', background: '#f1f5f9', borderRadius: 8, padding: 3, gap: 3 }}>
            <button
              type="button"
              onClick={() => setStatusFilter('semua')}
              style={{
                padding: '5px 12px',
                fontSize: 11.5,
                fontWeight: 700,
                border: 'none',
                borderRadius: 6,
                cursor: 'pointer',
                background: statusFilter === 'semua' ? '#0f172a' : 'transparent',
                color: statusFilter === 'semua' ? '#ffffff' : '#475569',
              }}
            >
              Semua ({licenses.length})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('aktif')}
              style={{
                padding: '5px 12px',
                fontSize: 11.5,
                fontWeight: 700,
                border: 'none',
                borderRadius: 6,
                cursor: 'pointer',
                background: statusFilter === 'aktif' ? '#059669' : 'transparent',
                color: statusFilter === 'aktif' ? '#ffffff' : '#047857',
              }}
            >
              Aktif ({stats.activeCount})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('belum_aktif')}
              style={{
                padding: '5px 12px',
                fontSize: 11.5,
                fontWeight: 700,
                border: 'none',
                borderRadius: 6,
                cursor: 'pointer',
                background: statusFilter === 'belum_aktif' ? '#d97706' : 'transparent',
                color: statusFilter === 'belum_aktif' ? '#ffffff' : '#b45309',
              }}
            >
              Belum Aktif ({stats.unusedCount})
            </button>
          </div>

          {/* Role Filter Pills */}
          <select
            aria-label="Filter Peran Akun"
            value={roleFilter}
            onChange={(e) =>
              setRoleFilter(
                e.target.value as
                  | 'semua'
                  | 'regular_annual'
                  | 'reseller_active'
                  | 'reseller_suspended'
                  | 'reseller_customer'
                  | 'legacy'
              )
            }
            className="form-select"
            style={{ fontSize: 11.5, padding: '5px 10px', maxWidth: 185 }}
          >
            <option value="semua">Semua Peran</option>
            <option value="regular_annual">Regular User ({stats.regularCount})</option>
            <option value="reseller_active">Active Reseller ({stats.activeResellerCount})</option>
            <option value="reseller_suspended">Suspended Reseller ({stats.suspendedResellerCount})</option>
            <option value="reseller_customer">Reseller Customer ({stats.customerCount})</option>
            <option value="legacy">Arsip Legacy</option>
          </select>

          {/* Plan Filter */}
          <select
            value={planFilter}
            onChange={(e) => setPlanFilter(e.target.value as 'semua' | AdminPlanType)}
            className="form-select"
            style={{ fontSize: 11.5, padding: '5px 10px', maxWidth: 160 }}
          >
            <option value="semua">Semua Paket</option>
            {ADMIN_PLANS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.badge}
              </option>
            ))}
          </select>

          {/* Refresh Button */}
          <button
            type="button"
            onClick={loadLicenses}
            disabled={isLoading}
            className="btn btn-outline btn-sm"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
            title="Muat Ulang Data Registri Lisensi"
          >
            <RefreshCw size={13} className={isLoading ? 'animate-spin' : ''} />
            <span style={{ fontSize: 11.5 }}>Segarkan</span>
          </button>
        </div>
      </div>

      {/* 4. Table / Card List of Licenses */}
      <div
        style={{
          background: '#ffffff',
          borderRadius: 'var(--radius-lg)',
          border: '1px solid var(--border-subtle)',
          overflow: 'hidden',
          boxShadow: 'var(--shadow-sm)',
        }}
      >
        {isLoading ? (
          <div
            style={{
              padding: '48px 20px',
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              color: 'var(--text-muted)',
            }}
          >
            <Loader2 size={24} className="animate-spin" color="#2563eb" />
            <span style={{ fontSize: 13, fontWeight: 600 }}>Memuat daftar lisensi dari serverless Upstash Redis...</span>
          </div>
        ) : filteredLicenses.length === 0 ? (
          <div
            style={{
              padding: '48px 20px',
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              color: 'var(--text-muted)',
            }}
          >
            <Key size={32} color="#cbd5e1" />
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-main)' }}>
              Tidak Ada Lisensi Ditemukan
            </div>
            <p style={{ fontSize: 12, margin: 0, maxWidth: 360 }}>
              {searchQuery || statusFilter !== 'semua' || planFilter !== 'semua'
                ? 'Tidak ada lisensi yang cocok dengan kriteria pencarian Anda. Coba ubah kata kunci atau bersihkan filter.'
                : 'Belum ada lisensi resmi yang dibuat. Gunakan formulir generator di atas untuk membuat kode lisensi pertama.'}
            </p>
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                textAlign: 'left',
                fontSize: 12.5,
              }}
            >
              <thead>
                <tr
                  style={{
                    background: '#f8fafc',
                    borderBottom: '1px solid var(--border-subtle)',
                    color: 'var(--text-muted)',
                    fontSize: 11,
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                    fontWeight: 800,
                  }}
                >
                  <th style={{ padding: '12px 16px' }}>Kode Lisensi</th>
                  <th style={{ padding: '12px 16px' }}>Label / Pemesan</th>
                  <th style={{ padding: '12px 16px' }}>Paket</th>
                  <th style={{ padding: '12px 16px' }}>Kuota Kursi</th>
                  <th style={{ padding: '12px 16px' }}>Perangkat Terkunci</th>
                  <th style={{ padding: '12px 16px' }}>Tanggal</th>
                  <th style={{ padding: '12px 16px', textAlign: 'right' }}>Aksi</th>
                </tr>
              </thead>
              <tbody>
                {filteredLicenses.map((item) => {
                  const used = item.usedSeats || (item.devices ? item.devices.length : 0);
                  const isFullyBound = used >= item.maxSeats;
                  const isUnused = used === 0;
                  const planMeta = ADMIN_PLAN_META[item.planType] || ADMIN_PLAN_META.individu;
                  const isResellerAccount = Boolean(item.resellerRights || item.planType === 'reseller');
                  const isResellerSuspended =
                    isResellerAccount &&
                    (item.resellerStatus === 'suspended' || item.lifecycleState === 'suspended');
                  const isResellerCustomer =
                    item.entitlementType === 'reseller_customer' || item.planType === 'reseller_customer';

                  const roleBadgeText = isResellerAccount
                    ? isResellerSuspended
                      ? 'RESELLER DITANGGUHKAN'
                      : 'RESELLER AKTIF'
                    : isResellerCustomer
                    ? 'PELANGGAN RESELLER'
                    : planMeta.badge;

                  const roleBadgeBg = isResellerAccount
                    ? isResellerSuspended
                      ? '#fef2f2'
                      : '#ecfdf5'
                    : isResellerCustomer
                    ? '#f5f3ff'
                    : item.planType === 'regular_annual'
                    ? '#eff6ff'
                    : item.planType === 'pro' || item.planType === 'sekolah_pro'
                    ? '#eff6ff'
                    : item.planType === 'sekolah'
                    ? '#f0fdfa'
                    : '#f8fafc';

                  const roleBadgeColor = isResellerAccount
                    ? isResellerSuspended
                      ? '#991b1b'
                      : '#047857'
                    : isResellerCustomer
                    ? '#6d28d9'
                    : item.planType === 'regular_annual'
                    ? '#1d4ed8'
                    : item.planType === 'pro' || item.planType === 'sekolah_pro'
                    ? '#2563eb'
                    : item.planType === 'sekolah'
                    ? '#0d9488'
                    : '#475569';

                  return (
                    <tr
                      key={item.code}
                      style={{
                        borderBottom: '1px solid #f1f5f9',
                        transition: 'background 0.15s ease',
                      }}
                    >
                      {/* 1. Kode Lisensi with Quick Copy */}
                      <td style={{ padding: '12px 16px', verticalAlign: 'middle' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span
                            style={{
                              fontFamily: 'monospace',
                              fontWeight: 800,
                              fontSize: 12.5,
                              color: '#0f172a',
                            }}
                          >
                            {item.code}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopyCode(item.code)}
                            title="Salin Kode Lisensi"
                            style={{
                              background: copiedCode === item.code ? '#d1fae5' : '#f1f5f9',
                              border: 'none',
                              borderRadius: 4,
                              padding: '3px 6px',
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 3,
                              color: copiedCode === item.code ? '#059669' : '#64748b',
                              fontSize: 11,
                              fontWeight: 700,
                            }}
                          >
                            {copiedCode === item.code ? <Check size={11} /> : <Copy size={11} />}
                            <span>{copiedCode === item.code ? 'Tersalin' : ''}</span>
                          </button>
                        </div>
                      </td>

                      {/* 2. Label Pemesan & Relasi Reseller */}
                      <td style={{ padding: '12px 16px', verticalAlign: 'middle' }}>
                        <div style={{ fontWeight: 700, color: '#1e293b' }}>
                          {item.label || 'Umum'}
                        </div>
                        {isResellerAccount && (
                          <div style={{ fontSize: 11, color: isResellerSuspended ? '#991b1b' : '#047857', marginTop: 2 }}>
                            ID: <code style={{ fontWeight: 700 }}>{item.resellerId || '-'}</code> • Pelanggan:{' '}
                            <strong>{item.provisionedCustomerCount ?? 0}</strong> (Unlimited • Rp0/pelanggan)
                            {item.paymentRef ? ` • Ref: ${item.paymentRef}` : ''}
                            {isResellerSuspended && item.suspensionReason ? ` • Alasan: ${item.suspensionReason}` : ''}
                          </div>
                        )}
                        {isResellerCustomer && item.resellerOwnerId && (
                          <div style={{ fontSize: 11, color: '#6d28d9', marginTop: 2 }}>
                            Milik Reseller: <code style={{ fontWeight: 700 }}>{item.resellerOwnerId}</code>
                          </div>
                        )}
                      </td>

                      {/* 3. Paket Badge */}
                      <td style={{ padding: '12px 16px', verticalAlign: 'middle' }}>
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 800,
                            padding: '3px 8px',
                            borderRadius: 6,
                            background: roleBadgeBg,
                            color: roleBadgeColor,
                            border: '1px solid #cbd5e1',
                            display: 'inline-block',
                          }}
                        >
                          {roleBadgeText}
                        </span>
                        {isResellerAccount && (
                          <div style={{ fontSize: 10, color: '#475569', marginTop: 3 }}>
                            Bayar Sekali • Tanpa Renewal
                          </div>
                        )}
                      </td>

                      {/* 4. Kuota Kursi */}
                      <td style={{ padding: '12px 16px', verticalAlign: 'middle' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 800,
                              padding: '2px 8px',
                              borderRadius: 99,
                              background: isUnused ? '#fef3c7' : isFullyBound ? '#fee2e2' : '#ecfdf5',
                              color: isUnused ? '#92400e' : isFullyBound ? '#991b1b' : '#065f46',
                            }}
                          >
                            {item.planType === 'sekolah' || item.planType === 'sekolah_pro'
                              ? `${item.activeTeacherCount ?? used} / ${item.maxSeats} Guru`
                              : `${used} / ${item.maxSeats} Kursi`}
                          </span>
                          {(item.lifecycleState && item.lifecycleState !== 'active') ||
                          item.expiresAt ||
                          isResellerCustomer ? (
                            <span
                              style={{
                                fontSize: 10,
                                fontWeight: 700,
                                padding: '1px 6px',
                                borderRadius: 6,
                                background:
                                  item.lifecycleState === 'expired' || item.lifecycleState === 'revoked'
                                    ? '#fee2e2'
                                    : item.lifecycleState === 'suspended'
                                    ? '#fef3c7'
                                    : isResellerCustomer && !item.expiresAt
                                    ? '#f5f3ff'
                                    : '#eff6ff',
                                color:
                                  item.lifecycleState === 'expired' || item.lifecycleState === 'revoked'
                                    ? '#991b1b'
                                    : item.lifecycleState === 'suspended'
                                    ? '#92400e'
                                    : isResellerCustomer && !item.expiresAt
                                    ? '#6d28d9'
                                    : '#1d4ed8',
                              }}
                            >
                              {item.lifecycleState === 'expired'
                                ? 'Kedaluwarsa'
                                : item.lifecycleState === 'revoked'
                                ? 'Dicabut'
                                : item.lifecycleState === 'suspended'
                                ? 'Ditangguhkan'
                                : isResellerCustomer && !item.expiresAt
                                ? 'Belum Aktif (365 Hr sejak aktivasi)'
                                : `Aktif${item.expiresAt ? ` s.d. ${new Date(item.expiresAt).toLocaleDateString('id-ID')}` : ''}`}
                            </span>
                          ) : null}
                        </div>
                      </td>

                      {/* 5. Perangkat Terkunci (Device IDs) */}
                      <td style={{ padding: '12px 16px', verticalAlign: 'middle' }}>
                        {item.devices && item.devices.length > 0 ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                            {item.devices.map((dev) => (
                              <span
                                key={dev}
                                style={{
                                  fontFamily: 'monospace',
                                  fontSize: 11,
                                  background: '#f1f5f9',
                                  color: '#334155',
                                  padding: '2px 6px',
                                  borderRadius: 4,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 4,
                                  width: 'fit-content',
                                }}
                              >
                                <Smartphone size={10} color="#2563eb" />
                                <span>{dev}</span>
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span style={{ fontSize: 11, color: '#94a3b8', fontStyle: 'italic' }}>
                            Belum terikat perangkat
                          </span>
                        )}
                      </td>

                      {/* 6. Tanggal Dibuat */}
                      <td style={{ padding: '12px 16px', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          {formatDate(item.createdAt)}
                        </span>
                      </td>

                      {/* 7. Aksi (Kelola Kursi Guru, Perpanjang, Reset Seats, Delete) */}
                      <td style={{ padding: '12px 16px', verticalAlign: 'middle', textAlign: 'right' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6, flexWrap: 'wrap' }}>
                          {(item.planType === 'sekolah' || item.planType === 'sekolah_pro') && (
                            <button
                              type="button"
                              onClick={() => setManageSeatsLicense(item)}
                              title="Kelola Kursi Guru (Maks. 25 Guru × 2 Perangkat)"
                              className="btn btn-outline btn-sm"
                              style={{
                                padding: '5px 8px',
                                fontSize: 11,
                                color: '#0f766e',
                                borderColor: '#99f6e4',
                                background: '#f0fdfa',
                              }}
                            >
                              Kursi Guru
                            </button>
                          )}

                          {isResellerAccount ? (
                            <>
                              {isResellerSuspended ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReactivateModalLicense(item);
                                    setReactivateReasonInput('');
                                  }}
                                  title="Aktifkan Kembali Hak Reseller"
                                  className="btn btn-outline btn-sm"
                                  style={{
                                    padding: '5px 8px',
                                    fontSize: 11,
                                    color: '#047857',
                                    borderColor: '#a7f3d0',
                                    background: '#ecfdf5',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                  }}
                                >
                                  <UserCheck size={12} />
                                  <span>Aktifkan</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSuspendModalLicense(item);
                                    setSuspendReasonInput('');
                                  }}
                                  title="Tangguhkan Akun Reseller (Sesuai Kebijakan & Alasan Wajib)"
                                  className="btn btn-outline btn-sm"
                                  style={{
                                    padding: '5px 8px',
                                    fontSize: 11,
                                    color: '#b45309',
                                    borderColor: '#fde68a',
                                    background: '#fffbeb',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                  }}
                                >
                                  <Ban size={12} />
                                  <span>Tangguhkan</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setAuditModalLicense(item)}
                                title="Lihat Audit Perubahan Status Reseller"
                                className="btn btn-outline btn-sm"
                                style={{
                                  padding: '5px 8px',
                                  fontSize: 11,
                                  color: '#475569',
                                  borderColor: '#cbd5e1',
                                  background: '#f8fafc',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 4,
                                }}
                              >
                                <History size={12} />
                                <span>Audit</span>
                              </button>
                            </>
                          ) : isResellerCustomer ? (
                            <>
                              <button
                                type="button"
                                disabled={renewingCode === item.code}
                                onClick={() => {
                                  setRenewCustomerModalLicense(item);
                                  setRenewCustomerModalError(null);
                                  setCustomerRenewalRefInput('');
                                  setCustomerRenewalReasonInput('');
                                  setCustomerRenewalCustomerRefInput(item.label || '');
                                  setCustomerRenewalResellerIdInput(item.resellerOwnerId || '');
                                }}
                                title="Perpanjang Akses Pelanggan Reseller (+365 Hari Server-Clock • Rp0 Biaya Reseller)"
                                className="btn btn-outline btn-sm"
                                style={{
                                  padding: '5px 8px',
                                  fontSize: 11,
                                  color: '#6d28d9',
                                  borderColor: '#ddd6fe',
                                  background: '#f5f3ff',
                                }}
                              >
                                {renewingCode === item.code ? '...' : 'Perpanjang'}
                              </button>
                              {item.renewalHistory && item.renewalHistory.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => setAuditModalLicense(item)}
                                  title="Lihat Riwayat Perpanjangan Pelanggan"
                                  className="btn btn-outline btn-sm"
                                  style={{
                                    padding: '5px 8px',
                                    fontSize: 11,
                                    color: '#475569',
                                    borderColor: '#cbd5e1',
                                    background: '#f8fafc',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                  }}
                                >
                                  <History size={12} />
                                  <span>Audit</span>
                                </button>
                              )}
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                data-testid={`btn-open-renew-direct-${item.code}`}
                                disabled={renewingCode === item.code}
                                onClick={() => handleOpenRenewDirectModal(item)}
                                title="Perpanjang Masa Aktif (+365 Hari dari jam server UTC)"
                                className="btn btn-outline btn-sm"
                                style={{
                                  padding: '5px 8px',
                                  fontSize: 11,
                                  color: '#1d4ed8',
                                  borderColor: '#bfdbfe',
                                  background: '#eff6ff',
                                }}
                              >
                                {renewingCode === item.code ? '...' : 'Perpanjang'}
                              </button>
                              {item.renewalHistory && item.renewalHistory.length > 0 && (
                                <button
                                  type="button"
                                  data-testid={`btn-open-audit-direct-${item.code}`}
                                  onClick={() => setAuditModalLicense(item)}
                                  title="Lihat Riwayat Perpanjangan Lisensi"
                                  className="btn btn-outline btn-sm"
                                  style={{
                                    padding: '5px 8px',
                                    fontSize: 11,
                                    color: '#475569',
                                    borderColor: '#cbd5e1',
                                    background: '#f8fafc',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                  }}
                                >
                                  <History size={12} />
                                  <span>Audit</span>
                                </button>
                              )}
                            </>
                          )}

                          {/* Reset Kunci Perangkat */}
                          <button
                            type="button"
                            onClick={() => setResetConfirmLicense(item)}
                            title="Reset Kunci Perangkat (Unbind)"
                            className="btn btn-outline btn-sm"
                            style={{
                              padding: '5px 8px',
                              fontSize: 11,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              color: used > 0 ? '#b45309' : '#94a3b8',
                              borderColor: used > 0 ? '#fde68a' : '#e2e8f0',
                              background: used > 0 ? '#fffbeb' : '#ffffff',
                            }}
                          >
                            <RotateCcw size={12} />
                            <span>Reset Device</span>
                          </button>

                          {/* Delete Button */}
                          <button
                            type="button"
                            onClick={() => setDeleteConfirmLicense(item)}
                            title="Hapus Lisensi Permanen"
                            className="btn btn-outline btn-sm"
                            style={{
                              padding: '5px 8px',
                              fontSize: 11,
                              color: '#dc2626',
                              borderColor: '#fecaca',
                              background: '#ffffff',
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Confirmation Modal: Reset Kunci Perangkat */}
      {resetConfirmLicense && (
        <div
          role="dialog"
          aria-modal="true"
          className="modal-overlay"
          onClick={() => !isActionLoading && setResetConfirmLicense(null)}
        >
          <div
            className="modal-content"
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: 460,
              width: '100%',
              padding: '24px',
              borderRadius: 'var(--radius-lg)',
              background: '#ffffff',
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
              boxShadow: 'var(--shadow-lg)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 12,
                  background: '#fef3c7',
                  color: '#d97706',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <RotateCcw size={22} />
              </div>
              <div>
                <h3 style={{ fontSize: 16, fontWeight: 800, color: 'var(--text-main)', margin: 0 }}>
                  Reset Kunci Perangkat?
                </h3>
                <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '2px 0 0 0' }}>
                  Device Unbind untuk lisensi {resetConfirmLicense.code}
                </p>
              </div>
            </div>

            <div
              style={{
                fontSize: 12.5,
                color: 'var(--text-secondary)',
                lineHeight: 1.5,
                background: '#f8fafc',
                padding: '12px 14px',
                borderRadius: 'var(--radius-md)',
                border: '1px solid #e2e8f0',
              }}
            >
              Tindakan ini akan <strong>membersihkan seluruh daftar perangkat terkunci</strong> ({resetConfirmLicense.devices?.join(', ') || 'Belum ada'}) dari Cloud Redis. Pemesan (<strong>{resetConfirmLicense.label}</strong>) dapat langsung mengaktifkan lisensinya di perangkat / HP / laptop baru.
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button
                type="button"
                disabled={isActionLoading}
                onClick={() => setResetConfirmLicense(null)}
                className="btn btn-outline"
                style={{ fontSize: 12.5 }}
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isActionLoading}
                onClick={handleExecuteResetSeats}
                className="btn btn-primary"
                style={{
                  fontSize: 12.5,
                  fontWeight: 800,
                  background: '#d97706',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                {isActionLoading ? (
                  <>
                    <Loader2 size={14} className="animate-spin" />
                    <span>Me-reset...</span>
                  </>
                ) : (
                  <>
                    <RotateCcw size={14} />
                    <span>Ya, Reset Kunci Perangkat</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal: Delete License */}
      {deleteConfirmLicense && (
        <div
          role="dialog"
          aria-modal="true"
          className="modal-overlay"
          onClick={() => !isActionLoading && setDeleteConfirmLicense(null)}
        >
          <div
            className="modal-content"
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: 460,
              width: '100%',
              padding: '24px',
              borderRadius: 'var(--radius-lg)',
              background: '#ffffff',
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
              boxShadow: 'var(--shadow-lg)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 12,
                  background: '#fee2e2',
                  color: '#dc2626',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <Trash2 size={22} />
              </div>
              <div>
                <h3 style={{ fontSize: 16, fontWeight: 800, color: '#991b1b', margin: 0 }}>
                  Hapus Lisensi Ini?
                </h3>
                <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '2px 0 0 0' }}>
                  Tindakan ini tidak dapat dibatalkan
                </p>
              </div>
            </div>

            <div
              style={{
                fontSize: 12.5,
                color: 'var(--text-secondary)',
                lineHeight: 1.5,
                background: '#fef2f2',
                padding: '12px 14px',
                borderRadius: 'var(--radius-md)',
                border: '1px solid #fecaca',
              }}
            >
              Apakah Anda yakin ingin menghapus lisensi <strong style={{ fontFamily: 'monospace' }}>{deleteConfirmLicense.code}</strong> milik <strong>{deleteConfirmLicense.label}</strong>? Kode lisensi ini tidak akan dapat digunakan lagi untuk aktivasi.
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button
                type="button"
                disabled={isActionLoading}
                onClick={() => setDeleteConfirmLicense(null)}
                className="btn btn-outline"
                style={{ fontSize: 12.5 }}
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isActionLoading}
                onClick={handleExecuteDeleteLicense}
                className="btn btn-primary"
                style={{
                  fontSize: 12.5,
                  fontWeight: 800,
                  background: '#dc2626',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                {isActionLoading ? (
                  <>
                    <Loader2 size={14} className="animate-spin" />
                    <span>Menghapus...</span>
                  </>
                ) : (
                  <>
                    <Trash2 size={14} />
                    <span>Hapus Permanen</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Kelola Kursi Guru Sekolah (25 Guru × Maks. 2 Perangkat/Guru) */}
      {manageSeatsLicense && (
        <div
          role="dialog"
          aria-modal="true"
          className="modal-overlay"
          onClick={() => !isActionLoading && setManageSeatsLicense(null)}
        >
          <div
            className="modal-content"
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: 'min(580px, calc(100vw - 24px))',
              width: '100%',
              maxHeight: '88vh',
              overflowY: 'auto',
              padding: '22px',
              borderRadius: 'var(--radius-lg)',
              background: '#ffffff',
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
              boxShadow: 'var(--shadow-lg)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div>
                <h3 style={{ fontSize: 15.5, fontWeight: 800, color: '#0f172a', margin: 0 }}>
                  Kelola Kursi Guru Sekolah ({manageSeatsLicense.code})
                </h3>
                <p style={{ fontSize: 11.5, color: 'var(--text-muted)', margin: '3px 0 0 0' }}>
                  {manageSeatsLicense.label} • Kuota Maks. {manageSeatsLicense.maxSeats} Guru (Maks.{' '}
                  {manageSeatsLicense.maxDevicesPerTeacher || 2} Perangkat per Guru)
                </p>
              </div>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => setManageSeatsLicense(null)}
              >
                Tutup
              </button>
            </div>

            {manageSeatsLicense.teacherSeats &&
            Object.keys(manageSeatsLicense.teacherSeats).length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {Object.values(manageSeatsLicense.teacherSeats).map((seat) => (
                  <div
                    key={seat.teacherKey}
                    style={{
                      border: '1px solid #e2e8f0',
                      borderRadius: 8,
                      padding: '10px 12px',
                      background: seat.status === 'disabled' ? '#fef2f2' : '#f8fafc',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 8,
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 800, color: '#0f172a' }}>
                        {seat.teacherLabel || seat.teacherKey}{' '}
                        <span
                          style={{
                            fontSize: 10,
                            padding: '1px 6px',
                            borderRadius: 99,
                            background: seat.status === 'disabled' ? '#fee2e2' : '#d1fae5',
                            color: seat.status === 'disabled' ? '#991b1b' : '#065f46',
                          }}
                        >
                          {seat.status === 'disabled' ? 'Nonaktif' : 'Aktif'}
                        </span>
                      </div>
                      <div style={{ fontSize: 11, color: '#475569' }}>
                        Perangkat: {seat.devices.length}/{seat.maxDevices || 2}{' '}
                        {seat.devices.length > 0 ? `(${seat.devices.join(', ')})` : ''}
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        disabled={isActionLoading}
                        className="btn btn-outline btn-sm"
                        style={{ fontSize: 11 }}
                        onClick={() =>
                          handleManageTeacherSeat(
                            manageSeatsLicense.code,
                            seat.teacherKey,
                            'reset_devices'
                          )
                        }
                      >
                        Reset Perangkat
                      </button>
                      <button
                        type="button"
                        disabled={isActionLoading}
                        className="btn btn-outline btn-sm"
                        style={{
                          fontSize: 11,
                          color: seat.status === 'disabled' ? '#059669' : '#dc2626',
                          borderColor: seat.status === 'disabled' ? '#a7f3d0' : '#fecaca',
                        }}
                        onClick={() =>
                          handleManageTeacherSeat(
                            manageSeatsLicense.code,
                            seat.teacherKey,
                            seat.status === 'disabled' ? 'enable' : 'disable'
                          )
                        }
                      >
                        {seat.status === 'disabled' ? 'Aktifkan Kursi' : 'Nonaktifkan Kursi'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ fontSize: 12, color: '#64748b', padding: '12px 0' }}>
                Belum ada guru yang mendaftarkan PIN/NIP pada lisensi sekolah ini. Setiap guru yang melakukan aktivasi dengan PIN/NIP pribadi akan otomatis menempati 1 kursi guru (hingga {manageSeatsLicense.maxSeats} guru, maks. 2 perangkat per guru).
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal Penangguhan Reseller */}
      {suspendModalLicense && (
        <div
          role="dialog"
          aria-modal="true"
          className="modal-overlay"
          onClick={() => {
            if (!isActionLoading) {
              setSuspendModalLicense(null);
              setSuspendReasonInput('');
            }
          }}
        >
          <form
            className="modal-content"
            onSubmit={handleExecuteSuspendReseller}
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: 'min(480px, calc(100vw - 24px))',
              width: '100%',
              padding: '22px',
              borderRadius: 'var(--radius-lg)',
              background: '#ffffff',
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
              boxShadow: 'var(--shadow-lg)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div
                style={{
                  width: 42,
                  height: 42,
                  borderRadius: 12,
                  background: '#fef3c7',
                  color: '#b45309',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <ShieldAlert size={20} />
              </div>
              <div>
                <h3 style={{ fontSize: 15.5, fontWeight: 800, color: '#92400e', margin: 0 }}>
                  Tangguhkan Hak Reseller
                </h3>
                <p style={{ fontSize: 11.5, color: 'var(--text-muted)', margin: '2px 0 0 0' }}>
                  {suspendModalLicense.label} • <span style={{ fontFamily: 'monospace' }}>{suspendModalLicense.code}</span>
                  {suspendModalLicense.resellerId ? ` • ${suspendModalLicense.resellerId}` : ''}
                </p>
              </div>
            </div>

            <div
              style={{
                fontSize: 12,
                color: '#78350f',
                lineHeight: 1.5,
                background: '#fffbeb',
                padding: '11px 13px',
                borderRadius: 'var(--radius-md)',
                border: '1px solid #fde68a',
              }}
            >
              Penangguhan ini menghentikan penerbitan lisensi pelanggan baru oleh reseller ini sesuai kebijakan program, tetapi <strong>TIDAK menghapus atau menonaktifkan</strong> lisensi pelanggan yang sudah terbit.
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label style={{ fontSize: 12, fontWeight: 700, color: '#0f172a' }}>
                Alasan Penangguhan (Wajib min. 5 karakter — tersimpan di audit log)
              </label>
              <textarea
                rows={3}
                required
                minLength={5}
                value={suspendReasonInput}
                onChange={(e) => setSuspendReasonInput(e.target.value)}
                placeholder="Contoh: Pelanggaran ketentuan program reseller (lampirkan nomor tiket/bukti audit)..."
                className="form-input"
                style={{ fontSize: 12.5, width: '100%', resize: 'vertical' }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button
                type="button"
                disabled={isActionLoading}
                onClick={() => {
                  setSuspendModalLicense(null);
                  setSuspendReasonInput('');
                }}
                className="btn btn-outline"
                style={{ fontSize: 12.5 }}
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={isActionLoading}
                className="btn btn-primary"
                style={{
                  fontSize: 12.5,
                  fontWeight: 800,
                  background: '#d97706',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                {isActionLoading ? (
                  <>
                    <Loader2 size={14} className="animate-spin" />
                    <span>Memproses...</span>
                  </>
                ) : (
                  <>
                    <Ban size={14} />
                    <span>Tangguhkan Reseller</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Pengaktifan Kembali Reseller */}
      {reactivateModalLicense && (
        <div
          role="dialog"
          aria-modal="true"
          className="modal-overlay"
          onClick={() => {
            if (!isActionLoading) {
              setReactivateModalLicense(null);
              setReactivateReasonInput('');
            }
          }}
        >
          <form
            className="modal-content"
            onSubmit={handleExecuteReactivateReseller}
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: 'min(480px, calc(100vw - 24px))',
              width: '100%',
              padding: '22px',
              borderRadius: 'var(--radius-lg)',
              background: '#ffffff',
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
              boxShadow: 'var(--shadow-lg)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div
                style={{
                  width: 42,
                  height: 42,
                  borderRadius: 12,
                  background: '#d1fae5',
                  color: '#059669',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <UserCheck size={20} />
              </div>
              <div>
                <h3 style={{ fontSize: 15.5, fontWeight: 800, color: '#065f46', margin: 0 }}>
                  Aktifkan Kembali Hak Reseller
                </h3>
                <p style={{ fontSize: 11.5, color: 'var(--text-muted)', margin: '2px 0 0 0' }}>
                  {reactivateModalLicense.label} • <span style={{ fontFamily: 'monospace' }}>{reactivateModalLicense.code}</span>
                  {reactivateModalLicense.resellerId ? ` • ${reactivateModalLicense.resellerId}` : ''}
                </p>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label style={{ fontSize: 12, fontWeight: 700, color: '#0f172a' }}>
                Catatan Verifikasi Pemulihan Status (Min. 3 karakter)
              </label>
              <textarea
                rows={3}
                required
                minLength={3}
                value={reactivateReasonInput}
                onChange={(e) => setReactivateReasonInput(e.target.value)}
                placeholder="Contoh: Klarifikasi selesai & akun memenuhi ketentuan program kembali..."
                className="form-input"
                style={{ fontSize: 12.5, width: '100%', resize: 'vertical' }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button
                type="button"
                disabled={isActionLoading}
                onClick={() => {
                  setReactivateModalLicense(null);
                  setReactivateReasonInput('');
                }}
                className="btn btn-outline"
                style={{ fontSize: 12.5 }}
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={isActionLoading}
                className="btn btn-success"
                style={{
                  fontSize: 12.5,
                  fontWeight: 800,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                {isActionLoading ? (
                  <>
                    <Loader2 size={14} className="animate-spin" />
                    <span>Memproses...</span>
                  </>
                ) : (
                  <>
                    <UserCheck size={14} />
                    <span>Aktifkan Kembali</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Jejak Audit Status Reseller & Riwayat Perpanjangan Lisensi */}
      {auditModalLicense && (() => {
        const isAuditResellerCustomer =
          auditModalLicense.entitlementType === 'reseller_customer' ||
          auditModalLicense.planType === 'reseller_customer';
        const isAuditResellerAccount = Boolean(
          auditModalLicense.resellerRights ||
            auditModalLicense.planType === 'reseller' ||
            auditModalLicense.entitlementType === 'reseller_entitlement'
        );
        return (
        <div
          role="dialog"
          aria-modal="true"
          className="modal-overlay"
          onClick={() => setAuditModalLicense(null)}
        >
          <div
            className="modal-content"
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: 'min(580px, calc(100vw - 24px))',
              width: '100%',
              maxHeight: '88vh',
              overflowY: 'auto',
              padding: '22px',
              borderRadius: 'var(--radius-lg)',
              background: '#ffffff',
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
              boxShadow: 'var(--shadow-lg)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div
                  style={{
                    width: 38,
                    height: 38,
                    borderRadius: 10,
                    background: '#eff6ff',
                    color: '#1d4ed8',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <History size={18} />
                </div>
                <div>
                  <h3 style={{ fontSize: 15.5, fontWeight: 800, color: '#0f172a', margin: 0 }}>
                    {isAuditResellerCustomer
                      ? `Riwayat Perpanjangan Pelanggan (${auditModalLicense.code})`
                      : isAuditResellerAccount
                      ? `Jejak Audit Reseller (${auditModalLicense.code})`
                      : `Riwayat Perpanjangan Lisensi (${auditModalLicense.code})`}
                  </h3>
                  <p style={{ fontSize: 11.5, color: 'var(--text-muted)', margin: '2px 0 0 0' }}>
                    {auditModalLicense.label}
                    {auditModalLicense.resellerId ? ` • ID: ${auditModalLicense.resellerId}` : ''}
                    {auditModalLicense.resellerOwnerId
                      ? ` • Milik Reseller: ${auditModalLicense.resellerOwnerId}`
                      : ''}
                    {auditModalLicense.resellerStatus ? ` • Status: ${auditModalLicense.resellerStatus.toUpperCase()}` : ''}
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => setAuditModalLicense(null)}
              >
                Tutup
              </button>
            </div>

            {isAuditResellerCustomer ? (
              <>
                <div
                  style={{
                    background: '#f5f3ff',
                    border: '1px solid #ddd6fe',
                    borderRadius: 8,
                    padding: '10px 12px',
                    fontSize: 11.5,
                    color: '#4c1d95',
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                    gap: 6,
                  }}
                >
                  <div>
                    <strong>Reseller Pemilik:</strong>{' '}
                    <span style={{ fontFamily: 'monospace' }}>
                      {auditModalLicense.resellerOwnerId || '-'}
                    </span>
                  </div>
                  <div>
                    <strong>Aktivasi Pertama:</strong>{' '}
                    {auditModalLicense.activatedAt
                      ? formatDate(auditModalLicense.activatedAt)
                      : 'Belum diaktivasi'}
                  </div>
                  <div>
                    <strong>Akhir Masa Aktif:</strong>{' '}
                    {auditModalLicense.expiresAt
                      ? formatDate(auditModalLicense.expiresAt)
                      : 'Belum aktif (365 hari saat aktivasi)'}
                  </div>
                  <div style={{ gridColumn: '1 / -1' }}>
                    <strong>Kebijakan Biaya:</strong> Rp0 biaya ke AsesMerdeka • Perpanjangan dijual
                    &amp; dikelola 100% oleh reseller.
                  </div>
                </div>

                {auditModalLicense.renewalHistory && auditModalLicense.renewalHistory.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {[...auditModalLicense.renewalHistory].reverse().map((entry, idx) => (
                      <div
                        key={`${entry.renewalRef}-${idx}`}
                        style={{
                          border: '1px solid #e2e8f0',
                          borderRadius: 8,
                          padding: '10px 12px',
                          background: '#ffffff',
                          fontSize: 12,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                          <strong style={{ color: '#0f172a' }}>
                            Ref: <span style={{ fontFamily: 'monospace' }}>{entry.renewalRef}</span>{' '}
                            <span style={{ fontWeight: 600, color: '#6d28d9' }}>
                              ({entry.renewalMode === 'before_expiry' ? 'Sebelum Kedaluwarsa (+365d dari Waktu Server)' : 'Setelah Kedaluwarsa (+365d dari Waktu Server)'})
                            </span>
                          </strong>
                          <span style={{ fontSize: 11, color: '#64748b' }}>
                            {formatDate(entry.renewedAt)}
                          </span>
                        </div>
                        <div style={{ color: '#334155', fontSize: 11.5 }}>
                          <strong>Masa Aktif:</strong>{' '}
                          {entry.previousExpiresAt ? formatDate(entry.previousExpiresAt) : 'Belum aktif'}{' '}
                          → <strong>{formatDate(entry.newExpiresAt)}</strong>
                        </div>
                        <div style={{ color: '#334155' }}>
                          <strong>Alasan:</strong> {entry.reason}
                        </div>
                        <div style={{ fontSize: 11, color: '#64748b', display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                          <span>Customer Ref: {entry.customerRef}</span>
                          <span>Reseller: {entry.resellerOwnerId}</span>
                          <span>Aktor: {entry.actor}</span>
                          <span>Biaya Platform: Rp{entry.perCustomerFee ?? 0}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ fontSize: 12, color: '#64748b', padding: '12px 0' }}>
                    Belum ada riwayat perpanjangan tercatat pada lisensi pelanggan ini.
                  </div>
                )}
              </>
            ) : isAuditResellerAccount ? (
              <>
                <div
                  style={{
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    borderRadius: 8,
                    padding: '10px 12px',
                    fontSize: 11.5,
                    color: '#334155',
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                    gap: 6,
                  }}
                >
                  <div>
                    <strong>Payment Ref:</strong>{' '}
                    <span style={{ fontFamily: 'monospace' }}>{auditModalLicense.paymentRef || '-'}</span>
                  </div>
                  <div>
                    <strong>Pelanggan Terbit:</strong>{' '}
                    <strong>{auditModalLicense.provisionedCustomerCount ?? 0}</strong>{' '}
                    <span style={{ color: '#64748b' }}>(Jumlah informasional — tanpa batas kuota & Rp0 biaya per pelanggan)</span>
                  </div>
                  {auditModalLicense.suspensionReason && (
                    <div style={{ gridColumn: '1 / -1', color: '#92400e' }}>
                      <strong>Alasan Penangguhan:</strong> {auditModalLicense.suspensionReason}
                    </div>
                  )}
                  {auditModalLicense.paymentVerifiedAt && (
                    <div style={{ gridColumn: '1 / -1' }}>
                      <strong>Terverifikasi Pada:</strong> {formatDate(auditModalLicense.paymentVerifiedAt)}
                    </div>
                  )}
                </div>

                {auditModalLicense.statusAuditLog && auditModalLicense.statusAuditLog.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {[...auditModalLicense.statusAuditLog].reverse().map((entry, idx) => (
                      <div
                        key={`${entry.at}-${idx}`}
                        style={{
                          border: '1px solid #e2e8f0',
                          borderRadius: 8,
                          padding: '10px 12px',
                          background: '#ffffff',
                          fontSize: 12,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                          <strong style={{ color: '#0f172a' }}>
                            {entry.action}{' '}
                            <span style={{ fontWeight: 600, color: '#475569' }}>
                              ({entry.previousStatus || '-'} → {entry.nextStatus})
                            </span>
                          </strong>
                          <span style={{ fontSize: 11, color: '#64748b' }}>{formatDate(entry.at)}</span>
                        </div>
                        <div style={{ color: '#334155' }}>
                          <strong>Alasan:</strong> {entry.reason}
                        </div>
                        <div style={{ fontSize: 11, color: '#64748b', display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                          <span>Aktor: {entry.actor}</span>
                          {entry.paymentRef && <span>Payment Ref: {entry.paymentRef}</span>}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ fontSize: 12, color: '#64748b', padding: '12px 0' }}>
                    Belum ada riwayat perubahan status tercatat pada akun reseller ini.
                  </div>
                )}
              </>
            ) : (
              <div data-testid="audit-direct-renewal-modal" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div
                  style={{
                    background: '#eff6ff',
                    border: '1px solid #bfdbfe',
                    borderRadius: 8,
                    padding: '10px 12px',
                    fontSize: 11.5,
                    color: '#1e3a8a',
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                    gap: 6,
                  }}
                >
                  <div>
                    <strong>Aktivasi Pertama:</strong>{' '}
                    {auditModalLicense.activatedAt
                      ? formatDate(auditModalLicense.activatedAt)
                      : 'Belum diaktivasi'}
                  </div>
                  <div>
                    <strong>Akhir Masa Aktif:</strong>{' '}
                    {auditModalLicense.expiresAt
                      ? formatDate(auditModalLicense.expiresAt)
                      : 'Belum aktif (365 hari saat aktivasi)'}
                  </div>
                  <div>
                    <strong>Total Perpanjangan:</strong>{' '}
                    <strong>{auditModalLicense.renewalHistory?.length ?? 0}</strong>
                  </div>
                </div>

                {auditModalLicense.renewalHistory && auditModalLicense.renewalHistory.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {[...auditModalLicense.renewalHistory].reverse().map((entry, idx) => (
                      <div
                        key={`${entry.renewalRef}-${idx}`}
                        style={{
                          border: '1px solid #e2e8f0',
                          borderRadius: 8,
                          padding: '10px 12px',
                          background: '#ffffff',
                          fontSize: 12,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                          <strong style={{ color: '#0f172a' }}>
                            Ref: <span style={{ fontFamily: 'monospace' }}>{entry.renewalRef}</span>{' '}
                            <span style={{ fontWeight: 600, color: '#1d4ed8' }}>
                              ({entry.renewalMode === 'before_expiry' ? 'Sebelum Kedaluwarsa (+365d dari Waktu Server)' : 'Setelah Kedaluwarsa (+365d dari Waktu Server)'})
                            </span>
                          </strong>
                          <span style={{ fontSize: 11, color: '#64748b' }}>
                            {formatDate(entry.renewedAt)}
                          </span>
                        </div>
                        <div style={{ color: '#334155', fontSize: 11.5 }}>
                          <strong>Masa Aktif:</strong>{' '}
                          {entry.previousExpiresAt ? formatDate(entry.previousExpiresAt) : 'Belum aktif'}{' '}
                          → <strong>{formatDate(entry.newExpiresAt)}</strong>
                        </div>
                        <div style={{ color: '#334155' }}>
                          <strong>Alasan:</strong> {entry.reason}
                        </div>
                        <div style={{ fontSize: 11, color: '#64748b', display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                          <span>Aktor: {entry.actor}</span>
                          {entry.customerRef && <span>Customer Ref: {entry.customerRef}</span>}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ fontSize: 12, color: '#64748b', padding: '12px 0' }}>
                    Belum ada riwayat perpanjangan tercatat pada lisensi ini.
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        );
      })()}

      {/* Modal Perpanjangan Pelanggan Reseller (Admin-Assisted • Server Clock • Rp0 Biaya) */}
      {renewCustomerModalLicense && (() => {
        const renewalPreview = computeRenewalPreview(renewCustomerModalLicense.expiresAt);
        return (
          <div
            role="dialog"
            aria-modal="true"
            className="modal-overlay"
            onClick={() => {
              if (!isActionLoading) {
                setRenewCustomerModalError(null);
                setRenewCustomerModalLicense(null);
              }
            }}
          >
            <form
              className="modal-content"
              onSubmit={handleExecuteRenewCustomer}
              onClick={(e) => e.stopPropagation()}
              style={{
                maxWidth: 'min(520px, calc(100vw - 24px))',
                width: '100%',
                maxHeight: '90vh',
                overflowY: 'auto',
                padding: '22px',
                borderRadius: 'var(--radius-lg)',
                background: '#ffffff',
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
                boxShadow: 'var(--shadow-lg)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                <div>
                  <h3 style={{ fontSize: 15.5, fontWeight: 800, color: '#4c1d95', margin: 0 }}>
                    Perpanjang Akses Pelanggan Reseller (+365 Hari)
                  </h3>
                  <p style={{ fontSize: 11.5, color: 'var(--text-muted)', margin: '4px 0 0 0' }}>
                    <span style={{ fontFamily: 'monospace', fontWeight: 700 }}>
                      {renewCustomerModalLicense.code}
                    </span>{' '}
                    • Reseller Terdaftar:{' '}
                    <span style={{ fontFamily: 'monospace', fontWeight: 700 }}>
                      {renewCustomerModalLicense.resellerOwnerId || '-'}
                    </span>
                  </p>
                </div>
                <button
                  type="button"
                  disabled={isActionLoading}
                  onClick={() => {
                    setRenewCustomerModalError(null);
                    setRenewCustomerModalLicense(null);
                  }}
                  className="btn btn-outline btn-sm"
                  style={{ fontSize: 11.5, padding: '4px 10px', flexShrink: 0 }}
                >
                  Tutup
                </button>
              </div>

              {renewCustomerModalError && (
                <div
                  role="alert"
                  data-testid="renew-customer-modal-error"
                  style={{
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: '#fef2f2',
                    border: '1.5px solid #ef4444',
                    color: '#991b1b',
                    fontSize: 12,
                    fontWeight: 700,
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    lineHeight: 1.45,
                  }}
                >
                  <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                  <span>{renewCustomerModalError}</span>
                </div>
              )}

              <div
                style={{
                  background: '#f5f3ff',
                  border: '1px solid #ddd6fe',
                  borderRadius: 8,
                  padding: '10px 12px',
                  fontSize: 11.5,
                  color: '#4c1d95',
                  lineHeight: 1.55,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                }}
              >
                <div>
                  <strong>Waktu Aktivasi Pertama:</strong>{' '}
                  {renewCustomerModalLicense.activatedAt
                    ? formatDate(renewCustomerModalLicense.activatedAt)
                    : 'Belum diaktivasi (365 hari dimulai saat aktivasi pertama)'}
                </div>
                <div>
                  <strong>Kedaluwarsa Lama (Saat Ini):</strong>{' '}
                  {renewCustomerModalLicense.expiresAt
                    ? formatDate(renewCustomerModalLicense.expiresAt)
                    : 'Belum diaktivasi'}
                </div>
                <div>
                  <strong>Estimasi Kedaluwarsa Baru (+365 Hari):</strong>{' '}
                  <strong style={{ color: '#047857' }}>
                    {formatDate(renewalPreview.estimatedNewIso)}
                  </strong>
                  <span style={{ display: 'block', fontSize: 11, color: '#5b21b6' }}>
                    • {renewalPreview.modeLabel}
                  </span>
                </div>
                <div>
                  <strong>Biaya ke Reseller / AsesMerdeka:</strong> Rp0 (hasil perpanjangan 100%
                  milik reseller).
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 700, color: '#0f172a' }}>
                  ID Reseller Pemohon / Verifikasi Kepemilikan (Wajib)
                </label>
                <input
                  type="text"
                  required
                  value={customerRenewalResellerIdInput}
                  onChange={(e) => {
                    setRenewCustomerModalError(null);
                    setCustomerRenewalResellerIdInput(e.target.value);
                  }}
                  placeholder="Contoh: RSL-34348819"
                  className="form-input"
                  style={{ fontSize: 12.5, fontFamily: 'monospace' }}
                />
                <span style={{ fontSize: 11, color: '#64748b' }}>
                  Harus cocok dengan pemilik resmi di server ({renewCustomerModalLicense.resellerOwnerId || '-'}); ID reseller lain ditolak (403).
                </span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 700, color: '#0f172a' }}>
                  Referensi Perpanjangan Unik (Wajib / Idempotent)
                </label>
                <input
                  type="text"
                  required
                  value={customerRenewalRefInput}
                  onChange={(e) => {
                    setRenewCustomerModalError(null);
                    setCustomerRenewalRefInput(e.target.value);
                  }}
                  placeholder="Contoh: RNW-RSL01-2027-001"
                  className="form-input"
                  style={{ fontSize: 12.5, fontFamily: 'monospace' }}
                />
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 700, color: '#0f172a' }}>
                  Referensi Pelanggan (Opsional)
                </label>
                <input
                  type="text"
                  value={customerRenewalCustomerRefInput}
                  onChange={(e) => {
                    setRenewCustomerModalError(null);
                    setCustomerRenewalCustomerRefInput(e.target.value);
                  }}
                  placeholder="Nama / ID referensi pelanggan dari reseller"
                  className="form-input"
                  style={{ fontSize: 12.5 }}
                />
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 700, color: '#0f172a' }}>
                  Catatan / Alasan Audit (Min. 3 karakter)
                </label>
                <textarea
                  rows={2}
                  required
                  minLength={3}
                  value={customerRenewalReasonInput}
                  onChange={(e) => {
                    setRenewCustomerModalError(null);
                    setCustomerRenewalReasonInput(e.target.value);
                  }}
                  placeholder="Contoh: Konfirmasi perpanjangan tahunan dari reseller mitra"
                  className="form-input"
                  style={{ fontSize: 12.5, width: '100%', resize: 'vertical' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <button
                  type="button"
                  disabled={isActionLoading}
                  onClick={() => {
                    setRenewCustomerModalError(null);
                    setRenewCustomerModalLicense(null);
                  }}
                  className="btn btn-outline"
                  style={{ fontSize: 12.5 }}
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isActionLoading}
                  className="btn btn-primary"
                  style={{
                    fontSize: 12.5,
                    fontWeight: 800,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  {isActionLoading ? (
                    <>
                      <Loader2 size={14} className="animate-spin" />
                      <span>Memperpanjang...</span>
                    </>
                  ) : (
                    <span>Perpanjang +365 Hari</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        );
      })()}

      {/* Modal Konfirmasi Perpanjangan Lisensi Langsung (Server Clock UTC • Idempotent renewalRef) */}
      {renewDirectModalLicense && (() => {
        const renewalPreview = computeRenewalPreview(renewDirectModalLicense.expiresAt);
        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Konfirmasi Perpanjangan Lisensi"
            data-testid="renew-direct-license-modal"
            className="modal-overlay"
            onClick={() => {
              if (!isActionLoading) {
                setRenewDirectModalError(null);
                setRenewDirectModalLicense(null);
              }
            }}
          >
            <form
              className="modal-content"
              onSubmit={handleExecuteRenewDirect}
              onClick={(e) => e.stopPropagation()}
              style={{
                maxWidth: 'min(500px, calc(100vw - 24px))',
                width: '100%',
                maxHeight: '90vh',
                overflowY: 'auto',
                padding: '22px',
                borderRadius: 'var(--radius-lg)',
                background: '#ffffff',
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
                boxShadow: 'var(--shadow-lg)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                <div>
                  <h3 style={{ fontSize: 15.5, fontWeight: 800, color: '#1e3a8a', margin: 0 }}>
                    Perpanjang Lisensi (+365 Hari)
                  </h3>
                  <p style={{ fontSize: 11.5, color: 'var(--text-muted)', margin: '4px 0 0 0' }}>
                    {renewDirectModalLicense.label} •{' '}
                    <span style={{ fontFamily: 'monospace', fontWeight: 700 }}>
                      {renewDirectModalLicense.code}
                    </span>
                  </p>
                </div>
                <button
                  type="button"
                  disabled={isActionLoading}
                  onClick={() => {
                    setRenewDirectModalError(null);
                    setRenewDirectModalLicense(null);
                  }}
                  className="btn btn-outline btn-sm"
                  style={{ fontSize: 11.5, padding: '4px 10px', flexShrink: 0 }}
                >
                  Tutup
                </button>
              </div>

              {renewDirectModalError && (
                <div
                  role="alert"
                  data-testid="renew-direct-modal-error"
                  style={{
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: '#fef2f2',
                    border: '1.5px solid #ef4444',
                    color: '#991b1b',
                    fontSize: 12,
                    fontWeight: 700,
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    lineHeight: 1.45,
                  }}
                >
                  <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                  <span>{renewDirectModalError}</span>
                </div>
              )}

              <div
                style={{
                  background: '#eff6ff',
                  border: '1px solid #bfdbfe',
                  borderRadius: 8,
                  padding: '10px 12px',
                  fontSize: 11.5,
                  color: '#1e3a8a',
                  lineHeight: 1.55,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                }}
              >
                <div>
                  <strong>Kedaluwarsa Saat Ini:</strong>{' '}
                  {renewDirectModalLicense.expiresAt
                    ? formatDate(renewDirectModalLicense.expiresAt)
                    : 'Belum diaktivasi'}
                </div>
                <div>
                  <strong>Estimasi Kedaluwarsa Baru (+365 Hari):</strong>{' '}
                  <strong style={{ color: '#047857' }}>
                    {formatDate(renewalPreview.estimatedNewIso)}
                  </strong>
                  <span style={{ display: 'block', fontSize: 11, color: '#1d4ed8' }}>
                    • Dihitung +365 hari dari jam server UTC saat konfirmasi — bukan jam browser.
                  </span>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 700, color: '#0f172a' }}>
                  Referensi Perpanjangan Unik (Wajib / Idempotent)
                </label>
                <input
                  type="text"
                  required
                  data-testid="input-direct-renewal-ref"
                  value={directRenewalRefInput}
                  onChange={(e) => {
                    setRenewDirectModalError(null);
                    setDirectRenewalRefInput(e.target.value);
                  }}
                  placeholder="Contoh: RNW-DIR-2027-001"
                  className="form-input"
                  style={{ fontSize: 12.5, fontFamily: 'monospace' }}
                />
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 700, color: '#0f172a' }}>
                  Catatan / Alasan Audit (Min. 3 karakter)
                </label>
                <textarea
                  rows={2}
                  required
                  minLength={3}
                  data-testid="input-direct-renewal-reason"
                  value={directRenewalReasonInput}
                  onChange={(e) => {
                    setRenewDirectModalError(null);
                    setDirectRenewalReasonInput(e.target.value);
                  }}
                  placeholder="Contoh: Konfirmasi transfer perpanjangan 12 bulan (365 hari)"
                  className="form-input"
                  style={{ fontSize: 12.5, width: '100%', resize: 'vertical' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <button
                  type="button"
                  disabled={isActionLoading}
                  onClick={() => {
                    setRenewDirectModalError(null);
                    setRenewDirectModalLicense(null);
                  }}
                  className="btn btn-outline"
                  style={{ fontSize: 12.5 }}
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isActionLoading}
                  data-testid="btn-confirm-renew-direct"
                  className="btn btn-primary"
                  style={{
                    fontSize: 12.5,
                    fontWeight: 800,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  {isActionLoading ? (
                    <>
                      <Loader2 size={14} className="animate-spin" />
                      <span>Memperpanjang...</span>
                    </>
                  ) : (
                    <span>Konfirmasi Perpanjang +365 Hari</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        );
      })()}
    </div>
  );
};
