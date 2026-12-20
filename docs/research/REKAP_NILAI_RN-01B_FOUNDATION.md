# TASK RN-01B — Grade Data Foundation, Identity Stability & Consolidation Ledger

**Project:** AsesMerdeka  
**Branch:** `staging`  
**Stage Completed:** RN-01B (Foundation & Data Integrity — Pre-UI / Pre-Excel Parser / Pre-PDF)  
**Predecessor Audit:** `docs/research/REKAP_NILAI_RN-01A_AUDIT.md`  
**Architecture Chosen:** **Option B (`GradeRecapLedgerV2`)** — Separate normalized detailed recap ledger synchronized non-destructively from verified `KelasHarianData.daftarNilai`, preserving backward compatibility with `computeNilaiAkhir` and `learningMasteryEngine`.

---

## 1. Strict Scope Boundary Adherence

Per TASK RN-01B specifications, this deliverable implements the **data, security, identity, validation, persistence, backup/restore, and cloud-sync foundation only**:

- **NO** Rekap Nilai UI dashboard or new navigation views were added.
- **NO** Excel parser, sheet previewer, or XLSX upload workflow UI was implemented.
- **NO** PDF generator or new libraries (`xlsx`, `exceljs`, `jspdf`, `pdfmake`) were added to `package.json`.
- **NO** formulas inside `computeNilaiAkhir` or `learningMasteryEngine` were altered.
- **NO** SQL database was introduced; persistence uses LocalStorage V2, `V2_BACKUP_STORAGE_PREFIXES`, `cloudSyncManager.ts`, and `/api/cloud-sync` Upstash Redis transport cleanly within the 1.2 MB single-request / 12 MB workspace payload limits.

---

## 2. Centralized Finalization Protection (Anti-Bypass)

### Domain Guard — `src/utils/gradeFinalizationGuard.ts`
- `isNilaiItemFinalized(item)` checks authoritative `item?.statusRapor === 'final'`.
- `checkScoreMutationAllowed(item, action, options)` and `assertScoreMutationAllowed(...)` evaluate all mutation actions (`update_formatif`, `delete_formatif`, `update_sumatif`, `delete_sumatif`, `update_weight_policy`, `add_initial_evidence`, `delete_evidence`, `update_deskripsi`, `update_catatan_guru`, `fill_empty_scores`, `apply_sample_scores`, `reset_roster_scores`, `ledger_upsert_record`, `ledger_delete_record`, `ledger_sync_auto`, `ledger_excel_import`).
- Non-destructive append-only reassessment (`isNonDestructiveReassessment: true` on `add_initial_evidence`, `ledger_upsert_record`, `ledger_sync_auto`) remains permitted without altering initial scores, `nilaiAkhir`, `predikatKKTP`, or finalized `deskripsiRapor`.
- `detectFinalizedScoreTampering(persisted, next)` diffs every finalized row against its persisted snapshot in LocalStorage V2, rejecting deletions, initial evidence edits/deletions, or score/predicate/description/note tampering (including single-write attempts that flip `statusRapor` back to `'draf'` while changing finalized fields) with `FinalizedScoreLockedError`.

### Storage & Safe Domain Wrappers — `src/utils/kelasHarianStorage.ts`
- `saveKelasHarianData` runs `detectFinalizedScoreTampering` unconditionally before overwriting V2 storage and throws `FinalizedScoreLockedError` on unauthorized finalized tampering.
- Exported guarded domain wrappers:
  - `updateStudentFormatifScoreSafely`
  - `updateStudentSumatifScoreSafely`
  - `deleteStudentScoreSafely`
  - `updateClassBobotPolicySafely` (skips finalized students while recalculating draft students)
  - `addStudentEvidenceSafely`
  - `removeStudentEvidenceSafely`
  - `reopenFinalizedERaporStudent` (legitimate unlock transitioning finalized students back to `draf` / `belum_lengkap` without losing scores)
  - `applyValidatedStudentRosterImport`
- Hardened bulk helpers: `fillEmptyScoreCellsOnly` skips finalized rows; `applySampleScoresSafely` preserves finalized rows; `updateStudentIdentity` preserves finalized `deskripsiRapor`; `applyNewStudentRoster` preserves finalized rows even when `resetExistingScores === true` on non-simulated datasets.

### UI Bypass Closure
- `src/components/harian/BukuNilaiTab.tsx`: Removed inline `.map` score/sumatif/bobot/evidence bypasses and wired all mutators to the safe `kelasHarianStorage` wrappers (`blocked` responses surface via `onToast` without updating state). Score `<input>` elements for formatif, STS, SAS, and Praktik are rendered `disabled` + `readOnly` with a `Final · Terkunci` indicator badge when `isNilaiItemFinalized(item)` is true, while keeping all read-only scores and analytics visible.
- `src/components/harian/StudentEvidenceModal.tsx`: Disabled initial evidence submission and delete buttons on finalized students with a clear read-only notice banner (`data-finalized-lock="true"`) and `<fieldset disabled>`, keeping TP mastery inspection intact.
- `src/components/harian/AutoDeskripsiRaporTab.tsx`: Routed finalized unlock transitions through `reopenFinalizedERaporStudent`.
- `src/components/harian/PresensiTab.tsx`: Blocked direct student deletion when `isNilaiItemFinalized` is true (`handleDeleteSiswa`).
- `src/components/ClassSemesterHub.tsx`: Calls `saveKelasHarianData` before React state commit inside `handleUpdateKelasHarian` and catches `FinalizedScoreLockedError` cleanly so React UI state never diverges from persisted V2 storage.

---

## 3. Deterministic Student Identity Resolution

### Engine — `src/utils/studentIdentityResolver.ts`
- `resolveStudentRosterImport(incomingRows, existingStudents, options)` resolves identities in strict deterministic priority order:
  1. Known non-ephemeral internal `siswaId`
  2. Unique non-empty `nisn`
  3. Unique non-empty `nis`
- **No name-only auto-matching:** If both `nis` and `nisn` are empty and the name matches an existing student (or repeats within the file), the row is flagged `ambiguous_identity`, `canApplySafely` becomes `false`, and no replacement ID is generated.
- **Duplicate & conflict safety:** Duplicate NIS/NISN in existing records triggers `ambiguous_identity`; in-file duplicates trigger `duplicate_in_file`; cross-identifier mismatches (e.g., matching NIS with a different NISN, or `siswaId` vs `nis` pointing to different students) trigger `identity_conflict`.
- **Simulated dataset isolation (`AUD-214` preserved):** When `isExistingSimulated === true`, matching against dummy roster entries is bypassed so real imported classes obtain clean stable IDs via `generateStableStudentId` and dummy records are removed cleanly.

### Cross-Module Roster & Modal Wiring
- `src/utils/rosterStorage.ts`: Hardened `syncKelasHarianWithClassRoster` by removing the unsafe `${nis}|${nama.toLowerCase()}` fallback and matching strictly via `siswa.id -> unique non-empty NISN -> unique non-empty NIS`.
- `src/utils/kelasHarianStorage.ts`: `applyNewStudentRoster` preserves existing `siswaId`s on non-simulated `resetExistingScores === false` updates using the same unique identifier priority.
- `src/components/harian/ImportSiswaModal.tsx` (+ props from `BukuNilaiTab.tsx`, `AutoDeskripsiRaporTab.tsx`, `PresensiTab.tsx`): Wired `resolveStudentRosterImport` into validation preview and `handleSubmit`, eliminated blind `siswa_imp_<timestamp>_<idx>` ID regeneration, surfaced ID-preserved / ambiguity / conflict states, and disabled submission whenever blockers exist.

---

## 4. Consolidation Ledger — `GradeRecapLedgerV2` (Option B)

### Schema & Contracts — `src/types/gradeRecapLedger.ts`
- Authoritative store interface `GradeRecapLedgerV2` (`schemaVersion: 2`) containing:
  - `context: GradeAcademicContext` (`schoolId`, `tahunAjaran`, `jenjang`, `kelas`, `rombel`, `mataPelajaran`, `semester`, `semesterCode`, `scopeKey`)
  - `assessments: GradeAssessmentDefinition[]` (`id`, `title`, `category`, `tpIds[]`, `subTpIds?`, `defaultMaxScore`, `originType`)
  - `records: GradeRecapRecord[]` (multi-source `'internal_auto' | 'manual' | 'excel_import'`, `rawScore: number | null`, `maxScore`, `tpIds[]`, `attemptId`, `attemptRole: 'initial' | 'reassessment'`, `attemptNumber`, `originalRecordId?`, `scoreStatus: 'scored' | 'absent' | 'exempt' | 'not_assessed'`, `sourceRef`, `importBatchId?`, `importRowKey?`)
  - `importBatches: GradeImportBatchRecord[]` (metadata summary only; binary/raw XLSX prohibited)
  - `auditTrail: GradeLedgerAuditEvent[]` (append-only capped at `MAX_LEDGER_AUDIT_EVENTS = 300`)

### Ledger Engine — `src/utils/gradeRecapLedger.ts`
- **Multi-Source & Protection Rules:**
  - Deterministic deduplication IDs: `buildAutoRecordId`, `buildExcelRecordId`, `buildManualRecordDedupKey`.
  - Excel/manual `initial` writes colliding with verified `internal_auto` records are rejected with `PROTECTED_AUTO_SCORE_CONFLICT` (`conflictingRecordId` returned).
  - Finalized student mutations follow `checkScoreMutationAllowed`: blocked with `FINALIZED_SCORE_LOCKED`, except append-only non-destructive reassessments (`attemptRole === 'reassessment'`).
- **Validation Rules (Section 9):**
  - Rejects `maxScore <= 0` or non-finite (`INVALID_MAX_SCORE`).
  - Rejects negative scores (`NEGATIVE_SCORE`), scores `> maxScore` (`SCORE_EXCEEDS_MAX`), or `'scored'` without finite `rawScore` (`MISSING_RAW_SCORE`).
  - Enforces `rawScore === null` for `'absent' | 'exempt' | 'not_assessed'` (`NON_SCORED_MUST_HAVE_NULL_SCORE`) — missing/absent/exempt scores never silently become `0`.
  - Rejects unknown `siswaId` (`UNKNOWN_STUDENT_ID`), `assessmentId` (`UNKNOWN_ASSESSMENT_ID`), `tpId` (`UNKNOWN_TP_ID`), unverified auto modules (`UNVERIFIED_AUTO_SOURCE`), missing Excel batch/row provenance (`MISSING_IMPORT_PROVENANCE`), and embedded binary/base64 payloads (`BINARY_PAYLOAD_PROHIBITED`).
- **Non-Destructive Legacy Sync & Read-Only View:**
  - `syncLegacyKelasHarianToLedger` idempotently projects verified formatif (`getFormatifScoreForTP`), STS, SAS, Praktik, and `buktiAsesmenSubTP` records from `KelasHarianData` into `GradeRecapLedgerV2` while skipping simulated demo datasets by default, preserving `manual`/`excel_import` entries, never mutating `KelasHarianData`, and never converting blank cells into `0`.
  - `buildReadOnlyLedgerStudentOverview` returns a frozen `ReadOnlyLedgerStudentOverview` aggregating records per assessment/TP alongside the optional frozen `legacySnapshot`.

---

## 5. Storage Isolation, Backup/Restore, Quota Guards & Cloud Sync Merge

- **Storage Keys & Backup (`src/utils/storageIdentity.ts`, `src/utils/schoolProfileStorage.ts`):**
  - Prefix `GRADE_RECAP_LEDGER_V2_PREFIX = 'asesmerdeka_rekap_ledger_v2__'` added to `V2_BACKUP_STORAGE_PREFIXES` (automatically included in `ALLOWED_BACKUP_PREFIXES`, `collectAllowedBackupEntries`, `exportBackupDataJson`, `importBackupDataJson`, and `collectWorkspaceSyncEntries`).
  - `buildGradeRecapLedgerStorageKey(profile?)` scopes keys deterministically by normalized `schoolId`, `tahunAjaran`, `jenjang+kelas`, `rombel`, `mataPelajaran`, and `semester` (`sem1`/`sem2`).
- **Quota & Payload Size Protection (`src/utils/gradeRecapLedger.ts`):**
  - `saveGradeRecapLedger` enforces `MAX_SINGLE_LEDGER_BYTES = 1_000_000` (returning `WORKSPACE_PAYLOAD_LIMIT_EXCEEDED` without silent truncation) and catches browser quota errors explicitly (`STORAGE_QUOTA_EXCEEDED`).
- **Cloud Sync 3-Way Merge (`src/utils/cloudSyncManager.ts`):**
  - Added granular `rekap_ledger_collection` conflict locator and `isGradeRecapLedgerEntry`, `mergeGradeLedgerAuditTrailsThreeWay` (append-only union capped at 300), and `mergeGradeRecapLedgerCollectionThreeWay` (by item `id` across `assessments`, `records`, and `importBatches`).
  - Distinct concurrent additions auto-merge with zero conflicts; concurrent divergent edits on the same record/assessment/batch surface granular conflicts resolvable via `applyConflictChoicesToMergedEntries` / `resolveCloudConflict`.

---

## 6. Verification Summary (All Run After Final Edit)

| Check | Scope | Result |
|---|---|---|
| `npx vitest run` | Full repository Vitest suite (`taskRN01BGradeFoundation.test.ts` + 53 existing suites) | **54 passed (54) · 459 passed (459)** |
| `npm test` | `node --test tests/productionReadiness.test.mjs` (`AUD-002`–`AUD-224`, incl. `AUD-014` & `AUD-214`) | **30 passed · 0 failed** |
| `npm run build` | `tsc -b && vite build` (2,503 modules) | **Passed (exit 0, 1.11s)** |
| `npm run lint` | `oxlint` across 215 files (114 rules) | **0 warnings · 0 errors** |

*(Compatibility note: `src/utils/__tests__/task6_4_2LegacyRecoveryAndPepperPolicy.test.ts` Test 2 previously mutated a finalized `NilaiSiswaItem` directly on `saveKelasHarianData` without unlocking it first; updated lines 579–585 to call `reopenFinalizedERaporStudent` prior to editing `nilaiPraktik` so domain anti-bypass guarantees remain strictly enforced.)*

---

## 7. Readiness & Next-Phase Boundary (RN-02)

RN-01B foundations are complete and verified. Future RN-02 tasks can safely build:
1. Read-only Rekap Nilai consolidation UI reading `GradeRecapLedgerV2` (synced from `KelasHarianData`) plus manual score entry forms routed through `upsertGradeRecapRecord` + `saveGradeRecapLedger`.
2. Excel template export and XLSX import parser feeding `recordGradeImportBatch` + `upsertGradeRecapRecord` with verified student identity resolution (`resolveStudentRosterImport`) and automatic protected-score conflict reporting.
3. Rekap Nilai Excel/PDF exporters and change-history viewer backed by `GradeRecapLedgerV2.auditTrail`.
