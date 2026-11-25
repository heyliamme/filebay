import { open } from 'node:fs/promises';
import { Source } from './types';

/** A file on a local disk, read in ranges so a huge archive never has to fit in memory. */
export async function fileSource(path: string): Promise<Source> {
  const fh = await open(path, 'r');
  const { size } = await fh.stat();
  return {
    size,
    async read(pos, len) {
      const n = Math.max(0, Math.min(len, size - pos));
      const buf = new Uint8Array(n);
      let off = 0;
      while (off < n) {
        const { bytesRead } = await fh.read(buf, off, n - off, pos + off);
        if (!bytesRead) break;
        off += bytesRead;
      }
      return off === n ? buf : buf.subarray(0, off);
    },
    close: () => fh.close(),
  };
}
