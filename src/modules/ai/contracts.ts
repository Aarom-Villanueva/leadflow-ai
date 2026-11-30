import { z } from "zod";

/** LF-034 provider-independent contract. Nothing here knows about Gemini, HTTP or the database. */
export const actions = ["summary", "recommendations", "draft"] as const;
export type AiAction = (typeof actions)[number];
export const PROMPT_VERSION = "lf034-v1";
export const LIMITS = { dailyInvocations: 20, outputTokens: 1000, timeoutMs: 30_000, inputChars: 20_000, instructionsChars: 500 } as const;

export const requestInput = z.object({
  action: z.enum(actions),
  idempotencyKey: z.uuid(),
  instructions: z.string().max(LIMITS.instructionsChars).optional(),
}).strict().refine(value => value.action === "draft" || !value.instructions, "Instructions are only accepted for drafts");

const text = (max: number) => z.string().trim().min(1).max(max);
export const outputSchemas = {
  summary: z.object({ summary: text(1200), highlights: z.array(text(200)).max(5) }).strict(),
  recommendations: z.object({ recommendations: z.array(z.object({ title: text(120), rationale: text(400) }).strict()).min(1).max(5) }).strict(),
  draft: z.object({ subject: text(150), body: text(2000) }).strict(),
} as const;
export type AiOutput = z.infer<(typeof outputSchemas)[AiAction]>;

/** The same shapes as JSON Schema, sent to providers that support constrained output. */
const s = (maxLength: number) => ({ type: "string", minLength: 1, maxLength });
export const jsonSchemas: Record<AiAction, object> = {
  summary: { type: "object", properties: { summary: s(1200), highlights: { type: "array", maxItems: 5, items: s(200) } }, required: ["summary", "highlights"], additionalProperties: false },
  recommendations: { type: "object", properties: { recommendations: { type: "array", minItems: 1, maxItems: 5, items: { type: "object", properties: { title: s(120), rationale: s(400) }, required: ["title", "rationale"], additionalProperties: false } } }, required: ["recommendations"], additionalProperties: false },
  draft: { type: "object", properties: { subject: s(150), body: s(2000) }, required: ["subject", "body"], additionalProperties: false },
};

/** What a provider receives: fixed instructions and a delimited block of untrusted data. Never secrets, identifiers or other tenants. */
export interface ProviderRequest { action: AiAction; system: string; data: string; maxOutputTokens: number }
export interface Usage { promptTokens?: number; outputTokens?: number; thoughtTokens?: number; totalTokens?: number }
/**
 * ok: the provider answered with a parsed JSON value (still to be validated by the service).
 * failed: a definitive answer that will not change by repeating it (blocked, truncated, empty, rejected). The call happened: consumed.
 * uncertain: timeout, lost answer or unavailable provider after the request may have been sent: consumed, never retried automatically.
 */
export type ProviderResult =
  | { kind: "ok"; value: unknown; usage: Usage }
  | { kind: "failed"; code: "AI_EMPTY" | "AI_INVALID_OUTPUT" | "AI_TRUNCATED" | "AI_BLOCKED" | "AI_PROVIDER_REJECTED" | "AI_PROVIDER_LIMIT"; usage: Usage }
  | { kind: "uncertain"; code: "AI_TIMEOUT" | "AI_PROVIDER_UNAVAILABLE" };
export interface AiProvider {
  readonly name: "simulated" | "gemini";
  readonly model: string;
  generate(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResult>;
}

export type RequestStatus = "reserved" | "sent" | "completed" | "failed" | "uncertain" | "released";
export interface AiRequestView {
  id: string; action: AiAction; status: RequestStatus; code: string | null; provider: "simulated" | "gemini"; model: string;
  output: AiOutput | null; createdAt: string; finishedAt: string | null; replayed?: boolean;
}
export interface UsageView { used: number; limit: number; day: string }
