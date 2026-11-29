"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { classifyAttempt } from "@/modules/organizations/admin-attempt";
import type { InvitationPreview } from "./contracts";
type View = { kind: "loading" } | { kind: "noToken" } | { kind: "signedOut" } | { kind: "invalid"; message: string } | { kind: "ready"; token: string; preview: InvitationPreview } | { kind: "done"; token: string; organizationId: string };
/** Un intento de aceptación: su identidad (token + clave) no cambia mientras esté en vuelo o sin resolver, aunque cambie el fragmento. */
type Attempt = { token: string; requestId: string; state: "sending" | "uncertain" };
const tokenFromHash = () => new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
/**
 * Aceptación explícita. El token vive en el fragmento del enlace y en memoria, y viaja solo en el cuerpo de un POST.
 * Cada cambio de fragmento abre una GENERACIÓN: una respuesta de otra generación se ignora, y aceptar usa siempre el token de la vista
 * que se está mostrando, nunca el del fragmento actual.
 */
export function AcceptInvitation() {
  const current = useRef({ token: "", generation: 0 }), attempt = useRef<Attempt | null>(null), alive = useRef(true), verifying = useRef(false), heading = useRef<HTMLHeadingElement>(null);
  const [view, setView] = useState<View>({ kind: "loading" }), [attemptState, setAttemptState] = useState<Attempt | null>(null), [verifyBusy, setVerifyBusy] = useState(false);
  const [notice, setNotice] = useState(""), [problem, setProblem] = useState(""), [otherDone, setOtherDone] = useState("");
  const fresh = (generation: number) => alive.current && generation === current.current.generation;
  const inspect = useCallback(async (token: string, generation: number) => {
    try {
      const session = await fetch("/api/auth/get-session", { cache: "no-store" }); const found = session.ok ? await session.json().catch(() => null) : null;
      if (!fresh(generation)) return; if (!found?.user) { setView({ kind: "signedOut" }); return; }
      const response = await fetch("/api/invitations/inspect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
      const body = await response.json().catch(() => undefined); if (!fresh(generation)) return;
      if (response.ok) setView({ kind: "ready", token, preview: body as InvitationPreview });
      else setView({ kind: "invalid", message: response.status === 404 ? "Este enlace no es válido." : response.status === 429 ? "Demasiados intentos. Espera un minuto y recarga." : "No pudimos comprobar la invitación. Intenta de nuevo más tarde." });
    } catch { if (fresh(generation)) setView({ kind: "invalid", message: "No pudimos comprobar la invitación. Intenta de nuevo más tarde." }); }
  }, []);
  useEffect(() => {
    alive.current = true;
    // A new fragment starts a new generation. A pending or uncertain attempt is kept untouched: it belongs to its own token.
    const start = () => { const generation = ++current.current.generation, token = tokenFromHash(); current.current.token = token; setProblem(""); if (token) { setView({ kind: "loading" }); void inspect(token, generation); } else setView({ kind: "noToken" }); };
    const first = setTimeout(() => { if (alive.current) start(); }, 0); window.addEventListener("hashchange", start);
    return () => { alive.current = false; clearTimeout(first); window.removeEventListener("hashchange", start); };
  }, [inspect]);
  async function accept() {
    if (view.kind !== "ready") return; const token = view.token, pending = attempt.current;
    if ((pending && pending.token !== token) || pending?.state === "sending") return;
    const retry = pending?.state === "uncertain", requestId = pending?.requestId ?? crypto.randomUUID();
    attempt.current = { token, requestId, state: "sending" }; setAttemptState(attempt.current); setNotice(""); setProblem("");
    let status: number | undefined, body: unknown;
    try { const response = await fetch("/api/invitations/accept", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId, token }) }); status = response.status; body = await response.json().catch(() => undefined); } catch { status = undefined; }
    if (!alive.current) return;
    const outcome = classifyAttempt(requestId, retry, status, body), onScreen = current.current.token === token;
    if (outcome === "confirmed") { attempt.current = null; setAttemptState(null); const organizationId = String((body as { result: { organizationId: string } }).result.organizationId); if (onScreen) setView({ kind: "done", token, organizationId }); else setOtherDone(organizationId); }
    else if (outcome === "rejected") { attempt.current = null; setAttemptState(null); if (onScreen) setProblem((body as { message?: string }).message ?? "No se pudo aceptar la invitación."); }
    else { attempt.current = { token, requestId, state: "uncertain" }; setAttemptState(attempt.current); }
    if (onScreen) requestAnimationFrame(() => heading.current?.focus());
  }
  async function sendVerification() {
    if (verifying.current) return; verifying.current = true; setVerifyBusy(true); setProblem(""); setNotice("");
    try { const response = await fetch("/api/auth/send-verification-email", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); if (!alive.current) return;
      if (response.ok) setNotice("Enviamos el correo de verificación. Ábrelo y vuelve a esta página para continuar.");
      else setProblem(response.status === 404 ? "El envío de verificación no está disponible en este entorno." : response.status === 429 ? "Demasiados intentos. Espera un minuto." : "No pudimos enviar el correo. Intenta de nuevo."); }
    catch { if (alive.current) setProblem("No pudimos enviar el correo. Intenta de nuevo."); }
    finally { verifying.current = false; setVerifyBusy(false); }
  }
  const preview = view.kind === "ready" ? view.preview : undefined;
  const sending = attemptState?.state === "sending", otherPending = !!attemptState && view.kind === "ready" && attemptState.token !== view.token, uncertain = !!attemptState && view.kind === "ready" && attemptState.token === view.token && attemptState.state === "uncertain";
  return <Card className="space-y-4 p-6"><h1 ref={heading} tabIndex={-1} className="text-xl font-semibold outline-none">Invitación a una organización</h1>
    {view.kind === "loading" && <p role="status">Comprobando la invitación…</p>}
    {view.kind === "noToken" && <Banner tone="danger" title="Falta el enlace de la invitación">Abre el enlace completo que recibiste por correo.</Banner>}
    {view.kind === "signedOut" && <Banner tone="warning" title="Inicia sesión para continuar">Entra con la cuenta de la dirección invitada y vuelve a abrir el enlace del correo. <Link className="underline" href="/login">Ir a iniciar sesión</Link></Banner>}
    {view.kind === "invalid" && <Banner tone="danger" title={view.message} />}
    {preview && <div className="space-y-4">
      <p>Te invitaron a unirte a <strong className="break-words">{preview.organizationName}</strong> con el rol <strong>{preview.role}</strong>.</p>
      {preview.status !== "pending" && <Banner tone="danger" title={preview.status === "accepted" ? "Esta invitación ya se usó." : preview.status === "revoked" ? "Esta invitación fue revocada." : "Esta invitación venció."} />}
      {preview.status === "pending" && !preview.recipientMatches && <Banner tone="danger" title="Esta invitación es para otra dirección de correo.">Inicia sesión con la cuenta a la que se envió.</Banner>}
      {preview.status === "pending" && preview.recipientMatches && !preview.emailVerified && <div className="space-y-3"><Banner tone="warning" title="Tu correo aún no está verificado">Verifícalo para poder aceptar la invitación.</Banner>
        <div className="flex flex-wrap gap-3"><Button disabled={verifyBusy} onClick={() => void sendVerification()}>Enviar correo de verificación</Button><Button disabled={verifyBusy} onClick={() => void inspect(view.kind === "ready" ? view.token : "", current.current.generation)}>Ya verifiqué mi correo</Button></div></div>}
      {uncertain && <div className="space-y-3"><Banner tone="warning" title="No sabemos si la invitación se aceptó">El resultado puede haberse guardado o no (si se guardó, el estado de arriba ya lo refleja). Reintenta con la misma solicitud; no se duplicará.</Banner>
        <Button variant="primary" disabled={sending} onClick={() => void accept()}>Reintentar aceptación</Button></div>}
      {!uncertain && preview.status === "pending" && preview.recipientMatches && preview.emailVerified && <div className="space-y-3">
        {otherPending && <Banner tone="warning" title="Hay un intento sin resolver de otra invitación">Vuelve al enlace anterior y reintenta ese intento antes de aceptar esta invitación.</Banner>}
        <Button variant="primary" disabled={sending || otherPending} onClick={() => void accept()}>Aceptar invitación</Button></div>}
    </div>}
    {view.kind === "done" && <div className="space-y-3"><Banner tone="success" title="Invitación aceptada">Ya formas parte de la organización.</Banner><Link className="underline" href={`/app/${view.organizationId}`}>Ir a la organización</Link></div>}
    {otherDone && <Banner tone="success" title="La invitación del enlace anterior se aceptó">Ya formas parte de esa organización. <Link className="underline" href={`/app/${otherDone}`}>Ir a esa organización</Link></Banner>}
    {notice && <Banner tone="success" title={notice} />}{problem && <Banner tone="danger" title={problem} />}
  </Card>;
}
