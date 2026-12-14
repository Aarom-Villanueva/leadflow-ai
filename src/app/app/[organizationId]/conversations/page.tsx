import { notFound } from "next/navigation";
import { Workspace } from "@/modules/leads/workspace";
import { labConfig } from "@/modules/whatsapp-lab/config";
import { InboxClient } from "@/modules/whatsapp-lab/inbox-client";
export const dynamic = "force-dynamic";
export default async function Page({ params }: { params: Promise<{ organizationId: string }> }) {
  try { if (!labConfig()) notFound(); } catch { notFound(); }
  const { organizationId } = await params;
  return <Workspace organizationId={organizationId} title="WhatsApp · laboratorio" description="Conversaciones y respuestas manuales con transporte local simulado."><InboxClient key={organizationId} organizationId={organizationId} /></Workspace>;
}
