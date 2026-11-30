import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { CommercialError, withOrganization } from "@/modules/leads/service";
import { classify, errorsCsv, issuesOf, normalizeEmail, normalizeName, normalizePhone, summarize, type Decision, type ExistingKeys, type StagedRow } from "./classify";
import { confirmInput, mappingInput, type BatchView, type Issue, type Mapping, type RowCode, type Summary } from "./contracts";
import { LIMITS, type ParsedTable } from "./limits";

type Role = "owner" | "admin" | "sales";
interface BatchRow {
  id: string; file_kind: "csv" | "xlsx"; file_name: string; status: "previewed" | "validated" | "completed"; headers: string[]; row_count: number;
  mapping: (Mapping & { stageId: string; assignedUserId: string | null }) | null; mapping_version: number; idempotency_key: string | null;
  request_digest: string | null; summary: Summary | null; expires_at: Date;
}
const batchColumns = "id,file_kind,file_name,status,headers,row_count,mapping,mapping_version,idempotency_key,request_digest,summary,expires_at";
const fail = (status: number, code: string) => new CommercialError(status, code);
function requireAdmin(role: Role) { if (role === "sales") throw fail(403, "FORBIDDEN"); }

/** Sanitized display name: no path, no control characters, bounded. Never used as a path. */
export function displayName(raw: string) {
  const base = raw.split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 255);
  return clean || "archivo";
}
function suggest(headers: string[]): Mapping {
  const find = (pattern: RegExp) => { const index = headers.findIndex(h => pattern.test(h.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase())); return index < 0 ? null : index; };
  const email = find(/correo|e-?mail/), phone = find(/tel|phone|movil|celular|whatsapp/), source = find(/origen|source|fuente|canal/);
  const name = find(/nombre|name|contacto|cliente/) ?? headers.findIndex((_, i) => i !== email && i !== phone && i !== source);
  return { name: Math.max(0, name), email, phone, source };
}

async function lockedBatch(client: PoolClient, org: string, id: string): Promise<BatchRow> {
  if (!z.uuid().safeParse(id).success) throw fail(404, "NOT_FOUND");
  // RLS: only the creator, while owner/admin, inside this organization and before expiry; anything else is indistinguishable from absence.
  const batch = (await client.query<BatchRow>(`select ${batchColumns} from import_batches where organization_id=$1 and id=$2 for update`, [org, id])).rows[0];
  if (!batch) throw fail(404, "NOT_FOUND");
  // Effective expiry check with PostgreSQL's real clock in a separate, later statement, once the row lock is held: an expression in the
  // projection of the locking SELECT may be evaluated before the wait and proves nothing (contract v2). Every reader and mutation of a
  // batch (GET, incident report, mapping, confirmation, discard) goes through here before using or returning any of its data.
  const live = (await client.query<{ live: boolean }>("select $1::timestamptz>clock_timestamp() as live", [batch.expires_at])).rows[0].live;
  if (!live) throw fail(404, "NOT_FOUND");
  return batch;
}
async function stagedRows(client: PoolClient, org: string, id: string) {
  return (await client.query<{ rowNumber: number; cells: string[]; extraCells: boolean; status: string; code: RowCode | null }>(
    `select row_number as "rowNumber",cells,extra_cells as "extraCells",status,error_code as code from import_rows where organization_id=$1 and batch_id=$2 order by row_number`, [org, id])).rows;
}
/** Keys of existing leads that could collide with the file, normalized exactly as the database does (email_normalized, E.164, lower(btrim(name))). */
async function existingKeys(client: PoolClient, org: string, rows: StagedRow[], mapping: Mapping): Promise<ExistingKeys> {
  const emails = new Set<string>(), phones = new Set<string>(), names = new Set<string>();
  for (const row of rows) {
    const cell = (index: number | null) => index === null ? "" : (row.cells[index] ?? "").trim();
    if (cell(mapping.email)) emails.add(normalizeEmail(cell(mapping.email)));
    const phone = cell(mapping.phone) ? normalizePhone(cell(mapping.phone)) : undefined; if (phone && "phone" in phone) phones.add(phone.phone);
    if (cell(mapping.name)) names.add(normalizeName(cell(mapping.name)));
  }
  const found = (await client.query<{ e: string | null; p: string | null; n: string }>(
    "select email_normalized e,phone_e164 p,lower(btrim(name)) n from leads where organization_id=$1 and (email_normalized=any($2::text[]) or phone_e164=any($3::text[]) or lower(btrim(name))=any($4::text[]))",
    [org, [...emails], [...phones], [...names]])).rows;
  return { emails: new Set(found.flatMap(r => r.e ? [r.e] : [])), phones: new Set(found.flatMap(r => r.p ? [r.p] : [])), names: new Set(found.map(r => r.n)) };
}
async function referencesAvailable(client: PoolClient, org: string, stageId: string, assignedUserId: string | null) {
  const stage = await client.query("select 1 from stages where organization_id=$1 and id=$2 and active", [org, stageId]);
  if (!stage.rowCount) throw fail(422, "INVALID_REFERENCE");
  if (assignedUserId && !(await client.query("select 1 from lf_organization_members($1) where \"userId\"=$2", [org, assignedUserId])).rowCount) throw fail(422, "INVALID_REFERENCE");
}

async function view(client: PoolClient, org: string, batch: BatchRow, decisions?: Decision[]): Promise<BatchView> {
  const rows = await stagedRows(client, org, batch.id);
  let issues: Issue[] = [];
  if (batch.status === "completed") issues = rows.filter(r => r.status !== "created").map(r => ({ rowNumber: r.rowNumber, status: r.status as Issue["status"], code: r.code! }));
  else if (decisions) issues = issuesOf(decisions);
  return {
    id: batch.id, kind: batch.file_kind, fileName: batch.file_name, status: batch.status, headers: batch.headers, rowCount: batch.row_count,
    sample: rows.slice(0, LIMITS.sampleRows).map(r => ({ rowNumber: r.rowNumber, cells: r.cells })), suggested: suggest(batch.headers),
    mapping: batch.mapping, mappingVersion: batch.mapping_version, summary: batch.status === "completed" ? batch.summary : decisions ? summarize(decisions) : null,
    issues: issues.slice(0, 100), expiresAt: new Date(batch.expires_at).toISOString(),
  };
}

/** Stages a parsed file. Nothing is created in leads. */
export async function createBatch(db: Pool, actor: string, org: string, table: ParsedTable, fileName: string, digest: string): Promise<BatchView> {
  return withOrganization(db, actor, org, async ({ client, role }) => {
    requireAdmin(role);
    const open = await client.query<{ n: number }>("select count(*)::int n from import_batches where organization_id=$1 and status in('previewed','validated')", [org]);
    if (open.rows[0].n >= LIMITS.openBatchesPerPerson) throw fail(429, "TOO_MANY_OPEN_IMPORTS");
    const batch = (await client.query<BatchRow>(`insert into import_batches(organization_id,created_by,file_kind,file_name,content_digest,headers,row_count,expires_at)
      values($1,$2,$3,$4,$5,$6::jsonb,$7,clock_timestamp()) returning ${batchColumns}`, [org, actor, table.kind, displayName(fileName), digest, JSON.stringify(table.headers), table.rows.length])).rows[0];
    if (table.rows.length) await client.query(`insert into import_rows(organization_id,batch_id,row_number,cells,extra_cells)
      select $1,$2,r.n,r.c,r.x from jsonb_to_recordset($3::jsonb) as r(n integer,c jsonb,x boolean)`,
      [org, batch.id, JSON.stringify(table.rows.map(r => ({ n: r.rowNumber, c: r.cells, x: r.extraCells })))]);
    return view(client, org, batch);
  });
}
export async function getBatch(db: Pool, actor: string, org: string, id: string): Promise<BatchView> {
  return withOrganization(db, actor, org, async ({ client, role }) => {
    requireAdmin(role); const batch = await lockedBatch(client, org, id);
    if (batch.status === "validated" && batch.mapping) {
      const rows = await stagedRows(client, org, id), m = batch.mapping;
      return view(client, org, batch, classify(rows, m, m.stageId, m.assignedUserId, await existingKeys(client, org, rows, m), false));
    }
    return view(client, org, batch);
  });
}
/** Stores the mapping and returns the exact expected summary; nothing is created. A stale expectedVersion is refused. */
export async function saveMapping(db: Pool, actor: string, org: string, id: string, raw: unknown): Promise<BatchView> {
  const input = mappingInput.parse(raw);
  return withOrganization(db, actor, org, async ({ client, role }) => {
    requireAdmin(role); const batch = await lockedBatch(client, org, id);
    if (batch.status === "completed") throw fail(409, "ALREADY_CONFIRMED");
    if (batch.mapping_version !== input.expectedVersion) throw fail(409, "STALE_MAPPING");
    if (Object.values(input.mapping).some(index => index !== null && index >= batch.headers.length)) throw fail(422, "INVALID_INPUT");
    await referencesAvailable(client, org, input.stageId, input.assignedUserId);
    const mapping = { ...input.mapping, stageId: input.stageId, assignedUserId: input.assignedUserId };
    const updated = (await client.query<BatchRow>(`update import_batches set mapping=$3::jsonb,mapping_version=mapping_version+1,status='validated' where organization_id=$1 and id=$2 and expires_at>clock_timestamp() returning ${batchColumns}`,
      [org, id, JSON.stringify(mapping)])).rows[0];
    if (!updated) throw fail(404, "NOT_FOUND");
    const rows = await stagedRows(client, org, id);
    return view(client, org, updated, classify(rows, input.mapping, input.stageId, input.assignedUserId, await existingKeys(client, org, rows, input.mapping), false));
  });
}

/**
 * One transaction per confirmation: membership lock → per-organization transaction lock → batch row → reclassification against committed data →
 * leads → row states → completed batch → audit (trigger). It commits whole or not at all. The same key and content replays the stored summary.
 */
export async function confirmBatch(db: Pool, actor: string, org: string, id: string, raw: unknown): Promise<{ summary: Summary; replayed: boolean }> {
  const input = confirmInput.parse(raw);
  const digest = createHash("sha256").update(JSON.stringify({ id: id.toLowerCase(), mappingVersion: input.mappingVersion, createAmbiguous: input.createAmbiguous })).digest("hex");
  return withOrganization(db, actor, org, async ({ client, role }) => {
    requireAdmin(role);
    await client.query("select pg_advisory_xact_lock(hashtextextended('lf033-import:'||$1,0))", [org]);
    const batch = await lockedBatch(client, org, id);
    if (batch.status === "completed") {
      if (batch.idempotency_key !== input.idempotencyKey) throw fail(409, "ALREADY_CONFIRMED");
      if (batch.request_digest !== digest) throw fail(409, "IDEMPOTENCY_KEY_REUSED");
      return { summary: batch.summary!, replayed: true };
    }
    if (batch.status !== "validated" || !batch.mapping) throw fail(422, "MAPPING_REQUIRED");
    if (batch.mapping_version !== input.mappingVersion) throw fail(409, "STALE_MAPPING");
    if ((await client.query("select 1 from import_batches where organization_id=$1 and idempotency_key=$2 and id<>$3", [org, input.idempotencyKey, id])).rowCount) throw fail(409, "IDEMPOTENCY_KEY_REUSED");
    const m = batch.mapping;
    await referencesAvailable(client, org, m.stageId, m.assignedUserId);
    const rows = await stagedRows(client, org, id);
    const decisions = classify(rows, m, m.stageId, m.assignedUserId, await existingKeys(client, org, rows, m), input.createAmbiguous);
    const created = decisions.filter(d => d.status === "created").map(d => ({ ...d.lead!, id: randomUUID(), rowNumber: d.rowNumber }));
    // Per-row triggers of LF-026 validate stage and assignee under lock and write lead.created and the stage event for every lead.
    if (created.length) await client.query(`insert into leads(id,organization_id,name,email,phone_e164,source,stage_id,assigned_user_id)
      select (d->>'id')::uuid,$1,d->>'name',d->>'email',d->>'phoneE164',d->>'source',(d->>'stageId')::uuid,d->>'assignedUserId' from jsonb_array_elements($2::jsonb) d`, [org, JSON.stringify(created)]);
    const leadOf = new Map(created.map(c => [c.rowNumber, c.id]));
    await client.query(`update import_rows r set status=d.s,error_code=d.c,lead_id=d.l from jsonb_to_recordset($3::jsonb) as d(n integer,s text,c text,l uuid)
      where r.organization_id=$1 and r.batch_id=$2 and r.row_number=d.n`,
      [org, id, JSON.stringify(decisions.map(d => ({ n: d.rowNumber, s: d.status, c: d.code, l: leadOf.get(d.rowNumber) ?? null })))]);
    const summary = summarize(decisions);
    // Final temporal authorization point: the batch must still be live by the real clock at the statement that completes it, after every wait
    // (organization lock, batch row, stage and assignee locks taken by the lead triggers). Otherwise the whole transaction is rolled back.
    const completed = await client.query("update import_batches set status='completed',idempotency_key=$3,request_digest=$4,summary=$5::jsonb,confirmed_at=clock_timestamp() where organization_id=$1 and id=$2 and expires_at>clock_timestamp()",
      [org, id, input.idempotencyKey, digest, JSON.stringify(summary)]);
    if (completed.rowCount !== 1) throw fail(404, "NOT_FOUND");
    return { summary, replayed: false };
  });
}
export async function discardBatch(db: Pool, actor: string, org: string, id: string): Promise<void> {
  return withOrganization(db, actor, org, async ({ client, role }) => {
    requireAdmin(role); const batch = await lockedBatch(client, org, id);
    if (batch.status === "completed") throw fail(409, "ALREADY_CONFIRMED");
    if (!(await client.query<{ ok: boolean }>("select lf_import_discard($1,$2) ok", [org, id])).rows[0].ok) throw fail(404, "NOT_FOUND");
  });
}
/** Sanitized report of the rows that were not (or would not be) created. */
export async function errorsReport(db: Pool, actor: string, org: string, id: string): Promise<string> {
  return withOrganization(db, actor, org, async ({ client, role }) => {
    requireAdmin(role); const batch = await lockedBatch(client, org, id); const rows = await stagedRows(client, org, id);
    let issues: Issue[];
    if (batch.status === "completed") issues = rows.filter(r => r.status !== "created").map(r => ({ rowNumber: r.rowNumber, status: r.status as Issue["status"], code: r.code! }));
    else if (batch.mapping) { const m = batch.mapping; issues = issuesOf(classify(rows, m, m.stageId, m.assignedUserId, await existingKeys(client, org, rows, m), false)); }
    else throw fail(422, "MAPPING_REQUIRED");
    return errorsCsv(batch.headers, issues, new Map(rows.map(r => [r.rowNumber, r.cells])));
  });
}
