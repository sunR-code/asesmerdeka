export interface PdfPageSize {
  readonly width: number;
  readonly height: number;
  readonly label: 'A4_PORTRAIT' | 'A4_LANDSCAPE';
}

export const PDF_A4_PORTRAIT: PdfPageSize = {
  width: 595.28,
  height: 841.89,
  label: 'A4_PORTRAIT',
};

export const PDF_A4_LANDSCAPE: PdfPageSize = {
  width: 841.89,
  height: 595.28,
  label: 'A4_LANDSCAPE',
};

export const MAX_PDF_PAGES = 400;
export const MAX_PDF_BYTES = 20 * 1024 * 1024;

export type PdfFontName = 'F1' | 'F2' | 'F3';
export type PdfTextAlign = 'left' | 'center' | 'right';
export type PdfTone = 'default' | 'final' | 'draft' | 'warning' | 'danger' | 'muted' | 'header';

export interface PdfRgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface PdfTableColumn {
  readonly header: string;
  readonly widthPt: number;
  readonly align?: PdfTextAlign;
}

export interface PdfTableCellValue {
  readonly text: string;
  readonly bold?: boolean;
  readonly tone?: PdfTone;
  readonly align?: PdfTextAlign;
}

export interface PdfTableOptions {
  readonly columns: readonly PdfTableColumn[];
  readonly rows: readonly (readonly (string | PdfTableCellValue)[])[];
  readonly fontSize?: number;
  readonly headerFontSize?: number;
  readonly cellPaddingX?: number;
  readonly cellPaddingY?: number;
  readonly repeatHeaderOnPageBreak?: boolean;
}

export interface PdfDocumentInitOptions {
  readonly pageSize: PdfPageSize;
  readonly title: string;
  readonly author?: string;
  readonly subject?: string;
  readonly footerLeftText: string;
  readonly marginLeft?: number;
  readonly marginRight?: number;
  readonly marginTop?: number;
  readonly marginBottom?: number;
  readonly footerHeight?: number;
}

export class PdfCodecError extends Error {
  readonly code: 'PDF_LAYOUT_FAILED' | 'EXPORT_MEMORY_LIMIT';
  constructor(code: 'PDF_LAYOUT_FAILED' | 'EXPORT_MEMORY_LIMIT', message: string) {
    super(message);
    this.name = 'PdfCodecError';
    this.code = code;
  }
}

const HELVETICA_WIDTHS: Record<number, number> = {
  32: 278, 33: 278, 34: 355, 35: 556, 36: 556, 37: 889, 38: 667, 39: 191,
  40: 333, 41: 333, 42: 389, 43: 584, 44: 278, 45: 333, 46: 278, 47: 278,
  48: 556, 49: 556, 50: 556, 51: 556, 52: 556, 53: 556, 54: 556, 55: 556,
  56: 556, 57: 556, 58: 278, 59: 278, 60: 584, 61: 584, 62: 584, 63: 556,
  64: 1015, 65: 667, 66: 667, 67: 722, 68: 722, 69: 667, 70: 611, 71: 778,
  72: 722, 73: 278, 74: 500, 75: 667, 76: 556, 77: 833, 78: 722, 79: 778,
  80: 667, 81: 778, 82: 722, 83: 667, 84: 611, 85: 722, 86: 667, 87: 944,
  88: 667, 89: 667, 90: 611, 91: 278, 92: 278, 93: 278, 94: 469, 95: 556,
  96: 333, 97: 556, 98: 556, 99: 500, 100: 556, 101: 556, 102: 278, 103: 556,
  104: 556, 105: 222, 106: 222, 107: 500, 108: 222, 109: 833, 110: 556, 111: 556,
  112: 556, 113: 556, 114: 333, 115: 500, 116: 278, 117: 556, 118: 500, 119: 722,
  120: 500, 121: 500, 122: 500, 123: 334, 124: 260, 125: 334, 126: 584,
  149: 350, 150: 556, 151: 1000, 183: 278,
};

const HELVETICA_BOLD_WIDTHS: Record<number, number> = {
  32: 278, 33: 333, 34: 474, 35: 556, 36: 556, 37: 889, 38: 722, 39: 238,
  40: 333, 41: 333, 42: 389, 43: 584, 44: 278, 45: 333, 46: 278, 47: 278,
  48: 556, 49: 556, 50: 556, 51: 556, 52: 556, 53: 556, 54: 556, 55: 556,
  56: 556, 57: 556, 58: 333, 59: 333, 60: 584, 61: 584, 62: 584, 63: 611,
  64: 975, 65: 722, 66: 722, 67: 722, 68: 722, 69: 667, 70: 611, 71: 778,
  72: 722, 73: 278, 74: 556, 75: 722, 76: 611, 77: 833, 78: 722, 79: 778,
  80: 667, 81: 778, 82: 722, 83: 667, 84: 611, 85: 722, 86: 667, 87: 944,
  88: 667, 89: 667, 90: 611, 91: 333, 92: 278, 93: 333, 94: 584, 95: 556,
  96: 333, 97: 556, 98: 611, 99: 556, 100: 611, 101: 556, 102: 333, 103: 611,
  104: 611, 105: 278, 106: 278, 107: 556, 108: 278, 109: 889, 110: 611, 111: 611,
  112: 611, 113: 611, 114: 389, 115: 556, 116: 333, 117: 611, 118: 556, 119: 778,
  120: 556, 121: 556, 122: 500, 123: 389, 124: 280, 125: 389, 126: 584,
  149: 350, 150: 556, 151: 1000, 183: 278,
};

const TONE_PALETTE: Record<
  PdfTone,
  { readonly fg: PdfRgbColor; readonly bg?: PdfRgbColor; readonly border?: PdfRgbColor }
> = {
  default: { fg: { r: 0.09, g: 0.125, b: 0.2 } },
  muted: { fg: { r: 0.392, g: 0.455, b: 0.545 } },
  header: {
    fg: { r: 0.09, g: 0.125, b: 0.2 },
    bg: { r: 0.937, g: 0.965, b: 1 },
    border: { r: 0.749, g: 0.859, b: 0.996 },
  },
  final: {
    fg: { r: 0.016, g: 0.471, b: 0.341 },
    bg: { r: 0.925, g: 0.992, b: 0.961 },
    border: { r: 0.655, g: 0.953, b: 0.816 },
  },
  draft: {
    fg: { r: 0.114, g: 0.306, b: 0.847 },
    bg: { r: 0.937, g: 0.965, b: 1 },
    border: { r: 0.749, g: 0.859, b: 0.996 },
  },
  warning: {
    fg: { r: 0.573, g: 0.251, b: 0.055 },
    bg: { r: 1, g: 0.984, b: 0.922 },
    border: { r: 0.992, g: 0.902, b: 0.541 },
  },
  danger: {
    fg: { r: 0.725, g: 0.11, b: 0.11 },
    bg: { r: 0.996, g: 0.949, b: 0.949 },
    border: { r: 0.996, g: 0.792, b: 0.792 },
  },
};

function mapCharToWinAnsiByte(code: number): number[] {
  if (code === 0x200b || code === 0x200c || code === 0x200d || code === 0xfeff) {
    return [];
  }
  if (code === 0x00a0) {
    return [0x20];
  }
  if (code >= 0x20 && code <= 0x7e) return [code];
  if (code === 0x09) return [0x20, 0x20];
  switch (code) {
    case 0x2014: // em dash
      return [0x97];
    case 0x2013: // en dash
      return [0x96];
    case 0x2022: // bullet
      return [0x95];
    case 0x00b7: // middle dot
      return [0xb7];
    case 0x2018:
    case 0x2019:
      return [0x27];
    case 0x201c:
    case 0x201d:
      return [0x22];
    case 0x2026:
      return [0x2e, 0x2e, 0x2e];
    case 0x2265: // >=
      return [0x3e, 0x3d];
    case 0x2264: // <=
      return [0x3c, 0x3d];
    case 0x2192: // ->
      return [0x2d, 0x3e];
    case 0x00d7: // ×
      return [0x78];
    default:
      if (code >= 0xa0 && code <= 0xff) return [code];
      return [0x3f]; // '?'
  }
}

export function normalizeToWinAnsiBytes(text: string): number[] {
  const bytes: number[] = [];
  const safe = (text || '').replace(/\r\n/g, ' ').replace(/[\r\n]+/g, ' ');
  for (let i = 0; i < safe.length; i++) {
    const code = safe.charCodeAt(i);
    const mapped = mapCharToWinAnsiByte(code);
    for (const b of mapped) bytes.push(b);
  }
  return bytes;
}

export function encodePdfLiteralString(text: string): string {
  const bytes = normalizeToWinAnsiBytes(text);
  let out = '(';
  for (const b of bytes) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) {
      out += `\\${String.fromCharCode(b)}`;
    } else if (b >= 0x20 && b <= 0x7e) {
      out += String.fromCharCode(b);
    } else {
      out += `\\${b.toString(8).padStart(3, '0')}`;
    }
  }
  out += ')';
  return out;
}

export function measureTextWidthPt(
  text: string,
  font: PdfFontName,
  fontSize: number
): number {
  const table = font === 'F2' ? HELVETICA_BOLD_WIDTHS : HELVETICA_WIDTHS;
  const bytes = normalizeToWinAnsiBytes(text);
  let totalEm = 0;
  for (const b of bytes) {
    totalEm += table[b] ?? 556;
  }
  return (totalEm / 1000) * fontSize;
}

export function wrapTextToWidth(
  text: string,
  maxWidthPt: number,
  font: PdfFontName,
  fontSize: number
): string[] {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [''];
  const effectiveMax = Math.max(12, maxWidthPt);
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  const pushTokenBrokenByChar = (token: string) => {
    let chunk = '';
    for (const ch of token) {
      const next = chunk + ch;
      if (chunk && measureTextWidthPt(next, font, fontSize) > effectiveMax) {
        lines.push(chunk);
        chunk = ch;
      } else {
        chunk = next;
      }
    }
    if (chunk) current = chunk;
  };

  for (const word of words) {
    if (!current) {
      if (measureTextWidthPt(word, font, fontSize) <= effectiveMax) {
        current = word;
      } else {
        pushTokenBrokenByChar(word);
      }
      continue;
    }

    const candidate = `${current} ${word}`;
    if (measureTextWidthPt(candidate, font, fontSize) <= effectiveMax) {
      current = candidate;
    } else {
      lines.push(current);
      current = '';
      if (measureTextWidthPt(word, font, fontSize) <= effectiveMax) {
        current = word;
      } else {
        pushTokenBrokenByChar(word);
      }
    }
  }

  if (current) lines.push(current);
  return lines.length > 0 ? lines : [''];
}

export function truncateTextToWidth(
  text: string,
  maxWidthPt: number,
  font: PdfFontName,
  fontSize: number
): string {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (measureTextWidthPt(clean, font, fontSize) <= maxWidthPt) return clean;
  const suffix = '...';
  const suffixW = measureTextWidthPt(suffix, font, fontSize);
  if (maxWidthPt <= suffixW) return '';
  let out = '';
  for (const ch of clean) {
    const next = out + ch;
    if (measureTextWidthPt(next, font, fontSize) + suffixW > maxWidthPt) {
      break;
    }
    out = next;
  }
  return `${out.trimEnd()}${suffix}`;
}

function fmtNum(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

function fmtRgbStroke(c: PdfRgbColor): string {
  return `${c.r.toFixed(3)} ${c.g.toFixed(3)} ${c.b.toFixed(3)} RG`;
}

function fmtRgbFill(c: PdfRgbColor): string {
  return `${c.r.toFixed(3)} ${c.g.toFixed(3)} ${c.b.toFixed(3)} rg`;
}

export class PdfDocumentBuilder {
  readonly pageSize: PdfPageSize;
  readonly marginLeft: number;
  readonly marginRight: number;
  readonly marginTop: number;
  readonly marginBottom: number;
  readonly footerHeight: number;
  readonly contentWidth: number;
  readonly minContentY: number;

  private readonly title: string;
  private readonly author: string;
  private readonly subject: string;
  private readonly footerLeftText: string;

  private readonly pages: string[][] = [];
  private currentPageIdx = -1;
  private cursorY = 0;

  constructor(opts: PdfDocumentInitOptions) {
    this.pageSize = opts.pageSize;
    this.title = opts.title;
    this.author = opts.author || 'AsesMerdeka';
    this.subject = opts.subject || opts.title;
    this.footerLeftText = opts.footerLeftText;
    this.marginLeft = opts.marginLeft ?? 32;
    this.marginRight = opts.marginRight ?? 32;
    this.marginTop = opts.marginTop ?? 34;
    this.marginBottom = opts.marginBottom ?? 28;
    this.footerHeight = opts.footerHeight ?? 20;
    this.contentWidth = this.pageSize.width - this.marginLeft - this.marginRight;
    this.minContentY = this.marginBottom + this.footerHeight + 6;
    this.addPage();
  }

  getPageCount(): number {
    return this.pages.length;
  }

  getCursorY(): number {
    return this.cursorY;
  }

  private addPage(): void {
    if (this.pages.length >= MAX_PDF_PAGES) {
      throw new PdfCodecError(
        'EXPORT_MEMORY_LIMIT',
        `Jumlah halaman PDF melebihi batas aman ${MAX_PDF_PAGES} halaman.`
      );
    }
    this.pages.push([]);
    this.currentPageIdx = this.pages.length - 1;
    this.cursorY = this.pageSize.height - this.marginTop;
  }

  private emit(op: string): void {
    this.pages[this.currentPageIdx].push(op);
  }

  private ensureSpace(neededHeightPt: number): void {
    if (this.cursorY - neededHeightPt < this.minContentY) {
      this.addPage();
    }
  }

  addVerticalGap(gapPt: number): void {
    this.cursorY = Math.max(this.minContentY, this.cursorY - gapPt);
  }

  private drawTextLine(
    x: number,
    baselineY: number,
    text: string,
    font: PdfFontName,
    fontSize: number,
    color: PdfRgbColor
  ): void {
    this.emit(
      `BT /${font} ${fmtNum(fontSize)} Tf ${fmtRgbFill(color)} 1 0 0 1 ${fmtNum(x)} ${fmtNum(
        baselineY
      )} Tm ${encodePdfLiteralString(text)} Tj ET`
    );
  }

  private drawRect(
    x: number,
    yBottom: number,
    width: number,
    height: number,
    fill?: PdfRgbColor,
    stroke?: PdfRgbColor,
    lineWidth = 0.6
  ): void {
    if (!fill && !stroke) return;
    const ops: string[] = ['q'];
    if (stroke) ops.push(`${fmtNum(lineWidth)} w ${fmtRgbStroke(stroke)}`);
    if (fill) ops.push(fmtRgbFill(fill));
    ops.push(`${fmtNum(x)} ${fmtNum(yBottom)} ${fmtNum(width)} ${fmtNum(height)} re`);
    ops.push(fill && stroke ? 'B' : fill ? 'f' : 'S');
    ops.push('Q');
    this.emit(ops.join(' '));
  }

  drawDocumentHeader(params: {
    instansiDinas?: string;
    namaSekolah?: string;
    alamatSekolah?: string;
    title: string;
    subtitle: string;
    metaPairs: readonly { label: string; value: string }[];
  }): void {
    const startX = this.marginLeft;
    const w = this.contentWidth;
    const navy: PdfRgbColor = { r: 0.118, g: 0.227, b: 0.541 };
    const dark: PdfRgbColor = { r: 0.059, g: 0.09, b: 0.165 };
    const slate: PdfRgbColor = { r: 0.314, g: 0.376, b: 0.471 };

    const drawCentered = (text: string, font: PdfFontName, size: number, color: PdfRgbColor) => {
      const lines = wrapTextToWidth(text, w, font, size);
      for (const ln of lines) {
        this.ensureSpace(size + 4);
        const tw = measureTextWidthPt(ln, font, size);
        const x = startX + Math.max(0, (w - tw) / 2);
        this.drawTextLine(x, this.cursorY - size, ln, font, size, color);
        this.cursorY -= size + 3.5;
      }
    };

    if (params.instansiDinas) {
      drawCentered(params.instansiDinas.toUpperCase(), 'F2', 8.5, slate);
    }
    if (params.namaSekolah) {
      drawCentered(params.namaSekolah.toUpperCase(), 'F2', 11.5, dark);
    }
    if (params.alamatSekolah) {
      drawCentered(params.alamatSekolah, 'F1', 8, slate);
    }

    this.cursorY -= 3;
    drawCentered(params.title, 'F2', 13, navy);
    drawCentered(params.subtitle, 'F1', 9, slate);
    this.cursorY -= 2;

    // Horizontal divider
    this.drawRect(startX, this.cursorY, w, 1, navy);
    this.cursorY -= 8;

    // Metadata 2-column compact grid
    if (params.metaPairs.length > 0) {
      const colW = w / 2;
      const lineStep = 13;
      for (let i = 0; i < params.metaPairs.length; i += 2) {
        const leftPair = params.metaPairs[i];
        const rightPair = params.metaPairs[i + 1];
        const leftText = `${leftPair.label}: ${leftPair.value}`;
        const leftLines = wrapTextToWidth(leftText, colW - 8, 'F2', 8.5);
        const rightLines = rightPair
          ? wrapTextToWidth(`${rightPair.label}: ${rightPair.value}`, colW - 8, 'F2', 8.5)
          : [];
        const rowLines = Math.max(leftLines.length, rightLines.length);
        this.ensureSpace(rowLines * lineStep + 4);
        for (let r = 0; r < rowLines; r++) {
          const yBase = this.cursorY - 9 - r * lineStep;
          if (leftLines[r]) {
            this.drawTextLine(startX, yBase, leftLines[r], r === 0 ? 'F2' : 'F1', 8.5, dark);
          }
          if (rightLines[r]) {
            this.drawTextLine(startX + colW + 4, yBase, rightLines[r], r === 0 ? 'F2' : 'F1', 8.5, dark);
          }
        }
        this.cursorY -= rowLines * lineStep;
      }
      this.cursorY -= 6;
    }
  }

  drawBanner(text: string, tone: PdfTone = 'warning'): void {
    const palette = TONE_PALETTE[tone] || TONE_PALETTE.warning;
    const padX = 8;
    const padY = 6;
    const fontSize = 8.5;
    const lineH = 11.5;
    const lines = wrapTextToWidth(text, this.contentWidth - padX * 2, 'F2', fontSize);
    const boxH = padY * 2 + lines.length * lineH;
    this.ensureSpace(boxH + 4);
    const yBottom = this.cursorY - boxH;
    this.drawRect(
      this.marginLeft,
      yBottom,
      this.contentWidth,
      boxH,
      palette.bg || { r: 0.973, g: 0.98, b: 0.988 },
      palette.border || { r: 0.796, g: 0.835, b: 0.882 },
      0.7
    );
    for (let i = 0; i < lines.length; i++) {
      const baseline = this.cursorY - padY - fontSize - i * lineH + 1;
      this.drawTextLine(this.marginLeft + padX, baseline, lines[i], 'F2', fontSize, palette.fg);
    }
    this.cursorY = yBottom - 6;
  }

  drawMetricStrip(items: readonly { label: string; value: string }[]): void {
    if (items.length === 0) return;
    const count = items.length;
    const gap = 6;
    const cardW = (this.contentWidth - gap * (count - 1)) / count;
    const cardH = 40;
    this.ensureSpace(cardH + 6);
    const yBottom = this.cursorY - cardH;
    const bg: PdfRgbColor = { r: 0.973, g: 0.98, b: 0.988 };
    const border: PdfRgbColor = { r: 0.886, g: 0.91, b: 0.941 };
    const lblColor: PdfRgbColor = { r: 0.392, g: 0.455, b: 0.545 };
    const valColor: PdfRgbColor = { r: 0.09, g: 0.125, b: 0.2 };

    for (let i = 0; i < count; i++) {
      const cx = this.marginLeft + i * (cardW + gap);
      this.drawRect(cx, yBottom, cardW, cardH, bg, border, 0.6);
      const lblLines = wrapTextToWidth(items[i].label, cardW - 10, 'F1', 6.8).slice(0, 2);
      if (lblLines[0]) {
        this.drawTextLine(cx + 5, yBottom + cardH - 10, lblLines[0], 'F1', 6.8, lblColor);
      }
      if (lblLines[1]) {
        this.drawTextLine(cx + 5, yBottom + cardH - 18.5, lblLines[1], 'F1', 6.8, lblColor);
      }
      const valText = truncateTextToWidth(items[i].value, cardW - 10, 'F2', 10.5);
      this.drawTextLine(cx + 5, yBottom + 6, valText, 'F2', 10.5, valColor);
    }
    this.cursorY = yBottom - 8;
  }

  drawSectionTitle(title: string, subtitle?: string): void {
    const titleH = 14 + (subtitle ? 12 : 0) + 18;
    // Orphan guard: keep title together with at least some following content
    this.ensureSpace(titleH);
    const navy: PdfRgbColor = { r: 0.118, g: 0.227, b: 0.541 };
    const muted: PdfRgbColor = { r: 0.392, g: 0.455, b: 0.545 };
    this.drawTextLine(this.marginLeft, this.cursorY - 11, title, 'F2', 10.5, navy);
    this.cursorY -= 15;
    if (subtitle) {
      const subLines = wrapTextToWidth(subtitle, this.contentWidth, 'F3', 8);
      for (const ln of subLines) {
        this.ensureSpace(11);
        this.drawTextLine(this.marginLeft, this.cursorY - 8, ln, 'F3', 8, muted);
        this.cursorY -= 10.5;
      }
    }
    this.cursorY -= 3;
  }

  drawBulletList(items: readonly string[], fontSize = 8): void {
    const dark: PdfRgbColor = { r: 0.2, g: 0.255, b: 0.333 };
    const lineH = fontSize + 3;
    for (const item of items) {
      const lines = wrapTextToWidth(item, this.contentWidth - 16, 'F1', fontSize);
      this.ensureSpace(lines.length * lineH + 2);
      for (let i = 0; i < lines.length; i++) {
        const prefix = i === 0 ? '- ' : '  ';
        this.drawTextLine(
          this.marginLeft + 4,
          this.cursorY - fontSize,
          `${prefix}${lines[i]}`,
          'F1',
          fontSize,
          dark
        );
        this.cursorY -= lineH;
      }
      this.cursorY -= 1.5;
    }
  }

  drawTable(opts: PdfTableOptions): void {
    const { columns, rows } = opts;
    if (!columns || columns.length === 0) {
      throw new PdfCodecError('PDF_LAYOUT_FAILED', 'Tabel PDF harus memiliki minimal satu kolom.');
    }
    const totalColW = columns.reduce((acc, c) => acc + c.widthPt, 0);
    if (totalColW > this.contentWidth + 1.5 || columns.some((c) => c.widthPt <= 0)) {
      throw new PdfCodecError(
        'PDF_LAYOUT_FAILED',
        `Lebar total kolom tabel (${fmtNum(totalColW)} pt) melebihi lebar area cetak (${fmtNum(
          this.contentWidth
        )} pt).`
      );
    }

    const fontSize = opts.fontSize ?? 7.8;
    const headerFontSize = opts.headerFontSize ?? fontSize;
    const padX = opts.cellPaddingX ?? 4;
    const padY = opts.cellPaddingY ?? 4;
    const lineH = fontSize + 2.6;
    const headerLineH = headerFontSize + 2.6;
    const repeatHeader = opts.repeatHeaderOnPageBreak !== false;
    const borderColor: PdfRgbColor = { r: 0.796, g: 0.835, b: 0.882 };
    const headerBg: PdfRgbColor = { r: 0.937, g: 0.965, b: 1 };
    const headerFg: PdfRgbColor = { r: 0.09, g: 0.125, b: 0.2 };
    const zebraBg: PdfRgbColor = { r: 0.973, g: 0.98, b: 0.988 };

    const headerWrapped = columns.map((col) =>
      wrapTextToWidth(col.header, col.widthPt - padX * 2, 'F2', headerFontSize)
    );
    const headerMaxLines = Math.max(1, ...headerWrapped.map((l) => l.length));
    const headerHeight = padY * 2 + headerMaxLines * headerLineH;

    const drawHeaderRow = () => {
      const yBottom = this.cursorY - headerHeight;
      let cx = this.marginLeft;
      for (let c = 0; c < columns.length; c++) {
        const col = columns[c];
        this.drawRect(cx, yBottom, col.widthPt, headerHeight, headerBg, borderColor, 0.55);
        const lines = headerWrapped[c];
        for (let l = 0; l < lines.length; l++) {
          const lineText = lines[l];
          const align = col.align || 'left';
          const tw = measureTextWidthPt(lineText, 'F2', headerFontSize);
          let tx = cx + padX;
          if (align === 'right') {
            tx = cx + col.widthPt - padX - tw;
          } else if (align === 'center') {
            tx = cx + Math.max(padX, (col.widthPt - tw) / 2);
          }
          const baseline = this.cursorY - padY - headerFontSize - l * headerLineH + 1;
          this.drawTextLine(tx, baseline, lineText, 'F2', headerFontSize, headerFg);
        }
        cx += col.widthPt;
      }
      this.cursorY = yBottom;
    };

    const drawSingleRow = (
      wrappedCells: {
        lines: string[];
        font: PdfFontName;
        tone: PdfTone;
        align: PdfTextAlign;
      }[],
      rowIdx: number
    ) => {
      const maxLines = Math.max(1, ...wrappedCells.map((c) => c.lines.length));
      const rowHeight = padY * 2 + maxLines * lineH;
      const maxPrintableH = this.pageSize.height - this.marginTop - this.minContentY - headerHeight - 8;

      if (rowHeight > maxPrintableH && maxLines > 1) {
        // Guard extremely tall row by paginating slices cleanly across pages
        const linesPerSlice = Math.max(1, Math.floor((maxPrintableH - padY * 2) / lineH));
        for (let offset = 0; offset < maxLines; offset += linesPerSlice) {
          const sliceCells = wrappedCells.map((wc) => ({
            ...wc,
            lines: wc.lines.slice(offset, offset + linesPerSlice),
          }));
          const sliceMax = Math.max(1, ...sliceCells.map((c) => c.lines.length));
          const sliceH = padY * 2 + sliceMax * lineH;
          if (this.cursorY - sliceH < this.minContentY) {
            this.addPage();
            if (repeatHeader) drawHeaderRow();
          }
          renderRowBox(sliceCells, sliceH, rowIdx);
        }
        return;
      }

      if (this.cursorY - rowHeight < this.minContentY) {
        this.addPage();
        if (repeatHeader) drawHeaderRow();
      }
      renderRowBox(wrappedCells, rowHeight, rowIdx);
    };

    const renderRowBox = (
      cells: {
        lines: string[];
        font: PdfFontName;
        tone: PdfTone;
        align: PdfTextAlign;
      }[],
      rowHeight: number,
      rowIdx: number
    ) => {
      const yBottom = this.cursorY - rowHeight;
      let cx = this.marginLeft;
      for (let c = 0; c < columns.length; c++) {
        const col = columns[c];
        const cellMeta = cells[c];
        const palette = TONE_PALETTE[cellMeta.tone] || TONE_PALETTE.default;
        const fill =
          palette.bg || (rowIdx % 2 === 1 ? zebraBg : undefined);
        this.drawRect(cx, yBottom, col.widthPt, rowHeight, fill, borderColor, 0.45);
        for (let l = 0; l < cellMeta.lines.length; l++) {
          const lineText = cellMeta.lines[l];
          const tw = measureTextWidthPt(lineText, cellMeta.font, fontSize);
          let tx = cx + padX;
          if (cellMeta.align === 'right') {
            tx = cx + col.widthPt - padX - tw;
          } else if (cellMeta.align === 'center') {
            tx = cx + Math.max(padX, (col.widthPt - tw) / 2);
          }
          const baseline = this.cursorY - padY - fontSize - l * lineH + 1;
          this.drawTextLine(tx, baseline, lineText, cellMeta.font, fontSize, palette.fg);
        }
        cx += col.widthPt;
      }
      this.cursorY = yBottom;
    };

    // Ensure room for header + at least 1 row
    const firstRowPreviewH =
      rows.length > 0 ? padY * 2 + lineH : padY * 2 + lineH;
    this.ensureSpace(headerHeight + firstRowPreviewH);
    drawHeaderRow();

    for (let r = 0; r < rows.length; r++) {
      const rawRow = rows[r];
      const wrapped = columns.map((col, cIdx) => {
        const cellRaw = rawRow[cIdx];
        const obj: PdfTableCellValue =
          cellRaw !== null && typeof cellRaw === 'object'
            ? cellRaw
            : { text: String(cellRaw ?? '') };
        const font: PdfFontName =
          obj.bold || obj.tone === 'final' || obj.tone === 'danger' ? 'F2' : 'F1';
        const align: PdfTextAlign = obj.align || col.align || 'left';
        const lines = wrapTextToWidth(
          obj.text,
          col.widthPt - padX * 2,
          font,
          fontSize
        );
        return {
          lines,
          font,
          tone: obj.tone || 'default',
          align,
        };
      });
      drawSingleRow(wrapped, r);
    }

    this.cursorY -= 8;
  }

  toPdfBytes(): Uint8Array {
    const totalPages = this.pages.length;
    const footerLineColor: PdfRgbColor = { r: 0.796, g: 0.835, b: 0.882 };
    const footerTextColor: PdfRgbColor = { r: 0.392, g: 0.455, b: 0.545 };
    const footerYLine = this.marginBottom + this.footerHeight;
    const footerTextY = this.marginBottom + 6;

    const finalizedStreams = this.pages.map((ops, idx) => {
      const pageNum = idx + 1;
      const rightLabel = `Halaman ${pageNum} dari ${totalPages}`;
      const rw = measureTextWidthPt(rightLabel, 'F1', 7.5);
      const maxFooterLeftW = Math.max(80, this.contentWidth - rw - 14);
      const safeFooterLeft = truncateTextToWidth(this.footerLeftText, maxFooterLeftW, 'F1', 7.5);
      const footerOps: string[] = [
        `q 0.5 w ${fmtRgbStroke(footerLineColor)} ${fmtNum(this.marginLeft)} ${fmtNum(
          footerYLine
        )} m ${fmtNum(this.marginLeft + this.contentWidth)} ${fmtNum(footerYLine)} l S Q`,
        `BT /F1 7.5 Tf ${fmtRgbFill(footerTextColor)} 1 0 0 1 ${fmtNum(
          this.marginLeft
        )} ${fmtNum(footerTextY)} Tm ${encodePdfLiteralString(safeFooterLeft)} Tj ET`,
        `BT /F1 7.5 Tf ${fmtRgbFill(footerTextColor)} 1 0 0 1 ${fmtNum(
          this.marginLeft + this.contentWidth - rw
        )} ${fmtNum(footerTextY)} Tm ${encodePdfLiteralString(rightLabel)} Tj ET`,
      ];
      return [...ops, ...footerOps].join('\n');
    });

    // Allocate PDF Objects:
    // 1: Catalog
    // 2: Pages
    // 3: Font F1 (Helvetica)
    // 4: Font F2 (Helvetica-Bold)
    // 5: Font F3 (Helvetica-Oblique)
    // 6: Info
    // For each page i (0..totalPages-1):
    //   PageObj = 7 + i * 2
    //   ContentObj = 8 + i * 2
    const objects: string[] = [];
    const pageObjIds = finalizedStreams.map((_, i) => 7 + i * 2);

    objects[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
    objects[2] = `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${totalPages} >>`;
    objects[3] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`;
    objects[4] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>`;
    objects[5] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>`;
    objects[6] = `<< /Title ${encodePdfLiteralString(this.title)} /Author ${encodePdfLiteralString(
      this.author
    )} /Subject ${encodePdfLiteralString(this.subject)} /Creator ${encodePdfLiteralString(
      'AsesMerdeka RN-06 Vector PDF'
    )} >>`;

    const wStr = fmtNum(this.pageSize.width);
    const hStr = fmtNum(this.pageSize.height);
    for (let i = 0; i < finalizedStreams.length; i++) {
      const pageObjId = 7 + i * 2;
      const contentObjId = 8 + i * 2;
      const stream = finalizedStreams[i];
      objects[pageObjId] =
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wStr} ${hStr}] ` +
        `/Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${contentObjId} 0 R >>`;
      objects[contentObjId] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
    }

    const parts: string[] = ['%PDF-1.4\n%AsesMerdeka-RN06\n'];
    let byteCursor = parts[0].length;
    const offsets: number[] = [0];

    for (let objId = 1; objId < objects.length; objId++) {
      offsets[objId] = byteCursor;
      const chunk = `${objId} 0 obj\n${objects[objId]}\nendobj\n`;
      parts.push(chunk);
      byteCursor += chunk.length;
    }

    const xrefStart = byteCursor;
    const totalObjs = objects.length;
    const xrefLines: string[] = [`xref\n0 ${totalObjs}\n`, '0000000000 65535 f \n'];
    for (let objId = 1; objId < totalObjs; objId++) {
      xrefLines.push(`${String(offsets[objId]).padStart(10, '0')} 00000 n \n`);
    }
    const trailer =
      `trailer\n<< /Size ${totalObjs} /Root 1 0 R /Info 6 0 R >>\n` +
      `startxref\n${xrefStart}\n%%EOF\n`;

    const fullAscii = parts.join('') + xrefLines.join('') + trailer;
    if (fullAscii.length > MAX_PDF_BYTES) {
      throw new PdfCodecError(
        'EXPORT_MEMORY_LIMIT',
        `Ukuran dokumen PDF (${Math.ceil(fullAscii.length / 1024)} KB) melebihi batas aman memori browser.`
      );
    }

    const out = new Uint8Array(fullAscii.length);
    for (let i = 0; i < fullAscii.length; i++) {
      out[i] = fullAscii.charCodeAt(i) & 0xff;
    }
    return out;
  }
}

export interface PdfInspectionResult {
  readonly ok: boolean;
  readonly reason?: string;
  readonly pageCount: number;
  readonly mediaBoxes: readonly { width: number; height: number }[];
  readonly pagesText: readonly string[];
  readonly fullText: string;
  readonly hasOutOfBoundsCoordinates: boolean;
  readonly xrefValid: boolean;
}

function unescapePdfLiteralText(rawInner: string): string {
  let out = '';
  for (let i = 0; i < rawInner.length; i++) {
    const ch = rawInner[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    if (i + 1 >= rawInner.length) break;
    const next = rawInner[++i];
    if (next >= '0' && next <= '7') {
      let oct = next;
      if (i + 1 < rawInner.length && rawInner[i + 1] >= '0' && rawInner[i + 1] <= '7') {
        oct += rawInner[++i];
      }
      if (i + 1 < rawInner.length && rawInner[i + 1] >= '0' && rawInner[i + 1] <= '7') {
        oct += rawInner[++i];
      }
      const code = parseInt(oct, 8);
      if (code === 0x97) out += '—';
      else if (code === 0x96) out += '–';
      else if (code === 0x95) out += '•';
      else if (code === 0xb7) out += '·';
      else out += String.fromCharCode(code);
    } else if (next === 'n') {
      out += '\n';
    } else if (next === 'r') {
      out += '\r';
    } else if (next === 't') {
      out += '\t';
    } else {
      out += next;
    }
  }
  return out;
}

export function inspectGeneratedPdfBytes(bytes: Uint8Array): PdfInspectionResult {
  if (!bytes || bytes.byteLength < 64) {
    return {
      ok: false,
      reason: 'Berkas PDF kosong atau terlalu pendek.',
      pageCount: 0,
      mediaBoxes: [],
      pagesText: [],
      fullText: '',
      hasOutOfBoundsCoordinates: false,
      xrefValid: false,
    };
  }

  let raw = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    raw += String.fromCharCode(bytes[i]);
  }

  if (!raw.startsWith('%PDF-1.4') || !raw.trimEnd().endsWith('%%EOF')) {
    return {
      ok: false,
      reason: 'Header %PDF-1.4 atau penutup %%EOF tidak valid.',
      pageCount: 0,
      mediaBoxes: [],
      pagesText: [],
      fullText: '',
      hasOutOfBoundsCoordinates: false,
      xrefValid: false,
    };
  }

  const startXrefMatch = raw.match(/startxref\s+(\d+)\s+%%EOF/);
  if (!startXrefMatch) {
    return {
      ok: false,
      reason: 'Pointer startxref tidak ditemukan.',
      pageCount: 0,
      mediaBoxes: [],
      pagesText: [],
      fullText: '',
      hasOutOfBoundsCoordinates: false,
      xrefValid: false,
    };
  }
  const xrefOffset = parseInt(startXrefMatch[1], 10);
  if (!raw.slice(xrefOffset).startsWith('xref')) {
    return {
      ok: false,
      reason: 'Offset startxref tidak menunjuk ke tabel xref.',
      pageCount: 0,
      mediaBoxes: [],
      pagesText: [],
      fullText: '',
      hasOutOfBoundsCoordinates: false,
      xrefValid: false,
    };
  }

  // Verify every `n` entry in xref points to `<objId> 0 obj`
  const xrefBlock = raw.slice(xrefOffset, raw.indexOf('trailer', xrefOffset));
  const entryRegex = /^(\d{10})\s+\d{5}\s+(f|n)\s*$/gm;
  let objIndex = 0;
  let xrefValid = true;
  let m: RegExpExecArray | null;
  while ((m = entryRegex.exec(xrefBlock)) !== null) {
    if (m[2] === 'n') {
      const off = parseInt(m[1], 10);
      if (!raw.slice(off, off + 32).startsWith(`${objIndex} 0 obj`)) {
        xrefValid = false;
        break;
      }
    }
    objIndex++;
  }

  const mediaBoxes: { width: number; height: number }[] = [];
  const pageMatches = raw.matchAll(
    /\/Type \/Page \/Parent 2 0 R \/MediaBox \[0 0 ([\d.]+) ([\d.]+)\].*?\/Contents (\d+) 0 R/g
  );
  const pagesText: string[] = [];
  let hasOutOfBoundsCoordinates = false;

  for (const pm of pageMatches) {
    const width = Number(pm[1]);
    const height = Number(pm[2]);
    const contentObjId = Number(pm[3]);
    mediaBoxes.push({ width, height });

    const contentRe = new RegExp(
      `${contentObjId} 0 obj\\n<< \\/Length \\d+ >>\\nstream\\n([\\s\\S]*?)\\nendstream`
    );
    const cm = contentRe.exec(raw);
    const streamBody = cm?.[1] || '';

    // Check Tm coordinates for clipping / out-of-bounds
    for (const tm of streamBody.matchAll(/1 0 0 1 ([\d.-]+) ([\d.-]+) Tm/g)) {
      const tx = Number(tm[1]);
      const ty = Number(tm[2]);
      if (tx < 0 || tx > width || ty < 8 || ty > height) {
        hasOutOfBoundsCoordinates = true;
      }
    }

    // Extract literal strings before `Tj`
    const stringsOnPage: string[] = [];
    for (const sm of streamBody.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)) {
      stringsOnPage.push(unescapePdfLiteralText(sm[1]));
    }
    pagesText.push(stringsOnPage.join(' '));
  }

  return {
    ok: xrefValid && mediaBoxes.length > 0 && !hasOutOfBoundsCoordinates,
    reason: !xrefValid
      ? 'Tabel xref tidak konsisten.'
      : mediaBoxes.length === 0
      ? 'Halaman PDF tidak ditemukan.'
      : hasOutOfBoundsCoordinates
      ? 'Koordinat teks keluar batas halaman.'
      : undefined,
    pageCount: mediaBoxes.length,
    mediaBoxes,
    pagesText,
    fullText: pagesText.join('\n'),
    hasOutOfBoundsCoordinates,
    xrefValid,
  };
}
