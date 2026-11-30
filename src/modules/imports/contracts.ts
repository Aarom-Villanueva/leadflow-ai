import { z } from "zod";
import { LIMITS } from "./limits";

const column = z.number().int().min(0).max(LIMITS.columns - 1);
export const mappingInput = z.object({
  mapping: z.object({ name: column, email: column.nullable(), phone: column.nullable(), source: column.nullable() }).strict(),
  stageId: z.uuid(),
  assignedUserId: z.string().min(1).max(128).nullable(),
  expectedVersion: z.number().int().min(0),
}).strict().refine(value => {
  const used = Object.values(value.mapping).filter((index): index is number => index !== null);
  return new Set(used).size === used.length;
}, "Una columna no puede asignarse a dos campos");
export const confirmInput = z.object({ idempotencyKey: z.uuid(), mappingVersion: z.number().int().min(1), createAmbiguous: z.boolean() }).strict();
export type Mapping = z.infer<typeof mappingInput>["mapping"];

export type RowStatus = "created" | "duplicate" | "ambiguous" | "invalid" | "omitted";
export type RowCode =
  | "EMPTY_ROW" | "TOO_MANY_CELLS" | "NAME_REQUIRED" | "INVALID_NAME" | "INVALID_EMAIL" | "PHONE_COUNTRY_REQUIRED" | "INVALID_PHONE" | "INVALID_SOURCE"
  | "DUPLICATE_EMAIL" | "DUPLICATE_PHONE" | "DUPLICATE_IN_FILE" | "NAME_ONLY_MATCH";
export interface Summary { total: number; created: number; duplicates: number; invalid: number; omitted: number; ambiguous: number; ambiguousCreated: number }
export interface Issue { rowNumber: number; status: Exclude<RowStatus, "created">; code: RowCode }
export interface BatchView {
  id: string; kind: "csv" | "xlsx"; fileName: string; status: "previewed" | "validated" | "completed";
  headers: string[]; sample: { rowNumber: number; cells: string[] }[]; rowCount: number;
  suggested: Mapping; mapping: (Mapping & { stageId: string; assignedUserId: string | null }) | null; mappingVersion: number;
  summary: Summary | null; issues: Issue[]; expiresAt: string;
}

export const rowMessages: Record<RowCode, string> = {
  EMPTY_ROW: "Fila vacía", TOO_MANY_CELLS: "La fila tiene más celdas que la cabecera", NAME_REQUIRED: "Falta el nombre",
  INVALID_NAME: "El nombre no es válido (máximo 200 caracteres)", INVALID_EMAIL: "El correo no es válido",
  PHONE_COUNTRY_REQUIRED: "El teléfono debe incluir el prefijo de país (+)", INVALID_PHONE: "El teléfono no es válido",
  INVALID_SOURCE: "El origen no es uno de los permitidos", DUPLICATE_EMAIL: "Ya existe un prospecto con este correo",
  DUPLICATE_PHONE: "Ya existe un prospecto con este teléfono", DUPLICATE_IN_FILE: "Repite el correo o el teléfono de una fila anterior",
  NAME_ONLY_MATCH: "Solo coincide el nombre con otro prospecto: candidato ambiguo",
};
