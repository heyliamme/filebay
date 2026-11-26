# Contributing

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Reporting a bug

Open an issue with the smallest file that shows the problem (an archive, a CSV, a workbook
or a PDF), with anything private removed, and say what you expected and what you saw. For
archives, the output of `unzip -l` or `tar -tvf` helps too.

## Running from source

Node 22 or newer.

```bash
git clone https://github.com/heyliamme/filebay
cd filebay
npm install
npm run watch        # rebuilds dist/ on change
```

Then press `F5` in VS Code to start an Extension Development Host with the extension loaded.

## Tests

```bash
npm test
```

- `test/zip.test.mjs`, `test/tar.test.mjs`: the archive readers on stored, deflated, ZIP64,
  streamed, self-extracting, encrypted, truncated, code page 437 and UTF-8 zips; ustar, GNU
  and pax tars, `.tar.gz`, a lone `.gz`, links, and formats that aren't supported.
- `test/uri.test.mjs`, `test/extract.test.mjs`: the `archive:` address format (it's frozen:
  editors and saved workspaces keep these addresses) and the extraction plan that refuses
  anything that would land outside the target folder.
- `test/table.test.mjs`: CSV/TSV encodings, delimiters and headers; Excel strings, numbers,
  booleans, dates (1900 and 1904) and hidden sheets.
- `test/hex.test.mjs`, `test/manifest.test.mjs`: the hex dump; the manifest, the README and
  what the package ships.
- `test/perf.test.mjs`: a 50,000-entry zip and a 200,000-row CSV must each read in under a
  second. It prints the timings.

The fixtures in `test/fixtures` are made by `npm run fixtures` (Python 3 with `openpyxl`,
`zip`, and Chrome for the PDF) and committed, so the tests don't need those tools.

## End-to-end tests

`test/e2e/run.mjs` installs the packaged extension into a throwaway VS Code profile and
uses it as a person would: clicks a zip, opens a file inside it, browses the Files view into
a zip inside a zip, extracts, opens a CSV as a table, a workbook and a PDF, peeks as hex, and
expands a folder it can't read. VS Code runs headless. Linux only, with `code` on your
`PATH` (or set `VSCODE_CLI` and `VSCODE_BIN`):

```bash
npm run test:e2e
E2E_SHOTS=images npm run test:e2e                    # retakes the dark README screenshots
E2E_THEME=light E2E_SHOTS=images npm run test:e2e    # and the light ones
```

Screenshots of failing steps land in the temporary folder it prints.

## Layout

| Path | |
| --- | --- |
| `src/core/archive/` | Zip, tar and gzip readers, reading only the bytes they need |
| `src/core/archiveUri.ts`, `extract.ts` | The `archive:` address format; where extracted entries may land |
| `src/core/csv.ts`, `csvParse.ts`, `decode.ts`, `xlsx.ts` | CSV/TSV and Excel readers |
| `src/core/hex.ts`, `lru.ts` | The hex dump and type guess; a small cache |
| `src/archives.ts` | Opening archives once, and the read-only `archive:` file system |
| `src/files/` | The Files view and its commands |
| `src/extract.ts` | Extraction with progress, overwrite prompts and a report |
| `src/editors/`, `webview/` | The archive, table and PDF viewers, and Peek as Hex |
| `src/extension.ts` | Wiring it together |

`src/core` has no VS Code dependency and is what the unit tests load.

## Pull requests

- Keep each PR to one change, and say why in the description.
- Run `npm run typecheck` and `npm test`.
- For UI changes, include screenshots in light and dark themes.

Maintainers: see [RELEASING.md](RELEASING.md) for how releases are published.

By contributing you agree that your contribution is licensed under the MIT license.
