import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ClipboardCheck,
  FileCheck2,
  FilePlus2,
  FileSpreadsheet,
  Info,
  Layers,
  Lock,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Target,
  Users,
} from 'lucide-react';
import type { GradeAssessmentDefinition } from '../../types/gradeRecapLedger';
import {
  saveSchoolProfile,
  type SchoolProfile,
} from '../../utils/schoolProfileStorage';
import type { SidebarTabId } from '../layout/AppSidebar';
import {
  discoverAvailableAcademicContexts,
  formatWeightingModeLabel,
  loadRekapNilaiContextSnapshot,
  type RekapReadinessState,
} from '../../utils/gradeRecapService';
import {
  evaluateClassCompletenessAndReadiness,
  getClassContextStatusLabel,
} from '../../utils/gradeFinalizationService';
import { CLOUD_SYNC_STATUS_EVENT } from '../../utils/cloudSyncManager';
import { RekapSiswaTab } from './RekapSiswaTab';
import { RincianPenilaianTab } from './RincianPenilaianTab';
import { CapaianTPTab } from './CapaianTPTab';
import { KelengkapanTab } from './KelengkapanTab';
import { ManualAssessmentModal } from './ManualAssessmentModal';
import { ManualScoreEntryModal } from './ManualScoreEntryModal';
import { StudentCalculationBreakdownModal } from './StudentCalculationBreakdownModal';
import { ExcelImportModal } from './ExcelImportModal';
import {
  StudentFinalizationModal,
  type StudentFinalizationModalMode,
} from './StudentFinalizationModal';
import { RekapExportMenu } from './RekapExportMenu';

export type RekapSubTabId = 'rekap_siswa' | 'rincian' | 'capaian_tp' | 'kelengkapan';

interface RekapNilaiPageProps {
  schoolProfile: SchoolProfile;
  onUpdateProfile: (next: SchoolProfile) => void;
  onOpenClassModal: () => void;
  onNavigateTab: (tab: SidebarTabId) => void;
  onToast: (msg: string) => void;
  initialSubTab?: RekapSubTabId;
}

function getReadinessBadgeMeta(
  state: RekapReadinessState,
  studentsWithFinalGradeCount: number
): { label: string; bg: string; fg: string; border: string } {
  switch (state) {
    case 'complete':
      return {
        label: 'Data Lengkap',
        bg: '#ecfdf5',
        fg: '#047857',
        border: '#a7f3d0',
      };
    case 'simulated':
      return {
        label: 'Data Simulasi Contoh',
        bg: '#fffbeb',
        fg: '#b45309',
        border: '#fde68a',
      };
    case 'needs_attention':
      return {
        label:
          studentsWithFinalGradeCount === 0
            ? 'Data Belum Mencukupi'
            : 'Perlu Perhatian',
        bg: '#fff7ed',
        fg: '#c2410c',
        border: '#fed7aa',
      };
    case 'incomplete':
      return {
        label: 'Data Belum Lengkap',
        bg: '#eff6ff',
        fg: '#1d4ed8',
        border: '#bfdbfe',
      };
    case 'no_data':
    default:
      return {
        label: 'Belum Ada Data',
        bg: '#f8fafc',
        fg: '#475569',
        border: '#cbd5e1',
      };
  }
}

export const RekapNilaiPage: React.FC<RekapNilaiPageProps> = ({
  schoolProfile,
  onUpdateProfile,
  onOpenClassModal,
  onNavigateTab,
  onToast,
  initialSubTab = 'rekap_siswa',
}) => {
  const [activeSubTab, setActiveSubTab] = useState<RekapSubTabId>(initialSubTab);
  const [ledgerRevision, setLedgerRevision] = useState<number>(0);

  const [isAssessmentModalOpen, setIsAssessmentModalOpen] = useState<boolean>(false);
  const [editingAssessment, setEditingAssessment] = useState<GradeAssessmentDefinition | null>(
    null
  );
  const [scoreEntryAssessmentId, setScoreEntryAssessmentId] = useState<string | null>(null);
  const [inspectingStudentId, setInspectingStudentId] = useState<string | null>(null);
  const [tpInspectStudentId, setTpInspectStudentId] = useState<string | null>(null);
  const [highlightedAssessmentId, setHighlightedAssessmentId] = useState<string | null>(null);
  const [isExcelImportOpen, setIsExcelImportOpen] = useState<boolean>(false);
  const [excelImportAssessmentId, setExcelImportAssessmentId] = useState<string | null>(null);
  const [finalizationModalState, setFinalizationModalState] = useState<{
    mode: StudentFinalizationModalMode;
    siswaId: string;
  } | null>(null);
  const [cloudSyncStatus, setCloudSyncStatus] = useState<'idle' | 'syncing' | 'error' | null>(null);
  const [cloudSyncErrorMsg, setCloudSyncErrorMsg] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);

  useEffect(() => {
    const bump = () => setLedgerRevision((n) => n + 1);
    const onCloudStatus = (evt: Event) => {
      const detail = (evt as CustomEvent<{ status?: string; message?: string }>)?.detail;
      if (!detail?.status) return;
      if (detail.status === 'syncing' || detail.status === 'pushing' || detail.status === 'pulling') {
        setCloudSyncStatus('syncing');
        setCloudSyncErrorMsg(null);
      } else if (detail.status === 'error' || detail.status === 'failed') {
        setCloudSyncStatus('error');
        setCloudSyncErrorMsg(
          detail.message || 'Sinkronisasi Cloud tertunda atau gagal; data final tetap tersimpan aman di perangkat ini.'
        );
      } else {
        setCloudSyncStatus('idle');
        setCloudSyncErrorMsg(null);
      }
    };
    window.addEventListener('asesmerdeka:kelas-harian-updated', bump);
    window.addEventListener('asesmerdeka:workspace-draft-saved', bump);
    window.addEventListener('storage', bump);
    window.addEventListener(CLOUD_SYNC_STATUS_EVENT, onCloudStatus);
    return () => {
      window.removeEventListener('asesmerdeka:kelas-harian-updated', bump);
      window.removeEventListener('asesmerdeka:workspace-draft-saved', bump);
      window.removeEventListener('storage', bump);
      window.removeEventListener(CLOUD_SYNC_STATUS_EVENT, onCloudStatus);
    };
  }, []);

  const availableContexts = useMemo(
    () => discoverAvailableAcademicContexts(schoolProfile),
    [schoolProfile, ledgerRevision]
  );

  const snapshot = useMemo(
    () => loadRekapNilaiContextSnapshot(schoolProfile),
    [schoolProfile, ledgerRevision]
  );

  const finalizationReport = useMemo(
    () => evaluateClassCompletenessAndReadiness(snapshot),
    [snapshot]
  );

  const handleContextPatch = (patch: Partial<SchoolProfile>) => {
    const nextRombel = patch.rombelAktif;
    const nextDaftarRombel =
      nextRombel && !schoolProfile.daftarRombel.includes(nextRombel)
        ? [...schoolProfile.daftarRombel, nextRombel]
        : schoolProfile.daftarRombel;

    const updated = saveSchoolProfile({
      ...schoolProfile,
      ...patch,
      daftarRombel: nextDaftarRombel,
    });
    setPageError(null);
    setScoreEntryAssessmentId(null);
    setInspectingStudentId(null);
    setHighlightedAssessmentId(null);
    setIsExcelImportOpen(false);
    setExcelImportAssessmentId(null);
    setFinalizationModalState(null);
    onUpdateProfile(updated);
    onToast(
      `Menampilkan Rekap Nilai: ${updated.mataPelajaranUtama} · Kelas ${updated.rombelAktif} · ${updated.semester} (${updated.tahunAjaran})`
    );
  };

  const scoreEntryAssessment = useMemo(() => {
    if (!scoreEntryAssessmentId) return null;
    return (
      snapshot.ledger.assessments.find((a) => a.id === scoreEntryAssessmentId) || null
    );
  }, [snapshot.ledger.assessments, scoreEntryAssessmentId]);

  const inspectingStudent = useMemo(() => {
    if (!inspectingStudentId) return null;
    return snapshot.activeStudents.find((s) => s.id === inspectingStudentId) || null;
  }, [snapshot.activeStudents, inspectingStudentId]);

  const readinessBadge = getReadinessBadgeMeta(
    snapshot.summary.readinessState,
    snapshot.summary.studentsWithFinalGradeCount
  );

  const isInspectingFinalized = inspectingStudentId
    ? snapshot.nilaiByStudentId[inspectingStudentId]?.statusRapor === 'final'
    : false;

  const hasEmptyRealData =
    !snapshot.isSimulatedData &&
    (snapshot.activeStudents.length === 0 ||
      (snapshot.summary.availableAssessmentsCount === 0 &&
        snapshot.ledger.records.length === 0));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Context Filter & Primary Actions Card */}
      <section
        aria-label="Filter konteks akademik Rekap Nilai"
        className="v21-bento-card"
        style={{ padding: '16px 18px', background: '#ffffff' }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
            marginBottom: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' }}>
            <ClipboardCheck size={18} color="#2563eb" aria-hidden="true" />
            <h2 style={{ fontSize: 16, fontWeight: 700, color: '#172033', margin: 0 }}>
              Konsolidasi Rekap Nilai
            </h2>
            <span
              style={{
                fontSize: 11.5,
                fontWeight: 600,
                padding: '2px 8px',
                borderRadius: 6,
                background: readinessBadge.bg,
                color: readinessBadge.fg,
                border: `1px solid ${readinessBadge.border}`,
              }}
            >
              {readinessBadge.label}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={onOpenClassModal}
              className="btn btn-sm btn-outline"
            >
              <SlidersHorizontal size={13} aria-hidden="true" />
              <span>Atur Jenjang / Kelas</span>
            </button>
            <button
              type="button"
              disabled={snapshot.isSimulatedData}
              onClick={() => {
                setExcelImportAssessmentId(null);
                setIsExcelImportOpen(true);
              }}
              className="btn btn-sm btn-outline"
            >
              <FileSpreadsheet size={14} aria-hidden="true" />
              <span>Impor dari Excel</span>
            </button>
            <RekapExportMenu
              profile={snapshot.profile}
              snapshot={snapshot}
              finalizationReport={finalizationReport}
              onToast={onToast}
              filterResetKey={snapshot.academicContext.scopeKey}
            />
            <button
              type="button"
              disabled={snapshot.isSimulatedData}
              onClick={() => {
                setEditingAssessment(null);
                setIsAssessmentModalOpen(true);
              }}
              className="btn btn-sm btn-primary"
            >
              <Plus size={14} aria-hidden="true" />
              <span>Tambah Penilaian</span>
            </button>
          </div>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
            gap: 10,
          }}
        >
          <div>
            <label
              htmlFor="rekap-filter-ta"
              style={{ display: 'block', fontSize: 11.5, fontWeight: 600, color: '#475569', marginBottom: 4 }}
            >
              Tahun Ajaran
            </label>
            <select
              id="rekap-filter-ta"
              className="form-select"
              value={schoolProfile.tahunAjaran}
              onChange={(e) => handleContextPatch({ tahunAjaran: e.target.value })}
              style={{ padding: '7px 10px', fontSize: 13 }}
            >
              {availableContexts.tahunAjaranOptions.map((ta) => (
                <option key={ta} value={ta}>
                  {ta}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="rekap-filter-sem"
              style={{ display: 'block', fontSize: 11.5, fontWeight: 600, color: '#475569', marginBottom: 4 }}
            >
              Semester
            </label>
            <select
              id="rekap-filter-sem"
              className="form-select"
              value={schoolProfile.semester}
              onChange={(e) =>
                handleContextPatch({
                  semester: e.target.value as '1 (Ganjil)' | '2 (Genap)',
                })
              }
              style={{ padding: '7px 10px', fontSize: 13 }}
            >
              {availableContexts.semesterOptions.map((sem) => (
                <option key={sem} value={sem}>
                  {sem}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="rekap-filter-mapel"
              style={{ display: 'block', fontSize: 11.5, fontWeight: 600, color: '#475569', marginBottom: 4 }}
            >
              Mata Pelajaran
            </label>
            <select
              id="rekap-filter-mapel"
              className="form-select"
              value={schoolProfile.mataPelajaranUtama}
              onChange={(e) => handleContextPatch({ mataPelajaranUtama: e.target.value })}
              style={{ padding: '7px 10px', fontSize: 13 }}
            >
              {availableContexts.mataPelajaranOptions.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="rekap-filter-rombel"
              style={{ display: 'block', fontSize: 11.5, fontWeight: 600, color: '#475569', marginBottom: 4 }}
            >
              Kelas / Rombel ({schoolProfile.jenjang})
            </label>
            <select
              id="rekap-filter-rombel"
              className="form-select"
              value={schoolProfile.rombelAktif}
              onChange={(e) => handleContextPatch({ rombelAktif: e.target.value })}
              style={{ padding: '7px 10px', fontSize: 13 }}
            >
              {availableContexts.rombelOptions.map((rmb) => (
                <option key={rmb} value={rmb}>
                  {rmb}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {pageError && (
        <div
          role="alert"
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            border: '1px solid #fecaca',
            background: '#fef2f2',
            color: '#b91c1c',
            fontSize: 13,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <span>{pageError}</span>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => setPageError(null)}
            style={{ color: '#b91c1c', fontSize: 12 }}
          >
            Tutup
          </button>
        </div>
      )}

      {/* Simulation Notice Guard */}
      {snapshot.isSimulatedData ? (
        <section
          role="status"
          className="v21-bento-card"
          style={{
            padding: '18px 20px',
            background: '#fffbeb',
            borderColor: '#fcd34d',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
            <AlertTriangle
              size={20}
              color="#b45309"
              style={{ flexShrink: 0, marginTop: 2 }}
              aria-hidden="true"
            />
            <div style={{ flex: 1 }}>
              <h3 style={{ fontSize: 14.5, fontWeight: 700, color: '#92400e', margin: '0 0 4px' }}>
                Data Simulasi Contoh Tidak Dihitung di Rekap Nilai Resmi
              </h3>
              <p style={{ fontSize: 13, color: '#78350f', margin: '0 0 12px', lineHeight: 1.55 }}>
                Kelas <strong>{schoolProfile.rombelAktif}</strong> pada{' '}
                <strong>{schoolProfile.mataPelajaranUtama}</strong> saat ini masih memakai daftar
                siswa dan nilai contoh (<code>simulation_demo</code>). Untuk menjaga keaslian nilai,
                daftar siswa contoh tidak ditampilkan sebagai hasil Rekap Nilai. Silakan mulai kelas
                kosong atau impor daftar siswa nyata terlebih dahulu.
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => onNavigateTab('presensi')}
                  className="btn btn-sm btn-primary"
                >
                  <Users size={13} aria-hidden="true" />
                  <span>Kelola Roster di Presensi Siswa</span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigateTab('nilai')}
                  className="btn btn-sm btn-outline"
                  style={{ background: '#ffffff' }}
                >
                  <span>Buka Buku Nilai Asesmen</span>
                </button>
              </div>
            </div>
          </div>
        </section>
      ) : (
        <>
          {/* Compact Summary Strip (Feature B) */}
          <section
            aria-label="Ringkasan Rekap Nilai kelas aktif"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(155px, 1fr))',
              gap: 10,
            }}
          >
            <div className="v21-bento-card" style={{ padding: '12px 14px', background: '#ffffff' }}>
              <div style={{ fontSize: 11.5, color: '#64748b', fontWeight: 600 }}>Siswa Aktif</div>
              <div
                className="tabular-nums"
                style={{ fontSize: 20, fontWeight: 800, color: '#172033', marginTop: 2 }}
              >
                {snapshot.summary.totalActiveStudents}
              </div>
            </div>

            <div className="v21-bento-card" style={{ padding: '12px 14px', background: '#ffffff' }}>
              <div style={{ fontSize: 11.5, color: '#64748b', fontWeight: 600 }}>
                Penilaian Tersedia
              </div>
              <div
                className="tabular-nums"
                style={{ fontSize: 20, fontWeight: 800, color: '#172033', marginTop: 2 }}
              >
                {snapshot.summary.availableAssessmentsCount}
              </div>
            </div>

            <div className="v21-bento-card" style={{ padding: '12px 14px', background: '#ffffff' }}>
              <div style={{ fontSize: 11.5, color: '#64748b', fontWeight: 600 }}>
                Siswa Bernilai Akhir
              </div>
              <div
                className="tabular-nums"
                style={{ fontSize: 20, fontWeight: 800, color: '#2563eb', marginTop: 2 }}
              >
                {snapshot.summary.studentsWithFinalGradeCount}
              </div>
            </div>

            <div className="v21-bento-card" style={{ padding: '12px 14px', background: '#ffffff' }}>
              <div style={{ fontSize: 11.5, color: '#64748b', fontWeight: 600 }}>
                Perlu Perhatian
              </div>
              <div
                className="tabular-nums"
                style={{
                  fontSize: 20,
                  fontWeight: 800,
                  color:
                    snapshot.summary.studentsNeedingAttentionCount > 0 ? '#c2410c' : '#047857',
                  marginTop: 2,
                }}
              >
                {snapshot.summary.studentsNeedingAttentionCount}
              </div>
            </div>

            <div className="v21-bento-card" style={{ padding: '12px 14px', background: '#ffffff' }}>
              <div style={{ fontSize: 11.5, color: '#64748b', fontWeight: 600 }}>
                TP Punya Bukti
              </div>
              <div
                className="tabular-nums"
                style={{ fontSize: 20, fontWeight: 800, color: '#172033', marginTop: 2 }}
              >
                {snapshot.summary.tpsWithEvidenceCount} / {snapshot.summary.totalTpCount}
              </div>
            </div>
          </section>

          {/* Derived Class-Context Finalization & Readiness Summary (RN-05 Feature J) */}
          <section
            aria-label="Ringkasan status finalisasi konteks kelas"
            className="v21-bento-card"
            style={{
              padding: '12px 14px',
              background: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  fontSize: 12,
                  fontWeight: 700,
                  padding: '3px 9px',
                  borderRadius: 6,
                  background:
                    finalizationReport.contextStatus === 'semua_final'
                      ? '#ecfdf5'
                      : finalizationReport.contextStatus === 'sebagian_final'
                      ? '#eff6ff'
                      : '#f8fafc',
                  color:
                    finalizationReport.contextStatus === 'semua_final'
                      ? '#047857'
                      : finalizationReport.contextStatus === 'sebagian_final'
                      ? '#1d4ed8'
                      : '#334155',
                  border: '1px solid #cbd5e1',
                }}
              >
                <Lock size={12} aria-hidden="true" />
                <span>{getClassContextStatusLabel(finalizationReport.contextStatus)}</span>
              </span>

              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 12, color: '#475569' }}>
                <span>
                  Total Siswa: <strong className="tabular-nums">{finalizationReport.totalStudents}</strong>
                </span>
                <span>
                  Belum Lengkap:{' '}
                  <strong className="tabular-nums">
                    {finalizationReport.incompleteCount + finalizationReport.noDataCount}
                  </strong>
                </span>
                <span>
                  Siap Diperiksa:{' '}
                  <strong className="tabular-nums" style={{ color: '#1d4ed8' }}>
                    {finalizationReport.readyForReviewCount}
                  </strong>
                </span>
                <span>
                  Final:{' '}
                  <strong className="tabular-nums" style={{ color: '#047857' }}>
                    {finalizationReport.finalizedCount}
                  </strong>
                </span>
                <span>
                  Masalah Pemblokir:{' '}
                  <strong
                    className="tabular-nums"
                    style={{
                      color: finalizationReport.totalBlockerCount > 0 ? '#b91c1c' : '#475569',
                    }}
                  >
                    {finalizationReport.totalBlockerCount}
                  </strong>
                </span>
                <span>
                  Peringatan Tinjauan:{' '}
                  <strong
                    className="tabular-nums"
                    style={{
                      color: finalizationReport.totalWarningCount > 0 ? '#b45309' : '#475569',
                    }}
                  >
                    {finalizationReport.totalWarningCount}
                  </strong>
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setActiveSubTab('kelengkapan')}
              className="btn btn-sm btn-outline"
            >
              <FileCheck2 size={13} aria-hidden="true" />
              <span>Tinjau Kelengkapan &amp; Finalisasi</span>
            </button>
          </section>

          {cloudSyncStatus === 'syncing' && (
            <div
              role="status"
              style={{
                padding: '8px 12px',
                borderRadius: 8,
                border: '1px solid #bfdbfe',
                background: '#eff6ff',
                color: '#1e40af',
                fontSize: 12,
              }}
            >
              Menyinkronkan perubahan finalisasi ke Cloud...
            </div>
          )}

          {cloudSyncStatus === 'error' && cloudSyncErrorMsg && (
            <div
              role="status"
              style={{
                padding: '8px 12px',
                borderRadius: 8,
                border: '1px solid #fde68a',
                background: '#fffbeb',
                color: '#92400e',
                fontSize: 12,
              }}
            >
              {cloudSyncErrorMsg}
            </div>
          )}

          {/* Weighting Policy Info Bar */}
          {snapshot.summary.availableAssessmentsCount > 0 && (
            <div
              style={{
                padding: '9px 12px',
                borderRadius: 9,
                border: `1px solid ${
                  snapshot.summary.hasMixedWeightWarning ? '#fde68a' : '#e2e8f0'
                }`,
                background: snapshot.summary.hasMixedWeightWarning ? '#fffbeb' : '#ffffff',
                fontSize: 12,
                color: snapshot.summary.hasMixedWeightWarning ? '#92400e' : '#475569',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Info size={14} aria-hidden="true" />
                <span>
                  Pembobotan aktif:{' '}
                  <strong>{formatWeightingModeLabel(snapshot.summary.activeWeightingMode)}</strong>
                  {snapshot.summary.hasMixedWeightWarning
                    ? ' — sebagian penilaian menggunakan bobot default 1.'
                    : '.'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setLedgerRevision((n) => n + 1)}
                className="btn btn-sm btn-ghost"
                style={{ fontSize: 11.5, padding: '3px 8px' }}
              >
                <RefreshCw size={12} aria-hidden="true" />
                <span>Muat Ulang Data</span>
              </button>
            </div>
          )}

          {/* Empty State OR 4 Primary Tabs */}
          {hasEmptyRealData &&
          snapshot.summary.availableAssessmentsCount === 0 &&
          snapshot.activeStudents.length === 0 ? (
            <section
              className="v21-bento-card"
              style={{ padding: '28px 20px', textAlign: 'center', background: '#ffffff' }}
            >
              <div style={{ maxWidth: 520, margin: '0 auto' }}>
                <div
                  style={{
                    width: 44,
                    height: 44,
                    borderRadius: 12,
                    background: '#eff6ff',
                    border: '1px solid #bfdbfe',
                    color: '#2563eb',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    marginBottom: 10,
                  }}
                >
                  <FilePlus2 size={20} aria-hidden="true" />
                </div>
                <h3 style={{ fontSize: 15.5, fontWeight: 700, color: '#172033', margin: '0 0 6px' }}>
                  Belum Ada Data Siswa &amp; Nilai pada Konteks Ini
                </h3>
                <p style={{ fontSize: 13, color: '#64748b', lineHeight: 1.55, margin: '0 0 16px' }}>
                  Pilih Tahun Ajaran, Semester, Mata Pelajaran, atau Rombel di atas yang sudah
                  memiliki kelas, atau siapkan daftar siswa nyata di <strong>Presensi Siswa</strong>{' '}
                  terlebih dahulu sebelum menambah penilaian manual.
                </p>
                <div style={{ display: 'flex', justifyContent: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => onNavigateTab('presensi')}
                    className="btn btn-sm btn-primary"
                  >
                    <Users size={13} aria-hidden="true" />
                    <span>Siapkan Daftar Siswa</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingAssessment(null);
                      setIsAssessmentModalOpen(true);
                    }}
                    className="btn btn-sm btn-outline"
                  >
                    <Plus size={13} aria-hidden="true" />
                    <span>Tambah Penilaian</span>
                  </button>
                </div>
              </div>
            </section>
          ) : (
            <section className="v21-bento-card" style={{ padding: '16px 18px', background: '#ffffff' }}>
              {/* Empty assessment helper banner when roster exists but assessments are empty */}
              {snapshot.activeStudents.length > 0 &&
                snapshot.summary.availableAssessmentsCount === 0 && (
                  <div
                    style={{
                      marginBottom: 14,
                      padding: '10px 12px',
                      borderRadius: 9,
                      border: '1px dashed #93c5fd',
                      background: '#eff6ff',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      flexWrap: 'wrap',
                      fontSize: 12.5,
                      color: '#1e3a8a',
                    }}
                  >
                    <span>
                      Daftar siswa aktif sudah tersedia ({snapshot.activeStudents.length} siswa),
                      tetapi belum ada penilaian maupun nilai Buku Nilai yang tercatat. Nilai kosong
                      tidak ditampilkan sebagai 0.
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingAssessment(null);
                        setIsAssessmentModalOpen(true);
                      }}
                      className="btn btn-sm btn-primary"
                    >
                      <Plus size={13} aria-hidden="true" />
                      <span>Tambah Penilaian Pertama</span>
                    </button>
                  </div>
                )}

              {/* 4-Tab Bar */}
              <div
                role="tablist"
                aria-label="Sub-menu Rekap Nilai"
                style={{
                  display: 'flex',
                  gap: 6,
                  flexWrap: 'wrap',
                  paddingBottom: 12,
                  marginBottom: 14,
                  borderBottom: '1px solid #e2e8f0',
                }}
              >
                {[
                  {
                    id: 'rekap_siswa' as const,
                    label: 'Rekap Siswa',
                    icon: <Award size={14} aria-hidden="true" />,
                  },
                  {
                    id: 'rincian' as const,
                    label: 'Rincian Penilaian',
                    icon: <Layers size={14} aria-hidden="true" />,
                    count: snapshot.summary.availableAssessmentsCount,
                  },
                  {
                    id: 'capaian_tp' as const,
                    label: 'Capaian TP',
                    icon: <Target size={14} aria-hidden="true" />,
                    count: snapshot.tpList.length,
                  },
                  {
                    id: 'kelengkapan' as const,
                    label: 'Kelengkapan',
                    icon: <CheckCircle2 size={14} aria-hidden="true" />,
                    count: snapshot.completeness.counts.totalIssueItems,
                    warn: snapshot.completeness.counts.totalIssueItems > 0,
                  },
                ].map((tab) => {
                  const selected = activeSubTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => setActiveSubTab(tab.id)}
                      className={`btn btn-sm ${selected ? 'btn-primary' : 'btn-outline'}`}
                    >
                      {tab.icon}
                      <span>{tab.label}</span>
                      {typeof tab.count === 'number' && (
                        <span
                          className="tabular-nums"
                          style={{
                            fontSize: 11,
                            padding: '0 5px',
                            borderRadius: 999,
                            background: selected
                              ? 'rgba(255,255,255,0.2)'
                              : tab.warn
                              ? '#fffbeb'
                              : '#f1f5f9',
                            color: selected
                              ? '#ffffff'
                              : tab.warn
                              ? '#b45309'
                              : '#475569',
                          }}
                        >
                          {tab.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {activeSubTab === 'rekap_siswa' && (
                <RekapSiswaTab
                  snapshot={snapshot}
                  onInspectStudent={(sid) => setInspectingStudentId(sid)}
                  onOpenScoreEntryForAssessment={(assessId) => {
                    setActiveSubTab('rincian');
                    setScoreEntryAssessmentId(assessId);
                  }}
                />
              )}

              {activeSubTab === 'rincian' && (
                <RincianPenilaianTab
                  snapshot={snapshot}
                  highlightedAssessmentId={highlightedAssessmentId}
                  onAddManualAssessment={() => {
                    setEditingAssessment(null);
                    setIsAssessmentModalOpen(true);
                  }}
                  onEditManualAssessment={(assess) => {
                    setEditingAssessment(assess);
                    setIsAssessmentModalOpen(true);
                  }}
                  onOpenScoreEntry={(assess) => setScoreEntryAssessmentId(assess.id)}
                  onOpenExcelImport={(assessId) => {
                    setExcelImportAssessmentId(assessId || null);
                    setIsExcelImportOpen(true);
                  }}
                  onDeleted={(msg) => {
                    setLedgerRevision((n) => n + 1);
                    onToast(msg);
                  }}
                  onError={(err) => setPageError(err)}
                />
              )}

              {activeSubTab === 'capaian_tp' && (
                <CapaianTPTab
                  snapshot={snapshot}
                  initialSiswaId={tpInspectStudentId}
                />
              )}

              {activeSubTab === 'kelengkapan' && (
                <KelengkapanTab
                  snapshot={snapshot}
                  finalizationReport={finalizationReport}
                  onInspectStudent={(sid) => setInspectingStudentId(sid)}
                  onOpenStudentTpInspection={(sid) => {
                    setTpInspectStudentId(sid);
                    setActiveSubTab('capaian_tp');
                  }}
                  onFocusAssessment={(assessId) => {
                    setHighlightedAssessmentId(assessId);
                    setActiveSubTab('rincian');
                  }}
                  onOpenFinalizationPreview={(sid) =>
                    setFinalizationModalState({ mode: 'preview', siswaId: sid })
                  }
                  onOpenReopenFinalization={(sid) =>
                    setFinalizationModalState({ mode: 'reopen', siswaId: sid })
                  }
                  onOpenFinalizationHistory={(sid) =>
                    setFinalizationModalState({ mode: 'history', siswaId: sid })
                  }
                />
              )}
            </section>
          )}
        </>
      )}

      {/* Modals */}
      <ManualAssessmentModal
        isOpen={isAssessmentModalOpen}
        schoolProfile={schoolProfile}
        kelasHarian={snapshot.kelasHarian}
        tpList={snapshot.tpList}
        existingAssessments={snapshot.ledger.assessments}
        editingAssessment={editingAssessment}
        onSaved={(savedAssess, opts) => {
          setIsAssessmentModalOpen(false);
          setEditingAssessment(null);
          setHighlightedAssessmentId(savedAssess.id);
          setLedgerRevision((n) => n + 1);
          onToast(`Penilaian "${savedAssess.title}" tersimpan.`);
          if (opts.openScoreEntryAfterSave) {
            setActiveSubTab('rincian');
            setScoreEntryAssessmentId(savedAssess.id);
          }
        }}
        onClose={() => {
          setIsAssessmentModalOpen(false);
          setEditingAssessment(null);
        }}
      />

      <ManualScoreEntryModal
        isOpen={Boolean(scoreEntryAssessment)}
        schoolProfile={schoolProfile}
        kelasHarian={snapshot.kelasHarian}
        tpList={snapshot.tpList}
        ledger={snapshot.ledger}
        assessment={scoreEntryAssessment}
        students={snapshot.activeStudents}
        nilaiByStudentId={snapshot.nilaiByStudentId}
        onSaved={(msg) => {
          setScoreEntryAssessmentId(null);
          setLedgerRevision((n) => n + 1);
          onToast(msg);
        }}
        onClose={() => setScoreEntryAssessmentId(null)}
      />

      <StudentCalculationBreakdownModal
        isOpen={Boolean(inspectingStudent)}
        student={inspectingStudent}
        isFinalized={isInspectingFinalized}
        subjectResult={
          inspectingStudent
            ? snapshot.subjectGrades.resultsByStudentId[inspectingStudent.id] || null
            : null
        }
        tpAchievementsResult={
          inspectingStudent
            ? snapshot.tpAchievements.studentResultsByStudentId[inspectingStudent.id] || null
            : null
        }
        tpList={snapshot.tpList}
        onClose={() => setInspectingStudentId(null)}
      />

      <ExcelImportModal
        isOpen={isExcelImportOpen}
        snapshot={snapshot}
        initialAssessmentId={excelImportAssessmentId}
        onOpenCreateAssessment={() => {
          setIsExcelImportOpen(false);
          setEditingAssessment(null);
          setIsAssessmentModalOpen(true);
        }}
        onImported={(res) => {
          if (res.batch?.assessmentId) {
            setHighlightedAssessmentId(res.batch.assessmentId);
          }
          setLedgerRevision((n) => n + 1);
          onToast(res.message);
        }}
        onClose={() => {
          setIsExcelImportOpen(false);
          setExcelImportAssessmentId(null);
        }}
      />

      <StudentFinalizationModal
        isOpen={Boolean(finalizationModalState)}
        mode={finalizationModalState?.mode || 'preview'}
        siswaId={finalizationModalState?.siswaId || null}
        snapshot={snapshot}
        onCompleted={(msg) => {
          setFinalizationModalState(null);
          setLedgerRevision((n) => n + 1);
          onToast(msg);
        }}
        onNavigateToAssessment={(assessId) => {
          setFinalizationModalState(null);
          setHighlightedAssessmentId(assessId);
          setActiveSubTab('rincian');
        }}
        onOpenCalculationBreakdown={(sid) => {
          setFinalizationModalState(null);
          setInspectingStudentId(sid);
        }}
        onSwitchMode={(nextMode) =>
          setFinalizationModalState((prev) =>
            prev ? { ...prev, mode: nextMode } : null
          )
        }
        onClose={() => setFinalizationModalState(null)}
      />
    </div>
  );
};
