import type { AiProvider, ProviderRequest, ProviderResult } from "../contracts";

/**
 * Deterministic local provider: no network, no model, no spend. Its answers are built only from the request it receives and are always shown
 * as a simulation. Tests may replace `behavior` to produce failures, delays or hostile outputs against the real service.
 */
export function createSimulatedProvider(behavior?: (request: ProviderRequest, signal: AbortSignal) => Promise<ProviderResult>): AiProvider {
  return { name: "simulated", model: "simulated-v1", generate: behavior ?? simulate };
}
async function simulate(request: ProviderRequest): Promise<ProviderResult> {
  const data = JSON.parse(request.data) as { lead: { name: string; stage: string }; interactions: unknown[]; pendingFollowups: { title: string }[] };
  const name = data.lead.name, stage = data.lead.stage, count = data.interactions.length, next = data.pendingFollowups[0]?.title;
  const usage = { promptTokens: 0, outputTokens: 0, thoughtTokens: 0, totalTokens: 0 };
  if (request.action === "summary") return { kind: "ok", usage, value: {
    summary: `Simulación: ${name} está en la etapa «${stage}» con ${count} interacciones registradas${next ? ` y un seguimiento pendiente («${next}»)` : ""}.`,
    highlights: [`Etapa actual: ${stage}`, `Interacciones consideradas: ${count}`],
  } };
  if (request.action === "recommendations") return { kind: "ok", usage, value: {
    recommendations: [
      { title: next ? `Completar «${next}»` : "Programar un seguimiento", rationale: "Simulación basada solo en los seguimientos pendientes de la ficha." },
      { title: "Registrar el resultado del próximo contacto", rationale: "Simulación: mantener el historial al día facilita el siguiente paso." },
    ],
  } };
  return { kind: "ok", usage, value: { subject: `Seguimiento con ${name}`, body: `Hola ${name}:\n\n(Borrador simulado, no generado por IA.) Quería retomar nuestra conversación y acordar el siguiente paso.\n\nUn saludo.` } };
}
