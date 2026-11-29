import { invitationRequest } from "@/modules/invitations/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function PATCH(request: Request, context: { params: Promise<{ organizationId: string, invitationId: string }> }) {
 const params = await context.params; return invitationRequest(request, "revoke", params.organizationId, params.invitationId);
}
