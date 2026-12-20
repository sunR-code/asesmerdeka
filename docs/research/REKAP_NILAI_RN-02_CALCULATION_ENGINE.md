# TASK RN-02 — Grade Calculation Engine & TP Achievement Engine

- **Project:** AsesMerdeka
- **Stage:** `RN-02` — Pure Calculation Engine & TP Achievement Engine (`rn02_v1`)
- **Branch:** `staging`
- **HEAD Commit:** `9e4ae0e9acb5f0fe1b962498eba6643ad8697a5d` (unmodified; 0 staged changes; 0 commits/pushes)
- **Predecessor Reports:** `REKAP_NILAI_RN-01A_AUDIT.md`, `REKAP_NILAI_RN-01B_FOUNDATION.md`, `REKAP_NILAI_RN-01B_QA_VERIFICATION.md`, `REKAP_NILAI_RN-01B_FIX_REPORT.md`
- **Documentation Path:** `docs/research/REKAP_NILAI_RN-02_CALCULATION_ENGINE.md`
- **Final Verdict:** **`COMPLETE`**

---

## 1. Architecture Summary

RN-02 adds a pure, deterministic, strictly read-only calculation layer on top of `GradeRecapLedgerV2` (`RN-01B` / `RN-01B-FIX`), legacy `KelasHarianData.daftarNilai`, and existing KKTP / learning mastery rules (`learningMasteryEngine.ts`), without modifying any existing storage schemas, calculation formulas, UI components, or adding any external dependencies.

Two strictly separated academic outcomes are computed:
1. **Final Subject Grade (`src/utils/gradeCalculationEngine.ts`):** Consolidated subject-level score per student across eligible assessments, normalized to 0–100 and aggregated by configured assessment weights (`FinalGrade = SUM(normalizedScore × weight) / SUM(weight)`). A multi-TP assessment (`tpIds.length > 1`) contributes **once** to the subject grade.
2. **Individual TP Achievement (`src/utils/tpAchievementEngine.ts`):** Independent mastery score, KKTP classification (`Tercapai` / `Perlu Bimbingan` / `Belum Dinilai`), and KKTP predicate per `CustomTPItem`, calculated **strictly** from evidence connected to that specific TP. Subject-level sumatif assessments (`STS`, `SAS`, `Praktik`) and overall subject averages are **never** used to fill or substitute missing TP evidence.

Shared normalization, context validation, record deduplication, read-only input adaptation (`GradeRecapLedgerV2`, `ReadOnlyLedgerStudentOverview`, `KelasHarianData`), reassessment chain resolution, and weighted aggregation live in `src/utils/gradeCalculationAdapter.ts`, backed by immutable result/diagnostic contracts in `src/types/gradeCalculation.ts`.

---

## 2. Normalization Rules

Implemented via `normalizeRawScore(rawScore, maxScore)` and `roundCalculationScore(value, decimalPlaces = 2)` in `src/utils/gradeCalculationAdapter.ts`:

- **Formula:** `normalizedScore = (rawScore * 100) / maxScore` (exact IEEE-754 floating-point ratio `(rawScore / maxScore) * 100`, ordered to avoid binary fraction drift such as `(57 / 100) * 100`).
- **Immutability:** `rawScore` and `maxScore` are preserved untouched on ledger records and exposed verbatim inside `breakdown[]` and `selectedEvidence[]`. Normalized scores exist solely as derived calculation fields.
- **Validation (zero silent clamping):**
  - `maxScore` must be a finite number `> 0` (`<= 0`, `NaN`, or `Infinity` rejects with `INVALID_SCORE`).
  - For `scoreStatus === 'scored'`, `rawScore` must be finite with `0 <= rawScore <= maxScore`. Negative values or values exceeding `maxScore` reject with `INVALID_SCORE` and halt invalid-data calculation (`status: 'invalid_data'`, `finalScore: null`).
- **Precision & Rounding:** No intermediate rounding is applied during aggregation. Rounding (`roundCalculationScore`, default `2` decimal places, configurable `0..6` via `GradeCalculationPolicy.decimalPlaces`) is applied **only** to the final displayed outputs (`finalScore`, `achievementScore`).

### Concrete Verification Example A — Normalization & Deferred Rounding

| Assessment | `rawScore` | `maxScore` | Internal `normalizedScore` | Weight | Weighted Term |
|---|---:|---:|---:|---:|---:|
| Quiz 1 | `45` | `50` | `90` | `1` | `90` |
| Quiz 2 | `18` | `20` | `90` | `1` | `90` |
| Rubric 1 | `75` | `75` | `100` | `1` | `100` |
| Essay Fraction A | `2` | `3` | `66.66666666666667` | `1` | `66.66666666666667` |
| Essay Fraction B | `1` | `3` | `33.33333333333333` | `1` | `33.33333333333333` |

- Pairing Essay Fraction A + B with equal weight `1`:
  `SUM = (66.66666666666667 + 33.33333333333333) = 100`, `Final = 100 / 2 = 50` (exact, whereas premature integer/2-decimal rounding `66.67 + 33.33 = 100` happens to match here, and for `1/3 + 1/3 = 66.67`, displaying `66.67` only at the boundary prevents systematic `66.66` truncation drift).
- Evaluating Essay Fraction A alone: `unroundedFinalScore = 66.66666666666667`, `finalScore = 66.67`.

---

## 3. Subject-Level Weighting Formula

Implemented via `resolveWeightedAggregation` in `src/utils/gradeCalculationAdapter.ts` and invoked by `calculateStudentSubjectGrade`:

$$\text{FinalGrade} = \frac{\sum_{i \in \text{eligible}} (\text{normalizedScore}_i \times w_i)}{\sum_{i \in \text{eligible}} w_i}$$

### Configuration Rules
1. **Weight Lookup Precedence:** `policy.assessmentWeightOverrides[assessmentId]` (if explicitly present) → `GradeAssessmentDefinition.weight` (if defined) → unconfigured.
2. **Equal Default Mode (`weightingMode: 'equal_default'`):** When **no** eligible assessments have a configured weight, every eligible assessment receives `appliedWeight = 1` (equal average).
3. **Explicit Weighted Mode (`weightingMode: 'explicit_weighted'`):** When **all** eligible assessments have valid positive finite weights (`weight > 0`), weights are normalized directly by `SUM(weight)`; sums do not need to equal `100`.
4. **Mixed Configuration Fallback (`weightingMode: 'mixed_with_default_fallback'`):** When some assessments define positive weights and others leave `weight` unconfigured (`undefined`), unconfigured assessments receive `policy.defaultMixedWeight ?? 1` and emit a `DEFAULT_WEIGHT_APPLIED` (`warning`) diagnostic naming the `assessmentId`.
5. **Strict Rejection of Invalid Weights:** Any configured weight that is `0`, `< 0`, `null`, non-numeric, `NaN`, or `Infinity` triggers `INVALID_WEIGHT` (`severity: 'error'`) and sets `finalScore: null`, `status: 'invalid_configuration'`. Invalid weights are **never** silently discarded.
6. **Multi-TP Assessment Single Contribution:** Assessments are grouped by `anchorAssessmentId` **before** weighting. An assessment mapped to `k` TPs (`tpIds: [TP1, TP2, TP3]`) appears **once** in `breakdown[]` with weight `w_i` (not `k * w_i`).
7. **Component Ambiguity Guard:** If multiple initial/non-reassessment records under a non-`legacy_projected` (`manual_defined` / `instrument_linked` / `excel_column`) `assessmentId` lack an aggregation rule, the engine aborts with `AMBIGUOUS_ASSESSMENT_COMPONENTS` (`status: 'invalid_configuration'`, `finalScore: null`) instead of inventing a formula. Multiple `BuktiAsesmenSubTP` items grouped under a single `legacy_projected` `assess_legacy_ev_<tp::jenisBukti>` bucket safely average via arithmetic mean inside that assessment and expose `componentChains[]`.

### Concrete Verification Example B — Weighted Multi-TP Calculation (Sum ≠ 100)

- Assessment `a_multi` (`tpIds: [TP1, TP2, TP3]`, `weight: 2`): `rawScore = 90`, `maxScore = 100` → `normalizedScore = 90`
- Assessment `a_single` (`tpIds: [TP1]`, `weight: 1`): `rawScore = 60`, `maxScore = 100` → `normalizedScore = 60`
- Subject Grade = `(90 * 2 + 60 * 1) / (2 + 1) = 240 / 3 = 80` (counted once for `a_multi`, even though `a_multi` feeds both `TP1` and `TP2` in `tpAchievementEngine`).

### Concrete Verification Example C — Mixed Weights

- Assessment `a1` (`weight: 3`): `normalizedScore = 80`
- Assessment `a2` (`weight: undefined`): receives default `1`, emits `DEFAULT_WEIGHT_APPLIED`, `normalizedScore = 100`
- Subject Grade = `(80 * 3 + 100 * 1) / (3 + 1) = 340 / 4 = 85`.

---

## 4. Assessment Eligibility Policy

Every candidate assessment record/chain passes through:
1. **Academic Context Verification (`validateAcademicContextCompatibility`):** Ensures matching `schoolId`, `tahunAjaran`, `jenjang`, `kelas`, `rombel`, `mataPelajaran`, `semesterCode`, and `scopeKey`. Foreign-context records or mismatched expectations abort with `INVALID_ACADEMIC_CONTEXT` (`finalScore: null`, `status: 'invalid_context'`).
2. **Student Roster Verification:** When `kelasHarian` (`daftarSiswa` + `archivedSiswa`) or `studentOverview` is supplied, `siswaId` must match validly; unknown IDs fail with `UNKNOWN_STUDENT_ID`. Notice students with identical names (`"Andi Wijaya"`) remain strictly keyed by `siswaId`.
3. **Assessment Definition Validation:** When a definition catalog (`ledger.assessments` or `assessments`) is supplied, each referenced `assessmentId` must exist and pass `validateGradeAssessmentDefinition` (`INVALID_ASSESSMENT_DEFINITION`).
4. **TP Membership Integrity:** Validates record `tpIds` against `assessment.tpIds` (when non-empty) and active `tpList` (`INVALID_TP_RELATIONSHIP`).
5. **Simulation Isolation:** Legacy `KelasHarianData` classified as `simulation_demo` (`isKelasHarianSimulated`) is skipped by default with `SIMULATED_DATA_SKIPPED` unless `policy.includeSimulatedLegacy === true`.

---

## 5. Missing Score and Status Policy

Implemented across `evaluateAttemptRecord`, `calculateStudentSubjectGrade`, and `calculateStudentTPAchievement`:

| `scoreStatus` | `rawScore` Constraint | Numeric Aggregation | Resulting Status / Classification | Diagnostic Code |
|---|---|---|---|---|
| `'scored'` | Finite `0 <= rawScore <= maxScore` (including `0`) | **Included** (explicit `0` contributes `0`) | `'complete'` (or `'partial'` if other items missing/absent); TP: `'Tercapai'` / `'Perlu Bimbingan'` | *(none; `LEGACY_SUMMARY_FALLBACK` / `REASSESSMENT_SELECTED` if applicable)* |
| `'absent'` | Must be `null` | **Excluded** (never converted to `0`) | `'partial'` if others scored, else `'insufficient_data'` / TP `'insufficient_evidence'` | `'ASSESSMENT_ABSENT'` |
| `'exempt'` | Must be `null` | **Excluded** (never converted to `0`) | Exempt alone on TP → `achievementClassification: 'exempt'`, `completeness: 'exempt_only'` | `'ASSESSMENT_EXEMPT'` |
| `'not_assessed'` | Must be `null` | **Excluded** (never converted to `0`) | `'partial'` if others scored, else `'insufficient_data'` / TP `'insufficient_evidence'` | `'MISSING_SCORE'` |
| Zero eligible scored items | N/A | **Null (`finalScore: null` / `achievementScore: null`)** | Subject: `'insufficient_data'`; TP: `'no_evidence'` or `'insufficient_evidence'` (`'Belum Dinilai'`) | `'NO_ELIGIBLE_ASSESSMENTS'` / `'MISSING_TP_EVIDENCE'` |

---

## 6. Reassessment Selection Policy

Implemented in `resolveReassessmentChains` (`src/utils/gradeCalculationAdapter.ts`):

1. **Relationship & Cross-TP Isolation:** Reassessment records (`attemptRole === 'reassessment'` or `granularity === 'reassessment'`) resolve `originalRecordId` through cycle-guarded lookup (`resolveRootAnchorRecord`). Any reassessment pointing to a nonexistent record, a different student/context, or an incompatible TP (`tpIds` disjoint) is rejected with `INVALID_TP_RELATIONSHIP` (`severity: 'error'`) and **never** replaces the unrelated TP's record. Cross-type legacy reassessments on the same TP (e.g., `tes` → `proyek` linked via `originalEvidenceId` / `originalRecordId`) anchor to the original assessment's chain (`anchorAssessmentId`) so they supersede cleanly without double-counting.
2. **Deterministic Ordering (Zero Wall-Clock Reliance):** Attempts in a chain are sorted strictly by `attemptRole` (`'initial'` < `'reassessment'`) → `attemptNumber` asc → `assessmentDate` asc → `attemptId` asc → `id` asc. `createdAt`, `updatedAt`, and `syncedAt` are never used to decide which score wins.
3. **Effective Selection Rule:** Within each chain, the **latest valid scored accepted reassessment** supersedes earlier attempts (`reassessmentSelected: true`, emits `REASSESSMENT_SELECTED`, earlier record IDs listed in `supersededRecordIds`). All attempts remain accessible in `reassessmentResolution` (`originalRecord`, `reassessmentRecords`, `allAttempts`).
4. **Invalid / Unscored Latest Fallback:** If a later reassessment has an invalid score (`rawScore: 150`) or is `not_assessed`, the chain falls back to the latest earlier valid scored attempt (`fallbackUsedAfterInvalidReassessment: true`), preserves that valid score without erasure, and reports the rejected latest attempt as an `INVALID_SCORE` (`warning`) or `MISSING_SCORE` diagnostic. Conversely, if a chain has *zero* valid scored attempts and contains an invalid score, `hasBlockingInvalidScore: true` halts calculation (`invalid_data`). If initial is `'absent'` and a valid scored make-up `'reassessment'` exists, the valid reassessment is selected cleanly.

> **Important Domain Distinction vs Legacy `analyzeStudentTPMastery`:**
> Existing `learningMasteryEngine.analyzeStudentTPMastery` intentionally preserves **initial-only** scores (`formatifScore` / `initialEvidenceViews`) separate from `reassessmentEvidenceViews` so finalized e-Rapor initial scores/descriptions remain untouched, while `remedialTrackingEngine.ts` tracks latest reassessment views separately for remedial display. In contrast, RN-02's consolidated evaluation (`calculateStudentTPAchievement` / `calculateStudentSubjectGrade`) resolves the **effective achievement** across each reassessment chain using the latest valid reassessment while keeping `originalRecord` and all prior attempts non-destructively accessible for inspection and auditability. Both modules coexist without altering `learningMasteryEngine.ts`.

---

## 7. Record Granularity and Double-Counting Protection

RN-02 leverages `GradeRecordGranularity` (`'legacy_summary' | 'evidence_item' | 'reassessment' | 'assessment_record'`) established in `RN-01B-FIX`:

- **Precedence Rule:** Valid scored detailed evidence (`evidence_item` / `reassessment` / `assessment_record` matching an assessment or legacy formatif TP covered by `kelas_harian_bukti` / `kelas_harian_remedial`) takes precedence over consolidated `legacy_summary` projections (`kelas_harian_formatif` / `kelas_harian_sumatif`).
- **Suppression & Diagnostics:** Any `legacy_summary` record superseded by valid detailed evidence is excluded with `inclusionStatus: 'excluded_duplicate_legacy_summary'` and diagnostic `DUPLICATE_EVIDENCE_EXCLUDED`, guaranteeing it is never summed together with the itemized evidence that produced it.
- **Fallback Transparency:** When detailed evidence is absent for an assessment/TP (e.g., TP 2 has only `nilaiFormatif[TP2] = 85`, or `STS`/`SAS` only), `legacy_summary` is included as `inclusionStatus: 'included_legacy_fallback'` with diagnostic `LEGACY_SUMMARY_FALLBACK`.
- **Ledger-Native Coexistence:** Independent `manual` and `excel_import` `assessment_record` entries (`assess_manual_*`, `assess_excel_*`) contribute alongside legacy records (unless sharing the exact same `assessmentId` or forming a duplicate ID conflict).

### Concrete Verification Example D — Legacy Summary vs Detailed Evidence Coexistence

Student Ani has legacy `nilaiFormatif = { TP1: 68, TP2: 85 }`, `STS = 80`, `SAS = 84`, plus detailed `buktiAsesmenSubTP` for `TP1` (`ev_tes = 30/50 = 60`, `ev_lkpd = 38/50 = 76`):
- **TP 1 detailed evidence present** → `legacy_fmt_TP1 (68)` is **excluded** (`DUPLICATE_EVIDENCE_EXCLUDED`).
- **TP 2 detailed evidence absent** → `legacy_fmt_TP2 (85)` is **included** (`LEGACY_SUMMARY_FALLBACK`).
- **Subject Grade** = `(60 + 76 + 85 + 80 + 84) / 5 = 385 / 5 = 77`.
- **TP 1 Achievement** = `(60 + 76) / 2 = 68` (Perlu Bimbingan vs KKTP 75).
- **TP 2 Achievement** = `85` (Tercapai via fallback).

---

## 8. TP Evidence Aggregation

Implemented in `src/utils/tpAchievementEngine.ts` (`calculateStudentTPAchievement`, `calculateStudentAllTPAchievements`, `calculateClassTPAchievements`):

1. Resolves canonical TP identity (`tp.id`, `tp.legacyTpId`, `tp.kode`) against active `tpList`.
2. Selects **only** resolved non-summary chains and unconsumed `legacy_summary` records explicitly connected to that TP (ignoring `STS`/`SAS`/`Praktik` and other TPs). Multi-TP assessments (`tpIds: [TP1, TP2]`) independently supply evidence to `TP1` and `TP2`.
3. Enforces detailed-vs-summary precedence and reassessment chain isolation per TP.
4. Supports both unconfigured equal-weight evidence averaging (matching `learningMasteryEngine` semantics across evidence items) and explicit per-assessment weighting (averaging grouped `legacy_projected` items per `assessmentId` first when explicit assessment weights exist so assessment weights are never inflated by multiple sub-items).
5. Distinguishes explicit `0` (`Perlu Bimbingan`, `completeness: 'complete'`) from missing/absent evidence (`Belum Dinilai`, `completeness: 'no_evidence' | 'insufficient_evidence'`, `MISSING_TP_EVIDENCE`) and `'exempt'` (`completeness: 'exempt_only'`).

### Concrete Verification Example E — Multi-TP vs Single-TP Isolation

- `a_tp1_kuis` (`tpIds: [TP1]`, weight `1`): `40/50 = 80`
- `a_multi_tp1_tp2` (`tpIds: [TP1, TP2]`, weight `3`): `46/50 = 92`
- `a_tp2_praktik` (`tpIds: [TP2]`, weight `1`): `60/100 = 60`
- `a_tp3_tugas` (`tpIds: [TP3]`, weight `1`): `50/100 = 50`
- `TP1 Achievement` (KKTP 75) = `(80*1 + 92*3) / 4 = 89` → **`Tercapai`** (`achieved`)
- `TP2 Achievement` (KKTP 80) = `(92*3 + 60*1) / 4 = 84` → **`Tercapai`** (`achieved`)
- `TP3 Achievement` (KKTP 72) = `50` → **`Perlu Bimbingan`** (`not_achieved`)
- `Subject Grade` = `(80*1 + 92*3 + 60*1 + 50*1) / (1 + 3 + 1 + 1) = 466 / 6 = 77.67`

---

## 9. KKTP Integration

Reuses `learningMasteryEngine.ts` functions read-only (zero duplication or modification of KKTP thresholds):
- **Threshold Hierarchy:** `resolveEffectiveKKTPThreshold({ tp, bobotPolicy, schoolProfile })` evaluates `CustomTPItem.kktpMinTuntas` → `BobotNilaiKebijakan.kktpMinTuntas` → `SchoolProfile.kktpMinTuntas` → `DEFAULT_KKTP_MIN_TUNTAS (71)`, tracking the resolved source (`'tp' | 'class_policy' | 'school_profile' | 'default'`) in `KKTPReferenceInfo.source`.
- **Mastery Status:** `classifyMasteryStatusKKTP(score, threshold)` returns `'Tercapai' | 'Perlu Bimbingan' | 'Belum Dinilai'`.
- **Dynamic Bands & Predikat:** `computeDynamicKKTPBands(threshold)` and `classifyPredikatKKTPWithThreshold(score, threshold)` classify `'Sangat Baik' | 'Baik' | 'Cukup' | 'Perlu Bimbingan' | 'Belum Dinilai'` consistently across both Subject Grade and TP Achievement (`snapFloatEpsilonForThreshold` guards `1e-12` IEEE-754 threshold drift like `74.99999999999999` vs `75`).

---

## 10. Calculation Result Contracts

Defined in `src/types/gradeCalculation.ts`:
- **Subject Level (`SubjectGradeCalculationResult`):** `policyVersion ('rn02_v1')`, `siswaId`, `academicContext`, `finalScore`, `unroundedFinalScore`, `predikatKKTP`, `kktpThreshold`, `status`, `weightingMode`, `includedAssessmentCount`, `excludedAssessmentCount`, `missingAssessmentCount`, `absentAssessmentCount`, `exemptAssessmentCount`, `appliedTotalWeight`, `breakdown[]` (`AssessmentCalculationBreakdownItem`), `diagnostics[]`.
- **TP Level (`TPAchievementResult`):** `policyVersion`, `siswaId`, `academicContext`, `tpId`, `tpKode`, `tpDescription`, `achievementScore`, `unroundedAchievementScore`, `masteryStatus`, `predikatKKTP`, `achievementClassification`, `completeness`, `kktp` (`KKTPReferenceInfo`), `evidenceCount`, `excludedEvidenceCount`, `usedLegacySummaryFallback`, `weightingMode`, `appliedTotalWeight`, `selectedEvidence[]`, `excludedEvidence[]`, `diagnostics[]`.
- **Machine-Readable Diagnostic Codes (`CalculationDiagnosticCode`):** `NO_ELIGIBLE_ASSESSMENTS`, `MISSING_SCORE`, `ASSESSMENT_ABSENT`, `ASSESSMENT_EXEMPT`, `INVALID_SCORE`, `INVALID_WEIGHT`, `DEFAULT_WEIGHT_APPLIED`, `MISSING_TP_EVIDENCE`, `LEGACY_SUMMARY_FALLBACK`, `REASSESSMENT_SELECTED`, `DUPLICATE_EVIDENCE_EXCLUDED`, `AMBIGUOUS_ASSESSMENT_COMPONENTS`, `INVALID_ACADEMIC_CONTEXT`, `INVALID_ASSESSMENT_DEFINITION`, `INVALID_TP_RELATIONSHIP`, `UNKNOWN_STUDENT_ID`, `SIMULATED_DATA_SKIPPED`.

---

## 11. Legacy Compatibility

- **Zero Breaking Changes:** `computeNilaiAkhir` (`src/utils/kelasHarianStorage.ts`), `analyzeStudentTPMastery` (`src/utils/learningMasteryEngine.ts`), `evaluateStudentTPRemedialTarget` (`src/utils/remedialTrackingEngine.ts`), `BukuNilaiTab.tsx`, `AutoDeskripsiRaporTab.tsx`, and existing report-card DOCX exports remain untouched.
- **Explicit Policy Boundary:**
  - `computeNilaiAkhir` implements category-level legacy weighting (`BobotNilaiKebijakan`: `bobotFormatif`, `bobotSTS`, `bobotSAS`, `bobotPraktik` over `nilaiFormatif` / `STS` / `SAS` / `Praktik`).
  - `calculateStudentSubjectGrade` implements consolidated assessment-level normalized weighting (`SUM(normalizedScore * weight) / SUM(weight)`) across `GradeRecapLedgerV2` (`internal_auto`, `manual`, `excel_import`) and projected `KelasHarianData` records.
  - Application-wide migration of e-Rapor/BukuNilaiTab UI consumers from legacy `computeNilaiAkhir` to the consolidated engine is intentionally deferred to **RN-03+**.

---

## 12. Files Created and Modified

### Created Exclusively by TASK RN-02
1. `src/types/gradeCalculation.ts` — Pure result, breakdown, diagnostic, policy, and adapter contracts.
2. `src/utils/gradeCalculationAdapter.ts` — Score normalization, rounding, academic context validation, read-only input indexing/adapter, deterministic reassessment chain resolver, and weighted aggregation helper.
3. `src/utils/gradeCalculationEngine.ts` — Subject-level final grade calculation (`calculateStudentSubjectGrade`, `calculateClassSubjectGrades`).
4. `src/utils/tpAchievementEngine.ts` — Independent TP achievement engine & KKTP integration (`calculateStudentTPAchievement`, `calculateStudentAllTPAchievements`, `calculateClassTPAchievements`).
5. `src/utils/__tests__/taskRN02GradeCalculation.test.ts` — 19 Vitest specs covering Sections 15A–E & 15G.
6. `src/utils/__tests__/taskRN02TPAchievement.test.ts` — 7 Vitest specs covering Sections 15F–G & legacy coexistence.
7. `docs/research/REKAP_NILAI_RN-02_CALCULATION_ENGINE.md` — This technical report.

### Pre-Existing Repository Files Modified by RN-02
- **None (`0` modified files added by RN-02).** `package.json`, `api/*`, `learningMasteryEngine.ts`, `remedialTrackingEngine.ts`, `kelasHarianStorage.ts`, `gradeRecapLedger.ts`, and `cloudSyncManager.ts` were not modified.

---

## 13. Automated Test Results (Observed Post-Final-Code-Edit)

| Command | Scope | Observed Result |
|---|---|---|
| `npx vitest run src/utils/__tests__/taskRN02GradeCalculation.test.ts src/utils/__tests__/taskRN02TPAchievement.test.ts src/utils/__tests__/taskRN01BFixIntegrity.test.ts src/utils/__tests__/taskRN01BGradeFoundation.test.ts src/utils/__tests__/task6AcademicRecordsIntegrity.test.ts src/utils/__tests__/task8_3AKktpAndLearningMastery.test.ts src/utils/__tests__/task11_1CoreRemedialTrackingAndReassessment.test.ts src/utils/__tests__/task6_4_2LegacyRecoveryAndPepperPolicy.test.ts src/utils/__tests__/task6_2CloudSyncReliability.test.ts src/utils/__tests__/task6_3CloudSyncSecurityAndConcurrency.test.ts src/utils/__tests__/task12_4_6CloudSyncPayloadReliability.test.ts` | 11 targeted Vitest suites covering RN-02 (`19` + `7` tests), RN-01B-FIX, RN-01B, academic integrity, KKTP/mastery, remedial, legacy PIN recovery, and Cloud Sync | **11 passed (11) · 103 passed (103)** (`12.20s`) |
| `npx vitest run` | Complete repository Vitest suite | **57 passed (57) · 491 passed (491)** (`19.41s`) |
| `npm test` | `node --test tests/productionReadiness.test.mjs` | **30 passed · 0 failed** (`3081.13ms`) |
| `npm run build` | `tsc -b && vite build` (`2503 modules transformed`) | **Exit code 0** (built in `1.31s`) |
| `npm run lint` | `oxlint` across `222 files` (`114 rules`) | **Exit code 0 · 0 warnings · 0 errors** (`352ms`) |

---

## 14. Known Limitations

1. **Assessment-level vs legacy category-level weight policy:** `calculateStudentSubjectGrade` uses per-assessment `GradeAssessmentDefinition.weight` (or `GradeCalculationPolicy.assessmentWeightOverrides`). Legacy `KelasHarianData.bobotNilai` (`bobotFormatif`, `bobotSTS`, `bobotSAS`, `bobotPraktik`) applies to `computeNilaiAkhir` and is **not** automatically translated into per-assessment weights unless callers supply explicit overrides; KKTP thresholds (`kktpMinTuntas`), however, are automatically inherited from `bobotPolicy`.
2. **Observation-only scoreless evidence (`skor: null`):** In pure score-based `GradeRecapRecord` entries, `not_assessed` observation records without numeric scores are treated as missing numeric evidence (`MISSING_SCORE`) rather than inferring subjective achievement from teacher notes alone; `learningMasteryEngine.analyzeStudentTPMastery` handles observation-only qualitative status separately.
3. **Ambiguous component grouping:** When multiple initial ledger-native (`manual_defined` / `excel_column` / `instrument_linked`) records share the same `assessmentId` without a component weight contract, RN-02 intentionally halts with `AMBIGUOUS_ASSESSMENT_COMPONENTS` rather than guessing an aggregation rule.

---

## 15. Dependencies for RN-03

- **Rekap Nilai UI & ViewModel wiring (RN-03+):** Consume `calculateClassSubjectGrades`, `calculateClassTPAchievements`, and `calculateStudentTPAchievement` directly as pure selectors without duplicating formulas in React components.
- **UI Weight Editor & Assessment Component Model:** Any UI creating assessments or importing Excel columns should populate `GradeAssessmentDefinition.weight` (or pass `assessmentWeightOverrides`), surface `DEFAULT_WEIGHT_APPLIED` / `INVALID_WEIGHT` / `AMBIGUOUS_ASSESSMENT_COMPONENTS` / `DUPLICATE_EVIDENCE_EXCLUDED` diagnostics cleanly, and keep distinct assessment columns under distinct `assessmentId`s.
- **Finalized e-Rapor Guard:** All writes from RN-03 UI (manual entry, Excel import) must continue routing through `upsertGradeRecapRecord(..., { kelasHarian })` so `FINALIZED_SCORE_LOCKED` remains enforced.
