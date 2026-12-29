// The crash screen, and a backup taken in one browser and restored in another. Against a running server:
//   CHROME_PATH=/path/to/chrome node e2e/backup-check.mjs [url] [folder for screenshots]
import playwright from "playwright-core";
import fs from "node:fs";
const url = process.argv[2] || "http://127.0.0.1:8080/", out = process.argv[3];
const b = await playwright.chromium.launch({ executablePath: process.env.CHROME_PATH });
const say = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) process.exitCode = 1; };
const open = async () => { const p = await (await b.newContext({ viewport: { width: 1200, height: 800 }, acceptDownloads: true })).newPage(); await p.goto(url); await p.getByText("Estimated cost").first().waitFor(); return p; };
const file = async (p, press) => { const [d] = await Promise.all([p.waitForEvent("download", { timeout: 6000 }), press()]); return d; };
const designs = (p) => p.locator("nav a", { hasText: "My designs" }).click();

const a = await open();
await a.getByLabel("Design name").fill("Shop"); await designs(a);
const d = await file(a, () => a.getByRole("button", { name: "Download all" }).click());
const path = `/tmp/${d.suggestedFilename()}`; await d.saveAs(path);
const back = JSON.parse(fs.readFileSync(path, "utf8"));
say(back.systemcraftBackup === 1 && back.designs?.[0]?.arch.name === "Shop", `downloads ${d.suggestedFilename()}`);

const c = await open();
back.designs[0].arch.workload.rps = 4321; back.designs[0].arch.name = "Restored one"; back.current = back.designs[0].arch; fs.writeFileSync(path, JSON.stringify(back));
await designs(c); await c.locator('main.sc-scroll input[type="file"]').last().setInputFiles(path);
await c.getByRole("listitem").filter({ hasText: "Restored one" }).waitFor({ timeout: 6000 }).then(() => say(true, "restores it in another browser"), () => say(false, "restores it in another browser"));
if (out) await c.screenshot({ path: `${out}/restored.png` });
await c.reload(); say(await c.getByRole("listitem").filter({ hasText: "Restored one" }).waitFor({ timeout: 6000 }).then(() => true, () => false), "still there after a reload");

const e = await open();
await e.evaluate(() => { const bad = () => { throw new Error("forced for the test"); }; Array.prototype.filter = bad; });
await e.getByRole("button", { name: /Stress test/ }).click().catch(() => {});
await e.locator(".react-flow__node").nth(1).click({ timeout: 3000 }).catch(() => {});
if (!(await e.getByRole("alert").filter({ hasText: "Something went wrong" }).count())) await e.getByRole("button", { name: "Scenarios" }).first().click({ timeout: 3000 }).catch(() => {});
await e.getByText("Something went wrong on this page").waitFor({ timeout: 6000 }).then(() => say(true, "shows the crash screen"), () => say(false, "shows the crash screen"));
await e.locator("summary").click().catch(() => {});
if (out) await e.screenshot({ path: `${out}/crash.png` });
const text = await e.locator("pre").innerText().catch(() => "");
say(/SystemCraft \d/.test(text) && !/nodes|sk-ant/.test(text), "the details hold the version, not the design");
say(!!(await file(e, () => e.getByRole("button", { name: "Download all designs" }).click()).catch(() => null)), "designs can be downloaded from it");
await file(e, () => e.getByRole("button", { name: /start with an example/ }).click()).catch(() => null);
await e.getByText("Estimated cost").first().waitFor({ timeout: 9000 }).then(() => say(true, "starts again with an example"), () => say(false, "starts again with an example"));
await b.close();
