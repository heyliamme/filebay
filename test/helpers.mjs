import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const core = createRequire(import.meta.url)('../dist/core.js');
export const fixturePath = (name) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
export const fixtureBytes = (name) => new Uint8Array(readFileSync(fixturePath(name)));
export const text = (u8) => new TextDecoder().decode(u8);
/** Opens a fixture archive from disk, the way the extension does for local files. */
export async function open(name, opts) {
  return core.openArchive(await core.fileSource(fixturePath(name)), name, opts);
}
export const names = (a, dir = '') => a.index.children(dir).map((e) => (e.isDir ? e.path.split('/').pop() + '/' : e.path.split('/').pop()));
