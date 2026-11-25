import assert from 'node:assert/strict';
import { test } from 'node:test';
import { core, fixtureBytes } from './helpers.mjs';

test('csv quoted newline crlf bom', () => {
  const r = core.parseDelimited(fixtureBytes('people.csv'), 'people.csv');
  assert.equal(r.encoding, 'UTF-8 with BOM');
  assert.deepEqual(r.sheet.columns, ['id', 'name', 'note']);
  assert.deepEqual(r.sheet.rows, [['1', 'Ana', 'multi\r\nline'], ['2', 'Bo, Jr', 'plain']]);
});

test('semicolons with decimal commas are detected', () => {
  const r = core.parseDelimited(fixtureBytes('semi.csv'), 'semi.csv');
  assert.equal(r.delimiter, ';');
  assert.deepEqual(r.sheet.rows[0], ['Hà Nội', '1,5']);
});

test('UTF-16 TSV and Windows-1252 CSV', () => {
  const t = core.parseDelimited(fixtureBytes('utf16.tsv'), 'utf16.tsv');
  assert.equal(t.encoding, 'UTF-16 LE');
  assert.equal(t.delimiter, '\t');
  assert.deepEqual([t.sheet.columns, t.sheet.rows], [['name', 'city'], [['Ana', 'Huế']]]);
  const l = core.parseDelimited(fixtureBytes('latin1.csv'), 'latin1.csv');
  assert.equal(l.encoding, 'Windows-1252');
  assert.deepEqual(l.sheet.rows, [['José', 'Málaga']]);
});

test('xlsx: shared strings, numbers, booleans, dates, gaps, hidden sheets', async () => {
  const wb = await core.readXlsx(fixtureBytes('book.xlsx'));
  assert.deepEqual(wb.sheets.map((s) => s.name), ['People', 'Second']);
  const [people, second] = wb.sheets;
  assert.deepEqual(people.columns, ['A', 'B', 'C', 'D']);
  assert.deepEqual(people.rows[0], ['Name', 'Born', 'Score', 'Active']);
  assert.deepEqual(people.rows[1], ['Ana', '1990-03-01', 9.5, 'TRUE']);
  assert.deepEqual(people.rows[2], ['Bé & <Co>', '2024-05-17 10:30', 7, 'FALSE']);
  assert.deepEqual(people.rows[3], []);
  assert.deepEqual(people.rows[4], ['after a gap', null, 3]);
  assert.deepEqual(second.rows, [[], [null, 'only B2']]);
});

test('xlsx: 1904 date system', async () => {
  const wb = await core.readXlsx(fixtureBytes('book1904.xlsx'));
  assert.equal(wb.date1904, true);
  assert.equal(wb.sheets[0].rows[0][0], '2000-01-01');
});

test('serial dates in the 1900 system', () => {
  assert.equal(core.serialToDate(1, false), '1900-01-01');
  assert.equal(core.serialToDate(61, false), '1900-03-01');
  assert.equal(core.serialToDate(45429.4375, false), '2024-05-17 10:30');
  assert.equal(core.columnName(0), 'A');
  assert.equal(core.columnName(27), 'AB');
  assert.equal(core.columnIndex('AB12'), 27);
});

test('not a workbook', async () => {
  await assert.rejects(core.readXlsx(new TextEncoder().encode('nope')), { code: 'corrupt' });
});
