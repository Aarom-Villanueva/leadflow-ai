import { Workspace } from "@/modules/leads/workspace";
import { AdministrationClient } from "@/modules/organizations/admin-client";
export const dynamic = "force-dynamic";
export default async function Page({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  return <Workspace organizationId={organizationId} title="Administración" description="Perfil de la organización, miembros, invitaciones y auditoría. Cada cambio pide confirmación."><AdministrationClient key={organizationId} organizationId={organizationId} /></Workspace>;
}
