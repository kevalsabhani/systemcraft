# SystemCraft: notes for agents

## Commits

Write commit messages that are clear and concise: a short subject saying what changed, and a body only when the reason isn't obvious. End the message there, with no Co-Authored-By or other attribution trailer.

## Ground rules

- **Golden numbers are fixed.** The `standard` profile must reproduce the base price chart exactly: the golden W1 is FEASIBLE, $322.15, 127.09 ms, and `npm run eval` must report golden 28/28 and advisor grounded 12/12. Leave `reference/aws-component-price-chart.csv` as it is; the golden results were worked from it. AWS prices for the `production` profile are in `packages/knowledge/src/aws-prices.json`, refreshed by `npm run prices`.
- **The engine stays pure.** `packages/engine` uses no clock, randomness, network or LLM. Seeded draws come from the run hash, as `confidence.ts` does. The browser and the server must give identical figures.
- **The AI cites, the engine computes.** Every number in AI prose is a token that the grounding gate checks. A new LLM feature goes through the gate, and every JSON schema sent to the model must pass `packages/orchestrator/test/schemas.test.ts`.
- **AI credits are scarce.** Ask the user before any call that spends LLM credits: AI requests that carry a real API key, or `eval:ai -- --live`. Test AI paths with `npm run eval:ai` (a stand-in model, free; its `--live` option spends credits) and the fake-provider tests in `packages/orchestrator/test/`. `e2e/browser-check.mjs` calls the AI routes, so run it only against a server without a key.
- **Secrets stay unseen.** Credentials of servers and services live outside the repo, such as in `~/.env`. Read them only inside commands, never print them, and keep them out of the repo.

## Before saying it works

`npm test`, `npm run typecheck`, `npm run build`, `npm run eval` and `npm run eval:ai` all pass. For UI changes, also run `e2e/browser-check.mjs` (83 steps) and `e2e/a11y-check.mjs` (WCAG 2.2 AA, 86 screens) against a local build. For saving, backup or the crash screen, run `e2e/backup-check.mjs` (7 steps). For accounts or teams, run `npx tsx e2e/accounts-check.ts` (12 steps; needs `CHROME_PATH`). For AI settings or AI messages, run `npx tsx e2e/ai-key-check.ts` (11 steps; a stand-in provider, free).

## Where to look

- `docs/DESIGN.md`: the as-built design, with every formula and a build order.
- `docs/RELIABILITY.md`: how far to trust the numbers, and the accuracy roadmap.
- `docs/OPERATIONS.md`, `SECURITY.md`, `docs/INTEGRATIONS.md`: runbooks, data and controls, and the command line.
- `docs/RELEASING.md`: the public copy, GitHub settings and the steps of a release.
- `DEPLOY.md`: deploying to Render with `render.yaml`, or to a VM with `deploy/setup.sh --zip`. The setup keeps `/etc/systemcraft`. After a change to `deploy/`, run `bash e2e/vm-check.sh` (35 steps, in containers).
