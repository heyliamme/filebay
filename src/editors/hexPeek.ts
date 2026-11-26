import * as vscode from 'vscode';
import { describeUri, uriBaseName } from '../archives';
import { hexDump, sniffType } from '../core';

const SCHEME = 'filebay-hex';
const LIMIT = 64 * 1024;

/** "Peek as Hex": a read-only text document with the size, a type guess and the first 64 KB. */
export class HexPeek implements vscode.TextDocumentContentProvider {
  static register(ctx: vscode.ExtensionContext): void {
    ctx.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(SCHEME, new HexPeek()));
  }

  static uriFor(target: vscode.Uri): vscode.Uri {
    return vscode.Uri.from({ scheme: SCHEME, path: `/${uriBaseName(target)}.hex`, query: encodeURIComponent(target.toString()) });
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const target = vscode.Uri.parse(decodeURIComponent(uri.query), true);
    const stat = await vscode.workspace.fs.stat(target);
    const all = await vscode.workspace.fs.readFile(target);
    const head = all.subarray(0, LIMIT);
    const lines = [
      `File: ${describeUri(target)}`,
      `Size: ${stat.size.toLocaleString()} bytes`,
      `Type: ${sniffType(head)}`,
      stat.size > LIMIT ? `Showing the first ${LIMIT.toLocaleString()} bytes.` : '',
      '',
      hexDump(head),
    ];
    return lines.filter((l, i) => l !== '' || i === 4).join('\n') + '\n';
  }
}
