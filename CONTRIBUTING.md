# Contributing

Thank you for helping. A report of an estimate that differs from a real bill is as welcome as code.

## Set up

You need Node.js 22 or newer.

```bash
npm ci
npm run dev:server    # the API on http://localhost:8080
npm run dev:web       # the page on http://localhost:5173
```

No key and no account are needed: the AI features answer from code without a key.

## Rules that the tests hold you to

- **The golden figures do not move.** The `standard` profile gives the reference figures in [docs/RELIABILITY.md](docs/RELIABILITY.md) exactly. `reference/aws-component-price-chart.csv` stays as it is.
- **The engine is pure.** Nothing in `packages/engine` reads a clock, a network or a random number, so the browser and the server always agree.
- **The AI cites, the engine computes.** Every number in an AI answer is a token that code checks and fills in.
- **Prices come from the public price lists,** by `npm run prices`, never by hand.

[docs/DESIGN.md](docs/DESIGN.md) explains the whole system, with every formula.

## Before a pull request

```bash
npm run typecheck && npm test && npm run build && npm run eval && npm run eval:ai && npm run notices -- --check
```

For a change people see, also run the browser check against a local build:

```bash
npm install --no-save playwright-core && npx playwright-core install chromium
export CHROME_PATH=$(node -p "require('playwright-core').chromium.executablePath()")
npm start &
node e2e/browser-check.mjs http://127.0.0.1:8080/
node e2e/a11y-check.mjs http://127.0.0.1:8080/      # WCAG 2.2 AA, every screen
node e2e/backup-check.mjs http://127.0.0.1:8080/    # download, restore, and the crash screen
```

For a change to `deploy/`, run `bash e2e/vm-check.sh`, which needs Docker.

`npm run eval:ai -- --live` calls the real AI provider and costs money. Nothing else here does.

- Keep a pull request to one subject, and say why it is needed.
- Add a test that fails without your change.
- Write a short commit message that says what changed.
- Add a line to `CHANGELOG.md` when people will notice the change.
- A new package needs a license that `scripts/notices.ts` accepts.

By contributing you agree that your work is licensed under the [MIT License](LICENSE).
