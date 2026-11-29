"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
/** Confirma el correo con el token del fragmento mediante un POST; Better Auth valida el token y marca la dirección como verificada. */
export function VerifyEmail() {
  const token = useRef(""), sending = useRef(false), alive = useRef(true);
  const [state, setState] = useState<"checking" | "missing" | "ready" | "done" | "invalid" | "error">("checking"), [busy, setBusy] = useState(false);
  useEffect(() => { alive.current = true; const start = setTimeout(() => { token.current = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? ""; if (alive.current) setState(token.current ? "ready" : "missing"); }, 0); return () => { alive.current = false; clearTimeout(start); }; }, []);
  async function confirm() {
    if (sending.current) return; sending.current = true; setBusy(true);
    try { const response = await fetch("/api/auth/verify-email", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: token.current }) }); if (alive.current) setState(response.ok ? "done" : response.status === 422 ? "invalid" : "error"); }
    catch { if (alive.current) setState("error"); }
    finally { setBusy(false); sending.current = false; }
  }
  return <Card className="space-y-4 p-6"><h1 tabIndex={-1} className="text-xl font-semibold">Verificar correo</h1>
    {state === "checking" && <p role="status">Preparando la verificación…</p>}
    {state === "missing" && <Banner tone="danger" title="Falta el enlace de verificación">Abre el enlace completo que recibiste por correo.</Banner>}
    {state === "ready" && <div className="space-y-3"><p>Confirma que quieres verificar la dirección de correo de tu cuenta.</p><Button variant="primary" disabled={busy} onClick={() => void confirm()}>Verificar mi correo</Button></div>}
    {state === "done" && <div className="space-y-3"><Banner tone="success" title="Correo verificado">Ya puedes volver a la página de la invitación y aceptarla.</Banner><Link className="underline" href="/organizations">Ir a mis organizaciones</Link></div>}
    {state === "invalid" && <Banner tone="danger" title="El enlace no es válido o venció">Solicita un correo de verificación nuevo.</Banner>}
    {state === "error" && <div className="space-y-3"><Banner tone="danger" title="No pudimos completar la verificación">Intenta de nuevo.</Banner><Button disabled={busy} onClick={() => void confirm()}>Reintentar</Button></div>}
  </Card>;
}
