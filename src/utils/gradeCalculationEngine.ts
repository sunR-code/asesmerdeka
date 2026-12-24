import type { PredikatKKTP } from '../types/kelasHarian';
import type {
  GradeAssessmentCategory,
  GradeAssessmentDefinition,
  GradeRecapRecord,
  GradeRecordGranularity,
} from '../types/gradeRecapLedger';
import type {
  AssessmentCalculationBreakdownItem,
  CalculationDiagnostic,
  ClassSubjectGradeCalculationResult,
  GradeCalculationInputParams,
  PreparedStudentCalculationContext,
  ReassessmentChainResolution,
  StudentSubjectGradeParams,
  SubjectGradeCalculationResult,
  SubjectGradeCalculationStatus,
  ClassSubjectGradeParams,
} from '../types/gradeCalculation';
import {
  GRADE_CALCULATION_POLICY_VERSION,
  buildStudentContextFromIndex,
  getAssessmentConfiguredWeight,
  isValidConfiguredWeight,
  normalizeRawScore,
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
  classifyPredikatKKTPWithThreshold,
  resolveEffectiveKKTPThreshold,
} from './learningMasteryEngine';

export {
  GRADE_CALCULATION_POLICY_VERSION,
  normalizeRawScore,
  resolveReassessmentChains,
  roundCalculationScore,
};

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

function getEffectiveChainTpIds(
  chain: ReassessmentChainResolution,
  assessmentDef: GradeAssessmentDefinition | undefined,
  ctx: PreparedStudentCalculationContext
): string[] {
  if (chain.tpIds.length > 0) return [...chain.tpIds];
  if (assessmentDef && Array.isArray(assessmentDef.tpIds)) {
    return assessmentDef.tpIds
      .map((id) => resolveCanonicalTpId(id, ctx.tpByCanonicalId, ctx.tpByAliasKey))
      .filter(Boolean);
  }
  return [];
}

function isLegacyEvidenceChain(chain: ReassessmentChainResolution): boolean {
  return chain.allAttempts.every(
    (att) =>
      att.granularity === 'evidence_item' ||
      att.record.sourceRef?.module === 'kelas_harian_bukti' ||
      att.record.sourceRef?.module === 'kelas_harian_remedial'
  );
}

function calculateStudentSubjectGradeFromContext(
  ctx: PreparedStudentCalculationContext,
  params: GradeCalculationInputParams
): SubjectGradeCalculationResult {
  const policy = params.policy;
  const kktpThreshold = resolveEffectiveKKTPThreshold({
    bobotPolicy: ctx.resolvedBobotPolicy,
    schoolProfile: params.schoolProfile,
  });
  const diagnostics: CalculationDiagnostic[] = [...ctx.diagnostics];

  if (!ctx.contextValid) {
    return {
      policyVersion: GRADE_CALCULATION_POLICY_VERSION,
      siswaId: ctx.siswaId,
      academicContext: ctx.academicContext,
      finalScore: null,
      unroundedFinalScore: null,
      predikatKKTP: 'Belum Dinilai',
      kktpThreshold,
      status: 'invalid_context',
      weightingMode: 'not_applicable',
      includedAssessmentCount: 0,
      excludedAssessmentCount: ctx.invalidContextRecords.length,
      missingAssessmentCount: 0,
      absentAssessmentCount: 0,
      exemptAssessmentCount: 0,
      appliedTotalWeight: 0,
      breakdown: [],
      diagnostics: dedupDiagnostics(diagnostics),
    };
  }

  if (!ctx.studentValid) {
    return {
      policyVersion: GRADE_CALCULATION_POLICY_VERSION,
      siswaId: ctx.siswaId,
      academicContext: ctx.academicContext,
      finalScore: null,
      unroundedFinalScore: null,
      predikatKKTP: 'Belum Dinilai',
      kktpThreshold,
      status: 'invalid_data',
      weightingMode: 'not_applicable',
      includedAssessmentCount: 0,
      excludedAssessmentCount: 0,
      missingAssessmentCount: 0,
      absentAssessmentCount: 0,
      exemptAssessmentCount: 0,
      appliedTotalWeight: 0,
      breakdown: [],
      diagnostics: dedupDiagnostics(diagnostics),
    };
  }

  const strictTpMembership = policy?.strictTpMembership !== false;
  const nonSummaryRecords: GradeRecapRecord[] = [
    ...ctx.evidenceRecords,
    ...ctx.reassessmentRecords,
    ...ctx.ledgerNativeRecords,
  ];
  const legacySummaryById = new Map<string, GradeRecapRecord>(
    ctx.legacySummaryRecords.map((r) => [r.id, r])
  );

  const nonSummaryResolution = resolveReassessmentChains(nonSummaryRecords, {
    ctx,
    externalRecordsById: legacySummaryById,
    strictTpMembership,
  });
  diagnostics.push(...nonSummaryResolution.diagnostics);

  const detailedAssessmentIds = new Set<string>();
  const detailedLegacyEvidenceTpIds = new Set<string>();

  for (const chain of nonSummaryResolution.chains) {
    if (chain.selectedNormalizedScore !== null) {
      detailedAssessmentIds.add(chain.anchorAssessmentId);
      for (const att of chain.allAttempts) {
        detailedAssessmentIds.add(att.record.assessmentId);
      }
      const isLegacyEvSource = chain.allAttempts.some(
        (att) =>
          att.granularity === 'evidence_item' ||
          att.record.sourceRef?.module === 'kelas_harian_bukti' ||
          att.record.sourceRef?.module === 'kelas_harian_remedial'
      );
      if (isLegacyEvSource) {
        for (const tpId of chain.tpIds) {
          detailedLegacyEvidenceTpIds.add(tpId);
        }
      }
    }
  }

  const breakdown: AssessmentCalculationBreakdownItem[] = [];
  const activeLegacySummaryCandidates: GradeRecapRecord[] = [];
  let excludedAssessmentCount = 0;
  let missingAssessmentCount = 0;
  let absentAssessmentCount = 0;
  let exemptAssessmentCount = 0;

  for (const sumRec of ctx.legacySummaryRecords) {
    if (nonSummaryResolution.consumedExternalOriginalIds.has(sumRec.id)) {
      continue;
    }
    const assessmentDef = ctx.assessmentsById.get(sumRec.assessmentId);
    const canonicalSumTps = (sumRec.tpIds || [])
      .map((id) => resolveCanonicalTpId(id, ctx.tpByCanonicalId, ctx.tpByAliasKey))
      .filter(Boolean);
    const sameAssessmentSuperseded = detailedAssessmentIds.has(sumRec.assessmentId);
    const isLegacyFormatifCoveredByDetailedEvidence =
      sumRec.sourceRef?.module === 'kelas_harian_formatif' &&
      canonicalSumTps.some((tpId) => detailedLegacyEvidenceTpIds.has(tpId));

    if (sameAssessmentSuperseded || isLegacyFormatifCoveredByDetailedEvidence) {
      const reason = sameAssessmentSuperseded
        ? `Ringkasan legacy "${sumRec.id}" pada asesmen "${sumRec.assessmentId}" dikecualikan karena bukti/catatan terperinci sudah tersedia.`
        : `Ringkasan formatif legacy "${sumRec.id}" untuk TP (${canonicalSumTps.join(', ')}) dikecualikan agar tidak terhitung ganda dengan bukti penilaian terperinci.`;
      const weightMeta = getAssessmentConfiguredWeight(
        sumRec.assessmentId,
        ctx.assessmentsById,
        policy
      );
      excludedAssessmentCount += 1;
      diagnostics.push({
        code: 'DUPLICATE_EVIDENCE_EXCLUDED',
        severity: 'info',
        siswaId: ctx.siswaId,
        assessmentId: sumRec.assessmentId,
        recordId: sumRec.id,
        tpId: canonicalSumTps.length === 1 ? canonicalSumTps[0] : undefined,
        message: reason,
      });
      breakdown.push({
        assessmentId: sumRec.assessmentId,
        assessmentTitle: assessmentDef?.title || sumRec.assessmentTitle || sumRec.assessmentId,
        category: assessmentDef?.category || 'unknown',
        tpIds: canonicalSumTps,
        selectedSourceRecordId: sumRec.id,
        selectedRecord: sumRec,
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
        reassessmentResolution: null,
      });
      continue;
    }

    activeLegacySummaryCandidates.push(sumRec);
  }

  const legacyFallbackResolution = resolveReassessmentChains(activeLegacySummaryCandidates, {
    ctx,
    strictTpMembership,
  });
  diagnostics.push(...legacyFallbackResolution.diagnostics);

  interface GroupedAssessmentEntry {
    readonly chains: readonly ReassessmentChainResolution[];
    readonly isLegacyFallback: boolean;
  }

  const groupedByAssessment = new Map<
    string,
    { chains: ReassessmentChainResolution[]; isLegacyFallback: boolean }
  >();

  for (const chain of nonSummaryResolution.chains) {
    const existing = groupedByAssessment.get(chain.anchorAssessmentId);
    if (existing) {
      existing.chains.push(chain);
    } else {
      groupedByAssessment.set(chain.anchorAssessmentId, {
        chains: [chain],
        isLegacyFallback: false,
      });
    }
  }

  for (const chain of legacyFallbackResolution.chains) {
    const existing = groupedByAssessment.get(chain.anchorAssessmentId);
    if (existing) {
      existing.chains.push(chain);
    } else {
      groupedByAssessment.set(chain.anchorAssessmentId, {
        chains: [chain],
        isLegacyFallback: true,
      });
    }
  }

  const orderedAssessmentIds = Array.from(groupedByAssessment.keys()).sort();

  interface ScoredCandidate {
    readonly assessmentId: string;
    readonly breakdownIndex: number;
    readonly weightedUnit: WeightedUnitInput;
    readonly isLegacyFallback: boolean;
  }
  const scoredCandidates: ScoredCandidate[] = [];
  let hasComponentPartialMissing = false;

  for (const assessmentId of orderedAssessmentIds) {
    const entry: GroupedAssessmentEntry = groupedByAssessment.get(assessmentId)!;
    const chains = entry.chains;
    const primaryChain = chains[0];
    const assessmentDef = ctx.assessmentsById.get(assessmentId);
    const weightMeta = getAssessmentConfiguredWeight(assessmentId, ctx.assessmentsById, policy);
    const representativeRecord = primaryChain.selectedRecord || primaryChain.allAttempts[0]?.record || null;
    const tpIds = getEffectiveChainTpIds(primaryChain, assessmentDef, ctx);
    const title =
      assessmentDef?.title || representativeRecord?.assessmentTitle || assessmentId;
    const category: GradeAssessmentCategory | 'unknown' =
      assessmentDef?.category || 'unknown';

    // 1. Validate assessment definition if a catalog is provided
    if (ctx.hasExplicitCatalog) {
      const defValidation = ctx.assessmentValidationById.get(assessmentId);
      if (!assessmentDef || !defValidation || !defValidation.valid) {
        const reason = !assessmentDef
          ? `Definisi asesmen "${assessmentId}" tidak ditemukan di ledger.`
          : `Definisi asesmen "${assessmentId}" tidak valid: ${defValidation?.errors.join(' ') || ''}`;
        excludedAssessmentCount += 1;
        diagnostics.push({
          code: 'INVALID_ASSESSMENT_DEFINITION',
          severity: 'error',
          siswaId: ctx.siswaId,
          assessmentId,
          recordId: representativeRecord?.id,
          message: reason,
        });
        breakdown.push({
          assessmentId,
          assessmentTitle: title,
          category,
          tpIds,
          selectedSourceRecordId: representativeRecord?.id || null,
          selectedRecord: representativeRecord,
          sourceType: representativeRecord?.sourceType || null,
          granularity: primaryChain.selectedGranularity,
          rawScore: primaryChain.selectedRawScore,
          maxScore: primaryChain.selectedMaxScore,
          normalizedScore: null,
          configuredWeight: weightMeta.configuredWeight,
          appliedWeight: null,
          weightedContribution: null,
          included: false,
          inclusionStatus: 'excluded_invalid_assessment',
          exclusionReason: reason,
          reassessmentResolution: primaryChain,
          ...(chains.length > 1 ? { componentChains: chains } : {}),
        });
        continue;
      }
    }

    // 2. Validate record vs assessment TP relationships
    let tpMismatchDiag: CalculationDiagnostic | null = null;
    for (const ch of chains) {
      for (const att of ch.allAttempts) {
        const mismatch = validateRecordTpAgainstAssessment(att.record, assessmentDef, ctx);
        if (mismatch) {
          tpMismatchDiag = mismatch;
          break;
        }
      }
      if (tpMismatchDiag) break;
    }
    if (tpMismatchDiag) {
      diagnostics.push(tpMismatchDiag);
      excludedAssessmentCount += 1;
      breakdown.push({
        assessmentId,
        assessmentTitle: title,
        category,
        tpIds,
        selectedSourceRecordId: representativeRecord?.id || null,
        selectedRecord: representativeRecord,
        sourceType: representativeRecord?.sourceType || null,
        granularity: primaryChain.selectedGranularity,
        rawScore: primaryChain.selectedRawScore,
        maxScore: primaryChain.selectedMaxScore,
        normalizedScore: null,
        configuredWeight: weightMeta.configuredWeight,
        appliedWeight: null,
        weightedContribution: null,
        included: false,
        inclusionStatus: 'excluded_invalid_tp_relationship',
        exclusionReason: tpMismatchDiag.message,
        reassessmentResolution: primaryChain,
        ...(chains.length > 1 ? { componentChains: chains } : {}),
      });
      continue;
    }

    // 2b. Exclude assessments explicitly marked as non-contributing to Subject Final Grade
    if (assessmentDef?.contributesToFinalGrade === false) {
      const reason =
        'Penilaian ini diatur khusus untuk capaian TP dan tidak dimasukkan ke Nilai Akhir mata pelajaran.';
      excludedAssessmentCount += 1;
      diagnostics.push({
        code: 'ASSESSMENT_EXCLUDED_FROM_FINAL_GRADE',
        severity: 'info',
        siswaId: ctx.siswaId,
        assessmentId,
        recordId: representativeRecord?.id,
        message: reason,
      });
      breakdown.push({
        assessmentId,
        assessmentTitle: title,
        category,
        tpIds,
        selectedSourceRecordId: representativeRecord?.id || null,
        selectedRecord: representativeRecord,
        sourceType: representativeRecord?.sourceType || null,
        granularity: primaryChain.selectedGranularity,
        rawScore: primaryChain.selectedRawScore,
        maxScore: primaryChain.selectedMaxScore,
        normalizedScore: primaryChain.selectedNormalizedScore,
        configuredWeight: weightMeta.configuredWeight,
        appliedWeight: null,
        weightedContribution: null,
        included: false,
        inclusionStatus: 'excluded_non_final_grade',
        exclusionReason: reason,
        reassessmentResolution: primaryChain,
        ...(chains.length > 1 ? { componentChains: chains } : {}),
      });
      continue;
    }

    // 3. Validate configured weight immediately so invalid weights are never silently discarded
    if (weightMeta.hasConfiguredWeight && !isValidConfiguredWeight(weightMeta.rawValue)) {
      const reason = `Bobot asesmen "${assessmentId}" (${String(weightMeta.rawValue)}) tidak valid; bobot harus bernilai > 0.`;
      excludedAssessmentCount += 1;
      diagnostics.push({
        code: 'INVALID_WEIGHT',
        severity: 'error',
        siswaId: ctx.siswaId,
        assessmentId,
        recordId: representativeRecord?.id,
        message: reason,
      });
      breakdown.push({
        assessmentId,
        assessmentTitle: title,
        category,
        tpIds,
        selectedSourceRecordId: representativeRecord?.id || null,
        selectedRecord: representativeRecord,
        sourceType: representativeRecord?.sourceType || null,
        granularity: primaryChain.selectedGranularity,
        rawScore: primaryChain.selectedRawScore,
        maxScore: primaryChain.selectedMaxScore,
        normalizedScore: null,
        configuredWeight: weightMeta.configuredWeight,
        appliedWeight: null,
        weightedContribution: null,
        included: false,
        inclusionStatus: 'excluded_invalid_weight',
        exclusionReason: reason,
        reassessmentResolution: primaryChain,
        ...(chains.length > 1 ? { componentChains: chains } : {}),
      });
      continue;
    }

    // 4. Separate broken TP-link reassessment chains before checking multi-component ambiguity
    const linkErrorChain = chains.find(
      (c) =>
        c.hasBlockingInvalidScore &&
        c.diagnostics.some((d) => d.code === 'INVALID_TP_RELATIONSHIP')
    );
    if (linkErrorChain) {
      excludedAssessmentCount += 1;
      breakdown.push({
        assessmentId,
        assessmentTitle: title,
        category,
        tpIds,
        selectedSourceRecordId: linkErrorChain.selectedRecord?.id || null,
        selectedRecord: linkErrorChain.selectedRecord,
        sourceType: linkErrorChain.selectedRecord?.sourceType || null,
        granularity: linkErrorChain.selectedGranularity,
        rawScore: null,
        maxScore: linkErrorChain.selectedMaxScore,
        normalizedScore: null,
        configuredWeight: weightMeta.configuredWeight,
        appliedWeight: null,
        weightedContribution: null,
        included: false,
        inclusionStatus: 'excluded_invalid_tp_relationship',
        exclusionReason: linkErrorChain.selectionReason,
        reassessmentResolution: linkErrorChain,
        ...(chains.length > 1 ? { componentChains: chains } : {}),
      });
      continue;
    }

    // 5. Multiple chains sharing one assessmentId: only legacy_projected evidence items have a safe aggregation rule
    if (chains.length > 1) {
      const canAggregateLegacyEvidenceGroup =
        (assessmentDef?.originType === 'legacy_projected' || !ctx.hasExplicitCatalog) &&
        chains.every((c) => isLegacyEvidenceChain(c));

      if (!canAggregateLegacyEvidenceGroup) {
        const reason = `Asesmen "${assessmentId}" memiliki ${chains.length} catatan awal/rantai terpisah tanpa definisi agregasi komponen yang tegas.`;
        excludedAssessmentCount += 1;
        diagnostics.push({
          code: 'AMBIGUOUS_ASSESSMENT_COMPONENTS',
          severity: 'error',
          siswaId: ctx.siswaId,
          assessmentId,
          relatedRecordIds: chains
            .map((c) => c.selectedRecord?.id || c.allAttempts[0]?.record.id)
            .filter((id): id is string => Boolean(id)),
          message: reason,
        });
        breakdown.push({
          assessmentId,
          assessmentTitle: title,
          category,
          tpIds,
          selectedSourceRecordId: representativeRecord?.id || null,
          selectedRecord: representativeRecord,
          sourceType: representativeRecord?.sourceType || null,
          granularity: primaryChain.selectedGranularity,
          rawScore: null,
          maxScore: null,
          normalizedScore: null,
          configuredWeight: weightMeta.configuredWeight,
          appliedWeight: null,
          weightedContribution: null,
          included: false,
          inclusionStatus: 'excluded_ambiguous_components',
          exclusionReason: reason,
          reassessmentResolution: primaryChain,
          componentChains: chains,
        });
        continue;
      }

      if (chains.some((c) => c.hasBlockingInvalidScore)) {
        const reason = `Terdapat skor/relasi tidak valid pada rincian bukti asesmen "${assessmentId}".`;
        excludedAssessmentCount += 1;
        breakdown.push({
          assessmentId,
          assessmentTitle: title,
          category,
          tpIds,
          selectedSourceRecordId: representativeRecord?.id || null,
          selectedRecord: representativeRecord,
          sourceType: representativeRecord?.sourceType || null,
          granularity: 'evidence_item',
          rawScore: null,
          maxScore: null,
          normalizedScore: null,
          configuredWeight: weightMeta.configuredWeight,
          appliedWeight: null,
          weightedContribution: null,
          included: false,
          inclusionStatus: 'excluded_invalid_score',
          exclusionReason: reason,
          reassessmentResolution: primaryChain,
          componentChains: chains,
        });
        continue;
      }

      const validScoredChains = chains.filter((c) => c.selectedNormalizedScore !== null);
      if (validScoredChains.length === 0) {
        const hasAbsent = chains.some((c) => c.selectedScoreStatus === 'absent');
        const hasNotAssessed = chains.some(
          (c) => !c.selectedScoreStatus || c.selectedScoreStatus === 'not_assessed'
        );
        const inclusionStatus = hasAbsent
          ? 'excluded_absent'
          : hasNotAssessed
          ? 'excluded_not_assessed'
          : 'excluded_exempt';
        if (inclusionStatus === 'excluded_absent') absentAssessmentCount += 1;
        else if (inclusionStatus === 'excluded_not_assessed') missingAssessmentCount += 1;
        else exemptAssessmentCount += 1;
        excludedAssessmentCount += 1;

        breakdown.push({
          assessmentId,
          assessmentTitle: title,
          category,
          tpIds,
          selectedSourceRecordId: representativeRecord?.id || null,
          selectedRecord: representativeRecord,
          sourceType: representativeRecord?.sourceType || null,
          granularity: 'evidence_item',
          rawScore: null,
          maxScore: primaryChain.selectedMaxScore,
          normalizedScore: null,
          configuredWeight: weightMeta.configuredWeight,
          appliedWeight: null,
          weightedContribution: null,
          included: false,
          inclusionStatus,
          exclusionReason: primaryChain.selectionReason,
          reassessmentResolution: primaryChain,
          componentChains: chains,
        });
        continue;
      }

      if (validScoredChains.length < chains.length) {
        hasComponentPartialMissing = true;
      }

      const meanNormalizedScore =
        validScoredChains.reduce((sum, c) => sum + (c.selectedNormalizedScore as number), 0) /
        validScoredChains.length;
      const lastScoredChain = validScoredChains[validScoredChains.length - 1];
      const idx = breakdown.length;
      breakdown.push({
        assessmentId,
        assessmentTitle: title,
        category,
        tpIds,
        selectedSourceRecordId: lastScoredChain.selectedRecord?.id || null,
        selectedRecord: lastScoredChain.selectedRecord,
        sourceType: lastScoredChain.selectedRecord?.sourceType || null,
        granularity: (lastScoredChain.selectedGranularity || 'evidence_item') as GradeRecordGranularity,
        rawScore: validScoredChains.length === 1 ? lastScoredChain.selectedRawScore : null,
        maxScore: validScoredChains.length === 1 ? lastScoredChain.selectedMaxScore : 100,
        normalizedScore: meanNormalizedScore,
        configuredWeight: weightMeta.configuredWeight,
        appliedWeight: null,
        weightedContribution: null,
        included: true,
        inclusionStatus: 'included',
        exclusionReason: null,
        reassessmentResolution: lastScoredChain,
        componentChains: chains,
      });
      scoredCandidates.push({
        assessmentId,
        breakdownIndex: idx,
        isLegacyFallback: false,
        weightedUnit: {
          key: assessmentId,
          assessmentId,
          normalizedScore: meanNormalizedScore,
          configuredWeight: weightMeta.configuredWeight,
          hasConfiguredWeight: weightMeta.hasConfiguredWeight,
          rawWeightValue: weightMeta.rawValue,
        },
      });
      continue;
    }

    // 5. Single resolved chain for this assessmentId
    if (primaryChain.hasBlockingInvalidScore) {
      excludedAssessmentCount += 1;
      breakdown.push({
        assessmentId,
        assessmentTitle: title,
        category,
        tpIds,
        selectedSourceRecordId: primaryChain.selectedRecord?.id || null,
        selectedRecord: primaryChain.selectedRecord,
        sourceType: primaryChain.selectedRecord?.sourceType || null,
        granularity: primaryChain.selectedGranularity,
        rawScore: null,
        maxScore: primaryChain.selectedMaxScore,
        normalizedScore: null,
        configuredWeight: weightMeta.configuredWeight,
        appliedWeight: null,
        weightedContribution: null,
        included: false,
        inclusionStatus: 'excluded_invalid_score',
        exclusionReason: primaryChain.selectionReason,
        reassessmentResolution: primaryChain,
      });
      continue;
    }

    if (primaryChain.selectedNormalizedScore === null) {
      const status = primaryChain.selectedScoreStatus;
      let inclusionStatus: AssessmentCalculationBreakdownItem['inclusionStatus'];
      if (status === 'absent') {
        inclusionStatus = 'excluded_absent';
        absentAssessmentCount += 1;
      } else if (status === 'exempt') {
        inclusionStatus = 'excluded_exempt';
        exemptAssessmentCount += 1;
      } else {
        inclusionStatus = 'excluded_not_assessed';
        missingAssessmentCount += 1;
      }
      excludedAssessmentCount += 1;
      breakdown.push({
        assessmentId,
        assessmentTitle: title,
        category,
        tpIds,
        selectedSourceRecordId: primaryChain.selectedRecord?.id || null,
        selectedRecord: primaryChain.selectedRecord,
        sourceType: primaryChain.selectedRecord?.sourceType || null,
        granularity: primaryChain.selectedGranularity,
        rawScore: null,
        maxScore: primaryChain.selectedMaxScore,
        normalizedScore: null,
        configuredWeight: weightMeta.configuredWeight,
        appliedWeight: null,
        weightedContribution: null,
        included: false,
        inclusionStatus,
        exclusionReason: primaryChain.selectionReason,
        reassessmentResolution: primaryChain,
      });
      continue;
    }

    if (entry.isLegacyFallback) {
      diagnostics.push({
        code: 'LEGACY_SUMMARY_FALLBACK',
        severity: 'info',
        siswaId: ctx.siswaId,
        assessmentId,
        recordId: primaryChain.selectedRecord?.id,
        tpId: tpIds.length === 1 ? tpIds[0] : undefined,
        message: `Menggunakan skor ringkasan legacy "${assessmentId}" sebagai fallback karena bukti terperinci belum tersedia.`,
      });
    }

    const idx = breakdown.length;
    breakdown.push({
      assessmentId,
      assessmentTitle: title,
      category,
      tpIds,
      selectedSourceRecordId: primaryChain.selectedRecord?.id || null,
      selectedRecord: primaryChain.selectedRecord,
      sourceType: primaryChain.selectedRecord?.sourceType || null,
      granularity: primaryChain.selectedGranularity,
      rawScore: primaryChain.selectedRawScore,
      maxScore: primaryChain.selectedMaxScore,
      normalizedScore: primaryChain.selectedNormalizedScore,
      configuredWeight: weightMeta.configuredWeight,
      appliedWeight: null,
      weightedContribution: null,
      included: true,
      inclusionStatus: entry.isLegacyFallback ? 'included_legacy_fallback' : 'included',
      exclusionReason: null,
      reassessmentResolution: primaryChain,
    });
    scoredCandidates.push({
      assessmentId,
      breakdownIndex: idx,
      isLegacyFallback: entry.isLegacyFallback,
      weightedUnit: {
        key: assessmentId,
        assessmentId,
        normalizedScore: primaryChain.selectedNormalizedScore,
        configuredWeight: weightMeta.configuredWeight,
        hasConfiguredWeight: weightMeta.hasConfiguredWeight,
        rawWeightValue: weightMeta.rawValue,
      },
    });
  }

  // Run weighted aggregation over eligible scored candidates
  const weightedRes = resolveWeightedAggregation(
    scoredCandidates.map((c) => c.weightedUnit),
    policy,
    { siswaId: ctx.siswaId }
  );
  diagnostics.push(...weightedRes.diagnostics);

  const hasBlockingConfigError = diagnostics.some(
    (d) =>
      d.severity === 'error' &&
      (d.code === 'INVALID_WEIGHT' || d.code === 'AMBIGUOUS_ASSESSMENT_COMPONENTS')
  );
  const hasBlockingDataError = diagnostics.some(
    (d) =>
      d.severity === 'error' &&
      (d.code === 'INVALID_SCORE' ||
        d.code === 'INVALID_ASSESSMENT_DEFINITION' ||
        d.code === 'INVALID_TP_RELATIONSHIP' ||
        d.code === 'UNKNOWN_STUDENT_ID')
  );

  if (hasBlockingConfigError || hasBlockingDataError) {
    const status: SubjectGradeCalculationStatus = hasBlockingConfigError
      ? 'invalid_configuration'
      : 'invalid_data';
    const sanitizedBreakdown = breakdown.map((item) =>
      item.included
        ? {
            ...item,
            included: false,
            appliedWeight: null,
            weightedContribution: null,
            exclusionReason:
              item.exclusionReason ||
              'Perhitungan nilai akhir ditahan karena terdapat kesalahan konfigurasi atau data tidak valid.',
          }
        : item
    );
    return {
      policyVersion: GRADE_CALCULATION_POLICY_VERSION,
      siswaId: ctx.siswaId,
      academicContext: ctx.academicContext,
      finalScore: null,
      unroundedFinalScore: null,
      predikatKKTP: 'Belum Dinilai',
      kktpThreshold,
      status,
      weightingMode: 'not_applicable',
      includedAssessmentCount: 0,
      excludedAssessmentCount: breakdown.length,
      missingAssessmentCount,
      absentAssessmentCount,
      exemptAssessmentCount,
      appliedTotalWeight: 0,
      breakdown: sanitizedBreakdown,
      diagnostics: dedupDiagnostics(diagnostics),
    };
  }

  if (scoredCandidates.length === 0 || !weightedRes.valid || weightedRes.unroundedScore === null) {
    diagnostics.push({
      code: 'NO_ELIGIBLE_ASSESSMENTS',
      severity: 'warning',
      siswaId: ctx.siswaId,
      message: 'Siswa belum memiliki catatan asesmen bernilai valid yang memenuhi syarat perhitungan.',
    });
    return {
      policyVersion: GRADE_CALCULATION_POLICY_VERSION,
      siswaId: ctx.siswaId,
      academicContext: ctx.academicContext,
      finalScore: null,
      unroundedFinalScore: null,
      predikatKKTP: 'Belum Dinilai',
      kktpThreshold,
      status: 'insufficient_data',
      weightingMode: 'not_applicable',
      includedAssessmentCount: 0,
      excludedAssessmentCount,
      missingAssessmentCount,
      absentAssessmentCount,
      exemptAssessmentCount,
      appliedTotalWeight: 0,
      breakdown,
      diagnostics: dedupDiagnostics(diagnostics),
    };
  }

  for (const cand of scoredCandidates) {
    const appliedWeight = weightedRes.appliedWeightsByKey.get(cand.weightedUnit.key) ?? null;
    const weightedContribution =
      weightedRes.weightedContributionsByKey.get(cand.weightedUnit.key) ?? null;
    const currentItem = breakdown[cand.breakdownIndex];
    breakdown[cand.breakdownIndex] = {
      ...currentItem,
      appliedWeight,
      weightedContribution,
    };
  }

  const decimalPlaces = resolveDecimalPlaces(policy);
  const unroundedFinalScore = weightedRes.unroundedScore;
  const finalScore = roundCalculationScore(unroundedFinalScore, decimalPlaces);
  const predikatKKTP: PredikatKKTP = classifyPredikatKKTPWithThreshold(
    snapFloatEpsilonForThreshold(unroundedFinalScore),
    kktpThreshold
  );
  const isPartial =
    missingAssessmentCount > 0 || absentAssessmentCount > 0 || hasComponentPartialMissing;

  return {
    policyVersion: GRADE_CALCULATION_POLICY_VERSION,
    siswaId: ctx.siswaId,
    academicContext: ctx.academicContext,
    finalScore,
    unroundedFinalScore,
    predikatKKTP,
    kktpThreshold,
    status: isPartial ? 'partial' : 'complete',
    weightingMode: weightedRes.weightingMode,
    includedAssessmentCount: scoredCandidates.length,
    excludedAssessmentCount,
    missingAssessmentCount,
    absentAssessmentCount,
    exemptAssessmentCount,
    appliedTotalWeight: weightedRes.totalWeight,
    breakdown,
    diagnostics: dedupDiagnostics(diagnostics),
  };
}

export function calculateStudentSubjectGrade(
  params: StudentSubjectGradeParams
): SubjectGradeCalculationResult {
  const ctx = prepareStudentCalculationContext(params);
  return calculateStudentSubjectGradeFromContext(ctx, params);
}

export function calculateClassSubjectGrades(
  params: ClassSubjectGradeParams
): ClassSubjectGradeCalculationResult {
  const index = prepareClassCalculationIndex(params);
  const targetStudentIds = resolveStudentTargetIdsForBatch({
    explicitIds: params.siswaIds,
    includeArchived: params.includeArchived,
    kelasHarian: params.kelasHarian,
    recordsByStudentId: index.recordsByStudentId,
  });

  const resultsByStudentId: Record<string, SubjectGradeCalculationResult> = {};
  const studentResults: SubjectGradeCalculationResult[] = [];
  const allDiagnostics: CalculationDiagnostic[] = [...index.baseDiagnostics];

  for (const siswaId of targetStudentIds) {
    const ctx = buildStudentContextFromIndex(index, siswaId, params.studentOverview);
    const result = calculateStudentSubjectGradeFromContext(ctx, params);
    resultsByStudentId[siswaId] = result;
    studentResults.push(result);
    allDiagnostics.push(...result.diagnostics);
  }

  return {
    policyVersion: GRADE_CALCULATION_POLICY_VERSION,
    academicContext: index.academicContext,
    resultsByStudentId,
    studentResults,
    diagnostics: dedupDiagnostics(allDiagnostics),
  };
}
