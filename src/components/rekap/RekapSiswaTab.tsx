import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Eye,
  Lock,
  RefreshCw,
  Search,
} from 'lucide-react';
import type { GradeAssessmentDefinition } from '../../types/gradeRecapLedger';
import type { AssessmentCalculationBreakdownItem } from '../../types/gradeCalculation';
import type { RekapNilaiContextSnapshot } from '../../utils/gradeRecapService';
import { isNilaiItemFinalized } from '../../utils/gradeFinalizationGuard';

interface RekapSiswaTabProps {
  snapshot: RekapNilaiContextSnapshot;
  onInspectStudent: (siswaId: string) => void;
  onOpenScoreEntryForAssessment: (assessmentId: string) => void;
}

function getShortSourceBadge(originType: GradeAssessmentDefinition['originType']): {
  label: string;
  bg: string;
  fg: string;
} {
  if (originType === 'manual_defined') {
    return { label: 'Manual', bg: '#eff6ff', fg: '#1d4ed8' };
  }
  if (originType === 'excel_column') {
    return { label: 'Impor Excel', bg: '#f0fdf4', fg: '#15803d' };
  }
  return { label: 'Otomatis', bg: '#f1f5f9', fg: '#475569' };
}

function renderStatusBadge(status: string) {
  switch (status) {
    case 'complete':
      return { label: 'Lengkap', bg: '#ecfdf5', fg: '#047857', border: '#a7f3d0' };
    case 'partial':
      return { label: 'Sebagian', bg: '#fffbeb', fg: '#b45309', border: '#fde68a' };
    case 'invalid_configuration':
      return { label: 'Perlu Cek Bobot/Komponen', bg: '#fef2f2', fg: '#b91c1c', border: '#fecaca' };
    case 'invalid_data':
    case 'invalid_context':
      return { label: 'Data Bermasalah', bg: '#fef2f2', fg: '#b91c1c', border: '#fecaca' };
    case 'insufficient_data':
    default:
      return { label: 'Belum Mencukupi', bg: '#f8fafc', fg: '#475569', border: '#cbd5e1' };
  }
}

export const RekapSiswaTab: React.FC<RekapSiswaTabProps> = ({
  snapshot,
  onInspectStudent,
  onOpenScoreEntryForAssessment,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [compactSummaryMode, setCompactSummaryMode] = useState(false);

  const visibleAssessments = useMemo(
    () =>
      snapshot.ledger.assessments.filter((a) => {
        if (a.archived) return false;
        if (a.originType !== 'legacy_projected') return true;
        return snapshot.ledger.records.some((r) => r.assessmentId === a.id);
      }),
    [snapshot.ledger]
  );

  const filteredStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return snapshot.activeStudents;
    return snapshot.activeStudents.filter(
      (s) =>
        s.nama.toLowerCase().includes(q) ||
        (s.nis || '').toLowerCase().includes(q) ||
        (s.nisn || '').toLowerCase().includes(q)
    );
  }, [snapshot.activeStudents, searchQuery]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ position: 'relative', flex: '1 1 240px', maxWidth: 340 }}>
          <Search
            size={15}
            color="#64748b"
            style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)' }}
            aria-hidden="true"
          />
          <input
            type="text"
            aria-label="Cari siswa berdasarkan nama atau NIS"
            className="form-input"
            placeholder="Cari nama atau NIS siswa..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ paddingLeft: 32, paddingTop: 7, paddingBottom: 7, fontSize: 13 }}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {visibleAssessments.length > 5 && (
            <button
              type="button"
              className="btn btn-sm btn-outline"
              style={{ fontSize: 12 }}
              onClick={() => setCompactSummaryMode((v) => !v)}
            >
              {compactSummaryMode
                ? `Tampilkan Semua Kolom (${visibleAssessments.length})`
                : 'Tampilan Ringkasan Padat'}
            </button>
          )}
          <span style={{ fontSize: 12, color: '#64748b' }}>
            Menampilkan {filteredStudents.length} dari {snapshot.activeStudents.length} siswa aktif
          </span>
        </div>
      </div>

      <div className="ws-table-wrap">
        <table className="ws-table">
          <thead>
            <tr>
              <th style={{ width: 44, textAlign: 'center' }}>No</th>
              <th style={{ minWidth: 190, textAlign: 'left' }}>Nama Siswa</th>
              <th style={{ width: 105, textAlign: 'left' }}>NIS / NISN</th>

              {compactSummaryMode ? (
                <th style={{ minWidth: 180, textAlign: 'left' }}>Ringkasan Penilaian</th>
              ) : (
                visibleAssessments.map((assess) => {
                  const recsForAssess = snapshot.ledger.records.filter(
                    (r) => r.assessmentId === assess.id
                  );
                  const hasExcel = recsForAssess.some((r) => r.sourceType === 'excel_import');
                  const hasManual = recsForAssess.some((r) => r.sourceType === 'manual');
                  const srcBadge =
                    assess.originType === 'manual_defined' && hasExcel && !hasManual
                      ? { label: 'Impor Excel', bg: '#f0fdf4', fg: '#15803d' }
                      : assess.originType === 'manual_defined' && hasExcel && hasManual
                      ? { label: 'Manual + Excel', bg: '#eff6ff', fg: '#1d4ed8' }
                      : getShortSourceBadge(assess.originType);
                  return (
                    <th
                      key={assess.id}
                      style={{ minWidth: 132, textAlign: 'center', verticalAlign: 'top' }}
                    >
                      <div style={{ fontWeight: 700, color: '#172033', whiteSpace: 'normal' }}>
                        {assess.title}
                      </div>
                      <div
                        style={{
                          marginTop: 4,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 4,
                          flexWrap: 'wrap',
                        }}
                      >
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 600,
                            padding: '1px 5px',
                            borderRadius: 4,
                            background: srcBadge.bg,
                            color: srcBadge.fg,
                          }}
                        >
                          {srcBadge.label}
                        </span>
                        <span style={{ fontSize: 10.5, color: '#64748b', fontWeight: 500 }}>
                          Maks {assess.defaultMaxScore}
                          {assess.weight !== undefined ? ` · B${assess.weight}` : ''}
                        </span>
                        {assess.originType === 'manual_defined' && (
                          <button
                            type="button"
                            onClick={() => onOpenScoreEntryForAssessment(assess.id)}
                            style={{
                              background: 'none',
                              border: 'none',
                              padding: 0,
                              fontSize: 10.5,
                              color: '#2563eb',
                              fontWeight: 600,
                              cursor: 'pointer',
                              textDecoration: 'underline',
                            }}
                          >
                            Input
                          </button>
                        )}
                      </div>
                    </th>
                  );
                })
              )}

              <th style={{ width: 112, textAlign: 'center' }}>Nilai Akhir</th>
              <th style={{ width: 150, textAlign: 'left' }}>Status Kelengkapan</th>
              <th style={{ width: 90, textAlign: 'center' }}>Detail</th>
            </tr>
          </thead>
          <tbody>
            {filteredStudents.map((stu, idx) => {
              const sg = snapshot.subjectGrades.resultsByStudentId[stu.id];
              const isFinal = isNilaiItemFinalized(snapshot.nilaiByStudentId[stu.id]);
              const statusMeta = renderStatusBadge(sg?.status || 'insufficient_data');
              const breakdownByAssess = new Map<string, AssessmentCalculationBreakdownItem>();
              (sg?.breakdown || []).forEach((b) => breakdownByAssess.set(b.assessmentId, b));

              return (
                <tr key={stu.id}>
                  <td className="tabular-nums" style={{ textAlign: 'center', color: '#64748b' }}>
                    {idx + 1}
                  </td>
                  <td>
                    <div style={{ fontWeight: 600, color: '#172033' }}>{stu.nama}</div>
                    {isFinal && (
                      <div
                        style={{
                          fontSize: 11,
                          color: '#b45309',
                          fontWeight: 600,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 3,
                        }}
                      >
                        <Lock size={11} aria-hidden="true" />
                        <span>Final · Terkunci</span>
                      </div>
                    )}
                  </td>
                  <td className="tabular-nums" style={{ fontSize: 12, color: '#475569' }}>
                    <div>{stu.nis || '—'}</div>
                    {stu.nisn && (
                      <div style={{ fontSize: 11, color: '#94a3b8' }}>NISN {stu.nisn}</div>
                    )}
                  </td>

                  {compactSummaryMode ? (
                    <td style={{ fontSize: 12, color: '#334155' }}>
                      {sg ? (
                        <span>
                          <strong>{sg.includedAssessmentCount}</strong> dihitung ·{' '}
                          {sg.missingAssessmentCount} kosong · {sg.absentAssessmentCount} absen ·{' '}
                          {sg.exemptAssessmentCount} exempt
                        </span>
                      ) : (
                        <span style={{ color: '#94a3b8' }}>—</span>
                      )}
                    </td>
                  ) : (
                    visibleAssessments.map((assess) => {
                      const bItem = breakdownByAssess.get(assess.id);
                      if (!bItem) {
                        return (
                          <td
                            key={assess.id}
                            className="tabular-nums"
                            style={{ textAlign: 'center', color: '#94a3b8' }}
                          >
                            —
                          </td>
                        );
                      }

                      if (bItem.inclusionStatus === 'excluded_duplicate_legacy_summary') {
                        return (
                          <td
                            key={assess.id}
                            style={{ textAlign: 'center' }}
                            title={bItem.exclusionReason || undefined}
                          >
                            <span style={{ fontSize: 11, color: '#64748b', fontStyle: 'italic' }}>
                              Terwakili bukti
                            </span>
                          </td>
                        );
                      }

                      if (bItem.inclusionStatus === 'excluded_absent') {
                        return (
                          <td key={assess.id} style={{ textAlign: 'center' }}>
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 600,
                                padding: '2px 6px',
                                borderRadius: 5,
                                background: '#fffbeb',
                                color: '#b45309',
                                border: '1px solid #fde68a',
                              }}
                            >
                              Tidak Mengikuti
                            </span>
                          </td>
                        );
                      }

                      if (bItem.inclusionStatus === 'excluded_exempt') {
                        return (
                          <td key={assess.id} style={{ textAlign: 'center' }}>
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 600,
                                padding: '2px 6px',
                                borderRadius: 5,
                                background: '#f8fafc',
                                color: '#475569',
                                border: '1px solid #cbd5e1',
                              }}
                            >
                              Dikecualikan
                            </span>
                          </td>
                        );
                      }

                      if (bItem.inclusionStatus === 'excluded_not_assessed') {
                        return (
                          <td key={assess.id} style={{ textAlign: 'center' }}>
                            <span style={{ fontSize: 11, color: '#94a3b8' }}>Belum Dinilai</span>
                          </td>
                        );
                      }

                      if (!bItem.included && bItem.inclusionStatus !== 'excluded_non_final_grade') {
                        return (
                          <td
                            key={assess.id}
                            style={{ textAlign: 'center' }}
                            title={bItem.exclusionReason || undefined}
                          >
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 600,
                                color: '#b91c1c',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 3,
                              }}
                            >
                              <AlertCircle size={12} aria-hidden="true" />
                              Periksa
                            </span>
                          </td>
                        );
                      }

                      const dispNorm =
                        bItem.normalizedScore !== null
                          ? Number(bItem.normalizedScore.toFixed(1))
                          : '—';

                      return (
                        <td
                          key={assess.id}
                          className="tabular-nums"
                          style={{ textAlign: 'center' }}
                          title={bItem.exclusionReason || undefined}
                        >
                          <div style={{ fontWeight: 600, color: '#172033' }}>{dispNorm}</div>
                          {bItem.rawScore !== null &&
                            bItem.maxScore !== null &&
                            bItem.maxScore !== 100 && (
                              <div style={{ fontSize: 10.5, color: '#64748b' }}>
                                ({bItem.rawScore}/{bItem.maxScore})
                              </div>
                            )}
                          {bItem.inclusionStatus === 'included_legacy_fallback' && (
                            <div style={{ fontSize: 10, color: '#2563eb' }}>Ringkasan</div>
                          )}
                          {bItem.inclusionStatus === 'excluded_non_final_grade' && (
                            <div style={{ fontSize: 10, color: '#64748b' }}>Khusus TP</div>
                          )}
                          {bItem.sourceType === 'excel_import' && (
                            <div style={{ fontSize: 10, color: '#047857', fontWeight: 600 }}>
                              Excel
                            </div>
                          )}
                          {bItem.reassessmentResolution?.reassessmentSelected && (
                            <div
                              style={{
                                fontSize: 10,
                                color: '#047857',
                                fontWeight: 600,
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 2,
                              }}
                            >
                              <RefreshCw size={10} aria-hidden="true" />
                              Reassess
                            </div>
                          )}
                        </td>
                      );
                    })
                  )}

                  <td className="tabular-nums" style={{ textAlign: 'center' }}>
                    {sg && sg.finalScore !== null ? (
                      <div>
                        <span style={{ fontSize: 14, fontWeight: 800, color: '#172033' }}>
                          {sg.finalScore}
                        </span>
                        <div style={{ fontSize: 10.5, color: '#64748b' }}>{sg.predikatKKTP}</div>
                      </div>
                    ) : (
                      <span style={{ fontSize: 14, fontWeight: 600, color: '#94a3b8' }}>—</span>
                    )}
                  </td>

                  <td>
                    <span
                      style={{
                        display: 'inline-flex',
                        padding: '2px 7px',
                        borderRadius: 6,
                        fontSize: 11.5,
                        fontWeight: 600,
                        background: statusMeta.bg,
                        color: statusMeta.fg,
                        border: `1px solid ${statusMeta.border}`,
                      }}
                    >
                      {statusMeta.label}
                    </span>
                  </td>

                  <td style={{ textAlign: 'center' }}>
                    <button
                      type="button"
                      onClick={() => onInspectStudent(stu.id)}
                      className="btn btn-sm btn-outline"
                      style={{ fontSize: 11.5, padding: '4px 8px' }}
                    >
                      <Eye size={13} aria-hidden="true" />
                      <span>Rincian</span>
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
