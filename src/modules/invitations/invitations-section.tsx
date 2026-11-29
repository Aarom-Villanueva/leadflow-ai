"use client";
import { useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import type { InvitationItem, InvitationStatus } from "./contracts";
const STATUS: Record<InvitationStatus, string> = { pending: "Pendiente", expired: "Vencida", accepted: "Aceptada", revoked: "Revocada" };
/** Sección «Invitaciones» de la pantalla administrativa. Los intentos, el resultado incierto y los bloqueos los gobierna la pantalla padre. */
export function InvitationsSection({ failed, items, nextCursor, disabled, busy, draftKey, onInvite, onRevoke, onMore }: {
  failed: boolean; items: InvitationItem[]; nextCursor: string | null; disabled: boolean; busy: boolean; draftKey: number;
  onInvite: (email: string, role: "admin" | "sales") => void; onRevoke: (item: InvitationItem) => void; onMore: () => void;
}) {
  return <section aria-labelledby="invitations-title" className="space-y-4">
    <h2 id="invitations-title" className="text-lg font-semibold">Invitaciones</h2>
    <p className="text-sm text-[var(--text-secondary)]">Invita a una dirección con rol admin o sales. La invitación no da acceso hasta que la persona la acepte con una cuenta de esa dirección, con el correo verificado; vence a los 7 días.</p>
    {failed ? <Banner tone="danger" title="No pudimos cargar las invitaciones">Pulsa «Recargar datos» para intentarlo de nuevo. El resto de la administración sigue disponible.</Banner> : <>
    <InviteForm key={draftKey} disabled={disabled} onInvite={onInvite} />
    {items.length === 0 ? <p className="text-sm">{busy ? "Cargando invitaciones…" : "Aún no hay invitaciones."}</p> :
      <ul className="grid gap-4 lg:grid-cols-2">{items.map(item => <li key={item.id} aria-label={`Invitación ${item.email}`} className="min-w-0 space-y-2 rounded-xl border border-[var(--border)] p-5">
        <p className="break-all font-semibold">{item.email}</p>
        <p>{item.role} · {STATUS[item.status]} · Versión {item.version}</p>
        <p className="text-sm text-[var(--text-secondary)]">Vence: {new Date(item.expiresAt).toLocaleString("es")}{item.invitedByName ? ` · Invitó ${item.invitedByName}` : ""}</p>
        {item.status === "pending" && <Button variant="danger" disabled={disabled} onClick={() => onRevoke(item)}>Revocar invitación</Button>}
      </li>)}</ul>}
    {nextCursor && <Button disabled={busy || disabled} onClick={onMore}>Cargar más invitaciones</Button>}
    </>}
  </section>;
}
function InviteForm({ disabled, onInvite }: { disabled: boolean; onInvite: (email: string, role: "admin" | "sales") => void }) {
  const [email, setEmail] = useState(""), [role, setRole] = useState<"admin" | "sales">("sales");
  return <form className="flex max-w-xl flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); onInvite(email, role); }}>
    <label className="block min-w-0 flex-1">Correo de la persona invitada<Input type="email" required maxLength={254} autoComplete="off" value={email} onChange={event => setEmail(event.target.value)} disabled={disabled} /></label>
    <label className="block">Rol<Select aria-label="Rol de la invitación" value={role} onChange={event => setRole(event.target.value as "admin" | "sales")} disabled={disabled} className="!w-auto"><option value="sales">sales</option><option value="admin">admin</option></Select></label>
    <Button type="submit" disabled={disabled}>Enviar invitación</Button>
  </form>;
}
