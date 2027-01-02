import React, { useState } from 'react';
import {
  Mail,
  Save,
  Copy,
  Check,
  Smartphone,
  Cloud,
  CheckCircle2,
  AlertCircle,
  FileCode,
  Database,
  Loader2,
  RefreshCw,
  Layers,
  ListChecks,
  PlayCircle,
  GitCompare,
  ShieldAlert,
} from 'lucide-react';
import {
  getConfiguredIndividuMaxDevices,
  setConfiguredIndividuMaxDevices,
  getCloudSeatTrackerUrl,
  saveCloudSeatTrackerUrl,
} from '../../utils/licenseManager';
import {
  getAdminSessionPin,
  fetchAdminLicensesPaginated,
  migrateLicenseRegistryV2,
  runWorkspaceRetentionBackfillDiff,
  listCleanupJournals,
  resumeWorkspaceCleanupJournal,
  type AdminPaginatedLicensesResult,
  type AdminRegistryMigrationReport,
  type AdminBackfillDiffResult,
  type AdminCleanupJournalsResult,
  type AdminResumeCleanupResult,
} from '../../utils/adminService';

const GOOGLE_APPS_SCRIPT_TEMPLATE = `// Tempel kode ini di Google Sheet -> Extensions -> Apps Script -> Deploy as Web App (Anyone)
function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var body = JSON.parse(e.postData.contents);
    var code = String(body.licenseCode || '').toUpperCase().trim();
    var deviceId = String(body.deviceId || '').toUpperCase().trim();
    var maxSeats = Number(body.maxSeats || 2);
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
    var data = sheet.getDataRange().getValues();
    var devices = [];
    for (var i = 1; i < data.length; i++) {
      if (String(data[i][0]) === code) {
        if (devices.indexOf(String(data[i][1])) === -1) devices.push(String(data[i][1]));
      }
    }
    if (devices.indexOf(deviceId) !== -1) {
      return ContentService.createTextOutput(JSON.stringify({ allowed: true, usedSeats: devices.length, maxSeats: maxSeats })).setMimeType(ContentService.MimeType.JSON);
    }
    if (devices.length >= maxSeats) {
      return ContentService.createTextOutput(JSON.stringify({
        allowed: false,
        usedSeats: devices.length,
        maxSeats: maxSeats,
        message: 'Batas perangkat terlampaui (' + devices.length + '/' + maxSeats + ' perangkat). Kode lisensi sudah terkunci pada perangkat pemilik pertama dan tidak dapat dijual ulang.'
      })).setMimeType(ContentService.MimeType.JSON);
    }
    sheet.appendRow([code, deviceId, body.hardwareFp || '', new Date().toISOString()]);
    devices.push(deviceId);
    return ContentService.createTextOutput(JSON.stringify({ allowed: true, usedSeats: devices.length, maxSeats: maxSeats })).setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}`;

export interface AdminSettingsTabProps {
  adminPin?: string;
}

type MaintenanceActionKey =
  | 'pagination'
  | 'migrate_dry_run'
  | 'migrate_apply'
  | 'backfill_diff'
  | 'list_journals'
  | 'resume_cleanup';

export const AdminSettingsTab: React.FC<AdminSettingsTabProps> = ({ adminPin }) => {
  const [maxIndividuSeats, setMaxIndividuSeats] = useState(() => getConfiguredIndividuMaxDevices());
  const [cloudTrackerUrl, setCloudTrackerUrl] = useState(() => getCloudSeatTrackerUrl());

  const [copiedScript, setCopiedScript] = useState(false);
  const [showScriptModal, setShowScriptModal] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; isError: boolean } | null>(null);

  // Fase 5 — Pemeliharaan & Skala Redis State
  const [activeAction, setActiveAction] = useState<MaintenanceActionKey | null>(null);
  const [confirmMigrateOpen, setConfirmMigrateOpen] = useState(false);
  const [maintFeedback, setMaintFeedback] = useState<{ text: string; isError: boolean } | null>(null);
  const [paginationResult, setPaginationResult] = useState<AdminPaginatedLicensesResult | null>(null);
  const [migrationResult, setMigrationResult] = useState<AdminRegistryMigrationReport | null>(null);
  const [backfillResult, setBackfillResult] = useState<AdminBackfillDiffResult | null>(null);
  const [journalsResult, setJournalsResult] = useState<AdminCleanupJournalsResult | null>(null);
  const [resumeResult, setResumeResult] = useState<AdminResumeCleanupResult | null>(null);

  const resolvedPin = (adminPin || getAdminSessionPin()).trim();

  const runMaintenanceAction = async (
    actionKey: MaintenanceActionKey,
    fn: (pin: string) => Promise<{ ok: boolean; message: string }>
  ) => {
    if (activeAction) return;
    if (!resolvedPin) {
      setMaintFeedback({
        text: 'Sesi PIN Admin tidak ditemukan. Silakan login ulang ke Portal Admin.',
        isError: true,
      });
      return;
    }
    setActiveAction(actionKey);
    setMaintFeedback(null);
    try {
      const outcome = await fn(resolvedPin);
      setMaintFeedback({
        text: outcome.message,
        isError: !outcome.ok,
      });
    } catch (err) {
      setMaintFeedback({
        text: err instanceof Error ? err.message : 'Gagal menjalankan pemeriksaan Redis.',
        isError: true,
      });
    } finally {
      setActiveAction(null);
    }
  };

  const handleSaveSettings = (e: React.FormEvent) => {
    e.preventDefault();

    const tracker = cloudTrackerUrl.trim();

    if (tracker && !/^https:\/\/\S+$/i.test(tracker)) {
      setFeedback({
        text: 'URL untuk Cloud Seat Tracker URL tidak valid. Wajib diawali protokol https://',
        isError: true,
      });
      return;
    }

    setConfiguredIndividuMaxDevices(maxIndividuSeats);
    saveCloudSeatTrackerUrl(tracker);

    setFeedback({
      text: `Pengaturan berhasil disimpan! Batas kursi individu: ${maxIndividuSeats} perangkat. Pengaturan Cloud Tracker siap digunakan.`,
      isError: false,
    });
    setTimeout(() => setFeedback(null), 5000);
  };

  const handleCopyScript = () => {
    navigator.clipboard.writeText(GOOGLE_APPS_SCRIPT_TEMPLATE);
    setCopiedScript(true);
    setTimeout(() => setCopiedScript(false), 2500);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Banner Notifikasi Feedback */}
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
            boxShadow: 'var(--shadow-sm)',
          }}
        >
          {feedback.isError ? (
            <AlertCircle size={18} style={{ flexShrink: 0 }} />
          ) : (
            <CheckCircle2 size={18} style={{ flexShrink: 0 }} />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      <form onSubmit={handleSaveSettings} style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
        {/* Card 1: Kanal Pembelian Lisensi Aktif */}
        <div
          style={{
            background: '#ffffff',
            borderRadius: 'var(--radius-lg)',
            border: '1px solid var(--border-subtle)',
            padding: '20px 24px',
            boxShadow: 'var(--shadow-sm)',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, borderBottom: '1px solid #f1f5f9', paddingBottom: 12 }}>
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: 'var(--radius-md)',
                background: '#ecfdf5',
                color: '#059669',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Mail size={20} />
            </div>
            <div>
              <h3 style={{ fontSize: 16, fontWeight: 800, color: 'var(--text-main)', margin: 0 }}>
                1. Kanal Pembelian Lisensi Aktif
              </h3>
              <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '2px 0 0 0' }}>
                Pembelian AsesMerdeka Personal (Rp149.000 / 12 bulan) dan AsesMerdeka Mitra (Rp999.000 / bayar sekali) dilayani melalui Lynk.id Otomatis &amp; Email Admin Resmi (bantuan@efnef.com).
              </p>
            </div>
          </div>

          <div
            style={{
              padding: '12px 14px',
              borderRadius: 'var(--radius-sm)',
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              fontSize: 12,
              color: 'var(--text-secondary)',
              lineHeight: 1.6,
            }}
          >
            Checkout otomatis berjalan melalui <strong>Lynk.id Otomatis</strong> dengan pengiriman kode lisensi ke email pembelian. Bantuan teknis, konfirmasi pesanan, dan layanan pelanggan dilayani melalui{' '}
            <strong>Email Admin Resmi (bantuan@efnef.com)</strong>, sedangkan penerbitan manual tetap dikelola terpusat melalui Portal Admin ini.
          </div>
        </div>

        {/* Card 2: Batas Kursi Perangkat Guru Mandiri */}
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, borderBottom: '1px solid #f1f5f9', paddingBottom: 12 }}>
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: 'var(--radius-md)',
                background: '#fef3c7',
                color: '#d97706',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Smartphone size={20} />
            </div>
            <div>
              <h3 style={{ fontSize: 16, fontWeight: 800, color: 'var(--text-main)', margin: 0 }}>
                2. Batas Kursi Perangkat (Device Seat Binding)
              </h3>
              <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '2px 0 0 0' }}>
                Tentukan jumlah perangkat yang diizinkan untuk lisensi personal (AsesMerdeka Biasa / Reseller).
              </p>
            </div>
          </div>

          <div style={{ maxWidth: 480 }}>
            <label className="form-label" htmlFor="max-seats-select" style={{ fontSize: 12.5 }}>
              Batas Default Perangkat Kode Personal
            </label>
            <select
              id="max-seats-select"
              className="form-select"
              value={maxIndividuSeats}
              onChange={(e) => setMaxIndividuSeats(Number(e.target.value))}
              style={{ fontWeight: 700 }}
            >
              <option value={1}>Ketat: Maksimal 1 Perangkat Saja (SOLO)</option>
              <option value={2}>Rekomendasi Standar: 2 Perangkat (1 Laptop + 1 HP Guru)</option>
              <option value={3}>Fleksibel: Maksimal 3 Perangkat</option>
            </select>
            <div
              style={{
                marginTop: 8,
                padding: '10px 14px',
                borderRadius: 'var(--radius-sm)',
                background: '#f8fafc',
                border: '1px solid #e2e8f0',
                fontSize: 11.5,
                color: 'var(--text-secondary)',
                lineHeight: 1.5,
              }}
            >
              💡 <strong>Kenapa 2 Perangkat?</strong> Sebagian besar guru menyusun perangkat ajar di laptop sekolah, lalu memantau presensi dan jurnal mengajar di kelas lewat HP pribadi. Batas 2 perangkat mencegah kode diperjualbelikan ulang ke pihak lain secara bebas.
            </div>
          </div>
        </div>

        {/* Card 3: Cloud Seat Tracker & Anti-Share Lintas Internet */}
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, borderBottom: '1px solid #f1f5f9', paddingBottom: 12 }}>
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: 'var(--radius-md)',
                background: '#f0fdfa',
                color: '#0d9488',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Cloud size={20} />
            </div>
            <div>
              <h3 style={{ fontSize: 16, fontWeight: 800, color: 'var(--text-main)', margin: 0 }}>
                3. Cloud Seat Tracker & Anti-Share Lintas Internet
              </h3>
              <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '2px 0 0 0' }}>
                Pelacakan kuota kursi perangkat online gratis berbasis Google Apps Script atau Redis Webhook.
              </p>
            </div>
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label" htmlFor="cloud-tracker-url" style={{ fontSize: 12.5 }}>
              <span>URL Cloud Seat Tracker Web App</span>
              {cloudTrackerUrl && <span style={{ color: '#059669', fontSize: 11 }}>● Aktif</span>}
            </label>
            <input
              id="cloud-tracker-url"
              type="url"
              className="form-input"
              placeholder="https://script.google.com/macros/s/AKfycbx.../exec"
              value={cloudTrackerUrl}
              onChange={(e) => setCloudTrackerUrl(e.target.value)}
              style={{ fontFamily: 'monospace', fontSize: 12.5 }}
            />
            <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: '4px 0 0 0' }}>
              Jika diisi, aplikasi akan mencatat setiap perangkat yang mengklaim kode lisensi ke Spreadsheet online secara real-time.
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={handleCopyScript}
              className="btn btn-outline btn-sm"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              {copiedScript ? <Check size={14} color="#059669" /> : <Copy size={14} />}
              <span>{copiedScript ? 'Script Tersalin ke Clipboard!' : 'Salin Script Google Sheet (Cloud Lock Gratis)'}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowScriptModal(!showScriptModal)}
              className="btn btn-outline btn-sm"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              <FileCode size={14} />
              <span>{showScriptModal ? 'Sembunyikan Panduan Script' : 'Lihat Panduan Pemasangan'}</span>
            </button>
          </div>

          {showScriptModal && (
            <div
              style={{
                background: '#f8fafc',
                border: '1px solid #cbd5e1',
                borderRadius: 'var(--radius-md)',
                padding: '14px 16px',
                fontSize: 12,
                color: 'var(--text-secondary)',
                lineHeight: 1.6,
              }}
            >
              <div style={{ fontWeight: 800, color: 'var(--text-main)', marginBottom: 6 }}>
                Cara Memasang Cloud Seat Tracker Gratis di Google Sheets:
              </div>
              <ol style={{ paddingLeft: 18, margin: 0 }}>
                <li>Buka Google Sheets baru di akun Google Anda.</li>
                <li>Buka menu <strong>Extensions (Ekstensi)</strong> → <strong>Apps Script</strong>.</li>
                <li>Hapus kode bawaan dan tempel kode script yang telah disalin dengan tombol di atas.</li>
                <li>Klik tombol <strong>Deploy</strong> → <strong>New deployment</strong>.</li>
                <li>Pilih jenis <strong>Web app</strong>, atur <em>Execute as: Me</em> dan <em>Who has access: Anyone</em>.</li>
                <li>Salin Web App URL yang dihasilkan dan tempelkan ke kolom input di atas.</li>
              </ol>
            </div>
          )}
        </div>

        {/* Action Save Button */}
        <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 8 }}>
          <button
            type="submit"
            className="btn btn-primary"
            style={{
              padding: '12px 24px',
              fontSize: 14,
              fontWeight: 800,
              boxShadow: 'var(--shadow-md)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <Save size={18} />
            <span>Simpan Seluruh Pengaturan Sistem</span>
          </button>
        </div>
      </form>

      {/* Card 4: Pemeliharaan & Skala Redis (Fase 5) — Mandiri di luar <form> */}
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
          overflowX: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            borderBottom: '1px solid #f1f5f9',
            paddingBottom: 12,
          }}
        >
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
              flexShrink: 0,
            }}
          >
            <Database size={20} />
          </div>
          <div style={{ minWidth: 0 }}>
            <h3 style={{ fontSize: 16, fontWeight: 800, color: 'var(--text-main)', margin: 0 }}>
              4. Pemeliharaan &amp; Skala Redis (Fase 5)
            </h3>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '2px 0 0 0' }}>
              Diagnostik pagination, migrasi non-destruktif Registry V1 → V2, analisis Backfill L1–L4 read-only, dan pemeriksaan jurnal cleanup.
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={activeAction !== null}
            onClick={() =>
              runMaintenanceAction('pagination', async (pin) => {
                const res = await fetchAdminLicensesPaginated(pin, { page: 1, pageSize: 5 });
                setPaginationResult(res);
                return res;
              })
            }
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            {activeAction === 'pagination' ? (
              <Loader2 size={14} className="spin" />
            ) : (
              <Layers size={14} />
            )}
            <span>Cek Pagination (5/hal)</span>
          </button>

          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={activeAction !== null}
            onClick={() =>
              runMaintenanceAction('migrate_dry_run', async (pin) => {
                const res = await migrateLicenseRegistryV2(pin, true);
                setMigrationResult(res);
                return res;
              })
            }
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            {activeAction === 'migrate_dry_run' ? (
              <Loader2 size={14} className="spin" />
            ) : (
              <RefreshCw size={14} />
            )}
            <span>Dry-Run Migrasi V1 → V2</span>
          </button>

          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={activeAction !== null}
            onClick={() => setConfirmMigrateOpen(true)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              borderColor: '#2563eb',
              color: '#1d4ed8',
            }}
          >
            {activeAction === 'migrate_apply' ? (
              <Loader2 size={14} className="spin" />
            ) : (
              <Database size={14} />
            )}
            <span>Terapkan Migrasi V1 → V2</span>
          </button>

          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={activeAction !== null}
            onClick={() =>
              runMaintenanceAction('backfill_diff', async (pin) => {
                const res = await runWorkspaceRetentionBackfillDiff(pin);
                setBackfillResult(res);
                return res;
              })
            }
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            {activeAction === 'backfill_diff' ? (
              <Loader2 size={14} className="spin" />
            ) : (
              <GitCompare size={14} />
            )}
            <span>Backfill Diff L1–L4 (Read-Only)</span>
          </button>

          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={activeAction !== null}
            onClick={() =>
              runMaintenanceAction('list_journals', async (pin) => {
                const res = await listCleanupJournals(pin);
                setJournalsResult(res);
                return res;
              })
            }
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            {activeAction === 'list_journals' ? (
              <Loader2 size={14} className="spin" />
            ) : (
              <ListChecks size={14} />
            )}
            <span>Cek Jurnal Cleanup</span>
          </button>

          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={activeAction !== null}
            onClick={() =>
              runMaintenanceAction('resume_cleanup', async (pin) => {
                const res = await resumeWorkspaceCleanupJournal(pin);
                setResumeResult(res);
                return res;
              })
            }
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            {activeAction === 'resume_cleanup' ? (
              <Loader2 size={14} className="spin" />
            ) : (
              <PlayCircle size={14} />
            )}
            <span>Cek Resume Cleanup</span>
          </button>
        </div>

        {/* Konfirmasi Inline Eksplisit Migrasi V1 -> V2 */}
        {confirmMigrateOpen && (
          <div
            role="alertdialog"
            aria-label="Konfirmasi Migrasi Registry V2"
            style={{
              padding: '14px 16px',
              borderRadius: 'var(--radius-md)',
              background: '#eff6ff',
              border: '1.5px solid #93c5fd',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              fontSize: 12.5,
              color: '#1e3a8a',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
              <ShieldAlert size={18} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>
                Migrasi ini bersifat <strong>non-destruktif &amp; idempoten</strong>: entri Legacy V1 disalin ke indeks
                HASH/ZSET/SET Registry V2 tanpa menimpa data V2 yang lebih baru dan <strong>tanpa menghapus key Legacy V1</strong>.
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={activeAction !== null}
                onClick={() => {
                  setConfirmMigrateOpen(false);
                  void runMaintenanceAction('migrate_apply', async (pin) => {
                    const res = await migrateLicenseRegistryV2(pin, false);
                    setMigrationResult(res);
                    return res;
                  });
                }}
              >
                Ya, Terapkan Migrasi V2
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                disabled={activeAction !== null}
                onClick={() => setConfirmMigrateOpen(false)}
              >
                Batal
              </button>
            </div>
          </div>
        )}

        {/* Status / Error Feedback Pemeliharaan */}
        {maintFeedback && (
          <div
            role="status"
            aria-live="polite"
            style={{
              padding: '10px 14px',
              borderRadius: 'var(--radius-sm)',
              background: maintFeedback.isError ? '#fef2f2' : '#f0fdf4',
              border: `1px solid ${maintFeedback.isError ? '#fca5a5' : '#86efac'}`,
              color: maintFeedback.isError ? '#b91c1c' : '#15803d',
              fontSize: 12.5,
              fontWeight: 700,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            {maintFeedback.isError ? (
              <AlertCircle size={16} style={{ flexShrink: 0 }} />
            ) : (
              <CheckCircle2 size={16} style={{ flexShrink: 0 }} />
            )}
            <span style={{ wordBreak: 'break-word' }}>{maintFeedback.text}</span>
          </div>
        )}

        {/* Ringkasan Pagination */}
        {paginationResult && paginationResult.ok && paginationResult.pagination && (
          <div
            style={{
              padding: '12px 14px',
              borderRadius: 'var(--radius-sm)',
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              fontSize: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ fontWeight: 800, color: 'var(--text-main)' }}>Hasil Cek Pagination (list_licenses)</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8 }}>
              <div>Halaman: <strong>{paginationResult.pagination.page}</strong></div>
              <div>Ukuran Halaman: <strong>{paginationResult.pagination.pageSize}</strong></div>
              <div>Total Lisensi: <strong>{paginationResult.pagination.totalCount}</strong></div>
              <div>Total Halaman: <strong>{paginationResult.pagination.totalPages}</strong></div>
              <div>hasMore: <strong>{String(paginationResult.pagination.hasMore)}</strong></div>
              <div>Item Dimuat: <strong>{paginationResult.licenses.length}</strong></div>
            </div>
          </div>
        )}

        {/* Ringkasan Migrasi V1 -> V2 */}
        {migrationResult && migrationResult.ok && (
          <div
            style={{
              padding: '12px 14px',
              borderRadius: 'var(--radius-sm)',
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              fontSize: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ fontWeight: 800, color: 'var(--text-main)' }}>
              Hasil Migrasi Registry V1 → V2 ({migrationResult.dryRun ? 'Dry-Run' : 'Apply'})
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8 }}>
              <div>dryRun: <strong>{String(migrationResult.dryRun)}</strong></div>
              <div>mutated: <strong>{String(migrationResult.mutated)}</strong></div>
              <div>legacyCount: <strong>{migrationResult.legacyCount ?? 0}</strong></div>
              <div>alreadyInV2Count: <strong>{migrationResult.alreadyInV2Count ?? 0}</strong></div>
              <div>toMigrateCount: <strong>{migrationResult.toMigrateCount ?? 0}</strong></div>
              <div>migratedCount: <strong>{migrationResult.migratedCount ?? 0}</strong></div>
              <div>skippedCorruptCount: <strong>{migrationResult.skippedCorruptCount ?? 0}</strong></div>
              <div>resellerIndexedCount: <strong>{migrationResult.resellerIndexedCount ?? 0}</strong></div>
            </div>
          </div>
        )}

        {/* Ringkasan Backfill Diff L1–L4 */}
        {backfillResult && backfillResult.ok && backfillResult.summary && (
          <div
            style={{
              padding: '12px 14px',
              borderRadius: 'var(--radius-sm)',
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              fontSize: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ fontWeight: 800, color: 'var(--text-main)' }}>
              Hasil Backfill Diff L1–L4 (readOnly: {String(backfillResult.readOnly)})
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8 }}>
              <div>totalScanned: <strong>{backfillResult.summary.totalScanned}</strong></div>
              <div>L1 (exempt): <strong>{backfillResult.summary.l1ExemptCount}</strong></div>
              <div>L2 (mappable): <strong>{backfillResult.summary.l2MappableCount}</strong></div>
              <div>L2 (review): <strong>{backfillResult.summary.l2ReviewCount}</strong></div>
              <div>L3 (school audit): <strong>{backfillResult.summary.l3SchoolAuditCount}</strong></div>
              <div>L4 (legacy PIN): <strong>{backfillResult.summary.l4LegacyPinCount}</strong></div>
              <div>L4 (orphan): <strong>{backfillResult.summary.l4UntrackedOrphanCount}</strong></div>
              <div>sharedExcluded: <strong>{backfillResult.summary.sharedCurriculumExcludedCount}</strong></div>
              <div>errorsCount: <strong>{backfillResult.errorsCount}</strong></div>
            </div>
          </div>
        )}

        {/* Ringkasan Jurnal Cleanup */}
        {journalsResult && journalsResult.ok && (
          <div
            style={{
              padding: '12px 14px',
              borderRadius: 'var(--radius-sm)',
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              fontSize: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ fontWeight: 800, color: 'var(--text-main)' }}>
              Jurnal Cleanup Aktif: <strong>{journalsResult.journals.length}</strong>{' '}
              {journalsResult.journals.length === 0 ? '(bersih)' : ''}
            </div>
            {journalsResult.journals.map((j, idx) => (
              <div
                key={`${j.runId || 'journal'}-${j.maskedCode}-${idx}`}
                style={{
                  fontFamily: 'monospace',
                  fontSize: 11.5,
                  color: 'var(--text-secondary)',
                  wordBreak: 'break-all',
                }}
              >
                runId={j.runId || '-'} | maskedCode={j.maskedCode} | state={j.state}
              </div>
            ))}
          </div>
        )}

        {/* Ringkasan Resume Cleanup */}
        {resumeResult && resumeResult.ok && (
          <div
            style={{
              padding: '12px 14px',
              borderRadius: 'var(--radius-sm)',
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              fontSize: 12,
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
              gap: 8,
            }}
          >
            <div style={{ gridColumn: '1 / -1', fontWeight: 800, color: 'var(--text-main)' }}>
              Status Resume Cleanup
            </div>
            <div>skipped: <strong>{String(Boolean(resumeResult.skipped))}</strong></div>
            <div>reason: <strong>{resumeResult.reason || '-'}</strong></div>
            <div>resumedCount: <strong>{resumeResult.resumedCount ?? 0}</strong></div>
          </div>
        )}
      </div>
    </div>
  );
};
