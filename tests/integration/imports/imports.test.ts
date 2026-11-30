import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import { importsRequest, type ImportAction } from "../../../src/modules/imports/http";
import { leadsRequest } from "../../../src/modules/leads/http";
import { organizationsRequest } from "../../../src/modules/organizations/http";
import { identityPool } from "../../../src/shared/database/runtime";
import { PRE, createLab, origin, req, script, signup, type User } from "../invitations/lab";
import { xlsx } from "../../unit/imports/xlsx";
// LF-033 against a disposable PostgreSQL with separate roles, the real HTTP boundary, the real parser and the real lead services and triggers.
let admin: Pool, runtime: Pool, lab: Awaited<ReturnType<typeof createLab>>;
const count = async (sql: string, args: unknown[] = []) => (await admin.query(sql, args)).rows[0].n as number;
const fresh = () => admin.query("delete from auth_attempts");
const csv = (lines: string[]) => new TextEncoder().encode(lines.join("\r\n") + "\r\n");
function call(action: ImportAction, org: string, user: User, options: { id?: string; body?: unknown; bytes?: Uint8Array; name?: string; source?: string } = {}) {
  const path = `/api/organizations/${org}/imports` + (options.id ? `/${options.id}` : "") + (["get", "create"].includes(action) ? "" : `/${action}`);
  const method = action === "get" || action === "errors" ? "GET" : action === "mapping" ? "PUT" : "POST";
  const headers: Record<string, string> = { cookie: user.cookie, origin: options.source ?? origin };
  let body: BodyInit | undefined;
  if (options.bytes) { body = options.bytes as unknown as BodyInit; headers["x-import-filename"] = encodeURIComponent(options.name ?? "prospectos.csv"); headers["content-type"] = "application/octet-stream"; }
  else if (method !== "GET") { body = JSON.stringify(options.body ?? {}); headers["content-type"] = "application/json"; }
  return importsRequest(new Request(origin + path, { method, headers, body }), org, action, options.id ?? "");
}
const json = async (r: Response) => ({ status: r.status, body: await r.json() });
async function organization(user: User) {
  await fresh(); const r = await organizationsRequest(req("POST", user.cookie, { name: "Importaciones", slug: "imp-" + randomUUID().slice(0, 12), timezone: "UTC" }));
  expect(r.status).toBe(201); return (await r.json()).id as string;
}
const join = (org: string, user: User, role: string) => admin.query("insert into memberships(organization_id,user_id,role) values($1,$2,$3)", [org, user.id, role]);
const stageOf = async (org: string) => (await admin.query("select id from stages where organization_id=$1 and kind='open' order by position limit 1", [org])).rows[0].id as string;
const leadsOf = (org: string) => count("select count(*)::int n from leads where organization_id=$1", [org]);
async function upload(org: string, user: User, bytes: Uint8Array, name = "prospectos.csv") {
  await fresh(); const r = await json(await call("create", org, user, { bytes, name })); expect(r.status, JSON.stringify(r.body)).toBe(201); return r.body.batch;
}
async function mapped(org: string, user: User, bytes: Uint8Array, mapping = { name: 0, email: 1, phone: 2, source: 3 }, extra: { assignedUserId?: string | null } = {}) {
  const batch = await upload(org, user, bytes);
  const r = await json(await call("mapping", org, user, { id: batch.id, body: { mapping, stageId: await stageOf(org), assignedUserId: extra.assignedUserId ?? null, expectedVersion: 0 } }));
  expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body.batch;
}
const confirm = (org: string, user: User, id: string, key: string = randomUUID(), mappingVersion = 1, createAmbiguous = false) => call("confirm", org, user, { id, body: { idempotencyKey: key, mappingVersion, createAmbiguous } });

beforeAll(async () => {
  const text = process.env.IMPORTS_TEST_ADMIN_URL; if (!text) throw Error("IMPORTS_TEST_ADMIN_URL required");
  lab = await createLab({ adminUrl: text, database: "lf033_imports_test", owner: "lf033_test_owner", runtime: "lf033_test_runtime", through: [...PRE, "invitations", "recovery", "imports"] });
  admin = lab.admin; process.env.DATABASE_URL = lab.runtimeUrl; process.env.AUTH_SECRET = randomBytes(32).toString("hex"); process.env.APP_ORIGIN = origin; runtime = await identityPool();
});
afterAll(async () => { await runtime?.end(); await admin?.end(); });

test("schema: private staging under RLS, no delete for the runtime, idempotent migration and no original file stored", async () => {
  expect((await admin.query("select relrowsecurity r from pg_class where relname='import_batches'")).rows[0].r).toBe(true);
  expect((await admin.query("select has_table_privilege('lf033_test_runtime','import_batches','DELETE') d,has_table_privilege('lf033_test_runtime','import_rows','DELETE') r")).rows[0]).toEqual({ d: false, r: false });
  const again = script("imports", lab.env); expect(again.status, again.stderr).toBe(0); expect(again.stdout).toContain("already applied");
  const direct = new Pool({ connectionString: lab.runtimeUrl }); try { expect((await direct.query("select count(*)::int n from import_batches")).rows[0].n).toBe(0); } finally { await direct.end(); }
  const cols = (await admin.query("select column_name c from information_schema.columns where table_name in('import_batches','import_rows')")).rows.map(r => r.c);
  expect(cols.filter(c => /content|original|blob|bytes|file_data/.test(c) && c !== "content_digest")).toEqual([]);
});

test("complete CSV flow: previewing and validating create nothing; confirmation creates exactly the valid rows with their audit; the summary is exact", async () => {
  const owner = await signup("imp-owner"), org = await organization(owner), before = await leadsOf(org);
  const file = csv(["Nombre,Correo,Teléfono,Origen,Notas", "Ana,ana@example.test,+52 55 1234 5678,referido,hola", "Luis,LUIS@example.test,,evento,", ",sin-nombre@example.test,,,", "Eva,eva@example.test,5512345678,,", ",,,,", "Ana dos,ana@EXAMPLE.test,,,"]);
  const batch = await upload(org, owner, file);
  expect(batch).toMatchObject({ kind: "csv", status: "previewed", rowCount: 6, headers: ["Nombre", "Correo", "Teléfono", "Origen", "Notas"], suggested: { name: 0, email: 1, phone: 2, source: 3 } });
  expect(batch.sample[0]).toEqual({ rowNumber: 2, cells: ["Ana", "ana@example.test", "+52 55 1234 5678", "referido", "hola"] });
  expect(await leadsOf(org)).toBe(before);
  const r = await json(await call("mapping", org, owner, { id: batch.id, body: { mapping: { name: 0, email: 1, phone: 2, source: 3 }, stageId: await stageOf(org), assignedUserId: owner.id, expectedVersion: 0 } }));
  expect(r.body.batch).toMatchObject({ status: "validated", mappingVersion: 1, summary: { total: 6, created: 2, duplicates: 1, invalid: 2, omitted: 1, ambiguous: 0 } });
  expect(r.body.batch.issues.map((i: { rowNumber: number; code: string }) => [i.rowNumber, i.code])).toEqual([[4, "NAME_REQUIRED"], [5, "PHONE_COUNTRY_REQUIRED"], [6, "EMPTY_ROW"], [7, "DUPLICATE_IN_FILE"]]);
  expect(await leadsOf(org)).toBe(before);
  const audits = await count("select count(*)::int n from organization_audit where organization_id=$1", [org]);
  const done = await json(await confirm(org, owner, batch.id));
  expect(done).toEqual({ status: 200, body: { summary: { total: 6, created: 2, duplicates: 1, invalid: 2, omitted: 1, ambiguous: 0, ambiguousCreated: 0 }, replayed: false } });
  const created = (await admin.query("select name,email,phone_e164,source,assigned_user_id from leads where organization_id=$1 order by name", [org])).rows;
  expect(created).toEqual([{ name: "Ana", email: "ana@example.test", phone_e164: "+525512345678", source: "referido", assigned_user_id: owner.id }, { name: "Luis", email: "LUIS@example.test", phone_e164: null, source: "evento", assigned_user_id: owner.id }]);
  expect(await count("select count(*)::int n from organization_audit where organization_id=$1", [org])).toBe(audits + 3);
  const audit = (await admin.query("select safe_metadata m from organization_audit where organization_id=$1 and action='import.confirmed'", [org])).rows;
  expect(audit).toEqual([{ m: { kind: "csv", total: 6, created: 2, duplicates: 1, invalid: 2, omitted: 1, ambiguous: 0 } }]);
  expect(await count("select count(*)::int n from organization_audit a where organization_id=$1 and to_jsonb(a)::text ~* '(ana@|luis|hola)'", [org])).toBe(0);
  const errors = await call("errors", org, owner, { id: batch.id }); expect(errors.headers.get("content-disposition")).toBe('attachment; filename="incidencias-importacion.csv"');
  expect((await errors.text()).split("\r\n").filter(Boolean)).toHaveLength(5);
});

test("XLSX upload through HTTP with the real parser; hostile workbooks are refused before anything is staged", async () => {
  const owner = await signup("imp-xlsx"), org = await organization(owner);
  const batch = await upload(org, owner, xlsx([["Nombre", "Correo"], ["Ana", "ana@example.test"], ["Luis", "luis@example.test"]]), "libro.xlsx");
  expect(batch).toMatchObject({ kind: "xlsx", rowCount: 2, fileName: "libro.xlsx" });
  for (const [bytes, name, code] of [[xlsx([["a"], ["b"]], { macro: true }), "m.xlsx", "MACROS_NOT_ALLOWED"], [xlsx([["a"], ["b"]], { externalLink: true }), "e.xlsx", "EXTERNAL_LINKS_NOT_ALLOWED"], [csv(["a", "b"]), "c.xlsx", "UNSUPPORTED_FORMAT"]] as const) {
    await fresh(); const r = await json(await call("create", org, owner, { bytes, name })); expect(r.body.code).toBe(code);
  }
  expect(await count("select count(*)::int n from import_batches where organization_id=$1", [org])).toBe(1);
  await fresh(); const big = await call("create", org, owner, { bytes: new Uint8Array(5 * 1024 * 1024 + 1).fill(0x61), name: "x.csv" }); expect(big.status).toBe(413);
  await fresh(); expect((await call("create", org, owner, { bytes: csv(["a", "b"]), source: "https://untrusted.invalid" })).status).toBe(403);
  expect((await call("create", org, { ...owner, cookie: "" }, { bytes: csv(["a", "b"]) })).status).toBe(401);
});

test("duplicates against existing data and inside the file; existing leads are never modified; ambiguous candidates only with the explicit option", async () => {
  const owner = await signup("imp-dup"), org = await organization(owner), stage = await stageOf(org);
  for (const lead of [{ name: "Ana Existente", email: "Ana@Example.test", phoneE164: null }, { name: "Bob", email: null, phoneE164: "+525511112222" }, { name: "Carla", email: null, phoneE164: null }]) {
    await fresh(); const r = await leadsRequest(req("POST", owner.cookie, { ...lead, source: null, stageId: stage, assignedUserId: null }, `/api/organizations/${org}/leads`), org, "create"); expect(r.status).toBe(201);
  }
  const versions = async () => (await admin.query("select id,version,name,email from leads where organization_id=$1 order by id", [org])).rows;
  const before = await versions();
  const batch = await mapped(org, owner, csv(["Nombre,Correo,Teléfono,Origen", "Otra Ana, ana@example.TEST ,,", "Bobby,,+52 55 1111 2222,", "Carla,,,", "Nuevo,nuevo@example.test,,", "Nuevo bis,NUEVO@example.test,,"]));
  expect(batch.summary).toMatchObject({ created: 1, duplicates: 3, omitted: 1, ambiguous: 1 });
  expect((await json(await confirm(org, owner, batch.id, randomUUID(), 1, false))).body.summary).toMatchObject({ created: 1, duplicates: 3, ambiguous: 1, ambiguousCreated: 0 });
  expect(await versions()).toEqual(expect.arrayContaining(before)); expect(await leadsOf(org)).toBe(4);
  const second = await mapped(org, owner, csv(["Nombre,Correo,Teléfono,Origen", "Carla,,,"]));
  expect((await json(await confirm(org, owner, second.id, randomUUID(), 1, true))).body.summary).toMatchObject({ created: 1, ambiguous: 1, ambiguousCreated: 1 });
  expect(await count("select count(*)::int n from leads where organization_id=$1 and lower(name)='carla'", [org])).toBe(2);
});

test("idempotency: the same key replays without new leads or audits; a reused key with other content and a second key are refused", async () => {
  const owner = await signup("imp-idem"), org = await organization(owner);
  const batch = await mapped(org, owner, csv(["Nombre,Correo,Teléfono,Origen", "Uno,uno@example.test,,", "Dos,dos@example.test,,"])), key = randomUUID();
  const first = await json(await confirm(org, owner, batch.id, key)); expect(first.body.replayed).toBe(false);
  const leads = await leadsOf(org), audits = await count("select count(*)::int n from organization_audit where organization_id=$1", [org]);
  const again = await json(await confirm(org, owner, batch.id, key)); expect(again).toEqual({ status: 200, body: { summary: first.body.summary, replayed: true } });
  expect(await leadsOf(org)).toBe(leads); expect(await count("select count(*)::int n from organization_audit where organization_id=$1", [org])).toBe(audits);
  expect((await json(await confirm(org, owner, batch.id, key, 1, true))).body.code).toBe("IDEMPOTENCY_KEY_REUSED");
  expect((await json(await confirm(org, owner, batch.id, randomUUID()))).body.code).toBe("ALREADY_CONFIRMED");
  const other = await mapped(org, owner, csv(["Nombre,Correo,Teléfono,Origen", "Tres,tres@example.test,,"]));
  expect((await json(await confirm(org, owner, other.id, key))).body.code).toBe("IDEMPOTENCY_KEY_REUSED");
  expect((await json(await confirm(org, owner, other.id, randomUUID(), 0))).status).toBe(422);
  expect((await json(await call("mapping", org, owner, { id: other.id, body: { mapping: { name: 0, email: 1, phone: null, source: null }, stageId: await stageOf(org), assignedUserId: null, expectedVersion: 0 } }))).body.code).toBe("STALE_MAPPING");
  expect((await json(await confirm(org, owner, other.id, randomUUID(), 9))).body.code).toBe("STALE_MAPPING");
  expect(await leadsOf(org)).toBe(leads);
});

test("concurrent confirmations: same key → one execution and one replay; different keys → one 200 and one 409; two batches → serialized, no duplicate", async () => {
  const owner = await signup("imp-conc"), org = await organization(owner);
  const batch = await mapped(org, owner, csv(["Nombre,Correo,Teléfono,Origen", "Uno,uno@example.test,,", "Dos,dos@example.test,,"])), key = randomUUID();
  const same = await Promise.all([confirm(org, owner, batch.id, key), confirm(org, owner, batch.id, key)].map(p => p.then(json)));
  expect(same.map(r => r.status)).toEqual([200, 200]); expect(same.map(r => r.body.replayed).sort()).toEqual([false, true]); expect(await leadsOf(org)).toBe(2);
  const b2 = await mapped(org, owner, csv(["Nombre,Correo,Teléfono,Origen", "Tres,tres@example.test,,"]));
  const different = await Promise.all([confirm(org, owner, b2.id), confirm(org, owner, b2.id)].map(p => p.then(json)));
  expect(different.map(r => r.status).sort()).toEqual([200, 409]); expect(await leadsOf(org)).toBe(3);
  const x = await mapped(org, owner, csv(["Nombre,Correo,Teléfono,Origen", "Cuatro,cuatro@example.test,,", "Cinco,cinco@example.test,,"]));
  const y = await mapped(org, owner, csv(["Nombre,Correo,Teléfono,Origen", "Cuatro bis,CUATRO@example.test,,", "Seis,seis@example.test,,"]));
  const both = await Promise.all([confirm(org, owner, x.id), confirm(org, owner, y.id)].map(p => p.then(json)));
  expect(both.map(r => r.status)).toEqual([200, 200]);
  expect(both.map(r => r.body.summary.created + r.body.summary.duplicates).sort()).toEqual([2, 2]);
  expect(await count("select count(*)::int n from leads where organization_id=$1 and email_normalized='cuatro@example.test'", [org])).toBe(1);
  expect(await leadsOf(org)).toBe(6);
});

test("isolation and revocation: another organization, another admin, sales, a revoked membership and a downgraded role reach nothing", async () => {
  const owner = await signup("imp-iso"), org = await organization(owner), outsider = await signup("imp-out"), otherOrg = await organization(outsider);
  const colleague = await signup("imp-admin"), seller = await signup("imp-sales"); await join(org, colleague, "admin"); await join(org, seller, "sales");
  const batch = await mapped(org, owner, csv(["Nombre,Correo,Teléfono,Origen", "Uno,uno@example.test,,"]));
  for (const [user, scope] of [[outsider, org], [outsider, otherOrg], [colleague, org]] as const) for (const action of ["get", "errors"] as const) expect((await call(action, scope, user, { id: batch.id })).status).toBe(404);
  await fresh(); expect((await confirm(otherOrg, outsider, batch.id)).status).toBe(404);
  await fresh(); expect((await confirm(org, colleague, batch.id)).status).toBe(404);
  await fresh(); expect((await call("get", org, seller, { id: batch.id })).status).toBe(403);
  await fresh(); expect((await call("create", org, seller, { bytes: csv(["a", "b"]) })).status).toBe(403);
  // A role downgraded to sales after previewing: the confirmation re-checks the current role.
  const own = await mapped(org, colleague, csv(["Nombre,Correo,Teléfono,Origen", "Dos,dos@example.test,,"]));
  await admin.query("update memberships set role='sales' where organization_id=$1 and user_id=$2", [org, colleague.id]);
  await fresh(); expect((await confirm(org, colleague, own.id)).status).toBe(403);
  // A membership revoked after previewing: nothing is reachable any more.
  await admin.query("update memberships set role='admin' where organization_id=$1 and user_id=$2", [org, colleague.id]);
  const theirs = await mapped(org, colleague, csv(["Nombre,Correo,Teléfono,Origen", "Cuatro,cuatro@example.test,,"]));
  await admin.query("update memberships set revoked_at=now() where organization_id=$1 and user_id=$2", [org, colleague.id]);
  await fresh(); expect((await confirm(org, colleague, theirs.id)).status).toBe(404);
  expect(await count("select count(*)::int n from import_rows where organization_id=$1 and batch_id=$2", [org, theirs.id])).toBe(1);
  expect(await leadsOf(org)).toBe(0); expect(await leadsOf(otherOrg)).toBe(0);
});

test("a revoked assignee, an audit failure and a persistence failure in the middle of the batch roll everything back; the retry with the same key succeeds", async () => {
  const owner = await signup("imp-fail"), org = await organization(owner), helper = await signup("imp-helper"); await join(org, helper, "sales");
  const file = csv(["Nombre,Correo,Teléfono,Origen", ...Array.from({ length: 50 }, (_, i) => `Persona ${i},p${i}@example.test,,`)]);
  const assigned = await mapped(org, owner, file, undefined, { assignedUserId: helper.id });
  await admin.query("update memberships set revoked_at=now() where organization_id=$1 and user_id=$2", [org, helper.id]);
  expect((await json(await confirm(org, owner, assigned.id))).body.code).toBe("INVALID_REFERENCE"); expect(await leadsOf(org)).toBe(0);
  const batch = await mapped(org, owner, file), key = randomUUID();
  await admin.query(`create function lf033_fail_audit() returns trigger language plpgsql as $$begin if new.action='import.confirmed' then raise exception 'synthetic audit failure'; end if; return new; end;$$;
    create trigger lf033_fail_audit before insert on organization_audit for each row execute function lf033_fail_audit()`);
  try { expect((await confirm(org, owner, batch.id, key)).status).toBe(503); } finally { await admin.query("drop trigger lf033_fail_audit on organization_audit; drop function lf033_fail_audit()"); }
  expect(await leadsOf(org)).toBe(0); expect(await count("select count(*)::int n from organization_audit where organization_id=$1 and action='lead.created'", [org])).toBe(0);
  expect((await admin.query("select status from import_batches where id=$1", [batch.id])).rows[0].status).toBe("validated");
  await admin.query(`create function lf033_fail_lead() returns trigger language plpgsql as $$begin if new.name='Persona 37' then raise exception 'synthetic persistence failure'; end if; return new; end;$$;
    create trigger lf033_fail_lead before insert on leads for each row execute function lf033_fail_lead()`);
  try { await fresh(); expect((await confirm(org, owner, batch.id, key)).status).toBe(503); } finally { await admin.query("drop trigger lf033_fail_lead on leads; drop function lf033_fail_lead()"); }
  expect(await leadsOf(org)).toBe(0);
  await fresh(); expect((await json(await confirm(org, owner, batch.id, key))).body).toMatchObject({ summary: { created: 50 }, replayed: false }); expect(await leadsOf(org)).toBe(50);
});

test("expiry and discard deny every route before the physical purge; the local purge is explicit, idempotent and keeps the created leads", async () => {
  const owner = await signup("imp-ret"), org = await organization(owner);
  const done = await mapped(org, owner, csv(["Nombre,Correo,Teléfono,Origen", "Uno,uno@example.test,,"])); await fresh(); expect((await confirm(org, owner, done.id)).status).toBe(200);
  const pending = await mapped(org, owner, csv(["Nombre,Correo,Teléfono,Origen", "Dos,dos@example.test,,"]));
  const dropped = await upload(org, owner, csv(["Nombre", "Tres"])); await fresh(); expect((await call("discard", org, owner, { id: dropped.id })).status).toBe(200);
  await admin.query("update import_batches set expires_at=now()-interval '1 second' where id=any($1::uuid[])", [[done.id, pending.id]]);
  for (const id of [done.id, pending.id, dropped.id]) {
    expect((await call("get", org, owner, { id })).status).toBe(404); expect((await call("errors", org, owner, { id })).status).toBe(404);
    await fresh(); expect((await confirm(org, owner, id)).status).toBe(404);
  }
  await fresh(); expect((await call("mapping", org, owner, { id: pending.id, body: { mapping: { name: 0, email: 1, phone: null, source: null }, stageId: await stageOf(org), assignedUserId: null, expectedVersion: 1 } })).status).toBe(404);
  expect(await count("select count(*)::int n from import_rows where organization_id=$1", [org])).toBe(3); // still physically present, already unreachable
  await expect(admin.query("update import_batches set expires_at=now()+interval '48 hours' where id=$1", [pending.id])).rejects.toMatchObject({ code: "23514" });
  const runPurge = () => { const r = spawnSync(process.execPath, ["scripts/imports/purge.mjs"], { env: { ...process.env, ...lab.env }, encoding: "utf8" }); expect(r.status, r.stderr).toBe(0); return JSON.parse(r.stdout.trim()); };
  expect(runPurge()).toMatchObject({ purgedBatches: 3, purgedRows: 3 });
  expect(runPurge()).toEqual({ purgedBatches: 0, purgedRows: 0 });
  expect(await count("select count(*)::int n from import_batches where organization_id=$1", [org])).toBe(0); expect(await leadsOf(org)).toBe(1);
});

test("open imports are limited per person", async () => {
  const owner = await signup("imp-open"), org = await organization(owner);
  for (let i = 0; i < 5; i++) await upload(org, owner, csv(["Nombre", `P${i}`]));
  await fresh(); expect((await json(await call("create", org, owner, { bytes: csv(["Nombre", "P5"]) }))).body.code).toBe("TOO_MANY_OPEN_IMPORTS");
});

test("measurement with the limit file (5 000 rows near 5 MiB): preview and confirmation time and memory", async () => {
  const owner = await signup("imp-measure"), org = await organization(owner), pad = "x".repeat(960);
  const file = csv(["Nombre,Correo,Teléfono,Origen,Notas", ...Array.from({ length: 5000 }, (_, i) => `Persona ${i},p${i}@example.test,+5255${String(10000000 + i)},referido,${pad}`)]);
  expect(file.byteLength).toBeLessThanOrEqual(5 * 1024 * 1024); expect(file.byteLength).toBeGreaterThan(4.8 * 1024 * 1024);
  let peak = process.memoryUsage().rss; const sampler = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 5);
  const t0 = performance.now(); const batch = await upload(org, owner, file); const t1 = performance.now();
  const m = await json(await call("mapping", org, owner, { id: batch.id, body: { mapping: { name: 0, email: 1, phone: 2, source: 3 }, stageId: await stageOf(org), assignedUserId: null, expectedVersion: 0 } })); const t2 = performance.now();
  expect(m.body.batch.summary.created).toBe(5000);
  await fresh(); const done = await json(await confirm(org, owner, batch.id)); const t3 = performance.now(); clearInterval(sampler);
  expect(done.body.summary.created).toBe(5000); expect(await leadsOf(org)).toBe(5000);
  const sheet = xlsx([["Nombre", "Correo", "Notas"], ...Array.from({ length: 5000 }, (_, i) => [`Persona ${i}`, `q${i}@example.test`, pad])]);
  const s0 = performance.now(); const xb = await upload(org, owner, sheet, "limite.xlsx"); const s1 = performance.now(); expect(xb.rowCount).toBe(5000);
  console.log(JSON.stringify({ csvBytes: file.byteLength, previewMs: Math.round(t1 - t0), validateMs: Math.round(t2 - t1), confirmMs: Math.round(t3 - t2), xlsxBytes: sheet.byteLength, xlsxPreviewMs: Math.round(s1 - s0), peakRssMiB: Math.round(peak / 1048576) }));
}, 180000);

// Contract v2 (Codex review): expiry is judged by the real clock after every wait, so an operation held past expires_at uses nothing.
async function holding(sql: string, args: unknown[]) {
  const client = await admin.connect(); await client.query("begin"); await client.query(sql, args);
  return { client, release: async () => { await client.query("commit"); client.release(); } };
}
const blocked = () => count("select count(*)::int n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'");
async function until(condition: () => Promise<boolean>, ms = 5000) { const end = Date.now() + ms; while (Date.now() < end) { if (await condition()) return true; await new Promise(r => setTimeout(r, 25)); } return false; }
const confirmationAudits = (org: string) => count("select count(*)::int n from organization_audit where organization_id=$1 and action in('import.confirmed','lead.created')", [org]);
test.each(["organization lock", "batch row lock", "stage lock during the inserts"])("a confirmation held by the %s until after expiry uses no staging and creates no leads or confirmation audits", async kind => {
  const owner = await signup("imp-exp"), org = await organization(owner), stage = await stageOf(org);
  const batch = await mapped(org, owner, csv(["Nombre,Correo,Teléfono,Origen", "Uno,uno@example.test,,", "Dos,dos@example.test,,"]));
  const audits = await confirmationAudits(org);
  // The stage case expires on its own while the lead triggers wait for the stage: it starts valid and passes every earlier check.
  if (kind.startsWith("stage")) await admin.query("update import_batches set expires_at=clock_timestamp()+interval '1500 milliseconds' where id=$1", [batch.id]);
  const hold = kind.startsWith("organization") ? await holding("select pg_advisory_xact_lock(hashtextextended('lf033-import:'||$1,0))", [org])
    : kind.startsWith("batch") ? await holding("select 1 from import_batches where id=$1 for update", [batch.id]) : await holding("select 1 from stages where id=$1 for update", [stage]);
  let pending: Promise<Response>;
  try {
    await fresh(); pending = confirm(org, owner, batch.id);
    expect(await until(async () => await blocked() >= 1)).toBe(true);
    if (kind.startsWith("organization")) await admin.query("update import_batches set expires_at=clock_timestamp() where id=$1", [batch.id]);
    else if (kind.startsWith("batch")) await hold.client.query("update import_batches set expires_at=clock_timestamp() where id=$1", [batch.id]);
    else expect(await until(async () => (await admin.query("select clock_timestamp()>expires_at e from import_batches where id=$1", [batch.id])).rows[0].e, 4000)).toBe(true);
  } finally { await hold.release(); }
  expect((await json(await pending!)).status).toBe(404);
  expect(await leadsOf(org)).toBe(0); expect(await confirmationAudits(org)).toBe(audits);
  expect((await admin.query("select status,idempotency_key from import_batches where id=$1", [batch.id])).rows[0]).toEqual({ status: "validated", idempotency_key: null });
  expect(await count("select count(*)::int n from import_rows where batch_id=$1 and status<>'pending'", [batch.id])).toBe(0);
});
test("a mapping held by the batch lock until after expiry is not stored", async () => {
  const owner = await signup("imp-exp-map"), org = await organization(owner);
  const batch = await mapped(org, owner, csv(["Nombre,Correo,Teléfono,Origen", "Uno,uno@example.test,,"]));
  const hold = await holding("select 1 from import_batches where id=$1 for update", [batch.id]); let pending: Promise<Response>;
  try {
    await fresh(); pending = call("mapping", org, owner, { id: batch.id, body: { mapping: { name: 0, email: null, phone: null, source: null }, stageId: await stageOf(org), assignedUserId: null, expectedVersion: 1 } });
    expect(await until(async () => await blocked() >= 1)).toBe(true);
    await hold.client.query("update import_batches set expires_at=clock_timestamp() where id=$1", [batch.id]);
  } finally { await hold.release(); }
  expect((await json(await pending!)).status).toBe(404);
  expect((await admin.query("select mapping_version v,mapping->>'email' e from import_batches where id=$1", [batch.id])).rows[0]).toEqual({ v: 1, e: "1" });
});
// Natural expiry while the batch row is held, WITHOUT touching the held row (an update would trigger a re-evaluation that hides the defect):
// the reader waits on the lock, the batch expires on its own, the lock is released; nothing of the batch may be returned (Codex on 39783ca0).
test.each(["get", "errors"] as const)("a %s held by the batch lock while the batch expires naturally answers 404 with no batch metadata or content", async action => {
  const owner = await signup("imp-natural"), org = await organization(owner);
  const batch = await mapped(org, owner, csv(["Nombre,Correo,Teléfono,Origen", "Secreto Uno,secreto@example.test,,", "=1+1,malo,,"]));
  await admin.query("update import_batches set expires_at=clock_timestamp()+interval '1500 milliseconds' where id=$1", [batch.id]); // set before the hold
  const hold = await holding("select 1 from import_batches where id=$1 for update", [batch.id]); let pending: Promise<Response>;
  try {
    pending = call(action, org, owner, { id: batch.id });
    expect(await until(async () => await blocked() >= 1)).toBe(true);
    expect(await until(async () => (await admin.query("select clock_timestamp()>expires_at e from import_batches where id=$1", [batch.id])).rows[0].e, 4000)).toBe(true);
    expect(await blocked()).toBeGreaterThanOrEqual(1); // still waiting when the batch expired
  } finally { await hold.release(); }
  const answer = await pending!, text = await answer.text();
  expect(answer.status).toBe(404); expect(answer.headers.get("content-disposition")).toBeNull();
  expect(Object.keys(JSON.parse(text)).sort()).toEqual(["code", "message", "requestId"]);
  for (const leaked of ["Secreto", "secreto@", "Correo", "Nombre", "prospectos.csv", batch.id]) expect(text).not.toContain(leaked);
});
