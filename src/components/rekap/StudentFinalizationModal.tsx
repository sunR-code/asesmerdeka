import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Eye,
  FileCheck2,
  History,
  Info,
  Lock,
  RefreshCw,
  ShieldAlert,
  Unlock,
  X,
} from 'lucide-react';
import type { RekapNilaiContextSnapshot } from '../../utils/gradeRecapService';
import {
  formatDiagnosticForTeacher,
  formatScoreStatusLabel,
  formatSourceLabel,
  formatWeightingModeLabel,
} from '../../utils/gradeRecapService';
import {
  buildStudentFinalizationPreview,
  finalizeStudentGradeRecap,
  getStudentFinalizationHistory,
  getStudentStatusBadgeStyle,
  reopenStudentGradeRecap,
  type StudentFinalizationHistoryItem,
} from '../../utils/gradeFinalizationService';

export type StudentFinalizationModalMode = 'preview' | 'reopen' | 'history';

interface StudentFinalizationModalProps {
  isOpen: boolean;
  mode: StudentFinalizationModalMode;
  siswaId: string | null;
  snapshot: RekapNilaiContextSnapshot;
  onCompleted: (message: string) => void;
  onNavigateToAssessment?: (assessmentId: string) => void;
  onOpenCalculationBreakdown?: (siswaId: string) => void;
  onSwitchMode?: (nextMode: StudentFinalizationModalMode) => void;
  onClose: () => void;
}

function formatHistoryActionBadge(action: StudentFinalizationHistoryItem['action']): {
  label: string;
  bg: string;
  fg: string;
  border: string;
} {
  switch (action) {
    case 'student_finalized':
      return {
        label: 'Finalisasi Disahkan',
        bg: '#ecfdf5',
        fg: '#047857',
        border: '#a7f3d0',
      };
    case 'student_reopened':
      return {
        label: 'Finalisasi Dibuka Kembali',
        bg: '#fffbeb',
        fg: '#b45309',
        border: '#fde68a',
      };
    case 'finalization_blocked':
      return {
        label: 'Finalisasi Diblokir',
        bg: '#fef2f2',
        fg: '#b91c1c',
        border: '#fecaca',
      };
    case 'mutation_blocked_finalized':
    default:
      return {
        label: 'Upaya Perubahan Diblokir (Terkunci Final)',
        bg: '#fef2f2',
        fg: '#b91c1c',
        border: '#fecaca',
      };
  }
}

export const StudentFinalizationModal: React.FC<StudentFinalizationModalProps> = ({
  isOpen,
  mode,
  siswaId,
  snapshot,
  onCompleted,
  onNavigateToAssessment,
  onOpenCalculationBreakdown,
  onSwitchMode,
  onClose,
}) => {
  const [refreshCounter, setRefreshCounter] = useState(0);
  const [warningsAcknowledged, setWarningsAcknowledged] = useState(false);
  const [acknowledgmentNote, setAcknowledgmentNote] = useState('');
  const [reopenReason, setReopenReason] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    setWarningsAcknowledged(false);
    setAcknowledgmentNote('');
    setReopenReason('');
    setErrorMessage(null);
    setIsSubmitting(false);
  }, [isOpen, mode, siswaId]);

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSubmitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, isSubmitting, onClose]);

  const previewResult = useMemo(() => {
    if (!isOpen || !siswaId) return null;
    void refreshCounter;
    return buildStudentFinalizationPreview({
      profile: snapshot.profile,
      siswaId,
      snapshot,
    });
  }, [isOpen, siswaId, snapshot, refreshCounter]);

  const historyItems = useMemo(() => {
    if (!isOpen || !siswaId) return [];
    return getStudentFinalizationHistory(snapshot.ledger, siswaId);
  }, [isOpen, siswaId, snapshot.ledger]);

  if (!isOpen || !siswaId) return null;

  const preview = previewResult?.ok ? previewResult.preview : null;
  const student =
    preview?.student ||
    snapshot.activeStudents.find((s) => s.id === siswaId) ||
    snapshot.archivedStudents.find((s) => s.id === siswaId) ||
    null;

  const handleConfirmFinalize = () => {
    if (!preview || isSubmitting) return;
    setErrorMessage(null);
    setIsSubmitting(true);
    try {
      const res = finalizeStudentGradeRecap({
        profile: snapshot.profile,
        siswaId: preview.student.id,
        expectedFingerprint: preview.fingerprint,
        expectedContextScopeKey: preview.contextScopeKey,
        expectedPersistedLedgerUpdatedAt: preview.persistedLedgerUpdatedAt,
        expectedPersistedHarianSignature: preview.persistedHarianSignature,
        acknowledgedWarningCodes: warningsAcknowledged
          ? preview.readiness.warnings.map((w) => w.code)
          : [],
        acknowledgmentNote: acknowledgmentNote.trim() || undefined,
        actor: {
          actorName: snapshot.profile.namaGuru || 'Guru Pengampu',
          actorRole: 'teacher',
        },
      });
      if (!res.ok) {
        setErrorMessage(res.message);
        setIsSubmitting(false);
        return;
      }
      setIsSubmitting(false);
      onCompleted(res.message);
    } catch {
      setIsSubmitting(false);
      setErrorMessage('Terjadi kesalahan saat menyimpan finalisasi nilai siswa.');
    }
  };

  const handleConfirmReopen = () => {
    if (!student || isSubmitting) return;
    setErrorMessage(null);
    if (reopenReason.trim().length < 3) {
      setErrorMessage(
        'Alasan pembukaan kembali finalisasi wajib diisi dengan jelas (minimal 3 karakter).'
      );
      return;
    }
    setIsSubmitting(true);
    try {
      const res = reopenStudentGradeRecap({
        profile: snapshot.profile,
        siswaId: student.id,
        reason: reopenReason.trim(),
        expectedContextScopeKey: snapshot.academicContext.scopeKey,
        actor: {
          actorName: snapshot.profile.namaGuru || 'Guru Pengampu',
          actorRole: 'teacher',
        },
      });
      if (!res.ok) {
        setErrorMessage(res.message);
        setIsSubmitting(false);
        return;
      }
      setIsSubmitting(false);
      onCompleted(res.message);
    } catch {
      setIsSubmitting(false);
      setErrorMessage('Terjadi kesalahan saat membuka kembali finalisasi siswa.');
    }
  };

  const modalTitle =
    mode === 'reopen'
      ? `Buka Kembali Finalisasi — ${student?.nama || siswaId}`
      : mode === 'history'
      ? `Riwayat Finalisasi — ${student?.nama || siswaId}`
      : `Pratinjau & Finalisasi Nilai — ${student?.nama || siswaId}`;

  const canSubmitFinalize =
    Boolean(preview) &&
    !isSubmitting &&
    preview!.readiness.canFinalize &&
    (!preview!.readiness.requiresWarningAcknowledgment || warningsAcknowledged);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="student-finalization-modal-title"
      className="modal-overlay"
      onClick={() => {
        if (!isSubmitting) onClose();
      }}
    >
      <div
        className="modal-content"
        style={{
          maxWidth: 880,
          maxHeight: '92vh',
          display: 'flex',
          flexDirection: 'column',
          padding: 0,
          overflow: 'hidden',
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
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <h2
              id="student-finalization-modal-title"
              style={{
                fontSize: 15.5,
                fontWeight: 700,
                color: '#172033',
                margin: 0,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              {mode === 'reopen' ? (
                <Unlock size={17} color="#b45309" aria-hidden="true" />
              ) : mode === 'history' ? (
                <History size={17} color="#2563eb" aria-hidden="true" />
              ) : (
                <FileCheck2 size={17} color="#047857" aria-hidden="true" />
              )}
              <span>{modalTitle}</span>
            </h2>
            <div style={{ fontSize: 12, color: '#64748b', display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <span>
                NIS {student?.nis || '-'}
                {student?.nisn ? ` · NISN ${student.nisn}` : ''}
              </span>
              <span>
                {snapshot.academicContext.mataPelajaran} · Kelas {snapshot.academicContext.rombel} ·{' '}
                {snapshot.academicContext.semester} · {snapshot.academicContext.tahunAjaran}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="btn btn-sm btn-ghost"
            aria-label="Tutup dialog"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {/* Mode Switch Bar */}
        {onSwitchMode && (
          <div
            style={{
              padding: '8px 20px',
              borderBottom: '1px solid #e2e8f0',
              background: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => onSwitchMode('preview')}
                className={`btn btn-sm ${mode === 'preview' ? 'btn-primary' : 'btn-outline'}`}
              >
                <FileCheck2 size={13} aria-hidden="true" />
                <span>Pratinjau Finalisasi</span>
              </button>
              <button
                type="button"
                onClick={() => onSwitchMode('history')}
                className={`btn btn-sm ${mode === 'history' ? 'btn-primary' : 'btn-outline'}`}
              >
                <History size={13} aria-hidden="true" />
                <span>Riwayat ({historyItems.length})</span>
              </button>
              {preview?.readiness.isFinalized && (
                <button
                  type="button"
                  onClick={() => onSwitchMode('reopen')}
                  className={`btn btn-sm ${mode === 'reopen' ? 'btn-primary' : 'btn-outline'}`}
                >
                  <Unlock size={13} aria-hidden="true" />
                  <span>Buka Kembali Finalisasi</span>
                </button>
              )}
            </div>
            {preview && (
              <span
                style={{
                  fontSize: 11,
                  color: '#64748b',
                  fontFamily: 'ui-monospace, monospace',
                }}
              >
                Versi data: {preview.fingerprint}
              </span>
            )}
          </div>
        )}

        {/* Body */}
        <div
          style={{
            padding: '16px 20px',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            background: '#ffffff',
          }}
        >
          {errorMessage && (
            <div
              role="alert"
              style={{
                padding: '10px 12px',
                borderRadius: 9,
                border: '1px solid #fecaca',
                background: '#fef2f2',
                color: '#b91c1c',
                fontSize: 12.5,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <AlertCircle size={15} aria-hidden="true" />
                <span>{errorMessage}</span>
              </div>
              {mode === 'preview' && (
                <button
                  type="button"
                  onClick={() => {
                    setErrorMessage(null);
                    setRefreshCounter((c) => c + 1);
                  }}
                  className="btn btn-sm btn-outline"
                  style={{ background: '#ffffff', fontSize: 11.5 }}
                >
                  <RefreshCw size={12} aria-hidden="true" />
                  <span>Muat Ulang Pratinjau</span>
                </button>
              )}
            </div>
          )}

          {!previewResult?.ok && mode !== 'history' ? (
            <div
              role="alert"
              style={{
                padding: '12px 14px',
                borderRadius: 9,
                border: '1px solid #fecaca',
                background: '#fef2f2',
                color: '#b91c1c',
                fontSize: 13,
              }}
            >
              {previewResult?.message || 'Data pratinjau siswa tidak dapat dimuat pada konteks aktif.'}
            </div>
          ) : null}

          {/* MODE: PREVIEW */}
          {mode === 'preview' && preview && (
            <>
              {/* Authoritative Summary Metrics */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                  gap: 10,
                }}
              >
                <div
                  style={{
                    padding: '11px 13px',
                    borderRadius: 9,
                    border: '1px solid #e2e8f0',
                    background: '#f8fafc',
                  }}
                >
                  <div style={{ fontSize: 11.5, color: '#64748b', fontWeight: 600 }}>
                    Nilai Akhir Mata Pelajaran
                  </div>
                  <div
                    className="tabular-nums"
                    style={{ fontSize: 22, fontWeight: 800, color: '#172033', marginTop: 2 }}
                  >
                    {preview.subjectResult.finalScore !== null
                      ? preview.subjectResult.finalScore
                      : '—'}
                  </div>
                  <div style={{ fontSize: 11.5, color: '#475569' }}>
                    Predikat: <strong>{preview.subjectResult.predikatKKTP}</strong> · KKTP{' '}
                    {preview.subjectResult.kktpThreshold}
                  </div>
                </div>

                <div
                  style={{
                    padding: '11px 13px',
                    borderRadius: 9,
                    border: '1px solid #e2e8f0',
                    background: '#f8fafc',
                  }}
                >
                  <div style={{ fontSize: 11.5, color: '#64748b', fontWeight: 600 }}>
                    Ringkasan Capaian TP
                  </div>
                  <div
                    className="tabular-nums"
                    style={{ fontSize: 16, fontWeight: 800, color: '#172033', marginTop: 4 }}
                  >
                    {preview.readiness.tpSummary.achievedCount} /{' '}
                    {preview.readiness.tpSummary.totalTpCount} TP Tercapai
                  </div>
                  <div style={{ fontSize: 11.5, color: '#475569', marginTop: 2 }}>
                    Belum tercapai: {preview.readiness.tpSummary.notAchievedCount} · Kurang bukti:{' '}
                    {preview.readiness.tpSummary.insufficientCount}
                  </div>
                </div>

                <div
                  style={{
                    padding: '11px 13px',
                    borderRadius: 9,
                    border: '1px solid #e2e8f0',
                    background: '#f8fafc',
                  }}
                >
                  <div style={{ fontSize: 11.5, color: '#64748b', fontWeight: 600 }}>
                    Status Kelengkapan Siswa
                  </div>
                  <div style={{ marginTop: 6 }}>
                    {(() => {
                      const st = getStudentStatusBadgeStyle(preview.readiness.status);
                      return (
                        <span
                          style={{
                            fontSize: 12,
                            fontWeight: 700,
                            padding: '3px 9px',
                            borderRadius: 6,
                            background: st.bg,
                            color: st.fg,
                            border: `1px solid ${st.border}`,
                          }}
                        >
                          {st.label}
                        </span>
                      );
                    })()}
                  </div>
                  <div style={{ fontSize: 11.5, color: '#475569', marginTop: 5 }}>
                    Pembobotan: {formatWeightingModeLabel(preview.subjectResult.weightingMode)}
                  </div>
                </div>
              </div>

              {/* Source provenance & Missing Assessments */}
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 9,
                  border: '1px solid #e2e8f0',
                  background: '#ffffff',
                  fontSize: 12,
                  color: '#334155',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <strong>Sumber Nilai Terkonsolidasi:</strong>
                  {preview.sourceProvenance.length > 0 ? (
                    preview.sourceProvenance.map((src) => (
                      <span key={src} className="badge badge-slate" style={{ fontSize: 11 }}>
                        {src}
                      </span>
                    ))
                  ) : (
                    <span style={{ color: '#64748b' }}>Belum ada sumber nilai terhitung.</span>
                  )}
                </div>
                {preview.readiness.missingAssessments.length > 0 && (
                  <div style={{ color: '#92400e' }}>
                    <strong>Data Belum Lengkap / Kosong ({preview.readiness.missingAssessments.length}):</strong>{' '}
                    {preview.readiness.missingAssessments
                      .map((m) => `${m.assessmentTitle} (${m.reason === 'absent' ? 'Tidak mengikuti' : m.reason === 'not_assessed' ? 'Belum dinilai' : 'Kosong'})`)
                      .join(', ')}
                  </div>
                )}
              </div>

              {/* Blocking Issues */}
              {preview.readiness.blockers.length > 0 && (
                <div
                  role="alert"
                  style={{
                    padding: '12px 14px',
                    borderRadius: 9,
                    border: '1px solid #fecaca',
                    background: '#fef2f2',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 7,
                      color: '#b91c1c',
                      fontWeight: 700,
                      fontSize: 13,
                    }}
                  >
                    <ShieldAlert size={16} aria-hidden="true" />
                    <span>
                      Masalah Pemblokir ({preview.readiness.blockers.length}) — Finalisasi Ditolak
                    </span>
                  </div>
                  {preview.readiness.blockers.map((blk) => (
                    <div
                      key={blk.id}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 7,
                        background: '#ffffff',
                        border: '1px solid #fecaca',
                        fontSize: 12,
                        color: '#7f1d1d',
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ flex: '1 1 280px' }}>
                        <div style={{ fontWeight: 700 }}>{blk.title}</div>
                        <div style={{ marginTop: 2 }}>{blk.message}</div>
                        <div style={{ marginTop: 2, color: '#991b1b', fontSize: 11.5 }}>
                          Dampak: {blk.implication}
                        </div>
                      </div>
                      {blk.assessmentId && onNavigateToAssessment && (
                        <button
                          type="button"
                          onClick={() => onNavigateToAssessment(blk.assessmentId!)}
                          className="btn btn-sm btn-outline"
                        >
                          <span>Lihat Penilaian</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Review Warnings */}
              {preview.readiness.warnings.length > 0 && (
                <div
                  style={{
                    padding: '12px 14px',
                    borderRadius: 9,
                    border: '1px solid #fde68a',
                    background: '#fffbeb',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 7,
                      color: '#92400e',
                      fontWeight: 700,
                      fontSize: 13,
                    }}
                  >
                    <AlertTriangle size={16} aria-hidden="true" />
                    <span>
                      Peringatan Tinjauan ({preview.readiness.warnings.length}) — Wajib Konfirmasi Guru
                    </span>
                  </div>
                  {preview.readiness.warnings.map((wrn) => (
                    <div
                      key={wrn.id}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 7,
                        background: '#ffffff',
                        border: '1px solid #fde68a',
                        fontSize: 12,
                        color: '#78350f',
                      }}
                    >
                      <div style={{ fontWeight: 700 }}>{wrn.title}</div>
                      <div style={{ marginTop: 2 }}>{wrn.message}</div>
                      <div style={{ marginTop: 2, color: '#92400e', fontSize: 11.5 }}>
                        Implikasi: {wrn.implication}
                      </div>
                    </div>
                  ))}

                  {!preview.readiness.isFinalized && preview.readiness.canFinalize && (
                    <div
                      style={{
                        marginTop: 4,
                        padding: '10px 12px',
                        borderRadius: 8,
                        border: '1px solid #f59e0b',
                        background: '#ffffff',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <label
                        style={{
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: 8,
                          fontSize: 12.5,
                          fontWeight: 600,
                          color: '#172033',
                          cursor: 'pointer',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={warningsAcknowledged}
                          onChange={(e) => setWarningsAcknowledged(e.target.checked)}
                          style={{ marginTop: 2 }}
                        />
                        <span>
                          Saya memahami seluruh catatan peringatan di atas dan tetap menyetujui
                          finalisasi nilai siswa ini.
                        </span>
                      </label>
                      <input
                        type="text"
                        className="form-input"
                        value={acknowledgmentNote}
                        onChange={(e) => setAcknowledgmentNote(e.target.value)}
                        placeholder="Catatan konfirmasi guru (opsional)..."
                        style={{ fontSize: 12, padding: '6px 10px' }}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Selected Assessments Breakdown */}
              <div>
                <h3 style={{ fontSize: 13, fontWeight: 700, color: '#172033', margin: '0 0 8px' }}>
                  Rincian Penilaian Terkait ({preview.assessments.length})
                </h3>
                <div className="ws-table-wrap">
                  <table className="ws-table">
                    <thead>
                      <tr>
                        <th style={{ textAlign: 'left' }}>Penilaian</th>
                        <th style={{ textAlign: 'left' }}>Sumber</th>
                        <th style={{ textAlign: 'left' }}>Status</th>
                        <th style={{ textAlign: 'right' }}>Skor Asli</th>
                        <th style={{ textAlign: 'right' }}>Skala 100</th>
                        <th style={{ textAlign: 'left' }}>Keterangan</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.assessments.length === 0 ? (
                        <tr>
                          <td colSpan={6} style={{ textAlign: 'center', color: '#64748b' }}>
                            Belum ada penilaian aktif pada konteks ini.
                          </td>
                        </tr>
                      ) : (
                        preview.assessments.map((row) => (
                          <tr key={row.assessmentId}>
                            <td style={{ fontWeight: 600 }}>{row.assessmentTitle}</td>
                            <td style={{ fontSize: 12 }}>
                              {row.sourceType
                                ? formatSourceLabel(
                                    row.sourceType,
                                    row.granularity as never
                                  )
                                : '—'}
                            </td>
                            <td style={{ fontSize: 12 }}>
                              {row.scoreStatus === 'missing'
                                ? 'Belum diisi'
                                : formatScoreStatusLabel(row.scoreStatus)}
                            </td>
                            <td className="tabular-nums" style={{ textAlign: 'right' }}>
                              {row.rawScore !== null && row.maxScore !== null
                                ? `${row.rawScore} / ${row.maxScore}`
                                : '—'}
                            </td>
                            <td className="tabular-nums" style={{ textAlign: 'right', fontWeight: 600 }}>
                              {row.normalizedScore !== null
                                ? row.normalizedScore.toFixed(1)
                                : '—'}
                            </td>
                            <td style={{ fontSize: 11.5, color: '#475569' }}>
                              {row.inclusionReason}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Calculation Diagnostics */}
              {preview.calculationDiagnostics.length > 0 && (
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 9,
                    border: '1px solid #e2e8f0',
                    background: '#f8fafc',
                    fontSize: 12,
                  }}
                >
                  <strong style={{ color: '#172033' }}>
                    Diagnostik Perhitungan ({preview.calculationDiagnostics.length}):
                  </strong>
                  <ul style={{ margin: '6px 0 0', paddingLeft: 18, color: '#475569' }}>
                    {preview.calculationDiagnostics.map((d, idx) => {
                      const fd = formatDiagnosticForTeacher(d);
                      return (
                        <li key={`${d.code}_${idx}`}>
                          <strong>{fd.title}:</strong> {fd.explanation}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </>
          )}

          {/* MODE: REOPEN */}
          {mode === 'reopen' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 9,
                  border: '1px solid #fde68a',
                  background: '#fffbeb',
                  color: '#78350f',
                  fontSize: 12.5,
                  lineHeight: 1.55,
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 9,
                }}
              >
                <Info size={16} color="#b45309" style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
                <div>
                  <strong>Konsekuensi Pembukaan Kembali Finalisasi:</strong> Membuka kembali status{' '}
                  <strong>Final</strong> memungkinkan guru yang berwenang memperbaiki skor penilaian
                  manual atau mengimpor pembaruan nilai untuk <strong>{student?.nama}</strong>.
                  Seluruh skor sebelumnya, riwayat remedial/reassessment, serta catatan audit
                  finalisasi terdahulu <strong>tidak akan dihapus</strong>.
                </div>
              </div>

              <div>
                <label
                  htmlFor="reopen-finalization-reason"
                  style={{
                    display: 'block',
                    fontSize: 12.5,
                    fontWeight: 700,
                    color: '#172033',
                    marginBottom: 6,
                  }}
                >
                  Alasan Pembukaan Kembali Finalisasi (Wajib diisi) *
                </label>
                <textarea
                  id="reopen-finalization-reason"
                  rows={3}
                  className="form-input"
                  value={reopenReason}
                  onChange={(e) => setReopenReason(e.target.value)}
                  placeholder="Contoh: Koreksi nilai Sumatif Tengah Semester setelah verifikasi lembar jawaban susulan."
                  style={{ fontSize: 13, width: '100%', padding: '8px 10px' }}
                />
                <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 4 }}>
                  Alasan ini akan dicatat permanen pada riwayat audit nilai siswa.
                </div>
              </div>
            </div>
          )}

          {/* MODE: HISTORY */}
          {mode === 'history' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {historyItems.length === 0 ? (
                <div
                  style={{
                    padding: '18px 14px',
                    borderRadius: 9,
                    border: '1px solid #e2e8f0',
                    background: '#f8fafc',
                    color: '#475569',
                    fontSize: 13,
                    textAlign: 'center',
                  }}
                >
                  Belum ada catatan riwayat finalisasi atau pembukaan kembali untuk{' '}
                  <strong>{student?.nama || siswaId}</strong>.
                </div>
              ) : (
                historyItems.map((ev) => {
                  const meta = formatHistoryActionBadge(ev.action);
                  return (
                    <div
                      key={ev.id}
                      style={{
                        padding: '11px 14px',
                        borderRadius: 9,
                        border: '1px solid #e2e8f0',
                        background: '#ffffff',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          flexWrap: 'wrap',
                        }}
                      >
                        <span
                          style={{
                            fontSize: 11.5,
                            fontWeight: 700,
                            padding: '2px 8px',
                            borderRadius: 5,
                            background: meta.bg,
                            color: meta.fg,
                            border: `1px solid ${meta.border}`,
                          }}
                        >
                          {meta.label}
                        </span>
                        <span
                          style={{
                            fontSize: 11.5,
                            color: '#64748b',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          <Clock size={12} aria-hidden="true" />
                          <span>{ev.at}</span>
                        </span>
                      </div>

                      <div style={{ fontSize: 12.5, color: '#172033', fontWeight: 600 }}>
                        {ev.summary}
                      </div>

                      <div style={{ fontSize: 11.5, color: '#475569', display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                        <span>Pelaku: <strong>{ev.actor}</strong></span>
                        {typeof ev.subjectFinalScore === 'number' && (
                          <span>
                            Nilai Akhir: <strong>{ev.subjectFinalScore}</strong> ({ev.predikatKKTP})
                          </span>
                        )}
                        {ev.tpSummary && (
                          <span>
                            TP Tercapai: <strong>{ev.tpSummary.achievedCount}/{ev.tpSummary.totalTpCount}</strong>
                          </span>
                        )}
                      </div>

                      {ev.reason && (
                        <div style={{ fontSize: 12, color: '#334155', background: '#f8fafc', padding: '6px 9px', borderRadius: 6 }}>
                          <strong>Alasan / Catatan:</strong> {ev.reason}
                        </div>
                      )}

                      {ev.acknowledgedWarnings && ev.acknowledgedWarnings.length > 0 && (
                        <div style={{ fontSize: 11.5, color: '#92400e' }}>
                          Peringatan yang disetujui guru: {ev.acknowledgedWarnings.join(', ')}
                        </div>
                      )}

                      {ev.fingerprint && (
                        <div style={{ fontSize: 11, color: '#64748b', fontFamily: 'ui-monospace, monospace' }}>
                          Fingerprint: {ev.fingerprint}
                          {ev.previousFinalizationEventId
                            ? ` · Referensi finalisasi sebelumnya: ${ev.previousFinalizationEventId}`
                            : ''}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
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
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {onOpenCalculationBreakdown && (
              <button
                type="button"
                onClick={() => onOpenCalculationBreakdown(siswaId)}
                className="btn btn-sm btn-outline"
              >
                <Eye size={13} aria-hidden="true" />
                <span>Rincian Perhitungan Lengkap</span>
              </button>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="btn btn-sm btn-outline"
            >
              <span>Tutup</span>
            </button>

            {mode === 'preview' && preview && (
              preview.readiness.isFinalized ? (
                onSwitchMode && (
                  <button
                    type="button"
                    onClick={() => onSwitchMode('reopen')}
                    className="btn btn-sm btn-outline"
                  >
                    <Unlock size={13} aria-hidden="true" />
                    <span>Buka Kembali Finalisasi</span>
                  </button>
                )
              ) : (
                <button
                  type="button"
                  disabled={!canSubmitFinalize}
                  onClick={handleConfirmFinalize}
                  className="btn btn-sm btn-primary"
                >
                  <Lock size={13} aria-hidden="true" />
                  <span>{isSubmitting ? 'Memfinalisasi...' : 'Finalisasi Nilai'}</span>
                </button>
              )
            )}

            {mode === 'reopen' && (
              <button
                type="button"
                disabled={isSubmitting || reopenReason.trim().length < 3}
                onClick={handleConfirmReopen}
                className="btn btn-sm btn-primary"
              >
                <CheckCircle2 size={13} aria-hidden="true" />
                <span>
                  {isSubmitting ? 'Membuka Kembali...' : 'Buka Kembali Finalisasi'}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
