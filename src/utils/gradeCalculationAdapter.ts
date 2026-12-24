import type { BobotNilaiKebijakan, KelasHarianData } from '../types/kelasHarian';
import type {
  GradeAcademicContext,
  GradeAssessmentDefinition,
  GradeRecapRecord,
  ReadOnlyLedgerStudentOverview,
} from '../types/gradeRecapLedger';
import type {
  AttemptEvaluationDetail,
  CalculationDiagnostic,
  GradeCalculationInputParams,
  GradeCalculationPolicy,
  GradeCalculationPolicyVersion,
  NormalizedScoreResult,
  PreparedClassCalculationIndex,
  PreparedStudentCalculationContext,
  ReassessmentChainResolution,
  WeightingMode,
} from '../types/gradeCalculation';
import {
  createEmptyGradeRecapLedger,
  resolveGradeRecordGranularity,
  syncLegacyKelasHarianToLedger,
  validateGradeAssessmentDefinition,
} from './gradeRecapLedger';
import type { CustomTPItem, SchoolProfile } from './schoolProfileStorage';
import {
  buildGradeRecapLedgerStorageKey,
  hashIdentifier32,
  resolveAcademicContext,
  resolveSemesterCode,
  type AcademicProfileLike,
} from './storageIdentity';

export const GRADE_CALCULATION_POLICY_VERSION: GradeCalculationPolicyVersion = 'rn02_v1';

const DEFAULT_DECIMAL_PLACES = 2;
const DEFAULT_MIXED_WEIGHT = 1;

export function normalizeRawScore(
  rawScore: number | null | undefined,
  maxScore: number | null | undefined
): NormalizedScoreResult {
  if (typeof maxScore !== 'number' || !Number.isFinite(maxScore) || maxScore <= 0) {
    return {
      valid: false,
      rawScore: typeof rawScore === 'number' && Number.isFinite(rawScore) ? rawScore : null,
      maxScore: typeof maxScore === 'number' && Number.isFinite(maxScore) ? maxScore : null,
      normalizedScore: null,
      errorCode: 'INVALID_SCORE',
      errorMessage: `Skor maksimal (${String(maxScore)}) tidak valid; harus berupa angka berhingga > 0.`,
    };
  }

  if (rawScore === null || rawScore === undefined) {
    return {
      valid: false,
      rawScore: null,
      maxScore,
      normalizedScore: null,
      errorCode: 'MISSING_SCORE',
      errorMessage: 'Skor mentah kosong / belum dinilai.',
    };
  }

  if (typeof rawScore !== 'number' || !Number.isFinite(rawScore)) {
    return {
      valid: false,
      rawScore: null,
      maxScore,
      normalizedScore: null,
      errorCode: 'INVALID_SCORE',
      errorMessage: `Skor mentah (${String(rawScore)}) bukan angka valid.`,
    };
  }

  if (rawScore < 0) {
    return {
      valid: false,
      rawScore,
      maxScore,
      normalizedScore: null,
      errorCode: 'INVALID_SCORE',
      errorMessage: `Skor mentah (${rawScore}) bernilai negatif dan ditolak.`,
    };
  }

  if (rawScore > maxScore) {
    return {
      valid: false,
      rawScore,
      maxScore,
      normalizedScore: null,
      errorCode: 'INVALID_SCORE',
      errorMessage: `Skor mentah (${rawScore}) melebihi skor maksimal (${maxScore}) dan ditolak.`,
    };
  }

  const product = rawScore * 100;
  const normalizedScore = Number.isFinite(product)
    ? product / maxScore
    : (rawScore / maxScore) * 100;

  return {
    valid: true,
    rawScore,
    maxScore,
    normalizedScore: normalizedScore === 0 ? 0 : normalizedScore,
  };
}

export function resolveDecimalPlaces(policy?: GradeCalculationPolicy | null): number {
  const raw = policy?.decimalPlaces;
  if (raw === undefined) return DEFAULT_DECIMAL_PLACES;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_DECIMAL_PLACES;
  return Math.min(6, Math.max(0, Math.trunc(raw)));
}

export function roundCalculationScore(
  value: number,
  decimalPlaces: number = DEFAULT_DECIMAL_PLACES
): number {
  const places = Math.min(6, Math.max(0, Math.trunc(decimalPlaces)));
  const factor = 10 ** places;
  const adjusted = value * factor + (value >= 0 ? 1e-12 : -1e-12);
  const rounded = Math.round(adjusted) / factor;
  return rounded === 0 ? 0 : rounded;
}

export function snapFloatEpsilonForThreshold(value: number): number {
  if (!Number.isFinite(value)) return value;
  const nearest = Math.round(value);
  return Math.abs(value - nearest) < 1e-12 ? nearest : value;
}

interface NormalizedContextFields {
  schoolId?: string;
  tahunAjaran?: string;
  jenjang?: string;
  kelas?: string;
  rombel?: string;
  mataPelajaran?: string;
  semesterCode?: 'sem1' | 'sem2';
  scopeKey?: string;
}

function extractContextFields(
  input?:
    | Partial<GradeAcademicContext>
    | AcademicProfileLike
    | null
): NormalizedContextFields {
  if (!input || typeof input !== 'object') return {};
  const ctxLike = input as Partial<GradeAcademicContext>;
  const profLike = input as AcademicProfileLike;
  const schoolId = typeof ctxLike.schoolId === 'string' ? ctxLike.schoolId.trim() : '';
  const tahunAjaran = typeof ctxLike.tahunAjaran === 'string' ? ctxLike.tahunAjaran.trim() : '';
  const jenjang = typeof ctxLike.jenjang === 'string' ? ctxLike.jenjang.trim() : '';
  const kelasRaw =
    typeof ctxLike.kelas === 'string'
      ? ctxLike.kelas
      : typeof profLike.kelasUtama === 'string'
      ? profLike.kelasUtama
      : '';
  const rombelRaw =
    typeof ctxLike.rombel === 'string'
      ? ctxLike.rombel
      : typeof profLike.rombelAktif === 'string'
      ? profLike.rombelAktif
      : '';
  const mapelRaw =
    typeof ctxLike.mataPelajaran === 'string'
      ? ctxLike.mataPelajaran
      : typeof profLike.mataPelajaranUtama === 'string'
      ? profLike.mataPelajaranUtama
      : '';
  const semesterRaw = typeof ctxLike.semester === 'string' ? ctxLike.semester.trim() : '';
  const semesterCodeRaw =
    ctxLike.semesterCode === 'sem1' || ctxLike.semesterCode === 'sem2'
      ? ctxLike.semesterCode
      : semesterRaw
      ? resolveSemesterCode(semesterRaw)
      : undefined;
  const scopeKey = typeof ctxLike.scopeKey === 'string' ? ctxLike.scopeKey.trim() : '';

  return {
    ...(schoolId ? { schoolId } : {}),
    ...(tahunAjaran ? { tahunAjaran } : {}),
    ...(jenjang ? { jenjang } : {}),
    ...(kelasRaw.trim() ? { kelas: kelasRaw.trim() } : {}),
    ...(rombelRaw.trim() ? { rombel: rombelRaw.trim() } : {}),
    ...(mapelRaw.trim() ? { mataPelajaran: mapelRaw.trim() } : {}),
    ...(semesterCodeRaw ? { semesterCode: semesterCodeRaw } : {}),
    ...(scopeKey ? { scopeKey } : {}),
  };
}

function toAcademicProfileLike(
  ctx?: Partial<GradeAcademicContext> | AcademicProfileLike | null,
  schoolProfile?: SchoolProfile | null,
  kelasHarian?: KelasHarianData | null
): AcademicProfileLike {
  const f = extractContextFields(ctx);
  return {
    schoolId: f.schoolId || schoolProfile?.schoolId,
    namaSekolah: schoolProfile?.namaSekolah,
    tahunAjaran: f.tahunAjaran || kelasHarian?.tahunAjaran || schoolProfile?.tahunAjaran,
    jenjang: f.jenjang || schoolProfile?.jenjang,
    kelasUtama: f.kelas || schoolProfile?.kelasUtama,
    rombelAktif: f.rombel || kelasHarian?.rombel || schoolProfile?.rombelAktif,
    mataPelajaranUtama:
      f.mataPelajaran || kelasHarian?.mataPelajaran || schoolProfile?.mataPelajaranUtama,
    semester:
      f.semesterCode === 'sem2'
        ? '2 (Genap)'
        : f.semesterCode === 'sem1'
        ? '1 (Ganjil)'
        : kelasHarian?.semester || schoolProfile?.semester,
  };
}

function resolveFullAcademicContextFromProfile(
  profile?: AcademicProfileLike | null,
  overrideScopeKey?: string
): GradeAcademicContext {
  const ctx = resolveAcademicContext(profile);
  const scopeKey = overrideScopeKey?.trim() || buildGradeRecapLedgerStorageKey(profile);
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

function compareExpectedAgainstActive(
  active: GradeAcademicContext,
  expected: NormalizedContextFields,
  label: string
): string[] {
  const mismatches: string[] = [];
  if (expected.schoolId && expected.schoolId !== active.schoolId) {
    mismatches.push(`schoolId (${expected.schoolId} != ${active.schoolId})`);
  }
  if (expected.tahunAjaran && expected.tahunAjaran !== active.tahunAjaran) {
    mismatches.push(`tahunAjaran (${expected.tahunAjaran} != ${active.tahunAjaran})`);
  }
  if (expected.jenjang && expected.jenjang !== active.jenjang) {
    mismatches.push(`jenjang (${expected.jenjang} != ${active.jenjang})`);
  }
  if (expected.kelas && expected.kelas !== active.kelas) {
    mismatches.push(`kelas (${expected.kelas} != ${active.kelas})`);
  }
  if (expected.rombel && expected.rombel !== active.rombel) {
    mismatches.push(`rombel (${expected.rombel} != ${active.rombel})`);
  }
  if (expected.mataPelajaran && expected.mataPelajaran !== active.mataPelajaran) {
    mismatches.push(`mataPelajaran (${expected.mataPelajaran} != ${active.mataPelajaran})`);
  }
  if (expected.semesterCode && expected.semesterCode !== active.semesterCode) {
    mismatches.push(`semester (${expected.semesterCode} != ${active.semesterCode})`);
  }
  if (expected.scopeKey && expected.scopeKey !== active.scopeKey) {
    mismatches.push(`scopeKey (${expected.scopeKey} != ${active.scopeKey})`);
  }
  return mismatches.length > 0
    ? [`Ketidakcocokan konteks akademik ${label}: ${mismatches.join(', ')}.`]
    : [];
}

function isLedgerContextComplete(ctx?: GradeAcademicContext | null): boolean {
  if (!ctx || typeof ctx !== 'object') return false;
  return Boolean(
    ctx.schoolId?.trim() &&
      ctx.tahunAjaran?.trim() &&
      ctx.rombel?.trim() &&
      ctx.mataPelajaran?.trim() &&
      (ctx.semesterCode === 'sem1' || ctx.semesterCode === 'sem2') &&
      ctx.scopeKey?.trim()
  );
}

function validateAcademicContextForInputs(params: GradeCalculationInputParams): {
  contextValid: boolean;
  academicContext: Readonly<GradeAcademicContext> | null;
  diagnostics: CalculationDiagnostic[];
} {
  const diagnostics: CalculationDiagnostic[] = [];
  const { ledger, studentOverview, kelasHarian, expectedContext, academicContext, schoolProfile } =
    params;

  let resolvedCtx: GradeAcademicContext | null = null;
  if (ledger?.context) {
    if (!isLedgerContextComplete(ledger.context)) {
      diagnostics.push({
        code: 'INVALID_ACADEMIC_CONTEXT',
        severity: 'error',
        message: 'Metadata konteks akademik pada GradeRecapLedgerV2 tidak lengkap.',
      });
      return { contextValid: false, academicContext: null, diagnostics };
    }
    resolvedCtx = { ...ledger.context };
  } else if (academicContext || expectedContext || kelasHarian || schoolProfile) {
    const baseProfile = toAcademicProfileLike(
      academicContext || expectedContext,
      schoolProfile,
      kelasHarian
    );
    const explicitScope =
      extractContextFields(academicContext).scopeKey ||
      extractContextFields(expectedContext).scopeKey;
    resolvedCtx = resolveFullAcademicContextFromProfile(baseProfile, explicitScope);
  } else if (studentOverview) {
    const scopeKeys = Array.from(
      new Set(
        studentOverview.records
          .map((r) => (typeof r.contextScopeKey === 'string' ? r.contextScopeKey.trim() : ''))
          .filter(Boolean)
      )
    );
    if (scopeKeys.length > 1) {
      diagnostics.push({
        code: 'INVALID_ACADEMIC_CONTEXT',
        severity: 'error',
        siswaId: studentOverview.siswaId,
        message: `ReadOnlyLedgerStudentOverview mencampur beberapa contextScopeKey (${scopeKeys.join(', ')}).`,
      });
      return { contextValid: false, academicContext: null, diagnostics };
    }
    resolvedCtx = resolveFullAcademicContextFromProfile(
      undefined,
      scopeKeys.length === 1 ? scopeKeys[0] : undefined
    );
  } else {
    diagnostics.push({
      code: 'INVALID_ACADEMIC_CONTEXT',
      severity: 'error',
      message: 'Tidak ada sumber data (ledger, overview, atau kelasHarian) maupun konteks akademik.',
    });
    return { contextValid: false, academicContext: null, diagnostics };
  }

  const mismatchMessages: string[] = [];
  if (expectedContext) {
    mismatchMessages.push(
      ...compareExpectedAgainstActive(
        resolvedCtx,
        extractContextFields(expectedContext),
        'expectedContext'
      )
    );
  }
  if (academicContext && ledger?.context) {
    mismatchMessages.push(
      ...compareExpectedAgainstActive(
        resolvedCtx,
        extractContextFields(academicContext),
        'academicContext'
      )
    );
  }
  if (schoolProfile && (ledger?.context || academicContext || expectedContext)) {
    mismatchMessages.push(
      ...compareExpectedAgainstActive(
        resolvedCtx,
        extractContextFields(schoolProfile),
        'schoolProfile'
      )
    );
  }
  if (kelasHarian) {
    const khFields: NormalizedContextFields = {
      tahunAjaran: kelasHarian.tahunAjaran?.trim() || undefined,
      rombel: kelasHarian.rombel?.trim() || undefined,
      mataPelajaran: kelasHarian.mataPelajaran?.trim() || undefined,
      semesterCode: kelasHarian.semester ? resolveSemesterCode(kelasHarian.semester) : undefined,
    };
    mismatchMessages.push(
      ...compareExpectedAgainstActive(resolvedCtx, khFields, 'kelasHarian')
    );
  }

  if (mismatchMessages.length > 0) {
    for (const msg of mismatchMessages) {
      diagnostics.push({
        code: 'INVALID_ACADEMIC_CONTEXT',
        severity: 'error',
        message: msg,
      });
    }
    return {
      contextValid: false,
      academicContext: Object.freeze(resolvedCtx),
      diagnostics,
    };
  }

  return {
    contextValid: true,
    academicContext: Object.freeze(resolvedCtx),
    diagnostics,
  };
}

function canonicalRecordIdentitySignature(r: GradeRecapRecord): string {
  return JSON.stringify({
    id: r.id,
    siswaId: r.siswaId,
    contextScopeKey: r.contextScopeKey,
    assessmentId: r.assessmentId,
    attemptId: r.attemptId,
    attemptRole: r.attemptRole,
    attemptNumber: r.attemptNumber,
    originalRecordId: r.originalRecordId ?? null,
    evidenceId: r.evidenceId ?? null,
    rawScore: r.rawScore,
    maxScore: r.maxScore,
    scoreStatus: r.scoreStatus,
    tpIds: r.tpIds,
    sourceType: r.sourceType,
    sourceModule: r.sourceRef?.module ?? null,
    sourceRecordId: r.sourceRef?.sourceRecordId ?? null,
  });
}

function buildTpIndexMaps(tpList?: readonly CustomTPItem[] | null): {
  validTpIds: ReadonlySet<string> | null;
  tpByCanonicalId: ReadonlyMap<string, CustomTPItem>;
  tpByAliasKey: ReadonlyMap<string, CustomTPItem>;
} {
  const tpByCanonicalId = new Map<string, CustomTPItem>();
  const tpByAliasKey = new Map<string, CustomTPItem>();
  if (!Array.isArray(tpList) || tpList.length === 0) {
    return { validTpIds: null, tpByCanonicalId, tpByAliasKey };
  }

  const validTpIds = new Set<string>();
  const ambiguousAliases = new Set<string>();
  const registerAlias = (alias: string | undefined, tp: CustomTPItem) => {
    const trimmed = typeof alias === 'string' ? alias.trim() : '';
    if (!trimmed) return;
    const keys = [trimmed, trimmed.toLowerCase()];
    for (const k of keys) {
      if (ambiguousAliases.has(k)) continue;
      const existing = tpByAliasKey.get(k);
      if (existing && (existing.id || existing.kode) !== (tp.id || tp.kode)) {
        ambiguousAliases.add(k);
        tpByAliasKey.delete(k);
      } else {
        tpByAliasKey.set(k, tp);
      }
    }
  };

  for (const tp of tpList) {
    const canon = (tp.id || tp.kode || '').trim();
    if (!canon) continue;
    validTpIds.add(canon);
    tpByCanonicalId.set(canon, tp);
    registerAlias(canon, tp);
    registerAlias(tp.id, tp);
    registerAlias(tp.legacyTpId, tp);
    registerAlias(tp.kode, tp);
  }

  return { validTpIds, tpByCanonicalId, tpByAliasKey };
}

export function resolveCanonicalTpId(
  rawTpId: string,
  tpByCanonicalId: ReadonlyMap<string, CustomTPItem>,
  tpByAliasKey: ReadonlyMap<string, CustomTPItem>
): string {
  const trimmed = rawTpId.trim();
  if (!trimmed) return '';
  if (tpByCanonicalId.has(trimmed)) return trimmed;
  const matched = tpByAliasKey.get(trimmed) || tpByAliasKey.get(trimmed.toLowerCase());
  if (matched) {
    return (matched.id || matched.kode || trimmed).trim();
  }
  return trimmed;
}

export function getAssessmentConfiguredWeight(
  assessmentId: string,
  assessmentsById: ReadonlyMap<string, GradeAssessmentDefinition>,
  policy?: GradeCalculationPolicy | null
): { hasConfiguredWeight: boolean; configuredWeight: number | null; rawValue: unknown } {
  const overrides = policy?.assessmentWeightOverrides;
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, assessmentId)) {
    const val = overrides[assessmentId];
    return {
      hasConfiguredWeight: val !== undefined,
      configuredWeight: typeof val === 'number' && Number.isFinite(val) ? val : null,
      rawValue: val,
    };
  }
  const assessment = assessmentsById.get(assessmentId);
  if (
    assessment &&
    Object.prototype.hasOwnProperty.call(assessment, 'weight') &&
    assessment.weight !== undefined
  ) {
    const val = assessment.weight;
    return {
      hasConfiguredWeight: true,
      configuredWeight: typeof val === 'number' && Number.isFinite(val) ? val : null,
      rawValue: val,
    };
  }
  return { hasConfiguredWeight: false, configuredWeight: null, rawValue: undefined };
}

export function isValidConfiguredWeight(weight: unknown): weight is number {
  return typeof weight === 'number' && Number.isFinite(weight) && weight > 0;
}

export interface WeightedUnitInput {
  readonly key: string;
  readonly assessmentId: string;
  readonly normalizedScore: number;
  readonly configuredWeight: number | null;
  readonly hasConfiguredWeight: boolean;
  readonly rawWeightValue: unknown;
}

export interface WeightedAggregationResult {
  readonly valid: boolean;
  readonly weightingMode: WeightingMode;
  readonly unroundedScore: number | null;
  readonly totalWeight: number;
  readonly appliedWeightsByKey: ReadonlyMap<string, number>;
  readonly weightedContributionsByKey: ReadonlyMap<string, number>;
  readonly diagnostics: readonly CalculationDiagnostic[];
}

export function resolveWeightedAggregation(
  units: readonly WeightedUnitInput[],
  policy?: GradeCalculationPolicy | null,
  diagnosticContext?: { siswaId?: string; tpId?: string }
): WeightedAggregationResult {
  const diagnostics: CalculationDiagnostic[] = [];
  const appliedWeightsByKey = new Map<string, number>();
  const weightedContributionsByKey = new Map<string, number>();

  if (units.length === 0) {
    return {
      valid: true,
      weightingMode: 'not_applicable',
      unroundedScore: null,
      totalWeight: 0,
      appliedWeightsByKey,
      weightedContributionsByKey,
      diagnostics,
    };
  }

  let hasInvalidWeight = false;
  for (const unit of units) {
    if (unit.hasConfiguredWeight && !isValidConfiguredWeight(unit.rawWeightValue)) {
      hasInvalidWeight = true;
      diagnostics.push({
        code: 'INVALID_WEIGHT',
        severity: 'error',
        siswaId: diagnosticContext?.siswaId,
        tpId: diagnosticContext?.tpId,
        assessmentId: unit.assessmentId,
        message: `Bobot asesmen "${unit.assessmentId}" (${String(unit.rawWeightValue)}) tidak valid; bobot harus bernilai > 0 dan berhingga.`,
      });
    }
  }

  const rawDefaultMixed = policy?.defaultMixedWeight;
  let defaultMixedWeight = DEFAULT_MIXED_WEIGHT;
  if (rawDefaultMixed !== undefined) {
    if (!isValidConfiguredWeight(rawDefaultMixed)) {
      hasInvalidWeight = true;
      diagnostics.push({
        code: 'INVALID_WEIGHT',
        severity: 'error',
        siswaId: diagnosticContext?.siswaId,
        tpId: diagnosticContext?.tpId,
        message: `Kebijakan defaultMixedWeight (${String(rawDefaultMixed)}) tidak valid; harus > 0.`,
      });
    } else {
      defaultMixedWeight = rawDefaultMixed;
    }
  }

  if (hasInvalidWeight) {
    return {
      valid: false,
      weightingMode: 'not_applicable',
      unroundedScore: null,
      totalWeight: 0,
      appliedWeightsByKey,
      weightedContributionsByKey,
      diagnostics,
    };
  }

  const anyConfigured = units.some((u) => u.hasConfiguredWeight);
  const allConfigured = units.every((u) => u.hasConfiguredWeight);

  let weightingMode: WeightingMode;
  if (!anyConfigured) {
    weightingMode = 'equal_default';
  } else if (allConfigured) {
    weightingMode = 'explicit_weighted';
  } else {
    weightingMode = 'mixed_with_default_fallback';
  }

  let weightedSum = 0;
  let totalWeight = 0;
  for (const unit of units) {
    let appliedWeight: number;
    if (weightingMode === 'equal_default') {
      appliedWeight = 1;
    } else if (unit.hasConfiguredWeight && unit.configuredWeight !== null) {
      appliedWeight = unit.configuredWeight;
    } else {
      appliedWeight = defaultMixedWeight;
      diagnostics.push({
        code: 'DEFAULT_WEIGHT_APPLIED',
        severity: 'warning',
        siswaId: diagnosticContext?.siswaId,
        tpId: diagnosticContext?.tpId,
        assessmentId: unit.assessmentId,
        message: `Asesmen "${unit.assessmentId}" belum memiliki bobot eksplisit; bobot default ${defaultMixedWeight} diterapkan pada konfigurasi bobot campuran.`,
      });
    }

    const contribution = unit.normalizedScore * appliedWeight;
    appliedWeightsByKey.set(unit.key, appliedWeight);
    weightedContributionsByKey.set(unit.key, contribution);
    weightedSum += contribution;
    totalWeight += appliedWeight;
  }

  if (!Number.isFinite(totalWeight) || totalWeight <= 0) {
    diagnostics.push({
      code: 'INVALID_WEIGHT',
      severity: 'error',
      siswaId: diagnosticContext?.siswaId,
      tpId: diagnosticContext?.tpId,
      message: 'Total bobot asesmen yang memenuhi syarat bernilai <= 0 atau tidak berhingga.',
    });
    return {
      valid: false,
      weightingMode: 'not_applicable',
      unroundedScore: null,
      totalWeight: 0,
      appliedWeightsByKey,
      weightedContributionsByKey,
      diagnostics,
    };
  }

  return {
    valid: true,
    weightingMode,
    unroundedScore: weightedSum / totalWeight,
    totalWeight,
    appliedWeightsByKey,
    weightedContributionsByKey,
    diagnostics,
  };
}

export function prepareClassCalculationIndex(
  params: GradeCalculationInputParams
): PreparedClassCalculationIndex {
  const baseDiagnostics: CalculationDiagnostic[] = [];
  const ctxCheck = validateAcademicContextForInputs(params);
  baseDiagnostics.push(...ctxCheck.diagnostics);

  const { validTpIds, tpByCanonicalId, tpByAliasKey } = buildTpIndexMaps(params.tpList);

  let workingLedger = params.ledger ?? null;
  let syncedLegacySimulatedSkipped = false;

  if (!workingLedger && params.kelasHarian) {
    const emptyLedger = createEmptyGradeRecapLedger(
      toAcademicProfileLike(
        params.academicContext || params.expectedContext,
        params.schoolProfile,
        params.kelasHarian
      ),
      params.kelasHarian.verifiedActualAt || '1970-01-01T00:00:00.000Z'
    );
    const syncRes = syncLegacyKelasHarianToLedger(
      emptyLedger,
      params.kelasHarian,
      params.tpList ? [...params.tpList] : [],
      {
        includeSimulated: params.policy?.includeSimulatedLegacy === true,
        nowIso: params.kelasHarian.verifiedActualAt || '1970-01-01T00:00:00.000Z',
      }
    );
    workingLedger = syncRes.ledger;
    syncedLegacySimulatedSkipped = syncRes.skippedSimulated;
    if (syncRes.skippedSimulated) {
      baseDiagnostics.push({
        code: 'SIMULATED_DATA_SKIPPED',
        severity: 'warning',
        message: 'Data kelas simulasi/contoh dilewati dari perhitungan rekap nilai resmi.',
      });
    }
    for (const rej of syncRes.rejectedRecords) {
      const code = rej.errorCodes.includes('UNKNOWN_TP_ID')
        ? 'INVALID_TP_RELATIONSHIP'
        : rej.errorCodes.includes('UNKNOWN_STUDENT_ID')
        ? 'UNKNOWN_STUDENT_ID'
        : 'INVALID_SCORE';
      let rejectedTpId: string | undefined;
      if (rej.sourceModule === 'kelas_harian_formatif') {
        const marker = '::fmt::';
        const markerIdx = rej.sourceRecordId.indexOf(marker);
        if (markerIdx >= 0) {
          const rawKey = rej.sourceRecordId.slice(markerIdx + marker.length);
          rejectedTpId = resolveCanonicalTpId(rawKey, tpByCanonicalId, tpByAliasKey) || rawKey;
        }
      } else if (
        rej.sourceModule === 'kelas_harian_bukti' ||
        rej.sourceModule === 'kelas_harian_remedial'
      ) {
        const studentRow = (params.kelasHarian.daftarNilai || []).find(
          (n) => n.siswaId === rej.siswaId
        );
        const ev = (studentRow?.buktiAsesmenSubTP || []).find(
          (item) => item.id === rej.sourceRecordId
        );
        const rawEvTp = (ev?.tpId || ev?.tpKode || '').trim();
        if (rawEvTp) {
          rejectedTpId = resolveCanonicalTpId(rawEvTp, tpByCanonicalId, tpByAliasKey) || rawEvTp;
        }
      }
      baseDiagnostics.push({
        code,
        severity: 'error',
        siswaId: rej.siswaId,
        assessmentId: rej.assessmentId,
        recordId: rej.recordId,
        ...(rejectedTpId ? { tpId: rejectedTpId } : {}),
        message: rej.errors.join(' '),
      });
    }
  }

  let validRosterIds: ReadonlySet<string> | null = null;
  if (params.kelasHarian) {
    const rosterSet = new Set<string>();
    (params.kelasHarian.daftarSiswa || []).forEach((s) => {
      if (s?.id && s.id.trim()) rosterSet.add(s.id.trim());
    });
    (params.kelasHarian.archivedSiswa || []).forEach((s) => {
      if (s?.id && s.id.trim()) rosterSet.add(s.id.trim());
    });
    validRosterIds = rosterSet;
  }

  const assessmentsSource =
    params.assessments !== undefined && params.assessments !== null
      ? params.assessments
      : workingLedger?.assessments ?? null;
  const hasExplicitCatalog = assessmentsSource !== null;
  const assessmentsById = new Map<string, GradeAssessmentDefinition>();
  const assessmentValidationById = new Map<
    string,
    { valid: boolean; errors: readonly string[]; errorCodes: readonly string[] }
  >();

  if (assessmentsSource) {
    for (const assessment of assessmentsSource) {
      if (!assessment || typeof assessment !== 'object') continue;
      if (assessment.id) {
        assessmentsById.set(assessment.id, assessment);
        const strictTp = params.policy?.strictTpMembership !== false;
        const valRes = validateGradeAssessmentDefinition(assessment, {
          validTpIds: strictTp && validTpIds ? validTpIds : undefined,
        });
        assessmentValidationById.set(assessment.id, {
          valid: valRes.valid,
          errors: valRes.errors,
          errorCodes: valRes.errorCodes,
        });
      }
    }
  }

  const rawRecords = params.studentOverview
    ? [...params.studentOverview.records]
    : workingLedger
    ? [...workingLedger.records]
    : [];

  const recordsByStudentId = new Map<string, GradeRecapRecord[]>();
  const invalidContextRecordsByStudentId = new Map<string, GradeRecapRecord[]>();
  const seenSignaturesByRecordKey = new Map<string, string>();
  const conflictedIds = new Set<string>();
  const expectedScopeKey = ctxCheck.academicContext?.scopeKey;

  for (const rec of rawRecords) {
    if (!rec || typeof rec !== 'object') continue;
    const siswaId = typeof rec.siswaId === 'string' ? rec.siswaId.trim() : '';
    const dedupKey = `${siswaId}::${rec.id}`;
    const sig = canonicalRecordIdentitySignature(rec);
    const prevSig = seenSignaturesByRecordKey.get(dedupKey);
    if (prevSig !== undefined) {
      if (prevSig === sig) {
        continue;
      }
      if (!conflictedIds.has(dedupKey)) {
        conflictedIds.add(dedupKey);
        baseDiagnostics.push({
          code: 'AMBIGUOUS_ASSESSMENT_COMPONENTS',
          severity: 'error',
          siswaId,
          assessmentId: rec.assessmentId,
          recordId: rec.id,
          message: `Terdapat dua catatan berbeda dengan ID record yang sama ("${rec.id}").`,
        });
      }
      continue;
    }
    seenSignaturesByRecordKey.set(dedupKey, sig);

    if (expectedScopeKey && rec.contextScopeKey !== expectedScopeKey) {
      const list = invalidContextRecordsByStudentId.get(siswaId) || [];
      list.push(rec);
      invalidContextRecordsByStudentId.set(siswaId, list);
      continue;
    }

    const list = recordsByStudentId.get(siswaId) || [];
    list.push(rec);
    recordsByStudentId.set(siswaId, list);
  }

  const resolvedBobotPolicy: Partial<BobotNilaiKebijakan> | null =
    params.bobotPolicy || params.kelasHarian?.bobotNilai || null;

  return {
    contextValid: ctxCheck.contextValid,
    hasExplicitCatalog,
    academicContext: ctxCheck.academicContext,
    validTpIds,
    tpByCanonicalId,
    tpByAliasKey,
    assessmentsById,
    assessmentValidationById,
    validRosterIds,
    recordsByStudentId,
    invalidContextRecordsByStudentId,
    syncedLegacySimulatedSkipped,
    baseDiagnostics,
    resolvedBobotPolicy,
  };
}

export function buildStudentContextFromIndex(
  index: PreparedClassCalculationIndex,
  siswaIdRaw: string,
  studentOverview?: ReadOnlyLedgerStudentOverview | null
): PreparedStudentCalculationContext {
  const siswaId = typeof siswaIdRaw === 'string' ? siswaIdRaw.trim() : '';
  const diagnostics: CalculationDiagnostic[] = [];

  for (const diag of index.baseDiagnostics) {
    if (!diag.siswaId || diag.siswaId === siswaId) {
      diagnostics.push(diag);
    }
  }

  let studentValid = Boolean(siswaId);
  if (!siswaId) {
    diagnostics.push({
      code: 'UNKNOWN_STUDENT_ID',
      severity: 'error',
      message: 'siswaId wajib diisi untuk menghitung nilai.',
    });
  } else if (studentOverview && studentOverview.siswaId !== siswaId) {
    studentValid = false;
    diagnostics.push({
      code: 'UNKNOWN_STUDENT_ID',
      severity: 'error',
      siswaId,
      message: `ReadOnlyLedgerStudentOverview milik "${studentOverview.siswaId}", tidak cocok dengan siswaId "${siswaId}".`,
    });
  } else if (index.validRosterIds && !index.validRosterIds.has(siswaId)) {
    studentValid = false;
    diagnostics.push({
      code: 'UNKNOWN_STUDENT_ID',
      severity: 'error',
      siswaId,
      message: `Siswa "${siswaId}" tidak ditemukan dalam daftar roster kelas aktif maupun arsip.`,
    });
  }

  const invalidContextRecords = index.invalidContextRecordsByStudentId.get(siswaId) || [];
  for (const badRec of invalidContextRecords) {
    diagnostics.push({
      code: 'INVALID_ACADEMIC_CONTEXT',
      severity: 'error',
      siswaId,
      assessmentId: badRec.assessmentId,
      recordId: badRec.id,
      message: `Catatan nilai "${badRec.id}" memiliki contextScopeKey "${badRec.contextScopeKey}" yang tidak cocok dengan konteks aktif "${index.academicContext?.scopeKey ?? ''}".`,
    });
  }

  const rawStudentRecords = index.recordsByStudentId.get(siswaId) || [];
  const validRecords = rawStudentRecords.map((rec) =>
    rec.recordGranularity
      ? rec
      : { ...rec, recordGranularity: resolveGradeRecordGranularity(rec) }
  );

  const legacySummaryRecords: GradeRecapRecord[] = [];
  const evidenceRecords: GradeRecapRecord[] = [];
  const reassessmentRecords: GradeRecapRecord[] = [];
  const ledgerNativeRecords: GradeRecapRecord[] = [];

  for (const rec of validRecords) {
    const gran = rec.recordGranularity || resolveGradeRecordGranularity(rec);
    if (gran === 'legacy_summary') {
      legacySummaryRecords.push(rec);
    } else if (gran === 'evidence_item') {
      evidenceRecords.push(rec);
    } else if (gran === 'reassessment') {
      reassessmentRecords.push(rec);
    } else {
      ledgerNativeRecords.push(rec);
    }
  }

  return {
    contextValid: index.contextValid && invalidContextRecords.length === 0,
    studentValid,
    hasExplicitCatalog: index.hasExplicitCatalog,
    siswaId,
    academicContext: index.academicContext,
    validTpIds: index.validTpIds,
    tpByCanonicalId: index.tpByCanonicalId,
    tpByAliasKey: index.tpByAliasKey,
    assessmentsById: index.assessmentsById,
    assessmentValidationById: index.assessmentValidationById,
    validRecords,
    legacySummaryRecords,
    evidenceRecords,
    reassessmentRecords,
    ledgerNativeRecords,
    invalidContextRecords,
    diagnostics,
    resolvedBobotPolicy: index.resolvedBobotPolicy,
  };
}

export function prepareStudentCalculationContext(
  params: GradeCalculationInputParams & { siswaId: string }
): PreparedStudentCalculationContext {
  const index = prepareClassCalculationIndex(params);
  return buildStudentContextFromIndex(index, params.siswaId, params.studentOverview);
}

function evaluateAttemptRecord(
  record: Readonly<GradeRecapRecord>,
  ctx: Pick<
    PreparedStudentCalculationContext,
    'tpByCanonicalId' | 'tpByAliasKey' | 'validTpIds'
  >,
  strictTpMembership: boolean
): AttemptEvaluationDetail {
  const granularity = resolveGradeRecordGranularity(record);
  const diagnostics: CalculationDiagnostic[] = [];
  let tpRelInvalid = false;

  if (!Array.isArray(record.tpIds)) {
    tpRelInvalid = true;
    diagnostics.push({
      code: 'INVALID_TP_RELATIONSHIP',
      severity: 'error',
      siswaId: record.siswaId,
      assessmentId: record.assessmentId,
      recordId: record.id,
      message: `Catatan "${record.id}" memiliki daftar tpIds yang tidak valid.`,
    });
  } else {
    for (const rawTpId of record.tpIds) {
      const resolvedTp = resolveCanonicalTpId(rawTpId, ctx.tpByCanonicalId, ctx.tpByAliasKey);
      if (!resolvedTp) {
        tpRelInvalid = true;
        diagnostics.push({
          code: 'INVALID_TP_RELATIONSHIP',
          severity: 'error',
          siswaId: record.siswaId,
          assessmentId: record.assessmentId,
          recordId: record.id,
          message: `Catatan "${record.id}" memiliki TP ID kosong.`,
        });
        break;
      }
      if (strictTpMembership && ctx.validTpIds && !ctx.validTpIds.has(resolvedTp)) {
        tpRelInvalid = true;
        diagnostics.push({
          code: 'INVALID_TP_RELATIONSHIP',
          severity: 'error',
          siswaId: record.siswaId,
          assessmentId: record.assessmentId,
          recordId: record.id,
          tpId: resolvedTp,
          message: `TP "${rawTpId}" pada catatan "${record.id}" tidak terdaftar di master TP aktif.`,
        });
      }
    }
  }

  const maxValid =
    typeof record.maxScore === 'number' && Number.isFinite(record.maxScore) && record.maxScore > 0;

  if (record.scoreStatus === 'scored') {
    const normRes = normalizeRawScore(record.rawScore, record.maxScore);
    if (!normRes.valid || normRes.normalizedScore === null) {
      diagnostics.push({
        code: 'INVALID_SCORE',
        severity: 'error',
        siswaId: record.siswaId,
        assessmentId: record.assessmentId,
        recordId: record.id,
        message: normRes.errorMessage || `Skor pada catatan "${record.id}" tidak valid.`,
      });
      return {
        record,
        granularity,
        scoreStatus: record.scoreStatus,
        rawScore: normRes.rawScore,
        maxScore: normRes.maxScore ?? 0,
        normalizedScore: null,
        isValidRecord: false,
        isEligibleScored: false,
        diagnostics,
      };
    }

    return {
      record,
      granularity,
      scoreStatus: record.scoreStatus,
      rawScore: normRes.rawScore,
      maxScore: record.maxScore,
      normalizedScore: normRes.normalizedScore,
      isValidRecord: !tpRelInvalid,
      isEligibleScored: !tpRelInvalid,
      diagnostics,
    };
  }

  if (record.rawScore !== null && record.rawScore !== undefined) {
    diagnostics.push({
      code: 'INVALID_SCORE',
      severity: 'error',
      siswaId: record.siswaId,
      assessmentId: record.assessmentId,
      recordId: record.id,
      message: `Catatan berstatus "${record.scoreStatus}" harus memiliki rawScore null (ditemukan ${String(record.rawScore)}).`,
    });
    return {
      record,
      granularity,
      scoreStatus: record.scoreStatus,
      rawScore: typeof record.rawScore === 'number' ? record.rawScore : null,
      maxScore: maxValid ? record.maxScore : 0,
      normalizedScore: null,
      isValidRecord: false,
      isEligibleScored: false,
      diagnostics,
    };
  }

  if (!maxValid) {
    diagnostics.push({
      code: 'INVALID_SCORE',
      severity: 'error',
      siswaId: record.siswaId,
      assessmentId: record.assessmentId,
      recordId: record.id,
      message: `maxScore (${String(record.maxScore)}) pada catatan "${record.id}" tidak valid.`,
    });
    return {
      record,
      granularity,
      scoreStatus: record.scoreStatus,
      rawScore: null,
      maxScore: 0,
      normalizedScore: null,
      isValidRecord: false,
      isEligibleScored: false,
      diagnostics,
    };
  }

  if (record.scoreStatus === 'absent') {
    diagnostics.push({
      code: 'ASSESSMENT_ABSENT',
      severity: 'info',
      siswaId: record.siswaId,
      assessmentId: record.assessmentId,
      recordId: record.id,
      message: `Siswa berhalangan/tidak mengikuti asesmen "${record.assessmentTitle || record.assessmentId}"; tidak diubah menjadi nol.`,
    });
  } else if (record.scoreStatus === 'exempt') {
    diagnostics.push({
      code: 'ASSESSMENT_EXEMPT',
      severity: 'info',
      siswaId: record.siswaId,
      assessmentId: record.assessmentId,
      recordId: record.id,
      message: `Siswa dikecualikan (exempt) dari asesmen "${record.assessmentTitle || record.assessmentId}".`,
    });
  } else if (record.scoreStatus === 'not_assessed') {
    diagnostics.push({
      code: 'MISSING_SCORE',
      severity: 'warning',
      siswaId: record.siswaId,
      assessmentId: record.assessmentId,
      recordId: record.id,
      message: `Nilai untuk asesmen "${record.assessmentTitle || record.assessmentId}" belum dinilai.`,
    });
  } else {
    diagnostics.push({
      code: 'INVALID_SCORE',
      severity: 'error',
      siswaId: record.siswaId,
      assessmentId: record.assessmentId,
      recordId: record.id,
      message: `Status nilai "${String(record.scoreStatus)}" tidak dikenali.`,
    });
    return {
      record,
      granularity,
      scoreStatus: record.scoreStatus,
      rawScore: null,
      maxScore: record.maxScore,
      normalizedScore: null,
      isValidRecord: false,
      isEligibleScored: false,
      diagnostics,
    };
  }

  return {
    record,
    granularity,
    scoreStatus: record.scoreStatus,
    rawScore: null,
    maxScore: record.maxScore,
    normalizedScore: null,
    isValidRecord: !tpRelInvalid,
    isEligibleScored: false,
    diagnostics,
  };
}

function compareAttemptsDeterministically(
  a: Readonly<GradeRecapRecord>,
  b: Readonly<GradeRecapRecord>
): number {
  const aIsRe =
    a.attemptRole === 'reassessment' || resolveGradeRecordGranularity(a) === 'reassessment';
  const bIsRe =
    b.attemptRole === 'reassessment' || resolveGradeRecordGranularity(b) === 'reassessment';
  if (aIsRe !== bIsRe) return aIsRe ? 1 : -1;

  const numA = Number.isFinite(a.attemptNumber) ? a.attemptNumber : aIsRe ? 2 : 1;
  const numB = Number.isFinite(b.attemptNumber) ? b.attemptNumber : bIsRe ? 2 : 1;
  if (numA !== numB) return numA - numB;

  const dateA = (a.assessmentDate || '').trim();
  const dateB = (b.assessmentDate || '').trim();
  if (dateA !== dateB) return dateA.localeCompare(dateB);

  const attemptCmp = (a.attemptId || '').localeCompare(b.attemptId || '');
  if (attemptCmp !== 0) return attemptCmp;

  return a.id.localeCompare(b.id);
}

function getCanonicalTpSetForRecord(
  record: Readonly<GradeRecapRecord>,
  tpByCanonicalId: ReadonlyMap<string, CustomTPItem>,
  tpByAliasKey: ReadonlyMap<string, CustomTPItem>
): string[] {
  if (!Array.isArray(record.tpIds)) return [];
  const out: string[] = [];
  for (const raw of record.tpIds) {
    const resolved = resolveCanonicalTpId(raw, tpByCanonicalId, tpByAliasKey);
    if (resolved && !out.includes(resolved)) out.push(resolved);
  }
  return out;
}

function doRecordsShareCompatibleTpLink(
  orig: Readonly<GradeRecapRecord>,
  reassess: Readonly<GradeRecapRecord>,
  tpByCanonicalId: ReadonlyMap<string, CustomTPItem>,
  tpByAliasKey: ReadonlyMap<string, CustomTPItem>
): boolean {
  const origTps = getCanonicalTpSetForRecord(orig, tpByCanonicalId, tpByAliasKey);
  const reTps = getCanonicalTpSetForRecord(reassess, tpByCanonicalId, tpByAliasKey);
  if (origTps.length > 0 && reTps.length > 0) {
    return reTps.some((tp) => origTps.includes(tp));
  }
  if (origTps.length === 0 && reTps.length === 0) {
    return orig.assessmentId === reassess.assessmentId;
  }
  return orig.assessmentId === reassess.assessmentId;
}

function resolveRootAnchorRecord(
  startRec: Readonly<GradeRecapRecord>,
  allById: ReadonlyMap<string, Readonly<GradeRecapRecord>>
): { root: Readonly<GradeRecapRecord>; cyclic: boolean } {
  let current = startRec;
  const visited = new Set<string>([startRec.id]);
  while (current.originalRecordId) {
    const nextId = current.originalRecordId.trim();
    if (!nextId) break;
    if (visited.has(nextId)) {
      return { root: current, cyclic: true };
    }
    const parent = allById.get(nextId);
    if (!parent) break;
    visited.add(nextId);
    current = parent;
  }
  return { root: current, cyclic: false };
}

export interface ReassessmentResolutionOutput {
  readonly chains: readonly ReassessmentChainResolution[];
  readonly consumedExternalOriginalIds: ReadonlySet<string>;
  readonly diagnostics: readonly CalculationDiagnostic[];
}

export function resolveReassessmentChains(
  records: readonly GradeRecapRecord[],
  options: {
    ctx: Pick<
      PreparedStudentCalculationContext,
      'tpByCanonicalId' | 'tpByAliasKey' | 'validTpIds' | 'siswaId'
    >;
    externalRecordsById?: ReadonlyMap<string, Readonly<GradeRecapRecord>>;
    strictTpMembership?: boolean;
  }
): ReassessmentResolutionOutput {
  const { ctx, externalRecordsById } = options;
  const strictTpMembership = options.strictTpMembership !== false;

  const localById = new Map<string, GradeRecapRecord>();
  for (const r of records) {
    localById.set(r.id, r);
  }
  const allKnownById = new Map<string, Readonly<GradeRecapRecord>>(localById);
  if (externalRecordsById) {
    for (const [id, r] of externalRecordsById.entries()) {
      if (!allKnownById.has(id)) allKnownById.set(id, r);
    }
  }

  const initialRecords: GradeRecapRecord[] = [];
  const reassessmentRecords: GradeRecapRecord[] = [];
  for (const rec of records) {
    const gran = resolveGradeRecordGranularity(rec);
    if (rec.attemptRole === 'reassessment' || gran === 'reassessment') {
      reassessmentRecords.push(rec);
    } else {
      initialRecords.push(rec);
    }
  }

  interface MutableChainBucket {
    chainId: string;
    anchorAssessmentId: string;
    anchorRecord: GradeRecapRecord | null;
    records: GradeRecapRecord[];
    extraDiagnostics: CalculationDiagnostic[];
    hasLinkError: boolean;
  }

  const chainBuckets = new Map<string, MutableChainBucket>();
  const bucketsByAssessmentId = new Map<string, MutableChainBucket[]>();
  const consumedExternalOriginalIds = new Set<string>();
  const globalDiagnostics: CalculationDiagnostic[] = [];

  for (const initRec of initialRecords) {
    const key = `chain_${initRec.id}`;
    const bucket: MutableChainBucket = {
      chainId: key,
      anchorAssessmentId: initRec.assessmentId,
      anchorRecord: initRec,
      records: [initRec],
      extraDiagnostics: [],
      hasLinkError: false,
    };
    chainBuckets.set(key, bucket);
    const list = bucketsByAssessmentId.get(initRec.assessmentId) || [];
    list.push(bucket);
    bucketsByAssessmentId.set(initRec.assessmentId, list);
  }

  for (const reRec of reassessmentRecords) {
    const origId = reRec.originalRecordId?.trim();
    if (origId) {
      const directTarget = allKnownById.get(origId);
      if (!directTarget) {
        const isolatedKey = `chain_broken_${reRec.id}`;
        const diag: CalculationDiagnostic = {
          code: 'INVALID_TP_RELATIONSHIP',
          severity: 'error',
          siswaId: reRec.siswaId,
          assessmentId: reRec.assessmentId,
          recordId: reRec.id,
          message: `Reassessment "${reRec.id}" merujuk originalRecordId "${origId}" yang tidak ditemukan.`,
        };
        chainBuckets.set(isolatedKey, {
          chainId: isolatedKey,
          anchorAssessmentId: reRec.assessmentId,
          anchorRecord: null,
          records: [reRec],
          extraDiagnostics: [diag],
          hasLinkError: true,
        });
        continue;
      }

      if (
        directTarget.siswaId !== reRec.siswaId ||
        directTarget.contextScopeKey !== reRec.contextScopeKey ||
        !doRecordsShareCompatibleTpLink(directTarget, reRec, ctx.tpByCanonicalId, ctx.tpByAliasKey)
      ) {
        const isolatedKey = `chain_cross_link_${reRec.id}`;
        const diag: CalculationDiagnostic = {
          code: 'INVALID_TP_RELATIONSHIP',
          severity: 'error',
          siswaId: reRec.siswaId,
          assessmentId: reRec.assessmentId,
          recordId: reRec.id,
          relatedRecordIds: [directTarget.id],
          message: `Reassessment "${reRec.id}" tidak dapat menaut ke "${directTarget.id}" karena berbeda siswa, konteks, atau TP/asesmen yang diukur.`,
        };
        chainBuckets.set(isolatedKey, {
          chainId: isolatedKey,
          anchorAssessmentId: reRec.assessmentId,
          anchorRecord: null,
          records: [reRec],
          extraDiagnostics: [diag],
          hasLinkError: true,
        });
        continue;
      }

      const { root, cyclic } = resolveRootAnchorRecord(reRec, allKnownById);
      if (cyclic) {
        const isolatedKey = `chain_cycle_${reRec.id}`;
        chainBuckets.set(isolatedKey, {
          chainId: isolatedKey,
          anchorAssessmentId: reRec.assessmentId,
          anchorRecord: null,
          records: [reRec],
          extraDiagnostics: [
            {
              code: 'INVALID_TP_RELATIONSHIP',
              severity: 'error',
              siswaId: reRec.siswaId,
              assessmentId: reRec.assessmentId,
              recordId: reRec.id,
              message: `Tautan originalRecordId pada reassessment "${reRec.id}" membentuk siklus.`,
            },
          ],
          hasLinkError: true,
        });
        continue;
      }

      const targetChainKey = `chain_${root.id}`;
      let targetBucket = chainBuckets.get(targetChainKey);
      if (!targetBucket && externalRecordsById?.has(root.id)) {
        const extRoot = externalRecordsById.get(root.id)!;
        consumedExternalOriginalIds.add(extRoot.id);
        targetBucket = {
          chainId: targetChainKey,
          anchorAssessmentId: extRoot.assessmentId,
          anchorRecord: extRoot,
          records: [extRoot],
          extraDiagnostics: [],
          hasLinkError: false,
        };
        chainBuckets.set(targetChainKey, targetBucket);
      }

      if (targetBucket) {
        targetBucket.records.push(reRec);
        continue;
      }

      const fallbackKey = `chain_unanchored_${root.id}`;
      let fbBucket = chainBuckets.get(fallbackKey);
      if (!fbBucket) {
        fbBucket = {
          chainId: fallbackKey,
          anchorAssessmentId: reRec.assessmentId,
          anchorRecord: null,
          records: [],
          extraDiagnostics: [],
          hasLinkError: false,
        };
        chainBuckets.set(fallbackKey, fbBucket);
      }
      fbBucket.records.push(reRec);
      continue;
    }

    // Reassessment without explicit originalRecordId
    const sameAssessmentInitials = (bucketsByAssessmentId.get(reRec.assessmentId) || []).filter(
      (b) =>
        b.anchorRecord &&
        doRecordsShareCompatibleTpLink(
          b.anchorRecord,
          reRec,
          ctx.tpByCanonicalId,
          ctx.tpByAliasKey
        )
    );

    if (sameAssessmentInitials.length === 1) {
      sameAssessmentInitials[0].records.push(reRec);
    } else if (sameAssessmentInitials.length > 1) {
      const isolatedKey = `chain_ambig_${reRec.id}`;
      chainBuckets.set(isolatedKey, {
        chainId: isolatedKey,
        anchorAssessmentId: reRec.assessmentId,
        anchorRecord: null,
        records: [reRec],
        extraDiagnostics: [
          {
            code: 'AMBIGUOUS_ASSESSMENT_COMPONENTS',
            severity: 'error',
            siswaId: reRec.siswaId,
            assessmentId: reRec.assessmentId,
            recordId: reRec.id,
            relatedRecordIds: sameAssessmentInitials.map((b) => b.anchorRecord!.id),
            message: `Reassessment "${reRec.id}" tidak memiliki originalRecordId dan cocok dengan lebih dari satu catatan awal pada asesmen "${reRec.assessmentId}".`,
          },
        ],
        hasLinkError: true,
      });
    } else {
      const reTps = getCanonicalTpSetForRecord(
        reRec,
        ctx.tpByCanonicalId,
        ctx.tpByAliasKey
      ).sort();
      const standaloneKey = `chain_reonly_${reRec.assessmentId}::${hashIdentifier32(reTps.join('|'))}`;
      let stBucket = chainBuckets.get(standaloneKey);
      if (!stBucket) {
        stBucket = {
          chainId: standaloneKey,
          anchorAssessmentId: reRec.assessmentId,
          anchorRecord: null,
          records: [],
          extraDiagnostics: [],
          hasLinkError: false,
        };
        chainBuckets.set(standaloneKey, stBucket);
      }
      stBucket.records.push(reRec);
    }
  }

  const resolvedChains: ReassessmentChainResolution[] = [];
  const sortedBuckets = Array.from(chainBuckets.values()).sort((a, b) =>
    a.chainId.localeCompare(b.chainId)
  );

  for (const bucket of sortedBuckets) {
    const sortedRecords = [...bucket.records].sort(compareAttemptsDeterministically);
    const attemptDetails = sortedRecords.map((rec) =>
      evaluateAttemptRecord(rec, ctx, strictTpMembership)
    );

    let selectedValidIdx = -1;
    for (let i = attemptDetails.length - 1; i >= 0; i--) {
      if (attemptDetails[i].isEligibleScored) {
        selectedValidIdx = i;
        break;
      }
    }

    const chainDiagnostics: CalculationDiagnostic[] = [...bucket.extraDiagnostics];
    const originalDetail =
      attemptDetails.find(
        (d) => d.record.attemptRole !== 'reassessment' && d.granularity !== 'reassessment'
      ) || null;
    const reassessmentDetails = attemptDetails.filter(
      (d) => d !== originalDetail && (d.record.attemptRole === 'reassessment' || d.granularity === 'reassessment')
    );

    const tpIdSet = new Set<string>();
    for (const det of attemptDetails) {
      for (const tp of getCanonicalTpSetForRecord(
        det.record,
        ctx.tpByCanonicalId,
        ctx.tpByAliasKey
      )) {
        tpIdSet.add(tp);
      }
    }
    const chainTpIds = Array.from(tpIdSet);

    if (bucket.hasLinkError) {
      for (const det of attemptDetails) {
        chainDiagnostics.push(...det.diagnostics);
      }
      const lastDet = attemptDetails[attemptDetails.length - 1] || null;
      resolvedChains.push({
        chainId: bucket.chainId,
        anchorAssessmentId: bucket.anchorAssessmentId,
        tpIds: chainTpIds,
        originalRecord: originalDetail ? originalDetail.record : null,
        reassessmentRecords: reassessmentDetails.map((d) => d.record),
        allAttempts: attemptDetails,
        selectedRecord: lastDet ? lastDet.record : null,
        selectedAttemptRole: lastDet ? lastDet.record.attemptRole : null,
        selectedScoreStatus: lastDet ? lastDet.scoreStatus : null,
        selectedRawScore: null,
        selectedMaxScore: lastDet ? lastDet.maxScore : null,
        selectedNormalizedScore: null,
        selectedGranularity: lastDet ? lastDet.granularity : null,
        supersededRecordIds: [],
        reassessmentSelected: false,
        fallbackUsedAfterInvalidReassessment: false,
        hasBlockingInvalidScore: true,
        selectionReason:
          bucket.extraDiagnostics[0]?.message ||
          'Rantai reassessment ditolak karena relasi/komponen tidak valid.',
        diagnostics: chainDiagnostics,
      });
      globalDiagnostics.push(...chainDiagnostics);
      continue;
    }

    if (selectedValidIdx >= 0) {
      const chosen = attemptDetails[selectedValidIdx];
      let fallbackUsedAfterInvalidReassessment = false;

      for (let i = 0; i < attemptDetails.length; i++) {
        const det = attemptDetails[i];
        if (i > selectedValidIdx) {
          for (const d of det.diagnostics) {
            if (!det.isValidRecord && d.code === 'INVALID_SCORE') {
              fallbackUsedAfterInvalidReassessment = true;
              chainDiagnostics.push({
                ...d,
                severity: 'warning',
                message: `${d.message} (Nilai valid sebelumnya "${chosen.record.id}" tetap dipertahankan).`,
              });
            } else {
              chainDiagnostics.push(d);
            }
          }
        } else if (i === selectedValidIdx) {
          chainDiagnostics.push(...det.diagnostics);
        }
      }

      const chosenIsReassessment =
        chosen.record.attemptRole === 'reassessment' || chosen.granularity === 'reassessment';
      const supersededRecordIds = attemptDetails
        .filter((_, idx) => idx !== selectedValidIdx)
        .map((d) => d.record.id);

      let selectionReason: string;
      if (chosenIsReassessment) {
        selectionReason = fallbackUsedAfterInvalidReassessment
          ? `Memilih reassessment valid terbaru "${chosen.record.id}" (percobaan #${chosen.record.attemptNumber}) menggantikan nilai sebelumnya; percobaan berikutnya tidak valid dan diabaikan.`
          : `Memilih reassessment valid terbaru "${chosen.record.id}" (percobaan #${chosen.record.attemptNumber}) menggantikan nilai sebelumnya.`;
        chainDiagnostics.push({
          code: 'REASSESSMENT_SELECTED',
          severity: 'info',
          siswaId: chosen.record.siswaId,
          assessmentId: bucket.anchorAssessmentId,
          recordId: chosen.record.id,
          tpId: chainTpIds.length === 1 ? chainTpIds[0] : undefined,
          relatedRecordIds: supersededRecordIds,
          message: selectionReason,
        });
      } else if (reassessmentDetails.length > 0) {
        selectionReason = fallbackUsedAfterInvalidReassessment
          ? `Mempertahankan nilai awal valid "${chosen.record.id}" karena reassessment berikutnya tidak valid.`
          : `Mempertahankan nilai awal valid "${chosen.record.id}" karena reassessment belum memiliki skor valid.`;
      } else {
        selectionReason = `Menggunakan catatan penilaian tunggal "${chosen.record.id}".`;
      }

      resolvedChains.push({
        chainId: bucket.chainId,
        anchorAssessmentId: bucket.anchorAssessmentId,
        tpIds: chainTpIds,
        originalRecord: originalDetail ? originalDetail.record : null,
        reassessmentRecords: reassessmentDetails.map((d) => d.record),
        allAttempts: attemptDetails,
        selectedRecord: chosen.record,
        selectedAttemptRole: chosen.record.attemptRole,
        selectedScoreStatus: chosen.scoreStatus,
        selectedRawScore: chosen.rawScore,
        selectedMaxScore: chosen.maxScore,
        selectedNormalizedScore: chosen.normalizedScore,
        selectedGranularity: chosen.granularity,
        supersededRecordIds,
        reassessmentSelected: chosenIsReassessment,
        fallbackUsedAfterInvalidReassessment,
        hasBlockingInvalidScore: false,
        selectionReason,
        diagnostics: chainDiagnostics,
      });
      globalDiagnostics.push(...chainDiagnostics);
    } else {
      const anyInvalidRecord = attemptDetails.some((d) => !d.isValidRecord);
      for (const det of attemptDetails) {
        chainDiagnostics.push(...det.diagnostics);
      }
      const lastDet = attemptDetails[attemptDetails.length - 1] || null;
      const reason = anyInvalidRecord
        ? `Tidak ada skor valid pada rantai "${bucket.chainId}" dan terdapat skor/relasi tidak valid.`
        : `Semua percobaan pada rantai "${bucket.chainId}" belum memiliki skor (${lastDet?.scoreStatus || 'not_assessed'}).`;

      resolvedChains.push({
        chainId: bucket.chainId,
        anchorAssessmentId: bucket.anchorAssessmentId,
        tpIds: chainTpIds,
        originalRecord: originalDetail ? originalDetail.record : null,
        reassessmentRecords: reassessmentDetails.map((d) => d.record),
        allAttempts: attemptDetails,
        selectedRecord: lastDet ? lastDet.record : null,
        selectedAttemptRole: lastDet ? lastDet.record.attemptRole : null,
        selectedScoreStatus: lastDet ? lastDet.scoreStatus : null,
        selectedRawScore: null,
        selectedMaxScore: lastDet ? lastDet.maxScore : null,
        selectedNormalizedScore: null,
        selectedGranularity: lastDet ? lastDet.granularity : null,
        supersededRecordIds: attemptDetails.slice(0, -1).map((d) => d.record.id),
        reassessmentSelected: false,
        fallbackUsedAfterInvalidReassessment: false,
        hasBlockingInvalidScore: anyInvalidRecord,
        selectionReason: reason,
        diagnostics: chainDiagnostics,
      });
      globalDiagnostics.push(...chainDiagnostics);
    }
  }

  return {
    chains: resolvedChains,
    consumedExternalOriginalIds,
    diagnostics: globalDiagnostics,
  };
}

export function validateRecordTpAgainstAssessment(
  record: Readonly<GradeRecapRecord>,
  assessment: GradeAssessmentDefinition | undefined,
  ctx: Pick<PreparedStudentCalculationContext, 'tpByCanonicalId' | 'tpByAliasKey'>
): CalculationDiagnostic | null {
  if (!assessment || !Array.isArray(assessment.tpIds) || assessment.tpIds.length === 0) {
    return null;
  }
  const assessmentTpSet = new Set(
    assessment.tpIds
      .map((id) => resolveCanonicalTpId(id, ctx.tpByCanonicalId, ctx.tpByAliasKey))
      .filter(Boolean)
  );
  const recordTpIds = getCanonicalTpSetForRecord(
    record,
    ctx.tpByCanonicalId,
    ctx.tpByAliasKey
  );
  for (const tp of recordTpIds) {
    if (!assessmentTpSet.has(tp)) {
      return {
        code: 'INVALID_TP_RELATIONSHIP',
        severity: 'error',
        siswaId: record.siswaId,
        assessmentId: record.assessmentId,
        recordId: record.id,
        tpId: tp,
        message: `Catatan "${record.id}" mencantumkan TP "${tp}" yang tidak termasuk dalam definisi asesmen "${assessment.id}".`,
      };
    }
  }
  return null;
}

export function resolveStudentTargetIdsForBatch(params: {
  explicitIds?: readonly string[];
  includeArchived?: boolean;
  kelasHarian?: KelasHarianData | null;
  recordsByStudentId: ReadonlyMap<string, readonly GradeRecapRecord[]>;
}): string[] {
  if (params.explicitIds && params.explicitIds.length > 0) {
    return Array.from(new Set(params.explicitIds.map((id) => id.trim()).filter(Boolean)));
  }
  if (params.kelasHarian) {
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const s of params.kelasHarian.daftarSiswa || []) {
      if (s?.id && !seen.has(s.id)) {
        seen.add(s.id);
        ids.push(s.id);
      }
    }
    if (params.includeArchived) {
      for (const s of params.kelasHarian.archivedSiswa || []) {
        if (s?.id && !seen.has(s.id)) {
          seen.add(s.id);
          ids.push(s.id);
        }
      }
    }
    return ids;
  }
  return Array.from(params.recordsByStudentId.keys()).sort();
}
