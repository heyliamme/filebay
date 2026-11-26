import * as os from 'node:os';
import * as vscode from 'vscode';
import { ArchiveService, archiveUri, describeUri, parseArchiveUri, uriBaseName } from '../archives';
import { ARCHIVE_SCHEME, compareNames, hasArchiveExtension } from '../core';

export type NodeKind = 'root' | 'dir' | 'file' | 'archive' | 'entry-dir' | 'entry-file' | 'entry-archive' | 'recent' | 'error';
export type RootKind = 'pinned' | 'home' | 'workspace' | 'drive' | 'recent';

export interface FileNode {
  kind: NodeKind;
  uri: vscode.Uri;
  /** Which root this node hangs under, so the same folder under two roots gets two ids. */
  root: string;
  label: string;
  rootKind?: RootKind;
  message?: string;
  parent?: FileNode;
  /** Listed under Recent Archives: removing it from the list must not touch the file. */
  recent?: boolean;
}

const TABLE_EXT = /\.(csv|tsv)$/i;
const config = () => vscode.workspace.getConfiguration('filebay');
const PINNED = 'filebay.pinned';
const RECENT = 'filebay.recent';

export class FilesTree implements vscode.TreeDataProvider<FileNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<FileNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly watchers = new Map<string, { w: vscode.FileSystemWatcher; node: FileNode; timer?: NodeJS.Timeout }>();
  private readonly disposables: vscode.Disposable[] = [];
  private rootsCache: FileNode[] | undefined;
  view!: vscode.TreeView<FileNode>;

  constructor(private readonly ctx: vscode.ExtensionContext, private readonly archives: ArchiveService) {
    this.disposables.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.refresh()),
      vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('filebay.files') && this.refresh()),
      archives.onDidChangeArchive(() => this.refresh()),
    );
  }

  attach(view: vscode.TreeView<FileNode>): void {
    this.view = view;
    this.disposables.push(
      view.onDidExpandElement((e) => this.watch(e.element)),
      view.onDidCollapseElement((e) => this.unwatch(e.element)),
    );
  }

  refresh(node?: FileNode): void {
    if (!node) this.rootsCache = undefined;
    this.emitter.fire(node);
  }

  // ---- roots -------------------------------------------------------------------------------

  get pinned(): string[] {
    return this.ctx.globalState.get<string[]>(PINNED, []);
  }

  async setPinned(list: string[]): Promise<void> {
    await this.ctx.globalState.update(PINNED, list);
    this.refresh();
  }

  get recent(): string[] {
    return this.ctx.globalState.get<string[]>(RECENT, []);
  }

  async removeRecent(outer: vscode.Uri): Promise<void> {
    await this.ctx.globalState.update(RECENT, this.recent.filter((u) => u !== outer.toString()));
    this.refresh();
  }

  async addRecent(outer: vscode.Uri): Promise<void> {
    if (outer.scheme === ARCHIVE_SCHEME) return;
    const id = outer.toString();
    const list = [id, ...this.recent.filter((u) => u !== id)].slice(0, 10);
    await this.ctx.globalState.update(RECENT, list);
    const recentRoot = this.rootsCache?.find((r) => r.rootKind === 'recent');
    if (recentRoot) this.refresh(recentRoot);
    else if (config().get<string[]>('files.roots', []).includes('recent')) this.refresh();
  }

  async roots(): Promise<FileNode[]> {
    if (this.rootsCache) return this.rootsCache;
    const order = config().get<string[]>('files.roots', ['pinned', 'home', 'workspace', 'drives', 'recent']);
    const virtual = (vscode.workspace.workspaceFolders ?? []).some((f) => f.uri.scheme !== 'file' && f.uri.scheme !== 'vscode-remote') && !vscode.env.remoteName;
    const out: FileNode[] = [];
    const root = (uri: vscode.Uri, label: string, rootKind: RootKind): FileNode => ({ kind: 'root', uri, root: `${rootKind}:${uri.toString()}`, label, rootKind });
    for (const group of order) {
      if (group === 'pinned') for (const u of this.pinned) out.push(root(vscode.Uri.parse(u), pinnedLabel(vscode.Uri.parse(u)), 'pinned'));
      if (group === 'home' && !virtual) out.push(root(vscode.Uri.file(os.homedir()), `Home (${tildePath(os.homedir())})`, 'home'));
      if (group === 'workspace') for (const f of vscode.workspace.workspaceFolders ?? []) out.push(root(f.uri, f.name, 'workspace'));
      if (group === 'drives' && !virtual) for (const d of await drives()) out.push(root(vscode.Uri.file(d), d, 'drive'));
      if (group === 'recent' && this.recent.length) out.push({ kind: 'recent', uri: vscode.Uri.parse('filebay-recent:/'), root: 'recent', label: 'Recent Archives', rootKind: 'recent' });
    }
    return (this.rootsCache = out);
  }

  // ---- TreeDataProvider ----------------------------------------------------------------------

  async getChildren(node?: FileNode): Promise<FileNode[]> {
    if (!node) return this.roots();
    try {
      switch (node.kind) {
        case 'root':
        case 'dir':
          return await this.readDisk(node);
        case 'recent':
          return this.recent.map((u) => {
            const uri = vscode.Uri.parse(u);
            return { kind: 'archive', uri, root: `recent:${u}`, label: uriBaseName(uri), parent: node, recent: true } as FileNode;
          });
        case 'archive':
        case 'entry-archive':
          return await this.readArchive(node, node.kind === 'archive' ? node.uri : node.uri, '');
        case 'entry-dir': {
          const { outer, inner } = parseArchiveUri(node.uri);
          return await this.readArchive(node, outer, inner);
        }
        default:
          return [];
      }
    } catch (err) {
      return [{ kind: 'error', uri: node.uri.with({ fragment: 'error' }), root: node.root, label: errorLabel(err), message: (err as Error)?.message, parent: node }];
    }
  }

  private async readDisk(node: FileNode): Promise<FileNode[]> {
    const showHidden = config().get<boolean>('files.showHidden', false);
    const entries = await vscode.workspace.fs.readDirectory(node.uri);
    const out: FileNode[] = [];
    for (const [name, type] of entries) {
      if (!showHidden && name.startsWith('.')) continue;
      const uri = vscode.Uri.joinPath(node.uri, name);
      const isDir = (type & vscode.FileType.Directory) !== 0;
      const kind: NodeKind = isDir ? 'dir' : hasArchiveExtension(name) ? 'archive' : 'file';
      out.push({ kind, uri, root: node.root, label: name, parent: node });
    }
    return out.sort(byKindThenName);
  }

  private async readArchive(node: FileNode, outer: vscode.Uri, inner: string): Promise<FileNode[]> {
    const archive = await this.archives.get(outer);
    if (node.kind === 'archive') void this.addRecent(outer);
    return archive.index.children(inner).map((e) => {
      const name = e.path.slice(e.path.lastIndexOf('/') + 1);
      const kind: NodeKind = e.isDir ? 'entry-dir' : hasArchiveExtension(name) ? 'entry-archive' : 'entry-file';
      return { kind, uri: archiveUri(outer, e.path), root: node.root, label: name, parent: node, message: e.encrypted ? 'encrypted' : e.isLink ? 'link' : undefined };
    });
  }

  getParent(node: FileNode): FileNode | undefined {
    return node.parent;
  }

  getTreeItem(node: FileNode): vscode.TreeItem {
    const collapsible = ['root', 'dir', 'archive', 'entry-dir', 'entry-archive', 'recent'].includes(node.kind);
    const item = new vscode.TreeItem(node.label, collapsible ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    item.id = `${node.root}|${node.uri.toString()}`;
    if (node.kind === 'error') {
      item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('disabledForeground'));
      item.tooltip = node.message;
      item.contextValue = 'error';
      return item;
    }
    if (node.kind === 'recent') {
      item.iconPath = new vscode.ThemeIcon('history');
      item.contextValue = 'recent';
      return item;
    }
    item.resourceUri = node.uri;
    item.tooltip = describeUri(node.uri);
    if (node.kind === 'root') {
      item.label = node.label;
      item.iconPath = new vscode.ThemeIcon(node.rootKind === 'pinned' ? 'pinned' : node.rootKind === 'home' ? 'home' : node.rootKind === 'drive' ? 'server' : 'root-folder');
      item.contextValue = node.rootKind === 'pinned' ? 'disk-root-pinned' : 'disk-root';
      if (node.rootKind === 'pinned' || node.rootKind === 'home') item.description = undefined;
      return item;
    }
    if (node.kind === 'archive' || node.kind === 'entry-archive') item.iconPath = new vscode.ThemeIcon('file-zip');
    const table = TABLE_EXT.test(node.label) ? '-table' : '';
    const disk = node.uri.scheme !== ARCHIVE_SCHEME;
    item.contextValue = node.recent ? 'recent-archive' : disk ? `disk-${node.kind}${node.kind === 'file' ? table : ''}` : `${node.kind}${node.kind === 'entry-file' ? table : ''}`;
    if (node.recent) item.description = describeUri(vscode.Uri.joinPath(node.uri, '..'));
    if (node.message) item.description = node.message;
    if (node.kind === 'file' || node.kind === 'entry-file') item.command = { command: 'filebay.open', title: 'Open', arguments: [node] };
    return item;
  }

  // ---- revealing a URI -----------------------------------------------------------------------

  /** Builds the chain of nodes from the best root down to `uri`, or undefined if no root holds it. */
  async nodeFor(uri: vscode.Uri): Promise<FileNode | undefined> {
    if (uri.scheme === ARCHIVE_SCHEME) {
      const { outer, inner } = parseArchiveUri(uri);
      let node = await this.nodeFor(outer);
      if (!node) return undefined;
      const segs = inner.split('/').filter(Boolean);
      let path = '';
      for (const s of segs) {
        path = path ? `${path}/${s}` : s;
        const kids = await this.getChildren(node);
        const next = kids.find((k) => k.label === s);
        if (!next) return node;
        node = next;
      }
      return node;
    }
    const roots = (await this.roots()).filter((r) => r.kind === 'root' && r.uri.scheme === uri.scheme && r.uri.authority === uri.authority && isUnder(uri.path, r.uri.path));
    // The deepest root wins: a workspace folder over Home over `/`.
    roots.sort((a, b) => b.uri.path.length - a.uri.path.length);
    const root = roots[0];
    if (!root) return undefined;
    let node: FileNode = root;
    const rel = uri.path.slice(root.uri.path.replace(/\/$/, '').length).split('/').filter(Boolean);
    for (const s of rel) {
      const kids = await this.getChildren(node);
      const next = kids.find((k) => k.label === s);
      if (!next) {
        // A hidden file or folder: show the path anyway.
        const isLast = s === rel[rel.length - 1];
        const childUri = vscode.Uri.joinPath(node.uri, s);
        let kind: NodeKind = 'dir';
        if (isLast) {
          const st = await vscode.workspace.fs.stat(childUri).then((x) => x, () => undefined);
          kind = st && st.type & vscode.FileType.Directory ? 'dir' : hasArchiveExtension(s) ? 'archive' : 'file';
        }
        node = { kind, uri: childUri, root: node.root, label: s, parent: node };
        continue;
      }
      node = next;
    }
    return node;
  }

  async reveal(uri: vscode.Uri): Promise<boolean> {
    const node = await this.nodeFor(uri);
    if (!node) return false;
    await this.view.reveal(node, { select: true, focus: true, expand: node.kind === 'dir' || node.kind === 'root' });
    return true;
  }

  // ---- watching expanded folders -------------------------------------------------------------

  private watch(node: FileNode): void {
    if ((node.kind !== 'dir' && node.kind !== 'root') || node.uri.scheme === ARCHIVE_SCHEME) return;
    const key = `${node.root}|${node.uri}`;
    if (this.watchers.has(key)) return;
    const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(node.uri, '*'));
    const entry: { w: vscode.FileSystemWatcher; node: FileNode; timer?: NodeJS.Timeout } = { w, node };
    const fire = () => {
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => this.refresh(node), 200);
    };
    w.onDidCreate(fire);
    w.onDidDelete(fire);
    this.watchers.set(key, entry);
  }

  private unwatch(node: FileNode): void {
    const key = `${node.root}|${node.uri}`;
    const e = this.watchers.get(key);
    if (e) {
      clearTimeout(e.timer);
      e.w.dispose();
      this.watchers.delete(key);
    }
  }

  dispose(): void {
    for (const e of this.watchers.values()) clearTimeout(e.timer), e.w.dispose();
    this.watchers.clear();
    this.emitter.dispose();
    for (const d of this.disposables) d.dispose();
  }
}

function byKindThenName(a: FileNode, b: FileNode): number {
  const da = a.kind === 'dir' ? 0 : 1;
  const db = b.kind === 'dir' ? 0 : 1;
  return da - db || compareNames(a.label, b.label);
}

function isUnder(path: string, root: string): boolean {
  const r = root.replace(/\/$/, '');
  return path === r || path.startsWith(r + '/') || r === '';
}

function tildePath(p: string): string {
  return process.platform === 'win32' ? p : p.replace(/^\/home\/[^/]+|^\/Users\/[^/]+/, '~');
}

function pinnedLabel(uri: vscode.Uri): string {
  return uriBaseName(uri) || uri.fsPath;
}

function errorLabel(err: unknown): string {
  if (err instanceof vscode.FileSystemError) {
    if (err.code === 'NoPermissions') return 'Permission denied';
    if (err.code === 'FileNotFound') return 'No longer exists';
  }
  const m = (err as Error)?.message ?? String(err);
  if (/EACCES|EPERM|permission/i.test(m)) return 'Permission denied';
  if (/ENOENT/.test(m)) return 'No longer exists';
  return m.length > 80 ? m.slice(0, 77) + '…' : m;
}

async function drives(): Promise<string[]> {
  if (process.platform !== 'win32') return ['/'];
  const { access } = await import('node:fs/promises');
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const found = await Promise.all(letters.map((l) => access(`${l}:\\`).then(() => `${l}:\\`, () => undefined)));
  return found.filter((d): d is string => !!d);
}
