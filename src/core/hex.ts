/** A classic hex dump: offset, 16 bytes in hex, then the printable ASCII. */
export function hexDump(bytes: Uint8Array, offset = 0): string {
  const lines: string[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const row = bytes.subarray(i, i + 16);
    let hex = '';
    let ascii = '';
    for (let k = 0; k < 16; k++) {
      if (k === 8) hex += ' ';
      if (k < row.length) {
        hex += row[k].toString(16).padStart(2, '0') + ' ';
        ascii += row[k] >= 0x20 && row[k] < 0x7f ? String.fromCharCode(row[k]) : '.';
      } else hex += '   ';
    }
    lines.push(`${(offset + i).toString(16).padStart(8, '0')}  ${hex} |${ascii}|`);
  }
  return lines.join('\n');
}

const SIGNATURES: [number[], string][] = [
  [[0x50, 0x4b, 0x03, 0x04], 'Zip archive (also .docx, .xlsx, .jar, .apk…)'],
  [[0x1f, 0x8b], 'gzip'],
  [[0x25, 0x50, 0x44, 0x46], 'PDF document'],
  [[0x89, 0x50, 0x4e, 0x47], 'PNG image'],
  [[0xff, 0xd8, 0xff], 'JPEG image'],
  [[0x47, 0x49, 0x46, 0x38], 'GIF image'],
  [[0x7f, 0x45, 0x4c, 0x46], 'ELF executable'],
  [[0x4d, 0x5a], 'Windows executable'],
  [[0xcf, 0xfa, 0xed, 0xfe], 'Mach-O executable'],
  [[0xca, 0xfe, 0xba, 0xbe], 'Java class or Mach-O universal binary'],
  [[0x53, 0x51, 0x4c, 0x69, 0x74, 0x65], 'SQLite database'],
  [[0x37, 0x7a, 0xbc, 0xaf], '7-Zip archive'],
  [[0x52, 0x61, 0x72, 0x21], 'RAR archive'],
  [[0x42, 0x5a, 0x68], 'bzip2'],
  [[0xfd, 0x37, 0x7a, 0x58, 0x5a], 'xz'],
  [[0x28, 0xb5, 0x2f, 0xfd], 'Zstandard'],
  [[0x00, 0x61, 0x73, 0x6d], 'WebAssembly module'],
  [[0x4f, 0x67, 0x67, 0x53], 'Ogg media'],
  [[0x49, 0x44, 0x33], 'MP3 audio'],
  [[0x1a, 0x45, 0xdf, 0xa3], 'Matroska / WebM video'],
  [[0x50, 0x41, 0x52, 0x31], 'Parquet file'],
];

/** A best guess at the file type from its first bytes. */
export function sniffType(head: Uint8Array): string {
  for (const [sig, name] of SIGNATURES) if (sig.every((b, i) => head[i] === b)) return name;
  if (head.length >= 12 && String.fromCharCode(...head.subarray(4, 8)) === 'ftyp') return 'MP4 / QuickTime media';
  if (head.length >= 12 && String.fromCharCode(...head.subarray(0, 4)) === 'RIFF') return `RIFF (${String.fromCharCode(...head.subarray(8, 12)).trim()})`;
  if (head.length >= 262 && String.fromCharCode(...head.subarray(257, 262)) === 'ustar') return 'tar archive';
  let text = 0;
  for (const b of head) if (b === 9 || b === 10 || b === 13 || (b >= 0x20 && b < 0x7f) || b >= 0x80) text++;
  return head.length && text / head.length > 0.95 ? 'Text' : 'Binary data';
}
