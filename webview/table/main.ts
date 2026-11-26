import type { FromTableView, TableSheet, ToTableView } from '../../src/protocol';
import { formatBytes, getState, h, icon, post, setState, showMessage } from '../shared/vscode';

type TableMsg = Extract<ToTableView, { type: 'table' }>;
interface State {
  sheet: number;
  filter: string;
  sort?: { col: number; dir: 1 | -1 };
  scrollTop: number;
}

const ROW_H = 24;
const NUM_W = 56;
const send = (m: FromTableView) => post(m);
const app = document.getElementById('app')!;
const saved = getState<State>();
const state: State = { sheet: saved.sheet ?? 0, filter: saved.filter ?? '', sort: saved.sort, scrollTop: saved.scrollTop ?? 0 };
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

let msg: TableMsg | undefined;
let sheet: TableSheet;
let widths: number[] = [];
let order: number[] = [];
let sel = { row: 0, col: 0 };
let body: HTMLDivElement;
let rowsLayer: HTMLDivElement;
let head: HTMLDivElement;
let status: HTMLDivElement;
let filterTimer: number | undefined;

const cellText = (v: string | number | null | undefined) => (v === null || v === undefined ? '' : String(v));

let ctx2d: CanvasRenderingContext2D | null = null;
/** Text width in the grid's font (the editor font), measured rather than guessed. */
function textWidth(t: string, bold = false): number {
  if (!ctx2d) ctx2d = document.createElement('canvas').getContext('2d');
  const cs = getComputedStyle(document.body);
  const family = cs.getPropertyValue('--vscode-editor-font-family') || 'monospace';
  const size = cs.getPropertyValue('--vscode-editor-font-size') || '13px';
  if (!ctx2d) return t.length * 8;
  ctx2d.font = `${bold ? '600 ' : ''}${size.trim()} ${family}`;
  return ctx2d.measureText(t).width;
}

function measure(s: TableSheet): number[] {
  const sample = s.rows.slice(0, 300);
  return s.columns.map((c, i) => {
    let w = textWidth(c, true) + 14; // room for the sort arrow
    for (const r of sample) {
      const t = cellText(r[i]);
      if (t) w = Math.max(w, textWidth(t.length > 80 ? t.slice(0, 80) : t));
    }
    return Math.ceil(Math.max(48, Math.min(480, w + 20)));
  });
}

function asNumber(v: string | number | null | undefined): number | undefined {
  if (typeof v === 'number') return v;
  if (v === null || v === undefined) return undefined;
  const t = v.trim();
  if (!/^[+-]?(\d[\d,]*\.?\d*|\.\d+)([eE][+-]?\d+)?%?$/.test(t)) return undefined;
  const n = Number(t.replace(/,/g, '').replace(/%$/, ''));
  return Number.isFinite(n) ? n : undefined;
}

function recompute(): void {
  const f = state.filter.trim().toLowerCase();
  let idx = sheet.rows.map((_, i) => i);
  if (f) idx = idx.filter((i) => sheet.rows[i].some((c) => cellText(c).toLowerCase().includes(f)));
  if (state.sort) {
    const { col, dir } = state.sort;
    idx.sort((a, b) => {
      const va = sheet.rows[a][col];
      const vb = sheet.rows[b][col];
      const ea = va === null || va === undefined || va === '';
      const eb = vb === null || vb === undefined || vb === '';
      if (ea || eb) return ea === eb ? a - b : ea ? 1 : -1; // blanks last either way
      const na = asNumber(va);
      const nb = asNumber(vb);
      const r = na !== undefined && nb !== undefined ? na - nb : collator.compare(cellText(va), cellText(vb));
      return r * dir || a - b;
    });
  }
  order = idx;
}

function renderHead(): void {
  head.replaceChildren();
  head.append(
    h('div.cell.rownum', { style: `width:${NUM_W}px`, role: 'columnheader', 'aria-label': 'Row' }, '#'),
    ...sheet.columns.map((c, i) => {
      const sorted = state.sort?.col === i ? state.sort.dir : 0;
      const cell = h(
        'div.cell.hcell',
        {
          role: 'columnheader',
          tabindex: -1,
          'aria-sort': sorted === 1 ? 'ascending' : sorted === -1 ? 'descending' : 'none',
          style: `width:${widths[i]}px`,
          title: `${c} — click to sort`,
          onclick: () => {
            const cur = state.sort?.col === i ? state.sort.dir : 0;
            state.sort = cur === 0 ? { col: i, dir: 1 } : cur === 1 ? { col: i, dir: -1 } : undefined;
            setState({ sort: state.sort });
            recompute();
            renderHead();
            renderRows(true);
          },
        },
        h('span.label', { text: c }),
        sorted ? icon(sorted === 1 ? 'arrow-up' : 'arrow-down') : undefined,
        h('span.grip', {
          onmousedown: (ev: Event) => startResize(ev as MouseEvent, i),
          onclick: (ev: Event) => ev.stopPropagation(),
          ondblclick: (ev: Event) => {
            ev.stopPropagation();
            widths[i] = measure({ ...sheet, columns: sheet.columns.map((x, k) => (k === i ? x : '')) })[i];
            renderHead();
            renderRows(true);
          },
          title: 'Drag to resize, double-click to fit',
        }),
      );
      return cell;
    }),
  );
  const total = NUM_W + widths.reduce((a, b) => a + b, 0);
  head.style.width = `${total}px`;
  rowsLayer.style.width = `${total}px`;
}

function startResize(ev: MouseEvent, col: number): void {
  ev.preventDefault();
  ev.stopPropagation();
  const x0 = ev.clientX;
  const w0 = widths[col];
  const move = (e: MouseEvent) => {
    widths[col] = Math.max(40, w0 + e.clientX - x0);
    renderHead();
    renderRows(true);
  };
  const up = () => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

let lastRange = '';
function renderRows(force = false): void {
  rowsLayer.style.height = `${order.length * ROW_H}px`;
  const top = body.scrollTop;
  const first = Math.max(0, Math.floor(top / ROW_H) - 10);
  const last = Math.min(order.length, Math.ceil((top + body.clientHeight) / ROW_H) + 10);
  const key = `${first}:${last}`;
  if (!force && key === lastRange) return;
  lastRange = key;
  const frag: HTMLElement[] = [];
  for (let k = first; k < last; k++) {
    const ri = order[k];
    const row = sheet.rows[ri];
    const div = h('div.row', { role: 'row', 'aria-rowindex': k + 2, style: `top:${k * ROW_H}px` });
    div.append(h('div.cell.rownum', { style: `width:${NUM_W}px`, text: String(ri + 1) }));
    for (let c = 0; c < sheet.columns.length; c++) {
      const v = row[c];
      const t = cellText(v);
      const isSel = sel.row === k && sel.col === c;
      const cell = h('div.cell', { role: 'gridcell', style: `width:${widths[c]}px`, 'data-r': k, 'data-c': c, title: t.length > 30 || t.includes('\n') ? t : undefined }, t.replace(/\r?\n/g, ' ⏎ '));
      if (typeof v === 'number' || asNumber(v) !== undefined) cell.classList.add('num');
      if (isSel) cell.classList.add('sel'), cell.setAttribute('aria-selected', 'true');
      div.append(cell);
    }
    frag.push(div);
  }
  rowsLayer.replaceChildren();
  for (const f of frag) rowsLayer.append(f);
  status.textContent = statusText();
}

function statusText(): string {
  if (!msg) return '';
  const shown = order.length;
  const total = sheet.rows.length;
  const parts = [shown === total ? `${total.toLocaleString()} rows` : `${shown.toLocaleString()} of ${total.toLocaleString()} rows`, `${sheet.columns.length} columns`, ...msg.info];
  if (order.length) {
    const v = sheet.rows[order[sel.row]]?.[sel.col];
    parts.push(`${sheet.columns[sel.col]}${sel.row + 1}${v !== undefined && v !== null && v !== '' ? ` = ${cellText(v).slice(0, 60)}` : ''}`);
  }
  return parts.join(' · ');
}

function moveSel(dr: number, dc: number): void {
  if (!order.length) return;
  sel = { row: Math.max(0, Math.min(order.length - 1, sel.row + dr)), col: Math.max(0, Math.min(sheet.columns.length - 1, sel.col + dc)) };
  const y = sel.row * ROW_H;
  const headH = head.offsetHeight;
  if (y < body.scrollTop) body.scrollTop = y;
  else if (y + ROW_H > body.scrollTop + body.clientHeight - headH) body.scrollTop = y + ROW_H - body.clientHeight + headH;
  let x = NUM_W;
  for (let c = 0; c < sel.col; c++) x += widths[c];
  if (x - NUM_W < body.scrollLeft) body.scrollLeft = x - NUM_W;
  else if (x + widths[sel.col] > body.scrollLeft + body.clientWidth) body.scrollLeft = x + widths[sel.col] - body.clientWidth;
  renderRows(true);
}

/** More columns than this aren't drawn (every visible row draws every column). */
const MAX_COLUMNS = 500;

function render(m: TableMsg): void {
  msg = m;
  if (state.sheet >= m.sheets.length) state.sheet = 0;
  sheet = m.sheets[state.sheet];
  if (sheet.columns.length > MAX_COLUMNS) {
    m = { ...m, warnings: [...m.warnings, `Only the first ${MAX_COLUMNS} of ${sheet.columns.length.toLocaleString()} columns are shown.`] };
    msg = m;
    sheet = { ...sheet, columns: sheet.columns.slice(0, MAX_COLUMNS) };
  }
  widths = measure(sheet);
  if (state.sort && state.sort.col >= sheet.columns.length) state.sort = undefined;
  recompute();
  sel = { row: Math.min(sel.row, Math.max(0, order.length - 1)), col: Math.min(sel.col, Math.max(0, sheet.columns.length - 1)) };

  const tabs =
    m.sheets.length > 1
      ? h(
          'div.tabs',
          { role: 'tablist', 'aria-label': 'Sheets' },
          ...m.sheets.map((s, i) =>
            h('button.tab', { role: 'tab', 'aria-selected': String(i === state.sheet), onclick: () => ((state.sheet = i), setState({ sheet: i, sort: undefined }), (state.sort = undefined), (sel = { row: 0, col: 0 }), render(m)) }, s.name),
          ),
        )
      : undefined;
  const filter = h('input.filter', {
    type: 'search',
    placeholder: 'Filter rows',
    'aria-label': 'Filter rows',
    value: state.filter,
    oninput: (ev: Event) => {
      state.filter = (ev.target as HTMLInputElement).value;
      setState({ filter: state.filter });
      clearTimeout(filterTimer);
      filterTimer = window.setTimeout(() => {
        recompute();
        sel.row = 0;
        body.scrollTop = 0;
        renderRows(true);
      }, sheet.rows.length > 20000 ? 200 : 60);
    },
  });
  const toolbar = h(
    'div.toolbar',
    {},
    filter,
    m.canToggleHeader
      ? h('label.check', {}, h('input', { type: 'checkbox', checked: m.header, onchange: (ev: Event) => send({ type: 'header', header: (ev.target as HTMLInputElement).checked }) }), 'First row is the header')
      : undefined,
    h('span.spacer'),
    ...m.warnings.map((w) => h('span.warn', { title: w }, icon('warning'), w.length > 60 ? w.slice(0, 57) + '…' : w)),
    m.canToggleHeader ? h('button', { onclick: () => send({ type: 'openText' }), title: 'Open the file in the text editor' }, icon('go-to-file'), 'Open as Text') : undefined,
  );
  head = h('div.head', { role: 'row' });
  rowsLayer = h('div.rows');
  body = h('div.body', { role: 'grid', tabindex: 0, 'aria-label': `${m.name}${m.sheets.length > 1 ? ` — ${sheet.name}` : ''}`, 'aria-rowcount': sheet.rows.length + 1 }, head, rowsLayer);
  status = h('div.status.muted');
  body.addEventListener('scroll', () => {
    renderRows();
    setState({ scrollTop: body.scrollTop });
  });
  body.addEventListener('mousedown', (ev) => {
    const t = (ev.target as HTMLElement).closest<HTMLElement>('.cell[data-r]');
    if (!t) return;
    sel = { row: Number(t.dataset.r), col: Number(t.dataset.c) };
    renderRows(true);
  });
  body.addEventListener('keydown', (ev) => {
    const page = Math.max(1, Math.floor(body.clientHeight / ROW_H) - 2);
    const map: Record<string, [number, number]> = { ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], PageDown: [page, 0], PageUp: [-page, 0], Tab: [0, ev.shiftKey ? -1 : 1] };
    if (map[ev.key]) {
      ev.preventDefault();
      moveSel(...map[ev.key]);
    } else if (ev.key === 'Home') (ev.preventDefault(), moveSel(ev.ctrlKey ? -1e9 : 0, ev.ctrlKey ? 0 : -1e9));
    else if (ev.key === 'End') (ev.preventDefault(), moveSel(ev.ctrlKey ? 1e9 : 0, ev.ctrlKey ? 0 : 1e9));
    else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'c') {
      ev.preventDefault();
      const row = sheet.rows[order[sel.row]];
      if (!row) return;
      send({ type: 'copy', text: ev.shiftKey ? sheet.columns.map((_, c) => cellText(row[c])).join('\t') : cellText(row[sel.col]) });
    }
  });
  app.replaceChildren(...([tabs, toolbar, body, status].filter(Boolean) as HTMLElement[]));
  renderHead();
  body.scrollTop = state.scrollTop;
  renderRows(true);
  if (!order.length) rowsLayer.append(h('div.empty.muted', { text: state.filter ? 'No rows match the filter.' : 'This sheet is empty.' }));
}

window.addEventListener('resize', () => msg && renderRows(true));
window.addEventListener('keydown', (ev) => {
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'f') {
    ev.preventDefault();
    app.querySelector<HTMLInputElement>('input.filter')?.focus();
  }
});

window.addEventListener('message', (ev: MessageEvent<ToTableView>) => {
  const m = ev.data;
  if (m.type === 'table') render(m);
  else if (m.type === 'confirmLarge')
    showMessage(app, 'This is a big file', `It's ${formatBytes(m.size)}, more than the ${formatBytes(m.limit)} set in filebay.preview.maxMB. Loading it can take a while and a lot of memory.`, [
      h('button.primary', { onclick: () => send({ type: 'loadAnyway' }) }, 'Load Anyway'),
      h('button', { onclick: () => send({ type: 'openText' }) }, 'Open as Text'),
    ]);
  else if (m.type === 'error') showMessage(app, m.title, m.message, [h('button', { onclick: () => send({ type: 'openText' }) }, 'Open with the default editor')]);
});
send({ type: 'ready' });
