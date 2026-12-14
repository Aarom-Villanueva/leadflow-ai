"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Attempt, Conversation, Message, Quota } from "./contracts";
import { outcomeSchema } from "./contracts";

function state(a: Attempt | null) {
  if (!a) return "Recibido";
  if (a.deliveryConflict) return "Evidencia de entrega contradictoria: revisar";
  if (a.dispatchState === "prepared") return "Preparado, sin iniciar; requiere revisión del laboratorio";
  if (a.dispatchState === "unknown" || a.dispatchState === "attempting") return "Resultado sin confirmar";
  if (a.dispatchState === "rejected") return a.deliveryState === "none" ? "No enviado: preparación cancelada" : "Rechazado";
  return ({ none: "Aceptado por el simulador", sent: "Enviado (simulado)", delivered: "Entregado (simulado)", read: "Leído (simulado)", failed: "Fallo de entrega (simulado)" })[a.deliveryState];
}
const control = "min-h-11 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-raised)] px-3 py-2 focus-visible:outline-2 focus-visible:outline-[var(--accent)] disabled:opacity-60";
export function InboxClient({ organizationId }: { organizationId: string }) {
  const [conversations, setConversations] = useState<Conversation[]>([]), [selected, setSelected] = useState<string | null>(null), [conversation, setConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]), [quota, setQuota] = useState<Quota | null>(null), [draft, setDraft] = useState(""), [preview, setPreview] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [uncertain, setUncertain] = useState(false), [loading, setLoading] = useState(true);
  const [next, setNext] = useState<string | null>(null), [nextConversations, setNextConversations] = useState<string | null>(null);
  const scope = useRef(0), sequence = useRef(0), applied = useRef(0), pending = useRef<{ idempotencyKey: string; text: string } | null>(null), heading = useRef<HTMLHeadingElement>(null);
  const invalidate = useCallback(() => { scope.current++; }, []);
  const previewHeading = useRef<HTMLHeadingElement>(null), draftField = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (preview) previewHeading.current?.focus(); }, [preview]);
  const root = `/api/organizations/${organizationId}/conversations`;
  useEffect(() => {
    let active = true;
    fetch(root, { cache: "no-store" }).then(async r => { if (!r.ok) throw Error(); return r.json(); }).then(data => { if (active) { setConversations(data.items); setNextConversations(data.nextCursor); } }).catch(() => { if (active) setError("No se pudo cargar la bandeja. Vuelve a intentarlo."); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; invalidate(); };
  }, [root, invalidate]);
  async function load(id: string, cursor?: string) {
    const generation = scope.current, seq = ++sequence.current;
    try {
      const response = await fetch(`${root}/${id}/messages${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, { cache: "no-store" });
      if (!response.ok) throw Error(); const data = await response.json();
      if (generation !== scope.current || seq < applied.current) return;
      applied.current = seq; setConversation(data.conversation); setQuota(data.quota); setNext(data.nextCursor);
      setMessages(old => cursor ? [...old, ...data.items.filter((m: Message) => !old.some(x => x.id === m.id))] : data.items);
    } catch { if (generation === scope.current && seq >= applied.current) setError("No se pudo consultar el estado. No se reenviará automáticamente."); }
  }
  function choose(id: string) { scope.current++; applied.current = 0; setSelected(id); setConversation(null); setMessages([]); setNext(null); setQuota(null); setDraft(""); pending.current = null; setUncertain(false); setError(null); setPreview(false); setBusy(false); void load(id); }
  async function moreConversations() {
    if (!nextConversations) return;
    try { const response = await fetch(`${root}?cursor=${encodeURIComponent(nextConversations)}`, { cache: "no-store" }); if (!response.ok) throw Error(); const data = await response.json(); setConversations(old => [...old, ...data.items.filter((c: Conversation) => !old.some(x => x.id === c.id))]); setNextConversations(data.nextCursor); }
    catch { setError("No se pudieron cargar más conversaciones."); }
  }
  async function send() {
    if (!selected || busy) return;
    const id = selected, generation = scope.current, seq = ++sequence.current;
    pending.current ??= { idempotencyKey: crypto.randomUUID(), text: draft };
    setBusy(true); setError(null);
    try {
      const response = await fetch(`${root}/${id}/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pending.current) });
      const data = await response.json();
      if (generation !== scope.current) return;
      if (response.status === 202 || response.status >= 500) { setPreview(false); setUncertain(true); setError("Resultado sin confirmar. Conservamos el intento; no se enviará otra vez automáticamente."); }
      else if (!response.ok) { setError(data.code === "OUTCOME_REVIEW_REQUIRED" ? "Hay un envío incierto. El laboratorio requiere revisión antes de otro mensaje." : "La operación fue rechazada. Revisa el estado antes de continuar."); }
      else if (!outcomeSchema.safeParse(data).success || data.message.conversationId !== id || data.message.text !== pending.current?.text) { setPreview(false); setUncertain(true); setError("Respuesta sin confirmar. Conservamos la misma clave."); }
      else {
        if (seq >= applied.current) { applied.current = seq; setMessages(old => [data.message, ...old.filter(m => m.id !== data.message.id)]); setQuota(data.quota); }
        setDraft(""); setPreview(false); setUncertain(false); pending.current = null;
      }
      await load(id); heading.current?.focus();
    } catch { if (generation === scope.current) { setPreview(false); setUncertain(true); setError("Resultado sin confirmar. No sabemos si se registró; puedes consultar o repetir con la misma clave."); heading.current?.focus(); } }
    finally { if (generation === scope.current) setBusy(false); }
  }
  const locked = conversation?.outcomeReviewRequired || conversation?.channelState !== "ready";
  return <div className="space-y-5">
    <p role="note" className="rounded-xl border border-amber-400/40 bg-amber-400/10 p-4 text-sm">Simulación: no enviado a WhatsApp. Laboratorio con datos sintéticos; no conecta Meta ni genera cargos.</p>
    {error && <p role="alert" className="rounded-lg border border-red-400/50 p-3">{error}</p>}
    <div className="grid gap-6 xl:grid-cols-[18rem_1fr]">
      <section aria-label="Conversaciones" className="space-y-3 rounded-xl border border-[var(--border)] p-4">
        <h2 className="font-semibold">Conversaciones</h2>
        {loading ? <p role="status">Cargando conversaciones…</p> : !conversations.length ? <p>Sin conversaciones. Solo el arnés puede incorporar eventos sintéticos.</p> : conversations.map(c => <button key={c.id} type="button" aria-pressed={selected === c.id} onClick={() => choose(c.id)} className={`${control} block w-full text-left`}>{c.contact.displayName ?? "Contacto sin nombre"}<span className="block text-xs text-[var(--text-secondary)]">{c.contact.identityState === "ready" ? "Identidad verificada en laboratorio" : "Identidad pendiente o en conflicto"}</span></button>)}
        {nextConversations && <button className={control} onClick={() => void moreConversations()}>Más conversaciones</button>}
      </section>
      <section aria-label="Conversación seleccionada" className="min-w-0 space-y-4 rounded-xl border border-[var(--border)] p-4 md:p-6">
        <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold">{conversation?.contact.displayName ?? "Selecciona una conversación"}</h2>
        {selected && <>
          <div className="flex flex-wrap items-center gap-3 text-sm"><button className={control} onClick={() => void load(selected)}>Consultar estado</button>{quota && <p>{quota.used}/{quota.limit} intentos · día UTC {quota.dayUtc}</p>}</div>
          <ol aria-label="Mensajes" className="space-y-3">{[...messages].reverse().map(m => <li key={m.id} className={`break-words rounded-lg border border-[var(--border)] p-3 ${m.direction === "outbound" ? "bg-[var(--surface-raised)]" : ""}`}><p className="text-xs text-[var(--text-secondary)]">{m.direction === "inbound" ? "Contacto" : "Equipo"} · {state(m.attempt)}</p><p className="mt-2 whitespace-pre-wrap">{m.type === "unsupported" ? "Tipo de mensaje no compatible; no se descargó contenido." : m.text}</p></li>)}</ol>
          {next && <button className={control} onClick={() => void load(selected, next)}>Mensajes anteriores</button>}
          {conversation?.outcomeReviewRequired && <p>Hay un envío sin confirmar; el laboratorio requiere revisión.</p>}
          <form className="space-y-3 border-t border-[var(--border)] pt-4" onSubmit={event => { event.preventDefault(); if (uncertain) void send(); else setPreview(true); }}>
            <label className="block" htmlFor="wa-draft">Respuesta manual para {conversation?.contact.displayName ?? "el contacto"}</label>
            <textarea ref={draftField} id="wa-draft" rows={4} value={draft} disabled={busy || uncertain || Boolean(locked)} onChange={e => { setDraft(e.target.value); setPreview(false); pending.current = null; }} className={`${control} w-full`} aria-describedby="wa-instructions" />
            <p id="wa-instructions" className="text-sm text-[var(--text-secondary)]">Máximo 4 096 caracteres Unicode. La IA no envía. {conversation?.windowExpiresAt ? `Ventana hasta ${new Date(conversation.windowExpiresAt).toISOString()}.` : "Sin ventana de respuesta abierta."}</p>
            {preview && <section aria-label="Vista previa de la respuesta" className="rounded-lg border border-[var(--accent)] p-4"><h3 ref={previewHeading} tabIndex={-1}>Revisa la respuesta</h3><p>Destinatario: {conversation?.contact.displayName ?? "Contacto sin nombre"}</p><p className="my-3 whitespace-pre-wrap break-words">{draft}</p><button type="button" className={control} disabled={busy} onClick={() => void send()}>Confirmar envío simulado</button><button type="button" className={`${control} ml-3`} onClick={() => { setPreview(false); draftField.current?.focus(); }}>Volver a editar</button></section>}
            {!preview && <button className={control} type="submit" disabled={busy || (!uncertain && (!draft.trim() || Boolean(locked)))}>{busy ? "Registrando…" : uncertain ? "Consultar el mismo intento" : "Revisar respuesta"}</button>}
          </form>
        </>}
      </section>
    </div>
  </div>;
}
