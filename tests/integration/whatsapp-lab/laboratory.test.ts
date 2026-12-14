import { createHash, createHmac, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createLab, type Lab } from "../../../scripts/whatsapp-lab/lab.mjs";
import { migrate } from "../../../scripts/whatsapp-lab/migrate.mjs";
import { labGate } from "../../../src/modules/whatsapp-lab/config";
import { actorQuery, closeLabPools, listPage, receiveUpdates, sendMessage } from "../../../src/modules/whatsapp-lab/service";
import { whatsappRequest } from "../../../src/modules/whatsapp-lab/http";
import type { Update } from "../../../src/modules/whatsapp-lab/webhook";
let lab: Lab, owner: Pool, runtime: Pool, harness: Pool, dispatcher: Pool;
const actor = "lf037-owner-" + randomUUID(), outsider = "lf037-outsider-" + randomUUID(); let external = 100000;
const query = async <T>(sql: string, args: unknown[] = []): Promise<T> => (await owner.query(sql, args)).rows[0] as T;
const receive = (updates: Update[], digest = createHash("sha256").update(randomUUID()).digest("hex")) => receiveUpdates(labGate(), digest, updates);
async function fixture() {
  const org = randomUUID(), account = String(++external), phone = String(++external), bsuid = "PE." + randomUUID().replaceAll("-", "");
  await owner.query("insert into organizations(id,name,slug,timezone,created_by) values($1,'Empresa sintética',$2,'UTC',$3)", [org, "lab-" + org, actor]);
  await owner.query("insert into memberships(organization_id,user_id,role) values($1,$2,'owner')", [org, actor]);
  const aid = (await harness.query("select lf_wa_lab_register_account($1,$2,$3) id", [org, account, account])).rows[0].id;
  const channel = (await harness.query("select lf_wa_lab_register_channel($1,$2,$3) id", [org, aid, phone])).rows[0].id as string;
  const update: Update = { account, phone, bsuid, kind: "message", id: "wamid.in." + randomUUID(), timestamp: String(Math.floor(Date.now() / 1000)), name: "Contacto sintético", text: "Necesito información" };
  await receive([update]);
  const conv = (await query<{ id: string }>("select id from wa_lab_conversations where channel_id=$1", [channel])).id;
  return { org, account, phone, bsuid, channel, conv, update };
}
const admit = (f: Awaited<ReturnType<typeof fixture>>, text = "Respuesta sintética", key = randomUUID()) => actorQuery<{ result: string; id: string }>(runtime, actor, f.org, "select lf_wa_admit($1,$2,$3,$4,$5) value", [f.org, f.conv, key, createHash("sha256").update(JSON.stringify(["v1.3", f.conv, text])).digest("hex"), text]);
const start = (org: string, id: string) => actorQuery<{ result: string; token: string }>(runtime, actor, org, "select lf_wa_start($1) value", [id]);
const finish = (id: string, token: string, kind = "accepted", wamid = "wamid.out." + randomUUID()) => dispatcher.query("select lf_wa_finish_dispatch($1,$2,$3,$4,null)", [id, token, kind, kind === "accepted" ? wamid : null]);
beforeAll(async () => {
  lab = await createLab(process.env.WHATSAPP_LAB_ADMIN_URL!); Object.assign(process.env, lab.env);
  owner = new Pool({ connectionString: lab.connections.owner }); runtime = new Pool({ connectionString: lab.connections.runtime }); harness = new Pool({ connectionString: lab.connections.harness }); dispatcher = new Pool({ connectionString: lab.connections.dispatcher });
  for (const pool of [owner, runtime, harness, dispatcher]) pool.on("error", () => {});
  for (const id of [actor, outsider]) await owner.query('insert into "user"(id,name,email) values($1,$2,$3)', [id, "Persona sintética", id + "@example.test"]);
});
afterAll(async () => { await closeLabPools(); await Promise.all([owner, runtime, harness, dispatcher].filter(Boolean).map(p => p.end())); await lab?.drop(); });
test("schema/migration: four roles isolated, no table privileges, PUBLIC functions revoked, checksum idempotent", async () => {
  expect((await migrate(lab.env)).alreadyApplied).toBe(true);
  const tables = (await owner.query("select tablename from pg_tables where schemaname='public' and starts_with(tablename,'wa_lab_')")).rows;
  for (const role of [lab.roles.runtime, lab.roles.receiver, lab.roles.dispatcher, lab.roles.harness]) for (const t of tables) for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"]) expect((await owner.query("select has_table_privilege($1,$2,$3) ok", [role, t.tablename, privilege])).rows[0].ok).toBe(false);
  await expect(runtime.query("select * from wa_lab_messages")).rejects.toMatchObject({ code: "42501" });
  await expect(dispatcher.query("select lf_wa_start($1)", [randomUUID()])).rejects.toMatchObject({ code: "42501" });
  await expect(runtime.query("select lf_wa_mark_unknown($1,$2)", [randomUUID(), "x"])).rejects.toMatchObject({ code: "42501" });
  const functions = await owner.query("select count(*)::int n from pg_proc p where p.pronamespace='public'::regnamespace and starts_with(proname,'lf_wa_') and exists(select 1 from aclexplode(coalesce(proacl,acldefault('f',proowner))) a where grantee=0 and privilege_type='EXECUTE')"); expect(functions.rows[0].n).toBe(0);
});
test("C01 sessions/organizations isolated and real rows paginate with signed cursor", async () => {
  const f = await fixture();
  await expect(listPage(labGate(), runtime, outsider, f.org, undefined, {})).rejects.toMatchObject({ code: "P0002" });
  const page = await listPage(labGate(), runtime, actor, f.org, f.conv, {}); expect(page.items).toHaveLength(1);
  for (let i = 0; i < 3; i++) await receive([{ ...f.update, id: "wamid.in." + randomUUID() }]);
  const first = await listPage(labGate(), runtime, actor, f.org, f.conv, { limit: "2" }); expect(first.nextCursor).not.toBeNull();
  const second = await listPage(labGate(), runtime, actor, f.org, f.conv, { limit: "2", cursor: first.nextCursor! }); expect(second.items).toHaveLength(2);
  await expect(listPage(labGate(), runtime, actor, f.org, randomUUID(), { limit: "2", cursor: first.nextCursor! })).rejects.toMatchObject({ code: "INVALID_CURSOR" });
});
test("C04 duplicate concurrent envelopes and messages have single effects", async () => {
  const f = await fixture(), u = { ...f.update, id: "wamid.duplicate." + randomUUID() }, digest = createHash("sha256").update(randomUUID()).digest("hex");
  await Promise.all(Array.from({ length: 10 }, () => receive([u], digest)));
  expect((await query<{ n: number }>("select count(*)::int n from wa_lab_messages where wamid=$1", [u.id])).n).toBe(1);
});
test("C05 unknown-only and mixed envelopes never persist unknown text, even beyond quarantine capacity", async () => {
  const f = await fixture(), sentinel = "UNKNOWN_PRIVATE_" + randomUUID();
  await receive([{ ...f.update, account: "999999999", text: sentinel }, { ...f.update, id: "wamid.known." + randomUUID() }]);
  expect((await query<{ n: number }>("select count(*)::int n from wa_lab_known_updates where payload::text like $1", ["%" + sentinel + "%"])).n).toBe(0);
  const before = (await query<{ n: number }>("select count(*)::int n from wa_lab_inbound_envelopes")).n;
  await owner.query("insert into wa_lab_unknown_quarantine(digest,kind) select md5('q'||n)||md5('w'||n),'unknown_account' from generate_series(1,1000-(select count(*)::int from wa_lab_unknown_quarantine)) n on conflict do nothing");
  await receive([{ ...f.update, account: "999999999", text: sentinel }]);
  expect((await query<{ n: number }>("select count(*)::int n from wa_lab_inbound_envelopes")).n).toBe(before);
  expect((await query<{ dropped: string }>("select dropped from wa_lab_unknown_overflow")).dropped).not.toBe("0");
});
test("C03 error in last normalized update rolls back the entire known batch", async () => {
  const f = await fixture(), id = "wamid.rollback." + randomUUID();
  await expect(receive([{ ...f.update, id }, { ...f.update, id: "wamid.bad." + randomUUID(), bsuid: "invalid" }])).rejects.toBeDefined();
  expect((await query<{ n: number }>("select count(*)::int n from wa_lab_messages where wamid=$1", [id])).n).toBe(0);
});
test("C07/C14 one Message from admission through unknown, reload and idempotent retry; never resend", async () => {
  const f = await fixture(), key = randomUUID(); let sends = 0;
  const transport = { send: async () => { sends++; return { kind: "unknown" as const }; } };
  const result = await sendMessage(labGate(), runtime, actor, f.org, f.conv, { idempotencyKey: key, text: "¿Podemos coordinar?" }, transport);
  expect(result.status).toBe(202); const id = result.outcome.message.id;
  const again = await sendMessage(labGate(), runtime, actor, f.org, f.conv, { idempotencyKey: key, text: "¿Podemos coordinar?" }, transport);
  expect(again.outcome.message.id).toBe(id); expect(sends).toBe(1);
  const page = await listPage(labGate(), runtime, actor, f.org, f.conv, {}); expect(JSON.stringify(page.items)).toContain(id);
  await expect(sendMessage(labGate(), runtime, actor, f.org, f.conv, { idempotencyKey: key, text: "Distinto" }, transport)).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  await expect(sendMessage(labGate(), runtime, actor, f.org, f.conv, { idempotencyKey: randomUUID(), text: "Otro mensaje" }, transport)).rejects.toMatchObject({ code: "OUTCOME_REVIEW_REQUIRED" });
});
test("C11/P2 completion is scoped by capability, once, despite membership and epoch revocation", async () => {
  const f = await fixture(), g = await fixture(), a = await admit(f), b = await admit(g), s = await start(f.org, a.id), t = await start(g.org, b.id);
  await expect(finish(b.id, s.token)).rejects.toMatchObject({ message: "COMPLETION_NOT_AUTHORIZED" });
  await owner.query("update memberships set revoked_at=clock_timestamp() where organization_id=$1 and user_id=$2", [f.org, actor]);
  await owner.query("update wa_lab_channels set epoch=epoch+1,state='reconnect_required' where id=$1", [f.channel]);
  await finish(a.id, s.token); await expect(finish(a.id, s.token)).rejects.toMatchObject({ message: "COMPLETION_ALREADY_RECORDED" });
  expect((await query<{ dispatch_state: string }>("select dispatch_state from wa_lab_outbound_attempts where id=$1", [a.id])).dispatch_state).toBe("accepted");
  await expect(actorQuery(runtime, actor, f.org, "select lf_wa_attempt($1,$2) value", [f.org, a.id])).rejects.toMatchObject({ code: "P0002" });
  await finish(b.id, t.token);
});
test("C14/P1 prepared abandonment and start race have one winner with no phantom send", async () => {
  const f = await fixture(), a = await admit(f);
  await harness.query("select lf_wa_lab_abandon_prepared($1,'tester')", [a.id]);
  expect((await start(f.org, a.id)).result).toBe("already_started");
  const row = await query<{ dispatch_state: string; delivery_state: string; started_at: Date | null }>("select dispatch_state,delivery_state,started_at from wa_lab_outbound_attempts where id=$1", [a.id]); expect(row).toMatchObject({ dispatch_state: "rejected", delivery_state: "none", started_at: null });
  const g = await fixture(), b = await admit(g);
  const outcomes = await Promise.allSettled([start(g.org, b.id), harness.query("select lf_wa_lab_abandon_prepared($1,'tester')", [b.id])]);
  const state = await query<{ dispatch_state: string }>("select dispatch_state from wa_lab_outbound_attempts where id=$1", [b.id]);
  expect(["attempting", "rejected"]).toContain(state.dispatch_state); expect(outcomes.filter(x => x.status === "fulfilled").length).toBeGreaterThan(0);
});
test("C06 states out of order, failed after delivery, unknown resolved with callback, no degradation", async () => {
  const f = await fixture(), a = await admit(f), s = await start(f.org, a.id), wamid = "wamid.early." + randomUUID();
  const base: Update = { account: f.account, kind: "status", id: wamid, timestamp: String(Math.floor(Date.now() / 1000)), status: "read", callback: a.id };
  await receive([base]); await dispatcher.query("select lf_wa_mark_unknown($1,$2)", [a.id, s.token]);
  await receive([{ ...base, status: "failed" }]);
  const row = await query<{ dispatch_state: string; delivery_state: string; delivery_conflict: boolean }>("select dispatch_state,delivery_state,delivery_conflict from wa_lab_outbound_attempts where id=$1", [a.id]);
  expect(row).toMatchObject({ dispatch_state: "accepted", delivery_state: "read", delivery_conflict: true });
});
test("C12 window expiry is rechecked at start and delayed incoming event never renews by receipt time", async () => {
  const f = await fixture(), a = await admit(f);
  await owner.query("update wa_lab_conversations set last_inbound_event_at=clock_timestamp()-interval '25 hours' where id=$1", [f.conv]);
  expect((await start(f.org, a.id)).result).toBe("MESSAGING_WINDOW_CLOSED");
  expect((await query<{ n: number }>("select count(*)::int n from wa_lab_usage_buckets where channel_id=$1", [f.channel])).n).toBe(0);
});
test("C21 harness reconciliation preserves a pending token and review does not refund usage", async () => {
  const f = await fixture(), a = await admit(f), s = await start(f.org, a.id);
  await harness.query("select lf_wa_lab_reconcile_in_flight($1,'tester')", [f.channel]);
  await harness.query("select lf_wa_lab_review_unknown($1,'tester')", [a.id]);
  expect((await query<{ used: number }>("select used from wa_lab_usage_buckets where channel_id=$1", [f.channel])).used).toBe(1);
  await finish(a.id, s.token);
  expect((await query<{ in_flight_attempt_id: string | null }>("select in_flight_attempt_id from wa_lab_channels where id=$1", [f.channel])).in_flight_attempt_id).toBeNull();
});
test("C02/C19 HTTP is closed when disabled and validates signature before auth or writes", async () => {
  const previous = process.env.WHATSAPP_LAB_ENABLED; process.env.WHATSAPP_LAB_ENABLED = "false";
  expect((await whatsappRequest(new Request(lab.env.APP_ORIGIN + "/api/channels/whatsapp/webhook", { method: "POST" }))).status).toBe(404);
  process.env.WHATSAPP_LAB_ENABLED = previous;
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "999999999", changes: [{ field: "account_update", value: { event: "PARTNER_REMOVED" } }], time: Math.floor(Date.now() / 1000) }] });
  const request = (signature: string) => new Request(lab.env.APP_ORIGIN + "/api/channels/whatsapp/webhook", { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": signature }, body });
  expect((await whatsappRequest(request("sha256=" + "0".repeat(64)))).status).toBe(401);
  const signature = "sha256=" + createHmac("sha256", lab.env.WHATSAPP_LAB_WEBHOOK_SECRET).update(body).digest("hex");
  expect((await whatsappRequest(request(signature))).status).toBe(200);
});

test("C06/C07 failed without metadata or callback remains orphan until the matching HTTP acknowledgment", async () => {
  const f = await fixture(), a = await admit(f), s = await start(f.org, a.id), wamid = "wamid.orphan." + randomUUID();
  await receive([{ account: f.account, kind: "status", id: wamid, timestamp: String(Math.floor(Date.now() / 1000)), status: "failed" }]);
  expect((await query<{ n: number }>("select count(*)::int n from wa_lab_orphan_status_events where wamid=$1 and correlated_at is null", [wamid])).n).toBe(1);
  await finish(a.id, s.token, "accepted", wamid);
  expect((await query<{ delivery_state: string }>("select delivery_state from wa_lab_outbound_attempts where id=$1", [a.id])).delivery_state).toBe("failed");
});
test("C09/C10 long BSUID accepted; identity change preserves contact, conflicting alias cannot merge", async () => {
  const f = await fixture(), bsuid = "PE." + "B".repeat(128), id = "wamid.long." + randomUUID();
  await receive([{ ...f.update, bsuid, id }]);
  expect((await query<{ n: number }>("select count(*)::int n from wa_lab_contact_aliases where organization_id=$1 and bsuid=$2", [f.org, bsuid])).n).toBe(1);
  const changed = "PE." + randomUUID().replaceAll("-", "");
  await receive([{ ...f.update, kind: "identity", previous: f.bsuid, bsuid: changed, id: "wamid.identity." + randomUUID() }]);
  const aliases = (await owner.query("select distinct contact_id from wa_lab_contact_aliases where organization_id=$1 and bsuid=any($2)", [f.org, [f.bsuid, changed]])).rows;
  expect(aliases).toHaveLength(1);
  await receive([{ ...f.update, kind: "identity", previous: changed, bsuid, id: "wamid.conflict." + randomUUID() }]);
  expect((await query<{ n: number }>("select count(*)::int n from wa_lab_contacts where organization_id=$1 and identity_state='conflict'", [f.org])).n).toBe(2);
});
test("C11 PARTNER_REMOVED is idempotent and does not discard later delivery evidence", async () => {
  const f = await fixture(), a = await admit(f), s = await start(f.org, a.id), wamid = "wamid.revoked." + randomUUID();
  const u: Update = { account: f.account, kind: "account_update", event: "PARTNER_REMOVED", timestamp: String(Math.floor(Date.now() / 1000)) };
  await receive([u]); await receive([u]);
  expect(await query("select state,epoch from wa_lab_channels where id=$1", [f.channel])).toMatchObject({ state: "reconnect_required", epoch: 2 });
  await finish(a.id, s.token, "accepted", wamid);
  await receive([{ account: f.account, kind: "status", id: wamid, timestamp: u.timestamp, status: "delivered" }]);
  expect((await query<{ delivery_state: string }>("select delivery_state from wa_lab_outbound_attempts where id=$1", [a.id])).delivery_state).toBe("delivered");
});
test("C15 exactly one of two competing starts consumes the remaining daily unit", async () => {
  const f = await fixture();
  await receive([{ ...f.update, id: "wamid.second." + randomUUID(), bsuid: "PE." + randomUUID().replaceAll("-", "") }]);
  const conv = (await owner.query("select id from wa_lab_conversations where channel_id=$1 and id<>$2", [f.channel, f.conv])).rows[0].id;
  await owner.query("insert into wa_lab_usage_buckets values($1,$2,(clock_timestamp() at time zone 'UTC')::date,19)", [f.org, f.channel]);
  const a = await admit(f), b = await admit({ ...f, conv });
  const results = await Promise.all([start(f.org, a.id), start(f.org, b.id)]);
  expect(results.filter(r => r.result === "started_now")).toHaveLength(1);
  expect((await query<{ used: number }>("select used from wa_lab_usage_buckets where channel_id=$1", [f.channel])).used).toBe(20);
});
test("C16 reader does not wait for a held publication counter; cursor excludes subsequent publications", async () => {
  const f = await fixture();
  await receive([{ ...f.update, id: "wamid.page." + randomUUID() }]);
  const writer = await owner.connect();
  try {
    await writer.query("begin"); await writer.query("select 1 from wa_lab_publication_counters where organization_id=$1 for update", [f.org]);
    const started = Date.now(), page = await listPage(labGate(), runtime, actor, f.org, f.conv, { limit: "1" });
    expect(Date.now() - started).toBeLessThan(1500); expect(page.nextCursor).not.toBeNull();
    await writer.query("rollback");
    await receive([{ ...f.update, id: "wamid.later." + randomUUID() }]);
    const next = await listPage(labGate(), runtime, actor, f.org, f.conv, { limit: "1", cursor: page.nextCursor! });
    expect(next.items).toHaveLength(1); expect(next.nextCursor).toBeNull();
  } finally { await writer.query("rollback"); writer.release(); }
});
test("C16 two multi-organization envelopes in opposite orders complete without a deadlock", async () => {
  const a = await fixture(), b = await fixture();
  await Promise.all([receive([{ ...a.update, id: "wamid.multi." + randomUUID() }, { ...b.update, id: "wamid.multi." + randomUUID() }]), receive([{ ...b.update, id: "wamid.multi." + randomUUID() }, { ...a.update, id: "wamid.multi." + randomUUID() }])]);
});
test("C22 future evidence has no projection until explicit admissible reprocessing", async () => {
  const f = await fixture(), now = Math.floor(Date.now() / 1000), future = { ...f.update, id: "wamid.future." + randomUUID(), timestamp: String(now + 3600) };
  await receive([future]);
  const d = await query<{ id: string }>("select id from wa_lab_deferred_events where organization_id=$1", [f.org]);
  expect((await query<{ n: number }>("select count(*)::int n from wa_lab_messages where wamid=$1", [future.id])).n).toBe(0);
  await expect(harness.query("select lf_wa_lab_reprocess_deferred($1,'tester')", [d.id])).rejects.toMatchObject({ message: "EVENT_STILL_FUTURE" });
});
test("C20 unsupported types are visible without executable content or downloads", async () => {
  const f = await fixture(), u = { ...f.update, kind: "unsupported", id: "wamid.unsupported." + randomUUID() }; await receive([u]);
  expect(await query("select type,text_body from wa_lab_messages where wamid=$1", [u.id])).toMatchObject({ type: "unsupported", text_body: null });
});
test("C08 late valid evidence resolves unknown without restoring the spent daily unit", async () => {
  const f = await fixture(), a = await admit(f), s = await start(f.org, a.id);
  await dispatcher.query("select lf_wa_mark_unknown($1,$2)", [a.id, s.token]);
  await receive([{ account: f.account, kind: "status", id: "wamid.late." + randomUUID(), timestamp: String(Math.floor(Date.now() / 1000)), status: "sent", callback: a.id }]);
  expect((await query<{ dispatch_state: string }>("select dispatch_state from wa_lab_outbound_attempts where id=$1", [a.id])).dispatch_state).toBe("accepted");
  expect((await query<{ used: number }>("select used from wa_lab_usage_buckets where channel_id=$1", [f.channel])).used).toBe(1);
});
test("P2 finish and unknown race consumes one capability; evidence rows cannot be edited", async () => {
  const f = await fixture(), a = await admit(f), s = await start(f.org, a.id);
  const results = await Promise.allSettled([finish(a.id, s.token), dispatcher.query("select lf_wa_mark_unknown($1,$2)", [a.id, s.token])]);
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  await expect(owner.query("update wa_lab_known_updates set payload='{}' where organization_id=$1", [f.org])).rejects.toMatchObject({ message: "IMMUTABLE_EVIDENCE" });
});

test("C01 admin and sales read and reply; revoked actor receives no content after dispatch completes", async () => {
  for (const role of ["admin", "sales"]) {
    const f = await fixture(), user = "lab-" + randomUUID();
    await owner.query('insert into "user"(id,name,email) values($1,$1,$2)', [user, user + "@example.test"]);
    await owner.query("insert into memberships(organization_id,user_id,role) values($1,$2,$3)", [f.org, user, role]);
    expect((await listPage(labGate(), runtime, user, f.org, f.conv, {})).items).toHaveLength(1);
    await expect(sendMessage(labGate(), runtime, user, f.org, f.conv, { idempotencyKey: randomUUID(), text: "Respuesta " + role }, { send: async () => {
      await owner.query("update memberships set revoked_at=clock_timestamp() where organization_id=$1 and user_id=$2", [f.org, user]);
      return { kind: "accepted", wamid: "wamid.roles." + randomUUID() };
    } })).rejects.toMatchObject({ code: "P0002" });
    expect((await query<{ dispatch_state: string }>("select dispatch_state from wa_lab_outbound_attempts where channel_id=$1", [f.channel])).dispatch_state).toBe("accepted");
  }
});

test("C12 window expiring while waiting on quota is checked again before any start or consumption", async () => {
  const f = await fixture(), a = await admit(f), blocker = await owner.connect();
  await owner.query("insert into wa_lab_usage_buckets values($1,$2,(clock_timestamp() at time zone 'UTC')::date,0)", [f.org, f.channel]);
  await owner.query("update wa_lab_conversations set last_inbound_event_at=clock_timestamp()-interval '24 hours'+interval '1 second' where id=$1", [f.conv]);
  try {
    await blocker.query("begin"); await blocker.query("select 1 from wa_lab_usage_buckets where channel_id=$1 for update", [f.channel]);
    const waiting = start(f.org, a.id).then(value => ({ value, error: null }), error => ({ value: null, error }));
    let blocked = false;
    const blockerPid = (await blocker.query("select pg_backend_pid() pid")).rows[0].pid;
    for (let n = 0; n < 100; n++) { const r = await owner.query("select exists(select 1 from pg_stat_activity where datname=current_database() and $1=any(pg_blocking_pids(pid))) ok", [blockerPid]); if (r.rows[0].ok) { blocked = true; break; } await new Promise(r => setTimeout(r, 10)); }
    expect(blocked).toBe(true); await owner.query("select pg_sleep(1.1)"); await blocker.query("commit");
    expect((await waiting).error).toMatchObject({ message: "MESSAGING_WINDOW_CLOSED" });
    expect(await query("select dispatch_state,started_at from wa_lab_outbound_attempts where id=$1", [a.id])).toMatchObject({ dispatch_state: "prepared", started_at: null });
    expect((await query<{ used: number }>("select used from wa_lab_usage_buckets where channel_id=$1", [f.channel])).used).toBe(0);
  } finally { await blocker.query("rollback"); blocker.release(); }
});

test("C06 all 24 arrival orders have identical delivery/conflict projection", async () => {
  function permutations(a: string[]): string[][] { return a.length ? a.flatMap((x, i) => permutations(a.filter((_, j) => j !== i)).map(rest => [x, ...rest])) : [[]]; }
  for (const order of permutations(["sent", "delivered", "failed", "read"])) {
    const f = await fixture(), a = await admit(f), s = await start(f.org, a.id), wamid = "wamid.order." + randomUUID(), base = Math.floor(Date.now() / 1000) - 100;
    for (const status of order) await receive([{ account: f.account, kind: "status", id: wamid, callback: a.id, status, timestamp: String(base + ({ sent: 0, delivered: 1, failed: 2, read: 3 }[status]!)) }]);
    await finish(a.id, s.token, "accepted", wamid);
    expect(await query("select dispatch_state,delivery_state,delivery_conflict from wa_lab_outbound_attempts where id=$1", [a.id])).toMatchObject({ dispatch_state: "accepted", delivery_state: "read", delivery_conflict: true });
  }
});

test("C08 seven-day deadline never infers failure, refunds usage or frees an unconfirmed flight", async () => {
  const f = await fixture(), a = await admit(f), s = await start(f.org, a.id);
  await dispatcher.query("select lf_wa_mark_unknown($1,$2)", [a.id, s.token]);
  expect((await query<{ ok: boolean }>("select observation_expires_at=started_at+interval '7 days' ok from wa_lab_outbound_attempts where id=$1", [a.id])).ok).toBe(true);
  await owner.query("update wa_lab_outbound_attempts set observation_expires_at=clock_timestamp()-interval '1 second' where id=$1", [a.id]);
  const value = await actorQuery<{ attempt: { observationExpired: boolean; dispatchState: string } }>(runtime, actor, f.org, "select lf_wa_attempt($1,$2) value", [f.org, a.id]);
  expect(value.attempt).toMatchObject({ observationExpired: true, dispatchState: "unknown" });
  expect((await query<{ used: number }>("select used from wa_lab_usage_buckets where channel_id=$1", [f.channel])).used).toBe(1);
});

test("C09 identity-less messages stay visible and blocked; parent identifier never merges contacts", async () => {
  const f = await fixture(), id = "wamid.pending." + randomUUID();
  await receive([{ ...f.update, id, bsuid: undefined }]); await receive([{ ...f.update, id, bsuid: undefined }]);
  const pending = await query<{ id: string }>("select c.id from wa_lab_conversations c join wa_lab_contacts t on t.id=c.contact_id where c.channel_id=$1 and t.identity_state='pending'", [f.channel]);
  expect((await listPage(labGate(), runtime, actor, f.org, pending.id, {})).items).toHaveLength(1);
  await expect(sendMessage(labGate(), runtime, actor, f.org, pending.id, { idempotencyKey: randomUUID(), text: "Nunca iniciar" })).rejects.toMatchObject({ code: "IDENTITY_NOT_READY" });
  const parent = "PE.ENT." + "P".repeat(128);
  for (let i = 0; i < 2; i++) await receive([{ ...f.update, id: "wamid.parent." + randomUUID(), bsuid: "PE." + randomUUID().replaceAll("-", ""), parent }]);
  expect((await query<{ n: number }>("select count(distinct contact_id)::int n from wa_lab_contact_aliases where organization_id=$1 and parent_user_id=$2", [f.org, parent])).n).toBe(2);
});

test("C12/C15 definitive simulated rejections keep a single attempt and preserve consumed quota", async () => {
  for (const code of ["SEND_REJECTED", "MESSAGING_WINDOW_CLOSED", "PROVIDER_RATE_LIMITED"] as const) {
    const f = await fixture(), key = randomUUID(); let sends = 0;
    const transport = { send: async () => { sends++; return { kind: "rejected" as const, code }; } };
    await expect(sendMessage(labGate(), runtime, actor, f.org, f.conv, { idempotencyKey: key, text: "Rechazo sintético" }, transport)).rejects.toMatchObject({ code, attemptId: expect.stringMatching(/^[a-f0-9-]{36}$/) });
    const replay = await sendMessage(labGate(), runtime, actor, f.org, f.conv, { idempotencyKey: key, text: "Rechazo sintético" }, transport);
    expect(replay.status).toBe(200); expect(replay.outcome.attempt).toMatchObject({ dispatchState: "rejected", deliveryState: "failed" }); expect(replay.outcome.quota.used).toBe(1); expect(sends).toBe(1);
  }
});

test("C22 deferred event becomes visible only after explicit admissible reprocessing", async () => {
  const f = await fixture(), future = { ...f.update, id: "wamid.future-ready." + randomUUID(), timestamp: String(Math.floor(Date.now() / 1000) + 302) };
  await receive([future]); const d = await query<{ id: string }>("select id from wa_lab_deferred_events where organization_id=$1", [f.org]);
  expect((await query<{ n: number }>("select count(*)::int n from wa_lab_messages where wamid=$1", [future.id])).n).toBe(0);
  await owner.query("select pg_sleep(greatest(0,extract(epoch from event_at-interval '5 minutes'-clock_timestamp()))+0.05) from wa_lab_deferred_events where id=$1", [d.id]); await harness.query("select lf_wa_lab_reprocess_deferred($1,'tester')", [d.id]); await harness.query("select lf_wa_lab_reprocess_deferred($1,'tester')", [d.id]);
  expect((await query<{ n: number }>("select count(*)::int n from wa_lab_messages where wamid=$1", [future.id])).n).toBe(1);
});

test("C06 inconsistent orphan callback or recipient cannot project delivery on a later acknowledgment", async () => {
  for (const extra of [{ callback: randomUUID() }, { recipient: "PE.UnrelatedSyntheticRecipient" }]) {
    const f = await fixture(), a = await admit(f), s = await start(f.org, a.id), wamid = "wamid.bad-orphan." + randomUUID();
    await receive([{ account: f.account, kind: "status", id: wamid, timestamp: String(Math.floor(Date.now() / 1000)), status: "delivered", ...extra }]);
    await finish(a.id, s.token, "accepted", wamid);
    expect((await query<{ delivery_state: string }>("select delivery_state from wa_lab_outbound_attempts where id=$1", [a.id])).delivery_state).toBe("none");
    expect((await query<{ n: number }>("select count(*)::int n from wa_lab_evidence_conflicts where subject_id=$1", [a.id])).n).toBe(1);
  }
});

test("C15 twenty completed starts exhaust only today's bucket; rejection includes server-calculated wait", async () => {
  const f = await fixture();
  await owner.query("insert into wa_lab_usage_buckets values($1,$2,(clock_timestamp() at time zone 'UTC')::date-1,20)", [f.org, f.channel]);
  let sends = 0;
  const transport = { send: async () => { sends++; return { kind: "accepted" as const, wamid: "wamid.quota." + randomUUID() }; } };
  for (let i = 0; i < 20; i++) {
    const bsuid = "PE." + randomUUID().replaceAll("-", ""); await receive([{ ...f.update, id: "wamid.quota-in." + randomUUID(), bsuid }]);
    const conv = (await owner.query("select c.id from wa_lab_conversations c join wa_lab_contact_aliases a on a.contact_id=c.contact_id where c.channel_id=$1 and a.bsuid=$2", [f.channel, bsuid])).rows[0].id;
    const result = await sendMessage(labGate(), runtime, actor, f.org, conv, { idempotencyKey: randomUUID(), text: "Respuesta cuota " + i }, transport); expect(result.outcome.quota.used).toBe(i + 1);
  }
  const input = { idempotencyKey: randomUUID(), text: "Nunca llamar al transporte" };
  for (let i = 0; i < 2; i++) await expect(sendMessage(labGate(), runtime, actor, f.org, f.conv, input, transport)).rejects.toMatchObject({ code: "LOCAL_QUOTA_EXCEEDED", status: 429, retryAfter: expect.any(Number) });
  expect(sends).toBe(20); expect((await query<{ n: number }>("select count(*)::int n from wa_lab_outbound_attempts where channel_id=$1", [f.channel])).n).toBe(20);
  expect((await query<{ n: number }>("select count(*)::int n from wa_lab_usage_buckets where channel_id=$1 and used=20", [f.channel])).n).toBe(2);
});
