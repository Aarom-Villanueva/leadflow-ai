import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { jsonSchemas, type ProviderRequest } from "../../../src/modules/ai/contracts";
import { createGeminiProvider, type Transport } from "../../../src/modules/ai/provider/gemini";
import { ProviderConfigError, resolveProvider } from "../../../src/modules/ai/provider/config";
// Real adapter with an injected HTTP transport and fixture responses. Nothing here contacts Google: global fetch fails the test if used.
// This is NOT an integration with Gemini; that remains pending (docs/specs/LF-034.md).
const KEY = "fixture-key-0123456789abcdefABCDEF";
const request: ProviderRequest = { action: "summary", system: "instrucciones fijas", data: '{"untrusted_crm_data":true}', maxOutputTokens: 1000 };
let fetchSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => { fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => { throw new Error("network forbidden in tests"); }); });
afterEach(() => { expect(fetchSpy).not.toHaveBeenCalled(); fetchSpy.mockRestore(); });
const answer = (body: unknown, status = 200): Transport => async () => ({ status, text: async () => typeof body === "string" ? body : JSON.stringify(body) });
const ok = (text: string, finishReason = "STOP", extra: object = {}) => ({ candidates: [{ content: { parts: [{ text }] }, finishReason }], usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 40, thoughtsTokenCount: 7, totalTokenCount: 167 }, ...extra });
const run = (transport: Transport, signal = new AbortController().signal) => createGeminiProvider({ apiKey: KEY, model: "gemini-3.5-flash-lite", transport }).generate(request, signal);

describe("request built for generateContent", () => {
  test("endpoint, header key (never in the URL), JSON schema output, minimal thinking and the 1 000 output token request", async () => {
    const calls: Parameters<Transport>[] = [];
    await run(async (...args) => { calls.push(args); return { status: 200, text: async () => JSON.stringify(ok('{"summary":"x","highlights":[]}')) }; });
    const [url, init] = calls[0];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
    expect(url).not.toContain(KEY); expect(init.method).toBe("POST"); expect(init.headers["x-goog-api-key"]).toBe(KEY);
    const body = JSON.parse(init.body);
    expect(body.systemInstruction).toEqual({ parts: [{ text: "instrucciones fijas" }] });
    expect(body.contents).toEqual([{ role: "user", parts: [{ text: request.data }] }]);
    expect(body.generationConfig).toMatchObject({ maxOutputTokens: 1000, candidateCount: 1, responseMimeType: "application/json", responseJsonSchema: jsonSchemas.summary, thinkingConfig: { thinkingLevel: "MINIMAL" } });
    expect(JSON.stringify(body)).not.toContain(KEY); expect(body.tools).toBeUndefined();
  });
});

describe("responses", () => {
  test("a valid answer is parsed and usage, including thought tokens, is reported; thought parts are never part of the answer", async () => {
    expect(await run(answer(ok('{"summary":"Hola","highlights":["a"]}')))).toEqual({ kind: "ok", value: { summary: "Hola", highlights: ["a"] }, usage: { promptTokens: 120, outputTokens: 40, thoughtTokens: 7, totalTokens: 167 } });
    const withThought = { candidates: [{ content: { parts: [{ text: "pensando…", thought: true }, { text: '{"summary":"S","highlights":[]}' }] }, finishReason: "STOP" }] };
    expect(await run(answer(withThought))).toMatchObject({ kind: "ok", value: { summary: "S" } });
  });
  test.each([
    ["no candidates", { candidates: [] }, "AI_EMPTY"],
    ["empty text", ok("   "), "AI_EMPTY"],
    ["truncated (MAX_TOKENS)", ok('{"summary":"corta', "MAX_TOKENS"), "AI_TRUNCATED"],
    ["blocked answer (SAFETY)", ok("", "SAFETY"), "AI_BLOCKED"],
    ["blocked prompt", { promptFeedback: { blockReason: "PROHIBITED_CONTENT" } }, "AI_BLOCKED"],
    ["answer that is not JSON", ok("Claro, aquí tienes el resumen"), "AI_INVALID_OUTPUT"],
    ["unknown finish reason", ok('{"summary":"x","highlights":[]}', "MALFORMED_RESPONSE"), "AI_INVALID_OUTPUT"],
    ["body that is not JSON", "<html>proxy</html>", "AI_INVALID_OUTPUT"],
  ])("%s → failed %s", async (_, body, code) => {
    expect(await run(answer(body))).toMatchObject({ kind: "failed", code });
  });
  test("HTTP errors are classified without ever reading the provider's error text into the result", async () => {
    const leaky = (status: number) => answer({ error: { message: `bad key ${KEY} for project gen-lang-client-0000000000` } }, status);
    for (const [status, expected] of [[400, { kind: "failed", code: "AI_PROVIDER_REJECTED" }], [403, { kind: "failed", code: "AI_PROVIDER_REJECTED" }], [429, { kind: "failed", code: "AI_PROVIDER_LIMIT" }], [500, { kind: "uncertain", code: "AI_PROVIDER_UNAVAILABLE" }], [503, { kind: "uncertain", code: "AI_PROVIDER_UNAVAILABLE" }]] as const) {
      const result = await run(leaky(status)); expect(result).toMatchObject(expected); expect(JSON.stringify(result)).not.toMatch(/bad key|gen-lang|fixture-key/);
    }
  });
  test("a transport failure is uncertain; an abort by our timeout is AI_TIMEOUT", async () => {
    expect(await run(async () => { throw new Error("socket hang up"); })).toEqual({ kind: "uncertain", code: "AI_PROVIDER_UNAVAILABLE" });
    const controller = new AbortController(); controller.abort();
    expect(await run(async () => { throw new DOMException("aborted", "AbortError"); }, controller.signal)).toEqual({ kind: "uncertain", code: "AI_TIMEOUT" });
  });
});

describe("configuration fails closed", () => {
  const never: Transport = async () => { throw new Error("must not be called"); };
  test.each([
    ["nothing configured", {}, "AI_DISABLED"],
    ["unknown provider", { LEADFLOW_AI_PROVIDER: "openai" }, "AI_PROVIDER_NOT_CONFIGURED"],
    ["gemini without explicit enablement", { LEADFLOW_AI_PROVIDER: "gemini", LEADFLOW_AI_GEMINI_MODEL: "gemini-3.5-flash-lite", GEMINI_API_KEY: KEY }, "AI_PROVIDER_NOT_CONFIGURED"],
    ["gemini without key", { LEADFLOW_AI_PROVIDER: "gemini", LEADFLOW_AI_GEMINI_ENABLED: "true", LEADFLOW_AI_GEMINI_MODEL: "gemini-3.5-flash-lite" }, "AI_PROVIDER_NOT_CONFIGURED"],
    ["gemini with a model outside the allowlist (paid)", { LEADFLOW_AI_PROVIDER: "gemini", LEADFLOW_AI_GEMINI_ENABLED: "true", LEADFLOW_AI_GEMINI_MODEL: "gemini-4-carbon", GEMINI_API_KEY: KEY }, "AI_PROVIDER_NOT_CONFIGURED"],
    ["gemini without model", { LEADFLOW_AI_PROVIDER: "gemini", LEADFLOW_AI_GEMINI_ENABLED: "true", GEMINI_API_KEY: KEY }, "AI_PROVIDER_NOT_CONFIGURED"],
    ["gemini with a malformed key", { LEADFLOW_AI_PROVIDER: "gemini", LEADFLOW_AI_GEMINI_ENABLED: "true", LEADFLOW_AI_GEMINI_MODEL: "gemini-3.5-flash-lite", GEMINI_API_KEY: "x y" }, "AI_PROVIDER_NOT_CONFIGURED"],
  ])("%s → %s, never the simulation and never the network", (_, env, code) => {
    let thrown: unknown; try { resolveProvider(env, never); } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(ProviderConfigError); expect((thrown as ProviderConfigError).code).toBe(code);
  });
  test("explicit simulation and a complete Gemini configuration resolve to what was asked, nothing else", () => {
    expect(resolveProvider({ LEADFLOW_AI_PROVIDER: "simulated" }, never)).toMatchObject({ name: "simulated" });
    expect(resolveProvider({ LEADFLOW_AI_PROVIDER: "gemini", LEADFLOW_AI_GEMINI_ENABLED: "true", LEADFLOW_AI_GEMINI_MODEL: "gemini-3.5-flash-lite", GEMINI_API_KEY: KEY }, never)).toMatchObject({ name: "gemini", model: "gemini-3.5-flash-lite" });
  });
});

describe("API key formats (contract v1.1): no invented format, only header safety", () => {
  // Synthetic values shaped like an authorization key (AQ. prefix) and like a standard key; never a real key.
  const AUTH = "AQ.Ab8RN6Lsynthetic_value-0123456789.abcdefghijklmnopqrstuvwxyzABCD", STANDARD = "AIzaSy" + "A".repeat(33);
  const base = { LEADFLOW_AI_PROVIDER: "gemini", LEADFLOW_AI_GEMINI_ENABLED: "true", LEADFLOW_AI_GEMINI_MODEL: "gemini-3.5-flash-lite" };
  const never: Transport = async () => { throw new Error("must not be called"); };
  test.each([["authorization key (AQ.)", AUTH], ["standard key", STANDARD]])("%s is accepted and sent unchanged in x-goog-api-key", async (_, key) => {
    expect(resolveProvider({ ...base, GEMINI_API_KEY: key }, never)).toMatchObject({ name: "gemini" });
    const sent: string[] = [];
    await createGeminiProvider({ apiKey: key, model: "gemini-3.5-flash-lite", transport: async (_url, init) => { sent.push(init.headers["x-goog-api-key"]); return { status: 200, text: async () => JSON.stringify(ok('{"summary":"x","highlights":[]}')) }; } }).generate(request, new AbortController().signal);
    expect(sent).toEqual([key]);
  });
  test.each([
    ["a space", "AQ.abc def0123456789"], ["a line break (header injection)", "AQ.abcdef0123456789\r\nX-Evil: 1"], ["a tab", "AQ.abcdef\t0123456789"],
    ["non-ASCII", "AQ.abcdéf0123456789"], ["a control character", "AQ.abcdef0123456789\u0000"], ["too short", "AQ.short"], ["too long", "AQ." + "a".repeat(1030)],
    ["surrounding whitespace", " " + AUTH],
  ])("a key with %s fails closed without any request", (_, key) => {
    let thrown: unknown; try { resolveProvider({ ...base, GEMINI_API_KEY: key }, never); } catch (error) { thrown = error; }
    expect((thrown as ProviderConfigError).code).toBe("AI_PROVIDER_NOT_CONFIGURED");
  });
});
