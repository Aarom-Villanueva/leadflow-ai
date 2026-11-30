import { importsRequest } from "@/modules/imports/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request, { params }: { params: Promise<{ organizationId: string }> }) {
  return importsRequest(request, (await params).organizationId, "create");
}
