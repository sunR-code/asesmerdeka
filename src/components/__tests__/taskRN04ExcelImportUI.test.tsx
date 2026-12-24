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

import type { KelasHarianData, SiswaItem } from '../../types/kelasHarian';
import {
  saveCustomTPList,
  type CustomTPItem,
  type SchoolProfile,
} from '../../utils/schoolProfileStorage';
import { saveKelasHarianData } from '../../utils/kelasHarianStorage';
import { createImmutableDefaultTPId } from '../../utils/storageIdentity';
import {
  loadRekapNilaiContextSnapshot,
  saveManualAssessmentDefinition,
  saveManualScoreBatch,
} from '../../utils/gradeRecapService';
import {
  EXCEL_TEMPLATE_SHEET_NAMES,
  generateExcelGradeTemplate,
} from '../../utils/gradeExcelTemplate';
import {
  commitExcelGradeImportBatch,
  parseAndValidateExcelGradeWorkbook,
} from '../../utils/gradeExcelImportService';
import {
  buildXlsxWorkbookBytes,
  type XlsxWriteCell,
} from '../../utils/xlsxWorkbookCodec';
import { RekapNilaiPage } from '../rekap/RekapNilaiPage';
import { RincianPenilaianTab } from '../rekap/RincianPenilaianTab';
import { RekapSiswaTab } from '../rekap/RekapSiswaTab';
import { ExcelImportModal } from '../rekap/ExcelImportModal';

function makeProfile(overrides: Partial<SchoolProfile> = {}): SchoolProfile {
  return {
    schoolId: 'sch_rn04_ui',
    instansiDinas: 'Dinas Pendidikan Uji',
    namaSekolah: 'SMPN 4 UI Excel',
    alamatSekolah: 'Jl. Merdeka No. 4',
    jenjang: 'SMP/MTs',
    kelasUtama: '8',
    rombelAktif: 'VIII A',
    daftarRombel: ['VIII A'],
    mataPelajaranUtama: 'Matematika',
    namaGuru: 'Guru UI, S.Pd.',
    nipGuru: '199001012020011004',
    namaKepalaSekolah: 'Kepala Sekolah, M.Pd.',
    nipKepalaSekolah: '197001011998011004',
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
  ];
}

function makeRoster(): SiswaItem[] {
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
  ];
}

function makeRealKelasHarian(profile: SchoolProfile): KelasHarianData {
  const daftarSiswa = makeRoster();
  return {
    rombel: profile.rombelAktif,
    mataPelajaran: profile.mataPelajaranUtama,
    semester: profile.semester,
    tahunAjaran: profile.tahunAjaran,
    isSimulated: false,
    dataSource: 'user_imported',
    verifiedActualAt: '2026-10-01T08:00:00.000Z',
    daftarSiswa,
    daftarPresensi: [],
    daftarJurnal: [],
    daftarNilai: daftarSiswa.map((s) => ({
      siswaId: s.id,
      nama: s.nama,
      nis: s.nis,
      nilaiFormatif: {},
      nilaiSTS: null,
      nilaiSAS: null,
      nilaiAkhir: null,
      predikatKKTP: 'Belum Dinilai' as const,
      statusNilai: 'belum_dinilai' as const,
      statusRapor: 'belum_lengkap' as const,
      deskripsiRapor: '',
    })),
  };
}

describe('TASK RN-04 — Excel Import UI Components & States', () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
  });

  it('1. RekapNilaiPage and RincianPenilaianTab expose Impor dari Excel entry points and handle zero eligible assessments safely', () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);
    const kh = makeRealKelasHarian(profile);
    saveKelasHarianData(profile, kh);

    const snapshot = loadRekapNilaiContextSnapshot(profile);

    const pageHtml = renderToStaticMarkup(
      <RekapNilaiPage
        schoolProfile={profile}
        onUpdateProfile={vi.fn()}
        onOpenClassModal={vi.fn()}
        onNavigateTab={vi.fn()}
        onToast={vi.fn()}
      />
    );
    expect(pageHtml).toContain('Impor dari Excel');

    const emptyAssessModalHtml = renderToStaticMarkup(
      <ExcelImportModal
        isOpen={true}
        snapshot={snapshot}
        onOpenCreateAssessment={vi.fn()}
        onImported={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(emptyAssessModalHtml).toContain('Belum Ada Penilaian Sasaran yang Dapat Diimpor');
    expect(emptyAssessModalHtml).toContain('Buat Penilaian Baru');
  });

  it('2. ExcelImportModal renders template-ready, validation error, valid preview, duplicate batch, source conflict, and success states', async () => {
    const profile = makeProfile();
    const tpList = makeTPList(profile);
    saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);
    const kh = makeRealKelasHarian(profile);
    saveKelasHarianData(profile, kh);

    const created = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      input: {
        title: 'Kuis Aljabar Terstruktur',
        category: 'formatif',
        tpIds: [tpList[0].id],
        defaultMaxScore: 100,
        contributesToFinalGrade: true,
      },
    });
    expect(created.ok).toBe(true);
    const assess = created.assessment!;
    const snapshot = loadRekapNilaiContextSnapshot(profile);

    // 2a. Template ready state
    const readyHtml = renderToStaticMarkup(
      <ExcelImportModal
        isOpen={true}
        snapshot={snapshot}
        initialAssessmentId={assess.id}
        onOpenCreateAssessment={vi.fn()}
        onImported={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(readyHtml).toContain('Impor Nilai dari Excel (.xlsx)');
    expect(readyHtml).toContain('Langkah 1 — Pilih Penilaian Sasaran');
    expect(readyHtml).toContain('Unduh Template Excel (.xlsx)');
    expect(readyHtml).toContain('Langkah 2 — Unggah Berkas Template yang Sudah Diisi');
    expect(readyHtml).toContain('Kuis Aljabar Terstruktur');

    // Prepare helper workbook bytes from template
    const tmpl = await generateExcelGradeTemplate({
      profile,
      snapshot,
      assessmentId: assess.id,
    });
    if (!tmpl.ok) throw new Error('Template expected');

    const cloneWithEdits = async (
      fn: (rows: (string | number | XlsxWriteCell)[][]) => void
    ): Promise<Uint8Array> => {
      const sheets = tmpl.spec.sheets.map((s) => {
        const rows = s.rows.map((r) =>
          r.map((c) => (c !== null && typeof c === 'object' && 'value' in c ? { ...c } : c))
        );
        if (s.name === EXCEL_TEMPLATE_SHEET_NAMES.NILAI) {
          fn(rows as (string | number | XlsxWriteCell)[][]);
        }
        return { ...s, rows };
      });
      return buildXlsxWorkbookBytes({ sheets });
    };

    // 2b. Validation errors state (invalid score 120 + unknown student)
    const errBytes = await cloneWithEdits((rows) => {
      rows[1][4] = 120;
      rows.push([
        { value: 'stu_alien', forceText: true },
        { value: 'Tamu Asing', forceText: true },
        '',
        '',
        80,
        'scored',
        '',
      ]);
    });
    const errPreview = await parseAndValidateExcelGradeWorkbook({
      bytes: errBytes,
      fileName: 'uji_error.xlsx',
      profile,
      snapshot,
      targetAssessmentId: assess.id,
    });
    const errModalHtml = renderToStaticMarkup(
      <ExcelImportModal
        isOpen={true}
        snapshot={snapshot}
        initialAssessmentId={assess.id}
        initialPreview={errPreview}
        onOpenCreateAssessment={vi.fn()}
        onImported={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(errModalHtml).toContain('INVALID_SCORE');
    expect(errModalHtml).toContain('UNKNOWN_STUDENT_ID');
    expect(errModalHtml).toContain('Masalah Identitas');

    // 2c. Valid preview & commit success + RincianPenilaianTab history & RekapSiswaTab source indicator
    saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: assess.id,
      rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '80' }],
    });
    const snapWithManual = loadRekapNilaiContextSnapshot(profile);

    // Valid workbook touching ONLY Budi (Ani blank skipped)
    const validBytes = await cloneWithEdits((rows) => {
      rows[2][4] = 88;
      rows[2][6] = { value: 'Bagus via Excel', forceText: true };
    });
    const validPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: validBytes,
      fileName: 'nilai_budi_valid.xlsx',
      profile,
      snapshot: snapWithManual,
      targetAssessmentId: assess.id,
    });
    const validModalHtml = renderToStaticMarkup(
      <ExcelImportModal
        isOpen={true}
        snapshot={snapWithManual}
        initialAssessmentId={assess.id}
        initialPreview={validPrev}
        onOpenCreateAssessment={vi.fn()}
        onImported={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(validModalHtml).toContain('Pratinjau Validasi Impor');
    expect(validModalHtml).toContain('Dilewati (Kosong)');
    expect(validModalHtml).toContain('Budi Santoso');
    expect(validModalHtml).toContain('Konfirmasi &amp; Impor Nilai');

    const commitRes = commitExcelGradeImportBatch({
      preview: validPrev,
      profile,
      kelasHarian: kh,
      tpList,
      nowIso: '2026-10-15T09:30:00.000Z',
    });
    expect(commitRes.ok).toBe(true);

    const successModalHtml = renderToStaticMarkup(
      <ExcelImportModal
        isOpen={true}
        snapshot={loadRekapNilaiContextSnapshot(profile)}
        initialAssessmentId={assess.id}
        initialPreview={validPrev}
        initialCommitResult={commitRes}
        onOpenCreateAssessment={vi.fn()}
        onImported={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(successModalHtml).toContain('Impor Nilai Excel Berhasil Disimpan');
    expect(successModalHtml).toContain(commitRes.batch!.id);

    // 2d. Duplicate batch & Source Conflict preview state
    const afterSnap = loadRekapNilaiContextSnapshot(profile);
    const dupPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: validBytes,
      fileName: 'nilai_budi_valid.xlsx',
      profile,
      snapshot: afterSnap,
      targetAssessmentId: assess.id,
    });
    const dupModalHtml = renderToStaticMarkup(
      <ExcelImportModal
        isOpen={true}
        snapshot={afterSnap}
        initialAssessmentId={assess.id}
        initialPreview={dupPrev}
        onOpenCreateAssessment={vi.fn()}
        onImported={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(dupModalHtml).toContain('DUPLICATE_IMPORT');

    // Source conflict: Ani manual conflict + Budi replaceable Excel conflict
    const conflictBytes = await cloneWithEdits((rows) => {
      rows[1][4] = 95; // collides with Ani manual
      rows[2][4] = 93; // differs from Budi existing Excel 88
    });
    const conflictPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: conflictBytes,
      fileName: 'revisi_konflik.xlsx',
      profile,
      snapshot: afterSnap,
      targetAssessmentId: assess.id,
    });
    const conflictModalHtml = renderToStaticMarkup(
      <ExcelImportModal
        isOpen={true}
        snapshot={afterSnap}
        initialAssessmentId={assess.id}
        initialPreview={conflictPrev}
        onOpenCreateAssessment={vi.fn()}
        onImported={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(conflictModalHtml).toContain('Konflik Manual');
    expect(conflictModalHtml).toContain('Konflik Excel Lama');
    expect(conflictModalHtml).toContain('SOURCE_RECORD_CONFLICT');

    // Replaceable Excel-only confirmation checkbox visible when manual conflict row left blank
    const replaceOnlyBytes = await cloneWithEdits((rows) => {
      rows[2][4] = 93;
    });
    const replaceOnlyPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: replaceOnlyBytes,
      fileName: 'revisi_excel_only.xlsx',
      profile,
      snapshot: afterSnap,
      targetAssessmentId: assess.id,
    });
    const replaceModalHtml = renderToStaticMarkup(
      <ExcelImportModal
        isOpen={true}
        snapshot={afterSnap}
        initialAssessmentId={assess.id}
        initialPreview={replaceOnlyPrev}
        onOpenCreateAssessment={vi.fn()}
        onImported={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(replaceModalHtml).toContain('Perbarui 1 catatan Impor Excel sebelumnya');

    // 2e. Verify RincianPenilaianTab shows Import History + Ada Nilai Impor Excel + Impor Excel CTA
    const rincianHtml = renderToStaticMarkup(
      <RincianPenilaianTab
        snapshot={afterSnap}
        onAddManualAssessment={vi.fn()}
        onEditManualAssessment={vi.fn()}
        onOpenScoreEntry={vi.fn()}
        onOpenExcelImport={vi.fn()}
        onDeleted={vi.fn()}
        onError={vi.fn()}
      />
    );
    expect(rincianHtml).toContain('Impor dari Excel');
    expect(rincianHtml).toContain('Ada Nilai Impor Excel');
    expect(rincianHtml).toContain('Riwayat Impor Excel (1)');
    expect(rincianHtml).toContain('nilai_budi_valid.xlsx');
    expect(rincianHtml).toContain('Selesai (Sebagian Dilewati)');

    // 2f. Verify RekapSiswaTab shows mixed header & Excel source indicator
    const rekapSiswaHtml = renderToStaticMarkup(
      <RekapSiswaTab
        snapshot={afterSnap}
        onInspectStudent={vi.fn()}
        onOpenScoreEntryForAssessment={vi.fn()}
      />
    );
    expect(rekapSiswaHtml).toContain('Manual + Excel');
    expect(rekapSiswaHtml).toContain('Excel');
  });
});
