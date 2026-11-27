// What someone types or pastes into Go to Path: `~/Downloads`, `"C:\Users\me\a b.zip"`,
// `file:///home/me/x.csv`, with stray spaces or quotes from a terminal or a file manager.

/** Turns typed or pasted text into a plain absolute-looking path, or `''` for nothing. */
export function cleanTypedPath(input: string, home: string, windows: boolean): string {
  let v = input.trim();
  // Quotes around the whole thing, as "Copy as path" in Windows Explorer and many terminals give.
  while (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v[v.length - 1] === v[0]) v = v.slice(1, -1).trim();
  if (/^file:\/\//i.test(v)) {
    let p = v.slice('file://'.length);
    // file://host/share/x on Windows is a UNC path; file:///c:/x is a drive path.
    if (!p.startsWith('/')) p = windows ? '//' + p : '/' + p.slice(p.indexOf('/') + 1);
    try {
      p = decodeURIComponent(p);
    } catch {
      // Leave stray % signs as they are.
    }
    if (windows && /^\/[a-zA-Z]:/.test(p)) p = p.slice(1);
    v = windows ? p.replace(/\//g, '\\') : p;
  }
  if (v === '~' || v.startsWith('~/') || (windows && v.startsWith('~\\'))) v = home + v.slice(1);
  return v;
}

/** Splits a typed path into the folder to list and the start of the name being typed. */
export function splitTypedPath(full: string): { dir: string; prefix: string } {
  const at = Math.max(full.lastIndexOf('/'), full.lastIndexOf('\\'));
  if (at < 0) return { dir: full, prefix: '' };
  return { dir: full.slice(0, at + 1), prefix: full.slice(at + 1) };
}
