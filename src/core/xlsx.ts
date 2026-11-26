import { ArchiveError, bufferSource } from './archive/types';
import { readZipEntry, readZipIndex } from './archive/zip';
import { Sheet } from './csv';

// A reader for the values in an .xlsx/.xlsm workbook: sheet names, shared and inline strings,
// numbers, booleans, errors, and dates (from the cell's number format, 1900 or 1904 system).
// Formulas show their last calculated value; styles, merged cells and charts are ignored.

const utf8 = new TextDecoder('utf-8');

const codePoint = (n: number) => (Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '\ufffd');

/** Excel's own limits: anything past them is a crafted file. */
const MAX_COLS = 16384;
const MAX_ROWS = 1048576;

function unescapeXml(s: string): string {
  return s
    .replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e: string) =>
      e[0] === '#' ? codePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[e],
    )
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag);
  return m ? unescapeXml(m[1]) : undefined;
}

/** The text of every <t> in a fragment, skipping phonetic runs. */
function textOf(xml: string): string {
  let out = '';
  const clean = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g;
  for (let m; (m = re.exec(clean)); ) out += m[1] ? unescapeXml(m[1]) : '';
  return out;
}

/** Column letters to a 0-based index: A → 0, AA → 26. */
export function columnIndex(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    const c = ch.charCodeAt(0);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

export function columnName(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

function isDateFormat(code: string): boolean {
  const bare = code.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '');
  return /[dmyhs]/i.test(bare) && !/^[#0.,%\s]*$/.test(bare);
}

/** A spreadsheet serial date to text: `2024-05-17`, or with a time when it has one. */
export function serialToDate(serial: number, date1904: boolean): string {
  const whole = Math.floor(serial);
  // 1900 system: serial 1 is 1 Jan 1900 and serial 60 the 29 Feb 1900 that never was, so
  // every later serial is one day ahead. 1904 system: serial 0 is 1 Jan 1904.
  const epochDays = date1904 ? whole - 24107 : whole < 60 ? whole - 25568 : whole - 25569;
  const d = new Date(epochDays * 86400000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const secs = Math.round((serial - whole) * 86400) % 86400;
  if (!secs) return date;
  const t = `${pad(Math.floor(secs / 3600))}:${pad(Math.floor((secs % 3600) / 60))}${secs % 60 ? ':' + pad(secs % 60) : ''}`;
  return whole === 0 && !date1904 ? t : `${date} ${t}`;
}

export interface Workbook {
  sheets: Sheet[];
  date1904: boolean;
}

export interface XlsxOptions {
  /** Refuse a workbook part (a sheet, the shared strings) that decompresses to more than this. */
  maxPartBytes?: number;
}

export async function readXlsx(bytes: Uint8Array, opts: XlsxOptions = {}): Promise<Workbook> {
  const maxPart = opts.maxPartBytes ?? 256 * 1024 * 1024;
  const src = bufferSource(bytes);
  let index;
  try {
    index = await readZipIndex(src);
  } catch {
    throw new ArchiveError('corrupt', 'Not an .xlsx workbook (it isn’t a zip file). Old .xls files aren’t supported.');
  }
  const read = async (path: string): Promise<string | undefined> => {
    const e = index.get(path);
    if (!e) return undefined;
    if (e.encrypted) throw new ArchiveError('encrypted', 'This workbook is password-protected.');
    if (e.size > maxPart) throw new ArchiveError('tooLarge', `${path} in this workbook is ${Math.round(e.size / 1048576)} MB uncompressed, more than the limit.`);
    return utf8.decode(await readZipEntry(src, e, maxPart));
  };
  if (index.get('EncryptionInfo')) throw new ArchiveError('encrypted', 'This workbook is password-protected.');

  const wb = await read('xl/workbook.xml');
  if (!wb) throw new ArchiveError('corrupt', 'Not an .xlsx workbook: xl/workbook.xml is missing.');
  const prMatch = /<workbookPr\b[^>]*>/.exec(wb);
  const d1904 = prMatch ? attr(prMatch[0], 'date1904') : undefined;
  const date1904 = d1904 === '1' || d1904 === 'true';

  const rels = new Map<string, string>();
  const relsXml = (await read('xl/_rels/workbook.xml.rels')) ?? '';
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], 'Id');
    const target = attr(m[0], 'Target');
    if (id && target) rels.set(id, target.startsWith('/') ? target.slice(1) : `xl/${target}`.replace(/\/\.\//g, '/'));
  }

  const shared: string[] = [];
  const ss = await read('xl/sharedStrings.xml');
  if (ss) for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)) shared.push(m[1] ? textOf(m[1]) : '');

  const dateStyles = new Set<number>();
  const styles = await read('xl/styles.xml');
  if (styles) {
    const custom = new Map<number, string>();
    for (const m of styles.matchAll(/<numFmt\b[^>]*>/g)) custom.set(Number(attr(m[0], 'numFmtId')), attr(m[0], 'formatCode') ?? '');
    const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? '';
    let i = 0;
    for (const m of xfs.matchAll(/<xf\b[^>]*?(?:\/>|>)/g)) {
      const id = Number(attr(m[0], 'numFmtId') ?? 0);
      if (BUILTIN_DATE.has(id) || (custom.has(id) && isDateFormat(custom.get(id)!))) dateStyles.add(i);
      i++;
    }
  }

  const sheets: Sheet[] = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const name = attr(m[0], 'name') ?? `Sheet${sheets.length + 1}`;
    const rid = attr(m[0], 'r:id') ?? attr(m[0], 'id');
    const state = attr(m[0], 'state');
    const path = rid ? rels.get(rid) : undefined;
    const xml = path ? await read(path) : undefined;
    if (!xml) continue;
    if (state === 'hidden' || state === 'veryHidden') continue;
    sheets.push(readSheet(name, xml, shared, dateStyles, date1904));
  }
  return { sheets, date1904 };
}

function readSheet(name: string, xml: string, shared: string[], dateStyles: Set<number>, date1904: boolean): Sheet {
  const rows: (string | number | null)[][] = [];
  let width = 0;
  let nextRow = 0;
  const data = /<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/.exec(xml)?.[1] ?? '';
  for (const rm of data.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number(attr(rm[1], 'r') ?? nextRow + 1) - 1;
    if (!Number.isInteger(r) || r < 0 || r >= MAX_ROWS) continue;
    nextRow = r + 1;
    const row: (string | number | null)[] = [];
    let nextCol = 0;
    for (const cm of (rm[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(cm[1], 'r');
      const col = ref ? columnIndex(ref) : nextCol;
      if (col < 0 || col >= MAX_COLS) continue;
      nextCol = col + 1;
      const t = attr(cm[1], 't') ?? 'n';
      const s = Number(attr(cm[1], 's') ?? -1);
      const body = cm[2] ?? '';
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value: string | number | null = null;
      if (t === 's') value = v !== undefined ? shared[Number(v)] ?? '' : null;
      else if (t === 'inlineStr') value = textOf(/<is>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? '');
      else if (t === 'str') value = v !== undefined ? unescapeXml(v) : null;
      else if (t === 'b') value = v === '1' ? 'TRUE' : v === '0' ? 'FALSE' : null;
      else if (t === 'e') value = v !== undefined ? unescapeXml(v) : null;
      else if (t === 'd') value = v !== undefined ? unescapeXml(v).replace('T', ' ').replace(/(\.\d+)?Z$/, '') : null;
      else if (v !== undefined) {
        const num = Number(v);
        value = Number.isFinite(num) ? (dateStyles.has(s) ? serialToDate(num, date1904) : num) : v;
      }
      if (value === null) continue;
      while (row.length < col) row.push(null);
      row[col] = value;
    }
    while (rows.length < r) rows.push([]);
    rows[r] = row;
    width = Math.max(width, row.length);
  }
  // Drop empty rows at the end.
  while (rows.length && rows[rows.length - 1].every((c) => c === null || c === '')) rows.pop();
  return { name, columns: Array.from({ length: width }, (_, i) => columnName(i)), rows };
}
