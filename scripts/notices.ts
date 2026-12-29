// Writes the notices of everything SystemCraft ships that others made: the packages the web app, the server and the
// command line use (not the ones that only build and test them), the font and the word list.
//
//   npm run notices             writes apps/web/public/THIRD-PARTY-NOTICES.txt
//   npm run notices -- --check  fails when that file is out of date, or a package has no license we accept
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, ".."), out = join(root, "apps/web/public/THIRD-PARTY-NOTICES.txt");
/** All of them let us ship the package in a product under the MIT License, with its own notice. A new one is a decision for a person. */
const ACCEPTED = new Set(["MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "BlueOak-1.0.0", "OFL-1.1", "0BSD", "Unlicense", "CC0-1.0"]);
/** Packages that name their license and leave its text out: whose copyright it is, from their own readme or repository. */
const HOLDER: Record<string, string> = {
  "abstract-logging": "James Sumners", "pg-types": "2014 Brian M. Carlson", pgpass: "2013-2016 Hannes Hörl",
  "react-compiler-runtime": "Meta Platforms, Inc. and affiliates", standardwebhooks: "Standard Webhooks",
};
const mit = (holder: string) => `MIT License

Copyright (c) ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

interface Locked { version?: string; license?: string; dev?: boolean; link?: boolean }
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")) as { packages: Record<string, Locked> };
const problems: string[] = [], byText = new Map<string, Set<string>>();
for (const [path, p] of Object.entries(lock.packages)) {
  if (!path.includes("node_modules/") || p.link || p.dev) continue;
  const name = path.split("node_modules/").pop()!, dir = join(root, path);
  if (!p.license || !ACCEPTED.has(p.license)) { problems.push(`${name}@${p.version}: license "${p.license ?? "none"}" is not on the accepted list in scripts/notices.ts`); continue; }
  if (!existsSync(dir)) { problems.push(`${name}@${p.version}: not installed, run npm ci`); continue; }
  const files = readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice)/i.test(f)).sort();
  const text = files.map((f) => readFileSync(join(dir, f), "utf8").replace(/\r\n/g, "\n").trim()).join("\n\n") || (p.license === "MIT" && HOLDER[name] ? mit(HOLDER[name]) : "");
  if (!text) { problems.push(`${name}@${p.version}: has no license text. Find the copyright holder and add it to HOLDER in scripts/notices.ts`); continue; }
  byText.set(text, (byText.get(text) ?? new Set()).add(`${name} ${p.version} (${p.license})`));
}
if (problems.length) { console.error(problems.join("\n")); process.exit(1); }

const line = "=".repeat(80);
const parts = [...byText].map(([text, names]) => ({ names: [...names].sort(), text })).sort((a, b) => (a.names[0] < b.names[0] ? -1 : 1));
parts.push({ names: ["English word list from SCOWL, http://wordlist.aspell.net (shortened, in the server)"], text: readFileSync(join(root, "scripts/licenses/scowl.txt"), "utf8").trim() });
const body = `SystemCraft includes work by other people. These are their notices.\n\n${parts.map((p) => `${line}\n${p.names.join("\n")}\n${line}\n\n${p.text}\n`).join("\n")}`;
const count = [...byText.values()].reduce((n, s) => n + s.size, 0);
if (process.argv.includes("--check")) {
  if (!existsSync(out) || readFileSync(out, "utf8") !== body) { console.error("apps/web/public/THIRD-PARTY-NOTICES.txt is out of date: run npm run notices"); process.exit(1); }
  console.log(`Notices are current: ${count} packages, all under accepted licenses.`);
} else { mkdirSync(dirname(out), { recursive: true }); writeFileSync(out, body); console.log(`Wrote the notices of ${count} packages (${Math.round(body.length / 1024)} KB).`); }
