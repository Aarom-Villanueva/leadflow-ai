import { afterAll, beforeAll, expect, test } from "vitest";
import { PRE, createLab, script } from "./lab";
// Migration 0006 runner on its own disposable database, starting from a populated 0005 schema.
let lab: Awaited<ReturnType<typeof createLab>>;
const RUNTIME = "lf031m_runtime", INHERITED = "lf031m_inherited";
const run = (extra: Record<string, string> = {}) => { const started = Date.now(), result = script("invitations", { ...lab.env, ...extra }); return { ok: result.status === 0, out: result.stdout, err: result.stderr, ms: Date.now() - started }; };
const state = async () => (await lab.admin.query("select to_regclass('public.organization_invitations') t,exists(select 1 from pg_proc where proname='lf_invitation_create') f,(select count(*)::int from app_migrations where version='0006_organization_invitations') n,(select prosrc like '%invitation.accepted%' from pg_proc where proname='lf_admin_audit') a")).rows[0];
const untouched = { t: null, f: false, n: 0, a: false };
beforeAll(async () => {
  const text = process.env.INVITATIONS_TEST_ADMIN_URL; if (!text) throw Error("INVITATIONS_TEST_ADMIN_URL required");
  const url = new URL(text); url.pathname = "/lf031_migration_test";
  lab = await createLab({ adminUrl: url.toString(), database: "lf031_migration_test", owner: "lf031m_owner", runtime: RUNTIME, through: PRE });
  await lab.admin.query(`create role ${INHERITED} nologin`);
  // Populated 0005 schema: an organization with a member, so the upgrade runs on existing data.
  await lab.admin.query(`insert into "user"(id,name,email,"emailVerified","createdAt","updatedAt") values('u-mig','Persona','mig@invitations-test.invalid',true,now(),now())`);
  await lab.admin.query(`with o as(insert into organizations(name,slug,timezone,created_by) values('Equipo previo','previo-migracion','UTC','u-mig') returning id) insert into memberships(organization_id,user_id,role) select id,'u-mig','owner' from o`);
});
afterAll(async () => { await lab?.admin.end(); await lab?.drop(); const { Pool } = await import("pg"); const url = new URL(process.env.INVITATIONS_TEST_ADMIN_URL!); url.pathname = "/postgres"; const p = new Pool({ connectionString: url.toString() }); try { await p.query(`drop role if exists ${INHERITED}`); } finally { await p.end(); } });

test("an old transaction makes the runner fail clearly within the bound and change nothing", async () => {
  const old = await lab.admin.connect();
  try { await old.query("begin"); await old.query("update memberships set role=role where false"); /* an old application write: ROW EXCLUSIVE conflicts with the foreign key the migration adds */ const result = run({ ORGANIZATIONS_MIGRATION_LOCK_TIMEOUT_MS: "300" });
    expect(result.ok).toBe(false); expect(result.err).toMatch(/Lock wait exceeded 300 ms and nothing was changed/); expect(result.err).toMatch(/Drain the previous application/); expect(result.ms).toBeLessThan(15000); expect(await state()).toEqual(untouched);
  } finally { await old.query("rollback"); old.release(); }
});
test("unusable lock timeouts are refused before touching the database", () => { for (const value of ["50", "abc", "999999", "1e3"]) { const result = run({ ORGANIZATIONS_MIGRATION_LOCK_TIMEOUT_MS: value }); expect(result.ok, value).toBe(false); expect(result.err).toMatch(/must be between 100 and 30000/); } });
const cases: [string, string, string, string][] = [
  ["direct write on memberships", `grant update on memberships to ${RUNTIME}`, `revoke update on memberships from ${RUNTIME}`, "memberships UPDATE (the runtime role itself)"],
  ["column-level write", `grant insert(role) on memberships to ${RUNTIME}`, `revoke insert(role) on memberships from ${RUNTIME}`, "memberships INSERT (column-level grant)"],
  ["PUBLIC write on the private ledger", "grant delete on organization_admin_requests to public", "revoke delete on organization_admin_requests from public", "organization_admin_requests DELETE (PUBLIC)"],
  ["inherited write", `grant truncate on organizations to ${INHERITED}; grant ${INHERITED} to ${RUNTIME} with inherit true`, `revoke ${INHERITED} from ${RUNTIME}; revoke truncate on organizations from ${INHERITED}`, `organizations TRUNCATE (inherited from role ${INHERITED})`],
];
for (const [label, grant, cleanup, expected] of cases) test(`incompatible runtime privilege aborts without changing or revoking anything: ${label}`, async () => {
  await lab.admin.query(grant);
  try { const result = run(); expect(result.ok).toBe(false); expect(result.err).toContain(expected); expect(result.err).toMatch(/Nothing was changed or revoked/); expect(await state()).toEqual(untouched); } finally { await lab.admin.query(cleanup); }
});
test("default privileges that would expose the private table roll the whole migration back", async () => {
  await lab.admin.query(`alter default privileges for role lf031m_owner in schema public grant select on tables to ${RUNTIME}`);
  try { const result = run(); expect(result.ok).toBe(false); expect(result.err).toMatch(/private invitation table/); expect(await state()).toEqual(untouched); }
  finally { await lab.admin.query(`alter default privileges for role lf031m_owner in schema public revoke select on tables from ${RUNTIME}`); }
});
test("a failing DDL statement rolls back tables, functions and ledger together", async () => {
  await lab.admin.query("create function lf031_fail_ddl() returns event_trigger language plpgsql as $$begin if exists(select 1 from pg_event_trigger_ddl_commands() where object_identity like 'public.lf_invitation_accept%') then raise exception 'synthetic DDL failure';end if;end;$$;create event trigger lf031_fail on ddl_command_end when tag in('CREATE FUNCTION') execute function lf031_fail_ddl()");
  try { expect(run().ok).toBe(false); expect(await state()).toEqual(untouched); } finally { await lab.admin.query("drop event trigger lf031_fail;drop function lf031_fail_ddl()"); }
});
test("a changed 0005 checksum or an unknown pre-existing schema is refused", async () => {
  const saved = (await lab.admin.query("select sha256 from app_migrations where version='0005_organization_admin'")).rows[0].sha256;
  await lab.admin.query("update app_migrations set sha256=$1 where version='0005_organization_admin'", ["0".repeat(64)]);
  try { const result = run(); expect(result.ok).toBe(false); expect(result.err).toMatch(/Matching 0005 required/); } finally { await lab.admin.query("update app_migrations set sha256=$1 where version='0005_organization_admin'", [saved]); }
  await lab.admin.query("create table organization_invitations(id int)"); try { const result = run(); expect(result.ok).toBe(false); expect(result.err).toMatch(/Unknown invitation schema/); } finally { await lab.admin.query("drop table organization_invitations"); }
  expect(await state()).toEqual(untouched);
});
test("with compatible privileges it applies once on the populated schema, repeats safely and keeps guarding", async () => {
  const first = run(); expect(first.ok, first.err).toBe(true); expect(first.out).toContain("applied atomically"); expect(await state()).toMatchObject({ n: 1, f: true, a: true });
  expect((await lab.admin.query("select count(*)::int n from organizations where slug='previo-migracion'")).rows[0].n).toBe(1); expect((await lab.admin.query("select version from organizations where slug='previo-migracion'")).rows[0].version).toBe(1);
  const again = run(); expect(again.ok, again.err).toBe(true); expect(again.out).toContain("already applied");
  expect((await lab.admin.query(`select has_table_privilege('${RUNTIME}','organization_invitations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') p`)).rows[0].p).toBe(false);
  await lab.admin.query(`grant update on memberships to ${RUNTIME}`); try { const result = run(); expect(result.ok).toBe(false); expect(result.err).toContain("memberships UPDATE"); } finally { await lab.admin.query(`revoke update on memberships from ${RUNTIME}`); }
  expect(run().ok).toBe(true);
});

const repeat: [string, string, string, string, string][] = [
  ["direct read of the invitation table", `grant select on organization_invitations to ${RUNTIME}`, `revoke select on organization_invitations from ${RUNTIME}`, "organization_invitations SELECT (the runtime role itself)", "organization_invitations"],
  ["column-level read", `grant select(email) on organization_invitations to ${RUNTIME}`, `revoke select(email) on organization_invitations from ${RUNTIME}`, "organization_invitations SELECT (column-level grant)", "organization_invitations"],
  ["column-level write", `grant update(role) on organization_invitations to ${RUNTIME}`, `revoke update(role) on organization_invitations from ${RUNTIME}`, "organization_invitations UPDATE (column-level grant)", "organization_invitations"],
  ["PUBLIC read", "grant select on organization_invitations to public", "revoke select on organization_invitations from public", "organization_invitations SELECT (PUBLIC)", "organization_invitations"],
  ["PUBLIC write", "grant insert on organization_invitations to public", "revoke insert on organization_invitations from public", "organization_invitations INSERT (PUBLIC)", "organization_invitations"],
  ["inherited write", `grant update on organization_invitations to ${INHERITED}; grant ${INHERITED} to ${RUNTIME} with inherit true`, `revoke ${INHERITED} from ${RUNTIME}; revoke update on organization_invitations from ${INHERITED}`, `organization_invitations UPDATE (inherited from role ${INHERITED})`, "organization_invitations"],
  ["inherited read", `grant select on organization_invitations to ${INHERITED}; grant ${INHERITED} to ${RUNTIME} with inherit true`, `revoke ${INHERITED} from ${RUNTIME}; revoke select on organization_invitations from ${INHERITED}`, `organization_invitations SELECT (inherited from role ${INHERITED})`, "organization_invitations"],
  ["direct delete and truncate", `grant delete,truncate on organization_invitations to ${RUNTIME}`, `revoke delete,truncate on organization_invitations from ${RUNTIME}`, "organization_invitations DELETE (the runtime role itself)", "organization_invitations"],
  ["direct read of the private ledger", `grant select on organization_admin_requests to ${RUNTIME}`, `revoke select on organization_admin_requests from ${RUNTIME}`, "organization_admin_requests SELECT (the runtime role itself)", "organization_admin_requests"],
];
for (const [label, grant, cleanup, expected, table] of repeat) test(`repeating 0006 re-checks effective privileges and aborts without revoking: ${label}`, async () => {
  expect(run().ok).toBe(true); expect(await state()).toMatchObject({ n: 1, f: true });
  await lab.admin.query(grant);
  try {
    const result = run(); expect(result.ok).toBe(false); expect(result.err).toContain(expected); expect(result.err).toMatch(/Nothing was changed or revoked/); expect(result.err).not.toMatch(/already applied/);
    const held = await lab.admin.query(`select has_table_privilege('${RUNTIME}','${table}','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') or has_any_column_privilege('${RUNTIME}','${table}','SELECT,INSERT,UPDATE') p`); expect(held.rows[0].p).toBe(true);
  } finally { await lab.admin.query(cleanup); }
  const clean = run(); expect(clean.ok, clean.err).toBe(true); expect(clean.out).toContain("already applied");
});
