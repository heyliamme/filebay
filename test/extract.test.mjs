import assert from 'node:assert/strict';
import { test } from 'node:test';
import { core } from './helpers.mjs';

const e = (path, extra = {}) => ({ path, isDir: false, size: 1, packed: 1, mtime: 0, encrypted: false, isLink: false, method: 0, offset: 0, ...extra });

test('planExtract rejects escape', () => {
  const plan = core.planExtract([e('ok.txt'), e('../x'), e('a/../../x'), e('/etc/passwd'), e('C:\\x'), e('a/../fine.txt'), e('d', { isDir: true })], '/tmp/out', '/');
  assert.deepEqual(plan.writes.map((w) => w.dest), ['/tmp/out/ok.txt', '/tmp/out/fine.txt']);
  assert.deepEqual(plan.dirs, ['/tmp/out/d']);
  assert.deepEqual(plan.writes[1].rel, ['fine.txt']);
  assert.deepEqual(plan.rejected.map((r) => r.path), ['../x', 'a/../../x', '/etc/passwd', 'C:\\x']);
});

test('planExtract on Windows paths', () => {
  const plan = core.planExtract([e('a/b.txt'), e('..\\up.txt')], 'C:\\out', '\\');
  assert.deepEqual(plan.writes.map((w) => w.dest), ['C:\\out\\a\\b.txt']);
  assert.equal(plan.rejected[0].reason, 'escape');
});

test('links are never extracted', () => {
  const plan = core.planExtract([e('l', { isLink: true })], '/o', '/');
  assert.deepEqual(plan.rejected, [{ path: 'l', reason: 'link' }]);
});

test('extracting a subfolder strips its path', () => {
  const plan = core.planExtract([e('src/a.ts'), e('src/b/c.ts'), e('other.txt')], '/o', '/', 'src');
  assert.deepEqual(plan.writes.map((w) => w.dest), ['/o/a.ts', '/o/b/c.ts']);
  assert.deepEqual(plan.writes[1].rel, ['b', 'c.ts']);
});
