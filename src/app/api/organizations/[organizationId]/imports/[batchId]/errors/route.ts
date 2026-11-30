import { importsRequest } from "@/modules/imports/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request, { params }: { params: Promise<{ organizationId: string; batchId: string }> }) {
  const p = await params;
  return importsRequest(request, p.organizationId, "errors", p.batchId);
}
