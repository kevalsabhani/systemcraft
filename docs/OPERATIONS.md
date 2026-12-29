# Running SystemCraft

For the person on call. Installing it is in [DEPLOY.md](../DEPLOY.md); what protects the data is in [SECURITY.md](../SECURITY.md).

## What watches it

`systemcraft-health.timer` runs `deploy/healthcheck.sh` every minute. It reports once when something breaks and once when it recovers:

| It checks | It reports when |
|---|---|
| `/healthz` | the server doesn't answer, or the Golden sample no longer gives $322.15 and 127.09 ms |
| server errors | 5% or more of requests failed with 5xx, counting once there are 20 since the last check |
| AI calls | half or more failed, counting once there are 4 since the last check |
| disk | less than 10% is free |
| backups | the newest is more than 26 hours old |

A server that hangs, and has not answered three checks in a row, is restarted.

Set `ALERT_WEBHOOK_URL` in `/etc/systemcraft/alerts.env` to send reports to Slack, Teams or Mattermost. **Without it, problems appear only in the journal** (`journalctl -u systemcraft-health`), so nobody is told. The check runs on the same machine, so it cannot report that the machine itself is down.

**Have an outside service watch the site too.** For a demo, a free check of `/healthz` that sends you an email is enough. For a site that people depend on, look for all of these:

- `GET https://YOUR_DOMAIN/healthz` every minute, from more than one place. Anything but status 200 with `"ok":true` in the answer is a failure.
- a warning when the certificate has fewer than 14 days left
- alerts to a named person, by phone or message, and to a second person when the first does not answer
- a public status page

`GET /metrics` serves Prometheus counters: requests and their times by route, AI calls, their times, tokens and errors by kind, gate results, who wrote each answer, spend today and the cap. Alert rules and a Grafana dashboard are in [deploy/monitoring](../deploy/monitoring/). It answers this machine only, or a caller with `Authorization: Bearer $METRICS_TOKEN`. nginx hides it from the internet.

## Targets

For a site that people depend on. A demo promises none of them, except the Golden self-check.

| What | Target |
|---|---|
| Availability, not counting AI answers | 99.9% a month, which allows 43 minutes away |
| Engine runs (`/api/engine/run`), 95th percentile | under 300 ms |
| Live AI answers that pass the gate, while the provider is healthy | 95% or more |
| Answers that pass the gate at the first try | tracked; alert under 80%, as each retry costs the user money |
| Golden self-check (`/healthz`) | always; act at once if it fails |
| Data lost in the worst case | 24 hours with nightly backups, minutes with a managed database |

## Runbooks

**The server doesn't answer.** `systemctl status systemcraft`, then `journalctl -u systemcraft -n 100`. With accounts on, the server refuses to start while the database is down or a sign-in setting is missing; the last log line names which. Fix that and `systemctl restart systemcraft`.

**Go back to the version before.**
```bash
sudo bash /opt/systemcraft/deploy/setup.sh --rollback    # run it again to undo it
```
The database stays as it is. Changes to it only add, so the version before can work with it; if it cannot, it says so and does not start. Then restore the backup that `setup.sh` made just before the update.
`setup.sh` keeps the version it replaces in `/opt/systemcraft.prev`. An update that doesn't build never touches the running version. One that doesn't start or fails the Golden check goes back by itself, and stays in `/opt/systemcraft.failed` to look at. Data and settings are never touched.

**Build the server again from nothing**, when the VM is lost or can no longer be trusted. Without accounts the server holds no designs, so nothing of people's work is on it.
1. Start a new VM, and point the domain's DNS record at it.
2. Put your copy of `/etc/systemcraft` on it. It holds the settings and the choices made at the first install.
3. Copy the release zip and run `setup.sh --zip` as in [DEPLOY.md](../DEPLOY.md). It reads the domain and HTTPS from the settings.
4. Only if you want the AI history and spending records back: `backup.sh restore FILE`.

**Tell everyone something**, such as planned work. Set `SITE_NOTICE="..."` in `/etc/systemcraft/systemcraft.env` and run `sudo systemctl restart systemcraft`. It shows above every page within a minute.

**The Golden check fails.** The engine gives different answers from the ones it was released with, so no figure can be trusted. Go back to the version before at once, then look for the cause.

**AI calls fail.** The app keeps working: answers come from code and say why. A refused key, no credit or a rate limit is about one person's own Anthropic account, and the page tells them; it raises no alert. An alert means the provider fails or cannot be reached: check its status page. Nothing needs a restart when it recovers.

**Stop live AI for everyone.** For a leak, abuse or a provider incident. Whoever is on call may do it without asking. Set `LIVE_AI=off` in `/etc/systemcraft/systemcraft.env` and run `sudo systemctl restart systemcraft`. The page then says that AI is paused, no key leaves the server, and answers come from code. Set it back to `on` when the cause is fixed.

**Restore from a backup.**
```bash
sudo /opt/systemcraft/deploy/backup.sh list
sudo /opt/systemcraft/deploy/backup.sh verify FILE
sudo /opt/systemcraft/deploy/backup.sh restore FILE   # stops the service, restores, starts it
```
Encrypted backups (`.gpg`) need the same key file as when they were made.

The database is restored first, in one transaction: if it fails, nothing changes. The data folder it replaces is kept as `/var/lib/systemcraft.before-restore-<time>`. 

**Restore drill**, for a site with accounts: every quarter, and before accounts open. On another machine, never on the live one:

1. Install the same release there with `setup.sh --zip`. With accounts, give it an empty database of its own.
2. Fetch the newest backup from the other machine (`BACKUP_COPY_TO`), not from the server: that copy is the one you would have. Put the key file in place from where you keep it.
3. `backup.sh verify FILE`, then `backup.sh restore FILE`. Note how long it took.
4. Check `/healthz`, sign in, and open a design saved the day before.
5. Write down the date, the backup used, the minutes it took and what went wrong. Then delete the machine: it holds real people's data.

**The disk is full.** `/var/backups/systemcraft` keeps 14 backups (`BACKUP_KEEP`). `traces.jsonl` rotates at 50 MB. The rest is usually the system journal: `journalctl --vacuum-size=200M`.

**Change the database password or the sign-in secret.** Edit `/etc/systemcraft/systemcraft.env` (mode 600), then `systemctl restart systemcraft`. Revoke the old one afterwards.

**End everyone's session**, for example after a leak: `delete from sessions;` in the database. Everyone signs in again.

**Someone abuses the site.** Block their account. It ends their sessions at once and keeps them out:

```bash
sudo node /opt/systemcraft/dist/admin.js block ana@example.com     # unblock lets them in again
sudo node /opt/systemcraft/dist/admin.js sign-ins ana@example.com  # their last 50 sign-ins; without an address, everyone's
```

In a container: `docker compose exec systemcraft node dist/admin.js ...`

**Someone asks for their data, or to be deleted.** They can do both under their account: **Download my data** and **Delete my account**. Backups keep a copy until they are replaced, after 14 days unless you changed `BACKUP_KEEP`. After you restore a backup, delete again the accounts that were deleted since it was made.

**A person leaves.** Block the account at your identity provider, then remove the person in the Team window. Removing a member ends their access at their next request.

## How much it can take

One server answers 400 engine runs, page loads and self-checks a second with 95% of engine runs under 15 ms (measured 2026-12-23 on a developer machine; the target is 300 ms). At most 40 AI requests run at a time per server, 3 for one person (`AI_MAX_CONCURRENT`, `AI_MAX_PER_PERSON`). Measure your own, never on a server people are using:

```bash
npx tsx eval/bench/http-load.ts http://127.0.0.1:8080 --rates 25,50,100,200,400
```

## Regular work

| When | What |
|---|---|
| Twice a month | GitHub opens a pull request with the prices it read (`.github/workflows/prices.yml`). Check any changed price on the service's own pricing page, then merge and deploy, also when nothing changed: that moves the "checked" date the page shows. On GitLab the scheduled `prices` job fails instead when a price moved: run `npm run prices -- --write` and `npm run prices:regions -- --write`, review, merge, deploy. Saved designs are then worked out again and show what moved. |
| Monthly | `systemcraft compare-bill` and `compare-metrics` against a real system (see [INTEGRATIONS.md](INTEGRATIONS.md)). |
| Monthly | Run `setup.sh --zip` with the newest release, also when nothing in it matters to you: it updates Node.js. Ubuntu or Debian update themselves every night. |
| Quarterly, with accounts | Restore drill. Review members and owners of each team. |
| Each release | `npm test`, `npm run typecheck`, `npm run build`, `npm run eval`, `npm run eval:ai`, `npm run reliability -- --check`, the browser checks. |

## Limits of this setup

- **One server process without a database.** With `DATABASE_URL` set, the daily AI limits and background jobs are in Postgres, so several servers can run side by side. Without it they live in one process and its data folder: don't start a second one. The limits on AI requests per minute and at the same time count per server either way.
- **Live AI needs the database once `DATABASE_URL` is set.** If the server starts while the database is down, AI answers come from templates until the server restarts, because spending could not be counted.
- **Nightly backups** mean up to 24 hours of work can be lost. A managed database with point-in-time recovery cuts that to minutes.
- **Backups stay on the same machine** unless `BACKUP_COPY_TO` and `BACKUP_KEY_FILE` are set in `/etc/systemcraft/backup.env`. Only encrypted backups are copied, and the health check warns when 26 hours pass without a copy. Keep the key somewhere else too: without it nobody can read the backups.
- **Which setup.** One machine with `setup.sh` suits a site without accounts: it holds no designs and is quick to rebuild. Once accounts hold data that people rely on, use two servers and a managed database.
- For two servers, a managed database and recovery to any second, use [deploy/aws](../deploy/aws/).
