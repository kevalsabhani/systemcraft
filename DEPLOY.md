# Deploying SystemCraft

To use it on your own machine, `docker run` in the [README](README.md#try-it) is enough. This guide is for a site that other people open.

| | For | Needs |
|---|---|---|
| [Render](#render) | a public demo, for free | a Render account |
| [Linux VM](#linux-vm) | your team, accounts, or a site that must stay up | a VM and a domain name |
| [Docker](#docker-instead) | your own container platform | an HTTPS proxy |

## Render

[render.yaml](render.yaml) holds every setting. The code must be in a GitHub, GitLab.com or Bitbucket repository that Render can read.

1. In Render, choose **New → Blueprint** and pick the repository. Or open `https://render.com/deploy?repo=https://github.com/kevalsabhani/systemcraft`.
2. For `REPORT_URL`, enter where people can report a problem: `https://github.com/kevalsabhani/systemcraft/issues/new/choose`.
3. Choose **Apply**. The first build takes a few minutes.
4. Open the address Render shows. The booking marketplace opens and reads "Works". `/healthz` answers `"ok":true`.

Render adds HTTPS by itself. After that, each push to the branch goes live once its GitHub checks have passed. To go back, choose **Rollback** beside an earlier deploy.

What the free plan means:

- **It sleeps after 15 minutes without a visitor.** The next visitor waits about a minute. For an open day or a launch, set `plan: 0.5c-512mb`, which is paid and stays awake.
- **Nothing on the server is kept.** AI history and the day's count of AI spending go at each restart. Designs are safe, because they are in each person's browser. People who add an API key should also set a spending limit in the Anthropic Console.
- **It is slow at heavy work.** The figures are worked out in the visitor's browser, so the editor stays fast. AI answers and reports use the server and take longer.

Leave accounts off here: they need a database that is backed up.

## Linux VM

One script installs and updates SystemCraft on a plain Ubuntu (22.04, 24.04) or Debian (12, 13) VM: one Node.js server on `127.0.0.1:8080`, with nginx in front of it.

The server needs no secrets and has no AI key. Each person adds their own key in AI settings, and without one the AI answers are built by code. The page refuses a key until the site has HTTPS, because a key must never travel unprotected.

### What you need

- A VM for SystemCraft alone, with 2 processors and 2 GB of memory or more (`t3.small` or `t4g.small`), and 10 GB of disk.
- SSH access with sudo.
- A domain name whose A record (and AAAA record, if the VM has IPv6) points at the VM.
- These ports open in your cloud's firewall. Do not open 8080.

| Port | From | For |
|---|---|---|
| 22 | your own address only | SSH |
| 80 | everywhere | the Let's Encrypt check, and the way to HTTPS |
| 443 | everywhere | the site |

The VM itself must reach its package servers, nodejs.org, registry.npmjs.org and Let's Encrypt.

### Install

Take `systemcraft-VERSION.zip` and `SHA256SUMS` from the newest release. The zip is built already, so the VM only fetches the packages the server needs. To install a version of your own, make the same file with `npm run release`, or zip the project: the VM then tests and builds it, which takes a few minutes more.

#### Check what you downloaded

```bash
sha256sum --ignore-missing -c SHA256SUMS                                      # nothing was damaged on the way
gh attestation verify systemcraft-VERSION.zip --repo kevalsabhani/systemcraft        # built by that repository's release job
gh attestation verify oci://ghcr.io/kevalsabhani/systemcraft:VERSION --repo kevalsabhani/systemcraft
```

`systemcraft-VERSION.cdx.json` lists every package inside, in the CycloneDX format.

```bash
# on your machine
scp systemcraft-VERSION.zip ubuntu@YOUR_VM:/tmp/systemcraft.zip

# on the VM
cd /tmp && python3 -m zipfile -e systemcraft.zip /tmp/
sudo bash /tmp/systemcraft/deploy/setup.sh --zip /tmp/systemcraft.zip \
  --domain app.example.com --https --email you@example.com --ssh-keys-only
```

It takes a few minutes and ends with **PASS**, or with the step that failed and the last lines of its log. It is safe to run again.

What it sets up:

- **The server**, as the user `systemcraft`, which can write only to `/var/lib/systemcraft`. Root owns the code, so the server cannot change it.
- **HTTPS** with a Let's Encrypt certificate that renews itself. `--https` accepts the Let's Encrypt subscriber agreement for you.
- **The VM's firewall** (ufw): SSH, 80 and 443 stay open, everything else closes.
- **Security updates** every night. The VM restarts at 04:00 when one needs it.
- **SSH with keys only**, with `--ssh-keys-only`. It refuses while you have no key on the VM. Afterwards, check in a second window that you can still sign in before you close the first.
- **A backup every night** in `/var/backups/systemcraft`, and **a health check every minute**.

`setup.sh --help` lists every option. The domain, HTTPS, firewall and update choices are remembered in `/etc/systemcraft/setup.conf`.

### After the install

1. **Say who is told when something breaks.** `ALERT_WEBHOOK_URL` takes a Slack, Teams or Mattermost webhook:
   ```bash
   echo 'ALERT_WEBHOOK_URL=https://...' | sudo tee /etc/systemcraft/alerts.env && sudo chmod 600 /etc/systemcraft/alerts.env
   ```
2. **Have a service outside the VM check it.** The VM cannot report that it is down itself. See [What watches it](docs/OPERATIONS.md#what-watches-it).
3. **Keep a copy of `/etc/systemcraft`** somewhere safe. With it and the release zip you can [build the server again](docs/OPERATIONS.md#runbooks) in minutes.
4. **Look at it.** Open `https://app.example.com`: the booking marketplace opens, reads "Works" and costs about $1,700 a month. Ask the AI a question without a key: the answer comes from code.

### Update, and go back

```bash
sudo bash /opt/systemcraft/deploy/setup.sh --zip /tmp/systemcraft.zip   # no other options needed
sudo bash /opt/systemcraft/deploy/setup.sh --rollback                   # the version before; run it again to undo it
```

The new version is prepared in `/opt/systemcraft.new` while the old one runs, so the site is away for a few seconds only. If the new one does not start, or its self-check fails, the old one comes back by itself. Node.js moves to its newest 24 release at each update, so run one at least once a month.

## Settings

On Render, they are on the service's **Environment** page. On a VM, they are in `/etc/systemcraft/systemcraft.env`. After a change there: `sudo systemctl restart systemcraft`. It can hold a database password and a sign-in secret, so keep it readable by root only.

| Setting | Default | Meaning |
|---|---|---|
| `LIVE_AI` | `on` | `off` stops every call to the AI provider for everyone; answers from code go on |
| `SITE_NOTICE` | empty | A message above every page, such as planned work. An `https://` address in it becomes a link |
| `REPORT_URL` | empty | Where "Send feedback" and "Report a problem" lead: an `https://` page or a `mailto:` address. The "Your data" page points people there, so set it before you open the site |
| `AI_HISTORY_DAYS` | `30` | Days that AI questions and answers are kept |
| `ANTHROPIC_BASE_URL` | empty | Your own Anthropic-compatible gateway, which then receives people's keys. AI settings names it |
| `LLM_MODEL` | empty | Only with a gateway: its name for the model. Set `LLM_INPUT_USD_PER_MTOK` and `LLM_OUTPUT_USD_PER_MTOK` with it |
| `DATABASE_URL` | empty | Postgres, for AI history, accounts and saved designs. Over a network add `?sslmode=require` |
| `METRICS_TOKEN` | empty | Lets a Prometheus on another machine read `/metrics` with this token |

[deploy/systemcraft.env.example](deploy/systemcraft.env.example) has the rest.

## A public demo

A demo lets people look at SystemCraft before they run their own. [Render](#render) is the shortest way. On a VM, install it as above, leave accounts off, and say in `/etc/systemcraft/systemcraft.env` where people can report a problem:

```bash
REPORT_URL=https://github.com/kevalsabhani/systemcraft/issues/new/choose
```

- It holds no designs and no accounts, so when the VM is lost you install it again. A copy of the backups elsewhere is not needed.
- People can add their own API key. It passes through your server during their AI requests, so keep the server updated. `LIVE_AI=off` turns that off, and answers then come from code.
- [Your data](apps/web/public/privacy.html) says what a demo like this keeps, with the default settings. Change it if yours differ, such as `AI_HISTORY_DAYS`.

## Accounts, teams and saved designs (experimental)

They are off unless all of these are set. They need HTTPS, Postgres and an OpenID Connect provider such as Google, Microsoft Entra ID, Okta or Keycloak.

1. Install Postgres: `sudo apt-get install -y postgresql`, then
   ```bash
   sudo -u postgres createuser --pwprompt systemcraft
   sudo -u postgres createdb --owner systemcraft systemcraft
   ```
2. At the provider, register a web application with the redirect address `https://YOUR_DOMAIN/auth/callback`.
3. In `/etc/systemcraft/systemcraft.env`:
   ```bash
   DATABASE_URL=postgres://systemcraft:PASSWORD@127.0.0.1:5432/systemcraft
   PUBLIC_URL=https://YOUR_DOMAIN
   OIDC_ISSUER=https://accounts.google.com
   OIDC_CLIENT_ID=...
   OIDC_CLIENT_SECRET=...
   OIDC_ALLOWED_DOMAINS=example.com   # leave it out and anyone the provider lets in can sign in
   ```
4. `sudo systemctl restart systemcraft`. With only some of the settings, the server refuses to start and names the missing ones.
5. Write your own privacy notice and terms. The "Your data" page that comes with SystemCraft describes a site without accounts. [SECURITY.md](SECURITY.md#data) lists what a site with accounts keeps, and for how long.

Backups then need `pg_dump` of the database's version or newer, and a copy on another machine: set `BACKUP_COPY_TO` and `BACKUP_KEY_FILE` in `/etc/systemcraft/backup.env` (see `deploy/backup.sh`).

## Moving from an older site

Designs are kept in each person's browser, for one address. They do not move by themselves.

1. Run the new site at its own address and keep the old one running.
2. Update the old site once, with a date at least 30 days ahead in its settings:
   `SITE_NOTICE="We are moving to https://app.example.com. This site closes on 31 March: download your designs before then."`
3. People download their designs on the old site and open the files on the new one. Shared links work on the new site once the address before `#` is changed.
4. After the date, remove the old VM and revoke any key or token it held.

## Docker instead

```bash
docker build -t systemcraft .          # runs the tests and the eval too
docker run -d --name systemcraft --restart unless-stopped -p 127.0.0.1:8080:8080 -v systemcraft-data:/data systemcraft
```

Put your own HTTPS proxy in front of port 8080. Settings go in with `-e`. With accounts and Postgres:

```bash
cp deploy/compose.env.example .env     # fill it in
docker compose -f docker-compose.yml -f deploy/compose.accounts.yml up -d
```

The nightly backup does not cover Docker. Back up with `docker compose … exec -T db pg_dump -U systemcraft -Fc systemcraft > systemcraft.dump`, and copy the `systemcraft-data` volume. For a network without internet access, build the image on a connected machine: at run time the server contacts only the AI provider and your sign-in provider.

## Troubleshooting

| What you see | What to do |
|---|---|
| `setup.sh` stops | Read its message: it names the step, the cause and often the option to use. The full log is `/var/log/systemcraft-setup.log` |
| It stops at the certificate | DNS for the domain must point at this VM, and port 80 must be open in the cloud's firewall. Run the same command again |
| "Killed" or "heap out of memory" | Run it again with `--add-swap`, or use a VM with 2 GB of memory |
| Port 80 or 8080 is used by something else | `--app-port 8090` moves the server. For port 80, stop the other program |
| `502 Bad Gateway` | `systemctl status systemcraft`, then `journalctl -u systemcraft -n 100` |
| The page says AI is paused | `LIVE_AI=off` is set, or the server cannot write to `/var/lib/systemcraft`: the log says which |
| The page refuses an API key | The site has no HTTPS yet |

## Trying the script without a VM

`bash e2e/vm-check.sh` runs an install, an update, a failed update, a step back and a restart in a container with its own systemd and firewall and a stand-in for Let's Encrypt. Only a real VM can show that DNS, the cloud's firewall, real certificates and a restart after a kernel update work.
