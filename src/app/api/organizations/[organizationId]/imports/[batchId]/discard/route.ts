import { importsRequest } from "@/modules/imports/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request, { params }: { params: Promise<{ organizationId: string; batchId: string }> }) {
  const p = await params;
  return importsRequest(request, p.organizationId, "discard", p.batchId);
}
