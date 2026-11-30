import type { Pool } from "pg";
import { z } from "zod";
import { CommercialError, withOrganization } from "@/modules/leads/service";
import { withActor } from "@/shared/database/runtime";
import { buildRequest, loadContext, requestDigest } from "./context";
import { LIMITS, PROMPT_VERSION, actions, outputSchemas, requestInput, type AiAction, type AiOutput, type AiProvider, type AiRequestView, type ProviderResult, type RequestStatus, type UsageView } from "./contracts";
import { ProviderConfigError, resolveProvider } from "./provider/config";

const fail = (status: number, code: string) => new CommercialError(status, code);
/** Minimal blocklist on top of the schema (SECURITY): no semantic moderation, documented as a limitation. */
const UNSAFE = /<\s*\/?\s*script|javascript:|data:\s*[a-z]+\/|<\s*iframe|on[a-z]+\s*=/i;
function validate(action: AiAction, value: unknown): { output: AiOutput } | { code: "AI_INVALID_OUTPUT" | "AI_OUTPUT_REJECTED" } {
  const parsed = outputSchemas[action].safeParse(value);
  if (!parsed.success) return { code: "AI_INVALID_OUTPUT" };
  if (UNSAFE.test(JSON.stringify(parsed.data))) return { code: "AI_OUTPUT_REJECTED" };
  return { output: parsed.data as AiOutput };
}
interface Row { id: string; action: AiAction; status: RequestStatus; code: string | null; provider: "simulated" | "gemini"; model: string; output: AiOutput | null; created_at: Date; finished_at: Date | null }
const view = (row: Row, replayed?: boolean): AiRequestView => ({
  id: row.id, action: row.action, status: row.status, code: row.code, provider: row.provider, model: row.model, output: row.output,
  createdAt: new Date(row.created_at).toISOString(), finishedAt: row.finished_at ? new Date(row.finished_at).toISOString() : null, ...(replayed ? { replayed } : {}),
});
async function readOne(db: Pool, actor: string, org: string, leadId: string, id: string): Promise<Row | undefined> {
  return withOrganization(db, actor, org, async ({ client }) => (await client.query<Row>("select * from lf_ai_requests($1,$2,$3)", [org, leadId, id])).rows[0]);
}

export interface AssistantDeps { provider?: AiProvider; timeoutMs?: number }
/**
 * LF-034 states: reserved → sent → completed | failed | uncertain, or reserved → released. The provider is called only after `sent` was
 * committed on its own; from then on the daily unit is consumed whatever happens, a lost answer is uncertain, and nothing retries or releases.
 */
export async function runAssistant(db: Pool, actor: string, org: string, leadId: string, raw: unknown, deps: AssistantDeps = {}): Promise<AiRequestView> {
  const input = requestInput.parse(raw);
  let provider: AiProvider;
  try { provider = deps.provider ?? resolveProvider(process.env); }
  catch (error) { if (error instanceof ProviderConfigError) throw fail(503, error.code); throw error; }
  if (!z.uuid().safeParse(leadId).success) throw fail(404, "NOT_FOUND");
  const lead = leadId.toLowerCase(), digest = requestDigest(org, lead, input.action, input.instructions);
  // Context (under RLS) and the atomic reservation share one transaction, so a revoked membership or a foreign lead gets nothing.
  const { reservation, request } = await withOrganization(db, actor, org, async ({ client }) => {
    const context = await loadContext(client, org, lead);
    if (!context) throw fail(404, "NOT_FOUND");
    const prepared = buildRequest(input.action, context, input.instructions);
    const r = (await client.query<{ r: { result: string; id?: string } }>("select lf_ai_reserve($1,$2,$3,$4,$5,$6,$7,$8) r",
      [org, lead, input.action, input.idempotencyKey, digest, provider.name, provider.model, PROMPT_VERSION])).rows[0].r;
    return { reservation: r, request: prepared };
  });
  if (reservation.result === "not_found") throw fail(404, "NOT_FOUND");
  if (reservation.result === "conflict") throw fail(409, "IDEMPOTENCY_KEY_REUSED");
  if (reservation.result === "busy") throw fail(429, "AI_BUSY");
  if (reservation.result === "limit") throw fail(429, "AI_DAILY_LIMIT");
  const id = reservation.id!;
  if (reservation.result === "replay") {
    // Same key and same content: the stored state, never a new invocation.
    const row = await readOne(db, actor, org, lead, id);
    if (!row) throw fail(404, "NOT_FOUND");
    if (row.status === "reserved" || row.status === "sent") throw fail(409, "AI_IN_PROGRESS");
    return view(row, true);
  }
  // Contract v1.1: true = marked and committed; false = confirmed not sendable; "unknown" = the answer was lost (it may have committed).
  let marked: boolean | "unknown";
  try { marked = (await withActor(db, actor, client => client.query<{ ok: boolean }>("select lf_ai_mark_sent($1) ok", [id]))).rows[0].ok; }
  catch { marked = "unknown"; }
  if (marked !== true) return settleUnsent(db, actor, org, lead, id);
  const timeoutMs = deps.timeoutMs ?? LIMITS.timeoutMs, controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let result: ProviderResult;
  try {
    const timeout = new Promise<ProviderResult>(resolve => { timer = setTimeout(() => { controller.abort(); resolve({ kind: "uncertain", code: "AI_TIMEOUT" }); }, timeoutMs); });
    result = await Promise.race([provider.generate(request, controller.signal), timeout]);
  } catch { result = { kind: "uncertain", code: controller.signal.aborted ? "AI_TIMEOUT" : "AI_PROVIDER_UNAVAILABLE" }; }
  finally { clearTimeout(timer); }
  let status: "completed" | "failed" | "uncertain", code: string | null = null, output: AiOutput | null = null;
  const usage = result.kind === "uncertain" ? {} : result.usage;
  if (result.kind === "ok") {
    const checked = validate(input.action, result.value);
    if ("output" in checked) { status = "completed"; output = checked.output; } else { status = "failed"; code = checked.code; }
  } else { status = result.kind; code = result.code; }
  try {
    await withActor(db, actor, client => client.query("select lf_ai_finish($1,$2,$3,$4::jsonb,$5,$6,$7,$8)",
      [id, status, code, output === null ? null : JSON.stringify(output), usage.promptTokens ?? null, usage.outputTokens ?? null, usage.thoughtTokens ?? null, usage.totalTokens ?? null]));
  } catch {
    // The provider may have answered but the state could not be stored: the request stays sent and becomes uncertain when its lease ends.
    throw fail(503, "AI_RESULT_UNKNOWN");
  }
  const row = await readOne(db, actor, org, lead, id);
  if (!row) throw fail(404, "NOT_FOUND");
  return view(row);
}

/**
 * The provider was not called. "No consumption" is only stated with evidence: a confirmed release (the row was still reserved). If the
 * marking did commit (row sent), the unit is consumed and the request is closed as failed/AI_SEND_UNCONFIRMED, without calling the provider.
 * If neither can be confirmed, the outcome stays unknown: nothing is released or sent, and the lease turns the row into uncertain.
 */
async function settleUnsent(db: Pool, actor: string, org: string, lead: string, id: string): Promise<AiRequestView> {
  let released: boolean;
  try { released = (await withActor(db, actor, client => client.query<{ ok: boolean }>("select lf_ai_release($1) ok", [id]))).rows[0].ok; }
  catch { throw fail(503, "AI_RESULT_UNKNOWN"); }
  if (released) throw fail(503, "AI_UNAVAILABLE");
  let final: string;
  try { final = (await withActor(db, actor, client => client.query<{ s: string }>("select lf_ai_finish($1,'failed','AI_SEND_UNCONFIRMED',null,null,null,null,null) s", [id]))).rows[0].s; }
  catch { throw fail(503, "AI_RESULT_UNKNOWN"); }
  if (final !== "failed") throw fail(503, "AI_RESULT_UNKNOWN");
  const row = await readOne(db, actor, org, lead, id).catch(() => undefined);
  if (!row) throw fail(503, "AI_RESULT_UNKNOWN");
  return view(row);
}

/** Latest request per action for this person and lead (authorization re-checked on every read) and today's installation usage. */
export async function assistantState(db: Pool, actor: string, org: string, leadId: string): Promise<{ requests: AiRequestView[]; usage: UsageView }> {
  if (!z.uuid().safeParse(leadId).success) throw fail(404, "NOT_FOUND");
  const lead = leadId.toLowerCase();
  return withOrganization(db, actor, org, async ({ client }) => {
    if (!(await client.query("select 1 from leads where organization_id=$1 and id=$2", [org, lead])).rowCount) throw fail(404, "NOT_FOUND");
    const rows = (await client.query<Row>("select * from lf_ai_requests($1,$2,null)", [org, lead])).rows;
    const latest = actions.flatMap(action => { const row = rows.find(r => r.action === action); return row ? [view(row)] : []; });
    // The UTC day is read as text: pg would turn a date into a local-midnight Date and could shift it.
    const usage = (await client.query<{ day: string; used: number; day_limit: number }>("select day::text as day,used,day_limit from lf_ai_usage()")).rows[0];
    return { requests: latest, usage: { used: usage.used, limit: usage.day_limit, day: usage.day } };
  });
}
