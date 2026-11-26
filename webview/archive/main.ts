import type { FromArchiveView, ListingEntry, ToArchiveView } from '../../src/protocol';
import { formatBytes, formatDate, getState, h, icon, post, setState, showMessage } from '../shared/vscode';

type Msg = Extract<ToArchiveView, { type: 'listing' }>;
const send = (m: FromArchiveView) => post(m);
const app = document.getElementById('app')!;
let current: Msg | undefined;
let filter = getState<{ filter: string }>().filter ?? '';
let selected = 0;

function crumbs(m: Msg): HTMLElement {
  const nav = h('nav.crumbs', { 'aria-label': 'Folder' });
  const parts = m.dir ? m.dir.split('/') : [];
  const go = (dir: string) => () => send({ type: 'cd', dir });
  nav.append(h('button.link', { onclick: go(''), title: 'Top of the archive' }, icon('file-zip'), m.name));
  parts.forEach((p, i) => {
    nav.append(h('span.sep', { 'aria-hidden': 'true', text: '›' }));
    nav.append(h('button.link', { onclick: go(parts.slice(0, i + 1).join('/')) }, p));
  });
  return nav;
}

function rowFor(e: ListingEntry, i: number): HTMLElement {
  const open = (side = false) => (e.isDir ? send({ type: 'cd', dir: e.path }) : send({ type: 'open', path: e.path, side }));
  // Tiny files often grow when compressed: show nothing rather than a negative saving.
  const ratio = e.size && e.packed < e.size ? Math.round((1 - e.packed / e.size) * 100) : 0;
  const tr = h(
    'tr',
    {
      tabindex: i === selected ? 0 : -1,
      'aria-selected': String(i === selected),
      ondblclick: () => open(),
      onclick: () => select(i),
      onkeydown: (ev: Event) => {
        const k = ev as KeyboardEvent;
        if (k.key === 'Enter') open(k.ctrlKey || k.metaKey);
      },
    },
    h('td.name', {}, icon(e.isDir ? 'folder' : e.isArchive ? 'file-zip' : 'file'), h('span', { text: e.name }), e.note ? h('span.badge', { text: e.note }) : undefined),
    h('td.num', { text: e.isDir ? '' : formatBytes(e.size) }),
    h('td.num.muted', { text: e.isDir || !ratio ? '' : `${ratio}%`, title: e.isDir ? undefined : `${formatBytes(e.packed)} stored` }),
    h('td.muted', { text: formatDate(e.mtime) }),
    h(
      'td.actions',
      {},
      !e.isDir ? h('button.icon', { title: 'Open to the Side', 'aria-label': `Open ${e.name} to the side`, onclick: (ev: Event) => (ev.stopPropagation(), open(true)) }, icon('split-horizontal')) : undefined,
      h('button.icon', { title: 'Extract To…', 'aria-label': `Extract ${e.name}`, onclick: (ev: Event) => (ev.stopPropagation(), send({ type: 'extract', path: e.path })) }, icon('desktop-download')),
    ),
  );
  return tr;
}

function visible(m: Msg): ListingEntry[] {
  const f = filter.trim().toLowerCase();
  return f ? m.entries.filter((e) => e.name.toLowerCase().includes(f)) : m.entries;
}

function select(i: number, focus = false): void {
  const rows = [...app.querySelectorAll<HTMLTableRowElement>('tbody tr')];
  if (!rows.length) return;
  selected = Math.max(0, Math.min(rows.length - 1, i));
  rows.forEach((r, k) => {
    r.tabIndex = k === selected ? 0 : -1;
    r.setAttribute('aria-selected', String(k === selected));
  });
  if (focus) rows[selected].focus();
}

function render(m: Msg): void {
  current = m;
  const list = visible(m);
  const search = h('input.filter', {
    type: 'search',
    placeholder: 'Filter this folder',
    'aria-label': 'Filter this folder',
    value: filter,
    oninput: (ev: Event) => {
      filter = (ev.target as HTMLInputElement).value;
      setState({ filter });
      renderBody();
    },
  });
  const summary = `${m.kind.toUpperCase()} · ${m.files.toLocaleString()} file${m.files === 1 ? '' : 's'} · ${formatBytes(m.totalSize)}${m.kind === 'zip' ? ` (${formatBytes(m.archiveSize)} on disk)` : ''}`;
  const toolbar = h(
    'div.toolbar',
    {},
    crumbs(m),
    h('span.spacer'),
    search,
    h('button', { onclick: () => send({ type: 'reveal' }), title: 'Show this archive in the Files view' }, icon('list-tree'), 'Reveal in Files'),
    h('button', { onclick: () => send({ type: 'mount' }), title: 'Add the archive to the workspace as a read-only folder' }, icon('root-folder'), 'Open as Folder'),
    h('button.primary', { onclick: () => send({ type: 'extract' }) }, icon('desktop-download'), 'Extract All'),
  );
  const table = h(
    'table',
    { role: 'grid', 'aria-label': `Contents of ${m.dir || m.name}` },
    h('thead', {}, h('tr', {}, h('th', { text: 'Name' }), h('th.num', { text: 'Size' }), h('th.num', { text: 'Saved', title: 'Space saved by compression' }), h('th', { text: 'Modified' }), h('th', {}, h('span.sr-only', { text: 'Actions' })))),
    h('tbody'),
  );
  const body = h('div.scroll', {}, table);
  app.replaceChildren(toolbar, body, h('div.status.muted', { text: summary }));
  renderBody();
  function renderBody() {
    const shown = visible(m);
    const tbody = table.querySelector('tbody')!;
    if (m.dir) {
      const up = m.dir.includes('/') ? m.dir.slice(0, m.dir.lastIndexOf('/')) : '';
      shown.unshift({ name: '..', path: up, isDir: true, isArchive: false, size: 0, packed: 0, mtime: 0 });
    }
    tbody.replaceChildren(...shown.map((e, i) => (e.name === '..' && i === 0 ? upRow(e, i) : rowFor(e, i))));
    if (!shown.length) tbody.append(h('tr', {}, h('td.muted', { colspan: 5, text: filter ? 'Nothing matches the filter.' : 'This folder is empty.' })));
    selected = Math.min(selected, Math.max(0, shown.length - 1));
    select(selected);
  }
  void list;
}

function upRow(e: ListingEntry, i: number): HTMLElement {
  const tr = rowFor(e, i);
  tr.querySelector('td.name')!.replaceChildren(icon('arrow-up'), h('span', { text: '..' }));
  tr.querySelector('td.actions')!.replaceChildren();
  return tr;
}

document.addEventListener('keydown', (ev) => {
  if ((ev.target as HTMLElement).tagName === 'INPUT') {
    if (ev.key === 'ArrowDown') (ev.preventDefault(), select(selected, true));
    return;
  }
  if (ev.key === 'ArrowDown') (ev.preventDefault(), select(selected + 1, true));
  else if (ev.key === 'ArrowUp') (ev.preventDefault(), select(selected - 1, true));
  else if (ev.key === 'Home') (ev.preventDefault(), select(0, true));
  else if (ev.key === 'End') (ev.preventDefault(), select(1e9, true));
  else if (ev.key === 'Backspace' && current?.dir) {
    ev.preventDefault();
    send({ type: 'cd', dir: current.dir.includes('/') ? current.dir.slice(0, current.dir.lastIndexOf('/')) : '' });
  } else if ((ev.key === 'f' && (ev.ctrlKey || ev.metaKey)) || ev.key === '/') {
    ev.preventDefault();
    app.querySelector<HTMLInputElement>('input.filter')?.focus();
  }
});

window.addEventListener('message', (ev: MessageEvent<ToArchiveView>) => {
  const m = ev.data;
  if (m.type === 'listing') {
    if (current?.dir !== m.dir) selected = 0;
    render(m);
  } else if (m.type === 'error') showMessage(app, m.title, m.message, [h('button', { onclick: () => send({ type: 'reopenText' }) }, 'Open with the default editor')]);
});
send({ type: 'ready' });
