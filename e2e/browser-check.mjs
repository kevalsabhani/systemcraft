// Browser check: clicks through every feature of SystemCraft in a real headless Chrome and reports any page error,
// React error, error box or server error. 83 steps, about two minutes.
//
//   npm install --no-save playwright-core        (once)
//   CHROME_PATH=/path/to/chrome node e2e/browser-check.mjs http://127.0.0.1:8080/
//
// BROWSER=firefox or BROWSER=webkit checks that one instead, once `npx playwright-core install firefox webkit` has run.
// Without CHROME_PATH it uses @sparticuz/chromium if that package is installed. Screenshots of failures go to /tmp.
import playwright from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.argv[2] || "http://127.0.0.1:8080/";
const hash = fs.readFileSync(path.join(here, "w1-link.txt"), "utf8").trim();
const BROWSER = process.env.BROWSER || "chromium", pw = playwright[BROWSER];
let executablePath = BROWSER === "chromium" ? process.env.CHROME_PATH : undefined, args = [];
if (BROWSER === "chromium" && !executablePath) { const c = (await import("@sparticuz/chromium")).default; executablePath = await c.executablePath(); args = c.args; }
const b = await pw.launch({ executablePath, args, headless: true });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
// the others let a page write to the clipboard after a click, and have no such permission
if (BROWSER === "chromium") await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(BASE).origin });
const pg = await ctx.newPage();
pg.setDefaultTimeout(6000);
await pg.addInitScript(() => localStorage.setItem("systemcraft.tour.v1", "1"));
let errs = [];
pg.on("pageerror", (e) => errs.push("pageerror: " + e.message.slice(0, 300)));
pg.on("console", (m) => { const t = m.text(); if (m.type() === "error" && !/ERR_TUNNEL|fonts\.g|Failed to load resource: the server responded with a status of 404/.test(t)) errs.push("console: " + t.slice(0, 300)); });
pg.on("response", (r) => { if (r.url().startsWith(BASE) && r.status() >= 500) errs.push(`HTTP ${r.status()} ${r.url().slice(BASE.length - 1, BASE.length + 60)}`); });
const results = [];
let n = 0, inARow = 0;
async function step(name, fn) {
  // one broken step can block all that follow: after four in a row the rest are reported as not run, instead of waiting out each timeout
  if (inARow >= 4) { results.push({ name, ok: false, thrown: "not run" }); console.log(`FAIL  ${name}  [not run: four steps in a row failed]`); return; }
  errs = [];
  let thrown = null;
  try { await fn(); await pg.waitForTimeout(350); } catch (e) { thrown = e.message.split("\n")[0].slice(0, 200); }
  const crashed = await pg.locator("text=Something went wrong on this page").count();
  const ok = !thrown && !crashed && errs.length === 0;
  inARow = ok ? 0 : inARow + 1;
  results.push({ name, ok, thrown, crashed: !!crashed, errs: [...errs] });
  if (process.env.TRACE) console.log("   labels:", (await pg.locator(".react-flow__edgelabel-renderer > div").allTextContents().catch(() => [])).join(" | "), "| top:", await pg.locator(bar).textContent().then((t) => t.slice(0, 160)).catch(() => ""));
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${thrown ? `  [${thrown}]` : ""}${crashed ? "  [UI crashed]" : ""}${errs.length ? `  ${errs.join(" | ")}` : ""}`);
  if (!ok) { await pg.screenshot({ path: `/tmp/systemcraft-e2e-fail-${++n}.png` }); if (crashed) { await pg.goto(BASE + hash); await pg.waitForTimeout(1200); } }
}
const click = (sel, opt) => pg.locator(sel).first().click(opt);
const btn = (text, scope = "body") => pg.locator(`${scope} :is(button,[role=tab])`).filter({ hasText: text }).first();
const panel = '[data-tour="panel"]', bar = '[data-tour="bar"]', main = "main.sc-scroll"; // main: every page but the editor
const nav = async (page) => { await pg.locator("nav a", { hasText: page }).click(); await pg.locator("nav a[aria-current=page]", { hasText: page }).waitFor(); };
const example = async (name) => { await nav("My designs"); await pg.locator(`${main} section li button`, { hasText: name }).last().click(); await pg.waitForSelector(`${bar} >> text=Estimated cost`); };
const importFile = async () => { await nav("My designs"); await btn(/^Import$/, main).click(); };
const edgePoint = (i, f = 0.12) => pg.evaluate(([i, f]) => {
  const path = [...document.querySelectorAll(".react-flow__edge path.react-flow__edge-path")][i];
  const L = path.getTotalLength(); const p = path.getPointAtLength(L * f); const m = path.getScreenCTM();
  return { x: p.x * m.a + m.e, y: p.y * m.d + m.f };
}, [i, f]);

await step("open a shared design link", async () => { await pg.goto(BASE + hash); await pg.waitForSelector(".react-flow__node", { timeout: 20000 }); /* the first page of a browser that has just started */ await pg.getByText("$322.15/mo").first().waitFor(); });
await step("top bar shows Passes, $322.15 and 127.09 ms", async () => { for (const t of ["Passes", "$322.15/mo", "127.09 ms"]) await pg.getByText(t).first().waitFor({ timeout: 2000 }); });
await step("open a figure's derivation and close it", async () => { await click(`${bar} button:has-text("$322.15")`); await pg.getByText("How this was calculated").waitFor(); await pg.keyboard.press("Escape"); });
await step("overview: open every Details section", async () => { await btn("Details", panel).click(); for (const t of ["Every component", "Cost details", "Price rows used", "Reliability", "Diagnostics"]) await btn(t, panel).click(); });
await step("overview: click a component in 'Cost by component'", async () => { await btn("Cost by component", panel).click(); await btn("Booking API", panel).first().click(); await pg.getByText("Size").first().waitFor(); });
await step("selected part: back to overview", async () => { await btn("Summary", panel).click(); });
for (let i = 0; i < 4; i++) await step(`select component ${i + 1} on the canvas`, async () => { await pg.locator(".react-flow__node").nth(i).click({ position: { x: 60, y: 20 } }); await pg.locator(`${panel} >> text=Additional metrics`).waitFor({ timeout: 2000 }); });
await step("selected part: add and remove a replica", async () => { await pg.locator(".react-flow__node").nth(1).click({ position: { x: 60, y: 20 } }); await pg.locator(`${panel} button[aria-label="Add one"]`).click(); await pg.locator(`${panel} button[aria-label="Remove one"]`).click(); });
await step("selected part: change tier and back", async () => { const s = pg.locator(`${panel} select`).first(); const v = await s.inputValue(); const opts = await s.locator("option").evaluateAll((o) => o.map((x) => x.value)); await s.selectOption(opts.find((o) => o !== v)); await pg.waitForTimeout(200); await s.selectOption(v); });
await step("selected part: rename", async () => { const i = pg.locator(`${panel} input[aria-label="Name"]`); await i.fill("Booking API test"); await i.fill("Booking API"); });
await step("selected part: Additional metrics", async () => { await btn("Additional metrics", panel).click(); });
for (let i = 0; i < 4; i++) await step(`select connection ${i + 1}`, async () => { const p = await edgePoint(i); await pg.mouse.click(p.x, p.y); await pg.locator(`${panel} >> text=Behavior`).waitFor({ timeout: 2000 }); });
await step("connection: switch to queued and back", async () => { await btn("Queued", panel).click(); await pg.waitForTimeout(200); await btn("Direct", panel).click(); });
await step("connection: change what it carries and calls per request, then restore", async () => {
  const was = await pg.locator(`${panel} [role=tab][aria-selected=true]`).filter({ hasText: /^(All|Reads|Writes)$/ }).textContent();
  await btn("All", panel).click(); await btn("Reads", panel).click(); await btn(was, panel).click();
  const i = pg.locator(`${panel} input[type=number]`).first(); await i.fill("2"); await pg.waitForTimeout(200); await i.fill("1");
});
await step("click empty canvas returns to overview", async () => { await pg.mouse.click(700, 760); await pg.locator(`${panel} >> text=Cost by component`).waitFor(); });
await step("design is back to $322.15", async () => { await pg.getByText("$322.15/mo").first().waitFor({ timeout: 2000 }); });
await step("workload: open, edit traffic, reset", async () => { await click('[data-tour="workload"] button'); const r = pg.locator("#w-rps"); await r.fill("1200"); await pg.waitForTimeout(200); await r.fill("1000"); });
for (const t of ["Peaks", "Model", "Other costs", "Traffic and limits"]) await step(`workload: ${t} tab`, async () => { await btn(t).click(); });
await step("workload: add and remove an extra cost", async () => { await btn("Other costs").click(); await pg.locator("button").filter({ hasText: /^Add$/ }).click(); await pg.waitForTimeout(200); await pg.locator("button").filter({ hasText: /^✕$/ }).first().click(); });
await step("workload: change peak billing and back", async () => { await btn("Peaks").click(); const s = pg.locator('select:has(option[value="always"])'); await s.selectOption("always"); await s.selectOption("during_peak"); });
await step("workload: profile advanced, production, then standard", async () => { await btn("Model").click(); const s = pg.locator('select:has(option[value="advanced"])'); await s.selectOption("advanced"); await pg.waitForTimeout(300); await s.selectOption("production"); await pg.getByText("Logs per request and service (KB)").waitFor({ timeout: 3000 }); await s.selectOption("standard"); await pg.getByText("Logs per request and service (KB)").waitFor({ state: "detached", timeout: 3000 }); await pg.keyboard.press("Escape"); });
await step("still $322.15 after workload edits", async () => { await pg.getByText("$322.15/mo").first().waitFor({ timeout: 2000 }); });
await step("summary: calculation details", async () => { const all = btn("Details", panel); if ((await all.getAttribute("aria-expanded")) !== "true") await all.click(); await click('[data-tour="prove"]'); await pg.getByText("figures recalculated").waitFor(); });
await step("calculation details: totals only, copy, every figure, close", async () => { await btn("Totals only").click(); await btn("Copy").click(); await btn(/^Every figure$/).click(); await pg.keyboard.press("Escape").catch(() => {}); await pg.mouse.click(20, 880); });
for (const k of ["3×", "5×", "10×"]) await step(`scenarios: surge ${k}`, async () => { await btn("Scenarios", panel).click(); await btn(`${k} traffic`, panel).click(); await pg.locator(`${panel} >> text=resized`).first().waitFor({ timeout: 8000 }); });
await step("surge: view resized on canvas, then back", async () => { await btn("View on canvas", panel).click(); await btn("Back to design").click(); });
await step("surge: view as is, then back", async () => { await btn("View as is", panel).click(); await btn("Back to design").click(); });
await step("surge: open both detail sections", async () => { await btn("Every component", panel).click(); await btn("Extra cost under each billing mode", panel).click(); });
await step("surge: compare", async () => { await btn(/^Compare$/, panel).click(); await btn("Side by side", main).waitFor(); await pg.goBack(); await btn("Extra cost under each billing mode", panel).waitFor(); });
await step("resize a part: compare options", async () => { await btn("Scenarios", panel).click(); await btn("Change a component", panel).click(); await pg.locator(`${panel} button:not([role=tab])`).filter({ hasText: /^Compare$/ }).last().click(); await pg.locator(`${panel} >> text=Larger instance`).waitFor({ timeout: 8000 }); await btn("Full comparison", panel).click(); });
await step("swap a part: try every change", async () => {
  await btn("Scenarios", panel).click(); await btn("Change a component", panel).click(); await btn("Component type", panel).click();
  const s = pg.locator(`${panel} select`).first();
  const opts = await s.locator("option").evaluateAll((o) => o.map((x) => x.value));
  for (const o of opts.slice(0, 6)) { await s.selectOption(o); await btn(/^Run$/, panel).click(); await pg.locator(`${panel} >> text=Before and after`).waitFor({ timeout: 8000 }); }
  await btn("Before and after", panel).click();
});
await step("swap: view on canvas, back", async () => { await btn("View on canvas", panel).click(); await btn("Back to design").click(); });
await step("component failure: what the loss of each one does", async () => { await btn("Scenarios", panel).click(); await btn("Component failure", panel).click(); await pg.locator(`${panel} [data-testid^="loss-"]`).nth(3).waitFor(); });
await step("compare: save a version, then see the table", async () => { await nav("Compare"); await btn("Save this version", main).click(); await btn("Side by side", main).waitFor(); await pg.locator(`${main} table`).first().waitFor(); });
await step("compare: the same design on Azure", async () => { await pg.locator(main).getByText("a month on Azure").waitFor(); await nav("Editor"); });
await step("AI: ask a question", async () => { await btn("AI Advisor", panel).click(); await pg.waitForTimeout(300); const t = pg.locator(`${panel} input[type=text], ${panel} input:not([type])`).first(); await t.fill("Why is the Booking API the most expensive part?"); await pg.locator(`${panel} button[type=submit]`).click(); await pg.waitForTimeout(3000); await pg.locator(`${panel} >> text=Why is the Booking API the most expensive part?`).first().waitFor(); });
await step("optimize: find the lowest-cost design", async () => { await btn("Optimize", panel).click(); await btn("Find the lowest-cost design", panel).click(); await btn(/^Find the lowest-cost design$/, panel).click(); await pg.locator(`${panel} >> text=Search history`).waitFor({ timeout: 20000 }); });
await step("AI: turn a requirement into limits", async () => { await btn("AI Advisor", panel).click(); await btn("Set limits from text", panel).click(); const t = pg.getByLabel("Requirement in your own words"); await t.fill("Bookings must never be double-sold."); await btn("Find the rules in this text", panel).click(); await pg.waitForTimeout(800); await t.fill(""); });
await step("AI: report", async () => { await btn("AI Advisor", panel).click(); await btn("Decision report", panel).click(); await pg.waitForTimeout(500); });
await step("AI: how an answer was checked, and the check on another text", async () => { await btn("AI Advisor", panel).click(); await btn("How this was checked", panel).click(); const w = '[role="dialog"]'; await pg.locator(`${w} >> text=recorded steps`).first().waitFor(); await btn("Try the check on your own text", w).click(); await pg.locator(`${w} textarea`).waitFor(); await pg.keyboard.press("Escape"); });
await step("stress test: open, drag, play, close", async () => { await click('[data-tour="stress"]'); const r = pg.locator('input[type=range]'); await r.fill("4"); await pg.waitForTimeout(600); await btn("Play 1× to 10×").click(); await pg.waitForTimeout(6000); await pg.locator("text=Suggested fix").first().waitFor({ timeout: 8000 }); await btn("View fixed design").click(); await click('button[aria-label="Close the stress test"]'); });
await step("stress test: apply fix", async () => { await click('[data-tour="stress"]'); await pg.locator('input[type=range]').fill("5"); await pg.locator("text=Suggested fix").first().waitFor({ timeout: 8000 }); await btn("Apply fix").click(); });
await step("panel: widen, narrow, hide, show", async () => { await btn("Scenarios", panel).click(); await btn("Change a component", panel).click(); await click('button[aria-label="Widen the panel"]'); await click('button[aria-label="Narrow the panel"]'); await click('button[aria-label="Hide the panel"]'); await click('button[title="Show the side panel"]'); });
await step("new design: from a description", async () => { await nav("My designs"); await btn("New design", main).click(); await pg.locator(`${main} textarea`).fill("A booking site with 2,000 requests per second, 90% reads, a cache and a database."); await btn("Draft architecture", main).click(); const use = pg.locator(`${main} button`, { hasText: /design/i }).last(); await use.waitFor(); await pg.waitForTimeout(3000); });
for (const s of ["Booking marketplace", "Data pipeline", "Multi-tenant SaaS", "Flash-sale checkout", "cache beside the database"]) await step(`my designs: open the example ${s}`, () => example(s));
await step("top bar: the verdict opens the reasons", async () => { await btn("Optimize", panel).click(); await pg.locator(`${bar} button[aria-label$="see why"]`).click(); await pg.locator(`${panel} [aria-label="Checks"]`).waitFor(); });
await step("download the design file", async () => { await btn("Download", bar).click(); const [d] = await Promise.all([pg.waitForEvent("download"), btn("Design file", bar).click()]); if (!(await d.path())) throw new Error("no file"); });
await step("download the picture", async () => { await btn("Download", bar).click(); const [d] = await Promise.all([pg.waitForEvent("download", { timeout: 15000 }), btn("Picture", bar).click()]); if (!(await d.path())) throw new Error("no file"); });
await step("share: copy a link", async () => { await btn("Share", bar).click(); await pg.getByRole("status").filter({ hasText: "Link copied" }).waitFor(); });
await step("import the design file back", async () => { const f = "/tmp/sc-import.json"; fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(Buffer.from(hash.slice(8), "base64").toString()), name: "Imported W1" })); const [c] = await Promise.all([pg.waitForEvent("filechooser"), importFile()]); await c.setFiles(f); await pg.getByText("$322.15/mo").first().waitFor({ timeout: 3000 }); });
const pick = async (name, text, open) => { const f = path.join("/tmp", name); fs.writeFileSync(f, text); const [c] = await Promise.all([pg.waitForEvent("filechooser"), open()]); await c.setFiles(f); };
await step("my designs: the imported one is there; duplicate, delete, undo", async () => {
  await nav("My designs"); const cards = pg.locator(`${main} ul[aria-label="Designs"] > li`), card = cards.filter({ hasText: "Imported W1" }).first(); await card.waitFor(); const k = await cards.count();
  await btn(/^Duplicate$/, `${main} li:has-text("Imported W1")`).click(); await cards.filter({ hasText: "(copy)" }).waitFor();
  await pg.getByRole("button", { name: "Delete Imported W1 (copy)" }).click(); await pg.waitForTimeout(200); if ((await cards.count()) !== k) throw new Error("not deleted");
  await pg.getByRole("status").getByRole("button", { name: "Undo" }).click(); await pg.waitForTimeout(200); if ((await cards.count()) !== k + 1) throw new Error("not brought back");
});
await step("my designs: compare one with the open design, then Back", async () => { await pg.getByRole("button", { name: "Compare Imported W1 (copy)" }).click(); await btn("Side by side", main).waitFor(); await pg.goBack(); await pg.locator(`${main} h1`, { hasText: "My designs" }).waitFor(); });
await step("my designs: download all", async () => { const [d] = await Promise.all([pg.waitForEvent("download"), btn("Download all", main).click()]); const all = JSON.parse(fs.readFileSync(await d.path(), "utf8")); if (!all.designs.some((x) => x.arch.name === "Imported W1")) throw new Error("the design is not in it"); await pg.getByText("Last backup: today").waitFor(); });
await step("every page opens from its own address, and has one main heading", async () => { for (const p of ["designs", "new", "compare", "report", "help"]) { const res = await pg.goto(BASE + p); if (res.status() !== 200) throw new Error(`${p}: ${res.status()}`); await pg.locator(`${main} h1`).waitFor(); } await nav("Editor"); await pg.getByText("$322.15/mo").first().waitFor(); });
await step("import a Compose file and read what it assumed", async () => {
  await pick("sc-compose.yml", "services:\n  web: { image: nginx, depends_on: [api] }\n  api: { build: ., environment: { DB: 'postgres://db/x' } }\n  db: { image: 'postgres:16' }\n", importFile);
  await pg.getByText("3 components and 2 connections").waitFor(); await btn("View the design").click(); await pg.waitForSelector(".react-flow__node");
});
await step("calibrate from metrics", async () => {
  const rows = ["time,node,metric,value"];
  for (let i = 0; i < 200; i++) { const r = 100 + 80 * Math.sin(i / 9); rows.push(`${1.7e9 + i * 60},api1,rps,${r}`, `${1.7e9 + i * 60},api1,cpu,${r / 2}`); }
  await btn("Optimize", panel).click(); await btn("Review a running system", panel).click(); await btn("Import your running system", panel).click(); await btn("Calibrate from metrics", panel).click();
  const api = await pg.locator("[role=dialog] code", { hasText: /^api|^svc|^c/ }).last().textContent();
  await pick("sc-metrics.csv", rows.join("\n").replaceAll("api1", api), () => pg.getByText("Choose a metrics file").click());
  await pg.getByText("200 req/s").first().waitFor(); await btn("Use these capacities").click(); await pg.getByText("now uses your measured capacities").waitFor();
});
await step("advise: review a system from its metrics and make the safe fixes", async () => {
  await example("Booking marketplace"); await btn("Optimize", panel).click(); await btn("Review a running system", panel).click(); await btn("Import your running system").click();
  const ids = await pg.locator(`${panel} ol code`).allTextContents(); const api = ids.find((x) => /^api/.test(x)); if (!api) throw new Error("no part ids listed");
  await pick("sc-seen.csv", ["time,node,metric,value", ...Array.from({ length: 50 }, (_, i) => `${1.7e9 + i * 60},${api},cpu,8`)].join("\n"), () => pg.getByText("Add metrics", { exact: true }).click());
  await pg.getByText("Judged on measurements of 1 component").waitFor();
  await pg.locator('[aria-label="Findings"] button').first().click(); await pg.getByText("Action:").first().waitFor();
  await btn("Make the safe fixes").click(); await pg.getByRole("status").filter({ hasText: "fixes made" }).waitFor();
});
await step("advise: undo brings the measurements back", async () => { await click('button[title^="Undo"]'); await pg.getByText("Judged on measurements of 1 component").waitFor(); });
await step("advise: a metrics file that does not fit is explained", async () => { await pick("sc-bad.csv", "time,node,metric,value\n0,nowhere,cpu,5\n", () => pg.getByText("Add metrics", { exact: true }).click()); await pg.getByText("Not in the design: nowhere").waitFor(); });
await step("advise: fit a budget and use the design", async () => {
  await btn("Optimize", panel).click(); await btn("Fit a budget", panel).click(); await pg.getByLabel("Budget a month").first().fill("5000"); await btn("Find the best design").click();
  await pg.getByText("Recommended").waitFor({ timeout: 15000 }); await btn("Use this design").click(); await pg.getByText("Now on the").waitFor();
});
await step("import an AWS export and land on its review", async () => {
  const lb = "arn:aws:elasticloadbalancing:x:1:loadbalancer/app/shop/1", stat = (v) => ({ avg: v, p99: v, max: v });
  await pick("sc-aws.json", JSON.stringify({ systemcraftExport: 1, takenOn: "2026-01-01", days: 14, loadBalancers: [{ arn: lb, name: "shop", type: "application", dns: "", zones: 2 }], services: [{ name: "web", cluster: "main", desired: 4, cpu: 1, arm: false, balancers: [lb], groups: ["a"] }], databases: [{ name: "orders", type: "db.m7g.large", multiAz: false, storageGb: 100, aurora: false, copies: 1, backupDays: 0, public: true, encrypted: true, groups: ["b"] }], accepts: { b: ["a"] }, measured: { [`lb:${lb}`]: { rps: stat(200) }, "service:main/web": { cpu: stat(12) } }, missing: [] }), importFile);
  await pg.getByText("3 components and 2 connections").waitFor(); await btn("View the design").click();
  await pg.getByText("orders is not backed up").waitFor(); await pg.getByText("orders can be reached from the internet").waitFor();
});
await step("report: shows the picture and copies its link", async () => { await nav("Report"); await pg.locator(`${main} img`).waitFor({ timeout: 10000 }); await btn("Copy link", main).click(); await pg.getByRole("status").filter({ hasText: "open this report" }).waitFor(); await nav("Editor"); });
await step("add menu: add every core component type", async () => { await click('[data-tour="add"]'); const items = pg.locator('[data-tour="add"] + div button, [data-tour="add"] ~ div [draggable="true"]'); const k = await items.count(); for (let i = 0; i < k; i++) { await click('[data-tour="add"]').catch(() => {}); const it = pg.locator('[data-tour="add"] ~ div [draggable="true"]').nth(i); if (await it.count()) await it.click(); } await pg.keyboard.press("Escape"); });
await step("delete a component with the keyboard", async () => { await pg.locator(".react-flow__node").last().click({ position: { x: 60, y: 20 } }); await pg.keyboard.press("Delete"); });
await step("new empty design", async () => { await nav("My designs"); await btn("New design", main).click(); await btn("Blank canvas", main).click(); await pg.getByText("An empty design").waitFor(); });
const next = () => pg.locator('[role="dialog"] button', { hasText: /Next|Done/ }).click();
await step("guided tour: all 5 steps", async () => { await example("Booking marketplace"); await nav("Help"); await btn("Take the tour", main).click(); for (let i = 0; i < 5; i++) { await pg.waitForTimeout(500); await next(); } if (await pg.locator('[role="dialog"]').count()) throw new Error("the tour did not end"); });
await step("guided tour: skip", async () => { await nav("Help"); await btn("Take the tour", main).click(); await next(); await pg.waitForTimeout(300); await pg.locator('[role="dialog"] button', { hasText: "Skip tour" }).click(); });
await step("first visit: the welcome card offers a way in, and stays away once used", async () => {
  const c = await b.newContext({ viewport: { width: 1440, height: 900 } }), p = await c.newPage();
  await p.goto(BASE); const card = p.locator('[data-testid="welcome"]'); await card.waitFor({ timeout: 6000 });
  await card.getByRole("button", { name: "Describe a system" }).click(); await p.getByRole("button", { name: "Draft architecture" }).waitFor({ timeout: 6000 });
  await p.goto(BASE); await p.waitForSelector(".react-flow__node"); await p.waitForTimeout(500); if (await card.count()) throw new Error("the card came back"); await c.close();
});

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} steps passed`);
fs.writeFileSync("/tmp/systemcraft-e2e-results.json", JSON.stringify(results, null, 2));
process.exitCode = failed.length ? 1 : 0;
await b.close();
