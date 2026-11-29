import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { Pool } from "pg";
import { withActor } from "@/shared/database/runtime";
import { digest, discardStagedMail, invitationLink, MailLost, publishedFor, publishStagedMail, readStagedMail, removeStagedFile, stageLocalMail, staleStagedMail } from "@/modules/identity/local-mail";
import { identityConfig } from "@/modules/identity/config";
import { acceptInput, inspectInput, inviteInput, invitationCursor, pageInput, revokeInput, tokenShape, type InvitationItem, type InvitationPreview, type InvitationReceipt } from "./contracts";
export class InvitationError extends Error { constructor(public status: number, public code: string) { super(code); } }
type Stored = InvitationReceipt & { replayed: boolean; hashMatches: boolean };
/** El token en claro solo existe aquí y en el mensaje local; la base guarda únicamente este hash. */
export const hashToken = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");
const org = (value: string) => { if (!z.uuid().safeParse(value).success) throw new InvitationError(404, "NOT_FOUND"); return value.toLowerCase(); };
const strip = ({ replayed, hashMatches, ...receipt }: Stored) => { void replayed; void hashMatches; return receipt as InvitationReceipt; };
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/**
 * Barrido consciente de la base (contrato v1.2, regla 4): un preparado antiguo se elimina solo si ya está publicado, o si su token no pertenece a
 * una invitación pendiente. Una entrega confirmada aún pendiente nunca se elimina. Mejor esfuerzo: un fallo no afecta a la solicitud.
 */
export async function sweepPreparedInvitations(db: Pool, maxAge?: number): Promise<void> {
  for (const entry of staleStagedMail(undefined, undefined, maxAge)) {
    try {
      const token = entry.message && tokenOf(entry.message.text);
      if (!entry.published && token) {
        const state = (await db.query<{ state: string | null }>("select lf_invitation_delivery_state($1) as state", [hashToken(token)])).rows[0].state;
        if (state === "pending") continue;
      }
      removeStagedFile(entry);
    } catch { /* keep it: the next sweep decides */ }
  }
}
/** Token de 43 caracteres base64url dentro del enlace del mensaje preparado. */
const tokenOf = (text: string) => /#token=([A-Za-z0-9_-]{43})\b/.exec(text)?.[1];
/**
 * Entrega en dos fases (docs/specs/LF-031.md, «Correcciones…», punto 4): se prepara el mensaje, se confirma la base y solo entonces se
 * publica. Un fallo del COMMIT deja el preparado sin publicar y repetir la misma clave reutiliza su token; un fallo de publicación tras el
 * COMMIT devuelve `MailDeliveryPending` y repetir la misma clave publica exactamente un correo.
 */
export async function createInvitation(db: Pool, actor: string, organization: string, raw: unknown): Promise<{ receipt: InvitationReceipt; created: boolean }> {
  const id = org(organization), { requestId, email, role } = inviteInput.parse(raw);
  await sweepPreparedInvitations(db);
  const key = digest(`${id}|${actor}|${requestId}`), payload = digest(JSON.stringify({ email, role }));
  let staged = readStagedMail(key, payload);
  if (!staged) {
    const fresh = newToken(), message = { to: email, kind: "invitation" as const, subject: "Invitación a una organización en LeadFlow AI", text: `Te invitaron a unirte con el rol ${role}. Abre este enlace con la cuenta de esta dirección: ${invitationLink(identityConfig(process.env).origin, fresh)}` };
    stageLocalMail(message, key, payload, digest(fresh));
    staged = readStagedMail(key, payload); // the oldest prepared message wins, so racing identical requests converge on one token
  }
  const token = staged && tokenOf(staged.message.text); if (!staged || !token) throw new InvitationError(503, "MAIL_UNAVAILABLE");
  const variant = staged.variant;
  // A rejection of THIS call never removes the prepared message: a concurrent call with the same actor, key and payload may already have
  // committed this very request (contrato v1.2, regla 1). Only the database can tell, through a mismatching replay or the sweep.
  const stored = await withActor(db, actor, async client => (await client.query<{ value: Stored }>("select lf_invitation_create($1,$2,$3::jsonb,$4) as value", [id, requestId, JSON.stringify({ email, role }), hashToken(token)])).rows[0].value);
  // A mismatching replay means the stored invitation belongs to an earlier token of this same request: this call's prepared message is never
  // needed. Delivery is complete only if a message for this request was published; otherwise the original prepared message was lost.
  if (stored.replayed && !stored.hashMatches) { discardStagedMail(key, payload, variant); if (!publishedFor(key, payload)) throw new MailLost(); }
  else if (publishStagedMail(key, payload, variant) === "lost") throw new MailLost();
  return { receipt: strip(stored), created: !stored.replayed };
}
export async function revokeInvitation(db: Pool, actor: string, organization: string, invitationId: string, raw: unknown): Promise<InvitationReceipt> {
  const id = org(organization); if (!z.uuid().safeParse(invitationId).success) throw new InvitationError(404, "NOT_FOUND");
  const { requestId, version } = revokeInput.parse(raw);
  const stored = await withActor(db, actor, async client => (await client.query<{ value: Stored }>("select lf_invitation_revoke($1,$2,$3::jsonb) as value", [id, requestId, JSON.stringify({ invitationId: invitationId.toLowerCase(), version })])).rows[0].value);
  return strip(stored);
}
export async function listInvitations(db: Pool, actor: string, organization: string, raw: unknown): Promise<{ items: InvitationItem[]; nextCursor: string | null }> {
  const id = org(organization), { limit, cursor } = pageInput.parse(raw); let after: z.infer<typeof invitationCursor> | undefined;
  if (cursor) { try { after = invitationCursor.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))); if (after.org !== id) throw Error(); } catch { throw new InvitationError(422, "INVALID_CURSOR"); } }
  const rows = await withActor(db, actor, async client => (await client.query<{ value: (InvitationItem & { cursorAt: string })[] }>("select lf_invitation_list($1,$2,$3,$4) as value", [id, after?.at ?? null, after?.id ?? null, limit + 1])).rows[0].value);
  const page = rows.slice(0, limit), last = page.at(-1);
  return { items: page.map(({ cursorAt, ...item }) => { void cursorAt; return item; }), nextCursor: rows.length > limit && last ? encode({ org: id, id: last.id, at: last.cursorAt }) : null };
}
export async function inspectInvitation(db: Pool, actor: string, raw: unknown): Promise<InvitationPreview> {
  const { token } = inspectInput.parse(raw); if (!tokenShape.safeParse(token).success) throw new InvitationError(404, "NOT_FOUND");
  return withActor(db, actor, async client => (await client.query<{ value: InvitationPreview }>("select lf_invitation_inspect($1) as value", [hashToken(token)])).rows[0].value);
}
export async function acceptInvitation(db: Pool, actor: string, raw: unknown): Promise<InvitationReceipt> {
  const { requestId, token } = acceptInput.parse(raw); if (!tokenShape.safeParse(token).success) throw new InvitationError(404, "NOT_FOUND");
  const stored = await withActor(db, actor, async client => (await client.query<{ value: Stored }>("select lf_invitation_accept($1,$2) as value", [requestId, hashToken(token)])).rows[0].value);
  return strip(stored);
}
