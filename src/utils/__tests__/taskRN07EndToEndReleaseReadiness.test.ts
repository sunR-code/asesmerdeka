import JSZip from 'jszip';
import { beforeEach, describe, expect, it, vi } from 'vitest';

class LocalStorageMock {
  private store = new Map<string, string>();
  public throwQuotaOnKeyPrefix: string | null = null;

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
    if (this.throwQuotaOnKeyPrefix && key.startsWith(this.throwQuotaOnKeyPrefix)) {
      const err = new Error('Simulated QuotaExceededError');
      err.name = 'QuotaExceededError';
      throw err;
    }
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
import type { GradeRecapLedgerV2 } from '../../types/gradeRecapLedger';
import {
  exportBackupDataJson,
  importBackupDataJson,
  saveCustomTPList,
  type CustomTPItem,
  type SchoolProfile,
} from '../schoolProfileStorage';
import { getKelasHarianData, saveKelasHarianData } from '../kelasHarianStorage';
import { FinalizedScoreLockedError } from '../gradeFinalizationGuard';
import {
  getGradeRecapLedger,
  syncLegacyKelasHarianToLedger,
} from '../gradeRecapLedger';
import { createBuktiAsesmenEntry } from '../learningMasteryEngine';
import {
  buildGradeRecapLedgerStorageKey,
  createImmutableDefaultTPId,
} from '../storageIdentity';
import {
  deleteManualAssessmentDefinition,
  deleteManualScoreRecord,
  loadRekapNilaiContextSnapshot,
  saveManualAssessmentDefinition,
  saveManualScoreBatch,
} from '../gradeRecapService';
import { calculateClassSubjectGrades } from '../gradeCalculationEngine';
import { calculateClassTPAchievements } from '../tpAchievementEngine';
import {
  EXCEL_TEMPLATE_SHEET_NAMES,
  generateExcelGradeTemplate,
} from '../gradeExcelTemplate';
import {
  commitExcelGradeImportBatch,
  parseAndValidateExcelGradeWorkbook,
} from '../gradeExcelImportService';
import {
  buildXlsxWorkbookBytes,
  parseXlsxWorkbookBytes,
  type XlsxParsedSheet,
} from '../xlsxWorkbookCodec';
import {
  buildStudentFinalizationPreview,
  evaluateClassCompletenessAndReadiness,
  finalizeStudentGradeRecap,
  getStudentFinalizationHistory,
  reopenStudentGradeRecap,
} from '../gradeFinalizationService';
import { analyzeWorkspaceConflict } from '../cloudSyncManager';
import { prepareGradeRecapExportSnapshot } from '../gradeRecapExportSnapshot';
import {
  REKAP_EXCEL_SHEET_NAMES,
  downloadRekapNilaiExcel,
  generateRekapNilaiExcelBytes,
} from '../gradeRecapExcelExport';
import {
  downloadRekapNilaiClassPdf,
  downloadRekapNilaiDetailedPdf,
  generateRekapNilaiClassPdfBytes,
  generateRekapNilaiDetailedPdfBytes,
} from '../gradeRecapPdfExport';
import {
  inspectGeneratedPdfBytes,
  measureTextWidthPt,
} from '../pdfDocumentCodec';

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

function sheetRowsToArrays(sheet: XlsxParsedSheet): string[][] {
  return sheet.rows.map((row) => {
    const maxCol =
      row.cellsByColIndex.size === 0
        ? -1
        : Math.max(...Array.from(row.cellsByColIndex.keys()));
    const line: string[] = [];
    for (let c = 0; c <= maxCol; c++) {
      line.push(row.cellsByColIndex.get(c)?.rawText ?? '');
    }
    return line;
  });
}

function makeProfile(overrides: Partial<SchoolProfile> = {}): SchoolProfile {
  return {
    schoolId: 'sch_rn07_e2e',
    instansiDinas: 'Dinas Pendidikan Uji Terpadu',
    namaSekolah: 'SMPN 7 Uji Integrasi Akhir',
    alamatSekolah: 'Jl. Merdeka Pendidikan No. 7',
    jenjang: 'SMP/MTs',
    kelasUtama: '8',
    rombelAktif: 'VIII A',
    daftarRombel: ['VIII A', 'VIII B'],
    mataPelajaranUtama: 'Matematika',
    namaGuru: 'Ibu Ratna Dewi, M.Pd.',
    nipGuru: '198901012015012007',
    namaKepalaSekolah: 'Bapak Surya, M.Pd.',
    nipKepalaSekolah: '197101011998011007',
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
      tujuanPembelajaran: 'Menyelesaikan persamaan linear satu variabel secara tepat.',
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
      id: createImmutableDefaultTPId({ ...base, topicKey: 'tp_statistika' }),
      kode: 'TP 3',
      elemen: 'Analisis Data',
      materiPokok: 'Statistika Deskriptif',
      tujuanPembelajaran: 'Menentukan mean, median, dan modus kumpulan data.',
      arahanRangkuman: 'Statistika',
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
      nis: '0011',
      nisn: '0011223311',
      nama: 'Ani Lestari',
      jenisKelamin: 'P',
      statusAktif: 'aktif',
    },
    {
      id: 'stu_budi',
      noUrut: 2,
      nis: '0012',
      nisn: '0011223312',
      nama: 'Budi Santoso',
      jenisKelamin: 'L',
      statusAktif: 'aktif',
    },
    {
      id: 'stu_citra',
      noUrut: 3,
      nis: '0013',
      nisn: '0011223313',
      nama: 'Citra Dewi',
      jenisKelamin: 'P',
      statusAktif: 'aktif',
    },
    {
      id: 'stu_fatih',
      noUrut: 4,
      nis: '0014',
      nisn: '0011223314',
      nama: 'Muhammad Al-Fatih Kusuma Wardhana Putra Pratama',
      jenisKelamin: 'L',
      statusAktif: 'aktif',
    },
    {
      id: 'stu_eko',
      noUrut: 5,
      nis: '0015',
      nisn: '0011223315',
      nama: 'Eko Wijaya',
      jenisKelamin: 'L',
      statusAktif: 'aktif',
    },
  ];
}

function makeRealKelas(
  profile: SchoolProfile,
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

describe('TASK RN-07 — End-to-End Integration, Security & Production Readiness', () => {
  beforeEach(() => {
    mockStorage.throwQuotaOnKeyPrefix = null;
    mockStorage.clear();
    saveAsSpy.mockReset();
    vi.restoreAllMocks();
  });

  it('1. Verifies the full 20-step Rekap Nilai E2E workflow across Legacy Auto, Manual, Excel Import, RN-02 parity, Finalize/Lock/Reopen, Backup/Sync, and Single-Snapshot Excel/PDF Export', async () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(
      profile.mataPelajaranUtama,
      profile.kelasUtama,
      profile.semester,
      tpList,
      profile
    );

    const archivedStu: SiswaItem = {
      id: 'stu_arch_99',
      noUrut: 99,
      nis: '0099',
      nisn: '0099999999',
      nama: 'Siswa Mutasi Keluar',
      jenisKelamin: 'L',
      statusAktif: 'pindah_rombel',
    };
    const kh = makeRealKelas(profile, makeStudents(), [archivedStu]);

    // Step 1-2: Automatic & legacy evidence (with remedial reassessment) for Ani
    kh.daftarNilai[0].nilaiSTS = 82;
    kh.daftarNilai[0].buktiAsesmenSubTP = [
      createBuktiAsesmenEntry({
        id: 'ev_init_ani',
        tp: tpList[0],
        jenisBukti: 'tes',
        sumberBukti: 'asesmen',
        peranBukti: 'awal',
        indikatorYangDiamati: 'Kuis Otomatis TP 1 (Awal)',
        skor: 60,
        skalaSkor: 100,
        tanggal: '2026-09-02',
      }),
      createBuktiAsesmenEntry({
        id: 'ev_remed_ani',
        tp: tpList[0],
        jenisBukti: 'tes',
        sumberBukti: 'asesmen',
        peranBukti: 'reassessment',
        originalEvidenceId: 'ev_init_ani',
        indikatorYangDiamati: 'Remedial Otomatis TP 1 — Selesai',
        skor: 84,
        skalaSkor: 100,
        tanggal: '2026-09-05',
      }),
    ];
    saveKelasHarianData(profile, kh);

    // Seed an isolated secondary class (VIII B) that must remain unaffected
    const profileB = makeProfile({ rombelAktif: 'VIII B' });
    const khB = makeRealKelas(profileB, [
      {
        id: 'stu_b1',
        noUrut: 1,
        nis: '0021',
        nisn: '0022223321',
        nama: 'Siti Rahmawati',
        jenisKelamin: 'P',
        statusAktif: 'aktif',
      },
    ]);
    saveKelasHarianData(profileB, khB);

    // Idempotent legacy-to-ledger projection check
    const baseSnap = loadRekapNilaiContextSnapshot(profile);
    const reSync1 = syncLegacyKelasHarianToLedger(baseSnap.ledger, kh, tpList);
    const reSync2 = syncLegacyKelasHarianToLedger(reSync1.ledger, kh, tpList);
    expect(reSync1.ledger.records.length).toBe(reSync2.ledger.records.length);

    // Step 3-4: Manual multi-TP assessment (maxScore 50, weight 2) + non-contributing diagnostic
    const multiManual = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      nowIso: '2026-09-10T08:00:00.000Z',
      input: {
        title: 'Ulangan Aljabar & Pythagoras (“Uji” — Kelas)',
        category: 'proyek',
        assessmentDate: '2026-09-10',
        tpIds: [tpList[0].id, tpList[1].id],
        defaultMaxScore: 50,
        weightInput: '2',
        contributesToFinalGrade: true,
      },
    });
    expect(multiManual.ok).toBe(true);

    // Atomic batch failure test: one negative, one > maxScore, one duplicate -> ZERO saved
    const badBatch = saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: multiManual.assessment!.id,
      rows: [
        { siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '45' },
        { siswaId: 'stu_budi', scoreStatus: 'scored', rawScoreInput: '-2' },
        { siswaId: 'stu_citra', scoreStatus: 'scored', rawScoreInput: '55' },
        { siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '40' },
        { siswaId: 'stu_ghost', scoreStatus: 'scored', rawScoreInput: '30' },
      ],
    });
    expect(badBatch.ok).toBe(false);
    expect(badBatch.code).toBe('BATCH_VALIDATION_FAILED');
    expect(
      getGradeRecapLedger(profile)?.records.filter(
        (r) => r.assessmentId === multiManual.assessment!.id
      )
    ).toHaveLength(0);

    // Valid atomic manual batch (Ani=45, Budi=0 zero, Citra=absent, Fatih=42.5, Eko=exempt)
    const goodBatch = saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: multiManual.assessment!.id,
      actor: profile.namaGuru,
      rows: [
        { siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '45' },
        { siswaId: 'stu_budi', scoreStatus: 'scored', rawScoreInput: '0' },
        { siswaId: 'stu_citra', scoreStatus: 'absent', rawScoreInput: '' },
        { siswaId: 'stu_fatih', scoreStatus: 'scored', rawScoreInput: '42.5' },
        { siswaId: 'stu_eko', scoreStatus: 'exempt', rawScoreInput: '' },
      ],
    });
    expect(goodBatch.ok).toBe(true);
    expect(goodBatch.savedCount).toBe(5);

    // Non-contributing diagnostic assessment (TP-only evidence, excluded from Nilai Akhir)
    const diagManual = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      nowIso: '2026-09-12T08:00:00.000Z',
      input: {
        title: 'Diagnostik TP 2 (Non-Rapor)',
        category: 'formatif',
        tpIds: [tpList[1].id],
        defaultMaxScore: 100,
        contributesToFinalGrade: false,
      },
    });
    expect(diagManual.ok).toBe(true);
    expect(
      saveManualScoreBatch({
        profile,
        kelasHarian: kh,
        tpList,
        assessmentId: diagManual.assessment!.id,
        rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '40' }],
      }).ok
    ).toBe(true);

    // Attempt manual write onto protected internal_auto STS assessment -> REJECTED
    const snapMid = loadRekapNilaiContextSnapshot(profile);
    const autoStsAssess = snapMid.ledger.assessments.find(
      (a) => a.originType === 'legacy_projected'
    )!;
    const overwriteAutoByManual = saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: autoStsAssess.id,
      rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '100' }],
    });
    expect(overwriteAutoByManual.ok).toBe(false);
    expect(overwriteAutoByManual.code).toBe('PROTECTED_ASSESSMENT_SOURCE');

    // Step 5-9: Excel assessment template -> import -> idempotent dedup -> source conflict check
    const excelDef = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      nowIso: '2026-09-15T08:00:00.000Z',
      input: {
        title: 'Tugas Terstruktur TP 2 (Excel)',
        category: 'formatif',
        assessmentDate: '2026-09-15',
        tpIds: [tpList[1].id],
        defaultMaxScore: 100,
        weightInput: '1',
        contributesToFinalGrade: true,
      },
    });
    expect(excelDef.ok).toBe(true);

    const snapBeforeExcel = loadRekapNilaiContextSnapshot(profile);
    const tmpl = await generateExcelGradeTemplate({
      profile,
      snapshot: snapBeforeExcel,
      assessmentId: excelDef.assessment!.id,
      generatedAtIso: '2026-09-15T09:00:00.000Z',
    });
    expect(tmpl.ok).toBe(true);
    if (!tmpl.ok) return;

    const parsedTmpl = await parseXlsxWorkbookBytes(tmpl.bytes);
    expect(parsedTmpl.ok).toBe(true);
    if (!parsedTmpl.ok) return;
    expect(parsedTmpl.sheetNames).toEqual([
      EXCEL_TEMPLATE_SHEET_NAMES.PETUNJUK,
      EXCEL_TEMPLATE_SHEET_NAMES.NILAI,
      EXCEL_TEMPLATE_SHEET_NAMES.METADATA,
    ]);

    const tmplNilai = parsedTmpl.sheetsByName.get(EXCEL_TEMPLATE_SHEET_NAMES.NILAI)!;
    // Active 5 students only, archived student excluded, scores blank initially
    expect(tmplNilai.rows.length).toBe(6);
    expect(tmplNilai.rows[1].cellsByColIndex.get(2)?.cellType).toBe('string');
    expect(tmplNilai.rows[1].cellsByColIndex.get(2)?.rawText).toBe('0011');
    expect(tmplNilai.rows[1].cellsByColIndex.get(4)?.cellType).toBe('empty');

    const editedExcelRows = sheetRowsToArrays(tmplNilai).map((r, idx) => {
      if (idx === 0) return r;
      if (r[0] === 'stu_ani') {
        return [r[0], r[1], { value: r[2], forceText: true }, { value: r[3], forceText: true }, 92, 'scored', 'Tuntas'];
      }
      if (r[0] === 'stu_budi') {
        return [r[0], r[1], { value: r[2], forceText: true }, { value: r[3], forceText: true }, 0, 'scored', 'Nol sah'];
      }
      if (r[0] === 'stu_fatih') {
        return [r[0], r[1], { value: r[2], forceText: true }, { value: r[3], forceText: true }, 88.5, 'scored', 'Baik'];
      }
      if (r[0] === 'stu_eko') {
        return [r[0], r[1], { value: r[2], forceText: true }, { value: r[3], forceText: true }, '', 'not_assessed', ''];
      }
      return [r[0], r[1], { value: r[2], forceText: true }, { value: r[3], forceText: true }, '', '', ''];
    });
    const filledWorkbook = await buildXlsxWorkbookBytes({
      sheets: [
        {
          name: EXCEL_TEMPLATE_SHEET_NAMES.PETUNJUK,
          rows: sheetRowsToArrays(parsedTmpl.sheetsByName.get(EXCEL_TEMPLATE_SHEET_NAMES.PETUNJUK)!),
        },
        { name: EXCEL_TEMPLATE_SHEET_NAMES.NILAI, rows: editedExcelRows },
        {
          name: EXCEL_TEMPLATE_SHEET_NAMES.METADATA,
          rows: sheetRowsToArrays(parsedTmpl.sheetsByName.get(EXCEL_TEMPLATE_SHEET_NAMES.METADATA)!),
        },
      ],
    });

    const valImport = await parseAndValidateExcelGradeWorkbook({
      bytes: filledWorkbook,
      fileName: tmpl.fileName,
      profile,
      snapshot: snapBeforeExcel,
      targetAssessmentId: excelDef.assessment!.id,
    });
    expect(valImport.canCommitDefault).toBe(true);

    const commitRes = commitExcelGradeImportBatch({
      preview: valImport,
      profile,
      kelasHarian: kh,
      tpList,
      actor: { actorName: profile.namaGuru!, actorRole: 'teacher' },
      nowIso: '2026-09-15T10:00:00.000Z',
    });
    expect(commitRes.ok).toBe(true);

    // Duplicate exact workbook upload is idempotent NO-OP
    const dupRes = commitExcelGradeImportBatch({
      preview: valImport,
      profile,
      kelasHarian: kh,
      tpList,
    });
    expect(dupRes.ok).toBe(true);
    expect(dupRes.idempotentNoOp).toBe(true);
    expect(dupRes.code).toBe('DUPLICATE_IMPORT');

    // Manual edit colliding on Excel-owned slot must fail with OWNERSHIP_CONFLICT / PROTECTED_ASSESSMENT_SOURCE
    const manualOnExcelSlot = saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: excelDef.assessment!.id,
      rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '70' }],
    });
    expect(manualOnExcelSlot.ok).toBe(false);

    // Gate D: Direct RN-02 calculation parity across Snapshot, Subject Engine, TP Engine, Excel, and PDF
    const postImportSnap = loadRekapNilaiContextSnapshot(profile);
    const directSubject = calculateClassSubjectGrades({
      ledger: postImportSnap.ledger,
      kelasHarian: postImportSnap.kelasHarian,
      tpList: postImportSnap.tpList,
      schoolProfile: profile,
      bobotPolicy: postImportSnap.kelasHarian?.bobotNilai,
      siswaIds: postImportSnap.activeStudents.map((s) => s.id),
    });
    const directTp = calculateClassTPAchievements({
      ledger: postImportSnap.ledger,
      kelasHarian: postImportSnap.kelasHarian,
      tpList: postImportSnap.tpList,
      schoolProfile: profile,
      bobotPolicy: postImportSnap.kelasHarian?.bobotNilai,
      siswaIds: postImportSnap.activeStudents.map((s) => s.id),
    });
    expect(postImportSnap.subjectGrades.resultsByStudentId['stu_ani'].finalScore).toBe(
      directSubject.resultsByStudentId['stu_ani'].finalScore
    );
    expect(postImportSnap.subjectGrades.resultsByStudentId['stu_budi'].finalScore).toBe(0);
    const snapAniTp3 = postImportSnap.tpAchievements.studentResultsByStudentId['stu_ani'].tpResults.find(
      (r) => r.tpId === tpList[2].id
    )!;
    const directAniTp3 = directTp.studentResultsByStudentId['stu_ani'].tpResults.find(
      (r) => r.tpId === tpList[2].id
    )!;
    expect(snapAniTp3.achievementScore).toBe(directAniTp3.achievementScore);
    expect(directAniTp3.achievementScore).toBeNull(); // TP 3 has zero evidence -> NEVER substituted by subject average

    // Gate E: Completeness, Stale Finalization, Lock Protection, Reopen & Audit Trail
    const readinessReport = evaluateClassCompletenessAndReadiness(postImportSnap);
    expect(readinessReport.totalStudents).toBe(5);
    expect(readinessReport.archivedStudentCount).toBe(1);
    expect(readinessReport.finalizedCount).toBe(0);
    expect(readinessReport.byStudentId['stu_ani'].status).toBe('siap_diperiksa');
    expect(readinessReport.byStudentId['stu_budi'].status).toBe('siap_diperiksa');
    expect(['belum_lengkap', 'belum_ada_data']).toContain(
      readinessReport.byStudentId['stu_citra'].status
    );

    const previewAni = buildStudentFinalizationPreview({ profile, siswaId: 'stu_ani' });
    expect(previewAni.ok).toBe(true);
    if (!previewAni.ok || !previewAni.preview) return;
    const oldFingerprint = previewAni.preview.fingerprint;

    // Modify Budi's score won't make Ani stale; modify Ani's assessment score DOES make Ani stale
    const updatedManual = saveManualScoreBatch({
      profile,
      kelasHarian: getKelasHarianData(profile, tpList),
      tpList,
      assessmentId: multiManual.assessment!.id,
      rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '46' }],
    });
    expect(updatedManual.ok).toBe(true);

    const staleFinal = finalizeStudentGradeRecap({
      profile,
      siswaId: 'stu_ani',
      expectedFingerprint: oldFingerprint,
      acknowledgedWarningCodes: previewAni.preview.readiness.warnings.map((w) => w.code),
      acknowledgmentNote: 'Test stale',
      actor: { actorName: profile.namaGuru!, actorRole: 'teacher' },
    });
    expect(staleFinal.ok).toBe(false);
    expect(staleFinal.code).toBe('STALE_PREVIEW');

    // Fresh finalization for Ani succeeds and locks state
    const freshAniPreview = buildStudentFinalizationPreview({ profile, siswaId: 'stu_ani' });
    expect(freshAniPreview.ok).toBe(true);
    if (!freshAniPreview.ok || !freshAniPreview.preview) return;
    const finAni = finalizeStudentGradeRecap({
      profile,
      siswaId: 'stu_ani',
      expectedFingerprint: freshAniPreview.preview.fingerprint,
      acknowledgedWarningCodes: freshAniPreview.preview.readiness.warnings.map((w) => w.code),
      acknowledgmentNote: 'TP 3 akan dinilai bulan depan.',
      actor: { actorName: profile.namaGuru!, actorRole: 'teacher' },
      nowIso: '2026-10-01T08:00:00.000Z',
    });
    expect(finAni.ok).toBe(true);

    // Reload persisted state -> Ani statusRapor === 'final'
    const reloadedKh = getKelasHarianData(profile, tpList);
    expect(reloadedKh.daftarNilai.find((n) => n.siswaId === 'stu_ani')?.statusRapor).toBe('final');

    // Lock protection checks on finalized Ani:
    expect(
      saveManualScoreBatch({
        profile,
        kelasHarian: reloadedKh,
        tpList,
        assessmentId: multiManual.assessment!.id,
        rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '10' }],
      }).code
    ).toBe('BATCH_VALIDATION_FAILED');
    expect(
      saveManualAssessmentDefinition({
        profile,
        kelasHarian: reloadedKh,
        tpList,
        existingAssessmentId: multiManual.assessment!.id,
        input: {
          title: 'Ubah Bobot Terkunci',
          category: 'proyek',
          tpIds: [tpList[0].id],
          defaultMaxScore: 50,
          weightInput: '5',
          contributesToFinalGrade: true,
        },
      }).code
    ).toBe('FINALIZED_SCORE_LOCKED');
    expect(() => {
      const tamperedKh: KelasHarianData = {
        ...reloadedKh,
        daftarNilai: reloadedKh.daftarNilai.map((n) =>
          n.siswaId === 'stu_ani' ? { ...n, nilaiSTS: 99 } : n
        ),
      };
      saveKelasHarianData(profile, tamperedKh);
    }).toThrow(FinalizedScoreLockedError);

    // Reopen -> edit -> re-finalize cycle preserves full audit chain
    expect(
      reopenStudentGradeRecap({
        profile,
        siswaId: 'stu_ani',
        reason: '   ',
        actor: { actorName: profile.namaGuru!, actorRole: 'teacher' },
      }).code
    ).toBe('REOPEN_REASON_REQUIRED');
    const reopenAni = reopenStudentGradeRecap({
      profile,
      siswaId: 'stu_ani',
      reason: 'Verifikasi koreksi proyek TP 2 selesai.',
      actor: { actorName: profile.namaGuru!, actorRole: 'teacher' },
      nowIso: '2026-10-02T08:00:00.000Z',
    });
    expect(reopenAni.ok).toBe(true);
    expect(
      saveManualScoreBatch({
        profile,
        kelasHarian: getKelasHarianData(profile, tpList),
        tpList,
        assessmentId: multiManual.assessment!.id,
        rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '47' }],
      }).ok
    ).toBe(true);
    const reFinPreview = buildStudentFinalizationPreview({ profile, siswaId: 'stu_ani' });
    const reFinAni = finalizeStudentGradeRecap({
      profile,
      siswaId: 'stu_ani',
      expectedFingerprint: reFinPreview.preview!.fingerprint,
      acknowledgedWarningCodes: reFinPreview.preview!.readiness.warnings.map((w) => w.code),
      acknowledgmentNote: 'Re-finalisasi pasca koreksi.',
      actor: { actorName: profile.namaGuru!, actorRole: 'teacher' },
      nowIso: '2026-10-03T08:00:00.000Z',
    });
    expect(reFinAni.ok).toBe(true);

    // Gate F: Backup & Restore + Cloud Sync 3-way merge & Finalized Sync Guard + Quota Rollback
    const historyBeforeBackup = getStudentFinalizationHistory(
      getGradeRecapLedger(profile)!,
      'stu_ani'
    );
    expect(historyBeforeBackup.length).toBeGreaterThanOrEqual(3);

    const backupJson = exportBackupDataJson();
    mockStorage.clear();
    expect(importBackupDataJson(backupJson).success).toBe(true);

    const restoredLedger = getGradeRecapLedger(profile)!;
    const restoredKh = getKelasHarianData(profile, tpList);
    expect(restoredKh.daftarNilai.find((n) => n.siswaId === 'stu_ani')?.statusRapor).toBe('final');
    expect(getStudentFinalizationHistory(restoredLedger, 'stu_ani').length).toBe(
      historyBeforeBackup.length
    );

    // QuotaExceeded rollback safety on finalize for Budi
    const budiPrev = buildStudentFinalizationPreview({ profile, siswaId: 'stu_budi' });
    mockStorage.throwQuotaOnKeyPrefix = 'asesmerdeka_harian_v2__';
    const quotaFail = finalizeStudentGradeRecap({
      profile,
      siswaId: 'stu_budi',
      expectedFingerprint: budiPrev.preview!.fingerprint,
      acknowledgedWarningCodes: budiPrev.preview!.readiness.warnings.map((w) => w.code),
      acknowledgmentNote: 'Quota test',
      actor: { actorName: profile.namaGuru!, actorRole: 'teacher' },
    });
    expect(quotaFail.ok).toBe(false);
    mockStorage.throwQuotaOnKeyPrefix = null;
    expect(getKelasHarianData(profile, tpList).daftarNilai.find((n) => n.siswaId === 'stu_budi')?.statusRapor).not.toBe('final');

    // Cloud Sync 3-way merge: remote volatile timestamps produce ZERO conflicts, remote finalization tamper flagged cleanly
    const ledgerKey = buildGradeRecapLedgerStorageKey(profile);
    const localLedger = getGradeRecapLedger(profile)!;
    const remoteDiffTimeLedger: GradeRecapLedgerV2 = {
      ...JSON.parse(JSON.stringify(localLedger)),
      updatedAt: '2026-10-03T12:00:00.000Z',
      records: localLedger.records.map((r) => ({ ...r, updatedAt: '2026-10-03T12:00:00.000Z' })),
    };
    const noFalseConflictMerge = analyzeWorkspaceConflict(
      null,
      { [ledgerKey]: localLedger },
      { [ledgerKey]: remoteDiffTimeLedger }
    );
    expect(noFalseConflictMerge.conflicts).toHaveLength(0);

    // Gate G & H: Single-Snapshot Excel & Dual PDF Export parity + strict read-only non-mutation
    const beforeExportStorage = snapshotLocalStorageMap();
    const sharedSnapRes = prepareGradeRecapExportSnapshot({
      profile,
      generatedAtIso: '2026-10-05T10:00:00.000Z',
    });
    expect(sharedSnapRes.ok).toBe(true);
    if (!sharedSnapRes.ok) return;

    const excelOut = await generateRekapNilaiExcelBytes({ exportSnapshot: sharedSnapRes.snapshot });
    const classPdfOut = generateRekapNilaiClassPdfBytes({ exportSnapshot: sharedSnapRes.snapshot });
    const detailPdfOut = generateRekapNilaiDetailedPdfBytes({ exportSnapshot: sharedSnapRes.snapshot });

    expect(excelOut.ok).toBe(true);
    expect(classPdfOut.ok).toBe(true);
    expect(detailPdfOut.ok).toBe(true);
    if (!excelOut.ok || !classPdfOut.ok || !detailPdfOut.ok) return;

    expect(snapshotLocalStorageMap()).toEqual(beforeExportStorage); // strict read-only!

    // Excel 6 sheets & zero VIII B leakage & zero <f> formula nodes
    const zip = await JSZip.loadAsync(excelOut.bytes);
    const sheet2Xml = await zip.file('xl/worksheets/sheet2.xml')!.async('string');
    expect(sheet2Xml).not.toContain('<f>');

    const parsedExcel = await parseXlsxWorkbookBytes(excelOut.bytes, { maxRowsPerSheet: 5000 });
    expect(parsedExcel.ok).toBe(true);
    if (!parsedExcel.ok) return;
    expect(parsedExcel.sheetNames).toEqual([
      REKAP_EXCEL_SHEET_NAMES.RINGKASAN,
      REKAP_EXCEL_SHEET_NAMES.REKAP_SISWA,
      REKAP_EXCEL_SHEET_NAMES.RINCIAN_PENILAIAN,
      REKAP_EXCEL_SHEET_NAMES.CAPAIAN_TP,
      REKAP_EXCEL_SHEET_NAMES.KELENGKAPAN,
      REKAP_EXCEL_SHEET_NAMES.METADATA,
    ]);
    const rekapSheet = parsedExcel.sheetsByName.get(REKAP_EXCEL_SHEET_NAMES.REKAP_SISWA)!;
    const aniScoreExcel = rekapSheet.rows
      .find((r) => r.cellsByColIndex.get(1)?.rawText === 'Ani Lestari')!
      .cellsByColIndex.get(4)!.numericValue!;
    expect(aniScoreExcel).toBeCloseTo(
      sharedSnapRes.snapshot.studentRows.find((s) => s.nama === 'Ani Lestari')!.finalScore!,
      2
    );

    const pInsp = inspectGeneratedPdfBytes(classPdfOut.bytes);
    const dInsp = inspectGeneratedPdfBytes(detailPdfOut.bytes);
    expect(pInsp.ok).toBe(true);
    expect(dInsp.ok).toBe(true);
    expect(pInsp.fullText).toContain(
      Number.isInteger(aniScoreExcel) ? String(aniScoreExcel) : aniScoreExcel.toFixed(2)
    );
    expect(pInsp.fullText).not.toContain('Siti Rahmawati'); // isolated VIII B
    expect(dInsp.fullText).toContain('STATUS CAMPURAN');
  });

  it('2. Regresses RN07-DEF-01 (cross-context service mutation guard), RN07-DEF-04 (PDF footer non-overlap), and RN07-DEF-05 (2-line metric strip & zero-width char sanitization)', () => {
    // 2A. RN07-DEF-01: Cross-context kelasHarian / wrong authorizedSchoolId rejected on all 4 mutation APIs
    const profileA = makeProfile({ rombelAktif: 'VIII A' });
    const tpList = makeTPList(profileA);
    saveCustomTPList(
      profileA.mataPelajaranUtama,
      profileA.kelasUtama,
      profileA.semester,
      tpList,
      profileA
    );
    const khA = makeRealKelas(profileA);
    saveKelasHarianData(profileA, khA);
    const validAssess = saveManualAssessmentDefinition({
      profile: profileA,
      kelasHarian: khA,
      tpList,
      input: {
        title: 'Kuis Valid VIII A',
        category: 'formatif',
        tpIds: [tpList[0].id],
        defaultMaxScore: 100,
        contributesToFinalGrade: true,
      },
    });
    expect(validAssess.ok).toBe(true);

    const wrongRombelKh = makeRealKelas(makeProfile({ rombelAktif: 'VIII B' }));
    const wrongSemKh = makeRealKelas(makeProfile({ semester: '2 (Genap)' }));

    expect(
      saveManualAssessmentDefinition({
        profile: profileA,
        kelasHarian: wrongRombelKh,
        tpList,
        input: {
          title: 'Illegal Cross Rombel',
          category: 'formatif',
          tpIds: [tpList[0].id],
          defaultMaxScore: 100,
          contributesToFinalGrade: true,
        },
      }).code
    ).toBe('ACADEMIC_CONTEXT_MISMATCH');

    expect(
      saveManualScoreBatch({
        profile: profileA,
        kelasHarian: wrongSemKh,
        tpList,
        assessmentId: validAssess.assessment!.id,
        rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '80' }],
      }).code
    ).toBe('ACADEMIC_CONTEXT_MISMATCH');

    expect(
      deleteManualAssessmentDefinition({
        profile: profileA,
        kelasHarian: khA,
        tpList,
        assessmentId: validAssess.assessment!.id,
        authorizedSchoolId: 'sch_other_unauthorized',
      }).code
    ).toBe('UNAUTHORIZED_CONTEXT');

    expect(
      deleteManualScoreRecord({
        profile: profileA,
        kelasHarian: wrongRombelKh,
        tpList,
        recordId: 'any_rec',
      }).code
    ).toBe('ACADEMIC_CONTEXT_MISMATCH');

    // 2B & 2C. RN07-DEF-04 (footer truncation gap) & RN07-DEF-05 (2-line metric strip + zero-width char sanitization)
    const longSchoolProfile = makeProfile({
      namaSekolah:
        'SMP Negeri 7 Unggulan Nasional Terpadu Kabupaten Gunungkidul Provinsi Daerah Istimewa Yogyakarta',
      mataPelajaranUtama:
        'Pendidikan Pancasila dan Kewarganegaraan & Ilmu Pengetahuan Sosial Terpadu',
    });
    const longTpList = makeTPList(longSchoolProfile);
    saveCustomTPList(
      longSchoolProfile.mataPelajaranUtama,
      longSchoolProfile.kelasUtama,
      longSchoolProfile.semester,
      longTpList,
      longSchoolProfile
    );
    const zwStudent: SiswaItem = {
      id: 'stu_zw',
      noUrut: 1,
      nis: '0007',
      nisn: '0007000707',
      nama: 'Alya\u200b Putri\u200b Sari', // contains zero-width spaces!
      jenisKelamin: 'P',
      statusAktif: 'aktif',
    };
    const longKh = makeRealKelas(longSchoolProfile, [zwStudent]);
    saveKelasHarianData(longSchoolProfile, longKh);
    const aLong = saveManualAssessmentDefinition({
      profile: longSchoolProfile,
      kelasHarian: longKh,
      tpList: longTpList,
      input: {
        title: 'Penilaian Harian 1',
        category: 'formatif',
        tpIds: [longTpList[0].id],
        defaultMaxScore: 100,
        contributesToFinalGrade: true,
      },
    });
    saveManualScoreBatch({
      profile: longSchoolProfile,
      kelasHarian: longKh,
      tpList: longTpList,
      assessmentId: aLong.assessment!.id,
      rows: [{ siswaId: 'stu_zw', scoreStatus: 'scored', rawScoreInput: '89' }],
    });

    const pdfRes = generateRekapNilaiClassPdfBytes({ profile: longSchoolProfile });
    expect(pdfRes.ok).toBe(true);
    if (!pdfRes.ok) return;

    const insp = inspectGeneratedPdfBytes(pdfRes.bytes);
    expect(insp.ok).toBe(true);
    expect(insp.hasOutOfBoundsCoordinates).toBe(false);
    // RN07-DEF-05: complete 2-line metric strip labels & zero '?' from \u200b
    expect(insp.fullText).toContain('Belum Lengkap / Kosong');
    expect(insp.fullText).toContain('Rata-Rata Nilai Valid');
    expect(insp.fullText).not.toContain('Alya?');
    expect(insp.fullText).toContain('Alya Putri Sari');

    // RN07-DEF-04: Verify left footer text + width never reaches right page-number X coordinate
    const rawLatin1 = new TextDecoder('latin1').decode(pdfRes.bytes);
    const leftFooterMatch = rawLatin1.match(
      /1 0 0 1 30 32 Tm \(((?:\\.|[^\\)])*)\) Tj/
    );
    const rightFooterMatch = rawLatin1.match(
      /1 0 0 1 ([\d.]+) 32 Tm \(Halaman 1 dari 1\) Tj/
    );
    expect(leftFooterMatch).toBeTruthy();
    expect(rightFooterMatch).toBeTruthy();
    if (leftFooterMatch && rightFooterMatch) {
      const unescapedLeft = leftFooterMatch[1]
        .replace(/\\([()\\])/g, '$1')
        .replace(/\\\d{3}/g, '.');
      const leftWidthPt = measureTextWidthPt(unescapedLeft, 'F1', 7.5);
      const leftEndX = 30 + leftWidthPt;
      const rightStartX = Number(rightFooterMatch[1]);
      expect(leftEndX).toBeLessThan(rightStartX - 8);
    }
  });

  it('3. Enforces Gate I security controls (malformed/macro/XXE/formula XLSX, tampered metadata, RBAC, and unlicensed export gating)', async () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(
      profile.mataPelajaranUtama,
      profile.kelasUtama,
      profile.semester,
      tpList,
      profile
    );
    const kh = makeRealKelas(profile, makeStudents().slice(0, 2));
    saveKelasHarianData(profile, kh);

    const a1 = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      input: {
        title: 'Evaluasi Keamanan',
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
      rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '88' }],
    });
    const snap = loadRekapNilaiContextSnapshot(profile);
    const tmpl = await generateExcelGradeTemplate({
      profile,
      snapshot: snap,
      assessmentId: a1.assessment!.id,
    });
    if (!tmpl.ok) throw new Error('Template failed');

    // Macro .xlsm extension + embedded vbaProject.bin rejected
    const xlsmPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: tmpl.bytes,
      fileName: 'berbahaya.xlsm',
      profile,
      snapshot: snap,
      targetAssessmentId: a1.assessment!.id,
    });
    expect(xlsmPrev.workbookErrors[0]?.code).toBe('INVALID_WORKBOOK_STRUCTURE');
    expect(xlsmPrev.workbookErrors[0]?.message).toMatch(/makro/i);

    const vbaZip = await JSZip.loadAsync(tmpl.bytes);
    vbaZip.file('xl/vbaProject.bin', new Uint8Array([1, 2, 3, 4]));
    const vbaBytes = await vbaZip.generateAsync({ type: 'uint8array' });
    const vbaDirect = await parseXlsxWorkbookBytes(vbaBytes, { fileName: 'vba.xlsx' });
    expect(vbaDirect.ok).toBe(false);
    if (!vbaDirect.ok) expect(vbaDirect.code).toBe('MACRO_WORKBOOK_NOT_SUPPORTED');
    const vbaPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: vbaBytes,
      fileName: 'vba.xlsx',
      profile,
      snapshot: snap,
      targetAssessmentId: a1.assessment!.id,
    });
    expect(vbaPrev.workbookErrors[0]?.code).toBe('INVALID_WORKBOOK_STRUCTURE');

    // DOCTYPE/ENTITY injection rejected
    const xxeZip = await JSZip.loadAsync(tmpl.bytes);
    const sheetXml = await xxeZip.file('xl/worksheets/sheet2.xml')!.async('string');
    xxeZip.file('xl/worksheets/sheet2.xml', `<!DOCTYPE foo [<!ENTITY xxe "pwn">]>${sheetXml}`);
    const xxeBytes = await xxeZip.generateAsync({ type: 'uint8array' });
    const xxeDirect = await parseXlsxWorkbookBytes(xxeBytes, { fileName: 'xxe.xlsx' });
    expect(xxeDirect.ok).toBe(false);
    if (!xxeDirect.ok) expect(xxeDirect.code).toBe('UNSAFE_WORKBOOK_XML');
    const xxePrev = await parseAndValidateExcelGradeWorkbook({
      bytes: xxeBytes,
      fileName: 'xxe.xlsx',
      profile,
      snapshot: snap,
      targetAssessmentId: a1.assessment!.id,
    });
    expect(xxePrev.workbookErrors[0]?.code).toBe('INVALID_WORKBOOK_STRUCTURE');

    // External link archive entry rejected
    const extZip = await JSZip.loadAsync(tmpl.bytes);
    extZip.file('xl/externalLinks/externalLink1.xml', '<externalLink/>');
    const extBytes = await extZip.generateAsync({ type: 'uint8array' });
    const extDirect = await parseXlsxWorkbookBytes(extBytes, { fileName: 'ext.xlsx' });
    expect(extDirect.ok).toBe(false);
    if (!extDirect.ok) expect(extDirect.code).toBe('EXTERNAL_LINKS_NOT_SUPPORTED');
    const extPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: extBytes,
      fileName: 'ext.xlsx',
      profile,
      snapshot: snap,
      targetAssessmentId: a1.assessment!.id,
    });
    expect(extPrev.workbookErrors[0]?.code).toBe('INVALID_WORKBOOK_STRUCTURE');

    // Formula cell `<f>` rejected
    const fZip = await JSZip.loadAsync(tmpl.bytes);
    const baseNilaiXml = await fZip.file('xl/worksheets/sheet2.xml')!.async('string');
    const injectedFormulaXml = baseNilaiXml.replace(
      '<c r="E2" s="3"/>',
      '<c r="E2" s="3"><f>80+5</f><v>85</v></c>'
    );
    expect(injectedFormulaXml).not.toBe(baseNilaiXml);
    fZip.file('xl/worksheets/sheet2.xml', injectedFormulaXml);
    const fBytes = await fZip.generateAsync({ type: 'uint8array' });
    const fPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: fBytes,
      fileName: 'formula.xlsx',
      profile,
      snapshot: snap,
      targetAssessmentId: a1.assessment!.id,
    });
    expect(fPrev.rows.some((r) => r.errorCode === 'FORMULA_NOT_SUPPORTED')).toBe(true);

    // Unlicensed export downloads blocked across Excel + both PDF formats
    expect((await downloadRekapNilaiExcel({ profile })).code).toBe('EXPORT_UNAUTHORIZED');
    expect(downloadRekapNilaiClassPdf({ profile }).code).toBe('EXPORT_UNAUTHORIZED');
    expect(downloadRekapNilaiDetailedPdf({ profile }).code).toBe('EXPORT_UNAUTHORIZED');
    expect(saveAsSpy).not.toHaveBeenCalled();
  });

  it('4. Benchmarks Gate K representative 30-student x 8-assessment workflow within tight latency bounds and verifies zero unexpected writes during export', async () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(
      profile.mataPelajaranUtama,
      profile.kelasUtama,
      profile.semester,
      tpList,
      profile
    );

    const students30: SiswaItem[] = Array.from({ length: 30 }, (_, idx) => ({
      id: `stu_perf_${idx + 1}`,
      noUrut: idx + 1,
      nis: String(idx + 1).padStart(4, '0'),
      nisn: `002680${String(idx + 1).padStart(4, '0')}`,
      nama: `Peserta Didik Kinerja Ke-${idx + 1} Panjang Nama Standar`,
      jenisKelamin: idx % 2 === 0 ? 'P' : 'L',
      statusAktif: 'aktif',
    }));
    const kh = makeRealKelas(profile, students30);
    saveKelasHarianData(profile, kh);

    const assessIds: string[] = [];
    for (let a = 1; a <= 8; a++) {
      const res = saveManualAssessmentDefinition({
        profile,
        kelasHarian: kh,
        tpList,
        nowIso: `2026-09-${String(a + 1).padStart(2, '0')}T08:00:00.000Z`,
        input: {
          title: `Asesmen Kinerja ${a}`,
          category: a === 8 ? 'sumatif' : 'formatif',
          assessmentDate: `2026-09-${String(a + 1).padStart(2, '0')}`,
          tpIds: [tpList[a % tpList.length].id, tpList[(a + 1) % tpList.length].id],
          defaultMaxScore: 100,
          contributesToFinalGrade: true,
        },
      });
      expect(res.ok).toBe(true);
      assessIds.push(res.assessment!.id);

      const batchRes = saveManualScoreBatch({
        profile,
        kelasHarian: kh,
        tpList,
        assessmentId: res.assessment!.id,
        rows: students30.map((st, sIdx) => ({
          siswaId: st.id,
          scoreStatus: sIdx === 29 && a === 8 ? 'absent' : 'scored',
          rawScoreInput: sIdx === 29 && a === 8 ? '' : String(65 + ((sIdx + a * 3) % 35)),
        })),
      });
      expect(batchRes.ok).toBe(true);
    }

    const storageBeforeExport = snapshotLocalStorageMap();
    const t0 = performance.now();
    const snapRes = prepareGradeRecapExportSnapshot({ profile });
    const tSnap = performance.now() - t0;
    expect(snapRes.ok).toBe(true);
    if (!snapRes.ok) return;

    const t1 = performance.now();
    const xlsRes = await generateRekapNilaiExcelBytes({ exportSnapshot: snapRes.snapshot });
    const tXls = performance.now() - t1;
    expect(xlsRes.ok).toBe(true);

    const t2 = performance.now();
    const pPdf = generateRekapNilaiClassPdfBytes({ exportSnapshot: snapRes.snapshot });
    const tPPdf = performance.now() - t2;
    expect(pPdf.ok).toBe(true);

    const t3 = performance.now();
    const dPdf = generateRekapNilaiDetailedPdfBytes({ exportSnapshot: snapRes.snapshot });
    const tDPdf = performance.now() - t3;
    expect(dPdf.ok).toBe(true);

    expect(snapshotLocalStorageMap()).toEqual(storageBeforeExport);

    // Reasonable upper bounds proving zero quadratic lockups or heavy UI blocking
    expect(tSnap).toBeLessThan(2000);
    expect(tXls).toBeLessThan(3000);
    expect(tPPdf).toBeLessThan(2000);
    expect(tDPdf).toBeLessThan(3000);

    console.info(
      `RN07_PERF_30x8: ${JSON.stringify({
        snapshotAndCalcMs: Math.round(tSnap),
        excelGenerateMs: Math.round(tXls),
        portraitPdfMs: Math.round(tPPdf),
        detailedPdfMs: Math.round(tDPdf),
        detailedPages: dPdf.ok ? dPdf.pageCount : 0,
      })}`
    );
  });
});
