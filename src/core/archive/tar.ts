import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { ByteReader, chunks } from './stream';
import { ArchiveEntry, ArchiveError, ArchiveIndex, Source, normalizeEntryPath } from './types';

const gunzipAsync = promisify(gunzip);
const MAX_META = 1024 * 1024;

/** Sequential reads over either a plain source (random access) or a decompressed stream. */
interface Walker {
  pos: number;
  read(n: number): Promise<Uint8Array>;
  skip(n: number): Promise<number>;
  /** Called on the way out so a gzip stream stops decompressing. */
  stop(): void;
}

function plainWalker(src: Source): Walker {
  const w: Walker = {
    pos: 0,
    async read(n) {
      const b = await src.read(w.pos, n);
      w.pos += b.length;
      return b;
    },
    async skip(n) {
      const k = Math.max(0, Math.min(n, src.size - w.pos));
      w.pos += k;
      return k;
    },
    stop() {},
  };
  return w;
}

interface Collector {
  parts: Uint8Array[];
  bytes: number;
  limit: number;
  overflow: boolean;
}

function gzWalker(src: Source, collect?: Collector): Walker {
  const c = chunks(src, true);
  let iter = c.iter;
  if (collect) {
    // Keep a copy of the decompressed bytes as they go by, until it grows past the limit.
    const inner = iter;
    iter = {
      async *[Symbol.asyncIterator]() {
        for await (const ch of inner) {
          if (!collect.overflow) {
            collect.bytes += ch.length;
            if (collect.bytes > collect.limit) {
              collect.overflow = true;
              collect.parts = [];
            } else collect.parts.push(ch instanceof Uint8Array ? ch : new Uint8Array(ch));
          }
          yield ch;
        }
      },
    };
  }
  const r = new ByteReader(iter);
  return {
    get pos() {
      return r.pos;
    },
    set pos(_v: number) {},
    read: (n) => r.read(n),
    skip: (n) => r.skip(n),
    stop: () => c.stop(),
  } as Walker;
}

const latin1 = new TextDecoder('latin1');
const utf8 = new TextDecoder('utf-8');
const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

function str(b: Uint8Array, start: number, len: number): string {
  let end = start;
  while (end < start + len && b[end] !== 0) end++;
  const bytes = b.subarray(start, end);
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return latin1.decode(bytes);
  }
}

function num(b: Uint8Array, start: number, len: number): number {
  if (b[start] & 0x80) {
    // GNU base-256 for sizes over 8 GB.
    let v = b[start] & 0x7f;
    for (let i = 1; i < len; i++) v = v * 256 + b[start + i];
    return v;
  }
  const s = latin1.decode(b.subarray(start, start + len)).replace(/\0.*$/s, '').trim();
  return s ? parseInt(s, 8) || 0 : 0;
}

function isZeroBlock(b: Uint8Array): boolean {
  for (const c of b) if (c) return false;
  return true;
}

function checksumOk(h: Uint8Array): boolean {
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
  return sum === num(h, 148, 8);
}

function parsePax(data: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  let p = 0;
  while (p < data.length) {
    let sp = p;
    while (sp < data.length && data[sp] !== 0x20) sp++;
    const digits = latin1.decode(data.subarray(p, sp));
    // A record is "<decimal length> key=value\n"; anything else ends the header.
    if (!/^\d{1,9}$/.test(digits)) break;
    const len = Number(digits);
    if (len <= sp - p || p + len > data.length) break;
    const rec = utf8.decode(data.subarray(sp + 1, p + len)).replace(/\n$/, '');
    const eq = rec.indexOf('=');
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    p += len;
  }
  return out;
}

export interface TarScan {
  index: ArchiveIndex;
  /** The whole decompressed stream, when it fit within `cacheBytes`. */
  cached?: Uint8Array;
}

/** Lists a tar (gzip-compressed when `gz`). One pass over the stream. */
export async function readTarIndex(src: Source, gz: boolean, cacheBytes = 0): Promise<TarScan> {
  const collect: Collector | undefined = gz && cacheBytes > 0 ? { parts: [], bytes: 0, limit: cacheBytes, overflow: false } : undefined;
  const w = gz ? gzWalker(src, collect) : plainWalker(src);
  const list: ArchiveEntry[] = [];
  let longName: string | undefined;
  let pax: Record<string, string> = {};
  let global: Record<string, string> = {};
  let headers = 0;
  try {
    for (;;) {
      const h = await w.read(512);
      if (h.length < 512) break;
      if (isZeroBlock(h)) break;
      if (!checksumOk(h)) {
        if (headers === 0) throw new ArchiveError('corrupt', 'Not a tar archive.');
        throw new ArchiveError('corrupt', `The tar archive is damaged after ${list.length} entries.`);
      }
      headers++;
      const type = String.fromCharCode(h[156] || 0x30);
      const size = num(h, 124, 12);
      const dataPos = w.pos;
      const padded = Math.ceil(size / 512) * 512;

      if (type === 'L' || type === 'x' || type === 'g') {
        // Names and pax records are small; a huge one is a crafted file, not a real archive.
        if (size > MAX_META) throw new ArchiveError('corrupt', `The tar archive has a ${size}-byte metadata header; it looks damaged.`);
        const data = await w.read(size);
        await w.skip(padded - size);
        if (type === 'L') longName = str(data, 0, data.length);
        else if (type === 'x') pax = parsePax(data);
        else global = { ...global, ...parsePax(data) };
        continue;
      }
      if (type === 'K') {
        await w.skip(padded);
        continue;
      }

      const ustar = latin1.decode(h.subarray(257, 262)) === 'ustar';
      const prefix = ustar ? str(h, 345, 155) : '';
      let name = str(h, 0, 100);
      if (prefix) name = `${prefix}/${name}`;
      name = pax.path ?? global.path ?? longName ?? name;
      const realSize = pax.size ? Number(pax.size) : size;
      const mtime = pax.mtime ? Number(pax.mtime) * 1000 : num(h, 136, 12) * 1000;
      const path = normalizeEntryPath(name);
      const isDir = type === '5' || (name.endsWith('/') && (type === '0' || type === '\0'));
      const isLink = type === '1' || type === '2';
      if (path) list.push({ path, isDir, size: isDir || isLink ? 0 : realSize, packed: isDir || isLink ? 0 : realSize, mtime, encrypted: false, isLink, method: h[156], offset: dataPos });
      longName = undefined;
      pax = {};
      const dataPadded = Math.ceil(realSize / 512) * 512;
      if ((await w.skip(dataPadded)) < dataPadded && realSize > 0) throw new ArchiveError('corrupt', `The tar archive ends in the middle of ${path}.`);
    }
  } catch (err) {
    if (err instanceof ArchiveError) throw err;
    throw new ArchiveError('corrupt', `Couldn't read the archive: ${(err as Error).message}`);
  } finally {
    w.stop();
  }
  const scan: TarScan = { index: new ArchiveIndex(gz ? 'tgz' : 'tar', list) };
  // Every entry's data comes before the end-of-archive blocks, so what was read is enough.
  if (collect && !collect.overflow) scan.cached = concat(collect.parts);
  return scan;
}

/**
 * Reads many files out of a tar in one pass, in archive order: what extraction uses, so a
 * big .tar.gz is decompressed once rather than once per file.
 */
export async function streamTarEntries(src: Source, gz: boolean, entries: ArchiveEntry[], cached: Uint8Array | undefined, each: (e: ArchiveEntry, data: Uint8Array) => Promise<void>): Promise<void> {
  const files = entries.filter((e) => !e.isDir && !e.isLink).sort((a, b) => a.offset - b.offset);
  if (cached || !gz) {
    for (const e of files) await each(e, await readTarEntry(src, gz, e, cached));
    return;
  }
  const w = gzWalker(src);
  try {
    for (const e of files) {
      const gap = e.offset - w.pos;
      if (gap < 0) continue; // duplicate offsets: already read
      if ((await w.skip(gap)) < gap) throw new ArchiveError('corrupt', `The archive ends before ${e.path}.`);
      const data = await w.read(e.size);
      if (data.length < e.size) throw new ArchiveError('corrupt', `The archive ends in the middle of ${e.path}.`);
      await each(e, data);
    }
  } finally {
    w.stop();
  }
}

/** Reads one file out of a tar. For a gzip-compressed tar without a cached copy, this decompresses up to the file. */
export async function readTarEntry(src: Source, gz: boolean, entry: ArchiveEntry, cached?: Uint8Array, maxBytes = Infinity): Promise<Uint8Array> {
  if (entry.isDir) throw new ArchiveError('isDir', `${entry.path} is a folder.`);
  if (entry.isLink) throw new ArchiveError('link', `${entry.path} is a link; links aren't followed.`);
  if (entry.size > maxBytes) throw new ArchiveError('tooLarge', `${entry.path} is ${entry.size} bytes, more than the limit.`);
  if (cached) return cached.subarray(entry.offset, entry.offset + entry.size);
  if (!gz) return src.read(entry.offset, entry.size);
  const w = gzWalker(src);
  try {
    if ((await w.skip(entry.offset)) < entry.offset) throw new ArchiveError('corrupt', `The archive ends before ${entry.path}.`);
    const data = await w.read(entry.size);
    if (data.length < entry.size) throw new ArchiveError('corrupt', `The archive ends in the middle of ${entry.path}.`);
    return data;
  } finally {
    w.stop();
  }
}

/** A lone `.gz` file: one entry, named from the gzip header or after the file. */
export async function readGzIndex(src: Source, fileName: string): Promise<ArchiveIndex> {
  const head = await src.read(0, Math.min(src.size, 1024));
  if (head[0] !== 0x1f || head[1] !== 0x8b) throw new ArchiveError('corrupt', 'Not a gzip file.');
  const flags = head[3];
  let name = '';
  let p = 10;
  if (flags & 4) p += 2 + (head[p] | (head[p + 1] << 8));
  if (flags & 8) {
    const end = head.indexOf(0, p);
    if (end > p) name = latin1.decode(head.subarray(p, end));
  }
  const mtime = (head[4] | (head[5] << 8) | (head[6] << 16) | (head[7] << 24)) >>> 0;
  const tail = await src.read(src.size - 4, 4);
  const size = (tail[0] | (tail[1] << 8) | (tail[2] << 16) | (tail[3] << 24)) >>> 0;
  const base = fileName.replace(/^.*[\\/]/, '');
  const path = normalizeEntryPath(name.replace(/^.*[\\/]/, '')) || base.replace(/\.gz$/i, '') || 'content';
  return new ArchiveIndex('gz', [{ path, isDir: false, size, packed: src.size, mtime: mtime * 1000, encrypted: false, isLink: false, method: 8, offset: 0 }]);
}

export async function readGzEntry(src: Source, maxBytes = Infinity): Promise<Uint8Array> {
  const all = await src.read(0, src.size);
  try {
    const out = await gunzipAsync(all, Number.isFinite(maxBytes) ? ({ maxOutputLength: maxBytes + 1 } as never) : undefined);
    if (out.length > maxBytes) throw new ArchiveError('tooLarge', 'The file is larger than the limit.');
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  } catch (err) {
    if (err instanceof ArchiveError) throw err;
    if (/maxOutputLength|buffer/i.test((err as Error).message)) throw new ArchiveError('tooLarge', 'The file is larger than the limit.');
    throw new ArchiveError('corrupt', `Couldn't decompress: ${(err as Error).message}`);
  }
}

export function concat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) out.set(p, o), (o += p.length);
  return out;
}
