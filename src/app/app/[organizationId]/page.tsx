import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { requireSession } from "@/modules/identity/current-session";
import { identityPool } from "@/shared/database/runtime";
import { capabilities, getOrganization } from "@/modules/organizations/service";
import { Workspace } from "@/modules/leads/workspace";
import { Card } from "@/components/ui/card";
import { RoleBadge } from "@/components/ui/role-badge";
import { AdminIcon, DashboardIcon, FollowupsIcon, LeadsIcon, PipelineIcon, StagesIcon } from "@/components/ui/icons";
export const dynamic = "force-dynamic";

function Destination({ href, icon, title, children }: { href: string; icon: ReactNode; title: string; children: ReactNode }) {
  return <li><Link href={href} className="group flex h-full gap-4 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-5 transition hover:border-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
    <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--surface-raised)] text-[var(--accent)]">{icon}</span>
    <span><span className="block font-semibold group-hover:text-[var(--accent)]">{title}</span><span className="mt-1 block text-[0.8125rem] text-[var(--text-secondary)]">{children}</span></span>
  </Link></li>;
}

export default async function OrganizationPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const session = await requireSession();
  const org = await getOrganization(await identityPool(), session.user.id, (await params).organizationId);
  if (!org) notFound();
  const can = capabilities(org.role), root = `/app/${org.id}`, manager = org.role !== "sales";
  return <Workspace organizationId={org.id} title="Tu espacio de trabajo" description={`Has accedido a ${org.name} con una membresía verificada.`}>
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <section aria-labelledby="start-title" className="space-y-4">
        <h2 id="start-title" className="text-[1.125rem] font-semibold">¿Qué quieres hacer?</h2>
        <ul className="grid gap-3 sm:grid-cols-2">
          <Destination href={`${root}/leads`} icon={<LeadsIcon />} title="Prospectos">Busca, crea{can.importLeads ? ", importa" : ""} y abre la ficha de cada prospecto.</Destination>
          <Destination href={`${root}/pipeline`} icon={<PipelineIcon />} title="Pipeline">Mira cada etapa y mueve prospectos cuando avanzan.</Destination>
          <Destination href={`${root}/followups`} icon={<FollowupsIcon />} title="Seguimientos">Revisa lo vencido y lo próximo. Son recordatorios internos: no envían mensajes.</Destination>
          <Destination href={`${root}/dashboard`} icon={<DashboardIcon />} title="Dashboard">Indicadores por etapa, conversión y seguimientos, con cortes guardados.</Destination>
          {manager && <Destination href={`${root}/stages`} icon={<StagesIcon />} title="Configurar etapas">Nombre, orden y tipo de las etapas que usa tu equipo.</Destination>}
          {can.manageMembers && <Destination href={`${root}/administration`} icon={<AdminIcon />} title="Administración">Perfil de la organización, miembros, invitaciones y auditoría.</Destination>}
        </ul>
      </section>
      <aside aria-labelledby="access-title">
        <Card>
          <h2 id="access-title" className="text-[1.125rem] font-semibold">Tu acceso</h2>
          <dl className="mt-4 space-y-3 text-[0.875rem]">
            <div><dt className="text-[var(--text-tertiary)]">Cuenta</dt><dd className="break-words font-medium">{session.user.name}</dd><dd className="break-all text-[var(--text-secondary)]">{session.user.email}</dd></div>
            <div><dt className="text-[var(--text-tertiary)]">Organización</dt><dd className="break-words font-medium">{org.name}</dd></div>
            <div><dt className="text-[var(--text-tertiary)]">Rol</dt><dd className="mt-1"><RoleBadge role={org.role} /></dd></div>
            <div><dt className="text-[var(--text-tertiary)]">Zona horaria</dt><dd>{org.timezone}</dd></div>
          </dl>
          <p className="mt-4 border-t border-[var(--border)] pt-4 text-[0.8125rem] text-[var(--text-secondary)]">{org.role === "owner" ? "Como propietario puedes administrar miembros, invitaciones, etapas e importaciones, y transferir la propiedad." : org.role === "admin" ? "Como administrador puedes administrar miembros, invitaciones, etapas e importaciones. La transferencia de propiedad es solo del propietario." : "Con el rol de ventas trabajas prospectos, pipeline, seguimientos e indicadores. La configuración y la administración son de propietarios y administradores."}</p>        </Card>
      </aside>
    </div>
  </Workspace>;
}
