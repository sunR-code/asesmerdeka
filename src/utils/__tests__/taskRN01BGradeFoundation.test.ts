import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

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
  (globalThis as unknown as { localStorage: LocalStorageMock }).localStorage = new LocalStorageMock();
}
if (typeof (globalThis as unknown as { window?: unknown }).window === 'undefined') {
  (globalThis as unknown as { window: unknown }).window = globalThis;
}
if (typeof (globalThis as unknown as { addEventListener?: unknown }).addEventListener !== 'function') {
  (globalThis as unknown as { addEventListener: () => void }).addEventListener = () => {};
}
if (typeof (globalThis as unknown as { removeEventListener?: unknown }).removeEventListener !== 'function') {
  (globalThis as unknown as { removeEventListener: () => void }).removeEventListener = () => {};
}
if (typeof (globalThis as unknown as { dispatchEvent?: unknown }).dispatchEvent !== 'function') {
  (globalThis as unknown as { dispatchEvent: () => boolean }).dispatchEvent = () => true;
}

import {
  exportBackupDataJson,
  importBackupDataJson,
  saveSchoolProfile,
  type CustomTPItem,
  type SchoolProfile,
} from '../schoolProfileStorage';
import {
  GRADE_RECAP_LEDGER_V2_PREFIX,
  V2_BACKUP_STORAGE_PREFIXES,
  buildGradeRecapLedgerStorageKey,
  createImmutableDefaultTPId,
} from '../storageIdentity';
import {
  FinalizedScoreLockedError,
  assertScoreMutationAllowed,
  checkScoreMutationAllowed,
  detectFinalizedScoreTampering,
  isNilaiItemFinalized,
} from '../gradeFinalizationGuard';
import {
  addStudentEvidenceSafely,
  applyNewStudentRoster,
  applyValidatedStudentRosterImport,
  createEmptyKelasHarianData,
  deleteStudentScoreSafely,
  finalizeERaporStudent,
  getFormatifScoreForTP,
  getKelasHarianData,
  removeStudentEvidenceSafely,
  reopenFinalizedERaporStudent,
  saveKelasHarianData,
  updateClassBobotPolicySafely,
  updateStudentFormatifScoreSafely,
  updateStudentSumatifScoreSafely,
} from '../kelasHarianStorage';
import { syncKelasHarianWithClassRoster } from '../rosterStorage';
import { resolveStudentRosterImport } from '../studentIdentityResolver';
import { recordNonDestructiveReassessment, upsertStudentRemedialPlan } from '../remedialTrackingEngine';
import { createBuktiAsesmenEntry } from '../learningMasteryEngine';
import {
  MAX_SINGLE_LEDGER_BYTES,
  buildAutoRecordId,
  buildExcelRecordId,
  buildGradeAcademicContext,
  buildReadOnlyLedgerStudentOverview,
  createEmptyGradeRecapLedger,
  deleteGradeRecapRecord,
  getGradeRecapLedger,
  recordGradeImportBatch,
  saveGradeRecapLedger,
  syncLegacyKelasHarianToLedger,
  upsertGradeAssessment,
  upsertGradeRecapRecord,
  validateGradeAssessmentDefinition,
  validateGradeRecapRecord,
} from '../gradeRecapLedger';
import {
  analyzeWorkspaceConflict,
  applyConflictChoicesToMergedEntries,
  collectWorkspaceSyncEntries,
  getPendingCloudConflict,
  pullWorkspaceFromCloud,
  pushWorkspaceToCloud,
  resolveCloudConflict,
  saveTeacherSyncPin,
} from '../cloudSyncManager';
import * as licenseManager from '../licenseManager';
import { BukuNilaiTab } from '../../components/harian/BukuNilaiTab';
import { StudentEvidenceModal } from '../../components/harian/StudentEvidenceModal';
import { ImportSiswaModal } from '../../components/harian/ImportSiswaModal';
import type { KelasHarianData, SiswaItem } from '../../types/kelasHarian';
import type { GradeAssessmentDefinition, GradeRecapRecord } from '../../types/gradeRecapLedger';

// @ts-expect-error serverless JS handler tested with mock req/res
import cloudSyncHandler, {
  clearCloudSyncRateLimitStore,
  clearLocalDevCloudSyncStore,
} from '../../../api/cloud-sync.js';
// @ts-expect-error serverless JS store cleared for isolation
import activateLicenseHandler, {
  generateStagingLicenseCode,
  localRevokedLicensesSet,
  localSeatMemoryStore,
  localStagingRevokedLicensesSet,
} from '../../../api/activate-license.js';

const TEST_PEPPER = 'StgRN01B!CloudSyncPepper#2026_Entropy987654321';
const TEST_STAGING_SECRET = 'TaskRN01B_StagingLicenseSigningSecret_32Plus_OK';

function makeProfile(overrides: Partial<SchoolProfile> = {}): SchoolProfile {
  return {
    schoolId: 'sch_rn01b_test',
    instansiDinas: 'Dinas Pendidikan Uji RN-01B',
    namaSekolah: 'SMPN Uji RN-01B',
    alamatSekolah: 'Jl. Kurikulum Merdeka No. 1',
    jenjang: 'SMP/MTs',
    kelasUtama: '8',
    rombelAktif: 'VIII A',
    daftarRombel: ['VIII A', 'VIII B'],
    mataPelajaranUtama: 'Matematika',
    namaGuru: 'Guru Uji, S.Pd.',
    nipGuru: '199001012020011001',
    namaKepalaSekolah: 'Kepala Sekolah Uji, M.Pd.',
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
        schoolId: 'sch_rn01b_test',
        tahunAjaran: '2026/2027',
        jenjangFase: 'D',
        kelas: '8',
        semester: '1 (Ganjil)',
        mataPelajaran: 'Matematika',
        topicKey: 'bilangan_berpangkat',
      }),
      kode: 'TP 1',
      materiPokok: 'Bilangan Berpangkat',
      tujuanPembelajaran: 'Memahami sifat bilangan berpangkat bulat positif.',
      kktpMinTuntas: 75,
      semester: '1 (Ganjil)',
      subTP: [
        {
          id: 'sub_tp1_a',
          kode: '1.1',
          fokusMateri: 'Sifat perkalian pangkat',
          buktiKetercapaian: 'Mampu menyederhanakan perkalian bilangan berpangkat',
        },
      ],
    },
    {
      id: createImmutableDefaultTPId({
        schoolId: 'sch_rn01b_test',
        tahunAjaran: '2026/2027',
        jenjangFase: 'D',
        kelas: '8',
        semester: '1 (Ganjil)',
        mataPelajaran: 'Matematika',
        topicKey: 'bentuk_akar',
      }),
      kode: 'TP 2',
      materiPokok: 'Bentuk Akar',
      tujuanPembelajaran: 'Menyederhanakan operasi bentuk akar.',
      kktpMinTuntas: 75,
      semester: '1 (Ganjil)',
      subTP: [
        {
          id: 'sub_tp2_a',
          kode: '2.1',
          fokusMateri: 'Merasionalkan penyebut akar',
          buktiKetercapaian: 'Mampu merasionalkan pecahan bentuk akar',
        },
      ],
    },
  ];
}

function makeActualStudents(): SiswaItem[] {
  return [
    {
      id: 'siswa_stable_ani',
      noUrut: 1,
      nis: '24001',
      nisn: '0101010001',
      nama: 'Ani Lestari',
      jenisKelamin: 'P',
      statusAktif: 'aktif',
    },
    {
      id: 'siswa_stable_budi',
      noUrut: 2,
      nis: '24002',
      nisn: '0101010002',
      nama: 'Budi Santoso',
      jenisKelamin: 'L',
      statusAktif: 'aktif',
    },
    {
      id: 'siswa_stable_budi_2',
      noUrut: 3,
      nis: '24003',
      nisn: '0101010003',
      nama: 'Budi Santoso',
      jenisKelamin: 'L',
      statusAktif: 'aktif',
    },
  ];
}

function buildSeededKelasHarian(profile: SchoolProfile, tpList: CustomTPItem[]): KelasHarianData {
  const empty = createEmptyKelasHarianData(profile, tpList);
  const students = makeActualStudents();
  let state = applyNewStudentRoster(empty, students, tpList, false, {
    source: 'user_imported',
    initializeEmptyScores: true,
  });

  // Beri nilai lengkap kepada Ani dan sebagian kepada Budi agar siap diuji
  const r1 = updateStudentFormatifScoreSafely(state, 'siswa_stable_ani', tpList[0], 86, tpList);
  expect(r1.ok).toBe(true);
  state = r1.updated;
  const r2 = updateStudentFormatifScoreSafely(state, 'siswa_stable_ani', tpList[1], 88, tpList);
  expect(r2.ok).toBe(true);
  state = r2.updated;
  const r3 = updateStudentSumatifScoreSafely(state, 'siswa_stable_ani', 'STS', 85, tpList);
  expect(r3.ok).toBe(true);
  state = r3.updated;
  const r4 = updateStudentSumatifScoreSafely(state, 'siswa_stable_ani', 'SAS', 90, tpList);
  expect(r4.ok).toBe(true);
  state = r4.updated;

  const r5 = updateStudentFormatifScoreSafely(state, 'siswa_stable_budi', tpList[0], 68, tpList);
  expect(r5.ok).toBe(true);
  state = r5.updated;
  const r6 = updateStudentFormatifScoreSafely(state, 'siswa_stable_budi', tpList[1], 72, tpList);
  expect(r6.ok).toBe(true);
  state = r6.updated;
  const r7 = updateStudentSumatifScoreSafely(state, 'siswa_stable_budi', 'STS', 70, tpList);
  expect(r7.ok).toBe(true);
  state = r7.updated;
  const r8 = updateStudentSumatifScoreSafely(state, 'siswa_stable_budi', 'SAS', 74, tpList);
  expect(r8.ok).toBe(true);
  state = r8.updated;

  // Tambahkan bukti awal pada Ani sebelum finalisasi
  const evAni = createBuktiAsesmenEntry({
    id: 'ev_ani_awal_1',
    tp: tpList[0],
    jenisBukti: 'tes_tulis',
    sumberBukti: 'asesmen',
    skor: 86,
    skalaSkor: 100,
    kktpMinTuntas: 75,
    indikatorYangDiamati: 'Menyelesaikan operasi pangkat',
  });
  const r9 = addStudentEvidenceSafely(state, 'siswa_stable_ani', evAni, tpList);
  expect(r9.ok).toBe(true);
  state = r9.updated;

  saveKelasHarianData(profile, state);
  return getKelasHarianData(profile, tpList);
}

async function invokeCloudSyncApi(body: Record<string, unknown>, ip = '10.99.1.10') {
  let statusCode = 200;
  let responseBody: Record<string, unknown> = {};
  const headers: Record<string, string> = {};
  const req = {
    method: 'POST',
    headers: { 'x-forwarded-for': ip },
    body,
  };
  const res = {
    setHeader(k: string, v: string) {
      headers[k] = v;
      return this;
    },
    status(c: number) {
      statusCode = c;
      return this;
    },
    json(b: Record<string, unknown>) {
      responseBody = b;
      return this;
    },
  };
  await cloudSyncHandler(req, res);
  return { statusCode, headers, body: responseBody };
}

async function invokeActivateLicenseApi(body: Record<string, unknown>, ip = '10.99.1.11') {
  let statusCode = 200;
  let responseBody: Record<string, unknown> = {};
  const req = {
    method: 'POST',
    headers: { 'x-forwarded-for': ip },
    body,
  };
  const res = {
    setHeader() {},
    status(c: number) {
      statusCode = c;
      return this;
    },
    json(b: Record<string, unknown>) {
      responseBody = b;
      return this;
    },
  };
  await activateLicenseHandler(req, res);
  return { statusCode, body: responseBody };
}

describe('TASK RN-01B — Grade Data Foundation, Identity Stability & Consolidation Ledger', () => {
  let savedFetch: typeof fetch;
  let savedRedisUrl: string | undefined;
  let savedRedisToken: string | undefined;
  let savedPepper: string | undefined;
  let savedSecret: string | undefined;

  beforeEach(() => {
    localStorage.clear();
    clearLocalDevCloudSyncStore();
    clearCloudSyncRateLimitStore();
    localRevokedLicensesSet.clear();
    localStagingRevokedLicensesSet.clear();
    localSeatMemoryStore.clear();
    savedFetch = globalThis.fetch;
    savedRedisUrl = process.env.UPSTASH_REDIS_REST_URL;
    savedRedisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
    savedPepper = process.env.CLOUD_SYNC_PIN_PEPPER;
    savedSecret = process.env.ASESMERDEKA_STAGING_LICENSE_SIGNING_SECRET;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    process.env.CLOUD_SYNC_PIN_PEPPER = TEST_PEPPER;
    process.env.ASESMERDEKA_STAGING_LICENSE_SIGNING_SECRET = TEST_STAGING_SECRET;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = savedFetch;
    if (savedRedisUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = savedRedisUrl;
    else delete process.env.UPSTASH_REDIS_REST_URL;
    if (savedRedisToken !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = savedRedisToken;
    else delete process.env.UPSTASH_REDIS_REST_TOKEN;
    if (savedPepper !== undefined) process.env.CLOUD_SYNC_PIN_PEPPER = savedPepper;
    else delete process.env.CLOUD_SYNC_PIN_PEPPER;
    if (savedSecret !== undefined) process.env.ASESMERDEKA_STAGING_LICENSE_SIGNING_SECRET = savedSecret;
    else delete process.env.ASESMERDEKA_STAGING_LICENSE_SIGNING_SECRET;
  });

  // =========================================================================
  // 1. FINALIZATION GUARD TESTS (Termasuk penutupan celah BukuNilaiTab)
  // =========================================================================
  describe('1. Centralized Finalization Protection & Reopen / Non-Destructive Reassessment', () => {
    it('allows mutations on draft students, blocks finalized score/weight/evidence mutations, preserves UI read-only rendering, blocks direct storage tampering, and permits legitimate reopen + reassessment', () => {
      const profile = makeProfile();
      saveSchoolProfile(profile);
      const tpList = makeTPList();
      let state = buildSeededKelasHarian(profile, tpList);

      // Finalisasi siswa pertama (Ani), biarkan Budi tetap draf
      const aniRow = state.daftarNilai.find((n) => n.siswaId === 'siswa_stable_ani')!;
      const finRes = finalizeERaporStudent(aniRow, state.daftarPresensi, tpList, state.bobotNilai);
      expect(finRes.success).toBe(true);
      state = {
        ...state,
        daftarNilai: state.daftarNilai.map((n) =>
          n.siswaId === 'siswa_stable_ani' ? finRes.updated : n
        ),
      };
      saveKelasHarianData(profile, state);

      // A. Draf tetap bisa diedit dan dihapus
      const draftUpdate = updateStudentFormatifScoreSafely(
        state,
        'siswa_stable_budi',
        tpList[0],
        78,
        tpList
      );
      expect(draftUpdate.ok).toBe(true);
      expect(draftUpdate.blocked).toBe(false);
      state = draftUpdate.updated;
      expect(getFormatifScoreForTP(state.daftarNilai[1].nilaiFormatif, tpList[0])).toBe(78);

      const draftSumatifUpdate = updateStudentSumatifScoreSafely(
        state,
        'siswa_stable_budi',
        'STS',
        81,
        tpList
      );
      expect(draftSumatifUpdate.ok).toBe(true);
      state = draftSumatifUpdate.updated;

      // B. Siswa berstatus Final diblokir pada formatif, sumatif, delete score, add/remove evidence, dan update bobot
      const fmtBlock = updateStudentFormatifScoreSafely(
        state,
        'siswa_stable_ani',
        tpList[0],
        99,
        tpList
      );
      expect(fmtBlock.ok).toBe(false);
      expect(fmtBlock.blocked).toBe(true);
      expect(fmtBlock.code).toBe('FINALIZED_SCORE_LOCKED');
      expect(getFormatifScoreForTP(fmtBlock.updated.daftarNilai[0].nilaiFormatif, tpList[0])).toBe(86);

      const stsBlock = updateStudentSumatifScoreSafely(
        state,
        'siswa_stable_ani',
        'SAS',
        12,
        tpList
      );
      expect(stsBlock.ok).toBe(false);
      expect(stsBlock.code).toBe('FINALIZED_SCORE_LOCKED');
      expect(stsBlock.updated.daftarNilai[0].nilaiSAS).toBe(90);

      const delBlock = deleteStudentScoreSafely(
        state,
        'siswa_stable_ani',
        { kind: 'sumatif', component: 'STS' },
        tpList
      );
      expect(delBlock.ok).toBe(false);
      expect(delBlock.code).toBe('FINALIZED_SCORE_LOCKED');

      const extraInitialEvidence = createBuktiAsesmenEntry({
        id: 'ev_ani_illegal_add',
        tp: tpList[1],
        jenisBukti: 'proyek',
        sumberBukti: 'manual',
        skor: 40,
        skalaSkor: 100,
        kktpMinTuntas: 75,
        indikatorYangDiamati: 'Bukti tambahan ilegal',
      });
      const addEvBlock = addStudentEvidenceSafely(
        state,
        'siswa_stable_ani',
        extraInitialEvidence,
        tpList
      );
      expect(addEvBlock.ok).toBe(false);
      expect(addEvBlock.code).toBe('FINALIZED_SCORE_LOCKED');

      const rmEvBlock = removeStudentEvidenceSafely(state, 'siswa_stable_ani', 'ev_ani_awal_1');
      expect(rmEvBlock.ok).toBe(false);
      expect(rmEvBlock.code).toBe('FINALIZED_SCORE_LOCKED');

      // Update kebijakan bobot tidak menyentuh siswa Final (skipped) tetapi memperbarui siswa draf
      const bobotRes = updateClassBobotPolicySafely(
        state,
        { bobotFormatif: 40, bobotSTS: 25, bobotSAS: 25, bobotPraktik: 10, kktpMinTuntas: 75 },
        tpList
      );
      expect(bobotRes.ok).toBe(true);
      expect(bobotRes.skippedFinalizedSiswaIds).toContain('siswa_stable_ani');
      expect(bobotRes.updated.daftarNilai.find((n) => n.siswaId === 'siswa_stable_ani')!.nilaiAkhir).toBe(
        finRes.updated.nilaiAkhir
      );

      // assertScoreMutationAllowed melempar FinalizedScoreLockedError
      expect(() =>
        assertScoreMutationAllowed(finRes.updated, 'update_formatif')
      ).toThrow(FinalizedScoreLockedError);

      // C. Deteksi bypass langsung saat memanggil saveKelasHarianData (termasuk single-write statusRapor:'draf' + nilai diubah)
      saveKelasHarianData(profile, state);
      const tamperedDirect: KelasHarianData = {
        ...state,
        daftarNilai: state.daftarNilai.map((n) =>
          n.siswaId === 'siswa_stable_ani'
            ? { ...n, nilaiSTS: 15, statusRapor: 'draf' }
            : n
        ),
      };
      const tamperCheck = detectFinalizedScoreTampering(state, tamperedDirect);
      expect(tamperCheck.tampered).toBe(true);
      expect(() => saveKelasHarianData(profile, tamperedDirect)).toThrow(FinalizedScoreLockedError);
      // Pastikan data tersimpan tetap utuh
      const persistedAfterTamper = getKelasHarianData(profile, tpList);
      expect(persistedAfterTamper.daftarNilai.find((n) => n.siswaId === 'siswa_stable_ani')!.nilaiSTS).toBe(
        85
      );
      expect(isNilaiItemFinalized(persistedAfterTamper.daftarNilai[0])).toBe(true);

      // D. UI render BukuNilaiTab & StudentEvidenceModal: tampilan read-only tetap ada, input dikunci saat Final
      const bukuNilaiHtml = renderToStaticMarkup(
        React.createElement(BukuNilaiTab, {
          schoolProfile: profile,
          kelasHarian: state,
          tpList,
          onUpdateKelasHarian: () => {},
          onToast: () => {},
        })
      );
      expect(bukuNilaiHtml).toContain('Final · Terkunci');
      expect(bukuNilaiHtml).toContain('Nilai STS untuk Ani Lestari');
      const aniStsTag = bukuNilaiHtml.match(/<input[^>]*Nilai STS untuk Ani Lestari[^>]*>/i)?.[0] || '';
      const budiStsTag = bukuNilaiHtml.match(/<input[^>]*Nilai STS untuk Budi Santoso[^>]*>/i)?.[0] || '';
      expect(aniStsTag).toContain('disabled');
      expect(aniStsTag.toLowerCase()).toContain('readonly');
      expect(budiStsTag).not.toContain('disabled');

      const evidenceHtml = renderToStaticMarkup(
        React.createElement(StudentEvidenceModal, {
          isOpen: true,
          siswaNilai: state.daftarNilai.find((n) => n.siswaId === 'siswa_stable_ani')!,
          tpList,
          bobotPolicy: state.bobotNilai,
          schoolProfile: profile,
          onAddEvidence: () => {},
          onRemoveEvidence: () => {},
          onClose: () => {},
        })
      );
      expect(evidenceHtml).toContain('data-finalized-lock="true"');
      expect(evidenceHtml).toContain('disabled=""');
      expect(evidenceHtml).toContain('Menyelesaikan operasi pangkat');

      // E. Reassessment non-destruktif pada siswa Final diperbolehkan tanpa menimpa skor/deskripsi final
      const remPlan = upsertStudentRemedialPlan({
        kelasHarian: state,
        schoolProfile: profile,
        tp: tpList[0],
        siswaId: 'siswa_stable_ani',
        jenisIntervensi: 'penguatan_mandiri',
        rencanaKegiatan: 'Pendalaman soal HOTS eksponen',
      });
      state = remPlan.kelasHarian;
      const reassess = recordNonDestructiveReassessment({
        kelasHarian: state,
        schoolProfile: profile,
        tp: tpList[0],
        siswaId: 'siswa_stable_ani',
        remedialId: remPlan.remedialId,
        jenisBukti: 'proyek',
        skor: 95,
        skalaSkor: 100,
        indikatorYangDiamati: 'Proyek pangkat tuntas',
      });
      expect(reassess.finalReportPreserved).toBe(true);
      state = reassess.kelasHarian;
      const aniAfterReassess = state.daftarNilai.find((n) => n.siswaId === 'siswa_stable_ani')!;
      expect(aniAfterReassess.statusRapor).toBe('final');
      expect(aniAfterReassess.nilaiAkhir).toBe(finRes.updated.nilaiAkhir);
      expect(aniAfterReassess.deskripsiRapor).toBe(finRes.updated.deskripsiRapor);

      // E2. applyNewStudentRoster dengan resetExistingScores=true pada data non-simulasi tetap melindungi baris Final
      const resetGuardRoster = applyNewStudentRoster(state, state.daftarSiswa, tpList, true, {
        initializeEmptyScores: true,
      });
      const aniAfterRosterReset = resetGuardRoster.daftarNilai.find(
        (n) => n.siswaId === 'siswa_stable_ani'
      )!;
      expect(aniAfterRosterReset.statusRapor).toBe('final');
      expect(aniAfterRosterReset.nilaiSTS).toBe(85);

      // F. Jalur reopen sah (reopenFinalizedERaporStudent) membuka kunci sehingga edit kembali diizinkan
      const reopenRes = reopenFinalizedERaporStudent(state, 'siswa_stable_ani', tpList);
      expect(reopenRes.ok).toBe(true);
      state = reopenRes.updated;
      expect(state.daftarNilai.find((n) => n.siswaId === 'siswa_stable_ani')!.statusRapor).toBe('draf');
      const editAfterReopen = updateStudentFormatifScoreSafely(
        state,
        'siswa_stable_ani',
        tpList[0],
        94,
        tpList
      );
      expect(editAfterReopen.ok).toBe(true);
      expect(
        getFormatifScoreForTP(
          editAfterReopen.updated.daftarNilai.find((n) => n.siswaId === 'siswa_stable_ani')!
            .nilaiFormatif,
          tpList[0]
        )
      ).toBe(94);
    });

    it('rejects checkScoreMutationAllowed only for destructive finalized operations', () => {
      const finalizedDummy = {
        siswaId: 's_fin',
        nama: 'Siswa Final',
        statusRapor: 'final' as const,
        finalizedAt: '2026-11-25T10:00:00.000Z',
      };
      expect(checkScoreMutationAllowed(finalizedDummy, 'update_formatif').allowed).toBe(false);
      expect(checkScoreMutationAllowed(finalizedDummy, 'ledger_excel_import').allowed).toBe(false);
      expect(
        checkScoreMutationAllowed(finalizedDummy, 'add_initial_evidence', {
          isNonDestructiveReassessment: true,
        }).allowed
      ).toBe(true);
    });
  });

  // =========================================================================
  // 2. STUDENT IDENTITY STABILITY TESTS
  // =========================================================================
  describe('2. Deterministic Student Identity Resolution & Continuity Across Imports', () => {
    it('preserves siswaId on identical, reordered, and name-corrected re-imports while attaching scores, evidence, remedial & attendance to the same student', () => {
      const profile = makeProfile();
      const tpList = makeTPList();
      let state = buildSeededKelasHarian(profile, tpList);
      const rem = upsertStudentRemedialPlan({
        kelasHarian: state,
        schoolProfile: profile,
        tp: tpList[0],
        siswaId: 'siswa_stable_budi',
        jenisIntervensi: 'remedial_teaching',
        rencanaKegiatan: 'Pendampingan pangkat',
      });
      state = rem.kelasHarian;
      state.daftarPresensi[0].statusMap['siswa_stable_ani'] = 'I';
      state.daftarPresensi[0].statusMap['siswa_stable_budi'] = 'S';

      // Re-import identik, lalu urutan dibalik + koreksi ejaan nama Ani + Budi kembar nama NIS berbeda
      const reorderedUpdated: SiswaItem[] = [
        {
          id: 'siswa_imp_preview_1',
          noUrut: 1,
          nis: '24003',
          nisn: '0101010003',
          nama: 'Budi Santoso',
          jenisKelamin: 'L',
          statusAktif: 'aktif',
        },
        {
          id: 'siswa_imp_preview_2',
          noUrut: 2,
          nis: '24002',
          nisn: '0101010002',
          nama: 'Budi Santoso, Putra',
          jenisKelamin: 'L',
          statusAktif: 'aktif',
        },
        {
          id: 'siswa_imp_preview_3',
          noUrut: 3,
          nis: '24001',
          nisn: '0101010001',
          nama: 'Ani Lestari Putri',
          jenisKelamin: 'P',
          statusAktif: 'aktif',
        },
        {
          id: 'siswa_imp_preview_4',
          noUrut: 4,
          nis: '24004',
          nisn: '0101010004',
          nama: 'Citra Dewi',
          jenisKelamin: 'P',
          statusAktif: 'aktif',
        },
      ];

      const res = applyValidatedStudentRosterImport(state, reorderedUpdated, tpList, {
        mode: 'replace',
        resetExistingScores: false,
        initializeEmptyScores: true,
      });
      expect(res.ok).toBe(true);
      expect(res.blocked).toBe(false);
      expect(res.resolution.matchedCount).toBe(3);
      expect(res.resolution.newCount).toBe(1);

      const importedByNis = new Map(res.updated.daftarSiswa.map((s) => [s.nis, s]));
      expect(importedByNis.get('24001')?.id).toBe('siswa_stable_ani');
      expect(importedByNis.get('24001')?.nama).toBe('Ani Lestari Putri');
      expect(importedByNis.get('24002')?.id).toBe('siswa_stable_budi');
      expect(importedByNis.get('24003')?.id).toBe('siswa_stable_budi_2');
      expect(importedByNis.get('24004')?.id).toMatch(/^siswa_imp_/);
      expect(new Set(res.updated.daftarSiswa.map((s) => s.id)).size).toBe(4);

      // Pastikan seluruh riwayat nilai, bukti, remedial, & presensi Ani + Budi tetap terhubung ke ID stabilnya
      const aniNilai = res.updated.daftarNilai.find((n) => n.siswaId === 'siswa_stable_ani')!;
      expect(getFormatifScoreForTP(aniNilai.nilaiFormatif, tpList[0])).toBe(86);
      expect(aniNilai.nilaiSTS).toBe(85);
      expect(aniNilai.buktiAsesmenSubTP?.map((b) => b.id)).toContain('ev_ani_awal_1');

      const budiNilai = res.updated.daftarNilai.find((n) => n.siswaId === 'siswa_stable_budi')!;
      expect(budiNilai.riwayatRemedial?.length).toBe(1);
      expect(res.updated.daftarPresensi[0].statusMap['siswa_stable_ani']).toBe('I');
      expect(res.updated.daftarPresensi[0].statusMap['siswa_stable_budi']).toBe('S');

      // Pastikan sinkronisasi roster antar-mapel tidak pernah jatuh ke nama semata
      const crossMapelSync = syncKelasHarianWithClassRoster(
        { ...res.updated, dataSource: 'user_imported' },
        {
          schemaVersion: 2,
          updatedAt: new Date().toISOString(),
          daftarSiswa: res.updated.daftarSiswa,
          archivedSiswa: res.updated.archivedSiswa || [],
          isSimulated: false,
          dataSource: 'user_imported',
        },
        tpList
      );
      expect(crossMapelSync.synced.daftarSiswa.find((s) => s.nis === '24003')?.id).toBe(
        'siswa_stable_budi_2'
      );
    });

    it('fails safely on ambiguous name-only match (missing NIS/NISN), duplicate NIS/NISN, and identifier conflicts without silent replacement', () => {
      const existing = makeActualStudents();

      // A. Tanpa NIS & NISN tetapi namanya sama persis dengan siswa eksisting -> WAJIB ambigu & diblokir
      const nameOnlyRow: SiswaItem[] = [
        {
          id: 'siswa_imp_preview_1',
          noUrut: 1,
          nis: '',
          nisn: '',
          nama: 'Ani Lestari',
          jenisKelamin: 'P',
          statusAktif: 'aktif',
        },
      ];
      const ambigRes = resolveStudentRosterImport(nameOnlyRow, existing, { mode: 'replace' });
      expect(ambigRes.canApplySafely).toBe(false);
      expect(ambigRes.ambiguousRows).toHaveLength(1);
      expect(ambigRes.ambiguousRows[0].resolvedSiswa).toBeNull();
      expect(ambigRes.errors.length).toBeGreaterThan(0);

      // B. Duplikat NIS di dalam file impor
      const dupInFileRes = resolveStudentRosterImport(
        [
          { id: '', noUrut: 1, nis: '24001', nama: 'Ani Lestari', jenisKelamin: 'P', statusAktif: 'aktif' },
          { id: '', noUrut: 2, nis: '24001', nama: 'Ani Lain', jenisKelamin: 'P', statusAktif: 'aktif' },
        ],
        existing,
        { mode: 'replace' }
      );
      expect(dupInFileRes.canApplySafely).toBe(false);
      expect(dupInFileRes.duplicateCount).toBe(1);

      // C. Duplikat NIS pada data eksisting -> dianggap ambigu daripada memilih sembarangan
      const dupExistingPool: SiswaItem[] = [
        ...existing,
        {
          id: 'siswa_dup_exist',
          noUrut: 4,
          nis: '24001',
          nama: 'Ani Kembar NIS',
          jenisKelamin: 'P',
          statusAktif: 'aktif',
        },
      ];
      const ambigExistingRes = resolveStudentRosterImport(
        [{ id: '', noUrut: 1, nis: '24001', nama: 'Ani Lestari', jenisKelamin: 'P', statusAktif: 'aktif' }],
        dupExistingPool,
        { mode: 'replace' }
      );
      expect(ambigExistingRes.canApplySafely).toBe(false);
      expect(ambigExistingRes.ambiguousRows).toHaveLength(1);

      // D. Konflik pengidentifikasi: NIS milik Ani tapi NISN berbeda
      const conflictRes = resolveStudentRosterImport(
        [
          {
            id: '',
            noUrut: 1,
            nis: '24001',
            nisn: '9999999999',
            nama: 'Ani Lestari',
            jenisKelamin: 'P',
            statusAktif: 'aktif',
          },
        ],
        existing,
        { mode: 'replace' }
      );
      expect(conflictRes.canApplySafely).toBe(false);
      expect(conflictRes.conflictRows).toHaveLength(1);

      // E. Konflik silang siswaId vs nis milik dua siswa berbeda
      const crossConflictRes = resolveStudentRosterImport(
        [
          {
            id: 'siswa_stable_ani',
            noUrut: 1,
            nis: '24002',
            nama: 'Campuran ID Ani & NIS Budi',
            jenisKelamin: 'L',
            statusAktif: 'aktif',
          },
        ],
        existing,
        { mode: 'replace' }
      );
      expect(crossConflictRes.canApplySafely).toBe(false);
      expect(crossConflictRes.conflictRows).toHaveLength(1);

      // F. UI ImportSiswaModal menolak konflik & menonaktifkan tombol Terapkan
      const modalHtml = renderToStaticMarkup(
        React.createElement(ImportSiswaModal, {
          isOpen: true,
          onClose: () => {},
          onImport: () => {},
          currentCount: existing.length,
          rombelName: 'VIII A',
          existingStudents: existing,
        })
      );
      expect(modalHtml).toContain('Terapkan ke Kelas VIII A');
      expect(modalHtml).toContain('disabled=""');
    });
  });

  // =========================================================================
  // 3. LEDGER STRUCTURE, VALIDATION, PROVENANCE & LEGACY SYNC TESTS
  // =========================================================================
  describe('3. GradeRecapLedgerV2 Data Model, Validation, Auto-Score Protection & Idempotent Legacy Sync', () => {
    it('supports multiple assessments per TP, multi-TP assessments, multiple attempts, reassessment lineage, Excel provenance dedup, and preserves raw + max scores', () => {
      const profile = makeProfile();
      const tpList = makeTPList();
      const state = buildSeededKelasHarian(profile, tpList);
      const validSiswaIds = new Set(state.daftarSiswa.map((s) => s.id));
      const validTpIds = new Set(tpList.map((t) => t.id!));
      let ledger = createEmptyGradeRecapLedger(profile, '2026-11-25T10:00:00.000Z');

      // Multi-assessment untuk TP 1 + multi-TP proyek gabungan TP 1 & TP 2
      const aQuiz1: GradeAssessmentDefinition = {
        id: 'assess_quiz_tp1',
        title: 'Kuis Harian TP 1',
        category: 'formatif',
        tpIds: [tpList[0].id!],
        defaultMaxScore: 40,
        originType: 'manual_defined',
        createdAt: '2026-11-25T10:00:00.000Z',
        updatedAt: '2026-11-25T10:00:00.000Z',
      };
      const aMultiTpProject: GradeAssessmentDefinition = {
        id: 'assess_projek_gabungan',
        title: 'Proyek Pangkat & Akar',
        category: 'proyek',
        tpIds: [tpList[0].id!, tpList[1].id!],
        defaultMaxScore: 20,
        originType: 'manual_defined',
        createdAt: '2026-11-25T10:00:00.000Z',
        updatedAt: '2026-11-25T10:00:00.000Z',
      };
      const aExcelDaily: GradeAssessmentDefinition = {
        id: 'assess_excel_tugas1',
        title: 'Impor Excel Tugas Harian 1',
        category: 'formatif',
        tpIds: [tpList[0].id!],
        defaultMaxScore: 100,
        originType: 'excel_column',
        createdAt: '2026-11-25T10:00:00.000Z',
        updatedAt: '2026-11-25T10:00:00.000Z',
      };

      ledger = upsertGradeAssessment(ledger, aQuiz1, { validTpIds }).ledger;
      ledger = upsertGradeAssessment(ledger, aMultiTpProject, { validTpIds }).ledger;
      ledger = upsertGradeAssessment(ledger, aExcelDaily, { validTpIds }).ledger;

      // Attempt 1 (initial) dan Attempt 2 (reassessment) mempertahankan raw + max
      const quizInitial: GradeRecapRecord = {
        id: 'rec_budi_quiz_1',
        siswaId: 'siswa_stable_budi',
        contextScopeKey: ledger.context.scopeKey,
        assessmentId: aQuiz1.id,
        assessmentTitle: aQuiz1.title,
        attemptId: 'att_1',
        attemptRole: 'initial',
        attemptNumber: 1,
        rawScore: 24,
        maxScore: 40,
        tpIds: [tpList[0].id!],
        sourceType: 'manual',
        sourceRef: { module: 'manual_entry', sourceRecordId: 'manual_budi_q1_1' },
        scoreStatus: 'scored',
        createdAt: '2026-11-25T10:01:00.000Z',
        updatedAt: '2026-11-25T10:01:00.000Z',
      };
      const quizReassess: GradeRecapRecord = {
        id: 'rec_budi_quiz_2',
        siswaId: 'siswa_stable_budi',
        contextScopeKey: ledger.context.scopeKey,
        assessmentId: aQuiz1.id,
        assessmentTitle: aQuiz1.title,
        attemptId: 'att_2_reassess',
        attemptRole: 'reassessment',
        attemptNumber: 2,
        originalRecordId: 'rec_budi_quiz_1',
        rawScore: 36,
        maxScore: 40,
        tpIds: [tpList[0].id!],
        sourceType: 'manual',
        sourceRef: { module: 'manual_entry', sourceRecordId: 'manual_budi_q1_2' },
        scoreStatus: 'scored',
        createdAt: '2026-11-25T10:05:00.000Z',
        updatedAt: '2026-11-25T10:05:00.000Z',
      };
      const projRecord: GradeRecapRecord = {
        id: 'rec_budi_proj',
        siswaId: 'siswa_stable_budi',
        contextScopeKey: ledger.context.scopeKey,
        assessmentId: aMultiTpProject.id,
        assessmentTitle: aMultiTpProject.title,
        attemptId: 'att_1',
        attemptRole: 'initial',
        attemptNumber: 1,
        rawScore: 17,
        maxScore: 20,
        tpIds: [tpList[0].id!, tpList[1].id!],
        sourceType: 'manual',
        sourceRef: { module: 'manual_entry', sourceRecordId: 'manual_budi_proj' },
        scoreStatus: 'scored',
        createdAt: '2026-11-25T10:06:00.000Z',
        updatedAt: '2026-11-25T10:06:00.000Z',
      };

      const batchRes = recordGradeImportBatch(ledger, {
        id: 'batch_excel_1',
        contextScopeKey: ledger.context.scopeKey,
        fileName: 'rekap_tugas_viiia.xlsx',
        fileSha256: 'abc123sha',
        importedAt: '2026-11-25T10:10:00.000Z',
        totalRows: 2,
        acceptedRows: 1,
        skippedRows: 1,
        conflictRows: 0,
      });
      expect(batchRes.ok).toBe(true);
      ledger = batchRes.ledger;

      const excelRec: GradeRecapRecord = {
        id: buildExcelRecordId({
          importBatchId: 'batch_excel_1',
          siswaId: 'siswa_stable_budi',
          assessmentId: aExcelDaily.id,
          importRowKey: 'row_2',
        }),
        siswaId: 'siswa_stable_budi',
        contextScopeKey: ledger.context.scopeKey,
        assessmentId: aExcelDaily.id,
        assessmentTitle: aExcelDaily.title,
        attemptId: 'initial',
        attemptRole: 'initial',
        attemptNumber: 1,
        rawScore: 84,
        maxScore: 100,
        tpIds: [tpList[0].id!],
        sourceType: 'excel_import',
        sourceRef: { module: 'excel_import', sourceRecordId: 'batch_excel_1::row_2' },
        scoreStatus: 'scored',
        importBatchId: 'batch_excel_1',
        importRowKey: 'row_2',
        createdAt: '2026-11-25T10:10:00.000Z',
        updatedAt: '2026-11-25T10:10:00.000Z',
      };

      ledger = upsertGradeRecapRecord(ledger, quizInitial, { kelasHarian: state, validSiswaIds, validTpIds }).ledger;
      ledger = upsertGradeRecapRecord(ledger, quizReassess, { kelasHarian: state, validSiswaIds, validTpIds }).ledger;
      ledger = upsertGradeRecapRecord(ledger, projRecord, { kelasHarian: state, validSiswaIds, validTpIds }).ledger;
      const xls1 = upsertGradeRecapRecord(ledger, excelRec, { kelasHarian: state, validSiswaIds, validTpIds });
      expect(xls1.action).toBe('created');
      ledger = xls1.ledger;

      // Impor ulang Excel yang identik bersifat idempoten tanpa menduplikasi catatan
      const xlsDup = upsertGradeRecapRecord(
        ledger,
        { ...excelRec, id: 'rec_xls_reimport_diff_id' },
        { kelasHarian: state, validSiswaIds, validTpIds }
      );
      expect(xlsDup.ok).toBe(true);
      expect(xlsDup.action).toBe('unchanged');
      ledger = xlsDup.ledger;

      // Read-only overview memproyeksikan seluruh sumber dan multi-TP secara utuh
      const overview = buildReadOnlyLedgerStudentOverview(
        ledger,
        'siswa_stable_budi',
        state.daftarNilai.find((n) => n.siswaId === 'siswa_stable_budi')
      );
      expect(overview.records).toHaveLength(4);
      expect(overview.recordsByAssessmentId[aQuiz1.id]).toHaveLength(2);
      expect(overview.recordsByTpId[tpList[0].id!]).toHaveLength(4);
      expect(overview.recordsByTpId[tpList[1].id!]).toHaveLength(1);
      expect(overview.sourcesPresent).toEqual(expect.arrayContaining(['manual', 'excel_import']));
    });

    it('enforces all Section 9 validations, rejects binary payloads, protects verified auto-scores, and performs idempotent non-destructive legacy sync', () => {
      const profile = makeProfile();
      const tpList = makeTPList();
      const state = buildSeededKelasHarian(profile, tpList);
      const snapshotBeforeSync = JSON.stringify(state);
      const validSiswaIds = new Set(state.daftarSiswa.map((s) => s.id));
      const validTpIds = new Set(tpList.map((t) => t.id!));
      let ledger = createEmptyGradeRecapLedger(profile, '2026-11-25T11:00:00.000Z');

      // 1. Validasi asesmen maxScore <= 0
      const badAssess = validateGradeAssessmentDefinition({
        id: 'a_bad',
        title: 'Skala Nol',
        category: 'formatif',
        tpIds: [tpList[0].id!],
        defaultMaxScore: 0,
        originType: 'manual_defined',
        createdAt: '2026-11-25T11:00:00.000Z',
        updatedAt: '2026-11-25T11:00:00.000Z',
      });
      expect(badAssess.valid).toBe(false);
      expect(badAssess.errorCodes).toContain('INVALID_MAX_SCORE');

      // 2. Sinkronisasi dari KelasHarianData berjalan non-destruktif dan idempoten
      const sync1 = syncLegacyKelasHarianToLedger(ledger, state, tpList, {
        nowIso: '2026-11-25T11:01:00.000Z',
      });
      expect(sync1.skippedSimulated).toBe(false);
      expect(sync1.createdCount).toBeGreaterThanOrEqual(9); // 4 Ani + 4 Budi + 1 bukti Ani
      expect(JSON.stringify(state)).toBe(snapshotBeforeSync);
      ledger = sync1.ledger;

      // Pastikan tidak ada nilai kosong milik siswa ke-3 yang berubah menjadi 0
      expect(
        ledger.records.some((r) => r.siswaId === 'siswa_stable_budi_2')
      ).toBe(false);

      // Tambahkan catatan manual/excel pada asesmen terpisah, lalu sinkronisasi ulang harus mempertahankan semuanya + idempoten
      ledger = upsertGradeAssessment(ledger, {
        id: 'assess_excel_extra',
        title: 'Excel Ekstra',
        category: 'proyek',
        tpIds: [tpList[1].id!],
        defaultMaxScore: 50,
        originType: 'excel_column',
        createdAt: '2026-11-25T11:02:00.000Z',
        updatedAt: '2026-11-25T11:02:00.000Z',
      }).ledger;
      ledger = upsertGradeRecapRecord(
        ledger,
        {
          id: 'rec_manual_extra_1',
          siswaId: 'siswa_stable_budi',
          contextScopeKey: ledger.context.scopeKey,
          assessmentId: 'assess_excel_extra',
          attemptId: 'initial',
          attemptRole: 'initial',
          attemptNumber: 1,
          rawScore: 45,
          maxScore: 50,
          tpIds: [tpList[1].id!],
          sourceType: 'manual',
          sourceRef: { module: 'manual_entry', sourceRecordId: 'manual_extra_1' },
          scoreStatus: 'scored',
          createdAt: '2026-11-25T11:02:00.000Z',
          updatedAt: '2026-11-25T11:02:00.000Z',
        },
        { kelasHarian: state, validSiswaIds, validTpIds }
      ).ledger;

      const sync2 = syncLegacyKelasHarianToLedger(ledger, state, tpList, {
        nowIso: '2026-11-25T11:01:00.000Z',
      });
      expect(sync2.createdCount).toBe(0);
      expect(sync2.updatedCount).toBe(0);
      expect(sync2.removedStaleAutoCount).toBe(0);
      expect(sync2.ledger.records.some((r) => r.id === 'rec_manual_extra_1')).toBe(true);

      // 3. Perlindungan skor otomatis terverifikasi (Excel/manual dilarang menimpa internal_auto STS!)
      const conflictExcelOverAuto = upsertGradeRecapRecord(
        ledger,
        {
          id: 'rec_xls_overwrite_attempt',
          siswaId: 'siswa_stable_budi',
          contextScopeKey: ledger.context.scopeKey,
          assessmentId: 'assess_legacy_sts',
          attemptId: 'att_excel_override',
          attemptRole: 'initial',
          attemptNumber: 1,
          rawScore: 99,
          maxScore: 100,
          tpIds: [],
          sourceType: 'excel_import',
          sourceRef: { module: 'excel_import', sourceRecordId: 'b_ov::r1' },
          importBatchId: 'b_ov',
          importRowKey: 'r1',
          scoreStatus: 'scored',
          createdAt: '2026-11-25T11:05:00.000Z',
          updatedAt: '2026-11-25T11:05:00.000Z',
        },
        { kelasHarian: state, validSiswaIds, validTpIds }
      );
      expect(conflictExcelOverAuto.ok).toBe(false);
      expect(conflictExcelOverAuto.code).toBe('PROTECTED_AUTO_SCORE_CONFLICT');
      expect(conflictExcelOverAuto.conflictingRecordId).toBe(
        buildAutoRecordId({
          module: 'kelas_harian_sumatif',
          siswaId: 'siswa_stable_budi',
          assessmentId: 'assess_legacy_sts',
          attemptId: 'initial',
          sourceEntityId: 'sts',
        })
      );

      // Menghapus internal_auto secara langsung juga ditolak
      const delAutoRes = deleteGradeRecapRecord(ledger, conflictExcelOverAuto.conflictingRecordId!, {
        kelasHarian: state,
      });
      expect(delAutoRes.ok).toBe(false);
      expect(delAutoRes.code).toBe('PROTECTED_AUTO_SCORE_CONFLICT');

      // 4. Penolakan payload biner pada import batch & record
      const binaryBatch = recordGradeImportBatch(ledger, {
        id: 'batch_bin',
        contextScopeKey: ledger.context.scopeKey,
        fileName: 'data.xlsx',
        sheetName: 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' + 'A'.repeat(300),
        importedAt: '2026-11-25T11:06:00.000Z',
        totalRows: 1,
        acceptedRows: 0,
        skippedRows: 1,
        conflictRows: 0,
      });
      expect(binaryBatch.ok).toBe(false);
      expect(binaryBatch.code).toBe('BINARY_PAYLOAD_PROHIBITED');

      // 5. Semua penolakan validasi Section 9
      const validAssessIds = new Set(ledger.assessments.map((a) => a.id));
      const baseRec: GradeRecapRecord = {
        id: 'rec_val_test',
        siswaId: 'siswa_stable_budi',
        contextScopeKey: ledger.context.scopeKey,
        assessmentId: 'assess_excel_extra',
        attemptId: 'att_v1',
        attemptRole: 'initial',
        attemptNumber: 1,
        rawScore: 30,
        maxScore: 50,
        tpIds: [tpList[1].id!],
        sourceType: 'manual',
        sourceRef: { module: 'manual_entry', sourceRecordId: 'v1' },
        scoreStatus: 'scored',
        createdAt: '2026-11-25T11:07:00.000Z',
        updatedAt: '2026-11-25T11:07:00.000Z',
      };

      const checkCodes = (patch: Partial<GradeRecapRecord>, code: string) => {
        const res = validateGradeRecapRecord(
          { ...baseRec, ...patch },
          { validSiswaIds, validAssessmentIds: validAssessIds, validTpIds, expectedScopeKey: ledger.context.scopeKey }
        );
        expect(res.valid).toBe(false);
        expect(res.errorCodes).toContain(code);
      };

      checkCodes({ maxScore: 0 }, 'INVALID_MAX_SCORE');
      checkCodes({ maxScore: -10 }, 'INVALID_MAX_SCORE');
      checkCodes({ rawScore: -1 }, 'NEGATIVE_SCORE');
      checkCodes({ rawScore: 55, maxScore: 50 }, 'SCORE_EXCEEDS_MAX');
      checkCodes({ scoreStatus: 'absent', rawScore: 0 }, 'NON_SCORED_MUST_HAVE_NULL_SCORE');
      checkCodes({ scoreStatus: 'exempt', rawScore: 0 }, 'NON_SCORED_MUST_HAVE_NULL_SCORE');
      checkCodes({ scoreStatus: 'not_assessed', rawScore: 0 }, 'NON_SCORED_MUST_HAVE_NULL_SCORE');
      checkCodes({ siswaId: 'siswa_hantu_404' }, 'UNKNOWN_STUDENT_ID');
      checkCodes({ assessmentId: 'assess_hantu_404' }, 'UNKNOWN_ASSESSMENT_ID');
      checkCodes({ tpIds: ['tp_hantu_404'] }, 'UNKNOWN_TP_ID');
      checkCodes(
        { sourceType: 'internal_auto', sourceRef: { module: 'unverified_mod' as never, sourceRecordId: 'x' } },
        'UNVERIFIED_AUTO_SOURCE'
      );

      // absent / exempt / not_assessed dengan rawScore === null adalah VALID
      expect(
        validateGradeRecapRecord(
          { ...baseRec, scoreStatus: 'absent', rawScore: null },
          { validSiswaIds, validAssessmentIds: validAssessIds, validTpIds, expectedScopeKey: ledger.context.scopeKey }
        ).valid
      ).toBe(true);
    });
  });

  // =========================================================================
  // 4. PERSISTENCE, ISOLATION, BACKUP/RESTORE, QUOTA & CLOUD SYNC TESTS
  // =========================================================================
  describe('4. Persistence, Context Isolation, Backup/Restore, Quota Handling & Cloud Sync 3-Way Merge', () => {
    it('isolates ledger storage by school/year/rombel/mapel/semester, survives Backup/Restore, and explicitly guards QuotaExceededError & payload size limits', () => {
      const profileA = makeProfile({ rombelAktif: 'VIII A', semester: '1 (Ganjil)', mataPelajaranUtama: 'Matematika' });
      const profileB = makeProfile({ rombelAktif: 'VIII B', semester: '1 (Ganjil)', mataPelajaranUtama: 'Matematika' });
      const profileSem2 = makeProfile({ rombelAktif: 'VIII A', semester: '2 (Genap)', mataPelajaranUtama: 'Matematika' });
      const profileDiffSchool = makeProfile({ schoolId: 'sch_lain', rombelAktif: 'VIII A' });

      const keyA = buildGradeRecapLedgerStorageKey(profileA);
      const keyB = buildGradeRecapLedgerStorageKey(profileB);
      const keySem2 = buildGradeRecapLedgerStorageKey(profileSem2);
      const keyOther = buildGradeRecapLedgerStorageKey(profileDiffSchool);

      expect(keyA.startsWith(GRADE_RECAP_LEDGER_V2_PREFIX)).toBe(true);
      expect(new Set([keyA, keyB, keySem2, keyOther]).size).toBe(4);
      expect(V2_BACKUP_STORAGE_PREFIXES).toContain(GRADE_RECAP_LEDGER_V2_PREFIX);

      const ctxA = buildGradeAcademicContext(profileA);
      expect(ctxA.semesterCode).toBe('sem1');
      const ledgerA = upsertGradeAssessment(createEmptyGradeRecapLedger(profileA), {
        id: 'a_iso_1',
        title: 'Ujian Iso VIII A',
        category: 'sts',
        tpIds: [],
        defaultMaxScore: 100,
        originType: 'manual_defined',
        createdAt: '2026-11-25T12:00:00.000Z',
        updatedAt: '2026-11-25T12:00:00.000Z',
      }).ledger;

      saveSchoolProfile(profileA);
      const saveRes = saveGradeRecapLedger(profileA, ledgerA);
      expect(saveRes.ok).toBe(true);
      expect(getGradeRecapLedger(profileB)).toBeNull();
      expect(getGradeRecapLedger(profileSem2)).toBeNull();

      // Backup / Restore round-trip
      const backupJson = exportBackupDataJson();
      expect(backupJson).toContain(keyA);
      localStorage.clear();
      expect(getGradeRecapLedger(profileA)).toBeNull();
      const restoreRes = importBackupDataJson(backupJson);
      expect(restoreRes.success).toBe(true);
      const restored = getGradeRecapLedger(profileA);
      expect(restored).not.toBeNull();
      expect(restored!.assessments.map((a) => a.id)).toContain('a_iso_1');

      // Explicit payload limit guard (tanpa pemotongan diam-diam)
      const hugeRecords: GradeRecapRecord[] = Array.from({ length: 2400 }, (_, i) => ({
        id: `huge_${i}`,
        siswaId: 'siswa_stable_ani',
        contextScopeKey: keyA,
        assessmentId: 'a_iso_1',
        attemptId: `att_${i}`,
        attemptRole: 'initial',
        attemptNumber: 1,
        rawScore: 80,
        maxScore: 100,
        tpIds: [],
        sourceType: 'manual',
        sourceRef: { module: 'manual_entry', sourceRecordId: `m_${i}` },
        scoreStatus: 'scored',
        notes: 'Catatan panjang untuk menguji batas aman ukuran payload sinkronisasi '.repeat(5),
        createdAt: '2026-11-25T12:00:00.000Z',
        updatedAt: '2026-11-25T12:00:00.000Z',
      }));
      const oversized = saveGradeRecapLedger(profileA, {
        ...restored!,
        records: hugeRecords,
      });
      expect(oversized.ok).toBe(false);
      expect(oversized.code).toBe('WORKSPACE_PAYLOAD_LIMIT_EXCEEDED');
      expect((oversized.byteLength || 0)).toBeGreaterThan(MAX_SINGLE_LEDGER_BYTES);
      // Data sebelumnya tetap aman
      expect(getGradeRecapLedger(profileA)!.assessments).toHaveLength(1);

      // Explicit QuotaExceededError handling
      const origSetItem = localStorage.setItem.bind(localStorage);
      vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
        const err = new Error('Storage quota exceeded');
        err.name = 'QuotaExceededError';
        throw err;
      });
      const quotaFail = saveGradeRecapLedger(profileA, restored!);
      expect(quotaFail.ok).toBe(false);
      expect(quotaFail.code).toBe('STORAGE_QUOTA_EXCEEDED');
      vi.restoreAllMocks();
      origSetItem(keyA, JSON.stringify(restored));
    });

    it('syncs GradeRecapLedgerV2 via cloud push/pull round-trip and handles 409 three-way auto-merge & manual conflict resolution', async () => {
      const profile = makeProfile();
      const tpList = makeTPList();
      const lic = generateStagingLicenseCode('PRO', 'TESTRN01B');

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = typeof input === 'string' ? input : input.toString();
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (urlStr === '/api/cloud-sync') {
          const out = await invokeCloudSyncApi(body);
          return new Response(JSON.stringify(out.body), {
            status: out.statusCode,
            headers: { 'Content-Type': 'application/json', ...out.headers },
          });
        }
        if (urlStr === '/api/activate-license') {
          const out = await invokeActivateLicenseApi(body);
          return new Response(JSON.stringify(out.body), {
            status: out.statusCode,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`Unexpected fetch URL: ${urlStr}`);
      }) as typeof fetch;

      // Perangkat 1 mendorong baseline ke cloud
      saveSchoolProfile(profile);
      localStorage.setItem('asesmerdeka_device_id', 'DEV_RN01B_1');
      await licenseManager.verifyMayarLicenseOnline(lic);
      expect(licenseManager.activateLicense(lic).success).toBe(true);
      saveTeacherSyncPin('GURU123');

      const state = buildSeededKelasHarian(profile, tpList);
      let baseLedger = createEmptyGradeRecapLedger(profile, '2026-11-25T13:00:00.000Z');
      baseLedger = upsertGradeAssessment(baseLedger, {
        id: 'assess_shared_1',
        title: 'Kuis Kolaborasi',
        category: 'formatif',
        tpIds: [tpList[0].id!],
        defaultMaxScore: 100,
        originType: 'manual_defined',
        createdAt: '2026-11-25T13:00:00.000Z',
        updatedAt: '2026-11-25T13:00:00.000Z',
      }).ledger;
      baseLedger = upsertGradeRecapRecord(
        baseLedger,
        {
          id: 'rec_shared_budi',
          siswaId: 'siswa_stable_budi',
          contextScopeKey: baseLedger.context.scopeKey,
          assessmentId: 'assess_shared_1',
          attemptId: 'att_1',
          attemptRole: 'initial',
          attemptNumber: 1,
          rawScore: 70,
          maxScore: 100,
          tpIds: [tpList[0].id!],
          sourceType: 'manual',
          sourceRef: { module: 'manual_entry', sourceRecordId: 'shared_budi' },
          scoreStatus: 'scored',
          createdAt: '2026-11-25T13:00:00.000Z',
          updatedAt: '2026-11-25T13:00:00.000Z',
        },
        { kelasHarian: state }
      ).ledger;
      expect(saveGradeRecapLedger(profile, baseLedger).ok).toBe(true);

      const push1 = await pushWorkspaceToCloud(lic, 'GURU123');
      expect(push1.ok).toBe(true);

      // Perangkat 2 menarik snapshot lalu mengedit tanpa bentrok (record berbeda), sementara Perangkat 1 juga menambah record berbeda
      const ledgerKey = buildGradeRecapLedgerStorageKey(profile);
      const baseEntries = collectWorkspaceSyncEntries();
      const dev2Ledger = upsertGradeRecapRecord(
        baseLedger,
        {
          id: 'rec_dev2_only',
          siswaId: 'siswa_stable_budi_2',
          contextScopeKey: baseLedger.context.scopeKey,
          assessmentId: 'assess_shared_1',
          attemptId: 'att_1',
          attemptRole: 'initial',
          attemptNumber: 1,
          rawScore: 88,
          maxScore: 100,
          tpIds: [tpList[0].id!],
          sourceType: 'manual',
          sourceRef: { module: 'manual_entry', sourceRecordId: 'dev2_only' },
          scoreStatus: 'scored',
          createdAt: '2026-11-25T13:05:00.000Z',
          updatedAt: '2026-11-25T13:05:00.000Z',
        },
        { kelasHarian: state }
      ).ledger;
      const dev1LedgerDisjoint = upsertGradeRecapRecord(
        baseLedger,
        {
          id: 'rec_dev1_only',
          siswaId: 'siswa_stable_ani',
          contextScopeKey: baseLedger.context.scopeKey,
          assessmentId: 'assess_shared_1',
          attemptId: 'att_1',
          attemptRole: 'initial',
          attemptNumber: 1,
          rawScore: 93,
          maxScore: 100,
          tpIds: [tpList[0].id!],
          sourceType: 'manual',
          sourceRef: { module: 'manual_entry', sourceRecordId: 'dev1_only' },
          scoreStatus: 'scored',
          createdAt: '2026-11-25T13:06:00.000Z',
          updatedAt: '2026-11-25T13:06:00.000Z',
        },
        { kelasHarian: state }
      ).ledger;

      const autoMergeAnalysis = analyzeWorkspaceConflict(
        baseEntries,
        { ...baseEntries, [ledgerKey]: dev1LedgerDisjoint },
        { ...baseEntries, [ledgerKey]: dev2Ledger }
      );
      expect(autoMergeAnalysis.conflicts).toHaveLength(0);
      const mergedRecIds = (
        (autoMergeAnalysis.mergedEntries[ledgerKey] as { records: GradeRecapRecord[] }).records
      ).map((r) => r.id);
      expect(mergedRecIds).toEqual(
        expect.arrayContaining(['rec_shared_budi', 'rec_dev1_only', 'rec_dev2_only'])
      );

      // Uji 409 Conflict nyata melalui endpoint cloudSyncHandler ketika dua perangkat mengubah rec_shared_budi secara divergen
      // Simpan base lokal Perangkat 1 (rev 1, rawScore 70) sebelum Perangkat 2 mendorong pembaruan ke server
      const dev1BaseRevMap = localStorage.getItem('asesmerdeka_cloud_base_revision_map_v1');
      const dev1BaseSnapMap = localStorage.getItem('asesmerdeka_cloud_base_snapshot_map_v1');
      const dev1BaseHashMap = localStorage.getItem('asesmerdeka_cloud_base_entry_hashes_v1');

      const dev2ServerWinEntries = {
        ...baseEntries,
        [ledgerKey]: upsertGradeRecapRecord(
          baseLedger,
          { ...baseLedger.records[0], rawScore: 91, updatedAt: '2026-11-25T13:10:00.000Z' },
          { kelasHarian: state }
        ).ledger,
      };
      const serverPush = await pushWorkspaceToCloud(lic, 'GURU123', {
        entriesOverride: dev2ServerWinEntries,
      });
      expect(serverPush.ok).toBe(true);

      // Pulihkan base lokal Perangkat 1 (rev 1, rawScore 70) & ubah rec_shared_budi menjadi 65 -> HTTP 409 + conflict item granular
      if (dev1BaseRevMap !== null) {
        localStorage.setItem('asesmerdeka_cloud_base_revision_map_v1', dev1BaseRevMap);
      }
      if (dev1BaseSnapMap !== null) {
        localStorage.setItem('asesmerdeka_cloud_base_snapshot_map_v1', dev1BaseSnapMap);
      }
      if (dev1BaseHashMap !== null) {
        localStorage.setItem('asesmerdeka_cloud_base_entry_hashes_v1', dev1BaseHashMap);
      }

      const dev1ConflictLedger = upsertGradeRecapRecord(
        baseLedger,
        { ...baseLedger.records[0], rawScore: 65, updatedAt: '2026-11-25T13:12:00.000Z' },
        { kelasHarian: state }
      ).ledger;
      expect(saveGradeRecapLedger(profile, dev1ConflictLedger).ok).toBe(true);

      const push409 = await pushWorkspaceToCloud(lic, 'GURU123', {
        baseRevisionOverride: 1,
      });
      expect(push409.ok).toBe(false);
      expect(push409.conflict).toBe(true);
      expect(push409.statusCode).toBe(409);

      const pending = getPendingCloudConflict();
      expect(pending).not.toBeNull();
      const ledgerConflict = pending!.conflicts.find(
        (c) =>
          c.locator.kind === 'rekap_ledger_collection' &&
          c.locator.collection === 'records' &&
          c.locator.itemId === 'rec_shared_budi'
      );
      expect(ledgerConflict).toBeDefined();

      // Verifikasi applyConflictChoicesToMergedEntries & resolveCloudConflict memilih nilai server (91)
      const applied = applyConflictChoicesToMergedEntries(pending!, {
        [ledgerConflict!.id]: 'server',
      });
      const chosenRec = (
        (applied[ledgerKey] as { records: GradeRecapRecord[] }).records.find(
          (r) => r.id === 'rec_shared_budi'
        )
      );
      expect(chosenRec?.rawScore).toBe(91);

      const resolvedRes = await resolveCloudConflict('merge_safe', {
        choices: { [ledgerConflict!.id]: 'server' },
        allowDefaultForUnchosen: true,
      });
      expect(resolvedRes.ok).toBe(true);

      // Hapus localStorage lalu tarik ulang dari Cloud untuk memverifikasi round-trip pull penuh
      localStorage.clear();
      localStorage.setItem('asesmerdeka_device_id', 'DEV_RN01B_2');
      await licenseManager.verifyMayarLicenseOnline(lic);
      expect(licenseManager.activateLicense(lic).success).toBe(true);
      const pullRes = await pullWorkspaceFromCloud(lic, 'GURU123');
      expect(pullRes.ok).toBe(true);
      expect(pullRes.found).toBe(true);

      const pulledLedger = getGradeRecapLedger(profile);
      expect(pulledLedger).not.toBeNull();
      expect(
        pulledLedger!.records.find((r) => r.id === 'rec_shared_budi')?.rawScore
      ).toBe(91);
    });
  });
});
