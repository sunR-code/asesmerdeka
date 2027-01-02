import React, { useState, useEffect, useCallback } from 'react';
import {
  ArrowLeft,
  ShieldCheck,
  KeyRound,
  Copy,
  Check,
  RefreshCw,
  Save,
  Loader2,
  AlertCircle,
  CheckCircle2,
  PlayCircle,
  FileText,
  Mail,
  Download,
  Ban,
  ChevronDown,
  ChevronUp,
  Lock,
  LogOut,
  Printer,
  X,
  Link2,
} from 'lucide-react';
import { getUserQuota } from '../../utils/licenseManager';
import {
  VIDEO_TUTORIAL_CONFIG,
  toSafeYouTubeNoCookieEmbedUrl,
} from '../../data/videoTutorialConfig';
import {
  getPartnerSessionCode,
  savePartnerSessionCode,
  clearPartnerSessionCode,
  fetchPartnerConfig,
  savePartnerConfig,
  rotatePartnerWebhookToken,
  fetchPartnerOrders,
  resendPartnerOrderEmail,
  exportPartnerDeliveryProof,
  revokePartnerOrderLicense,
  fetchPartnerAuthorizationLetter,
  type PartnerConfigData,
  type PartnerOrderSummary,
  type PartnerAuthorizationLetter,
} from '../../utils/partnerService';

export interface PartnerOnboardingPageProps {
  onBack: () => void;
}

function formatDateTimeId(iso?: string | null): string {
  if (!iso) return '-';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('id-ID', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const PartnerOnboardingPage: React.FC<PartnerOnboardingPageProps> = ({ onBack }) => {
  const [sessionCode, setSessionCode] = useState<string>(() => {
    const stored = getPartnerSessionCode();
    if (stored) return stored;
    const quota = getUserQuota();
    if ((quota.resellerRights || quota.tier === 'reseller') && quota.licenseKey) {
      return quota.licenseKey.trim().toUpperCase();
    }
    return '';
  });

  const [codeInput, setCodeInput] = useState('');
  const [isVerifying, setIsVerifying] = useState<boolean>(Boolean(sessionCode));
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [config, setConfig] = useState<PartnerConfigData | null>(null);
  const [orders, setOrders] = useState<PartnerOrderSummary[]>([]);
  const [isLoadingOrders, setIsLoadingOrders] = useState(false);

  // Editable config fields
  const [partnerDisplayName, setPartnerDisplayName] = useState('');
  const [merchantKeyInput, setMerchantKeyInput] = useState('');
  const [productTitleInput, setProductTitleInput] = useState('');
  const [captureModeActive, setCaptureModeActive] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [secondaryForwardUrl, setSecondaryForwardUrl] = useState('');
  const [secondaryForwardEnabled, setSecondaryForwardEnabled] = useState(false);
  const [openApiKeyInput, setOpenApiKeyInput] = useState('');

  // UI feedback & dialogs
  const [isSaving, setIsSaving] = useState(false);
  const [isRotating, setIsRotating] = useState(false);
  const [confirmRotateOpen, setConfirmRotateOpen] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; isError: boolean } | null>(null);

  // Order actions state
  const [activeResendRef, setActiveResendRef] = useState<string | null>(null);
  const [correctedEmailInput, setCorrectedEmailInput] = useState('');
  const [activeRevokeRef, setActiveRevokeRef] = useState<string | null>(null);
  const [revokeReasonInput, setRevokeReasonInput] = useState('');
  const [busyOrderRef, setBusyOrderRef] = useState<string | null>(null);

  // Authorization letter modal
  const [letter, setLetter] = useState<PartnerAuthorizationLetter | null>(null);
  const [isLetterModalOpen, setIsLetterModalOpen] = useState(false);
  const [isLoadingLetter, setIsLoadingLetter] = useState(false);

  const embedVideoUrl = toSafeYouTubeNoCookieEmbedUrl(VIDEO_TUTORIAL_CONFIG.mitraLynkSetupUrl);

  const hydrateConfigFields = (cfg: PartnerConfigData) => {
    setConfig(cfg);
    setPartnerDisplayName(cfg.partnerDisplayName || '');
    setProductTitleInput(cfg.productMatchTitles?.[0] || '');
    setCaptureModeActive(Boolean(cfg.captureModeActive));
    setSecondaryForwardUrl(cfg.secondaryForwardUrl || '');
    setSecondaryForwardEnabled(Boolean(cfg.secondaryForwardEnabled));
  };

  const loadOrders = useCallback(async (code: string) => {
    setIsLoadingOrders(true);
    try {
      const res = await fetchPartnerOrders(code, 1, 20);
      if (res.ok) {
        setOrders(res.orders);
      }
    } finally {
      setIsLoadingOrders(false);
    }
  }, []);

  const verifyAndEnter = useCallback(
    async (rawCode: string) => {
      const clean = (rawCode || '').trim().toUpperCase();
      if (!clean) {
        setAuthError('Masukkan kode lisensi AsesMerdeka Mitra (ASM-RS26-...) Anda.');
        setIsVerifying(false);
        return;
      }
      setIsVerifying(true);
      setAuthError(null);
      const res = await fetchPartnerConfig(clean);
      if (res.ok) {
        savePartnerSessionCode(clean);
        setSessionCode(clean);
        hydrateConfigFields(res.config);
        setIsAuthenticated(true);
        void loadOrders(clean);
      } else {
        clearPartnerSessionCode();
        setIsAuthenticated(false);
        setConfig(null);
        setAuthError(res.message);
      }
      setIsVerifying(false);
    },
    [loadOrders]
  );

  useEffect(() => {
    if (!sessionCode) {
      setIsVerifying(false);
      return;
    }
    void verifyAndEnter(sessionCode);
    // Run initial session check once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleLoginSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void verifyAndEnter(codeInput);
  };

  const handleLogout = () => {
    clearPartnerSessionCode();
    setSessionCode('');
    setCodeInput('');
    setIsAuthenticated(false);
    setConfig(null);
    setOrders([]);
    setFeedback(null);
    setMerchantKeyInput('');
    setOpenApiKeyInput('');
  };

  const handleRefreshConfig = async () => {
    if (!sessionCode) return;
    setFeedback(null);
    const res = await fetchPartnerConfig(sessionCode);
    if (res.ok) {
      hydrateConfigFields(res.config);
      void loadOrders(sessionCode);
      setFeedback({ text: 'Status koneksi & pesanan diperbarui.', isError: false });
    } else {
      setFeedback({ text: res.message, isError: true });
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionCode || isSaving) return;
    setIsSaving(true);
    setFeedback(null);
    try {
      const titles = productTitleInput
        .split(/\r?\n|,/)
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await savePartnerConfig(sessionCode, {
        partnerDisplayName: partnerDisplayName.trim(),
        ...(merchantKeyInput.trim() ? { merchantKey: merchantKeyInput.trim() } : {}),
        ...(openApiKeyInput.trim() ? { openApiKey: openApiKeyInput.trim() } : {}),
        productMatchTitles: titles,
        captureModeActive,
        secondaryForwardUrl: secondaryForwardUrl.trim(),
        secondaryForwardEnabled: Boolean(secondaryForwardEnabled && secondaryForwardUrl.trim()),
      });
      if (res.ok) {
        hydrateConfigFields(res.config);
        setMerchantKeyInput('');
        setOpenApiKeyInput('');
        setFeedback({ text: res.message, isError: false });
      } else {
        setFeedback({ text: res.message, isError: true });
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleCopyWebhookUrl = () => {
    if (!config?.webhookUrl) return;
    navigator.clipboard?.writeText(config.webhookUrl).catch(() => {});
    setCopiedWebhook(true);
    setTimeout(() => setCopiedWebhook(false), 2500);
  };

  const handleRotateWebhookUrl = async () => {
    if (!sessionCode || isRotating) return;
    setIsRotating(true);
    setConfirmRotateOpen(false);
    setFeedback(null);
    try {
      const res = await rotatePartnerWebhookToken(sessionCode);
      if (res.ok) {
        hydrateConfigFields(res.config);
        setFeedback({ text: res.message, isError: false });
      } else {
        setFeedback({ text: res.message, isError: true });
      }
    } finally {
      setIsRotating(false);
    }
  };

  const handleResendEmail = async (refId: string) => {
    if (!sessionCode || busyOrderRef) return;
    setBusyOrderRef(refId);
    setFeedback(null);
    try {
      const res = await resendPartnerOrderEmail(
        sessionCode,
        refId,
        correctedEmailInput.trim() || undefined
      );
      setFeedback({ text: res.message, isError: !res.ok });
      if (res.ok && res.order) {
        setOrders((prev) => prev.map((o) => (o.refId === refId ? res.order! : o)));
        setActiveResendRef(null);
        setCorrectedEmailInput('');
      }
    } finally {
      setBusyOrderRef(null);
    }
  };

  const handleDownloadProof = async (refId: string) => {
    if (!sessionCode || busyOrderRef) return;
    setBusyOrderRef(refId);
    setFeedback(null);
    try {
      const res = await exportPartnerDeliveryProof(sessionCode, refId);
      if (!res.ok) {
        setFeedback({ text: res.message, isError: true });
        return;
      }
      try {
        const blob = new Blob([res.textContent], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Bukti_Pengiriman_${refId}.txt`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch {
        // fallback clipboard copy
        navigator.clipboard?.writeText(res.textContent).catch(() => {});
      }
      setFeedback({ text: `Bukti pengiriman pesanan ${refId} berhasil diunduh.`, isError: false });
    } finally {
      setBusyOrderRef(null);
    }
  };

  const handleRevokeOrder = async (refId: string) => {
    if (!sessionCode || busyOrderRef) return;
    if (revokeReasonInput.trim().length < 5) {
      setFeedback({ text: 'Alasan pencabutan minimal 5 karakter.', isError: true });
      return;
    }
    setBusyOrderRef(refId);
    setFeedback(null);
    try {
      const res = await revokePartnerOrderLicense(sessionCode, refId, revokeReasonInput.trim());
      setFeedback({ text: res.message, isError: !res.ok });
      if (res.ok) {
        setActiveRevokeRef(null);
        setRevokeReasonInput('');
        void loadOrders(sessionCode);
      }
    } finally {
      setBusyOrderRef(null);
    }
  };

  const handleOpenLetter = async () => {
    if (!sessionCode || isLoadingLetter) return;
    setIsLoadingLetter(true);
    setFeedback(null);
    try {
      const res = await fetchPartnerAuthorizationLetter(sessionCode);
      if (res.ok) {
        setLetter(res.letter);
        setIsLetterModalOpen(true);
      } else {
        setFeedback({ text: res.message, isError: true });
      }
    } finally {
      setIsLoadingLetter(false);
    }
  };

  // --- Gate / Login View ---
  if (!isAuthenticated) {
    return (
      <div
        style={{
          minHeight: '100vh',
          background: 'linear-gradient(135deg, #f8fafc 0%, #ecfdf5 100%)',
          padding: '24px 16px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <div style={{ width: '100%', maxWidth: 480 }}>
          <button
            type="button"
            onClick={onBack}
            className="btn btn-outline btn-sm"
            style={{ marginBottom: 16, display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <ArrowLeft size={14} />
            <span>Kembali ke Aplikasi</span>
          </button>

          <div
            style={{
              background: '#ffffff',
              borderRadius: 'var(--radius-lg)',
              border: '1px solid #d1fae5',
              padding: '28px 24px',
              boxShadow: 'var(--shadow-md)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
              <div
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 'var(--radius-md)',
                  background: '#ecfdf5',
                  color: '#059669',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <ShieldCheck size={24} />
              </div>
              <div>
                <h1 style={{ fontSize: 19, fontWeight: 900, color: '#0f172a', margin: 0 }}>
                  Integrasi Mitra Lynk.id
                </h1>
                <p style={{ fontSize: 12.5, color: '#64748b', margin: '2px 0 0 0' }}>
                  Halaman khusus pemegang lisensi <strong>AsesMerdeka Mitra</strong> (ASM-RS26-*)
                </p>
              </div>
            </div>

            {isVerifying ? (
              <div style={{ padding: '20px 0', textAlign: 'center', color: '#475569', fontSize: 13 }}>
                <Loader2 size={20} className="spin" style={{ marginBottom: 8 }} />
                <div>Memverifikasi kode lisensi Mitra...</div>
              </div>
            ) : (
              <form onSubmit={handleLoginSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <label htmlFor="partner-license-code" className="form-label" style={{ fontSize: 12.5 }}>
                  Masukkan Kode Lisensi Mitra Anda
                </label>
                <div style={{ position: 'relative' }}>
                  <KeyRound
                    size={16}
                    color="#64748b"
                    style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)' }}
                  />
                  <input
                    id="partner-license-code"
                    type="text"
                    className="form-input"
                    value={codeInput}
                    onChange={(e) => setCodeInput(e.target.value)}
                    placeholder="ASM-RS26-XXXX-XXXX-XXXX"
                    autoComplete="off"
                    style={{ paddingLeft: 36, fontFamily: 'monospace', fontSize: 13 }}
                  />
                </div>
                <p style={{ fontSize: 11.5, color: '#64748b', margin: 0, lineHeight: 1.5 }}>
                  Salin kode <strong>ASM-RS26-...</strong> dari email aktivasi pembelian AsesMerdeka Mitra Anda.
                  Untuk keamanan, kode tidak disertakan di alamat URL.
                </p>

                {authError && (
                  <div
                    role="alert"
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: '#fef2f2',
                      border: '1px solid #fca5a5',
                      color: '#b91c1c',
                      fontSize: 12.5,
                      fontWeight: 600,
                      display: 'flex',
                      gap: 8,
                      alignItems: 'flex-start',
                    }}
                  >
                    <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                    <span>{authError}</span>
                  </div>
                )}

                <button
                  type="submit"
                  className="btn btn-primary"
                  style={{
                    background: '#059669',
                    borderColor: '#059669',
                    fontWeight: 800,
                    padding: '11px 16px',
                  }}
                >
                  Masuk Integrasi Mitra
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    );
  }

  // --- Authenticated Partner Integration Page ---
  return (
    <div style={{ minHeight: '100vh', background: '#f7f8fa', overflowX: 'hidden' }}>
      <header
        style={{
          background: '#ffffff',
          borderBottom: '1px solid #e2e8f0',
          padding: '14px 16px',
          position: 'sticky',
          top: 0,
          zIndex: 20,
        }}
      >
        <div
          style={{
            maxWidth: 980,
            margin: '0 auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <div
              style={{
                width: 36,
                height: 36,
                borderRadius: 10,
                background: '#ecfdf5',
                color: '#059669',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Link2 size={20} />
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 15, fontWeight: 900, color: '#0f172a' }}>
                Integrasi Mitra Lynk.id
              </div>
              <div style={{ fontSize: 11.5, color: '#64748b' }}>
                ID Mitra: <strong>{config?.resellerId}</strong> • Pelanggan Terbit:{' '}
                <strong>{config?.customerCount ?? 0}</strong>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={handleRefreshConfig}
              className="btn btn-outline btn-sm"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
            >
              <RefreshCw size={13} />
              <span>Cek Status</span>
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="btn btn-outline btn-sm"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
            >
              <LogOut size={13} />
              <span>Keluar</span>
            </button>
            <button
              type="button"
              onClick={onBack}
              className="btn btn-primary btn-sm"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
            >
              <ArrowLeft size={13} />
              <span>Aplikasi Guru</span>
            </button>
          </div>
        </div>
      </header>

      <main style={{ maxWidth: 980, margin: '0 auto', padding: '20px 16px 48px', display: 'flex', flexDirection: 'column', gap: 20 }}>
        {config?.isSuspended && (
          <div
            role="alert"
            style={{
              padding: '12px 16px',
              borderRadius: 'var(--radius-md)',
              background: '#fef2f2',
              border: '1.5px solid #f87171',
              color: '#991b1b',
              fontSize: 13,
              fontWeight: 700,
              display: 'flex',
              alignItems: 'flex-start',
              gap: 10,
            }}
          >
            <AlertCircle size={18} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>
              Keanggotaan Mitra sedang ditangguhkan (suspended). Pesanan baru dikarantina dan konfigurasi
              dikunci sementara, namun lisensi pelanggan yang sudah terbit tetap aktif 100%.
            </span>
          </div>
        )}

        {feedback && (
          <div
            role="status"
            aria-live="polite"
            style={{
              padding: '12px 16px',
              borderRadius: 'var(--radius-md)',
              background: feedback.isError ? '#fef2f2' : '#f0fdf4',
              border: `1.5px solid ${feedback.isError ? '#ef4444' : '#10b981'}`,
              color: feedback.isError ? '#b91c1c' : '#15803d',
              fontSize: 13,
              fontWeight: 700,
              display: 'flex',
              alignItems: 'center',
              gap: 10,
            }}
          >
            {feedback.isError ? <AlertCircle size={17} /> : <CheckCircle2 size={17} />}
            <span>{feedback.text}</span>
          </div>
        )}

        {/* Bagian 1: Video Tutorial & Checklist 4 Langkah */}
        <section
          style={{
            background: '#ffffff',
            borderRadius: 'var(--radius-lg)',
            border: '1px solid #e2e8f0',
            padding: '20px 22px',
            boxShadow: 'var(--shadow-sm)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
            <PlayCircle size={22} color="#059669" />
            <div>
              <h2 style={{ fontSize: 16, fontWeight: 800, color: '#0f172a', margin: 0 }}>
                1. Video Tutorial &amp; Panduan Pasang Sekali (Lynk.id)
              </h2>
              <p style={{ fontSize: 12, color: '#64748b', margin: '2px 0 0 0' }}>
                Berjalan di paket Lynk.id Basic Gratis (Rp0). Laporan omzet &amp; penarikan dana tetap 100% di dashboard Lynk.id Anda.
              </p>
            </div>
          </div>

          {embedVideoUrl ? (
            <div
              style={{
                position: 'relative',
                width: '100%',
                paddingBottom: '56.25%',
                borderRadius: 10,
                overflow: 'hidden',
                border: '1px solid #e2e8f0',
                marginBottom: 14,
              }}
            >
              <iframe
                src={embedVideoUrl}
                title="Video Tutorial Integrasi Lynk.id Mitra AsesMerdeka"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 0 }}
              />
            </div>
          ) : (
            <div
              style={{
                padding: '18px 16px',
                borderRadius: 10,
                background: 'linear-gradient(135deg, #f0fdf4 0%, #eff6ff 100%)',
                border: '1px dashed #6ee7b7',
                marginBottom: 14,
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <PlayCircle size={28} color="#059669" style={{ flexShrink: 0 }} />
              <div style={{ minWidth: 200, flex: 1 }}>
                <div style={{ fontSize: 13.5, fontWeight: 800, color: '#065f46' }}>
                  Slot Video Tutorial Resmi (Segera Disematkan)
                </div>
                <div style={{ fontSize: 12, color: '#334155', marginTop: 2 }}>
                  Video rekaman langkah demi langkah akan disematkan di area ini. Sementara itu, ikuti 4 langkah ringkas di bawah.
                </div>
              </div>
            </div>
          )}

          <ol style={{ margin: 0, paddingLeft: 20, fontSize: 12.5, color: '#334155', lineHeight: 1.7 }}>
            <li>Buat 1 produk digital di Lynk.id dengan harga jual pilihan Anda, lalu wajibkan kolom <strong>Nama</strong> dan <strong>Email</strong> pada form checkout.</li>
            <li>Salin <strong>URL Webhook Unik</strong> di Bagian 2, buka Dashboard Lynk.id → <em>Settings → Integrations → Webhook</em>, tempel &amp; klik <strong>Save URL</strong>.</li>
            <li>Salin <strong>Merchant Key</strong> dari Lynk.id, masukkan ke form di bawah bersama <strong>Judul Produk Persis</strong>, lalu klik <strong>Simpan Konfigurasi Lynk.id</strong>.</li>
            <li>Klik <strong>Test URL</strong> di Lynk.id — badge status di bawah akan berubah hijau otomatis saat koneksi aktif.</li>
          </ol>
        </section>

        {/* Bagian 2: Form Koneksi Webhook Lynk.id */}
        <section
          style={{
            background: '#ffffff',
            borderRadius: 'var(--radius-lg)',
            border: '1px solid #e2e8f0',
            padding: '20px 22px',
            boxShadow: 'var(--shadow-sm)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
              borderBottom: '1px solid #f1f5f9',
              paddingBottom: 12,
              marginBottom: 16,
            }}
          >
            <div>
              <h2 style={{ fontSize: 16, fontWeight: 800, color: '#0f172a', margin: 0 }}>
                2. Form Koneksi Webhook Lynk.id
              </h2>
              <p style={{ fontSize: 12, color: '#64748b', margin: '2px 0 0 0' }}>
                Merchant Key &amp; kredensial opsional dienkripsi AES-256-GCM dan tidak pernah ditampilkan kembali.
              </p>
            </div>
            <span
              style={{
                fontSize: 11.5,
                fontWeight: 800,
                padding: '5px 10px',
                borderRadius: 99,
                background: config?.lastTestEventAt ? '#dcfce7' : '#fef3c7',
                color: config?.lastTestEventAt ? '#166534' : '#92400e',
              }}
            >
              {config?.lastTestEventAt
                ? `● Webhook Terhubung (${formatDateTimeId(config.lastTestEventAt)})`
                : '○ Menunggu Test URL Lynk.id'}
            </span>
          </div>

          <div style={{ marginBottom: 16 }}>
            <label className="form-label" style={{ fontSize: 12.5 }}>
              URL Webhook Unik Anda (Tempel di Dashboard Lynk.id)
            </label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                type="text"
                readOnly
                className="form-input"
                value={config?.webhookUrl || 'Belum tersedia — pastikan enkripsi server aktif'}
                style={{ fontFamily: 'monospace', fontSize: 12, flex: 1, minWidth: 220, background: '#f8fafc' }}
              />
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={handleCopyWebhookUrl}
                disabled={!config?.webhookUrl}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                {copiedWebhook ? <Check size={14} color="#059669" /> : <Copy size={14} />}
                <span>{copiedWebhook ? 'Tersalin' : 'Salin URL'}</span>
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => setConfirmRotateOpen(true)}
                disabled={isRotating || config?.isSuspended}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                {isRotating ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
                <span>Putar Ulang URL</span>
              </button>
            </div>
            {confirmRotateOpen && (
              <div
                role="alertdialog"
                style={{
                  marginTop: 10,
                  padding: '10px 12px',
                  borderRadius: 8,
                  background: '#fffbeb',
                  border: '1px solid #fcd34d',
                  fontSize: 12,
                  color: '#92400e',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                }}
              >
                <span>URL Webhook lama akan langsung tidak berlaku setelah diputar ulang. Lanjutkan?</span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="btn btn-primary btn-sm" onClick={handleRotateWebhookUrl}>
                    Ya, Ganti URL
                  </button>
                  <button type="button" className="btn btn-outline btn-sm" onClick={() => setConfirmRotateOpen(false)}>
                    Batal
                  </button>
                </div>
              </div>
            )}
          </div>

          <form onSubmit={handleSaveConfig} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
              <div>
                <label htmlFor="partner-display-name" className="form-label" style={{ fontSize: 12.5 }}>
                  Nama Toko / Mitra (Tampil di Email Pembeli)
                </label>
                <input
                  id="partner-display-name"
                  type="text"
                  className="form-input"
                  placeholder="Contoh: EduKarya Guru Nusantara"
                  value={partnerDisplayName}
                  onChange={(e) => setPartnerDisplayName(e.target.value)}
                  disabled={config?.isSuspended}
                />
              </div>

              <div>
                <label htmlFor="partner-merchant-key" className="form-label" style={{ fontSize: 12.5 }}>
                  Merchant Key Lynk.id{' '}
                  {config?.hasMerchantKey && (
                    <span style={{ color: '#059669', fontSize: 11 }}>
                      (Tersimpan: {config.merchantKeyMask || '••••'})
                    </span>
                  )}
                </label>
                <div style={{ position: 'relative' }}>
                  <Lock
                    size={14}
                    color="#64748b"
                    style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)' }}
                  />
                  <input
                    id="partner-merchant-key"
                    type="password"
                    className="form-input"
                    autoComplete="new-password"
                    placeholder={config?.hasMerchantKey ? 'Kosongkan jika tidak ingin mengganti' : 'Tempel Merchant Key dari Lynk.id'}
                    value={merchantKeyInput}
                    onChange={(e) => setMerchantKeyInput(e.target.value)}
                    disabled={config?.isSuspended}
                    style={{ paddingLeft: 32, fontFamily: 'monospace', fontSize: 12.5 }}
                  />
                </div>
              </div>
            </div>

            <div>
              <label htmlFor="partner-product-title" className="form-label" style={{ fontSize: 12.5 }}>
                Judul Produk Persis di Lynk.id (Exact Title)
              </label>
              <input
                id="partner-product-title"
                type="text"
                className="form-input"
                placeholder="Contoh: Akses AsesMerdeka Personal 1 Tahun"
                value={productTitleInput}
                onChange={(e) => setProductTitleInput(e.target.value)}
                disabled={config?.isSuspended}
              />
              <p style={{ fontSize: 11.5, color: '#64748b', margin: '4px 0 0 0' }}>
                Hanya transaksi dengan judul produk ini (atau UUID yang sudah terkunci) yang akan menerbitkan lisensi AsesMerdeka.
                Produk lain di akun Lynk.id Anda tetap aman diabaikan.
              </p>
            </div>

            <div
              style={{
                padding: '12px 14px',
                borderRadius: 8,
                background: '#f8fafc',
                border: '1px solid #e2e8f0',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={captureModeActive}
                  onChange={(e) => setCaptureModeActive(e.target.checked)}
                  disabled={config?.isSuspended}
                />
                <span>Mode Tangkap Produk Otomatis (Capture UUID pada transaksi uji berikutnya)</span>
              </label>
              {config?.capturedItemUuid && (
                <div style={{ fontSize: 11.5, color: '#065f46' }}>
                  ✓ UUID Produk Terkunci: <code style={{ fontFamily: 'monospace' }}>{config.capturedItemUuid}</code>
                  {config.capturedSnapshot?.title ? ` — ${config.capturedSnapshot.title}` : ''}
                </div>
              )}
            </div>

            {/* Accordion Opsi Lanjutan */}
            <div style={{ border: '1px solid #e2e8f0', borderRadius: 8 }}>
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                style={{
                  width: '100%',
                  background: '#f8fafc',
                  border: 0,
                  padding: '10px 14px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  cursor: 'pointer',
                  fontSize: 12.5,
                  fontWeight: 700,
                  color: '#334155',
                  borderRadius: 8,
                }}
              >
                <span>Opsi Lanjutan (Opsional): Webhook Forwarder &amp; Open API Key</span>
                {showAdvanced ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
              </button>

              {showAdvanced && (
                <div style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div>
                    <label htmlFor="partner-forward-url" className="form-label" style={{ fontSize: 12 }}>
                      Secondary Webhook Forwarder URL (StarSender / KIRIM.EMAIL / n8n)
                    </label>
                    <input
                      id="partner-forward-url"
                      type="url"
                      className="form-input"
                      placeholder="https://hook.contoh-anda.id/lynk"
                      value={secondaryForwardUrl}
                      onChange={(e) => setSecondaryForwardUrl(e.target.value)}
                      disabled={config?.isSuspended}
                      style={{ fontFamily: 'monospace', fontSize: 12 }}
                    />
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, fontSize: 12, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={secondaryForwardEnabled}
                        onChange={(e) => setSecondaryForwardEnabled(e.target.checked)}
                        disabled={config?.isSuspended || !secondaryForwardUrl.trim()}
                      />
                      <span>Teruskan salinan event Lynk.id (payload asli + X-Lynk-Signature) secara asinkron</span>
                    </label>
                  </div>

                  <div>
                    <label htmlFor="partner-openapi-key" className="form-label" style={{ fontSize: 12 }}>
                      Open API Key Lynk.id (lynk_sk_*, opsional){' '}
                      {config?.hasOpenApiKey && (
                        <span style={{ color: '#059669' }}>(Tersimpan: {config.openApiKeyMask || '••••'})</span>
                      )}
                    </label>
                    <input
                      id="partner-openapi-key"
                      type="password"
                      className="form-input"
                      autoComplete="new-password"
                      placeholder="Opsional — kosongkan jika memakai paket Basic gratis"
                      value={openApiKeyInput}
                      onChange={(e) => setOpenApiKeyInput(e.target.value)}
                      disabled={config?.isSuspended}
                      style={{ fontFamily: 'monospace', fontSize: 12 }}
                    />
                  </div>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={isSaving || config?.isSuspended}
                style={{
                  background: '#059669',
                  borderColor: '#059669',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 7,
                  fontWeight: 800,
                }}
              >
                {isSaving ? <Loader2 size={16} className="spin" /> : <Save size={16} />}
                <span>Simpan Konfigurasi Lynk.id</span>
              </button>
            </div>
          </form>
        </section>

        {/* Bagian 3: Riwayat Order Darurat & Surat Otorisasi Mitra */}
        <section
          style={{
            background: '#ffffff',
            borderRadius: 'var(--radius-lg)',
            border: '1px solid #e2e8f0',
            padding: '20px 22px',
            boxShadow: 'var(--shadow-sm)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
              marginBottom: 14,
            }}
          >
            <div>
              <h2 style={{ fontSize: 16, fontWeight: 800, color: '#0f172a', margin: 0 }}>
                3. Alat Darurat Order Pelanggan &amp; Bukti Pengiriman
              </h2>
              <p style={{ fontSize: 12, color: '#64748b', margin: '2px 0 0 0' }}>
                Laporan omzet &amp; penarikan dana tetap di Lynk.id. Gunakan area ini untuk kirim ulang email, bukti kirim 24 jam, atau pencabutan refund resmi.
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={handleOpenLetter}
                disabled={isLoadingLetter}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, borderColor: '#059669', color: '#065f46' }}
              >
                {isLoadingLetter ? <Loader2 size={14} className="spin" /> : <FileText size={14} />}
                <span>Surat Otorisasi Mitra Resmi</span>
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => void loadOrders(sessionCode)}
                disabled={isLoadingOrders}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                <RefreshCw size={14} />
                <span>Muat Ulang</span>
              </button>
            </div>
          </div>

          {orders.length === 0 ? (
            <div
              style={{
                padding: '20px',
                borderRadius: 10,
                background: '#f8fafc',
                border: '1px solid #e2e8f0',
                fontSize: 12.5,
                color: '#64748b',
                textAlign: 'center',
              }}
            >
              Belum ada pesanan pelanggan otomatis yang tercatat melalui webhook Mitra Anda.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {orders.map((order) => (
                <div
                  key={order.refId}
                  style={{
                    border: '1px solid #e2e8f0',
                    borderRadius: 10,
                    padding: '12px 14px',
                    background: '#fcfcfd',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <div>
                      <div style={{ fontWeight: 800, fontSize: 13, color: '#0f172a', wordBreak: 'break-all' }}>
                        {order.refId} {order.customerName ? `• ${order.customerName}` : ''}
                      </div>
                      <div style={{ fontSize: 11.5, color: '#64748b' }}>
                        {order.customerEmailMasked || '-'} • {order.maskedLicenseCode || '-'} •{' '}
                        {formatDateTimeId(order.issuedAt)}
                      </div>
                    </div>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 800,
                        padding: '3px 9px',
                        borderRadius: 99,
                        background:
                          order.status === 'issued'
                            ? '#dcfce7'
                            : order.status === 'revoked'
                            ? '#fee2e2'
                            : '#fef3c7',
                        color:
                          order.status === 'issued'
                            ? '#166534'
                            : order.status === 'revoked'
                            ? '#991b1b'
                            : '#92400e',
                      }}
                    >
                      {order.status.toUpperCase()}
                      {order.quarantineReason ? ` (${order.quarantineReason})` : ''}
                    </span>
                  </div>

                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      disabled={busyOrderRef !== null}
                      onClick={() => void handleDownloadProof(order.refId)}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                    >
                      <Download size={13} />
                      <span>Unduh Bukti Kirim</span>
                    </button>
                    {order.status === 'issued' && !config?.isSuspended && (
                      <>
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          disabled={busyOrderRef !== null}
                          onClick={() => {
                            setActiveResendRef(activeResendRef === order.refId ? null : order.refId);
                            setActiveRevokeRef(null);
                            setCorrectedEmailInput('');
                          }}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                        >
                          <Mail size={13} />
                          <span>Kirim Ulang Email</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          disabled={busyOrderRef !== null}
                          onClick={() => {
                            setActiveRevokeRef(activeRevokeRef === order.refId ? null : order.refId);
                            setActiveResendRef(null);
                            setRevokeReasonInput('');
                          }}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#b91c1c', borderColor: '#fca5a5' }}
                        >
                          <Ban size={13} />
                          <span>Cabut (Refund)</span>
                        </button>
                      </>
                    )}
                  </div>

                  {activeResendRef === order.refId && (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', paddingTop: 6 }}>
                      <input
                        type="email"
                        className="form-input"
                        placeholder="Email koreksi (opsional — kosongkan jika sama)"
                        value={correctedEmailInput}
                        onChange={(e) => setCorrectedEmailInput(e.target.value)}
                        style={{ flex: 1, minWidth: 200, fontSize: 12 }}
                      />
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busyOrderRef === order.refId}
                        onClick={() => void handleResendEmail(order.refId)}
                      >
                        Kirim Sekarang
                      </button>
                    </div>
                  )}

                  {activeRevokeRef === order.refId && (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', paddingTop: 6 }}>
                      <input
                        type="text"
                        className="form-input"
                        placeholder="Alasan pencabutan (min. 5 karakter, mis. Refund resmi)"
                        value={revokeReasonInput}
                        onChange={(e) => setRevokeReasonInput(e.target.value)}
                        style={{ flex: 1, minWidth: 220, fontSize: 12 }}
                      />
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busyOrderRef === order.refId}
                        onClick={() => void handleRevokeOrder(order.refId)}
                        style={{ background: '#dc2626', borderColor: '#dc2626' }}
                      >
                        Konfirmasi Cabut
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </main>

      {/* Modal Surat Otorisasi Mitra Resmi */}
      {isLetterModalOpen && letter && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Surat Otorisasi Mitra Resmi"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.55)',
            zIndex: 50,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div
            style={{
              background: '#ffffff',
              borderRadius: 14,
              maxWidth: 640,
              width: '100%',
              maxHeight: '90vh',
              overflowY: 'auto',
              padding: '24px 26px',
              boxShadow: 'var(--shadow-lg)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 900, color: '#0f172a' }}>
                Surat Otorisasi Mitra Resmi
              </h3>
              <button
                type="button"
                onClick={() => setIsLetterModalOpen(false)}
                className="btn btn-outline btn-sm"
                aria-label="Tutup"
              >
                <X size={16} />
              </button>
            </div>

            <div style={{ border: '1px solid #cbd5e1', borderRadius: 10, padding: '20px', fontSize: 13, lineHeight: 1.65, color: '#1e293b' }}>
              <div style={{ fontWeight: 900, fontSize: 15, color: '#065f46', marginBottom: 4 }}>
                {letter.issuerName.toUpperCase()} — SURAT OTORISASI DISTRIBUSI RESMI
              </div>
              <div style={{ fontSize: 12, color: '#475569', marginBottom: 14 }}>
                Nomor: <strong>{letter.documentNumber}</strong> • Tanggal: {formatDateTimeId(letter.issuedDate)}
              </div>
              <p style={{ margin: '0 0 10px' }}>
                Dengan ini menyatakan bahwa:
              </p>
              <div style={{ background: '#f8fafc', padding: '10px 12px', borderRadius: 8, marginBottom: 12, fontSize: 12.5 }}>
                <div>Nama Mitra: <strong>{letter.partnerName}</strong></div>
                <div>ID Mitra: <strong>{letter.resellerId}</strong></div>
                <div>Kode Lisensi (Tersamar): <code style={{ fontFamily: 'monospace' }}>{letter.maskedPartnerCode}</code></div>
                <div>Status Keanggotaan: <strong>{letter.partnerStatus.toUpperCase()}</strong></div>
              </div>
              <p style={{ margin: '0 0 10px' }}>{letter.rightsSummary}</p>
              <p style={{ margin: 0, fontSize: 12, color: '#64748b' }}>
                Diterbitkan secara otomatis oleh sistem resmi {letter.issuerName} ({letter.officialAppUrl}).
              </p>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => window.print()}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: '#059669', borderColor: '#059669' }}
              >
                <Printer size={14} />
                <span>Cetak / Simpan PDF</span>
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => setIsLetterModalOpen(false)}
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
