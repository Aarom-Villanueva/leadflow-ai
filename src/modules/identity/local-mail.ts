import { createHash, randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * Adaptador de correo EXCLUSIVAMENTE local de pruebas (docs/specs/LF-031.md, «Verificación de correo» y «Entrega local»).
 * Escribe cada mensaje como un archivo 0600 en un directorio local. No es un proveedor, no hay ruta HTTP que lo lea y
 * falla cerrado salvo que: (1) `LOCAL_MAIL_OUTBOX_DIR` sea absoluto y su ruta REAL (enlaces simbólicos resueltos) quede fuera del
 * directorio de trabajo real y de cualquier repositorio (un ancestro con `.git`), y (2) `APP_ORIGIN` sea http en un host de bucle
 * local, el mismo criterio con el que la configuración distingue un laboratorio. Un despliegue real usa HTTPS no local.
 */
export class MailUnavailable extends Error { constructor() { super("Local mail is not available"); } }
/** El mensaje quedó preparado pero no pudo publicarse; repetir la misma solicitud lo publica. */
export class MailDeliveryPending extends Error { constructor() { super("Local mail delivery is pending"); } }
/** La invitación está confirmada pero no existe ni su preparado ni su correo publicado: la entrega no puede completarse. */
export class MailLost extends Error { constructor() { super("Local mail was lost"); } }
export interface LocalMessage { to: string; kind: "verification" | "invitation" | "password-reset"; subject: string; text: string }
type Env = Record<string, string | undefined>;

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"], STAGING = "staging", DAY = 24 * 60 * 60 * 1000, HEX = /^[a-f0-9]{64}$/;
/** `child` está dentro de `parent` por segmentos de ruta: `..revision` es un nombre, `..` y `../x` son ascendentes. */
export function within(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === "" || (path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path));
}
/** Ruta real del ancestro existente más cercano más el resto que aún no existe. */
function realFrom(path: string): string {
  const missing: string[] = []; let current = resolve(path);
  for (;;) {
    try { const real = realpathSync(current); return missing.length ? join(real, ...missing.reverse()) : real; }
    catch (error) {
      const code = (error as { code?: string }).code, parent = dirname(current);
      if ((code !== "ENOENT" && code !== "ENOTDIR") || parent === current) throw error;
      missing.push(basename(current)); current = parent;
    }
  }
}
function insideRepository(real: string, cwd: string): boolean {
  if (within(realFrom(cwd), real)) return true;
  for (let dir = real; ; dir = dirname(dir)) { if (existsSync(join(dir, ".git"))) return true; if (dirname(dir) === dir) return false; }
}
export function localMailDirectory(env: Env = process.env, cwd: string = process.cwd()): string | undefined {
  const dir = env.LOCAL_MAIL_OUTBOX_DIR, origin = env.APP_ORIGIN;
  if (!dir || !origin || !isAbsolute(dir)) return undefined;
  try {
    const url = new URL(origin); if (url.protocol !== "http:" || !LOOPBACK.includes(url.hostname)) return undefined;
    const real = realFrom(dir); return insideRepository(real, cwd) ? undefined : real;
  } catch { return undefined; }
}
export const localMailAvailable = (env: Env = process.env, cwd: string = process.cwd()) => localMailDirectory(env, cwd) !== undefined;
const outbox = (env: Env, cwd?: string) => { const dir = localMailDirectory(env, cwd); if (!dir) throw new MailUnavailable(); return dir; };
const final = (dir: string) => join(dir, `${Date.now()}-${randomUUID()}.json`); // direct messages (verification)

/** Entrega directa (mensajes de verificación): un archivo nuevo por mensaje, que nunca sigue un enlace existente. */
export async function sendLocalMail(message: LocalMessage, env: Env = process.env, cwd?: string): Promise<void> {
  const dir = outbox(env, cwd); mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(final(dir), JSON.stringify(message), { mode: 0o600, flag: "wx" });
}

/**
 * Entrega en dos fases (invitaciones): se PREPARA antes de la base de datos, se PUBLICA solo tras un COMMIT correcto.
 * Un preparado se identifica por la clave de la solicitud, el hash de su carga y una VARIANTE (el hash de su token): publicar actúa
 * siempre sobre el archivo de su propia variante, de modo que una solicitud nunca publica el mensaje de otra variante.
 * Repetir la misma solicitud reutiliza el preparado más antiguo.
 */
export const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const stagedPath = (dir: string, key: string, payload: string, variant: string) => { if (!HEX.test(key) || !HEX.test(payload) || !HEX.test(variant)) throw new MailUnavailable(); return join(dir, STAGING, `${key}.${payload}.${variant}.json`); };
export interface StagedMail { message: LocalMessage; variant: string }
export function readStagedMail(key: string, payload: string, env: Env = process.env, cwd?: string): StagedMail | undefined {
  const dir = outbox(env, cwd); if (!HEX.test(key) || !HEX.test(payload)) throw new MailUnavailable();
  try {
    const folder = join(dir, STAGING), prefix = `${key}.${payload}.`;
    const names = readdirSync(folder).filter(name => name.startsWith(prefix) && name.endsWith(".json")).map(name => ({ name, at: statSync(join(folder, name)).mtimeMs })).sort((a, b) => a.at - b.at || (a.name < b.name ? -1 : 1));
    for (const { name } of names) { try { return { message: JSON.parse(readFileSync(join(folder, name), "utf8")) as LocalMessage, variant: name.slice(prefix.length, -".json".length) }; } catch { /* published or removed meanwhile: try the next one */ } }
  } catch { /* nothing staged yet */ }
  return undefined;
}
export function stageLocalMail(message: LocalMessage, key: string, payload: string, variant: string, env: Env = process.env, cwd?: string): void {
  const dir = outbox(env, cwd), target = stagedPath(dir, key, payload, variant), folder = join(dir, STAGING); mkdirSync(folder, { recursive: true, mode: 0o700 });
  // Complete the file first and then create the final name atomically (hard link, EEXIST if it exists): nobody reads a half-written message.
  const temp = join(folder, `.${randomUUID()}.tmp`); writeFileSync(temp, JSON.stringify(message), { mode: 0o600, flag: "wx" });
  try { linkSync(temp, target); } catch (error) { if ((error as { code?: string }).code !== "EEXIST") throw error; } finally { rmSync(temp, { force: true }); }
}
export function discardStagedMail(key: string, payload: string, variant: string, env: Env = process.env, cwd?: string): void {
  try { rmSync(stagedPath(outbox(env, cwd), key, payload, variant), { force: true }); } catch { /* best effort: a stale staged message is swept later */ }
}
/** Nombre determinista del correo publicado de una solicitud: su existencia es la evidencia de que la entrega se completó. */
const publishedPath = (dir: string, key: string, payload: string, variant: string) => { stagedPath(dir, key, payload, variant); return join(dir, `invitation-${key}.${payload}.${variant}.json`); };
export type Publication = "published" | "lost";
/**
 * Publica el preparado de esa variante con un enlace duro atómico hacia su nombre determinista y después retira el preparado.
 * `published`: el correo publicado existe (lo creara esta llamada u otra). `lost`: no existen ni el preparado ni el publicado.
 * Un fallo de E/S distinto lanza `MailDeliveryPending` y conserva el preparado.
 */
export function publishStagedMail(key: string, payload: string, variant: string, env: Env = process.env, cwd?: string): Publication {
  const dir = outbox(env, cwd), from = stagedPath(dir, key, payload, variant), to = publishedPath(dir, key, payload, variant);
  if (!existsSync(to)) {
    try { linkSync(from, to); }
    catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "ENOENT") return existsSync(to) ? "published" : "lost";
      if (code !== "EEXIST") throw new MailDeliveryPending();
    }
  }
  rmSync(from, { force: true });
  return "published";
}
/** ¿Existe algún correo publicado para esta solicitud y carga, sea cual sea su variante? Evidencia de entrega cuando el token ya no está disponible. */
export function publishedFor(key: string, payload: string, env: Env = process.env, cwd?: string): boolean {
  const dir = outbox(env, cwd); if (!HEX.test(key) || !HEX.test(payload)) throw new MailUnavailable();
  try { const prefix = `invitation-${key}.${payload}.`; return readdirSync(dir).some(name => name.startsWith(prefix) && name.endsWith(".json")); } catch { return false; }
}
export interface StaleStaged { path: string; key: string; payload: string; variant: string; message: LocalMessage | undefined; published: boolean }
/** Preparados (y temporales) más antiguos que `maxAge`. Decidir si se eliminan corresponde a quien conoce la base de datos. */
export function staleStagedMail(env: Env = process.env, cwd?: string, maxAge = DAY): StaleStaged[] {
  try {
    const dir = outbox(env, cwd), folder = join(dir, STAGING), found: StaleStaged[] = [];
    for (const name of readdirSync(folder)) {
      const path = join(folder, name); if (Date.now() - statSync(path).mtimeMs <= maxAge) continue;
      const parts = /^([a-f0-9]{64})\.([a-f0-9]{64})\.([a-f0-9]{64})\.json$/.exec(name);
      if (!parts) { found.push({ path, key: "", payload: "", variant: "", message: undefined, published: false }); continue; }
      let message: LocalMessage | undefined; try { message = JSON.parse(readFileSync(path, "utf8")) as LocalMessage; } catch { message = undefined; }
      found.push({ path, key: parts[1], payload: parts[2], variant: parts[3], message, published: existsSync(publishedPath(dir, parts[1], parts[2], parts[3])) });
    }
    return found;
  } catch { return []; }
}
export function removeStagedFile(entry: StaleStaged, env: Env = process.env, cwd?: string): void {
  try { const folder = join(outbox(env, cwd), STAGING); if (within(folder, entry.path) && entry.path !== folder) rmSync(entry.path, { force: true }); } catch { /* best effort */ }
}
export const verificationLink = (origin: string, token: string) => `${origin}/verify-email#token=${token}`;
export const passwordResetLink = (origin: string, token: string) => `${origin}/reset-password#token=${token}`;
export const invitationLink = (origin: string, token: string) => `${origin}/invitations/accept#token=${token}`;
