# TASK RN-03 — Rekap Nilai User Interface & Manual Score Entry

**Tanggal:** 2026-11-26  
**Branch / HEAD Baseline:** `staging` (`9e4ae0e9acb5f0fe1b962498eba6643ad8697a5d`)  
**Verdict:** `COMPLETE` (Siap lanjut ke RN-04 — Excel Import Workflow)

---

## 1. Executive Summary

Task **RN-03** mengimplementasikan antarmuka guru (**Rekap Nilai**) serta alur kerja pembuatan penilaian manual dan input skor manual per siswa di AsesMerdeka tanpa menduplikasi rumus perhitungan ataupun membuat penyimpanan nilai kedua.

Seluruh perhitungan **Nilai Akhir Mata Pelajaran** dan **Capaian Tujuan Pembelajaran (TP)** pada UI Rekap Nilai dijalankan langsung melalui mesin otoritatif **RN-02** (`calculateClassSubjectGrades` dan `calculateClassTPAchievements` di atas `GradeRecapLedgerV2`), dengan dukungan penuh terhadap:
- Koeksistensi 3 sumber nilai (`internal_auto`, `manual`, serta tampilan baca untuk `excel_import` / kesiapan RN-04).
- Penilaian manual baru (`manual_defined`) beserta opsi skor maksimal kustom (`> 0`), bobot relatif opsional, multi-TP, tanggal, deskripsi, dan flag `contributesToFinalGrade` (penilaian diagnostik khusus TP vs pembentuk Nilai Akhir).
- Input nilai manual massal berbasis roster secara **atomik (all-or-nothing)** yang membedakan tegas skor numerik sah **`0`**, status **`not_assessed`** (kosong / belum dinilai -> `—`), **`absent`** (`Tidak Mengikuti`), dan **`exempt`** (`Dikecualikan`).
- Proteksi status final (`statusRapor === 'final'`) dan proteksi kepemilikan sumber nilai agar data otomatis modul AsesMerdeka maupun impor Excel tidak pernah tertimpa secara diam-diam oleh editor manual.

---

## 2. Modified & Created Files

### Berkas Baru (Created)
| Berkas | Fungsi Utama |
| :--- | :--- |
| `src/utils/gradeRecapService.ts` | Lapisan layanan Rekap Nilai: penemuan konteks akademik lintas penyimpanan lokal (berdasarkan `schoolId`), snapshot pembacaan aman (read-only), penyusun metrik kelengkapan & ringkasan, CRUD penilaian manual, validasi & penyimpanan batch skor manual atomik, penghapusan skor manual, pratinjau kalkulasi RN-02 langsung, serta formatter diagnostik ramah guru dalam Bahasa Indonesia. |
| `src/components/rekap/RekapNilaiPage.tsx` | Halaman utama Rekap Nilai: pemilih 4 konteks (`Tahun Ajaran`, `Semester`, `Mata Pelajaran`, `Kelas / Rombel`), lencana kesiapan data, guard data simulasi, empty state aman, 5 kartu ringkasan ringkas, bilah kebijakan pembobotan aktif, navigasi 4 sub-tab, listener event sinkronisasi workspace, dan orkestrasi 3 modal. |
| `src/components/rekap/RekapSiswaTab.tsx` | Tab 1 — Matriks rekap nilai per siswa berbasis `siswaId`: pencarian nama/NIS/NISN, mode ringkas, indikator sumber (`Otomatis`, `Manual`, `Impor Excel`), indikator `Terwakili bukti` untuk ringkasan legacy yang sudah digantikan bukti terperinci, skor eksplisit `0` vs `—` kosong, status `Tidak Mengikuti`/`Dikecualikan`/`Belum Dinilai`, lencana `Final · Terkunci`, Nilai Akhir konsolidasi RN-02, dan pemicu modal rincian perhitungan. |
| `src/components/rekap/RincianPenilaianTab.tsx` | Tab 2 — Daftar seluruh penilaian aktif beserta sumber (`Nilai otomatis`, `Input manual`, `Impor Excel`), kategori, tautan TP, tanggal, skor maksimal, bobot, jumlah catatan terisi/kosong/absen/exempt, peringatan sumber campuran, daftar rincian siswa yang dapat diperluas, serta tombol edit/hapus/input skor khusus penilaian `manual_defined` (sedangkan sumber otomatis & Excel berstatus `Read-only`). |
| `src/components/rekap/CapaianTPTab.tsx` | Tab 3 — Ringkasan ketercapaian kelas per TP dan inspeksi per siswa menggunakan `tpAchievements` RN-02: hierarki ambang KKTP (`KKTP khusus TP`, `KKTP kebijakan kelas`, `KKTP profil sekolah`, `Standar 71`), perbandingan `Awal` vs `Reassessment`, dan pemisahan ketat agar TP kosong tidak pernah disubstitusi rata-rata mapel/STS/SAS. |
| `src/components/rekap/KelengkapanTab.tsx` | Tab 4 — Ringkasan pemeriksaan kelengkapan bacaan awal per siswa maupun per penilaian (8 kategori chip masalah), tanpa mekanisme penguncian massal RN-05, disertai tautan cepat ke rincian nilai siswa, capaian TP, atau penilaian terkait. |
| `src/components/rekap/ManualAssessmentModal.tsx` | Modal Tambah & Ubah Penilaian Manual (`manual_defined`): judul, kategori, tanggal, skor maksimal kustom, bobot relatif opsional, pemilihan multi-TP, opsi `contributesToFinalGrade`, deskripsi, peringatan bobot campuran real-time, serta aksi `Simpan & Input Nilai Siswa`. |
| `src/components/rekap/ManualScoreEntryModal.tsx` | Modal Input Nilai Manual per siswa untuk penilaian terpilih: membedakan `0` dengan `not_assessed`/`absent`/`exempt`, mendukung catatan per siswa, konfirmasi hapus catatan inline, kunci baris final (`Final`) dan non-manual, pratinjau langsung dampak Nilai Akhir via RN-02, serta validasi batch penuh sebelum menyimpan. |
| `src/components/rekap/StudentCalculationBreakdownModal.tsx` | Modal rincian perhitungan teraudit per siswa: skor mentah & ternormalisasi (0–100), bobot terpakai, status inklusi (`Masuk Perhitungan`, `Fallback Ringkasan`, `Dikecualikan (Duplikat)`, `Khusus Capaian TP`, `Tidak Mengikuti`, `Dikecualikan`, `Belum Dinilai`), riwayat `Awal -> Dipilih reassessment`, tabel capaian TP independen, dan kartu diagnostik ramah guru. |
| `src/utils/__tests__/taskRN03GradeRecapService.test.ts` | 4 skenario pengujian integrasi & unit layanan Rekap Nilai (isolasi konteks & read-only guard, CRUD penilaian manual + multi-TP + `contributesToFinalGrade`, validasi batch atomik + proteksi final/sumber lain, konsolidasi RN-02 + Cloud Sync 3-way merge). |
| `src/components/__tests__/taskRN03RekapNilaiUI.test.tsx` | 9 skenario pengujian komponen UI (`renderToStaticMarkup`): integrasi sidebar & header metadata, empty state aman, guard simulasi, filter konteks + sub-tab, tampilan eksplisit `0` vs `—` vs status, kepemilikan & `Read-only` vs edit manual, `CapaianTPTab`, `KelengkapanTab`, serta 3 modal Rekap Nilai. |
| `docs/research/REKAP_NILAI_RN-03_UI_MANUAL_ENTRY.md` | Dokumentasi penyelesaian teknis Task RN-03 ini. |

### Berkas Diubah (Modified — Terbatas di Scope RN-03)
| Berkas | Perubahan |
| :--- | :--- |
| `src/types/gradeRecapLedger.ts` | Menambahkan field opsional `contributesToFinalGrade?: boolean` dan `description?: string` pada `GradeAssessmentDefinition`. |
| `src/types/gradeCalculation.ts` | Menambahkan `'ASSESSMENT_EXCLUDED_FROM_FINAL_GRADE'` pada `CalculationDiagnosticCode` dan `'excluded_non_final_grade'` pada `AssessmentInclusionStatus`. |
| `src/utils/gradeCalculationEngine.ts` | Menambahkan langkah `2b` pada `calculateStudentSubjectGrade` untuk mengecualikan asesmen dengan `contributesToFinalGrade === false` dari penghitungan Nilai Akhir Mapel (`excluded_non_final_grade`) sambil tetap menjaga perhitungannya di `tpAchievementEngine`. |
| `src/components/layout/AppSidebar.tsx` | Menambahkan item menu `Rekap Nilai` (`rekap_nilai`) pada grup `Kelas Harian & Rapor` di antara `Buku Nilai & Asesmen` (`nilai`) dan `Auto Deskripsi Rapor` (`rapor`). |
| `src/components/layout/headerMetadata.ts` | Menambahkan metadata breadcrumb/header untuk tab `'rekap_nilai'` (`section: 'Kelas Harian'`, `title: 'Rekap nilai'`). |
| `src/components/layout/AppChrome.tsx` | Memasukkan `'rekap_nilai'` dalam kondisi aktif grup navigasi `Kelas Harian` pada `MobileBottomNav`. |
| `src/App.tsx` | Menambahkan lazy import `RekapNilaiPage`, union type `'rekap_nilai'` pada `AppTab`, dan routing tampilan Rekap Nilai terhubung ke profil sekolah, modal pilih kelas, navigasi antar tab, dan toast. |

> **Kepastian Batas Proteksi:** Berkas inti terlindungi (`package.json`, `api/*`, `src/utils/kelasHarianStorage.ts`, `src/utils/learningMasteryEngine.ts`, `src/utils/remedialTrackingEngine.ts`, `src/utils/gradeRecapLedger.ts`, `src/utils/cloudSyncManager.ts`, `src/utils/tpAchievementEngine.ts`, `src/components/harian/BukuNilaiTab.tsx`, dan `src/components/harian/AutoDeskripsiRaporTab.tsx`) **tidak mengalami perubahan apa pun**.

---

## 3. Navigation & Layout Integration

- `AppSidebar.tsx` menempatkan tombol `Rekap Nilai` (`SidebarTabId = 'rekap_nilai'`) secara konsisten dalam bagian **Kelas Harian & Rapor** tepat di bawah `Buku Nilai & Asesmen`.
- `headerMetadata.ts` mengembalikan judul **Rekap nilai** dalam seksi **Kelas Harian** lengkap dengan nama rombel dan mata pelajaran aktif.
- `AppChrome.tsx` dan `App.tsx` menjaga perilaku mobile drawer, focus restoration, dan lazy code-splitting (`dist/assets/RekapNilaiPage-*.js`).

---

## 4. Academic Context Resolution & Filtering

- `discoverAvailableAcademicContexts(profile)` memindai seluruh key V2 `asesmerdeka_kelas_harian_v2:` dan `asesmerdeka_grade_recap_ledger_v2:` serta `ClassRosterRecord` dengan filter ketat pada `resolveSchoolId(profile)`. Data sekolah lain (`schoolId` berbeda) maupun konteks kosong tidak bocor ke pilihan dropdown.
- Pengguna dapat berpindah langsung melalui 4 dropdown pada header Rekap Nilai (`Tahun Ajaran`, `Semester`, `Mata Pelajaran`, `Kelas / Rombel`) atau membuka `ClassSelectorModal`. Perubahan konteks menyinkronkan `SchoolProfile` secara bersih sehingga memuat `snapshot` RN-02 yang sesuai.

---

## 5. Rekap Nilai UI Architecture

- Menggunakan pola **bento card & tabular-nums** (`.v21-bento-card`, `.ws-table-wrap`, `.ws-table`, `.btn`, `.modal-overlay`) yang konsisten dengan workspace guru di `index.css`.
- 5 kartu ringkasan menampilkan data autentik dari snapshot: `Siswa Aktif`, `Penilaian Tersedia`, `Siswa Bernilai Akhir`, `Perlu Perhatian`, dan `TP Punya Bukti`.
- 4 sub-tab (`Rekap Siswa`, `Rincian Penilaian`, `Capaian TP`, `Kelengkapan`) memisahkan tampilan matriks siswa, manajemen penilaian/daftar catatan, evaluasi capaian TP independen, dan inspeksi kelengkapan tanpa memenuhi layar dengan banner besar atau kartu bertumpuk berlebihan.

---

## 6. RN-02 Calculation Engine Integration

- `loadRekapNilaiContextSnapshot` memproyeksikan catatan `KelasHarianData` secara in-memory (via `syncLegacyKelasHarianToLedger` saat membaca) di atas `GradeRecapLedgerV2` tersimpan tanpa mutasi destruktif.
- Nilai Akhir dan Predikat pada seluruh tabel, kartu ringkasan, modal rincian, dan pratinjau langsung (`previewManualScoreBatchCalculation`) berasal 100% dari `calculateClassSubjectGrades` & `calculateClassTPAchievements`.
- Penilaian yang memetakan banyak TP (multi-TP) tetap terhitung **1 komponen asesmen** dalam Nilai Akhir Mapel, sementara berkontribusi secara sah ke masing-masing TP terkait pada `CapaianTPTab`.
- Jika suatu penilaian diatur dengan `contributesToFinalGrade === false`, `gradeCalculationEngine.ts` step `2b` menandainya `excluded_non_final_grade` dan memunculkan kode diagnostik `ASSESSMENT_EXCLUDED_FROM_FINAL_GRADE`, sementara nilainya tetap masuk perhitungan `tpAchievementEngine`.

---

## 7. Manual Assessment CRUD & Validation Rules

`validateManualAssessmentFormInput`, `saveManualAssessmentDefinition`, dan `deleteManualAssessmentDefinition` menegakkan aturan berikut:
1. Judul penilaian wajib diisi dan tidak boleh duplikat dengan penilaian aktif lain dalam konteks akademik yang sama.
2. `defaultMaxScore` wajib numerik berhingga `> 0`.
3. `weight` opsional; jika diisi wajib `> 0`.
4. Setiap `tpId` yang dipilih wajib ada dalam daftar TP konteks aktif; jika `contributesToFinalGrade === false`, minimal 1 TP wajib dipilih agar penilaian tetap bermakna secara pedagogis.
5. Penilaian berasal dari `legacy_projected` (`Nilai otomatis`) atau `excel_column` (`Impor Excel`) diblokir dari perubahan maupun penghapusan di editor manual (`PROTECTED_ASSESSMENT_SOURCE`).
6. Penurunan `defaultMaxScore` di bawah skor mentah siswa yang sudah tersimpan ditolak (`MAX_SCORE_BELOW_EXISTING_SCORES`).
7. Edit/hapus penilaian manual diblokir jika sudah ada catatan siswa yang terikat status rapor Final (`FINALIZED_SCORE_LOCKED`).

---

## 8. Manual Score Entry, Edit & Delete & Atomic Validation Rules

`validateAndApplyManualScoreRowsInMemory`, `saveManualScoreBatch`, dan `deleteManualScoreRecord` menerapkan aturan:
1. **Validasi Batch Atomik (All-or-Nothing):** Seluruh baris dalam batch divalidasi di memori lebih dahulu sebelum menyentuh `localStorage`. Apabila satu siswa saja gagal (skor negatif, melebihi `defaultMaxScore`, bukan angka valid, kosong pada status `scored`, melanggar finalisasi, atau menimpa sumber lain), **seluruh batch dibatalkan** dengan nol perubahan parsial.
2. **Makna Angka `0` vs Status Eksplisit:**
   - `"0"` + `scored` -> disimpan sebagai `rawScore: 0`, dihitung sah pada nilai akhir dan capaian TP.
   - `""` + `scored` -> ditolak agar guru tidak tidak sengaja mengubah nilai kosong menjadi `0`.
   - `not_assessed` / `absent` / `exempt` -> wajib `rawScore: null`, mengecualikan komponen dari rata-rata pembilang/penyebut (tidak pernah dianggap `0`).
3. **Penghapusan Catatan Manual:** Guru dapat menghapus skor manual (via tombol hapus di `ManualScoreEntryModal` atau API layanan), dengan syarat siswa belum berstatus Final dan catatan tersebut bersumber `'manual'`.

---

## 9. Mixed-Source Coexistence & Ownership Protection

- Penilaian manual (`originType: 'manual_defined'`, `sourceType: 'manual'`) berdampingan dalam satu `GradeRecapLedgerV2` bersama proyeksi `internal_auto` (`legacy_projected`) dan persiapan kolom `excel_column` (`excel_import`).
- `RincianPenilaianTab` dan `RekapSiswaTab` melabeli masing-masing sumber secara jujur (`Otomatis`, `Manual`, `Impor Excel`) serta menampilkan peringatan bila sebuah penilaian memiliki catatan dari sumber campuran.
- Upaya menulis lewat alur manual terhadap assessmentId non-manual atau record berpemilik `internal_auto` / `excel_import` selalu ditolak dengan kode `PROTECTED_ASSESSMENT_SOURCE` / `OWNERSHIP_CONFLICT`.

---

## 10. Weighting Policy & Legacy Compatibility

- Kebijakan pembobotan RN-02 (`equal_weight`, `weighted_assessments`, `mixed_default_weight_applied`) dipertahankan terpisah dari bobot kategori e-Rapor di `BukuNilaiTab` (`50% Formatif / 25% STS / 25% SAS`).
- Baik `ManualAssessmentModal`, bilah info `RekapNilaiPage`, maupun `StudentCalculationBreakdownModal` menjelaskan dengan transparan saat sebagian penilaian memiliki bobot eksplisit dan penilaian lainnya otomatis memakai bobot default `1`.
- Fungsi perhitungan legacy `computeNilaiAkhir` dan tampilan `BukuNilaiTab` tetap berjalan identik tanpa regresi.

---

## 11. Finalization Lock Protection

- Seluruh aksi mutasi pada `gradeRecapService.ts` memeriksa `isNilaiItemFinalized(nilaiItem)` serta mengandalkan guard di `gradeRecapLedger.ts` (`upsertGradeRecapRecord`, `deleteGradeRecapRecord`).
- Jika `statusRapor === 'final'`, baris siswa dalam `ManualScoreEntryModal` terkunci (`disabled`, lencana `Final`), perubahan batch ditolak dengan `FINALIZED_SCORE_LOCKED`, dan lencana `Final · Terkunci` tampil di `RekapSiswaTab`, `KelengkapanTab`, serta `StudentCalculationBreakdownModal`.

---

## 12. Read-Only Safety, Empty-State & Simulation Guard

- `readKelasHarianDataReadOnly` membaca key `localStorage` V2 dan `getClassRosterRecord` langsung tanpa pernah memanggil `getKelasHarianData` (yang secara historis otomatis membuat dan menulis 30 siswa contoh simulasi ke `localStorage`).
- Akibatnya, membuka `RekapNilaiPage` atau memanggil `loadRekapNilaiContextSnapshot` pada kelas kosong melakukan **0 penulisan ke storage** dan **tidak memfabrikasi data siswa palsu**.
- Kelas dengan penanda simulasi (`isKelasHarianSimulated(kelasHarian) === true` atau `dataSource === 'simulation_demo'`) diblokir dari penampakan tabel nilai resmi, menampilkan banner `Data Simulasi Contoh`, dan menolak mutasi manual (`SIMULATED_DATA_BLOCKED` / `REAL_ROSTER_REQUIRED`).

---

## 13. Cloud Sync & Storage Compatibility

- Seluruh definisi dan catatan manual disimpan di `GradeRecapLedgerV2` via `saveGradeRecapLedger`, lalu memicu event `'asesmerdeka:workspace-draft-saved'` dan `pushWorkspaceToCloud(..., { isAutoSync: true })`.
- `stripGradeLedgerVolatileMetadata` di `cloudSyncManager.ts` secara alami mempertahankan properti baru `contributesToFinalGrade` dan `description`, dan hal ini diverifikasi langsung lewat pengujian `analyzeWorkspaceConflict` 3-way merge pada `taskRN03GradeRecapService.test.ts` #4 (0 konflik, metadata tersinkronisasi utuh).

---

## 14. Verified Test, Build & Lint Evidence

Seluruh eksekusi verifikasi dijalankan setelah perbaikan kode terakhir:

| Pemeriksaan | Perintah | Hasil Observasi |
| :--- | :--- | :--- |
| **Suite RN-03 Langsung** | `npx vitest run src/utils/__tests__/taskRN03GradeRecapService.test.ts src/components/__tests__/taskRN03RekapNilaiUI.test.tsx` | **PASS:** 2/2 berkas, **13/13** skenario uji lulus. |
| **13 Suite Target RN-03 + Regresi Inti** | `npx vitest run ...` (13 suite target) | **PASS:** 13/13 berkas, **117/117** skenario uji lulus. |
| **Full Vitest (Worker Terbatas)** | `npx vitest run --maxWorkers=2` | **PASS:** 59/59 berkas, **504/504** skenario uji lulus (`0` gagal, `0` dilewati). |
| **Full Vitest Default + Uji Mandiri Timeout Pra-Ada** | `npx vitest run` & `npx vitest run src/utils/__tests__/tpIdentityAndIsolation.test.ts` | Default 59 worker paralel: 58/59 berkas (503/504 lulus); `tpIdentityAndIsolation.test.ts` > `Test 11` timeout di `5305ms` / `5252ms` (batas `5000ms`) akibat beban startup 59 proses paralel. Saat dijalankan mandiri (`tpIdentityAndIsolation.test.ts`), **9/9** lulus dengan `Test 11` selesai dalam `1645ms`. |
| **Production Readiness Tests** | `npm test` (`node --test tests/productionReadiness.test.mjs`) | **PASS:** **30/30** skenario uji lulus (`0` gagal). |
| **TypeScript & Vite Build** | `npm run build` (`tsc -b && vite build`) | **PASS:** 0 error TypeScript, `2516 modules transformed`, selesai dalam `2.01s`. |
| **Linter (Oxlint)** | `npm run lint` (`oxlint`) | **PASS:** **0 warnings, 0 errors** pada `233` berkas. |

---

## 15. Scope Boundaries & Hand-Off Readiness

- **Di luar cakupan RN-03 (sengaja belum dibuat):**
  - Parser impor Excel, pemetaan kolom Excel, preview impor, dan template unduhan Excel (**RN-04**).
  - Workflow penuh finalisasi/penguncian/pembukaan kembali Rekap Nilai beserta UI log audit lanjutan (**RN-05**).
  - Ekspor PDF / cetak Rekap Nilai (**RN-06**).
- UI `RekapNilaiPage`, `RincianPenilaianTab`, `RekapSiswaTab`, dan `gradeRecapService` sudah siap menerima asesmen dan record bertipe `'excel_column'` / `'excel_import'` pada tahap **RN-04** tanpa perubahan struktur ledger.

---

## 16. Final Verdict

**VERDICT: `COMPLETE`** — Implementasi RN-03 (*Rekap Nilai UI & Manual Score Entry*) memenuhi seluruh syarat fungsional, integritas kalkulasi RN-02, proteksi finalisasi dan sumber data, kompatibilitas Cloud Sync, serta standar verifikasi lint/build/test tanpa melanggar batasan berkas yang dilindungi. Siap melanjutkan ke **RN-04**.
