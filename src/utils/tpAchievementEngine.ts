import type {
  BobotNilaiKebijakan,
  PredikatKKTP,
  StatusKetercapaianBukti,
} from '../types/kelasHarian';
import type {
  GradeAssessmentDefinition,
  GradeRecapRecord,
  GradeRecordGranularity,
} from '../types/gradeRecapLedger';
import type {
  CalculationDiagnostic,
  ClassTPAchievementCalculationResult,
  ClassTPAchievementParams,
  GradeCalculationInputParams,
  KKTPReferenceInfo,
  PreparedStudentCalculationContext,
  ReassessmentChainResolution,
  StudentAllTPAchievementsParams,
  StudentAllTPAchievementsResult,
  StudentTPAchievementParams,
  TPAchievementClassification,
  TPAchievementResult,
  TPCompletenessStatus,
  TPEvidenceBreakdownItem,
} from '../types/gradeCalculation';
import {
  GRADE_CALCULATION_POLICY_VERSION,
  buildStudentContextFromIndex,
  getAssessmentConfiguredWeight,
  isValidConfiguredWeight,
  prepareClassCalculationIndex,
  prepareStudentCalculationContext,
  resolveCanonicalTpId,
  resolveDecimalPlaces,
  resolveReassessmentChains,
  resolveStudentTargetIdsForBatch,
  resolveWeightedAggregation,
  roundCalculationScore,
  snapFloatEpsilonForThreshold,
  validateRecordTpAgainstAssessment,
  type WeightedUnitInput,
} from './gradeCalculationAdapter';
import {
  classifyMasteryStatusKKTP,
  classifyPredikatKKTPWithThreshold,
  computeDynamicKKTPBands,
  resolveEffectiveKKTPThreshold,
} from './learningMasteryEngine';
import type { CustomTPItem, SchoolProfile } from './schoolProfileStorage';

function dedupDiagnostics(
  diagnostics: readonly CalculationDiagnostic[]
): readonly CalculationDiagnostic[] {
  const seen = new Set<string>();
  const out: CalculationDiagnostic[] = [];
  for (const d of diagnostics) {
    const key = `${d.code}::${d.severity}::${d.siswaId || ''}::${d.assessmentId || ''}::${d.recordId || ''}::${d.tpId || ''}::${d.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(d);
    }
  }
  return out;
}

function isValidKKTPNumber(val: unknown): boolean {
  return (
    typeof val === 'number' &&
    Number.isFinite(val) &&
    Math.round(val) >= 1 &&
    Math.round(val) <= 100
  );
}

function resolveKKTPReferenceInfo(
  tp?: Pick<CustomTPItem, 'kktpMinTuntas'> | null,
  bobotPolicy?: Partial<BobotNilaiKebijakan> | null,
  schoolProfile?: Pick<SchoolProfile, 'kktpMinTuntas'> | null
): KKTPReferenceInfo {
  const threshold = resolveEffectiveKKTPThreshold({ tp, bobotPolicy, schoolProfile });
  let source: KKTPReferenceInfo['source'] = 'default';
  if (isValidKKTPNumber(tp?.kktpMinTuntas)) {
    source = 'tp';
  } else if (isValidKKTPNumber(bobotPolicy?.kktpMinTuntas)) {
    source = 'class_policy';
  } else if (isValidKKTPNumber(schoolProfile?.kktpMinTuntas)) {
    source = 'school_profile';
  }
  return {
    threshold,
    source,
    bands: Object.freeze(computeDynamicKKTPBands(threshold)),
  };
}

function isLegacyEvidenceChain(chain: ReassessmentChainResolution): boolean {
  return chain.allAttempts.every(
    (att) =>
      att.granularity === 'evidence_item' ||
      att.record.sourceRef?.module === 'kelas_harian_bukti' ||
      att.record.sourceRef?.module === 'kelas_harian_remedial'
  );
}

function buildChainFallbackPlaceholder(
  rec: Readonly<GradeRecapRecord>,
  chainIdPrefix: string
): ReassessmentChainResolution {
  return {
    chainId: `${chainIdPrefix}_${rec.id}`,
    anchorAssessmentId: rec.assessmentId,
    tpIds: [...rec.tpIds],
    originalRecord: rec,
    reassessmentRecords: [],
    allAttempts: [],
    selectedRecord: rec,
    selectedAttemptRole: rec.attemptRole,
    selectedScoreStatus: rec.scoreStatus,
    selectedRawScore: rec.rawScore,
    selectedMaxScore: rec.maxScore,
    selectedNormalizedScore: null,
    selectedGranularity: (rec.recordGranularity || 'legacy_summary') as GradeRecordGranularity,
    supersededRecordIds: [],
    reassessmentSelected: false,
    fallbackUsedAfterInvalidReassessment: false,
    hasBlockingInvalidScore: false,
    selectionReason: 'Ringkasan legacy dikecualikan karena bukti terperinci sudah tersedia.',
    diagnostics: [],
  };
}

function doesRecordTouchCanonicalTp(
  record: Readonly<GradeRecapRecord>,
  canonicalTpId: string,
  tpObj: CustomTPItem | null,
  ctx: PreparedStudentCalculationContext
): boolean {
  if (!Array.isArray(record.tpIds)) return false;
  for (const raw of record.tpIds) {
    const resolved = resolveCanonicalTpId(raw, ctx.tpByCanonicalId, ctx.tpByAliasKey);
    if (resolved === canonicalTpId) return true;
    if (tpObj?.kode && raw.trim().toLowerCase() === tpObj.kode.trim().toLowerCase() && !ctx.validTpIds) {
      return true;
    }
  }
  return false;
}

function doesChainTouchTargetTp(
  chain: ReassessmentChainResolution,
  canonicalTpId: string,
  tpObj: CustomTPItem | null,
  ctx: PreparedStudentCalculationContext
): boolean {
  if (chain.tpIds.includes(canonicalTpId)) return true;
  if (
    chain.allAttempts.some((att) =>
      doesRecordTouchCanonicalTp(att.record, canonicalTpId, tpObj, ctx)
    )
  ) {
    return true;
  }
  // Catch records whose assessment definition targets this TP even if the record's tpIds omitted or mismatched it
  const assessDef = ctx.assessmentsById.get(chain.anchorAssessmentId);
  if (assessDef && Array.isArray(assessDef.tpIds)) {
    const assessHasTarget = assessDef.tpIds.some(
      (id) => resolveCanonicalTpId(id, ctx.tpByCanonicalId, ctx.tpByAliasKey) === canonicalTpId
    );
    if (
      assessHasTarget &&
      chain.allAttempts.some((att) => validateRecordTpAgainstAssessment(att.record, assessDef, ctx) !== null)
    ) {
      return true;
    }
  }
  return false;
}

function calculateStudentTPAchievementFromContext(
  ctx: PreparedStudentCalculationContext,
  params: GradeCalculationInputParams & { tpId?: string; tp?: CustomTPItem | null },
  cachedNonSummaryResolution?: ReturnType<typeof resolveReassessmentChains>
): TPAchievementResult {
  const policy = params.policy;
  const strictTpMembership = policy?.strictTpMembership !== false;

  const rawRequested = (params.tp?.id || params.tpId || params.tp?.kode || '').trim();
  const canonicalTpId = rawRequested
    ? resolveCanonicalTpId(rawRequested, ctx.tpByCanonicalId, ctx.tpByAliasKey)
    : '';
  const matchedTp =
    (canonicalTpId ? ctx.tpByCanonicalId.get(canonicalTpId) : undefined) ||
    params.tp ||
    null;

  const kktp = resolveKKTPReferenceInfo(
    matchedTp,
    ctx.resolvedBobotPolicy,
    params.schoolProfile
  );

  const emptyResult = (
    completeness: TPCompletenessStatus,
    diagnostics: readonly CalculationDiagnostic[],
    classification: TPAchievementClassification = 'insufficient_evidence'
  ): TPAchievementResult => ({
    policyVersion: GRADE_CALCULATION_POLICY_VERSION,
    siswaId: ctx.siswaId,
    academicContext: ctx.academicContext,
    tpId: canonicalTpId || rawRequested,
    tpKode: matchedTp?.kode,
    tpDescription: matchedTp?.tujuanPembelajaran || matchedTp?.materiPokok,
    achievementScore: null,
    unroundedAchievementScore: null,
    masteryStatus: 'Belum Dinilai',
    predikatKKTP: 'Belum Dinilai',
    achievementClassification: classification,
    completeness,
    kktp,
    evidenceCount: 0,
    excludedEvidenceCount: 0,
    usedLegacySummaryFallback: false,
    weightingMode: 'not_applicable',
    appliedTotalWeight: 0,
    selectedEvidence: [],
    excludedEvidence: [],
    diagnostics: dedupDiagnostics(diagnostics),
  });

  const relevantContextDiagnostics = ctx.diagnostics.filter((d) => {
    if (!d.tpId) return true;
    const dCanon = resolveCanonicalTpId(d.tpId, ctx.tpByCanonicalId, ctx.tpByAliasKey);
    if (dCanon === canonicalTpId || d.tpId.trim() === rawRequested) return true;
    if (matchedTp?.kode && d.tpId.trim().toLowerCase() === matchedTp.kode.trim().toLowerCase()) {
      return true;
    }
    return false;
  });

  if (!ctx.contextValid) {
    return emptyResult('invalid_context', relevantContextDiagnostics);
  }

  if (!ctx.studentValid) {
    return emptyResult('invalid_data', relevantContextDiagnostics);
  }

  if (!rawRequested) {
    return emptyResult('invalid_data', [
      ...relevantContextDiagnostics,
      {
        code: 'INVALID_TP_RELATIONSHIP',
        severity: 'error',
        siswaId: ctx.siswaId,
        message: 'Target TP wajib diisi (tpId atau tp) untuk menghitung ketercapaian TP.',
      },
    ]);
  }

  const tpExistsInMaster =
    !ctx.validTpIds || !strictTpMembership || ctx.validTpIds.has(canonicalTpId);
  if (!tpExistsInMaster) {
    return emptyResult('invalid_data', [
      ...relevantContextDiagnostics,
      {
        code: 'INVALID_TP_RELATIONSHIP',
        severity: 'error',
        siswaId: ctx.siswaId,
        tpId: rawRequested,
        message: `TP "${rawRequested}" tidak terdaftar pada daftar Tujuan Pembelajaran aktif.`,
      },
    ]);
  }

  const nonSummaryRecords: GradeRecapRecord[] = [
    ...ctx.evidenceRecords,
    ...ctx.reassessmentRecords,
    ...ctx.ledgerNativeRecords,
  ];
  const legacySummaryById = new Map<string, GradeRecapRecord>(
    ctx.legacySummaryRecords.map((r) => [r.id, r])
  );

  const nonSummaryResolution =
    cachedNonSummaryResolution ||
    resolveReassessmentChains(nonSummaryRecords, {
      ctx,
      externalRecordsById: legacySummaryById,
      strictTpMembership,
    });

  const tpDetailedChains = nonSummaryResolution.chains.filter((chain) =>
    doesChainTouchTargetTp(chain, canonicalTpId, matchedTp, ctx)
  );

  const tpDiagnostics: CalculationDiagnostic[] = [...relevantContextDiagnostics];
  for (const chain of tpDetailedChains) {
    tpDiagnostics.push(...chain.diagnostics);
  }

  const detailedAssessmentIds = new Set<string>();
  let hasValidDetailedLegacyEvidenceOnTp = false;

  for (const chain of tpDetailedChains) {
    if (chain.selectedNormalizedScore !== null) {
      detailedAssessmentIds.add(chain.anchorAssessmentId);
      for (const att of chain.allAttempts) {
        detailedAssessmentIds.add(att.record.assessmentId);
      }
      const isLegacyEv = chain.allAttempts.some(
        (att) =>
          att.granularity === 'evidence_item' ||
          att.record.sourceRef?.module === 'kelas_harian_bukti' ||
          att.record.sourceRef?.module === 'kelas_harian_remedial'
      );
      if (isLegacyEv) {
        hasValidDetailedLegacyEvidenceOnTp = true;
      }
    }
  }

  const excludedEvidence: TPEvidenceBreakdownItem[] = [];
  const activeLegacySummaryCandidates: GradeRecapRecord[] = [];

  for (const sumRec of ctx.legacySummaryRecords) {
    if (nonSummaryResolution.consumedExternalOriginalIds.has(sumRec.id)) {
      continue;
    }
    if (!doesRecordTouchCanonicalTp(sumRec, canonicalTpId, matchedTp, ctx)) {
      continue;
    }

    const assessmentDef = ctx.assessmentsById.get(sumRec.assessmentId);
    const title = assessmentDef?.title || sumRec.assessmentTitle || sumRec.assessmentId;
    const weightMeta = getAssessmentConfiguredWeight(
      sumRec.assessmentId,
      ctx.assessmentsById,
      policy
    );
    const sameAssessmentSuperseded = detailedAssessmentIds.has(sumRec.assessmentId);
    const isLegacyFormatifCovered =
      sumRec.sourceRef?.module === 'kelas_harian_formatif' && hasValidDetailedLegacyEvidenceOnTp;

    if (sameAssessmentSuperseded || isLegacyFormatifCovered) {
      const reason = `Ringkasan legacy "${sumRec.id}" untuk TP "${canonicalTpId}" dikecualikan agar tidak terhitung ganda dengan bukti penilaian terperinci.`;
      tpDiagnostics.push({
        code: 'DUPLICATE_EVIDENCE_EXCLUDED',
        severity: 'info',
        siswaId: ctx.siswaId,
        assessmentId: sumRec.assessmentId,
        recordId: sumRec.id,
        tpId: canonicalTpId,
        message: reason,
      });
      excludedEvidence.push({
        assessmentId: sumRec.assessmentId,
        assessmentTitle: title,
        selectedRecord: sumRec,
        originalRecord: sumRec,
        reassessmentRecords: [],
        reassessmentResolution: buildChainFallbackPlaceholder(sumRec, 'excluded_summary'),
        sourceType: sumRec.sourceType,
        granularity: 'legacy_summary',
        rawScore: sumRec.rawScore,
        maxScore: sumRec.maxScore,
        normalizedScore: null,
        configuredWeight: weightMeta.configuredWeight,
        appliedWeight: null,
        weightedContribution: null,
        included: false,
        inclusionStatus: 'excluded_duplicate_legacy_summary',
        exclusionReason: reason,
      });
      continue;
    }

    activeLegacySummaryCandidates.push(sumRec);
  }

  const legacyFallbackResolution = resolveReassessmentChains(activeLegacySummaryCandidates, {
    ctx,
    strictTpMembership,
  });
  tpDiagnostics.push(...legacyFallbackResolution.diagnostics);

  interface ActiveTpChainEntry {
    readonly chain: ReassessmentChainResolution;
    readonly isLegacyFallback: boolean;
  }

  const allActiveEntries: ActiveTpChainEntry[] = [
    ...tpDetailedChains.map((chain) => ({ chain, isLegacyFallback: false })),
    ...legacyFallbackResolution.chains.map((chain) => ({ chain, isLegacyFallback: true })),
  ];

  // Validate definitions, TP relationships, weights, and component ambiguity on all active TP chains
  const chainsByAssessmentId = new Map<string, ActiveTpChainEntry[]>();
  const validEntries: ActiveTpChainEntry[] = [];

  for (const entry of allActiveEntries) {
    const { chain } = entry;
    const assessmentId = chain.anchorAssessmentId;
    const assessmentDef = ctx.assessmentsById.get(assessmentId);
    const weightMeta = getAssessmentConfiguredWeight(assessmentId, ctx.assessmentsById, policy);
    const representative = chain.selectedRecord || chain.allAttempts[0]?.record;
    if (!representative) continue;
    const title = assessmentDef?.title || representative.assessmentTitle || assessmentId;

    const toExcludedItem = (
      inclusionStatus: TPEvidenceBreakdownItem['inclusionStatus'],
      reason: string
    ): TPEvidenceBreakdownItem => ({
      assessmentId,
      assessmentTitle: title,
      selectedRecord: representative,
      originalRecord: chain.originalRecord,
      reassessmentRecords: chain.reassessmentRecords,
      reassessmentResolution: chain,
      sourceType: representative.sourceType,
      granularity: (chain.selectedGranularity || 'assessment_record') as GradeRecordGranularity,
      rawScore: chain.selectedRawScore,
      maxScore: chain.selectedMaxScore,
      normalizedScore: null,
      configuredWeight: weightMeta.configuredWeight,
      appliedWeight: null,
      weightedContribution: null,
      included: false,
      inclusionStatus,
      exclusionReason: reason,
    });

    if (ctx.hasExplicitCatalog) {
      const defVal = ctx.assessmentValidationById.get(assessmentId);
      if (!assessmentDef || !defVal || !defVal.valid) {
        const reason = !assessmentDef
          ? `Definisi asesmen "${assessmentId}" tidak ditemukan di ledger.`
          : `Definisi asesmen "${assessmentId}" tidak valid: ${defVal?.errors.join(' ') || ''}`;
        tpDiagnostics.push({
          code: 'INVALID_ASSESSMENT_DEFINITION',
          severity: 'error',
          siswaId: ctx.siswaId,
          assessmentId,
          recordId: representative.id,
          tpId: canonicalTpId,
          message: reason,
        });
        excludedEvidence.push(toExcludedItem('excluded_invalid_assessment', reason));
        continue;
      }
    }

    let tpRelDiag: CalculationDiagnostic | null = null;
    for (const att of chain.allAttempts) {
      const mismatch = validateRecordTpAgainstAssessment(att.record, assessmentDef, ctx);
      if (mismatch) {
        tpRelDiag = mismatch;
        break;
      }
      if (
        Array.isArray(att.record.tpIds) &&
        att.record.tpIds.length === 0 &&
        assessmentDef &&
        Array.isArray(assessmentDef.tpIds) &&
        assessmentDef.tpIds.length > 0
      ) {
        tpRelDiag = {
          code: 'INVALID_TP_RELATIONSHIP',
          severity: 'error',
          siswaId: ctx.siswaId,
          assessmentId,
          recordId: att.record.id,
          tpId: canonicalTpId,
          message: `Catatan "${att.record.id}" tidak mencantumkan TP padahal asesmen "${assessmentId}" terpetakan ke TP.`,
        };
        break;
      }
    }
    if (tpRelDiag) {
      tpDiagnostics.push(tpRelDiag);
      excludedEvidence.push(toExcludedItem('excluded_invalid_tp_relationship', tpRelDiag.message));
      continue;
    }

    if (
      chain.hasBlockingInvalidScore &&
      chain.diagnostics.some((d) => d.code === 'INVALID_TP_RELATIONSHIP')
    ) {
      excludedEvidence.push(
        toExcludedItem('excluded_invalid_tp_relationship', chain.selectionReason)
      );
      continue;
    }

    if (weightMeta.hasConfiguredWeight && !isValidConfiguredWeight(weightMeta.rawValue)) {
      const reason = `Bobot asesmen "${assessmentId}" (${String(weightMeta.rawValue)}) tidak valid; bobot harus bernilai > 0.`;
      tpDiagnostics.push({
        code: 'INVALID_WEIGHT',
        severity: 'error',
        siswaId: ctx.siswaId,
        assessmentId,
        recordId: representative.id,
        tpId: canonicalTpId,
        message: reason,
      });
      excludedEvidence.push(toExcludedItem('excluded_invalid_weight', reason));
      continue;
    }

    const list = chainsByAssessmentId.get(assessmentId) || [];
    list.push(entry);
    chainsByAssessmentId.set(assessmentId, list);
  }

  // Check multi-chain ambiguity per assessmentId
  for (const [assessmentId, entries] of chainsByAssessmentId.entries()) {
    const assessmentDef: GradeAssessmentDefinition | undefined = ctx.assessmentsById.get(assessmentId);
    if (entries.length > 1) {
      const canGroupLegacy =
        (assessmentDef?.originType === 'legacy_projected' || !ctx.hasExplicitCatalog) &&
        entries.every((e) => !e.isLegacyFallback && isLegacyEvidenceChain(e.chain));
      if (!canGroupLegacy) {
        const reason = `Asesmen "${assessmentId}" pada TP "${canonicalTpId}" memiliki ${entries.length} catatan awal tanpa definisi agregasi komponen yang tegas.`;
        tpDiagnostics.push({
          code: 'AMBIGUOUS_ASSESSMENT_COMPONENTS',
          severity: 'error',
          siswaId: ctx.siswaId,
          assessmentId,
          tpId: canonicalTpId,
          relatedRecordIds: entries
            .map((e) => e.chain.selectedRecord?.id)
            .filter((id): id is string => Boolean(id)),
          message: reason,
        });
        for (const e of entries) {
          const rep = e.chain.selectedRecord || e.chain.allAttempts[0]?.record;
          if (!rep) continue;
          const weightMeta = getAssessmentConfiguredWeight(assessmentId, ctx.assessmentsById, policy);
          excludedEvidence.push({
            assessmentId,
            assessmentTitle: assessmentDef?.title || rep.assessmentTitle || assessmentId,
            selectedRecord: rep,
            originalRecord: e.chain.originalRecord,
            reassessmentRecords: e.chain.reassessmentRecords,
            reassessmentResolution: e.chain,
            sourceType: rep.sourceType,
            granularity: (e.chain.selectedGranularity || 'assessment_record') as GradeRecordGranularity,
            rawScore: e.chain.selectedRawScore,
            maxScore: e.chain.selectedMaxScore,
            normalizedScore: null,
            configuredWeight: weightMeta.configuredWeight,
            appliedWeight: null,
            weightedContribution: null,
            included: false,
            inclusionStatus: 'excluded_ambiguous_components',
            exclusionReason: reason,
          });
        }
        continue;
      }
    }
    validEntries.push(...entries);
  }

  const scoredEntries: ActiveTpChainEntry[] = [];
  const excludedUnscoredOrInvalid: TPEvidenceBreakdownItem[] = [];
  let hasMissingOrAbsentOnTp = false;

  for (const entry of validEntries) {
    const { chain, isLegacyFallback } = entry;
    const assessmentId = chain.anchorAssessmentId;
    const assessmentDef = ctx.assessmentsById.get(assessmentId);
    const weightMeta = getAssessmentConfiguredWeight(assessmentId, ctx.assessmentsById, policy);
    const rep = chain.selectedRecord || chain.allAttempts[0]?.record;
    if (!rep) continue;
    const title = assessmentDef?.title || rep.assessmentTitle || assessmentId;

    if (chain.hasBlockingInvalidScore) {
      excludedUnscoredOrInvalid.push({
        assessmentId,
        assessmentTitle: title,
        selectedRecord: rep,
        originalRecord: chain.originalRecord,
        reassessmentRecords: chain.reassessmentRecords,
        reassessmentResolution: chain,
        sourceType: rep.sourceType,
        granularity: (chain.selectedGranularity || 'assessment_record') as GradeRecordGranularity,
        rawScore: null,
        maxScore: chain.selectedMaxScore,
        normalizedScore: null,
        configuredWeight: weightMeta.configuredWeight,
        appliedWeight: null,
        weightedContribution: null,
        included: false,
        inclusionStatus: 'excluded_invalid_score',
        exclusionReason: chain.selectionReason,
      });
      continue;
    }

    if (chain.selectedNormalizedScore === null) {
      const status = chain.selectedScoreStatus;
      let inclusionStatus: TPEvidenceBreakdownItem['inclusionStatus'];
      if (status === 'absent') {
        inclusionStatus = 'excluded_absent';
        hasMissingOrAbsentOnTp = true;
      } else if (status === 'exempt') {
        inclusionStatus = 'excluded_exempt';
      } else {
        inclusionStatus = 'excluded_not_assessed';
        hasMissingOrAbsentOnTp = true;
      }
      excludedUnscoredOrInvalid.push({
        assessmentId,
        assessmentTitle: title,
        selectedRecord: rep,
        originalRecord: chain.originalRecord,
        reassessmentRecords: chain.reassessmentRecords,
        reassessmentResolution: chain,
        sourceType: rep.sourceType,
        granularity: (chain.selectedGranularity || 'assessment_record') as GradeRecordGranularity,
        rawScore: null,
        maxScore: chain.selectedMaxScore,
        normalizedScore: null,
        configuredWeight: weightMeta.configuredWeight,
        appliedWeight: null,
        weightedContribution: null,
        included: false,
        inclusionStatus,
        exclusionReason: chain.selectionReason,
      });
      continue;
    }

    if (isLegacyFallback) {
      tpDiagnostics.push({
        code: 'LEGACY_SUMMARY_FALLBACK',
        severity: 'info',
        siswaId: ctx.siswaId,
        assessmentId,
        recordId: rep.id,
        tpId: canonicalTpId,
        message: `Menggunakan nilai formatif ringkasan legacy "${rep.id}" sebagai fallback untuk TP "${canonicalTpId}" karena bukti terperinci belum tersedia.`,
      });
    }
    scoredEntries.push(entry);
  }

  const combinedExcluded = [...excludedEvidence, ...excludedUnscoredOrInvalid];

  // Check whether any active scored assessment has explicit weight configuration
  const anyExplicitWeight = scoredEntries.some(
    (e) => getAssessmentConfiguredWeight(e.chain.anchorAssessmentId, ctx.assessmentsById, policy).hasConfiguredWeight
  );

  const weightedUnits: WeightedUnitInput[] = [];
  const unitKeyByChainId = new Map<string, string>();
  const weightDivisorByUnitKey = new Map<string, number>();

  if (!anyExplicitWeight) {
    for (const entry of scoredEntries) {
      const unitKey = entry.chain.chainId;
      const weightMeta = getAssessmentConfiguredWeight(
        entry.chain.anchorAssessmentId,
        ctx.assessmentsById,
        policy
      );
      unitKeyByChainId.set(entry.chain.chainId, unitKey);
      weightDivisorByUnitKey.set(unitKey, 1);
      weightedUnits.push({
        key: unitKey,
        assessmentId: entry.chain.anchorAssessmentId,
        normalizedScore: entry.chain.selectedNormalizedScore as number,
        configuredWeight: weightMeta.configuredWeight,
        hasConfiguredWeight: false,
        rawWeightValue: undefined,
      });
    }
  } else {
    const scoredByAssessment = new Map<string, ActiveTpChainEntry[]>();
    for (const entry of scoredEntries) {
      const list = scoredByAssessment.get(entry.chain.anchorAssessmentId) || [];
      list.push(entry);
      scoredByAssessment.set(entry.chain.anchorAssessmentId, list);
    }

    for (const assessmentId of Array.from(scoredByAssessment.keys()).sort()) {
      const entries = scoredByAssessment.get(assessmentId)!;
      const weightMeta = getAssessmentConfiguredWeight(assessmentId, ctx.assessmentsById, policy);
      const meanScore =
        entries.reduce((sum, e) => sum + (e.chain.selectedNormalizedScore as number), 0) /
        entries.length;
      const unitKey = assessmentId;
      weightDivisorByUnitKey.set(unitKey, entries.length);
      for (const e of entries) {
        unitKeyByChainId.set(e.chain.chainId, unitKey);
      }
      weightedUnits.push({
        key: unitKey,
        assessmentId,
        normalizedScore: meanScore,
        configuredWeight: weightMeta.configuredWeight,
        hasConfiguredWeight: weightMeta.hasConfiguredWeight,
        rawWeightValue: weightMeta.rawValue,
      });
    }
  }

  const weightedRes = resolveWeightedAggregation(weightedUnits, policy, {
    siswaId: ctx.siswaId,
    tpId: canonicalTpId,
  });
  tpDiagnostics.push(...weightedRes.diagnostics);

  const hasBlockingConfigError = tpDiagnostics.some(
    (d) =>
      d.severity === 'error' &&
      (d.code === 'INVALID_WEIGHT' || d.code === 'AMBIGUOUS_ASSESSMENT_COMPONENTS')
  );
  const hasBlockingDataError = tpDiagnostics.some(
    (d) =>
      d.severity === 'error' &&
      (d.code === 'INVALID_SCORE' ||
        d.code === 'INVALID_ASSESSMENT_DEFINITION' ||
        d.code === 'INVALID_TP_RELATIONSHIP' ||
        d.code === 'UNKNOWN_STUDENT_ID')
  );

  if (hasBlockingConfigError || hasBlockingDataError) {
    const completeness: TPCompletenessStatus = hasBlockingConfigError
      ? 'invalid_configuration'
      : 'invalid_data';
    const allBlocked = [
      ...combinedExcluded,
      ...scoredEntries.map((entry): TPEvidenceBreakdownItem => {
        const rep = entry.chain.selectedRecord!;
        const assessmentDef = ctx.assessmentsById.get(entry.chain.anchorAssessmentId);
        const weightMeta = getAssessmentConfiguredWeight(
          entry.chain.anchorAssessmentId,
          ctx.assessmentsById,
          policy
        );
        return {
          assessmentId: entry.chain.anchorAssessmentId,
          assessmentTitle: assessmentDef?.title || rep.assessmentTitle || entry.chain.anchorAssessmentId,
          selectedRecord: rep,
          originalRecord: entry.chain.originalRecord,
          reassessmentRecords: entry.chain.reassessmentRecords,
          reassessmentResolution: entry.chain,
          sourceType: rep.sourceType,
          granularity: (entry.chain.selectedGranularity || 'assessment_record') as GradeRecordGranularity,
          rawScore: entry.chain.selectedRawScore,
          maxScore: entry.chain.selectedMaxScore,
          normalizedScore: entry.chain.selectedNormalizedScore,
          configuredWeight: weightMeta.configuredWeight,
          appliedWeight: null,
          weightedContribution: null,
          included: false,
          inclusionStatus: entry.isLegacyFallback ? 'included_legacy_fallback' : 'included',
          exclusionReason:
            'Perhitungan capaian TP ditahan karena terdapat kesalahan data atau konfigurasi.',
        };
      }),
    ];
    return {
      policyVersion: GRADE_CALCULATION_POLICY_VERSION,
      siswaId: ctx.siswaId,
      academicContext: ctx.academicContext,
      tpId: canonicalTpId,
      tpKode: matchedTp?.kode,
      tpDescription: matchedTp?.tujuanPembelajaran || matchedTp?.materiPokok,
      achievementScore: null,
      unroundedAchievementScore: null,
      masteryStatus: 'Belum Dinilai',
      predikatKKTP: 'Belum Dinilai',
      achievementClassification: 'insufficient_evidence',
      completeness,
      kktp,
      evidenceCount: 0,
      excludedEvidenceCount: allBlocked.length,
      usedLegacySummaryFallback: false,
      weightingMode: 'not_applicable',
      appliedTotalWeight: 0,
      selectedEvidence: [],
      excludedEvidence: allBlocked,
      diagnostics: dedupDiagnostics(tpDiagnostics),
    };
  }

  if (scoredEntries.length === 0 || !weightedRes.valid || weightedRes.unroundedScore === null) {
    const activeNonExcludedCount = excludedUnscoredOrInvalid.length;
    const allExemptOnly =
      activeNonExcludedCount > 0 &&
      excludedUnscoredOrInvalid.every((e) => e.inclusionStatus === 'excluded_exempt');

    if (!allExemptOnly) {
      tpDiagnostics.push({
        code: 'MISSING_TP_EVIDENCE',
        severity: 'warning',
        siswaId: ctx.siswaId,
        tpId: canonicalTpId,
        message: `Belum ada bukti penilaian bernilai valid untuk TP "${matchedTp?.kode || canonicalTpId}".`,
      });
    }

    return {
      policyVersion: GRADE_CALCULATION_POLICY_VERSION,
      siswaId: ctx.siswaId,
      academicContext: ctx.academicContext,
      tpId: canonicalTpId,
      tpKode: matchedTp?.kode,
      tpDescription: matchedTp?.tujuanPembelajaran || matchedTp?.materiPokok,
      achievementScore: null,
      unroundedAchievementScore: null,
      masteryStatus: 'Belum Dinilai',
      predikatKKTP: 'Belum Dinilai',
      achievementClassification: allExemptOnly ? 'exempt' : 'insufficient_evidence',
      completeness: allExemptOnly
        ? 'exempt_only'
        : activeNonExcludedCount === 0
        ? 'no_evidence'
        : 'insufficient_evidence',
      kktp,
      evidenceCount: 0,
      excludedEvidenceCount: combinedExcluded.length,
      usedLegacySummaryFallback: false,
      weightingMode: 'not_applicable',
      appliedTotalWeight: 0,
      selectedEvidence: [],
      excludedEvidence: combinedExcluded,
      diagnostics: dedupDiagnostics(tpDiagnostics),
    };
  }

  const selectedEvidence: TPEvidenceBreakdownItem[] = scoredEntries.map((entry) => {
    const chain = entry.chain;
    const rep = chain.selectedRecord!;
    const assessmentDef = ctx.assessmentsById.get(chain.anchorAssessmentId);
    const weightMeta = getAssessmentConfiguredWeight(
      chain.anchorAssessmentId,
      ctx.assessmentsById,
      policy
    );
    const unitKey = unitKeyByChainId.get(chain.chainId)!;
    const groupAppliedWeight = weightedRes.appliedWeightsByKey.get(unitKey) ?? 1;
    const groupSize = weightDivisorByUnitKey.get(unitKey) ?? 1;
    const itemAppliedWeight = groupAppliedWeight / groupSize;
    const normScore = chain.selectedNormalizedScore as number;

    return {
      assessmentId: chain.anchorAssessmentId,
      assessmentTitle: assessmentDef?.title || rep.assessmentTitle || chain.anchorAssessmentId,
      selectedRecord: rep,
      originalRecord: chain.originalRecord,
      reassessmentRecords: chain.reassessmentRecords,
      reassessmentResolution: chain,
      sourceType: rep.sourceType,
      granularity: (chain.selectedGranularity || 'assessment_record') as GradeRecordGranularity,
      rawScore: chain.selectedRawScore,
      maxScore: chain.selectedMaxScore,
      normalizedScore: normScore,
      configuredWeight: weightMeta.configuredWeight,
      appliedWeight: itemAppliedWeight,
      weightedContribution: normScore * itemAppliedWeight,
      included: true,
      inclusionStatus: entry.isLegacyFallback ? 'included_legacy_fallback' : 'included',
      exclusionReason: null,
    };
  });

  const decimalPlaces = resolveDecimalPlaces(policy);
  const unroundedAchievementScore = weightedRes.unroundedScore;
  const achievementScore = roundCalculationScore(unroundedAchievementScore, decimalPlaces);
  const thresholdCheckScore = snapFloatEpsilonForThreshold(unroundedAchievementScore);
  const masteryStatus: StatusKetercapaianBukti = classifyMasteryStatusKKTP(
    thresholdCheckScore,
    kktp.threshold
  );
  const predikatKKTP: PredikatKKTP = classifyPredikatKKTPWithThreshold(
    thresholdCheckScore,
    kktp.threshold
  );
  const achievementClassification: TPAchievementClassification =
    masteryStatus === 'Tercapai' ? 'achieved' : 'not_achieved';
  const usedLegacySummaryFallback = scoredEntries.some((e) => e.isLegacyFallback);

  return {
    policyVersion: GRADE_CALCULATION_POLICY_VERSION,
    siswaId: ctx.siswaId,
    academicContext: ctx.academicContext,
    tpId: canonicalTpId,
    tpKode: matchedTp?.kode,
    tpDescription: matchedTp?.tujuanPembelajaran || matchedTp?.materiPokok,
    achievementScore,
    unroundedAchievementScore,
    masteryStatus,
    predikatKKTP,
    achievementClassification,
    completeness: hasMissingOrAbsentOnTp ? 'partial' : 'complete',
    kktp,
    evidenceCount: selectedEvidence.length,
    excludedEvidenceCount: combinedExcluded.length,
    usedLegacySummaryFallback,
    weightingMode: weightedRes.weightingMode,
    appliedTotalWeight: weightedRes.totalWeight,
    selectedEvidence,
    excludedEvidence: combinedExcluded,
    diagnostics: dedupDiagnostics(tpDiagnostics),
  };
}

function resolveTpTargetListForStudent(
  ctx: PreparedStudentCalculationContext,
  tpList?: readonly CustomTPItem[] | null
): Array<{ tpId: string; tp: CustomTPItem | null }> {
  if (Array.isArray(tpList) && tpList.length > 0) {
    return tpList
      .map((tp) => ({
        tpId: (tp.id || tp.kode || '').trim(),
        tp,
      }))
      .filter((item) => Boolean(item.tpId));
  }
  const seen = new Set<string>();
  const discovered: string[] = [];
  for (const rec of ctx.validRecords) {
    for (const raw of rec.tpIds || []) {
      const id = raw.trim();
      if (id && !seen.has(id)) {
        seen.add(id);
        discovered.push(id);
      }
    }
  }
  discovered.sort();
  return discovered.map((tpId) => ({ tpId, tp: null }));
}

export function calculateStudentTPAchievement(
  params: StudentTPAchievementParams
): TPAchievementResult {
  const ctx = prepareStudentCalculationContext(params);
  return calculateStudentTPAchievementFromContext(ctx, params);
}

export function calculateStudentAllTPAchievements(
  params: StudentAllTPAchievementsParams
): StudentAllTPAchievementsResult {
  const ctx = prepareStudentCalculationContext(params);
  const nonSummaryRecords: GradeRecapRecord[] = [
    ...ctx.evidenceRecords,
    ...ctx.reassessmentRecords,
    ...ctx.ledgerNativeRecords,
  ];
  const legacySummaryById = new Map<string, GradeRecapRecord>(
    ctx.legacySummaryRecords.map((r) => [r.id, r])
  );
  const cachedResolution = resolveReassessmentChains(nonSummaryRecords, {
    ctx,
    externalRecordsById: legacySummaryById,
    strictTpMembership: params.policy?.strictTpMembership !== false,
  });

  const targets = resolveTpTargetListForStudent(ctx, params.tpList);
  const resultsByTpId: Record<string, TPAchievementResult> = {};
  const tpResults: TPAchievementResult[] = [];
  const allDiagnostics: CalculationDiagnostic[] = [...ctx.diagnostics];

  for (const target of targets) {
    const res = calculateStudentTPAchievementFromContext(
      ctx,
      { ...params, tpId: target.tpId, tp: target.tp },
      cachedResolution
    );
    resultsByTpId[res.tpId] = res;
    tpResults.push(res);
    allDiagnostics.push(...res.diagnostics);
  }

  return {
    policyVersion: GRADE_CALCULATION_POLICY_VERSION,
    siswaId: ctx.siswaId,
    academicContext: ctx.academicContext,
    resultsByTpId,
    tpResults,
    diagnostics: dedupDiagnostics(allDiagnostics),
  };
}

export function calculateClassTPAchievements(
  params: ClassTPAchievementParams
): ClassTPAchievementCalculationResult {
  const index = prepareClassCalculationIndex(params);
  const targetStudentIds = resolveStudentTargetIdsForBatch({
    explicitIds: params.siswaIds,
    includeArchived: params.includeArchived,
    kelasHarian: params.kelasHarian,
    recordsByStudentId: index.recordsByStudentId,
  });

  const studentResultsByStudentId: Record<string, StudentAllTPAchievementsResult> = {};
  const studentResults: StudentAllTPAchievementsResult[] = [];
  const allDiagnostics: CalculationDiagnostic[] = [...index.baseDiagnostics];

  for (const siswaId of targetStudentIds) {
    const ctx = buildStudentContextFromIndex(index, siswaId, params.studentOverview);
    const nonSummaryRecords: GradeRecapRecord[] = [
      ...ctx.evidenceRecords,
      ...ctx.reassessmentRecords,
      ...ctx.ledgerNativeRecords,
    ];
    const legacySummaryById = new Map<string, GradeRecapRecord>(
      ctx.legacySummaryRecords.map((r) => [r.id, r])
    );
    const cachedResolution = resolveReassessmentChains(nonSummaryRecords, {
      ctx,
      externalRecordsById: legacySummaryById,
      strictTpMembership: params.policy?.strictTpMembership !== false,
    });

    const targets = resolveTpTargetListForStudent(ctx, params.tpList);
    const resultsByTpId: Record<string, TPAchievementResult> = {};
    const tpResults: TPAchievementResult[] = [];
    const stuDiagnostics: CalculationDiagnostic[] = [...ctx.diagnostics];

    for (const target of targets) {
      const res = calculateStudentTPAchievementFromContext(
        ctx,
        { ...params, tpId: target.tpId, tp: target.tp },
        cachedResolution
      );
      resultsByTpId[res.tpId] = res;
      tpResults.push(res);
      stuDiagnostics.push(...res.diagnostics);
      allDiagnostics.push(...res.diagnostics);
    }

    const stuAll: StudentAllTPAchievementsResult = {
      policyVersion: GRADE_CALCULATION_POLICY_VERSION,
      siswaId,
      academicContext: ctx.academicContext,
      resultsByTpId,
      tpResults,
      diagnostics: dedupDiagnostics(stuDiagnostics),
    };
    studentResultsByStudentId[siswaId] = stuAll;
    studentResults.push(stuAll);
  }

  return {
    policyVersion: GRADE_CALCULATION_POLICY_VERSION,
    academicContext: index.academicContext,
    studentResultsByStudentId,
    studentResults,
    diagnostics: dedupDiagnostics(allDiagnostics),
  };
}
