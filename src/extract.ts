import * as vscode from 'vscode';
import { ArchiveService, parseArchiveUri, uriBaseName } from './archives';
import { ARCHIVE_SCHEME, ArchiveEntry, planExtract } from './core';

const stripExt = (name: string) => name.replace(/\.(tar\.gz|tgz|tar|zip|jar|war|ear|apk|aab|ipa|vsix|xpi|epub|nupkg|whl|gz)$/i, '') || name;

/** What to extract: a whole archive, a folder in it, or one file. */
export interface ExtractSource {
  outer: vscode.Uri;
  /** `''` for the whole archive. */
  inner: string;
}

export function extractSourceOf(uri: vscode.Uri): ExtractSource {
  return uri.scheme === ARCHIVE_SCHEME ? parseArchiveUri(uri) : { outer: uri, inner: '' };
}

async function exists(uri: vscode.Uri): Promise<boolean> {
  return vscode.workspace.fs.stat(uri).then(() => true, () => false);
}

/** `<folder>/<archive name without extension>`, or `… (2)` etc. if taken. */
export async function freeSibling(dir: vscode.Uri, name: string): Promise<vscode.Uri> {
  let candidate = vscode.Uri.joinPath(dir, name);
  for (let i = 2; await exists(candidate); i++) candidate = vscode.Uri.joinPath(dir, `${name} (${i})`);
  return candidate;
}

export async function extractHere(archives: ArchiveService, src: ExtractSource): Promise<vscode.Uri | undefined> {
  if (src.outer.scheme === ARCHIVE_SCHEME) return extractTo(archives, src);
  const dir = vscode.Uri.joinPath(src.outer, '..');
  const target = await freeSibling(dir, stripExt(uriBaseName(src.outer)));
  return run(archives, src, target, false);
}

export async function extractTo(archives: ArchiveService, src: ExtractSource): Promise<vscode.Uri | undefined> {
  const defaultUri = src.outer.scheme === 'file' ? vscode.Uri.joinPath(src.outer, '..') : undefined;
  const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, defaultUri, openLabel: 'Extract Here' });
  if (!picked?.[0]) return undefined;
  return run(archives, src, picked[0], true);
}

class Cancelled extends Error {}

async function run(archives: ArchiveService, src: ExtractSource, target: vscode.Uri, mayExist: boolean): Promise<vscode.Uri | undefined> {
  // `use` keeps the archive's file open for the whole extraction, even if the cache drops it.
  return archives.use(src.outer, async (archive) => {
    const entry = src.inner ? archive.index.get(src.inner) : undefined;
    // A folder or file lands as itself: extracting `src/app` gives `<target>/app/…`.
    const strip = src.inner.includes('/') ? src.inner.slice(0, src.inner.lastIndexOf('/')) : '';
    let entries: ArchiveEntry[];
    if (entry && !entry.isDir) entries = [entry];
    else {
      entries = [...archive.index.entries.values()];
      if (src.inner) entries = entries.filter((e) => e.path === src.inner || e.path.startsWith(src.inner + '/'));
    }
    const plan = planExtract(entries, target.path, '/', strip);
    if (!plan.writes.length && !plan.dirs.length) {
      void vscode.window.showWarningMessage(plan.rejected.length ? `Nothing safe to extract: ${plan.rejected.length} entries point outside the folder or are links.` : 'Nothing to extract.');
      return undefined;
    }

    const failures: string[] = [];
    let written = 0;
    let skipped = 0;
    const done = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Extracting ${uriBaseName(src.outer)}`, cancellable: true },
      async (progress, token) => {
        await vscode.workspace.fs.createDirectory(target);
        for (const rel of plan.dirRels) await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(target, ...rel));
        const todo = new Map<string, vscode.Uri>();
        for (const w of plan.writes) {
          if (w.entry.encrypted) failures.push(`${w.entry.path}: encrypted`);
          else todo.set(w.entry.path, vscode.Uri.joinPath(target, ...w.rel));
        }
        // Ask once, before writing anything, if files would be replaced.
        if (mayExist) {
          const clashes: string[] = [];
          for (const [p, dest] of todo) if (await exists(dest)) clashes.push(p);
          if (clashes.length) {
            const choice = await vscode.window.showWarningMessage(
              `${clashes.length} file${clashes.length === 1 ? '' : 's'} already exist in ${uriBaseName(target)}.`,
              { modal: true },
              'Overwrite',
              'Skip Existing',
            );
            if (!choice) return false;
            if (choice === 'Skip Existing') for (const p of clashes) todo.delete(p), skipped++;
          }
        }
        const step = 100 / Math.max(1, todo.size);
        try {
          await archive.readEach([...todo.keys()], async (path, data) => {
            if (token.isCancellationRequested) throw new Cancelled();
            const dest = todo.get(path)!;
            try {
              await vscode.workspace.fs.writeFile(dest, data);
              written++;
            } catch (err) {
              failures.push(`${path}: ${(err as Error).message}`);
            }
            progress.report({ increment: step, message: path });
          });
        } catch (err) {
          if (err instanceof Cancelled) return false;
          failures.push((err as Error).message);
        }
        return true;
      },
    );
    const notes = [`${written} file${written === 1 ? '' : 's'} extracted`];
    if (skipped) notes.push(`${skipped} skipped`);
    if (plan.rejected.length) notes.push(`${plan.rejected.length} refused (outside the folder or links)`);
    if (failures.length) notes.push(`${failures.length} failed`);
    if (!done) notes.unshift('Stopped');
    const message = `${notes.join(', ')}.${failures.length ? ` First problem: ${failures[0]}` : ''}`;
    const show = failures.length ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
    void show(message, 'Reveal in Files View').then((action) => {
      if (action) void vscode.commands.executeCommand('filebay.revealInFiles', target);
    });
    return target;
  });
}
