import { whatsappRequest } from "@/modules/whatsapp-lab/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ organizationId: string }> }) { return whatsappRequest(request, (await context.params).organizationId); }
