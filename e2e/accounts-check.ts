// Browser check of accounts, teams and saved designs: two people in two browsers, a stand-in sign-in provider and an
// in-process Postgres. Needs a build (npm run build:web), and never calls the AI provider. About 20 seconds.
//   CHROME_PATH=… npx tsx e2e/accounts-check.ts [screenshot folder]
import { chromium, type Page } from "playwright-core";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
delete process.env.ANTHROPIC_API_KEY;
process.env.STATIC_DIR = resolve("apps/web/dist");
const { buildServer } = await import("../packages/orchestrator/src/server");
const { FakeProvider, testDb } = await import("../packages/orchestrator/test/platform-helpers");

const shots = process.argv[2];
const PORT = 8097, BASE = `http://localhost:${PORT}`;
const provider = new FakeProvider();
await provider.start();
const db = await testDb();
const app = await buildServer({ logger: false, db, auth: { issuer: provider.issuer, clientId: "client", clientSecret: "secret", publicUrl: BASE, allowedDomains: [], trustEmail: false } });
await app.listen({ port: PORT, host: "127.0.0.1" });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });

let failed = 0;
const errors: string[] = [];
async function step(name: string, fn: () => Promise<unknown>) {
  if (failed) { console.log(`SKIP  ${name}`); return; } // each step builds on the one before
  errors.length = 0;
  let why = "";
  try { await fn(); } catch (e) { why = (e as Error).message.split("\n").slice(0, 3).join(" "); }
  if (errors.length) why += ` ${errors.join(" | ")}`;
  if (why) { failed++; if (shots) for (const [i, p] of [ana, ben].entries()) await p.screenshot({ path: join(shots, `fail-${i}.png`) }).catch(() => {}); }
  console.log(`${why ? "FAIL" : "PASS"}  ${name}${why ? `  [${why}]` : ""}`);
}
async function newBrowser(): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
  await ctx.addInitScript(() => { try { localStorage.setItem("systemcraft.tour.v1", "1"); } catch { /* about:blank */ } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(20_000);
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("response", (r) => { if (r.status() >= 500) errors.push(`HTTP ${r.status()} ${r.url()}`); });
  return p;
}
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
/** Checks the window that is open against WCAG 2.2 AA, and takes its picture when a folder is given. */
async function shot(p: Page, name: string) {
  await p.waitForTimeout(400); // a window fades in
  if (shots) await p.screenshot({ path: join(shots, `${name}.png`) });
  if (!(await p.getByRole("dialog").count())) return;
  await p.evaluate(axe);
  const found = await p.evaluate(async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await (window as any).axe.run('[role="dialog"]', { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"], rules: { "target-size": { enabled: true } } });
    return r.violations.map((v: { id: string; nodes: { html: string }[] }) => `${v.id}: ${v.nodes[0].html.slice(0, 160)}`);
  });
  if (found.length) throw new Error(`${name} is not accessible: ${found.join("; ")}`);
}
const see = (p: Page, text: string | RegExp, timeout?: number) => p.getByText(text).filter({ visible: true }).first().waitFor({ timeout });
const press = (p: Page, name: string | RegExp) => p.getByRole("button", { name }).first().click();
const field = (p: Page, name: string) => p.getByLabel(name, { exact: true });
const nav = (p: Page, page: string) => p.locator("nav a", { hasText: page }).click();
const account = async (p: Page, item: string) => { await press(p, /^Account:/); await press(p, item); };

const ana = await newBrowser(), ben = await newBrowser();
let invite = "", link = "";
await step("signs in and shows the team", async () => {
  provider.who = { sub: "ana", email: "ana@example.com", name: "Ana Ruiz" };
  await ana.goto(BASE); await press(ana, "Sign in"); await ana.getByRole("button", { name: "Account: Ana Ruiz" }).waitFor();
});
await step("saves the design under a name", async () => {
  await press(ana, /^Save$/); await field(ana, "Name").fill("Checkout"); await shot(ana, "save");
  await ana.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click(); await see(ana, "Saved Checkout.");
  await ana.getByRole("button", { name: "Saved", exact: true }).waitFor();
});
await step("an edit can be saved as version 2", async () => { await field(ana, "Design name").fill("Checkout two"); await press(ana, /^Save$/); await see(ana, "Saved Checkout, version 2."); });
await step("history lists both versions and compares one", async () => {
  await nav(ana, "My designs"); await press(ana, "Team designs"); await press(ana, "History"); await see(ana, "Version 1"); await shot(ana, "history");
  link = (await press(ana, "Copy link"), await ana.waitForTimeout(200), await ana.evaluate(() => navigator.clipboard.readText()));
  if (!/#open=[0-9a-f-]{36}$/.test(link)) throw new Error(`copied ${link}`);
  await ana.getByRole("button", { name: "Compare with the canvas" }).last().click(); await see(ana, "Checkout v1"); await nav(ana, "Editor");
});
await step("invites a viewer", async () => {
  await account(ana, "Manage the team"); await field(ana, "Email address to invite").fill("ben@example.com");
  await ana.locator("form").getByRole("combobox").selectOption("viewer"); await press(ana, "Create invitation");
  invite = await field(ana, "Invitation link").inputValue(); await see(ana, /Invited as viewer/); await shot(ana, "people");
});
await step("the invitation signs the guest in and adds them to the team", async () => {
  provider.who = { sub: "ben", email: "ben@example.com", name: "Ben Ode" };
  const asked: string[] = []; ben.on("request", (r) => asked.push(r.url()));
  await ben.goto(invite); await see(ben, "You joined Ana Ruiz's team.");
  const token = invite.split("#invite=")[1];
  if (asked.some((u) => u.replace(/#.*/, "").includes(token) || decodeURIComponent(u).replace(/#.*/, "").includes(token))) throw new Error("the invitation was in a request's address");
});
await step("a viewer opens the design from its link but cannot save or manage", async () => {
  await ben.goto("about:blank"); await ben.goto(link); await see(ben, "Opened Checkout.");
  if (await ben.getByRole("button", { name: /^Saved?$/ }).count()) throw new Error("a viewer sees Save");
  await account(ben, "Manage the team"); await see(ben, "ana@example.com"); if (await ben.getByRole("button", { name: "Create invitation" }).count()) throw new Error("a viewer can invite");
});
await step("a role change gives the viewer Save, and a conflicting save is refused", async () => {
  await ana.getByRole("listitem").filter({ hasText: "ben@example.com" }).waitFor({ state: "attached" }).catch(() => {});
  await ana.keyboard.press("Escape"); await account(ana, "Manage the team");
  await ana.getByRole("listitem").filter({ hasText: "Ben Ode" }).getByRole("combobox").selectOption("editor");
  await ana.waitForTimeout(400); await ana.keyboard.press("Escape");
  await ben.goto("about:blank"); await ben.goto(link); await see(ben, "Opened Checkout."); await field(ben, "Design name").fill("Ben's idea"); await press(ben, /^Save$/); await see(ben, "Saved Checkout, version 3.");
  await field(ana, "Design name").fill("Ana's idea"); await press(ana, /^Save$/); await see(ana, /Ben Ode saved version 3/); await shot(ana, "conflict");
});
await step("team settings and activity", async () => {
  await account(ana, "Manage the team"); await ana.getByRole("tab", { name: "Settings" }).click(); await field(ana, "Days to keep AI history").first().fill("30"); await press(ana, "Save settings"); await see(ana, "Team settings saved."); await shot(ana, "settings");
  await ana.getByRole("tab", { name: "Activity" }).click(); await see(ana, "saved new design"); await see(ana, /AI history kept 30 days/); await shot(ana, "activity"); await ana.keyboard.press("Escape");
});
await step("the Architect runs as a background job", async () => {
  await ana.getByRole("tab", { name: "Optimize", exact: true }).click(); await ana.getByRole("button", { name: /^Find the lowest-cost design/ }).click();
  await ana.getByRole("button", { name: "Find the lowest-cost design", exact: true }).click(); await see(ana, /candidates|proven|Best/i, 30_000); // a search, slower on a busy machine
});
await step("signing out asks about unsaved changes, and leaves nothing of the team or the key behind", async () => {
  await ana.evaluate(() => sessionStorage.setItem("systemcraft.ai.key", "sk-ant-api03-not-a-real-key-000"));
  await field(ana, "Design name").fill("Secret plan"); await account(ana, "Sign out"); await see(ana, /has changes that are not saved/); await shot(ana, "sign-out-asks");
  await press(ana, "Sign out without saving"); await ana.getByRole("button", { name: "Sign in" }).waitFor(); await shot(ana, "signed-out");
  const left = await ana.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href]));
  for (const word of ["Secret plan", "Checkout", "sk-ant"]) if (left.includes(word)) throw new Error(`${word} is still in the browser`);
});
await step("a member leaves the team, takes their data and deletes their account", async () => {
  await account(ben, "Manage the team"); await press(ben, "Leave team"); await press(ben, "Leave now"); await ben.getByRole("dialog").waitFor({ state: "detached" });
  await account(ben, "Your account"); await shot(ben, "account");
  const [file] = await Promise.all([ben.waitForEvent("download"), press(ben, "Download my data")]);
  if (file.suggestedFilename() !== "my-systemcraft-data.json") throw new Error(file.suggestedFilename());
  await field(ben, "Email address to confirm").fill("ben@example.com"); await press(ben, "Delete my account"); await ben.getByRole("button", { name: "Sign in" }).waitFor();
  if ((await db.query("select 1 from users where email = 'ben@example.com'")).rows.length) throw new Error("the account is still there");
});

await browser.close(); await app.close(); await db.close(); await provider.stop();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
