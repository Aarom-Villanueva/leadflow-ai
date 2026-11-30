import { Workspace } from "@/modules/leads/workspace";
import { ImportClient } from "@/modules/imports/import-client";
export const dynamic = "force-dynamic";
export default async function Page({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  return <Workspace organizationId={organizationId} title="Importar prospectos" description="Sube un CSV o XLSX, revisa la vista previa y confirma. Nada se crea hasta que confirmes."><ImportClient organizationId={organizationId} /></Workspace>;
}
