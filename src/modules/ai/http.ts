import { z } from "zod";
import { identityAuth } from "@/modules/identity/auth";
import { hasTrustedOrigin, identityConfig } from "@/modules/identity/config";
import { boundedBody, consumeIdentityAttempt, safeError } from "@/modules/identity/http";
import { CommercialError } from "@/modules/leads/service";
import { identityPool } from "@/shared/database/runtime";
import { assistantState, runAssistant } from "./service";

const messages: Record<string, string> = {
  NOT_FOUND: "Registro no encontrado.", IDEMPOTENCY_KEY_REUSED: "Esa solicitud no coincide con la enviada antes. Vuelve a pedirla.",
  AI_IN_PROGRESS: "La solicitud anterior sigue en curso.", AI_BUSY: "Ya hay una generación en curso. Espera a que termine.",
  AI_DAILY_LIMIT: "Se alcanzó el límite diario de solicitudes de IA de esta instalación (día UTC).", AI_DISABLED: "El asistente de IA no está habilitado en este entorno.",
  AI_PROVIDER_NOT_CONFIGURED: "El asistente de IA no está configurado.", AI_UNAVAILABLE: "No se pudo iniciar la generación. No se consumió ninguna solicitud.",
  AI_RESULT_UNKNOWN: "No sabemos si la generación terminó. Consulta el estado; no se reintentará automáticamente.",
};
/** LF-034 HTTP boundary: session, organization and lead come from the session and the URL; the body carries only action, key and instructions. */
export async function assistantRequest(request: Request, org: string, leadId: string) {
  try {
    const mutation = request.method === "POST";
    if (!mutation && request.method !== "GET") return safeError("METHOD_NOT_ALLOWED", 405, "Método no permitido.");
    if (mutation && !hasTrustedOrigin(request.headers, identityConfig(process.env).origin)) return safeError("FORBIDDEN_ORIGIN", 403, "Solicitud no permitida.");
    const session = await (await identityAuth()).api.getSession({ headers: request.headers });
    if (!session) return safeError("UNAUTHENTICATED", 401, "Inicia sesión para continuar.");
    if (!z.uuid().safeParse(org).success) return safeError("NOT_FOUND", 404, messages.NOT_FOUND);
    const db = await identityPool(), headers = { "Cache-Control": "no-store" };
    if (!mutation) return Response.json(await assistantState(db, session.user.id, org, leadId), { headers });
    if (!await consumeIdentityAttempt(db, `ai:${session.user.id}`, 20)) return safeError("RATE_LIMITED", 429, "Demasiadas solicitudes. Espera un minuto.");
    let input: unknown;
    try { input = JSON.parse(await boundedBody(request, 4096)); } catch { return safeError("INVALID_INPUT", 422, "Solicitud inválida."); }
    return Response.json({ request: await runAssistant(db, session.user.id, org, leadId, input) }, { headers });
  } catch (error) {
    if (error instanceof z.ZodError) return safeError("INVALID_INPUT", 422, "Revisa la solicitud.");
    if (error instanceof CommercialError) return safeError(error.code, error.status, messages[error.code] ?? "No se pudo completar la operación.");
    // Never the provider's message or body.
    return safeError("DEPENDENCY_UNAVAILABLE", 503, "No pudimos completar la operación.");
  }
}
