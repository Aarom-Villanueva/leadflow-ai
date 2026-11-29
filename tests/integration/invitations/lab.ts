import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";
import { expect } from "vitest";
import { handleAuth } from "../../../src/modules/identity/http";
export const origin = "http://127.0.0.1:4315";
export type User = { id: string; email: string; cookie: string };
export type Mail = { to: string; kind: string; subject: string; text: string };
export const req = (method: string, cookie: string, body?: unknown, path = "/api/test", source = origin) => new Request(origin + path, { method, headers: { cookie, origin: source, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
export async function signup(label: string): Promise<User> {
  const email = `${label}-${randomUUID().slice(0, 8)}@invitations-test.invalid`;
  const r = await handleAuth(req("POST", "", { name: "Persona " + label, email, password: "Synthetic-invitation-password-031!" }, "/api/auth/sign-up/email")); expect(r.status).toBe(200);
  return { id: (await r.json()).user.id, email, cookie: r.headers.getSetCookie().map(v => v.split(";")[0]).join("; ") };
}
export const authCall = (path: string, user: User | undefined, body: unknown = {}) => handleAuth(req("POST", user?.cookie ?? "", body, "/api/auth/" + path));
/** Local outbox: a temporary directory outside the repository, read straight from the file system (there is no HTTP mailbox). */
export function mailbox() {
  const dir = mkdtempSync(join(tmpdir(), "lf031-mail-")); process.env.LOCAL_MAIL_OUTBOX_DIR = dir;
  const all = (): Mail[] => readdirSync(dir).filter(file => file.endsWith(".json")).map(file => ({ file, at: statSync(join(dir, file)).mtimeMs })).sort((a, b) => a.at - b.at || (a.file < b.file ? -1 : 1)).map(({ file }) => JSON.parse(readFileSync(join(dir, file), "utf8")) as Mail);
  return { dir, all, to: (address: string, kind?: string) => all().filter(m => m.to === address && (!kind || m.kind === kind)), remove: () => rmSync(dir, { recursive: true, force: true }) };
}
export const tokenIn = (mail: Mail) => /#token=([A-Za-z0-9_.-]+)/.exec(mail.text)![1];
export function script(name: string, env: Record<string, string>) { return spawnSync(process.execPath, [`scripts/${name}/migrate.mjs`], { env: { ...process.env, ...env }, encoding: "utf8" }); }
export async function createLab(options: { adminUrl: string; database: string; owner: string; runtime: string; through: string[] }) {
  const url = new URL(options.adminUrl); if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || url.search || url.pathname !== "/" + options.database) throw Error("Dedicated local database required");
  const maintenance = new URL(url); maintenance.pathname = "/postgres"; const setup = new Pool({ connectionString: maintenance.toString() }); setup.on("error", () => {});
  try {
    if ((await setup.query("select 1 from pg_database where datname=$1", [options.database])).rowCount || (await setup.query("select 1 from pg_roles where rolname=any($1)", [[options.owner, options.runtime]])).rowCount) throw Error("Refusing existing database or roles");
    await setup.query(`create role ${options.owner} login nosuperuser nocreatedb nocreaterole nobypassrls;create role ${options.runtime} login noinherit nosuperuser nocreatedb nocreaterole nobypassrls`);
    await setup.query(`create database ${options.database} owner ${options.owner}`);
  } finally { await setup.end(); }
  const provisioner = new URL(url); provisioner.username = options.owner; provisioner.password = "";
  const env = { IDENTITY_MIGRATION_URL: provisioner.toString(), IDENTITY_RUNTIME_ROLE: options.runtime };
  for (const name of options.through) { const run = script(name, env); expect(run.status, run.stderr).toBe(0); }
  const runtimeUrl = new URL(url); runtimeUrl.username = options.runtime; runtimeUrl.password = "";
  return { env, runtimeUrl: runtimeUrl.toString(), admin: quiet(new Pool({ connectionString: options.adminUrl, max: 4 })),
    async drop() { const gone = quiet(new Pool({ connectionString: maintenance.toString() })); try { for (let i = 0; i < 50 && (await gone.query("select count(*)::int n from pg_stat_activity where datname=$1", [options.database])).rows[0].n > 0; i++) await new Promise(resolve => setTimeout(resolve, 100)); await gone.query(`drop database if exists ${options.database} with (force)`); await gone.query(`drop role if exists ${options.runtime};drop role if exists ${options.owner}`); } finally { await gone.end(); } } };
}
/** A pool without an error listener turns a server-side termination of an idle client into an unhandled exception that fails the run. */
const quiet = (pool: Pool) => { pool.on("error", () => {}); return pool; };
export const PRE = ["identity", "leads", "activity", "analytics", "organizations"];
