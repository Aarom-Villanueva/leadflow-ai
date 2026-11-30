import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { xlsx } from "../unit/imports/xlsx";
// LF-033 in a real browser against the real server, the real parser and a disposable PostgreSQL (the integration lab database).
const origin = "http://127.0.0.1:4317", headers = { origin }, PASSWORD = "Synthetic-browser-password-033!";
function admin() {
  const text = process.env.IMPORTS_TEST_ADMIN_URL; if (!text) throw Error("Dedicated imports test database required");
  const url = new URL(text); if (!["127.0.0.1", "localhost"].includes(url.hostname) || url.pathname !== "/lf033_imports_test") throw Error("Local imports lab only");
  const pool = new Pool({ connectionString: text, max: 2 }); pool.on("error", () => {}); return pool;
}
async function account(page: Page, label: string) {
  const email = `${label}-${randomUUID().slice(0, 8)}@imports-browser.invalid`;
  expect((await page.request.post("/api/auth/sign-up/email", { headers, data: { name: "Persona " + label, email, password: PASSWORD } })).status()).toBe(200);
  const me = await (await page.request.get("/api/auth/get-session")).json(); return { email, id: me.user.id as string };
}
async function organization(page: Page) {
  const r = await page.request.post("/api/organizations", { headers, data: { name: "Importación navegador", slug: "impb-" + randomUUID().slice(0, 10), timezone: "UTC" } });
  expect(r.status()).toBe(201); return (await r.json()).id as string;
}
const csv = (lines: string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");
const file = (name: string, buffer: Buffer | Uint8Array, mimeType = "text/csv") => ({ name, mimeType, buffer: Buffer.from(buffer) });
const noViolations = async (page: Page) => expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const leadNames = async (page: Page, org: string) => ((await (await page.request.get(`/api/organizations/${org}/leads?limit=50&sort=name`)).json()).leads as { name: string }[]).map(l => l.name);
const SAMPLE = ["Nombre,Correo,Teléfono,Origen", "Ana Uno,ana@example.test,+52 55 1234 5678,referido", "\"=HYPERLINK(\"\"http://x\"\")\",malo,,", "Luis,luis@example.test,,evento", "Luis bis,LUIS@example.test,,", ",,,"];

test("complete flow from Prospectos with keyboard, mobile and accessibility: preview, mapping, validation, sanitized incidents, confirmation and result", async ({ page }) => {
  await account(page, "flujo"); const org = await organization(page);
  await page.goto(`/app/${org}/leads`); await page.getByRole("link", { name: "Importar" }).click(); await expect(page).toHaveURL(new RegExp(`/app/${org}/leads/import$`));
  await expect(page.getByRole("heading", { name: "Importar prospectos" }).last()).toBeVisible(); await noViolations(page);
  await page.getByLabel("Archivo").setInputFiles(file("prospectos.csv", csv(SAMPLE)));
  await expect(page.getByRole("heading", { name: "Previsualización" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Muestra del archivo" })).toContainText('=HYPERLINK("http://x")'); // shown as plain text, never as a link
  expect(await page.locator("table a").count()).toBe(0); await noViolations(page);
  await page.getByRole("button", { name: "Validar" }).focus(); await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Resultado previsto" })).toBeVisible();
  const expected = page.locator("dl").first(); await expect(expected).toContainText("Se crearán / creados2"); await expect(expected).toContainText("Duplicados (no se crean)1"); await expect(expected).toContainText("Filas inválidas1"); await expect(expected).toContainText("Omitidas (vacías o candidatos ambiguos)1");
  expect(await leadNames(page, org)).toEqual([]); // nothing created while previewing or validating
  const download = page.waitForEvent("download"); await page.getByRole("link", { name: "Descargar incidencias (CSV)" }).click();
  const report = readFileSync(await (await download).path(), "utf8");
  expect(report).toContain("\"'=HYPERLINK(\"\"http://x\"\")\""); expect(report).not.toMatch(/(^|,)"=/m);
  await page.setViewportSize({ width: 390, height: 844 }); expect(await overflow(page)).toBe(true); await noViolations(page);
  await page.getByRole("button", { name: "Confirmar importación" }).focus(); await page.keyboard.press("Enter");
  await expect(page.getByText("Se crearon 2 prospectos.")).toBeVisible(); await expect(page.getByRole("heading", { name: "Importación completada" })).toBeFocused();
  await noViolations(page); expect(await overflow(page)).toBe(true);
  expect(await leadNames(page, org)).toEqual(["Ana Uno", "Luis"]);
  await page.getByRole("link", { name: "Ver prospectos" }).click(); await expect(page.getByRole("region", { name: "Lista de prospectos" })).toContainText("Ana Uno");
});

test("XLSX through the browser with the real parser; a workbook with macros is refused with its reason", async ({ page }) => {
  await account(page, "xlsx"); const org = await organization(page); await page.goto(`/app/${org}/leads/import`);
  const type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  await page.getByLabel("Archivo").setInputFiles(file("macros.xlsx", xlsx([["Nombre"], ["Ana"]], { macro: true }), type));
  await expect(page.getByRole("alert").filter({ hasText: "Los libros con macros no se admiten." })).toBeVisible(); await noViolations(page);
  await page.getByLabel("Archivo").setInputFiles(file("libro.xlsx", xlsx([["Nombre", "Correo"], ["Eva", "eva@example.test"], ["Iván", "ivan@example.test"]]), type));
  await page.getByRole("button", { name: "Validar" }).click(); await page.getByRole("button", { name: "Confirmar importación" }).click();
  await expect(page.getByText("Se crearon 2 prospectos.")).toBeVisible(); expect(await leadNames(page, org)).toEqual(["Eva", "Iván"]);
});

test("a lost confirmation answer is uncertain; the retry reuses the same key and the leads are created exactly once", async ({ page }) => {
  await account(page, "perdida"); const org = await organization(page); await page.goto(`/app/${org}/leads/import`);
  await page.getByLabel("Archivo").setInputFiles(file("p.csv", csv(["Nombre,Correo", "Uno,uno@example.test", "Dos,dos@example.test"])));
  await page.getByRole("button", { name: "Validar" }).click(); await expect(page.getByRole("heading", { name: "Resultado previsto" })).toBeVisible();
  const bodies: unknown[] = []; let lost = false;
  await page.route("**/imports/*/confirm", async route => { bodies.push(route.request().postDataJSON()); if (!lost) { lost = true; await route.fetch(); return route.abort("failed"); } return route.continue(); });
  await page.getByRole("button", { name: "Confirmar importación" }).click();
  await expect(page.getByRole("heading", { name: "No sabemos si la importación se aplicó" })).toBeFocused(); await noViolations(page);
  expect(await leadNames(page, org)).toEqual(["Dos", "Uno"]); // the first request was applied although its answer was lost
  await page.getByRole("button", { name: "Reintentar" }).click(); await expect(page.getByText("Se crearon 2 prospectos.")).toBeVisible();
  expect(bodies).toHaveLength(2); expect(bodies[1]).toEqual(bodies[0]); expect(await leadNames(page, org)).toEqual(["Dos", "Uno"]);
});

test("delayed or reordered answers never replace the current file or mapping", async ({ page }) => {
  await account(page, "orden"); const org = await organization(page); await page.goto(`/app/${org}/leads/import`);
  let releaseFirst: (() => void) | undefined; let uploads = 0;
  await page.route("**/organizations/*/imports", async route => {
    if (route.request().method() !== "POST") return route.continue();
    if (++uploads === 1) { const response = await route.fetch(); await new Promise<void>(r => { releaseFirst = r; }); return route.fulfill({ response }); }
    return route.continue();
  });
  await page.getByLabel("Archivo").setInputFiles(file("viejo.csv", csv(["Antiguo", "x"])));
  await expect.poll(() => releaseFirst !== undefined).toBe(true);
  await page.getByLabel("Archivo").setInputFiles(file("nuevo.csv", csv(["Nombre,Correo", "Nuevo,nuevo@example.test"])));
  await expect(page.getByRole("region", { name: "Muestra del archivo" })).toContainText("nuevo@example.test");
  releaseFirst!(); await page.waitForTimeout(500);
  await expect(page.getByText(/nuevo\.csv/)).toBeVisible(); await expect(page.getByRole("region", { name: "Muestra del archivo" })).not.toContainText("Antiguo");
  // While a validation is in flight the mapping cannot change (controls disabled), so its answer always matches the mapping on screen.
  let releaseValidation: (() => void) | undefined;
  await page.route("**/imports/*/mapping", async route => { const response = await route.fetch(); if (!releaseValidation) await new Promise<void>(r => { releaseValidation = r; }); return route.fulfill({ response }); });
  await page.getByRole("button", { name: "Validar" }).click(); await expect.poll(() => releaseValidation !== undefined).toBe(true);
  await expect(page.getByLabel("Correo", { exact: true })).toBeDisabled(); await expect(page.getByLabel("Archivo", { exact: true })).toHaveCount(0);
  releaseValidation!(); await expect(page.getByRole("heading", { name: "Resultado previsto" })).toBeVisible();
  // Changing the mapping afterwards invalidates the summary; validating again uses the server's current mapping version (no 409).
  await page.getByLabel("Correo", { exact: true }).selectOption({ label: "No importar" }); await expect(page.getByRole("heading", { name: "Resultado previsto" })).toHaveCount(0);
  await page.getByLabel("Correo", { exact: true }).selectOption({ label: "Correo" });
  await page.getByRole("button", { name: "Validar" }).click(); await expect(page.getByRole("heading", { name: "Resultado previsto" })).toBeVisible();
  await page.getByRole("button", { name: "Confirmar importación" }).click(); await expect(page.getByText("Se crearon 1 prospectos.")).toBeVisible();
  expect(await leadNames(page, org)).toEqual(["Nuevo"]);
});

test("sales cannot import: no entry in Prospectos and the page explains why", async ({ page, browser }) => {
  const db = admin(); const other = await browser.newContext({ baseURL: origin }), ownerPage = await other.newPage();
  try {
    await account(ownerPage, "dueno"); const org = await organization(ownerPage); const seller = await account(page, "vendedor");
    await db.query("insert into memberships(organization_id,user_id,role) values($1,$2,'sales')", [org, seller.id]);
    await page.goto(`/app/${org}/leads`); await expect(page.getByRole("button", { name: "Nuevo prospecto" })).toBeVisible(); await expect(page.getByRole("link", { name: "Importar" })).toHaveCount(0);
    await page.goto(`/app/${org}/leads/import`); await expect(page.getByText("Solo owner y admin pueden importar prospectos.")).toBeVisible(); await expect(page.getByLabel("Archivo")).toBeDisabled(); await noViolations(page);
  } finally { await other.close(); await db.end(); }
});
