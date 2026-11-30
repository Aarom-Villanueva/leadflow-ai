import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
// LF-034 in a real browser against the real server and a disposable PostgreSQL, with the deterministic simulation configured explicitly
// (LEADFLOW_AI_PROVIDER=simulated). No request reaches Google.
const origin = "http://127.0.0.1:4318", headers = { origin }, PASSWORD = "Synthetic-browser-password-034!";
function admin() {
  const text = process.env.AI_TEST_ADMIN_URL; if (!text) throw Error("Dedicated AI test database required");
  const url = new URL(text); if (!["127.0.0.1", "localhost"].includes(url.hostname) || url.pathname !== "/lf034_ai_test") throw Error("Local AI lab only");
  const pool = new Pool({ connectionString: text, max: 2 }); pool.on("error", () => {}); return pool;
}
async function workspace(page: Page, label: string, names = ["Ana Prueba"]) {
  const email = `${label}-${randomUUID().slice(0, 8)}@ai-browser.invalid`;
  expect((await page.request.post("/api/auth/sign-up/email", { headers, data: { name: "Persona " + label, email, password: PASSWORD } })).status()).toBe(200);
  const org = (await (await page.request.post("/api/organizations", { headers, data: { name: "IA navegador", slug: "aib-" + randomUUID().slice(0, 10), timezone: "UTC" } })).json()).id as string;
  const stageId = (await (await page.request.get(`/api/organizations/${org}/pipeline`)).json()).stages.find((s: { kind: string; active: boolean }) => s.kind === "open" && s.active).id;
  const leads: string[] = [];
  for (const name of names) {
    const lead = (await (await page.request.post(`/api/organizations/${org}/leads`, { headers, data: { name, email: null, phoneE164: null, source: "evento", stageId, assignedUserId: null } })).json()).lead.id as string;
    expect((await page.request.post(`/api/organizations/${org}/interactions`, { headers, data: { kind: "note", body: `Reunión inicial con ${name}.`, occurredAt: new Date().toISOString(), leadId: lead, creationKey: randomUUID() } })).status()).toBe(201);
    leads.push(lead);
  }
  return { org, leads };
}
const noViolations = async (page: Page) => expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
test.beforeAll(async () => { const db = admin(); try { await db.query("delete from ai_requests; delete from ai_usage_days"); } finally { await db.end(); } });

test("three actions from the lead detail with keyboard, mobile and accessibility; simulation labelled; results survive a reload", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const { org, leads } = await workspace(page, "flujo"); await page.goto(`/app/${org}/leads/${leads[0]}`);
  await expect(page.getByRole("heading", { name: "Asistente de IA" })).toBeVisible(); await noViolations(page);
  await page.getByRole("button", { name: "Resumir" }).focus(); await page.keyboard.press("Enter");
  const result = page.getByRole("region", { name: "Resumen" });
  await expect(result).toContainText("Simulación: Ana Prueba"); await expect(page.getByText("Simulación — no generado por IA")).toBeVisible();
  await page.getByRole("button", { name: "Recomendar próximos pasos" }).click(); await expect(page.getByRole("region", { name: "Próximos pasos recomendados" })).toContainText("Programar un seguimiento");
  await page.getByLabel("Indicaciones para el borrador (opcional)").fill("Tono cercano");
  await page.getByRole("button", { name: "Preparar borrador" }).click(); await expect(page.getByRole("region", { name: "Borrador de mensaje" })).toContainText("Asunto: Seguimiento con Ana Prueba");
  await page.getByRole("button", { name: "Copiar borrador" }).click(); await expect(page.getByText("Copiado. Revísalo antes de enviarlo tú.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("Seguimiento con Ana Prueba");
  await expect(page.getByText(/Solicitudes de hoy \(UTC\) en esta instalación: 3 de 20/)).toBeVisible(); await noViolations(page);
  await page.setViewportSize({ width: 390, height: 844 }); expect(await overflow(page)).toBe(true); await noViolations(page);
  await page.reload(); await expect(page.getByRole("heading", { name: "Asistente de IA" })).toBeVisible();
  await page.getByRole("button", { name: "Resumen", exact: true }).click(); await expect(page.getByRole("region", { name: "Resumen" })).toContainText("Simulación: Ana Prueba");
});

test("a lost answer is uncertain, nothing is retried automatically, and checking the state shows the stored result", async ({ page }) => {
  const { org, leads } = await workspace(page, "perdida"); await page.goto(`/app/${org}/leads/${leads[0]}`);
  let posts = 0; await page.route("**/leads/*/ai", async route => { if (route.request().method() !== "POST") return route.continue(); posts++; await route.fetch(); return route.abort("failed"); });
  await page.getByRole("button", { name: "Resumir" }).click();
  await expect(page.getByText("La respuesta no llegó")).toBeVisible(); await noViolations(page);
  await page.waitForTimeout(500); expect(posts).toBe(1);
  await page.getByRole("button", { name: "Consultar estado" }).click();
  await expect(page.getByRole("region", { name: "Resumen" })).toContainText("Simulación: Ana Prueba"); await expect(page.getByText("La respuesta no llegó")).toHaveCount(0);
});

test("a delayed answer never replaces the action on screen or another lead", async ({ page }) => {
  const { org, leads } = await workspace(page, "orden", ["Ana Prueba", "Bruno Dos"]); await page.goto(`/app/${org}/leads/${leads[0]}`);
  let release: (() => void) | undefined;
  await page.route("**/leads/*/ai", async route => { if (route.request().method() !== "POST") return route.continue(); const response = await route.fetch(); await new Promise<void>(r => { release = r; }); return route.fulfill({ response }); });
  await page.getByRole("button", { name: "Resumir" }).click(); await expect.poll(() => release !== undefined).toBe(true);
  await page.getByRole("button", { name: "Borrador de mensaje", exact: true }).click();
  release!(); await expect(page.getByText("Resumen listo: selecciónalo para verlo.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Borrador de mensaje" })).toContainText("Aún no hay borrador de mensaje");
  await page.getByRole("button", { name: "Resumen", exact: true }).click(); await expect(page.getByRole("region", { name: "Resumen" })).toContainText("Ana Prueba");
  // Navigating to another lead while an answer is held: the new lead never shows the old lead's result.
  release = undefined; await page.getByRole("button", { name: "Preparar borrador" }).click(); await expect.poll(() => release !== undefined).toBe(true);
  await page.goto(`/app/${org}/leads/${leads[1]}`); release!();
  await expect(page.getByRole("heading", { name: "Asistente de IA" })).toBeVisible(); await page.waitForTimeout(500);
  await page.getByRole("button", { name: "Borrador de mensaje", exact: true }).click(); await expect(page.getByRole("region", { name: "Borrador de mensaje" })).not.toContainText("Ana Prueba");
});

test("the installation's daily limit is explained without consuming anything", async ({ page }) => {
  const { org, leads } = await workspace(page, "limite"); const db = admin();
  try {
    await db.query("insert into ai_usage_days(day,used) values((clock_timestamp() at time zone 'UTC')::date,20) on conflict(day) do update set used=20");
    await page.goto(`/app/${org}/leads/${leads[0]}`); await page.getByRole("button", { name: "Resumir" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "límite diario" })).toBeVisible(); await expect(page.getByText(/20 de 20/)).toBeVisible(); await noViolations(page);
    expect((await db.query("select count(*)::int n from ai_requests r join leads l on l.id=r.lead_id where l.organization_id=$1", [org])).rows[0].n).toBe(0);
  } finally { await db.query("delete from ai_usage_days"); await db.end(); }
});

// Contract v1.1: readings and mutations are sequenced; an answer started earlier never replaces a newer state (Codex on 6e3dd25c).
async function holdGets(page: Page, which: (n: number) => boolean) {
  let n = 0; const held: (() => void)[] = [];
  await page.route("**/leads/*/ai", async route => {
    if (route.request().method() !== "GET") return route.continue();
    if (!which(++n)) return route.continue();
    const response = await route.fetch(); // real answer, captured now, delivered later
    await new Promise<void>(r => held.push(r)); return route.fulfill({ response });
  });
  return { held, count: () => n };
}
test("a held initial reading (empty, older counter) never erases a newer result or counter, also across a UTC day change", async ({ page }) => {
  const { org, leads } = await workspace(page, "inicial"); const db = admin();
  try {
    await db.query("insert into ai_usage_days(day,used) values((clock_timestamp() at time zone 'UTC')::date,5) on conflict(day) do update set used=5");
    const gets = await holdGets(page, n => n === 1);
    await page.goto(`/app/${org}/leads/${leads[0]}`); await expect.poll(() => gets.held.length).toBe(1);
    await db.query("delete from ai_usage_days"); // the UTC day changed: the counter starts again
    await page.getByRole("button", { name: "Resumir" }).click();
    await expect(page.getByRole("region", { name: "Resumen" })).toContainText("Simulación: Ana Prueba"); await expect(page.getByText(/: 1 de 20/)).toBeVisible();
    gets.held[0](); await page.waitForTimeout(700);
    await expect(page.getByRole("region", { name: "Resumen" })).toContainText("Simulación: Ana Prueba"); await expect(page.getByText(/: 1 de 20/)).toBeVisible(); await expect(page.getByText(/: 5 de 20/)).toHaveCount(0);
  } finally { await db.query("delete from ai_usage_days"); await db.end(); }
});
test("reordered refreshes: the refresh after the first request arriving last never replaces the state after the second", async ({ page }) => {
  const { org, leads } = await workspace(page, "reorden"); const gets = await holdGets(page, n => n === 2);
  await page.goto(`/app/${org}/leads/${leads[0]}`); await expect(page.getByText(/: 0 de 20/)).toBeVisible();
  await page.getByRole("button", { name: "Resumir" }).click(); await expect.poll(() => gets.held.length).toBe(1); // refresh #2 held (counter 1)
  await page.getByRole("button", { name: "Preparar borrador" }).click(); await expect(page.getByText(/: 2 de 20/)).toBeVisible(); // refresh #3 delivered
  gets.held[0](); await page.waitForTimeout(700);
  await expect(page.getByText(/: 2 de 20/)).toBeVisible(); await expect(page.getByRole("region", { name: "Borrador de mensaje" })).toContainText("Seguimiento con Ana Prueba");
  await page.getByRole("button", { name: "Resumen", exact: true }).click(); await expect(page.getByRole("region", { name: "Resumen" })).toContainText("Simulación: Ana Prueba");
});
