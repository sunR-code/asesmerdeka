import JSZip from 'jszip';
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

import type { KelasHarianData, SiswaItem } from '../../types/kelasHarian';
import type { GradeAssessmentDefinition } from '../../types/gradeRecapLedger';
import {
  saveCustomTPList,
  type CustomTPItem,
  type SchoolProfile,
} from '../schoolProfileStorage';
import { computeNilaiAkhir, saveKelasHarianData } from '../kelasHarianStorage';
import {
  createEmptyGradeRecapLedger,
  getGradeRecapLedger,
  syncLegacyKelasHarianToLedger,
  upsertGradeAssessment,
} from '../gradeRecapLedger';
import { analyzeWorkspaceConflict } from '../cloudSyncManager';
import {
  loadRekapNilaiContextSnapshot,
  saveManualAssessmentDefinition,
  saveManualScoreBatch,
} from '../gradeRecapService';
import {
  createImmutableDefaultTPId,
  GRADE_RECAP_LEDGER_V2_PREFIX,
} from '../storageIdentity';
import {
  EXCEL_IMPORT_TEMPLATE_VERSION,
  EXCEL_NILAI_REQUIRED_COLUMNS,
  EXCEL_TEMPLATE_SHEET_NAMES,
  checkAssessmentExcelImportEligibility,
  generateExcelGradeTemplate,
} from '../gradeExcelTemplate';
import {
  commitExcelGradeImportBatch,
  parseAndValidateExcelGradeWorkbook,
} from '../gradeExcelImportService';
import {
  buildXlsxWorkbookBytes,
  parseXlsxWorkbookBytes,
  type XlsxWriteCell,
} from '../xlsxWorkbookCodec';

function makeProfile(overrides: Partial<SchoolProfile> = {}): SchoolProfile {
  return {
    schoolId: 'sch_rn04_xls',
    instansiDinas: 'Dinas Pendidikan Uji',
    namaSekolah: 'SMPN 4 Uji Excel',
    alamatSekolah: 'Jl. Cendekia No. 4',
    jenjang: 'SMP/MTs',
    kelasUtama: '8',
    rombelAktif: 'VIII A',
    daftarRombel: ['VIII A', 'VIII B'],
    mataPelajaranUtama: 'Matematika',
    namaGuru: 'Guru Excel, S.Pd.',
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

function makeRoster(): { active: SiswaItem[]; archived: SiswaItem[] } {
  return {
    active: [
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
    ],
    archived: [
      {
        id: 'stu_old',
        noUrut: 5,
        nis: '0099',
        nisn: '0099887700',
        nama: 'Siswa Pindah',
        jenisKelamin: 'L',
        statusAktif: 'pindah_rombel',
      },
    ],
  };
}

function makeKelasHarian(
  profile: SchoolProfile,
  tpList: CustomTPItem[],
  opts?: { finalizeFirstStudent?: boolean }
): KelasHarianData {
  const { active, archived } = makeRoster();
  return {
    rombel: profile.rombelAktif,
    mataPelajaran: profile.mataPelajaranUtama,
    semester: profile.semester,
    tahunAjaran: profile.tahunAjaran,
    isSimulated: false,
    dataSource: 'user_imported',
    verifiedActualAt: '2026-10-01T08:00:00.000Z',
    daftarSiswa: active,
    archivedSiswa: archived,
    daftarPresensi: [],
    daftarJurnal: [],
    daftarNilai: [
      {
        siswaId: 'stu_ani',
        nama: 'Ani Lestari',
        nis: '0045',
        nilaiFormatif: { [tpList[0].id]: 82 },
        nilaiSTS: 80,
        nilaiSAS: null,
        nilaiAkhir: 81,
        predikatKKTP: 'Baik',
        statusNilai: 'sebagian',
        statusRapor: opts?.finalizeFirstStudent ? 'final' : 'draf',
        deskripsiRapor: 'Baik',
      },
      ...active.slice(1).map((s) => ({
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
    ],
  };
}

function setupContextWithAssessment(opts?: {
  finalizeFirstStudent?: boolean;
  defaultMaxScore?: number;
  tpIndices?: number[];
  title?: string;
}) {
  const profile = makeProfile();
  const tpList = makeTPList(profile);
  saveCustomTPList(profile.mataPelajaranUtama, profile.kelasUtama, profile.semester, tpList, profile);
  const kh = makeKelasHarian(profile, tpList, {
    finalizeFirstStudent: opts?.finalizeFirstStudent,
  });
  saveKelasHarianData(profile, kh);

  const selectedTpIds = (opts?.tpIndices || [0, 1]).map((idx) => tpList[idx].id);
  const created = saveManualAssessmentDefinition({
    profile,
    kelasHarian: kh,
    tpList,
    nowIso: '2026-10-02T09:00:00.000Z',
    input: {
      title: opts?.title || 'Proyek Aljabar & Pythagoras',
      category: 'proyek',
      assessmentDate: '2026-10-10',
      tpIds: selectedTpIds,
      defaultMaxScore: opts?.defaultMaxScore ?? 100,
      contributesToFinalGrade: true,
    },
  });
  expect(created.ok).toBe(true);
  const assessment = created.assessment!;
  const snapshot = loadRekapNilaiContextSnapshot(profile);
  return { profile, tpList, kh, assessment, snapshot };
}

async function buildEditedWorkbookFromTemplate(params: {
  profile: SchoolProfile;
  snapshot: ReturnType<typeof loadRekapNilaiContextSnapshot>;
  assessment: GradeAssessmentDefinition;
  generatedAtIso?: string;
  editMetadata?: (rows: (string | number | XlsxWriteCell)[][]) => void;
  editNilaiRows?: (rows: (string | number | XlsxWriteCell)[][]) => void;
  omitSheetNames?: string[];
}): Promise<Uint8Array> {
  const tmpl = await generateExcelGradeTemplate({
    profile: params.profile,
    snapshot: params.snapshot,
    assessmentId: params.assessment.id,
    generatedAtIso: params.generatedAtIso || '2026-10-10T10:00:00.000Z',
  });
  expect(tmpl.ok).toBe(true);
  if (!tmpl.ok) throw new Error(tmpl.message);

  const mutableSheets = tmpl.spec.sheets
    .filter((s) => !(params.omitSheetNames || []).includes(s.name))
    .map((s) => {
      const clonedRows = s.rows.map((r) =>
        r.map((c) =>
          c !== null && typeof c === 'object' && 'value' in c ? { ...c } : c
        )
      );
      if (s.name === EXCEL_TEMPLATE_SHEET_NAMES.NILAI && params.editNilaiRows) {
        params.editNilaiRows(clonedRows as (string | number | XlsxWriteCell)[][]);
      }
      if (s.name === EXCEL_TEMPLATE_SHEET_NAMES.METADATA && params.editMetadata) {
        params.editMetadata(clonedRows as (string | number | XlsxWriteCell)[][]);
      }
      return {
        ...s,
        rows: clonedRows,
      };
    });

  return buildXlsxWorkbookBytes({ sheets: mutableSheets });
}

describe('TASK RN-04 — Excel Template Generation, Validation, Conflicts & Atomic Import', () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
  });

  it('A. Generates valid 3-sheet .xlsx template preserving active roster, text leading zeros, TP metadata, and XML safeguards', async () => {
    const { profile, snapshot, assessment } = setupContextWithAssessment({
      finalizeFirstStudent: true,
    });

    // Built-in automatic assessments must NOT be marked eligible for Excel import
    const legacyAssess = snapshot.ledger.assessments.find(
      (a) => a.originType === 'legacy_projected'
    )!;
    const autoCheck = checkAssessmentExcelImportEligibility({
      profile,
      snapshot,
      assessmentId: legacyAssess.id,
    });
    expect(autoCheck.eligible).toBe(false);
    expect(autoCheck.code).toBe('PROTECTED_ASSESSMENT_SOURCE');

    const tmplRes = await generateExcelGradeTemplate({
      profile,
      snapshot,
      assessmentId: assessment.id,
      generatedAtIso: '2026-10-10T10:00:00.000Z',
    });
    expect(tmplRes.ok).toBe(true);
    if (!tmplRes.ok) return;

    expect(tmplRes.eligibility.finalizedStudentCount).toBe(1);
    expect(tmplRes.eligibility.warnings.length).toBeGreaterThan(0);

    // Inspect parsed sheets
    const parsed = await parseXlsxWorkbookBytes(tmplRes.bytes, {
      fileName: tmplRes.fileName,
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.sheetNames).toEqual([
      EXCEL_TEMPLATE_SHEET_NAMES.PETUNJUK,
      EXCEL_TEMPLATE_SHEET_NAMES.NILAI,
      EXCEL_TEMPLATE_SHEET_NAMES.METADATA,
    ]);

    const nilaiSheet = parsed.sheetsByName.get(EXCEL_TEMPLATE_SHEET_NAMES.NILAI)!;
    // Header + 4 active students ONLY (stu_old archived MUST NOT be included!)
    expect(nilaiSheet.rows.length).toBe(5);
    const headers = Array.from(nilaiSheet.rows[0].cellsByColIndex.values()).map((c) => c.rawText);
    expect(headers).toEqual([...EXCEL_NILAI_REQUIRED_COLUMNS]);

    // Check leading zeros on first student row preserved as string
    const firstRow = nilaiSheet.rows[1];
    expect(firstRow.cellsByColIndex.get(0)?.rawText).toBe('stu_ani');
    expect(firstRow.cellsByColIndex.get(2)?.cellType).toBe('string');
    expect(firstRow.cellsByColIndex.get(2)?.rawText).toBe('0045');
    expect(firstRow.cellsByColIndex.get(3)?.cellType).toBe('string');
    expect(firstRow.cellsByColIndex.get(3)?.rawText).toBe('0011223301');
    // Score, status, notes start completely blank
    expect(firstRow.cellsByColIndex.get(4)?.cellType).toBe('empty');
    expect(firstRow.cellsByColIndex.get(5)?.rawText).toBe('');

    // Verify freeze pane, data validations, and @ text format inside actual OOXML zip
    const zip = await JSZip.loadAsync(tmplRes.bytes);
    const sheet2Xml = await zip.file('xl/worksheets/sheet2.xml')!.async('string');
    const stylesXml = await zip.file('xl/styles.xml')!.async('string');
    expect(sheet2Xml).toContain('<pane ySplit="1"');
    expect(sheet2Xml).toContain('type="decimal"');
    expect(sheet2Xml).toContain('&quot;scored,absent,exempt,not_assessed&quot;');
    expect(stylesXml).toContain('numFmtId="49"');
    expect(stylesXml).toContain('patternType="gray125"');

    // Verify Metadata sheet version & TPs
    const metaSheet = parsed.sheetsByName.get(EXCEL_TEMPLATE_SHEET_NAMES.METADATA)!;
    const metaKv = new Map<string, string>();
    for (const r of metaSheet.rows) {
      metaKv.set(r.cellsByColIndex.get(0)?.rawText || '', r.cellsByColIndex.get(1)?.rawText || '');
    }
    expect(metaKv.get('template_version')).toBe(EXCEL_IMPORT_TEMPLATE_VERSION);
    expect(metaKv.get('assessment_id')).toBe(assessment.id);
    expect(JSON.parse(metaKv.get('tp_ids') || '[]')).toEqual(assessment.tpIds);
  });

  it('B. Rejects corrupt, empty, oversized, wrong-extension, macro, external-link, missing-sheet, wrong-version, and formula workbooks', async () => {
    const { profile, snapshot, assessment } = setupContextWithAssessment();

    // 1. Empty 0-byte file
    const emptyPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: new Uint8Array(0),
      fileName: 'kosong.xlsx',
      profile,
      snapshot,
      targetAssessmentId: assessment.id,
    });
    expect(emptyPrev.workbookErrors[0]?.code).toBe('INVALID_WORKBOOK_STRUCTURE');

    // 2. Oversized (> 5 MB)
    const bigBytes = new Uint8Array(5 * 1024 * 1024 + 8);
    const bigPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: bigBytes,
      fileName: 'raksasa.xlsx',
      profile,
      snapshot,
      targetAssessmentId: assessment.id,
    });
    expect(bigPrev.workbookErrors[0]?.code).toBe('INVALID_WORKBOOK_STRUCTURE');
    expect(bigPrev.workbookErrors[0]?.message).toMatch(/5 MB/i);

    // 3. Macro-enabled extension (.xlsm) and unsupported (.csv)
    const dummyZipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]);
    const xlsmPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: dummyZipBytes,
      fileName: 'nilai.xlsm',
      profile,
      snapshot,
      targetAssessmentId: assessment.id,
    });
    expect(xlsmPrev.workbookErrors[0]?.message).toMatch(/makro/i);

    const csvPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: dummyZipBytes,
      fileName: 'nilai.csv',
      profile,
      snapshot,
      targetAssessmentId: assessment.id,
    });
    expect(csvPrev.workbookErrors[0]?.message).toMatch(/\.xlsx/i);

    // 4. Malformed non-ZIP bytes
    const corruptPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: new TextEncoder().encode('NOT_AN_XLSX_ARCHIVE'),
      fileName: 'korup.xlsx',
      profile,
      snapshot,
      targetAssessmentId: assessment.id,
    });
    expect(corruptPrev.workbookErrors[0]?.code).toBe('INVALID_WORKBOOK_STRUCTURE');

    // 5. Hidden VBA macro binary OR externalLinks inside .xlsx zip OR <!DOCTYPE XXE
    const baseTmpl = await generateExcelGradeTemplate({
      profile,
      snapshot,
      assessmentId: assessment.id,
    });
    if (!baseTmpl.ok) throw new Error('Expected template');

    const vbaZip = await JSZip.loadAsync(baseTmpl.bytes);
    vbaZip.file('xl/vbaProject.bin', new Uint8Array([1, 2, 3, 4]));
    const vbaBytes = await vbaZip.generateAsync({ type: 'uint8array' });
    const vbaParse = await parseXlsxWorkbookBytes(vbaBytes, { fileName: 'vba.xlsx' });
    expect(vbaParse.ok).toBe(false);
    if (!vbaParse.ok) expect(vbaParse.code).toBe('MACRO_WORKBOOK_NOT_SUPPORTED');

    const extZip = await JSZip.loadAsync(baseTmpl.bytes);
    extZip.file('xl/externalLinks/externalLink1.xml', '<externalLink/>');
    const extBytes = await extZip.generateAsync({ type: 'uint8array' });
    const extParse = await parseXlsxWorkbookBytes(extBytes, { fileName: 'ext.xlsx' });
    expect(extParse.ok).toBe(false);
    if (!extParse.ok) expect(extParse.code).toBe('EXTERNAL_LINKS_NOT_SUPPORTED');

    const xxeZip = await JSZip.loadAsync(baseTmpl.bytes);
    xxeZip.file(
      'xl/workbook.xml',
      '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><workbook/>'
    );
    const xxeBytes = await xxeZip.generateAsync({ type: 'uint8array' });
    const xxeParse = await parseXlsxWorkbookBytes(xxeBytes, { fileName: 'xxe.xlsx' });
    expect(xxeParse.ok).toBe(false);
    if (!xxeParse.ok) expect(xxeParse.code).toBe('UNSAFE_WORKBOOK_XML');

    // 6. Missing Metadata worksheet & missing required column & wrong version
    const noMetaBytes = await buildEditedWorkbookFromTemplate({
      profile,
      snapshot,
      assessment,
      omitSheetNames: [EXCEL_TEMPLATE_SHEET_NAMES.METADATA],
    });
    const noMetaPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: noMetaBytes,
      fileName: 'no_meta.xlsx',
      profile,
      snapshot,
      targetAssessmentId: assessment.id,
    });
    expect(noMetaPrev.workbookErrors[0]?.code).toBe('INVALID_WORKBOOK_STRUCTURE');

    const badColBytes = await buildEditedWorkbookFromTemplate({
      profile,
      snapshot,
      assessment,
      editNilaiRows: (rows) => {
        rows[0][4] = { value: 'kolom_salah', forceText: true };
      },
    });
    const badColPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: badColBytes,
      fileName: 'bad_col.xlsx',
      profile,
      snapshot,
      targetAssessmentId: assessment.id,
    });
    expect(badColPrev.workbookErrors[0]?.code).toBe('INVALID_WORKBOOK_STRUCTURE');

    const badVerBytes = await buildEditedWorkbookFromTemplate({
      profile,
      snapshot,
      assessment,
      editMetadata: (rows) => {
        const verRow = rows.find((r) => typeof r[0] === 'object' && r[0]?.value === 'template_version');
        if (verRow) verRow[1] = { value: 'legacy_v0', forceText: true };
      },
    });
    const badVerPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: badVerBytes,
      fileName: 'bad_ver.xlsx',
      profile,
      snapshot,
      targetAssessmentId: assessment.id,
    });
    expect(badVerPrev.workbookErrors[0]?.code).toBe('INVALID_TEMPLATE_VERSION');

    // 7. Formula cell injected into sheet2.xml (must NEVER accept cached <v>85</v>!)
    const formulaZip = await JSZip.loadAsync(baseTmpl.bytes);
    let sheet2 = await formulaZip.file('xl/worksheets/sheet2.xml')!.async('string');
    sheet2 = sheet2.replace(
      '<c r="E2" s="3"/>',
      '<c r="E2" s="3"><f>80+5</f><v>85</v></c>'
    );
    formulaZip.file('xl/worksheets/sheet2.xml', sheet2);
    const formulaBytes = await formulaZip.generateAsync({ type: 'uint8array' });
    const formulaPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: formulaBytes,
      fileName: 'formula.xlsx',
      profile,
      snapshot,
      targetAssessmentId: assessment.id,
    });
    expect(formulaPrev.summary.invalidRows).toBe(1);
    expect(formulaPrev.rows[0].errorCode).toBe('FORMULA_NOT_SUPPORTED');
    expect(formulaPrev.canCommitDefault).toBe(false);

    // Boolean cell in nilai column must also be rejected
    const boolZip = await JSZip.loadAsync(baseTmpl.bytes);
    let sheet2Bool = await boolZip.file('xl/worksheets/sheet2.xml')!.async('string');
    sheet2Bool = sheet2Bool.replace(
      '<c r="E2" s="3"/>',
      '<c r="E2" s="3" t="b"><v>1</v></c>'
    );
    boolZip.file('xl/worksheets/sheet2.xml', sheet2Bool);
    const boolPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: await boolZip.generateAsync({ type: 'uint8array' }),
      fileName: 'bool.xlsx',
      profile,
      snapshot,
      targetAssessmentId: assessment.id,
    });
    expect(boolPrev.rows[0].errorCode).toBe('INVALID_SCORE');
  });

  it('C & D. Enforces strict student identity checks (ID-only, no name-only matching, duplicate detection) and score/status decimal & zero rules', async () => {
    const { profile, snapshot, assessment } = setupContextWithAssessment({
      defaultMaxScore: 50,
    });

    // Test Identity failures across rows
    const identityBadBytes = await buildEditedWorkbookFromTemplate({
      profile,
      snapshot,
      assessment,
      editNilaiRows: (rows) => {
        // Row 2 (stu_ani): tampered name even though student_id exists -> STUDENT_IDENTITY_CONFLICT
        rows[1][1] = { value: 'Nama Palsu', forceText: true };
        rows[1][4] = 40;
        // Row 3 (stu_budi): valid Budi
        rows[2][4] = 35;
        // Row 4 (stu_citra): leading zero stripped on NIS ("0047" -> "47") -> STUDENT_IDENTITY_CONFLICT
        rows[3][2] = { value: '47', forceText: true };
        rows[3][4] = 30;
        // Row 5 (stu_dani): blank student_id even with correct name -> UNKNOWN_STUDENT_ID
        rows[4][0] = { value: '', forceText: true };
        rows[4][4] = 25;
        // Row 6: duplicate student_id 'stu_budi' -> DUPLICATE_STUDENT_ROW
        rows.push([
          { value: 'stu_budi', forceText: true },
          { value: 'Budi Santoso', forceText: true },
          { value: '0046', forceText: true },
          { value: '0011223302', forceText: true },
          38,
          'scored',
          '',
        ]);
        // Row 7: archived student ID -> UNKNOWN_STUDENT_ID
        rows.push([
          { value: 'stu_old', forceText: true },
          { value: 'Siswa Pindah', forceText: true },
          { value: '0099', forceText: true },
          { value: '0099887700', forceText: true },
          40,
          'scored',
          '',
        ]);
      },
    });

    const idPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: identityBadBytes,
      fileName: 'identitas.xlsx',
      profile,
      snapshot,
      targetAssessmentId: assessment.id,
    });

    expect(idPrev.rows.find((r) => r.rowNumber === 2)?.errorCode).toBe('STUDENT_IDENTITY_CONFLICT');
    expect(idPrev.rows.find((r) => r.rowNumber === 4)?.errorCode).toBe('STUDENT_IDENTITY_CONFLICT');
    expect(idPrev.rows.find((r) => r.rowNumber === 5)?.errorCode).toBe('UNKNOWN_STUDENT_ID');
    expect(idPrev.rows.find((r) => r.rowNumber === 6)?.errorCode).toBe('DUPLICATE_STUDENT_ROW');
    expect(idPrev.rows.find((r) => r.rowNumber === 7)?.errorCode).toBe('UNKNOWN_STUDENT_ID');
    expect(idPrev.summary.duplicateRows).toBe(1);
    expect(idPrev.canCommitDefault).toBe(false);

    // Duplicate NIS with different/unknown student ID
    const dupNisBytes = await buildEditedWorkbookFromTemplate({
      profile,
      snapshot,
      assessment,
      editNilaiRows: (rows) => {
        rows[1][4] = 40;
        // Overwrite Budi's NIS to collide with Ani's NIS "0045"
        rows[2][2] = { value: '0045', forceText: true };
        rows[2][4] = 35;
      },
    });
    const dupNisPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: dupNisBytes,
      fileName: 'dup_nis.xlsx',
      profile,
      snapshot,
      targetAssessmentId: assessment.id,
    });
    expect(dupNisPrev.rows.find((r) => r.rowNumber === 3)?.errorCode).toBe(
      'STUDENT_IDENTITY_CONFLICT'
    );

    // Valid decimal, comma decimal, explicit 0, blank skip, absent/exempt/not_assessed
    const validMixedBytes = await buildEditedWorkbookFromTemplate({
      profile,
      snapshot,
      assessment,
      editNilaiRows: (rows) => {
        // stu_ani: Indonesian comma decimal 45,5 / 50 (with blank status -> resolves to 'scored')
        rows[1][4] = { value: '45,5', forceText: true };
        rows[1][6] = { value: 'Sangat baik', forceText: true };
        // stu_budi: explicit numeric 0 + scored
        rows[2][4] = 0;
        rows[2][5] = { value: 'scored', forceText: true };
        rows[2][6] = { value: 'Nol sah', forceText: true };
        // stu_citra: absent with blank score
        rows[3][5] = { value: 'absent', forceText: true };
        // stu_dani: blank score + blank status -> skipped_blank (never becomes 0!)
      },
    });
    const validMixedPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: validMixedBytes,
      fileName: 'valid_mixed.xlsx',
      profile,
      snapshot,
      targetAssessmentId: assessment.id,
    });
    expect(validMixedPrev.canCommitDefault).toBe(true);
    expect(validMixedPrev.summary.validRows).toBe(3);
    expect(validMixedPrev.summary.skippedBlankRows).toBe(1);
    expect(validMixedPrev.rows[0].parsedScore).toBe(45.5);
    expect(validMixedPrev.rows[0].resolvedStatus).toBe('scored');
    expect(validMixedPrev.rows[1].parsedScore).toBe(0);
    expect(validMixedPrev.rows[1].resolvedStatus).toBe('scored');
    expect(validMixedPrev.rows[2].parsedScore).toBeNull();
    expect(validMixedPrev.rows[2].resolvedStatus).toBe('absent');
    expect(validMixedPrev.rows[3].outcome).toBe('skipped_blank');

    // Invalid scores & statuses: negative, above max, ambiguous thousands "1.000", blank+scored, numeric+absent, unknown status
    const scoreErrBytes = await buildEditedWorkbookFromTemplate({
      profile,
      snapshot,
      assessment,
      editNilaiRows: (rows) => {
        // negative
        rows[1][4] = -5;
        rows[1][5] = { value: 'scored', forceText: true };
        // ambiguous 1.000 text
        rows[2][4] = { value: '1.000', forceText: true };
        rows[2][5] = { value: 'scored', forceText: true };
        // missing score + scored
        rows[3][4] = null;
        rows[3][5] = { value: 'scored', forceText: true };
        // score provided + exempt
        rows[4][4] = 30;
        rows[4][5] = { value: 'exempt', forceText: true };
        // extra unknown status row for ani
        rows.push([
          { value: 'stu_x', forceText: true },
          { value: 'X', forceText: true },
          '',
          '',
          '',
          { value: 'hadir', forceText: true },
          '',
        ]);
      },
    });
    const scoreErrPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: scoreErrBytes,
      fileName: 'score_err.xlsx',
      profile,
      snapshot,
      targetAssessmentId: assessment.id,
    });
    expect(scoreErrPrev.rows[0].errorCode).toBe('INVALID_SCORE');
    expect(scoreErrPrev.rows[1].errorCode).toBe('INVALID_SCORE');
    expect(scoreErrPrev.rows[2].errorCode).toBe('INVALID_SCORE');
    expect(scoreErrPrev.rows[3].errorCode).toBe('INVALID_SCORE');
    expect(scoreErrPrev.canCommitDefault).toBe(false);

    // Unknown status for valid student row
    const badStatusBytes = await buildEditedWorkbookFromTemplate({
      profile,
      snapshot,
      assessment,
      editNilaiRows: (rows) => {
        rows[1][5] = { value: 'alpha', forceText: true };
      },
    });
    const badStatusPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: badStatusBytes,
      fileName: 'bad_status.xlsx',
      profile,
      snapshot,
      targetAssessmentId: assessment.id,
    });
    expect(badStatusPrev.rows[0].errorCode).toBe('INVALID_SCORE_STATUS');

    // Score exceeding maxScore (51 > 50)
    const exceedBytes = await buildEditedWorkbookFromTemplate({
      profile,
      snapshot,
      assessment,
      editNilaiRows: (rows) => {
        rows[1][4] = 51;
      },
    });
    const exceedPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: exceedBytes,
      fileName: 'exceed.xlsx',
      profile,
      snapshot,
      targetAssessmentId: assessment.id,
    });
    expect(exceedPrev.rows[0].errorCode).toBe('INVALID_SCORE');
  });

  it('E. Rejects mismatched academic context, wrong assessment ID, tampered metadata, wrong TP list, and unauthorized school access', async () => {
    const { profile, tpList, kh, assessment } = setupContextWithAssessment();

    // Create second assessment in same class
    const secondRes = saveManualAssessmentDefinition({
      profile,
      kelasHarian: kh,
      tpList,
      nowIso: '2026-10-03T09:00:00.000Z',
      input: {
        title: 'Kuis Kedua',
        category: 'formatif',
        tpIds: [tpList[0].id],
        defaultMaxScore: 100,
        contributesToFinalGrade: true,
      },
    });
    expect(secondRes.ok).toBe(true);
    const secondAssess = secondRes.assessment!;
    const updatedSnap = loadRekapNilaiContextSnapshot(profile);

    // Template generated for Assessment 1 uploaded into Assessment 2 -> ASSESSMENT_MISMATCH
    const assess1TemplateBytes = await buildEditedWorkbookFromTemplate({
      profile,
      snapshot: updatedSnap,
      assessment,
      editNilaiRows: (rows) => {
        rows[1][4] = 85;
      },
    });
    const wrongAssessPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: assess1TemplateBytes,
      fileName: 'wrong_assess.xlsx',
      profile,
      snapshot: updatedSnap,
      targetAssessmentId: secondAssess.id,
    });
    expect(wrongAssessPrev.workbookErrors[0]?.code).toBe('ASSESSMENT_MISMATCH');

    // Tampered subject / class / school / semester / tahun_ajaran
    for (const [metaKey, fakeVal] of [
      ['mata_pelajaran', 'IPA'],
      ['rombel', 'VIII B'],
      ['semester', '2 (Genap)'],
      ['tahun_ajaran', '2024/2025'],
      ['school_id', 'sch_other'],
    ] as const) {
      const tamperedBytes = await buildEditedWorkbookFromTemplate({
        profile,
        snapshot: updatedSnap,
        assessment,
        editMetadata: (rows) => {
          const targetRow = rows.find(
            (r) => typeof r[0] === 'object' && r[0]?.value === metaKey
          );
          if (targetRow) targetRow[1] = { value: fakeVal, forceText: true };
        },
      });
      const prev = await parseAndValidateExcelGradeWorkbook({
        bytes: tamperedBytes,
        fileName: `tamper_${metaKey}.xlsx`,
        profile,
        snapshot: updatedSnap,
        targetAssessmentId: assessment.id,
      });
      expect(prev.workbookErrors[0]?.code).toBe('ACADEMIC_CONTEXT_MISMATCH');
    }

    // Tampered tp_ids -> INVALID_TP_RELATIONSHIP
    const badTpBytes = await buildEditedWorkbookFromTemplate({
      profile,
      snapshot: updatedSnap,
      assessment,
      editMetadata: (rows) => {
        const tpRow = rows.find((r) => typeof r[0] === 'object' && r[0]?.value === 'tp_ids');
        if (tpRow) tpRow[1] = { value: JSON.stringify([tpList[0].id]), forceText: true };
      },
    });
    const badTpPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: badTpBytes,
      fileName: 'bad_tp.xlsx',
      profile,
      snapshot: updatedSnap,
      targetAssessmentId: assessment.id,
    });
    expect(badTpPrev.workbookErrors[0]?.code).toBe('INVALID_TP_RELATIONSHIP');

    // Unauthorized school check -> UNAUTHORIZED_CONTEXT
    const unauthPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: assess1TemplateBytes,
      fileName: 'unauth.xlsx',
      profile,
      snapshot: updatedSnap,
      targetAssessmentId: assessment.id,
      authorizedSchoolId: 'sch_intruder',
    });
    expect(unauthPrev.workbookErrors[0]?.code).toBe('UNAUTHORIZED_CONTEXT');
  });

  it('F. Enforces idempotency on duplicate files, source ownership locks (auto & manual), finalization lock, and auditable Excel-only replacement', async () => {
    const { profile, tpList, kh, assessment } = setupContextWithAssessment({
      finalizeFirstStudent: true,
    });

    // Save a manual score for Dani on `assessment`
    const manRes = saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: assessment.id,
      rows: [{ siswaId: 'stu_dani', scoreStatus: 'scored', rawScoreInput: '77' }],
    });
    expect(manRes.ok).toBe(true);

    // Step 1: Attempt conflicting import hitting Finalized (Ani) + Manual (Dani)
    const snap1 = loadRekapNilaiContextSnapshot(profile);
    const conflictBytes = await buildEditedWorkbookFromTemplate({
      profile,
      snapshot: snap1,
      assessment,
      editNilaiRows: (rows) => {
        rows[1][4] = 95; // Ani (Final) -> FINALIZED_SCORE_LOCKED
        rows[2][4] = 84; // Budi (Valid)
        rows[4][4] = 88; // Dani (Manual) -> SOURCE_RECORD_CONFLICT
      },
    });
    const conflictPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: conflictBytes,
      fileName: 'conflicts.xlsx',
      profile,
      snapshot: snap1,
      targetAssessmentId: assessment.id,
    });
    expect(conflictPrev.rows.find((r) => r.rawStudentId === 'stu_ani')?.errorCode).toBe(
      'FINALIZED_SCORE_LOCKED'
    );
    expect(conflictPrev.rows.find((r) => r.rawStudentId === 'stu_dani')?.errorCode).toBe(
      'SOURCE_RECORD_CONFLICT'
    );
    expect(conflictPrev.canCommitDefault).toBe(false);
    expect(conflictPrev.canCommitWithExcelReplace).toBe(false);

    // Atomic: blocked batch commits 0 records!
    const abortedCommit = commitExcelGradeImportBatch({
      preview: conflictPrev,
      profile,
      kelasHarian: kh,
      tpList,
      allowReplaceExistingExcel: true,
    });
    expect(abortedCommit.ok).toBe(false);
    expect(
      getGradeRecapLedger(profile)!.records.filter((r) => r.sourceType === 'excel_import')
    ).toHaveLength(0);

    // Step 2: Clean valid import for Budi (84) & Citra (exempt), leaving Ani (Final) and Dani (Manual) blank
    const validBytes1 = await buildEditedWorkbookFromTemplate({
      profile,
      snapshot: snap1,
      assessment,
      editNilaiRows: (rows) => {
        rows[2][4] = 84;
        rows[3][5] = { value: 'exempt', forceText: true };
      },
    });
    const validPrev1 = await parseAndValidateExcelGradeWorkbook({
      bytes: validBytes1,
      fileName: 'C:\\fakepath\\Nilai_Proyek_Batch1.xlsx',
      profile,
      snapshot: snap1,
      targetAssessmentId: assessment.id,
    });
    expect(validPrev1.sanitizedFileName).toBe('Nilai_Proyek_Batch1.xlsx');
    expect(validPrev1.canCommitDefault).toBe(true);

    const commit1 = commitExcelGradeImportBatch({
      preview: validPrev1,
      profile,
      kelasHarian: kh,
      tpList,
      actor: 'guru_excel',
      nowIso: '2026-10-11T10:00:00.000Z',
    });
    expect(commit1.ok).toBe(true);
    expect(commit1.acceptedCount).toBe(2);
    expect(commit1.batch?.id).toBeTruthy();
    expect(commit1.batch?.fileSha256).toBe(validPrev1.fileSha256);

    // Exact same file re-imported OR double-submit -> Idempotent DUPLICATE_IMPORT (0 duplicate records/batches)
    const snapAfter1 = loadRekapNilaiContextSnapshot(profile);
    const reimportPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: validBytes1,
      fileName: 'Nilai_Proyek_Batch1.xlsx',
      profile,
      snapshot: snapAfter1,
      targetAssessmentId: assessment.id,
    });
    expect(reimportPrev.isDuplicateImport).toBe(true);

    const doubleSubmit = commitExcelGradeImportBatch({
      preview: validPrev1,
      profile,
      kelasHarian: kh,
      tpList,
    });
    expect(doubleSubmit.ok).toBe(true);
    expect(doubleSubmit.idempotentNoOp).toBe(true);
    expect(doubleSubmit.code).toBe('DUPLICATE_IMPORT');
    expect(getGradeRecapLedger(profile)!.importBatches).toHaveLength(1);

    // Re-generated workbook at a different timestamp with identical scores -> new SHA-256, skipped_unchanged
    const sameContentBytes = await buildEditedWorkbookFromTemplate({
      profile,
      snapshot: snapAfter1,
      assessment,
      generatedAtIso: '2026-10-11T12:00:00.000Z',
      editNilaiRows: (rows) => {
        rows[2][4] = 84;
        rows[3][5] = { value: 'exempt', forceText: true };
      },
    });
    const sameContentPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: sameContentBytes,
      fileName: 'reexport_sama.xlsx',
      profile,
      snapshot: snapAfter1,
      targetAssessmentId: assessment.id,
    });
    expect(sameContentPrev.isDuplicateImport).toBe(false);
    expect(sameContentPrev.summary.skippedUnchangedRows).toBe(2);
    expect(sameContentPrev.summary.validRows).toBe(0);

    // Differing Excel record for Budi (84 -> 92): default commit blocked (SOURCE_RECORD_CONFLICT),
    // allowed only when allowReplaceExistingExcel === true while retaining previous value in auditTrail
    const updateExcelBytes = await buildEditedWorkbookFromTemplate({
      profile,
      snapshot: snapAfter1,
      assessment,
      editNilaiRows: (rows) => {
        rows[2][4] = 92;
      },
    });
    const updatePrev = await parseAndValidateExcelGradeWorkbook({
      bytes: updateExcelBytes,
      fileName: 'revisi_budi.xlsx',
      profile,
      snapshot: snapAfter1,
      targetAssessmentId: assessment.id,
    });
    expect(updatePrev.summary.replaceableExcelConflictRows).toBe(1);
    expect(updatePrev.canCommitDefault).toBe(false);
    expect(updatePrev.canCommitWithExcelReplace).toBe(true);

    const blockedReplace = commitExcelGradeImportBatch({
      preview: updatePrev,
      profile,
      kelasHarian: kh,
      tpList,
      allowReplaceExistingExcel: false,
    });
    expect(blockedReplace.ok).toBe(false);
    expect(blockedReplace.code).toBe('SOURCE_RECORD_CONFLICT');

    const confirmedReplace = commitExcelGradeImportBatch({
      preview: updatePrev,
      profile,
      kelasHarian: kh,
      tpList,
      allowReplaceExistingExcel: true,
      actor: 'guru_excel',
      nowIso: '2026-10-12T10:00:00.000Z',
    });
    expect(confirmedReplace.ok).toBe(true);
    expect(confirmedReplace.replacedCount).toBe(1);
    expect(
      confirmedReplace.ledger!.auditTrail.some((ev) =>
        ev.summary.includes('sebelumnya Dinilai (84 / 100)') && ev.summary.includes('baru Dinilai (92 / 100)')
      )
    ).toBe(true);

    // Automatic STS/SAS collision protection on direct Excel record slot attempt
    const snapProtected = loadRekapNilaiContextSnapshot(profile);
    const ledgerNow = getGradeRecapLedger(profile)!;
    const autoSts = snapProtected.ledger.assessments.find((a) => a.id === 'assess_legacy_sts')!;
    const checkAuto = checkAssessmentExcelImportEligibility({
      profile,
      snapshot: snapProtected,
      assessmentId: autoSts.id,
    });
    expect(checkAuto.eligible).toBe(false);
    expect(checkAuto.code).toBe('PROTECTED_ASSESSMENT_SOURCE');
    expect(ledgerNow.records.find((r) => r.siswaId === 'stu_dani' && r.sourceType === 'manual')?.rawScore).toBe(77);

    // Direct slot collision with an internal_auto record -> PROTECTED_AUTO_SCORE_CONFLICT
    const snapWithAutoSlot: typeof snapProtected = {
      ...snapProtected,
      ledger: {
        ...snapProtected.ledger,
        records: [
          ...snapProtected.ledger.records.filter(
            (r) => !(r.assessmentId === assessment.id && r.siswaId === 'stu_citra')
          ),
          {
            id: 'rec_auto_slot_citra',
            siswaId: 'stu_citra',
            contextScopeKey: snapProtected.academicContext.scopeKey,
            assessmentId: assessment.id,
            assessmentTitle: assessment.title,
            attemptId: 'initial',
            attemptRole: 'initial',
            attemptNumber: 1,
            rawScore: 81,
            maxScore: 100,
            tpIds: [...assessment.tpIds],
            sourceType: 'internal_auto',
            sourceRef: {
              module: 'kelas_harian_bukti',
              sourceRecordId: 'auto_citra_1',
            },
            scoreStatus: 'scored',
            createdAt: '2026-10-10T00:00:00.000Z',
            updatedAt: '2026-10-10T00:00:00.000Z',
          },
        ],
      },
    };
    const hitAutoBytes = await buildEditedWorkbookFromTemplate({
      profile,
      snapshot: snapWithAutoSlot,
      assessment,
      generatedAtIso: '2026-10-12T15:00:00.000Z',
      editNilaiRows: (rows) => {
        rows[3][4] = 90; // stu_citra colliding with internal_auto initial slot
      },
    });
    const hitAutoPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: hitAutoBytes,
      fileName: 'hit_auto.xlsx',
      profile,
      snapshot: snapWithAutoSlot,
      targetAssessmentId: assessment.id,
    });
    expect(hitAutoPrev.rows.find((r) => r.rawStudentId === 'stu_citra')?.errorCode).toBe(
      'PROTECTED_AUTO_SCORE_CONFLICT'
    );
    expect(hitAutoPrev.canCommitDefault).toBe(false);
    expect(hitAutoPrev.canCommitWithExcelReplace).toBe(false);
  });

  it('G & H. Guarantees atomic rollback on quota/concurrent errors, preserves Cloud Sync 3-way merge, and refreshes RN-02 subject & TP calculations', async () => {
    const { profile, tpList, kh, snapshot, assessment } = setupContextWithAssessment({
      defaultMaxScore: 50,
    });

    const validBytes = await buildEditedWorkbookFromTemplate({
      profile,
      snapshot,
      assessment,
      editNilaiRows: (rows) => {
        rows[2][4] = 45; // Budi: 45/50 = 90 across TP1 & TP2, counted ONCE for Subject Grade
        rows[3][4] = 0; // Citra: explicit 0/50 = 0
      },
    });
    const prev = await parseAndValidateExcelGradeWorkbook({
      bytes: validBytes,
      fileName: 'Batch_RN02_Test.xlsx',
      profile,
      snapshot,
      targetAssessmentId: assessment.id,
    });
    expect(prev.canCommitDefault).toBe(true);

    // 1. QuotaExceededError must fail cleanly with zero partial writes
    const origSetItem = globalThis.localStorage.setItem.bind(globalThis.localStorage);
    globalThis.localStorage.setItem = () => {
      const err = new Error('QuotaExceededError');
      err.name = 'QuotaExceededError';
      throw err;
    };
    const quotaFail = commitExcelGradeImportBatch({
      preview: prev,
      profile,
      kelasHarian: kh,
      tpList,
    });
    globalThis.localStorage.setItem = origSetItem;
    expect(quotaFail.ok).toBe(false);
    expect(quotaFail.code).toBe('STORAGE_QUOTA_EXCEEDED');
    expect(getGradeRecapLedger(profile)!.importBatches).toHaveLength(0);
    expect(
      getGradeRecapLedger(profile)!.records.filter((r) => r.sourceType === 'excel_import')
    ).toHaveLength(0);
    expect(getGradeRecapLedger(profile)!.records).toHaveLength(snapshot.ledger.records.length);

    // 2. Concurrent update detection between preview & commit
    const concurrentEdit = saveManualScoreBatch({
      profile,
      kelasHarian: kh,
      tpList,
      assessmentId: assessment.id,
      rows: [{ siswaId: 'stu_ani', scoreStatus: 'scored', rawScoreInput: '40' }],
    });
    expect(concurrentEdit.ok).toBe(true);
    const concurrentCommit = commitExcelGradeImportBatch({
      preview: prev,
      profile,
      kelasHarian: kh,
      tpList,
    });
    expect(concurrentCommit.ok).toBe(false);
    expect(concurrentCommit.code).toBe('CONCURRENT_MODIFICATION');

    // 3. Re-analyze after concurrent edit and commit cleanly
    const freshSnap = loadRekapNilaiContextSnapshot(profile);
    const freshPrev = await parseAndValidateExcelGradeWorkbook({
      bytes: validBytes,
      fileName: 'Batch_RN02_Test.xlsx',
      profile,
      snapshot: freshSnap,
      targetAssessmentId: assessment.id,
    });
    const okCommit = commitExcelGradeImportBatch({
      preview: freshPrev,
      profile,
      kelasHarian: kh,
      tpList,
      nowIso: '2026-10-14T08:00:00.000Z',
    });
    expect(okCommit.ok).toBe(true);
    expect(okCommit.batch?.fileSha256).toBeTruthy();
    // Ensure zero binary payload leaked anywhere into persisted ledger JSON
    const rawStoredLedger = JSON.stringify(getGradeRecapLedger(profile));
    expect(rawStoredLedger).not.toContain('PK\\u0003\\u0004');
    expect(rawStoredLedger).toContain('Batch_RN02_Test.xlsx');

    // 4. Verify RN-02 immediate recalculation without double-counting & without touching legacy computeNilaiAkhir
    const afterSnap = loadRekapNilaiContextSnapshot(profile);
    const budiSubj = afterSnap.subjectGrades.resultsByStudentId['stu_budi'];
    const budiTp1 = afterSnap.tpAchievements.studentResultsByStudentId['stu_budi'].resultsByTpId[tpList[0].id];
    const budiTp2 = afterSnap.tpAchievements.studentResultsByStudentId['stu_budi'].resultsByTpId[tpList[1].id];
    const citraSubj = afterSnap.subjectGrades.resultsByStudentId['stu_citra'];
    const daniSubj = afterSnap.subjectGrades.resultsByStudentId['stu_dani'];

    expect(budiSubj.includedAssessmentCount).toBe(1);
    expect(budiSubj.finalScore).toBe(90);
    expect(budiSubj.breakdown.find((b) => b.assessmentId === assessment.id)?.sourceType).toBe('excel_import');
    expect(budiTp1.achievementScore).toBe(90);
    expect(budiTp2.achievementScore).toBe(90);
    expect(citraSubj.finalScore).toBe(0);
    // Dani had blank Excel row -> remains null/missing!
    expect(daniSubj.finalScore).toBeNull();

    // Legacy Buku Nilai computeNilaiAkhir remains 100% untouched
    const legacyBudi = afterSnap.kelasHarian!.daftarNilai.find((n) => n.siswaId === 'stu_budi')!;
    expect(legacyBudi.nilaiAkhir).toBeNull();
    expect(
      computeNilaiAkhir(
        kh.daftarNilai[0].nilaiFormatif,
        kh.daftarNilai[0].nilaiSTS,
        kh.daftarNilai[0].nilaiSAS,
        tpList
      ).na
    ).toBe(81);

    // 5. Verify Cloud Sync 3-way merge cleanly merges Excel records + importBatches without conflict
    const ledgerKey = `${GRADE_RECAP_LEDGER_V2_PREFIX}${afterSnap.academicContext.scopeKey}`;
    const baseLedger = upsertGradeAssessment(
      syncLegacyKelasHarianToLedger(createEmptyGradeRecapLedger(profile, '2026-10-01T00:00:00.000Z'), kh, tpList).ledger,
      assessment
    ).ledger;
    const serverLedger = okCommit.ledger!;
    const mergeCheck = analyzeWorkspaceConflict(
      { [ledgerKey]: baseLedger },
      { [ledgerKey]: baseLedger },
      { [ledgerKey]: serverLedger }
    );
    expect(mergeCheck.conflicts).toHaveLength(0);
    const merged = mergeCheck.mergedEntries[ledgerKey] as typeof serverLedger;
    expect(merged.importBatches).toHaveLength(1);
    expect(merged.records.some((r) => r.sourceType === 'excel_import' && r.siswaId === 'stu_budi')).toBe(true);
  });
});
