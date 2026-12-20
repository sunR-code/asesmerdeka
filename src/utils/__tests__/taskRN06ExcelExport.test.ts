import JSZip from 'jszip';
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
import { createBuktiAsesmenEntry } from '../learningMasteryEngine';
import {
  createImmutableDefaultTPId,
  GRADE_RECAP_LEDGER_V2_PREFIX,
} from '../storageIdentity';
import {
  loadRekapNilaiContextSnapshot,
  saveManualAssessmentDefinition,
  saveManualScoreBatch,
} from '../gradeRecapService';
import {
  evaluateClassCompletenessAndReadiness,
  finalizeStudentGradeRecap,
  reopenStudentGradeRecap,
} from '../gradeFinalizationService';
import * as licenseManager from '../licenseManager';
import {
  buildXlsxWorkbookBytes,
  parseXlsxWorkbookBytes,
  type XlsxParsedSheet,
} from '../xlsxWorkbookCodec';
import { generateExcelGradeTemplate, EXCEL_TEMPLATE_SHEET_NAMES } from '../gradeExcelTemplate';
import {
  commitExcelGradeImportBatch,
  parseAndValidateExcelGradeWorkbook,
} from '../gradeExcelImportService';
import { prepareGradeRecapExportSnapshot } from '../gradeRecapExportSnapshot';
import {
  DEFAULT_REKAP_EXCEL_FILENAME,
  REKAP_EXCEL_SHEET_NAMES,
  downloadRekapNilaiExcel,
  generateRekapNilaiExcelBytes,
} from '../gradeRecapExcelExport';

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
    schoolId: 'sch_rn06_xls',
    instansiDinas: 'Dinas Pendidikan Kota Yogyakarta',
    namaSekolah: 'SMPN 6 Uji Ekspor',
    alamatSekolah: 'Jl. Cendekia No. 6',
    jenjang: 'SMP/MTs',
    kelasUtama: '8',
    rombelAktif: 'VIII A',
    daftarRombel: ['VIII A', 'VIII B'],
    mataPelajaranUtama: 'Matematika',
    namaGuru: 'Ibu Nadia, M.Pd.',
    nipGuru: '198702032014022001',
    namaKepalaSekolah: 'Bapak Hendro, M.Pd.',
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
      elemen: 'Aljabar',
      materiPokok: 'Persamaan Linear',
      tujuanPembelajaran: 'Menyelesaikan persamaan linear satu variabel.',
      arahanRangkuman: 'Aljabar Linear',
      alokasiJP: 4,
      mingguMulai: 1,
      mingguSelesai: 2,
      kktpMinTuntas: 75,
    },
    {
      id: createImmutableDefaultTPId({ ...base, topicKey: 'tp_pythagoras' }),
      kode: 'TP 2',
      elemen: 'Geometri',
      materiPokok: 'Teorema Pythagoras',
      tujuanPembelajaran: 'Menerapkan teorema Pythagoras pada segitiga siku-siku.',
      arahanRangkuman: 'Pythagoras',
      alokasiJP: 4,
      mingguMulai: 3,
      mingguSelesai: 4,
      kktpMinTuntas: 80,
    },
    {
      id: createImmutableDefaultTPId({ ...base, topicKey: 'tp_lingkaran' }),
      kode: 'TP 3',
      elemen: 'Geometri',
      materiPokok: 'Lingkaran',
      tujuanPembelajaran: 'Menentukan keliling dan luas lingkaran.',
      arahanRangkuman: 'Lingkaran',
      alokasiJP: 4,
      mingguMulai: 5,
      mingguSelesai: 6,
      kktpMinTuntas: 75,
    },
  ];
}

function makeStudents(): SiswaItem[] {
  return [
    {
      id: 'stu_ani',
      noUrut: 1,
      nis: '0045',
      nisn: '0011223301',
      nama: 'Ani Lestari',
      jenisKelamin: 'P',
      statusAktif: 'aktif',
    },
    {
      id: 'stu_budi',
      noUrut: 2,
      nis: '0046',
      nisn: '0011223302',
      nama: 'Budi Santoso',
      jenisKelamin: 'L',
      statusAktif: 'aktif',
    },
    {
      id: 'stu_citra',
      noUrut: 3,
      nis: '0047',
      nisn: '0011223303',
      nama: 'Citra Dewi',
      jenisKelamin: 'P',
      statusAktif: 'aktif',
    },
    {
      id: 'stu_dani',
      noUrut: 4,
      nis: '0048',
      nisn: '0011223304',
      nama: 'Dani Pratama',
      jenisKelamin: 'L',
      statusAktif: 'aktif',
    },
    {
      id: 'stu_eko',
      noUrut: 5,
      nis: '0049',
      nisn: '0011223305',
      nama: 'Eko Wijaya',
      jenisKelamin: 'L',
      statusAktif: 'aktif',
    },
  ];
}

function makeEmptyRealKelas(
  profile: SchoolProfile,
  _tpList: CustomTPItem[],
  students = makeStudents(),
  archivedSiswa: SiswaItem[] = []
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
    archivedSiswa,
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

function sheetRowsToArrays(sheet: XlsxParsedSheet): string[][] {
  return sheet.rows.map((row) => {
    const maxCol = row.cellsByColIndex.size === 0
      ? -1
      : Math.max(...Array.from(row.cellsByColIndex.keys()));
    const line: string[] = [];
    for (let c = 0; c <= maxCol; c++) {
      line.push(row.cellsByColIndex.get(c)?.rawText ?? '');
    }
    return line;
  });
}

describe('TASK RN-06 — Rekap Nilai Excel (.xlsx) Export & Integrity', () => {
  beforeEach(() => {
    mockStorage.clear();
    saveAsSpy.mockReset();
    vi.restoreAllMocks();
  });

  it('1. Exports a valid 6-sheet OpenXML workbook preserving zero vs null, non-100 normalization, decimals, leading-zero strings, and multi-source lineage', async () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(
      profile.mataPelajaranUtama,
      profile.kelasUtama,
      profile.semester,
      tpList,
      profile
    );

    const archived: SiswaItem = {
      id: 'stu_arch',
      noUrut: 99,
      nis: '0099',
      nisn: '0099999999',
      nama: 'Siswa Pindah Rombel',
      jenisKelamin: 'L',
      statusAktif: 'pindah_rombel',
    };
    const kh = makeEmptyRealKelas(profile, tpList, makeStudents(), [archived]);

    // Legacy / internal_auto assessment evidence on TP 1 for Ani
    kh.daftarNilai[0].nilaiSTS = 88;
    kh.daftarNilai[0].buktiAsesmenSubTP = [
      createBuktiAsesmenEntry({
        tp: tpList[0],
        jenisBukti: 'tes',
        sumberBukti: 'asesmen',
        indikatorYangDiamati: 'Kuis Otomatis AsesMerdeka',
        skor: 85,
        skalaSkor: 100,
        tanggal: '2026-09-10',
      }),
    ];
    saveKelasHarianData(profile, kh);

    // Manual multi-TP assessment (non-100 maxScore = 50)
    const multiTpManual = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      nowIso: '2026-09-15T08:00:00.000Z',
      input: {
        title: 'Proyek Aljabar & Pythagoras',
        category: 'proyek',
        assessmentDate: '2026-09-15',
        tpIds: [tpList[0].id, tpList[1].id],
        defaultMaxScore: 50,
        contributesToFinalGrade: true,
      },
    });
    expect(multiTpManual.ok).toBe(true);

    saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: multiTpManual.assessment!.id,
      rows: [
        { siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '43.5' }, // 87
        { siswaId: 'stu_budi', scoreStatus: 'scored', rawScoreInput: '0' }, // valid numeric 0!
        { siswaId: 'stu_citra', scoreStatus: 'absent', rawScoreInput: '' }, // explicit absent
        { siswaId: 'stu_dani', scoreStatus: 'exempt', rawScoreInput: '' }, // explicit exempt
        // stu_eko missing/blank intentionally
      ],
    });

    // Non-contributing diagnostic assessment
    const diagnosticOnly = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      nowIso: '2026-09-16T08:00:00.000Z',
      input: {
        title: 'Diagnostik Awal TP 1 (Non-Rapor)',
        category: 'formatif',
        assessmentDate: '2026-09-16',
        tpIds: [tpList[0].id],
        defaultMaxScore: 100,
        contributesToFinalGrade: false,
      },
    });
    expect(diagnosticOnly.ok).toBe(true);
    saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: diagnosticOnly.assessment!.id,
      rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '55' }],
    });

    // Excel imported assessment on TP 2 via RN-04 flow
    const excelAssess = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      nowIso: '2026-09-20T08:00:00.000Z',
      input: {
        title: 'Tugas Impor Pythagoras',
        category: 'formatif',
        assessmentDate: '2026-09-20',
        tpIds: [tpList[1].id],
        defaultMaxScore: 100,
        contributesToFinalGrade: true,
      },
    });
    expect(excelAssess.ok).toBe(true);
    const snapBeforeImport = loadRekapNilaiContextSnapshot(profile);
    const tmpl = await generateExcelGradeTemplate({
      profile,
      snapshot: snapBeforeImport,
      assessmentId: excelAssess.assessment!.id,
      generatedAtIso: '2026-09-20T09:00:00.000Z',
    });
    expect(tmpl.ok).toBe(true);
    if (!tmpl.ok) return;

    const parsedTmpl = await parseXlsxWorkbookBytes(tmpl.bytes);
    expect(parsedTmpl.ok).toBe(true);
    if (!parsedTmpl.ok) return;
    const nilaiTmplSheet = parsedTmpl.sheetsByName.get(EXCEL_TEMPLATE_SHEET_NAMES.NILAI)!;
    const editedRows = sheetRowsToArrays(nilaiTmplSheet).map((r, idx) => {
      if (idx === 0) return r;
      if (r[0] === 'stu_ani') {
        return [
          r[0],
          r[1],
          { value: r[2], forceText: true },
          { value: r[3], forceText: true },
          91,
          'scored',
          'Tuntas excel',
        ];
      }
      if (r[0] === 'stu_budi') {
        return [
          r[0],
          r[1],
          { value: r[2], forceText: true },
          { value: r[3], forceText: true },
          0,
          'scored',
          'Skor nol sah',
        ];
      }
      if (r[0] === 'stu_citra') {
        return [
          r[0],
          r[1],
          { value: r[2], forceText: true },
          { value: r[3], forceText: true },
          '',
          'not_assessed',
          'Belum dinilai',
        ];
      }
      return [
        r[0],
        r[1],
        { value: r[2], forceText: true },
        { value: r[3], forceText: true },
        r[4],
        r[5],
        r[6],
      ];
    });
    const metaTmplRows = sheetRowsToArrays(
      parsedTmpl.sheetsByName.get(EXCEL_TEMPLATE_SHEET_NAMES.METADATA)!
    );
    const petunjukTmplRows = sheetRowsToArrays(
      parsedTmpl.sheetsByName.get(EXCEL_TEMPLATE_SHEET_NAMES.PETUNJUK)!
    );
    const filledBytes = await buildXlsxWorkbookBytes({
      sheets: [
        { name: EXCEL_TEMPLATE_SHEET_NAMES.PETUNJUK, rows: petunjukTmplRows },
        { name: EXCEL_TEMPLATE_SHEET_NAMES.NILAI, rows: editedRows },
        { name: EXCEL_TEMPLATE_SHEET_NAMES.METADATA, rows: metaTmplRows },
      ],
    });
    const validatedImport = await parseAndValidateExcelGradeWorkbook({
      bytes: filledBytes,
      fileName: tmpl.fileName,
      profile,
      snapshot: snapBeforeImport,
      targetAssessmentId: excelAssess.assessment!.id,
    });
    expect(validatedImport.canCommitDefault).toBe(true);
    const committedImport = commitExcelGradeImportBatch({
      preview: validatedImport,
      profile,
      kelasHarian: kh,
      tpList,
      actor: { actorName: 'Ibu Nadia, M.Pd.', actorRole: 'teacher' },
      nowIso: '2026-09-20T10:00:00.000Z',
    });
    expect(committedImport.ok).toBe(true);

    // Reassessment on excelAssess for Budi (attempt 1 = 0 -> reassessment attempt 2 = 76)
    const ledgerAfterImport = getGradeRecapLedger(profile)!;
    const budiOrigRec = ledgerAfterImport.records.find(
      (r) => r.siswaId === 'stu_budi' && r.assessmentId === excelAssess.assessment!.id
    )!;
    expect(budiOrigRec).toBeDefined();
    const reassessRec: GradeRecapRecord = {
      id: `${budiOrigRec.id}__reassess2`,
      contextScopeKey: budiOrigRec.contextScopeKey,
      siswaId: 'stu_budi',
      assessmentId: excelAssess.assessment!.id,
      tpIds: [...budiOrigRec.tpIds],
      sourceType: 'manual',
      sourceRef: {
        module: 'manual_entry',
        sourceRecordId: `${budiOrigRec.id}__reassess2`,
      },
      recordGranularity: 'reassessment',
      attemptId: `att_reassess_${budiOrigRec.id}`,
      attemptRole: 'reassessment',
      attemptNumber: 2,
      originalRecordId: budiOrigRec.id,
      scoreStatus: 'scored',
      rawScore: 76,
      maxScore: 100,
      assessmentDate: '2026-09-25',
      notes: 'Perbaikan tugas Pythagoras',
      createdAt: '2026-09-25T08:00:00.000Z',
      updatedAt: '2026-09-25T08:00:00.000Z',
    };
    const upRes = upsertGradeRecapRecord(ledgerAfterImport, reassessRec, {
      actor: 'Ibu Nadia, M.Pd.',
      nowIso: '2026-09-25T08:00:00.000Z',
    });
    expect(upRes.ok).toBe(true);
    saveGradeRecapLedger(profile, upRes.ledger);

    // Also add an isolated different-school and different-semester record that MUST NEVER leak
    const otherSchool = makeProfile({
      schoolId: 'sch_other_isolated',
      namaSekolah: 'SMPN Rahasia Tetangga',
    });
    saveKelasHarianData(
      otherSchool,
      makeEmptyRealKelas(otherSchool, tpList, [
        {
          id: 'stu_outsider',
          noUrut: 1,
          nis: '9999',
          nisn: '9999999999',
          nama: 'Siswa Sekolah Lain',
          jenisKelamin: 'L',
          statusAktif: 'aktif',
        },
      ])
    );

    // Finalize Ani (acknowledging any review warnings cleanly)
    const previewAni = loadRekapNilaiContextSnapshot(profile);
    const readinessAni = evaluateClassCompletenessAndReadiness(previewAni).byStudentId['stu_ani'];
    const finAni = finalizeStudentGradeRecap({
      profile,
      siswaId: 'stu_ani',
      acknowledgedWarningCodes: readinessAni?.warnings.map((w) => w.code),
      acknowledgmentNote: readinessAni?.warnings.length
        ? 'Disahkan dengan catatan TP 3 menyusul.'
        : undefined,
      actor: { actorName: 'Ibu Nadia, M.Pd.', actorRole: 'teacher' },
      nowIso: '2026-10-01T08:00:00.000Z',
    });
    expect(finAni.ok).toBe(true);
    expect(previewAni.activeStudents.length).toBe(5);

    const beforeExportStorage = snapshotLocalStorageMap();
    const auditBefore = getGradeRecapLedger(profile)!.auditTrail.length;

    const gen = await generateRekapNilaiExcelBytes({
      profile,
      generatedAtIso: '2026-10-05T10:00:00.000Z',
    });
    expect(gen.ok).toBe(true);
    if (!gen.ok) return;

    expect(gen.fileName).toBe(DEFAULT_REKAP_EXCEL_FILENAME);

    // Strictly read-only: zero storage & audit mutations
    expect(snapshotLocalStorageMap()).toEqual(beforeExportStorage);
    expect(getGradeRecapLedger(profile)!.auditTrail.length).toBe(auditBefore);

    // Round-trip re-open workbook with parseXlsxWorkbookBytes
    const reopened = await parseXlsxWorkbookBytes(gen.bytes, { maxRowsPerSheet: 5000 });
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;

    expect(reopened.sheetNames).toEqual([
      REKAP_EXCEL_SHEET_NAMES.RINGKASAN,
      REKAP_EXCEL_SHEET_NAMES.REKAP_SISWA,
      REKAP_EXCEL_SHEET_NAMES.RINCIAN_PENILAIAN,
      REKAP_EXCEL_SHEET_NAMES.CAPAIAN_TP,
      REKAP_EXCEL_SHEET_NAMES.KELENGKAPAN,
      REKAP_EXCEL_SHEET_NAMES.METADATA,
    ]);

    // Check OOXML zip structure: zero formula tags (<f>), freeze panes, autoFilter, printSetup present
    const zip = await JSZip.loadAsync(gen.bytes);
    const sheet2Xml = await zip.file('xl/worksheets/sheet2.xml')!.async('string');
    const sheet3Xml = await zip.file('xl/worksheets/sheet3.xml')!.async('string');
    expect(sheet2Xml).toContain('<pane ySplit="4"');
    expect(sheet2Xml).toContain('<autoFilter ref="A4:');
    expect(sheet2Xml).toContain('orientation="landscape"');
    expect(sheet2Xml).not.toContain('<f>');
    expect(sheet3Xml).not.toContain('<f>');

    // 1) Ringkasan verification
    const ringkasan = reopened.sheetsByName.get(REKAP_EXCEL_SHEET_NAMES.RINGKASAN)!;
    const ringkasanText = ringkasan.rows
      .map((r) => Array.from(r.cellsByColIndex.values()).map((c) => c.rawText).join(' | '))
      .join('\n');
    expect(ringkasanText).toContain('SMPN 6 Uji Ekspor');
    expect(ringkasanText).toContain('Dinas Pendidikan Kota Yogyakarta');
    expect(ringkasanText).toContain('Ibu Nadia, M.Pd.');
    expect(ringkasanText).toContain('198702032014022001');
    expect(ringkasanText).toContain('STATUS CAMPURAN (FINAL & DRAF)');
    expect(ringkasanText).not.toContain('Siswa Sekolah Lain');
    expect(ringkasanText).not.toContain('Siswa Pindah Rombel');

    // 2) Rekap Siswa verification (leading zero NIS/NISN, numeric 0 vs blank null, decimal preserved)
    const rekapSiswa = reopened.sheetsByName.get(REKAP_EXCEL_SHEET_NAMES.REKAP_SISWA)!;
    // Title(3 rows) + Header(1) + 5 active students = 9 rows
    expect(rekapSiswa.rows.length).toBe(9);
    const findStudentRow = (nama: string) =>
      rekapSiswa.rows.find((r) => r.cellsByColIndex.get(1)?.rawText === nama)!;

    const rowAni = findStudentRow('Ani Lestari');
    expect(rowAni.cellsByColIndex.get(2)?.cellType).toBe('string');
    expect(rowAni.cellsByColIndex.get(2)?.rawText).toBe('0045');
    expect(rowAni.cellsByColIndex.get(3)?.cellType).toBe('string');
    expect(rowAni.cellsByColIndex.get(3)?.rawText).toBe('0011223301');
    expect(rowAni.cellsByColIndex.get(4)?.cellType).toBe('number');
    expect(rowAni.cellsByColIndex.get(4)?.numericValue).toBeCloseTo(
      gen.exportSnapshot.studentRows.find((r) => r.nama === 'Ani Lestari')!.finalScore!,
      2
    );
    expect(rowAni.cellsByColIndex.get(7)?.rawText).toBe('FINAL');

    const rowBudi = findStudentRow('Budi Santoso');
    expect(rowBudi.cellsByColIndex.get(4)?.cellType).toBe('number');
    expect(rowBudi.cellsByColIndex.get(4)?.numericValue).toBeCloseTo(38, 2); // avg(0, 76) = 38
    expect(rowBudi.cellsByColIndex.get(7)?.rawText).toBe('DRAF');

    const rowEko = findStudentRow('Eko Wijaya');
    // No scores -> blank cell, NOT 0
    expect(rowEko.cellsByColIndex.get(4)?.cellType).toBe('empty');

    // 3) Rincian Penilaian verification:
    // Multi-TP assessment appears ONCE per student (never duplicated per TP), non-contributing labeled excluded,
    // reassessment preserves both Percobaan Awal and selected reassessment, zero vs absent vs exempt vs not_assessed preserved
    const rincian = reopened.sheetsByName.get(REKAP_EXCEL_SHEET_NAMES.RINCIAN_PENILAIAN)!;
    const aniMultiTpRows = rincian.rows.filter(
      (r) =>
        r.cellsByColIndex.get(0)?.rawText === 'Ani Lestari' &&
        r.cellsByColIndex.get(2)?.rawText === 'Proyek Aljabar & Pythagoras'
    );
    expect(aniMultiTpRows.length).toBe(1);
    expect(aniMultiTpRows[0].cellsByColIndex.get(5)?.numericValue).toBe(43.5);
    expect(aniMultiTpRows[0].cellsByColIndex.get(6)?.numericValue).toBe(50);
    expect(aniMultiTpRows[0].cellsByColIndex.get(7)?.numericValue).toBe(87);
    expect(aniMultiTpRows[0].cellsByColIndex.get(10)?.rawText).toContain('TP 1');
    expect(aniMultiTpRows[0].cellsByColIndex.get(10)?.rawText).toContain('TP 2');

    const aniDiagNonFinal = rincian.rows.find(
      (r) =>
        r.cellsByColIndex.get(0)?.rawText === 'Ani Lestari' &&
        r.cellsByColIndex.get(2)?.rawText === 'Diagnostik Awal TP 1 (Non-Rapor)'
    )!;
    expect(aniDiagNonFinal.cellsByColIndex.get(11)?.rawText).toContain(
      'Tidak Masuk Nilai Akhir'
    );

    const budiZeroManual = rincian.rows.find(
      (r) =>
        r.cellsByColIndex.get(0)?.rawText === 'Budi Santoso' &&
        r.cellsByColIndex.get(2)?.rawText === 'Proyek Aljabar & Pythagoras'
    )!;
    expect(budiZeroManual.cellsByColIndex.get(5)?.cellType).toBe('number');
    expect(budiZeroManual.cellsByColIndex.get(5)?.numericValue).toBe(0);

    const citraAbsent = rincian.rows.find(
      (r) =>
        r.cellsByColIndex.get(0)?.rawText === 'Citra Dewi' &&
        r.cellsByColIndex.get(2)?.rawText === 'Proyek Aljabar & Pythagoras'
    )!;
    expect(citraAbsent.cellsByColIndex.get(9)?.rawText).toBe('Tidak mengikuti');

    const daniExempt = rincian.rows.find(
      (r) =>
        r.cellsByColIndex.get(0)?.rawText === 'Dani Pratama' &&
        r.cellsByColIndex.get(2)?.rawText === 'Proyek Aljabar & Pythagoras'
    )!;
    expect(daniExempt.cellsByColIndex.get(9)?.rawText).toBe('Dikecualikan');

    const citraNotAssessed = rincian.rows.find(
      (r) =>
        r.cellsByColIndex.get(0)?.rawText === 'Citra Dewi' &&
        r.cellsByColIndex.get(2)?.rawText === 'Tugas Impor Pythagoras'
    )!;
    expect(citraNotAssessed.cellsByColIndex.get(9)?.rawText).toBe('Belum dinilai');

    const budiReassessRows = rincian.rows.filter(
      (r) =>
        r.cellsByColIndex.get(0)?.rawText === 'Budi Santoso' &&
        r.cellsByColIndex.get(2)?.rawText?.startsWith('Tugas Impor Pythagoras')
    );
    expect(budiReassessRows.length).toBe(2);
    expect(
      budiReassessRows.some((r) => r.cellsByColIndex.get(11)?.rawText.includes('Digantikan'))
    ).toBe(true);
    expect(
      budiReassessRows.some((r) => r.cellsByColIndex.get(5)?.numericValue === 76)
    ).toBe(true);

    // 4) Capaian TP: TP 3 has zero evidence -> NO substitution from class average
    const capaianTp = reopened.sheetsByName.get(REKAP_EXCEL_SHEET_NAMES.CAPAIAN_TP)!;
    const aniTp3 = capaianTp.rows.find(
      (r) =>
        r.cellsByColIndex.get(0)?.rawText === 'Ani Lestari' &&
        r.cellsByColIndex.get(2)?.rawText === 'TP 3'
    )!;
    expect(aniTp3.cellsByColIndex.get(5)?.cellType).toBe('empty');
    expect(aniTp3.cellsByColIndex.get(7)?.rawText).toBe('Bukti Belum Cukup');
    expect(aniTp3.cellsByColIndex.get(8)?.rawText).toBe('Belum Ada Bukti');

    // 5) Metadata contains non-sensitive fields ONLY (no localStorage/Redis keys, tokens, emails)
    const metadata = reopened.sheetsByName.get(REKAP_EXCEL_SHEET_NAMES.METADATA)!;
    const metadataAllText = sheetRowsToArrays(metadata)
      .map((r) => r.join(' '))
      .join('\n');
    expect(metadataAllText).toContain('asesmerdeka_rn06_v1');
    expect(metadataAllText).not.toContain('asesmerdeka_v2:');
    expect(metadataAllText).not.toContain(GRADE_RECAP_LEDGER_V2_PREFIX);
    expect(metadataAllText).not.toContain('upstash');
    expect(metadataAllText).not.toContain('Bearer ');
  });

  it('2. Supports finalized_only filter accurately, reflects reopen history, and handles all-final vs all-draft vs empty finalized filter', async () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(
      profile.mataPelajaranUtama,
      profile.kelasUtama,
      profile.semester,
      tpList,
      profile
    );
    const students = makeStudents().slice(0, 2); // Ani & Budi
    const kh = makeEmptyRealKelas(profile, tpList, students);
    saveKelasHarianData(profile, kh);

    const a1 = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      input: {
        title: 'Ulangan Harian 1',
        category: 'formatif',
        tpIds: tpList.map((t) => t.id),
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
        { siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '85' },
        { siswaId: 'stu_budi', scoreStatus: 'scored', rawScoreInput: '90' },
      ],
    });

    // Before any finalization -> finalized_only returns EXPORT_NO_DATA
    const noFinalRes = await generateRekapNilaiExcelBytes({
      profile,
      filterMode: 'finalized_only',
    });
    expect(noFinalRes.ok).toBe(false);
    if (!noFinalRes.ok) {
      expect(noFinalRes.code).toBe('EXPORT_NO_DATA');
    }

    // Finalize both, then reopen Budi
    expect(
      finalizeStudentGradeRecap({
        profile,
        siswaId: 'stu_ani',
        actor: { actorName: 'Ibu Nadia, M.Pd.', actorRole: 'teacher' },
      }).ok
    ).toBe(true);
    expect(
      finalizeStudentGradeRecap({
        profile,
        siswaId: 'stu_budi',
        actor: { actorName: 'Ibu Nadia, M.Pd.', actorRole: 'teacher' },
      }).ok
    ).toBe(true);

    // When all students finalized -> banner is ALL FINAL
    const allFinalRes = await generateRekapNilaiExcelBytes({ profile });
    expect(allFinalRes.ok).toBe(true);
    if (allFinalRes.ok) {
      expect(allFinalRes.exportSnapshot.summary.documentStatusBanner).toContain(
        'FINAL — SELURUH SISWA TELAH DIFINALISASI'
      );
    }

    // Reopen Budi with explicit reason
    const reopenBudi = reopenStudentGradeRecap({
      profile,
      siswaId: 'stu_budi',
      reason: 'Koreksi nilai remedial Budi',
      actor: { actorName: 'Ibu Nadia, M.Pd.', actorRole: 'teacher' },
    });
    expect(reopenBudi.ok).toBe(true);

    // all_students mode shows reopened note on Budi
    const mixedRes = await generateRekapNilaiExcelBytes({ profile, filterMode: 'all_students' });
    expect(mixedRes.ok).toBe(true);
    if (!mixedRes.ok) return;
    const mixedParsed = await parseXlsxWorkbookBytes(mixedRes.bytes);
    expect(mixedParsed.ok).toBe(true);
    if (mixedParsed.ok) {
      const sheet = mixedParsed.sheetsByName.get(REKAP_EXCEL_SHEET_NAMES.REKAP_SISWA)!;
      const budiRow = sheet.rows.find((r) => r.cellsByColIndex.get(1)?.rawText === 'Budi Santoso')!;
      expect(budiRow.cellsByColIndex.get(7)?.rawText).toContain('Pernah difinalisasi (dibuka kembali)');
    }

    // finalized_only mode exports ONLY Ani across Rekap Siswa, Rincian Penilaian, Capaian TP, Kelengkapan
    const finalOnlyRes = await generateRekapNilaiExcelBytes({
      profile,
      filterMode: 'finalized_only',
    });
    expect(finalOnlyRes.ok).toBe(true);
    if (!finalOnlyRes.ok) return;
    expect(finalOnlyRes.exportSnapshot.summary.documentStatusBanner).toBe(
      'FINAL (TERFILTER — HANYA SISWA FINAL)'
    );
    const parsedFiltered = await parseXlsxWorkbookBytes(finalOnlyRes.bytes);
    expect(parsedFiltered.ok).toBe(true);
    if (!parsedFiltered.ok) return;
    const filteredRekap = parsedFiltered.sheetsByName.get(REKAP_EXCEL_SHEET_NAMES.REKAP_SISWA)!;
    expect(filteredRekap.rows.length).toBe(5); // 3 title + 1 header + 1 student
    expect(filteredRekap.rows[4].cellsByColIndex.get(1)?.rawText).toBe('Ani Lestari');
    const filteredRincian = parsedFiltered.sheetsByName.get(
      REKAP_EXCEL_SHEET_NAMES.RINCIAN_PENILAIAN
    )!;
    const rincianText = sheetRowsToArrays(filteredRincian).flat().join(' ');
    expect(rincianText).toContain('Ani Lestari');
    expect(rincianText).not.toContain('Budi Santoso');
  });

  it('3. Protects simulated class with clear warning banner + null official grades and blocks real empty class', async () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(
      profile.mataPelajaranUtama,
      profile.kelasUtama,
      profile.semester,
      tpList,
      profile
    );

    // 3A. Real empty class -> EXPORT_NO_DATA
    saveKelasHarianData(profile, makeEmptyRealKelas(profile, tpList, []));
    const emptyRes = await generateRekapNilaiExcelBytes({ profile });
    expect(emptyRes.ok).toBe(false);
    if (!emptyRes.ok) {
      expect(emptyRes.code).toBe('EXPORT_NO_DATA');
    }

    // 3B. Simulated class -> exportable cleanly with warning banner & SIMULASI labels
    const simData: KelasHarianData = {
      rombel: profile.rombelAktif,
      mataPelajaran: profile.mataPelajaranUtama,
      semester: profile.semester,
      tahunAjaran: profile.tahunAjaran,
      isSimulated: true,
      dataSource: 'simulated_demo',
      daftarSiswa: makeStudents().slice(0, 2),
      daftarPresensi: [],
      daftarJurnal: [],
      daftarNilai: [],
    };
    saveKelasHarianData(profile, simData);

    const simRes = await generateRekapNilaiExcelBytes({ profile });
    expect(simRes.ok).toBe(true);
    if (!simRes.ok) return;
    const parsedSim = await parseXlsxWorkbookBytes(simRes.bytes);
    expect(parsedSim.ok).toBe(true);
    if (!parsedSim.ok) return;
    const rekap = parsedSim.sheetsByName.get(REKAP_EXCEL_SHEET_NAMES.REKAP_SISWA)!;
    expect(rekap.rows[1].cellsByColIndex.get(0)?.rawText).toContain(
      'DATA SIMULASI — BUKAN DATA AKADEMIK RESMI'
    );
    expect(rekap.rows[4].cellsByColIndex.get(4)?.cellType).toBe('empty');
    expect(rekap.rows[4].cellsByColIndex.get(7)?.rawText).toBe('SIMULASI');
  });

  it('4. Enforces authorization, license gating, staleness detection, and neutralizes formula/XML injection payloads', async () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(
      profile.mataPelajaranUtama,
      profile.kelasUtama,
      profile.semester,
      tpList,
      profile
    );
    const trickyStudent: SiswaItem = {
      id: 'stu_xss',
      noUrut: 1,
      nis: '0001',
      nisn: '0000111122',
      nama: '=CMD("calc") & <script>alert(1)</script>',
      jenisKelamin: 'L',
      statusAktif: 'aktif',
    };
    const kh = makeEmptyRealKelas(profile, tpList, [trickyStudent]);
    saveKelasHarianData(profile, kh);
    const a1 = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      input: {
        title: 'Penilaian 1',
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
      rows: [{ siswaId: 'stu_xss', scoreStatus: 'scored', rawScoreInput: '80' }],
    });

    // Wrong authorizedSchoolId -> EXPORT_UNAUTHORIZED
    const wrongSchool = await generateRekapNilaiExcelBytes({
      profile,
      authorizedSchoolId: 'sch_other',
    });
    expect(wrongSchool.ok).toBe(false);
    if (!wrongSchool.ok) expect(wrongSchool.code).toBe('EXPORT_UNAUTHORIZED');

    // Disallowed role -> EXPORT_UNAUTHORIZED
    const studentActor = await generateRekapNilaiExcelBytes({
      profile,
      actor: { actorName: 'Murid', actorRole: 'student' },
    });
    expect(studentActor.ok).toBe(false);
    if (!studentActor.ok) expect(studentActor.code).toBe('EXPORT_UNAUTHORIZED');

    // Default license gating in downloadRekapNilaiExcel blocks unlicensed download
    const unlicensed = await downloadRekapNilaiExcel({ profile });
    expect(unlicensed.ok).toBe(false);
    if (!unlicensed.ok) expect(unlicensed.code).toBe('EXPORT_UNAUTHORIZED');
    expect(saveAsSpy).not.toHaveBeenCalled();

    // Licensed download succeeds & invokes saveAs
    vi.spyOn(licenseManager, 'requireActiveLicenseForAction').mockReturnValue(true);
    const licensed = await downloadRekapNilaiExcel({ profile });
    expect(licensed.ok).toBe(true);
    expect(saveAsSpy).toHaveBeenCalledTimes(1);

    // Staleness check after score edit with prior snapshot
    const snapBefore = prepareGradeRecapExportSnapshot({ profile });
    expect(snapBefore.ok).toBe(true);
    if (!snapBefore.ok) return;

    saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: a1.assessment!.id,
      rows: [{ siswaId: 'stu_xss', scoreStatus: 'scored', rawScoreInput: '95' }],
    });

    const staleAttempt = await generateRekapNilaiExcelBytes({
      exportSnapshot: snapBefore.snapshot,
    });
    expect(staleAttempt.ok).toBe(false);
    if (!staleAttempt.ok) expect(staleAttempt.code).toBe('EXPORT_SNAPSHOT_STALE');

    // Neutralized XML/formula payload round-trip check
    const cleanGen = await generateRekapNilaiExcelBytes({ profile });
    expect(cleanGen.ok).toBe(true);
    if (!cleanGen.ok) return;
    const reopened = await parseXlsxWorkbookBytes(cleanGen.bytes);
    expect(reopened.ok).toBe(true);
    if (reopened.ok) {
      const sheet = reopened.sheetsByName.get(REKAP_EXCEL_SHEET_NAMES.REKAP_SISWA)!;
      expect(sheet.rows[4].cellsByColIndex.get(1)?.cellType).toBe('string');
      expect(sheet.rows[4].cellsByColIndex.get(1)?.rawText).toBe(
        '=CMD("calc") & <script>alert(1)</script>'
      );
    }
  });

  it('5. Handles large 45-student x 12-assessment datasets without crashing and round-trips every row cleanly', async () => {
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
      id: `stu_big_${idx + 1}`,
      noUrut: idx + 1,
      nis: String(idx + 1).padStart(4, '0'),
      nisn: `0026${String(idx + 1).padStart(6, '0')}`,
      nama: `Siswa Uji Besar Nomor ${idx + 1}`,
      jenisKelamin: idx % 2 === 0 ? 'P' : 'L',
      statusAktif: 'aktif',
    }));
    const kh = makeEmptyRealKelas(profile, tpList, students);
    saveKelasHarianData(profile, kh);

    let ledger = getGradeRecapLedger(profile)!;
    for (let a = 1; a <= 12; a++) {
      const defRes = saveManualAssessmentDefinition({
        profile,
        kelasHarian: kh,
        tpList,
        nowIso: `2026-09-${String(a + 1).padStart(2, '0')}T08:00:00.000Z`,
        input: {
          title: `Penilaian Besar Ke-${a}`,
          category: 'formatif',
          assessmentDate: `2026-09-${String(a + 1).padStart(2, '0')}`,
          tpIds: [tpList[a % tpList.length].id],
          defaultMaxScore: 100,
          contributesToFinalGrade: true,
        },
      });
      expect(defRes.ok).toBe(true);
      ledger = getGradeRecapLedger(profile)!;
      const assess = defRes.assessment!;
      const upDef = upsertGradeAssessment(ledger, assess);
      ledger = upDef.ledger;

      for (let sIdx = 0; sIdx < students.length; sIdx++) {
        const stu = students[sIdx];
        const score = 70 + ((sIdx + a) % 30);
        const rec: GradeRecapRecord = {
          id: `rec_big_${a}_${stu.id}`,
          contextScopeKey: ledger.context.scopeKey,
          siswaId: stu.id,
          assessmentId: assess.id,
          tpIds: [...assess.tpIds],
          sourceType: 'manual',
          sourceRef: {
            module: 'manual_entry',
            sourceRecordId: `rec_big_${a}_${stu.id}`,
          },
          recordGranularity: 'assessment_record',
          attemptId: `att_big_${a}_${stu.id}`,
          attemptRole: 'initial',
          attemptNumber: 1,
          scoreStatus: 'scored',
          rawScore: score,
          maxScore: 100,
          assessmentDate: assess.assessmentDate,
          createdAt: '2026-09-20T08:00:00.000Z',
          updatedAt: '2026-09-20T08:00:00.000Z',
        };
        const u = upsertGradeRecapRecord(ledger, rec);
        expect(u.ok).toBe(true);
        ledger = u.ledger;
      }
      saveGradeRecapLedger(profile, ledger);
    }

    const res = await generateRekapNilaiExcelBytes({ profile });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const reopened = await parseXlsxWorkbookBytes(res.bytes, { maxRowsPerSheet: 5000 });
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;

    const rekap = reopened.sheetsByName.get(REKAP_EXCEL_SHEET_NAMES.REKAP_SISWA)!;
    expect(rekap.rows.length).toBe(49); // 4 header/title rows + 45 students
    expect(rekap.rows[4].cellsByColIndex.get(4)?.cellType).toBe('number');
    const rincian = reopened.sheetsByName.get(REKAP_EXCEL_SHEET_NAMES.RINCIAN_PENILAIAN)!;
    expect(rincian.rows.length).toBe(4 + 45 * 12); // 544 rows
  });
});
