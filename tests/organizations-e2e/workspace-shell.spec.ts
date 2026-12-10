import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
// LF-035: the workspace frame with each real role (owner, admin, sales) against the real server and a disposable PostgreSQL. The interface
// only reflects what the server already allows; a sales member reaching an owner/admin screen gets the server's refusal, never data.
const origin = "http://127.0.0.1:4314", headers = { origin };
function lab() {
  const text = process.env.ORGANIZATIONS_TEST_ADMIN_URL; if (!text) throw Error("Dedicated administration test database required");
  const u = new URL(text); if (!["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) || u.search || u.pathname !== "/lf030_organizations_test") throw Error("Unsafe test database");
  return new Pool({ connectionString: text });
}
async function account(page: Page, label: string) {
  const suffix = randomUUID().slice(0, 8), name = `${label} ${suffix}`, email = `${suffix}@shell-browser.invalid`;
  const r = await page.request.post("/api/auth/sign-up/email", { headers, data: { name, email, password: "Synthetic-browser-password-035!" } });
  expect(r.status()).toBe(200); return { id: (await r.json()).user.id as string, name, email };
}
const noViolations = async (page: Page) => expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

for (const role of ["owner", "admin", "sales"] as const) {
  test(`workspace frame for a real ${role}: account, organization, role, current location and permitted sections`, async ({ page, browser }) => {
    const owner = await account(page, "Propietaria");
    const created = await page.request.post("/api/organizations", { headers, data: { name: "Equipo marco", slug: "shell-" + randomUUID().slice(0, 8), timezone: "America/Lima" } });
    expect(created.status()).toBe(201); const org = (await created.json()).id as string;
    let viewer: Page = page, person = owner;
    const context = await browser.newContext({ baseURL: origin });
    try {
      if (role !== "owner") {
        viewer = await context.newPage(); person = await account(viewer, role === "admin" ? "Administrador" : "Ventas");
        const db = lab(); try { await db.query("insert into memberships(organization_id,user_id,role) values($1,$2,$3)", [org, person.id, role]); } finally { await db.end(); }
      }
      const label = { owner: "Propietario", admin: "Administrador", sales: "Ventas" }[role];
      await viewer.setViewportSize({ width: 1440, height: 900 });
      await viewer.goto(`/app/${org}`);
      await expect(viewer.getByRole("heading", { name: "Tu espacio de trabajo", level: 1 })).toBeVisible();
      const nav = viewer.getByRole("navigation", { name: "Navegación principal" });
      await expect(nav.getByRole("link", { name: "Inicio", exact: true })).toHaveAttribute("aria-current", "page");
      for (const section of ["Dashboard", "Prospectos", "Pipeline", "Seguimientos"]) await expect(nav.getByRole("link", { name: section, exact: true })).toBeVisible();
      await expect(nav.getByRole("link", { name: "Etapas", exact: true })).toHaveCount(role === "sales" ? 0 : 1);
      await expect(nav.getByRole("link", { name: "Administración", exact: true })).toHaveCount(role === "sales" ? 0 : 1);
      await expect(viewer.getByRole("complementary").getByText("Equipo marco").first()).toBeVisible();
      // Account menu: who is signed in, where and with which role.
      const accountMenu = viewer.locator("summary").filter({ hasText: `Cuenta de ${person.name}` });
      await accountMenu.click();
      await expect(viewer.getByText(person.email, { exact: true }).first()).toBeVisible();
      await expect(viewer.locator("details[open]").getByText(label, { exact: true })).toBeVisible();
      await viewer.keyboard.press("Escape"); await expect(accountMenu).toBeFocused(); await expect(viewer.locator("details[open]")).toHaveCount(0);
      await noViolations(viewer);
      await nav.getByRole("link", { name: "Prospectos", exact: true }).click();
      await expect(nav.getByRole("link", { name: "Prospectos", exact: true })).toHaveAttribute("aria-current", "page");
      await expect(viewer.getByRole("heading", { name: "Prospectos", level: 1 })).toBeVisible();
      await expect(viewer.getByRole("link", { name: "Importar" })).toHaveCount(role === "sales" ? 0 : 1);
      await expect(viewer.getByRole("heading", { name: "Aún no tienes prospectos" })).toBeVisible();
      await noViolations(viewer); expect(await fits(viewer)).toBe(true);
      // Mobile: the organization and role stay visible; the drawer opens with the keyboard and Escape returns focus to its trigger.
      await viewer.setViewportSize({ width: 390, height: 844 });
      await expect(viewer.getByRole("banner").getByText(label, { exact: true })).toBeVisible();
      const menu = viewer.getByRole("button", { name: "Abrir menú de navegación" });
      await menu.focus(); await viewer.keyboard.press("Enter");
      const drawer = viewer.getByRole("dialog", { name: "Menú de navegación" });
      await expect(drawer.getByRole("link", { name: "Prospectos", exact: true })).toHaveAttribute("aria-current", "page");
      await expect(drawer.getByRole("link", { name: "Administración", exact: true })).toHaveCount(role === "sales" ? 0 : 1);
      await noViolations(viewer);
      await viewer.keyboard.press("Escape"); await expect(drawer).toBeHidden(); await expect(menu).toBeFocused();
      expect(await fits(viewer)).toBe(true);
      await menu.click(); await drawer.getByRole("link", { name: "Pipeline", exact: true }).click();
      await expect(viewer).toHaveURL(new RegExp(`/app/${org}/pipeline$`)); await expect(drawer).toBeHidden();
      if (role === "sales") {
        // The server keeps refusing; the screen explains it without showing administration data.
        await viewer.goto(`/app/${org}/stages`); await expect(viewer.getByRole("alert").filter({ hasText: "Permiso insuficiente" })).toBeVisible();
        await viewer.goto(`/app/${org}/administration`); await expect(viewer.getByRole("alert").filter({ hasText: /\S/ }).first()).toBeVisible();
        await expect(viewer.getByRole("region", { name: "Auditoría de la organización" })).toHaveCount(0);
        await expect(viewer.getByRole("button", { name: "Guardar perfil" })).toHaveCount(0);
      }
    } finally { await context.close(); }
  });
}

// LF-035 v1.1: a drawer left open on a phone must not survive as an invisible modal when the window grows to the desktop breakpoint
// (Tailwind lg, 64rem). Two full cycles, so state left over from the first one is caught by the second.
test("the mobile drawer closes and stops being modal at the desktop breakpoint; the sidebar works at once and the drawer keeps working on phones", async ({ page }) => {
  await account(page, "Propietaria");
  const created = await page.request.post("/api/organizations", { headers, data: { name: "Equipo cajón", slug: "drawer-" + randomUUID().slice(0, 8), timezone: "America/Lima" } });
  expect(created.status()).toBe(201); const org = (await created.json()).id as string;
  const dialog = page.locator('dialog[aria-label="Menú de navegación"]');
  const state = () => dialog.evaluate((element: HTMLDialogElement) => ({ open: element.open, modal: element.matches(":modal") }));
  const sidebar = page.getByRole("complementary").getByRole("navigation", { name: "Navegación principal" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/app/${org}/leads`); await expect(page.getByRole("heading", { name: "Prospectos", level: 1 })).toBeVisible();
  for (const [round, target] of [[1, "Dashboard"], [2, "Seguimientos"]] as const) {
    await page.setViewportSize({ width: 390, height: 844 });
    const menu = page.getByRole("button", { name: "Abrir menú de navegación" });
    await expect(menu).toBeVisible(); expect(await state(), `round ${round}: closed on a phone`).toEqual({ open: false, modal: false });
    await menu.click(); await expect(page.getByRole("dialog", { name: "Menú de navegación" })).toBeVisible();
    expect(await state()).toEqual({ open: true, modal: true });
    // Grow to desktop with the drawer open: it must close by itself, stop being modal and leave the focus on something visible.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(state, { message: `round ${round}: closed at the desktop breakpoint` }).toEqual({ open: false, modal: false });
    const focused = page.locator(":focus");
    await expect(focused).toHaveCount(1); await expect(focused).toBeVisible(); await expect(menu).toBeHidden();
    // Keyboard first, from wherever the focus was left, without pressing Escape: the next sidebar link takes the focus and Enter follows it.
    await page.keyboard.press("Tab");
    const href = await page.evaluate(() => document.activeElement?.getAttribute("href") ?? "");
    expect(href, `round ${round}: Tab reaches a sidebar link`).toMatch(new RegExp(`^/app/${org}/`));
    await expect(page.locator(":focus")).toBeVisible();
    await page.keyboard.press("Enter"); await expect(page).toHaveURL(new RegExp(`${href}$`));
    // Then the mouse, on a different section of the sidebar.
    await sidebar.getByRole("link", { name: target, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/app/${org}/${target === "Dashboard" ? "dashboard" : "followups"}$`));
    await expect(sidebar.getByRole("link", { name: target, exact: true })).toHaveAttribute("aria-current", "page");
    // Back on a phone: closed, opens again, Escape closes it and the focus returns to the menu button.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(menu).toBeVisible(); expect(await state()).toEqual({ open: false, modal: false });
    await menu.click(); expect(await state()).toEqual({ open: true, modal: true });
    await page.keyboard.press("Escape");
    await expect.poll(state).toEqual({ open: false, modal: false }); await expect(menu).toBeFocused();
    await menu.click(); await page.getByRole("button", { name: "Cerrar menú" }).click();
    await expect.poll(state).toEqual({ open: false, modal: false }); await expect(menu).toBeFocused();
    expect(await fits(page)).toBe(true);
  }
});
