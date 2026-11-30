import Link from "next/link";
import { requireSession } from "@/modules/identity/current-session";
import { LogoutButton } from "@/modules/identity/logout-button";
import { identityPool } from "@/shared/database/runtime";
import { listOrganizations } from "@/modules/organizations/service";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { RoleBadge } from "@/components/ui/role-badge";
import { ButtonLink } from "@/components/ui/button";

export const dynamic = "force-dynamic";
export default async function OrganizationsPage() {
  const session = await requireSession();
  const organizations = await listOrganizations(await identityPool(), session.user.id);
  return <div className="flex flex-col gap-5">
    <div><h1 className="text-2xl font-semibold">Elige tu organización</h1><p className="mt-1 text-sm text-[var(--text-secondary)]">Hola, {session.user.name}. Cada organización tiene sus propios datos y permisos.</p></div>
    <Card className="!p-4"><p className="text-[0.75rem] uppercase tracking-wide text-[var(--text-tertiary)]">Sesión iniciada como</p><p className="mt-1 break-words font-medium">{session.user.name}</p><p className="break-all text-sm text-[var(--text-secondary)]">{session.user.email}</p></Card>
    {organizations.length ? <ul className="flex flex-col gap-3">{organizations.map(org => <li key={org.id}><Link href={`/app/${org.id}`} className="block rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-4 transition hover:border-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
      <span className="flex items-center justify-between gap-3"><span className="min-w-0 break-words font-semibold">{org.name}</span><RoleBadge role={org.role} /></span>
      <span className="mt-1 block text-xs text-[var(--text-secondary)]">{org.timezone}</span>
    </Link></li>)}</ul> : <EmptyState title="Aún no perteneces a ninguna organización." description="Crea una o acepta la invitación que te hayan enviado." />}
    <div className="flex flex-wrap items-center justify-between gap-3"><ButtonLink href="/organizations/new" variant="primary">Crear organización</ButtonLink><LogoutButton /></div>
  </div>;
}
