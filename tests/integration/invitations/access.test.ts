import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import { organizationsRequest } from "../../../src/modules/organizations/http";
import { administrationRequest } from "../../../src/modules/organizations/admin-http";
import { invitationRequest, type InvitationResource } from "../../../src/modules/invitations/http";
import { createInvitation, hashToken } from "../../../src/modules/invitations/service";
import { createLead, pipelineMetadata } from "../../../src/modules/leads/service";
import { identityPool } from "../../../src/shared/database/runtime";
import { PRE, authCall, createLab, mailbox, origin, req, signup, tokenIn, type User } from "./lab";
let admin: Pool, runtime: Pool, lab: Awaited<ReturnType<typeof createLab>>, mail: ReturnType<typeof mailbox>, owner: User;
const METHOD: Record<InvitationResource, string> = { list: "GET", create: "POST", revoke: "PATCH", inspect: "POST", accept: "POST" };
const inv = (resource: InvitationResource, user: User | undefined, o: { org?: string; id?: string; body?: unknown; method?: string; source?: string; path?: string } = {}) =>
  invitationRequest(req(o.method ?? METHOD[resource], user?.cookie ?? "", o.body, o.path ?? "/api/test", o.source), resource, o.org ?? "", o.id ?? "");
const json = async (r: Response) => ({ status: r.status, body: await r.json() });
const invite = (org: string, user: User | undefined, email: string, role = "sales", requestId: string = randomUUID()) => inv("create", user, { org, body: { requestId, email, role } });
const accept = (user: User | undefined, token: string, requestId: string = randomUUID()) => inv("accept", user, { body: { requestId, token } });
async function org(user = owner) { await admin.query("delete from auth_attempts"); const r = await organizationsRequest(req("POST", user.cookie, { name: "Equipo invitaciones", slug: "inv-" + randomUUID().slice(0, 12), timezone: "UTC" })); expect(r.status).toBe(201); return (await r.json()).id as string; }
const join = async (id: string, user: User, role: string) => (await admin.query("insert into memberships(organization_id,user_id,role) values($1,$2,$3) returning id,version", [id, user.id, role])).rows[0] as { id: string; version: number };
/** Creates an invitation through the real HTTP path and returns its plaintext token read from the local outbox. */
async function issue(id: string, by: User, email: string, role = "sales") {
  const r = await invite(id, by, email, role); expect(r.status, JSON.stringify(await r.clone().json())).toBe(201);
  const body = await r.json(); return { id: body.result.id as string, version: body.result.version as number, token: tokenIn(mail.to(email, "invitation").at(-1)!) };
}
async function verify(user: User) { expect((await authCall("send-verification-email", user)).status).toBe(200); const m = mail.to(user.email, "verification").at(-1)!; const r = await authCall("verify-email", undefined, { token: tokenIn(m) }); expect(r.status).toBe(200); }
async function expire(id: string) { await admin.query("alter table organization_invitations disable trigger organization_invitation_guard"); try { await admin.query("update organization_invitations set expires_at=now()-interval '1 second',created_at=now()-interval '8 days' where id=$1", [id]); } finally { await admin.query("alter table organization_invitations enable trigger organization_invitation_guard"); } }
async function blockedBy(pid: number) { const end = Date.now() + 5000; while (Date.now() < end) { const r = await admin.query("select pid from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and $1=any(pg_blocking_pids(pid))", [pid]); if (r.rowCount) return; await new Promise(r => setTimeout(r, 10)); } throw Error("Expected real lock contention"); }
const count = async (sql: string, args: unknown[] = []) => (await admin.query(sql, args)).rows[0].n as number;
beforeAll(async () => {
  const text = process.env.INVITATIONS_TEST_ADMIN_URL; if (!text) throw Error("INVITATIONS_TEST_ADMIN_URL required");
  lab = await createLab({ adminUrl: text, database: "lf031_invitations_test", owner: "lf031_test_owner", runtime: "lf031_test_runtime", through: [...PRE, "invitations"] });
  admin = lab.admin; mail = mailbox();
  process.env.DATABASE_URL = lab.runtimeUrl; process.env.AUTH_SECRET = randomBytes(32).toString("hex"); process.env.APP_ORIGIN = origin;
  runtime = await identityPool(); owner = await signup("owner");
});
afterAll(async () => { await runtime?.end(); await admin?.end(); mail?.remove(); });

test("0006 leaves the invitation table private and its functions trusted, with fixed search_path and no PUBLIC execute", async () => {
  expect((await admin.query("select has_table_privilege('lf031_test_runtime','organization_invitations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') p,has_any_column_privilege('lf031_test_runtime','organization_invitations','SELECT,INSERT,UPDATE') c")).rows[0]).toEqual({ p: false, c: false });
  const rows = (await admin.query("select proname,prosecdef,proconfig,has_function_privilege('lf031_test_runtime',oid,'EXECUTE') runtime from pg_proc where pronamespace='public'::regnamespace and proname like 'lf_invitation_%' order by proname")).rows;
  expect(rows.map(r => r.proname)).toEqual(["lf_invitation_accept", "lf_invitation_create", "lf_invitation_delivery_state", "lf_invitation_guard", "lf_invitation_inspect", "lf_invitation_list", "lf_invitation_revoke"]);
  for (const row of rows) { expect(row.proconfig).toContain("search_path=pg_catalog"); expect(row.runtime).toBe(row.proname !== "lf_invitation_guard"); }
  expect(await count("select count(*)::int n from pg_proc p, lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where pronamespace='public'::regnamespace and proname like 'lf_invitation_%' and grantee=0 and privilege_type='EXECUTE'")).toBe(0);
  expect((await admin.query("select relrowsecurity r from pg_class where relname='organization_invitations'")).rows[0].r).toBe(true);
  const direct = new Pool({ connectionString: lab.runtimeUrl }); try { await expect(direct.query("select * from organization_invitations")).rejects.toMatchObject({ code: "42501" }); await expect(direct.query("insert into organization_invitations(organization_id) values(gen_random_uuid())")).rejects.toMatchObject({ code: "42501" }); } finally { await direct.end(); }
});
test("permissions: sessions, roles, outsiders, forged fields and origin", async () => {
  const id = await org(), a = await signup("admin"), s = await signup("sales"), x = await signup("stranger"), r = await signup("revoked");
  await join(id, a, "admin"); await join(id, s, "sales"); const m = await join(id, r, "sales"); await admin.query("update memberships set revoked_at=now() where id=$1", [m.id]);
  expect((await invite(id, undefined, "uno@invitations-test.invalid")).status).toBe(401);
  expect((await invite(id, s, "uno@invitations-test.invalid")).status).toBe(403);
  expect((await invite(id, x, "uno@invitations-test.invalid")).status).toBe(404);
  expect((await invite(id, r, "uno@invitations-test.invalid")).status).toBe(404);
  expect((await inv("list", s, { org: id })).status).toBe(403); expect((await inv("list", x, { org: id })).status).toBe(404);
  expect((await invite(id, a, "uno@invitations-test.invalid", "admin")).status).toBe(201); expect((await invite(id, owner, "dos@invitations-test.invalid")).status).toBe(201);
  expect((await invite(id, owner, "tres@invitations-test.invalid", "owner")).status).toBe(422);
  for (const extra of [{ invitedBy: s.id }, { userId: s.id }, { organizationId: randomUUID() }, { status: "accepted" }]) expect((await inv("create", owner, { org: id, body: { requestId: randomUUID(), email: "cuatro@invitations-test.invalid", role: "sales", ...extra } })).status).toBe(422);
  expect((await invite(id, owner, "cinco@invitations-test.invalid", "sales", randomUUID()) as Response).status).toBe(201);
  expect((await inv("create", owner, { org: id, body: { requestId: randomUUID(), email: "seis@invitations-test.invalid", role: "sales" }, source: "https://untrusted.invalid" })).status).toBe(403);
  expect((await inv("create", owner, { org: id, method: "PUT", body: {} })).status).toBe(405);
  expect((await inv("create", owner, { org: id + "x", body: {} })).status).toBe(404);
  expect(await count("select count(*)::int n from memberships where organization_id=$1", [id])).toBe(4);
});
test("tokens exist only as a hash: nothing stored, returned or audited contains the plaintext", async () => {
  const id = await org(), email = "hash@invitations-test.invalid", r = await invite(id, owner, email), text = await r.text(); expect(r.status).toBe(201);
  const token = tokenIn(mail.to(email, "invitation").at(-1)!); expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(text).not.toContain(token); expect(text).not.toMatch(/token|hash/i);
  expect((await admin.query("select token_hash from organization_invitations where organization_id=$1", [id])).rows[0].token_hash).toBe(createHash("sha256").update(token).digest("hex"));
  for (const table of ["organization_invitations", "organization_audit", "organization_admin_requests"]) expect(await count(`select count(*)::int n from ${table} t where to_jsonb(t)::text like '%'||$1||'%'`, [token])).toBe(0);
  const listing = await (await inv("list", owner, { org: id })).text(); expect(listing).not.toContain(token); expect(listing).not.toMatch(/token_hash|tokenHash/);
  expect(hashToken(token)).toBe(createHash("sha256").update(token).digest("hex"));
  const audit = await (await administrationRequest(req("GET", owner.cookie), id, "audit")).json(); expect(JSON.stringify(audit)).not.toContain(token); expect(JSON.stringify(audit)).not.toContain(email);
});
test("creation conflicts: members, revoked members, pending, normalization, expired and the pending limit", async () => {
  const id = await org(), m = await signup("member"), r = await signup("revokedm"); await join(id, m, "sales"); const rm = await join(id, r, "sales"); await admin.query("update memberships set revoked_at=now() where id=$1", [rm.id]);
  expect(await json(await invite(id, owner, m.email))).toMatchObject({ status: 409, body: { code: "ALREADY_MEMBER" } });
  expect(await json(await invite(id, owner, r.email.toUpperCase()))).toMatchObject({ status: 409, body: { code: "MEMBERSHIP_REVOKED" } });
  expect(await count("select count(*)::int n from organization_invitations where organization_id=$1", [id])).toBe(0);
  const first = await issue(id, owner, "nuevo@invitations-test.invalid");
  expect(await json(await invite(id, owner, "  NUEVO@Invitations-Test.invalid "))).toMatchObject({ status: 409, body: { code: "PENDING_EXISTS" } });
  expect((await admin.query("select email from organization_invitations where id=$1", [first.id])).rows[0].email).toBe("nuevo@invitations-test.invalid");
  await expire(first.id); const second = await invite(id, owner, "nuevo@invitations-test.invalid"); expect(second.status).toBe(201);
  expect((await admin.query("select status from organization_invitations where id=$1", [first.id])).rows[0].status).toBe("expired");
  const full = await org(); await admin.query("insert into organization_invitations(organization_id,email,role,token_hash,invited_by,expires_at) select $1,'p'||g||'@invitations-test.invalid','sales',encode(sha256(g::text::bytea),'hex'),$2,now()+interval '1 day' from generate_series(1,50) g", [full, owner.id]);
  expect(await json(await invite(full, owner, "uno-mas@invitations-test.invalid"))).toMatchObject({ status: 409, body: { code: "TOO_MANY_PENDING" } });
});
test("creation is idempotent: replay returns the receipt without a second invitation, mail or audit; changed payload conflicts; ten concurrent calls produce one", async () => {
  const id = await org(), email = "idem@invitations-test.invalid", requestId = randomUUID();
  const one = await json(await invite(id, owner, email, "sales", requestId)), two = await json(await invite(id, owner, email, "sales", requestId));
  expect([one.status, two.status]).toEqual([201, 200]); expect(two.body).toEqual(one.body);
  expect(mail.to(email, "invitation")).toHaveLength(1); expect(await count("select count(*)::int n from organization_audit where request_id=$1", [requestId])).toBe(1);
  expect(await json(await invite(id, owner, email, "admin", requestId))).toMatchObject({ status: 409, body: { code: "IDEMPOTENCY_CONFLICT" } });
  const parallel = "paralelo@invitations-test.invalid", key = randomUUID(), out = await Promise.all(Array.from({ length: 10 }, () => invite(id, owner, parallel, "sales", key)));
  expect(out.map(r => r.status).sort()).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 200, 201]); expect(mail.to(parallel, "invitation")).toHaveLength(1);
  expect(await count("select count(*)::int n from organization_invitations where organization_id=$1 and email=$2", [id, parallel])).toBe(1); expect(await count("select count(*)::int n from organization_audit where request_id=$1", [key])).toBe(1);
});
test("a failed mail hand-over or a failed audit write rolls the invitation back completely", async () => {
  const id = await org(), email = "rollback@invitations-test.invalid", saved = process.env.LOCAL_MAIL_OUTBOX_DIR!;
  delete process.env.LOCAL_MAIL_OUTBOX_DIR; try { expect(await json(await invite(id, owner, email))).toMatchObject({ status: 503, body: { code: "MAIL_UNAVAILABLE" } }); } finally { process.env.LOCAL_MAIL_OUTBOX_DIR = saved; }
  expect(await count("select count(*)::int n from organization_invitations where organization_id=$1", [id])).toBe(0); expect(await count("select count(*)::int n from organization_admin_requests where organization_id=$1", [id])).toBe(0);
  const before = mail.all().length; await admin.query("alter table organization_audit add constraint lf031_fail_audit check(organization_id<>'" + id + "'::uuid) not valid");
  try { await expect(createInvitation(runtime, owner.id, id, { requestId: randomUUID(), email, role: "sales" })).rejects.toMatchObject({ code: "23514" }); } finally { await admin.query("alter table organization_audit drop constraint lf031_fail_audit"); }
  expect(await count("select count(*)::int n from organization_invitations where organization_id=$1", [id])).toBe(0); expect(await count("select count(*)::int n from organization_admin_requests where organization_id=$1", [id])).toBe(0); expect(mail.all().length).toBe(before);
  expect((await invite(id, owner, email)).status).toBe(201);
});
test("listing is tenant bound, paginated, side-effect free and revealed only to owner/admin", async () => {
  const id = await org(), other = await org(), s = await signup("lsales"); await join(id, s, "sales");
  for (const n of ["a", "b", "c"]) await issue(id, owner, `${n}@invitations-test.invalid`); await issue(other, owner, "otra@invitations-test.invalid");
  const before = await count("select (select count(*) from organization_audit)::int+(select count(*) from auth_attempts)::int n");
  const seen: string[] = []; let cursor: string | null = null; do { const p: { status: number; body: { items: { id: string; email: string }[]; nextCursor: string | null } } = await json(await inv("list", owner, { org: id, path: "/api/test?limit=1" + (cursor ? "&cursor=" + cursor : "") })); expect(p.status).toBe(200); seen.push(...p.body.items.map(i => i.id)); cursor = p.body.nextCursor; } while (cursor);
  expect(seen).toEqual((await admin.query("select id from organization_invitations where organization_id=$1 order by created_at desc,id desc", [id])).rows.map(r => r.id));
  const first = await json(await inv("list", owner, { org: id, path: "/api/test?limit=1" })); expect(await json(await inv("list", owner, { org: other, path: "/api/test?cursor=" + first.body.nextCursor }))).toMatchObject({ status: 422 });
  expect((await inv("list", s, { org: id })).status).toBe(403); expect((await inv("list", owner, { org: id, path: "/api/test?unknown=1" })).status).toBe(422);
  expect(await count("select (select count(*) from organization_audit)::int+(select count(*) from auth_attempts)::int n")).toBe(before);
});
test("revocation: versions, replays, states, tenant and audit", async () => {
  const id = await org(), other = await org(), a = await issue(id, owner, "rev@invitations-test.invalid"), key = randomUUID();
  const revoke = (o: string, user: User, invitation: string, version: number, requestId = randomUUID()) => inv("revoke", user, { org: o, id: invitation, body: { requestId, version, action: "revoke" } });
  expect((await revoke(other, owner, a.id, a.version)).status).toBe(404);
  expect(await json(await revoke(id, owner, a.id, a.version + 1))).toMatchObject({ status: 409, body: { code: "VERSION_CONFLICT" } });
  const one = await json(await revoke(id, owner, a.id, a.version, key)), two = await json(await revoke(id, owner, a.id, a.version, key)); expect(one.status).toBe(200); expect(two.body).toEqual(one.body); expect(one.body.result).toMatchObject({ status: "revoked", version: 2 });
  expect(await count("select count(*)::int n from organization_audit where request_id=$1", [key])).toBe(1);
  expect(await json(await revoke(id, owner, a.id, 2))).toMatchObject({ status: 409, body: { code: "INVALID_STATE" } });
  expect(await json(await accept(await signup("late"), a.token))).toMatchObject({ status: 409 });
  const audit = JSON.stringify(await (await administrationRequest(req("GET", owner.cookie), id, "audit")).json()); expect(audit).toContain("invitation.revoked"); expect(audit).toContain("invitation.created");
  expect((await administrationRequest(req("GET", owner.cookie), id, "audit")).status).toBe(200);
});
test("accepting needs an authenticated, verified, matching account; the invitation grants nothing before that", async () => {
  const id = await org(), guest = await signup("guest"), { token } = await issue(id, owner, guest.email, "admin");
  expect(await count("select count(*)::int n from memberships where organization_id=$1 and user_id=$2", [id, guest.id])).toBe(0);
  expect((await accept(undefined, token)).status).toBe(401);
  expect(await json(await accept(guest, token))).toMatchObject({ status: 403, body: { code: "EMAIL_NOT_VERIFIED" } });
  expect((await json(await inv("inspect", guest, { body: { token } }))).body).toMatchObject({ role: "admin", status: "pending", recipientMatches: true, emailVerified: false, organizationName: "Equipo invitaciones" });
  expect((await admin.query('select "emailVerified" v from "user" where id=$1', [guest.id])).rows[0].v).toBe(false);
  await verify(guest);
  expect((await admin.query('select "emailVerified" v from "user" where id=$1', [guest.id])).rows[0].v).toBe(true);
  const ok = await json(await accept(guest, token)); expect(ok.status).toBe(200); expect(ok.body.result).toMatchObject({ organizationId: id, role: "admin" });
  expect((await admin.query("select role,revoked_at from memberships where organization_id=$1 and user_id=$2", [id, guest.id])).rows).toEqual([{ role: "admin", revoked_at: null }]);
  expect((await admin.query("select status,accepted_by from organization_invitations where organization_id=$1", [id])).rows[0]).toEqual({ status: "accepted", accepted_by: guest.id });
  expect((await admin.query("select actor_user_id from organization_audit where organization_id=$1 and action='invitation.accepted'", [id])).rows).toEqual([{ actor_user_id: guest.id }]);
  const stage = (await pipelineMetadata(runtime, guest.id, id)).stages[0].id; expect((await createLead(runtime, guest.id, id, { name: "Primer prospecto", stageId: stage, email: null, phoneE164: null, source: null, assignedUserId: null })).id).toBeTruthy();
  expect(await json(await accept(guest, token))).toMatchObject({ status: 409, body: { code: "TOKEN_USED" } });
});
test("a different or unverified account, and a bad token, are rejected without leaking the recipient", async () => {
  const id = await org(), intended = await signup("intended"), other = await signup("other"), { token } = await issue(id, owner, intended.email); await verify(other);
  const wrong = await json(await accept(other, token)); expect(wrong).toMatchObject({ status: 403, body: { code: "RECIPIENT_MISMATCH" } }); expect(JSON.stringify(wrong.body)).not.toContain(intended.email);
  expect((await json(await inv("inspect", other, { body: { token } }))).body).toMatchObject({ recipientMatches: false });
  expect(await count("select count(*)::int n from memberships where organization_id=$1", [id])).toBe(1);
  for (const bad of ["x", "A".repeat(43), randomBytes(32).toString("base64url"), randomBytes(48).toString("base64url")]) expect((await accept(other, bad)).status).toBe(404);
  expect((await inv("accept", other, { body: { requestId: randomUUID(), token, extra: 1 } })).status).toBe(422);
  expect((await inv("accept", other, { body: { token } })).status).toBe(422);
});
test("an expired or revoked token fails, an expiry race resolves at the lock and a used token cannot be reused", async () => {
  const id = await org(), u = await signup("late"), v = await signup("v2"); await verify(u); await verify(v);
  const old = await issue(id, owner, u.email); await expire(old.id);
  expect(await json(await accept(u, old.token))).toMatchObject({ status: 409, body: { code: "EXPIRED" } }); expect((await json(await inv("inspect", u, { body: { token: old.token } }))).body.status).toBe("expired");
  expect((await json(await inv("list", owner, { org: id }))).body.items[0].status).toBe("expired");
  const raced = await issue(id, owner, v.email), c = await admin.connect(); let attempt: Promise<Response> | undefined;
  try { await c.query("begin"); await c.query("select id from organizations where id=$1 for update", [id]); const pid = (await c.query("select pg_backend_pid() pid")).rows[0].pid;
    attempt = accept(v, raced.token); await blockedBy(pid);
    await c.query("alter table organization_invitations disable trigger organization_invitation_guard"); await c.query("update organization_invitations set expires_at=now()-interval '1 second',created_at=now()-interval '8 days' where id=$1", [raced.id]); await c.query("alter table organization_invitations enable trigger organization_invitation_guard"); await c.query("commit");
    expect(await json(await attempt)).toMatchObject({ status: 409, body: { code: "EXPIRED" } }); } finally { await c.query("rollback"); c.release(); await attempt; }
  expect(await count("select count(*)::int n from memberships where organization_id=$1 and user_id=$2", [id, v.id])).toBe(0);
});
test("revocation and acceptance race in both orders and exactly one wins", async () => {
  const id = await org(), u = await signup("race1"), w = await signup("race2"); await verify(u); await verify(w);
  const first = await issue(id, owner, u.email), second = await issue(id, owner, w.email);
  const hold = async (user: User, sql: string, params: unknown[]) => { const c = await admin.connect(); await c.query("begin"); await c.query("select set_config('app.user_id',$1,true)", [user.id]); await c.query(sql, params); return c; };
  // revocation first: the acceptance waits for the organization lock and then sees REVOKED
  let c = await hold(owner, "select lf_invitation_revoke($1,$2,$3::jsonb)", [id, randomUUID(), JSON.stringify({ invitationId: first.id, version: first.version })]); let waiting: Promise<Response> | undefined;
  try { waiting = accept(u, first.token); await blockedBy((await c.query("select pg_backend_pid() pid")).rows[0].pid); await c.query("commit"); expect(await json(await waiting)).toMatchObject({ status: 409, body: { code: "REVOKED" } }); } finally { await c.query("rollback"); c.release(); await waiting; }
  // acceptance first: the revocation, holding the version it saw, waits and then finds the invitation already changed
  c = await hold(w, "select lf_invitation_accept($1,$2)", [randomUUID(), hashToken(second.token)]); let revoking: Promise<Response> | undefined;
  try { revoking = inv("revoke", owner, { org: id, id: second.id, body: { requestId: randomUUID(), version: second.version, action: "revoke" } }); await blockedBy((await c.query("select pg_backend_pid() pid")).rows[0].pid); await c.query("commit"); expect(await json(await revoking)).toMatchObject({ status: 409, body: { code: "VERSION_CONFLICT" } }); } finally { await c.query("rollback"); c.release(); await revoking; }
  expect(await json(await inv("revoke", owner, { org: id, id: second.id, body: { requestId: randomUUID(), version: second.version + 1, action: "revoke" } }))).toMatchObject({ status: 409, body: { code: "ALREADY_ACCEPTED" } });
  expect(await count("select count(*)::int n from memberships where organization_id=$1 and user_id=any($2)", [id, [u.id, w.id]])).toBe(1);
});
test("concurrent acceptances: the same key repeats the receipt, different keys let exactly one win", async () => {
  const id = await org(), u = await signup("conc1"), w = await signup("conc2"); await verify(u); await verify(w);
  const same = await issue(id, owner, u.email), key = randomUUID(), repeated = await Promise.all(Array.from({ length: 10 }, () => accept(u, same.token, key)));
  expect(repeated.map(r => r.status)).toEqual(Array(10).fill(200)); expect(await count("select count(*)::int n from memberships where organization_id=$1 and user_id=$2", [id, u.id])).toBe(1); expect(await count("select count(*)::int n from organization_audit where request_id=$1", [key])).toBe(1);
  const diff = await issue(id, owner, w.email), results = await Promise.all(Array.from({ length: 10 }, () => accept(w, diff.token)));
  expect(results.map(r => r.status).sort()).toEqual([200, 409, 409, 409, 409, 409, 409, 409, 409, 409]); expect(await count("select count(*)::int n from memberships where organization_id=$1 and user_id=$2", [id, w.id])).toBe(1);
  expect(await json(await accept(u, same.token))).toMatchObject({ status: 409, body: { code: "TOKEN_USED" } });
});
test("the inviter's authority is rechecked at acceptance, with an explicit policy", async () => {
  const id = await org(), a = await signup("inviter"), u = await signup("target"), w = await signup("target2"); const am = await join(id, a, "admin"); await verify(u); await verify(w);
  const one = await issue(id, a, u.email), two = await issue(id, a, w.email);
  await admin.query("update memberships set role='sales' where id=$1", [am.id]); expect(await json(await accept(u, one.token))).toMatchObject({ status: 409, body: { code: "INVITER_NOT_AUTHORIZED" } });
  await admin.query("update memberships set role='admin',revoked_at=now() where id=$1", [am.id]); expect(await json(await accept(w, two.token))).toMatchObject({ status: 409, body: { code: "INVITER_NOT_AUTHORIZED" } });
  expect(await count("select count(*)::int n from memberships where organization_id=$1 and user_id=any($2)", [id, [u.id, w.id]])).toBe(0);
  expect((await admin.query("select status from organization_invitations where id=any($1) order by id", [[one.id, two.id]])).rows.every(r => r.status === "pending")).toBe(true);
  await admin.query("update memberships set revoked_at=null where id=$1", [am.id]); expect((await accept(w, two.token)).status).toBe(200);
});
test("existing and revoked members are never overwritten or silently restored", async () => {
  const id = await org(), u = await signup("exist"), w = await signup("revok"); await verify(u); await verify(w);
  const one = await issue(id, owner, u.email, "admin"), two = await issue(id, owner, w.email, "admin");
  await join(id, u, "sales"); const wm = await join(id, w, "sales"); await admin.query("update memberships set revoked_at=now() where id=$1", [wm.id]);
  expect(await json(await accept(u, one.token))).toMatchObject({ status: 409, body: { code: "ALREADY_MEMBER" } }); expect(await json(await accept(w, two.token))).toMatchObject({ status: 409, body: { code: "MEMBERSHIP_REVOKED" } });
  const state = async (user: User) => (await admin.query("select role,revoked_at is not null r from memberships where organization_id=$1 and user_id=$2", [id, user.id])).rows;
  expect(await state(u)).toEqual([{ role: "sales", r: false }]); expect(await state(w)).toEqual([{ role: "sales", r: true }]);
  expect(await count("select count(*)::int n from organization_invitations where organization_id=$1 and status='pending'", [id])).toBe(2);
});
test("a failed audit write rolls the acceptance back; organizations A and B stay isolated", async () => {
  const a = await org(), b = await org(), u = await signup("iso"), x = await signup("bowner"); await verify(u); await verify(x); await join(b, x, "owner");
  const ia = await issue(a, owner, u.email), ib = await issue(b, x, "otro-b@invitations-test.invalid");
  await admin.query("alter table organization_audit add constraint lf031_fail_accept check(action<>'invitation.accepted') not valid");
  try { await expect(inv("accept", u, { body: { requestId: randomUUID(), token: ia.token } }).then(r => r.status)).resolves.toBe(503); } finally { await admin.query("alter table organization_audit drop constraint lf031_fail_accept"); }
  expect(await count("select count(*)::int n from memberships where organization_id=$1 and user_id=$2", [a, u.id])).toBe(0); expect(await count("select count(*)::int n from organization_invitations where id=$1 and status='pending'", [ia.id])).toBe(1);
  expect((await inv("list", x, { org: a })).status).toBe(404); expect((await inv("revoke", x, { org: a, id: ia.id, body: { requestId: randomUUID(), version: 1, action: "revoke" } })).status).toBe(404);
  expect((await inv("revoke", owner, { org: a, id: ib.id, body: { requestId: randomUUID(), version: 1, action: "revoke" } })).status).toBe(404);
  expect((await json(await inv("list", x, { org: b }))).body.items.map((i: { email: string }) => i.email)).toEqual(["otro-b@invitations-test.invalid"]);
  expect((await accept(u, ia.token)).status).toBe(200); expect(await count("select count(*)::int n from memberships where organization_id=$1 and user_id=$2", [b, u.id])).toBe(0);
});
test("verification uses Better Auth only: closed without the local adapter, limited, and no HTTP mailbox", async () => {
  const u = await signup("noadapter"), saved = process.env.LOCAL_MAIL_OUTBOX_DIR!, before = mail.all().length;
  delete process.env.LOCAL_MAIL_OUTBOX_DIR; try { expect((await authCall("send-verification-email", u)).status).toBe(404); } finally { process.env.LOCAL_MAIL_OUTBOX_DIR = saved; }
  expect(mail.all().length).toBe(before); expect((await admin.query('select "emailVerified" v from "user" where id=$1', [u.id])).rows[0].v).toBe(false);
  expect((await authCall("send-verification-email", undefined)).status).toBe(401);
  expect((await authCall("verify-email", undefined, { token: "x".repeat(30) })).status).toBe(422); expect((await authCall("verify-email", undefined, { token: "abc" })).status).toBe(422);
  expect((await handleGet("/api/auth/verify-email?token=" + "x".repeat(30))).status).toBe(404);
  await admin.query("delete from auth_attempts"); const w = await signup("limited"); const codes: number[] = []; for (let i = 0; i < 6; i++) codes.push((await authCall("send-verification-email", w)).status);
  expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
  const good = tokenIn(mail.to(w.email, "verification").at(-1)!), tampered = good.slice(0, -3) + (good.endsWith("aaa") ? "bbb" : "aaa"); expect((await authCall("verify-email", undefined, { token: tampered })).status).toBe(422);
  expect((await admin.query('select "emailVerified" v from "user" where id=$1', [w.id])).rows[0].v).toBe(false);
  expect((await authCall("verify-email", undefined, { token: good })).status).toBe(200); expect((await admin.query('select "emailVerified" v from "user" where id=$1', [w.id])).rows[0].v).toBe(true);
  await admin.query("delete from auth_attempts"); expect(await json(await authCall("send-verification-email", w))).toMatchObject({ status: 200, body: { alreadyVerified: true } });
});
async function handleGet(path: string) { const { handleAuth } = await import("../../../src/modules/identity/http"); return handleAuth(new Request(origin + path, { method: "GET" })); }
