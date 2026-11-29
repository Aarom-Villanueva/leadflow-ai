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
  // The limiter counts per fixed minute (database clock, same machine): the four requests start with at least 20 s left in the window.
  const left = 60000 - (Date.now() % 60000); if (left < 20000) await page.waitForTimeout(left + 100);
  const unknown = `nadie-${randomUUID().slice(0, 8)}@recovery-browser.invalid`; await askFor(page, unknown); await askFor(page, unknown); await askFor(page, unknown);
  await page.goto("/forgot-password"); await page.getByLabel("Correo").fill(unknown); await page.getByRole("button", { name: "Enviar enlace" }).click(); await expect(page.getByText("Demasiados intentos. Espera un minuto.")).toBeVisible(); await noViolations(page);
});
// Contract v2 (Codex review): only HTTP 200 with a valid {status:true} confirms; the attempt stays bound to its own link across fragment changes.
const fill = async (page: Page, password: string) => { await page.getByLabel(/^Contraseña nueva/).fill(password); await page.getByLabel("Repite la contraseña nueva").fill(password); await page.getByRole("button", { name: "Cambiar contraseña" }).click(); };
const uncertain = (page: Page) => expect(page.getByText("No sabemos si la contraseña cambió")).toBeVisible();
test("a 200 with an unreadable, empty or incompatible body is uncertain and the retry resolves the same attempt", async ({ page }) => {
  const email = await account(page, "cuerpo"); await askFor(page, email);
  const fakes = ["{no es json", "", '{"status":false}', '{"ok":true}', "[]"], bodies: unknown[] = [];
  await page.route("**/api/auth/reset-password", async route => { bodies.push(route.request().postDataJSON()); const fake = fakes.shift(); return fake === undefined ? route.continue() : route.fulfill({ status: 200, contentType: "application/json", body: fake }); });
  await page.goto(resetLink(email)); await fill(page, NEW);
  for (let i = 0; i < 5; i++) { await uncertain(page); await expect(page.getByRole("button", { name: "Reintentar" })).toBeEnabled(); await page.getByRole("button", { name: "Reintentar" }).click(); }
  await expect(page.getByText("Contraseña cambiada", { exact: true })).toBeVisible(); expect(bodies).toHaveLength(6); for (const b of bodies) expect(b).toEqual(bodies[0]);
  expect((await page.request.post("/api/auth/sign-in/email", { headers, data: { email, password: NEW } })).status()).toBe(200);
});
test("a fragment change during an in-flight or uncertain attempt keeps and resolves the original link; discarding is explicit", async ({ page }) => {
  const email = await account(page, "fragmento"); await askFor(page, email); const original = resetLink(email); await askFor(page, email); const other = resetLink(email);
  const token = (link: string) => new URL(link).hash.slice("#token=".length), sent: string[] = []; let hold: (() => void) | undefined, mode: "hold" | "drop" | "pass" = "hold";
  await page.route("**/api/auth/reset-password", async route => { sent.push((route.request().postDataJSON() as { token: string }).token);
    if (mode === "hold") { mode = "pass"; await new Promise<void>(r => { hold = r; }); return route.abort("failed"); }
    if (mode === "drop") { mode = "pass"; return route.abort("failed"); } return route.continue(); });
  await page.goto(original); await fill(page, NEW); await expect.poll(() => hold !== undefined).toBe(true);
  await page.evaluate(h => { location.hash = h; }, new URL(other).hash); await expect(page.getByText(/Abriste otro enlace de recuperación/)).toBeVisible();
  hold!(); await uncertain(page); await expect(page.getByText(/Abriste otro enlace de recuperación/)).toBeVisible();
  await page.evaluate(h => { location.hash = h + "&otra=1"; }, new URL(other).hash); await uncertain(page); await noViolations(page);
  await page.getByRole("button", { name: "Reintentar" }).click(); await expect(page.getByText("Contraseña cambiada", { exact: true })).toBeVisible();
  expect(sent).toEqual([token(original), token(original)]); expect((await page.request.post("/api/auth/sign-in/email", { headers, data: { email, password: NEW } })).status()).toBe(200);
  // Explicit discard: a lost attempt that never reached the server, then the newer link is chosen on purpose.
  const email2 = await account(page, "descarta"); await askFor(page, email2); const first = resetLink(email2); await askFor(page, email2); const second = resetLink(email2); sent.length = 0; mode = "drop";
  await page.goto(first); await fill(page, NEW); await uncertain(page);
  await page.evaluate(h => { location.hash = h; }, new URL(second).hash); await uncertain(page);
  await page.getByRole("button", { name: "Descartar el intento y usar el enlace nuevo" }).click(); await fill(page, NEW);
  await expect(page.getByText("Contraseña cambiada", { exact: true })).toBeVisible(); expect(sent).toEqual([token(first), token(second)]);
});
