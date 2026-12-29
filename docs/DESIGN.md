# SystemCraft design document (as built)

Status: current as of 2026-12-23 (engine `engine-2.3.0`, price book `organizer-v1`, capacity model `capmodel-v2`).

This document describes what the code does, in enough detail to build an equivalent system from scratch.

Companion documents:
- [RELIABILITY.md](RELIABILITY.md): how far the numbers match real AWS.
- [OPERATIONS.md](OPERATIONS.md), [SECURITY.md](../SECURITY.md), [INTEGRATIONS.md](INTEGRATIONS.md): running it, protecting it, and the command line.

---

## 1. What it is

SystemCraft is an architecture decision tool for cloud backends. A user draws a design on a canvas: a load balancer, services, caches, databases, queues and the edges between them. They set a workload (requests per second, read share, payload size, peaks) and limits (monthly budget, latency). SystemCraft answers four questions with numbers it can prove:

1. **Will it hold?** Load, utilisation, backlog and latency per component, and a verdict: FEASIBLE, INFEASIBLE or INVALID.
2. **What will it cost?** A monthly cost from a price chart, line by line.
3. **What if?** Traffic surges, component swaps, vertical vs horizontal scaling, and inserting a queue or a cache.
4. **What is the cheapest design that meets the limits?** The Sizer for sizes, the Architect for structure.

An AI (Claude) explains trade-offs and drafts designs, but every number it states **comes from the engine**: in its prose a number is a token that resolves to an engine figure, and a grounding gate refuses a reply that types one itself. The gate also has rules for a true figure used wrongly; those are patterns, so they catch the known misuses and not every possible one (§6).

### Principles (these decide most trade-offs)

| # | Principle | Consequence |
|---|---|---|
| P1 | **One deterministic engine computes every number.** It is a pure function of the design, the workload and the catalogue. | No clock, randomness, network or LLM inside the engine. The same engine runs in the browser (instant feedback) and on the server (AI tools, API). |
| P2 | **The AI reasons; it never calculates.** | Tools take IDs, handles and choices from fixed lists, never a free number. Prose uses tokens. A gate blocks numerals, currency, percentages, multiplier words and verdict words. Reports are built by code. |
| P3 | **Everything works without an LLM.** | Every AI feature has a code path ("template" or "baseline") that answers from the engine. |
| P4 | **Every figure carries its provenance.** | A figure stores its ID, value, unit, state, formula, inputs, source and run ID. The UI's "Calculation details" re-derives figures with plain arithmetic. |
| P5 | **Component types are data.** | A new type is a registry row: trait, latency law, tiers, replica rules and pricing rules. It needs no engine code. |
| P6 | **Say how sure the answer is.** | Each verdict comes with a confidence estimate, an "at risk" flag and the costs it excludes (§8.6). |

---

## 2. System architecture

```
 Browser (apps/web: React 19 + React Flow + Tailwind)
   canvas · panels · Calculation details · stress test · tour
   ENGINE (same package, in the page) ── confidence estimate in a Web Worker
        │  HTTP JSON (x-session-id header)
        ▼
 Orchestrator (packages/orchestrator: Fastify 5, Node ≥20)
   engine API · scenarios · grounding gate · Advisor · decision report · Architect · draft
   spend meter · rate limits · trace store (JSONL file or Postgres) · serves the built web app
        │                                          │ llm.ts only
        ▼                                          ▼
 ENGINE (packages/engine, pure TS)            Anthropic Messages API (direct, or an
   load · capacity · burst · latency          Anthropic-compatible gateway such as LiteLLM)
   cost · checks · reliability · mutations
   Sizer · compare · scenarios · Architect · draft parser · confidence
        │ reads
        ▼
 KNOWLEDGE (packages/knowledge): price book (base chart), component registry, constants
 SHARED (packages/shared): types and HTTP contracts for every layer
```

**Dependencies point one way:** the web app imports the engine and calls the orchestrator over HTTP; orchestrator → engine → knowledge → shared. The web app, the orchestrator and the importers also read the knowledge base's names and prices directly, and every layer reads the shared types. `packages/engine/test/boundaries.test.ts` enforces it. The engine imports nothing from Node, the DOM, the network or the LLM SDK.

| When this fails | Then |
|---|---|
| A bad design | An INVALID result with codes; a malformed request gets 400 |
| No AI key, or the provider is down | AI features answer from code, labelled *without AI* |
| Server unreachable | The canvas, the Architect, the draft and the rule reader run in the open page; the Advisor and reports say that they need the server |
| Postgres down, no accounts | Traces go to a file or to memory, and live AI stops, because its spending could not be counted |
| Postgres down, with accounts | An open page goes on, and account requests get 503. The server does not start until the database answers |
| A long search | It runs in steps on the server and in a worker in the browser |

**Choices, and what they cost**

- **The engine in the browser and on the server:** instant feedback, but two runtimes that must agree, so a test compares them.
- **An LLM with tools, not a calculator:** numbers can be traced, but some good replies are refused.
- **M/M/1 latency:** reproducible, but real databases slow down sooner, so a passing design is marked at risk from 75% use.
- **The base chart's prices:** stable and sourced, but without logs, Multi-AZ or, unless switched on, data sent out; the app lists what is left out.
- **A greedy Architect:** fast and explained, but its result is "best found", not proven best.

**Repository layout** (npm workspaces, TypeScript, ESM):

```
packages/shared        contracts: Architecture, EngineResult, PValue, Mutation, API request/response types
packages/knowledge     pricebook.base.json (generated from reference/aws-component-price-chart.csv),
                       registry.ts (component types), capacityModel.ts (constants, defaults, advanced profile),
                       production.ts (AWS prices and assumptions of the production profile)
packages/engine        model.ts (validate + prepare), engine.ts (Steps 3–8), formulas.ts (per-node maths),
                       mutations.ts, sizer.ts, compare.ts, scenarios.ts, sensitivity.ts, confidence.ts,
                       options.ts (the options a question sets side by side: cheapest change, read replicas, every
                       overloaded part sized one way, queue or broker, designs that keep consistency), architect.ts, draft.ts, samples.ts (scored fixtures), examples.ts,
                       util.ts (rounding, hashing, decimal money)
                       limits.ts (AWS quotas, connections, network, payloads)
packages/integrations  terraform.ts, compose.ts, metrics.ts (calibration), bill.ts, check.ts, text.ts (Windows encodings), cli.ts → dist/systemcraft.cjs
packages/orchestrator  server.ts (routes), ai.ts (front of the AI files below), ai-run.ts (one AI request and its trace),
                       workspace.ts (runs, handles, tools), question.ts (what a question asks), advisor.ts,
                       template-advisor.ts (answers without a model), architect-ai.ts, draft-ai.ts,
                       grounding.ts, meaning.ts, meaning-options.ts, meaning-design.ts and vocabulary.ts (the gate; words.generated.ts is its word list),
                       pool.ts, worker.ts, turn.ts, work.ts (engine work in threads), limits.ts,
                       llm.ts (the only SDK user), meter.ts (daily limits), ledger.ts (their file), traces.ts, validate.ts, config.ts,
                       jobs.ts (background Architect runs), metrics.ts, platform/ (accounts: db.ts, store.ts, auth.ts, routes.ts)
apps/web               store.ts (state + engine runs), canvas/, panels/, components/, proveit.ts,
                       jobs.ts, background.ts and confidence.worker.ts (long work off the main thread)
eval                   golden fixtures, run-eval.ts (writes eval/REPORT.md), robustness.ts, bench/ (DB benchmark)
deploy                 setup.sh, systemd unit, nginx site, env template, golden request
e2e                    browser-check.mjs (83-step headless Chrome walk-through), a11y-check.mjs (WCAG 2.2 AA, every screen), backup-check.mjs (backup, restore, crash screen), accounts-check.ts (12 steps with accounts)
```

**Libraries:**
- Engine: `decimal.js` for money and `@noble/hashes` for SHA-256.
- Server: `fastify`, `@fastify/static`, `@anthropic-ai/sdk`, `openid-client` (sign-in) and `pg` (optional).
- Integrations: `yaml`.
- Web: `react`, `@xyflow/react`, `tailwindcss` 4 and `html-to-image` (lazy-loaded).
- Tests: `vitest` and `fast-check`.
- Builds: `vite` for the web app; `esbuild` bundles the server into `dist/server.js`.

---

## 3. Domain model

### 3.1 Architecture (input)

```ts
Architecture {
  id; name?; nodes: ArchNode[]; edges: ArchEdge[]; lineItems?: {priceId, quantity}[];
  workload: Workload; constraints: Constraints;
  profile: "standard" | "advanced" | "production"; priceBookVersion; capacityModelVersion; multiTenant?
}
ArchNode { id; type; label?; tier: { instanceSize: chartRowId, replicas }; commitment?; entryShare?; config: NodeConfig; position? }
ArchEdge { from; to; mode: "sync" | "async"; traffic?: "read" | "write" | "both" (default both);
           ratio?: number (requests sent per matching request; <1 splits, >1 fans out; default 1);
           locality?; retryRate? (0..10, used only in the failure run) }
NodeConfig { cacheHitRatio?, fronts?, storageGb?, consumerRatePerReplica?, capacityRpsPerReplica?, baseLatencyMs?,
             azCount?, multiAZ?, cs2?, capacityScale?, … }
```

**Identifiers:**
- Node IDs match `^[A-Za-z][A-Za-z0-9_-]{0,63}$`.
- An edge's ID is always `from~to`, so there is at most one edge per ordered pair.

**Relational DB replicas:** `tier.replicas` = 1 primary + (replicas − 1) read replicas.

**Legacy (v1) design files load:** `ops`, `fanout`/`weight`, `callsPerRequest`, `peakHoursPerDay`, the `cache` type and `readReplicas` are mapped when the design is prepared.

### 3.2 Workload and constraints

| Field | Default | Range | Meaning |
|---|---|---|---|
| `rps` | 100 | 0 to 1,000,000 | normal request rate |
| `readRatio` | 0.8 | 0 to 1 | share of requests that are reads |
| `avgPayloadKB` | 2 | 0.01 to 100,000 | response size (data sent out, NoSQL units) |
| `peakMultiplier` m | 1 | 1 to 1,000 | **the peak rate is rps × m** |
| `peakDurationMin` | 60 | 1 to 43,800 | length of one peak |
| `peaksPerMonth` | 4 | whole number, 0 to 1,000 | |
| `completionWindowMin` | 60 | 1 to 100,000 | how long queued (buffered) work may take to clear |
| `peakProvisioning` | `during_peak` | `during_peak` or `always` | bill the extra replicas only during peaks, or all month |
| `includeTransferOut` | false | | add internet data-out cost |
| `budgetMonthlyUSD` | null | ≥ 0 or null | budget check; null means not applicable |
| `maxLatencyMs` | null | > 0 or null | latency check |
| `latencyStat` | mean | mean, p95 or p99 | which worst-path statistic the latency check uses |
| `maxUtilisation` t | 0.95 | 0.1 to 1 (UI offers 0.95 and 0.70) | capacity-check threshold |
| `requireN1` | false | | FEASIBLE also requires RESILIENT (§5.10) |

Derived values:
- Peak rate: `peak = rps × m`.
- One peak's length in seconds: `T = peakDurationMin × 60`.
- Peak hours a month: `Hp = m > 1 ? min(730, peaksPerMonth × peakDurationMin / 60) : 0`.
- Normal hours: `Hn = 730 − Hp`.
- Rate-weighted hours: `hourFactor = Hn + m × Hp`.

The month is **730 hours**. **1 GB = 1,000,000 KB.**

### 3.3 Figures (output)

Every output number is a `PValue`:

```ts
PValue { id?, value: number|null, unit, state?: "OK"|"SATURATED"|"NEVER_DRAINS"|"NOT_APPLICABLE",
         formula, formulaId?, inputs, source, sourceUrl?, runId, nodeId?, approximate? }
```

- `EngineResult.figures` maps figure IDs to figures. Examples: `total.cost`, `path.worst.latency`, `node.db1.utilisation.sync`, `check.capacity.max_utilisation`, `input.rps`.
- **Storage rule:** each figure is computed at full precision and stored once, rounded to two decimals, half away from zero. Thresholds (health, checks, the Sizer) test the **stored** values, so the UI, the API and the gate always agree.
- Money uses decimal arithmetic and is rounded half up to the cent per cost component.

---

## 4. Knowledge base

### 4.1 Price book (`organizer-v1`)

**Source:** `reference/aws-component-price-chart.csv`, the base price chart.
- 71 rows with columns `ID, Component, Size or type, Price USD, Per, Capacity RPS (assumed), Latency ms (assumed)`.
- Rules stated in the chart: a line costs price × quantity, a month is 730 hours, and monthly requests = rps × 2,628,000.
- `packages/knowledge/scripts/gen-pricebook.ts` turns the CSV into `pricebook.base.json`. A test checks the two agree.

Row families:

| Rows | Price | Capacity |
|---|---|---|
| `lb.small/medium/large` | ALB + 1/5/20 LCU | 1k/5k/20k rps, 1 ms |
| `compute.small/medium/large` | Fargate 1/2/4 vCPU | 250/500/1,000 rps, 20 ms |
| `sql.small/medium/large`, `sql.replica`, `sql.storage` | RDS db.t4g.medium / m7g.large / m7g.xlarge | 500/1,500/3,000 rps, 5 ms |
| `cache.small/medium/large` | ElastiCache Valkey | 10k/30k/60k rps, 1 ms |
| `broker.*` | MSK | 1k/10k/20k |
| `nosql.read/write/storage` | DynamoDB on-demand | elastic |
| `apigw.tier1/tier2` | first 300 M / beyond, banded | |
| `function` | Lambda per million requests | |
| `queue`, `pubsub`, `stream` | per-request (stream per shard-month) | |
| `cdn` | data out, $0.09/GB | |
| `vm.*` | 20 EC2 types | |

Other rows: object store, NAT, WAF, DNS, logging and others. Every price was verified against the AWS Price List on 2026-12-22; see RELIABILITY.md §1.

A **blank capacity cell means no capacity limit** ("elastic"). Prices are list on-demand, us-east-1.

### 4.2 Component registry (`registry.ts`)

Each type has:
- a **trait**: how it passes load on
- a **latency law**
- a **capacity kind**: `chart_tier` (from the chart), `elastic` (no limit), `user` (capacity set per node) or `consumer` (messages/s per replica)
- tiers, a maximum replica count, which loads replicas add capacity for, whether it scales on demand for peaks
- pricing rules
- swap targets
- an availability figure (AWS SLA)
- `cs2` (service-time variability, used by the advanced profile)
- optional flags that replace any branch on a type's name:
  - `managedRedundancy`: the provider keeps it redundant across zones (the load balancer). Like an elastic service, it is not a single point of failure, and the lose-one-replica test skips it.
  - `insertAs: "cache" | "queue"`: the type the `insert_cache` / `insert_queue` changes add.
  - `advancedUnits` on a per-request pricing rule: `sqs_chunks` (3 API calls × 64 KB chunks), `read_units` / `write_units` (DynamoDB 4 KB / 1 KB units). These are the advanced profile's billing units per request.

The engine's logic contains no type ID, and `packages/engine/test/no-type-ids.test.ts` enforces it: it scans every logic file for a registry type ID written as a string literal. Only the sample designs, the examples and the draft templates are exempt, because they hold designs as data. A new type that reuses a trait is a registry row and nothing else.

Every row of the price chart maps to its official AWS pricing page (`pricingUrls.ts: priceRowUrl`). The map is kept apart from the generated price book, which must stay identical to the chart's CSV. Every cost figure, cost line, line item and the data-out figure carries that URL as `sourceUrl`.

| type | trait | latency law | capacity | tiers | max replicas | replicas add | peak scaling | pricing drivers |
|---|---|---|---|---|---|---|---|---|
| api_gateway | pass_through | flat | elastic | apigw.tier1 | 1 | – | no | requests, banded >300M at apigw.tier2 |
| load_balancer | pass_through | flat | chart_tier | lb.* | 10 | R, W | no | replica_months |
| compute | pass_through | queueing | chart_tier | compute.* | 100 | R, W | **yes** | replica_months |
| serverless | pass_through | flat | elastic | function | 1 | – | no | requests |
| relational_db | **sink** | queueing | chart_tier | sql.* | 16 | **R only** | no | primary_months; read_replica_months (sql.replica); gb_stored (sql.storage) |
| nosql_db | sink | flat | elastic | nosql.read | 1 | – | no | read_requests; write_requests; gb_stored |
| object_storage | sink | flat | elastic | objectstore | 1 | – | no | gb_stored |
| memory_cache | **read_absorber** | queueing | chart_tier | cache.* | 20 | R, W | no | replica_months |
| message_queue | **buffer** | flat | elastic | queue | 1 | – | no | requests |
| message_broker | buffer | flat | chart_tier | broker.* | 10 | R, W | no | replica_months |
| cdn | pass_through (its hit ratio, 0 until set, takes reads off) | flat | elastic | cdn | 1 | – | no | gb_out |
| virtual_machine | pass_through | queueing | user | vm.* | 100 | R, W | yes | replica_months |
| worker | pass_through | queueing | consumer | worker | 100 | R, W | yes | replica_months |
| pubsub | buffer | flat | elastic | pubsub | 1 | – | no | requests |
| websocket | pass_through | flat | elastic | websocket | 1 | – | no | requests |
| search | sink | queueing | user | search | 10 | R only | no | replica_months |
| dns | pass_through | flat | elastic | dns.zone | 1 | – | no | monthly_units (dns.zone); units_per_request (dns.query) |
| firewall | pass_through | flat | elastic | waf.acl | 1 | – | no | monthly_units (waf.acl); monthly_units (waf.rule); requests (waf.request) |
| auth | sink | flat | elastic | auth | 1 | – | no | monthly_units (auth) |
| nat_gateway | pass_through | flat | elastic | nat.base | 1 | – | no | monthly_units (nat.base); gb_moved (nat.data) |
| workflow | pass_through | flat | elastic | workflow | 1 | – | no | units_per_request (workflow) |
| event_bus | buffer | flat | elastic | events | 1 | – | no | requests (events) |
| data_stream | buffer | flat | user | stream | 200 | R, W | no | replica_months |
| document_db | sink | queueing | user | docdb.medium, docdb.large, docdb.xlarge | 16 | R | no | replica_months; gb_stored (docdb.storage); units_per_request (docdb.io) |
| vector_store | sink | flat | elastic | vectors.ocu | 1 | – | no | monthly_units (vectors.ocu); gb_stored (vectors.storage) |
| file_storage | sink | flat | elastic | files | 1 | – | no | gb_stored (files); gb_moved (files.read); gb_moved (files.write) |
| warehouse | sink | flat | elastic | warehouse | 1 | – | no | monthly_units (warehouse); gb_stored (warehouse.storage) |
| ai_model | sink | flat | elastic | model.micro, model.lite, model.pro | 1 | – | no | units_per_request; units_per_request |
| email | sink | flat | elastic | email | 1 | – | no | units_per_request (email) |
| external_api | sink | flat | user | external | 1 | – | no | monthly_units (external) |

The last 14 were added on 2026-12-23. Their prices are AWS's (`EXTRA_COMPONENT_ROWS` in `production.ts`, or the chart's rows). They need these pricing drivers:
- `units_per_request`: a quantity per request that the node sets in `config.units`, such as tokens for an AI model or steps for a workflow. `UnitSetting` gives its label and default.
- `monthly_units`: a quantity a month that traffic doesn't give, such as firewall rules or monthly users.
- `gb_moved`: the payload that passes through, for reads, writes or both.
- `shared` on `gb_stored`: storage billed once, however many copies read it (DocumentDB).

`documentedCapacity` is a `user` type's default capacity where AWS publishes one (1,000 records a second for a shard). `fixedTier` keeps the Sizer from changing a choice of quality, such as the AI model.

Swap targets:

| Type | Can swap to |
|---|---|
| load_balancer | api_gateway |
| api_gateway | load_balancer |
| compute | serverless |
| serverless | compute |
| relational_db | nosql_db |
| nosql_db | relational_db |
| message_queue | message_broker |
| message_broker | message_queue |
| virtual_machine | compute |

### 4.3 Constants (`capacityModel.ts`)

- **STANDARD:**
  - 730 hours a month
  - health bands: Healthy < 70%, Warning 70–95%, Critical > 95%
  - 1 GB = 1,000,000 KB
  - data out is priced at the `cdn` row
- **WORKLOAD_DEFAULTS:** see §3.2.
- **ADVANCED profile:**
  - replica scaling efficiency for SQL read replicas
  - commitment discounts (`ri_1y`, `sp_3y`, `spot`)
  - SQS 64 KB billing chunks
  - DynamoDB 4 KB read and 1 KB write units
  - Multi-AZ doubling, of the instances and of their storage
  - M/M/c latency with Allen–Cunneen variability
- **PRODUCTION profile** (`production.ts`, prices in `aws-prices.json`): everything in ADVANCED, and
  - AWS's own price for every row, and the charges the chart leaves out (RELIABILITY.md §1). A row of the chart keeps the chart's two decimals until AWS's price no longer rounds to them
  - AWS's new ways of billing, from their first day (`repriced`, `pricingRules`). The day is an input: `priceDate` in the design, or else the day the prices were last checked, as the engine has no clock
  - account quotas, payload limits, and the memory, CPUs and sustained network of each tier's hardware
  - a 70% default target, 20 ms for a queue call, no capacity limit on a load balancer
- **`modelVersion`** = `"m-"` + the first 16 hex characters of SHA-256 of the canonical JSON of {registry, price book, constants}. It changes whenever any of these data change. Checking the prices again without finding a change does not move it, nor any result.

---

## 5. The engine (`runEngine(arch) → EngineResult`)

The pipeline has eight steps. Nodes and edges are processed in ID order, and ties go to the smallest ID.

### 5.1 Step 1: validate and normalise (`model.ts: prepare`)

1. **Structure first.** These are refused at once, before any other work:
   - `nodes`/`edges` not lists: `INVALID_STRUCTURE`
   - more than 200 nodes or more than 400 edges: `DESIGN_TOO_LARGE`
   - a node or edge that isn't an object: `INVALID_STRUCTURE`
   - config nested deeper than 8 levels: `INVALID_SETTING`
   - a line item without a `priceId`, or with a quantity that is not a number from 0 to 1,000,000,000: `INVALID_SETTING`
   - a virtual machine or search cluster with no capacity, or a worker with no consumer rate: `NO_CAPACITY_SET` (warning; the part is treated as having no limit)
2. **Workload:** ranges as in §3.2; a breach is `INVALID_WORKLOAD`. An **empty design** is checked first and returns FEASIBLE at $0, whatever the workload.
3. **Nodes:**
   - Errors: `INVALID_ID`, `DUPLICATE_ID`, `UNKNOWN_TYPE`, unknown tier.
   - Replicas must be whole numbers from 1 to the type's maximum.
   - Settings are validated. User capacities, consumer rates and `capacityScale` must be from 0.000001 to 1,000,000,000; `baseLatencyMs` and `cs2` from 0 to 1,000,000; hit ratio 0–1; storage 0–1,000,000 GB; `entryShare` above 0, at most 1,000,000,000; `azCount` a whole number from 1 to 6; `multiAZ` and `pooler` true or false.
   - A missing hit ratio or storage size takes its default, with the warning `MISSING_SETTING_DEFAULTED`.
4. **Edges:**
   - The ID must be `from~to` (`DUPLICATE_ID` otherwise).
   - Errors: `DANGLING_EDGE`, a mode not sync/async, traffic not read/write/both, a ratio outside 0–1,000, a retryRate outside 0–10.
   - Lookups use Sets, so a large design costs linear time.
5. Any error makes the verdict **INVALID**, and no figures are produced.
6. **At the end,** settings that are each within their limits can still multiply past what a number holds (a hundred calls of a thousand each). A figure that is not finite, money above 1e13 or any other figure above 1e18 gives INVALID with `FIGURE_OUT_OF_RANGE`.

### 5.2 Step 2: prepare the graph

- **Entry points** are nodes with outgoing edges and no incoming edge. A lone single node counts as an entry point.
- A node with no edges at all is **disconnected**: it gets a warning, carries no load, and its cost still counts.
- No entry point at all is the error `NO_ENTRY_POINT`. Every part then has a connection coming in, so the message names the one that closes the loop, most often an answer drawn back to the front.
- A cache with no data store behind it or beside it gets the warning `CACHE_WITHOUT_STORE`: what it misses has nowhere to go.
- A part that passes requests on, but whose connections carry only reads or only writes while the other kind reaches it too, gets `READS_STOP_HERE` or `WRITES_STOP_HERE`. A connection with a traffic ratio of 0 counts as none, and the message names it. The screen then says "Some reads have nowhere to go" above the checks, because a design can pass only for what is missing.
- **Cycles:** an iterative depth-first walk from each entry, edges in ID order. An edge that closes a cycle becomes a **back edge**: it carries no load, with the warning `CYCLE_BROKEN`.
- Nodes not reached from any entry point are **unreachable**: warning, no load.
- A topological order of the reached nodes, smallest ID first, drives Step 3.

### 5.3 Step 3: propagate load as four shares

Load is tracked as **shares of the peak rate, in percent**, split four ways: read-sync `rs`, write-sync `ws`, read-buffered `rb`, write-buffered `wb`.

1. **Entry points** receive reads `r%` and writes `(100 − r)%`. These are split equally between entry points, or in proportion to `entryShare` when every entry sets one.
2. **Visiting nodes in order:**
   - A node passes on its shares according to its trait:
     - `pass_through` and `buffer` pass everything on.
     - `sink` passes nothing on, and an edge leaving a sink gets the warning `EDGE_FROM_SINK`.
     - `read_absorber` (cache) passes on `(100 − hit%)` of reads and all writes.
   - On each outgoing edge:
     - reads travel if `traffic ∈ {read, both}`, multiplied by `ratio`
     - writes travel if `traffic ∈ {write, both}`, multiplied by `ratio`
   - **A buffer turns everything it sends into buffered load:**
     - `rb = (rs + rb) × read factor`
     - `wb = (ws + wb) × write factor`
     - any other trait keeps sync as sync and buffered as buffered.
   - **Async edges matter only when they leave a queue.** An async edge from anything else stays sync (warning `ASYNC_WITHOUT_QUEUE`).
   - **Cache-aside drawing** (`fronts`): when a sender calls both a cache (with `config.fronts = X`) and X, its reads to X are reduced by the cache's hit ratio of the reads the cache is sent (`min(1, cache ratio ÷ X's ratio)`). Caches that split the reads add up; caches that see the same reads work one after the other. A cache that also calls X itself gets the warning `MISSES_COUNTED_TWICE`.
     The latency of this drawing is the longer of the two routes drawn (sender → X, or sender → cache). The lookup that comes before a miss is not added to the route to X, because the drawing has no edge from the cache to X. Draw the cache in line (sender → cache → X) to count it: in Sample 1 that is 127.09 ms against 126.00 ms.
3. **Loads in req/s:** `load = peak × share / 100`. Normal-time load is the peak load divided by m.
4. **Failure run** (§5.10): every edge's ratio is multiplied by `(1 + retryRate)`.

### 5.4 Step 4: capacity and utilisation (F-CAP)

Per-replica capacity C:
- the chart's capacity for `chart_tier`
- the node's `capacityRpsPerReplica` or `consumerRatePerReplica` for `user`/`consumer`
- none for `elastic` (no limit)
- multiplied by `config.capacityScale` when it is set

**Measured capacity** (production, `chart_tier` types): `config.measured = {rps, tier}` replaces the chart's figure for that tier. The other tiers, and the read replicas, scale with it in the chart's proportions.

**What one request does** (production; compute, virtual machines, relational and document databases): `config.work = {reads, writes, cpuMs}`. Then `C = vCPUs × 1,000 ÷ CPU ms per request`, with 0.0463 ms for an indexed read and 0.463 ms for a write transaction (`WORK` in `production.ts` shows where they come from). A measured capacity goes before it. Memory is not modelled.

Total capacity with n replicas: `C + (n − 1) × Cr`.
- `Cr` is C, except on a relational DB, where it is 1,500: the chart's `sql.replica` row prices a replica but leaves its capacity blank, so the capacity of the `sql.medium` row is used.
- Capacity for reads and for writes depends on which loads replicas add. **A relational DB's writes see only the primary's C**: this is the **write floor**.
- **Utilisation** = `R / capR + W / capW`, for the sync loads (`us`), the buffered loads (`ub`) and both together (`u`). Stored as percentages.

### 5.5 Step 5: burst, backlog and drain (F-BURST)

With t = maxUtilisation (as a fraction):
- `headroom = max(0, t − us)`
- `excess = max(0, ub − headroom)`
- `served = max(us, min(u, t))`
- `backlog = excess > 0 ? (rb + wb) × (excess / ub) × T : 0` (messages)
- `drain minutes = excess > 0 ? (T × excess) / (t − u/m) / 60`. It is **NEVER_DRAINS** when `t − u/m ≤ 0`, when there are no normal hours, or when draining takes longer than the normal time between two peaks (normal hours a month ÷ peaks a month): each peak would then add to what the last one left.

**Queue lag** (F-BURST-06), shown on each buffer node b:
- `backlog.peak(b) = messages a second into b × T × unread`: the deepest the queue gets, in b's own messages (a reader that makes three writes for each message leaves the same messages waiting, not three times as many). The messages into b are those the design is offered: behind another queue whose readers fall behind they arrive more slowly, so the second queue's figure is an upper bound.
- `unread` is the share of a peak's messages that the readers leave waiting, `excess ÷ ub` for each. Readers that share the messages out add up; when each message goes to every reader, the slowest decides.
- A broker that takes messages from another queue and is itself too slow counts among the v below, so its own backlog shows when it is the largest.
- `lag.peak(b)` is the largest `T × excess(v) / (t − us(v)/m) / 60` minutes over all its receivers v (not only w): how long a message that arrives as the peak ends waits at most.
- **How lag differs from drain:**
  - Lag divides by the headroom left after the consumer's **sync** load only.
  - Drain divides by the headroom left after **all** its normal load, `t − u/m`, including the buffered messages that keep arriving after the peak.
  - So lag ≤ drain. That message is served before the later arrivals, while the queue is only empty once those are cleared as well.
  - Example, a queue whose worker falls behind in the peak: lag 12.63 min, drain 22.50 min.

**Offered load, not throughput, downstream of a busy consumer.** A queue's consumer passes on the load it is offered, even when it can't keep up in the peak. In that example the database is charged the 300 writes/s that arrive, though the worker serves at most 228/s. So a node's four loads never depend on any node's size.
- **Why:**
  - It is what lets the Sizer size each node on its own (§7).
  - It is conservative: it shows the load the database must absorb once the consumer is sized to keep up, which is what the design is for.
- **How the shortfall is reported instead:** the consumer's backlog, its drain time and the drain check, which fails the verdict when the backlog doesn't clear in time. Nodes downstream of a SATURATED node carry the `downstream_of_saturated` flag (F-LAT-05).

### 5.6 Step 6: health

- **No capacity limit:** `healthy` (basis: no capacity limit).
- **No buffered excess:**
  - Healthy below 70%, Warning 70–95%, Critical above 95%.
  - These test the stored `u` (all load); the capacity check (§5.9) tests sync utilisation only.
- **Buffered excess:** `saturated_draining` if it drains within the completion window, else `critical`.

### 5.7 Step 7: latency (F-LAT)

**Base latency B:** the node's `baseLatencyMs`, else the chart's latency, else the type's assumed latency, else 0.

**Per node:**
- No capacity limit: B.
- `served ≥ 100%`: **SATURATED** (null). It is never capped.
- `flat_until_limit` law: B.
- `queueing` law: `B / (1 − served)` (M/M/1).
- Advanced and production profiles with n > 1: M/M/c, `B + ErlangC(c, ρ) × B / (c(1 − ρ)) × (1 + cs2) / 2`.
  - A read replica takes no writes, so the write share of a database waits at the primary alone (c = 1), and only the read share is spread over the copies.
  - One copy follows the chart's M/M/1. A `cs2` set on the part itself applies to one copy too.

- **Measured knee** (production): with `config.observedLatency.kneePct`, the formula is read at a stretched load, so that its latency doubles where the real part's did. Loads up to the knee map onto 0 to the formula's own doubling point, and the rest onto that point to 100%.

**Path figures:**
- **Worst path (`path.worst.latency`):** the slower of the longest route a read takes and the longest a write takes. A route never joins a connection that carries only reads to one that carries only writes. The request path is the reached nodes along sync edges, plus a queue's sync producers. Async edges out of a queue are not followed. It is computed with dynamic programming in reverse order; ties go to the smallest ID. If any node on the path is saturated, the path is SATURATED. `criticalPath` lists its nodes.
- **Expected latency (`path.expected.latency`):** Σ over request-path nodes of `load.sync / peak × latency`.
- **Between peaks** (`SLOW_BETWEEN_PEAKS`, warning): with `during_peak` billing the total counts fewer copies between peaks, chosen by how full they are. When those copies would miss the latency limit, the run says so and names `costAlways`, the cost of keeping the peak's copies. When they would not, `FEWER_COPIES_BETWEEN_PEAKS` (info) says that the total counts fewer copies between peaks, and what every copy all month would cost: this is why a design with peaks can cost less than the same one without.
- **Repeated calls:** the worst path counts each part once per request, even when an edge carries several calls per request (ratio above 1). That assumes the calls run in parallel, and the engine warns with `REPEATED_CALLS_IN_PARALLEL`. The mean service time does weight every call.
- **A function's run time** (production) includes the time it waits for the parts it calls, so its GB-seconds are added after the path latencies are known (`withDuration`): requests × (run time at peak − the milliseconds already in the price per million) × GB. The Sizer sizes without this charge, re-checks the budget with it, and then claims `best_found`, not `proven_minimum`.
- **p95/p99 (approximate):** `worst + (ln(1/(1 − q)) − 1) × √Σ latency²` along the worst path (exponential-sum approximation). In production, a part with a measured percentile (`observedLatency.p95`, `p99`, as multiples of its mean) uses that in place of `ln(1/(1 − q))`: `worst + √Σ ((multiple − 1) × latency)²`.

### 5.8 Step 7b: cost (F-COST)

Per node, for each pricing rule of its type:

| driver | cost |
|---|---|
| `replica_months` | price × replicas. Under `during_peak` with m > 1, for types that scale for peaks: `price × (normalReplicas × (730 − Hpd) + n × Hpd) / 730` |
| `primary_months` | price × 1 (relational DB primary) |
| `read_replica_months` | (n − 1) × `sql.replica` price |
| `gb_stored` | storageGb × n × price per GB-month |
| `requests` / `read_requests` / `write_requests` | requests a month ÷ 1,000,000 × price. Requests a month = `(load / m) × 3,600 × hourFactor`. API Gateway is banded, for each gateway on its own (the chart does not say how several share a band; AWS counts them together, so two large gateways cost a little less than shown), and billed as **two lines**, so every line is price × quantity: `requests` (the first 300 M at `apigw.tier1`) and `requests.band2` (the rest at `apigw.tier2`). The first band is whole cents, so the split never moves a total. |
| `gb_out` (CDN) | read requests a month × payload KB ÷ 1,000,000 × price |

- `normalReplicas`: the smallest k from 1 to n whose stored utilisation at the normal rate is ≤ t.
- `Hpd` = peak hours plus drain hours: `min(730, Hp + peaksPerMonth × drainMinutes / 60)`. It is 730 when the backlog never drains.
- **Data sent out** (`includeTransferOut`): `rps × r% × 3,600 × hourFactor × payloadKB / 1,000,000` GB at the `cdn` price. GB the CDN already bills are subtracted. In `standard` and `advanced` it is one cost line, `system.data_out`; `production` has a line for each volume band.
- **Line items** add cost-only rows (`priceId × quantity`), each with its row's pricing URL.
- **`costBreakdown(result)`** (`breakdown.ts`) gives `{ total, rows: { nodeId, label, type, cost, sharePct }[], other: { cost, sharePct } }` from engine figures:
  - `rows` are the parts with a cost, most expensive first.
  - `sharePct` is a percentage of the total, to 2 decimals.
  - `other` (data sent out and line items) is `total − Σ rows`, exact to the cent.
  - The interface's "Where the money goes" draws it, with no arithmetic of its own.
- **Messages** name parts by label with the id ("Booking API (api1) works at 104%…") and format money ("$322.15 is above the $300.00 budget, by $22.15"). Codes and figure IDs are unchanged.
- **Billing modes:** two totals are always computed, `costAlways` and `costDuringPeak`. `total.cost` is the one the workload's mode selects.

**Production profile.** It keeps the advanced refinements and adds the charges a real AWS bill has. `PRODUCTION_TYPES` says which component types have which charge, so the engine names no type:

| Charge | Monthly quantity | On by default |
|---|---|---|
| Data sent out | reads × payload GB, less what a CDN serves, in volume bands | yes; `includeTransferOut: false` turns it off |
| Load balancer | hours × $0.0225, plus LCU-hours × $0.008. LCU = the larger of GB an hour and new connections a second ÷ 25, at 10 requests per connection. The tier price is not billed | yes |
| Logs | requests × `logKbPerRequest` (default 0.5 KB) × $0.50 per GB, per service | yes; 0 turns it off |
| Between zones | GB on each connection × share crossing × billed sides × $0.01. The share is 0.5, or 1 for `cross_az` and 0 for `same_az`. Two compute parts have two billed sides; a managed database or cache has one. Load balancers and regional services have none | yes |
| Standby | relational database: one more instance and its storage. Cache, broker and search: one more node when there is only one | yes; `multiAZ: false` turns it off |
| CPU credits | vCPUs × (utilisation − baseline) × hours, on burstable tiers | yes |
| Requests to object storage and a CDN | requests × price per million | yes |
| Large payloads | a request counts as payload ÷ `billingKb` requests, rounded up (API Gateway 512 KB, pub/sub 64 KB) | yes |
| Function run time | GB-seconds beyond what the price per million holds (§5.7) | yes |

- `priceFor(id, profile)` reads the AWS row first in production and the chart otherwise.
- Data sent out and traffic between zones belong to the whole design (`systemCosts`). No sizing changes them, so the Sizer adds them as a constant.
- A production run hashes this data into its `modelVersion` and its run hash, and names it in `priceBookVersion`. Other profiles keep their run ids.
- With a standby billed, the part counts as redundant. Replicas count as spread over two zones unless `azCount` is set.

### 5.9 Step 8: checks and verdict

| check | passes when | not applicable when |
|---|---|---|
| capacity | the largest stored `utilisation.sync` ≤ t, some part is connected when there is traffic, and no part on the path is SATURATED | never |
| drain | every node with buffered load drains within the completion window (NEVER_DRAINS fails) | no buffered load |
| budget | total.cost ≤ budget | budget is null |
| latency | the worst-path statistic (`latencyStat`: mean, p95 or p99) ≤ maxLatencyMs (SATURATED fails) | limit is null, or no part is on a request path |
| limits (production only) | every AWS limit in `limits.ts` holds | no part has one |

**AWS limits** (`awsLimits`), as `used / limit`:
- **Per account:** API requests a second over all gateways; functions running at once = max(rps × duration, rps ÷ 10) over all functions, where duration includes everything the function waits for. `architecture.quotas` replaces a default.
- **Per table:** read units (4 KB) and write units (1 KB) a second.
- **Per part:** payload size; database connections = Σ callers (replicas × pool size, or functions running), looking through a cache, against `memory / 9,531,392` up to 5,000 (a pooler removes the limit); network = the larger of data in and out per node, against the tier's sustained rate.

The verdict is **FEASIBLE** when every applicable check passes, and also, with `requireN1`, when the design is RESILIENT. Otherwise it is **INFEASIBLE**, or **INVALID** after any Step 1 error. Each failed check names its `limiting` node and figure.

### 5.10 Reliability (informational unless `requireN1`)

- **Availability:** `Π over request-path nodes (1 − (1 − A)^k)`.
  - A is the type's SLA figure.
  - k is the number of replicas across distinct AZs (`azCount`), or 2 with a billed standby (advanced and production profiles).
  - Independent failures are assumed. The figure is marked approximate.
- **Single points of failure:** stateful or reached nodes with one replica and no Multi-AZ.
- **RESILIENT:** for every node with more than one replica, re-run the engine with one replica removed (and `readReplicas` dropped), with retries amplifying edge ratios. Every node must still pass capacity, drain and latency.

### 5.11 Determinism and identity

- **Run hash:** SHA-256 of the canonical JSON (sorted keys) of the engine input with positions, labels and edge IDs removed, nodes and edges sorted, plus:
  - the **normalised** workload (so writing out a default doesn't change the hash)
  - the profile
  - the price book version
  - the engine version
  - the part of the model it depends on: the price book, the constants, and the registry rows of its own component types. So adding a component that a design does not use leaves its run hash, and its confidence figures, as they were
  - a scenario tag

  The run ID is `run_` + its first 16 hex characters.
- **Result digest:** a hash of the verdict, health, figures and diagnostics, for comparing builds.
- **Banned inside the engine:** `Math.random`, the clock and the network. The only randomness in the system is the seeded PRNG of the confidence estimate (§8.6).

### 5.12 Worked example (golden W1): build your engine until this matches

**Design:**

| Node | Type | Tier | Replicas | Settings |
|---|---|---|---|---|
| lb1 | load_balancer | lb.small | 2 | |
| api1 | compute | compute.small | 5 | |
| cache1 | memory_cache | cache.small | 1 | hit 0.75 |
| db1 | relational_db | sql.small | 1 | 100 GB |

**Edges:**
- lb1→api1 sync, both
- api1→cache1 sync, read
- cache1→db1 sync, read
- api1→db1 sync, write

**Workload:** 1,000 rps, 80% reads, 2 KB, m = 1. Budget $1,500.

| node | load (rps) | capacity | utilisation | latency | cost |
|---|---|---|---|---|---|
| lb1 | 1,000 | 2 × 1,000 = 2,000 | 50% | 1 ms (flat) | 2 × 22.27 = **$44.54** |
| api1 | 1,000 | 5 × 250 = 1,250 | 80% | 20 / (1 − 0.8) = **100 ms** | 5 × 36.04 = **$180.20** |
| cache1 | 800 reads | 10,000 | 8% | 1 / 0.92 = **1.09 ms** | **$37.96** |
| db1 | 800 × 0.25 + 200 writes = **400** | 500 | 80% | 5 / 0.2 = **25 ms** | 47.45 + 100 × 0.12 = **$59.45** |

**Results:**
- Total **$322.15**, FEASIBLE.
- Worst path lb1 → api1 → cache1 → db1 = 1 + 100 + 1.09 + 25 = **127.09 ms**.
- Expected latency 111.87 ms; p95 ≈ 332.82 ms.

At 3× (`surge`): unscaled the design is INFEASIBLE (SATURATED); the Sizer repair costs **$400.01**; swapping the database to NoSQL costs **$694.21**. Fixtures F1–F12 in `eval/golden/cases.ts` cover the rest of the seed data.

---

## 6. Scenarios (pure functions over the engine)

### 6.1 Mutations

The mutation kinds are `set_tier`, `set_replicas`, `set_setting`, `set_edge`, `add_node`, `remove_node`, `add_edge`, `remove_edge`, `insert_cache` (in front of a sink), `insert_queue` (on an edge), `swap_type`, `bypass_node`, `set_figure` (one of a part's own figures: units, work or a measured latency; made by the design comparison) and `set_workload`.

**Stable IDs:**
- The format is `kind:args`, for example `swap_type:db1:nosql_db` or `set_tier:api1:compute_medium`.
- Tier names use underscores (`vm.t4g.micro` ↔ `vm_t4g_micro`, mapped back by reverse lookup over the price book).
- Values in IDs are typed: `true`, `false`, `null` and numbers.

**Other functions:**
- `applyMutation` validates and refuses illegal changes. Examples: a tier not belonging to the type, a peak multiplier out of range.
- `listMutations` gives every legal structural change, sorted by ID:
  - each type's swap targets
  - a cache in front of each sink
  - a bypass of bypassable nodes
  - a queue on each edge
- `describeMutation` gives plain words for the ledger and the AI's `{{m}}` tokens.

### 6.2 Other scenario functions

- **`compare(a, b)`** gives cost and latency deltas (absolute and %), headroom, health changes and check changes. It also lists every figure present in both runs whose value moved (`diffs`), each with a stable `cmpId`.
- **`surge(arch, k)`** sets `peakMultiplier = k`. **Note:** a surge sets the peak to k × normal traffic, by definition. On a design that already peaks above k, it is **less** traffic than today. The UI and the Advisor say so (RELIABILITY.md §5).
- **`cheapestResize`**: the "Quick fix" card. It repairs only the failing parts first; if that does not pass (a budget or latency failure has no overloaded part), it resizes every part. It says "proven" only when the Sizer proved that no size passes.
- **`surgeScenario`**: base, unscaled, Sizer-repaired (resized with `cheapestResize` when repairing for the load alone misses the budget or latency limit; `survives` means the load is carried, `passes` means every check is), the newly bottlenecked nodes, and the **cost to survive** under both billing modes.
- **`verticalVsHorizontal(arch, node)`**: every tier × replica option for one node, with cost and pass/fail.
- **`swapScenario`** and **`swapComponent`**: change a type, then size the changed node. When the design still fails, `swapScenario` resizes the parts that no longer cope, and only those (`others`), so the difference in cost is what the change costs. When a budget or latency limit is still missed, `fitted` is the same design with every part resized. `kept` is today's parts resized, for comparing like with like.
- **`joinAround(arch, id)`**: the design without a part, its neighbours connected. Deleting a cache or a gateway on the canvas does this, or the design would look lighter than it is.
- **`runEngineWork`**: `runEngine` as a generator that stops between the runs that lose one copy. The server uses it, so a design of 200 parts does not hold up other requests.
- **`sensitivity(arch)`**: per bounded node, the capacity scale at which the verdict flips (bisection, exact to tolerance; feasibility is monotone in capacity).

---

### 6.3 Review of a running system (`review.ts: reviewDesign(arch, observed)`)

1. `fitObserved` sets the design to what was measured: traffic (average, and the 99th percentile as the peak), entry shares, cache hit ratios, and each part's capacity from its load and CPU at the 99th percentile. CPU below 5% counts as 5%, so that a nearly idle part doesn't get an absurd capacity. The profile becomes `production`.
2. Rules look at each part and at the whole design. Their thresholds and sources are data in `reviewRules.ts`. A rule without its measurement says nothing.
3. Each finding with a fix carries the engine's own cost, latency and availability after it. Sizes come from the Sizer, one part at a time, with every other part given what it needs: otherwise one overloaded part would hide every oversized one.
4. A part that only looks too large by calculation, with no CPU measured, is a low finding that says to measure it first. It is never in `together`, and no commitment is suggested for it.
5. `together` applies the fixes that don't remove a part, in order, and skips any that would make a check fail.

`idle` needs a measurement, and removing a part is always left to the person. ARM, log class and endpoint savings are estimates (`estimatedSaving`), as the design cannot hold them.

### 6.4 Planning to a budget (`budget.ts: planBudget(arch, budget)`)

Each level is an Architect or Sizer run for the same traffic: `lean` as it is, `safe` with `requireN1` and standby copies, `roomy` like safe at 1.5 × the peak and then judged at today's. The recommendation is the safest that fits. `capacity` is a bisection on traffic at that level, `floorCost` is the cost with almost none, and `giveUps` are single changes to the next level, each priced by the engine.

---

## 7. The Sizer (`size(arch, {mode, node?})`)

It chooses a tier and replica count per node for a **fixed topology**.

**Key fact:** a node's loads don't depend on any node's size, so nodes can be sized **one at a time** with the engine's own per-node functions. Only the latency limit couples them, through the worst path.

**Algorithm:**
1. For each sizable node, list its options: tiers × replicas from 1 to the maximum. A type with no capacity limit gets 1 replica, or 2 under `requireN1`. Keep the options that pass the node's capacity and drain tests on stored values. Under `requireN1`, an option must also pass with one replica lost and retries applied.
2. **Lower bound:** the sum over **all** nodes of their cheapest passing option, whatever the mode holds fixed.
3. Pick each node's cheapest passing option. If a latency limit fails, run a greedy search over each node's Pareto frontier (cheapest → fastest) until the worst path fits, then a bounded branch-and-bound over the same frontiers (`SEARCH_WORK` steps) for a cheaper set that still fits.
4. Re-run the engine on the result (`finish`).
5. Production only: a larger service opens more database connections, and a database's size sets how many it accepts, so limits that depend on sizes are checked on the whole design and the parts concerned are sized again.

**Limits.** The answer always carries the load. It keeps to the budget and the response-time limit only when the caller sets `enforceBudget` and `enforceLatency` (every screen and the Architect do), so without them `proven_minimum` is the cheapest set of sizes that carries the load.

**In steps.** `sizing` is the same work as a generator (`util.ts: Work`): it stops after every few dozen designs. `size` runs it to the end; the server runs it with `finishPausing`, so a long search leaves room for other requests. The engine itself stays free of timers.

**Modes:**

| Mode | What it changes |
|---|---|
| `optimise` | every node |
| `repair` | only failing nodes; passing nodes keep their size |
| `vertical` | one node's tier |
| `horizontal` | one node's replicas |
| `node` | one node, both |

**Claims:**

| Claim | When |
|---|---|
| `proven_minimum` | the result equals the true lower bound |
| `best_found` | otherwise |
| `proven_infeasible` | with a **certificate**: budget below the lower bound, or a latency limit below the fastest possible path (optimise mode only) |
| `not_found` | a node held fixed fails, or the result isn't RESILIENT under `requireN1` |

A test checks the Sizer against an exhaustive search on a small catalogue.

---

## 8. The Architect (`runArchitect`)

**Goal:** the cheapest feasible design that respects every confirmed constraint. The Sizer chooses every size; a **proposer** chooses structure. Every limit is a count, never a time, so the same input always stops at the same place.

1. **Workload test:** if even the largest sizing can't carry the workload, stop with INFEASIBLE, proof "workload".
2. **Candidate 0:** the base design, sized. Each candidate is one **ledger** step, recording mutations, Sizer output, result and failed checks.
3. **Up to 6 rounds:**
   - The proposer suggests plans: lists of mutation IDs drawn from `listMutations` on the current best, filtered by constraints.
   - The deterministic proposer ranks changes by the failing check and limiting node.
   - Each plan is applied, sized and run.
   - Topologies already seen (by topology hash) are skipped.
   - The cheapest FEASIBLE candidate is kept. A design that would miss the response-time limit between peaks (`SLOW_BETWEEN_PEAKS`) is ranked by its cost with the peak capacity kept all month (`planningCost`), and the Advisor ranks its options the same way. The Sizer does the same (`sizeToPlanFor`): when its cheapest sizes carry that warning, it also sizes with every copy billed all month, and with the between-peaks copies held to the limit, and keeps the one with the lowest price to plan for.
   - The round then goes one change further on top of the designs it has tried, up to 80 such designs a run (`MAX_PAIRS`). It always tries another type for a part that a change has just added, since a queue may cost more and the broker in its place less. When nothing has helped yet, it tries every other change too.
4. **Limits:** 100 candidates; 5,000,000 evaluations.
5. **Without its caches:** at the end, each cache is taken out of the starting design, of the ten cheapest designs that pass and, when none passes, of the ones closest to passing (at most 20 tries), because a design at low load can be cheaper without one. The best three of those then get one change more (at most 30 tries).
6. **Answer:**
   - "Best found" with the changes, the total and the ledger, or
   - "INFEASIBLE" with what is proven (each layout tried misses a limit at every size, or nothing), the fastest layout when the latency limit can't be met, and the closest candidate and why it fails: the limiting check, the largest cost component, or not RESILIENT.

**Constraints** (what the user requires):
- `require_strong_consistency`
- `require_sync_response`
- `avoid_cold_start`
- `avoid_high_lock_in`
- `limit_ops_effort`
- `keep_component`

Mutations that would break a constraint are removed. A design can break a rule before any change is made, such as a cache in front of a store that must be strongly consistent: that cache is taken out first, and among designs that pass, one that keeps every rule ranks ahead of a cheaper one that does not (`BREAKS_CONSTRAINT` in the ledger). Read copies can lag, so a store under the consistency rule is sized first without any beyond its standby (`primaryOnly` in the Sizer). The explanation then gives the price of the rule. When no passing design keeps it, the result says "Not met" with the reason.

**Rules read from the requirement** (`rules.ts: readRules`): code reads the usual wordings of these rules from the text the user gives ("must never be double-sold", "keep PostgreSQL", "no Kafka", "a team of two"). A sentence that names a part is about that part; one that names none is about every part the rule could decide something for. A kind of part the text rules out is never added, and one that the design already has is taken out or replaced when a change can do that ("no cache"), unless the text only speaks of adding ("do not add a cache"). "Only resize" keeps every part. A sentence that sounds like a rule and was not read is quoted back. The page shows each rule with the words it came from, and each can be removed (`skipRules`). A list is read item by item ("keep the load balancer, the cache and the database"), and what it cannot place is shown as not read. Limits in the text (a budget, a response time, "must survive losing one machine") are read by `draft.ts: statedLimits` and replace the design's own; an amount that is only mentioned ("we pay $900 now") is not a limit. A draft skips this, because its form already carries the limits.

**Changes ruled out by a rule** are listed in the ledger, and when they are what stops every design the answer says "Blocked by a rule".

**A queue fed straight by a balancer** is sized and listed (`ILLEGAL_STEP`) but never chosen: a balancer cannot write to one.

**Assumptions** (cache hit ratio, completion window): any assumption the user hasn't confirmed removes its mutation kind from the run.

**LLM proposer:** optional, through a hook. It returns plans (mutation IDs, a reason, predicted directions of named figures). Each plan is checked for legality and run like any other. Predictions are compared with the engine result and recorded. Any failure falls back to the deterministic proposer.

### 8.6 Confidence estimate (`confidence(arch)`)

This addresses the reliability gaps measured in RELIABILITY.md §3–§4.

1. Run the engine **200 times**. In each run:
   - every bounded node's capacity is multiplied by a factor from U[0.8, 1.2]
   - every cache hit ratio moves by ±0.10
2. **Draws come from mulberry32 seeded with FNV-1a of the run hash.** So the same design gives the same figures, in the browser and on the server. Each quantity's range is cut into 200 equal slices and each slice is used once, in random order (Latin hypercube sampling), so the share moves by about 2 points with the seed (one standard deviation) where independent draws moved it by 3.
3. Report:
   - **passPct**: the share of runs that are FEASIBLE
   - **agreementPct**
   - **breakers**: the limiting node of each failing run, as a share of failures
   - **repairCost**: median and 90th percentile of a Sizer repair over up to 40 failing runs
   - **unfixable**: failing runs that resizing can't fix
   - **atRisk**: when the verdict is FEASIBLE and the busiest part's direct utilisation is ≥ **75%**. That is the measured knee of a real database's latency (RELIABILITY.md §3).
4. `confidenceFigures()` exposes these as `confidence.*` figures for AI tokens.
5. **Display:** to the nearest 5%, because 200 runs carry about ±2 points of sampling noise. Exact values appear in Calculation details.

Cost: about 50 ms for the engine runs plus about 5 ms per repair. It runs in a **Web Worker** 400 ms after edits settle.

---

## 9. AI layer (`packages/orchestrator`)

### 9.1 Grounding contract

- The model sees **summary tables** in which each row has a handle (`f12 | total.cost | $322.15`), a list of legal changes as handles (`m4`), node IDs and run aliases.
- It writes Markdown with tokens:
  - `{{f12}}` a figure
  - `{{cmp3}}` a comparison delta
  - `{{node:db1}}` a node
  - `{{verdict:a}}` a run's verdict
  - `{{m4}}` a change
- Code replaces each token with the formatted engine value.
- **Tools take only IDs and handles**, never numbers it made up.
- Text from the user (questions, labels) is wrapped in data blocks: `<question>…</question>`, `<labels>`.

### 9.2 The gate (`grounding.ts`): every reply passes it before it is shown as an answer

The step ledger keeps each reply as the model wrote it, refused ones too, and marks those as refused.

| Rule | Check |
|---|---|
| **GG8** first | over 4,000 characters, a run of 400 characters without a space, or more than 60 tokens, is rejected before any regex runs (prevents regex denial of service) |
| **GG2** | every token is well formed and names something the model was shown (handle, node, run alias) |
| **GG3** | remove the fixed glossary (HTTP/2, L4/L7, EC2, S3, gp3, N+1, M/M/1, p95, p99, "95th/99th percentile"), exact catalogue names anchored to the price book (`vm.t4g.micro`, `t4g.micro`, …), node IDs and tier names. Then no numeral, currency sign, percent sign or multiplication sign may remain. The test runs before **and** after NFKC (`Ⅷ`, `８０％`) |
| Word rules | read with format characters (`\p{Cf}`: soft hyphens, zero-width characters) removed and Cyrillic/Greek look-alikes folded to Latin |
| **GG5** | no "feasible"/"infeasible" (the verdict only comes through `{{verdict:x}}`); no "passes every check" when no run shown is FEASIBLE |
| Number words | "twice", "half", "double", "triple", "dozen", "percent", "per cent", "factor of", "hundred", "thousand", "million", "tenfold", compound cardinals such as "seventy-five", "one second", "you need seven", "order of magnitude", … The only counts allowed in words are of the answer's own parts: "the two options", "both" |
| Units | a money, time or size noun ("dollars", "seconds", "GB") may follow only a token or a plain word such as "a", "per" or "peak"; anything else before it is a quantity in words, whatever the word. Letters of other scripts are refused: the answer is in English |
| **VOC** (`vocabulary.ts`) | every word is in the list of plain English and design terms, in the design's own labels, or in the question. A quantity in slang, in another language or in made-up letters is therefore refused ("a c-note", "siebenhundert", `lOO`). The price is that an honest but unusual word is refused as well; the prompt asks for plain words |
| **LINK** | no web or e-mail address, bare host name, `mailto:`-style link, Markdown link or image, or HTML tag. Catalogue, figure and file names (`sql.small`, `total.cost`, `Node.js`) are allowed: a poisoned design could use the answer to send people somewhere |
| **MEANING** (`meaning.ts`) | what the sentence says about a token: a latency is not called a cost, a monthly price is not given per day, a rise is not called a saving, a figure is not credited to another part or option, and a design that fails is not said to pass, nor one that passes to fail. A part is not called too full when it is not, and the bill at normal traffic is not given for a surge. The bill after a repair (`confidence.repair_cost.*`) is the whole new bill, so it is not called an extra or a cost on top of today's. A comparison ("cheaper than") needs its difference cited in the same sentence ("the relational option is cheaper" may follow a sentence that cited it), a claim to pass or cope is held against the runs its sentence cites, and the text must recommend the option the reply names. A saving claimed for a kind of part with no figure beside it is held against the designs that have one, and arithmetic on a figure is refused. So are a monthly total given as the price of one request or booking, “no option passes” when one does, a cache or a read copy that is “never stale”, and a figure that belongs to another option. These are patterns for the usual wordings, not an understanding of the text |
| **GG7** (Advisor) | `recommended` is one of the options, and FEASIBLE whenever any option is |

**On violation**, by what was refused:
- an Advisor answer, or the Architect's plans and explanation (a report is built by code and never calls the model): one corrective retry, with the violations listed, then a **template** answer built by code (for plans, the deterministic proposer)
- the draft's reason: replaced at once by a sentence from code
- a suggested constraint's reason: left out

`POST /api/grounding/check` exposes the gate. Twelve fixtures (`fixtures.ts`) are the gate's eval, with 48 more replies (`eval/meaning-replies.ts`) whose figures are all real and some of which say something false with them.

### 9.3 Features

- **Advisor (`/api/ai/advisor`):**
  - "The current design" always means the design as it stands. A run whose sizes changed says so in its name ("at the cheapest sizes", "sized for the 3× surge").
  - Every option is sized the same way (`optimise`), and the same parts at their cheapest sizes stand beside every change of parts, so a saving from smaller sizes is not credited to the change. After a model's answer, code adds that option when it is cheaper than the one recommended.
  - A budget or a response time typed in the question becomes a limit for that answer (`askedLimits`), and the answer says so.
  - When the question asks for strong consistency (`needsConsistency`), an option that may return old data is not recommended, a design without the cache is added, and the gate refuses a model's recommendation of a weak option while a strict one passes.
  - Traffic that stays ("permanently", "next year", "normal traffic doubles") raises the normal rate and is billed all month; a surge raises the peak. The answer says which way it read the question (`askedSurge`).
  - A part the question rules out ("no cache") is taken off the list of changes, for the model too (`refusedParts`).
  - Without the model, the template answers questions about surges, bigger or more machines (both ways for the part named, the rest sized to pass), another number of copies or another hit ratio, what breaks first, replicas, a cache, a queue, swapping a part and lowering the cost. Any other question gets the design's status and a statement that it was not answered.
  - A workspace holds runs by alias (`base`, `a`, `b`, …) and a handle table. Each run's figures include the `confidence.*` rows of the base run.
  - Tools:
    - `run_scenario(base, steps[], sizing)`. A step is a surge level, lasting growth (offered only when the question speaks of it, at the rate it gives), a change handle, a scale of a node, a billing mode or transfer on/off.
    - `apply_mutation(base, mutation, sizing)`
    - `compare(a, b)`: the figures that moved, with cmp handles, plus `tradeoffs` in words and node tokens. For each part whose component type changed, it gives the registry attributes that differ: consistency, schema, operations effort, vendor lock-in, cold starts. It also covers each added part, and whether each option survives losing a replica.
    - `explain(figure)`
  - At most 6 tool calls and 6 tool rounds. The last round allows no tool call, so the model must answer.
  - The template answer, used with no key or after a second rejection, is built from the same parts:
    - each option's verdict, cost and latency
    - a **Constraints** line saying which options meet the budget and latency limit
    - **Other trade-offs**, taken from the registry attributes
    - a headroom warning when the recommended option's busiest part is at or above 75%
  - The reply is JSON `{markdown, options, recommended}`. A **decision report** is built by code from `compare`.
- **Report (`/api/ai/report`):** 2–4 options, each a list of scenario steps. Code builds the comparison table and the narrative; the model is not called.
- **Architect (`/api/ai/architect`):** runs §8. The LLM proposer is used when AI is live; the explanation is LLM prose through the gate, or a template. The ledger is stored.
- **Constraint suggestion (`/api/ai/constraints`):** the model proposes qualitative constraints from a requirement. The user confirms them.
- **Draft (`/api/ai/draft`):**
  - The model returns a topology (node keys and types; edges with mode and traffic) and, for each stated workload value, **the exact words of the requirement that state it**.
  - **Code reads the numbers from those quotes** and checks each quote really is in the requirement.
  - The values read are traffic, peak, peaks a month, read share, message size, budget, response time, time to finish and the cache's hit ratio (`cacheHitPct`).
  - Unstated values take defaults and are marked "assumed".
  - The design is validated and sized by the Sizer.
  - A requirement that needs strong consistency gets no cache in front of its database, and the Architect run that sizes the draft gets that rule as a constraint (`draftConstraints`).
  - Offline, a parser and two fixed templates do the same.

### 9.4 LLM client (`llm.ts`, the only module that imports the SDK)

**Requests** (`beta.messages.create`):
- the key and model of the person who asked (`user-key.ts`, `models.ts`), with one SDK client for each request. The SDK is always given that key, so it never looks for one in the environment
- a model from a fixed list: Claude Sonnet 5.6 (default) or Claude Opus 5.6; behind a gateway, the one `LLM_MODEL` names
- adaptive thinking
- `output_config: {effort, format: {type: "json_schema", schema}}`
- strict tools with `tool_choice: auto`, or `none` on the final round
- a server-side refusal fallback (`fallbacks: "default"`) unless `LLM_FALLBACKS=off`. Turn it off behind LiteLLM, which reads `fallbacks` as its own setting.

**Prompt caching:** `cache_control` breakpoints on the system prompt and on the newest message. Each tool round re-sends the history, so this cuts cost by about half.

**Strict schema rules** (a test enforces them):
- every object has `additionalProperties: false` and lists every property as required
- a nullable enum is written as `anyOf: [{type: "string", enum}, {type: "null"}]`; an enum on a type list is refused with a 400
- no numeric or string-length constraints

**Errors:** the SDK's errors do not leave `llm.ts`. They become an `LlmFailure` whose text has the exact key, and anything that looks like one, taken out. The person gets a plain reason (`notice` in the answer): no key, refused key, no credit, limit reached, rate limit, model, paused. Every step kept in a trace is cleaned the same way. A reply that broke its schema (`schema_enforcement_failed`) is thrown away and asked for once more. The SDK retries twice with a 120 s timeout. An overall **240 s deadline** per AI request covers all calls and retries.

**Gateway:** `ANTHROPIC_BASE_URL` (for example `https://gateway.example.com`, which serves `/v1/messages`). For a private CA, add `NODE_EXTRA_CA_CERTS`.

### 9.5 Spend control (`meter.ts`)

- **Limit:** each person sets their own daily limit in dollars (default $5), counted for their browser, or for them when they are signed in. It starts again at midnight UTC. There is no cap over everyone, as everyone pays with their own key.
- **USD per call:** tokens × the model's price in `models.ts`. Cached input counts as 1.25× when written and at the model's cached price when read.
- **Reservations:** each call **reserves** an estimate before it runs and settles afterwards, so concurrent requests can't all pass the limit. The limit is re-checked before every round. One round can still end a little over it. Failed calls are still charged.
- **Request limits:**
  - AI requests in progress: 3 for one person (`AI_MAX_PER_PERSON`), 12 from one address (`AI_MAX_PER_ADDRESS`), 40 on the server (`AI_MAX_CONCURRENT`)
  - 30 AI requests a minute from one address (`AI_RATE_PER_MIN`). The address comes from `TRUST_PROXY`; with IPv6 it is the /64 network
  - processor time: 60 s for one request (`WORK_SECONDS`, answered **422**), and 30 s a minute for one address (`WORK_SECONDS_PER_MIN`), of which four minutes' worth may be used at once. So a large design counts for as much as it costs
  - the others answer **429** with JSON
- **Worker threads (`pool.ts`, `worker.ts`, `turn.ts`):** the engine work of AI requests and of `/api/scenario` runs in `ENGINE_THREADS` threads, so the server goes on answering. Several requests share a thread, as most of their time is spent waiting for the model.
  - The engine's long searches pause every few milliseconds. There the work ends when it is past its limit, or when the person has closed the page.
  - A thread never gets the API key. It asks the server's own thread to call the model, check the meter and store the steps, by message.
  - A thread that says nothing for 20 seconds is replaced.
  - An Architect job that no page has asked about for three minutes is stopped.
- **Ledger (`ledger.ts`):** the totals live in `DATA_DIR/spend.jsonl` and survive a restart.
  - Each call writes an `open` line with its estimate, flushed to disk, before it starts, and a `close` line with its real use when it ends. A call cut off by a crash has no `close` line, so its estimate stays charged.
  - On start the file is read, then replaced by its totals (one line for the day, one per session). Sessions idle for 30 days are forgotten. Unreadable lines are skipped with a warning, and the original is kept as `spend.jsonl.damaged`.
  - If the ledger can't be read or written, no LLM call starts and the app answers from templates (`GET /api/meter` shows `ledger: "unavailable"`).
  - A cap or price that isn't a number of zero or more stops the server at start.
- **Several servers (`shared-meter.ts`):** with `DATABASE_URL`, each call is a row in `ai_calls` instead. One advisory lock makes the check and the new row a single step, so all servers share the limits. The file's total for today is carried over once. If the database can't be used, no LLM call starts.
- **Known gaps:**
  - A round that times out or loses its connection reports no token use, so it is charged as zero even if the provider bills it.
  - The browser's id is chosen by the browser, so a person who clears it starts a new day's limit. The spend limit they set at the provider is the hard one.

- **With accounts:** the daily limit is counted for the person, on any browser.

### 9.6 Trace store (`traces.ts`)

- **Backend:** Postgres (`DATABASE_URL`), or a JSONL file under `DATA_DIR`.
- **What is stored:** every `/api/engine/run` call and every AI step (not `/api/scenario`, and not the runs in the browser): question, tool calls, LLM replies, gate results, answer.
- **When the store fails while the app runs**, the row is kept in memory, the failure is logged once a minute and counted (`systemcraft_trace_store_errors_total`), and the answer goes out as usual (`withFallback`).
- **Limits:**
  - 16 KB per row
  - at most 24 MB in memory
  - the file rotates at 50 MB
  - on start, only the last 4 MB is read
- **Retention:** each team sets it; without an account `AI_HISTORY_DAYS` (30). `purge` runs at the start and once a day, on the database, the file and memory.
- **Privacy:** client-supplied payloads are whitelisted. `/api/traces` and `/api/ai-runs/:id` return **only the caller's session**, and session IDs are never listed.

---

## 10. HTTP API (`server.ts`)

| Route | Body → result |
|---|---|
| `GET /api/health` | `{ok, version, engineVersion, modelVersion, llm: {mode: live/off, model}, traceStore}` |
| `GET /healthz` | runs the W1 golden in-process; 200 only if it matches ($322.15, 127.09 ms, FEASIBLE) |
| `POST /api/engine/run` | `{architecture}` → `EngineResult` |
| `POST /api/scenario` | `{architecture, scenario: {steps, sizing}}` → `{architecture, mutations, sizerClaim, result}` |
| `POST /api/ai/advisor` | `{architecture, question}` → `{aiRunId, label: llm/template, markdown, rendered, report?}` |
| `POST /api/ai/report` | `{architecture, options[2..4]}` → report |
| `POST /api/ai/architect` | `{architecture, constraints?, assumptions?}` → Architect result and ledger |
| `POST /api/ai/constraints` | `{architecture, requirement}` → suggested constraints |
| `POST /api/ai/draft` | `{requirement}` → draft design, form of stated and assumed values |
| `GET /api/ai-runs/:id` | the step ledger (own session only) |
| `GET/POST /api/grounding/fixtures`, `/check` | gate fixtures; check any prose |
| `GET /api/meter`, `/api/traces` | spend, recent traces (own session) |
| `POST /api/ai/jobs/architect`, `GET`/`DELETE /api/ai/jobs/:id` | the Architect in the background: progress, result, stop |
| `GET /metrics` | Prometheus counters and histograms (requests and AI calls with their times, tokens, errors by kind, gate results, who wrote each answer, spend), for this machine or a caller with `METRICS_TOKEN` |

**With accounts** (`platform/`; off unless `PUBLIC_URL`, `DATABASE_URL` and the three `OIDC_*` settings are set):

| Route | Who | What |
|---|---|---|
| `GET /auth/login`, `/auth/callback`, `POST /auth/logout` | anyone | OpenID Connect code flow with PKCE, state and nonce. Sign-out can end every session of the person |
| `GET /api/me` | anyone | who is signed in, their teams and roles |
| `GET /api/me/export`, `DELETE /api/me` | the person | everything held about them as one file; delete the account |
| `/api/designs*` | viewer reads, editor changes | saved designs with every version. A save names the version it started from; if someone saved since, it is refused with 409 |
| `/api/projects*` | viewer reads, editor changes | folders for designs |
| `/api/org*`, `/api/orgs*`, `/api/invites/accept` | mostly owner | team, members, invitations, retention, audit log, export |

- **Isolation:** `OrgStore` is created with the caller's team and adds it to every query. Another team's id gives 404, as if it didn't exist.
- **Sessions:** a random token in an HttpOnly, SameSite=Lax cookie (`__Host-` over HTTPS); the database holds only its hash. Every change must come from our own Origin.
- **Schema changes:** `db.ts` holds numbered migrations, applied at start under a lock. They only add (a test checks it), and each database notes the oldest schema whose release can still run on it, so the release before works after a step back.
- **Limits:** 1 MB for a design, 1,000 versions, 200 MB for a team; 300 requests a minute for a person, where a change counts for three and a download of everything for thirty.
- **Operator:** `admin.ts` (built as `dist/admin.js`) blocks an account and lists sign-ins, straight in the database. No route does this.
- **Re-pricing:** at start, saved designs whose `modelVersion` differs from the current one are worked out again into `designs.now`; the saved figures are kept.

**Input limits** (`validate.ts`, checked before any engine work):

| Limit | Value |
|---|---|
| Body | 2 MB |
| Nodes / edges | 200 / 400 |
| JSON depth | 24 |
| Values in a body | 100,000 |
| Steps per scenario | 25 |
| Report options | 2–4 |
| Constraints | 20 |
| ID length | 64 |
| Label length | 200 |
| Question / requirement | 2,000 characters |
| Prose sent to the gate | 20,000 characters |

Unknown enum values give a 400. A single error handler answers 400/413 with safe messages and 500 with a generic one.

**Headers on every response:**
- CSP: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; img-src 'self' data: blob:; frame-ancestors 'none'`
- `nosniff`, `X-Frame-Options: DENY`, Referrer-Policy, Permissions-Policy

A relative `STATIC_DIR` is resolved against the working directory.

---

## 11. Web app (`apps/web`)

### 11.1 State and data flow (`store.ts`)

- A small external store read through `useSyncExternalStore`, with shallow-equal selectors.
- `arch` is the design. Every change schedules **one engine run in a microtask**, so a burst of changes costs one run and the screen updates once, in the same frame. Positions are ignored for the run key. It used to wait for the next animation frame, which fires 37–53 ms late in headless Chromium.
- **Responsiveness (p95 under 100 ms on the generated 50-node design; the latest measurement is in `eval/EDIT-SPEED.json`):**
  - The main thread runs the engine **without its reliability pass**, about 3 ms instead of about 25 ms.
  - A worker (`confidence.worker.ts`, kind `resilience`) returns only the lose-one-replica verdict. It is stored apart from `result`, so its arrival re-renders only the reliability line, which reads "Checking…" until then.
  - Number formatting goes through cached `Intl.NumberFormat` objects (`format.ts: numberFormat`). Calling `toLocaleString` with options builds a new formatter every call, which cost about 25 ms per edit.
  - The URL and saved copy are written 250 ms after the last change, and on `pagehide`.
- **Persistence:**
  - **My designs (`library.ts`):** each design has its own `localStorage` key, `systemcraft.my.<id>`, so two tabs with different designs never write over each other. A design joins the list when it is made, imported or drafted, or with the first change to an example or a shared design. Moving a component is not a change.
  - The design on the canvas is also kept on its own, and in the URL hash `#design=<base64url JSON>` while the editor is open. The `&notour` flag is kept.
  - An edit is written before another design or page takes its place. Undo past the opening of a design goes on in the design before it, and later edits are kept under that one.
  - A shared link opens without joining the list. When it equals a listed design, that one opens.
  - A design saved for the team leaves the list, because the team's copy is the one that counts. Its unsaved edits are listed until they are saved. Sign-out asks first, then removes them. "Is a team's" belongs to each opening of a design, not to the browser, and is noted in the tab's history with a pass that sign-out deletes, so Back does not bring a team's design to someone who has signed out.
  - What could not be stored (storage full or off) is said once, stays in the tab, and is tried again with each save and after each deletion. Until then the address holds the newer state, and a reload uses that.
  - Each tab reads the list again when another tab changes it. An open design without edits of its own takes over the other tab's version.
  - A backup holds My designs and the saved versions. Restoring adds them beside what is there and replaces nothing.
  - Design files, links and stored designs carry `schemaVersion` (`packages/knowledge/src/schema.ts`). One in a newer format is refused with the reason, by the page, the server, the engine and the command line. The browser keeps such a design aside until it can be read again. A setting nobody knows is named in an `UNKNOWN_SETTING` warning and changes nothing; the list of known settings follows the types, or the build fails.
  - Imports pass through `normalizeArch`: labels and names become strings, positions and replicas become finite numbers, duplicate IDs are refused, and the 200/400 limits apply. A hostile link can't crash the page.
- **Pages (`pages.ts`):** `/`, `/designs`, `/new`, `/compare`, `/report` and `/help`. `go(page)` pushes a history entry. The entry of the editor remembers which design was open, so Back and a reload show that design as it is now. The server answers every address with the same document. The editor stays loaded and `inert` behind the other pages, so nothing in it is lost and the report can take its picture.
- **Deleting a part in the middle:** a part that requests only pass through (a cache, a gateway) goes and its neighbours are connected. For any other, the message offers the connection and Undo.
- **New parts** go to the right of the selected part, with a name of their own ("Compute 2"). A connection out of a queue starts as work done later.
- **Undo/redo:** a 100-step history. Edits within 600 ms merge into one step (dragging, typing). Shortcuts: Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z or Ctrl+Y.
- **Results belong to one design:** the tools under Scenarios and Optimize start afresh when another design opens (`opening`), so a result cannot be applied to the wrong one.
- **Overlay:** a scenario shown on the canvas, carrying its own `arch`. It is read-only unless `editable`; the stress test's overlay is editable because it has the same topology.
- **Confidence:** computed in `confidence.worker.ts` 400 ms after edits settle, in a second worker, so it never delays the reliability verdict. A stale reply is dropped by its key.
- **Long work** (surge, resize, swap, quick fix, budget, review, Architect, draft) runs in the same worker file through `background.ts`: `inBackground(lane, name, …)` starts a job from `jobs.ts`, and a newer job in a lane replaces the older one.
- **API client (`api.ts`):**
  - The timeout covers the response body too.
  - Non-JSON 502/503/504 or 404 counts as "offline". The UI then falls back to in-browser features.
  - Other errors (413, 429, JSON 404) show their own message.

### 11.2 Screens and features

- **Header, on every page:** Editor, My designs, Compare, Report and Help; AI settings; Send feedback when `REPORT_URL` is set; the account.
- **My designs:** a card for each design with its verdict and cost; open, compare, duplicate, delete with Undo; examples; import; "Download all" and "Restore", with a reminder when something is newer than the last backup.
- **New design:** describe it (the draft), a blank canvas, a file or an example.
- **Compare:** designs, saved versions and examples side by side, then other clouds and regions.
- **Report:** the picture, verdict, workload, components and price rows, to print, save as PDF or share by link.
- **Canvas** (React Flow):
  - drag components from a palette; connect them; delete with the keyboard
  - nodes coloured by health; the critical path highlighted, the longer route when two are equally slow; a minimap for large designs
- **One rule for the first look:** a first-time user should be able to say what the screen shows and what to do next. So each fact appears once, words come before figures, colour always means something (green, amber, red: how full a part is; violet: the slowest route), and a tool shows what it answers before it shows a form.
- **Words:** one term list for every screen, the tour, reports and AI answers: component, replica, instance size, latency, utilization, near capacity, over capacity. The names of the tools are in `names.ts`. Every (i) text is in `help.tsx`; an (i) holds optional explanation only.
- **Accessibility:** WCAG 2.2 AA, checked with axe on every screen by `e2e/a11y-check.mjs`.
- **Canvas key:** always in view at the bottom left. It lists only the line styles on screen. Cards and lines show whole figures (`format.ts`, "short"); the exact figure is one click away.
- **Beside each other at the top left:** Add component and Stress test.
- **Editor bar:**
  - design name; traffic, which opens the budget and latency limits, peaks, model and other costs
  - the verdict in plain words ("Passes", "Fails", "Incomplete", "Has errors", with the engine's own word in the tooltip), which opens the reasons; cost; response time (the engine's worst-path latency)
  - undo/redo (the last 20 steps survive a reload of the tab), Save for a team, Share (a link), Download (design file or picture)
- **Side panel, four tabs.** Scenarios and Optimize open on a short list that says what each tool answers. A tool opens on its own page with a way back.
  - **Summary:** "This design passes" or "does not pass", each check in words, one next step (or a suggested fix), "Confidence if capacity varies by 20%" ("≈75% likely"), cost and latency by component. Each of these is one line that opens. "Details" holds Calculation details, every component, AWS limits, cost details, price rows, reliability and diagnostics. A design that the Architect has found to be the cheapest is not offered another search. Selecting a part or a connection shows its editor here.
  - **Scenarios:** traffic growth (with "≤ today" marking), change a component (its size and replicas, or its type, or a queue or cache before it), component failure (what losing one replica of each does, from the reliability pass)
  - **Optimize:** find the lowest-cost design (the Architect), fit a budget (`planBudget`), review a running system (findings from `reviewDesign`, metrics upload, one-click fixes)
  - **AI Advisor:** questions, a decision report, and limits read from a text. "How this was checked" on each answer opens its recorded steps, and the check itself to try on another text
- **Calculation details:**
  - every figure as arithmetic with the numbers in place, its price-chart row, and a tick when plain arithmetic in the browser gives the same answer
  - tolerance is allowed for the rounding of each summed part
  - inputs and the confidence group are not counted in the score
  - download as Markdown
- **Stress test:**
  - a slider from 1× to 10× normal traffic, and Play
  - the canvas re-colours; shows how far the design works and which part breaks first
  - the exact level that still holds, to a hundredth, found by halving the gap between two levels
  - when the slider rests, shows the cheapest resize that copes. "Apply fix" keeps the user's workload.
- **Like for like:** when more traffic seems to cost less than today, because copies that only the peak needs are billed by the hour, every tile, card and total shows the cost with all copies kept, and a note gives the other figure (`billedLess`). Today's own sizes keep today's billing at every level of the stress test, so the cost never falls as traffic rises. The difference against today comes from one function (`costAgainst`), so the banner, the tiles, the fix and Compare agree.
- **Seen from far:** below half size the most overloaded part carries a label that keeps its size.
- **Scenario preview:** a result opens on the canvas read-only. Changed parts carry a violet mark that says what they were. "Use this design" keeps the change and the traffic it was worked out for; Undo takes both back.
- **Auto-arrange** (under the zoom buttons) lines the parts up from left to right by their step in the request (`layOut`), in rows of eight. Undo puts them back.
- **Not connected yet:** parts that no request reaches show no verdict, because an unfinished design has not failed. The Summary says how to connect them.
- **Names lead to parts:** a part named in the Summary is a link that selects it and brings it into view.
- **Cost basis:** `costBasis` in `packages/knowledge` gives the words beside every cost and in every report: an estimate, whose prices, checked when, and what is left out. New designs, drafts, imports and examples use the `production` profile. `standard` is for designs that ask for the price chart.
- **Import:** a Terraform plan, a Compose file or an AWS export, read in the browser, with a list of what was assumed and left out. A part whose size has no price here, or with more copies than a part can hold, keeps what it really is in `actual`; the engine then reports `COST_INCOMPLETE` and the page says so instead of "works". Fixed fees with a price (NAT gateways, DNS zones, secrets, Kubernetes control planes) become extra lines; other billed resources are named.
- **The same design on Azure** (the Compare page, `clouds.ts`): each cost line's quantity at Azure's list price for the nearest equivalent (`azure.ts`). Lines without one are named and left out of both totals.
- **The same design in other AWS regions** (`compareRegions`): each cost line times that region's price ÷ us-east-1's (`regions.ts`). Lines without a price there are counted as here, and named.
- **Calibrate from metrics:** measured capacities and the prediction error before and after (production profile).
- **With accounts:** Save, the team's designs with their versions (under My designs), and a Team window. Links are `#open=<id>` and `#invite=<token>`.
- **First visit:** a card that blocks nothing offers the tour, describing a system, or an empty design. It is hidden when the URL has `#notour` and never returns once used. The tour has 5 steps.

### 11.3 Build

- Vite splits code into vendor chunks: react, flow, decimal, engine, and `html-to-image` loaded only for PNG export.
- The worker is emitted as its own asset, which the CSP allows as `'self'`.
- PNG export decodes the data URL itself (no `fetch`), because `connect-src 'self'` blocks fetching `data:` URLs.

---

## 12. Deployment and operations

**One VM** (Ubuntu 22.04–24.04 or Debian 12–13, 2 vCPU / 2 GB or more): `deploy/setup.sh --zip systemcraft.zip`. It is safe to run again. Steps:
1. Check the machine: OS, CPU, memory, disk, free ports. Finish a half-done apt install.
2. Install nginx, and the newest Node.js 24 from nodejs.org (checksum-verified, into `/opt/systemcraft-node`).
3. Build and test in `/opt/systemcraft.new` as the user `systemcraft-build`, while the old version runs.
4. Give the result to root, with `deploy/` taken from the release again, because root runs those scripts and packages ran code in the build folder.
5. Swap it in as `/opt/systemcraft` and start it as `systemcraft`. The old version comes back if `/healthz` does not pass.
6. Write the nginx site. With HTTPS the script writes the TLS part itself and uses certbot only for the certificate (webroot), so an update never loses HTTPS.
   - **rate limits:** 30 r/m on `/api/ai/`, 20 r/s on `/api/`, with a JSON 429
   - security headers, 2 MB body limit, 300 s for AI routes
7. Turn on the firewall and nightly security updates; with `--ssh-keys-only`, turn off SSH passwords.
8. Check the Golden sample through nginx and print **PASS** or **FAIL**.

The choices are kept in `/etc/systemcraft/setup.conf`, so an update needs only `--zip`. `e2e/vm-check.sh` runs all of this in a container with systemd and a stand-in for Let's Encrypt.

**Settings** (`/etc/systemcraft/systemcraft.env`, mode 600):

| Variable | Purpose |
|---|---|
| `PORT`, `HOST` | listen address: 127.0.0.1:8080 behind nginx |
| `STATIC_DIR`, `DATA_DIR` | built web app; trace file location |
| `DATABASE_URL` | Postgres trace store (optional) |
| `LIVE_AI` | `off` stops every call to the AI provider |
| `ANTHROPIC_BASE_URL`, `NODE_EXTRA_CA_CERTS` | Anthropic-compatible gateway, and its private CA bundle |
| `LLM_MODEL`, `LLM_FALLBACKS` | the gateway's name for its model; refusal fallback on/off |
| `LLM_INPUT_USD_PER_MTOK`, `LLM_OUTPUT_USD_PER_MTOK` | prices of the gateway's model, for the daily limits |
| `AI_DEADLINE_MS`, `AI_RATE_PER_MIN`, `AI_MAX_CONCURRENT`, `AI_MAX_PER_PERSON`, `AI_MAX_PER_ADDRESS`, `WORK_SECONDS`, `WORK_SECONDS_PER_MIN`, `ENGINE_THREADS`, `TRUST_PROXY` | request controls (9.5) |
| `AI_HISTORY_DAYS` | days that AI questions and answers are kept |
| `SITE_NOTICE` | a message above every page |

**Operations:** a nightly backup and a check every minute are installed by `setup.sh`; runbooks are in [OPERATIONS.md](OPERATIONS.md).

**Docker alternative:** a `Dockerfile` that runs the tests, the build and the eval in the build stage. `render.yaml` runs the same image on Render, with `IMAGE_TESTS=off` because CI has run them. `deploy/compose.accounts.yml` adds Postgres and accounts for a self-hosted install.

**CI:** `.github/workflows/ci.yml` runs typecheck, tests, build and eval; the browser checks against a local server; and `npm run reliability -- --check`, which fails when an answer changes. A monthly scheduled pipeline compares the AWS prices. `.github/workflows/ci.yml` runs a shorter list for a GitHub copy of the repo: typecheck, tests, build, both evals, the report-is-current check, a dependency audit and the browser checks.

---

## 13. Testing and evaluation

| Suite | What it proves |
|---|---|
| `packages/engine/test/golden.test.ts` | fixtures F1–F12, worked by hand, and edge cases, to the cent and the stored scale |
| `determinism.test.ts` | 15 properties with fast-check (2,000 runs). Examples: more replicas never lower capacity; ×k rps scales every load by k; results are independent of the order of nodes and edges |
| `scenarios.test.ts` | Sizer = exhaustive search on a small catalogue; surge, compare, Architect (flash sale: 29 designs sized, $1,478.08) |
| `review-fixes.test.ts`, `confidence.test.ts` | input validation, Sizer claims, requireN1, VM tiers, confidence determinism and purity |
| `packages/orchestrator/test/*` | API (template mode), gate (each bypass found in review), security limits, spend with a fake provider (failures charged, reservations, 429s, deadline), gateway path, prompt caching, final-round answer, strict schema rules |
| `apps/web/test/*` | Calculation details shows no false mismatch across samples, traffic levels and resized designs; hostile links; undo/redo; display rounding |
| `e2e/browser-check.mjs` | 83 steps in headless Chrome, failing on any page, React or server error. It sends no API key, so it spends nothing. |
| `e2e/ai-key-check.ts` | 11 steps: AI settings, answers with a person's own key, a refused key and a reached limit, against a stand-in provider. |
| `packages/engine/test/aws-limits.test.ts` | each AWS limit, and that the other profiles don't change |
| `packages/engine/test/clouds.test.ts` | the Azure and region comparisons price the engine's own quantities and never change a verdict; our us-east-1 prices are AWS's |
| `packages/engine/test/review-budget.test.ts` | findings follow the measurements, every fix's effect is the engine's own, the recommended design really fits and survives |
| the other `*.test.ts` files | one subject each, named for it: every fault found in review has the input that showed it |
| `packages/engine/test/work.test.ts`, `components.test.ts` | request mix, measured knee and percentiles; the 14 added components, against hand-worked figures |
| `packages/integrations/test/*` | imports, the AWS export against answers in AWS's format (it keeps no secrets and only reads), calibration against a system with known capacity, bills, the command line |
| `packages/orchestrator/test/shared.test.ts` | two servers on one database share the daily limits and background jobs |
| `packages/orchestrator/test/platform.test.ts` | sign-in, roles, isolation between teams, versions and conflicts, budgets, jobs; on PGlite, or real Postgres with `TEST_DATABASE_URL` |
| `packages/orchestrator/test/operations.test.ts` | metrics, backup and restore, the health check's alerts |
| `e2e/accounts-check.ts` | 12 steps with two people and a stand-in identity provider; its windows are checked against WCAG 2.2 AA too |
| `npm run eval:ai` | 25 cases through the real AI code with a stand-in model that lies, obeys poisoned labels or fails (`eval/ai-cases.ts`). Free. `--live --max-usd N` asks the real model and spends credits |
| `eval/bench/http-load.ts` | the server answers engine runs within 300 ms (95th percentile) at a given rate |
| `deploy/monitoring/alerts.test.yml` | the alert rules fire when they should, and only then |
| `npm run eval` | `eval/REPORT.md`: golden 28/28, 37 hand-worked cases beyond the samples (`eval/golden/extra.ts`), properties, Sizer 13/13 (with latency limits that decide the sizes, four of them layouts where only the exact search finds the minimum), gate fixtures 12/12, Advisor grounded 12/12 and recommending the right option, 14 Architect cases that give the verdict and cost written down beforehand (`architect-cases.ts`) and are no dearer than a further search (`architect-best.ts`), budget plans and reviews, reproducibility. It exits non-zero when one fails, or when a recorded parity, edit-speed, clean-start or AI-path result is a failure |
| `meaning.test.ts`, `documented-figures.test.ts` | the gate's meaning rules; the figures the documents quote are the engine's |
| `npm run reliability`, `eval/bench/db-latency-bench.sh` | decision robustness, and a measured latency curve against the model (RELIABILITY.md) |

Total on 2026-12-24: **1,619 unit and API tests**. `deploy/setup.sh` runs them on the target machine before going live.

---

## 14. Known limitations (read before trusting numbers)

See RELIABILITY.md for evidence. In short, for `standard` and `advanced` (`production` adds the charges and checks the quotas):
- **Unit prices are accurate, but totals understate a real bill 2–6×.** They leave out egress by default, logs, ALB LCU by bytes, Multi-AZ, cross-AZ traffic and burstable credits.
- **One capacity figure per tier.** A "request" has no defined size, unless you say what it does (`config.work`, production).
- **"Elastic" parts ignore AWS quotas:** API Gateway 10k req/s, Lambda 1k concurrent executions, DynamoDB partition and ramp limits, DB connection limits.
- **M/M/1 latency** is a little pessimistic below 70% load and badly optimistic above 75%. Hence the "at risk" flag.
- **"During peak" billing assumes instant scaling.** Real autoscaling takes minutes.

---

## 15. If you are rebuilding it: order of work and acceptance checks

1. **Shared types and the knowledge package.** Load the chart CSV into a versioned price book; write the registry as data. Accept when every chart row is present and verified against the CSV.
2. **Engine Steps 1–3** (validate, graph, four-share propagation). Accept when W1's node loads are 1,000 / 1,000 / 800 / 400 and the cycle, disconnected and unreachable cases produce the right diagnostics.
3. **Steps 4–8** (capacity, burst, health, latency, cost, checks), with stored-value rounding and decimal money. Accept when W1 = $322.15 / 127.09 ms / FEASIBLE and all 28 golden cases pass.
4. **Determinism:** canonical JSON, run hash, result digest, property tests.
5. **Mutations, compare, surge, Sizer (with lower bound and claims), then the Architect.** Accept on the surge figures (§5.12), a Sizer that matches exhaustive search, and the flash sale at $1,478.08 with 29 designs sized.
6. **Server:** engine routes with validation and limits first, then the trace store.
7. **AI:**
   - the token contract and **gate first**, with adversarial fixtures
   - then the Advisor with template fallback, the report built by code, and the draft (quotes → numbers by code)
   - then the LLM client: strict schemas, final-round answer, caching, spend reservation
   - test everything with a fake provider before spending credits
8. **Web:** store with the in-browser engine, canvas, Summary, calculation details, Scenarios, Optimize, stress test, AI Advisor, confidence worker.
9. **Deploy:** setup script with a golden check, nginx limits and headers, env file.
10. **Reliability:** robustness script, DB benchmark, confidence estimate. Publish RELIABILITY.md with each release.
