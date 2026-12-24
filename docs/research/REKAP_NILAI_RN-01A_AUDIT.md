# AUDIT FONDASI DATA DAN INTEGRASI REKAP NILAI ASESMERDEKA (TASK RN-01 / RN-01A)

- **Proyek:** AsesMerdeka
- **Task:** `RN-01` (`RN-01A` — Audit Arsitektur Data dan Pemetaan Integrasi)
- **Branch:** `staging`
- **Commit HEAD:** `9e4ae0e9acb5f0fe1b962498eba6643ad8697a5d` (berbasis `main`: `d5eb8f9af9c5ec20bf925844decd6ad40a0e6268`)
- **Mode Eksekusi:** Strictly Read-Only Technical Audit (tidak ada perubahan source code, schema, dependency, migrasi, atau environment; penulisan dokumen ini adalah satu-satunya perubahan file)
- **Lokasi Dokumen:** `docs/research/REKAP_NILAI_RN-01A_AUDIT.md` (mengikuti konvensi repositori yang menyimpan 28 laporan audit dan riset sebelumnya pada `docs/research/`)
- **Tanggal Audit:** 25 November 2026
- **Keputusan Akhir:** **READY WITH CONDITIONS** (berhenti di `RN-01A` untuk review sebelum `RN-01B`)

---

## 1. Executive Summary

### 1.1 Gambaran Arsitektur Aktual
AsesMerdeka merupakan aplikasi web **Single Page Application (SPA) Client-First** berbasis **Vite 8.3.4 + React 19.3.1 + TypeScript 6.0.3** (`package.json`) yang berjalan di atas **Vercel Serverless Functions** (`api/*.js`). Berdasarkan verifikasi menyeluruh terhadap seluruh repositori:

1. **Tidak terdapat database SQL relasional maupun ORM** (tidak ada PostgreSQL, MySQL, SQLite, Supabase, Prisma, atau Drizzle pada `package.json`, `src/`, maupun `api/`).
2. **Penyimpanan kerja primer berada di `localStorage` peramban** menggunakan skema terisolasi V2 (`src/utils/storageIdentity.ts`) yang disinkronkan lintas perangkat melalui endpoint `/api/cloud-sync` (`api/cloud-sync.js`) ke **Upstash Redis REST** dalam bentuk dokumen JSON workspace (inline <= `600_000` byte atau `chunked_v1` terkompresi `gzip-base64`, dengan batas payload request tunggal `1_200_000` byte dan total workspace `12_000_000` byte / 12 MB).
3. Fitur Rekap Nilai yang direncanakan (gabungan nilai otomatis modul internal, input manual guru, dan impor Excel; rekap per siswa, rincian penilaian, capaian TP, pemeriksaan kelengkapan, finalisasi & riwayat perubahan, serta ekspor Excel/PDF) harus dibangun di atas fondasi `KelasHarianData` (`asesmerdeka_harian_v2__*`), `ClassRosterRecord` (`asesmerdeka_roster_v2__*`), `CustomTPItem` (`asesmerdeka_custom_tp_v2`), dan mekanisme sinkronisasi `/api/cloud-sync` yang sudah berjalan—**bukan** sebagai sistem penilaian kedua yang terpisah.

### 1.2 Kekuatan Fondasi yang Sudah Tersedia
- **Isolasi konteks akademik V2 yang ketat** per `schoolId`, `tahunAjaran`, `jenjang`, `kelas`, `rombel`, `mataPelajaran`, dan `semester` (`src/utils/storageIdentity.ts`).
- **Identitas TP dan Sub-TP imutabel** (`createImmutableDefaultTPId` & `createCustomImmutableTPId`, `src/utils/storageIdentity.ts:398-441`) serta mekanisme resolusi ganda `tp.id` dan fallback `tp.kode` (`getFormatifScoreForTP` di `src/utils/kelasHarianStorage.ts:100-114`).
- **Roster siswa terpusat lintas mapel & semester** (`ClassRosterRecord` di `src/utils/rosterStorage.ts`) dengan dukungan mutasi antar-rombel dan pengarsipan nonaktif yang mempertahankan `siswaId` serta riwayat nilai historis (`transferStudentRombel` di `src/utils/kelasHarianStorage.ts:1503-1615`).
- **Perlindungan data aktual vs simulasi** melalui `dataSource` (`simulation_demo | empty_class | user_imported | user_manual | legacy_unverified`), `isSimulated`, dan `verifiedActualAt` (`src/types/kelasHarian.ts:213-227`).
- **Engine analisis capaian TP/Sub-TP & KKTP** (`src/utils/learningMasteryEngine.ts`) serta **pelacakan remedial non-destruktif beraudit** (`src/utils/remedialTrackingEngine.ts`) yang sudah memisahkan bukti awal dan bukti reassessment (`peranBukti: 'awal' | 'reassessment'`).
- **Cloud Sync dengan keandalan produksi**: Optimistic Concurrency Control via Lua Atomic Compare-And-Set (`LUA_ATOMIC_CAS_SCRIPT` di `api/cloud-sync.js:1541-1650`), chunking & delta sync (`src/utils/cloudSyncManager.ts`), dan 3-way conflict resolution per field (`mergeNilaiLists` di `src/utils/cloudSyncManager.ts:1948-2202`).

### 1.3 Kesenjangan Kritis dan Risiko Utama yang Ditemukan
1. **Belum ada sumber skor otomatis nyata dari modul asesmen lain:** Modul Bank Soal (`AsesmenDokumen`), LKPD (`LKPDDokumen`), Modul Ajar (`ModulAjarDokumen`), dan Ujian Semester (`NaskahUjianDokumen`) seluruhnya adalah **generator instrumen/dokumen** tanpa antarmuka pengerjaan siswa atau skor otomatis. Modul Projek P5 (`P5ProjectView.tsx`) menyimpan observasi `BB/MB/BSH/SB` hanya pada React `useState` (hilang saat reload/ganti tema) dan memakai `nis` bukan `siswaId`.
2. **Model skor Buku Nilai saat ini terlalu datar untuk rekap terperinci:** `NilaiSiswaItem.nilaiFormatif` hanya menyimpan **satu nilai skalar 0–100 per TP** (`{ [kodeTP]: number | null }`). Belum ada entitas penilaian (`AssessmentItem`) terpisah, pemetaan multi-TP pada satu penilaian (`tpIds[]`), bobot per penilaian, penanda sumber nilai (`internal_auto` vs `manual` vs `excel_import`), maupun status `tidak_mengikuti` (absen) dan `dikecualikan` (exempt).
3. **Kerentanan/Bug Bypass Kunci Finalisasi (`BukuNilaiTab.tsx`):** `AutoDeskripsiRaporTab.tsx` (`L250, L278, L287`) dan `remedialTrackingEngine.ts` (`L1044-1050, L1076-1081`) melindungi siswa berstatus `statusRapor === 'final'`, tetapi `BukuNilaiTab.tsx` (`handleScoreChange` L134–181 dan `handleSumatifChange` L184–239) **tidak memblokir editan maupun me-nonaktifkan `<input>`** saat `statusRapor === 'final'`, sehingga nilai akhir dan `deskripsiRapor` dapat berubah diam-diam tanpa jejak audit.
4. **Risiko terlepasnya nilai akibat regenerasi `siswaId` saat impor ulang:** `ImportSiswaModal.tsx` (`L109-115`) membuat ID baru `siswa_imp_<ts>_<idx>` setiap submit, sementara `applyNewStudentRoster` (`kelasHarianStorage.ts:1280-1286`) hanya mencocokkan nilai lama jika `nis` terisi **dan** `nama` persis sama, dan `syncKelasHarianWithClassRoster` (`rosterStorage.ts:186-192`) memakai fallback `${nis}|${nama}` yang rawan tertukar jika NIS kosong (NIS opsional).
5. **Ketiadaan audit trail nilai umum & dependensi Excel/PDF:** Audit trail saat ini hanya mencakup `RiwayatRemedialItem.auditTrail` (`remedialTrackingEngine.ts`). Pada `package.json`, belum terpasang pustaka parser/exporter `.xlsx` maupun generator `.pdf` (saat ini ekspor hanya `.docx`, `.zip`, `.png`, TSV clipboard, dan `window.print()`).

### 1.4 Keputusan Kesiapan Awal
Berdasarkan temuan faktual di atas, kesiapan codebase ditetapkan sebagai **`READY WITH CONDITIONS`**. Fitur Rekap Nilai sangat layak dibangun di atas arsitektur V2 + Cloud Sync yang sudah ada, dengan syarat perbaikan 2 defect fondasi (kunci finalisasi dan stabilisasi `siswaId`) serta kontrak konsolidasi data diselesaikan terlebih dahulu pada `RN-01B`.

---

## 2. Existing Architecture Map

### 2.1 Deskripsi Alur Data Aktual
1. **Penentuan Konteks Akademik Aktif:** `SchoolProfile` (`asesmerdeka_school_profile_v1`) dan `schoolId` (`asesmerdeka_school_id_v1`) dibaca saat runtime dan diterjemahkan oleh `resolveAcademicContext` (`src/utils/storageIdentity.ts`) menjadi segmen kunci V2 (`schoolId`, `tahunAjaran`, `jenjang`, `kelas`, `rombel`, `mataPelajaran`, `semester`).
2. **Alur Roster & Kelas Harian (`ClassSemesterHub.tsx`):**
   - `TPListSubTab` / `ClassSemesterHub.tsx` memuat `tpList` dari `getSavedCustomTPList` (`asesmerdeka_custom_tp_v2`) atau fallback katalog `getSemesterCurriculumPlan`.
   - `getKelasHarianData` (`src/utils/kelasHarianStorage.ts`) memuat `asesmerdeka_harian_v2__*` (atau fallback legacy), menyinkronkannya dengan `ClassRosterRecord` (`asesmerdeka_roster_v2__*`) lewat `syncKelasHarianWithClassRoster` (`src/utils/rosterStorage.ts:137-247`), lalu menyuplai state `kelasHarian` ke tab `PresensiTab`, `JurnalMengajarTab`, `BukuNilaiTab`, dan `AutoDeskripsiRaporTab`.
3. **Alur Input Nilai & Bukti Asesmen Saat Ini:**
   - **Grid Buku Nilai (`BukuNilaiTab.tsx`):** Guru mengetik angka `0–100` pada sel `nilaiFormatif[tp.id]`, `nilaiSTS`, `nilaiSAS`, atau `nilaiPraktik`. Fungsi `computeNilaiAkhir` menghitung nilai akhir dan predikat KKTP; `generateAutoDeskripsiRapor` langsung memperbarui deskripsi rapor; `handleUpdateKelasHarian` (`ClassSemesterHub.tsx:187-196`) memanggil `saveKelasHarianData` dan memicu `pushWorkspaceToCloud(..., { isAutoSync: true })`.
   - **Modal Bukti Sub-TP (`StudentEvidenceModal.tsx`):** Guru menginput bukti observasi/tes/LKPD/praktik/proyek per TP atau Sub-TP (`BuktiAsesmenSubTP[]`) dengan skor & skala opsional. Data dianalisis oleh `learningMasteryEngine.ts` (`analyzeStudentTPMastery`), namun **tidak otomatis menulis ulang** `nilaiFormatif` atau `nilaiAkhir`.
   - **Remedial (`remedialTrackingEngine.ts`):** Mencatat rencana intervensi (`RiwayatRemedialItem`) dan reassessment non-destruktif (`peranBukti: 'reassessment'`), serta menyimpan `auditTrail` khusus remedial.
4. **Alur Konsumsi Nilai & Ekspor:**
   - `AutoDeskripsiRaporTab.tsx` menggabungkan `daftarNilai` + rekap absensi (`computeAttendanceRecap` dari `daftarPresensi`) menjadi pratinjau e-Rapor, mengelola alur status `belum_lengkap -> draf -> siap_diperiksa -> final`, dan mendukung salin TSV ke clipboard.
   - `docxKelasHarian.ts` dan `PaketSupervisiDashboard.tsx` (melalui `docxExporter.ts` / `guardExport`) merender `daftarNilai` dan capaian TP menjadi dokumen `.docx` dan bundel `.zip`.
5. **Alur Sinkronisasi Cloud & Serverless:**
   - `collectAllowedBackupEntries()` (`src/utils/schoolProfileStorage.ts:471-490`) mengumpulkan seluruh key `localStorage` yang lolos `ALLOWED_BACKUP_PREFIXES`.
   - `cloudSyncManager.ts` mengirim payload (`push`, `push_delta`, atau `push_chunk` + `commit_chunks`) ke Vercel Serverless `/api/cloud-sync`. Bila server mengembalikan HTTP `409 Conflict`, `cloudSyncManager.ts` menjalankan 3-way merge terstruktur (`mergeNilaiLists`, `mergeSiswaLists`, `mergePresensiLists`, `mergeJurnalLists`).
   - Di server (`api/cloud-sync.js`), seluruh persistensi disimpan pada **Upstash Redis REST** dengan Lua Atomic CAS (`LUA_ATOMIC_CAS_SCRIPT`) dan indeks kepemilikan chunk `workspaceRetention.js`.

### 2.2 Diagram Arsitektur Aktual

```mermaid
flowchart TD
    UI_Nilai["BukuNilaiTab.tsx (Input Nilai 0-100 & Kebijakan Bobot)"] --> Hub["ClassSemesterHub.tsx (handleUpdateKelasHarian)"]
    UI_Bukti["StudentEvidenceModal.tsx & remedialTrackingEngine (Bukti Sub-TP & Remedial)"] --> Hub
    UI_Presensi["PresensiTab.tsx & ImportSiswaModal.tsx (Roster, Mutasi, Presensi H/S/I/A)"] --> Hub
    UI_Gen["Bank Soal / LKPD / Modul Ajar / Ujian Semester (Hanya Generator Dokumen - Tanpa Skor Siswa)"] -. "Tidak Menghasilkan Skor" .-> UI_Nilai
    UI_P5["P5ProjectView.tsx (useState Ephemeral BB/MB/BSH/SB - Keyed by NIS)"] -. "Tidak Persisten" .-> UI_Nilai

    Hub -->|"saveKelasHarianData"| LS_Harian["LocalStorage: asesmerdeka_harian_v2__*"]
    Hub -->|"saveClassRosterRecord"| LS_Roster["LocalStorage: asesmerdeka_roster_v2__*"]
    UI_TP["TPListSubTab / ATPSubTab"] -->|"saveCustomTPList"| LS_TP["LocalStorage: asesmerdeka_custom_tp_v2"]

    LS_Harian -->|"Read & Render"| UI_Rapor["AutoDeskripsiRaporTab.tsx (e-Rapor, TSV, Finalisasi)"]
    LS_Harian -->|"Export DOCX Guarded"| DOCX["docxKelasHarian.ts & PaketSupervisiDashboard"]
    LS_TP --> UI_Rapor
    LS_TP --> UI_Nilai

    LS_Harian --> SyncClient["cloudSyncManager.ts (ALLOWED_BACKUP_PREFIXES + Delta/Chunk + 3-Way Merge)"]
    LS_Roster --> SyncClient
    LS_TP --> SyncClient
    SyncClient -->|"POST /api/cloud-sync (Lisensi + Device + PIN scrypt)"| APISync["api/cloud-sync.js (Lua Atomic CAS & Gzip Chunks)"]
    APISync --> Redis["Upstash Redis REST (asesmerdeka:sync:v1:*)"]
```

---

## 3. Database Inventory (Inventaris Penyimpanan & Model Data Aktual)

Seluruh penyimpanan persisten AsesMerdeka berbentuk **dokumen JSON di `localStorage` (V2)** yang disinkronkan ke **Upstash Redis REST**. Tidak terdapat tabel relasional SQL. Berikut inventaris aktual seluruh entitas yang diminta pada Area Audit A:

### 3.1 Tabel Inventaris Entitas Penyimpanan Data

| Kategori | Nama Model / Storage Key Aktual | Primary Key | Foreign Key / Scope Referensi | Kolom / Field Penting Terkait Penilaian & Akademik | Relasi Aktual | Status | Referensi Kode |
|---|---|---|---|---|---|---|---|
| **Users & Role (Lisensi & Kursi Guru)** | `UserQuota`, `SeatRecord`, `LicenseRegistry`, `TeacherSeatInfo` (`asesmerdeka_user_quota`, `asesmerdeka_device_id`, Redis `asesmerdeka:seat:v1:<CODE>`, `asesmerdeka:admin:license_registry:v1`) | `licenseCode` / `customerId` + `deviceId` (client) + `teacherSeatKey` (sekolah) | `resellerOwnerId` -> reseller; `teacherSeatKey` -> guru pada lisensi `SK26`/`SP26` | `tier`, `lifecycleState`, `expiresAt`, `devices[]`, `maxSeats`, `teacherSeats{teacherKey: {devices[], status}}`, `workspaceGeneration`, `teacherPinHash` (`scrypt$v1$...` di `asesmerdeka:sync:v1:*`) | Menentukan hak akses fitur ekspor & isolasi workspace Cloud Sync per guru; tidak ada tabel `users` atau `guru_rombel` relasional | **Aktif** | `src/types/assessment.ts:239-273`, `src/utils/licenseManager.ts:65-79`, `api/activate-license.js`, `api/cloud-sync.js:1929-2438` |
| **School Context & Academic Config** | `SchoolProfile` (`asesmerdeka_school_profile_v1`, `asesmerdeka_school_id_v1`) | `schoolId` (contoh `sch_...` / fallback `sch_local_default`) | Scope root untuk seluruh key V2 | `schoolId`, `namaSekolah`, `jenjang`, `kelasUtama`, `rombelAktif`, `daftarRombel[]`, `mataPelajaranUtama`, `namaGuru`, `nipGuru`, `semester`, `tahunAjaran`, `kktpMinTuntas?` | Menjadi konteks aktif untuk menentukan key V2 mana yang dibaca/tulis UI | **Aktif** | `src/utils/schoolProfileStorage.ts:151-175`, `src/utils/storageIdentity.ts:5-29` |
| **Rombel, Mapel, Tahun Ajaran, Semester** | **Tidak ada tabel master tersendiri.** Tersimpan sebagai string pada `SchoolProfile` dan disandikan ke nama kunci V2 oleh `resolveAcademicContext` | Segmen kunci hash FNV-1a (`normalizeNamespaceSegment`) | Tertanam di key `ta_<TA>`, `jnj_<Jenjang>`, `kls_<Kelas>`, `rmb_<Rombel>`, `mpl_<Mapel>`, `sem1`/`sem2` | `tahunAjaran`, `jenjang`, `kelas`, `rombel`, `mataPelajaran`, `semesterCode` (`sem1` atau `sem2`) | Mempartisi seluruh dokumen V2 agar tidak tercampur lintas sekolah, TA, kelas, rombel, mapel, dan semester | **Aktif** (konvensi namespace) | `src/utils/storageIdentity.ts:61-84, 167-201` |
| **Students (Roster Terpusat)** | `ClassRosterRecord` (`asesmerdeka_roster_v2__<classScope>`) berisi `SiswaItem[]` | Storage key per `(schoolId, TA, jenjang, kelas, rombel)`; baris siswa: `SiswaItem.id` (e.g. `siswa_1`, `siswa_imp_<ts>_<idx>`) | `schoolId` + scope kelas; sinkron 1:1 ke `KelasHarianData.daftarSiswa` | `id`, `noUrut`, `nis`, `nisn?`, `nama`, `jenisKelamin`, `statusAktif?` (`aktif` / `pindah_rombel` / `keluar`), `rombelAsal?`, `rombelTujuan?`, `tanggalMutasi?`, `catatanMutasi?`, `isSimulated`, `dataSource` | Dibagi lintas seluruh mapel & semester dalam `(schoolId, TA, kelas, rombel)` yang sama | **Aktif** | `src/utils/rosterStorage.ts:15-251`, `src/types/kelasHarian.ts:1-15`, `src/utils/storageIdentity.ts:189-192` |
| **CP (Learning Outcomes)** | `SavedCPEntry` map (`asesmerdeka_cp_v2`) | Key map `buildCPScopeKey` (`school_jnj_mpl_fas`) + `SavedCPEntry.id` | `schoolId`, `mataPelajaran`, `jenjang`, `fase`, `cpEntryId` di `CustomTPItem.referensiCP` | `elemenCP`, `teksCP`, `asalCP`, `statusVerifikasi`, `terverifikasiResmi`, `analisisTersimpan?` | 1 CP Fase -> banyak `CustomTPItem` | **Aktif** | `src/utils/cpStorage.ts:51-71`, `src/utils/storageIdentity.ts:219-229` |
| **Learning Objectives (TP & Sub-TP)** | `CustomTPItem[]` & `SubTPItem[]` (`asesmerdeka_custom_tp_v2` map; legacy `asesmerdeka_custom_tp_map_v1`) | Key map `buildCustomTPScopeKey` + `CustomTPItem.id` (`tpid_*` imutabel) + `SubTPItem.id` | `referensiCP.cpEntryId?`, `analisisCPId?`, `sourceTopicId?` | `id`, `legacyTpId?`, `kode`, `elemen`, `materiPokok`, `tujuanPembelajaran`, `buktiKetercapaian?[]`, `kktpMinTuntas?`, `subTP?: SubTPItem[]`, `alokasiJP`, `statusReview?` | 1 TP -> banyak Sub-TP; direferensikan oleh `nilaiFormatif[tp.id]`, `BuktiAsesmenSubTP.tpId`, `RiwayatRemedialItem.tpId`, `JurnalMengajarItem.tpId` | **Aktif** (`v2`), **Deprecated** (`map_v1`) | `src/utils/schoolProfileStorage.ts:14-101, 174-175`, `src/utils/storageIdentity.ts:398-441` |
| **ATP, Prota, Promes, Kalender, JP** | `PhaseATPPlan` (`asesmerdeka_atp_v2`), `ProtaDokumen` (`asesmerdeka_prota_v2__*`), `PromesDokumen` (`asesmerdeka_promes_v2__*`), `SemesterAcademicCalendar` (`asesmerdeka_kalender_v2__*`), `SubjectJPConfig` (`asesmerdeka_jp_v2__*`) | Key map / key V2 ter-scope + `id` dokumen | `orderedTpIds[]`, `allocations[].tpId`, `cpEntryIds[]` | Pengurutan TP lintas semester dalam satu fase dan alokasi JP | Konsumsi daftar TP; tidak menyimpan nilai siswa | **Aktif** | `src/utils/atpStorage.ts:22-73`, `src/utils/storageIdentity.ts:299-348` |
| **Gradebook Bundle (Kelas Harian)** | `KelasHarianData` (`asesmerdeka_harian_v2__<classScope>__mpl_<mapel>__<sem1\|sem2>`; legacy `asesmerdeka_harian_*`) | Storage key V2 per `(schoolId, TA, jenjang, kelas, rombel, mapel, semester)` | Mengikat `daftarSiswa`, `daftarNilai`, `daftarPresensi`, `daftarJurnal` dalam 1 JSON | `rombel`, `mataPelajaran`, `semester`, `tahunAjaran`, `isSimulated`, `dataSource`, `verifiedActualAt`, `bobotNilai?: BobotNilaiKebijakan`, `archivedSiswa?`, `daftarSiswa[]`, `daftarPresensi[]`, `daftarJurnal[]`, `daftarNilai[]` | Entitas kontainer utama modul Nilai, Presensi, dan Jurnal per rombel+mapel+semester | **Aktif** (`v2`), **Legacy Fallback** (`asesmerdeka_harian_*`) | `src/types/kelasHarian.ts:213-234`, `src/utils/kelasHarianStorage.ts:86-94`, `src/utils/storageIdentity.ts:197-201` |
| **Assessment Results & Report Data (Nilai Siswa)** | `NilaiSiswaItem` & `BobotNilaiKebijakan` (embedded array `KelasHarianData.daftarNilai[]`) | `siswaId` (unik per siswa dalam dokumen `KelasHarianData`) | `siswaId` -> `SiswaItem.id`; keys `nilaiFormatif{}` -> `CustomTPItem.id` (atau fallback `tp.kode`) | `siswaId`, `nama`, `nis`, `nisn?`, `nilaiFormatif{tpId_or_kode}`, `nilaiSTS`, `nilaiSAS`, `nilaiPraktik?`, `nilaiAkhir`, `predikatKKTP`, `statusNilai` (`belum_dinilai` / `sebagian` / `lengkap`), `deskripsiRapor`, `catatanGuru?`, `statusRapor` (`belum_lengkap` / `draf` / `siap_diperiksa` / `final`), `finalizedAt?`, `buktiAsesmenSubTP?[]`, `riwayatRemedial?[]` | 1 baris per siswa aktif/arsip pada mapel & semester bersangkutan | **Aktif** | `src/types/kelasHarian.ts:184-211`, `src/utils/kelasHarianStorage.ts:237-321` |
| **Evidence of Learning** | `BuktiAsesmenSubTP[]` (embedded dalam `NilaiSiswaItem.buktiAsesmenSubTP`) | `id` (contoh `bukti_<hash>_<ts>` atau `reassess_<hash>_<ts>`) | `tpId`, `subTpId?`, `siswaId?`, `remedialRecordId?`, `originalEvidenceId?`, `asesmenId?`, `lkpdId?`, `jurnalId?`, `rangkumanId?` (field ID modul saat ini opsional & belum diisi UI) | `jenisBukti` (`tes` / `lkpd` / `praktik` / `proyek` / `observasi`), `tanggal`, `sumberBukti` (`asesmen` / `lkpd` / `jurnal` / `praktik` / `input_guru`), `peranBukti?` (`awal` / `reassessment`), `skor?`, `skalaSkor?`, `statusKetercapaian?`, `indikatorYangDiamati`, `catatanGuru?`, `catatanMiskonsepsi?`, `createdAt?`, `updatedAt?` | N bukti -> 1 siswa -> 1 TP (dan opsional 1 Sub-TP); dikonsumsi `learningMasteryEngine.ts` & `remedialTrackingEngine.ts` | **Aktif** | `src/types/kelasHarian.ts:65-114`, `src/components/harian/StudentEvidenceModal.tsx:98-129`, `src/utils/remedialTrackingEngine.ts:845-1067` |
| **KKTP (Kriteria Ketercapaian)** | Tidak punya tabel terpisah; disimpan berhierarki pada `CustomTPItem.kktpMinTuntas`, `BobotNilaiKebijakan.kktpMinTuntas`, `SchoolProfile.kktpMinTuntas` | Properti angka `1..100` (default `DEFAULT_KKTP_MIN_TUNTAS = 71`) | Terikat pada TP / kebijakan kelas / profil sekolah | `kktpMinTuntas`, `ambangKelasTindakLanjutPersen` (default `30`), serta kalkulasi dinamis `DynamicKKTPBands` (`sangatBaikMin`, `minTuntas`, `cukupMin`) | Mengendalikan predikat nilai akhir (`computeNilaiAkhir`) dan status tuntas TP/Sub-TP (`resolveEffectiveKKTPThreshold`) | **Aktif** | `src/utils/learningMasteryEngine.ts:17-24, 136-160`, `src/utils/kelasHarianStorage.ts:161-235` |
| **Remedial & Audit Trail Remedial** | `RiwayatRemedialItem[]` & `RemedialAuditEvent[]` (embedded dalam `NilaiSiswaItem.riwayatRemedial`) | `RiwayatRemedialItem.id`, `RemedialAuditEvent.id` | `tpId`, `subTpIds?[]`, `attemptAwalId?`, `originalEvidenceId?`, `reassessmentEvidenceId?` | `tanggalIntervensi`, `jenisIntervensi`, `hasilSebelum`, `hasilSesudah`, `statusTindakLanjut`, `auditTrail[]` | Melacak tindak lanjut siswa di bawah KKTP dan menghubungkan bukti awal <-> reassessment | **Aktif** | `src/types/kelasHarian.ts:116-182`, `src/utils/remedialTrackingEngine.ts:845-1067` |
| **Attendance** | `PresensiPertemuan[]` (embedded dalam `KelasHarianData.daftarPresensi`) | `PresensiPertemuan.id` (`pertemuanKe` 1..16+) | Key map `statusMap[siswaId]` -> `SiswaItem.id` | `pertemuanKe`, `tanggal`, `statusMap` (`H` / `S` / `I` / `A`), `statusKeterlaksanaan?` | Direkap oleh `computeAttendanceRecap` untuk ditampilkan di `AutoDeskripsiRaporTab.tsx` (S/I/A & persentase hadir) dan DOCX e-Rapor | **Aktif** | `src/types/kelasHarian.ts:17-26`, `src/utils/rosterStorage.ts:165-180`, `src/components/harian/PresensiTab.tsx` |
| **Teaching Journal** | `JurnalMengajarItem[]` (embedded dalam `KelasHarianData.daftarJurnal`) | `JurnalMengajarItem.id` | `tpId?`, `subTpIds?[]` | `pertemuanKe`, `tanggal`, `tpId?`, `kodeTP`, `materiPokok`, `jumlahJP?`, `statusKeterlaksanaan?` | Referensi keterlaksanaan pembelajaran per TP; **tidak menyimpan skor siswa** | **Aktif** | `src/types/kelasHarian.ts:28-48`, `src/components/harian/JurnalMengajarTab.tsx:82-160` |
| **Instrumen Asesmen & Naskah Ujian (Dokumen)** | `AsesmenDokumen[]` (`asesmerdeka_bank_soal_v2__*`), `NaskahUjianDokumen` (`asesmerdeka_ujian_v2__*`), `LKPDDokumen` (`asesmerdeka_lkpd_v2__*`), `ModulAjarDokumen` (`asesmerdeka_modul_v2__*`) | `doc.id` dalam storage key V2 | `tpIds?[]`, `tpMap?[]`, `subTpIds?[]`, `tpId?`, `tpTerliput[]` | Soal, kunci jawaban, pedoman/rubrik penskoran, `skorMaksimalTotal` | Hanya berisi instrumen/perangkat ajar guru; **tidak menyimpan hasil pengerjaan atau skor per siswa** | **Aktif** (instrumen saja) | `src/types/assessment.ts:164-208`, `src/types/examSemester.ts:28-70`, `src/utils/bankSoalStorage.ts:1-90`, `src/utils/perangkatDraftStorage.ts:118-167`, `src/utils/storageIdentity.ts:253-392` |
| **Projek P5** | `P5ProjectDocument` & `SiswaObservasiP5[]` (React `useState`) | `p5_<tema>_<ts>` (sementara di RAM) | Mencocokkan `nis` siswa (atau 5 data contoh jika kosong), bukan `siswaId`! | `nilaiDimensi: { [dimensi]: 'BB' / 'MB' / 'BSH' / 'SB' }`, `catatanProses` | **Tidak persisten** — ter-reset tiap ganti tema atau reload halaman | **Ephemeral / Non-persisten** | `src/components/p5/P5ProjectView.tsx:43-84`, `src/utils/p5Engine.ts:627-710` |
| **Cloud Sync & Retention Metadata (Server)** | Redis workspace (`asesmerdeka:sync:v1:<CODE>[:genN]:(MAIN\|guru_<HASH>)`), chunks (`:chk:<hash16>`), staging (`:stage:<uploadId>:<idx>`), `workspaceRetention` (`asesmerdeka:workspace:owned_keys:v1:*`) | Redis key per workspace + `revision` OCC | `cleanLicenseCode`, `customerId`, `workspaceGeneration`, `ownerDevices[]` | `teacherPinHash`, `pepperKid`, `securitySchemaVersion`, `revision`, `lastRequestId`, `lastContentHash`, `storageFormat` (`inline` / `chunked_v1`), `chunkRefs[]`, `entries{}` | Menyimpan salinan sinkron seluruh entri `localStorage` yang lolos `ALLOWED_BACKUP_PREFIXES` | **Aktif** | `api/cloud-sync.js:1069-1650, 2961-3002, 3111-3965`, `src/utils/cloudSyncManager.ts` |

### 3.2 Jawaban Audit Modul Nilai yang Sudah Ada (Area 4B, Pertanyaan 1–12)

1. **Bagaimana guru memasukkan nilai saat ini?**
   Guru memasukkan angka bulat `0–100` langsung pada sel tabel di `BukuNilaiTab.tsx` (`handleScoreChange` L134–181 untuk nilai formatif per TP; `handleSumatifChange` L184–239 untuk STS, SAS, dan Praktik) yang diklarifikasi `parseScoreInput` (`Math.round`, dikunci `0..100`, string kosong = `null`). Selain itu, guru dapat menginput catatan/skor bukti belajar per TP/Sub-TP melalui modal `StudentEvidenceModal.tsx` (`handleSubmitEvidence` L98–129) atau reassessment remedial lewat `remedialTrackingEngine.ts:845-1067`.
2. **Di mana nilai disimpan?**
   Nilai tersimpan di `localStorage` dalam array `daftarNilai: NilaiSiswaItem[]` pada dokumen `KelasHarianData` kunci `asesmerdeka_harian_v2__<school>__ta_<ta>__jnj_<jnj>__kls_<kls>__rmb_<rmb>__mpl_<mapel>__<sem1|sem2>` (`src/utils/kelasHarianStorage.ts`, `storageIdentity.ts:197-201`), dan disinkronkan ke Upstash Redis lewat `/api/cloud-sync`.
3. **Bagaimana nilai dikaitkan dengan siswa?**
   Setiap baris `NilaiSiswaItem` memegang `siswaId` yang merujuk `SiswaItem.id`, serta salinan `nama`, `nis`, dan `nisn?`. Sinkronisasi roster (`syncKelasHarianWithClassRoster` di `rosterStorage.ts:182-202`) mencocokkan lewat `siswa.id` dahulu, lalu fallback `${nis}|${nama.toLowerCase()}`.
4. **Bagaimana nilai dikaitkan dengan penilaian?**
   **Belum ada entitas penilaian tersendiri.** Nilai sumatif hanya berupa 3 kolom tetap per siswa (`nilaiSTS`, `nilaiSAS`, `nilaiPraktik`), sedangkan nilai formatif hanya berupa 1 slot angka per TP pada map `nilaiFormatif[tp.id]`. Hanya `BuktiAsesmenSubTP` yang memiliki objek terpisah (`id`, `jenisBukti`, `sumberBukti`), itupun saat ini belum dikaitkan dengan ID tugas/kuis/ujian spesifik dari UI.
5. **Apakah nilai sudah mempunyai relasi dengan TP?**
   **Ya untuk Formatif & Bukti**, menggunakan `tp.id` imutabel (`setFormatifScoreForTP` L136–159 dengan fallback baca `tp.kode`), serta `tpId` & `subTpId` pada `BuktiAsesmenSubTP`. **Tidak untuk STS, SAS, dan Praktik**: nilai sumatif tidak memiliki pemetaan rincian kontribusi per TP.
6. **Apakah satu penilaian dapat mengukur lebih dari satu TP?**
   **Belum didukung pada data skor.** Satu entri pada `nilaiFormatif` terikat 1:1 ke satu TP; satu `BuktiAsesmenSubTP` hanya memiliki bidang tunggal `tpId: string` (`kelasHarian.ts:88`); dan `nilaiSTS`/`nilaiSAS` hanya menyimpan satu angka agregat tanpa pemecahan skor per TP (meskipun dokumen soal `NaskahUjianDokumen.tpTerliput` dan `AsesmenDokumen.tpIds` mendukung banyak TP).
7. **Apakah nilai mempunyai nilai maksimum atau skala tersendiri?**
   Di grid utama `BukuNilaiTab.tsx:125-131`, skala dikunci menjadi integer `0–100` (tanpa konfigurasi skor maksimal kustom). Di `BuktiAsesmenSubTP` (`kelasHarian.ts:106-107`) dan `remedialTrackingEngine.ts:908`, `skor` dan `skalaSkor` kustom sudah didukung dan dinormalisasi ke `0–100` oleh `normalizeEvidenceScoreToScale100`.
8. **Apakah bobot penilaian sudah didukung?**
   **Didukung sebagian (tingkat komponen besar, bukan tingkat butir penilaian).** `BobotNilaiKebijakan` (`kelasHarian.ts:184-191`) mengatur 4 bobot komponen: `bobotFormatif` (default 50), `bobotSTS` (25), `bobotSAS` (25), dan `bobotPraktik` (0), yang wajib berjumlah `100` (`validateBobotKebijakan`, `kelasHarianStorage.ts:194-228`). Namun, seluruh TP di dalam komponen Formatif dirata-ratakan sama rata (tanpa bobot per TP atau per penilaian).
9. **Apakah sudah ada perhitungan nilai akhir?**
   **Ya**, oleh `computeNilaiAkhir` (`src/utils/kelasHarianStorage.ts:237-321`). Rumusnya menghitung `avgFormatif` (rata-rata aritmetika nilai TP yang terisi) lalu merata-ratakan tertimbang dengan `STS`, `SAS`, `Praktik`. Ketika seluruh komponen berbobot terisi (`statusNilai === 'lengkap'`), pembagi adalah `totalPolicyWeight` (100); jika baru terisi sebagian (`'sebagian'`), pembagi adalah `activeWeight` (pro-rata komponen yang ada).
10. **Apakah ada perhitungan ketercapaian TP?**
    **Ya**, terpisah pada `learningMasteryEngine.ts` (`analyzeStudentTPMastery` L469–648 dan `analyzeClassTPMastery`). Menggabungkan `nilaiFormatif` per TP (prioritas pertama) atau rata-rata ternormalisasi bukti awal `buktiAsesmenSubTP`, membandingkannya dengan KKTP hierarkis, serta mengevaluasi Sub-TP dan catatan remedial. **Namun**, bukti asesmen di `buktiAsesmenSubTP` tidak otomatis ikut dihitung dalam `computeNilaiAkhir`!
11. **Apakah nilai dapat diubah dan dihapus?**
    - Pada `BukuNilaiTab.tsx:134-239`, guru dapat mengubah atau mengosongkan (`null` / hapus key) nilai kapan saja, **bahkan secara keliru tetap bisa mengedit ketika `statusRapor === 'final'`** karena tidak ada pengecekan `statusRapor === 'final'` pada handler maupun atribut `disabled` di `<input>`.
    - Pada `StudentEvidenceModal.tsx` & `remedialTrackingEngine.ts:1072-1095`, penghapusan bukti **sudah dilindungi** (`isEvidenceProtectedFromDeletion`) apabila `statusRapor === 'final'` atau bukti tertaut pada catatan remedial.
12. **Apakah perubahan nilai mempunyai audit trail?**
    **Belum untuk nilai umum.** Tidak ada log perubahan untuk `nilaiFormatif`, `nilaiSTS`, `nilaiSAS`, `nilaiPraktik`, `bobotNilai`, maupun perubahan `statusRapor` (`final` <-> `draf`). Audit trail (`RemedialAuditEvent[]`, `kelasHarian.ts:138-146`) hanya tercatat pada aksi dalam modul remedial (`RiwayatRemedialItem`).

**Peta File Modul Nilai Eksisting:**
- **Frontend UI:** `src/components/ClassSemesterHub.tsx`, `src/components/harian/BukuNilaiTab.tsx`, `src/components/harian/StudentEvidenceModal.tsx`, `src/components/harian/AutoDeskripsiRaporTab.tsx`, `src/components/harian/PresensiTab.tsx`, `src/components/harian/ImportSiswaModal.tsx`, `src/components/PaketSupervisiDashboard.tsx`
- **Service / Domain Logic:** `src/utils/kelasHarianStorage.ts`, `src/utils/rosterStorage.ts`, `src/utils/learningMasteryEngine.ts`, `src/utils/remedialTrackingEngine.ts`, `src/utils/schoolProfileStorage.ts`, `src/utils/storageIdentity.ts`, `src/utils/storageMigration.ts`
- **Sync / Persistence / Export:** `src/utils/cloudSyncManager.ts`, `src/utils/cloudSyncPayloadCodec.ts`, `api/cloud-sync.js`, `api/_lib/workspaceRetention.js`, `src/utils/docx/docxKelasHarian.ts`, `src/utils/docxExporter.ts`
- **Test Terkait:** `src/utils/__tests__/task6AcademicRecordsIntegrity.test.ts`, `src/utils/__tests__/task8_3AKktpAndLearningMastery.test.ts`, `src/utils/__tests__/task11_1CoreRemedialTrackingAndReassessment.test.ts`, `src/utils/__tests__/tpIdentityAndIsolation.test.ts`, `src/utils/__tests__/dataSimulationIsolation.test.ts`, `src/utils/__tests__/supervisiExportIntegrity.test.ts`, `src/utils/__tests__/task6_2CloudSyncReliability.test.ts`, `src/utils/__tests__/task6_3CloudSyncSecurityAndConcurrency.test.ts`, `src/utils/__tests__/task12_4_6CloudSyncPayloadReliability.test.ts`, `tests/productionReadiness.test.mjs`

---

## 4. Assessment Source Mapping & Identitas Akademik

### 4.1 Matriks Seluruh Sumber Penilaian Aktual (Area 4C)

| Sumber nilai | Modul asal | Lokasi penyimpanan | Identitas unik | Terhubung ke TP | Status integrasi |
|---|---|---|---|---|---|
| **Nilai Formatif per TP** | `BukuNilaiTab.tsx` (Input inline guru) | `localStorage` (`asesmerdeka_harian_v2__*` -> `daftarNilai[].nilaiFormatif`) | Komposit `(scopeKey, siswaId, tpKey)` | **Ya** (1:1 ke `CustomTPItem.id`, fallback `tp.kode`) | **Terintegrasi langsung** ke `computeNilaiAkhir`, `learningMasteryEngine`, `AutoDeskripsiRaporTab`, DOCX, dan Cloud Sync |
| **Nilai Sumatif (STS, SAS, Praktik)** | `BukuNilaiTab.tsx` (Input inline guru) | `localStorage` (`asesmerdeka_harian_v2__*` -> `daftarNilai[].nilaiSTS/nilaiSAS/nilaiPraktik`) | Komposit `(scopeKey, siswaId, 'STS'\|'SAS'\|'PRAKTIK')` | **Tidak** (nilai agregat tingkat semester/mapel tanpa peta TP) | **Terintegrasi langsung** ke `computeNilaiAkhir`, `AutoDeskripsiRaporTab`, DOCX, dan Cloud Sync |
| **Bukti Asesmen Sub-TP (Tes/LKPD/Praktik/Proyek/Observasi)** | `StudentEvidenceModal.tsx` & `remedialTrackingEngine.ts` | `localStorage` (`asesmerdeka_harian_v2__*` -> `daftarNilai[].buktiAsesmenSubTP[]`) | `BuktiAsesmenSubTP.id` + `(siswaId, tpId, subTpId?, peranBukti)` | **Ya** (`tpId` tunggal + opsional `subTpId`) | **Parsial**: terhubung ke `learningMasteryEngine` & Deskripsi Rapor, **tidak masuk** `computeNilaiAkhir` maupun tabel skor utama `BukuNilaiTab` |
| **Hasil Reassessment Remedial** | `remedialTrackingEngine.ts` (`recordNonDestructiveReassessment`) | `localStorage` (`daftarNilai[].buktiAsesmenSubTP[]` bertanda `peranBukti: 'reassessment'` + `riwayatRemedial[]`) | `reassessmentEvidenceId` / `RiwayatRemedialItem.id` | **Ya** (`tpId` + `subTpIds[]`) | **Parsial (Terisolasi sengaja)**: melacak ketuntasan pasca-remedial dengan audit trail tanpa mengubah nilai awal |
| **Rekap Kehadiran (H/S/I/A)** | `PresensiTab.tsx` | `localStorage` (`asesmerdeka_harian_v2__*` -> `daftarPresensi[]`) | `(pertemuan.id, siswaId)` | **Tidak langsung** (ada `JurnalMengajarItem.tpId` terpisah) | **Terintegrasi** ke `AutoDeskripsiRaporTab` & DOCX sebagai data pendukung rapor |
| **Bank Soal / Generator Asesmen** | `bankSoalStorage.ts` (`AsesmenDokumen`) | `localStorage` (`asesmerdeka_bank_soal_v2__*`) | `AsesmenDokumen.id` + `ButirSoal.id` | **Ya (Instrumen)** (`tpIds[]`, `tpMap[]`, `ButirSoal.tpId`) | **Hanya instrumen/dokumen** — tidak menyimpan nilai siswa; field `BuktiAsesmenSubTP.asesmenId` ada di tipe data tetapi belum pernah diisi oleh UI |
| **LKPD Digital Studio** | `perangkatDraftStorage.ts` (`LKPDDokumen`) | `localStorage` (`asesmerdeka_lkpd_v2__*`) | Storage key `(tpId, preset)` + `LKPDDokumen.id` | **Ya (Instrumen)** (`tpId`, `tpKode`) | **Hanya instrumen/dokumen** — tidak ada pengumpulan jawaban/nilai siswa; `BuktiAsesmenSubTP.lkpdId` belum terisi UI |
| **Naskah Ujian Semester (STS/SAS)** | `examSemesterEngine.ts` (`NaskahUjianDokumen`) | `localStorage` (`asesmerdeka_ujian_v2__*__(sts\|sas)`) | `NaskahUjianDokumen.id` (`__sts` / `__sas`) | **Ya (Instrumen)** (`tpIds[]`, `tpTerliput[]`) | **Hanya naskah cetak & rubrik** — tidak menyimpan skor siswa per butir maupun total |
| **Modul Ajar** | `perangkatDraftStorage.ts` (`ModulAjarDokumen`) | `localStorage` (`asesmerdeka_modul_v2__*`) | Storage key `(tpId, model)` + `ModulAjarDokumen.id` | **Ya (Instrumen)** (`tpId`, `targetSubTP[]`) | **Hanya perencanaan ajar** — berisi rencana asesmen deskriptif, bukan nilai siswa |
| **Projek P5** | `P5ProjectView.tsx` & `p5Engine.ts` | React `useState` (`p5Doc.rekapObservasiSiswa`) | **Tidak persisten** (`p5_<tema>_<ts>`); baris pakai `nis` | **Tidak relevan ke TP mapel** (memetakan ke Dimensi P5) | **Belum terintegrasi & tidak persisten** — reset otomatis saat pindah halaman/tema |
| **Modul Tugas Harian / Kuis Online / CBT Siswa** | *Tidak ditemukan di codebase* | — | — | — | **Tidak tersedia** (verified across `src/` & `api/`) |

### 4.2 Direct Fetch vs Adapter Layer & Sinkronisasi Anti-Duplikasi
- **Direct Read (dengan Adapter Proyeksi):** Nilai yang sudah ada di `KelasHarianData.daftarNilai` (`nilaiFormatif`, `nilaiSTS`, `nilaiSAS`, `nilaiPraktik`, `buktiAsesmenSubTP`, `riwayatRemedial`) berada pada dokumen lokal ter-scope yang sama. Namun untuk masuk ke model Rekap Nilai multi-sumber, tetap dibutuhkan **Adapter Layer** yang memproyeksikan skalar lama maupun bukti asesmen menjadi entri terstandar dengan tag sumber dan hash sumber agar tidak terbaca ganda jika diproyeksikan ulang.
- **Katalog Instrumen (Bank Soal / LKPD / Ujian):** Tidak boleh diperlakukan sebagai sumber *skor otomatis* karena memang belum ada skor siswa di sana; perannya dalam adapter adalah sebagai **sumber metadata definisi penilaian (`AssessmentItem`)** (judul, tipe STS/SAS/Formatif, skor maksimal, dan daftar `tpIds[]`).
- **Jaminan Idempotensi Sinkronisasi:** `remedialTrackingEngine.ts:922-941` telah memberi pola deteksi duplikasi berbasis tanda tangan konten (`matchingExistingReassess`), namun mekanisme itu baru berlaku di reassessment. Modul Rekap Nilai wajib menerapkan natural/idempotency key eksplisit (lihat Bagian 8) supaya proses sinkronisasi ulang dari sumber otomatis tidak pernah menggandakan baris nilai.

### 4.3 Audit Identitas & Relasi Akademik (Area 4D)

| Entitas | Identifier Aktual di Codebase | Tingkat Stabilitas | Evaluasi & Kelemahan |
|---|---|---|---|
| **Siswa** | `SiswaItem.id` (`siswa_1`, `siswa_imp_<ts>_<idx>`), ditambah `nis` (string, bisa kosong `""`) dan `nisn?` | **Sedang (Rentan saat re-import)** | Stabil pada operasi UI normal dan mutasi (`transferStudentRombel` menjaga `student.id`), **tetapi tidak stabil saat impor ulang mode `replace`** di `ImportSiswaModal.tsx:109-115` karena selalu membangkitkan ID `siswa_imp_${Date.now()}_${idx + 1}` baru. |
| **Rombel** | String bebas di `SchoolProfile.rombelAktif` & `daftarRombel[]` + `normalizeNamespaceSegment` | **Sedang** | Mengubah penulisan nama rombel (mis. `VIII A` -> `8A`) mengubah segmen hash `rmb_<hash>` di key `asesmerdeka_roster_v2` dan `asesmerdeka_harian_v2`, memutus keterkaitan kecuali melalui migrasi manual. |
| **Mata Pelajaran** | String `SchoolProfile.mataPelajaranUtama` + `normalizeNamespaceSegment` | **Sedang** | Sensitif terhadap perubahan ejaan nama mapel karena menentukan segmen `mpl_<hash>`. |
| **Tahun Ajaran** | String `SchoolProfile.tahunAjaran` (mis. `2026/2027`) + segmen `ta_<hash>` | **Tinggi** | Terisolasi bersih lintas tahun ajaran di seluruh key V2. |
| **Semester** | Enum `'1 (Ganjil)' \| '2 (Genap)'` -> `sem1` \| `sem2` (`resolveSemesterCode`) | **Tinggi** | Konsisten memisahkan Semester 1 & Semester 2 pada `KelasHarianData`, sementara `ClassRosterRecord` sengaja tidak mengunci semester agar daftar siswa kelas tetap sama sepanjang tahun ajaran. |
| **Penilaian** | *Belum ada entitas ID khusus.* Formatif memakai `tpId`; bukti memakai `BuktiAsesmenSubTP.id`; sumatif hanya memakai tipe kolom (`STS`/`SAS`/`PRAKTIK`) | **Rendah (Missing)** | Menjadi gap utama sebelum guru bisa memiliki lebih dari 1 penilaian dalam satu TP atau mengimpor kolom penilaian kustom dari Excel. |
| **Tujuan Pembelajaran (TP)** | `CustomTPItem.id` (`tpid_*` SHA/FNV32 imutabel, `createImmutableDefaultTPId` / `createCustomImmutableTPId`) + `SubTPItem.id` | **Tinggi** | Edit redaksi atau pengubahan `kode` TP di `ClassSemesterHub.tsx` tetap menjaga `tp.id` imutabel; `legacyTpId` & fallback `tp.kode` menjaga kompatibilitas data lama. |

**Analisis 6 Kasus Tepi (Edge Cases) Identitas & Relasi:**
1. **Siswa Pindah Rombel:** Sudah ditangani baik oleh `transferStudentRombel` (`kelasHarianStorage.ts:1503-1615`) yang mempertahankan `student.id` di rombel tujuan serta menyimpan record historis di `archivedSiswa` & `daftarNilai` rombel asal.
2. **Siswa Tidak Aktif (`keluar` / `pindah_rombel`):** Disimpan pada `archivedSiswa[]`, sementara baris `daftarNilai` dan `daftarPresensi` historis tetap dipertahankan oleh `syncKelasHarianWithClassRoster` (`rosterStorage.ts:170-175, 226-232`). UI Rekap Nilai harus menyaring siswa nonaktif keluar dari target kelengkapan wajib semester berjalan namun tetap mengizinkan pembacaan arsip historisnya.
3. **Perubahan Tahun Ajaran:** Mengisolasi workspace melalui segmen `ta_<hash>`, sehingga nilai tahun lama aman dari penimpaan tahun baru. Belum ada mekanisme *kenaikan kelas / promosi siswa* otomatis lintas TA.
4. **Perubahan Semester:** Memisahkan `asesmerdeka_harian_v2__*__sem1` dan `__sem2` secara bersih sementara roster siswa dibagi (`asesmerdeka_roster_v2__<classScope>`).
5. **Data Penilaian dari Rombel Berbeda:** Terisolasi ketat oleh segmen `rmb_<hash>`. Jika guru mengimpor file Excel gabungan lintas rombel, parser wajib memvalidasi kesesuaian rombel/siswa target agar nilai rombel lain tidak menyusup masuk.
6. **Pencocokan Nama Sama & Kelemahan ID Unik Saat Ini (RISIKO KRITIS):**
   - Pada `syncKelasHarianWithClassRoster` (`rosterStorage.ts:182-193`) dan `applyNewStudentRoster` (`kelasHarianStorage.ts:1278-1286`), ketika `siswa.id` tidak cocok (misalnya akibat re-import `ImportSiswaModal.tsx:109-115` yang selalu mencetak `siswa_imp_<ts>_<idx>`), pencocokan jatuh ke `${nis}|${nama.toLowerCase()}` (pada `rosterStorage.ts`) atau membutuhkan `Boolean(siswa.nis)` dan nama identik (pada `applyNewStudentRoster`).
   - **Dampak fatal:** Apabila guru memiliki dua siswa bernama sama tanpa NIS, fallback `${nis}|${nama}` pada `rosterStorage.ts:186` **menimpa/menukar nilai kedua siswa**, sedangkan jika nama sedikit berbeda ejaan saat impor ulang roster `replace`, `applyNewStudentRoster` menganggap siswa baru dan **menghapus nilai lama siswa tersebut**. Pencocokan Rekap Nilai & Impor Excel **wajib** memakai ID unik (`siswaId` -> `nisn` -> `nis`) dan menandai baris ambigu tanpa ID unik untuk verifikasi manual (tidak pernah mencocokkan diam-diam hanya berdasar `nama`).

---

## 5. TP and KKTP Integration Analysis

### 5.1 Jawaban Audit Relasi TP & KKTP (Area 4E)
- **Bagaimana TP disimpan?** Disimpan ter-scope dalam map JSON `asesmerdeka_custom_tp_v2` (`CustomTPItem[]` dengan field `id`, `kode`, `materiPokok`, `tujuanPembelajaran`, `kktpMinTuntas?`, `subTP?: SubTPItem[]`), dengan fallback ke katalog kurikulum bawaan (`getSemesterCurriculumPlan`).
- **Bagaimana asesmen dikaitkan dengan TP?**
  - Nilai formatif grid terikat langsung memakai key `tp.id` pada `NilaiSiswaItem.nilaiFormatif` (`setFormatifScoreForTP`).
  - Bukti belajar `BuktiAsesmenSubTP` terikat melalui `tpId` dan opsional `subTpId`.
  - Instrumen Bank Soal (`AsesmenDokumen`), Naskah Ujian (`NaskahUjianDokumen`), LKPD (`LKPDDokumen`), dan Jurnal (`JurnalMengajarItem`) menyimpan referensi `tpId`/`tpIds`.
  - `nilaiSTS`, `nilaiSAS`, dan `nilaiPraktik` belum memiliki tautan TP terukur.
- **Apakah satu asesmen dapat terhubung dengan banyak TP?**
  - Pada sisi *dokumen soal* (`AsesmenDokumen.tpIds`, `NaskahUjianDokumen.tpTerliput`), **ya**.
  - Pada sisi *penyimpanan nilai/bukti siswa*, **belum**: `nilaiFormatif` bersifat 1 sel = 1 TP, dan `BuktiAsesmenSubTP` hanya memiliki `tpId: string` tunggal (bukan array `tpIds: string[]`). Satu penilaian yang mengukur 2+ TP saat ini tidak bisa mencatat keterkaitan multi-TP tanpa dipecah manual oleh guru.
- **Apakah sudah tersedia data bukti ketercapaian TP?** **Ya**, melalui `BuktiAsesmenSubTP[]` pada tiap `NilaiSiswaItem`, mendukung bukti ber-skor maupun bukti observasi kualitatif beserta `indikatorYangDiamati` dan `catatanMiskonsepsi`.
- **Apakah sudah tersedia mekanisme analisis ketercapaian?** **Ya**, lengkap pada `src/utils/learningMasteryEngine.ts` (`analyzeStudentTPMastery` L469–648, `analyzeStudentMasteryOverview` L650+, `analyzeClassTPMastery`) dengan 4 status TP (`Tercapai`, `Perlu Bimbingan`, `Belum Dinilai`), deteksi `'Bukti belum cukup'` pada level Sub-TP (`L555`), pemisahan `initialEvidences` vs `reassessmentEvidences`, dan rekomendasi tindak lanjut kelas berbasis ambang `ambangKelasTindakLanjutPersen` (default 30%).
- **Bagaimana KKTP diterapkan?** Menggunakan fungsi terpusat `resolveEffectiveKKTPThreshold` (`learningMasteryEngine.ts:136-148`) secara berurutan: `tp.kktpMinTuntas` -> `bobotPolicy.kktpMinTuntas` -> `schoolProfile.kktpMinTuntas` -> `DEFAULT_KKTP_MIN_TUNTAS (71)`. Interval predikat dihitung proporsional lewat `computeDynamicKKTPBands` (untuk default 71: Sangat Baik 86–100, Baik 71–85, Cukup 61–70, Perlu Bimbingan 0–60).
- **Apakah perhitungan capaian TP sudah tersedia, dan bagaimana perbedaannya dengan Nilai Akhir?**
  Sudah tersedia terpisah — namun terdapat **diskoneksi penting**:
  - `computeNilaiAkhir` (`kelasHarianStorage.ts:237-321`) menghitung **Nilai Akhir mata pelajaran** hanya dari `nilaiFormatif`, `nilaiSTS`, `nilaiSAS`, `nilaiPraktik` (tidak pernah membaca `buktiAsesmenSubTP`).
  - `analyzeStudentTPMastery` (`learningMasteryEngine.ts:482-527`) menghitung **Capaian TP** dengan memprioritaskan `formatifScore` (`nilaiFormatif[tp.id]`) di atas `normalizedEvidenceAvg100` dari `buktiAsesmenSubTP`. Akibatnya, jika guru mengisi beberapa bukti tes/LKPD pada `StudentEvidenceModal`, nilai tersebut tidak otomatis memperbarui kolom formatif maupun Nilai Akhir rapor kecuali guru menghitung manual dan mengetikkannya lagi di `BukuNilaiTab`.
- **Apakah data yang tersedia cukup untuk menghasilkan rekap capaian TP yang valid?**
  **Cukup secara konseptual per TP untuk 1 nilai agregat + bukti awal**, namun **belum cukup** apabila guru menginput beberapa penilaian/tugas per TP di modul Rekap Nilai atau melakukan asesmen sumatif/multi-TP tanpa model perantara yang menautkan rincian penilaian ke `tpIds[]` dan memproyeksikan hasilnya secara konsisten ke `nilaiFormatif` + `buktiAsesmenSubTP`.

### 5.2 Evaluasi Dukungan Aturan Perhitungan Nilai (Bagian 5 Prompt)

| Kebutuhan Aturan Perhitungan | Status di Codebase Aktual | Bukti & Detail Teknis | Kebutuhan di Rekap Nilai |
|---|---|---|---|
| **Normalisasi skala nilai ke 0–100** | **Tersedia Sebagian** | Ada `normalizeEvidenceScoreToScale100(skor, skalaSkor)` di `learningMasteryEngine.ts:457` untuk bukti Sub-TP; tetapi grid `BukuNilaiTab.tsx:125-131` hanya menerima integer `0–100`. | Terapkan normalisasi deterministik `0–100` (dengan opsi pembulatan jelas) untuk setiap `AssessmentItem` bertipe poin/skala bebas maupun impor Excel. |
| **Bobot penilaian** | **Tersedia Sebagian (Tingkat Komponen)** | `BobotNilaiKebijakan` mengatur bobot `Formatif` / `STS` / `SAS` / `Praktik` (total wajib 100%). Belum ada bobot individual per tugas/penilaian dalam komponen yang sama atau antar-TP. | Tambahkan dukungan `weight` opsional per `AssessmentItem` di dalam kategorinya, tetap selaras dengan bobot kebijakan komponen `BobotNilaiKebijakan`. |
| **Nilai kosong** | **Tersedia** | String kosong di `BukuNilaiTab` disimpan sebagai `null` (atau hapus key pada `nilaiFormatif`), dibedakan tegas dari angka `0`. `computeNilaiAkhir` menghitung pro-rata `activeWeight` saat status `'sebagian'`. | Pertahankan `0 != empty`; tandai sel `empty` sebagai belum dinilai pada pemeriksaan kelengkapan nilai. |
| **Status tidak mengikuti (absent)** | **MISSING** | Hanya ada `number` atau `null` pada `NilaiSiswaItem`. `PresensiTab` mencatat status kehadiran pertemuan (`A`/`S`/`I`), tetapi tidak terhubung ke status keikutsertaan penilaian tertentu. | Tambahkan status eksplisit `'absent'` (`tidak_mengikuti`) agar siswa yang absen pada ujian/tugas terbedakan dari sel lupa diisi dan muncul di daftar susulan/kelengkapan. |
| **Status dikecualikan (exempt)** | **MISSING** | Tidak ada mekanisme pengecualian siswa tertentu (mis. mutasi masuk tengah semester atau disabilitas/program khusus) dari perhitungan penyebut penilaian. | Tambahkan status `'exempt'` (`dikecualikan`) yang secara resmi mengeluarkan penilaian tersebut dari penyebut nilai siswa dan menandainya lengkap di pemeriksaan kelengkapan. |
| **Perhitungan nilai akhir** | **Tersedia** | `computeNilaiAkhir` (`kelasHarianStorage.ts:237-321`), namun mengabaikan `buktiAsesmenSubTP` dan status `absent`/`exempt`. | Perluas mesin perhitungan agar mengagregasi `ConsolidatedGradeEntry` sesuai kategori/bobot penilaian dan menyinkronkan proyeksi `NilaiSiswaItem.nilaiAkhir`. |
| **Perhitungan capaian TP** | **Tersedia** | `analyzeStudentTPMastery` (`learningMasteryEngine.ts:469-648`) + KKTP dinamis + Sub-TP + reassessment non-destruktif. | Pastikan entri dari Rekap Nilai (otomatis, manual, Excel) yang tertaut ke `tpIds[]` konsisten memperbarui sumber capaian TP tanpa merusak riwayat bukti awal vs remedial. |

---

## 6. Authorization and Security Analysis

### 6.1 Mekanisme Autentikasi & Otorisasi Aktual yang Wajib Dipertahankan
AsesMerdeka tidak memakai model login email/password berbasis RBAC tabel sekolah (`teacher_class_assignments`). Keamanan akses dikontrol pada tiga lapisan yang saling melengkapi:

1. **Otorisasi Lisensi & Kursi Perangkat Server-Side (`/api/cloud-sync` & `/api/activate-license`):**
   - `authorizeCloudSyncRequest` (`api/cloud-sync.js:1929-2170`) memvalidasi setiap request sinkronisasi di sisi server:
     - Menolak kode legacy tidak sah (`PRO-MERDEKA-`, `ASES-`), memvalidasi boundary environment (`validateLicenseEnvironmentBoundary`), memeriksa pencabutan lisensi secara ketat di Redis (`checkLicenseRevocationStrict`), memeriksa provisioning server untuk `RS26`/`RC26`, memeriksa kedaluwarsa (`isLicenseExpired`), penangguhan (`suspended`), status pembayaran, kursi guru sekolah nonaktif (`teacherSeats[].status === 'disabled'`), serta mengikat maksimal perangkat terdaftar (`seatRecord.devices` / `MAX_DEVICES_PER_TEACHER_WORKSPACE = 2`).
     - Memeriksa siklus hidup workspace (`workspaceCleanupState === 'cleaned'` -> HTTP `410`, ketidakcocokan `workspaceGeneration` -> HTTP `409 WORKSPACE_GENERATION_MISMATCH`).
2. **Isolasi Tenant & Proteksi PIN Guru (`api/cloud-sync.js:704-851, 2188-2438`):**
   - Ruang kunci Redis dipartisi per `(licenseCode, workspaceGeneration, tenant)` lewat `buildRedisWorkspaceKey` (`api/cloud-sync.js:1069-1094`):
     - Lisensi Sekolah (`SK26`/`SP26`): wajib mengirim PIN Pribadi / `teacherId` minimal 2 karakter (`guru_<segment>`) sehingga data satu guru terisolasi dari guru lain pada sekolah yang sama, dengan proteksi tabrakan PIN `ownerDevices` maksimal 2 perangkat per workspace guru (`verifyAndUpdateOwnerDevices`, L2332–2385).
     - Lisensi Individu: tersimpan di `:MAIN` yang tetap dikunci dengan hash PIN Guru (`scrypt$v1$` profil OWASP `N=16384, r=8, p=5` + server pepper HMAC SHA-256 `CLOUD_SYNC_PIN_PEPPER`).
   - Proteksi brute force via Lua Redis Rate Limiter (`LUA_RATE_LIMIT_SCRIPT`, maks `8` percobaan gagal / 5 menit -> HTTP `429 Retry-After`).
3. **Otorisasi Klien & Integritas Data (`src/utils/licenseManager.ts` & `schoolProfileStorage.ts`):**
   - `requireActiveLicenseForAction` membatasi ekspor dokumen/ZIP/backup pada akun berlisensi aktif (`docxExporter.ts:43-54`).
   - `isAllowedBackupKey` (`schoolProfileStorage.ts:451-469`) bertindak sebagai allowlist ketat untuk backup & Cloud Sync agar kunci sensitif (`asesmerdeka_user_quota`, `asesmerdeka_quota_sig`, `asesmerdeka_gemini_key`) tidak dapat ditimpa lewat payload Cloud Sync/JSON import.
   - `/api/shared-curriculum` (`api/shared-curriculum.js:26-106`) secara eksplisit menghapus `PII_KEYS` (`namasiswa`, `nisn`, `namaguru`, `nip`, dsb.) — menegaskan bahwa **data siswa dan Rekap Nilai dilarang keras menyentuh endpoint Shared Curriculum**.

### 6.2 Audit Risiko Keamanan, IDOR, dan Manipulasi Request
1. **Model Isolasi Rombel & Mapel:** Pembatasan akses ke kelas/rombel/mapel/siswa saat ini bergantung pada kepemilikan *Workspace Guru* tersebut (1 lisensi individu atau 1 ruang `guru_<segment>` pada lisensi sekolah = pemilik penuh seluruh rombel & mapel di dalam workspace-nya). Belum ada konsep *wali kelas / guru mapel lintas akun dalam satu sekolah yang saling membaca nilai*. Karena itu, seluruh key Rekap Nilai wajib berada dalam namespace `ALLOWED_BACKUP_PREFIXES` sehingga ikut terisolasi otomatis oleh `verifyWorkspaceTenantGuard` & `authorizeCloudSyncRequest` di `/api/cloud-sync` tanpa membuat sistem auth baru.
2. **Temuan Kerentanan Integritas Aktual — Bypass Finalisasi di `BukuNilaiTab.tsx`:** Meskipun `AutoDeskripsiRaporTab.tsx` mengunci editan saat `statusRapor === 'final'`, `BukuNilaiTab.tsx` tetap mengizinkan modifikasi nilai formatif dan sumatif pada siswa berstatus `final`, sekaligus menimpa `nilaiAkhir` dan `deskripsiRapor` tanpa status audit.
3. **Payload Server Cloud Sync Bersifat Opaque:** `api/cloud-sync.js` memvalidasi hak akses workspace dan ukuran payload, namun tidak memvalidasi skema internal tiap key `entries` (kecuali decoding modul ajar & legacy backup). Artinya aturan integritas finalisasi/status harus dijaga ketat di lapisan service klien terpusat (dan di sisi server bila kelak ditambahkan endpoint validasi khusus).
4. **Ancaman Impor & Ekspor Excel (Permukaan Baru pada RN-04 / RN-06):**
   - **CSV / Excel Formula Injection:** Nilai teks yang diawali `=`, `+`, `-`, `@`, `\t`, atau `\r` pada deskripsi guru/nama siswa/catatan jika diekspor ke `.xlsx`/`.csv` tanpa escaping berisiko dieksekusi sebagai formula di aplikasi spreadsheet.
   - **Malformed / Oversized Workbook & Prototype Pollution:** Parsing file `.xlsx` unggahan pengguna di browser harus membatasi ukuran berkas, jumlah baris/kolom, batas timeout, dan menghindari key `__proto__`/`constructor`/`prototype`.
   - **Batas Upload/Workspace Serverless:** `api/cloud-sync.js` menolak transaksi > `1.2 MB` (tanpa chunk) dan total workspace > `12 MB`. Memasukkan file `.xlsx` biner atau audit log tanpa kontrol ukuran akan memicu kegagalan sync (`HTTP 413`).

---

## 7. Gap Analysis

### 7.1 READY (Siap Digunakan)

| ID | Temuan | Deskripsi | Bukti Aktual dari Codebase | Lokasi File | Dampak | Rekomendasi |
|---|---|---|---|---|---|---|
| **R-01** | Isolasi Scope Akademik V2 | Namespace kunci V2 memisahkan data lintas Sekolah, TA, Jenjang, Kelas, Rombel, Mapel, dan Semester memakai hash FNV-1a deterministik. | `buildKelasHarianStorageKeyV2`, `buildRosterStorageKey`, `normalizeNamespaceSegment`. | `src/utils/storageIdentity.ts:61-84, 167-201` | Mencegah kebocoran nilai antar kelas, rombel, semester, atau tahun ajaran. | Gunakan pola prefix & scope builder yang sama untuk kunci persisten Rekap Nilai V2. |
| **R-02** | Identitas TP & Sub-TP Imutabel | TP dan Sub-TP memiliki ID imutabel yang tidak berubah saat redaksi atau nomor kode TP disunting guru, lengkap dengan fallback kode lama. | `createImmutableDefaultTPId`, `createCustomImmutableTPId`, `getFormatifScoreForTP`. | `src/utils/storageIdentity.ts:398-441`, `src/utils/kelasHarianStorage.ts:100-114` | Menjamin pemetaan nilai ke TP tahan terhadap penyuntingan kode/teks TP. | Pertahankan `tp.id` & `subTP.id` sebagai referensi FK utama pada entitas Rekap Nilai. |
| **R-03** | Roster Terpusat & Riwayat Mutasi/Arsip | Roster siswa dibagi lintas mapel/semester dalam `(TA, kelas, rombel)`; pindah rombel dan siswa nonaktif mempertahankan `siswaId` serta nilai lama. | `ClassRosterRecord`, `syncKelasHarianWithClassRoster`, `transferStudentRombel`. | `src/utils/rosterStorage.ts:15-247`, `src/utils/kelasHarianStorage.ts:1503-1615` | Memudahkan rekap nilai lintas semester/mutasi selama `siswaId` dijaga. | Rekap Nilai wajib membaca roster melalui `ClassRosterRecord` / `KelasHarianData` dengan membedakan status `aktif` vs `archivedSiswa`. |
| **R-04** | Engine Capaian TP, KKTP Hierarkis & Remedial | Perhitungan ketuntasan TP/Sub-TP, hierarki ambang KKTP, normalisasi skor bukti, dan riwayat remedial non-destruktif sudah teruji. | `resolveEffectiveKKTPThreshold`, `normalizeEvidenceScoreToScale100`, `analyzeStudentTPMastery`, `recordNonDestructiveReassessment`. | `src/utils/learningMasteryEngine.ts:136-648`, `src/utils/remedialTrackingEngine.ts:845-1067` | Menghindari pembangunan ulang logika KKTP, Sub-TP, dan remedial. | Re-use helper normalisasi, KKTP, dan pola pemisahan bukti awal vs remedial ke dalam mesin Rekap Nilai. |
| **R-05** | Provenance Data Aktual vs Simulasi | Data kelas membedakan `simulation_demo` dari `user_manual`/`user_imported` dan mencegah timpaan demo pada nilai aktual. | `KelasHarianDataSource`, `applySampleScoresSafely`, `confirmSimulationExportIfNeeded`. | `src/types/kelasHarian.ts:213-227`, `src/utils/kelasHarianStorage.ts:821-870` | Melindungi data nilai aktual dari kontaminasi data demo serta memberi label simulasi pada ekspor. | Terapkan gate `confirmSimulationExportIfNeeded` dan flag simulasi yang sama pada ekspor Excel/PDF Rekap Nilai. |
| **R-06** | Cloud Sync Atomic CAS, Chunking & Keamanan PIN | Sinkronisasi Upstash Redis dengan `LUA_ATOMIC_CAS_SCRIPT`, delta & chunked transfer, serta 3-way merge terstruktur per komponen nilai. | `executeWorkspaceWriteCas`, `prepareWorkspaceRecordForCas`, `mergeNilaiLists`. | `api/cloud-sync.js:1400-1650, 2961-3965`, `src/utils/cloudSyncManager.ts:1850-2202` | Fondasi sync serverless lintas perangkat siap menampung entitas V2 baru tanpa membangun API baru. | Integrasikan key V2 Rekap Nilai ke mekanisme allowlist, delta/chunk codec, dan 3-way merge yang ada. |

### 7.2 NEEDS ADAPTATION (Tersedia, Perlu Penyesuaian)

| ID | Temuan | Deskripsi | Bukti Aktual dari Codebase | Lokasi File | Dampak | Rekomendasi |
|---|---|---|---|---|---|---|
| **NA-01** | Skor Formatif Hanya 1 Skalar per TP | `nilaiFormatif` bertipe `{ [kodeTP]: number \| null \| undefined }`, hanya menampung satu angka akhir per TP. | `NilaiSiswaItem.nilaiFormatif` & `setFormatifScoreForTP`. | `src/types/kelasHarian.ts:198`, `src/utils/kelasHarianStorage.ts:136-159` | Tidak dapat menyimpan rincian multi-tugas/kuis/ulangan per TP maupun asal sumbernya (`manual` vs `excel_import` vs `internal_auto`). | Tambahkan ledger ternormalisasi per penilaian yang memproyeksikan ringkasan per TP kembali ke `nilaiFormatif` secara sinkron. |
| **NA-02** | `BuktiAsesmenSubTP` Hanya 1 `tpId` & Referensi Sumber Kosong | Field `asesmenId`/`lkpdId`/`jurnalId` tersedia di tipe, tetapi UI tidak mengisinya dan belum ada array `tpIds[]`. | `StudentEvidenceModal.tsx` memanggil `createBuktiAsesmenEntry` tanpa `asesmenId`/`lkpdId`/`jurnalId`; interface hanya punya `tpId: string`. | `src/types/kelasHarian.ts:86-114`, `src/components/harian/StudentEvidenceModal.tsx:105-121` | Bukti pembelajaran belum menautkan jejak instrumen asal dan tidak mendukung penilaian lintas multi-TP. | Perluas opsional `tpIds?: string[]` & `assessmentItemId?`, lalu lengkapi adapter/UI untuk mengisi referensi instrumen saat relevan. |
| **NA-03** | Diskoneksi `computeNilaiAkhir` & `learningMasteryEngine` | `computeNilaiAkhir` hanya membaca skalar `nilaiFormatif`/`STS`/`SAS`/`Praktik` dan mengabaikan `buktiAsesmenSubTP`; sementara `analyzeStudentTPMastery` mengabaikan `buktiAsesmenSubTP` jika `formatifScore !== null`. | Bandingkan parameter `computeNilaiAkhir` dengan prioritas `if (formatifScore !== null)` di `analyzeStudentTPMastery`. | `src/utils/kelasHarianStorage.ts:237-321`, `src/utils/learningMasteryEngine.ts:505-527` | Penambahan bukti tes/LKPD pada modal bukti dapat menyebabkan angka Nilai Akhir & status Capaian TP tidak selaras. | Satukan alur konsolidasi di `RN-02`: sumber nilai per penilaian diagregasi menjadi skor TP efektif dan Nilai Akhir secara konsisten. |
| **NA-04** | Perluasan Allowlist Sync & 3-Way Merge Cloud | `V2_BACKUP_STORAGE_PREFIXES` dan `cloudSyncManager.ts` saat ini mengenali `asesmerdeka_harian_v2__*` dan `asesmerdeka_roster_v2__*`; key V2 baru otomatis jatuh ke fallback `mergeGenericObjectThreeWay`. | Daftar prefix backup dan logika percabangan merge di `cloudSyncManager.ts`. | `src/utils/storageIdentity.ts:34-59`, `src/utils/schoolProfileStorage.ts:451-469`, `src/utils/cloudSyncManager.ts:2450-2650` | Key baru di luar `ALLOWED_BACKUP_PREFIXES` tidak akan tersinkron ke Cloud, sedangkan merge generik rawan false-conflict pada array entri nilai atau audit trail. | Daftarkan prefix key Rekap Nilai V2 di `V2_BACKUP_STORAGE_PREFIXES` dan buat merge granular by ID (`mergeGradeLedgerThreeWay`, union by `eventId`). |
| **NA-05** | Modul Impor Hanya untuk Roster Teks/CSV | `ImportSiswaModal.tsx` hanya memparsing daftar siswa (`NIS/NISN/Nama/JK`) dari `.csv`, `.tsv`, `.txt`, atau paste clipboard. | `ALLOWED_UPLOAD_EXTENSIONS = ['.txt', '.csv', '.tsv']` & `parseAndValidateStudentImport`. | `src/components/harian/ImportSiswaModal.tsx:14-93`, `src/utils/kelasHarianStorage.ts:1617+` | Tidak bisa mengimpor berkas Excel biner (`.xlsx`/`.xls`) maupun kolom nilai siswa. | Bangun alur `ImportNilaiExcel` terpisah (pada `RN-04`) menggunakan parser spreadsheet sesungguhnya serta validasi identitas siswa & kolom penilaian. |
| **NA-06** | Modul Ekspor Nilai Terbatas pada DOCX & TSV | Ekspor daftar nilai & rapor saat ini hanya menghasilkan `.docx`, TSV clipboard, atau cetak HTML (`window.print()`). | `exportDaftarNilaiToDocx`, `exportRekapRaporToDocx`, `handleCopyAllTSV`. | `src/utils/docx/docxKelasHarian.ts:700-920`, `src/components/harian/AutoDeskripsiRaporTab.tsx:229-242` | Belum memenuhi kebutuhan ekspor `.xlsx` berformat multi-sheet dan `.pdf` siap arsip tanpa bergantung dialog print browser. | Pertahankan ekspor DOCX yang sudah stabil untuk Paket Supervisi, dan tambahkan generator `.xlsx` & `.pdf` khusus pada `RN-06`. |

### 7.3 MISSING (Belum Tersedia)

| ID | Temuan | Deskripsi | Bukti Aktual dari Codebase | Lokasi File | Dampak | Rekomendasi |
|---|---|---|---|---|---|---|
| **M-01** | Sumber Skor Otomatis Modul Lain Belum Ada | Bank Soal, LKPD, Modul Ajar, dan Ujian Semester hanya menghasilkan naskah/dokumen instrumen tanpa pengumpulan skor siswa; tidak ada modul Tugas/Kuis Online siswa. | `AsesmenDokumen`, `LKPDDokumen`, `NaskahUjianDokumen` hanya menyimpan soal, kunci, dan rubrik. | `src/types/assessment.ts:164-208`, `src/types/examSemester.ts:28-70`, `src/utils/bankSoalStorage.ts`, `src/utils/examSemesterEngine.ts` | Tidak ada skor siswa eksternal yang dapat ditarik otomatis saat ini selain proyeksi nilai/bukti yang sudah berada di `KelasHarianData`. | Jujur dalam desain: posisikan Bank Soal/LKPD/Ujian sebagai pembuat *Assessment Definition*, sementara kontrak `sourceType: 'internal_auto'` disiapkan untuk proyeksi internal & modul tugas/kuis masa depan. |
| **M-02** | Entitas Katalog Penilaian (`AssessmentItem`) | Tidak ada model data terstruktur untuk daftar penilaian suatu rombel+mapel+semester (judul, kategori, skala maks, bobot, `tpIds[]`, tautan instrumen). | Tidak ditemukan pada `src/types/` maupun `src/utils/storageIdentity.ts`. | `src/types/kelasHarian.ts` | Guru tidak bisa membuat/menamakan multi-ulangan, tugas proyek, atau kuis terpisah per semester dalam satu Rekap Nilai. | Definisikan `AssessmentItemRecord` sebagai fondasi utama Rekap Nilai pada `RN-01B`. |
| **M-03** | Penanda Sumber Nilai & Metadata Import Batch | Baris skor tidak menyimpan tag asal sumber (`internal_auto`, `manual`, `excel_import`), ID batch impor, nama file, waktu impor, maupun catatan validasi. | `NilaiSiswaItem` hanya menyimpan angka polos di `nilaiFormatif`, `nilaiSTS`, `nilaiSAS`, `nilaiPraktik`. | `src/types/kelasHarian.ts:193-211` | Impor berulang atau sinkronisasi berisiko saling menimpa tanpa bisa melacak sumber nilai terakhir atau asal impornya. | Rancang `ConsolidatedGradeEntry` + `GradeImportBatch` lengkap dengan metadata sumber & batch ID (lihat Bagian 8 & 9). |
| **M-04** | Status Nilai `tidak_mengikuti` & `dikecualikan` | Nilai hanya berupa angka `0..100` atau `null`. Tidak ada pembedaan semantik antara belum dinilai, tidak mengikuti (absen/susulan), dan dikecualikan. | `parseScoreInput` & `computeNilaiAkhir` hanya mengecek `typeof === 'number'`. | `src/components/harian/BukuNilaiTab.tsx:125-131`, `src/utils/kelasHarianStorage.ts:256-296` | Siswa yang dikecualikan tetap terhitung belum lengkap, sedangkan siswa absen tidak terpisah dari sel lupa diisi guru. | Tambahkan enum `gradeStatus: 'scored' \| 'empty' \| 'absent' \| 'exempt'` pada entri nilai terintegrasi. |
| **M-05** | Audit Trail Perubahan Nilai & Finalisasi Kelas | Perubahan nilai formatif/sumatif, perubahan bobot, finalisasi rapor, dan buka-kunci rapor tidak menyisakan riwayat perubahan. | `RemedialAuditEvent` hanya dimiliki `RiwayatRemedialItem`; mutasi di `BukuNilaiTab.tsx` dan `AutoDeskripsiRaporTab.tsx` langsung menimpa objek. | `src/types/kelasHarian.ts:138-146`, `src/components/harian/BukuNilaiTab.tsx:134-265`, `src/components/harian/AutoDeskripsiRaporTab.tsx:293-330` | Sulit mengaudit sengketa perubahan nilai, pembukaan kunci final, atau dampak impor Excel massal. | Bangun `GradeAuditEvent` append-only dengan batas retensi/kompaksi agar ramah kuota Redis (`RN-05`). |
| **M-06** | Library Spreadsheet (`.xlsx`) & PDF | Tidak ada dependency `.xlsx` (`exceljs`/`xlsx`) maupun PDF (`jspdf`/`pdfmake`) di proyek. | Daftar `dependencies` hanya berisi `docx`, `file-saver`, `framer-motion`, `html-to-image`, `jszip`, `lucide-react`, `react`, `react-dom`. | `package.json:13-22` | Ekspor & impor Excel native serta ekspor PDF terstruktur belum bisa dieksekusi sampai pustaka terpasang pada fasenya. | Tambahkan library ter-audit hanya saat mencapai `RN-04` (Excel) dan `RN-06` (PDF), jangan ditambahkan pada `RN-01A/RN-01B`. |
| **M-07** | Pemeriksaan Kelengkapan Lintas Dimensi | Hanya ada `statusNilai` kasar per siswa (`belum_dinilai`/`sebagian`/`lengkap`). Belum ada matriks kelengkapan per penilaian & per TP maupun ringkasan susulan. | `computeNilaiAkhir` hanya mengembalikan 1 boolean `isComplete`. | `src/utils/kelasHarianStorage.ts:284-293` | Guru sulit mendeteksi siswa/TP mana yang nilai buktinya atau penilaiannya belum lengkap sebelum finalisasi. | Bangun layanan completeness check lintas `(penilaian x siswa aktif)` dan `(TP x siswa aktif)` pada `RN-05`. |

### 7.4 RISK (Risiko Data, Keamanan, dan Inkonsistensi)

| ID | Temuan | Deskripsi | Bukti Aktual dari Codebase | Lokasi File | Dampak | Rekomendasi |
|---|---|---|---|---|---|---|
| **RK-01 (Kritis)** | **Bypass Kunci Finalisasi di `BukuNilaiTab.tsx`** | `AutoDeskripsiRaporTab.tsx` memblokir editan saat `statusRapor === 'final'`, tetapi `BukuNilaiTab.tsx` tidak mengecek `statusRapor === 'final'` dan tidak menonaktifkan `<input>`. | `handleScoreChange` (`L134-181`) & `handleSumatifChange` (`L184-239`) tetap menghitung ulang dan menimpa `deskripsiRapor` sambil menjaga tag `'final'`; `<input>` (`L1063-1155`) tanpa prop `disabled`. | `src/components/harian/BukuNilaiTab.tsx:134-239, 1063-1155`, kontras dengan `src/components/harian/AutoDeskripsiRaporTab.tsx:250-291` | **Inkonsistensi fatal:** rapor yang sudah dikunci `final` (berserta `finalizedAt`) bisa berubah nilainya tanpa terdeteksi atau tercatat. | **Blokir segera di `RN-01B`:** buat guard domain `isStudentGradeLocked(item)` agar mutasi nilai menolak baris berstatus `final`, tampilkan badge/disabled state di `BukuNilaiTab.tsx`, dan wajibkan proses buka kunci eksplisit. |
| **RK-02 (Tinggi)** | **Churn `siswaId` Saat Re-Import Roster Mode `replace`** | Impor daftar siswa baru di mode `replace` mencetak ID baru `siswa_imp_<ts>_<idx>` alih-alih mempertahankan `siswa.id` lama jika sudah ada, dan fallback pencocokan `rosterStorage.ts` memakai `${nis}\|${nama}` yang rawan bertabrakan jika NIS kosong. | `ImportSiswaModal.tsx:109-115`; `applyNewStudentRoster` (`kelasHarianStorage.ts:1278-1286`); `syncKelasHarianWithClassRoster` (`rosterStorage.ts:183-193`). | `src/components/harian/ImportSiswaModal.tsx:109-115`, `src/utils/kelasHarianStorage.ts:1278-1286`, `src/utils/rosterStorage.ts:183-193` | Siswa dengan nama sama tanpa NIS dapat tertukar nilainya, atau siswa yang sedikit diedit ejaan namanya saat impor ulang akan kehilangan seluruh nilai sebelumnya! | Stabilkan pencocokan saat impor roster (`RN-01B`): cocokkan `nisn` -> `nis` (non-kosong) sebelum membangkitkan ID baru sehingga mempertahankan `siswa.id` lama, dan jangan pernah fallback nama tanpa `nis`/`nisn` secara diam-diam bila ada kandidat ganda. |
| **RK-03 (Tinggi)** | **Batas Ukuran Workspace Cloud Sync `12 MB`** | `/api/cloud-sync` menolak total workspace > `MAX_TOTAL_WORKSPACE_BYTES = 12_000_000` dan request tunggal > `1_200_000`. | Validasi `rawBytes > MAX_TOTAL_WORKSPACE_BYTES` mengembalikan HTTP 413 di `api/cloud-sync.js`. | `api/cloud-sync.js:59-64, 1405-1415` | Menyimpan riwayat impor Excel mentah (raw rows/file) atau log audit tanpa batas per keystroke untuk 30+ kelas/guru dapat meledakkan kuota 12 MB dan memblokir sync seluruh akun guru. | Jangan simpan binary/raw sheet Excel di Redis; simpan metadata ringkas batch + ringkasan validasi, terapkan debounce audit & batas/kompaksi log audit per ruang kelas. |
| **RK-04 (Sedang-Tinggi)** | **Data Observasi P5 Bersifat Ephemeral & Pakai `nis`** | `P5ProjectView` menyimpan skor dimensi hanya di React `useState` (diregenerasi saat tema/profil berubah) dan `handleUpdateNilaiSiswa` memakai `siswaNis` sebagai kunci. | `useEffect` memanggil `generateP5Document` ulang; `rekapObservasiSiswa` hanya berisi `nis` & `nama`. | `src/components/p5/P5ProjectView.tsx:43-84`, `src/utils/p5Engine.ts:662-678` | Jika nilai P5 kelak ditarik tanpa migrasi, data hilang saat refresh dan salah mencocokkan siswa ber-NIS kosong. | Kecualikan P5 dari sumber nilai otomatis Rekap Nilai mapel; bila kelak dipersistensikan terpisah, wajib gunakan `siswaId` & key V2. |
| **RK-05 (Sedang)** | **Keamanan Parsing & Ekspor Excel (Formula Injection / Malformed File)** | Ekspor sel teks yang diawali karakter formula atau parsing workbook rusak di browser dapat merusak UI atau menimbulkan kerentanan saat dibuka di Excel. | Belum ada utility sanitasi spreadsheet saat ini (baru `ImportSiswaModal` `.csv`/`.tsv`). | `package.json`, `src/components/harian/AutoDeskripsiRaporTab.tsx:229-242` | Eksploitasi CSV/XLSX formula injection pada mesin pengguna atau browser hang saat unggah `.xlsx` korup. | Terapkan prefix sanitasi formula pada string teks saat ekspor, validasi MIME/ekstensi/ukuran/struktur sheet & proteksi `__proto__` saat impor (`RN-04`, `RN-06`). |
| **RK-06 (Sedang)** | **Kendala Serverless Persistence** | Vercel Serverless Functions bersifat stateless; in-memory `Map` seperti `localDevMemoryStore` hanya fallback dev lokal tanpa Redis dan tidak persisten di produksi. | Komentar & fallback di `api/cloud-sync.js:41-57` & `api/shared-curriculum.js:20-21`. | `api/cloud-sync.js:41-57, 1135-1287` | Menyimpan sesi impor Excel atau audit log hanya di variabel global server akan hilang antar-invokasi lambda. | Seluruh data Rekap Nilai persisten wajib ditulis ke `localStorage` V2 + disinkronkan melalui `/api/cloud-sync` ke Upstash Redis (tanpa in-memory state server sebagai sumber kebenaran). |

---

## 8. Recommended Target Architecture

### 8.1 Prinsip Integrasi dengan Modul Eksisting (Single Source of Truth)
1. **Jangan membuat sistem penilaian kedua yang terpisah.** Modul **Rekap Nilai** memposisikan diri sebagai **lapisan konsolidasi dan rincian penilaian (`GradeRecapLedgerV2`)** untuk ruang lingkup yang sama (`schoolId + TA + jenjang + kelas + rombel + mapel + semester`).
2. **Proyeksi Otomatis Dua Arah yang Terkendali:**
   - Hasil perhitungan konsolidasi pada `GradeRecapLedgerV2` (rata-rata penilaian formatif terpetakan ke masing-masing TP, STS, SAS, dan Praktik) secara otomatis **memproyeksikan** nilainya ke `KelasHarianData.daftarNilai` (`nilaiFormatif`, `nilaiSTS`, `nilaiSAS`, `nilaiPraktik`, `nilaiAkhir`, `predikatKKTP`, `statusNilai`).
   - Dengan proyeksi ini, `BukuNilaiTab.tsx`, `AutoDeskripsiRaporTab.tsx`, `learningMasteryEngine.ts`, `PaketSupervisiDashboard.tsx`, dan ekspor DOCX (`docxKelasHarian.ts`) tetap menerima data tunggal yang konsisten tanpa regresi.
   - Nilai yang sudah tersimpan di `KelasHarianData.daftarNilai` sebelum fitur Rekap Nilai diaktifkan dapat diangkat secara non-destruktif (*lazy bootstrap / adapter projection*) menjadi entri awal pada `GradeRecapLedgerV2` agar **tidak ada nilai guru lama yang hilang**.

### 8.2 Arsitektur Penyatuan 3 Sumber Nilai

1. **Sumber Otomatis (`sourceType: 'internal_auto'`) via Adapter Layer:**
   - Setiap entri menyimpan objek referensi sumber: `sourceRef: { module: 'harian_formatif' | 'harian_bukti' | 'remedial_reassessment' | 'future_quiz_task', sourceKey: string, sourceEntityId: string, sourceRecordId: string, sourceVersionHash: string }`.
   - Tidak memutus hubungan dengan sumber asli: apabila bukti/reassessment di sumber asal diperbarui, `sourceVersionHash` mendeteksi selisih dan memperbarui entri otomatis secara deterministik (kecuali bila sudah dikunci `final` atau di-override secara eksplisit oleh guru via input `manual`).
   - Instrumen dari `Bank Soal` / `LKPD` / `Ujian Semester` dapat ditautkan ke `AssessmentItemRecord.linkedInstrumentRef` sebagai katalog instrumen (bukan skor siswa sampai modul pengerjaan siswa tersedia).

2. **Input Manual (`sourceType: 'manual'`):**
   - Ditandai eksplisit dengan `sourceType: 'manual'`, menyimpan `enteredByLabel` (nama/kursi guru), `deviceId`, `updatedAt`.
   - Bila guru menginput nilai manual pada `(siswaId, assessmentItemId)` yang juga memiliki nilai `internal_auto`, sistem **tidak menimpa/menghapus** rekam otomatis asalnya — melainkan menandai entri manual dengan `overrideOfEntryId` (atau menyimpan entri aktif ber-prioritas tinggi) serta mencatat event pada `GradeAuditEvent`.

3. **Impor Excel (`sourceType: 'excel_import'`):**
   - Setiap proses impor menghasilkan satu record `GradeImportBatch` terlebih dahulu di client state untuk **pratinjau & validasi** sebelum di-commit ke ledger:
     - `importBatchId` (unik per eksekusi impor, mis. `imp_<sha256Prefix>_<ts>`)
     - `fileName`, `fileSha256`, `sheetName`, `importedAt`, `importedBy`, `deviceId`
     - `mappingRules` (peta kolom Excel -> `assessmentItemId` + strategi pencocokan siswa)
     - `validationSummary` (`totalRows`, `matchedCount`, `ambiguousCount`, `rejectedCount`, `skippedProtectedCount`, `issues[]`)
   - Setiap sel hasil impor pada `ConsolidatedGradeEntry` menyimpan: `importBatchId`, `siswaId`, `assessmentItemId`, `sourceType: 'excel_import'`, `importedAt`, `importedBy`, dan `validationState`.
   - **Pencocokan Siswa Wajib Berbasis ID Unik:** Urutan resolusi dari baris Excel ke roster kelas (`daftarSiswa` aktif) harus: (1) `siswaId` exact -> (2) `nisn` exact -> (3) `nis` exact. **Dilarang mencocokkan otomatis hanya berdasarkan `nama` siswa**; jika NISN/NIS kosong atau ganda, baris wajib ditandai `ambiguous_student` pada layar pratinjau agar guru memilih siswa target secara manual.

### 8.3 Strategi Deduplication & Composite Natural Key
Mengapa `(siswaId, assessmentItemId)` saja **tidak cukup**? Karena pada codebase aktual, `BuktiAsesmenSubTP` dan `remedialTrackingEngine.ts` sudah mendukung **beberapa jenis bukti per TP/Sub-TP** serta **reassessment non-destruktif** (`peranBukti: 'awal' | 'reassessment'`). Menggabungkan keduanya ke key sempit `(siswaId, assessmentItemId)` akan menimpa bukti awal atau menimpa riwayat sumber otomatis oleh hasil impor Excel.

Oleh karena itu, desain deduplication menggunakan kombinasi key berlapis:
1. **Composite Natural Key Entri Nilai:**
   `(scopeKey, siswaId, assessmentItemId, sourceType, attemptRole, attemptSeq)`
   - `attemptRole`: `'initial' | 'reassessment'` (menjaga nilai awal dan nilai remedial tetap terpisah secara non-destruktif).
   - `attemptSeq`: `1` untuk single-score, atau urutan bukti/percobaan bila satu penilaian mengagregasi multi-bukti.
2. **Idempotency Key Sinkronisasi Sumber Otomatis:**
   `(sourceModule, sourceRecordId, siswaId)`
   - Menjamin sinkronisasi ulang dari sumber otomatis selalu bersifat *idempotent* (update entri yang sama jika `sourceVersionHash` berubah; nol duplikasi jika sama).
3. **Deduplication Key Impor Excel:**
   `(fileSha256, siswaId, assessmentItemId)` + proteksi prioritas sumber:
   - Mengunggah file Excel yang sama dua kali tidak menggandakan nilai ataupun membuat duplikat batch apabila konten & targetnya identik.
   - **Aturan Anti-Timpa (Source Precedence & Safety):**
     - Baris pada siswa berstatus `statusRapor === 'final'` atau kelas terkunci **selalu ditolak/dilewati** oleh sinkronisasi otomatis dan impor Excel.
     - Impor Excel **tidak boleh menimpa otomatis** nilai `internal_auto` yang sudah terisi (default kebijakan: *skip with conflict warning*, kecuali guru mencentang konfirmasi eksplisit di pratinjau yang kemudian menandai entri sebagai override teraudit).
     - Nilai `manual` tetap dibedakan dari nilai `internal_auto` lewat `sourceType` sehingga perubahan nilai di sumber otomatis tetap dapat dideteksi dan ditawarkan kepada guru tanpa kehilangan nilai manual.

### 8.4 Strategi Perhitungan (Nilai Akhir vs Capaian TP)
1. **Normalisasi Skala:** Seluruh input mentah (`rawScore` dengan `maxScore > 0`) dinormalisasi ke skala `0–100` memakai `normalizeEvidenceScoreToScale100(rawScore, maxScore)` yang sudah terverifikasi di `learningMasteryEngine.ts`.
2. **Status Nilai Eksplisit (`gradeStatus`):**
   - `'scored'`: memiliki angka valid `0..100` (nilai `0` tetap dihitung sebagai `0`, tidak pernah dianggap kosong).
   - `'empty'`: belum ada nilai (`rawScore = null`); **terhitung belum lengkap** pada pemeriksaan kelengkapan, dikeluarkan dari pembagi jika kelas menghitung pro-rata sementara (`statusNilai: 'sebagian'`), atau menunggu kelengkapan sebelum finalisasi.
   - `'absent'` (`tidak_mengikuti`): siswa tidak mengikuti penilaian; **ditampilkan sebagai kekurangan/susulan** pada pemeriksaan kelengkapan, dengan opsi kebijakan kelas apakah dihitung `0` saat finalisasi atau memblokir finalisasi sampai diisi/ditangani.
   - `'exempt'` (`dikecualikan`): siswa dibebaskan dari penilaian tersebut; **dikeluarkan sepenuhnya dari penyebut bobot** (sehingga bobot penilaian lain diskalakan proporsional untuk siswa tersebut) dan **dianggap lengkap** pada pemeriksaan kelengkapan.
3. **Pemisahan Nilai Akhir Mapel vs Capaian TP:**
   - **Nilai Akhir Mata Pelajaran:** Dihitung per kategori (`Formatif`, `STS`, `SAS`, `Praktik`). Di dalam kategori, skor tiap `AssessmentItem` (yang tidak berstatus `exempt`/`empty`) dirata-ratakan tertimbang berdasarkan `AssessmentItem.weight` (default 1). Rata-rata tiap kategori lalu dikombinasikan menggunakan `BobotNilaiKebijakan` (`computeNilaiAkhir` yang diperluas) untuk menghasilkan `nilaiAkhir` & `predikatKKTP`.
   - **Capaian TP (`learningMasteryEngine`):** Hanya mengambil `AssessmentItem` dan `BuktiAsesmenSubTP` yang memetakan ke `tpId` / `tpIds[]` (penilaian dengan `tpIds: ['TP1', 'TP2']` berkontribusi pada pengamatan penguasaan masing-masing TP tersebut sesuai bobot/skor ternormalisasinya). Dibandingkan terhadap KKTP efektif TP bersangkutan (`resolveEffectiveKKTPThreshold`) tanpa tercampur rata-rata mapel maupun ketidakhadiran STS/SAS yang tidak memetakan ke TP.

### 8.5 Strategi Sinkronisasi, Serverless Persistence & Keamanan
1. **Serverless Persistence:** Simpan dokumen Rekap Nilai pada `localStorage` V2 dan daftarkan prefix-nya ke `V2_BACKUP_STORAGE_PREFIXES` (`src/utils/storageIdentity.ts`) sehingga seluruh data otomatis ikut mekanisme delta sync, chunking gzip, dan Lua Atomic CAS ke Upstash Redis via `/api/cloud-sync` (tanpa global in-memory state dan tanpa mengubah kontrak otorisasi server).
2. **3-Way Merge Khusus di `cloudSyncManager.ts`:**
   - `assessmentItems` di-merge berdasarkan `AssessmentItemRecord.id`.
   - `entries` di-merge per `ConsolidatedGradeEntry.id` / composite natural key, disusul re-proyeksi ke `NilaiSiswaItem`.
   - `gradeAuditEvents` di-merge **append-only union by `event.id`** diurutkan kronologis berdasarkan `occurredAt` (mengikuti pola `mergeRemedialAuditTrailsThreeWay` pada `cloudSyncManager.ts:1729-1743`).
3. **Kontrol Kuota 12 MB Cloud Sync:** Metadata `GradeImportBatch` tidak menyimpan isi file `.xlsx` mentah atau salinan CSV penuh; dan `asesmerdeka_grade_audit_v2__*` menerapkan kompaksi/retensi aman agar ukuran workspace tidak melampaui `MAX_TOTAL_WORKSPACE_BYTES` (12 MB).
4. **Mekanisme Keamanan:** Pertahankan 100% autentikasi lisensi + `deviceId` + `teacherPinHash` (`scrypt`) di `/api/cloud-sync`, tambahkan guard `assertMutableGradeTarget(item, recapLock)` terpusat untuk menutup bypass `BukuNilaiTab.tsx`, wajibkan alasan (`reason`) pada setiap aksi *unlock* finalisasi + pencatatan audit, sanitasi karakter awalan `=`, `+`, `-`, `@`, `\t`, `\r` saat ekspor spreadsheet, serta lindungi fungsi ekspor dengan `requireActiveLicenseForAction`.

### 8.6 Diagram Arsitektur Target Rekap Nilai

```mermaid
flowchart LR
    S_Auto["Sumber Otomatis / Internal (Bukti Sub-TP, Remedial, & Modul Kuis Masa Depan)"] --> Adapter["Adapter & Source Hasher (sourceType: internal_auto)"]
    S_Manual["Input Manual UI (RekapNilai & BukuNilaiTab)"] --> Guard["Central Lock & Validation Guard (Cek statusRapor != final)"]
    S_Excel["Impor Excel (.xlsx/.csv) + Pencocokan ID Unik (siswaId/NISN/NIS)"] --> BatchVal["Preview, Validasi & Dedup Batch (sourceType: excel_import + BatchID)"]

    Adapter --> Ledger["GradeRecapLedgerV2 (AssessmentItem + ConsolidatedGradeEntry + Composite Key)"]
    Guard --> Ledger
    BatchVal --> Ledger

    Ledger --> Audit["GradeAuditEvent V2 (Append-Only Audit Trail)"]
    Ledger --> Engine["Unified Calculation Engine (Normalisasi 0-100, Bobot, Absent/Exempt)"]

    Engine -->|"Proyeksi Nilai Mapel"| HarianProj["KelasHarianData.daftarNilai (nilaiFormatif, STS, SAS, Praktik, NilaiAkhir)"]
    Engine -->|"Capaian per TP & Sub-TP + KKTP"| Mastery["learningMasteryEngine & AutoDeskripsiRaporTab"]
    Engine --> Exports["Ekspor Excel (.xlsx) & PDF (.pdf) + DOCX Supervisi (Guarded & Sanitized)"]

    Ledger --> CloudSync["cloudSyncManager.ts (3-Way Merge V2) -> /api/cloud-sync -> Upstash Redis"]
    Audit --> CloudSync
    HarianProj --> CloudSync
```

---

## 9. Database Change Proposal (PROPOSAL ONLY — Belum Diterapkan)

> **Catatan Penting:** Bagian ini adalah **usulan rancangan perubahan penyimpanan/schema saja** dan **tidak diterapkan** pada Task `RN-01A`. Sejalan dengan arsitektur aktual AsesMerdeka (`localStorage` V2 + Upstash Redis JSON via `/api/cloud-sync`), usulan utama berbentuk perluasan dokumen V2 dan penambahan 3 koleksi kunci V2 yang hemat payload — menghindari duplikasi struktur yang sudah tersedia pada `KelasHarianData`, `ClassRosterRecord`, dan `CustomTPItem`. Jika pada masa depan AsesMerdeka bermigrasi ke database SQL relasional, pemetaan tabel ekuivalen turut disertakan di sub-bagian 9.5.

### 9.1 Perluasan Kompatibel Mundur pada Struktur Eksisting (Tanpa Breaking Change)

1. **`BuktiAsesmenSubTP` (`src/types/kelasHarian.ts`)** — hindari tabel bukti baru, perluas struktur bukti yang sudah ada:
   - Tambah field opsional `tpIds?: string[]` (tetap pertahankan `tpId: string` sebagai TP primer agar kode lama tetap jalan).
   - Tambah field opsional `assessmentItemId?: string`, `gradeEntryId?: string` untuk menautkan bukti ke katalog penilaian Rekap Nilai.
2. **`NilaiSiswaItem` (`src/types/kelasHarian.ts`)** — tetap berfungsi sebagai *materialized projection* bagi `BukuNilaiTab`, `AutoDeskripsiRaporTab`, dan ekspor DOCX:
   - Tambah field opsional `lastProjectedAt?: string`, `sourceSummary?: { autoCount: number; manualCount: number; excelCount: number }`.
   - Tambah `finalizedBy?: string`, `unlockedAt?: string`, `unlockReason?: string` untuk melengkapi `statusRapor` & `finalizedAt` yang sudah ada.

### 9.2 Usulan Koleksi V2 Baru 1: `asesmerdeka_rekap_ledger_v2__<classScope>__mpl_<mapel>__<sem1|sem2>`
Menyimpan katalog penilaian, entri nilai ternormalisasi lintas 3 sumber, dan metadata penguncian rekap untuk satu `(schoolId, TA, jenjang, kelas, rombel, mapel, semester)`.

| Entitas / Bagian | Field / Kolom | Tipe Data | PK / FK / Constraint / Index | Alasan Kebutuhan |
|---|---|---|---|---|
| **AssessmentItemRecord** (`assessments[]`) | `id` | `string` (UUID / `asmnt_<hash>`) | **PK** dalam scope | Identitas stabil satu penilaian (tugas/kuis/praktik/ulangan/UTS/UAS) |
| | `scopeKey` | `string` | Scope Key Ref -> `KelasHarianData` V2 | Mengikat penilaian ke sekolah, TA, jenjang, kelas, rombel, mapel, semester |
| | `title` | `string` | Indexed / searchable label | Judul penilaian yang tampil di rincian nilai & Excel |
| | `category` | `'formatif' \| 'sts' \| 'sas' \| 'praktik'` | — | Menghubungkan bobot komponen ke `BobotNilaiKebijakan` |
| | `tpIds` | `string[]` | **FK Ref[]** -> `CustomTPItem.id` | Memungkinkan 1 penilaian mengukur >= 1 TP (`tpIds.length >= 1` untuk formatif/praktik) |
| | `subTpIds` | `string[]?` | **FK Ref[]** -> `SubTPItem.id` | Keterlacakan rincian Sub-TP bila spesifik |
| | `maxScore` | `number` (> 0, default 100) | — | Dasar normalisasi skor ke skala 0–100 |
| | `weight` | `number` (> 0, default 1) | — | Bobot relatif penilaian di dalam kategorinya |
| | `dueDate` | `string?` (ISO date) | Sort index | Urutan kronologis & pelacakan kelengkapan |
| | `originType` | `'manual_defined' \| 'internal_instrument' \| 'excel_column'` | — | Membedakan penilaian dari instrumen internal vs kolom impor vs buatan guru |
| | `linkedInstrumentRef` | `{ module: 'bank_soal' \| 'lkpd' \| 'ujian_semester', docId: string }?` | Opsional **FK Ref** | Menautkan katalog penilaian ke dokumen Bank Soal/LKPD/Ujian yang ada |
| | `archived` | `boolean` | — | Soft-delete penilaian agar tidak mematahkan riwayat audit |
| **ConsolidatedGradeEntry** (`entries[]`) | `id` | `string` | **PK** (`grd_<hash>`) | Identitas tunggal satu sel/entri nilai |
| | `assessmentItemId` | `string` | **FK** -> `AssessmentItemRecord.id` | Menghubungkan skor ke definisi penilaian |
| | `siswaId` | `string` | **FK** -> `SiswaItem.id` (wajib ID unik, bukan nama) | Menghubungkan skor ke siswa stabil termasuk riwayat mutasi |
| | `sourceType` | `'internal_auto' \| 'manual' \| 'excel_import'` | Bagian dari Composite Natural Key | Membedakan sumber otomatis, manual, dan impor Excel secara tegas |
| | `attemptRole` | `'initial' \| 'reassessment'` | Bagian dari Composite Natural Key | Menjamin bukti remedial tidak menimpa nilai awal |
| | `attemptSeq` | `number` (default 1) | Bagian dari Composite Natural Key | Mendukung lebih dari satu bukti dalam penilaian bertipe multi-bukti |
| | `gradeStatus` | `'scored' \| 'empty' \| 'absent' \| 'exempt'` | — | Memisahkan angka 0, kosong, tidak mengikuti, dan dikecualikan |
| | `rawScore` | `number \| null` | — | Nilai mentah sesuai `maxScore` penilaian atau input Excel |
| | `normalizedScore100` | `number \| null` | Derived cached `0..100` | Mempercepat agregasi Nilai Akhir dan Capaian TP |
| | `sourceRef` | `{ module: string, sourceRecordId: string, sourceVersionHash: string }?` | **Unique Idempotency Key** bila `internal_auto`: `(module, sourceRecordId, siswaId)` | Menjamin sinkronisasi otomatis idempoten dan mendeteksi perubahan sumber asal |
| | `importBatchId` | `string?` | **FK** -> `GradeImportBatch.id` (wajib saat `sourceType === 'excel_import'`) | Melacak batch impor Excel asal nilai |
| | `overridesEntryId` | `string?` | Self-FK -> `ConsolidatedGradeEntry.id` | Bila manual menimpa/mengganti nilai otomatis tanpa menghapus rekam otomatis asal |
| | `enteredBy`, `deviceId`, `updatedAt`, `notes?` | `string` | Metadata | Keterlacakan siapa, dari perangkat mana, dan kapan nilai diubah |
| **Unique & Lookup Constraints** | `uk_natural_entry` | Composite Unique | `(assessmentItemId, siswaId, sourceType, attemptRole, attemptSeq)` | Mencegah duplikasi entri pada satu penilaian & sumber yang sama |
| | `uk_auto_source` | Partial Unique | `(sourceRef.module, sourceRef.sourceRecordId, siswaId)` saat `internal_auto` | Mencegah sinkronisasi ulang otomatis menggandakan baris |
| **RecapFinalizationRecord** (`finalization`) | `classLockStatus`, `lockedAt`, `lockedByDeviceId`, `unlockCount` | Object | Terikat 1:1 dengan `scopeKey` | Mendukung kunci finalisasi tingkat rekap kelas selain `statusRapor` per siswa |

### 9.3 Usulan Koleksi V2 Baru 2: `asesmerdeka_import_batch_v2__<classScope>__mpl_<mapel>__<sem1|sem2>`
Menyimpan riwayat metadata batch impor Excel (ringkas tanpa payload biner/baris mentah berkas untuk menjaga ukuran di bawah `12 MB` batas Cloud Sync).

| Field / Kolom | Tipe Data | PK / FK / Constraint | Alasan Kebutuhan |
|---|---|---|---|
| `id` (`importBatchId`) | `string` (`imp_<sha8>_<ts>`) | **PK** | Identitas unik tiap sesi impor Excel |
| `scopeKey` | `string` | Scope Key Ref -> kelas+mapel+sem | Isolasi riwayat impor per kelas/mapel/semester |
| `fileName`, `fileSha256`, `sheetName` | `string` | Unique check cepat `(fileSha256)` per scope | Mendeteksi pengunggahan ulang file Excel yang sama persis |
| `importedAt`, `importedBy`, `deviceId` | `string` | — | Memenuhi syarat audit sumber impor (waktu & pengguna/perangkat) |
| `mappedAssessmentIds` | `string[]` | **FK Ref[]** -> `AssessmentItemRecord.id` | Daftar penilaian yang disentuh oleh batch impor ini |
| `rowStats` | `{ total, imported, updated, skippedConflict, skippedLocked, invalid }` | Object | Ringkasan hasil validasi pra/pasca-impor |
| `validationIssuesSummary` | `Array<{ rowNumber, rawIdentifier, reason }>` (dibatasi <= 100 item sampel) | Array terkompresi | Menampilkan laporan baris bermasalah tanpa meledakkan payload Redis |

### 9.4 Usulan Koleksi V2 Baru 3: `asesmerdeka_grade_audit_v2__<classScope>__mpl_<mapel>__<sem1|sem2>`
Log append-only khusus riwayat perubahan nilai, bobot, impor, dan finalisasi.

| Field / Kolom | Tipe Data | PK / FK / Constraint / Kebijakan | Alasan Kebutuhan |
|---|---|---|---|
| `id` (`eventId`) | `string` (`gaud_<hash>_<ts>`) | **PK** (juga kunci deduplikasi 3-way merge) | Memastikan penggabungan antar-perangkat tidak menduplikasi event |
| `occurredAt` | `string` (ISO timestamp) | Sort Index | Urutan kronologis riwayat perubahan |
| `action` | `'entry_created' \| 'entry_updated' \| 'entry_deleted' \| 'auto_synced' \| 'excel_imported' \| 'weight_changed' \| 'student_finalized' \| 'student_unlocked' \| 'class_finalized' \| 'class_unlocked'` | — | Klasifikasi tindakan yang jelas |
| `actorLabel`, `deviceId` | `string` | — | Identitas pelaku (`Nama Guru` / kursi guru) & perangkat sumber |
| `siswaId?`, `assessmentItemId?`, `importBatchId?` | `string?` | **FK Ref** | Memungkinkan filter riwayat per siswa, per penilaian, atau per batch |
| `beforeSnapshot`, `afterSnapshot` | `{ rawScore?, normalizedScore100?, gradeStatus?, sourceType?, statusRapor? }?` | Object ringkas | Menyimpan nilai sebelum & sesudah secara hemat byte |
| `reason?` | `string?` | Wajib saat `*_unlocked` / override | Akuntabilitas pembukaan kunci rapor atau penimpaan nilai otomatis |
| **Retention / Compaction Cap** | Kebijakan ringkas per scope | Maks mis. `500` event rinci aktif; event lebih tua diarsip ringkas / dipangkas aman | Melindungi batas total Cloud Sync `12 MB` (`RK-03`) |

### 9.5 Pemetaan Relasional Masa Depan (Opsional Jika Bermigrasi ke SQL)
Apabila suatu saat AsesMerdeka menambahkan backend database relasional (mis. PostgreSQL/Supabase), keempat struktur di atas terpetakan langsung 1:1 menjadi tabel SQL:
- `assessment_items` (PK `id`, indeks `(scope_key, category)`, GIN/junction `assessment_item_tps(assessment_item_id, tp_id)`).
- `grade_entries` (PK `id`, FK `assessment_item_id`, FK `student_id`, FK `import_batch_id`, `UNIQUE (assessment_item_id, student_id, source_type, attempt_role, attempt_seq)` serta `UNIQUE (source_module, source_record_id, student_id) WHERE source_type = 'internal_auto'`).
- `grade_import_batches` (PK `id`, indeks `(scope_key, file_sha256, imported_at)`).
- `grade_audit_events` (PK `id`, indeks `(scope_key, occurred_at)`, `(student_id, occurred_at)`).

---

## 10. Implementation Roadmap

Urutan implementasi yang direkomendasikan beserta ketergantungan berbasis bukti audit:

1. **`RN-01A` (Selesai — Task Saat Ini):** Audit arsitektur data, sumber nilai, keamanan, dan pemetaan integrasi.
2. **`RN-01B` — Fondasi Konsolidasi Data, Kontrak Integrasi, dan Perbaikan Defect Kritis:**
   - Mendefinisikan tipe & key V2 `GradeRecapLedgerV2`, `GradeImportBatch`, dan `GradeAuditEvent`.
   - Membangun Adapter Proyeksi dua arah antara `GradeRecapLedgerV2` <-> `KelasHarianData.daftarNilai` (`NilaiSiswaItem` + `BuktiAsesmenSubTP`) sehingga data lama guru tetap utuh tanpa sistem ganda.
   - **Penyesuaian Dependency Berbasis Bukti (Prasyarat Mutlak di `RN-01B`):**
     - Menutup bug bypass finalisasi `BukuNilaiTab.tsx` (`RK-01`) dengan guard domain terpusat sebelum modul UI atau importer baru menyentuh nilai.
     - Menstabilkan retensi `siswa.id` pada `ImportSiswaModal.tsx` / `applyNewStudentRoster` / `syncKelasHarianWithClassRoster` (`RK-02`) agar proses pencocokan ID unik Rekap Nilai tidak rusak oleh impor roster berikutnya.
     - Mendaftarkan prefix key V2 baru pada `V2_BACKUP_STORAGE_PREFIXES` (`storageIdentity.ts`) dan 3-way merge di `cloudSyncManager.ts` sebelum fitur UI dibuat.
3. **`RN-02` — Mesin Perhitungan Nilai dan Capaian TP:**
   - Bergantung pada `RN-01B`. Mengimplementasikan normalisasi `0–100`, pembobotan per `AssessmentItem` + kebijakan komponen `BobotNilaiKebijakan`, penanganan status `'scored' | 'empty' | 'absent' | 'exempt'`, kalkulasi Nilai Akhir terpadu, serta sinkronisasi konsisten antara skor Rekap Nilai dan `learningMasteryEngine.ts` (Capaian TP/Sub-TP + KKTP).
4. **`RN-03` — UI Rekap Nilai, Rincian Penilaian, Capaian TP, dan Input Manual:**
   - Bergantung pada `RN-01B` + `RN-02`. Menyediakan tab/halaman terpadu Rekap Nilai (tampilan Rekap per Siswa, Rincian Penilaian, dan Rekap Capaian TP), pembuatan `AssessmentItemRecord` (opsional menautkan instrumen Bank Soal/LKPD/Ujian), serta input nilai manual berstatus & bertag `manual`.
5. **`RN-04` — Impor Excel dan Validasi:**
   - Bergantung pada `RN-01B` (`siswaId` stabil & batch schema) + `RN-02` + `RN-03`. Pemasangan library parser Excel (mis. `exceljs` atau pustaka teraudit bebas kerentanan prototipe), alur pratinjau kolom & pencocokan ketat `siswaId`/`nisn`/`nis`, deteksi baris duplikat/ambigu, proteksi nilai `internal_auto` & baris `final`, serta pencatatan `GradeImportBatch`.
6. **`RN-05` — Pemeriksaan Kelengkapan, Finalisasi, dan Audit Trail:**
   - Bergantung pada `RN-02` + `RN-03` + `RN-04`. Matriks pemeriksaan kelengkapan per penilaian & per TP (membedakan `empty`, `absent`, dan `exempt`), alur finalisasi & buka-kunci beralasan tingkat kelas/siswa, serta UI penelusuran riwayat `GradeAuditEvent` dengan pembatasan ukuran payload Cloud Sync.
7. **`RN-06` — Ekspor Excel dan Ekspor PDF:**
   - Bergantung pada `RN-02` + `RN-05`. Pemasangan library generator `.pdf` (mis. `pdfmake` atau `jspdf` + `jspdf-autotable`) dan generator `.xlsx` (selaras library `RN-04`), implementasi ekspor multi-sheet (Rekap Akhir, Rincian Penilaian, Capaian TP, Ketidakhadiran) dengan sanitasi formula injection (`RK-05`), penanda data simulasi (`confirmSimulationExportIfNeeded`), serta gate lisensi (`requireActiveLicenseForAction`).
8. **`RN-07` — Integration, Security, Payload Stress, dan Regression Testing:**
   - Verifikasi menyeluruh lintas modul nilai lama (`BukuNilaiTab`, `AutoDeskripsiRaporTab`), ekspor Supervisi ZIP 01–09, skenario mutasi/pindah rombel, bypass lock & Excel injection security tests, serta simulasi 3-way conflict & budget `< 12 MB` di `/api/cloud-sync`.

---

## 11. Test Coverage and Regression Risks

### 11.1 Inventaris Test yang Sudah Tersedia & Verifikasi Eksekusi Audit
Repositori memiliki **54 berkas automated tests** (53 file Vitest di `src/` + 1 suite `tests/productionReadiness.test.mjs`). Pada sesi audit read-only ini, telah dijalankan pengujian relevan yang aman (tanpa menyentuh environment produksi):

- **Vitest Batch 1 — Integritas Nilai, TP/KKTP, Remedial, Simulasi & Cloud Sync Concurrency/Payload (`7 file, 65 test — SELURUHNYA LULUS`):**
  - `src/utils/__tests__/task6AcademicRecordsIntegrity.test.ts` (**23/23 lulus**)
  - `src/utils/__tests__/task8_3AKktpAndLearningMastery.test.ts` (**6/6 lulus**)
  - `src/utils/__tests__/task11_1CoreRemedialTrackingAndReassessment.test.ts` (**4/4 lulus**)
  - `src/utils/__tests__/tpIdentityAndIsolation.test.ts` (**9/9 lulus**)
  - `src/utils/__tests__/dataSimulationIsolation.test.ts` (**7/7 lulus**)
  - `src/utils/__tests__/task6_3CloudSyncSecurityAndConcurrency.test.ts` (**7/7 lulus** — scrypt PIN KDF, rate limit 429, tenant isolation)
  - `src/utils/__tests__/task12_4_6CloudSyncPayloadReliability.test.ts` (**9/9 lulus** — termasuk matriks 8 skenario hingga workspace 4.1 MB tanpa HTTP 413 dan pemulihan konflik 409)
- **Vitest Batch 2 — Reliabilitas Sync, CP/TP, Kualitas Asesmen & Ekspor Supervisi (`4 file, 39 test — SELURUHNYA LULUS`):**
  - `src/utils/__tests__/task6_2CloudSyncReliability.test.ts` (**10/10 lulus**)
  - `src/utils/__tests__/task8_2ACpTpFoundation.test.ts` (**6/6 lulus**)
  - `src/utils/__tests__/task5AssessmentQuality.test.ts` (**18/18 lulus**)
  - `src/utils/__tests__/supervisiExportIntegrity.test.ts` (**5/5 lulus** — verifikasi bundel ZIP 9 DOCX termasuk Nilai & Rapor)
- **Readiness Integration Suite (`npm test` -> `node --test tests/productionReadiness.test.mjs` — `30/30 LULUS`):**
  - Mencakup AUD-004 (migrasi perubahan sekolah), AUD-014 (Nilai Akhir 50/25/25 & Deskripsi Rapor), AUD-205 (anti-injeksi lisensi via backup JSON), AUD-211 (Cloud Sync multi-perangkat & isolasi guru sekolah), AUD-214 (impor siswa menyingkirkan dummy), dan AUD-217 (anti-bypass ekspor).
- **Total Terverifikasi pada Audit Ini:** **134 / 134 kasus uji LULUS (0 gagal, 0 dilewati).**

### 11.2 Cakupan Test yang Masih Kurang (Wajib Ditulis pada RN-01B s/d RN-07)
1. Penegakan kunci `statusRapor === 'final'` pada **semua titik mutasi** termasuk `BukuNilaiTab.tsx` dan UI baru Rekap Nilai.
2. Retensi `siswaId` lintas impor ulang roster mode `replace`/`merge` dan deteksi penolakan baris ambigu (nama kembar tanpa NIS/NISN).
3. Kontrak proyeksi dua arah `GradeRecapLedgerV2` <-> `KelasHarianData.daftarNilai` serta sinkronisasi idempoten sumber `internal_auto`.
4. Deduplication impor Excel (re-upload file yang sama via `fileSha256`, perlindungan terhadap `internal_auto` & siswa `final`, `importBatchId` tracking).
5. Perhitungan status `'absent'` vs `'exempt'` vs `'empty'` vs `'0'`, bobot per penilaian, serta konsistensi antara Nilai Akhir dan Capaian TP/Sub-TP.
6. Pengujian keamanan Excel: CSV/XLSX formula injection (`=CMD`, `+`, `-`, `@`), proteksi prototype pollution, dan batas ukuran file/workspace `< 12 MB` di Cloud Sync (termasuk 3-way merge ledger & audit log).

### 11.3 Risiko Regresi terhadap Modul Eksisting
- **`BukuNilaiTab.tsx` & `computeNilaiAkhir`:** Mengubah struktur `NilaiSiswaItem` tanpa menjaga keselarasan kolom legacy (`nilaiFormatif`, `nilaiSTS`, `nilaiSAS`, `nilaiPraktik`) akan merusak tabel `BukuNilaiTab`, kalkulasi rata-rata kelas, dan `docxKelasHarian.ts`.
- **`AutoDeskripsiRaporTab.tsx`:** Bergantung pada `NilaiSiswaItem` + `computeAttendanceRecap` + `learningMasteryEngine`. Perubahan format `nilaiFormatif` atau status kelengkapan harus mempertahankan generator deskripsi capaian tertinggi/terendah dan alur status e-Rapor.
- **`learningMasteryEngine.ts` & `remedialTrackingEngine.ts`:** Pemisahan bukti awal (`initialEvidences`) vs `reassessmentEvidences` dan integrasi `isEvidenceProtectedFromDeletion` merupakan fitur kritis yang wajib tidak tertimpa oleh sinkronisasi Rekap Nilai.
- **Mutasi Siswa & Roster (`rosterStorage.ts`, `PresensiTab.tsx`):** Penyesuaian ID siswa atau status nonaktif tidak boleh menghilangkan catatan presensi `daftarPresensi` atau arsip nilai `archivedSiswa` pada rombel asal.
- **Paket Supervisi ZIP 01–09 (`docxSupervisi.ts`, `docxKelasHarian.ts`):** Ekspor ZIP akan membatalkan seluruh unduhan bila salah satu builder nilai/rapor gagal; proyeksi data wajib tetap tervalidasi bahkan untuk kelas kosong/simulasi.
- **Cloud Sync (`cloudSyncManager.ts` & `api/cloud-sync.js`):** Penambahan key V2 bervolume besar atau tidak terdaftar di 3-way merge berisiko memicu konflik manual berulang antar-perangkat atau menabrak batas `12 MB` (`HTTP 413`).

---

## 12. Final Verdict

### Keputusan: **`READY WITH CONDITIONS`**

**Alasan Teknis:**
Fondasi domain akademik AsesMerdeka — khususnya isolasi namespace V2 (`storageIdentity.ts`), `tpId` imutabel, shared `ClassRosterRecord` dengan tracking mutasi, `learningMasteryEngine.ts`, `remedialTrackingEngine.ts`, serta Cloud Sync Atomic CAS + 3-way merge — **sudah matang dan teruji (134/134 test relevan lulus)** untuk menjadi landasan fitur **Rekap Nilai** tanpa perlu menulis ulang modul Nilai dari nol.

Namun codebase **belum berstatus `READY FOR IMPLEMENTATION` tanpa syarat** karena empat kondisi arsitektural wajib berikut harus dipatuhi dan diselesaikan tepat pada pembukaan fase `RN-01B`:

1. **Keselarasan Desain Persisten:** Rancangan teknis tidak boleh mengasumsikan tabel SQL atau in-memory server state; seluruh persistensi wajib memakai pola V2 `localStorage` + `V2_BACKUP_STORAGE_PREFIXES` + `cloudSyncManager.ts` 3-way merge -> `/api/cloud-sync` (Upstash Redis) dengan kontrol ukuran ketat di bawah `12 MB`.
2. **Penutupan 2 Defect Fondasi Sebelum Fitur Baru (`RN-01B`):**
   - Menutup bug bypass kunci finalisasi `statusRapor === 'final'` pada `BukuNilaiTab.tsx` melalui guard domain terpusat.
   - Menstabilkan pencocokan & retensi `siswaId` saat impor roster ulang serta mencegah pencocokan diam-diam hanya berdasar nama siswa.
3. **Kejujuran Sumber Otomatis & Kontrak Konsolidasi:** Tidak mengasumsikan skor siswa sudah ada di Bank Soal, LKPD, Ujian Semester, atau P5; membangun `GradeRecapLedgerV2` dengan proyeksi langsung ke `KelasHarianData.daftarNilai` agar selaras antara Rekap Nilai, Buku Nilai, e-Rapor, Supervisi, dan Capaian TP/KKTP.
4. **Penambahan Library Excel/PDF Secara Bertahap & Aman:** Dependensi `.xlsx` dan `.pdf` baru dipasang saat mencapai `RN-04` dan `RN-06` dengan sanitasi formula injection serta validasi berkas.

---
*Laporan ini mengakhiri `TASK RN-01 / RN-01A`. Implementasi `RN-01B` tidak dijalankan sebelum hasil audit ini direview.*
