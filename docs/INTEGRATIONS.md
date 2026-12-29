# Working with real systems

Bring in a system you already run, get a ranked list of what to fix, plan to a fixed budget, check designs on every merge request, and correct the model with your own metrics and bills. All of it runs on your machine or in the browser. No file is sent anywhere, and only `export-aws` uses the network: it asks your own AWS account.

```bash
node systemcraft.cjs --help            # one file from the release, needs only Node 22 or newer
node systemcraft.cjs check --help      # how to use one command
```

`npm run build:cli` makes the same file from the source, in `dist/`. Below, `systemcraft` stands for `node systemcraft.cjs`. Files saved by Windows PowerShell or Notepad (UTF-16, or UTF-8 with a mark in front) are read too.

## Review a system that already runs

```bash
systemcraft export-aws -o aws.json --region us-east-1     # with your own AWS login
systemcraft review aws.json --fail-on high
```

Or open `aws.json` in the app with **My designs → Import**. It lands on **Optimize → Review a running system**, which lists what to fix, most serious first. Each finding has its evidence, AWS's published rule with a link, the change in cost, the effort, and a button that makes the change. "Make the safe fixes" applies the ones that don't remove a part.

**Without AWS access**, import a Terraform plan or a Compose file, or draw the system, then add measurements: `systemcraft review design.json --metrics metrics.csv`, or **Add metrics** under **Optimize → Review a running system**. The formats are the ones under [Correct the model with your metrics](#correct-the-model-with-your-metrics).

**What `export-aws` does.** It runs `list`, `describe` and `get` commands through the AWS command line you are signed in to, and changes nothing. The managed policy `ViewOnlyAccess` covers most of it; what your role may not read is listed in the file and left out. The file has names, ARNs, sizes and settings, and three figures (average, 99th percentile, highest) for each metric over 14 days. It has no environment variables, no stored data and no tags except names. Look through it before you share it: names and account numbers are in it. AWS charges about $0.01 for each 1,000 metrics read.

**What it can't see:**
- AWS doesn't record which service calls another, or which one uses a table, bucket or queue. Draw those connections. A part without one carries no load and is listed as unconnected.
- Connections to databases and caches come from security groups: who may connect, not who does.
- Classic load balancers, EKS and anything outside the chosen region are not read. Aurora is priced as RDS.
- Only the first 60 of each kind of resource are kept. The file says when it left some out.
- Every copy found is billed all month. Change that in the workload if the service scales with its traffic.

The export has been tested against recorded answers in AWS's format, **not yet against a real account**.

## Fit a fixed budget

```bash
systemcraft plan-budget design.json --budget 1700 -o best.json
```

Or **Optimize → Fit a budget**. It works out three designs for the same traffic: **Lean** (the cheapest that carries it), **Safe** (keeps working when a machine or zone is lost) and **Room to grow** (safe, with 50% more traffic). It recommends the safest one that fits, and shows:
- how much traffic the budget could carry before it runs out
- what fits only with a one-year commitment
- when nothing fits: the traffic the budget does carry, and what each cut would save (fewer logs, ARM, Spot, no standby copy…)

It uses the `production` profile, and the result says what that leaves out. Possible downtime comes from the availability AWS commits to for each service, so treat it as a comparison between the levels, not a forecast. `--allow-swaps` lets it change component types too; the application then has to change with them.

## Import

```bash
terraform plan -out plan.out && terraform show -json plan.out > plan.json
systemcraft import terraform plan.json -o design.json
systemcraft import compose docker-compose.yml -o design.json
systemcraft import aws aws.json -o design.json       # from systemcraft export-aws
```

Or **My designs → Import** in the app. Either way you get a list of what was **assumed** and what was **left out**. Read it: a plan has no traffic, cache hit ratio or data size, so those are defaults, and an instance type we have no price for is drawn as a container with as many CPUs. When what runs is larger than anything with a price here, or has more copies than a part can hold, the total is marked as incomplete. Fixed fees such as NAT gateways are added as extra costs, and other billed resources are listed. A Compose file has no sizes at all. **Terraform plans can contain secrets.** The importer reads only resource types, sizes, names and references, but keep the plan file itself out of Git.

## The design file

A design is one JSON file. `schemaVersion` is the format it was written in; this version writes and reads format 1, and still reads files without it. The number goes up only when an older version would misread a new file. Then the older version refuses the file and says why. A setting that a version does not know is named in a warning and changes nothing, so a spelling mistake shows.

## Check on every merge request

```bash
systemcraft check design.json --budget 2000 --max-latency 250 --baseline old.json --max-cost-increase 20
```

Exit code 0 passes, 1 breaks a limit, 2 means the command or file is wrong. The output is Markdown for a comment.

- **GitLab:** include [`ci/gitlab-systemcraft.yml`](../ci/gitlab-systemcraft.yml). It compares with the target branch and keeps one comment up to date.
- **GitHub:** `systemcraft-github-action.zip` from the release holds the action and its command line. Put both files in a repository of your own; [`ci/action.yml`](../ci/action.yml) shows how to use it.

A design that is new has nothing to compare with, so a limit on the increase is not checked for it. Neither has run on a real GitHub or GitLab server yet; the tests run their shell lines.

## Correct the model with your metrics

The chart's requests per second are assumptions. Your own system knows better:

```bash
systemcraft calibrate design.json metrics.csv -o calibrated.json
```

Or **Optimize → Review a running system → Calibrate from metrics**. For each part it fits the request rate one copy serves at full CPU, and looks for the load above which latency doubles. The latency formula then doubles at that load too. The fit uses the first 70% of the period. The error shown is on the last 30%, which the fit never saw.

| Source | How |
|---|---|
| CSV | columns `time,node,metric,value` |
| CloudWatch | `aws cloudwatch get-metric-data`, each query labelled `node.metric` |
| Prometheus | a range query whose series have the labels `node` and `metric` |

Metrics are `rps` or `rpm` (all copies together), `cpu` in percent and `latency` in ms. `p95` and `p99` in ms make the design's percentiles follow yours. A review also uses `memory`, `hit_rate` and `errors`, in percent. A few days that include a peak work best: a part that was never busy tells little about its limit, and the result says so.

## Compare predictions with reality

```bash
systemcraft compare-metrics design.json metrics.csv --max-error 30
aws ce get-cost-and-usage --time-period Start=2026-11-01,End=2026-12-01 --granularity MONTHLY \
  --metrics UnblendedCost --group-by Type=DIMENSION,Key=SERVICE > bill.json
systemcraft compare-bill design.json bill.json --max-error 25
```

Do this monthly for each system you rely on, and keep the output: a growing error means the design or the model has drifted. The bill must cover only this system (filter by tag or use its own account). **No real bill or production metrics have been compared yet**, so the goal of totals within ±25% of a real bill is unproven.

## Compare with Azure

`systemcraft compare-cloud design.json`, or the **Compare** tab, prices the same quantities at Azure's list prices. It is a first look at cost, not a migration plan: it keeps the sizes AWS needs, and it doesn't know Azure's speed, limits or discounts. The notes under the table say where the two services differ. Google Cloud is not included, because its price list needs an API key.

## Compare AWS regions

`systemcraft compare-regions design.json`, or the **Compare** tab, prices the design in Ohio, Oregon, Ireland, Frankfurt, Mumbai and Singapore, cheapest first. Verdicts and all other figures stay those of us-east-1. A region far from your users adds latency, which this doesn't show.

## Prices

The `production` profile's AWS prices are in `packages/knowledge/src/aws-prices.json`. The file has the day all of them were last compared with AWS, and for each price the day it last changed. The base price chart never changes.

- `npm run prices` compares them, and the Azure ones, with the public price lists in under a minute. `npm run prices:regions` does the same for the other regions (`aws-regions.json`), and stops unless every row gives our own price in us-east-1. Add `-- --write` to write the files.
- **On GitHub**, `.github/workflows/prices.yml` runs both on the 1st and 15th of each month and opens a pull request with every change, what the examples cost before and after, and the result of the checks. Nothing changes until someone merges it. In the repository's settings, allow GitHub Actions to create pull requests.
- **When the last check is over 45 days old**, the page and every report say so.
- **When AWS changes what it charges for,** not only the price, the new way of billing and its first day go in `production.ts`. AWS WAF is the first: from 1 February 2027 it bills each protected resource, and no longer access lists and rules. The new way applies once the prices are checked on or after that day. To see it before, set `"priceDate": "2027-02-01"` in the design file.

When a new version with other prices or formulas is deployed, the server works out every saved design again. The list then shows the old and new figures for designs whose cost or verdict moved.
