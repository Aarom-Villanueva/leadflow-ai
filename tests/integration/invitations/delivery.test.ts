import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import { organizationsRequest } from "../../../src/modules/organizations/http";
import { invitationRequest } from "../../../src/modules/invitations/http";
import { createInvitation, hashToken } from "../../../src/modules/invitations/service";
import { identityPool } from "../../../src/shared/database/runtime";
import { PRE, createLab, mailbox, origin, req, signup, tokenIn, type User } from "./lab";
// Local delivery against the real modules and PostgreSQL: delivery faults are injected at the file system (the rename that publishes) and at COMMIT (a deferred constraint).
vi.mock("node:fs", async importOriginal => { const actual = await importOriginal<typeof import("node:fs")>(); return { ...actual, renameSync: vi.fn(actual.renameSync) }; });
let admin: Pool, runtime: Pool, lab: Awaited<ReturnType<typeof createLab>>, mail: ReturnType<typeof mailbox>, owner: User;
const FAIL = "commitfail@invitations-test.invalid";
const staged = () => { const dir = join(mail.dir, "staging"); return existsSync(dir) ? readdirSync(dir) : []; };
const count = async (sql: string, args: unknown[] = []) => (await admin.query(sql, args)).rows[0].n as number;
async function org() { await admin.query("delete from auth_attempts"); const r = await organizationsRequest(req("POST", owner.cookie, { name: "Equipo entrega", slug: "ent-" + randomUUID().slice(0, 12), timezone: "UTC" })); expect(r.status).toBe(201); return (await r.json()).id as string; }
const failRename = () => vi.mocked(fs.renameSync).mockImplementationOnce(() => { throw Object.assign(new Error("EIO"), { code: "EIO" }); });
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
  expect(staged()).toHaveLength(0); expect(mail.to(member.email, "invitation")).toHaveLength(0);
  const key = randomUUID(), email = "conflicto@invitations-test.invalid"; await createInvitation(runtime, owner.id, id, { requestId: key, email, role: "sales" });
  await expect(createInvitation(runtime, owner.id, id, { requestId: key, email, role: "admin" })).rejects.toMatchObject({ message: "IDEMPOTENCY_CONFLICT" });
  expect(mail.to(email, "invitation")).toHaveLength(1); expect(staged()).toHaveLength(0);
});
test("reusing a key with another payload after an uncertain COMMIT publishes only the payload that was stored", async () => {
  const id = await org(), key = randomUUID(), other = "otra-carga@invitations-test.invalid", before = mail.to(FAIL, "invitation").length; await arm();
  try { await expect(createInvitation(runtime, owner.id, id, { requestId: key, email: FAIL, role: "sales" })).rejects.toMatchObject({ code: "23514" }); } finally { await disarm(); }
  expect(staged()).toHaveLength(1);
  expect((await createInvitation(runtime, owner.id, id, { requestId: key, email: other, role: "sales" })).created).toBe(true);
  expect(mail.to(other, "invitation")).toHaveLength(1); expect(mail.to(FAIL, "invitation")).toHaveLength(before); expect(await hashOf(other)).toBe(hashToken(tokenIn(mail.to(other, "invitation").at(-1)!)));
});
