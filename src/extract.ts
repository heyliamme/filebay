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

async function run(archives: ArchiveService, src: ExtractSource, target: vscode.Uri, mayExist: boolean): Promise<vscode.Uri | undefined> {
  const archive = await archives.get(src.outer);
  const entry = src.inner ? archive.index.get(src.inner) : undefined;
  let entries: ArchiveEntry[];
  let strip = '';
  if (entry && !entry.isDir) {
    entries = [entry];
    strip = src.inner.includes('/') ? src.inner.slice(0, src.inner.lastIndexOf('/')) : '';
  } else {
    entries = [...archive.index.entries.values()];
    // A folder lands as itself: extracting `src/app` gives `<target>/app/…`.
    strip = src.inner.includes('/') ? src.inner.slice(0, src.inner.lastIndexOf('/')) : '';
    if (src.inner) entries = entries.filter((e) => e.path === src.inner || e.path.startsWith(src.inner + '/'));
  }
  const plan = planExtract(entries, target.path, '/', strip);
  if (!plan.writes.length && !plan.dirs.length) {
    void vscode.window.showWarningMessage(plan.rejected.length ? `Nothing safe to extract: ${plan.rejected.length} entries point outside the folder or are links.` : 'Nothing to extract.');
    return undefined;
  }

  let overwrite: boolean | undefined = mayExist ? undefined : true;
  let written = 0;
  let skipped = 0;
  const done = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Extracting ${uriBaseName(src.outer)}`, cancellable: true },
    async (progress, token) => {
      await vscode.workspace.fs.createDirectory(target);
      for (const rel of plan.dirRels) await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(target, ...rel));
      const step = 100 / plan.writes.length;
      for (const w of plan.writes) {
        if (token.isCancellationRequested) return false;
        const dest = vscode.Uri.joinPath(target, ...w.rel);
        if (overwrite !== true && (await exists(dest))) {
          if (overwrite === undefined) {
            const choice = await vscode.window.showWarningMessage(`Some files already exist in ${uriBaseName(target)}.`, { modal: true }, 'Overwrite', 'Skip Existing');
            if (!choice) return false;
            overwrite = choice === 'Overwrite';
          }
          if (!overwrite) {
            skipped++;
            progress.report({ increment: step });
            continue;
          }
        }
        if (w.entry.encrypted || w.entry.isLink) {
          skipped++;
          continue;
        }
        try {
          await vscode.workspace.fs.writeFile(dest, await archive.read(w.entry.path));
          written++;
        } catch (err) {
          skipped++;
          console.error(`filebay: couldn't extract ${w.entry.path}`, err);
        }
        progress.report({ increment: step, message: w.rel.join('/') });
      }
      return true;
    },
  );
  const notes = [`${written} file${written === 1 ? '' : 's'} extracted`];
  if (skipped) notes.push(`${skipped} skipped`);
  if (plan.rejected.length) notes.push(`${plan.rejected.length} refused (outside the folder or links)`);
  if (!done) notes.unshift('Stopped');
  void vscode.window.showInformationMessage(`${notes.join(', ')}.`, 'Reveal in Files View').then((action) => {
    if (action) void vscode.commands.executeCommand('filebay.revealInFiles', target);
  });
  return target;
}
