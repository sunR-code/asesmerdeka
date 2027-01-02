import React, { useState } from 'react';
import { motion } from 'framer-motion';
import {
  AlertCircle,
  BookOpen,
  Check,
  Cloud,
  Copy,
  ExternalLink,
  HardDrive,
  KeyRound,
  Loader2,
  ShieldCheck,
  Users,
} from 'lucide-react';
import type { UserQuota } from '../types/assessment';
import type { LegalDocumentTabId } from '../data/legalDocuments';
import { BrandLogo } from './BrandLogo';
import {
  getConfiguredIndividuMaxDevices,
  getLastLicenseStatusMetadata,
} from '../utils/licenseManager';
import {
  getSavedTeacherSyncPin,
  isSchoolCollectiveLicenseCode,
  saveTeacherSyncPin,
} from '../utils/cloudSyncManager';
import {
  buildAdminEmailSupportUrl,
  buildGeneralAdminEmailUrl,
  getAdminSupportEmail,
  getLynkCheckoutUrl,
  requestLynkOrderClaimOtp,
  verifyLynkOrderClaimOtp,
} from '../utils/paymentGateway';
import { executeLicenseActivationFlow } from '../utils/licenseActivationFlow';

export interface LicenseLoginAuthenticatedPayload {
  quota: UserQuota;
  restoredFromCloud?: boolean;
  openLicenseModalForAttention?: boolean;
  statusText?: string;
}

export interface LicenseLoginGateProps {
  quota: UserQuota;
  initialNotice?: { text: string; isError: boolean } | null;
  onAuthenticated: (result: LicenseLoginAuthenticatedPayload) => void;
  onOpenPanduan: () => void;
  onOpenPartnerPortal: () => void;
  onOpenLegalModal: (tab: LegalDocumentTabId) => void;
}

export const LicenseLoginGate: React.FC<LicenseLoginGateProps> = ({
  quota,
  initialNotice = null,
  onAuthenticated,
  onOpenPanduan,
  onOpenPartnerPortal,
  onOpenLegalModal,
}) => {
  const [licenseInput, setLicenseInput] = useState('');
  const [teacherPinInput, setTeacherPinInput] = useState(() => getSavedTeacherSyncPin());
  const [isActivating, setIsActivating] = useState(false);
  const [copiedDevice, setCopiedDevice] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; isError: boolean } | null>(null);

  const [showLynkClaimPanel, setShowLynkClaimPanel] = useState(false);
  const [claimRefId, setClaimRefId] = useState('');
  const [claimEmail, setClaimEmail] = useState('');
  const [claimOtp, setClaimOtp] = useState('');
  const [claimOtpSent, setClaimOtpSent] = useState(false);
  const [claimBusy, setClaimBusy] = useState(false);
  const [claimFeedback, setClaimFeedback] = useState<{ text: string; isError: boolean } | null>(
    null
  );

  const maxIndividuSeats = getConfiguredIndividuMaxDevices();
  const lastLicenseStatus = getLastLicenseStatusMetadata();
  const showLifecycleNotice =
    lastLicenseStatus &&
    (lastLicenseStatus.state === 'expired' ||
      lastLicenseStatus.state === 'revoked' ||
      lastLicenseStatus.state === 'suspended');

  const personalLynkUrl = getLynkCheckoutUrl('regular_annual');
  const mitraLynkUrl = getLynkCheckoutUrl('reseller_one_time');
  const personalPurchaseUrl = personalLynkUrl || buildAdminEmailSupportUrl('regular_annual');
  const mitraPurchaseUrl = mitraLynkUrl || buildAdminEmailSupportUrl('reseller_one_time');
  const supportEmail = getAdminSupportEmail();
  const supportEmailUrl = buildGeneralAdminEmailUrl('Bantuan AsesMerdeka');

  const handleCopyDeviceId = () => {
    navigator.clipboard?.writeText(quota.deviceId).catch(() => {});
    setCopiedDevice(true);
    setTimeout(() => setCopiedDevice(false), 2000);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isActivating) return;
    setIsActivating(true);
    setFeedback(null);
    try {
      const flowRes = await executeLicenseActivationFlow({
        licenseCode: licenseInput,
        teacherPin: teacherPinInput,
        deviceId: quota.deviceId,
      });

      if (flowRes.handledAsAdminShortcut) {
        setLicenseInput('');
        setFeedback(null);
        return;
      }

      if (!flowRes.ok || !flowRes.quota) {
        setFeedback({
          text: flowRes.statusText,
          isError: true,
        });
        return;
      }

      setLicenseInput('');
      onAuthenticated({
        quota: flowRes.quota,
        restoredFromCloud: flowRes.restoredFromCloud,
        openLicenseModalForAttention: Boolean(
          flowRes.conflict || flowRes.pinReverificationRequired || flowRes.requiresPinInput
        ),
        statusText: flowRes.statusText,
      });
    } finally {
      setIsActivating(false);
    }
  };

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
          text: 'Verifikasi berhasil! Kode lisensi sudah dimasukkan ke kolom di atas. Klik "Masuk & Sinkronkan".',
          isError: false,
        });
      } else {
        setClaimFeedback({ text: res.message, isError: true });
      }
    } finally {
      setClaimBusy(false);
    }
  };

  const isSchoolCode = isSchoolCollectiveLicenseCode(licenseInput);

  return (
    <div
      className="license-login-page"
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        background: '#f7f8fa',
        color: '#172033',
      }}
    >
      {/* Top Utility Bar */}
      <header
        style={{
          background: '#ffffff',
          borderBottom: '1px solid #e2e8f0',
          padding: '12px 24px',
        }}
      >
        <div
          style={{
            maxWidth: 1120,
            margin: '0 auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <BrandLogo size={34} />
            <div>
              <div
                style={{
                  fontSize: 15.5,
                  fontWeight: 800,
                  letterSpacing: '-0.02em',
                  color: '#172033',
                  lineHeight: 1.2,
                }}
              >
                AsesMerdeka
              </div>
              <div style={{ fontSize: 11.5, color: '#64748b', lineHeight: 1.25 }}>
                Workspace Administrasi Guru Kurikulum Merdeka
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={onOpenPanduan}
              className="btn btn-outline btn-sm"
              style={{
                fontSize: 12,
                background: '#eff6ff',
                borderColor: '#bfdbfe',
                color: '#1e40af',
                fontWeight: 600,
              }}
            >
              <BookOpen size={14} aria-hidden="true" />
              <span>Panduan</span>
            </button>
            <button
              type="button"
              onClick={onOpenPartnerPortal}
              className="btn btn-outline btn-sm"
              style={{
                fontSize: 12,
                background: '#ecfdf5',
                borderColor: '#a7f3d0',
                color: '#047857',
                fontWeight: 600,
              }}
            >
              <ShieldCheck size={14} aria-hidden="true" />
              <span>Integrasi Mitra</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Asymmetric Split Content */}
      <main className="license-login-shell">
        <div className="license-login-grid">
          {/* Left Column — Editorial Product Context */}
          <motion.section
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25 }}
            style={{ display: 'flex', flexDirection: 'column', gap: 22 }}
          >
            <div>
              <h1
                style={{
                  fontSize: 'clamp(28px, 3.2vw, 38px)',
                  fontWeight: 800,
                  letterSpacing: '-0.03em',
                  lineHeight: 1.12,
                  color: '#172033',
                  marginBottom: 12,
                }}
              >
                Masuk ke Workspace AsesMerdeka
              </h1>
              <p
                style={{
                  fontSize: 15,
                  lineHeight: 1.62,
                  color: '#475569',
                  maxWidth: 480,
                }}
              >
                Kelola perangkat ajar, buku nilai, rekap nilai, dan arsip dokumen Kurikulum
                Merdeka dengan kode lisensi resmi Anda.
              </p>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="license-login-feature-row">
                <div
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 9,
                    background: '#eff6ff',
                    border: '1px solid #bfdbfe',
                    color: '#2563eb',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <Cloud size={17} aria-hidden="true" />
                </div>
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: '#172033' }}>
                    Sinkronisasi {maxIndividuSeats} Perangkat (Laptop &amp; HP)
                  </div>
                  <div style={{ fontSize: 12.5, color: '#64748b', lineHeight: 1.45 }}>
                    Lanjutkan penyusunan TP, presensi, jurnal, dan soal lintas perangkat dengan
                    cadangan Cloud otomatis.
                  </div>
                </div>
              </div>

              <div className="license-login-feature-row">
                <div
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 9,
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    color: '#334155',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <HardDrive size={17} aria-hidden="true" />
                </div>
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: '#172033' }}>
                    Data Lokal Tetap Aman Saat Keluar
                  </div>
                  <div style={{ fontSize: 12.5, color: '#64748b', lineHeight: 1.45 }}>
                    Keluar dari sesi lisensi di komputer bersama tidak menghapus data siswa, nilai,
                    maupun bank soal lokal.
                  </div>
                </div>
              </div>

              <div className="license-login-feature-row">
                <div
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 9,
                    background: '#ecfdf5',
                    border: '1px solid #a7f3d0',
                    color: '#059669',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <Users size={17} aria-hidden="true" />
                </div>
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: '#172033' }}>
                    Mendukung Personal, Mitra &amp; Pelanggan Mitra
                  </div>
                  <div style={{ fontSize: 12.5, color: '#64748b', lineHeight: 1.45 }}>
                    Gunakan kode lisensi resmi Anda (ASM-RG26, ASM-RS26, atau ASM-RC26) dari email
                    aktivasi pembelian.
                  </div>
                </div>
              </div>
            </div>

            {/* Compact Device ID support bar */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 10,
                padding: '10px 14px',
                borderRadius: 10,
                background: '#ffffff',
                border: '1px solid #e2e8f0',
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    color: '#64748b',
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                  }}
                >
                  ID Perangkat Ini (untuk bantuan Admin)
                </div>
                <div
                  className="tabular-nums"
                  style={{
                    fontSize: 12.5,
                    fontWeight: 700,
                    color: '#1e40af',
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    wordBreak: 'break-all',
                  }}
                >
                  {quota.deviceId}
                </div>
              </div>
              <button
                type="button"
                onClick={handleCopyDeviceId}
                className="btn btn-outline btn-sm"
                style={{ fontSize: 11.5, padding: '5px 10px', flexShrink: 0 }}
              >
                {copiedDevice ? (
                  <Check size={13} color="#059669" aria-hidden="true" />
                ) : (
                  <Copy size={13} aria-hidden="true" />
                )}
                <span>{copiedDevice ? 'ID Tersalin' : 'Salin ID'}</span>
              </button>
            </div>
          </motion.section>

          {/* Right Column — Elevated Login Card */}
          <motion.section
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25, delay: 0.05 }}
            aria-label="Form masuk lisensi AsesMerdeka"
            style={{
              background: '#ffffff',
              border: '1px solid #cbd5e1',
              borderRadius: 16,
              padding: '26px 24px',
              boxShadow: '0 14px 36px -14px rgba(23, 32, 51, 0.14)',
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
              <div
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: 10,
                  background: '#eff6ff',
                  border: '1px solid #bfdbfe',
                  color: '#2563eb',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <KeyRound size={20} aria-hidden="true" />
              </div>
              <div>
                <h2 style={{ fontSize: 17.5, fontWeight: 800, color: '#172033', margin: 0 }}>
                  Masuk dengan Kode Lisensi
                </h2>
                <p style={{ fontSize: 12.5, color: '#64748b', margin: '2px 0 0' }}>
                  Satu kode resmi berlaku untuk maks. {maxIndividuSeats} perangkat pribadi.
                </p>
              </div>
            </div>

            {initialNotice && (
              <div
                role={initialNotice.isError ? 'alert' : 'status'}
                style={{
                  padding: '10px 12px',
                  borderRadius: 9,
                  background: initialNotice.isError ? '#fef2f2' : '#f0fdf4',
                  border: `1px solid ${initialNotice.isError ? '#fca5a5' : '#86efac'}`,
                  color: initialNotice.isError ? '#b91c1c' : '#166534',
                  fontSize: 12.5,
                  fontWeight: 600,
                  lineHeight: 1.5,
                }}
              >
                {initialNotice.text}
              </div>
            )}

            {showLifecycleNotice && (
              <div
                data-testid="license-lifecycle-notice"
                style={{
                  padding: '11px 13px',
                  borderRadius: 9,
                  background: '#fffbeb',
                  border: '1px solid #f59e0b',
                  color: '#92400e',
                  fontSize: 12.5,
                  lineHeight: 1.5,
                }}
              >
                <div style={{ fontWeight: 800, marginBottom: 3 }}>
                  {lastLicenseStatus.state === 'expired'
                    ? 'Masa Berlaku Lisensi Telah Berakhir'
                    : lastLicenseStatus.state === 'suspended'
                    ? 'Lisensi Sedang Ditangguhkan / Kursi Guru Dinonaktifkan'
                    : 'Lisensi Dinonaktifkan / Dicabut'}
                </div>
                <div>
                  {lastLicenseStatus.message ||
                    'Sesi lisensi telah berakhir. Silakan aktivasi ulang atau perpanjang lisensi Anda.'}
                </div>
                <div style={{ marginTop: 5, fontWeight: 700, color: '#065f46' }}>
                  Data lokal di perangkat ini tetap utuh 100%; cadangan Cloud disimpan maksimal 90
                  hari setelah masa aktif berakhir.
                </div>
              </div>
            )}

            <form
              data-testid="license-login-form"
              onSubmit={handleSubmit}
              style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
            >
              <div>
                <label
                  htmlFor="login-license-input"
                  style={{
                    display: 'block',
                    fontSize: 12.5,
                    fontWeight: 700,
                    color: '#1e293b',
                    marginBottom: 6,
                  }}
                >
                  Kode Lisensi Resmi
                </label>
                <input
                  id="login-license-input"
                  type="text"
                  data-testid="login-license-input"
                  className="form-input"
                  placeholder="Contoh: ASM-RG26-XXXX-XXXX-XXXX"
                  value={licenseInput}
                  onChange={(e) => setLicenseInput(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={isActivating}
                  style={{
                    width: '100%',
                    fontSize: 13.5,
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    padding: '11px 12px',
                  }}
                  required
                />
              </div>

              {isSchoolCode && (
                <div
                  style={{
                    background: '#ecfdf5',
                    border: '1px solid #a7f3d0',
                    borderRadius: 9,
                    padding: '10px 12px',
                  }}
                >
                  <label
                    htmlFor="login-school-pin-input"
                    style={{
                      display: 'block',
                      fontSize: 11.5,
                      fontWeight: 800,
                      color: '#065f46',
                      marginBottom: 4,
                    }}
                  >
                    Nama Singkat / PIN Pribadi Guru (Khusus Lisensi Sekolah 25 Guru):
                  </label>
                  <input
                    id="login-school-pin-input"
                    type="text"
                    className="form-input"
                    placeholder="Contoh: FAJAR_MATEMATIKA atau FAJAR88"
                    value={teacherPinInput}
                    onChange={(e) => {
                      setTeacherPinInput(e.target.value);
                      saveTeacherSyncPin(e.target.value);
                    }}
                    disabled={isActivating}
                    style={{ fontSize: 12.5, padding: '8px 10px', background: '#ffffff' }}
                    required
                  />
                  <div style={{ fontSize: 11, color: '#047857', marginTop: 4 }}>
                    Memisahkan data kelas &amp; soal Anda dari guru lain pada lisensi sekolah yang
                    sama.
                  </div>
                </div>
              )}

              {feedback && (
                <div
                  role={feedback.isError ? 'alert' : 'status'}
                  data-testid="login-feedback-alert"
                  style={{
                    padding: '10px 12px',
                    borderRadius: 9,
                    background: feedback.isError ? '#fef2f2' : '#f0fdf4',
                    border: `1px solid ${feedback.isError ? '#ef4444' : '#10b981'}`,
                    color: feedback.isError ? '#b91c1c' : '#15803d',
                    fontSize: 12.5,
                    fontWeight: 600,
                    lineHeight: 1.45,
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                  }}
                >
                  <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
                  <span>{feedback.text}</span>
                </div>
              )}

              <button
                type="submit"
                data-testid="login-submit-btn"
                disabled={isActivating}
                className="btn btn-primary"
                style={{
                  width: '100%',
                  minHeight: 46,
                  fontSize: 14,
                  fontWeight: 800,
                  justifyContent: 'center',
                }}
              >
                {isActivating ? (
                  <>
                    <Loader2 size={16} className="spin" aria-hidden="true" />
                    <span>Memverifikasi &amp; Memuat Data...</span>
                  </>
                ) : (
                  <span>Masuk &amp; Sinkronkan</span>
                )}
              </button>
            </form>

            {/* Self-Service Klaim Pesanan Lynk.id */}
            <div style={{ paddingTop: 12, borderTop: '1px dashed #cbd5e1' }}>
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
                  fontSize: 12,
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
                    background: '#f8fafc',
                    border: '1px solid #bfdbfe',
                    borderRadius: 10,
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
                    Masukkan Nomor Pesanan (Ref ID) dari bukti pembayaran Lynk.id dan email
                    pembelian Anda untuk menerima kode OTP 6 digit.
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
                      style={{
                        fontSize: 12,
                        flex: '1 1 160px',
                        minWidth: 0,
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                      }}
                    />
                    <input
                      type="email"
                      data-testid="input-lynk-claim-email"
                      className="form-input"
                      placeholder="Email pembelian di Lynk.id"
                      value={claimEmail}
                      onChange={(e) => setClaimEmail(e.target.value)}
                      disabled={claimBusy}
                      style={{ fontSize: 12, flex: '1 1 180px', minWidth: 0 }}
                    />
                  </div>
                  <button
                    type="button"
                    data-testid="btn-request-lynk-otp"
                    disabled={claimBusy || !claimRefId.trim() || !claimEmail.trim()}
                    onClick={handleRequestClaimOtp}
                    className="btn btn-primary btn-sm"
                    style={{ fontSize: 12, minHeight: 38, justifyContent: 'center' }}
                  >
                    {claimBusy ? 'Memproses...' : 'Kirim Kode OTP ke Email'}
                  </button>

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
                        onChange={(e) =>
                          setClaimOtp(e.target.value.replace(/\D/g, '').slice(0, 6))
                        }
                        disabled={claimBusy}
                        style={{
                          fontSize: 13,
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                          letterSpacing: 3,
                          width: 132,
                        }}
                      />
                      <button
                        type="button"
                        data-testid="btn-verify-lynk-otp"
                        disabled={claimBusy || claimOtp.length !== 6}
                        onClick={handleVerifyClaimOtp}
                        className="btn btn-success btn-sm"
                        style={{ fontSize: 12, minHeight: 38, flex: '1 1 160px' }}
                      >
                        {claimBusy ? 'Memverifikasi...' : 'Verifikasi & Ambil Kode'}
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

            {/* Subtle Purchase Links (Tanpa Kartu Harga Besar) */}
            <div
              data-testid="login-purchase-links"
              style={{
                paddingTop: 12,
                borderTop: '1px solid #f1f5f9',
                fontSize: 12,
                color: '#64748b',
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '6px 10px',
                lineHeight: 1.5,
              }}
            >
              <span style={{ fontWeight: 600, color: '#475569' }}>Belum punya kode?</span>
              {personalPurchaseUrl && (
                <a
                  href={personalPurchaseUrl}
                  target={personalLynkUrl ? '_blank' : undefined}
                  rel={personalLynkUrl ? 'noopener noreferrer' : undefined}
                  data-testid="login-buy-personal-link"
                  style={{
                    color: '#2563eb',
                    fontWeight: 700,
                    textDecoration: 'underline',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                  }}
                >
                  <span>
                    {personalLynkUrl
                      ? 'Beli Personal via Lynk.id'
                      : 'Pesan Personal via Email Admin'}
                  </span>
                  {personalLynkUrl && <ExternalLink size={11} aria-hidden="true" />}
                </a>
              )}
              {personalPurchaseUrl && mitraPurchaseUrl && (
                <span style={{ color: '#cbd5e1' }} aria-hidden="true">
                  ·
                </span>
              )}
              {mitraPurchaseUrl && (
                <a
                  href={mitraPurchaseUrl}
                  target={mitraLynkUrl ? '_blank' : undefined}
                  rel={mitraLynkUrl ? 'noopener noreferrer' : undefined}
                  data-testid="login-buy-mitra-link"
                  style={{
                    color: '#047857',
                    fontWeight: 700,
                    textDecoration: 'underline',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                  }}
                >
                  <span>
                    {mitraLynkUrl ? 'Gabung Mitra via Lynk.id' : 'Gabung Mitra via Email Admin'}
                  </span>
                  {mitraLynkUrl && <ExternalLink size={11} aria-hidden="true" />}
                </a>
              )}
            </div>
          </motion.section>
        </div>
      </main>

      {/* Minimal Legal Footer */}
      <footer
        style={{
          borderTop: '1px solid #e2e8f0',
          background: '#ffffff',
          padding: '14px 24px',
          fontSize: 12,
          color: '#64748b',
        }}
      >
        <div
          style={{
            maxWidth: 1120,
            margin: '0 auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <span>© 2026 AsesMerdeka · Administrasi Guru Kurikulum Merdeka</span>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {supportEmail && supportEmailUrl && (
              <>
                <a
                  href={supportEmailUrl}
                  data-testid="login-support-email-link"
                  style={{
                    color: '#1d4ed8',
                    fontSize: 12,
                    fontWeight: 600,
                    textDecoration: 'underline',
                  }}
                >
                  {supportEmail}
                </a>
                <span style={{ color: '#cbd5e1' }}>·</span>
              </>
            )}
            <button
              type="button"
              onClick={() => onOpenLegalModal('terms')}
              style={{
                background: 'none',
                border: 'none',
                padding: 0,
                color: '#475569',
                cursor: 'pointer',
                fontSize: 12,
                fontWeight: 500,
                textDecoration: 'underline',
              }}
            >
              Syarat &amp; Ketentuan
            </button>
            <span style={{ color: '#cbd5e1' }}>·</span>
            <button
              type="button"
              onClick={() => onOpenLegalModal('privacy')}
              style={{
                background: 'none',
                border: 'none',
                padding: 0,
                color: '#475569',
                cursor: 'pointer',
                fontSize: 12,
                fontWeight: 500,
                textDecoration: 'underline',
              }}
            >
              Kebijakan Privasi
            </button>
            <span style={{ color: '#cbd5e1' }}>·</span>
            <button
              type="button"
              onClick={() => onOpenLegalModal('partner')}
              style={{
                background: 'none',
                border: 'none',
                padding: 0,
                color: '#047857',
                cursor: 'pointer',
                fontSize: 12,
                fontWeight: 600,
                textDecoration: 'underline',
              }}
            >
              Program Mitra
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
};
