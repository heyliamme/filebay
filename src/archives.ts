import * as vscode from 'vscode';
import { Archive, ArchiveError, ARCHIVE_SCHEME, Lru, Source, bufferSource, fileSource, fromArchiveUri, openArchive, stampKey, toArchiveUri } from './core';

/** The address of `inner` (a path inside the archive, `''` for its root) in the archive at `outer`. */
export function archiveUri(outer: vscode.Uri, inner = ''): vscode.Uri {
  const { path, query } = toArchiveUri(outer.toString(), inner, uriBaseName(outer));
  return vscode.Uri.from({ scheme: ARCHIVE_SCHEME, path, query });
}

export function parseArchiveUri(uri: vscode.Uri): { outer: vscode.Uri; inner: string } {
  const ref = fromArchiveUri(uri.path, uri.query);
  return { outer: vscode.Uri.parse(ref.outer, true), inner: ref.inner };
}

export function uriBaseName(uri: vscode.Uri): string {
  const p = uri.path.replace(/\/+$/, '');
  return p.slice(p.lastIndexOf('/') + 1);
}

/** Where a file lives, for messages: a disk path, or `a.zip › src/x.ts`. */
export function describeUri(uri: vscode.Uri): string {
  if (uri.scheme === 'file') return uri.fsPath;
  if (uri.scheme === ARCHIVE_SCHEME) {
    const { outer, inner } = parseArchiveUri(uri);
    return inner ? `${describeUri(outer)} › ${inner}` : describeUri(outer);
  }
  return uri.toString(true);
}

const MB = 1024 * 1024;

interface Opened {
  archive: Archive;
  source: Source;
  refs: number;
  dead: boolean;
}
const config = () => vscode.workspace.getConfiguration('filebay');

/** Opens archives once and keeps the last few, keyed by file + modification time + size. */
export class ArchiveService implements vscode.Disposable {
  // A dropped archive closes its file only once nobody is using it (an extraction may be).
  private readonly cache = new Lru<string, Promise<Opened>>(8, (p) =>
    void p.then(
      (o) => {
        o.dead = true;
        if (!o.refs) void o.source.close?.();
      },
      () => {},
    ),
  );
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  /** Fires with the outer URI when an archive changed on disk and was dropped from the cache. */
  readonly onDidChangeArchive = this.changed.event;
  private readonly stamps = new Map<string, string>();

  async get(outer: vscode.Uri): Promise<Archive> {
    return (await this.opened(outer)).archive;
  }

  /** Runs `fn` with the archive, keeping its file open until `fn` is done even if it's evicted meanwhile. */
  async use<T>(outer: vscode.Uri, fn: (a: Archive) => Promise<T>): Promise<T> {
    const o = await this.opened(outer);
    o.refs++;
    try {
      return await fn(o.archive);
    } finally {
      o.refs--;
      if (o.dead && !o.refs) void o.source.close?.();
    }
  }

  private async opened(outer: vscode.Uri): Promise<Opened> {
    const stat = await vscode.workspace.fs.stat(outer);
    if (stat.type & vscode.FileType.Directory) throw new ArchiveError('isDir', `${describeUri(outer)} is a folder.`);
    const id = outer.toString();
    const key = stampKey(id, stat.mtime, stat.size);
    const prev = this.stamps.get(id);
    if (prev && prev !== key) {
      this.cache.delete(prev);
      this.changed.fire(outer);
    }
    this.stamps.set(id, key);
    let entry = this.cache.get(key);
    if (!entry) {
      entry = this.open(outer);
      this.cache.set(key, entry);
      entry.catch(() => this.cache.delete(key));
    }
    return entry;
  }

  private async open(outer: vscode.Uri): Promise<Opened> {
    const source = outer.scheme === 'file' ? await fileSource(outer.fsPath) : bufferSource(await vscode.workspace.fs.readFile(outer));
    try {
      const archive = await openArchive(source, uriBaseName(outer), {
        cacheBytes: Math.max(0, config().get<number>('archive.cacheMB', 64)) * MB,
        maxEntryBytes: Math.max(1, config().get<number>('archive.maxEntryMB', 256)) * MB,
      });
      return { archive, source, refs: 0, dead: false };
    } catch (err) {
      await source.close?.();
      throw err;
    }
  }

  dispose(): void {
    this.cache.deleteWhere(() => true);
    this.changed.dispose();
  }
}

/** Turns an archive error into the FileSystemError VS Code expects. */
export function toFsError(err: unknown, uri: vscode.Uri): Error {
  if (err instanceof vscode.FileSystemError) return err;
  if (err instanceof ArchiveError) {
    switch (err.code) {
      case 'notFound':
        return vscode.FileSystemError.FileNotFound(uri);
      case 'isDir':
        return vscode.FileSystemError.FileIsADirectory(uri);
      default:
        return vscode.FileSystemError.Unavailable(err.message);
    }
  }
  return vscode.FileSystemError.Unavailable(err instanceof Error ? err.message : String(err));
}

/** `archive:` — files inside archives, read-only, for the editor, the Explorer and other extensions. */
export class ArchiveFileSystem implements vscode.FileSystemProvider {
  private readonly emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.emitter.event;

  constructor(private readonly archives: ArchiveService) {
    archives.onDidChangeArchive((outer) => this.emitter.fire([{ type: vscode.FileChangeType.Changed, uri: archiveUri(outer) }]));
  }

  watch(): vscode.Disposable {
    return new vscode.Disposable(() => {});
  }

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    try {
      const { outer, inner } = parseArchiveUri(uri);
      const archive = await this.archives.get(outer);
      if (!inner) {
        const s = await vscode.workspace.fs.stat(outer);
        return { type: vscode.FileType.Directory, ctime: s.ctime, mtime: s.mtime, size: 0, permissions: vscode.FilePermission.Readonly };
      }
      const e = archive.index.get(inner);
      if (!e) throw vscode.FileSystemError.FileNotFound(uri);
      const type = e.isDir ? vscode.FileType.Directory : e.isLink ? vscode.FileType.File | vscode.FileType.SymbolicLink : vscode.FileType.File;
      return { type, ctime: e.mtime, mtime: e.mtime, size: e.size, permissions: vscode.FilePermission.Readonly };
    } catch (err) {
      throw toFsError(err, uri);
    }
  }

  async readDirectory(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
    try {
      const { outer, inner } = parseArchiveUri(uri);
      const archive = await this.archives.get(outer);
      if (!archive.index.isDir(inner)) throw vscode.FileSystemError.FileNotADirectory(uri);
      return archive.index.children(inner).map((e) => [e.path.slice(e.path.lastIndexOf('/') + 1), e.isDir ? vscode.FileType.Directory : vscode.FileType.File]);
    } catch (err) {
      throw toFsError(err, uri);
    }
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    try {
      const { outer, inner } = parseArchiveUri(uri);
      const archive = await this.archives.get(outer);
      return await archive.read(inner);
    } catch (err) {
      if (err instanceof ArchiveError && err.code === 'tooLarge') {
        throw vscode.FileSystemError.Unavailable(`${err.message} Raise "filebay.archive.maxEntryMB" or use Extract To… instead.`);
      }
      throw toFsError(err, uri);
    }
  }

  createDirectory(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }
  writeFile(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }
  delete(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }
  rename(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }
}
