import type { CustomTPItem } from './schoolProfileStorage';
import type { BuktiAsesmenSubTP, KelasHarianData, NilaiSiswaItem } from '../types/kelasHarian';
import type {
  GradeAcademicContext,
  GradeAssessmentDefinition,
  GradeImportBatchRecord,
  GradeLedgerAuditAction,
  GradeLedgerAuditEvent,
  GradeLedgerMutationResult,
  GradeLedgerPersistenceResult,
  GradeRecapLedgerV2,
  GradeRecapRecord,
  GradeRecordGranularity,
  GradeScoreStatus,
  GradeSourceConflictDetails,
  GradeSourceType,
  GradeValidationResult,
  LegacySyncRejectedItem,
  LegacySyncWarning,
  ReadOnlyLedgerStudentOverview,
  VerifiedAutoSourceModule,
} from '../types/gradeRecapLedger';
import {
  buildGradeRecapLedgerStorageKey,
  hashIdentifier32,
  resolveAcademicContext,
  type AcademicProfileLike,
} from './storageIdentity';
import { checkScoreMutationAllowed, isNilaiItemFinalized } from './gradeFinalizationGuard';
import {
  getPrimaryFormatifKey,
  isKelasHarianSimulated,
} from './kelasHarianStorage';

export const GRADE_RECAP_LEDGER_SCHEMA_VERSION = 2 as const;
export const MAX_LEDGER_AUDIT_EVENTS = 300;
export const MAX_SINGLE_LEDGER_BYTES = 1_000_000;
export const MAX_WORKSPACE_TOTAL_BYTES = 11_500_000;

export const VERIFIED_AUTO_SOURCE_MODULES: ReadonlySet<VerifiedAutoSourceModule> = new Set([
  'kelas_harian_formatif',
  'kelas_harian_sumatif',
  'kelas_harian_bukti',
  'kelas_harian_remedial',
]);

const VALID_SCORE_STATUSES: ReadonlySet<GradeScoreStatus> = new Set([
  'scored',
  'absent',
  'exempt',
  'not_assessed',
]);

function measureUtf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  return text.length;
}

function isQuotaExceededDomError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: unknown; code?: unknown; message?: unknown };
  const name = typeof e.name === 'string' ? e.name : '';
  const msg = typeof e.message === 'string' ? e.message.toLowerCase() : '';
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    e.code === 1014 ||
    msg.includes('quota')
  );
}

function containsEmbeddedBinaryPayload(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || value === undefined) return false;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return false;
    const lower = trimmed.toLowerCase();
    if (
      lower.startsWith('data:application/') ||
      lower.startsWith('data:image/') ||
      lower.startsWith('data:application/vnd') ||
      trimmed.startsWith('PK\u0003\u0004')
    ) {
      return true;
    }
    if (lower.includes(';base64,') && trimmed.length >= 256) {
      return true;
    }
    if (trimmed.length >= 16_384 && /^[A-Za-z0-9+/=\r\n]+$/.test(trimmed)) {
      return true;
    }
    return false;
  }
  if (typeof ArrayBuffer !== 'undefined') {
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
      return true;
    }
  }
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsEmbeddedBinaryPayload(item, depth + 1));
  }
  if (typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some((val) =>
      containsEmbeddedBinaryPayload(val, depth + 1)
    );
  }
  return false;
}

function canonicalStringifyForCompare(val: unknown): string {
  if (val === undefined) return 'undefined';
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map((v) => canonicalStringifyForCompare(v)).join(',')}]`;
  const obj = val as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => k !== 'updatedAt' && k !== 'syncedAt' && obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringifyForCompare(obj[k])}`).join(',')}}`;
}

function appendAuditEvent(
  trail: GradeLedgerAuditEvent[],
  event: Omit<GradeLedgerAuditEvent, 'id'>
): GradeLedgerAuditEvent[] {
  const id = `ev_${hashIdentifier32(`${event.at}|${event.action}|${event.recordId || ''}|${event.siswaId || ''}|${trail.length + 1}`)}_${trail.length + 1}`;
  const next = [...trail, { id, ...event }];
  if (next.length <= MAX_LEDGER_AUDIT_EVENTS) return next;
  return next.slice(next.length - MAX_LEDGER_AUDIT_EVENTS);
}

export function appendGradeLedgerAuditEvent(
  ledger: GradeRecapLedgerV2,
  eventInput: Omit<GradeLedgerAuditEvent, 'id' | 'at'> & { at?: string },
  nowIso: string = new Date().toISOString()
): { ledger: GradeRecapLedgerV2; event: GradeLedgerAuditEvent } {
  const at = (eventInput.at && eventInput.at.trim()) || nowIso;
  const fullPayload: Omit<GradeLedgerAuditEvent, 'id'> = {
    ...eventInput,
    at,
  };
  const nextTrail = appendAuditEvent(ledger.auditTrail || [], fullPayload);
  const appendedEvent = nextTrail[nextTrail.length - 1];
  return {
    ledger: {
      ...ledger,
      auditTrail: nextTrail,
      updatedAt: at,
    },
    event: appendedEvent,
  };
}

export function buildGradeAcademicContext(
  profile?: AcademicProfileLike | null
): GradeAcademicContext {
  const ctx = resolveAcademicContext(profile);
  const scopeKey = buildGradeRecapLedgerStorageKey(profile);
  return {
    schoolId: ctx.schoolId,
    tahunAjaran: ctx.tahunAjaran,
    jenjang: ctx.jenjang,
    kelas: ctx.kelas,
    rombel: ctx.rombel,
    mataPelajaran: ctx.mataPelajaran,
    semester: ctx.semester,
    semesterCode: ctx.semesterCode,
    scopeKey,
  };
}

export function createEmptyGradeRecapLedger(
  profile?: AcademicProfileLike | null,
  nowIso: string = new Date().toISOString()
): GradeRecapLedgerV2 {
  return {
    schemaVersion: GRADE_RECAP_LEDGER_SCHEMA_VERSION,
    context: buildGradeAcademicContext(profile),
    assessments: [],
    records: [],
    importBatches: [],
    auditTrail: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export function buildAutoRecordDedupKey(params: {
  module: VerifiedAutoSourceModule;
  siswaId: string;
  assessmentId: string;
  attemptId: string;
  sourceEntityId?: string;
}): string {
  return `${params.module}::${params.siswaId}::${params.assessmentId}::${params.attemptId}::${params.sourceEntityId || 'base'}`;
}

export function buildAutoRecordId(params: {
  module: VerifiedAutoSourceModule;
  siswaId: string;
  assessmentId: string;
  attemptId: string;
  sourceEntityId?: string;
}): string {
  return `rec_auto_${hashIdentifier32(buildAutoRecordDedupKey(params))}`;
}

export function buildExcelRecordDedupKey(params: {
  importBatchId: string;
  siswaId: string;
  assessmentId: string;
  importRowKey: string;
  attemptId?: string;
}): string {
  return `${params.importBatchId}::${params.siswaId}::${params.assessmentId}::${params.importRowKey}::${params.attemptId || 'initial'}`;
}

export function buildExcelRecordId(params: {
  importBatchId: string;
  siswaId: string;
  assessmentId: string;
  importRowKey: string;
  attemptId?: string;
}): string {
  return `rec_xls_${hashIdentifier32(buildExcelRecordDedupKey(params))}`;
}

export function buildManualRecordDedupKey(params: {
  siswaId: string;
  assessmentId: string;
  attemptId: string;
}): string {
  return `manual::${params.siswaId}::${params.assessmentId}::${params.attemptId}`;
}

export function validateGradeAssessmentDefinition(
  assessment: GradeAssessmentDefinition,
  options?: { validTpIds?: ReadonlySet<string> }
): GradeValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const errorCodes: string[] = [];

  const pushErr = (code: string, msg: string) => {
    errorCodes.push(code);
    errors.push(msg);
  };

  if (!assessment || typeof assessment !== 'object') {
    pushErr('INVALID_ASSESSMENT', 'Definisi asesmen tidak valid.');
    return { valid: false, errors, warnings, errorCodes };
  }

  if (!assessment.id || !assessment.id.trim()) {
    pushErr('MISSING_ASSESSMENT_ID', 'ID asesmen wajib diisi.');
  }
  if (!assessment.title || !assessment.title.trim()) {
    pushErr('MISSING_ASSESSMENT_TITLE', 'Judul asesmen wajib diisi.');
  }
  if (
    typeof assessment.defaultMaxScore !== 'number' ||
    !Number.isFinite(assessment.defaultMaxScore) ||
    assessment.defaultMaxScore <= 0
  ) {
    pushErr(
      'INVALID_MAX_SCORE',
      `Skor maksimal default (${String(assessment.defaultMaxScore)}) tidak valid; harus bernilai lebih dari 0.`
    );
  }
  if (!Array.isArray(assessment.tpIds)) {
    pushErr('INVALID_TP_IDS', 'Daftar tpIds asesmen harus berupa array.');
  } else {
    for (const tpId of assessment.tpIds) {
      if (!tpId || !tpId.trim()) {
        pushErr('UNKNOWN_TP_ID', 'ID TP pada definisi asesmen tidak boleh kosong.');
        break;
      }
      if (options?.validTpIds && !options.validTpIds.has(tpId)) {
        pushErr('UNKNOWN_TP_ID', `TP ID "${tpId}" tidak terdaftar dalam master TP aktif.`);
      }
    }
  }

  if (containsEmbeddedBinaryPayload(assessment)) {
    pushErr(
      'BINARY_PAYLOAD_PROHIBITED',
      'Definisi asesmen tidak boleh menyimpan payload biner/file mentah.'
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    errorCodes,
  };
}

export function validateGradeRecapRecord(
  record: GradeRecapRecord,
  options?: {
    validSiswaIds?: ReadonlySet<string>;
    validAssessmentIds?: ReadonlySet<string>;
    validTpIds?: ReadonlySet<string>;
    expectedScopeKey?: string;
  }
): GradeValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const errorCodes: string[] = [];

  const pushErr = (code: string, msg: string) => {
    errorCodes.push(code);
    errors.push(msg);
  };

  if (!record || typeof record !== 'object') {
    pushErr('INVALID_RECORD', 'Catatan nilai tidak valid.');
    return { valid: false, errors, warnings, errorCodes };
  }

  if (!record.id || !record.id.trim()) {
    pushErr('MISSING_RECORD_ID', 'ID catatan nilai wajib diisi.');
  }
  if (!record.siswaId || !record.siswaId.trim()) {
    pushErr('MISSING_STUDENT_ID', 'siswaId wajib diisi.');
  } else if (options?.validSiswaIds && !options.validSiswaIds.has(record.siswaId)) {
    pushErr('UNKNOWN_STUDENT_ID', `siswaId "${record.siswaId}" tidak ditemukan di roster kelas.`);
  }

  if (!record.assessmentId || !record.assessmentId.trim()) {
    pushErr('MISSING_ASSESSMENT_ID', 'assessmentId wajib diisi.');
  } else if (
    options?.validAssessmentIds &&
    !options.validAssessmentIds.has(record.assessmentId)
  ) {
    pushErr(
      'UNKNOWN_ASSESSMENT_ID',
      `assessmentId "${record.assessmentId}" tidak terdaftar pada ledger.`
    );
  }

  if (!record.attemptId || !record.attemptId.trim()) {
    pushErr('MISSING_ATTEMPT_ID', 'attemptId wajib diisi.');
  }

  if (options?.expectedScopeKey && record.contextScopeKey !== options.expectedScopeKey) {
    pushErr(
      'SCOPE_MISMATCH',
      `Context scope "${record.contextScopeKey}" tidak cocok dengan ledger "${options.expectedScopeKey}".`
    );
  }

  if (
    typeof record.maxScore !== 'number' ||
    !Number.isFinite(record.maxScore) ||
    record.maxScore <= 0
  ) {
    pushErr(
      'INVALID_MAX_SCORE',
      `maxScore (${String(record.maxScore)}) harus berupa angka > 0.`
    );
  }

  if (!VALID_SCORE_STATUSES.has(record.scoreStatus)) {
    pushErr('INVALID_SCORE_STATUS', `scoreStatus "${String(record.scoreStatus)}" tidak dikenal.`);
  } else if (record.scoreStatus === 'scored') {
    if (typeof record.rawScore !== 'number' || !Number.isFinite(record.rawScore)) {
      pushErr('MISSING_RAW_SCORE', 'Catatan berstatus scored wajib memiliki rawScore numerik.');
    } else {
      if (record.rawScore < 0) {
        pushErr('NEGATIVE_SCORE', `rawScore (${record.rawScore}) tidak boleh negatif.`);
      }
      if (
        typeof record.maxScore === 'number' &&
        Number.isFinite(record.maxScore) &&
        record.maxScore > 0 &&
        record.rawScore > record.maxScore
      ) {
        pushErr(
          'SCORE_EXCEEDS_MAX',
          `rawScore (${record.rawScore}) melebihi maxScore (${record.maxScore}).`
        );
      }
    }
  } else {
    if (record.rawScore !== null) {
      pushErr(
        'NON_SCORED_MUST_HAVE_NULL_SCORE',
        `Status "${record.scoreStatus}" wajib menyimpan rawScore = null (bukan ${String(record.rawScore)}). Nilai kosong/absen tidak boleh berubah menjadi 0.`
      );
    }
  }

  if (!Array.isArray(record.tpIds)) {
    pushErr('INVALID_TP_IDS', 'tpIds harus berupa array.');
  } else {
    for (const tpId of record.tpIds) {
      if (!tpId || !tpId.trim()) {
        pushErr('UNKNOWN_TP_ID', 'tpIds tidak boleh mengandung string kosong.');
        break;
      }
      if (options?.validTpIds && !options.validTpIds.has(tpId)) {
        pushErr('UNKNOWN_TP_ID', `tpId "${tpId}" tidak dikenal pada konteks kelas ini.`);
      }
    }
  }

  if (record.sourceType === 'internal_auto') {
    if (
      !record.sourceRef ||
      !VERIFIED_AUTO_SOURCE_MODULES.has(record.sourceRef.module as VerifiedAutoSourceModule)
    ) {
      pushErr(
        'UNVERIFIED_AUTO_SOURCE',
        `Modul sumber otomatis "${String(record.sourceRef?.module)}" tidak terverifikasi.`
      );
    }
    if (!record.sourceRef?.sourceRecordId || !record.sourceRef.sourceRecordId.trim()) {
      pushErr('MISSING_SOURCE_RECORD_ID', 'Catatan internal_auto wajib memiliki sourceRecordId.');
    }
  } else if (record.sourceType === 'excel_import') {
    if (
      !record.importBatchId ||
      !record.importBatchId.trim() ||
      !record.importRowKey ||
      !record.importRowKey.trim()
    ) {
      pushErr(
        'MISSING_IMPORT_PROVENANCE',
        'Catatan excel_import wajib memiliki importBatchId dan importRowKey untuk jejak & deduplikasi.'
      );
    }
  } else if (record.sourceType !== 'manual') {
    pushErr('INVALID_SOURCE_TYPE', `sourceType "${String(record.sourceType)}" tidak dikenal.`);
  }

  if (containsEmbeddedBinaryPayload(record)) {
    pushErr(
      'BINARY_PAYLOAD_PROHIBITED',
      'Catatan nilai tidak boleh menyimpan file biner atau blob base64.'
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    errorCodes,
  };
}

export function upsertGradeAssessment(
  ledger: GradeRecapLedgerV2,
  assessment: GradeAssessmentDefinition,
  options?: { validTpIds?: ReadonlySet<string>; nowIso?: string }
): { ok: boolean; ledger: GradeRecapLedgerV2; validation: GradeValidationResult } {
  const validation = validateGradeAssessmentDefinition(assessment, {
    validTpIds: options?.validTpIds,
  });
  if (!validation.valid) {
    return { ok: false, ledger, validation };
  }

  const nowIso = options?.nowIso || new Date().toISOString();
  const idx = ledger.assessments.findIndex((a) => a.id === assessment.id);
  const nextAssessments = [...ledger.assessments];
  if (idx >= 0) {
    if (canonicalStringifyForCompare(nextAssessments[idx]) === canonicalStringifyForCompare(assessment)) {
      return { ok: true, ledger, validation };
    }
    nextAssessments[idx] = assessment;
  } else {
    nextAssessments.push(assessment);
  }

  return {
    ok: true,
    validation,
    ledger: {
      ...ledger,
      assessments: nextAssessments,
      updatedAt: nowIso,
    },
  };
}

export function recordGradeImportBatch(
  ledger: GradeRecapLedgerV2,
  batch: GradeImportBatchRecord,
  options?: { nowIso?: string; actor?: string; deviceId?: string }
): { ok: boolean; code?: string; message: string; ledger: GradeRecapLedgerV2 } {
  if (!batch || !batch.id || !batch.id.trim() || !batch.fileName || !batch.fileName.trim()) {
    return {
      ok: false,
      code: 'INVALID_IMPORT_BATCH',
      message: 'Metadata batch impor harus memiliki id dan fileName.',
      ledger,
    };
  }
  if (batch.contextScopeKey !== ledger.context.scopeKey) {
    return {
      ok: false,
      code: 'SCOPE_MISMATCH',
      message: 'Context scope batch impor tidak sesuai dengan ledger aktif.',
      ledger,
    };
  }
  if (containsEmbeddedBinaryPayload(batch)) {
    return {
      ok: false,
      code: 'BINARY_PAYLOAD_PROHIBITED',
      message: 'Batch impor tidak boleh menyimpan file Excel biner mentah; simpan hanya ringkasan metadata.',
      ledger,
    };
  }

  const nowIso = options?.nowIso || batch.importedAt || new Date().toISOString();
  const idx = ledger.importBatches.findIndex((b) => b.id === batch.id);
  const nextBatches = [...ledger.importBatches];
  if (idx >= 0) {
    if (canonicalStringifyForCompare(nextBatches[idx]) === canonicalStringifyForCompare(batch)) {
      return {
        ok: true,
        message: `Batch impor "${batch.fileName}" sudah tercatat (idempoten).`,
        ledger,
      };
    }
    nextBatches[idx] = batch;
  } else {
    nextBatches.push(batch);
  }

  const nextAudit = appendAuditEvent(ledger.auditTrail, {
    at: nowIso,
    action: 'import_batch_recorded',
    importBatchId: batch.id,
    sourceType: 'excel_import',
    actor: options?.actor || batch.importedBy,
    deviceId: options?.deviceId || batch.deviceId,
    summary: `Batch impor "${batch.fileName}" dicatat (${batch.acceptedRows}/${batch.totalRows} baris diterima).`,
  });

  return {
    ok: true,
    message: `Batch impor "${batch.fileName}" tersimpan.`,
    ledger: {
      ...ledger,
      importBatches: nextBatches,
      auditTrail: nextAudit,
      updatedAt: nowIso,
    },
  };
}

export function resolveGradeRecordGranularity(
  record: Pick<GradeRecapRecord, 'recordGranularity' | 'attemptRole' | 'sourceType' | 'sourceRef'>
): GradeRecordGranularity {
  if (record.recordGranularity) return record.recordGranularity;
  if (
    record.attemptRole === 'reassessment' ||
    record.sourceRef?.module === 'kelas_harian_remedial'
  ) {
    return 'reassessment';
  }
  if (
    record.sourceType === 'internal_auto' &&
    (record.sourceRef?.module === 'kelas_harian_formatif' ||
      record.sourceRef?.module === 'kelas_harian_sumatif')
  ) {
    return 'legacy_summary';
  }
  if (record.sourceType === 'internal_auto' && record.sourceRef?.module === 'kelas_harian_bukti') {
    return 'evidence_item';
  }
  return 'assessment_record';
}

function buildSourceConflictDetails(
  existing: GradeRecapRecord,
  incoming: GradeRecapRecord
): GradeSourceConflictDetails {
  return {
    existingRecordId: existing.id,
    existingSourceType: existing.sourceType,
    incomingSourceType: incoming.sourceType,
    siswaId: incoming.siswaId,
    contextScopeKey: incoming.contextScopeKey,
    assessmentId: incoming.assessmentId,
    attemptId: incoming.attemptId,
    tpIds: [...incoming.tpIds],
  };
}

function findMatchingRecordIndex(
  records: GradeRecapRecord[],
  incoming: GradeRecapRecord
): number {
  const byId = records.findIndex((r) => r.id === incoming.id);
  if (byId >= 0) return byId;

  if (
    incoming.sourceType === 'excel_import' &&
    incoming.importBatchId &&
    incoming.importRowKey
  ) {
    const byExcelKey = records.findIndex(
      (r) =>
        r.sourceType === 'excel_import' &&
        r.contextScopeKey === incoming.contextScopeKey &&
        r.importBatchId === incoming.importBatchId &&
        r.siswaId === incoming.siswaId &&
        r.assessmentId === incoming.assessmentId &&
        r.importRowKey === incoming.importRowKey &&
        r.attemptId === incoming.attemptId
    );
    if (byExcelKey >= 0) return byExcelKey;
  }

  // Slot konflik logis: konteks akademik + siswa + asesmen + attempt/bukti
  const byAttemptSlot = records.findIndex(
    (r) =>
      r.contextScopeKey === incoming.contextScopeKey &&
      r.siswaId === incoming.siswaId &&
      r.assessmentId === incoming.assessmentId &&
      r.attemptId === incoming.attemptId
  );
  if (byAttemptSlot >= 0) return byAttemptSlot;

  // Perlindungan nilai otomatis terverifikasi: jangan biarkan entri initial non-otomatis menimpa entri initial internal_auto
  if (incoming.attemptRole === 'initial' && incoming.sourceType !== 'internal_auto') {
    const protectedAutoIdx = records.findIndex(
      (r) =>
        r.contextScopeKey === incoming.contextScopeKey &&
        r.siswaId === incoming.siswaId &&
        r.assessmentId === incoming.assessmentId &&
        r.attemptRole === 'initial' &&
        r.sourceType === 'internal_auto'
    );
    if (protectedAutoIdx >= 0) return protectedAutoIdx;
  }

  return -1;
}

export function upsertGradeRecapRecord(
  ledger: GradeRecapLedgerV2,
  record: GradeRecapRecord,
  options?: {
    kelasHarian?: KelasHarianData | null;
    validSiswaIds?: ReadonlySet<string>;
    validAssessmentIds?: ReadonlySet<string>;
    validTpIds?: ReadonlySet<string>;
    actor?: string;
    deviceId?: string;
    nowIso?: string;
  }
): GradeLedgerMutationResult {
  const nowIso = options?.nowIso || new Date().toISOString();
  const normalizedIncoming: GradeRecapRecord = {
    ...record,
    recordGranularity: resolveGradeRecordGranularity(record),
  };
  const validAssessmentIds =
    options?.validAssessmentIds || new Set(ledger.assessments.map((a) => a.id));

  let validSiswaIds = options?.validSiswaIds;
  if (!validSiswaIds && options?.kelasHarian) {
    const ids = new Set<string>();
    (options.kelasHarian.daftarSiswa || []).forEach((s) => ids.add(s.id));
    (options.kelasHarian.archivedSiswa || []).forEach((s) => ids.add(s.id));
    validSiswaIds = ids;
  }

  const validation = validateGradeRecapRecord(normalizedIncoming, {
    validSiswaIds,
    validAssessmentIds,
    validTpIds: options?.validTpIds,
    expectedScopeKey: ledger.context.scopeKey,
  });

  if (!validation.valid) {
    return {
      ok: false,
      action: 'rejected',
      code: validation.errorCodes[0] || 'VALIDATION_ERROR',
      message: validation.errors[0] || 'Data catatan nilai tidak valid.',
      ledger,
      errors: validation.errors,
    };
  }

  const existingIdx = findMatchingRecordIndex(ledger.records, normalizedIncoming);
  const existingRecord = existingIdx >= 0 ? ledger.records[existingIdx] : undefined;

  if (options?.kelasHarian) {
    const nilaiItem = (options.kelasHarian.daftarNilai || []).find(
      (n) => n.siswaId === normalizedIncoming.siswaId
    );
    if (isNilaiItemFinalized(nilaiItem)) {
      const actionType =
        normalizedIncoming.sourceType === 'excel_import'
          ? 'ledger_excel_import'
          : normalizedIncoming.sourceType === 'internal_auto'
          ? 'ledger_sync_auto'
          : 'ledger_upsert_record';
      const isReassessment =
        normalizedIncoming.attemptRole === 'reassessment' &&
        (!existingRecord || existingRecord.attemptRole === 'reassessment');
      const guard = checkScoreMutationAllowed(nilaiItem, actionType, {
        isNonDestructiveReassessment: isReassessment,
      });
      if (!guard.allowed) {
        const nextAudit = appendAuditEvent(ledger.auditTrail, {
          at: nowIso,
          action: 'mutation_blocked_finalized',
          recordId: normalizedIncoming.id,
          siswaId: normalizedIncoming.siswaId,
          assessmentId: normalizedIncoming.assessmentId,
          sourceType: normalizedIncoming.sourceType,
          importBatchId: normalizedIncoming.importBatchId,
          actor: options?.actor,
          deviceId: options?.deviceId,
          summary:
            guard.reason ||
            `Mutasi ledger ditolak karena rapor siswa ${normalizedIncoming.siswaId} berstatus Final.`,
        });
        return {
          ok: false,
          action: 'rejected',
          code: 'FINALIZED_SCORE_LOCKED',
          message:
            guard.reason ||
            'Nilai siswa berstatus Final dan terkunci; tidak dapat diubah melalui ledger.',
          ledger: { ...ledger, auditTrail: nextAudit },
        };
      }
    }
  }

  if (existingRecord) {
    if (existingRecord.sourceType === 'internal_auto' && normalizedIncoming.sourceType !== 'internal_auto') {
      return {
        ok: false,
        action: 'rejected',
        code: 'PROTECTED_AUTO_SCORE_CONFLICT',
        conflictingRecordId: existingRecord.id,
        conflictDetails: buildSourceConflictDetails(existingRecord, normalizedIncoming),
        message: `Nilai otomatis terverifikasi (${existingRecord.sourceRef.module}) pada asesmen ${normalizedIncoming.assessmentId} dilindungi dan tidak dapat ditimpa oleh ${normalizedIncoming.sourceType}.`,
        ledger,
      };
    }

    if (existingRecord.sourceType !== normalizedIncoming.sourceType) {
      return {
        ok: false,
        action: 'rejected',
        code: 'SOURCE_RECORD_CONFLICT',
        conflictingRecordId: existingRecord.id,
        conflictDetails: buildSourceConflictDetails(existingRecord, normalizedIncoming),
        message: `Konflik sumber nilai pada slot (${normalizedIncoming.siswaId}, ${normalizedIncoming.assessmentId}, ${normalizedIncoming.attemptId}): catatan ${existingRecord.sourceType} (${existingRecord.id}) tidak dapat ditimpa diam-diam oleh ${normalizedIncoming.sourceType}.`,
        ledger,
      };
    }

    const existingComparable = {
      ...existingRecord,
      recordGranularity: resolveGradeRecordGranularity(existingRecord),
      id: normalizedIncoming.id,
    };
    if (canonicalStringifyForCompare(existingComparable) === canonicalStringifyForCompare(normalizedIncoming)) {
      return {
        ok: true,
        action: 'unchanged',
        message: 'Catatan nilai tidak berubah (idempoten).',
        ledger,
        record: existingRecord,
      };
    }

    const updatedRecord: GradeRecapRecord = {
      ...normalizedIncoming,
      id: existingRecord.id,
      createdAt: existingRecord.createdAt || normalizedIncoming.createdAt,
      updatedAt: normalizedIncoming.updatedAt || nowIso,
    };
    const nextRecords = [...ledger.records];
    nextRecords[existingIdx] = updatedRecord;
    const auditAction: GradeLedgerAuditAction =
      normalizedIncoming.sourceType === 'internal_auto' ? 'auto_synced' : 'record_updated';
    const nextAudit = appendAuditEvent(ledger.auditTrail, {
      at: nowIso,
      action: auditAction,
      recordId: updatedRecord.id,
      siswaId: updatedRecord.siswaId,
      assessmentId: updatedRecord.assessmentId,
      sourceType: updatedRecord.sourceType,
      importBatchId: updatedRecord.importBatchId,
      actor: options?.actor || updatedRecord.updatedBy,
      deviceId: options?.deviceId || updatedRecord.deviceId,
      summary: `Catatan nilai ${updatedRecord.id} (${updatedRecord.sourceType}) diperbarui.`,
    });

    return {
      ok: true,
      action: 'updated',
      message: 'Catatan nilai diperbarui.',
      ledger: {
        ...ledger,
        records: nextRecords,
        auditTrail: nextAudit,
        updatedAt: nowIso,
      },
      record: updatedRecord,
    };
  }

  const nextRecords = [...ledger.records, normalizedIncoming];
  const auditAction: GradeLedgerAuditAction =
    normalizedIncoming.sourceType === 'internal_auto' ? 'auto_synced' : 'record_created';
  const nextAudit = appendAuditEvent(ledger.auditTrail, {
    at: nowIso,
    action: auditAction,
    recordId: normalizedIncoming.id,
    siswaId: normalizedIncoming.siswaId,
    assessmentId: normalizedIncoming.assessmentId,
    sourceType: normalizedIncoming.sourceType,
    importBatchId: normalizedIncoming.importBatchId,
    actor: options?.actor || normalizedIncoming.createdBy,
    deviceId: options?.deviceId || normalizedIncoming.deviceId,
    summary: `Catatan nilai ${normalizedIncoming.id} (${normalizedIncoming.sourceType}) ditambahkan.`,
  });

  return {
    ok: true,
    action: 'created',
    message: 'Catatan nilai baru ditambahkan.',
    ledger: {
      ...ledger,
      records: nextRecords,
      auditTrail: nextAudit,
      updatedAt: nowIso,
    },
    record: normalizedIncoming,
  };
}

export function deleteGradeRecapRecord(
  ledger: GradeRecapLedgerV2,
  recordId: string,
  options?: {
    kelasHarian?: KelasHarianData | null;
    allowDeleteInternalAuto?: boolean;
    actor?: string;
    deviceId?: string;
    nowIso?: string;
  }
): GradeLedgerMutationResult {
  const nowIso = options?.nowIso || new Date().toISOString();
  const idx = ledger.records.findIndex((r) => r.id === recordId);
  if (idx < 0) {
    return {
      ok: false,
      action: 'rejected',
      code: 'RECORD_NOT_FOUND',
      message: `Catatan nilai (${recordId}) tidak ditemukan.`,
      ledger,
    };
  }

  const target = ledger.records[idx];
  if (options?.kelasHarian) {
    const nilaiItem = (options.kelasHarian.daftarNilai || []).find(
      (n) => n.siswaId === target.siswaId
    );
    const guard = checkScoreMutationAllowed(nilaiItem, 'ledger_delete_record');
    if (!guard.allowed) {
      return {
        ok: false,
        action: 'rejected',
        code: 'FINALIZED_SCORE_LOCKED',
        message:
          guard.reason ||
          'Nilai siswa berstatus Final dan terkunci; catatan tidak dapat dihapus.',
        ledger,
      };
    }
  }

  if (target.sourceType === 'internal_auto' && !options?.allowDeleteInternalAuto) {
    return {
      ok: false,
      action: 'rejected',
      code: 'PROTECTED_AUTO_SCORE_CONFLICT',
      conflictingRecordId: target.id,
      message:
        'Catatan otomatis terverifikasi tidak dapat dihapus langsung dari ledger kecuali melalui sinkronisasi modul sumber.',
      ledger,
    };
  }

  const nextRecords = ledger.records.filter((r) => r.id !== recordId);
  const nextAudit = appendAuditEvent(ledger.auditTrail, {
    at: nowIso,
    action: 'record_deleted',
    recordId: target.id,
    siswaId: target.siswaId,
    assessmentId: target.assessmentId,
    sourceType: target.sourceType,
    actor: options?.actor,
    deviceId: options?.deviceId,
    summary: `Catatan nilai ${target.id} dihapus.`,
  });

  return {
    ok: true,
    action: 'deleted',
    message: 'Catatan nilai dihapus dari ledger.',
    ledger: {
      ...ledger,
      records: nextRecords,
      auditTrail: nextAudit,
      updatedAt: nowIso,
    },
    record: target,
  };
}

export interface LegacySyncSummary {
  ledger: GradeRecapLedgerV2;
  skippedSimulated: boolean;
  createdCount: number;
  updatedCount: number;
  removedStaleAutoCount: number;
  unchangedCount: number;
  acceptedCount: number;
  rejectedCount: number;
  rejectedRecords: LegacySyncRejectedItem[];
  validationErrors: string[];
  warnings: LegacySyncWarning[];
  hasValidationErrors: boolean;
}

function resolveAutoSyncTimestamp(
  ledger: GradeRecapLedgerV2,
  kelasHarian: KelasHarianData,
  explicitNowIso?: string
): string {
  if (explicitNowIso) return explicitNowIso;
  if (ledger.lastLegacySyncAt) return ledger.lastLegacySyncAt;
  if (kelasHarian.verifiedActualAt) return kelasHarian.verifiedActualAt;
  return ledger.updatedAt || ledger.createdAt || new Date().toISOString();
}

interface StagedValidEvidence {
  ev: BuktiAsesmenSubTP;
  evId: string;
  tpId: string;
  evAssessmentId: string;
  evMax: number;
  hasNumScore: boolean;
  rawScore: number | null;
  module: VerifiedAutoSourceModule;
  recordGranularity: GradeRecordGranularity;
  attemptRole: 'initial' | 'reassessment';
  attemptId: string;
  recordId: string;
  origEvId?: string;
  existingPrev?: GradeRecapRecord;
}

export function syncLegacyKelasHarianToLedger(
  ledger: GradeRecapLedgerV2,
  kelasHarian: KelasHarianData,
  tpList: CustomTPItem[],
  options?: {
    includeSimulated?: boolean;
    actor?: string;
    deviceId?: string;
    nowIso?: string;
  }
): LegacySyncSummary {
  if (isKelasHarianSimulated(kelasHarian) && !options?.includeSimulated) {
    return {
      ledger,
      skippedSimulated: true,
      createdCount: 0,
      updatedCount: 0,
      removedStaleAutoCount: 0,
      unchangedCount: 0,
      acceptedCount: 0,
      rejectedCount: 0,
      rejectedRecords: [],
      validationErrors: [],
      warnings: [],
      hasValidationErrors: false,
    };
  }

  const safeTpList = Array.isArray(tpList) ? tpList : [];
  const stamp = resolveAutoSyncTimestamp(ledger, kelasHarian, options?.nowIso);
  const scopeKey = ledger.context.scopeKey;

  // Bangun roster sah HANYA dari daftarSiswa + archivedSiswa (dilarang mengambil dari daftarNilai sendiri)
  const validSiswaIds = new Set<string>();
  (kelasHarian.daftarSiswa || []).forEach((s) => {
    if (s?.id && s.id.trim()) validSiswaIds.add(s.id.trim());
  });
  (kelasHarian.archivedSiswa || []).forEach((s) => {
    if (s?.id && s.id.trim()) validSiswaIds.add(s.id.trim());
  });

  // Bangun peta TP resmi semata-mata dari master tpList
  const validTpIds = new Set<string>();
  const tpByIdOrKode = new Map<string, CustomTPItem>();
  safeTpList.forEach((tp) => {
    const canonicalId = (tp.id || tp.kode || '').trim();
    if (canonicalId) validTpIds.add(canonicalId);
    if (tp.id && tp.id.trim()) tpByIdOrKode.set(tp.id.trim(), tp);
    if (tp.kode && tp.kode.trim()) tpByIdOrKode.set(tp.kode.trim(), tp);
  });
  const activeTpValidatorSet = safeTpList.length > 0 ? validTpIds : undefined;

  const desiredAssessments = new Map<string, GradeAssessmentDefinition>(
    ledger.assessments.map((a) => [a.id, a])
  );

  const registerAssessmentIfChanged = (candidate: GradeAssessmentDefinition) => {
    const existingA = desiredAssessments.get(candidate.id);
    if (existingA && canonicalStringifyForCompare(existingA) === canonicalStringifyForCompare(candidate)) {
      return;
    }
    desiredAssessments.set(candidate.id, candidate);
  };

  safeTpList.forEach((tp) => {
    const tpId = (tp.id || tp.kode || '').trim();
    const fmtKey = getPrimaryFormatifKey(tp);
    const assessmentId = `assess_legacy_fmt_${hashIdentifier32(fmtKey)}`;
    const existingA = desiredAssessments.get(assessmentId);
    registerAssessmentIfChanged({
      id: assessmentId,
      title: `Formatif ${tp.kode}${tp.materiPokok ? ` — ${tp.materiPokok}` : ''}`,
      category: 'formatif',
      tpIds: tpId ? [tpId] : [],
      defaultMaxScore: 100,
      originType: 'legacy_projected',
      createdAt: existingA?.createdAt || stamp,
      updatedAt: existingA?.updatedAt || stamp,
    });
  });

  const registerFixedSumatifAssessment = (
    id: string,
    title: string,
    category: 'sts' | 'sas' | 'praktik'
  ) => {
    const existingA = desiredAssessments.get(id);
    registerAssessmentIfChanged({
      id,
      title,
      category,
      tpIds: [],
      defaultMaxScore: 100,
      originType: 'legacy_projected',
      createdAt: existingA?.createdAt || stamp,
      updatedAt: existingA?.updatedAt || stamp,
    });
  };

  registerFixedSumatifAssessment('assess_legacy_sts', 'Sumatif Tengah Semester (STS)', 'sts');
  registerFixedSumatifAssessment('assess_legacy_sas', 'Sumatif Akhir Semester (SAS)', 'sas');
  registerFixedSumatifAssessment('assess_legacy_praktik', 'Nilai Praktik', 'praktik');

  const projectedAutoRecords = new Map<string, GradeRecapRecord>();
  const existingRecordsById = new Map<string, GradeRecapRecord>(
    ledger.records.map((r) => [r.id, r])
  );
  const existingRecordByStudentAndEvidence = new Map<string, GradeRecapRecord>();
  ledger.records.forEach((r) => {
    if (r.evidenceId) {
      existingRecordByStudentAndEvidence.set(`${r.siswaId}::${r.evidenceId}`, r);
    }
  });

  const rejectedRecords: LegacySyncRejectedItem[] = [];
  const validationErrors: string[] = [];
  const warnings: LegacySyncWarning[] = [];
  const rejectedRecordIds = new Set<string>();
  const rejectedEvidenceKeys = new Set<string>();

  const recordRejection = (item: LegacySyncRejectedItem) => {
    rejectedRecords.push(item);
    item.errors.forEach((msg) => validationErrors.push(msg));
    if (item.recordId) rejectedRecordIds.add(item.recordId);
  };

  const upsertProjected = (
    candidate: Omit<GradeRecapRecord, 'createdAt' | 'updatedAt'>,
    priorRecord?: GradeRecapRecord
  ) => {
    const existing = existingRecordsById.get(candidate.id);
    const fullRecord: GradeRecapRecord = {
      ...candidate,
      createdAt: existing?.createdAt || priorRecord?.createdAt || stamp,
      updatedAt: existing?.updatedAt || priorRecord?.updatedAt || stamp,
    };
    const comparableExisting = existing
      ? { ...existing, recordGranularity: resolveGradeRecordGranularity(existing) }
      : undefined;
    if (
      existing &&
      canonicalStringifyForCompare(comparableExisting) === canonicalStringifyForCompare(fullRecord)
    ) {
      projectedAutoRecords.set(fullRecord.id, existing);
    } else {
      projectedAutoRecords.set(fullRecord.id, fullRecord);
    }
  };

  const candidateValidAssessmentIds = new Set<string>(desiredAssessments.keys());

  for (const nilai of kelasHarian.daftarNilai || []) {
    const rawSiswaId = typeof nilai.siswaId === 'string' ? nilai.siswaId.trim() : '';

    // 1. Nilai formatif per TP (tanpa clamping diam-diam)
    for (const tp of safeTpList) {
      const idVal = tp.id ? nilai.nilaiFormatif?.[tp.id] : undefined;
      const kodeVal = tp.kode ? nilai.nilaiFormatif?.[tp.kode] : undefined;
      const rawScore = idVal !== undefined ? idVal : kodeVal;
      if (rawScore === null || rawScore === undefined) continue;

      const tpId = (tp.id || tp.kode || '').trim();
      const fmtKey = getPrimaryFormatifKey(tp);
      const assessmentId = `assess_legacy_fmt_${hashIdentifier32(fmtKey)}`;
      const recordId = buildAutoRecordId({
        module: 'kelas_harian_formatif',
        siswaId: rawSiswaId,
        assessmentId,
        attemptId: 'initial',
        sourceEntityId: fmtKey,
      });

      const candidate: GradeRecapRecord = {
        id: recordId,
        siswaId: rawSiswaId,
        contextScopeKey: scopeKey,
        assessmentId,
        assessmentTitle: `Formatif ${tp.kode}`,
        recordGranularity: 'legacy_summary',
        attemptId: 'initial',
        attemptRole: 'initial',
        attemptNumber: 1,
        rawScore: rawScore as number,
        maxScore: 100,
        tpIds: tpId ? [tpId] : [],
        sourceType: 'internal_auto',
        sourceRef: {
          module: 'kelas_harian_formatif',
          sourceRecordId: `${rawSiswaId}::fmt::${fmtKey}`,
          sourceEntityId: fmtKey,
          syncedAt: stamp,
        },
        scoreStatus: 'scored',
        createdAt: stamp,
        updatedAt: stamp,
        createdBy: options?.actor,
        updatedBy: options?.actor,
        deviceId: options?.deviceId,
      };

      const check = validateGradeRecapRecord(candidate, {
        validSiswaIds,
        validAssessmentIds: candidateValidAssessmentIds,
        validTpIds: activeTpValidatorSet,
        expectedScopeKey: scopeKey,
      });
      if (!check.valid) {
        recordRejection({
          siswaId: rawSiswaId,
          sourceModule: 'kelas_harian_formatif',
          sourceRecordId: candidate.sourceRef.sourceRecordId,
          assessmentId,
          recordId,
          errorCodes: check.errorCodes,
          errors: check.errors,
        });
        continue;
      }

      upsertProjected({
        ...candidate,
        createdBy: options?.actor,
        updatedBy: options?.actor,
        deviceId: options?.deviceId,
      });
    }

    // Tolak entri nilaiFormatif yang merujuk TP tak dikenal di master TP
    if (safeTpList.length > 0 && nilai.nilaiFormatif && typeof nilai.nilaiFormatif === 'object') {
      for (const [rawKey, rawVal] of Object.entries(nilai.nilaiFormatif)) {
        if (rawVal === null || rawVal === undefined) continue;
        if (tpByIdOrKode.has(rawKey.trim())) continue;
        const ghostAssessmentId = `assess_legacy_fmt_${hashIdentifier32(rawKey)}`;
        const ghostRecordId = buildAutoRecordId({
          module: 'kelas_harian_formatif',
          siswaId: rawSiswaId,
          assessmentId: ghostAssessmentId,
          attemptId: 'initial',
          sourceEntityId: rawKey,
        });
        const badCandidate: GradeRecapRecord = {
          id: ghostRecordId,
          siswaId: rawSiswaId,
          contextScopeKey: scopeKey,
          assessmentId: ghostAssessmentId,
          recordGranularity: 'legacy_summary',
          attemptId: 'initial',
          attemptRole: 'initial',
          attemptNumber: 1,
          rawScore: rawVal as number,
          maxScore: 100,
          tpIds: [rawKey],
          sourceType: 'internal_auto',
          sourceRef: {
            module: 'kelas_harian_formatif',
            sourceRecordId: `${rawSiswaId}::fmt::${rawKey}`,
            sourceEntityId: rawKey,
          },
          scoreStatus: 'scored',
          createdAt: stamp,
          updatedAt: stamp,
        };
        const check = validateGradeRecapRecord(badCandidate, {
          validSiswaIds,
          validTpIds,
          expectedScopeKey: scopeKey,
        });
        recordRejection({
          siswaId: rawSiswaId,
          sourceModule: 'kelas_harian_formatif',
          sourceRecordId: badCandidate.sourceRef.sourceRecordId,
          assessmentId: ghostAssessmentId,
          recordId: ghostRecordId,
          errorCodes: check.errorCodes.length > 0 ? check.errorCodes : ['UNKNOWN_TP_ID'],
          errors:
            check.errors.length > 0
              ? check.errors
              : [`Kunci TP "${rawKey}" pada nilaiFormatif tidak ditemukan di daftar TP aktif.`],
        });
      }
    }

    // 2. STS / SAS / Praktik (tanpa clamping diam-diam)
    const sumatifPairs: Array<{
      id: string;
      title: string;
      val: number | null | undefined;
      tag: string;
    }> = [
      { id: 'assess_legacy_sts', title: 'STS', val: nilai.nilaiSTS, tag: 'sts' },
      { id: 'assess_legacy_sas', title: 'SAS', val: nilai.nilaiSAS, tag: 'sas' },
      { id: 'assess_legacy_praktik', title: 'Praktik', val: nilai.nilaiPraktik, tag: 'praktik' },
    ];
    for (const item of sumatifPairs) {
      if (item.val === null || item.val === undefined) continue;
      const recordId = buildAutoRecordId({
        module: 'kelas_harian_sumatif',
        siswaId: rawSiswaId,
        assessmentId: item.id,
        attemptId: 'initial',
        sourceEntityId: item.tag,
      });
      const candidate: GradeRecapRecord = {
        id: recordId,
        siswaId: rawSiswaId,
        contextScopeKey: scopeKey,
        assessmentId: item.id,
        assessmentTitle: item.title,
        recordGranularity: 'legacy_summary',
        attemptId: 'initial',
        attemptRole: 'initial',
        attemptNumber: 1,
        rawScore: item.val as number,
        maxScore: 100,
        tpIds: [],
        sourceType: 'internal_auto',
        sourceRef: {
          module: 'kelas_harian_sumatif',
          sourceRecordId: `${rawSiswaId}::sum::${item.tag}`,
          sourceEntityId: item.tag,
          syncedAt: stamp,
        },
        scoreStatus: 'scored',
        createdAt: stamp,
        updatedAt: stamp,
        createdBy: options?.actor,
        updatedBy: options?.actor,
        deviceId: options?.deviceId,
      };
      const check = validateGradeRecapRecord(candidate, {
        validSiswaIds,
        validAssessmentIds: candidateValidAssessmentIds,
        expectedScopeKey: scopeKey,
      });
      if (!check.valid) {
        recordRejection({
          siswaId: rawSiswaId,
          sourceModule: 'kelas_harian_sumatif',
          sourceRecordId: candidate.sourceRef.sourceRecordId,
          assessmentId: item.id,
          recordId,
          errorCodes: check.errorCodes,
          errors: check.errors,
        });
        continue;
      }

      upsertProjected({
        ...candidate,
        createdBy: options?.actor,
        updatedBy: options?.actor,
        deviceId: options?.deviceId,
      });
    }

    // 3. Bukti asesmen Sub-TP / Reassessment (Two-Pass Validation + Deterministic Linkage + Stable Attempt Numbering)
    const evidences: BuktiAsesmenSubTP[] = Array.isArray(nilai.buktiAsesmenSubTP)
      ? nilai.buktiAsesmenSubTP
      : [];

    const stagedEvidences: StagedValidEvidence[] = [];
    const stagedByEvId = new Map<string, StagedValidEvidence>();

    // Pass 1: Validasi ketat setiap bukti & kumpulkan peta bukti asal
    for (const ev of evidences) {
      const evId = typeof ev?.id === 'string' ? ev.id.trim() : '';
      const rawTpId = typeof ev?.tpId === 'string' ? ev.tpId.trim() : '';
      const rawTpKode = typeof ev?.tpKode === 'string' ? ev.tpKode.trim() : '';
      const tpLookupKey = rawTpId || rawTpKode;
      const resolvedTp = tpLookupKey ? tpByIdOrKode.get(tpLookupKey) : undefined;
      const tpId = resolvedTp ? (resolvedTp.id || resolvedTp.kode || '').trim() : tpLookupKey;

      const isReassessment = ev?.peranBukti === 'reassessment';
      const module: VerifiedAutoSourceModule = isReassessment
        ? 'kelas_harian_remedial'
        : 'kelas_harian_bukti';
      const recordGranularity: GradeRecordGranularity = isReassessment
        ? 'reassessment'
        : 'evidence_item';
      const evAssessmentId = `assess_legacy_ev_${hashIdentifier32(`${tpId || '__missing_tp__'}::${ev?.jenisBukti || 'unknown'}`)}`;
      const attemptId = evId ? (isReassessment ? `reassess_${evId}` : `ev_${evId}`) : '';
      const recordId = buildAutoRecordId({
        module,
        siswaId: rawSiswaId,
        assessmentId: evAssessmentId,
        attemptId: attemptId || 'missing',
        sourceEntityId: evId || 'missing',
      });

      const evMaxRaw = ev?.skalaSkor === undefined ? 100 : ev.skalaSkor;
      const hasScoreInput = ev?.skor !== null && ev?.skor !== undefined;
      const rawScore = hasScoreInput ? (ev.skor as number) : null;
      const tempAssessmentSet = new Set(candidateValidAssessmentIds);
      tempAssessmentSet.add(evAssessmentId);

      const preCandidate: GradeRecapRecord = {
        id: recordId,
        siswaId: rawSiswaId,
        contextScopeKey: scopeKey,
        assessmentId: evAssessmentId,
        assessmentTitle: `Bukti ${ev?.tpKode || tpId || 'TP'} — ${ev?.indikatorYangDiamati || ev?.jenisBukti || ''}`,
        recordGranularity,
        attemptId,
        attemptRole: isReassessment ? 'reassessment' : 'initial',
        attemptNumber: 1,
        evidenceId: evId || undefined,
        rawScore,
        maxScore: evMaxRaw as number,
        tpIds: tpId ? [tpId] : [],
        subTpIds: ev?.subTpId ? [ev.subTpId] : undefined,
        sourceType: 'internal_auto',
        sourceRef: {
          module,
          sourceRecordId: evId,
          sourceEntityId: ev?.subTpId || tpId || undefined,
          syncedAt: stamp,
        },
        assessmentDate: ev?.tanggal,
        scoreStatus: hasScoreInput ? 'scored' : 'not_assessed',
        notes: ev?.catatanGuru || undefined,
        createdAt: stamp,
        updatedAt: stamp,
      };

      const check = validateGradeRecapRecord(preCandidate, {
        validSiswaIds,
        validAssessmentIds: tempAssessmentSet,
        validTpIds: activeTpValidatorSet,
        expectedScopeKey: scopeKey,
      });
      const extraCodes = [...check.errorCodes];
      const extraErrors = [...check.errors];

      if (!tpId) {
        extraCodes.push('UNKNOWN_TP_ID');
        extraErrors.push(`Bukti asesmen (${evId || 'tanpa ID'}) wajib memiliki tpId/tpKode yang valid.`);
      }
      if (
        ev?.attemptNumber !== undefined &&
        (typeof ev.attemptNumber !== 'number' ||
          !Number.isInteger(ev.attemptNumber) ||
          ev.attemptNumber <= 0)
      ) {
        extraCodes.push('INVALID_ATTEMPT_NUMBER');
        extraErrors.push(`attemptNumber (${String(ev.attemptNumber)}) pada bukti ${evId} harus bilangan bulat >= 1.`);
      }

      const priorByEvidence = evId
        ? existingRecordByStudentAndEvidence.get(`${rawSiswaId}::${evId}`)
        : undefined;
      const existingPrev = existingRecordsById.get(recordId) || priorByEvidence;

      if (extraErrors.length > 0) {
        if (evId) rejectedEvidenceKeys.add(`${rawSiswaId}::${evId}`);
        if (priorByEvidence?.id) rejectedRecordIds.add(priorByEvidence.id);
        recordRejection({
          siswaId: rawSiswaId,
          sourceModule: module,
          sourceRecordId: evId,
          assessmentId: evAssessmentId,
          recordId,
          errorCodes: Array.from(new Set(extraCodes)),
          errors: extraErrors,
        });
        continue;
      }

      const staged: StagedValidEvidence = {
        ev,
        evId,
        tpId,
        evAssessmentId,
        evMax: evMaxRaw as number,
        hasNumScore: hasScoreInput,
        rawScore,
        module,
        recordGranularity,
        attemptRole: isReassessment ? 'reassessment' : 'initial',
        attemptId,
        recordId,
        origEvId: typeof ev.originalEvidenceId === 'string' ? ev.originalEvidenceId.trim() || undefined : undefined,
        existingPrev,
      };
      stagedEvidences.push(staged);
      if (!stagedByEvId.has(evId)) {
        stagedByEvId.set(evId, staged);
      }
    }

    // Pass 2: Penomoran attempt deterministik per (siswaId + assessment/chain) dan tautan originalRecordId akurat
    const sortStagedChrono = (a: StagedValidEvidence, b: StagedValidEvidence) => {
      const dateCmp = String(a.ev.tanggal || '').localeCompare(String(b.ev.tanggal || ''));
      if (dateCmp !== 0) return dateCmp;
      const createdCmp = String(a.ev.createdAt || '').localeCompare(String(b.ev.createdAt || ''));
      if (createdCmp !== 0) return createdCmp;
      return a.evId.localeCompare(b.evId);
    };

    const initialGroups = new Map<string, StagedValidEvidence[]>();
    const reassessGroups = new Map<string, StagedValidEvidence[]>();

    for (const st of stagedEvidences) {
      if (st.attemptRole === 'initial') {
        const gKey = st.evAssessmentId;
        const list = initialGroups.get(gKey) || [];
        list.push(st);
        initialGroups.set(gKey, list);
      } else {
        const cKey = st.origEvId ? `orig::${st.origEvId}` : `assess::${st.evAssessmentId}`;
        const list = reassessGroups.get(cKey) || [];
        list.push(st);
        reassessGroups.set(cKey, list);
      }
    }

    const assignNumbersAndEmit = (
      groupItems: StagedValidEvidence[],
      isReassessmentGroup: boolean,
      chainBaseline: number
    ) => {
      const sorted = [...groupItems].sort(sortStagedChrono);
      const claimed = new Set<number>();
      let maxNum = chainBaseline;

      // Pertama klaim nomor eksplisit yang sah atau nomor historis yang sudah tersimpan stabil di ledger
      const resolvedNumByEvId = new Map<string, number>();
      for (const st of sorted) {
        const candidateExplicit =
          typeof st.ev.attemptNumber === 'number' &&
          Number.isInteger(st.ev.attemptNumber) &&
          st.ev.attemptNumber >= 1
            ? st.ev.attemptNumber
            : undefined;
        const persistedNum =
          st.existingPrev &&
          Number.isInteger(st.existingPrev.attemptNumber) &&
          st.existingPrev.attemptNumber >= 1 &&
          st.existingPrev.sourceRef?.module === st.module
            ? st.existingPrev.attemptNumber
            : undefined;
        const chosen = candidateExplicit ?? persistedNum;
        if (chosen !== undefined && !claimed.has(chosen)) {
          claimed.add(chosen);
          resolvedNumByEvId.set(st.evId, chosen);
          if (persistedNum !== undefined && persistedNum > maxNum) {
            maxNum = persistedNum;
          }
        }
      }

      let nextSeq = maxNum + 1;
      for (const st of sorted) {
        if (!resolvedNumByEvId.has(st.evId)) {
          while (claimed.has(nextSeq)) {
            nextSeq += 1;
          }
          claimed.add(nextSeq);
          resolvedNumByEvId.set(st.evId, nextSeq);
          nextSeq += 1;
        }
      }

      for (const st of sorted) {
        let safeOriginalRecordId: string | undefined;
        if (st.origEvId) {
          const origStaged = stagedByEvId.get(st.origEvId);
          const origPersisted = existingRecordByStudentAndEvidence.get(
            `${rawSiswaId}::${st.origEvId}`
          );
          if (origStaged) {
            safeOriginalRecordId = origStaged.recordId;
          } else if (origPersisted && !rejectedRecordIds.has(origPersisted.id)) {
            safeOriginalRecordId = origPersisted.id;
          } else if (
            st.existingPrev?.originalRecordId &&
            existingRecordsById.has(st.existingPrev.originalRecordId)
          ) {
            safeOriginalRecordId = st.existingPrev.originalRecordId;
          } else {
            safeOriginalRecordId = undefined;
            warnings.push({
              code: 'MISSING_ORIGINAL_EVIDENCE_LINK',
              siswaId: rawSiswaId,
              recordId: st.recordId,
              sourceRecordId: st.evId,
              message: `Bukti reassessment (${st.evId}) merujuk originalEvidenceId "${st.origEvId}" yang tidak ditemukan atau ditolak; originalRecordId dikosongkan tanpa membuat tautan palsu.`,
            });
          }
        } else if (
          isReassessmentGroup &&
          st.existingPrev?.originalRecordId &&
          existingRecordsById.has(st.existingPrev.originalRecordId)
        ) {
          safeOriginalRecordId = st.existingPrev.originalRecordId;
        }

        const existingA = desiredAssessments.get(st.evAssessmentId);
        registerAssessmentIfChanged({
          id: st.evAssessmentId,
          title: `Bukti ${st.ev.tpKode || st.tpId || 'TP'} (${st.ev.jenisBukti})`,
          category: 'formatif',
          tpIds: [st.tpId],
          defaultMaxScore: st.evMax,
          assessmentDate: st.ev.tanggal,
          originType: 'legacy_projected',
          createdAt: existingA?.createdAt || stamp,
          updatedAt: existingA?.updatedAt || stamp,
        });

        upsertProjected(
          {
            id: st.recordId,
            siswaId: rawSiswaId,
            contextScopeKey: scopeKey,
            assessmentId: st.evAssessmentId,
            assessmentTitle: `Bukti ${st.ev.tpKode || st.tpId} — ${st.ev.indikatorYangDiamati || st.ev.jenisBukti}`,
            recordGranularity: st.recordGranularity,
            attemptId: st.attemptId,
            attemptRole: st.attemptRole,
            attemptNumber: resolvedNumByEvId.get(st.evId) || (isReassessmentGroup ? 2 : 1),
            evidenceId: st.evId,
            originalRecordId: safeOriginalRecordId,
            rawScore: st.rawScore,
            maxScore: st.evMax,
            tpIds: [st.tpId],
            subTpIds: st.ev.subTpId ? [st.ev.subTpId] : undefined,
            sourceType: 'internal_auto',
            sourceRef: {
              module: st.module,
              sourceRecordId: st.evId,
              sourceEntityId: st.ev.subTpId || st.tpId,
              syncedAt: stamp,
            },
            assessmentDate: st.ev.tanggal,
            scoreStatus: st.hasNumScore ? 'scored' : 'not_assessed',
            notes: st.ev.catatanGuru || undefined,
            createdBy: st.existingPrev?.createdBy || options?.actor,
            updatedBy: options?.actor,
            deviceId: options?.deviceId,
          },
          st.existingPrev
        );
      }
    };

    for (const items of initialGroups.values()) {
      assignNumbersAndEmit(items, false, 0);
    }
    for (const [chainKey, items] of reassessGroups.entries()) {
      let persistedChainMax = 1;
      for (const r of ledger.records) {
        if (
          r.siswaId === rawSiswaId &&
          r.attemptRole === 'reassessment' &&
          r.sourceType === 'internal_auto' &&
          Number.isInteger(r.attemptNumber)
        ) {
          const matchesChain =
            chainKey.startsWith('orig::')
              ? Boolean(
                  stagedEvidences.some(
                    (s) => s.origEvId === chainKey.slice(6) && (s.recordId === r.id || s.evId === r.evidenceId)
                  )
                )
              : `assess::${r.assessmentId}` === chainKey;
          if (matchesChain && r.sourceRef?.module === 'kelas_harian_remedial' && r.attemptNumber > persistedChainMax) {
            persistedChainMax = r.attemptNumber;
          }
        }
      }
      assignNumbersAndEmit(items, true, persistedChainMax);
    }
  }

  let createdCount = 0;
  let updatedCount = 0;
  let removedStaleAutoCount = 0;
  let unchangedCount = 0;

  const finalizedStudentIds = new Set(
    (kelasHarian.daftarNilai || []).filter(isNilaiItemFinalized).map((n) => n.siswaId)
  );

  const nextRecords: GradeRecapRecord[] = [];
  const handledIds = new Set<string>();

  for (const existing of ledger.records) {
    if (existing.sourceType !== 'internal_auto') {
      nextRecords.push(existing);
      handledIds.add(existing.id);
      unchangedCount++;
      continue;
    }

    const desired = projectedAutoRecords.get(existing.id);
    if (desired) {
      handledIds.add(existing.id);
      const comparableExisting = {
        ...existing,
        recordGranularity: resolveGradeRecordGranularity(existing),
      };
      if (canonicalStringifyForCompare(comparableExisting) === canonicalStringifyForCompare(desired)) {
        nextRecords.push(existing);
        unchangedCount++;
      } else if (finalizedStudentIds.has(existing.siswaId) && desired.attemptRole !== 'reassessment') {
        nextRecords.push(existing);
        unchangedCount++;
      } else {
        nextRecords.push({
          ...desired,
          updatedAt: options?.nowIso || stamp,
        });
        updatedCount++;
      }
      continue;
    }

    // Pertahankan record valid eksisting bila siswa Final ATAU bila entri pengganti gagal validasi
    const blockedByRejectedEvidence =
      Boolean(existing.evidenceId) &&
      rejectedEvidenceKeys.has(`${existing.siswaId}::${existing.evidenceId}`);
    if (
      finalizedStudentIds.has(existing.siswaId) ||
      rejectedRecordIds.has(existing.id) ||
      blockedByRejectedEvidence
    ) {
      nextRecords.push(existing);
      handledIds.add(existing.id);
      unchangedCount++;
    } else {
      removedStaleAutoCount++;
    }
  }

  for (const [id, desired] of projectedAutoRecords.entries()) {
    if (handledIds.has(id)) continue;
    nextRecords.push(desired);
    createdCount++;
  }

  const nextAssessmentsList = Array.from(desiredAssessments.values());
  const assessmentsChanged =
    canonicalStringifyForCompare(ledger.assessments) !==
    canonicalStringifyForCompare(nextAssessmentsList);
  const recordsChanged =
    createdCount > 0 || updatedCount > 0 || removedStaleAutoCount > 0;

  if (!assessmentsChanged && !recordsChanged) {
    return {
      ledger,
      skippedSimulated: false,
      createdCount: 0,
      updatedCount: 0,
      removedStaleAutoCount: 0,
      unchangedCount,
      acceptedCount: projectedAutoRecords.size,
      rejectedCount: rejectedRecords.length,
      rejectedRecords,
      validationErrors,
      warnings,
      hasValidationErrors: rejectedRecords.length > 0,
    };
  }

  const syncTimestamp = options?.nowIso || new Date().toISOString();
  const rejectSuffix =
    rejectedRecords.length > 0 ? `, !${rejectedRecords.length} ditolak validasi` : '';
  const nextAudit = appendAuditEvent(ledger.auditTrail, {
    at: syncTimestamp,
    action: 'auto_synced',
    sourceType: 'internal_auto',
    actor: options?.actor,
    deviceId: options?.deviceId,
    summary: `Sinkronisasi Kelas Harian ke Ledger: +${createdCount} baru, ~${updatedCount} diperbarui, -${removedStaleAutoCount} dibersihkan${rejectSuffix}.`,
  });

  return {
    ledger: {
      ...ledger,
      assessments: nextAssessmentsList,
      records: nextRecords,
      auditTrail: nextAudit,
      lastLegacySyncAt: syncTimestamp,
      updatedAt: syncTimestamp,
    },
    skippedSimulated: false,
    createdCount,
    updatedCount,
    removedStaleAutoCount,
    unchangedCount,
    acceptedCount: projectedAutoRecords.size,
    rejectedCount: rejectedRecords.length,
    rejectedRecords,
    validationErrors,
    warnings,
    hasValidationErrors: rejectedRecords.length > 0,
  };
}

function freezeTpBuckets(
  source: Record<string, GradeRecapRecord[]>
): Readonly<Record<string, readonly GradeRecapRecord[]>> {
  const out: Record<string, readonly GradeRecapRecord[]> = {};
  Object.keys(source).forEach((k) => {
    out[k] = Object.freeze(source[k]);
  });
  return Object.freeze(out);
}

export function buildReadOnlyLedgerStudentOverview(
  ledger: GradeRecapLedgerV2,
  siswaId: string,
  legacyNilaiItem?: NilaiSiswaItem | null
): ReadOnlyLedgerStudentOverview {
  const studentRecords = ledger.records
    .filter((r) => r.siswaId === siswaId)
    .map((r) =>
      Object.freeze({
        ...r,
        recordGranularity: resolveGradeRecordGranularity(r),
      })
    );

  const byAssessment: Record<string, GradeRecapRecord[]> = {};
  const byTpNonSummary: Record<string, GradeRecapRecord[]> = {};
  const legacySummaryByTp: Record<string, GradeRecapRecord[]> = {};
  const evidenceItemsByTp: Record<string, GradeRecapRecord[]> = {};
  const reassessmentItemsByTp: Record<string, GradeRecapRecord[]> = {};
  const ledgerNativeByTp: Record<string, GradeRecapRecord[]> = {};

  const legacySummaryRecords: GradeRecapRecord[] = [];
  const evidenceRecords: GradeRecapRecord[] = [];
  const reassessmentRecords: GradeRecapRecord[] = [];
  const ledgerNativeRecords: GradeRecapRecord[] = [];
  const sourcesSet = new Set<GradeSourceType>();

  const pushToMap = (map: Record<string, GradeRecapRecord[]>, tpId: string, rec: GradeRecapRecord) => {
    if (!map[tpId]) map[tpId] = [];
    map[tpId].push(rec);
  };

  for (const rec of studentRecords) {
    sourcesSet.add(rec.sourceType);
    if (!byAssessment[rec.assessmentId]) byAssessment[rec.assessmentId] = [];
    byAssessment[rec.assessmentId].push(rec);

    const gran = rec.recordGranularity || resolveGradeRecordGranularity(rec);
    if (gran === 'legacy_summary') {
      legacySummaryRecords.push(rec);
      for (const tpId of rec.tpIds) pushToMap(legacySummaryByTp, tpId, rec);
    } else if (gran === 'evidence_item') {
      evidenceRecords.push(rec);
      for (const tpId of rec.tpIds) {
        pushToMap(evidenceItemsByTp, tpId, rec);
        pushToMap(byTpNonSummary, tpId, rec);
      }
    } else if (gran === 'reassessment') {
      reassessmentRecords.push(rec);
      for (const tpId of rec.tpIds) {
        pushToMap(reassessmentItemsByTp, tpId, rec);
        pushToMap(byTpNonSummary, tpId, rec);
      }
    } else {
      ledgerNativeRecords.push(rec);
      for (const tpId of rec.tpIds) {
        pushToMap(ledgerNativeByTp, tpId, rec);
        pushToMap(byTpNonSummary, tpId, rec);
      }
    }
  }

  return Object.freeze({
    siswaId,
    records: Object.freeze(studentRecords),
    legacySummaryRecords: Object.freeze(legacySummaryRecords),
    evidenceRecords: Object.freeze(evidenceRecords),
    reassessmentRecords: Object.freeze(reassessmentRecords),
    ledgerNativeRecords: Object.freeze(ledgerNativeRecords),
    recordsByAssessmentId: freezeTpBuckets(byAssessment),
    // Hanya item terperinci/independen (summary legacy_summary dipisah ke legacySummaryByTpId guna mencegah double-counting)
    recordsByTpId: freezeTpBuckets(byTpNonSummary),
    legacySummaryByTpId: freezeTpBuckets(legacySummaryByTp),
    evidenceItemsByTpId: freezeTpBuckets(evidenceItemsByTp),
    reassessmentItemsByTpId: freezeTpBuckets(reassessmentItemsByTp),
    ledgerNativeByTpId: freezeTpBuckets(ledgerNativeByTp),
    sourcesPresent: Object.freeze(Array.from(sourcesSet)),
    legacySnapshot: legacyNilaiItem ? Object.freeze({ ...legacyNilaiItem }) : undefined,
  });
}

export function getGradeRecapLedger(
  profile?: AcademicProfileLike | null
): GradeRecapLedgerV2 | null {
  if (typeof localStorage === 'undefined') return null;
  const key = buildGradeRecapLedgerStorageKey(profile);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as GradeRecapLedgerV2;
    if (!parsed || parsed.schemaVersion !== GRADE_RECAP_LEDGER_SCHEMA_VERSION) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveGradeRecapLedger(
  profile: AcademicProfileLike | null | undefined,
  ledger: GradeRecapLedgerV2
): GradeLedgerPersistenceResult {
  const storageKey = buildGradeRecapLedgerStorageKey(profile);
  if (typeof localStorage === 'undefined') {
    return {
      ok: false,
      storageKey,
      code: 'STORAGE_UNAVAILABLE',
      message: 'LocalStorage tidak tersedia pada lingkungan ini.',
    };
  }

  const normalized: GradeRecapLedgerV2 = {
    ...ledger,
    schemaVersion: GRADE_RECAP_LEDGER_SCHEMA_VERSION,
    context: buildGradeAcademicContext(profile),
    auditTrail:
      ledger.auditTrail.length > MAX_LEDGER_AUDIT_EVENTS
        ? ledger.auditTrail.slice(ledger.auditTrail.length - MAX_LEDGER_AUDIT_EVENTS)
        : ledger.auditTrail,
  };

  let serialized: string;
  try {
    serialized = JSON.stringify(normalized);
  } catch {
    return {
      ok: false,
      storageKey,
      code: 'SERIALIZATION_ERROR',
      message: 'Gagal melakukan serialisasi JSON pada GradeRecapLedgerV2.',
    };
  }

  const byteLength = measureUtf8ByteLength(serialized);
  if (byteLength > MAX_SINGLE_LEDGER_BYTES) {
    return {
      ok: false,
      storageKey,
      byteLength,
      code: 'WORKSPACE_PAYLOAD_LIMIT_EXCEEDED',
      message: `Ukuran ledger (${byteLength} byte) melebihi batas aman sinkronisasi per lingkup (${MAX_SINGLE_LEDGER_BYTES} byte). Data tidak dipotong diam-diam.`,
    };
  }

  try {
    localStorage.setItem(storageKey, serialized);
    return {
      ok: true,
      storageKey,
      byteLength,
      message: 'GradeRecapLedgerV2 berhasil disimpan.',
      ledger: normalized,
    };
  } catch (err) {
    if (isQuotaExceededDomError(err)) {
      return {
        ok: false,
        storageKey,
        byteLength,
        code: 'STORAGE_QUOTA_EXCEEDED',
        message:
          'Penyimpanan lokal browser penuh (QuotaExceededError). Hapus data simulasi/cadangan lama sebelum menyimpan nilai tambahan.',
      };
    }
    return {
      ok: false,
      storageKey,
      byteLength,
      code: 'SERIALIZATION_ERROR',
      message: 'Gagal menulis GradeRecapLedgerV2 ke LocalStorage.',
    };
  }
}

export function deleteGradeRecapLedger(
  profile?: AcademicProfileLike | null
): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(buildGradeRecapLedgerStorageKey(profile));
}
