import JSZip from 'jszip';

export const MAX_XLSX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_XLSX_ZIP_ENTRIES = 120;
export const MAX_XLSX_TOTAL_UNCOMPRESSED_BYTES = 15 * 1024 * 1024; // 15 MB
export const MAX_XLSX_SINGLE_XML_BYTES = 8 * 1024 * 1024; // 8 MB
export const MAX_XLSX_ROWS_PER_SHEET = 500;
export const MAX_XLSX_COLS_PER_ROW = 30;

export type XlsxCellStyleKey =
  | 'default'
  | 'header'
  | 'identityText'
  | 'editableNumber'
  | 'editableText'
  | 'title'
  | 'sectionHeader'
  | 'instruction'
  | 'warning'
  | 'metadataText'
  | 'numberDecimal'
  | 'numberInteger'
  | 'statusFinal'
  | 'statusDraft'
  | 'statusAlert'
  | 'textWrapped';

export interface XlsxWriteCell {
  readonly value: string | number | null | undefined;
  readonly forceText?: boolean;
  readonly style?: XlsxCellStyleKey;
}

export interface XlsxDataValidationRule {
  readonly type: 'list' | 'decimal';
  readonly sqref: string;
  readonly formula1: string;
  readonly formula2?: string;
  readonly operator?: 'between' | 'greaterThanOrEqual' | 'lessThanOrEqual';
  readonly allowBlank?: boolean;
  readonly promptTitle?: string;
  readonly prompt?: string;
  readonly errorTitle?: string;
  readonly error?: string;
}

export interface XlsxPrintSetupSpec {
  readonly orientation?: 'portrait' | 'landscape';
  readonly fitToWidth?: number;
  readonly fitToHeight?: number;
}

export interface XlsxWriteSheetSpec {
  readonly name: string;
  readonly rows: readonly (readonly (string | number | null | undefined | XlsxWriteCell)[])[];
  readonly columnWidths?: readonly number[];
  readonly freezeHeaderRow?: boolean;
  readonly freezeRows?: number;
  readonly autoFilterRange?: string;
  readonly printSetup?: XlsxPrintSetupSpec;
  readonly dataValidations?: readonly XlsxDataValidationRule[];
}

export interface XlsxWorkbookBuildSpec {
  readonly sheets: readonly XlsxWriteSheetSpec[];
}

export type XlsxCellType = 'empty' | 'string' | 'number' | 'boolean' | 'error' | 'formula';

export interface XlsxParsedCell {
  readonly colIndex: number; // 0-based
  readonly colLetter: string;
  readonly ref: string;
  readonly cellType: XlsxCellType;
  readonly hasFormula: boolean;
  readonly rawText: string;
  readonly numericValue: number | null;
}

export interface XlsxParsedRow {
  readonly rowNumber: number; // 1-based Excel row number
  readonly cellsByColIndex: ReadonlyMap<number, XlsxParsedCell>;
}

export interface XlsxParsedSheet {
  readonly name: string;
  readonly rows: readonly XlsxParsedRow[];
  readonly rowCount: number;
  readonly maxColCount: number;
}

export type XlsxParseErrorCode =
  | 'EMPTY_WORKBOOK'
  | 'FILE_TOO_LARGE'
  | 'UNSUPPORTED_FILE_FORMAT'
  | 'MACRO_WORKBOOK_NOT_SUPPORTED'
  | 'EXTERNAL_LINKS_NOT_SUPPORTED'
  | 'MALFORMED_WORKBOOK'
  | 'WORKBOOK_TOO_COMPLEX'
  | 'UNSAFE_WORKBOOK_XML'
  | 'WORKBOOK_LIMIT_EXCEEDED';

export type XlsxParseResult =
  | {
      readonly ok: true;
      readonly sheetNames: readonly string[];
      readonly sheetsByName: ReadonlyMap<string, XlsxParsedSheet>;
    }
  | {
      readonly ok: false;
      readonly code: XlsxParseErrorCode;
      readonly message: string;
    };

const STYLE_INDEX_MAP: Record<XlsxCellStyleKey, number> = {
  default: 0,
  header: 1,
  identityText: 2,
  editableNumber: 3,
  editableText: 4,
  title: 5,
  sectionHeader: 6,
  instruction: 7,
  warning: 8,
  metadataText: 9,
  numberDecimal: 10,
  numberInteger: 11,
  statusFinal: 12,
  statusDraft: 13,
  statusAlert: 14,
  textWrapped: 15,
};

function sanitizeXmlString(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code !== 0xfffe && code !== 0xffff)
    ) {
      out += input[i];
    }
  }
  return out;
}

function escapeXml(raw: string): string {
  const safe = sanitizeXmlString(raw);
  return safe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function decodeXmlEntities(raw: string): string {
  if (!raw.includes('&') && !raw.includes('_x')) return raw;
  let decoded = raw.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|lt|gt|amp|quot|apos);/g,
    (match, entity: string) => {
      switch (entity) {
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'amp':
          return '&';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        default:
          if (entity.startsWith('#x') || entity.startsWith('#X')) {
            const cp = parseInt(entity.slice(2), 16);
            return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
              ? String.fromCodePoint(cp)
              : match;
          }
          if (entity.startsWith('#')) {
            const cp = parseInt(entity.slice(1), 10);
            return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
              ? String.fromCodePoint(cp)
              : match;
          }
          return match;
      }
    }
  );
  // OOXML _xHHHH_ escape decoding
  decoded = decoded.replace(/_x([0-9a-fA-F]{4})_/g, (_, hex: string) => {
    const cp = parseInt(hex, 16);
    if (cp === 0x0009 || cp === 0x000a || cp === 0x000d || cp >= 0x0020) {
      return String.fromCharCode(cp);
    }
    return '';
  });
  return decoded;
}

export function colIndexToLetter(colIndex: number): string {
  let n = colIndex + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters || 'A';
}

export function colLetterToIndex(letters: string): number {
  let idx = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    const c = upper.charCodeAt(i);
    if (c < 65 || c > 90) return -1;
    idx = idx * 26 + (c - 64);
  }
  return idx - 1;
}

function parseCellReference(ref: string): { colIndex: number; colLetter: string; rowNumber: number } | null {
  const trimmed = ref.trim().toUpperCase();
  let splitIdx = 0;
  while (
    splitIdx < trimmed.length &&
    trimmed.charCodeAt(splitIdx) >= 65 &&
    trimmed.charCodeAt(splitIdx) <= 90
  ) {
    splitIdx++;
  }
  if (splitIdx === 0 || splitIdx >= trimmed.length) return null;
  const colLetter = trimmed.slice(0, splitIdx);
  const rowStr = trimmed.slice(splitIdx);
  for (let i = 0; i < rowStr.length; i++) {
    const ch = rowStr.charCodeAt(i);
    if (ch < 48 || ch > 57) return null;
  }
  const colIndex = colLetterToIndex(colLetter);
  const rowNumber = parseInt(rowStr, 10);
  if (colIndex < 0 || !Number.isFinite(rowNumber) || rowNumber < 1) return null;
  return { colIndex, colLetter, rowNumber };
}

function normalizeWriteCell(
  raw: string | number | null | undefined | XlsxWriteCell
): XlsxWriteCell {
  if (raw !== null && raw !== undefined && typeof raw === 'object' && 'value' in raw) {
    return raw;
  }
  return { value: raw as string | number | null | undefined };
}

function buildStylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="8">
    <font><sz val="11"/><name val="Calibri"/><color rgb="FF172033"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/><color rgb="FF172033"/></font>
    <font><sz val="11"/><name val="Calibri"/><color rgb="FF334155"/></font>
    <font><b/><sz val="13"/><name val="Calibri"/><color rgb="FF1E3A8A"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/><color rgb="FF92400E"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/><color rgb="FF047857"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/><color rgb="FF1D4ED8"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/><color rgb="FFB91C1C"/></font>
  </fonts>
  <fills count="7">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFEFF6FF"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFFBEB"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFECFDF5"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFEF2F2"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="16">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="49" fontId="2" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="4" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="2" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="1" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="5" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="6" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="7" fillId="6" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>
  </cellXfs>
  <cellStyles count="1">
    <cellStyle name="Normal" xfId="0" builtinId="0"/>
  </cellStyles>
</styleSheet>`;
}

/**
 * Menghasilkan byte berkas `.xlsx` valid ISO/IEC 29500 (OOXML) tanpa ketergantungan
 * pustaka parsing tidak terawat. Seluruh teks disimpan melalui `sharedStrings.xml`,
 * kolom identitas memakai `numFmtId="49"` (`@` Text), dan nol formula ditulis.
 */
export async function buildXlsxWorkbookBytes(
  spec: XlsxWorkbookBuildSpec
): Promise<Uint8Array> {
  if (!spec || !spec.sheets || spec.sheets.length === 0) {
    throw new Error('Workbook minimal harus memiliki satu worksheet.');
  }

  const zip = new JSZip();
  const sharedStrings: string[] = [];
  const sharedStringIndex = new Map<string, number>();

  const internString = (text: string): number => {
    const clean = sanitizeXmlString(text);
    const existing = sharedStringIndex.get(clean);
    if (existing !== undefined) return existing;
    const idx = sharedStrings.length;
    sharedStrings.push(clean);
    sharedStringIndex.set(clean, idx);
    return idx;
  };

  const sheetXmlList: { name: string; xml: string; fileName: string }[] = [];

  for (let sIdx = 0; sIdx < spec.sheets.length; sIdx++) {
    const sheet: XlsxWriteSheetSpec = spec.sheets[sIdx];
    const rowCount = Math.max(1, sheet.rows.length);
    let maxColCount = 1;
    for (const r of sheet.rows) {
      if (r.length > maxColCount) maxColCount = r.length;
    }

    const lastColLetter = colIndexToLetter(maxColCount - 1);
    const dimensionXml = `<dimension ref="A1:${lastColLetter}${rowCount}"/>`;

    const sheetPrXml = sheet.printSetup
      ? `<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>`
      : '';

    const freezeRows =
      typeof sheet.freezeRows === 'number' && sheet.freezeRows > 0
        ? Math.floor(sheet.freezeRows)
        : sheet.freezeHeaderRow
        ? 1
        : 0;
    const sheetViewsXml =
      freezeRows > 0
        ? `<sheetViews><sheetView tabSelected="${sIdx === 0 ? '1' : '0'}" workbookViewId="0"><pane ySplit="${freezeRows}" topLeftCell="A${freezeRows + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A${freezeRows + 1}" sqref="A${freezeRows + 1}"/></sheetView></sheetViews>`
        : `<sheetViews><sheetView tabSelected="${sIdx === 0 ? '1' : '0'}" workbookViewId="0"/></sheetViews>`;

    const sheetFormatXml = `<sheetFormatPr defaultRowHeight="20"/>`;

    let colsXml = '';
    if (sheet.columnWidths && sheet.columnWidths.length > 0) {
      const colEntries = sheet.columnWidths
        .map((w, i) => {
          const width = Math.max(8, Math.min(80, w));
          return `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`;
        })
        .join('');
      colsXml = `<cols>${colEntries}</cols>`;
    }

    const rowXmlParts: string[] = [];
    for (let rIdx = 0; rIdx < sheet.rows.length; rIdx++) {
      const rowNumber = rIdx + 1;
      const cells = sheet.rows[rIdx];
      const cellParts: string[] = [];

      for (let cIdx = 0; cIdx < cells.length; cIdx++) {
        const specCell = normalizeWriteCell(cells[cIdx]);
        const styleIdx = STYLE_INDEX_MAP[specCell.style || 'default'] ?? 0;
        const cellRef = `${colIndexToLetter(cIdx)}${rowNumber}`;
        const val = specCell.value;

        if (val === null || val === undefined || (val === '' && !specCell.forceText)) {
          if (styleIdx > 0) {
            cellParts.push(`<c r="${cellRef}" s="${styleIdx}"/>`);
          }
          continue;
        }

        if (typeof val === 'number' && !specCell.forceText && Number.isFinite(val)) {
          cellParts.push(`<c r="${cellRef}" s="${styleIdx}"><v>${Object.is(val, -0) ? 0 : val}</v></c>`);
          continue;
        }

        const strVal = String(val);
        const ssIdx = internString(strVal);
        cellParts.push(`<c r="${cellRef}" s="${styleIdx}" t="s"><v>${ssIdx}</v></c>`);
      }

      rowXmlParts.push(`<row r="${rowNumber}">${cellParts.join('')}</row>`);
    }

    let dataValidationsXml = '';
    if (sheet.dataValidations && sheet.dataValidations.length > 0) {
      const items = sheet.dataValidations
        .map((dv) => {
          const attrs: string[] = [`type="${dv.type}"`];
          if (dv.operator) attrs.push(`operator="${dv.operator}"`);
          attrs.push(`allowBlank="${dv.allowBlank === false ? '0' : '1'}"`);
          if (dv.promptTitle || dv.prompt) attrs.push(`showInputMessage="1"`);
          if (dv.errorTitle || dv.error) attrs.push(`showErrorMessage="1"`);
          if (dv.promptTitle) attrs.push(`promptTitle="${escapeXml(dv.promptTitle)}"`);
          if (dv.prompt) attrs.push(`prompt="${escapeXml(dv.prompt)}"`);
          if (dv.errorTitle) attrs.push(`errorTitle="${escapeXml(dv.errorTitle)}"`);
          if (dv.error) attrs.push(`error="${escapeXml(dv.error)}"`);
          attrs.push(`sqref="${escapeXml(dv.sqref)}"`);

          const f1 = `<formula1>${escapeXml(dv.formula1)}</formula1>`;
          const f2 = dv.formula2 ? `<formula2>${escapeXml(dv.formula2)}</formula2>` : '';
          return `<dataValidation ${attrs.join(' ')}>${f1}${f2}</dataValidation>`;
        })
        .join('');
      dataValidationsXml = `<dataValidations count="${sheet.dataValidations.length}">${items}</dataValidations>`;
    }

    const autoFilterXml =
      sheet.autoFilterRange && sheet.autoFilterRange.trim()
        ? `<autoFilter ref="${escapeXml(sheet.autoFilterRange.trim())}"/>`
        : '';

    let printXml = '';
    if (sheet.printSetup) {
      const orient = sheet.printSetup.orientation === 'landscape' ? 'landscape' : 'portrait';
      const fitW = sheet.printSetup.fitToWidth ?? 1;
      const fitH = sheet.printSetup.fitToHeight ?? 0;
      printXml = `<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="${orient}" fitToWidth="${fitW}" fitToHeight="${fitH}"/>`;
    }

    const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${sheetPrXml}
  ${dimensionXml}
  ${sheetViewsXml}
  ${sheetFormatXml}
  ${colsXml}
  <sheetData>${rowXmlParts.join('')}</sheetData>
  ${autoFilterXml}
  ${dataValidationsXml}
  ${printXml}
</worksheet>`;

    const sheetFile = `sheet${sIdx + 1}.xml`;
    sheetXmlList.push({
      name: sheet.name,
      xml: sheetXml,
      fileName: sheetFile,
    });
  }

  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">
${sharedStrings
  .map((txt) => {
    const needsSpace = txt.length > 0 && (txt.startsWith(' ') || txt.endsWith(' ') || txt.includes('\n'));
    return `  <si><t${needsSpace ? ' xml:space="preserve"' : ''}>${escapeXml(txt)}</t></si>`;
  })
  .join('\n')}
</sst>`;

  const contentTypeOverrides = [
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`,
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>`,
    `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>`,
    ...sheetXmlList.map(
      (s) =>
        `<Override PartName="/xl/worksheets/${s.fileName}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    ),
  ].join('\n  ');

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${contentTypeOverrides}
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookSheetsXml = sheetXmlList
    .map(
      (s, i) =>
        `    <sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
    )
    .join('\n');

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
${workbookSheetsXml}
  </sheets>
</workbook>`;

  const workbookRels = [
    ...sheetXmlList.map(
      (s, i) =>
        `  <Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/${s.fileName}"/>`
    ),
    `  <Relationship Id="rId${sheetXmlList.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
    `  <Relationship Id="rId${sheetXmlList.length + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>`,
  ].join('\n');

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${workbookRels}
</Relationships>`;

  zip.file('[Content_Types].xml', contentTypesXml);
  zip.file('_rels/.rels', rootRelsXml);
  zip.file('xl/workbook.xml', workbookXml);
  zip.file('xl/_rels/workbook.xml.rels', workbookRelsXml);
  zip.file('xl/styles.xml', buildStylesXml());
  zip.file('xl/sharedStrings.xml', sharedStringsXml);
  for (const s of sheetXmlList) {
    zip.file(`xl/worksheets/${s.fileName}`, s.xml);
  }

  return zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

export function validateUploadedExcelFileMeta(
  fileName: string,
  byteLength: number
): { ok: true } | { ok: false; code: XlsxParseErrorCode; message: string } {
  if (!Number.isFinite(byteLength) || byteLength <= 0) {
    return {
      ok: false,
      code: 'EMPTY_WORKBOOK',
      message: 'Berkas Excel kosong (0 byte). Gunakan template .xlsx resmi yang sudah diisi nilai.',
    };
  }
  if (byteLength > MAX_XLSX_UPLOAD_BYTES) {
    return {
      ok: false,
      code: 'FILE_TOO_LARGE',
      message: `Ukuran berkas melebihi batas aman 5 MB (${Math.ceil(byteLength / 1024)} KB).`,
    };
  }
  const cleanName = (fileName || '').trim().toLowerCase();
  if (cleanName) {
    if (cleanName.endsWith('.xlsm') || cleanName.endsWith('.xlsb') || cleanName.endsWith('.xltm')) {
      return {
        ok: false,
        code: 'MACRO_WORKBOOK_NOT_SUPPORTED',
        message: 'Berkas Excel bermakro (.xlsm/.xlsb/.xltm) ditolak demi keamanan. Simpan sebagai .xlsx standar.',
      };
    }
    if (!cleanName.endsWith('.xlsx')) {
      return {
        ok: false,
        code: 'UNSUPPORTED_FILE_FORMAT',
        message: 'Format berkas tidak didukung. Hanya menerima berkas .xlsx dari template resmi AsesMerdeka.',
      };
    }
  }
  return { ok: true };
}

function stripNamespacePrefix(tagName: string): string {
  const colonIdx = tagName.indexOf(':');
  return colonIdx >= 0 ? tagName.slice(colonIdx + 1) : tagName;
}

function parseXmlAttributes(attrSource: string): Map<string, string> {
  const map = new Map<string, string>();
  let i = 0;
  const len = attrSource.length;

  while (i < len) {
    while (i < len && attrSource.charCodeAt(i) <= 32) i++;
    if (i >= len) break;

    const nameStart = i;
    while (i < len && attrSource.charCodeAt(i) > 32 && attrSource[i] !== '=') i++;
    const rawKey = attrSource.slice(nameStart, i).trim();

    while (i < len && attrSource.charCodeAt(i) <= 32) i++;
    if (i >= len || attrSource[i] !== '=') continue;
    i++; // skip '='
    while (i < len && attrSource.charCodeAt(i) <= 32) i++;
    if (i >= len) break;

    const quote = attrSource[i];
    if (quote !== '"' && quote !== "'") {
      const valStart = i;
      while (i < len && attrSource.charCodeAt(i) > 32) i++;
      if (rawKey) map.set(rawKey, decodeXmlEntities(attrSource.slice(valStart, i)));
    } else {
      i++; // skip opening quote
      const valStart = i;
      const closeIdx = attrSource.indexOf(quote, valStart);
      if (closeIdx < 0) break;
      if (rawKey) map.set(rawKey, decodeXmlEntities(attrSource.slice(valStart, closeIdx)));
      i = closeIdx + 1;
    }
  }

  return map;
}

function resolveAttr(attrs: Map<string, string>, localName: string): string | undefined {
  const direct = attrs.get(localName);
  if (direct !== undefined) return direct;
  const suffix = `:${localName}`;
  for (const [k, v] of attrs.entries()) {
    if (k.endsWith(suffix)) return v;
  }
  return undefined;
}

interface ScannedXmlTag {
  readonly kind: 'open' | 'close' | 'self';
  readonly localName: string;
  readonly attrsRaw: string;
  readonly start: number;
  readonly end: number;
}

function scanNextXmlTag(xml: string, fromIndex: number): ScannedXmlTag | null {
  let cursor = fromIndex;
  const len = xml.length;

  while (cursor < len) {
    const lt = xml.indexOf('<', cursor);
    if (lt < 0) return null;

    if (xml.startsWith('<!--', lt)) {
      const endComment = xml.indexOf('-->', lt + 4);
      if (endComment < 0) return null;
      cursor = endComment + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const endPi = xml.indexOf('?>', lt + 2);
      if (endPi < 0) return null;
      cursor = endPi + 2;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const endCdata = xml.indexOf(']]>', lt + 9);
      if (endCdata < 0) return null;
      cursor = endCdata + 3;
      continue;
    }

    // Find tag end respecting quotes
    let inQuote: string | null = null;
    let gt = -1;
    for (let i = lt + 1; i < len; i++) {
      const ch = xml[i];
      if (inQuote) {
        if (ch === inQuote) inQuote = null;
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === '>') {
        gt = i;
        break;
      }
    }
    if (gt < 0) return null;

    const inner = xml.slice(lt + 1, gt).trim();
    if (!inner || inner.startsWith('!')) {
      cursor = gt + 1;
      continue;
    }

    const isClose = inner.startsWith('/');
    const isSelf = !isClose && inner.endsWith('/');
    const body = inner.slice(isClose ? 1 : 0, isSelf ? inner.length - 1 : inner.length).trim();

    let nameEnd = 0;
    while (nameEnd < body.length && body.charCodeAt(nameEnd) > 32) nameEnd++;
    const rawTagName = body.slice(0, nameEnd);
    const attrsRaw = body.slice(nameEnd);

    return {
      kind: isClose ? 'close' : isSelf ? 'self' : 'open',
      localName: stripNamespacePrefix(rawTagName),
      attrsRaw,
      start: lt,
      end: gt + 1,
    };
  }

  return null;
}

function parseSharedStringsXml(xml: string): string[] {
  const strings: string[] = [];
  let cursor = 0;
  let inSi = false;
  let inPh = false;
  let inT = false;
  let tStart = 0;
  let currentText = '';

  while (true) {
    const tag = scanNextXmlTag(xml, cursor);
    if (!tag) break;

    if (inT && tag.kind === 'close' && tag.localName === 't') {
      currentText += decodeXmlEntities(xml.slice(tStart, tag.start));
      inT = false;
    } else if (tag.localName === 'si') {
      if (tag.kind === 'open') {
        inSi = true;
        inPh = false;
        currentText = '';
      } else if (tag.kind === 'self') {
        strings.push('');
      } else if (tag.kind === 'close' && inSi) {
        strings.push(currentText);
        inSi = false;
        inPh = false;
      }
    } else if (inSi && tag.localName === 'rPh') {
      if (tag.kind === 'open') inPh = true;
      else if (tag.kind === 'close') inPh = false;
    } else if (inSi && !inPh && tag.localName === 't') {
      if (tag.kind === 'open') {
        inT = true;
        tStart = tag.end;
      }
    }

    cursor = tag.end;
  }

  return strings;
}

function parseWorkbookRelationships(relsXml: string): Map<string, string> {
  const byRid = new Map<string, string>();
  let cursor = 0;

  while (true) {
    const tag = scanNextXmlTag(relsXml, cursor);
    if (!tag) break;
    if (tag.localName === 'Relationship' && (tag.kind === 'open' || tag.kind === 'self')) {
      const attrs = parseXmlAttributes(tag.attrsRaw);
      const id = attrs.get('Id');
      const target = attrs.get('Target');
      if (id && target) {
        byRid.set(id, target);
      }
    }
    cursor = tag.end;
  }

  return byRid;
}

function normalizeWorksheetZipPath(target: string): string {
  const clean = target.replace(/\\/g, '/').trim();
  if (clean.startsWith('/')) {
    return clean.slice(1);
  }
  if (clean.startsWith('./')) {
    return `xl/${clean.slice(2)}`;
  }
  if (clean.startsWith('../')) {
    return clean.slice(3);
  }
  if (clean.startsWith('xl/')) {
    return clean;
  }
  return `xl/${clean}`;
}

function parseWorkbookSheetsXml(
  workbookXml: string,
  relsById: Map<string, string>
): { sheetNames: string[]; targetBySheetName: Map<string, string> } {
  const sheetNames: string[] = [];
  const targetBySheetName = new Map<string, string>();
  let cursor = 0;
  let seqIndex = 0;

  while (true) {
    const tag = scanNextXmlTag(workbookXml, cursor);
    if (!tag) break;
    if (tag.localName === 'sheet' && (tag.kind === 'open' || tag.kind === 'self')) {
      const attrs = parseXmlAttributes(tag.attrsRaw);
      const name = attrs.get('name');
      const rId = resolveAttr(attrs, 'id');
      seqIndex += 1;
      if (name !== undefined && name.trim() !== '') {
        sheetNames.push(name);
        const rawTarget = rId ? relsById.get(rId) : undefined;
        const zipPath = rawTarget
          ? normalizeWorksheetZipPath(rawTarget)
          : `xl/worksheets/sheet${seqIndex}.xml`;
        targetBySheetName.set(name, zipPath);
      }
    }
    cursor = tag.end;
  }

  return { sheetNames, targetBySheetName };
}

function parseWorksheetXml(
  sheetName: string,
  xml: string,
  sharedStrings: readonly string[],
  limits: { maxRowsPerSheet: number; maxColsPerRow: number }
): { ok: true; sheet: XlsxParsedSheet } | { ok: false; code: XlsxParseErrorCode; message: string } {
  const rows: XlsxParsedRow[] = [];
  let maxColCount = 0;
  let cursor = 0;

  let currentRowNumber = 0;
  let nextRowSeq = 0;
  let currentCells: Map<number, XlsxParsedCell> | null = null;
  let nextColSeq = 0;

  // Current cell state
  let inCell = false;
  let cellRef = '';
  let cellColIndex = 0;
  let cellColLetter = '';
  let cellRawType = '';
  let cellHasFormula = false;
  let cellValueText = '';
  let cellInlineText = '';

  let inValueTag = false;
  let valueStart = 0;
  let inTextTag = false;
  let textStart = 0;

  while (true) {
    const tag = scanNextXmlTag(xml, cursor);
    if (!tag) break;

    if (inValueTag && tag.kind === 'close' && tag.localName === 'v') {
      cellValueText += decodeXmlEntities(xml.slice(valueStart, tag.start));
      inValueTag = false;
      cursor = tag.end;
      continue;
    }

    if (inTextTag && tag.kind === 'close' && tag.localName === 't') {
      cellInlineText += decodeXmlEntities(xml.slice(textStart, tag.start));
      inTextTag = false;
      cursor = tag.end;
      continue;
    }

    if (tag.localName === 'row') {
      if (tag.kind === 'open') {
        const attrs = parseXmlAttributes(tag.attrsRaw);
        const rAttr = attrs.get('r');
        nextRowSeq += 1;
        currentRowNumber = rAttr && /^\d+$/.test(rAttr) ? parseInt(rAttr, 10) : nextRowSeq;
        if (rows.length >= limits.maxRowsPerSheet || currentRowNumber > limits.maxRowsPerSheet) {
          return {
            ok: false,
            code: 'WORKBOOK_LIMIT_EXCEEDED',
            message: `Jumlah baris pada sheet "${sheetName}" melebihi batas aman maksimal (${limits.maxRowsPerSheet} baris).`,
          };
        }
        currentCells = new Map<number, XlsxParsedCell>();
        nextColSeq = 0;
      } else if (tag.kind === 'close' && currentCells) {
        if (currentCells.size > 0) {
          rows.push({ rowNumber: currentRowNumber, cellsByColIndex: currentCells });
        }
        currentCells = null;
      }
      cursor = tag.end;
      continue;
    }

    if (currentCells && tag.localName === 'c') {
      if (tag.kind === 'open' || tag.kind === 'self') {
        const attrs = parseXmlAttributes(tag.attrsRaw);
        const rAttr = attrs.get('r') || '';
        const parsedRef = rAttr ? parseCellReference(rAttr) : null;
        if (parsedRef) {
          cellColIndex = parsedRef.colIndex;
          cellColLetter = parsedRef.colLetter;
          cellRef = `${parsedRef.colLetter}${parsedRef.rowNumber}`;
          nextColSeq = parsedRef.colIndex + 1;
        } else {
          cellColIndex = nextColSeq;
          cellColLetter = colIndexToLetter(cellColIndex);
          cellRef = `${cellColLetter}${currentRowNumber}`;
          nextColSeq += 1;
        }

        if (cellColIndex >= limits.maxColsPerRow) {
          return {
            ok: false,
            code: 'WORKBOOK_LIMIT_EXCEEDED',
            message: `Jumlah kolom pada sheet "${sheetName}" baris ${currentRowNumber} melebihi batas aman (${limits.maxColsPerRow} kolom).`,
          };
        }

        if (cellColIndex + 1 > maxColCount) {
          maxColCount = cellColIndex + 1;
        }

        cellRawType = (attrs.get('t') || '').trim();
        cellHasFormula = false;
        cellValueText = '';
        cellInlineText = '';

        if (tag.kind === 'self') {
          currentCells.set(cellColIndex, {
            colIndex: cellColIndex,
            colLetter: cellColLetter,
            ref: cellRef,
            cellType: 'empty',
            hasFormula: false,
            rawText: '',
            numericValue: null,
          });
          inCell = false;
        } else {
          inCell = true;
        }
      } else if (tag.kind === 'close' && inCell) {
        let cellType: XlsxCellType = 'empty';
        let rawText = '';
        let numericValue: number | null = null;

        if (cellHasFormula) {
          cellType = 'formula';
          rawText = cellValueText.trim();
        } else if (cellRawType === 's') {
          const ssIdx = parseInt(cellValueText.trim(), 10);
          if (
            !Number.isInteger(ssIdx) ||
            ssIdx < 0 ||
            ssIdx >= sharedStrings.length
          ) {
            return {
              ok: false,
              code: 'MALFORMED_WORKBOOK',
              message: `Referensi sharedStrings pada sel ${cellRef} tidak valid.`,
            };
          }
          cellType = 'string';
          rawText = sharedStrings[ssIdx];
        } else if (cellRawType === 'inlineStr' || cellRawType === 'str') {
          const txt = cellRawType === 'inlineStr' ? cellInlineText : cellValueText;
          if (txt.length > 0) {
            cellType = 'string';
            rawText = txt;
          }
        } else if (cellRawType === 'b') {
          cellType = 'boolean';
          const v = cellValueText.trim().toLowerCase();
          rawText = v === '1' || v === 'true' ? 'TRUE' : 'FALSE';
        } else if (cellRawType === 'e') {
          cellType = 'error';
          rawText = cellValueText.trim();
        } else if (cellValueText.trim() !== '') {
          const num = Number(cellValueText.trim());
          if (!Number.isFinite(num)) {
            return {
              ok: false,
              code: 'MALFORMED_WORKBOOK',
              message: `Nilai numerik pada sel ${cellRef} tidak valid ("${cellValueText.trim()}").`,
            };
          }
          cellType = 'number';
          numericValue = Object.is(num, -0) ? 0 : num;
          rawText = cellValueText.trim();
        }

        currentCells.set(cellColIndex, {
          colIndex: cellColIndex,
          colLetter: cellColLetter,
          ref: cellRef,
          cellType,
          hasFormula: cellHasFormula,
          rawText,
          numericValue,
        });
        inCell = false;
      }
      cursor = tag.end;
      continue;
    }

    if (inCell && tag.localName === 'f' && (tag.kind === 'open' || tag.kind === 'self')) {
      cellHasFormula = true;
      cursor = tag.end;
      continue;
    }

    if (inCell && tag.localName === 'v' && tag.kind === 'open') {
      inValueTag = true;
      valueStart = tag.end;
      cursor = tag.end;
      continue;
    }

    if (inCell && tag.localName === 't' && tag.kind === 'open') {
      inTextTag = true;
      textStart = tag.end;
      cursor = tag.end;
      continue;
    }

    cursor = tag.end;
  }

  return {
    ok: true,
    sheet: {
      name: sheetName,
      rows,
      rowCount: rows.length,
      maxColCount,
    },
  };
}

/**
 * Mem-parsing berkas `.xlsx` secara aman dengan batas ukuran ZIP, jumlah entry,
 * deteksi makro/external link, penolakan XML XXE (`<!DOCTYPE` / `<!ENTITY`),
 * pemindaian XML linier tanpa nested regex, serta pelaporan formula sel secara eksplisit.
 */
export async function parseXlsxWorkbookBytes(
  bytes: Uint8Array,
  options?: {
    fileName?: string;
    targetSheetNames?: readonly string[];
    maxRowsPerSheet?: number;
    maxColsPerRow?: number;
  }
): Promise<XlsxParseResult> {
  const metaCheck = validateUploadedExcelFileMeta(options?.fileName || '', bytes.byteLength);
  if (!metaCheck.ok) {
    return metaCheck;
  }

  if (
    bytes.byteLength < 4 ||
    bytes[0] !== 0x50 ||
    bytes[1] !== 0x4b ||
    bytes[2] !== 0x03 ||
    bytes[3] !== 0x04
  ) {
    return {
      ok: false,
      code: 'MALFORMED_WORKBOOK',
      message: 'Berkas bukan arsip .xlsx valid atau rusak.',
    };
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    return {
      ok: false,
      code: 'MALFORMED_WORKBOOK',
      message: 'Berkas .xlsx tidak dapat dibaca atau strukturnya korup.',
    };
  }

  const entryNames = Object.keys(zip.files);
  if (entryNames.length === 0) {
    return {
      ok: false,
      code: 'EMPTY_WORKBOOK',
      message: 'Arsip .xlsx kosong tanpa isi worksheet.',
    };
  }
  if (entryNames.length > MAX_XLSX_ZIP_ENTRIES) {
    return {
      ok: false,
      code: 'WORKBOOK_TOO_COMPLEX',
      message: `Struktur berkas .xlsx terlalu kompleks (${entryNames.length} komponen melebihi batas ${MAX_XLSX_ZIP_ENTRIES}).`,
    };
  }

  for (const name of entryNames) {
    const lower = name.replace(/\\/g, '/').toLowerCase();
    if (
      lower.includes('vbaproject') ||
      lower.includes('vbadata') ||
      lower.includes('xl/macrosheets/') ||
      lower.includes('xl/dialogsheets/') ||
      lower.includes('xl/activex/')
    ) {
      return {
        ok: false,
        code: 'MACRO_WORKBOOK_NOT_SUPPORTED',
        message: 'Workbook mengandung makro / ActiveX / VBA dan ditolak demi keamanan.',
      };
    }
    if (lower.includes('xl/externallinks/')) {
      return {
        ok: false,
        code: 'EXTERNAL_LINKS_NOT_SUPPORTED',
        message: 'Workbook mengandung tautan eksternal (externalLinks) dan ditolak demi keamanan.',
      };
    }
  }

  let totalUncompressedRead = 0;
  const lookupZipEntry = (path: string): JSZip.JSZipObject | null => {
    const direct = zip.file(path);
    if (direct) return direct;
    const targetLower = path.toLowerCase();
    const matchedKey = entryNames.find(
      (k) => k.replace(/\\/g, '/').toLowerCase() === targetLower
    );
    return matchedKey ? zip.file(matchedKey) : null;
  };

  const readSafeXml = async (
    path: string,
    required: boolean
  ): Promise<
    | { ok: true; text: string | null }
    | { ok: false; code: XlsxParseErrorCode; message: string }
  > => {
    const entry = lookupZipEntry(path);
    if (!entry) {
      if (required) {
        return {
          ok: false,
          code: 'MALFORMED_WORKBOOK',
          message: `Komponen wajib OOXML (${path}) tidak ditemukan di dalam workbook.`,
        };
      }
      return { ok: true, text: null };
    }
    let rawBytes: Uint8Array;
    try {
      rawBytes = await entry.async('uint8array');
    } catch {
      return {
        ok: false,
        code: 'MALFORMED_WORKBOOK',
        message: `Gagal mengekstrak komponen "${path}" dari arsip workbook.`,
      };
    }
    if (rawBytes.byteLength > MAX_XLSX_SINGLE_XML_BYTES) {
      return {
        ok: false,
        code: 'WORKBOOK_TOO_COMPLEX',
        message: `Komponen XML "${path}" melebihi batas ukuran aman (${MAX_XLSX_SINGLE_XML_BYTES} byte).`,
      };
    }
    totalUncompressedRead += rawBytes.byteLength;
    if (totalUncompressedRead > MAX_XLSX_TOTAL_UNCOMPRESSED_BYTES) {
      return {
        ok: false,
        code: 'WORKBOOK_TOO_COMPLEX',
        message: 'Total isi terdekompresi workbook melebihi batas aman 15 MB.',
      };
    }
    let text = new TextDecoder('utf-8', { fatal: false }).decode(rawBytes);
    if (text.startsWith('\uFEFF')) text = text.slice(1);
    const upperHead = text.slice(0, 4096).toUpperCase();
    if (upperHead.includes('<!DOCTYPE') || upperHead.includes('<!ENTITY')) {
      return {
        ok: false,
        code: 'UNSAFE_WORKBOOK_XML',
        message: 'Berkas XML mengandung deklarasi DOCTYPE/ENTITY yang tidak diizinkan.',
      };
    }
    return { ok: true, text };
  };

  const ctRes = await readSafeXml('[Content_Types].xml', true);
  if (!ctRes.ok) return ctRes;
  const ctLower = (ctRes.text || '').toLowerCase();
  if (ctLower.includes('macroenabled') || ctLower.includes('vbaproject')) {
    return {
      ok: false,
      code: 'MACRO_WORKBOOK_NOT_SUPPORTED',
      message: 'Content-Type berkas menunjukkan workbook bermakro dan ditolak.',
    };
  }

  const wbRes = await readSafeXml('xl/workbook.xml', true);
  if (!wbRes.ok) return wbRes;
  const wbRelsRes = await readSafeXml('xl/_rels/workbook.xml.rels', true);
  if (!wbRelsRes.ok) return wbRelsRes;

  const relsById = parseWorkbookRelationships(wbRelsRes.text || '');
  const { sheetNames, targetBySheetName } = parseWorkbookSheetsXml(wbRes.text || '', relsById);
  if (sheetNames.length === 0) {
    return {
      ok: false,
      code: 'EMPTY_WORKBOOK',
      message: 'Workbook tidak memiliki worksheet apa pun.',
    };
  }

  const ssRes = await readSafeXml('xl/sharedStrings.xml', false);
  if (!ssRes.ok) return ssRes;
  const sharedStrings = ssRes.text ? parseSharedStringsXml(ssRes.text) : [];

  const targetFilter = options?.targetSheetNames ? new Set(options.targetSheetNames) : null;
  const sheetsByName = new Map<string, XlsxParsedSheet>();
  const limits = {
    maxRowsPerSheet: options?.maxRowsPerSheet ?? MAX_XLSX_ROWS_PER_SHEET,
    maxColsPerRow: options?.maxColsPerRow ?? MAX_XLSX_COLS_PER_ROW,
  };

  for (const name of sheetNames) {
    if (targetFilter && !targetFilter.has(name)) {
      continue;
    }
    const targetPath = targetBySheetName.get(name);
    if (!targetPath) continue;
    const sheetRes = await readSafeXml(targetPath, true);
    if (!sheetRes.ok) return sheetRes;
    const parsed = parseWorksheetXml(name, sheetRes.text || '', sharedStrings, limits);
    if (!parsed.ok) return parsed;
    sheetsByName.set(name, parsed.sheet);
  }

  return {
    ok: true,
    sheetNames,
    sheetsByName,
  };
}
