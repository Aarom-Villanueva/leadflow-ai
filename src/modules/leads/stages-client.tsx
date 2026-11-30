"use client";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Banner } from "@/components/ui/banner";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { SkeletonRows } from "@/components/ui/skeleton";
import { StageBadge } from "@/components/ui/stage-badge";
import { Input, Select } from "@/components/ui/input";
import { commercialApi } from "./client-api";
import type { PipelineMetadata, Stage } from "./contracts";

export function StagesClient({ organizationId }: { organizationId: string }) {
  const base = `/api/organizations/${organizationId}`;
  const [metadata, setMetadata] = useState<PipelineMetadata>(), [error, setError] = useState(""), [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
  useEffect(() => { const controller = new AbortController(); commercialApi<PipelineMetadata>(base + "/pipeline", { signal: controller.signal }).then(setMetadata).catch(reason => { if (!controller.signal.aborted) setError(reason.message); }); return () => controller.abort(); }, [base]);
  async function save(event: FormEvent<HTMLFormElement>, stage?: Stage) {
    event.preventDefault(); const form = event.currentTarget, data = new FormData(form);
    const body = { name: data.get("name"), kind: data.get("kind"), ...(stage ? { version: stage.version, position: Number(data.get("position")), active: data.get("active") === "on" } : {}) };
    setBusy(true); setError(""); setNotice("");
    try { await commercialApi(base + "/stages" + (stage ? "/" + stage.id : ""), { method: stage ? "PATCH" : "POST", body: JSON.stringify(body) }); setMetadata(await commercialApi(base + "/pipeline")); if (!stage) form.reset(); setNotice("Etapas actualizadas."); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "No se pudo guardar."); }
    finally { setBusy(false); }
  }
  const kinds = <><option value="open">Abierta</option><option value="won">Ganada</option><option value="lost">Perdida</option></>;
  const label = "space-y-1 text-[0.8125rem] font-medium text-[var(--text-secondary)]";
  const kindBadge = (kind: Stage["kind"]) => <StageBadge name={kind === "open" ? "Abierta" : kind === "won" ? "Ganada" : "Perdida"} kind={kind} />;
  return <div className="space-y-5">
    {error && <Banner tone="danger" title={error} action={<Button size="sm" onClick={() => { setError(""); void commercialApi<PipelineMetadata>(base + "/pipeline").then(setMetadata).catch(reason => setError(reason.message)); }}>Recargar etapas</Button>} />}
    {notice && <Banner tone="success" title={notice} />}{!metadata && !error && <SkeletonRows rows={4} />}
    {metadata?.role === "sales" ? <div role="alert"><EmptyState headingLevel={2} title="Permiso insuficiente" description="Solo propietarios y administradores pueden configurar etapas. Puedes usar las etapas existentes desde Prospectos y Pipeline." /></div> : metadata && <>
      <p className="text-[0.8125rem] text-[var(--text-secondary)]">Las etapas en uso conservan su tipo y no se desactivan. La posición define el orden de las columnas del pipeline.</p>
      <ol className="space-y-3">{metadata.stages.map(stage => <li key={stage.id + ":" + stage.version}><Card className="!p-4"><form onSubmit={event => void save(event, stage)} className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_10rem_6rem_auto_auto]" aria-label={`Editar etapa ${stage.name}`}>
        <label className={label}><span className="flex items-center gap-2">Nombre de etapa {kindBadge(stage.kind)}{!stage.active && <Badge>Inactiva</Badge>}</span><Input name="name" required maxLength={60} defaultValue={stage.name} /></label>
        <label className={label}>Tipo<Select name="kind" defaultValue={stage.kind}>{kinds}</Select></label>
        <label className={label}>Posición<Input name="position" type="number" min={1} max={metadata.stages.length} defaultValue={stage.position} required /></label>
        <label className="flex min-h-11 items-center gap-2 text-sm"><input name="active" type="checkbox" defaultChecked={stage.active} className="size-4 accent-[var(--accent)]" />Activa</label>
        <Button type="submit" disabled={busy}>Guardar etapa</Button>
      </form></Card></li>)}</ol>
      <Card><h2 className="mb-4 text-lg font-semibold">Nueva etapa</h2><form onSubmit={event => void save(event)} className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_10rem_auto]"><label className={label}>Nombre de nueva etapa<Input name="name" required maxLength={60} /></label><label className={label}>Tipo de nueva etapa<Select name="kind">{kinds}</Select></label><Button type="submit" variant="primary" disabled={busy || metadata.stages.length >= 50}>Crear etapa</Button></form></Card>
    </>}
  </div>;
}
