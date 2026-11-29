import { invitationRequest } from "@/modules/invitations/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ organizationId: string }> }) {
 const params = await context.params; return invitationRequest(request, "list", params.organizationId);
}
export async function POST(request: Request, context: { params: Promise<{ organizationId: string }> }) {
 const params = await context.params; return invitationRequest(request, "create", params.organizationId);
}
