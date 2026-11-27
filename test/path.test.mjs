import assert from 'node:assert/strict';
import { test } from 'node:test';
import { core } from './helpers.mjs';

test('typed and pasted paths are cleaned up', () => {
  const unix = (v) => core.cleanTypedPath(v, '/home/me', false);
  assert.equal(unix('~'), '/home/me');
  assert.equal(unix('~/Downloads/a.zip'), '/home/me/Downloads/a.zip');
  assert.equal(unix('  "/tmp/a b.csv"  '), '/tmp/a b.csv');
  assert.equal(unix("'/tmp/x'"), '/tmp/x');
  assert.equal(unix('file:///home/me/a%20b.pdf'), '/home/me/a b.pdf');
  assert.equal(unix('file:///tmp/100%'), '/tmp/100%');
  assert.equal(unix('~user/x'), '~user/x');
  assert.equal(unix(''), '');
  const win = (v) => core.cleanTypedPath(v, 'C:\\Users\\me', true);
  assert.equal(win('"C:\\Users\\me\\a b.zip"'), 'C:\\Users\\me\\a b.zip');
  assert.equal(win('~\\Downloads'), 'C:\\Users\\me\\Downloads');
  assert.equal(win('file:///c%3A/Users/me/x.csv'), 'c:\\Users\\me\\x.csv');
  assert.equal(win('file://server/share/x.txt'), '\\\\server\\share\\x.txt');
});

test('a typed path splits into the folder to list and the name being typed', () => {
  assert.deepEqual(core.splitTypedPath('/home/me/Dow'), { dir: '/home/me/', prefix: 'Dow' });
  assert.deepEqual(core.splitTypedPath('/home/me/'), { dir: '/home/me/', prefix: '' });
  assert.deepEqual(core.splitTypedPath('C:\\Users\\m'), { dir: 'C:\\Users\\', prefix: 'm' });
});
