import assert from 'node:assert/strict';
import { test } from 'node:test';
import { names, open, text } from './helpers.mjs';

for (const f of ['ustar-gnu.tar', 'pax.tar', 'pax.tar.gz', 'renamed.gz']) {
  test(`tar: ${f}`, async () => {
    const a = await open(f, { cacheBytes: 0 });
    assert.equal(a.kind, f.endsWith('.tar') ? 'tar' : 'tgz');
    assert.deepEqual(names(a), ['dir/', 'implicit/', 'long/', 'link-to-top', 'top.txt', 'unicode-é.txt']);
    assert.deepEqual(names(a, 'implicit/only'), ['child.txt']);
    const long = 'long/' + 'n'.repeat(120) + '.txt';
    assert.equal(text(await a.read(long)), 'long name\n');
    assert.equal(text(await a.read('dir/a.txt')), 'A'.repeat(1500));
    assert.equal(text(await a.read('unicode-é.txt')), 'pax\n');
    assert.equal(a.index.get('link-to-top').isLink, true);
    await assert.rejects(a.read('link-to-top'), { code: 'link' });
    assert.equal(a.index.get('top.txt').mtime, 1715941800000);
  });
}

test('a small .tar.gz is kept in memory after listing', async () => {
  const a = await open('pax.tar.gz', { cacheBytes: 1 << 20 });
  assert.equal(text(await a.read('top.txt')), 'top level\n');
});

test('a lone .gz has one entry named from its header, or after the file', async () => {
  const named = await open('renamed-on-disk.gz');
  assert.equal(named.kind, 'gz');
  assert.deepEqual(names(named), ['notes.txt']);
  assert.equal(text(await named.read('notes.txt')), 'plain gzip\n'.repeat(10));
  assert.equal(named.index.get('notes.txt').size, 110);
  const nameless = await open('noname.log.gz');
  assert.deepEqual(names(nameless), ['noname.log']);
  assert.equal(text(await nameless.read('noname.log')), 'nameless\n');
});
