import type {
  GradeAssessmentDefinition,
  GradeImportBatchRecord,
  GradeRecapLedgerV2,
  GradeRecapRecord,
  GradeScoreStatus,
} from '../types/gradeRecapLedger';
import type { KelasHarianData, SiswaItem } from '../types/kelasHarian';
import type { CustomTPItem, SchoolProfile } from './schoolProfileStorage';
import {
  buildExcelRecordId,
  createEmptyGradeRecapLedger,
  getGradeRecapLedger,
  recordGradeImportBatch,
  saveGradeRecapLedger,
  syncLegacyKelasHarianToLedger,
  upsertGradeRecapRecord,
} from './gradeRecapLedger';
import { isNilaiItemFinalized } from './gradeFinalizationGuard';
import { isKelasHarianSimulated } from './kelasHarianStorage';
import { pushWorkspaceToCloud } from './cloudSyncManager';
import { hashIdentifier32, resolveSchoolId } from './storageIdentity';
import {
  formatScoreStatusLabel,
  type RekapNilaiContextSnapshot,
} from './gradeRecapService';
import {
  checkAssessmentExcelImportEligibility,
  EXCEL_IMPORT_TEMPLATE_VERSION,
  EXCEL_NILAI_REQUIRED_COLUMNS,
  EXCEL_TEMPLATE_SHEET_NAMES,
} from './gradeExcelTemplate';
import {
  parseXlsxWorkbookBytes,
  type XlsxParsedCell,
  type XlsxParsedSheet,
} from './xlsxWorkbookCodec';

export type ExcelImportErrorCode =
  | 'INVALID_TEMPLATE_VERSION'
  | 'INVALID_WORKBOOK_STRUCTURE'
  | 'ACADEMIC_CONTEXT_MISMATCH'
  | 'ASSESSMENT_MISMATCH'
  | 'UNKNOWN_STUDENT_ID'
  | 'STUDENT_IDENTITY_CONFLICT'
  | 'DUPLICATE_STUDENT_ROW'
  | 'INVALID_SCORE'
  | 'INVALID_SCORE_STATUS'
  | 'FORMULA_NOT_SUPPORTED'
  | 'SOURCE_RECORD_CONFLICT'
  | 'PROTECTED_AUTO_SCORE_CONFLICT'
  | 'FINALIZED_SCORE_LOCKED'
  | 'DUPLICATE_IMPORT'
  | 'INVALID_TP_RELATIONSHIP'
  | 'UNAUTHORIZED_CONTEXT'
  | 'CONCURRENT_MODIFICATION'
  | 'SIMULATED_DATA_BLOCKED';

export interface ExcelImportWorkbookIssue {
  readonly code: ExcelImportErrorCode;
  readonly message: string;
  readonly sheetName?: string;
  readonly rowNumber?: number;
}

export type ExcelPreviewRowOutcome =
  | 'valid_new'
  | 'skipped_blank'
  | 'skipped_unchanged'
  | 'conflict_excel_replaceable'
  | 'conflict_blocked'
  | 'invalid';

export interface ExcelImportPreviewRow {
  readonly rowNumber: number;
  readonly rawStudentId: string;
  readonly rawStudentName: string;
  readonly rawNis: string;
  readonly rawNisn: string;
  readonly matchedStudent: SiswaItem | null;
  readonly rawScoreText: string;
  readonly rawStatusText: string;
  readonly notes: string;
  readonly resolvedStatus: GradeScoreStatus | null;
  readonly parsedScore: number | null;
  readonly outcome: ExcelPreviewRowOutcome;
  readonly errorCode?: ExcelImportErrorCode;
  readonly message: string;
  readonly existingRecordId?: string;
  readonly existingSourceType?: GradeRecapRecord['sourceType'];
  readonly existingSummary?: string;
}

export interface ExcelImportSummaryCounts {
  readonly totalRows: number;
  readonly validRows: number;
  readonly skippedRows: number;
  readonly skippedBlankRows: number;
  readonly skippedUnchangedRows: number;
  readonly invalidRows: number;
  readonly duplicateRows: number;
  readonly conflictRows: number;
  readonly replaceableExcelConflictRows: number;
  readonly blockedConflictRows: number;
}

export interface ExcelImportPreviewResult {
  readonly okToInspect: boolean;
  readonly assessment: GradeAssessmentDefinition | null;
  readonly scopeKey: string;
  readonly sanitizedFileName: string;
  readonly fileSha256: string;
  readonly contentFingerprint: string;
  readonly persistedLedgerUpdatedAt: string | null;
  readonly isDuplicateImport: boolean;
  readonly duplicateBatchRecord?: GradeImportBatchRecord;
  readonly workbookErrors: readonly ExcelImportWorkbookIssue[];
  readonly rows: readonly ExcelImportPreviewRow[];
  readonly summary: ExcelImportSummaryCounts;
  readonly canCommitDefault: boolean;
  readonly canCommitWithExcelReplace: boolean;
  readonly statusMessage: string;
}

export interface ExcelImportCommitResult {
  readonly ok: boolean;
  readonly idempotentNoOp?: boolean;
  readonly code?: ExcelImportErrorCode | string;
  readonly message: string;
  readonly ledger?: GradeRecapLedgerV2;
  readonly batch?: GradeImportBatchRecord;
  readonly acceptedCount: number;
  readonly replacedCount: number;
  readonly skippedCount: number;
  readonly cloudSyncTriggered: boolean;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * Pure TypeScript FIPS 180-4 SHA-256 hex digest (sinkron & deterministik di browser maupun Node).
 */
export function sha256Hex(bytes: Uint8Array): string {
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const bitLenHi = Math.floor((bytes.byteLength * 8) / 0x100000000);
  const bitLenLo = (bytes.byteLength * 8) >>> 0;
  const paddedLen = Math.ceil((bytes.byteLength + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.byteLength] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let t = 0; t < 16; t++) {
      w[t] = view.getUint32(offset + t * 4, false);
    }
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    let a = h[0];
    let b = h[1];
    let c = h[2];
    let d = h[3];
    let e = h[4];
    let f = h[5];
    let g = h[6];
    let hh = h[7];

    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + S1 + ch + SHA256_K[t] + w[t]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }

  let hex = '';
  for (let i = 0; i < 8; i++) {
    hex += h[i].toString(16).padStart(8, '0');
  }
  return hex;
}

export function sanitizeImportFileName(rawName: string): string {
  const base = (rawName || '').split(/[\\/]/).pop() || '';
  let clean = '';
  for (let i = 0; i < base.length; i++) {
    const code = base.charCodeAt(i);
    if (code >= 32 && code !== 127) {
      clean += base[i];
    }
  }
  const normalized = clean
    .replace(/[<>:"|?*]/g, '_')
    .trim()
    .slice(0, 120);
  return normalized || 'impor_nilai.xlsx';
}

export type StrictScoreParseResult =
  | { readonly kind: 'blank' }
  | { readonly kind: 'number'; readonly value: number; readonly rawDisplay: string }
  | { readonly kind: 'error'; readonly code: ExcelImportErrorCode; readonly message: string };

/**
 * Memvalidasi sel skor Excel secara ketat: menolak formula (`=`), error/boolean,
 * angka negatif, melampaui skor maksimal, dan pemisah ribuan ambigu (`1.000` / `1,000`),
 * sambil mendukung angka bulat, titik desimal (`85.5`), koma desimal Indonesia (`85,5`), dan nol (`0`).
 */
export function parseStrictExcelScoreCell(
  cell: XlsxParsedCell | undefined,
  maxScore: number
): StrictScoreParseResult {
  if (!cell || cell.cellType === 'empty') {
    return { kind: 'blank' };
  }
  if (cell.hasFormula || cell.cellType === 'formula') {
    return {
      kind: 'error',
      code: 'FORMULA_NOT_SUPPORTED',
      message: `Sel skor (${cell.ref}) berisi rumus Excel. Salin sebagai nilai angka biasa (Paste Values) terlebih dahulu.`,
    };
  }
  if (cell.cellType === 'boolean') {
    return {
      kind: 'error',
      code: 'INVALID_SCORE',
      message: `Sel skor (${cell.ref}) berisi logika ${cell.rawText}, bukan angka nilai.`,
    };
  }
  if (cell.cellType === 'error') {
    return {
      kind: 'error',
      code: 'INVALID_SCORE',
      message: `Sel skor (${cell.ref}) berisi galat Excel (${cell.rawText}).`,
    };
  }

  let parsedNum: number;
  const rawDisplay = cell.rawText.trim();

  if (cell.cellType === 'number') {
    if (cell.numericValue === null || !Number.isFinite(cell.numericValue)) {
      return {
        kind: 'error',
        code: 'INVALID_SCORE',
        message: `Nilai numerik pada sel (${cell.ref}) tidak valid.`,
      };
    }
    parsedNum = cell.numericValue;
  } else {
    if (!rawDisplay) return { kind: 'blank' };
    if (rawDisplay.startsWith('=')) {
      return {
        kind: 'error',
        code: 'FORMULA_NOT_SUPPORTED',
        message: `Sel skor (${cell.ref}) berisi teks rumus ("${rawDisplay}"). Salin nilai angkanya saja (Paste Values).`,
      };
    }

    const hasDot = rawDisplay.includes('.');
    const hasComma = rawDisplay.includes(',');
    if (hasDot && hasComma) {
      return {
        kind: 'error',
        code: 'INVALID_SCORE',
        message: `Format angka "${rawDisplay}" ambigu (mencampur titik dan koma). Gunakan satu pemisah desimal saja.`,
      };
    }
    if ((rawDisplay.match(/\./g) || []).length > 1 || (rawDisplay.match(/,/g) || []).length > 1) {
      return {
        kind: 'error',
        code: 'INVALID_SCORE',
        message: `Format angka "${rawDisplay}" ambigu (lebih dari satu tanda pemisah).`,
      };
    }
    if (!/^[+-]?\d+(?:[.,]\d+)?$/.test(rawDisplay)) {
      return {
        kind: 'error',
        code: 'INVALID_SCORE',
        message: `Nilai "${rawDisplay}" bukan angka valid.`,
      };
    }
    // Tolak pola pemisah ribuan 3 digit ambigu pada bilangan >= 1 (contoh 1.000 atau 1,000), namun izinkan 0.125 / 0,125 atau 85.5 / 85,25.
    if (/^[+-]?[1-9]\d*[.,]\d{3}$/.test(rawDisplay)) {
      return {
        kind: 'error',
        code: 'INVALID_SCORE',
        message: `Format angka "${rawDisplay}" ambigu antara desimal 3 angka di belakang koma atau pemisah ribuan. Gunakan angka tanpa pemisah ribuan.`,
      };
    }

    parsedNum = Number(rawDisplay.replace(',', '.'));
    if (!Number.isFinite(parsedNum)) {
      return {
        kind: 'error',
        code: 'INVALID_SCORE',
        message: `Nilai "${rawDisplay}" bukan angka berhingga.`,
      };
    }
  }

  parsedNum = Object.is(parsedNum, -0) ? 0 : parsedNum;

  if (parsedNum < 0) {
    return {
      kind: 'error',
      code: 'INVALID_SCORE',
      message: `Skor tidak boleh negatif (${parsedNum}).`,
    };
  }
  if (parsedNum > maxScore) {
    return {
      kind: 'error',
      code: 'INVALID_SCORE',
      message: `Skor (${parsedNum}) melebihi skor maksimal penilaian (${maxScore}).`,
    };
  }

  return {
    kind: 'number',
    value: parsedNum,
    rawDisplay: rawDisplay || String(parsedNum),
  };
}

function readCellText(cell: XlsxParsedCell | undefined): string {
  if (!cell || cell.cellType === 'empty') return '';
  if (cell.cellType === 'number' && cell.numericValue !== null) {
    return String(cell.numericValue);
  }
  return cell.rawText.trim();
}

function readMetadataMap(sheet: XlsxParsedSheet): {
  map: Map<string, string>;
  hasFormulaError?: ExcelImportWorkbookIssue;
} {
  const map = new Map<string, string>();
  for (const row of sheet.rows) {
    const keyCell = row.cellsByColIndex.get(0);
    const valCell = row.cellsByColIndex.get(1);
    if (keyCell?.hasFormula || valCell?.hasFormula) {
      return {
        map,
        hasFormulaError: {
          code: 'FORMULA_NOT_SUPPORTED',
          sheetName: sheet.name,
          rowNumber: row.rowNumber,
          message: `Sheet Metadata baris ${row.rowNumber} mengandung formula yang tidak diizinkan.`,
        },
      };
    }
    const key = readCellText(keyCell);
    const val = readCellText(valCell);
    if (key && key !== 'kunci_metadata') {
      map.set(key, val);
    }
  }
  return { map };
}

function summarizeExistingRecord(rec: GradeRecapRecord): string {
  if (rec.scoreStatus === 'scored') {
    return `Dinilai (${rec.rawScore ?? 0} / ${rec.maxScore})`;
  }
  return formatScoreStatusLabel(rec.scoreStatus);
}

function summarizeIncomingRecord(
  status: GradeScoreStatus,
  rawScore: number | null,
  maxScore: number
): string {
  if (status === 'scored') {
    return `Dinilai (${rawScore ?? 0} / ${maxScore})`;
  }
  return formatScoreStatusLabel(status);
}

function canonicalTpListSignature(tpIds: readonly string[]): string {
  return JSON.stringify([...tpIds].sort());
}

/**
 * Mengurai & memvalidasi penuh berkas Excel `.xlsx` yang diunggah terhadap
 * penilaian target dan konteks Rekap Nilai aktif tanpa mengubah storage.
 */
export async function parseAndValidateExcelGradeWorkbook(params: {
  bytes: Uint8Array;
  fileName: string;
  profile: SchoolProfile;
  snapshot: RekapNilaiContextSnapshot;
  targetAssessmentId: string;
  authorizedSchoolId?: string;
}): Promise<ExcelImportPreviewResult> {
  const { bytes, fileName, profile, snapshot, targetAssessmentId, authorizedSchoolId } = params;
  const sanitizedFileName = sanitizeImportFileName(fileName);
  const fileSha256 = sha256Hex(bytes);
  const ctx = snapshot.academicContext;
  const persistedAtRead = getGradeRecapLedger(profile)?.updatedAt ?? null;

  const buildEarlyFailure = (
    errors: ExcelImportWorkbookIssue[],
    assessment: GradeAssessmentDefinition | null = null
  ): ExcelImportPreviewResult => ({
    okToInspect: false,
    assessment,
    scopeKey: ctx.scopeKey,
    sanitizedFileName,
    fileSha256,
    contentFingerprint: sha256Hex(
      new TextEncoder().encode(`${ctx.scopeKey}|${targetAssessmentId}|invalid|${fileSha256}`)
    ),
    persistedLedgerUpdatedAt: persistedAtRead,
    isDuplicateImport: false,
    workbookErrors: errors,
    rows: [],
    summary: {
      totalRows: 0,
      validRows: 0,
      skippedRows: 0,
      skippedBlankRows: 0,
      skippedUnchangedRows: 0,
      invalidRows: 0,
      duplicateRows: 0,
      conflictRows: 0,
      replaceableExcelConflictRows: 0,
      blockedConflictRows: 0,
    },
    canCommitDefault: false,
    canCommitWithExcelReplace: false,
    statusMessage: errors[0]?.message || 'Berkas Excel tidak valid.',
  });

  // 1. Cek kelayakan penilaian target di aplikasi terlebih dahulu
  const eligibility = checkAssessmentExcelImportEligibility({
    profile,
    snapshot,
    assessmentId: targetAssessmentId,
    authorizedSchoolId,
  });

  if (!eligibility.eligible || !eligibility.assessment) {
    const mappedCode: ExcelImportErrorCode =
      eligibility.code === 'UNAUTHORIZED_CONTEXT'
        ? 'UNAUTHORIZED_CONTEXT'
        : eligibility.code === 'SIMULATED_DATA_BLOCKED'
        ? 'SIMULATED_DATA_BLOCKED'
        : eligibility.code === 'FINALIZED_SCORE_LOCKED'
        ? 'FINALIZED_SCORE_LOCKED'
        : eligibility.code === 'INVALID_TP_RELATIONSHIP'
        ? 'INVALID_TP_RELATIONSHIP'
        : eligibility.code === 'PROTECTED_ASSESSMENT_SOURCE'
        ? 'SOURCE_RECORD_CONFLICT'
        : 'ASSESSMENT_MISMATCH';
    return buildEarlyFailure([{ code: mappedCode, message: eligibility.message }], eligibility.assessment || null);
  }

  const targetAssessment = eligibility.assessment;

  // 2. Parse XML OOXML aman & terbatas
  const parseRes = await parseXlsxWorkbookBytes(bytes, {
    fileName: sanitizedFileName,
    targetSheetNames: [EXCEL_TEMPLATE_SHEET_NAMES.METADATA, EXCEL_TEMPLATE_SHEET_NAMES.NILAI],
  });
  if (!parseRes.ok) {
    return buildEarlyFailure(
      [{ code: 'INVALID_WORKBOOK_STRUCTURE', message: parseRes.message }],
      targetAssessment
    );
  }

  // Pastikan 3 worksheet resmi tersedia
  const missingSheets = [
    EXCEL_TEMPLATE_SHEET_NAMES.PETUNJUK,
    EXCEL_TEMPLATE_SHEET_NAMES.NILAI,
    EXCEL_TEMPLATE_SHEET_NAMES.METADATA,
  ].filter((name) => !parseRes.sheetNames.includes(name));

  if (missingSheets.length > 0) {
    return buildEarlyFailure(
      [
        {
          code: 'INVALID_WORKBOOK_STRUCTURE',
          message: `Struktur template tidak lengkap: sheet wajib tidak ditemukan (${missingSheets.join(', ')}). Gunakan template resmi AsesMerdeka.`,
        },
      ],
      targetAssessment
    );
  }

  const metaSheet = parseRes.sheetsByName.get(EXCEL_TEMPLATE_SHEET_NAMES.METADATA);
  const nilaiSheet = parseRes.sheetsByName.get(EXCEL_TEMPLATE_SHEET_NAMES.NILAI);
  if (!metaSheet || !nilaiSheet) {
    return buildEarlyFailure(
      [
        {
          code: 'INVALID_WORKBOOK_STRUCTURE',
          message: 'Worksheet Metadata atau Nilai tidak dapat dibaca.',
        },
      ],
      targetAssessment
    );
  }

  // 3. Validasi Metadata terhadap konteks aplikasi dan penilaian target (tidak pernah percaya metadata buta-buta)
  const metaRead = readMetadataMap(metaSheet);
  if (metaRead.hasFormulaError) {
    return buildEarlyFailure([metaRead.hasFormulaError], targetAssessment);
  }
  const meta = metaRead.map;
  const workbookErrors: ExcelImportWorkbookIssue[] = [];

  const tmplVersion = meta.get('template_version') || '';
  if (tmplVersion !== EXCEL_IMPORT_TEMPLATE_VERSION) {
    workbookErrors.push({
      code: 'INVALID_TEMPLATE_VERSION',
      sheetName: EXCEL_TEMPLATE_SHEET_NAMES.METADATA,
      message: tmplVersion
        ? `Versi template berkas ("${tmplVersion}") tidak cocok dengan versi aktif (${EXCEL_IMPORT_TEMPLATE_VERSION}). Unduh template terbaru.`
        : 'Versi template pada sheet Metadata kosong atau tidak ditemukan.',
    });
  }

  const requiredMetaKeys = [
    'school_id',
    'context_scope_key',
    'tahun_ajaran',
    'semester',
    'mata_pelajaran',
    'rombel',
    'assessment_id',
    'max_score',
    'tp_ids',
  ];
  const missingMeta = requiredMetaKeys.filter((k) => !meta.has(k));
  if (missingMeta.length > 0 && workbookErrors.length === 0) {
    workbookErrors.push({
      code: 'INVALID_WORKBOOK_STRUCTURE',
      sheetName: EXCEL_TEMPLATE_SHEET_NAMES.METADATA,
      message: `Metadata wajib tidak lengkap (${missingMeta.join(', ')}).`,
    });
  }

  if (workbookErrors.length === 0) {
    const mSchool = meta.get('school_id') || '';
    const mScope = meta.get('context_scope_key') || '';
    const mTahun = meta.get('tahun_ajaran') || '';
    const mSem = meta.get('semester') || '';
    const mMapel = meta.get('mata_pelajaran') || '';
    const mRombel = meta.get('rombel') || '';

    if (
      mSchool !== ctx.schoolId ||
      mScope !== ctx.scopeKey ||
      mTahun !== ctx.tahunAjaran ||
      mSem !== ctx.semester ||
      mMapel !== ctx.mataPelajaran ||
      mRombel !== ctx.rombel
    ) {
      workbookErrors.push({
        code: 'ACADEMIC_CONTEXT_MISMATCH',
        sheetName: EXCEL_TEMPLATE_SHEET_NAMES.METADATA,
        message: `Berkas Excel ini berasal dari konteks "${mMapel || '-'} · ${mRombel || '-'} · ${mSem || '-'} (${mTahun || '-'})", tidak cocok dengan konteks aktif "${ctx.mataPelajaran} · ${ctx.rombel} · ${ctx.semester} (${ctx.tahunAjaran})".`,
      });
    }

    const mAssessId = meta.get('assessment_id') || '';
    const mMaxScore = Number(meta.get('max_score'));
    if (
      mAssessId !== targetAssessment.id ||
      !Number.isFinite(mMaxScore) ||
      mMaxScore !== targetAssessment.defaultMaxScore
    ) {
      workbookErrors.push({
        code: 'ASSESSMENT_MISMATCH',
        sheetName: EXCEL_TEMPLATE_SHEET_NAMES.METADATA,
        message: `Berkas Excel tidak cocok dengan penilaian target "${targetAssessment.title}" (ID/skor maks pada Metadata berbeda). Pastikan Anda memilih penilaian dan file template yang sesuai.`,
      });
    }

    const rawTpJson = meta.get('tp_ids') || '';
    let parsedMetaTps: string[] | null = null;
    try {
      const candidate = JSON.parse(rawTpJson);
      if (Array.isArray(candidate) && candidate.every((x) => typeof x === 'string')) {
        parsedMetaTps = candidate;
      }
    } catch {
      parsedMetaTps = null;
    }

    if (
      !parsedMetaTps ||
      canonicalTpListSignature(parsedMetaTps) !== canonicalTpListSignature(targetAssessment.tpIds)
    ) {
      workbookErrors.push({
        code: 'INVALID_TP_RELATIONSHIP',
        sheetName: EXCEL_TEMPLATE_SHEET_NAMES.METADATA,
        message: `Daftar TP pada Metadata Excel tidak sesuai dengan konfigurasi TP penilaian "${targetAssessment.title}". Unduh ulang template terbaru.`,
      });
    }
  }

  // 4. Validasi header kolom worksheet Nilai
  const headerRow = nilaiSheet.rows.find((r) => r.rowNumber === 1) || nilaiSheet.rows[0];
  if (!headerRow) {
    workbookErrors.push({
      code: 'INVALID_WORKBOOK_STRUCTURE',
      sheetName: EXCEL_TEMPLATE_SHEET_NAMES.NILAI,
      rowNumber: 1,
      message: 'Sheet Nilai kosong tanpa baris header kolom.',
    });
  }

  const colIndexByName = new Map<string, number>();
  if (headerRow) {
    for (const [colIdx, cell] of headerRow.cellsByColIndex.entries()) {
      if (cell.hasFormula) {
        workbookErrors.push({
          code: 'FORMULA_NOT_SUPPORTED',
          sheetName: EXCEL_TEMPLATE_SHEET_NAMES.NILAI,
          rowNumber: 1,
          message: 'Baris header Sheet Nilai tidak boleh mengandung formula.',
        });
        continue;
      }
      const colName = readCellText(cell).toLowerCase();
      if (!colName) continue;
      if (colIndexByName.has(colName)) {
        workbookErrors.push({
          code: 'INVALID_WORKBOOK_STRUCTURE',
          sheetName: EXCEL_TEMPLATE_SHEET_NAMES.NILAI,
          rowNumber: 1,
          message: `Kolom "${colName}" muncul ganda pada header Sheet Nilai.`,
        });
      } else {
        colIndexByName.set(colName, colIdx);
      }
    }
    const missingCols = EXCEL_NILAI_REQUIRED_COLUMNS.filter((c) => !colIndexByName.has(c));
    if (missingCols.length > 0) {
      workbookErrors.push({
        code: 'INVALID_WORKBOOK_STRUCTURE',
        sheetName: EXCEL_TEMPLATE_SHEET_NAMES.NILAI,
        rowNumber: 1,
        message: `Kolom wajib pada Sheet Nilai tidak lengkap: ${missingCols.join(', ')}.`,
      });
    }
  }

  if (workbookErrors.length > 0) {
    return buildEarlyFailure(workbookErrors, targetAssessment);
  }

  // 5. Bangun indeks roster aktif dan catatan ledger eksisting untuk penilaian target
  const activeRoster = snapshot.activeStudents.filter(
    (s) => !s.statusAktif || s.statusAktif === 'aktif'
  );
  const activeById = new Map<string, SiswaItem>(activeRoster.map((s) => [s.id, s]));
  const archivedById = new Map<string, SiswaItem>(
    snapshot.archivedStudents.map((s) => [s.id, s])
  );

  // Indeks catatan awal yang menempati slot penilaian ini (atau slot internal_auto awal)
  const existingAutoSlotByStudent = new Map<string, GradeRecapRecord>();
  const existingNonAutoSlotByStudent = new Map<string, GradeRecapRecord>();
  for (const r of snapshot.ledger.records) {
    if (
      r.contextScopeKey !== ctx.scopeKey ||
      r.assessmentId !== targetAssessment.id ||
      (r.attemptId !== 'initial' && r.attemptRole !== 'initial')
    ) {
      continue;
    }
    if (r.sourceType === 'internal_auto') {
      existingAutoSlotByStudent.set(r.siswaId, r);
    } else if (!existingNonAutoSlotByStudent.has(r.siswaId)) {
      existingNonAutoSlotByStudent.set(r.siswaId, r);
    }
  }

  const cStuId = colIndexByName.get('student_id')!;
  const cNama = colIndexByName.get('nama_siswa')!;
  const cNis = colIndexByName.get('nis')!;
  const cNisn = colIndexByName.get('nisn')!;
  const cNilai = colIndexByName.get('nilai')!;
  const cStatus = colIndexByName.get('status')!;
  const cCatatan = colIndexByName.get('catatan')!;

  const seenStudentIdRow = new Map<string, number>();
  const seenNisRow = new Map<string, number>();
  const seenNisnRow = new Map<string, number>();

  const rows: ExcelImportPreviewRow[] = [];
  let validRows = 0;
  let skippedBlankRows = 0;
  let skippedUnchangedRows = 0;
  let invalidRows = 0;
  let duplicateRows = 0;
  let replaceableExcelConflictRows = 0;
  let blockedConflictRows = 0;

  for (const sheetRow of nilaiSheet.rows) {
    if (sheetRow.rowNumber <= 1) continue;

    const stuIdCell = sheetRow.cellsByColIndex.get(cStuId);
    const namaCell = sheetRow.cellsByColIndex.get(cNama);
    const nisCell = sheetRow.cellsByColIndex.get(cNis);
    const nisnCell = sheetRow.cellsByColIndex.get(cNisn);
    const scoreCell = sheetRow.cellsByColIndex.get(cNilai);
    const statusCell = sheetRow.cellsByColIndex.get(cStatus);
    const notesCell = sheetRow.cellsByColIndex.get(cCatatan);

    const anyFormulaCell = [
      stuIdCell,
      namaCell,
      nisCell,
      nisnCell,
      scoreCell,
      statusCell,
      notesCell,
    ].find((c) => Boolean(c?.hasFormula));

    const rawStuId = readCellText(stuIdCell);
    const rawNama = readCellText(namaCell);
    const rawNis = readCellText(nisCell);
    const rawNisn = readCellText(nisnCell);
    const rawScoreText = readCellText(scoreCell);
    const rawStatusText = readCellText(statusCell);
    const rawNotes = readCellText(notesCell);

    const completelyEmptyRow =
      !anyFormulaCell &&
      !rawStuId &&
      !rawNama &&
      !rawNis &&
      !rawNisn &&
      (!scoreCell || scoreCell.cellType === 'empty') &&
      !rawStatusText &&
      !rawNotes;

    if (completelyEmptyRow) {
      continue;
    }

    // Cek formula terlebih dahulu pada seluruh sel penting
    if (anyFormulaCell) {
      invalidRows += 1;
      rows.push({
        rowNumber: sheetRow.rowNumber,
        rawStudentId: rawStuId,
        rawStudentName: rawNama,
        rawNis,
        rawNisn,
        matchedStudent: activeById.get(rawStuId) || null,
        rawScoreText: rawScoreText || '=FORMULA',
        rawStatusText,
        notes: rawNotes,
        resolvedStatus: null,
        parsedScore: null,
        outcome: 'invalid',
        errorCode: 'FORMULA_NOT_SUPPORTED',
        message: `Sel ${anyFormulaCell.ref} mengandung formula Excel yang dilarang saat impor. Gunakan Paste Values.`,
      });
      continue;
    }

    // Validasi duplikasi NIS / NISN lintas baris (sekalipun ID tidak dikenal/berbeda)
    let nisDupError: string | null = null;
    if (rawNis) {
      const prevNisRow = seenNisRow.get(rawNis);
      if (prevNisRow !== undefined) {
        nisDupError = `NIS "${rawNis}" muncul ganda (sudah ada pada baris ${prevNisRow}).`;
      } else {
        seenNisRow.set(rawNis, sheetRow.rowNumber);
      }
    }
    let nisnDupError: string | null = null;
    if (rawNisn) {
      const prevNisnRow = seenNisnRow.get(rawNisn);
      if (prevNisnRow !== undefined) {
        nisnDupError = `NISN "${rawNisn}" muncul ganda (sudah ada pada baris ${prevNisnRow}).`;
      } else {
        seenNisnRow.set(rawNisn, sheetRow.rowNumber);
      }
    }

    // Pencocokan identitas OTORITATIF hanya via student_id (dilarang mencocokkan via nama saja)
    if (!rawStuId) {
      invalidRows += 1;
      rows.push({
        rowNumber: sheetRow.rowNumber,
        rawStudentId: '',
        rawStudentName: rawNama,
        rawNis,
        rawNisn,
        matchedStudent: null,
        rawScoreText,
        rawStatusText,
        notes: rawNotes,
        resolvedStatus: null,
        parsedScore: null,
        outcome: 'invalid',
        errorCode: 'UNKNOWN_STUDENT_ID',
        message: 'Kolom student_id kosong; sistem tidak mengizinkan pencocokan hanya berdasarkan nama.',
      });
      continue;
    }

    const firstRowForId = seenStudentIdRow.get(rawStuId);
    if (firstRowForId !== undefined) {
      duplicateRows += 1;
      invalidRows += 1;
      rows.push({
        rowNumber: sheetRow.rowNumber,
        rawStudentId: rawStuId,
        rawStudentName: rawNama,
        rawNis,
        rawNisn,
        matchedStudent: activeById.get(rawStuId) || null,
        rawScoreText,
        rawStatusText,
        notes: rawNotes,
        resolvedStatus: null,
        parsedScore: null,
        outcome: 'invalid',
        errorCode: 'DUPLICATE_STUDENT_ROW',
        message: `Siswa "${rawNama || rawStuId}" muncul lebih dari sekali (duplikat baris ${firstRowForId}).`,
      });
      continue;
    }
    seenStudentIdRow.set(rawStuId, sheetRow.rowNumber);

    const matchedStudent = activeById.get(rawStuId) || null;
    if (!matchedStudent) {
      const archivedMatch = archivedById.get(rawStuId);
      invalidRows += 1;
      rows.push({
        rowNumber: sheetRow.rowNumber,
        rawStudentId: rawStuId,
        rawStudentName: rawNama,
        rawNis,
        rawNisn,
        matchedStudent: null,
        rawScoreText,
        rawStatusText,
        notes: rawNotes,
        resolvedStatus: null,
        parsedScore: null,
        outcome: 'invalid',
        errorCode: 'UNKNOWN_STUDENT_ID',
        message: archivedMatch
          ? `student_id "${rawStuId}" (${archivedMatch.nama}) berstatus Arsip sehingga tidak dapat menerima nilai reguler.`
          : `student_id "${rawStuId}" tidak terdaftar dalam roster aktif kelas ${ctx.rombel}.`,
      });
      continue;
    }

    if (nisDupError || nisnDupError) {
      invalidRows += 1;
      rows.push({
        rowNumber: sheetRow.rowNumber,
        rawStudentId: rawStuId,
        rawStudentName: rawNama,
        rawNis,
        rawNisn,
        matchedStudent,
        rawScoreText,
        rawStatusText,
        notes: rawNotes,
        resolvedStatus: null,
        parsedScore: null,
        outcome: 'invalid',
        errorCode: 'STUDENT_IDENTITY_CONFLICT',
        message: nisDupError || nisnDupError || 'Duplikasi NIS/NISN antar baris.',
      });
      continue;
    }

    // Cross-check nama / NIS / NISN terhadap roster resmi (deteksi ID tertukar / nol depan hilang)
    const rosterNis = (matchedStudent.nis || '').trim();
    const rosterNisn = (matchedStudent.nisn || '').trim();
    const rosterNama = matchedStudent.nama.trim();

    if (rawNama && rawNama.toLowerCase() !== rosterNama.toLowerCase()) {
      invalidRows += 1;
      rows.push({
        rowNumber: sheetRow.rowNumber,
        rawStudentId: rawStuId,
        rawStudentName: rawNama,
        rawNis,
        rawNisn,
        matchedStudent,
        rawScoreText,
        rawStatusText,
        notes: rawNotes,
        resolvedStatus: null,
        parsedScore: null,
        outcome: 'invalid',
        errorCode: 'STUDENT_IDENTITY_CONFLICT',
        message: `Konflik identitas: nama pada Excel ("${rawNama}") tidak cocok dengan roster untuk ID ${rawStuId} ("${rosterNama}").`,
      });
      continue;
    }
    if (rawNis !== rosterNis && (rawNis !== '' || rosterNis !== '')) {
      invalidRows += 1;
      rows.push({
        rowNumber: sheetRow.rowNumber,
        rawStudentId: rawStuId,
        rawStudentName: rawNama,
        rawNis,
        rawNisn,
        matchedStudent,
        rawScoreText,
        rawStatusText,
        notes: rawNotes,
        resolvedStatus: null,
        parsedScore: null,
        outcome: 'invalid',
        errorCode: 'STUDENT_IDENTITY_CONFLICT',
        message: `Konflik NIS untuk ${rosterNama}: pada Excel "${rawNis || '(kosong)'}", sedangkan di roster "${rosterNis || '(kosong)'}". Pastikan nol di depan tetap terjaga.`,
      });
      continue;
    }
    if (rawNisn !== rosterNisn && (rawNisn !== '' || rosterNisn !== '')) {
      invalidRows += 1;
      rows.push({
        rowNumber: sheetRow.rowNumber,
        rawStudentId: rawStuId,
        rawStudentName: rawNama,
        rawNis,
        rawNisn,
        matchedStudent,
        rawScoreText,
        rawStatusText,
        notes: rawNotes,
        resolvedStatus: null,
        parsedScore: null,
        outcome: 'invalid',
        errorCode: 'STUDENT_IDENTITY_CONFLICT',
        message: `Konflik NISN untuk ${rosterNama}: pada Excel "${rawNisn || '(kosong)'}", sedangkan di roster "${rosterNisn || '(kosong)'}".`,
      });
      continue;
    }

    // Parse sel nilai & status
    const scoreParse = parseStrictExcelScoreCell(scoreCell, targetAssessment.defaultMaxScore);
    const normalizedStatusInput = rawStatusText.toLowerCase();

    if (scoreParse.kind === 'blank' && normalizedStatusInput === '') {
      skippedBlankRows += 1;
      rows.push({
        rowNumber: sheetRow.rowNumber,
        rawStudentId: rawStuId,
        rawStudentName: rawNama || rosterNama,
        rawNis,
        rawNisn,
        matchedStudent,
        rawScoreText: '',
        rawStatusText: '',
        notes: rawNotes,
        resolvedStatus: null,
        parsedScore: null,
        outcome: 'skipped_blank',
        message: 'Nilai & status kosong — baris dilewati (tidak menghasilkan angka 0).',
      });
      continue;
    }

    if (scoreParse.kind === 'error') {
      invalidRows += 1;
      rows.push({
        rowNumber: sheetRow.rowNumber,
        rawStudentId: rawStuId,
        rawStudentName: rawNama || rosterNama,
        rawNis,
        rawNisn,
        matchedStudent,
        rawScoreText,
        rawStatusText,
        notes: rawNotes,
        resolvedStatus: null,
        parsedScore: null,
        outcome: 'invalid',
        errorCode: scoreParse.code,
        message: scoreParse.message,
      });
      continue;
    }

    let resolvedStatus: GradeScoreStatus;
    if (normalizedStatusInput === '') {
      resolvedStatus = 'scored';
    } else if (
      normalizedStatusInput === 'scored' ||
      normalizedStatusInput === 'absent' ||
      normalizedStatusInput === 'exempt' ||
      normalizedStatusInput === 'not_assessed'
    ) {
      resolvedStatus = normalizedStatusInput;
    } else {
      invalidRows += 1;
      rows.push({
        rowNumber: sheetRow.rowNumber,
        rawStudentId: rawStuId,
        rawStudentName: rawNama || rosterNama,
        rawNis,
        rawNisn,
        matchedStudent,
        rawScoreText,
        rawStatusText,
        notes: rawNotes,
        resolvedStatus: null,
        parsedScore: null,
        outcome: 'invalid',
        errorCode: 'INVALID_SCORE_STATUS',
        message: `Status "${rawStatusText}" tidak dikenal. Gunakan salah satu: scored, absent, exempt, not_assessed.`,
      });
      continue;
    }

    let finalRawScore: number | null = null;
    if (resolvedStatus === 'scored') {
      if (scoreParse.kind === 'blank') {
        invalidRows += 1;
        rows.push({
          rowNumber: sheetRow.rowNumber,
          rawStudentId: rawStuId,
          rawStudentName: rawNama || rosterNama,
          rawNis,
          rawNisn,
          matchedStudent,
          rawScoreText,
          rawStatusText,
          notes: rawNotes,
          resolvedStatus,
          parsedScore: null,
          outcome: 'invalid',
          errorCode: 'INVALID_SCORE',
          message:
            'Status "scored" mewajibkan kolom nilai diisi angka (kosong tidak otomatis menjadi 0).',
        });
        continue;
      }
      finalRawScore = scoreParse.value;
    } else {
      if (scoreParse.kind === 'number') {
        invalidRows += 1;
        rows.push({
          rowNumber: sheetRow.rowNumber,
          rawStudentId: rawStuId,
          rawStudentName: rawNama || rosterNama,
          rawNis,
          rawNisn,
          matchedStudent,
          rawScoreText,
          rawStatusText,
          notes: rawNotes,
          resolvedStatus,
          parsedScore: null,
          outcome: 'invalid',
          errorCode: 'INVALID_SCORE',
          message: `Status "${resolvedStatus}" mewajibkan kolom nilai kosong (ditemukan nilai "${rawScoreText}").`,
        });
        continue;
      }
      finalRawScore = null;
    }

    // Proteksi status Final e-Rapor siswa
    if (isNilaiItemFinalized(snapshot.nilaiByStudentId[matchedStudent.id])) {
      blockedConflictRows += 1;
      rows.push({
        rowNumber: sheetRow.rowNumber,
        rawStudentId: rawStuId,
        rawStudentName: rosterNama,
        rawNis,
        rawNisn,
        matchedStudent,
        rawScoreText: finalRawScore !== null ? String(finalRawScore) : '',
        rawStatusText: resolvedStatus,
        notes: rawNotes,
        resolvedStatus,
        parsedScore: finalRawScore,
        outcome: 'conflict_blocked',
        errorCode: 'FINALIZED_SCORE_LOCKED',
        message: `Nilai/e-Rapor "${rosterNama}" sudah berstatus Final dan terkunci sehingga tidak dapat diubah via impor Excel.`,
      });
      continue;
    }

    // Deteksi bentrok sumber nilai & deduplikasi terhadap catatan eksisting
    const existingAuto = existingAutoSlotByStudent.get(matchedStudent.id);
    if (existingAuto) {
      blockedConflictRows += 1;
      rows.push({
        rowNumber: sheetRow.rowNumber,
        rawStudentId: rawStuId,
        rawStudentName: rosterNama,
        rawNis,
        rawNisn,
        matchedStudent,
        rawScoreText: finalRawScore !== null ? String(finalRawScore) : '',
        rawStatusText: resolvedStatus,
        notes: rawNotes,
        resolvedStatus,
        parsedScore: finalRawScore,
        outcome: 'conflict_blocked',
        errorCode: 'PROTECTED_AUTO_SCORE_CONFLICT',
        existingRecordId: existingAuto.id,
        existingSourceType: 'internal_auto',
        existingSummary: summarizeExistingRecord(existingAuto),
        message: `Dilindungi: siswa sudah memiliki Nilai Otomatis (${summarizeExistingRecord(existingAuto)}) yang tidak boleh ditimpa Excel.`,
      });
      continue;
    }

    const existingSlot = existingNonAutoSlotByStudent.get(matchedStudent.id);
    if (existingSlot) {
      if (existingSlot.sourceType === 'manual') {
        blockedConflictRows += 1;
        rows.push({
          rowNumber: sheetRow.rowNumber,
          rawStudentId: rawStuId,
          rawStudentName: rosterNama,
          rawNis,
          rawNisn,
          matchedStudent,
          rawScoreText: finalRawScore !== null ? String(finalRawScore) : '',
          rawStatusText: resolvedStatus,
          notes: rawNotes,
          resolvedStatus,
          parsedScore: finalRawScore,
          outcome: 'conflict_blocked',
          errorCode: 'SOURCE_RECORD_CONFLICT',
          existingRecordId: existingSlot.id,
          existingSourceType: 'manual',
          existingSummary: summarizeExistingRecord(existingSlot),
          message: `Konflik sumber nilai: siswa sudah memiliki nilai Input Manual (${summarizeExistingRecord(existingSlot)}). Impor Excel tidak menimpa data manual.`,
        });
        continue;
      }

      if (existingSlot.sourceType === 'excel_import') {
        const isSameContent =
          existingSlot.scoreStatus === resolvedStatus &&
          (existingSlot.rawScore ?? null) === (finalRawScore ?? null) &&
          existingSlot.maxScore === targetAssessment.defaultMaxScore &&
          (existingSlot.notes || '') === rawNotes &&
          canonicalTpListSignature(existingSlot.tpIds) ===
            canonicalTpListSignature(targetAssessment.tpIds);

        if (isSameContent) {
          skippedUnchangedRows += 1;
          rows.push({
            rowNumber: sheetRow.rowNumber,
            rawStudentId: rawStuId,
            rawStudentName: rosterNama,
            rawNis,
            rawNisn,
            matchedStudent,
            rawScoreText: finalRawScore !== null ? String(finalRawScore) : '',
            rawStatusText: resolvedStatus,
            notes: rawNotes,
            resolvedStatus,
            parsedScore: finalRawScore,
            outcome: 'skipped_unchanged',
            existingRecordId: existingSlot.id,
            existingSourceType: 'excel_import',
            existingSummary: summarizeExistingRecord(existingSlot),
            message: 'Sama persis dengan nilai impor Excel tersimpan — dilewati otomatis (idempoten).',
          });
        } else {
          replaceableExcelConflictRows += 1;
          rows.push({
            rowNumber: sheetRow.rowNumber,
            rawStudentId: rawStuId,
            rawStudentName: rosterNama,
            rawNis,
            rawNisn,
            matchedStudent,
            rawScoreText: finalRawScore !== null ? String(finalRawScore) : '',
            rawStatusText: resolvedStatus,
            notes: rawNotes,
            resolvedStatus,
            parsedScore: finalRawScore,
            outcome: 'conflict_excel_replaceable',
            errorCode: 'SOURCE_RECORD_CONFLICT',
            existingRecordId: existingSlot.id,
            existingSourceType: 'excel_import',
            existingSummary: summarizeExistingRecord(existingSlot),
            message: `Nilai impor Excel sebelumnya (${summarizeExistingRecord(existingSlot)}) berbeda dari berkas ini (${summarizeIncomingRecord(resolvedStatus, finalRawScore, targetAssessment.defaultMaxScore)}).`,
          });
        }
        continue;
      }
    }

    validRows += 1;
    rows.push({
      rowNumber: sheetRow.rowNumber,
      rawStudentId: rawStuId,
      rawStudentName: rosterNama,
      rawNis,
      rawNisn,
      matchedStudent,
      rawScoreText: finalRawScore !== null ? String(finalRawScore) : '',
      rawStatusText: resolvedStatus,
      notes: rawNotes,
      resolvedStatus,
      parsedScore: finalRawScore,
      outcome: 'valid_new',
      message: 'Valid & siap diimpor.',
    });
  }

  // Fingerprint logis isi penilaian + baris untuk idempotensi lintas generasi berkas
  const fingerprintPayload = JSON.stringify({
    v: EXCEL_IMPORT_TEMPLATE_VERSION,
    scopeKey: ctx.scopeKey,
    assessmentId: targetAssessment.id,
    maxScore: targetAssessment.defaultMaxScore,
    rows: rows
      .filter((r) => r.outcome !== 'skipped_blank')
      .map((r) => ({
        row: r.rowNumber,
        sid: r.matchedStudent?.id || r.rawStudentId,
        st: r.resolvedStatus,
        sc: r.parsedScore,
        nt: r.notes,
      })),
  });
  const contentFingerprint = sha256Hex(new TextEncoder().encode(fingerprintPayload));

  // Cek apakah file exact SHA-256 yang sama persis pernah dikomit sebelumnya
  const duplicateBatchRecord = snapshot.ledger.importBatches.find(
    (b) =>
      b.fileSha256 === fileSha256 &&
      (!b.assessmentId || b.assessmentId === targetAssessment.id)
  );
  const isDuplicateImport = Boolean(duplicateBatchRecord);

  const conflictRows = replaceableExcelConflictRows + blockedConflictRows;
  const skippedRows = skippedBlankRows + skippedUnchangedRows;
  const hasWritableRows = validRows > 0 || replaceableExcelConflictRows > 0;
  const hasHardBlockers = invalidRows > 0 || duplicateRows > 0 || blockedConflictRows > 0;

  const canCommitDefault =
    !isDuplicateImport &&
    !hasHardBlockers &&
    replaceableExcelConflictRows === 0 &&
    (validRows > 0 || (rows.length > 0 && skippedUnchangedRows === 0 && skippedBlankRows > 0));

  const canCommitWithExcelReplace =
    !isDuplicateImport &&
    !hasHardBlockers &&
    replaceableExcelConflictRows > 0 &&
    hasWritableRows;

  let statusMessage: string;
  if (isDuplicateImport) {
    statusMessage = `Berkas persis sama sudah pernah diimpor pada ${duplicateBatchRecord!.importedAt}. Pengunggahan ulang ini aman dan idempoten (tidak membuat data ganda).`;
  } else if (rows.length === 0) {
    statusMessage = 'Sheet Nilai belum memiliki baris data siswa apa pun.';
  } else if (hasHardBlockers) {
    statusMessage = `Impor ditahan: ditemukan ${invalidRows} baris bermasalah/tidak valid dan ${blockedConflictRows} bentrok terproteksi. Perbaiki berkas Excel agar impor aman secara keseluruhan (all-or-nothing).`;
  } else if (replaceableExcelConflictRows > 0) {
    statusMessage = `${validRows} baris baru siap diimpor dan ${replaceableExcelConflictRows} baris berbeda dari nilai Impor Excel sebelumnya. Centang konfirmasi pembaruan Excel jika ingin memperbarui.`;
  } else if (validRows === 0 && skippedUnchangedRows > 0) {
    statusMessage = `Seluruh ${skippedUnchangedRows} baris bernilai sama persis dengan data Impor Excel tersimpan (sudah mutakhir, tidak ada perubahan).`;
  } else if (validRows === 0 && skippedBlankRows > 0) {
    statusMessage = `Seluruh ${skippedBlankRows} baris masih kosong (tidak ada nilai maupun status untuk disimpan).`;
  } else {
    statusMessage = `${validRows} baris siap disimpan (${skippedRows} baris dilewati) tanpa galat.`;
  }

  return {
    okToInspect: true,
    assessment: targetAssessment,
    scopeKey: ctx.scopeKey,
    sanitizedFileName,
    fileSha256,
    contentFingerprint,
    persistedLedgerUpdatedAt: persistedAtRead,
    isDuplicateImport,
    duplicateBatchRecord,
    workbookErrors: [],
    rows,
    summary: {
      totalRows: rows.length,
      validRows,
      skippedRows,
      skippedBlankRows,
      skippedUnchangedRows,
      invalidRows,
      duplicateRows,
      conflictRows,
      replaceableExcelConflictRows,
      blockedConflictRows,
    },
    canCommitDefault,
    canCommitWithExcelReplace,
    statusMessage,
  };
}

/**
 * Menyimpan batch impor nilai Excel secara atomik (all-or-nothing): memvalidasi ulang
 * otorisasi, status finalisasi, kepemilikan sumber, dan konkurensi sebelum menulis
 * ke LocalStorage V2 tepat satu kali dan memicu Cloud Sync otomatis.
 */
export function commitExcelGradeImportBatch(params: {
  preview: ExcelImportPreviewResult;
  profile: SchoolProfile;
  kelasHarian: KelasHarianData | null;
  tpList: readonly CustomTPItem[];
  allowReplaceExistingExcel?: boolean;
  actor?: string;
  deviceId?: string;
  nowIso?: string;
  authorizedSchoolId?: string;
}): ExcelImportCommitResult {
  const { preview, profile, kelasHarian, tpList } = params;
  const allowReplace = params.allowReplaceExistingExcel === true;
  const activeSchoolId = resolveSchoolId(profile);

  if (params.authorizedSchoolId && params.authorizedSchoolId !== activeSchoolId) {
    return {
      ok: false,
      code: 'UNAUTHORIZED_CONTEXT',
      message: 'Akses ditolak: identitas sekolah/workspace tidak cocok.',
      acceptedCount: 0,
      replacedCount: 0,
      skippedCount: 0,
      cloudSyncTriggered: false,
    };
  }

  if (!kelasHarian || isKelasHarianSimulated(kelasHarian)) {
    return {
      ok: false,
      code: 'SIMULATED_DATA_BLOCKED',
      message:
        'Belum ada kelas dengan roster siswa nyata pada konteks ini (atau masih memakai data simulasi).',
      acceptedCount: 0,
      replacedCount: 0,
      skippedCount: 0,
      cloudSyncTriggered: false,
    };
  }

  if (!preview.assessment || preview.workbookErrors.length > 0) {
    return {
      ok: false,
      code: preview.workbookErrors[0]?.code || 'INVALID_WORKBOOK_STRUCTURE',
      message: preview.workbookErrors[0]?.message || 'Pratinjau impor tidak valid.',
      acceptedCount: 0,
      replacedCount: 0,
      skippedCount: 0,
      cloudSyncTriggered: false,
    };
  }

  // Cek idempotensi double-submit lebih dahulu agar pengulangan persis sama tetap idempoten,
  // lalu cek konkurensi agar perubahan lain di antara preview & commit tetap tertahan.
  const latestPersisted = getGradeRecapLedger(profile);
  const existingDuplicate = latestPersisted?.importBatches.find(
    (b) =>
      b.fileSha256 === preview.fileSha256 &&
      (!b.assessmentId || b.assessmentId === preview.assessment!.id)
  );
  if (preview.isDuplicateImport || existingDuplicate) {
    return {
      ok: true,
      idempotentNoOp: true,
      code: 'DUPLICATE_IMPORT',
      message: 'Berkas persis sama sudah tercatat sebelumnya; tidak ada duplikasi nilai atau batch baru.',
      ledger: latestPersisted ?? undefined,
      batch: existingDuplicate || preview.duplicateBatchRecord,
      acceptedCount: 0,
      replacedCount: 0,
      skippedCount: preview.summary.totalRows,
      cloudSyncTriggered: false,
    };
  }

  if ((latestPersisted?.updatedAt ?? null) !== preview.persistedLedgerUpdatedAt) {
    return {
      ok: false,
      code: 'CONCURRENT_MODIFICATION',
      message:
        'Data nilai kelas telah berubah setelah berkas dianalisis. Muat ulang analisis berkas sebelum menyimpan agar tidak menimpa perubahan terbaru.',
      acceptedCount: 0,
      replacedCount: 0,
      skippedCount: 0,
      cloudSyncTriggered: false,
    };
  }

  const nowIso = params.nowIso || new Date().toISOString();
  const baseLedger =
    latestPersisted ??
    createEmptyGradeRecapLedger(profile, kelasHarian.verifiedActualAt || nowIso);

  let workingLedger = syncLegacyKelasHarianToLedger(baseLedger, kelasHarian, [...tpList], {
    includeSimulated: false,
    actor: params.actor,
    deviceId: params.deviceId,
    nowIso,
  }).ledger;

  if (workingLedger.context.scopeKey !== preview.scopeKey) {
    return {
      ok: false,
      code: 'ACADEMIC_CONTEXT_MISMATCH',
      message: 'Konteks aktif berubah sejak pratinjau dibuat. Ulangi unggah pada konteks yang sesuai.',
      acceptedCount: 0,
      replacedCount: 0,
      skippedCount: 0,
      cloudSyncTriggered: false,
    };
  }

  // Aturan all-or-nothing sebelum memproses baris
  if (
    preview.summary.invalidRows > 0 ||
    preview.summary.duplicateRows > 0 ||
    preview.summary.blockedConflictRows > 0
  ) {
    return {
      ok: false,
      code:
        preview.rows.find((r) => r.errorCode)?.errorCode || 'INVALID_WORKBOOK_STRUCTURE',
      message:
        'Batch dibatalkan seluruhnya karena masih terdapat baris bermasalah atau bentrok sumber terproteksi.',
      acceptedCount: 0,
      replacedCount: 0,
      skippedCount: 0,
      cloudSyncTriggered: false,
    };
  }

  if (preview.summary.replaceableExcelConflictRows > 0 && !allowReplace) {
    return {
      ok: false,
      code: 'SOURCE_RECORD_CONFLICT',
      message:
        'Terdapat perubahan terhadap nilai Impor Excel sebelumnya. Berikan konfirmasi eksplisit apabila ingin mengganti catatan Excel lama.',
      acceptedCount: 0,
      replacedCount: 0,
      skippedCount: 0,
      cloudSyncTriggered: false,
    };
  }

  const actionableRows = preview.rows.filter(
    (r) =>
      r.outcome === 'valid_new' ||
      (allowReplace && r.outcome === 'conflict_excel_replaceable')
  );

  if (actionableRows.length === 0) {
    return {
      ok: true,
      idempotentNoOp: true,
      message: 'Tidak ada nilai baru untuk ditulis; semua baris sudah mutakhir atau kosong.',
      ledger: workingLedger,
      acceptedCount: 0,
      replacedCount: 0,
      skippedCount: preview.summary.skippedRows,
      cloudSyncTriggered: false,
    };
  }

  const assessment = workingLedger.assessments.find(
    (a) => a.id === preview.assessment!.id && !a.archived
  );
  if (!assessment || (assessment.originType !== 'manual_defined' && assessment.originType !== 'excel_column')) {
    return {
      ok: false,
      code: 'ASSESSMENT_MISMATCH',
      message: 'Penilaian target tidak tersedia atau sudah dilindungi sebagai penilaian non-impor.',
      acceptedCount: 0,
      replacedCount: 0,
      skippedCount: 0,
      cloudSyncTriggered: false,
    };
  }

  const activeRoster = (kelasHarian.daftarSiswa || []).filter(
    (s) => !s.statusAktif || s.statusAktif === 'aktif'
  );
  const validSiswaIds = new Set(activeRoster.map((s) => s.id));
  const validTpIds = new Set(tpList.map((t) => (t.id || t.kode || '').trim()).filter(Boolean));
  const nilaiByStudentId = new Map((kelasHarian.daftarNilai || []).map((n) => [n.siswaId, n]));

  const importBatchId = `imp_${hashIdentifier32(
    `${workingLedger.context.scopeKey}|${assessment.id}|${preview.fileSha256}`
  )}`;

  let acceptedNewCount = 0;
  let replacedCount = 0;

  for (const row of actionableRows) {
    if (!row.matchedStudent || !row.resolvedStatus) {
      return {
        ok: false,
        code: 'UNKNOWN_STUDENT_ID',
        message: `Baris ${row.rowNumber}: identitas atau status tidak lengkap.`,
        acceptedCount: 0,
        replacedCount: 0,
        skippedCount: 0,
        cloudSyncTriggered: false,
      };
    }

    const siswaId = row.matchedStudent.id;
    if (!validSiswaIds.has(siswaId)) {
      return {
        ok: false,
        code: 'UNKNOWN_STUDENT_ID',
        message: `Baris ${row.rowNumber}: siswa ${row.matchedStudent.nama} bukan lagi bagian roster aktif.`,
        acceptedCount: 0,
        replacedCount: 0,
        skippedCount: 0,
        cloudSyncTriggered: false,
      };
    }

    if (isNilaiItemFinalized(nilaiByStudentId.get(siswaId))) {
      return {
        ok: false,
        code: 'FINALIZED_SCORE_LOCKED',
        message: `Baris ${row.rowNumber}: siswa ${row.matchedStudent.nama} berstatus Final dan terkunci.`,
        acceptedCount: 0,
        replacedCount: 0,
        skippedCount: 0,
        cloudSyncTriggered: false,
      };
    }

    const prevExisting = workingLedger.records.find(
      (r) =>
        r.contextScopeKey === workingLedger.context.scopeKey &&
        r.siswaId === siswaId &&
        r.assessmentId === assessment.id &&
        (r.attemptId === 'initial' || r.attemptRole === 'initial')
    );

    if (prevExisting && prevExisting.sourceType === 'internal_auto') {
      return {
        ok: false,
        code: 'PROTECTED_AUTO_SCORE_CONFLICT',
        message: `Baris ${row.rowNumber}: siswa ${row.matchedStudent.nama} memiliki nilai otomatis terproteksi.`,
        acceptedCount: 0,
        replacedCount: 0,
        skippedCount: 0,
        cloudSyncTriggered: false,
      };
    }
    if (prevExisting && prevExisting.sourceType === 'manual') {
      return {
        ok: false,
        code: 'SOURCE_RECORD_CONFLICT',
        message: `Baris ${row.rowNumber}: siswa ${row.matchedStudent.nama} memiliki nilai Input Manual yang dilindungi.`,
        acceptedCount: 0,
        replacedCount: 0,
        skippedCount: 0,
        cloudSyncTriggered: false,
      };
    }
    if (prevExisting && prevExisting.sourceType === 'excel_import' && !allowReplace) {
      return {
        ok: false,
        code: 'SOURCE_RECORD_CONFLICT',
        message: `Baris ${row.rowNumber}: catatan Impor Excel sebelumnya ditemukan dan memerlukan konfirmasi penggantian.`,
        acceptedCount: 0,
        replacedCount: 0,
        skippedCount: 0,
        cloudSyncTriggered: false,
      };
    }

    const prevAuditSummary =
      prevExisting && prevExisting.sourceType === 'excel_import'
        ? summarizeExistingRecord(prevExisting)
        : null;
    const prevBatchId = prevExisting?.importBatchId || '-';

    const importRowKey = `${siswaId}::row_${row.rowNumber}`;
    const candidateId =
      prevExisting?.id ||
      buildExcelRecordId({
        importBatchId,
        siswaId,
        assessmentId: assessment.id,
        importRowKey,
        attemptId: 'initial',
      });

    const candidate: GradeRecapRecord = {
      id: candidateId,
      siswaId,
      contextScopeKey: workingLedger.context.scopeKey,
      assessmentId: assessment.id,
      assessmentTitle: assessment.title,
      recordGranularity: 'assessment_record',
      attemptId: 'initial',
      attemptRole: 'initial',
      attemptNumber: 1,
      rawScore: row.resolvedStatus === 'scored' ? row.parsedScore : null,
      maxScore: assessment.defaultMaxScore,
      tpIds: [...assessment.tpIds],
      ...(assessment.subTpIds ? { subTpIds: [...assessment.subTpIds] } : {}),
      sourceType: 'excel_import',
      sourceRef: {
        module: 'excel_import',
        sourceRecordId: importRowKey,
        sourceEntityId: assessment.id,
        sourceVersionHash: preview.fileSha256.slice(0, 16),
      },
      ...(assessment.assessmentDate ? { assessmentDate: assessment.assessmentDate } : {}),
      scoreStatus: row.resolvedStatus,
      importBatchId,
      importRowKey,
      ...(row.notes ? { notes: row.notes } : {}),
      createdAt: prevExisting?.createdAt || nowIso,
      updatedAt: nowIso,
      createdBy: prevExisting?.createdBy || params.actor,
      updatedBy: params.actor,
      deviceId: params.deviceId,
    };

    const upsertRes = upsertGradeRecapRecord(workingLedger, candidate, {
      kelasHarian,
      validSiswaIds,
      validTpIds: validTpIds.size > 0 ? validTpIds : undefined,
      actor: params.actor,
      deviceId: params.deviceId,
      nowIso,
    });

    if (!upsertRes.ok) {
      return {
        ok: false,
        code: upsertRes.code || 'VALIDATION_ERROR',
        message: `Baris ${row.rowNumber} (${row.matchedStudent.nama}): ${upsertRes.message}`,
        acceptedCount: 0,
        replacedCount: 0,
        skippedCount: 0,
        cloudSyncTriggered: false,
      };
    }

    workingLedger = upsertRes.ledger;
    if (upsertRes.action === 'updated') {
      replacedCount += 1;
      if (prevAuditSummary && workingLedger.auditTrail.length > 0) {
        const lastIdx = workingLedger.auditTrail.length - 1;
        const lastEv = workingLedger.auditTrail[lastIdx];
        const nextTrail = [...workingLedger.auditTrail];
        nextTrail[lastIdx] = {
          ...lastEv,
          summary: `Nilai Excel ${row.matchedStudent.nama} diperbarui (batch ${importBatchId}): sebelumnya ${prevAuditSummary} [batch ${prevBatchId}] -> baru ${summarizeIncomingRecord(row.resolvedStatus, row.parsedScore, assessment.defaultMaxScore)}.`,
        };
        workingLedger = { ...workingLedger, auditTrail: nextTrail };
      }
    } else if (upsertRes.action === 'created') {
      acceptedNewCount += 1;
    }
  }

  const batchRecord: GradeImportBatchRecord = {
    id: importBatchId,
    contextScopeKey: workingLedger.context.scopeKey,
    sourceType: 'excel_import',
    assessmentId: assessment.id,
    assessmentTitle: assessment.title,
    fileName: preview.sanitizedFileName,
    fileSha256: preview.fileSha256,
    contentFingerprint: preview.contentFingerprint,
    sheetName: EXCEL_TEMPLATE_SHEET_NAMES.NILAI,
    importedAt: nowIso,
    importedBy: params.actor,
    deviceId: params.deviceId,
    totalRows: preview.summary.totalRows,
    acceptedRows: acceptedNewCount + replacedCount,
    replacedRows: replacedCount,
    skippedRows: preview.summary.skippedRows,
    conflictRows: preview.summary.conflictRows,
    rejectedRows: preview.summary.invalidRows,
    status: preview.summary.skippedRows > 0 ? 'completed_with_skips' : 'completed',
    validationSummary: {
      matchedByIdCount: acceptedNewCount + replacedCount,
      matchedByNisnCount: 0,
      matchedByNisCount: 0,
      rejectedUnknownStudentCount: 0,
      rejectedProtectedAutoCount: 0,
      rejectedFinalizedCount: 0,
      issuesSample: [],
    },
  };

  const batchRes = recordGradeImportBatch(workingLedger, batchRecord, {
    nowIso,
    actor: params.actor,
    deviceId: params.deviceId,
  });
  if (!batchRes.ok) {
    return {
      ok: false,
      code: batchRes.code || 'INVALID_IMPORT_BATCH',
      message: batchRes.message,
      acceptedCount: 0,
      replacedCount: 0,
      skippedCount: 0,
      cloudSyncTriggered: false,
    };
  }

  const persistRes = saveGradeRecapLedger(profile, batchRes.ledger);
  if (!persistRes.ok) {
    return {
      ok: false,
      code: persistRes.code || 'STORAGE_ERROR',
      message: persistRes.message,
      acceptedCount: 0,
      replacedCount: 0,
      skippedCount: 0,
      cloudSyncTriggered: false,
    };
  }

  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('asesmerdeka:workspace-draft-saved'));
    }
  } catch {
    // abaikan di luar lingkungan DOM
  }

  let cloudSyncTriggered = false;
  try {
    pushWorkspaceToCloud(undefined, undefined, { isAutoSync: true }).catch(() => {});
    cloudSyncTriggered = true;
  } catch {
    cloudSyncTriggered = false;
  }

  const totalCommitted = acceptedNewCount + replacedCount;
  return {
    ok: true,
    message: `Berhasil mengimpor ${totalCommitted} nilai dari Excel (${replacedCount > 0 ? `${replacedCount} diperbarui, ` : ''}${preview.summary.skippedRows} dilewati). Nilai akhir dan capaian TP telah dihitung ulang.`,
    ledger: persistRes.ledger || batchRes.ledger,
    batch: batchRecord,
    acceptedCount: totalCommitted,
    replacedCount,
    skippedCount: preview.summary.skippedRows,
    cloudSyncTriggered,
  };
}
