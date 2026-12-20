# TASK RN-01B-QA — Final Architecture and Data Integrity Verification

**Project:** AsesMerdeka  
**Stage Audited:** RN-01B (`Grade Data Foundation, Identity Stability & Consolidation Ledger`)  
**Execution Mode:** Read-Only Architectural & Data Integrity QA Verification (only this report added)  
**Baseline Reviewed Against:** `docs/research/REKAP_NILAI_RN-01B_FOUNDATION.md`, RN-01B source modules, targeted tests, read-only Vite SSR execution probes, and Git repository state  
**Verdict:** **`BLOCKED`** — Do **NOT** start RN-02 until the small, targeted data-integrity and reconciliation fixes listed in Sections 2, 3, and 6 are applied.

---

## Executive Summary

The UI/domain finalization locks, deterministic student identity resolver, LocalStorage V2 prefix scoping, Backup/Restore round-trip, and payload/quota guards in RN-01B are fundamentally sound. However, read-only code inspection and empirical execution probes identified **multiple concrete blockers** in ledger ownership separation, legacy-to-ledger reconciliation, validation enforcement, and cold multi-device Cloud Sync conflict detection that make RN-01B **unsafe for direct RN-02 UI/Excel/PDF consumption without a targeted `RN-01B-FIX` patch**:

1. **Double-counting hazard & ownership contradiction:** `REKAP_NILAI_RN-01B_FOUNDATION.md` labels `GradeRecapLedgerV2` the authoritative store, whereas zero runtime UI components read or write it yet, and `syncLegacyKelasHarianToLedger` projects both summary `nilaiFormatif` (`kelas_harian_formatif`) and itemized `buktiAsesmenSubTP` (`kelas_harian_bukti`) + `reassessment` into the same `recordsByTpId[tpId]` array without a summary-vs-granular discriminator.
2. **Broken cross-evidence `originalRecordId` linkage:** When a reassessment uses a different `jenisBukti` than the original evidence, `syncLegacyKelasHarianToLedger` hashes the reassessment's `evAssessmentId` instead of the original evidence's `evAssessmentId`, producing dangling `originalRecordId` pointers that do not match any record in the ledger.
3. **Validation bypass during legacy sync:** `syncLegacyKelasHarianToLedger` never invokes `validateGradeRecapRecord`; it silently accepts unknown student IDs, clamps negative/out-of-range scores (`-25 -> 0`, `145 -> 100`), and coerces invalid evidence records (`id: ''`, `tpId: ''`, `skalaSkor: 0`) into ledger records.
4. **Spurious 3-way conflicts on cold multi-device sync:** `mergeGradeRecapLedgerCollectionThreeWay` uses strict timestamp-sensitive `stableEqual(l, s)`. Two devices syncing identical legacy `KelasHarianData` at different times with no prior ledger base generate false-positive conflicts on every single projected assessment and record.
5. **Unstable `attemptNumber` & silent `manual` vs `excel_import` overwrite:** Removing an unrelated earlier evidence item shifts `attemptNumber` on subsequent records (`evIdx + 2`), and writing `excel_import` onto a `(siswaId, assessmentId, attemptId)` slot occupied by `manual` silently overwrites `manual`.

---

## 1. CHECK 1 — Single Source of Truth & Ownership Matrix

### Architectural Classification

Based on **actual code** (rather than documentation intent), `GradeRecapLedgerV2` is currently:

> **C. A transitional hybrid with clearly separated (though incompletely enforced) ownership per record type — and zero live UI runtime wiring today.**

Specifically:
- **Contradiction observed:** `docs/research/REKAP_NILAI_RN-01B_FOUNDATION.md` states Option B is the "authoritative store", while a codebase search across `src/**/*.ts` and `src/**/*.tsx` confirms **zero UI components or non-test application flows** import or call `getGradeRecapLedger`, `saveGradeRecapLedger`, `syncLegacyKelasHarianToLedger`, or `upsertGradeRecapRecord`.
- At runtime today, `KelasHarianData.daftarNilai` (`asesmerdeka_harian_v2__*`) remains the **only live store** written by `BukuNilaiTab.tsx`, `StudentEvidenceModal.tsx`, `AutoDeskripsiRaporTab.tsx`, `remedialTrackingEngine.ts`, and `ClassSemesterHub.tsx`.
- `GradeRecapLedgerV2` (`asesmerdeka_rekap_ledger_v2__*`) acts as a one-way projection receiver (`syncLegacyKelasHarianToLedger`) for legacy automatic scores, while holding independent native authority only for future `excel_import` records and ledger-native `manual` / `reassessment` records (with no reverse write-back to `KelasHarianData`).

### Ownership Matrix (Verified Against Actual Code)

| Record category | Authoritative source (Actual Code) | Derived projection | Write authority |
|---|---|---|---|
| **Legacy automatic scores** (`nilaiFormatif`, `nilaiSTS`, `nilaiSAS`, `nilaiPraktik`, `buktiAsesmenSubTP`) | `KelasHarianData.daftarNilai` (`asesmerdeka_harian_v2__*`) | `GradeRecapLedgerV2.records` (`sourceType: 'internal_auto'`, modules `kelas_harian_formatif`, `kelas_harian_sumatif`, `kelas_harian_bukti`) via one-way `syncLegacyKelasHarianToLedger` | Safe wrappers in `src/utils/kelasHarianStorage.ts` (`updateStudentFormatifScoreSafely`, `updateStudentSumatifScoreSafely`, `addStudentEvidenceSafely`, `removeStudentEvidenceSafely`), guarded by `saveKelasHarianData` (`detectFinalizedScoreTampering`). Protected against overwrite inside ledger via `PROTECTED_AUTO_SCORE_CONFLICT`. |
| **Manual score records** | **Split ownership:**<br>1. Inline teacher manual scores in existing Gradebook live in `KelasHarianData.daftarNilai`.<br>2. Ledger-native manual records (`sourceType: 'manual'`) live authoritatively in `GradeRecapLedgerV2.records`. | Existing Gradebook manual edits project one-way into `GradeRecapLedgerV2` labeled `'internal_auto'` (`kelas_harian_formatif` / `sumatif`). Ledger-native `'manual'` records have **no** reverse projection to `KelasHarianData`. | 1. `kelasHarianStorage.ts` safe mutators (for existing Gradebook).<br>2. `upsertGradeRecapRecord` / `deleteGradeRecapRecord` in `src/utils/gradeRecapLedger.ts` (for ledger-native manual records; no UI caller yet). |
| **Future Excel-import records** | `GradeRecapLedgerV2.records` (`sourceType: 'excel_import'`) + `importBatches` | None (not projected back to `KelasHarianData.daftarNilai`). | `recordGradeImportBatch` + `upsertGradeRecapRecord` (currently uncalled in UI; planned for RN-02+). |
| **Remedial / reassessment records** | **Dual split:**<br>1. Existing Remedial module (`RiwayatRemedialItem` + `BuktiAsesmenSubTP` with `peranBukti: 'reassessment'`) lives authoritatively in `KelasHarianData.daftarNilai[].riwayatRemedial` & `buktiAsesmenSubTP`.<br>2. Ledger-native reassessments (`attemptRole: 'reassessment'`, `sourceType: 'manual'`) live in `GradeRecapLedgerV2.records`. | Legacy reassessment evidence (`buktiAsesmenSubTP`) projects one-way into `GradeRecapLedgerV2` under `module: 'kelas_harian_bukti'` (notably **`'kelas_harian_remedial'` is declared in `VERIFIED_AUTO_SOURCE_MODULES` at `src/utils/gradeRecapLedger.ts:41` but is NEVER emitted**; `riwayatRemedial` intervention plans/scores before-after are not projected). | 1. `remedialTrackingEngine.ts` (`upsertStudentRemedialPlan`, `recordNonDestructiveReassessment`) -> `kelasHarianStorage` / `BukuNilaiTab`.<br>2. `upsertGradeRecapRecord` with `attemptRole: 'reassessment'` in `gradeRecapLedger.ts`. |

### Double-Counting Verification (**BLOCKER**)

Existing readers (`computeNilaiAkhir` in `kelasHarianStorage.ts` and `analyzeStudentTPMastery` in `learningMasteryEngine.ts:482-527`) read **only** `KelasHarianData.daftarNilai` and were verified untouched; `learningMasteryEngine.ts` explicitly isolates `formatifScore`, `initialEvidenceViews`, and `reassessmentEvidenceViews`.

However, **future RN-02 readers consuming `GradeRecapLedgerV2` via `buildReadOnlyLedgerStudentOverview` (`src/utils/gradeRecapLedger.ts:1235-1273`) are exposed to an immediate double/triple-counting hazard**:

Observed empirically via read-only Vite SSR probe on a single student (`s1`, `TP 1` = `tpid_qa_1`) having summary `nilaiFormatif: 68`, initial evidence `ev_init_1: 68/100`, and reassessment `ev_reassess_1: 90/100`:
- `overview.recordsByTpId['tpid_qa_1']` returned **3 records** simultaneously:
  1. `rec_auto_154lzel` (`module: 'kelas_harian_formatif'`, `attemptRole: 'initial'`, `rawScore: 68`, `maxScore: 100`) — aggregate TP formatif score
  2. `rec_auto_leip5v` (`module: 'kelas_harian_bukti'`, `attemptRole: 'initial'`, `rawScore: 68`, `maxScore: 100`) — itemized supporting evidence
  3. `rec_auto_9ioj4m` (`module: 'kelas_harian_bukti'`, `attemptRole: 'reassessment'`, `rawScore: 90`, `maxScore: 100`) — non-destructive reassessment evidence
- In addition, `ReadOnlyLedgerStudentOverview` also attaches `legacySnapshot` (`NilaiSiswaItem`) alongside `records`.
- Neither `GradeRecapRecord` nor `GradeAssessmentDefinition` carries a structural flag distinguishing **summary TP aggregate** (`kelas_harian_formatif`) from **itemized sub-evidence** (`kelas_harian_bukti`). A naïve RN-02 aggregator averaging `recordsByTpId[tpId]` will blend summary formatif + initial evidence + reassessment (and potentially `legacySnapshot`) into a corrupted average.

---

## 2. CHECK 2 — Legacy-to-Ledger Reconciliation (`syncLegacyKelasHarianToLedger`)

All 10 reconciliation scenarios were verified directly against `src/utils/gradeRecapLedger.ts` and an isolated in-memory Vite SSR execution probe (zero writes to repository or disk):

| # | Case | Result | Observed Evidence |
|---|---|---|---|
| 1 | Initial legacy score synchronization | **PASS** | `syncLegacyKelasHarianToLedger` on `afterReassess` (`2` formatif, `2` sumatif, `2` initial evidence, `1` reassessment evidence) produced `createdCount: 7`, `updatedCount: 0`, `removedStaleAutoCount: 0`, `totalRecords: 7`. |
| 2 | Synchronization repeated multiple times | **PASS** | Re-running with distinct wall-clock `nowIso` values (`10:05Z`, `10:09Z` vs initial `10:01Z`) returned `createdCount: 0`, `updatedCount: 0`, `removedStaleAutoCount: 0`, **exact reference identity** (`s2.ledger === s1.ledger`, `s3.ledger === s1.ledger`), and `auditTrail.length` remained `1`. *(Why idempotent: `stamp` reuses `ledger.lastLegacySyncAt` at `L867`, existing identical records keep original timestamps at `L957`, and `!assessmentsChanged && !recordsChanged` returns `ledger` verbatim at `L1197` — NOT merely duplicate-ID rejection.)* |
| 3 | Legacy score changed after initial sync | **PASS** | Mutating `nilaiFormatif.tpid_qa_1` from `68` -> `74` produced `createdCount: 0`, `updatedCount: 1`, `removedStaleAutoCount: 0`, updated `rawScore: 74`, `totalRecords: 7`. |
| 4 | Legacy evidence removed or changed | **PARTIAL FAIL** *(Defect B)* | Deleting `ev_init_2` (on `TP 2`) removed `ev_init_2` (`removedStaleAutoCount: 1`), **but also mutated unrelated `ev_reassess_1`** (`updatedCount: 1`, `attemptNumber` drifted from `4` -> `3`) because `L1110` assigns `attemptNumber: evIdx + 2` from the flat `buktiAsesmenSubTP[]` array index. Additionally, changing `ev.jenisBukti` hashes a different `evAssessmentId` (`L1068`), deleting the old record ID and inserting a new one rather than updating in place. |
| 5 | Multiple TP associations | **PASS (Native) / Limited (Legacy)** | `GradeAssessmentDefinition.tpIds` & `GradeRecapRecord.tpIds` natively support multi-TP arrays (`taskRN01BGradeFoundation.test.ts` verified `recordsByTpId` across `[tp1, tp2]`). Projected legacy `STS`/`SAS`/`Praktik` emit `tpIds: []`. |
| 6 | Multiple assessment attempts | **PASS (Native) / Index-Coupled (Legacy)** | `upsertGradeRecapRecord` separates multiple attempts via `(siswaId, assessmentId, attemptId)`. Legacy evidence projection isolates distinct `ev.id` via `attemptId = ev_${ev.id}` / `reassess_${ev.id}`, though legacy `attemptNumber` depends on flat array index (`L1110`). |
| 7 | Reassessment linked to original record | **FAIL** *(Defect A — **BLOCKER**)* | At `gradeRecapLedger.ts:1092-1100`, `safeOriginalRecordId` is hashed using the **reassessment's own `evAssessmentId`** (derived from `${tpRef}::${ev.jenisBukti}` at `L1068`). When an initial `tes_tulis` (`ev_init_1` -> `id: "rec_auto_leip5v"`) receives a `'proyek'` reassessment (`ev_reassess_1`), `evAssessmentId` differs, so `reassessEvRec.originalRecordId` equals **`"rec_auto_q5t3vg"`** — which does **not exist** in `ledger.records` (`linkedTargetExistsInLedger: false`). *(Existing RN-01B unit test only caught the same-type `proyek` manual link, masking this legacy cross-type bug.)* |
| 8 | Identical source records must not be duplicated | **PASS** | Confirmed both in `syncLegacyKelasHarianToLedger` (deterministic IDs + canonical comparison) and in `upsertGradeRecapRecord` (`findMatchingRecordIndex` matches Excel `(importBatchId, siswaId, assessmentId, importRowKey, attemptId)` and returns `action: 'unchanged'`). *(Note: `findMatchingRecordIndex` does not deduplicate separate `manual` records with distinct `id` + distinct `attemptId`.)* |
| 9 | Protected auto-score cannot be overwritten; conflict precedence | **PASS (Auto) / GAP (Manual vs Excel)** *(Defect E)* | Verified via probe & tests:<br>- `internal_auto` vs `excel_import`/`manual`: **`internal_auto` wins** (`PROTECTED_AUTO_SCORE_CONFLICT`).<br>- `internal_auto` delete without `allowDeleteInternalAuto`: **rejected** (`PROTECTED_AUTO_SCORE_CONFLICT`).<br>- **`excel_import` over `manual`** (same `siswaId`, `assessmentId`, `attemptId`): **`excel_import` silently overwrites `manual`** (`ok: true, action: 'updated', resultingSourceType: 'excel_import', resultingScore: 55`) with no conflict warning or guard! |
| 10 | Missing or invalid source references must not be silently accepted | **FAIL** *(Defect C — **BLOCKER**)* | While `upsertGradeRecapRecord` enforces `validateGradeRecapRecord` (including `INVALID_MAX_SCORE`, `NEGATIVE_SCORE`, `SCORE_EXCEEDS_MAX`, `NON_SCORED_MUST_HAVE_NULL_SCORE`, `UNKNOWN_STUDENT_ID`, `UNKNOWN_ASSESSMENT_ID`, `UNKNOWN_TP_ID`, `UNVERIFIED_AUTO_SOURCE`, `MISSING_IMPORT_PROVENANCE`, `BINARY_PAYLOAD_PROHIBITED`), **`syncLegacyKelasHarianToLedger` bypasses validation completely**: feeding a corrupt `KelasHarianData` row produced **`3` silently accepted ghost records** (`siswaId: 'ghost_student_not_in_roster'`), silently clamped `-25 -> 0` and `145 -> 100`, and coerced broken evidence (`id: ''`, `tpId: ''`, `skor: -10`, `skalaSkor: 0`) into `sourceRecordId: ''`, `rawScore: 0`, `maxScore: 100`, `tpIds: []`! |

---

## 3. CHECK 3 — Cloud Sync and Backup Integrity

Inspected implementation in `src/utils/storageIdentity.ts`, `src/utils/schoolProfileStorage.ts`, `src/utils/gradeRecapLedger.ts`, and `src/utils/cloudSyncManager.ts`, plus verified tests and probe runs:

| Verification Item | Status | Observed Evidence |
|---|---|---|
| 1. Ledger included in backup exports | **PASS** | `GRADE_RECAP_LEDGER_V2_PREFIX = 'asesmerdeka_rekap_ledger_v2__'` (`storageIdentity.ts:33`) is included in `V2_BACKUP_STORAGE_PREFIXES` (`L42`), spread into `ALLOWED_BACKUP_PREFIXES` (`schoolProfileStorage.ts:464`), and collected by `collectAllowedBackupEntries()` -> `exportBackupDataJson()`. |
| 2. Ledger restored cleanly | **PASS** | `importBackupDataJson` restores `asesmerdeka_rekap_ledger_v2__*` keys (verified by `taskRN01BGradeFoundation.test.ts`). *Minor note:* restore writes raw allowed JSON verbatim without schema validation. |
| 3. Workspace isolation | **PASS** | `buildGradeRecapLedgerStorageKey(profile)` (`storageIdentity.ts:208-212`) isolates keys by hashed `schoolId`, `tahunAjaran`, `jenjang`, `kelas`, `rombel`, `mataPelajaran`, and `semesterCode` (`sem1`/`sem2`). |
| 4. 3-way merge preserves unrelated records | **PASS** | `analyzeWorkspaceConflict` matches `isGradeRecapLedgerEntry` (`cloudSyncManager.ts:2779`) and merges `assessments`, `records`, and `importBatches` per item `id`; untouched entries and non-colliding fields/records are preserved. `applyConflictChoicesToMergedEntries` (`L2945-2960`) resolves chosen items by `rekap_ledger_collection` locator without affecting other items. |
| 5. Concurrent distinct additions do not disappear | **PASS** *(when `id`s differ)* | Items absent in `base` and present only in `local` or only in `server` are both retained in `mergeGradeRecapLedgerCollectionThreeWay` (`L2484-2499`). **Important caveat:** concurrent cold legacy syncs of identical data produce spurious conflicts (see Defect D below); also two devices adding distinct random IDs for the same `(siswaId, assessmentId, attemptId)` slot merge both records by `id` without slot collision checks. |
| 6. Append-only audit trail preserved | **PASS** | `mergeGradeLedgerAuditTrailsThreeWay` (`cloudSyncManager.ts:2416-2434`) performs an `id`-deduplicated union sorted by `(at, id)` capped to the latest `300` events (`auditTrail`), never dropping records/assessments/batches. |
| 7. Payload size & quota failures handled explicitly | **PASS (Ledger) / Minor Unused Constant** | `saveGradeRecapLedger` (`gradeRecapLedger.ts:1329-1360`) checks UTF-8 size against `MAX_SINGLE_LEDGER_BYTES = 1_000_000` (`WORKSPACE_PAYLOAD_LIMIT_EXCEEDED`, no silent truncation) and catches `QuotaExceededError` (`STORAGE_QUOTA_EXCEEDED`). Server `/api/cloud-sync` enforces `MAX_SINGLE_REQUEST_BYTES = 1_200_000` and `MAX_TOTAL_WORKSPACE_BYTES = 12_000_000`. Note that `MAX_WORKSPACE_TOTAL_BYTES = 11_500_000` exported at `gradeRecapLedger.ts:35` is currently unreferenced by any runtime check. |
| 8. Repeated sync does not multiply records | **FAIL on Cold Cross-Device Sync** *(Defect D — **BLOCKER**)* | Identical base/local/server sync (`base=L, local=L, server=L`) produces `0` conflicts and `6` records (`check3_repeatedIdenticalMerge`), **HOWEVER**: when two devices independently run `syncLegacyKelasHarianToLedger` on the exact same `KelasHarianData` with different `nowIso` (`10:00Z` vs `10:05Z`) before ever sharing a cloud base (`baseEntries = null`), `mergeGradeRecapLedgerCollectionThreeWay` compares using timestamp-sensitive `stableEqual(l, s)` (`cloudSyncManager.ts:2503`), producing **`13` spurious conflicts across every projected assessment (`6`) and record (`6`) + extras** despite identical academic scores! |

---

## 4. CHECK 4 — Finalization Regression & Formula Verification

Verified using the existing targeted test suites (all executed read-only on `2026-11-25`) plus Git diff inspection:

- **Targeted Vitest Suites (`npx vitest run`):** **4/4 files, 39/39 tests passed (0 failed):**
  - `src/utils/__tests__/taskRN01BGradeFoundation.test.ts` — **8/8 passed**
  - `src/utils/__tests__/task6AcademicRecordsIntegrity.test.ts` — **23/23 passed**
  - `src/utils/__tests__/task11_1CoreRemedialTrackingAndReassessment.test.ts` — **4/4 passed**
  - `src/utils/__tests__/task6_4_2LegacyRecoveryAndPepperPolicy.test.ts` — **4/4 passed** (using legitimate `reopenFinalizedERaporStudent` flow added during RN-01B when `saveKelasHarianData` rejected un-reopened `final` score tampering)
- **Production Readiness Checks:** `npm test` previously observed passing **30/30** (`AUD-014` weighted final score calculation, `AUD-214` dummy replacement, etc.; `learningMasteryEngine.ts` and `remedialTrackingEngine.ts` have **zero diff** in Git).
- **Specific Confirmations:**
  - Finalized score mutation rejected (domain wrappers + `saveKelasHarianData` + SSR `<input disabled readOnly>` + ledger `upsertGradeRecapRecord` when `options.kelasHarian` passed): **Confirmed.**
  - Finalized score deletion rejected (`deleteStudentScoreSafely`, `removeStudentEvidenceSafely`, `saveKelasHarianData` row removal check, `deleteGradeRecapRecord` with `kelasHarian`): **Confirmed.**
  - Official reopening works (`reopenFinalizedERaporStudent` via `AutoDeskripsiRaporTab.handleToggleReadyOrUnlock`): **Confirmed.**
  - Non-destructive reassessment remains possible (`recordNonDestructiveReassessment`, `addStudentEvidenceSafely` with `peranBukti: 'reassessment'`, ledger `attemptRole: 'reassessment'`): **Confirmed.**
  - Existing historical score displays & formulas untouched (`computeNilaiAkhir` bodies unchanged; only newly added safe wrapper call-sites invoke it): **Confirmed.**
- **Important integration caveat for RN-02:** `upsertGradeRecapRecord` and `deleteGradeRecapRecord` skip finalization lock checks completely if `options?.kelasHarian` is omitted by a caller (`gradeRecapLedger.ts:630, 795`).

---

## 5. CHECK 5 — Git Safety & Attribution Report

Inspected read-only via `git branch`, `git rev-parse`, `git diff`, `git ls-files`, `git stash list`, and `docs/research/REKAP_NILAI_RN-01A_AUDIT.md`:

- **Current Branch & Commit:** `staging` @ `9e4ae0e9acb5f0fe1b962498eba6643ad8697a5d` (parent commits: `911ddac`, `b5072c7`).
- **Staged changes / Stashes / Tags:** `0` staged files, `0` stashes, `0` tags.
- **Current Working Tree Totals:**
  - Modified tracked files (`git diff --name-only`): **45**
  - Untracked files (`git ls-files --others --exclude-standard`): **73** (`74` after adding this QA verification report)
  - Total entries (`git status --short -u`): **118** (`119` with this report)
  - `package.json`: **Unmodified** (clean diff).
  - *Baseline count reconciliation:* `REKAP_NILAI_RN-01A_AUDIT.md` confirms RN-01A began on `staging` @ `9e4ae0e` and created only `REKAP_NILAI_RN-01A_AUDIT.md` (turning 35 modified + 66 untracked = `101` pre-RN-01A entries into `102` pre-RN-01B entries; `+16` RN-01B entries = `118`).

### Honest Git Attribution & Limitation Assessment

1. **Cleanly attributable to RN-01B (Newly Created — 7 files incl. DOC):**
   - `src/types/gradeRecapLedger.ts`
   - `src/utils/gradeFinalizationGuard.ts`
   - `src/utils/studentIdentityResolver.ts`
   - `src/utils/gradeRecapLedger.ts`
   - `src/utils/__tests__/taskRN01BGradeFoundation.test.ts`
   - `docs/research/REKAP_NILAI_RN-01B_FOUNDATION.md`
   - `docs/research/REKAP_NILAI_RN-01B_QA_VERIFICATION.md` *(created by this QA gate)*
2. **Newly modified tracked files attributable to RN-01B (10 files — none overlapped prior Tasks 13–14.5 payment/retention edits):**
   - `src/types/kelasHarian.ts`
   - `src/utils/storageIdentity.ts`
   - `src/utils/rosterStorage.ts`
   - `src/utils/kelasHarianStorage.ts`
   - `src/components/ClassSemesterHub.tsx`
   - `src/components/harian/BukuNilaiTab.tsx`
   - `src/components/harian/StudentEvidenceModal.tsx`
   - `src/components/harian/AutoDeskripsiRaporTab.tsx`
   - `src/components/harian/PresensiTab.tsx`
   - `src/components/harian/ImportSiswaModal.tsx`
3. **Shared modified files containing interleaved pre-RN-01B and RN-01B hunks (2 files):**
   - `src/utils/cloudSyncManager.ts` (`+578/-3` lines total vs HEAD): Git diff hunk inspection confirms RN-01B added isolated `GRADE_RECAP_LEDGER_V2_PREFIX` import, `rekap_ledger_collection` locator, `isGradeRecapLedgerEntry`, `mergeGradeLedgerAuditTrailsThreeWay`, `mergeGradeRecapLedgerCollectionThreeWay`, and the `// 2b.` + `rekap_ledger_collection` conflict hooks alongside pre-existing `workspaceGeneration` / `WORKSPACE_GENERATION_MISMATCH` hunks.
   - `src/utils/__tests__/task6_4_2LegacyRecoveryAndPepperPolicy.test.ts`: Diff vs HEAD shows pre-existing chunk-registration (`ASESMERDEKA_REGISTER_PENDING_CHUNKS_V1` / `numKeys`) adjustments plus the RN-01B update calling `reopenFinalizedERaporStudent` at lines `580-586`.
4. **Pre-existing dirty files NOT independently verifiable against a saved snapshot (33 modified + 67 untracked):**
   - **HONEST LIMITATION:** There is **no committed checkpoint, `git stash`, or saved diff patch** of the working tree immediately prior to RN-01B. While timestamps, file scope (`api/*`, `docs/research/TASK_14_*`, `src/components/admin/*`, `paymentGateway.ts`, `task13_*`, `task14_5*`), and Vite/Vitest regression passes (`39/39` targeted, `30/30` readiness) are consistent with zero interference, **preservation of every byte inside the 33 other pre-existing modified tracked files and 67 pre-existing untracked files cannot be cryptographically proven from Git alone.** Recommendation: commit or tag a clean checkpoint branch before beginning `RN-01B-FIX` / `RN-02`.

---

## 6. Remaining Risks & Smallest Necessary Corrections Before RN-02

Ranked by severity:

1. **Defect A — Dangling `originalRecordId` on Cross-Type Legacy Reassessment (`src/utils/gradeRecapLedger.ts:1092-1100`) — CRITICAL / BLOCKER**  
   - **Fix:** Inside `syncLegacyKelasHarianToLedger`, build a lookup map `evidenceById = new Map(evidences.map(e => [e.id, e]))`. When `ev.originalEvidenceId` is present, resolve `origEv = evidenceById.get(ev.originalEvidenceId)` and hash using `origEv`'s own `evAssessmentId` (`${origEv.tpId || origEv.tpKode || 'tp'}::${origEv.jenisBukti}`) — or fall back to scanning `desiredAssessments`/existing records matching `evidenceId === ev.originalEvidenceId` if the original was in another structure. Also clarify whether `'kelas_harian_remedial'` in `VERIFIED_AUTO_SOURCE_MODULES` should project `riwayatRemedial` or be removed/used explicitly.
2. **Defect C — Legacy Sync Bypasses Validation & Clamps Bad Data (`src/utils/gradeRecapLedger.ts:964-1132`) — CRITICAL / BLOCKER**  
   - **Fix:** Validate `nilai.siswaId` against `(kelasHarian.daftarSiswa + archivedSiswa)` (rejecting unknown `siswaId`), remove silent `Math.min`/`Math.max` clamping that masks out-of-range/negative legacy values (`-25 -> 0`, `145 -> 100`), skip empty/missing evidence `id`/`tpId` or `skalaSkor <= 0`, and run `validateGradeRecapRecord` before admitting any projected record into `projectedAutoRecords` (returning `rejectedLegacyItems` warnings in `LegacySyncSummary`).
3. **Defect D — Cold Cross-Device Legacy Sync Generates Spurious 3-Way Conflicts (`src/utils/cloudSyncManager.ts:2416-2546`) — CRITICAL / BLOCKER**  
   - **Fix:** In `mergeGradeRecapLedgerCollectionThreeWay`, normalize volatile sync metadata (`createdAt`, `updatedAt`, `sourceRef.syncedAt`) before equality comparison (or compare canonical payload excluding those timestamp fields), and do the same when `createdBy`/`updatedBy`/`syncedAt` differ across identical `internal_auto` / `excel_import` entries. If semantically equal, auto-merge using the earlier `createdAt` and later `updatedAt` with zero `conflicts`.
4. **Double-Counting Contract in `GradeRecapLedgerV2` & `ReadOnlyLedgerStudentOverview` (`src/types/gradeRecapLedger.ts`, `src/utils/gradeRecapLedger.ts:964-1273`) — CRITICAL / BLOCKER**  
   - **Fix:** Introduce an explicit `recordGranularity?: 'legacy_summary' | 'evidence_item' | 'assessment_item'` (or split `summaryRecords` vs `granularRecords` vs `reassessmentRecords` inside `ReadOnlyLedgerStudentOverview`) so RN-02 computation helpers can **never** double-count `kelas_harian_formatif` summary scores together with `kelas_harian_bukti` items.
5. **Defect B & E + Integration Hardening (`src/utils/gradeRecapLedger.ts:560-688, 1110`) — HIGH / RECOMMENDED IN SAME PATCH**  
   - **Fix B:** Compute legacy reassessment `attemptNumber` sequentially within `(siswaId, evAssessmentId)` (or per reassessment chain of `originalEvidenceId`) instead of global array index `evIdx + 2`.
   - **Fix E:** Reject or flag conflict when `excel_import` targets a `(siswaId, assessmentId, attemptId)` slot already occupied by a `manual` record (instead of silent last-writer-wins overwrite), and consider requiring `kelasHarian` or passing finalized student IDs cleanly to `upsertGradeRecapRecord`/`deleteGradeRecapRecord`. Also remove or wire unused `MAX_WORKSPACE_TOTAL_BYTES` (`gradeRecapLedger.ts:35`).

---

## 7. Final Verdict

### **`BLOCKED`**

**RN-02 must NOT start yet.** Although finalization guards (`BukuNilaiTab`, `StudentEvidenceModal`, `saveKelasHarianData`), student identity stability (`ImportSiswaModal`, `studentIdentityResolver`), and backup/restore work properly, **5 concrete ledger/sync bugs** were confirmed empirically:
1. Summary vs evidence double-counting hazard in `ReadOnlyLedgerStudentOverview.recordsByTpId` + contradictory ownership docs (`Blockers 1 & Check 1`).
2. Broken `originalRecordId` dangling hashes on cross-type reassessments (`Defect A`).
3. Complete bypass of `validateGradeRecapRecord` during `syncLegacyKelasHarianToLedger` allowing ghost students and negative-score coercion to `0` (`Defect C`).
4. `13` spurious 3-way conflicts on cold multi-device sync of identical legacy data (`Defect D`).
5. Unstable `attemptNumber` on evidence deletion (`Defect B`) and silent `excel_import`-over-`manual` overwrites (`Defect E`).

**Next Action Recommended:** Issue a focused, surgical **`TASK RN-01B-FIX`** addressing only items 1–5 in Section 6 (plus cutting a clean Git snapshot of the dirty working tree if workflow allows), re-run the targeted + full test suite, and then proceed cleanly to RN-02.
