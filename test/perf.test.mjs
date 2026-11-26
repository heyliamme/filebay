// Big inputs stay fast: a zip with 50,000 entries lists in under a second, a 200,000-row CSV
// parses in under a second. Prints the timings.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { core } from './helpers.mjs';

function bigZip(n) {
  const enc = new TextEncoder();
  const locals = [];
  const central = [];
  let offset = 0;
  const data = deflateRawSync(Buffer.from('x'));
  for (let i = 0; i < n; i++) {
    const name = enc.encode(`dir${i % 100}/file${i}.txt`);
    const loc = Buffer.alloc(30 + name.length + data.length);
    loc.writeUInt32LE(0x04034b50, 0); loc.writeUInt16LE(20, 4); loc.writeUInt16LE(8, 8);
    loc.writeUInt32LE(data.length, 18); loc.writeUInt32LE(1, 22); loc.writeUInt16LE(name.length, 26);
    loc.set(name, 30); loc.set(data, 30 + name.length);
    const cen = Buffer.alloc(46 + name.length);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(8, 10);
    cen.writeUInt32LE(data.length, 20); cen.writeUInt32LE(1, 24); cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(offset, 42);
    cen.set(name, 46);
    locals.push(loc); central.push(cen); offset += loc.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0xffff, 8); end.writeUInt16LE(0xffff, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}

test('a 50,000-entry zip lists in under a second', async () => {
  const buf = bigZip(50000);
  const t0 = performance.now();
  const a = await core.openArchive(core.bufferSource(buf), 'big.zip');
  const ms = performance.now() - t0;
  console.log(`  50k-entry zip: ${ms.toFixed(0)} ms`);
  assert.equal(a.index.fileCount, 50000);
  assert.equal(a.index.children('').length, 100);
  assert.equal(new TextDecoder().decode(await a.read('dir7/file49907.txt')), 'x');
  assert.ok(ms < 1000, `${ms} ms`);
});

test('a 200,000-row CSV parses in under a second', () => {
  const lines = ['id,name,city,amount'];
  for (let i = 0; i < 200000; i++) lines.push(`${i},Name ${i},"City, ${i % 50}",${(i * 1.5).toFixed(2)}`);
  const bytes = new TextEncoder().encode(lines.join('\n'));
  const t0 = performance.now();
  const r = core.parseDelimited(bytes, 'big.csv');
  const ms = performance.now() - t0;
  console.log(`  200k-row CSV (${(bytes.length / 1e6).toFixed(1)} MB): ${ms.toFixed(0)} ms`);
  assert.equal(r.sheet.rows.length, 200000);
  assert.ok(ms < 1000, `${ms} ms`);
});
