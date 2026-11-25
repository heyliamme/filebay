/** One file or folder inside an archive. Paths use `/`, have no leading `/` and no trailing `/`. */
export interface ArchiveEntry {
  path: string;
  isDir: boolean;
  /** Uncompressed size in bytes (0 for folders). */
  size: number;
  /** Stored (compressed) size in bytes; equals `size` when not compressed. */
  packed: number;
  /** Modification time, ms since the epoch (0 when unknown). */
  mtime: number;
  encrypted: boolean;
  /** Symbolic or hard link (tar). Listed, never read or extracted. */
  isLink: boolean;
  /** Format-specific: zip compression method, tar typeflag. */
  method: number;
  /** Format-specific: zip local header offset, tar data offset (in the decompressed stream). */
  offset: number;
  /** True for folders that exist only because a file path runs through them. */
  implicit?: boolean;
}

export type ArchiveKind = 'zip' | 'tar' | 'tgz' | 'gz';

export class ArchiveError extends Error {
  constructor(
    readonly code: 'encrypted' | 'method' | 'tooLarge' | 'corrupt' | 'unsupported' | 'notFound' | 'isDir' | 'link',
    message: string,
  ) {
    super(message);
    this.name = 'ArchiveError';
  }
}

/** Random access to the bytes of an archive. */
export interface Source {
  readonly size: number;
  read(pos: number, len: number): Promise<Uint8Array>;
  close?(): Promise<void>;
}

export function bufferSource(buf: Uint8Array): Source {
  return {
    size: buf.length,
    async read(pos, len) {
      return buf.subarray(pos, Math.min(buf.length, pos + len));
    },
  };
}

/** The listing of an archive, with folders filled in for every path that runs through one. */
export class ArchiveIndex {
  readonly entries = new Map<string, ArchiveEntry>();
  private readonly kids = new Map<string, Set<string>>();

  constructor(readonly kind: ArchiveKind, list: ArchiveEntry[]) {
    this.kids.set('', new Set());
    for (const e of list) {
      if (!e.path) continue;
      const prev = this.entries.get(e.path);
      // A later duplicate wins, like unzip; an explicit folder replaces an implicit one.
      if (prev && prev.isDir && !e.isDir && !prev.implicit) continue;
      this.entries.set(e.path, e);
      this.link(e.path);
      if (e.isDir && !this.kids.has(e.path)) this.kids.set(e.path, new Set());
    }
  }

  private link(path: string): void {
    const cut = path.lastIndexOf('/');
    const parent = cut < 0 ? '' : path.slice(0, cut);
    if (parent && !this.entries.has(parent)) {
      this.entries.set(parent, { path: parent, isDir: true, size: 0, packed: 0, mtime: 0, encrypted: false, isLink: false, method: 0, offset: 0, implicit: true });
      this.link(parent);
    }
    let set = this.kids.get(parent);
    if (!set) this.kids.set(parent, (set = new Set()));
    set.add(path);
  }

  get(path: string): ArchiveEntry | undefined {
    return this.entries.get(path);
  }

  isDir(path: string): boolean {
    return path === '' || this.entries.get(path)?.isDir === true;
  }

  /** Direct children of a folder (`''` for the root), folders first, then natural name order. */
  children(dir: string): ArchiveEntry[] {
    const set = this.kids.get(dir);
    if (!set) return [];
    return [...set].map((p) => this.entries.get(p)!).sort(compareEntries);
  }

  get fileCount(): number {
    let n = 0;
    for (const e of this.entries.values()) if (!e.isDir) n++;
    return n;
  }
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function compareNames(a: string, b: string): number {
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

function compareEntries(a: ArchiveEntry, b: ArchiveEntry): number {
  if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
  return compareNames(baseName(a.path), baseName(b.path));
}

/**
 * Normalises a path stored in an archive: `\` becomes `/`, leading `/`, `./` and drive
 * letters go, `.` segments go, trailing `/` goes. `..` segments are kept so extraction can
 * reject them; the listing shows them as they are.
 */
export function normalizeEntryPath(raw: string): string {
  let p = raw.replace(/\\/g, '/');
  p = p.replace(/^[a-zA-Z]:(?=\/|$)/, '');
  const parts = p.split('/').filter((s) => s !== '' && s !== '.');
  return parts.join('/');
}
