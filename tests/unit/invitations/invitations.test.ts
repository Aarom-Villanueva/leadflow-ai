import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { acceptInput, inviteInput, normalizedEmail, revokeInput, tokenShape } from "../../../src/modules/invitations/contracts";
import { hashToken, newToken } from "../../../src/modules/invitations/service";
import { invitationLink, localMailAvailable, localMailDirectory, sendLocalMail, verificationLink } from "../../../src/modules/identity/local-mail";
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
test("the local mail adapter is available only for a loopback http lab and an absolute directory outside the repository", () => {
  const ok = { LOCAL_MAIL_OUTBOX_DIR: "/tmp/lf031-outbox", APP_ORIGIN: "http://127.0.0.1:3000" };
  expect(localMailDirectory(ok)).toBe("/tmp/lf031-outbox"); expect(localMailAvailable({ ...ok, APP_ORIGIN: "http://localhost:3000" })).toBe(true); expect(localMailAvailable({ ...ok, APP_ORIGIN: "http://[::1]:3000" })).toBe(true);
  for (const bad of [{ APP_ORIGIN: "https://app.example.com" }, { APP_ORIGIN: "https://127.0.0.1:3000" }, { APP_ORIGIN: "http://app.example.com" }, { APP_ORIGIN: "http://127.0.0.1.evil.test" }, { APP_ORIGIN: "no es una url" }, { APP_ORIGIN: undefined },
    { LOCAL_MAIL_OUTBOX_DIR: undefined }, { LOCAL_MAIL_OUTBOX_DIR: "relativo/buzon" }, { LOCAL_MAIL_OUTBOX_DIR: process.cwd() }, { LOCAL_MAIL_OUTBOX_DIR: join(process.cwd(), "buzon") }, { LOCAL_MAIL_OUTBOX_DIR: "" }]) expect(localMailAvailable({ ...ok, ...bad }), JSON.stringify(bad)).toBe(false);
});
test("without the adapter, sending fails closed and writes nothing", async () => {
  await expect(sendLocalMail({ to: "a@b.co", kind: "verification", subject: "s", text: "t" }, { APP_ORIGIN: "https://app.example.com", LOCAL_MAIL_OUTBOX_DIR: "/tmp/lf031-never" })).rejects.toThrow("Local mail is not available");
  expect(verificationLink("http://127.0.0.1:3000", "T")).toBe("http://127.0.0.1:3000/verify-email#token=T"); expect(invitationLink("http://127.0.0.1:3000", "T")).toBe("http://127.0.0.1:3000/invitations/accept#token=T");
});
test("no source file reads or serves the local outbox, and no route exposes a mailbox", () => {
  const files: string[] = []; const walk = (dir: string) => { for (const name of readdirSync(dir)) { const path = join(dir, name); if (statSync(path).isDirectory()) walk(path); else if (/\.(ts|tsx)$/.test(name)) files.push(path); } }; walk("src");
  const users = files.filter(file => readFileSync(file, "utf8").includes("LOCAL_MAIL_OUTBOX_DIR")); expect(users.map(file => file.replaceAll("\\", "/"))).toEqual(["src/modules/identity/local-mail.ts"]);
  const source = readFileSync("src/modules/identity/local-mail.ts", "utf8"); expect(source).not.toMatch(/readdir|readFile|createReadStream|Response|NextResponse/);
  expect(files.filter(file => /\/app\/(.*\/)?(mail|mailbox|outbox|inbox)(\/|\.)/i.test(file.replaceAll("\\", "/")))).toEqual([]);
});
