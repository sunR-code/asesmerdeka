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
import type { BuktiAsesmenSubTP, KelasHarianData, NilaiSiswaItem, SiswaItem } from '../../types/kelasHarian';
import type { GradeAssessmentDefinition, GradeRecapRecord } from '../../types/gradeRecapLedger';
import { createImmutableDefaultTPId, buildGradeRecapLedgerStorageKey } from '../storageIdentity';
import { createBuktiAsesmenEntry } from '../learningMasteryEngine';
import {
  recordNonDestructiveReassessment,
  upsertStudentRemedialPlan,
} from '../remedialTrackingEngine';
import {
  buildAutoRecordId,
  buildReadOnlyLedgerStudentOverview,
  createEmptyGradeRecapLedger,
  syncLegacyKelasHarianToLedger,
  upsertGradeAssessment,
  upsertGradeRecapRecord,
} from '../gradeRecapLedger';
import { analyzeWorkspaceConflict } from '../cloudSyncManager';

function makeProfile(overrides: Partial<SchoolProfile> = {}): SchoolProfile {
  return {
    schoolId: 'sch_rn01b_fix',
    instansiDinas: 'Dinas Pendidikan Uji',
    namaSekolah: 'SMPN Uji RN-01B-FIX',
    alamatSekolah: 'Jl. Merdeka No. 1',
    jenjang: 'SMP/MTs',
    kelasUtama: '8',
    rombelAktif: 'VIII A',
    daftarRombel: ['VIII A'],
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
    ...overrides,
  };
}

function makeTPList(): CustomTPItem[] {
  return [
    {
      id: createImmutableDefaultTPId({
        schoolId: 'sch_rn01b_fix',
        tahunAjaran: '2026/2027',
        jenjangFase: 'Fase D (Kelas 7-9 SMP)',
        kelas: '8',
        semester: '1 (Ganjil)',
        mataPelajaran: 'Matematika',
        topicKey: 'aljabar',
      }),
      kode: 'TP 1',
      materiPokok: 'Aljabar',
      tujuanPembelajaran: 'Memahami operasi bentuk aljabar.',
      kktpMinTuntas: 75,
      semester: '1 (Ganjil)',
    },
    {
      id: createImmutableDefaultTPId({
        schoolId: 'sch_rn01b_fix',
        tahunAjaran: '2026/2027',
        jenjangFase: 'Fase D (Kelas 7-9 SMP)',
        kelas: '8',
        semester: '1 (Ganjil)',
        mataPelajaran: 'Matematika',
        topicKey: 'geometri',
      }),
      kode: 'TP 2',
      materiPokok: 'Geometri',
      tujuanPembelajaran: 'Menentukan luas bangun datar.',
      kktpMinTuntas: 75,
      semester: '1 (Ganjil)',
    },
  ];
}

function makeRoster(): { active: SiswaItem[]; archived: SiswaItem[] } {
  return {
    active: [
      {
        id: 'siswa_ani',
        noUrut: 1,
        nis: '2401',
        nisn: '0011223301',
        nama: 'Ani Lestari',
        jenisKelamin: 'P',
        statusAktif: 'aktif',
      },
      {
        id: 'siswa_budi',
        noUrut: 2,
        nis: '2402',
        nisn: '0011223302',
        nama: 'Budi Santoso',
        jenisKelamin: 'L',
        statusAktif: 'aktif',
      },
    ],
    archived: [
      {
        id: 'siswa_citra_arsip',
        noUrut: 3,
        nis: '2403',
        nisn: '0011223303',
        nama: 'Citra (Pindah)',
        jenisKelamin: 'P',
        statusAktif: 'pindah',
      },
    ],
  };
}

function makeBaseKelasHarian(
  tpList: CustomTPItem[],
  evidencesAni: BuktiAsesmenSubTP[] = []
): KelasHarianData {
  const { active, archived } = makeRoster();
  return {
    rombel: 'VIII A',
    mataPelajaran: 'Matematika',
    semester: '1 (Ganjil)',
    tahunAjaran: '2026/2027',
    isSimulated: false,
    dataSource: 'user_imported',
    verifiedActualAt: '2026-11-25T09:00:00.000Z',
    daftarSiswa: active,
    archivedSiswa: archived,
    daftarPresensi: [],
    daftarJurnal: [],
    daftarNilai: [
      {
        siswaId: 'siswa_ani',
        nama: 'Ani Lestari',
        nis: '2401',
        nisn: '0011223301',
        nilaiFormatif: {
          [tpList[0].id!]: 68,
          [tpList[1].id!]: 85,
        },
        nilaiSTS: 80,
        nilaiSAS: 84,
        nilaiPraktik: null,
        nilaiAkhir: 79,
        predikatKKTP: 'Baik',
        statusNilai: 'lengkap',
        statusRapor: 'draf',
        deskripsiRapor: 'Baik',
        buktiAsesmenSubTP: evidencesAni,
      },
      {
        siswaId: 'siswa_budi',
        nama: 'Budi Santoso',
        nis: '2402',
        nisn: '0011223302',
        nilaiFormatif: {
          [tpList[0].id!]: 82,
        },
        nilaiSTS: 78,
        nilaiSAS: null,
        nilaiPraktik: null,
        nilaiAkhir: 80,
        predikatKKTP: 'Baik',
        statusNilai: 'sebagian',
        statusRapor: 'belum_lengkap',
        deskripsiRapor: '',
        buktiAsesmenSubTP: [],
      },
    ],
  };
}

describe('TASK RN-01B-FIX — Grade Ledger Integrity, Reconciliation & Cloud Sync Corrections', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  // =========================================================================
  // FIX 1 — REASSESSMENT ORIGINAL RECORD LINKAGE & MODULE ALIGNMENT
  // =========================================================================
  describe('Fix 1 — Reassessment Original Record Linkage & Module Classification', () => {
    it('resolves originalRecordId === originalRecord.id across same and different assessments, handles multiple reassessments, detects missing original, and does not fabricate scores from remedial plans', () => {
      const profile = makeProfile();
      const tpList = makeTPList();

      const origEvSame: BuktiAsesmenSubTP = createBuktiAsesmenEntry({
        id: 'ev_orig_tes_tp1',
        tp: tpList[0],
        jenisBukti: 'tes',
        sumberBukti: 'asesmen',
        tanggal: '2026-11-20',
        skor: 68,
        skalaSkor: 100,
        kktpMinTuntas: 75,
        indikatorYangDiamati: 'Tes tulis awal TP 1',
      });

      const baseKH = makeBaseKelasHarian(tpList, [origEvSame]);

      // Tambahkan rencana remedial TANPA skor -> tidak boleh menciptakan skor otomatis palsu
      const planRes = upsertStudentRemedialPlan({
        kelasHarian: baseKH,
        schoolProfile: profile,
        tp: tpList[0],
        siswaId: 'siswa_ani',
        jenisIntervensi: 'pendekatan_ulang',
        tanggalIntervensi: '2026-11-21',
        rencanaKegiatan: 'Bimbingan ulang aljabar',
      });

      const emptyLedger = createEmptyGradeRecapLedger(profile, '2026-11-25T10:00:00.000Z');
      const syncPlanOnly = syncLegacyKelasHarianToLedger(emptyLedger, planRes.kelasHarian, tpList, {
        nowIso: '2026-11-25T10:00:00.000Z',
      });
      // Hanya 3 formatif + 3 sumatif + 1 bukti awal = 7; ZERO catatan buatan dari riwayatRemedial
      expect(syncPlanOnly.ledger.records).toHaveLength(7);
      expect(
        syncPlanOnly.ledger.records.some((r) => r.sourceRef.module === 'kelas_harian_remedial')
      ).toBe(false);

      // Reassessment #1 dengan jenisBukti BERBEDA ('proyek' vs 'tes' -> reproduksi tepat skenario QA!)
      const reassessCrossRes = recordNonDestructiveReassessment({
        kelasHarian: planRes.kelasHarian,
        schoolProfile: profile,
        tp: tpList[0],
        siswaId: 'siswa_ani',
        remedialId: planRes.remedialId,
        reassessmentEvidenceId: 'ev_reassess_proyek_1',
        jenisBukti: 'proyek',
        tanggal: '2026-11-22',
        skor: 90,
        skalaSkor: 100,
        indikatorYangDiamati: 'Proyek remedial aljabar',
      });

      // Reassessment #2 dengan jenisBukti SAMA ('tes' -> 'tes') menunjuk original yang sama
      const reassessSameRes = recordNonDestructiveReassessment({
        kelasHarian: reassessCrossRes.kelasHarian,
        schoolProfile: profile,
        tp: tpList[0],
        siswaId: 'siswa_ani',
        remedialId: planRes.remedialId,
        reassessmentEvidenceId: 'ev_reassess_tes_2',
        jenisBukti: 'tes',
        tanggal: '2026-11-24',
        skor: 85,
        skalaSkor: 100,
        indikatorYangDiamati: 'Tes ulang aljabar',
      });

      const synced = syncLegacyKelasHarianToLedger(
        emptyLedger,
        reassessSameRes.kelasHarian,
        tpList,
        { nowIso: '2026-11-25T10:05:00.000Z' }
      );
      expect(synced.hasValidationErrors).toBe(false);

      const originalRecord = synced.ledger.records.find((r) => r.evidenceId === 'ev_orig_tes_tp1')!;
      const crossReassessRecord = synced.ledger.records.find(
        (r) => r.evidenceId === 'ev_reassess_proyek_1'
      )!;
      const sameReassessRecord = synced.ledger.records.find(
        (r) => r.evidenceId === 'ev_reassess_tes_2'
      )!;

      // Bukti awal mempertahankan modul kelas_harian_bukti; kedua reassessment memakai kelas_harian_remedial
      expect(originalRecord.sourceRef.module).toBe('kelas_harian_bukti');
      expect(crossReassessRecord.sourceRef.module).toBe('kelas_harian_remedial');
      expect(sameReassessRecord.sourceRef.module).toBe('kelas_harian_remedial');

      // Kunci QA: originalRecordId harus persis sama dengan originalRecord.id meski berbeda jenis asesmen!
      expect(crossReassessRecord.originalRecordId).toBe(originalRecord.id);
      expect(sameReassessRecord.originalRecordId).toBe(originalRecord.id);
      expect(
        synced.ledger.records.some((r) => r.id === crossReassessRecord.originalRecordId)
      ).toBe(true);

      // Bila bukti asal tidak ditemukan, originalRecordId tidak boleh dipalsukan & warning dikeluarkan
      const missingOrigEv: BuktiAsesmenSubTP = createBuktiAsesmenEntry({
        id: 'ev_reassess_orphan',
        tp: tpList[0],
        jenisBukti: 'proyek',
        sumberBukti: 'asesmen',
        peranBukti: 'reassessment',
        originalEvidenceId: 'ev_tidak_ada_404',
        tanggal: '2026-11-25',
        skor: 88,
        skalaSkor: 100,
        kktpMinTuntas: 75,
        indikatorYangDiamati: 'Reassessment tanpa induk',
      });
      const khOrphan = makeBaseKelasHarian(tpList, [missingOrigEv]);
      const orphanSync = syncLegacyKelasHarianToLedger(emptyLedger, khOrphan, tpList);
      const orphanRec = orphanSync.ledger.records.find((r) => r.evidenceId === 'ev_reassess_orphan')!;
      expect(orphanRec).toBeDefined();
      expect(orphanRec.originalRecordId).toBeUndefined();
      expect(
        orphanSync.warnings.some((w) => w.code === 'MISSING_ORIGINAL_EVIDENCE_LINK')
      ).toBe(true);
    });
  });

  // =========================================================================
  // FIX 2 — STRICT LEGACY SCORE & STUDENT VALIDATION
  // =========================================================================
  describe('Fix 2 — Strict Legacy Score, Scale & Roster Validation (Zero Clamping)', () => {
    it('reproduces QA ghost/corrupt data rejection without clamping, preserves archived students and custom scales, and leaves pre-existing valid records intact', () => {
      const profile = makeProfile();
      const tpList = makeTPList();
      const emptyLedger = createEmptyGradeRecapLedger(profile, '2026-11-25T10:00:00.000Z');

      // Sertakan siswa arsip sah + bukti skala khusus 17/20 pada Ani
      const customScaleEv = createBuktiAsesmenEntry({
        id: 'ev_lkpd_scale20',
        tp: tpList[1],
        jenisBukti: 'lkpd',
        sumberBukti: 'lkpd',
        tanggal: '2026-11-21',
        skor: 17,
        skalaSkor: 20,
        kktpMinTuntas: 75,
        indikatorYangDiamati: 'LKPD Geometri skala 20',
      });
      const validKH = makeBaseKelasHarian(tpList, [customScaleEv]);
      validKH.daftarNilai.push({
        siswaId: 'siswa_citra_arsip',
        nama: 'Citra (Pindah)',
        nis: '2403',
        nisn: '0011223303',
        nilaiFormatif: { [tpList[0].id!]: 76 },
        nilaiSTS: 81,
        nilaiSAS: null,
        nilaiPraktik: null,
        nilaiAkhir: 79,
        predikatKKTP: 'Baik',
        statusNilai: 'sebagian',
        statusRapor: 'belum_lengkap',
        deskripsiRapor: '',
      });

      const baselineSync = syncLegacyKelasHarianToLedger(emptyLedger, validKH, tpList, {
        nowIso: '2026-11-25T10:00:00.000Z',
      });
      expect(baselineSync.hasValidationErrors).toBe(false);
      // Siswa arsip & skala custom 17/20 wajib bertahan utuh
      expect(
        baselineSync.ledger.records.some((r) => r.siswaId === 'siswa_citra_arsip' && r.rawScore === 76)
      ).toBe(true);
      const lkpdRec = baselineSync.ledger.records.find((r) => r.evidenceId === 'ev_lkpd_scale20')!;
      expect(lkpdRec.rawScore).toBe(17);
      expect(lkpdRec.maxScore).toBe(20);

      // Skenario korup: siswa hantu, skor negatif, melebihi maks, skala 0, bukti ID kosong, TP kosong/palsu, plus Ani sementara punya formatif -25!
      const corruptKH: KelasHarianData = structuredClone(validKH);
      corruptKH.daftarNilai[0].nilaiFormatif[tpList[0].id!] = -25; // Ani sebelumnya 68 -> kini korup sementara
      corruptKH.daftarNilai[0].nilaiSTS = 145; // Ani sebelumnya 80 -> kini korup > 100
      corruptKH.daftarNilai[0].buktiAsesmenSubTP!.push(
        {
          id: '',
          tpId: tpList[0].id!,
          jenisBukti: 'tes',
          tanggal: '2026-11-25',
          sumberBukti: 'asesmen',
          skor: 50,
          skalaSkor: 100,
          indikatorYangDiamati: 'Tanpa ID bukti',
        },
        {
          id: 'ev_bad_tp_empty',
          tpId: '',
          tpKode: '',
          jenisBukti: 'tes',
          tanggal: '2026-11-25',
          sumberBukti: 'asesmen',
          skor: 50,
          skalaSkor: 100,
          indikatorYangDiamati: 'TP kosong',
        },
        {
          id: 'ev_bad_tp_unknown',
          tpId: 'tp_hantu_999',
          jenisBukti: 'tes',
          tanggal: '2026-11-25',
          sumberBukti: 'asesmen',
          skor: 50,
          skalaSkor: 100,
          indikatorYangDiamati: 'TP tidak dikenal',
        },
        {
          id: 'ev_bad_zero_scale',
          tpId: tpList[0].id!,
          jenisBukti: 'tes',
          tanggal: '2026-11-25',
          sumberBukti: 'asesmen',
          skor: -10,
          skalaSkor: 0,
          indikatorYangDiamati: 'Skala 0 & skor negatif',
        },
        {
          id: 'ev_exceed_scale20',
          tpId: tpList[0].id!,
          jenisBukti: 'lkpd',
          tanggal: '2026-11-25',
          sumberBukti: 'lkpd',
          skor: 25,
          skalaSkor: 20,
          indikatorYangDiamati: 'Skor melebihi skala 20',
        }
      );
      corruptKH.daftarNilai.push({
        siswaId: 'ghost_student_not_in_roster',
        nama: 'Hantu',
        nis: '',
        nilaiFormatif: { [tpList[0].id!]: -25, tp_palsu_key: 80 },
        nilaiSTS: 145,
        nilaiSAS: null,
        nilaiPraktik: null,
        nilaiAkhir: null,
        predikatKKTP: 'Belum Dinilai',
        statusNilai: 'sebagian',
        statusRapor: 'belum_lengkap',
        deskripsiRapor: '',
        buktiAsesmenSubTP: [
          {
            id: '',
            tpId: '',
            jenisBukti: 'tes',
            tanggal: '2026-11-25',
            sumberBukti: 'asesmen',
            skor: -10,
            skalaSkor: 0,
            indikatorYangDiamati: 'Broken ghost evidence',
          },
        ],
      } as NilaiSiswaItem);

      const syncAfterCorrupt = syncLegacyKelasHarianToLedger(
        baselineSync.ledger,
        corruptKH,
        tpList,
        { nowIso: '2026-11-25T10:10:00.000Z' }
      );

      expect(syncAfterCorrupt.hasValidationErrors).toBe(true);
      expect(syncAfterCorrupt.rejectedCount).toBeGreaterThanOrEqual(11);

      // NOL catatan hantu dan NOL catatan invalid masuk ke ledger
      expect(
        syncAfterCorrupt.ledger.records.filter((r) => r.siswaId === 'ghost_student_not_in_roster')
      ).toHaveLength(0);
      expect(
        syncAfterCorrupt.ledger.records.some(
          (r) =>
            r.evidenceId === 'ev_bad_tp_empty' ||
            r.evidenceId === 'ev_bad_tp_unknown' ||
            r.evidenceId === 'ev_bad_zero_scale' ||
            r.evidenceId === 'ev_exceed_scale20' ||
            r.sourceRef.sourceRecordId === ''
        )
      ).toBe(false);

      // Pastikan kode kesalahan validasi spesifik terekam tanpa clamping diam-diam
      const allCodes = new Set(syncAfterCorrupt.rejectedRecords.flatMap((r) => r.errorCodes));
      expect(allCodes.has('UNKNOWN_STUDENT_ID')).toBe(true);
      expect(allCodes.has('NEGATIVE_SCORE')).toBe(true);
      expect(allCodes.has('SCORE_EXCEEDS_MAX')).toBe(true);
      expect(allCodes.has('INVALID_MAX_SCORE')).toBe(true);
      expect(allCodes.has('MISSING_SOURCE_RECORD_ID')).toBe(true);
      expect(allCodes.has('UNKNOWN_TP_ID')).toBe(true);

      // Data valid sebelumnya milik Ani (formatif 68 & STS 80) wajib TETAP UTUH (tidak ditimpa/dihapus akibat input korup sementara)
      const fmtRecordIdAni = buildAutoRecordId({
        module: 'kelas_harian_formatif',
        siswaId: 'siswa_ani',
        assessmentId: baselineSync.ledger.records.find(
          (r) => r.siswaId === 'siswa_ani' && r.sourceRef.module === 'kelas_harian_formatif' && r.tpIds[0] === tpList[0].id
        )!.assessmentId,
        attemptId: 'initial',
        sourceEntityId: tpList[0].id!,
      });
      const preservedFmt = syncAfterCorrupt.ledger.records.find((r) => r.id === fmtRecordIdAni);
      expect(preservedFmt?.rawScore).toBe(68);
      const preservedSts = syncAfterCorrupt.ledger.records.find(
        (r) => r.siswaId === 'siswa_ani' && r.assessmentId === 'assess_legacy_sts'
      );
      expect(preservedSts?.rawScore).toBe(80);
    });
  });

  // =========================================================================
  // FIX 3 — STABLE CONTEXT-SPECIFIC ATTEMPT NUMBERING
  // =========================================================================
  describe('Fix 3 — Deterministic Context-Specific Attempt Numbering', () => {
    it('keeps reassessment attemptNumber stable across unrelated deletions, insertions, array reordering, and multi-student/assessment scopes, and preserves explicit attemptNumber', () => {
      const profile = makeProfile();
      const tpList = makeTPList();
      const evInitTp1 = createBuktiAsesmenEntry({
        id: 'ev_tp1_init',
        tp: tpList[0],
        jenisBukti: 'tes',
        sumberBukti: 'asesmen',
        tanggal: '2026-11-10',
        skor: 65,
        skalaSkor: 100,
        kktpMinTuntas: 75,
        indikatorYangDiamati: 'Tes 1',
      });
      const evUnrelatedTp2 = createBuktiAsesmenEntry({
        id: 'ev_tp2_lkpd',
        tp: tpList[1],
        jenisBukti: 'lkpd',
        sumberBukti: 'lkpd',
        tanggal: '2026-11-11',
        skor: 85,
        skalaSkor: 100,
        kktpMinTuntas: 75,
        indikatorYangDiamati: 'LKPD TP 2',
      });
      const evRe1: BuktiAsesmenSubTP = {
        ...createBuktiAsesmenEntry({
          id: 'ev_tp1_re_1',
          tp: tpList[0],
          jenisBukti: 'proyek',
          sumberBukti: 'asesmen',
          peranBukti: 'reassessment',
          originalEvidenceId: 'ev_tp1_init',
          tanggal: '2026-11-15',
          skor: 78,
          skalaSkor: 100,
          kktpMinTuntas: 75,
          indikatorYangDiamati: 'Remedial 1',
        }),
        createdAt: '2026-11-15T08:00:00.000Z',
      };
      const evRe2Explicit: BuktiAsesmenSubTP = {
        ...createBuktiAsesmenEntry({
          id: 'ev_tp1_re_2',
          tp: tpList[0],
          jenisBukti: 'praktik',
          sumberBukti: 'praktik',
          peranBukti: 'reassessment',
          originalEvidenceId: 'ev_tp1_init',
          tanggal: '2026-11-18',
          skor: 92,
          skalaSkor: 100,
          kktpMinTuntas: 75,
          indikatorYangDiamati: 'Remedial 2 eksplisit attempt 5',
        }),
        createdAt: '2026-11-18T08:00:00.000Z',
        attemptNumber: 5,
      };
      const evBudiSameAssessment = createBuktiAsesmenEntry({
        id: 'ev_budi_tp1_init',
        tp: tpList[0],
        jenisBukti: 'tes',
        sumberBukti: 'asesmen',
        tanggal: '2026-11-10',
        skor: 88,
        skalaSkor: 100,
        kktpMinTuntas: 75,
        indikatorYangDiamati: 'Tes Budi',
      });

      const kh1 = makeBaseKelasHarian(tpList, [evInitTp1, evUnrelatedTp2, evRe1, evRe2Explicit]);
      kh1.daftarNilai[1].buktiAsesmenSubTP = [evBudiSameAssessment];

      const ledger0 = createEmptyGradeRecapLedger(profile, '2026-11-25T10:00:00.000Z');
      const sync1 = syncLegacyKelasHarianToLedger(ledger0, kh1, tpList, {
        nowIso: '2026-11-25T10:00:00.000Z',
      });

      const getAttNum = (records: GradeRecapRecord[], evId: string) =>
        records.find((r) => r.evidenceId === evId)?.attemptNumber;

      expect(getAttNum(sync1.ledger.records, 'ev_tp1_init')).toBe(1);
      expect(getAttNum(sync1.ledger.records, 'ev_tp2_lkpd')).toBe(1);
      expect(getAttNum(sync1.ledger.records, 'ev_tp1_re_1')).toBe(2);
      expect(getAttNum(sync1.ledger.records, 'ev_tp1_re_2')).toBe(5); // Eksplisit dipertahankan!
      expect(getAttNum(sync1.ledger.records, 'ev_budi_tp1_init')).toBe(1);

      // Reproduksi QA: hapus ev_tp2_lkpd, sisipkan bukti TP 2 baru, lalu balik urutan array input
      const evNewUnrelatedTp2 = createBuktiAsesmenEntry({
        id: 'ev_tp2_proyek_new',
        tp: tpList[1],
        jenisBukti: 'proyek',
        sumberBukti: 'asesmen',
        tanggal: '2026-11-12',
        skor: 91,
        skalaSkor: 100,
        kktpMinTuntas: 75,
        indikatorYangDiamati: 'Proyek baru TP 2',
      });
      const khReordered = makeBaseKelasHarian(tpList, [
        evRe2Explicit,
        evNewUnrelatedTp2,
        evRe1,
        evInitTp1,
      ]);
      khReordered.daftarNilai[1].buktiAsesmenSubTP = [evBudiSameAssessment];

      const sync2 = syncLegacyKelasHarianToLedger(sync1.ledger, khReordered, tpList, {
        nowIso: '2026-11-25T10:05:00.000Z',
      });

      // Nomor attempt ev_tp1_re_1 wajib tetap 2, ev_tp1_re_2 tetap 5!
      expect(getAttNum(sync2.ledger.records, 'ev_tp1_init')).toBe(1);
      expect(getAttNum(sync2.ledger.records, 'ev_tp1_re_1')).toBe(2);
      expect(getAttNum(sync2.ledger.records, 'ev_tp1_re_2')).toBe(5);
      expect(getAttNum(sync2.ledger.records, 'ev_tp2_proyek_new')).toBe(1);
      expect(sync2.updatedCount).toBe(0);
    });
  });

  // =========================================================================
  // FIX 4 — RECORD GRANULARITY, DOUBLE-COUNTING & SOURCE CONFLICTS
  // =========================================================================
  describe('Fix 4 — Record Granularity Separation & Explicit Source Conflict Policy', () => {
    it('separates legacy_summary, evidence_item, reassessment, and ledger-native records in ReadOnlyLedgerStudentOverview without double-counting', () => {
      const profile = makeProfile();
      const tpList = makeTPList();
      const evInit = createBuktiAsesmenEntry({
        id: 'ev_init_gran',
        tp: tpList[0],
        jenisBukti: 'tes',
        sumberBukti: 'asesmen',
        tanggal: '2026-11-20',
        skor: 68,
        skalaSkor: 100,
        kktpMinTuntas: 75,
        indikatorYangDiamati: 'Bukti awal',
      });
      const kh = makeBaseKelasHarian(tpList, [evInit]);
      const plan = upsertStudentRemedialPlan({
        kelasHarian: kh,
        schoolProfile: profile,
        tp: tpList[0],
        siswaId: 'siswa_ani',
        jenisIntervensi: 'pendekatan_ulang',
        rencanaKegiatan: 'Pendampingan',
      });
      const withReassess = recordNonDestructiveReassessment({
        kelasHarian: plan.kelasHarian,
        schoolProfile: profile,
        tp: tpList[0],
        siswaId: 'siswa_ani',
        remedialId: plan.remedialId,
        reassessmentEvidenceId: 'ev_reassess_gran',
        jenisBukti: 'proyek',
        skor: 90,
        skalaSkor: 100,
        indikatorYangDiamati: 'Proyek ulang',
      }).kelasHarian;

      let ledger = syncLegacyKelasHarianToLedger(
        createEmptyGradeRecapLedger(profile),
        withReassess,
        tpList
      ).ledger;

      // Tambahkan satu catatan ledger-native manual pada TP 1
      const nativeDef: GradeAssessmentDefinition = {
        id: 'assess_native_quiz',
        title: 'Kuis Ledger Native',
        category: 'formatif',
        tpIds: [tpList[0].id!],
        defaultMaxScore: 100,
        originType: 'manual_defined',
        createdAt: '2026-11-25T10:00:00.000Z',
        updatedAt: '2026-11-25T10:00:00.000Z',
      };
      ledger = upsertGradeAssessment(ledger, nativeDef).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        {
          id: 'rec_native_ani_1',
          siswaId: 'siswa_ani',
          contextScopeKey: ledger.context.scopeKey,
          assessmentId: nativeDef.id,
          attemptId: 'att_1',
          attemptRole: 'initial',
          attemptNumber: 1,
          rawScore: 87,
          maxScore: 100,
          tpIds: [tpList[0].id!],
          sourceType: 'manual',
          sourceRef: { module: 'manual_entry', sourceRecordId: 'm_nat_1' },
          scoreStatus: 'scored',
          createdAt: '2026-11-25T10:00:00.000Z',
          updatedAt: '2026-11-25T10:00:00.000Z',
        },
        { kelasHarian: withReassess }
      ).ledger;

      const overview = buildReadOnlyLedgerStudentOverview(
        ledger,
        'siswa_ani',
        withReassess.daftarNilai[0]
      );

      // Ringkasan (68) TIDAK boleh tercampur sebagai bukti rinci maupun di recordsByTpId
      expect(overview.legacySummaryByTpId[tpList[0].id!]).toHaveLength(1);
      expect(overview.legacySummaryByTpId[tpList[0].id!][0].rawScore).toBe(68);
      expect(overview.evidenceItemsByTpId[tpList[0].id!]).toHaveLength(1);
      expect(overview.evidenceItemsByTpId[tpList[0].id!][0].evidenceId).toBe('ev_init_gran');
      expect(overview.reassessmentItemsByTpId[tpList[0].id!]).toHaveLength(1);
      expect(overview.reassessmentItemsByTpId[tpList[0].id!][0].originalRecordId).toBe(
        overview.evidenceItemsByTpId[tpList[0].id!][0].id
      );
      expect(overview.ledgerNativeByTpId[tpList[0].id!]).toHaveLength(1);
      // recordsByTpId[TP 1] berisi tepat 3 item non-ringkasan (bukti awal + reassessment + native quiz), TANPA legacy_summary!
      expect(overview.recordsByTpId[tpList[0].id!]).toHaveLength(3);
      expect(
        overview.recordsByTpId[tpList[0].id!].some((r) => r.recordGranularity === 'legacy_summary')
      ).toBe(false);
      // STS + SAS tidak memiliki tpIds sehingga ada di legacySummaryRecords namun terpisah
      expect(overview.legacySummaryRecords).toHaveLength(4);
      expect(overview.legacySnapshot?.nilaiSTS).toBe(80);
    });

    it('enforces explicit SOURCE_RECORD_CONFLICT between manual and excel_import while keeping identical re-inserts idempotent and distinct attempts separate', () => {
      const profile = makeProfile();
      const tpList = makeTPList();
      const kh = makeBaseKelasHarian(tpList);

      let ledger = syncLegacyKelasHarianToLedger(createEmptyGradeRecapLedger(profile), kh, tpList).ledger;
      ledger = upsertGradeAssessment(ledger, {
        id: 'assess_quiz_conflict',
        title: 'Kuis Konflik Sumber',
        category: 'formatif',
        tpIds: [tpList[0].id!],
        defaultMaxScore: 100,
        originType: 'manual_defined',
        createdAt: '2026-11-25T10:00:00.000Z',
        updatedAt: '2026-11-25T10:00:00.000Z',
      }).ledger;

      const manualRec: GradeRecapRecord = {
        id: 'rec_man_budi_1',
        siswaId: 'siswa_budi',
        contextScopeKey: ledger.context.scopeKey,
        assessmentId: 'assess_quiz_conflict',
        attemptId: 'initial',
        attemptRole: 'initial',
        attemptNumber: 1,
        rawScore: 82,
        maxScore: 100,
        tpIds: [tpList[0].id!],
        sourceType: 'manual',
        sourceRef: { module: 'manual_entry', sourceRecordId: 'man_budi_1' },
        scoreStatus: 'scored',
        createdAt: '2026-11-25T10:00:00.000Z',
        updatedAt: '2026-11-25T10:00:00.000Z',
      };

      const manCreate = upsertGradeRecapRecord(ledger, manualRec, { kelasHarian: kh });
      expect(manCreate.ok).toBe(true);
      expect(manCreate.action).toBe('created');
      ledger = manCreate.ledger;

      // Manual identik -> idempoten
      const manIdempotent = upsertGradeRecapRecord(ledger, manualRec, { kelasHarian: kh });
      expect(manIdempotent.ok).toBe(true);
      expect(manIdempotent.action).toBe('unchanged');

      // Excel mencoba masuk pada slot yang sama (contextScopeKey, siswaId, assessmentId, attemptId='initial') -> DITOLAK dengan SOURCE_RECORD_CONFLICT!
      const excelOverManual = upsertGradeRecapRecord(
        ledger,
        {
          id: 'rec_xls_conflict_1',
          siswaId: 'siswa_budi',
          contextScopeKey: ledger.context.scopeKey,
          assessmentId: 'assess_quiz_conflict',
          attemptId: 'initial',
          attemptRole: 'initial',
          attemptNumber: 1,
          rawScore: 55,
          maxScore: 100,
          tpIds: [tpList[0].id!],
          sourceType: 'excel_import',
          sourceRef: { module: 'excel_import', sourceRecordId: 'b1::row2' },
          importBatchId: 'b1',
          importRowKey: 'row2',
          scoreStatus: 'scored',
          createdAt: '2026-11-25T10:02:00.000Z',
          updatedAt: '2026-11-25T10:02:00.000Z',
        },
        { kelasHarian: kh }
      );
      expect(excelOverManual.ok).toBe(false);
      expect(excelOverManual.action).toBe('rejected');
      expect(excelOverManual.code).toBe('SOURCE_RECORD_CONFLICT');
      expect(excelOverManual.conflictingRecordId).toBe('rec_man_budi_1');
      expect(excelOverManual.conflictDetails).toEqual({
        existingRecordId: 'rec_man_budi_1',
        existingSourceType: 'manual',
        incomingSourceType: 'excel_import',
        siswaId: 'siswa_budi',
        contextScopeKey: ledger.context.scopeKey,
        assessmentId: 'assess_quiz_conflict',
        attemptId: 'initial',
        tpIds: [tpList[0].id!],
      });
      // Data valid di ledger sama sekali tidak berubah
      expect(excelOverManual.ledger).toBe(ledger);
      expect(ledger.records.find((r) => r.id === 'rec_man_budi_1')?.rawScore).toBe(82);

      // Excel pada attemptId berbeda ('att_excel_2') diterima terpisah!
      const excelDistinctAttempt = upsertGradeRecapRecord(
        ledger,
        {
          id: 'rec_xls_ani_slot',
          siswaId: 'siswa_budi',
          contextScopeKey: ledger.context.scopeKey,
          assessmentId: 'assess_quiz_conflict',
          attemptId: 'att_excel_2',
          attemptRole: 'initial',
          attemptNumber: 2,
          rawScore: 77,
          maxScore: 100,
          tpIds: [tpList[0].id!],
          sourceType: 'excel_import',
          sourceRef: { module: 'excel_import', sourceRecordId: 'b2::row1' },
          importBatchId: 'b2',
          importRowKey: 'row1',
          scoreStatus: 'scored',
          createdAt: '2026-11-25T10:03:00.000Z',
          updatedAt: '2026-11-25T10:03:00.000Z',
        },
        { kelasHarian: kh }
      );
      expect(excelDistinctAttempt.ok).toBe(true);
      ledger = excelDistinctAttempt.ledger;

      // Manual mencoba menimpa slot Excel ('att_excel_2') -> DITOLAK dengan SOURCE_RECORD_CONFLICT!
      const manualOverExcel = upsertGradeRecapRecord(
        ledger,
        {
          id: 'rec_man_override_xls',
          siswaId: 'siswa_budi',
          contextScopeKey: ledger.context.scopeKey,
          assessmentId: 'assess_quiz_conflict',
          attemptId: 'att_excel_2',
          attemptRole: 'initial',
          attemptNumber: 2,
          rawScore: 99,
          maxScore: 100,
          tpIds: [tpList[0].id!],
          sourceType: 'manual',
          sourceRef: { module: 'manual_entry', sourceRecordId: 'man_ov_1' },
          scoreStatus: 'scored',
          createdAt: '2026-11-25T10:04:00.000Z',
          updatedAt: '2026-11-25T10:04:00.000Z',
        },
        { kelasHarian: kh }
      );
      expect(manualOverExcel.ok).toBe(false);
      expect(manualOverExcel.code).toBe('SOURCE_RECORD_CONFLICT');
      expect(manualOverExcel.conflictingRecordId).toBe('rec_xls_ani_slot');
      expect(ledger.records.find((r) => r.id === 'rec_xls_ani_slot')?.rawScore).toBe(77);

      // Nilai otomatis terverifikasi (STS Ani) tetap dilindungi dengan PROTECTED_AUTO_SCORE_CONFLICT
      const autoProtectRes = upsertGradeRecapRecord(
        ledger,
        {
          id: 'rec_xls_over_sts',
          siswaId: 'siswa_ani',
          contextScopeKey: ledger.context.scopeKey,
          assessmentId: 'assess_legacy_sts',
          attemptId: 'initial',
          attemptRole: 'initial',
          attemptNumber: 1,
          rawScore: 10,
          maxScore: 100,
          tpIds: [],
          sourceType: 'excel_import',
          sourceRef: { module: 'excel_import', sourceRecordId: 'b3::row1' },
          importBatchId: 'b3',
          importRowKey: 'row1',
          scoreStatus: 'scored',
          createdAt: '2026-11-25T10:05:00.000Z',
          updatedAt: '2026-11-25T10:05:00.000Z',
        },
        { kelasHarian: kh }
      );
      expect(autoProtectRes.ok).toBe(false);
      expect(autoProtectRes.code).toBe('PROTECTED_AUTO_SCORE_CONFLICT');
    });
  });

  // =========================================================================
  // FIX 5 — DETERMINISTIC CLOUD SYNC COMPARISON
  // =========================================================================
  describe('Fix 5 — Deterministic Cloud Sync Comparison Ignoring Volatile Timestamps', () => {
    it('merges cold multi-device sync of identical legacy records at 10:00Z vs 10:05Z with 0 false conflicts, commutatively, while still catching real score/TP/definition changes', () => {
      const profile = makeProfile();
      const tpList = makeTPList();
      const ledgerKey = buildGradeRecapLedgerStorageKey(profile);
      const kh = makeBaseKelasHarian(tpList, [
        createBuktiAsesmenEntry({
          id: 'ev_cs_1',
          tp: tpList[0],
          jenisBukti: 'tes',
          sumberBukti: 'asesmen',
          tanggal: '2026-11-20',
          skor: 68,
          skalaSkor: 100,
          kktpMinTuntas: 75,
          indikatorYangDiamati: 'Tes awal',
        }),
      ]);

      const devALedger = syncLegacyKelasHarianToLedger(
        createEmptyGradeRecapLedger(profile, '2026-11-25T10:00:00.000Z'),
        kh,
        tpList,
        { nowIso: '2026-11-25T10:00:00.000Z' }
      ).ledger;
      const devBLedger = syncLegacyKelasHarianToLedger(
        createEmptyGradeRecapLedger(profile, '2026-11-25T10:05:00.000Z'),
        kh,
        tpList,
        { nowIso: '2026-11-25T10:05:00.000Z' }
      ).ledger;

      const devASnapshot = JSON.stringify(devALedger);
      const devBSnapshot = JSON.stringify(devBLedger);

      // Reproduksi QA: dua perangkat sinkron pada waktu berbeda tanpa base -> NOL konflik palsu
      const mergeAB = analyzeWorkspaceConflict(null, { [ledgerKey]: devALedger }, { [ledgerKey]: devBLedger });
      const mergeBA = analyzeWorkspaceConflict(null, { [ledgerKey]: devBLedger }, { [ledgerKey]: devALedger });

      expect(mergeAB.conflicts).toHaveLength(0);
      expect(mergeBA.conflicts).toHaveLength(0);

      const mergedA = mergeAB.mergedEntries[ledgerKey] as typeof devALedger;
      const mergedB = mergeBA.mergedEntries[ledgerKey] as typeof devALedger;
      expect(mergedA.records).toHaveLength(devALedger.records.length);
      expect(mergedA.assessments).toHaveLength(devALedger.assessments.length);
      expect(mergedA.createdAt).toBe('2026-11-25T10:00:00.000Z');
      expect(mergedA.updatedAt).toBe('2026-11-25T10:05:00.000Z');
      // Komutatif & deterministik terlepas dari urutan argumen perangkat
      expect(mergedA).toEqual(mergedB);

      // Sinkronisasi berulang setelah tercapai base bersama bersifat idempoten penuh
      const repeatMerge = analyzeWorkspaceConflict(
        { [ledgerKey]: mergedA },
        { [ledgerKey]: mergedA },
        { [ledgerKey]: devALedger }
      );
      expect(repeatMerge.conflicts).toHaveLength(0);
      expect((repeatMerge.mergedEntries[ledgerKey] as typeof devALedger).records).toHaveLength(
        devALedger.records.length
      );

      // Input asli tidak bermutasi selama perbandingan
      expect(JSON.stringify(devALedger)).toBe(devASnapshot);
      expect(JSON.stringify(devBLedger)).toBe(devBSnapshot);

      // Perubahan substantif nyata (skor diubah di A, TP/skor/definisi diubah berbeda di B) WAJIB memicu konflik!
      const devADiverged = structuredClone(devALedger);
      const devBDiverged = structuredClone(devBLedger);
      devADiverged.records[0].rawScore = 61;
      devBDiverged.records[0].rawScore = 79;
      devADiverged.assessments[0].title = 'Judul A';
      devBDiverged.assessments[0].title = 'Judul B';
      // Juga ubah tpIds di record[1] (base = [tp2]) secara divergen pada A vs B -> konflik TP terdeteksi
      devADiverged.records[1].tpIds = [tpList[0].id!];
      devBDiverged.records[1].tpIds = [tpList[0].id!, tpList[1].id!];

      const realConflict = analyzeWorkspaceConflict(
        { [ledgerKey]: devALedger },
        { [ledgerKey]: devADiverged },
        { [ledgerKey]: devBDiverged }
      );
      expect(
        realConflict.conflicts.some(
          (c) =>
            c.locator.kind === 'rekap_ledger_collection' &&
            c.locator.collection === 'records' &&
            c.locator.itemId === devALedger.records[0].id
        )
      ).toBe(true);
      expect(
        realConflict.conflicts.some(
          (c) =>
            c.locator.kind === 'rekap_ledger_collection' &&
            c.locator.collection === 'records' &&
            c.locator.itemId === devALedger.records[1].id
        )
      ).toBe(true);
      expect(
        realConflict.conflicts.some(
          (c) =>
            c.locator.kind === 'rekap_ledger_collection' &&
            c.locator.collection === 'assessments' &&
            c.locator.itemId === devALedger.assessments[0].id
        )
      ).toBe(true);
    });
  });
});
