import { strToU8, zipSync, type Zippable } from "fflate";

/** Builds a real SpreadsheetML workbook (ZIP + XML) for tests; options inject the hostile variants the parser must refuse. */
export interface XlsxOptions {
  sharedStrings?: boolean; formulaCell?: boolean; macro?: boolean; externalLink?: boolean; doctype?: boolean;
  contentType?: string; extra?: Record<string, Uint8Array>; level?: 0 | 6 | 9;
  /** Raw XML appended inside [Content_Types].xml, xl/_rels/workbook.xml.rels and _rels/.rels respectively. */
  types?: string; workbookRels?: string; rootRels?: string;
}
const esc = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const ref = (col: number, row: number) => { let s = "", n = col + 1; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s + row; };

export function xlsx(rows: (string | number | null)[][], options: XlsxOptions = {}): Uint8Array {
  const shared: string[] = [], index = new Map<string, number>();
  const cell = (value: string | number | null, c: number, r: number) => {
    if (value === null) return "";
    if (typeof value === "number") return `<c r="${ref(c, r)}"><v>${value}</v></c>`;
    if (options.sharedStrings === false) return `<c r="${ref(c, r)}" t="inlineStr"><is><t xml:space="preserve">${esc(value)}</t></is></c>`;
    if (!index.has(value)) { index.set(value, shared.length); shared.push(value); }
    return `<c r="${ref(c, r)}" t="s"><v>${index.get(value)}</v></c>`;
  };
  const body = rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => cell(v, c, r + 1)).join("")}${options.formulaCell && r === 1 ? `<c r="${ref(row.length, r + 1)}"><f>HYPERLINK("http://example.invalid","x")</f><v>42</v></c>` : ""}</row>`).join("");
  const doctype = options.doctype ? '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>' : "";
  const files: Zippable = {
    "[Content_Types].xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${options.contentType ?? (options.macro ? "application/vnd.ms-excel.sheet.macroEnabled.main+xml" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml")}"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>${options.types ?? ""}</Types>`),
    "_rels/.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>${options.rootRels ?? ""}</Relationships>`),
    "xl/workbook.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Prospectos" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>${options.externalLink ? '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLink" Target="externalLinks/externalLink1.xml"/>' : ""}${options.workbookRels ?? ""}</Relationships>`),
    "xl/worksheets/sheet1.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>${doctype}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`),
  };
  if (shared.length) files["xl/sharedStrings.xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">${shared.map(s => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join("")}</sst>`);
  if (options.macro) files["xl/vbaProject.bin"] = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]);
  if (options.externalLink) files["xl/externalLinks/externalLink1.xml"] = strToU8('<externalLink xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>');
  Object.assign(files, options.extra ?? {});
  return zipSync(files, { level: options.level ?? 6 });
}
