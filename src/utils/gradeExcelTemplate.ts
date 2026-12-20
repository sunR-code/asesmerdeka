import { saveAs } from 'file-saver';
import type { GradeAssessmentDefinition } from '../types/gradeRecapLedger';
import type { CustomTPItem, SchoolProfile } from './schoolProfileStorage';
import type { RekapNilaiContextSnapshot } from './gradeRecapService';
import { formatCategoryLabel } from './gradeRecapService';
import { isNilaiItemFinalized } from './gradeFinalizationGuard';
import {
  buildXlsxWorkbookBytes,
  type XlsxWorkbookBuildSpec,
  type XlsxWriteCell,
} from './xlsxWorkbookCodec';

export const EXCEL_IMPORT_TEMPLATE_VERSION = 'asesmerdeka_rn04_v1' as const;
export const DEFAULT_EXCEL_TEMPLATE_FILENAME = 'Template_Impor_Nilai_AsesMerdeka.xlsx' as const;

export const EXCEL_TEMPLATE_SHEET_NAMES = {
  PETUNJUK: 'Petunjuk',
  NILAI: 'Nilai',
  METADATA: 'Metadata',
} as const;

export const EXCEL_NILAI_REQUIRED_COLUMNS = [
  'student_id',
  'nama_siswa',
  'nis',
  'nisn',
  'nilai',
  'status',
  'catatan',
] as const;

export interface AssessmentExcelEligibilityResult {
  readonly eligible: boolean;
  readonly code?:
    | 'SIMULATED_DATA_BLOCKED'
    | 'NO_ACTIVE_ROSTER'
    | 'UNAUTHORIZED_CONTEXT'
    | 'ASSESSMENT_NOT_FOUND'
    | 'PROTECTED_ASSESSMENT_SOURCE'
    | 'INVALID_ASSESSMENT_DEFINITION'
    | 'INVALID_TP_RELATIONSHIP'
    | 'FINALIZED_SCORE_LOCKED';
  readonly message: string;
  readonly assessment?: GradeAssessmentDefinition;
  readonly activeStudentCount: number;
  readonly finalizedStudentCount: number;
  readonly warnings: readonly string[];
}

export interface ImportableAssessmentOption {
  readonly assessment: GradeAssessmentDefinition;
  readonly eligibility: AssessmentExcelEligibilityResult;
}

export type ExcelTemplateGenerationResult =
  | {
      readonly ok: true;
      readonly fileName: string;
      readonly bytes: Uint8Array;
      readonly spec: XlsxWorkbookBuildSpec;
      readonly eligibility: AssessmentExcelEligibilityResult;
    }
  | {
      readonly ok: false;
      readonly code: NonNullable<AssessmentExcelEligibilityResult['code']> | 'GENERATION_FAILED';
      readonly message: string;
    };

function buildTpDisplayLabels(
  tpIds: readonly string[],
  tpList: readonly CustomTPItem[]
): string {
  if (tpIds.length === 0) return 'Umum Mata Pelajaran (tanpa TP khusus)';
  const byId = new Map<string, CustomTPItem>();
  for (const tp of tpList) {
    const canon = (tp.id || tp.kode || '').trim();
    if (canon) byId.set(canon, tp);
  }
  return tpIds
    .map((id) => {
      const match = byId.get(id);
      return match ? `${match.kode} (${id})` : id;
    })
    .join(', ');
}

function sanitizeDownloadFilenameSegment(raw: string): string {
  return (raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

export function buildSuggestedTemplateFilename(
  assessment?: Pick<GradeAssessmentDefinition, 'title'> | null
): string {
  if (!assessment?.title) return DEFAULT_EXCEL_TEMPLATE_FILENAME;
  const slug = sanitizeDownloadFilenameSegment(assessment.title);
  if (!slug) return DEFAULT_EXCEL_TEMPLATE_FILENAME;
  return `Template_Impor_Nilai_AsesMerdeka_${slug}.xlsx`;
}

/**
 * Memeriksa kelayakan sebuah penilaian pada konteks Rekap Nilai aktif untuk
 * ekspor template dan impor nilai Excel (1 penilaian per workbook).
 */
export function checkAssessmentExcelImportEligibility(params: {
  profile: SchoolProfile;
  snapshot: RekapNilaiContextSnapshot;
  assessmentId: string;
  authorizedSchoolId?: string;
}): AssessmentExcelEligibilityResult {
  const { profile, snapshot, assessmentId, authorizedSchoolId } = params;
  const warnings: string[] = [];
  const activeStudents = snapshot.activeStudents.filter(
    (s) => !s.statusAktif || s.statusAktif === 'aktif'
  );

  if (authorizedSchoolId && authorizedSchoolId !== snapshot.academicContext.schoolId) {
    return {
      eligible: false,
      code: 'UNAUTHORIZED_CONTEXT',
      message: 'Akses sekolah/workspace tidak cocok dengan konteks kelas yang sedang dibuka.',
      activeStudentCount: activeStudents.length,
      finalizedStudentCount: 0,
      warnings,
    };
  }

  if (profile.schoolId && profile.schoolId !== snapshot.academicContext.schoolId) {
    return {
      eligible: false,
      code: 'UNAUTHORIZED_CONTEXT',
      message: 'Identitas sekolah pada profil aktif tidak sesuai dengan snapshot konteks.',
      activeStudentCount: activeStudents.length,
      finalizedStudentCount: 0,
      warnings,
    };
  }

  if (snapshot.isSimulatedData) {
    return {
      eligible: false,
      code: 'SIMULATED_DATA_BLOCKED',
      message:
        'Kelas ini masih menggunakan data simulasi contoh (simulation_demo). Siapkan roster siswa nyata sebelum mengimpor nilai Excel.',
      activeStudentCount: 0,
      finalizedStudentCount: 0,
      warnings,
    };
  }

  if (activeStudents.length === 0) {
    return {
      eligible: false,
      code: 'NO_ACTIVE_ROSTER',
      message:
        'Belum ada daftar siswa aktif pada kelas ini. Impor atau tambahkan siswa terlebih dahulu di menu Presensi Siswa.',
      activeStudentCount: 0,
      finalizedStudentCount: 0,
      warnings,
    };
  }

  const assessment = snapshot.ledger.assessments.find(
    (a) => a.id === assessmentId && !a.archived
  );
  if (!assessment) {
    return {
      eligible: false,
      code: 'ASSESSMENT_NOT_FOUND',
      message:
        'Penilaian target tidak ditemukan pada konteks akademik aktif. Pilih atau buat penilaian manual terlebih dahulu.',
      activeStudentCount: activeStudents.length,
      finalizedStudentCount: 0,
      warnings,
    };
  }

  if (assessment.originType === 'legacy_projected' || assessment.originType === 'instrument_linked') {
    return {
      eligible: false,
      code: 'PROTECTED_ASSESSMENT_SOURCE',
      message: `Penilaian "${assessment.title}" berasal dari modul otomatis terverifikasi AsesMerdeka dan dilindungi. Buat atau pilih penilaian khusus/manual untuk mengimpor skor dari Excel.`,
      assessment,
      activeStudentCount: activeStudents.length,
      finalizedStudentCount: 0,
      warnings,
    };
  }

  if (
    typeof assessment.defaultMaxScore !== 'number' ||
    !Number.isFinite(assessment.defaultMaxScore) ||
    assessment.defaultMaxScore <= 0
  ) {
    return {
      eligible: false,
      code: 'INVALID_ASSESSMENT_DEFINITION',
      message: `Penilaian "${assessment.title}" memiliki skor maksimal tidak valid (${String(assessment.defaultMaxScore)}). Perbaiki terlebih dahulu di Rincian Penilaian.`,
      assessment,
      activeStudentCount: activeStudents.length,
      finalizedStudentCount: 0,
      warnings,
    };
  }

  if (snapshot.tpList.length > 0 && assessment.tpIds.length > 0) {
    const validTpSet = new Set(
      snapshot.tpList.map((tp) => (tp.id || tp.kode || '').trim()).filter(Boolean)
    );
    const invalidTpIds = assessment.tpIds.filter((id) => !validTpSet.has(id));
    if (invalidTpIds.length > 0) {
      return {
        eligible: false,
        code: 'INVALID_TP_RELATIONSHIP',
        message: `Penilaian "${assessment.title}" memiliki tautan TP (${invalidTpIds.join(', ')}) yang tidak terdaftar pada semester/mapel aktif.`,
        assessment,
        activeStudentCount: activeStudents.length,
        finalizedStudentCount: 0,
        warnings,
      };
    }
  }

  let finalizedStudentCount = 0;
  for (const stu of activeStudents) {
    if (isNilaiItemFinalized(snapshot.nilaiByStudentId[stu.id])) {
      finalizedStudentCount += 1;
    }
  }

  if (finalizedStudentCount === activeStudents.length) {
    return {
      eligible: false,
      code: 'FINALIZED_SCORE_LOCKED',
      message:
        'Seluruh siswa pada kelas ini sudah berstatus e-Rapor Final dan terkunci sehingga impor nilai Excel tidak diperbolehkan.',
      assessment,
      activeStudentCount: activeStudents.length,
      finalizedStudentCount,
      warnings,
    };
  }

  if (finalizedStudentCount > 0) {
    warnings.push(
      `${finalizedStudentCount} dari ${activeStudents.length} siswa berstatus Final. Baris siswa yang sudah Final akan ditolak apabila diisi nilai/status pada berkas Excel.`
    );
  }

  return {
    eligible: true,
    message: 'Penilaian siap untuk ekspor template dan impor nilai Excel.',
    assessment,
    activeStudentCount: activeStudents.length,
    finalizedStudentCount,
    warnings,
  };
}

export function listImportableAssessmentsForSnapshot(
  profile: SchoolProfile,
  snapshot: RekapNilaiContextSnapshot,
  authorizedSchoolId?: string
): readonly ImportableAssessmentOption[] {
  return snapshot.ledger.assessments
    .filter(
      (a) =>
        !a.archived &&
        (a.originType === 'manual_defined' || a.originType === 'excel_column')
    )
    .map((assessment) => ({
      assessment,
      eligibility: checkAssessmentExcelImportEligibility({
        profile,
        snapshot,
        assessmentId: assessment.id,
        authorizedSchoolId,
      }),
    }));
}

/**
 * Menyusun spesifikasi 3 worksheet (`Petunjuk`, `Nilai`, `Metadata`) dari data roster
 * dan definisi penilaian aktual tanpa siswa palsu maupun formula.
 */
export function buildExcelTemplateSpec(params: {
  profile: SchoolProfile;
  snapshot: RekapNilaiContextSnapshot;
  assessment: GradeAssessmentDefinition;
  eligibility: AssessmentExcelEligibilityResult;
  generatedAtIso?: string;
}): XlsxWorkbookBuildSpec {
  const { profile, snapshot, assessment, eligibility } = params;
  const ctx = snapshot.academicContext;
  const generatedAt = params.generatedAtIso || new Date().toISOString();
  const activeStudents = snapshot.activeStudents.filter(
    (s) => !s.statusAktif || s.statusAktif === 'aktif'
  );

  const tpLabel = buildTpDisplayLabels(assessment.tpIds, snapshot.tpList);
  const weightLabel =
    assessment.weight !== undefined ? String(assessment.weight) : 'Setara / default 1';

  const petunjukRows: (readonly (string | number | XlsxWriteCell)[])[] = [
    [{ value: 'ASESMERDEKA — TEMPLATE RESMI IMPOR NILAI EXCEL', style: 'title' }, ''],
    [
      { value: 'Bagian Informasi', style: 'sectionHeader' },
      { value: 'Nilai / Keterangan', style: 'sectionHeader' },
    ],
    [{ value: 'Aplikasi', style: 'instruction' }, { value: 'AsesMerdeka', style: 'instruction' }],
    [
      { value: 'Versi Template', style: 'instruction' },
      { value: EXCEL_IMPORT_TEMPLATE_VERSION, style: 'metadataText', forceText: true },
    ],
    [
      { value: 'Sekolah', style: 'instruction' },
      {
        value: `${profile.namaSekolah || 'Sekolah'} (${ctx.schoolId})`,
        style: 'instruction',
      },
    ],
    [
      { value: 'Tahun Ajaran', style: 'instruction' },
      { value: ctx.tahunAjaran, style: 'instruction' },
    ],
    [{ value: 'Semester', style: 'instruction' }, { value: ctx.semester, style: 'instruction' }],
    [
      { value: 'Mata Pelajaran', style: 'instruction' },
      { value: ctx.mataPelajaran, style: 'instruction' },
    ],
    [
      { value: 'Kelas / Rombel', style: 'instruction' },
      { value: `${ctx.jenjang} · ${ctx.rombel}`, style: 'instruction' },
    ],
    [
      { value: 'Judul Penilaian', style: 'instruction' },
      { value: assessment.title, style: 'instruction' },
    ],
    [
      { value: 'ID Penilaian (1 penilaian per file)', style: 'instruction' },
      { value: assessment.id, style: 'metadataText', forceText: true },
    ],
    [
      { value: 'Kategori Penilaian', style: 'instruction' },
      { value: formatCategoryLabel(assessment.category), style: 'instruction' },
    ],
    [
      { value: 'Tanggal Penilaian', style: 'instruction' },
      { value: assessment.assessmentDate || 'Belum diatur', style: 'instruction' },
    ],
    [
      { value: 'Skor Maksimal Penilaian', style: 'instruction' },
      { value: assessment.defaultMaxScore, style: 'instruction' },
    ],
    [{ value: 'Bobot Penilaian Aktif', style: 'instruction' }, { value: weightLabel, style: 'instruction' }],
    [
      { value: 'Kontribusi Nilai Akhir', style: 'instruction' },
      {
        value:
          assessment.contributesToFinalGrade === false
            ? 'Khusus Capaian TP (tidak masuk Nilai Akhir mapel)'
            : 'Masuk perhitungan Nilai Akhir mapel',
        style: 'instruction',
      },
    ],
    [{ value: 'Tujuan Pembelajaran (TP) Terkait', style: 'instruction' }, { value: tpLabel, style: 'instruction' }],
    ['', ''],
    [
      { value: 'ATURAN PENGISIAN WORKSHEET "Nilai"', style: 'sectionHeader' },
      { value: 'Penjelasan Resmi', style: 'sectionHeader' },
    ],
    [
      { value: '1. Jangan ubah identitas siswa', style: 'warning' },
      {
        value:
          'DILARANG mengubah kolom student_id, nama_siswa, nis, nisn, maupun isi sheet Metadata. Pencocokan siswa memakai student_id internal dan divalidasi ulang terhadap roster kelas.',
        style: 'warning',
      },
    ],
    [
      { value: '2. Kolom nilai (Skor Mentah)', style: 'instruction' },
      {
        value: `Isi angka antara 0 sampai ${assessment.defaultMaxScore} pada kolom "nilai" bila status adalah "scored". Nilai 0 adalah skor sah (berbeda dari baris kosong). Dilarang menulis rumus Excel (=SUM, dll); salin nilai sebagai angka biasa (Paste Values).`,
        style: 'instruction',
      },
    ],
    [
      { value: '3. Pemisah desimal', style: 'instruction' },
      {
        value:
          'Gunakan format angka Excel standar atau desimal jelas seperti 85.5 / 85,5. Hindari format pemisah ribuan ambigu (mis. 1.000).',
        style: 'instruction',
      },
    ],
    [
      { value: '4. Status penilaian didukung', style: 'instruction' },
      {
        value:
          'scored = Dinilai (nilai angka wajib diisi); absent = Tidak mengikuti (kolom nilai wajib kosong); exempt = Dikecualikan (kolom nilai wajib kosong); not_assessed = Belum dinilai (kolom nilai wajib kosong).',
        style: 'instruction',
      },
    ],
    [
      { value: '5. Baris kosong (nilai & status kosong)', style: 'instruction' },
      {
        value:
          'Jika kolom "nilai" dan "status" sama-sama dikosongkan, baris akan dilewati (skipped) dan tidak pernah menciptakan nilai 0 palsu.',
        style: 'instruction',
      },
    ],
    ...(eligibility.finalizedStudentCount > 0
      ? [
          [
            { value: '6. Siswa berstatus e-Rapor Final', style: 'warning' },
            {
              value: `${eligibility.finalizedStudentCount} siswa pada kelas ini sudah berstatus Final. Biarkan baris nilai dan status mereka tetap kosong agar tidak ditolak saat impor.`,
              style: 'warning',
            },
          ] as readonly (string | number | XlsxWriteCell)[],
        ]
      : []),
    ['', ''],
    [
      { value: 'CONTOH PENGISIAN (ILUSTRASI — JANGAN DIMASUKKAN KE SHEET NILAI)', style: 'sectionHeader' },
      { value: 'Makna Saat Diimpor', style: 'sectionHeader' },
    ],
    [
      { value: 'nilai = 88, status = scored (atau dikosongkan)', style: 'instruction' },
      { value: `Disimpan sebagai skor valid 88 / ${assessment.defaultMaxScore}.`, style: 'instruction' },
    ],
    [
      { value: 'nilai = 0, status = scored', style: 'instruction' },
      { value: 'Disimpan sebagai nilai nol numerik sah (bukan kosong).', style: 'instruction' },
    ],
    [
      { value: 'nilai = (kosong), status = absent', style: 'instruction' },
      { value: 'Dicatat sebagai Tidak Mengikuti tanpa angka 0 palsu.', style: 'instruction' },
    ],
    [
      { value: 'nilai = (kosong), status = exempt', style: 'instruction' },
      { value: 'Dicatat sebagai Dikecualikan dan tidak memengaruhi pembagi nilai.', style: 'instruction' },
    ],
    [
      { value: 'nilai = (kosong), status = not_assessed', style: 'instruction' },
      { value: 'Dicatat eksplisit sebagai Belum Dinilai.', style: 'instruction' },
    ],
    [
      { value: 'nilai = (kosong), status = (kosong)', style: 'instruction' },
      { value: 'Baris dilewati (tidak membuat maupun menimpa nilai).', style: 'instruction' },
    ],
  ];

  const nilaiRows: (readonly (string | number | XlsxWriteCell)[])[] = [
    [
      { value: 'student_id', style: 'header', forceText: true },
      { value: 'nama_siswa', style: 'header', forceText: true },
      { value: 'nis', style: 'header', forceText: true },
      { value: 'nisn', style: 'header', forceText: true },
      { value: 'nilai', style: 'header', forceText: true },
      { value: 'status', style: 'header', forceText: true },
      { value: 'catatan', style: 'header', forceText: true },
    ],
    ...activeStudents.map((stu) => [
      { value: stu.id, style: 'identityText' as const, forceText: true },
      { value: stu.nama, style: 'identityText' as const, forceText: true },
      { value: stu.nis || '', style: 'identityText' as const, forceText: true },
      { value: stu.nisn || '', style: 'identityText' as const, forceText: true },
      { value: null, style: 'editableNumber' as const },
      { value: '', style: 'editableText' as const, forceText: true },
      { value: '', style: 'editableText' as const, forceText: true },
    ]),
  ];

  const lastStudentRow = activeStudents.length + 1;

  const metadataPairs: readonly [string, string][] = [
    ['template_version', EXCEL_IMPORT_TEMPLATE_VERSION],
    ['application', 'AsesMerdeka'],
    ['school_id', ctx.schoolId],
    ['context_scope_key', ctx.scopeKey],
    ['tahun_ajaran', ctx.tahunAjaran],
    ['jenjang', ctx.jenjang],
    ['kelas', ctx.kelas],
    ['rombel', ctx.rombel],
    ['mata_pelajaran', ctx.mataPelajaran],
    ['semester', ctx.semester],
    ['semester_code', ctx.semesterCode],
    ['assessment_id', assessment.id],
    ['assessment_title', assessment.title],
    ['max_score', String(assessment.defaultMaxScore)],
    ['assessment_date', assessment.assessmentDate || ''],
    ['tp_ids', JSON.stringify(assessment.tpIds)],
    ['generated_at', generatedAt],
  ];

  const metadataRows: (readonly (string | number | XlsxWriteCell)[])[] = [
    [
      { value: 'kunci_metadata', style: 'header', forceText: true },
      { value: 'nilai_metadata', style: 'header', forceText: true },
    ],
    ...metadataPairs.map(([key, val]) => [
      { value: key, style: 'metadataText' as const, forceText: true },
      { value: val, style: 'metadataText' as const, forceText: true },
    ]),
  ];

  return {
    sheets: [
      {
        name: EXCEL_TEMPLATE_SHEET_NAMES.PETUNJUK,
        rows: petunjukRows,
        columnWidths: [40, 74],
      },
      {
        name: EXCEL_TEMPLATE_SHEET_NAMES.NILAI,
        rows: nilaiRows,
        columnWidths: [24, 30, 16, 18, 14, 18, 34],
        freezeHeaderRow: true,
        dataValidations:
          lastStudentRow >= 2
            ? [
                {
                  type: 'decimal',
                  operator: 'between',
                  sqref: `E2:E${lastStudentRow}`,
                  formula1: '0',
                  formula2: String(assessment.defaultMaxScore),
                  allowBlank: true,
                  promptTitle: 'Skor Mentah',
                  prompt: `Masukkan skor antara 0 dan ${assessment.defaultMaxScore} (kosongkan jika absent/exempt/not_assessed).`,
                  errorTitle: 'Skor Tidak Valid',
                  error: `Skor harus berupa angka antara 0 dan ${assessment.defaultMaxScore}.`,
                },
                {
                  type: 'list',
                  sqref: `F2:F${lastStudentRow}`,
                  formula1: '"scored,absent,exempt,not_assessed"',
                  allowBlank: true,
                  promptTitle: 'Status Nilai',
                  prompt: 'Pilih: scored, absent, exempt, atau not_assessed.',
                  errorTitle: 'Status Tidak Dikenal',
                  error: 'Status hanya boleh: scored, absent, exempt, atau not_assessed.',
                },
              ]
            : undefined,
      },
      {
        name: EXCEL_TEMPLATE_SHEET_NAMES.METADATA,
        rows: metadataRows,
        columnWidths: [26, 64],
      },
    ],
  };
}

export async function generateExcelGradeTemplate(params: {
  profile: SchoolProfile;
  snapshot: RekapNilaiContextSnapshot;
  assessmentId: string;
  authorizedSchoolId?: string;
  fileName?: string;
  generatedAtIso?: string;
}): Promise<ExcelTemplateGenerationResult> {
  const eligibility = checkAssessmentExcelImportEligibility({
    profile: params.profile,
    snapshot: params.snapshot,
    assessmentId: params.assessmentId,
    authorizedSchoolId: params.authorizedSchoolId,
  });

  if (!eligibility.eligible || !eligibility.assessment) {
    return {
      ok: false,
      code: eligibility.code || 'ASSESSMENT_NOT_FOUND',
      message: eligibility.message,
    };
  }

  try {
    const spec = buildExcelTemplateSpec({
      profile: params.profile,
      snapshot: params.snapshot,
      assessment: eligibility.assessment,
      eligibility,
      generatedAtIso: params.generatedAtIso,
    });
    const bytes = await buildXlsxWorkbookBytes(spec);
    const fileName = params.fileName || DEFAULT_EXCEL_TEMPLATE_FILENAME;
    return {
      ok: true,
      fileName,
      bytes,
      spec,
      eligibility,
    };
  } catch (err) {
    return {
      ok: false,
      code: 'GENERATION_FAILED',
      message:
        err instanceof Error && err.message
          ? err.message
          : 'Gagal menyusun file template Excel.',
    };
  }
}

export async function downloadExcelGradeTemplate(params: {
  profile: SchoolProfile;
  snapshot: RekapNilaiContextSnapshot;
  assessmentId: string;
  authorizedSchoolId?: string;
  fileName?: string;
}): Promise<
  | { ok: true; fileName: string; warnings: readonly string[] }
  | { ok: false; code: string; message: string }
> {
  const res = await generateExcelGradeTemplate(params);
  if (!res.ok) {
    return res;
  }
  const blobBuffer = new ArrayBuffer(res.bytes.byteLength);
  new Uint8Array(blobBuffer).set(res.bytes);
  const blob = new Blob([blobBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  saveAs(blob, res.fileName);
  return {
    ok: true,
    fileName: res.fileName,
    warnings: res.eligibility.warnings,
  };
}
