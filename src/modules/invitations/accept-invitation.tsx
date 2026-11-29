"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { classifyAttempt } from "@/modules/organizations/admin-attempt";
import type { InvitationPreview } from "./contracts";
type View = { kind: "loading" } | { kind: "noToken" } | { kind: "signedOut" } | { kind: "invalid"; message: string } | { kind: "ready"; preview: InvitationPreview } | { kind: "done"; organizationId: string };
const tokenFromHash = () => new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
/** Aceptación explícita: el token vive solo en el fragmento del enlace y en memoria, y viaja únicamente en el cuerpo de un POST. */
export function AcceptInvitation() {
  const token = useRef(""), requestId = useRef<string | null>(null), sending = useRef(false), alive = useRef(true), heading = useRef<HTMLHeadingElement>(null);
  const [view, setView] = useState<View>({ kind: "loading" }), [uncertain, setUncertain] = useState(false), [busy, setBusy] = useState(false), [notice, setNotice] = useState(""), [problem, setProblem] = useState("");
  const inspect = useCallback(async () => {
    setProblem("");
    try {
      const session = await fetch("/api/auth/get-session", { cache: "no-store" }); const current = session.ok ? await session.json().catch(() => null) : null;
      if (!alive.current) return; if (!current?.user) { setView({ kind: "signedOut" }); return; }
      const response = await fetch("/api/invitations/inspect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: token.current }) });
      const body = await response.json().catch(() => undefined); if (!alive.current) return;
      if (response.ok) setView({ kind: "ready", preview: body as InvitationPreview });
      else setView({ kind: "invalid", message: response.status === 404 ? "Este enlace no es válido." : response.status === 429 ? "Demasiados intentos. Espera un minuto y recarga." : "No pudimos comprobar la invitación. Intenta de nuevo más tarde." });
    } catch { if (alive.current) setView({ kind: "invalid", message: "No pudimos comprobar la invitación. Intenta de nuevo más tarde." }); }
  }, []);
  useEffect(() => {
    alive.current = true;
    const start = () => { token.current = tokenFromHash(); requestId.current = null; setUncertain(false); setNotice(""); setProblem(""); if (token.current) { setView({ kind: "loading" }); void inspect(); } else setView({ kind: "noToken" }); };
    const first = setTimeout(() => { if (alive.current) start(); }, 0); window.addEventListener("hashchange", start);
    return () => { alive.current = false; clearTimeout(first); window.removeEventListener("hashchange", start); };
  }, [inspect]);
  async function accept() {
    if (sending.current) return; sending.current = true; setBusy(true); setNotice(""); setProblem(""); requestId.current ??= crypto.randomUUID();
    let status: number | undefined, body: unknown;
    try {
      const response = await fetch("/api/invitations/accept", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: requestId.current, token: token.current }) });
      status = response.status; body = await response.json().catch(() => undefined);
    } catch { status = undefined; }
    // A definitive 4xx on the first send ends the attempt; anything else keeps the same key so a retry cannot duplicate.
    const outcome = classifyAttempt(requestId.current, uncertain, status, body);
    if (!alive.current) { sending.current = false; return; }
    if (outcome === "confirmed") { setUncertain(false); setView({ kind: "done", organizationId: String(((body as { result: { organizationId: string } }).result).organizationId) }); }
    else if (outcome === "rejected") { setUncertain(false); requestId.current = null; setProblem((body as { message?: string }).message ?? "No se pudo aceptar la invitación."); }
    else setUncertain(true);
    setBusy(false); sending.current = false; requestAnimationFrame(() => heading.current?.focus());
  }
  async function sendVerification() {
    if (sending.current) return; sending.current = true; setBusy(true); setProblem(""); setNotice("");
    try { const response = await fetch("/api/auth/send-verification-email", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); if (!alive.current) return;
      if (response.ok) setNotice("Enviamos el correo de verificación. Ábrelo y vuelve a esta página para continuar.");
      else setProblem(response.status === 404 ? "El envío de verificación no está disponible en este entorno." : response.status === 429 ? "Demasiados intentos. Espera un minuto." : "No pudimos enviar el correo. Intenta de nuevo."); }
    catch { if (alive.current) setProblem("No pudimos enviar el correo. Intenta de nuevo."); }
    finally { setBusy(false); sending.current = false; }
  }
  const preview = view.kind === "ready" ? view.preview : undefined;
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
        <div className="flex flex-wrap gap-3"><Button disabled={busy} onClick={() => void sendVerification()}>Enviar correo de verificación</Button><Button disabled={busy} onClick={() => void inspect()}>Ya verifiqué mi correo</Button></div></div>}
      {preview.status === "pending" && preview.recipientMatches && preview.emailVerified && <div className="space-y-3">
        {uncertain && <Banner tone="warning" title="No sabemos si la invitación se aceptó">El resultado puede haberse guardado o no. Reintenta con la misma solicitud; no se duplicará.</Banner>}
        <Button variant="primary" disabled={busy} onClick={() => void accept()}>{uncertain ? "Reintentar aceptación" : "Aceptar invitación"}</Button></div>}
    </div>}
    {view.kind === "done" && <div className="space-y-3"><Banner tone="success" title="Invitación aceptada">Ya formas parte de la organización.</Banner><Link className="underline" href={`/app/${view.organizationId}`}>Ir a la organización</Link></div>}
    {notice && <Banner tone="success" title={notice} />}{problem && <Banner tone="danger" title={problem} />}
  </Card>;
}
