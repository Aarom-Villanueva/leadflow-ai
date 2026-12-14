import { whatsappRequest } from "@/modules/whatsapp-lab/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) { return whatsappRequest(request); }
