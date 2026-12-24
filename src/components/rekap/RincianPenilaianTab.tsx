import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardEdit,
  Clock,
  Edit3,
  FileSpreadsheet,
  Lock,
  Plus,
  Trash2,
} from 'lucide-react';
import type { GradeAssessmentDefinition, GradeRecapRecord } from '../../types/gradeRecapLedger';
import {
  deleteManualAssessmentDefinition,
  formatCategoryLabel,
  formatScoreStatusLabel,
  formatSourceLabel,
  type RekapNilaiContextSnapshot,
} from '../../utils/gradeRecapService';

interface RincianPenilaianTabProps {
  snapshot: RekapNilaiContextSnapshot;
  highlightedAssessmentId?: string | null;
  onAddManualAssessment: () => void;
  onEditManualAssessment: (assessment: GradeAssessmentDefinition) => void;
  onOpenScoreEntry: (assessment: GradeAssessmentDefinition) => void;
  onOpenExcelImport?: (assessmentId?: string) => void;
  onDeleted: (message: string) => void;
  onError: (message: string) => void;
}

export const RincianPenilaianTab: React.FC<RincianPenilaianTabProps> = ({
  snapshot,
  highlightedAssessmentId = null,
  onAddManualAssessment,
  onEditManualAssessment,
  onOpenScoreEntry,
  onOpenExcelImport,
  onDeleted,
  onError,
}) => {
  const [expandedAssessmentIds, setExpandedAssessmentIds] = useState<ReadonlySet<string>>(() =>
    highlightedAssessmentId ? new Set([highlightedAssessmentId]) : new Set()
  );
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const visibleAssessments = useMemo(
    () =>
      snapshot.ledger.assessments.filter((a) => {
        if (a.archived) return false;
        if (a.originType !== 'legacy_projected') return true;
        return snapshot.ledger.records.some((r) => r.assessmentId === a.id);
      }),
    [snapshot.ledger]
  );

  const studentNameById = useMemo(() => {
    const map = new Map<string, string>();
    snapshot.activeStudents.forEach((s) => map.set(s.id, s.nama));
    snapshot.archivedStudents.forEach((s) => map.set(s.id, `${s.nama} (Arsip)`));
    return map;
  }, [snapshot.activeStudents, snapshot.archivedStudents]);

  const tpKodeById = useMemo(() => {
    const map = new Map<string, string>();
    snapshot.tpList.forEach((t) => map.set((t.id || t.kode || '').trim(), t.kode));
    return map;
  }, [snapshot.tpList]);

  const recordsByAssessmentId = useMemo(() => {
    const map = new Map<string, GradeRecapRecord[]>();
    for (const r of snapshot.ledger.records) {
      const list = map.get(r.assessmentId) || [];
      list.push(r);
      map.set(r.assessmentId, list);
    }
    return map;
  }, [snapshot.ledger.records]);

  const toggleExpanded = (id: string) => {
    setExpandedAssessmentIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleConfirmDelete = (assess: GradeAssessmentDefinition) => {
    const res = deleteManualAssessmentDefinition({
      profile: snapshot.profile,
      kelasHarian: snapshot.kelasHarian,
      tpList: snapshot.tpList,
      assessmentId: assess.id,
    });
    setConfirmDeleteId(null);
    if (!res.ok) {
      onError(res.message);
      return;
    }
    onDeleted(res.message);
  };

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
        <div style={{ fontSize: 13, color: '#475569' }}>
          Menampilkan <strong>{visibleAssessments.length}</strong> daftar penilaian pada konteks
          aktif. Nilai dari modul otomatis AsesMerdeka bersifat read-only.
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {onOpenExcelImport && (
            <button
              type="button"
              onClick={() => onOpenExcelImport()}
              className="btn btn-sm btn-outline"
            >
              <FileSpreadsheet size={14} aria-hidden="true" />
              <span>Impor dari Excel</span>
            </button>
          )}
          <button
            type="button"
            onClick={onAddManualAssessment}
            className="btn btn-sm btn-primary"
          >
            <Plus size={14} aria-hidden="true" />
            <span>Tambah Penilaian</span>
          </button>
        </div>
      </div>

      {visibleAssessments.length === 0 ? (
        <div
          style={{
            padding: '24px 16px',
            border: '1px dashed #cbd5e1',
            borderRadius: 10,
            textAlign: 'center',
            color: '#64748b',
            fontSize: 13,
          }}
        >
          Belum ada penilaian tercatat pada kelas dan semester ini. Klik{' '}
          <strong>+ Tambah Penilaian</strong> untuk membuat penilaian manual baru.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {visibleAssessments.map((assess) => {
            const recs = recordsByAssessmentId.get(assess.id) || [];
            const scoredCount = recs.filter((r) => r.scoreStatus === 'scored').length;
            const absentCount = recs.filter((r) => r.scoreStatus === 'absent').length;
            const exemptCount = recs.filter((r) => r.scoreStatus === 'exempt').length;
            const notAssessedCount = recs.filter((r) => r.scoreStatus === 'not_assessed').length;
            const isManual = assess.originType === 'manual_defined';
            const isExcel = assess.originType === 'excel_column';
            const hasExcelRecords = recs.some((r) => r.sourceType === 'excel_import');
            const isExpanded =
              expandedAssessmentIds.has(assess.id) || highlightedAssessmentId === assess.id;
            const uniqueSources = Array.from(new Set(recs.map((r) => r.sourceType)));
            const hasMixedSourceWarning = uniqueSources.length > 1;

            return (
              <div
                key={assess.id}
                style={{
                  border:
                    highlightedAssessmentId === assess.id
                      ? '1.5px solid #2563eb'
                      : '1px solid #e2e8f0',
                  borderRadius: 10,
                  background: '#ffffff',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    padding: '12px 14px',
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: 12,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ flex: '1 1 300px', minWidth: 0 }}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => toggleExpanded(assess.id)}
                        aria-expanded={isExpanded}
                        style={{
                          background: 'none',
                          border: 'none',
                          padding: 0,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          fontSize: 14.5,
                          fontWeight: 700,
                          color: '#172033',
                          textAlign: 'left',
                        }}
                      >
                        {isExpanded ? (
                          <ChevronDown size={16} aria-hidden="true" />
                        ) : (
                          <ChevronRight size={16} aria-hidden="true" />
                        )}
                        <span>{assess.title}</span>
                      </button>

                      <span
                        className={`badge ${
                          isManual
                            ? 'badge-indigo'
                            : isExcel
                            ? 'badge-emerald'
                            : ''
                        }`}
                        style={
                          !isManual && !isExcel
                            ? {
                                background: '#f1f5f9',
                                color: '#334155',
                                border: '1px solid #cbd5e1',
                              }
                            : undefined
                        }
                      >
                        {isManual
                          ? 'Input manual'
                          : isExcel
                          ? 'Impor Excel'
                          : 'Nilai otomatis'}
                      </span>

                      {isManual && hasExcelRecords && (
                        <span className="badge badge-emerald">Ada Nilai Impor Excel</span>
                      )}

                      <span
                        className="badge"
                        style={{
                          background: '#f8fafc',
                          color: '#475569',
                          border: '1px solid #e2e8f0',
                        }}
                      >
                        {formatCategoryLabel(assess.category)}
                      </span>

                      {assess.contributesToFinalGrade === false && (
                        <span className="badge badge-amber">Khusus Capaian TP</span>
                      )}
                    </div>

                    {assess.description && (
                      <div style={{ fontSize: 12.5, color: '#475569', marginTop: 4 }}>
                        {assess.description}
                      </div>
                    )}

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px 14px',
                        flexWrap: 'wrap',
                        marginTop: 6,
                        fontSize: 12,
                        color: '#64748b',
                      }}
                    >
                      <span>Tanggal: {assess.assessmentDate || '—'}</span>
                      <span className="tabular-nums">
                        Skor maks: <strong>{assess.defaultMaxScore}</strong>
                      </span>
                      <span className="tabular-nums">
                        Bobot:{' '}
                        <strong>
                          {assess.weight !== undefined ? assess.weight : 'Setara / default 1'}
                        </strong>
                      </span>
                      <span className="tabular-nums">
                        Catatan: <strong>{recs.length}</strong> ({scoredCount} dinilai
                        {notAssessedCount > 0 ? `, ${notAssessedCount} kosong` : ''}
                        {absentCount > 0 ? `, ${absentCount} absen` : ''}
                        {exemptCount > 0 ? `, ${exemptCount} exempt` : ''})
                      </span>
                    </div>

                    {assess.tpIds.length > 0 && (
                      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 6 }}>
                        {assess.tpIds.map((tpId) => (
                          <span
                            key={tpId}
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              padding: '1px 6px',
                              borderRadius: 5,
                              background: '#f1f5f9',
                              color: '#334155',
                              border: '1px solid #e2e8f0',
                            }}
                          >
                            {tpKodeById.get(tpId) || tpId}
                          </span>
                        ))}
                      </div>
                    )}

                    {hasMixedSourceWarning && (
                      <div
                        style={{
                          marginTop: 6,
                          fontSize: 11.5,
                          color: '#b45309',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                        }}
                      >
                        <AlertTriangle size={13} aria-hidden="true" />
                        <span>
                          Penilaian ini memiliki catatan dari lebih dari satu sumber nilai (
                          {uniqueSources.join(', ')}).
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Action Controls */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    {(isManual || isExcel) && onOpenExcelImport && (
                      <button
                        type="button"
                        onClick={() => onOpenExcelImport(assess.id)}
                        className="btn btn-sm btn-outline"
                      >
                        <FileSpreadsheet size={13} aria-hidden="true" />
                        <span>Impor Excel</span>
                      </button>
                    )}
                    {isManual ? (
                      <>
                        <button
                          type="button"
                          onClick={() => onOpenScoreEntry(assess)}
                          className="btn btn-sm btn-primary"
                        >
                          <ClipboardEdit size={13} aria-hidden="true" />
                          <span>Input / Edit Nilai</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onEditManualAssessment(assess)}
                          className="btn btn-sm btn-outline"
                        >
                          <Edit3 size={13} aria-hidden="true" />
                          <span>Ubah Penilaian</span>
                        </button>
                        {confirmDeleteId === assess.id ? (
                          <div style={{ display: 'inline-flex', gap: 5, alignItems: 'center' }}>
                            <button
                              type="button"
                              onClick={() => handleConfirmDelete(assess)}
                              className="btn btn-sm btn-outline"
                              style={{ color: '#b91c1c', borderColor: '#fecaca' }}
                            >
                              Konfirmasi Hapus
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="btn btn-sm btn-ghost"
                            >
                              Batal
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(assess.id)}
                            aria-label={`Hapus penilaian ${assess.title}`}
                            className="btn btn-sm btn-outline"
                            style={{ color: '#dc2626', borderColor: '#fecaca' }}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                          </button>
                        )}
                      </>
                    ) : (
                      <span
                        style={{
                          fontSize: 11.5,
                          color: '#64748b',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          padding: '5px 9px',
                          background: '#f8fafc',
                          borderRadius: 7,
                          border: '1px solid #e2e8f0',
                        }}
                      >
                        <Lock size={12} aria-hidden="true" />
                        <span>Read-only</span>
                      </span>
                    )}
                  </div>
                </div>

                {isExpanded && (
                  <div
                    style={{
                      borderTop: '1px solid #e2e8f0',
                      padding: '12px 14px',
                      background: '#f8fafc',
                    }}
                  >
                    {recs.length === 0 ? (
                      <div style={{ fontSize: 12.5, color: '#64748b' }}>
                        Belum ada nilai siswa yang tercatat pada penilaian ini.
                      </div>
                    ) : (
                      <div className="ws-table-wrap">
                        <table className="ws-table">
                          <thead>
                            <tr>
                              <th style={{ textAlign: 'left' }}>Siswa</th>
                              <th style={{ textAlign: 'left' }}>Sumber</th>
                              <th style={{ textAlign: 'right' }}>Skor Mentah</th>
                              <th style={{ textAlign: 'left' }}>Status</th>
                              <th style={{ textAlign: 'left' }}>Peran Percobaan</th>
                              <th style={{ textAlign: 'left' }}>Catatan</th>
                            </tr>
                          </thead>
                          <tbody>
                            {recs.map((rec) => (
                              <tr key={rec.id}>
                                <td style={{ fontWeight: 600 }}>
                                  {studentNameById.get(rec.siswaId) || rec.siswaId}
                                </td>
                                <td style={{ fontSize: 12, color: '#475569' }}>
                                  {formatSourceLabel(rec.sourceType, rec.recordGranularity)}
                                </td>
                                <td className="tabular-nums" style={{ textAlign: 'right', fontWeight: 600 }}>
                                  {rec.rawScore !== null
                                    ? `${rec.rawScore} / ${rec.maxScore}`
                                    : '—'}
                                </td>
                                <td style={{ fontSize: 12 }}>
                                  {formatScoreStatusLabel(rec.scoreStatus)}
                                </td>
                                <td style={{ fontSize: 12, color: '#475569' }}>
                                  {rec.attemptRole === 'reassessment'
                                    ? `Reassessment #${rec.attemptNumber}`
                                    : `Awal #${rec.attemptNumber}`}
                                </td>
                                <td style={{ fontSize: 12, color: '#64748b' }}>
                                  {rec.notes || '—'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Riwayat Batch Impor Excel (Section 14) */}
      {snapshot.ledger.importBatches.length > 0 && (
        <section
          aria-label="Riwayat Impor Excel"
          style={{
            marginTop: 6,
            border: '1px solid #e2e8f0',
            borderRadius: 10,
            background: '#ffffff',
            padding: '13px 15px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              marginBottom: 10,
              flexWrap: 'wrap',
            }}
          >
            <h3
              style={{
                fontSize: 13.5,
                fontWeight: 700,
                color: '#172033',
                margin: 0,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <Clock size={15} color="#047857" aria-hidden="true" />
              <span>Riwayat Impor Excel ({snapshot.ledger.importBatches.length})</span>
            </h3>
            <span style={{ fontSize: 11.5, color: '#64748b' }}>
              Hanya menyimpan ringkasan metadata batch (berkas biner Excel tidak disimpan).
            </span>
          </div>

          <div className="ws-table-wrap">
            <table className="ws-table">
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', minWidth: 165 }}>Berkas</th>
                  <th style={{ textAlign: 'left', minWidth: 150 }}>Penilaian</th>
                  <th style={{ textAlign: 'left', minWidth: 145 }}>Waktu Impor</th>
                  <th style={{ textAlign: 'right', width: 95 }}>Diterima</th>
                  <th style={{ textAlign: 'right', width: 85 }}>Dilewati</th>
                  <th style={{ textAlign: 'right', width: 80 }}>Konflik</th>
                  <th style={{ textAlign: 'left', width: 130 }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {[...snapshot.ledger.importBatches]
                  .slice()
                  .reverse()
                  .map((batch) => (
                    <tr key={batch.id}>
                      <td>
                        <div style={{ fontWeight: 600, color: '#172033' }}>{batch.fileName}</div>
                        <div style={{ fontSize: 11, color: '#64748b' }}>
                          <code>{batch.id}</code>
                        </div>
                      </td>
                      <td style={{ fontSize: 12.5, color: '#334155' }}>
                        {batch.assessmentTitle || batch.assessmentId || '—'}
                      </td>
                      <td className="tabular-nums" style={{ fontSize: 12, color: '#475569' }}>
                        {batch.importedAt}
                      </td>
                      <td className="tabular-nums" style={{ textAlign: 'right', fontWeight: 700, color: '#047857' }}>
                        {batch.acceptedRows} / {batch.totalRows}
                        {typeof batch.replacedRows === 'number' && batch.replacedRows > 0 && (
                          <div style={{ fontSize: 10.5, fontWeight: 500, color: '#64748b' }}>
                            ({batch.replacedRows} diperbarui)
                          </div>
                        )}
                      </td>
                      <td className="tabular-nums" style={{ textAlign: 'right', color: '#475569' }}>
                        {batch.skippedRows}
                      </td>
                      <td className="tabular-nums" style={{ textAlign: 'right', color: batch.conflictRows > 0 ? '#b45309' : '#64748b' }}>
                        {batch.conflictRows}
                      </td>
                      <td>
                        <span
                          className="badge badge-emerald"
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                        >
                          <CheckCircle2 size={11} aria-hidden="true" />
                          <span>
                            {batch.status === 'completed_with_skips'
                              ? 'Selesai (Sebagian Dilewati)'
                              : batch.status === 'duplicate_noop'
                              ? 'Duplikat Idempoten'
                              : 'Selesai'}
                          </span>
                        </span>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
};
