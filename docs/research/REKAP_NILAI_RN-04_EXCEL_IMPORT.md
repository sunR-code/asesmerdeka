# TASK RN-04 — Excel Import Workflow, Template Generation & Data Validation

**Tanggal:** 2026-11-27  
**Branch / HEAD Baseline:** `staging` (`9e4ae0e9acb5f0fe1b962498eba6643ad8697a5d`)  
**Final Verdict:** `COMPLETE` (Siap lanjut ke **RN-05 — Finalization, Lock/Reopen & Audit Workflow**)

---

## 1. Excel Library Selection and Rationale

Evaluasi pustaka spreadsheet browser dilakukan sebelum menulis kode dengan membandingkan opsi utama terhadap ukuran bundle, dukungan TypeScript, riwayat keamanan/CVE, dan pemeliharaan aktif:

| Kandidat Pustaka | Status Pemeliharaan & Keamanan (Terobservasi) | Dampak Bundle & Arsitektur | Keputusan |
| :--- | :--- | :--- | :--- |
| **`xlsx` (SheetJS npm)** | Publikasi npm terhenti di `0.18.5`; memiliki CVE historis `CVE-2023-30533` (Prototype Pollution) & `CVE-2024-22363` (ReDoS). Versi aman hanya via URL tarball eksternal CDN. | Menambahkan parser besar di luar kontrol registry npm standar. | **Ditolak** |
| **`exceljs` (`4.4.0`)** | Pemeliharaan upstream tidak aktif sejak 2024; memiliki advisori CVE 2026 (Prototype Pollution, Path Traversal, Memory/ReDoS DoS) serta ketergantungan Node-centric (`tmp`, `uuid`, `archiver`, `unzipper`, `readable-stream`). | Berat untuk browser bundle (~ratusan KB+) dan membutuhkan polyfill stream Node.js. | **Ditolak** |
| **`read-excel-file` / `@shbernal/ts-xlsx` / `excelts`** | `excelts` tidak tersedia di registry npm (404); menambahkan library baru yang tumpang tindih dengan stack ZIP yang sudah terpasang. | Menambah ketergantungan eksternal baru dan memperbesar `package-lock.json`. | **Ditolak** |
| **Reuse `jszip@^3.10.2` + `file-saver@^2.0.5` + Codec OOXML ketat (`xlsxWorkbookCodec.ts`)** | `jszip@3.10.2` dan `file-saver@2.0.5` sudah terpasang (`0` kerentanan pada `npm audit --omit=dev`). Codec kustom memakai scanner XML linier tanpa regex bersarang dan memblokir XML berbahaya secara eksplisit. | **0 dependensi baru** (`package.json` & lockfile utuh); tergabung bersih di chunk lazy `RekapNilaiPage` (~275.77 kB unminified / ~66.81 kB gzip) + chunk `vendor-zip` yang sudah ada. | **Dipilih** |

---

## 2. Template Workbook Structure (Beserta Contoh Struktur Nyata)

Template resmi `Template_Impor_Nilai_AsesMerdeka.xlsx` (1 penilaian sasaran per berkas) disusun oleh `buildExcelTemplateSpec` di `src/utils/gradeExcelTemplate.ts` dengan **3 worksheet** berurutan:

### Sheet 1: `Petunjuk`
Menyajikan informasi aplikasi (`AsesMerdeka`), `Versi Template` (`asesmerdeka_rn04_v1`), identitas sekolah (`school_id`), Tahun Ajaran, Semester, Mata Pelajaran, Kelas/Rombel, Judul & ID Penilaian, Kategori, Tanggal Penilaian, Skor Maksimal, Bobot aktif, Kontribusi Nilai Akhir, daftar TP (`kode` + `id`), larangan mengubah identitas siswa/Metadata, aturan `0` vs baris kosong vs status (`scored`, `absent`, `exempt`, `not_assessed`), peringatan siswa `Final` bila ada, dan **contoh ilustratif pengisian** (hanya di `Petunjuk`, tidak pernah sebagai siswa palsu di `Nilai`).

### Sheet 2: `Nilai`
Header dibekukan (`<pane ySplit="1" state="frozen"/>`), lebar kolom teratur, validasi data OOXML (bilangan desimal `0..defaultMaxScore` pada kolom `E` dan dropdown `"scored,absent,exempt,not_assessed"` pada kolom `F`), serta format teks `@` (`numFmtId="49"`) untuk kolom identitas `A..D` agar angka nol di depan (`0045`, `0011223301`) tidak terhapus.

**Contoh Struktur Sheet `Nilai` (Kelas VIII A — Proyek Aljabar & Pythagoras, Maks. 50):**

| `student_id` | `nama_siswa` | `nis` | `nisn` | `nilai` | `status` | `catatan` |
| :--- | :--- | :--- | :--- | ---: | :--- | :--- |
| `stu_budi` | Budi Santoso | `0046` | `0011223302` | `45,5` | `scored` | Sangat teliti |
| `stu_citra` | Citra Dewi | `0047` | `0011223303` | `0` | `scored` | Nilai nol sah |
| `stu_dani` | Dani Pratama | `0048` | `0011223304` | *(kosong)* | `absent` | Izin sakit |

### Sheet 3: `Metadata`
Pasangan key-value terformat teks (`@`) untuk verifikasi integritas mesin:

| `kunci_metadata` | `nilai_metadata` |
| :--- | :--- |
| `template_version` | `asesmerdeka_rn04_v1` |
| `application` | `AsesMerdeka` |
| `school_id` | `sch_rn04_xls` |
| `context_scope_key` | `asesmerdeka_rekap_ledger_v2__...` |
| `tahun_ajaran` | `2026/2027` |
| `jenjang` | `SMP/MTs` |
| `kelas` | `8` |
| `rombel` | `VIII A` |
| `mata_pelajaran` | `Matematika` |
| `semester` | `1 (Ganjil)` |
| `semester_code` | `sem1` |
| `assessment_id` | `assess_manual_...` |
| `assessment_title` | `Proyek Aljabar & Pythagoras` |
| `max_score` | `50` |
| `assessment_date` | `2026-10-10` |
| `tp_ids` | `["tp_..._aljabar","tp_..._geometri"]` |
| `generated_at` | `2026-10-10T10:00:00.000Z` |

---

## 3. Template Versioning

Konstanta `EXCEL_IMPORT_TEMPLATE_VERSION = 'asesmerdeka_rn04_v1'` divalidasi secara ketat di `parseAndValidateExcelGradeWorkbook`. Jika `template_version` kosong atau tidak persis sama, impor langsung ditolak dengan kode `INVALID_TEMPLATE_VERSION` dan pesan agar guru mengunduh template terbaru.

---

## 4. Upload Constraints & Security Safeguards

Ditegakkan oleh `validateUploadedExcelFileMeta` dan `parseXlsxWorkbookBytes` di `src/utils/xlsxWorkbookCodec.ts`:
- Ekstensi wajib `.xlsx`; file bermakro (`.xlsm`, `.xlsb`, `.xltm`) maupun `.csv`/`.xls` langsung ditolak (`MACRO_WORKBOOK_NOT_SUPPORTED` / `UNSUPPORTED_FILE_FORMAT`).
- Berkas 0 byte ditolak (`EMPTY_WORKBOOK`).
- Ukuran maksimal unggahan **5 MB** (`MAX_XLSX_UPLOAD_BYTES = 5 * 1024 * 1024`).
- Tanda tangan biner PKZIP (`0x50 0x4B 0x03 0x04`) wajib cocok (`MALFORMED_WORKBOOK`).
- Batas ZIP bomb & kompleksitas: maksimal **120** entry ZIP, **8 MB** per berkas XML tunggal, **15 MB** total terdekompresi, **500** baris per sheet, dan **30** kolom per baris.
- Penolakan eksplisit isi berbahaya di dalam arsip `.xlsx`: `vbaProject`, `xl/macrosheets/`, `xl/dialogsheets/`, `xl/activex/` (`MACRO_WORKBOOK_NOT_SUPPORTED`), `xl/externallinks/` (`EXTERNAL_LINKS_NOT_SUPPORTED`), `[Content_Types].xml` bermakro, serta XML `<!DOCTYPE` / `<!ENTITY` (`UNSAFE_WORKBOOK_XML`).

---

## 5. Parsing Behavior

- Parsing dilakukan sepenuhnya di memori browser via `ArrayBuffer -> Uint8Array` sementara; referensi biner dilepas segera setelah validasi selesai dan tidak pernah masuk state persisten, `localStorage`, maupun Cloud Sync.
- Hanya sheet `Metadata` dan `Nilai` yang didekode XML-nya (`targetSheetNames`), sambil tetap memeriksa daftar lengkap `sheetNames` untuk memastikan `Petunjuk`, `Nilai`, dan `Metadata` hadir.
- Pemindai XML linier (`scanNextXmlTag`) mendukung tag ber-prefix (`<x:row>`, `<x:c>`), `sharedStrings.xml` (menghapus tag fonetik `<rPh>`), `t="inlineStr"`, `t="str"`, sel jarang (sparse `r="E2"`), dan `numFmtId` numerik maupun boolean/error (`t="b"`, `t="e"`).
- Keberadaan elemen formula `<f>` atau `<f .../>` selalu menandai `hasFormula: true` sebelum memeriksa `<v>`, sehingga hasil cache formula **tidak pernah diterima** (`FORMULA_NOT_SUPPORTED`).

---

## 6. Identity Validation

Diterapkan oleh `parseAndValidateExcelGradeWorkbook` di `src/utils/gradeExcelImportService.ts`:
- Pencocokan otoritatif **hanya menggunakan `student_id`** terhadap daftar siswa aktif kelas konteks tersebut (`!statusAktif || statusAktif === 'aktif'`).
- Pencocokan otomatis hanya berdasarkan nama dilarang keras; baris dengan `student_id` kosong atau tak dikenal ditolak dengan `UNKNOWN_STUDENT_ID`.
- Siswa pada `archivedSiswa` atau berstatus mutasi (`pindah_rombel`/`keluar`) ditolak (`UNKNOWN_STUDENT_ID`) dan tidak diimpor massal.
- Pengecekan silang dilakukan terhadap `nama_siswa`, `nis`, dan `nisn` (menjaga angka nol di depan sebagai string): bila konflik atau nol depan hilang (misal `"0047"` menjadi `"47"`), baris ditandai `STUDENT_IDENTITY_CONFLICT`.
- Duplikasi `student_id` antar-baris ditandai `DUPLICATE_STUDENT_ROW`; duplikasi `nis` atau `nisn` non-kosong antar-baris ditandai `STUDENT_IDENTITY_CONFLICT`.

---

## 7. Score and Status Validation

Mengikuti kontrak penuh `GradeScoreStatus`: `scored | absent | exempt | not_assessed`.
- **`scored`** (atau kolom `status` kosong ketika `nilai` terisi): skor wajib ada, numerik berhingga, bernilai `>= 0` (skor `0` adalah nilai sah), dan `<= assessment.defaultMaxScore`. Nilai teks `=` ditolak (`FORMULA_NOT_SUPPORTED`). Mendukung bilangan bulat, desimal titik (`85.5`, `0.125`), serta desimal koma Indonesia (`85,5`, `85,25`). Menolak angka mencampur `.` dan `,`, pemisah ganda, huruf, negatif, melebihi maksimal, serta pola pemisah ribuan 3-digit ambigu pada bilangan `>= 1` (`/^[+-]?[1-9]\d*[.,]\d{3}$/` seperti `1.000` atau `1,000`).
- **`absent` / `exempt` / `not_assessed`**: kolom `nilai` wajib kosong (`null`); mengisi angka bersama status non-scored ditolak (`INVALID_SCORE`).
- **Baris kosong (`nilai` dan `status` kosong):** dianggap `skipped_blank` — dilewati bersih tanpa menciptakan nilai `0` palsu.
- Status di luar 4 nilai sah ditolak (`INVALID_SCORE_STATUS`).

---

## 8. Context Matching & Authorization

Metadata spreadsheet **bukan** otoritas keamanan. Aplikasi secara independen membandingkan seluruh field Metadata (`school_id`, `context_scope_key`, `tahun_ajaran`, `semester`, `mata_pelajaran`, `rombel`, `assessment_id`, `max_score`, `tp_ids`) terhadap `snapshot.academicContext`, `targetAssessment`, `tpList` aktif, serta `authorizedSchoolId`. Ketidakcocokan menghasilkan error eksplisit: `UNAUTHORIZED_CONTEXT`, `ACADEMIC_CONTEXT_MISMATCH`, `ASSESSMENT_MISMATCH`, atau `INVALID_TP_RELATIONSHIP`.

---

## 9. Source Conflict Policy & Finalization Protection

1. **Penilaian & Catatan Otomatis (`internal_auto` / `legacy_projected`):** Tidak memenuhi syarat menjadi penilaian sasaran impor (`PROTECTED_ASSESSMENT_SOURCE`), dan pada level slot catatan siswa diblokir dengan `PROTECTED_AUTO_SCORE_CONFLICT`.
2. **Catatan Input Manual (`manual`):** Diblokir dari penimpaan oleh impor Excel dengan `SOURCE_RECORD_CONFLICT`.
3. **Siswa e-Rapor Final (`statusRapor === 'final'`):** Ditolak saat pratinjau maupun commit dengan `FINALIZED_SCORE_LOCKED`.
4. **Konflik Catatan `excel_import` Sebelumnya:**
   - Isi identik -> `skipped_unchanged` (idempoten).
   - Isi berbeda -> secara default ditolak (`SOURCE_RECORD_CONFLICT`). Pembaruan hanya diizinkan bila sumber sebelumnya benar-benar `excel_import`, guru mencentang konfirmasi eksplisit di `ExcelImportModal` (`allowReplaceExistingExcel: true`), siswa belum Final, dan seluruh nilai terdahulu (`sebelumnya Dinilai (... / ...) [batch ...] -> baru ...`) direkam dalam `auditTrail`.

---

## 10. Idempotency and Deduplication

- **Same Exact File:** Setiap unggahan dihitung `fileSha256` (pure TypeScript FIPS 180-4 SHA-256). Mengunggah ulang berkas persis sama (atau double-submit klik konfirmasi) terdeteksi melalui `importBatches` (`isDuplicateImport: true`, `DUPLICATE_IMPORT`) dan menjadi operasi idempoten tanpa menggandakan record maupun entri `importBatches`.
- **Canonical Content Fingerprint:** Disimpan pada `GradeImportBatchRecord.contentFingerprint`; saat template di-generate ulang pada waktu berbeda namun isinya sama persis, seluruh baris terdeteksi `skipped_unchanged` tanpa menulis record duplikat.
- **Attempt Identity:** Impor RN-04 hanya menulis 1 percobaan awal (`attemptRole: 'initial'`, `attemptId: 'initial'`) per siswa per penilaian tanpa menyintesis rantai reassessment.

---

## 11. Atomic Batch Persistence

`commitExcelGradeImportBatch` menjalankan komitmen atomik sepenuhnya di memori sebelum satu panggilan tulis:
1. Cek ulang idempotensi `fileSha256` pada ledger terbaru di storage.
2. Deteksi modifikasi konkuren (`latestPersisted?.updatedAt !== preview.persistedLedgerUpdatedAt` -> `CONCURRENT_MODIFICATION`).
3. Terapkan kondisi all-or-nothing (nol baris invalid, nol duplikat siswa, nol bentrok terproteksi).
4. Validasi dan susun setiap `GradeRecapRecord` lewat `upsertGradeRecapRecord` pada salinan ledger di memori; kegagalan 1 baris membatalkan seluruh transaksi tanpa menulis apa pun.
5. Catat ringkasan `GradeImportBatchRecord` lewat `recordGradeImportBatch` di memori.
6. Persist tepat **satu kali** ke `LocalStorage` via `saveGradeRecapLedger`. Kegagalan `QuotaExceededError` atau batas ukuran payload (`WORKSPACE_PAYLOAD_LIMIT_EXCEEDED`) mengembalikan kegagalan bersih dengan `0` perubahan tersisa di storage.

---

## 12. Import Batch Metadata (`GradeImportBatchRecord`)

Kontrak `GradeImportBatchRecord` diperluas dengan field opsional aman (tanpa biner/password/PII ekstra): `id`, `contextScopeKey`, `sourceType: 'excel_import'`, `assessmentId`, `assessmentTitle`, `fileName` (tersanitasi), `fileSha256`, `contentFingerprint`, `sheetName: 'Nilai'`, `importedAt`, `importedBy`, `deviceId`, `totalRows`, `acceptedRows`, `replacedRows`, `skippedRows`, `conflictRows`, `rejectedRows`, `status`, dan `validationSummary`. Seluruh riwayat batch ditampilkan pada bagian **Riwayat Impor Excel** di `RincianPenilaianTab`.

---

## 13. Cloud Synchronization Integration

Setelah `saveGradeRecapLedger` berhasil, `commitExcelGradeImportBatch` memicu `window.dispatchEvent(new CustomEvent('asesmerdeka:workspace-draft-saved'))` dan `pushWorkspaceToCloud(..., { isAutoSync: true })`. `ExcelImportModal` dan `RekapNilaiPage` memicu penyegaran langsung melalui RN-02 (`loadRekapNilaiContextSnapshot`), sehingga Nilai Akhir Mapel, Capaian TP, dan indikator Kelengkapan terbarui otomatis tanpa menyalin rumus perhitungan ke komponen React. Verifikasi `analyzeWorkspaceConflict` membuktikan record `excel_import`, `importBatches`, dan `auditTrail` bergabung bersih pada Cloud Sync 3-way merge tanpa konflik.

---

## 14. End-to-End Example Import Flow

1. Guru membuka **Rekap Nilai** -> memilih **Matematika · VIII A · Semester 1 (Ganjil) · 2026/2027**.
2. Guru klik **Impor dari Excel** (dari header `RekapNilaiPage` atau kartu penilaian di `RincianPenilaianTab`) lalu memilih penilaian **Proyek Aljabar & Pythagoras** (skor maks `50`, tertaut ke `TP 1` dan `TP 2`).
3. Guru klik **Unduh Template Excel (.xlsx)** -> aplikasi menghasilkan berkas `Template_Impor_Nilai_AsesMerdeka.xlsx` dengan 4 baris siswa aktif dan metadata terkunci konteks.
4. Di Excel, guru mengisi Budi `45,5` (`scored`), Citra `0` (`scored`), Dani kosong (`absent`), dan membiarkan Ani (status Final) tetap kosong lalu menyimpan `.xlsx`.
5. Guru mengunggah berkas di `ExcelImportModal` -> parser memeriksa ZIP/XML, memvalidasi `Metadata`, mencocokkan ID & NIS nol depan, mem-parsing angka koma `45,5` & `0`, dan menandai baris Ani dilewati (`skipped_blank`).
6. Pratinjau menampilkan `3` valid, `1` dilewati, `0` invalid, `0` konflik. Guru klik **Konfirmasi & Impor Nilai**.
7. `commitExcelGradeImportBatch` menyimpan 3 `GradeRecapRecord` (`sourceType: 'excel_import'`) + 1 `GradeImportBatchRecord` dalam satu penulisan atomik ke `asesmerdeka_rekap_ledger_v2__...` dan memicu RN-02 menghitung ulang Nilai Akhir Budi (`91`, dihitung 1x meskipun tertaut ke TP 1 & TP 2) serta Citra (`0`).

---

## 15. Security and Privacy Summary

- Tidak pernah mengandalkan data hidden sheet sebagai kontrol otorisasi.
- Anti-XXE (`<!DOCTYPE`/`<!ENTITY`), anti-makro/VBA, anti-externalLinks, anti-formula (`<f>`), anti-CSV/formula-text (`=`), dan anti-prototype-pollution (`Map`).
- Tidak pernah menyimpan payload `.xlsx` biner ke ledger atau payload Cloud Sync (`containsEmbeddedBinaryPayload` + verifikasi uji `rawStoredLedger`).
- Pesan kesalahan UI disampaikan dalam Bahasa Indonesia ramah guru tanpa memaparkan stack trace internal.

---

## 16. Files Created and Modified (Batas RN-04)

### Berkas Baru (Created)
- `src/utils/xlsxWorkbookCodec.ts`
- `src/utils/gradeExcelTemplate.ts`
- `src/utils/gradeExcelImportService.ts`
- `src/components/rekap/ExcelImportModal.tsx`
- `src/utils/__tests__/taskRN04ExcelImport.test.ts`
- `src/components/__tests__/taskRN04ExcelImportUI.test.tsx`
- `docs/research/REKAP_NILAI_RN-04_EXCEL_IMPORT.md`

### Berkas Diubah (Modified in RN-04)
- `src/types/gradeRecapLedger.ts` (penambahan field opsional kompatibel pada `GradeImportBatchRecord`)
- `src/components/rekap/RekapNilaiPage.tsx` (tombol `Impor dari Excel` & orkestrasi `ExcelImportModal`)
- `src/components/rekap/RincianPenilaianTab.tsx` (tombol `Impor dari Excel`, `Impor Excel` per penilaian, lencana sumber, dan tabel `Riwayat Impor Excel`)
- `src/components/rekap/RekapSiswaTab.tsx` (indikator `Excel` pada sel skor dan header `Impor Excel` / `Manual + Excel`)

---

## 17. Automated Test, Build & Security Results

Seluruh verifikasi dijalankan ulang **setelah suntingan kode terakhir**:

| Pemeriksaan | Perintah | Hasil Terobservasi |
| :--- | :--- | :--- |
| **15 Suite Regresi RN-04 + RN-03 + RN-02 + RN-01B + Core + Cloud Sync** | `npx vitest run ...` (15 suite target) | **PASS** — **15/15** berkas, **125/125** pengujian lulus (`14.56s`) |
| **Full Vitest (Worker Terbatas)** | `npx vitest run --maxWorkers=2` | **PASS** — **61/61** berkas, **512/512** pengujian lulus (`0` gagal, `0` dilewati, `70.63s`) |
| **Catatan Default Unbounded Workers** | `npx vitest run` (observasi baseline 59+ proses paralel Windows) | Pada eksekusi tanpa batas worker sebelumnya, uji ZIP pra-ada `tpIdentityAndIsolation.test.ts > Test 11` sempat menyentuh batas `5000ms` (`5252–5305ms`) akibat kontensi startup ~60 proses worker paralel, dan lulus `1645ms` saat dijalankan mandiri serta lulus penuh dengan `--maxWorkers=2`. |
| **Production Readiness Suite** | `npm test` (`node --test tests/productionReadiness.test.mjs`) | **PASS** — **30/30** pengujian lulus (`0` gagal, `0` dilewati, `3593.47ms`) |
| **TypeScript & Vite Build** | `npm run build` (`tsc -b && vite build`) | **PASS** — `0` galat TypeScript, `2520 modules transformed`, selesai dalam `1.62s` (`RekapNilaiPage-Cn_T_b7S.js` = `275.77 kB`, gzip `66.81 kB`) |
| **Linter** | `npm run lint` (`oxlint`) | **PASS** — **0 warnings and 0 errors** pada `239` berkas (`496ms`) |
| **Dependency Security Audit** | `npm audit --omit=dev` | **PASS** — `found 0 vulnerabilities` |

---

## 18. Known Limitations & Dependencies for RN-05

### Keterbatasan yang Disengaja (Sesuai Ruang Lingkup RN-04)
- Hanya mendukung **1 penilaian sasaran per berkas `.xlsx`** (bukan impor multi-penilaian atau pemetaan kolom bebas).
- Hanya mengimpor catatan percobaan awal (`attemptRole: 'initial'`); impor rantai reassessment berada di luar cakupan RN-04.
- Belum menyertakan workflow penguncian/pembukaan kembali (lock/reopen) penuh maupun ekspor PDF/cetak Rekap Nilai (RN-06).

### Kesiapan / Ketergantungan untuk RN-05
- `GradeImportBatchRecord` dan `GradeLedgerAuditEvent` di `GradeRecapLedgerV2` kini sudah merekam jejak batch impor serta riwayat pergantian nilai Excel untuk ditampilkan pada tampilan audit & finalisasi terpusat di **RN-05**.
- Mekanisme guard `isNilaiItemFinalized` dan `FINALIZED_SCORE_LOCKED` pada jalur impor Excel sudah aktif dan siap dihubungkan dengan alur finalisasi/lock/reopen RN-05.
