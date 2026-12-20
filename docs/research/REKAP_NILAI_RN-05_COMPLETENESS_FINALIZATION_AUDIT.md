# TASK RN-05 — Grade Completeness, Finalization, Lock/Reopen & Audit Trail Architecture Report

**Tanggal:** 2026-11-27  
**Branch / HEAD Baseline:** `staging` (`9e4ae0e9acb5f0fe1b962498eba6643ad8697a5d`)  
**Kebijakan Versi:** `rn05_student_finalization_v1`  
**Final Verdict:** `COMPLETE` (Siap lanjut ke **RN-06**)

---

## 1. Existing Finalization Architecture

Sebelum RN-05, AsesMerdeka telah memiliki pondasi otoritatif perlindungan finalisasi berorientasi siswa pada penyimpanan `KelasHarianData.daftarNilai`:
- **Status otoritatif tunggal:** `NilaiSiswaItem.statusRapor === 'final'` dan `NilaiSiswaItem.finalizedAt` (`src/types/kelasHarian.ts`).
- **Domain guard (`src/utils/gradeFinalizationGuard.ts`):**
  - `isNilaiItemFinalized(item)`
  - `checkScoreMutationAllowed(item, action, options)` & `assertScoreMutationAllowed(...)` & `FinalizedScoreLockedError` (`FINALIZED_SCORE_LOCKED`)
  - `detectFinalizedScoreTampering(persisted, next)` (dijalankan otomatis pada setiap pemanggilan `saveKelasHarianData` sehingga mutasi skor, predikat, deskripsi, catatan guru, atau penghapusan bukti/siswa Final langsung melempar `FinalizedScoreLockedError`).
- **Fungsi domain resmi (`src/utils/kelasHarianStorage.ts`):**
  - `finalizeERaporStudent(...)` — mengunci `NilaiSiswaItem` dengan `statusRapor: 'final'` dan `finalizedAt`.
  - `reopenFinalizedERaporStudent(...)` — mengembalikan `statusRapor` dari `'final'` ke `'draf'` atau `'belum_lengkap'` serta menghapus `finalizedAt` tanpa menghapus skor maupun riwayat remedial/reassessment.
- **Ledger Audit (`src/types/gradeRecapLedger.ts`, `src/utils/gradeRecapLedger.ts`):**
  - `GradeRecapLedgerV2.auditTrail` (`MAX_LEDGER_AUDIT_EVENTS = 300`) menyimpan jejak append-only untuk mutasi record, impor batch, serta blokir mutasi (`mutation_blocked_finalized`).

### Celah Integrasi yang Diselesaikan di RN-05
1. `finalizeERaporStudent` sebelumnya hanya membaca kelengkapan field legacy (`nilaiFormatif`, `nilaiSTS`, `nilaiSAS`, `nilaiPraktik`, dan `deskripsiRapor >= 15 karakter`) sehingga siswa yang nilainya dikonsolidasi dari asesmen manual/impor Excel di `GradeRecapLedgerV2` ditolak meski valid menurut RN-02.
2. `normalizeStoredKelasHarian` di `getKelasHarianData` sebelumnya menurunkan kembali `statusRapor === 'final'` menjadi `'belum_lengkap'` saat dimuat ulang jika `statusNilai` legacy tidak `'lengkap'`. Hal ini diperbaiki dengan mempertahankan status Final terverifikasi ketika `statusRapor === 'final' && finalizedAt && Number.isFinite(nilaiAkhir)`.
3. RN-05 mengintegrasikan **seluruh** finalisasi & pembukaan kembali melalui fungsi domain resmi `finalizeERaporStudent` (dengan parameter opsional terverifikasi `consolidatedGradeRecap`) dan `reopenFinalizedERaporStudent` tanpa menciptakan sistem kunci kedua yang terpisah.

---

## 2. Completeness Calculation Rules

Evaluasi kelengkapan dijalankan secara read-only di `src/utils/gradeFinalizationService.ts` (`evaluateStudentCompleteness` dan `evaluateClassCompletenessAndReadiness`) berbasis hasil otoritatif RN-02 (`calculateStudentSubjectGrade`, `calculateStudentTPAchievement`, `loadRekapNilaiContextSnapshot`):
- **Tidak ada persentase kelengkapan palsu (zero fake percentage):** Status dihitung dari kelengkapan nyata asesmen relevan, status skor eksplisit, diagnostik RN-02, dan bukti TP.
- **Asesmen relevan (`getRelevantAssessments`):** Mencakup asesmen non-arsip (`!archived`) dari sumber `manual_defined` dan `excel_column`, serta `legacy_projected` hanya bila terdapat minimal 1 record nyata pada kelas tersebut (sehingga slot Sumatif legacy yang memang kosong tidak salah menandai siswa manual sebagai belum lengkap).
- **Skor `0` sah vs nilai kosong:** `subjectFinalScore === 0` diakui sebagai bukti nilai sah dan **tidak pernah** disamakan dengan `belum_ada_data` maupun `MISSING_SCORE`.
- **4 Status Tingkat Siswa:**
  1. **`Final` (`final`)**: `isNilaiItemFinalized(nilaiRow)` bernilai `true`.
  2. **`Belum ada data` (`belum_ada_data`)**: Belum final, `finalScore === null`, dan satu-satunya pemblokir hanyalah `NO_ELIGIBLE_SUBJECT_EVIDENCE` (tidak ada skor invalid/konflik).
  3. **`Belum lengkap` (`belum_lengkap`)**: Belum final dan terdapat pemblokir integritas **atau** masih ada asesmen berkontribusi Nilai Akhir yang belum terisi / berstatus `absent` / `not_assessed`.
  4. **`Siap diperiksa` (`siap_diperiksa`)**: Belum final, lolos seluruh pemeriksaan pemblokir, dan seluruh asesmen relevan yang berkontribusi memiliki catatan.
- **Status Tingkat Konteks Kelas (`ClassContextCompletenessStatus`):** Sepenuhnya diturunkan (derived) dari himpunan status masing-masing siswa: `simulasi` -> `belum_ada_data` -> `semua_final` -> `sebagian_final` -> `belum_lengkap` -> `siap_diperiksa`. Data satu siswa yang belum lengkap tidak pernah menghapus status `Final` siswa lain yang sudah sah.
- **Isolasi arsip & lintas konteks:** Siswa `archivedSiswa` (`pindah_rombel` / `keluar`) dikecualikan dari daftar finalisasi aktif dengan riwayat tetap aman; record dari `contextScopeKey` berbeda ditandai sebagai `INVALID_ACADEMIC_CONTEXT`.

---

## 3. Blocking Issues and Warning Policy

Pemisahan tegas antara **Masalah Pemblokir (Blocking Issues)** dan **Peringatan Tinjauan (Review Warnings)** ditegakkan pada domain service (`evaluateStudentCompleteness`) maupun UI:

### A. Masalah Pemblokir (Mencegah Finalisasi — `canFinalize: false`)
- `SIMULATED_DATA_BLOCKED`: Dataset simulasi contoh (`simulation_demo`).
- `NEGATIVE_SCORE` / `SCORE_ABOVE_MAX` / `INVALID_SCORE`: Skor negatif (`< 0`), melebihi `maxScore`, `NaN`, atau `maxScore <= 0`.
- `UNKNOWN_STUDENT_ID`: ID siswa tidak dikenal pada roster aktif (atau record yatim).
- `INVALID_ACADEMIC_CONTEXT`: Record lintas kelas/semester/mapel (`contextScopeKey` tidak cocok).
- `BROKEN_TP_RELATIONSHIP`: Referensi TP tidak dikenal pada katalog TP aktif, atau reassessment kehilangan tautan `originalRecordId`.
- `DUPLICATE_LOGICAL_RECORD`: Duplikasi catatan logis untuk slot `(siswaId, assessmentId, attemptId, sourceType)`.
- `UNRESOLVED_SOURCE_CONFLICT` & `PROTECTED_AUTO_CONFLICT`: Konflik `manual` vs `excel_import` atau upaya menimpa `internal_auto` pada slot yang sama.
- `INVALID_ASSESSMENT_WEIGHT` & `INVALID_ASSESSMENT_DEFINITION`: Bobot `<= 0`/non-berhingga atau definisi asesmen tidak valid.
- `AMBIGUOUS_ASSESSMENT_COMPONENTS`: Diagnostik RN-02 tentang agregasi komponen asesmen yang ambigu.
- `INCOMPLETE_IMPORT_OPERATION`: Terdapat batch impor Excel berstatus belum selesai (`status` non-terminal).
- `CALCULATION_FATAL_ERROR`: Mesin kalkulasi RN-02 melaporkan `invalid_data` / `invalid_configuration` / `invalid_context`.
- `NO_ELIGIBLE_SUBJECT_EVIDENCE`: Belum ada satu pun skor asesmen yang memenuhi syarat untuk menghitung Nilai Akhir Mapel.

### B. Peringatan Tinjauan (Wajib Penjelasan Implikasi & Konfirmasi Eksplisit Guru)
- `LEGACY_SUMMARY_FALLBACK` & `LIMITED_HISTORICAL_GRANULARITY`: Perhitungan masih menggunakan skor ringkasan Buku Nilai (tanpa rincian aktivitas sub-TP).
- `DEFAULT_WEIGHT_APPLIED`: Pembobotan campuran menerapkan bobot relatif default `1` pada sebagian asesmen.
- `INSUFFICIENT_TP_EVIDENCE`: Terdapat TP pada konteks aktif yang belum memiliki bukti asesmen cukup (nilai mapel tidak mensubstitusi TP kosong).
- `EXPLICIT_ABSENT`: Catatan berstatus `Tidak Mengikuti` (dikecualikan dari rata-rata, bukan nilai `0`).
- `EXPLICIT_EXEMPT`: Catatan berstatus `Dikecualikan` secara resmi.
- `EXPLICIT_NOT_ASSESSED`: Catatan berstatus eksplisit `Belum Dinilai`.
- `MISSING_ASSESSMENT_SCORE` & `REQUIRED_STATUS_INDETERMINATE`: Penilaian berkontribusi (`contributesToFinalGrade !== false`) yang belum terisi tetap mempertahankan status **`Belum lengkap`**. Karena `GradeAssessmentDefinition` tidak memiliki flag wajib-vs-opsional terpisah di skema data, ketidakpastian ini dilaporkan secara jujur kepada guru dan hanya dapat difinalisasi bila guru menyetujui seluruh peringatan secara eksplisit.

---

## 4. Student-Level Finalization Workflow

`finalizeStudentGradeRecap` menjalankan **12 langkah verifikasi otoritatif** sebelum mengunci siswa:
1. Validasi otorisasi aktor (`validateActorAuthorization` — menolak peran `readonly`, `student`, `guest`, dan nama aktor kosong -> `UNAUTHORIZED_ACTOR`).
2. Verifikasi kecocokan `expectedContextScopeKey` (`ACADEMIC_CONTEXT_MISMATCH`).
3. Memuat ulang `RekapNilaiContextSnapshot` langsung dari `localStorage` (`loadRekapNilaiContextSnapshot`) dan menjalankan perhitungan RN-02 ulang (tidak pernah mempercayai state memori/UI mentah).
4. Menolak dataset simulasi (`SIMULATED_DATA_BLOCKED`).
5. Memverifikasi identitas siswa pada roster aktif (`UNKNOWN_STUDENT_ID`).
6. Memeriksa idempoten duplikasi: jika sudah `statusRapor === 'final'`, mengembalikan penolakan idempoten bersih (`ALREADY_FINALIZED`, tanpa menambah event ganda).
7. Menghitung pratinjau + readiness + deterministic fingerprint terbaru.
8. Memeriksa staleness/konkurensi terhadap `expectedFingerprint`, `expectedPersistedLedgerUpdatedAt`, dan `expectedPersistedHarianSignature` -> `STALE_PREVIEW`.
9. Menolak jika `blockers.length > 0` -> `FINALIZATION_BLOCKED` (dengan dukungan pencatatan `finalization_blocked`).
10. Memeriksa persetujuan eksplisit seluruh kode peringatan (`acknowledgedWarningCodes`) jika ada `warnings` -> `WARNING_ACKNOWLEDGMENT_REQUIRED`.
11. Memanggil fungsi domain resmi `finalizeERaporStudent(..., { consolidatedGradeRecap: { finalScore, predikatKKTP, finalizedAt } })`.
12. Menulis `GradeRecapLedgerV2` (beserta event audit `student_finalized`) + `KelasHarianData` menggunakan strategi **Kompensasi Rollback Dua Kunci (`persistCrossKeyTransaction`)**:
    - Menyimpan snapshot mentah `asesmerdeka_rekap_ledger_v2__...` sebelum penulisan.
    - Menulis ledger (`saveGradeRecapLedger`). Jika gagal (`STORAGE_QUOTA_EXCEEDED` / batas ukuran), batal tanpa menulis `KelasHarianData`.
    - Menulis `KelasHarianData` (`saveKelasHarianData` dengan `throwOnStorageError: true`). Jika gagal (`QuotaExceededError` atau `FinalizedScoreLockedError`), **segera melakukan rollback key ledger** ke nilai sebelumnya sehingga nol perubahan parsial tersisa.
    - Hanya setelah kedua penyimpanan terkonfirmasi berhasil: memancarkan event `asesmerdeka:workspace-draft-saved`, memicu `pushWorkspaceToCloud`, dan menampilkan sukses ke UI.

---

## 5. Finalization Snapshot / Fingerprint

`computeStudentFinalizationFingerprint` menghasilkan identitas deterministik berformat `fp_v1_<32_hex_sha256>` menggunakan pure-TypeScript FIPS 180-4 `sha256Hex` (dari `gradeExcelImportService.ts`) atas JSON kanonik:
- `policyVersion` (`rn05_student_finalization_v1`), `siswaId`, metadata konteks akademik (tanpa timestamp).
- Kebijakan `bobotNilai` dan katalog `tpList` terurut (`id`, `kode`, `kktpMinTuntas`).
- Definisi asesmen relevan terurut (`id`, `title`, `category`, `defaultMaxScore`, `weight`, `contributesToFinalGrade`, `tpIds` terurut, `originType`, `archived`).
- Seluruh record skor/bukti milik siswa terurut (`id`, `assessmentId`, `attemptId`, `attemptRole`, `attemptNumber`, `originalRecordId`, `evidenceId`, `recordGranularity`, `scoreStatus`, `rawScore`, `maxScore`, `tpIds` terurut, `sourceType`, `sourceModule`, `sourceRecordId`, `notes`).
- Hasil akhir RN-02 `subjectGrade` dan ringkasan `tpResults` terurut.
- **Timestamp volatil dikecualikan** (`createdAt`, `updatedAt`, `syncedAt`, `lastLegacySyncAt`, `importedAt`, `verifiedActualAt`) sehingga fingerprint tetap identik selama data substantif akademik tidak berubah, dan langsung berubah bila skor, bobot, atau definisi asesmen berubah. Tidak ada duplikasi tabel skor mentah ataupun file `.xlsx` ke dalam snapshot audit.

---

## 6. Lock Protection

Setelah `statusRapor === 'final'` tersimpan:
1. **Input/Edit/Hapus Skor Manual (`saveManualScoreBatch`, `deleteManualScoreRecord`):** Ditolak oleh `upsertGradeRecapRecord` / `deleteGradeRecapRecord` via `checkScoreMutationAllowed` (`FINALIZED_SCORE_LOCKED`).
2. **Edit & Hapus Definisi Penilaian (`saveManualAssessmentDefinition`, `deleteManualAssessmentDefinition`):** Ditolak (`FINALIZED_SCORE_LOCKED`) apabila penilaian sasaran memiliki catatan (`manual`, `excel_import`, maupun `internal_auto`) milik siswa yang berstatus `Final`.
3. **Impor Excel RN-04 (`parseAndValidateExcelGradeWorkbook`, `commitExcelGradeImportBatch`):** Ditolak pada tingkat pratinjau maupun commit dengan `FINALIZED_SCORE_LOCKED`.
4. **Mutasi Domain Langsung (`saveKelasHarianData`):** `detectFinalizedScoreTampering` memblokir pengubahan nilai formatif, STS, SAS, praktik, predikat, deskripsi, catatan guru, penghapusan siswa, atau pengubahan bukti awal dengan melempar `FinalizedScoreLockedError`.
5. **Akses Baca (Read-Only):** `RekapNilaiPage`, `RekapSiswaTab`, `CapaianTPTab`, `KelengkapanTab`, `StudentCalculationBreakdownModal`, dan `StudentFinalizationModal` (mode pratinjau & riwayat) tetap terbuka untuk dibaca.

---

## 7. Reopening Rules

`reopenStudentGradeRecap` dan dialog `Buka Kembali Finalisasi` di `StudentFinalizationModal.tsx`:
- Wajib dilakukan oleh aktor berwenang (`UNAUTHORIZED_ACTOR` jika `readonly`/`student`/`guest`/kosong).
- Wajib mengisi alasan yang jelas minimal 3 karakter non-spasi (`REOPEN_REASON_REQUIRED`).
- Hanya berlaku pada siswa yang saat ini berstatus `Final` (`NOT_FINALIZED` bila tidak).
- Memanggil fungsi resmi `reopenFinalizedERaporStudent(..., { requireFinalized: true, reason, preserveStatusAsDraftWhenConsolidated: true })`.
- Mengembalikan `statusRapor` keluar dari `'final'` dan mengosongkan `finalizedAt` **sambil tetap menjaga utuh** seluruh skor asesmen, riwayat remedial/reassessment, dan seluruh event audit finalisasi sebelumnya.
- Menambahkan event baru `student_reopened` yang mereferensikan `previousFinalizationEventId`, alasan pembukaan kembali, pelaku, timestamp, serta fingerprint terakhir.
- Setelah dibuka kembali, guru dapat mengedit skor dan melakukan finalisasi ulang (yang menciptakan event `student_finalized` baru yang dapat dilacak terpisah).

---

## 8. Audit Trail Architecture

Kontrak `GradeLedgerAuditEvent` pada `GradeRecapLedgerV2.auditTrail` diperluas secara backward-compatible:
- Action baru: `'student_finalized' | 'student_reopened' | 'finalization_blocked'` (melengkapi `'mutation_blocked_finalized'`, dll.).
- Metadata ringan opsional: `contextScopeKey`, `finalizationFingerprint`, `previousFinalizationEventId`, `reason`, `policyVersion`, `subjectFinalScore`, `predikatKKTP`, `tpSummary`, `acknowledgedWarnings`, `blockingCodes`.
- Disimpan melalui `appendGradeLedgerAuditEvent` yang menjaga urutan append-only dan menghormati batas `MAX_LEDGER_AUDIT_EVENTS = 300` tanpa menyimpan duplikasi workbook/biner ataupun data sensitif yang tidak diperlukan.
- Tampilan riwayat per siswa (`Riwayat`) menampilkan kronologi terbaru-ke-terlama setiap aksi finalisasi, pembukaan kembali, serta upaya terblokir.

---

## 9. Cloud Synchronization Behavior

Perubahan pada `src/utils/cloudSyncManager.ts` (`analyzeWorkspaceConflict`, `mergeNilaiLists`, `mergeGradeRecapLedgerCollectionThreeWay`, dan `applyConflictChoicesToMergedEntries`):
- Urutan pemrosesan key memprioritaskan `asesmerdeka_custom_tp_v2` lalu seluruh `asesmerdeka_harian_v2__*` sebelum `asesmerdeka_rekap_ledger_v2__*` sehingga status `Final` setiap siswa selalu tersedia sebelum menggabungkan record ledger.
- Fast-path 3-way (`if (stableEqual(lVal, bVal))`) dilewati apabila entri memuat siswa berstatus `Final` yang berisiko tertimpa oleh pembaruan jarak jauh (`bypassFastPathForFinalizedHarian` dan `bypassFastPathForFinalizedLedger`).
- **Pada `KelasHarianData.daftarNilai` (`mergeNilaiLists`):**
  - Finalisasi tunggal satu sisi atau pembukaan kembali bersih tanpa perbedaan skor inti tetap berjalan mulus.
  - Rencana remedial non-destruktif (`riwayatRemedial`) dan entri `reassessment` pada `buktiAsesmenSubTP` tetap ter-merge bersih lintas perangkat tanpa konflik semu (konsisten dengan `gradeFinalizationGuard.ts`).
  - Pembaruan skor/deskripsi/bukti-awal jarak jauh (atau klien stale) yang berbenturan dengan siswa `Final` **selalu ditolak penimpaan otomatisnya**, baris `Final` dipertahankan, dan `CloudConflictItem` terstruktur (`id: *::finalized_protection`, locator `'harian_nilai_row'`) dilaporkan.
- **Pada `GradeRecapLedgerV2` (`mergeGradeRecapLedgerCollectionThreeWay`):**
  - Penambahan/pengubahan/penghapusan `records` (selain `reassessment` baru murni) maupun pengubahan `assessments` yang memengaruhi siswa berstatus `Final` dilindungi dari penimpaan otomatis dan memunculkan konflik terstruktur (`*::finalized_protection`), sedangkan `auditTrail` tetap digabung append-only oleh `mergeGradeLedgerAuditTrailsThreeWay` berdasar `id`.

---

## 10. Backup / Restore Behavior

- Key `asesmerdeka_harian_v2__` dan `asesmerdeka_rekap_ledger_v2__` sudah tercakup penuh dalam `V2_BACKUP_STORAGE_PREFIXES` (`src/utils/storageIdentity.ts`).
- `exportBackupDataJson()` dan `importBackupDataJson()` di `src/utils/schoolProfileStorage.ts` melakukan round-trip penuh terhadap `statusRapor: 'final'`, `finalizedAt`, `nilaiAkhir`, `predikatKKTP`, `records`, dan seluruh `auditTrail` (`student_finalized`, `student_reopened`, `finalization_blocked`).
- Berkat perbaikan `normalizeStoredKelasHarian` di `src/utils/kelasHarianStorage.ts`, pemulihan backup untuk kelas konsolidasi Rekap Nilai tidak kehilangan status `Final` ketika aplikasi memuat ulang data.

---

## 11. Files Created and Modified (Batas RN-05)

### Berkas Baru (Created)
- `src/utils/gradeFinalizationService.ts`
- `src/components/rekap/StudentFinalizationModal.tsx`
- `src/utils/__tests__/taskRN05FinalizationService.test.ts`
- `src/components/__tests__/taskRN05FinalizationUI.test.tsx`
- `docs/research/REKAP_NILAI_RN-05_COMPLETENESS_FINALIZATION_AUDIT.md`

### Berkas Diubah (Modified in RN-05)
- `src/types/gradeRecapLedger.ts` (penambahan action audit RN-05 & field metadata ringan opsional pada `GradeLedgerAuditEvent`)
- `src/utils/gradeRecapLedger.ts` (ekspor helper `appendGradeLedgerAuditEvent`)
- `src/utils/gradeFinalizationGuard.ts` (kode `'NOT_FINALIZED'` dan `'REOPEN_REASON_REQUIRED'` pada `ScoreMutationResult`)
- `src/utils/kelasHarianStorage.ts` (retensi `Final` konsolidasi di `normalizeStoredKelasHarian`, `throwOnStorageError` di `saveKelasHarianData`, opsi `consolidatedGradeRecap` pada `finalizeERaporStudent`, opsi verifikasi alasan/status pada `reopenFinalizedERaporStudent`)
- `src/utils/gradeRecapService.ts` (perluasan proteksi `FINALIZED_SCORE_LOCKED` saat edit/hapus asesmen untuk seluruh sumber record milik siswa `Final`)
- `src/utils/cloudSyncManager.ts` (proteksi 3-way merge siswa `Final` pada `KelasHarianData.daftarNilai` & `GradeRecapLedgerV2`, serta locator `harian_nilai_row`)
- `src/components/rekap/KelengkapanTab.tsx` (upgrade tampilan ringkasan status siswa/konteks, filter status, tabel per siswa, pemblokir yang dapat diklik, implikasi peringatan, serta aksi `Tinjau`, `Finalisasi Nilai`, `Riwayat`, `Buka Kembali Finalisasi`)
- `src/components/rekap/RekapNilaiPage.tsx` (ringkasan status finalisasi konteks kelas berbasis status siswa, listener status sinkronisasi Cloud, orkestrasi `StudentFinalizationModal`)

> **Integritas Rumus Perhitungan:** `computeNilaiAkhir` dan mesin kalkulasi RN-02 (`gradeCalculationEngine.ts` & `tpAchievementEngine.ts`) **tidak diubah sedikit pun**.

---

## 12. Test Results

Seluruh pemeriksaan dijalankan ulang **setelah suntingan kode terakhir**:

| Pemeriksaan | Perintah | Hasil Terobservasi |
| :--- | :--- | :--- |
| **15 Suite Target RN-05 + Regresi (RN-01B..RN-04 + Remedial + Core + Cloud Sync)** | `npx vitest run --maxWorkers=2 ...` (15 berkas target) | **PASS** — **15/15** berkas, **125/125** pengujian lulus (`19.50s`) |
| **Full Vitest (Worker Terbatas)** | `npx vitest run --maxWorkers=2` | **PASS** — **63/63** berkas, **523/523** pengujian lulus (`0` gagal, `0` dilewati, `71.18s`) |
| **Production Readiness Suite** | `npm test` (`node --test tests/productionReadiness.test.mjs`) | **PASS** — **30/30** pengujian lulus (`0` gagal, `0` dilewati, `3631.76ms`) |
| **TypeScript & Vite Build** | `npm run build` (`tsc -b && vite build`) | **PASS** — `0` galat TypeScript, `2522 modules transformed`, selesai dalam `1.57s` (`RekapNilaiPage-X3rj25CW.js` = `348.75 kB`, gzip `82.47 kB`) |
| **Linter** | `npm run lint` (`oxlint`) | **PASS** — **0 warnings and 0 errors** pada `243` berkas (`402ms`) |
| **Dependency Security Audit** | `npm audit --omit=dev` | **PASS** — `found 0 vulnerabilities` |
| **Read-Only Git Safety Audit** | `git branch --show-current`, `git rev-parse HEAD`, `git diff --cached --name-status`, `git status --short -u` | **CLEAN** — `staging` (`9e4ae0e9acb5f0fe1b962498eba6643ad8697a5d`), `0` staged changes, baseline pra-RN-05 (`150` entri) terjaga utuh -> `155` entri (`+5` berkas baru RN-05) |

---

## 13. Known Limitations (Sesuai Ruang Lingkup RN-05)

1. **Transaksi Multi-Key LocalStorage Bersifat Kompensasi (Best-Effort Rollback):** Web Storage (`localStorage`) pada browser tidak menyediakan transaksi ACID lintas dua key (`asesmerdeka_harian_v2__*` dan `asesmerdeka_rekap_ledger_v2__*`). RN-05 menutup risiko penulisan separuh via `persistCrossKeyTransaction` yang menangkap kegagalan tulis fase kedua dan langsung mengembalikan key pertama.
2. **Distingsi Wajib vs Opsional per Asesmen:** Model `GradeAssessmentDefinition` hanya menyimpan `contributesToFinalGrade?: boolean` (bukan flag `isMandatory`). Oleh karena itu, kekosongan skor pada asesmen yang berkontribusi tetap dilaporkan jujur sebagai `Belum lengkap` + peringatan `MISSING_ASSESSMENT_SCORE` & `REQUIRED_STATUS_INDETERMINATE` yang memerlukan konfirmasi guru, bukan diklaim selesai.
3. **Finalisasi Massal & Ekspor PDF Berada di Luar Cakupan RN-05:** Sesuai batas arsitektur, penguncian dilakukan per siswa (`finalizeStudentGradeRecap`), tanpa penguncian massal kelas terpisah maupun ekspor PDF (**RN-06**).
4. **Batas Retensi Audit Ledger:** Mengikuti batas ukuran payload sinkronisasi workspace AsesMerdeka, `auditTrail` per lingkup kelas dibatasi maksimal `MAX_LEDGER_AUDIT_EVENTS = 300` entri terbaru.

---

## 14. Dependencies for RN-06 (PDF & Excel Final Export Readiness)

Fondasi yang kini tersedia untuk **RN-06**:
- `evaluateClassCompletenessAndReadiness(snapshot)` dan `StudentFinalizationReadiness` untuk membedakan secara pasti laporan **Final** (terkunci & ber-fingerprint `fp_v1_...`) vs draf sementara / belum lengkap pada header maupun watermark dokumen cetak.
- `getStudentFinalizationHistory(ledger, siswaId)` untuk menampilkan cap versi/waktu/aktor finalisasi resmi per siswa bila diperlukan pada lampiran cetak.
- `loadRekapNilaiContextSnapshot(profile)` sebagai satu-satunya penyedia data RN-02 yang tetap read-only aman tanpa menduplikasi logika kalkulasi pada komponen ekspor.
