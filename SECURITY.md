# Security policy

Filebay opens files you didn't write: archives downloaded from anywhere, CSV and Excel
files, PDFs. It lists and reads archives, extracts them, shows tables and PDFs in webviews,
and can create, rename and delete files on your disk when you ask. Bugs that let file
content run script in a webview, make extraction write outside the folder you chose,
change or delete a file you didn't act on, or send anything off your machine are taken
seriously.

## Reporting

Please report vulnerabilities privately through
[GitHub security advisories](https://github.com/heyliamme/filebay/security/advisories/new),
not public issues. Include steps to reproduce and, if you can, the file that triggers it.
You should hear back within a week.

## Scope

In scope: script execution or HTML injection from file names or file content (archive entry
names, CSV cells, workbook strings, PDF content), extraction writing outside the target
folder (`..`, absolute paths, links), writes through the read-only `archive:` file system,
file operations acting on the wrong file, denial of service from a small crafted file
(a decompression bomb that gets past the size limits), and anything that sends file
content anywhere.
