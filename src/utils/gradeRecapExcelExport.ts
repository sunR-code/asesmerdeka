import { saveAs } from 'file-saver';
import type { FinalizationActorContext } from './gradeFinalizationService';
import {
  prepareGradeRecapExportSnapshot,
  verifyExportSnapshotUnchanged,
  type GradeRecapExportErrorCode,
  type GradeRecapExportFilterMode,
  type GradeRecapExportSnapshot,
} from './gradeRecapExportSnapshot';
import type { SchoolProfile } from './schoolProfileStorage';
import {
  buildXlsxWorkbookBytes,
  type XlsxCellStyleKey,
  type XlsxWorkbookBuildSpec,
  type XlsxWriteCell,
  type XlsxWriteSheetSpec,
} from './xlsxWorkbookCodec';

export const DEFAULT_REKAP_EXCEL_FILENAME = 'Rekap_Nilai_AsesMerdeka.xlsx' as const;

export const REKAP_EXCEL_SHEET_NAMES = {
  RINGKASAN: 'Ringkasan',
  REKAP_SISWA: 'Rekap Siswa',
  RINCIAN_PENILAIAN: 'Rincian Penilaian',
  CAPAIAN_TP: 'Capaian TP',
  KELENGKAPAN: 'Kelengkapan',
  METADATA: 'Metadata',
} as const;

export const MAX_EXCEL_EXPORT_TOTAL_CELLS = 250_000;

export type ExcelExportGenerationResult =
  | {
      readonly ok: true;
      readonly fileName: string;
      readonly bytes: Uint8Array;
      readonly spec: XlsxWorkbookBuildSpec;
      readonly exportSnapshot: GradeRecapExportSnapshot;
    }
  | {
      readonly ok: false;
      readonly code: GradeRecapExportErrorCode;
      readonly message: string;
    };

export type ExcelDownloadResult =
  | {
      readonly ok: true;
      readonly fileName: string;
      readonly byteLength: number;
      readonly exportSnapshot: GradeRecapExportSnapshot;
    }
  | {
      readonly ok: false;
      readonly code: GradeRecapExportErrorCode;
      readonly message: string;
    };

function cell(
  value: string | number | null | undefined,
  style: XlsxCellStyleKey = 'default',
  forceText = false
): XlsxWriteCell {
  return {
    value,
    style,
    ...(forceText ? { forceText: true } : {}),
  };
}

function bannerStyleForState(
  state: GradeRecapExportSnapshot['summary']['documentFinalizationState']
): XlsxCellStyleKey {
  if (state === 'all_final') return 'statusFinal';
  if (state === 'simulated') return 'statusAlert';
  return 'warning';
}

function finalizationBadgeStyle(
  label: 'FINAL' | 'DRAF' | 'SIMULASI'
): XlsxCellStyleKey {
  if (label === 'FINAL') return 'statusFinal';
  if (label === 'SIMULASI') return 'statusAlert';
  return 'statusDraft';
}

function formatNullableScoreCell(
  val: number | null,
  isDecimal = true
): XlsxWriteCell {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return cell(val, isDecimal ? 'numberDecimal' : 'numberInteger');
  }
  return cell('', 'editableNumber');
}

function buildRingkasanSheet(snap: GradeRecapExportSnapshot): XlsxWriteSheetSpec {
  const s = snap.summary;
  const rows: (string | number | null | undefined | XlsxWriteCell)[][] = [
    [cell('REKAP NILAI AKADEMIK — ASESMERDEKA', 'title')],
    [cell(s.documentStatusBanner, bannerStyleForState(s.documentFinalizationState))],
    ...(s.filterNotice ? [[cell(s.filterNotice, 'warning')]] : []),
    [cell('')],
    [cell('IDENTITAS SEKOLAH & KONTEKS AKADEMIK', 'sectionHeader'), cell('NILAI INFORMASI', 'sectionHeader')],
    [cell('Satuan Pendidikan', 'identityText'), cell(s.school.namaSekolah || '—', 'editableText', true)],
    ...(s.school.instansiDinas
      ? [[cell('Instansi / Dinas', 'identityText'), cell(s.school.instansiDinas, 'editableText', true)]]
      : []),
    ...(s.school.alamatSekolah
      ? [
          [
            cell('Alamat Sekolah', 'identityText'),
            cell(
              `${s.school.alamatSekolah}${s.school.kotaSekolah ? ` · ${s.school.kotaSekolah}` : ''}`,
              'editableText',
              true
            ),
          ],
        ]
      : []),
    [cell('Tahun Ajaran', 'identityText'), cell(s.academicYear, 'editableText', true)],
    [cell('Semester', 'identityText'), cell(s.semester, 'editableText', true)],
    [cell('Mata Pelajaran', 'identityText'), cell(s.subject, 'editableText', true)],
    [cell('Jenjang / Kelas / Rombel', 'identityText'), cell(`${s.jenjang} · Kelas ${s.kelas} · Rombel ${s.rombel}`, 'editableText', true)],
    [cell('Guru Pengampu', 'identityText'), cell(s.school.namaGuru ? `${s.school.namaGuru}${s.school.nipGuru ? ` (NIP ${s.school.nipGuru})` : ''}` : '—', 'editableText', true)],
    [cell('Waktu Pembuatan Ekspor', 'identityText'), cell(s.generatedAtDisplay, 'editableText', true)],
    [cell('')],
    [cell('RINGKASAN KELAS & FINALISASI', 'sectionHeader'), cell('JUMLAH / NILAI', 'sectionHeader')],
    [cell('Total Siswa Aktif', 'identityText'), cell(s.totalActiveStudents, 'numberInteger')],
    [cell('Jumlah Siswa Diekspor', 'identityText'), cell(s.exportedStudentCount, 'numberInteger')],
    [cell('Total Penilaian Relevan', 'identityText'), cell(s.totalAssessments, 'numberInteger')],
    [cell('Siswa Berstatus FINAL', 'identityText'), cell(s.finalizedCount, 'numberInteger')],
    [cell('Siswa Belum Final (DRAF)', 'identityText'), cell(s.nonFinalizedCount, 'numberInteger')],
    [cell('Siswa Siap Diperiksa', 'identityText'), cell(s.readyForReviewCount, 'numberInteger')],
    [cell('Siswa Belum Lengkap', 'identityText'), cell(s.incompleteCount, 'numberInteger')],
    [cell('Siswa Belum Ada Data', 'identityText'), cell(s.noDataCount, 'numberInteger')],
    [cell('Total Masalah Pemblokir / Peringatan', 'identityText'), cell(`${s.totalBlockerCount} pemblokir · ${s.totalWarningCount} peringatan`, 'editableText', true)],
    [cell('')],
    [cell('RINGKASAN DESKRIPTIF NILAI MATA PELAJARAN (OTORITAS RN-02)', 'sectionHeader'), cell('HASIL', 'sectionHeader')],
    [cell('Kebijakan Pembobotan Aktif', 'identityText'), cell(s.activeWeightingModeLabel, 'editableText', true)],
    [cell('Ambang KKTP Acuan', 'identityText'), cell(s.kktpThreshold, 'numberInteger')],
    [cell('Siswa Memiliki Nilai Akhir Valid', 'identityText'), cell(s.descriptiveStats.studentsWithScoreCount, 'numberInteger')],
    [
      cell('Rata-Rata Kelas (Siswa Bernilai Valid)', 'identityText'),
      formatNullableScoreCell(s.descriptiveStats.averageScore, true),
    ],
    [
      cell('Nilai Tertinggi', 'identityText'),
      formatNullableScoreCell(s.descriptiveStats.highestScore, true),
    ],
    [
      cell('Nilai Terendah', 'identityText'),
      formatNullableScoreCell(s.descriptiveStats.lowestScore, true),
    ],
    [cell('Mencapai Ambang KKTP', 'identityText'), cell(s.descriptiveStats.kktpAchievedCount, 'numberInteger')],
    [cell('Status Ringkasan Dokumen', 'identityText'), cell(s.documentStatusDetail, 'textWrapped', true)],
  ];

  rows.push([cell('')]);
  rows.push([cell('CATATAN & PERINGATAN PERHITUNGAN PENTING', 'sectionHeader'), cell('IMPLIKASI', 'sectionHeader')]);
  if (s.importantWarnings.length === 0) {
    rows.push([
      cell('Tidak ada peringatan perhitungan kritis.', 'instruction'),
      cell('Seluruh data nilai pada cakupan ekspor lolos pemeriksaan dasar.', 'instruction'),
    ]);
  } else {
    for (let i = 0; i < s.importantWarnings.length; i++) {
      rows.push([
        cell(`Peringatan ${i + 1}`, 'warning'),
        cell(s.importantWarnings[i], 'textWrapped', true),
      ]);
    }
  }

  return {
    name: REKAP_EXCEL_SHEET_NAMES.RINGKASAN,
    rows,
    columnWidths: [38, 68],
    printSetup: { orientation: 'portrait', fitToWidth: 1, fitToHeight: 1 },
  };
}

function buildRekapSiswaSheet(snap: GradeRecapExportSnapshot): XlsxWriteSheetSpec {
  const s = snap.summary;
  const rows: (string | number | null | undefined | XlsxWriteCell)[][] = [
    [cell(`REKAP NILAI SISWA — ${s.subject.toUpperCase()} (${s.rombel})`, 'title')],
    [cell(`${s.school.namaSekolah || 'Satuan Pendidikan'} · ${s.academicYear} · ${s.semester} · ${s.documentStatusBanner}`, 'warning')],
    [cell(s.filterNotice || 'Nilai kosong dibiarkan kosong (tidak diubah menjadi 0). Nilai 0 adalah skor numerik sah.', 'instruction')],
    [
      cell('No', 'header'),
      cell('Nama Siswa', 'header'),
      cell('NIS', 'header'),
      cell('NISN', 'header'),
      cell('Nilai Akhir Mapel', 'header'),
      cell('Predikat KKTP', 'header'),
      cell('Status Perhitungan', 'header'),
      cell('Status Finalisasi', 'header'),
      cell('Status Kelengkapan', 'header'),
    ],
  ];

  for (const row of snap.studentRows) {
    const finalStatusText = row.reopenHistoryNote
      ? `${row.finalizationStatusLabel} (${row.reopenHistoryNote})`
      : row.finalizationStatusLabel;
    rows.push([
      cell(row.no, 'numberInteger'),
      cell(row.nama, 'editableText', true),
      cell(row.nis, 'identityText', true),
      cell(row.nisn, 'identityText', true),
      formatNullableScoreCell(row.finalScore, true),
      cell(row.predikatKKTP, 'editableText', true),
      cell(row.calculationStatusLabel, 'editableText', true),
      cell(finalStatusText, finalizationBadgeStyle(row.finalizationStatusLabel), true),
      cell(row.completenessStatusLabel, 'editableText', true),
    ]);
  }

  const lastRow = rows.length;
  return {
    name: REKAP_EXCEL_SHEET_NAMES.REKAP_SISWA,
    rows,
    freezeRows: 4,
    autoFilterRange: `A4:I${lastRow}`,
    columnWidths: [8, 28, 15, 16, 17, 18, 22, 26, 22],
    printSetup: { orientation: 'landscape', fitToWidth: 1, fitToHeight: 0 },
  };
}

function buildRincianPenilaianSheet(snap: GradeRecapExportSnapshot): XlsxWriteSheetSpec {
  const s = snap.summary;
  const rows: (string | number | null | undefined | XlsxWriteCell)[][] = [
    [cell(`RINCIAN PENILAIAN PER SISWA — ${s.subject.toUpperCase()} (${s.rombel})`, 'title')],
    [cell(`Menampilkan sumber nilai (Otomatis / Manual / Excel), skor asli vs ternormalisasi (0-100), dan status inklusi tanpa menggandakan asesmen multi-TP.`, 'instruction')],
    [cell(s.filterNotice || s.documentStatusBanner, bannerStyleForState(s.documentFinalizationState))],
    [
      cell('Nama Siswa', 'header'),
      cell('NIS', 'header'),
      cell('Judul Penilaian', 'header'),
      cell('Tanggal', 'header'),
      cell('Sumber Nilai', 'header'),
      cell('Skor Asli', 'header'),
      cell('Skor Maksimal', 'header'),
      cell('Skor Ternormalisasi (0-100)', 'header'),
      cell('Bobot Terpakai', 'header'),
      cell('Status Nilai', 'header'),
      cell('Keterkaitan TP', 'header'),
      cell('Status Inklusi Perhitungan', 'header'),
      cell('Alasan / Catatan Reassessment', 'header'),
    ],
  ];

  if (snap.assessmentDetailRows.length === 0) {
    rows.push([
      cell('Belum ada rincian penilaian untuk siswa pada cakupan ini.', 'instruction', true),
    ]);
  } else {
    for (const r of snap.assessmentDetailRows) {
      rows.push([
        cell(r.studentName, 'editableText', true),
        cell(r.nis, 'identityText', true),
        cell(r.assessmentTitle, 'editableText', true),
        cell(r.assessmentDate, 'editableText', true),
        cell(r.sourceTypeLabel, 'editableText', true),
        formatNullableScoreCell(r.rawScore, true),
        formatNullableScoreCell(r.maxScore, true),
        formatNullableScoreCell(r.normalizedScore, true),
        formatNullableScoreCell(r.appliedWeight, true),
        cell(r.scoreStatusLabel, 'editableText', true),
        cell(r.tpAssociations, 'editableText', true),
        cell(
          r.inclusionStatusLabel,
          r.isExcludedFromCalculation ? 'warning' : 'editableText',
          true
        ),
        cell(r.exclusionOrReassessmentNote, 'textWrapped', true),
      ]);
    }
  }

  const lastRow = rows.length;
  return {
    name: REKAP_EXCEL_SHEET_NAMES.RINCIAN_PENILAIAN,
    rows,
    freezeRows: 4,
    autoFilterRange: `A4:M${lastRow}`,
    columnWidths: [24, 13, 28, 13, 24, 12, 14, 20, 14, 16, 18, 30, 40],
    printSetup: { orientation: 'landscape', fitToWidth: 1, fitToHeight: 0 },
  };
}

function buildCapaianTpSheet(snap: GradeRecapExportSnapshot): XlsxWriteSheetSpec {
  const s = snap.summary;
  const rows: (string | number | null | undefined | XlsxWriteCell)[][] = [
    [cell(`CAPAIAN TUJUAN PEMBELAJARAN (TP) INDEPENDEN — ${s.subject.toUpperCase()} (${s.rombel})`, 'title')],
    [cell('Dihitung langsung oleh TP Achievement Engine (RN-02). Nilai rata-rata mapel tidak mensubstitusi TP yang belum punya bukti.', 'instruction')],
    [cell(s.filterNotice || s.documentStatusBanner, bannerStyleForState(s.documentFinalizationState))],
    [
      cell('Nama Siswa', 'header'),
      cell('NIS', 'header'),
      cell('Kode TP', 'header'),
      cell('Deskripsi TP', 'header'),
      cell('Jumlah Bukti', 'header'),
      cell('Skor Capaian TP', 'header'),
      cell('Referensi KKTP', 'header'),
      cell('Klasifikasi Capaian', 'header'),
      cell('Kelengkapan Bukti', 'header'),
      cell('Diagnostik Relevan', 'header'),
    ],
  ];

  if (snap.tpAchievementRows.length === 0) {
    rows.push([
      cell('Belum ada data Capaian TP pada cakupan ekspor ini.', 'instruction', true),
    ]);
  } else {
    for (const r of snap.tpAchievementRows) {
      rows.push([
        cell(r.studentName, 'editableText', true),
        cell(r.nis, 'identityText', true),
        cell(r.tpKode, 'identityText', true),
        cell(r.tpDescription, 'textWrapped', true),
        cell(r.evidenceCount, 'numberInteger'),
        formatNullableScoreCell(r.achievementScore, true),
        cell(r.kktpSourceLabel, 'editableText', true),
        cell(
          r.classificationLabel,
          r.classificationLabel === 'Tercapai'
            ? 'statusFinal'
            : r.classificationLabel === 'Belum Tercapai'
            ? 'statusAlert'
            : 'editableText',
          true
        ),
        cell(r.completenessLabel, 'editableText', true),
        cell(r.diagnosticsText, 'textWrapped', true),
      ]);
    }
  }

  const lastRow = rows.length;
  return {
    name: REKAP_EXCEL_SHEET_NAMES.CAPAIAN_TP,
    rows,
    freezeRows: 4,
    autoFilterRange: `A4:J${lastRow}`,
    columnWidths: [24, 13, 12, 38, 13, 16, 22, 18, 18, 32],
    printSetup: { orientation: 'landscape', fitToWidth: 1, fitToHeight: 0 },
  };
}

function buildKelengkapanSheet(snap: GradeRecapExportSnapshot): XlsxWriteSheetSpec {
  const s = snap.summary;
  const rows: (string | number | null | undefined | XlsxWriteCell)[][] = [
    [cell(`KELENGKAPAN DATA & STATUS FINALISASI — ${s.subject.toUpperCase()} (${s.rombel})`, 'title')],
    [cell('Selaras dengan layanan kelengkapan RN-05. Tidak menggunakan persentase kelengkapan buatan.', 'instruction')],
    [cell(s.filterNotice || s.documentStatusBanner, bannerStyleForState(s.documentFinalizationState))],
    [
      cell('Nama Siswa', 'header'),
      cell('NIS', 'header'),
      cell('Status Kelengkapan', 'header'),
      cell('Status Finalisasi', 'header'),
      cell('Jumlah Pemblokir', 'header'),
      cell('Jumlah Peringatan', 'header'),
      cell('Penilaian Belum Terisi / Tertunda', 'header'),
      cell('TP Belum Punya Bukti', 'header'),
      cell('Penjelasan / Status Audit', 'header'),
    ],
  ];

  for (const r of snap.completenessRows) {
    rows.push([
      cell(r.studentName, 'editableText', true),
      cell(r.nis, 'identityText', true),
      cell(r.completenessStatusLabel, 'editableText', true),
      cell(r.finalizationStatusLabel, finalizationBadgeStyle(r.finalizationStatusLabel), true),
      cell(r.blockerCount, r.blockerCount > 0 ? 'statusAlert' : 'numberInteger'),
      cell(r.warningCount, r.warningCount > 0 ? 'warning' : 'numberInteger'),
      cell(r.missingAssessmentsText, 'textWrapped', true),
      cell(r.missingTpText, 'textWrapped', true),
      cell(r.explanationText, 'textWrapped', true),
    ]);
  }

  const lastRow = rows.length;
  return {
    name: REKAP_EXCEL_SHEET_NAMES.KELENGKAPAN,
    rows,
    freezeRows: 4,
    autoFilterRange: `A4:I${lastRow}`,
    columnWidths: [24, 13, 20, 17, 16, 16, 30, 24, 42],
    printSetup: { orientation: 'landscape', fitToWidth: 1, fitToHeight: 0 },
  };
}

function buildMetadataSheet(snap: GradeRecapExportSnapshot): XlsxWriteSheetSpec {
  const rows: (string | number | null | undefined | XlsxWriteCell)[][] = [
    [
      cell('kunci_metadata', 'header'),
      cell('keterangan', 'header'),
      cell('nilai_metadata', 'header'),
    ],
    ...snap.metadataEntries.map((entry) => [
      cell(entry.key, 'metadataText', true),
      cell(entry.label, 'identityText', true),
      cell(entry.value, 'metadataText', true),
    ]),
  ];

  return {
    name: REKAP_EXCEL_SHEET_NAMES.METADATA,
    rows,
    freezeRows: 1,
    columnWidths: [28, 32, 62],
    printSetup: { orientation: 'portrait', fitToWidth: 1, fitToHeight: 1 },
  };
}

export function buildRekapNilaiExcelSpec(
  exportSnapshot: GradeRecapExportSnapshot
): XlsxWorkbookBuildSpec {
  return {
    sheets: [
      buildRingkasanSheet(exportSnapshot),
      buildRekapSiswaSheet(exportSnapshot),
      buildRincianPenilaianSheet(exportSnapshot),
      buildCapaianTpSheet(exportSnapshot),
      buildKelengkapanSheet(exportSnapshot),
      buildMetadataSheet(exportSnapshot),
    ],
  };
}

export async function generateRekapNilaiExcelBytes(params: {
  exportSnapshot?: GradeRecapExportSnapshot;
  profile?: SchoolProfile;
  filterMode?: GradeRecapExportFilterMode;
  authorizedSchoolId?: string;
  actor?: FinalizationActorContext;
  generatedAtIso?: string;
  expectedContextScopeKey?: string;
  expectedSnapshotSignature?: string;
  requireActiveLicense?: boolean;
  fileName?: string;
}): Promise<ExcelExportGenerationResult> {
  let exportSnapshot = params.exportSnapshot;
  if (!exportSnapshot) {
    if (!params.profile) {
      return {
        ok: false,
        code: 'EXPORT_CONTEXT_NOT_AVAILABLE',
        message: 'Profil sekolah dan konteks kelas diperlukan untuk mengekspor Excel.',
      };
    }
    const prepRes = prepareGradeRecapExportSnapshot({
      profile: params.profile,
      filterMode: params.filterMode,
      authorizedSchoolId: params.authorizedSchoolId,
      actor: params.actor,
      generatedAtIso: params.generatedAtIso,
      expectedContextScopeKey: params.expectedContextScopeKey,
      expectedSnapshotSignature: params.expectedSnapshotSignature,
      requireActiveLicense: params.requireActiveLicense,
      actionLabel: 'mengunduh Rekap Nilai Excel (.xlsx)',
    });
    if (!prepRes.ok) {
      return prepRes;
    }
    exportSnapshot = prepRes.snapshot;
  }

  // Re-check staleness right before building workbook
  if (!verifyExportSnapshotUnchanged(exportSnapshot)) {
    return {
      ok: false,
      code: 'EXPORT_SNAPSHOT_STALE',
      message: 'Data nilai atau status finalisasi berubah saat menyiapkan berkas Excel. Ulangi ekspor untuk mengambil data terbaru.',
    };
  }

  try {
    const spec = buildRekapNilaiExcelSpec(exportSnapshot);
    let totalCells = 0;
    for (const sh of spec.sheets) {
      for (const r of sh.rows) totalCells += r.length;
    }
    if (totalCells > MAX_EXCEL_EXPORT_TOTAL_CELLS) {
      return {
        ok: false,
        code: 'EXPORT_MEMORY_LIMIT',
        message: 'Ukuran data ekspor melebihi batas aman memori browser untuk satu berkas Excel.',
      };
    }

    const bytes = await buildXlsxWorkbookBytes(spec);

    // Re-verify source data did not mutate while ZIP compression ran
    if (!verifyExportSnapshotUnchanged(exportSnapshot)) {
      return {
        ok: false,
        code: 'EXPORT_SNAPSHOT_STALE',
        message: 'Sumber data berubah selama proses pembuatan berkas Excel. Ekspor dibatalkan agar file tidak kadaluarsa.',
      };
    }

    return {
      ok: true,
      fileName: params.fileName || DEFAULT_REKAP_EXCEL_FILENAME,
      bytes,
      spec,
      exportSnapshot,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : '';
    return {
      ok: false,
      code: 'XLSX_GENERATION_FAILED',
      message: rawMsg
        ? `Gagal menyusun berkas Excel: ${rawMsg}`
        : 'Gagal menyusun berkas Excel Rekap Nilai.',
    };
  }
}

export async function downloadRekapNilaiExcel(params: {
  profile: SchoolProfile;
  filterMode?: GradeRecapExportFilterMode;
  authorizedSchoolId?: string;
  actor?: FinalizationActorContext;
  generatedAtIso?: string;
  expectedContextScopeKey?: string;
  expectedSnapshotSignature?: string;
  requireActiveLicense?: boolean;
  fileName?: string;
}): Promise<ExcelDownloadResult> {
  const gen = await generateRekapNilaiExcelBytes({
    ...params,
    requireActiveLicense: params.requireActiveLicense ?? true,
  });
  if (!gen.ok) {
    return gen;
  }

  try {
    const copyBuf = new ArrayBuffer(gen.bytes.byteLength);
    new Uint8Array(copyBuf).set(gen.bytes);
    const blob = new Blob([copyBuf], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    saveAs(blob, gen.fileName);
    return {
      ok: true,
      fileName: gen.fileName,
      byteLength: gen.bytes.byteLength,
      exportSnapshot: gen.exportSnapshot,
    };
  } catch {
    return {
      ok: false,
      code: 'EXPORT_GENERATION_FAILED',
      message: 'Berkas Excel berhasil dibuat, tetapi unduhan browser gagal dimulai.',
    };
  }
}
