import { strToU8 } from "fflate";
import { describe, expect, test } from "vitest";
import { ImportFileError } from "../../../src/modules/imports/limits";
import { parseImportFile } from "../../../src/modules/imports/parse";
import { xlsx } from "./xlsx";
// Real parser (csv-parse, fflate, saxes) on real bytes: no doubles.
const utf8 = (text: string) => new TextEncoder().encode(text);
const code = (fn: () => unknown) => { try { fn(); } catch (error) { if (error instanceof ImportFileError) return error.code; throw error; } return "OK"; };

describe("CSV", () => {
  test("quotes, escaped quotes, delimiters inside quotes, line breaks inside cells, BOM and CRLF", () => {
    const t = parseImportFile(utf8('﻿Nombre,Correo,Notas\r\n"Ana, la jefa",ana@example.test,"dice ""hola"""\r\n"Luis",luis@example.test,"línea 1\nlínea 2"\r\n'), "lista.csv");
    expect(t.kind).toBe("csv"); expect(t.headers).toEqual(["Nombre", "Correo", "Notas"]);
    expect(t.rows).toEqual([
      { rowNumber: 2, cells: ["Ana, la jefa", "ana@example.test", 'dice "hola"'], extraCells: false },
      { rowNumber: 3, cells: ["Luis", "luis@example.test", "línea 1\nlínea 2"], extraCells: false },
    ]);
  });
  test("semicolon and tab delimiters are detected from the header, ignoring delimiters inside quotes", () => {
    expect(parseImportFile(utf8('"a,b";c\n1;2\n'), "x.csv").headers).toEqual(["a,b", "c"]);
    expect(parseImportFile(utf8("a\tb\n1\t2\n"), "x.csv").rows[0].cells).toEqual(["1", "2"]);
  });
  test("ragged rows: short rows are padded, long rows are marked, empty lines stay as empty rows", () => {
    const t = parseImportFile(utf8("a,b,c\n1\n1,2,3,4\n\n5,6,7\n"), "x.csv");
    expect(t.rows.map(r => [r.rowNumber, r.cells, r.extraCells])).toEqual([[2, ["1", "", ""], false], [3, ["1", "2", "3"], true], [4, ["", "", ""], false], [5, ["5", "6", "7"], false]]);
  });
  test("invalid encoding, binary content, broken quotes and empty files are refused", () => {
    expect(code(() => parseImportFile(new Uint8Array([0x4e, 0x6f, 0xff, 0xfe, 0x0a]), "x.csv"))).toBe("INVALID_ENCODING");
    expect(code(() => parseImportFile(utf8("a,b\n1,\u0000\n"), "x.csv"))).toBe("UNSUPPORTED_FORMAT");
    expect(code(() => parseImportFile(utf8('a,b\n"sin cerrar,2\n'), "x.csv"))).toBe("MALFORMED_FILE");
    expect(code(() => parseImportFile(new Uint8Array(), "x.csv"))).toBe("EMPTY_FILE");
    expect(code(() => parseImportFile(utf8(",,\n"), "x.csv"))).toBe("EMPTY_FILE");
  });
  test("limits: 5 000 rows pass, 5 001 fail; 50 columns pass, 51 fail; 10 000 characters pass, 10 001 fail; more than 5 MiB fails", () => {
    const rows = (n: number) => "Nombre\n" + Array.from({ length: n }, (_, i) => `P${i}`).join("\n") + "\n";
    expect(parseImportFile(utf8(rows(5000)), "x.csv").rows).toHaveLength(5000);
    expect(code(() => parseImportFile(utf8(rows(5001)), "x.csv"))).toBe("TOO_MANY_ROWS");
    const cols = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`).join(",") + "\n" + Array(n).fill("v").join(",") + "\n";
    expect(parseImportFile(utf8(cols(50)), "x.csv").headers).toHaveLength(50);
    expect(code(() => parseImportFile(utf8(cols(51)), "x.csv"))).toBe("TOO_MANY_COLUMNS");
    expect(code(() => parseImportFile(utf8("a,b\nx," + "y".repeat(10_001) + "\n"), "x.csv"))).toBe("CELL_TOO_LONG");
    expect(parseImportFile(utf8("a,b\nx," + "y".repeat(10_000) + "\n"), "x.csv").rows[0].cells[1]).toHaveLength(10_000);
    expect(code(() => parseImportFile(new Uint8Array(5 * 1024 * 1024 + 1).fill(0x61), "x.csv"))).toBe("FILE_TOO_LARGE");
  });
  test("type comes from the signature and must agree with the extension", () => {
    expect(code(() => parseImportFile(utf8("a,b\n1,2\n"), "x.xlsx"))).toBe("UNSUPPORTED_FORMAT");
    expect(code(() => parseImportFile(xlsx([["a"], ["b"]]), "x.csv"))).toBe("UNSUPPORTED_FORMAT");
    expect(code(() => parseImportFile(xlsx([["a"], ["b"]]), "x.xlsm"))).toBe("MACROS_NOT_ALLOWED");
    expect(code(() => parseImportFile(utf8("a\n1\n"), "x.txt"))).toBe("UNSUPPORTED_FORMAT");
    expect(code(() => parseImportFile(utf8("a\n1\n"), "../../etc/passwd"))).toBe("UNSUPPORTED_FORMAT");
  });
});

describe("XLSX", () => {
  test("shared strings, inline strings, numbers and a formula whose cached value is read as text without being evaluated", () => {
    const t = parseImportFile(xlsx([["Nombre", "Teléfono", "Importe"], ["Ana & Co <b>", "+5215512345678", 12.5], ["Luis", null, 7]], { formulaCell: true }), "libro.xlsx");
    expect(t.kind).toBe("xlsx"); expect(t.headers).toEqual(["Nombre", "Teléfono", "Importe"]);
    expect(t.rows[0]).toEqual({ rowNumber: 2, cells: ["Ana & Co <b>", "+5215512345678", "12.5"], extraCells: true }); // the formula cell (cached 42) is past the header
    expect(t.rows[1]).toEqual({ rowNumber: 3, cells: ["Luis", "", "7"], extraCells: false });
    expect(parseImportFile(xlsx([["a", "b"], ["x", "y"]], { sharedStrings: false }), "i.xlsx").rows[0].cells).toEqual(["x", "y"]);
  });
  test("macros, macro content types, external links and DOCTYPE/entities are refused; no network is ever used", () => {
    expect(code(() => parseImportFile(xlsx([["a"], ["b"]], { macro: true }), "m.xlsx"))).toBe("MACROS_NOT_ALLOWED");
    // A macro project disguised behind an ordinary content type (renamed .xlsm with an edited [Content_Types].xml).
    expect(code(() => parseImportFile(xlsx([["a"], ["b"]], { extra: { "xl/vbaProject.bin": new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]) } }), "m.xlsx"))).toBe("MACROS_NOT_ALLOWED");
    expect(code(() => parseImportFile(xlsx([["a"], ["b"]], { contentType: "application/vnd.ms-excel.sheet.macroEnabled.main+xml" }), "m.xlsx"))).toBe("MACROS_NOT_ALLOWED");
    expect(code(() => parseImportFile(xlsx([["a"], ["b"]], { externalLink: true }), "e.xlsx"))).toBe("EXTERNAL_LINKS_NOT_ALLOWED");
    expect(code(() => parseImportFile(xlsx([["a"], ["b"]], { doctype: true }), "d.xlsx"))).toBe("MALFORMED_FILE");
    expect(code(() => parseImportFile(xlsx([["a"], ["b"]], { contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml" }), "w.xlsx"))).toBe("UNSUPPORTED_FORMAT");
  });
  test("an expansion bomb is stopped at 25 MiB of real decompressed bytes; truncated archives and manipulated paths are refused", () => {
    const bomb = strToU8(`<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${" ".repeat(26 * 1024 * 1024)}</sheetData></worksheet>`);
    const file = xlsx([["a"]], { extra: { "xl/worksheets/sheet1.xml": bomb }, level: 9 });
    expect(file.byteLength).toBeLessThan(200 * 1024);
    expect(code(() => parseImportFile(file, "bomba.xlsx"))).toBe("EXPANSION_LIMIT");
    const good = xlsx([["Nombre"], ["Ana"]]);
    expect(code(() => parseImportFile(good.slice(0, Math.floor(good.byteLength * 0.6)), "t.xlsx"))).toBe("MALFORMED_FILE");
    expect(code(() => parseImportFile(xlsx([["a"], ["b"]], { extra: { "../escape.xml": strToU8("<x/>") } }), "p.xlsx"))).toBe("MALFORMED_FILE");
    expect(code(() => parseImportFile(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), "z.xlsx"))).toBe("MALFORMED_FILE");
  });
  test("printer settings and other ordinary binary parts are accepted and never read", () => {
    expect(parseImportFile(xlsx([["Nombre"], ["Ana"]], { extra: { "xl/printerSettings/printerSettings1.bin": new Uint8Array([1, 2, 3]) } }), "p.xlsx").rows[0].cells).toEqual(["Ana"]);
  });
  test("limits while reading: rows, columns and cell length", () => {
    expect(parseImportFile(xlsx([["Nombre"], ...Array.from({ length: 5000 }, (_, i) => [`P${i}`])]), "x.xlsx").rows).toHaveLength(5000);
    expect(code(() => parseImportFile(xlsx([["Nombre"], ...Array.from({ length: 5001 }, (_, i) => [`P${i}`])]), "x.xlsx"))).toBe("TOO_MANY_ROWS");
    expect(code(() => parseImportFile(xlsx([Array.from({ length: 51 }, (_, i) => `c${i}`), ["v"]]), "x.xlsx"))).toBe("TOO_MANY_COLUMNS");
    expect(code(() => parseImportFile(xlsx([["a"], ["y".repeat(10_001)]]), "x.xlsx"))).toBe("CELL_TOO_LONG");
    expect(code(() => parseImportFile(xlsx([["a"], ["y".repeat(10_001)]], { sharedStrings: false }), "x.xlsx"))).toBe("CELL_TOO_LONG");
  });
});
