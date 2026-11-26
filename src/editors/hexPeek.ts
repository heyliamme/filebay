import { open } from 'node:fs/promises';
import * as vscode from 'vscode';
import { describeUri, uriBaseName } from '../archives';
import { hexDump, sniffType } from '../core';

const SCHEME = 'filebay-hex';

/** The first `n` bytes: only those are read from a local file, however big it is. */
async function readHead(uri: vscode.Uri, n: number): Promise<Uint8Array> {
  if (uri.scheme === 'file') {
    const fh = await open(uri.fsPath, 'r');
    try {
      const buf = new Uint8Array(n);
      const { bytesRead } = await fh.read(buf, 0, n, 0);
      return buf.subarray(0, bytesRead);
    } finally {
      await fh.close();
    }
  }
  return (await vscode.workspace.fs.readFile(uri)).subarray(0, n);
}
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
    const head = await readHead(target, LIMIT);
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
