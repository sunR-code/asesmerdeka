import React, { useEffect } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Info,
  Layers,
  Lock,
  RefreshCw,
  X,
} from 'lucide-react';
import type { SiswaItem } from '../../types/kelasHarian';
import type {
  AssessmentCalculationBreakdownItem,
  StudentAllTPAchievementsResult,
  SubjectGradeCalculationResult,
} from '../../types/gradeCalculation';
import type { CustomTPItem } from '../../utils/schoolProfileStorage';
import {
  formatCategoryLabel,
  formatDiagnosticForTeacher,
  formatSourceLabel,
  formatWeightingModeLabel,
} from '../../utils/gradeRecapService';

interface StudentCalculationBreakdownModalProps {
  isOpen: boolean;
  student: SiswaItem | null;
  isFinalized: boolean;
  subjectResult: SubjectGradeCalculationResult | null;
  tpAchievementsResult: StudentAllTPAchievementsResult | null;
  tpList: readonly CustomTPItem[];
  onClose: () => void;
}

function formatInclusionBadge(item: AssessmentCalculationBreakdownItem): {
  label: string;
  bg: string;
  fg: string;
  border: string;
} {
  if (item.inclusionStatus === 'included') {
    return { label: 'Masuk Perhitungan', bg: '#ecfdf5', fg: '#047857', border: '#a7f3d0' };
  }
  if (item.inclusionStatus === 'included_legacy_fallback') {
    return { label: 'Fallback Ringkasan', bg: '#eff6ff', fg: '#1d4ed8', border: '#bfdbfe' };
  }
  if (item.inclusionStatus === 'excluded_duplicate_legacy_summary') {
    return { label: 'Dikecualikan (Duplikat)', bg: '#f8fafc', fg: '#475569', border: '#cbd5e1' };
  }
  if (item.inclusionStatus === 'excluded_non_final_grade') {
    return { label: 'Khusus Capaian TP', bg: '#f8fafc', fg: '#475569', border: '#cbd5e1' };
  }
  if (item.inclusionStatus === 'excluded_absent') {
    return { label: 'Tidak Mengikuti', bg: '#fffbeb', fg: '#b45309', border: '#fde68a' };
  }
  if (item.inclusionStatus === 'excluded_exempt') {
    return { label: 'Dikecualikan', bg: '#f8fafc', fg: '#475569', border: '#cbd5e1' };
  }
  if (item.inclusionStatus === 'excluded_not_assessed') {
    return { label: 'Belum Dinilai', bg: '#f8fafc', fg: '#64748b', border: '#e2e8f0' };
  }
  return { label: 'Ditolak / Bermasalah', bg: '#fef2f2', fg: '#b91c1c', border: '#fecaca' };
}

export const StudentCalculationBreakdownModal: React.FC<
  StudentCalculationBreakdownModalProps
> = ({
  isOpen,
  student,
  isFinalized,
  subjectResult,
  tpAchievementsResult,
  tpList,
  onClose,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen || !student || !subjectResult) return null;

  const tpKodeById = new Map<string, string>();
  tpList.forEach((t) => tpKodeById.set((t.id || t.kode || '').trim(), t.kode));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="student-breakdown-modal-title"
      className="modal-overlay"
      onClick={onClose}
    >
      <div
        className="modal-content"
        style={{
          maxWidth: 920,
          maxHeight: '92vh',
          display: 'flex',
          flexDirection: 'column',
          padding: 0,
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid #e2e8f0',
            background: '#f8fafc',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div>
            <h2
              id="student-breakdown-modal-title"
              style={{
                fontSize: 16,
                fontWeight: 700,
                color: '#172033',
                margin: 0,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <span>Rincian Perhitungan Nilai — {student.nama}</span>
              {isFinalized && (
                <span className="badge badge-amber" style={{ fontSize: 11 }}>
                  <Lock size={11} aria-hidden="true" />
                  Rapor Final
                </span>
              )}
            </h2>
            <p style={{ fontSize: 12.5, color: '#64748b', margin: '3px 0 0' }}>
              NIS {student.nis || '-'} · Mode pembobotan:{' '}
              <strong>{formatWeightingModeLabel(subjectResult.weightingMode)}</strong> · Total
              bobot aktif:{' '}
              <strong className="tabular-nums">{subjectResult.appliedTotalWeight}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup rincian perhitungan siswa"
            className="btn btn-sm btn-ghost"
            style={{ padding: 6 }}
          >
            <X size={17} aria-hidden="true" />
          </button>
        </div>

        <div
          style={{
            padding: '16px 20px',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          {/* Top Summary Strip */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: 10,
            }}
          >
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 9,
                border: '1px solid #bfdbfe',
                background: '#eff6ff',
              }}
            >
              <div style={{ fontSize: 11.5, color: '#1d4ed8', fontWeight: 600 }}>
                Nilai Akhir Konsolidasi
              </div>
              <div
                className="tabular-nums"
                style={{ fontSize: 22, fontWeight: 800, color: '#172033', marginTop: 2 }}
              >
                {subjectResult.finalScore !== null ? subjectResult.finalScore : '—'}
              </div>
              <div style={{ fontSize: 11.5, color: '#475569' }}>
                Predikat: <strong>{subjectResult.predikatKKTP}</strong> (KKTP &ge;{' '}
                {subjectResult.kktpThreshold})
              </div>
            </div>

            <div
              style={{
                padding: '10px 12px',
                borderRadius: 9,
                border: '1px solid #e2e8f0',
                background: '#ffffff',
              }}
            >
              <div style={{ fontSize: 11.5, color: '#64748b', fontWeight: 600 }}>
                Komponen Penilaian
              </div>
              <div
                className="tabular-nums"
                style={{ fontSize: 18, fontWeight: 700, color: '#172033', marginTop: 2 }}
              >
                {subjectResult.includedAssessmentCount} dihitung
              </div>
              <div style={{ fontSize: 11.5, color: '#64748b' }}>
                {subjectResult.excludedAssessmentCount} dikecualikan ·{' '}
                {subjectResult.missingAssessmentCount} kosong ·{' '}
                {subjectResult.absentAssessmentCount} absen ·{' '}
                {subjectResult.exemptAssessmentCount} exempt
              </div>
            </div>
          </div>

          {/* Subject Breakdown Table */}
          <div>
            <h3
              style={{
                fontSize: 13.5,
                fontWeight: 700,
                color: '#172033',
                margin: '0 0 8px',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <Layers size={15} color="#2563eb" aria-hidden="true" />
              <span>Rincian Penilaian Pembentuk Nilai Akhir</span>
            </h3>
            {subjectResult.breakdown.length === 0 ? (
              <div
                style={{
                  padding: '14px',
                  border: '1px dashed #cbd5e1',
                  borderRadius: 8,
                  fontSize: 12.5,
                  color: '#64748b',
                }}
              >
                Belum ada catatan penilaian untuk siswa ini pada konteks aktif.
              </div>
            ) : (
              <div className="ws-table-wrap">
                <table className="ws-table">
                  <thead>
                    <tr>
                      <th style={{ textAlign: 'left', minWidth: 165 }}>Penilaian &amp; Sumber</th>
                      <th style={{ textAlign: 'left', minWidth: 110 }}>TP Terkait</th>
                      <th style={{ textAlign: 'right', width: 92 }}>Skor Mentah</th>
                      <th style={{ textAlign: 'right', width: 96 }}>Skor (0–100)</th>
                      <th style={{ textAlign: 'right', width: 78 }}>Bobot</th>
                      <th style={{ textAlign: 'left', minWidth: 165 }}>Kontribusi &amp; Keterangan</th>
                    </tr>
                  </thead>
                  <tbody>
                    {subjectResult.breakdown.map((item) => {
                      const badge = formatInclusionBadge(item);
                      const reassess = item.reassessmentResolution;
                      return (
                        <tr key={`${item.assessmentId}::${item.selectedSourceRecordId || 'none'}`}>
                          <td>
                            <div style={{ fontWeight: 600, color: '#172033' }}>
                              {item.assessmentTitle}
                            </div>
                            <div style={{ fontSize: 11.5, color: '#64748b' }}>
                              {formatCategoryLabel(item.category)} ·{' '}
                              {formatSourceLabel(item.sourceType, item.granularity)}
                            </div>
                            {reassess?.reassessmentSelected && reassess.originalRecord && (
                              <div
                                style={{
                                  marginTop: 4,
                                  fontSize: 11.5,
                                  color: '#1d4ed8',
                                  background: '#eff6ff',
                                  border: '1px solid #bfdbfe',
                                  borderRadius: 6,
                                  padding: '3px 7px',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 5,
                                }}
                              >
                                <RefreshCw size={11} aria-hidden="true" />
                                <span>
                                  Awal: {reassess.originalRecord.rawScore ?? '—'} &rarr; Dipilih
                                  reassessment #{reassess.selectedRecord?.attemptNumber}:{' '}
                                  {reassess.selectedRawScore ?? '—'}
                                </span>
                              </div>
                            )}
                          </td>
                          <td>
                            {item.tpIds.length === 0 ? (
                              <span style={{ fontSize: 11.5, color: '#94a3b8' }}>Umum mapel</span>
                            ) : (
                              <span style={{ fontSize: 12, color: '#334155' }}>
                                {item.tpIds.map((id) => tpKodeById.get(id) || id).join(', ')}
                              </span>
                            )}
                          </td>
                          <td className="tabular-nums" style={{ textAlign: 'right' }}>
                            {item.rawScore !== null && item.maxScore !== null
                              ? `${item.rawScore} / ${item.maxScore}`
                              : '—'}
                          </td>
                          <td className="tabular-nums" style={{ textAlign: 'right', fontWeight: 600 }}>
                            {item.normalizedScore !== null
                              ? Number(item.normalizedScore.toFixed(2))
                              : '—'}
                          </td>
                          <td className="tabular-nums" style={{ textAlign: 'right' }}>
                            {item.appliedWeight !== null ? item.appliedWeight : item.configuredWeight ?? '—'}
                          </td>
                          <td>
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                padding: '2px 7px',
                                borderRadius: 6,
                                fontSize: 11.5,
                                fontWeight: 600,
                                background: badge.bg,
                                color: badge.fg,
                                border: `1px solid ${badge.border}`,
                              }}
                            >
                              {badge.label}
                            </span>
                            {item.exclusionReason && (
                              <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 3 }}>
                                {item.exclusionReason}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Independent TP Achievement summary */}
          {tpAchievementsResult && tpAchievementsResult.tpResults.length > 0 && (
            <div>
              <h3 style={{ fontSize: 13.5, fontWeight: 700, color: '#172033', margin: '0 0 8px' }}>
                Capaian Independen per Tujuan Pembelajaran (TP)
              </h3>
              <div className="ws-table-wrap">
                <table className="ws-table">
                  <thead>
                    <tr>
                      <th style={{ textAlign: 'left', width: 90 }}>Kode TP</th>
                      <th style={{ textAlign: 'left' }}>Deskripsi TP</th>
                      <th style={{ textAlign: 'right', width: 85 }}>Bukti</th>
                      <th style={{ textAlign: 'right', width: 90 }}>Skor TP</th>
                      <th style={{ textAlign: 'right', width: 75 }}>KKTP</th>
                      <th style={{ textAlign: 'left', width: 145 }}>Status Capaian</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tpAchievementsResult.tpResults.map((tpRes) => (
                      <tr key={tpRes.tpId}>
                        <td style={{ fontWeight: 700 }}>{tpRes.tpKode || tpRes.tpId}</td>
                        <td style={{ fontSize: 12, color: '#475569' }}>
                          {tpRes.tpDescription || '—'}
                        </td>
                        <td className="tabular-nums" style={{ textAlign: 'right' }}>
                          {tpRes.evidenceCount}
                        </td>
                        <td className="tabular-nums" style={{ textAlign: 'right', fontWeight: 700 }}>
                          {tpRes.achievementScore !== null ? tpRes.achievementScore : '—'}
                        </td>
                        <td className="tabular-nums" style={{ textAlign: 'right', color: '#64748b' }}>
                          &ge; {tpRes.kktp.threshold}
                        </td>
                        <td>
                          <span
                            style={{
                              fontSize: 11.5,
                              fontWeight: 600,
                              color:
                                tpRes.masteryStatus === 'Tercapai'
                                  ? '#047857'
                                  : tpRes.masteryStatus === 'Perlu Bimbingan'
                                  ? '#b91c1c'
                                  : '#64748b',
                            }}
                          >
                            {tpRes.masteryStatus}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Friendly Diagnostics */}
          {subjectResult.diagnostics.length > 0 && (
            <div>
              <h3 style={{ fontSize: 13.5, fontWeight: 700, color: '#172033', margin: '0 0 8px' }}>
                Catatan &amp; Diagnostik Perhitungan
              </h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {subjectResult.diagnostics.map((diag, idx) => {
                  const friendly = formatDiagnosticForTeacher(diag);
                  const isErr = diag.severity === 'error';
                  const isWarn = diag.severity === 'warning';
                  return (
                    <div
                      key={`${diag.code}_${idx}`}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        border: `1px solid ${
                          isErr ? '#fecaca' : isWarn ? '#fde68a' : '#e2e8f0'
                        }`,
                        background: isErr ? '#fef2f2' : isWarn ? '#fffbeb' : '#f8fafc',
                        fontSize: 12,
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 8,
                      }}
                    >
                      {isErr || isWarn ? (
                        <AlertCircle
                          size={15}
                          color={isErr ? '#dc2626' : '#d97706'}
                          style={{ flexShrink: 0, marginTop: 1 }}
                          aria-hidden="true"
                        />
                      ) : diag.code === 'REASSESSMENT_SELECTED' ? (
                        <CheckCircle2
                          size={15}
                          color="#059669"
                          style={{ flexShrink: 0, marginTop: 1 }}
                          aria-hidden="true"
                        />
                      ) : (
                        <Info
                          size={15}
                          color="#2563eb"
                          style={{ flexShrink: 0, marginTop: 1 }}
                          aria-hidden="true"
                        />
                      )}
                      <div style={{ flex: 1 }}>
                        <div style={{ fontWeight: 700, color: '#172033' }}>
                          {friendly.title}{' '}
                          <code
                            style={{
                              fontSize: 10.5,
                              fontWeight: 500,
                              color: '#64748b',
                              marginLeft: 4,
                            }}
                          >
                            [{diag.code}]
                          </code>
                        </div>
                        <div style={{ color: '#475569', marginTop: 2 }}>{friendly.explanation}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div
          style={{
            padding: '12px 20px',
            borderTop: '1px solid #e2e8f0',
            background: '#f8fafc',
            display: 'flex',
            justifyContent: 'flex-end',
          }}
        >
          <button type="button" onClick={onClose} className="btn btn-sm btn-primary">
            Tutup Rincian
          </button>
        </div>
      </div>
    </div>
  );
};
