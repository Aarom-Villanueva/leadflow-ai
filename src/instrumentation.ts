export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { labConfig } = await import("./modules/whatsapp-lab/config");
    labConfig(process.env);
  }
}
