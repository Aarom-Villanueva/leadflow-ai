import { z } from "zod";
const uuid = z.uuid().transform(value => value.toLowerCase());
const version = z.number().int().min(1).max(2147483646);
/** Dirección normalizada (recortada y en minúsculas); el esquema SQL exige además que ya llegue normalizada. */
const BAD_ADDRESS_CHARS = /[\u0000- \u007f-\u009f<>()[\]\\,;:"]/;
export const normalizedEmail = z.string().transform(value => value.trim().toLowerCase()).pipe(z.string().min(3).max(254).regex(/^[^@]+@[^@]+\.[^@]+$/).refine(value => !BAD_ADDRESS_CHARS.test(value)));
export const inviteInput = z.object({ requestId: uuid, email: normalizedEmail, role: z.enum(["admin", "sales"]) }).strict();
export const revokeInput = z.object({ requestId: uuid, version, action: z.literal("revoke") }).strict();
/** 32 bytes aleatorios en base64url. Un token mal formado es «no encontrado», no un error de validación. */
export const tokenShape = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const acceptInput = z.object({ requestId: uuid, token: z.string().max(200) }).strict();
export const inspectInput = z.object({ token: z.string().max(200) }).strict();
export const pageInput = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20), cursor: z.string().min(1).max(600).optional() }).strict();
export const invitationCursor = z.object({ org: uuid, id: uuid, at: z.iso.datetime({ offset: true }) }).strict();
export type InvitationStatus = "pending" | "accepted" | "revoked" | "expired";
export interface InvitationItem { id: string; email: string; role: "admin" | "sales"; status: InvitationStatus; version: number; createdAt: string; expiresAt: string; invitedByName: string | null }
export interface InvitationReceipt { requestId: string; operation: string; result: Record<string, unknown> }
export interface InvitationPreview { organizationName: string; role: "admin" | "sales"; status: InvitationStatus; expiresAt: string; recipientMatches: boolean; emailVerified: boolean }
