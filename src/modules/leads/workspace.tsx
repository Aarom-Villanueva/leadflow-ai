import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { requireSession } from "@/modules/identity/current-session";
import { identityPool } from "@/shared/database/runtime";
import { getOrganization } from "@/modules/organizations/service";
import { PageHeader, WorkspaceShell } from "./workspace-shell";

/**
 * Server frame of every workspace screen: the membership is verified on the server before anything renders (unchanged), and the shell shows
 * the account, organization and real role. `heading={false}` lets a client screen render its own title with live actions.
 */
export async function Workspace({ organizationId, title, description, heading = true, children }: { organizationId: string; title: string; description?: string; heading?: boolean; children: ReactNode }) {
  const session = await requireSession();
  const org = await getOrganization(await identityPool(), session.user.id, organizationId);
  if (!org) notFound();
  return <WorkspaceShell org={{ id: org.id, name: org.name, role: org.role, timezone: org.timezone }} user={{ name: session.user.name, email: session.user.email }} section={title}>
    {heading && <PageHeader title={title} description={description} />}
    {children}
  </WorkspaceShell>;
}
