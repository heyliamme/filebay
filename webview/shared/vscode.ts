// The bits every viewer shares: talking to the extension, keeping state, building elements.
interface VsCodeApi {
  postMessage(msg: unknown): void;
  getState(): unknown;
  setState(s: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi;
export const vscode = acquireVsCodeApi();

export function post(msg: unknown): void {
  vscode.postMessage(msg);
}

export function getState<T>(): Partial<T> {
  return (vscode.getState() as Partial<T>) ?? {};
}

export function setState<T>(patch: Partial<T>): void {
  vscode.setState({ ...getState<T>(), ...patch });
}

type Attrs = Record<string, string | number | boolean | undefined | ((e: Event) => void)>;
/** A tiny element builder: h('button.primary', { onclick }, 'Go'). */
export function h<K extends keyof HTMLElementTagNameMap>(spec: K | `${K}.${string}` | `${K}#${string}`, attrs: Attrs = {}, ...kids: (Node | string | undefined | false)[]): HTMLElementTagNameMap[K] {
  const [tagAndId, ...classes] = spec.split('.');
  const [tag, id] = tagAndId.split('#');
  const el = document.createElement(tag as K);
  if (id) el.id = id;
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (typeof v === 'function') (el as unknown as Record<string, unknown>)[k] = v;
    else if (k === 'text') el.textContent = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const k of kids) if (k !== undefined && k !== false) el.append(k);
  return el;
}

export const icon = (name: string, title?: string) => h('span', { class: `codicon codicon-${name}`, 'aria-hidden': 'true', title });

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) (v /= 1024), i++;
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

export function formatDate(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function showMessage(root: HTMLElement, title: string, body: string, actions: HTMLElement[] = []): void {
  root.replaceChildren(h('div.message', {}, h('h2', { text: title }), h('p', { text: body }), h('div', {}, ...actions)));
}
