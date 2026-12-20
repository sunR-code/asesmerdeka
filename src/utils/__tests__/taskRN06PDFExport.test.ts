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

const saveAsSpy = vi.fn();
vi.mock('file-saver', () => ({
  saveAs: (...args: unknown[]) => saveAsSpy(...args),
}));

import type { KelasHarianData, SiswaItem } from '../../types/kelasHarian';
import type { GradeRecapRecord } from '../../types/gradeRecapLedger';
import {
  saveCustomTPList,
  type CustomTPItem,
  type SchoolProfile,
} from '../schoolProfileStorage';
import { saveKelasHarianData } from '../kelasHarianStorage';
import {
  getGradeRecapLedger,
  saveGradeRecapLedger,
  upsertGradeAssessment,
  upsertGradeRecapRecord,
} from '../gradeRecapLedger';
import { createImmutableDefaultTPId } from '../storageIdentity';
import {
  saveManualAssessmentDefinition,
  saveManualScoreBatch,
} from '../gradeRecapService';
import { finalizeStudentGradeRecap } from '../gradeFinalizationService';
import * as licenseManager from '../licenseManager';
import { parseXlsxWorkbookBytes } from '../xlsxWorkbookCodec';
import { prepareGradeRecapExportSnapshot } from '../gradeRecapExportSnapshot';
import {
  REKAP_EXCEL_SHEET_NAMES,
  generateRekapNilaiExcelBytes,
} from '../gradeRecapExcelExport';
import {
  PDF_A4_LANDSCAPE,
  PDF_A4_PORTRAIT,
  inspectGeneratedPdfBytes,
} from '../pdfDocumentCodec';
import {
  buildClassPdfFilename,
  buildDetailedPdfFilename,
  downloadRekapNilaiClassPdf,
  downloadRekapNilaiDetailedPdf,
  generateRekapNilaiClassPdfBytes,
  generateRekapNilaiDetailedPdfBytes,
} from '../gradeRecapPdfExport';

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
    schoolId: 'sch_rn06_pdf',
    instansiDinas: 'Dinas Pendidikan Daerah Istimewa Yogyakarta',
    namaSekolah: 'SMPN 6 Uji PDF',
    alamatSekolah: 'Jl. Kartini No. 12',
    jenjang: 'SMP/MTs',
    kelasUtama: '8',
    rombelAktif: 'VIII B',
    daftarRombel: ['VIII A', 'VIII B'],
    mataPelajaranUtama: 'Ilmu Pengetahuan Alam',
    namaGuru: 'Bapak Agus Santoso, M.Pd.',
    nipGuru: '198506062011011003',
    namaKepalaSekolah: 'Ibu Rina, M.Pd.',
    nipKepalaSekolah: '197001011998012002',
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
      id: createImmutableDefaultTPId({ ...base, topicKey: 'tp_sel' }),
      kode: 'TP 1',
      elemen: 'Pemahaman IPA',
      materiPokok: 'Struktur Sel',
      tujuanPembelajaran: 'Mengidentifikasi organel sel tumbuhan dan sel hewan.',
      arahanRangkuman: 'Struktur Sel',
      alokasiJP: 4,
      mingguMulai: 1,
      mingguSelesai: 2,
      kktpMinTuntas: 75,
    },
    {
      id: createImmutableDefaultTPId({ ...base, topicKey: 'tp_pencernaan' }),
      kode: 'TP 2',
      elemen: 'Pemahaman IPA',
      materiPokok: 'Sistem Pencernaan',
      tujuanPembelajaran: 'Menjelaskan proses pencernaan mekanis dan kimiawi.',
      arahanRangkuman: 'Pencernaan',
      alokasiJP: 4,
      mingguMulai: 3,
      mingguSelesai: 4,
      kktpMinTuntas: 75,
    },
  ];
}

function makeEmptyRealKelas(
  profile: SchoolProfile,
  _tpList: CustomTPItem[],
  students: SiswaItem[]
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

describe('TASK RN-06 — Rekap Nilai Vector PDF Export & Layout Verification', () => {
  beforeEach(() => {
    mockStorage.clear();
    saveAsSpy.mockReset();
    vi.restoreAllMocks();
  });

  it('1. Builds valid searchable vector PDF 1.4 documents for Rekap Kelas (A4 Portrait) and Rekap Terperinci (A4 Landscape) with exact values and zero Excel/PDF drift', async () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(
      profile.mataPelajaranUtama,
      profile.kelasUtama,
      profile.semester,
      tpList,
      profile
    );

    const students: SiswaItem[] = [
      {
        id: 'stu_long',
        noUrut: 1,
        nis: '0031',
        nisn: '0011990001',
        nama: 'Muhammad Al-Fatih Kusuma Wardhana Putra Pratama',
        jenisKelamin: 'L',
        statusAktif: 'aktif',
      },
      {
        id: 'stu_zero',
        noUrut: 2,
        nis: '0032',
        nisn: '0011990002',
        nama: 'Nadia Putri Maharani',
        jenisKelamin: 'P',
        statusAktif: 'aktif',
      },
      {
        id: 'stu_blank',
        noUrut: 3,
        nis: '0033',
        nisn: '0011990003',
        nama: 'Rizky Ramadhan',
        jenisKelamin: 'L',
        statusAktif: 'aktif',
      },
    ];
    const kh = makeEmptyRealKelas(profile, tpList, students);
    saveKelasHarianData(profile, kh);

    const a1 = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      nowIso: '2026-09-10T08:00:00.000Z',
      input: {
        title: 'Uji Pemahaman Sel & Pencernaan',
        category: 'sumatif',
        assessmentDate: '2026-09-10',
        tpIds: [tpList[0].id, tpList[1].id],
        defaultMaxScore: 100,
        contributesToFinalGrade: true,
      },
    });
    const a2 = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      nowIso: '2026-09-12T08:00:00.000Z',
      input: {
        title: 'Praktikum Mikroskop',
        category: 'praktik',
        assessmentDate: '2026-09-12',
        tpIds: [tpList[0].id],
        defaultMaxScore: 60,
        contributesToFinalGrade: true,
      },
    });

    saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: a1.assessment!.id,
      rows: [
        { siswaId: 'stu_long', scoreStatus: 'scored', rawScoreInput: '85' },
        { siswaId: 'stu_zero', scoreStatus: 'scored', rawScoreInput: '0' },
      ],
    });
    saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: a2.assessment!.id,
      rows: [
        { siswaId: 'stu_long', scoreStatus: 'scored', rawScoreInput: '53' }, // 88.33 -> avg(85, 88.33) = 86.67
        { siswaId: 'stu_zero', scoreStatus: 'absent', rawScoreInput: '' },
      ],
    });

    // Finalize stu_long only -> mixed state
    expect(
      finalizeStudentGradeRecap({
        profile,
        siswaId: 'stu_long',
        actor: { actorName: profile.namaGuru!, actorRole: 'teacher' },
      }).ok
    ).toBe(true);

    const beforeStorage = snapshotLocalStorageMap();
    const prep = prepareGradeRecapExportSnapshot({
      profile,
      generatedAtIso: '2026-10-05T09:30:00.000Z',
    });
    expect(prep.ok).toBe(true);
    if (!prep.ok) return;

    const excelRes = await generateRekapNilaiExcelBytes({ exportSnapshot: prep.snapshot });
    const classPdfRes = generateRekapNilaiClassPdfBytes({ exportSnapshot: prep.snapshot });
    const detailPdfRes = generateRekapNilaiDetailedPdfBytes({ exportSnapshot: prep.snapshot });

    expect(excelRes.ok).toBe(true);
    expect(classPdfRes.ok).toBe(true);
    expect(detailPdfRes.ok).toBe(true);
    if (!excelRes.ok || !classPdfRes.ok || !detailPdfRes.ok) return;

    // Strictly read-only
    expect(snapshotLocalStorageMap()).toEqual(beforeStorage);

    // Filenames sanitized cleanly
    expect(buildClassPdfFilename('IPA / Biologi?', 'VIII B')).toBe(
      'Rekap_Nilai_Kelas_IPA_Biologi_VIII_B.pdf'
    );
    expect(buildDetailedPdfFilename('IPA / Biologi?', 'VIII B')).toBe(
      'Rekap_Nilai_Terperinci_IPA_Biologi_VIII_B.pdf'
    );

    // Check raw PDF header/EOF signatures
    const rawPortrait = new TextDecoder('latin1').decode(classPdfRes.bytes);
    expect(rawPortrait.startsWith('%PDF-1.4')).toBe(true);
    expect(rawPortrait.trimEnd().endsWith('%%EOF')).toBe(true);

    // Inspect structural integrity & bounds of Portrait PDF
    const pInspect = inspectGeneratedPdfBytes(classPdfRes.bytes);
    expect(pInspect.ok).toBe(true);
    expect(pInspect.xrefValid).toBe(true);
    expect(pInspect.hasOutOfBoundsCoordinates).toBe(false);
    expect(pInspect.mediaBoxes[0].width).toBeCloseTo(PDF_A4_PORTRAIT.width, 1);
    expect(pInspect.mediaBoxes[0].height).toBeCloseTo(PDF_A4_PORTRAIT.height, 1);
    expect(pInspect.fullText).toContain('SMPN 6 Uji PDF');
    expect(pInspect.fullText).toContain('STATUS CAMPURAN (FINAL & DRAF)');
    expect(pInspect.fullText).toContain('86.67');
    expect(pInspect.fullText).toContain('0');
    expect(pInspect.fullText).toContain('FINAL');
    expect(pInspect.fullText).toContain('DRAF');
    expect(pInspect.fullText).toContain('Halaman 1 dari 1');

    // Inspect structural integrity & bounds of Landscape Detailed PDF
    const dInspect = inspectGeneratedPdfBytes(detailPdfRes.bytes);
    expect(dInspect.ok).toBe(true);
    expect(dInspect.xrefValid).toBe(true);
    expect(dInspect.hasOutOfBoundsCoordinates).toBe(false);
    expect(dInspect.mediaBoxes[0].width).toBeCloseTo(PDF_A4_LANDSCAPE.width, 1);
    expect(dInspect.mediaBoxes[0].height).toBeCloseTo(PDF_A4_LANDSCAPE.height, 1);
    expect(dInspect.fullText).toContain('1. Ringkasan Nilai Akhir Mata Pelajaran per Siswa');
    expect(dInspect.fullText).toContain('2. Rincian Penilaian Terkelompok per Siswa');
    expect(dInspect.fullText).toContain('3. Capaian Tujuan Pembelajaran (TP) Independen');
    expect(dInspect.fullText).toContain('4. Informasi Kelengkapan & Tinjauan Finalisasi (RN-05)');
    expect(dInspect.fullText).toContain('Praktikum Mikroskop');

    // Excel vs PDF exact value parity from single snapshot
    const parsedExcel = await parseXlsxWorkbookBytes(excelRes.bytes);
    expect(parsedExcel.ok).toBe(true);
    if (!parsedExcel.ok) return;
    const rekapSheet = parsedExcel.sheetsByName.get(REKAP_EXCEL_SHEET_NAMES.REKAP_SISWA)!;
    const longRow = rekapSheet.rows.find((r) =>
      (r.cellsByColIndex.get(1)?.rawText || '').includes('Muhammad Al-Fatih')
    )!;
    const excelLongScore = longRow.cellsByColIndex.get(4)?.numericValue ?? NaN;
    expect(Number.isFinite(excelLongScore)).toBe(true);
    expect(excelLongScore).toBeCloseTo(86.67, 2);
    expect(pInspect.fullText).toContain(excelLongScore.toFixed(2));
    expect(dInspect.fullText).toContain(excelLongScore.toFixed(2));
  });

  it('2. Paginates 45-student rosters cleanly across multiple pages with repeating table headers and footers', () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(
      profile.mataPelajaranUtama,
      profile.kelasUtama,
      profile.semester,
      tpList,
      profile
    );

    const students: SiswaItem[] = Array.from({ length: 45 }, (_, idx) => ({
      id: `stu_pdf_${idx + 1}`,
      noUrut: idx + 1,
      nis: String(idx + 1).padStart(4, '0'),
      nisn: `002600${String(idx + 1).padStart(4, '0')}`,
      nama: `Peserta Didik Uji Nomor ${idx + 1} Panjang Nama`,
      jenisKelamin: idx % 2 === 0 ? 'P' : 'L',
      statusAktif: 'aktif',
    }));
    const kh = makeEmptyRealKelas(profile, tpList, students);
    saveKelasHarianData(profile, kh);

    const defRes = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      input: {
        title: 'Sumatif Akhir Semester IPA',
        category: 'sumatif',
        tpIds: [tpList[0].id, tpList[1].id],
        defaultMaxScore: 100,
        contributesToFinalGrade: true,
      },
    });
    expect(defRes.ok).toBe(true);

    let ledger = getGradeRecapLedger(profile)!;
    ledger = upsertGradeAssessment(ledger, defRes.assessment!).ledger;
    for (let i = 0; i < students.length; i++) {
      const score = 68 + (i % 32);
      const rec: GradeRecapRecord = {
        id: `rec_pdf_${students[i].id}`,
        contextScopeKey: ledger.context.scopeKey,
        siswaId: students[i].id,
        assessmentId: defRes.assessment!.id,
        tpIds: [...defRes.assessment!.tpIds],
        sourceType: 'manual',
        sourceRef: {
          module: 'manual_entry',
          sourceRecordId: `rec_pdf_${students[i].id}`,
        },
        recordGranularity: 'assessment_record',
        attemptId: `att_pdf_${students[i].id}`,
        attemptRole: 'initial',
        attemptNumber: 1,
        scoreStatus: 'scored',
        rawScore: score,
        maxScore: 100,
        assessmentDate: '2026-10-01',
        createdAt: '2026-10-01T08:00:00.000Z',
        updatedAt: '2026-10-01T08:00:00.000Z',
      };
      const upRec = upsertGradeRecapRecord(ledger, rec);
      expect(upRec.ok).toBe(true);
      ledger = upRec.ledger;
    }
    saveGradeRecapLedger(profile, ledger);

    const portraitRes = generateRekapNilaiClassPdfBytes({ profile });
    expect(portraitRes.ok).toBe(true);
    if (!portraitRes.ok) return;

    const pInspect = inspectGeneratedPdfBytes(portraitRes.bytes);
    expect(pInspect.ok).toBe(true);
    expect(pInspect.xrefValid).toBe(true);
    expect(pInspect.hasOutOfBoundsCoordinates).toBe(false);
    expect(pInspect.pageCount).toBeGreaterThanOrEqual(2);
    // Repeated header columns appear on page 2 as well
    expect(pInspect.pagesText[1]).toContain('Nama Siswa');
    expect(pInspect.pagesText[1]).toContain('Nilai Akhir');
    expect(pInspect.pagesText[0]).toContain(`Halaman 1 dari ${pInspect.pageCount}`);
    expect(pInspect.pagesText[pInspect.pageCount - 1]).toContain(
      `Halaman ${pInspect.pageCount} dari ${pInspect.pageCount}`
    );
    expect(pInspect.fullText).toContain('Peserta Didik Uji Nomor 45');

    const landscapeRes = generateRekapNilaiDetailedPdfBytes({ profile });
    expect(landscapeRes.ok).toBe(true);
    if (!landscapeRes.ok) return;
    const dInspect = inspectGeneratedPdfBytes(landscapeRes.bytes);
    expect(dInspect.ok).toBe(true);
    expect(dInspect.xrefValid).toBe(true);
    expect(dInspect.hasOutOfBoundsCoordinates).toBe(false);
    expect(dInspect.pageCount).toBeGreaterThanOrEqual(3);
  });

  it('3. Displays simulation banner with null official scores, blocks stale mid-export snapshots, and gates downloads via license', () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(
      profile.mataPelajaranUtama,
      profile.kelasUtama,
      profile.semester,
      tpList,
      profile
    );

    // Simulation PDF
    saveKelasHarianData(profile, {
      rombel: profile.rombelAktif,
      mataPelajaran: profile.mataPelajaranUtama,
      semester: profile.semester,
      tahunAjaran: profile.tahunAjaran,
      isSimulated: true,
      dataSource: 'simulated_demo',
      daftarSiswa: [
        {
          id: 'sim_1',
          noUrut: 1,
          nis: '1001',
          nisn: '0011001001',
          nama: 'Siswa Simulasi Satu',
          jenisKelamin: 'P',
          statusAktif: 'aktif',
        },
      ],
      daftarPresensi: [],
      daftarJurnal: [],
      daftarNilai: [],
    });

    const simPdf = generateRekapNilaiClassPdfBytes({ profile });
    expect(simPdf.ok).toBe(true);
    if (!simPdf.ok) return;
    const simInspect = inspectGeneratedPdfBytes(simPdf.bytes);
    expect(simInspect.ok).toBe(true);
    expect(simInspect.fullText).toContain('DATA SIMULASI');
    expect(simInspect.fullText).toContain('SIMULASI');

    // Switch to real data and check staleness + license gating on download
    const realStudent: SiswaItem = {
      id: 'stu_real',
      noUrut: 1,
      nis: '0009',
      nisn: '0090009001',
      nama: 'Siswa Nyata',
      jenisKelamin: 'L',
      statusAktif: 'aktif',
    };
    const kh = makeEmptyRealKelas(profile, tpList, [realStudent]);
    saveKelasHarianData(profile, kh);
    const a1 = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      input: {
        title: 'Kuis IPA',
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
      rows: [{ siswaId: 'stu_real', scoreStatus: 'scored', rawScoreInput: '78' }],
    });

    // Unlicensed download blocked
    const unlicClass = downloadRekapNilaiClassPdf({ profile });
    const unlicDetail = downloadRekapNilaiDetailedPdf({ profile });
    expect(unlicClass.ok).toBe(false);
    expect(unlicDetail.ok).toBe(false);
    if (!unlicClass.ok) expect(unlicClass.code).toBe('EXPORT_UNAUTHORIZED');

    // Licensed download succeeds
    vi.spyOn(licenseManager, 'requireActiveLicenseForAction').mockReturnValue(true);
    const licClass = downloadRekapNilaiClassPdf({ profile });
    const licDetail = downloadRekapNilaiDetailedPdf({ profile });
    expect(licClass.ok).toBe(true);
    expect(licDetail.ok).toBe(true);
    expect(saveAsSpy).toHaveBeenCalledTimes(2);

    // Mid-export staleness: mutate score after prepare
    const prep = prepareGradeRecapExportSnapshot({ profile });
    expect(prep.ok).toBe(true);
    if (!prep.ok) return;

    saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: a1.assessment!.id,
      rows: [{ siswaId: 'stu_real', scoreStatus: 'scored', rawScoreInput: '95' }],
    });

    const staleClassPdf = generateRekapNilaiClassPdfBytes({ exportSnapshot: prep.snapshot });
    const staleDetailPdf = generateRekapNilaiDetailedPdfBytes({ exportSnapshot: prep.snapshot });
    expect(staleClassPdf.ok).toBe(false);
    expect(staleDetailPdf.ok).toBe(false);
    if (!staleClassPdf.ok) expect(staleClassPdf.code).toBe('EXPORT_SNAPSHOT_STALE');
    if (!staleDetailPdf.ok) expect(staleDetailPdf.code).toBe('EXPORT_SNAPSHOT_STALE');
  });
});
