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

const mockStorage = new LocalStorageMock();
(globalThis as unknown as { localStorage: LocalStorageMock }).localStorage = mockStorage;
if (typeof (globalThis as unknown as { window?: unknown }).window === 'undefined') {
  (globalThis as unknown as { window: unknown }).window = globalThis;
}

import type { KelasHarianData, SiswaItem } from '../../types/kelasHarian';
import {
  saveCustomTPList,
  type CustomTPItem,
  type SchoolProfile,
} from '../../utils/schoolProfileStorage';
import { saveKelasHarianData } from '../../utils/kelasHarianStorage';
import { createImmutableDefaultTPId } from '../../utils/storageIdentity';
import {
  loadRekapNilaiContextSnapshot,
  saveManualAssessmentDefinition,
  saveManualScoreBatch,
} from '../../utils/gradeRecapService';
import {
  evaluateClassCompletenessAndReadiness,
  finalizeStudentGradeRecap,
} from '../../utils/gradeFinalizationService';
import { RekapNilaiPage } from '../rekap/RekapNilaiPage';
import { RekapExportMenu } from '../rekap/RekapExportMenu';

function snapshotLocalStorageMap(): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < mockStorage.length; i++) {
    const k = mockStorage.key(i);
    if (k !== null) {
      out[k] = mockStorage.getItem(k) ?? '';
    }
  }
  return out;
}

function makeProfile(overrides: Partial<SchoolProfile> = {}): SchoolProfile {
  return {
    schoolId: 'sch_rn06_ui',
    instansiDinas: 'Dinas Pendidikan Uji',
    namaSekolah: 'SMPN 6 Uji UI',
    alamatSekolah: 'Jl. Merdeka No. 6',
    jenjang: 'SMP/MTs',
    kelasUtama: '8',
    rombelAktif: 'VIII A',
    daftarRombel: ['VIII A', 'VIII B'],
    mataPelajaranUtama: 'Matematika',
    namaGuru: 'Ibu Sari, M.Pd.',
    nipGuru: '198801012015012001',
    namaKepalaSekolah: 'Bapak Hendra, M.Pd.',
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
      id: createImmutableDefaultTPId({ ...base, topicKey: 'tp_aljabar' }),
      kode: 'TP 1',
      elemen: 'Bilangan',
      materiPokok: 'Aljabar Linear',
      tujuanPembelajaran: 'Menyelesaikan persamaan linear satu variabel.',
      arahanRangkuman: 'Aljabar',
      alokasiJP: 4,
      mingguMulai: 1,
      mingguSelesai: 2,
      kktpMinTuntas: 75,
    },
  ];
}

function makeStudents(): SiswaItem[] {
  return [
    {
      id: 'stu_ani',
      noUrut: 1,
      nis: '0051',
      nisn: '0011223351',
      nama: 'Ani Lestari',
      jenisKelamin: 'P',
      statusAktif: 'aktif',
    },
    {
      id: 'stu_budi',
      noUrut: 2,
      nis: '0052',
      nisn: '0011223352',
      nama: 'Budi Santoso',
      jenisKelamin: 'L',
      statusAktif: 'aktif',
    },
  ];
}

function makeRealKelas(
  profile: SchoolProfile,
  students = makeStudents()
): KelasHarianData {
  return {
    rombel: profile.rombelAktif,
    mataPelajaran: profile.mataPelajaranUtama,
    semester: profile.semester,
    tahunAjaran: profile.tahunAjaran,
    isSimulated: false,
    dataSource: 'user_imported',
    verifiedActualAt: '2026-09-01T08:00:00.000Z',
    daftarSiswa: students,
    archivedSiswa: [],
    daftarPresensi: [],
    daftarJurnal: [],
    daftarNilai: students.map((s) => ({
      siswaId: s.id,
      nama: s.nama,
      nis: s.nis,
      nisn: s.nisn,
      nilaiFormatif: {},
      nilaiSTS: null,
      nilaiSAS: null,
      nilaiPraktik: null,
      nilaiAkhir: null,
      predikatKKTP: 'Belum Dinilai',
      statusNilai: 'belum_dinilai',
      statusRapor: 'belum_lengkap',
      deskripsiRapor: '',
    })),
  };
}

describe('TASK RN-06 — Rekap Nilai Export UI Components & States', () => {
  beforeEach(() => {
    mockStorage.clear();
  });

  it('1. RekapNilaiPage header renders Ekspor action trigger cleanly without mutating localStorage', () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(
      profile.mataPelajaranUtama,
      profile.kelasUtama,
      profile.semester,
      tpList,
      profile
    );
    const kh = makeRealKelas(profile);
    saveKelasHarianData(profile, kh);

    const beforeStorage = snapshotLocalStorageMap();
    const html = renderToStaticMarkup(
      <RekapNilaiPage
        schoolProfile={profile}
        onUpdateProfile={vi.fn()}
        onOpenClassModal={vi.fn()}
        onNavigateTab={vi.fn()}
        onToast={vi.fn()}
      />
    );

    expect(html).toContain('data-testid="rekap-export-trigger"');
    expect(html).toContain('Ekspor');
    expect(snapshotLocalStorageMap()).toEqual(beforeStorage);
  });

  it('2. RekapExportMenu renders open panel with format options, filters, and accurate labels for draft, mixed, final, simulated, and empty classes without side effects', () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(
      profile.mataPelajaranUtama,
      profile.kelasUtama,
      profile.semester,
      tpList,
      profile
    );

    // 2A. Empty class -> BELUM ADA DATA SISWA & action buttons disabled
    saveKelasHarianData(profile, makeRealKelas(profile, []));
    const emptySnap = loadRekapNilaiContextSnapshot(profile);
    const emptyReport = evaluateClassCompletenessAndReadiness(emptySnap);
    const emptyBefore = snapshotLocalStorageMap();
    const emptyHtml = renderToStaticMarkup(
      <RekapExportMenu
        profile={profile}
        snapshot={emptySnap}
        finalizationReport={emptyReport}
        onToast={vi.fn()}
        defaultOpen={true}
      />
    );
    expect(emptyHtml).toContain('BELUM ADA DATA SISWA');
    expect(emptyHtml).toContain('Unduh Excel (.xlsx)');
    expect(emptyHtml).toContain('Unduh PDF Rekap Kelas');
    expect(emptyHtml).toContain('Unduh PDF Rekap Terperinci');
    expect(snapshotLocalStorageMap()).toEqual(emptyBefore);

    // 2B. All-draft class -> DRAF — BELUM DIFINALISASI
    const kh = makeRealKelas(profile);
    saveKelasHarianData(profile, kh);
    const a1 = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      input: {
        title: 'Kuis 1',
        category: 'formatif',
        tpIds: [tpList[0].id],
        defaultMaxScore: 100,
        contributesToFinalGrade: true,
      },
    });
    saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: a1.assessment!.id,
      rows: [
        { siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '88' },
        { siswaId: 'stu_budi', scoreStatus: 'scored', rawScoreInput: '92' },
      ],
    });
    const draftSnap = loadRekapNilaiContextSnapshot(profile);
    const draftReport = evaluateClassCompletenessAndReadiness(draftSnap);
    const draftHtml = renderToStaticMarkup(
      <RekapExportMenu
        profile={profile}
        snapshot={draftSnap}
        finalizationReport={draftReport}
        onToast={vi.fn()}
        defaultOpen={true}
      />
    );
    expect(draftHtml).toContain('DRAF — BELUM DIFINALISASI');
    expect(draftHtml).toContain('Semua Siswa (2)');
    expect(draftHtml).toContain('Hanya Siswa Final (0)');

    // 2C. Mixed class -> STATUS CAMPURAN
    expect(
      finalizeStudentGradeRecap({
        profile,
        siswaId: 'stu_ani',
        actor: { actorName: profile.namaGuru!, actorRole: 'teacher' },
      }).ok
    ).toBe(true);
    const mixedSnap = loadRekapNilaiContextSnapshot(profile);
    const mixedReport = evaluateClassCompletenessAndReadiness(mixedSnap);
    const mixedHtml = renderToStaticMarkup(
      <RekapExportMenu
        profile={profile}
        snapshot={mixedSnap}
        finalizationReport={mixedReport}
        onToast={vi.fn()}
        defaultOpen={true}
      />
    );
    expect(mixedHtml).toContain('STATUS CAMPURAN');
    expect(mixedHtml).toContain('Hanya Siswa Final (1)');

    // 2D. All-final class -> FINAL
    expect(
      finalizeStudentGradeRecap({
        profile,
        siswaId: 'stu_budi',
        actor: { actorName: profile.namaGuru!, actorRole: 'teacher' },
      }).ok
    ).toBe(true);
    const finalSnap = loadRekapNilaiContextSnapshot(profile);
    const finalReport = evaluateClassCompletenessAndReadiness(finalSnap);
    const finalBefore = snapshotLocalStorageMap();
    const finalHtml = renderToStaticMarkup(
      <RekapExportMenu
        profile={profile}
        snapshot={finalSnap}
        finalizationReport={finalReport}
        onToast={vi.fn()}
        defaultOpen={true}
      />
    );
    expect(finalHtml).toContain('Seluruh 2 siswa pada dokumen telah difinalisasi.');
    expect(finalHtml).toContain('Hanya Siswa Final (2)');
    expect(snapshotLocalStorageMap()).toEqual(finalBefore);

    // 2E. Simulated class (isolated rombel so finalized real class stays protected) -> DATA SIMULASI — BUKAN DATA AKADEMIK RESMI
    const simProfile = makeProfile({ rombelAktif: 'VIII B' });
    saveCustomTPList(
      simProfile.mataPelajaranUtama,
      simProfile.kelasUtama,
      simProfile.semester,
      makeTPList(simProfile),
      simProfile
    );
    saveKelasHarianData(simProfile, {
      rombel: simProfile.rombelAktif,
      mataPelajaran: simProfile.mataPelajaranUtama,
      semester: simProfile.semester,
      tahunAjaran: simProfile.tahunAjaran,
      isSimulated: true,
      dataSource: 'simulated_demo',
      daftarSiswa: makeStudents(),
      daftarPresensi: [],
      daftarJurnal: [],
      daftarNilai: [],
    });
    const simSnap = loadRekapNilaiContextSnapshot(simProfile);
    const simReport = evaluateClassCompletenessAndReadiness(simSnap);
    const simHtml = renderToStaticMarkup(
      <RekapExportMenu
        profile={simProfile}
        snapshot={simSnap}
        finalizationReport={simReport}
        onToast={vi.fn()}
        defaultOpen={true}
      />
    );
    expect(simHtml).toContain('DATA SIMULASI — BUKAN DATA AKADEMIK RESMI');
  });
});
