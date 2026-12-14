import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { z } from "zod";
import { LabError, type LabConfig } from "./config";
import { messageInput, pageInput, type Outcome } from "./contracts";
import type { Update } from "./webhook";

const pools = new Map<string, Pool>();
export function labPool(url: string): Pool {
  let pool = pools.get(url);
  if (!pool) { pool = new Pool({ connectionString: url, max: 4, connectionTimeoutMillis: 3000 }); pool.on("error", () => {}); pools.set(url, pool); }
  return pool;
}
export async function closeLabPools() { await Promise.all([...pools.values()].map(p => p.end())); pools.clear(); }
async function tx<T>(db: Pool, action: (c: PoolClient) => Promise<T>, actor?: string, org?: string): Promise<T> {
  const client = await db.connect(), listener = () => {}; client.on("error", listener); let broken = false;
  try {
    await client.query("begin");
    if (actor !== undefined) await client.query("select set_config('app.user_id',$1,true),set_config('app.organization_id',$2,true)", [actor, org]);
    const result = await action(client), commit = await client.query("commit"); if (commit.command !== "COMMIT") throw new LabError("RESULT_NOT_CONFIRMED", 503); return result;
  } catch (error) { try { await client.query("rollback"); } catch { broken = true; } throw error; }
  finally { client.removeListener("error", listener); client.release(broken); }
}
export async function actorQuery<T>(db: Pool, actor: string, org: string, sql: string, args: unknown[]): Promise<T> {
  return tx(db, async c => (await c.query<{ value: T }>(sql, args)).rows[0].value, actor, org);
}
export async function receiveUpdates(config: LabConfig, digest: string, updates: Update[]) {
  return tx(labPool(config.receiverUrl), c => c.query("select lf_wa_receive($1,$2::jsonb)", [digest, JSON.stringify(updates)]));
}
const cursorShape = z.object({ v: z.literal(1), org: z.uuid(), actor: z.string().min(1).max(256), resource: z.enum(["conversations", "messages"]), conversation: z.uuid().nullable(), limit: z.number().int().min(1).max(50), after: z.tuple([z.string().max(64), z.uuid()]), upperSequence: z.string().regex(/^\d{1,19}$/), expiresAt: z.string().datetime() }).strict();
type Cursor = z.infer<typeof cursorShape>;
const sign = (text: string, key: string) => createHmac("sha256", key).update(text).digest("base64url");
export function decodeCursor(raw: string, key: string): Cursor {
  try {
    if (raw.length > 2048 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(raw)) throw Error();
    const [body, signature] = raw.split("."), expected = sign(body, key);
    if (!timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) throw Error();
    const c = cursorShape.parse(JSON.parse(Buffer.from(body, "base64url").toString("utf8")));
    if (!Number.isFinite(Date.parse(c.after[0]))) throw Error(); return c;
  } catch { throw new LabError("INVALID_CURSOR", 422); }
}
export function encodeCursor(c: Cursor, key: string) { const body = Buffer.from(JSON.stringify(c)).toString("base64url"); return body + "." + sign(body, key); }
interface PageRow { item: unknown; at: string; id: string }
interface DbPage { items: PageRow[]; upperSequence: string; serverNow: string; conversation?: unknown; quota?: unknown }
export async function listPage(config: LabConfig, db: Pool, actor: string, org: string, conversation: string | undefined, raw: unknown) {
  const input = pageInput.parse(raw), limit = input.limit ?? 20, resource = conversation ? "messages" : "conversations";
  const cursor = input.cursor ? decodeCursor(input.cursor, config.cursorSecret) : undefined;
  if (cursor && (cursor.org !== org || cursor.actor !== actor || cursor.resource !== resource || cursor.conversation !== (conversation ?? null) || cursor.limit !== limit)) throw new LabError("INVALID_CURSOR", 422);
  const args = [org, ...(conversation ? [conversation] : []), limit, cursor?.after[0] ?? null, cursor?.after[1] ?? null, cursor?.upperSequence ?? null];
  const result = await actorQuery<DbPage>(db, actor, org, conversation ? "select lf_wa_messages($1,$2,$3,$4,$5,$6) value" : "select lf_wa_conversations($1,$2,$3,$4,$5) value", args);
  if (cursor && Date.parse(cursor.expiresAt) <= Date.parse(result.serverNow)) throw new LabError("INVALID_CURSOR", 422);
  const page = result.items.slice(0, limit), last = page.at(-1);
  const nextCursor = result.items.length > limit && last ? encodeCursor({ v: 1, org, actor, resource, conversation: conversation ?? null, limit, after: [last.at, last.id], upperSequence: result.upperSequence, expiresAt: cursor?.expiresAt ?? new Date(Date.parse(result.serverNow) + 15 * 60_000).toISOString() }, config.cursorSecret) : null;
  return { items: page.map(r => r.item), nextCursor, ...(conversation ? { conversation: result.conversation, quota: result.quota } : {}) };
}
export interface SimulatedSend { recipient: string; biz_opaque_callback_data: string; text: string; type: "text" }
export type SimulatedResult = { kind: "accepted"; wamid: string } | { kind: "rejected"; code: "SEND_REJECTED" | "MESSAGING_WINDOW_CLOSED" | "PROVIDER_RATE_LIMITED" } | { kind: "unknown" };
export interface Simulation { send: (request: SimulatedSend) => Promise<SimulatedResult> }
/** Intentionally no SDK, fetch, URL, credential or network fallback. Only a deterministic local transport. */
export const simulation: Simulation = { send: async () => ({ kind: "accepted", wamid: "wamid.simulated." + randomUUID() }) };
const statusOf = (code: string) => ["LOCAL_QUOTA_EXCEEDED", "CHANNEL_BUSY", "PAIR_RATE_LIMITED", "PROVIDER_RATE_LIMITED"].includes(code) ? 429 : 409;
async function readAttempt(db: Pool, actor: string, org: string, id: string) { return actorQuery<Outcome>(db, actor, org, "select lf_wa_attempt($1,$2) value", [org, id]); }
export async function sendMessage(config: LabConfig, db: Pool, actor: string, org: string, conversation: string, raw: unknown, transport: Simulation = simulation) {
  const input = messageInput.parse(raw), hash = createHash("sha256").update(JSON.stringify(["v1.3", conversation, input.text])).digest("hex");
  const admitted = await actorQuery<{ result: string; id?: string; retryAfter?: number }>(db, actor, org, "select lf_wa_admit($1,$2,$3,$4,$5) value", [org, conversation, input.idempotencyKey, hash, input.text]);
  if (!["new", "replay"].includes(admitted.result)) throw new LabError(admitted.result, statusOf(admitted.result), null, admitted.retryAfter);
  const id = admitted.id!;
  if (admitted.result === "replay") { const outcome = await readAttempt(db, actor, org, id); return { outcome, status: ["attempting", "unknown"].includes(outcome.attempt.dispatchState) ? 202 : 200 }; }
  let start: { result: string; token?: string; recipient?: string; callback?: string; retryAfter?: number };
  try { start = await actorQuery(db, actor, org, "select lf_wa_start($1) value", [id]); }
  catch (error) { if (typeof error === "object" && error && "code" in error) { if (error.code === "P0002") throw error; if (error.code === "P0001" && "message" in error && error.message === "MESSAGING_WINDOW_CLOSED") throw new LabError("MESSAGING_WINDOW_CLOSED"); } throw new LabError("RESULT_NOT_CONFIRMED", 503); }
  if (start.result !== "started_now") {
    if (start.result === "already_started") return { outcome: await readAttempt(db, actor, org, id), status: 202 };
    throw new LabError(start.result, statusOf(start.result), id, start.retryAfter);
  }
  let result: SimulatedResult;
  try { result = await transport.send({ recipient: start.recipient!, biz_opaque_callback_data: start.callback!, text: input.text, type: "text" }); }
  catch { result = { kind: "unknown" }; }
  const dispatch = labPool(config.dispatchUrl);
  try {
    if (result.kind === "unknown") await tx(dispatch, c => c.query("select lf_wa_mark_unknown($1,$2)", [id, start.token]));
    else await tx(dispatch, c => c.query("select lf_wa_finish_dispatch($1,$2,$3,$4,$5)", [id, start.token, result.kind, result.kind === "accepted" ? result.wamid : null, result.kind === "rejected" ? result.code : null]));
  } catch { throw new LabError("RESULT_NOT_CONFIRMED", 503); }
  const outcome = await readAttempt(db, actor, org, id); // authorization revalidated AFTER bookkeeping, including revoked membership
  if (result.kind === "rejected" && outcome.attempt.dispatchState === "rejected") throw new LabError(result.code, statusOf(result.code), id);
  return { outcome, status: outcome.attempt.dispatchState === "unknown" ? 202 : 201 };
}
