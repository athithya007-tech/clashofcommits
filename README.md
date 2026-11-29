<p align="center">
  <img src="docs/assets/banner.svg" alt="StepLedger — kill the worker mid-run; it resumes from the last checkpoint" width="100%">
</p>

<p align="center">
  <b>A local-first visual workflow engine that survives <code>SIGKILL</code> — and shows you the receipts.</b><br>
  Every step is checkpointed in SQLite. Every side effect carries a stable idempotency key.<br>
  Kill the worker mid-run and watch which steps were <b>reused</b>, which were <b>retried</b>, and that the external world holds <b>no duplicates</b>.
</p>

<p align="center">
  <img alt="Node 22+" src="https://img.shields.io/badge/node-%E2%89%A522.13-2F6B3F?style=flat-square">
  <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-2747A8?style=flat-square">
  <img alt="SQLite WAL" src="https://img.shields.io/badge/SQLite-WAL-0F6A73?style=flat-square">
  <img alt="React 19 + React Flow 12" src="https://img.shields.io/badge/React%2019-React%20Flow%2012-5B3FA0?style=flat-square">
  <img alt="Zero infra" src="https://img.shields.io/badge/infra-zero%20(no%20Redis%2C%20no%20Docker)-8A5A00?style=flat-square">
  <img alt="Tests T1–T12" src="https://img.shields.io/badge/reliability%20suite-T1%E2%80%93T12-1A1917?style=flat-square">
</p>

<p align="center">
  <a href="#-quick-start">Quick start</a> ·
  <a href="#-the-two-demos">Demos</a> ·
  <a href="#-how-it-works">How it works</a> ·
  <a href="#-what-we-guarantee-and-what-we-dont">Guarantees</a> ·
  <a href="#-testing">Testing</a> ·
  <a href="#-project-structure">Structure</a>
</p>

---

> Built for **Clash of Commits** (IEEE RAS VIT Chennai) — Track *Web & Applications*, **PS-WEB-02: Build Your Own Unbreakable Task Automation Engine**.

## ✦ Why

Automation tools love the happy path. The interesting moment is when the process dies **after** the ticket was created but **before** the engine wrote that down. Retry blindly and the customer gets two tickets; give up and the order is stuck.

StepLedger turns that moment into something you can *see*:

| Without a ledger | With StepLedger |
|---|---|
| Worker dies → run marked "crashed" | Worker dies → next worker claims the lease at a higher **epoch** and resumes |
| Retry re-runs finished steps | Finished steps are **reused from checkpoint** (0 re-executions) |
| Retry re-sends side effects with fresh IDs | Retries re-send the **same key** `${runId}:${nodeId}`; the provider replays the original |
| "Trust us, nothing duplicated" | Live **receipts**, a provider log and a **DB inspector** prove it |

## ✦ See it

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/03-recovered-story.png" alt="Run ledger after recovery: two steps reused, email retried, receipts show one of each"></td>
    <td width="50%"><img src="docs/screenshots/07-deduped-by-provider.png" alt="Demo 2: the QR step is deduped by the provider, one duplicate request blocked"></td>
  </tr>
  <tr>
    <td><b>Demo 1 · recovered.</b> One sentence tells the outcome; the ledger shows <i>Reused · Reused · Retried · Done</i> and the worker hand-off. The margin holds the real receipts.</td>
    <td><b>Demo 2 · deduped.</b> The worker crashed right after creating the ticket. The new worker re-sent the same key; the provider <code>REPLAYED</code> it. Tickets: still 1.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/04-timeline-handoff.png" alt="Timeline lens with every execution event and a rule where the worker PID changes"></td>
    <td><img src="docs/screenshots/05-database-inspector.png" alt="Database lens showing lease columns and step_executions rows"></td>
  </tr>
  <tr>
    <td><b>Timeline lens.</b> Every <code>execution_events</code> row, with a rule wherever the worker PID changes.</td>
    <td><b>Database lens.</b> The raw lease (<code>owner</code>, <code>epoch</code>, live expiry countdown) and <code>step_executions</code> rows.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/06-fault-lab-crash-window.png" alt="Fault Lab with per-service fault modes and a crash point armed"></td>
    <td><img src="docs/screenshots/08-build-canvas.png" alt="Build canvas with the four-step workflow and step configuration"></td>
  </tr>
  <tr>
    <td><b>Fault Lab.</b> Outage 503 / Reject 400 / Slow per service, or crash the worker right after a side effect — all against the <i>real</i> engine.</td>
    <td><b>Build.</b> The workflow on a React Flow canvas. Edit retries, backoff and whether the provider honours idempotency keys.</td>
  </tr>
</table>

## ✦ Quick start

**Requirements:** Node.js **22.13+** (or 24). No Docker, no Redis, no cloud account. Works offline.

```bash
git clone https://github.com/rknishanth152-lgtm/stepledger.git
cd stepledger
npm install
npm run reset     # fresh engine.db + mock.db, seeds the example workflow
npm run dev       # mock :4010 · API + worker :4000 · Studio :5173
```

Open **http://localhost:5173**. The status bar at the bottom shows `Worker online · PID …`. Press **Run order**.

| Command | What it does |
|---|---|
| `npm run dev` | Starts the mock services, the API (which spawns the worker as its own OS process) and the Vite Studio |
| `npm test` | Runs the reliability suite (server **T1–T12**) and the mock-service tests |
| `npm run reset` | Deletes `engine.db*` / `mock.db*` and reseeds |
| `npm run verify -- ORD-901` | Prints evidence for an order and **exits 1** if any invariant is violated |
| `npm run worker` | Runs a worker by hand (the API normally supervises it) |

## ✦ The two demos

Both run entirely from the browser against the real engine — no terminal, no mocks of the engine.

### Demo 1 — email outage + worker kill

1. **Reset demo** → open **Fault Lab** → set **Email → Outage 503** → **Run order** (`ORD-901`).
2. Receive Order and Generate QR Pass complete; the ticket receipt shows `ISSUED · 1`. Send Email is *waiting to retry*.
3. Press **SIGKILL** in the status bar. The worker process is gone; the outcome reads *"Paused … completed steps are checkpointed"*.
4. Set **Email → Healthy**, press **Start worker** → a new PID claims the lease at **epoch 2**.
5. Result: *"Completed after a worker restart: 2 reused from checkpoints, 1 retried with the same key. 0 duplicate side effects."* Tickets 1 · Emails 1 · Sheet rows 1.

### Demo 2 — crash in the worst window

1. **Reset demo** → Fault Lab → **Crash the worker right after the side effect of: Generate QR Pass** → Run `ORD-902`.
2. The ticket is created at the provider, then the worker **SIGKILLs itself before checkpointing**. The Database lens shows `generate_qr` still `RUNNING` while the ticket already exists.
3. **Start worker** → the lease expires, `LEASE_RECLAIMED`, `STEP_RECOVERING`, the same key is re-sent → the provider answers `replayed: true`.
4. Result: Generate QR Pass is marked **Deduped**, the provider log shows `CREATED → REPLAYED`, *1 duplicate request blocked*, **Tickets: 1**.

<sub>Also try: <b>Send this order again</b> (deduplicated by <code>UNIQUE(workflow_id, trigger_key)</code>) and <b>F5</b> mid-run (the UI restores the exact state from the DB).</sub>

## ✦ How it works

```mermaid
flowchart LR
  UI["Studio<br/>React 19 + React Flow 12<br/>Vite :5173"] -- "REST + polling" --> API["API + Supervisor<br/>Express :4000"]
  API -- "read / write (WAL)" --> EDB[("engine.db<br/>SQLite WAL")]
  API -- "spawn / SIGKILL" --> W["Worker<br/>own OS process"]
  W -- "claim lease · checkpoint · events<br/>BEGIN IMMEDIATE" --> EDB
  W -- "HTTP + Idempotency-Key" --> MOCK["Mock external services<br/>tickets · email · sheet :4010"]
  MOCK --> MDB[("mock.db<br/>UNIQUE idempotency_key")]
  API -- "fault modes · evidence" --> MOCK
```

- **The database is the queue.** Runs, steps, events and the lease live in one SQLite file in WAL mode with `synchronous=FULL`. Every state change and its event commit in the **same `BEGIN IMMEDIATE` transaction** — the queue and the ledger cannot disagree.
- **Leases with fencing.** A worker claims a run with a lease and a monotonically increasing `lease_epoch`. A zombie worker holding an old epoch changes **0 rows** (test T9).
- **Dispatch is recorded before the call.** `RUNNING`, `attempt + 1` and `dispatched_at` are committed *before* `fetch()`; no transaction is ever held across a network call.
- **One key per step, forever.** The idempotency key is `${runId}:${nodeId}`, written once and never regenerated — across retries *and* across worker processes.
- **The external world is a separate process with its own DB**, so an engine crash can never roll back a side effect. That is what makes the crash test honest.
- **Failure classification.** `503`/timeouts → retry with exponential backoff (`next_wake_at`); `400` → fail fast; crash after dispatch to a *keyless* provider → **`NEEDS_ATTENTION`** instead of guessing.

<details>
<summary><b>Step state machine</b></summary>

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> RUNNING: dispatch (attempt+1, dispatched_at set)
  RUNNING --> COMPLETED: provider OK, checkpoint (epoch matches)
  RUNNING --> RETRYING: retryable error, attempt < max
  RETRYING --> RUNNING: next_wake_at reached, same key
  RUNNING --> FAILED: permanent error or attempts exhausted
  RUNNING --> RUNNING: worker died, new worker reclaims (epoch+1), same key
  RUNNING --> NEEDS_ATTENTION: worker died after dispatch, keyless provider
  NEEDS_ATTENTION --> RETRYING: operator "retry anyway"
  NEEDS_ATTENTION --> COMPLETED: operator "mark done"
  FAILED --> RETRYING: operator resume
  COMPLETED --> [*]
```

Provenance shown in the UI is computed server-side: `FIRST_RUN`, `REUSED_FROM_CHECKPOINT`, `RETRIED`, `DEDUPED_BY_PROVIDER`.
</details>

## ✦ What we guarantee (and what we don't)

| Guarantee | Mechanism | Proven by |
|---|---|---|
| Completed steps are **not re-executed** after a crash or restart | Per-step checkpoint transaction, SQLite WAL | T3 |
| **One run per order** | `UNIQUE(workflow_id, trigger_key)` | T7 |
| **No two workers commit the same run** | Lease + `BEGIN IMMEDIATE` claim + epoch fencing | T9, T12 |
| Transient failures **retried**, permanent ones **fail fast** | `classifyError` + exponential backoff | T2, T5, T6 |
| **Effectively-once side effects — only for providers that honour idempotency keys** | Stable key reused on every retry and every worker | T4, T11 |
| **Honest unknowns** for keyless providers | `NEEDS_ATTENTION` + a human decision | T10 |

**We never claim "exactly-once".** No engine can know whether an external call succeeded if the process dies before recording it. The defensible answer is *at-least-once delivery + provider idempotency = effectively-once*, and StepLedger flags the cases where that doesn't apply.

**Known limits:** single host and disk · linear workflows (no branching yet) · mock providers · clock-based lease · real providers expire idempotency keys (often ~24 h).
**Production path:** Postgres with `FOR UPDATE SKIP LOCKED` for many workers, `LISTEN/NOTIFY` instead of polling, real connectors, auth, secrets, retention, metrics.

## ✦ Testing

```bash
npm test                      # T1–T12 reliability suite + mock tests (vitest)
npm run verify -- ORD-901     # invariant checker for one order
```

The suite spawns real mock and worker **processes** on temporary databases and kills them for real.

| # | Scenario | Asserts |
|---|---|---|
| T1 | Happy path | 4 steps, attempt 1 each; 1 ticket / 1 email / 1 row |
| T2 | Email 503, then healthy | email attempt 2; still 1 email |
| **T3** | **SIGKILL while retrying, restart** | steps 1–2 reused; ≥ 2 worker PIDs; tickets = 1 |
| **T4** | **Crash after ticket side effect** | `STEP_DEDUPED`; provider `CREATED → REPLAYED`; tickets = 1 |
| T5 | Permanent 400 | fails fast, no retry scheduled |
| T6 | Attempts exhausted → resume | resumes with steps 1–2 reused |
| **T7** | **Same order twice** | 1 run, `deduplicated: true` |
| T8 | Invalid definitions | cycles / branches / orphans rejected (400) |
| **T9** | **Zombie worker with a stale epoch** | 0 rows changed |
| T10 | Crash + keyless provider | `NEEDS_ATTENTION`, emails = 1 |
| T11 | Timeout after the side effect | retry deduped, emails = 1 |
| T12 | Two workers polling | exactly one owner per epoch |

`verify.ts` invariants: tickets ≤ 1, emails ≤ 1, sheet rows ≤ 1 per order; every `COMPLETED` step has output; a `COMPLETED` run has only `COMPLETED` steps; at most one `STEP_COMPLETED` event per node.

## ✦ Project structure

```text
stepledger/
├── shared/types.ts            zod schemas + TS types shared by every package
├── server/                    engine, worker, supervisor, API (:4000)
│   ├── src/db.ts              PRAGMAs, schema, BEGIN IMMEDIATE helper, seed/reset
│   ├── src/repo.ts            all engine SQL (transitionStep, claimRun, …)
│   ├── src/engine.ts          processClaimedRun — checkpoint, retry, recover
│   ├── src/handlers.ts        step handlers (called outside any transaction)
│   ├── src/classify.ts        RETRYABLE | PERMANENT | UNCERTAIN
│   ├── src/chaos.ts           one-shot crash points
│   ├── src/validate.ts        definition validation + topological order
│   ├── src/worker.ts          worker entry: lease, heartbeat, poll loop
│   ├── src/supervisor.ts      spawn / SIGKILL / status of the worker process
│   ├── src/api.ts             Express API
│   └── test/                  T1–T12 + unit tests
├── mock/                      external world: tickets · email · sheet (:4010, own mock.db)
├── web/                       Studio (Vite + React 19 + React Flow 12)
│   └── src/
│       ├── pages/             RunPage (Story / Timeline / Database) · RunsPage · BuildPage
│       ├── components/        FaultLab · ReceiptMargin · StatusBar · StepNode · WorkflowCanvas · …
│       ├── lib/derive.ts      pure view derivations (sentences, attempts, hand-offs)
│       └── router.ts          tiny History-API router (no dependency)
├── scripts/                   reset.ts · verify.ts
├── docs/                      banner · screenshots
└── SPEC.md                    the build spec — §4–§7 are immutable contracts
```

## ✦ Tech stack

**Engine:** Node.js 22 · TypeScript (strict) · Express 5 · better-sqlite3 (WAL) · zod · nanoid · vitest · tsx
**Studio:** React 19 · Vite · @xyflow/react 12 · lucide-react · plain CSS · self-hosted Inter & JetBrains Mono
**Deliberately not used:** Redis/BullMQ (a queue plus a checkpoint DB is two stores that can disagree), Docker, an ORM, `node:vm` (not a security boundary), real OAuth providers (live third-party failures during a demo).

## ✦ Prior art, honestly

Durable execution is not new — **Temporal, DBOS, Inngest, Restate and Hatchet** do it at far larger scale, code-first. Visual builders like **n8n** mark interrupted executions as crashed. StepLedger's contribution is the *combination*: a visual builder + automatic step-level resume + idempotency keys + fault injection that exercises the real engine + an evidence view that shows there were no duplicates.

---

<p align="center">
  <sub>Made for Clash of Commits · PS-WEB-02 · the full build spec lives in <a href="SPEC.md"><code>SPEC.md</code></a></sub>
</p>
