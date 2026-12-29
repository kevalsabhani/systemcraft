# SystemCraft reliability check: do the estimates match real life?

Checked 2026-12-22 against current AWS prices and quotas, published benchmarks, a database load test run for this check, and a robustness test of the engine's own decisions. The aim is to know which answers a user can trust today, and what has to change before SystemCraft is used for real capacity and cost decisions.

## Bottom line

The AI layer can't invent numbers: every figure comes from the engine, and the grounding gate blocks any other number. That held in a live test, where the gate caught a figure the model wrote itself. So trust depends entirely on the engine's inputs and formulas.

| Answer | Trust today | Why |
|---|---|---|
| **Unit prices** (per instance, per million requests, per GB) | **High** | They match AWS us-east-1 on-demand list prices to the cent on almost every row. |
| **Which components to resize, and relational vs NoSQL** | **High** | The same answer comes out in 57–100% of 500 trials with every capacity assumption moved by ±20–40%. |
| **Monthly total cost** (`standard` and `advanced`) | **Low: it understates** | It leaves out charges that grow with bytes and requests. A real bill for the same design is typically **2–6×** the estimate. |
| **Monthly total cost** (`production`) | **Medium** | It includes the charges that grow with traffic, but log volume and connection reuse are assumed, and no real bill has been compared. |
| **FEASIBLE when the busiest part runs above ~70%** | **Low** | The verdict flips in 13–80% of trials. A real database's latency also rises sharply above ~75% load. |
| **Latency (mean, p95, p99)** | **Medium below ~70% load, low above** | Measured latency was 0.4–0.8× the model below 70% load, and **9–81× higher** at 80–95%. |
| **"No limit" parts** (API gateway, functions, NoSQL, queues) | **Medium** | AWS account quotas apply, for example 10,000 req/s on API Gateway and 1,000 concurrent functions. `production` checks them; the other profiles don't. |

The `standard` profile must reproduce the base price chart, and it does (golden 28/28). None of the gaps below are engine bugs. They are limits of a single-number, list-price model. They matter once real users base real decisions on it.

## 1. Prices: accurate unit prices, incomplete totals

The chart's prices were compared with the AWS Price List bulk API (us-east-1, files dated 2026-09 to 2026-12-22):

- **Exact matches.** Every row is AWS list price × 730 h:
  - Fargate x86 (`compute.*`)
  - RDS db.t4g.medium / db.m7g.large / db.m7g.xlarge (`sql.*`)
  - ElastiCache Valkey (`cache.*`)
  - MSK (`broker.*`)
  - ALB with 1 / 5 / 20 LCU (`lb.*`)
  - DynamoDB on-demand, at the prices after the Nov 2024 cut
  - SQS, SNS, Kinesis, EKS
  - all 20 EC2 rows
- **Rounding differences:** S3 −13%, RDS Proxy +33%, Step Functions +20%; everything else within ±6%.

**What totals leave out.** Estimated for a 3-tier app at 1,000 req/s with 4 KB responses:

| Missing charge | Typical share of a real bill |
|---|---|
| Data sent out to the internet, $0.09/GB (the engine has this as an option, off by default) | ~40% |
| CloudFront per-request fee ($0.01 per 10k HTTPS requests) | large at high request rates |
| Log ingestion that grows with request count ($0.50/GB) | 12–30% |
| ALB capacity units billed on bytes and connections, not requests (~18 LCU vs the 1 assumed) | ~5% |
| High availability: RDS Multi-AZ ×2, cache replicas, one NAT per AZ | 10–15% |
| Traffic between Availability Zones ($0.01/GB each way) | ~7% |
| Burstable CPU credits (`sql.small` under sustained load: up to +$87.60/mo) | small, but changes which tier is cheapest |
| Savings Plans and reserved discounts (pull the other way) | −5 to −10% |

The chart prices that app at about $384/mo. The same design on real on-demand AWS is about $870/mo for infrastructure alone, and about $2,260/mo once egress and logs are included. The engine's own fixture shows the same effect: W1 goes from $322.15 to $700.58 when "data sent out" is switched on.

### The `production` profile (built 2026-12-23)

The `production` profile adds most of these charges, each as its own cost line with its formula and a link to the AWS price. The prices come from the AWS Price List API and are dated (`packages/knowledge/src/aws-prices.json`). `standard` and `advanced` never read them.

| Design | `standard` | `production` |
|---|---|---|
| 3-tier app, 1,000 req/s, 4 KB, with 30% headroom (2 load balancers, 6 tasks, 1 medium database) | $395.42 | $2,067.89 |
| W1 | $322.15 | $1,581.59, over its $1,500 budget, and its API runs at 80% where `production` allows 70% |

The $2,067.89 is 9% below the $2,260 estimated by hand above. Both are estimates; no real bill has been compared yet.

The largest uncertainty is the log volume. At the assumed 0.5 KB per request and service, logs are $657 of the $2,067.89. Set your own figure in the workload.

**Assumptions** (the engine has no better source for them):
- 0.5 KB logged per request by each compute, function, virtual machine or worker service
- replicas spread over two zones, with half the calls crossing between them
- about 10 requests per client connection, for load-balancer use
- CPU use equal to utilisation, for burstable credits

**AWS limits it checks** (built 2026-12-23; each failed limit names the part, the number and a fix):

| Limit | Default | Can be raised |
|---|---|---|
| API Gateway requests a second, all APIs together | 10,000 | yes: enter your quota |
| Lambda functions running at once, all functions together | 1,000 | yes |
| DynamoDB read and write units a second, per table | 40,000 each | yes |
| Payload size: API Gateway, Lambda, DynamoDB, SQS | 10 MB, 6 MB, 400 KB, 1 MB | no |
| Database connections, from the instance's memory | up to 5,000 | larger size or a pooler |
| Network of database and cache nodes, sustained | 0.26–1.88 Gbps by size | larger size |

It also warns about hot DynamoDB keys, new tables that need time to ramp up, and peaks that start before autoscaling reacts. Load balancers have no capacity limit here, because AWS scales them. The default target is 70% busy instead of 95%, because of the measured latency knee in §3.

**Still left out:** NAT gateways, log storage, backups beyond the free allowance, disks on virtual machines, support plans and free tiers.

## 2. Capacity: one number per tier has no defined meaning

The chart gives one "requests per second" figure per tier, but how much work one request is depends on the application:

| Component | Chart | Real world | Verdict |
|---|---|---|---|
| Relational DB, 2 vCPU (`sql.small`) | 500 req/s | **Measured here:** about 67,000 indexed point reads/s and about 6,600 simple write transactions/s. **Published sysbench on db.m7g.xlarge:** ~1,600 transactions/s of ~18 queries each. | Realistic only if one "request" is about 10 queries. Pessimistic 3–100× for simple queries. Optimistic once data exceeds memory. |
| In-memory cache (`cache.*`) | 10k / 30k / 60k | **Measured here:** ~77,000 GET/s at 2 KB, p50 0.4 ms. Real nodes are limited by network bandwidth (0.26–0.94 Gbps baseline). | Pessimistic 3–10× for small values. `cache.small` (t4g) throttles under sustained load. |
| Compute, per vCPU | 250 req/s | TechEmpower single-query test: ~320–4,000 req/s per thread. Real endpoints do 3–10× more work. | About right for Python/Ruby/PHP/Node. Pessimistic for Go and the JVM. |
| Load balancer (`lb.*`) | Hard limit of 1k / 5k / 20k | An LCU is a billing meter; ALB scales itself. | **Not a real limit.** The cost is understated instead. |
| API gateway, functions, NoSQL, queues | No limit | 10,000 req/s per account (API Gateway); 1,000 concurrent functions; DynamoDB new-table and per-partition limits, and throttling when traffic more than doubles within 30 min. | Optimistic above ~10k req/s and for sudden spikes. |

The model also leaves out:
- database connection limits (~400 on `sql.small`; replicas and many tasks use them up)
- autoscaling lag: ECS takes ~6 min to add tasks by default, so peaks shorter than that run on normal-hours capacity, and both the verdict and the "billed only during peaks" saving are optimistic
- cache hit ratios dropping after a deploy or failover
- replicas replaying every write

## 3. Latency: measured against a real database

Run for this check: `eval/bench/db-latency-bench.sh`. Postgres 16 was limited to **2 vCPU / 4 GB** (the shape of `sql.small`) on an 8-vCPU VM. Requests arrived at random (Poisson, `pgbench -R`) at 5–95% of the measured maximum, 25 s per level. The engine's laws below use this database's own base latency and maximum.

**Indexed point reads** (maximum 67,140/s, base 0.29 ms):

| Load | Measured mean | Measured p95 | Engine (M/M/1) | Advanced (M/M/2) | Measured ÷ engine |
|---|---|---|---|---|---|
| 20% | 0.29 ms | 0.4 | 0.36 | 0.30 | 0.8× |
| 40% | 0.28 | 0.4 | 0.48 | 0.35 | 0.6× |
| 60% | 0.29 | 0.5 | 0.72 | 0.45 | 0.4× |
| 70% | 0.41 | 0.6 | 0.97 | 0.57 | 0.4× |
| **80%** | **12.7** | **78** | 1.45 | 0.81 | **8.8×** |
| **90%** | **40.1** | **227** | 2.90 | 1.53 | **14×** |
| **95%** | **469** | **955** | 5.80 | 2.97 | **81×** |

**Simple writes** (maximum 6,607/s, base 3.35 ms):
- The mean was 0.8–3.7× the model, noisy from one level to the next.
- The tails were heavy: p95 was 5–10× the mean at several levels.
- Commit time on disk dominates writes, and the engine reports means only.

**What this means:**
1. Below ~70% load, the model's latency is a little pessimistic, which is harmless.
2. Above ~75%, real latency rises far faster than M/M/1 or M/M/c predict. The causes are effects neither formula models but which are common in production:
   - CPU-quota throttling in containers
   - more connections (64) than cores (2)
   - lock contention

   No fixed formula is safe in this range. It has to be calibrated per system.
3. A verdict of FEASIBLE at 80–99% utilisation, which the specification allows, is not a design a careful engineer would ship.

**Limits of this measurement:** one host, one run per level, the load generator on the same VM, and Docker CPU quotas. It shows the shape of the curve reliably; the exact multiples will vary.

## 4. Are the decisions robust?

Run for this check: `npm run reliability` (`eval/robustness.ts`). Each of 500 trials scales every bounded component's capacity by a random factor and moves cache hit ratios by ±0.10. Each trial then asks the engine the questions a user would ask.

| Question | Engine's answer | Same answer, capacity ±20% | Same answer, ±40% |
|---|---|---|---|
| W1 (busiest part at 80%) holds at its own workload | FEASIBLE | 76% | 50% |
| Pipeline (busiest part at 91%) holds | FEASIBLE | 47% | 20% |
| SaaS (busiest part at 80%) holds | FEASIBLE | 87% | 69% |
| Flash sale holds | INFEASIBLE | 100% | 100% |
| W1 at 3×: which components need resizing | lb1 + api1 + db1 | 100% | 100% |
| W1 at 3×: keep relational or move to NoSQL | keep relational | 100% | 100% |
| W1 at 3×: monthly cost after resizing | $400.01 | median $400 (p90 $523) | median $436 (p90 $524) |
| SaaS at 3× today's peak: which components need resizing | api1 + db1 | 57% | 59% |

- **Robust:** the direction of a decision (what to change, which option is cheaper).
- **Fragile:** a pass/fail verdict sitting close to its limit.
- **Skewed:** costs. When capacity turns out lower than assumed, resizing costs more, and there is no matching saving when it turns out higher. The point estimate therefore sits near the low end of the plausible range (p90 is up to +31%).

## 5. Fixed during this check

- **Unclear "surge" meaning (fixed in the UI and the Advisor).** Following the specification, a 3× surge sets the peak to 3× normal traffic rather than 3× today's peak. On three of the five samples that is *less* traffic than today (the pipeline already peaks at 5×, SaaS at 3×, the flash sale at 10×). For the flash sale the tool reported a "3× surge" cheaper than today. The What-if panel now marks levels at or below today's peak and says so in its answer. The Advisor's tool description says the same. The engine is unchanged, as the specification defines it.
- **Live Architect run (flash sale, $0.026).**
  - The search itself was right: FEASIBLE at $1,478.08, NoSQL, 12 candidates, the same as the deterministic baseline.
  - The LLM's explanation named a *rejected* candidate ("send the writes through a queue") as the accepted change. Every number in it was correct; only the change was wrong, and the gate checks only numbers.
  - Fix: code now writes the "Accepted change" sentence. The model gets the accepted changes as handles only, and a post-check rejects any reply that cites another change handle or quotes a rejected candidate's description. A rejected reply falls back to the code's explanation. Recorded-model tests cover both cases.
- **The optimiser picks designs at the edge.** "Cheapest design that passes" put the flash sale's API tier at 94% utilisation, deep in the measured at-risk range. The confidence chip now flags it. Production needs a headroom target for the Sizer and Architect (see P1 below).
- **Live AI test.** The LiteLLM gateway's schema validation found an Advisor tool schema that the API rejects. The AI could never have answered live. This is fixed, and a schema-rules test now covers every schema sent to the model.
- **Second live check (seven questions, $0.237).** Every run the model cited gave the same figures when repeated on the local engine. The live Architect found $718.35 where the search without AI stopped at $1,022.01. The check also exposed five faults, all changed since:
  - All five first Advisor drafts were refused, mostly for words our own prompt had used ("a fifth", "nine in ten"), for "90th percentile", or for the surge level in the question. The prompt no longer uses those words, the gate allows named percentiles, and code turns the asked surge level into its figure. In a replay, three of the five drafts now pass the wording rules.
  - The live Architect answer left out the note that a queue now sits ahead of a strongly consistent store.
  - It showed a generated ID (`q_a5bc91b9`) instead of the part's name.
  - Every Architect prediction was scored as wrong, because handles were not resolved. Re-scored, 13 of 21 were right.
  - A draft's rationale said the parts were spread over two regions; the engine models one. The prompt now forbids it, but no code checks it.

## 6. Roadmap to answers users can trust

In order of how much trust each step adds for the effort:

**P0: say how sure the answer is** (no new data needed). **Built 2026-12-22** in `packages/engine/src/confidence.ts`:
- The Summary has a line "Confidence if capacity varies by 20%" with "≈75% likely" (W1), and ⚠ when a part is at risk. Opening it gives the reasons. Calculation details has a "How sure" group.
- The Advisor gets the figures as `confidence.*` tokens.
- The estimate runs in a Web Worker after edits settle. It uses 200 runs seeded from the run hash, so the same design always gives the same figures, in the browser and on the server.
- Shares are shown to the nearest 5%, because 200 runs carry about ±2 points of sampling noise (measured over 40 seeds; ±3 before the draws were spread evenly on 2026-12-23).
- Item 3 is built as "cost to keep passing" (the median and 90th percentile cost after a Sizer repair, over the failing runs), plus the footnote of what is excluded. The as-entered design's cost doesn't move when capacity does, so a p10–p90 of it would be a false range.
1. Show a **confidence figure with every verdict**: "holds in 76% of plausible cases". Compute it with the robustness method in the browser; 200 engine runs take well under a second.
2. Add a **"safe" verdict tier**: FEASIBLE becomes "at risk" when any part runs above 70–75% at peak, matching the measured knee and SRE practice. Keep the specification's verdict alongside it.
3. Show **cost as a range** (p10–p90 from the same trials), with a footnote listing what is not included: list on-demand prices, data sent out off, no Multi-AZ, no logs.

**P1: complete the models**
4. **Costs that grow with traffic.** **Built 2026-12-23** as the `production` profile (§1):
   - turn data sent out on by default, priced from payload size
   - ALB LCU from bytes and connections
   - cross-AZ traffic
   - logs per request
   - a production preset with Multi-AZ on
   - burstable CPU credits
   - optional Savings Plan and reserved discounts
5. **Real limits for "no limit" parts.** **Built 2026-12-23** in the `production` profile (§1):
   - API Gateway 10k req/s and Lambda 1,000 concurrent executions per account
   - DynamoDB per-partition and ramp-up limits
   - database `max_connections` against tasks × pool size
   - cache network bandwidth by node type
6. **Headroom target for the Sizer and Architect.** **Built 2026-12-23**: 70% by default in `production`, and settable in every profile. A maximum peak utilisation, for example 70%, as an option, so "cheapest that passes" can become "cheapest that passes with headroom". Keep it off in the scored `standard` profile.
7. **Latency.** **Built 2026-12-23**: `production` uses M/M/c, 20 ms for a queue call, and warns above 75%. The knee of your own system comes from calibration (item 10), and the formula now doubles at that load. p95 and p99 follow your measured ones where you give them. Cross-zone hops (about 1 ms) are left out on purpose: they are smaller than the error of the rest.
   - M/M/c below the knee, and a calibrated knee above it (default 75%) instead of M/M/1
   - p95/p99 from measured distributions instead of the exponential tail
   - fixed overheads: ~1 ms per cross-AZ hop, and SQS at tens of milliseconds rather than 5 ms
8. **Built 2026-12-23** in the `production` profile, as CPU time per request: indexed reads and writes on a database, milliseconds of CPU anywhere else. Optional: without it, the chart's figure stays. The cost of a read and a write is derived from one published benchmark and our own ratio, so measure your own when it matters. Cache gets are not split out. **Define "one request"** as a mix of operations (for example: 3 indexed reads + 1 write + 1 cache get), and turn each component's capacity into a cost per operation. This replaces the meaningless single number.

**P2: calibrate to the real system**
9. **Open; costs money.** **Benchmark-backed defaults:** run `eval/bench/db-latency-bench.sh` (and `cache-latency-bench.sh` and `http-load.ts` next to it; all three can point at a real instance since 2026-12-23) on the real instance classes; store the results with their dates next to the price book.
10. **Built 2026-12-23, not yet tried on a real system** ([INTEGRATIONS.md](INTEGRATIONS.md)). **Import real metrics** (CloudWatch or Prometheus: req/s, CPU, p50/p99 per component), fit each component's capacity and knee to them, and report predicted vs observed error per component. This is "digital twin" mode in the build plan.
11. **Tools built 2026-12-23** (`compare-metrics`, `compare-bill`); no real bill compared yet. **Back-test and watch for drift:** keep predictions and compare them with real bills and metrics each month. Publish the error, and alert when it grows.
12. **Built 2026-12-23** for us-east-1, as a scheduled check that opens a pull request, and for six other regions as a cost comparison. **Live prices:** load the AWS Price List API on a schedule, store the version and date of every price, cover multiple regions, and re-run saved designs when prices change.

**Governance:** treat a change in the engine's numbers like a severe bug. Golden fixtures, property tests and this reliability check should run in CI. Publish the reliability report with each release, so users know what the tool is accurate for and where it isn't.

## Reference figures

What this build gives for its test samples. The examples in the app are other designs: they use the `production` profile. `packages/engine/test/documented-figures.test.ts` fails when one of these figures no longer matches the engine.

- **Sample 1** (`standard` profile): $322.15 a month, 127.09 ms, ≈75% likely to hold if capacity is 20% off.
- **Sample 1 at three times the traffic:** 3× surge resized $400.01 (+$77.86). With a NoSQL database instead, NoSQL at 3× $694.21, against $400.01.
- **Flash sale, best design found:** $1,478.08, after 29 designs sized. ≈45% likely to hold, as the API at 94% has little room.
- **Eval:** Golden fixtures 28/28, grounded answers 12/12. An edit on a 50-component design shows its new figures with p95 inside the 100 ms target.

## How to repeat this check

```bash
npm run reliability -- --check         # what CI runs: fails when an answer changes (eval/robustness.json)
npm run reliability                    # decision robustness, ±40% capacity (add: 500 0.2 for ±20%)
bash eval/bench/db-latency-bench.sh    # on a Linux box with Docker, ~10 min; results in ~/scbench/run.log
```

The price comparison used the AWS Price List bulk API (`https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/index.json`). The capacity and quota sources are listed in the research notes: AWS quota and pricing pages for ALB, API Gateway, Lambda, DynamoDB, SQS, Kinesis, RDS and ElastiCache; TechEmpower Round 23; the AWS RDS Graviton sysbench post; HikariCP's pool-sizing notes; and "The Tail at Scale".
