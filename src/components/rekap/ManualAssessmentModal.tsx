import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, AlertTriangle, Calendar, CheckSquare, FilePlus2, Info, Scale, X } from 'lucide-react';
import type {
  GradeAssessmentCategory,
  GradeAssessmentDefinition,
} from '../../types/gradeRecapLedger';
import type { KelasHarianData } from '../../types/kelasHarian';
import type { CustomTPItem, SchoolProfile } from '../../utils/schoolProfileStorage';
import {
  saveManualAssessmentDefinition,
  validateManualAssessmentFormInput,
  type ManualAssessmentFormInput,
} from '../../utils/gradeRecapService';

interface ManualAssessmentModalProps {
  isOpen: boolean;
  schoolProfile: SchoolProfile;
  kelasHarian: KelasHarianData | null;
  tpList: readonly CustomTPItem[];
  existingAssessments: readonly GradeAssessmentDefinition[];
  editingAssessment?: GradeAssessmentDefinition | null;
  onSaved: (
    assessment: GradeAssessmentDefinition,
    options: { openScoreEntryAfterSave: boolean }
  ) => void;
  onClose: () => void;
}

const CATEGORY_OPTIONS: readonly { value: GradeAssessmentCategory; label: string }[] = [
  { value: 'formatif', label: 'Formatif / Harian' },
  { value: 'proyek', label: 'Proyek' },
  { value: 'praktik', label: 'Praktik / Unjuk Kerja' },
  { value: 'sts', label: 'Sumatif Tengah Semester (STS)' },
  { value: 'sas', label: 'Sumatif Akhir Semester (SAS)' },
  { value: 'lainnya', label: 'Penilaian Lainnya' },
];

export const ManualAssessmentModal: React.FC<ManualAssessmentModalProps> = ({
  isOpen,
  schoolProfile,
  kelasHarian,
  tpList,
  existingAssessments,
  editingAssessment = null,
  onSaved,
  onClose,
}) => {
  const defaultTpSelection = useMemo(() => {
    if (editingAssessment) return [...editingAssessment.tpIds];
    const firstId = tpList[0] ? (tpList[0].id || tpList[0].kode || '').trim() : '';
    return firstId ? [firstId] : [];
  }, [editingAssessment, tpList]);

  const [title, setTitle] = useState<string>(() => editingAssessment?.title || '');
  const [category, setCategory] = useState<GradeAssessmentCategory>(
    () => editingAssessment?.category || 'formatif'
  );
  const [assessmentDate, setAssessmentDate] = useState<string>(
    () => editingAssessment?.assessmentDate || new Date().toISOString().slice(0, 10)
  );
  const [tpIds, setTpIds] = useState<string[]>(defaultTpSelection);
  const [defaultMaxScore, setDefaultMaxScore] = useState<string>(() =>
    editingAssessment ? String(editingAssessment.defaultMaxScore) : '100'
  );
  const [weightInput, setWeightInput] = useState<string>(() =>
    editingAssessment?.weight !== undefined ? String(editingAssessment.weight) : ''
  );
  const [contributesToFinalGrade, setContributesToFinalGrade] = useState<boolean>(() =>
    editingAssessment ? editingAssessment.contributesToFinalGrade !== false : true
  );
  const [description, setDescription] = useState<string>(
    () => editingAssessment?.description || ''
  );
  const [submitErrors, setSubmitErrors] = useState<readonly string[]>([]);

  useEffect(() => {
    if (!isOpen) return;
    setTitle(editingAssessment?.title || '');
    setCategory(editingAssessment?.category || 'formatif');
    setAssessmentDate(
      editingAssessment?.assessmentDate || new Date().toISOString().slice(0, 10)
    );
    setTpIds(defaultTpSelection);
    setDefaultMaxScore(
      editingAssessment ? String(editingAssessment.defaultMaxScore) : '100'
    );
    setWeightInput(
      editingAssessment?.weight !== undefined ? String(editingAssessment.weight) : ''
    );
    setContributesToFinalGrade(
      editingAssessment ? editingAssessment.contributesToFinalGrade !== false : true
    );
    setDescription(editingAssessment?.description || '');
    setSubmitErrors([]);
  }, [isOpen, editingAssessment, defaultTpSelection]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const formInput: ManualAssessmentFormInput = useMemo(
    () => ({
      title,
      category,
      assessmentDate,
      tpIds,
      defaultMaxScore,
      weightInput,
      contributesToFinalGrade,
      description,
    }),
    [
      title,
      category,
      assessmentDate,
      tpIds,
      defaultMaxScore,
      weightInput,
      contributesToFinalGrade,
      description,
    ]
  );

  const liveValidation = useMemo(
    () =>
      validateManualAssessmentFormInput(formInput, tpList, {
        existingAssessments,
        editingAssessmentId: editingAssessment?.id,
      }),
    [formInput, tpList, existingAssessments, editingAssessment?.id]
  );

  if (!isOpen) return null;

  const toggleTpId = (id: string) => {
    setTpIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
    setSubmitErrors([]);
  };

  const handleSave = (openScoreEntryAfterSave: boolean) => {
    const res = saveManualAssessmentDefinition({
      profile: schoolProfile,
      kelasHarian,
      tpList,
      input: formInput,
      existingAssessmentId: editingAssessment?.id,
    });
    if (!res.ok || !res.assessment) {
      setSubmitErrors(res.errors && res.errors.length > 0 ? res.errors : [res.message]);
      return;
    }
    onSaved(res.assessment, { openScoreEntryAfterSave });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="manual-assessment-modal-title"
      className="modal-overlay"
      onClick={onClose}
    >
      <div
        className="modal-content"
        style={{
          maxWidth: 660,
          maxHeight: '90vh',
          overflowY: 'auto',
          padding: 0,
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
              <FilePlus2 size={17} aria-hidden="true" />
            </div>
            <div>
              <h2
                id="manual-assessment-modal-title"
                style={{ fontSize: 16, fontWeight: 700, color: '#172033', margin: 0 }}
              >
                {editingAssessment ? 'Ubah Penilaian Manual' : 'Tambah Penilaian Manual'}
              </h2>
              <p style={{ fontSize: 12.5, color: '#64748b', margin: '2px 0 0' }}>
                Kelas {schoolProfile.rombelAktif} · {schoolProfile.mataPelajaranUtama} ·{' '}
                {schoolProfile.semester}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup dialog penilaian manual"
            className="btn btn-sm btn-ghost"
            style={{ padding: 6 }}
          >
            <X size={17} aria-hidden="true" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSave(false);
          }}
          style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}
        >
          {submitErrors.length > 0 && (
            <div
              role="alert"
              style={{
                background: '#fef2f2',
                border: '1px solid #fecaca',
                borderRadius: 9,
                padding: '10px 12px',
                color: '#b91c1c',
                fontSize: 12.5,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, marginBottom: 4 }}>
                <AlertCircle size={15} aria-hidden="true" />
                <span>Periksa kembali isian penilaian:</span>
              </div>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {submitErrors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <label htmlFor="manual-assess-title" className="form-label" style={{ marginBottom: 5 }}>
              <span>Judul Penilaian *</span>
            </label>
            <input
              id="manual-assess-title"
              type="text"
              className="form-input"
              placeholder="Contoh: Kuis Harian Aljabar 1 atau Praktik Percobaan"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setSubmitErrors([]);
              }}
              required
            />
          </div>

          <div className="ws-two-col">
            <div>
              <label htmlFor="manual-assess-cat" className="form-label" style={{ marginBottom: 5 }}>
                <span>Kategori Penilaian</span>
              </label>
              <select
                id="manual-assess-cat"
                className="form-select"
                value={category}
                onChange={(e) => setCategory(e.target.value as GradeAssessmentCategory)}
              >
                {CATEGORY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="manual-assess-date" className="form-label" style={{ marginBottom: 5 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Calendar size={13} aria-hidden="true" />
                  Tanggal Penilaian
                </span>
              </label>
              <input
                id="manual-assess-date"
                type="date"
                className="form-input"
                value={assessmentDate}
                onChange={(e) => setAssessmentDate(e.target.value)}
              />
            </div>
          </div>

          <div className="ws-two-col">
            <div>
              <label htmlFor="manual-assess-max" className="form-label" style={{ marginBottom: 5 }}>
                <span>Skor Maksimal *</span>
              </label>
              <input
                id="manual-assess-max"
                type="number"
                min={1}
                step="any"
                className="form-input tabular-nums"
                value={defaultMaxScore}
                onChange={(e) => {
                  setDefaultMaxScore(e.target.value);
                  setSubmitErrors([]);
                }}
              />
              <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 4 }}>
                Bisa berbeda dari 100 (misal 20, 40, atau 50). Mesin hitung menormalisasi ke skala 0–100 tanpa mengubah skor mentah.
              </div>
            </div>

            <div>
              <label htmlFor="manual-assess-weight" className="form-label" style={{ marginBottom: 5 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Scale size={13} aria-hidden="true" />
                  Bobot Penilaian (Opsional)
                </span>
              </label>
              <input
                id="manual-assess-weight"
                type="number"
                min="0.01"
                step="any"
                placeholder="Kosongkan untuk bobot setara"
                className="form-input tabular-nums"
                value={weightInput}
                onChange={(e) => {
                  setWeightInput(e.target.value);
                  setSubmitErrors([]);
                }}
              />
              <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 4 }}>
                Kontribusi relatif (&gt; 0), tidak harus berjumlah 100. Terpisah dari bobot kategori Buku Nilai.
              </div>
            </div>
          </div>

          {/* Kebijakan bobot penjelasan jujur */}
          <div
            style={{
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: 9,
              padding: '10px 12px',
              fontSize: 12,
              color: '#334155',
              lineHeight: 1.5,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, color: '#1e293b', marginBottom: 3 }}>
              <Info size={14} color="#2563eb" aria-hidden="true" />
              <span>Aturan Bobot Rekap Nilai (RN-02)</span>
            </div>
            <div>
              Jika semua penilaian tidak diberi bobot, sistem menghitung <strong>bobot setara otomatis</strong>. Jika hanya sebagian yang diberi bobot, penilaian yang belum diatur otomatis memakai <strong>bobot default 1</strong> dengan peringatan bobot campuran.
            </div>
          </div>

          {liveValidation.warnings.length > 0 && (
            <div
              role="status"
              style={{
                background: '#fffbeb',
                border: '1px solid #fde68a',
                borderRadius: 9,
                padding: '9px 12px',
                color: '#92400e',
                fontSize: 12,
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
              }}
            >
              <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
              <div>
                {liveValidation.warnings.map((w, i) => (
                  <div key={i}>{w}</div>
                ))}
              </div>
            </div>
          )}

          {/* TP selection */}
          <div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                marginBottom: 6,
                flexWrap: 'wrap',
              }}
            >
              <span className="form-label" style={{ marginBottom: 0 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <CheckSquare size={14} aria-hidden="true" />
                  Tujuan Pembelajaran (TP) yang Diukur ({tpIds.length} dipilih)
                </span>
              </span>
              {tpList.length > 0 && (
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-outline"
                    style={{ fontSize: 11.5, padding: '3px 8px' }}
                    onClick={() =>
                      setTpIds(tpList.map((t) => (t.id || t.kode || '').trim()).filter(Boolean))
                    }
                  >
                    Pilih Semua TP
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-outline"
                    style={{ fontSize: 11.5, padding: '3px 8px' }}
                    onClick={() => setTpIds([])}
                  >
                    Kosongkan
                  </button>
                </div>
              )}
            </div>

            {tpList.length === 0 ? (
              <div
                style={{
                  padding: '10px 12px',
                  border: '1px dashed #cbd5e1',
                  borderRadius: 8,
                  fontSize: 12.5,
                  color: '#64748b',
                }}
              >
                Belum ada daftar TP pada konteks kelas/semester ini.
              </div>
            ) : (
              <div
                style={{
                  maxHeight: 170,
                  overflowY: 'auto',
                  border: '1px solid #cbd5e1',
                  borderRadius: 9,
                  padding: 8,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  background: '#ffffff',
                }}
              >
                {tpList.map((tp) => {
                  const id = (tp.id || tp.kode || '').trim();
                  const checked = tpIds.includes(id);
                  return (
                    <label
                      key={id}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 8,
                        padding: '6px 8px',
                        borderRadius: 7,
                        cursor: 'pointer',
                        background: checked ? '#eff6ff' : '#f8fafc',
                        border: checked ? '1px solid #bfdbfe' : '1px solid transparent',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleTpId(id)}
                        style={{ marginTop: 3 }}
                      />
                      <span style={{ fontSize: 12.5, color: '#172033', lineHeight: 1.4 }}>
                        <strong>{tp.kode}</strong>
                        {tp.materiPokok ? ` · ${tp.materiPokok}` : ''}
                        <span style={{ display: 'block', fontSize: 11.5, color: '#64748b' }}>
                          {tp.tujuanPembelajaran}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
            <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 4 }}>
              Satu penilaian dapat mengukur lebih dari satu TP sekaligus dan tetap dihitung satu kali dalam Nilai Akhir mata pelajaran.
            </div>
          </div>

          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '8px 10px',
              borderRadius: 8,
              border: '1px solid #e2e8f0',
              background: '#ffffff',
              fontSize: 13,
              fontWeight: 600,
              color: '#172033',
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={contributesToFinalGrade}
              onChange={(e) => setContributesToFinalGrade(e.target.checked)}
            />
            <span>Ikut dihitung ke Nilai Akhir mata pelajaran</span>
          </label>

          <div>
            <label htmlFor="manual-assess-desc" className="form-label" style={{ marginBottom: 5 }}>
              <span>Deskripsi / Catatan Penilaian (Opsional)</span>
            </label>
            <textarea
              id="manual-assess-desc"
              className="form-textarea"
              style={{ minHeight: 62 }}
              placeholder="Catatan ruang lingkup materi atau rubrik penilaian..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 8,
              flexWrap: 'wrap',
              paddingTop: 6,
              borderTop: '1px solid #f1f5f9',
            }}
          >
            <button type="button" onClick={onClose} className="btn btn-sm btn-outline">
              Batal
            </button>
            {!editingAssessment && (
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                onClick={() => handleSave(true)}
              >
                Simpan &amp; Input Nilai Siswa
              </button>
            )}
            <button type="submit" className="btn btn-sm btn-primary">
              {editingAssessment ? 'Simpan Perubahan' : 'Simpan Penilaian'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
