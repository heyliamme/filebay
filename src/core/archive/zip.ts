import { inflateRaw } from 'node:zlib';
import { promisify } from 'node:util';
import { ArchiveEntry, ArchiveError, ArchiveIndex, Source, normalizeEntryPath } from './types';

const inflate = promisify(inflateRaw);

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_LOC64 = 0x07064b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** Compression methods we can read. Everything else gets a clear "not supported" message. */
export const zipMethodName = (m: number): string =>
  ({ 0: 'stored', 8: 'deflate', 9: 'deflate64', 12: 'bzip2', 14: 'lzma', 93: 'zstd', 95: 'xz', 98: 'ppmd', 99: 'AES' } as Record<number, string>)[m] ?? `method ${m}`;

export async function readZipIndex(src: Source): Promise<ArchiveIndex> {
  if (src.size < 22) throw new ArchiveError('corrupt', 'Not a zip file: too short.');
  // The end-of-central-directory record sits in the last 22 bytes plus up to 64 KB of comment.
  const tailLen = Math.min(src.size, 22 + 0xffff);
  const tailPos = src.size - tailLen;
  const tail = await src.read(tailPos, tailLen);
  const tv = view(tail);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === SIG_EOCD && i + 22 + tv.getUint16(i + 20, true) <= tail.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ArchiveError('corrupt', 'Not a zip file, or the end of it is missing.');
  let total = tv.getUint16(eocd + 10, true);
  let cdSize = tv.getUint32(eocd + 12, true);
  let cdOffset = tv.getUint32(eocd + 16, true);
  const eocdAbs = tailPos + eocd;

  if (eocd >= 20 && tv.getUint32(eocd - 20, true) === SIG_LOC64) {
    const z64pos = Number(tv.getBigUint64(eocd - 20 + 8, true));
    const rec = await src.read(z64pos, 56);
    const rv = view(rec);
    if (rec.length === 56 && rv.getUint32(0, true) === SIG_EOCD64) {
      total = Number(rv.getBigUint64(32, true));
      cdSize = Number(rv.getBigUint64(40, true));
      cdOffset = Number(rv.getBigUint64(48, true));
    }
  }

  // Self-extracting archives and zips glued after other data: shift every offset.
  let shift = 0;
  const cdEnd = cdOffset + cdSize;
  const expectedEnd = eocdAbs - (eocd >= 20 && tv.getUint32(eocd - 20, true) === SIG_LOC64 ? 20 + 56 : 0);
  if (cdEnd !== expectedEnd && cdEnd !== eocdAbs) shift = expectedEnd - cdEnd;
  if (cdOffset + shift < 0 || cdOffset + shift + cdSize > src.size) throw new ArchiveError('corrupt', 'The zip directory points outside the file.');

  const cd = await src.read(cdOffset + shift, cdSize);
  const cv = view(cd);
  const list: ArchiveEntry[] = [];
  let p = 0;
  if (total > 0 && cd.length < 46) throw new ArchiveError('corrupt', 'The zip directory is missing.');
  // Walk the whole directory by its size: zips with more than 65,535 entries and no ZIP64
  // record store the count modulo 65,536 (or 0xffff), so the count can't be trusted.
  for (let n = 0; p + 46 <= cd.length; n++) {
    if (cv.getUint32(p, true) !== SIG_CEN) {
      if (n >= total || total === 0xffff) break;
      throw new ArchiveError('corrupt', `The zip directory is damaged at entry ${n + 1}.`);
    }
    const madeBy = cv.getUint16(p + 4, true) >> 8;
    const flags = cv.getUint16(p + 8, true);
    const method = cv.getUint16(p + 10, true);
    const time = cv.getUint16(p + 12, true);
    const date = cv.getUint16(p + 14, true);
    let packed = cv.getUint32(p + 20, true);
    let size = cv.getUint32(p + 24, true);
    const nameLen = cv.getUint16(p + 28, true);
    const extraLen = cv.getUint16(p + 30, true);
    const commentLen = cv.getUint16(p + 32, true);
    const extAttr = cv.getUint32(p + 38, true);
    let offset = cv.getUint32(p + 42, true);
    const nameBytes = cd.subarray(p + 46, p + 46 + nameLen);
    let name = flags & 0x800 ? utf8(nameBytes) : cp437(nameBytes);
    let mtime = dosTime(date, time);

    let e = p + 46 + nameLen;
    const extraEnd = e + extraLen;
    while (e + 4 <= extraEnd) {
      const id = cv.getUint16(e, true);
      const len = cv.getUint16(e + 2, true);
      const d = e + 4;
      if (id === 0x0001) {
        let q = d;
        if (size === 0xffffffff && q + 8 <= d + len) (size = Number(cv.getBigUint64(q, true))), (q += 8);
        if (packed === 0xffffffff && q + 8 <= d + len) (packed = Number(cv.getBigUint64(q, true))), (q += 8);
        if (offset === 0xffffffff && q + 8 <= d + len) offset = Number(cv.getBigUint64(q, true));
      } else if (id === 0x7075 && len >= 5 && !(flags & 0x800)) {
        name = utf8(cd.subarray(d + 5, d + len));
      } else if (id === 0x5455 && len >= 5 && cv.getUint8(d) & 1) {
        mtime = cv.getUint32(d + 1, true) * 1000;
      }
      e = d + len;
    }
    p = extraEnd + commentLen;

    const unixMode = madeBy === 3 ? extAttr >>> 16 : 0;
    const isDir = name.endsWith('/') || name.endsWith('\\') || (unixMode & 0o170000) === 0o040000 || (madeBy === 0 && (extAttr & 0x10) !== 0 && size === 0);
    const path = normalizeEntryPath(name);
    if (!path) continue;
    list.push({
      path,
      isDir,
      size: isDir ? 0 : size,
      packed: isDir ? 0 : packed,
      mtime,
      encrypted: (flags & 1) !== 0 || method === 99,
      isLink: (unixMode & 0o170000) === 0o120000,
      method,
      offset: offset + shift,
    });
  }
  return new ArchiveIndex('zip', list);
}

/** Reads and decompresses one zip entry. `maxBytes` guards against opening something huge. */
export async function readZipEntry(src: Source, entry: ArchiveEntry, maxBytes = Infinity): Promise<Uint8Array> {
  if (entry.isDir) throw new ArchiveError('isDir', `${entry.path} is a folder.`);
  if (entry.encrypted) throw new ArchiveError('encrypted', `${entry.path} is encrypted; password-protected zips aren't supported.`);
  if (entry.method !== 0 && entry.method !== 8) throw new ArchiveError('method', `${entry.path} uses ${zipMethodName(entry.method)} compression, which isn't supported yet.`);
  if (entry.size > maxBytes) throw new ArchiveError('tooLarge', `${entry.path} is ${entry.size} bytes, more than the limit.`);
  const head = await src.read(entry.offset, 30);
  const hv = view(head);
  if (head.length < 30 || hv.getUint32(0, true) !== SIG_LOC) throw new ArchiveError('corrupt', `The zip entry ${entry.path} is damaged.`);
  const start = entry.offset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
  if (start + entry.packed > src.size) throw new ArchiveError('corrupt', `The zip entry ${entry.path} runs past the end of the file.`);
  const data = await src.read(start, entry.packed);
  if (entry.method === 0) return data;
  try {
    const out = await inflate(data, { maxOutputLength: Math.max(1, Math.min(maxBytes, entry.size || maxBytes) + 1) } as never);
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  } catch (err) {
    throw new ArchiveError('corrupt', `Couldn't decompress ${entry.path}: ${(err as Error).message}`);
  }
}

function dosTime(date: number, time: number): number {
  if (!date) return 0;
  return new Date(1980 + (date >> 9), ((date >> 5) & 15) - 1, date & 31, time >> 11, (time >> 5) & 63, (time & 31) * 2).getTime();
}

const utf8Decoder = new TextDecoder('utf-8');
function utf8(b: Uint8Array): string {
  return utf8Decoder.decode(b);
}

// Code page 437, the zip default when the UTF-8 flag is off, for bytes 0x80–0xFF.
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
const strictUtf8 = new TextDecoder('utf-8', { fatal: true });
/** Names without the UTF-8 flag: zips made on Linux and macOS are UTF-8 anyway, so try that first. */
function cp437(b: Uint8Array): string {
  let ascii = true;
  for (const c of b) if (c >= 0x80) ascii = false;
  if (ascii) return String.fromCharCode(...b);
  try {
    return strictUtf8.decode(b);
  } catch {
    // Not UTF-8: real code page 437.
  }
  let s = '';
  for (const c of b) s += c < 0x80 ? String.fromCharCode(c) : CP437_HIGH[c - 0x80];
  return s;
}
