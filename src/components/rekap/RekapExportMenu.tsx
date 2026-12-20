import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  Download,
  FileSpreadsheet,
  FileText,
  Lock,
  ShieldAlert,
} from 'lucide-react';
import type { ClassCompletenessAndReadinessReport } from '../../utils/gradeFinalizationService';
import { downloadRekapNilaiExcel } from '../../utils/gradeRecapExcelExport';
import type { GradeRecapExportFilterMode } from '../../utils/gradeRecapExportSnapshot';
import {
  downloadRekapNilaiClassPdf,
  downloadRekapNilaiDetailedPdf,
} from '../../utils/gradeRecapPdfExport';
import type { RekapNilaiContextSnapshot } from '../../utils/gradeRecapService';
import type { SchoolProfile } from '../../utils/schoolProfileStorage';

interface RekapExportMenuProps {
  readonly profile: SchoolProfile;
  readonly snapshot: RekapNilaiContextSnapshot;
  readonly finalizationReport: ClassCompletenessAndReadinessReport;
  readonly onToast: (message: string) => void;
  readonly defaultOpen?: boolean;
  readonly filterResetKey?: string;
}

export const RekapExportMenu: React.FC<RekapExportMenuProps> = ({
  profile,
  snapshot,
  finalizationReport,
  onToast,
  defaultOpen = false,
  filterResetKey,
}) => {
  const [isOpen, setIsOpen] = useState<boolean>(defaultOpen);
  const [filterMode, setFilterMode] =
    useState<GradeRecapExportFilterMode>('all_students');
  const [isExportingFormat, setIsExportingFormat] = useState<
    'excel' | 'pdf_class' | 'pdf_detailed' | null
  >(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const triggerContainerRef = useRef<HTMLDivElement | null>(null);
  const [panelCoords, setPanelCoords] = useState<{
    top: number;
    left: number;
    width: number;
  } | null>(null);

  useEffect(() => {
    setErrorMessage(null);
    setIsExportingFormat(null);
    setFilterMode('all_students');
    if (!defaultOpen) {
      setIsOpen(false);
    }
  }, [filterResetKey, defaultOpen]);

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') {
      setPanelCoords(null);
      return;
    }

    const updatePanelPosition = () => {
      const container = triggerContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(340, Math.max(240, vw - 24));
      const left = Math.max(12, Math.min(rect.right - width, vw - width - 12));
      const top = Math.max(12, Math.min(rect.bottom + 6, Math.max(12, vh - 330)));
      setPanelCoords({ top, left, width });
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };

    const handlePointerDown = (e: MouseEvent) => {
      const container = triggerContainerRef.current;
      if (container && !container.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };

    updatePanelPosition();
    window.addEventListener('resize', updatePanelPosition);
    window.addEventListener('scroll', updatePanelPosition, true);
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);

    return () => {
      window.removeEventListener('resize', updatePanelPosition);
      window.removeEventListener('scroll', updatePanelPosition, true);
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [isOpen]);

  const simulatedStudentsCount = snapshot.isSimulatedData
    ? snapshot.kelasHarian?.daftarSiswa?.length ?? 0
    : 0;
  const allStudentsCount = snapshot.isSimulatedData
    ? simulatedStudentsCount
    : snapshot.activeStudents.length;
  const finalizedCount = snapshot.isSimulatedData
    ? 0
    : finalizationReport.finalizedCount;

  const hasExportableData = allStudentsCount > 0;
  const isFilterEmpty =
    hasExportableData && filterMode === 'finalized_only' && finalizedCount === 0;
  const actionsDisabled =
    !hasExportableData || isFilterEmpty || isExportingFormat !== null;

  let statusTitle = 'DRAF — BELUM DIFINALISASI';
  let statusDescription =
    'Dokumen akan menandai nilai yang belum disahkan sebagai DRAF.';
  let statusBg = '#fffbeb';
  let statusBorder = '#fde68a';
  let statusText = '#92400e';

  if (snapshot.isSimulatedData) {
    statusTitle = 'DATA SIMULASI — BUKAN DATA AKADEMIK RESMI';
    statusDescription =
      'Berkas akan diberi spanduk peringatan simulasi dan nilai akhir resmi tetap kosong.';
    statusBg = '#fff1f2';
    statusBorder = '#fecdd3';
    statusText = '#9f1239';
  } else if (!hasExportableData) {
    statusTitle = 'BELUM ADA DATA SISWA';
    statusDescription =
      'Tambahkan siswa dan nilai pada konteks ini sebelum mengekspor dokumen.';
    statusBg = '#f8fafc';
    statusBorder = '#e2e8f0';
    statusText = '#475569';
  } else if (
    finalizedCount === allStudentsCount ||
    (filterMode === 'finalized_only' && finalizedCount > 0)
  ) {
    statusTitle = 'FINAL';
    statusDescription =
      filterMode === 'finalized_only'
        ? `Hanya ${finalizedCount} siswa berstatus final yang akan disertakan dalam dokumen.`
        : `Seluruh ${finalizedCount} siswa pada dokumen telah difinalisasi.`;
    statusBg = '#ecfdf5';
    statusBorder = '#a7f3d0';
    statusText = '#065f46';
  } else if (finalizedCount > 0) {
    const draftCount = Math.max(0, allStudentsCount - finalizedCount);
    statusTitle = 'STATUS CAMPURAN';
    statusDescription = `${finalizedCount} siswa berstatus FINAL dan ${draftCount} siswa berstatus DRAF.`;
    statusBg = '#fffbeb';
    statusBorder = '#fde68a';
    statusText = '#92400e';
  }

  const handleExportExcel = async () => {
    if (actionsDisabled) return;
    setErrorMessage(null);
    setIsExportingFormat('excel');
    try {
      const result = await downloadRekapNilaiExcel({
        profile,
        filterMode,
        expectedContextScopeKey: snapshot.academicContext.scopeKey,
      });
      if (!result.ok) {
        if (result.code === 'EXPORT_UNAUTHORIZED') {
          setIsOpen(false);
        }
        setErrorMessage(result.message);
        return;
      }
      setIsOpen(false);
      onToast(
        `Berhasil mengekspor Excel "${result.fileName}" (${result.exportSnapshot.studentRows.length} siswa).`
      );
    } finally {
      setIsExportingFormat(null);
    }
  };

  const handleExportClassPdf = () => {
    if (actionsDisabled) return;
    setErrorMessage(null);
    setIsExportingFormat('pdf_class');
    try {
      const result = downloadRekapNilaiClassPdf({
        profile,
        filterMode,
        expectedContextScopeKey: snapshot.academicContext.scopeKey,
      });
      if (!result.ok) {
        if (result.code === 'EXPORT_UNAUTHORIZED') {
          setIsOpen(false);
        }
        setErrorMessage(result.message);
        return;
      }
      setIsOpen(false);
      onToast(
        `Berhasil mengekspor PDF Rekap Kelas "${result.fileName}" (${result.pageCount} halaman).`
      );
    } finally {
      setIsExportingFormat(null);
    }
  };

  const handleExportDetailedPdf = () => {
    if (actionsDisabled) return;
    setErrorMessage(null);
    setIsExportingFormat('pdf_detailed');
    try {
      const result = downloadRekapNilaiDetailedPdf({
        profile,
        filterMode,
        expectedContextScopeKey: snapshot.academicContext.scopeKey,
      });
      if (!result.ok) {
        if (result.code === 'EXPORT_UNAUTHORIZED') {
          setIsOpen(false);
        }
        setErrorMessage(result.message);
        return;
      }
      setIsOpen(false);
      onToast(
        `Berhasil mengekspor PDF Rekap Terperinci "${result.fileName}" (${result.pageCount} halaman).`
      );
    } finally {
      setIsExportingFormat(null);
    }
  };

  return (
    <div
      ref={triggerContainerRef}
      style={{ position: 'relative', display: 'inline-block' }}
    >
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        disabled={!hasExportableData && !isOpen}
        title={
          !hasExportableData
            ? 'Belum ada data nilai untuk diekspor pada konteks ini'
            : undefined
        }
        aria-expanded={isOpen}
        aria-haspopup="menu"
        className="btn btn-sm btn-outline"
        data-testid="rekap-export-trigger"
      >
        <Download size={14} aria-hidden="true" />
        <span>Ekspor</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>

      {isOpen && (
        <div
          role="dialog"
          aria-label="Menu Ekspor Rekap Nilai"
          data-testid="rekap-export-panel"
          style={{
            ...(panelCoords
              ? {
                  position: 'fixed',
                  top: panelCoords.top,
                  left: panelCoords.left,
                  width: panelCoords.width,
                  maxHeight: 'calc(100dvh - 24px)',
                  overflowY: 'auto',
                  zIndex: 1050,
                }
              : {
                  position: 'absolute',
                  top: 'calc(100% + 6px)',
                  right: 0,
                  width: 340,
                  maxWidth: 'calc(100vw - 24px)',
                  zIndex: 50,
                }),
            background: '#ffffff',
            border: '1px solid #e2e8f0',
            borderRadius: 12,
            boxShadow: '0 12px 28px rgba(15, 23, 42, 0.14)',
            padding: 14,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            textAlign: 'left',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <span
              style={{
                fontSize: '0.82rem',
                fontWeight: 700,
                color: '#0f172a',
              }}
            >
              Ekspor Dokumen Rekap Nilai
            </span>
            <span
              style={{
                fontSize: '0.7rem',
                color: '#64748b',
                fontWeight: 600,
              }}
            >
              Read-Only
            </span>
          </div>

          <div
            data-testid="rekap-export-status-banner"
            style={{
              background: statusBg,
              border: `1px solid ${statusBorder}`,
              borderRadius: 8,
              padding: '8px 10px',
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
            }}
          >
            {snapshot.isSimulatedData ? (
              <ShieldAlert
                size={15}
                style={{ color: statusText, flexShrink: 0, marginTop: 1 }}
                aria-hidden="true"
              />
            ) : finalizedCount === allStudentsCount && hasExportableData ? (
              <Lock
                size={14}
                style={{ color: statusText, flexShrink: 0, marginTop: 1 }}
                aria-hidden="true"
              />
            ) : (
              <AlertTriangle
                size={14}
                style={{ color: statusText, flexShrink: 0, marginTop: 1 }}
                aria-hidden="true"
              />
            )}
            <div style={{ fontSize: '0.73rem', color: statusText, lineHeight: 1.4 }}>
              <div style={{ fontWeight: 700 }}>{statusTitle}</div>
              <div>{statusDescription}</div>
            </div>
          </div>

          <div>
            <div
              style={{
                fontSize: '0.72rem',
                fontWeight: 600,
                color: '#475569',
                marginBottom: 6,
              }}
            >
              Cakupan Siswa
            </div>
            <div
              role="radiogroup"
              aria-label="Filter status finalisasi siswa untuk ekspor"
              style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}
            >
              <button
                type="button"
                role="radio"
                aria-checked={filterMode === 'all_students'}
                data-testid="export-filter-all"
                onClick={() => {
                  setFilterMode('all_students');
                  setErrorMessage(null);
                }}
                style={{
                  padding: '6px 8px',
                  borderRadius: 7,
                  border:
                    filterMode === 'all_students'
                      ? '1.5px solid #2563eb'
                      : '1px solid #cbd5e1',
                  background:
                    filterMode === 'all_students' ? '#eff6ff' : '#ffffff',
                  color: filterMode === 'all_students' ? '#1d4ed8' : '#334155',
                  fontSize: '0.74rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Semua Siswa ({allStudentsCount})
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={filterMode === 'finalized_only'}
                data-testid="export-filter-finalized"
                disabled={snapshot.isSimulatedData}
                onClick={() => {
                  setFilterMode('finalized_only');
                  setErrorMessage(null);
                }}
                style={{
                  padding: '6px 8px',
                  borderRadius: 7,
                  border:
                    filterMode === 'finalized_only'
                      ? '1.5px solid #2563eb'
                      : '1px solid #cbd5e1',
                  background:
                    filterMode === 'finalized_only' ? '#eff6ff' : '#ffffff',
                  color: snapshot.isSimulatedData
                    ? '#94a3b8'
                    : filterMode === 'finalized_only'
                      ? '#1d4ed8'
                      : '#334155',
                  fontSize: '0.74rem',
                  fontWeight: 600,
                  cursor: snapshot.isSimulatedData ? 'not-allowed' : 'pointer',
                }}
              >
                Hanya Siswa Final ({finalizedCount})
              </button>
            </div>
          </div>

          {isFilterEmpty && (
            <div
              role="note"
              style={{
                fontSize: '0.73rem',
                color: '#92400e',
                background: '#fffbeb',
                border: '1px solid #fde68a',
                borderRadius: 7,
                padding: '6px 9px',
              }}
            >
              Belum ada siswa yang berstatus FINAL pada filter ini. Pilih
              &ldquo;Semua Siswa&rdquo; untuk mengekspor draf.
            </div>
          )}

          {isExportingFormat !== null && (
            <div
              role="status"
              data-testid="rekap-export-loading"
              style={{
                fontSize: '0.75rem',
                fontWeight: 600,
                color: '#1d4ed8',
                background: '#eff6ff',
                border: '1px solid #bfdbfe',
                borderRadius: 7,
                padding: '7px 10px',
              }}
            >
              Menyiapkan dokumen...
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              data-testid="rekap-export-error"
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 6,
                fontSize: '0.74rem',
                color: '#9f1239',
                background: '#fff1f2',
                border: '1px solid #fecdd3',
                borderRadius: 7,
                padding: '7px 9px',
              }}
            >
              <AlertCircle
                size={14}
                style={{ flexShrink: 0, marginTop: 1 }}
                aria-hidden="true"
              />
              <span>{errorMessage}</span>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <button
              type="button"
              disabled={actionsDisabled}
              onClick={() => void handleExportExcel()}
              data-testid="export-btn-excel"
              className="btn btn-sm btn-outline"
              style={{ justifyContent: 'flex-start', width: '100%' }}
            >
              <FileSpreadsheet size={14} aria-hidden="true" />
              <span>Unduh Excel (.xlsx)</span>
            </button>
            <button
              type="button"
              disabled={actionsDisabled}
              onClick={handleExportClassPdf}
              data-testid="export-btn-pdf-class"
              className="btn btn-sm btn-outline"
              style={{ justifyContent: 'flex-start', width: '100%' }}
            >
              <FileText size={14} aria-hidden="true" />
              <span>Unduh PDF Rekap Kelas</span>
            </button>
            <button
              type="button"
              disabled={actionsDisabled}
              onClick={handleExportDetailedPdf}
              data-testid="export-btn-pdf-detailed"
              className="btn btn-sm btn-outline"
              style={{ justifyContent: 'flex-start', width: '100%' }}
            >
              <FileText size={14} aria-hidden="true" />
              <span>Unduh PDF Rekap Terperinci</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
