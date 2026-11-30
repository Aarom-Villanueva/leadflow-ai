import { parse as parseCsv } from "csv-parse/sync";
import { Unzip, UnzipInflate, UnzipPassThrough, type UnzipFile } from "fflate";
import { SaxesParser } from "saxes";
import { ImportFileError, LIMITS, type ParsedRow, type ParsedTable } from "./limits";

/**
 * LF-033 file analysis. Type comes from the signature and must agree with the extension. Limits are enforced while reading, before large
 * structures exist; formulas are never evaluated, there are no DTDs, entities or network requests, and nothing from the file reaches a log.
 */
export function parseImportFile(bytes: Uint8Array, fileName: string): ParsedTable {
  if (bytes.byteLength > LIMITS.fileBytes) throw new ImportFileError("FILE_TOO_LARGE");
  if (bytes.byteLength === 0) throw new ImportFileError("EMPTY_FILE");
  const extension = /\.([A-Za-z0-9]{1,8})$/.exec(fileName)?.[1]?.toLowerCase();
  const zip = bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  if (zip && extension === "xlsx") return parseXlsx(bytes);
  if (!zip && extension === "csv") return parseCsvFile(bytes);
  if (zip && extension === "xlsm") throw new ImportFileError("MACROS_NOT_ALLOWED");
  throw new ImportFileError("UNSUPPORTED_FORMAT");
}

function checkCell(value: string) { if (value.length > LIMITS.cellChars) throw new ImportFileError("CELL_TOO_LONG"); return value; }
function headerNames(all: string[]) {
  let width = all.length; while (width > 0 && all[width - 1].trim() === "") width--;
  const cells = all.slice(0, width);
  if (cells.length > LIMITS.columns) throw new ImportFileError("TOO_MANY_COLUMNS");
  return cells.map((cell, index) => checkCell(cell).trim() || `Columna ${index + 1}`);
}
function table(kind: ParsedTable["kind"], raw: { rowNumber: number; cells: string[] }[]): ParsedTable {
  const [header, ...data] = raw;
  if (!header || header.cells.every(cell => cell.trim() === "")) throw new ImportFileError("EMPTY_FILE");
  const headers = headerNames(header.cells);
  if (data.length > LIMITS.rows) throw new ImportFileError("TOO_MANY_ROWS");
  const rows: ParsedRow[] = data.map(({ rowNumber, cells }) => {
    let width = cells.length; while (width > 0 && cells[width - 1] === "") width--;
    if (width > LIMITS.columns) throw new ImportFileError("TOO_MANY_COLUMNS");
    return { rowNumber, extraCells: width > headers.length, cells: Array.from({ length: headers.length }, (_, i) => cells[i] ?? "") };
  });
  return { kind, headers, rows };
}

// ---------------------------------------------------------------- CSV
function decodeUtf8(bytes: Uint8Array) {
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes); }
  catch { throw new ImportFileError("INVALID_ENCODING"); }
}
/** Delimiter of the header line among comma, semicolon and tab, counted outside quotes. */
function detectDelimiter(text: string) {
  const counts = { ",": 0, ";": 0, "\t": 0 }; let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === "\n" || char === "\r")) break;
    else if (!quoted && char in counts) counts[char as keyof typeof counts]++;
  }
  const [best, count] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return count > 0 ? best : ",";
}
function parseCsvFile(bytes: Uint8Array): ParsedTable {
  if (bytes.includes(0)) throw new ImportFileError("UNSUPPORTED_FORMAT");
  const text = decodeUtf8(bytes); // TextDecoder drops a leading BOM
  let records: string[][];
  try {
    records = parseCsv(text, {
      delimiter: detectDelimiter(text), bom: true, relax_quotes: false, relax_column_count: true, skip_empty_lines: false,
      // Header + the row limit + one more: enough to reject an oversized file without reading the rest of it.
      to: LIMITS.rows + 2, max_record_size: LIMITS.columns * LIMITS.cellChars + LIMITS.columns,
    }) as string[][];
  } catch (error) {
    if (error && typeof error === "object" && (error as { code?: string }).code === "CSV_MAX_RECORD_SIZE") throw new ImportFileError("CELL_TOO_LONG");
    throw new ImportFileError("MALFORMED_FILE");
  }
  for (const record of records) record.forEach(checkCell);
  return table("csv", records.map((cells, index) => ({ rowNumber: index + 1, cells: cells.length === 1 && cells[0] === "" ? [] : cells })));
}

// ---------------------------------------------------------------- XLSX
const MAIN_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml";
const local = (name: string) => name.slice(name.indexOf(":") + 1);

/** Reads only the parts needed, counting real decompressed bytes (not the declared sizes) against the expansion limit. */
function readParts(bytes: Uint8Array) {
  const parts = new Map<string, Uint8Array[]>(), done = new Set<string>();
  let expanded = 0, failure: ImportFileError | undefined;
  const unzip = new Unzip();
  unzip.register(UnzipInflate); unzip.register(UnzipPassThrough);
  unzip.onfile = (file: UnzipFile) => {
    const name = file.name;
    if (failure) return;
    if (name.startsWith("/") || name.includes("\\") || name.split("/").includes("..") || name.includes("\0")) { failure = new ImportFileError("MALFORMED_FILE"); return; }
    // Macro projects are refused wherever they are; other binary parts (printer settings) are ordinary and are never read.
    if (/(^|\/)vbaProject(Signature)?\.bin$/i.test(name)) { failure = new ImportFileError("MACROS_NOT_ALLOWED"); return; }
    if (/^xl\/externalLinks\//i.test(name)) { failure = new ImportFileError("EXTERNAL_LINKS_NOT_ALLOWED"); return; }
    const wanted = name === "[Content_Types].xml" || name === "xl/workbook.xml" || name === "xl/_rels/workbook.xml.rels" || name === "xl/sharedStrings.xml" || /^xl\/worksheets\/[^/]+\.xml$/.test(name);
    if (!wanted) return;
    if (parts.size > 64) { failure = new ImportFileError("MALFORMED_FILE"); return; }
    const chunks: Uint8Array[] = []; parts.set(name, chunks);
    file.ondata = (error, chunk, final) => {
      if (failure) return;
      if (error) { failure = new ImportFileError("MALFORMED_FILE"); return; }
      expanded += chunk.byteLength;
      if (expanded > LIMITS.expandedBytes) { failure = new ImportFileError("EXPANSION_LIMIT"); file.terminate(); return; }
      chunks.push(chunk); if (final) done.add(name);
    };
    try { file.start(); } catch { failure = new ImportFileError("MALFORMED_FILE"); }
  };
  try { unzip.push(bytes, true); } catch { if (!failure) failure = new ImportFileError("MALFORMED_FILE"); }
  if (failure) throw failure;
  const text = (name: string) => {
    if (!parts.has(name)) return undefined;
    if (!done.has(name)) throw new ImportFileError("MALFORMED_FILE"); // truncated archive
    const chunks = parts.get(name)!, all = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0)); let at = 0;
    for (const chunk of chunks) { all.set(chunk, at); at += chunk.byteLength; }
    return decodeUtf8(all);
  };
  return text;
}

/** Streaming XML walk without DTDs or entities: any DOCTYPE is refused. */
function walk(xml: string, handlers: { open?: (name: string, attributes: Record<string, string>) => void; close?: (name: string) => void; text?: (value: string) => void }) {
  const parser = new SaxesParser({ xmlns: false, position: false });
  parser.on("doctype", () => { throw new ImportFileError("MALFORMED_FILE"); });
  parser.on("error", () => { throw new ImportFileError("MALFORMED_FILE"); });
  if (handlers.open) parser.on("opentag", tag => handlers.open!(local(tag.name), tag.attributes as Record<string, string>));
  if (handlers.close) parser.on("closetag", tag => handlers.close!(local(tag.name)));
  if (handlers.text) { parser.on("text", handlers.text); parser.on("cdata", handlers.text); }
  try { parser.write(xml).close(); }
  catch (error) { throw error instanceof ImportFileError ? error : new ImportFileError("MALFORMED_FILE"); }
}

function columnIndex(reference: string | undefined, fallback: number) {
  const letters = reference ? /^([A-Z]{1,3})\d+$/.exec(reference)?.[1] : undefined;
  if (!letters) return fallback;
  let index = 0; for (const letter of letters) index = index * 26 + letter.charCodeAt(0) - 64;
  return index - 1;
}

function parseXlsx(bytes: Uint8Array): ParsedTable {
  const text = readParts(bytes);
  const types = text("[Content_Types].xml"), workbook = text("xl/workbook.xml"), rels = text("xl/_rels/workbook.xml.rels");
  if (!types || !workbook || !rels) throw new ImportFileError("MALFORMED_FILE");
  let main: string | undefined;
  walk(types, { open: (name, a) => { if (name === "Override" && a.PartName === "/xl/workbook.xml") main = a.ContentType; } });
  if (main && /macroEnabled/i.test(main)) throw new ImportFileError("MACROS_NOT_ALLOWED");
  if (main !== MAIN_TYPE) throw new ImportFileError("UNSUPPORTED_FORMAT");
  const targets = new Map<string, string>();
  walk(rels, { open: (name, a) => {
    if (name !== "Relationship") return;
    if (/\/externalLink$/.test(a.Type ?? "") || a.TargetMode === "External" && !/\/hyperlink$/.test(a.Type ?? "")) throw new ImportFileError("EXTERNAL_LINKS_NOT_ALLOWED");
    if (a.Id && a.Target) targets.set(a.Id, a.Target);
  } });
  let firstSheet: string | undefined;
  walk(workbook, { open: (name, a) => { if (name === "sheet" && firstSheet === undefined) firstSheet = a["r:id"] ?? Object.entries(a).find(([k]) => k.endsWith(":id"))?.[1]; } });
  const target = firstSheet && targets.get(firstSheet);
  if (!target) throw new ImportFileError("MALFORMED_FILE");
  const path = (target.startsWith("/") ? target.slice(1) : "xl/" + target).replace(/^\.\//, "");
  if (!/^xl\/worksheets\/[^/]+\.xml$/.test(path)) throw new ImportFileError("MALFORMED_FILE");
  const sheet = text(path);
  if (!sheet) throw new ImportFileError("MALFORMED_FILE");

  const shared: string[] = []; const sharedXml = text("xl/sharedStrings.xml");
  if (sharedXml) {
    let current: string | null = null, inText = false, phonetic = 0;
    walk(sharedXml, {
      open: name => { if (name === "si") current = ""; else if (name === "rPh") phonetic++; else if (name === "t" && phonetic === 0) inText = true; },
      close: name => { if (name === "si") { shared.push(current ?? ""); current = null; if (shared.length > LIMITS.rows * LIMITS.columns + 1) throw new ImportFileError("TOO_MANY_ROWS"); } else if (name === "rPh") phonetic--; else if (name === "t") inText = false; },
      text: value => { if (inText && current !== null) { current += value; checkCell(current); } },
    });
  }

  const rows: { rowNumber: number; cells: string[] }[] = [];
  let row: string[] | null = null, rowNumber = 0, cellType = "", cellIndex = 0, value: string | null = null, inline = "", capture: "v" | "t" | null = null, nextColumn = 0;
  walk(sheet, {
    open: (name, a) => {
      if (name === "row") {
        const declared = a.r === undefined ? rowNumber + 1 : Number(a.r);
        if (!Number.isInteger(declared) || declared <= rowNumber || declared > 1048576) throw new ImportFileError("MALFORMED_FILE"); // rows must be unique and ordered
        rowNumber = declared; row = []; nextColumn = 0;
        if (rows.length > LIMITS.rows) throw new ImportFileError("TOO_MANY_ROWS");
      } else if (name === "c" && row) {
        cellType = a.t ?? "n"; cellIndex = columnIndex(a.r, nextColumn); nextColumn = cellIndex + 1; value = null; inline = "";
        if (cellIndex >= LIMITS.columns) throw new ImportFileError("TOO_MANY_COLUMNS");
      } else if (name === "v") capture = "v";
      else if (name === "t" && cellType === "inlineStr") capture = "t";
    },
    // Formulas (<f>) are never evaluated or kept: only a cached value, if any, is read as text.
    text: chunk => { if (capture === "v") value = (value ?? "") + chunk; else if (capture === "t") { inline += chunk; checkCell(inline); } },
    close: name => {
      if (name === "v" || name === "t") capture = null;
      else if (name === "c" && row) {
        let cell = "";
        if (cellType === "s") { const index = Number(value); if (!Number.isInteger(index) || index < 0 || index >= shared.length) throw new ImportFileError("MALFORMED_FILE"); cell = shared[index]; }
        else if (cellType === "inlineStr") cell = inline;
        else if (cellType === "b") cell = value === "1" ? "TRUE" : value === "0" ? "FALSE" : "";
        else if (cellType === "e") cell = "";
        else cell = value ?? "";
        row[cellIndex] = checkCell(cell);
      } else if (name === "row" && row) {
        rows.push({ rowNumber, cells: Array.from({ length: row.length }, (_, i) => row![i] ?? "") }); row = null;
      }
    },
  });
  return table("xlsx", rows);
}
