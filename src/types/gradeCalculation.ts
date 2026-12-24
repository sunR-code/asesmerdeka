import type {
  BobotNilaiKebijakan,
  KelasHarianData,
  PredikatKKTP,
  StatusKetercapaianBukti,
} from './kelasHarian';
import type {
  GradeAcademicContext,
  GradeAssessmentCategory,
  GradeAssessmentDefinition,
  GradeAttemptRole,
  GradeRecapLedgerV2,
  GradeRecapRecord,
  GradeRecordGranularity,
  GradeScoreStatus,
  GradeSourceType,
  ReadOnlyLedgerStudentOverview,
} from './gradeRecapLedger';
import type { DynamicKKTPBands } from '../utils/learningMasteryEngine';
import type { CustomTPItem, SchoolProfile } from '../utils/schoolProfileStorage';
import type { AcademicProfileLike } from '../utils/storageIdentity';

export type GradeCalculationPolicyVersion = 'rn02_v1';

export type CalculationDiagnosticCode =
  | 'NO_ELIGIBLE_ASSESSMENTS'
  | 'MISSING_SCORE'
  | 'ASSESSMENT_ABSENT'
  | 'ASSESSMENT_EXEMPT'
  | 'INVALID_SCORE'
  | 'INVALID_WEIGHT'
  | 'DEFAULT_WEIGHT_APPLIED'
  | 'MISSING_TP_EVIDENCE'
  | 'LEGACY_SUMMARY_FALLBACK'
  | 'REASSESSMENT_SELECTED'
  | 'DUPLICATE_EVIDENCE_EXCLUDED'
  | 'AMBIGUOUS_ASSESSMENT_COMPONENTS'
  | 'INVALID_ACADEMIC_CONTEXT'
  | 'INVALID_ASSESSMENT_DEFINITION'
  | 'INVALID_TP_RELATIONSHIP'
  | 'UNKNOWN_STUDENT_ID'
  | 'SIMULATED_DATA_SKIPPED'
  | 'ASSESSMENT_EXCLUDED_FROM_FINAL_GRADE';

export type CalculationDiagnosticSeverity = 'info' | 'warning' | 'error';

export interface CalculationDiagnostic {
  readonly code: CalculationDiagnosticCode;
  readonly severity: CalculationDiagnosticSeverity;
  readonly message: string;
  readonly siswaId?: string;
  readonly assessmentId?: string;
  readonly recordId?: string;
  readonly tpId?: string;
  readonly relatedRecordIds?: readonly string[];
}

export interface GradeCalculationPolicy {
  readonly decimalPlaces?: number;
  readonly defaultMixedWeight?: number;
  readonly reassessmentPolicy?: 'latest_valid_reassessment';
  readonly assessmentWeightOverrides?: Readonly<Record<string, number>>;
  readonly includeSimulatedLegacy?: boolean;
  readonly strictTpMembership?: boolean;
}

export interface NormalizedScoreResult {
  readonly valid: boolean;
  readonly rawScore: number | null;
  readonly maxScore: number | null;
  readonly normalizedScore: number | null;
  readonly errorCode?: 'INVALID_SCORE' | 'MISSING_SCORE';
  readonly errorMessage?: string;
}

export interface AttemptEvaluationDetail {
  readonly record: Readonly<GradeRecapRecord>;
  readonly granularity: GradeRecordGranularity;
  readonly scoreStatus: GradeScoreStatus;
  readonly rawScore: number | null;
  readonly maxScore: number;
  readonly normalizedScore: number | null;
  readonly isValidRecord: boolean;
  readonly isEligibleScored: boolean;
  readonly diagnostics: readonly CalculationDiagnostic[];
}

export interface ReassessmentChainResolution {
  readonly chainId: string;
  readonly anchorAssessmentId: string;
  readonly tpIds: readonly string[];
  readonly originalRecord: Readonly<GradeRecapRecord> | null;
  readonly reassessmentRecords: readonly Readonly<GradeRecapRecord>[];
  readonly allAttempts: readonly AttemptEvaluationDetail[];
  readonly selectedRecord: Readonly<GradeRecapRecord> | null;
  readonly selectedAttemptRole: GradeAttemptRole | null;
  readonly selectedScoreStatus: GradeScoreStatus | null;
  readonly selectedRawScore: number | null;
  readonly selectedMaxScore: number | null;
  readonly selectedNormalizedScore: number | null;
  readonly selectedGranularity: GradeRecordGranularity | null;
  readonly supersededRecordIds: readonly string[];
  readonly reassessmentSelected: boolean;
  readonly fallbackUsedAfterInvalidReassessment: boolean;
  readonly hasBlockingInvalidScore: boolean;
  readonly selectionReason: string;
  readonly diagnostics: readonly CalculationDiagnostic[];
}

export type AssessmentInclusionStatus =
  | 'included'
  | 'included_legacy_fallback'
  | 'excluded_absent'
  | 'excluded_exempt'
  | 'excluded_not_assessed'
  | 'excluded_duplicate_legacy_summary'
  | 'excluded_invalid_score'
  | 'excluded_invalid_weight'
  | 'excluded_invalid_assessment'
  | 'excluded_ambiguous_components'
  | 'excluded_invalid_context'
  | 'excluded_invalid_tp_relationship'
  | 'excluded_non_final_grade';

export type WeightingMode =
  | 'equal_default'
  | 'explicit_weighted'
  | 'mixed_with_default_fallback'
  | 'not_applicable';

export type SubjectGradeCalculationStatus =
  | 'complete'
  | 'partial'
  | 'insufficient_data'
  | 'invalid_data'
  | 'invalid_configuration'
  | 'invalid_context';

export interface AssessmentCalculationBreakdownItem {
  readonly assessmentId: string;
  readonly assessmentTitle: string;
  readonly category: GradeAssessmentCategory | 'unknown';
  readonly tpIds: readonly string[];
  readonly selectedSourceRecordId: string | null;
  readonly selectedRecord: Readonly<GradeRecapRecord> | null;
  readonly sourceType: GradeSourceType | null;
  readonly granularity: GradeRecordGranularity | null;
  readonly rawScore: number | null;
  readonly maxScore: number | null;
  readonly normalizedScore: number | null;
  readonly configuredWeight: number | null;
  readonly appliedWeight: number | null;
  readonly weightedContribution: number | null;
  readonly included: boolean;
  readonly inclusionStatus: AssessmentInclusionStatus;
  readonly exclusionReason: string | null;
  readonly reassessmentResolution: ReassessmentChainResolution | null;
  readonly componentChains?: readonly ReassessmentChainResolution[];
}

export interface SubjectGradeCalculationResult {
  readonly policyVersion: GradeCalculationPolicyVersion;
  readonly siswaId: string;
  readonly academicContext: Readonly<GradeAcademicContext> | null;
  readonly finalScore: number | null;
  readonly unroundedFinalScore: number | null;
  readonly predikatKKTP: PredikatKKTP;
  readonly kktpThreshold: number;
  readonly status: SubjectGradeCalculationStatus;
  readonly weightingMode: WeightingMode;
  readonly includedAssessmentCount: number;
  readonly excludedAssessmentCount: number;
  readonly missingAssessmentCount: number;
  readonly absentAssessmentCount: number;
  readonly exemptAssessmentCount: number;
  readonly appliedTotalWeight: number;
  readonly breakdown: readonly AssessmentCalculationBreakdownItem[];
  readonly diagnostics: readonly CalculationDiagnostic[];
}

export type TPAchievementClassification =
  | 'achieved'
  | 'not_achieved'
  | 'insufficient_evidence'
  | 'exempt';

export type TPCompletenessStatus =
  | 'complete'
  | 'partial'
  | 'insufficient_evidence'
  | 'no_evidence'
  | 'exempt_only'
  | 'invalid_data'
  | 'invalid_configuration'
  | 'invalid_context';

export interface KKTPReferenceInfo {
  readonly threshold: number;
  readonly source: 'tp' | 'class_policy' | 'school_profile' | 'default';
  readonly bands: Readonly<DynamicKKTPBands>;
}

export interface TPEvidenceBreakdownItem {
  readonly assessmentId: string;
  readonly assessmentTitle: string;
  readonly selectedRecord: Readonly<GradeRecapRecord>;
  readonly originalRecord: Readonly<GradeRecapRecord> | null;
  readonly reassessmentRecords: readonly Readonly<GradeRecapRecord>[];
  readonly reassessmentResolution: ReassessmentChainResolution;
  readonly sourceType: GradeSourceType;
  readonly granularity: GradeRecordGranularity;
  readonly rawScore: number | null;
  readonly maxScore: number | null;
  readonly normalizedScore: number | null;
  readonly configuredWeight: number | null;
  readonly appliedWeight: number | null;
  readonly weightedContribution: number | null;
  readonly included: boolean;
  readonly inclusionStatus: AssessmentInclusionStatus;
  readonly exclusionReason: string | null;
}

export interface TPAchievementResult {
  readonly policyVersion: GradeCalculationPolicyVersion;
  readonly siswaId: string;
  readonly academicContext: Readonly<GradeAcademicContext> | null;
  readonly tpId: string;
  readonly tpKode?: string;
  readonly tpDescription?: string;
  readonly achievementScore: number | null;
  readonly unroundedAchievementScore: number | null;
  readonly masteryStatus: StatusKetercapaianBukti;
  readonly predikatKKTP: PredikatKKTP;
  readonly achievementClassification: TPAchievementClassification;
  readonly completeness: TPCompletenessStatus;
  readonly kktp: KKTPReferenceInfo;
  readonly evidenceCount: number;
  readonly excludedEvidenceCount: number;
  readonly usedLegacySummaryFallback: boolean;
  readonly weightingMode: WeightingMode;
  readonly appliedTotalWeight: number;
  readonly selectedEvidence: readonly TPEvidenceBreakdownItem[];
  readonly excludedEvidence: readonly TPEvidenceBreakdownItem[];
  readonly diagnostics: readonly CalculationDiagnostic[];
}

export interface GradeCalculationInputParams {
  readonly ledger?: GradeRecapLedgerV2 | null;
  readonly studentOverview?: ReadOnlyLedgerStudentOverview | null;
  readonly kelasHarian?: KelasHarianData | null;
  readonly assessments?: readonly GradeAssessmentDefinition[] | null;
  readonly tpList?: readonly CustomTPItem[] | null;
  readonly expectedContext?:
    | Partial<GradeAcademicContext>
    | AcademicProfileLike
    | null;
  readonly academicContext?: Partial<GradeAcademicContext> | null;
  readonly schoolProfile?: SchoolProfile | null;
  readonly bobotPolicy?: Partial<BobotNilaiKebijakan> | null;
  readonly policy?: GradeCalculationPolicy | null;
}

export interface StudentSubjectGradeParams extends GradeCalculationInputParams {
  readonly siswaId: string;
}

export interface ClassSubjectGradeParams extends GradeCalculationInputParams {
  readonly siswaIds?: readonly string[];
  readonly includeArchived?: boolean;
}

export interface ClassSubjectGradeCalculationResult {
  readonly policyVersion: GradeCalculationPolicyVersion;
  readonly academicContext: Readonly<GradeAcademicContext> | null;
  readonly resultsByStudentId: Readonly<Record<string, SubjectGradeCalculationResult>>;
  readonly studentResults: readonly SubjectGradeCalculationResult[];
  readonly diagnostics: readonly CalculationDiagnostic[];
}

export interface StudentTPAchievementParams extends GradeCalculationInputParams {
  readonly siswaId: string;
  readonly tpId?: string;
  readonly tp?: CustomTPItem | null;
}

export interface StudentAllTPAchievementsParams extends GradeCalculationInputParams {
  readonly siswaId: string;
}

export interface StudentAllTPAchievementsResult {
  readonly policyVersion: GradeCalculationPolicyVersion;
  readonly siswaId: string;
  readonly academicContext: Readonly<GradeAcademicContext> | null;
  readonly resultsByTpId: Readonly<Record<string, TPAchievementResult>>;
  readonly tpResults: readonly TPAchievementResult[];
  readonly diagnostics: readonly CalculationDiagnostic[];
}

export interface ClassTPAchievementParams extends GradeCalculationInputParams {
  readonly siswaIds?: readonly string[];
  readonly includeArchived?: boolean;
}

export interface ClassTPAchievementCalculationResult {
  readonly policyVersion: GradeCalculationPolicyVersion;
  readonly academicContext: Readonly<GradeAcademicContext> | null;
  readonly studentResultsByStudentId: Readonly<
    Record<string, StudentAllTPAchievementsResult>
  >;
  readonly studentResults: readonly StudentAllTPAchievementsResult[];
  readonly diagnostics: readonly CalculationDiagnostic[];
}

export interface PreparedClassCalculationIndex {
  readonly contextValid: boolean;
  readonly hasExplicitCatalog: boolean;
  readonly academicContext: Readonly<GradeAcademicContext> | null;
  readonly validTpIds: ReadonlySet<string> | null;
  readonly tpByCanonicalId: ReadonlyMap<string, CustomTPItem>;
  readonly tpByAliasKey: ReadonlyMap<string, CustomTPItem>;
  readonly assessmentsById: ReadonlyMap<string, GradeAssessmentDefinition>;
  readonly assessmentValidationById: ReadonlyMap<
    string,
    { valid: boolean; errors: readonly string[]; errorCodes: readonly string[] }
  >;
  readonly validRosterIds: ReadonlySet<string> | null;
  readonly recordsByStudentId: ReadonlyMap<string, readonly GradeRecapRecord[]>;
  readonly invalidContextRecordsByStudentId: ReadonlyMap<
    string,
    readonly GradeRecapRecord[]
  >;
  readonly syncedLegacySimulatedSkipped: boolean;
  readonly baseDiagnostics: readonly CalculationDiagnostic[];
  readonly resolvedBobotPolicy: Partial<BobotNilaiKebijakan> | null;
}

export interface PreparedStudentCalculationContext {
  readonly contextValid: boolean;
  readonly studentValid: boolean;
  readonly hasExplicitCatalog: boolean;
  readonly siswaId: string;
  readonly academicContext: Readonly<GradeAcademicContext> | null;
  readonly validTpIds: ReadonlySet<string> | null;
  readonly tpByCanonicalId: ReadonlyMap<string, CustomTPItem>;
  readonly tpByAliasKey: ReadonlyMap<string, CustomTPItem>;
  readonly assessmentsById: ReadonlyMap<string, GradeAssessmentDefinition>;
  readonly assessmentValidationById: ReadonlyMap<
    string,
    { valid: boolean; errors: readonly string[]; errorCodes: readonly string[] }
  >;
  readonly validRecords: readonly GradeRecapRecord[];
  readonly legacySummaryRecords: readonly GradeRecapRecord[];
  readonly evidenceRecords: readonly GradeRecapRecord[];
  readonly reassessmentRecords: readonly GradeRecapRecord[];
  readonly ledgerNativeRecords: readonly GradeRecapRecord[];
  readonly invalidContextRecords: readonly GradeRecapRecord[];
  readonly diagnostics: readonly CalculationDiagnostic[];
  readonly resolvedBobotPolicy: Partial<BobotNilaiKebijakan> | null;
}
