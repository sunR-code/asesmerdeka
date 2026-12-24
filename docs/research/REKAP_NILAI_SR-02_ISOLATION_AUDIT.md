# TASK SR-02 — REKAP NILAI ISOLATION AUDIT (OPTION B)

- **Project:** AsesMerdeka
- **Base Commit (`HEAD`):** `9e4ae0e9acb5f0fe1b962498eba6643ad8697a5d` (`chore(payment): decommission Mayar provider safely`)
- **Isolated Branch:** `release/rekap-nilai-staging`
- **Isolated Worktree Path:** `C:\Users\fajar\.gemini\antigravity\scratch\asesmerdeka-rekap-nilai-staging-rc`
- **Source Repository Preserved Unchanged:** `C:\Users\fajar\.gemini\antigravity\scratch\asesmerdeka` (`staging`, `168` working-tree entries snapshotted with SHA-256 prior to isolation)
- **Main Branch Status:** `d5eb8f9af9c5ec20bf925844decd6ad40a0e6268` *(untouched)*
- **Unresolved Items:** **`0` (`NONE`)**
- **Isolation Audit Verdict:** **`PASS — CLEAN RN-ONLY ISOLATION VERIFIED`**

---

## 1. Isolation Summary

Under **Option B**, all changes belonging directly to **Rekap Nilai (`RN-01A` through `RN-07`)** were extracted from the combined `staging` working tree (`49` modified tracked files, `119` untracked files, `0` staged) into a fresh worktree (`asesmerdeka-rekap-nilai-staging-rc`) on branch `release/rekap-nilai-staging` branched strictly from base commit `9e4ae0e9acb5f0fe1b962498eba6643ad8697a5d`.

- **Ported to `release/rekap-nilai-staging` (`69` source entries + SR-02 reports):**
  - `28` untracked RN runtime source files (`src/types/*`, `src/utils/*`, `src/components/rekap/*`)
  - `14` RN-only modified tracked runtime files
  - `3` manually hunk-separated mixed files (`src/App.tsx`, `src/utils/cloudSyncManager.ts`, `src/utils/__tests__/task6_4_2LegacyRecoveryAndPepperPolicy.test.ts`)
  - `14` untracked RN test suites (`10` unit/service/export/E2E + `4` React component tests)
  - `10` RN architecture & QA documentation files (`docs/research/REKAP_NILAI_RN-01A_AUDIT.md` through `REKAP_NILAI_RN-07_FINAL_RELEASE_READINESS.md`)
- **Excluded from `release/rekap-nilai-staging` (`99` source entries):**
  - `32` pre-existing modified tracked files (`api/*.js`, `public/panduan.html`, `LicenseModal.tsx`, `AdminLicenseTab.tsx`, `AdminSettingsTab.tsx`, `paymentGateway.ts`, `licenseManager.ts`, `adminService.ts`, `sharedCurriculumService.ts`, `teacherGuideCatalog.ts`, `src/types/admin.ts`, `src/types/assessment.ts`, `tests/productionReadiness.test.mjs`, and `16` Task 6–13 test alignments)
  - `2` untracked Task 14.5 server retention modules (`api/_lib/workspaceRetention.js`, `api/_lib/workspaceRetentionCleanup.js`)
  - `5` untracked Task 14.5 Vitest suites (`task14_5*.test.ts`)
  - `24` non-RN / combined-scope markdown documents (`TASK_13_*`, `TASK_14_*`, `DOKU_*`, `RESELLER_*`, and combined `ASESMERDEKA_STAGING_RELEASE_MANIFEST.md`)
  - `36` historical QA PNG screenshots (`docs/research/evidence/**`)

Diff footprint reduction against base commit `9e4ae0e`:
- **Combined `staging` working tree:** `49` modified files, `+7,894 / -1,066` lines, `119` untracked files
- **Isolated `release/rekap-nilai-staging`:** **`17` modified files, `+2,079 / -389` lines, `52` untracked source entries** (+ SR-02 reports)

---

## 2. Mixed-File Hunk Separation Details

All three files known to contain overlapping changes in `git diff` against `9e4ae0e` were separated at exact hunk level using recomputed unified patches and verified via `git apply --check` and full post-apply diff inspection:

### 2.1 `src/App.tsx` (`5` source hunks -> `3` kept, `2` dropped)
| Source Hunk | Original Line Range | Classification | Action in `RC` | Purpose / Proof |
| :--- | :--- | :--- | :---: | :--- |
| Hunk `#1` | `@@ -97,6` | **RN-only** (`RN-03`) | **KEEP** | Lazy-loads `RekapNilaiPage` component |
| Hunk `#2` | `@@ -106,6` | **RN-only** (`RN-03`) | **KEEP** | Adds `'rekap_nilai'` to `AppTab` union |
| Hunk `#3` | `@@ -207,7` | **Task 14.5** | **DROP** | License toast fallback copy (`Lisensi AsesMerdeka`) |
| Hunk `#4` | `@@ -700,7` | **Task 14.5** | **DROP** | Print modal prompt copy (`Lisensi AsesMerdeka`) |
| Hunk `#5` | `@@ -907,6` | **RN-only** (`RN-03`) | **KEEP** | Renders `<RekapNilaiPage ... />` when `activeTab === 'rekap_nilai'` |

### 2.2 `src/utils/cloudSyncManager.ts` (`35` source hunks -> `12` kept, `23` dropped)
| Source Hunk(s) | Classification | Action in `RC` | Purpose / Proof |
| :--- | :--- | :---: | :--- |
| Hunk `#1` | **RN-only** (`RN-01B`/`RN-01B-FIX`) | **KEEP** | Imports `detectFinalizedScoreTampering`, `GRADE_RECAP_LEDGER_V2_PREFIX`, `GradeRecapLedgerV2` types |
| Hunks `#4, #5` | **RN-only** (`RN-01B`) | **KEEP** | Adds `harian_nilai_row` and `rekap_ledger_collection` to `CloudConflictLocator` |
| Hunks `#10, #11, #12` | **RN-only** (`RN-01B-FIX`) | **KEEP** | Semantic normalizer for `mergeNilaiSubRecordArray` & finalized row tamper protection in `mergeNilaiLists` |
| Hunks `#13, #14, #15, #16` | **RN-only** (`RN-01B`/`RN-01B-FIX`) | **KEEP** | `isGradeRecapLedgerEntry`, `mergeGradeLedgerAuditTrailsThreeWay`, `mergeGradeRecapLedgerCollectionThreeWay`, and `analyzeWorkspaceConflict` integration |
| Hunks `#17, #18` | **RN-only** (`RN-01B`) | **KEEP** | Conflict resolution in `applyConflictChoicesToMergedEntries` for `harian_nilai_row` and `rekap_ledger_collection` |
| Hunks `#2, #3, #6, #7, #8, #9, #19..#35` | **Task 14.5** (`Task 14.5E`) | **DROP** | `STORAGE_KEY_WORKSPACE_GENERATION_MAP`, `generation_mismatch`, `workspace_cleaned`, `WORKSPACE_GENERATION_MISMATCH` (`409`), `WORKSPACE_CLEANED_RETENTION_EXPIRED` (`410`), `initializeNewClientWorkspaceGeneration` |

### 2.3 `src/utils/__tests__/task6_4_2LegacyRecoveryAndPepperPolicy.test.ts` (`3` source hunks -> `2` kept, `1` dropped)
| Source Hunk | Original Line Range | Classification | Action in `RC` | Purpose / Proof |
| :--- | :--- | :--- | :---: | :--- |
| Hunk `#1` | `@@ -49,6` | **RN-only** (`RN-01B`) | **KEEP** | Imports `reopenFinalizedERaporStudent` from `../kelasHarianStorage` |
| Hunk `#2` | `@@ -261,24` | **Task 14.5** (`Task 14.5E`) | **DROP** | `ASESMERDEKA_REGISTER_PENDING_CHUNKS_V1` & 2-key `numKeys`/`arg0` Redis Lua mock (unnecessary since `api/cloud-sync.js` remains clean at `9e4ae0e`) |
| Hunk `#3` | `@@ -569,9` | **RN-only** (`RN-01B`) | **KEEP** | Calls `reopenFinalizedERaporStudent(restoredHarian, 's-1', tps)` before updating `nilaiPraktik = 95` so RN-01B finalized-score tamper guard is respected |

---

## 3. Justification for Excluding `api/_lib/workspaceRetention*.js` and `api/*.js`

1. Import and grep analysis across all `28` RN runtime files, `14` RN-only modified files, and `14` RN test files confirmed **zero references** (`0` hits) to `workspaceRetention`, `workspaceRetentionCleanup`, `workspaceGeneration`, `WORKSPACE_GENERATION_MISMATCH`, `regular_annual`, `reseller_one_time`, `RG26`, or `RS26`.
2. In base commit `9e4ae0e`, `api/activate-license.js` and `api/cloud-sync.js` already export every symbol needed by RN integration tests (`generateStagingLicenseCode`, `localRevokedLicensesSet`, `localSeatMemoryStore`, `localStagingRevokedLicensesSet`, `clearCloudSyncRateLimitStore`, `clearLocalDevCloudSyncStore`), and `src/utils/licenseManager.ts` on `9e4ae0e` already exports `requireActiveLicenseForAction`, `verifyMayarLicenseOnline`, `activateLicense`, `getUserQuota`, `isLicensed`, and `normalizeLicenseCodeInput`.
3. Neither `api/_lib/workspaceRetention.js` nor `api/_lib/workspaceRetentionCleanup.js` is required by Rekap Nilai, so both files — along with all `5` modified `api/*.js` files from Task 14.5 — were **excluded completely**.

---

## 4. Textual & Dependency Graph Isolation Verification

Executed in `RC` after porting completed:

- **Full `git diff` scan for Task 14.5 symbols** (`workspaceRetention`, `workspaceRetentionCleanup`, `workspaceGeneration`, `WORKSPACE_GENERATION_MISMATCH`, `WORKSPACE_CLEANED_RETENTION_EXPIRED`, `initializeNewClientWorkspaceGeneration`, `regular_annual`, `reseller_one_time`, `RG26`, `RS26`, `task14_5`): **`0` matches (`NONE`)**.
- **Untracked runtime & test files scan for Task 14.5 symbols:** **`0` matches (`NONE`)**.
- **Relative import resolution across all non-test runtime files (`src/` & `api/` & `vite.config.ts`):** **`0` missing relative imports (`NONE`)**.
- **Forbidden runtime imports (`__tests__/`, `docs/`, `tests/`, `scratch`, `graphify`, `.superpowers`, `.env`, `workspaceRetention`):** **`0` matches (`NONE`)**.
- **Circular dependency scan across RN runtime modules:** **`0` cycles (`NONE`)**.
- **Excluded files/directories verification in `RC`:**
  - `git diff --stat -- api/` -> **EMPTY (`0`)**
  - `git diff --stat -- package.json package-lock.json vercel.json vite.config.ts tsconfig.json` -> **EMPTY (`0`)**
  - `docs/research/evidence` exists -> **`false`**
  - `api/_lib/workspaceRetention.js` / `workspaceRetentionCleanup.js` exists -> **`false`**
  - `src/**/task14_5*` files -> **`[]` (`0`)**
  - `git diff --check` -> **passed with `0` whitespace/conflict markers**

---

## 5. Complete Source-to-RC Mapping Table (`168` Source Items: `69` Ported, `99` Excluded, `0` UNRESOLVED)

### A. Ported Items (`69` Items)

| File | Kategori | Tindakan | Alasan |
|---|---|---|---|
| `src/types/gradeCalculation.ts` | RN-only | Port (Copy new) | RN-02 grade calculation type contracts |
| `src/types/gradeRecapLedger.ts` | RN-only | Port (Copy new) | RN-01B `GradeRecapLedgerV2` schema contracts |
| `src/utils/gradeCalculationAdapter.ts` | RN-only | Port (Copy new) | RN-02 ledger-to-engine adapter |
| `src/utils/gradeCalculationEngine.ts` | RN-only | Port (Copy new) | RN-02 subject final grade calculation engine |
| `src/utils/gradeExcelImportService.ts` | RN-only | Port (Copy new) | RN-04 hardened XLSX validation & import service |
| `src/utils/gradeExcelTemplate.ts` | RN-only | Port (Copy new) | RN-04 3-sheet Excel template generator |
| `src/utils/gradeFinalizationGuard.ts` | RN-only | Port (Copy new) | RN-01B anti-bypass finalized score guard |
| `src/utils/gradeFinalizationService.ts` | RN-01B..RN-05 (RN-only) | Port (Copy new) | RN-05 completeness, finalize, reopen & audit trail service |
| `src/utils/gradeRecapExcelExport.ts` | RN-only | Port (Copy new) | RN-06 6-sheet Excel exporter |
| `src/utils/gradeRecapExportSnapshot.ts` | RN-only | Port (Copy new) | RN-06 immutable read-only export snapshot & license gate |
| `src/utils/gradeRecapLedger.ts` | RN-only | Port (Copy new) | RN-01B/FIX consolidation ledger storage & validation |
| `src/utils/gradeRecapPdfExport.ts` | RN-only | Port (Copy new) | RN-06 Portrait & Detailed Landscape PDF generator |
| `src/utils/gradeRecapService.ts` | RN-only | Port (Copy new) | RN-03/RN-07 recap context, manual CRUD & context guard (`RN07-DEF-01`) |
| `src/utils/pdfDocumentCodec.ts` | RN-only | Port (Copy new) | RN-06/RN-07 pure-TS PDF 1.4 WinAnsi encoder (`RN07-DEF-04/05`) |
| `src/utils/studentIdentityResolver.ts` | RN-only | Port (Copy new) | RN-01B deterministic `siswaId -> NISN -> NIS` matcher |
| `src/utils/tpAchievementEngine.ts` | RN-only | Port (Copy new) | RN-02 independent per-TP achievement engine |
| `src/utils/xlsxWorkbookCodec.ts` | RN-only | Port (Copy new) | RN-04/RN-06 hardened OOXML/JSZip workbook parser & writer |
| `src/components/rekap/CapaianTPTab.tsx` | RN-only | Port (Copy new) | RN-03 TP achievement UI tab |
| `src/components/rekap/ExcelImportModal.tsx` | RN-only | Port (Copy new) | RN-04 Excel template & import modal UI |
| `src/components/rekap/KelengkapanTab.tsx` | RN-only | Port (Copy new) | RN-03/RN-05 completeness & finalization status tab |
| `src/components/rekap/ManualAssessmentModal.tsx` | RN-only | Port (Copy new) | RN-03 manual assessment create/edit modal |
| `src/components/rekap/ManualScoreEntryModal.tsx` | RN-only | Port (Copy new) | RN-03 atomic batch manual score entry modal |
| `src/components/rekap/RekapExportMenu.tsx` | RN-only | Port (Copy new) | RN-06/RN-07 export menu with mobile clamping (`RN07-DEF-02`) |
| `src/components/rekap/RekapNilaiPage.tsx` | RN-only | Port (Copy new) | RN-03 main Rekap Nilai page container |
| `src/components/rekap/RekapSiswaTab.tsx` | RN-only | Port (Copy new) | RN-03 student grade recap matrix tab |
| `src/components/rekap/RincianPenilaianTab.tsx` | RN-only | Port (Copy new) | RN-03 assessment breakdown tab |
| `src/components/rekap/StudentCalculationBreakdownModal.tsx` | RN-only | Port (Copy new) | RN-03 audited calculation breakdown modal |
| `src/components/rekap/StudentFinalizationModal.tsx` | RN-only | Port (Copy new) | RN-05 student finalize/reopen/audit history modal |
| `src/components/ClassSemesterHub.tsx` | RN-only | Port (Apply diff) | RN-01B `FinalizedScoreLockedError` guard on state sync |
| `src/components/harian/AutoDeskripsiRaporTab.tsx` | RN-only | Port (Apply diff) | RN-01B routes reopen via `reopenFinalizedERaporStudent` |
| `src/components/harian/BukuNilaiTab.tsx` | RN-only | Port (Apply diff) | RN-01B closes finalization score bypass & wires `ImportSiswaModal` |
| `src/components/harian/ImportSiswaModal.tsx` | RN-only | Port (Apply diff) | RN-01B uses `resolveStudentRosterImport` for stable student IDs |
| `src/components/harian/PresensiTab.tsx` | RN-only | Port (Apply diff) | RN-01B blocks finalized student deletion & passes existing roster |
| `src/components/harian/StudentEvidenceModal.tsx` | RN-only | Port (Apply diff) | RN-01B locks initial evidence mutations on finalized students |
| `src/components/layout/AppChrome.tsx` | RN-only | Port (Apply diff) | RN-03 adds `'rekap_nilai'` to mobile `Kelas Harian` active nav |
| `src/components/layout/AppSidebar.tsx` | RN-only | Port (Apply diff) | RN-03 adds `Rekap Nilai` sidebar link |
| `src/components/layout/headerMetadata.ts` | RN-only | Port (Apply diff) | RN-03 adds header metadata for `'rekap_nilai'` |
| `src/index.css` | RN-only | Port (Apply diff) | RN-07 `RN07-DEF-03` `.animate-view-enter` modal transform fix |
| `src/types/kelasHarian.ts` | RN-only | Port (Apply diff) | RN-01B `attemptNumber` & `ImportPreviewRow` identity resolution types |
| `src/utils/kelasHarianStorage.ts` | RN-only | Port (Apply diff) | RN-01B/RN-05 tamper guard, safe mutators, finalized reopen & consolidated recap finalize |
| `src/utils/rosterStorage.ts` | RN-only | Port (Apply diff) | RN-01B strict `siswaId -> NISN -> NIS` matching in `syncKelasHarianWithClassRoster` |
| `src/utils/storageIdentity.ts` | RN-only | Port (Apply diff) | RN-01B `GRADE_RECAP_LEDGER_V2_PREFIX` in `V2_BACKUP_STORAGE_PREFIXES` |
| `src/App.tsx` | Mixed | Manual merge (`3/5` hunks) | Kept lazy `RekapNilaiPage` & `'rekap_nilai'` route; dropped Task 14.5 copy hunks |
| `src/utils/cloudSyncManager.ts` | Mixed | Manual merge (`12/35` hunks) | Kept `GradeRecapLedgerV2` 3-way merge & finalized guard; dropped `23` Task 14.5 generation/retention hunks |
| `src/utils/__tests__/task6_4_2LegacyRecoveryAndPepperPolicy.test.ts` | Mixed | Manual merge (`2/3` hunks) | Kept RN-01B `reopenFinalizedERaporStudent`; dropped Task 14.5E 2-key Lua mock hunk |
| `src/components/__tests__/taskRN03RekapNilaiUI.test.tsx` | RN-only | Port (Copy new) | RN-03 UI test suite |
| `src/components/__tests__/taskRN04ExcelImportUI.test.tsx` | RN-only | Port (Copy new) | RN-04 UI test suite |
| `src/components/__tests__/taskRN05FinalizationUI.test.tsx` | RN-only | Port (Copy new) | RN-05 UI test suite |
| `src/components/__tests__/taskRN06ExportUI.test.tsx` | RN-only | Port (Copy new) | RN-06 UI test suite |
| `src/utils/__tests__/taskRN01BGradeFoundation.test.ts` | RN-only | Port (Copy new) | RN-01B foundation test suite |
| `src/utils/__tests__/taskRN01BFixIntegrity.test.ts` | RN-only | Port (Copy new) | RN-01B-FIX integrity test suite |
| `src/utils/__tests__/taskRN02GradeCalculation.test.ts` | RN-only | Port (Copy new) | RN-02 subject calculation engine tests |
| `src/utils/__tests__/taskRN02TPAchievement.test.ts` | RN-only | Port (Copy new) | RN-02 TP achievement engine tests |
| `src/utils/__tests__/taskRN03GradeRecapService.test.ts` | RN-only | Port (Copy new) | RN-03 service layer tests |
| `src/utils/__tests__/taskRN04ExcelImport.test.ts` | RN-only | Port (Copy new) | RN-04 Excel template & import security tests |
| `src/utils/__tests__/taskRN05FinalizationService.test.ts` | RN-only | Port (Copy new) | RN-05 completeness, finalization & audit tests |
| `src/utils/__tests__/taskRN06ExcelExport.test.ts` | RN-only | Port (Copy new) | RN-06 Excel export tests |
| `src/utils/__tests__/taskRN06PDFExport.test.ts` | RN-only | Port (Copy new) | RN-06 PDF export tests |
| `src/utils/__tests__/taskRN07EndToEndReleaseReadiness.test.ts` | RN-only | Port (Copy new) | RN-07 full E2E integration, security & performance suite |
| `docs/research/REKAP_NILAI_RN-01A_AUDIT.md` | RN-only (Docs) | Port (Copy new) | RN-01A data audit report |
| `docs/research/REKAP_NILAI_RN-01B_FOUNDATION.md` | RN-only (Docs) | Port (Copy new) | RN-01B foundation report |
| `docs/research/REKAP_NILAI_RN-01B_QA_VERIFICATION.md` | RN-only (Docs) | Port (Copy new) | RN-01B QA verification report |
| `docs/research/REKAP_NILAI_RN-01B_FIX_REPORT.md` | RN-only (Docs) | Port (Copy new) | RN-01B-FIX report |
| `docs/research/REKAP_NILAI_RN-02_CALCULATION_ENGINE.md` | RN-only (Docs) | Port (Copy new) | RN-02 calculation engine report |
| `docs/research/REKAP_NILAI_RN-03_UI_MANUAL_ENTRY.md` | RN-only (Docs) | Port (Copy new) | RN-03 UI & manual entry report |
| `docs/research/REKAP_NILAI_RN-04_EXCEL_IMPORT.md` | RN-only (Docs) | Port (Copy new) | RN-04 Excel import report |
| `docs/research/REKAP_NILAI_RN-05_COMPLETENESS_FINALIZATION_AUDIT.md` | RN-only (Docs) | Port (Copy new) | RN-05 completeness/finalization report |
| `docs/research/REKAP_NILAI_RN-06_EXCEL_PDF_EXPORT.md` | RN-only (Docs) | Port (Copy new) | RN-06 Excel & PDF export report |
| `docs/research/REKAP_NILAI_RN-07_FINAL_RELEASE_READINESS.md` | RN-only (Docs) | Port (Copy new) | RN-07 final release readiness report |

### B. Excluded Items (`99` Source Entries)

| File | Kategori | Tindakan | Alasan |
|---|---|---|---|
| `api/activate-license.js` | Task 14.5 | Exclude | Two-package/reseller/retention server changes; RN works cleanly against `9e4ae0e` |
| `api/admin-portal.js` | Task 14.5 | Exclude | Task 14.5 admin provisioning/renewal; unrelated to RN |
| `api/cloud-sync.js` | Task 14.5 | Exclude | Task 14.5E workspace generation & retention ZSET hooks; RN uses base `9e4ae0e` |
| `api/gemini.js` | Task 14.5 | Exclude | Task 14.5 reseller/annual entitlement check; unrelated to RN |
| `api/shared-curriculum.js` | Task 14.5 | Exclude | Task 14.5 entitlement alignment; unrelated to RN |
| `api/_lib/workspaceRetention.js` | Task 14.5 | Exclude | Task 14.5E retention helper; zero RN references verified |
| `api/_lib/workspaceRetentionCleanup.js` | Task 14.5 | Exclude | Task 14.5G isolated cleanup simulator; zero RN references verified |
| `public/panduan.html` | Task 14.5 | Exclude | Task 14.5 user-facing copy update; unrelated to RN |
| `src/components/LicenseModal.tsx` | Task 14.5 | Exclude | Task 14.5 pricing/package/reseller UI; unrelated to RN |
| `src/components/admin/AdminLicenseTab.tsx` | Task 14.5 | Exclude | Task 14.5 admin reseller/renewal UI; unrelated to RN |
| `src/components/admin/AdminSettingsTab.tsx` | Task 14.5 | Exclude | Task 14.5 admin pricing UI; unrelated to RN |
| `src/data/teacherGuideCatalog.ts` | Task 14.5 | Exclude | Task 14.5 guide copy; unrelated to RN |
| `src/types/admin.ts` | Task 14.5 | Exclude | Task 14.5 reseller/package admin types; unrelated to RN |
| `src/types/assessment.ts` | Task 14.5 | Exclude | Task 14.5 reseller tier types; unrelated to RN |
| `src/utils/adminService.ts` | Task 14.5 | Exclude | Task 14.5 admin API client calls; unrelated to RN |
| `src/utils/licenseManager.ts` | Task 14.5 | Exclude | Task 14.5 package catalog & reseller entitlements; RN only calls base APIs |
| `src/utils/paymentGateway.ts` | Task 14.5 | Exclude | Task 14.5 package reset & WhatsApp checkout copy; unrelated to RN |
| `src/utils/sharedCurriculumService.ts` | Task 14.5 | Exclude | Task 14.5 header/entitlement alignment; unrelated to RN |
| `tests/productionReadiness.test.mjs` | Task 14.5 | Exclude | Modified only for Task 14.5 package/reseller assertions; base `9e4ae0e` suite applies cleanly |
| `src/utils/__tests__/task6_2CloudSyncReliability.test.ts` | Task 14.5 | Exclude | Modified only for Task 14.5E 2-key Lua mock alignment |
| `src/utils/__tests__/task6_3CloudSyncSecurityAndConcurrency.test.ts` | Task 14.5 | Exclude | Modified only for Task 14.5E 2-key Lua mock alignment |
| `src/utils/__tests__/task6_4CloudSyncProductionPreflight.test.ts` | Task 14.5 | Exclude | Modified only for Task 14.5E 2-key Lua mock alignment |
| `src/utils/__tests__/task7LicensingEntitlementIntegrity.test.ts` | Task 14.5 | Exclude | Modified only for Task 14.5 package catalog alignment |
| `src/utils/__tests__/task7_1PaymentAndAdminSecurity.test.ts` | Task 14.5 | Exclude | Modified only for Task 14.5 package catalog alignment |
| `src/utils/__tests__/task7_1_1PaymentAuthorityAndWebhookContract.test.ts` | Task 14.5 | Exclude | Modified only for Task 14.5 package catalog alignment |
| `src/utils/__tests__/task7_1_2MayarIdentityAndDistributedAtomicity.test.ts` | Task 14.5 | Exclude | Modified only for Task 14.5 package catalog alignment |
| `src/utils/__tests__/task7_1_3BCloudSyncOutageAndRecovery.test.ts` | Task 14.5 | Exclude | Modified only for Task 14.5 package catalog alignment |
| `src/utils/__tests__/task9_0ReleaseCandidateGate.test.ts` | Task 14.5 | Exclude | Modified only for Task 14.5 package catalog alignment |
| `src/utils/__tests__/task9_3PreLaunchUxRefinement.test.ts` | Task 14.5 | Exclude | Modified only for Task 14.5 package catalog alignment |
| `src/utils/__tests__/task10_1AdminPortalUnification.test.ts` | Task 14.5 | Exclude | Modified only for Task 14.5 package catalog alignment |
| `src/utils/__tests__/task11_1CoreRemedialTrackingAndReassessment.test.ts` | Task 14.5 | Exclude | Modified only for Task 14.5E 2-key Lua mock alignment |
| `src/utils/__tests__/task12_4_6CloudSyncPayloadReliability.test.ts` | Task 14.5 | Exclude | Modified only for Task 14.5E 2-key Lua mock alignment |
| `src/utils/__tests__/task13_2PaymentSecurityAndLegacyFallback.test.ts` | Task 14.5 | Exclude | Modified only for Task 14.5 package catalog alignment |
| `src/utils/__tests__/task13_mayarDecommissionRegression.test.ts` | Task 14.5 | Exclude | Modified only for Task 14.5 package catalog alignment |
| `src/utils/__tests__/task14_5TwoPackageAndResellerEntitlement.test.ts` | Task 14.5 | Exclude | Task 14.5 test suite |
| `src/utils/__tests__/task14_5ACustomerLifecycleAndRenewal.test.ts` | Task 14.5 | Exclude | Task 14.5A test suite |
| `src/utils/__tests__/task14_5ERetentionIndexAndDryRun.test.ts` | Task 14.5 | Exclude | Task 14.5E test suite |
| `src/utils/__tests__/task14_5FRetentionDryRunValidation.test.ts` | Task 14.5 | Exclude | Task 14.5F test suite |
| `src/utils/__tests__/task14_5GSyntheticCleanupExecution.test.ts` | Task 14.5 | Exclude | Task 14.5G test suite |
| `docs/research/ASESMERDEKA_STAGING_RELEASE_MANIFEST.md` | Docs (Combined Option A/B SR-01) | Exclude | Written for combined-tree SR-01 audit; replaced by SR-02 RN-only reports here |
| `docs/research/DOKU_SUB_ACCOUNT_DEMO_TEST.md` | Docs (Non-RN) | Exclude | Historical payment demo doc |
| `docs/research/RESELLER_LEDGER_PAYOUT_DESIGN.md` | Docs (Non-RN) | Exclude | Reseller design doc |
| `docs/research/RESELLER_LEDGER_PAYOUT_DESIGN_REVIEW.md` | Docs (Non-RN) | Exclude | Reseller design review doc |
| `docs/research/TASK_13_5_MAYAR_DECOMMISSION_STAGING_RELEASE.md` | Docs (Non-RN) | Exclude | Historical Task 13.5 doc |
| `docs/research/TASK_13_6_STAGING_PREVIEW_ACCEPTANCE.md` | Docs (Non-RN) | Exclude | Historical Task 13.6 doc |
| `docs/research/TASK_13_7_ISOLATED_MAYAR_RELEASE.md` | Docs (Non-RN) | Exclude | Historical Task 13.7 doc |
| `docs/research/TASK_13_8_MAYAR_DECOMMISSION_PRODUCTION_RELEASE.md` | Docs (Non-RN) | Exclude | Historical Task 13.8 doc |
| `docs/research/TASK_13_9_MAYAR_ENV_CLEANUP_AUDIT.md` | Docs (Non-RN) | Exclude | Historical Task 13.9 doc |
| `docs/research/TASK_13_10_MAYAR_ENV_CLEANUP.md` | Docs (Non-RN) | Exclude | Historical Task 13.10 doc |
| `docs/research/TASK_14_1_PAYMENT_RESELLER_ARCHITECTURE_SPEC.md` | Docs (Non-RN) | Exclude | Task 14.1 design doc |
| `docs/research/TASK_14_2_FINANCIAL_LEDGER_FOUNDATION_DESIGN.md` | Docs (Non-RN) | Exclude | Task 14.2 design doc |
| `docs/research/TASK_14_3_PAYMENT_PAYOUT_PROVIDER_FEASIBILITY.md` | Docs (Non-RN) | Exclude | Task 14.3 research doc |
| `docs/research/TASK_14_4_RESELLER_COMMERCIAL_MODEL_DECISION_PACK.md` | Docs (Non-RN) | Exclude | Task 14.4 decision doc |
| `docs/research/TASK_14_5_PACKAGE_CATALOG_RESET.md` | Docs (Non-RN) | Exclude | Task 14.5 package catalog doc |
| `docs/research/TASK_14_5B_ADMIN_RENEWAL_BROWSER_QA.md` | Docs (Non-RN) | Exclude | Task 14.5B QA doc |
| `docs/research/TASK_14_5C_UNIFIED_RENEWAL_DATA_CONTINUITY_AUDIT.md` | Docs (Non-RN) | Exclude | Task 14.5C audit doc |
| `docs/research/TASK_14_5D_EXPIRED_WORKSPACE_RETENTION_CLEANUP_DESIGN.md` | Docs (Non-RN) | Exclude | Task 14.5D design doc |
| `docs/research/TASK_14_5E_RETENTION_INDEX_DRY_RUN_IMPLEMENTATION.md` | Docs (Non-RN) | Exclude | Task 14.5E doc |
| `docs/research/TASK_14_5F_RETENTION_DRY_RUN_VALIDATION.md` | Docs (Non-RN) | Exclude | Task 14.5F doc |
| `docs/research/TASK_14_5G_SYNTHETIC_CLEANUP_EXECUTION_VALIDATION.md` | Docs (Non-RN) | Exclude | Task 14.5G doc |
| `docs/research/TASK_14_5H_ADDENDUM_USER_FACING_COPY_DISCLOSURE_AUDIT.md` | Docs (Non-RN) | Exclude | Task 14.5H addendum doc |
| `docs/research/TASK_14_5H_LYNK_ID_INTEGRATION_FEASIBILITY_RESEARCH.md` | Docs (Non-RN) | Exclude | Task 14.5H research doc |
| `docs/research/TASK_14_5H_PRODUCTION_READINESS_DEPLOYMENT_SAFETY_AUDIT.md` | Docs (Non-RN) | Exclude | Task 14.5H audit doc |
| `docs/research/evidence/**` (`36` PNGs across `doku-sub-account/` 7, `task13-10-env-cleanup/` 2, `task13-6-staging-preview/` 13, `task13-7-isolated-mayar-release/` 9, `task13-8-production-release/` 5) | Evidence PNGs | Exclude | Historical browser evidence screenshots unrelated to RN runtime/tests |
