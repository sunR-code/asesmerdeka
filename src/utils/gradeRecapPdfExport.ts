import { saveAs } from 'file-saver';
import type { FinalizationActorContext } from './gradeFinalizationService';
import {
  prepareGradeRecapExportSnapshot,
  sanitizeExportFilenameSegment,
  verifyExportSnapshotUnchanged,
  type GradeRecapExportErrorCode,
  type GradeRecapExportFilterMode,
  type GradeRecapExportSnapshot,
} from './gradeRecapExportSnapshot';
import type { SchoolProfile } from './schoolProfileStorage';
import {
  PDF_A4_LANDSCAPE,
  PDF_A4_PORTRAIT,
  PdfCodecError,
  PdfDocumentBuilder,
  type PdfTableCellValue,
  type PdfTone,
} from './pdfDocumentCodec';

export type PdfExportGenerationResult =
  | {
      readonly ok: true;
      readonly fileName: string;
      readonly bytes: Uint8Array;
      readonly pageCount: number;
      readonly exportSnapshot: GradeRecapExportSnapshot;
    }
  | {
      readonly ok: false;
      readonly code: GradeRecapExportErrorCode;
      readonly message: string;
    };

export type PdfDownloadResult =
  | {
      readonly ok: true;
      readonly fileName: string;
      readonly pageCount: number;
      readonly byteLength: number;
      readonly exportSnapshot: GradeRecapExportSnapshot;
    }
  | {
      readonly ok: false;
      readonly code: GradeRecapExportErrorCode;
      readonly message: string;
    };

export function buildClassPdfFilename(subject: string, rombel: string): string {
  const s = sanitizeExportFilenameSegment(subject, 'MataPelajaran');
  const r = sanitizeExportFilenameSegment(rombel, 'Kelas');
  return `Rekap_Nilai_Kelas_${s}_${r}.pdf`;
}

export function buildDetailedPdfFilename(subject: string, rombel: string): string {
  const s = sanitizeExportFilenameSegment(subject, 'MataPelajaran');
  const r = sanitizeExportFilenameSegment(rombel, 'Kelas');
  return `Rekap_Nilai_Terperinci_${s}_${r}.pdf`;
}

function bannerToneForDocumentState(
  state: GradeRecapExportSnapshot['summary']['documentFinalizationState']
): PdfTone {
  if (state === 'all_final') return 'final';
  if (state === 'simulated') return 'danger';
  return 'warning';
}

function toneForFinalizationLabel(label: 'FINAL' | 'DRAF' | 'SIMULASI'): PdfTone {
  if (label === 'FINAL') return 'final';
  if (label === 'SIMULASI') return 'danger';
  return 'draft';
}

function formatDecimalText(val: number | null, blankLabel = '—'): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return blankLabel;
  return Number.isInteger(val) ? String(val) : val.toFixed(2);
}

function resolveSnapshotForPdf(params: {
  exportSnapshot?: GradeRecapExportSnapshot;
  profile?: SchoolProfile;
  filterMode?: GradeRecapExportFilterMode;
  authorizedSchoolId?: string;
  actor?: FinalizationActorContext;
  generatedAtIso?: string;
  expectedContextScopeKey?: string;
  expectedSnapshotSignature?: string;
  requireActiveLicense?: boolean;
  actionLabel: string;
}):
  | { ok: true; exportSnapshot: GradeRecapExportSnapshot }
  | { ok: false; code: GradeRecapExportErrorCode; message: string } {
  if (params.exportSnapshot) {
    if (!verifyExportSnapshotUnchanged(params.exportSnapshot)) {
      return {
        ok: false,
        code: 'EXPORT_SNAPSHOT_STALE',
        message:
          'Data nilai atau status finalisasi berubah sejak snapshot ekspor dibuat. Muat ulang data lalu ulangi ekspor PDF.',
      };
    }
    return { ok: true, exportSnapshot: params.exportSnapshot };
  }

  if (!params.profile) {
    return {
      ok: false,
      code: 'EXPORT_CONTEXT_NOT_AVAILABLE',
      message: 'Profil sekolah dan konteks akademik diperlukan untuk membuat dokumen PDF.',
    };
  }

  const prep = prepareGradeRecapExportSnapshot({
    profile: params.profile,
    filterMode: params.filterMode,
    authorizedSchoolId: params.authorizedSchoolId,
    actor: params.actor,
    generatedAtIso: params.generatedAtIso,
    expectedContextScopeKey: params.expectedContextScopeKey,
    expectedSnapshotSignature: params.expectedSnapshotSignature,
    requireActiveLicense: params.requireActiveLicense,
    actionLabel: params.actionLabel,
  });
  if (!prep.ok) {
    return prep;
  }
  return { ok: true, exportSnapshot: prep.snapshot };
}

function buildSharedMetaPairs(
  snap: GradeRecapExportSnapshot
): { label: string; value: string }[] {
  const s = snap.summary;
  const pairs: { label: string; value: string }[] = [
    { label: 'Satuan Pendidikan', value: s.school.namaSekolah || '—' },
    { label: 'Tahun Ajaran', value: s.academicYear },
    { label: 'Mata Pelajaran', value: s.subject },
    { label: 'Semester', value: s.semester },
    { label: 'Kelas / Rombel', value: `${s.jenjang} · Kelas ${s.kelas} · ${s.rombel}` },
    { label: 'Tanggal Ekspor', value: s.generatedAtDisplay },
  ];
  if (s.school.namaGuru) {
    pairs.push({
      label: 'Guru Pengampu',
      value: s.school.nipGuru
        ? `${s.school.namaGuru} (NIP ${s.school.nipGuru})`
        : s.school.namaGuru,
    });
  }
  pairs.push({
    label: 'Cakupan Data',
    value:
      s.filterMode === 'finalized_only'
        ? `Hanya Siswa Final (${s.exportedStudentCount}/${s.totalActiveStudents} siswa)`
        : `Semua Siswa Aktif (${s.exportedStudentCount} siswa)`,
  });
  return pairs;
}

function buildFooterContextText(snap: GradeRecapExportSnapshot): string {
  const s = snap.summary;
  const parts = [
    s.subject,
    s.rombel,
    s.semester,
    s.academicYear,
    s.school.namaSekolah || 'AsesMerdeka',
    s.generatedAtDisplay,
  ];
  return parts.join(' · ');
}

export function generateRekapNilaiClassPdfBytes(params: {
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
}): PdfExportGenerationResult {
  const resolved = resolveSnapshotForPdf({
    ...params,
    actionLabel: 'mengunduh PDF Rekap Kelas',
  });
  if (!resolved.ok) return resolved;

  const snap = resolved.exportSnapshot;
  const s = snap.summary;

  try {
    const pdf = new PdfDocumentBuilder({
      pageSize: PDF_A4_PORTRAIT,
      marginLeft: 30,
      marginRight: 30,
      marginTop: 32,
      marginBottom: 26,
      footerHeight: 20,
      title: `Rekap Nilai Kelas ${s.subject} — ${s.rombel}`,
      author: s.school.namaGuru || 'AsesMerdeka',
      subject: `${s.subject} · ${s.rombel} · ${s.semester} · ${s.academicYear}`,
      footerLeftText: buildFooterContextText(snap),
    });

    pdf.drawDocumentHeader({
      instansiDinas: s.school.instansiDinas || undefined,
      namaSekolah: s.school.namaSekolah || undefined,
      alamatSekolah: s.school.alamatSekolah
        ? `${s.school.alamatSekolah}${s.school.kotaSekolah ? ` · ${s.school.kotaSekolah}` : ''}`
        : undefined,
      title: 'REKAP NILAI AKHIR MATA PELAJARAN (REKAP KELAS)',
      subtitle: `${s.subject} · Kelas ${s.rombel} · ${s.semester} · Tahun Ajaran ${s.academicYear}`,
      metaPairs: buildSharedMetaPairs(snap),
    });

    pdf.drawBanner(
      `${s.documentStatusBanner} — ${s.documentStatusDetail}`,
      bannerToneForDocumentState(s.documentFinalizationState)
    );
    if (s.filterNotice) {
      pdf.drawBanner(s.filterNotice, 'draft');
    }

    pdf.drawMetricStrip([
      { label: 'Siswa Diekspor', value: `${s.exportedStudentCount} / ${s.totalActiveStudents}` },
      { label: 'Siswa Final', value: String(s.finalizedCount) },
      { label: 'Siap Diperiksa', value: String(s.readyForReviewCount) },
      { label: 'Belum Lengkap / Kosong', value: String(s.incompleteCount + s.noDataCount) },
      { label: 'Penilaian Aktif', value: String(s.totalAssessments) },
      {
        label: 'Rata-Rata Nilai Valid',
        value: formatDecimalText(s.descriptiveStats.averageScore),
      },
    ]);

    pdf.drawSectionTitle(
      'Daftar Nilai Konsolidasi per Siswa',
      `Otoritas perhitungan: RN-02 (${s.calculationPolicyVersion}) · Ambang KKTP acuan: ${s.kktpThreshold} · Kebijakan bobot: ${s.activeWeightingModeLabel}`
    );

    const tableRows: (string | PdfTableCellValue)[][] = snap.studentRows.map((r) => [
      { text: String(r.no), align: 'center' },
      { text: r.nama, bold: true },
      { text: `${r.nis}${r.nisn && r.nisn !== '-' ? ` / ${r.nisn}` : ''}` },
      {
        text: formatDecimalText(r.finalScore),
        align: 'right',
        bold: r.finalScore !== null,
      },
      { text: r.predikatKKTP },
      { text: r.calculationStatusLabel },
      {
        text: r.reopenHistoryNote
          ? `${r.completenessStatusLabel} (${r.reopenHistoryNote})`
          : r.completenessStatusLabel,
      },
      {
        text: r.finalizationStatusLabel,
        align: 'center',
        bold: true,
        tone: toneForFinalizationLabel(r.finalizationStatusLabel),
      },
    ]);

    pdf.drawTable({
      fontSize: 7.4,
      headerFontSize: 7.5,
      cellPaddingX: 3.5,
      cellPaddingY: 4,
      repeatHeaderOnPageBreak: true,
      columns: [
        { header: 'No', widthPt: 24, align: 'center' },
        { header: 'Nama Siswa', widthPt: 130 },
        { header: 'NIS / NISN', widthPt: 75 },
        { header: 'Nilai Akhir', widthPt: 48, align: 'right' },
        { header: 'Predikat KKTP', widthPt: 64 },
        { header: 'Status Hitung', widthPt: 68 },
        { header: 'Kelengkapan', widthPt: 68 },
        { header: 'Finalisasi', widthPt: 58, align: 'center' },
      ],
      rows: tableRows,
    });

    if (s.importantWarnings.length > 0) {
      pdf.drawSectionTitle(
        'Ringkasan Peringatan & Kelengkapan',
        'Catatan diagnostik yang terdeteksi dari data akademik aktif (tanpa menyembunyikan masalah pemblokir).'
      );
      pdf.drawBulletList(s.importantWarnings, 7.6);
    }

    const bytes = pdf.toPdfBytes();
    if (!verifyExportSnapshotUnchanged(snap)) {
      return {
        ok: false,
        code: 'EXPORT_SNAPSHOT_STALE',
        message: 'Data nilai berubah selama penyusunan PDF. Ulangi ekspor untuk memastikan konsistensi.',
      };
    }

    return {
      ok: true,
      fileName: params.fileName || buildClassPdfFilename(s.subject, s.rombel),
      bytes,
      pageCount: pdf.getPageCount(),
      exportSnapshot: snap,
    };
  } catch (err) {
    if (err instanceof PdfCodecError) {
      return {
        ok: false,
        code: err.code,
        message: err.message,
      };
    }
    return {
      ok: false,
      code: 'PDF_LAYOUT_FAILED',
      message: 'Gagal menyusun tata letak PDF Rekap Kelas.',
    };
  }
}

export function generateRekapNilaiDetailedPdfBytes(params: {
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
}): PdfExportGenerationResult {
  const resolved = resolveSnapshotForPdf({
    ...params,
    actionLabel: 'mengunduh PDF Rekap Terperinci',
  });
  if (!resolved.ok) return resolved;

  const snap = resolved.exportSnapshot;
  const s = snap.summary;

  try {
    const pdf = new PdfDocumentBuilder({
      pageSize: PDF_A4_LANDSCAPE,
      marginLeft: 30,
      marginRight: 30,
      marginTop: 30,
      marginBottom: 24,
      footerHeight: 20,
      title: `Rekap Nilai Terperinci ${s.subject} — ${s.rombel}`,
      author: s.school.namaGuru || 'AsesMerdeka',
      subject: `${s.subject} · ${s.rombel} · ${s.semester} · ${s.academicYear}`,
      footerLeftText: buildFooterContextText(snap),
    });

    pdf.drawDocumentHeader({
      instansiDinas: s.school.instansiDinas || undefined,
      namaSekolah: s.school.namaSekolah || undefined,
      alamatSekolah: s.school.alamatSekolah
        ? `${s.school.alamatSekolah}${s.school.kotaSekolah ? ` · ${s.school.kotaSekolah}` : ''}`
        : undefined,
      title: 'LAPORAN REKAP NILAI TERPERINCI (PENILAIAN, CAPAIAN TP & KELENGKAPAN)',
      subtitle: `${s.subject} · Kelas ${s.rombel} · ${s.semester} · Tahun Ajaran ${s.academicYear}`,
      metaPairs: buildSharedMetaPairs(snap),
    });

    pdf.drawBanner(
      `${s.documentStatusBanner} — ${s.documentStatusDetail}`,
      bannerToneForDocumentState(s.documentFinalizationState)
    );
    if (s.filterNotice) {
      pdf.drawBanner(s.filterNotice, 'draft');
    }

    pdf.drawMetricStrip([
      { label: 'Siswa Diekspor', value: `${s.exportedStudentCount} / ${s.totalActiveStudents}` },
      { label: 'Final / Draf', value: `${s.finalizedCount} / ${s.nonFinalizedCount}` },
      { label: 'Siap Diperiksa', value: String(s.readyForReviewCount) },
      { label: 'Belum Lengkap / Kosong', value: String(s.incompleteCount + s.noDataCount) },
      { label: 'Pemblokir / Peringatan', value: `${s.totalBlockerCount} / ${s.totalWarningCount}` },
      {
        label: 'Rata-Rata Nilai Valid',
        value: formatDecimalText(s.descriptiveStats.averageScore),
      },
    ]);

    // Section 1: Roster Summary
    pdf.drawSectionTitle(
      '1. Ringkasan Nilai Akhir Mata Pelajaran per Siswa',
      `Kebijakan pembobotan: ${s.activeWeightingModeLabel} · Ambang KKTP acuan: ${s.kktpThreshold}`
    );
    pdf.drawTable({
      fontSize: 7.4,
      cellPaddingX: 4,
      cellPaddingY: 3.5,
      columns: [
        { header: 'No', widthPt: 26, align: 'center' },
        { header: 'Nama Siswa', widthPt: 170 },
        { header: 'NIS / NISN', widthPt: 95 },
        { header: 'Nilai Akhir', widthPt: 60, align: 'right' },
        { header: 'Predikat KKTP', widthPt: 95 },
        { header: 'Status Perhitungan', widthPt: 105 },
        { header: 'Kelengkapan', widthPt: 115 },
        { header: 'Finalisasi', widthPt: 115, align: 'center' },
      ],
      rows: snap.studentRows.map((r) => [
        { text: String(r.no), align: 'center' },
        { text: r.nama, bold: true },
        { text: `${r.nis}${r.nisn && r.nisn !== '-' ? ` / ${r.nisn}` : ''}` },
        { text: formatDecimalText(r.finalScore), align: 'right', bold: r.finalScore !== null },
        { text: r.predikatKKTP },
        { text: r.calculationStatusLabel },
        { text: r.completenessStatusLabel },
        {
          text: r.reopenHistoryNote
            ? `${r.finalizationStatusLabel} (${r.reopenHistoryNote})`
            : r.finalizationStatusLabel,
          align: 'center',
          bold: true,
          tone: toneForFinalizationLabel(r.finalizationStatusLabel),
        },
      ]),
    });

    // Section 2: Student-grouped Assessment Breakdown
    if (!s.isSimulatedData) {
      pdf.drawSectionTitle(
        '2. Rincian Penilaian Terkelompok per Siswa',
        'Setiap baris menampilkan penilaian dengan sumber (Otomatis / Manual / Impor Excel), skor asli vs ternormalisasi (0-100), relasi reassessment, dan tautan TP tanpa menggandakan asesmen multi-TP.'
      );

      for (const st of snap.studentRows) {
        const studentAssessRows = snap.assessmentDetailRows.filter(
          (d) => d.studentName === st.nama && d.nis === st.nis
        );
        pdf.drawBanner(
          `${st.no}. ${st.nama} (NIS ${st.nis}) · Nilai Akhir: ${formatDecimalText(
            st.finalScore
          )} (${st.predikatKKTP}) · Status: ${st.finalizationStatusLabel}`,
          toneForFinalizationLabel(st.finalizationStatusLabel)
        );

        if (studentAssessRows.length === 0) {
          pdf.drawBulletList(['Belum ada catatan penilaian untuk siswa ini.'], 7.4);
          continue;
        }

        pdf.drawTable({
          fontSize: 7,
          headerFontSize: 7.2,
          cellPaddingX: 3.2,
          cellPaddingY: 3.2,
          columns: [
            { header: 'Penilaian', widthPt: 155 },
            { header: 'Tanggal', widthPt: 62 },
            { header: 'Sumber Nilai', widthPt: 105 },
            { header: 'Skor Asli / Maks', widthPt: 68, align: 'right' },
            { header: 'Skala 100', widthPt: 54, align: 'right' },
            { header: 'Bobot', widthPt: 40, align: 'right' },
            { header: 'Status', widthPt: 68 },
            { header: 'TP Terkait', widthPt: 78 },
            { header: 'Inklusi & Keterangan', widthPt: 151 },
          ],
          rows: studentAssessRows.map((d) => [
            { text: d.assessmentTitle, bold: !d.isExcludedFromCalculation },
            { text: d.assessmentDate },
            { text: d.sourceTypeLabel },
            {
              text:
                d.rawScore !== null && d.maxScore !== null
                  ? `${formatDecimalText(d.rawScore)} / ${formatDecimalText(d.maxScore)}`
                  : d.maxScore !== null
                  ? `— / ${formatDecimalText(d.maxScore)}`
                  : '—',
              align: 'right',
            },
            { text: formatDecimalText(d.normalizedScore), align: 'right' },
            { text: formatDecimalText(d.appliedWeight), align: 'right' },
            { text: d.scoreStatusLabel },
            { text: d.tpAssociations },
            {
              text: `${d.inclusionStatusLabel}. ${d.exclusionOrReassessmentNote}`,
              tone: d.isExcludedFromCalculation ? 'muted' : 'default',
            },
          ]),
        });
      }

      // Section 3: Independent TP Achievement Results
      pdf.drawSectionTitle(
        '3. Capaian Tujuan Pembelajaran (TP) Independen',
        'Dihitung terpisah oleh TP Achievement Engine (RN-02); rata-rata mata pelajaran tidak pernah mensubstitusi TP yang kosong.'
      );
      if (snap.tpAchievementRows.length === 0) {
        pdf.drawBulletList(['Belum ada Tujuan Pembelajaran atau bukti capaian TP pada konteks ini.'], 7.6);
      } else {
        pdf.drawTable({
          fontSize: 7,
          headerFontSize: 7.2,
          cellPaddingX: 3.2,
          cellPaddingY: 3.2,
          columns: [
            { header: 'Siswa', widthPt: 115 },
            { header: 'TP', widthPt: 52 },
            { header: 'Deskripsi TP', widthPt: 165 },
            { header: 'Bukti', widthPt: 38, align: 'center' },
            { header: 'Skor TP', widthPt: 52, align: 'right' },
            { header: 'KKTP', widthPt: 80 },
            { header: 'Klasifikasi', widthPt: 82 },
            { header: 'Kelengkapan', widthPt: 82 },
            { header: 'Diagnostik', widthPt: 115 },
          ],
          rows: snap.tpAchievementRows.map((t) => [
            { text: `${t.studentName} (${t.nis})` },
            { text: t.tpKode, bold: true },
            { text: t.tpDescription },
            { text: String(t.evidenceCount), align: 'center' },
            { text: formatDecimalText(t.achievementScore), align: 'right' },
            { text: t.kktpSourceLabel },
            {
              text: t.classificationLabel,
              tone:
                t.classificationLabel === 'Tercapai'
                  ? 'final'
                  : t.classificationLabel === 'Belum Tercapai'
                  ? 'danger'
                  : 'warning',
            },
            { text: t.completenessLabel },
            { text: t.diagnosticsText },
          ]),
        });
      }
    }

    // Section 4: Completeness & Review Information
    pdf.drawSectionTitle(
      '4. Informasi Kelengkapan & Tinjauan Finalisasi (RN-05)',
      'Menampilkan status kelengkapan dan finalisasi per siswa sesuai pemeriksaan domain.'
    );
    pdf.drawTable({
      fontSize: 7,
      headerFontSize: 7.2,
      cellPaddingX: 3.2,
      cellPaddingY: 3.2,
      columns: [
        { header: 'Siswa', widthPt: 118 },
        { header: 'Kelengkapan', widthPt: 88 },
        { header: 'Finalisasi', widthPt: 68, align: 'center' },
        { header: 'Pemblokir', widthPt: 54, align: 'center' },
        { header: 'Peringatan', widthPt: 58, align: 'center' },
        { header: 'Penilaian Belum Diisi', widthPt: 125 },
        { header: 'TP Kurang Bukti', widthPt: 100 },
        { header: 'Penjelasan / Catatan Audit', widthPt: 170 },
      ],
      rows: snap.completenessRows.map((c) => [
        { text: `${c.studentName} (${c.nis})` },
        { text: c.completenessStatusLabel },
        {
          text: c.finalizationStatusLabel,
          align: 'center',
          bold: true,
          tone: toneForFinalizationLabel(c.finalizationStatusLabel),
        },
        {
          text: String(c.blockerCount),
          align: 'center',
          tone: c.blockerCount > 0 ? 'danger' : 'default',
        },
        {
          text: String(c.warningCount),
          align: 'center',
          tone: c.warningCount > 0 ? 'warning' : 'default',
        },
        { text: c.missingAssessmentsText },
        { text: c.missingTpText },
        { text: c.explanationText },
      ]),
    });

    if (s.importantWarnings.length > 0) {
      pdf.drawSectionTitle('Catatan Diagnostik Penting');
      pdf.drawBulletList(s.importantWarnings, 7.5);
    }

    const bytes = pdf.toPdfBytes();
    if (!verifyExportSnapshotUnchanged(snap)) {
      return {
        ok: false,
        code: 'EXPORT_SNAPSHOT_STALE',
        message: 'Data nilai berubah selama penyusunan PDF Terperinci. Ulangi ekspor untuk memastikan konsistensi.',
      };
    }

    return {
      ok: true,
      fileName: params.fileName || buildDetailedPdfFilename(s.subject, s.rombel),
      bytes,
      pageCount: pdf.getPageCount(),
      exportSnapshot: snap,
    };
  } catch (err) {
    if (err instanceof PdfCodecError) {
      return {
        ok: false,
        code: err.code,
        message: err.message,
      };
    }
    return {
      ok: false,
      code: 'PDF_LAYOUT_FAILED',
      message: 'Gagal menyusun tata letak PDF Rekap Nilai Terperinci.',
    };
  }
}

export function downloadRekapNilaiClassPdf(params: {
  profile: SchoolProfile;
  filterMode?: GradeRecapExportFilterMode;
  authorizedSchoolId?: string;
  actor?: FinalizationActorContext;
  generatedAtIso?: string;
  expectedContextScopeKey?: string;
  expectedSnapshotSignature?: string;
  requireActiveLicense?: boolean;
  fileName?: string;
}): PdfDownloadResult {
  const gen = generateRekapNilaiClassPdfBytes({
    ...params,
    requireActiveLicense: params.requireActiveLicense ?? true,
  });
  if (!gen.ok) return gen;

  try {
    const copyBuf = new ArrayBuffer(gen.bytes.byteLength);
    new Uint8Array(copyBuf).set(gen.bytes);
    const blob = new Blob([copyBuf], { type: 'application/pdf' });
    saveAs(blob, gen.fileName);
    return {
      ok: true,
      fileName: gen.fileName,
      pageCount: gen.pageCount,
      byteLength: gen.bytes.byteLength,
      exportSnapshot: gen.exportSnapshot,
    };
  } catch {
    return {
      ok: false,
      code: 'EXPORT_GENERATION_FAILED',
      message: 'PDF Rekap Kelas berhasil dibuat, tetapi unduhan browser gagal dimulai.',
    };
  }
}

export function downloadRekapNilaiDetailedPdf(params: {
  profile: SchoolProfile;
  filterMode?: GradeRecapExportFilterMode;
  authorizedSchoolId?: string;
  actor?: FinalizationActorContext;
  generatedAtIso?: string;
  expectedContextScopeKey?: string;
  expectedSnapshotSignature?: string;
  requireActiveLicense?: boolean;
  fileName?: string;
}): PdfDownloadResult {
  const gen = generateRekapNilaiDetailedPdfBytes({
    ...params,
    requireActiveLicense: params.requireActiveLicense ?? true,
  });
  if (!gen.ok) return gen;

  try {
    const copyBuf = new ArrayBuffer(gen.bytes.byteLength);
    new Uint8Array(copyBuf).set(gen.bytes);
    const blob = new Blob([copyBuf], { type: 'application/pdf' });
    saveAs(blob, gen.fileName);
    return {
      ok: true,
      fileName: gen.fileName,
      pageCount: gen.pageCount,
      byteLength: gen.bytes.byteLength,
      exportSnapshot: gen.exportSnapshot,
    };
  } catch {
    return {
      ok: false,
      code: 'EXPORT_GENERATION_FAILED',
      message: 'PDF Rekap Terperinci berhasil dibuat, tetapi unduhan browser gagal dimulai.',
    };
  }
}
