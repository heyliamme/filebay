import * as vscode from 'vscode';
import { ArchiveFileSystem, ArchiveService } from './archives';
import { ARCHIVE_SCHEME } from './core';
import { ArchiveEditor } from './editors/archiveEditor';
import { HexPeek } from './editors/hexPeek';
import { PdfEditor } from './editors/pdfEditor';
import { TableEditor } from './editors/tableEditor';
import { registerFileCommands } from './files/commands';
import { FileNode, FilesTree } from './files/tree';

const TABLE_GLOBS = ['*.csv', '*.tsv'];

/** The file a command acts on: its argument, or the active tab (a text editor or one of our viewers). */
function target(arg?: vscode.Uri | FileNode): vscode.Uri | undefined {
  if (arg instanceof vscode.Uri) return arg;
  if (arg?.uri) return arg.uri;
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input as { uri?: vscode.Uri; modified?: vscode.Uri } | undefined;
  return input?.uri ?? input?.modified ?? vscode.window.activeTextEditor?.document.uri;
}

export function activate(ctx: vscode.ExtensionContext): void {
  const archives = new ArchiveService();
  ctx.subscriptions.push(archives);
  ctx.subscriptions.push(vscode.workspace.registerFileSystemProvider(ARCHIVE_SCHEME, new ArchiveFileSystem(archives), { isCaseSensitive: true, isReadonly: true }));

  const tree = new FilesTree(ctx, archives);
  const view = vscode.window.createTreeView<FileNode>('filebay.files', { treeDataProvider: tree, showCollapseAll: false, canSelectMany: true });
  tree.attach(view);
  ctx.subscriptions.push(tree, view);

  const opts = { webviewOptions: { retainContextWhenHidden: false }, supportsMultipleEditorsPerDocument: true };
  ctx.subscriptions.push(
    vscode.window.registerCustomEditorProvider(ArchiveEditor.viewType, new ArchiveEditor(ctx, archives, tree), opts),
    vscode.window.registerCustomEditorProvider(TableEditor.csvType, new TableEditor(ctx), opts),
    vscode.window.registerCustomEditorProvider(TableEditor.xlsxType, new TableEditor(ctx), opts),
    vscode.window.registerCustomEditorProvider(PdfEditor.viewType, new PdfEditor(ctx), opts),
  );
  HexPeek.register(ctx);
  registerFileCommands(ctx, tree, archives);

  ctx.subscriptions.push(
    vscode.commands.registerCommand('filebay.openAsTable', (arg?: vscode.Uri | FileNode) => {
      const uri = target(arg);
      if (uri) return vscode.commands.executeCommand('vscode.openWith', uri, TableEditor.csvType);
    }),
    vscode.commands.registerCommand('filebay.peekHex', (arg?: vscode.Uri | FileNode) => {
      const uri = target(arg);
      if (uri) return vscode.window.showTextDocument(HexPeek.uriFor(uri), { preview: true });
    }),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('filebay.csv.openAsTableByDefault') && void syncTableAssociation()),
  );
}

/** Mirrors `filebay.csv.openAsTableByDefault` into the user's `workbench.editorAssociations`. */
async function syncTableAssociation(): Promise<void> {
  const on = vscode.workspace.getConfiguration('filebay').get<boolean>('csv.openAsTableByDefault', false);
  const wb = vscode.workspace.getConfiguration('workbench');
  const current = { ...(wb.inspect<Record<string, string>>('editorAssociations')?.globalValue ?? {}) };
  let changed = false;
  for (const g of TABLE_GLOBS) {
    // Never take over an association the user made to another editor.
    if (on && current[g] === undefined) (current[g] = TableEditor.csvType), (changed = true);
    if (!on && current[g] === TableEditor.csvType) delete current[g], (changed = true);
  }
  if (changed) await wb.update('editorAssociations', current, vscode.ConfigurationTarget.Global);
}

export function deactivate(): void {}
