import * as esbuild from 'esbuild';
import { copyFileSync, cpSync, mkdirSync, rmSync } from 'fs';

const watch = process.argv.includes('--watch');
const prod = process.argv.includes('--prod');
if (prod) rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });

const common = { bundle: true, sourcemap: !prod, minify: prod, logLevel: 'warning' };
const web = (name) => ({ ...common, entryPoints: [`webview/${name}/main.ts`], outfile: `dist/${name}.js`, platform: 'browser', format: 'iife', target: 'es2022' });
const builds = [
  { ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', platform: 'node', format: 'cjs', external: ['vscode'], target: 'node18' },
  // The pure logic on its own, for the tests.
  { ...common, entryPoints: ['src/core/index.ts'], outfile: 'dist/core.js', platform: 'node', format: 'cjs', target: 'node18', sourcemap: false },
  web('archive'),
  web('table'),
  { ...web('pdf'), format: 'esm' },
];

const copyAssets = () => {
  for (const f of ['codicon.css', 'codicon.ttf']) copyFileSync(`node_modules/@vscode/codicons/dist/${f}`, `dist/${f}`);
  for (const v of ['archive', 'table', 'pdf']) copyFileSync(`webview/${v}/style.css`, `dist/${v}.css`);
  copyFileSync('webview/shared/base.css', 'dist/base.css');
  copyFileSync('node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs', 'dist/pdf.worker.min.mjs');
  // What pdf.js loads on demand: CJK character maps, the 14 standard fonts, image decoders.
  for (const d of ['cmaps', 'standard_fonts']) cpSync(`node_modules/pdfjs-dist/${d}`, `dist/pdfjs/${d}`, { recursive: true });
  mkdirSync('dist/pdfjs/wasm', { recursive: true });
  for (const f of ['openjpeg.wasm', 'openjpeg_nowasm_fallback.js', 'jbig2.wasm', 'jbig2_nowasm_fallback.js', 'qcms_bg.wasm', 'LICENSE_JBIG2', 'LICENSE_OPENJPEG', 'LICENSE_QCMS', 'LICENSE_PDFJS_JBIG2', 'LICENSE_PDFJS_OPENJPEG', 'LICENSE_PDFJS_QCMS']) copyFileSync(`node_modules/pdfjs-dist/wasm/${f}`, `dist/pdfjs/wasm/${f}`);
};
if (watch) {
  for (const b of builds) (await esbuild.context(b)).watch();
  copyAssets();
} else {
  await Promise.all(builds.map((b) => esbuild.build(b)));
  copyAssets();
}
