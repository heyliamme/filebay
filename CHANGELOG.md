# Changelog

## 0.1.1

- **Go to Path…** (was Go to Folder…) takes a path to a file as well as a folder: type or paste it, with or without quotes, as `~/…` or a `file://` link. Files show in the completion list next to folders, and picking one opens it and selects it in the Files view. <kbd>Ctrl</kbd>+<kbd>L</kbd> opens it when the Files view has focus.
- A path outside every folder the Files view shows offers to pin its folder.

## 0.1.0

First release.

- **Files view** in the Explorer: browse your home folder, drives, workspace folders and pinned folders without changing the workspace. New file, new folder, rename, move to trash, compare, copy path, open in terminal, reveal in the OS file manager.
- **Archives as folders**: `.zip` (and `.jar`, `.war`, `.apk`, `.aab`, `.ipa`, `.vsix`, `.epub`, `.nupkg`, `.whl`…), `.tar`, `.tar.gz`/`.tgz` and `.gz` expand in the tree, archives inside archives too. Files inside open in the normal editor, read-only.
- **Archive viewer**: clicking an archive anywhere in VS Code lists what's inside instead of "binary file not displayed". Extract all, a folder or a file; open the archive as a workspace folder.
- **Table viewer** for `.csv`/`.tsv` (Open as Table) and `.xlsx`/`.xlsm` (by default): sort, filter, resize columns, copy cells.
- **PDF viewer**: zoom, fit width or page, outline, find, text selection.
- **Peek as Hex** for any file.
