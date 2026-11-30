"use client";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Banner } from "@/components/ui/banner";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterIcon, LeadsIcon, PlusIcon, SearchIcon } from "@/components/ui/icons";
import { Input, Select } from "@/components/ui/input";
import { SkeletonRows } from "@/components/ui/skeleton";
import { StageBadge } from "@/components/ui/stage-badge";
import { commercialApi } from "./client-api";
import { LeadForm } from "./lead-form";
import { PageHeader } from "./workspace-shell";
import { sources, type Lead, type LeadPage, type PipelineMetadata } from "./contracts";

const label = "space-y-1 text-[0.8125rem] font-medium text-[var(--text-secondary)]";

export function LeadsClient({ organizationId, board = false }: { organizationId: string; board?: boolean }) {
  const router = useRouter(); const base = `/api/organizations/${organizationId}`;
  const [metadata, setMetadata] = useState<PipelineMetadata>();
  const [leads, setLeads] = useState<Lead[]>([]), [next, setNext] = useState<string | null>(null);
  const [query, setQuery] = useState<Record<string, string>>({ limit: board ? "50" : "20" });
  const [error, setError] = useState(""), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [open, setOpen] = useState(false), [more, setMore] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    Promise.all([commercialApi<PipelineMetadata>(base + "/pipeline", { signal: controller.signal }), commercialApi<LeadPage>(base + "/leads?" + new URLSearchParams(query), { signal: controller.signal })])
      .then(([meta, page]) => { setMetadata(meta); setLeads(previous => board && query.cursor ? [...previous, ...page.leads] : page.leads); setNext(page.nextCursor); setLoading(false); })
      .catch(reason => { if (!controller.signal.aborted) { setError(reason.message); setLoading(false); } });
    return () => controller.abort();
  }, [base, board, query]);
  function reload(nextQuery: Record<string, string> = { ...query, cursor: "" }) { setLoading(true); setError(""); setQuery(nextQuery); }
  function filter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const entries = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    reload(Object.fromEntries(Object.entries({ ...entries, limit: board ? "50" : "20" }).filter(([, value]) => value !== "")));
  }
  async function create(body: unknown) {
    setBusy(true); setError("");
    try { const result = await commercialApi<{ lead: Lead }>(base + "/leads", { method: "POST", body: JSON.stringify(body) }); router.push(`/app/${organizationId}/leads/${result.lead.id}`); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "No se pudo guardar."); }
    finally { setBusy(false); }
  }
  async function move(lead: Lead, stageId: string) {
    setBusy(true); setError("");
    try {
      const result = await commercialApi<{ lead: Lead }>(base + `/leads/${lead.id}`, { method: "PATCH", body: JSON.stringify({ version: lead.version, stageId }) });
      setLeads(previous => previous.flatMap(value => value.id !== lead.id ? [value] : query.stageId && query.stageId !== result.lead.stageId ? [] : [result.lead]));
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : "No se pudo mover."); }
    finally { setBusy(false); }
  }
  const member = (id: string | null) => metadata?.members.find(value => value.userId === id)?.name ?? (id ? "Miembro anterior" : "Sin asignar");
  const stageOf = (id: string) => metadata?.stages.find(stage => stage.id === id);
  const filtered = ["q", "stageId", "assignedUserId", "source"].some(key => query[key]) || query.archived === "true";
  const canImport = !board && metadata && metadata.role !== "sales";
  const href = (lead: Lead) => `/app/${organizationId}/leads/${lead.id}`;
  return <div className="space-y-5">
    <PageHeader title={board ? "Pipeline" : "Prospectos"} description={board ? "Cada columna es una etapa. Mueve un prospecto cuando avance; el cambio se guarda en su historial." : "Organiza tus relaciones comerciales: busca, filtra y abre la ficha de cada prospecto."}
      actions={<>{canImport && <ButtonLink href={`/app/${organizationId}/leads/import`}>Importar</ButtonLink>}<Button variant="primary" disabled={!metadata || loading} onClick={() => setOpen(true)}><PlusIcon className="size-4" />Nuevo prospecto</Button></>} />
    <Card className="!p-4 sm:!p-5"><form onSubmit={filter} aria-label={board ? "Filtrar el pipeline" : "Filtrar prospectos"} className="grid gap-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <label className={`${label} min-w-0 flex-1`}>Buscar<span className="relative block"><SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[var(--text-tertiary)]" /><Input name="q" placeholder="Nombre o correo" maxLength={100} className="pl-9" /></span></label>
        <div className="flex gap-2"><Button type="button" className="sm:hidden" aria-expanded={more} onClick={() => setMore(value => !value)}><FilterIcon className="size-4" />{more ? "Menos filtros" : "Más filtros"}</Button><Button type="submit" disabled={loading} className="flex-1 sm:flex-none">Aplicar filtros</Button></div>
      </div>
      <div className={`${more ? "grid" : "hidden sm:grid"} items-end gap-3 sm:grid-cols-2 ${board ? "lg:grid-cols-4" : "lg:grid-cols-5"}`}>
        <label className={label}>Etapa<Select name="stageId"><option value="">Todas las etapas</option>{metadata?.stages.map(stage => <option key={stage.id} value={stage.id}>{stage.name}</option>)}</Select></label>
        <label className={label}>Responsable<Select name="assignedUserId"><option value="">Todos</option>{metadata?.members.map(value => <option key={value.userId} value={value.userId}>{value.name}</option>)}</Select></label>
        <label className={label}>Origen<Select name="source"><option value="">Todos los orígenes</option>{sources.map(source => <option key={source}>{source}</option>)}</Select></label>
        {!board && <label className={label}>Estado<Select name="archived"><option value="false">Activos</option><option value="true">Archivados</option></Select></label>}
        <label className={label}>Orden<Select name="sort"><option value="newest">Más recientes</option><option value="oldest">Más antiguos</option><option value="name">Nombre A–Z</option></Select></label>
      </div>
    </form></Card>
    {error && <Banner tone="danger" title={error} action={<Button size="sm" onClick={() => reload()} disabled={loading}>Recargar datos</Button>}>Los datos mostrados pueden no estar actualizados.</Banner>}
    {loading && !leads.length && <SkeletonRows rows={board ? 3 : 5} />}
    {loading && leads.length > 0 && <p role="status" className="text-[0.8125rem] text-[var(--text-secondary)]">Cargando prospectos…</p>}
    {!loading && !error && leads.length === 0 && (filtered
      ? <EmptyState headingLevel={2} icon={<FilterIcon className="size-8" />} title="No hay prospectos con estos filtros" description="Ajusta la búsqueda o los filtros. Los archivados se ven con Estado: Archivados." />
      : <EmptyState headingLevel={2} icon={<LeadsIcon className="size-8" />} title="Aún no tienes prospectos" description={canImport ? "Crea el primero o impórtalos desde un archivo CSV o XLSX." : "Crea el primero para empezar a seguirlo por el pipeline."} action={<Button variant="primary" disabled={!metadata} onClick={() => setOpen(true)}>Crear el primero</Button>} />)}
    {board ? metadata && leads.length > 0 && <section aria-label="Tablero de pipeline" tabIndex={0} className="-mx-4 overflow-x-auto px-4 pb-3 focus-visible:outline-2 focus-visible:outline-[var(--accent)] sm:mx-0 sm:px-0">
      <div className="flex gap-4">{metadata.stages.filter(stage => stage.active).map(stage => {
        const cards = leads.filter(lead => lead.stageId === stage.id);
        return <section key={stage.id} aria-labelledby={`stage-${stage.id}`} className="flex w-72 shrink-0 flex-col rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)]">
          <div className={`flex items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-3 border-t-2 rounded-t-[var(--radius-lg)] ${stage.kind === "won" ? "border-t-[var(--success)]" : stage.kind === "lost" ? "border-t-[var(--danger)]" : "border-t-[var(--info)]"}`}>
            <h2 id={`stage-${stage.id}`} className="min-w-0 truncate text-[0.9375rem] font-semibold">{stage.name} <span className="font-normal text-[var(--text-secondary)]">({cards.length} cargados)</span></h2>
            {stage.kind !== "open" && <Badge tone={stage.kind === "won" ? "success" : "danger"}>{stage.kind === "won" ? "Ganada" : "Perdida"}</Badge>}
          </div>
          <div className="flex flex-col gap-3 p-3">{cards.length === 0 && <p className="rounded-[var(--radius-md)] border border-dashed border-[var(--border)] px-3 py-6 text-center text-[0.8125rem] text-[var(--text-tertiary)]">Sin prospectos cargados en esta etapa</p>}
            {cards.map(lead => <article key={lead.id} className="relative rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface-raised)] p-3">
              <Link href={href(lead)} className="font-semibold text-[var(--text-primary)] underline-offset-4 hover:text-[var(--accent)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">{lead.name}</Link>
              <p className="mt-1 flex items-center gap-2 text-[0.8125rem] text-[var(--text-secondary)]"><Avatar name={member(lead.assignedUserId)} size="sm" />{member(lead.assignedUserId)}</p>
              {lead.source && <p className="mt-1 text-[0.75rem] text-[var(--text-tertiary)]">Origen: {lead.source}</p>}
              <label className="mt-3 block text-[0.75rem] font-medium text-[var(--text-secondary)]">Mover <span className="sr-only">{lead.name}</span><Select value={lead.stageId} disabled={busy || loading} onChange={event => void move(lead, event.target.value)} className="mt-1 !min-h-9 text-[0.8125rem]">{metadata.stages.filter(value => value.active).map(value => <option key={value.id} value={value.id}>{value.name}</option>)}</Select></label>
            </article>)}
          </div>
        </section>;
      })}</div>
    </section>
      : leads.length > 0 && <>
        <Card className="hidden !p-0 md:block"><div className="relative overflow-x-auto" role="region" aria-label="Lista de prospectos" tabIndex={0}><table className="w-full text-left text-[0.875rem]"><caption className="sr-only">Prospectos de la organización</caption>
          <thead className="border-b border-[var(--border)] text-[0.75rem] uppercase tracking-wide text-[var(--text-tertiary)]"><tr>{["Prospecto", "Etapa", "Responsable", "Origen"].map(text => <th key={text} scope="col" className="px-5 py-3 font-semibold">{text}</th>)}</tr></thead>
          <tbody>{leads.map(lead => { const stage = stageOf(lead.stageId); return <tr key={lead.id} className="border-b border-[var(--border)] last:border-0 hover:bg-[var(--surface-raised)]">
            <td className="px-5 py-3.5"><Link href={href(lead)} className="font-semibold text-[var(--text-primary)] underline-offset-4 hover:text-[var(--accent)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">{lead.name}</Link><p className="mt-0.5 text-[0.8125rem] text-[var(--text-secondary)]">{lead.email ?? lead.phoneE164 ?? "Sin correo"}</p></td>
            <td className="px-5 py-3.5">{stage ? <StageBadge name={stage.name} kind={stage.kind} /> : "—"}</td>
            <td className="px-5 py-3.5"><span className="flex items-center gap-2"><Avatar name={member(lead.assignedUserId)} size="sm" />{member(lead.assignedUserId)}</span></td>
            <td className="px-5 py-3.5 text-[var(--text-secondary)]">{lead.source ?? "Sin especificar"}</td>
          </tr>; })}</tbody></table></div></Card>
        <section aria-label="Lista de prospectos" className="md:hidden"><ul className="space-y-3">{leads.map(lead => { const stage = stageOf(lead.stageId); return <li key={lead.id} className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="flex items-start justify-between gap-3"><Link href={href(lead)} className="min-w-0 break-words font-semibold underline-offset-4 hover:text-[var(--accent)] hover:underline">{lead.name}</Link>{stage && <StageBadge name={stage.name} kind={stage.kind} />}</div>
          <p className="mt-1 break-all text-[0.8125rem] text-[var(--text-secondary)]">{lead.email ?? lead.phoneE164 ?? "Sin correo"}</p>
          <p className="mt-2 text-[0.8125rem] text-[var(--text-secondary)]">{member(lead.assignedUserId)} · {lead.source ?? "Sin especificar"}</p>
        </li>; })}</ul></section>
      </>}
    <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-sm text-[var(--text-secondary)]">{leads.length} prospectos cargados{next ? "; hay más resultados" : ""}.</p><div className="flex flex-wrap gap-2">{!board && query.cursor && <Button disabled={loading} onClick={() => reload()}>Volver al inicio</Button>}{next && <Button disabled={loading} onClick={() => reload({ ...query, cursor: next })}>{board ? "Cargar más" : "Siguiente página"}</Button>}</div></div>
    <Dialog open={open} onClose={() => { if (!busy) setOpen(false); }} title="Nuevo prospecto" footer={null}>{error && <p role="alert" className="mb-3 text-[var(--danger)]">{error}</p>}{metadata && <LeadForm metadata={metadata} busy={busy} onSave={create} />}</Dialog>
  </div>;
}
