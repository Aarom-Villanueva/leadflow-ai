import { parse as parseCsv } from "csv-parse/sync";
import { crc32 } from "node:zlib";
import { Inflate } from "fflate";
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
/** VBA projects and signatures, Excel 4.0 macro sheets, ActiveX and every macro-enabled main part. */
const MACRO_TYPE = /vbaProject|vbaData|macroEnabled|macrosheet|activeX/i;
const MACRO_RELATION = /\/(vbaProject|vbaProjectSignature|wordVbaData|xlMacrosheet|xlIntlMacrosheet|macrosheet|intlMacrosheet|activeXControlBinary|control)$/i;

const ZIP_ENTRIES = 1000, INFLATE_SLICE = 1024;
interface ZipEntry { name: string; method: number; crc: number; compressed: number; size: number; data: number }

/**
 * Validates the whole container before anything is accepted (contract v2): a single end record at the end of the file (no ZIP64, no multi
 * volume), a central directory inside the file and contiguous with it, a coherent entry count, and for every entry a valid central header,
 * a safe UTF-8 name that is not repeated (case-insensitively, as OPC part names), no encryption, stored or DEFLATE, a local header at the
 * stated offset with the same name and method, data inside the file and no overlap between entries.
 */
function centralDirectory(bytes: Uint8Array): Map<string, ZipEntry> {
  const bad = () => new ImportFileError("MALFORMED_FILE");
  if (bytes.byteLength < 22) throw bad();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true), u32 = (at: number) => view.getUint32(at, true);
  let eocd = -1;
  for (let at = bytes.byteLength - 22; at >= Math.max(0, bytes.byteLength - 22 - 0xffff); at--) {
    if (u32(at) === 0x06054b50 && at + 22 + u16(at + 20) === bytes.byteLength) { eocd = at; break; }
  }
  if (eocd < 0) throw bad();
  const here = u16(eocd + 8), total = u16(eocd + 10), cdSize = u32(eocd + 12), cdOffset = u32(eocd + 16);
  if (u16(eocd + 4) !== 0 || u16(eocd + 6) !== 0 || here !== total || total === 0 || total > ZIP_ENTRIES) throw bad();
  if (cdOffset + cdSize !== eocd || (eocd >= 20 && u32(eocd - 20) === 0x07064b50)) throw bad(); // contiguous directory; no ZIP64 locator
  const names = new TextDecoder("utf-8", { fatal: true }), entries = new Map<string, ZipEntry>(), keys = new Set<string>(), ranges: [number, number][] = [];
  let at = cdOffset;
  for (let i = 0; i < total; i++) {
    if (at + 46 > eocd || u32(at) !== 0x02014b50) throw bad();
    const flags = u16(at + 8), method = u16(at + 10), crc = u32(at + 16), compressed = u32(at + 20), size = u32(at + 24);
    const n = u16(at + 28), m = u16(at + 30), k = u16(at + 32), local = u32(at + 42);
    if (n === 0 || at + 46 + n + m + k > eocd || u16(at + 34) !== 0) throw bad();
    if (flags & 0x41 || (method !== 0 && method !== 8) || compressed === 0xffffffff || size === 0xffffffff || local === 0xffffffff) throw bad();
    let name: string; try { name = names.decode(bytes.subarray(at + 46, at + 46 + n)); } catch { throw bad(); }
    if (name.startsWith("/") || name.includes("\\") || name.split("/").includes("..") || name.includes("\0") || keys.has(name.toLowerCase())) throw bad();
    if (local + 30 > cdOffset || u32(local) !== 0x04034b50 || u16(local + 8) !== method || u16(local + 6) & 0x41 || u16(local + 26) !== n) throw bad();
    for (let j = 0; j < n; j++) if (bytes[local + 30 + j] !== bytes[at + 46 + j]) throw bad();
    const data = local + 30 + n + u16(local + 28);
    if (data + compressed > cdOffset || (method === 0 && compressed !== size)) throw bad();
    ranges.push([local, data + compressed]); keys.add(name.toLowerCase());
    entries.set(name, { name, method, crc, compressed, size, data });
    at += 46 + n + m + k;
  }
  if (at !== eocd) throw bad();
  ranges.sort((x, y) => x[0] - y[0]);
  for (let i = 1; i < ranges.length; i++) if (ranges[i][0] < ranges[i - 1][1]) throw bad();
  return entries;
}

/**
 * Reads only the parts needed. Declared sizes may reject early but never accept: compressed data is fed to the inflater in 1 KiB slices, so
 * no output block exceeds ~1 MiB (DEFLATE's maximum ratio is ~1032:1), and decompression stops as soon as the real bytes exceed the declared
 * size of the part or the 25 MiB budget. Size and CRC-32 must then match the central directory.
 */
function readParts(bytes: Uint8Array) {
  const entries = centralDirectory(bytes);
  for (const name of entries.keys()) {
    if (/(^|\/)vbaProject(Signature)?\.bin$/i.test(name) || /^xl\/(macrosheets|intl-macrosheets)\//i.test(name)) throw new ImportFileError("MACROS_NOT_ALLOWED");
    if (/^xl\/externalLinks\//i.test(name)) throw new ImportFileError("EXTERNAL_LINKS_NOT_ALLOWED");
  }
  let left = LIMITS.expandedBytes;
  const read = (entry: ZipEntry) => {
    if (entry.size > left) throw new ImportFileError("EXPANSION_LIMIT");
    const chunks: Uint8Array[] = []; let produced = 0, crc = 0, over = false;
    const take = (chunk: Uint8Array) => {
      if (over) return;
      produced += chunk.byteLength;
      if (produced > entry.size || produced > left) { over = true; return; }
      chunks.push(chunk); crc = crc32(chunk, crc);
    };
    const source = bytes.subarray(entry.data, entry.data + entry.compressed);
    if (entry.method === 0) take(source);
    else {
      const inflate = new Inflate(chunk => take(chunk));
      try { for (let i = 0; i < source.byteLength && !over; i += INFLATE_SLICE) inflate.push(source.subarray(i, i + INFLATE_SLICE), i + INFLATE_SLICE >= source.byteLength); }
      catch { throw new ImportFileError("MALFORMED_FILE"); }
      if (source.byteLength === 0 && entry.size !== 0) throw new ImportFileError("MALFORMED_FILE");
    }
    if (over) throw new ImportFileError(produced > left && entry.size <= left && produced <= entry.size ? "EXPANSION_LIMIT" : "MALFORMED_FILE");
    if (produced !== entry.size || (crc >>> 0) !== entry.crc) throw new ImportFileError("MALFORMED_FILE");
    left -= produced;
    const all = new Uint8Array(produced); let at = 0; for (const chunk of chunks) { all.set(chunk, at); at += chunk.byteLength; }
    return all;
  };
  const cache = new Map<string, string>();
  return (name: string) => {
    if (cache.has(name)) return cache.get(name);
    const entry = entries.get(name); if (!entry) return undefined;
    const text = decodeUtf8(read(entry)); cache.set(name, text); return text;
  };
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
  // Macro projects are refused by what the package declares, whatever the part is called (contract v2): content types and relationships.
  walk(types, { open: (name, a) => {
    if ((name === "Default" || name === "Override") && MACRO_TYPE.test(a.ContentType ?? "")) throw new ImportFileError("MACROS_NOT_ALLOWED");
    if (name === "Override" && a.PartName === "/xl/workbook.xml") main = a.ContentType;
  } });
  const rootRels = text("_rels/.rels");
  if (rootRels) walk(rootRels, { open: (name, a) => { if (name === "Relationship" && MACRO_RELATION.test(a.Type ?? "")) throw new ImportFileError("MACROS_NOT_ALLOWED"); } });
  if (main !== MAIN_TYPE) throw new ImportFileError("UNSUPPORTED_FORMAT");
  const targets = new Map<string, string>();
  walk(rels, { open: (name, a) => {
    if (name !== "Relationship") return;
    if (MACRO_RELATION.test(a.Type ?? "")) throw new ImportFileError("MACROS_NOT_ALLOWED");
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
