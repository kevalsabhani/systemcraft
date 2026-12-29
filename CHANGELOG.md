# Changelog

What people who use SystemCraft or run a server will notice. Versions follow [semantic versioning](https://semver.org): from 1.0.0 on, a design file, a shared link and a command that work today keep working until 2.0.0. Parts marked experimental can change in any version.

## 1.0.0-beta.1 (not released yet)

The first public version. Open source, under the MIT License.

**New**
- Five pages instead of one screen: Editor, My designs, Compare, Report and Help. Each has its own address, so Back and bookmarks work.
- My designs lists every design you make or change. Open, compare, duplicate or delete one there, or start a new one from a description, a file, an example or a blank canvas.
- Component failure, under Scenarios, shows what losing one replica of each component does.
- A report has a link of its own.
- Bring your own Anthropic API key: AI settings holds the key, the model and a daily spending limit. The key stays in your browser. Without one, AI answers are built by code.
- Costs come from AWS's price list, with the date they were checked, and say what they leave out.
- Design files carry a format version. A file from a newer version is refused with the reason.
- One set of standard terms on every screen, in reports and in AI answers, with an (i) beside technical ones.
- A Help page with the tour, a user guide, the known limits, and what happens to your data.
- Every screen is checked against WCAG 2.2 AA.
- **My designs → Download all** saves every design in one file, and **Restore** brings them back beside what is there. The app says so when the browser cannot save your work.
- If the page crashes, you can download your designs before you reset anything.
- A Beta label on the app, with a page of known limits.
- AWS WAF's new prices apply from 1 February 2027.

**Accounts (experimental)**
- Your account: download your data, sign out everywhere, or delete the account. You can leave a team.
- Signing out removes the team's designs and your AI key from the browser.
- An operator can block an account and list sign-ins with `dist/admin.js`.
- Limits: 1 MB for a design, 1,000 versions of it, and 200 MB for a team.
- The server does not start with `OIDC_TRUST_EMAIL=on` for Google or Microsoft's shared sign-in, where anyone could state someone else's address.

**For people who run a server**
- `setup.sh` remembers its options, so an update needs only `--zip`. HTTPS survives every update.
- The firewall and nightly security updates are on by default. `--no-firewall` and `--no-auto-updates` leave them alone.
- The server moved to Node.js 24, and can no longer change its own code.
- A server that hangs is restarted after three failed checks.
- The zip of a release is built already: the server only fetches the packages it needs, without the tools for building.
- Releases come with checksums, a signed record of where they were built, a parts list and a container image.
- An update backs up the data first. Going back one version also works after a change to the database.
- Only encrypted backups are copied to another machine: `BACKUP_COPY_TO` needs `BACKUP_KEY_FILE`. The health check warns when no copy was made for 26 hours.
- The web server's log no longer holds what follows "?" in an address.
- The app's own log no longer holds visitors' IP addresses. The daily spending file keeps only the current day.
- The container image now believes `X-Forwarded-For` only from the same machine. If your proxy runs elsewhere, set `TRUST_PROXY`, for example to `loopback,uniquelocal`.
- `render.yaml` runs a demo on Render. `TRUST_PROXY` knows the name `cloudflare`, for a server behind it.
- `SITE_NOTICE` shows a message above every page, and `REPORT_URL` adds "Send feedback" to the top of the page and "Report a problem" to Help.

**Command line**
- `systemcraft COMMAND --help` explains one command, and a wrong option or file gets a clear message.
- Files written by Windows programs are read. The app reads them too.
- The GitHub Action no longer fails on a new design with a limit on the cost increase. An empty design no longer passes.

**Upgrading from 0.2**
- The design that was open is the first one in My designs. Saved versions are on the Compare page, and older links still open.
- The File and Help menus are gone. Share and Download are beside the design; new, import and backup are under My designs.
- The AI key on the server is no longer used: `ANTHROPIC_API_KEY` and the daily spending settings can go from `systemcraft.env`. Revoke that key.
- `setup.sh --node apt` and `--local-test` are gone. To try the installer, use `e2e/vm-check.sh`.
- Older design files and links still open. Their costs are worked out again with today's prices, so they can differ from before.
