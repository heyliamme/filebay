/**
 * The `archive:` URI format. Frozen since 0.1: editors, recent files and saved workspaces keep
 * these, so a change needs a new `v` and a migration.
 *
 *   archive:/<archive file name>/<path inside>?v=1&outer=<encodeURIComponent(outer URI)>
 *
 * The first path segment is only there so tabs and breadcrumbs read `a.zip › src › x.ts`; the
 * outer URI in the query is what's opened. It can itself be an `archive:` URI (an archive inside
 * an archive).
 */
export const ARCHIVE_SCHEME = 'archive';
export const URI_VERSION = '1';

export interface ArchiveRef {
  outer: string;
  inner: string;
}

export function toArchiveUri(outer: string, inner: string, outerName: string): { path: string; query: string } {
  const name = (outerName || 'archive').replace(/[\\/]/g, '_');
  const clean = inner.split('/').filter(Boolean).join('/');
  return { path: `/${name}${clean ? '/' + clean : ''}`, query: `v=${URI_VERSION}&outer=${encodeURIComponent(outer)}` };
}

export function fromArchiveUri(path: string, query: string): ArchiveRef {
  let v: string | undefined;
  let outer: string | undefined;
  for (const part of query.split('&')) {
    const eq = part.indexOf('=');
    const k = eq < 0 ? part : part.slice(0, eq);
    const val = eq < 0 ? '' : part.slice(eq + 1);
    if (k === 'v') v = val;
    else if (k === 'outer') outer = decodeURIComponent(val);
  }
  if (v !== URI_VERSION || !outer) throw new Error(`Not a Filebay archive address (version ${v ?? 'missing'}).`);
  const segs = path.split('/').filter(Boolean);
  return { outer, inner: segs.slice(1).join('/') };
}
