"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

/** Solicitud de recuperación (LF-032): la respuesta es la misma exista o no la cuenta. */
export function ForgotPasswordForm() {
  const sending = useRef(false), [busy, setBusy] = useState(false), [done, setDone] = useState(""), [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (sending.current) return; sending.current = true; setBusy(true); setError(""); setDone("");
    const email = String(new FormData(event.currentTarget).get("email") ?? "").trim().toLowerCase();
    try {
      const response = await fetch("/api/auth/request-password-reset", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) });
      const body = await response.json().catch(() => ({})) as { message?: string };
      if (response.ok) setDone(body.message ?? "Si existe una cuenta con esa dirección, te enviamos un enlace.");
      else setError(response.status === 429 ? "Demasiados intentos. Espera un minuto." : response.status === 404 ? "La recuperación no está disponible en este entorno." : response.status === 422 ? "Revisa la dirección de correo." : "No pudimos completar la solicitud. Inténtalo de nuevo.");
    } catch { setError("No pudimos conectar. Si ya habías enviado la solicitud, revisa tu correo antes de repetirla."); }
    finally { sending.current = false; setBusy(false); }
  }
  return <Card>
    <h1 className="text-2xl font-semibold">Recupera tu acceso</h1>
    <p className="mt-2 text-sm text-[var(--text-secondary)]">Te enviaremos un enlace para elegir una contraseña nueva.</p>
    <form onSubmit={submit} className="mt-6 flex flex-col gap-4" aria-busy={busy}>
      <Field id="email" label="Correo" required>{id => <Input id="email" name="email" type="email" autoComplete="email" required maxLength={254} aria-describedby={id} disabled={busy} />}</Field>
      <div role="status" aria-live="polite">{done && <Banner tone="success" title={done} />}</div>
      {error && <Banner tone="danger" title={error} />}
      <Button type="submit" variant="primary" disabled={busy}>{busy ? "Enviando…" : "Enviar enlace"}</Button>
    </form>
    <p className="mt-5 text-center text-sm"><Link className="text-[var(--accent)] underline" href="/login">Volver a iniciar sesión</Link></p>
  </Card>;
}

type State = "checking" | "missing" | "ready" | "done" | "rejected" | "uncertain";
/** Un intento liga token, contraseña y número de envíos: el reintento nunca mezcla un enlace con otro (contrato v2). */
type Attempt = { token: string; password: string; sends: number };
type Answer = { status?: unknown; code?: unknown; message?: unknown } | null;
const REJECTED = new Set(["INVALID_TOKEN", "INVALID_PASSWORD", "INVALID_INPUT"]);
async function readAnswer(response: Response): Promise<Answer> {
  try { const parsed: unknown = JSON.parse(await response.text()); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Answer : null; }
  catch { return null; }
}
/**
 * Restablecimiento (LF-032). El token llega en el fragmento y solo viaja en el cuerpo del POST. Solo HTTP 200 con {status:true} confirma; cualquier
 * otra respuesta sin rechazo reconocible es INCIERTA y conserva el intento: el reintento usa el mismo token y la misma contraseña, y un INVALID_TOKEN
 * tras un envío incierto no demuestra que la contraseña no cambiara. Un enlace nuevo abierto con un intento pendiente no lo borra.
 */
export function ResetPasswordForm() {
  const link = useRef(""), attempt = useRef<Attempt | null>(null), sending = useRef(false), alive = useRef(true), heading = useRef<HTMLHeadingElement>(null);
  const [state, setState] = useState<State>("checking"), [busy, setBusy] = useState(false), [message, setMessage] = useState(""), [mismatch, setMismatch] = useState(""), [otherLink, setOtherLink] = useState(false);
  const switchLink = useCallback(() => { attempt.current = null; setOtherLink(false); setMessage(""); setMismatch(""); setState(link.current ? "ready" : "missing"); }, []);
  useEffect(() => {
    alive.current = true;
    const read = () => {
      link.current = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
      if (attempt.current) setOtherLink(link.current !== attempt.current.token); else switchLink();
    };
    const start = setTimeout(() => { if (alive.current) read(); }, 0); window.addEventListener("hashchange", read);
    return () => { alive.current = false; clearTimeout(start); window.removeEventListener("hashchange", read); };
  }, [switchLink]);
  async function send(next?: Attempt) {
    const previous = next ?? attempt.current; if (sending.current || !previous) return;
    const retry = previous.sends > 0, current: Attempt = { ...previous, sends: previous.sends + 1 };
    sending.current = true; attempt.current = current; setBusy(true); setMessage("");
    let status: number | undefined, answer: Answer = null, outcome: "done" | "rejected" | "uncertain" = "uncertain";
    try {
      const response = await fetch("/api/auth/reset-password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: current.token, newPassword: current.password }) });
      status = response.status; answer = await readAnswer(response);
      if (status === 200 && answer?.status === true) outcome = "done";
      else if (status === 422 && typeof answer?.code === "string" && REJECTED.has(answer.code) && !(retry && answer.code === "INVALID_TOKEN")) outcome = "rejected";
    } catch { outcome = "uncertain"; }
    finally { sending.current = false; }
    if (!alive.current) return;
    setBusy(false);
    const said = typeof answer?.message === "string" ? answer.message : "No se pudo cambiar la contraseña.";
    if (outcome === "done") { attempt.current = null; setOtherLink(false); setState("done"); }
    else if (outcome === "rejected") {
      attempt.current = null; setOtherLink(false); setState(link.current ? "rejected" : "missing");
      setMessage(link.current && link.current !== current.token ? `El enlace anterior fue rechazado: ${said} Ahora usas el enlace que abriste después.` : said);
    } else setMessage(retry && status === 422 && answer?.code === "INVALID_TOKEN" ? "El enlace ya no es válido, quizá porque tu primer envío sí cambió la contraseña. Prueba a iniciar sesión con la contraseña nueva; si no funciona, pide otro enlace." : status === 429 ? "Demasiados intentos. Espera un minuto antes de reintentar." : "");
    if (outcome === "uncertain") setState("uncertain");
    requestAnimationFrame(() => heading.current?.focus());
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = new FormData(event.currentTarget), password = String(form.get("password") ?? ""), confirm = String(form.get("confirm") ?? "");
    if (password !== confirm) { setMismatch("Las contraseñas no coinciden."); return; }
    setMismatch(""); void send({ token: link.current, password, sends: 0 });
  }
  return <Card>
    <h1 ref={heading} tabIndex={-1} className="text-2xl font-semibold outline-none">Elige una contraseña nueva</h1>
    {state === "checking" && <p role="status" className="mt-4">Preparando…</p>}
    {otherLink && <div className="mt-4"><Banner tone="info" title="Abriste otro enlace de recuperación">Seguimos con el intento del enlace anterior; el nuevo no se usará hasta que descartes ese intento.</Banner></div>}
    {state === "missing" && <div className="mt-4"><Banner tone="danger" title="Falta el enlace de recuperación">{message ? message + " " : ""}Abre el enlace completo que recibiste por correo o <Link className="underline" href="/forgot-password">pide uno nuevo</Link>.</Banner></div>}
    {state === "done" && <div className="mt-4 space-y-3"><Banner tone="success" title="Contraseña cambiada">Cerramos las sesiones abiertas de tu cuenta. Entra con la contraseña nueva.</Banner><Link className="text-[var(--accent)] underline" href="/login">Iniciar sesión</Link></div>}
    {(state === "ready" || state === "rejected") && <form onSubmit={submit} className="mt-6 flex flex-col gap-4" aria-busy={busy}>
      <Field id="password" label="Contraseña nueva" required hint="Entre 12 y 128 caracteres.">{id => <Input id="password" name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={128} aria-describedby={id} disabled={busy} />}</Field>
      <Field id="confirm" label="Repite la contraseña nueva" required error={mismatch || undefined}>{id => <Input id="confirm" name="confirm" type="password" autoComplete="new-password" required minLength={12} maxLength={128} aria-describedby={id} aria-invalid={mismatch ? true : undefined} disabled={busy} />}</Field>
      {state === "rejected" && <Banner tone="danger" title={message}><Link className="underline" href="/forgot-password">Pedir otro enlace</Link></Banner>}
      <Button type="submit" variant="primary" disabled={busy}>{busy ? "Guardando…" : "Cambiar contraseña"}</Button>
    </form>}
    {state === "uncertain" && <div className="mt-4 space-y-3"><Banner tone="warning" title="No sabemos si la contraseña cambió">{message || "La respuesta no llegó. Reintenta con la misma contraseña: si ya cambió, no se aplicará dos veces."}</Banner>
      <div className="flex flex-wrap gap-3"><Button variant="primary" disabled={busy} onClick={() => void send()}>Reintentar</Button>{otherLink && <Button disabled={busy} onClick={() => { if (!sending.current) switchLink(); }}>Descartar el intento y usar el enlace nuevo</Button>}<Link className="self-center text-[var(--accent)] underline" href="/login">Probar a iniciar sesión</Link></div></div>}
  </Card>;
}
