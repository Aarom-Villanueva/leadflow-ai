import { createLeadInput, sources } from "@/modules/leads/contracts";
import { rowMessages, type Issue, type Mapping, type RowCode, type RowStatus, type Summary } from "./contracts";

export interface StagedRow { rowNumber: number; cells: string[]; extraCells: boolean }
/** Keys of the organization's existing leads (archived included), normalized as in the database. */
export interface ExistingKeys { emails: Set<string>; phones: Set<string>; names: Set<string> }
export interface LeadDraft { name: string; email: string | null; phoneE164: string | null; source: string | null; stageId: string; assignedUserId: string | null }
export interface Decision { rowNumber: number; status: RowStatus; code: RowCode | null; lead: LeadDraft | null }

export const normalizeEmail = (value: string) => value.trim().toLowerCase();
export const normalizeName = (value: string) => value.trim().toLowerCase();
/** Reliable normalization only: separators are removed and the result must already carry an explicit country prefix (E.164). */
export function normalizePhone(value: string): { phone: string } | { code: "PHONE_COUNTRY_REQUIRED" | "INVALID_PHONE" } {
  const compact = value.trim().replace(/[\s.\-()]/g, "");
  if (/^\+[1-9][0-9]{7,14}$/.test(compact)) return { phone: compact };
  return /^[0-9]+$/.test(compact) ? { code: "PHONE_COUNTRY_REQUIRED" } : { code: "INVALID_PHONE" };
}
const sourceByKey = new Map(sources.map(source => [source.toLowerCase(), source]));

/** Validates one row with the real lead contract (createLeadInput of LF-026). */
function draft(row: StagedRow, mapping: Mapping, stageId: string, assignedUserId: string | null): LeadDraft | RowCode {
  const cell = (index: number | null) => index === null ? "" : (row.cells[index] ?? "").trim();
  if (row.extraCells) return "TOO_MANY_CELLS";
  const name = cell(mapping.name), email = cell(mapping.email), phoneText = cell(mapping.phone), sourceText = cell(mapping.source);
  if (!name) return "NAME_REQUIRED";
  let phoneE164: string | null = null;
  if (phoneText) { const phone = normalizePhone(phoneText); if ("code" in phone) return phone.code; phoneE164 = phone.phone; }
  let source: string | null = null;
  if (sourceText) { const known = sourceByKey.get(sourceText.toLowerCase()); if (!known) return "INVALID_SOURCE"; source = known; }
  const parsed = createLeadInput.safeParse({ name, email: email || null, phoneE164, source, stageId, assignedUserId });
  if (!parsed.success) {
    const path = parsed.error.issues[0]?.path[0];
    return path === "email" ? "INVALID_EMAIL" : path === "phoneE164" ? "INVALID_PHONE" : path === "source" ? "INVALID_SOURCE" : "INVALID_NAME";
  }
  return parsed.data;
}

/**
 * Duplicates: normalized email or E.164 phone equal to an existing lead or to an earlier row. A name alone never makes a duplicate: a row
 * with neither email nor phone whose name matches is an ambiguous candidate, created only with the explicit option.
 */
export function classify(rows: StagedRow[], mapping: Mapping, stageId: string, assignedUserId: string | null, existing: ExistingKeys, createAmbiguous: boolean): Decision[] {
  const seenEmails = new Set<string>(), seenPhones = new Set<string>(), seenNames = new Set<string>();
  return rows.map(row => {
    if (row.cells.every(cell => cell.trim() === "") && !row.extraCells) return { rowNumber: row.rowNumber, status: "omitted", code: "EMPTY_ROW", lead: null };
    const result = draft(row, mapping, stageId, assignedUserId);
    if (typeof result === "string") return { rowNumber: row.rowNumber, status: "invalid", code: result, lead: null };
    const email = result.email ? normalizeEmail(result.email) : null, phone = result.phoneE164, name = normalizeName(result.name);
    let decision: Decision;
    if (email && existing.emails.has(email)) decision = { rowNumber: row.rowNumber, status: "duplicate", code: "DUPLICATE_EMAIL", lead: null };
    else if (phone && existing.phones.has(phone)) decision = { rowNumber: row.rowNumber, status: "duplicate", code: "DUPLICATE_PHONE", lead: null };
    else if (email && seenEmails.has(email) || phone && seenPhones.has(phone)) decision = { rowNumber: row.rowNumber, status: "duplicate", code: "DUPLICATE_IN_FILE", lead: null };
    else if (!email && !phone && (existing.names.has(name) || seenNames.has(name))) decision = createAmbiguous
      ? { rowNumber: row.rowNumber, status: "created", code: "NAME_ONLY_MATCH", lead: result }
      : { rowNumber: row.rowNumber, status: "ambiguous", code: "NAME_ONLY_MATCH", lead: null };
    else decision = { rowNumber: row.rowNumber, status: "created", code: null, lead: result };
    if (email) seenEmails.add(email); if (phone) seenPhones.add(phone); seenNames.add(name);
    return decision;
  });
}

export function summarize(decisions: Decision[]): Summary {
  const count = (status: RowStatus) => decisions.filter(d => d.status === status).length;
  const ambiguousCreated = decisions.filter(d => d.status === "created" && d.code === "NAME_ONLY_MATCH").length;
  const ambiguous = count("ambiguous");
  return { total: decisions.length, created: count("created"), duplicates: count("duplicate"), invalid: count("invalid"), omitted: count("omitted") + ambiguous, ambiguous: ambiguous + ambiguousCreated, ambiguousCreated };
}
export const issuesOf = (decisions: Decision[]): Issue[] => decisions.filter(d => d.status !== "created").map(d => ({ rowNumber: d.rowNumber, status: d.status as Issue["status"], code: d.code! }));

const statusLabels: Record<Issue["status"], string> = { duplicate: "Duplicado", ambiguous: "Candidato ambiguo (omitido)", invalid: "Inválida", omitted: "Omitida" };
/** Neutralizes spreadsheet formulas: a leading =, +, -, @, tab or carriage return (also full-width forms) is prefixed with an apostrophe. */
export function safeCell(value: string) {
  const text = /^[=+\-@\t\r＝＋－＠]/.test(value) ? "'" + value : value;
  return '"' + text.replace(/"/g, '""') + '"';
}
/** Sanitized incident report: only rows that were not created, every field quoted; UTF-8 with BOM. */
export function errorsCsv(headers: string[], issues: Issue[], cellsByRow: Map<number, string[]>) {
  const lines = [["Fila", "Resultado", "Código", "Motivo", ...headers].map(safeCell).join(",")];
  for (const issue of issues) lines.push([String(issue.rowNumber), statusLabels[issue.status], issue.code, rowMessages[issue.code], ...(cellsByRow.get(issue.rowNumber) ?? [])].map(safeCell).join(","));
  return "﻿" + lines.join("\r\n") + "\r\n";
}
