import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Eye,
  FileCheck2,
  History,
  Info,
  Lock,
  ShieldAlert,
  Target,
  Unlock,
  Users,
} from 'lucide-react';
import type {
  CompletenessIssueCategory,
  CompletenessStudentIssueGroup,
  RekapNilaiContextSnapshot,
} from '../../utils/gradeRecapService';
import {
  evaluateClassCompletenessAndReadiness,
  getClassContextStatusLabel,
  getStudentStatusBadgeStyle,
  type ClassCompletenessAndReadinessReport,
  type StudentCompletenessIssue,
  type StudentFinalizationReadiness,
} from '../../utils/gradeFinalizationService';

export type KelengkapanStudentFilter =
  | 'all'
  | 'incomplete'
  | 'ready'
  | 'finalized'
  | 'needs_attention';

interface KelengkapanTabProps {
  snapshot: RekapNilaiContextSnapshot;
  finalizationReport?: ClassCompletenessAndReadinessReport;
  onInspectStudent: (siswaId: string) => void;
  onOpenStudentTpInspection: (siswaId: string) => void;
  onFocusAssessment: (assessmentId: string) => void;
  onOpenFinalizationPreview?: (siswaId: string) => void;
  onOpenReopenFinalization?: (siswaId: string) => void;
  onOpenFinalizationHistory?: (siswaId: string) => void;
}

const ISSUE_CATEGORY_META: Record<
  CompletenessIssueCategory,
  { label: string; bg: string; fg: string; border: string }
> = {
  no_eligible_scores: {
    label: 'Belum Ada Nilai Valid',
    bg: '#fef2f2',
    fg: '#b91c1c',
    border: '#fecaca',
  },
  missing_score: {
    label: 'Nilai Kosong',
    bg: '#fffbeb',
    fg: '#b45309',
    border: '#fde68a',
  },
  absent: {
    label: 'Tidak Mengikuti',
    bg: '#fff7ed',
    fg: '#c2410c',
    border: '#fed7aa',
  },
  exempt: {
    label: 'Dikecualikan',
    bg: '#f8fafc',
    fg: '#475569',
    border: '#cbd5e1',
  },
  incomplete_tp_link: {
    label: 'Relasi TP Belum Lengkap',
    bg: '#fffbeb',
    fg: '#92400e',
    border: '#fde68a',
  },
  invalid_score: {
    label: 'Skor Tidak Valid',
    bg: '#fef2f2',
    fg: '#b91c1c',
    border: '#fecaca',
  },
  invalid_config: {
    label: 'Konfigurasi Bermasalah',
    bg: '#fef2f2',
    fg: '#b91c1c',
    border: '#fecaca',
  },
  weight_warning: {
    label: 'Peringatan Bobot',
    bg: '#eff6ff',
    fg: '#1d4ed8',
    border: '#bfdbfe',
  },
  missing_tp_evidence: {
    label: 'Bukti TP Kosong',
    bg: '#f8fafc',
    fg: '#475569',
    border: '#cbd5e1',
  },
};

function filterStudentsReadiness(
  students: readonly StudentFinalizationReadiness[],
  filter: KelengkapanStudentFilter
): readonly StudentFinalizationReadiness[] {
  switch (filter) {
    case 'incomplete':
      return students.filter(
        (s) => s.status === 'belum_lengkap' || s.status === 'belum_ada_data'
      );
    case 'ready':
      return students.filter((s) => s.status === 'siap_diperiksa');
    case 'finalized':
      return students.filter((s) => s.status === 'final');
    case 'needs_attention':
      return students.filter(
        (s) =>
          !s.isFinalized &&
          (s.blockers.length > 0 || s.warnings.length > 0 || s.status !== 'siap_diperiksa')
      );
    case 'all':
    default:
      return students;
  }
}

export const KelengkapanTab: React.FC<KelengkapanTabProps> = ({
  snapshot,
  finalizationReport,
  onInspectStudent,
  onOpenStudentTpInspection,
  onFocusAssessment,
  onOpenFinalizationPreview,
  onOpenReopenFinalization,
  onOpenFinalizationHistory,
}) => {
  const [groupMode, setGroupMode] = useState<'student' | 'assessment'>('student');
  const [studentFilter, setStudentFilter] = useState<KelengkapanStudentFilter>('all');
  const { counts, byStudent, byAssessment } = snapshot.completeness;

  const report = useMemo(
    () => finalizationReport ?? evaluateClassCompletenessAndReadiness(snapshot),
    [finalizationReport, snapshot]
  );

  const diagnosticByStudentId = useMemo(() => {
    const map = new Map<string, CompletenessStudentIssueGroup>();
    for (const item of byStudent) {
      map.set(item.siswaId, item);
    }
    return map;
  }, [byStudent]);

  const filteredStudents = useMemo(
    () => filterStudentsReadiness(report.students, studentFilter),
    [report.students, studentFilter]
  );

  const handleNavigateIssue = (
    siswaId: string,
    issue: StudentCompletenessIssue
  ) => {
    if (issue.assessmentId) {
      onFocusAssessment(issue.assessmentId);
      return;
    }
    if (issue.navigableTarget === 'tp') {
      onOpenStudentTpInspection(siswaId);
      return;
    }
    onInspectStudent(siswaId);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Guidance Banner */}
      <div
        style={{
          padding: '10px 12px',
          borderRadius: 9,
          border: '1px solid #bfdbfe',
          background: '#eff6ff',
          fontSize: 12.5,
          color: '#1e3a8a',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: '1 1 320px' }}>
          <Info size={15} color="#2563eb" style={{ flexShrink: 0 }} aria-hidden="true" />
          <span>
            Finalisasi nilai dilakukan <strong>per siswa</strong> setelah lolos pemeriksaan masalah
            pemblokir dan konfirmasi peringatan tinjauan. Nilai akhir yang sudah{' '}
            <strong>Final</strong> dikunci otomatis dari pengubahan manual, impor Excel, dan
            penimpaan sinkronisasi.
          </span>
        </div>
        <span
          className="badge badge-slate"
          style={{ fontSize: 11.5, background: '#ffffff', border: '1px solid #93c5fd', color: '#1e40af' }}
        >
          Status Konteks: {getClassContextStatusLabel(report.contextStatus)}
        </span>
      </div>

      {/* RN-05 Readiness & Finalization Summary Cards (no fake completeness %) */}
      <div
        aria-label="Ringkasan kelengkapan dan finalisasi siswa"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))',
          gap: 8,
        }}
      >
        {[
          { label: 'Total Siswa', count: report.totalStudents, fg: '#172033', bg: '#ffffff', border: '#e2e8f0' },
          { label: 'Belum Ada Data', count: report.noDataCount, fg: '#475569', bg: '#f8fafc', border: '#cbd5e1' },
          { label: 'Belum Lengkap', count: report.incompleteCount, fg: report.incompleteCount > 0 ? '#b45309' : '#475569', bg: report.incompleteCount > 0 ? '#fffbeb' : '#ffffff', border: report.incompleteCount > 0 ? '#fde68a' : '#e2e8f0' },
          { label: 'Siap Diperiksa', count: report.readyForReviewCount, fg: '#1d4ed8', bg: '#eff6ff', border: '#bfdbfe' },
          { label: 'Final', count: report.finalizedCount, fg: '#047857', bg: '#ecfdf5', border: '#a7f3d0' },
          { label: 'Masalah Pemblokir', count: report.totalBlockerCount, fg: report.totalBlockerCount > 0 ? '#b91c1c' : '#475569', bg: report.totalBlockerCount > 0 ? '#fef2f2' : '#ffffff', border: report.totalBlockerCount > 0 ? '#fecaca' : '#e2e8f0' },
          { label: 'Peringatan Tinjauan', count: report.totalWarningCount, fg: report.totalWarningCount > 0 ? '#b45309' : '#475569', bg: report.totalWarningCount > 0 ? '#fffbeb' : '#ffffff', border: report.totalWarningCount > 0 ? '#fde68a' : '#e2e8f0' },
        ].map((card) => (
          <div
            key={card.label}
            style={{
              padding: '9px 11px',
              borderRadius: 8,
              border: `1px solid ${card.border}`,
              background: card.bg,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
              fontSize: 12,
            }}
          >
            <span style={{ color: '#475569', fontWeight: 600 }}>{card.label}</span>
            <strong className="tabular-nums" style={{ color: card.fg, fontSize: 15 }}>
              {card.count}
            </strong>
          </div>
        ))}
      </div>

      {/* Diagnostic breakdown chips (preserved granular detail) */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
          gap: 8,
        }}
      >
        {[
          { label: 'Tanpa nilai valid', count: counts.studentsWithoutEligibleScores, warn: counts.studentsWithoutEligibleScores > 0 },
          { label: 'Penilaian kosong', count: counts.missingScoreCount, warn: counts.missingScoreCount > 0 },
          { label: 'Tidak mengikuti / absen', count: counts.absentCount, warn: counts.absentCount > 0 },
          { label: 'Dikecualikan (exempt)', count: counts.exemptCount, warn: false },
          { label: 'Asesmen tanpa TP', count: counts.incompleteTpLinkCount, warn: counts.incompleteTpLinkCount > 0 },
          { label: 'Skor tidak valid', count: counts.invalidScoreCount, warn: counts.invalidScoreCount > 0 },
          { label: 'Konfigurasi / bobot', count: counts.invalidConfigCount + counts.weightWarningCount, warn: counts.invalidConfigCount + counts.weightWarningCount > 0 },
          { label: 'TP belum punya bukti', count: counts.missingTpEvidenceCount, warn: counts.missingTpEvidenceCount > 0 },
        ].map((item) => (
          <div
            key={item.label}
            style={{
              padding: '7px 11px',
              borderRadius: 8,
              border: `1px solid ${item.warn ? '#fde68a' : '#e2e8f0'}`,
              background: item.warn ? '#fffbeb' : '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              fontSize: 11.5,
            }}
          >
            <span style={{ color: '#475569', fontWeight: 500 }}>{item.label}</span>
            <strong
              className="tabular-nums"
              style={{ color: item.warn ? '#b45309' : '#172033', fontSize: 13.5 }}
            >
              {item.count}
            </strong>
          </div>
        ))}
      </div>

      {/* Context-level orphan / cross-context issues */}
      {report.contextIssues.length > 0 && (
        <div
          role="alert"
          style={{
            padding: '10px 12px',
            borderRadius: 9,
            border: '1px solid #fecaca',
            background: '#fef2f2',
            color: '#991b1b',
            fontSize: 12,
          }}
        >
          <strong>Peringatan Integritas Konteks ({report.contextIssues.length}):</strong>
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {report.contextIssues.map((iss) => (
              <li key={iss.id}>
                <strong>{iss.title}:</strong> {iss.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Grouping toggle + Student filters */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div role="group" aria-label="Pengelompokan kelengkapan" style={{ display: 'inline-flex', gap: 6 }}>
          <button
            type="button"
            aria-pressed={groupMode === 'student'}
            onClick={() => setGroupMode('student')}
            className={`btn btn-sm ${groupMode === 'student' ? 'btn-primary' : 'btn-outline'}`}
          >
            <Users size={13} aria-hidden="true" />
            <span>Per Siswa ({report.students.length})</span>
          </button>
          <button
            type="button"
            aria-pressed={groupMode === 'assessment'}
            onClick={() => setGroupMode('assessment')}
            className={`btn btn-sm ${groupMode === 'assessment' ? 'btn-primary' : 'btn-outline'}`}
          >
            <ClipboardList size={13} aria-hidden="true" />
            <span>Per Penilaian ({byAssessment.length})</span>
          </button>
        </div>

        {groupMode === 'student' && (
          <div role="group" aria-label="Filter status finalisasi siswa" style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            {[
              { id: 'all' as const, label: `Semua (${report.students.length})` },
              { id: 'incomplete' as const, label: `Belum lengkap (${report.incompleteCount + report.noDataCount})` },
              { id: 'ready' as const, label: `Siap diperiksa (${report.readyForReviewCount})` },
              { id: 'finalized' as const, label: `Final (${report.finalizedCount})` },
              { id: 'needs_attention' as const, label: `Perlu perhatian (${report.needsAttentionCount})` },
            ].map((pill) => {
              const active = studentFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStudentFilter(pill.id)}
                  className={`btn btn-sm ${active ? 'btn-primary' : 'btn-outline'}`}
                  style={{ fontSize: 11.5 }}
                >
                  <span>{pill.label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {groupMode === 'student' ? (
        filteredStudents.length === 0 ? (
          <div
            style={{
              padding: '20px 14px',
              borderRadius: 10,
              border: '1px solid #e2e8f0',
              background: '#f8fafc',
              color: '#475569',
              fontSize: 13,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <CheckCircle2 size={16} aria-hidden="true" />
            <span>
              {report.students.length === 0
                ? 'Belum ada siswa aktif pada konteks kelas ini.'
                : 'Tidak ada siswa yang sesuai dengan filter status yang dipilih.'}
            </span>
          </div>
        ) : (
          <div className="ws-table-wrap">
            <table className="ws-table">
              <thead>
                <tr>
                  <th style={{ minWidth: 195, textAlign: 'left' }}>Siswa</th>
                  <th style={{ width: 110, textAlign: 'center' }}>Nilai Mapel</th>
                  <th style={{ minWidth: 130, textAlign: 'left' }}>Kelengkapan TP</th>
                  <th style={{ minWidth: 205, textAlign: 'left' }}>Masalah Pemblokir</th>
                  <th style={{ minWidth: 215, textAlign: 'left' }}>Peringatan Tinjauan</th>
                  <th style={{ width: 130, textAlign: 'left' }}>Status Finalisasi</th>
                  <th style={{ minWidth: 210, textAlign: 'left' }}>Aksi</th>
                </tr>
              </thead>
              <tbody>
                {filteredStudents.map((st) => {
                  const statusBadge = getStudentStatusBadgeStyle(st.status);
                  const legacyDiag = diagnosticByStudentId.get(st.siswaId);
                  return (
                    <tr key={st.siswaId}>
                      <td>
                        <div style={{ fontWeight: 700, color: '#172033' }}>{st.nama}</div>
                        <div style={{ fontSize: 11.5, color: '#64748b' }}>
                          NIS {st.nis || '-'}
                          {st.nisn ? ` · NISN ${st.nisn}` : ''}
                        </div>
                        {legacyDiag && legacyDiag.issueTypes.length > 0 && (
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                            {legacyDiag.issueTypes.map((t) => {
                              const m = ISSUE_CATEGORY_META[t];
                              return (
                                <span
                                  key={t}
                                  style={{
                                    fontSize: 10.5,
                                    fontWeight: 600,
                                    padding: '1px 6px',
                                    borderRadius: 4,
                                    background: m.bg,
                                    color: m.fg,
                                    border: `1px solid ${m.border}`,
                                  }}
                                >
                                  {m.label}
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </td>

                      <td style={{ textAlign: 'center' }}>
                        <div
                          className="tabular-nums"
                          style={{
                            fontWeight: 800,
                            fontSize: 15,
                            color: st.subjectFinalScore !== null ? '#172033' : '#94a3b8',
                          }}
                        >
                          {st.subjectFinalScore !== null ? st.subjectFinalScore : '—'}
                        </div>
                        <div style={{ fontSize: 11, color: '#475569' }}>{st.predikatKKTP}</div>
                      </td>

                      <td style={{ fontSize: 12 }}>
                        {st.tpSummary.totalTpCount === 0 ? (
                          <span style={{ color: '#64748b' }}>Belum ada daftar TP</span>
                        ) : (
                          <div>
                            <div className="tabular-nums" style={{ fontWeight: 600, color: '#172033' }}>
                              {st.tpSummary.achievedCount} / {st.tpSummary.totalTpCount} Tercapai
                            </div>
                            {st.tpSummary.insufficientCount > 0 && (
                              <div style={{ fontSize: 11, color: '#b45309' }}>
                                {st.tpSummary.insufficientCount} TP kurang bukti
                              </div>
                            )}
                          </div>
                        )}
                      </td>

                      <td>
                        {st.blockers.length === 0 ? (
                          <span style={{ fontSize: 12, color: '#047857', fontWeight: 600 }}>
                            Tidak ada pemblokir
                          </span>
                        ) : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            {st.blockers.map((blk) => (
                              <button
                                key={blk.id}
                                type="button"
                                onClick={() => handleNavigateIssue(st.siswaId, blk)}
                                title={blk.implication}
                                style={{
                                  textAlign: 'left',
                                  background: '#fef2f2',
                                  border: '1px solid #fecaca',
                                  color: '#b91c1c',
                                  borderRadius: 6,
                                  padding: '4px 7px',
                                  fontSize: 11.5,
                                  cursor: 'pointer',
                                  display: 'flex',
                                  alignItems: 'flex-start',
                                  gap: 5,
                                }}
                              >
                                <ShieldAlert
                                  size={13}
                                  style={{ flexShrink: 0, marginTop: 1 }}
                                  aria-hidden="true"
                                />
                                <span>{blk.title}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </td>

                      <td>
                        {st.warnings.length === 0 ? (
                          <span style={{ fontSize: 12, color: '#64748b' }}>
                            Tidak ada peringatan
                          </span>
                        ) : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            {st.warnings.map((wrn) => (
                              <div
                                key={wrn.id}
                                style={{
                                  background: '#fffbeb',
                                  border: '1px solid #fde68a',
                                  color: '#92400e',
                                  borderRadius: 6,
                                  padding: '4px 7px',
                                  fontSize: 11.5,
                                  display: 'flex',
                                  alignItems: 'flex-start',
                                  gap: 5,
                                }}
                              >
                                <AlertTriangle
                                  size={12}
                                  style={{ flexShrink: 0, marginTop: 2 }}
                                  aria-hidden="true"
                                />
                                <div>
                                  <div style={{ fontWeight: 600 }}>{wrn.title}</div>
                                  <div style={{ fontSize: 10.5, color: '#78350f' }}>
                                    {wrn.implication}
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </td>

                      <td>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            fontSize: 11.5,
                            fontWeight: 700,
                            padding: '3px 8px',
                            borderRadius: 6,
                            background: statusBadge.bg,
                            color: statusBadge.fg,
                            border: `1px solid ${statusBadge.border}`,
                          }}
                        >
                          {st.isFinalized && <Lock size={11} aria-hidden="true" />}
                          <span>{statusBadge.label}</span>
                        </span>
                        {st.finalizedAt && (
                          <div style={{ fontSize: 10.5, color: '#64748b', marginTop: 3 }}>
                            {st.finalizedAt.slice(0, 10)}
                          </div>
                        )}
                      </td>

                      <td>
                        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            onClick={() => onInspectStudent(st.siswaId)}
                            className="btn btn-sm btn-outline"
                            style={{ fontSize: 11.5 }}
                          >
                            <Eye size={12} aria-hidden="true" />
                            <span>Tinjau</span>
                          </button>

                          {!st.isFinalized && onOpenFinalizationPreview && (
                            <button
                              type="button"
                              onClick={() => onOpenFinalizationPreview(st.siswaId)}
                              className={`btn btn-sm ${
                                st.canFinalize ? 'btn-primary' : 'btn-outline'
                              }`}
                              style={{ fontSize: 11.5 }}
                            >
                              <FileCheck2 size={12} aria-hidden="true" />
                              <span>Finalisasi Nilai</span>
                            </button>
                          )}

                          {st.isFinalized && onOpenReopenFinalization && (
                            <button
                              type="button"
                              onClick={() => onOpenReopenFinalization(st.siswaId)}
                              className="btn btn-sm btn-outline"
                              style={{ fontSize: 11.5 }}
                            >
                              <Unlock size={12} aria-hidden="true" />
                              <span>Buka Kembali Finalisasi</span>
                            </button>
                          )}

                          {onOpenFinalizationHistory && (
                            <button
                              type="button"
                              onClick={() => onOpenFinalizationHistory(st.siswaId)}
                              className="btn btn-sm btn-outline"
                              style={{ fontSize: 11.5 }}
                            >
                              <History size={12} aria-hidden="true" />
                              <span>Riwayat</span>
                            </button>
                          )}

                          {legacyDiag?.issueTypes.includes('missing_tp_evidence') && (
                            <button
                              type="button"
                              onClick={() => onOpenStudentTpInspection(st.siswaId)}
                              className="btn btn-sm btn-outline"
                              style={{ fontSize: 11.5 }}
                            >
                              <Target size={12} aria-hidden="true" />
                              <span>Cek TP</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : byAssessment.length === 0 ? (
        <div
          style={{
            padding: '20px 14px',
            borderRadius: 10,
            border: '1px solid #a7f3d0',
            background: '#ecfdf5',
            color: '#047857',
            fontSize: 13,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <CheckCircle2 size={16} aria-hidden="true" />
          <span>Tidak ditemukan masalah kelengkapan atau konfigurasi pada penilaian aktif.</span>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {byAssessment.map((item) => (
            <div
              key={item.assessmentId}
              style={{
                border: '1px solid #e2e8f0',
                borderRadius: 9,
                background: '#ffffff',
                padding: '11px 14px',
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: 10,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ flex: '1 1 280px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                  <AlertCircle size={15} color="#d97706" aria-hidden="true" />
                  <strong style={{ fontSize: 13.5, color: '#172033' }}>
                    {item.assessmentTitle}
                  </strong>
                  {item.affectedStudentCount > 0 && (
                    <span className="tabular-nums" style={{ fontSize: 12, color: '#64748b' }}>
                      ({item.affectedStudentCount} siswa terdampak)
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 6 }}>
                  {item.issueTypes.map((t) => {
                    const m = ISSUE_CATEGORY_META[t];
                    return (
                      <span
                        key={t}
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          padding: '2px 7px',
                          borderRadius: 5,
                          background: m.bg,
                          color: m.fg,
                          border: `1px solid ${m.border}`,
                        }}
                      >
                        {m.label}
                      </span>
                    );
                  })}
                </div>
                <ul
                  style={{
                    margin: '6px 0 0',
                    paddingLeft: 16,
                    fontSize: 12,
                    color: '#475569',
                  }}
                >
                  {item.summaryMessages.map((msg, i) => (
                    <li key={i}>{msg}</li>
                  ))}
                </ul>
              </div>

              <button
                type="button"
                onClick={() => onFocusAssessment(item.assessmentId)}
                className="btn btn-sm btn-outline"
              >
                <span>Buka Penilaian</span>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
