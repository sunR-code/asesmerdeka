import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ClipboardEdit,
  Eye,
  Lock,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import type {
  GradeAssessmentDefinition,
  GradeRecapLedgerV2,
  GradeRecapRecord,
  GradeScoreStatus,
} from '../../types/gradeRecapLedger';
import type {
  KelasHarianData,
  NilaiSiswaItem,
  SiswaItem,
} from '../../types/kelasHarian';
import type { CustomTPItem, SchoolProfile } from '../../utils/schoolProfileStorage';
import { isNilaiItemFinalized } from '../../utils/gradeFinalizationGuard';
import {
  formatCategoryLabel,
  formatScoreStatusLabel,
  formatSourceLabel,
  previewManualScoreBatchCalculation,
  saveManualScoreBatch,
  type ManualScoreRowDraft,
} from '../../utils/gradeRecapService';

interface ManualScoreEntryModalProps {
  isOpen: boolean;
  schoolProfile: SchoolProfile;
  kelasHarian: KelasHarianData | null;
  tpList: readonly CustomTPItem[];
  ledger: GradeRecapLedgerV2;
  assessment: GradeAssessmentDefinition | null;
  students: readonly SiswaItem[];
  nilaiByStudentId: Readonly<Record<string, NilaiSiswaItem>>;
  onSaved: (message: string) => void;
  onClose: () => void;
}

interface RowFormState extends ManualScoreRowDraft {
  readonly touched: boolean;
  readonly existingSourceType?: GradeRecapRecord['sourceType'];
}

function buildInitialRowState(
  students: readonly SiswaItem[],
  ledger: GradeRecapLedgerV2,
  assessmentId: string
): Record<string, RowFormState> {
  const recByStudent = new Map<string, GradeRecapRecord>();
  for (const r of ledger.records) {
    if (r.assessmentId === assessmentId && r.attemptRole === 'initial') {
      recByStudent.set(r.siswaId, r);
    }
  }
  const state: Record<string, RowFormState> = {};
  for (const stu of students) {
    const existing = recByStudent.get(stu.id);
    state[stu.id] = {
      siswaId: stu.id,
      scoreStatus: existing?.scoreStatus || 'not_assessed',
      rawScoreInput:
        existing?.scoreStatus === 'scored' && existing.rawScore !== null
          ? String(existing.rawScore)
          : '',
      notes: existing?.notes || '',
      existingRecordId: existing?.id,
      deleteRecord: false,
      touched: false,
      existingSourceType: existing?.sourceType,
    };
  }
  return state;
}

export const ManualScoreEntryModal: React.FC<ManualScoreEntryModalProps> = ({
  isOpen,
  schoolProfile,
  kelasHarian,
  tpList,
  ledger,
  assessment,
  students,
  nilaiByStudentId,
  onSaved,
  onClose,
}) => {
  const [rowMap, setRowMap] = useState<Record<string, RowFormState>>(() =>
    assessment ? buildInitialRowState(students, ledger, assessment.id) : {}
  );
  const [rowErrors, setRowErrors] = useState<Readonly<Record<string, string>>>({});
  const [batchError, setBatchError] = useState<string | null>(null);
  const [confirmDeleteSiswaId, setConfirmDeleteSiswaId] = useState<string | null>(null);
  const [showPreviewColumn, setShowPreviewColumn] = useState<boolean>(false);

  useEffect(() => {
    if (!isOpen || !assessment) return;
    setRowMap(buildInitialRowState(students, ledger, assessment.id));
    setRowErrors({});
    setBatchError(null);
    setConfirmDeleteSiswaId(null);
  }, [isOpen, assessment, students, ledger]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const draftRowsToSubmit = useMemo((): ManualScoreRowDraft[] => {
    if (!assessment) return [];
    const list: ManualScoreRowDraft[] = [];
    for (const stu of students) {
      const row = rowMap[stu.id];
      if (!row) continue;
      if (row.existingSourceType && row.existingSourceType !== 'manual') continue;
      const isFinal = isNilaiItemFinalized(nilaiByStudentId[stu.id]);
      if (isFinal && !row.touched) continue;
      const hasContent =
        Boolean(row.existingRecordId) ||
        row.scoreStatus !== 'not_assessed' ||
        row.rawScoreInput.trim() !== '' ||
        (row.notes || '').trim() !== '' ||
        Boolean(row.deleteRecord) ||
        row.touched;
      if (!hasContent) continue;
      list.push({
        siswaId: row.siswaId,
        scoreStatus: row.scoreStatus,
        rawScoreInput: row.rawScoreInput,
        notes: row.notes,
        existingRecordId: row.existingRecordId,
        deleteRecord: row.deleteRecord,
      });
    }
    return list;
  }, [assessment, students, rowMap, nilaiByStudentId]);

  const livePreview = useMemo(() => {
    if (!isOpen || !showPreviewColumn || !assessment || !kelasHarian) return null;
    return previewManualScoreBatchCalculation({
      ledger,
      kelasHarian,
      tpList,
      profile: schoolProfile,
      assessmentId: assessment.id,
      rows: draftRowsToSubmit,
    });
  }, [
    isOpen,
    showPreviewColumn,
    assessment,
    kelasHarian,
    ledger,
    tpList,
    schoolProfile,
    draftRowsToSubmit,
  ]);

  if (!isOpen || !assessment) return null;

  const updateRow = (siswaId: string, patch: Partial<RowFormState>) => {
    setRowMap((prev) => {
      const current = prev[siswaId] || {
        siswaId,
        scoreStatus: 'not_assessed' as GradeScoreStatus,
        rawScoreInput: '',
        notes: '',
        touched: true,
      };
      return {
        ...prev,
        [siswaId]: {
          ...current,
          ...patch,
          touched: true,
        },
      };
    });
    setRowErrors((prev) => {
      if (!prev[siswaId]) return prev;
      const next = { ...prev };
      delete next[siswaId];
      return next;
    });
    setBatchError(null);
  };

  const handleSaveBatch = (e: React.FormEvent) => {
    e.preventDefault();
    const res = saveManualScoreBatch({
      profile: schoolProfile,
      kelasHarian,
      tpList,
      assessmentId: assessment.id,
      rows: draftRowsToSubmit,
    });
    if (!res.ok) {
      setBatchError(res.message);
      setRowErrors(res.rowErrors);
      return;
    }
    onSaved(res.message);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="manual-score-entry-title"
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 9,
                background: '#eff6ff',
                border: '1px solid #bfdbfe',
                color: '#2563eb',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <ClipboardEdit size={17} aria-hidden="true" />
            </div>
            <div>
              <h2
                id="manual-score-entry-title"
                style={{ fontSize: 16, fontWeight: 700, color: '#172033', margin: 0 }}
              >
                Input Nilai Manual — {assessment.title}
              </h2>
              <p style={{ fontSize: 12.5, color: '#64748b', margin: '2px 0 0' }}>
                {formatCategoryLabel(assessment.category)} · Skor maks:{' '}
                <strong className="tabular-nums">{assessment.defaultMaxScore}</strong> · Bobot:{' '}
                {assessment.weight !== undefined ? assessment.weight : 'Setara / default'} ·{' '}
                {assessment.contributesToFinalGrade === false
                  ? 'Khusus Capaian TP (tidak masuk Nilai Akhir)'
                  : 'Masuk Nilai Akhir'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup dialog input nilai manual"
            className="btn btn-sm btn-ghost"
            style={{ padding: 6 }}
          >
            <X size={17} aria-hidden="true" />
          </button>
        </div>

        <form
          onSubmit={handleSaveBatch}
          style={{
            display: 'flex',
            flexDirection: 'column',
            flex: 1,
            minHeight: 0,
          }}
        >
          <div style={{ padding: '12px 20px 0', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                flexWrap: 'wrap',
                fontSize: 12,
                color: '#475569',
                background: '#f8fafc',
                border: '1px solid #e2e8f0',
                borderRadius: 8,
                padding: '8px 12px',
              }}
            >
              <span>
                Nilai <strong>0</strong> adalah nilai numerik sah (berbeda dari{' '}
                <strong>Belum dinilai</strong>, <strong>Tidak mengikuti</strong>, maupun{' '}
                <strong>Dikecualikan</strong>).
              </span>
              <button
                type="button"
                className="btn btn-sm btn-outline"
                style={{ fontSize: 12 }}
                onClick={() => setShowPreviewColumn((v) => !v)}
              >
                <Eye size={13} aria-hidden="true" />
                <span>
                  {showPreviewColumn
                    ? 'Sembunyikan Pratinjau Nilai Akhir'
                    : 'Pratinjau Dampak Nilai Akhir'}
                </span>
              </button>
            </div>

            {batchError && (
              <div
                role="alert"
                style={{
                  background: '#fef2f2',
                  border: '1px solid #fecaca',
                  borderRadius: 8,
                  padding: '9px 12px',
                  color: '#b91c1c',
                  fontSize: 12.5,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <AlertCircle size={16} style={{ flexShrink: 0 }} aria-hidden="true" />
                <span>{batchError}</span>
              </div>
            )}
          </div>

          <div style={{ padding: '12px 20px', overflowY: 'auto', flex: 1 }}>
            {students.length === 0 ? (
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
                Belum ada siswa dalam roster kelas ini. Tambahkan atau impor daftar siswa terlebih dahulu.
              </div>
            ) : (
              <div className="ws-table-wrap">
                <table className="ws-table">
                  <thead>
                    <tr>
                      <th style={{ width: 42, textAlign: 'center' }}>No</th>
                      <th style={{ minWidth: 170, textAlign: 'left' }}>Siswa</th>
                      <th style={{ width: 130, textAlign: 'left' }}>
                        Skor (0–{assessment.defaultMaxScore})
                      </th>
                      <th style={{ width: 165, textAlign: 'left' }}>Status</th>
                      <th style={{ minWidth: 160, textAlign: 'left' }}>Catatan</th>
                      {showPreviewColumn && (
                        <th style={{ width: 115, textAlign: 'center' }}>Pratinjau NA</th>
                      )}
                      <th style={{ width: 96, textAlign: 'center' }}>Aksi</th>
                    </tr>
                  </thead>
                  <tbody>
                    {students.map((stu, idx) => {
                      const row = rowMap[stu.id] || {
                        siswaId: stu.id,
                        scoreStatus: 'not_assessed' as GradeScoreStatus,
                        rawScoreInput: '',
                        notes: '',
                        touched: false,
                      };
                      const isFinal = isNilaiItemFinalized(nilaiByStudentId[stu.id]);
                      const isOwnedElsewhere =
                        Boolean(row.existingSourceType) && row.existingSourceType !== 'manual';
                      const isLocked = isFinal || isOwnedElsewhere || Boolean(row.deleteRecord);
                      const rowErr = rowErrors[stu.id];
                      const previewRes =
                        showPreviewColumn && livePreview && livePreview.ok
                          ? livePreview.grades.resultsByStudentId[stu.id]
                          : undefined;

                      return (
                        <tr
                          key={stu.id}
                          style={{
                            background: row.deleteRecord
                              ? '#fef2f2'
                              : rowErr
                              ? '#fff7ed'
                              : undefined,
                          }}
                        >
                          <td className="tabular-nums" style={{ textAlign: 'center', color: '#64748b' }}>
                            {idx + 1}
                          </td>
                          <td>
                            <div style={{ fontWeight: 600, color: '#172033' }}>{stu.nama}</div>
                            <div style={{ fontSize: 11.5, color: '#64748b' }}>
                              NIS {stu.nis || '-'}
                              {isFinal && (
                                <span
                                  style={{
                                    marginLeft: 6,
                                    color: '#b45309',
                                    fontWeight: 600,
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 3,
                                  }}
                                >
                                  <Lock size={11} aria-hidden="true" />
                                  Final
                                </span>
                              )}
                              {isOwnedElsewhere && (
                                <span style={{ marginLeft: 6, color: '#1d4ed8', fontWeight: 600 }}>
                                  ({formatSourceLabel(row.existingSourceType)})
                                </span>
                              )}
                            </div>
                            {rowErr && (
                              <div style={{ fontSize: 11.5, color: '#b91c1c', marginTop: 3 }}>
                                {rowErr}
                              </div>
                            )}
                          </td>
                          <td>
                            <input
                              type="number"
                              step="any"
                              aria-label={`Skor ${stu.nama}`}
                              className="form-input tabular-nums"
                              disabled={isLocked || row.scoreStatus !== 'scored'}
                              placeholder={row.scoreStatus === 'scored' ? '0' : '—'}
                              value={row.scoreStatus === 'scored' ? row.rawScoreInput : ''}
                              onChange={(e) =>
                                updateRow(stu.id, {
                                  rawScoreInput: e.target.value,
                                  deleteRecord: false,
                                })
                              }
                              style={{
                                padding: '6px 8px',
                                fontSize: 13,
                                background:
                                  isLocked || row.scoreStatus !== 'scored' ? '#f8fafc' : '#ffffff',
                              }}
                            />
                          </td>
                          <td>
                            <select
                              aria-label={`Status nilai ${stu.nama}`}
                              className="form-select"
                              disabled={isLocked}
                              value={row.scoreStatus}
                              onChange={(e) => {
                                const nextStatus = e.target.value as GradeScoreStatus;
                                updateRow(stu.id, {
                                  scoreStatus: nextStatus,
                                  rawScoreInput:
                                    nextStatus === 'scored' ? row.rawScoreInput : '',
                                  deleteRecord: false,
                                });
                              }}
                              style={{ padding: '6px 8px', fontSize: 12.5 }}
                            >
                              <option value="scored">{formatScoreStatusLabel('scored')}</option>
                              <option value="not_assessed">
                                {formatScoreStatusLabel('not_assessed')}
                              </option>
                              <option value="absent">{formatScoreStatusLabel('absent')}</option>
                              <option value="exempt">{formatScoreStatusLabel('exempt')}</option>
                            </select>
                          </td>
                          <td>
                            <input
                              type="text"
                              aria-label={`Catatan ${stu.nama}`}
                              className="form-input"
                              disabled={isLocked}
                              placeholder="Opsional..."
                              value={row.notes || ''}
                              onChange={(e) => updateRow(stu.id, { notes: e.target.value })}
                              style={{ padding: '6px 8px', fontSize: 12.5 }}
                            />
                          </td>
                          {showPreviewColumn && (
                            <td className="tabular-nums" style={{ textAlign: 'center' }}>
                              {livePreview && !livePreview.ok ? (
                                <span style={{ fontSize: 11, color: '#b91c1c' }}>Cek input</span>
                              ) : previewRes?.finalScore !== null &&
                                previewRes?.finalScore !== undefined ? (
                                <span style={{ fontWeight: 700, color: '#172033' }}>
                                  {previewRes.finalScore}
                                </span>
                              ) : (
                                <span style={{ color: '#94a3b8' }}>—</span>
                              )}
                            </td>
                          )}
                          <td style={{ textAlign: 'center' }}>
                            {row.existingRecordId && !isFinal && !isOwnedElsewhere ? (
                              row.deleteRecord ? (
                                <button
                                  type="button"
                                  className="btn btn-sm btn-outline"
                                  style={{ fontSize: 11.5, padding: '4px 8px' }}
                                  onClick={() =>
                                    updateRow(stu.id, { deleteRecord: false })
                                  }
                                >
                                  Batalkan
                                </button>
                              ) : confirmDeleteSiswaId === stu.id ? (
                                <div style={{ display: 'flex', gap: 4, justifyContent: 'center' }}>
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-outline"
                                    style={{
                                      fontSize: 11,
                                      padding: '3px 6px',
                                      color: '#b91c1c',
                                      borderColor: '#fecaca',
                                    }}
                                    onClick={() => {
                                      updateRow(stu.id, { deleteRecord: true });
                                      setConfirmDeleteSiswaId(null);
                                    }}
                                  >
                                    Ya, Hapus
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-ghost"
                                    style={{ fontSize: 11, padding: '3px 6px' }}
                                    onClick={() => setConfirmDeleteSiswaId(null)}
                                  >
                                    Batal
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  aria-label={`Hapus nilai ${stu.nama}`}
                                  className="btn btn-sm btn-ghost"
                                  style={{ color: '#dc2626', padding: 5 }}
                                  onClick={() => setConfirmDeleteSiswaId(stu.id)}
                                >
                                  <Trash2 size={14} aria-hidden="true" />
                                </button>
                              )
                            ) : (
                              <span style={{ color: '#cbd5e1', fontSize: 12 }}>—</span>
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
            <div style={{ fontSize: 12, color: '#64748b' }}>
              Semua baris divalidasi penuh sebelum disimpan (tidak ada simpan sebagian jika terdapat kesalahan).
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={onClose} className="btn btn-sm btn-outline">
                Tutup
              </button>
              <button
                type="submit"
                disabled={students.length === 0}
                className="btn btn-sm btn-primary"
              >
                <Save size={14} aria-hidden="true" />
                <span>Simpan Nilai Manual</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
