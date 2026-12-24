import type {
  GradeAssessmentDefinition,
  GradeRecapRecord,
  GradeScoreStatus,
} from '../types/gradeRecapLedger';
import type { PredikatKKTP, SiswaItem } from '../types/kelasHarian';
import type {
  AssessmentCalculationBreakdownItem,
  CalculationDiagnostic,
  SubjectGradeCalculationStatus,
  TPAchievementResult,
} from '../types/gradeCalculation';
import {
  evaluateClassCompletenessAndReadiness,
  FINALIZATION_POLICY_VERSION,
  getFinalizationStatusLabel,
  getStudentFinalizationHistory,
  type ClassCompletenessAndReadinessReport,
  type FinalizationActorContext,
} from './gradeFinalizationService';
import {
  formatDiagnosticForTeacher,
  formatScoreStatusLabel,
  formatSourceLabel,
  formatWeightingModeLabel,
  loadRekapNilaiContextSnapshot,
  type RekapNilaiContextSnapshot,
} from './gradeRecapService';
import { sha256Hex } from './gradeExcelImportService';
import { isNilaiItemFinalized } from './gradeFinalizationGuard';
import { requireActiveLicenseForAction } from './licenseManager';
import type { CustomTPItem, SchoolProfile } from './schoolProfileStorage';

export const GRADE_RECAP_EXPORT_VERSION = 'asesmerdeka_rn06_v1' as const;

export type GradeRecapExportFilterMode = 'all_students' | 'finalized_only';

export type GradeRecapExportErrorCode =
  | 'EXPORT_CONTEXT_NOT_AVAILABLE'
  | 'EXPORT_UNAUTHORIZED'
  | 'EXPORT_SNAPSHOT_STALE'
  | 'EXPORT_NO_DATA'
  | 'EXPORT_GENERATION_FAILED'
  | 'EXPORT_MEMORY_LIMIT'
  | 'PDF_LAYOUT_FAILED'
  | 'XLSX_GENERATION_FAILED'
  | 'INVALID_EXPORT_DATA';

export type DocumentFinalizationState =
  | 'simulated'
  | 'all_final'
  | 'mixed'
  | 'all_draft';

export interface ExportSchoolIdentity {
  readonly instansiDinas: string;
  readonly namaSekolah: string;
  readonly alamatSekolah: string;
  readonly kotaSekolah: string;
  readonly namaGuru: string;
  readonly nipGuru: string;
}

export interface ExportDescriptiveSubjectStats {
  readonly studentsWithScoreCount: number;
  readonly averageScore: number | null;
  readonly highestScore: number | null;
  readonly lowestScore: number | null;
  readonly kktpAchievedCount: number;
}

export interface ExportStudentSummaryRow {
  readonly no: number;
  readonly internalSiswaId: string;
  readonly nama: string;
  readonly nis: string;
  readonly nisn: string;
  readonly finalScore: number | null;
  readonly predikatKKTP: PredikatKKTP;
  readonly kktpThreshold: number;
  readonly calculationStatus: SubjectGradeCalculationStatus | 'simulated';
  readonly calculationStatusLabel: string;
  readonly isFinalized: boolean;
  readonly finalizedAt: string;
  readonly finalizationStatusLabel: 'FINAL' | 'DRAF' | 'SIMULASI';
  readonly reopenHistoryNote: string;
  readonly completenessStatusLabel: string;
  readonly blockerCount: number;
  readonly warningCount: number;
}

export interface ExportAssessmentDetailRow {
  readonly studentName: string;
  readonly nis: string;
  readonly assessmentId: string;
  readonly assessmentTitle: string;
  readonly assessmentDate: string;
  readonly sourceTypeLabel: string;
  readonly rawScore: number | null;
  readonly maxScore: number | null;
  readonly normalizedScore: number | null;
  readonly appliedWeight: number | null;
  readonly scoreStatus: GradeScoreStatus | 'missing' | 'simulated';
  readonly scoreStatusLabel: string;
  readonly tpAssociations: string;
  readonly inclusionStatusLabel: string;
  readonly isExcludedFromCalculation: boolean;
  readonly exclusionOrReassessmentNote: string;
}

export interface ExportTpAchievementRow {
  readonly studentName: string;
  readonly nis: string;
  readonly tpId: string;
  readonly tpKode: string;
  readonly tpDescription: string;
  readonly evidenceCount: number;
  readonly achievementScore: number | null;
  readonly kktpThreshold: number;
  readonly kktpSourceLabel: string;
  readonly classificationLabel: string;
  readonly completenessLabel: string;
  readonly usedLegacySummaryFallback: boolean;
  readonly diagnosticsText: string;
}

export interface ExportCompletenessRow {
  readonly studentName: string;
  readonly nis: string;
  readonly completenessStatusLabel: string;
  readonly finalizationStatusLabel: 'FINAL' | 'DRAF' | 'SIMULASI';
  readonly blockerCount: number;
  readonly warningCount: number;
  readonly missingAssessmentsText: string;
  readonly missingTpText: string;
  readonly explanationText: string;
}

export interface ExportMetadataEntry {
  readonly key: string;
  readonly label: string;
  readonly value: string;
}

export interface GradeRecapExportSummary {
  readonly exportVersion: typeof GRADE_RECAP_EXPORT_VERSION;
  readonly generatedAtIso: string;
  readonly generatedAtDisplay: string;
  readonly school: ExportSchoolIdentity;
  readonly academicYear: string;
  readonly semester: string;
  readonly semesterCode: 'sem1' | 'sem2';
  readonly subject: string;
  readonly rombel: string;
  readonly jenjang: string;
  readonly kelas: string;
  readonly isSimulatedData: boolean;
  readonly filterMode: GradeRecapExportFilterMode;
  readonly filterNotice: string;
  readonly documentFinalizationState: DocumentFinalizationState;
  readonly documentStatusBanner: string;
  readonly documentStatusDetail: string;
  readonly totalActiveStudents: number;
  readonly exportedStudentCount: number;
  readonly archivedStudentCount: number;
  readonly totalAssessments: number;
  readonly finalizedCount: number;
  readonly nonFinalizedCount: number;
  readonly incompleteCount: number;
  readonly noDataCount: number;
  readonly readyForReviewCount: number;
  readonly totalBlockerCount: number;
  readonly totalWarningCount: number;
  readonly activeWeightingModeLabel: string;
  readonly kktpThreshold: number;
  readonly descriptiveStats: ExportDescriptiveSubjectStats;
  readonly importantWarnings: readonly string[];
  readonly calculationPolicyVersion: string;
  readonly finalizationPolicyVersion: string;
}

export interface GradeRecapExportSnapshot {
  readonly profile: SchoolProfile;
  readonly contextScopeKey: string;
  readonly snapshotSignature: string;
  readonly persistedLedgerUpdatedAt: string | null;
  readonly summary: GradeRecapExportSummary;
  readonly studentRows: readonly ExportStudentSummaryRow[];
  readonly assessmentDetailRows: readonly ExportAssessmentDetailRow[];
  readonly tpAchievementRows: readonly ExportTpAchievementRow[];
  readonly completenessRows: readonly ExportCompletenessRow[];
  readonly metadataEntries: readonly ExportMetadataEntry[];
  readonly rawSnapshot: RekapNilaiContextSnapshot;
  readonly finalizationReport: ClassCompletenessAndReadinessReport;
}

export type PrepareExportSnapshotResult =
  | { readonly ok: true; readonly snapshot: GradeRecapExportSnapshot }
  | { readonly ok: false; readonly code: GradeRecapExportErrorCode; readonly message: string };

function formatDisplayTimestamp(iso: string): string {
  const clean = (iso || '').trim();
  if (!clean) return '—';
  const match = clean.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (match) {
    return `${match[3]}-${match[2]}-${match[1]} ${match[4]}:${match[5]} UTC`;
  }
  return clean.slice(0, 19).replace('T', ' ');
}

function formatSubjectStatusLabel(status: SubjectGradeCalculationStatus | 'simulated'): string {
  switch (status) {
    case 'complete':
      return 'Lengkap';
    case 'partial':
      return 'Sebagian';
    case 'insufficient_data':
      return 'Belum Mencukupi';
    case 'invalid_data':
      return 'Skor Bermasalah';
    case 'invalid_configuration':
      return 'Konfigurasi Bermasalah';
    case 'invalid_context':
      return 'Konteks Tidak Cocok';
    case 'simulated':
    default:
      return 'Data Simulasi Contoh';
  }
}

function formatTpClassificationLabel(res: TPAchievementResult): string {
  switch (res.achievementClassification) {
    case 'achieved':
      return 'Tercapai';
    case 'not_achieved':
      return 'Belum Tercapai';
    case 'exempt':
      return 'Dikecualikan';
    case 'insufficient_evidence':
    default:
      return 'Bukti Belum Cukup';
  }
}

function formatTpCompletenessLabel(res: TPAchievementResult): string {
  switch (res.completeness) {
    case 'complete':
      return 'Lengkap';
    case 'partial':
      return 'Sebagian';
    case 'insufficient_evidence':
      return 'Bukti Terbatas';
    case 'exempt_only':
      return 'Dikecualikan';
    case 'invalid_data':
      return 'Skor Bermasalah';
    case 'invalid_configuration':
      return 'Konfigurasi Bermasalah';
    case 'invalid_context':
      return 'Konteks Tidak Cocok';
    case 'no_evidence':
    default:
      return 'Belum Ada Bukti';
  }
}

function formatInclusionLabel(item: AssessmentCalculationBreakdownItem): string {
  switch (item.inclusionStatus) {
    case 'included':
      return 'Masuk Perhitungan';
    case 'included_legacy_fallback':
      return 'Masuk Perhitungan (Fallback Ringkasan)';
    case 'excluded_duplicate_legacy_summary':
      return 'Dikecualikan (Sudah Terwakili Bukti Terperinci)';
    case 'excluded_non_final_grade':
      return 'Khusus Capaian TP (Tidak Masuk Nilai Akhir)';
    case 'excluded_absent':
      return 'Dikecualikan (Tidak Mengikuti)';
    case 'excluded_exempt':
      return 'Dikecualikan (Dispensasi Resmi)';
    case 'excluded_not_assessed':
      return 'Dikecualikan (Belum Dinilai)';
    case 'excluded_invalid_score':
      return 'Ditolak (Skor Tidak Valid)';
    case 'excluded_invalid_weight':
      return 'Ditolak (Bobot Tidak Valid)';
    case 'excluded_invalid_assessment':
      return 'Ditolak (Definisi Penilaian Invalid)';
    case 'excluded_ambiguous_components':
      return 'Ditolak (Komponen Ambigu)';
    case 'excluded_invalid_context':
      return 'Ditolak (Lintas Konteks)';
    case 'excluded_invalid_tp_relationship':
      return 'Ditolak (Relasi TP Tidak Valid)';
    default:
      return 'Tidak Dihitung';
  }
}

function resolveTpCodesText(
  tpIds: readonly string[],
  tpById: ReadonlyMap<string, CustomTPItem>
): string {
  if (!tpIds || tpIds.length === 0) return 'Umum Mapel';
  return tpIds
    .map((id) => tpById.get(id)?.kode || id)
    .join(', ');
}

function computeSnapshotSignature(params: {
  rawSnapshot: RekapNilaiContextSnapshot;
  filterMode: GradeRecapExportFilterMode;
}): string {
  const { rawSnapshot, filterMode } = params;
  const payload = {
    version: GRADE_RECAP_EXPORT_VERSION,
    scopeKey: rawSnapshot.academicContext.scopeKey,
    filterMode,
    isSimulatedData: rawSnapshot.isSimulatedData,
    persistedLedgerUpdatedAt: rawSnapshot.persistedLedgerExists
      ? rawSnapshot.ledger.updatedAt
      : null,
    bobotPolicy: rawSnapshot.kelasHarian?.bobotNilai || null,
    students: rawSnapshot.activeStudents.map((s) => {
      const n = rawSnapshot.nilaiByStudentId[s.id];
      return {
        id: s.id,
        nis: s.nis,
        statusRapor: n?.statusRapor || null,
        finalizedAt: n?.finalizedAt || null,
        nilaiAkhir: n?.nilaiAkhir ?? null,
      };
    }),
    assessments: rawSnapshot.ledger.assessments
      .map((a) => ({
        id: a.id,
        title: a.title,
        defaultMaxScore: a.defaultMaxScore,
        weight: a.weight ?? null,
        contributesToFinalGrade: a.contributesToFinalGrade !== false,
        archived: Boolean(a.archived),
        tpIds: [...a.tpIds].sort(),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    records: rawSnapshot.ledger.records
      .map((r) => ({
        id: r.id,
        siswaId: r.siswaId,
        assessmentId: r.assessmentId,
        scoreStatus: r.scoreStatus,
        rawScore: r.rawScore,
        maxScore: r.maxScore,
        attemptRole: r.attemptRole,
        updatedAt: r.updatedAt,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    tpIds: rawSnapshot.tpList.map((t) => `${t.id}:${t.kktpMinTuntas ?? ''}`),
  };
  return `exsig_${sha256Hex(new TextEncoder().encode(JSON.stringify(payload))).slice(0, 32)}`;
}

function formatReassessmentNote(item: AssessmentCalculationBreakdownItem): string {
  const rr = item.reassessmentResolution;
  const parts: string[] = [];
  if (rr?.reassessmentSelected) {
    const orig = rr.originalRecord;
    const origDesc =
      orig && orig.rawScore !== null
        ? `menggantikan skor awal ${orig.rawScore}/${orig.maxScore}`
        : 'menggantikan percobaan awal';
    parts.push(`Nilai reassessment terbaru dipakai (${origDesc})`);
  }
  if (rr?.fallbackUsedAfterInvalidReassessment) {
    parts.push('Menggunakan skor awal karena catatan reassessment tidak valid');
  }
  if (item.exclusionReason) {
    parts.push(item.exclusionReason);
  }
  return parts.join('; ') || (item.included ? 'Skor aktif terhitung' : 'Tidak masuk perhitungan');
}

function buildDiagnosticsText(diags: readonly CalculationDiagnostic[]): string {
  if (!diags || diags.length === 0) return '—';
  return diags
    .map((d) => formatDiagnosticForTeacher(d).title)
    .filter((val, idx, arr) => arr.indexOf(val) === idx)
    .join('; ');
}

export function sanitizeExportFilenameSegment(raw: string, fallback = 'Kelas'): string {
  const cleaned = (raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 42);
  return cleaned || fallback;
}

export function prepareGradeRecapExportSnapshot(params: {
  profile: SchoolProfile;
  filterMode?: GradeRecapExportFilterMode;
  authorizedSchoolId?: string;
  actor?: FinalizationActorContext;
  generatedAtIso?: string;
  expectedContextScopeKey?: string;
  expectedSnapshotSignature?: string;
  requireActiveLicense?: boolean;
  actionLabel?: string;
}): PrepareExportSnapshotResult {
  const {
    profile,
    filterMode = 'all_students',
    authorizedSchoolId,
    actor,
    requireActiveLicense = false,
  } = params;

  if (requireActiveLicense) {
    const licensed = requireActiveLicenseForAction(
      params.actionLabel || 'mengunduh dokumen Rekap Nilai'
    );
    if (!licensed) {
      return {
        ok: false,
        code: 'EXPORT_UNAUTHORIZED',
        message:
          'Mode Pratinjau: Aktifkan Lisensi AsesMerdeka terlebih dahulu sebelum mengunduh dokumen Rekap Nilai.',
      };
    }
  }

  if (actor?.actorRole === 'student' || actor?.actorRole === 'guest') {
    return {
      ok: false,
      code: 'EXPORT_UNAUTHORIZED',
      message: 'Peran pengguna saat ini tidak berwenang mengekspor dokumen Rekap Nilai kelas.',
    };
  }

  if (actor?.actorName !== undefined && actor.actorName.trim().length === 0) {
    return {
      ok: false,
      code: 'EXPORT_UNAUTHORIZED',
      message: 'Identitas pengguna aktif tidak valid untuk mengekspor Rekap Nilai.',
    };
  }

  if (
    !profile ||
    !profile.tahunAjaran?.trim() ||
    !profile.semester?.trim() ||
    !profile.mataPelajaranUtama?.trim() ||
    !profile.rombelAktif?.trim()
  ) {
    return {
      ok: false,
      code: 'EXPORT_CONTEXT_NOT_AVAILABLE',
      message: 'Konteks akademik (Tahun Ajaran, Semester, Mata Pelajaran, atau Rombel) belum lengkap.',
    };
  }

  // Load purely read-only consolidated snapshot + RN-05 readiness
  const rawSnapshot = loadRekapNilaiContextSnapshot(profile);

  if (
    authorizedSchoolId &&
    authorizedSchoolId.trim() !== rawSnapshot.academicContext.schoolId
  ) {
    return {
      ok: false,
      code: 'EXPORT_UNAUTHORIZED',
      message: 'Akses sekolah/workspace tidak cocok dengan konteks kelas yang akan diekspor.',
    };
  }

  if (
    profile.schoolId &&
    profile.schoolId.trim() !== rawSnapshot.academicContext.schoolId
  ) {
    return {
      ok: false,
      code: 'EXPORT_UNAUTHORIZED',
      message: 'Identitas sekolah pada profil aktif tidak sesuai dengan data konteks yang dimuat.',
    };
  }

  if (
    params.expectedContextScopeKey &&
    params.expectedContextScopeKey !== rawSnapshot.academicContext.scopeKey
  ) {
    return {
      ok: false,
      code: 'EXPORT_SNAPSHOT_STALE',
      message: 'Konteks akademik berubah sebelum ekspor dimulai. Muat ulang data lalu coba lagi.',
    };
  }

  const snapshotSignature = computeSnapshotSignature({
    rawSnapshot,
    filterMode,
  });

  if (
    params.expectedSnapshotSignature &&
    params.expectedSnapshotSignature !== snapshotSignature
  ) {
    return {
      ok: false,
      code: 'EXPORT_SNAPSHOT_STALE',
      message: 'Data nilai atau status finalisasi telah berubah. Muat ulang pratinjau ekspor terlebih dahulu.',
    };
  }

  const finalizationReport = evaluateClassCompletenessAndReadiness(rawSnapshot);
  const generatedAtIso = params.generatedAtIso || new Date().toISOString();
  const generatedAtDisplay = formatDisplayTimestamp(generatedAtIso);

  const tpById = new Map<string, CustomTPItem>();
  for (const tp of rawSnapshot.tpList) {
    const key = (tp.id || tp.kode || '').trim();
    if (key) tpById.set(key, tp);
    if (tp.kode) tpById.set(tp.kode.trim(), tp);
  }

  const school: ExportSchoolIdentity = {
    instansiDinas: (profile.instansiDinas || '').trim(),
    namaSekolah: (profile.namaSekolah || '').trim(),
    alamatSekolah: (profile.alamatSekolah || '').trim(),
    kotaSekolah: (profile.kotaSekolah || '').trim(),
    namaGuru: (profile.namaGuru || '').trim(),
    nipGuru: (profile.nipGuru || '').trim(),
  };

  // Determine source roster for simulated vs real academic data
  if (!rawSnapshot.isSimulatedData && rawSnapshot.activeStudents.length === 0) {
    return {
      ok: false,
      code: 'EXPORT_NO_DATA',
      message:
        'Belum ada daftar siswa aktif pada konteks kelas ini. Tambahkan atau impor roster siswa terlebih dahulu sebelum mengekspor.',
    };
  }

  const targetRoster: readonly SiswaItem[] = rawSnapshot.isSimulatedData
    ? rawSnapshot.kelasHarian?.daftarSiswa || []
    : rawSnapshot.activeStudents;

  if (rawSnapshot.isSimulatedData && targetRoster.length === 0) {
    return {
      ok: false,
      code: 'EXPORT_NO_DATA',
      message: 'Tidak ada data simulasi ataupun siswa yang tersedia untuk diekspor.',
    };
  }

  const filteredRoster: readonly SiswaItem[] =
    rawSnapshot.isSimulatedData || filterMode === 'all_students'
      ? targetRoster
      : targetRoster.filter((s) => isNilaiItemFinalized(rawSnapshot.nilaiByStudentId[s.id]));

  if (!rawSnapshot.isSimulatedData && filterMode === 'finalized_only' && filteredRoster.length === 0) {
    return {
      ok: false,
      code: 'EXPORT_NO_DATA',
      message:
        'Belum ada siswa berstatus Final pada kelas ini sehingga ekspor filter "Hanya Siswa Final" tidak memiliki data.',
    };
  }

  // Document-level finalization & simulation banner
  let documentFinalizationState: DocumentFinalizationState;
  let documentStatusBanner: string;
  let documentStatusDetail: string;

  if (rawSnapshot.isSimulatedData) {
    documentFinalizationState = 'simulated';
    documentStatusBanner = 'DATA SIMULASI — BUKAN DATA AKADEMIK RESMI';
    documentStatusDetail =
      'Dataset simulasi contoh ditampilkan hanya sebagai ilustrasi tampilan. Gunakan roster dan penilaian nyata untuk laporan akademik resmi.';
  } else if (
    finalizationReport.finalizedCount === finalizationReport.totalStudents &&
    finalizationReport.totalStudents > 0
  ) {
    documentFinalizationState = 'all_final';
    documentStatusBanner = 'FINAL — SELURUH SISWA TELAH DIFINALISASI';
    documentStatusDetail = `Seluruh ${finalizationReport.totalStudents} siswa aktif pada konteks ini telah berstatus Final dan terkunci.`;
  } else if (
    filterMode === 'finalized_only' &&
    finalizationReport.finalizedCount < finalizationReport.totalStudents
  ) {
    documentFinalizationState = 'all_final';
    documentStatusBanner = 'FINAL (TERFILTER — HANYA SISWA FINAL)';
    documentStatusDetail = `Dokumen ini hanya memuat ${filteredRoster.length} siswa berstatus FINAL dari ${finalizationReport.totalStudents} siswa aktif (${
      finalizationReport.totalStudents - finalizationReport.finalizedCount
    } siswa lainnya masih berstatus DRAF dan tidak disertakan).`;
  } else if (finalizationReport.finalizedCount > 0) {
    documentFinalizationState = 'mixed';
    documentStatusBanner =
      'STATUS CAMPURAN (FINAL & DRAF) — SEBAGIAN SISWA BELUM DIFINALISASI';
    documentStatusDetail = `Kelas ini berisi status campuran: ${finalizationReport.finalizedCount} siswa berstatus FINAL dan ${
      finalizationReport.totalStudents - finalizationReport.finalizedCount
    } siswa masih berstatus DRAF/belum final.`;
  } else {
    documentFinalizationState = 'all_draft';
    documentStatusBanner = 'DRAF — BELUM DIFINALISASI';
    documentStatusDetail =
      'Belum ada siswa yang difinalisasi pada konteks kelas ini. Nilai pada dokumen ini berstatus DRAF sementara.';
  }

  const filterNotice =
    !rawSnapshot.isSimulatedData && filterMode === 'finalized_only'
      ? `Laporan terfilter (Hanya Siswa Final): menampilkan ${filteredRoster.length} dari ${rawSnapshot.activeStudents.length} siswa aktif.`
      : '';

  const visibleAssessments = rawSnapshot.isSimulatedData
    ? []
    : rawSnapshot.ledger.assessments.filter((a) => {
        if (a.archived) return false;
        if (a.originType !== 'legacy_projected') return true;
        return rawSnapshot.ledger.records.some((r) => r.assessmentId === a.id);
      });

  const assessmentById = new Map<string, GradeAssessmentDefinition>(
    rawSnapshot.ledger.assessments.map((a) => [a.id, a])
  );

  const studentRows: ExportStudentSummaryRow[] = [];
  const assessmentDetailRows: ExportAssessmentDetailRow[] = [];
  const tpAchievementRows: ExportTpAchievementRow[] = [];
  const completenessRows: ExportCompletenessRow[] = [];

  const validScores: number[] = [];
  let kktpAchievedCount = 0;

  for (let i = 0; i < filteredRoster.length; i++) {
    const stu = filteredRoster[i];
    if (rawSnapshot.isSimulatedData) {
      studentRows.push({
        no: i + 1,
        internalSiswaId: stu.id,
        nama: stu.nama,
        nis: stu.nis || '-',
        nisn: stu.nisn || '-',
        finalScore: null,
        predikatKKTP: 'Belum Dinilai',
        kktpThreshold: rawSnapshot.profile.kktpMinTuntas ?? 75,
        calculationStatus: 'simulated',
        calculationStatusLabel: 'Data Simulasi Contoh',
        isFinalized: false,
        finalizedAt: '',
        finalizationStatusLabel: 'SIMULASI',
        reopenHistoryNote: '',
        completenessStatusLabel: 'Data Simulasi (Tidak Dihitung Resmi)',
        blockerCount: 1,
        warningCount: 0,
      });
      completenessRows.push({
        studentName: stu.nama,
        nis: stu.nis || '-',
        completenessStatusLabel: 'Data Simulasi Contoh',
        finalizationStatusLabel: 'SIMULASI',
        blockerCount: 1,
        warningCount: 0,
        missingAssessmentsText: '—',
        missingTpText: '—',
        explanationText: 'DATA SIMULASI — BUKAN DATA AKADEMIK RESMI.',
      });
      continue;
    }

    const sg = rawSnapshot.subjectGrades.resultsByStudentId[stu.id];
    const tpAll = rawSnapshot.tpAchievements.studentResultsByStudentId[stu.id];
    const readiness = finalizationReport.byStudentId[stu.id];
    const nilaiItem = rawSnapshot.nilaiByStudentId[stu.id];
    const isFinal = isNilaiItemFinalized(nilaiItem);

    // Check read-only audit history strictly to distinguish reopened DRAF from never-finalized DRAF
    let reopenHistoryNote = '';
    if (!isFinal) {
      const hist = getStudentFinalizationHistory(rawSnapshot.ledger, stu.id);
      const hasPriorFinal = hist.some((ev) => ev.action === 'student_finalized');
      const hasReopen = hist.some((ev) => ev.action === 'student_reopened');
      if (hasPriorFinal && hasReopen) {
        reopenHistoryNote = 'Pernah difinalisasi (dibuka kembali)';
      }
    }

    const finalScore = sg ? sg.finalScore : null;
    const kktpThreshold = sg?.kktpThreshold ?? rawSnapshot.profile.kktpMinTuntas ?? 75;
    if (typeof finalScore === 'number' && Number.isFinite(finalScore)) {
      validScores.push(finalScore);
      if (finalScore >= kktpThreshold) {
        kktpAchievedCount += 1;
      }
    }

    const finalizationStatusLabel: 'FINAL' | 'DRAF' = isFinal ? 'FINAL' : 'DRAF';
    const completenessStatusLabel = readiness
      ? getFinalizationStatusLabel(readiness.status)
      : 'Belum ada data';

    studentRows.push({
      no: i + 1,
      internalSiswaId: stu.id,
      nama: stu.nama,
      nis: stu.nis || '-',
      nisn: stu.nisn || '-',
      finalScore,
      predikatKKTP: sg?.predikatKKTP || 'Belum Dinilai',
      kktpThreshold,
      calculationStatus: sg?.status || 'insufficient_data',
      calculationStatusLabel: formatSubjectStatusLabel(sg?.status || 'insufficient_data'),
      isFinalized: isFinal,
      finalizedAt: nilaiItem?.finalizedAt || '',
      finalizationStatusLabel,
      reopenHistoryNote,
      completenessStatusLabel,
      blockerCount: readiness?.blockers.length ?? 0,
      warningCount: readiness?.warnings.length ?? 0,
    });

    // Build Sheet 3 / Detailed Assessment Breakdown rows from RN-02 breakdown (1 row per assessment, no multi-TP duplication)
    const handledAssessmentIds = new Set<string>();
    const breakdownItems = sg?.breakdown || [];
    for (const bItem of breakdownItems) {
      handledAssessmentIds.add(bItem.assessmentId);
      const assessDef = assessmentById.get(bItem.assessmentId);
      const selectedRec: Readonly<GradeRecapRecord> | null = bItem.selectedRecord;
      const scoreStatus: GradeScoreStatus | 'missing' =
        selectedRec?.scoreStatus || 'not_assessed';

      // If reassessment chain exists with both original and selected reassessment records, preserve relationship cleanly
      if (
        bItem.reassessmentResolution?.reassessmentSelected &&
        bItem.reassessmentResolution.originalRecord &&
        bItem.reassessmentResolution.selectedRecord &&
        bItem.reassessmentResolution.originalRecord.id !==
          bItem.reassessmentResolution.selectedRecord.id
      ) {
        const orig = bItem.reassessmentResolution.originalRecord;
        assessmentDetailRows.push({
          studentName: stu.nama,
          nis: stu.nis || '-',
          assessmentId: bItem.assessmentId,
          assessmentTitle: `${bItem.assessmentTitle} (Percobaan Awal)`,
          assessmentDate: orig.assessmentDate || assessDef?.assessmentDate || '—',
          sourceTypeLabel: formatSourceLabel(orig.sourceType, orig.recordGranularity),
          rawScore: orig.scoreStatus === 'scored' ? orig.rawScore : null,
          maxScore: orig.maxScore,
          normalizedScore:
            orig.scoreStatus === 'scored' &&
            typeof orig.rawScore === 'number' &&
            orig.maxScore > 0
              ? Number(((orig.rawScore / orig.maxScore) * 100).toFixed(2))
              : null,
          appliedWeight: null,
          scoreStatus: orig.scoreStatus,
          scoreStatusLabel: formatScoreStatusLabel(orig.scoreStatus),
          tpAssociations: resolveTpCodesText(
            orig.tpIds.length > 0 ? orig.tpIds : bItem.tpIds,
            tpById
          ),
          inclusionStatusLabel: 'Digantikan oleh Reassessment',
          isExcludedFromCalculation: true,
          exclusionOrReassessmentNote: `Percobaan awal digantikan oleh catatan reassessment (${bItem.selectedSourceRecordId || '-'})`,
        });
      }

      assessmentDetailRows.push({
        studentName: stu.nama,
        nis: stu.nis || '-',
        assessmentId: bItem.assessmentId,
        assessmentTitle: bItem.assessmentTitle,
        assessmentDate:
          selectedRec?.assessmentDate || assessDef?.assessmentDate || '—',
        sourceTypeLabel: formatSourceLabel(bItem.sourceType, bItem.granularity),
        rawScore: scoreStatus === 'scored' ? bItem.rawScore : null,
        maxScore: bItem.maxScore,
        normalizedScore: bItem.included ? bItem.normalizedScore : null,
        appliedWeight: bItem.appliedWeight,
        scoreStatus,
        scoreStatusLabel: formatScoreStatusLabel(scoreStatus),
        tpAssociations: resolveTpCodesText(bItem.tpIds, tpById),
        inclusionStatusLabel: formatInclusionLabel(bItem),
        isExcludedFromCalculation: !bItem.included,
        exclusionOrReassessmentNote: formatReassessmentNote(bItem),
      });
    }

    // Any visible assessment not represented in subjectResult breakdown (e.g. missing manual/Excel slot or non-contributing empty assessment)
    for (const assess of visibleAssessments) {
      if (handledAssessmentIds.has(assess.id)) continue;
      if (assess.originType === 'legacy_projected') continue;
      assessmentDetailRows.push({
        studentName: stu.nama,
        nis: stu.nis || '-',
        assessmentId: assess.id,
        assessmentTitle: assess.title,
        assessmentDate: assess.assessmentDate || '—',
        sourceTypeLabel:
          assess.originType === 'excel_column' ? 'Impor Excel' : 'Input Manual',
        rawScore: null,
        maxScore: assess.defaultMaxScore,
        normalizedScore: null,
        appliedWeight: assess.weight ?? null,
        scoreStatus: 'missing',
        scoreStatusLabel: 'Belum Diisi',
        tpAssociations: resolveTpCodesText(assess.tpIds, tpById),
        inclusionStatusLabel:
          assess.contributesToFinalGrade === false
            ? 'Khusus Capaian TP (Belum Diisi)'
            : 'Kosong (Tidak Dihitung / Tidak Dianggap 0)',
        isExcludedFromCalculation: true,
        exclusionOrReassessmentNote:
          'Siswa belum memiliki catatan nilai pada penilaian ini.',
      });
    }

    // Build Sheet 4 / Independent TP Achievement rows
    const stuTpResults = tpAll?.tpResults || [];
    for (const tpRes of stuTpResults) {
      const tpMeta = tpById.get(tpRes.tpId);
      const sourceLabel =
        tpRes.kktp.source === 'tp'
          ? 'KKTP Khusus TP'
          : tpRes.kktp.source === 'class_policy'
          ? 'Kebijakan Kelas'
          : tpRes.kktp.source === 'school_profile'
          ? 'Profil Sekolah'
          : 'Standar Default';
      tpAchievementRows.push({
        studentName: stu.nama,
        nis: stu.nis || '-',
        tpId: tpRes.tpId,
        tpKode: tpRes.tpKode || tpMeta?.kode || tpRes.tpId,
        tpDescription:
          tpRes.tpDescription || tpMeta?.tujuanPembelajaran || tpMeta?.materiPokok || '—',
        evidenceCount: tpRes.evidenceCount,
        achievementScore: tpRes.achievementScore,
        kktpThreshold: tpRes.kktp.threshold,
        kktpSourceLabel: `${tpRes.kktp.threshold} (${sourceLabel})`,
        classificationLabel: formatTpClassificationLabel(tpRes),
        completenessLabel: formatTpCompletenessLabel(tpRes),
        usedLegacySummaryFallback: tpRes.usedLegacySummaryFallback,
        diagnosticsText: buildDiagnosticsText(tpRes.diagnostics),
      });
    }

    // Build Sheet 5 / RN-05 Completeness & Finalization rows
    const missingAssessText =
      readiness && readiness.missingAssessments.length > 0
        ? readiness.missingAssessments
            .map((m) => `${m.assessmentTitle} (${m.reason})`)
            .join('; ')
        : '—';
    const insufficientTpNames = stuTpResults
      .filter((r) => r.completeness === 'no_evidence' || r.completeness === 'insufficient_evidence')
      .map((r) => r.tpKode || r.tpId);
    const missingTpText =
      insufficientTpNames.length > 0 ? insufficientTpNames.join(', ') : '—';

    const explanations: string[] = [];
    if (reopenHistoryNote) explanations.push(reopenHistoryNote);
    for (const blk of readiness?.blockers || []) {
      explanations.push(`[Pemblokir] ${blk.title}: ${blk.message}`);
    }
    for (const wrn of readiness?.warnings || []) {
      explanations.push(`[Peringatan] ${wrn.title}`);
    }
    if (explanations.length === 0) {
      explanations.push(
        isFinal
          ? `Difinalisasi pada ${formatDisplayTimestamp(nilaiItem?.finalizedAt || '')}`
          : 'Data penilaian lengkap dan siap diperiksa.'
      );
    }

    completenessRows.push({
      studentName: stu.nama,
      nis: stu.nis || '-',
      completenessStatusLabel,
      finalizationStatusLabel,
      blockerCount: readiness?.blockers.length ?? 0,
      warningCount: readiness?.warnings.length ?? 0,
      missingAssessmentsText: missingAssessText,
      missingTpText,
      explanationText: explanations.join(' | '),
    });
  }

  // Descriptive stats strictly over computed RN-02 finalScore values (never invents missing scores)
  const descriptiveStats: ExportDescriptiveSubjectStats =
    validScores.length > 0
      ? {
          studentsWithScoreCount: validScores.length,
          averageScore: Number(
            (validScores.reduce((a, b) => a + b, 0) / validScores.length).toFixed(2)
          ),
          highestScore: Math.max(...validScores),
          lowestScore: Math.min(...validScores),
          kktpAchievedCount,
        }
      : {
          studentsWithScoreCount: 0,
          averageScore: null,
          highestScore: null,
          lowestScore: null,
          kktpAchievedCount: 0,
        };

  // Deduplicated important calculation & readiness warnings
  const warningMessages = new Set<string>();
  if (rawSnapshot.isSimulatedData) {
    warningMessages.add(
      'DATA SIMULASI — BUKAN DATA AKADEMIK RESMI: dataset simulasi tidak dihitung sebagai nilai resmi.'
    );
  }
  if (rawSnapshot.summary.hasMixedWeightWarning) {
    warningMessages.add(
      'Pembobotan campuran aktif: penilaian tanpa bobot eksplisit otomatis memakai bobot relatif default 1.'
    );
  }
  for (const diag of rawSnapshot.subjectGrades.diagnostics) {
    if (diag.severity === 'warning' || diag.severity === 'error') {
      warningMessages.add(formatDiagnosticForTeacher(diag).title);
    }
  }
  for (const st of finalizationReport.students) {
    if (filterMode === 'finalized_only' && !st.isFinalized) continue;
    for (const blk of st.blockers) {
      warningMessages.add(`[Pemblokir] ${st.nama}: ${blk.title}`);
    }
    for (const wrn of st.warnings) {
      if (wrn.code === 'MISSING_ASSESSMENT_SCORE' || wrn.code === 'EXPLICIT_ABSENT' || wrn.code === 'LEGACY_SUMMARY_FALLBACK') {
        warningMessages.add(`[Peringatan] ${st.nama}: ${wrn.title}`);
      }
    }
  }

  const importantWarnings = Array.from(warningMessages).slice(0, 20);
  const effectiveKktp = rawSnapshot.profile.kktpMinTuntas ?? 75;

  const summary: GradeRecapExportSummary = {
    exportVersion: GRADE_RECAP_EXPORT_VERSION,
    generatedAtIso,
    generatedAtDisplay,
    school,
    academicYear: rawSnapshot.academicContext.tahunAjaran,
    semester: rawSnapshot.academicContext.semester,
    semesterCode: rawSnapshot.academicContext.semesterCode,
    subject: rawSnapshot.academicContext.mataPelajaran,
    rombel: rawSnapshot.academicContext.rombel,
    jenjang: rawSnapshot.academicContext.jenjang,
    kelas: rawSnapshot.academicContext.kelas,
    isSimulatedData: rawSnapshot.isSimulatedData,
    filterMode,
    filterNotice,
    documentFinalizationState,
    documentStatusBanner,
    documentStatusDetail,
    totalActiveStudents: rawSnapshot.isSimulatedData
      ? targetRoster.length
      : rawSnapshot.activeStudents.length,
    exportedStudentCount: filteredRoster.length,
    archivedStudentCount: rawSnapshot.archivedStudents.length,
    totalAssessments: rawSnapshot.summary.availableAssessmentsCount,
    finalizedCount: rawSnapshot.isSimulatedData ? 0 : finalizationReport.finalizedCount,
    nonFinalizedCount: rawSnapshot.isSimulatedData
      ? targetRoster.length
      : finalizationReport.totalStudents - finalizationReport.finalizedCount,
    incompleteCount: rawSnapshot.isSimulatedData ? 0 : finalizationReport.incompleteCount,
    noDataCount: rawSnapshot.isSimulatedData ? 0 : finalizationReport.noDataCount,
    readyForReviewCount: rawSnapshot.isSimulatedData
      ? 0
      : finalizationReport.readyForReviewCount,
    totalBlockerCount: rawSnapshot.isSimulatedData ? 0 : finalizationReport.totalBlockerCount,
    totalWarningCount: rawSnapshot.isSimulatedData ? 0 : finalizationReport.totalWarningCount,
    activeWeightingModeLabel: formatWeightingModeLabel(
      rawSnapshot.summary.activeWeightingMode
    ),
    kktpThreshold: effectiveKktp,
    descriptiveStats,
    importantWarnings,
    calculationPolicyVersion: rawSnapshot.subjectGrades.policyVersion,
    finalizationPolicyVersion: FINALIZATION_POLICY_VERSION,
  };

  // Strict non-sensitive metadata ONLY (zero localStorage keys, Redis keys, secrets, tokens, or PII beyond school context)
  const metadataEntries: ExportMetadataEntry[] = [
    { key: 'format_version', label: 'Versi Format Ekspor', value: GRADE_RECAP_EXPORT_VERSION },
    { key: 'application', label: 'Aplikasi', value: 'AsesMerdeka' },
    { key: 'generated_at', label: 'Waktu Pembuatan Ekspor', value: generatedAtIso },
    { key: 'school_name', label: 'Satuan Pendidikan', value: school.namaSekolah || '—' },
    { key: 'academic_year', label: 'Tahun Ajaran', value: summary.academicYear },
    { key: 'semester', label: 'Semester', value: `${summary.semester} (${summary.semesterCode})` },
    { key: 'subject', label: 'Mata Pelajaran', value: summary.subject },
    { key: 'class_rombel', label: 'Kelas / Rombel', value: `${summary.jenjang} · Kelas ${summary.kelas} · ${summary.rombel}` },
    {
      key: 'dataset_context',
      label: 'Konteks Dataset',
      value: `${summary.subject} | ${summary.rombel} | ${summary.semester} | ${summary.academicYear}`,
    },
    {
      key: 'export_filter_mode',
      label: 'Cakupan Ekspor Siswa',
      value: filterMode === 'finalized_only' ? 'Hanya Siswa Final' : 'Semua Siswa Aktif',
    },
    { key: 'exported_student_count', label: 'Jumlah Siswa Diekspor', value: String(summary.exportedStudentCount) },
    { key: 'calculation_policy_version', label: 'Kebijakan Kalkulasi (RN-02)', value: summary.calculationPolicyVersion },
    { key: 'finalization_policy_version', label: 'Kebijakan Finalisasi (RN-05)', value: summary.finalizationPolicyVersion },
    { key: 'finalization_state_summary', label: 'Ringkasan Status Finalisasi', value: `${documentStatusBanner} (${summary.finalizedCount} Final / ${summary.totalActiveStudents} Siswa)` },
    { key: 'simulation_flag', label: 'Status Data Simulasi', value: rawSnapshot.isSimulatedData ? 'YA (DATA SIMULASI)' : 'TIDAK (DATA NYATA)' },
    { key: 'snapshot_signature', label: 'Tanda Tangan Snapshot Ekspor', value: snapshotSignature },
  ];

  return {
    ok: true,
    snapshot: {
      profile,
      contextScopeKey: rawSnapshot.academicContext.scopeKey,
      snapshotSignature,
      persistedLedgerUpdatedAt: rawSnapshot.persistedLedgerExists
        ? rawSnapshot.ledger.updatedAt
        : null,
      summary,
      studentRows,
      assessmentDetailRows,
      tpAchievementRows,
      completenessRows,
      metadataEntries,
      rawSnapshot,
      finalizationReport,
    },
  };
}

export function verifyExportSnapshotUnchanged(
  exportSnapshot: GradeRecapExportSnapshot
): boolean {
  const latestRaw = loadRekapNilaiContextSnapshot(exportSnapshot.profile);
  if (latestRaw.academicContext.scopeKey !== exportSnapshot.contextScopeKey) {
    return false;
  }
  const latestSig = computeSnapshotSignature({
    rawSnapshot: latestRaw,
    filterMode: exportSnapshot.summary.filterMode,
  });
  return latestSig === exportSnapshot.snapshotSignature;
}
