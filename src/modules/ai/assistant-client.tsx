"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { AiAction, AiRequestView, UsageView } from "./contracts";

const labels: Record<AiAction, string> = { summary: "Resumir", recommendations: "Recomendar próximos pasos", draft: "Preparar borrador" };
const titles: Record<AiAction, string> = { summary: "Resumen", recommendations: "Próximos pasos recomendados", draft: "Borrador de mensaje" };
const failures: Record<string, string> = {
  AI_EMPTY: "El modelo no devolvió contenido.", AI_TRUNCATED: "La respuesta quedó incompleta y se descartó.", AI_BLOCKED: "El proveedor bloqueó la respuesta.",
  AI_INVALID_OUTPUT: "La respuesta no tenía el formato esperado y se descartó.", AI_OUTPUT_REJECTED: "La respuesta contenía contenido no permitido y se descartó.",
  AI_PROVIDER_REJECTED: "El proveedor rechazó la solicitud.", AI_SEND_UNCONFIRMED: "No se envió al proveedor, pero la solicitud quedó contabilizada.", AI_PROVIDER_LIMIT: "El proveedor alcanzó su límite.", MEMBERSHIP_REVOKED: "Tu acceso cambió durante la generación.",
};
type Answer = { ok: boolean; status: number; body: Record<string, unknown> | null };
async function call(url: string, init?: RequestInit): Promise<Answer> {
  const response = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  let body: Record<string, unknown> | null = null;
  try { const parsed: unknown = JSON.parse(await response.text()); body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null; } catch { body = null; }
  return { ok: response.ok, status: response.status, body };
}

/**
 * LF-034 assistant on the lead detail. The output is reviewable text, never an action. Every request carries its own key, action and lead;
 * an answer that arrives after the person moved to another action is stored for that action without replacing what is on screen.
 */
export function AssistantClient({ organizationId, leadId }: { organizationId: string; leadId: string }) {
  const url = `/api/organizations/${organizationId}/leads/${leadId}/ai`;
  const [results, setResults] = useState<Partial<Record<AiAction, AiRequestView>>>({}), [usage, setUsage] = useState<UsageView>();
  const [current, setCurrent] = useState<AiAction>("summary"), [instructions, setInstructions] = useState(""), [pending, setPending] = useState<AiAction | null>(null);
  const [error, setError] = useState(""), [notice, setNotice] = useState(""), [copied, setCopied] = useState(false), [uncertain, setUncertain] = useState<AiAction | null>(null);
  const inFlight = useRef(false), currentRef = useRef<AiAction>("summary");
  // Contract v1.1: every reading and mutation takes a sequence number when it starts; an answer is applied only if it is newer than the last
  // applied one and belongs to the lead on screen. The counter is always the latest reading's, even if smaller (a new UTC day).
  const issued = useRef(0), applied = useRef(0), mounted = useRef(true), activeUrl = useRef(url);
  const apply = useCallback((answer: Answer | null, sequence: number, from: string) => {
    if (!mounted.current || from !== activeUrl.current || sequence <= applied.current || !answer?.ok || !answer.body) return false;
    applied.current = sequence;
    const list = (answer.body.requests as AiRequestView[] | undefined) ?? [];
    setResults(Object.fromEntries(list.map(r => [r.action, r]))); setUsage(answer.body.usage as UsageView);
    return true;
  }, []);
  const refresh = useCallback(async () => { const sequence = ++issued.current, from = url; return apply(await call(from).catch(() => null), sequence, from); }, [apply, url]);
  // Recovers the latest results after a reload; ignored once the component or the lead is gone.
  useEffect(() => {
    mounted.current = true; activeUrl.current = url; const sequence = ++issued.current;
    call(url).then(answer => { apply(answer, sequence, url); }).catch(() => undefined);
    return () => { mounted.current = false; };
  }, [apply, url]);
  async function generate(action: AiAction) {
    if (inFlight.current) return; // double click
    inFlight.current = true; currentRef.current = action; setCurrent(action); setPending(action); setError(""); setNotice(""); setCopied(false); setUncertain(null);
    const key = crypto.randomUUID(), sequence = ++issued.current, from = url;
    let answer: Answer | null = null;
    try { answer = await call(from, { method: "POST", body: JSON.stringify({ action, idempotencyKey: key, ...(action === "draft" && instructions.trim() ? { instructions: instructions.trim() } : {}) }) }); }
    catch { answer = null; }
    if (!mounted.current || from !== activeUrl.current) { inFlight.current = false; return; } // another lead is on screen now
    inFlight.current = false; setPending(null);
    const request = answer?.body?.request as AiRequestView | undefined;
    if (answer?.ok && request && request.action === action) {
      // Newer than any reading started before this request: such readings can no longer erase it.
      applied.current = Math.max(applied.current, sequence);
      setResults(previous => ({ ...previous, [action]: request })); void refresh();
      if (currentRef.current !== action) setNotice(`${titles[action]} listo: selecciónalo para verlo.`);
      return;
    }
    // No answer, an unreadable 5xx or an explicit unknown result: possibly consumed, never retried automatically.
    if (!answer || (answer.status >= 500 && (!answer.body || answer.body.code === "AI_RESULT_UNKNOWN"))) { setUncertain(action); return; }
    setError(typeof answer.body?.message === "string" ? answer.body.message : "No se pudo completar la solicitud."); void refresh();
  }
  const shown = results[current];
  const origin = shown?.provider === "simulated" ? "Simulación — no generado por IA" : shown ? `Generado por IA · ${shown.model}` : "";
  const copy = async () => { if (shown?.output && "body" in shown.output) { await navigator.clipboard.writeText(`${shown.output.subject}\n\n${shown.output.body}`); setCopied(true); } };
  return <Card className="space-y-4">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="text-[1.125rem] font-semibold">Asistente de IA</h2>
      {usage && <p className="basis-full text-[0.8125rem] text-[var(--text-secondary)]">Solicitudes de hoy (UTC) en esta instalación: {usage.used} de {usage.limit}</p>}
    </div>
    <p className="text-sm text-[var(--text-secondary)]">Ayuda a interpretar la ficha. No envía mensajes ni cambia datos: revisa y copia lo que te sirva.</p>
    <div className="grid gap-2" role="group" aria-label="Acciones del asistente">
      {(Object.keys(labels) as AiAction[]).map(action => <Button key={action} variant={current === action ? "primary" : "secondary"} aria-pressed={current === action} disabled={pending !== null} onClick={() => void generate(action)}>{pending === action ? "Generando…" : labels[action]}</Button>)}
    </div>
    <div className="space-y-1 text-sm"><label htmlFor="ai-instructions" className="block text-[0.8125rem] font-medium text-[var(--text-secondary)]">Indicaciones para el borrador (opcional)</label>
      <textarea id="ai-instructions" maxLength={500} rows={2} value={instructions} onChange={e => setInstructions(e.target.value)} disabled={pending !== null} className="w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] p-2" /></div>
    <div role="status" aria-live="polite">{pending && <p>Generando {titles[pending].toLowerCase()}…</p>}{notice && <p>{notice}</p>}</div>
    {error && <Banner tone="danger" title={error} />}
    {uncertain && <Banner tone="warning" title="La respuesta no llegó" action={<Button onClick={() => void refresh().then(ok => { if (ok) setUncertain(null); })}>Consultar estado</Button>}>No se reintenta automáticamente y la solicitud puede haberse consumido.</Banner>}
    {<div className="flex flex-wrap gap-x-3 gap-y-1 border-t border-[var(--border)] pt-3 text-sm" role="group" aria-label="Resultado mostrado">
      {(Object.keys(labels) as AiAction[]).map(action => <button key={action} type="button" className={`underline ${current === action ? "font-semibold" : "text-[var(--accent)]"}`} aria-current={current === action ? "true" : undefined} onClick={() => { currentRef.current = action; setCurrent(action); setNotice(""); setCopied(false); }}>{titles[action]}</button>)}
    </div>}
    <section aria-label={titles[current]} className="space-y-3">
      {!shown && <p className="text-sm text-[var(--text-secondary)]">Aún no hay {titles[current].toLowerCase()} para este prospecto.</p>}
      {shown && <p className="text-xs font-semibold uppercase tracking-wide">{origin}</p>}
      {shown?.status === "uncertain" && <Banner tone="warning" title="Resultado incierto">La generación pudo consumirse sin respuesta. No se reintenta automáticamente.</Banner>}
      {shown?.status === "failed" && <Banner tone="danger" title={failures[shown.code ?? ""] ?? "No se pudo generar."} />}
      {shown?.status === "completed" && !shown.output && <p className="text-sm">Este resultado caducó (24 h). Genera uno nuevo si lo necesitas.</p>}
      {shown?.output && "summary" in shown.output && <div className="space-y-2"><p className="whitespace-pre-wrap">{shown.output.summary}</p>{shown.output.highlights.length > 0 && <ul className="list-disc pl-5">{shown.output.highlights.map((h, i) => <li key={i}>{h}</li>)}</ul>}</div>}
      {shown?.output && "recommendations" in shown.output && <ol className="list-decimal space-y-2 pl-5">{shown.output.recommendations.map((r, i) => <li key={i}><p className="font-semibold">{r.title}</p><p className="text-sm">{r.rationale}</p></li>)}</ol>}
      {shown?.output && "body" in shown.output && <div className="space-y-2"><p className="font-semibold">Asunto: {shown.output.subject}</p><p className="whitespace-pre-wrap rounded-[var(--radius-md)] border border-[var(--border)] p-3">{shown.output.body}</p>
        <Button onClick={() => void copy()}>Copiar borrador</Button>{copied && <span role="status" className="ml-3 text-sm">Copiado. Revísalo antes de enviarlo tú.</span>}</div>}
    </section>
  </Card>;
}
