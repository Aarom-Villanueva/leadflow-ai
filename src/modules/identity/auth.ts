import { AsyncLocalStorage } from "node:async_hooks";
import { betterAuth } from "better-auth";
import type { Pool } from "pg";
import { identityConfig } from "./config";
import { identityPool } from "@/shared/database/runtime";
import { passwordResetLink, sendLocalMail, verificationLink } from "./local-mail";

/**
 * LF-032 contract v3: the HTTP boundary reads the account's credential version before Better Auth verifies a password and passes it here; the
 * session row carries it and a PostgreSQL trigger refuses the insertion if the password changed in between (SQLSTATE LF033).
 */
export const credentialContext = new AsyncLocalStorage<{ credentialVersion?: number; credentialChanged?: boolean }>();
/** SQLSTATE of a database error, also when wrapped by the adapter. */
export function sqlState(error: unknown): string | undefined {
  for (let current = error, depth = 0; current && typeof current === "object" && depth < 4; current = (current as { cause?: unknown }).cause, depth++) {
    const code = (current as { code?: unknown }).code; if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
  }
  return undefined;
}

export function createIdentityAuth(db: Pool, config: { origin: string; secret: string }, credentialVersions = false) {
  // A connection lost in the middle of a transaction (contract v3) must fail only that request: a checked-out client emits "error", and with no
  // listener that would crash the process. The pool then discards the broken client instead of reusing it.
  const guarded = new WeakSet<object>();
  db.on("acquire", client => { if (!guarded.has(client)) { guarded.add(client); client.on("error", () => {}); } });
  return betterAuth({
    database: db,
    secret: config.secret,
    baseURL: config.origin,
    trustedOrigins: [config.origin],
    emailAndPassword: {
      enabled: true, minPasswordLength: 12, maxPasswordLength: 128,
      // LF-032: Better Auth issues a random single-use token bound to the account, consumes it and revokes every session of the account in the
      // same transaction as the password write. Delivery only through the local adapter (fails closed outside a loopback lab).
      resetPasswordTokenExpiresIn: 60 * 60, revokeSessionsOnPasswordReset: true,
      // After a confirmed change, the other outstanding links of the account are deleted (cleanup). Correctness does not depend on it (contract v3):
      // every link is sealed with the credential version and an older one is refused inside the recovery transaction. A failure here answers 503.
      onPasswordReset: async ({ user }) => { await db.query('delete from "verification" where "value"=$1', [user.id]); },
      sendResetPassword: async ({ user, token }) => { await sendLocalMail({ to: user.email, kind: "password-reset", subject: "Restablece tu contraseña de LeadFlow AI", text: `Abre este enlace para elegir una contraseña nueva (caduca en una hora): ${passwordResetLink(config.origin, token)}` }); },
    },
    // Reset tokens are stored only as SHA-256 (base64url) in verification.identifier; other identifiers keep Better Auth's default.
    verification: { storeIdentifier: { default: "plain", overrides: { "reset-password:": "hashed" } } },
    // Better Auth generates and validates the verification token and sets emailVerified itself; the application never writes it.
    // Nothing is sent at sign-up: verification is requested explicitly (LF-031). Without the local adapter, sending fails closed.
    emailVerification: {
      sendOnSignUp: false, expiresIn: 60 * 60,
      sendVerificationEmail: async ({ user, token }) => { await sendLocalMail({ to: user.email, kind: "verification", subject: "Verifica tu correo en LeadFlow AI", text: `Abre este enlace para verificar tu correo: ${verificationLink(config.origin, token)}` }); },
    },
    session: { expiresIn: 60 * 60 * 24, updateAge: 60 * 60, cookieCache: { enabled: false },
      // Declared only when migration 0007 exists, so Better Auth's own schema validation stays on for every database; never accepted from the
      // client nor returned to it.
      ...(credentialVersions ? { additionalFields: { credentialVersion: { type: "number" as const, required: false, input: false, returned: false } } } : {}) },
    ...(credentialVersions ? { databaseHooks: { session: { create: { before: async (session: Record<string, unknown>) => {
      const version = credentialContext.getStore()?.credentialVersion;
      return version === undefined ? undefined : { data: { ...session, credentialVersion: version } };
    } } } } } : {}),
    // Errors are not logged (they may carry request data); a refused session insertion is reported to the boundary as a confirmed rejection.
    onAPIError: { onError: error => { const store = credentialContext.getStore(); if (store && sqlState(error) === "LF033") store.credentialChanged = true; } },
    // Persistent identity-keyed limits are enforced by our HTTP boundary, not process memory.
    rateLimit: { enabled: false },
    advanced: { useSecureCookies: config.origin.startsWith("https:"), ipAddress: { disableIpTracking: true } },
  });
}

/**
 * One instance per process. Whether migration 0007 (contract v3) exists is decided when it is created: recovery is offered and sessions carry
 * the credential version only then. Applying a migration already requires draining the application, so a restart picks the change up.
 */
let created: Promise<{ auth: ReturnType<typeof createIdentityAuth>; recovery: boolean }> | undefined;
async function instance() {
  created ??= (async () => {
    const db = await identityPool();
    const recovery = (await db.query<{ ok: boolean }>("select exists(select 1 from pg_trigger where tgname='lf_recovery_session_guard' and tgrelid='public.session'::regclass) ok")).rows[0].ok;
    return { auth: createIdentityAuth(db, identityConfig(process.env), recovery), recovery };
  })().catch(error => { created = undefined; throw error; });
  return created;
}
export async function identityAuth() { return (await instance()).auth; }
/** True when the recovery coordination of migration 0007 exists; without it recovery fails closed. */
export async function recoveryCoordination() { return (await instance()).recovery; }
