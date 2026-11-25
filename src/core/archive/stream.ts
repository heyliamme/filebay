import { Readable, pipeline } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { Source } from './types';

const CHUNK = 1 << 20;

async function* raw(src: Source, from = 0): AsyncGenerator<Uint8Array> {
  for (let pos = from; pos < src.size; pos += CHUNK) yield await src.read(pos, Math.min(CHUNK, src.size - pos));
}

/** The bytes of a source, decompressed when `gz`. Call `stop()` to end early. */
export function chunks(src: Source, gz: boolean): { iter: AsyncIterable<Uint8Array>; stop(): void } {
  if (!gz) {
    const it = raw(src);
    return { iter: it, stop: () => void it.return(undefined) };
  }
  const g = createGunzip();
  pipeline(Readable.from(raw(src)), g, () => {});
  return {
    iter: g as AsyncIterable<Uint8Array>,
    stop: () => g.destroy(),
  };
}

/** Pulls exact byte counts out of a chunk stream. */
export class ByteReader {
  private queue: Uint8Array[] = [];
  private queued = 0;
  private readonly it: AsyncIterator<Uint8Array>;
  private done = false;
  /** Bytes consumed so far. */
  pos = 0;

  constructor(iter: AsyncIterable<Uint8Array>) {
    this.it = iter[Symbol.asyncIterator]();
  }

  private async fill(n: number): Promise<void> {
    while (this.queued < n && !this.done) {
      const r = await this.it.next();
      if (r.done) this.done = true;
      else if (r.value.length) {
        const v = r.value instanceof Uint8Array ? r.value : new Uint8Array(r.value);
        this.queue.push(v);
        this.queued += v.length;
      }
    }
  }

  /** Up to `n` bytes; fewer only at the end of the stream. */
  async read(n: number): Promise<Uint8Array> {
    await this.fill(n);
    const take = Math.min(n, this.queued);
    const out = new Uint8Array(take);
    let off = 0;
    while (off < take) {
      const head = this.queue[0];
      const k = Math.min(head.length, take - off);
      out.set(head.subarray(0, k), off);
      off += k;
      if (k === head.length) this.queue.shift();
      else this.queue[0] = head.subarray(k);
    }
    this.queued -= take;
    this.pos += take;
    return out;
  }

  /** Skips `n` bytes; returns how many were actually skipped. */
  async skip(n: number): Promise<number> {
    let left = n;
    while (left > 0) {
      if (!this.queued) {
        await this.fill(1);
        if (!this.queued) break;
      }
      const head = this.queue[0];
      const k = Math.min(head.length, left);
      if (k === head.length) this.queue.shift();
      else this.queue[0] = head.subarray(k);
      this.queued -= k;
      left -= k;
    }
    this.pos += n - left;
    return n - left;
  }
}
