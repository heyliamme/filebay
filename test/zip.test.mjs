import assert from 'node:assert/strict';
import { test } from 'node:test';
import { core, fixtureBytes, names, open, text } from './helpers.mjs';

test('lists a zip: folders first, natural order, implicit folders filled in', async () => {
  const a = await open('basic.zip');
  assert.equal(a.kind, 'zip');
  assert.deepEqual(names(a), ['docs/', 'src/', 'file2.txt', 'file10.txt', 'readme.txt']);
  assert.deepEqual(names(a, 'src'), ['app/']);
  assert.equal(a.index.get('src').implicit, true);
  assert.deepEqual(names(a, 'src/app'), ['main.ts', 'util.ts']);
  assert.equal(a.index.get('docs').implicit, undefined);
  const readme = a.index.get('readme.txt');
  assert.equal(readme.size, 19);
  assert.equal(new Date(readme.mtime).getFullYear(), 2024);
});

test('reads stored and deflated entries', async () => {
  const a = await open('basic.zip');
  assert.equal(text(await a.read('readme.txt')), 'hello from the zip\n');
  assert.equal(text(await a.read('docs/guide.md')), '# Guide\n' + 'line\n'.repeat(200));
});

test('ZIP64, data descriptors and prepended data', async () => {
  assert.equal(text(await (await open('zip64.zip')).read('big.bin')), 'z64'.repeat(1000));
  assert.equal(text(await (await open('stream.zip')).read('streamed.txt')), 'streamed content\n'.repeat(50));
  const sfx = await open('sfx.zip');
  assert.equal(text(await sfx.read('src/app/main.ts')), 'export const x = 1;\n');
});

test('names: code page 437 without the UTF-8 flag, UTF-8 with it', async () => {
  const a = await open('names.zip');
  assert.ok(a.index.get('grün.........txt'), [...a.index.entries.keys()].join());
  assert.ok(a.index.get('tiếng việt.txt'));
});

test('backslashes become folders; .. stays visible for extraction to reject', async () => {
  const a = await open('evil.zip');
  assert.equal(text(await a.read('win/style/path.txt')), 'backslash');
  assert.ok(a.index.get('../escape.txt'));
});

test('nested zip opens from the bytes of the outer one', async () => {
  const outer = await open('nested.zip');
  const inner = await core.openArchive(core.bufferSource(await outer.read('lib/inner.zip')), 'inner.zip');
  assert.equal(text(await inner.read('deep/inner.txt')), 'from the inner zip\n');
});

test('encrypted, truncated, missing and too-large entries fail with a code', async () => {
  const enc = await open('encrypted.zip');
  assert.equal(enc.index.get('secret.txt').encrypted, true);
  await assert.rejects(enc.read('secret.txt'), { code: 'encrypted' });
  await assert.rejects(open('truncated.zip'), { code: 'corrupt' });
  const a = await open('basic.zip', { maxEntryBytes: 10 });
  await assert.rejects(a.read('docs/guide.md'), { code: 'tooLarge' });
  await assert.rejects(a.read('nope.txt'), { code: 'notFound' });
  await assert.rejects(a.read('docs'), { code: 'isDir' });
});

test('sniffs kinds by content, and refuses formats it cannot read', async () => {
  assert.equal(core.sniffKind(fixtureBytes('basic.zip'), 'whatever.bin'), 'zip');
  assert.equal(core.sniffKind(fixtureBytes('pax.tar'), 'x'), 'tar');
  assert.equal(core.sniffKind(fixtureBytes('data.tar.bz2'), 'data.tar.bz2'), 'unsupported');
  assert.equal(core.sniffKind(new TextEncoder().encode('hello'), 'a.txt'), undefined);
  await assert.rejects(open('data.tar.bz2'), { code: 'unsupported' });
  assert.equal(core.hasArchiveExtension('A.TAR.GZ'), true);
  assert.equal(core.hasArchiveExtension('a.txt'), false);
});
