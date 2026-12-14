import { spawn, execFileSync } from "node:child_process";
import { createHmac, randomUUID, randomBytes } from "node:crypto";
import { Pool } from "pg";
import { createLab } from "../../scripts/whatsapp-lab/lab.mjs";
import { launch } from "../../scripts/whatsapp-lab/launch.mjs";

export default async function setup() {
  const lab = await createLab(process.env.WHATSAPP_LAB_ADMIN_URL!); Object.assign(process.env, lab.env);
  let stop: (() => Promise<void>) | undefined;
  try {
    if (process.platform === "linux") {
      const disabled = await launch({ ...process.env, ...lab.env, WHATSAPP_LAB_ENABLED: "false", LEADFLOW_RUNTIME_MODE: "deployment", WHATSAPP_LAB_RECEIVER_DATABASE_URL: undefined, WHATSAPP_LAB_DISPATCH_DATABASE_URL: undefined, WHATSAPP_LAB_WEBHOOK_SECRET: undefined, WHATSAPP_LAB_CURSOR_SECRET: undefined });
      try {
        const id = randomUUID();
        for (const [path, method] of [["/api/channels/whatsapp/webhook", "POST"], [`/api/organizations/${id}/conversations`, "GET"], [`/api/organizations/${id}/conversations/${id}/messages`, "GET"], [`/api/organizations/${id}/conversations/${id}/messages`, "POST"]]) {
          if ((await fetch(lab.env.APP_ORIGIN + path, { method, headers: { Host: "forged.invalid" } })).status !== 404) throw Error("Disabled laboratory route not closed");
        }
      } finally { await disabled.stop(); }
      for (const bad of [{ LEADFLOW_RUNTIME_MODE: "deployment" }, { APP_ORIGIN: "http://0.0.0.0:4319" }, { WHATSAPP_LAB_ENABLED: "TRUE" }]) {
        let refused = false; try { const unexpected = await launch({ ...process.env, ...lab.env, ...bad }); await unexpected.stop(); } catch { refused = true; }
        if (!refused) throw Error("Invalid launcher configuration accepted");
      }
      stop = (await launch({ ...process.env, ...lab.env })).stop;
    }
    else if (process.platform === "win32") {
      // Functional-browser bootstrap only. C19 /proc attribution remains Linux-only and is exercised in CI.
      const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "4319"], { env: { ...process.env, ...lab.env }, stdio: "ignore", windowsHide: true });
      stop = async () => { child.kill(); for (let n = 0; n < 50 && child.exitCode === null; n++) await new Promise(r => setTimeout(r, 100)); };
      let ready = false;
      for (let n = 0; n < 100; n++) {
        if (child.exitCode !== null) throw Error("Functional test server exited");
        const net = execFileSync("netstat", ["-ano", "-p", "tcp"], { encoding: "utf8" });
        const owned = net.split(/\r?\n/).some(line => { const fields = line.trim().split(/\s+/); return fields[1] === "127.0.0.1:4319" && fields.at(-1) === String(child.pid) && fields[3] === "LISTENING"; });
        if (owned) { try { if ((await fetch(lab.env.APP_ORIGIN + "/login")).ok) { ready = true; break; } } catch {} }
        await new Promise(r => setTimeout(r, 200));
      }
      if (!ready) throw Error("Cannot attribute functional test server");
    } else throw Error("Unsupported browser lab platform");
    const email = `wa-${randomUUID()}@example.test`, password = randomBytes(24).toString("hex");
    const response = await fetch(lab.env.APP_ORIGIN + "/api/auth/sign-up/email", { method: "POST", headers: { "Content-Type": "application/json", origin: lab.env.APP_ORIGIN }, body: JSON.stringify({ name: "Persona sintética LF037", email, password }) });
    if (!response.ok) throw Error("Synthetic identity setup failed");
    const user = (await response.json()).user.id as string;
    process.env.WHATSAPP_LAB_TEST_COOKIES = JSON.stringify(response.headers.getSetCookie().map(text => { const pair = text.split(";")[0], at = pair.indexOf("="); return { name: pair.slice(0, at), value: pair.slice(at + 1), url: lab.env.APP_ORIGIN }; }));
    const owner = new Pool({ connectionString: lab.connections.owner });
    let org = randomUUID();
    try {
      await owner.query("begin"); await owner.query("select set_config('app.user_id',$1,true)", [user]);
      org = (await owner.query("select lf_create_organization('Equipo sintético',$1,'UTC',$2) id", ["wa-" + org, org])).rows[0].id; await owner.query("commit");
    } finally { await owner.end(); }
    const harness = new Pool({ connectionString: lab.connections.harness });
    try {
      const a = (await harness.query("select lf_wa_lab_register_account($1,'370001','370001') id", [org])).rows[0].id;
      await harness.query("select lf_wa_lab_register_channel($1,$2,'370002')", [org, a]);
    } finally { await harness.end(); }
    process.env.WHATSAPP_LAB_TEST_ORG = org; process.env.WHATSAPP_LAB_TEST_OWNER_URL = lab.connections.owner;
    process.env.WHATSAPP_LAB_TEST_WEBHOOK_SECRET = lab.env.WHATSAPP_LAB_WEBHOOK_SECRET;
    // Keep the cryptographic path real: every incoming fixture is signed, not inserted through an HTTP backdoor.
    const payload = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "370001", changes: [{ field: "messages", value: { metadata: { phone_number_id: "370002" }, contacts: [{ user_id: "PE.Initial370", profile: { name: "Contacto inicial sintético" } }], messages: [{ id: "wamid.initial", type: "text", timestamp: String(Math.floor(Date.now() / 1000)), text: { body: "Consulta inicial" } }] } }] }] });
    const seeded = await fetch(lab.env.APP_ORIGIN + "/api/channels/whatsapp/webhook", { method: "POST", headers: { "Content-Type": "application/json", "X-Hub-Signature-256": "sha256=" + createHmac("sha256", lab.env.WHATSAPP_LAB_WEBHOOK_SECRET).update(payload).digest("hex") }, body: payload });
    if (!seeded.ok) throw Error("Signed fixture failed");
    return async () => { await stop?.(); await lab.drop(); };
  } catch (error) { await stop?.(); await lab.drop(); throw error; }
}
