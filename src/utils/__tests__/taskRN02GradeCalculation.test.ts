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

import type { CustomTPItem, SchoolProfile } from '../schoolProfileStorage';
import type { KelasHarianData, NilaiSiswaItem, SiswaItem } from '../../types/kelasHarian';
import type {
  GradeAssessmentDefinition,
  GradeRecapLedgerV2,
  GradeRecapRecord,
} from '../../types/gradeRecapLedger';
import {
  buildAutoRecordId,
  buildReadOnlyLedgerStudentOverview,
  createEmptyGradeRecapLedger,
  syncLegacyKelasHarianToLedger,
  upsertGradeAssessment,
  upsertGradeRecapRecord,
} from '../gradeRecapLedger';
import { createBuktiAsesmenEntry, normalizeEvidenceScoreToScale100 } from '../learningMasteryEngine';
import { computeNilaiAkhir } from '../kelasHarianStorage';
import { createImmutableDefaultTPId } from '../storageIdentity';
import {
  GRADE_CALCULATION_POLICY_VERSION,
  calculateClassSubjectGrades,
  calculateStudentSubjectGrade,
  normalizeRawScore,
} from '../gradeCalculationEngine';

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === 'object') {
    Object.freeze(obj);
    for (const val of Object.values(obj as Record<string, unknown>)) {
      deepFreeze(val);
    }
  }
  return obj;
}

function makeProfile(overrides: Partial<SchoolProfile> = {}): SchoolProfile {
  return {
    schoolId: 'sch_rn02_grade',
    instansiDinas: 'Dinas Pendidikan Uji',
    namaSekolah: 'SMPN Uji RN-02',
    alamatSekolah: 'Jl. Merdeka No. 2',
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
  return [
    {
      id: createImmutableDefaultTPId({
        schoolId: profile.schoolId,
        tahunAjaran: profile.tahunAjaran,
        jenjangFase: 'Fase D (Kelas 7-9 SMP)',
        kelas: profile.kelasUtama,
        semester: profile.semester,
        mataPelajaran: profile.mataPelajaranUtama,
        topicKey: 'aljabar',
      }),
      kode: 'TP 1',
      elemen: 'Bilangan',
      materiPokok: 'Operasi Aljabar',
      tujuanPembelajaran: 'Menyederhanakan bentuk aljabar linear.',
      arahanRangkuman: 'Fokus operasi suku sejenis',
      alokasiJP: 4,
      mingguMulai: 1,
      mingguSelesai: 2,
      kktpMinTuntas: 75,
    },
    {
      id: createImmutableDefaultTPId({
        schoolId: profile.schoolId,
        tahunAjaran: profile.tahunAjaran,
        jenjangFase: 'Fase D (Kelas 7-9 SMP)',
        kelas: profile.kelasUtama,
        semester: profile.semester,
        mataPelajaran: profile.mataPelajaranUtama,
        topicKey: 'geometri',
      }),
      kode: 'TP 2',
      elemen: 'Geometri',
      materiPokok: 'Teorema Pythagoras',
      tujuanPembelajaran: 'Menentukan panjang sisi segitiga siku-siku.',
      arahanRangkuman: 'Penerapan segitiga siku-siku',
      alokasiJP: 4,
      mingguMulai: 3,
      mingguSelesai: 4,
      kktpMinTuntas: 75,
    },
  ];
}

function makeAssessment(
  id: string,
  overrides: Partial<GradeAssessmentDefinition> = {}
): GradeAssessmentDefinition {
  const stamp = '2026-10-01T08:00:00.000Z';
  return {
    id,
    title: overrides.title || `Asesmen ${id}`,
    category: 'formatif',
    tpIds: ['tp1'],
    defaultMaxScore: 100,
    originType: 'manual_defined',
    createdAt: stamp,
    updatedAt: stamp,
    ...overrides,
  };
}

function makeManualRecord(
  ledger: GradeRecapLedgerV2,
  overrides: Partial<GradeRecapRecord> & Pick<GradeRecapRecord, 'id' | 'assessmentId'>
): GradeRecapRecord {
  const stamp = '2026-10-02T08:00:00.000Z';
  return {
    siswaId: 'siswa_1',
    contextScopeKey: ledger.context.scopeKey,
    attemptId: 'initial',
    attemptRole: 'initial',
    attemptNumber: 1,
    rawScore: 80,
    maxScore: 100,
    tpIds: ['tp1'],
    sourceType: 'manual',
    sourceRef: {
      module: 'manual_entry',
      sourceRecordId: `manual_${overrides.id}`,
    },
    scoreStatus: 'scored',
    createdAt: stamp,
    updatedAt: stamp,
    ...overrides,
  };
}

function makeRoster(): SiswaItem[] {
  return [
    {
      id: 'siswa_1',
      noUrut: 1,
      nis: '24001',
      nisn: '0011223301',
      nama: 'Ani Lestari',
      jenisKelamin: 'P',
      statusAktif: 'aktif',
    },
    {
      id: 'siswa_2',
      noUrut: 2,
      nis: '24002',
      nisn: '0011223302',
      nama: 'Budi Santoso',
      jenisKelamin: 'L',
      statusAktif: 'aktif',
    },
  ];
}

describe('TASK RN-02 — Grade Calculation Engine (Subject Grade)', () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
  });

  // A. Normalization tests
  describe('A. Score Normalization', () => {
    it('normalizes exact integer, custom scales, decimals without clamping or premature rounding', () => {
      const r1 = normalizeRawScore(45, 50);
      expect(r1.valid).toBe(true);
      expect(r1.rawScore).toBe(45);
      expect(r1.maxScore).toBe(50);
      expect(r1.normalizedScore).toBe(90);

      expect(normalizeRawScore(80, 100).normalizedScore).toBe(80);
      expect(normalizeRawScore(18, 20).normalizedScore).toBe(90);
      expect(normalizeRawScore(75, 75).normalizedScore).toBe(100);
      expect(normalizeRawScore(57, 100).normalizedScore).toBe(57);
      expect(normalizeRawScore(15.5, 20).normalizedScore).toBe(77.5);
      expect(normalizeRawScore(0, 50).normalizedScore).toBe(0);

      const twoThirds = normalizeRawScore(2, 3);
      expect(twoThirds.valid).toBe(true);
      expect(twoThirds.normalizedScore).toBeCloseTo(66.66666666666667, 10);
    });

    it('rejects negative scores, scores exceeding maxScore, and invalid maxScores without clamping', () => {
      const neg = normalizeRawScore(-1, 100);
      expect(neg.valid).toBe(false);
      expect(neg.errorCode).toBe('INVALID_SCORE');
      expect(neg.normalizedScore).toBeNull();

      const over = normalizeRawScore(55, 50);
      expect(over.valid).toBe(false);
      expect(over.errorCode).toBe('INVALID_SCORE');
      expect(over.normalizedScore).toBeNull();

      for (const badMax of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
        const res = normalizeRawScore(10, badMax);
        expect(res.valid).toBe(false);
        expect(res.errorCode).toBe('INVALID_SCORE');
        expect(res.normalizedScore).toBeNull();
      }
    });

    it('preserves rawScore & maxScore and defers rounding until final displayed output', () => {
      const profile = makeProfile();
      let ledger = createEmptyGradeRecapLedger(profile);
      ledger = upsertGradeAssessment(ledger, makeAssessment('a1', { title: 'Kuis 1', defaultMaxScore: 3 })).ledger;
      ledger = upsertGradeAssessment(ledger, makeAssessment('a2', { title: 'Kuis 2', defaultMaxScore: 3 })).ledger;

      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, { id: 'r1', assessmentId: 'a1', rawScore: 2, maxScore: 3 })
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, { id: 'r2', assessmentId: 'a2', rawScore: 1, maxScore: 3 })
      ).ledger;

      const frozenLedger = deepFreeze(ledger);
      const res = calculateStudentSubjectGrade({ ledger: frozenLedger, siswaId: 'siswa_1' });

      expect(res.status).toBe('complete');
      // 2/3*100 = 66.6666..., 1/3*100 = 33.3333..., average = EXACTLY 50 (no premature rounding drift!)
      expect(res.unroundedFinalScore).toBeCloseTo(50, 12);
      expect(res.finalScore).toBe(50);
      expect(res.breakdown[0].rawScore).toBe(2);
      expect(res.breakdown[0].maxScore).toBe(3);
      expect(res.breakdown[0].normalizedScore).toBeCloseTo(66.66666666666667, 10);

      // Repeating fractional result rounds only at displayed boundary
      let ledgerFrac = createEmptyGradeRecapLedger(profile);
      ledgerFrac = upsertGradeAssessment(
        ledgerFrac,
        makeAssessment('a1', { defaultMaxScore: 3 })
      ).ledger;
      ledgerFrac = upsertGradeRecapRecord(
        ledgerFrac,
        makeManualRecord(ledgerFrac, { id: 'rf1', assessmentId: 'a1', rawScore: 2, maxScore: 3 })
      ).ledger;
      const fracRes = calculateStudentSubjectGrade({ ledger: ledgerFrac, siswaId: 'siswa_1' });
      expect(fracRes.unroundedFinalScore).toBeCloseTo(66.66666666666667, 10);
      expect(fracRes.finalScore).toBe(66.67);
    });

    it('rejects corrupt raw ledger records having negative/exceeding scores instead of calculating', () => {
      const profile = makeProfile();
      const base = createEmptyGradeRecapLedger(profile);
      const badLedger: GradeRecapLedgerV2 = {
        ...base,
        assessments: [makeAssessment('a1'), makeAssessment('a2')],
        records: [
          makeManualRecord(base, { id: 'r_ok', assessmentId: 'a1', rawScore: 90, maxScore: 100 }),
          makeManualRecord(base, { id: 'r_bad', assessmentId: 'a2', rawScore: 120, maxScore: 100 }),
        ],
      };

      const res = calculateStudentSubjectGrade({ ledger: badLedger, siswaId: 'siswa_1' });
      expect(res.finalScore).toBeNull();
      expect(res.status).toBe('invalid_data');
      expect(res.diagnostics.some((d) => d.code === 'INVALID_SCORE')).toBe(true);
    });
  });

  // B. Weight tests
  describe('B. Weighted Aggregation & Multi-TP Single Contribution', () => {
    it('computes equal weights when no assessment weights are configured', () => {
      const profile = makeProfile();
      let ledger = createEmptyGradeRecapLedger(profile);
      ledger = upsertGradeAssessment(ledger, makeAssessment('a1', { defaultMaxScore: 50 })).ledger;
      ledger = upsertGradeAssessment(ledger, makeAssessment('a2', { defaultMaxScore: 20 })).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, { id: 'r1', assessmentId: 'a1', rawScore: 45, maxScore: 50 }) // 90
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, { id: 'r2', assessmentId: 'a2', rawScore: 16, maxScore: 20 }) // 80
      ).ledger;

      const res = calculateStudentSubjectGrade({ ledger, siswaId: 'siswa_1' });
      expect(res.status).toBe('complete');
      expect(res.weightingMode).toBe('equal_default');
      expect(res.appliedTotalWeight).toBe(2);
      expect(res.finalScore).toBe(85);
    });

    it('computes weighted average accurately even when weights do not sum to 100', () => {
      const profile = makeProfile();
      let ledger = createEmptyGradeRecapLedger(profile);
      ledger = upsertGradeAssessment(
        ledger,
        makeAssessment('a1', { defaultMaxScore: 50, weight: 2 })
      ).ledger;
      ledger = upsertGradeAssessment(
        ledger,
        makeAssessment('a2', { defaultMaxScore: 100, weight: 3 })
      ).ledger;
      ledger = upsertGradeAssessment(
        ledger,
        makeAssessment('a3', { defaultMaxScore: 20, weight: 5 })
      ).ledger;

      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, { id: 'r1', assessmentId: 'a1', rawScore: 45, maxScore: 50 }) // 90 * 2 = 180
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, { id: 'r2', assessmentId: 'a2', rawScore: 80, maxScore: 100 }) // 80 * 3 = 240
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, { id: 'r3', assessmentId: 'a3', rawScore: 18, maxScore: 20 }) // 90 * 5 = 450
      ).ledger;
      // (180 + 240 + 450) / (2 + 3 + 5) = 870 / 10 = 87

      const res = calculateStudentSubjectGrade({ ledger, siswaId: 'siswa_1' });
      expect(res.weightingMode).toBe('explicit_weighted');
      expect(res.appliedTotalWeight).toBe(10);
      expect(res.finalScore).toBe(87);
      expect(res.breakdown.map((b) => b.appliedWeight)).toEqual([2, 3, 5]);
    });

    it('applies default weight 1 with DEFAULT_WEIGHT_APPLIED warning when weights are mixed', () => {
      const profile = makeProfile();
      let ledger = createEmptyGradeRecapLedger(profile);
      ledger = upsertGradeAssessment(ledger, makeAssessment('a1', { weight: 3 })).ledger;
      ledger = upsertGradeAssessment(ledger, makeAssessment('a2')).ledger; // unconfigured -> default 1

      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, { id: 'r1', assessmentId: 'a1', rawScore: 80 })
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, { id: 'r2', assessmentId: 'a2', rawScore: 100 })
      ).ledger;

      const res = calculateStudentSubjectGrade({ ledger, siswaId: 'siswa_1' });
      expect(res.status).toBe('complete');
      expect(res.weightingMode).toBe('mixed_with_default_fallback');
      expect(res.appliedTotalWeight).toBe(4);
      // (80 * 3 + 100 * 1) / 4 = 340 / 4 = 85
      expect(res.finalScore).toBe(85);
      const warn = res.diagnostics.find((d) => d.code === 'DEFAULT_WEIGHT_APPLIED');
      expect(warn).toBeDefined();
      expect(warn?.severity).toBe('warning');
      expect(warn?.assessmentId).toBe('a2');
    });

    it('rejects zero, negative, or non-finite weights with INVALID_WEIGHT (never silently discarded)', () => {
      const profile = makeProfile();
      for (const badWeight of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
        let ledger = createEmptyGradeRecapLedger(profile);
        ledger = upsertGradeAssessment(ledger, makeAssessment('a1', { weight: 3 })).ledger;
        ledger = upsertGradeAssessment(
          ledger,
          makeAssessment('a2', { weight: badWeight })
        ).ledger;
        ledger = upsertGradeRecapRecord(
          ledger,
          makeManualRecord(ledger, { id: 'r1', assessmentId: 'a1', rawScore: 90 })
        ).ledger;
        ledger = upsertGradeRecapRecord(
          ledger,
          makeManualRecord(ledger, { id: 'r2', assessmentId: 'a2', rawScore: 70 })
        ).ledger;

        const res = calculateStudentSubjectGrade({ ledger, siswaId: 'siswa_1' });
        expect(res.finalScore).toBeNull();
        expect(res.status).toBe('invalid_configuration');
        expect(res.diagnostics.some((d) => d.code === 'INVALID_WEIGHT')).toBe(true);
      }

      // Invalid defaultMixedWeight in policy also rejected
      let ledgerOk = createEmptyGradeRecapLedger(profile);
      ledgerOk = upsertGradeAssessment(ledgerOk, makeAssessment('a1', { weight: 2 })).ledger;
      ledgerOk = upsertGradeAssessment(ledgerOk, makeAssessment('a2')).ledger;
      ledgerOk = upsertGradeRecapRecord(
        ledgerOk,
        makeManualRecord(ledgerOk, { id: 'r1', assessmentId: 'a1', rawScore: 90 })
      ).ledger;
      ledgerOk = upsertGradeRecapRecord(
        ledgerOk,
        makeManualRecord(ledgerOk, { id: 'r2', assessmentId: 'a2', rawScore: 70 })
      ).ledger;
      const badPolicyRes = calculateStudentSubjectGrade({
        ledger: ledgerOk,
        siswaId: 'siswa_1',
        policy: { defaultMixedWeight: 0 },
      });
      expect(badPolicyRes.finalScore).toBeNull();
      expect(badPolicyRes.status).toBe('invalid_configuration');
      expect(badPolicyRes.diagnostics.some((d) => d.code === 'INVALID_WEIGHT')).toBe(true);
    });

    it('counts an assessment linked to multiple TPs ONLY ONCE in subject grade calculation', () => {
      const profile = makeProfile();
      const tps = makeTPList(profile);
      let ledger = createEmptyGradeRecapLedger(profile);

      // Multi-TP project measuring 3 TPs with weight 2, vs single-TP quiz with weight 1
      ledger = upsertGradeAssessment(
        ledger,
        makeAssessment('a_multi', {
          title: 'Proyek Lintas TP',
          tpIds: [tps[0].id, tps[1].id, 'tp_3'],
          weight: 2,
        })
      ).ledger;
      ledger = upsertGradeAssessment(
        ledger,
        makeAssessment('a_single', {
          title: 'Kuis TP 1',
          tpIds: [tps[0].id],
          weight: 1,
        })
      ).ledger;

      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, {
          id: 'r_multi',
          assessmentId: 'a_multi',
          tpIds: [tps[0].id, tps[1].id, 'tp_3'],
          rawScore: 90,
        })
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, {
          id: 'r_single',
          assessmentId: 'a_single',
          tpIds: [tps[0].id],
          rawScore: 60,
        })
      ).ledger;

      const res = calculateStudentSubjectGrade({ ledger, siswaId: 'siswa_1' });
      expect(res.includedAssessmentCount).toBe(2);
      expect(res.appliedTotalWeight).toBe(3);
      // MUST BE (90*2 + 60*1)/3 = 80 — NOT (90*6 + 60*1)/7 = 85.71!
      expect(res.finalScore).toBe(80);
    });

    it('emits AMBIGUOUS_ASSESSMENT_COMPONENTS when two unrelated manual initial records share one assessmentId', () => {
      const profile = makeProfile();
      let ledger = createEmptyGradeRecapLedger(profile);
      ledger = upsertGradeAssessment(ledger, makeAssessment('a1')).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, { id: 'r1', attemptId: 'att_1', assessmentId: 'a1', rawScore: 80 })
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, { id: 'r2', attemptId: 'att_2', assessmentId: 'a1', rawScore: 90 })
      ).ledger;

      const res = calculateStudentSubjectGrade({ ledger, siswaId: 'siswa_1' });
      expect(res.finalScore).toBeNull();
      expect(res.status).toBe('invalid_configuration');
      expect(res.diagnostics.some((d) => d.code === 'AMBIGUOUS_ASSESSMENT_COMPONENTS')).toBe(true);
    });
  });

  // C. Missing and status tests
  describe('C. Assessment Eligibility, Missing Values & Status Semantics', () => {
    it('handles absent, exempt, not_assessed without converting to 0, while keeping explicit 0 as 0', () => {
      const profile = makeProfile();
      let ledger = createEmptyGradeRecapLedger(profile);
      ledger = upsertGradeAssessment(ledger, makeAssessment('a_scored_zero')).ledger;
      ledger = upsertGradeAssessment(ledger, makeAssessment('a_scored_80')).ledger;
      ledger = upsertGradeAssessment(ledger, makeAssessment('a_absent')).ledger;
      ledger = upsertGradeAssessment(ledger, makeAssessment('a_exempt')).ledger;
      ledger = upsertGradeAssessment(ledger, makeAssessment('a_missing')).ledger;

      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, {
          id: 'r0',
          assessmentId: 'a_scored_zero',
          scoreStatus: 'scored',
          rawScore: 0,
        })
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, {
          id: 'r80',
          assessmentId: 'a_scored_80',
          scoreStatus: 'scored',
          rawScore: 80,
        })
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, {
          id: 'rabs',
          assessmentId: 'a_absent',
          scoreStatus: 'absent',
          rawScore: null,
        })
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, {
          id: 'rex',
          assessmentId: 'a_exempt',
          scoreStatus: 'exempt',
          rawScore: null,
        })
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, {
          id: 'rmiss',
          assessmentId: 'a_missing',
          scoreStatus: 'not_assessed',
          rawScore: null,
        })
      ).ledger;

      const res = calculateStudentSubjectGrade({ ledger, siswaId: 'siswa_1' });
      expect(res.status).toBe('partial');
      expect(res.includedAssessmentCount).toBe(2);
      expect(res.absentAssessmentCount).toBe(1);
      expect(res.exemptAssessmentCount).toBe(1);
      expect(res.missingAssessmentCount).toBe(1);
      expect(res.excludedAssessmentCount).toBe(3);
      // Average ONLY over explicit 0 and 80 => 40 (NOT (0+80+0+0+0)/5 = 16!)
      expect(res.finalScore).toBe(40);
      expect(res.diagnostics.some((d) => d.code === 'ASSESSMENT_ABSENT')).toBe(true);
      expect(res.diagnostics.some((d) => d.code === 'ASSESSMENT_EXEMPT')).toBe(true);
      expect(res.diagnostics.some((d) => d.code === 'MISSING_SCORE')).toBe(true);
    });

    it('returns null score and insufficient_data when all assessments are missing/absent/exempt', () => {
      const profile = makeProfile();
      let ledger = createEmptyGradeRecapLedger(profile);
      ledger = upsertGradeAssessment(ledger, makeAssessment('a_abs')).ledger;
      ledger = upsertGradeAssessment(ledger, makeAssessment('a_ex')).ledger;
      ledger = upsertGradeAssessment(ledger, makeAssessment('a_na')).ledger;

      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, {
          id: 'r_abs',
          assessmentId: 'a_abs',
          scoreStatus: 'absent',
          rawScore: null,
        })
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, {
          id: 'r_ex',
          assessmentId: 'a_ex',
          scoreStatus: 'exempt',
          rawScore: null,
        })
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, {
          id: 'r_na',
          assessmentId: 'a_na',
          scoreStatus: 'not_assessed',
          rawScore: null,
        })
      ).ledger;

      const res = calculateStudentSubjectGrade({ ledger, siswaId: 'siswa_1' });
      expect(res.finalScore).toBeNull();
      expect(res.unroundedFinalScore).toBeNull();
      expect(res.predikatKKTP).toBe('Belum Dinilai');
      expect(res.status).toBe('insufficient_data');
      expect(res.includedAssessmentCount).toBe(0);
      expect(res.diagnostics.some((d) => d.code === 'NO_ELIGIBLE_ASSESSMENTS')).toBe(true);
    });
  });

  // D. Double-counting protection tests
  describe('D. Granularity Separation & Double-Counting Protection', () => {
    it('excludes legacy_summary when detailed evidence exists for the same TP and preserves fallback when absent', () => {
      const profile = makeProfile();
      const tpList = makeTPList(profile);
      const roster = makeRoster();

      // Ani has:
      // - nilaiFormatif[TP1] = 68 (legacy summary) PLUS detailed evidence ev_1 (30/50 = 60) & ev_2 (38/50 = 76) on TP1!
      // - nilaiFormatif[TP2] = 85 (legacy summary ONLY — no detailed evidence for TP2)
      // - nilaiSTS = 80, nilaiSAS = 84
      const kelasHarian: KelasHarianData = {
        rombel: profile.rombelAktif,
        mataPelajaran: profile.mataPelajaranUtama,
        semester: '1 (Ganjil)',
        tahunAjaran: profile.tahunAjaran,
        isSimulated: false,
        dataSource: 'user_imported',
        verifiedActualAt: '2026-10-15T10:00:00.000Z',
        daftarSiswa: roster,
        daftarPresensi: [],
        daftarJurnal: [],
        daftarNilai: [
          {
            siswaId: 'siswa_1',
            nama: 'Ani Lestari',
            nis: '24001',
            nilaiFormatif: {
              [tpList[0].id]: 68,
              [tpList[1].id]: 85,
            },
            nilaiSTS: 80,
            nilaiSAS: 84,
            nilaiPraktik: null,
            nilaiAkhir: 79,
            predikatKKTP: 'Baik',
            statusNilai: 'lengkap',
            deskripsiRapor: 'Baik',
            buktiAsesmenSubTP: [
              createBuktiAsesmenEntry({
                id: 'ev_tp1_tes',
                tp: { id: tpList[0].id, kode: tpList[0].kode },
                jenisBukti: 'tes',
                sumberBukti: 'asesmen',
                skor: 30,
                skalaSkor: 50, // 60%
                indikatorYangDiamati: 'Tes Aljabar',
                tanggal: '2026-09-10',
              }),
              createBuktiAsesmenEntry({
                id: 'ev_tp1_lkpd',
                tp: { id: tpList[0].id, kode: tpList[0].kode },
                jenisBukti: 'lkpd',
                sumberBukti: 'lkpd',
                skor: 38,
                skalaSkor: 50, // 76%
                indikatorYangDiamati: 'LKPD Aljabar',
                tanggal: '2026-09-12',
              }),
            ],
          },
          {
            siswaId: 'siswa_2',
            nama: 'Budi Santoso',
            nis: '24002',
            nilaiFormatif: {
              [tpList[0].id]: 90,
            },
            nilaiSTS: 80,
            nilaiSAS: null,
            nilaiPraktik: null,
            nilaiAkhir: 85,
            predikatKKTP: 'Baik',
            statusNilai: 'sebagian',
            deskripsiRapor: 'Baik',
          },
        ],
      };

      const resAni = calculateStudentSubjectGrade({
        kelasHarian: deepFreeze(kelasHarian),
        tpList: deepFreeze(tpList),
        schoolProfile: profile,
        siswaId: 'siswa_1',
      });

      // Included assessments for Ani:
      // 1. ev_tp1_tes (60)
      // 2. ev_tp1_lkpd (76)
      // 3. legacy_fmt_TP2 (85) - fallback
      // 4. legacy_sts (80) - fallback
      // 5. legacy_sas (84) - fallback
      // Excluded: legacy_fmt_TP1 (68) as excluded_duplicate_legacy_summary!
      // Total = (60 + 76 + 85 + 80 + 84) / 5 = 385 / 5 = 77
      expect(resAni.status).toBe('complete');
      expect(resAni.includedAssessmentCount).toBe(5);
      expect(resAni.excludedAssessmentCount).toBe(1);
      expect(resAni.finalScore).toBe(77);
      const excludedFmt1 = resAni.breakdown.find(
        (b) => b.inclusionStatus === 'excluded_duplicate_legacy_summary'
      );
      expect(excludedFmt1).toBeDefined();
      expect(excludedFmt1?.included).toBe(false);
      expect(resAni.diagnostics.some((d) => d.code === 'DUPLICATE_EVIDENCE_EXCLUDED')).toBe(true);
      expect(resAni.diagnostics.some((d) => d.code === 'LEGACY_SUMMARY_FALLBACK')).toBe(true);

      // Legacy computeNilaiAkhir remains completely untouched and compatible!
      const legacyNA = computeNilaiAkhir(
        kelasHarian.daftarNilai[0].nilaiFormatif,
        kelasHarian.daftarNilai[0].nilaiSTS,
        kelasHarian.daftarNilai[0].nilaiSAS,
        tpList
      );
      expect(legacyNA.na).toBe(79);

      // Budi: legacy summary ONLY (formatif TP1 = 90, STS = 80) -> (90 + 80) / 2 = 85
      const resBudi = calculateStudentSubjectGrade({
        kelasHarian,
        tpList,
        schoolProfile: profile,
        siswaId: 'siswa_2',
      });
      expect(resBudi.finalScore).toBe(85);
      expect(resBudi.includedAssessmentCount).toBe(2);
      expect(resBudi.diagnostics.some((d) => d.code === 'DUPLICATE_EVIDENCE_EXCLUDED')).toBe(false);
      expect(resBudi.diagnostics.some((d) => d.code === 'LEGACY_SUMMARY_FALLBACK')).toBe(true);
    });

    it('groups multiple distinct evidence items of the same (tpId, jenisBukti) into 1 assessment without inflating weight', () => {
      const profile = makeProfile();
      const tpList = makeTPList(profile);
      const roster = makeRoster();
      const kelasHarian: KelasHarianData = {
        rombel: profile.rombelAktif,
        mataPelajaran: profile.mataPelajaranUtama,
        semester: '1 (Ganjil)',
        tahunAjaran: profile.tahunAjaran,
        isSimulated: false,
        dataSource: 'user_manual',
        daftarSiswa: roster,
        daftarPresensi: [],
        daftarJurnal: [],
        daftarNilai: [
          {
            siswaId: 'siswa_1',
            nama: 'Ani Lestari',
            nis: '24001',
            nilaiFormatif: {},
            nilaiSTS: 100,
            nilaiSAS: null,
            nilaiAkhir: 100,
            predikatKKTP: 'Sangat Baik',
            deskripsiRapor: 'Baik',
            buktiAsesmenSubTP: [
              createBuktiAsesmenEntry({
                id: 'ev_t1',
                tp: { id: tpList[0].id, kode: tpList[0].kode },
                jenisBukti: 'tes',
                sumberBukti: 'asesmen',
                skor: 60,
                skalaSkor: 100,
                indikatorYangDiamati: 'Tes Bag 1',
                tanggal: '2026-09-01',
              }),
              createBuktiAsesmenEntry({
                id: 'ev_t2',
                tp: { id: tpList[0].id, kode: tpList[0].kode },
                jenisBukti: 'tes',
                sumberBukti: 'asesmen',
                skor: 80,
                skalaSkor: 100,
                indikatorYangDiamati: 'Tes Bag 2',
                tanggal: '2026-09-05',
              }),
            ],
          },
        ],
      };

      let ledger = createEmptyGradeRecapLedger(profile);
      ledger = syncLegacyKelasHarianToLedger(ledger, kelasHarian, tpList).ledger;
      // Sync twice more to guarantee zero duplicate contribution
      ledger = syncLegacyKelasHarianToLedger(ledger, kelasHarian, tpList).ledger;
      ledger = syncLegacyKelasHarianToLedger(ledger, kelasHarian, tpList).ledger;

      const res = calculateStudentSubjectGrade({ ledger, siswaId: 'siswa_1', tpList });
      // Assessment 1 = assess_legacy_ev_(tp1::tes) -> mean(60, 80) = 70
      // Assessment 2 = assess_legacy_sts -> 100
      // Subject Grade = (70 + 100) / 2 = 85 (NOT (60+80+100)/3 = 80!)
      expect(res.includedAssessmentCount).toBe(2);
      expect(res.finalScore).toBe(85);
      const evItem = res.breakdown.find((b) => b.componentChains && b.componentChains.length === 2);
      expect(evItem?.normalizedScore).toBe(70);

      // Evidence items ONLY (no legacy nilaiFormatif, no STS/SAS)
      const evOnlyKelas: KelasHarianData = {
        ...kelasHarian,
        daftarNilai: [
          {
            ...kelasHarian.daftarNilai[0],
            nilaiSTS: null,
            nilaiSAS: null,
            buktiAsesmenSubTP: [
              ...kelasHarian.daftarNilai[0].buktiAsesmenSubTP!,
              createBuktiAsesmenEntry({
                id: 'ev_lkpd1',
                tp: { id: tpList[0].id, kode: tpList[0].kode },
                jenisBukti: 'lkpd',
                sumberBukti: 'lkpd',
                skor: 45,
                skalaSkor: 50, // 90
                indikatorYangDiamati: 'LKPD Aljabar',
                tanggal: '2026-09-08',
              }),
            ],
          },
        ],
      };
      const evOnlyRes = calculateStudentSubjectGrade({
        kelasHarian: evOnlyKelas,
        tpList,
        schoolProfile: profile,
        siswaId: 'siswa_1',
      });
      // tes (mean 70) + lkpd (90) => 80, zero legacy summary fallback used!
      expect(evOnlyRes.includedAssessmentCount).toBe(2);
      expect(evOnlyRes.finalScore).toBe(80);
      expect(evOnlyRes.diagnostics.some((d) => d.code === 'LEGACY_SUMMARY_FALLBACK')).toBe(false);
    });

    it('combines manual, excel_import, and legacy sources via ReadOnlyLedgerStudentOverview without double-counting', () => {
      const profile = makeProfile();
      const tpList = makeTPList(profile);
      const roster = makeRoster();
      const kelasHarian: KelasHarianData = {
        rombel: profile.rombelAktif,
        mataPelajaran: profile.mataPelajaranUtama,
        semester: '1 (Ganjil)',
        tahunAjaran: profile.tahunAjaran,
        isSimulated: false,
        dataSource: 'user_imported',
        daftarSiswa: roster,
        daftarPresensi: [],
        daftarJurnal: [],
        daftarNilai: [
          {
            siswaId: 'siswa_1',
            nama: 'Ani Lestari',
            nis: '24001',
            nilaiFormatif: { [tpList[0].id]: 80 },
            nilaiSTS: null,
            nilaiSAS: null,
            nilaiAkhir: 80,
            predikatKKTP: 'Baik',
            deskripsiRapor: 'Baik',
          },
        ],
      };

      let ledger = createEmptyGradeRecapLedger(profile);
      ledger = syncLegacyKelasHarianToLedger(ledger, kelasHarian, tpList).ledger;
      ledger = upsertGradeAssessment(
        ledger,
        makeAssessment('assess_manual_kuis', { title: 'Kuis Lisan', tpIds: [tpList[0].id], weight: 1 })
      ).ledger;
      ledger = upsertGradeAssessment(
        ledger,
        makeAssessment('assess_excel_proyek', {
          title: 'Proyek Excel',
          originType: 'excel_column',
          tpIds: [tpList[1].id],
          weight: 2,
        })
      ).ledger;

      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, {
          id: 'rec_man',
          assessmentId: 'assess_manual_kuis',
          tpIds: [tpList[0].id],
          rawScore: 90,
          maxScore: 100,
        })
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, {
          id: 'rec_xls',
          assessmentId: 'assess_excel_proyek',
          tpIds: [tpList[1].id],
          rawScore: 45,
          maxScore: 50, // 90
          sourceType: 'excel_import',
          sourceRef: { module: 'excel_import', sourceRecordId: 'row_1' },
          importBatchId: 'batch_1',
          importRowKey: 'row_1',
        })
      ).ledger;

      const overview = buildReadOnlyLedgerStudentOverview(ledger, 'siswa_1', kelasHarian.daftarNilai[0]);
      const res = calculateStudentSubjectGrade({
        ledger: deepFreeze(ledger),
        studentOverview: deepFreeze(overview),
        tpList: deepFreeze(tpList),
        siswaId: 'siswa_1',
      });

      // legacy_fmt_TP1 (80, default weight 1) + assess_manual_kuis (90, w=1) + assess_excel_proyek (90, w=2)
      // = (80*1 + 90*1 + 90*2) / 4 = 350 / 4 = 87.5
      expect(res.weightingMode).toBe('mixed_with_default_fallback');
      expect(res.includedAssessmentCount).toBe(3);
      expect(res.finalScore).toBe(87.5);
    });
  });

  // E. Reassessment tests
  describe('E. Reassessment & Attempt Resolution', () => {
    it('selects latest valid reassessment deterministically, keeps original & all attempts accessible, and falls back when latest attempt is invalid', () => {
      const profile = makeProfile();
      const base = createEmptyGradeRecapLedger(profile);

      // Case 1: Original + 2 valid reassessments, with misleading wall-clock updatedAt reversed!
      const ledgerMulti: GradeRecapLedgerV2 = {
        ...base,
        assessments: [makeAssessment('a1'), makeAssessment('a2', { tpIds: ['tp2'] })],
        records: [
          makeManualRecord(base, {
            id: 'r_orig',
            assessmentId: 'a1',
            attemptId: 'att_1',
            attemptRole: 'initial',
            attemptNumber: 1,
            rawScore: 50,
            assessmentDate: '2026-09-01',
            updatedAt: '2026-09-20T00:00:00.000Z', // Later wall-clock timestamp should NOT win!
          }),
          makeManualRecord(base, {
            id: 'r_re1',
            assessmentId: 'a1',
            attemptId: 'att_2',
            attemptRole: 'reassessment',
            attemptNumber: 2,
            originalRecordId: 'r_orig',
            rawScore: 65,
            assessmentDate: '2026-09-05',
            updatedAt: '2026-09-10T00:00:00.000Z',
          }),
          makeManualRecord(base, {
            id: 'r_re2',
            assessmentId: 'a1',
            attemptId: 'att_3',
            attemptRole: 'reassessment',
            attemptNumber: 3,
            originalRecordId: 'r_orig',
            rawScore: 86,
            assessmentDate: '2026-09-08',
            updatedAt: '2026-09-09T00:00:00.000Z',
          }),
          makeManualRecord(base, {
            id: 'r_tp2',
            assessmentId: 'a2',
            tpIds: ['tp2'],
            rawScore: 74,
          }),
        ],
      };

      const res = calculateStudentSubjectGrade({ ledger: ledgerMulti, siswaId: 'siswa_1' });
      expect(res.includedAssessmentCount).toBe(2);
      // (86 + 74) / 2 = 80 — neither r_orig (50) nor r_re1 (65) double-counted, and a2 untouched!
      expect(res.finalScore).toBe(80);
      const a1Breakdown = res.breakdown.find((b) => b.assessmentId === 'a1')!;
      expect(a1Breakdown.selectedSourceRecordId).toBe('r_re2');
      expect(a1Breakdown.reassessmentResolution?.originalRecord?.id).toBe('r_orig');
      expect(a1Breakdown.reassessmentResolution?.originalRecord?.rawScore).toBe(50);
      expect(a1Breakdown.reassessmentResolution?.reassessmentRecords.map((r) => r.id)).toEqual([
        'r_re1',
        'r_re2',
      ]);
      expect(a1Breakdown.reassessmentResolution?.supersededRecordIds).toEqual(['r_orig', 'r_re1']);
      expect(res.diagnostics.some((d) => d.code === 'REASSESSMENT_SELECTED')).toBe(true);

      // Case 2: Invalid latest reassessment does NOT erase earlier valid attempt
      const ledgerWithBadLatest: GradeRecapLedgerV2 = {
        ...base,
        assessments: [makeAssessment('a1')],
        records: [
          makeManualRecord(base, {
            id: 'r_orig',
            assessmentId: 'a1',
            attemptId: 'att_1',
            attemptRole: 'initial',
            attemptNumber: 1,
            rawScore: 60,
          }),
          makeManualRecord(base, {
            id: 'r_re1_valid',
            assessmentId: 'a1',
            attemptId: 'att_2',
            attemptRole: 'reassessment',
            attemptNumber: 2,
            originalRecordId: 'r_orig',
            rawScore: 78,
          }),
          makeManualRecord(base, {
            id: 'r_re2_invalid',
            assessmentId: 'a1',
            attemptId: 'att_3',
            attemptRole: 'reassessment',
            attemptNumber: 3,
            originalRecordId: 'r_orig',
            rawScore: 150, // Invalid! Exceeds maxScore 100
            maxScore: 100,
          }),
        ],
      };

      const resFallback = calculateStudentSubjectGrade({
        ledger: ledgerWithBadLatest,
        siswaId: 'siswa_1',
      });
      expect(resFallback.status).toBe('complete');
      expect(resFallback.finalScore).toBe(78);
      expect(resFallback.breakdown[0].selectedSourceRecordId).toBe('r_re1_valid');
      expect(resFallback.breakdown[0].reassessmentResolution?.fallbackUsedAfterInvalidReassessment).toBe(
        true
      );
      expect(resFallback.diagnostics.some((d) => d.code === 'INVALID_SCORE')).toBe(true);
    });

    it('links cross-type legacy reassessment (tes -> proyek) to original evidence without double-counting', () => {
      const profile = makeProfile();
      const tpList = makeTPList(profile);
      const roster = makeRoster();
      const kelasHarian: KelasHarianData = {
        rombel: profile.rombelAktif,
        mataPelajaran: profile.mataPelajaranUtama,
        semester: '1 (Ganjil)',
        tahunAjaran: profile.tahunAjaran,
        isSimulated: false,
        dataSource: 'user_imported',
        daftarSiswa: roster,
        daftarPresensi: [],
        daftarJurnal: [],
        daftarNilai: [
          {
            siswaId: 'siswa_1',
            nama: 'Ani Lestari',
            nis: '24001',
            nilaiFormatif: { [tpList[0].id]: 60 },
            nilaiSTS: 80,
            nilaiSAS: null,
            nilaiAkhir: 70,
            predikatKKTP: 'Perlu Bimbingan',
            deskripsiRapor: 'Perlu bimbingan',
            buktiAsesmenSubTP: [
              createBuktiAsesmenEntry({
                id: 'ev_tes_awal',
                tp: { id: tpList[0].id, kode: tpList[0].kode },
                jenisBukti: 'tes',
                sumberBukti: 'asesmen',
                peranBukti: 'awal',
                skor: 60,
                skalaSkor: 100,
                indikatorYangDiamati: 'Tes awal',
                tanggal: '2026-09-10',
              }),
              createBuktiAsesmenEntry({
                id: 'ev_proyek_reassess',
                tp: { id: tpList[0].id, kode: tpList[0].kode },
                jenisBukti: 'proyek',
                sumberBukti: 'input_guru',
                peranBukti: 'reassessment',
                originalEvidenceId: 'ev_tes_awal',
                skor: 90,
                skalaSkor: 100,
                indikatorYangDiamati: 'Proyek remedial',
                tanggal: '2026-09-15',
              }),
            ],
          },
        ],
      };

      const ledger = syncLegacyKelasHarianToLedger(
        createEmptyGradeRecapLedger(profile),
        kelasHarian,
        tpList
      ).ledger;
      const origRecordId = buildAutoRecordId({
        module: 'kelas_harian_bukti',
        siswaId: 'siswa_1',
        assessmentId: ledger.records.find((r) => r.evidenceId === 'ev_tes_awal')!.assessmentId,
        attemptId: 'ev_ev_tes_awal',
        sourceEntityId: 'ev_tes_awal',
      });

      const res = calculateStudentSubjectGrade({ ledger, siswaId: 'siswa_1', tpList });
      // Formatif legacy_fmt_TP1 excluded as duplicate; cross-type reassessment replaces ev_tes_awal -> 90; plus STS -> 80
      // Final = (90 + 80) / 2 = 85
      expect(res.includedAssessmentCount).toBe(2);
      expect(res.finalScore).toBe(85);
      const reassessedBreakdown = res.breakdown.find(
        (b) => b.reassessmentResolution?.reassessmentSelected
      );
      expect(reassessedBreakdown?.reassessmentResolution?.originalRecord?.id).toBe(origRecordId);
      expect(reassessedBreakdown?.selectedRecord?.evidenceId).toBe('ev_proyek_reassess');
    });
  });

  // G. Context and integrity tests
  describe('G. Academic Context Isolation, Roster Safety & Determinism', () => {
    it('rejects mismatched semester, tahunAjaran, rombel, mataPelajaran, and foreign contextScopeKey records', () => {
      const profile = makeProfile();
      let ledger = createEmptyGradeRecapLedger(profile);
      ledger = upsertGradeAssessment(ledger, makeAssessment('a1')).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeManualRecord(ledger, { id: 'r1', assessmentId: 'a1', rawScore: 88 })
      ).ledger;

      for (const expectedContext of [
        { semester: '2 (Genap)', semesterCode: 'sem2' as const },
        { tahunAjaran: '2025/2026' },
        { rombel: 'VIII B' },
        { mataPelajaran: 'IPA' },
      ]) {
        const res = calculateStudentSubjectGrade({
          ledger,
          siswaId: 'siswa_1',
          expectedContext,
        });
        expect(res.finalScore).toBeNull();
        expect(res.status).toBe('invalid_context');
        expect(res.diagnostics.some((d) => d.code === 'INVALID_ACADEMIC_CONTEXT')).toBe(true);
      }

      // Tampered foreign record inside ledger
      const otherProfile = makeProfile({ semester: '2 (Genap)' });
      const otherLedger = createEmptyGradeRecapLedger(otherProfile);
      const corrupted: GradeRecapLedgerV2 = {
        ...ledger,
        records: [
          ...ledger.records,
          makeManualRecord(otherLedger, {
            id: 'r_sem2_leak',
            assessmentId: 'a1',
            contextScopeKey: otherLedger.context.scopeKey,
            rawScore: 50,
          }),
        ],
      };
      const tamperRes = calculateStudentSubjectGrade({ ledger: corrupted, siswaId: 'siswa_1' });
      expect(tamperRes.finalScore).toBeNull();
      expect(tamperRes.status).toBe('invalid_context');
      expect(tamperRes.diagnostics.some((d) => d.code === 'INVALID_ACADEMIC_CONTEXT')).toBe(true);
    });

    it('isolates identically named students by siswaId, flags missing student/assessment def, and guarantees determinism & immutability', () => {
      const profile = makeProfile();
      const sameNameRoster: SiswaItem[] = [
        {
          id: 'siswa_andi_001',
          noUrut: 1,
          nis: '24011',
          nama: 'Andi Wijaya',
          jenisKelamin: 'L',
        },
        {
          id: 'siswa_andi_002',
          noUrut: 2,
          nis: '24012',
          nama: 'Andi Wijaya',
          jenisKelamin: 'L',
        },
      ];
      const kelasHarian: KelasHarianData = {
        rombel: profile.rombelAktif,
        mataPelajaran: profile.mataPelajaranUtama,
        semester: '1 (Ganjil)',
        tahunAjaran: profile.tahunAjaran,
        isSimulated: false,
        dataSource: 'user_imported',
        daftarSiswa: sameNameRoster,
        daftarPresensi: [],
        daftarJurnal: [],
        daftarNilai: [
          {
            siswaId: 'siswa_andi_001',
            nama: 'Andi Wijaya',
            nis: '24011',
            nilaiFormatif: {},
            nilaiSTS: 92,
            nilaiSAS: 94,
            nilaiAkhir: 93,
            predikatKKTP: 'Sangat Baik',
            deskripsiRapor: 'Baik',
          } satisfies NilaiSiswaItem,
          {
            siswaId: 'siswa_andi_002',
            nama: 'Andi Wijaya',
            nis: '24012',
            nilaiFormatif: {},
            nilaiSTS: 64,
            nilaiSAS: 68,
            nilaiAkhir: 66,
            predikatKKTP: 'Cukup',
            deskripsiRapor: 'Cukup',
          } satisfies NilaiSiswaItem,
        ],
      };

      const batch1 = calculateClassSubjectGrades({
        kelasHarian: deepFreeze(kelasHarian),
        schoolProfile: profile,
      });
      const batch2 = calculateClassSubjectGrades({
        kelasHarian: deepFreeze(kelasHarian),
        schoolProfile: profile,
      });

      expect(batch1.policyVersion).toBe(GRADE_CALCULATION_POLICY_VERSION);
      expect(batch1.resultsByStudentId['siswa_andi_001'].finalScore).toBe(93);
      expect(batch1.resultsByStudentId['siswa_andi_002'].finalScore).toBe(66);
      expect(batch1).toEqual(batch2);

      // Missing student against provided roster
      const missingRes = calculateStudentSubjectGrade({
        kelasHarian,
        schoolProfile: profile,
        siswaId: 'siswa_unknown',
      });
      expect(missingRes.finalScore).toBeNull();
      expect(missingRes.status).toBe('invalid_data');
      expect(missingRes.diagnostics.some((d) => d.code === 'UNKNOWN_STUDENT_ID')).toBe(true);

      // Invalid assessment definition (missing or defaultMaxScore: 0)
      const base = createEmptyGradeRecapLedger(profile);
      const invalidDefLedger: GradeRecapLedgerV2 = {
        ...base,
        assessments: [makeAssessment('a_bad_def', { title: '', defaultMaxScore: 0 })],
        records: [
          makeManualRecord(base, { id: 'r1', assessmentId: 'a_bad_def', rawScore: 80 }),
        ],
      };
      const badDefRes = calculateStudentSubjectGrade({
        ledger: invalidDefLedger,
        siswaId: 'siswa_1',
      });
      expect(badDefRes.finalScore).toBeNull();
      expect(badDefRes.status).toBe('invalid_data');
      expect(
        badDefRes.diagnostics.some((d) => d.code === 'INVALID_ASSESSMENT_DEFINITION')
      ).toBe(true);

      // Simulated legacy skipped unless explicitly opted in
      const simKelas: KelasHarianData = {
        ...kelasHarian,
        isSimulated: true,
        dataSource: 'simulation_demo',
      };
      const simRes = calculateStudentSubjectGrade({
        kelasHarian: simKelas,
        schoolProfile: profile,
        siswaId: 'siswa_andi_001',
      });
      expect(simRes.finalScore).toBeNull();
      expect(simRes.diagnostics.some((d) => d.code === 'SIMULATED_DATA_SKIPPED')).toBe(true);
      expect(globalThis.localStorage.length).toBe(0);
      expect(normalizeEvidenceScoreToScale100(30, 50)).toBe(60);
    });
  });
});
