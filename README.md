<p align="center">
  <img src="docs/assets/banner.svg" alt="StepLedger — kill the worker mid-run; it resumes from the last checkpoint" width="100%">
</p>

<p align="center">
  <b>A local-first visual workflow engine that survives <code>SIGKILL</code> — and shows you the receipts.</b><br>
  Every step is checkpointed in SQLite. Every side effect carries a stable idempotency key.<br>
  Kill the worker mid-run and inspect which steps were <b>reused</b>, which were <b>retried</b>, and that the external world holds <b>no duplicates</b>.
</p>

<p align="center">
  <a href="https://stepledger.onrender.com"><img alt="Live demo: stepledger.onrender.com" src="https://img.shields.io/badge/%E2%96%B6%20live%20demo-stepledger.onrender.com-2747A8?style=for-the-badge"></a>
  <br>
  <sub>Free Render instance: the first visit after it has been idle can take ~50 s to wake up.</sub>
</p>

<p align="center">
  <img alt="Node 22.13+" src="https://img.shields.io/badge/node-%E2%89%A522.13-2F6B3F?style=flat-square">
  <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-2747A8?style=flat-square">
  <img alt="SQLite WAL" src="https://img.shields.io/badge/SQLite-WAL%20%C2%B7%20FULL-0F6A73?style=flat-square">
  <img alt="React 19 + React Flow 12" src="https://img.shields.io/badge/React%2019-React%20Flow%2012-5B3FA0?style=flat-square">
  <img alt="Zero infra" src="https://img.shields.io/badge/infra-zero%20(no%20Redis%2C%20no%20Docker)-8A5A00?style=flat-square">
  <img alt="Tests 90 passing" src="https://img.shields.io/badge/tests-90%20passing%20(T1%E2%80%93T12)-1A1917?style=flat-square">
</p>

<p align="center">
  <a href="#-the-60-second-idea">The Idea</a> ·
  <a href="#-live-storyboard">Storyboard</a> ·
  <a href="#-quick-start">Quick Start</a> ·
  <a href="#-break-it-yourself-3-demos">3 Demos</a> ·
  <a href="#-architecture">Architecture</a> ·
  <a href="#-guarantees--honest-limits">Guarantees</a> ·
  <a href="#-testing">Testing</a>
</p>

---

## ✦ The 60-Second Idea

Most automation tools are engineered for the happy path. The real test is what happens when the process dies **after** an external API creates a ticket, **before** the workflow engine saves that checkpoint.

*Retry blindly* and your customer gets two tickets. *Give up* and the order is stranded.

Think of **StepLedger** like a physical **receipt book**: before touching the outside world, the engine writes a receipt number (`${runId}:${nodeId}`) in SQLite and sends that exact number to the provider. If the worker is `SIGKILL`ed at the worst possible millisecond, a new worker opens the ledger, skips finished receipts, and re-sends open ones with the **same** key—so idempotent providers replay the original result instead of running the side effect twice. And if a provider doesn't support idempotency keys, StepLedger refuses to guess and flags the step for a human.

<table>
  <thead>
    <tr>
      <th width="46%">Without a Step Ledger</th>
      <th width="54%">With StepLedger</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td>Worker dies mid-run → execution marked <em>crashed</em> or stranded</td>
      <td>New worker claims the lease at <code>lease_epoch + 1</code> and resumes automatically</td>
    </tr>
    <tr>
      <td>Retrying a flow re-runs already completed nodes</td>
      <td>Finished steps are <b>reused from checkpoint</b> (<code>0</code> re-executions, <code>STEP_REUSED</code>)</td>
    </tr>
    <tr>
      <td>Retries mint new payloads/IDs → duplicate tickets &amp; emails</td>
      <td>Key <code>${runId}:${nodeId}</code> never changes; providers reply <code>200 replayed: true</code></td>
    </tr>
    <tr>
      <td>Keyless provider times out/crashes → silent double-send risk</td>
      <td>Step enters <b><code>NEEDS_ATTENTION</code></b> ("Outcome unknown") for explicit operator decision</td>
    </tr>
    <tr>
      <td>"Trust the logs"</td>
      <td>Live <b>External World receipts</b>, provider request log, and <b>Database lens</b> prove it</td>
    </tr>
  </tbody>
</table>

---

## ✦ The Hardest Failure Window

This is the exact sequence exercised by **Demo 2** and test **T4**—a crash *after* the side effect commits in `mock.db`, *before* the checkpoint commits in `engine.db`:

```mermaid
sequenceDiagram
  autonumber
  participant W1 as Worker A (PID 52328)
  participant EDB as engine.db (SQLite WAL)
  participant MOCK as Mock Service (:4010)
  participant MDB as mock.db (External World)
  participant W2 as Worker B (PID 51432)

  W1->>EDB: BEGIN IMMEDIATE: status=RUNNING, attempt=1, key=run_…:generate_qr
  W1->>MOCK: POST /tickets (Idempotency-Key: run_…:generate_qr)
  MOCK->>MDB: INSERT ticket QR-902-YGN + log CREATED
  MOCK-->>W1: 201 Created { ticketId: "QR-902-YGN" }

  Note over W1,EDB: 💥 CHAOS_CRASH_TRIGGERED → real process.kill(pid, "SIGKILL") before checkpoint!

  Note over W2,EDB: Lease TTL expires → Worker B claims run at epoch + 1
  W2->>EDB: Step 1 (receive_order) is COMPLETED → STEP_REUSED (0 re-runs)
  W2->>EDB: Step 2 (generate_qr) is RUNNING → STEP_RECOVERING, attempt=2
  W2->>MOCK: POST /tickets (SAME Idempotency-Key: run_…:generate_qr)
  MOCK->>MDB: Key + body hash match → log REPLAYED (no new ticket!)
  MOCK-->>W2: 200 OK { ticketId: "QR-902-YGN", replayed: true }
  W2->>EDB: BEGIN IMMEDIATE: STEP_DEDUPED + STEP_COMPLETED
```

---

## ✦ Live Storyboard

Every screenshot below comes directly from the running **StepLedger Studio** (`http://localhost:5173`) — light, editorial *ink-on-paper* UI backed live by SQLite polling.

### Act 1 → 3: Outage, Real `SIGKILL`, and Zero-Duplicate Recovery (`ORD-901`)

<table>
  <tr>
    <td width="33.3%" align="center"><b>1 · Email Outage (503)</b></td>
    <td width="33.3%" align="center"><b>2 · Worker Killed (SIGKILL)</b></td>
    <td width="33.3%" align="center"><b>3 · Recovered (New PID)</b></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/01-email-outage-retrying.png" alt="Step 1 and 2 done, Send Email retrying on 503 outage"></td>
    <td><img src="docs/screenshots/02-worker-killed.png" alt="Worker stopped via SIGKILL while Send Email is retrying; completed steps checkpointed"></td>
    <td><img src="docs/screenshots/03-recovered-story.png" alt="New worker PID resumed run: 2 steps reused, email retried, 0 duplicate side effects"></td>
  </tr>
  <tr>
    <td>Steps 1–2 checkpointed (<code>ISSUED · 1</code>). Send Email backs off on <code>503</code>.</td>
    <td><code>SIGKILL</code> kills PID 52232. Completed steps stay safe in WAL.</td>
    <td>PID 52328 takes over at <b>epoch 3</b>: <b>2 Reused · 1 Retried · 0 duplicates</b>.</td>
  </tr>
</table>

### Inside the Studio: Four Perspectives on Truth

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/07-deduped-by-provider.png" alt="Demo 2: Generate QR Pass deduped by provider with 1 duplicate request blocked">
      <br><b>Story Lens · Crash-Window Deduplication.</b> Worker PID 52328 crashed right after creating ticket <code>QR-902-YGN</code>. PID 51432 re-sent the same key; the provider log reads <code>CREATED → REPLAYED</code>, and the receipt margin shows <b>1 duplicate request blocked</b>.
    </td>
    <td width="50%">
      <img src="docs/screenshots/06-fault-lab-crash-window.png" alt="Fault Lab armed to crash after side effect of Generate QR Pass">
      <br><b>Fault Lab · Real Failure Injection.</b> Inject <code>Outage 503</code>, <code>Reject 400</code>, or <code>Slow</code> (commits before timing out) per service, or arm a one-shot <code>SIGKILL</code> right after a step's external side effect.
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/04-timeline-handoff.png" alt="Timeline lens listing execution_events with worker PID handoff rule">
      <br><b>Timeline Lens · Append-Only Audit Log.</b> Every row in <code>execution_events</code>, written inside the exact <code>BEGIN IMMEDIATE</code> transaction as its state transition, with ruled hand-off markers whenever the worker PID changes.
    </td>
    <td width="50%">
      <img src="docs/screenshots/05-database-inspector.png" alt="Database lens showing workflow_runs lease columns and step_executions rows">
      <br><b>Database Lens · Raw SQLite State.</b> Live read-only inspection of <code>lease_owner</code>, <code>lease_epoch</code>, <code>next_wake_at</code>, <code>reused_count</code>, <code>deduped_on_retry</code>, and immutable <code>idempotency_key</code>s.
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="docs/screenshots/08-build-canvas.png" alt="Build canvas showing React Flow 12 workflow graph and node config drawer" width="85%">
      <br><b>Build Canvas · React Flow 12.</b> Edit step labels, retry budgets (<code>maxAttempts</code>), exponential backoff (<code>backoffMs</code>), and toggle <code>providerIdempotent</code>. Saving bumps the workflow version; in-flight runs finish against their frozen <code>definition_snapshot</code>.
    </td>
  </tr>
</table>

---

## ✦ Quick Start

**Requirements:** Node.js **22.13+** (or 24). Zero external infrastructure — no Docker, no Redis, no Postgres, no cloud keys. Works 100% offline.

```bash
git clone https://github.com/rknishanth152-lgtm/stepledger.git
cd stepledger
npm install
npm run reset     # creates fresh engine.db (WAL + schema) and seeds the default workflow
npm run dev       # starts mock (:4010) · API + supervised worker (:4000) · Studio (:5173)
```

Open **[http://localhost:5173](http://localhost:5173)**. Check the bottom status bar for `Worker online · PID …`, then click **Run order**.

| Script | Purpose |
| :--- | :--- |
| `npm run dev` | Runs `mock` (`:4010`), `api` (`:4000`, which auto-spawns `worker`), and `web` (`:5173`) via `concurrently` |
| `npm test` | Runs all **90 tests** (`server` unit + T1–T12 real-process suite, plus `mock` tests) |
| `npm run typecheck` | Strict TypeScript check across `server` and `mock` |
| `npm run reset` | Removes `engine.db*` and `mock.db*` and reseeds the default *Event Ticket Fulfillment* workflow |
| `npm run verify -- ORD-901` | Verifies engine + external-world invariants for an order; exits `1` on any violation |
| `npm run worker` | Launches a standalone worker process manually (useful for multi-worker race testing) |
| `npm run build` · `npm start` | Production: builds the Studio, then serves it and `/api` on one port (`$PORT`, default `8080`) |

### Deploy to Render (free)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/rknishanth152-lgtm/stepledger)

One free Node web service runs the whole demo ([`render.yaml`](render.yaml)). `npm start` ([`scripts/start.ts`](scripts/start.ts)) resets the demo database, starts the mock services and the API as their own processes (the API spawns the killable worker, so **SIGKILL is still real**), and serves the built Studio with an `/api` proxy on Render's `$PORT`.

Free-plan notes: the service sleeps after ~15 min idle (the first visit then takes up to a minute), and the disk is ephemeral, so every restart starts from a clean demo.

---

## ✦ Break It Yourself: 3 Demos

Every demo runs end-to-end from the browser against real OS processes and real SQLite files—no simulated UI state.

<details open>
<summary><b>Demo 1 — Service Outage + Mid-Run <code>SIGKILL</code> + Resume (<code>ORD-901</code>)</b></summary>

1. Click **Reset demo** → open **Fault Lab** → set **Email → Outage 503** → click **Run order** (`ORD-901`).
2. `Receive Order` and `Generate QR Pass` complete (`ISSUED · 1`). `Send Email` enters **Retrying** with live backoff countdown.
3. Click **`SIGKILL`** in the bottom status bar. The worker OS process is force-killed immediately; completed steps remain safely checkpointed in SQLite.
4. Set **Email → Healthy** and click **Start worker**. A new PID claims the lease at a higher epoch.
5. **Result:** *"Completed after a worker restart: 2 reused from checkpoints, 1 retried with the same key. 0 duplicate side effects."* External world: **Tickets 1 · Emails 1 · Sheet rows 1**.

</details>

<details>
<summary><b>Demo 2 — Crash After Side Effect, Before Checkpoint (<code>ORD-902</code>)</b></summary>

1. Click **Reset demo** → open **Fault Lab** → set **"Crash the worker right after the side effect of"** to **Generate QR Pass** → run `ORD-902`.
2. The worker calls `POST /tickets`, `mock.db` commits the ticket (`Tickets: 1`), and the worker immediately **`SIGKILL`s itself** before writing `COMPLETED` to `engine.db`.
3. Look at the **Database** lens: `generate_qr` is still `RUNNING` with `dispatched_at` set while the receipt margin already shows the issued ticket.
4. Wait ~4s for the lease TTL to expire and click **Start worker**. The new worker reclaims the lease (`LEASE_RECLAIMED`), emits `STEP_RECOVERING`, and re-POSTs with the exact same `Idempotency-Key`.
5. **Result:** Mock returns `200 { replayed: true }`. Step 2 gets **Deduped**, provider log shows `CREATED → REPLAYED`, and **1 duplicate request blocked** appears—still **only 1 ticket**.

</details>

<details>
<summary><b>Demo 3 — Keyless Provider &amp; Honest Unknowns (<code>ORD-903</code>)</b></summary>

1. Go to **Build** → select **Send Email** → toggle off **Provider honours Idempotency-Key** → **Save**.
2. Open **Fault Lab** → arm crash after **Send Email** → run `ORD-903` → click **Start worker** after the crash.
3. Because the step crashed mid-dispatch without an idempotency key, StepLedger refuses to blindly re-send email #2. It moves the step to **`NEEDS_ATTENTION`** (*"Outcome unknown"*).
4. Inspect the External World margin (`Emails: 1`) and click **It happened — mark as done** to finish step 4 cleanly.

</details>

> **Bonus checks:** Click **Send this order again** on any completed run to trigger `UNIQUE(workflow_id, trigger_key)` deduplication (`RUN_DEDUPLICATED`), or hit **`F5`** mid-outage—the UI recovers 100% of its state from SQLite via the API.

---

## ✦ Architecture

StepLedger deliberately avoids dual-store architectures (like Redis + Postgres) where a job queue and a checkpoint database can disagree. **SQLite WAL is both the queue and the ledger.**

```mermaid
flowchart LR
  UI["Studio UI<br/>React 19 · @xyflow/react 12<br/>Vite :5173"] -- "REST + 500ms / 1000ms poll" --> API["API + Supervisor<br/>Express 5 · :4000"]
  API -- "WAL read/write<br/>BEGIN IMMEDIATE" --> EDB[("engine.db<br/>SQLite WAL · FULL")]
  API -- "spawn / SIGKILL" --> W["Worker Process<br/>own OS PID · no hooks"]
  W -- "claim · heartbeat · checkpoint<br/>epoch-fenced tx" --> EDB
  W -- "HTTP + Idempotency-Key<br/>(outside any tx)" --> MOCK["Mock External World<br/>tickets · email · sheet · :4010"]
  MOCK --> MDB[("mock.db<br/>UNIQUE idempotency_key")]
  API -- "fault modes · /evidence proxy" --> MOCK
```

### Design Invariants Enforced in Code

- **Single-writer transactions:** Every state change and its `execution_events` row commit together inside `withImmediateTx()` (`BEGIN IMMEDIATE`). No SQLite transaction is ever held open across `fetch()`.
- **Fenced leases (`lease_epoch`):** Workers claim runs atomically and increment `lease_epoch`. Every step transition runs `WHERE ... EXISTS (SELECT 1 FROM workflow_runs WHERE id=? AND lease_epoch=?)`. A stale zombie worker changes `0` rows and throws `InvalidTransitionOrFenced`.
- **Pre-dispatch durability:** `status='RUNNING'`, `attempt + 1`, and `dispatched_at` commit *before* the HTTP call starts.
- **Immutable idempotency keys:** `${runId}:${nodeId}` is persisted at run creation before any attempt and never regenerated across retries, timeouts, or worker restarts.
- **Honest external isolation:** `mock/src/server.ts` runs in its own OS process with its own `mock.db` and never touches `engine.db`, so an engine crash cannot magically roll back an external side effect.

<details>
<summary><b>Step State Machine &amp; Server-Side Provenance</b></summary>

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> RUNNING: dispatch (attempt+1, dispatched_at committed)
  RUNNING --> COMPLETED: provider 2xx, checkpoint tx (epoch matches)
  RUNNING --> RETRYING: RETRYABLE error and attempt < maxAttempts
  RETRYING --> RUNNING: next_wake_at reached, re-dispatch (same key)
  RUNNING --> FAILED: PERMANENT error or attempt >= maxAttempts
  RUNNING --> RUNNING: worker died; new worker reclaims (epoch+1), same key (provider_idempotent=1)
  RUNNING --> NEEDS_ATTENTION: worker died/timed out after dispatch AND provider_idempotent=0
  NEEDS_ATTENTION --> RETRYING: operator "It did not — send again"
  NEEDS_ATTENTION --> COMPLETED: operator "It happened — mark as done"
  FAILED --> RETRYING: operator "Resume from failed step"
  COMPLETED --> [*]
```

`provenance` is computed **server-side** in `repo.ts` (`FIRST_RUN`, `REUSED_FROM_CHECKPOINT`, `RETRIED`, `DEDUPED_BY_PROVIDER`); the React UI renders API responses without computing engine state.

</details>

<details>
<summary><b>API Endpoints &amp; Environment Variables</b></summary>

**API Surface (`http://localhost:4000`, proxied at `/api` by Vite):**
- Workflows: `GET /api/workflows`, `GET /api/workflows/:id`, `PUT /api/workflows/:id`
- Runs & Operator Actions: `POST /api/runs`, `GET /api/runs?workflowId=`, `GET /api/runs/:id?afterEventId=`, `POST /api/runs/:id/resume`, `POST /api/runs/:id/steps/:nodeId/mark-done`
- Worker Supervision: `GET /api/worker/status`, `POST /api/worker/kill`, `POST /api/worker/start`
- Chaos & Evidence: `GET /api/chaos`, `POST /api/chaos/service`, `POST /api/chaos/crash`, `DELETE /api/chaos/crash/:nodeId`, `GET /api/external-world?orderId=`, `POST /api/demo/reset`

**Environment Overrides:**

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `API_PORT` / `MOCK_PORT` | `4000` / `4010` | Ports for API and mock external services |
| `ENGINE_DB` / `MOCK_DB` | `./engine.db` / `./mock.db` | SQLite file paths |
| `MOCK_URL` | `http://127.0.0.1:4010` | Base URL used by worker handlers and API proxy |
| `LEASE_TTL_MS` | `4000` | Run lease expiration window (`1500` in tests) |
| `HEARTBEAT_MS` / `POLL_MS` | `1200` / `500` | Lease renewal interval and worker poll interval |
| `HTTP_TIMEOUT_MS` / `BACKOFF_CAP_MS` | `3000` / `8000` | External step timeout and exponential backoff cap |
| `MOCK_SLOW_MS` | `5000` | Mock response delay in `SLOW_TIMEOUT` mode |

</details>

---

## ✦ Guarantees & Honest Limits

| Guarantee | Mechanism | Proven By |
| :--- | :--- | :--- |
| Completed steps are **never re-executed** after a crash/restart | Per-step SQLite WAL checkpoint (`synchronous = FULL`) | **T3** |
| **One run per order** | `UNIQUE(workflow_id, trigger_key)` constraint | **T7** |
| **No two workers commit the same run** | `BEGIN IMMEDIATE` lease claim + `lease_epoch` fencing | **T9**, **T12** |
| Transient errors **retry with backoff**; permanent errors **fail fast** | `classifyError` + `next_wake_at` lease release | **T2**, **T5**, **T6** |
| **Effectively-once side effects** *(keyed providers only)* | Persistent `${runId}:${nodeId}` reused across retries & PIDs | **T4**, **T11** |
| **Honest unknowns** *(keyless providers)* | Transitions to `NEEDS_ATTENTION` for human confirmation | **T10** |

> **Why we never say "exactly-once":** No workflow engine can know whether an external HTTP call succeeded if the process dies before recording the response. The truthful guarantee is **at-least-once delivery + provider idempotency = effectively-once**, paired with explicit `NEEDS_ATTENTION` surfacing wherever a provider lacks idempotency keys.

- **Current Scope:** Single machine and disk · linear DAGs validated via Kahn's topological sort · mock external providers · clock-based lease · assumes providers retain idempotency keys within the recovery window.
- **Production Evolution Path:** PostgreSQL with `SELECT … FOR UPDATE SKIP LOCKED` for multi-host worker pools, `LISTEN/NOTIFY` replacing `500 ms` polling, real connector adapters, auth, and retention policies.

---

## ✦ Testing

The test suite boots **real Express servers, real child worker OS processes, and isolated temporary SQLite databases**—no database or process mocks.

```bash
npm test                     # 90 tests across @stepledger/server (76) and @stepledger/mock (14)
npm run verify -- ORD-901    # checks DB + external-world invariants for an order
```

<details>
<summary><b>Reliability Matrix (T1–T12 + Unit + Mock Tests)</b></summary>

| Test | Scenario | Verified Assertion |
| :---: | :--- | :--- |
| **T1** | Happy path (`HEALTHY`) | 4 steps × 1 attempt (`FIRST_RUN`), `1` ticket / `1` email / `1` row |
| **T2** | Transient `503` outage → `HEALTHY` | Email completes on attempt 2; steps 1–2 untouched; `emails = 1` |
| **T3** | **`SIGKILL` mid-retry → new worker** | Steps 1–2 reused (`STEP_REUSED × 2`), ≥2 worker PIDs, `verify.ts` exits `0` |
| **T4** | **Crash after ticket created, before checkpoint** | `CHAOS_CRASH_TRIGGERED` → `LEASE_RECLAIMED` → `STEP_DEDUPED`; `tickets = 1`, `REPLAYED = 1` |
| **T5** | Permanent `400` failure | Fails fast (`PERMANENT`), zero retries, step 4 stays `PENDING` |
| **T6** | Attempts exhausted → operator resume | Run `FAILED`, `POST /resume` reuses steps 1–2 and completes |
| **T7** | **Duplicate trigger (`triggerKey` sent twice)** | Single run row, second POST returns `200 { deduplicated: true }` |
| **T8** | Invalid workflow definitions | Cycles, branching, orphans, and unknown step types rejected (`400`) |
| **T9** | **Stale-epoch zombie worker** | `completeStep` with old epoch updates `0` rows & throws `InvalidTransitionOrFenced` |
| **T10** | Crash after keyless `send_email` | Enters `NEEDS_ATTENTION` (`emails = 1`); `mark-done` finishes step 4 |
| **T11** | `SLOW_TIMEOUT` (commits before timeout) | Retry with same key is deduped (`STEP_DEDUPED`); `emails = 1` |
| **T12** | Two workers polling simultaneously | Single owner per epoch; run executes once (`1/1/1`) |

`scripts/verify.ts` asserts: `tickets ≤ 1`, `emails ≤ 1`, `sheetRows ≤ 1`; every `COMPLETED` step has `output_json`; `COMPLETED` runs have zero incomplete steps; `STEP_COMPLETED` events per node `≤ 1`.

</details>

---

## ✦ Project Structure

```text
stepledger/
├── shared/types.ts              # Zod schemas & TS types shared across server, mock, and web
├── server/                      # Engine, worker, supervisor, API (:4000)
│   ├── src/db.ts                # SQLite WAL PRAGMAs, §4.1 schema, BEGIN IMMEDIATE helper, seed/reset
│   ├── src/repo.ts              # All engine SQL (createRun, claimRun, transitionStep, provenance, …)
│   ├── src/engine.ts            # processClaimedRun — reuse, dispatch, retry, crash recovery
│   ├── src/handlers.ts          # External step handlers (strictly outside any DB transaction)
│   ├── src/classify.ts          # RETRYABLE | PERMANENT | UNCERTAIN error classifier
│   ├── src/chaos.ts             # One-shot AFTER_EFFECT_BEFORE_CHECKPOINT SIGKILL hook
│   ├── src/validate.ts          # Linear DAG & data-dependency validation (Kahn's topo sort)
│   ├── src/worker.ts            # Worker OS process: lease claim, heartbeat, poll loop
│   ├── src/supervisor.ts        # Child process spawn / SIGKILL / liveness status
│   ├── src/api.ts               # Express 5 REST API + mock proxy
│   └── test/                    # classify, validate, db, repo unit tests + T1–T12 process suite
├── mock/                        # Mock external world: tickets · email · sheet (:4010, own mock.db)
├── web/                         # Studio UI (Vite 8 + React 19 + @xyflow/react 12)
│   └── src/
│       ├── pages/               # RunPage · RunsPage · BuildPage
│       ├── components/          # RunLenses · FaultLab · ReceiptMargin · StepNode · StatusBar · …
│       ├── lib/derive.ts        # Pure view derivations from polled API payloads
│       └── router.ts            # Minimal History-API router
├── scripts/                     # reset.ts · verify.ts
├── docs/                        # banner.svg + 8 Studio screenshots
└── SPEC.md                      # Architecture & immutable §4–§7 contracts
```

---

## ✦ Tech Stack & Prior Art

- **Engine:** Node.js 22+ · TypeScript (strict) · Express 5 · `better-sqlite3` (WAL) · Zod · `nanoid` · Vitest · `tsx`
- **Studio:** React 19 · Vite 8 · `@xyflow/react` 12 · `lucide-react` · plain CSS · self-hosted Inter & JetBrains Mono
- **Intentionally omitted:** Redis/BullMQ (eliminates queue-vs-checkpoint split-brain), Docker, ORMs, `node:vm`, and live OAuth SaaS integrations.
- **Prior art, honestly:** Durable execution is pioneered at scale by code-first engines like **Temporal**, **DBOS**, **Inngest**, **Restate**, and **Hatchet**, while visual builders like **n8n** mark interrupted runs as crashed. StepLedger combines a **visual workflow canvas + automatic step-level resume + idempotency-keyed side effects + built-in real-process fault injection + external-world receipt verification** in a zero-infra local tool.

<p align="center">
  <sub>Full specification &amp; immutable contracts live in <a href="SPEC.md"><code>SPEC.md</code></a>.</sub>
</p>
