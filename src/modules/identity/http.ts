import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { hasTrustedOrigin, identityConfig } from "./config";
import { identityAuth } from "./auth";
import { localMailAvailable } from "./local-mail";
import { identityPool } from "@/shared/database/runtime";

export function safeError(code: string, status: number, message: string) {
  return Response.json({ code, message, requestId: randomUUID() }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function boundedBody(request: Request, limit: number): Promise<string> {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) { await reader.cancel(); throw new Error("Request body too large"); }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally { reader.releaseLock(); }
}

export async function consumeIdentityAttempt(db: Pool, key: string, max = 5): Promise<boolean> {
  const digest = createHash("sha256").update(key).digest("hex");
  const result = await db.query<{ attempts: number }>(`
    insert into auth_attempts (key, window_start, attempts)
    values ($1, date_trunc('minute', clock_timestamp()), 1)
    on conflict (key) do update set
      attempts=case when auth_attempts.window_start < date_trunc('minute',clock_timestamp()) then 1 else auth_attempts.attempts+1 end,
      window_start=date_trunc('minute',clock_timestamp())
    returning attempts
  `, [digest]);
  return result.rows[0].attempts <= max;
}

/** Sends the verification message to the session's own address only, through Better Auth. */
async function sendVerification(request: Request) {
  const auth = await identityAuth(), session = await auth.api.getSession({ headers: request.headers });
  if (!session) return safeError("UNAUTHENTICATED", 401, "Inicia sesión para continuar.");
  if (!await consumeIdentityAttempt(await identityPool(), "verification-send:" + session.user.id, 5)) { const limited = safeError("RATE_LIMITED", 429, "Demasiados intentos. Espera un minuto."); limited.headers.set("Retry-After", "60"); return limited; }
  if (session.user.emailVerified) return Response.json({ status: true, alreadyVerified: true }, { headers: { "Cache-Control": "no-store" } });
  try { await auth.api.sendVerificationEmail({ body: { email: session.user.email }, headers: request.headers }); }
  catch { return safeError("NOT_AVAILABLE", 404, "El envío de verificación no está disponible en este entorno."); }
  return Response.json({ status: true }, { headers: { "Cache-Control": "no-store" } });
}

/** Better Auth validates the signed token and marks the address verified; the token travels in the body, never in a logged URL. */
async function confirmVerification(raw: string) {
  let token: unknown; try { token = (JSON.parse(raw) as { token?: unknown }).token; } catch { return safeError("INVALID_INPUT", 422, "Solicitud inválida."); }
  if (typeof token !== "string" || token.length < 20 || token.length > 2048) return safeError("INVALID_INPUT", 422, "El enlace no es válido o venció.");
  if (!await consumeIdentityAttempt(await identityPool(), "verification-confirm:" + token, 10)) { const limited = safeError("RATE_LIMITED", 429, "Demasiados intentos. Espera un minuto."); limited.headers.set("Retry-After", "60"); return limited; }
  try { await (await identityAuth()).api.verifyEmail({ query: { token } }); }
  catch { return safeError("INVALID_TOKEN", 422, "El enlace no es válido o venció."); }
  return Response.json({ status: true }, { headers: { "Cache-Control": "no-store" } });
}

const strictJson = (raw: string, keys: string[]): Record<string, unknown> | undefined => {
  try { const value = JSON.parse(raw) as unknown; if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined; const own = Object.keys(value); return own.length === keys.length && keys.every(key => own.includes(key)) ? value as Record<string, unknown> : undefined; }
  catch { return undefined; }
};
const limited = () => { const response = safeError("RATE_LIMITED", 429, "Demasiados intentos. Espera un minuto."); response.headers.set("Retry-After", "60"); return response; };
const RESET_REQUESTED = "Si existe una cuenta con esa dirección, te enviamos un enlace para restablecer la contraseña. Caduca en una hora.";
/**
 * LF-032: same public answer whether or not the account exists, and whether or not local delivery worked for an existing one. Only an unavailable
 * local adapter is reported, and that is decided before looking up any account. A minimum response time hides the lookup.
 */
async function requestReset(raw: string) {
  const body = strictJson(raw, ["email"]), email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return safeError("INVALID_INPUT", 422, "Revisa la dirección de correo.");
  if (!localMailAvailable()) return safeError("NOT_AVAILABLE", 404, "La recuperación de contraseña no está disponible en este entorno.");
  if (!await consumeIdentityAttempt(await identityPool(), "password-reset-request:" + email, 3)) return limited();
  const started = Date.now();
  try { await (await identityAuth()).api.requestPasswordReset({ body: { email } }); } catch { /* not revealed: the answer must not depend on the account */ }
  const wait = 400 - (Date.now() - started); if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
  return Response.json({ status: true, message: RESET_REQUESTED }, { headers: { "Cache-Control": "no-store" } });
}
/** LF-032: Better Auth consumes the single-use token, revokes the sessions and writes the password in one transaction. */

/**
 * LF-032 contract v2: resets of one account are serialized among themselves and against email sign-in with a PostgreSQL advisory lock per
 * account (exclusive for a reset, shared for a sign-in), held for the whole Better Auth call. The lock lives on a separate coordination pool, so
 * a waiter never holds a connection the application pool needs; lock order is always (1) account lock, then (2) Better Auth's rows. A wait over
 * five seconds or a coordination failure fails closed (503, nothing changed). Better Auth still validates, consumes, revokes and writes.
 */
let coordination: Pool | undefined;
function coordinationPool() {
  if (!coordination) {
    coordination = new Pool({ connectionString: identityConfig(process.env).databaseUrl, max: 5, connectionTimeoutMillis: 5000, idleTimeoutMillis: 1000, allowExitOnIdle: true });
    coordination.on("error", () => {});
  }
  return coordination;
}
async function withAccountLock<T>(email: string, mode: "exclusive" | "shared", action: () => Promise<T>): Promise<T> {
  const client = await coordinationPool().connect(); let broken = false; const onError = () => { broken = true; }; client.on("error", onError);
  try {
    await client.query("begin"); await client.query("set local lock_timeout = '5s'");
    await client.query(`select ${mode === "shared" ? "pg_advisory_xact_lock_shared" : "pg_advisory_xact_lock"}(hashtextextended($1, 0))`, ["lf032-account:" + email.trim().toLowerCase()]);
    return await action();
  } finally {
    await client.query("rollback").catch(() => { broken = true; }); client.off("error", onError); client.release(broken);
  }
}
const resetAccountEmail = async (token: string) => (await (await identityPool()).query<{ email: string }>(
  'select u.email from "verification" v join "user" u on u.id = v."value" where v.identifier = $1', [createHash("sha256").update("reset-password:" + token).digest("base64url")])).rows[0]?.email;

async function confirmReset(raw: string) {
  const body = strictJson(raw, ["token", "newPassword"]);
  if (!body || typeof body.newPassword !== "string" || body.newPassword.length > 1024) return safeError("INVALID_INPUT", 422, "Revisa los datos enviados.");
  if (typeof body.token !== "string" || !/^[A-Za-z0-9]{24}$/.test(body.token)) return safeError("INVALID_TOKEN", 422, "El enlace no es válido o venció. Pide uno nuevo.");
  if (!await consumeIdentityAttempt(await identityPool(), "password-reset-confirm:" + body.token, 5)) return limited();
  const token = body.token, newPassword = body.newPassword, change = async () => (await identityAuth()).api.resetPassword({ body: { token, newPassword } });
  try { const email = await resetAccountEmail(token); await (email ? withAccountLock(email, "exclusive", change) : change()); }
  catch (error) {
    const code = (error as { body?: { code?: string } }).body?.code;
    if (code === "INVALID_TOKEN" || code === "USER_NOT_FOUND") return safeError("INVALID_TOKEN", 422, "El enlace no es válido, venció o ya se usó. Pide uno nuevo.");
    if (code === "PASSWORD_TOO_SHORT" || code === "PASSWORD_TOO_LONG") return safeError("INVALID_PASSWORD", 422, "La contraseña debe tener entre 12 y 128 caracteres.");
    throw error; // unknown outcome: the caller answers 503 and the screen keeps the result as uncertain
  }
  return Response.json({ status: true }, { headers: { "Cache-Control": "no-store" } });
}

export async function handleAuth(request: Request) {
  try {
    const config = identityConfig(process.env);
    const path = new URL(request.url).pathname;
    let forwarded = request, signInEmail: string | undefined;
    if (request.method === "GET" && !path.endsWith("/get-session")) return safeError("NOT_AVAILABLE", 404, "Esta función todavía no está disponible.");
    if (request.method !== "GET") {
      if (!hasTrustedOrigin(request.headers, config.origin)) return safeError("FORBIDDEN_ORIGIN", 403, "Solicitud no permitida.");
      if (Number(request.headers.get("content-length") ?? 0) > 8192) return safeError("INVALID_INPUT", 422, "Solicitud demasiado grande.");
      let raw: string;
      try { raw = await boundedBody(request, 8192); }
      catch { return safeError("INVALID_INPUT", 422, "Solicitud demasiado grande."); }
      forwarded = new Request(request.url, { method: request.method, headers: request.headers, body: raw });
      const endpoint = new URL(request.url).pathname.split("/").at(-1);
      // Better Auth uses /sign-in/email and /sign-up/email; match the complete suffix.
      if (path.endsWith("/sign-in/email") || path.endsWith("/sign-up/email")) {
        let email: unknown;
        try { email = (JSON.parse(raw) as { email?: unknown }).email; } catch { return safeError("INVALID_INPUT", 422, "Solicitud inválida."); }
        if (typeof email !== "string" || email.length > 254) return safeError("INVALID_INPUT", 422, "Revisa los datos ingresados.");
        if (path.endsWith("/sign-in/email")) signInEmail = email;
        if (!await consumeIdentityAttempt(await identityPool(), path + ":" + email.trim().toLowerCase())) {
          const response = safeError("RATE_LIMITED", 429, "Demasiados intentos. Espera un minuto.");
          response.headers.set("Retry-After", "60");
          return response;
        }
      } else if (endpoint === "request-password-reset") {
        return await requestReset(raw);
      } else if (endpoint === "reset-password") {
        return await confirmReset(raw);
      } else if (endpoint === "send-verification-email") {
        return await sendVerification(request);
      } else if (endpoint === "verify-email") {
        return await confirmVerification(raw);
      } else if (endpoint !== "sign-out") {
        // Email delivery, password resets and other account mutations are not enabled in this increment.
        return safeError("NOT_AVAILABLE", 404, "Esta función todavía no está disponible.");
      }
    }
    // A sign-in waits for any confirmation in progress on the same account (contract v2), so it never authenticates with a password being replaced.
    const run = async () => (await identityAuth()).handler(forwarded);
    const result = signInEmail ? await withAccountLock(signInEmail, "shared", run) : await run();
    result.headers.set("Cache-Control", "no-store");
    return result;
  } catch { return safeError("IDENTITY_UNAVAILABLE", 503, "El acceso no está disponible temporalmente."); }
}
