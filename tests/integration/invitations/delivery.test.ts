import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readdirSync, rmSync, utimesSync } from "node:fs";
import { basename, join } from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import { organizationsRequest } from "../../../src/modules/organizations/http";
import { invitationRequest } from "../../../src/modules/invitations/http";
import { createInvitation, createInvitation as create, hashToken, revokeInvitation, sweepPreparedInvitations } from "../../../src/modules/invitations/service";
import { administrationMutate } from "../../../src/modules/organizations/admin-service";
import { digest } from "../../../src/modules/identity/local-mail";
import { identityPool } from "../../../src/shared/database/runtime";
import { PRE, createLab, mailbox, origin, req, signup, tokenIn, type User } from "./lab";
// Local delivery against the real modules and PostgreSQL: delivery faults are injected at the file system (the rename that publishes) and at COMMIT (a deferred constraint).
vi.mock("node:fs", async importOriginal => { const actual = await importOriginal<typeof import("node:fs")>(); return { ...actual, linkSync: vi.fn(actual.linkSync) }; });
let admin: Pool, runtime: Pool, lab: Awaited<ReturnType<typeof createLab>>, mail: ReturnType<typeof mailbox>, owner: User;
const FAIL = "commitfail@invitations-test.invalid";
const staged = () => { const dir = join(mail.dir, "staging"); return existsSync(dir) ? readdirSync(dir) : []; };
const count = async (sql: string, args: unknown[] = []) => (await admin.query(sql, args)).rows[0].n as number;
async function org() { await admin.query("delete from auth_attempts"); const r = await organizationsRequest(req("POST", owner.cookie, { name: "Equipo entrega", slug: "ent-" + randomUUID().slice(0, 12), timezone: "UTC" })); expect(r.status).toBe(201); return (await r.json()).id as string; }
/** Fails the next PUBLICATION only (the hard link into the outbox); staging, which also links, is left untouched. */
const failRename = () => { const real = vi.mocked(fs.linkSync).getMockImplementation()!; let armed = true; vi.mocked(fs.linkSync).mockImplementation((from, to) => { if (armed && basename(String(to)).startsWith("invitation-")) { armed = false; throw Object.assign(new Error("EIO"), { code: "EIO" }); } return real(from, to); }); };
const hashOf = async (email: string) => (await admin.query("select token_hash from organization_invitations where email=$1", [email])).rows[0]?.token_hash as string | undefined;
beforeAll(async () => {
  const text = process.env.INVITATIONS_TEST_ADMIN_URL; if (!text) throw Error("INVITATIONS_TEST_ADMIN_URL required"); const url = new URL(text); url.pathname = "/lf031_delivery_test";
  lab = await createLab({ adminUrl: url.toString(), database: "lf031_delivery_test", owner: "lf031d_owner", runtime: "lf031d_runtime", through: [...PRE, "invitations"] });
  admin = lab.admin; mail = mailbox(); process.env.DATABASE_URL = lab.runtimeUrl; process.env.AUTH_SECRET = randomBytes(32).toString("hex"); process.env.APP_ORIGIN = origin;
  runtime = await identityPool(); owner = await signup("owner");
  await admin.query(`create function lf031_commit_fail() returns trigger language plpgsql as $$begin if new.email='${FAIL}' then raise exception 'synthetic commit failure' using errcode='23514'; end if; return null; end;$$`);
});
afterAll(async () => { await runtime?.end(); await admin?.end(); mail?.remove(); await lab?.drop(); });
const arm = () => admin.query("create constraint trigger lf031_commit_fail after insert on organization_invitations deferrable initially deferred for each row execute function lf031_commit_fail()");
const disarm = () => admin.query("drop trigger if exists lf031_commit_fail on organization_invitations");

test("a failing COMMIT publishes nothing; the same key then yields exactly one mail whose token matches the stored hash", async () => {
  const id = await org(), requestId = randomUUID(), body = { requestId, email: FAIL, role: "sales" }; await arm();
  try { await expect(createInvitation(runtime, owner.id, id, body)).rejects.toMatchObject({ code: "23514" }); } finally { await disarm(); }
  expect(await hashOf(FAIL)).toBeUndefined(); expect(await count("select count(*)::int n from organization_admin_requests where organization_id=$1", [id])).toBe(0);
  expect(mail.to(FAIL, "invitation")).toHaveLength(0); expect(staged()).toHaveLength(1);
  const retry = await createInvitation(runtime, owner.id, id, body); expect(retry.created).toBe(true);
  const mails = mail.to(FAIL, "invitation"); expect(mails).toHaveLength(1); expect(hashToken(tokenIn(mails[0]))).toBe(await hashOf(FAIL)); expect(staged()).toHaveLength(0);
  expect((await createInvitation(runtime, owner.id, id, body)).created).toBe(false); expect(mail.to(FAIL, "invitation")).toHaveLength(1); expect(staged()).toHaveLength(0);
  expect(await count("select count(*)::int n from organization_audit where request_id=$1", [requestId])).toBe(1);
});
test("a failed publication after COMMIT keeps the invitation and the prepared message; retrying the key publishes exactly once", async () => {
  const id = await org(), email = "publica@invitations-test.invalid", body = { requestId: randomUUID(), email, role: "admin" }; failRename();
  await expect(createInvitation(runtime, owner.id, id, body)).rejects.toMatchObject({ message: "Local mail delivery is pending" });
  expect(await hashOf(email)).toBeDefined(); expect(mail.to(email, "invitation")).toHaveLength(0); expect(staged()).toHaveLength(1);
  const again = await createInvitation(runtime, owner.id, id, body); expect(again.created).toBe(false);
  const mails = mail.to(email, "invitation"); expect(mails).toHaveLength(1); expect(hashToken(tokenIn(mails[0]))).toBe(await hashOf(email)); expect(staged()).toHaveLength(0);
  await createInvitation(runtime, owner.id, id, body); expect(mail.to(email, "invitation")).toHaveLength(1);
});
test("over HTTP a pending publication is 503 MAIL_PENDING and the identical retry completes it with the original receipt", async () => {
  const id = await org(), email = "http-pendiente@invitations-test.invalid", body = { requestId: randomUUID(), email, role: "sales" }; failRename();
  const first = await invitationRequest(req("POST", owner.cookie, body), "create", id); expect(first.status).toBe(503); expect((await first.json()).code).toBe("MAIL_PENDING");
  expect(mail.to(email, "invitation")).toHaveLength(0);
  const retry = await invitationRequest(req("POST", owner.cookie, body), "create", id); expect(retry.status).toBe(200); const receipt = await retry.json(); expect(receipt.result.status).toBe("pending");
  expect(mail.to(email, "invitation")).toHaveLength(1); expect(JSON.stringify(receipt)).not.toContain(tokenIn(mail.to(email, "invitation")[0]));
});
test("a lost response after a complete delivery is repeated without a second mail or a leftover prepared message", async () => {
  const id = await org(), email = "perdida@invitations-test.invalid", body = { requestId: randomUUID(), email, role: "sales" };
  expect((await createInvitation(runtime, owner.id, id, body)).created).toBe(true);
  for (let i = 0; i < 3; i++) expect((await createInvitation(runtime, owner.id, id, body)).created).toBe(false);
  expect(mail.to(email, "invitation")).toHaveLength(1); expect(staged()).toHaveLength(0); expect(await count("select count(*)::int n from organization_invitations where organization_id=$1 and email=$2", [id, email])).toBe(1);
});
test("a definite rejection drops its prepared message and a conflicting payload never publishes or removes another one", async () => {
  const id = await org(), member = await signup("miembro"); await admin.query("insert into memberships(organization_id,user_id,role) values($1,$2,'sales')", [id, member.id]);
  await expect(createInvitation(runtime, owner.id, id, { requestId: randomUUID(), email: member.email, role: "sales" })).rejects.toMatchObject({ message: "ALREADY_MEMBER" });
  // Contrato v1.2: a rejection of one call does not remove the prepared message (another identical call could have committed); the database-aware
  // sweep removes it once it is old, because no invitation owns its token.
  expect(staged()).toHaveLength(1); expect(mail.to(member.email, "invitation")).toHaveLength(0);
  await sweepPreparedInvitations(runtime, 0); expect(staged()).toHaveLength(0);
  const key = randomUUID(), email = "conflicto@invitations-test.invalid"; await createInvitation(runtime, owner.id, id, { requestId: key, email, role: "sales" });
  await expect(createInvitation(runtime, owner.id, id, { requestId: key, email, role: "admin" })).rejects.toMatchObject({ message: "IDEMPOTENCY_CONFLICT" });
  expect(mail.to(email, "invitation")).toHaveLength(1); expect(staged()).toHaveLength(1); await sweepPreparedInvitations(runtime, 0); expect(staged()).toHaveLength(0);
});
test("reusing a key with another payload after an uncertain COMMIT publishes only the payload that was stored", async () => {
  const id = await org(), key = randomUUID(), other = "otra-carga@invitations-test.invalid", before = mail.to(FAIL, "invitation").length; await arm();
  try { await expect(createInvitation(runtime, owner.id, id, { requestId: key, email: FAIL, role: "sales" })).rejects.toMatchObject({ code: "23514" }); } finally { await disarm(); }
  expect(staged()).toHaveLength(1);
  expect((await createInvitation(runtime, owner.id, id, { requestId: key, email: other, role: "sales" })).created).toBe(true);
  expect(mail.to(other, "invitation")).toHaveLength(1); expect(mail.to(FAIL, "invitation")).toHaveLength(before); expect(await hashOf(other)).toBe(hashToken(tokenIn(mail.to(other, "invitation").at(-1)!)));
});

/** Pool whose COMMIT response is held: the server has committed, the caller has not seen it yet (contrato v1.2, aceptación). */
function delayedCommit(pool: Pool) {
  let release!: () => void, committed!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }), done = new Promise<void>(resolve => { committed = resolve; });
  const db = { connect: async () => {
    const client = await pool.connect(), real = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>, giveBack = client.release.bind(client), patched = client as unknown as { query: unknown; release: unknown };
    patched.query = async (...args: unknown[]) => { const result = await real(...args); if (args[0] === "commit") { committed(); await gate; } return result; };
    patched.release = (error?: Error | boolean) => { delete (client as unknown as { query?: unknown }).query; delete (client as unknown as { release?: unknown }).release; return giveBack(error); };
    return client;
  } } as unknown as Pool;
  return { db, release, committed: done };
}
const addMember = async (id: string, user: User, role: string) => (await admin.query("insert into memberships(organization_id,user_id,role) values($1,$2,$3) returning id,version", [id, user.id, role])).rows[0] as { id: string; version: number };
const preparedOf = (id: string, actor: User, requestId: string) => { const key = digest(`${id}|${actor.id}|${requestId}`); return staged().filter(name => name.startsWith(key + ".")); };

test("a rejected concurrent call never removes the prepared message of a call that already committed (delayed COMMIT, real revoke and restore)", async () => {
  const id = await org(), inviter = await signup("invitador"), m = await addMember(id, inviter, "admin"), email = "carrera@invitations-test.invalid", body = { requestId: randomUUID(), email, role: "sales" };
  const held = delayedCommit(runtime), first = create(held.db, inviter.id, id, body); await held.committed;
  expect(await hashOf(email)).toBeDefined(); expect(preparedOf(id, inviter, body.requestId)).toHaveLength(1); expect(mail.to(email, "invitation")).toHaveLength(0);
  await administrationMutate(runtime, owner.id, id, "member", { requestId: randomUUID(), action: "revoke", version: m.version }, m.id);
  await expect(createInvitation(runtime, inviter.id, id, body)).rejects.toMatchObject({ code: "P0002" });
  expect(preparedOf(id, inviter, body.requestId)).toHaveLength(1);
  held.release(); expect((await first).created).toBe(true);
  const mails = mail.to(email, "invitation"); expect(mails).toHaveLength(1); expect(hashToken(tokenIn(mails[0]))).toBe(await hashOf(email)); expect(preparedOf(id, inviter, body.requestId)).toHaveLength(0);
  await administrationMutate(runtime, owner.id, id, "member", { requestId: randomUUID(), action: "restore", version: m.version + 1 }, m.id);
  expect((await createInvitation(runtime, inviter.id, id, body)).created).toBe(false); expect(mail.to(email, "invitation")).toHaveLength(1); expect(preparedOf(id, inviter, body.requestId)).toHaveLength(0);
  expect(await count("select count(*)::int n from organization_audit where request_id=$1", [body.requestId])).toBe(1);
});
test("a committed invitation whose prepared message disappeared is reported as lost, never as delivered, also on retry", async () => {
  const id = await org(), email = "perdido@invitations-test.invalid", body = { requestId: randomUUID(), email, role: "sales" };
  const held = delayedCommit(runtime), first = create(held.db, owner.id, id, body); await held.committed;
  for (const name of preparedOf(id, owner, body.requestId)) rmSync(join(mail.dir, "staging", name));
  held.release(); await expect(first).rejects.toMatchObject({ message: "Local mail was lost" });
  expect(await hashOf(email)).toBeDefined(); expect(mail.to(email, "invitation")).toHaveLength(0);
  const retry = await invitationRequest(req("POST", owner.cookie, body), "create", id); expect(retry.status).toBe(503); expect((await retry.json()).code).toBe("MAIL_LOST");
  expect(mail.to(email, "invitation")).toHaveLength(0);
});
test("the sweep keeps a confirmed delivery that is still pending and removes prepared messages without a pending invitation", async () => {
  const id = await org(), member = await signup("ya-miembro"); await addMember(id, member, "sales");
  const pending = { requestId: randomUUID(), email: "pendiente-barrido@invitations-test.invalid", role: "sales" }, revoked = { requestId: randomUUID(), email: "revocada-barrido@invitations-test.invalid", role: "sales" }, rejected = { requestId: randomUUID(), email: member.email, role: "sales" };
  failRename(); await expect(createInvitation(runtime, owner.id, id, pending)).rejects.toMatchObject({ message: "Local mail delivery is pending" });
  failRename(); await expect(createInvitation(runtime, owner.id, id, revoked)).rejects.toMatchObject({ message: "Local mail delivery is pending" });
  const revokedId = (await admin.query("select id,version from organization_invitations where email=$1", [revoked.email])).rows[0];
  await revokeInvitation(runtime, owner.id, id, revokedId.id, { requestId: randomUUID(), version: revokedId.version, action: "revoke" });
  await expect(createInvitation(runtime, owner.id, id, rejected)).rejects.toMatchObject({ message: "ALREADY_MEMBER" });
  const files = { pending: preparedOf(id, owner, pending.requestId), revoked: preparedOf(id, owner, revoked.requestId), rejected: preparedOf(id, owner, rejected.requestId) };
  expect([files.pending.length, files.revoked.length, files.rejected.length]).toEqual([1, 1, 1]);
  const past = new Date(Date.now() - 48 * 3600 * 1000); for (const name of [...files.pending, ...files.revoked, ...files.rejected]) utimesSync(join(mail.dir, "staging", name), past, past);
  await sweepPreparedInvitations(runtime);
  expect(preparedOf(id, owner, pending.requestId)).toEqual(files.pending); expect(preparedOf(id, owner, revoked.requestId)).toEqual([]); expect(preparedOf(id, owner, rejected.requestId)).toEqual([]);
  expect((await createInvitation(runtime, owner.id, id, pending)).created).toBe(false);
  const mails = mail.to(pending.email, "invitation"); expect(mails).toHaveLength(1); expect(hashToken(tokenIn(mails[0]))).toBe(await hashOf(pending.email)); expect(mail.to(revoked.email, "invitation")).toHaveLength(0);
});
