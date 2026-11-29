import { invitationRequest } from "@/modules/invitations/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) { return invitationRequest(request, "inspect"); }
