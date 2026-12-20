import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Info,
  Loader2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Upload,
  X,
} from 'lucide-react';
import type { RekapNilaiContextSnapshot } from '../../utils/gradeRecapService';
import { formatCategoryLabel, formatScoreStatusLabel } from '../../utils/gradeRecapService';
import {
  downloadExcelGradeTemplate,
  listImportableAssessmentsForSnapshot,
} from '../../utils/gradeExcelTemplate';
import {
  commitExcelGradeImportBatch,
  parseAndValidateExcelGradeWorkbook,
  type ExcelImportCommitResult,
  type ExcelImportPreviewResult,
  type ExcelImportPreviewRow,
} from '../../utils/gradeExcelImportService';

interface ExcelImportModalProps {
  isOpen: boolean;
  snapshot: RekapNilaiContextSnapshot;
  initialAssessmentId?: string | null;
  initialPreview?: ExcelImportPreviewResult | null;
  initialCommitResult?: ExcelImportCommitResult | null;
  onOpenCreateAssessment: () => void;
  onImported: (result: ExcelImportCommitResult) => void;
  onClose: () => void;
}

function getRowValidationBadge(row: ExcelImportPreviewRow): {
  label: string;
  bg: string;
  fg: string;
  border: string;
} {
  switch (row.outcome) {
    case 'valid_new':
      return { label: 'Valid', bg: '#ecfdf5', fg: '#047857', border: '#a7f3d0' };
    case 'skipped_blank':
      return { label: 'Dilewati (Kosong)', bg: '#f8fafc', fg: '#64748b', border: '#cbd5e1' };
    case 'skipped_unchanged':
      return { label: 'Sama (Idempoten)', bg: '#f8fafc', fg: '#475569', border: '#cbd5e1' };
    case 'conflict_excel_replaceable':
      return { label: 'Konflik Excel Lama', bg: '#fffbeb', fg: '#b45309', border: '#fde68a' };
    case 'conflict_blocked':
      if (row.errorCode === 'FINALIZED_SCORE_LOCKED') {
        return { label: 'Terkunci Final', bg: '#fef2f2', fg: '#b91c1c', border: '#fecaca' };
      }
      if (row.errorCode === 'PROTECTED_AUTO_SCORE_CONFLICT') {
        return { label: 'Dilindungi (Otomatis)', bg: '#fef2f2', fg: '#b91c1c', border: '#fecaca' };
      }
      return { label: 'Konflik Manual', bg: '#fef2f2', fg: '#b91c1c', border: '#fecaca' };
    case 'invalid':
    default:
      if (
        row.errorCode === 'UNKNOWN_STUDENT_ID' ||
        row.errorCode === 'STUDENT_IDENTITY_CONFLICT' ||
        row.errorCode === 'DUPLICATE_STUDENT_ROW'
      ) {
        return { label: 'Masalah Identitas', bg: '#fef2f2', fg: '#b91c1c', border: '#fecaca' };
      }
      if (row.errorCode === 'FORMULA_NOT_SUPPORTED') {
        return { label: 'Formula Ditolak', bg: '#fef2f2', fg: '#b91c1c', border: '#fecaca' };
      }
      return { label: 'Tidak Valid', bg: '#fef2f2', fg: '#b91c1c', border: '#fecaca' };
  }
}

export const ExcelImportModal: React.FC<ExcelImportModalProps> = ({
  isOpen,
  snapshot,
  initialAssessmentId = null,
  initialPreview = null,
  initialCommitResult = null,
  onOpenCreateAssessment,
  onImported,
  onClose,
}) => {
  const importableOptions = useMemo(
    () => listImportableAssessmentsForSnapshot(snapshot.profile, snapshot),
    [snapshot]
  );

  const [selectedAssessmentId, setSelectedAssessmentId] = useState<string>(() => {
    if (
      initialAssessmentId &&
      importableOptions.some((o) => o.assessment.id === initialAssessmentId)
    ) {
      return initialAssessmentId;
    }
    const firstEligible = importableOptions.find((o) => o.eligibility.eligible);
    return firstEligible?.assessment.id || importableOptions[0]?.assessment.id || '';
  });

  const [selectedFileName, setSelectedFileName] = useState<string>(
    () => initialPreview?.sanitizedFileName || ''
  );
  const [templateNotice, setTemplateNotice] = useState<string | null>(null);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [isGeneratingTemplate, setIsGeneratingTemplate] = useState<boolean>(false);
  const [isParsingFile, setIsParsingFile] = useState<boolean>(false);
  const [isCommitting, setIsCommitting] = useState<boolean>(false);
  const [preview, setPreview] = useState<ExcelImportPreviewResult | null>(initialPreview);
  const [allowReplaceExistingExcel, setAllowReplaceExistingExcel] = useState<boolean>(false);
  const [commitResult, setCommitResult] = useState<ExcelImportCommitResult | null>(
    initialCommitResult
  );

  useEffect(() => {
    if (!isOpen) return;
    if (initialPreview) {
      setPreview(initialPreview);
      setSelectedFileName(initialPreview.sanitizedFileName);
    } else {
      setPreview(null);
      setSelectedFileName('');
    }
    setCommitResult(initialCommitResult || null);
    setAllowReplaceExistingExcel(false);
    setTemplateNotice(null);
    setTemplateError(null);

    if (
      initialAssessmentId &&
      importableOptions.some((o) => o.assessment.id === initialAssessmentId)
    ) {
      setSelectedAssessmentId(initialAssessmentId);
    } else {
      const firstEligible = importableOptions.find((o) => o.eligibility.eligible);
      setSelectedAssessmentId(
        firstEligible?.assessment.id || importableOptions[0]?.assessment.id || ''
      );
    }
  }, [isOpen, initialAssessmentId, initialPreview, initialCommitResult, importableOptions]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isCommitting && !isParsingFile) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isCommitting, isParsingFile, onClose]);

  if (!isOpen) return null;

  const selectedOption =
    importableOptions.find((o) => o.assessment.id === selectedAssessmentId) || null;
  const activeStudentsCount = snapshot.activeStudents.filter(
    (s) => !s.statusAktif || s.statusAktif === 'aktif'
  ).length;
  const hasEligibleOption = importableOptions.some((o) => o.eligibility.eligible);

  const handleDownloadTemplate = async () => {
    if (!selectedOption) return;
    setTemplateError(null);
    setTemplateNotice(null);
    setIsGeneratingTemplate(true);
    try {
      const res = await downloadExcelGradeTemplate({
        profile: snapshot.profile,
        snapshot,
        assessmentId: selectedOption.assessment.id,
      });
      if (!res.ok) {
        setTemplateError(res.message);
      } else {
        setTemplateNotice(
          `Template "${res.fileName}" siap digunakan (${activeStudentsCount} siswa aktif).`
        );
      }
    } catch {
      setTemplateError('Gagal menyusun atau mengunduh berkas template Excel.');
    } finally {
      setIsGeneratingTemplate(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !selectedOption) return;

    setSelectedFileName(file.name);
    setTemplateError(null);
    setCommitResult(null);
    setAllowReplaceExistingExcel(false);
    setIsParsingFile(true);

    try {
      const buf = await file.arrayBuffer();
      const uint8 = new Uint8Array(buf);
      const parsedPreview = await parseAndValidateExcelGradeWorkbook({
        bytes: uint8,
        fileName: file.name,
        profile: snapshot.profile,
        snapshot,
        targetAssessmentId: selectedOption.assessment.id,
      });
      setPreview(parsedPreview);
    } catch {
      setPreview(null);
      setTemplateError('Gagal membaca berkas Excel. Pastikan file berformat .xlsx yang valid dan tidak korup.');
    } finally {
      setIsParsingFile(false);
    }
  };

  const canConfirmImport = Boolean(
    preview &&
      !preview.isDuplicateImport &&
      preview.workbookErrors.length === 0 &&
      (preview.canCommitDefault ||
        (preview.canCommitWithExcelReplace && allowReplaceExistingExcel))
  );

  const handleConfirmCommit = () => {
    if (!preview || !canConfirmImport) return;
    setIsCommitting(true);
    try {
      const res = commitExcelGradeImportBatch({
        preview,
        profile: snapshot.profile,
        kelasHarian: snapshot.kelasHarian,
        tpList: snapshot.tpList,
        allowReplaceExistingExcel,
      });
      setCommitResult(res);
      if (res.ok && !res.idempotentNoOp) {
        onImported(res);
      }
    } finally {
      setIsCommitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="excel-import-modal-title"
      className="modal-overlay"
      onClick={() => {
        if (!isCommitting && !isParsingFile) onClose();
      }}
    >
      <div
        className="modal-content"
        style={{
          width: '100%',
          maxWidth: 'min(940px, calc(100vw - 24px))',
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          padding: 0,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            padding: '15px 20px',
            borderBottom: '1px solid #e2e8f0',
            background: '#f8fafc',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 36,
                height: 36,
                borderRadius: 10,
                background: '#ecfdf5',
                border: '1px solid #a7f3d0',
                color: '#047857',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <FileSpreadsheet size={18} aria-hidden="true" />
            </div>
            <div>
              <h2
                id="excel-import-modal-title"
                style={{ fontSize: 16, fontWeight: 700, color: '#172033', margin: 0 }}
              >
                Impor Nilai dari Excel (.xlsx)
              </h2>
              <p style={{ fontSize: 12.5, color: '#64748b', margin: '2px 0 0' }}>
                {snapshot.academicContext.mataPelajaran} · Kelas{' '}
                {snapshot.academicContext.rombel} · {snapshot.academicContext.semester} (
                {snapshot.academicContext.tahunAjaran}) · 1 penilaian per file
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isCommitting || isParsingFile}
            aria-label="Tutup dialog impor Excel"
            className="btn btn-sm btn-ghost"
            style={{ padding: 6 }}
          >
            <X size={17} aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div
          style={{
            padding: '16px 20px',
            overflowY: 'auto',
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          {/* State 1: Empty / Simulation / No Eligible Assessment */}
          {snapshot.isSimulatedData || activeStudentsCount === 0 || !hasEligibleOption ? (
            <div
              style={{
                padding: '22px 18px',
                borderRadius: 12,
                border: '1px dashed #cbd5e1',
                background: '#f8fafc',
                textAlign: 'center',
              }}
            >
              <div
                style={{
                  width: 42,
                  height: 42,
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
                <Info size={20} aria-hidden="true" />
              </div>
              <h3 style={{ fontSize: 15, fontWeight: 700, color: '#172033', margin: '0 0 6px' }}>
                {snapshot.isSimulatedData
                  ? 'Kelas Masih Menggunakan Data Simulasi Contoh'
                  : activeStudentsCount === 0
                  ? 'Belum Ada Daftar Siswa Aktif di Kelas Ini'
                  : 'Belum Ada Penilaian Sasaran yang Dapat Diimpor'}
              </h3>
              <p
                style={{
                  fontSize: 13,
                  color: '#475569',
                  maxWidth: 560,
                  margin: '0 auto 14px',
                  lineHeight: 1.55,
                }}
              >
                {snapshot.isSimulatedData
                  ? 'Data simulasi (simulation_demo) tidak dapat dipakai untuk impor Excel resmi. Siapkan daftar siswa nyata di Presensi Siswa terlebih dahulu.'
                  : activeStudentsCount === 0
                  ? 'Tambahkan atau impor daftar siswa di Presensi Siswa terlebih dahulu agar template Excel memiliki ID siswa yang valid.'
                  : 'Nilai dari modul otomatis AsesMerdeka bersifat read-only agar tidak tertimpa. Buat satu penilaian terlebih dahulu (mis. kuis, proyek, tugas, atau ujian) sebelum mengunduh template dan mengimpor nilai Excel.'}
              </p>
              {!snapshot.isSimulatedData && activeStudentsCount > 0 && (
                <button
                  type="button"
                  onClick={onOpenCreateAssessment}
                  className="btn btn-sm btn-primary"
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>Buat Penilaian Baru</span>
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Step 1: Select Assessment & Download Official Template */}
              <div
                style={{
                  padding: '13px 14px',
                  borderRadius: 10,
                  border: '1px solid #e2e8f0',
                  background: '#ffffff',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'flex-end',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ flex: '1 1 300px' }}>
                    <label
                      htmlFor="excel-import-assessment-select"
                      className="form-label"
                      style={{ marginBottom: 5 }}
                    >
                      Langkah 1 — Pilih Penilaian Sasaran
                    </label>
                    <select
                      id="excel-import-assessment-select"
                      className="form-select"
                      value={selectedAssessmentId}
                      disabled={isParsingFile || isCommitting}
                      onChange={(e) => {
                        setSelectedAssessmentId(e.target.value);
                        setPreview(null);
                        setCommitResult(null);
                        setSelectedFileName('');
                        setTemplateNotice(null);
                        setTemplateError(null);
                      }}
                    >
                      {importableOptions.map((opt) => (
                        <option key={opt.assessment.id} value={opt.assessment.id}>
                          {opt.assessment.title} ({formatCategoryLabel(opt.assessment.category)} ·
                          Maks {opt.assessment.defaultMaxScore}
                          {!opt.eligibility.eligible ? ' — Terkunci/Tidak Memenuhi Syarat' : ''})
                        </option>
                      ))}
                    </select>
                  </div>

                  <button
                    type="button"
                    onClick={handleDownloadTemplate}
                    disabled={
                      !selectedOption?.eligibility.eligible ||
                      isGeneratingTemplate ||
                      isParsingFile ||
                      isCommitting
                    }
                    className="btn btn-sm btn-outline"
                  >
                    {isGeneratingTemplate ? (
                      <Loader2 size={14} className="spin" aria-hidden="true" />
                    ) : (
                      <Download size={14} aria-hidden="true" />
                    )}
                    <span>Unduh Template Excel (.xlsx)</span>
                  </button>
                </div>

                {selectedOption && !selectedOption.eligibility.eligible && (
                  <div
                    role="alert"
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px solid #fecaca',
                      background: '#fef2f2',
                      color: '#b91c1c',
                      fontSize: 12.5,
                    }}
                  >
                    {selectedOption.eligibility.message}
                  </div>
                )}

                {selectedOption &&
                  selectedOption.eligibility.eligible &&
                  selectedOption.eligibility.warnings.map((w, i) => (
                    <div
                      key={i}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        border: '1px solid #fde68a',
                        background: '#fffbeb',
                        color: '#92400e',
                        fontSize: 12,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      <AlertTriangle size={14} style={{ flexShrink: 0 }} aria-hidden="true" />
                      <span>{w}</span>
                    </div>
                  ))}

                {templateNotice && (
                  <div
                    role="status"
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px solid #bfdbfe',
                      background: '#eff6ff',
                      color: '#1e3a8a',
                      fontSize: 12,
                    }}
                  >
                    {templateNotice}
                  </div>
                )}
              </div>

              {/* Step 2: Upload Filled Template */}
              <div
                style={{
                  padding: '13px 14px',
                  borderRadius: 10,
                  border: '1px solid #e2e8f0',
                  background: '#ffffff',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <label htmlFor="excel-import-file-input" className="form-label" style={{ marginBottom: 2 }}>
                  Langkah 2 — Unggah Berkas Template yang Sudah Diisi (.xlsx, maks. 5 MB)
                </label>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <input
                    id="excel-import-file-input"
                    type="file"
                    accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    disabled={
                      !selectedOption?.eligibility.eligible || isParsingFile || isCommitting
                    }
                    onChange={handleFileChange}
                    className="form-input"
                    style={{ maxWidth: 420, padding: '6px 8px', fontSize: 12.5 }}
                  />
                  {selectedFileName && (
                    <span style={{ fontSize: 12, color: '#475569' }}>
                      Berkas dipilih: <strong>{selectedFileName}</strong>
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 11.5, color: '#64748b' }}>
                  Hanya menerima berkas <code>.xlsx</code> tanpa makro dan tanpa formula pada sel nilai. Berkas biner hanya diproses sementara di browser dan tidak pernah disimpan ke ledger/Cloud Sync.
                </div>

                {templateError && (
                  <div
                    role="alert"
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px solid #fecaca',
                      background: '#fef2f2',
                      color: '#b91c1c',
                      fontSize: 12.5,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 7,
                    }}
                  >
                    <AlertCircle size={15} style={{ flexShrink: 0 }} aria-hidden="true" />
                    <span>{templateError}</span>
                  </div>
                )}
              </div>

              {/* Parsing Progress */}
              {isParsingFile && (
                <div
                  role="status"
                  style={{
                    padding: '14px 16px',
                    borderRadius: 10,
                    border: '1px solid #bfdbfe',
                    background: '#eff6ff',
                    color: '#1d4ed8',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 13,
                    fontWeight: 600,
                  }}
                >
                  <Upload size={16} aria-hidden="true" />
                  <span>Memeriksa struktur workbook, identitas siswa, dan validitas nilai...</span>
                </div>
              )}

              {/* Step 3: Commit Result */}
              {commitResult && (
                <div
                  role={commitResult.ok ? 'status' : 'alert'}
                  style={{
                    padding: '12px 14px',
                    borderRadius: 10,
                    border: `1px solid ${commitResult.ok ? '#a7f3d0' : '#fecaca'}`,
                    background: commitResult.ok ? '#ecfdf5' : '#fef2f2',
                    color: commitResult.ok ? '#065f46' : '#991b1b',
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 10,
                    fontSize: 13,
                  }}
                >
                  {commitResult.ok ? (
                    <CheckCircle2 size={18} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
                  ) : (
                    <AlertCircle size={18} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
                  )}
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 700, marginBottom: 3 }}>
                      {commitResult.ok
                        ? commitResult.idempotentNoOp
                          ? 'Berkas Sudah Mutakhir / Idempoten'
                          : 'Impor Nilai Excel Berhasil Disimpan'
                        : 'Impor Nilai Excel Dibatalkan (Tidak Ada Data Tersimpan)'}
                    </div>
                    <div>{commitResult.message}</div>
                    {commitResult.ok && commitResult.batch && (
                      <div style={{ fontSize: 12, marginTop: 5, opacity: 0.9 }}>
                        Batch <code>{commitResult.batch.id}</code> · Diterima:{' '}
                        {commitResult.acceptedCount} · Dilewati: {commitResult.skippedCount}
                        {commitResult.cloudSyncTriggered
                          ? ' · Sinkronisasi cloud otomatis dijadwalkan.'
                          : ' · Tersimpan di ruang kerja lokal.'}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Step 3: Validation Preview & Conflict Inspection */}
              {preview && !isParsingFile && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {/* Workbook-level / Duplicate / Summary Status Banner */}
                  <div
                    role={preview.workbookErrors.length > 0 ? 'alert' : 'status'}
                    style={{
                      padding: '11px 13px',
                      borderRadius: 9,
                      border: `1px solid ${
                        preview.workbookErrors.length > 0 ||
                        preview.summary.invalidRows > 0 ||
                        preview.summary.blockedConflictRows > 0
                          ? '#fecaca'
                          : preview.isDuplicateImport ||
                            preview.summary.replaceableExcelConflictRows > 0
                          ? '#fde68a'
                          : '#a7f3d0'
                      }`,
                      background:
                        preview.workbookErrors.length > 0 ||
                        preview.summary.invalidRows > 0 ||
                        preview.summary.blockedConflictRows > 0
                          ? '#fef2f2'
                          : preview.isDuplicateImport ||
                            preview.summary.replaceableExcelConflictRows > 0
                          ? '#fffbeb'
                          : '#ecfdf5',
                      color:
                        preview.workbookErrors.length > 0 ||
                        preview.summary.invalidRows > 0 ||
                        preview.summary.blockedConflictRows > 0
                          ? '#991b1b'
                          : preview.isDuplicateImport ||
                            preview.summary.replaceableExcelConflictRows > 0
                          ? '#92400e'
                          : '#065f46',
                      fontSize: 12.5,
                    }}
                  >
                    <div style={{ fontWeight: 700, marginBottom: 3 }}>
                      {preview.isDuplicateImport
                        ? 'Duplikat Impor Terdeteksi (DUPLICATE_IMPORT)'
                        : preview.workbookErrors.length > 0
                        ? 'Struktur / Konteks Berkas Excel Ditolak'
                        : 'Pratinjau Validasi Impor'}
                    </div>
                    <div>{preview.statusMessage}</div>
                    {preview.workbookErrors.length > 0 && (
                      <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                        {preview.workbookErrors.map((err, idx) => (
                          <li key={idx}>
                            <code>{err.code}</code> — {err.message}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  {/* Summary Metrics */}
                  {preview.workbookErrors.length === 0 && (
                    <>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fit, minmax(125px, 1fr))',
                          gap: 8,
                        }}
                      >
                        {[
                          { label: 'Total Baris', val: preview.summary.totalRows, tone: '#172033' },
                          { label: 'Valid Baru', val: preview.summary.validRows, tone: '#047857' },
                          { label: 'Dilewati', val: preview.summary.skippedRows, tone: '#475569' },
                          { label: 'Tidak Valid', val: preview.summary.invalidRows, tone: preview.summary.invalidRows > 0 ? '#b91c1c' : '#64748b' },
                          { label: 'Duplikat Siswa', val: preview.summary.duplicateRows, tone: preview.summary.duplicateRows > 0 ? '#b91c1c' : '#64748b' },
                          { label: 'Konflik Sumber', val: preview.summary.conflictRows, tone: preview.summary.conflictRows > 0 ? '#b45309' : '#64748b' },
                        ].map((m) => (
                          <div
                            key={m.label}
                            style={{
                              padding: '8px 10px',
                              borderRadius: 8,
                              border: '1px solid #e2e8f0',
                              background: '#ffffff',
                            }}
                          >
                            <div style={{ fontSize: 11, color: '#64748b' }}>{m.label}</div>
                            <div
                              className="tabular-nums"
                              style={{ fontSize: 17, fontWeight: 800, color: m.tone }}
                            >
                              {m.val}
                            </div>
                          </div>
                        ))}
                      </div>

                      {/* Replaceable Excel Conflict Consent */}
                      {preview.summary.replaceableExcelConflictRows > 0 &&
                        preview.summary.invalidRows === 0 &&
                        preview.summary.blockedConflictRows === 0 &&
                        !preview.isDuplicateImport && (
                          <label
                            style={{
                              padding: '10px 12px',
                              borderRadius: 9,
                              border: '1px solid #fde68a',
                              background: '#fffbeb',
                              color: '#92400e',
                              fontSize: 12.5,
                              display: 'flex',
                              alignItems: 'flex-start',
                              gap: 8,
                              cursor: 'pointer',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={allowReplaceExistingExcel}
                              onChange={(e) => setAllowReplaceExistingExcel(e.target.checked)}
                              style={{ marginTop: 2 }}
                            />
                            <span>
                              <strong>Perbarui {preview.summary.replaceableExcelConflictRows} catatan Impor Excel sebelumnya:</strong>{' '}
                              Saya memahami nilai Impor Excel terdahulu akan diganti dan riwayat nilai sebelumnya dicatat pada log audit (data Input Manual dan Nilai Otomatis tetap tidak tersentuh).
                            </span>
                          </label>
                        )}

                      {/* Detailed Preview Table */}
                      {preview.rows.length > 0 && (
                        <div className="ws-table-wrap">
                          <table className="ws-table">
                            <thead>
                              <tr>
                                <th style={{ width: 64, textAlign: 'center' }}>Baris</th>
                                <th style={{ minWidth: 185, textAlign: 'left' }}>Siswa</th>
                                <th style={{ width: 90, textAlign: 'right' }}>Skor</th>
                                <th style={{ width: 130, textAlign: 'left' }}>Status</th>
                                <th style={{ minWidth: 250, textAlign: 'left' }}>Validasi</th>
                              </tr>
                            </thead>
                            <tbody>
                              {preview.rows.map((row) => {
                                const badge = getRowValidationBadge(row);
                                const displayName =
                                  row.matchedStudent?.nama ||
                                  row.rawStudentName ||
                                  row.rawStudentId ||
                                  'Siswa tidak dikenal';
                                const displayScore =
                                  row.parsedScore !== null
                                    ? row.parsedScore
                                    : row.rawScoreText || '—';
                                const displayStatus = row.resolvedStatus
                                  ? formatScoreStatusLabel(row.resolvedStatus)
                                  : row.rawStatusText || 'Kosong';

                                return (
                                  <tr key={`${row.rowNumber}::${row.rawStudentId || 'anon'}`}>
                                    <td
                                      className="tabular-nums"
                                      style={{ textAlign: 'center', color: '#64748b' }}
                                    >
                                      {row.rowNumber}
                                    </td>
                                    <td>
                                      <div style={{ fontWeight: 600, color: '#172033' }}>
                                        {displayName}
                                      </div>
                                      <div style={{ fontSize: 11, color: '#64748b' }}>
                                        ID: <code>{row.rawStudentId || '(kosong)'}</code>
                                        {row.rawNis ? ` · NIS ${row.rawNis}` : ''}
                                      </div>
                                    </td>
                                    <td
                                      className="tabular-nums"
                                      style={{ textAlign: 'right', fontWeight: 700 }}
                                    >
                                      {displayScore}
                                    </td>
                                    <td style={{ fontSize: 12 }}>{displayStatus}</td>
                                    <td>
                                      <div
                                        style={{
                                          display: 'flex',
                                          alignItems: 'center',
                                          gap: 6,
                                          flexWrap: 'wrap',
                                        }}
                                      >
                                        <span
                                          style={{
                                            fontSize: 11,
                                            fontWeight: 600,
                                            padding: '1px 7px',
                                            borderRadius: 5,
                                            background: badge.bg,
                                            color: badge.fg,
                                            border: `1px solid ${badge.border}`,
                                          }}
                                        >
                                          {badge.label}
                                        </span>
                                        {row.errorCode && (
                                          <code style={{ fontSize: 10.5, color: '#64748b' }}>
                                            {row.errorCode}
                                          </code>
                                        )}
                                      </div>
                                      <div style={{ fontSize: 11.5, color: '#475569', marginTop: 3 }}>
                                        {row.message}
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '12px 20px',
            borderTop: '1px solid #e2e8f0',
            background: '#f8fafc',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ fontSize: 12, color: '#64748b', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <ShieldAlert size={14} aria-hidden="true" />
            <span>Komit bersifat atomik (all-or-nothing) dengan hitung ulang otomatis RN-02.</span>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              onClick={onClose}
              disabled={isCommitting || isParsingFile}
              className="btn btn-sm btn-outline"
            >
              {commitResult?.ok ? 'Selesai & Tutup' : 'Tutup'}
            </button>
            {hasEligibleOption && !commitResult?.ok && (
              <button
                type="button"
                onClick={handleConfirmCommit}
                disabled={!canConfirmImport || isCommitting || isParsingFile}
                className="btn btn-sm btn-primary"
              >
                {isCommitting ? (
                  <>
                    <RefreshCw size={14} aria-hidden="true" />
                    <span>Menyimpan Impor...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={14} aria-hidden="true" />
                    <span>Konfirmasi &amp; Impor Nilai</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
