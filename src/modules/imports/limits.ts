/** LF-033 laboratory limits (SECURITY proposal, authorized only for this increment; not a production decision). */
export const LIMITS = {
  fileBytes: 5 * 1024 * 1024,
  rows: 5000,
  columns: 50,
  cellChars: 10_000,
  expandedBytes: 25 * 1024 * 1024,
  sampleRows: 20,
  openBatchesPerPerson: 5,
  retentionHours: 24,
} as const;

export type ImportErrorCode =
  | "FILE_TOO_LARGE" | "UNSUPPORTED_FORMAT" | "INVALID_ENCODING" | "MALFORMED_FILE" | "MACROS_NOT_ALLOWED"
  | "EXTERNAL_LINKS_NOT_ALLOWED" | "TOO_MANY_ROWS" | "TOO_MANY_COLUMNS" | "CELL_TOO_LONG" | "EXPANSION_LIMIT" | "EMPTY_FILE";

/** A rejected file. The code is public; nothing from the file content is ever placed in the error. */
export class ImportFileError extends Error {
  constructor(public code: ImportErrorCode) { super(code); }
}

export interface ParsedRow { rowNumber: number; cells: string[]; extraCells: boolean }
export interface ParsedTable { kind: "csv" | "xlsx"; headers: string[]; rows: ParsedRow[] }
