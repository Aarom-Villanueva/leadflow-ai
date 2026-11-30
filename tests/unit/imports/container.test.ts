import { strToU8 } from "fflate";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ImportFileError } from "../../../src/modules/imports/limits";
import { parseImportFile } from "../../../src/modules/imports/parse";
import { xlsx } from "./xlsx";
// Contract v2 (Codex review). Real parser and real fflate decompressors; the decompressors are only observed, never replaced: every chunk they
// emit is measured, so the test sees what was materialized before a rejection, not only the error code.
const seen = { max: 0, total: 0 };
vi.mock("fflate", async original => {
  const real = await original<typeof import("fflate")>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a mixin over fflate's classes requires an any[] constructor
  const observe = <T extends new (...args: any[]) => object>(Base: T) => {
    const Observed = class extends Base {};
    Object.defineProperty(Observed.prototype, "ondata", {
      configurable: true, get() { return undefined; },
      set(this: object, handler: ((...args: unknown[]) => void) | undefined) {
        // Inflate emits (data, final); UnzipInflate emits (error, data, final): measure whichever argument is the block.
        Object.defineProperty(this, "ondata", { configurable: true, writable: true, value: (...args: unknown[]) => {
          const chunk = args.find((a): a is Uint8Array => a instanceof Uint8Array);
          if (chunk) { seen.max = Math.max(seen.max, chunk.byteLength); seen.total += chunk.byteLength; }
          return handler?.(...args);
        } });
      },
    });
    return Observed;
  };
  return { ...real, Inflate: observe(real.Inflate), UnzipInflate: Object.assign(observe(real.UnzipInflate), { compression: 8 }) };
});
beforeEach(() => { seen.max = 0; seen.total = 0; });
const code = (fn: () => unknown) => { try { fn(); } catch (error) { if (error instanceof ImportFileError) return error.code; throw error; } return "OK"; };
const MiB = 1024 * 1024;

describe("preventive decompression", () => {
  const bomb = () => xlsx([["a"]], { extra: { "xl/worksheets/sheet1.xml": strToU8(`<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${" ".repeat(64 * MiB)}</sheetData></worksheet>`) }, level: 9 });
  test("a 64 MiB expansion from a tiny workbook is refused without ever materializing a large block", () => {
    const file = bomb(); expect(file.byteLength).toBeLessThan(150 * 1024);
    expect(code(() => parseImportFile(file, "bomba.xlsx"))).toBe("EXPANSION_LIMIT");
    expect(seen.max, "largest single decompressed block").toBeLessThanOrEqual(1.5 * MiB);
    expect(seen.total, "decompressed before rejecting").toBeLessThanOrEqual(25 * MiB + 1.5 * MiB);
  });
  test.each([["20 MiB", 20 * MiB], ["1 KiB", 1024]])("a declared size that lies (%s declared, 64 MiB real) is never trusted: decompression stops at the declared size in small blocks", (_, declared) => {
    const file = new Uint8Array(bomb()), l = layout(file), e = l.entry("xl/worksheets/sheet1.xml");
    l.view.setUint32(e.at + 24, declared, true);
    expect(code(() => parseImportFile(file, "bomba.xlsx"))).toBe("MALFORMED_FILE");
    expect(seen.max, "largest single decompressed block").toBeLessThanOrEqual(1.5 * MiB);
    expect(seen.total, "decompressed before rejecting").toBeLessThanOrEqual(declared + 1.5 * MiB);
  });
  test("a normal workbook is still read completely", () => {
    expect(parseImportFile(xlsx([["Nombre"], ["Ana"]]), "ok.xlsx").rows[0].cells).toEqual(["Ana"]);
    expect(seen.total).toBeGreaterThan(0);
  });
});

describe("macro projects whatever their names", () => {
  const vba = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  const relVba = '<Relationship Id="rId7" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="project.bin"/>';
  test.each([
    ["override content type, alternative name and relationship", { extra: { "xl/project.bin": vba }, types: '<Override PartName="/xl/project.bin" ContentType="application/vnd.ms-office.vbaProject"/>', workbookRels: relVba }],
    ["default content type for an extension", { extra: { "xl/datos.dat": vba }, types: '<Default Extension="dat" ContentType="application/vnd.ms-office.vbaProject"/>' }],
    ["only the relationship", { extra: { "xl/otro.xml": vba }, workbookRels: relVba.replace("project.bin", "otro.xml") }],
    ["Excel 4.0 macro sheet", { extra: { "xl/macrosheets/sheet1.xml": strToU8("<xm/>") }, types: '<Override PartName="/xl/macrosheets/sheet1.xml" ContentType="application/vnd.ms-excel.macrosheet+xml"/>' }],
    ["relationship in the package root", { extra: { "custom/a.bin": vba }, rootRels: '<Relationship Id="rId9" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="custom/a.bin"/>' }],
  ])("%s → refused", (_, options) => {
    expect(code(() => parseImportFile(xlsx([["Nombre"], ["Ana"]], options), "libro.xlsx"))).toBe("MACROS_NOT_ALLOWED");
  });
  test("normal workbooks with styles, theme, document properties and binary printer settings are accepted", () => {
    const file = xlsx([["Nombre"], ["Ana"]], {
      extra: { "xl/styles.xml": strToU8("<styleSheet/>"), "xl/theme/theme1.xml": strToU8("<a:theme xmlns:a=\"x\"/>"), "docProps/app.xml": strToU8("<Properties/>"), "xl/printerSettings/printerSettings1.bin": new Uint8Array([1, 2, 3]) },
      types: '<Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.printerSettings"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
      workbookRels: '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
    });
    expect(parseImportFile(file, "normal.xlsx").rows[0].cells).toEqual(["Ana"]);
  });
});

/** ZIP layout helpers over real zipSync output: end of central directory, central entries and local headers. */
function layout(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = bytes.byteLength - 22; while (eocd >= 0 && view.getUint32(eocd, true) !== 0x06054b50) eocd--;
  const cdSize = view.getUint32(eocd + 12, true), cdOffset = view.getUint32(eocd + 16, true), entries: { at: number; name: string; local: number }[] = [];
  for (let at = cdOffset; at < cdOffset + cdSize;) {
    const n = view.getUint16(at + 28, true), m = view.getUint16(at + 30, true), k = view.getUint16(at + 32, true);
    entries.push({ at, name: new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + n)), local: view.getUint32(at + 42, true) });
    at += 46 + n + m + k;
  }
  return { view, eocd, cdOffset, entries, entry: (name: string) => entries.find(e => e.name === name)! };
}
const copy = (bytes: Uint8Array) => new Uint8Array(bytes);
const workbook = () => xlsx([["Nombre", "Correo"], ["Ana", "ana@example.test"]]);

describe("container integrity", () => {
  test("the intact workbook is accepted (positive control)", () => { expect(code(() => parseImportFile(workbook(), "x.xlsx"))).toBe("OK"); });
  test("without central directory and end record (local headers only) → refused", () => {
    const bytes = workbook(); expect(code(() => parseImportFile(bytes.slice(0, layout(bytes).cdOffset), "x.xlsx"))).toBe("MALFORMED_FILE");
  });
  test.each([
    ["CRC-32 of a read part differs", (b: Uint8Array) => { const l = layout(b); l.view.setUint32(l.entry("xl/worksheets/sheet1.xml").at + 16, 0xdeadbeef, true); }],
    ["declared uncompressed size differs", (b: Uint8Array) => { const l = layout(b), e = l.entry("xl/worksheets/sheet1.xml"); l.view.setUint32(e.at + 24, l.view.getUint32(e.at + 24, true) + 7, true); }],
    ["local name differs from the central name", (b: Uint8Array) => { const l = layout(b), e = l.entry("xl/worksheets/sheet1.xml"); b[e.local + 30 + "xl/worksheets/sheet".length] = "9".charCodeAt(0); }],
    ["local method differs from the central method", (b: Uint8Array) => { const l = layout(b), e = l.entry("xl/worksheets/sheet1.xml"); l.view.setUint16(e.local + 8, 0, true); }],
    ["encrypted entry", (b: Uint8Array) => { const l = layout(b), e = l.entry("xl/workbook.xml"); l.view.setUint16(e.at + 8, l.view.getUint16(e.at + 8, true) | 1, true); }],
    ["unknown compression method", (b: Uint8Array) => { const l = layout(b), e = l.entry("xl/workbook.xml"); l.view.setUint16(e.at + 10, 12, true); l.view.setUint16(e.local + 8, 12, true); }],
    ["entry count in the end record differs", (b: Uint8Array) => { const l = layout(b); l.view.setUint16(l.eocd + 10, l.view.getUint16(l.eocd + 10, true) + 1, true); l.view.setUint16(l.eocd + 8, l.view.getUint16(l.eocd + 8, true) + 1, true); }],
    ["central directory offset outside the file", (b: Uint8Array) => { const l = layout(b); l.view.setUint32(l.eocd + 16, b.byteLength + 100, true); }],
    ["local header offset outside the file", (b: Uint8Array) => { const l = layout(b), e = l.entry("xl/workbook.xml"); l.view.setUint32(e.at + 42, b.byteLength + 5, true); }],
    ["two entries point to the same data (overlap)", (b: Uint8Array) => { const l = layout(b), a = l.entry("xl/workbook.xml"), c = l.entry("_rels/.rels"); l.view.setUint32(c.at + 42, a.local, true); }],
    ["ZIP64 marker", (b: Uint8Array) => { const l = layout(b); l.view.setUint16(l.eocd + 10, 0xffff, true); l.view.setUint16(l.eocd + 8, 0xffff, true); }],
  ])("%s → refused", (_, mutate) => {
    const bytes = copy(workbook()); mutate(bytes); expect(code(() => parseImportFile(bytes, "x.xlsx"))).toBe("MALFORMED_FILE");
  });
  test("duplicate entry names → refused", () => {
    const bytes = copy(xlsx([["Nombre"], ["Ana"]], { extra: { "xl/worksheets/sheet2.xml": strToU8("<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData/></worksheet>") } }));
    const l = layout(bytes), e = l.entry("xl/worksheets/sheet2.xml"), i = "xl/worksheets/sheet".length;
    bytes[e.at + 46 + i] = "1".charCodeAt(0); bytes[e.local + 30 + i] = "1".charCodeAt(0);
    expect(code(() => parseImportFile(bytes, "x.xlsx"))).toBe("MALFORMED_FILE");
  });
  test("bytes after the end record that the comment length does not cover → refused", () => {
    const bytes = workbook(), padded = new Uint8Array(bytes.byteLength + 4); padded.set(bytes); padded.set([1, 2, 3, 4], bytes.byteLength);
    expect(code(() => parseImportFile(padded, "x.xlsx"))).toBe("MALFORMED_FILE");
  });
});
