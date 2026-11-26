import { Delimiter, parseTable } from './csvParse';
import { decodeText } from './decode';

export interface Sheet {
  name: string;
  columns: string[];
  rows: (string | number | null)[][];
}

export interface DelimitedResult {
  sheet: Sheet;
  delimiter: Delimiter;
  encoding: string;
  header: boolean;
  warnings: string[];
}

const strict = new TextDecoder('utf-8', { fatal: true });

/** Reads a CSV/TSV file's bytes: encoding (BOM, UTF-8, else Windows-1252), delimiter and header detected. */
export function parseDelimited(bytes: Uint8Array, name: string, encoding?: string, header: boolean | 'auto' = 'auto'): DelimitedResult {
  let text: string;
  let enc = 'UTF-8';
  const warnings: string[] = [];
  if (bytes[0] === 0xff && bytes[1] === 0xfe) enc = 'UTF-16 LE';
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) enc = 'UTF-16 BE';
  else if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) enc = 'UTF-8 with BOM';
  if (enc !== 'UTF-8' || encoding) {
    const r = decodeText(bytes, encoding);
    text = r.text;
    if (r.warning) warnings.push(r.warning);
    if (encoding && enc === 'UTF-8') enc = encoding;
  } else {
    try {
      text = strict.decode(bytes);
    } catch {
      text = new TextDecoder('windows-1252').decode(bytes);
      enc = 'Windows-1252';
    }
  }
  const hint: Delimiter | undefined = /\.tsv$/i.test(name) ? '\t' : /\.csv$/i.test(name) ? ',' : undefined;
  const t = parseTable(text, { delimiter: 'auto', hint, header });
  return {
    sheet: { name, columns: t.columns, rows: t.rows },
    delimiter: t.delimiter,
    encoding: enc,
    header: t.header,
    warnings: [...warnings, ...t.warnings],
  };
}
