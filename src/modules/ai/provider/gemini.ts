import { jsonSchemas, type AiProvider, type ProviderRequest, type ProviderResult, type Usage } from "../contracts";

/**
 * Real Gemini adapter (REST generateContent, contract verified in the official documentation on 2026-11-30; see docs/specs/LF-034.md).
 * The transport is injected: production would pass fetch, tests pass fixtures. The key travels only in the x-goog-api-key header; it is never
 * logged, returned or placed in a URL, and error bodies from the provider are never read into messages or storage.
 */
export const ALLOWED_GEMINI_MODELS = ["gemini-3.5-flash-lite"] as const;
/**
 * The official API key page documents standard and authorization keys (the latter, e.g. with an "AQ." prefix, are AI Studio's default) and
 * no format for either, so none is assumed: the key must only be safe as an HTTP header value — visible ASCII (0x21–0x7E), no whitespace,
 * control or non-ASCII characters (which could break or inject headers) — and of bounded length.
 */
export function headerSafeKey(key: string) { return key.length >= 16 && key.length <= 1024 && /^[\x21-\x7e]+$/.test(key); }
export type Transport = (url: string, init: { method: "POST"; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;
const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models/";
const FAILED_FINISH: Record<string, "AI_TRUNCATED" | "AI_BLOCKED"> = { MAX_TOKENS: "AI_TRUNCATED", SAFETY: "AI_BLOCKED", RECITATION: "AI_BLOCKED", BLOCKLIST: "AI_BLOCKED", PROHIBITED_CONTENT: "AI_BLOCKED", SPII: "AI_BLOCKED", LANGUAGE: "AI_BLOCKED" };

export function createGeminiProvider(options: { apiKey: string; model: (typeof ALLOWED_GEMINI_MODELS)[number]; transport: Transport }): AiProvider {
  if (!ALLOWED_GEMINI_MODELS.includes(options.model)) throw new Error("Model not allowed");
  if (!headerSafeKey(options.apiKey)) throw new Error("Invalid API key");
  return {
    name: "gemini", model: options.model,
    async generate(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResult> {
      const body = JSON.stringify({
        systemInstruction: { parts: [{ text: request.system }] },
        contents: [{ role: "user", parts: [{ text: request.data }] }],
        generationConfig: {
          maxOutputTokens: request.maxOutputTokens, temperature: 0.4, candidateCount: 1,
          responseMimeType: "application/json", responseJsonSchema: jsonSchemas[request.action],
          thinkingConfig: { thinkingLevel: "MINIMAL" },
        },
      });
      let status: number, raw: string;
      try {
        const response = await options.transport(ENDPOINT + options.model + ":generateContent", { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": options.apiKey }, body, signal });
        status = response.status; raw = await response.text();
      } catch {
        // Aborted by our timeout, connection reset or lost answer: the request may have reached the provider.
        return { kind: "uncertain", code: signal.aborted ? "AI_TIMEOUT" : "AI_PROVIDER_UNAVAILABLE" };
      }
      if (status === 429) return { kind: "failed", code: "AI_PROVIDER_LIMIT", usage: {} };
      if (status >= 500) return { kind: "uncertain", code: "AI_PROVIDER_UNAVAILABLE" };
      if (status !== 200) return { kind: "failed", code: "AI_PROVIDER_REJECTED", usage: {} };
      let parsed: { candidates?: { content?: { parts?: { text?: unknown; thought?: unknown }[] }; finishReason?: unknown }[]; promptFeedback?: { blockReason?: unknown }; usageMetadata?: Record<string, unknown> };
      try { parsed = JSON.parse(raw); } catch { return { kind: "failed", code: "AI_INVALID_OUTPUT", usage: {} }; }
      const usage = usageOf(parsed?.usageMetadata);
      if (typeof parsed?.promptFeedback?.blockReason === "string" && parsed.promptFeedback.blockReason !== "BLOCK_REASON_UNSPECIFIED") return { kind: "failed", code: "AI_BLOCKED", usage };
      const candidate = Array.isArray(parsed?.candidates) ? parsed.candidates[0] : undefined;
      if (!candidate) return { kind: "failed", code: "AI_EMPTY", usage };
      const finish = typeof candidate.finishReason === "string" ? candidate.finishReason : "";
      if (FAILED_FINISH[finish]) return { kind: "failed", code: FAILED_FINISH[finish], usage };
      if (finish !== "STOP") return { kind: "failed", code: finish ? "AI_INVALID_OUTPUT" : "AI_EMPTY", usage };
      // Thought parts (if ever returned) are never shown: only the answer text is parsed.
      const answer = (candidate.content?.parts ?? []).filter(p => p.thought !== true && typeof p.text === "string").map(p => p.text as string).join("");
      if (!answer.trim()) return { kind: "failed", code: "AI_EMPTY", usage };
      try { return { kind: "ok", value: JSON.parse(answer), usage }; } catch { return { kind: "failed", code: "AI_INVALID_OUTPUT", usage }; }
    },
  };
}
function usageOf(meta: Record<string, unknown> | undefined): Usage {
  const n = (key: string) => typeof meta?.[key] === "number" && Number.isInteger(meta[key]) && (meta[key] as number) >= 0 ? meta[key] as number : undefined;
  return { promptTokens: n("promptTokenCount"), outputTokens: n("candidatesTokenCount"), thoughtTokens: n("thoughtsTokenCount"), totalTokens: n("totalTokenCount") };
}
