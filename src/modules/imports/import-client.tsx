"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input, Select } from "@/components/ui/input";
import type { PipelineMetadata } from "@/modules/leads/contracts";
import { rowMessages, type BatchView, type Mapping, type Summary } from "./contracts";

type Step = "select" | "uploading" | "mapping" | "validating" | "validated" | "confirming" | "done" | "uncertain" | "expired";
type Answer = { ok: boolean; status: number; body: Record<string, unknown> | null };
const fields: { key: keyof Mapping; label: string; required?: boolean }[] = [
  { key: "name", label: "Nombre", required: true }, { key: "email", label: "Correo" }, { key: "phone", label: "Teléfono (con prefijo de país, +52…)" }, { key: "source", label: "Origen" },
];
async function send(url: string, init: RequestInit): Promise<Answer> {
  const response = await fetch(url, { ...init, cache: "no-store" });
  let body: Record<string, unknown> | null = null;
  try { const parsed: unknown = JSON.parse(await response.text()); body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null; } catch { body = null; }
  return { ok: response.ok, status: response.status, body };
}
const messageOf = (answer: Answer, fallback: string) => typeof answer.body?.message === "string" ? answer.body.message : fallback;

/**
 * LF-033 import: selection → preview → mapping → validation → explicit confirmation → result. Each file and each validation carry a sequence
 * number, so a delayed or reordered answer never replaces the current file or mapping. A confirmation keeps its idempotency key until it is
 * resolved: a lost answer is uncertain and the retry reuses that same key.
 */
export function ImportClient({ organizationId }: { organizationId: string }) {
  const base = `/api/organizations/${organizationId}/imports`;
  const [metadata, setMetadata] = useState<PipelineMetadata>(), [step, setStep] = useState<Step>("select"), [error, setError] = useState("");
  const [batch, setBatch] = useState<BatchView>(), [mapping, setMapping] = useState<Mapping>({ name: 0, email: null, phone: null, source: null });
  const [stageId, setStageId] = useState(""), [assignee, setAssignee] = useState(""), [ambiguous, setAmbiguous] = useState(false), [result, setResult] = useState<Summary>();
  const fileSeq = useRef(0), mappingSeq = useRef(0), version = useRef(0), attempt = useRef<{ key: string; batchId: string; mappingVersion: number; createAmbiguous: boolean } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/organizations/${organizationId}/pipeline`, { signal: controller.signal, cache: "no-store" }).then(r => r.json()).then((meta: PipelineMetadata) => {
      setMetadata(meta); setStageId(meta.stages.find(s => s.active && s.kind === "open")?.id ?? "");
    }).catch(() => { if (!controller.signal.aborted) setError("No pudimos cargar las etapas. Recarga la página."); });
    return () => controller.abort();
  }, [organizationId]);
  useEffect(() => { requestAnimationFrame(() => heading.current?.focus()); }, [step]);
  function lost(answer: Answer) { if (answer.status === 404) { setStep("expired"); setBatch(undefined); return true; } return false; }

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]; event.target.value = ""; if (!file) return;
    const seq = ++fileSeq.current; mappingSeq.current++; attempt.current = null;
    setError(""); setBatch(undefined); setResult(undefined); setStep("uploading");
    let answer: Answer;
    try { answer = await send(base, { method: "POST", body: file, headers: { "content-type": "application/octet-stream", "x-import-filename": encodeURIComponent(file.name) } }); }
    catch { if (seq === fileSeq.current) { setStep("select"); setError("No pudimos enviar el archivo. Inténtalo de nuevo."); } return; }
    const staged = answer.body?.batch as BatchView | undefined;
    if (seq !== fileSeq.current) { if (staged?.id) void send(`${base}/${staged.id}/discard`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } }); return; } // a newer file replaced this one
    if (!answer.ok || !staged) { setStep("select"); setError(messageOf(answer, "No pudimos leer el archivo.")); return; }
    version.current = staged.mappingVersion; setBatch(staged); setMapping(staged.suggested); setStep("mapping");
  }
  function edit(next: Partial<Mapping>) { mappingSeq.current++; attempt.current = null; setMapping(previous => ({ ...previous, ...next })); setResult(undefined); if (step === "validated") setStep("mapping"); }
  async function validate() {
    if (!batch) return; const seq = ++mappingSeq.current, fileAt = fileSeq.current; setError(""); setStep("validating");
    let answer: Answer;
    try { answer = await send(`${base}/${batch.id}/mapping`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ mapping, stageId, assignedUserId: assignee || null, expectedVersion: version.current }) }); }
    catch { if (seq === mappingSeq.current) { setStep("mapping"); setError("No pudimos validar. Inténtalo de nuevo."); } return; }
    if (fileAt !== fileSeq.current) return;
    const next = answer.body?.batch as BatchView | undefined;
    if (next) version.current = Math.max(version.current, next.mappingVersion); // server truth, even for a stale answer
    if (seq !== mappingSeq.current) return; // the mapping changed meanwhile: this summary is not the current one
    if (lost(answer)) return;
    if (!answer.ok || !next) { setStep("mapping"); setError(messageOf(answer, "No pudimos validar el mapeo.")); return; }
    setBatch(next); setStep("validated");
  }
  async function confirm() {
    if (!batch) return;
    if (!attempt.current || attempt.current.batchId !== batch.id || attempt.current.mappingVersion !== version.current || attempt.current.createAmbiguous !== ambiguous)
      attempt.current = { key: crypto.randomUUID(), batchId: batch.id, mappingVersion: version.current, createAmbiguous: ambiguous };
    const current = attempt.current; setError(""); setStep("confirming");
    let answer: Answer | undefined;
    try { answer = await send(`${base}/${current.batchId}/confirm`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idempotencyKey: current.key, mappingVersion: current.mappingVersion, createAmbiguous: current.createAmbiguous }) }); }
    catch { answer = undefined; }
    if (attempt.current !== current) return;
    const summary = answer?.body?.summary as Summary | undefined;
    if (answer?.status === 200 && summary && typeof summary.created === "number") { setResult(summary); setStep("done"); return; }
    if (answer && answer.status >= 400 && answer.status < 500 && typeof answer.body?.code === "string") {
      if (lost(answer)) return;
      attempt.current = null; setStep("validated"); setError(messageOf(answer, "No se pudo confirmar.")); return;
    }
    setStep("uncertain"); // no answer, 5xx or an unreadable body: the import may or may not have been applied
  }
  async function discard() {
    if (!batch) return; fileSeq.current++; mappingSeq.current++; attempt.current = null;
    await send(`${base}/${batch.id}/discard`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => undefined);
    setBatch(undefined); setResult(undefined); setStep("select");
  }
  const busy = step === "uploading" || step === "validating" || step === "confirming";
  const summaryRows = (s: Summary) => [["Se crearán / creados", s.created], ["Duplicados (no se crean)", s.duplicates], ["Filas inválidas", s.invalid], ["Omitidas (vacías o candidatos ambiguos)", s.omitted], ["Candidatos ambiguos", s.ambiguous]] as const;

  return <div className="space-y-6">
    <h2 ref={heading} tabIndex={-1} className="text-xl font-semibold outline-none">{step === "done" ? "Importación completada" : step === "uncertain" ? "No sabemos si la importación se aplicó" : step === "expired" ? "La importación ya no está disponible" : "Elige el archivo"}</h2>
    {error && <Banner tone="danger" title={error} />}
    {metadata?.role === "sales" && <Banner tone="warning" title="Solo owner y admin pueden importar prospectos." />}
    {(step === "select" || step === "uploading" || step === "expired") && <Card className="space-y-3">
      {step === "expired" && <p>Caducó (24 h), se descartó o ya no tienes acceso. Vuelve a subir el archivo.</p>}
      <p className="text-sm text-[var(--text-secondary)]">CSV (UTF-8) o XLSX, hasta 5 MiB, 5 000 filas y 50 columnas. Nada se crea hasta que confirmes. No se admiten macros ni vínculos externos; las fórmulas no se ejecutan.</p>
      <div className="space-y-1 text-sm"><label htmlFor="import-file" className="block">Archivo</label><Input id="import-file" type="file" accept=".csv,.xlsx" className="py-2 file:mr-3 file:rounded-[var(--radius-sm)] file:border-0 file:bg-[var(--surface-raised)] file:px-3 file:py-1.5 file:font-semibold file:text-[var(--text-primary)]" onChange={choose} disabled={busy || metadata?.role === "sales"} /></div>
      {step === "uploading" && <p role="status">Leyendo el archivo…</p>}
    </Card>}
    {batch && step !== "done" && step !== "uncertain" && step !== "expired" && <>
      <Card className="space-y-3">
        <h3 className="font-semibold">Previsualización</h3>
        <p className="text-sm text-[var(--text-secondary)]"><span className="break-all">{batch.fileName}</span> · {batch.rowCount} filas · se muestran las primeras {batch.sample.length}. Caduca {new Date(batch.expiresAt).toLocaleString("es")}.</p>
        <div className="overflow-x-auto" role="region" aria-label="Muestra del archivo" tabIndex={0}><table className="w-full min-w-[560px] text-left text-sm"><caption className="sr-only">Primeras filas del archivo</caption>
          <thead><tr><th scope="col" className="p-2">Fila</th>{batch.headers.map((h, i) => <th key={i} scope="col" className="p-2">{h}</th>)}</tr></thead>
          <tbody>{batch.sample.map(row => <tr key={row.rowNumber} className="border-t border-[var(--border)]"><td className="p-2">{row.rowNumber}</td>{row.cells.map((c, i) => <td key={i} className="max-w-[16rem] truncate p-2" title={c}>{c}</td>)}</tr>)}</tbody>
        </table></div>
      </Card>
      <Card className="space-y-4">
        <h3 className="font-semibold">Mapeo de columnas</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          {fields.map(field => <div key={field.key} className="space-y-1 text-sm"><label htmlFor={`map-${field.key}`} className="block">{field.label}{field.required ? " (obligatorio)" : ""}</label>
            <Select id={`map-${field.key}`} value={mapping[field.key] ?? ""} disabled={busy} onChange={e => edit({ [field.key]: e.target.value === "" ? null : Number(e.target.value) } as Partial<Mapping>)}>
              {!field.required && <option value="">No importar</option>}{batch.headers.map((h, i) => <option key={i} value={i}>{h}</option>)}
            </Select></div>)}
          <div className="space-y-1 text-sm"><label htmlFor="map-stage" className="block">Etapa inicial</label><Select id="map-stage" value={stageId} disabled={busy} onChange={e => { setStageId(e.target.value); edit({}); }}>{metadata?.stages.filter(s => s.active).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></div>
          <div className="space-y-1 text-sm"><label htmlFor="map-assignee" className="block">Responsable</label><Select id="map-assignee" value={assignee} disabled={busy} onChange={e => { setAssignee(e.target.value); edit({}); }}><option value="">Sin asignar</option>{metadata?.members.map(m => <option key={m.userId} value={m.userId}>{m.name}</option>)}</Select></div>
        </div>
        <div className="flex flex-wrap gap-3"><Button variant="primary" onClick={validate} disabled={busy || !stageId}>{step === "validating" ? "Validando…" : "Validar"}</Button><Button onClick={discard} disabled={busy}>Descartar</Button></div>
        {step === "validating" && <p role="status">Validando en el servidor…</p>}
      </Card>
    </>}
    {batch && (step === "validated" || step === "confirming") && batch.summary && <Card className="space-y-4">
      <h3 className="font-semibold">Resultado previsto</h3>
      <dl className="grid gap-2 sm:grid-cols-2">{summaryRows(batch.summary).map(([label, value]) => <div key={label} className="flex justify-between gap-4 border-b border-[var(--border)] py-1"><dt>{label}</dt><dd className="font-semibold">{value}</dd></div>)}</dl>
      {batch.issues.length > 0 && <ul className="max-h-48 list-disc overflow-auto pl-5 text-sm" aria-label="Incidencias">{batch.issues.slice(0, 20).map(issue => <li key={issue.rowNumber}>Fila {issue.rowNumber}: {rowMessages[issue.code]}</li>)}</ul>}
      <a className="text-sm text-[var(--accent)] underline" href={`${base}/${batch.id}/errors`} download>Descargar incidencias (CSV)</a>
      <Checkbox id="create-ambiguous" label="Crear también los candidatos ambiguos (coinciden solo por nombre)" checked={ambiguous} disabled={busy} onChange={e => setAmbiguous(e.target.checked)} />
      <Button variant="primary" onClick={confirm} disabled={busy}>{step === "confirming" ? "Importando…" : "Confirmar importación"}</Button>
      {step === "confirming" && <p role="status">Importando…</p>}
    </Card>}
    {step === "uncertain" && batch && <Card className="space-y-3">
      <Banner tone="warning" title="La respuesta no llegó">Reintenta: se usa la misma confirmación y nunca se duplican prospectos.</Banner>
      <div className="flex flex-wrap gap-3"><Button variant="primary" onClick={confirm}>Reintentar</Button><Link className="self-center text-[var(--accent)] underline" href={`/app/${organizationId}/leads`}>Ver prospectos</Link></div>
    </Card>}
    {step === "done" && result && batch && <Card className="space-y-4">
      <Banner tone="success" title={`Se crearon ${result.created} prospectos.`} />
      <dl className="grid gap-2 sm:grid-cols-2">{summaryRows(result).map(([label, value]) => <div key={label} className="flex justify-between gap-4 border-b border-[var(--border)] py-1"><dt>{label}</dt><dd className="font-semibold">{value}</dd></div>)}</dl>
      <div className="flex flex-wrap gap-4 text-sm"><a className="text-[var(--accent)] underline" href={`${base}/${batch.id}/errors`} download>Descargar incidencias (CSV)</a><Link className="text-[var(--accent)] underline" href={`/app/${organizationId}/leads`}>Ver prospectos</Link><button type="button" className="text-[var(--accent)] underline" onClick={() => { setBatch(undefined); setResult(undefined); setStep("select"); }}>Importar otro archivo</button></div>
    </Card>}
  </div>;
}
