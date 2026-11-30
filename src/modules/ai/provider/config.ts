import type { AiProvider } from "../contracts";
import { createSimulatedProvider } from "./simulated";
import { ALLOWED_GEMINI_MODELS, createGeminiProvider, type Transport } from "./gemini";

export class ProviderConfigError extends Error {
  constructor(public code: "AI_DISABLED" | "AI_PROVIDER_NOT_CONFIGURED") { super(code); }
}
/**
 * Explicit provider selection; fails closed. Absent → the assistant is disabled. "gemini" requires explicit enablement, an allowed model and a
 * key, otherwise it refuses before any quota is reserved and before any network use, and it is never replaced by the simulation silently.
 */
export function resolveProvider(env: Record<string, string | undefined>, transport: Transport = defaultTransport): AiProvider {
  const kind = env.LEADFLOW_AI_PROVIDER;
  if (kind === undefined || kind === "") throw new ProviderConfigError("AI_DISABLED");
  if (kind === "simulated") return createSimulatedProvider();
  if (kind !== "gemini") throw new ProviderConfigError("AI_PROVIDER_NOT_CONFIGURED");
  const model = env.LEADFLOW_AI_GEMINI_MODEL, key = env.GEMINI_API_KEY;
  if (env.LEADFLOW_AI_GEMINI_ENABLED !== "true" || !model || !(ALLOWED_GEMINI_MODELS as readonly string[]).includes(model) || !key) throw new ProviderConfigError("AI_PROVIDER_NOT_CONFIGURED");
  try { return createGeminiProvider({ apiKey: key, model: model as (typeof ALLOWED_GEMINI_MODELS)[number], transport }); }
  catch { throw new ProviderConfigError("AI_PROVIDER_NOT_CONFIGURED"); }
}
const defaultTransport: Transport = async (url, init) => {
  const response = await fetch(url, { ...init, redirect: "error", cache: "no-store" });
  return { status: response.status, text: () => response.text() };
};
