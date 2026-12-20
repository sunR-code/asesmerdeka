import type {
  BobotNilaiKebijakan,
  KelasHarianData,
  NilaiSiswaItem,
  SiswaItem,
} from '../types/kelasHarian';
import type {
  GradeAcademicContext,
  GradeAssessmentCategory,
  GradeAssessmentDefinition,
  GradeRecapLedgerV2,
  GradeRecapRecord,
  GradeRecordGranularity,
  GradeScoreStatus,
  GradeSourceType,
} from '../types/gradeRecapLedger';
import type {
  CalculationDiagnostic,
  ClassSubjectGradeCalculationResult,
  ClassTPAchievementCalculationResult,
  TPAchievementResult,
  WeightingMode,
} from '../types/gradeCalculation';
import {
  buildManualRecordDedupKey,
  createEmptyGradeRecapLedger,
  deleteGradeRecapRecord,
  getGradeRecapLedger,
  saveGradeRecapLedger,
  syncLegacyKelasHarianToLedger,
  upsertGradeAssessment,
  upsertGradeRecapRecord,
} from './gradeRecapLedger';
import { calculateClassSubjectGrades } from './gradeCalculationEngine';
import { calculateClassTPAchievements } from './tpAchievementEngine';
import { isNilaiItemFinalized } from './gradeFinalizationGuard';
import { isKelasHarianSimulated } from './kelasHarianStorage';
import { getClassRosterRecord, syncKelasHarianWithClassRoster } from './rosterStorage';
import { getSemesterCurriculumPlan, KURIKULUM_CATALOG } from './kurikulumCatalog';
import {
  getSavedCustomTPList,
  jenjangToDefaultFase,
  type CustomTPItem,
  type SchoolProfile,
} from './schoolProfileStorage';
import {
  buildKelasHarianStorageKeyV2,
  GRADE_RECAP_LEDGER_V2_PREFIX,
  hashIdentifier32,
  normalizeNamespaceSegment,
  resolveAcademicContext,
  resolveSchoolId,
} from './storageIdentity';
import { pushWorkspaceToCloud } from './cloudSyncManager';

export interface SavedAcademicContextSummary {
  readonly scopeKey: string;
  readonly schoolId: string;
  readonly tahunAjaran: string;
  readonly jenjang: string;
  readonly kelas: string;
  readonly rombel: string;
  readonly mataPelajaran: string;
  readonly semester: string;
  readonly studentCount: number;
  readonly assessmentCount: number;
  readonly recordCount: number;
  readonly isSimulated: boolean;
}

export interface AvailableAcademicContexts {
  readonly schoolId: string;
  readonly tahunAjaranOptions: readonly string[];
  readonly semesterOptions: readonly ('1 (Ganjil)' | '2 (Genap)')[];
  readonly mataPelajaranOptions: readonly string[];
  readonly rombelOptions: readonly string[];
  readonly savedContexts: readonly SavedAcademicContextSummary[];
}

export type RekapReadinessState =
  | 'no_data'
  | 'simulated'
  | 'needs_attention'
  | 'incomplete'
  | 'complete';

export interface RekapSummaryMetrics {
  readonly totalActiveStudents: number;
  readonly availableAssessmentsCount: number;
  readonly studentsWithFinalGradeCount: number;
  readonly studentsCompleteCount: number;
  readonly studentsNeedingAttentionCount: number;
  readonly tpsWithEvidenceCount: number;
  readonly totalTpCount: number;
  readonly readinessState: RekapReadinessState;
  readonly activeWeightingMode: WeightingMode;
  readonly hasMixedWeightWarning: boolean;
}

export interface CompletenessStudentIssueGroup {
  readonly siswaId: string;
  readonly nama: string;
  readonly nis: string;
  readonly isFinalized: boolean;
  readonly issueTypes: readonly CompletenessIssueCategory[];
  readonly summaryMessages: readonly string[];
  readonly diagnostics: readonly CalculationDiagnostic[];
}

export interface CompletenessAssessmentIssueGroup {
  readonly assessmentId: string;
  readonly assessmentTitle: string;
  readonly sourceType: 'internal_auto' | 'manual' | 'excel_import' | 'mixed';
  readonly originType: GradeAssessmentDefinition['originType'] | 'unknown';
  readonly issueTypes: readonly CompletenessIssueCategory[];
  readonly affectedStudentCount: number;
  readonly summaryMessages: readonly string[];
}

export type CompletenessIssueCategory =
  | 'no_eligible_scores'
  | 'missing_score'
  | 'absent'
  | 'exempt'
  | 'incomplete_tp_link'
  | 'invalid_score'
  | 'invalid_config'
  | 'weight_warning'
  | 'missing_tp_evidence';

export interface RekapCompletenessReport {
  readonly byStudent: readonly CompletenessStudentIssueGroup[];
  readonly byAssessment: readonly CompletenessAssessmentIssueGroup[];
  readonly counts: {
    readonly totalIssueItems: number;
    readonly studentsWithoutEligibleScores: number;
    readonly missingScoreCount: number;
    readonly absentCount: number;
    readonly exemptCount: number;
    readonly incompleteTpLinkCount: number;
    readonly invalidScoreCount: number;
    readonly invalidConfigCount: number;
    readonly weightWarningCount: number;
    readonly missingTpEvidenceCount: number;
  };
}

export interface RekapNilaiContextSnapshot {
  readonly profile: SchoolProfile;
  readonly academicContext: GradeAcademicContext;
  readonly tpList: readonly CustomTPItem[];
  readonly kelasHarian: KelasHarianData | null;
  readonly isSimulatedData: boolean;
  readonly hasRealRoster: boolean;
  readonly activeStudents: readonly SiswaItem[];
  readonly archivedStudents: readonly SiswaItem[];
  readonly nilaiByStudentId: Readonly<Record<string, NilaiSiswaItem>>;
  readonly ledger: GradeRecapLedgerV2;
  readonly persistedLedgerExists: boolean;
  readonly subjectGrades: ClassSubjectGradeCalculationResult;
  readonly tpAchievements: ClassTPAchievementCalculationResult;
  readonly summary: RekapSummaryMetrics;
  readonly completeness: RekapCompletenessReport;
}

export interface ManualAssessmentFormInput {
  readonly title: string;
  readonly category: GradeAssessmentCategory;
  readonly assessmentDate?: string;
  readonly tpIds: readonly string[];
  readonly defaultMaxScore: number | string;
  readonly weightInput?: string;
  readonly contributesToFinalGrade: boolean;
  readonly description?: string;
}

export interface ManualAssessmentValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly parsedMaxScore: number | null;
  readonly parsedWeight: number | undefined;
}

export interface ManualAssessmentMutationResult {
  readonly ok: boolean;
  readonly code?: string;
  readonly message: string;
  readonly errors?: readonly string[];
  readonly warnings?: readonly string[];
  readonly assessment?: GradeAssessmentDefinition;
  readonly ledger?: GradeRecapLedgerV2;
}

export interface ManualScoreRowDraft {
  readonly siswaId: string;
  readonly scoreStatus: GradeScoreStatus;
  readonly rawScoreInput: string;
  readonly notes?: string;
  readonly existingRecordId?: string;
  readonly deleteRecord?: boolean;
}

export interface ManualScoreBatchSaveResult {
  readonly ok: boolean;
  readonly code?: string;
  readonly message: string;
  readonly rowErrors: Readonly<Record<string, string>>;
  readonly errors: readonly string[];
  readonly savedCount: number;
  readonly deletedCount: number;
  readonly unchangedCount: number;
  readonly ledger?: GradeRecapLedgerV2;
}

export interface TeacherFriendlyDiagnostic {
  readonly title: string;
  readonly explanation: string;
}

function getStorageSafe(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

export function resolveActiveTpListForProfile(profile: SchoolProfile): CustomTPItem[] {
  const savedCustom = getSavedCustomTPList(
    profile.mataPelajaranUtama,
    profile.kelasUtama,
    profile.semester,
    profile
  );
  if (Array.isArray(savedCustom) && savedCustom.length > 0) {
    return savedCustom;
  }
  const activeFase = jenjangToDefaultFase(profile.jenjang, profile.kelasUtama);
  const plan = getSemesterCurriculumPlan(
    profile.mataPelajaranUtama,
    activeFase,
    profile.kelasUtama,
    profile.semester,
    {
      schoolId: profile.schoolId,
      tahunAjaran: profile.tahunAjaran,
      jenjang: profile.jenjang,
    }
  );
  return plan.tpList;
}

export function readKelasHarianDataReadOnly(
  profile: SchoolProfile,
  tpList: readonly CustomTPItem[]
): KelasHarianData | null {
  const storage = getStorageSafe();
  if (!storage) return null;

  const v2Key = buildKelasHarianStorageKeyV2(profile);
  const rawV2 = storage.getItem(v2Key);
  const sharedRoster = getClassRosterRecord(profile);

  if (rawV2) {
    try {
      const parsed = JSON.parse(rawV2) as KelasHarianData;
      if (parsed && typeof parsed === 'object') {
        if (
          !isKelasHarianSimulated(parsed) &&
          sharedRoster &&
          !sharedRoster.isSimulated
        ) {
          return syncKelasHarianWithClassRoster(parsed, sharedRoster, [...tpList]).synced;
        }
        return parsed;
      }
    } catch {
      // ignore malformed JSON on read
    }
  }

  if (sharedRoster && !sharedRoster.isSimulated && sharedRoster.daftarSiswa.length > 0) {
    return {
      rombel: profile.rombelAktif || sharedRoster.rombel,
      mataPelajaran: profile.mataPelajaranUtama,
      semester: profile.semester,
      tahunAjaran: profile.tahunAjaran || sharedRoster.tahunAjaran,
      isSimulated: false,
      dataSource: sharedRoster.dataSource || 'user_imported',
      verifiedActualAt: sharedRoster.verifiedActualAt,
      archivedSiswa: sharedRoster.archivedSiswa || [],
      daftarSiswa: sharedRoster.daftarSiswa,
      daftarPresensi: [],
      daftarJurnal: [],
      daftarNilai: sharedRoster.daftarSiswa.map((s) => ({
        siswaId: s.id,
        nama: s.nama,
        nis: s.nis,
        nisn: s.nisn,
        nilaiFormatif: {},
        nilaiSTS: null,
        nilaiSAS: null,
        nilaiPraktik: null,
        nilaiAkhir: null,
        predikatKKTP: 'Belum Dinilai',
        statusNilai: 'belum_dinilai',
        statusRapor: 'belum_lengkap',
        deskripsiRapor: '',
      })),
    };
  }

  return null;
}

export function discoverAvailableAcademicContexts(
  schoolProfile: SchoolProfile
): AvailableAcademicContexts {
  const schoolId = resolveSchoolId(schoolProfile);
  const schoolSeg = normalizeNamespaceSegment(schoolId, 'sch_local');
  const tahunSet = new Set<string>();
  const mapelSet = new Set<string>();
  const rombelSet = new Set<string>();

  if (schoolProfile.tahunAjaran?.trim()) tahunSet.add(schoolProfile.tahunAjaran.trim());
  if (schoolProfile.mataPelajaranUtama?.trim()) {
    mapelSet.add(schoolProfile.mataPelajaranUtama.trim());
  }
  if (schoolProfile.rombelAktif?.trim()) rombelSet.add(schoolProfile.rombelAktif.trim());
  (schoolProfile.daftarRombel || []).forEach((r) => {
    if (r?.trim()) rombelSet.add(r.trim());
  });

  const jenjangCfg = KURIKULUM_CATALOG[schoolProfile.jenjang];
  if (jenjangCfg) {
    jenjangCfg.mapelUmum.forEach((m) => mapelSet.add(m));
    const currentIsMadrasah =
      jenjangCfg.mapelMadrasah.includes(schoolProfile.mataPelajaranUtama);
    if (currentIsMadrasah) {
      jenjangCfg.mapelMadrasah.forEach((m) => mapelSet.add(m));
    }
  }

  const summariesByKey = new Map<string, SavedAcademicContextSummary>();
  const storage = getStorageSafe();
  if (storage) {
    const harianSchoolPrefix = `asesmerdeka_harian_v2__${schoolSeg}__`;
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key) continue;

      if (key.startsWith(harianSchoolPrefix)) {
        try {
          const raw = storage.getItem(key);
          if (!raw) continue;
          const kh = JSON.parse(raw) as Partial<KelasHarianData>;
          if (!kh || typeof kh !== 'object') continue;
          const isSim = isKelasHarianSimulated(kh);
          if (kh.tahunAjaran?.trim()) tahunSet.add(kh.tahunAjaran.trim());
          if (kh.mataPelajaran?.trim()) mapelSet.add(kh.mataPelajaran.trim());
          if (kh.rombel?.trim()) rombelSet.add(kh.rombel.trim());
          if (!isSim && kh.tahunAjaran && kh.rombel && kh.mataPelajaran && kh.semester) {
            const summaryKey = `${kh.tahunAjaran}|${kh.semester}|${kh.rombel}|${kh.mataPelajaran}`;
            if (!summariesByKey.has(summaryKey)) {
              summariesByKey.set(summaryKey, {
                scopeKey: key,
                schoolId,
                tahunAjaran: kh.tahunAjaran,
                jenjang: schoolProfile.jenjang,
                kelas: schoolProfile.kelasUtama,
                rombel: kh.rombel,
                mataPelajaran: kh.mataPelajaran,
                semester: kh.semester,
                studentCount: Array.isArray(kh.daftarSiswa) ? kh.daftarSiswa.length : 0,
                assessmentCount: 0,
                recordCount: 0,
                isSimulated: false,
              });
            }
          }
        } catch {
          // ignore malformed entry
        }
      } else if (key.startsWith(GRADE_RECAP_LEDGER_V2_PREFIX)) {
        try {
          const raw = storage.getItem(key);
          if (!raw) continue;
          const ledger = JSON.parse(raw) as Partial<GradeRecapLedgerV2>;
          if (
            !ledger ||
            ledger.schemaVersion !== 2 ||
            !ledger.context ||
            ledger.context.schoolId !== schoolId
          ) {
            continue;
          }
          const c = ledger.context;
          if (c.tahunAjaran?.trim()) tahunSet.add(c.tahunAjaran.trim());
          if (c.mataPelajaran?.trim()) mapelSet.add(c.mataPelajaran.trim());
          if (c.rombel?.trim()) rombelSet.add(c.rombel.trim());
          const summaryKey = `${c.tahunAjaran}|${c.semester}|${c.rombel}|${c.mataPelajaran}`;
          const prev = summariesByKey.get(summaryKey);
          summariesByKey.set(summaryKey, {
            scopeKey: c.scopeKey,
            schoolId: c.schoolId,
            tahunAjaran: c.tahunAjaran,
            jenjang: c.jenjang,
            kelas: c.kelas,
            rombel: c.rombel,
            mataPelajaran: c.mataPelajaran,
            semester: c.semester,
            studentCount: prev?.studentCount ?? 0,
            assessmentCount: Array.isArray(ledger.assessments)
              ? ledger.assessments.length
              : 0,
            recordCount: Array.isArray(ledger.records) ? ledger.records.length : 0,
            isSimulated: false,
          });
        } catch {
          // ignore malformed ledger
        }
      }
    }
  }

  return {
    schoolId,
    tahunAjaranOptions: Array.from(tahunSet).sort(),
    semesterOptions: ['1 (Ganjil)', '2 (Genap)'],
    mataPelajaranOptions: Array.from(mapelSet),
    rombelOptions: Array.from(rombelSet),
    savedContexts: Array.from(summariesByKey.values()),
  };
}

function buildCompletenessReport(params: {
  students: readonly SiswaItem[];
  nilaiByStudentId: Readonly<Record<string, NilaiSiswaItem>>;
  ledger: GradeRecapLedgerV2;
  tpList: readonly CustomTPItem[];
  subjectGrades: ClassSubjectGradeCalculationResult;
  tpAchievements: ClassTPAchievementCalculationResult;
  hasMixedWeightWarning: boolean;
}): RekapCompletenessReport {
  const {
    students,
    nilaiByStudentId,
    ledger,
    tpList,
    subjectGrades,
    tpAchievements,
  } = params;

  const studentById = new Map<string, SiswaItem>(students.map((s) => [s.id, s]));
  const byStudent: CompletenessStudentIssueGroup[] = [];

  let studentsWithoutEligibleScores = 0;
  let missingScoreCount = 0;
  let absentCount = 0;
  let exemptCount = 0;
  let incompleteTpLinkCount = 0;
  let invalidScoreCount = 0;
  let invalidConfigCount = 0;
  let weightWarningCount = 0;
  let missingTpEvidenceCount = 0;

  for (const stu of students) {
    const sg = subjectGrades.resultsByStudentId[stu.id];
    const tpResAll = tpAchievements.studentResultsByStudentId[stu.id];
    const isFinalized = isNilaiItemFinalized(nilaiByStudentId[stu.id]);
    const issueSet = new Set<CompletenessIssueCategory>();
    const messages: string[] = [];
    const stuDiags: CalculationDiagnostic[] = [];

    if (!sg || sg.status === 'insufficient_data') {
      issueSet.add('no_eligible_scores');
      studentsWithoutEligibleScores += 1;
      messages.push('Belum ada nilai asesmen valid untuk menghitung nilai akhir.');
    }
    if (sg) {
      if (sg.missingAssessmentCount > 0) {
        issueSet.add('missing_score');
        missingScoreCount += sg.missingAssessmentCount;
        messages.push(`${sg.missingAssessmentCount} penilaian berstatus belum dinilai.`);
      }
      if (sg.absentAssessmentCount > 0) {
        issueSet.add('absent');
        absentCount += sg.absentAssessmentCount;
        messages.push(`${sg.absentAssessmentCount} penilaian berstatus tidak mengikuti.`);
      }
      if (sg.exemptAssessmentCount > 0) {
        issueSet.add('exempt');
        exemptCount += sg.exemptAssessmentCount;
        messages.push(`${sg.exemptAssessmentCount} penilaian berstatus dikecualikan.`);
      }
      for (const diag of sg.diagnostics) {
        stuDiags.push(diag);
        if (diag.code === 'INVALID_SCORE') {
          issueSet.add('invalid_score');
          invalidScoreCount += 1;
          messages.push(diag.message);
        } else if (
          diag.code === 'INVALID_WEIGHT' ||
          diag.code === 'INVALID_ASSESSMENT_DEFINITION' ||
          diag.code === 'AMBIGUOUS_ASSESSMENT_COMPONENTS' ||
          diag.code === 'INVALID_TP_RELATIONSHIP' ||
          diag.code === 'INVALID_ACADEMIC_CONTEXT'
        ) {
          issueSet.add('invalid_config');
          invalidConfigCount += 1;
          messages.push(diag.message);
        } else if (diag.code === 'DEFAULT_WEIGHT_APPLIED') {
          issueSet.add('weight_warning');
          weightWarningCount += 1;
        }
      }
    }

    if (tpResAll) {
      const missingTps = tpResAll.tpResults.filter(
        (r) => r.completeness === 'no_evidence' || r.completeness === 'insufficient_evidence'
      );
      if (missingTps.length > 0) {
        issueSet.add('missing_tp_evidence');
        missingTpEvidenceCount += missingTps.length;
        messages.push(
          `${missingTps.length} dari ${tpList.length} TP belum memiliki bukti capaian (${missingTps
            .map((t) => t.tpKode || t.tpId)
            .join(', ')}).`
        );
      }
    }

    if (issueSet.size > 0) {
      byStudent.push({
        siswaId: stu.id,
        nama: stu.nama,
        nis: stu.nis,
        isFinalized,
        issueTypes: Array.from(issueSet),
        summaryMessages: Array.from(new Set(messages)),
        diagnostics: stuDiags,
      });
    }
  }

  // Per-assessment issue grouping
  const byAssessment: CompletenessAssessmentIssueGroup[] = [];
  const activeStudentIdSet = new Set(students.map((s) => s.id));
  const recordsByAssessment = new Map<string, GradeRecapRecord[]>();
  for (const r of ledger.records) {
    if (!activeStudentIdSet.has(r.siswaId)) continue;
    const list = recordsByAssessment.get(r.assessmentId) || [];
    list.push(r);
    recordsByAssessment.set(r.assessmentId, list);
  }

  for (const assessment of ledger.assessments) {
    if (assessment.archived) continue;
    const recs = recordsByAssessment.get(assessment.id) || [];
    const issueSet = new Set<CompletenessIssueCategory>();
    const messages: string[] = [];
    const affectedStudents = new Set<string>();

    const isFixedSumatif =
      assessment.id === 'assess_legacy_sts' ||
      assessment.id === 'assess_legacy_sas' ||
      assessment.id === 'assess_legacy_praktik';
    if (!isFixedSumatif && (!Array.isArray(assessment.tpIds) || assessment.tpIds.length === 0)) {
      issueSet.add('incomplete_tp_link');
      incompleteTpLinkCount += 1;
      messages.push('Penilaian ini belum ditautkan ke Tujuan Pembelajaran (TP).');
    }

    const validStudentRecs = recs.filter((r) => studentById.has(r.siswaId));
    const scoredStudentIds = new Set(
      validStudentRecs.filter((r) => r.scoreStatus === 'scored').map((r) => r.siswaId)
    );
    const absentRecs = validStudentRecs.filter((r) => r.scoreStatus === 'absent');
    const exemptRecs = validStudentRecs.filter((r) => r.scoreStatus === 'exempt');
    const missingExplicitRecs = validStudentRecs.filter((r) => r.scoreStatus === 'not_assessed');

    if (students.length > 0 && validStudentRecs.length > 0 && scoredStudentIds.size < students.length) {
      const gapCount =
        students.length -
        new Set(validStudentRecs.filter((r) => r.scoreStatus !== 'not_assessed').map((r) => r.siswaId))
          .size;
      if (gapCount > 0 || missingExplicitRecs.length > 0) {
        issueSet.add('missing_score');
        messages.push(`Sebagian siswa belum memiliki nilai pada penilaian "${assessment.title}".`);
        students.forEach((s) => {
          if (!scoredStudentIds.has(s.id)) affectedStudents.add(s.id);
        });
      }
    }

    if (absentRecs.length > 0) {
      issueSet.add('absent');
      absentRecs.forEach((r) => affectedStudents.add(r.siswaId));
      messages.push(`${absentRecs.length} siswa berstatus Tidak Mengikuti.`);
    }
    if (exemptRecs.length > 0) {
      issueSet.add('exempt');
      exemptRecs.forEach((r) => affectedStudents.add(r.siswaId));
      messages.push(`${exemptRecs.length} siswa berstatus Dikecualikan.`);
    }

    if (
      assessment.weight !== undefined &&
      (typeof assessment.weight !== 'number' || !Number.isFinite(assessment.weight) || assessment.weight <= 0)
    ) {
      issueSet.add('invalid_config');
      invalidConfigCount += 1;
      messages.push(`Bobot penilaian (${String(assessment.weight)}) tidak valid; harus > 0.`);
    }

    const assessDiags = subjectGrades.diagnostics.filter((d) => d.assessmentId === assessment.id);
    for (const d of assessDiags) {
      if (d.siswaId) affectedStudents.add(d.siswaId);
      if (d.code === 'INVALID_SCORE') {
        issueSet.add('invalid_score');
        messages.push(d.message);
      } else if (d.code === 'DEFAULT_WEIGHT_APPLIED') {
        issueSet.add('weight_warning');
        messages.push(d.message);
      } else if (
        d.code === 'AMBIGUOUS_ASSESSMENT_COMPONENTS' ||
        d.code === 'INVALID_TP_RELATIONSHIP' ||
        d.code === 'INVALID_ASSESSMENT_DEFINITION'
      ) {
        issueSet.add('invalid_config');
        messages.push(d.message);
      }
    }

    if (issueSet.size > 0) {
      const sourceTypes = new Set<GradeSourceType>(validStudentRecs.map((r) => r.sourceType));
      const inferredSource: CompletenessAssessmentIssueGroup['sourceType'] =
        sourceTypes.size > 1
          ? 'mixed'
          : sourceTypes.size === 1
          ? Array.from(sourceTypes)[0]
          : assessment.originType === 'manual_defined'
          ? 'manual'
          : assessment.originType === 'excel_column'
          ? 'excel_import'
          : 'internal_auto';
      byAssessment.push({
        assessmentId: assessment.id,
        assessmentTitle: assessment.title,
        sourceType: inferredSource,
        originType: assessment.originType,
        issueTypes: Array.from(issueSet),
        affectedStudentCount: affectedStudents.size,
        summaryMessages: Array.from(new Set(messages)),
      });
    }
  }

  return {
    byStudent,
    byAssessment,
    counts: {
      totalIssueItems: byStudent.length + byAssessment.length,
      studentsWithoutEligibleScores,
      missingScoreCount,
      absentCount,
      exemptCount,
      incompleteTpLinkCount,
      invalidScoreCount,
      invalidConfigCount,
      weightWarningCount,
      missingTpEvidenceCount,
    },
  };
}

export function loadRekapNilaiContextSnapshot(
  profile: SchoolProfile,
  bobotPolicyOverride?: Partial<BobotNilaiKebijakan> | null
): RekapNilaiContextSnapshot {
  const ctxCore = resolveAcademicContext(profile);
  const tpList = resolveActiveTpListForProfile(profile);
  const kelasHarian = readKelasHarianDataReadOnly(profile, tpList);
  const isSimulatedData = Boolean(kelasHarian && isKelasHarianSimulated(kelasHarian));
  const persistedLedger = getGradeRecapLedger(profile);

  const baseLedger =
    persistedLedger ??
    createEmptyGradeRecapLedger(
      profile,
      kelasHarian?.verifiedActualAt || '1970-01-01T00:00:00.000Z'
    );

  const effectiveLedger: GradeRecapLedgerV2 =
    kelasHarian && !isSimulatedData
      ? syncLegacyKelasHarianToLedger(baseLedger, kelasHarian, tpList, {
          includeSimulated: false,
          nowIso: kelasHarian.verifiedActualAt || baseLedger.updatedAt,
        }).ledger
      : baseLedger;

  const activeStudents: SiswaItem[] =
    !isSimulatedData && kelasHarian ? kelasHarian.daftarSiswa : [];
  const archivedStudents: SiswaItem[] =
    !isSimulatedData && kelasHarian ? kelasHarian.archivedSiswa || [] : [];

  const nilaiByStudentId: Record<string, NilaiSiswaItem> = {};
  if (kelasHarian && !isSimulatedData) {
    for (const row of kelasHarian.daftarNilai || []) {
      nilaiByStudentId[row.siswaId] = row;
    }
  }

  const activeStudentIds = activeStudents.map((s) => s.id);
  const emptyAcademicContext: GradeAcademicContext = {
    ...effectiveLedger.context,
    semester: ctxCore.semester,
  };

  const subjectGrades: ClassSubjectGradeCalculationResult =
    !isSimulatedData && activeStudents.length > 0
      ? calculateClassSubjectGrades({
          ledger: effectiveLedger,
          kelasHarian,
          tpList,
          schoolProfile: profile,
          bobotPolicy: bobotPolicyOverride || kelasHarian?.bobotNilai || undefined,
          siswaIds: activeStudentIds,
        })
      : {
          policyVersion: 'rn02_v1',
          academicContext: emptyAcademicContext,
          resultsByStudentId: {},
          studentResults: [],
          diagnostics: isSimulatedData
            ? [
                {
                  code: 'SIMULATED_DATA_SKIPPED',
                  severity: 'warning',
                  message:
                    'Kelas ini masih menggunakan data simulasi contoh sehingga tidak dihitung sebagai nilai resmi.',
                },
              ]
            : [],
        };

  const tpAchievements: ClassTPAchievementCalculationResult =
    !isSimulatedData && activeStudents.length > 0
      ? calculateClassTPAchievements({
          ledger: effectiveLedger,
          kelasHarian,
          tpList,
          schoolProfile: profile,
          bobotPolicy: bobotPolicyOverride || kelasHarian?.bobotNilai || undefined,
          siswaIds: activeStudentIds,
        })
      : {
          policyVersion: 'rn02_v1',
          academicContext: emptyAcademicContext,
          studentResultsByStudentId: {},
          studentResults: [],
          diagnostics: [],
        };

  // Compute compact authentic summary strictly from RN-02 results
  const visibleAssessments = isSimulatedData
    ? []
    : effectiveLedger.assessments.filter((a) => {
        if (a.archived) return false;
        if (a.originType !== 'legacy_projected') return true;
        return effectiveLedger.records.some((r) => r.assessmentId === a.id);
      });

  let studentsWithFinalGradeCount = 0;
  let studentsCompleteCount = 0;
  let studentsNeedingAttentionCount = 0;
  let activeWeightingMode: WeightingMode = 'not_applicable';
  const hasMixedWeightWarning = subjectGrades.diagnostics.some(
    (d) => d.code === 'DEFAULT_WEIGHT_APPLIED'
  );

  for (const stu of activeStudents) {
    const sg = subjectGrades.resultsByStudentId[stu.id];
    const tpAll = tpAchievements.studentResultsByStudentId[stu.id];
    if (sg && sg.weightingMode !== 'not_applicable' && activeWeightingMode === 'not_applicable') {
      activeWeightingMode = sg.weightingMode;
    }
    if (sg && sg.finalScore !== null) {
      studentsWithFinalGradeCount += 1;
    }
    if (sg && sg.status === 'complete') {
      studentsCompleteCount += 1;
    }
    const belowKktp =
      (sg && sg.finalScore !== null && sg.finalScore < sg.kktpThreshold) ||
      (tpAll && tpAll.tpResults.some((t) => t.masteryStatus === 'Perlu Bimbingan'));
    const hasDataIssue =
      !sg ||
      sg.status !== 'complete' ||
      (tpAll &&
        tpAll.tpResults.some(
          (t) => t.completeness === 'no_evidence' || t.completeness === 'insufficient_evidence'
        ));
    if (belowKktp || hasDataIssue) {
      studentsNeedingAttentionCount += 1;
    }
  }

  const tpsWithEvidenceSet = new Set<string>();
  for (const tp of tpList) {
    const tpId = (tp.id || tp.kode || '').trim();
    if (!tpId) continue;
    const anyEvidence = activeStudents.some((stu) => {
      const tpRes: TPAchievementResult | undefined =
        tpAchievements.studentResultsByStudentId[stu.id]?.resultsByTpId[tpId];
      return Boolean(tpRes && tpRes.evidenceCount > 0);
    });
    if (anyEvidence) tpsWithEvidenceSet.add(tpId);
  }

  const hasBlockingErrors = subjectGrades.diagnostics.some(
    (d) =>
      d.severity === 'error' &&
      (d.code === 'INVALID_SCORE' ||
        d.code === 'INVALID_WEIGHT' ||
        d.code === 'INVALID_ASSESSMENT_DEFINITION' ||
        d.code === 'AMBIGUOUS_ASSESSMENT_COMPONENTS' ||
        d.code === 'INVALID_TP_RELATIONSHIP')
  );

  let readinessState: RekapReadinessState;
  if (isSimulatedData) {
    readinessState = 'simulated';
  } else if (activeStudents.length === 0 || (visibleAssessments.length === 0 && effectiveLedger.records.length === 0)) {
    readinessState = 'no_data';
  } else if (hasBlockingErrors || studentsNeedingAttentionCount > 0 || hasMixedWeightWarning) {
    readinessState = 'needs_attention';
  } else if (
    studentsCompleteCount === activeStudents.length &&
    tpsWithEvidenceSet.size === tpList.length
  ) {
    readinessState = 'complete';
  } else {
    readinessState = 'incomplete';
  }

  const completeness = isSimulatedData
    ? {
        byStudent: [],
        byAssessment: [],
        counts: {
          totalIssueItems: 0,
          studentsWithoutEligibleScores: 0,
          missingScoreCount: 0,
          absentCount: 0,
          exemptCount: 0,
          incompleteTpLinkCount: 0,
          invalidScoreCount: 0,
          invalidConfigCount: 0,
          weightWarningCount: 0,
          missingTpEvidenceCount: 0,
        },
      }
    : buildCompletenessReport({
        students: activeStudents,
        nilaiByStudentId,
        ledger: effectiveLedger,
        tpList,
        subjectGrades,
        tpAchievements,
        hasMixedWeightWarning,
      });

  return {
    profile,
    academicContext: emptyAcademicContext,
    tpList,
    kelasHarian,
    isSimulatedData,
    hasRealRoster: activeStudents.length > 0,
    activeStudents,
    archivedStudents,
    nilaiByStudentId,
    ledger: effectiveLedger,
    persistedLedgerExists: Boolean(persistedLedger),
    subjectGrades,
    tpAchievements,
    summary: {
      totalActiveStudents: activeStudents.length,
      availableAssessmentsCount: visibleAssessments.length,
      studentsWithFinalGradeCount,
      studentsCompleteCount,
      studentsNeedingAttentionCount,
      tpsWithEvidenceCount: tpsWithEvidenceSet.size,
      totalTpCount: tpList.length,
      readinessState,
      activeWeightingMode,
      hasMixedWeightWarning,
    },
    completeness,
  };
}

export function validateManualAssessmentFormInput(
  input: ManualAssessmentFormInput,
  tpList: readonly CustomTPItem[],
  options?: {
    existingAssessments?: readonly GradeAssessmentDefinition[];
    editingAssessmentId?: string;
  }
): ManualAssessmentValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const title = (input.title || '').trim();
  if (!title) {
    errors.push('Judul penilaian wajib diisi.');
  }

  const rawMax =
    typeof input.defaultMaxScore === 'number'
      ? input.defaultMaxScore
      : Number(String(input.defaultMaxScore || '').trim());
  const parsedMaxScore = Number.isFinite(rawMax) && rawMax > 0 ? rawMax : null;
  if (parsedMaxScore === null) {
    errors.push('Skor maksimal harus berupa angka lebih dari 0.');
  }

  const weightStr = (input.weightInput ?? '').trim();
  let parsedWeight: number | undefined;
  if (weightStr !== '') {
    const numW = Number(weightStr);
    if (!Number.isFinite(numW) || numW <= 0) {
      errors.push('Bobot penilaian tidak valid; harus berupa angka lebih dari 0.');
    } else {
      parsedWeight = numW;
    }
  }

  const dateTrimmed = (input.assessmentDate || '').trim();
  if (dateTrimmed && !/^\d{4}-\d{2}-\d{2}$/.test(dateTrimmed)) {
    errors.push('Format tanggal penilaian harus YYYY-MM-DD.');
  }

  const validTpIdSet = new Set(tpList.map((t) => (t.id || t.kode || '').trim()).filter(Boolean));
  const uniqueTpIds = Array.from(new Set(input.tpIds.map((id) => id.trim()).filter(Boolean)));
  for (const tpId of uniqueTpIds) {
    if (!validTpIdSet.has(tpId)) {
      errors.push(
        `TP ID "${tpId}" tidak termasuk dalam daftar TP konteks kelas/semester/mapel aktif.`
      );
    }
  }

  if (!input.contributesToFinalGrade && uniqueTpIds.length === 0) {
    errors.push(
      'Penilaian yang tidak masuk Nilai Akhir wajib memilih minimal 1 Tujuan Pembelajaran (TP).'
    );
  } else if (uniqueTpIds.length === 0) {
    warnings.push(
      'Penilaian ini belum dikaitkan ke TP sehingga tidak akan memengaruhi perhitungan Capaian TP.'
    );
  }

  // Mixed weight advisory preview
  if (options?.existingAssessments) {
    const others = options.existingAssessments.filter(
      (a) => !a.archived && a.id !== options.editingAssessmentId && a.contributesToFinalGrade !== false
    );
    const anyOtherHasWeight = others.some((a) => typeof a.weight === 'number' && a.weight > 0);
    const anyOtherUnweighted = others.some((a) => a.weight === undefined);
    if (
      (parsedWeight === undefined && anyOtherHasWeight) ||
      (parsedWeight !== undefined && anyOtherUnweighted)
    ) {
      warnings.push(
        'Sebagian penilaian memiliki bobot eksplisit dan sebagian lainnya belum; penilaian tanpa bobot otomatis memakai bobot default 1.'
      );
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    parsedMaxScore,
    parsedWeight,
  };
}

function buildPreparedLedgerForMutation(
  profile: SchoolProfile,
  kelasHarian: KelasHarianData | null,
  tpList: readonly CustomTPItem[]
): GradeRecapLedgerV2 {
  const existing = getGradeRecapLedger(profile);
  const base =
    existing ??
    createEmptyGradeRecapLedger(
      profile,
      kelasHarian?.verifiedActualAt || new Date().toISOString()
    );
  if (kelasHarian && !isKelasHarianSimulated(kelasHarian)) {
    return syncLegacyKelasHarianToLedger(base, kelasHarian, [...tpList], {
      includeSimulated: false,
    }).ledger;
  }
  return base;
}

function dispatchLedgerSavedSignal(): void {
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('asesmerdeka:workspace-draft-saved'));
    }
  } catch {
    // ignore outside DOM
  }
  pushWorkspaceToCloud(undefined, undefined, { isAutoSync: true }).catch(() => {});
}

function normalizeSemesterCodeForContext(raw?: string): 'sem1' | 'sem2' {
  const s = (raw || '').toLowerCase();
  return s.includes('2') || s.includes('genap') ? 'sem2' : 'sem1';
}

function validateMutationContextMatch(
  profile: SchoolProfile,
  kelasHarian: KelasHarianData | null,
  authorizedSchoolId?: string
):
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: 'UNAUTHORIZED_CONTEXT' | 'ACADEMIC_CONTEXT_MISMATCH';
      readonly message: string;
    } {
  const ctx = resolveAcademicContext(profile);
  if (authorizedSchoolId && authorizedSchoolId.trim() !== ctx.schoolId) {
    return {
      ok: false,
      code: 'UNAUTHORIZED_CONTEXT',
      message: 'Akses sekolah/workspace tidak sesuai dengan konteks kelas yang akan diubah.',
    };
  }
  if (kelasHarian) {
    const mismatchReasons: string[] = [];
    if (
      kelasHarian.rombel?.trim() &&
      normalizeNamespaceSegment(kelasHarian.rombel, 'rmb_a') !==
        normalizeNamespaceSegment(ctx.rombel, 'rmb_a')
    ) {
      mismatchReasons.push(`rombel (${kelasHarian.rombel} != ${ctx.rombel})`);
    }
    if (
      kelasHarian.mataPelajaran?.trim() &&
      normalizeNamespaceSegment(kelasHarian.mataPelajaran, 'mapel') !==
        normalizeNamespaceSegment(ctx.mataPelajaran, 'mapel')
    ) {
      mismatchReasons.push(`mata pelajaran (${kelasHarian.mataPelajaran} != ${ctx.mataPelajaran})`);
    }
    if (
      kelasHarian.tahunAjaran?.trim() &&
      normalizeNamespaceSegment(kelasHarian.tahunAjaran, '2026_2027') !==
        normalizeNamespaceSegment(ctx.tahunAjaran, '2026_2027')
    ) {
      mismatchReasons.push(`tahun ajaran (${kelasHarian.tahunAjaran} != ${ctx.tahunAjaran})`);
    }
    if (
      kelasHarian.semester?.trim() &&
      normalizeSemesterCodeForContext(kelasHarian.semester) !== ctx.semesterCode
    ) {
      mismatchReasons.push(`semester (${kelasHarian.semester} != ${ctx.semester})`);
    }
    if (mismatchReasons.length > 0) {
      return {
        ok: false,
        code: 'ACADEMIC_CONTEXT_MISMATCH',
        message: `Konteks kelas harian tidak sesuai dengan konteks aktif (${mismatchReasons.join(', ')}).`,
      };
    }
  }
  return { ok: true };
}

export function saveManualAssessmentDefinition(params: {
  profile: SchoolProfile;
  kelasHarian: KelasHarianData | null;
  tpList: readonly CustomTPItem[];
  input: ManualAssessmentFormInput;
  existingAssessmentId?: string;
  authorizedSchoolId?: string;
  actor?: string;
  deviceId?: string;
  nowIso?: string;
}): ManualAssessmentMutationResult {
  const { profile, kelasHarian, tpList, input, existingAssessmentId } = params;
  const ctxCheck = validateMutationContextMatch(profile, kelasHarian, params.authorizedSchoolId);
  if (!ctxCheck.ok) {
    return {
      ok: false,
      code: ctxCheck.code,
      message: ctxCheck.message,
      errors: [ctxCheck.message],
    };
  }
  if (kelasHarian && isKelasHarianSimulated(kelasHarian)) {
    return {
      ok: false,
      code: 'SIMULATED_DATA_BLOCKED',
      message:
        'Kelas masih memakai data simulasi contoh. Mulai kelas kosong atau impor roster siswa nyata sebelum menyimpan penilaian resmi.',
    };
  }

  const nowIso = params.nowIso || new Date().toISOString();
  const workingLedger = buildPreparedLedgerForMutation(profile, kelasHarian, tpList);
  const validation = validateManualAssessmentFormInput(input, tpList, {
    existingAssessments: workingLedger.assessments,
    editingAssessmentId: existingAssessmentId,
  });

  if (!validation.valid || validation.parsedMaxScore === null) {
    return {
      ok: false,
      code: 'INVALID_ASSESSMENT_INPUT',
      message: validation.errors[0] || 'Input definisi penilaian tidak valid.',
      errors: validation.errors,
      warnings: validation.warnings,
    };
  }

  const existingDef = existingAssessmentId
    ? workingLedger.assessments.find((a) => a.id === existingAssessmentId)
    : undefined;

  if (existingAssessmentId && !existingDef) {
    return {
      ok: false,
      code: 'ASSESSMENT_NOT_FOUND',
      message: `Penilaian "${existingAssessmentId}" tidak ditemukan di ledger aktif.`,
    };
  }

  if (existingDef && existingDef.originType !== 'manual_defined') {
    return {
      ok: false,
      code: 'PROTECTED_ASSESSMENT_SOURCE',
      message: `Penilaian "${existingDef.title}" berasal dari ${existingDef.originType === 'legacy_projected' ? 'modul otomatis AsesMerdeka' : 'impor Excel'} dan tidak dapat diubah di editor manual.`,
    };
  }

  // Block assessment-level edits (weight, max score, TPs, final-grade inclusion) if ANY finalized student has records on this assessment
  if (existingDef && kelasHarian) {
    for (const rec of workingLedger.records) {
      if (rec.assessmentId !== existingDef.id) continue;
      const nilaiRow = (kelasHarian.daftarNilai || []).find((n) => n.siswaId === rec.siswaId);
      if (isNilaiItemFinalized(nilaiRow)) {
        const studentLabel = nilaiRow?.nama || rec.siswaId;
        return {
          ok: false,
          code: 'FINALIZED_SCORE_LOCKED',
          message: `Penilaian "${existingDef.title}" memengaruhi nilai siswa berstatus Final (${studentLabel}) sehingga pengaturannya terkunci. Buka kembali finalisasi siswa tersebut terlebih dahulu bila ingin mengubah penilaian.`,
        };
      }
    }
  }

  // Prevent lowering defaultMaxScore below existing recorded scores on this assessment
  if (existingDef) {
    const conflictingMaxRec = workingLedger.records.find(
      (r) =>
        r.assessmentId === existingDef.id &&
        r.scoreStatus === 'scored' &&
        typeof r.rawScore === 'number' &&
        r.rawScore > validation.parsedMaxScore!
    );
    if (conflictingMaxRec) {
      return {
        ok: false,
        code: 'MAX_SCORE_BELOW_EXISTING_SCORES',
        message: `Skor maksimal (${validation.parsedMaxScore}) lebih kecil dari nilai siswa yang sudah tersimpan (${conflictingMaxRec.rawScore}).`,
      };
    }
  }

  let assessmentId = existingDef?.id;
  if (!assessmentId) {
    const existingIds = new Set(workingLedger.assessments.map((a) => a.id));
    let attemptIdx = 0;
    do {
      attemptIdx += 1;
      const rand = Math.random().toString(36).slice(2, 6);
      const seed = `${workingLedger.context.scopeKey}|${input.title.trim()}|${nowIso}|${attemptIdx}|${rand}`;
      assessmentId = `assess_manual_${hashIdentifier32(seed)}`;
    } while (existingIds.has(assessmentId));
  }

  const uniqueTpIds = Array.from(new Set(input.tpIds.map((id) => id.trim()).filter(Boolean)));
  const validTpIdSet = new Set(tpList.map((t) => (t.id || t.kode || '').trim()).filter(Boolean));
  const cleanDescription = input.description?.trim() || undefined;
  const cleanDate = input.assessmentDate?.trim() || undefined;

  const nextDefinition: GradeAssessmentDefinition = {
    id: assessmentId,
    title: input.title.trim(),
    category: input.category,
    tpIds: uniqueTpIds,
    defaultMaxScore: validation.parsedMaxScore,
    ...(validation.parsedWeight !== undefined ? { weight: validation.parsedWeight } : {}),
    contributesToFinalGrade: input.contributesToFinalGrade,
    ...(cleanDescription ? { description: cleanDescription } : {}),
    ...(cleanDate ? { assessmentDate: cleanDate } : {}),
    originType: 'manual_defined',
    createdAt: existingDef?.createdAt || nowIso,
    updatedAt: nowIso,
  };

  const upsertRes = upsertGradeAssessment(workingLedger, nextDefinition, {
    validTpIds: validTpIdSet.size > 0 ? validTpIdSet : undefined,
    nowIso,
  });

  if (!upsertRes.ok) {
    return {
      ok: false,
      code: upsertRes.validation.errorCodes[0] || 'INVALID_ASSESSMENT',
      message: upsertRes.validation.errors[0] || 'Definisi penilaian ditolak validasi ledger.',
      errors: upsertRes.validation.errors,
    };
  }

  // Propagate edited title / maxScore / tpIds to existing manual records on this assessment cleanly if editing
  let finalLedger = upsertRes.ledger;
  if (existingDef && kelasHarian) {
    const validSiswaIds = new Set<string>([
      ...(kelasHarian.daftarSiswa || []).map((s) => s.id),
      ...(kelasHarian.archivedSiswa || []).map((s) => s.id),
    ]);
    for (const rec of workingLedger.records) {
      if (rec.assessmentId !== existingDef.id || rec.sourceType !== 'manual') continue;
      const nilaiRow = (kelasHarian.daftarNilai || []).find((n) => n.siswaId === rec.siswaId);
      if (isNilaiItemFinalized(nilaiRow)) {
        return {
          ok: false,
          code: 'FINALIZED_SCORE_LOCKED',
          message:
            'Penilaian ini memiliki nilai siswa yang berstatus Final dan terkunci sehingga tidak dapat diubah.',
        };
      }
      const syncRec: GradeRecapRecord = {
        ...rec,
        assessmentTitle: nextDefinition.title,
        maxScore: nextDefinition.defaultMaxScore,
        tpIds: [...nextDefinition.tpIds],
        assessmentDate: nextDefinition.assessmentDate,
        updatedAt: nowIso,
        updatedBy: params.actor,
        deviceId: params.deviceId,
      };
      const recRes = upsertGradeRecapRecord(finalLedger, syncRec, {
        kelasHarian,
        validSiswaIds,
        validTpIds: validTpIdSet.size > 0 ? validTpIdSet : undefined,
        actor: params.actor,
        deviceId: params.deviceId,
        nowIso,
      });
      if (!recRes.ok) {
        return {
          ok: false,
          code: recRes.code,
          message: recRes.message,
          errors: recRes.errors,
        };
      }
      finalLedger = recRes.ledger;
    }
  }

  const persistRes = saveGradeRecapLedger(profile, finalLedger);
  if (!persistRes.ok) {
    return {
      ok: false,
      code: persistRes.code,
      message: persistRes.message,
    };
  }

  dispatchLedgerSavedSignal();
  return {
    ok: true,
    message: existingDef
      ? `Penilaian "${nextDefinition.title}" berhasil diperbarui.`
      : `Penilaian manual "${nextDefinition.title}" berhasil dibuat.`,
    warnings: validation.warnings,
    assessment: nextDefinition,
    ledger: persistRes.ledger || finalLedger,
  };
}

export function deleteManualAssessmentDefinition(params: {
  profile: SchoolProfile;
  kelasHarian: KelasHarianData | null;
  tpList: readonly CustomTPItem[];
  assessmentId: string;
  authorizedSchoolId?: string;
  actor?: string;
  deviceId?: string;
  nowIso?: string;
}): ManualAssessmentMutationResult {
  const { profile, kelasHarian, tpList, assessmentId } = params;
  const ctxCheck = validateMutationContextMatch(profile, kelasHarian, params.authorizedSchoolId);
  if (!ctxCheck.ok) {
    return {
      ok: false,
      code: ctxCheck.code,
      message: ctxCheck.message,
    };
  }
  const nowIso = params.nowIso || new Date().toISOString();
  let workingLedger = buildPreparedLedgerForMutation(profile, kelasHarian, tpList);

  const target = workingLedger.assessments.find((a) => a.id === assessmentId);
  if (!target) {
    return {
      ok: false,
      code: 'ASSESSMENT_NOT_FOUND',
      message: 'Penilaian tidak ditemukan.',
    };
  }
  if (target.originType !== 'manual_defined') {
    return {
      ok: false,
      code: 'PROTECTED_ASSESSMENT_SOURCE',
      message: `Penilaian "${target.title}" tidak berasal dari input manual dan tidak dapat dihapus di sini.`,
    };
  }

  const linkedRecords = workingLedger.records.filter((r) => r.assessmentId === assessmentId);
  for (const rec of linkedRecords) {
    if (kelasHarian) {
      const nilaiRow = (kelasHarian.daftarNilai || []).find((n) => n.siswaId === rec.siswaId);
      if (isNilaiItemFinalized(nilaiRow)) {
        const studentLabel = nilaiRow?.nama || rec.siswaId;
        return {
          ok: false,
          code: 'FINALIZED_SCORE_LOCKED',
          message: `Penilaian "${target.title}" memiliki nilai milik siswa berstatus Final (${studentLabel}) sehingga tidak dapat dihapus sebelum finalisasi dibuka kembali.`,
        };
      }
    }
    if (rec.sourceType !== 'manual') {
      return {
        ok: false,
        code: 'PROTECTED_SOURCE_RECORDS',
        message: `Terdapat nilai dari sumber ${rec.sourceType} pada penilaian ini sehingga penghapusan diblokir.`,
      };
    }
    const delRes = deleteGradeRecapRecord(workingLedger, rec.id, {
      kelasHarian,
      actor: params.actor,
      deviceId: params.deviceId,
      nowIso,
    });
    if (!delRes.ok) {
      return {
        ok: false,
        code: delRes.code,
        message: delRes.message,
      };
    }
    workingLedger = delRes.ledger;
  }

  const nextLedger: GradeRecapLedgerV2 = {
    ...workingLedger,
    assessments: workingLedger.assessments.filter((a) => a.id !== assessmentId),
    updatedAt: nowIso,
  };

  const persistRes = saveGradeRecapLedger(profile, nextLedger);
  if (!persistRes.ok) {
    return {
      ok: false,
      code: persistRes.code,
      message: persistRes.message,
    };
  }

  dispatchLedgerSavedSignal();
  return {
    ok: true,
    message: `Penilaian "${target.title}" berhasil dihapus.`,
    ledger: persistRes.ledger || nextLedger,
  };
}

function isRowUnchangedAgainstExistingRecord(
  existing: GradeRecapRecord,
  row: ManualScoreRowDraft,
  parsedScore: number | null
): boolean {
  if (row.deleteRecord) return false;
  if (existing.scoreStatus !== row.scoreStatus) return false;
  if ((existing.rawScore ?? null) !== (parsedScore ?? null)) return false;
  if ((existing.notes || '') !== (row.notes?.trim() || '')) return false;
  return true;
}

export function validateAndApplyManualScoreRowsInMemory(params: {
  ledger: GradeRecapLedgerV2;
  kelasHarian: KelasHarianData;
  tpList: readonly CustomTPItem[];
  assessmentId: string;
  rows: readonly ManualScoreRowDraft[];
  actor?: string;
  deviceId?: string;
  nowIso?: string;
}): ManualScoreBatchSaveResult {
  const { ledger, kelasHarian, tpList, assessmentId, rows } = params;
  const nowIso = params.nowIso || new Date().toISOString();
  const rowErrors: Record<string, string> = {};
  const errors: string[] = [];

  const assessment = ledger.assessments.find((a) => a.id === assessmentId);
  if (!assessment) {
    return {
      ok: false,
      code: 'ASSESSMENT_NOT_FOUND',
      message: `Penilaian "${assessmentId}" tidak ditemukan di ledger aktif.`,
      rowErrors,
      errors: [`Penilaian "${assessmentId}" tidak ditemukan.`],
      savedCount: 0,
      deletedCount: 0,
      unchangedCount: 0,
    };
  }

  if (assessment.originType !== 'manual_defined') {
    const msg = `Penilaian "${assessment.title}" bersumber dari ${
      assessment.originType === 'legacy_projected' ? 'nilai otomatis modul lain' : 'impor Excel'
    } dan bersifat read-only pada entri manual.`;
    return {
      ok: false,
      code: 'PROTECTED_ASSESSMENT_SOURCE',
      message: msg,
      rowErrors,
      errors: [msg],
      savedCount: 0,
      deletedCount: 0,
      unchangedCount: 0,
    };
  }

  const validSiswaIds = new Set<string>();
  const studentNameById = new Map<string, string>();
  for (const s of kelasHarian.daftarSiswa || []) {
    if (s?.id) {
      validSiswaIds.add(s.id);
      studentNameById.set(s.id, s.nama);
    }
  }
  for (const s of kelasHarian.archivedSiswa || []) {
    if (s?.id) {
      validSiswaIds.add(s.id);
      studentNameById.set(s.id, s.nama);
    }
  }

  const validTpIds = new Set(tpList.map((t) => (t.id || t.kode || '').trim()).filter(Boolean));
  const seenStudentIds = new Set<string>();
  let workingLedger = ledger;
  let savedCount = 0;
  let deletedCount = 0;
  let unchangedCount = 0;

  for (const row of rows) {
    const siswaId = (row.siswaId || '').trim();
    if (!siswaId || !validSiswaIds.has(siswaId)) {
      const msg = `Siswa "${siswaId || '(kosong)'}" tidak terdaftar dalam roster kelas ini.`;
      rowErrors[siswaId || '__unknown__'] = msg;
      errors.push(msg);
      continue;
    }

    if (seenStudentIds.has(siswaId)) {
      const msg = `Terdapat duplikasi baris input untuk siswa ${studentNameById.get(siswaId) || siswaId}.`;
      rowErrors[siswaId] = msg;
      errors.push(msg);
      continue;
    }
    seenStudentIds.add(siswaId);

    const existingRecord =
      (row.existingRecordId
        ? workingLedger.records.find((r) => r.id === row.existingRecordId)
        : undefined) ||
      workingLedger.records.find(
        (r) =>
          r.siswaId === siswaId &&
          r.assessmentId === assessmentId &&
          r.attemptRole === 'initial'
      );

    if (row.deleteRecord) {
      if (!existingRecord) {
        unchangedCount += 1;
        continue;
      }
      const delRes = deleteGradeRecapRecord(workingLedger, existingRecord.id, {
        kelasHarian,
        actor: params.actor,
        deviceId: params.deviceId,
        nowIso,
      });
      if (!delRes.ok) {
        rowErrors[siswaId] = delRes.message;
        errors.push(`${studentNameById.get(siswaId) || siswaId}: ${delRes.message}`);
        continue;
      }
      workingLedger = delRes.ledger;
      deletedCount += 1;
      continue;
    }

    // Parse & validate rawScore against status & assessment.defaultMaxScore
    let parsedRawScore: number | null = null;
    const rawTrimmed = (row.rawScoreInput ?? '').trim();

    if (row.scoreStatus === 'scored') {
      if (rawTrimmed === '') {
        const msg =
          'Skor wajib diisi jika status adalah Dinilai (kosong tidak otomatis menjadi 0; ubah status jika belum dinilai).';
        rowErrors[siswaId] = msg;
        errors.push(`${studentNameById.get(siswaId) || siswaId}: ${msg}`);
        continue;
      }
      const parsedNum = Number(rawTrimmed);
      if (!Number.isFinite(parsedNum)) {
        const msg = `Nilai "${rawTrimmed}" bukan angka valid.`;
        rowErrors[siswaId] = msg;
        errors.push(`${studentNameById.get(siswaId) || siswaId}: ${msg}`);
        continue;
      }
      if (parsedNum < 0) {
        const msg = `Nilai tidak boleh negatif (${parsedNum}).`;
        rowErrors[siswaId] = msg;
        errors.push(`${studentNameById.get(siswaId) || siswaId}: ${msg}`);
        continue;
      }
      if (parsedNum > assessment.defaultMaxScore) {
        const msg = `Nilai (${parsedNum}) melebihi skor maksimal penilaian (${assessment.defaultMaxScore}).`;
        rowErrors[siswaId] = msg;
        errors.push(`${studentNameById.get(siswaId) || siswaId}: ${msg}`);
        continue;
      }
      parsedRawScore = parsedNum === 0 ? 0 : parsedNum;
    } else {
      if (rawTrimmed !== '') {
        const msg = `Status "${formatScoreStatusLabel(row.scoreStatus)}" tidak boleh menyimpan angka skor (kosongkan kolom skor).`;
        rowErrors[siswaId] = msg;
        errors.push(`${studentNameById.get(siswaId) || siswaId}: ${msg}`);
        continue;
      }
      parsedRawScore = null;
    }

    const nilaiItem = (kelasHarian.daftarNilai || []).find((n) => n.siswaId === siswaId);
    if (
      existingRecord &&
      isNilaiItemFinalized(nilaiItem) &&
      isRowUnchangedAgainstExistingRecord(existingRecord, row, parsedRawScore)
    ) {
      unchangedCount += 1;
      continue;
    }

    const dedupKey = buildManualRecordDedupKey({
      siswaId,
      assessmentId,
      attemptId: 'initial',
    });
    const recordId = existingRecord?.id || `rec_man_${hashIdentifier32(dedupKey)}`;
    const cleanNotes = row.notes?.trim() || undefined;

    const candidate: GradeRecapRecord = {
      id: recordId,
      siswaId,
      contextScopeKey: workingLedger.context.scopeKey,
      assessmentId: assessment.id,
      assessmentTitle: assessment.title,
      recordGranularity: 'assessment_record',
      attemptId: 'initial',
      attemptRole: 'initial',
      attemptNumber: 1,
      rawScore: parsedRawScore,
      maxScore: assessment.defaultMaxScore,
      tpIds: [...assessment.tpIds],
      ...(assessment.subTpIds ? { subTpIds: [...assessment.subTpIds] } : {}),
      sourceType: 'manual',
      sourceRef: {
        module: 'manual_entry',
        sourceRecordId: existingRecord?.sourceRef?.sourceRecordId || `${siswaId}::${assessment.id}::initial`,
      },
      ...(assessment.assessmentDate ? { assessmentDate: assessment.assessmentDate } : {}),
      scoreStatus: row.scoreStatus,
      ...(cleanNotes ? { notes: cleanNotes } : {}),
      createdAt: existingRecord?.createdAt || nowIso,
      updatedAt: nowIso,
      createdBy: existingRecord?.createdBy || params.actor,
      updatedBy: params.actor,
      deviceId: params.deviceId,
    };

    const upsertRes = upsertGradeRecapRecord(workingLedger, candidate, {
      kelasHarian,
      validSiswaIds,
      validTpIds: validTpIds.size > 0 ? validTpIds : undefined,
      actor: params.actor,
      deviceId: params.deviceId,
      nowIso,
    });

    if (!upsertRes.ok) {
      rowErrors[siswaId] = upsertRes.message;
      errors.push(`${studentNameById.get(siswaId) || siswaId}: ${upsertRes.message}`);
      continue;
    }

    workingLedger = upsertRes.ledger;
    if (upsertRes.action === 'unchanged') {
      unchangedCount += 1;
    } else {
      savedCount += 1;
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      code: 'BATCH_VALIDATION_FAILED',
      message: `Terdapat ${errors.length} kesalahan input sehingga seluruh batch tidak disimpan agar data tetap konsisten.`,
      rowErrors,
      errors,
      savedCount: 0,
      deletedCount: 0,
      unchangedCount: 0,
    };
  }

  return {
    ok: true,
    message: 'Batch nilai manual valid.',
    rowErrors,
    errors,
    savedCount,
    deletedCount,
    unchangedCount,
    ledger: workingLedger,
  };
}

export function saveManualScoreBatch(params: {
  profile: SchoolProfile;
  kelasHarian: KelasHarianData | null;
  tpList: readonly CustomTPItem[];
  assessmentId: string;
  rows: readonly ManualScoreRowDraft[];
  authorizedSchoolId?: string;
  actor?: string;
  deviceId?: string;
  nowIso?: string;
}): ManualScoreBatchSaveResult {
  const { profile, kelasHarian, tpList, assessmentId, rows } = params;
  const ctxCheck = validateMutationContextMatch(profile, kelasHarian, params.authorizedSchoolId);
  if (!ctxCheck.ok) {
    return {
      ok: false,
      code: ctxCheck.code,
      message: ctxCheck.message,
      rowErrors: {},
      errors: [ctxCheck.message],
      savedCount: 0,
      deletedCount: 0,
      unchangedCount: 0,
    };
  }
  if (!kelasHarian || isKelasHarianSimulated(kelasHarian)) {
    const msg =
      'Belum ada kelas dan roster siswa nyata pada konteks ini (atau kelas masih berstatus simulasi).';
    return {
      ok: false,
      code: 'REAL_ROSTER_REQUIRED',
      message: msg,
      rowErrors: {},
      errors: [msg],
      savedCount: 0,
      deletedCount: 0,
      unchangedCount: 0,
    };
  }

  const preparedLedger = buildPreparedLedgerForMutation(profile, kelasHarian, tpList);
  const dryRes = validateAndApplyManualScoreRowsInMemory({
    ledger: preparedLedger,
    kelasHarian,
    tpList,
    assessmentId,
    rows,
    actor: params.actor,
    deviceId: params.deviceId,
    nowIso: params.nowIso,
  });

  if (!dryRes.ok || !dryRes.ledger) {
    return dryRes;
  }

  if (dryRes.savedCount === 0 && dryRes.deletedCount === 0) {
    return {
      ...dryRes,
      message: 'Tidak ada perubahan nilai untuk disimpan.',
    };
  }

  const persistRes = saveGradeRecapLedger(profile, dryRes.ledger);
  if (!persistRes.ok) {
    return {
      ok: false,
      code: persistRes.code,
      message: persistRes.message,
      rowErrors: {},
      errors: [persistRes.message],
      savedCount: 0,
      deletedCount: 0,
      unchangedCount: 0,
    };
  }

  dispatchLedgerSavedSignal();
  return {
    ...dryRes,
    ledger: persistRes.ledger || dryRes.ledger,
    message: `Berhasil menyimpan ${dryRes.savedCount} nilai manual${
      dryRes.deletedCount > 0 ? ` dan menghapus ${dryRes.deletedCount} catatan` : ''
    }.`,
  };
}

export function deleteManualScoreRecord(params: {
  profile: SchoolProfile;
  kelasHarian: KelasHarianData | null;
  tpList: readonly CustomTPItem[];
  recordId: string;
  authorizedSchoolId?: string;
  actor?: string;
  deviceId?: string;
  nowIso?: string;
}): ManualAssessmentMutationResult {
  const { profile, kelasHarian, tpList, recordId } = params;
  const ctxCheck = validateMutationContextMatch(profile, kelasHarian, params.authorizedSchoolId);
  if (!ctxCheck.ok) {
    return {
      ok: false,
      code: ctxCheck.code,
      message: ctxCheck.message,
    };
  }
  const workingLedger = buildPreparedLedgerForMutation(profile, kelasHarian, tpList);
  const delRes = deleteGradeRecapRecord(workingLedger, recordId, {
    kelasHarian,
    actor: params.actor,
    deviceId: params.deviceId,
    nowIso: params.nowIso,
  });

  if (!delRes.ok) {
    return {
      ok: false,
      code: delRes.code,
      message: delRes.message,
    };
  }

  const persistRes = saveGradeRecapLedger(profile, delRes.ledger);
  if (!persistRes.ok) {
    return {
      ok: false,
      code: persistRes.code,
      message: persistRes.message,
    };
  }

  dispatchLedgerSavedSignal();
  return {
    ok: true,
    message: 'Catatan nilai manual berhasil dihapus.',
    ledger: persistRes.ledger || delRes.ledger,
  };
}

export function previewManualScoreBatchCalculation(params: {
  ledger: GradeRecapLedgerV2;
  kelasHarian: KelasHarianData;
  tpList: readonly CustomTPItem[];
  profile: SchoolProfile;
  assessmentId: string;
  rows: readonly ManualScoreRowDraft[];
}):
  | { ok: true; grades: ClassSubjectGradeCalculationResult }
  | { ok: false; rowErrors: Readonly<Record<string, string>>; errors: readonly string[] } {
  const inMemory = validateAndApplyManualScoreRowsInMemory({
    ledger: params.ledger,
    kelasHarian: params.kelasHarian,
    tpList: params.tpList,
    assessmentId: params.assessmentId,
    rows: params.rows,
  });
  if (!inMemory.ok || !inMemory.ledger) {
    return {
      ok: false,
      rowErrors: inMemory.rowErrors,
      errors: inMemory.errors,
    };
  }
  const grades = calculateClassSubjectGrades({
    ledger: inMemory.ledger,
    kelasHarian: params.kelasHarian,
    tpList: params.tpList,
    schoolProfile: params.profile,
    bobotPolicy: params.kelasHarian.bobotNilai,
    siswaIds: params.kelasHarian.daftarSiswa.map((s) => s.id),
  });
  return { ok: true, grades };
}

export function formatSourceLabel(
  sourceType: GradeSourceType | null | undefined,
  granularity?: GradeRecordGranularity | null
): string {
  if (sourceType === 'internal_auto') {
    if (granularity === 'legacy_summary') return 'Nilai otomatis (Ringkasan Buku Nilai)';
    if (granularity === 'reassessment') return 'Nilai otomatis (Reassessment)';
    if (granularity === 'evidence_item') return 'Nilai otomatis (Bukti Sub-TP)';
    return 'Nilai otomatis';
  }
  if (sourceType === 'manual') return 'Input manual';
  if (sourceType === 'excel_import') return 'Impor Excel';
  return 'Tidak diketahui';
}

export function formatScoreStatusLabel(status: GradeScoreStatus | null | undefined): string {
  switch (status) {
    case 'scored':
      return 'Dinilai';
    case 'absent':
      return 'Tidak mengikuti';
    case 'exempt':
      return 'Dikecualikan';
    case 'not_assessed':
    default:
      return 'Belum dinilai';
  }
}

export function formatCategoryLabel(category: GradeAssessmentCategory | 'unknown'): string {
  switch (category) {
    case 'formatif':
      return 'Formatif';
    case 'sts':
      return 'Sumatif Tengah Semester (STS)';
    case 'sas':
      return 'Sumatif Akhir Semester (SAS)';
    case 'praktik':
      return 'Praktik / Keterampilan';
    case 'proyek':
      return 'Proyek';
    case 'lainnya':
      return 'Penilaian Lainnya';
    default:
      return 'Lainnya';
  }
}

export function formatWeightingModeLabel(mode: WeightingMode): string {
  switch (mode) {
    case 'equal_default':
      return 'Bobot setara otomatis';
    case 'explicit_weighted':
      return 'Bobot penilaian eksplisit';
    case 'mixed_with_default_fallback':
      return 'Bobot campuran (default 1 untuk yang belum diatur)';
    case 'not_applicable':
    default:
      return 'Belum ada penilaian aktif';
  }
}

export function formatDiagnosticForTeacher(
  diag: CalculationDiagnostic
): TeacherFriendlyDiagnostic {
  switch (diag.code) {
    case 'NO_ELIGIBLE_ASSESSMENTS':
      return {
        title: 'Belum ada nilai yang dapat dihitung',
        explanation:
          'Siswa belum memiliki catatan nilai valid sehingga nilai akhir belum ditampilkan (tidak otomatis dianggap 0).',
      };
    case 'MISSING_SCORE':
      return {
        title: 'Sebagian nilai masih kosong',
        explanation:
          'Nilai yang berstatus Belum Dinilai tidak diubah menjadi 0 dan tidak mengurangi pembagi nilai yang sudah masuk.',
      };
    case 'ASSESSMENT_ABSENT':
      return {
        title: 'Siswa berhalangan / tidak mengikuti',
        explanation:
          'Penilaian dengan status Tidak Mengikuti dicatat terpisah dari nilai 0 dan menunggu tindak lanjut guru.',
      };
    case 'ASSESSMENT_EXEMPT':
      return {
        title: 'Siswa dikecualikan dari penilaian',
        explanation:
          'Penilaian ini tidak dihitung ke dalam rata-rata karena siswa memiliki pengecualian resmi.',
      };
    case 'INVALID_SCORE':
      return {
        title: 'Ditemukan skor tidak valid',
        explanation: diag.message,
      };
    case 'INVALID_WEIGHT':
      return {
        title: 'Konfigurasi bobot tidak valid',
        explanation: diag.message,
      };
    case 'DEFAULT_WEIGHT_APPLIED':
      return {
        title: 'Bobot default 1 diterapkan',
        explanation:
          'Karena sebagian penilaian memiliki bobot eksplisit dan sebagian lainnya belum, penilaian yang belum berbobot otomatis diberi bobot relatif 1.',
      };
    case 'MISSING_TP_EVIDENCE':
      return {
        title: 'Bukti ketercapaian TP belum tersedia',
        explanation:
          'Tujuan Pembelajaran ini belum memiliki bukti asesmen bernilai valid. Rata-rata nilai akhir mapel tidak dipakai untuk mengisi capaian TP.',
      };
    case 'LEGACY_SUMMARY_FALLBACK':
      return {
        title: 'Menggunakan nilai ringkasan Buku Nilai',
        explanation:
          'Karena belum ada rincian bukti per indikator, sistem membaca nilai ringkasan Buku Nilai agar riwayat sebelumnya tetap terjaga.',
      };
    case 'REASSESSMENT_SELECTED':
      return {
        title: 'Menggunakan hasil reassessment terbaru',
        explanation:
          'Nilai reassessment valid terbaru dipilih menggantikan percobaan sebelumnya tanpa menghapus riwayat nilai awal.',
      };
    case 'DUPLICATE_EVIDENCE_EXCLUDED':
      return {
        title: 'Ringkasan lama tidak dihitung ganda',
        explanation:
          'Bukti asesmen terperinci sudah tersedia untuk TP atau penilaian ini, sehingga nilai ringkasan lama dikecualikan dari penjumlahan.',
      };
    case 'AMBIGUOUS_ASSESSMENT_COMPONENTS':
      return {
        title: 'Struktur komponen penilaian ambigu',
        explanation: diag.message,
      };
    case 'INVALID_ACADEMIC_CONTEXT':
      return {
        title: 'Konteks kelas atau semester tidak cocok',
        explanation: diag.message,
      };
    case 'INVALID_ASSESSMENT_DEFINITION':
      return {
        title: 'Definisi penilaian belum valid',
        explanation: diag.message,
      };
    case 'INVALID_TP_RELATIONSHIP':
      return {
        title: 'Relasi TP tidak valid',
        explanation: diag.message,
      };
    case 'UNKNOWN_STUDENT_ID':
      return {
        title: 'Identitas siswa tidak ditemukan pada roster',
        explanation: diag.message,
      };
    case 'SIMULATED_DATA_SKIPPED':
      return {
        title: 'Data simulasi dilewati',
        explanation:
          'Dataset simulasi contoh dipisahkan agar tidak tercampur sebagai nilai resmi Rekap Nilai.',
      };
    case 'ASSESSMENT_EXCLUDED_FROM_FINAL_GRADE':
      return {
        title: 'Tidak dimasukkan ke Nilai Akhir mapel',
        explanation:
          'Penilaian ini tetap dihitung untuk capaian TP terkait, tetapi sesuai pengaturannya tidak memengaruhi Nilai Akhir mata pelajaran.',
      };
  }
}
