# Security

## Report a vulnerability

Use **Report a vulnerability** on this repository's Security page. Only the maintainers see the report. Do not open a public issue.

Tell us what an attacker could do and the steps to show it. Use your own account and data, and leave other people's alone. We answer within 3 working days, and tell you when a fix is out. We do not take action against people who report in good faith.

## Supported versions

Only the newest release gets fixes.

## Data

What SystemCraft keeps, where, and for how long:

| Data | Where | Kept |
|---|---|---|
| A person's Anthropic API key | their browser: until the tab closes, or until removed with "Remember on this device". On the server only in memory, during their AI request | never stored or logged by the server |
| Designs without an account | the browser; a shared link carries the whole design after `#`, which browsers don't send to the server | until cleared |
| Saved designs and versions | Postgres | deleted designs: 30 days, then gone |
| Name, email, provider's user id | Postgres | until the account is deleted |
| Sessions | Postgres, only a hash of the token | 30 days, or 7 days unused |
| AI questions and answers | Postgres or `traces.jsonl` | each team sets it; without an account `AI_HISTORY_DAYS`, 30 days unless changed. Deleted once a day. Nightly backups keep a copy for up to 14 more days (`BACKUP_KEEP`) |
| What AI calls cost: session or user id, team, tokens, dollars | Postgres or `spend.jsonl` | Postgres: 90 days. `spend.jsonl`: until the day ends (UTC). Nightly backups keep a copy for up to 14 more days |
| Visitors' IP addresses | nginx's logs, or those of your hosting. The app's own log leaves them out | nginx: 14 days, as Debian and Ubuntu set up its log rotation. Hosting: see its terms |
| Background AI jobs and their results | Postgres | 1 hour after the last update |
| Sign-ins, with email and network address, and those refused | Postgres | 90 days, or until the account is deleted |
| Audit log of each team | Postgres | 365 days |
| Imported Terraform, Compose, AWS export and metrics files | the browser or the command line | never sent to the server |

**Sent to the AI provider**, only when someone uses an AI feature: the question or requirement, component names and labels, and figures the engine computed. No email address, no team name, no imported file. People can type secrets into a question or a label, so tell them not to. Each person uses their own API key, so their agreement with Anthropic applies. Without a key, or with `LIVE_AI=off`, nothing is sent.

**Everything else** the browser needs, fonts included, comes from your server.

## What protects it

All of this is code with tests in this repository. No outside penetration tester has looked at it yet.

**On every site**
- A Content-Security-Policy that allows only this server, and limits on requests for each address and person.
- The server runs as an ordinary user that cannot change its own code, in a hardened systemd unit or a container.
- Locked dependencies. The pipeline checks them for known flaws, the history for secrets, and the Docker and Terraform files for unsafe settings.
- Health check each minute, metrics, alert rules, and alerts by webhook ([docs/OPERATIONS.md](docs/OPERATIONS.md)).
- Every change passes types, tests, eval, browser and reliability checks. Every result carries the version of its prices and formulas.

**With accounts (experimental)**
- OpenID Connect sign-in with PKCE, state, nonce and signature checks. It needs HTTPS, except on localhost. The server does not start when it is told to trust email addresses from a sign-in service that is open to everyone.
- Owner, editor and viewer roles checked on every route. Every query is limited to the caller's team, with tests that one team cannot reach another's designs.
- Invitations by email and role, valid 7 days. Removing a member takes effect at the next request. The last owner cannot be removed.
- People can leave a team, sign out everywhere, and download or delete their own data. An operator can block an account (`dist/admin.js`).
- HttpOnly, SameSite cookies, and an Origin check on every change.
- An audit log of team changes, and a record of sign-ins and refused sign-ins.

## What is left to you

If you run it for others:
- Name the person who gets the alerts, and set `ALERT_WEBHOOK_URL`.
- Set `BACKUP_KEY_FILE`, or backups are plain files. Use an encrypted disk or a managed database, as the database itself is not encrypted by SystemCraft.
- Require a second factor at your sign-in provider.
- Know who receives data: the AI provider or your gateway (see above), your sign-in provider, and your hosting. Check their terms, region and retention.
- Have it tested by someone outside before accounts hold data that matters.

## Poisoned designs and questions

A design from someone else can carry instructions for the AI in a part's name, and a question can too. The model may fall for them; what it writes still has to pass the gate. The gate refuses every number and verdict that isn't the engine's, every web address, e-mail address, link, image and HTML tag, and the usual ways of putting an engine figure to a wrong use (a latency called a cost, a rise called a saving). The page never renders HTML from an answer. `npm run eval:ai` replays 25 cases, among them a model that obeys such instructions, on every pipeline run.

What remains: prose without numbers or links can still be misleading ("this design is a poor choice"). Read AI text as advice, and the figures next to it as the answer.

## If a secret leaks

1. Revoke it where it was issued: database password, sign-in secret, GitLab token. An API key belongs to the person who made it: tell them to revoke it in the Anthropic Console.
2. Put the new one in the env file and restart.
3. End all sessions if the database or the sign-in secret was exposed (docs/OPERATIONS.md).
4. Read the audit log and the provider's usage page for the period.
5. Write down what happened, and tell the people affected.
