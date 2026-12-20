# TASK RN-01B-FIX — Grade Ledger Integrity, Reconciliation & Cloud Sync Corrections Report

**Project:** AsesMerdeka  
**Branch:** `staging`  
**HEAD Commit:** `9e4ae0e9acb5f0fe1b962498eba6643ad8697a5d` (unmodified; 0 staged changes; 0 commits/pushes)  
**Predecessor QA Report:** `docs/research/REKAP_NILAI_RN-01B_QA_VERIFICATION.md` (preserved unchanged as historical QA record)  
**Final Verdict:** **`COMPLETE`**

---

## 1. Original QA Findings & Root Causes Corrected

| QA Defect | Original QA Finding | Root Cause |
|---|---|---|
| **Fix 1 (Defect A & Module Alignment)** | Cross-assessment reassessments (e.g., `tes` -> `proyek`) generated dangling `originalRecordId` (`"rec_auto_q5t3vg"` instead of `"rec_auto_leip5v"`), and `'kelas_harian_remedial'` in `VERIFIED_AUTO_SOURCE_MODULES` was never emitted. | `syncLegacyKelasHarianToLedger` hashed `ev.originalEvidenceId` with the reassessment's own `evAssessmentId` instead of looking up the original evidence's assessment, and emitted `'kelas_harian_bukti'` for both initial and reassessment evidence items. |
| **Fix 2 (Defect C — Validation Bypass)** | `syncLegacyKelasHarianToLedger` accepted unknown students (`ghost_student_not_in_roster`), silently clamped scores (`-25 -> 0`, `145 -> 100`), coerced invalid `skalaSkor: 0` to `100`, and accepted empty evidence/TP IDs. | Legacy sync skipped `validateGradeRecapRecord`, clamped numbers inline, and derived TP/student sets too permissively without returning structured rejections or protecting previously stored valid records from malformed inputs. |
| **Fix 3 (Defect B — Attempt Number Drift)** | Deleting unrelated `TP 2` evidence (`ev_init_2`) changed `attemptNumber` on untouched `TP 1` reassessment (`4 -> 3`). | `syncLegacyKelasHarianToLedger` derived `attemptNumber` from the flat global evidence array index (`evIdx + 2`). |
| **Fix 4A (Double-Counting Hazard)** | `buildReadOnlyLedgerStudentOverview.recordsByTpId` mixed summary scores (`kelas_harian_formatif`: `68`), initial evidence (`68`), and reassessment evidence (`90`) in a single TP list without granularity metadata. | `GradeRecapRecord` lacked `recordGranularity`, and `ReadOnlyLedgerStudentOverview` did not expose separated summary vs itemized vs reassessment vs ledger-native buckets. |
| **Fix 4B (Defect E — Silent Overwrite)** | `excel_import` targeting a `(siswaId, assessmentId, attemptId)` slot owned by `manual` silently overwrote `manual` (`82 -> 55`). | `upsertGradeRecapRecord` only blocked overwriting `internal_auto` and allowed any other differing `sourceType` on the same logical slot to overwrite silently. |
| **Fix 5 (Defect D — False Sync Conflicts)** | Two devices running cold sync on identical legacy data at `10:00Z` vs `10:05Z` produced `13` false conflicts. | `mergeGradeRecapLedgerCollectionThreeWay` used timestamp-sensitive `stableEqual(l, s)` that treated `createdAt`, `updatedAt`, and `sourceRef.syncedAt` differences as substantive academic conflicts. |

---

## 2. Actual Corrections Implemented & Files Modified

### Files Modified / Created Specifically by `RN-01B-FIX`

1. **`src/types/kelasHarian.ts`** *(modified)*
   - Added optional `attemptNumber?: number` to `BuktiAsesmenSubTP`.
2. **`src/types/gradeRecapLedger.ts`** *(modified)*
   - Added `GradeRecordGranularity` (`'legacy_summary' | 'evidence_item' | 'reassessment' | 'assessment_record'`), optional `recordGranularity` on `GradeRecapRecord`, `GradeSourceConflictDetails` (with `conflictDetails` on `GradeLedgerMutationResult`), `LegacySyncRejectedItem`, `LegacySyncWarning`, and separated granularity fields on `ReadOnlyLedgerStudentOverview`.
3. **`src/utils/gradeRecapLedger.ts`** *(modified)*
   - **Two-pass legacy evidence reconciliation:** Pass 1 validates each `BuktiAsesmenSubTP` item and indexes valid items by `evidenceId` (`stagedByEvId`) plus persisted records by `${siswaId}::${evidenceId}`. Pass 2 resolves `ev.originalEvidenceId` through the original evidence's actual assessment/record (`originalRecordId === originalRecord.id`), emits `module: 'kelas_harian_remedial'` strictly for real score/evidence reassessment entries (never fabricating automatic scores from scoreless `riwayatRemedial` plans), and emits `MISSING_ORIGINAL_EVIDENCE_LINK` without forging IDs when the original evidence is absent.
   - **Strict validation & zero clamping:** Removed all `Math.min`/`Math.max` clamping and `skalaSkor <= 0 -> 100` coercions. `validSiswaIds` is built solely from `daftarSiswa` + `archivedSiswa`; TP keys/IDs are validated strictly against `tpList`; formatif, sumatif, and evidence candidates pass through `validateGradeRecapRecord`. `LegacySyncSummary` now returns `acceptedCount`, `rejectedCount`, `rejectedRecords`, `validationErrors`, `warnings`, and `hasValidationErrors`. Previously valid persisted records are preserved untouched even when malformed legacy inputs temporarily appear.
   - **Context-specific deterministic `attemptNumber`:** Replaced `evIdx + 2` with deterministic grouping by `(siswaId, assessmentId)` for initial evidence and `(siswaId, reassessment chain)` for reassessments, ordered deterministically by `(tanggal, createdAt, evId)`, preserving valid explicit `ev.attemptNumber` and persisted `attemptNumber` values without being affected by unrelated insertions, deletions, or array reordering.
   - **Granularity separation & conflict policy:** Exported `resolveGradeRecordGranularity`, separated `legacySummaryRecords`/`legacySummaryByTpId`, `evidenceRecords`/`evidenceItemsByTpId`, `reassessmentRecords`/`reassessmentItemsByTpId`, and `ledgerNativeRecords`/`ledgerNativeByTpId` on `ReadOnlyLedgerStudentOverview` (excluding `legacy_summary` from `recordsByTpId`), and added `SOURCE_RECORD_CONFLICT` guard inside `upsertGradeRecapRecord`.
4. **`src/utils/cloudSyncManager.ts`** *(surgical modification inside RN-01B section only; global `stableEqual` and all `workspaceGeneration` hunks untouched)*
   - Added scoped semantic comparison helpers (`pickEarlierIso`, `pickLaterIso`, `stripGradeLedgerVolatileMetadata`, `areGradeLedgerItemsSemanticallyEqual`, `reconcileSemanticallyEqualLedgerItem`) used exclusively by `mergeGradeRecapLedgerCollectionThreeWay`, sorted merged item IDs deterministically (`orderedIds.sort`), and applied commutative `createdAt`/`updatedAt`/`lastLegacySyncAt` resolution in `analyzeWorkspaceConflict` `// 2b.`.
5. **`src/utils/__tests__/taskRN01BFixIntegrity.test.ts`** *(created)*
   - Added 6 focused regression tests reproducing all 5 QA defect classes end-to-end.

*(Untouched by RN-01B-FIX: `package.json`, `api/*`, `src/utils/learningMasteryEngine.ts`, `src/utils/remedialTrackingEngine.ts`, `computeNilaiAkhir` formulas, UI components, and `docs/research/REKAP_NILAI_RN-01B_QA_VERIFICATION.md`.)*

---

## 3. Data Integrity, Granularity, Conflict & Sync Policies Established

- **Data Integrity Guarantees:**
  - Every projected formatif (`0–100`), sumatif (`0–100`), and evidence record (`0–skalaSkor`, custom `maxScore > 0` preserved) enters `GradeRecapLedgerV2` only after passing `validateGradeRecapRecord`.
  - Unknown student IDs (absent from both `daftarSiswa` and `archivedSiswa`), unknown/empty TP IDs, empty evidence IDs, non-positive `maxScore`, negative `rawScore`, and `rawScore > maxScore` are rejected explicitly in `rejectedRecords` / `validationErrors` without silent clamping or destructive deletion of previously synced valid records.
  - Legitimate `archivedSiswa` academic records remain valid and preserved.
- **Record Granularity Policy (`GradeRecordGranularity`):**
  - `'legacy_summary'`: aggregated TP formatif & STS/SAS/Praktik projections (`kelas_harian_formatif`, `kelas_harian_sumatif`); accessible via `legacySummaryRecords` / `legacySummaryByTpId` and excluded from `recordsByTpId`.
  - `'evidence_item'`: itemized initial evidence (`kelas_harian_bukti`); accessible via `evidenceRecords` / `evidenceItemsByTpId` and `recordsByTpId`.
  - `'reassessment'`: remedial/reassessment evidence (`kelas_harian_remedial`) and ledger-native `attemptRole === 'reassessment'`; accessible via `reassessmentRecords` / `reassessmentItemsByTpId` and `recordsByTpId`, linked via verified `originalRecordId`.
  - `'assessment_record'`: ledger-native initial `manual` / `excel_import` records; accessible via `ledgerNativeRecords` / `ledgerNativeByTpId` and `recordsByTpId`.
  - `legacySnapshot` remains a frozen reference property, separate from ledger collections.
- **Source Conflict Policy (`upsertGradeRecapRecord`):**
  - Logical conflict slot is defined by `(contextScopeKey, siswaId, assessmentId, attemptId)` (plus `(contextScopeKey, siswaId, assessmentId)` initial protection when non-auto writes collide with initial `internal_auto`, and `(importBatchId, siswaId, assessmentId, importRowKey, attemptId)` for Excel idempotency).
  - Exact identical re-inserts from the same source return `action: 'unchanged'` (idempotent).
  - Cross-source collisions return an explicit rejection without mutating `ledger`:
    - Any non-auto write colliding with `internal_auto`: `PROTECTED_AUTO_SCORE_CONFLICT`.
    - Any source mismatch on the same logical slot (`manual` vs `excel_import`, `excel_import` vs `manual`, etc.): `SOURCE_RECORD_CONFLICT` with full `GradeSourceConflictDetails`.
- **Cloud Sync Comparison Policy (`mergeGradeRecapLedgerCollectionThreeWay`):**
  - Global `stableEqual` remains unchanged for all other storage domains.
  - `GradeRecapLedgerV2` item comparison strips only volatile timestamps (`createdAt`, `updatedAt`, `sourceRef.syncedAt`) without mutating inputs, preserving comparisons over `siswaId`, `tpIds`, `subTpIds`, `rawScore`, `maxScore`, `scoreStatus`, `attemptId`, `attemptRole`, `attemptNumber`, `evidenceId`, `originalRecordId`, `recordGranularity`, `sourceType`, `sourceRef.module`, `sourceRef.sourceRecordId`, `importBatchId`, `importRowKey`, `title`, `category`, `defaultMaxScore`, `originType`, and `notes`.
  - Semantically identical items reconcile deterministically (`min(createdAt)`, `max(updatedAt)`, `max(syncedAt)`) regardless of argument order (`merge(A, B) === merge(B, A)`); genuine academic divergences emit `CloudConflictItem` (`kind: 'rekap_ledger_collection'`).

---

## 4. Regression Tests & Verification Results (Post-Final-Edit)

| Command | Scope | Observed Result |
|---|---|---|
| `npx vitest run src/utils/__tests__/taskRN01BFixIntegrity.test.ts src/utils/__tests__/taskRN01BGradeFoundation.test.ts src/utils/__tests__/task6AcademicRecordsIntegrity.test.ts src/utils/__tests__/task8_3AKktpAndLearningMastery.test.ts src/utils/__tests__/task11_1CoreRemedialTrackingAndReassessment.test.ts src/utils/__tests__/task6_4_2LegacyRecoveryAndPepperPolicy.test.ts src/utils/__tests__/task12_4_6CloudSyncPayloadReliability.test.ts src/utils/__tests__/task6_2CloudSyncReliability.test.ts src/utils/__tests__/task6_3CloudSyncSecurityAndConcurrency.test.ts` | 9 targeted suites covering RN-01B-FIX, RN-01B, finalization/academic integrity, KKTP/mastery, remedial, legacy PIN recovery, and Cloud Sync reliability/security | **9 files passed · 77/77 tests passed** |
| `npx vitest run` | Complete repository Vitest suite | **55 files passed · 465/465 tests passed** |
| `npm test` | `node --test tests/productionReadiness.test.mjs` | **30/30 passed · 0 failed** |
| `npm run build` | `tsc -b && vite build` | **Exit code 0** (`2503 modules transformed`, built in `1.32s`) |
| `npm run lint` | `oxlint` across 216 files | **Exit code 0 · 0 warnings · 0 errors** |

---

## 5. Remaining Limitations & Handoff Note

1. **Git baseline limitation:** As noted in `REKAP_NILAI_RN-01B_QA_VERIFICATION.md`, no saved Git commit/stash/patch snapshot exists from before RN-01B began; mixed historical changes in shared pre-existing dirty files (`cloudSyncManager.ts`, `task6_4_2LegacyRecoveryAndPepperPolicy.test.ts`) were preserved surgically by hunk inspection, while clean RN-01B-FIX edits are isolated to the 5 files listed in Section 2. Consider creating a checkpoint branch/commit before beginning RN-02.
2. **Caller responsibility on direct ledger writes:** `upsertGradeRecapRecord` and `deleteGradeRecapRecord` enforce finalized e-Rapor protection (`FINALIZED_SCORE_LOCKED`) when callers provide `options.kelasHarian`; RN-02 UI/service adapters must always pass active `kelasHarian` when mutating ledger records.
3. **Runtime wiring:** UI consumers for `GradeRecapLedgerV2` (Rekap Nilai table, Excel import UI, PDF/Excel export, conflict-resolution UI for `SOURCE_RECORD_CONFLICT`) remain out of scope here and are ready to be built cleanly in **RN-02**.
