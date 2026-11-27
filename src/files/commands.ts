import * as os from 'node:os';
import * as vscode from 'vscode';
import { ArchiveService, archiveUri, describeUri, parseArchiveUri, uriBaseName } from '../archives';
import { ARCHIVE_SCHEME, cleanTypedPath, hasArchiveExtension, splitTypedPath } from '../core';
import { extractHere, extractSourceOf, extractTo } from '../extract';
import { FileNode, FilesTree } from './tree';

type Arg = FileNode | vscode.Uri | undefined;

/** The URI a command acts on: a tree node, a URI from the Explorer or an editor, or the active editor. */
function targetOf(arg: Arg): vscode.Uri | undefined {
  if (arg instanceof vscode.Uri) return arg;
  if (arg && 'uri' in arg) return arg.uri;
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab?.input as { uri?: vscode.Uri } | undefined;
  return tab?.uri ?? vscode.window.activeTextEditor?.document.uri;
}

/** Every selected item when the command came from a multi-selection in the tree. */
function targetsOf(arg: Arg, all?: readonly (FileNode | vscode.Uri)[]): vscode.Uri[] {
  const list = all?.length ? all : [arg];
  return list.map((a) => targetOf(a as Arg)).filter((u): u is vscode.Uri => !!u);
}

const isWin = process.platform === 'win32';

function validName(value: string): string | undefined {
  const v = value.trim();
  if (!v) return 'Type a name.';
  if (/^\.\.?$/.test(v)) return 'That name is reserved.';
  if (isWin && /[<>:"|?*]/.test(v)) return 'Windows names can’t contain < > : " | ? *';
  if (v.split(/[\\/]/).some((s) => s === '..')) return 'Names can’t go up a folder.';
  return undefined;
}

async function exists(uri: vscode.Uri): Promise<boolean> {
  return vscode.workspace.fs.stat(uri).then(() => true, () => false);
}

export function registerFileCommands(ctx: vscode.ExtensionContext, tree: FilesTree, archives: ArchiveService): void {
  let compareWith: vscode.Uri | undefined;
  const reg = (id: string, fn: (arg: Arg, all?: readonly (FileNode | vscode.Uri)[]) => unknown) =>
    ctx.subscriptions.push(
      vscode.commands.registerCommand(id, async (arg: Arg, all?: readonly (FileNode | vscode.Uri)[]) => {
        try {
          await fn(arg, all);
        } catch (err) {
          void vscode.window.showErrorMessage((err as Error)?.message ?? String(err));
        }
      }),
    );

  /** For commands that change the disk: the argument, else the Files view's selection — never the active editor. */
  const picked = (arg: Arg, all?: readonly (FileNode | vscode.Uri)[]): vscode.Uri[] => {
    if (arg) return targetsOf(arg, all);
    // From a key binding: only real files and folders on disk, never roots, archive entries or Recent items.
    return (tree.view?.selection ?? []).filter((n) => !n.recent && ['dir', 'file', 'archive'].includes(n.kind) && n.uri.scheme !== ARCHIVE_SCHEME).map((n) => n.uri);
  };

  reg('filebay.refresh', () => tree.refresh());
  reg('filebay.removeRecent', async (arg) => {
    const uri = targetOf(arg);
    if (uri) await tree.removeRecent(uri);
  });
  reg('filebay.collapseAll', () => vscode.commands.executeCommand('workbench.actions.treeView.filebay.files.collapseAll'));
  reg('filebay.toggleHidden', async () => {
    const c = vscode.workspace.getConfiguration('filebay');
    await c.update('files.showHidden', !c.get<boolean>('files.showHidden', false), vscode.ConfigurationTarget.Global);
  });

  reg('filebay.open', (arg) => {
    const uri = targetOf(arg);
    if (uri) return vscode.commands.executeCommand('vscode.open', uri, { preview: true, preserveFocus: true });
  });
  reg('filebay.openToSide', (arg) => {
    const uri = targetOf(arg);
    if (uri) return vscode.commands.executeCommand('vscode.open', uri, { viewColumn: vscode.ViewColumn.Beside, preview: false });
  });

  reg('filebay.goToFolder', () => goToPath(tree));

  reg('filebay.pin', async (arg) => {
    const uri = targetOf(arg);
    if (!uri) return;
    const id = uri.toString();
    if (!tree.pinned.includes(id)) await tree.setPinned([...tree.pinned, id]);
  });
  reg('filebay.unpin', async (arg) => {
    const uri = targetOf(arg);
    if (uri) await tree.setPinned(tree.pinned.filter((u) => u !== uri.toString()));
  });

  reg('filebay.revealInOS', (arg) => {
    const uri = targetOf(arg);
    if (uri) return vscode.commands.executeCommand('revealFileInOS', uri);
  });
  reg('filebay.revealInFiles', async (arg) => {
    const uri = targetOf(arg);
    if (!uri) return;
    await vscode.commands.executeCommand('filebay.files.focus');
    if (!(await tree.reveal(uri))) void vscode.window.showInformationMessage(`${describeUri(uri)} isn't under any of the Files view's roots.`);
  });
  reg('filebay.openInTerminal', (arg) => {
    const uri = targetOf(arg);
    if (uri) vscode.window.createTerminal({ cwd: uri, name: uriBaseName(uri) || uri.fsPath }).show();
  });
  reg('filebay.copyPath', async (arg, all) => {
    const uris = targetsOf(arg, all);
    await vscode.env.clipboard.writeText(uris.map((u) => (u.scheme === 'file' ? u.fsPath : describeUri(u))).join(os.EOL));
  });
  reg('filebay.addToWorkspace', (arg) => {
    const uri = targetOf(arg);
    if (uri) vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders?.length ?? 0, 0, { uri });
  });
  reg('filebay.openInNewWindow', (arg) => {
    const uri = targetOf(arg);
    if (uri) return vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: true });
  });
  reg('filebay.openArchiveAsFolder', (arg) => {
    const uri = targetOf(arg);
    if (!uri) return;
    const root = archiveUri(uri);
    vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders?.length ?? 0, 0, { uri: root, name: uriBaseName(uri) });
  });

  // ---- changing the disk --------------------------------------------------------------------

  const folderOf = async (uri: vscode.Uri) => {
    const st = await vscode.workspace.fs.stat(uri);
    return st.type & vscode.FileType.Directory ? uri : vscode.Uri.joinPath(uri, '..');
  };

  reg('filebay.newFile', async (arg) => {
    const base = picked(arg)[0];
    if (!base || base.scheme === ARCHIVE_SCHEME) return;
    const dir = await folderOf(base);
    const name = await vscode.window.showInputBox({ prompt: `New file in ${describeUri(dir)}`, placeHolder: 'name.txt or folder/name.txt', validateInput: validName });
    if (!name) return;
    const uri = vscode.Uri.joinPath(dir, ...name.trim().split(/[\\/]/).filter(Boolean));
    if (await exists(uri)) throw new Error(`${name} already exists.`);
    await vscode.workspace.fs.writeFile(uri, new Uint8Array());
    tree.refresh();
    await vscode.commands.executeCommand('vscode.open', uri);
  });

  reg('filebay.newFolder', async (arg) => {
    const base = picked(arg)[0];
    if (!base || base.scheme === ARCHIVE_SCHEME) return;
    const dir = await folderOf(base);
    const name = await vscode.window.showInputBox({ prompt: `New folder in ${describeUri(dir)}`, validateInput: validName });
    if (!name) return;
    const uri = vscode.Uri.joinPath(dir, ...name.trim().split(/[\\/]/).filter(Boolean));
    if (await exists(uri)) throw new Error(`${name} already exists.`);
    await vscode.workspace.fs.createDirectory(uri);
    tree.refresh();
    await tree.reveal(uri);
  });

  reg('filebay.rename', async (arg) => {
    if (arg && !(arg instanceof vscode.Uri) && arg.recent) return;
    const uri = picked(arg)[0];
    if (!uri || uri.scheme === ARCHIVE_SCHEME) return;
    const old = uriBaseName(uri);
    const dot = old.lastIndexOf('.');
    const name = await vscode.window.showInputBox({
      prompt: `Rename ${old}`,
      value: old,
      valueSelection: [0, dot > 0 ? dot : old.length],
      validateInput: (v) => validName(v) ?? (/[\\/]/.test(v) ? 'Use a name, not a path.' : undefined),
    });
    if (!name || name === old) return;
    const dest = vscode.Uri.joinPath(uri, '..', name.trim());
    await vscode.workspace.fs.rename(uri, dest, { overwrite: false });
    tree.refresh();
  });

  reg('filebay.delete', async (arg, all) => {
    if (arg && !(arg instanceof vscode.Uri) && arg.recent) return;
    const uris = picked(arg, all).filter((u) => u.scheme !== ARCHIVE_SCHEME);
    if (!uris.length) return;
    const what = uris.length === 1 ? `“${uriBaseName(uris[0])}”` : `${uris.length} items`;
    const ok = await vscode.window.showWarningMessage(`Move ${what} to the trash?`, { modal: true, detail: uris.map((u) => describeUri(u)).join('\n') }, 'Move to Trash');
    if (!ok) return;
    for (const u of uris) {
      try {
        await vscode.workspace.fs.delete(u, { recursive: true, useTrash: true });
      } catch (err) {
        const perm = await vscode.window.showWarningMessage(
          `Couldn't move ${uriBaseName(u)} to the trash (${(err as Error).message}). Delete it permanently?`,
          { modal: true },
          'Delete Permanently',
        );
        if (perm) await vscode.workspace.fs.delete(u, { recursive: true, useTrash: false });
      }
    }
    tree.refresh();
  });

  // ---- compare ------------------------------------------------------------------------------

  reg('filebay.selectForCompare', async (arg) => {
    compareWith = targetOf(arg);
    await vscode.commands.executeCommand('setContext', 'filebay.hasCompareSelection', !!compareWith);
  });
  reg('filebay.compareWithSelected', async (arg) => {
    const uri = targetOf(arg);
    if (!uri || !compareWith) return;
    await vscode.commands.executeCommand('vscode.diff', compareWith, uri, `${uriBaseName(compareWith)} ↔ ${uriBaseName(uri)}`);
  });

  // ---- archives -----------------------------------------------------------------------------

  reg('filebay.extractHere', (arg) => {
    const uri = targetOf(arg);
    if (uri) return extractHere(archives, extractSourceOf(uri));
  });
  reg('filebay.extractTo', (arg) => {
    const uri = targetOf(arg);
    if (uri) return extractTo(archives, extractSourceOf(uri));
  });
}

/** Type a path; Tab-like completion lists the subfolders of what's typed so far. */
type PathItem = vscode.QuickPickItem & { uri?: vscode.Uri; isDir?: boolean; here?: boolean };

/** Go to Path: type or paste a path to a folder or a file, with completion as you type. */
async function goToPath(tree: FilesTree): Promise<void> {
  const qp = vscode.window.createQuickPick<PathItem>();
  qp.title = 'Go to Path';
  qp.placeholder = 'Type or paste a path to a folder or file';
  qp.ignoreFocusOut = false;
  const home = os.homedir();
  const sep = isWin ? '\\' : '/';
  const shown = (fsPath: string) => (!isWin && (fsPath === home || fsPath.startsWith(home + '/')) ? '~' + fsPath.slice(home.length) : fsPath);
  let seq = 0;
  const update = async (value: string) => {
    const my = ++seq;
    const full = cleanTypedPath(value, home, isWin) || (isWin ? 'C:\\' : '/');
    const { dir, prefix } = splitTypedPath(full);
    const wanted = prefix.toLowerCase();
    const items: PathItem[] = [];
    try {
      const dirUri = vscode.Uri.file(dir);
      const entries = await vscode.workspace.fs.readDirectory(dirUri);
      const showHidden = vscode.workspace.getConfiguration('filebay').get<boolean>('files.showHidden', false);
      for (const [name, type] of entries) {
        if (wanted ? !name.toLowerCase().startsWith(wanted) : name.startsWith('.') && !showHidden) continue;
        const isDir = (type & vscode.FileType.Directory) !== 0;
        const icon = isDir ? 'folder' : hasArchiveExtension(name) ? 'file-zip' : 'file';
        items.push({ label: `$(${icon}) ${name}`, uri: vscode.Uri.joinPath(dirUri, name), isDir, alwaysShow: true });
      }
    } catch {
      // Not a folder (yet): offer nothing.
    }
    if (my !== seq) return;
    items.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' }));
    qp.items = [{ label: `$(arrow-right) ${full}`, description: 'Go here', uri: vscode.Uri.file(full), here: true, alwaysShow: true }, ...items.slice(0, 300)];
  };
  qp.onDidChangeValue((v) => void update(v));
  qp.onDidAccept(async () => {
    const pick = qp.activeItems[0] ?? qp.selectedItems[0];
    if (pick?.uri && !pick.here && pick.isDir) {
      // A folder from the list: put it in the box and keep going.
      qp.value = shown(pick.uri.fsPath) + sep;
      return;
    }
    const typed = cleanTypedPath(qp.value, home, isWin);
    const target = pick?.uri ?? (typed ? vscode.Uri.file(typed) : undefined);
    if (!target) return;
    qp.hide();
    await goTo(tree, target);
  });
  qp.onDidHide(() => qp.dispose());
  qp.value = isWin ? home + '\\' : '~/';
  qp.show();
  await update(qp.value);
}

async function goTo(tree: FilesTree, target: vscode.Uri): Promise<void> {
  const st = await vscode.workspace.fs.stat(target).then((s) => s, () => undefined);
  if (!st) return void vscode.window.showWarningMessage(`${target.fsPath} doesn't exist.`);
  const isDir = (st.type & vscode.FileType.Directory) !== 0;
  // A plain file opens; an archive, like a folder, opens in the Files view.
  if (!isDir && !hasArchiveExtension(target.path)) await vscode.commands.executeCommand('vscode.open', target, { preview: false });
  await vscode.commands.executeCommand('filebay.files.focus');
  if (await tree.reveal(target)) return;
  // Outside every root the view shows (a setting can hide home and drives): offer to pin it.
  const folder = isDir ? target : vscode.Uri.joinPath(target, '..');
  const pin = await vscode.window.showInformationMessage(`${target.fsPath} isn't under any folder the Files view shows.`, 'Pin Folder');
  if (pin) {
    await vscode.commands.executeCommand('filebay.pin', folder);
    await tree.reveal(target);
  }
}

