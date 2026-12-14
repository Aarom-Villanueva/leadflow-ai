import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { labGate, LabError } from "./config";
import { boundedBytes, normalizeWebhook, parseJson, verifySignature } from "./webhook";
import { labPool, listPage, receiveUpdates, sendMessage } from "./service";

const headers = { "Cache-Control": "no-store" };
const errorResponse = (code: string, status: number, id: string, attemptId: string | null = null, retryAfter?: number) => Response.json({ code, message: status === 404 ? "Registro no encontrado." : "No se pudo completar la operación. Consulta el estado antes de reintentar.", requestId: id, attemptId }, { status, headers: { ...headers, ...(status === 429 ? { "Retry-After": String(retryAfter ?? 6) } : {}) } });
export async function whatsappRequest(request: Request, org?: string, conversation?: string) {
  const requestId = randomUUID();
  try {
    const config = labGate(); // before body, auth, pool creation or any secret-dependent service
    if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json" && request.method !== "GET") throw new LabError("UNSUPPORTED_MEDIA_TYPE", 415);
    if (org === undefined) {
      const bytes = await boundedBytes(request, 3_000_000); verifySignature(bytes, request.headers.get("x-hub-signature-256"), config.webhookSecret);
      const updates = normalizeWebhook(parseJson(bytes, true));
      await receiveUpdates(config, createHash("sha256").update(bytes).digest("hex"), updates);
      return Response.json({ status: true, requestId }, { headers });
    }
    if (!z.uuid().safeParse(org).success || (conversation && !z.uuid().safeParse(conversation).success)) throw new LabError("NOT_FOUND", 404);
    const { identityAuth } = await import("@/modules/identity/auth");
    const session = await (await identityAuth()).api.getSession({ headers: request.headers });
    if (!session) throw new LabError("UNAUTHENTICATED", 401);
    const db = labPool(process.env.DATABASE_URL!);
    if (request.method === "GET") {
      const query: Record<string, string> = {}; const params = new URL(request.url).searchParams;
      for (const [key, value] of params) { if (key in query) throw new LabError("INVALID_INPUT", 422); query[key] = value; }
      return Response.json({ ...await listPage(config, db, session.user.id, org, conversation, query), requestId }, { headers });
    }
    if (request.method !== "POST" || !conversation) throw new LabError("METHOD_NOT_ALLOWED", 405);
    if (request.headers.get("origin") !== config.origin) throw new LabError("FORBIDDEN_ORIGIN", 403);
    const body = parseJson(await boundedBytes(request, 65_536));
    const { outcome, status } = await sendMessage(config, db, session.user.id, org, conversation, body);
    return Response.json({ ...outcome, warningCode: status === 202 ? "SEND_RESULT_UNKNOWN" : null, requestId }, { status, headers });
  } catch (error) {
    if (error instanceof LabError) return errorResponse(error.code, error.status, requestId, error.attemptId, error.retryAfter);
    if (error instanceof z.ZodError) return errorResponse("INVALID_INPUT", 422, requestId);
    const code = typeof error === "object" && error && "code" in error ? error.code : undefined;
    if (code === "P0002") return errorResponse("NOT_FOUND", 404, requestId);
    if (code === "22021" || code === "22P05") return errorResponse("INVALID_INPUT", 422, requestId);
    return errorResponse(org === undefined ? "WEBHOOK_PERSISTENCE_FAILED" : "RESULT_NOT_CONFIRMED", 503, requestId);
  }
}
