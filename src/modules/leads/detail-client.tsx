"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { InteractionsClient } from "@/modules/activity/interactions-client";
import { FollowupsClient } from "@/modules/activity/followups-client";
import { AssistantClient } from "@/modules/ai/assistant-client";
import { Badge } from "@/components/ui/badge";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { ArchiveIcon, ArrowLeftIcon } from "@/components/ui/icons";
import { SkeletonRows } from "@/components/ui/skeleton";
import { StageBadge } from "@/components/ui/stage-badge";
import { Tabs } from "@/components/ui/tabs";
import { commercialApi } from "./client-api";
import { LeadForm } from "./lead-form";
import type { Lead, PipelineMetadata, StageEvent } from "./contracts";

/**
 * Lead record (LF-035 layout): a header with the key facts, the work in tabs (interactions, follow-ups, stage history; panels stay mounted so
 * drafts and focus survive switching) and a side column with the editable data, the assistant and, apart, the destructive action.
 */
export function DetailClient({ organizationId, leadId }: { organizationId: string; leadId: string }) {
  const base = `/api/organizations/${organizationId}`;
  const [lead, setLead] = useState<Lead>(), [metadata, setMetadata] = useState<PipelineMetadata>(), [events, setEvents] = useState<StageEvent[]>([]);
  const [error, setError] = useState(""), [busy, setBusy] = useState(false), [confirm, setConfirm] = useState(false), [saved, setSaved] = useState(false);
  const load = useCallback(async (signal?: AbortSignal) => {
    return Promise.all([commercialApi<{ lead: Lead }>(`${base}/leads/${leadId}`, { signal }), commercialApi<PipelineMetadata>(`${base}/pipeline`, { signal }), commercialApi<{ events: StageEvent[] }>(`${base}/leads/${leadId}/history`, { signal })]);
  }, [base, leadId]);
  const apply = useCallback(([detail, meta, history]: Awaited<ReturnType<typeof load>>) => { setLead(detail.lead); setMetadata(meta); setEvents(history.events); }, []);
  useEffect(() => { const controller = new AbortController(); load(controller.signal).then(apply).catch(reason => { if (!controller.signal.aborted) setError(reason.message); }); return () => controller.abort(); }, [load, apply]);
  async function save(body: unknown, archive = false) {
    setBusy(true); setError(""); setSaved(false);
    try { await commercialApi(`${base}/leads/${leadId}${archive ? "/archive" : ""}`, { method: archive ? "POST" : "PATCH", body: JSON.stringify(body) }); apply(await load()); setSaved(true); setConfirm(false); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "No se pudo guardar."); }
    finally { setBusy(false); }
  }
  const stage = lead && metadata?.stages.find(value => value.id === lead.stageId);
  const owner = lead && metadata ? metadata.members.find(value => value.userId === lead.assignedUserId)?.name ?? (lead.assignedUserId ? "Miembro anterior" : "Sin asignar") : "";
  const when = (iso: string) => new Intl.DateTimeFormat("es-PE", { dateStyle: "medium", timeStyle: "short", timeZone: metadata?.timezone }).format(new Date(iso));
  return <div className="space-y-5">
    <Link href={`/app/${organizationId}/leads`} className="inline-flex min-h-9 items-center gap-1.5 rounded text-[0.8125rem] text-[var(--text-secondary)] hover:text-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"><ArrowLeftIcon className="size-4" />Volver a Prospectos</Link>
    {!lead && <h1 className="text-[1.75rem] font-semibold tracking-tight">Ficha del prospecto</h1>}
    {error && <Banner tone="danger" title={error} action={<Button size="sm" onClick={() => { setError(""); void load().then(apply).catch(reason => setError(reason.message)); }}>Recargar datos</Button>}>Si el problema continúa, vuelve a Prospectos y abre la ficha otra vez.</Banner>}
    {saved && <Banner tone="success" title="Cambios guardados." />}
    {!lead && !error && <SkeletonRows rows={4} />}
    {lead && metadata && <>
      <header className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6">
        <div className="flex flex-wrap items-center gap-3"><h1 className="min-w-0 break-words text-[1.75rem] font-semibold tracking-tight">{lead.name}</h1>{stage && <StageBadge name={stage.name} kind={stage.kind} />}{lead.archivedAt && <Badge tone="warning">Archivado</Badge>}</div>
        <dl className="mt-4 grid gap-x-6 gap-y-3 text-[0.875rem] sm:grid-cols-2 lg:grid-cols-4">
          {([["Responsable", owner], ["Origen", lead.source ?? "Sin especificar"], ["Correo", lead.email ?? "Sin correo"], ["Teléfono", lead.phoneE164 ?? "Sin teléfono"]] as const).map(([term, value]) => <div key={term} className="min-w-0"><dt className="text-[0.75rem] uppercase tracking-wide text-[var(--text-tertiary)]">{term}</dt><dd className="mt-0.5 break-words">{value}</dd></div>)}
        </dl>
        <p className="mt-4 text-[0.75rem] text-[var(--text-tertiary)]">Creado el {when(lead.createdAt)} · Última actualización {when(lead.updatedAt)} · Zona horaria: {metadata.timezone}</p>
      </header>
      {lead.archivedAt && <Banner tone="info" title="Este prospecto está archivado. Su historial se conserva.">No se puede editar ni registrar actividad nueva. Este incremento no incluye restauración.</Banner>}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="min-w-0">
          <Tabs label="Secciones de la ficha" keepMounted items={[
            { id: "interactions", label: "Interacciones", content: <InteractionsClient organizationId={organizationId} leadId={leadId} timezone={metadata.timezone} archived={!!lead.archivedAt} /> },
            { id: "followups", label: "Seguimientos", content: <FollowupsClient organizationId={organizationId} leadId={leadId} metadata={metadata} archived={!!lead.archivedAt} /> },
            { id: "history", label: "Historial", content: <section aria-labelledby="history-title" className="space-y-4"><h2 id="history-title" className="text-[1.25rem] font-semibold">Historial de etapas</h2>
              <ol className="space-y-4">{events.map(event => <li key={event.id} className="border-l-2 border-[var(--accent)] pl-4"><p>{event.fromStage ? `${event.fromStage} → ${event.toStage}` : `Creado en ${event.toStage}`}</p><p className="mt-1 text-sm text-[var(--text-secondary)]">{event.actorName} · {when(event.happenedAt)}</p></li>)}</ol>
              <p className="text-xs text-[var(--text-secondary)]">Zona horaria: {metadata.timezone}.</p></section> },
          ]} />
        </div>
        <aside aria-label="Datos y asistente" className="space-y-6">
          <Card><h2 className="mb-4 text-[1.125rem] font-semibold">Datos del prospecto</h2>{lead.archivedAt ? <p className="text-[0.875rem] text-[var(--text-secondary)]">Los datos de un prospecto archivado no se editan.</p> : <LeadForm key={lead.version} lead={lead} metadata={metadata} busy={busy} onSave={save} compact />}</Card>
          <AssistantClient key={leadId} organizationId={organizationId} leadId={leadId} />
          {!lead.archivedAt && <section aria-labelledby="archive-title" className="rounded-[var(--radius-lg)] border border-[var(--danger)]/30 p-5">
            <h2 id="archive-title" className="font-semibold">Archivar prospecto</h2>
            <p className="my-3 text-sm text-[var(--text-secondary)]">Se oculta del listado activo y se conserva la información. Este incremento no incluye restauración.</p>
            <Button variant="danger" onClick={() => setConfirm(true)} disabled={busy}><ArchiveIcon className="size-4" />Archivar prospecto</Button>
          </section>}
        </aside>
      </div>
    </>}
    <Dialog open={confirm} onClose={() => setConfirm(false)} title="¿Archivar este prospecto?" footer={<><Button onClick={() => setConfirm(false)}>Cancelar</Button><Button variant="danger" disabled={busy} onClick={() => void save({ version: lead?.version }, true)}>{busy ? "Archivando…" : "Confirmar archivo"}</Button></>}><p>La ficha y el historial se conservarán. No se podrá editar una vez archivado.</p>{error && <p role="alert" className="mt-3 text-[var(--danger)]">{error}</p>}</Dialog>
  </div>;
}
