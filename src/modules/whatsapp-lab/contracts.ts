import { z } from "zod";
export const validText = (s: string) => !s.includes("\0") && !Array.from(s).some(c => c.length === 1 && c.charCodeAt(0) >= 0xd800 && c.charCodeAt(0) <= 0xdfff);
export const messageInput = z.object({ idempotencyKey: z.uuid(), text: z.string().refine(s => validText(s) && Array.from(s).length >= 1 && Array.from(s).length <= 4096) }).strict();
export const pageInput = z.object({ limit: z.string().regex(/^[1-9]\d?$/).transform(Number).refine(n => n <= 50).optional(), cursor: z.string().max(2048).optional() }).strict();
export interface Attempt { id: string; dispatchState: "prepared" | "attempting" | "accepted" | "rejected" | "unknown"; deliveryState: "none" | "sent" | "delivered" | "read" | "failed"; deliveryConflict: boolean; observationExpired: boolean; createdAt: string; simulated: true }
export interface Conversation { id: string; channelId: string; contact: { id: string; displayName: string | null; identityState: "ready" | "pending" | "conflict" }; createdAt: string; windowExpiresAt: string | null; channelState: string; outcomeReviewRequired: boolean; simulated: true }
export interface Message { id: string; conversationId: string; direction: "inbound" | "outbound"; text: string | null; type: "text" | "unsupported"; eventAt: string; recordedAt: string; attempt: Attempt | null; simulated: true }
export interface Quota { dayUtc: string; limit: number; used: number; remaining: number }
export interface Outcome { message: Message; attempt: Attempt; quota: Quota }
const attemptSchema = z.object({ id: z.uuid(), dispatchState: z.enum(["prepared", "attempting", "accepted", "rejected", "unknown"]), deliveryState: z.enum(["none", "sent", "delivered", "read", "failed"]), deliveryConflict: z.boolean(), observationExpired: z.boolean(), createdAt: z.string(), simulated: z.literal(true) });
export const outcomeSchema = z.object({
  message: z.object({ id: z.uuid(), conversationId: z.uuid(), direction: z.literal("outbound"), text: z.string(), type: z.literal("text"), eventAt: z.string(), recordedAt: z.string(), attempt: attemptSchema, simulated: z.literal(true) }),
  attempt: attemptSchema,
  quota: z.object({ dayUtc: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), limit: z.literal(20), used: z.number().int().min(0).max(20), remaining: z.number().int().min(0).max(20) }),
}).refine(x => x.attempt.id === x.message.attempt.id && x.quota.used + x.quota.remaining === x.quota.limit);
