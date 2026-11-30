import { Workspace } from "@/modules/leads/workspace";
import { FollowupsClient } from "@/modules/activity/followups-client";
export const dynamic = "force-dynamic";
export default async function Page({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  return <Workspace organizationId={organizationId} title="Seguimientos" heading={false}><FollowupsClient organizationId={organizationId} /></Workspace>;
}
