import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { LabError } from "./config";
import { validText } from "./contracts";
const obj = z.record(z.string(), z.unknown());
const str = (v: unknown, max = 256): string | undefined => { if (v === undefined) return undefined; if (typeof v !== "string" || !v.length || Array.from(v).length > max || !validText(v)) throw new LabError("MALFORMED_WEBHOOK", 400); return v; };
const object = (v: unknown) => obj.parse(v);
const array = (v: unknown): unknown[] => { if (!Array.isArray(v)) throw new LabError("MALFORMED_WEBHOOK", 400); return v; };
export interface Update { account: string; phone?: string; kind: string; timestamp: string; id?: string; bsuid?: string; previous?: string; parent?: string; waId?: string; name?: string; text?: string; status?: string; callback?: string; recipient?: string; event?: string; errorCodes?: number[] }
export async function boundedBytes(request: Request, maximum: number): Promise<Uint8Array> {
  const reader = request.body?.getReader(); if (!reader) throw new LabError("INVALID_INPUT", 422);
  const parts: Uint8Array[] = []; let size = 0;
  try { for (;;) { const r = await reader.read(); if (r.done) break; size += r.value.length; if (size > maximum) { await reader.cancel(); throw new LabError("BODY_TOO_LARGE", 413); } parts.push(r.value); } }
  finally { reader.releaseLock(); }
  const output = new Uint8Array(size); let at = 0; for (const part of parts) { output.set(part, at); at += part.length; } return output;
}
export function parseJson(bytes: Uint8Array, webhook = false): unknown {
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const stack: [unknown, number][] = [[value, 0]];
    while (stack.length) { const [v, depth] = stack.pop()!; if (depth > 32) throw new LabError("BODY_TOO_LARGE", 413); if (v !== null && typeof v === "object") for (const child of Object.values(v)) stack.push([child, depth + 1]); }
    return value;
  } catch (error) { if (error instanceof LabError) throw error; throw new LabError(webhook ? "MALFORMED_WEBHOOK" : "INVALID_INPUT", webhook ? 400 : 422); }
}
export function verifySignature(bytes: Uint8Array, signature: string | null, secret: string) {
  if (!signature || !/^sha256=[a-fA-F0-9]{64}$/.test(signature)) throw new LabError("INVALID_SIGNATURE", 401);
  const expected = createHmac("sha256", secret).update(bytes).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature.slice(7), "hex"))) throw new LabError("INVALID_SIGNATURE", 401);
}
/** Normalized allowlist only. No org from payload, raw provider errors, URLs or unrecognized extensions. */
export function normalizeWebhook(raw: unknown): Update[] {
  try {
    const root = object(raw); if (root.object !== "whatsapp_business_account") throw new LabError("MALFORMED_WEBHOOK", 400);
    const out: Update[] = [];
    const push = (u: Update) => { if (out.length >= 1000) throw new LabError("BODY_TOO_LARGE", 413); if (!u.account || !/^\d{1,32}$/.test(u.account) || !/^\d{1,12}$/.test(u.timestamp)) throw new LabError("MALFORMED_WEBHOOK", 400); out.push(u); };
    for (const e of array(root.entry)) {
      const entry = object(e), account = str(entry.id, 32)!;
      for (const c of array(entry.changes)) {
        const change = object(c), value = object(change.value), meta = value.metadata === undefined ? {} : object(value.metadata), phone = str(meta.phone_number_id, 32);
        if (change.field === "account_update") { push({ account, phone, kind: "account_update", event: str(value.event, 64), timestamp: String(entry.time ?? "0") }); continue; }
        if (change.field !== "messages" && change.field !== "smb_message_echoes") { push({ account, phone, kind: "unsupported", timestamp: String(entry.time ?? "0") }); continue; }
        const contacts = value.contacts === undefined ? [] : array(value.contacts).map(object);
        for (const item of value.messages === undefined ? [] : array(value.messages)) {
          const m = object(item), type = str(m.type, 64), contact = contacts.find(x => x.user_id === m.from_user_id || x.wa_id === m.from) ?? contacts[0];
          const profile = contact?.profile === undefined ? {} : object(contact.profile);
          const bsuid = str(m.from_user_id ?? contact?.user_id, 131);
          if (bsuid && !/^[A-Z]{2}\.[A-Za-z0-9]{1,128}$/.test(bsuid)) throw new LabError("MALFORMED_WEBHOOK", 400);
          const parent = str(m.parent_user_id ?? contact?.parent_user_id, 135), waId = str(contact?.wa_id, 20);
          if ((parent && !/^[A-Z]{2}\.ENT\.[A-Za-z0-9]{1,128}$/.test(parent)) || (waId && !/^\d{6,20}$/.test(waId))) throw new LabError("MALFORMED_WEBHOOK", 400);
          const base: Update = { account, phone, id: str(m.id)!, timestamp: str(m.timestamp, 12)!, kind: type === "text" && change.field !== "smb_message_echoes" ? "message" : "unsupported", bsuid, parent, waId, name: str(profile.name, 256) };
          if (!base.id) throw new LabError("MALFORMED_WEBHOOK", 400);
          if (type === "system") { const system = object(m.system); base.event = str(system.type, 64); if (["user_changed_number", "user_changed_user_id"].includes(base.event ?? "")) { base.kind = "identity"; base.previous = str(system.previous_user_id, 131); base.bsuid = str(system.user_id ?? m.from_user_id ?? contact?.user_id, 131); } }
          if ([base.bsuid, base.previous].some(id => id !== undefined && !/^[A-Z]{2}\.[A-Za-z0-9]{1,128}$/.test(id))) throw new LabError("MALFORMED_WEBHOOK", 400);
          if (base.kind === "message") { base.text = str(object(m.text).body, 4096); if (!base.text) throw new LabError("MALFORMED_WEBHOOK", 400); }
          if (change.field === "smb_message_echoes") base.event = "business_app_echo";
          push(base);
        }
        for (const item of value.statuses === undefined ? [] : array(value.statuses)) {
          const s = object(item), status = str(s.status, 16);
          if (!["sent", "delivered", "read", "failed"].includes(status ?? "")) continue;
          const callback = str(s.biz_opaque_callback_data, 512); if (callback && !z.uuid().safeParse(callback).success) throw new LabError("MALFORMED_WEBHOOK", 400);
          const errors = s.errors === undefined ? [] : array(s.errors).map(x => object(x).code).filter((n): n is number => typeof n === "number" && Number.isSafeInteger(n)).slice(0, 16);
          push({ account, phone, kind: "status", id: str(s.id)!, timestamp: str(s.timestamp, 12)!, status, callback, recipient: str(s.recipient_user_id, 131), errorCodes: errors });
        }
      }
    }
    if (!out.length) throw new LabError("MALFORMED_WEBHOOK", 400); return out;
  } catch (error) { if (error instanceof LabError) throw error; throw new LabError("MALFORMED_WEBHOOK", 400); }
}
