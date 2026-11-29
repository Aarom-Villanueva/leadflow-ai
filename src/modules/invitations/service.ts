import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { Pool } from "pg";
import { withActor } from "@/shared/database/runtime";
import { invitationLink, sendLocalMail } from "@/modules/identity/local-mail";
import { identityConfig } from "@/modules/identity/config";
import { acceptInput, inspectInput, inviteInput, invitationCursor, pageInput, revokeInput, tokenShape, type InvitationItem, type InvitationPreview, type InvitationReceipt } from "./contracts";
export class InvitationError extends Error { constructor(public status: number, public code: string) { super(code); } }
type Stored = InvitationReceipt & { replayed: boolean };
/** El token en claro solo existe aquí y en el mensaje local; la base guarda únicamente este hash. */
export const hashToken = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");
const org = (value: string) => { if (!z.uuid().safeParse(value).success) throw new InvitationError(404, "NOT_FOUND"); return value.toLowerCase(); };
const strip = ({ replayed, ...receipt }: Stored) => { void replayed; return receipt as InvitationReceipt; };
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

export async function createInvitation(db: Pool, actor: string, organization: string, raw: unknown): Promise<{ receipt: InvitationReceipt; created: boolean }> {
  const id = org(organization), { requestId, email, role } = inviteInput.parse(raw), token = newToken();
  const stored = await withActor(db, actor, async client => {
    const value = (await client.query<{ value: Stored }>("select lf_invitation_create($1,$2,$3::jsonb,$4) as value", [id, requestId, JSON.stringify({ email, role }), hashToken(token)])).rows[0].value;
    // The message is handed over inside the transaction: if delivery fails nothing is stored; an identical retry sends nothing again.
    if (!value.replayed) await sendLocalMail({ to: email, kind: "invitation", subject: "Invitación a una organización en LeadFlow AI", text: `Te invitaron a unirte con el rol ${role}. Abre este enlace con la cuenta de esta dirección: ${invitationLink(identityConfig(process.env).origin, token)}` });
    return value;
  });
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
