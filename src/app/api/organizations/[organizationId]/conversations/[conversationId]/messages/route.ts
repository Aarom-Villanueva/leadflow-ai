import { whatsappRequest } from "@/modules/whatsapp-lab/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ organizationId: string; conversationId: string }> };
export async function GET(request: Request, context: Context) { const p = await context.params; return whatsappRequest(request, p.organizationId, p.conversationId); }
export const POST = GET;
