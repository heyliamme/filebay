import * as vscode from 'vscode';
import { ArchiveService, archiveUri, describeUri, uriBaseName } from '../archives';
import { ArchiveError, hasArchiveExtension } from '../core';
import { extractHere, extractTo } from '../extract';
import { FilesTree } from '../files/tree';
import { FromArchiveView, ListingEntry, ToArchiveView } from '../protocol';
import { UriDocument, viewerHtml, webviewOptions } from './html';

/** Clicking a .zip (or .jar, .tar.gz…) anywhere opens this: the archive as a browsable folder. */
export class ArchiveEditor implements vscode.CustomReadonlyEditorProvider<UriDocument> {
  static readonly viewType = 'filebay.archive';

  constructor(private readonly ctx: vscode.ExtensionContext, private readonly archives: ArchiveService, private readonly tree: FilesTree) {}

  openCustomDocument(uri: vscode.Uri): UriDocument {
    return new UriDocument(uri);
  }

  resolveCustomEditor(doc: UriDocument, panel: vscode.WebviewPanel): void {
    const { webview } = panel;
    webview.options = webviewOptions(this.ctx.extensionUri);
    webview.html = viewerHtml(webview, this.ctx.extensionUri, 'archive', uriBaseName(doc.uri));
    let dir = '';
    const send = (m: ToArchiveView) => void webview.postMessage(m);

    const show = async () => {
      try {
        const archive = await this.archives.get(doc.uri);
        void this.tree.addRecent(doc.uri);
        if (dir && !archive.index.isDir(dir)) dir = '';
        const entries: ListingEntry[] = archive.index.children(dir).map((e) => ({
          name: e.path.slice(e.path.lastIndexOf('/') + 1),
          path: e.path,
          isDir: e.isDir,
          isArchive: !e.isDir && hasArchiveExtension(e.path),
          size: e.size,
          packed: e.packed,
          mtime: e.mtime,
          note: e.encrypted ? 'encrypted' : e.isLink ? 'link' : undefined,
        }));
        let totalSize = 0;
        let totalPacked = 0;
        for (const e of archive.index.entries.values()) (totalSize += e.size), (totalPacked += e.packed);
        const stat = await vscode.workspace.fs.stat(doc.uri);
        send({ type: 'listing', name: uriBaseName(doc.uri), kind: archive.kind, dir, entries, files: archive.index.fileCount, totalSize, totalPacked, archiveSize: stat.size });
      } catch (err) {
        const unsupported = err instanceof ArchiveError && err.code === 'unsupported';
        send({ type: 'error', title: unsupported ? 'Format not supported yet' : "Couldn't open this archive", message: (err as Error).message });
      }
    };

    const sub = this.archives.onDidChangeArchive((u) => u.toString() === doc.uri.toString() && void show());
    panel.onDidDispose(() => sub.dispose());
    webview.onDidReceiveMessage(async (m: FromArchiveView) => {
      try {
        switch (m.type) {
          case 'ready':
            return void show();
          case 'cd':
            dir = m.dir;
            return void show();
          case 'open': {
            const target = archiveUri(doc.uri, m.path);
            return void vscode.commands.executeCommand('vscode.open', target, m.side ? { viewColumn: vscode.ViewColumn.Beside } : { preview: true });
          }
          case 'extract':
            return void (m.path ? extractTo(this.archives, { outer: doc.uri, inner: m.path }) : extractHere(this.archives, { outer: doc.uri, inner: '' }));
          case 'reveal':
            return void vscode.commands.executeCommand('filebay.revealInFiles', dir ? archiveUri(doc.uri, dir) : doc.uri);
          case 'mount':
            return void vscode.commands.executeCommand('filebay.openArchiveAsFolder', doc.uri);
          case 'reopenText':
            return void vscode.commands.executeCommand('vscode.openWith', doc.uri, 'default');
        }
      } catch (err) {
        void vscode.window.showErrorMessage(`${describeUri(doc.uri)}: ${(err as Error).message}`);
      }
    });
  }
}
