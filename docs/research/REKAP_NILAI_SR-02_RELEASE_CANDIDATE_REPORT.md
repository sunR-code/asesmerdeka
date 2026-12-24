# TASK SR-02 — ISOLATED REKAP NILAI RELEASE CANDIDATE REPORT (OPTION B)

- **Project:** AsesMerdeka
- **Task ID:** `SR-02` — Isolation of Rekap Nilai (`RN-01A`–`RN-07`) & Full Release Candidate Re-Verification (**Option B**)
- **Base Commit (`HEAD`):** `9e4ae0e9acb5f0fe1b962498eba6643ad8697a5d` (`chore(payment): decommission Mayar provider safely`)
- **Isolated Branch:** `release/rekap-nilai-staging`
- **Isolated Worktree Path:** `C:\Users\fajar\.gemini\antigravity\scratch\asesmerdeka-rekap-nilai-staging-rc`
- **Source Working Tree Preserved Unchanged:** `C:\Users\fajar\.gemini\antigravity\scratch\asesmerdeka` (`staging`, `0` files modified/staged/deleted during SR-02)
- **Toolchain:** Node.js `v24.18.0` · npm `11.16.0` · Clean `npm ci` (`75` packages installed from untouched `package-lock.json`, `0` vulnerabilities)
- **Isolation Audit Report:** [`REKAP_NILAI_SR-02_ISOLATION_AUDIT.md`](REKAP_NILAI_SR-02_ISOLATION_AUDIT.md)
- **Final Release Verdict:** **`READY WITH CONDITIONS`**

---

## A. Executive Summary

Under **Option B** (staging candidate dedicated strictly to **Rekap Nilai**), all Rekap Nilai source files, components, tests, and documentation (`RN-01A` through `RN-07`) were cleanly extracted from the combined `staging` working tree into a separate sibling worktree on branch `release/rekap-nilai-staging` rooted at `9e4ae0e9acb5f0fe1b962498eba6643ad8697a5d`, without modifying the source working tree, touching `main` (`d5eb8f9af9c5ec20bf925844decd6ad40a0e6268`), changing dependencies/lockfiles, or creating commits/pushes/deployments.

- **Isolation Outcome:** **100% clean separation verified (`0` UNRESOLVED items).** All `32` pre-existing modified files (including `api/*.js`), `api/_lib/workspaceRetention*.js`, `5` Task 14.5 test suites, `24` non-RN/combined markdown docs, and `36` historical QA screenshots (`docs/research/evidence/**`) were excluded (`99` excluded entries total). All `3` mixed files (`src/App.tsx`, `src/utils/cloudSyncManager.ts`, `src/utils/__tests__/task6_4_2LegacyRecoveryAndPepperPolicy.test.ts`) were cleanly separated at unified diff-hunk level (`17` total modified files, `+2,079 / -389` lines, `52` untracked RN source entries + `2` SR-02 reports).
- **Re-Verification Outcome on `release/rekap-nilai-staging` (`npm ci` clean install):**
  - **All `15/15` targeted RN + mixed Vitest suites (`90/90` tests) PASSED (`12.83s`)**; **`npm test` (`30/30`) PASSED (`3.16s`)**; **`npm run build` PASSED (`1.50s`, `2527` modules)**; **`npm run lint` (`oxlint`) PASSED (`0` warnings/errors across `245` files in `510ms`)**; **`npm audit --omit=dev` PASSED (`0` vulnerabilities)**.
  - **Pre-Existing Clean-`npm ci` Finding Discovered During Full `npx vitest run --maxWorkers=2`:** Running the full repository suite inside the freshly `npm ci`-installed worktree yielded **`57 passed | 5 failed (62)` (`435/435` runnable tests passed in `61.67s`)**. All `5` load failures occurred strictly in **pre-existing base-commit (`9e4ae0e`) non-RN test suites** importing `@testing-library/react`, which is absent from base `package.json`/`package-lock.json` (`SRC/node_modules/@testing-library/react` `v16.0.0` existed untracked only in the source machine's `node_modules`). Because SR-02 prohibits modifying dependencies or deleting failing tests, this clean-CI reproducibility defect on those `5` legacy non-RN suites is reported transparently under Gate B and Known Limitations.
  - **Fresh Live Checks on `RC`:** Headless **Microsoft Excel COM `12.0`** opened both fresh workbook samples with `0` repair prompts; **visual inspection of all rendered pages** (`2` Portrait, `18` Detailed Landscape, `1` Simulasi Portrait PDFs) passed; **real Vite preview browser E2E (`http://127.0.0.1:4177/`)** passed across `1440×900`, `390×844`, and `360×800` with **`0` console/page errors**; and the standalone `30×8` performance benchmark executed within `27–71 ms` (`0` storage side effects).

---

## B. Scope Inventory

### Included Rekap Nilai Features (`RN-01A`–`RN-07`)
- `GradeRecapLedgerV2` non-destructive storage (`asesmerdeka_rekap_ledger_v2__`), validation, quota guard, backup/restore prefix inclusion, and idempotent legacy `KelasHarianData.daftarNilai` consolidation sync (`RN-01B`, `RN-01B-FIX`).
- Anti-bypass finalization guards (`gradeFinalizationGuard.ts`, `kelasHarianStorage.ts`, `BukuNilaiTab.tsx`, `StudentEvidenceModal.tsx`, `PresensiTab.tsx`, `AutoDeskripsiRaporTab.tsx`, `ClassSemesterHub.tsx`) and deterministic student identity resolution (`siswaId -> NISN -> NIS`, `studentIdentityResolver.ts`, `rosterStorage.ts`, `ImportSiswaModal.tsx`).
- Authoritative subject calculation engine (`gradeCalculationEngine.ts`, `gradeCalculationAdapter.ts`) and independent TP achievement engine (`tpAchievementEngine.ts`).
- Full Rekap Nilai UI (`RekapNilaiPage`, `RekapSiswaTab`, `RincianPenilaianTab`, `CapaianTPTab`, `KelengkapanTab`, `ManualAssessmentModal`, `ManualScoreEntryModal`, `StudentCalculationBreakdownModal`) and atomic manual CRUD/batch service (`gradeRecapService.ts`, `src/App.tsx`, sidebar/header/mobile chrome).
- 3-sheet Excel template & hardened XLSX import workflow (`xlsxWorkbookCodec.ts`, `gradeExcelTemplate.ts`, `gradeExcelImportService.ts`, `ExcelImportModal.tsx`).
- Completeness evaluator, SHA-256 fingerprint, dual-key rollback finalization, reopen reason guard, and append-only audit trail capped at 300 events (`gradeFinalizationService.ts`, `StudentFinalizationModal.tsx`).
- Read-only single-snapshot 6-sheet Excel exporter & pure-TypeScript WinAnsi Portrait/Landscape PDF exporters with license gate (`gradeRecapExportSnapshot.ts`, `gradeRecapExcelExport.ts`, `gradeRecapPdfExport.ts`, `pdfDocumentCodec.ts`, `RekapExportMenu.tsx`).
- Semantic Cloud Sync 3-way merge & finalized record conflict protection (`cloudSyncManager.ts` RN hunks only).
- All 5 `RN-07` security & mobile UI fixes (`RN07-DEF-01` through `RN07-DEF-05`).

### Ported vs Mixed vs Excluded Summary
Complete file-by-file mapping across all `168` source entries is recorded in [`REKAP_NILAI_SR-02_ISOLATION_AUDIT.md`](REKAP_NILAI_SR-02_ISOLATION_AUDIT.md) (`0` UNRESOLVED items):
- **Ported Untracked (`52` + `2` SR-02 reports):** `28` RN runtime files, `14` RN test files (`86` tests), `10` RN docs (`RN-01A`–`RN-07`), plus `REKAP_NILAI_SR-02_ISOLATION_AUDIT.md` & `REKAP_NILAI_SR-02_RELEASE_CANDIDATE_REPORT.md`.
- **Ported Modified RN-Only (`14`):** `ClassSemesterHub.tsx`, `AutoDeskripsiRaporTab.tsx`, `BukuNilaiTab.tsx`, `ImportSiswaModal.tsx`, `PresensiTab.tsx`, `StudentEvidenceModal.tsx`, `AppChrome.tsx`, `AppSidebar.tsx`, `headerMetadata.ts`, `src/index.css`, `src/types/kelasHarian.ts`, `kelasHarianStorage.ts`, `rosterStorage.ts`, `storageIdentity.ts`.
- **Manually Separated Mixed Files (`3`):**
  1. `src/App.tsx`: kept `3/5` RN routing hunks; dropped `2` Task 14.5 license copy hunks.
  2. `src/utils/cloudSyncManager.ts`: kept `12/35` RN hunks (`GradeRecapLedgerV2` 3-way merge & finalized guard); dropped `23` Task 14.5 `workspaceGeneration`/retention hunks.
  3. `src/utils/__tests__/task6_4_2LegacyRecoveryAndPepperPolicy.test.ts`: kept `2/3` RN-01B `reopenFinalizedERaporStudent` hunks; dropped `1` Task 14.5E 2-key Lua mock hunk.
- **Excluded (`99` entries) & Proof Task 14.5 Absent:** Zero diffs in `api/`, `package.json`, `package-lock.json`, `vercel.json`, `vite.config.ts`, `LicenseModal.tsx`, `AdminLicenseTab.tsx`, `licenseManager.ts`, `paymentGateway.ts`; `0` matches in `git diff` and untracked code for `workspaceRetention`, `workspaceRetentionCleanup`, `workspaceGeneration`, `WORKSPACE_GENERATION_MISMATCH`, `regular_annual`, `reseller_one_time`, `RG26`, `RS26`, or `task14_5`; `0` historical PNGs in `docs/research/evidence/**`.

---

## C. Verification Matrix (`release/rekap-nilai-staging` @ `asesmerdeka-rekap-nilai-staging-rc`)

| Gate | Pemeriksaan | Hasil | Evidence | Status |
|---|---|---|---|---|
| **A** | Git isolation | Clean RN-only separation (`17` modified, `54` untracked incl. SR-02 reports); `0` Task 14.5 symbols; `0` missing/forbidden imports; `0` RN cycles; `api/` & config diff empty | [`REKAP_NILAI_SR-02_ISOLATION_AUDIT.md`](REKAP_NILAI_SR-02_ISOLATION_AUDIT.md), `git diff`, `git diff --check` | **PASS** |
| **B** | Unit / integration | Targeted RN + mixed Vitest: **`15/15` files, `90/90` tests passed (`12.83s`)**. `npm test`: **`30/30` passed (`3155.58ms`)**. Full `npx vitest run --maxWorkers=2` after clean `npm ci`: **`57 passed \| 5 failed (62)` (`435/435` runnable tests passed, `61.67s`)** — all 5 failures are pre-existing `9e4ae0e` non-RN tests importing undeclared `@testing-library/react` absent from `package.json`/`package-lock.json` | Full `npm ci` + `vitest` & `npm test` outputs in `RC` (`task-25472`, `task-25489`) | **FAIL** *(full suite due to pre-existing base `@testing-library/react` omission)* / **PASS** *(all `15/15` RN+mixed suites & `30/30` `npm test`)* |
| **C** | Build | `npm run build` (`tsc -b && vite build`) exited `0`; `2527` modules transformed in `1.50s`; lazy `RekapNilaiPage-BaM_leQM.js` = `416.70 kB` (`gzip 101.99 kB`), `index-B9yTt8o9.js` = `923.52 kB` | `npm run build` output in `RC` | **PASS** |
| **D** | Lint | `npm run lint` (`oxlint`) exited `0`: `Found 0 warnings and 0 errors.` across `245` files (`114` rules, `510ms`); `0` circular RN imports; `git diff --check` exit `0` | `oxlint` & dependency graph check in `RC` | **PASS** |
| **E** | Dependency / security | `npm audit --omit=dev`: `found 0 vulnerabilities`; `npm ci`: `found 0 vulnerabilities` (`76` audited). RN security checks verified context guard (`RN07-DEF-01`), macro/external link/formula/XXE/size-limit XLSX rejection, export license gate (`EXPORT_UNAUTHORIZED`), simulation block, and finalize tamper lock | `npm audit --omit=dev`, `taskRN04ExcelImport`, `taskRN05*`, `taskRN06*`, `taskRN07*` | **PASS** |
| **F** | Data integrity | Verified deterministic `siswaId -> NISN -> NIS` resolution, zero orphan scores on re-import, invalid score rejection (never clamped), reassessment `originalEvidenceId` linking & deterministic `attemptNumber`, no double counting with legacy summaries, source ownership lock, numeric `0` vs `null`/`absent`/`exempt` | `taskRN01B`, `taskRN01BFix`, `taskRN02`, `task6AcademicRecordsIntegrity`, `RC` Excel COM & browser checks | **PASS** |
| **G** | Excel import / export | Verified 3-sheet template, `@` leading-zero text IDs (`0001`, `0026700001`), preview/commit, duplicate idempotency (`DUPLICATE_IMPORT`), hardened XML/ZIP limits, and 6-sheet export. Headless **Microsoft Excel COM `12.0`** opened both fresh `RC` workbooks cleanly (`0` repair warnings; `0` `<f>` formula nodes; `0` vs `null` parity verified) | `taskRN04*` (`8`), `taskRN06Excel*` (`7`), Excel COM `12.0` + JSZip check on `SCRATCH/sr02_samples/*.xlsx` | **PASS** |
| **H** | PDF export | Verified `all_students` & `finalized_only` exports, A4 Portrait (`2`p), Detailed A4 Landscape (`18`p), Simulasi (`1`p), repeated table headers, `FINAL`/`DRAF`/`STATUS CAMPURAN`/`SIMULASI` badges, `RN07-DEF-04` footer truncation, `RN07-DEF-05` metric cards/header wrap, and visual inspection across **every page** via `read_file` | `taskRN06PDF*` (`5`), programmatic page/footer check, visual PDF inspection of all `2+18+1` pages in `SCRATCH/sr02_samples/*.pdf` | **PASS** |
| **I** | Finalization / audit | Verified blocker vs review warning separation, SHA-256 fingerprint + `STALE_PREVIEW`, dual-key persistence & `QuotaExceededError` rollback, persistent `statusRapor === 'final'`, mandatory reopen reason `>= 3` chars, append-only `auditTrail` cap `300`, derived class status | `taskRN05*` (`11`), `taskRN07*`, live browser reload + reopen + `Riwayat (2)` check | **PASS** |
| **J** | Cloud Sync | Verified semantic 3-way merge ignoring volatile timestamps (`updatedAt`/`syncedAt`), non-conflicting concurrent additions, material conflict surfacing, and finalized remote tamper block against base `9e4ae0e` handlers & `cloudSyncManager.ts` RN hunks (`local/mocked`); live Staging Upstash untested pending gate N | `taskRN01B` (`1` suite), `taskRN01BFix`, `task6_4_2` (`4/4`), `task6_2`–`task12_4_6` | **PASS** *(local/mocked; live Staging Redis is Gate N)* |
| **K** | Responsive UI | Live Vite preview `http://127.0.0.1:4177/` checked at `1440×900`, `390×844` (`width 384px <= 390`), and `360×800` (`width 353.6px <= 360`): `0` horizontal overflow, `[data-testid="rekap-export-panel"]` clamped inside viewport (`left: 12, right: 352 / 348`, `RN07-DEF-02`), `Tambah Penilaian` anchored `top: 0` (`heading y: 104.8`, `RN07-DEF-03`), `0` console/page errors | Host-verified browser run (`fd337fbc-23a3-4c97-a906-df1c87124305`) + `final_step_67.png` | **PASS** |
| **L** | E2E regression | Full 20-step E2E workflow (`taskRN07*` `4/4`) + live browser walkthrough on clean storage covering simulation guard, `VIII A <-> VIII B` isolation, all 4 tabs, manual CRUD, atomic `-5`/`60` rejection, `0`/`absent`/blank parity, breakdown modal, `ExcelImportModal`, finalize/reload/lock/reopen/audit, unlicensed `EXPORT_UNAUTHORIZED` block | `taskRN07EndToEndReleaseReadiness.test.ts` + host-verified browser E2E (`127.0.0.1:4177`) | **PASS** |
| **M** | Performance | Fresh `RC` standalone `30×8` benchmark (`VII C`, zero storage side effects): snapshot `27 ms`, Excel `48 ms` (`28,823` B, `6` sheets), Portrait PDF `25 ms` (`2`p), Detailed PDF `71 ms` (`19`p). In-Vitest `taskRN07` Test 4: `31 / 61 / 35 / 63 ms` (`20`p). Compare RN-07 baseline (`~45 / 94 / 42 / 99 ms`): equal or faster across all operations | `SCRATCH/generate_sr02_samples.mjs` (`perf30x8`) & `taskRN07EndToEndReleaseReadiness.test.ts` | **PASS** |
| **N** | Staging configuration | Checked config structure locally (`RC/vercel.json`, `.env.example`, `api/diagnostics/staging-redis.js`) without reading secrets; live Vercel Dashboard & isolated Staging Upstash credentials cannot be verified locally without credentials | Local config audit (zero cron jobs in `vercel.json`); live Vercel/Upstash state external | **PENDING EXTERNAL** |

---

## D. Known Limitations & Staging Configuration Notes

1. **Pre-Existing Clean-`npm ci` Dependency Omission (`@testing-library/react`):** Base commit `9e4ae0e` (and `main`) omitted `@testing-library/react` (`v16.0.0`) from `package.json` and `package-lock.json`, causing `5` pre-existing non-RN test suites (`LKPDViewer.test.tsx`, `protaPromesIntegrity.test.ts`, `task5AssessmentQuality.test.ts`, `task8_2ACpTpFoundation.test.ts`, `tpIdentityAndIsolation.test.ts`) to fail module resolution in a clean `npm ci` environment (`src/utils/__tests__` & `src/components/__tests__`). None of the `14` RN suites or `1` separated mixed suite (`15/15` = `90/90`) depend on `@testing-library/react`, and Vite production build (`tsconfig.app.json` excludes `__tests__`) builds cleanly (`0` errors). Fixable separately only if approved.
2. **Staging Vercel Branch Guard (`REQUIRED_STAGING_GIT_BRANCH = 'staging'`):** In base `9e4ae0e`, [`api/activate-license.js`](../../api/activate-license.js#L68) and [`api/diagnostics/staging-redis.js`](../../api/diagnostics/staging-redis.js#L229) enforce `VERCEL_ENV === 'preview'` AND `VERCEL_GIT_COMMIT_REF === 'staging'` (fail-closed `403 STAGING_BRANCH_MISMATCH` / `403 BRANCH_NOT_ALLOWED` on any other Preview branch name). Therefore, after user approval, `release/rekap-nilai-staging` must be published via branch `staging` (not deployed directly as a differently named Preview branch) for `ASM-STG2-*` staging licensing and Redis diagnostics to operate without backend changes.
3. **Staging Environment & Upstash Redis Requirements (`PENDING EXTERNAL`):** Vercel Preview (`staging`) must have `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` explicitly pointing to the **dedicated Staging Upstash database** (preventing `getRedisCredentials()` fallback onto shared `KV_REST_API_*` or Production), alongside `ASESMERDEKA_STAGING_LICENSE_SIGNING_SECRET`, `ADMIN_PIN`, `CLOUD_SYNC_PIN_PEPPER`, `CRON_SECRET`, and `GEMINI_API_KEY`. Production Redis must never be used. Post-deploy verification requires passing `GET /api/diagnostics/staging-redis` (`Authorization: Bearer <CRON_SECRET>`).
4. **Live Staging QA License & Browser Download Verification Pending:** Browser verification intentionally ran unlicensed (`EXPORT_UNAUTHORIZED` block verified); live staging browser `ASM-STG2-*` activation, live multi-device Staging Upstash Cloud Sync, and triggered browser `.xlsx`/PDF `saveAs` downloads await post-deployment smoke testing under an authorized disposable staging license.
5. **PDF WinAnsi Character Set Limitation (Unchanged):** Custom pure-TypeScript PDF 1.4 generator encodes Type1 Helvetica as WinAnsi; Indonesian punctuation (`—`, middot, quotes) renders cleanly, whereas non-WinAnsi scripts (CJK/emoji) fall back to `?` in PDFs while remaining full UTF-8 in `.xlsx`.
6. **Cosmetic Landscape PDF Orphan Heading (`RN07-DEF-06`, P3):** Visually observed on Page 5 bottom of `Rekap_Nilai_Terperinci_Landscape.pdf` (student #13 header near bottom margin with assessment rows continuing cleanly under repeated headers on Page 6); zero overlap and zero data loss.
7. **Historical `main..staging` Task 11.1 Commit (`911ddac`):** Base commit `9e4ae0e` already includes commit `911ddac` (`feat(remedial): implement Task 11.1 core remedial tracking and non-destructive reassessment`) ahead of `main` (`d5eb8f9`).

---

## E. Release Verdict

### **`READY WITH CONDITIONS`**

**Rationale:**
Option B isolation of **Rekap Nilai (`RN-01A`–`RN-07`)** onto branch `release/rekap-nilai-staging` (`asesmerdeka-rekap-nilai-staging-rc`) succeeded cleanly with **zero Task 14.5 code carried over**, **zero unresolved diffs**, **100% pass across all `15/15` RN+mixed Vitest suites (`90/90` tests)**, **`30/30` `npm test`**, **clean `npm run build` (`0` TS/Vite errors)**, **clean `oxlint` (`0` warnings/errors)**, **`0` dependency vulnerabilities**, **verified Excel COM `12.0` & full visual PDF parity**, **within-baseline `30×8` performance**, and **verified desktop + mobile (`1440×900`, `390×844`, `360×800`) browser workflows with `0` console/page errors** — while preserving the original `asesmerdeka` working tree untouched.

Deployment to Staging remains **conditional** upon user review and explicit approval for these external / pre-existing prerequisites:
1. Acknowledging the pre-existing `9e4ae0e` `@testing-library/react` `package.json`/`package-lock.json` omission affecting `5` non-RN test suites under clean `npm ci` (decision whether to add it separately or proceed as pre-existing baseline).
2. Approving how `release/rekap-nilai-staging` is promoted to the Vercel `staging` Preview branch (required so `VERCEL_GIT_COMMIT_REF === 'staging'` satisfies `api/activate-license.js` & `api/diagnostics/staging-redis.js`) and explicitly authorizing commit/push.
3. Confirming live Vercel `Preview (staging)` env vars & dedicated Staging Upstash Redis isolation (`GET /api/diagnostics/staging-redis` pass) prior to live Cloud Sync & disposable `ASM-STG2-*` browser download smoke tests.

*(No `git add`, `git commit`, `git push`, merge, or deployment has been executed.)*
