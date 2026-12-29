// Checks every screen against WCAG 2.2 A and AA with axe, on a desktop and on a phone:
//   node e2e/a11y-check.mjs http://127.0.0.1:8080/     (against a server without an AI key)
// axe finds about half of all accessibility faults. Keyboard use and wording still need a person.
import fs from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const axe = fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const BASE = process.argv[2] ?? "http://127.0.0.1:8080/";
const b = await chromium.launch({ executablePath: process.env.CHROME_PATH });

const panel = '[data-tour="panel"]', bar = '[data-tour="bar"]', main = "main.sc-scroll"; // main: every page but the editor
let screens = 0;
const faults = new Map();

async function run(size, viewport) {
  const ctx = await b.newContext({ viewport, reducedMotion: "reduce" });
  let pg;
  const btn = (text, scope = "body") => pg.locator(`${scope} :is(button,[role=tab])`).filter({ hasText: text }).first();
  const fresh = async (tour = "1") => { await pg?.close(); pg = await ctx.newPage(); pg.setDefaultTimeout(8000); if (tour) await pg.addInitScript(() => localStorage.setItem("systemcraft.tour.v1", "1")); await pg.goto(BASE); await pg.waitForSelector(".react-flow__node"); await pg.waitForTimeout(300); };
  const nav = (page) => pg.locator("nav a", { hasText: page }).click();
  const look = async (screen) => {
    await pg.waitForTimeout(250);
    // not through a script tag: the page's own policy refuses those
    await pg.evaluate(axe);
    const { violations } = await pg.evaluate(async () => {
      const r = await globalThis.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"], rules: { "target-size": { enabled: true } }, resultTypes: ["violations"], elementRef: true });
      return { violations: r.violations.map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.map((n) => ({ html: n.html, why: (n.any[0] ?? n.all[0] ?? n.none[0])?.message, canvas: !!n.element?.closest(".react-flow") })) })) };
    });
    screens++;
    for (const v of violations) for (const n of v.nodes) {
      // The canvas zooms, so its targets can be any size: every figure on a card is also in the panel, at full size.
      // A menu that lies over other controls is meant to.
      if (v.id === "target-size" && (n.canvas || /obscured/.test(n.why ?? ""))) continue;
      const key = `${v.id}: ${n.html.slice(0, 170)}`, why = n.why ?? v.help;
      if (!faults.has(key)) faults.set(key, { why, at: [] });
      faults.get(key).at.push(`${size} ${screen}`);
    }
  };
  /** a screen that cannot be reached is a fault too: it would otherwise pass unseen */
  const screen = async (name, open) => { try { await open(); await look(name); } catch (e) { faults.set(`not reached: ${size} ${name}`, { why: e.message.split("\n")[0], at: [] }); await fresh(); } };
  const tab = async (name) => { if (!(await pg.locator(panel).count())) await pg.locator('button[title="Show the side panel"]').click(); await btn(name, panel).click(); };

  /** on a phone the panel covers the canvas */
  const clear = async () => { const hide = pg.locator('button[aria-label="Hide the panel"]'); if (size === "phone" && (await hide.count())) await hide.click(); };

  await fresh(null);
  await screen("welcome", async () => { await pg.locator('[data-testid="welcome"]').waitFor(); });
  await fresh();
  await screen("summary", async () => { await tab("Summary"); });
  await screen("summary details", async () => { await btn("Details", panel).click(); for (const t of ["Every component", "Cost details", "Price rows used", "Reliability", "Diagnostics"]) await btn(t, panel).click(); });
  await screen("calculation details", async () => { await pg.locator('[data-tour="prove"]').click(); await pg.getByText("figures recalculated").waitFor(); });
  await fresh();
  await screen("figure", async () => { await pg.locator(`${bar} button`).filter({ hasText: "$" }).first().click(); await pg.getByText("How this was calculated").waitFor(); });
  await fresh();
  await clear();
  await screen("component", async () => { await pg.locator(".react-flow__node").nth(1).click(); await btn("Additional metrics", panel).click(); });
  await screen("help text", async () => { const i = pg.locator(`${panel} button[aria-label^="About"]`).first(); await i.scrollIntoViewIfNeeded(); await pg.waitForTimeout(400); /* scrolling closes it */ await i.click(); await pg.locator('[role="tooltip"]').waitFor(); });
  await fresh();
  for (const t of ["Traffic and limits", "Peaks", "Model", "Other costs"]) await screen(`workload: ${t}`, async () => { if (!(await btn("Peaks").count())) await pg.locator('[data-tour="workload"] button').first().click(); await btn(t).click(); });
  await fresh();
  await screen("add menu", async () => { await pg.locator('[data-tour="add"]').click(); });
  await fresh();
  await screen("download menu", async () => { await btn("Download", bar).click(); });
  await fresh();
  await screen("AI settings", async () => { await pg.locator('header button[aria-label="AI settings"]').click(); await pg.locator("[role=dialog]").waitFor(); });
  await fresh();
  await screen("metrics import", async () => { await tab("Optimize"); await btn("Review a running system", panel).click(); await btn("Import your running system", panel).click(); await btn("Calibrate from metrics", panel).click(); await pg.locator("[role=dialog]").waitFor(); });
  await fresh();
  await screen("my designs, empty", async () => { await nav("My designs"); await pg.getByText("No designs yet").waitFor(); });
  await screen("new design", async () => { await btn("New design", main).click(); await pg.locator(`${main} textarea`).waitFor(); });
  await screen("drafted design", async () => { await btn("Use example", main).click(); await btn("Draft architecture", main).click(); await pg.waitForTimeout(4000); });
  await fresh();
  await screen("my designs", async () => { await pg.getByLabel("Design name").fill("Shop"); await pg.waitForTimeout(400); await nav("My designs"); await pg.getByText("Open now").waitFor(); });
  await screen("my designs, after deleting", async () => { await pg.getByRole("button", { name: "Duplicate Shop" }).click(); await pg.getByRole("button", { name: "Delete Shop (copy)" }).click(); await pg.getByRole("status").getByRole("button", { name: "Undo" }).waitFor(); });
  await screen("compare", async () => { await nav("Compare"); await pg.getByLabel("Add a design").selectOption({ index: 2 }); await btn("Save this version", main).click(); await pg.waitForTimeout(500); });
  await screen("report", async () => { await nav("Report"); await pg.locator(`${main} img`).waitFor({ timeout: 10000 }); });
  await screen("help", async () => { await nav("Help"); await pg.locator(`${main} h1`).waitFor(); });
  await fresh();
  await screen("scenarios", async () => { await tab("Scenarios"); });
  await screen("traffic growth", async () => { await btn("3× traffic", panel).click(); await pg.locator(`${panel} >> text=resized`).first().waitFor(); });
  for (const t of ["Change a component", "Component failure"]) await screen(t, async () => { await tab("Scenarios"); await btn(t, panel).click(); await pg.waitForTimeout(600); });
  await screen("change the type", async () => { await tab("Scenarios"); await btn("Change a component", panel).click(); await btn("Component type", panel).click(); });
  await screen("optimize", async () => { await tab("Optimize"); });
  await screen("lowest cost", async () => { await btn("Find the lowest-cost design", panel).click(); await btn(/^Find the lowest-cost design$/, panel).click(); await pg.locator(`${panel} >> text=Search history`).waitFor({ timeout: 25000 }); await btn("Search history", panel).click(); await btn(/^Requirements/, panel).click(); });
  await screen("budget", async () => { await tab("Optimize"); await btn("Fit a budget", panel).click(); await pg.getByLabel("Budget a month").first().fill("5000"); await btn("Find the best design").click(); await pg.getByText("Recommended").waitFor({ timeout: 20000 }); });
  await screen("review", async () => { await tab("Optimize"); await btn("Review a running system", panel).click(); await btn("Import your running system").click(); await pg.waitForTimeout(800); });
  await screen("AI Advisor", async () => { await tab("AI Advisor"); });
  await screen("AI answer", async () => { await pg.locator(`${panel} input[type=text], ${panel} input:not([type])`).first().fill("Would NoSQL handle a 3x surge?"); await pg.locator(`${panel} button[type=submit]`).click(); await pg.locator(`${panel} table`).first().waitFor({ timeout: 25000 }); });
  for (const t of ["Set limits from text", "Decision report"]) await screen(t, async () => { await tab("AI Advisor"); await btn(t, panel).click(); });
  await screen("how it was checked", async () => { await tab("AI Advisor"); await btn("How this was checked", panel).click(); await btn("Try the check on your own text", "[role=dialog]").click(); await pg.locator("[role=dialog] textarea").waitFor(); });
  await fresh();
  await screen("stress test", async () => { await clear(); await pg.locator('[data-tour="stress"]').click(); await pg.locator("input[type=range]").fill("5"); await pg.locator("text=Suggested fix").first().waitFor(); });
  await fresh();
  await screen("tour", async () => { await nav("Help"); await btn("Take the tour", main).click(); await pg.waitForTimeout(500); });
  await fresh();
  await screen("empty design", async () => { await nav("My designs"); await btn("New design", main).click(); await btn("Blank canvas", main).click(); await pg.getByText("An empty design").waitFor(); });
  for (const p of ["guide", "limits", "privacy"]) await screen(`${p} page`, async () => { await pg.goto(`${BASE}${p}.html`); await pg.locator("h1").waitFor(); });
  await ctx.close();
}

await Promise.all([run("desktop", { width: 1440, height: 900 }), run("phone", { width: 390, height: 844 })]);
await b.close();
for (const [k, f] of [...faults].sort()) console.log(`FAIL  ${k}\n      ${f.why.replace(/\s+/g, " ").slice(0, 220)}${f.at.length ? `\n      on ${[...new Set(f.at)].slice(0, 4).join(", ")}${f.at.length > 4 ? `, and ${f.at.length - 4} more` : ""}` : ""}`);
console.log(`\n${screens} screens checked, ${faults.size} fault(s)`);
process.exit(faults.size || !screens ? 1 : 0);
