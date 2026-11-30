import { describe, expect, test } from "vitest";
import { classify, errorsCsv, normalizePhone, safeCell, summarize, type ExistingKeys, type StagedRow } from "../../../src/modules/imports/classify";
// Pure functions with the real lead contract (createLeadInput of LF-026); no database here.
const STAGE = "11111111-1111-4111-8111-111111111111";
const mapping = { name: 0, email: 1, phone: 2, source: 3 };
const none: ExistingKeys = { emails: new Set(), phones: new Set(), names: new Set() };
const rows = (...data: string[][]): StagedRow[] => data.map((cells, i) => ({ rowNumber: i + 2, cells, extraCells: false }));
const outcome = (r: StagedRow[], existing = none, ambiguous = false) => classify(r, mapping, STAGE, null, existing, ambiguous).map(d => [d.rowNumber, d.status, d.code]);

describe("validation with the real lead contract", () => {
  test("names, emails, sources and an explicit-country phone are validated; national numbers are never guessed", () => {
    expect(outcome(rows(
      ["Ana", "ANA@Example.test ", "+52 (55) 1234-5678", "Referido"], ["", "x@example.test", "", ""], ["N".repeat(201), "", "", ""],
      ["Luis", "no-es-correo", "", ""], ["Eva", "", "5512345678", ""], ["Iván", "", "+12", ""], ["Sol", "", "", "radio"], ["", "", "", ""],
    ))).toEqual([[2, "created", null], [3, "invalid", "NAME_REQUIRED"], [4, "invalid", "INVALID_NAME"], [5, "invalid", "INVALID_EMAIL"],
      [6, "invalid", "PHONE_COUNTRY_REQUIRED"], [7, "invalid", "INVALID_PHONE"], [8, "invalid", "INVALID_SOURCE"], [9, "omitted", "EMPTY_ROW"]]);
    const lead = classify(rows(["  Ana  ", " ana@example.test ", "+52 55 1234 5678", "sitio WEB"]), mapping, STAGE, "user-1", none, false)[0].lead;
    expect(lead).toEqual({ name: "Ana", email: "ana@example.test", phoneE164: "+525512345678", source: "sitio web", stageId: STAGE, assignedUserId: "user-1" });
    expect(normalizePhone("00 52 55 1234 5678")).toEqual({ code: "PHONE_COUNTRY_REQUIRED" });
  });
  test("a row with more cells than the header is invalid", () => {
    expect(classify([{ rowNumber: 2, cells: ["Ana", "", "", ""], extraCells: true }], mapping, STAGE, null, none, false)[0].code).toBe("TOO_MANY_CELLS");
  });
});

describe("duplicates", () => {
  const existing: ExistingKeys = { emails: new Set(["ana@example.test"]), phones: new Set(["+525511112222"]), names: new Set(["carla"]) };
  test("against existing leads by normalized email or E.164 phone, inside the file, and ambiguous name-only candidates", () => {
    expect(outcome(rows(
      ["Ana B", " ANA@example.TEST", "", ""], ["Bob", "", "+52 55 1111 2222", ""], ["Dan", "dan@example.test", "", ""], ["Dan 2", "DAN@example.test", "", ""],
      ["Carla", "", "", ""], ["Carla", "carla@example.test", "", ""], ["Eli", "", "", ""], ["eli ", "", "", ""],
    ), existing)).toEqual([[2, "duplicate", "DUPLICATE_EMAIL"], [3, "duplicate", "DUPLICATE_PHONE"], [4, "created", null], [5, "duplicate", "DUPLICATE_IN_FILE"],
      [6, "ambiguous", "NAME_ONLY_MATCH"], [7, "created", null], [8, "created", null], [9, "ambiguous", "NAME_ONLY_MATCH"]]);
  });
  test("a name alone never merges: ambiguous candidates are created only with the explicit option, and counted exactly", () => {
    const decisions = classify(rows(["Carla", "", "", ""], ["Ana", "ana@example.test", "", ""], ["", "", "", ""], ["X", "malo", "", ""]), mapping, STAGE, null, existing, true);
    expect(decisions.map(d => [d.status, d.code])).toEqual([["created", "NAME_ONLY_MATCH"], ["duplicate", "DUPLICATE_EMAIL"], ["omitted", "EMPTY_ROW"], ["invalid", "INVALID_EMAIL"]]);
    expect(summarize(decisions)).toEqual({ total: 4, created: 1, duplicates: 1, invalid: 1, omitted: 1, ambiguous: 1, ambiguousCreated: 1 });
    const skipped = summarize(classify(rows(["Carla", "", "", ""]), mapping, STAGE, null, existing, false));
    expect(skipped).toEqual({ total: 1, created: 0, duplicates: 0, invalid: 0, omitted: 1, ambiguous: 1, ambiguousCreated: 0 });
    expect(skipped.created + skipped.duplicates + skipped.invalid + skipped.omitted).toBe(skipped.total);
  });
});

describe("sanitized incident report", () => {
  test("formula prefixes, quotes, line breaks and full-width forms never execute in a spreadsheet", () => {
    for (const hostile of ["=HYPERLINK(\"http://x\")", "+1", "-1+1", "@SUM(A1)", "\tx", "\rx", "＝1+1", "＋1", "－1", "＠x"]) expect(safeCell(hostile).startsWith("\"'")).toBe(true);
    expect(safeCell('a"b')).toBe('"a""b"'); expect(safeCell("línea\nlínea")).toBe('"línea\nlínea"'); expect(safeCell("Ana")).toBe('"Ana"');
    const csv = errorsCsv(["Nombre", "Correo"], [{ rowNumber: 3, status: "invalid", code: "INVALID_EMAIL" }], new Map([[3, ["=cmd|' /C calc'!A0", "x"]]]));
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv.split("\r\n")[1]).toBe('"3","Inválida","INVALID_EMAIL","El correo no es válido","\'=cmd|\' /C calc\'!A0","x"');
  });
});
