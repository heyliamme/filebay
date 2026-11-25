import assert from 'node:assert/strict';
import { test } from 'node:test';
import { core } from './helpers.mjs';

test('archive URIs round-trip, including awkward characters and nesting', () => {
  for (const [outer, inner] of [
    ['file:///home/me/Downloads/a%20b.zip', 'src/x.ts'],
    ['file:///c%3A/Users/me/%23hash%3F.zip', 'dir with space/ä ö.txt'],
    ['file:///x.zip', ''],
  ]) {
    const u = core.toArchiveUri(outer, inner, 'a.zip');
    assert.deepEqual(core.fromArchiveUri(u.path, u.query), { outer, inner });
  }
  const first = core.toArchiveUri('file:///w/outer.zip', 'lib/inner.zip', 'outer.zip');
  const nestedOuter = `archive:${first.path}?${first.query}`;
  const second = core.toArchiveUri(nestedOuter, 'deep/inner.txt', 'inner.zip');
  assert.equal(second.path, '/inner.zip/deep/inner.txt');
  assert.deepEqual(core.fromArchiveUri(second.path, second.query), { outer: nestedOuter, inner: 'deep/inner.txt' });
});

test('the path starts with the archive name so tabs read a.zip › src › x.ts', () => {
  assert.equal(core.toArchiveUri('file:///a.zip', 'src/x.ts', 'a.zip').path, '/a.zip/src/x.ts');
  assert.equal(core.toArchiveUri('file:///a.zip', '', 'a.zip').path, '/a.zip');
});

test('an unknown version is refused', () => {
  assert.throws(() => core.fromArchiveUri('/a.zip/x', 'v=2&outer=file%3A%2F%2F%2Fa.zip'));
  assert.throws(() => core.fromArchiveUri('/a.zip/x', 'outer=file%3A%2F%2F%2Fa.zip'));
});

test('cache invalidates on mtime', () => {
  const evicted = [];
  const lru = new core.Lru(2, (v) => evicted.push(v));
  lru.set(core.stampKey('file:///a.zip', 1, 10), 'old');
  assert.equal(lru.get(core.stampKey('file:///a.zip', 2, 10)), undefined);
  lru.set('b', 'B');
  lru.set('c', 'C');
  assert.deepEqual(evicted, ['old']);
});
