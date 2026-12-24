# TASK RN-06 — REKAP NILAI EXCEL (.xlsx) & VECTOR PDF (.pdf) EXPORT REPORT

**Project:** AsesMerdeka  
**Task ID:** RN-06  
**Scope:** Read-only Excel (`.xlsx`) and Vector PDF (`.pdf`) export pipelines, UI controls, snapshot consistency guarantees, regression verification, and documentation  
**Dependencies Added:** None (`package.json` and `package-lock.json` remain unchanged)  
**Final Verdict:** **COMPLETE**

---

## 1. Executive Summary

Task RN-06 delivers full **read-only export** support inside **Rekap Nilai** across two formats generated strictly from one immutable context snapshot:

1. **Multi-sheet Excel Workbook (`.xlsx`)** via `src/utils/gradeRecapExcelExport.ts` (`DEFAULT_REKAP_EXCEL_FILENAME = 'Rekap_Nilai_AsesMerdeka.xlsx'`), built using the zero-dependency internal OOXML codec (`src/utils/xlsxWorkbookCodec.ts` + existing `jszip` and `file-saver`).
2. **Dual Searchable Vector PDF Reports (`.pdf`)** via `src/utils/gradeRecapPdfExport.ts` and a new pure-TypeScript PDF 1.4 vector generator (`src/utils/pdfDocumentCodec.ts`):
   - **PDF Rekap Kelas** (A4 Portrait, `595.28 x 841.89` pt): concise class grade recap, readiness metrics, consolidated student table, and warning summary.
   - **PDF Rekap Terperinci** (A4 Landscape, `841.89 x 595.28` pt): comprehensive report covering (1) consolidated student recap, (2) student-grouped assessment breakdown with source/normalization/reassessment lineage, (3) independent TP achievement breakdown, and (4) completeness/finalization inspection with diagnostics.

Every export consumes the exact consolidated output produced by `loadRekapNilaiContextSnapshot` (RN-01B / RN-03 / RN-04), the official RN-02 calculation engines (`calculateClassSubjectGrades`, `calculateClassTPAchievements`), and the RN-05 completeness/finalization engine (`evaluateClassCompletenessAndReadiness`, `getStudentFinalizationHistory`, `isNilaiItemFinalized`). No duplicate calculation or readiness formulas were introduced, and zero `localStorage` or `auditTrail` mutations occur during export.

---

## 2. Export Architecture & Single-Source Snapshot Design

All Excel and PDF exports originate from `prepareGradeRecapExportSnapshot(...)` inside `src/utils/gradeRecapExportSnapshot.ts` (`GRADE_RECAP_EXPORT_VERSION = 'asesmerdeka_rn06_v1'`):

- **Authoritative Reads Only:** Calls `loadRekapNilaiContextSnapshot(profile)` and `evaluateClassCompletenessAndReadiness(rawSnapshot)` strictly in read-only mode.
- **Deterministic Snapshot Signature:** Computes a SHA-256 signature (`computeSnapshotSignature`) over the context scope key, student roster, assessment definitions, ledger records, finalization flags, and filter mode (`all_students` | `finalized_only`).
- **Pre-Build & Mid-Export Verification:** `verifyExportSnapshotUnchanged(exportSnapshot)` re-loads the persisted snapshot and compares both `contextScopeKey` and `snapshotSignature` right before serialization and again immediately after byte generation. If underlying grades, assessments, or finalization status changed mid-export, the export fails safely with `EXPORT_SNAPSHOT_STALE`.
- **Single-Snapshot Multi-Format Consistency:** Passing an immutable `GradeRecapExportSnapshot` into `generateRekapNilaiExcelBytes`, `generateRekapNilaiClassPdfBytes`, and `generateRekapNilaiDetailedPdfBytes` guarantees identical numbers, decimals, KKTP labels, finalization statuses, banners, and diagnostics across both formats.

---

## 3. Excel Workbook Specification (`.xlsx`)

`buildRekapNilaiExcelSpec(exportSnapshot)` constructs a 6-sheet OpenXML workbook using `src/utils/xlsxWorkbookCodec.ts` (extended with report cell styles `10..15` while leaving RN-04 import styles `0..9` untouched):

| Sheet # | Name (`REKAP_EXCEL_SHEET_NAMES`) | Purpose & Layout | Freeze / Filter / Print |
| :--- | :--- | :--- | :--- |
| 1 | `Ringkasan` | Title, status banner, school identity, teacher/NIP, academic context, class readiness counts, RN-02 descriptive stats, and critical warnings | Portrait, fit 1x1 page |
| 2 | `Rekap Siswa` | `No`, `Nama Siswa`, `NIS`, `NISN`, `Nilai Akhir Mapel`, `Predikat KKTP`, `Status Perhitungan`, `Status Finalisasi`, `Status Kelengkapan` | Freeze row 4, AutoFilter `A4:I{N}`, Landscape fit-width |
| 3 | `Rincian Penilaian` | `Nama Siswa`, `NIS`, `Judul Penilaian`, `Tanggal`, `Sumber Nilai`, `Skor Asli`, `Skor Maksimal`, `Skor Ternormalisasi (0-100)`, `Bobot Terpakai`, `Status Nilai`, `Keterkaitan TP`, `Status Inklusi Perhitungan`, `Alasan / Catatan Reassessment` | Freeze row 4, AutoFilter `A4:M{N}`, Landscape fit-width |
| 4 | `Capaian TP` | `Nama Siswa`, `NIS`, `Kode TP`, `Deskripsi TP`, `Jumlah Bukti`, `Skor Capaian TP`, `Referensi KKTP`, `Klasifikasi Capaian`, `Kelengkapan Bukti`, `Diagnostik Relevan` | Freeze row 4, AutoFilter `A4:J{N}`, Landscape fit-width |
| 5 | `Kelengkapan` | `Nama Siswa`, `NIS`, `Status Kelengkapan`, `Status Finalisasi`, `Jumlah Pemblokir`, `Jumlah Peringatan`, `Penilaian Belum Terisi / Tertunda`, `TP Belum Punya Bukti`, `Penjelasan / Status Audit` | Freeze row 4, AutoFilter `A4:I{N}`, Landscape fit-width |
| 6 | `Metadata` | Non-sensitive keys (`format_version`, `application`, `generated_at`, `school_name`, `academic_year`, `semester`, `subject`, `class_rombel`, `dataset_context`, `export_filter_mode`, `exported_student_count`, `calculation_policy_version`, `finalization_policy_version`, `finalization_state_summary`, `simulation_flag`, `snapshot_signature`) | Freeze row 1, Portrait fit 1x1 page |

Additional Excel formatting guarantees:
- **Zero vs Blank Separation:** Valid numeric `0` is written as numeric `0` (`numberDecimal`/`numberInteger`), whereas `null`/missing/absent/exempt/`not_assessed` scores remain genuinely empty cells (`editableNumber` blank, never converted to `0`).
- **Leading-Zero Identifier Preservation:** `NIS` and `NISN` use `forceText: true` (`identityText` `@` format) so `'0045'` and `'0011223301'` are never coerced to integers.
- **No Unescaped XML or Formula Injection:** All text cells are emitted as shared strings or XML-escaped literal text, with zero `<f>` formula nodes in worksheet XML.

---

## 4. PDF Report Specification (`.pdf`)

Because no external PDF dependency exists in `package.json` and adding dependencies is prohibited, RN-06 implements a pure-TypeScript ISO 32000-1 / PDF 1.4 vector generator in `src/utils/pdfDocumentCodec.ts`:

- **Searchable Vector PDF Text:** Uses standard built-in TypeScript-free PDF fonts (`Helvetica`, `Helvetica-Bold`, `Helvetica-Oblique`) with WinAnsi encoding and ASCII octal escaping (`\ooo`) for pure 7-bit ASCII streams — zero DOM `canvas` screenshots or rasterized images.
- **Two Dedicated Report Layouts (`src/utils/gradeRecapPdfExport.ts`):**
  1. `generateRekapNilaiClassPdfBytes` (`Rekap_Nilai_Kelas_<Subject>_<Rombel>.pdf`): A4 Portrait (`595.28 x 841.89` pt) with official header, metadata grid, status banner, readiness metric strip, consolidated student table, and warning bullets.
  2. `generateRekapNilaiDetailedPdfBytes` (`Rekap_Nilai_Terperinci_<Subject>_<Rombel>.pdf`): A4 Landscape (`841.89 x 595.28` pt) containing:
     - Section `1. Ringkasan Nilai Akhir Mata Pelajaran per Siswa`
     - Section `2. Rincian Penilaian Terkelompok per Siswa`
     - Section `3. Capaian Tujuan Pembelajaran (TP) Independen`
     - Section `4. Informasi Kelengkapan & Tinjauan Finalisasi (RN-05)`
- **Automatic Text Wrapping, Page Breaks, Repeated Headers & Footers:** `PdfDocumentBuilder.drawTable(...)` wraps cell text to column widths, breaks cleanly across pages with `repeatHeaderOnPageBreak: true`, and appends footers (`<Subject> · <Rombel> · <Semester> · <Year> · <School> · <Timestamp>` and `Halaman X dari Y`) to every page.
- **Structural Self-Verifier (`inspectGeneratedPdfBytes`):** Validates `%PDF-1.4` header, `xref` byte offsets, `%%EOF` trailer, page `MediaBox` dimensions, out-of-bounds `Tm` text coordinates, and searchable extracted `Tj` text streams.

---

## 5. Finalization & Simulation Status Handling

Both formats and `RekapExportMenu` classify document status consistently from RN-05 state:

- **`all_final`:** `FINAL — SELURUH SISWA TELAH DIFINALISASI` (when all active students in context are finalized).
- **`all_final` (filtered mixed class):** `FINAL (TERFILTER — HANYA SISWA FINAL)` when `filterMode === 'finalized_only'` excludes draft students on a mixed class.
- **`mixed`:** `STATUS CAMPURAN (FINAL & DRAF) — SEBAGIAN SISWA BELUM DIFINALISASI` with explicit final/draft counts.
- **`all_draft`:** `DRAF — BELUM DIFINALISASI`.
- **`simulated`:** Simulation classes are cleanly exportable with prominent warning banner `DATA SIMULASI — BUKAN DATA AKADEMIK RESMI`, `finalScore: null` (`—` in PDF / blank in Excel), and status `SIMULASI` (while real empty classes fail with `EXPORT_NO_DATA`).
- **Reopen Traceability:** Previously finalized students reopened via RN-05 display `Pernah difinalisasi (dibuka kembali)` alongside `DRAF`.

---

## 6. Multi-Source, Reassessment, Multi-TP & Legacy Deduplication Fidelity

- **Multi-Source Preservation:** `Rincian Penilaian` and PDF Section 2 reflect `internal_auto`, `manual`, and `excel_import` labels from RN-02 / RN-03 without flattening provenance.
- **Reassessment Lineage:** When RN-02 selects a reassessment attempt, both the superseded initial attempt (`Digantikan oleh Reassessment`) and the selected active attempt appear cleanly with exact original vs normalized `(0-100)` scores.
- **Non-Duplication on Multi-TP Assessments:** Subject breakdown emits strictly one row per assessment (listing linked TP codes such as `TP 1, TP 2`) while `Capaian TP` and PDF Section 3 evaluate each TP independently from RN-02 `tpAchievementEngine` and leave un-evidenced TPs blank (`Belum Ada Bukti`) rather than substituting subject averages.
- **Non-Contributing & Legacy Deduplication:** Assessments with `contributesToFinalGrade === false` display `Khusus Capaian TP (Tidak Masuk Nilai Akhir)`, and superseded legacy summary rows remain excluded from double-counting.

---

## 7. UI Export Controls & Workflow (`RekapExportMenu`)

- Integrated `RekapExportMenu` into the header action bar of `src/components/rekap/RekapNilaiPage.tsx` with `filterResetKey={snapshot.academicContext.scopeKey}`.
- Provides:
  - Trigger button `Ekspor` (automatically disabled when no exportable students exist in context).
  - Status preview banner (`FINAL`, `STATUS CAMPURAN`, `DRAF — BELUM DIFINALISASI`, `DATA SIMULASI — BUKAN DATA AKADEMIK RESMI`, or `BELUM ADA DATA SISWA`).
  - Scope toggle: `Semua Siswa (N)` vs `Hanya Siswa Final (M)` (disabled on simulation datasets).
  - Format buttons: `Unduh Excel (.xlsx)`, `Unduh PDF Rekap Kelas`, `Unduh PDF Rekap Terperinci`.
  - Loading state (`Menyiapkan dokumen...`), inline `role="alert"` error panel, and `onToast(...)` success confirmation only when `result.ok === true`.

---

## 8. Security, Authorization, License Gate & Privacy Protections

- **License Gating:** `downloadRekapNilaiExcel`, `downloadRekapNilaiClassPdf`, and `downloadRekapNilaiDetailedPdf` default `requireActiveLicense` to `true`, enforcing `requireActiveLicenseForAction(...)` from `licenseManager.ts` (triggering `EXPORT_UNAUTHORIZED` and blocking `saveAs` when unlicensed).
- **Actor & Tenant Authorization:** `prepareGradeRecapExportSnapshot` rejects unauthorized roles (`student`, `guest`), empty actor names, and mismatched `authorizedSchoolId` or `profile.schoolId` with `EXPORT_UNAUTHORIZED`.
- **Non-Sensitive Metadata Guarantee:** Excel `Metadata` and PDF footers omit raw `localStorage` keys, Redis keys, API tokens, license keys, and unrelated tenant/semester data.
- **Sanitized Filenames & Safe Content:** `buildClassPdfFilename` / `buildDetailedPdfFilename` strip unsafe path characters via `sanitizeExportFilenameSegment`, and XML/PDF encoders treat formula-like strings (`=CMD(...)`) and markup literally.

---

## 9. Performance, Memory & Concurrency / Staleness Safeguards

- `MAX_EXCEL_EXPORT_TOTAL_CELLS = 250_000` guards browser memory usage (`EXPORT_MEMORY_LIMIT`).
- `MAX_PDF_BYTES = 10 * 1024 * 1024` guards vector PDF serialization bounds (`EXPORT_MEMORY_LIMIT`).
- Context switching passes `expectedContextScopeKey={snapshot.academicContext.scopeKey}` and mid-flight snapshot verification throws `EXPORT_SNAPSHOT_STALE` instead of generating mixed-context or outdated files.
- Verified in scale tests: 45 students x 12 assessments (540 detail rows) exported and round-tripped in 499 ms for Excel, and 45 students paginated smoothly into multi-page Portrait and Landscape PDFs.

---

## 10. Read-Only & Storage / Cloud Sync Non-Mutation Guarantees

Export functions never write to `localStorage`, never append to `GradeRecapLedgerV2.auditTrail`, and never enqueue or trigger `cloudSyncManager.ts` pushes. Verified in unit and UI tests via byte-for-byte `localStorage` snapshot comparisons before and after Excel export, Portrait PDF export, Landscape PDF export, and React UI rendering.

---

## 11. Files Created and Modified

**Modified Existing Files:**
- `src/utils/xlsxWorkbookCodec.ts` — Added report cell styles (`10..15`), freeze panes, auto-filters, and printSetup support.
- `src/components/rekap/RekapNilaiPage.tsx` — Integrated `<RekapExportMenu />` into header toolbar with context reset key.

**Created Files (Production & Tests & Docs):**
- `src/utils/gradeRecapExportSnapshot.ts` — Read-only consolidated snapshot builder, status classifier, staleness checker, and non-sensitive metadata generator.
- `src/utils/gradeRecapExcelExport.ts` — 6-sheet Excel exporter and browser download helper.
- `src/utils/pdfDocumentCodec.ts` — Pure-TypeScript vector PDF 1.4 generator and `inspectGeneratedPdfBytes` structural verifier.
- `src/utils/gradeRecapPdfExport.ts` — Dual vector PDF generators (`Rekap Kelas` Portrait and `Rekap Terperinci` Landscape) and download helpers.
- `src/components/rekap/RekapExportMenu.tsx` — Export dropdown panel UI component.
- `src/utils/__tests__/taskRN06ExcelExport.test.ts` — 5 end-to-end Excel export, fidelity, scale, security, and read-only tests.
- `src/utils/__tests__/taskRN06PDFExport.test.ts` — 3 vector PDF, pagination, Excel/PDF parity, staleness, and license tests.
- `src/components/__tests__/taskRN06ExportUI.test.tsx` — 2 SSR UI tests covering trigger, open menu states, filters, simulation, and read-only safety.
- `docs/research/REKAP_NILAI_RN-06_EXCEL_PDF_EXPORT.md` — This verification and architecture report.

---

## 12. Test Coverage & Verification Results

All 5 full verification gates below were executed **after the final code/test edit**:

| Gate Command | Result | Exact Observed Outcome |
| :--- | :--- | :--- |
| `npx vitest run --maxWorkers=2` | **PASS** | 66/66 test files passed, 533/533 tests passed in 86.93s (includes all 3 RN-06 test files: `taskRN06ExcelExport.test.ts`, `taskRN06PDFExport.test.ts`, `taskRN06ExportUI.test.tsx`) |
| `npm test` (`node --test tests/productionReadiness.test.mjs`) | **PASS** | 30/30 production readiness checks passed, 0 failed (`4306.25ms`) |
| `npm run build` (`tsc -b && vite build`) | **PASS** | 0 TypeScript errors, 2527 modules transformed, built in 1.82s |
| `npm run lint` (`oxlint`) | **PASS** | 0 warnings and 0 errors across 251 files (`533ms`, 114 rules) |
| `npm audit --omit=dev` | **PASS** | `found 0 vulnerabilities` |

---

## 13. Regression & Compatibility Verification

Zero regressions across all 66 Vitest files (`533/533` tests passing after the final edit), including:
- RN-01B (`taskRN01BFixIntegrity.test.ts`, `taskRN01BGradeFoundation.test.ts` — ledger integrity & finalization guard intact)
- RN-02 (`taskRN02GradeCalculation.test.ts`, `taskRN02TPAchievement.test.ts`)
- RN-03 (`taskRN03GradeRecapService.test.ts`, `taskRN03RekapNilaiUI.test.tsx`)
- RN-04 (`taskRN04ExcelImport.test.ts`, `taskRN04ExcelImportUI.test.tsx`)
- RN-05 (`taskRN05FinalizationService.test.ts`, `taskRN05FinalizationUI.test.tsx`)
- Legacy Academic Records & Cloud Sync (`task6AcademicRecordsIntegrity.test.ts`, `task11_1CoreRemedialTrackingAndReassessment.test.ts`, `task6_2CloudSyncReliability.test.ts`, `task6_3CloudSyncSecurityAndConcurrency.test.ts`, `task12_4_6CloudSyncPayloadReliability.test.ts`)

---

## 14. Known Limitations & Operational Notes

1. **PDF Font Encoding (WinAnsi):** Standard built-in Helvetica WinAnsi encoding covers Indonesian Latin characters, punctuation, en-dash/em-dash (`—`), and middot (`·`) cleanly; non-WinAnsi Unicode glyphs (e.g., emojis or CJK characters) outside WinAnsi are deterministically transliterated or substituted (`?`) in PDF streams while preserved verbatim in UTF-8 Excel workbooks.
2. **Client-Side Workbook Memory Ceiling:** Very large exports are capped at `250,000` Excel cells (`EXPORT_MEMORY_LIMIT`) and `10 MB` PDF streams to prevent browser tab OOM conditions.
3. **Simulated Dataset Semantics:** Exporting simulated demo rosters is permitted explicitly with mandatory warning banners and blank official grades (`finalScore: null`) so demonstration classrooms can preview report output without ever misrepresenting sample rows as official grades.

---

## 15. Final Verdict

**COMPLETE** — All RN-06 functional, data-integrity, Excel round-trip, vector PDF layout, UI integration, authorization/license, non-mutation, zero-dependency, build/lint, and regression gates have passed with zero failures and zero warnings.
