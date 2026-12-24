import type { NilaiSiswaItem } from './kelasHarian';

export type GradeSourceType = 'internal_auto' | 'manual' | 'excel_import';

export type GradeScoreStatus = 'scored' | 'absent' | 'exempt' | 'not_assessed';

export type GradeAttemptRole = 'initial' | 'reassessment';

export type GradeRecordGranularity =
  | 'legacy_summary'
  | 'evidence_item'
  | 'reassessment'
  | 'assessment_record';

export type GradeAssessmentCategory =
  | 'formatif'
  | 'sts'
  | 'sas'
  | 'praktik'
  | 'proyek'
  | 'lainnya';

export type VerifiedAutoSourceModule =
  | 'kelas_harian_formatif'
  | 'kelas_harian_sumatif'
  | 'kelas_harian_bukti'
  | 'kelas_harian_remedial';

export interface GradeAcademicContext {
  schoolId: string;
  tahunAjaran: string;
  jenjang: string;
  kelas: string;
  rombel: string;
  mataPelajaran: string;
  semester: string;
  semesterCode: 'sem1' | 'sem2';
  scopeKey: string;
}

export interface GradeSourceReference {
  module: VerifiedAutoSourceModule | 'manual_entry' | 'excel_import';
  sourceRecordId: string;
  sourceEntityId?: string;
  sourceVersionHash?: string;
  syncedAt?: string;
}

export interface GradeAssessmentDefinition {
  id: string;
  title: string;
  category: GradeAssessmentCategory;
  tpIds: string[];
  subTpIds?: string[];
  defaultMaxScore: number;
  weight?: number;
  contributesToFinalGrade?: boolean;
  description?: string;
  assessmentDate?: string;
  originType: 'legacy_projected' | 'manual_defined' | 'instrument_linked' | 'excel_column';
  linkedInstrumentRef?: {
    module: 'bank_soal' | 'lkpd' | 'ujian_semester';
    docId: string;
  };
  archived?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GradeRecapRecord {
  id: string;
  siswaId: string;
  contextScopeKey: string;
  assessmentId: string;
  assessmentTitle?: string;
  recordGranularity?: GradeRecordGranularity;
  attemptId: string;
  attemptRole: GradeAttemptRole;
  attemptNumber: number;
  evidenceId?: string;
  originalRecordId?: string;
  rawScore: number | null;
  maxScore: number;
  tpIds: string[];
  subTpIds?: string[];
  sourceType: GradeSourceType;
  sourceRef: GradeSourceReference;
  assessmentDate?: string;
  scoreStatus: GradeScoreStatus;
  importBatchId?: string;
  importRowKey?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
  updatedBy?: string;
  deviceId?: string;
}

export interface GradeImportBatchValidationSummary {
  matchedByIdCount: number;
  matchedByNisnCount: number;
  matchedByNisCount: number;
  rejectedUnknownStudentCount: number;
  rejectedProtectedAutoCount: number;
  rejectedFinalizedCount: number;
  issuesSample: Array<{
    rowNumber: number;
    rawIdentifier: string;
    reason: string;
  }>;
}

export interface GradeImportBatchRecord {
  id: string;
  contextScopeKey: string;
  sourceType?: 'excel_import';
  assessmentId?: string;
  assessmentTitle?: string;
  fileName: string;
  fileSha256?: string;
  contentFingerprint?: string;
  sheetName?: string;
  importedAt: string;
  importedBy?: string;
  deviceId?: string;
  totalRows: number;
  acceptedRows: number;
  replacedRows?: number;
  skippedRows: number;
  conflictRows: number;
  rejectedRows?: number;
  status?: 'completed' | 'completed_with_skips' | 'duplicate_noop';
  validationSummary?: GradeImportBatchValidationSummary;
}

export type GradeLedgerAuditAction =
  | 'record_created'
  | 'record_updated'
  | 'record_deleted'
  | 'auto_synced'
  | 'import_batch_recorded'
  | 'mutation_blocked_finalized'
  | 'legacy_migrated'
  | 'student_finalized'
  | 'student_reopened'
  | 'finalization_blocked';

export interface GradeLedgerAuditTpSummary {
  totalTpCount: number;
  achievedCount: number;
  notAchievedCount: number;
  insufficientCount: number;
  exemptCount: number;
}

export interface GradeLedgerAuditEvent {
  id: string;
  at: string;
  action: GradeLedgerAuditAction;
  recordId?: string;
  siswaId?: string;
  assessmentId?: string;
  sourceType?: GradeSourceType;
  importBatchId?: string;
  actor?: string;
  deviceId?: string;
  summary: string;
  contextScopeKey?: string;
  finalizationFingerprint?: string;
  previousFinalizationEventId?: string;
  reason?: string;
  policyVersion?: string;
  subjectFinalScore?: number | null;
  predikatKKTP?: string;
  tpSummary?: GradeLedgerAuditTpSummary;
  acknowledgedWarnings?: string[];
  blockingCodes?: string[];
}

export interface GradeRecapLedgerV2 {
  schemaVersion: 2;
  context: GradeAcademicContext;
  assessments: GradeAssessmentDefinition[];
  records: GradeRecapRecord[];
  importBatches: GradeImportBatchRecord[];
  auditTrail: GradeLedgerAuditEvent[];
  lastLegacySyncAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface GradeSourceConflictDetails {
  existingRecordId: string;
  existingSourceType: GradeSourceType;
  incomingSourceType: GradeSourceType;
  siswaId: string;
  contextScopeKey: string;
  assessmentId: string;
  attemptId: string;
  tpIds: string[];
}

export interface LegacySyncRejectedItem {
  siswaId: string;
  sourceModule: VerifiedAutoSourceModule;
  sourceRecordId: string;
  assessmentId?: string;
  recordId?: string;
  errorCodes: string[];
  errors: string[];
}

export interface LegacySyncWarning {
  code: 'MISSING_ORIGINAL_EVIDENCE_LINK' | 'UNRESOLVED_EVIDENCE_TP' | string;
  siswaId: string;
  recordId?: string;
  sourceRecordId?: string;
  message: string;
}

export interface GradeValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  errorCodes: string[];
}

export interface GradeLedgerMutationResult {
  ok: boolean;
  action: 'created' | 'updated' | 'deleted' | 'unchanged' | 'rejected';
  code?: string;
  message: string;
  ledger: GradeRecapLedgerV2;
  record?: GradeRecapRecord;
  errors?: string[];
  conflictingRecordId?: string;
  conflictDetails?: GradeSourceConflictDetails;
}

export interface GradeLedgerPersistenceResult {
  ok: boolean;
  storageKey: string;
  byteLength?: number;
  code?:
    | 'STORAGE_UNAVAILABLE'
    | 'STORAGE_QUOTA_EXCEEDED'
    | 'WORKSPACE_PAYLOAD_LIMIT_EXCEEDED'
    | 'SERIALIZATION_ERROR';
  message: string;
  ledger?: GradeRecapLedgerV2;
}

export interface ReadOnlyLedgerStudentOverview {
  readonly siswaId: string;
  readonly records: readonly GradeRecapRecord[];
  readonly legacySummaryRecords: readonly GradeRecapRecord[];
  readonly evidenceRecords: readonly GradeRecapRecord[];
  readonly reassessmentRecords: readonly GradeRecapRecord[];
  readonly ledgerNativeRecords: readonly GradeRecapRecord[];
  readonly recordsByAssessmentId: Readonly<Record<string, readonly GradeRecapRecord[]>>;
  readonly recordsByTpId: Readonly<Record<string, readonly GradeRecapRecord[]>>;
  readonly legacySummaryByTpId: Readonly<Record<string, readonly GradeRecapRecord[]>>;
  readonly evidenceItemsByTpId: Readonly<Record<string, readonly GradeRecapRecord[]>>;
  readonly reassessmentItemsByTpId: Readonly<Record<string, readonly GradeRecapRecord[]>>;
  readonly ledgerNativeByTpId: Readonly<Record<string, readonly GradeRecapRecord[]>>;
  readonly sourcesPresent: readonly GradeSourceType[];
  readonly legacySnapshot?: Readonly<NilaiSiswaItem>;
}
