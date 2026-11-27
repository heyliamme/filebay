// End-to-end: installs the packaged extension into a throwaway VS Code profile, opens a
// workspace with archives, a CSV, a workbook and a PDF, and uses it the way a person would:
// click a zip, open a file inside it, browse the Files view (into a zip inside a zip), extract,
// open a CSV as a table, a workbook, a PDF, peek as hex, and hit a folder it can't read.
// Linux, with `code` on PATH.
//
//   npm run package && node test/e2e/run.mjs [filebay-x.y.z.vsix]
//   E2E_SHOTS=images node test/e2e/run.mjs   # also writes the README screenshots there
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { VSCode, waitFor } from './vscode.mjs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const vsix = path.resolve(process.argv[2] || `${pkg.name}-${pkg.version}.vsix`);
if (!existsSync(vsix)) throw new Error(`${vsix} not found: run npm run package first`);
const shotsFor = process.env.E2E_SHOTS ? path.resolve(process.env.E2E_SHOTS) : undefined;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'filebay-e2e-')));
const ws = path.join(root, 'demo');
const out = path.join(root, 'shots');
for (const d of [path.join(ws, 'downloads'), path.join(ws, 'reports'), path.join(ws, 'locked'), out]) mkdirSync(d, { recursive: true });
const fx = (f) => path.resolve('test/fixtures', f);
copyFileSync(fx('basic.zip'), path.join(ws, 'downloads', 'project.zip'));
copyFileSync(fx('nested.zip'), path.join(ws, 'downloads', 'bundle.zip'));
copyFileSync(fx('pax.tar.gz'), path.join(ws, 'downloads', 'logs.tar.gz'));
copyFileSync(fx('people.csv'), path.join(ws, 'reports', 'people.csv'));
copyFileSync(fx('book.xlsx'), path.join(ws, 'reports', 'book.xlsx'));
copyFileSync(fx('doc.pdf'), path.join(ws, 'reports', 'report.pdf'));
chmodSync(path.join(ws, 'locked'), 0o000);

const theme = process.env.E2E_THEME === 'light' ? 'Default Light Modern' : 'Default Dark Modern';
const settings = {
  'workbench.colorTheme': theme,
  'workbench.startupEditor': 'none',
  'workbench.tips.enabled': false,
  'telemetry.telemetryLevel': 'off',
  'security.workspace.trust.enabled': false,
  'extensions.ignoreRecommendations': true,
  'update.mode': 'none',
  'window.commandCenter': false,
  'chat.commandCenter.enabled': false,
  'workbench.secondarySideBar.defaultVisibility': 'hidden',
  'chat.disableAIFeatures': true,
  'window.dialogStyle': 'custom',
  'filebay.files.roots': ['pinned', 'workspace'],
};

const results = [];
const vs = new VSCode(root);
let step = '';
async function check(name, fn) {
  step = name;
  const t0 = Date.now();
  try {
    await fn();
    results.push(`ok   ${name} (${Date.now() - t0} ms)`);
  } catch (err) {
    results.push(`FAIL ${name}: ${err.message}`);
    await vs.screenshot(path.join(out, `fail-${results.length}.png`)).catch(() => {});
  }
}

const tabs = () => vs.editorTabs();
const editorText = () => vs.eval(`[...document.querySelectorAll('.monaco-editor .view-lines')].map((e) => e.textContent).join('\\n').replace(/\\u00a0/g, ' ')`);
const treeRows = () =>
  vs.eval(`[...document.querySelectorAll('.pane:has(> .pane-header[aria-label*="Files"]) .monaco-list-row')].map((r) => (r.querySelector('.label-name')?.textContent ?? r.textContent).trim())`);
const clickTreeRow = (label, button = 'left') =>
  vs.clickElement(
    `[...document.querySelectorAll('.pane:has(> .pane-header[aria-label*="Files"]) .monaco-list-row')].find((r) => (r.querySelector('.label-name')?.textContent ?? r.textContent).trim() === ${JSON.stringify(label)})`,
    button,
  );
const quickOpen = async (name) => {
  await vs.key('p', { ctrl: true });
  await waitFor(() => vs.quickInputVisible(), { what: 'quick open' });
  await vs.type(name);
  await sleep(700);
  await vs.key('Enter');
  await waitFor(async () => !(await vs.quickInputVisible()), { what: 'quick open to close' });
};
const shot = async (name) => {
  // Move the mouse off the tree so no tooltip ends up in the picture.
  await vs.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1200, y: 900 });
  await sleep(600);
  await vs.screenshot(path.join(out, `${name}.png`));
};
const inWebview = async (pred, expr) => vs.eval(expr, await vs.webview(pred));

try {
  vs.install(vsix, settings);
  await vs.launch(ws);
  await sleep(1500);
  // Newer VS Code greets a fresh profile with a sign-in dialog over everything.
  for (let i = 0; i < 10; i++) {
    const closed = await vs.eval(`(() => { const b = [...document.querySelectorAll('button, a, .monaco-button')].find((e) => /^Continue without Signing In$|^Skip$/.test(e.textContent.trim())); if (b) { b.click(); return true; } return false; })()`);
    if (closed) break;
    await sleep(500);
  }
  await sleep(500);

  await check('a zip clicked anywhere opens the archive viewer', async () => {
    await quickOpen('project.zip');
    const ctx = await vs.webview(`document.querySelector('td.name') && document.body.textContent.includes('readme.txt')`);
    const names = await vs.eval(`[...document.querySelectorAll('tbody td.name')].map((t) => t.textContent)`, ctx);
    if (names.join('|') !== 'docs|src|file2.txt|file10.txt|readme.txt') throw new Error(names.join('|'));
    const status = await vs.eval(`document.querySelector('.status').textContent`, ctx);
    if (!/ZIP · 6 files/.test(status)) throw new Error(status);
  });

  await check('folders in the viewer open, and .. goes back', async () => {
    const ctx = await vs.webview(`document.body.textContent.includes('readme.txt')`);
    await vs.eval(`[...document.querySelectorAll('tbody tr')].find((r) => r.textContent.startsWith('src')).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`, ctx);
    await waitFor(() => inWebview(`document.querySelector('.crumbs')?.textContent.includes('src')`, `[...document.querySelectorAll('tbody td.name')].map((t) => t.textContent).join('|') === '..|app'`), { what: 'src listing' });
    const c2 = await vs.webview(`document.querySelector('.crumbs')?.textContent.includes('src')`);
    await vs.eval(`document.querySelector('tbody tr').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`, c2);
    await vs.webview(`document.body.textContent.includes('readme.txt')`);
  });

  await check('a file inside the zip opens in the text editor, read-only', async () => {
    const ctx = await vs.webview(`document.body.textContent.includes('readme.txt')`);
    await vs.eval(`[...document.querySelectorAll('tbody tr')].find((r) => r.textContent.startsWith('readme.txt')).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`, ctx);
    await waitFor(async () => (await tabs()).some((t) => t.startsWith('readme.txt')), { what: 'readme tab' });
    await waitFor(async () => (await editorText()).includes('hello from the zip'), { what: 'readme text' });
    const ro = await vs.eval(`!!document.querySelector('.tab.active [class*="iconBadge"], .tab.active [class*="codicon-lock"]')`);
    if (!ro) throw new Error('editor is not read-only');
  });

  await check('the Files view browses the workspace and expands archives inline, nested ones too', async () => {
    await vs.command('Explorer: Focus on Files View');
    // Give the Files view the room: fold the workspace section above it (the list only draws what fits).
    await vs.clickElement(`[...document.querySelectorAll('.pane-header')].find((h) => /demo/i.test(h.getAttribute('aria-label') || h.textContent) && h.classList.contains('expanded'))`).catch(() => {});
    await waitFor(async () => (await treeRows()).some((r) => /demo/.test(r)), { what: 'workspace root in Files view' });
    await clickTreeRow('demo');
    await waitFor(async () => (await treeRows()).some((r) => /downloads/.test(r)), { what: 'downloads' });
    await clickTreeRow('downloads');
    await waitFor(async () => (await treeRows()).some((r) => /bundle\.zip/.test(r)), { what: 'bundle.zip' });
    await clickTreeRow('bundle.zip');
    await waitFor(async () => (await treeRows()).some((r) => /^lib/.test(r)), { what: 'lib in bundle.zip' });
    await clickTreeRow('lib');
    await waitFor(async () => (await treeRows()).some((r) => /inner\.zip/.test(r)), { what: 'inner.zip' });
    await clickTreeRow('inner.zip');
    await waitFor(async () => (await treeRows()).some((r) => /^deep/.test(r)), { what: 'deep in inner.zip' });
    await clickTreeRow('deep');
    await waitFor(async () => (await treeRows()).some((r) => /inner\.txt/.test(r)), { what: 'inner.txt' });
    await clickTreeRow('inner.txt');
    await waitFor(async () => (await editorText()).includes('from the inner zip'), { what: 'nested file text' });
    if (shotsFor) await shot('files');
  });

  await check('a .tar.gz expands too', async () => {
    await clickTreeRow('logs.tar.gz');
    await waitFor(async () => (await treeRows()).some((r) => /implicit/.test(r)), { what: 'tar.gz listing' });
  });

  await check('a folder it cannot read shows a quiet "Permission denied"', async () => {
    await clickTreeRow('locked');
    await waitFor(async () => (await treeRows()).some((r) => /Permission denied/.test(r)), { what: 'permission denied row' });
  });

  await check('Delete in the Files view acts on the selected item, never the open editor', async () => {
    await clickTreeRow('reports');
    await sleep(300);
    await vs.key('Delete');
    const text = await waitFor(() => vs.eval(`document.querySelector('.monaco-dialog-box')?.textContent ?? ''`), { what: 'trash dialog' });
    if (!/reports/.test(text) || /inner\.txt|readme/.test(text)) throw new Error(text.slice(0, 200));
    await vs.key('Escape');
    await sleep(300);
    if (!existsSync(path.join(ws, 'reports'))) throw new Error('reports was deleted');
  });

  await check('Go to Path (Ctrl+L) takes a pasted file path, and completes folders as you type', async () => {
    await clickTreeRow('demo');
    await sleep(300);
    await vs.key('l', { ctrl: true });
    await waitFor(() => vs.quickInputVisible(), { what: 'Go to Path' });
    await vs.key('a', { ctrl: true });
    // Pasted with quotes, the way "Copy as path" gives it.
    await vs.type(`"${path.join(ws, 'reports', 'people.csv')}"`);
    await sleep(600);
    await vs.key('Enter');
    await waitFor(async () => (await tabs()).some((t) => t.startsWith('people.csv')), { what: 'people.csv tab' });
    await waitFor(() => vs.eval(`!!document.querySelector('.pane:has(> .pane-header[aria-label*="Files"]) .monaco-list-row.selected')?.textContent.includes('people.csv')`), { what: 'people.csv selected in Files view' });
    await vs.closeTab('people.csv');

    await vs.command('Explorer: Focus on Files View');
    await vs.key('l', { ctrl: true });
    await waitFor(() => vs.quickInputVisible(), { what: 'Go to Path again' });
    await vs.key('a', { ctrl: true });
    await vs.type(ws + '/dow');
    await vs.pickQuickItem('downloads');
    await waitFor(async () => (await vs.quickInputValue()).endsWith('/downloads/'), { what: 'downloads/ in the box' });
    await waitFor(() => vs.eval(`[...document.querySelectorAll('.quick-input-widget .monaco-list-row')].some((r) => r.textContent.includes('bundle.zip'))`), { what: 'bundle.zip offered' });
    if (shotsFor) await shot('gotopath');
    await vs.key('Enter');
    await waitFor(async () => !(await vs.quickInputVisible()), { what: 'Go to Path to close' });
    await waitFor(() => vs.eval(`!!document.querySelector('.pane:has(> .pane-header[aria-label*="Files"]) .monaco-list-row.selected')?.textContent.includes('downloads')`), { what: 'downloads selected' });
  });

  await check('Extract Here unpacks next to the archive', async () => {
    await quickOpen('project.zip');
    await vs.webview(`document.body.textContent.includes('readme.txt')`);
    await vs.command('Filebay: Extract Here');
    const target = path.join(ws, 'downloads', 'project');
    await waitFor(() => existsSync(path.join(target, 'src', 'app', 'main.ts')), { what: 'extracted files' });
    if (readFileSync(path.join(target, 'readme.txt'), 'utf8') !== 'hello from the zip\n') throw new Error('wrong content');
    if (shotsFor) {
      await sleep(1500);
      await vs.clearNotifications();
      await sleep(300);
      await shot('archive');
    }
  });

  await check('a CSV still opens as text, and Open as Table shows the table', async () => {
    await quickOpen('people.csv');
    await waitFor(async () => (await editorText()).includes('id,name,note'), { what: 'csv text' });
    await vs.command('Filebay: Open as Table');
    const ctx = await vs.webview(`document.querySelector('.hcell')`);
    const head = await vs.eval(`[...document.querySelectorAll('.hcell .label')].map((e) => e.textContent).join('|')`, ctx);
    if (head !== 'id|name|note') throw new Error(head);
    const cells = await vs.eval(`[...document.querySelectorAll('.row')].map((r) => [...r.querySelectorAll('.cell')].slice(1).map((c) => c.textContent).join('|'))`, ctx);
    if (cells[1] !== '2|Bo, Jr|plain') throw new Error(cells.join(' / '));
    await vs.eval(`document.querySelectorAll('.hcell')[0].click(); document.querySelectorAll('.hcell')[0].click()`, ctx);
    const sorted = await vs.eval(`[...document.querySelectorAll('.row .cell:nth-child(2)')].map((c) => c.textContent).join(',')`, ctx);
    if (sorted !== '2,1') throw new Error(`sort desc gave ${sorted}`);
  });

  await check('an Excel workbook opens as a table with a tab per sheet', async () => {
    await quickOpen('book.xlsx');
    const ctx = await vs.webview(`document.querySelector('.tab')`);
    const t = await vs.eval(`[...document.querySelectorAll('.tab')].map((e) => e.textContent).join('|')`, ctx);
    if (t !== 'People|Second') throw new Error(t);
    const row = await vs.eval(`[...document.querySelectorAll('.row')][1].textContent`, ctx);
    if (!row.includes('1990-03-01')) throw new Error(row);
    if (shotsFor) await shot('table');
  });

  await check('a PDF renders, with page count and find', async () => {
    await quickOpen('report.pdf');
    const ctx = await vs.webview(`document.querySelector('.page canvas')`, 30000);
    const of = await vs.eval(`document.querySelector('.toolbar').textContent`, ctx);
    if (!/of 2/.test(of)) throw new Error(of);
    await waitFor(() => vs.eval(`document.querySelectorAll('.textLayer span').length > 0`, ctx), { what: 'text layer' });
    await vs.eval(`(() => { const i = document.querySelector('input.find'); i.value = 'appendix'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`, ctx);
    await waitFor(() => vs.eval(`/page 2/.test(document.querySelector('.findinfo').textContent)`, ctx), { what: 'find result' });
    if (shotsFor) await shot('pdf');
  });

  await check('Peek as Hex shows the type and bytes', async () => {
    await vs.command('Filebay: Peek as Hex');
    await waitFor(async () => (await tabs()).some((t) => t.startsWith('report.pdf.hex')), { what: 'hex tab' });
    await waitFor(async () => (await editorText()).includes('PDF document'), { what: 'hex text' });
  });

  if (vs.pageErrors.length) results.push(`note webview errors:\n  ${vs.pageErrors.join('\n  ')}`);
} catch (err) {
  results.push(`FAIL ${step || 'setup'}: ${err.stack}`);
} finally {
  await vs.close();
  chmodSync(path.join(ws, 'locked'), 0o755);
  if (shotsFor) {
    mkdirSync(shotsFor, { recursive: true });
    for (const f of ['files', 'archive', 'table', 'pdf', 'gotopath']) if (existsSync(path.join(out, `${f}.png`))) copyFileSync(path.join(out, `${f}.png`), path.join(shotsFor, `${f}-${process.env.E2E_THEME === 'light' ? 'light' : 'dark'}.png`));
  }
}

console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(failed ? `\n${failed} failed; screenshots in ${out}` : `\nall ${results.length} passed`);
if (!failed) rmSync(root, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
