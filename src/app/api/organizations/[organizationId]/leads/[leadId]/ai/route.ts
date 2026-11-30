import { assistantRequest } from "@/modules/ai/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Params = { params: Promise<{ organizationId: string; leadId: string }> };
export async function GET(request: Request, { params }: Params) { const p = await params; return assistantRequest(request, p.organizationId, p.leadId); }
export async function POST(request: Request, { params }: Params) { const p = await params; return assistantRequest(request, p.organizationId, p.leadId); }
