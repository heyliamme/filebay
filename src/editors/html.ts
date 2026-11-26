import * as vscode from 'vscode';

function nonce(): string {
  let s = '';
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

/** The page for one viewer: dist/<name>.js and .css, the shared base styles and codicons, a strict CSP. */
export function viewerHtml(webview: vscode.Webview, extensionUri: vscode.Uri, name: 'archive' | 'table' | 'pdf', title: string, extra: { module?: boolean; workerBlob?: boolean } = {}): string {
  const dist = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', f));
  const n = nonce();
  const csp = [
    `default-src 'none'`,
    `img-src ${webview.cspSource} data: blob:`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `font-src ${webview.cspSource} data:`,
    `script-src 'nonce-${n}'${extra.workerBlob ? ` ${webview.cspSource}` : ''}`,
    `connect-src ${webview.cspSource}`,
    extra.workerBlob ? `worker-src blob:` : '',
  ]
    .filter(Boolean)
    .join('; ');
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${dist('codicon.css')}">
<link rel="stylesheet" href="${dist('base.css')}">
<link rel="stylesheet" href="${dist(`${name}.css`)}">
<title>${esc(title)}</title>
</head>
<body data-dist="${dist('')}">
<div id="app" role="application" aria-label="${esc(title)}"></div>
<script nonce="${n}"${extra.module ? ' type="module"' : ''} src="${dist(`${name}.js`)}"></script>
</body>
</html>`;
}

export function webviewOptions(extensionUri: vscode.Uri): vscode.WebviewOptions {
  return { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist')] };
}

/** A small read-only custom document: just the URI. */
export class UriDocument implements vscode.CustomDocument {
  constructor(readonly uri: vscode.Uri) {}
  dispose(): void {}
}
