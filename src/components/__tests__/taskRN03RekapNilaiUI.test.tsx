import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

class LocalStorageMock {
  private store = new Map<string, string>();
  get length() {
    return this.store.size;
  }
  key(index: number) {
    return Array.from(this.store.keys())[index] ?? null;
  }
  getItem(key: string) {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.store.set(String(key), String(value));
  }
  removeItem(key: string) {
    this.store.delete(key);
  }
  clear() {
    this.store.clear();
  }
}

if (typeof globalThis.localStorage === 'undefined') {
  (globalThis as unknown as { localStorage: LocalStorageMock }).localStorage =
    new LocalStorageMock();
}
if (typeof (globalThis as unknown as { window?: unknown }).window === 'undefined') {
  (globalThis as unknown as { window: unknown }).window = globalThis;
}

import type { UserQuota } from '../../types/assessment';
import type { KelasHarianData, NilaiSiswaItem, SiswaItem } from '../../types/kelasHarian';
import type {
  GradeAssessmentDefinition,
  GradeRecapRecord,
} from '../../types/gradeRecapLedger';
import {
  saveCustomTPList,
  type CustomTPItem,
  type SchoolProfile,
} from '../../utils/schoolProfileStorage';
import { saveKelasHarianData } from '../../utils/kelasHarianStorage';
import {
  saveGradeRecapLedger,
  upsertGradeAssessment,
  upsertGradeRecapRecord,
} from '../../utils/gradeRecapLedger';
import { createBuktiAsesmenEntry } from '../../utils/learningMasteryEngine';
import { createImmutableDefaultTPId } from '../../utils/storageIdentity';
import {
  loadRekapNilaiContextSnapshot,
  saveManualAssessmentDefinition,
  saveManualScoreBatch,
} from '../../utils/gradeRecapService';
import { AppSidebar } from '../layout/AppSidebar';
import { getTabHeaderInfo } from '../layout/headerMetadata';
import { RekapNilaiPage } from '../rekap/RekapNilaiPage';
import { RekapSiswaTab } from '../rekap/RekapSiswaTab';
import { RincianPenilaianTab } from '../rekap/RincianPenilaianTab';
import { CapaianTPTab } from '../rekap/CapaianTPTab';
import { KelengkapanTab } from '../rekap/KelengkapanTab';
import { ManualAssessmentModal } from '../rekap/ManualAssessmentModal';
import { ManualScoreEntryModal } from '../rekap/ManualScoreEntryModal';
import { StudentCalculationBreakdownModal } from '../rekap/StudentCalculationBreakdownModal';

function makeProfile(overrides: Partial<SchoolProfile> = {}): SchoolProfile {
  return {
    schoolId: 'sch_rn03_ui',
    instansiDinas: 'Dinas Pendidikan Uji',
    namaSekolah: 'SMPN 1 Uji UI',
    alamatSekolah: 'Jl. Merdeka No. 1',
    jenjang: 'SMP/MTs',
    kelasUtama: '8',
    rombelAktif: 'VIII A',
    daftarRombel: ['VIII A', 'VIII B'],
    mataPelajaranUtama: 'Matematika',
    namaGuru: 'Guru Uji, S.Pd.',
    nipGuru: '199001012020011001',
    namaKepalaSekolah: 'Kepala Sekolah, M.Pd.',
    nipKepalaSekolah: '197001011998011001',
    kotaSekolah: 'Yogyakarta',
    semester: '1 (Ganjil)',
    tahunAjaran: '2026/2027',
    tampilkanTandaTangan: true,
    pakaiFormatKopSekolah: true,
    kktpMinTuntas: 75,
    ...overrides,
  };
}

function makeQuota(): UserQuota {
  return {
    tier: 'pro',
    remainingCredits: 100,
    maxCredits: 100,
    deviceId: 'dev_rn03_ui',
  };
}

function makeTPList(profile = makeProfile()): CustomTPItem[] {
  const base = {
    schoolId: profile.schoolId,
    tahunAjaran: profile.tahunAjaran,
    jenjangFase: 'Fase D (Kelas 7-9 SMP)',
    kelas: profile.kelasUtama,
    semester: profile.semester,
    mataPelajaran: profile.mataPelajaranUtama,
  };
  return [
    {
      id: createImmutableDefaultTPId({ ...base, topicKey: 'aljabar' }),
      kode: 'TP 1',
      elemen: 'Bilangan',
      materiPokok: 'Aljabar Linear',
      tujuanPembelajaran: 'Menyelesaikan persamaan linear satu variabel.',
      arahanRangkuman: 'Aljabar',
      alokasiJP: 4,
      mingguMulai: 1,
      mingguSelesai: 2,
      kktpMinTuntas: 78,
    },
    {
      id: createImmutableDefaultTPId({ ...base, topicKey: 'geometri' }),
      kode: 'TP 2',
      elemen: 'Geometri',
      materiPokok: 'Pythagoras',
      tujuanPembelajaran: 'Menerapkan teorema Pythagoras pada segitiga siku-siku.',
      arahanRangkuman: 'Pythagoras',
      alokasiJP: 4,
      mingguMulai: 3,
      mingguSelesai: 4,
      kktpMinTuntas: 75,
    },
  ];
}

function makeStudents(): SiswaItem[] {
  return [
    {
      id: 'stu_ani',
      noUrut: 1,
      nis: '24101',
      nisn: '0012345601',
      nama: 'Ani Lestari',
      jenisKelamin: 'P',
      statusAktif: 'aktif',
    },
    {
      id: 'stu_budi',
      noUrut: 2,
      nis: '24102',
      nisn: '0012345602',
      nama: 'Budi Santoso',
      jenisKelamin: 'L',
      statusAktif: 'aktif',
    },
    {
      id: 'stu_citra',
      noUrut: 3,
      nis: '24103',
      nisn: '0012345603',
      nama: 'Citra Dewi',
      jenisKelamin: 'P',
      statusAktif: 'aktif',
    },
    {
      id: 'stu_dani',
      noUrut: 4,
      nis: '24104',
      nisn: '0012345604',
      nama: 'Dani Pratama',
      jenisKelamin: 'L',
      statusAktif: 'aktif',
    },
  ];
}

function makeRichKelasHarian(
  profile: SchoolProfile,
  tpList: CustomTPItem[]
): KelasHarianData {
  const students = makeStudents();
  const buktiInitial = createBuktiAsesmenEntry({
    id: 'ev_ui_init_1',
    tp: { id: tpList[0].id, kode: tpList[0].kode },
    jenisBukti: 'tes',
    sumberBukti: 'asesmen',
    peranBukti: 'awal',
    skor: 50,
    skalaSkor: 100,
    indikatorYangDiamati: 'Kuis Bukti TP 1',
    tanggal: '2026-09-01',
  });
  const buktiReassess = createBuktiAsesmenEntry({
    id: 'ev_ui_re_1',
    tp: { id: tpList[0].id, kode: tpList[0].kode },
    jenisBukti: 'tes',
    sumberBukti: 'asesmen',
    peranBukti: 'reassessment',
    originalEvidenceId: 'ev_ui_init_1',
    skor: 80,
    skalaSkor: 100,
    indikatorYangDiamati: 'Reassessment Kuis Bukti TP 1',
    tanggal: '2026-09-08',
  });

  const daftarNilai: NilaiSiswaItem[] = [
    {
      siswaId: 'stu_ani',
      nama: 'Ani Lestari',
      nis: '24101',
      nilaiFormatif: { [tpList[0].id]: 80 },
      nilaiSTS: 85,
      nilaiSAS: 90,
      nilaiAkhir: 85,
      predikatKKTP: 'Baik',
      statusNilai: 'lengkap',
      statusRapor: 'final',
      deskripsiRapor: 'Baik dalam Aljabar Linear.',
      buktiAsesmenSubTP: [buktiInitial, buktiReassess],
    },
    {
      siswaId: 'stu_budi',
      nama: 'Budi Santoso',
      nis: '24102',
      nilaiFormatif: { [tpList[0].id]: 0 },
      nilaiSTS: 0,
      nilaiSAS: null,
      nilaiAkhir: 0,
      predikatKKTP: 'Perlu Bimbingan',
      statusNilai: 'sebagian',
      statusRapor: 'draf',
      deskripsiRapor: '',
    },
    {
      siswaId: 'stu_citra',
      nama: 'Citra Dewi',
      nis: '24103',
      nilaiFormatif: {},
      nilaiSTS: null,
      nilaiSAS: null,
      nilaiAkhir: null,
      predikatKKTP: 'Belum Dinilai',
      statusNilai: 'belum_dinilai',
      statusRapor: 'belum_lengkap',
      deskripsiRapor: '',
    },
    {
      siswaId: 'stu_dani',
      nama: 'Dani Pratama',
      nis: '24104',
      nilaiFormatif: {},
      nilaiSTS: null,
      nilaiSAS: null,
      nilaiAkhir: null,
      predikatKKTP: 'Belum Dinilai',
      statusNilai: 'belum_dinilai',
      statusRapor: 'belum_lengkap',
      deskripsiRapor: '',
    },
  ];

  return {
    rombel: profile.rombelAktif,
    mataPelajaran: profile.mataPelajaranUtama,
    semester: profile.semester,
    tahunAjaran: profile.tahunAjaran,
    isSimulated: false,
    dataSource: 'user_imported',
    verifiedActualAt: '2026-09-10T09:00:00.000Z',
    daftarSiswa: students,
    daftarPresensi: [],
    daftarJurnal: [],
    daftarNilai,
  };
}

describe('TASK RN-03 — Rekap Nilai UI & Manual Score Entry Components', () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
  });

  it('1. Sidebar navigation and HeaderMetadata include Rekap Nilai cleanly and highlight active state', () => {
    const profile = makeProfile();
    const sidebarHtml = renderToStaticMarkup(
      <AppSidebar
        activeTab="rekap_nilai"
        onSelectTab={vi.fn()}
        schoolProfile={profile}
        quota={makeQuota()}
        bankCount={5}
        onOpenClassModal={vi.fn()}
        onOpenSchoolModal={vi.fn()}
        onOpenLicenseModal={vi.fn()}
      />
    );
    expect(sidebarHtml).toContain('Rekap Nilai');
    expect(sidebarHtml).toContain('is-active');

    const headerInfo = getTabHeaderInfo('rekap_nilai', profile, 28, true);
    expect(headerInfo.section).toBe('Kelas Harian');
    expect(headerInfo.title).toBe('Rekap nilai');
    expect(headerInfo.subtitle).toContain('VIII A');
    expect(headerInfo.subtitle).toContain('Matematika');
  });

  it('2. RekapNilaiPage renders safe empty state without fabricating dummy students and never mutates localStorage', () => {
    const profile = makeProfile();
    const beforeLen = globalThis.localStorage.length;

    const emptyHtml = renderToStaticMarkup(
      <RekapNilaiPage
        schoolProfile={profile}
        onUpdateProfile={vi.fn()}
        onOpenClassModal={vi.fn()}
        onNavigateTab={vi.fn()}
        onToast={vi.fn()}
      />
    );

    expect(globalThis.localStorage.length).toBe(beforeLen);
    expect(emptyHtml).toContain('Belum Ada Data');
    expect(emptyHtml).toContain('Belum Ada Data Siswa &amp; Nilai pada Konteks Ini');
    expect(emptyHtml).toContain('Siapkan Daftar Siswa');
    expect(emptyHtml).toContain('Tambah Penilaian');
    expect(emptyHtml).not.toContain('Ani Lestari');
    expect(emptyHtml).toContain('Tahun Ajaran');
    expect(emptyHtml).toContain('Semester');
    expect(emptyHtml).toContain('Mata Pelajaran');
    expect(emptyHtml).toContain('Kelas / Rombel');
  });

  it('3. RekapNilaiPage blocks simulation_demo records from scoring tables and shows explicit simulation guard banner', () => {
    const profile = makeProfile({ schoolId: 'sch_sim_ui' });
    const tpList = makeTPList(profile);
    const simKh = makeRichKelasHarian(profile, tpList);
    simKh.isSimulated = true;
    simKh.dataSource = 'simulation_demo';
    saveKelasHarianData(profile, simKh);

    const simHtml = renderToStaticMarkup(
      <RekapNilaiPage
        schoolProfile={profile}
        onUpdateProfile={vi.fn()}
        onOpenClassModal={vi.fn()}
        onNavigateTab={vi.fn()}
        onToast={vi.fn()}
      />
    );

    expect(simHtml).toContain('Data Simulasi Contoh');
    expect(simHtml).toContain('simulation_demo');
    expect(simHtml).toContain('daftar siswa contoh tidak ditampilkan sebagai hasil Rekap Nilai');
    expect(simHtml).not.toContain('Siswa Bernilai Akhir');
  });

  it('4. RekapNilaiPage renders real class context filters, summary cards, weighting notice, and 4 subtabs', () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);
    const kh = makeRichKelasHarian(profile, tpList);
    saveKelasHarianData(profile, kh);

    const html = renderToStaticMarkup(
      <RekapNilaiPage
        schoolProfile={profile}
        onUpdateProfile={vi.fn()}
        onOpenClassModal={vi.fn()}
        onNavigateTab={vi.fn()}
        onToast={vi.fn()}
      />
    );

    expect(html).toContain('Konsolidasi Rekap Nilai');
    expect(html).toContain('Atur Jenjang / Kelas');
    expect(html).toContain('Siswa Aktif');
    expect(html).toContain('Penilaian Tersedia');
    expect(html).toContain('Siswa Bernilai Akhir');
    expect(html).toContain('Perlu Perhatian');
    expect(html).toContain('TP Punya Bukti');
    expect(html).toContain('Pembobotan aktif:');
    expect(html).toContain('Rekap Siswa');
    expect(html).toContain('Rincian Penilaian');
    expect(html).toContain('Capaian TP');
    expect(html).toContain('Kelengkapan');
    expect(html).toContain('Tambah Penilaian');
    expect(html).toContain('Muat Ulang Data');
  });

  it('5. RekapSiswaTab renders explicit 0, missing dash, absent/exempt/not_assessed badges, final lock, and deduplication notice', () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);
    const kh = makeRichKelasHarian(profile, tpList);
    saveKelasHarianData(profile, kh);

    // Create a multi-TP manual assessment spanning TP 1 & TP 2 and record explicit 0, absent, exempt, not_assessed
    const created = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      input: {
        title: 'Proyek Terpadu 2 TP',
        category: 'proyek',
        assessmentDate: '2026-09-12',
        tpIds: [tpList[0].id, tpList[1].id],
        defaultMaxScore: 100,
        weightInput: '2',
        contributesToFinalGrade: true,
      },
    });
    expect(created.ok).toBe(true);
    const manualAssess = created.assessment!;

    const batchRes = saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: manualAssess.id,
      rows: [
        // stu_ani is finalized -> omit/leave untouched
        {
          siswaId: 'stu_budi',
          scoreStatus: 'scored',
          rawScoreInput: '0',
          notes: 'Skor nol valid',
        },
        {
          siswaId: 'stu_citra',
          scoreStatus: 'absent',
          rawScoreInput: '',
          notes: 'Izin sakit',
        },
        {
          siswaId: 'stu_dani',
          scoreStatus: 'exempt',
          rawScoreInput: '',
          notes: 'Dispensasi',
        },
      ],
    });
    expect(batchRes.ok).toBe(true);

    // Load authoritative RN-02 snapshot (with Ani's granular evidence superseding legacy TP 1 summary, Budi=0, Citra=absent, Dani=exempt)
    const snapshot = loadRekapNilaiContextSnapshot(profile);
    const tabHtml = renderToStaticMarkup(
      <RekapSiswaTab
        snapshot={snapshot}
        onInspectStudent={vi.fn()}
        onOpenScoreEntryForAssessment={vi.fn()}
      />
    );

    expect(tabHtml).toContain('ws-table-wrap');
    expect(tabHtml).toContain('Ani Lestari');
    expect(tabHtml).toContain('Budi Santoso');
    expect(tabHtml).toContain('Citra Dewi');
    expect(tabHtml).toContain('Dani Pratama');
    expect(tabHtml).toContain('Final · Terkunci');
    expect(tabHtml).toContain('Terwakili bukti');
    expect(tabHtml).toContain('Tidak Mengikuti');
    expect(tabHtml).toContain('Dikecualikan');
    expect(tabHtml).toContain('>0<');
    expect(tabHtml).toContain('>—<');
    expect(tabHtml).toContain('Manual');
    expect(tabHtml).toContain('Otomatis');
    expect(tabHtml).toContain('Proyek Terpadu 2 TP');
  });

  it('6. RincianPenilaianTab distinguishes editable manual assessments vs Read-only automatic & Excel assessments and shows student details', () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);
    const kh = makeRichKelasHarian(profile, tpList);
    saveKelasHarianData(profile, kh);

    const created = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      input: {
        title: 'Praktik Manual Bengkel',
        category: 'praktik',
        assessmentDate: '2026-09-14',
        tpIds: [tpList[1].id],
        defaultMaxScore: 50,
        contributesToFinalGrade: false,
        description: 'Latihan keterampilan terapan.',
      },
    });
    expect(created.ok).toBe(true);
    const manualAssess = created.assessment!;

    saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: manualAssess.id,
      rows: [
        {
          siswaId: 'stu_budi',
          scoreStatus: 'scored',
          rawScoreInput: '40',
          notes: 'Bagus',
        },
      ],
    });

    // Add an excel_column assessment & record to verify Excel badge + Read-only lock
    const snapshotBefore = loadRekapNilaiContextSnapshot(profile);
    let ledger = snapshotBefore.ledger;
    const excelAssess: GradeAssessmentDefinition = {
      id: 'assess_excel_tryout',
      title: 'Tryout Excel Eksternal',
      category: 'formatif',
      tpIds: [tpList[0].id],
      defaultMaxScore: 100,
      originType: 'excel_column',
      createdAt: '2026-09-15T10:00:00.000Z',
      updatedAt: '2026-09-15T10:00:00.000Z',
    };
    const aRes = upsertGradeAssessment(ledger, excelAssess);
    expect(aRes.ok).toBe(true);
    ledger = aRes.ledger;
    const recExcel: GradeRecapRecord = {
      id: 'rec_excel_budi',
      siswaId: 'stu_budi',
      contextScopeKey: ledger.context.scopeKey,
      assessmentId: excelAssess.id,
      assessmentTitle: excelAssess.title,
      recordGranularity: 'assessment_record',
      attemptId: 'initial',
      attemptRole: 'initial',
      attemptNumber: 1,
      rawScore: 76,
      maxScore: 100,
      tpIds: [tpList[0].id],
      sourceType: 'excel_import',
      sourceRef: { module: 'excel_import', sourceRecordId: 'row_excel_1' },
      scoreStatus: 'scored',
      importBatchId: 'batch_ui_1',
      importRowKey: 'row_excel_1',
      createdAt: '2026-09-15T10:00:00.000Z',
      updatedAt: '2026-09-15T10:00:00.000Z',
    };
    const rRes = upsertGradeRecapRecord(ledger, recExcel, {
      kelasHarian: kh,
      validSiswaIds: new Set(kh.daftarSiswa.map((s) => s.id)),
      validTpIds: new Set(tpList.map((t) => t.id)),
    });
    expect(rRes.ok).toBe(true);
    saveGradeRecapLedger(profile, rRes.ledger);

    const snapshot = loadRekapNilaiContextSnapshot(profile);
    const rincianHtml = renderToStaticMarkup(
      <RincianPenilaianTab
        snapshot={snapshot}
        highlightedAssessmentId={manualAssess.id}
        onAddManualAssessment={vi.fn()}
        onEditManualAssessment={vi.fn()}
        onOpenScoreEntry={vi.fn()}
        onDeleted={vi.fn()}
        onError={vi.fn()}
      />
    );

    expect(rincianHtml).toContain('Praktik Manual Bengkel');
    expect(rincianHtml).toContain('Khusus Capaian TP');
    expect(rincianHtml).toContain('Input / Edit Nilai');
    expect(rincianHtml).toContain('Ubah Penilaian');
    expect(rincianHtml).toContain('Tryout Excel Eksternal');
    expect(rincianHtml).toContain('Impor Excel');
    expect(rincianHtml).toContain('Nilai otomatis');
    expect(rincianHtml).toContain('Read-only');
    // Expanded assessment record row shows Budi's score 40 / 50
    expect(rincianHtml).toContain('40 / 50');
    expect(rincianHtml).toContain('Awal #1');
  });

  it('7. CapaianTPTab displays independent TP calculations, KKTP hierarchy, reassessment comparison, and non-substituted missing TP', () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);
    const kh = makeRichKelasHarian(profile, tpList);
    saveKelasHarianData(profile, kh);

    const snapshot = loadRekapNilaiContextSnapshot(profile);
    const tpHtml = renderToStaticMarkup(
      <CapaianTPTab snapshot={snapshot} initialSiswaId="stu_ani" />
    );

    expect(tpHtml).toContain('Ringkasan Ketercapaian Kelas per TP');
    expect(tpHtml).toContain('Nilai rata-rata mata pelajaran maupun STS/SAS tidak pernah menggantikan bukti TP yang masih kosong');
    expect(tpHtml).toContain('TP 1');
    expect(tpHtml).toContain('TP 2');
    expect(tpHtml).toContain('KKTP khusus TP');
    // Ani's TP 1 has reassessment 50 -> 80 while TP 2 has zero evidence
    expect(tpHtml).toContain('Reassessment');
    expect(tpHtml).toContain('Awal 50');
    expect(tpHtml).toContain('Tercapai');
    expect(tpHtml).toContain('Belum Ada Bukti');
  });

  it('8. KelengkapanTab renders grouped completeness diagnostics across students without false zero claims', () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);
    const kh = makeRichKelasHarian(profile, tpList);
    saveKelasHarianData(profile, kh);

    const created = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      input: {
        title: 'Tugas Harian Tanpa TP',
        category: 'formatif',
        tpIds: [],
        defaultMaxScore: 100,
        contributesToFinalGrade: true,
      },
    });
    expect(created.ok).toBe(true);
    saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: created.assessment!.id,
      rows: [
        { siswaId: 'stu_budi', scoreStatus: 'absent', rawScoreInput: '' },
        { siswaId: 'stu_citra', scoreStatus: 'exempt', rawScoreInput: '' },
      ],
    });

    const snapshot = loadRekapNilaiContextSnapshot(profile);
    const kelengkapanHtml = renderToStaticMarkup(
      <KelengkapanTab
        snapshot={snapshot}
        onInspectStudent={vi.fn()}
        onOpenStudentTpInspection={vi.fn()}
        onFocusAssessment={vi.fn()}
      />
    );

    expect(kelengkapanHtml).toContain('Belum Ada Nilai Valid');
    expect(kelengkapanHtml).toContain('Tidak Mengikuti');
    expect(kelengkapanHtml).toContain('Dikecualikan');
    expect(kelengkapanHtml).toContain('Asesmen tanpa TP');
    expect(kelengkapanHtml).toContain('Per Penilaian (');
    expect(kelengkapanHtml).toContain('Bukti TP Kosong');
    expect(kelengkapanHtml).toContain('Budi Santoso');
    expect(kelengkapanHtml).toContain('Citra Dewi');
    expect(kelengkapanHtml).toContain('Dani Pratama');
  });

  it('9. ManualAssessmentModal, ManualScoreEntryModal, and StudentCalculationBreakdownModal render authoritative forms, locks, and audit breakdown', () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);
    const kh = makeRichKelasHarian(profile, tpList);
    saveKelasHarianData(profile, kh);

    const created = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      input: {
        title: 'Ujian Praktik Terpadu',
        category: 'praktik',
        assessmentDate: '2026-09-20',
        tpIds: [tpList[0].id, tpList[1].id],
        defaultMaxScore: 40,
        weightInput: '2',
        contributesToFinalGrade: true,
        description: 'Penilaian unjuk kerja manual.',
      },
    });
    expect(created.ok).toBe(true);
    const assess = created.assessment!;

    saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: assess.id,
      rows: [
        {
          siswaId: 'stu_budi',
          scoreStatus: 'scored',
          rawScoreInput: '0',
          notes: 'Belum mengerjakan',
        },
        {
          siswaId: 'stu_citra',
          scoreStatus: 'not_assessed',
          rawScoreInput: '',
        },
      ],
    });

    const snapshot = loadRekapNilaiContextSnapshot(profile);

    // 9a. ManualAssessmentModal (Create & Edit)
    const createModalHtml = renderToStaticMarkup(
      <ManualAssessmentModal
        isOpen={true}
        schoolProfile={profile}
        kelasHarian={kh}
        tpList={tpList}
        existingAssessments={snapshot.ledger.assessments}
        editingAssessment={null}
        onSaved={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(createModalHtml).toContain('Tambah Penilaian Manual');
    expect(createModalHtml).toContain('Simpan &amp; Input Nilai Siswa');
    expect(createModalHtml).toContain('Bobot Penilaian (Opsional)');
    expect(createModalHtml).toContain('TP 1');
    expect(createModalHtml).toContain('TP 2');

    const editModalHtml = renderToStaticMarkup(
      <ManualAssessmentModal
        isOpen={true}
        schoolProfile={profile}
        kelasHarian={kh}
        tpList={tpList}
        existingAssessments={snapshot.ledger.assessments}
        editingAssessment={assess}
        onSaved={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(editModalHtml).toContain('Ubah Penilaian Manual');
    expect(editModalHtml).toContain('Ujian Praktik Terpadu');

    // 9b. ManualScoreEntryModal: explicit 0 preserved, Final locked row, Hapus action on saved record
    const scoreModalHtml = renderToStaticMarkup(
      <ManualScoreEntryModal
        isOpen={true}
        schoolProfile={profile}
        kelasHarian={kh}
        tpList={tpList}
        ledger={snapshot.ledger}
        assessment={assess}
        students={snapshot.activeStudents}
        nilaiByStudentId={snapshot.nilaiByStudentId}
        onSaved={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(scoreModalHtml).toContain('Input Nilai Manual — Ujian Praktik Terpadu');
    expect(scoreModalHtml).toContain('Nilai <strong>0</strong> adalah nilai numerik sah');
    expect(scoreModalHtml).toContain('Pratinjau Dampak Nilai Akhir');
    expect(scoreModalHtml).toContain('value="0"');
    expect(scoreModalHtml).toContain('Final');
    expect(scoreModalHtml).toContain('Hapus');
    expect(scoreModalHtml).toContain('Simpan Nilai Manual');

    // 9c. StudentCalculationBreakdownModal for Ani (finalized, reassessment 50->80, duplicate legacy excluded)
    const aniResult = snapshot.subjectGrades.resultsByStudentId['stu_ani'];
    const aniTp = snapshot.tpAchievements.studentResultsByStudentId['stu_ani'];
    const breakdownHtml = renderToStaticMarkup(
      <StudentCalculationBreakdownModal
        isOpen={true}
        student={snapshot.activeStudents[0]}
        isFinalized={true}
        subjectResult={aniResult}
        tpAchievementsResult={aniTp}
        tpList={tpList}
        onClose={vi.fn()}
      />
    );
    expect(breakdownHtml).toContain('Rincian Perhitungan Nilai — Ani Lestari');
    expect(breakdownHtml).toContain('Nilai Akhir Konsolidasi');
    expect(breakdownHtml).toContain('Masuk Perhitungan');
    expect(breakdownHtml).toContain('Dikecualikan (Duplikat)');
    expect(breakdownHtml).toContain('Dipilih reassessment');
    expect(breakdownHtml).toContain('Capaian Independen per Tujuan Pembelajaran (TP)');
    expect(breakdownHtml).toContain('Tercapai');
  });
});
