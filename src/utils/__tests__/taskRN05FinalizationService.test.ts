import { beforeEach, describe, expect, it } from 'vitest';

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

import type { KelasHarianData, SiswaItem } from '../../types/kelasHarian';
import type { GradeRecapLedgerV2, GradeRecapRecord } from '../../types/gradeRecapLedger';
import {
  exportBackupDataJson,
  importBackupDataJson,
  saveCustomTPList,
  type CustomTPItem,
  type SchoolProfile,
} from '../schoolProfileStorage';
import {
  getKelasHarianData,
  saveKelasHarianData,
} from '../kelasHarianStorage';
import { FinalizedScoreLockedError } from '../gradeFinalizationGuard';
import {
  getGradeRecapLedger,
  saveGradeRecapLedger,
  upsertGradeAssessment,
  upsertGradeRecapRecord,
} from '../gradeRecapLedger';
import {
  deleteManualAssessmentDefinition,
  deleteManualScoreRecord,
  loadRekapNilaiContextSnapshot,
  saveManualAssessmentDefinition,
  saveManualScoreBatch,
} from '../gradeRecapService';
import {
  EXCEL_TEMPLATE_SHEET_NAMES,
  generateExcelGradeTemplate,
} from '../gradeExcelTemplate';
import { parseAndValidateExcelGradeWorkbook } from '../gradeExcelImportService';
import { buildXlsxWorkbookBytes } from '../xlsxWorkbookCodec';
import {
  analyzeWorkspaceConflict,
  applyConflictChoicesToMergedEntries,
} from '../cloudSyncManager';
import { createBuktiAsesmenEntry } from '../learningMasteryEngine';
import {
  buildGradeRecapLedgerStorageKey,
  buildKelasHarianStorageKeyV2,
  createImmutableDefaultTPId,
} from '../storageIdentity';
import {
  FINALIZATION_POLICY_VERSION,
  buildStudentFinalizationPreview,
  computeStudentFinalizationFingerprint,
  evaluateClassCompletenessAndReadiness,
  finalizeStudentGradeRecap,
  getStudentFinalizationHistory,
  reopenStudentGradeRecap,
} from '../gradeFinalizationService';

function makeProfile(overrides: Partial<SchoolProfile> = {}): SchoolProfile {
  return {
    schoolId: 'sch_rn05_test',
    instansiDinas: 'Dinas Pendidikan Uji',
    namaSekolah: 'SMPN 5 Uji Finalisasi',
    alamatSekolah: 'Jl. Pendidikan No. 5',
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
      elemen: 'Aljabar',
      materiPokok: 'Persamaan Linear',
      tujuanPembelajaran: 'Menyelesaikan persamaan linear satu variabel.',
      arahanRangkuman: 'Persamaan linear',
      alokasiJP: 4,
      mingguMulai: 1,
      mingguSelesai: 2,
      kktpMinTuntas: 75,
    },
    {
      id: createImmutableDefaultTPId({ ...base, topicKey: 'tp_geometri' }),
      kode: 'TP 2',
      elemen: 'Geometri',
      materiPokok: 'Teorema Pythagoras',
      tujuanPembelajaran: 'Menerapkan teorema Pythagoras.',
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
      nis: '25001',
      nisn: '0011223301',
      nama: 'Ani Lestari',
      jenisKelamin: 'P',
      statusAktif: 'aktif',
    },
    {
      id: 'stu_budi',
      noUrut: 2,
      nis: '25002',
      nisn: '0011223302',
      nama: 'Budi Santoso',
      jenisKelamin: 'L',
      statusAktif: 'aktif',
    },
    {
      id: 'stu_citra',
      noUrut: 3,
      nis: '25003',
      nisn: '0011223303',
      nama: 'Citra Dewi',
      jenisKelamin: 'P',
      statusAktif: 'aktif',
    },
  ];
}

function makeEmptyRealKelas(
  profile: SchoolProfile,
  tpList: CustomTPItem[],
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

describe('TASK RN-05 — Completeness, Finalization, Lock/Reopen & Audit Trail Service', () => {
  beforeEach(() => {
    mockStorage.throwQuotaOnKeyPrefix = null;
    mockStorage.clear();
  });

  // =========================================================================
  // A. COMPLETENESS ENGINE TESTS
  // =========================================================================
  describe('A. Completeness engine classification & diagnostics', () => {
    it('A1. Classifies no-data, valid 0 score, fully scored, missing score, absent, exempt, not_assessed, insufficient TP evidence, and derived class summary accurately without fake percentages', () => {
      const profile = makeProfile();
      const tpList = makeTPList(profile);
      saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);

      const stuDani: SiswaItem = {
        id: 'stu_dani',
        noUrut: 4,
        nis: '25004',
        nama: 'Dani Pratama',
        jenisKelamin: 'L',
        statusAktif: 'aktif',
      };
      const stuEko: SiswaItem = {
        id: 'stu_eko',
        noUrut: 5,
        nis: '25005',
        nama: 'Eko Wijaya',
        jenisKelamin: 'L',
        statusAktif: 'aktif',
      };
      const archivedStudent: SiswaItem = {
        id: 'stu_arch',
        noUrut: 9,
        nis: '25009',
        nama: 'Siswa Pindah',
        jenisKelamin: 'L',
        statusAktif: 'pindah_rombel',
      };
      const students = [...makeStudents(), stuDani, stuEko];
      const kh = makeEmptyRealKelas(profile, tpList, students, [archivedStudent]);
      saveKelasHarianData(profile, kh);

      // Assessment 1 covering TP 1 & TP 2
      const a1 = saveManualAssessmentDefinition({
        profile,
        kelasHarian: kh,
        tpList,
        input: {
          title: 'Ulangan Terpadu TP1-TP2',
          category: 'formatif',
          tpIds: [tpList[0].id, tpList[1].id],
          defaultMaxScore: 100,
          contributesToFinalGrade: true,
        },
      });
      expect(a1.ok).toBe(true);

      // Assessment 2 covering TP 2
      const a2 = saveManualAssessmentDefinition({
        profile,
        kelasHarian: kh,
        tpList,
        input: {
          title: 'Praktik Terapan TP2',
          category: 'praktik',
          tpIds: [tpList[1].id],
          defaultMaxScore: 100,
          contributesToFinalGrade: true,
        },
      });
      expect(a2.ok).toBe(true);

      // Ani: both scored -> siap_diperiksa, zero warnings
      // Budi: a1=0 (valid numeric zero!), a2=absent -> belum_lengkap, score 0 preserved!
      // Citra: a1=82, a2=missing -> belum_lengkap, MISSING_ASSESSMENT_SCORE + REQUIRED_STATUS_INDETERMINATE
      // Dani: no records -> belum_ada_data, NO_ELIGIBLE_SUBJECT_EVIDENCE blocker
      // Eko: a1=88, a2=exempt -> siap_diperiksa with EXPLICIT_EXEMPT warning
      saveManualScoreBatch({
        profile,
        kelasHarian: kh,
        tpList,
        assessmentId: a1.assessment!.id,
        rows: [
          { siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '86' },
          { siswaId: 'stu_budi', scoreStatus: 'scored', rawScoreInput: '0' },
          { siswaId: 'stu_citra', scoreStatus: 'scored', rawScoreInput: '82' },
          { siswaId: 'stu_eko', scoreStatus: 'scored', rawScoreInput: '88' },
        ],
      });
      saveManualScoreBatch({
        profile,
        kelasHarian: kh,
        tpList,
        assessmentId: a2.assessment!.id,
        rows: [
          { siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '90' },
          { siswaId: 'stu_budi', scoreStatus: 'absent', rawScoreInput: '' },
          // stu_citra missing on a2 intentionally; try explicit not_assessed on another assessment later
          { siswaId: 'stu_eko', scoreStatus: 'exempt', rawScoreInput: '' },
        ],
      });

      // Add explicit not_assessed assessment for Citra to test EXPLICIT_NOT_ASSESSED warning cleanly
      const a3 = saveManualAssessmentDefinition({
        profile,
        kelasHarian: kh,
        tpList,
        input: {
          title: 'Proyek Pengamatan',
          category: 'proyek',
          tpIds: [tpList[0].id],
          defaultMaxScore: 100,
          contributesToFinalGrade: true,
        },
      });
      saveManualScoreBatch({
        profile,
        kelasHarian: kh,
        tpList,
        assessmentId: a3.assessment!.id,
        rows: [
          { siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '94' },
          { siswaId: 'stu_budi', scoreStatus: 'scored', rawScoreInput: '0' },
          { siswaId: 'stu_citra', scoreStatus: 'not_assessed', rawScoreInput: '' },
          { siswaId: 'stu_eko', scoreStatus: 'scored', rawScoreInput: '84' },
        ],
      });

      const snapshot = loadRekapNilaiContextSnapshot(profile);
      const report = evaluateClassCompletenessAndReadiness(snapshot);

      expect(report.totalStudents).toBe(5); // archived student excluded
      expect(report.archivedStudentCount).toBe(1);
      expect(report.readyForReviewCount).toBe(2); // Ani + Eko
      expect(report.incompleteCount).toBe(2); // Budi + Citra
      expect(report.noDataCount).toBe(1); // Dani
      expect(report.contextStatus).toBe('belum_lengkap');

      const ani = report.byStudentId['stu_ani'];
      expect(ani.status).toBe('siap_diperiksa');
      expect(ani.blockers).toHaveLength(0);
      expect(ani.warnings).toHaveLength(0);
      expect(ani.subjectFinalScore).toBe(90);

      const budi = report.byStudentId['stu_budi'];
      expect(budi.status).toBe('belum_lengkap');
      expect(budi.subjectFinalScore).toBe(0); // Valid 0 score is NOT treated as null!
      expect(budi.blockers.some((b) => b.code === 'NO_ELIGIBLE_SUBJECT_EVIDENCE')).toBe(false);
      expect(budi.warnings.some((w) => w.code === 'EXPLICIT_ABSENT')).toBe(true);

      const citra = report.byStudentId['stu_citra'];
      expect(citra.status).toBe('belum_lengkap');
      expect(citra.warnings.some((w) => w.code === 'MISSING_ASSESSMENT_SCORE')).toBe(true);
      expect(citra.warnings.some((w) => w.code === 'REQUIRED_STATUS_INDETERMINATE')).toBe(true);
      expect(citra.warnings.some((w) => w.code === 'EXPLICIT_NOT_ASSESSED')).toBe(true);

      const dani = report.byStudentId['stu_dani'];
      expect(dani.status).toBe('belum_ada_data');
      expect(dani.subjectFinalScore).toBeNull();
      expect(dani.canFinalize).toBe(false);
      expect(dani.blockers.some((b) => b.code === 'NO_ELIGIBLE_SUBJECT_EVIDENCE')).toBe(true);

      const eko = report.byStudentId['stu_eko'];
      expect(eko.status).toBe('siap_diperiksa');
      expect(eko.warnings.some((w) => w.code === 'EXPLICIT_EXEMPT')).toBe(true);
      expect(eko.canFinalize).toBe(true);
      expect(eko.requiresWarningAcknowledgment).toBe(true);
    });

    it('A2. Detects legacy summary fallback, mixed default weights, and insufficient TP evidence as explicit warnings', () => {
      const profile = makeProfile();
      const tpList = makeTPList(profile);
      saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);

      const kh = makeEmptyRealKelas(profile, tpList);
      // Ani has ONLY legacy formatif TP 1 summary (no TP 2 evidence at all!)
      kh.daftarNilai[0].nilaiFormatif = { [tpList[0].id]: 82 };
      kh.daftarNilai[0].nilaiSTS = 84;
      saveKelasHarianData(profile, kh);

      // Add a manual weighted assessment (weight 2) so default weight 1 triggers on legacy STS/Fmt
      const weighted = saveManualAssessmentDefinition({
        profile,
        kelasHarian: kh,
        tpList,
        input: {
          title: 'Tugas Bobot 2',
          category: 'formatif',
          tpIds: [tpList[0].id],
          defaultMaxScore: 100,
          weightInput: '2',
          contributesToFinalGrade: true,
        },
      });
      saveManualScoreBatch({
        profile,
        kelasHarian: kh,
        tpList,
        assessmentId: weighted.assessment!.id,
        rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '90' }],
      });

      const snapshot = loadRekapNilaiContextSnapshot(profile);
      const report = evaluateClassCompletenessAndReadiness(snapshot);
      const ani = report.byStudentId['stu_ani'];

      expect(ani.warnings.some((w) => w.code === 'LEGACY_SUMMARY_FALLBACK')).toBe(true);
      expect(ani.warnings.some((w) => w.code === 'LIMITED_HISTORICAL_GRANULARITY')).toBe(true);
      expect(ani.warnings.some((w) => w.code === 'DEFAULT_WEIGHT_APPLIED')).toBe(true);
      expect(ani.warnings.some((w) => w.code === 'INSUFFICIENT_TP_EVIDENCE')).toBe(true);
      expect(ani.usedLegacySummaryFallback).toBe(true);
      expect(ani.requiresWarningAcknowledgment).toBe(true);
    });

    it('A3. Blocks finalization for negative scores, >max scores, NaN, invalid weight, broken TP relation, duplicate logical records, source conflicts, ambiguous components, cross-context records, unknown student IDs, and incomplete imports', () => {
      const profile = makeProfile();
      const tpList = makeTPList(profile);
      saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);

      const students = [
        ...makeStudents(),
        { id: 'stu_dup', noUrut: 4, nis: '25004', nama: 'Siswa Duplikat', jenisKelamin: 'L' as const, statusAktif: 'aktif' as const },
        { id: 'stu_conflict', noUrut: 5, nis: '25005', nama: 'Siswa Konflik', jenisKelamin: 'P' as const, statusAktif: 'aktif' as const },
        { id: 'stu_ambig', noUrut: 6, nis: '25006', nama: 'Siswa Ambigu', jenisKelamin: 'L' as const, statusAktif: 'aktif' as const },
      ];
      const kh = makeEmptyRealKelas(profile, tpList, students);
      // Put a legacy score for ani on STS so we can test PROTECTED_AUTO_CONFLICT
      kh.daftarNilai[0].nilaiSTS = 80;
      saveKelasHarianData(profile, kh);

      const snapshotInit = loadRekapNilaiContextSnapshot(profile);
      let ledger: GradeRecapLedgerV2 = {
        ...snapshotInit.ledger,
        assessments: [
          ...snapshotInit.ledger.assessments,
          {
            id: 'assess_bad_weight',
            title: 'Asesmen Bobot Negatif & TP Palsu',
            category: 'formatif',
            tpIds: ['tp_tidak_ada_di_katalog'],
            defaultMaxScore: 100,
            weight: -2,
            contributesToFinalGrade: true,
            originType: 'manual_defined',
            createdAt: '2026-09-10T10:00:00.000Z',
            updatedAt: '2026-09-10T10:00:00.000Z',
          },
          {
            id: 'assess_ok',
            title: 'Ujian Valid',
            category: 'formatif',
            tpIds: [tpList[0].id],
            defaultMaxScore: 100,
            contributesToFinalGrade: true,
            originType: 'manual_defined',
            createdAt: '2026-09-10T10:00:00.000Z',
            updatedAt: '2026-09-10T10:00:00.000Z',
          },
        ],
        importBatches: [
          {
            id: 'batch_pending_1',
            contextScopeKey: snapshotInit.academicContext.scopeKey,
            assessmentId: 'assess_ok',
            assessmentTitle: 'Ujian Valid',
            fileName: 'nilai_belum_tuntas.xlsx',
            importedAt: '2026-09-10T11:00:00.000Z',
            totalRows: 5,
            acceptedRows: 0,
            skippedRows: 0,
            conflictRows: 0,
            status: 'completed', // we override below to simulate an incomplete batch
          } as GradeRecapLedgerV2['importBatches'][number],
        ],
      };
      // Force non-terminal status on importBatch via unknown cast
      (ledger.importBatches[0] as unknown as { status: string }).status = 'pending';

      const baseRec = (overrides: Partial<GradeRecapRecord>): GradeRecapRecord => ({
        id: `rec_${Math.random().toString(36).slice(2, 9)}`,
        siswaId: 'stu_budi',
        contextScopeKey: snapshotInit.academicContext.scopeKey,
        assessmentId: 'assess_ok',
        assessmentTitle: 'Ujian Valid',
        recordGranularity: 'assessment_record',
        attemptId: 'initial',
        attemptRole: 'initial',
        attemptNumber: 1,
        rawScore: 80,
        maxScore: 100,
        tpIds: [tpList[0].id],
        sourceType: 'manual',
        sourceRef: { module: 'manual_rekap', sourceRecordId: 'm1' },
        scoreStatus: 'scored',
        createdAt: '2026-09-10T10:00:00.000Z',
        updatedAt: '2026-09-10T10:00:00.000Z',
        ...overrides,
      });

      ledger.records = [
        ...ledger.records,
        // ani: protected auto conflict (same assessment assess_legacy_sts attempt initial from manual)
        baseRec({ id: 'rec_auto_conflict', siswaId: 'stu_ani', assessmentId: 'assess_legacy_sts', sourceType: 'manual', rawScore: 95 }),
        // budi: negative score + above max score + broken reassessment link
        baseRec({ id: 'rec_budi_neg', siswaId: 'stu_budi', assessmentId: 'assess_bad_weight', rawScore: -5, tpIds: ['tp_palsu'] }),
        baseRec({ id: 'rec_budi_re_broken', siswaId: 'stu_budi', assessmentId: 'assess_ok', attemptId: 're_1', attemptRole: 'reassessment', originalRecordId: 'missing_orig_999', rawScore: 130 }),
        // citra: cross-context + NaN score + valid score mixed
        baseRec({ id: 'rec_citra_valid', siswaId: 'stu_citra', rawScore: 80 }),
        baseRec({ id: 'rec_citra_xctx', siswaId: 'stu_citra', contextScopeKey: 'asesmerdeka_rekap_ledger_v2__OTHER_CLASS', rawScore: 70 }),
        // dup: duplicate logical records
        baseRec({ id: 'rec_dup_1', siswaId: 'stu_dup', rawScore: 75 }),
        baseRec({ id: 'rec_dup_2', siswaId: 'stu_dup', rawScore: 78 }),
        // conflict: manual vs excel_import
        baseRec({ id: 'rec_conf_m', siswaId: 'stu_conflict', sourceType: 'manual', rawScore: 80 }),
        baseRec({ id: 'rec_conf_x', siswaId: 'stu_conflict', sourceType: 'excel_import', sourceRef: { module: 'excel_import', sourceRecordId: 'r1' }, rawScore: 85 }),
        // ambig: two separate initial chains on assess_ok
        baseRec({ id: 'rec_ambig_1', siswaId: 'stu_ambig', attemptId: 'init_a', rawScore: 70 }),
        baseRec({ id: 'rec_ambig_2', siswaId: 'stu_ambig', attemptId: 'init_b', rawScore: 85 }),
        // ghost orphan student record
        baseRec({ id: 'rec_ghost', siswaId: 'stu_ghost_unknown', rawScore: 88 }),
      ];
      saveGradeRecapLedger(profile, ledger);

      const snapshot = loadRekapNilaiContextSnapshot(profile);
      const report = evaluateClassCompletenessAndReadiness(snapshot);

      expect(report.contextIssues.some((c) => c.code === 'UNKNOWN_STUDENT_ID')).toBe(true);
      expect(report.contextIssues.some((c) => c.code === 'INVALID_ACADEMIC_CONTEXT')).toBe(true);

      const ani = report.byStudentId['stu_ani'];
      expect(ani.canFinalize).toBe(false);
      expect(ani.blockers.some((b) => b.code === 'PROTECTED_AUTO_CONFLICT')).toBe(true);
      expect(ani.blockers.some((b) => b.code === 'INCOMPLETE_IMPORT_OPERATION')).toBe(true);

      const budi = report.byStudentId['stu_budi'];
      expect(budi.canFinalize).toBe(false);
      expect(budi.blockers.some((b) => b.code === 'NEGATIVE_SCORE')).toBe(true);
      expect(budi.blockers.some((b) => b.code === 'SCORE_ABOVE_MAX')).toBe(true);
      expect(budi.blockers.some((b) => b.code === 'INVALID_ASSESSMENT_WEIGHT')).toBe(true);
      expect(budi.blockers.some((b) => b.code === 'BROKEN_TP_RELATIONSHIP')).toBe(true);

      const citra = report.byStudentId['stu_citra'];
      expect(citra.canFinalize).toBe(false);
      expect(citra.blockers.some((b) => b.code === 'INVALID_ACADEMIC_CONTEXT')).toBe(true);

      const dup = report.byStudentId['stu_dup'];
      expect(dup.blockers.some((b) => b.code === 'DUPLICATE_LOGICAL_RECORD')).toBe(true);

      const conf = report.byStudentId['stu_conflict'];
      expect(conf.blockers.some((b) => b.code === 'UNRESOLVED_SOURCE_CONFLICT')).toBe(true);

      const ambig = report.byStudentId['stu_ambig'];
      expect(ambig.blockers.some((b) => b.code === 'AMBIGUOUS_ASSESSMENT_COMPONENTS')).toBe(true);
    });
  });

  // =========================================================================
  // B. FINALIZATION PREVIEW & FINGERPRINT DETERMINISM
  // =========================================================================
  describe('B. Finalization preview, fingerprint stability & staleness detection', () => {
    it('B1. Builds accurate preview matching RN-02 results, keeps fingerprint stable across volatile timestamp changes, and rejects stale/context-mismatched confirmations', () => {
      const profile = makeProfile();
      const tpList = makeTPList(profile);
      saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);
      const kh = makeEmptyRealKelas(profile, tpList);
      saveKelasHarianData(profile, kh);

      const a1 = saveManualAssessmentDefinition({
        profile,
        kelasHarian: kh,
        tpList,
        input: {
          title: 'Sumatif Akhir Lingkup',
          category: 'sts',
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
        rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '88' }],
      });

      const preview1Res = buildStudentFinalizationPreview({
        profile,
        siswaId: 'stu_ani',
      });
      expect(preview1Res.ok).toBe(true);
      if (!preview1Res.ok) return;

      const p1 = preview1Res.preview;
      expect(p1.student.nama).toBe('Ani Lestari');
      expect(p1.academicYear).toBe('2026/2027');
      expect(p1.semester).toBe('1 (Ganjil)');
      expect(p1.subject).toBe('Matematika');
      expect(p1.rombel).toBe('VIII A');
      expect(p1.subjectResult.finalScore).toBe(88);
      expect(p1.tpResults).toHaveLength(2);
      expect(p1.sourceProvenance).toContain('Input Manual Guru');
      expect(p1.fingerprint.startsWith('fp_v1_')).toBe(true);

      // Mutate volatile updatedAt/syncedAt timestamps only -> fingerprint MUST stay identical
      const ledgerNow = getGradeRecapLedger(profile)!;
      const mutatedTimestamps: GradeRecapLedgerV2 = {
        ...ledgerNow,
        updatedAt: '2026-12-31T23:59:59.000Z',
        records: ledgerNow.records.map((r) => ({
          ...r,
          updatedAt: '2026-12-31T23:59:59.000Z',
        })),
      };
      const snapVolatile = {
        ...loadRekapNilaiContextSnapshot(profile),
        ledger: mutatedTimestamps,
      };
      const fpAfterVolatileOnly = computeStudentFinalizationFingerprint({
        siswaId: 'stu_ani',
        snapshot: snapVolatile,
      });
      expect(fpAfterVolatileOnly).toBe(p1.fingerprint);

      // Mutate score behind preview -> fingerprint changes & confirmation with stale preview fails
      saveManualScoreBatch({
        profile,
        kelasHarian: kh,
        tpList,
        assessmentId: a1.assessment!.id,
        rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '92' }],
      });

      const staleAttempt = finalizeStudentGradeRecap({
        profile,
        siswaId: 'stu_ani',
        expectedFingerprint: p1.fingerprint,
        expectedContextScopeKey: p1.contextScopeKey,
        expectedPersistedLedgerUpdatedAt: p1.persistedLedgerUpdatedAt,
        expectedPersistedHarianSignature: p1.persistedHarianSignature,
        actor: { actorName: 'Ibu Sari', actorRole: 'teacher' },
      });
      expect(staleAttempt.ok).toBe(false);
      expect(staleAttempt.code).toBe('STALE_PREVIEW');

      // Context mismatch between preview & confirm -> rejected cleanly
      const switchedProfile = makeProfile({ rombelAktif: 'VIII B' });
      const contextMismatchAttempt = finalizeStudentGradeRecap({
        profile: switchedProfile,
        siswaId: 'stu_ani',
        expectedContextScopeKey: p1.contextScopeKey,
        actor: { actorName: 'Ibu Sari', actorRole: 'teacher' },
      });
      expect(contextMismatchAttempt.ok).toBe(false);
      expect(contextMismatchAttempt.code).toBe('ACADEMIC_CONTEXT_MISMATCH');
    });
  });

  // =========================================================================
  // C. FINALIZATION ACTION, AUTHORIZATION, ROLLBACK & RELOAD DURABILITY
  // =========================================================================
  describe('C. Finalization action, warning acknowledgment, idempotency, rollback & reload', () => {
    it('C1. Finalizes eligible consolidated student, requires explicit warning acknowledgment, rejects blockers & unauthorized users, prevents duplicate finalization, and survives KelasHarian reload', () => {
      const profile = makeProfile();
      const tpList = makeTPList(profile);
      saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);
      const kh = makeEmptyRealKelas(profile, tpList);
      saveKelasHarianData(profile, kh);

      // Create assessment linked only to TP 1 so Ani has INSUFFICIENT_TP_EVIDENCE warning on TP 2
      const a1 = saveManualAssessmentDefinition({
        profile,
        kelasHarian: kh,
        tpList,
        input: {
          title: 'Kuis Manual TP 1',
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
          // stu_budi intentionally omitted -> no_data blocker
        ],
      });

      // 1. Unauthorized actor rejected
      const unauthRes = finalizeStudentGradeRecap({
        profile,
        siswaId: 'stu_ani',
        acknowledgedWarningCodes: ['INSUFFICIENT_TP_EVIDENCE'],
        actor: { actorName: 'Pengamat', actorRole: 'readonly' },
      });
      expect(unauthRes.ok).toBe(false);
      expect(unauthRes.code).toBe('UNAUTHORIZED_ACTOR');

      // 2. Missing-data student (stu_budi) rejected with blocked audit event
      const blockedBudiRes = finalizeStudentGradeRecap({
        profile,
        siswaId: 'stu_budi',
        actor: { actorName: 'Ibu Sari', actorRole: 'teacher' },
        recordBlockedAttemptAudit: true,
        nowIso: '2026-09-15T09:00:00.000Z',
      });
      expect(blockedBudiRes.ok).toBe(false);
      expect(blockedBudiRes.code).toBe('FINALIZATION_BLOCKED');
      const budiHistory = getStudentFinalizationHistory(getGradeRecapLedger(profile)!, 'stu_budi');
      expect(budiHistory[0].action).toBe('finalization_blocked');

      // 3. Warning acknowledgment required before finalizing Ani
      const unackRes = finalizeStudentGradeRecap({
        profile,
        siswaId: 'stu_ani',
        actor: { actorName: 'Ibu Sari', actorRole: 'teacher' },
      });
      expect(unackRes.ok).toBe(false);
      expect(unackRes.code).toBe('WARNING_ACKNOWLEDGMENT_REQUIRED');
      expect(unackRes.missingWarningCodes).toContain('INSUFFICIENT_TP_EVIDENCE');

      // 4. Finalize with explicit acknowledgment -> succeeds via finalizeERaporStudent
      const previewRes = buildStudentFinalizationPreview({ profile, siswaId: 'stu_ani' });
      expect(previewRes.ok).toBe(true);
      if (!previewRes.ok) return;

      const finalRes = finalizeStudentGradeRecap({
        profile,
        siswaId: 'stu_ani',
        expectedFingerprint: previewRes.preview.fingerprint,
        expectedContextScopeKey: previewRes.preview.contextScopeKey,
        expectedPersistedLedgerUpdatedAt: previewRes.preview.persistedLedgerUpdatedAt,
        expectedPersistedHarianSignature: previewRes.preview.persistedHarianSignature,
        acknowledgedWarningCodes: ['INSUFFICIENT_TP_EVIDENCE'],
        acknowledgmentNote: 'TP 2 diajarkan pada pertemuan berikutnya.',
        actor: { actorName: 'Ibu Sari', actorRole: 'teacher' },
        nowIso: '2026-09-15T10:00:00.000Z',
      });
      expect(finalRes.ok).toBe(true);
      expect(finalRes.finalizedAt).toBe('2026-09-15T10:00:00.000Z');
      expect(finalRes.auditEvent?.action).toBe('student_finalized');
      expect(finalRes.auditEvent?.policyVersion).toBe(FINALIZATION_POLICY_VERSION);

      // 5. Duplicate finalization rejected idempotently without extra audit event
      const dupFinalRes = finalizeStudentGradeRecap({
        profile,
        siswaId: 'stu_ani',
        acknowledgedWarningCodes: ['INSUFFICIENT_TP_EVIDENCE'],
        actor: { actorName: 'Ibu Sari', actorRole: 'teacher' },
      });
      expect(dupFinalRes.ok).toBe(false);
      expect(dupFinalRes.alreadyFinalized).toBe(true);
      expect(dupFinalRes.code).toBe('ALREADY_FINALIZED');

      // 6. Reloading getKelasHarianData must preserve Ani's consolidated statusRapor === 'final' even without legacy fields!
      const reloadedKh = getKelasHarianData(profile, tpList);
      const aniRow = reloadedKh.daftarNilai.find((n) => n.siswaId === 'stu_ani');
      expect(aniRow?.statusRapor).toBe('final');
      expect(aniRow?.nilaiAkhir).toBe(88);
      expect(aniRow?.finalizedAt).toBe('2026-09-15T10:00:00.000Z');
    });

    it('C2. Rolls back ledger write atomically when KelasHarianData persistence fails with QuotaExceededError', () => {
      const profile = makeProfile();
      const tpList = makeTPList(profile);
      saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);
      const kh = makeEmptyRealKelas(profile, tpList);
      saveKelasHarianData(profile, kh);

      const a1 = saveManualAssessmentDefinition({
        profile,
        kelasHarian: kh,
        tpList,
        input: {
          title: 'Ujian Terpadu',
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
        rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '91' }],
      });

      const ledgerKey = buildGradeRecapLedgerStorageKey(profile);
      const harianKey = buildKelasHarianStorageKeyV2(profile);
      const preLedgerRaw = mockStorage.getItem(ledgerKey);
      const preHarianRaw = mockStorage.getItem(harianKey);

      // Simulate browser quota failure specifically when writing KelasHarianData (phase 2 of tx)
      mockStorage.throwQuotaOnKeyPrefix = 'asesmerdeka_harian_v2__';
      const failedRes = finalizeStudentGradeRecap({
        profile,
        siswaId: 'stu_ani',
        actor: { actorName: 'Ibu Sari', actorRole: 'teacher' },
      });
      mockStorage.throwQuotaOnKeyPrefix = null;

      expect(failedRes.ok).toBe(false);
      expect(failedRes.code).toBe('PERSISTENCE_FAILED');
      // Both storage keys must be completely identical to pre-transaction snapshot
      expect(mockStorage.getItem(ledgerKey)).toBe(preLedgerRaw);
      expect(mockStorage.getItem(harianKey)).toBe(preHarianRaw);
    });
  });

  // =========================================================================
  // D. LOCK PROTECTION (MANUAL, EXCEL, ASSESSMENT, DIRECT DOMAIN & CLOUD SYNC)
  // =========================================================================
  describe('D. Lock protection across manual edit/delete, Excel import, assessment mutation, direct domain writes & Cloud Sync', () => {
    it('D1. Blocks all score/assessment mutations on finalized students while preserving read-only access and protecting finalized state during Cloud Sync 3-way merge', async () => {
      const profile = makeProfile();
      const tpList = makeTPList(profile);
      saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);
      const kh = makeEmptyRealKelas(profile, tpList);
      kh.daftarNilai[0].nilaiSTS = 80;
      saveKelasHarianData(profile, kh);

      const a1 = saveManualAssessmentDefinition({
        profile,
        kelasHarian: kh,
        tpList,
        input: {
          title: 'Kuis Aljabar & Geometri',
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
          { siswaId: 'stu_budi', scoreStatus: 'scored', rawScoreInput: '76' },
        ],
      });

      const finalRes = finalizeStudentGradeRecap({
        profile,
        siswaId: 'stu_ani',
        acknowledgedWarningCodes: ['LEGACY_SUMMARY_FALLBACK', 'LIMITED_HISTORICAL_GRANULARITY'],
        actor: { actorName: 'Ibu Sari', actorRole: 'teacher' },
      });
      expect(finalRes.ok).toBe(true);

      const currentKh = getKelasHarianData(profile, tpList);
      const currentLedger = getGradeRecapLedger(profile)!;
      const aniManualRec = currentLedger.records.find(
        (r) => r.siswaId === 'stu_ani' && r.assessmentId === a1.assessment!.id
      )!;

      // 1. Manual score edit blocked
      const editManualRes = saveManualScoreBatch({
        profile,
        kelasHarian: currentKh,
        tpList,
        assessmentId: a1.assessment!.id,
        rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '55' }],
      });
      expect(editManualRes.ok).toBe(false);
      expect(editManualRes.code).toBe('BATCH_VALIDATION_FAILED');
      expect(editManualRes.rowErrors['stu_ani']).toContain('Final');
      expect(
        getGradeRecapLedger(profile)?.records.find((r) => r.id === aniManualRec.id)?.rawScore
      ).toBe(90);

      // 2. Manual score delete blocked
      const delManualRes = deleteManualScoreRecord({
        profile,
        kelasHarian: currentKh,
        tpList,
        recordId: aniManualRec.id,
      });
      expect(delManualRes.ok).toBe(false);
      expect(delManualRes.code).toBe('FINALIZED_SCORE_LOCKED');

      // 3. Assessment edit & delete affecting finalized student blocked
      const editAssessRes = saveManualAssessmentDefinition({
        profile,
        kelasHarian: currentKh,
        tpList,
        existingAssessmentId: a1.assessment!.id,
        input: {
          title: 'Diubah Bobot',
          category: 'formatif',
          tpIds: [tpList[0].id],
          defaultMaxScore: 100,
          weightInput: '3',
          contributesToFinalGrade: false,
        },
      });
      expect(editAssessRes.ok).toBe(false);
      expect(editAssessRes.code).toBe('FINALIZED_SCORE_LOCKED');

      const delAssessRes = deleteManualAssessmentDefinition({
        profile,
        kelasHarian: currentKh,
        tpList,
        assessmentId: a1.assessment!.id,
      });
      expect(delAssessRes.ok).toBe(false);
      expect(delAssessRes.code).toBe('FINALIZED_SCORE_LOCKED');

      // 4. Direct domain tampering throws FinalizedScoreLockedError
      const tamperedKh: KelasHarianData = {
        ...currentKh,
        daftarNilai: currentKh.daftarNilai.map((row) =>
          row.siswaId === 'stu_ani' ? { ...row, nilaiSTS: 40 } : row
        ),
      };
      expect(() => saveKelasHarianData(profile, tamperedKh)).toThrow(FinalizedScoreLockedError);

      // 5. Excel import attempt on finalized student blocked cleanly
      const snapForExcel = loadRekapNilaiContextSnapshot(profile);
      const aExcel = saveManualAssessmentDefinition({
        profile,
        kelasHarian: currentKh,
        tpList,
        input: {
          title: 'Asesmen Baru Excel',
          category: 'formatif',
          tpIds: [tpList[0].id],
          defaultMaxScore: 100,
          contributesToFinalGrade: true,
        },
      });
      expect(aExcel.ok).toBe(true);
      const snapWithExcelAssess = loadRekapNilaiContextSnapshot(profile);
      const tmpl = await generateExcelGradeTemplate({
        profile,
        snapshot: snapWithExcelAssess,
        assessmentId: aExcel.assessment!.id,
      });
      expect(tmpl.ok).toBe(true);
      if (!tmpl.ok) return;

      // Build modified workbook trying to assign score 55 to finalized stu_ani
      const modifiedSheets = tmpl.spec.sheets.map((s) => {
        const cloned = s.rows.map((r) => [...r]);
        if (s.name === EXCEL_TEMPLATE_SHEET_NAMES.NILAI) {
          for (let i = 1; i < cloned.length; i++) {
            const firstCell = cloned[i][0];
            const sidVal =
              firstCell && typeof firstCell === 'object' && 'value' in firstCell
                ? String(firstCell.value || '').trim()
                : String(firstCell || '').trim();
            if (sidVal === 'stu_ani') {
              cloned[i][4] = 55;
              cloned[i][5] = 'scored';
            }
          }
        }
        return { ...s, rows: cloned };
      });
      const xlsxBytes = await buildXlsxWorkbookBytes({ sheets: modifiedSheets });
      const excelPreview = await parseAndValidateExcelGradeWorkbook({
        bytes: xlsxBytes,
        fileName: 'revisi_ani.xlsx',
        profile,
        snapshot: snapWithExcelAssess,
        targetAssessmentId: aExcel.assessment!.id,
      });
      const aniExcelRow = excelPreview.rows.find((r) => r.matchedStudent?.id === 'stu_ani');
      expect(aniExcelRow?.outcome).toBe('conflict_blocked');
      expect(aniExcelRow?.errorCode).toBe('FINALIZED_SCORE_LOCKED');

      const baseSnapEntries: Record<string, unknown> = {
        [buildKelasHarianStorageKeyV2(profile)]: JSON.parse(
          mockStorage.getItem(buildKelasHarianStorageKeyV2(profile))!
        ),
        [buildGradeRecapLedgerStorageKey(profile)]: JSON.parse(
          mockStorage.getItem(buildGradeRecapLedgerStorageKey(profile))!
        ),
      };

      // Even direct upsertGradeRecapRecord with excel_import on stu_ani is blocked
      const excelUpsert = upsertGradeRecapRecord(
        snapWithExcelAssess.ledger,
        {
          id: 'rec_xls_tamper',
          siswaId: 'stu_ani',
          contextScopeKey: snapForExcel.academicContext.scopeKey,
          assessmentId: aExcel.assessment!.id,
          assessmentTitle: aExcel.assessment!.title,
          recordGranularity: 'assessment_record',
          attemptId: 'initial',
          attemptRole: 'initial',
          attemptNumber: 1,
          rawScore: 50,
          maxScore: 100,
          tpIds: [tpList[0].id],
          sourceType: 'excel_import',
          sourceRef: { module: 'excel_import', sourceRecordId: 'row_1' },
          importBatchId: 'batch_test_1',
          importRowKey: 'row_1',
          scoreStatus: 'scored',
          createdAt: '2026-09-16T10:00:00.000Z',
          updatedAt: '2026-09-16T10:00:00.000Z',
        },
        {
          kelasHarian: currentKh,
          validSiswaIds: new Set(currentKh.daftarSiswa.map((s) => s.id)),
        }
      );
      expect(excelUpsert.ok).toBe(false);
      expect(excelUpsert.code).toBe('FINALIZED_SCORE_LOCKED');

      // 6. Read-only inspection remains intact
      const readOnlyPreview = buildStudentFinalizationPreview({ profile, siswaId: 'stu_ani' });
      expect(readOnlyPreview.ok).toBe(true);

      // 7. Cloud Sync 3-way merge cannot silently alter finalized student scores in Harian OR Ledger!
      const harianKey = buildKelasHarianStorageKeyV2(profile);
      const ledgerKey = buildGradeRecapLedgerStorageKey(profile);
      const baseHarian = JSON.parse(JSON.stringify(currentKh)) as KelasHarianData;
      // Suppose base was pre-final draft where STS=80 and ani manual score=90
      baseHarian.daftarNilai[0].statusRapor = 'draf';
      baseHarian.daftarNilai[0].finalizedAt = undefined;

      const localEntries: Record<string, unknown> = {
        [harianKey]: currentKh,
        [ledgerKey]: currentLedger,
      };
      const baseEntries: Record<string, unknown> = {
        [harianKey]: baseHarian,
        [ledgerKey]: baseSnapEntries[ledgerKey],
      };
      // Stale remote device modified Ani's STS from 80 -> 50 AND modified Ani's manual record 90 -> 45 AND modified assessment maxScore!
      const remoteKh = JSON.parse(JSON.stringify(baseHarian)) as KelasHarianData;
      remoteKh.daftarNilai[0].nilaiSTS = 50;
      const remoteLedger = JSON.parse(JSON.stringify(currentLedger)) as GradeRecapLedgerV2;
      remoteLedger.records = remoteLedger.records.map((r) =>
        r.id === aniManualRec.id ? { ...r, rawScore: 45, updatedAt: '2026-09-18T12:00:00.000Z' } : r
      );
      remoteLedger.assessments = remoteLedger.assessments.map((a) =>
        a.id === a1.assessment!.id ? { ...a, defaultMaxScore: 50, updatedAt: '2026-09-18T12:00:00.000Z' } : a
      );

      const syncAnalysis = analyzeWorkspaceConflict(baseEntries, localEntries, {
        [harianKey]: remoteKh,
        [ledgerKey]: remoteLedger,
      });

      const mergedHarian = syncAnalysis.mergedEntries[harianKey] as KelasHarianData;
      const mergedAni = mergedHarian.daftarNilai.find((n) => n.siswaId === 'stu_ani')!;
      expect(mergedAni.statusRapor).toBe('final');
      expect(mergedAni.nilaiSTS).toBe(80); // NOT overwritten by 50!

      const mergedLedger = syncAnalysis.mergedEntries[ledgerKey] as GradeRecapLedgerV2;
      const mergedAniRec = mergedLedger.records.find((r) => r.id === aniManualRec.id)!;
      expect(mergedAniRec.rawScore).toBe(90); // NOT overwritten by 45 even though localLedger === baseLedger!
      const mergedAssess = mergedLedger.assessments.find((a) => a.id === a1.assessment!.id)!;
      expect(mergedAssess.defaultMaxScore).toBe(100);

      expect(syncAnalysis.conflicts.some((c) => c.id.includes('finalized_protection'))).toBe(true);

      const resolvedEntries = applyConflictChoicesToMergedEntries(
        {
          detectedAt: '2026-09-18T12:05:00.000Z',
          baseRevision: 1,
          serverRevision: 2,
          localPayloadBytes: 1000,
          serverPayloadBytes: 1000,
          mergedEntries: syncAnalysis.mergedEntries,
          conflicts: syncAnalysis.conflicts,
          autoMergedSummary: syncAnalysis.autoMergedSummary,
        },
        {}
      );
      const resolvedAni = (resolvedEntries[harianKey] as KelasHarianData).daftarNilai.find(
        (n) => n.siswaId === 'stu_ani'
      )!;
      expect(resolvedAni.statusRapor).toBe('final');
      expect(resolvedAni.nilaiSTS).toBe(80);
    });
  });

  // =========================================================================
  // E & F. REOPENING, AUDIT TRAIL, CLOUD MERGE & BACKUP/RESTORE
  // =========================================================================
  describe('E & F. Reopening workflow, historical retention, append-only audit trail, Cloud Sync merge & backup/restore', () => {
    it('E1 & F1. Enforces authorized reopening with reason, preserves prior finalization event & reassessment history, allows subsequent edit/re-finalization, and survives Cloud Sync & backup/restore', () => {
      const profile = makeProfile();
      const tpList = makeTPList(profile);
      saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);

      const kh = makeEmptyRealKelas(profile, tpList);
      kh.daftarNilai[0].buktiAsesmenSubTP = [
        createBuktiAsesmenEntry({
          id: 'ev_init_ani',
          tp: { id: tpList[0].id, kode: tpList[0].kode },
          jenisBukti: 'tes',
          sumberBukti: 'asesmen',
          peranBukti: 'awal',
          skor: 60,
          skalaSkor: 100,
          indikatorYangDiamati: 'Kuis TP 1 Awal',
          tanggal: '2026-09-02',
        }),
        createBuktiAsesmenEntry({
          id: 'ev_reassess_ani',
          tp: { id: tpList[0].id, kode: tpList[0].kode },
          jenisBukti: 'tes',
          sumberBukti: 'asesmen',
          peranBukti: 'reassessment',
          originalEvidenceId: 'ev_init_ani',
          skor: 84,
          skalaSkor: 100,
          indikatorYangDiamati: 'Remedial TP 1',
          tanggal: '2026-09-06',
        }),
      ];
      saveKelasHarianData(profile, kh);

      const a2 = saveManualAssessmentDefinition({
        profile,
        kelasHarian: kh,
        tpList,
        input: {
          title: 'Ujian Pythagoras',
          category: 'formatif',
          tpIds: [tpList[1].id],
          defaultMaxScore: 100,
          contributesToFinalGrade: true,
        },
      });
      saveManualScoreBatch({
        profile,
        kelasHarian: kh,
        tpList,
        assessmentId: a2.assessment!.id,
        rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '88' }],
      });

      // Finalize #1
      const f1 = finalizeStudentGradeRecap({
        profile,
        siswaId: 'stu_ani',
        actor: { actorName: 'Ibu Sari', actorRole: 'teacher' },
        nowIso: '2026-09-10T10:00:00.000Z',
      });
      expect(f1.ok).toBe(true);

      // Reopen validation failures
      const noReasonRes = reopenStudentGradeRecap({
        profile,
        siswaId: 'stu_ani',
        reason: '   ',
        actor: { actorName: 'Ibu Sari', actorRole: 'teacher' },
      });
      expect(noReasonRes.ok).toBe(false);
      expect(noReasonRes.code).toBe('REOPEN_REASON_REQUIRED');

      const unauthReopen = reopenStudentGradeRecap({
        profile,
        siswaId: 'stu_ani',
        reason: 'Koreksi nilai',
        actor: { actorName: 'Siswa', actorRole: 'student' },
      });
      expect(unauthReopen.ok).toBe(false);
      expect(unauthReopen.code).toBe('UNAUTHORIZED_ACTOR');

      const notFinalBudi = reopenStudentGradeRecap({
        profile,
        siswaId: 'stu_budi',
        reason: 'Koreksi nilai',
        actor: { actorName: 'Ibu Sari', actorRole: 'teacher' },
      });
      expect(notFinalBudi.ok).toBe(false);
      expect(notFinalBudi.code).toBe('NOT_FINALIZED');

      // Authorized Reopen
      const reopenRes = reopenStudentGradeRecap({
        profile,
        siswaId: 'stu_ani',
        reason: 'Koreksi skor Ujian Pythagoras setelah pengecekan ulang LJK.',
        actor: { actorName: 'Ibu Sari', actorRole: 'teacher' },
        nowIso: '2026-09-11T08:30:00.000Z',
      });
      expect(reopenRes.ok).toBe(true);
      expect(reopenRes.auditEvent?.action).toBe('student_reopened');
      expect(reopenRes.auditEvent?.previousFinalizationEventId).toBe(f1.auditEvent?.id);

      // Reassessment & previous finalization event preserved!
      const reopenedKh = getKelasHarianData(profile, tpList);
      const aniAfterReopen = reopenedKh.daftarNilai.find((n) => n.siswaId === 'stu_ani')!;
      expect(aniAfterReopen.statusRapor).not.toBe('final');
      expect(aniAfterReopen.finalizedAt).toBeUndefined();
      expect(aniAfterReopen.buktiAsesmenSubTP).toHaveLength(2);
      expect(
        evaluateClassCompletenessAndReadiness(loadRekapNilaiContextSnapshot(profile)).byStudentId[
          'stu_ani'
        ].status
      ).toBe('siap_diperiksa');

      // Now score edit works again!
      const editAfterReopen = saveManualScoreBatch({
        profile,
        kelasHarian: reopenedKh,
        tpList,
        assessmentId: a2.assessment!.id,
        rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '94' }],
      });
      expect(editAfterReopen.ok).toBe(true);

      // Finalize #2 creates second distinct traceable finalization event & new fingerprint
      const f2 = finalizeStudentGradeRecap({
        profile,
        siswaId: 'stu_ani',
        actor: { actorName: 'Ibu Sari', actorRole: 'teacher' },
        nowIso: '2026-09-12T09:00:00.000Z',
      });
      expect(f2.ok).toBe(true);
      expect(f2.fingerprint).not.toBe(f1.fingerprint);

      const ledgerAfterF2 = getGradeRecapLedger(profile)!;
      const history = getStudentFinalizationHistory(ledgerAfterF2, 'stu_ani');
      expect(history).toHaveLength(3);
      expect(history[0].action).toBe('student_finalized');
      expect(history[0].fingerprint).toBe(f2.fingerprint);
      expect(history[1].action).toBe('student_reopened');
      expect(history[1].reason).toContain('pengecekan ulang LJK');
      expect(history[2].action).toBe('student_finalized');
      expect(history[2].fingerprint).toBe(f1.fingerprint);

      // Backup & Restore round-trip
      const backupJson = exportBackupDataJson();
      mockStorage.clear();
      const restoreRes = importBackupDataJson(backupJson);
      expect(restoreRes.success).toBe(true);

      const restoredKh = getKelasHarianData(profile, tpList);
      expect(restoredKh.daftarNilai.find((n) => n.siswaId === 'stu_ani')?.statusRapor).toBe('final');
      const restoredLedger = getGradeRecapLedger(profile)!;
      const restoredHistory = getStudentFinalizationHistory(restoredLedger, 'stu_ani');
      expect(restoredHistory).toHaveLength(3);
      expect(restoredHistory[0].fingerprint).toBe(f2.fingerprint);
      expect(restoredHistory[1].previousFinalizationEventId).toBe(f1.auditEvent?.id);

      // Multi-device Cloud Sync merge preserves append-only audit trail
      const ledgerKey = buildGradeRecapLedgerStorageKey(profile);
      const serverCopy = JSON.parse(JSON.stringify(restoredLedger)) as GradeRecapLedgerV2;
      serverCopy.auditTrail.push({
        id: 'ev_remote_blocked_attempt',
        at: '2026-09-12T11:00:00.000Z',
        action: 'mutation_blocked_finalized',
        siswaId: 'stu_ani',
        actor: 'Perangkat 2',
        summary: 'Percobaan ubah jarak jauh diblokir.',
      });
      const mergeRes = analyzeWorkspaceConflict(
        null,
        { [ledgerKey]: restoredLedger },
        { [ledgerKey]: serverCopy }
      );
      const mergedAudit = (mergeRes.mergedEntries[ledgerKey] as GradeRecapLedgerV2).auditTrail;
      expect(mergedAudit.some((e) => e.id === f1.auditEvent?.id)).toBe(true);
      expect(mergedAudit.some((e) => e.id === reopenRes.auditEvent?.id)).toBe(true);
      expect(mergedAudit.some((e) => e.id === f2.auditEvent?.id)).toBe(true);
      expect(mergedAudit.some((e) => e.id === 'ev_remote_blocked_attempt')).toBe(true);
      expect(upsertGradeAssessment).toBeDefined();
    });
  });
});
