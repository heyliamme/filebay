// Crafted files must fail fast and small, never hang or exhaust memory.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { core } from './helpers.mjs';

/** One tar header block (ustar) for `name` with `size` bytes of `type`, checksum filled in. */
function header(name, size, type = '0') {
  const h = Buffer.alloc(512);
  h.write(name, 0);
  h.write('0000644\0', 100);
  h.write(size.toString(8).padStart(11, '0') + '\0', 124);
  h.write('00000000000\0', 136);
  h.write(type, 156);
  h.write('ustar\0', 257);
  h.write('00', 263);
  h.fill(' ', 148, 156);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}
const pad = (b) => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
const tar = (...parts) => new Uint8Array(Buffer.concat([...parts, Buffer.alloc(1024)]));

test('a pax header with a negative length does not hang', async () => {
  const data = Buffer.from('-2 ');
  const buf = tar(header('PaxHeader', data.length, 'x'), pad(data), header('ok.txt', 2), pad(Buffer.from('hi')));
  const a = await core.openArchive(core.bufferSource(buf), 'x.tar');
  assert.ok(a.index.get('ok.txt'));
});

test('a pax or long-name header claiming gigabytes is refused, not buffered', async () => {
  const buf = Buffer.concat([header('././@LongLink', 4 * 1024 ** 3, 'L'), Buffer.alloc(4096)]);
  await assert.rejects(core.openArchive(core.bufferSource(new Uint8Array(gzipSync(buf))), 'x.tgz'), { code: 'corrupt' });
});

test('xlsx: a cell or row reference far out of range is ignored', async () => {
  const sheet = '<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c><c r="ZZZZZZZZ1"><v>2</v></c></row><row r="999999999"><c r="A999999999"><v>3</v></c></row></sheetData></worksheet>';
  const wb = await core.readXlsx(await xlsxWith(sheet));
  assert.deepEqual(wb.sheets[0].rows, [[1]]);
});

test('xlsx: a bad character reference does not fail the workbook', async () => {
  const sheet = '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>a&#x110000;b</t></is></c></row></sheetData></worksheet>';
  const wb = await core.readXlsx(await xlsxWith(sheet));
  assert.equal(wb.sheets[0].rows[0][0], 'a�b');
});

test('xlsx: a part that inflates past the cap is refused', async () => {
  const huge = '<worksheet><sheetData>' + ' '.repeat(5 * 1024 * 1024) + '</sheetData></worksheet>';
  await assert.rejects(core.readXlsx(await xlsxWith(huge), { maxPartBytes: 1024 * 1024 }), { code: 'tooLarge' });
});

test('UTF-16 BE with an odd byte count decodes lossily instead of throwing', () => {
  const r = core.parseDelimited(new Uint8Array([0xfe, 0xff, 0, 0x61, 0, 0x2c, 0, 0x62, 0]), 'x.csv');
  assert.ok(r.sheet);
});

test('tar entries stream out in one pass', async () => {
  const buf = tar(header('a.txt', 1), pad(Buffer.from('A')), header('b.txt', 1), pad(Buffer.from('B')));
  const got = [];
  const a = await core.openArchive(core.bufferSource(new Uint8Array(gzipSync(Buffer.from(buf)))), 'x.tar.gz', { cacheBytes: 0 });
  await a.readEach(['b.txt', 'a.txt'], async (p, data) => {
    got.push(`${p}=${new TextDecoder().decode(data)}`);
  });
  assert.deepEqual(got, ['a.txt=A', 'b.txt=B']);
});

/** A minimal .xlsx with one sheet whose XML is `sheet`. */
async function xlsxWith(sheet) {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, mkdirSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const d = mkdtempSync(path.join(tmpdir(), 'fb-xlsx-'));
  try {
    mkdirSync(path.join(d, 'xl', '_rels'), { recursive: true });
    mkdirSync(path.join(d, 'xl', 'worksheets'), { recursive: true });
    writeFileSync(path.join(d, 'xl', 'workbook.xml'), '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>');
    writeFileSync(path.join(d, 'xl', '_rels', 'workbook.xml.rels'), '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>');
    writeFileSync(path.join(d, 'xl', 'worksheets', 'sheet1.xml'), sheet);
    execFileSync('zip', ['-q', '-r', '-9', 'out.xlsx', 'xl'], { cwd: d });
    return new Uint8Array(readFileSync(path.join(d, 'out.xlsx')));
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
}
