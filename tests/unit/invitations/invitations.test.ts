import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterAll, expect, test } from "vitest";
import { acceptInput, inviteInput, normalizedEmail, revokeInput, tokenShape } from "../../../src/modules/invitations/contracts";
import { hashToken, newToken } from "../../../src/modules/invitations/service";
import { digest, discardStagedMail, invitationLink, localMailAvailable, localMailDirectory, publishStagedMail, readStagedMail, removeStagedFile, sendLocalMail, stageLocalMail, staleStagedMail, verificationLink, within } from "../../../src/modules/identity/local-mail";
const id = "12345678-1234-4234-8234-123456789abc";
test("addresses are trimmed and lower-cased; hostile or malformed ones are rejected", () => {
  expect(normalizedEmail.parse("  Persona@Ejemplo.COM ")).toBe("persona@ejemplo.com");
  for (const bad of ["", "sin-arroba", "a@b", "a b@c.com", "a\n@b.com", "<a>@b.com", "a@b.com,c@d.com", "a\u0000@b.com", "a@@b.com", "x".repeat(250) + "@b.com"]) expect(normalizedEmail.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
});
test("invitations accept only admin or sales and reject any extra or forged field", () => {
  expect(inviteInput.parse({ requestId: id, email: "A@b.co", role: "admin" })).toEqual({ requestId: id, email: "a@b.co", role: "admin" });
  for (const bad of [{ role: "owner" }, { role: "Owner" }, { role: "" }, { invitedBy: "x" }, { organizationId: id }, { status: "accepted" }, { expiresAt: "2099-01-01" }]) expect(inviteInput.safeParse({ requestId: id, email: "a@b.co", role: "sales", ...bad }).success, JSON.stringify(bad)).toBe(false);
  expect(revokeInput.safeParse({ requestId: id, version: 1, action: "revoke" }).success).toBe(true);
  for (const bad of [{ action: "restore" }, { version: 0 }, { version: 1.5 }, { userId: "x" }]) expect(revokeInput.safeParse({ requestId: id, version: 1, action: "revoke", ...bad }).success).toBe(false);
  expect(acceptInput.safeParse({ requestId: id, token: "x", extra: 1 }).success).toBe(false);
});
test("tokens are 32 random bytes in base64url, unique, and only their SHA-256 is derived for storage", () => {
  const tokens = new Set(Array.from({ length: 200 }, newToken)); expect(tokens.size).toBe(200);
  for (const token of tokens) { expect(tokenShape.safeParse(token).success).toBe(true); expect(Buffer.from(token, "base64url")).toHaveLength(32); }
  expect(hashToken("a")).toBe("ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb"); expect(hashToken(newToken())).toMatch(/^[a-f0-9]{64}$/);
  for (const bad of ["", "short", "a".repeat(42), "a".repeat(44), "a".repeat(42) + "+", "a".repeat(42) + "/"]) expect(tokenShape.safeParse(bad).success).toBe(false);
});
test("no route or page imports the local mail module and nothing serves the outbox over HTTP", () => {
  const files: string[] = []; const walk = (dir: string) => { for (const name of readdirSync(dir)) { const path = join(dir, name); if (statSync(path).isDirectory()) walk(path); else if (/\.(ts|tsx)$/.test(name)) files.push(path); } }; walk("src");
  const users = files.filter(file => readFileSync(file, "utf8").includes("LOCAL_MAIL_OUTBOX_DIR")); expect(users.map(file => file.replaceAll("\\", "/"))).toEqual(["src/modules/identity/local-mail.ts"]);
  const source = readFileSync("src/modules/identity/local-mail.ts", "utf8"); expect(source).not.toMatch(/createReadStream|Response|NextResponse|next\/server/); expect(files.filter(file => /^src[\\/]app[\\/]/.test(file) && readFileSync(file, "utf8").includes("local-mail"))).toEqual([]);
  expect(files.filter(file => /\/app\/(.*\/)?(mail|mailbox|outbox|inbox)(\/|\.)/i.test(file.replaceAll("\\", "/")))).toEqual([]);
});

// Portable path checks: every path is built with the system utilities inside temporary directories; nothing is written to the real repository.
const roots: string[] = []; const temp = (label: string) => { const dir = mkdtempSync(join(tmpdir(), `lf031-${label}-`)); roots.push(dir); return dir; };
afterAll(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true }); });
const lab = { APP_ORIGIN: "http://127.0.0.1:3000" };
function world() { const base = temp("world"), repo = join(base, "repo"); mkdirSync(join(repo, ".git"), { recursive: true }); mkdirSync(join(repo, "inside")); mkdirSync(join(base, "outside")); return { base, repo, env: (dir?: string) => ({ ...lab, LOCAL_MAIL_OUTBOX_DIR: dir }) }; }
const link = (target: string, path: string) => { try { symlinkSync(target, path, "dir"); return true; } catch { return false; } };

test("containment compares path segments: names that merely start with two dots are ordinary names", () => {
  const parent = join(temp("seg"), "repo");
  for (const inside of [parent, join(parent, "a"), join(parent, "..review-outbox"), join(parent, "...x", "y"), join(parent, "a", "..b")]) expect(within(parent, inside), inside).toBe(true);
  for (const outside of [join(parent, ".."), join(parent, "..", "x"), join(parent, "..", "repo2"), join(parent, "a", "..", "..", "z")]) expect(within(parent, outside), outside).toBe(false);
});
test("the local mail adapter needs a loopback http lab and an absolute directory that really lies outside any repository", () => {
  const { base, repo, env } = world(), outside = join(base, "outside", "buzon");
  expect(localMailDirectory(env(outside), repo)).toBeDefined(); expect(localMailAvailable({ ...env(outside), APP_ORIGIN: "http://localhost:3000" }, repo)).toBe(true); expect(localMailAvailable({ ...env(outside), APP_ORIGIN: "http://[::1]:3000" }, repo)).toBe(true);
  for (const bad of ["https://app.example.com", "https://127.0.0.1:3000", "http://app.example.com", "http://127.0.0.1.evil.test", "no es una url", ""]) expect(localMailAvailable({ ...env(outside), APP_ORIGIN: bad }, repo), bad).toBe(false);
  expect(localMailAvailable({ APP_ORIGIN: lab.APP_ORIGIN }, repo)).toBe(false); expect(localMailAvailable(env(""), repo)).toBe(false); expect(localMailAvailable(env("relativo" + sep + "buzon"), repo)).toBe(false);
});
test("directories inside the working directory are refused, including names that start with two dots, missing subdirectories and dot-dot detours", () => {
  const { base, repo, env } = world();
  for (const inside of [repo, join(repo, "buzon"), join(repo, "..review-outbox"), join(repo, "...buzon"), join(repo, "a", "b", "c"), join(repo, "inside"), join(repo, "x", "..", "y"), join(base, "outside", "..", "repo", "z")]) expect(localMailAvailable(env(inside), repo), inside).toBe(false);
  for (const outside of [join(base, "..outbox"), join(base, "outside"), join(base, "outside", "..salida"), join(repo, "..", "outside", "x"), join(repo, "x", "..", "..", "outside", "y")]) expect(localMailAvailable(env(outside), repo), outside).toBe(true);
});
test("symbolic links are resolved: a link pointing into the repository is refused, one pointing out is allowed, and any repository (.git) ancestor refuses", (context) => {
  const { base, repo, env } = world(), toInside = join(base, "outside", "to-inside"), toOutside = join(repo, "inside", "to-outside");
  if (!link(join(repo, "inside"), toInside) || !link(join(base, "outside"), toOutside)) { context.skip(); return; }
  expect(localMailAvailable(env(toInside), repo)).toBe(false); expect(localMailAvailable(env(join(toInside, "nuevo")), repo)).toBe(false);
  expect(localMailAvailable(env(toOutside), repo)).toBe(true); expect(localMailAvailable(env(join(toOutside, "nuevo")), repo)).toBe(true);
  const other = join(base, "otro-repo"); mkdirSync(join(other, ".git"), { recursive: true }); expect(localMailAvailable(env(join(other, "buzon")), repo)).toBe(false);
  const loop = join(base, "outside", "loop"); if (link(loop, loop)) expect(localMailAvailable(env(loop), repo)).toBe(false);
});
test("refused or unavailable adapters write nothing, neither staged nor final, anywhere near the repository", async () => {
  const { base, repo, env } = world(), inRepo = join(repo, "..review-outbox"), key = digest("k"), payload = digest("p"), variant = digest("v"), message = { to: "a@b.co", kind: "invitation" as const, subject: "s", text: "t #token=" + "A".repeat(43) };
  const before = readdirSync(repo).sort();
  await expect(sendLocalMail(message, env(inRepo), repo)).rejects.toThrow("Local mail is not available");
  expect(() => stageLocalMail(message, key, payload, variant, env(inRepo), repo)).toThrow("Local mail is not available"); expect(() => publishStagedMail(key, payload, variant, env(inRepo), repo)).toThrow("Local mail is not available"); expect(() => readStagedMail(key, payload, env(inRepo), repo)).toThrow("Local mail is not available");
  await expect(sendLocalMail(message, { APP_ORIGIN: "https://app.example.com", LOCAL_MAIL_OUTBOX_DIR: join(base, "outside", "buzon") }, repo)).rejects.toThrow("Local mail is not available");
  expect(readdirSync(repo).sort()).toEqual(before); expect(existsSync(join(repo, "..review-outbox"))).toBe(false); expect(existsSync(join(base, "outside", "buzon"))).toBe(false);
});
test("two-phase delivery: staged messages are invisible until published, the oldest is reused, publication leaves evidence and only the database decides removal", async () => {
  const { base, repo, env } = world(), dir = join(base, "outside", "buzon"), e = env(dir), key = digest("org|actor|req"), payload = digest('{"email":"a@b.co"}'), other = digest("otra carga"), v1 = digest("T1"), v2 = digest("T2");
  const first = { to: "a@b.co", kind: "invitation" as const, subject: "s", text: "uno #token=" + "B".repeat(43) }, second = { ...first, text: "dos #token=" + "C".repeat(43) }; const visible = () => (existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith(".json")) : []);
  expect(readStagedMail(key, payload, e, repo)).toBeUndefined(); stageLocalMail(first, key, payload, v1, e, repo); stageLocalMail({ ...first, text: "repetido" }, key, payload, v1, e, repo);
  expect(readStagedMail(key, payload, e, repo)).toEqual({ message: first, variant: v1 }); expect(readStagedMail(key, other, e, repo)).toBeUndefined(); expect(visible()).toEqual([]);
  utimesSync(join(dir, "staging", `${key}.${payload}.${v1}.json`), new Date(Date.now() - 5000), new Date(Date.now() - 5000)); stageLocalMail(second, key, payload, v2, e, repo);
  expect(readStagedMail(key, payload, e, repo)).toEqual({ message: first, variant: v1 });
  // Publication is evidence-based: the published file has a deterministic name, so a later call recognises a completed delivery.
  expect(publishStagedMail(key, payload, v1, e, repo)).toBe("published"); expect(visible()).toEqual([`invitation-${key}.${payload}.${v1}.json`]); expect(JSON.parse(readFileSync(join(dir, visible()[0]), "utf8"))).toEqual(first);
  expect(publishStagedMail(key, payload, v1, e, repo)).toBe("published"); expect(visible()).toHaveLength(1);
  // A late variant is never published through the first one's name; a variant with neither prepared nor published file is "lost".
  expect(readStagedMail(key, payload, e, repo)).toEqual({ message: second, variant: v2 });
  discardStagedMail(key, payload, v2, e, repo); expect(readStagedMail(key, payload, e, repo)).toBeUndefined(); expect(publishStagedMail(key, payload, v2, e, repo)).toBe("lost"); expect(visible()).toHaveLength(1);
  // Old prepared messages are only listed: removal is decided by the caller that knows the database.
  stageLocalMail(first, digest("viejo"), payload, v1, e, repo); const old = join(dir, "staging", `${digest("viejo")}.${payload}.${v1}.json`), past = new Date(Date.now() - 48 * 3600 * 1000); utimesSync(old, past, past);
  stageLocalMail(first, digest("nuevo"), payload, v1, e, repo); const stale = staleStagedMail(e, repo);
  expect(stale.map(entry => entry.path)).toEqual([old]); expect(stale[0]).toMatchObject({ key: digest("viejo"), payload, variant: v1, message: first, published: false }); expect(existsSync(old)).toBe(true);
  removeStagedFile(stale[0], e, repo); expect(existsSync(old)).toBe(false); removeStagedFile({ ...stale[0], path: join(dir, "..", "fuera.json") }, e, repo);
  for (const bad of ["../x", "no-hex", "A".repeat(64)]) expect(() => stageLocalMail(first, bad, payload, v1, e, repo)).toThrow(); expect(() => stageLocalMail(first, key, payload, "../x", e, repo)).toThrow();
  expect(readdirSync(join(dir, "staging")).filter(name => name.endsWith(".tmp"))).toEqual([]); expect(visible()).toHaveLength(1);
});
test("links carry the token in the fragment, never in the path or query", () => {
  expect(verificationLink("http://127.0.0.1:3000", "T")).toBe("http://127.0.0.1:3000/verify-email#token=T"); expect(invitationLink("http://127.0.0.1:3000", "T")).toBe("http://127.0.0.1:3000/invitations/accept#token=T");
});
