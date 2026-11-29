import { z } from "zod";
import { identityAuth } from "@/modules/identity/auth";
import { hasTrustedOrigin, identityConfig } from "@/modules/identity/config";
import { boundedBody, consumeIdentityAttempt, safeError } from "@/modules/identity/http";
import { MailDeliveryPending, MailLost, MailUnavailable } from "@/modules/identity/local-mail";
import { identityPool } from "@/shared/database/runtime";
import { acceptInvitation, createInvitation, inspectInvitation, InvitationError, listInvitations, revokeInvitation } from "./service";
export type InvitationResource = "list" | "create" | "revoke" | "inspect" | "accept";
const METHODS: Record<InvitationResource, string> = { list: "GET", create: "POST", revoke: "PATCH", inspect: "POST", accept: "POST" };
const LIMITS: Partial<Record<InvitationResource, [string, number]>> = { inspect: ["invitation-inspect:", 60], accept: ["invitation-accept:", 20] };
/** Static messages by code: nothing the client sent (address, token) is echoed back. */
const MESSAGES: Record<string, string> = {
  ALREADY_MEMBER: "Esa dirección ya pertenece al equipo.", MEMBERSHIP_REVOKED: "Esa persona tuvo acceso y fue revocada: un administrador debe restaurarla desde el equipo.",
  PENDING_EXISTS: "Ya hay una invitación pendiente para esa dirección.", TOO_MANY_PENDING: "Hay demasiadas invitaciones pendientes. Revoca alguna antes de invitar.",
  VERSION_CONFLICT: "La invitación cambió. Recarga los datos antes de intentarlo de nuevo.", ALREADY_ACCEPTED: "La invitación ya fue aceptada.", INVALID_STATE: "La invitación ya no puede revocarse.",
  TOKEN_USED: "Esta invitación ya se usó.", REVOKED: "Esta invitación fue revocada.", EXPIRED: "Esta invitación venció.", INVITER_NOT_AUTHORIZED: "Quien te invitó ya no puede conceder acceso. Pide una invitación nueva.",
  MAIL_LOST: "La invitación se guardó, pero su correo local se perdió y no puede entregarse. Revócala e invita de nuevo.", MAIL_PENDING: "La invitación se guardó, pero el correo local aún no se entregó. Reintenta el mismo intento para completarlo.", IDEMPOTENCY_CONFLICT: "Esa solicitud ya se usó con otros datos.", RECIPIENT_MISMATCH: "Esta invitación es para otra dirección de correo.", EMAIL_NOT_VERIFIED: "Verifica tu correo antes de aceptar.",
};
export async function invitationRequest(request: Request, resource: InvitationResource, organization = "", invitation = "") {
  try {
    if (request.method !== METHODS[resource]) return safeError("METHOD_NOT_ALLOWED", 405, "Método no permitido.");
    const reading = request.method === "GET";
    if (!reading && !hasTrustedOrigin(request.headers, identityConfig(process.env).origin)) return safeError("FORBIDDEN_ORIGIN", 403, "Solicitud no permitida.");
    const session = await (await identityAuth()).api.getSession({ headers: request.headers });
    if (!session) return safeError("UNAUTHENTICATED", 401, "Inicia sesión para continuar.");
    const org = resource === "list" || resource === "create" || resource === "revoke";
    if (org && (!z.uuid().safeParse(organization).success || (resource === "revoke" && !z.uuid().safeParse(invitation).success))) return safeError("NOT_FOUND", 404, "Registro no encontrado.");
    const db = await identityPool(), actor = session.user.id; let result: unknown, status = 200;
    if (reading) {
      const params = new URL(request.url).searchParams;
      if ([...params.keys()].some(key => params.getAll(key).length !== 1)) throw new InvitationError(422, "INVALID_INPUT");
      result = await listInvitations(db, actor, organization, Object.fromEntries(params));
    } else {
      const limit = LIMITS[resource];
      if (!await consumeIdentityAttempt(db, limit ? limit[0] + actor : "organization-admin:" + actor, limit ? limit[1] : 120)) { const error = safeError("RATE_LIMITED", 429, "Demasiados intentos. Espera un minuto."); error.headers.set("Retry-After", "60"); return error; }
      let input: unknown; try { input = JSON.parse(await boundedBody(request, 2048)); } catch { throw new InvitationError(422, "INVALID_INPUT"); }
      if (resource === "create") { const created = await createInvitation(db, actor, organization, input); result = created.receipt; status = created.created ? 201 : 200; }
      else if (resource === "revoke") result = await revokeInvitation(db, actor, organization, invitation, input);
      else if (resource === "inspect") result = await inspectInvitation(db, actor, input);
      else result = await acceptInvitation(db, actor, input);
    }
    return Response.json(result, { status, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const pg = error as { code?: string; message?: string };
    let status = error instanceof InvitationError ? error.status : 503, code = error instanceof InvitationError ? error.code : "DEPENDENCY_UNAVAILABLE";
    if (error instanceof MailUnavailable) { status = 503; code = "MAIL_UNAVAILABLE"; }
    if (error instanceof MailDeliveryPending) { status = 503; code = "MAIL_PENDING"; }
    if (error instanceof MailLost) { status = 503; code = "MAIL_LOST"; }
    if (error instanceof z.ZodError || ["22023", "22021", "22P05", "22P02", "22003"].includes(pg.code ?? "")) { status = 422; code = "INVALID_INPUT"; }
    if (pg.code === "P0002") { status = 404; code = "NOT_FOUND"; }
    if (pg.code === "42501") { status = 403; code = "FORBIDDEN"; }
    if (["40001", "40P01", "23505"].includes(pg.code ?? "")) { status = 409; code = "CONFLICT"; }
    if (pg.code === "P0001" && pg.message && pg.message in MESSAGES) { status = ["RECIPIENT_MISMATCH", "EMAIL_NOT_VERIFIED"].includes(pg.message) ? 403 : 409; code = pg.message; }
    const message = MESSAGES[code] ?? (status === 404 ? "Registro no encontrado." : status === 403 ? "No tienes permiso para esta operación." : status === 409 ? "Los datos cambiaron. Recarga antes de intentarlo de nuevo." : status === 422 ? "Revisa los datos enviados." : code === "MAIL_UNAVAILABLE" ? "El envío de correo local no está disponible en este entorno." : "No pudimos completar la operación. El resultado puede no estar confirmado; conserva el intento para reintentarlo.");
    return safeError(code, status, message);
  }
}
