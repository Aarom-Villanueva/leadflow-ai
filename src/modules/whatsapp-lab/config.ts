export class LabError extends Error {
  constructor(public code: string, public status = 409, public attemptId: string | null = null, public retryAfter?: number) { super(code); }
}
type Env = Record<string, string | undefined>;
export interface LabConfig { origin: string; receiverUrl: string; dispatchUrl: string; webhookSecret: string; cursorSecret: string }
/** No NODE_ENV checks: a compiled local lab is still a lab. No secrets are touched when disabled. */
export function labConfig(env: Env = process.env): LabConfig | null {
  if (env.WHATSAPP_LAB_ENABLED === undefined || env.WHATSAPP_LAB_ENABLED === "false") return null;
  const bad = () => { throw new LabError("INVALID_LAB_CONFIG", 404); };
  if (env.WHATSAPP_LAB_ENABLED !== "true" || env.LEADFLOW_RUNTIME_MODE !== "local-lab") return bad();
  let origin: URL;
  try { origin = new URL(env.APP_ORIGIN ?? ""); } catch { return bad(); }
  if (origin.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(origin.hostname) || !origin.port || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) return bad();
  const urls = [env.DATABASE_URL, env.WHATSAPP_LAB_RECEIVER_DATABASE_URL, env.WHATSAPP_LAB_DISPATCH_DATABASE_URL];
  let parsed: URL[];
  try { parsed = urls.map(u => new URL(u ?? "")); } catch { return bad(); }
  if (parsed.some(u => !["postgres:", "postgresql:"].includes(u.protocol) || !["127.0.0.1", "[::1]"].includes(u.hostname) || !/^\/lf037_[a-z0-9_]+_lab$/.test(u.pathname) || u.search || u.hash) || parsed.some(u => u.host !== parsed[0].host || u.pathname !== parsed[0].pathname) || new Set(parsed.map(u => u.username)).size !== 3) return bad();
  const webhookSecret = env.WHATSAPP_LAB_WEBHOOK_SECRET, cursorSecret = env.WHATSAPP_LAB_CURSOR_SECRET;
  if (!/^[a-f0-9]{64}$/.test(webhookSecret ?? "") || !/^[a-f0-9]{64}$/.test(cursorSecret ?? "") || webhookSecret === cursorSecret) return bad();
  return { origin: origin.origin, receiverUrl: urls[1]!, dispatchUrl: urls[2]!, webhookSecret: webhookSecret!, cursorSecret: cursorSecret! };
}
export function labGate(): LabConfig {
  const config = labConfig();
  if (!config) throw new LabError("NOT_FOUND", 404);
  return config;
}
