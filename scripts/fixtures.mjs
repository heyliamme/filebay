// Writes the archive fixtures in test/fixtures. Needs python3, zip and tar. The output is
// committed, so the tests don't need these tools; run this again only to change them.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'test', 'fixtures');
mkdirSync(out, { recursive: true });

const py = String.raw`
import io, os, sys, zipfile, gzip, tarfile, time
out = sys.argv[1]
T = (2024, 5, 17, 10, 30, 0)
def zi(name, method=zipfile.ZIP_DEFLATED):
    i = zipfile.ZipInfo(name, T); i.compress_type = method; i.external_attr = 0o644 << 16; return i

# Basic: stored + deflated + an explicit folder + a nested folder with no entry of its own.
with zipfile.ZipFile(os.path.join(out, 'basic.zip'), 'w') as z:
    z.writestr(zi('readme.txt', zipfile.ZIP_STORED), 'hello from the zip\n')
    d = zi('docs/'); d.external_attr = (0o40755 << 16) | 0x10; z.writestr(d, '')
    z.writestr(zi('docs/guide.md'), '# Guide\n' + 'line\n' * 200)
    z.writestr(zi('src/app/main.ts'), 'export const x = 1;\n')
    z.writestr(zi('src/app/util.ts'), 'export const y = 2;\n')
    z.writestr(zi('file10.txt'), '10'); z.writestr(zi('file2.txt'), '2')
    z.comment = b'a zip comment that pads the end'

with zipfile.ZipFile(os.path.join(out, 'zip64.zip'), 'w', allowZip64=True) as z:
    with z.open(zi('big.bin'), 'w', force_zip64=True) as f: f.write(b'z64' * 1000)

# A name without the UTF-8 flag, in code page 437 (0x81 = u-umlaut), and one UTF-8 name.
buf = io.BytesIO()
with zipfile.ZipFile(buf, 'w') as z:
    z.writestr(zi('PLACEHOLDER1.txt'), 'cp437')
    z.writestr(zi('tiếng việt.txt'), 'utf8')
data = buf.getvalue().replace(b'PLACEHOLDER1', b'gr\x81n........')
open(os.path.join(out, 'names.zip'), 'wb').write(data)

# A zip inside a zip.
inner = io.BytesIO()
with zipfile.ZipFile(inner, 'w') as z: z.writestr(zi('deep/inner.txt'), 'from the inner zip\n')
with zipfile.ZipFile(os.path.join(out, 'nested.zip'), 'w') as z:
    z.writestr(zi('outer.txt'), 'outer\n'); z.writestr(zi('lib/inner.zip', zipfile.ZIP_STORED), inner.getvalue())

# Paths that would escape on extraction, and backslash separators.
with zipfile.ZipFile(os.path.join(out, 'evil.zip'), 'w') as z:
    z.writestr(zi('ok.txt'), 'ok'); z.writestr(zi('../escape.txt'), 'bad'); z.writestr(zi('a/../../up.txt'), 'bad')
    z.writestr(zi('win\\style\\path.txt'), 'backslash')

# Data descriptor (streamed write to an unseekable file sets bit 3).
class NoSeek(io.RawIOBase):
    def __init__(s, f): s.f = f
    def writable(s): return True
    def write(s, b): return s.f.write(b)
with open(os.path.join(out, 'stream.zip'), 'wb') as raw:
    with zipfile.ZipFile(NoSeek(raw), 'w') as z:
        with z.open(zi('streamed.txt'), 'w') as f: f.write(b'streamed content\n' * 50)

# Prepended junk (self-extracting style).
open(os.path.join(out, 'sfx.zip'), 'wb').write(b'MZ' + b'\0' * 1000 + open(os.path.join(out, 'basic.zip'), 'rb').read())

# Tar family.
def ti(name, data):
    t = tarfile.TarInfo(name); t.size = len(data); t.mtime = 1715941800; t.mode = 0o644; return t, io.BytesIO(data)
def tar(path, mode, fmt):
    with tarfile.open(path, mode, format=fmt) as t:
        t.addfile(*ti('top.txt', b'top level\n'))
        d = tarfile.TarInfo('dir'); d.type = tarfile.DIRTYPE; d.mtime = 1715941800; t.addfile(d)
        t.addfile(*ti('dir/a.txt', b'A' * 1500))
        t.addfile(*ti('implicit/only/child.txt', b'child\n'))
        t.addfile(*ti('long/' + 'n' * 120 + '.txt', b'long name\n'))
        t.addfile(*ti('unicode-é.txt', b'pax\n'))
        l = tarfile.TarInfo('link-to-top'); l.type = tarfile.SYMTYPE; l.linkname = 'top.txt'; t.addfile(l)
tar(os.path.join(out, 'ustar-gnu.tar'), 'w', tarfile.GNU_FORMAT)
tar(os.path.join(out, 'pax.tar'), 'w', tarfile.PAX_FORMAT)
tar(os.path.join(out, 'pax.tar.gz'), 'w:gz', tarfile.PAX_FORMAT)
tar(os.path.join(out, 'renamed.gz'), 'w:gz', tarfile.PAX_FORMAT)
with open(os.path.join(out, 'renamed-on-disk.gz'), 'wb') as f:
    with gzip.GzipFile(filename='notes.txt', mode='wb', fileobj=f, mtime=1715941800) as g: g.write(b'plain gzip\n' * 10)
open(os.path.join(out, 'noname.log.gz'), 'wb').write(gzip.compress(b'nameless\n', mtime=0))
open(os.path.join(out, 'truncated.zip'), 'wb').write(open(os.path.join(out, 'basic.zip'), 'rb').read()[:300])
import datetime
try:
    import openpyxl
    wb = openpyxl.Workbook(); ws = wb.active; ws.title = 'People'
    ws.append(['Name', 'Born', 'Score', 'Active'])
    ws.append(['Ana', datetime.date(1990, 3, 1), 9.5, True])
    ws.append(['Bé & <Co>', datetime.datetime(2024, 5, 17, 10, 30), 7, False])
    ws['A5'] = 'after a gap'; ws['C5'] = 3
    ws2 = wb.create_sheet('Second'); ws2['B2'] = 'only B2'
    ws3 = wb.create_sheet('Hidden'); ws3['A1'] = 'secret'; ws3.sheet_state = 'hidden'
    wb.save(os.path.join(out, 'book.xlsx'))
    wb = openpyxl.Workbook(); wb.epoch = openpyxl.utils.datetime.CALENDAR_MAC_1904; wb.active['A1'] = datetime.date(2000, 1, 1)
    wb.save(os.path.join(out, 'book1904.xlsx'))
except ImportError:
    print('openpyxl not installed: skipping the xlsx fixtures')
open(os.path.join(out, 'people.csv'), 'wb').write(b'\xef\xbb\xbfid,name,note\r\n1,Ana,"multi\r\nline"\r\n2,"Bo, Jr",plain\r\n')
open(os.path.join(out, 'semi.csv'), 'wb').write('city;price\nHà Nội;1,5\nHuế;2,25\n'.encode('utf-8'))
open(os.path.join(out, 'utf16.tsv'), 'wb').write('\ufeffname\tcity\nAna\tHu\u1ebf\n'.encode('utf-16-le'))
open(os.path.join(out, 'latin1.csv'), 'wb').write('name,city\nJosé,Málaga\n'.encode('cp1252'))
import bz2; open(os.path.join(out, 'data.tar.bz2'), 'wb').write(bz2.compress(b'x' * 100))
`;
const tmp = mkdtempSync(path.join(tmpdir(), 'filebay-fx-'));
try {
  writeFileSync(path.join(tmp, 'make.py'), py);
  execFileSync('python3', ['-P', path.join(tmp, 'make.py'), out], { stdio: 'inherit' });
  // Encrypted (ZipCrypto) needs the zip tool.
  writeFileSync(path.join(tmp, 'secret.txt'), 'secret\n');
  rmSync(path.join(out, 'encrypted.zip'), { force: true });
  execFileSync('zip', ['-q', '-P', 'pw', '-X', path.join(out, 'encrypted.zip'), 'secret.txt'], { cwd: tmp });
  // A two-page PDF with headings (for the outline), printed by headless Chrome when it's there.
  const chrome = ['google-chrome', 'chromium', 'chromium-browser'].find((c) => {
    try {
      execFileSync('which', [c], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  });
  if (chrome) {
    const html = path.join(tmp, 'doc.html');
    writeFileSync(
      html,
      '<html><body style="font:16px sans-serif"><h1>Quarterly report</h1><p>Revenue grew in every region. The searchable word is <b>pineapple</b>.</p>' +
        '<h2 style="break-before:page">Appendix</h2><p>Second page text.</p></body></html>',
    );
    execFileSync(chrome, ['--headless=new', '--disable-gpu', '--no-pdf-header-footer', '--generate-pdf-document-outline', `--print-to-pdf=${path.join(out, 'doc.pdf')}`, `file://${html}`], { stdio: 'ignore' });
  } else console.log('Chrome not found: skipping doc.pdf');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log('fixtures written to', out);
