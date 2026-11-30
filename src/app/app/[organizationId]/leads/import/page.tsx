import { Workspace } from "@/modules/leads/workspace";
import { ImportClient } from "@/modules/imports/import-client";
export const dynamic = "force-dynamic";
export default async function Page({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  return <Workspace organizationId={organizationId} title="Importar prospectos"><ImportClient organizationId={organizationId} /></Workspace>;
}
