import { createHmac } from "node:crypto";
import { expect, test } from "vitest";
import { labConfig } from "../../../src/modules/whatsapp-lab/config";
import { messageInput } from "../../../src/modules/whatsapp-lab/contracts";
import { boundedBytes, normalizeWebhook, parseJson, verifySignature } from "../../../src/modules/whatsapp-lab/webhook";
import { encodeCursor, decodeCursor } from "../../../src/modules/whatsapp-lab/service";
const origin = "http://127.0.0.1:4319";
const env = { WHATSAPP_LAB_ENABLED: "true", LEADFLOW_RUNTIME_MODE: "local-lab", APP_ORIGIN: origin, DATABASE_URL: "postgres://lf037_a_runtime@127.0.0.1:5432/lf037_a_lab", WHATSAPP_LAB_RECEIVER_DATABASE_URL: "postgres://lf037_a_receiver@127.0.0.1:5432/lf037_a_lab", WHATSAPP_LAB_DISPATCH_DATABASE_URL: "postgres://lf037_a_dispatcher@127.0.0.1:5432/lf037_a_lab", WHATSAPP_LAB_WEBHOOK_SECRET: "1".repeat(64), WHATSAPP_LAB_CURSOR_SECRET: "2".repeat(64) };
test("C19 disabled does not touch secrets; compiled production lab can be enabled safely", () => {
  expect(labConfig({ WHATSAPP_LAB_ENABLED: "false", get WHATSAPP_LAB_WEBHOOK_SECRET(): string { throw Error("Must not read"); } })).toBeNull();
  expect(labConfig({ ...env, NODE_ENV: "production" })?.origin).toBe(origin);
  for (const extra of [{ WHATSAPP_LAB_ENABLED: "TRUE" }, { LEADFLOW_RUNTIME_MODE: "deployment" }, { APP_ORIGIN: "https://example.test" }, { APP_ORIGIN: "http://localhost:4319" }, { WHATSAPP_LAB_DISPATCH_DATABASE_URL: env.DATABASE_URL }, { WHATSAPP_LAB_CURSOR_SECRET: env.WHATSAPP_LAB_WEBHOOK_SECRET }]) expect(() => labConfig({ ...env, ...extra })).toThrow("INVALID_LAB_CONFIG");
});
test("C13 exact Unicode limits, malformed code units, strict input, escaped emoji size", async () => {
  const key = "8ba7dcb2-afc7-4a0e-9e28-d6ad09b17d1f";
  expect(messageInput.safeParse({ idempotencyKey: key, text: "😀".repeat(4096) }).success).toBe(true);
  for (const text of ["", "x".repeat(4097), "a\0b", "a\ud800", "\udc00"]) expect(messageInput.safeParse({ idempotencyKey: key, text }).success).toBe(false);
  expect(messageInput.safeParse({ idempotencyKey: key, text: "Bien", role: "owner" }).success).toBe(false);
  const escaped = '{"idempotencyKey":"' + key + '","text":"' + '\\ud83d\\ude00'.repeat(4096) + '"}';
  expect((await boundedBytes(new Request(origin, { method: "POST", body: escaped }), 65536)).length).toBeLessThan(65536);
  expect(messageInput.safeParse(parseJson(new TextEncoder().encode(escaped))).success).toBe(true);
});
test("C02 signature is over original bytes, strict UTF-8, streaming size and nesting", async () => {
  const bytes = new TextEncoder().encode('{"x":1}'), signature = "sha256=" + createHmac("sha256", env.WHATSAPP_LAB_WEBHOOK_SECRET).update(bytes).digest("hex");
  expect(() => verifySignature(bytes, signature, env.WHATSAPP_LAB_WEBHOOK_SECRET)).not.toThrow();
  expect(() => verifySignature(new TextEncoder().encode('{"x":2}'), signature, env.WHATSAPP_LAB_WEBHOOK_SECRET)).toThrow("INVALID_SIGNATURE");
  expect(() => parseJson(new Uint8Array([0xed, 0xa0, 0x80]), true)).toThrow("MALFORMED_WEBHOOK");
  expect(() => parseJson(new TextEncoder().encode("[".repeat(34) + "0" + "]".repeat(34)), true)).toThrow("BODY_TOO_LARGE");
  await expect(boundedBytes(new Request(origin, { method: "POST", body: "x".repeat(12) }), 10)).rejects.toThrow("BODY_TOO_LARGE");
});
test("C03/C06 all entries and failed without metadata/callback; extensions never normalize", () => {
  const input = { object: "whatsapp_business_account", entry: ["123", "456"].map(id => ({ id, changes: [{ field: "messages", value: { statuses: [{ id: "wamid.test", status: "failed", timestamp: "1800000000", providerSecret: "not-to-persist", errors: [{ code: 131047, message: "private" }] }] } }] })) };
  const out = normalizeWebhook(input); expect(out).toHaveLength(2); expect(out[0]).toMatchObject({ account: "123", kind: "status", status: "failed", errorCodes: [131047] });
  expect(JSON.stringify(out)).not.toContain("not-to-persist"); expect(JSON.stringify(out)).not.toContain("private"); expect(out[0].phone).toBeUndefined(); expect(out[0].callback).toBeUndefined();
});
test("C02 maximum normalized updates is enforced without truncation", () => {
  const statuses = Array.from({ length: 1001 }, (_, i) => ({ id: "wamid." + i, status: "sent", timestamp: "1800000000" }));
  expect(() => normalizeWebhook({ object: "whatsapp_business_account", entry: [{ id: "123", changes: [{ field: "messages", value: { statuses } }] }] })).toThrow("BODY_TOO_LARGE");
});
test("C16 cursor integrity, actor/scope data and expiry are preserved in signed payload", () => {
  const c = { v: 1 as const, org: "8ba7dcb2-afc7-4a0e-9e28-d6ad09b17d1f", actor: "actor", resource: "conversations" as const, conversation: null, limit: 20, after: ["2026-12-14T00:00:00.123Z", "6d89513d-e2d1-43b0-ab70-928871e46673"] as [string, string], upperSequence: "20", expiresAt: "2026-12-14T00:15:00.000Z" };
  const token = encodeCursor(c, env.WHATSAPP_LAB_CURSOR_SECRET); expect(decodeCursor(token, env.WHATSAPP_LAB_CURSOR_SECRET)).toEqual(c);
  expect(() => decodeCursor(token.slice(0, -1) + (token.endsWith("a") ? "b" : "a"), env.WHATSAPP_LAB_CURSOR_SECRET)).toThrow("INVALID_CURSOR");
});

test("C09 full regular and enterprise identifier bounds survive normalization without truncation", () => {
  const body = (bsuid: string, parent: string) => ({ object: "whatsapp_business_account", entry: [{ id: "123", changes: [{ field: "messages", value: { metadata: { phone_number_id: "456" }, contacts: [{ user_id: bsuid, parent_user_id: parent }], messages: [{ id: "wamid.synthetic", timestamp: "1800000000", type: "text", text: { body: "Información sintética" } }] } }] }] });
  for (const n of [64, 65, 128]) { const bsuid = "PE." + "A".repeat(n), parent = "PE.ENT." + "B".repeat(128); expect(normalizeWebhook(body(bsuid, parent))[0]).toMatchObject({ bsuid, parent }); }
  for (const [b, p] of [["PE." + "A".repeat(129), "PE.ENT.B"], ["PE.A", "PE.ENT." + "B".repeat(129)], ["PE.A", "PE.B"]]) expect(() => normalizeWebhook(body(b, p))).toThrow("MALFORMED_WEBHOOK");
});

test("C10 identity system fields are validated after overriding the ordinary sender, before SQL", () => {
  const body = (system: Record<string, string | undefined>) => ({ object: "whatsapp_business_account", entry: [{ id: "123", changes: [{ field: "messages", value: { metadata: { phone_number_id: "456" }, messages: [{ id: "wamid.identity", from_user_id: "PE.ValidCurrent", timestamp: "1800000000", type: "system", system }] } }] }] });
  expect(normalizeWebhook(body({ type: "user_changed_user_id", user_id: "PE.ValidNew", previous_user_id: "PE.ValidOld" }))[0]).toMatchObject({ kind: "identity", bsuid: "PE.ValidNew", previous: "PE.ValidOld" });
  for (const system of [{ type: "user_changed_user_id", user_id: "invalid" }, { type: "user_changed_number", user_id: "PE.Valid", previous_user_id: "PE." + "x".repeat(129) }]) expect(() => normalizeWebhook(body(system))).toThrow("MALFORMED_WEBHOOK");
  expect(normalizeWebhook(body({ type: "not_an_identity_change", user_id: "PE.UntrustedReplacement" }))[0]).toMatchObject({ kind: "unsupported", bsuid: "PE.ValidCurrent" });
});
