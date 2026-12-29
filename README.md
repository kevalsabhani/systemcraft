<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/logo/logo-on-dark.svg">
  <img src="docs/logo/logo-on-light.svg" alt="SystemCraft" width="340">
</picture>

# SystemCraft

**Draw a cloud system, and see what it carries, what it costs and what breaks first.**

SystemCraft turns an architecture drawing into figures: the monthly cost at AWS list prices, the latency of each route, how full every component is, and how much traffic the design takes before something gives. Change a part and the figures follow at once.

It is for the decision before you build: which database, how many replicas, one zone or two, and what three times the traffic would cost.

> **Beta.** Estimates have not been compared with real AWS bills yet. Use them to compare designs, not as a quote. See [Known limits](#known-limits).

## What it does

- **Estimate.** 30 kinds of component, from load balancers and databases to queues, vector stores and AI models. Cost, latency and load for each.
- **Test.** More traffic, a component that fails, another size, another AWS region, or Azure's prices for the same quantities.
- **Optimize.** Finds the lowest-cost design that meets your limits, or the safest one that fits a budget.
- **Review.** Reads a system you already run, from Terraform, Docker Compose or an AWS export, and lists what to fix first.
- **Explain.** Every figure opens to its arithmetic and its price. The AI advisor may only quote figures that the engine worked out, and code checks each one.

## Try it

**In your browser:** the demo at [systemcraft-26sx.onrender.com](https://systemcraft-26sx.onrender.com). Designs stay in your browser. It can be away or change at any time, so run your own copy for real work.

**On your machine,** with Docker:

```bash
docker run --rm -p 127.0.0.1:8080:8080 ghcr.io/kevalsabhani/systemcraft:1.0.0-beta.1      # then open http://localhost:8080
```

**From the source,** with Docker or with Node.js 22 or newer:

```bash
docker compose up -d                    # also runs every test the first time, so it takes a few minutes
npm ci && npm run build && npm start    # without Docker
```

Nothing else is needed: no account, no key, no cloud access.

**For AI answers in the model's own words,** add your own Anthropic API key in AI settings. It stays in your browser, and passes through the server only during your own AI requests. Without a key, those answers are built by code. Set a spending limit for the key in the Anthropic Console, and a daily limit in the app.

**To put it online,** see [DEPLOY.md](DEPLOY.md): a demo on Render, or one script for an Ubuntu or Debian server, with HTTPS.

## Known limits

- **Estimates, not quotes.** On-demand list prices for `us-east-1`, checked twice a month. Every estimate says what it leaves out: backups, support plans, taxes and discounts among them.
- **Not yet compared with real bills.** [docs/RELIABILITY.md](docs/RELIABILITY.md) says how far to trust each figure. If your bill differs, [tell us](../../issues/new/choose).
- **Capacity is an assumption** until you give it your own measurements. The app shows how likely a design still works when capacity is 20% off.
- **Designs live in your browser.** Clearing browser data deletes them, so download the ones you want to keep.
- **Experimental:** the command line, the GitHub Action, the Terraform files in `deploy/aws`, and accounts with teams. They work and are tested. The command line and the GitHub Action may change before 1.0.0, the other two also after it.

## Documents

| Read | For |
|---|---|
| [DEPLOY.md](DEPLOY.md) | running your own server |
| [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md) | the command line, imports, checks on pull requests, your own metrics and bills |
| [docs/RELIABILITY.md](docs/RELIABILITY.md) | how far to trust the figures |
| [docs/DESIGN.md](docs/DESIGN.md) | how it works, with every formula |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | alerts, runbooks and backups |
| [SECURITY.md](SECURITY.md) | what data is kept, how it is protected, and how to report a weakness |
| [CONTRIBUTING.md](CONTRIBUTING.md) | changing the code |
| [CHANGELOG.md](CHANGELOG.md) | what changed |

## License

[MIT](LICENSE): use it, change it and sell it, as long as you keep the copyright notice. Work by others that ships with SystemCraft is listed in [THIRD-PARTY-NOTICES.txt](apps/web/public/THIRD-PARTY-NOTICES.txt).

SystemCraft is not affiliated with Amazon Web Services, Microsoft or Anthropic. AWS, Azure and Claude are trademarks of their owners.
