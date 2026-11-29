import { mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { randomUUID } from "node:crypto";

/**
 * Adaptador de correo EXCLUSIVAMENTE local de pruebas (docs/specs/LF-031.md, «Verificación de correo»).
 * Escribe cada mensaje como un archivo 0600 en un directorio local. No es un proveedor, no hay ruta HTTP que lo lea y
 * falla cerrado salvo que: (1) `LOCAL_MAIL_OUTBOX_DIR` sea absoluto y quede fuera del repositorio, y
 * (2) `APP_ORIGIN` sea http en un host de bucle local, el mismo criterio con el que la configuración distingue un laboratorio.
 * Un despliegue real usa HTTPS no local, por lo que este adaptador nunca está disponible allí.
 */
export class MailUnavailable extends Error { constructor() { super("Local mail is not available"); } }
export interface LocalMessage { to: string; kind: "verification" | "invitation"; subject: string; text: string }

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
export function localMailDirectory(env: Record<string, string | undefined> = process.env): string | undefined {
  const dir = env.LOCAL_MAIL_OUTBOX_DIR, origin = env.APP_ORIGIN;
  if (!dir || !origin || !isAbsolute(dir)) return undefined;
  let url: URL; try { url = new URL(origin); } catch { return undefined; }
  if (url.protocol !== "http:" || !LOOPBACK.includes(url.hostname)) return undefined;
  const inside = relative(process.cwd(), resolve(dir));
  if (inside === "" || (!inside.startsWith("..") && !isAbsolute(inside))) return undefined;
  return resolve(dir);
}
export const localMailAvailable = (env: Record<string, string | undefined> = process.env) => localMailDirectory(env) !== undefined;

export async function sendLocalMail(message: LocalMessage, env: Record<string, string | undefined> = process.env): Promise<void> {
  const dir = localMailDirectory(env); if (!dir) throw new MailUnavailable();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, `${Date.now()}-${randomUUID()}.json`), JSON.stringify(message), { mode: 0o600, flag: "wx" });
}
export const verificationLink = (origin: string, token: string) => `${origin}/verify-email#token=${token}`;
export const invitationLink = (origin: string, token: string) => `${origin}/invitations/accept#token=${token}`;
