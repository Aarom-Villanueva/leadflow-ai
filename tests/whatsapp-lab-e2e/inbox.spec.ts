import { createHmac, randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { Pool } from "pg";
const origin = "http://127.0.0.1:4319";
let name: string;
test.beforeEach(async ({ page, context, request }) => {
  await context.addCookies(JSON.parse(process.env.WHATSAPP_LAB_TEST_COOKIES!));
  name = "Contacto sintético " + randomUUID().slice(0, 8);
  const bsuid = "PE." + randomUUID().replaceAll("-", ""), body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "370001", changes: [{ field: "messages", value: { metadata: { phone_number_id: "370002" }, contacts: [{ user_id: bsuid, profile: { name } }], messages: [{ id: "wamid." + randomUUID(), type: "text", timestamp: String(Math.floor(Date.now() / 1000)), text: { body: "Necesito información" } }] } }] }] });
  expect((await request.post(origin + "/api/channels/whatsapp/webhook", { headers: { "Content-Type": "application/json", "X-Hub-Signature-256": "sha256=" + createHmac("sha256", process.env.WHATSAPP_LAB_TEST_WEBHOOK_SECRET!).update(body).digest("hex") }, data: body })).status()).toBe(200);
  await page.goto(`/app/${process.env.WHATSAPP_LAB_TEST_ORG}/conversations`);
  await page.getByRole("button", { name: new RegExp(name) }).click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
});
async function compose(page: Page, text: string) { await page.getByLabel(/^Respuesta manual para/).fill(text); await page.getByRole("button", { name: "Revisar respuesta", exact: true }).click(); }
test("manual preview, accepted is distinct from delivery; reload preserves exactly one message", async ({ page }) => {
  await compose(page, "Coordinemos una reunión sintética.");
  await expect(page.getByRole("region", { name: "Vista previa de la respuesta" })).toBeVisible();
  await page.getByRole("button", { name: "Confirmar envío simulado" }).click();
  await expect(page.getByText("Aceptado por el simulador", { exact: false })).toBeVisible();
  await expect(page.getByText("Coordinemos una reunión sintética.", { exact: true })).toHaveCount(1);
  await page.reload(); await page.getByRole("button", { name: new RegExp(name) }).click();
  await expect(page.getByText("Coordinemos una reunión sintética.", { exact: true })).toHaveCount(1);
});
test("C17 old retained GET cannot overwrite a confirmed newer send", async ({ page }) => {
  let release!: () => void, held!: () => void; const gate = new Promise<void>(r => { release = r; }), begun = new Promise<void>(r => { held = r; }); let once = true;
  await page.route("**/conversations/*/messages", async route => { if (route.request().method() === "GET" && once) { once = false; const response = await route.fetch(); held(); await gate; await route.fulfill({ response }); } else await route.continue(); });
  await page.getByRole("button", { name: "Consultar estado", exact: true }).click(); await begun;
  await compose(page, "Respuesta más reciente"); await page.getByRole("button", { name: "Confirmar envío simulado" }).click();
  await expect(page.getByRole("list", { name: "Mensajes" }).getByText("Respuesta más reciente", { exact: true })).toBeVisible(); release();
  await expect(page.getByRole("list", { name: "Mensajes" }).getByText("Respuesta más reciente", { exact: true })).toHaveCount(1);
});
test("lost HTTP response is uncertain; retry uses same key and never duplicates", async ({ page }) => {
  let key: string | undefined; let once = true;
  await page.route("**/conversations/*/messages", async route => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON(); if (key) expect(body.idempotencyKey).toBe(key); key = body.idempotencyKey;
    if (once) { once = false; await route.fetch(); await route.abort("failed"); } else await route.continue();
  });
  await compose(page, "Respuesta con confirmación perdida"); await page.getByRole("button", { name: "Confirmar envío simulado" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Resultado sin confirmar" })).toContainText("Resultado sin confirmar");
  await page.getByRole("button", { name: "Consultar el mismo intento" }).click();
  await expect(page.getByText("Respuesta con confirmación perdida", { exact: true })).toHaveCount(1);
});
test("C18 mobile, keyboard, inert hostile text and automated accessibility", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const textbox = page.getByLabel(/^Respuesta manual para/); await textbox.fill("<script>alert('sintético')</script>");
  await page.getByRole("button", { name: "Revisar respuesta", exact: true }).focus(); await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Vista previa de la respuesta" })).toContainText("<script>");
  await expect(page.getByRole("heading", { name: "Revisa la respuesta" })).toBeFocused();
  await page.getByRole("button", { name: "Volver a editar" }).click(); await expect(textbox).toHaveValue("<script>alert('sintético')</script>");
  await expect(textbox).toBeFocused();
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze(); expect(results.violations).toEqual([]);
});
test("malformed successful response preserves the attempt key and draft until a valid replay", async ({ page }) => {
  let key: string | undefined, first = true;
  await page.route("**/conversations/*/messages", async route => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON(); if (key) expect(body.idempotencyKey).toBe(key); key = body.idempotencyKey;
    if (first) { first = false; await route.fetch(); return route.fulfill({ status: 200, json: { message: {}, attempt: {} } }); } await route.continue();
  });
  await compose(page, "Conservar la clave pese a un 200 ilegible"); await page.getByRole("button", { name: "Confirmar envío simulado" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Respuesta sin confirmar" })).toBeVisible();
  await expect(page.getByLabel(/^Respuesta manual para/)).toHaveValue("Conservar la clave pese a un 200 ilegible");
  await page.getByRole("button", { name: "Consultar el mismo intento" }).click();
  await expect(page.getByRole("list", { name: "Mensajes" }).getByText("Conservar la clave pese a un 200 ilegible", { exact: true })).toHaveCount(1);
  await expect(page.getByLabel(/^Respuesta manual para/)).toHaveValue("");
});
test("C01 anonymous access rejected, cross-organization identity cannot read conversation", async ({ page, browser }) => {
  const other = await browser.newContext(); const response = await other.request.get(origin + `/api/organizations/${process.env.WHATSAPP_LAB_TEST_ORG}/conversations`); expect(response.status()).toBe(401); await other.close();
  const response2 = await page.request.get(`/api/organizations/${randomUUID()}/conversations`); expect(response2.status()).toBe(404);
});
test("C07 simulated status arrives through signed webhook and updates the stored message", async ({ page, request }) => {
  await compose(page, "Mensaje para estado verificado"); await page.getByRole("button", { name: "Confirmar envío simulado" }).click();
  await expect(page.getByRole("list", { name: "Mensajes" }).getByText("Mensaje para estado verificado", { exact: true })).toBeVisible();
  const db = new Pool({ connectionString: process.env.WHATSAPP_LAB_TEST_OWNER_URL });
  let row: { id: string; wamid: string };
  try { row = (await db.query("select id,wamid from wa_lab_outbound_attempts where text_body=$1", ["Mensaje para estado verificado"])).rows[0]; } finally { await db.end(); }
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "370001", changes: [{ field: "messages", value: { statuses: [{ id: row.wamid, status: "delivered", timestamp: String(Math.floor(Date.now() / 1000)), biz_opaque_callback_data: row.id }] } }] }] });
  expect((await request.post(origin + "/api/channels/whatsapp/webhook", { headers: { "Content-Type": "application/json", "X-Hub-Signature-256": "sha256=" + createHmac("sha256", process.env.WHATSAPP_LAB_TEST_WEBHOOK_SECRET!).update(body).digest("hex") }, data: body })).status()).toBe(200);
  await page.getByRole("button", { name: "Consultar estado", exact: true }).click(); await expect(page.getByText("Entregado (simulado)", { exact: false })).toBeVisible();
});
