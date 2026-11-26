import { GlobalWorkerOptions, PasswordResponses, TextLayer, getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/display/api';
import type { FromPdfView, ToPdfView } from '../../src/protocol';
import { formatBytes, getState, h, icon, post, setState, showMessage } from '../shared/vscode';

type Fit = 'width' | 'page' | number;
interface State {
  page: number;
  fit: Fit;
  outline: boolean;
}

const send = (m: FromPdfView) => post(m);
const app = document.getElementById('app')!;
const dist = document.body.dataset.dist!;
const saved = getState<State>();
const state: State = { page: saved.page ?? 1, fit: saved.fit ?? 'width', outline: saved.outline ?? false };

let pdf: PDFDocumentProxy | undefined;
let pages: { el: HTMLDivElement; page?: PDFPageProxy; w: number; h: number; rendered: number; task?: { cancel(): void } }[] = [];
let scale = 1;
let viewer: HTMLDivElement;
let pageInput: HTMLInputElement;
let countLabel: HTMLSpanElement;
let zoomLabel: HTMLSpanElement;
let findInfo: HTMLSpanElement;
let side: HTMLDivElement;
let observer: IntersectionObserver | undefined;
let resizer: ResizeObserver | undefined;
let loading: { destroy(): Promise<void> } | undefined;
let pageTexts: string[] | undefined;
let matches: number[] = [];
let matchAt = -1;

function setupWorker(code: string): void {
  if (GlobalWorkerOptions.workerPort) return;
  // A webview can't start a worker from its resource URL (another origin), so start it from a blob.
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  GlobalWorkerOptions.workerPort = new Worker(url, { type: 'module' });
}

function toolbar(): HTMLElement {
  pageInput = h('input.page', {
    type: 'number',
    min: 1,
    value: state.page,
    'aria-label': 'Page',
    onchange: () => goTo(Number(pageInput.value)),
  }) as HTMLInputElement;
  countLabel = h('span.muted');
  zoomLabel = h('span.zoom.muted');
  findInfo = h('span.muted.findinfo');
  const find = h('input.find', {
    type: 'search',
    placeholder: 'Find in document',
    'aria-label': 'Find in document',
    onkeydown: (ev: Event) => {
      const k = ev as KeyboardEvent;
      if (k.key === 'Enter') void runFind((k.target as HTMLInputElement).value, k.shiftKey ? -1 : 1);
    },
    oninput: (ev: Event) => {
      if (!(ev.target as HTMLInputElement).value) (matches = []), (findInfo.textContent = '');
    },
  });
  return h(
    'div.toolbar',
    {},
    h('button.icon', { title: 'Outline', 'aria-label': 'Toggle outline', 'aria-pressed': String(state.outline), onclick: toggleOutline }, icon('list-tree')),
    h('button.icon', { title: 'Previous page', 'aria-label': 'Previous page', onclick: () => goTo(state.page - 1) }, icon('chevron-up')),
    h('button.icon', { title: 'Next page', 'aria-label': 'Next page', onclick: () => goTo(state.page + 1) }, icon('chevron-down')),
    pageInput,
    countLabel,
    h('span.sep'),
    h('button.icon', { title: 'Zoom out', 'aria-label': 'Zoom out', onclick: () => zoomBy(1 / 1.2) }, icon('zoom-out')),
    zoomLabel,
    h('button.icon', { title: 'Zoom in', 'aria-label': 'Zoom in', onclick: () => zoomBy(1.2) }, icon('zoom-in')),
    h('button', { title: 'Fit the page width', onclick: () => setFit('width') }, 'Fit Width'),
    h('button', { title: 'Fit the whole page', onclick: () => setFit('page') }, 'Fit Page'),
    h('span.spacer'),
    find,
    findInfo,
  );
}

function toggleOutline(): void {
  state.outline = !state.outline;
  setState({ outline: state.outline });
  side.hidden = !state.outline;
  app.querySelector('[aria-label="Toggle outline"]')?.setAttribute('aria-pressed', String(state.outline));
  void relayout();
}

function setFit(f: Fit): void {
  state.fit = f;
  setState({ fit: f });
  void relayout();
}

function zoomBy(k: number): void {
  setFit(Math.max(0.25, Math.min(6, scale * k)));
}

function computeScale(): number {
  const first = pages[0];
  if (!first) return 1;
  const availW = viewer.clientWidth - 32;
  const availH = viewer.clientHeight - 24;
  if (state.fit === 'width') return availW / first.w;
  if (state.fit === 'page') return Math.min(availW / first.w, availH / first.h);
  return state.fit;
}

async function relayout(): Promise<void> {
  const keepPage = state.page;
  scale = computeScale();
  zoomLabel.textContent = `${Math.round(scale * 100)}%`;
  for (const p of pages) {
    p.el.style.width = `${Math.floor(p.w * scale)}px`;
    p.el.style.height = `${Math.floor(p.h * scale)}px`;
    if (p.rendered && p.rendered !== scale) {
      p.task?.cancel();
      p.rendered = 0;
      p.el.replaceChildren();
    }
  }
  pages[keepPage - 1]?.el.scrollIntoView({ block: 'start' });
  observePages();
}

function observePages(): void {
  observer?.disconnect();
  observer = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const i = Number((e.target as HTMLElement).dataset.i);
        if (e.isIntersecting) void renderPage(i);
      }
    },
    { root: viewer, rootMargin: '600px 0px' },
  );
  for (const p of pages) observer.observe(p.el);
}

async function renderPage(i: number): Promise<void> {
  const p = pages[i];
  if (!pdf || p.rendered === scale) return;
  p.rendered = scale;
  p.page ??= await pdf.getPage(i + 1);
  const viewport = p.page.getViewport({ scale });
  const ratio = window.devicePixelRatio || 1;
  const canvas = h('canvas', { 'aria-hidden': 'true' });
  canvas.width = Math.floor(viewport.width * ratio);
  canvas.height = Math.floor(viewport.height * ratio);
  canvas.style.width = `${Math.floor(viewport.width)}px`;
  canvas.style.height = `${Math.floor(viewport.height)}px`;
  const text = h('div.textLayer');
  p.el.replaceChildren(canvas, text);
  const task = p.page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined } as never);
  p.task = task;
  try {
    await task.promise;
    text.style.setProperty('--total-scale-factor', String(scale));
    text.style.setProperty('--scale-factor', String(scale));
    await new TextLayer({ textContentSource: p.page.streamTextContent(), container: text, viewport }).render();
    highlightPage(i);
  } catch (err) {
    if ((err as Error)?.name !== 'RenderingCancelledException') send({ type: 'error', message: String(err) });
  }
}

function goTo(n: number): void {
  if (!pdf) return;
  const page = Math.max(1, Math.min(pdf.numPages, Math.round(n) || 1));
  pages[page - 1].el.scrollIntoView({ block: 'start' });
  setPage(page);
}

function setPage(n: number): void {
  state.page = n;
  setState({ page: n });
  if (document.activeElement !== pageInput) pageInput.value = String(n);
}

function trackPage(): void {
  const mid = viewer.scrollTop + viewer.clientHeight / 3;
  let lo = 0;
  let hi = pages.length - 1;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (pages[m].el.offsetTop <= mid) lo = m;
    else hi = m - 1;
  }
  if (lo + 1 !== state.page) setPage(lo + 1);
}

async function runFind(query: string, dir: 1 | -1): Promise<void> {
  if (!pdf || !query.trim()) return;
  const q = query.toLowerCase();
  if (!pageTexts) {
    findInfo.textContent = 'Searching…';
    pageTexts = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = pages[i - 1].page ?? (pages[i - 1].page = await pdf.getPage(i));
      const tc = await page.getTextContent();
      pageTexts.push(tc.items.map((it) => ('str' in it ? it.str : '')).join(' ').toLowerCase());
    }
  }
  const found = pageTexts.map((t, i) => (t.includes(q) ? i : -1)).filter((i) => i >= 0);
  if (found.join() !== matches.join() || app.dataset.query !== q) {
    matches = found;
    app.dataset.query = q;
    matchAt = -1;
  }
  if (!matches.length) {
    findInfo.textContent = 'Not found';
    clearHighlights();
    return;
  }
  // Next match at or after the current page (or before, going back).
  const cur = state.page - 1;
  if (matchAt < 0) matchAt = dir === 1 ? Math.max(0, matches.findIndex((m) => m >= cur)) : (() => { const k = [...matches].reverse().findIndex((m) => m <= cur); return k < 0 ? matches.length - 1 : matches.length - 1 - k; })();
  else matchAt = (matchAt + dir + matches.length) % matches.length;
  findInfo.textContent = `On page ${matches[matchAt] + 1} (${matchAt + 1} of ${matches.length} ${matches.length === 1 ? 'page' : 'pages'})`;
  goTo(matches[matchAt] + 1);
  pages.forEach((_, i) => highlightPage(i));
}

function clearHighlights(): void {
  for (const el of app.querySelectorAll('.textLayer .hit')) el.classList.remove('hit');
}

function highlightPage(i: number): void {
  const q = app.dataset.query;
  const spans = pages[i]?.el.querySelectorAll<HTMLSpanElement>('.textLayer span');
  if (!spans) return;
  for (const s of spans) s.classList.toggle('hit', !!q && matches.includes(i) && (s.textContent ?? '').toLowerCase().includes(q));
}

async function buildOutline(): Promise<void> {
  if (!pdf) return;
  const outline = await pdf.getOutline();
  if (!outline?.length) {
    side.replaceChildren(h('p.muted.pad', { text: 'This document has no outline.' }));
    return;
  }
  const walk = (items: typeof outline, depth: number): HTMLElement[] =>
    items.flatMap((it) => [
      h('button.outline-item', {
        style: `padding-left:${8 + depth * 14}px`,
        title: it.title,
        onclick: async () => {
          const dest = typeof it.dest === 'string' ? await pdf!.getDestination(it.dest) : it.dest;
          if (!dest) return;
          const index = typeof dest[0] === 'object' ? await pdf!.getPageIndex(dest[0] as never) : Number(dest[0]);
          goTo(index + 1);
        },
      }, it.title),
      ...walk(it.items ?? [], depth + 1),
    ]);
  side.replaceChildren(...walk(outline, 0));
}

async function open(name: string, data: Uint8Array, worker: string, password?: string): Promise<void> {
  setupWorker(worker);
  const task = getDocument({
    data,
    password,
    useWorkerFetch: false,
    cMapUrl: `${dist}pdfjs/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${dist}pdfjs/standard_fonts/`,
    wasmUrl: `${dist}pdfjs/wasm/`,
    enableXfa: false,
  });
  task.onPassword = (update: (pw: string) => void, reason: number) => {
    const input = h('input', { type: 'password', 'aria-label': 'Password', placeholder: 'Password' }) as HTMLInputElement;
    showMessage(app, reason === PasswordResponses.INCORRECT_PASSWORD ? 'Wrong password' : 'This PDF is password-protected', 'Type its password to open it. It stays on this computer.', [
      input,
      h('button.primary', { onclick: () => update(input.value) }, 'Open'),
    ]);
    input.addEventListener('keydown', (e) => e.key === 'Enter' && update(input.value));
    input.focus();
  };
  try {
    pdf = await task.promise;
    // A reload (the file changed on disk) replaces the document: free the old one.
    void loading?.destroy();
    loading = task;
  } catch (err) {
    showMessage(app, `Couldn't open ${name}`, (err as Error).message, [h('button', { onclick: () => send({ type: 'openExternal' }) }, 'Open in the default app')]);
    return;
  }
  viewer = h('div.viewer', { tabindex: 0, 'aria-label': name });
  side = h('div.side', { hidden: !state.outline, role: 'navigation', 'aria-label': 'Outline' });
  app.replaceChildren(toolbar(), h('div.main', {}, side, viewer));
  countLabel.textContent = `of ${pdf.numPages}`;
  pageInput.max = String(pdf.numPages);
  pages = [];
  const first = await pdf.getPage(1);
  const vp1 = first.getViewport({ scale: 1 });
  for (let i = 0; i < pdf.numPages; i++) {
    const el = h('div.page', { 'data-i': i, role: 'img', 'aria-label': `Page ${i + 1}` });
    viewer.append(el);
    // Pages are assumed to share the first page's size until each is loaded.
    pages.push({ el, w: vp1.width, h: vp1.height, rendered: 0, page: i === 0 ? first : undefined });
  }
  // Real sizes for documents with mixed page sizes (cheap: no rendering).
  if (pdf.numPages <= 500)
    for (let i = 1; i < pdf.numPages; i++) {
      const pg = await pdf.getPage(i + 1);
      const vp = pg.getViewport({ scale: 1 });
      pages[i].page = pg;
      pages[i].w = vp.width;
      pages[i].h = vp.height;
    }
  viewer.addEventListener('scroll', trackPage);
  resizer?.disconnect();
  resizer = new ResizeObserver(() => typeof state.fit === 'string' && void relayout());
  resizer.observe(viewer);
  await relayout();
  goTo(Math.min(state.page, pdf.numPages));
  void buildOutline();
}

window.addEventListener('keydown', (ev) => {
  const typing = (ev.target as HTMLElement).tagName === 'INPUT';
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'f') {
    ev.preventDefault();
    app.querySelector<HTMLInputElement>('input.find')?.focus();
  } else if ((ev.ctrlKey || ev.metaKey) && (ev.key === '=' || ev.key === '+')) (ev.preventDefault(), zoomBy(1.2));
  else if ((ev.ctrlKey || ev.metaKey) && ev.key === '-') (ev.preventDefault(), zoomBy(1 / 1.2));
  else if ((ev.ctrlKey || ev.metaKey) && ev.key === '0') (ev.preventDefault(), setFit('width'));
  else if (!typing && (ev.key === 'PageDown' || ev.key === 'n' || ev.key === 'j')) (ev.preventDefault(), goTo(state.page + 1));
  else if (!typing && (ev.key === 'PageUp' || ev.key === 'p' || ev.key === 'k')) (ev.preventDefault(), goTo(state.page - 1));
  else if (!typing && ev.key === 'Home') (ev.preventDefault(), goTo(1));
  else if (!typing && ev.key === 'End') (ev.preventDefault(), goTo(1e9));
});

window.addEventListener('message', (ev: MessageEvent<ToPdfView>) => {
  const m = ev.data;
  if (m.type === 'pdf') {
    pageTexts = undefined;
    // Depending on the VS Code version the bytes arrive as a Uint8Array, an ArrayBuffer or a plain object.
    const raw = m.data as unknown;
    const json = raw as { type?: string; data?: number[] };
    const data =
      raw instanceof Uint8Array ? raw : raw instanceof ArrayBuffer ? new Uint8Array(raw) : json?.type === 'Buffer' && Array.isArray(json.data) ? new Uint8Array(json.data) : new Uint8Array(Object.values(raw as Record<string, number>));
    void open(m.name, data, m.worker);
  } else if (m.type === 'confirmLarge')
    showMessage(app, 'This is a big PDF', `It's ${formatBytes(m.size)}, more than the ${formatBytes(m.limit)} set in filebay.preview.maxMB.`, [
      h('button.primary', { onclick: () => send({ type: 'loadAnyway' }) }, 'Load Anyway'),
    ]);
  else if (m.type === 'error') showMessage(app, m.title, m.message);
});
send({ type: 'ready' });
