// What the example designs cost a month with the prices in this checkout, as a table. The scheduled price check runs it
// before and after it writes new prices, so that a reviewer sees what a change does.
//   npx tsx scripts/example-costs.ts
import { EXAMPLES, runEngine } from "../packages/engine/src/index";

console.log("| Example | Cost a month | Meets its limits |\n|---|---|---|");
for (const e of EXAMPLES) { const r = runEngine(e.build()); console.log(`| ${e.label} | $${r.monthlyCost.value!.toFixed(2)} | ${r.verdict === "FEASIBLE" ? "yes" : "no"} |`); }
