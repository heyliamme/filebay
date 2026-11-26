import assert from 'node:assert/strict';
import { test } from 'node:test';
import { core, fixtureBytes } from './helpers.mjs';

test('hex dump lines: offset, 16 bytes split 8+8, ASCII column', () => {
  const bytes = new TextEncoder().encode('Hello, hex dump!\n\x00\x01');
  const lines = core.hexDump(bytes, 0x100).split('\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[0], '00000100  48 65 6c 6c 6f 2c 20 68  65 78 20 64 75 6d 70 21  |Hello, hex dump!|');
  assert.match(lines[1], /^00000110  0a 00 01 {2}/);
  assert.ok(lines[1].endsWith('|...|'));
});

test('sniffs common types', () => {
  assert.match(core.sniffType(fixtureBytes('basic.zip')), /Zip/);
  assert.equal(core.sniffType(new TextEncoder().encode('%PDF-1.7')), 'PDF document');
  assert.equal(core.sniffType(new TextEncoder().encode('just text')), 'Text');
  assert.equal(core.sniffType(new Uint8Array([0, 1, 2, 3, 4, 5])), 'Binary data');
});
