import { createHash } from "node:crypto";
import { z } from "zod";
import { identityAuth } from "@/modules/identity/auth";
import { hasTrustedOrigin, identityConfig } from "@/modules/identity/config";
import { boundedBody, consumeIdentityAttempt, safeError } from "@/modules/identity/http";
import { CommercialError } from "@/modules/leads/service";
import { identityPool } from "@/shared/database/runtime";
import { ImportFileError, LIMITS, type ImportErrorCode } from "./limits";
import { parseImportFile } from "./parse";
import { confirmBatch, createBatch, discardBatch, errorsReport, getBatch, saveMapping } from "./service";

export type ImportAction = "create" | "get" | "mapping" | "confirm" | "discard" | "errors";
const methods: Record<ImportAction, string> = { create: "POST", get: "GET", mapping: "PUT", confirm: "POST", discard: "POST", errors: "GET" };
const fileMessages: Record<ImportErrorCode, [number, string]> = {
  FILE_TOO_LARGE: [413, "El archivo supera 5 MiB."], UNSUPPORTED_FORMAT: [415, "Solo se admiten archivos .csv o .xlsx cuyo contenido coincida con la extensión."],
  INVALID_ENCODING: [422, "El CSV debe estar en UTF-8."], MALFORMED_FILE: [422, "El archivo está dañado o incompleto."],
  MACROS_NOT_ALLOWED: [422, "Los libros con macros no se admiten."], EXTERNAL_LINKS_NOT_ALLOWED: [422, "Los libros con vínculos externos no se admiten."],
  TOO_MANY_ROWS: [422, "El archivo supera 5 000 filas."], TOO_MANY_COLUMNS: [422, "El archivo supera 50 columnas."],
  CELL_TOO_LONG: [422, "Una celda supera 10 000 caracteres."], EXPANSION_LIMIT: [422, "El contenido descomprimido supera 25 MiB."],
  EMPTY_FILE: [422, "El archivo no tiene cabecera ni filas."],
};
const commercialMessages: Record<string, string> = {
  NOT_FOUND: "La importación no existe, caducó o fue descartada.", FORBIDDEN: "Solo owner y admin pueden importar.",
  STALE_MAPPING: "El mapeo cambió en otra pestaña. Recarga la importación.", ALREADY_CONFIRMED: "Esta importación ya se confirmó.",
  IDEMPOTENCY_KEY_REUSED: "Esa confirmación no coincide con la enviada antes.", MAPPING_REQUIRED: "Primero valida el mapeo.",
  INVALID_REFERENCE: "La etapa o el responsable ya no están disponibles.", TOO_MANY_OPEN_IMPORTS: "Tienes demasiadas importaciones abiertas; confirma o descarta alguna.",
  INVALID_INPUT: "Revisa el mapeo.",
};

/** Reads at most `limit` bytes; one byte more means the file is too large. Nothing is materialized past the limit. */
async function readBytes(request: Request, limit: number): Promise<Uint8Array> {
  const reader = request.body?.getReader(); if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      length += value.byteLength; if (length > limit) throw new ImportFileError("FILE_TOO_LARGE");
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const all = new Uint8Array(length); let at = 0; for (const chunk of chunks) { all.set(chunk, at); at += chunk.byteLength; }
  return all;
}

export async function importsRequest(request: Request, org: string, action: ImportAction, id = "") {
  try {
    if (request.method !== methods[action]) return safeError("METHOD_NOT_ALLOWED", 405, "Método no permitido.");
    const mutation = request.method !== "GET";
    if (mutation && !hasTrustedOrigin(request.headers, identityConfig(process.env).origin)) return safeError("FORBIDDEN_ORIGIN", 403, "Solicitud no permitida.");
    const session = await (await identityAuth()).api.getSession({ headers: request.headers });
    if (!session) return safeError("UNAUTHENTICATED", 401, "Inicia sesión para continuar.");
    if (!z.uuid().safeParse(org).success) return safeError("NOT_FOUND", 404, commercialMessages.NOT_FOUND);
    const db = await identityPool(), actor = session.user.id;
    if (mutation && !await consumeIdentityAttempt(db, `imports:${actor}`, 30)) return safeError("RATE_LIMITED", 429, "Demasiadas operaciones de importación. Espera un minuto.");
    const headers = { "Cache-Control": "no-store" };
    switch (action) {
      case "create": {
        if (Number(request.headers.get("content-length") ?? 0) > LIMITS.fileBytes) throw new ImportFileError("FILE_TOO_LARGE");
        let fileName = "";
        try { fileName = decodeURIComponent(request.headers.get("x-import-filename") ?? ""); } catch { fileName = ""; }
        if (!fileName || fileName.length > 1024) throw new CommercialError(422, "INVALID_INPUT");
        const bytes = await readBytes(request, LIMITS.fileBytes);
        const table = parseImportFile(bytes, fileName), digest = createHash("sha256").update(bytes).digest("hex");
        return Response.json({ batch: await createBatch(db, actor, org, table, fileName, digest) }, { status: 201, headers });
      }
      case "get": return Response.json({ batch: await getBatch(db, actor, org, id) }, { headers });
      case "errors": return new Response(await errorsReport(db, actor, org, id), { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="incidencias-importacion.csv"', "X-Content-Type-Options": "nosniff" } });
      default: {
        let input: unknown;
        try { input = JSON.parse(await boundedBody(request, 4096)); } catch { throw new CommercialError(422, "INVALID_INPUT"); }
        if (action === "mapping") return Response.json({ batch: await saveMapping(db, actor, org, id, input) }, { headers });
        if (action === "confirm") return Response.json(await confirmBatch(db, actor, org, id, input), { headers });
        await discardBatch(db, actor, org, id); return Response.json({ discarded: true }, { headers });
      }
    }
  } catch (error) {
    if (error instanceof ImportFileError) { const [status, message] = fileMessages[error.code]; return safeError(error.code, status, message); }
    if (error instanceof z.ZodError) return safeError("INVALID_INPUT", 422, commercialMessages.INVALID_INPUT);
    if (error instanceof CommercialError) return safeError(error.code, error.status, commercialMessages[error.code] ?? "No se pudo completar la operación.");
    const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
    if (["23503", "23514"].includes(code)) return safeError("INVALID_REFERENCE", 422, commercialMessages.INVALID_REFERENCE);
    if (code === "23505") return safeError("IDEMPOTENCY_KEY_REUSED", 409, commercialMessages.IDEMPOTENCY_KEY_REUSED);
    // Unknown outcome (connection, audit or persistence failure): the confirmation transaction was not committed or its result is unknown.
    return safeError("DEPENDENCY_UNAVAILABLE", 503, "No pudimos completar la operación. Si confirmabas, reintenta: no se duplicará.");
  }
}
