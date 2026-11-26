import { gunzip } from 'node:zlib';
import { readGzEntry, readGzIndex, readTarEntry, readTarIndex, streamTarEntries } from './tar';
import { ArchiveError, ArchiveIndex, ArchiveKind, Source } from './types';
import { readZipEntry, readZipIndex } from './zip';

export * from './types';
export { readZipIndex, readZipEntry, zipMethodName } from './zip';
export { streamTarEntries, readTarIndex, readTarEntry, readGzIndex, readGzEntry, concat } from './tar';

/** File-name endings that are archives we read. Lower-case, longest first. */
export const ARCHIVE_EXTENSIONS = ['.tar.gz', '.zip', '.jar', '.war', '.ear', '.apk', '.aab', '.ipa', '.vsix', '.xpi', '.epub', '.nupkg', '.whl', '.tar', '.tgz', '.gz'];
/** Endings we recognise but can't read yet. */
export const UNSUPPORTED_EXTENSIONS = ['.tar.bz2', '.tbz2', '.tar.xz', '.txz', '.tar.zst', '.bz2', '.xz', '.zst', '.7z', '.rar', '.cab', '.iso'];

export function hasArchiveExtension(name: string): boolean {
  const n = name.toLowerCase();
  return ARCHIVE_EXTENSIONS.some((e) => n.endsWith(e));
}

export type Sniffed = ArchiveKind | 'unsupported' | undefined;

/** Decides the archive kind from the first bytes (at least 512 for tar) and the name. */
export function sniffKind(head: Uint8Array, name: string): Sniffed {
  const n = name.toLowerCase();
  const b = (i: number) => head[i] ?? -1;
  if (b(0) === 0x50 && b(1) === 0x4b && [3, 5, 7].includes(b(2)) && [4, 6, 8].includes(b(3))) return 'zip';
  if (b(0) === 0x1f && b(1) === 0x8b) return /\.(tar\.gz|tgz)$/.test(n) ? 'tgz' : 'gz';
  if (head.length >= 262 && String.fromCharCode(...head.subarray(257, 262)) === 'ustar') return 'tar';
  if (b(0) === 0x42 && b(1) === 0x5a && b(2) === 0x68) return 'unsupported'; // bzip2
  if (b(0) === 0xfd && b(1) === 0x37 && b(2) === 0x7a && b(3) === 0x58 && b(4) === 0x5a) return 'unsupported'; // xz
  if (b(0) === 0x37 && b(1) === 0x7a && b(2) === 0xbc && b(3) === 0xaf) return 'unsupported'; // 7z
  if (b(0) === 0x52 && b(1) === 0x61 && b(2) === 0x72 && b(3) === 0x21) return 'unsupported'; // rar
  if (b(0) === 0x28 && b(1) === 0xb5 && b(2) === 0x2f && b(3) === 0xfd) return 'unsupported'; // zstd
  if (n.endsWith('.tar') && head.length >= 512) return 'tar'; // old v7 tar without the ustar magic
  return undefined;
}

export interface Archive {
  readonly kind: ArchiveKind;
  readonly index: ArchiveIndex;
  read(path: string): Promise<Uint8Array>;
  /** Reads several files, calling `each` in archive order; one pass for a .tar.gz. */
  readEach(paths: string[], each: (path: string, data: Uint8Array) => Promise<void>): Promise<void>;
}

export interface OpenOptions {
  /** A `.tar.gz` that decompresses to at most this many bytes is kept in memory. */
  cacheBytes?: number;
  /** Refuse to read a single entry larger than this. */
  maxEntryBytes?: number;
}

const gunzipHead = (head: Uint8Array) =>
  new Promise<Uint8Array>((resolve) =>
    gunzip(head, { finishFlush: 2 /* Z_SYNC_FLUSH: tolerate a truncated stream */ }, (err, out) => resolve(err ? new Uint8Array() : new Uint8Array(out))),
  );

/** `readEach` for formats with random access: one read per file, in the order given. */
const one = (read: (p: string) => Promise<Uint8Array>) => async (paths: string[], each: (path: string, data: Uint8Array) => Promise<void>) => {
  for (const p of paths) await each(p, await read(p));
};

/** Opens an archive of any supported kind, reading only what's needed to list it. */
export async function openArchive(src: Source, name: string, opts: OpenOptions = {}): Promise<Archive> {
  const head = await src.read(0, Math.min(src.size, 4096));
  let kind = sniffKind(head, name);
  if (kind === 'unsupported') throw new ArchiveError('unsupported', `${name} is a format Filebay can't read yet (7z, rar, bzip2, xz and zstd are planned).`);
  if (kind === 'gz') {
    // A tarball named `.gz`: look inside for the tar header.
    const inner = await gunzipHead(head);
    if (inner.length >= 262 && String.fromCharCode(...inner.subarray(257, 262)) === 'ustar') kind = 'tgz';
  }
  const max = opts.maxEntryBytes ?? Infinity;
  const find = (index: ArchiveIndex, path: string) => {
    const e = index.get(path);
    if (!e) throw new ArchiveError('notFound', `${path} isn't in ${name}.`);
    return e;
  };
  if (!kind) {
    // Self-extracting archives and zips glued to other data start with something else.
    try {
      const index = await readZipIndex(src);
      const read = async (p: string) => readZipEntry(src, find(index, p), max);
      return { kind: 'zip', index, read, readEach: one(async (p: string) => readZipEntry(src, find(index, p))) };
    } catch {
      throw new ArchiveError('unsupported', `${name} isn't an archive Filebay recognises.`);
    }
  }
  switch (kind) {
    case 'zip': {
      const index = await readZipIndex(src);
      const read = async (p: string) => readZipEntry(src, find(index, p), max);
      // Extraction writes files to disk, so the editor's size limit doesn't apply to it.
      return { kind, index, read, readEach: one(async (p: string) => readZipEntry(src, find(index, p))) };
    }
    case 'tar':
    case 'tgz': {
      const gz = kind === 'tgz';
      const scan = await readTarIndex(src, gz, gz ? opts.cacheBytes ?? 0 : 0);
      return {
        kind,
        index: scan.index,
        read: async (p) => readTarEntry(src, gz, find(scan.index, p), scan.cached, max),
        readEach: (paths, each) => streamTarEntries(src, gz, paths.map((p) => find(scan.index, p)), scan.cached, (e, d) => each(e.path, d)),
      };
    }
    case 'gz': {
      const index = await readGzIndex(src, name);
      const read = async (p: string) => (find(index, p), readGzEntry(src, max));
      return { kind, index, read, readEach: one(async (p: string) => (find(index, p), readGzEntry(src))) };
    }
  }
}
export { fileSource } from './fileSource';
