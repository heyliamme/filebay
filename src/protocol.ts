// Messages between the extension and its viewers. Types only: shared by both bundles.

export interface ListingEntry {
  name: string;
  path: string;
  isDir: boolean;
  isArchive: boolean;
  size: number;
  packed: number;
  mtime: number;
  note?: 'encrypted' | 'link';
}

export type ToArchiveView =
  | { type: 'listing'; name: string; kind: string; dir: string; entries: ListingEntry[]; files: number; totalSize: number; totalPacked: number; archiveSize: number }
  | { type: 'error'; title: string; message: string };

export type FromArchiveView =
  | { type: 'ready' }
  | { type: 'cd'; dir: string }
  | { type: 'open'; path: string; side?: boolean }
  | { type: 'extract'; path?: string }
  | { type: 'reveal' }
  | { type: 'mount' }
  | { type: 'reopenText' };

export interface TableSheet {
  name: string;
  columns: string[];
  rows: (string | number | null)[][];
}

export type ToTableView =
  | { type: 'table'; name: string; sheets: TableSheet[]; info: string[]; warnings: string[]; header?: boolean; canToggleHeader: boolean }
  | { type: 'confirmLarge'; size: number; limit: number }
  | { type: 'error'; title: string; message: string };

export type FromTableView = { type: 'ready' } | { type: 'loadAnyway' } | { type: 'header'; header: boolean } | { type: 'openText' } | { type: 'copy'; text: string };

export type ToPdfView =
  | { type: 'pdf'; name: string; data: Uint8Array; worker: string }
  | { type: 'confirmLarge'; size: number; limit: number }
  | { type: 'error'; title: string; message: string };

export type FromPdfView = { type: 'ready' } | { type: 'loadAnyway' } | { type: 'openExternal' } | { type: 'error'; message: string };
