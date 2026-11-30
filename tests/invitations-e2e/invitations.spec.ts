import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "pg";
const origin = "http://127.0.0.1:4315", headers = { origin }, PASSWORD = "Synthetic-browser-password-031!";
type Mail = { to: string; kind: string; text: string };
const outbox = () => process.env.LOCAL_MAIL_OUTBOX_DIR!;
const mails = (to: string, kind: string) => readdirSync(outbox()).filter(f => f.endsWith(".json")).map(f => ({ f, at: statSync(join(outbox(), f)).mtimeMs })).sort((a, b) => a.at - b.at || (a.f < b.f ? -1 : 1)).map(({ f }) => JSON.parse(readFileSync(join(outbox(), f), "utf8")) as Mail).filter(m => m.to === to && m.kind === kind);
const link = (to: string, kind: string) => /(http:\/\/[^\s]+)/.exec(mails(to, kind).at(-1)!.text)![1];
function lab() { const text = process.env.INVITATIONS_TEST_ADMIN_URL; if (!text) throw Error("Dedicated invitations test database required"); const u = new URL(text); if (!["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) || u.search || u.pathname !== "/lf031_invitations_test") throw Error("Unsafe test database"); return new Pool({ connectionString: text }); }
async function account(page: Page | BrowserContext, label: string) { const suffix = randomUUID().slice(0, 8), email = `${label}-${suffix}@invitations-browser.invalid`.toLowerCase(); const r = await page.request.post("/api/auth/sign-up/email", { headers, data: { name: `${label} ${suffix}`, email, password: PASSWORD } }); expect(r.status()).toBe(200); return { email, id: (await r.json()).user.id as string, name: `${label} ${suffix}` }; }
async function organization(page: Page) { const r = await page.request.post("/api/organizations", { headers, data: { name: "Equipo invitaciones", slug: "inv-ui-" + randomUUID().slice(0, 8), timezone: "UTC" } }); expect(r.status()).toBe(201); return (await r.json()).id as string; }
async function guest(browser: Browser, label: string) { const context = await browser.newContext({ baseURL: origin }), page = await context.newPage(), who = await account(page, label); return { context, page, ...who }; }
const confirm = async (page: Page) => { await expect(page.getByRole("dialog")).toBeVisible(); await page.getByRole("dialog").getByRole("button", { name: "Confirmar cambio", exact: true }).click(); };
const confirmed = async (page: Page) => expect(page.getByText(/cambio confirmado\./)).toBeVisible();
async function inviteByUi(page: Page, email: string, role = "sales") { await page.getByLabel("Correo de la persona invitada").fill(email); await page.getByRole("combobox", { name: "Rol de la invitación" }).selectOption(role); await page.getByRole("button", { name: "Enviar invitación" }).click(); await confirm(page); await confirmed(page); }
async function openAdmin(page: Page, org: string) { await page.goto(`/app/${org}/administration`); await expect(page.getByRole("heading", { name: "Invitaciones" })).toBeVisible(); await expect(page.getByLabel("Nombre", { exact: true })).toBeVisible(); }
const noViolations = async (page: Page) => expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test("full flow with real accounts: invite, verify through Better Auth, accept, with keyboard, mobile and accessibility", async ({ page, browser }) => {
  const owner = await account(page, "Propietario"), org = await organization(page), r = await guest(browser, "Invitada"); const db = lab();
  try {
    await openAdmin(page, org); await expect(page.getByText("Aún no hay invitaciones.")).toBeVisible(); await noViolations(page);
    // Keyboard: type the address, tab to the role, submit with Enter, close with Escape (focus returns), then confirm.
    await page.getByLabel("Correo de la persona invitada").fill(r.email); await page.keyboard.press("Tab"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("Tab"); await expect(page.getByRole("button", { name: "Enviar invitación" })).toBeFocused();
    await page.keyboard.press("Enter"); await expect(page.getByRole("dialog")).toContainText("No crea acceso hasta que la persona la acepte"); await page.keyboard.press("Escape"); await expect(page.getByRole("dialog")).toBeHidden(); await expect(page.getByRole("button", { name: "Enviar invitación" })).toBeFocused();
    await page.keyboard.press("Enter"); await confirm(page); await confirmed(page);
    const item = page.getByRole("listitem", { name: `Invitación ${r.email}`, exact: true }); await expect(item).toContainText("Administrador · Pendiente"); await expect(page.getByLabel("Correo de la persona invitada")).toHaveValue("");
    expect((await db.query("select count(*)::int n from memberships where organization_id=$1 and user_id=$2", [org, r.id])).rows[0].n).toBe(0);
    const acceptLink = link(r.email, "invitation"), token = acceptLink.split("#token=")[1]; expect(acceptLink).toContain("/invitations/accept#token=");
    expect((await db.query("select count(*)::int n from organization_invitations t where to_jsonb(t)::text like '%'||$1||'%'", [token])).rows[0].n).toBe(0);
    // Recipient: unverified address -> real Better Auth verification flow -> explicit acceptance.
    await r.page.setViewportSize({ width: 390, height: 844 }); await r.page.goto(acceptLink);
    await expect(r.page.getByRole("heading", { name: "Invitación a una organización" })).toBeVisible(); await expect(r.page.getByText("Tu correo aún no está verificado")).toBeVisible(); await expect(r.page.getByRole("button", { name: "Aceptar invitación" })).toHaveCount(0);
    expect(await overflow(r.page)).toBe(true); await noViolations(r.page);
    await r.page.getByRole("button", { name: "Enviar correo de verificación" }).click(); await expect(r.page.getByText("Enviamos el correo de verificación")).toBeVisible();
    await r.page.goto(link(r.email, "verification")); await expect(r.page.getByRole("button", { name: "Verificar mi correo" })).toBeVisible(); await noViolations(r.page);
    expect((await db.query('select "emailVerified" v from "user" where id=$1', [r.id])).rows[0].v).toBe(false);
    await r.page.getByRole("button", { name: "Verificar mi correo" }).click(); await expect(r.page.getByText("Correo verificado", { exact: true })).toBeVisible();
    expect((await db.query('select "emailVerified" v from "user" where id=$1', [r.id])).rows[0].v).toBe(true);
    await r.page.goto(acceptLink); await expect(r.page.getByText("Equipo invitaciones")).toBeVisible(); await noViolations(r.page);
    await r.page.getByRole("button", { name: "Aceptar invitación" }).focus(); await r.page.keyboard.press("Enter"); await expect(r.page.getByText("Invitación aceptada", { exact: true })).toBeVisible(); await noViolations(r.page); expect(await overflow(r.page)).toBe(true);
    await r.page.getByRole("link", { name: "Ir a la organización" }).click(); await expect(r.page).toHaveURL(new RegExp(`/app/${org}`));
    expect((await db.query("select role,revoked_at from memberships where organization_id=$1 and user_id=$2", [org, r.id])).rows).toEqual([{ role: "admin", revoked_at: null }]);
    await page.getByRole("button", { name: "Recargar datos" }).click(); await expect(item).toContainText("Administrador · Aceptada"); await expect(item.getByRole("button")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Auditoría de la organización" })).toContainText("Invitación aceptada"); await expect(page.getByRole("region", { name: "Auditoría de la organización" })).toContainText("Invitación enviada");
    await page.setViewportSize({ width: 390, height: 844 }); expect(await overflow(page)).toBe(true); await noViolations(page);
    expect(owner.id).not.toBe(r.id);
  } finally { await db.end(); await r.context.close(); }
});
test("wrong account, signed-out visitor, bad link, revocation and organization isolation", async ({ page, browser }) => {
  const owner = await account(page, "Propietario"), org = await organization(page), a = await guest(browser, "Destinataria"), b = await guest(browser, "Otra");
  const out = await browser.newContext({ baseURL: origin }), anon = await out.newPage(), other = await browser.newContext({ baseURL: origin }), otherPage = await other.newPage(); await account(otherPage, "PropietarioB"); const orgB = await organization(otherPage);
  try {
    await openAdmin(page, org); await inviteByUi(page, a.email); const url = link(a.email, "invitation");
    await b.page.goto(url); await expect(b.page.getByText("Esta invitación es para otra dirección de correo.").first()).toBeVisible(); await expect(b.page.getByRole("button", { name: "Aceptar invitación" })).toHaveCount(0); await noViolations(b.page);
    await anon.goto(url); await expect(anon.getByText("Inicia sesión para continuar")).toBeVisible(); await expect(anon.getByRole("link", { name: "Ir a iniciar sesión" })).toBeVisible();
    await a.page.goto("/invitations/accept#token=" + "A".repeat(43)); await expect(a.page.getByText("Este enlace no es válido.")).toBeVisible(); await a.page.goto("/invitations/accept"); await expect(a.page.getByText("Falta el enlace de la invitación")).toBeVisible();
    // Organization B cannot see or touch organization A's invitations.
    await openAdmin(otherPage, orgB); await expect(otherPage.getByText("Aún no hay invitaciones.")).toBeVisible(); await expect(otherPage.getByText(a.email)).toHaveCount(0);
    expect((await otherPage.request.get(`/api/organizations/${org}/invitations`)).status()).toBe(404);
    // Revocation from the screen: the link stops working.
    const item = page.getByRole("listitem", { name: `Invitación ${a.email}`, exact: true }); await item.getByRole("button", { name: "Revocar invitación" }).click(); await expect(page.getByRole("dialog")).toContainText("dejará de poder aceptarse"); await confirm(page); await confirmed(page); await expect(item).toContainText("Revocada"); await expect(item.getByRole("button")).toHaveCount(0);
    await a.page.goto(url); await expect(a.page.getByText("Esta invitación fue revocada.")).toBeVisible();
    expect((await a.page.request.post("/api/invitations/accept", { headers, data: { requestId: randomUUID(), token: url.split("#token=")[1] } })).status()).toBe(409);
    expect(owner.email).toBeTruthy();
  } finally { await a.context.close(); await b.context.close(); await out.close(); await other.close(); }
});
test("a lost acceptance response is uncertain, retried with the same key and applied once", async ({ page, browser }) => {
  await account(page, "Propietario"); const org = await organization(page), r = await guest(browser, "Perdida"); const db = lab();
  try {
    await openAdmin(page, org); await inviteByUi(page, r.email); const url = link(r.email, "invitation");
    await r.page.goto(url); await r.page.getByRole("button", { name: "Enviar correo de verificación" }).click(); await expect(r.page.getByText("Enviamos el correo de verificación")).toBeVisible();
    await r.page.goto(link(r.email, "verification")); await r.page.getByRole("button", { name: "Verificar mi correo" }).click(); await expect(r.page.getByText("Correo verificado", { exact: true })).toBeVisible();
    const bodies: { requestId: string }[] = []; let lost = false;
    await r.page.route("**/api/invitations/accept", async route => { bodies.push(route.request().postDataJSON()); if (!lost) { lost = true; await route.fetch(); return route.abort("failed"); } return route.continue(); });
    await r.page.goto(url); await r.page.getByRole("button", { name: "Aceptar invitación" }).dblclick();
    await expect(r.page.getByText("No sabemos si la invitación se aceptó")).toBeVisible(); await noViolations(r.page);
    expect((await db.query("select count(*)::int n from memberships where organization_id=$1 and user_id=$2", [org, r.id])).rows[0].n).toBe(1);
    await expect(r.page.getByRole("button", { name: "Aceptar invitación" })).toHaveCount(0); await r.page.getByRole("button", { name: "Reintentar aceptación" }).click();
    await expect(r.page.getByText("Invitación aceptada", { exact: true })).toBeVisible(); expect(bodies).toHaveLength(2); expect(bodies[1]).toEqual(bodies[0]);
    expect((await db.query("select count(*)::int n from memberships where organization_id=$1 and user_id=$2", [org, r.id])).rows[0].n).toBe(1);
    expect((await db.query("select count(*)::int n from organization_audit where organization_id=$1 and action='invitation.accepted'", [org])).rows[0].n).toBe(1);
  } finally { await r.page.unrouteAll({ behavior: "ignoreErrors" }); await db.end(); await r.context.close(); }
});
test("a lost invitation response keeps the attempt, blocks new changes and the retry with the same key sends once", async ({ page }) => {
  await account(page, "Propietario"); const org = await organization(page), email = `perdida-${randomUUID().slice(0, 8)}@invitations-browser.invalid`, bodies: { requestId: string; email: string }[] = []; const db = lab(); let lost = false;
  try {
    await page.route("**/invitations", async route => { if (route.request().method() !== "POST") return route.continue(); bodies.push(route.request().postDataJSON()); if (!lost) { lost = true; await route.fetch(); return route.abort("failed"); } return route.continue(); });
    await openAdmin(page, org); await page.getByLabel("Correo de la persona invitada").fill(email); await page.getByRole("button", { name: "Enviar invitación" }).click(); await page.getByRole("dialog").getByRole("button", { name: "Confirmar cambio", exact: true }).dblclick();
    await expect(page.getByText(/^Resultado no confirmado/)).toBeVisible(); expect(bodies).toHaveLength(1); await noViolations(page);
    await expect(page.getByRole("button", { name: "Enviar invitación" })).toBeDisabled(); await expect(page.getByLabel("Correo de la persona invitada")).toHaveValue(email);
    expect((await db.query("select count(*)::int n from organization_invitations where organization_id=$1", [org])).rows[0].n).toBe(1);
    await page.getByRole("button", { name: "Reintentar el mismo intento" }).click(); await confirmed(page); expect(bodies).toHaveLength(2); expect(bodies[1]).toEqual(bodies[0]);
    await expect(page.getByRole("listitem", { name: `Invitación ${email}`, exact: true })).toBeVisible();
    expect((await db.query("select count(*)::int n from organization_invitations where organization_id=$1", [org])).rows[0].n).toBe(1); expect(mails(email, "invitation")).toHaveLength(1);
    expect((await db.query("select count(*)::int n from organization_audit where organization_id=$1 and action='invitation.created'", [org])).rows[0].n).toBe(1);
  } finally { await page.unrouteAll({ behavior: "ignoreErrors" }); await db.end(); }
});
test("conflicts keep the draft and sales cannot reach the invitations", async ({ page, browser }) => {
  await account(page, "Propietario"); const org = await organization(page), s = await guest(browser, "Ventas"); const db = lab();
  try {
    await db.query("insert into memberships(organization_id,user_id,role) values($1,$2,'sales')", [org, s.id]); await openAdmin(page, org);
    await page.getByLabel("Correo de la persona invitada").fill(s.email); await page.getByRole("button", { name: "Enviar invitación" }).click(); await confirm(page);
    await expect(page.getByRole("alert").filter({ hasText: "ya pertenece al equipo" })).toBeVisible(); await expect(page.getByLabel("Correo de la persona invitada")).toHaveValue(s.email); await noViolations(page);
    await page.getByRole("button", { name: "Recargar datos" }).click(); await expect(page.getByRole("alert").filter({ hasText: "ya pertenece al equipo" })).toHaveCount(0);
    await s.page.goto(`/app/${org}/administration`); await expect(s.page.getByRole("alert").filter({ hasText: "No tienes permiso" })).toBeVisible();
    for (const [m, u, body] of [["POST", `/api/organizations/${org}/invitations`, { requestId: randomUUID(), email: "forjada@invitations-browser.invalid", role: "sales" }], ["GET", `/api/organizations/${org}/invitations`, undefined]] as const) expect((await s.page.request.fetch(u, { method: m, headers, ...(body ? { data: body } : {}) })).status()).toBe(403);
  } finally { await db.end(); await s.context.close(); }
});
test("a failed invitations read shows its own error without blocking the rest of the administration", async ({ page }) => {
  await account(page, "Propietario"); const org = await organization(page); let fail = true;
  await page.route("**/invitations", async route => { if (route.request().method() === "GET" && fail) return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ code: "DEPENDENCY_UNAVAILABLE", message: "x", requestId: randomUUID() }) }); return route.continue(); });
  try {
    await page.goto(`/app/${org}/administration`); await expect(page.getByLabel("Nombre", { exact: true })).toHaveValue("Equipo invitaciones");
    await expect(page.getByText("No pudimos cargar las invitaciones")).toBeVisible(); await expect(page.getByRole("button", { name: "Enviar invitación" })).toHaveCount(0); await expect(page.getByRole("button", { name: "Guardar perfil" })).toBeEnabled(); await noViolations(page);
    fail = false; await page.getByRole("button", { name: "Recargar datos" }).click(); await expect(page.getByRole("button", { name: "Enviar invitación" })).toBeVisible(); await expect(page.getByText("No pudimos cargar las invitaciones")).toHaveCount(0);
  } finally { await page.unrouteAll({ behavior: "ignoreErrors" }); }
});

// Token/generation binding on the acceptance page: real server responses are held and reordered, and the membership finally created is checked in the database.
async function twoInvitations(page: Page, browser: Browser, label: string) {
  const owner = await account(page, "Propietario"), r = await guest(browser, label), db = lab(); const names = ["Alfa SL", "Beta SL"], orgs: string[] = [], links: string[] = [];
  for (const name of names) {
    const created = await page.request.post("/api/organizations", { headers, data: { name, slug: "bind-" + randomUUID().slice(0, 8), timezone: "UTC" } }); expect(created.status()).toBe(201); const id = (await created.json()).id as string; orgs.push(id);
    const invited = await page.request.post(`/api/organizations/${id}/invitations`, { headers, data: { requestId: randomUUID(), email: r.email, role: "sales" } }); expect(invited.status()).toBe(201);
    links.push(mails(r.email, "invitation").map(m => /(http:\/\/[^\s]+)/.exec(m.text)![1]).find(l => !links.includes(l))!);
  }
  expect((await r.page.request.post("/api/auth/send-verification-email", { headers, data: {} })).status()).toBe(200);
  expect((await r.page.request.post("/api/auth/verify-email", { headers, data: { token: /#token=([^\s]+)/.exec(mails(r.email, "verification").at(-1)!.text)![1] } })).status()).toBe(200);
  const member = async (org: string) => (await db.query("select count(*)::int n from memberships where organization_id=$1 and user_id=$2", [org, r.id])).rows[0].n as number;
  const settle = (p: Page) => p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  return { owner, r, db, orgs, links, tokens: links.map(l => l.split("#token=")[1]), member, settle };
}
test("a stale inspection of link A arriving after link B never replaces the view, and accepting creates the membership of B", async ({ page, browser }) => {
  const k = await twoInvitations(page, browser, "Obsoleta");
  try {
    let release!: () => void, captured!: () => void, delivered!: () => void; const held = new Promise<void>(res => release = res), seen = new Promise<void>(res => captured = res), done = new Promise<void>(res => delivered = res); let once = true;
    await k.r.page.route("**/api/invitations/inspect", async route => { if (once && route.request().postDataJSON().token === k.tokens[0]) { once = false; const real = await route.fetch(); captured(); await held; await route.fulfill({ response: real }); delivered(); return; } return route.continue(); });
    await k.r.page.goto(k.links[0]); await seen;
    await k.r.page.evaluate(hash => { window.location.hash = hash; }, "#token=" + k.tokens[1]);
    await expect(k.r.page.getByText("Beta SL")).toBeVisible();
    release(); await done; await k.settle(k.r.page);
    await expect(k.r.page.getByText("Beta SL")).toBeVisible(); await expect(k.r.page.getByText("Alfa SL")).toHaveCount(0); await noViolations(k.r.page);
    const bodies: { token: string }[] = []; await k.r.page.route("**/api/invitations/accept", route => { bodies.push(route.request().postDataJSON()); return route.continue(); });
    await k.r.page.getByRole("button", { name: "Aceptar invitación" }).click(); await expect(k.r.page.getByText("Invitación aceptada", { exact: true })).toBeVisible();
    expect(bodies).toHaveLength(1); expect(bodies[0].token).toBe(k.tokens[1]); expect(await k.member(k.orgs[1])).toBe(1); expect(await k.member(k.orgs[0])).toBe(0);
    await expect(k.r.page.getByRole("link", { name: "Ir a la organización" })).toHaveAttribute("href", `/app/${k.orgs[1]}`);
  } finally { await k.r.page.unrouteAll({ behavior: "ignoreErrors" }); await k.db.end(); await k.r.context.close(); }
});
test("an uncertain acceptance of A survives a fragment change to B and the retry on return uses the same key", async ({ page, browser }) => {
  const k = await twoInvitations(page, browser, "Incierta");
  try {
    const bodies: { requestId: string; token: string }[] = []; let lost = false;
    await k.r.page.route("**/api/invitations/accept", async route => { bodies.push(route.request().postDataJSON()); if (!lost) { lost = true; await route.fetch(); return route.abort("failed"); } return route.continue(); });
    await k.r.page.goto(k.links[0]); await k.r.page.getByRole("button", { name: "Aceptar invitación" }).click(); await expect(k.r.page.getByText("No sabemos si la invitación se aceptó")).toBeVisible(); expect(await k.member(k.orgs[0])).toBe(1);
    await k.r.page.evaluate(hash => { window.location.hash = hash; }, "#token=" + k.tokens[1]);
    await expect(k.r.page.getByText("Beta SL")).toBeVisible(); await expect(k.r.page.getByText("Hay un intento sin resolver de otra invitación")).toBeVisible(); await expect(k.r.page.getByRole("button", { name: "Aceptar invitación" })).toBeDisabled(); await noViolations(k.r.page);
    expect(await k.member(k.orgs[1])).toBe(0); expect(bodies).toHaveLength(1);
    await k.r.page.evaluate(hash => { window.location.hash = hash; }, "#token=" + k.tokens[0]);
    await expect(k.r.page.getByText("Alfa SL")).toBeVisible(); await expect(k.r.page.getByText("No sabemos si la invitación se aceptó")).toBeVisible();
    await k.r.page.getByRole("button", { name: "Reintentar aceptación" }).click(); await expect(k.r.page.getByText("Invitación aceptada", { exact: true })).toBeVisible();
    expect(bodies).toHaveLength(2); expect(bodies[1]).toEqual(bodies[0]); expect(bodies[0].token).toBe(k.tokens[0]);
    expect(await k.member(k.orgs[0])).toBe(1); expect(await k.member(k.orgs[1])).toBe(0);
    expect((await k.db.query("select count(*)::int n from organization_audit where action='invitation.accepted' and organization_id=any($1)", [k.orgs])).rows[0].n).toBe(1);
  } finally { await k.r.page.unrouteAll({ behavior: "ignoreErrors" }); await k.db.end(); await k.r.context.close(); }
});
test("an acceptance of A that completes while B is on screen is recorded without changing the view, and B can still be accepted", async ({ page, browser }) => {
  const k = await twoInvitations(page, browser, "EnVuelo");
  try {
    let release!: () => void, captured!: () => void, delivered!: () => void; const held = new Promise<void>(res => release = res), seen = new Promise<void>(res => captured = res), done = new Promise<void>(res => delivered = res); const bodies: { token: string }[] = [];
    await k.r.page.route("**/api/invitations/accept", async route => { const body = route.request().postDataJSON(); bodies.push(body); if (body.token === k.tokens[0]) { const real = await route.fetch(); captured(); await held; await route.fulfill({ response: real }); delivered(); return; } return route.continue(); });
    await k.r.page.goto(k.links[0]); await k.r.page.getByRole("button", { name: "Aceptar invitación" }).click(); await seen;
    await k.r.page.evaluate(hash => { window.location.hash = hash; }, "#token=" + k.tokens[1]);
    await expect(k.r.page.getByText("Beta SL")).toBeVisible(); await expect(k.r.page.getByRole("button", { name: "Aceptar invitación" })).toBeDisabled();
    release(); await done; await k.settle(k.r.page);
    await expect(k.r.page.getByText("La invitación del enlace anterior se aceptó")).toBeVisible(); await expect(k.r.page.getByText("Beta SL")).toBeVisible(); await expect(k.r.page.getByText("Invitación aceptada", { exact: true })).toHaveCount(0); await noViolations(k.r.page);
    expect(await k.member(k.orgs[0])).toBe(1); expect(await k.member(k.orgs[1])).toBe(0);
    await expect(k.r.page.getByRole("button", { name: "Aceptar invitación" })).toBeEnabled(); await k.r.page.getByRole("button", { name: "Aceptar invitación" }).click(); await expect(k.r.page.getByText("Invitación aceptada", { exact: true })).toBeVisible();
    expect(bodies.map(b => b.token)).toEqual([k.tokens[0], k.tokens[1]]); expect(await k.member(k.orgs[0])).toBe(1); expect(await k.member(k.orgs[1])).toBe(1);
  } finally { await k.r.page.unrouteAll({ behavior: "ignoreErrors" }); await k.db.end(); await k.r.context.close(); }
});
