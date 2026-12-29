// Browser check of Bring Your Own Key: AI settings, answers written by AI with the person's key, and what the page says
// when a key is refused or the limit is reached. The provider is a stand-in on this machine, so nothing is spent.
// Needs a build (npm run build:web). About 15 seconds.
//   CHROME_PATH=… npx tsx e2e/ai-key-check.ts [screenshot folder]
import { chromium, type Page } from "playwright-core";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";

const KEY = "sk-ant-api03-browser-check-3f9a", shots = process.argv[2], PORT = 8096;
const keys: string[] = [];
let refuse = false;
const provider = createServer((req, res) => {
  req.resume().on("end", () => {
    keys.push(String(req.headers["x-api-key"] ?? req.headers.authorization ?? ""));
    const send = (status: number, body: object) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (refuse) return send(401, { type: "error", error: { type: "authentication_error", message: `invalid x-api-key ${KEY}` } });
    if (req.method === "GET") return send(200, { type: "model", id: "m", display_name: "m", created_at: "2026-01-01T00:00:00Z" });
    send(200, { id: "msg_1", type: "message", role: "assistant", model: "m", stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10_000, output_tokens: 1_000 },
      content: [{ type: "text", text: JSON.stringify({ markdown: "This design is {{verdict:base}}.", options: null, recommended: null }) }] });
  });
});
await new Promise<void>((r) => provider.listen(0, "127.0.0.1", r));
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
process.env.STATIC_DIR = resolve("apps/web/dist");
const { buildServer } = await import("../packages/orchestrator/src/server");
const app = await buildServer({ logger: false, traces: { kind: "memory", async append() {}, async recent() { return []; }, async byAiRun() { return []; } } });
await app.listen({ port: PORT, host: "127.0.0.1" });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true, args: process.env.CI ? ["--no-sandbox"] : [] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript(() => { try { localStorage.setItem("systemcraft.tour.v1", "1"); } catch { /* about:blank */ } });

let failed = 0;
const errors: string[] = [];
const open = async (): Promise<Page> => {
  const p = await ctx.newPage(); p.setDefaultTimeout(10_000);
  p.on("pageerror", (e) => errors.push(e.message)); p.on("response", (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`); });
  await p.goto(`http://localhost:${PORT}`); await p.waitForSelector(".react-flow__node"); return p;
};
let page = await open();
async function step(name: string, fn: () => Promise<unknown>) {
  errors.length = 0; let why = "";
  try { await fn(); } catch (e) { why = (e as Error).message.split("\n").slice(0, 3).join(" "); }
  if (errors.length) why += ` ${errors.join(" | ")}`;
  if (why) { failed++; if (shots) await page.screenshot({ path: join(shots, `fail-${failed}.png`) }).catch(() => {}); }
  console.log(`${why ? "FAIL" : "PASS"}  ${name}${why ? `  [${why}]` : ""}`);
}
const press = (name: string | RegExp) => page.getByRole("button", { name }).filter({ visible: true }).first().click();
const see = (text: string | RegExp) => page.getByText(text).filter({ visible: true }).first().waitFor();
const ask = async (q: string) => { await page.getByPlaceholder("e.g. Would NoSQL handle this better?").fill(q); await press(/^Ask$/); await see(`Q: ${q}`); };
const settings = async () => { await press(/^AI settings/); await page.getByRole("dialog", { name: "AI settings" }).waitFor(); };
const shot = async (name: string) => { if (shots) { await page.waitForTimeout(250); await page.screenshot({ path: join(shots, `${name}.png`) }); } };
const ok = (yes: boolean, what: string) => { if (!yes) throw new Error(what); };

await step("without a key, code answers and the page says how to add one", async () => { await page.getByRole("tab", { name: "AI Advisor" }).click(); await see("Answers come from code. Add your Anthropic API key"); await ask("What does it cost?"); await see("Written without AI"); ok(keys.length === 0, "the provider was called"); });
await step("AI settings opens from there", async () => { await press("Add API key"); await see("Your key stays in this browser"); await shot("ai-settings"); });
await step("help opens on a press, on hover and with the keyboard, and Escape closes only the help", async () => {
  await press("About the API key"); await see("Create a separate key for this app"); await shot("ai-settings-help");
  await page.keyboard.press("Escape"); await page.getByRole("tooltip").waitFor({ state: "detached" }); await see("Your key stays in this browser");
  await page.getByRole("button", { name: "About the daily limit" }).hover(); await see("until midnight UTC"); await page.getByRole("tooltip").hover(); await page.waitForTimeout(400); await see("until midnight UTC");
  await page.mouse.move(5, 5); await page.getByRole("tooltip").waitFor({ state: "detached" });
  await page.getByLabel("Anthropic API key", { exact: true }).focus(); await page.keyboard.press("Shift+Tab"); await see("Create a separate key for this app"); await page.keyboard.press("Escape");
});
await step("a key that cannot be one is explained", async () => { await page.getByLabel("Anthropic API key", { exact: true }).fill("not a key"); await press(/^Save$/); await see("does not look like an API key"); });
await step("a good key passes the test and is saved", async () => { await page.getByLabel("Anthropic API key", { exact: true }).fill(KEY); await press("Test key"); await see("The key works with Claude Sonnet 5.6"); await press(/^Save$/); await see("AI settings saved."); });
await step("the AI now writes the answer, with that key", async () => { await ask("Is this design safe?"); await see("Written by AI"); ok(keys.length > 1 && keys.every((k) => k.replace("Bearer ", "") === KEY), "another key was used"); await shot("written-by-ai"); });
await step("only the end of the key is shown, and what was spent today", async () => { await settings(); ok((await page.getByLabel("Anthropic API key", { exact: true }).inputValue()) === "sk-ant-…3f9a", "the key is not masked"); await see("Used today: about $0.03"); await shot("ai-settings-saved"); });
await step("a reached limit is explained beside an answer from code", async () => { await page.getByLabel("Daily limit", { exact: true }).fill("0.02"); await press(/^Save$/); await ask("What limits this design?"); await see(/Your daily AI limit of \$0\.02 has no room/); await shot("limit"); await settings(); await page.getByLabel("Daily limit", { exact: true }).fill("5"); await press(/^Save$/); });
await step("a refused key is explained, and not repeated", async () => { refuse = true; await ask("Can it take twice the traffic?"); await see("Anthropic refused your API key"); ok(!(await page.content()).includes(KEY), "the key is in the page"); refuse = false; });
await step("another tab does not have the key; a remembered one does, until it is removed", async () => {
  const first = page; page = await open(); await page.getByRole("tab", { name: "AI Advisor" }).click(); await see("Add your Anthropic API key"); await page.close(); page = first;
  await settings(); await page.getByText("Remember on this device").click(); await press(/^Save$/); await see("AI settings saved.");
  page = await open(); await page.getByRole("tab", { name: "AI Advisor" }).click(); ok((await page.getByText("Add your Anthropic API key").count()) === 0, "the key is not remembered");
  await settings(); await press("Remove"); await see("API key removed"); await page.keyboard.press("Escape"); await see("Add your Anthropic API key");
  await first.bringToFront(); await first.getByText("Add your Anthropic API key").first().waitFor(); await first.close();
});
await step("it fits a phone", async () => { await page.setViewportSize({ width: 390, height: 780 }); await page.reload(); await settings(); await shot("ai-settings-phone"); ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "the page scrolls sideways"); });

await browser.close(); await app.close(); provider.closeAllConnections(); provider.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
