import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
const origin = "http://127.0.0.1:4316", headers = { origin }, PASSWORD = "Synthetic-browser-password-032!", NEW = "Nueva-contrasena-navegador-032!";
const outbox = () => process.env.LOCAL_MAIL_OUTBOX_DIR!;
const resetLink = (to: string) => { const files = readdirSync(outbox()).filter(f => f.endsWith(".json")).map(f => ({ f, at: statSync(join(outbox(), f)).mtimeMs })).sort((a, b) => a.at - b.at); const mails = files.map(({ f }) => JSON.parse(readFileSync(join(outbox(), f), "utf8")) as { to: string; kind: string; text: string }).filter(m => m.to === to && m.kind === "password-reset"); return /(http:\/\/[^\s]+)/.exec(mails.at(-1)!.text)![1]; };
async function account(page: Page, label: string) { const email = `${label}-${randomUUID().slice(0, 8)}@recovery-browser.invalid`; const r = await page.request.post("/api/auth/sign-up/email", { headers, data: { name: "Persona " + label, email, password: PASSWORD } }); expect(r.status()).toBe(200); return email; }
const noViolations = async (page: Page) => expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
async function askFor(page: Page, email: string) { await page.goto("/forgot-password"); await page.getByLabel("Correo").fill(email); await page.getByRole("button", { name: "Enviar enlace" }).click(); await expect(page.getByText(/Si existe una cuenta con esa dirección/)).toBeVisible(); }

test("complete recovery with keyboard, mobile and accessibility: old sessions lose access, the old password fails and the new one signs in", async ({ page, browser }) => {
  const other = await browser.newContext({ baseURL: origin }), old = await other.newPage(), email = await account(old, "recupera");
  try {
    expect((await (await old.request.get("/api/auth/get-session")).json())?.user?.email).toBe(email);
    await page.goto("/login"); await page.getByRole("link", { name: "¿Olvidaste tu contraseña?" }).click(); await expect(page).toHaveURL(/\/forgot-password$/); await noViolations(page);
    await page.getByLabel("Correo").fill(email); await page.keyboard.press("Enter"); await expect(page.getByText(/Si existe una cuenta con esa dirección/)).toBeVisible(); await noViolations(page);
    await page.setViewportSize({ width: 390, height: 844 }); await page.goto(resetLink(email)); await expect(page.getByRole("heading", { name: "Elige una contraseña nueva" })).toBeVisible(); await noViolations(page); expect(await overflow(page)).toBe(true);
    await page.getByLabel(/^Contraseña nueva/).fill(NEW); await page.getByLabel("Repite la contraseña nueva").fill(NEW + "x"); await page.getByRole("button", { name: "Cambiar contraseña" }).click();
    await expect(page.getByText("Las contraseñas no coinciden.")).toBeVisible(); await noViolations(page);
    await page.getByLabel("Repite la contraseña nueva").fill(NEW); await page.getByLabel("Repite la contraseña nueva").press("Enter");
    await expect(page.getByText("Contraseña cambiada", { exact: true })).toBeVisible(); await expect(page.getByRole("heading", { name: "Elige una contraseña nueva" })).toBeFocused(); await noViolations(page); expect(await overflow(page)).toBe(true);
    expect(await (await old.request.get("/api/auth/get-session")).json()).toBeNull(); await old.goto("/organizations"); await expect(old).toHaveURL(/\/login$/);
    await page.getByRole("link", { name: "Iniciar sesión" }).click(); await page.getByLabel("Correo").fill(email); await page.getByLabel("Contraseña").fill(PASSWORD); await page.getByRole("button", { name: "Iniciar sesión" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /./ }).first()).toBeVisible(); await expect(page).toHaveURL(/\/login$/);
    await page.getByLabel("Contraseña").fill(NEW); await page.getByRole("button", { name: "Iniciar sesión" }).click(); await expect(page).toHaveURL(/\/organizations$/);
  } finally { await other.close(); }
});
test("double click sends once; a lost response stays uncertain and a retry rejected as invalid never claims the password did not change", async ({ page }) => {
  const email = await account(page, "perdida"); await askFor(page, email);
  const bodies: unknown[] = []; let lost = false;
  await page.route("**/api/auth/reset-password", async route => { bodies.push(route.request().postDataJSON()); if (!lost) { lost = true; await route.fetch(); return route.abort("failed"); } return route.continue(); });
  await page.goto(resetLink(email)); await page.getByLabel(/^Contraseña nueva/).fill(NEW); await page.getByLabel("Repite la contraseña nueva").fill(NEW);
  await page.getByRole("button", { name: "Cambiar contraseña" }).dblclick();
  await expect(page.getByText("No sabemos si la contraseña cambió")).toBeVisible(); expect(bodies).toHaveLength(1); await noViolations(page);
  await page.getByRole("button", { name: "Reintentar" }).click(); await expect(page.getByText(/quizá porque tu primer envío sí cambió la contraseña/)).toBeVisible();
  await expect(page.getByText("No sabemos si la contraseña cambió")).toBeVisible(); await expect(page.getByRole("link", { name: "Pedir otro enlace" })).toHaveCount(0); await expect(page.getByRole("button", { name: "Cambiar contraseña" })).toHaveCount(0); expect(bodies).toHaveLength(2); expect(bodies[1]).toEqual(bodies[0]);
  expect((await page.request.post("/api/auth/sign-in/email", { headers, data: { email, password: NEW } })).status()).toBe(200);
});
test("invalid or incomplete links, the generic answer for unknown addresses and the request limit", async ({ page }) => {
  await page.goto("/reset-password"); await expect(page.getByText("Falta el enlace de recuperación")).toBeVisible();
  await page.goto("/reset-password#token=" + "A".repeat(24)); await page.getByLabel(/^Contraseña nueva/).fill(NEW); await page.getByLabel("Repite la contraseña nueva").fill(NEW); await page.getByRole("button", { name: "Cambiar contraseña" }).click();
  await expect(page.getByText(/no es válido/)).toBeVisible(); await expect(page.getByRole("link", { name: "Pedir otro enlace" })).toBeVisible(); await noViolations(page);
  const unknown = `nadie-${randomUUID().slice(0, 8)}@recovery-browser.invalid`; await askFor(page, unknown); await askFor(page, unknown); await askFor(page, unknown);
  await page.goto("/forgot-password"); await page.getByLabel("Correo").fill(unknown); await page.getByRole("button", { name: "Enviar enlace" }).click(); await expect(page.getByText("Demasiados intentos. Espera un minuto.")).toBeVisible(); await noViolations(page);
});
