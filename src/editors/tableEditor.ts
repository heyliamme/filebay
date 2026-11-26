import * as vscode from 'vscode';
import { describeUri, uriBaseName } from '../archives';
import { parseDelimited, readXlsx } from '../core';
import { FromTableView, ToTableView } from '../protocol';
import { UriDocument, viewerHtml, webviewOptions } from './html';

const MB = 1024 * 1024;
const DELIM_NAMES: Record<string, string> = { ',': 'comma', '\t': 'tab', ';': 'semicolon', '|': 'pipe' };

/** CSV/TSV (opt-in) and XLSX (default): the file as a table. */
export class TableEditor implements vscode.CustomReadonlyEditorProvider<UriDocument> {
  static readonly csvType = 'filebay.csv';
  static readonly xlsxType = 'filebay.xlsx';

  constructor(private readonly ctx: vscode.ExtensionContext) {}

  openCustomDocument(uri: vscode.Uri): UriDocument {
    return new UriDocument(uri);
  }

  resolveCustomEditor(doc: UriDocument, panel: vscode.WebviewPanel): void {
    const { webview } = panel;
    webview.options = webviewOptions(this.ctx.extensionUri);
    webview.html = viewerHtml(webview, this.ctx.extensionUri, 'table', uriBaseName(doc.uri));
    const send = (m: ToTableView) => void webview.postMessage(m);
    const isXlsx = /\.xls[xm]$/i.test(doc.uri.path);
    let confirmed = false;
    let header: boolean | 'auto' = 'auto';

    const load = async () => {
      try {
        const stat = await vscode.workspace.fs.stat(doc.uri);
        const limit = vscode.workspace.getConfiguration('filebay').get<number>('preview.maxMB', 200) * MB;
        if (stat.size > limit && !confirmed) return send({ type: 'confirmLarge', size: stat.size, limit });
        const bytes = await vscode.workspace.fs.readFile(doc.uri);
        const name = uriBaseName(doc.uri);
        if (isXlsx) {
          const wb = await readXlsx(bytes);
          if (!wb.sheets.length) return send({ type: 'error', title: 'No sheets to show', message: 'Every sheet in this workbook is hidden or empty.' });
          return send({ type: 'table', name, sheets: wb.sheets, info: [`${wb.sheets.length} sheet${wb.sheets.length === 1 ? '' : 's'}`, wb.date1904 ? '1904 dates' : ''].filter(Boolean), warnings: [], canToggleHeader: false });
        }
        const encoding = vscode.workspace.getConfiguration('files', doc.uri).get<string>('encoding');
        const r = parseDelimited(bytes, name, encoding && encoding !== 'utf8' ? encoding : undefined, header);
        send({
          type: 'table',
          name,
          sheets: [r.sheet],
          info: [`${DELIM_NAMES[r.delimiter] ?? r.delimiter}-separated`, r.encoding],
          warnings: r.warnings,
          header: r.header,
          canToggleHeader: true,
        });
      } catch (err) {
        send({ type: 'error', title: `Couldn't read ${uriBaseName(doc.uri)}`, message: (err as Error).message });
      }
    };

    if (doc.uri.scheme === 'file') {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.joinPath(doc.uri, '..'), uriBaseName(doc.uri)));
      let t: NodeJS.Timeout | undefined;
      const reload = () => (clearTimeout(t), (t = setTimeout(() => void load(), 300)));
      w.onDidChange(reload);
      w.onDidCreate(reload);
      panel.onDidDispose(() => (clearTimeout(t), w.dispose()));
    }

    webview.onDidReceiveMessage(async (m: FromTableView) => {
      switch (m.type) {
        case 'ready':
          return void load();
        case 'loadAnyway':
          confirmed = true;
          return void load();
        case 'header':
          header = m.header;
          return void load();
        case 'openText':
          return void vscode.commands.executeCommand('vscode.openWith', doc.uri, 'default');
        case 'copy':
          await vscode.env.clipboard.writeText(m.text);
          return void vscode.window.setStatusBarMessage(`Copied ${m.text.length > 40 ? m.text.slice(0, 40) + '…' : m.text}`, 2000);
      }
    });
    void describeUri;
  }
}
