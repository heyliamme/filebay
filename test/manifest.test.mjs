// The extension manifest, the README and what the package ships.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json'));
const source = ['src/extension.ts', 'src/files/commands.ts'].map(read).join('\n');

test('every command is registered, and every menu entry names a real command', () => {
  const ids = pkg.contributes.commands.map((c) => c.command);
  for (const id of ids) assert.ok(source.includes(`'${id}'`), `${id} is not registered`);
  for (const [where, items] of Object.entries(pkg.contributes.menus)) for (const m of items) assert.ok(ids.includes(m.command), `${where}: ${m.command}`);
  for (const k of pkg.contributes.keybindings) assert.ok(ids.includes(k.command), k.command);
});

test('CSV stays text unless asked; archives, workbooks and PDFs open in the viewers', () => {
  const ed = Object.fromEntries(pkg.contributes.customEditors.map((e) => [e.viewType, e]));
  assert.equal(ed['filebay.csv'].priority, 'option');
  for (const v of ['filebay.archive', 'filebay.xlsx', 'filebay.pdf']) assert.equal(ed[v].priority, 'default', v);
  const archivePatterns = ed['filebay.archive'].selector.map((s) => s.filenamePattern);
  for (const p of ['*.zip', '*.jar', '*.apk', '*.tar', '*.tgz', '*.gz']) assert.ok(archivePatterns.includes(p), p);
});

test('the Files view sits in the Explorer, collapsed, and works on the remote side', () => {
  const v = pkg.contributes.views.explorer.find((x) => x.id === 'filebay.files');
  assert.equal(v.visibility, 'collapsed');
  assert.deepEqual(pkg.extensionKind, ['workspace']);
});

test('the archive extensions the viewer claims are the ones the core reads', async () => {
  const { createRequire } = await import('node:module');
  const core = createRequire(import.meta.url)('../dist/core.js');
  const claimed = pkg.contributes.customEditors.find((e) => e.viewType === 'filebay.archive').selector.map((s) => s.filenamePattern.slice(1));
  for (const ext of claimed) assert.ok(core.hasArchiveExtension(`x${ext}`), ext);
});

test('the README documents every setting and every palette command', () => {
  const readme = read('README.md');
  for (const key of Object.keys(pkg.contributes.configuration.properties)) assert.ok(readme.includes(`\`${key}\``), key);
  const hidden = new Set(pkg.contributes.menus.commandPalette.filter((m) => m.when === 'false').map((m) => m.command));
  for (const c of pkg.contributes.commands) if (!hidden.has(c.command)) assert.ok(readme.includes(c.title.replace(/…$/, '')), c.title);
});

test('the package ships the notices and nothing but pdf.js at runtime', () => {
  assert.match(read('.vscodeignore'), /^!ThirdPartyNotices\.txt$/m);
  const notices = read('ThirdPartyNotices.txt');
  const version = (n) => JSON.parse(read(`node_modules/${n}/package.json`)).version;
  assert.ok(notices.includes(`pdfjs-dist ${version('pdfjs-dist')}`));
  assert.ok(notices.includes(`@vscode/codicons ${version('@vscode/codicons')}`));
  assert.deepEqual(Object.keys(pkg.dependencies), ['pdfjs-dist']);
});
