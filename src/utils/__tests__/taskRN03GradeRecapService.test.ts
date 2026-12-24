import { beforeEach, describe, expect, it } from 'vitest';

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

import { saveCustomTPList, type CustomTPItem, type SchoolProfile } from '../schoolProfileStorage';
import type { KelasHarianData, SiswaItem } from '../../types/kelasHarian';
import type { GradeAssessmentDefinition, GradeRecapRecord } from '../../types/gradeRecapLedger';
import {
  createEmptyGradeRecapLedger,
  getGradeRecapLedger,
  saveGradeRecapLedger,
  syncLegacyKelasHarianToLedger,
  upsertGradeAssessment,
  upsertGradeRecapRecord,
} from '../gradeRecapLedger';
import { createBuktiAsesmenEntry } from '../learningMasteryEngine';
import { computeNilaiAkhir, saveKelasHarianData } from '../kelasHarianStorage';
import {
  createImmutableDefaultTPId,
  GRADE_RECAP_LEDGER_V2_PREFIX,
} from '../storageIdentity';
import { analyzeWorkspaceConflict } from '../cloudSyncManager';
import {
  deleteManualAssessmentDefinition,
  deleteManualScoreRecord,
  discoverAvailableAcademicContexts,
  loadRekapNilaiContextSnapshot,
  previewManualScoreBatchCalculation,
  saveManualAssessmentDefinition,
  saveManualScoreBatch,
} from '../gradeRecapService';

function makeProfile(overrides: Partial<SchoolProfile> = {}): SchoolProfile {
  return {
    schoolId: 'sch_rn03_svc',
    instansiDinas: 'Dinas Pendidikan Uji',
    namaSekolah: 'SMPN Uji RN-03',
    alamatSekolah: 'Jl. Pendidikan No. 3',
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
      materiPokok: 'Operasi Aljabar',
      tujuanPembelajaran: 'Menyelesaikan operasi bentuk aljabar linear.',
      arahanRangkuman: 'Aljabar linear',
      alokasiJP: 4,
      mingguMulai: 1,
      mingguSelesai: 2,
      kktpMinTuntas: 75,
    },
    {
      id: createImmutableDefaultTPId({ ...base, topicKey: 'geometri' }),
      kode: 'TP 2',
      elemen: 'Geometri',
      materiPokok: 'Teorema Pythagoras',
      tujuanPembelajaran: 'Menentukan panjang sisi segitiga siku-siku.',
      arahanRangkuman: 'Pythagoras',
      alokasiJP: 4,
      mingguMulai: 3,
      mingguSelesai: 4,
      kktpMinTuntas: 75,
    },
  ];
}

function makeRoster(): SiswaItem[] {
  return [
    {
      id: 'stu_ani',
      noUrut: 1,
      nis: '24001',
      nisn: '0011223301',
      nama: 'Ani Lestari',
      jenisKelamin: 'P',
      statusAktif: 'aktif',
    },
    {
      id: 'stu_budi',
      noUrut: 2,
      nis: '24002',
      nisn: '0011223302',
      nama: 'Budi Santoso',
      jenisKelamin: 'L',
      statusAktif: 'aktif',
    },
    {
      id: 'stu_citra',
      noUrut: 3,
      nis: '24003',
      nisn: '0011223303',
      nama: 'Citra Dewi',
      jenisKelamin: 'P',
      statusAktif: 'aktif',
    },
  ];
}

function makeRealKelasHarian(
  profile: SchoolProfile,
  tpList: CustomTPItem[],
  opts?: { finalizeFirstStudent?: boolean }
): KelasHarianData {
  const roster = makeRoster();
  return {
    rombel: profile.rombelAktif,
    mataPelajaran: profile.mataPelajaranUtama,
    semester: profile.semester,
    tahunAjaran: profile.tahunAjaran,
    isSimulated: false,
    dataSource: 'user_imported',
    verifiedActualAt: '2026-10-10T09:00:00.000Z',
    daftarSiswa: roster,
    daftarPresensi: [],
    daftarJurnal: [],
    daftarNilai: [
      {
        siswaId: 'stu_ani',
        nama: 'Ani Lestari',
        nis: '24001',
        nilaiFormatif: { [tpList[0].id]: 80 },
        nilaiSTS: 80,
        nilaiSAS: null,
        nilaiAkhir: 80,
        predikatKKTP: 'Baik',
        statusNilai: 'sebagian',
        statusRapor: opts?.finalizeFirstStudent ? 'final' : 'draf',
        deskripsiRapor: 'Baik',
      },
      {
        siswaId: 'stu_budi',
        nama: 'Budi Santoso',
        nis: '24002',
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
        siswaId: 'stu_citra',
        nama: 'Citra Dewi',
        nis: '24003',
        nilaiFormatif: {},
        nilaiSTS: null,
        nilaiSAS: null,
        nilaiAkhir: null,
        predikatKKTP: 'Belum Dinilai',
        statusNilai: 'belum_dinilai',
        statusRapor: 'belum_lengkap',
        deskripsiRapor: '',
      },
    ],
  };
}

describe('TASK RN-03 — Grade Recap Service, Manual Assessments & Manual Score Entry', () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
  });

  it('1. Discovers active academic contexts strictly within schoolId, never writes during read, and isolates empty vs simulated data', () => {
    const profileA = makeProfile({ schoolId: 'sch_A', rombelAktif: 'VIII A' });
    const tpA = makeTPList(profileA);
    const khA = makeRealKelasHarian(profileA, tpA);
    saveKelasHarianData(profileA, khA);

    // Other school, year, rombel, semester must NOT leak
    const profileOtherSchool = makeProfile({
      schoolId: 'sch_B',
      tahunAjaran: '2024/2025',
      rombelAktif: 'IX Z',
      mataPelajaranUtama: 'Bahasa Jepang',
    });
    saveKelasHarianData(
      profileOtherSchool,
      makeRealKelasHarian(profileOtherSchool, makeTPList(profileOtherSchool))
    );

    const emptyProfile = makeProfile({
      schoolId: 'sch_A',
      rombelAktif: 'VIII B',
      semester: '2 (Genap)',
    });
    const keysBeforeRead = globalThis.localStorage.length;
    const emptySnapshot = loadRekapNilaiContextSnapshot(emptyProfile);
    // Zero writes on read (did NOT call getKelasHarianData and generate 30 dummy students!)
    expect(globalThis.localStorage.length).toBe(keysBeforeRead);
    expect(emptySnapshot.activeStudents).toHaveLength(0);
    expect(emptySnapshot.isSimulatedData).toBe(false);
    expect(emptySnapshot.summary.readinessState).toBe('no_data');
    expect(emptySnapshot.subjectGrades.studentResults).toHaveLength(0);

    const discovered = discoverAvailableAcademicContexts(profileA);
    expect(discovered.schoolId).toBe('sch_A');
    expect(discovered.tahunAjaranOptions).not.toContain('2024/2025');
    expect(discovered.rombelOptions).not.toContain('IX Z');
    expect(discovered.mataPelajaranOptions).not.toContain('Bahasa Jepang');
    expect(discovered.savedContexts.length).toBe(1);
    expect(discovered.savedContexts[0].rombel).toBe('VIII A');

    // Simulated dataset guard
    const simProfile = makeProfile({ schoolId: 'sch_sim', rombelAktif: 'VIII A' });
    const simTp = makeTPList(simProfile);
    const simKh: KelasHarianData = {
      ...makeRealKelasHarian(simProfile, simTp),
      isSimulated: true,
      dataSource: 'simulation_demo',
    };
    saveKelasHarianData(simProfile, simKh);

    const simSnapshot = loadRekapNilaiContextSnapshot(simProfile);
    expect(simSnapshot.isSimulatedData).toBe(true);
    expect(simSnapshot.summary.readinessState).toBe('simulated');
    expect(simSnapshot.activeStudents).toHaveLength(0);

    const blockedSimCreate = saveManualAssessmentDefinition({
      profile: simProfile,
      kelasHarian: simKh,
      tpList: simTp,
      input: {
        title: 'Kuis Demo',
        category: 'formatif',
        tpIds: [simTp[0].id],
        defaultMaxScore: 100,
        contributesToFinalGrade: true,
      },
    });
    expect(blockedSimCreate.ok).toBe(false);
    expect(blockedSimCreate.code).toBe('SIMULATED_DATA_BLOCKED');
  });

  it('2. Creates, edits, and deletes manual assessments with multi-TP, weight rules, contributesToFinalGrade, and rejection of invalid/protected edits', () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);
    const [tp1, tp2] = tpList;
    const kh = makeRealKelasHarian(profile, tpList);
    saveKelasHarianData(profile, kh);

    // Reject invalid title, invalid maxScore, zero/negative weight, foreign TP ID, and non-final-grade with 0 TPs
    expect(
      saveManualAssessmentDefinition({
        profile,
        kelasHarian: kh,
        tpList,
        input: {
          title: '   ',
          category: 'formatif',
          tpIds: [tp1.id],
          defaultMaxScore: 100,
          contributesToFinalGrade: true,
        },
      }).ok
    ).toBe(false);

    expect(
      saveManualAssessmentDefinition({
        profile,
        kelasHarian: kh,
        tpList,
        input: {
          title: 'Bad Weight',
          category: 'formatif',
          tpIds: [tp1.id],
          defaultMaxScore: 50,
          weightInput: '0',
          contributesToFinalGrade: true,
        },
      }).ok
    ).toBe(false);

    expect(
      saveManualAssessmentDefinition({
        profile,
        kelasHarian: kh,
        tpList,
        input: {
          title: 'Foreign TP',
          category: 'formatif',
          tpIds: ['tp_from_other_semester'],
          defaultMaxScore: 50,
          contributesToFinalGrade: true,
        },
      }).ok
    ).toBe(false);

    expect(
      saveManualAssessmentDefinition({
        profile,
        kelasHarian: kh,
        tpList,
        input: {
          title: 'No TP & No Final',
          category: 'formatif',
          tpIds: [],
          defaultMaxScore: 50,
          contributesToFinalGrade: false,
        },
      }).ok
    ).toBe(false);

    // Create valid multi-TP manual assessment with custom maxScore 50 and explicit weight 2
    const createRes = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      input: {
        title: 'Proyek Terpadu Aljabar-Pythagoras',
        category: 'proyek',
        assessmentDate: '2026-10-12',
        tpIds: [tp1.id, tp2.id],
        defaultMaxScore: 50,
        weightInput: '2',
        contributesToFinalGrade: true,
        description: 'Mengukur TP 1 dan TP 2 sekaligus.',
      },
    });
    expect(createRes.ok).toBe(true);
    expect(createRes.warnings && createRes.warnings.length).toBeGreaterThan(0); // Mixed with unweighted legacy assessments
    const proyekId = createRes.assessment!.id;

    // Create assessment with contributesToFinalGrade: false (TP-only formative diagnostic)
    const tpOnlyRes = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      input: {
        title: 'Latihan Diagnostik TP 2',
        category: 'formatif',
        tpIds: [tp2.id],
        defaultMaxScore: 20,
        contributesToFinalGrade: false,
      },
    });
    expect(tpOnlyRes.ok).toBe(true);

    // Enter scores for Budi on both assessments: Proyek = 45/50 (90), TP2-only = 10/20 (50)
    const scoreRes1 = saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: proyekId,
      rows: [
        { siswaId: 'stu_budi', scoreStatus: 'scored', rawScoreInput: '45', notes: 'Sangat baik' },
      ],
    });
    expect(scoreRes1.ok).toBe(true);

    const scoreRes2 = saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: tpOnlyRes.assessment!.id,
      rows: [{ siswaId: 'stu_budi', scoreStatus: 'scored', rawScoreInput: '10' }],
    });
    expect(scoreRes2.ok).toBe(true);

    const snapshot = loadRekapNilaiContextSnapshot(profile);
    const budiSubj = snapshot.subjectGrades.resultsByStudentId['stu_budi'];
    const budiTp1 = snapshot.tpAchievements.studentResultsByStudentId['stu_budi'].resultsByTpId[tp1.id];
    const budiTp2 = snapshot.tpAchievements.studentResultsByStudentId['stu_budi'].resultsByTpId[tp2.id];

    // Budi's Subject Grade includes Proyek (90) counted ONCE, and excludes TP2-only (contributesToFinalGrade: false) -> 90!
    expect(budiSubj.includedAssessmentCount).toBe(1);
    expect(budiSubj.finalScore).toBe(90);
    expect(
      budiSubj.diagnostics.some((d) => d.code === 'ASSESSMENT_EXCLUDED_FROM_FINAL_GRADE')
    ).toBe(true);

    // Budi's TP1 = 90 (from Proyek); Budi's TP2 = (90*2 + 50*1) / 3 = 76.67 (both Proyek and TP2-only apply!)
    expect(budiTp1.achievementScore).toBe(90);
    expect(budiTp1.masteryStatus).toBe('Tercapai');
    expect(budiTp2.achievementScore).toBe(76.67);
    expect(budiTp2.masteryStatus).toBe('Tercapai');

    // Prevent lowering defaultMaxScore below Budi's saved rawScore (45)
    const shrinkErr = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      existingAssessmentId: proyekId,
      input: {
        title: 'Proyek Terpadu',
        category: 'proyek',
        tpIds: [tp1.id, tp2.id],
        defaultMaxScore: 40,
        weightInput: '2',
        contributesToFinalGrade: true,
      },
    });
    expect(shrinkErr.ok).toBe(false);
    expect(shrinkErr.code).toBe('MAX_SCORE_BELOW_EXISTING_SCORES');

    // Prevent editing/deleting legacy automatic assessment
    const autoAssess = snapshot.ledger.assessments.find((a) => a.originType === 'legacy_projected')!;
    const protectedEdit = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      existingAssessmentId: autoAssess.id,
      input: {
        title: 'Hack Auto',
        category: 'sts',
        tpIds: [],
        defaultMaxScore: 100,
        contributesToFinalGrade: true,
      },
    });
    expect(protectedEdit.ok).toBe(false);
    expect(protectedEdit.code).toBe('PROTECTED_ASSESSMENT_SOURCE');

    const protectedDelete = deleteManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: autoAssess.id,
    });
    expect(protectedDelete.ok).toBe(false);
    expect(protectedDelete.code).toBe('PROTECTED_ASSESSMENT_SOURCE');
  });

  it('3. Enforces atomic manual score batch validation (0 vs blank, absent, exempt, not_assessed, invalid rejections) and protects auto/excel/finalized records', () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);
    const kh = makeRealKelasHarian(profile, tpList, { finalizeFirstStudent: true });
    saveKelasHarianData(profile, kh);

    const createRes = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      input: {
        title: 'Ulangan Harian 1',
        category: 'formatif',
        tpIds: [tpList[0].id],
        defaultMaxScore: 50,
        contributesToFinalGrade: true,
      },
    });
    const assessId = createRes.assessment!.id;

    // Bad batch: stu_budi valid 0, stu_citra invalid -5 => MUST abort ENTIRE batch with ZERO partial saves!
    const badNegBatch = saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: assessId,
      rows: [
        { siswaId: 'stu_budi', scoreStatus: 'scored', rawScoreInput: '0' },
        { siswaId: 'stu_citra', scoreStatus: 'scored', rawScoreInput: '-5' },
      ],
    });
    expect(badNegBatch.ok).toBe(false);
    expect(badNegBatch.rowErrors['stu_citra']).toBeTruthy();
    expect(
      getGradeRecapLedger(profile)!.records.filter((r) => r.assessmentId === assessId)
    ).toHaveLength(0);

    // Reject score > maxScore, empty score with 'scored', unknown student, duplicate student rows
    for (const badRow of [
      [{ siswaId: 'stu_budi', scoreStatus: 'scored' as const, rawScoreInput: '55' }],
      [{ siswaId: 'stu_budi', scoreStatus: 'scored' as const, rawScoreInput: '' }],
      [{ siswaId: 'ghost_student', scoreStatus: 'scored' as const, rawScoreInput: '40' }],
      [
        { siswaId: 'stu_budi', scoreStatus: 'scored' as const, rawScoreInput: '40' },
        { siswaId: 'stu_budi', scoreStatus: 'scored' as const, rawScoreInput: '42' },
      ],
    ]) {
      const failRes = saveManualScoreBatch({
        profile,
        kelasHarian: kh,
        tpList,
        assessmentId: assessId,
        rows: badRow,
      });
      expect(failRes.ok).toBe(false);
      expect(
        getGradeRecapLedger(profile)!.records.filter((r) => r.assessmentId === assessId)
      ).toHaveLength(0);
    }

    // Reject finalizing lock bypass (attempting to save manual score for finalized stu_ani)
    const finalizedFail = saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: assessId,
      rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '40' }],
    });
    expect(finalizedFail.ok).toBe(false);
    expect(finalizedFail.rowErrors['stu_ani']).toMatch(/Final/i);

    // Valid batch for draft students: Budi = explicit 0, Citra = absent
    const validBatch = saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: assessId,
      rows: [
        { siswaId: 'stu_budi', scoreStatus: 'scored', rawScoreInput: '0', notes: 'Nilai nol nyata' },
        { siswaId: 'stu_citra', scoreStatus: 'absent', rawScoreInput: '' },
      ],
    });
    expect(validBatch.ok).toBe(true);
    expect(validBatch.savedCount).toBe(2);

    const snap1 = loadRekapNilaiContextSnapshot(profile);
    expect(snap1.subjectGrades.resultsByStudentId['stu_budi'].finalScore).toBe(0);
    expect(snap1.tpAchievements.studentResultsByStudentId['stu_budi'].resultsByTpId[tpList[0].id].achievementScore).toBe(0);
    expect(snap1.tpAchievements.studentResultsByStudentId['stu_budi'].resultsByTpId[tpList[0].id].masteryStatus).toBe('Perlu Bimbingan');

    // Citra absent => null score & Belum Dinilai (NOT 0!)
    expect(snap1.subjectGrades.resultsByStudentId['stu_citra'].finalScore).toBeNull();
    expect(snap1.subjectGrades.resultsByStudentId['stu_citra'].absentAssessmentCount).toBe(1);

    // Manual edit Budi 0 -> 40 (80%), Citra -> exempt, then preview calculation
    const previewRes = previewManualScoreBatchCalculation({
      ledger: snap1.ledger,
      kelasHarian: kh,
      tpList,
      profile,
      assessmentId: assessId,
      rows: [{ siswaId: 'stu_budi', scoreStatus: 'scored', rawScoreInput: '40' }],
    });
    expect(previewRes.ok).toBe(true);
    if (previewRes.ok) {
      expect(previewRes.grades.resultsByStudentId['stu_budi'].finalScore).toBe(80);
    }

    const editRes = saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: assessId,
      rows: [
        { siswaId: 'stu_budi', scoreStatus: 'scored', rawScoreInput: '40' },
        { siswaId: 'stu_citra', scoreStatus: 'exempt', rawScoreInput: '' },
      ],
    });
    expect(editRes.ok).toBe(true);
    const snap2 = loadRekapNilaiContextSnapshot(profile);
    expect(snap2.subjectGrades.resultsByStudentId['stu_budi'].finalScore).toBe(80);
    expect(snap2.subjectGrades.resultsByStudentId['stu_citra'].exemptAssessmentCount).toBe(1);

    // Manual delete Budi's record
    const budiRec = snap2.ledger.records.find(
      (r) => r.assessmentId === assessId && r.siswaId === 'stu_budi'
    )!;
    const delRes = deleteManualScoreRecord({
      profile,
      kelasHarian: kh,
      tpList,
      recordId: budiRec.id,
    });
    expect(delRes.ok).toBe(true);
    const snap3 = loadRekapNilaiContextSnapshot(profile);
    expect(snap3.subjectGrades.resultsByStudentId['stu_budi'].finalScore).toBeNull();

    // Source conflict: pre-existing excel_import record cannot be silently overwritten by manual save
    let ledgerWithExcel = getGradeRecapLedger(profile)!;
    const xlsAssess: GradeAssessmentDefinition = {
      id: 'assess_excel_1',
      title: 'Kolom Excel',
      category: 'formatif',
      tpIds: [tpList[0].id],
      defaultMaxScore: 100,
      originType: 'excel_column',
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    };
    ledgerWithExcel = upsertGradeAssessment(ledgerWithExcel, xlsAssess).ledger;
    const xlsRec: GradeRecapRecord = {
      id: 'rec_xls_1',
      siswaId: 'stu_budi',
      contextScopeKey: ledgerWithExcel.context.scopeKey,
      assessmentId: 'assess_excel_1',
      attemptId: 'initial',
      attemptRole: 'initial',
      attemptNumber: 1,
      rawScore: 88,
      maxScore: 100,
      tpIds: [tpList[0].id],
      sourceType: 'excel_import',
      sourceRef: { module: 'excel_import', sourceRecordId: 'row_2' },
      scoreStatus: 'scored',
      importBatchId: 'batch_1',
      importRowKey: 'row_2',
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    };
    ledgerWithExcel = upsertGradeRecapRecord(ledgerWithExcel, xlsRec).ledger;
    saveGradeRecapLedger(profile, ledgerWithExcel);

    const xlsOverwriteBlock = saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: 'assess_excel_1',
      rows: [{ siswaId: 'stu_budi', scoreStatus: 'scored', rawScoreInput: '50' }],
    });
    expect(xlsOverwriteBlock.ok).toBe(false);
    expect(xlsOverwriteBlock.code).toBe('PROTECTED_ASSESSMENT_SOURCE');

    // Legacy computeNilaiAkhir remains completely unaltered
    const legacyCheck = computeNilaiAkhir(
      kh.daftarNilai[0].nilaiFormatif,
      kh.daftarNilai[0].nilaiSTS,
      kh.daftarNilai[0].nilaiSAS,
      tpList
    );
    expect(legacyCheck.na).toBe(80);
  });

  it('4. Consolidates legacy evidence, reassessments, manual records, completeness checks, and preserves Cloud Sync 3-way merge compatibility', () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);
    const kh = makeRealKelasHarian(profile, tpList);
    kh.daftarNilai[0].buktiAsesmenSubTP = [
      createBuktiAsesmenEntry({
        id: 'ev_init_1',
        tp: { id: tpList[0].id, kode: tpList[0].kode },
        jenisBukti: 'tes',
        sumberBukti: 'asesmen',
        peranBukti: 'awal',
        skor: 60,
        skalaSkor: 100,
        indikatorYangDiamati: 'Tes Aljabar',
        tanggal: '2026-09-10',
      }),
      createBuktiAsesmenEntry({
        id: 'ev_re_1',
        tp: { id: tpList[0].id, kode: tpList[0].kode },
        jenisBukti: 'tes',
        sumberBukti: 'asesmen',
        peranBukti: 'reassessment',
        originalEvidenceId: 'ev_init_1',
        skor: 90,
        skalaSkor: 100,
        indikatorYangDiamati: 'Reassessment Aljabar',
        tanggal: '2026-09-15',
      }),
    ];
    saveKelasHarianData(profile, kh);

    const resCreate = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      input: {
        title: 'Tugas Mandiri Tanpa TP',
        category: 'lainnya',
        tpIds: [],
        defaultMaxScore: 100,
        contributesToFinalGrade: true,
        description: 'Catatan tugas umum',
      },
    });
    expect(resCreate.ok).toBe(true);

    const snapshot = loadRekapNilaiContextSnapshot(profile);
    // Ani TP 1 supersedes legacy formatif 80 with detailed evidence -> reassessment 90!
    const aniTp1 = snapshot.tpAchievements.studentResultsByStudentId['stu_ani'].resultsByTpId[tpList[0].id];
    expect(aniTp1.achievementScore).toBe(90);
    expect(aniTp1.diagnostics.some((d) => d.code === 'REASSESSMENT_SELECTED')).toBe(true);
    expect(aniTp1.diagnostics.some((d) => d.code === 'DUPLICATE_EVIDENCE_EXCLUDED')).toBe(true);

    // Completeness report detects Citra/Budi missing scores & incomplete TP link on Tugas Mandiri Tanpa TP
    expect(snapshot.completeness.counts.studentsWithoutEligibleScores).toBe(2);
    expect(snapshot.completeness.counts.incompleteTpLinkCount).toBeGreaterThanOrEqual(1);

    // Verify Cloud Sync 3-way merge cleanly merges manual assessments with contributesToFinalGrade & description
    const ledgerKey = `${GRADE_RECAP_LEDGER_V2_PREFIX}${snapshot.academicContext.scopeKey}`;
    const baseLedger = createEmptyGradeRecapLedger(profile, '2026-10-01T00:00:00.000Z');
    const localLedger = syncLegacyKelasHarianToLedger(baseLedger, kh, tpList).ledger;
    const serverLedger = upsertGradeAssessment(localLedger, resCreate.assessment!).ledger;
    const conflictAnalysis = analyzeWorkspaceConflict(
      { [ledgerKey]: baseLedger },
      { [ledgerKey]: localLedger },
      { [ledgerKey]: serverLedger }
    );
    expect(conflictAnalysis.conflicts).toHaveLength(0);
    const merged = conflictAnalysis.mergedEntries[ledgerKey] as typeof serverLedger;
    const syncedAssess = merged.assessments.find((a) => a.id === resCreate.assessment!.id);
    expect(syncedAssess?.description).toBe('Catatan tugas umum');
    expect(syncedAssess?.contributesToFinalGrade).toBe(true);
  });
});
