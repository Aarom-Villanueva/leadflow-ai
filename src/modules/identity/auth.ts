import { betterAuth } from "better-auth";
import type { Pool } from "pg";
import { identityConfig } from "./config";
import { identityPool } from "@/shared/database/runtime";
import { passwordResetLink, sendLocalMail, verificationLink } from "./local-mail";

export function createIdentityAuth(db: Pool, config: { origin: string; secret: string }) {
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
      // After a confirmed change, every other outstanding reset link of the account stops working. In this application the verification table holds
      // only reset tokens (email verification uses stateless JWT), all bound to the account through `value`. A failure here surfaces as an unknown result.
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
    session: { expiresIn: 60 * 60 * 24, updateAge: 60 * 60, cookieCache: { enabled: false } },
    // Persistent identity-keyed limits are enforced by our HTTP boundary, not process memory.
    rateLimit: { enabled: false },
    advanced: { useSecureCookies: config.origin.startsWith("https:"), ipAddress: { disableIpTracking: true } },
  });
}

let auth: ReturnType<typeof createIdentityAuth> | undefined;
export async function identityAuth() {
  if (!auth) auth = createIdentityAuth(await identityPool(), identityConfig(process.env));
  return auth;
}
