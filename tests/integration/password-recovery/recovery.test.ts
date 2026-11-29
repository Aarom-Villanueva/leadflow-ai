import { createHash, randomBytes } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import { basename } from "node:path";
import { handleAuth } from "../../../src/modules/identity/http";
import { identityPool } from "../../../src/shared/database/runtime";
import { authCall, createLab, mailbox, origin, req, signup, tokenIn, type User } from "../invitations/lab";
// LF-032 against Better Auth 1.7.18 and a disposable PostgreSQL: the real HTTP boundary, the real local outbox and the real database.
vi.mock("node:fs", async importOriginal => { const actual = await importOriginal<typeof import("node:fs")>(); return { ...actual, writeFileSync: vi.fn(actual.writeFileSync) }; });
let admin: Pool, runtime: Pool, lab: Awaited<ReturnType<typeof createLab>>, mail: ReturnType<typeof mailbox>;
const PASSWORD = "Synthetic-invitation-password-031!", NEW = "Nueva-contrasena-sintetica-032!", OTHER = "Otra-contrasena-sintetica-032!!";
const json = async (r: Response) => ({ status: r.status, body: await r.json() });
const request = (email: string) => authCall("request-password-reset", undefined, { email });
const reset = (token: string, newPassword: string) => authCall("reset-password", undefined, { token, newPassword });
const signIn = (email: string, password: string) => authCall("sign-in/email", undefined, { email, password });
const session = async (user: User) => (await handleAuth(new Request(origin + "/api/auth/get-session", { headers: { cookie: user.cookie } }))).json();
const resetToken = (email: string) => tokenIn(mail.to(email, "password-reset").at(-1)!);
const hashed = (token: string) => createHash("sha256").update("reset-password:" + token).digest("base64url");
const count = async (sql: string, args: unknown[] = []) => (await admin.query(sql, args)).rows[0].n as number;
const fresh = () => admin.query("delete from auth_attempts");
async function secondSession(user: User): Promise<User> { const r = await signIn(user.email, PASSWORD); expect(r.status).toBe(200); return { ...user, cookie: r.headers.getSetCookie().map(v => v.split(";")[0]).join("; ") }; }
beforeAll(async () => {
  const text = process.env.PASSWORD_RECOVERY_TEST_ADMIN_URL; if (!text) throw Error("PASSWORD_RECOVERY_TEST_ADMIN_URL required");
  lab = await createLab({ adminUrl: text, database: "lf032_recovery_test", owner: "lf032_test_owner", runtime: "lf032_test_runtime", through: ["identity"] });
  admin = lab.admin; mail = mailbox(); process.env.DATABASE_URL = lab.runtimeUrl; process.env.AUTH_SECRET = randomBytes(32).toString("hex"); process.env.APP_ORIGIN = origin; runtime = await identityPool();
});
afterAll(async () => { await runtime?.end(); await admin?.end(); mail?.remove(); });

test("complete recovery: the token is stored only as a hash, the old password and every session stop working and the new password signs in", async () => {
  await fresh(); const u = await signup("recupera"), second = await secondSession(u);
  expect((await session(u))?.user?.id).toBe(u.id); expect((await session(second))?.user?.id).toBe(u.id);
  const asked = await json(await request(u.email)); expect(asked.status).toBe(200); expect(JSON.stringify(asked.body)).not.toContain(u.email);
  const message = mail.to(u.email, "password-reset").at(-1)!; expect(message.text).toContain("/reset-password#token="); const token = tokenIn(message); expect(token).toMatch(/^[A-Za-z0-9]{24}$/);
  const rows = (await admin.query('select identifier,"expiresAt"-now() > interval \'55 minutes\' fresh from "verification" where "value"=$1', [u.id])).rows; expect(rows).toEqual([{ identifier: hashed(token), fresh: true }]);
  for (const table of ["verification", "session", "account", '"user"']) expect(await count(`select count(*)::int n from ${table} t where to_jsonb(t)::text like '%'||$1||'%'`, [token])).toBe(0);
  expect(await json(await reset(token, NEW))).toMatchObject({ status: 200, body: { status: true } });
  expect(await session(u)).toBeNull(); expect(await session(second)).toBeNull(); expect(await count('select count(*)::int n from "session" where "userId"=$1', [u.id])).toBe(0);
  expect((await signIn(u.email, PASSWORD)).status).toBe(401); expect((await signIn(u.email, NEW)).status).toBe(200);
  expect(await count('select count(*)::int n from "verification" where "value"=$1', [u.id])).toBe(0);
});
test("the public answer is identical for existing and non-existing addresses and takes at least the minimum time", async () => {
  await fresh(); const u = await signup("existe"), started = Date.now(), existing = await json(await request(u.email)), mid = Date.now(), missing = await json(await request("no-existe-" + randomBytes(4).toString("hex") + "@invitations-test.invalid")), end = Date.now();
  expect(existing).toEqual(missing); expect(mid - started).toBeGreaterThanOrEqual(390); expect(end - mid).toBeGreaterThanOrEqual(390);
  expect(mail.to(u.email, "password-reset")).toHaveLength(1);
});
test("invalid, expired and reused tokens are rejected without changing anything, and a token only changes its own account", async () => {
  await fresh(); const u = await signup("tokens"), other = await signup("ajena"); await request(u.email); const token = resetToken(u.email);
  for (const bad of ["x", "A".repeat(23), "A".repeat(25), "a-b_c".repeat(5), randomBytes(18).toString("base64").replace(/[^A-Za-z0-9]/g, "a").slice(0, 24)]) expect(await json(await reset(bad, NEW))).toMatchObject({ status: 422, body: { code: "INVALID_TOKEN" } });
  await admin.query('update "verification" set "expiresAt"=now()-interval \'1 second\' where identifier=$1', [hashed(token)]);
  expect(await json(await reset(token, NEW))).toMatchObject({ status: 422, body: { code: "INVALID_TOKEN" } }); expect((await signIn(u.email, PASSWORD)).status).toBe(200);
  await fresh(); await request(u.email); const live = resetToken(u.email); expect((await reset(live, NEW)).status).toBe(200);
  expect(await json(await reset(live, OTHER))).toMatchObject({ status: 422, body: { code: "INVALID_TOKEN" } }); expect((await signIn(u.email, NEW)).status).toBe(200); expect((await signIn(u.email, OTHER)).status).toBe(401);
  expect((await signIn(other.email, PASSWORD)).status).toBe(200);
});
test("a confirmed change invalidates the other outstanding links of the account; the password policy is checked before the token is spent", async () => {
  await fresh(); const u = await signup("varios"); await request(u.email); const first = resetToken(u.email); await request(u.email); const second = resetToken(u.email); expect(second).not.toBe(first);
  expect(await json(await reset(first, "corta"))).toMatchObject({ status: 422, body: { code: "INVALID_PASSWORD" } }); expect(await json(await reset(first, "x".repeat(129)))).toMatchObject({ status: 422, body: { code: "INVALID_PASSWORD" } });
  expect((await reset(first, NEW)).status).toBe(200); expect(await json(await reset(second, OTHER))).toMatchObject({ status: 422, body: { code: "INVALID_TOKEN" } }); expect((await signIn(u.email, NEW)).status).toBe(200);
});
test("concurrent confirmations with one token: exactly one wins and the final password is the winner's", async () => {
  await fresh(); const u = await signup("concurrente"); await request(u.email); const token = resetToken(u.email), candidates = Array.from({ length: 5 }, (_, i) => `Candidata-sintetica-${i}-032!`); // the confirmation limit is 5 per token and minute
  const out = await Promise.all(candidates.map(p => reset(token, p))), statuses = out.map(r => r.status); expect(statuses.filter(s => s === 200)).toHaveLength(1); expect(statuses.filter(s => s === 422)).toHaveLength(4);
  const winner = candidates[statuses.indexOf(200)]; await fresh(); for (const p of candidates) expect((await signIn(u.email, p)).status, p).toBe(p === winner ? 200 : 401);
});
test("concurrent requests are limited per address; each delivered link is distinct and usable once", async () => {
  await fresh(); const u = await signup("solicitudes"), out = await Promise.all(Array.from({ length: 5 }, () => request(u.email)));
  expect(out.map(r => r.status).sort()).toEqual([200, 200, 200, 429, 429]); const tokens = mail.to(u.email, "password-reset").map(tokenIn); expect(new Set(tokens).size).toBe(3);
  expect(await count('select count(*)::int n from "verification" where "value"=$1', [u.id])).toBe(3);
});
test("abuse and input limits: origin, size, strict keys, malformed input, confirmation limit and no GET routes", async () => {
  await fresh(); const u = await signup("limites");
  expect((await handleAuth(req("POST", "", { email: u.email }, "/api/auth/request-password-reset", "https://untrusted.invalid"))).status).toBe(403);
  expect((await handleAuth(req("POST", "", { token: "A".repeat(24), newPassword: NEW }, "/api/auth/reset-password", "https://untrusted.invalid"))).status).toBe(403);
  expect((await authCall("request-password-reset", undefined, { email: "a".repeat(9000) + "@b.co" })).status).toBe(422);
  for (const body of [{}, { email: u.email, redirectTo: "https://evil.invalid" }, { email: 1 }, { email: "sin-arroba" }, ["a"], { email: u.email, extra: 1 }]) expect((await authCall("request-password-reset", undefined, body)).status, JSON.stringify(body)).toBe(422);
  for (const body of [{ token: "A".repeat(24) }, { token: "A".repeat(24), newPassword: NEW, callbackURL: "/" }, { token: 1, newPassword: NEW }, { token: "A".repeat(24), newPassword: 5 }]) expect((await authCall("reset-password", undefined, body)).status, JSON.stringify(body)).toBe(422);
  expect((await handleAuth(new Request(origin + "/api/auth/request-password-reset", { method: "POST", headers: { origin, "content-type": "application/json" }, body: "no es json" }))).status).toBe(422);
  const codes: number[] = []; for (let i = 0; i < 6; i++) codes.push((await reset("B".repeat(24), NEW)).status); expect(codes).toEqual([422, 422, 422, 422, 422, 429]);
  await request(u.email); expect((await handleAuth(new Request(origin + "/api/auth/reset-password/" + resetToken(u.email), { method: "GET" }))).status).toBe(404);
  await fresh(); expect((await request(u.email)).status).toBe(200); expect((await request(u.email)).status).toBe(200); expect((await request(u.email)).status).toBe(200); expect((await request(u.email)).status).toBe(429);
});
test("delivery failures: an unavailable adapter is reported equally for every address; a failed write for an existing account keeps the public answer", async () => {
  await fresh(); const u = await signup("entrega"), saved = process.env.LOCAL_MAIL_OUTBOX_DIR!;
  const pub = async (r: Response) => { const { status, body } = await json(r); return { status, code: body.code, message: body.message }; };
  delete process.env.LOCAL_MAIL_OUTBOX_DIR; try { expect(await pub(await request(u.email))).toEqual(await pub(await request("nadie@invitations-test.invalid"))); expect((await request(u.email)).status).toBe(404); } finally { process.env.LOCAL_MAIL_OUTBOX_DIR = saved; }
  await fresh(); const missing = await json(await request("nadie2@invitations-test.invalid"));
  const real = vi.mocked(fs.writeFileSync).getMockImplementation()!; let armed = true; vi.mocked(fs.writeFileSync).mockImplementation((path, data, options) => { if (armed && String(path).startsWith(mail.dir) && basename(String(path)).endsWith(".json")) { armed = false; throw Object.assign(new Error("EIO"), { code: "EIO" }); } return real(path, data, options); });
  try { expect(await json(await request(u.email))).toEqual(missing); } finally { vi.mocked(fs.writeFileSync).mockImplementation(real); }
  expect(mail.to(u.email, "password-reset")).toHaveLength(0); expect((await signIn(u.email, PASSWORD)).status).toBe(200);
});
test("a database failure during the confirmation changes nothing and leaves the token usable", async () => {
  await fresh(); const u = await signup("fallo-base"), live = await secondSession(u); await request(u.email); const token = resetToken(u.email);
  await admin.query(`create function lf032_fail_account() returns trigger language plpgsql as $$begin raise exception 'synthetic failure' using errcode='23514'; end;$$; create trigger lf032_fail_account before update on "account" for each row when (new."userId"='${u.id}') execute function lf032_fail_account()`);
  try { expect((await reset(token, NEW)).status).toBe(503); } finally { await admin.query('drop trigger lf032_fail_account on "account"; drop function lf032_fail_account()'); }
  expect((await signIn(u.email, PASSWORD)).status).toBe(200); expect((await session(live))?.user?.id).toBe(u.id); expect(await count('select count(*)::int n from "verification" where identifier=$1', [hashed(token)])).toBe(1);
  expect((await reset(token, NEW)).status).toBe(200); expect((await signIn(u.email, NEW)).status).toBe(200);
});
test("a lost confirmation response: repeating the same request cannot be told apart from an invalid link, so the screen keeps it uncertain", async () => {
  await fresh(); const u = await signup("perdida"); await request(u.email); const token = resetToken(u.email);
  expect((await reset(token, NEW)).status).toBe(200);
  expect(await json(await reset(token, NEW))).toMatchObject({ status: 422, body: { code: "INVALID_TOKEN" } }); expect((await signIn(u.email, NEW)).status).toBe(200);
});

// Contract v2 (Codex review): resets of one account are serialized among themselves and against sign-in. The account row is held by a separate
// administrator transaction so both operations reach a known point; pg_stat_activity shows when both are blocked, then the row is released.
async function holdAccount(userId: string) {
  const client = await admin.connect(); await client.query("begin"); await client.query('select 1 from "account" where "userId"=$1 for update', [userId]);
  return async () => { await client.query("commit"); client.release(); };
}
const blocked = () => count("select count(*)::int n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'");
async function until(condition: () => Promise<boolean> | boolean, ms = 5000) { const end = Date.now() + ms; while (Date.now() < end) { if (await condition()) return true; await new Promise(r => setTimeout(r, 25)); } return false; }
test("two different links of one account confirmed concurrently: one change at most, the other link is rejected and every earlier session is revoked", async () => {
  await fresh(); const u = await signup("dos-enlaces"), earlier = await secondSession(u); await request(u.email); const first = resetToken(u.email); await request(u.email); const second = resetToken(u.email);
  const release = await holdAccount(u.id);
  let a: Promise<Response>, b: Promise<Response>;
  try {
    a = reset(first, NEW); expect(await until(async () => await blocked() >= 1)).toBe(true);
    b = reset(second, OTHER); expect(await until(async () => await blocked() >= 2)).toBe(true);
  } finally { await release(); }
  const out = await Promise.all([a!, b!].map(p => p.then(json)));
  expect(out.map(o => o.status).sort()).toEqual([200, 422]); expect(out.find(o => o.status === 422)!.body.code).toBe("INVALID_TOKEN");
  const [winner, loser] = out[0].status === 200 ? [NEW, OTHER] : [OTHER, NEW]; await fresh();
  expect((await signIn(u.email, winner)).status).toBe(200); expect((await signIn(u.email, loser)).status).toBe(401); expect((await signIn(u.email, PASSWORD)).status).toBe(401);
  expect(await session(u)).toBeNull(); expect(await session(earlier)).toBeNull(); expect(await count('select count(*)::int n from "verification" where "value"=$1', [u.id])).toBe(0);
});
test("a sign-in with the previous password concurrent with a confirmed change leaves no surviving session", async () => {
  await fresh(); const u = await signup("login-concurrente"); await request(u.email); const token = resetToken(u.email);
  const release = await holdAccount(u.id); let changed: Promise<Response>, login: Promise<Response>, settled = false;
  try {
    changed = reset(token, NEW); expect(await until(async () => await blocked() >= 1)).toBe(true);
    login = signIn(u.email, PASSWORD); void login.then(() => { settled = true; }, () => { settled = true; });
    await until(async () => settled || await blocked() >= 2, 2000);
  } finally { await release(); }
  expect((await changed!).status).toBe(200); const answer = await login!;
  expect(answer.status).toBe(401); expect(await count('select count(*)::int n from "session" where "userId"=$1', [u.id])).toBe(0);
  expect((await signIn(u.email, NEW)).status).toBe(200);
});
