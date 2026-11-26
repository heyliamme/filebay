import * as vscode from 'vscode';
import { uriBaseName } from '../archives';
import { FromPdfView, ToPdfView } from '../protocol';
import { UriDocument, viewerHtml, webviewOptions } from './html';

const MB = 1024 * 1024;

export class PdfEditor implements vscode.CustomReadonlyEditorProvider<UriDocument> {
  static readonly viewType = 'filebay.pdf';
  private worker: string | undefined;

  constructor(private readonly ctx: vscode.ExtensionContext) {}

  openCustomDocument(uri: vscode.Uri): UriDocument {
    return new UriDocument(uri);
  }

  resolveCustomEditor(doc: UriDocument, panel: vscode.WebviewPanel): void {
    const { webview } = panel;
    webview.options = webviewOptions(this.ctx.extensionUri);
    webview.html = viewerHtml(webview, this.ctx.extensionUri, 'pdf', uriBaseName(doc.uri), { module: true, workerBlob: true });
    const send = (m: ToPdfView) => void webview.postMessage(m);
    let confirmed = false;
    const load = async () => {
      try {
        const stat = await vscode.workspace.fs.stat(doc.uri);
        const limit = vscode.workspace.getConfiguration('filebay').get<number>('preview.maxMB', 200) * MB;
        if (stat.size > limit && !confirmed) return send({ type: 'confirmLarge', size: stat.size, limit });
        // The webview can't fetch the worker script from its resource URL, so it comes along.
        this.worker ??= new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(this.ctx.extensionUri, 'dist', 'pdf.worker.min.mjs')));
        // A plain Uint8Array: a Node Buffer would be sent as JSON ({ type: 'Buffer', data: [...] }).
        const data = new Uint8Array(await vscode.workspace.fs.readFile(doc.uri));
        send({ type: 'pdf', name: uriBaseName(doc.uri), data, worker: this.worker });
      } catch (err) {
        send({ type: 'error', title: `Couldn't read ${uriBaseName(doc.uri)}`, message: (err as Error).message });
      }
    };
    if (doc.uri.scheme === 'file') {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.joinPath(doc.uri, '..'), uriBaseName(doc.uri)));
      let t: NodeJS.Timeout | undefined;
      const reload = () => (clearTimeout(t), (t = setTimeout(() => void load(), 300)));
      w.onDidChange(reload);
      panel.onDidDispose(() => (clearTimeout(t), w.dispose()));
    }
    webview.onDidReceiveMessage((m: FromPdfView) => {
      if (m.type === 'ready') void load();
      else if (m.type === 'loadAnyway') (confirmed = true), void load();
      else if (m.type === 'openExternal') void vscode.env.openExternal(doc.uri);
      else if (m.type === 'error') console.error('filebay pdf:', m.message);
    });
  }
}
