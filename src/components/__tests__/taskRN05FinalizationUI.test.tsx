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

import type { KelasHarianData, NilaiSiswaItem, SiswaItem } from '../../types/kelasHarian';
import type { GradeRecapLedgerV2 } from '../../types/gradeRecapLedger';
import {
  saveCustomTPList,
  type CustomTPItem,
  type SchoolProfile,
} from '../../utils/schoolProfileStorage';
import { saveKelasHarianData } from '../../utils/kelasHarianStorage';
import { getGradeRecapLedger, saveGradeRecapLedger } from '../../utils/gradeRecapLedger';
import { createImmutableDefaultTPId } from '../../utils/storageIdentity';
import {
  loadRekapNilaiContextSnapshot,
  saveManualAssessmentDefinition,
  saveManualScoreBatch,
} from '../../utils/gradeRecapService';
import {
  finalizeStudentGradeRecap,
  reopenStudentGradeRecap,
} from '../../utils/gradeFinalizationService';
import { RekapNilaiPage } from '../rekap/RekapNilaiPage';
import { KelengkapanTab } from '../rekap/KelengkapanTab';
import { StudentFinalizationModal } from '../rekap/StudentFinalizationModal';

function makeProfile(overrides: Partial<SchoolProfile> = {}): SchoolProfile {
  return {
    schoolId: 'sch_rn05_ui',
    instansiDinas: 'Dinas Pendidikan Uji',
    namaSekolah: 'SMPN 5 Uji UI',
    alamatSekolah: 'Jl. Merdeka No. 5',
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
      id: createImmutableDefaultTPId({ ...base, topicKey: 'aljabar' }),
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
    { id: 'stu_ani', noUrut: 1, nis: '25001', nama: 'Ani Lestari', jenisKelamin: 'P', statusAktif: 'aktif' },
    { id: 'stu_budi', noUrut: 2, nis: '25002', nama: 'Budi Santoso', jenisKelamin: 'L', statusAktif: 'aktif' },
    { id: 'stu_citra', noUrut: 3, nis: '25003', nama: 'Citra Dewi', jenisKelamin: 'P', statusAktif: 'aktif' },
    { id: 'stu_dani', noUrut: 4, nis: '25004', nama: 'Dani Pratama', jenisKelamin: 'L', statusAktif: 'aktif' },
  ];
}

function makeBaseKelas(profile: SchoolProfile, students = makeStudents()): KelasHarianData {
  const daftarNilai: NilaiSiswaItem[] = students.map((s) => ({
    siswaId: s.id,
    nama: s.nama,
    nis: s.nis,
    nilaiFormatif: {},
    nilaiSTS: null,
    nilaiSAS: null,
    nilaiPraktik: null,
    nilaiAkhir: null,
    predikatKKTP: 'Belum Dinilai',
    statusNilai: 'belum_dinilai',
    statusRapor: 'belum_lengkap',
    deskripsiRapor: '',
  }));
  return {
    rombel: profile.rombelAktif,
    mataPelajaran: profile.mataPelajaranUtama,
    semester: profile.semester,
    tahunAjaran: profile.tahunAjaran,
    isSimulated: false,
    dataSource: 'user_imported',
    verifiedActualAt: '2026-09-01T08:00:00.000Z',
    daftarSiswa: students,
    daftarPresensi: [],
    daftarJurnal: [],
    daftarNilai,
  };
}

describe('TASK RN-05 — Completeness, Finalization, Reopen & Audit Trail UI Components', () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
  });

  it('1. RekapNilaiPage renders derived class-context finalization summary from individual student states and guards simulated data', () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);
    const kh = makeBaseKelas(profile);
    saveKelasHarianData(profile, kh);

    const a1 = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      input: {
        title: 'Asesmen Terpadu',
        category: 'formatif',
        tpIds: [tpList[0].id, tpList[1].id],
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
        { siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '90' },
        { siswaId: 'stu_budi', scoreStatus: 'scored', rawScoreInput: '84' },
        { siswaId: 'stu_citra', scoreStatus: 'not_assessed', rawScoreInput: '' },
      ],
    });
    const finAni = finalizeStudentGradeRecap({
      profile,
      siswaId: 'stu_ani',
      actor: { actorName: 'Ibu Sari', actorRole: 'teacher' },
      nowIso: '2026-09-12T10:00:00.000Z',
    });
    expect(finAni.ok).toBe(true);

    const html = renderToStaticMarkup(
      <RekapNilaiPage
        schoolProfile={profile}
        onUpdateProfile={vi.fn()}
        onOpenClassModal={vi.fn()}
        onNavigateTab={vi.fn()}
        onToast={vi.fn()}
      />
    );

    expect(html).toContain('Sebagian Final');
    expect(html).toContain('Total Siswa:');
    expect(html).toContain('Siap Diperiksa:');
    expect(html).toContain('Masalah Pemblokir:');
    expect(html).toContain('Peringatan Tinjauan:');
    expect(html).toContain('Tinjau Kelengkapan &amp; Finalisasi');
  });

  it('2. KelengkapanTab displays summary counts, filters, student statuses, blockers, warnings, and per-student finalization/reopen/history actions without fake percentages', () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);
    const kh = makeBaseKelas(profile);
    saveKelasHarianData(profile, kh);

    const a1 = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      input: {
        title: 'Kuis Harian 1',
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
        { siswaId: 'stu_budi', scoreStatus: 'scored', rawScoreInput: '82' },
        { siswaId: 'stu_citra', scoreStatus: 'absent', rawScoreInput: '' },
      ],
    });

    // Finalize Ani (acknowledge TP 2 insufficient evidence warning)
    const f1 = finalizeStudentGradeRecap({
      profile,
      siswaId: 'stu_ani',
      acknowledgedWarningCodes: ['INSUFFICIENT_TP_EVIDENCE'],
      actor: { actorName: 'Ibu Sari', actorRole: 'teacher' },
      nowIso: '2026-09-12T10:00:00.000Z',
    });
    expect(f1.ok).toBe(true);

    // Inject negative score record for Citra to verify blocker display in UI table
    const curLedger = getGradeRecapLedger(profile)!;
    const patchedLedger: GradeRecapLedgerV2 = {
      ...curLedger,
      records: [
        ...curLedger.records,
        {
          id: 'rec_bad_citra',
          siswaId: 'stu_citra',
          contextScopeKey: curLedger.context.scopeKey,
          assessmentId: a1.assessment!.id,
          assessmentTitle: a1.assessment!.title,
          recordGranularity: 'assessment_record',
          attemptId: 'initial_bad',
          attemptRole: 'initial',
          attemptNumber: 1,
          rawScore: -10,
          maxScore: 100,
          tpIds: [tpList[0].id],
          sourceType: 'manual',
          sourceRef: { module: 'manual_rekap', sourceRecordId: 'bad' },
          scoreStatus: 'scored',
          createdAt: '2026-09-12T10:05:00.000Z',
          updatedAt: '2026-09-12T10:05:00.000Z',
        },
      ],
    };
    saveGradeRecapLedger(profile, patchedLedger);

    const snapshot = loadRekapNilaiContextSnapshot(profile);
    const tabHtml = renderToStaticMarkup(
      <KelengkapanTab
        snapshot={snapshot}
        onInspectStudent={vi.fn()}
        onOpenStudentTpInspection={vi.fn()}
        onFocusAssessment={vi.fn()}
        onOpenFinalizationPreview={vi.fn()}
        onOpenReopenFinalization={vi.fn()}
        onOpenFinalizationHistory={vi.fn()}
      />
    );

    expect(tabHtml).toContain('Status Konteks:');
    expect(tabHtml).toContain('Semua (4)');
    expect(tabHtml).toContain('Belum lengkap (2)');
    expect(tabHtml).toContain('Siap diperiksa (1)');
    expect(tabHtml).toContain('Final (1)');
    expect(tabHtml).toContain('Perlu perhatian (3)');
    expect(tabHtml).toContain('Ani Lestari');
    expect(tabHtml).toContain('Budi Santoso');
    expect(tabHtml).toContain('Citra Dewi');
    expect(tabHtml).toContain('Dani Pratama');
    expect(tabHtml).toContain('Finalisasi Nilai');
    expect(tabHtml).toContain('Buka Kembali Finalisasi');
    expect(tabHtml).toContain('Riwayat');
    expect(tabHtml).toContain('Skor negatif (-10)');
  });

  it('3. StudentFinalizationModal renders preview (warnings + blockers), reopen dialog, and append-only student history timeline', () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);
    const kh = makeBaseKelas(profile);
    saveKelasHarianData(profile, kh);

    const a1 = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      input: {
        title: 'Ujian Semester',
        category: 'sas',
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
      rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '90' }],
    });

    const snapBeforeFinal = loadRekapNilaiContextSnapshot(profile);

    // 3a. Preview mode for Ani (eligible with INSUFFICIENT_TP_EVIDENCE warning)
    const previewAniHtml = renderToStaticMarkup(
      <StudentFinalizationModal
        isOpen={true}
        mode="preview"
        siswaId="stu_ani"
        snapshot={snapBeforeFinal}
        onCompleted={vi.fn()}
        onSwitchMode={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(previewAniHtml).toContain('Pratinjau &amp; Finalisasi Nilai — Ani Lestari');
    expect(previewAniHtml).toContain('Nilai Akhir Mata Pelajaran');
    expect(previewAniHtml).toContain('Peringatan Tinjauan');
    expect(previewAniHtml).toContain('Saya memahami seluruh catatan peringatan di atas');
    expect(previewAniHtml).toContain('Versi data: fp_v1_');
    expect(previewAniHtml).toContain('Finalisasi Nilai');

    // 3b. Preview mode for blocked student (Dani has no data)
    const previewDaniHtml = renderToStaticMarkup(
      <StudentFinalizationModal
        isOpen={true}
        mode="preview"
        siswaId="stu_dani"
        snapshot={snapBeforeFinal}
        onCompleted={vi.fn()}
        onSwitchMode={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(previewDaniHtml).toContain('Masalah Pemblokir');
    expect(previewDaniHtml).toContain('Finalisasi Ditolak');
    expect(previewDaniHtml).toContain('disabled=""');

    // Finalize -> Reopen Ani -> inspect Reopen & History modal modes
    const f1 = finalizeStudentGradeRecap({
      profile,
      siswaId: 'stu_ani',
      acknowledgedWarningCodes: ['INSUFFICIENT_TP_EVIDENCE'],
      actor: { actorName: 'Ibu Sari', actorRole: 'teacher' },
      nowIso: '2026-09-12T10:00:00.000Z',
    });
    expect(f1.ok).toBe(true);

    const snapFinal = loadRekapNilaiContextSnapshot(profile);
    const reopenHtml = renderToStaticMarkup(
      <StudentFinalizationModal
        isOpen={true}
        mode="reopen"
        siswaId="stu_ani"
        snapshot={snapFinal}
        onCompleted={vi.fn()}
        onSwitchMode={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(reopenHtml).toContain('Buka Kembali Finalisasi — Ani Lestari');
    expect(reopenHtml).toContain('Alasan Pembukaan Kembali Finalisasi (Wajib diisi)');
    expect(reopenHtml).toContain('tidak akan dihapus');

    const r1 = reopenStudentGradeRecap({
      profile,
      siswaId: 'stu_ani',
      reason: 'Verifikasi ulang skor tugas',
      actor: { actorName: 'Ibu Sari', actorRole: 'teacher' },
      nowIso: '2026-09-13T11:00:00.000Z',
    });
    expect(r1.ok).toBe(true);

    const snapAfterReopen = loadRekapNilaiContextSnapshot(profile);
    const historyHtml = renderToStaticMarkup(
      <StudentFinalizationModal
        isOpen={true}
        mode="history"
        siswaId="stu_ani"
        snapshot={snapAfterReopen}
        onCompleted={vi.fn()}
        onSwitchMode={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(historyHtml).toContain('Riwayat Finalisasi — Ani Lestari');
    expect(historyHtml).toContain('Finalisasi Disahkan');
    expect(historyHtml).toContain('Finalisasi Dibuka Kembali');
    expect(historyHtml).toContain('Verifikasi ulang skor tugas');
    expect(historyHtml).toContain('Ibu Sari');
  });
});
