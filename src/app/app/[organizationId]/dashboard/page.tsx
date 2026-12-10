import { Workspace } from "@/modules/leads/workspace";
import { DashboardClient } from "@/modules/analytics/dashboard-client";
export const dynamic = "force-dynamic";
export default async function Page({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  return <Workspace organizationId={organizationId} title="Dashboard" description="Indicadores calculados con los datos guardados de tu organización, en su zona horaria. Guarda un corte para conservar los resultados de un momento."><DashboardClient key={organizationId} organizationId={organizationId} /></Workspace>;
}
