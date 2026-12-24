import type {
  KelasHarianData,
  PredikatKKTP,
  SiswaItem,
} from '../types/kelasHarian';
import type {
  GradeAssessmentDefinition,
  GradeLedgerAuditEvent,
  GradeLedgerAuditTpSummary,
  GradeRecapLedgerV2,
  GradeRecapRecord,
  GradeScoreStatus,
  GradeSourceType,
} from '../types/gradeRecapLedger';
import type {
  CalculationDiagnostic,
  SubjectGradeCalculationResult,
  TPAchievementResult,
} from '../types/gradeCalculation';
import { calculateStudentSubjectGrade } from './gradeCalculationEngine';
import { calculateStudentTPAchievement } from './tpAchievementEngine';
import {
  appendGradeLedgerAuditEvent,
  createEmptyGradeRecapLedger,
  getGradeRecapLedger,
  saveGradeRecapLedger,
  syncLegacyKelasHarianToLedger,
} from './gradeRecapLedger';
import { isNilaiItemFinalized } from './gradeFinalizationGuard';
import {
  createBlankNilaiItem,
  finalizeERaporStudent,
  getFormatifScoreForTP,
  reopenFinalizedERaporStudent,
  saveKelasHarianData,
} from './kelasHarianStorage';
import { loadRekapNilaiContextSnapshot, type RekapNilaiContextSnapshot } from './gradeRecapService';
import { sha256Hex } from './gradeExcelImportService';
import { pushWorkspaceToCloud } from './cloudSyncManager';
import type { SchoolProfile } from './schoolProfileStorage';
import {
  buildGradeRecapLedgerStorageKey,
  hashIdentifier32,
  resolveAcademicContext,
} from './storageIdentity';

export const FINALIZATION_POLICY_VERSION = 'rn05_student_finalization_v1';

export type StudentCompletenessStatus =
  | 'belum_ada_data'
  | 'belum_lengkap'
  | 'siap_diperiksa'
  | 'final';

export type ClassContextCompletenessStatus =
  | 'belum_ada_data'
  | 'simulasi'
  | 'belum_lengkap'
  | 'siap_diperiksa'
  | 'sebagian_final'
  | 'semua_final';

export type CompletenessBlockerCode =
  | 'SIMULATED_DATA_BLOCKED'
  | 'INVALID_SCORE'
  | 'NEGATIVE_SCORE'
  | 'SCORE_ABOVE_MAX'
  | 'UNKNOWN_STUDENT_ID'
  | 'INVALID_ACADEMIC_CONTEXT'
  | 'BROKEN_TP_RELATIONSHIP'
  | 'DUPLICATE_LOGICAL_RECORD'
  | 'UNRESOLVED_SOURCE_CONFLICT'
  | 'PROTECTED_AUTO_CONFLICT'
  | 'INVALID_ASSESSMENT_WEIGHT'
  | 'INVALID_ASSESSMENT_DEFINITION'
  | 'AMBIGUOUS_ASSESSMENT_COMPONENTS'
  | 'CALCULATION_FATAL_ERROR'
  | 'NO_ELIGIBLE_SUBJECT_EVIDENCE'
  | 'INCOMPLETE_IMPORT_OPERATION'
  | 'ALREADY_FINALIZED';

export type CompletenessWarningCode =
  | 'LEGACY_SUMMARY_FALLBACK'
  | 'DEFAULT_WEIGHT_APPLIED'
  | 'INSUFFICIENT_TP_EVIDENCE'
  | 'EXPLICIT_ABSENT'
  | 'EXPLICIT_EXEMPT'
  | 'EXPLICIT_NOT_ASSESSED'
  | 'MISSING_ASSESSMENT_SCORE'
  | 'LIMITED_HISTORICAL_GRANULARITY'
  | 'REQUIRED_STATUS_INDETERMINATE';

export interface StudentCompletenessIssueBase {
  readonly id: string;
  readonly title: string;
  readonly message: string;
  readonly implication: string;
  readonly assessmentId?: string;
  readonly tpId?: string;
  readonly recordId?: string;
  readonly navigableTarget?: 'assessment' | 'breakdown' | 'tp';
}

export interface StudentCompletenessBlockerIssue extends StudentCompletenessIssueBase {
  readonly severity: 'blocker';
  readonly code: CompletenessBlockerCode;
}

export interface StudentCompletenessWarningIssue extends StudentCompletenessIssueBase {
  readonly severity: 'warning';
  readonly code: CompletenessWarningCode;
}

export type StudentCompletenessIssue =
  | StudentCompletenessBlockerIssue
  | StudentCompletenessWarningIssue;

export interface StudentMissingAssessmentInfo {
  readonly assessmentId: string;
  readonly assessmentTitle: string;
  readonly contributesToFinalGrade: boolean;
  readonly reason: 'missing_record' | 'not_assessed' | 'absent';
  readonly requiredStatusNote: string;
}

export interface FinalizationActorContext {
  readonly actorName?: string;
  readonly actorRole?: 'teacher' | 'homeroom_teacher' | 'admin' | 'readonly' | 'student' | 'guest';
  readonly actorId?: string;
  readonly deviceId?: string;
}

export interface StudentFinalizationReadiness {
  readonly siswaId: string;
  readonly nama: string;
  readonly nis: string;
  readonly nisn?: string;
  readonly status: StudentCompletenessStatus;
  readonly isFinalized: boolean;
  readonly finalizedAt?: string;
  readonly canFinalize: boolean;
  readonly canReopen: boolean;
  readonly requiresWarningAcknowledgment: boolean;
  readonly hasCalculationFatalError: boolean;
  readonly subjectFinalScore: number | null;
  readonly predikatKKTP: PredikatKKTP;
  readonly subjectStatus: SubjectGradeCalculationResult['status'];
  readonly tpSummary: GradeLedgerAuditTpSummary;
  readonly relevanceAssessmentCount: number;
  readonly recordedAssessmentCount: number;
  readonly scoredAssessmentCount: number;
  readonly missingAssessments: readonly StudentMissingAssessmentInfo[];
  readonly blockers: readonly StudentCompletenessBlockerIssue[];
  readonly warnings: readonly StudentCompletenessWarningIssue[];
  readonly sourcesUsed: readonly GradeSourceType[];
  readonly usedLegacySummaryFallback: boolean;
  readonly usedReassessment: boolean;
  readonly fingerprint: string;
}

export interface ClassCompletenessAndReadinessReport {
  readonly contextScopeKey: string;
  readonly isSimulatedData: boolean;
  readonly contextStatus: ClassContextCompletenessStatus;
  readonly totalStudents: number;
  readonly archivedStudentCount: number;
  readonly noDataCount: number;
  readonly incompleteCount: number;
  readonly readyForReviewCount: number;
  readonly finalizedCount: number;
  readonly needsAttentionCount: number;
  readonly studentsWithBlockersCount: number;
  readonly studentsWithWarningsCount: number;
  readonly totalBlockerCount: number;
  readonly totalWarningCount: number;
  readonly students: readonly StudentFinalizationReadiness[];
  readonly byStudentId: Readonly<Record<string, StudentFinalizationReadiness>>;
  readonly contextIssues: readonly StudentCompletenessIssue[];
}

export interface FinalizationPreviewAssessmentRow {
  readonly assessmentId: string;
  readonly assessmentTitle: string;
  readonly sourceType: GradeSourceType | null;
  readonly granularity: string | null;
  readonly scoreStatus: GradeScoreStatus | 'missing';
  readonly rawScore: number | null;
  readonly maxScore: number | null;
  readonly normalizedScore: number | null;
  readonly appliedWeight: number | null;
  readonly included: boolean;
  readonly inclusionReason: string;
}

export interface StudentFinalizationPreview {
  readonly policyVersion: string;
  readonly contextScopeKey: string;
  readonly academicYear: string;
  readonly semester: string;
  readonly subject: string;
  readonly rombel: string;
  readonly student: SiswaItem;
  readonly readiness: StudentFinalizationReadiness;
  readonly subjectResult: SubjectGradeCalculationResult;
  readonly tpResults: readonly TPAchievementResult[];
  readonly assessments: readonly FinalizationPreviewAssessmentRow[];
  readonly sourceProvenance: readonly string[];
  readonly calculationDiagnostics: readonly CalculationDiagnostic[];
  readonly fingerprint: string;
  readonly persistedLedgerUpdatedAt: string | null;
  readonly persistedHarianSignature: string;
}

export interface StudentFinalizationHistoryItem {
  readonly id: string;
  readonly at: string;
  readonly action: GradeLedgerAuditEvent['action'];
  readonly actor: string;
  readonly reason?: string;
  readonly summary: string;
  readonly fingerprint?: string;
  readonly previousFinalizationEventId?: string;
  readonly subjectFinalScore?: number | null;
  readonly predikatKKTP?: string;
  readonly tpSummary?: GradeLedgerAuditTpSummary;
  readonly acknowledgedWarnings?: readonly string[];
  readonly blockingCodes?: readonly string[];
  readonly policyVersion?: string;
}

export type FinalizationErrorCode =
  | 'UNAUTHORIZED_ACTOR'
  | 'ACADEMIC_CONTEXT_MISMATCH'
  | 'SIMULATED_DATA_BLOCKED'
  | 'UNKNOWN_STUDENT_ID'
  | 'ALREADY_FINALIZED'
  | 'NOT_FINALIZED'
  | 'STALE_PREVIEW'
  | 'FINALIZATION_BLOCKED'
  | 'WARNING_ACKNOWLEDGMENT_REQUIRED'
  | 'REOPEN_REASON_REQUIRED'
  | 'PERSISTENCE_FAILED'
  | 'OFFICIAL_DOMAIN_REJECTED';

export interface FinalizationOperationResult {
  readonly ok: boolean;
  readonly code?: FinalizationErrorCode;
  readonly alreadyFinalized?: boolean;
  readonly message: string;
  readonly finalizedAt?: string;
  readonly fingerprint?: string;
  readonly auditEvent?: GradeLedgerAuditEvent;
  readonly blockers?: readonly StudentCompletenessBlockerIssue[];
  readonly missingWarningCodes?: readonly CompletenessWarningCode[];
  readonly ledger?: GradeRecapLedgerV2;
}

export interface ReopenOperationResult {
  readonly ok: boolean;
  readonly code?: FinalizationErrorCode;
  readonly message: string;
  readonly auditEvent?: GradeLedgerAuditEvent;
  readonly ledger?: GradeRecapLedgerV2;
}

function getRelevantAssessments(ledger: GradeRecapLedgerV2): readonly GradeAssessmentDefinition[] {
  return ledger.assessments.filter((a) => {
    if (a.archived) return false;
    if (a.originType !== 'legacy_projected') return true;
    return ledger.records.some((r) => r.assessmentId === a.id);
  });
}

function buildRecordLogicalKey(rec: GradeRecapRecord): string {
  if (rec.recordGranularity === 'evidence_item' || rec.recordGranularity === 'reassessment') {
    return `${rec.siswaId}::${rec.assessmentId}::${rec.attemptId}::${rec.evidenceId || rec.id}`;
  }
  return `${rec.siswaId}::${rec.assessmentId}::${rec.attemptId}::${rec.sourceType}`;
}

function validateActorAuthorization(
  profile: SchoolProfile,
  actor?: FinalizationActorContext
): { authorized: true; actorName: string; deviceId?: string } | { authorized: false; reason: string } {
  const role = actor?.actorRole || 'teacher';
  if (role === 'readonly' || role === 'student' || role === 'guest') {
    return {
      authorized: false,
      reason: 'Peran pengguna saat ini tidak memiliki wewenang untuk memfinalisasi atau membuka kembali finalisasi nilai.',
    };
  }
  const actorName = (actor?.actorName ?? profile.namaGuru ?? '').trim();
  if (!actorName) {
    return {
      authorized: false,
      reason: 'Identitas guru/pengguna berwenang wajib tersedia sebelum melakukan finalisasi atau membuka kembali kunci nilai.',
    };
  }
  return {
    authorized: true,
    actorName,
    deviceId: actor?.deviceId,
  };
}

function summarizeTpResults(
  tpResults: readonly TPAchievementResult[],
  totalTpCount: number
): GradeLedgerAuditTpSummary {
  let achievedCount = 0;
  let notAchievedCount = 0;
  let insufficientCount = 0;
  let exemptCount = 0;

  for (const r of tpResults) {
    if (r.achievementClassification === 'achieved') {
      achievedCount += 1;
    } else if (r.achievementClassification === 'not_achieved') {
      notAchievedCount += 1;
    } else if (r.achievementClassification === 'exempt') {
      exemptCount += 1;
    } else {
      insufficientCount += 1;
    }
  }

  return {
    totalTpCount: totalTpCount > 0 ? totalTpCount : tpResults.length,
    achievedCount,
    notAchievedCount,
    insufficientCount,
    exemptCount,
  };
}

function computeHarianStudentSignature(
  kelasHarian: KelasHarianData | null,
  siswaId: string,
  contextScopeKey: string
): string {
  const row = kelasHarian?.daftarNilai?.find((n) => n.siswaId === siswaId) || null;
  const payload = JSON.stringify({
    contextScopeKey,
    siswaId,
    statusRapor: row?.statusRapor || null,
    finalizedAt: row?.finalizedAt || null,
    nilaiFormatif: row?.nilaiFormatif || {},
    nilaiSTS: row?.nilaiSTS ?? null,
    nilaiSAS: row?.nilaiSAS ?? null,
    nilaiPraktik: row?.nilaiPraktik ?? null,
    buktiAsesmenSubTP: row?.buktiAsesmenSubTP || [],
    riwayatRemedial: row?.riwayatRemedial || [],
  });
  return `hsig_${hashIdentifier32(payload)}`;
}

export function computeStudentFinalizationFingerprint(params: {
  siswaId: string;
  snapshot: Pick<
    RekapNilaiContextSnapshot,
    'academicContext' | 'ledger' | 'tpList' | 'subjectGrades' | 'tpAchievements' | 'kelasHarian'
  >;
  subjectResult?: SubjectGradeCalculationResult;
  tpResults?: readonly TPAchievementResult[];
}): string {
  const { siswaId, snapshot } = params;
  const subjectRes =
    params.subjectResult ?? snapshot.subjectGrades.resultsByStudentId[siswaId];
  const tpResList =
    params.tpResults ??
    snapshot.tpAchievements.studentResultsByStudentId[siswaId]?.tpResults ??
    [];

  const studentRecords = snapshot.ledger.records
    .filter((r) => r.siswaId === siswaId)
    .map((r) => ({
      id: r.id,
      assessmentId: r.assessmentId,
      contextScopeKey: r.contextScopeKey,
      attemptId: r.attemptId,
      attemptRole: r.attemptRole,
      attemptNumber: r.attemptNumber,
      originalRecordId: r.originalRecordId || null,
      evidenceId: r.evidenceId || null,
      recordGranularity: r.recordGranularity || 'assessment_record',
      scoreStatus: r.scoreStatus,
      rawScore: r.rawScore,
      maxScore: r.maxScore,
      tpIds: [...(r.tpIds || [])].sort(),
      sourceType: r.sourceType,
      sourceModule: r.sourceRef?.module || null,
      sourceRecordId: r.sourceRef?.sourceRecordId || null,
      notes: r.notes || null,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const usedAssessmentIds = new Set(studentRecords.map((r) => r.assessmentId));
  const relevantAssessments = getRelevantAssessments(snapshot.ledger)
    .filter((a) => usedAssessmentIds.has(a.id) || a.contributesToFinalGrade !== false)
    .map((a) => ({
      id: a.id,
      title: a.title,
      category: a.category,
      defaultMaxScore: a.defaultMaxScore,
      weight: a.weight ?? null,
      contributesToFinalGrade: a.contributesToFinalGrade !== false,
      tpIds: [...(a.tpIds || [])].sort(),
      originType: a.originType,
      archived: Boolean(a.archived),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const canonical = {
    policyVersion: FINALIZATION_POLICY_VERSION,
    siswaId,
    context: {
      scopeKey: snapshot.academicContext.scopeKey,
      tahunAjaran: snapshot.academicContext.tahunAjaran,
      semesterCode: snapshot.academicContext.semesterCode,
      jenjang: snapshot.academicContext.jenjang,
      kelas: snapshot.academicContext.kelas,
      rombel: snapshot.academicContext.rombel,
      mataPelajaran: snapshot.academicContext.mataPelajaran,
    },
    bobotPolicy: snapshot.kelasHarian?.bobotNilai || null,
    tpCatalog: snapshot.tpList
      .map((t) => ({ id: t.id, kode: t.kode, kktpMinTuntas: t.kktpMinTuntas ?? null }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    assessments: relevantAssessments,
    records: studentRecords,
    subjectGrade: subjectRes
      ? {
          policyVersion: subjectRes.policyVersion,
          finalScore: subjectRes.finalScore,
          unroundedFinalScore: subjectRes.unroundedFinalScore,
          predikatKKTP: subjectRes.predikatKKTP,
          status: subjectRes.status,
          weightingMode: subjectRes.weightingMode,
          appliedTotalWeight: subjectRes.appliedTotalWeight,
          kktpThreshold: subjectRes.kktpThreshold,
        }
      : null,
    tpResults: tpResList
      .map((r) => ({
        tpId: r.tpId,
        achievementScore: r.achievementScore,
        classification: r.achievementClassification,
        completeness: r.completeness,
        masteryStatus: r.masteryStatus,
        kktpThreshold: r.kktp.threshold,
        usedLegacySummaryFallback: r.usedLegacySummaryFallback,
      }))
      .sort((a, b) => a.tpId.localeCompare(b.tpId)),
  };

  const bytes = new TextEncoder().encode(JSON.stringify(canonical));
  return `fp_v1_${sha256Hex(bytes).slice(0, 32)}`;
}

function dedupIssues<T extends StudentCompletenessIssue>(issues: T[]): readonly T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of issues) {
    const key = `${item.severity}::${item.code}::${item.assessmentId || ''}::${item.tpId || ''}::${item.recordId || ''}::${item.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

export function evaluateStudentCompleteness(params: {
  siswaId: string;
  snapshot: RekapNilaiContextSnapshot;
  subjectResultOverride?: SubjectGradeCalculationResult;
  tpResultsOverride?: readonly TPAchievementResult[];
}): StudentFinalizationReadiness {
  const { siswaId, snapshot } = params;
  const student =
    snapshot.activeStudents.find((s) => s.id === siswaId) ||
    snapshot.archivedStudents.find((s) => s.id === siswaId) ||
    null;

  const isArchivedOnly =
    Boolean(student) && !snapshot.activeStudents.some((s) => s.id === siswaId);

  const nilaiRow = snapshot.nilaiByStudentId[siswaId];
  const isFinalized = isNilaiItemFinalized(nilaiRow);
  const finalizedAt = nilaiRow?.finalizedAt;

  const subjectResult: SubjectGradeCalculationResult =
    params.subjectResultOverride ??
    snapshot.subjectGrades.resultsByStudentId[siswaId] ??
    calculateStudentSubjectGrade({
      ledger: snapshot.ledger,
      kelasHarian: snapshot.kelasHarian,
      tpList: snapshot.tpList,
      schoolProfile: snapshot.profile,
      bobotPolicy: snapshot.kelasHarian?.bobotNilai,
      siswaId,
    });

  const tpResults: readonly TPAchievementResult[] =
    params.tpResultsOverride ??
    snapshot.tpAchievements.studentResultsByStudentId[siswaId]?.tpResults ??
    snapshot.tpList.map((tp) =>
      calculateStudentTPAchievement({
        ledger: snapshot.ledger,
        kelasHarian: snapshot.kelasHarian,
        tpList: snapshot.tpList,
        schoolProfile: snapshot.profile,
        bobotPolicy: snapshot.kelasHarian?.bobotNilai,
        siswaId,
        tpId: tp.id || tp.kode,
      })
    );

  const tpSummary = summarizeTpResults(tpResults, snapshot.tpList.length);
  const blockers: StudentCompletenessBlockerIssue[] = [];
  const warnings: StudentCompletenessWarningIssue[] = [];
  const validTpIdSet = new Set(
    snapshot.tpList.map((t) => (t.id || t.kode || '').trim()).filter(Boolean)
  );
  const validTpLookup = new Set<string>();
  for (const tp of snapshot.tpList) {
    if (tp.id) validTpLookup.add(tp.id.trim());
    if (tp.kode) validTpLookup.add(tp.kode.trim());
  }

  const relevantAssessments = getRelevantAssessments(snapshot.ledger);
  const relevantAssessmentIds = new Set(relevantAssessments.map((a) => a.id));
  const studentRecords = snapshot.ledger.records.filter((r) => r.siswaId === siswaId);
  const allRecordIds = new Set(snapshot.ledger.records.map((r) => r.id));

  if (snapshot.isSimulatedData) {
    blockers.push({
      id: `blk_sim_${siswaId}`,
      severity: 'blocker',
      code: 'SIMULATED_DATA_BLOCKED',
      title: 'Dataset simulasi contoh',
      message: 'Siswa pada dataset simulasi contoh tidak dapat difinalisasi.',
      implication: 'Buat kelas nyata atau impor daftar siswa resmi sebelum memfinalisasi nilai.',
      navigableTarget: 'breakdown',
    });
  }

  if (!student) {
    blockers.push({
      id: `blk_unknown_stu_${siswaId}`,
      severity: 'blocker',
      code: 'UNKNOWN_STUDENT_ID',
      title: 'Identitas siswa tidak dikenal pada roster',
      message: `ID siswa "${siswaId}" tidak ditemukan di roster kelas aktif.`,
      implication: 'Periksa kecocokan NIS/NISN/ID siswa pada roster sebelum memfinalisasi nilai.',
      navigableTarget: 'breakdown',
    });
  } else if (isArchivedOnly) {
    blockers.push({
      id: `blk_archived_stu_${siswaId}`,
      severity: 'blocker',
      code: 'UNKNOWN_STUDENT_ID',
      title: 'Siswa sudah diarsipkan / pindah',
      message: `Siswa "${student.nama}" berada di arsip (${student.statusAktif || 'keluar'}) dan tidak termasuk roster aktif.`,
      implication: 'Siswa arsip tetap tersimpan historis namun tidak ikut finalisasi kelas aktif.',
      navigableTarget: 'breakdown',
    });
  }

  // Inspect legacy raw row for invalid numeric/TP data that sync may have skipped cleanly
  if (nilaiRow && !snapshot.isSimulatedData) {
    const legacyFields: Array<{ key: string; label: string; val: number | null | undefined }> = [
      { key: 'assess_legacy_sts', label: 'STS', val: nilaiRow.nilaiSTS },
      { key: 'assess_legacy_sas', label: 'SAS', val: nilaiRow.nilaiSAS },
      { key: 'assess_legacy_praktik', label: 'Praktik', val: nilaiRow.nilaiPraktik },
    ];
    for (const lf of legacyFields) {
      if (lf.val === null || lf.val === undefined) continue;
      if (typeof lf.val !== 'number' || !Number.isFinite(lf.val)) {
        blockers.push({
          id: `blk_legacy_nan_${lf.key}_${siswaId}`,
          severity: 'blocker',
          code: 'INVALID_SCORE',
          title: `Skor ${lf.label} tidak valid`,
          message: `Nilai ${lf.label} pada Buku Nilai tidak berupa angka yang sah.`,
          implication: 'Perbaiki nilai di Buku Nilai sebelum finalisasi.',
          assessmentId: lf.key,
          navigableTarget: 'breakdown',
        });
      } else if (lf.val < 0) {
        blockers.push({
          id: `blk_legacy_neg_${lf.key}_${siswaId}`,
          severity: 'blocker',
          code: 'NEGATIVE_SCORE',
          title: `Skor ${lf.label} bernilai negatif (${lf.val})`,
          message: `Nilai ${lf.label} bernilai negatif dan ditolak.`,
          implication: 'Skor akademik tidak boleh kurang dari 0.',
          assessmentId: lf.key,
          navigableTarget: 'breakdown',
        });
      } else if (lf.val > 100) {
        blockers.push({
          id: `blk_legacy_over_${lf.key}_${siswaId}`,
          severity: 'blocker',
          code: 'SCORE_ABOVE_MAX',
          title: `Skor ${lf.label} melebihi batas maksimal (${lf.val} / 100)`,
          message: `Nilai ${lf.label} (${lf.val}) melampaui skor maksimal 100.`,
          implication: 'Koreksi nilai hingga berada pada rentang 0–100.',
          assessmentId: lf.key,
          navigableTarget: 'breakdown',
        });
      }
    }
    if (nilaiRow.nilaiFormatif && typeof nilaiRow.nilaiFormatif === 'object') {
      for (const [k, rawFmt] of Object.entries(nilaiRow.nilaiFormatif)) {
        if (rawFmt === null || rawFmt === undefined) continue;
        if (typeof rawFmt === 'number') {
          if (rawFmt < 0) {
            blockers.push({
              id: `blk_fmt_neg_${k}_${siswaId}`,
              severity: 'blocker',
              code: 'NEGATIVE_SCORE',
              title: `Nilai Formatif (${k}) negatif`,
              message: `Nilai Formatif "${k}" (${rawFmt}) kurang dari 0.`,
              implication: 'Perbaiki nilai di Buku Nilai sebelum finalisasi.',
              navigableTarget: 'breakdown',
            });
          } else if (rawFmt > 100) {
            blockers.push({
              id: `blk_fmt_over_${k}_${siswaId}`,
              severity: 'blocker',
              code: 'SCORE_ABOVE_MAX',
              title: `Nilai Formatif (${k}) melebihi 100`,
              message: `Nilai Formatif "${k}" (${rawFmt}) melebihi batas maksimal 100.`,
              implication: 'Perbaiki nilai di Buku Nilai sebelum finalisasi.',
              navigableTarget: 'breakdown',
            });
          }
        }
        if (validTpLookup.size > 0 && !validTpLookup.has(k.trim())) {
          blockers.push({
            id: `blk_fmt_tp_${k}_${siswaId}`,
            severity: 'blocker',
            code: 'BROKEN_TP_RELATIONSHIP',
            title: `Relasi TP formatif "${k}" terputus`,
            message: `Entri nilai formatif menunjuk TP "${k}" yang tidak ada di daftar TP konteks aktif.`,
            implication: 'Periksa kesesuaian TP agar capaian pembelajaran akurat.',
            tpId: k,
            navigableTarget: 'tp',
          });
        }
      }
      for (const tp of snapshot.tpList) {
        const val = getFormatifScoreForTP(nilaiRow.nilaiFormatif, tp);
        if (val !== undefined && val !== null && !Number.isFinite(val)) {
          blockers.push({
            id: `blk_fmt_nan_${tp.id}_${siswaId}`,
            severity: 'blocker',
            code: 'INVALID_SCORE',
            title: `Skor formatif ${tp.kode} tidak valid`,
            message: `Skor formatif untuk ${tp.kode} tidak valid.`,
            implication: 'Perbaiki nilai formatif terlebih dahulu.',
            tpId: tp.id,
            navigableTarget: 'breakdown',
          });
        }
      }
    }
  }

  // Record-level integrity checks
  const logicalKeyMap = new Map<string, GradeRecapRecord[]>();
  const slotByAssessAttempt = new Map<string, GradeRecapRecord[]>();
  const studentExplicitStatuses: Record<string, GradeScoreStatus> = {};

  for (const rec of studentRecords) {
    if (rec.contextScopeKey && rec.contextScopeKey !== snapshot.academicContext.scopeKey) {
      blockers.push({
        id: `blk_ctx_${rec.id}`,
        severity: 'blocker',
        code: 'INVALID_ACADEMIC_CONTEXT',
        title: 'Catatan lintas kelas atau semester terdeteksi',
        message: `Catatan "${rec.assessmentTitle || rec.assessmentId}" berasal dari ruang lingkup berbeda (${rec.contextScopeKey}).`,
        implication: 'Data lintas konteks tidak boleh digabungkan ke dalam finalisasi siswa.',
        assessmentId: rec.assessmentId,
        recordId: rec.id,
        navigableTarget: 'breakdown',
      });
    }

    if (rec.scoreStatus === 'scored') {
      if (typeof rec.maxScore !== 'number' || !Number.isFinite(rec.maxScore) || rec.maxScore <= 0) {
        blockers.push({
          id: `blk_max_${rec.id}`,
          severity: 'blocker',
          code: 'INVALID_SCORE',
          title: `Skor maksimal tidak valid pada "${rec.assessmentTitle || rec.assessmentId}"`,
          message: `Skor maksimal tercatat (${String(rec.maxScore)}) tidak lebih dari 0.`,
          implication: 'Skala penilaian harus valid (> 0) agar nilai akhir tidak keliru.',
          assessmentId: rec.assessmentId,
          recordId: rec.id,
          navigableTarget: 'assessment',
        });
      } else if (typeof rec.rawScore !== 'number' || !Number.isFinite(rec.rawScore)) {
        blockers.push({
          id: `blk_nan_${rec.id}`,
          severity: 'blocker',
          code: 'INVALID_SCORE',
          title: `Skor tidak valid pada "${rec.assessmentTitle || rec.assessmentId}"`,
          message: `Catatan berstatus "Dinilai" tetapi skor tidak berupa angka sah.`,
          implication: 'Lengkapi angka skor valid atau ubah status nilai.',
          assessmentId: rec.assessmentId,
          recordId: rec.id,
          navigableTarget: 'assessment',
        });
      } else if (rec.rawScore < 0) {
        blockers.push({
          id: `blk_neg_${rec.id}`,
          severity: 'blocker',
          code: 'NEGATIVE_SCORE',
          title: `Skor negatif (${rec.rawScore}) pada "${rec.assessmentTitle || rec.assessmentId}"`,
          message: `Skor (${rec.rawScore}) kurang dari 0 pada penilaian "${rec.assessmentTitle || rec.assessmentId}".`,
          implication: 'Nilai akademik tidak dapat difinalisasi bila ada skor negatif.',
          assessmentId: rec.assessmentId,
          recordId: rec.id,
          navigableTarget: 'assessment',
        });
      } else if (rec.rawScore > rec.maxScore) {
        blockers.push({
          id: `blk_over_${rec.id}`,
          severity: 'blocker',
          code: 'SCORE_ABOVE_MAX',
          title: `Skor melebihi batas maksimal pada "${rec.assessmentTitle || rec.assessmentId}"`,
          message: `Skor (${rec.rawScore}) melampaui skor maksimal (${rec.maxScore}).`,
          implication: 'Koreksi skor agar tidak melebihi skor maksimal sebelum finalisasi.',
          assessmentId: rec.assessmentId,
          recordId: rec.id,
          navigableTarget: 'assessment',
        });
      }
    }

    if (rec.attemptRole === 'reassessment') {
      const hasLinkedOriginal =
        Boolean(rec.originalRecordId && allRecordIds.has(rec.originalRecordId)) ||
        (rec.recordGranularity === 'reassessment' &&
          Boolean(
            rec.sourceRef?.module === 'kelas_harian_remedial' &&
              rec.tpIds.length > 0 &&
              studentRecords.some(
                (other) =>
                  other.id !== rec.id &&
                  other.attemptRole === 'initial' &&
                  other.tpIds.some((tpId) => rec.tpIds.includes(tpId))
              )
          ));
      if (!hasLinkedOriginal) {
        blockers.push({
          id: `blk_reassess_link_${rec.id}`,
          severity: 'blocker',
          code: 'BROKEN_TP_RELATIONSHIP',
          title: `Tautan reassessment terputus pada "${rec.assessmentTitle || rec.assessmentId}"`,
          message: `Catatan reassessment (${rec.id}) tidak terhubung ke catatan penilaian awal yang sah.`,
          implication: 'Perbaiki tautan percobaan awal/reassessment sebelum finalisasi.',
          assessmentId: rec.assessmentId,
          recordId: rec.id,
          navigableTarget: 'tp',
        });
      }
    }

    if (validTpIdSet.size > 0) {
      for (const tpId of rec.tpIds || []) {
        if (!validTpIdSet.has(tpId)) {
          blockers.push({
            id: `blk_rec_tp_${rec.id}_${tpId}`,
            severity: 'blocker',
            code: 'BROKEN_TP_RELATIONSHIP',
            title: 'Relasi TP pada nilai tidak valid',
            message: `Catatan "${rec.assessmentTitle || rec.assessmentId}" menunjuk TP "${tpId}" yang tidak ditemukan pada konteks aktif.`,
            implication: 'Relasi TP yang rusak memengaruhi akurasi capaian TP siswa.',
            assessmentId: rec.assessmentId,
            tpId,
            recordId: rec.id,
            navigableTarget: 'assessment',
          });
        }
      }
    }

    const logicalKey = buildRecordLogicalKey(rec);
    const dupBucket = logicalKeyMap.get(logicalKey) || [];
    dupBucket.push(rec);
    logicalKeyMap.set(logicalKey, dupBucket);

    if (rec.recordGranularity !== 'evidence_item' && rec.recordGranularity !== 'reassessment') {
      const slotKey = `${rec.assessmentId}::${rec.attemptId}`;
      const slotBucket = slotByAssessAttempt.get(slotKey) || [];
      slotBucket.push(rec);
      slotByAssessAttempt.set(slotKey, slotBucket);
    }

    if (
      rec.scoreStatus === 'absent' ||
      rec.scoreStatus === 'exempt' ||
      rec.scoreStatus === 'not_assessed'
    ) {
      studentExplicitStatuses[`${rec.assessmentId}::${rec.id}`] = rec.scoreStatus;
    }
  }

  for (const [logicalKey, list] of logicalKeyMap.entries()) {
    if (list.length > 1) {
      const first = list[0];
      blockers.push({
        id: `blk_dup_${hashIdentifier32(logicalKey)}`,
        severity: 'blocker',
        code: 'DUPLICATE_LOGICAL_RECORD',
        title: `Duplikasi catatan nilai pada "${first.assessmentTitle || first.assessmentId}"`,
        message: `Ditemukan ${list.length} catatan logis identik untuk penilaian "${first.assessmentTitle || first.assessmentId}".`,
        implication: 'Selesaikan atau hapus catatan ganda sebelum melakukan finalisasi.',
        assessmentId: first.assessmentId,
        recordId: first.id,
        navigableTarget: 'assessment',
      });
    }
  }

  for (const [slotKey, list] of slotByAssessAttempt.entries()) {
    const distinctSources = new Set(list.map((r) => r.sourceType));
    if (distinctSources.size > 1) {
      const first = list[0];
      const hasAuto = distinctSources.has('internal_auto');
      blockers.push({
        id: `blk_conflict_${hashIdentifier32(slotKey)}`,
        severity: 'blocker',
        code: hasAuto ? 'PROTECTED_AUTO_CONFLICT' : 'UNRESOLVED_SOURCE_CONFLICT',
        title: hasAuto
          ? `Bentrok nilai otomatis dilindungi pada "${first.assessmentTitle || first.assessmentId}"`
          : `Konflik sumber nilai belum diselesaikan pada "${first.assessmentTitle || first.assessmentId}"`,
        message: `Penilaian "${first.assessmentTitle || first.assessmentId}" memiliki lebih dari satu sumber nilai (${Array.from(distinctSources).join(', ')}).`,
        implication: hasAuto
          ? 'Nilai otomatis AsesMerdeka tidak boleh ditimpa sumber lain; hapus entri konflik atau periksa di Rincian Penilaian.'
          : 'Pilih satu sumber nilai resmi agar tidak terjadi ambiguitas hasil.',
        assessmentId: first.assessmentId,
        recordId: first.id,
        navigableTarget: 'assessment',
      });
    }
  }

  // Relevant assessment definitions validation
  for (const assess of relevantAssessments) {
    if (!assess.title || !assess.title.trim() || typeof assess.defaultMaxScore !== 'number' || !Number.isFinite(assess.defaultMaxScore) || assess.defaultMaxScore <= 0) {
      blockers.push({
        id: `blk_adef_${assess.id}`,
        severity: 'blocker',
        code: 'INVALID_ASSESSMENT_DEFINITION',
        title: `Definisi penilaian "${assess.title || assess.id}" tidak valid`,
        message: `Penilaian memiliki judul kosong atau skor maksimal (${String(assess.defaultMaxScore)}) tidak valid.`,
        implication: 'Perbaiki pengaturan penilaian di Rincian Penilaian sebelum finalisasi.',
        assessmentId: assess.id,
        navigableTarget: 'assessment',
      });
    }
    if (assess.weight !== undefined && (typeof assess.weight !== 'number' || !Number.isFinite(assess.weight) || assess.weight <= 0)) {
      blockers.push({
        id: `blk_w_${assess.id}`,
        severity: 'blocker',
        code: 'INVALID_ASSESSMENT_WEIGHT',
        title: `Bobot penilaian "${assess.title}" tidak valid`,
        message: `Bobot tercatat (${String(assess.weight)}) harus berupa angka lebih dari 0.`,
        implication: 'Perhitungan nilai berbobot tidak dapat dipercaya bila bobot <= 0 atau tidak valid.',
        assessmentId: assess.id,
        navigableTarget: 'assessment',
      });
    }
    if (validTpIdSet.size > 0 && assess.originType !== 'legacy_projected') {
      for (const tpId of assess.tpIds || []) {
        if (!validTpIdSet.has(tpId)) {
          blockers.push({
            id: `blk_atp_${assess.id}_${tpId}`,
            severity: 'blocker',
            code: 'BROKEN_TP_RELATIONSHIP',
            title: `Relasi TP pada "${assess.title}" tidak valid`,
            message: `Penilaian "${assess.title}" tertaut ke TP "${tpId}" yang tidak ditemukan di konteks aktif.`,
            implication: 'Perbarui tautan TP pada penilaian terkait sebelum finalisasi.',
            assessmentId: assess.id,
            tpId,
            navigableTarget: 'assessment',
          });
        }
      }
    }
  }

  // Incomplete import batches that could affect this class/student
  for (const batch of snapshot.ledger.importBatches || []) {
    if (
      batch.contextScopeKey &&
      batch.contextScopeKey !== snapshot.academicContext.scopeKey
    ) {
      continue;
    }
    const terminalStatuses = new Set(['completed', 'completed_with_skips', 'duplicate_noop']);
    const isTerminal =
      (batch.status ? terminalStatuses.has(batch.status) : false) ||
      (batch.status === undefined &&
        batch.acceptedRows +
          (batch.replacedRows || 0) +
          batch.skippedRows +
          batch.conflictRows +
          (batch.rejectedRows || 0) >
          0) ||
      (batch.status === undefined && batch.totalRows === 0);
    if (!isTerminal) {
      blockers.push({
        id: `blk_batch_${batch.id}`,
        severity: 'blocker',
        code: 'INCOMPLETE_IMPORT_OPERATION',
        title: `Operasi impor Excel "${batch.fileName || batch.id}" belum tuntas`,
        message: `Batch impor Excel${batch.assessmentTitle ? ` pada "${batch.assessmentTitle}"` : ''} berstatus "${batch.status || 'tertunda'}" dan belum selesai penuh.`,
        implication: 'Selesaikan atau ulangi impor Excel secara bersih sebelum finalisasi agar data nilai lengkap.',
        assessmentId: batch.assessmentId,
        navigableTarget: 'assessment',
      });
    }
  }

  // Diagnostics from authoritative RN-02 subject & TP engines
  const allEngineDiags: CalculationDiagnostic[] = [
    ...subjectResult.diagnostics,
    ...tpResults.flatMap((r) => r.diagnostics),
  ];

  for (const diag of allEngineDiags) {
    if (diag.code === 'INVALID_SCORE') {
      const alreadyCaptured = blockers.some(
        (b) =>
          (b.code === 'NEGATIVE_SCORE' || b.code === 'SCORE_ABOVE_MAX' || b.code === 'INVALID_SCORE') &&
          (!diag.assessmentId || b.assessmentId === diag.assessmentId)
      );
      if (!alreadyCaptured) {
        blockers.push({
          id: `blk_rn02_score_${diag.recordId || diag.assessmentId || siswaId}`,
          severity: 'blocker',
          code: 'INVALID_SCORE',
          title: 'Skor tidak valid terdeteksi oleh kalkulasi',
          message: diag.message,
          implication: 'Koreksi skor bermasalah sebelum memfinalisasi nilai siswa.',
          assessmentId: diag.assessmentId,
          recordId: diag.recordId,
          navigableTarget: 'breakdown',
        });
      }
    } else if (diag.code === 'INVALID_WEIGHT') {
      blockers.push({
        id: `blk_rn02_weight_${diag.assessmentId || siswaId}`,
        severity: 'blocker',
        code: 'INVALID_ASSESSMENT_WEIGHT',
        title: 'Bobot penilaian tidak valid',
        message: diag.message,
        implication: 'Perbaiki pengaturan bobot penilaian sebelum finalisasi.',
        assessmentId: diag.assessmentId,
        navigableTarget: 'assessment',
      });
    } else if (diag.code === 'INVALID_ASSESSMENT_DEFINITION') {
      blockers.push({
        id: `blk_rn02_adef_${diag.assessmentId || siswaId}`,
        severity: 'blocker',
        code: 'INVALID_ASSESSMENT_DEFINITION',
        title: 'Definisi penilaian bermasalah',
        message: diag.message,
        implication: 'Perbaiki konfigurasi penilaian terlebih dahulu.',
        assessmentId: diag.assessmentId,
        navigableTarget: 'assessment',
      });
    } else if (diag.code === 'AMBIGUOUS_ASSESSMENT_COMPONENTS') {
      blockers.push({
        id: `blk_rn02_ambig_${diag.assessmentId || siswaId}`,
        severity: 'blocker',
        code: 'AMBIGUOUS_ASSESSMENT_COMPONENTS',
        title: 'Struktur komponen penilaian ambigu',
        message: diag.message,
        implication: 'Satukan atau rapikan definisi komponen penilaian agar agregasi tidak ambigu.',
        assessmentId: diag.assessmentId,
        navigableTarget: 'breakdown',
      });
    } else if (diag.code === 'INVALID_TP_RELATIONSHIP') {
      blockers.push({
        id: `blk_rn02_tp_${diag.tpId || diag.assessmentId || siswaId}`,
        severity: 'blocker',
        code: 'BROKEN_TP_RELATIONSHIP',
        title: 'Relasi TP tidak valid',
        message: diag.message,
        implication: 'Perbaiki kaitan TP pada penilaian atau bukti asesmen siswa.',
        assessmentId: diag.assessmentId,
        tpId: diag.tpId,
        navigableTarget: 'tp',
      });
    } else if (diag.code === 'INVALID_ACADEMIC_CONTEXT') {
      blockers.push({
        id: `blk_rn02_ctx_${diag.recordId || siswaId}`,
        severity: 'blocker',
        code: 'INVALID_ACADEMIC_CONTEXT',
        title: 'Konteks akademik tidak cocok',
        message: diag.message,
        implication: 'Pastikan seluruh nilai berasal dari kelas, mata pelajaran, dan semester yang sama.',
        assessmentId: diag.assessmentId,
        navigableTarget: 'breakdown',
      });
    } else if (diag.code === 'UNKNOWN_STUDENT_ID') {
      blockers.push({
        id: `blk_rn02_stu_${siswaId}`,
        severity: 'blocker',
        code: 'UNKNOWN_STUDENT_ID',
        title: 'Identitas siswa tidak dikenal',
        message: diag.message,
        implication: 'Siswa harus terdaftar sah di roster kelas aktif.',
        navigableTarget: 'breakdown',
      });
    } else if (diag.code === 'DEFAULT_WEIGHT_APPLIED') {
      warnings.push({
        id: `wrn_defw_${diag.assessmentId || siswaId}`,
        severity: 'warning',
        code: 'DEFAULT_WEIGHT_APPLIED',
        title: 'Bobot default 1 diterapkan pada sebagian penilaian',
        message: diag.message,
        implication: 'Karena sebagian penilaian tidak memiliki bobot eksplisit, sistem memakai bobot relatif 1 secara default. Pastikan pembobotan campuran ini memang dimaksudkan.',
        assessmentId: diag.assessmentId,
        navigableTarget: 'breakdown',
      });
    } else if (diag.code === 'LEGACY_SUMMARY_FALLBACK') {
      warnings.push({
        id: `wrn_legfb_${diag.tpId || diag.assessmentId || siswaId}`,
        severity: 'warning',
        code: 'LEGACY_SUMMARY_FALLBACK',
        title: 'Menggunakan nilai ringkasan Buku Nilai (fallback historis)',
        message: diag.message,
        implication: 'Belum tersedia bukti asesmen sub-TP terperinci, sehingga sistem memakai skor ringkasan Buku Nilai lama.',
        assessmentId: diag.assessmentId,
        tpId: diag.tpId,
        navigableTarget: 'breakdown',
      });
      warnings.push({
        id: `wrn_histgran_${diag.tpId || diag.assessmentId || siswaId}`,
        severity: 'warning',
        code: 'LIMITED_HISTORICAL_GRANULARITY',
        title: 'Granularitas data historis terbatas',
        message: 'Sebagian nilai bersumber dari ringkasan Buku Nilai tanpa rincian per butir aktivitas/percobaan.',
        implication: 'Hasil tetap sah dihitung, namun rincian riwayat percobaan per aktivitas tidak tersedia untuk sumber ringkasan ini.',
        assessmentId: diag.assessmentId,
        tpId: diag.tpId,
        navigableTarget: 'breakdown',
      });
    }
  }

  // Also inspect TP / breakdown granularities directly for legacy summary fallback
  const hasLegacySummaryInBreakdown =
    subjectResult.breakdown.some(
      (b) => b.included && b.granularity === 'legacy_summary'
    ) || tpResults.some((r) => r.usedLegacySummaryFallback);
  if (hasLegacySummaryInBreakdown && !warnings.some((w) => w.code === 'LEGACY_SUMMARY_FALLBACK')) {
    warnings.push({
      id: `wrn_legfb_direct_${siswaId}`,
      severity: 'warning',
      code: 'LEGACY_SUMMARY_FALLBACK',
      title: 'Menggunakan nilai ringkasan Buku Nilai (fallback historis)',
      message: 'Sebagian perhitungan nilai masih bertumpu pada ringkasan Buku Nilai karena bukti rincian per indikator belum tersedia.',
      implication: 'Pastikan angka ringkasan Buku Nilai telah sesuai sebelum mengunci nilai akhir.',
      navigableTarget: 'breakdown',
    });
    warnings.push({
      id: `wrn_histgran_direct_${siswaId}`,
      severity: 'warning',
      code: 'LIMITED_HISTORICAL_GRANULARITY',
      title: 'Granularitas data historis terbatas',
      message: 'Sebagian nilai tercatat pada tingkat ringkasan per TP tanpa daftar aktivitas terpisah.',
      implication: 'Rekapitulasi nilai tetap dihitung dari data ringkasan resmi tersebut.',
      navigableTarget: 'breakdown',
    });
  }

  // Fatal engine status check
  const tpHasFatalError = tpResults.some(
    (r) =>
      r.completeness === 'invalid_data' ||
      r.completeness === 'invalid_configuration' ||
      r.completeness === 'invalid_context'
  );
  const subjectHasFatalError =
    subjectResult.status === 'invalid_data' ||
    subjectResult.status === 'invalid_configuration' ||
    subjectResult.status === 'invalid_context';
  const hasCalculationFatalError = subjectHasFatalError || tpHasFatalError;

  if (hasCalculationFatalError && blockers.length === 0) {
    blockers.push({
      id: `blk_calc_fatal_${siswaId}`,
      severity: 'blocker',
      code: 'CALCULATION_FATAL_ERROR',
      title: 'Kalkulasi nilai melaporkan kesalahan fatal',
      message: `Status perhitungan nilai mata pelajaran: ${subjectResult.status}.`,
      implication: 'Nilai tidak dapat difinalisasi sebelum penyebab kesalahan kalkulasi diperbaiki.',
      navigableTarget: 'breakdown',
    });
  }

  // Missing subject-grade evidence (Note: valid score 0 has finalScore === 0, NEVER null!)
  const hasEligibleSubjectScore =
    subjectResult.finalScore !== null && typeof subjectResult.finalScore === 'number';
  if (!isFinalized && !hasEligibleSubjectScore) {
    blockers.push({
      id: `blk_no_subject_${siswaId}`,
      severity: 'blocker',
      code: 'NO_ELIGIBLE_SUBJECT_EVIDENCE',
      title: 'Belum ada nilai mata pelajaran yang memenuhi syarat hitung',
      message:
        'Siswa belum memiliki satu pun skor asesmen bernilai sah untuk menghasilkan Nilai Akhir mata pelajaran.',
      implication:
        'Nilai kosong tidak otomatis dianggap 0. Input minimal satu penilaian bernilai sah (termasuk 0 bila memang 0) sebelum memfinalisasi.',
      navigableTarget: 'breakdown',
    });
  }

  // Missing / explicit-status assessments (determined from actual contributing definitions + explicit score statuses)
  const missingAssessments: StudentMissingAssessmentInfo[] = [];
  const recordsByAssessId = new Map<string, GradeRecapRecord[]>();
  for (const r of studentRecords) {
    const arr = recordsByAssessId.get(r.assessmentId) || [];
    arr.push(r);
    recordsByAssessId.set(r.assessmentId, arr);
  }

  for (const assess of relevantAssessments) {
    const recsForAssess = recordsByAssessId.get(assess.id) || [];
    const contributes = assess.contributesToFinalGrade !== false;
    const hasScored = recsForAssess.some((r) => r.scoreStatus === 'scored');
    const hasAbsent = recsForAssess.some((r) => r.scoreStatus === 'absent');
    const hasExempt = recsForAssess.some((r) => r.scoreStatus === 'exempt');
    const hasNotAssessed = recsForAssess.some((r) => r.scoreStatus === 'not_assessed');

    if (hasAbsent && !hasScored) {
      missingAssessments.push({
        assessmentId: assess.id,
        assessmentTitle: assess.title,
        contributesToFinalGrade: contributes,
        reason: 'absent',
        requiredStatusNote:
          'Siswa berstatus Tidak Mengikuti (absent); tindak lanjuti atau konfirmasi sebelum finalisasi.',
      });
      warnings.push({
        id: `wrn_absent_${assess.id}_${siswaId}`,
        severity: 'warning',
        code: 'EXPLICIT_ABSENT',
        title: `Tidak Mengikuti pada "${assess.title}"`,
        message: `Penilaian "${assess.title}" tercatat berstatus Tidak Mengikuti (absent), bukan nilai 0.`,
        implication: 'Penilaian ini dikecualikan dari pembagi rata-rata saat ini. Pastikan memang tidak perlu susulan sebelum finalisasi.',
        assessmentId: assess.id,
        navigableTarget: 'assessment',
      });
    } else if (hasExempt && !hasScored) {
      warnings.push({
        id: `wrn_exempt_${assess.id}_${siswaId}`,
        severity: 'warning',
        code: 'EXPLICIT_EXEMPT',
        title: `Dikecualikan pada "${assess.title}"`,
        message: `Siswa berstatus Dikecualikan (exempt) pada "${assess.title}".`,
        implication: 'Penilaian ini sengaja tidak dimasukkan ke pembagi nilai siswa.',
        assessmentId: assess.id,
        navigableTarget: 'assessment',
      });
    } else if (hasNotAssessed && !hasScored) {
      missingAssessments.push({
        assessmentId: assess.id,
        assessmentTitle: assess.title,
        contributesToFinalGrade: contributes,
        reason: 'not_assessed',
        requiredStatusNote:
          'Status tercatat eksplisit Belum Dinilai; model asesmen belum membedakan wajib/opsional.',
      });
      warnings.push({
        id: `wrn_not_assessed_${assess.id}_${siswaId}`,
        severity: 'warning',
        code: 'EXPLICIT_NOT_ASSESSED',
        title: `Belum Dinilai pada "${assess.title}"`,
        message: `Penilaian "${assess.title}" berstatus eksplisit Belum Dinilai (not_assessed).`,
        implication: 'Skor belum masuk perhitungan dan tidak dianggap 0. Pastikan penilaian ini memang belum/tidak perlu dinilai sebelum finalisasi.',
        assessmentId: assess.id,
        navigableTarget: 'assessment',
      });
    } else if (recsForAssess.length === 0 && contributes && assess.originType !== 'legacy_projected') {
      missingAssessments.push({
        assessmentId: assess.id,
        assessmentTitle: assess.title,
        contributesToFinalGrade: true,
        reason: 'missing_record',
        requiredStatusNote:
          'Penilaian berkontribusi ke Nilai Akhir namun belum memiliki status wajib/opsional eksplisit pada skema data.',
      });
      if (hasEligibleSubjectScore) {
        warnings.push({
          id: `wrn_missing_${assess.id}_${siswaId}`,
          severity: 'warning',
          code: 'MISSING_ASSESSMENT_SCORE',
          title: `Nilai "${assess.title}" belum diisi`,
          message: `Siswa belum memiliki catatan nilai pada penilaian "${assess.title}" yang berkontribusi ke Nilai Akhir.`,
          implication: 'Model data saat ini tidak menandai apakah penilaian ini wajib atau opsional, sehingga status kelengkapan tetap Belum Lengkap sampai diisi atau dikonfirmasi sengaja dikosongkan.',
          assessmentId: assess.id,
          navigableTarget: 'assessment',
        });
        warnings.push({
          id: `wrn_req_indet_${assess.id}_${siswaId}`,
          severity: 'warning',
          code: 'REQUIRED_STATUS_INDETERMINATE',
          title: `Status wajib/opsional "${assess.title}" tidak dapat dipastikan otomatis`,
          message: `Skema penilaian "${assess.title}" hanya menyimpan kontribusi Nilai Akhir tanpa penanda wajib/opsional.`,
          implication: 'Guru wajib memeriksa secara manual apakah kekosongan skor ini memang sah dikecualikan/dilewati.',
          assessmentId: assess.id,
          navigableTarget: 'assessment',
        });
      }
    }
  }

  // Missing TP evidence warning (when subject scores exist or partial TPs assessed)
  if (snapshot.tpList.length > 0 && tpResults.length > 0) {
    const insufficientTps = tpResults.filter(
      (r) => r.completeness === 'no_evidence' || r.completeness === 'insufficient_evidence'
    );
    if (insufficientTps.length > 0 && hasEligibleSubjectScore) {
      warnings.push({
        id: `wrn_tp_missing_${siswaId}`,
        severity: 'warning',
        code: 'INSUFFICIENT_TP_EVIDENCE',
        title: `${insufficientTps.length} TP belum memiliki bukti asesmen cukup`,
        message: `TP berikut belum memiliki bukti capaian valid: ${insufficientTps
          .map((t) => t.tpKode || t.tpId)
          .join(', ')}.`,
        implication: 'Nilai rata-rata mata pelajaran tidak otomatis mengisi TP yang kosong; status TP tersebut akan tetap "Belum Ada Bukti" bila difinalisasi.',
        tpId: insufficientTps[0].tpId,
        navigableTarget: 'tp',
      });
    }
  }

  const dedupedBlockers = dedupIssues(blockers);
  const dedupedWarnings = dedupIssues(warnings);

  const nonLegacyOnlyEmpty =
    !hasEligibleSubjectScore &&
    dedupedBlockers.every((b) => b.code === 'NO_ELIGIBLE_SUBJECT_EVIDENCE');

  let status: StudentCompletenessStatus;
  if (isFinalized) {
    status = 'final';
  } else if (nonLegacyOnlyEmpty) {
    status = 'belum_ada_data';
  } else if (dedupedBlockers.length > 0 || missingAssessments.length > 0) {
    status = 'belum_lengkap';
  } else {
    status = 'siap_diperiksa';
  }

  const sourcesSet = new Set<GradeSourceType>();
  for (const b of subjectResult.breakdown) {
    if (b.included && b.sourceType) sourcesSet.add(b.sourceType);
  }
  for (const r of studentRecords) {
    if (r.scoreStatus === 'scored') sourcesSet.add(r.sourceType);
  }

  const recordedAssessmentCount = new Set(
    studentRecords
      .filter((r) => relevantAssessmentIds.has(r.assessmentId))
      .map((r) => r.assessmentId)
  ).size;
  const scoredAssessmentCount = new Set(
    studentRecords
      .filter((r) => relevantAssessmentIds.has(r.assessmentId) && r.scoreStatus === 'scored')
      .map((r) => r.assessmentId)
  ).size;

  const usedLegacySummaryFallback =
    hasLegacySummaryInBreakdown ||
    dedupedWarnings.some((w) => w.code === 'LEGACY_SUMMARY_FALLBACK');
  const usedReassessment =
    subjectResult.breakdown.some((b) => b.reassessmentResolution?.reassessmentSelected) ||
    tpResults.some((r) =>
      r.selectedEvidence.some((e) => e.reassessmentResolution.reassessmentSelected)
    );

  const fingerprint = computeStudentFinalizationFingerprint({
    siswaId,
    snapshot,
    subjectResult,
    tpResults,
  });

  const canFinalize = !isFinalized && dedupedBlockers.length === 0;
  const requiresWarningAcknowledgment = dedupedWarnings.length > 0;

  return {
    siswaId,
    nama: student?.nama || siswaId,
    nis: student?.nis || '',
    nisn: student?.nisn,
    status,
    isFinalized,
    finalizedAt,
    canFinalize,
    canReopen: isFinalized && !snapshot.isSimulatedData,
    requiresWarningAcknowledgment,
    hasCalculationFatalError,
    subjectFinalScore: isFinalized && subjectResult.finalScore === null ? (nilaiRow?.nilaiAkhir ?? null) : subjectResult.finalScore,
    predikatKKTP:
      isFinalized && subjectResult.finalScore === null && nilaiRow?.predikatKKTP
        ? nilaiRow.predikatKKTP
        : subjectResult.predikatKKTP,
    subjectStatus: subjectResult.status,
    tpSummary,
    relevanceAssessmentCount: relevantAssessments.length,
    recordedAssessmentCount,
    scoredAssessmentCount,
    missingAssessments,
    blockers: dedupedBlockers,
    warnings: dedupedWarnings,
    sourcesUsed: Array.from(sourcesSet),
    usedLegacySummaryFallback,
    usedReassessment,
    fingerprint,
  };
}

export function evaluateClassCompletenessAndReadiness(
  snapshot: RekapNilaiContextSnapshot
): ClassCompletenessAndReadinessReport {
  const studentsReadiness: StudentFinalizationReadiness[] = [];
  const byStudentId: Record<string, StudentFinalizationReadiness> = {};

  for (const stu of snapshot.activeStudents) {
    const readiness = evaluateStudentCompleteness({
      siswaId: stu.id,
      snapshot,
    });
    studentsReadiness.push(readiness);
    byStudentId[stu.id] = readiness;
  }

  // Detect orphan / unknown student IDs sitting in ledger records (respecting archived students separately)
  const knownRosterIds = new Set<string>([
    ...snapshot.activeStudents.map((s) => s.id),
    ...snapshot.archivedStudents.map((s) => s.id),
  ]);
  const contextIssuesRaw: StudentCompletenessBlockerIssue[] = [];
  const unknownLedgerIds = new Set<string>();
  for (const rec of snapshot.ledger.records) {
    if (!knownRosterIds.has(rec.siswaId)) {
      unknownLedgerIds.add(rec.siswaId);
    }
    if (rec.contextScopeKey && rec.contextScopeKey !== snapshot.academicContext.scopeKey) {
      contextIssuesRaw.push({
        id: `ctx_scope_${rec.id}`,
        severity: 'blocker',
        code: 'INVALID_ACADEMIC_CONTEXT',
        title: 'Catatan lintas konteks akademik',
        message: `Catatan "${rec.assessmentTitle || rec.assessmentId}" (${rec.siswaId}) memiliki ruang lingkup berbeda.`,
        implication: 'Data lintas kelas/semester/mapel diisolasi agar tidak mencemari perhitungan.',
        assessmentId: rec.assessmentId,
        recordId: rec.id,
        navigableTarget: 'breakdown',
      });
    }
  }
  for (const ghostId of unknownLedgerIds) {
    contextIssuesRaw.push({
      id: `ctx_unknown_${ghostId}`,
      severity: 'blocker',
      code: 'UNKNOWN_STUDENT_ID',
      title: `Catatan nilai untuk ID siswa tidak dikenal (${ghostId})`,
      message: `Terdapat nilai di ledger untuk "${ghostId}" yang tidak ada pada roster aktif maupun arsip kelas ini.`,
      implication: 'Nilai yatim tidak dimasukkan ke ringkasan kelas dan perlu ditinjau.',
      navigableTarget: 'breakdown',
    });
  }
  const contextIssues = dedupIssues(contextIssuesRaw);

  let noDataCount = 0;
  let incompleteCount = 0;
  let readyForReviewCount = 0;
  let finalizedCount = 0;
  let needsAttentionCount = 0;
  let studentsWithBlockersCount = 0;
  let studentsWithWarningsCount = 0;
  let totalBlockerCount = contextIssues.length;
  let totalWarningCount = 0;

  for (const st of studentsReadiness) {
    if (st.status === 'belum_ada_data') noDataCount += 1;
    else if (st.status === 'belum_lengkap') incompleteCount += 1;
    else if (st.status === 'siap_diperiksa') readyForReviewCount += 1;
    else if (st.status === 'final') finalizedCount += 1;

    if (st.blockers.length > 0) studentsWithBlockersCount += 1;
    if (st.warnings.length > 0) studentsWithWarningsCount += 1;
    totalBlockerCount += st.blockers.length;
    totalWarningCount += st.warnings.length;

    if (!st.isFinalized && (st.blockers.length > 0 || st.warnings.length > 0 || st.status !== 'siap_diperiksa')) {
      needsAttentionCount += 1;
    }
  }

  let contextStatus: ClassContextCompletenessStatus;
  const totalStudents = studentsReadiness.length;
  if (snapshot.isSimulatedData) {
    contextStatus = 'simulasi';
  } else if (totalStudents === 0) {
    contextStatus = 'belum_ada_data';
  } else if (finalizedCount === totalStudents) {
    contextStatus = 'semua_final';
  } else if (finalizedCount > 0) {
    contextStatus = 'sebagian_final';
  } else if (noDataCount === totalStudents) {
    contextStatus = 'belum_ada_data';
  } else if (incompleteCount > 0 || noDataCount > 0) {
    contextStatus = 'belum_lengkap';
  } else {
    contextStatus = 'siap_diperiksa';
  }

  return {
    contextScopeKey: snapshot.academicContext.scopeKey,
    isSimulatedData: snapshot.isSimulatedData,
    contextStatus,
    totalStudents,
    archivedStudentCount: snapshot.archivedStudents.length,
    noDataCount,
    incompleteCount,
    readyForReviewCount,
    finalizedCount,
    needsAttentionCount,
    studentsWithBlockersCount,
    studentsWithWarningsCount,
    totalBlockerCount,
    totalWarningCount,
    students: studentsReadiness,
    byStudentId,
    contextIssues,
  };
}

export function buildStudentFinalizationPreview(params: {
  profile: SchoolProfile;
  siswaId: string;
  snapshot?: RekapNilaiContextSnapshot;
}): { ok: true; preview: StudentFinalizationPreview } | { ok: false; code: FinalizationErrorCode; message: string } {
  const snapshot = params.snapshot ?? loadRekapNilaiContextSnapshot(params.profile);
  if (snapshot.isSimulatedData) {
    return {
      ok: false,
      code: 'SIMULATED_DATA_BLOCKED',
      message: 'Dataset simulasi contoh tidak dapat ditinjau untuk finalisasi nilai resmi.',
    };
  }
  const student = snapshot.activeStudents.find((s) => s.id === params.siswaId);
  if (!student) {
    return {
      ok: false,
      code: 'UNKNOWN_STUDENT_ID',
      message: `Siswa dengan ID "${params.siswaId}" tidak ditemukan di roster aktif kelas ${snapshot.academicContext.rombel}.`,
    };
  }

  const subjectResult =
    snapshot.subjectGrades.resultsByStudentId[student.id] ??
    calculateStudentSubjectGrade({
      ledger: snapshot.ledger,
      kelasHarian: snapshot.kelasHarian,
      tpList: snapshot.tpList,
      schoolProfile: snapshot.profile,
      bobotPolicy: snapshot.kelasHarian?.bobotNilai,
      siswaId: student.id,
    });
  const tpResults =
    snapshot.tpAchievements.studentResultsByStudentId[student.id]?.tpResults ??
    [];
  const readiness = evaluateStudentCompleteness({
    siswaId: student.id,
    snapshot,
    subjectResultOverride: subjectResult,
    tpResultsOverride: tpResults,
  });

  const relevantAssessments = getRelevantAssessments(snapshot.ledger);
  const breakdownByAssessId = new Map(
    subjectResult.breakdown.map((b) => [b.assessmentId, b])
  );
  const previewRows: FinalizationPreviewAssessmentRow[] = [];
  const provenanceSet = new Set<string>();

  for (const assess of relevantAssessments) {
    const bItem = breakdownByAssessId.get(assess.id);
    const matchingRecs = snapshot.ledger.records.filter(
      (r) => r.siswaId === student.id && r.assessmentId === assess.id
    );
    if (bItem) {
      const status: GradeScoreStatus | 'missing' =
        bItem.selectedRecord?.scoreStatus || 'not_assessed';
      const srcLabel =
        bItem.sourceType === 'internal_auto'
          ? bItem.granularity === 'legacy_summary'
            ? 'Ringkasan Buku Nilai (Otomatis)'
            : bItem.granularity === 'reassessment'
            ? 'Reassessment / Remedial (Otomatis)'
            : 'Bukti Sub-TP (Otomatis)'
          : bItem.sourceType === 'manual'
          ? 'Input Manual Guru'
          : bItem.sourceType === 'excel_import'
          ? 'Impor Excel Resmi'
          : 'Otomatis';
      if (bItem.included) provenanceSet.add(srcLabel);
      previewRows.push({
        assessmentId: assess.id,
        assessmentTitle: assess.title,
        sourceType: bItem.sourceType,
        granularity: bItem.granularity,
        scoreStatus: status,
        rawScore: bItem.rawScore,
        maxScore: bItem.maxScore,
        normalizedScore: bItem.normalizedScore,
        appliedWeight: bItem.appliedWeight,
        included: bItem.included,
        inclusionReason:
          bItem.exclusionReason ||
          (bItem.included
            ? 'Masuk ke perhitungan Nilai Akhir mata pelajaran'
            : 'Tidak dihitung'),
      });
    } else if (matchingRecs.length > 0) {
      const rec = matchingRecs[matchingRecs.length - 1];
      previewRows.push({
        assessmentId: assess.id,
        assessmentTitle: assess.title,
        sourceType: rec.sourceType,
        granularity: rec.recordGranularity || null,
        scoreStatus: rec.scoreStatus,
        rawScore: rec.rawScore,
        maxScore: rec.maxScore,
        normalizedScore:
          rec.scoreStatus === 'scored' && typeof rec.rawScore === 'number' && rec.maxScore > 0
            ? (rec.rawScore / rec.maxScore) * 100
            : null,
        appliedWeight: assess.weight ?? null,
        included: false,
        inclusionReason:
          assess.contributesToFinalGrade === false
            ? 'Khusus capaian TP (tidak masuk Nilai Akhir mapel)'
            : 'Catatan tercatat namun tidak masuk pembobotan mapel',
      });
    } else if (assess.originType !== 'legacy_projected') {
      previewRows.push({
        assessmentId: assess.id,
        assessmentTitle: assess.title,
        sourceType: null,
        granularity: null,
        scoreStatus: 'missing',
        rawScore: null,
        maxScore: assess.defaultMaxScore,
        normalizedScore: null,
        appliedWeight: assess.weight ?? null,
        included: false,
        inclusionReason:
          assess.contributesToFinalGrade === false
            ? 'Penilaian khusus TP belum memiliki skor untuk siswa ini'
            : 'Belum ada catatan nilai untuk penilaian ini',
      });
    }
  }

  return {
    ok: true,
    preview: {
      policyVersion: FINALIZATION_POLICY_VERSION,
      contextScopeKey: snapshot.academicContext.scopeKey,
      academicYear: snapshot.academicContext.tahunAjaran,
      semester: snapshot.academicContext.semester,
      subject: snapshot.academicContext.mataPelajaran,
      rombel: snapshot.academicContext.rombel,
      student,
      readiness,
      subjectResult,
      tpResults,
      assessments: previewRows,
      sourceProvenance: Array.from(provenanceSet),
      calculationDiagnostics: subjectResult.diagnostics,
      fingerprint: readiness.fingerprint,
      persistedLedgerUpdatedAt: snapshot.persistedLedgerExists ? snapshot.ledger.updatedAt : null,
      persistedHarianSignature: computeHarianStudentSignature(
        snapshot.kelasHarian,
        student.id,
        snapshot.academicContext.scopeKey
      ),
    },
  };
}

function buildAuthoritativeKelasHarianForPersistence(
  snapshot: RekapNilaiContextSnapshot,
  profile: SchoolProfile
): KelasHarianData {
  if (snapshot.kelasHarian) {
    const existingIds = new Set(snapshot.kelasHarian.daftarNilai.map((n) => n.siswaId));
    const missingRows = snapshot.activeStudents
      .filter((s) => !existingIds.has(s.id))
      .map((s) => createBlankNilaiItem(s, [...snapshot.tpList]));
    return missingRows.length > 0
      ? {
          ...snapshot.kelasHarian,
          daftarNilai: [...snapshot.kelasHarian.daftarNilai, ...missingRows],
        }
      : snapshot.kelasHarian;
  }

  const ctx = resolveAcademicContext(profile);
  return {
    rombel: ctx.rombel,
    mataPelajaran: ctx.mataPelajaran,
    semester: (ctx.semester as KelasHarianData['semester']) || '1 (Ganjil)',
    tahunAjaran: ctx.tahunAjaran,
    isSimulated: false,
    dataSource: 'user_manual',
    verifiedActualAt: new Date().toISOString(),
    daftarSiswa: [...snapshot.activeStudents],
    archivedSiswa: [...snapshot.archivedStudents],
    daftarPresensi: [],
    daftarJurnal: [],
    daftarNilai: snapshot.activeStudents.map((s) =>
      createBlankNilaiItem(s, [...snapshot.tpList])
    ),
  };
}

function rollbackLocalStorageKey(storageKey: string, previousRaw: string | null): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (previousRaw === null) {
      localStorage.removeItem(storageKey);
    } else {
      localStorage.setItem(storageKey, previousRaw);
    }
  } catch {
    // best-effort rollback
  }
}

function persistCrossKeyTransaction(params: {
  profile: SchoolProfile;
  nextLedger: GradeRecapLedgerV2;
  nextKelasHarian: KelasHarianData;
}):
  | { ok: true; ledger: GradeRecapLedgerV2 }
  | { ok: false; message: string } {
  const ledgerKey = buildGradeRecapLedgerStorageKey(params.profile);
  const prevLedgerRaw =
    typeof localStorage !== 'undefined' ? localStorage.getItem(ledgerKey) : null;

  const ledgerWriteRes = saveGradeRecapLedger(params.profile, params.nextLedger);
  if (!ledgerWriteRes.ok) {
    return {
      ok: false,
      message: ledgerWriteRes.message || 'Gagal menyimpan riwayat finalisasi ke ledger.',
    };
  }

  try {
    saveKelasHarianData(params.profile, params.nextKelasHarian, {
      skipRosterSync: true,
      throwOnStorageError: true,
    });
  } catch (err) {
    rollbackLocalStorageKey(ledgerKey, prevLedgerRaw);
    const errMsg =
      err instanceof Error && err.name === 'QuotaExceededError'
        ? 'Penyimpanan lokal browser penuh (QuotaExceededError). Perubahan finalisasi dibatalkan sepenuhnya agar data tidak setengah tersimpan.'
        : err instanceof Error && err.message
        ? `${err.message} (Penyimpanan dibatalkan dengan rollback aman).`
        : 'Gagal menyimpan status finalisasi kelas harian; seluruh perubahan dibatalkan secara aman.';
    return {
      ok: false,
      message: errMsg,
    };
  }

  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('asesmerdeka:workspace-draft-saved'));
    }
  } catch {
    // ignore outside DOM
  }
  try {
    pushWorkspaceToCloud(undefined, undefined, { isAutoSync: true }).catch(() => {});
  } catch {
    // ignore sync trigger error
  }

  return {
    ok: true,
    ledger: ledgerWriteRes.ledger || params.nextLedger,
  };
}

export function finalizeStudentGradeRecap(params: {
  profile: SchoolProfile;
  siswaId: string;
  expectedFingerprint?: string;
  expectedContextScopeKey?: string;
  expectedPersistedLedgerUpdatedAt?: string | null;
  expectedPersistedHarianSignature?: string;
  acknowledgedWarningCodes?: readonly CompletenessWarningCode[];
  acknowledgmentNote?: string;
  actor?: FinalizationActorContext;
  nowIso?: string;
  recordBlockedAttemptAudit?: boolean;
}): FinalizationOperationResult {
  const { profile, siswaId } = params;
  const nowIso = params.nowIso || new Date().toISOString();

  // 1. Authorization preflight
  const auth = validateActorAuthorization(profile, params.actor);
  if (!auth.authorized) {
    return {
      ok: false,
      code: 'UNAUTHORIZED_ACTOR',
      message: auth.reason,
    };
  }

  // 2. Context consistency check before snapshot reload
  const expectedScopeKey = buildGradeRecapLedgerStorageKey(profile);
  if (
    params.expectedContextScopeKey &&
    params.expectedContextScopeKey !== expectedScopeKey
  ) {
    return {
      ok: false,
      code: 'ACADEMIC_CONTEXT_MISMATCH',
      message: 'Konteks kelas/semester/mata pelajaran berubah sebelum finalisasi dikonfirmasi. Muat ulang pratinjau terlebih dahulu.',
    };
  }

  // 3. Reload authoritative persisted snapshot from LocalStorage (never trust stale UI state)
  const snapshot = loadRekapNilaiContextSnapshot(profile);
  if (snapshot.isSimulatedData) {
    return {
      ok: false,
      code: 'SIMULATED_DATA_BLOCKED',
      message: 'Data simulasi contoh tidak diizinkan untuk difinalisasi.',
    };
  }

  // 4. Verify student identity
  const student = snapshot.activeStudents.find((s) => s.id === siswaId);
  if (!student) {
    return {
      ok: false,
      code: 'UNKNOWN_STUDENT_ID',
      message: `Siswa (${siswaId}) tidak ditemukan di roster kelas aktif.`,
    };
  }

  // 5. Reject/handle idempotent duplicate finalization
  const existingNilai = snapshot.nilaiByStudentId[siswaId];
  if (isNilaiItemFinalized(existingNilai)) {
    return {
      ok: false,
      alreadyFinalized: true,
      code: 'ALREADY_FINALIZED',
      message: `Nilai ${student.nama} sudah berstatus Final sejak ${existingNilai.finalizedAt || 'sebelumnya'}.`,
      finalizedAt: existingNilai.finalizedAt,
    };
  }

  // 6. Fresh RN-02 subject grade & TP achievements + completeness evaluation + fingerprint
  const previewRes = buildStudentFinalizationPreview({
    profile,
    siswaId,
    snapshot,
  });
  if (!previewRes.ok) {
    return {
      ok: false,
      code: previewRes.code,
      message: previewRes.message,
    };
  }
  const { readiness, subjectResult, fingerprint, persistedLedgerUpdatedAt, persistedHarianSignature } =
    previewRes.preview;

  // 7. Concurrency & stale-preview check
  const hasStaleFingerprint =
    Boolean(params.expectedFingerprint && params.expectedFingerprint !== fingerprint);
  const hasStaleLedgerTimestamp =
    params.expectedPersistedLedgerUpdatedAt !== undefined &&
    params.expectedPersistedLedgerUpdatedAt !== persistedLedgerUpdatedAt;
  const hasStaleHarianSig =
    Boolean(
      params.expectedPersistedHarianSignature &&
        params.expectedPersistedHarianSignature !== persistedHarianSignature
    );
  if (hasStaleFingerprint || hasStaleLedgerTimestamp || hasStaleHarianSig) {
    return {
      ok: false,
      code: 'STALE_PREVIEW',
      message:
        'Data nilai, definisi penilaian, atau riwayat kelas berubah sejak pratinjau dibuka. Muat ulang pratinjau terlebih dahulu sebelum mengonfirmasi finalisasi.',
      fingerprint,
    };
  }

  // 8. Blocking issues enforcement
  if (readiness.blockers.length > 0) {
    if (params.recordBlockedAttemptAudit) {
      const blockedAppend = appendGradeLedgerAuditEvent(
        snapshot.ledger,
        {
          action: 'finalization_blocked',
          siswaId,
          contextScopeKey: snapshot.academicContext.scopeKey,
          actor: auth.actorName,
          deviceId: auth.deviceId,
          policyVersion: FINALIZATION_POLICY_VERSION,
          blockingCodes: readiness.blockers.map((b) => b.code),
          summary: `Finalisasi ${student.nama} diblokir (${readiness.blockers.map((b) => b.code).join(', ')}).`,
        },
        nowIso
      );
      saveGradeRecapLedger(profile, blockedAppend.ledger);
    }

    return {
      ok: false,
      code: 'FINALIZATION_BLOCKED',
      message: `Finalisasi ${student.nama} diblokir karena masih terdapat ${readiness.blockers.length} masalah pemblokir: ${readiness.blockers[0].title}.`,
      blockers: readiness.blockers,
      fingerprint,
    };
  }

  // 9. Explicit warning acknowledgment check
  if (readiness.warnings.length > 0) {
    const ackSet = new Set(params.acknowledgedWarningCodes || []);
    const missingWarningCodes = Array.from(
      new Set(readiness.warnings.map((w) => w.code).filter((code) => !ackSet.has(code)))
    );
    if (missingWarningCodes.length > 0) {
      return {
        ok: false,
        code: 'WARNING_ACKNOWLEDGMENT_REQUIRED',
        message:
          'Terdapat peringatan tinjauan yang belum dikonfirmasi/disetujui guru sebelum finalisasi.',
        missingWarningCodes,
        fingerprint,
      };
    }
  }

  // 10. Delegate final state construction to authoritative domain function `finalizeERaporStudent`
  const workingHarian = buildAuthoritativeKelasHarianForPersistence(snapshot, profile);
  const targetRow =
    workingHarian.daftarNilai.find((n) => n.siswaId === siswaId) ||
    createBlankNilaiItem(student, [...snapshot.tpList]);

  const officialRes = finalizeERaporStudent(
    targetRow,
    workingHarian.daftarPresensi,
    [...snapshot.tpList],
    workingHarian.bobotNilai,
    {
      consolidatedGradeRecap: {
        finalScore: subjectResult.finalScore as number,
        predikatKKTP: subjectResult.predikatKKTP,
        finalizedAt: nowIso,
      },
    }
  );

  if (!officialRes.success || officialRes.updated.statusRapor !== 'final') {
    return {
      ok: false,
      code: 'OFFICIAL_DOMAIN_REJECTED',
      message: officialRes.message || 'Fungsi finalisasi resmi menolak penguncian nilai siswa ini.',
      fingerprint,
    };
  }

  const nextKelasHarian: KelasHarianData = {
    ...workingHarian,
    daftarNilai: workingHarian.daftarNilai.map((row) =>
      row.siswaId === siswaId ? officialRes.updated : row
    ),
  };

  // 11. Prepare synced base ledger and append `student_finalized` audit event
  const persistedExistingLedger =
    getGradeRecapLedger(profile) ??
    createEmptyGradeRecapLedger(profile, workingHarian.verifiedActualAt || nowIso);
  const syncedLedger = syncLegacyKelasHarianToLedger(
    persistedExistingLedger,
    workingHarian,
    [...snapshot.tpList],
    { includeSimulated: false, nowIso }
  ).ledger;

  const acknowledgedCodes = Array.from(
    new Set(readiness.warnings.map((w) => w.code))
  );
  const ackNoteTrimmed = params.acknowledgmentNote?.trim();

  const auditAppend = appendGradeLedgerAuditEvent(
    syncedLedger,
    {
      action: 'student_finalized',
      siswaId,
      contextScopeKey: snapshot.academicContext.scopeKey,
      actor: auth.actorName,
      deviceId: auth.deviceId,
      finalizationFingerprint: fingerprint,
      policyVersion: FINALIZATION_POLICY_VERSION,
      subjectFinalScore: subjectResult.finalScore,
      predikatKKTP: subjectResult.predikatKKTP,
      tpSummary: readiness.tpSummary,
      ...(acknowledgedCodes.length > 0 ? { acknowledgedWarnings: acknowledgedCodes } : {}),
      ...(ackNoteTrimmed ? { reason: ackNoteTrimmed } : {}),
      summary: `Nilai akhir ${student.nama} (${subjectResult.finalScore} · ${subjectResult.predikatKKTP}) difinalisasi oleh ${auth.actorName}.`,
    },
    nowIso
  );

  // 12. Persist ledger + KelasHarianData with compensating rollback safety
  const persistTx = persistCrossKeyTransaction({
    profile,
    nextLedger: auditAppend.ledger,
    nextKelasHarian,
  });

  if (!persistTx.ok) {
    return {
      ok: false,
      code: 'PERSISTENCE_FAILED',
      message: persistTx.message,
      fingerprint,
    };
  }

  return {
    ok: true,
    message: `Nilai akhir ${student.nama} (${subjectResult.finalScore} · ${subjectResult.predikatKKTP}) berhasil difinalisasi dan dikunci.`,
    finalizedAt: officialRes.updated.finalizedAt || nowIso,
    fingerprint,
    auditEvent: auditAppend.event,
    ledger: persistTx.ledger,
  };
}

export function reopenStudentGradeRecap(params: {
  profile: SchoolProfile;
  siswaId: string;
  reason: string;
  expectedContextScopeKey?: string;
  actor?: FinalizationActorContext;
  nowIso?: string;
}): ReopenOperationResult {
  const { profile, siswaId } = params;
  const nowIso = params.nowIso || new Date().toISOString();

  // 1. Authorization validation
  const auth = validateActorAuthorization(profile, params.actor);
  if (!auth.authorized) {
    return {
      ok: false,
      code: 'UNAUTHORIZED_ACTOR',
      message: auth.reason,
    };
  }

  // 2. Mandatory reason validation
  const cleanReason = (params.reason || '').trim();
  if (cleanReason.length < 3) {
    return {
      ok: false,
      code: 'REOPEN_REASON_REQUIRED',
      message: 'Alasan pembukaan kembali finalisasi wajib diisi dengan jelas (minimal 3 karakter).',
    };
  }

  // 3. Context check
  const expectedScopeKey = buildGradeRecapLedgerStorageKey(profile);
  if (
    params.expectedContextScopeKey &&
    params.expectedContextScopeKey !== expectedScopeKey
  ) {
    return {
      ok: false,
      code: 'ACADEMIC_CONTEXT_MISMATCH',
      message: 'Konteks kelas/semester/mata pelajaran berubah. Muat ulang halaman sebelum membuka kembali finalisasi.',
    };
  }

  // 4. Reload fresh persisted state
  const snapshot = loadRekapNilaiContextSnapshot(profile);
  if (snapshot.isSimulatedData) {
    return {
      ok: false,
      code: 'SIMULATED_DATA_BLOCKED',
      message: 'Dataset simulasi contoh tidak dapat dimodifikasi sebagai finalisasi resmi.',
    };
  }

  const student = snapshot.activeStudents.find((s) => s.id === siswaId);
  if (!student) {
    return {
      ok: false,
      code: 'UNKNOWN_STUDENT_ID',
      message: `Siswa (${siswaId}) tidak ditemukan di roster kelas aktif.`,
    };
  }

  const currentNilai = snapshot.nilaiByStudentId[siswaId];
  if (!isNilaiItemFinalized(currentNilai) || !snapshot.kelasHarian) {
    return {
      ok: false,
      code: 'NOT_FINALIZED',
      message: `Nilai ${student.nama} saat ini tidak berstatus Final sehingga tidak perlu dibuka kembali.`,
    };
  }

  // 5. Call authoritative domain reopen function (preserves all scores & reassessment history)
  const reopenDomainRes = reopenFinalizedERaporStudent(
    snapshot.kelasHarian,
    siswaId,
    [...snapshot.tpList],
    {
      requireFinalized: true,
      reason: cleanReason,
      preserveStatusAsDraftWhenConsolidated: true,
    }
  );
  if (!reopenDomainRes.ok || reopenDomainRes.blocked) {
    return {
      ok: false,
      code: 'OFFICIAL_DOMAIN_REJECTED',
      message: reopenDomainRes.message || 'Gagal membuka kembali status Final siswa.',
    };
  }

  // 6. Locate previous finalization event ID (append-only, never deletes historical events)
  const persistedExistingLedger =
    getGradeRecapLedger(profile) ??
    createEmptyGradeRecapLedger(profile, snapshot.kelasHarian.verifiedActualAt || nowIso);
  const previousFinalEvent = [...(persistedExistingLedger.auditTrail || [])]
    .reverse()
    .find((ev) => ev.siswaId === siswaId && ev.action === 'student_finalized');

  const auditAppend = appendGradeLedgerAuditEvent(
    persistedExistingLedger,
    {
      action: 'student_reopened',
      siswaId,
      contextScopeKey: snapshot.academicContext.scopeKey,
      actor: auth.actorName,
      deviceId: auth.deviceId,
      reason: cleanReason,
      previousFinalizationEventId: previousFinalEvent?.id,
      finalizationFingerprint: previousFinalEvent?.finalizationFingerprint,
      policyVersion: FINALIZATION_POLICY_VERSION,
      summary: `Kunci finalisasi ${student.nama} dibuka kembali oleh ${auth.actorName}. Alasan: ${cleanReason}`,
    },
    nowIso
  );

  // 7. Cross-key transactional persist with rollback
  const persistTx = persistCrossKeyTransaction({
    profile,
    nextLedger: auditAppend.ledger,
    nextKelasHarian: reopenDomainRes.updated,
  });

  if (!persistTx.ok) {
    return {
      ok: false,
      code: 'PERSISTENCE_FAILED',
      message: persistTx.message,
    };
  }

  return {
    ok: true,
    message: `Finalisasi ${student.nama} berhasil dibuka kembali. Nilai dan riwayat reassessment tetap terjaga dan kini dapat direvisi.`,
    auditEvent: auditAppend.event,
    ledger: persistTx.ledger,
  };
}

export function getStudentFinalizationHistory(
  ledger: Pick<GradeRecapLedgerV2, 'auditTrail'>,
  siswaId: string
): readonly StudentFinalizationHistoryItem[] {
  const relevantActions = new Set<GradeLedgerAuditEvent['action']>([
    'student_finalized',
    'student_reopened',
    'finalization_blocked',
    'mutation_blocked_finalized',
  ]);
  const items: Array<{ item: StudentFinalizationHistoryItem; idx: number }> = [];
  const trail = ledger.auditTrail || [];
  for (let idx = 0; idx < trail.length; idx++) {
    const ev = trail[idx];
    if (ev.siswaId !== siswaId || !relevantActions.has(ev.action)) continue;
    items.push({
      idx,
      item: {
        id: ev.id,
        at: ev.at,
        action: ev.action,
        actor: ev.actor || 'Sistem / Guru',
        reason: ev.reason,
        summary: ev.summary,
        fingerprint: ev.finalizationFingerprint,
        previousFinalizationEventId: ev.previousFinalizationEventId,
        subjectFinalScore: ev.subjectFinalScore,
        predikatKKTP: ev.predikatKKTP,
        tpSummary: ev.tpSummary,
        acknowledgedWarnings: ev.acknowledgedWarnings,
        blockingCodes: ev.blockingCodes,
        policyVersion: ev.policyVersion,
      },
    });
  }
  return items
    .sort((a, b) => {
      const cmp = b.item.at.localeCompare(a.item.at);
      return cmp !== 0 ? cmp : b.idx - a.idx;
    })
    .map((x) => x.item);
}

export function getFinalizationStatusLabel(status: StudentCompletenessStatus): string {
  switch (status) {
    case 'final':
      return 'Final';
    case 'siap_diperiksa':
      return 'Siap diperiksa';
    case 'belum_lengkap':
      return 'Belum lengkap';
    case 'belum_ada_data':
    default:
      return 'Belum ada data';
  }
}

export function getStudentStatusBadgeStyle(status: StudentCompletenessStatus): {
  label: string;
  bg: string;
  fg: string;
  border: string;
} {
  switch (status) {
    case 'final':
      return {
        label: getFinalizationStatusLabel('final'),
        bg: '#ecfdf5',
        fg: '#047857',
        border: '#a7f3d0',
      };
    case 'siap_diperiksa':
      return {
        label: getFinalizationStatusLabel('siap_diperiksa'),
        bg: '#eff6ff',
        fg: '#1d4ed8',
        border: '#bfdbfe',
      };
    case 'belum_lengkap':
      return {
        label: getFinalizationStatusLabel('belum_lengkap'),
        bg: '#fffbeb',
        fg: '#b45309',
        border: '#fde68a',
      };
    case 'belum_ada_data':
    default:
      return {
        label: getFinalizationStatusLabel('belum_ada_data'),
        bg: '#f8fafc',
        fg: '#475569',
        border: '#cbd5e1',
      };
  }
}

export function getClassContextStatusLabel(status: ClassContextCompletenessStatus): string {
  switch (status) {
    case 'simulasi':
      return 'Data Simulasi';
    case 'semua_final':
      return 'Seluruh Siswa Final';
    case 'sebagian_final':
      return 'Sebagian Final';
    case 'siap_diperiksa':
      return 'Siap Diperiksa';
    case 'belum_lengkap':
      return 'Belum Lengkap';
    case 'belum_ada_data':
    default:
      return 'Belum Ada Data';
  }
}
