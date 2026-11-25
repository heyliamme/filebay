import * as nodePath from 'node:path';
import { ArchiveEntry } from './archive/types';

export interface ExtractPlan {
  /** `rel` is the destination split into path segments under `target`. */
  writes: { entry: ArchiveEntry; dest: string; rel: string[] }[];
  dirs: string[];
  dirRels: string[][];
  rejected: { path: string; reason: 'escape' | 'link' }[];
}

/**
 * Where each entry would land under `target`. Anything that would end up outside `target`
 * (`..`, absolute paths, drive letters) and every link is rejected rather than written.
 * `strip` removes a leading folder from every path (extracting a subfolder of the archive).
 */
export function planExtract(entries: ArchiveEntry[], target: string, sep: '/' | '\\', strip = ''): ExtractPlan {
  const P = sep === '\\' ? nodePath.win32 : nodePath.posix;
  const root = P.resolve(target);
  const rootWithSep = root.endsWith(sep) ? root : root + sep;
  const plan: ExtractPlan = { writes: [], dirs: [], dirRels: [], rejected: [] };
  const prefix = strip ? strip.replace(/\/+$/, '') + '/' : '';
  for (const entry of entries) {
    if (prefix && !entry.path.startsWith(prefix) && entry.path !== strip) continue;
    const rel = prefix ? entry.path.slice(prefix.length) : entry.path;
    if (!rel) continue;
    if (entry.isLink) {
      plan.rejected.push({ path: entry.path, reason: 'link' });
      continue;
    }
    const segs = rel.split(/[\\/]/);
    const absolute = /^[a-zA-Z]:/.test(rel) || rel.startsWith('/') || rel.startsWith('\\');
    const dest = P.resolve(root, ...segs);
    if (absolute || !(dest + (entry.isDir ? sep : '')).startsWith(rootWithSep) || dest === root) {
      plan.rejected.push({ path: entry.path, reason: 'escape' });
      continue;
    }
    const relSegs = P.relative(root, dest).split(sep);
    if (entry.isDir) plan.dirs.push(dest), plan.dirRels.push(relSegs);
    else plan.writes.push({ entry, dest, rel: relSegs });
  }
  return plan;
}
