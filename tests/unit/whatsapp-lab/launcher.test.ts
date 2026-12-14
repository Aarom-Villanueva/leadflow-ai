import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { expect, test } from "vitest";
import { ownedListeners, validateOwnedListeners } from "../../../scripts/whatsapp-lab/launch.mjs";
async function child(host: string) {
  const processChild = spawn(process.execPath, ["--input-type=module", "-e", `import {createServer} from 'node:net';const s=createServer();s.listen(0,${JSON.stringify(host)},()=>console.log(s.address().port));`], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  const [data] = await once(processChild.stdout!, "data"), port = Number(String(data).trim());
  const stat = await readFile(`/proc/${processChild.pid}/stat`, "utf8"), start = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/)[19];
  return { processChild, port, root: { pid: processChild.pid!, start }, stop: async () => { processChild.kill(); await once(processChild, "exit"); } };
}
test.skipIf(process.platform !== "linux")("C19 unrelated wildcard listener is excluded by inode ownership", async () => {
  const unrelated = createServer(); await new Promise<void>(r => unrelated.listen(0, "0.0.0.0", r));
  const own = await child("127.0.0.1");
  try { const sockets = await ownedListeners(own.root); expect(validateOwnedListeners(sockets, "127.0.0.1", own.port)).toBe(true); expect(sockets.every(s => s.pid === own.root.pid)).toBe(true); }
  finally { await own.stop(); await new Promise<void>(r => unrelated.close(() => r())); }
});
test.skipIf(process.platform !== "linux")("C19 owned wildcard listener is rejected and stale PID identity fails closed", async () => {
  const own = await child("0.0.0.0");
  try { const sockets = await ownedListeners(own.root); expect(() => validateOwnedListeners(sockets, "127.0.0.1", own.port)).toThrow("Unsafe owned listener"); await expect(ownedListeners({ ...own.root, start: "wrong" })).rejects.toThrow("identity"); }
  finally { await own.stop(); }
});
