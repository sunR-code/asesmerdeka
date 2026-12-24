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
  buildReadOnlyLedgerStudentOverview,
  createEmptyGradeRecapLedger,
  syncLegacyKelasHarianToLedger,
  upsertGradeAssessment,
  upsertGradeRecapRecord,
} from '../gradeRecapLedger';
import {
  analyzeStudentTPMastery,
  createBuktiAsesmenEntry,
  DEFAULT_KKTP_MIN_TUNTAS,
} from '../learningMasteryEngine';
import { createImmutableDefaultTPId } from '../storageIdentity';
import { calculateStudentSubjectGrade } from '../gradeCalculationEngine';
import {
  calculateClassTPAchievements,
  calculateStudentAllTPAchievements,
  calculateStudentTPAchievement,
} from '../tpAchievementEngine';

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
    schoolId: 'sch_rn02_tp',
    instansiDinas: 'Dinas Pendidikan Uji',
    namaSekolah: 'SMPN Uji RN-02 TP',
    alamatSekolah: 'Jl. Pendidikan No. 10',
    jenjang: 'SMP/MTs',
    kelasUtama: '8',
    rombelAktif: 'VIII A',
    daftarRombel: ['VIII A', 'VIII B'],
    mataPelajaranUtama: 'IPA',
    namaGuru: 'Guru IPA, S.Pd.',
    nipGuru: '198901012015012001',
    namaKepalaSekolah: 'Kepala Sekolah, M.Pd.',
    nipKepalaSekolah: '197001011998011001',
    kotaSekolah: 'Yogyakarta',
    semester: '1 (Ganjil)',
    tahunAjaran: '2026/2027',
    tampilkanTandaTangan: true,
    pakaiFormatKopSekolah: true,
    kktpMinTuntas: 72,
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
      id: createImmutableDefaultTPId({ ...base, topicKey: 'sel_jaringan' }),
      kode: 'TP 1',
      elemen: 'Makhluk Hidup',
      materiPokok: 'Sel dan Organel',
      tujuanPembelajaran: 'Mengidentifikasi struktur sel dan fungsinya.',
      arahanRangkuman: 'Struktur sel',
      alokasiJP: 4,
      mingguMulai: 1,
      mingguSelesai: 2,
      kktpMinTuntas: 75,
    },
    {
      id: createImmutableDefaultTPId({ ...base, topicKey: 'sistem_gerak' }),
      kode: 'TP 2',
      elemen: 'Makhluk Hidup',
      materiPokok: 'Sistem Gerak Manusia',
      tujuanPembelajaran: 'Menganalisis mekanisme kerja otot dan sendi.',
      arahanRangkuman: 'Gerak otot & sendi',
      alokasiJP: 4,
      mingguMulai: 3,
      mingguSelesai: 4,
      kktpMinTuntas: 80,
    },
    {
      id: createImmutableDefaultTPId({ ...base, topicKey: 'usaha_energi' }),
      kode: 'TP 3',
      elemen: 'Energi',
      materiPokok: 'Usaha dan Pesawat Sederhana',
      tujuanPembelajaran: 'Menghitung keuntungan mekanis pesawat sederhana.',
      arahanRangkuman: 'Pesawat sederhana',
      alokasiJP: 4,
      mingguMulai: 5,
      mingguSelesai: 6,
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
    tpIds: [],
    defaultMaxScore: 100,
    originType: 'manual_defined',
    createdAt: stamp,
    updatedAt: stamp,
    ...overrides,
  };
}

function makeRecord(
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
    tpIds: [],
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

describe('TASK RN-02 — TP Achievement Engine & KKTP Integration', () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
  });

  // F. Core TP mapping scenarios
  describe('F. Assessment-to-TP Mappings, Independence & Subject-Average Prohibition', () => {
    it('handles 1:1, 1:N multi-TP, and N:1 multiple assessments per TP independently', () => {
      const profile = makeProfile();
      const tpList = makeTPList(profile);
      const [tp1, tp2, tp3] = tpList;
      let ledger = createEmptyGradeRecapLedger(profile);

      // 1:1 on TP 1 (weight 1): 40/50 = 80
      ledger = upsertGradeAssessment(
        ledger,
        makeAssessment('a_tp1_kuis', { tpIds: [tp1.id], defaultMaxScore: 50, weight: 1 })
      ).ledger;
      // 1:N shared across TP 1 and TP 2 (weight 3): 46/50 = 92
      ledger = upsertGradeAssessment(
        ledger,
        makeAssessment('a_multi_tp1_tp2', {
          tpIds: [tp1.id, tp2.id],
          defaultMaxScore: 50,
          weight: 3,
        })
      ).ledger;
      // Another assessment on TP 2 only (weight 1): 60/100 = 60
      ledger = upsertGradeAssessment(
        ledger,
        makeAssessment('a_tp2_praktik', { tpIds: [tp2.id], defaultMaxScore: 100, weight: 1 })
      ).ledger;
      // Assessment on TP 3 only (weight 1): 50/100 = 50
      ledger = upsertGradeAssessment(
        ledger,
        makeAssessment('a_tp3_tugas', { tpIds: [tp3.id], defaultMaxScore: 100, weight: 1 })
      ).ledger;

      ledger = upsertGradeRecapRecord(
        ledger,
        makeRecord(ledger, {
          id: 'r1',
          assessmentId: 'a_tp1_kuis',
          tpIds: [tp1.id],
          rawScore: 40,
          maxScore: 50, // 80
        })
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeRecord(ledger, {
          id: 'r2',
          assessmentId: 'a_multi_tp1_tp2',
          tpIds: [tp1.id, tp2.id],
          rawScore: 46,
          maxScore: 50, // 92
        })
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeRecord(ledger, {
          id: 'r3',
          assessmentId: 'a_tp2_praktik',
          tpIds: [tp2.id],
          rawScore: 60,
          maxScore: 100, // 60
        })
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeRecord(ledger, {
          id: 'r4',
          assessmentId: 'a_tp3_tugas',
          tpIds: [tp3.id],
          rawScore: 50,
          maxScore: 100, // 50
        })
      ).ledger;

      const allTp = calculateStudentAllTPAchievements({
        ledger: deepFreeze(ledger),
        tpList: deepFreeze(tpList),
        schoolProfile: profile,
        siswaId: 'siswa_1',
      });

      // TP 1 (KKTP 75): (80*1 + 92*3) / 4 = 356 / 4 = 89 -> Tercapai!
      const resTp1 = allTp.resultsByTpId[tp1.id];
      expect(resTp1.achievementScore).toBe(89);
      expect(resTp1.masteryStatus).toBe('Tercapai');
      expect(resTp1.achievementClassification).toBe('achieved');
      expect(resTp1.evidenceCount).toBe(2);
      expect(resTp1.kktp.source).toBe('tp');
      expect(resTp1.kktp.threshold).toBe(75);

      // TP 2 (KKTP 80): (92*3 + 60*1) / 4 = 336 / 4 = 84 -> Tercapai!
      const resTp2 = allTp.resultsByTpId[tp2.id];
      expect(resTp2.achievementScore).toBe(84);
      expect(resTp2.masteryStatus).toBe('Tercapai');
      expect(resTp2.kktp.threshold).toBe(80);

      // TP 3 (inherits schoolProfile KKTP 72 since tp3.kktpMinTuntas is undefined): 50 -> Perlu Bimbingan!
      const resTp3 = allTp.resultsByTpId[tp3.id];
      expect(resTp3.achievementScore).toBe(50);
      expect(resTp3.masteryStatus).toBe('Perlu Bimbingan');
      expect(resTp3.achievementClassification).toBe('not_achieved');
      expect(resTp3.kktp.source).toBe('school_profile');
      expect(resTp3.kktp.threshold).toBe(72);

      // Meanwhile Subject Grade counts the multi-TP assessment ONCE:
      // (80*1 + 92*3 + 60*1 + 50*1) / (1+3+1+1) = 466 / 6 = 77.6666... -> 77.67
      const subj = calculateStudentSubjectGrade({
        ledger,
        tpList,
        schoolProfile: profile,
        siswaId: 'siswa_1',
      });
      expect(subj.includedAssessmentCount).toBe(4);
      expect(subj.appliedTotalWeight).toBe(6);
      expect(subj.finalScore).toBe(77.67);
    });

    it('NEVER substitutes missing TP evidence with overall subject grade or STS/SAS sumatif scores', () => {
      const profile = makeProfile();
      const tpList = makeTPList(profile);
      const [tp1, tp2, tp3] = tpList;
      const roster: SiswaItem[] = [
        { id: 'siswa_1', noUrut: 1, nis: '101', nama: 'Sari Dewi', jenisKelamin: 'P' },
      ];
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
            nama: 'Sari Dewi',
            nis: '101',
            nilaiFormatif: {
              [tp1.id]: 92,
              // tp2 and tp3 intentionally NOT graded!
            },
            nilaiSTS: 96,
            nilaiSAS: 95,
            nilaiPraktik: 94,
            nilaiAkhir: 94,
            predikatKKTP: 'Sangat Baik',
            deskripsiRapor: 'Sangat Baik',
          },
        ],
      };

      const subj = calculateStudentSubjectGrade({
        kelasHarian: deepFreeze(kelasHarian),
        tpList: deepFreeze(tpList),
        schoolProfile: profile,
        siswaId: 'siswa_1',
      });
      expect(subj.finalScore).toBeGreaterThan(90);

      // TP 1 has formatif 92 -> achieved via legacy summary fallback
      const r1 = calculateStudentTPAchievement({
        kelasHarian,
        tpList,
        schoolProfile: profile,
        siswaId: 'siswa_1',
        tp: tp1,
      });
      expect(r1.achievementScore).toBe(92);
      expect(r1.masteryStatus).toBe('Tercapai');
      expect(r1.usedLegacySummaryFallback).toBe(true);

      // TP 2 & TP 3 MUST remain null / Belum Dinilai / no_evidence — NEVER 94 or STS/SAS!
      for (const ungradedTp of [tp2, tp3]) {
        const res = calculateStudentTPAchievement({
          kelasHarian,
          tpList,
          schoolProfile: profile,
          siswaId: 'siswa_1',
          tpId: ungradedTp.id,
        });
        expect(res.achievementScore).toBeNull();
        expect(res.masteryStatus).toBe('Belum Dinilai');
        expect(res.predikatKKTP).toBe('Belum Dinilai');
        expect(res.achievementClassification).toBe('insufficient_evidence');
        expect(res.completeness).toBe('no_evidence');
        expect(res.diagnostics.some((d) => d.code === 'MISSING_TP_EVIDENCE')).toBe(true);
      }
    });

    it('enforces detailed evidence precedence over legacy summary per TP without double-counting', () => {
      const profile = makeProfile();
      const tpList = makeTPList(profile);
      const [tp1, tp2] = tpList;
      const roster: SiswaItem[] = [
        { id: 'siswa_1', noUrut: 1, nis: '101', nama: 'Sari Dewi', jenisKelamin: 'P' },
      ];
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
            nama: 'Sari Dewi',
            nis: '101',
            nilaiFormatif: {
              [tp1.id]: 60, // Coexists with detailed evidences 70 & 90 for TP 1!
              [tp2.id]: 78, // Fallback only for TP 2!
            },
            nilaiSTS: null,
            nilaiSAS: null,
            nilaiAkhir: 69,
            predikatKKTP: 'Perlu Bimbingan',
            deskripsiRapor: 'Perlu bimbingan',
            buktiAsesmenSubTP: [
              createBuktiAsesmenEntry({
                id: 'ev_1',
                tp: { id: tp1.id, kode: tp1.kode },
                jenisBukti: 'tes',
                sumberBukti: 'asesmen',
                skor: 14,
                skalaSkor: 20, // 70%
                indikatorYangDiamati: 'Kuis Sel',
                tanggal: '2026-09-10',
              }),
              createBuktiAsesmenEntry({
                id: 'ev_2',
                tp: { id: tp1.id, kode: tp1.kode },
                jenisBukti: 'lkpd',
                sumberBukti: 'lkpd',
                skor: 45,
                skalaSkor: 50, // 90%
                indikatorYangDiamati: 'LKPD Sel',
                tanggal: '2026-09-12',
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
      const overview = buildReadOnlyLedgerStudentOverview(
        ledger,
        'siswa_1',
        kelasHarian.daftarNilai[0]
      );

      // TP 1: uses (70 + 90)/2 = 80 and excludes legacy_summary 60!
      const tp1Res = calculateStudentTPAchievement({
        ledger,
        studentOverview: deepFreeze(overview),
        tpList,
        schoolProfile: profile,
        siswaId: 'siswa_1',
        tpId: tp1.id,
      });
      expect(tp1Res.achievementScore).toBe(80);
      expect(tp1Res.masteryStatus).toBe('Tercapai');
      expect(tp1Res.usedLegacySummaryFallback).toBe(false);
      expect(tp1Res.evidenceCount).toBe(2);
      expect(tp1Res.excludedEvidenceCount).toBe(1);
      expect(tp1Res.excludedEvidence[0].inclusionStatus).toBe(
        'excluded_duplicate_legacy_summary'
      );
      expect(tp1Res.diagnostics.some((d) => d.code === 'DUPLICATE_EVIDENCE_EXCLUDED')).toBe(true);

      // TP 2 (KKTP 80): uses fallback legacy_summary 78 -> Perlu Bimbingan!
      const tp2Res = calculateStudentTPAchievement({
        ledger,
        studentOverview: overview,
        tpList,
        schoolProfile: profile,
        siswaId: 'siswa_1',
        tpId: tp2.id,
      });
      expect(tp2Res.achievementScore).toBe(78);
      expect(tp2Res.masteryStatus).toBe('Perlu Bimbingan');
      expect(tp2Res.achievementClassification).toBe('not_achieved');
      expect(tp2Res.usedLegacySummaryFallback).toBe(true);
      expect(tp2Res.diagnostics.some((d) => d.code === 'LEGACY_SUMMARY_FALLBACK')).toBe(true);

      // Explicit assessmentWeightOverrides on legacy_projected TP 1 evidence (tes = 70 w=3, lkpd = 90 w=1)
      const tesAssessId = tp1Res.selectedEvidence.find((e) => e.normalizedScore === 70)!.assessmentId;
      const weightedTp1Res = calculateStudentTPAchievement({
        ledger,
        tpList,
        schoolProfile: profile,
        siswaId: 'siswa_1',
        tpId: tp1.id,
        policy: { assessmentWeightOverrides: { [tesAssessId]: 3 } },
      });
      // (70 * 3 + 90 * 1) / (3 + 1) = 300 / 4 = 75 (Tercapai at KKTP 75!)
      expect(weightedTp1Res.weightingMode).toBe('mixed_with_default_fallback');
      expect(weightedTp1Res.achievementScore).toBe(75);
      expect(weightedTp1Res.masteryStatus).toBe('Tercapai');
      expect(weightedTp1Res.diagnostics.some((d) => d.code === 'DEFAULT_WEIGHT_APPLIED')).toBe(true);
    });

    it('isolates reassessment to target TP only and handles invalid latest reassessment without erasing prior result', () => {
      const profile = makeProfile();
      const tpList = makeTPList(profile);
      const [tp1, tp2] = tpList;
      let ledger = createEmptyGradeRecapLedger(profile);

      ledger = upsertGradeAssessment(
        ledger,
        makeAssessment('a1', { tpIds: [tp1.id], weight: 1 })
      ).ledger;
      ledger = upsertGradeAssessment(
        ledger,
        makeAssessment('a2', { tpIds: [tp2.id], weight: 1 })
      ).ledger;

      ledger = upsertGradeRecapRecord(
        ledger,
        makeRecord(ledger, {
          id: 'r1_init',
          assessmentId: 'a1',
          tpIds: [tp1.id],
          attemptId: 'att_1',
          attemptRole: 'initial',
          attemptNumber: 1,
          rawScore: 60, // Below KKTP 75
        })
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeRecord(ledger, {
          id: 'r1_re_valid',
          assessmentId: 'a1',
          tpIds: [tp1.id],
          attemptId: 'att_2',
          attemptRole: 'reassessment',
          attemptNumber: 2,
          originalRecordId: 'r1_init',
          rawScore: 86, // Achieves KKTP 75!
        })
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeRecord(ledger, {
          id: 'r2_init',
          assessmentId: 'a2',
          tpIds: [tp2.id],
          rawScore: 65, // Below KKTP 80, must stay 65!
        })
      ).ledger;

      // Add an invalid attempt #3 on TP 1 directly in raw ledger
      const withInvalidLatest: GradeRecapLedgerV2 = {
        ...ledger,
        records: [
          ...ledger.records,
          makeRecord(ledger, {
            id: 'r1_re_bad',
            assessmentId: 'a1',
            tpIds: [tp1.id],
            attemptId: 'att_3',
            attemptRole: 'reassessment',
            attemptNumber: 3,
            originalRecordId: 'r1_init',
            rawScore: 140, // Invalid!
            maxScore: 100,
          }),
        ],
      };

      const resTp1 = calculateStudentTPAchievement({
        ledger: withInvalidLatest,
        tpList,
        schoolProfile: profile,
        siswaId: 'siswa_1',
        tp: tp1,
      });
      const resTp2 = calculateStudentTPAchievement({
        ledger: withInvalidLatest,
        tpList,
        schoolProfile: profile,
        siswaId: 'siswa_1',
        tp: tp2,
      });

      expect(resTp1.achievementScore).toBe(86);
      expect(resTp1.masteryStatus).toBe('Tercapai');
      expect(resTp1.selectedEvidence[0].originalRecord?.rawScore).toBe(60);
      expect(resTp1.selectedEvidence[0].reassessmentRecords.map((r) => r.id)).toEqual([
        'r1_re_valid',
        'r1_re_bad',
      ]);
      expect(
        resTp1.selectedEvidence[0].reassessmentResolution.fallbackUsedAfterInvalidReassessment
      ).toBe(true);
      expect(resTp1.diagnostics.some((d) => d.code === 'REASSESSMENT_SELECTED')).toBe(true);
      expect(resTp1.diagnostics.some((d) => d.code === 'INVALID_SCORE')).toBe(true);

      // TP 2 completely unaffected!
      expect(resTp2.achievementScore).toBe(65);
      expect(resTp2.masteryStatus).toBe('Perlu Bimbingan');
      expect(resTp2.diagnostics.some((d) => d.code === 'REASSESSMENT_SELECTED')).toBe(false);
    });

    it('distinguishes explicit zero score, insufficient evidence (absent/not_assessed), all-exempt, and default KKTP hierarchy', () => {
      const profileNoKktp = makeProfile({ kktpMinTuntas: undefined });
      const tpDefault: CustomTPItem = {
        id: 'tp_default_kktp',
        kode: 'TP X',
        elemen: 'Materi',
        materiPokok: 'Dasar',
        tujuanPembelajaran: 'Memahami konsep dasar.',
        arahanRangkuman: 'Dasar',
        alokasiJP: 2,
        mingguMulai: 1,
        mingguSelesai: 1,
      };
      const tpWithKktp: CustomTPItem = { ...tpDefault, id: 'tp_policy_override', kode: 'TP Y' };

      let ledger = createEmptyGradeRecapLedger(profileNoKktp);
      ledger = upsertGradeAssessment(
        ledger,
        makeAssessment('a_zero', { tpIds: [tpDefault.id] })
      ).ledger;
      ledger = upsertGradeAssessment(
        ledger,
        makeAssessment('a_exact_kktp', { tpIds: [tpWithKktp.id], defaultMaxScore: 4 })
      ).ledger;
      ledger = upsertGradeAssessment(
        ledger,
        makeAssessment('a_exempt', { tpIds: ['tp_exempt'] })
      ).ledger;
      ledger = upsertGradeAssessment(
        ledger,
        makeAssessment('a_absent', { tpIds: ['tp_absent'] })
      ).ledger;

      ledger = upsertGradeRecapRecord(
        ledger,
        makeRecord(ledger, {
          id: 'r_zero',
          assessmentId: 'a_zero',
          tpIds: [tpDefault.id],
          scoreStatus: 'scored',
          rawScore: 0,
        })
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeRecord(ledger, {
          id: 'r_exact',
          assessmentId: 'a_exact_kktp',
          tpIds: [tpWithKktp.id],
          scoreStatus: 'scored',
          rawScore: 3, // 3/4 = 75 exact
          maxScore: 4,
        })
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeRecord(ledger, {
          id: 'r_exempt',
          assessmentId: 'a_exempt',
          tpIds: ['tp_exempt'],
          scoreStatus: 'exempt',
          rawScore: null,
        })
      ).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeRecord(ledger, {
          id: 'r_absent',
          assessmentId: 'a_absent',
          tpIds: ['tp_absent'],
          scoreStatus: 'absent',
          rawScore: null,
        })
      ).ledger;

      const tpMasterList = [
        tpDefault,
        tpWithKktp,
        { ...tpDefault, id: 'tp_exempt', kode: 'TP E' },
        { ...tpDefault, id: 'tp_absent', kode: 'TP A' },
      ];

      // Zero score -> complete / Perlu Bimbingan (NOT insufficient_evidence) + default KKTP 71
      const zeroRes = calculateStudentTPAchievement({
        ledger,
        tpList: tpMasterList,
        schoolProfile: profileNoKktp,
        siswaId: 'siswa_1',
        tpId: tpDefault.id,
      });
      expect(zeroRes.achievementScore).toBe(0);
      expect(zeroRes.masteryStatus).toBe('Perlu Bimbingan');
      expect(zeroRes.achievementClassification).toBe('not_achieved');
      expect(zeroRes.completeness).toBe('complete');
      expect(zeroRes.kktp.threshold).toBe(DEFAULT_KKTP_MIN_TUNTAS);
      expect(zeroRes.kktp.source).toBe('default');

      // Policy KKTP 75 threshold exact hit (75 >= 75 -> Tercapai)
      const exactRes = calculateStudentTPAchievement({
        ledger,
        tpList: tpMasterList,
        bobotPolicy: { kktpMinTuntas: 75 },
        schoolProfile: profileNoKktp,
        siswaId: 'siswa_1',
        tpId: tpWithKktp.id,
      });
      expect(exactRes.achievementScore).toBe(75);
      expect(exactRes.masteryStatus).toBe('Tercapai');
      expect(exactRes.kktp.source).toBe('class_policy');
      expect(exactRes.kktp.bands.minTuntas).toBe(75);

      // All-exempt TP
      const exemptRes = calculateStudentTPAchievement({
        ledger,
        tpList: tpMasterList,
        schoolProfile: profileNoKktp,
        siswaId: 'siswa_1',
        tpId: 'tp_exempt',
      });
      expect(exemptRes.achievementScore).toBeNull();
      expect(exemptRes.achievementClassification).toBe('exempt');
      expect(exemptRes.completeness).toBe('exempt_only');
      expect(exemptRes.diagnostics.some((d) => d.code === 'ASSESSMENT_EXEMPT')).toBe(true);

      // Absent-only TP -> insufficient_evidence
      const absentRes = calculateStudentTPAchievement({
        ledger,
        tpList: tpMasterList,
        schoolProfile: profileNoKktp,
        siswaId: 'siswa_1',
        tpId: 'tp_absent',
      });
      expect(absentRes.achievementScore).toBeNull();
      expect(absentRes.masteryStatus).toBe('Belum Dinilai');
      expect(absentRes.achievementClassification).toBe('insufficient_evidence');
      expect(absentRes.completeness).toBe('insufficient_evidence');
      expect(absentRes.diagnostics.some((d) => d.code === 'ASSESSMENT_ABSENT')).toBe(true);
      expect(absentRes.diagnostics.some((d) => d.code === 'MISSING_TP_EVIDENCE')).toBe(true);
    });

    it('rejects invalid TP relationships (unknown TP, mismatched assessment TP, and cross-TP reassessment link)', () => {
      const profile = makeProfile();
      const tpList = makeTPList(profile);
      const [tp1, tp2] = tpList;
      let ledger = createEmptyGradeRecapLedger(profile);

      // 0. Blank/empty TP ID rejected
      const emptyTpRes = calculateStudentTPAchievement({
        ledger,
        tpList,
        schoolProfile: profile,
        siswaId: 'siswa_1',
        tpId: '   ',
      });
      expect(emptyTpRes.achievementScore).toBeNull();
      expect(emptyTpRes.completeness).toBe('invalid_data');
      expect(emptyTpRes.diagnostics.some((d) => d.code === 'INVALID_TP_RELATIONSHIP')).toBe(true);

      // 1. Unknown TP query
      const unknownRes = calculateStudentTPAchievement({
        ledger,
        tpList,
        schoolProfile: profile,
        siswaId: 'siswa_1',
        tpId: 'tp_nonexistent',
      });
      expect(unknownRes.achievementScore).toBeNull();
      expect(unknownRes.completeness).toBe('invalid_data');
      expect(unknownRes.diagnostics.some((d) => d.code === 'INVALID_TP_RELATIONSHIP')).toBe(true);

      // 2. Assessment mapped to TP 1 while record claims TP 2
      ledger = upsertGradeAssessment(ledger, makeAssessment('a1', { tpIds: [tp1.id] })).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        makeRecord(ledger, { id: 'r_mismatch', assessmentId: 'a1', tpIds: [tp2.id], rawScore: 90 })
      ).ledger;
      const mismatchTp1 = calculateStudentTPAchievement({
        ledger,
        tpList,
        schoolProfile: profile,
        siswaId: 'siswa_1',
        tpId: tp1.id,
      });
      expect(mismatchTp1.achievementScore).toBeNull();
      expect(mismatchTp1.completeness).toBe('invalid_data');
      expect(mismatchTp1.diagnostics.some((d) => d.code === 'INVALID_TP_RELATIONSHIP')).toBe(true);

      // 3. Cross-TP reassessment link: TP 1 reassessment pointing originalRecordId to TP 2 record!
      let ledgerCross = createEmptyGradeRecapLedger(profile);
      ledgerCross = upsertGradeAssessment(
        ledgerCross,
        makeAssessment('a_tp1', { tpIds: [tp1.id] })
      ).ledger;
      ledgerCross = upsertGradeAssessment(
        ledgerCross,
        makeAssessment('a_tp2', { tpIds: [tp2.id] })
      ).ledger;
      ledgerCross = upsertGradeRecapRecord(
        ledgerCross,
        makeRecord(ledgerCross, { id: 'r_tp1', assessmentId: 'a_tp1', tpIds: [tp1.id], rawScore: 60 })
      ).ledger;
      ledgerCross = upsertGradeRecapRecord(
        ledgerCross,
        makeRecord(ledgerCross, { id: 'r_tp2', assessmentId: 'a_tp2', tpIds: [tp2.id], rawScore: 72 })
      ).ledger;
      ledgerCross = upsertGradeRecapRecord(
        ledgerCross,
        makeRecord(ledgerCross, {
          id: 'r_bad_cross',
          assessmentId: 'a_tp1',
          tpIds: [tp1.id],
          attemptId: 'att_re',
          attemptRole: 'reassessment',
          attemptNumber: 2,
          originalRecordId: 'r_tp2', // WRONG TP!
          rawScore: 95,
        })
      ).ledger;

      const crossResTp1 = calculateStudentTPAchievement({
        ledger: ledgerCross,
        tpList,
        schoolProfile: profile,
        siswaId: 'siswa_1',
        tpId: tp1.id,
      });
      const crossResTp2 = calculateStudentTPAchievement({
        ledger: ledgerCross,
        tpList,
        schoolProfile: profile,
        siswaId: 'siswa_1',
        tpId: tp2.id,
      });
      expect(crossResTp1.achievementScore).toBeNull();
      expect(crossResTp1.completeness).toBe('invalid_data');
      expect(crossResTp1.diagnostics.some((d) => d.code === 'INVALID_TP_RELATIONSHIP')).toBe(true);
      // TP 2 must NOT be replaced or corrupted by TP 1's bad reassessment!
      expect(crossResTp2.achievementScore).toBe(72);
    });

    it('runs batch calculateClassTPAchievements deterministically while preserving legacy analyzeStudentTPMastery initial semantics', () => {
      const profile = makeProfile();
      const tpList = makeTPList(profile);
      const [tp1, tp2] = tpList;
      const roster: SiswaItem[] = [
        { id: 'stu_a', noUrut: 1, nis: '101', nama: 'Budi Pratama', jenisKelamin: 'L' },
        { id: 'stu_b', noUrut: 2, nis: '102', nama: 'Budi Pratama', jenisKelamin: 'L' },
      ];
      const nilaiItems: NilaiSiswaItem[] = [
        {
          siswaId: 'stu_a',
          nama: 'Budi Pratama',
          nis: '101',
          nilaiFormatif: {},
          nilaiSTS: null,
          nilaiSAS: null,
          nilaiAkhir: null,
          predikatKKTP: 'Belum Dinilai',
          deskripsiRapor: '',
          buktiAsesmenSubTP: [
            createBuktiAsesmenEntry({
              id: 'ev_a1',
              tp: { id: tp1.id, kode: tp1.kode },
              jenisBukti: 'tes',
              sumberBukti: 'asesmen',
              peranBukti: 'awal',
              skor: 60,
              skalaSkor: 100,
              indikatorYangDiamati: 'Tes awal',
              tanggal: '2026-09-10',
            }),
            createBuktiAsesmenEntry({
              id: 'ev_a1_re',
              tp: { id: tp1.id, kode: tp1.kode },
              jenisBukti: 'tes',
              sumberBukti: 'asesmen',
              peranBukti: 'reassessment',
              originalEvidenceId: 'ev_a1',
              skor: 88,
              skalaSkor: 100,
              indikatorYangDiamati: 'Remedial tes',
              tanggal: '2026-09-15',
            }),
          ],
        },
        {
          siswaId: 'stu_b',
          nama: 'Budi Pratama',
          nis: '102',
          nilaiFormatif: { [tp2.id]: 82 },
          nilaiSTS: null,
          nilaiSAS: null,
          nilaiAkhir: 82,
          predikatKKTP: 'Baik',
          deskripsiRapor: 'Baik',
        },
      ];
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
        daftarNilai: nilaiItems,
      };

      const frozenKelas = deepFreeze(kelasHarian);
      const frozenTPs = deepFreeze(tpList);

      const batch1 = calculateClassTPAchievements({
        kelasHarian: frozenKelas,
        tpList: frozenTPs,
        schoolProfile: profile,
      });
      const batch2 = calculateClassTPAchievements({
        kelasHarian: frozenKelas,
        tpList: frozenTPs,
        schoolProfile: profile,
      });

      expect(batch1).toEqual(batch2);
      // stu_a TP1 effective achievement selects reassessment 88 (Tercapai)
      expect(batch1.studentResultsByStudentId['stu_a'].resultsByTpId[tp1.id].achievementScore).toBe(88);
      expect(batch1.studentResultsByStudentId['stu_a'].resultsByTpId[tp1.id].masteryStatus).toBe('Tercapai');
      expect(batch1.studentResultsByStudentId['stu_a'].resultsByTpId[tp2.id].achievementScore).toBeNull();

      // stu_b TP1 missing, TP2 = 82 (Tercapai at KKTP 80)
      expect(batch1.studentResultsByStudentId['stu_b'].resultsByTpId[tp1.id].achievementScore).toBeNull();
      expect(batch1.studentResultsByStudentId['stu_b'].resultsByTpId[tp2.id].achievementScore).toBe(82);
      expect(batch1.studentResultsByStudentId['stu_b'].resultsByTpId[tp2.id].masteryStatus).toBe('Tercapai');

      // Legacy analyzeStudentTPMastery continues to reflect initial-only semantics (60 / Perlu Bimbingan)!
      const legacyMasteryStuA = analyzeStudentTPMastery(nilaiItems[0], tp1, { schoolProfile: profile });
      expect(legacyMasteryStuA.effectiveScore100).toBe(60);
      expect(legacyMasteryStuA.status).toBe('Perlu Bimbingan');

      // Context mismatch protection on TP achievement too
      const wrongCtx = calculateStudentTPAchievement({
        kelasHarian: frozenKelas,
        tpList: frozenTPs,
        schoolProfile: profile,
        expectedContext: { rombel: 'VIII B' },
        siswaId: 'stu_a',
        tpId: tp1.id,
      });
      expect(wrongCtx.completeness).toBe('invalid_context');
      expect(wrongCtx.achievementScore).toBeNull();
      expect(globalThis.localStorage.length).toBe(0);
    });
  });
});
