# StepLedger — Build Spec & Submission Plan (v2, merged)

**Event:** Clash of Commits (IEEE RAS VIT Chennai), Track: Web & Applications, **PS-WEB-02 — Build Your Own Unbreakable Task Automation Engine**
**Status of this file:** single source of truth. Save it in the repo root as `SPEC.md`. Claude Code must treat Sections 4–7 (schema, state machine, algorithms, API) as **immutable contracts** unless the human explicitly says otherwise.

> **What changed from v1 (Gemini plan):**
> 1. The mock "external world" now runs as a **separate process with its own database** (`mock.db`), so the engine's crash can never roll back an external side effect. This makes the crash test honest.
> 2. The crash-after-side-effect test now runs on the **Generate QR Pass (ticket) step**, because the problem statement says "never creates a duplicate ticket". The email-outage demo is unchanged.
> 3. **Duplicate triggers are blocked** with `UNIQUE(workflow_id, trigger_key)`. Sending the same order twice returns the existing run.
> 4. A new **`NEEDS_ATTENTION` ("outcome unknown") state** covers providers that don't support idempotency keys. The engine flags the step instead of guessing.
> 5. The crash point now lives **in the worker** (after the provider responds, before the checkpoint commit). That is the real failure window, and the mock doesn't need to kill anything.
> 6. Every claim is toned down to something we can defend (see §8). No unverified benchmarks.
> 7. The frontend uses **500 ms polling** for the MVP. SSE moves to Plan B (fewer moving parts).
> 8. `@xyflow/react` is pinned to **12.x**.
> 9. The schedule puts the **Round 1 deck first**, because the deck is the required submission.

---

## 0. Situation & what must be submitted

- **Round 1 ("Build Your Base") is an online idea submission: a 10-slide deck** covering problem, target users, solution, tech stack, and execution/build plan. The Devfolio page does not require a prototype for Round 1. Round 2 ("The Raid") is an offline 24-hour hackathon judged on **innovation, technical depth, impact, execution**.
- **The exact deck cutoff is not confirmed.** Check the official WhatsApp group *now*. This plan assumes **23:59 IST today** with an internal hard stop at **21:30 IST**. If the cutoff is earlier, see §12.3.
- **Strategy:** a deck that shows a *working* crash-recovery prototype (real screenshots plus passing tests) stands out from wireframe-only submissions. The deck is never put at risk for the code: a v0 deck exists by ~13:45.

---

## 1. One-sentence thesis

**StepLedger is a local-first visual workflow engine. It checkpoints every step in SQLite and sends every side effect with a stable idempotency key. When the worker is killed mid-run, it resumes and shows you, with database counts, exactly which steps were reused, which were retried, and that nothing ran twice.**

**Honest positioning (say this, nothing stronger):**
- Durable execution is not new. Temporal, DBOS, Inngest, Restate and Hatchet all do it, at much larger scale, and they are code-first.
- Visual builders like n8n mark interrupted executions as *crashed* (per n8n's docs), and retrying re-runs the failed node's items. Node-RED has no built-in resume after a crash.
- StepLedger's contribution is the **combination**: a visual builder + automatic step-level resume + idempotency keys + built-in fault injection that exercises the *real* engine + an evidence panel that proves no duplicates. We do **not** claim nobody else does this (Windmill's flow engine is close).

---

## 2. Architecture (3 local processes + browser, zero infra)

```mermaid
flowchart LR
  UI["Browser Studio<br/>React + @xyflow/react 12 (Vite :5173)"] -- "REST + 500ms polling" --> API["API + Supervisor<br/>Express :4000"]
  API -- "read/write (WAL)" --> EDB[("engine.db<br/>SQLite WAL")]
  API -- "spawn / SIGKILL" --> W["Worker process<br/>(killable, own PID)"]
  W -- "claim lease, checkpoint,<br/>events (BEGIN IMMEDIATE)" --> EDB
  W -- "HTTP + Idempotency-Key" --> MOCK["Mock External Services<br/>Express :4010"]
  MOCK --> MDB[("mock.db<br/>UNIQUE idempotency_key")]
  API -- "fault modes / evidence (proxy)" --> MOCK
```

| Component | Responsibility | Why it exists |
|---|---|---|
| **Browser Studio** | Canvas authoring, run view, chaos controls, evidence panel. **Never computes state.** Renders only API responses. | Makes recovery visible |
| **API + Supervisor** (`server/src/api.ts`, `supervisor.ts`) | Workflow CRUD, run creation (dedupe), read models, chaos flags, proxies to mock; spawns/kills/starts the worker child process | One place for commands |
| **Worker** (`server/src/worker.ts`) | The *only* executor. Claims runs via lease, executes steps, checkpoints, retries | Must be a real separate OS process so SIGKILL is real |
| **engine.db** | Authoritative engine state: runs, steps, events, chaos flags, worker registry | DB *is* the queue → no queue/DB disagreement |
| **Mock services** (`mock/src/server.ts`) | Tickets/QR, Email, Sheet. Honour `Idempotency-Key`; fault modes; request log | Simulates the external world deterministically; separate DB = honest crash test |

**Deliberately NOT used:** Redis/BullMQ (a queue plus a checkpoint DB means two stores that can disagree), Docker, Postgres, node:vm sandbox (Node's docs say `vm` is not a security mechanism), real Gmail/Sheets/OAuth (live third-party failures during judging).

---

## 3. Tech stack & dependencies

- **Node.js 22 LTS** (≥22.13) or 24. TypeScript strict, run with `tsx`.
- **Root:** npm workspaces (`server`, `mock`, `web`), `concurrently`.
- **server:** `express`, `cors`, `better-sqlite3`, `zod`, `nanoid`; dev: `typescript`, `tsx`, `vitest`, `@types/express`, `@types/cors`, `@types/better-sqlite3`, `@types/node`.
- **mock:** `express`, `better-sqlite3` (+ same dev deps).
- **web:** Vite React-TS template, `react`, `react-dom`, `@xyflow/react@^12`, `lucide-react`. Plain CSS or Tailwind (pick one, don't spend time on it).
- **Fallback:** if `better-sqlite3` fails to install on Windows, switch `db.ts` to Node's built-in `node:sqlite` (`DatabaseSync`). Keep all SQL identical.
- **Windows note:** spawn the worker with `spawn(process.execPath, ['--import', 'tsx', 'server/src/worker.ts'], {stdio:'inherit'})`, not `npx`, so you get a real PID and no shell wrapper. `child.kill('SIGKILL')` force-terminates on all platforms.

**Ports:** web 5173, API 4000, mock 4010.

---

## 4. Database schemas (IMMUTABLE)

### 4.1 `engine.db` (owned by API + worker)

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous  = FULL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS workflows (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  version         INTEGER NOT NULL DEFAULT 1,
  definition_json TEXT NOT NULL,          -- {nodes:[{id,type,label,config:{maxAttempts,backoffMs,providerIdempotent}}], edges:[{source,target}]}
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id                  TEXT PRIMARY KEY,
  workflow_id         TEXT NOT NULL REFERENCES workflows(id),
  workflow_version    INTEGER NOT NULL,
  definition_snapshot TEXT NOT NULL,      -- frozen copy; editing the workflow never affects an in-flight run
  trigger_key         TEXT NOT NULL,      -- e.g. orderId "ORD-901"
  input_json          TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING','RUNNING','COMPLETED','FAILED','NEEDS_ATTENTION')),
  lease_owner         TEXT,               -- 'worker-<pid>' or NULL when not held
  lease_expires_at    INTEGER,            -- epoch ms; NULL when released
  lease_epoch         INTEGER NOT NULL DEFAULT 0,   -- monotonic fencing token
  last_worker_id      TEXT,               -- last worker that held the lease (for handoff display)
  next_wake_at        INTEGER NOT NULL DEFAULT 0,   -- earliest time a worker may (re)claim
  error_message       TEXT,
  created_at          INTEGER NOT NULL,
  started_at          INTEGER,
  completed_at        INTEGER,
  UNIQUE (workflow_id, trigger_key)       -- duplicate trigger protection
);
CREATE INDEX IF NOT EXISTS idx_runs_claim ON workflow_runs(status, next_wake_at, lease_expires_at);

CREATE TABLE IF NOT EXISTS step_executions (
  id                  TEXT PRIMARY KEY,
  run_id              TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  node_id             TEXT NOT NULL,
  step_index          INTEGER NOT NULL,   -- topological order 0..n-1
  step_type           TEXT NOT NULL CHECK (step_type IN ('receive_order','generate_qr','send_email','update_sheet')),
  step_label          TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING','RUNNING','RETRYING','COMPLETED','FAILED','NEEDS_ATTENTION')),
  idempotency_key     TEXT NOT NULL UNIQUE,   -- `${runId}:${nodeId}`, written at run creation, BEFORE any attempt; never changes
  provider_idempotent INTEGER NOT NULL DEFAULT 1,  -- 1 = provider honours Idempotency-Key
  attempt             INTEGER NOT NULL DEFAULT 0,  -- number of dispatches started
  max_attempts        INTEGER NOT NULL DEFAULT 5,
  backoff_ms          INTEGER NOT NULL DEFAULT 1000,
  output_json         TEXT,
  last_error          TEXT,
  error_class         TEXT CHECK (error_class IN ('RETRYABLE','PERMANENT','UNCERTAIN') OR error_class IS NULL),
  dispatched_at       INTEGER,            -- set in a committed tx right BEFORE the external call
  deduped_on_retry    INTEGER NOT NULL DEFAULT 0,  -- 1 if provider replied replayed:true
  reused_count        INTEGER NOT NULL DEFAULT 0,  -- times a later claim skipped this COMPLETED step
  started_at          INTEGER,
  completed_at        INTEGER,
  UNIQUE (run_id, node_id)
);
CREATE INDEX IF NOT EXISTS idx_steps_run_order ON step_executions(run_id, step_index);

CREATE TABLE IF NOT EXISTS execution_events (     -- append-only; written in the SAME tx as the state change it describes
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id       TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  node_id      TEXT,
  event_type   TEXT NOT NULL,
  attempt      INTEGER,
  worker_id    TEXT,
  worker_pid   INTEGER,
  lease_epoch  INTEGER,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_run ON execution_events(run_id, id);

CREATE TABLE IF NOT EXISTS workers (               -- registry for the UI pill
  id           TEXT PRIMARY KEY,                   -- 'worker-<pid>'
  pid          INTEGER NOT NULL,
  started_at   INTEGER NOT NULL,
  heartbeat_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chaos_flags (           -- one-shot engine-side crash points
  node_id TEXT PRIMARY KEY,                        -- which step
  point   TEXT NOT NULL CHECK (point IN ('AFTER_EFFECT_BEFORE_CHECKPOINT'))
);
```

**Event types (closed set):** `RUN_CREATED, RUN_DEDUPLICATED, LEASE_CLAIMED, LEASE_RECLAIMED, LEASE_FENCED, STEP_REUSED, STEP_STARTED, STEP_RECOVERING, STEP_DEDUPED, STEP_COMPLETED, STEP_RETRY_SCHEDULED, STEP_FAILED, STEP_OUTCOME_UNKNOWN, RUN_COMPLETED, RUN_FAILED, RUN_NEEDS_ATTENTION, OPERATOR_RESUME, OPERATOR_MARK_DONE, WORKER_STARTED, CHAOS_CRASH_TRIGGERED`.

**Authoritative state:** `step_executions` + `workflow_runs` for engine progress; `mock.db` for "did the external effect happen". `execution_events` can never disagree with state because each event is inserted inside the same transaction as its state change. Attempt history lives in events (no separate attempts table); versions live in `definition_snapshot` (no versions table).

### 4.2 `mock.db` (owned ONLY by the mock process)

```sql
PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS tickets (      -- "Generate QR Pass" creates a ticket
  id TEXT PRIMARY KEY,                    -- e.g. 'QR-901-A7F'
  order_id TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,            -- NULL when caller sent no key
  request_hash TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS emails (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL, to_addr TEXT NOT NULL,
  idempotency_key TEXT UNIQUE, request_hash TEXT NOT NULL, response_json TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sheet_rows (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL, ticket_id TEXT NOT NULL,
  idempotency_key TEXT UNIQUE, request_hash TEXT NOT NULL, response_json TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS requests (     -- every call, for evidence
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  service TEXT NOT NULL,                  -- 'tickets'|'email'|'sheet'
  order_id TEXT, idempotency_key TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('CREATED','REPLAYED','REJECTED_503','REJECTED_400','CONFLICT_409','SLOW_TIMEOUT')),
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS fault_modes (
  service TEXT PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('HEALTHY','OUTAGE_503','PERMANENT_400','SLOW_TIMEOUT'))
);
```

---

## 5. State machine (IMMUTABLE)

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> RUNNING: dispatch (attempt+1, dispatched_at set)
  RUNNING --> COMPLETED: provider OK, checkpoint tx (epoch matches)
  RUNNING --> RETRYING: RETRYABLE error and attempt < max
  RETRYING --> RUNNING: next_wake_at reached, re-dispatch (same key)
  RUNNING --> FAILED: PERMANENT error OR attempt = max
  RUNNING --> RUNNING: worker died; new worker reclaims (epoch+1) and re-dispatches with SAME key (provider_idempotent=1)
  RUNNING --> NEEDS_ATTENTION: worker died after dispatch AND provider_idempotent=0 (outcome unknown)
  NEEDS_ATTENTION --> RETRYING: operator "Retry anyway"
  NEEDS_ATTENTION --> COMPLETED: operator "Mark done"
  FAILED --> RETRYING: operator "Resume from failed step"
  COMPLETED --> [*]
```

**Run states:** `PENDING → RUNNING → COMPLETED | FAILED | NEEDS_ATTENTION`. Operator resume moves `FAILED/NEEDS_ATTENTION → RUNNING`.

**Invalid transitions are impossible by construction:**
- Exactly one function writes step status: `repo.transitionStep(runId, nodeId, from: Status[], to: Status, epoch, patch)`. It runs `UPDATE step_executions SET status=?, ... WHERE run_id=? AND node_id=? AND status IN (...) AND EXISTS (SELECT 1 FROM workflow_runs WHERE id=? AND lease_epoch=?)`. If `changes === 0`, it throws `InvalidTransitionOrFenced`.
- Operator actions use `transitionStepOperator` (no epoch check, but the run must not hold a live lease).
- `COMPLETED` is terminal except for nothing. Nothing ever moves it backwards.
- `CHECK` constraints reject unknown status strings.

---

## 6. Engine algorithms (IMMUTABLE)

Constants (env-overridable): `LEASE_TTL_MS=4000`, `HEARTBEAT_MS=1200`, `POLL_MS=500`, `HTTP_TIMEOUT_MS=3000`, `BACKOFF_CAP_MS=8000`. Tests use `LEASE_TTL_MS=1500`.

### 6.1 Run creation (API, one `BEGIN IMMEDIATE` tx)
1. Validate the definition: linear DAG, Kahn's topological sort, exactly the 4 known step types (MVP), no cycles, no orphans. Otherwise return 400.
2. `INSERT INTO workflow_runs (...) ` with `status='PENDING'`, `next_wake_at=0`. If `UNIQUE(workflow_id, trigger_key)` is violated, return the existing run with `deduplicated:true` and emit `RUN_DEDUPLICATED`.
3. Insert one `step_executions` row per node in topological order, with `idempotency_key = runId + ':' + nodeId` and `max_attempts/backoff_ms/provider_idempotent` from node config.
4. Emit `RUN_CREATED`.

### 6.2 Claim (worker, every `POLL_MS`, inside `BEGIN IMMEDIATE`)
```sql
SELECT id, lease_owner, last_worker_id FROM workflow_runs
 WHERE status IN ('PENDING','RUNNING')
   AND next_wake_at <= :now
   AND (lease_expires_at IS NULL OR lease_expires_at < :now)
 ORDER BY created_at LIMIT 1;

UPDATE workflow_runs
   SET status='RUNNING', lease_owner=:workerId, lease_epoch=lease_epoch+1,
       lease_expires_at=:now + :ttl, last_worker_id=:workerId,
       started_at=COALESCE(started_at, :now)
 WHERE id=:id
 RETURNING lease_epoch;
```
- If the previous `lease_owner` was non-NULL (an expired lease), emit `LEASE_RECLAIMED {previousOwner}`. Otherwise emit `LEASE_CLAIMED {previousWorker: last_worker_id}`.
- `BEGIN IMMEDIATE` takes the write lock up front, so two workers can't both claim. This is safe across processes on one machine.

### 6.3 Heartbeat
`setInterval(HEARTBEAT_MS)`: `UPDATE workflow_runs SET lease_expires_at=:now+:ttl WHERE id=:id AND lease_epoch=:myEpoch`. If 0 rows change, set `fenced=true`, emit `LEASE_FENCED` (best effort), and abort processing this run. Also update `workers.heartbeat_at`.

### 6.4 Execute claimed run
```
for step in steps ORDER BY step_index:
  if fenced: return
  switch step.status:
    COMPLETED:
      tx: reused_count += 1; event STEP_REUSED            // proves "not re-executed"
      continue
    FAILED | NEEDS_ATTENTION:
      return   // run already terminal; shouldn't happen if run status is right
    RUNNING:   // a previous worker died mid-dispatch
      if step.dispatched_at != null and step.provider_idempotent == 0:
        tx: step → NEEDS_ATTENTION (error_class='UNCERTAIN', last_error='worker crashed after dispatch; provider has no idempotency key')
            run  → NEEDS_ATTENTION, release lease
            events STEP_OUTCOME_UNKNOWN, RUN_NEEDS_ATTENTION
        return
      event STEP_RECOVERING          // will re-send with the SAME key
      fallthrough to dispatch
    PENDING | RETRYING | RUNNING(recovering):
      dispatch(step)
      if dispatch returned "stop": return
finalize: tx: run → COMPLETED, completed_at, release lease; event RUN_COMPLETED
```

**dispatch(step):**
1. tx (epoch-guarded via `transitionStep`): status `RUNNING`, `attempt = attempt+1`, `dispatched_at = now`, `started_at = COALESCE(...)`. Event `STEP_STARTED {attempt}`. **This commits before the HTTP call.**
2. **Outside any transaction:** `res = handlers[step_type](ctx)`. `ctx = { input, previousOutputs, idempotencyKey, providerIdempotent, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) }`.
3. On success:
   - `chaos.maybeCrash('AFTER_EFFECT_BEFORE_CHECKPOINT', nodeId)`. If a flag exists: delete it (own committed tx), emit `CHAOS_CRASH_TRIGGERED`, then `process.kill(process.pid, 'SIGKILL')`. Delete the flag *before* killing so it is one-shot.
   - tx (epoch-guarded): status `COMPLETED`, `output_json`, `completed_at`, `deduped_on_retry = res.replayed ? 1 : 0`. Events: `STEP_DEDUPED` (if replayed), then `STEP_COMPLETED`.
4. On error: `cls = classifyError(err, step.provider_idempotent)`.
   - `RETRYABLE` and `attempt < max_attempts`: delay = `min(backoff_ms * 2^(attempt-1), BACKOFF_CAP_MS) * (0.8..1.2 jitter)`. tx: step `RETRYING`, `last_error`, `error_class`; run `next_wake_at = now + delay`, **release lease** (`lease_owner=NULL, lease_expires_at=NULL`). Event `STEP_RETRY_SCHEDULED {attempt, delayMs, error}`. Return "stop". (Any worker may pick the run up later; a kill during backoff loses nothing.)
   - `UNCERTAIN` with `provider_idempotent=0`: same as the NEEDS_ATTENTION branch above.
   - `PERMANENT`, or `attempt >= max_attempts`: tx: step `FAILED`, run `FAILED` + `error_message`, release lease. Events `STEP_FAILED`, `RUN_FAILED`. Return "stop".

**Rules that must never be broken:**
- Never hold a SQLite transaction open across `fetch()`.
- The idempotency key is read from the row and is **never regenerated** per attempt or per worker.
- Every state-changing write is epoch-guarded, except operator actions and run creation.
- Every state change and its event are written in the same transaction.

### 6.5 Failure classification (`classify.ts`)

| Input | Class | Action |
|---|---|---|
| `ECONNREFUSED`, `ECONNRESET`, HTTP 502/503/504, 429, 408 | RETRYABLE | backoff, same key |
| `AbortError`/`TimeoutError` (request may have been processed) | UNCERTAIN → treated as RETRYABLE if `provider_idempotent=1`, else NEEDS_ATTENTION | same key |
| HTTP 400/401/403/404/409/422, zod validation error in `receive_order` | PERMANENT | fail step + run |
| attempts exhausted | (FAILED) | fail step + run; operator may resume |

### 6.6 Step handlers (`handlers.ts`)

| step_type | External call | Output |
|---|---|---|
| `receive_order` | none (pure: zod-validate `{orderId, buyerEmail, eventName}`) | normalized order |
| `generate_qr` | `POST :4010/tickets {orderId}` | `{ticketId, qrCode}` |
| `send_email` | `POST :4010/email {orderId, to, ticketId}` | `{emailId}` |
| `update_sheet` | `POST :4010/sheet {orderId, ticketId, email}` | `{rowId}` |

Header `Idempotency-Key: <key>` is sent **only if `providerIdempotent`**. Sending no key simulates a keyless provider (e.g. raw SMTP).

### 6.7 Mock service behaviour (`mock/src/server.ts`)
For `POST /tickets|/email|/sheet`:
1. Read the fault mode. `OUTAGE_503` → log `REJECTED_503`, return 503. `PERMANENT_400` → log, return 400.
2. `hash = sha256(JSON.stringify(body))`.
3. If a key is present and a row with that key exists: if hashes match → log `REPLAYED`, return **200** with the stored response plus `replayed:true`. If they differ → log `CONFLICT_409`, return 409.
4. Otherwise insert a new row (ticket id like `QR-<orderNum>-<3 random chars>`), log `CREATED`, return **201** with the response plus `replayed:false`.
5. `SLOW_TIMEOUT`: perform step 4 (commit the effect), then wait 5 s before responding. The worker's 3 s timeout fires, so the outcome is uncertain *but the effect happened*.

Also: `POST /chaos {service, mode}`, `GET /evidence?orderId=` → `{tickets, emails, sheetRows, requests:{created, replayed, rejected}, duplicatesBlocked: replayedCount}`, `POST /reset`.

### 6.8 Supervisor (`supervisor.ts`, inside the API process)
- `startWorker()`: if no live child, spawn it (see §3), store `child`, return the pid. The worker itself writes `WORKER_STARTED` into the registry on boot.
- `killWorker()`: `child.kill('SIGKILL')`, return `{killedPid}`. **No graceful shutdown hooks.**
- `getWorkerStatus()`: `{alive: child && child.exitCode===null && !child.killed..., pid, heartbeatAgoMs}` (alive also requires a heartbeat less than 3 s old).
- On API boot: auto-start the worker. That makes a full `Ctrl+C` / `npm run dev` restart also a valid "server restarted" demo.
- `child.on('exit')` is logged to the API console only. **No auto-respawn in the MVP** (the manual Start button is part of the demo). Plan B adds an auto-restart toggle.

---

## 7. API contracts (IMMUTABLE)

Base `http://localhost:4000`. JSON everywhere. Shared types in `shared/types.ts`.

```
GET  /api/workflows                          → 200 {workflows: Workflow[]}         (seeds "Event Ticket Fulfillment" on cold boot)
GET  /api/workflows/:id                      → 200 {workflow}
PUT  /api/workflows/:id   {name?, definition}→ 200 {workflow} | 400 {error:'INVALID_DEFINITION', details}
POST /api/runs  {workflowId, triggerKey, input:{orderId,buyerEmail,eventName}}
                                             → 201 {runId, deduplicated:false} | 200 {runId, deduplicated:true}
GET  /api/runs?workflowId=                   → 200 {runs:[{id,status,triggerKey,createdAt}]}
GET  /api/runs/:id?afterEventId=<n>          → 200 {run, steps: StepView[], events: Event[], lease:{owner,epoch,expiresAt}}
POST /api/runs/:id/resume                    → 200 {ok}   (FAILED/NEEDS_ATTENTION step → RETRYING, run → RUNNING, next_wake_at=now; event OPERATOR_RESUME)
POST /api/runs/:id/steps/:nodeId/mark-done   → 200 {ok}   (NEEDS_ATTENTION → COMPLETED; event OPERATOR_MARK_DONE)

GET  /api/worker/status                      → 200 {alive, pid, workerId, heartbeatAgoMs}
POST /api/worker/kill                        → 202 {killedPid} | 409 {error:'NOT_RUNNING'}
POST /api/worker/start                       → 200 {pid}      | 409 {error:'ALREADY_RUNNING'}

GET  /api/chaos                              → 200 {faultModes:{tickets,email,sheet}, crashFlags:[{nodeId,point}]}
POST /api/chaos/service {service, mode}      → 200 {faultModes}            (proxied to mock)
POST /api/chaos/crash   {nodeId}             → 200 {crashFlags}            (one-shot AFTER_EFFECT_BEFORE_CHECKPOINT)

GET  /api/external-world?orderId=            → 200 {tickets, emails, sheetRows, requests, duplicatesBlocked}  (proxied to mock /evidence)
POST /api/demo/reset                         → 200 {ok}   (wipe runs/steps/events/chaos in engine.db, call mock /reset, fault modes HEALTHY, reseed workflow)
```

`StepView = {nodeId, label, stepType, status, attempt, maxAttempts, idempotencyKey, providerIdempotent, reusedCount, dedupedOnRetry, lastError, errorClass, outputSummary, provenance}`

`provenance` is computed **server-side** from columns: `'FIRST_RUN'` (COMPLETED, attempt=1, reused=0) · `'REUSED_FROM_CHECKPOINT'` (COMPLETED, reused_count>0) · `'RETRIED'` (attempt>1) · `'DEDUPED_BY_PROVIDER'` (deduped_on_retry=1) · `null` otherwise. A step can carry several of these, so `provenance` is an array.

---

## 8. Reliability guarantees — what we claim and what we don't

| Guarantee | Mechanism | Failure addressed | Test | Known limitation |
|---|---|---|---|---|
| **Completed steps are never re-executed after a crash/restart** | Per-step checkpoint tx in SQLite WAL, `synchronous=FULL` | Worker SIGKILL, full server restart | T3 | Single machine & disk |
| **One run per order** | `UNIQUE(workflow_id, trigger_key)` | Double-submitted trigger / webhook redelivery | T7 | Trigger must supply a stable key |
| **No two workers commit the same run** | Lease + `BEGIN IMMEDIATE` claim + `lease_epoch` fencing | Stale/zombie worker, double claim | T8, T9 | Clock-based lease; one host |
| **Transient failures retried per policy; permanent fail fast** | `classifyError` + exponential backoff via `next_wake_at` | 503 outage, 400 bad input | T2, T5, T6 | Fixed per-node policy |
| **Effectively-once side effects — ONLY for providers that honour idempotency keys** | Key written before first attempt, reused on every retry/worker; provider dedupes | Crash after effect, before checkpoint; timeout after effect | T4, T11 | Real providers expire keys (Stripe and Resend document ~24 h) |
| **Honest unknowns** | `NEEDS_ATTENTION` when the provider has no keys and the outcome is unknown | Crash after dispatch to a keyless provider | T10 | Needs a human decision |

**We never say "exactly-once".** No engine (Temporal included, whose activities are at-least-once) can know whether an external call succeeded if the process dies before recording it. The standard answer is at-least-once delivery + provider idempotency = effectively-once. We demonstrate exactly that, and we flag the cases where it doesn't apply.

**Not in prototype → production path:** Postgres with `SELECT … FOR UPDATE SKIP LOCKED` for multi-worker/multi-host, LISTEN/NOTIFY instead of polling, real connectors with key or lookup-before-write support, auth, secrets, retention, metrics.

---

## 9. UI specification (single "Studio" screen, desktop ≥1280 px)

**Style:** credible developer tool. Light neutral (`#F8FAFC` canvas with `#E2E8F0` dot grid, white panels, 1 px `#E2E8F0` borders, text `#0F172A` / `#475569`). Inter for UI, JetBrains Mono for keys, PIDs and logs. No gradients, no decorative charts. **Colour encodes state only.**

| State | Colour | Node treatment |
|---|---|---|
| PENDING | `#94A3B8` | dashed border |
| RUNNING | `#2563EB` | solid border + subtle pulse ring (only this node) |
| COMPLETED (first run) | `#059669` | green border, ✓ |
| REUSED FROM CHECKPOINT | `#0891B2` | cyan badge "↺ Reused · 0 re-runs" |
| RETRYING | `#D97706` | amber, "Retry 2/5 in 1.6s" countdown (from `next_wake_at`) |
| DEDUPED BY PROVIDER | `#7C3AED` | violet badge "Deduped · same key" |
| FAILED / WORKER DEAD | `#DC2626` | red, error class shown ("PERMANENT: 400 invalid email") |
| NEEDS ATTENTION | `#C026D3` | magenta, "Outcome unknown — verify before retrying" + 2 buttons |

**Layout:**
- **Top bar (52 px):** wordmark, workflow selector · **worker pill** `● Worker online · PID 48192 · epoch 3` (green) / `● Worker dead · PID 48192` (red) · buttons **Kill Worker (SIGKILL)**, **Start Worker** · primary **Run Workflow** (opens a small payload form, prefilled `ORD-901`, `ananya@example.com`, `Clash of Commits`) · **Send same order again** · **Reset Demo**.
- **Left palette (220 px):** 4 draggable blocks, each with a tag "Idempotency-keyed" or "Pure". MVP may disable dragging if time is short (see the cut list).
- **Center canvas:** `@xyflow/react`, custom `StepNode` 240×88: icon, label, status pill, `Executions: N` (= attempt), truncated key `…:generate_qr`, output summary (`QR-901-A7F`), provenance badges. Edges: grey; animated dashed blue into a RUNNING node; solid green once traversed.
- **Right drawer (360 px), tabs:** **Config** (label, maxAttempts, backoffMs, providerIdempotent toggle, read-only key template `{runId}:{nodeId}`) · **Timeline** (events in mono: `#41 12:31:07 LEASE_RECLAIMED worker-49017 (pid 49017) epoch 2 ← worker-48192`, with a horizontal divider whenever the PID changes).
- **Bottom drawer (240 px, collapsible), tabs:** **Chaos & External World**: left 35% has per-service fault selectors (HEALTHY / OUTAGE_503 / PERMANENT_400 / SLOW_TIMEOUT) and "Crash after side effect of: [step ▾]"; right 65% has big counters **Tickets · Emails · Sheet rows · Duplicates blocked** for the current order, plus the last 10 mock requests (`CREATED` / `REPLAYED` / `REJECTED_503`). **DB Inspector**: raw `step_executions` rows (status, attempt, reused_count, deduped_on_retry, idempotency_key, dispatched_at) and the run's `lease_owner/lease_epoch/lease_expires_at`.
- **Recovery banner** (appears when the run's events include a PID handoff): "Recovered by PID 49017: 2 reused · 1 retried · 1 first run · 0 duplicates".
- **Empty state:** "No runs yet. Run the example order, then try to break it."
- **Polling:** `/api/runs/:id` every 500 ms while a run is active; `/api/worker/status` and `/api/external-world` every 1000 ms **even while the worker is dead**.

---

## 10. Signature demos (both exercise the real engine)

### Demo 1: outage + worker kill (the problem-statement scenario)
1. **Initial state:** Reset Demo → engine runs 0, mock rows 0. Worker online PID A.
2. Set **email = OUTAGE_503**. Run `ORD-901`.
3. Steps 1–2 COMPLETED (ticket `QR-901-A7F`, Tickets: 1). Email is RETRYING with attempt 1/5 and a countdown.
4. Click **Kill Worker**. The pill turns red, PID A is gone. **DB Inspector:** steps 1–2 COMPLETED with output, step 3 RETRYING, step 4 PENDING. External world: 1 ticket, 0 emails, 0 rows.
5. Set **email = HEALTHY**, click **Start Worker** → PID B.
6. Timeline: `LEASE_CLAIMED by worker-B ← previous worker-A`, `STEP_REUSED` ×2, `STEP_STARTED attempt 2`, `STEP_COMPLETED`, step 4 completes, `RUN_COMPLETED`.
7. **Evidence:** Tickets 1 (same id `QR-901-A7F`), Emails 1, Sheet rows 1. Steps 1–2 show attempt 1 + Reused. Step 3 shows attempt ≥2 + Retried. Banner: 2 reused · 1 retried · 1 first run · 0 duplicates.

*Variant (if a judge asks "what about a server restart?"):* Ctrl+C the whole `npm run dev` mid-retry and start it again. The API auto-starts the worker and the run completes the same way.

### Demo 2: crash in the worst window (ticket created, crash before checkpoint)
1. Reset. Chaos: **Crash after side effect of: Generate QR Pass**. Run `ORD-902`.
2. The worker POSTs `/tickets` with key `run…:generate_qr`. The mock creates the ticket (Tickets: 1) and returns 201. **The worker SIGKILLs itself before writing COMPLETED.** The pill turns red; the DB Inspector shows step 2 RUNNING with `dispatched_at` set while the external world already has 1 ticket.
3. Click **Start Worker** → PID C. After the old lease expires (≤4 s; narrate the lease countdown), `LEASE_RECLAIMED`, `STEP_REUSED` (step 1), `STEP_RECOVERING` (step 2), re-POST with the **same key** → mock returns 200 `replayed:true`.
4. Step 2 gets the violet **Deduped · same key** badge and attempt 2. Steps 3–4 complete. **Evidence: Tickets 1, Duplicates blocked 1**, mock log shows `CREATED` then `REPLAYED`.
5. **What it proves:** a crash in the worst window doesn't duplicate a side effect *when the provider honours idempotency keys*, and the key survives across processes. **What it doesn't prove:** behaviour with keyless providers (that's Demo 3 / T10), disk loss, or multi-machine operation.

### Demo 3 (Plan B, 60 s if time allows): keyless provider → honest unknown
Turn off `providerIdempotent` on Send Email and set a crash after side effect of Send Email. Run `ORD-903` and start the worker. The step goes **NEEDS_ATTENTION · Outcome unknown**, with Emails: 1 and no second send. Click **Mark done** and step 4 completes.

---

## 11. Project structure & file responsibilities

```
stepledger/
  SPEC.md                      # this file (immutable contracts)
  README.md
  package.json                 # workspaces; scripts: dev, test, reset, verify
  shared/types.ts              # zod schemas + TS types: WorkflowDef, NodeConfig, StepStatus, RunStatus, StepView, RunView, EventType, FaultMode, API DTOs
  server/
    package.json  tsconfig.json
    src/db.ts                  # openEngineDb(path), applies PRAGMAs + schema; withImmediateTx(fn); seedDefaultWorkflow(); resetEngine()
    src/repo.ts                # ALL engine SQL: createRun, claimRun, heartbeat, transitionStep, transitionStepOperator, completeStep, scheduleRetry, failStep, markNeedsAttention, completeRun, appendEvent (tx-internal), getRunView, listRuns
    src/validate.ts            # validateDefinition(def) → topo order or errors (Kahn; linear; known types)
    src/classify.ts            # classifyError(err, providerIdempotent) → 'RETRYABLE'|'PERMANENT'|'UNCERTAIN'
    src/handlers.ts            # handlers: Record<StepType, (ctx) => Promise<{output, replayed}>>
    src/chaos.ts               # setCrashFlag, listCrashFlags, maybeCrash(point,nodeId)
    src/engine.ts              # processClaimedRun(db, claim, workerCtx) — §6.4 exactly
    src/worker.ts              # entry: register in workers table, poll loop, heartbeat, WORKER_STARTED event
    src/supervisor.ts          # startWorker, killWorker, getWorkerStatus
    src/api.ts                 # Express app (§7), boots supervisor, proxies to mock
    test/helpers.ts            # spawn mock + worker processes on temp DBs, waitFor(predicate)
    test/engine.test.ts        # T1–T12
  mock/
    package.json
    src/server.ts              # §6.7 on :4010, own mock.db
  web/
    package.json  vite.config.ts  index.html
    src/main.tsx  src/App.tsx  src/api.ts  src/usePoll.ts
    src/components/TopBar.tsx  StepNode.tsx  WorkflowCanvas.tsx  InspectorDrawer.tsx  BottomDrawer.tsx  RecoveryBanner.tsx
  scripts/
    reset.ts                   # delete engine.db* and mock.db*, reseed
    verify.ts                  # verify.ts <orderId>: prints evidence, exits 1 if any invariant is violated
```

**Minimum working set (if behind):** db, repo, validate, classify, handlers, chaos, engine, worker, supervisor, api, mock/server, App, StepNode, TopBar, BottomDrawer, verify.

`verify.ts <orderId>` invariants: tickets ≤ 1, emails ≤ 1, sheet rows ≤ 1 for the order; every COMPLETED step has output_json; the run is COMPLETED ⇒ all steps COMPLETED; the number of `STEP_COMPLETED` events per node is ≤ 1.

---

## 12. Schedule (IST, Sunday 29 Nov 2026)

### 12.1 Plan A — must ship (assumes 23:59 cutoff, hard stop 21:30)

| Time | Work | Gate / acceptance |
|---|---|---|
| 12:45–13:45 | **Deck v0** (10 slides, text + Mermaid diagrams, screenshot placeholders) → export PDF. **Submittable from here on.** | PDF exists |
| 13:45–14:15 | Prompt 1: foundation, schema, types | `PRAGMA journal_mode` = `wal`; tables exist |
| 14:15–14:50 | Prompt 2: mock service | same key twice → 1 row, `replayed:true`; 503 mode works |
| 14:50–16:20 | Prompts 3–4: repo + engine + worker + supervisor | headless: kill mid-retry → restart → completes, tickets=1 |
| 16:20–16:50 | Prompt 5: API + tests T1–T9 | **GATE 1 (16:50): `npm test` green** |
| 16:50–18:30 | Prompts 6–7: Studio UI (canvas, top bar, drawers, banner) | **GATE 2 (18:30): Demo 1 + Demo 2 fully from the browser** |
| 18:30–19:15 | Rehearse both demos 3×, fix only demo-breaking bugs, take screenshots | 5 screenshots |
| 19:15–20:15 | Deck v1: insert real screenshots, test output, honest guarantees slide | final PDF |
| 20:15–21:00 | Repo public, README, fresh-clone install test, optional 90 s backup video | clean clone runs |
| 21:00–21:30 | **Submit** + confirmation screenshot | done |

If GATE 1 slips past 17:30: stop UI ambitions and build only canvas (read-only) + top bar + evidence counters.
If GATE 2 slips past 19:00: submit the deck with screenshots of the terminal (`npm test`, `verify.ts`) and whatever UI works.

### 12.2 Plan B — only after GATE 2 (and the Round 2 upgrade list)

| Feature | Est. | Value |
|---|---|---|
| Demo 3 UI (NEEDS_ATTENTION buttons) + T10 | 40 m | Answers the hardest judge question live |
| Recovery preview while the worker is dead ("On resume: reuse 2 · retry 1 · first run 1") | 40 m | Prediction then confirmation |
| SSE instead of polling | 45 m | Polish only |
| Auto-restart toggle in supervisor | 15 m | "Self-healing" mode |
| Process-isolated JS Transform node (`child_process.fork`, `env:{}`, `--max-old-space-size=64`, 2 s SIGKILL timeout) | 90 m | Covers the "sandboxed runner" suggestion honestly (not a security boundary for multi-tenant) |
| Postgres adapter (`FOR UPDATE SKIP LOCKED`) | Round 2 | Multi-worker scaling story |

### 12.3 If the cutoff is earlier (e.g. ~6 h)
Deck v0 first (as above). Then build only Prompts 1–5 and verify from the terminal. Show the canvas read-only from JSON. Put `npm test` + `verify.ts` output and a terminal recording on slide 8. Say "Studio UI is the Round 2 build".

### 12.4 Do NOT build before submission
Multi-tenancy/auth/billing · OAuth & real Gmail/Sheets/Stripe · integration marketplace · branching/loops/parallel fan-out · Redis/BullMQ · Docker/K8s · cron/scheduling · plugin system · AI workflow generator · themes/dark mode · drag-and-drop polish. If behind, the first cuts are: palette drag-and-drop → config tab → SSE → Plan B. **Never cut:** real SIGKILL, Demo 2, evidence counters.

---

## 13. Claude Code prompts (run one at a time; commit after each; don't proceed until its tests pass)

**Paste this preamble at the start of every prompt (or put it in `CLAUDE.md`):**
> We are building StepLedger per `SPEC.md`. Sections 4 (schemas), 5 (state machine), 6 (algorithms) and 7 (API) are immutable contracts: do not rename columns, statuses, events, endpoints or ports. Idempotency key is always `${runId}:${nodeId}` and is never regenerated. All step status writes go through `repo.transitionStep` (or `transitionStepOperator` for operator endpoints). Every state change and its event share one `BEGIN IMMEDIATE` transaction. Never hold a DB transaction across `fetch()`. No Redis, no ORM, no Docker, no new tables. TypeScript strict. Keep changes limited to the files listed. When finished, run the listed tests and show the output.

**Prompt 1 — Foundation**
- Files: root `package.json`, `shared/types.ts`, `server/{package.json,tsconfig.json}`, `server/src/db.ts`, `scripts/reset.ts`, `mock/package.json`, `web/` (Vite React-TS scaffold only).
- Implement: npm workspaces; `openEngineDb()` applying PRAGMAs + §4.1 schema idempotently; `withImmediateTx(fn)` (`db.transaction(fn).immediate()` in better-sqlite3); `seedDefaultWorkflow()` (4-node linear "Event Ticket Fulfillment": `receive_order`, `generate_qr`, `send_email`, `update_sheet`, with defaults maxAttempts 5, backoffMs 1000, providerIdempotent true except receive_order); zod types for everything in §7.
- Accept: `npx tsx scripts/reset.ts` creates `engine.db` + `-wal`; `PRAGMA journal_mode` returns `wal`; the seeded workflow exists. Unit test: schema rejects a bad status (CHECK).

**Prompt 2 — Mock external services**
- Files: `mock/src/server.ts` (+ a test).
- Implement §4.2 and §6.7 exactly on :4010 with its own `mock.db` (path via env `MOCK_DB`).
- Constraints: mock never touches `engine.db`; `SLOW_TIMEOUT` commits before delaying.
- Accept tests: same key twice → 1 ticket row, second response `200 replayed:true`, `requests` = CREATED, REPLAYED; same key + different body → 409; no key twice → 2 rows; `OUTAGE_503` → 503 and 0 rows; `/evidence?orderId` counts are correct.

**Prompt 3 — Repo, validation, classification**
- Files: `server/src/repo.ts`, `validate.ts`, `classify.ts` (+ unit tests).
- Implement all exports listed in §11 with the SQL in §6.1–6.3, epoch guards, and events in the same tx; `createRun` handles the UNIQUE trigger conflict → `{runId, deduplicated:true}` + `RUN_DEDUPLICATED`.
- Accept tests: legal transitions pass; `COMPLETED→RUNNING` throws; a stale-epoch `completeStep` changes 0 rows and throws `InvalidTransitionOrFenced`; two `claimRun` calls in a row → only one gets the run; a cyclic/branching/unknown-type definition is rejected; classify mapping per §6.5.

**Prompt 4 — Engine, handlers, chaos, worker, supervisor**
- Files: `handlers.ts`, `chaos.ts`, `engine.ts`, `worker.ts`, `supervisor.ts`.
- Implement §6.2–6.6 and §6.8 exactly. The worker logs JSON lines to stdout with pid + epoch.
- Constraints: crash flag deleted (committed) before `process.kill(process.pid,'SIGKILL')`; lease released during backoff; worker spawned via `process.execPath --import tsx`.
- Accept (manual, headless): start mock + worker, create a run with email in `OUTAGE_503`, kill the worker during retry, set HEALTHY, start a new worker → run COMPLETED, tickets=1, emails=1, steps 1–2 `attempt=1, reused_count≥1`.

**Prompt 5 — API + reliability test suite**
- Files: `server/src/api.ts`, `server/test/helpers.ts`, `server/test/engine.test.ts`, `scripts/verify.ts`.
- Implement every endpoint in §7 (proxy chaos/evidence to mock; supervisor auto-starts the worker on boot) and tests T1–T9 (+T10–T12 if quick) from §14 against **real** temp SQLite files and **real** child processes (`LEASE_TTL_MS=1500`). No DB mocking.
- Accept: `npm test` green, deterministic, under ~30 s; `npx tsx scripts/verify.ts ORD-901` exits 0 after Demo 1.

**Prompt 6 — Studio: canvas, nodes, top bar**
- Files: `web/src/{api.ts,usePoll.ts,App.tsx}`, `components/{TopBar,StepNode,WorkflowCanvas}.tsx`.
- Implement §9: load workflow, render nodes via `nodeTypes={{step: StepNode}}`, edge connect + save (`PUT`, 400 → show error toast), Run form, Send-same-order-again, Kill/Start/Reset, worker pill, status colours and provenance badges from `StepView.provenance`.
- Constraints: UI derives **nothing** not present in API responses; `@xyflow/react@12`.
- Accept: Demo 1 is visible on the canvas end to end (with the terminal for chaos if Prompt 7 isn't done yet).

**Prompt 7 — Drawers, chaos, evidence, banner**
- Files: `components/{InspectorDrawer,BottomDrawer,RecoveryBanner}.tsx`, `App.tsx`.
- Implement the Config + Timeline tabs, Chaos & External World tab, DB Inspector tab, and recovery banner per §9; polling intervals per §9.
- Accept: **Demo 1 and Demo 2 run completely in the browser without touching a terminal**, three times in a row after Reset.

**Prompt 8 (Plan B, optional)** — Demo 3 UI + T10, recovery preview, auto-restart toggle, in that order.

---

## 14. Test plan

| # | Level | Setup | Action | Expected engine DB | Expected mock DB | Expected events | Pass |
|---|---|---|---|---|---|---|---|
| T1 | Integ | all HEALTHY | run ORD-100 | run COMPLETED; 4 steps COMPLETED, attempt=1, reused=0 | 1 ticket, 1 email, 1 row | RUN_CREATED, LEASE_CLAIMED, 4×(STEP_STARTED, STEP_COMPLETED), RUN_COMPLETED | all equal |
| T2 | Integ | email OUTAGE_503; flip HEALTHY after first retry | run | step 3 attempt=2 COMPLETED; steps 1–2 attempt=1 | 1/1/1 | STEP_RETRY_SCHEDULED then STEP_COMPLETED for email | emails=1 |
| **T3** | **E2E** | email OUTAGE_503 | run; SIGKILL worker while RETRYING; HEALTHY; start new worker | steps 1–2 attempt=1, reused_count≥1; run COMPLETED; ≥2 distinct worker_pid in events | 1 ticket (same id), 1 email, 1 row | WORKER_STARTED (new pid), LEASE_CLAIMED (prev worker A), STEP_REUSED×2 | verify.ts exit 0 |
| **T4** | **E2E** | crash flag on generate_qr | run ORD-902; start new worker after the crash | step 2 attempt=2, deduped_on_retry=1, COMPLETED; run COMPLETED | **tickets=1**; requests: CREATED, REPLAYED | CHAOS_CRASH_TRIGGERED, LEASE_RECLAIMED, STEP_RECOVERING, STEP_DEDUPED | tickets=1, replayed=1 |
| T5 | Integ | email PERMANENT_400 | run | step 3 FAILED attempt=1 error_class PERMANENT; step 4 PENDING; run FAILED | 1 ticket, 0 emails | STEP_FAILED, RUN_FAILED, no STEP_RETRY_SCHEDULED | fails fast |
| T6 | Integ | email OUTAGE_503, max_attempts=2, backoff 100 | run until FAILED; HEALTHY; POST resume | after resume: steps 1–2 reused, run COMPLETED | 1/1/1 | RUN_FAILED, OPERATOR_RESUME, STEP_REUSED, RUN_COMPLETED | exhausted then resumes |
| T7 | Integ | — | POST /api/runs same triggerKey twice | 1 run row | 1 ticket | RUN_DEDUPLICATED | second response `deduplicated:true` |
| T8 | Unit | — | invalid definitions (cycle, branch, orphan, unknown type) | no row change | — | — | 400 |
| T9 | Integ | worker A claims (epoch 1); force lease expiry; B claims (epoch 2) | A calls completeStep with epoch 1 | 0 rows changed, B's state intact | — | no event from A after fencing | throws InvalidTransitionOrFenced |
| T10 | Integ | email providerIdempotent=0 + crash flag on send_email | run; start new worker | step 3 NEEDS_ATTENTION (UNCERTAIN); run NEEDS_ATTENTION | **emails=1** (no second send) | STEP_OUTCOME_UNKNOWN | no duplicate email |
| T11 | Integ | email SLOW_TIMEOUT for the first call, then HEALTHY | run | step 3 attempt=2, deduped_on_retry=1 | emails=1 | STEP_RETRY_SCHEDULED (Timeout), STEP_DEDUPED | timeout retry didn't duplicate |
| T12 | Integ | two workers polling | create 1 run | exactly one LEASE_CLAIMED per epoch; run completes once | 1/1/1 | — | single owner |

**Priority:** T3, T4, T7, T9 prove the central claim. T1 alone proves nothing about fault tolerance.

**Smoke checklist (run before submitting and before judging):**
- [ ] `npm run reset && npm run dev` → 3 processes up, worker pill green with a PID
- [ ] `npm test` green
- [ ] Demo 1 from the browser → 1/1/1, steps 1–2 Reused, new PID in the timeline
- [ ] Reset → Demo 2 → Tickets 1, Duplicates blocked 1
- [ ] Send same order again → `deduplicated`
- [ ] F5 mid-run → UI restores the exact state from the DB
- [ ] Wi-Fi off → everything still works
- [ ] `npx tsx scripts/verify.ts ORD-901` exits 0

---

## 15. Round 1 deck (10 slides)

1. **StepLedger:** "Workflows that resume after crashes and prove nothing ran twice." Clan name · Web & Applications · PS-WEB-02.
2. **Problem:** the ticket-order story. A 5-minute email outage plus a server restart leads either to a stranded buyer or to a restart from step 1 with duplicate tickets and emails. Memory-only scripts lose their place.
3. **Why existing tools don't close it (fair, sourced):** code-first durable engines (Temporal, DBOS, Restate, Inngest) recover well but have no visual builder. Visual builders (n8n, Node-RED): n8n marks interrupted runs *crashed* and retry re-runs the failed node's items; Node-RED has no built-in resume. Small table, no "nobody does this".
4. **Target users & impact:** event organizers, small e-commerce/indie SaaS, ops builders who handle money or tickets and can't run a Temporal cluster.
5. **The product:** Studio screenshot: canvas + provenance badges (Reused / Retried / Deduped) + chaos bar + External World counters.
6. **Architecture & trade-offs:** 3-process diagram. Why SQLite WAL instead of Redis (one store means the queue and the checkpoints can't disagree). Why a real separate worker (a real SIGKILL). Why no `node:vm` sandbox in the MVP.
7. **The hardest failure window:** timeline of "ticket created → crash → recovery". The key is written before the call and re-sent with the same value, so the provider returns the original ticket. Mention the keyless-provider → NEEDS_ATTENTION rule.
8. **Working prototype evidence (built today):** screenshots: worker dead · recovered with 1/1/1 · Duplicates blocked 1 · `npm test` passing.
9. **Tech stack & Round 2 build plan:** React + @xyflow/react, Express, better-sqlite3, Vitest. 24-hour plan: keyless-provider UI, recovery preview, isolated transform node, Postgres SKIP LOCKED adapter, generic HTTP connector.
10. **Guarantees & honest limits:** the §8 table condensed into **Guaranteed / Effectively-once (keyed providers only) / Not claimed**. Roadmap.

**Screenshots to capture:** (1) mid-failure: email retrying + worker dead; (2) recovered: 2 cyan Reused + 1/1/1; (3) Demo 2: violet Deduped + Duplicates blocked 1; (4) DB Inspector with idempotency_key + lease_epoch; (5) `npm test` passing.

---

## 16. Submission text (paste-ready)

**One-liner:** A visual workflow engine that checkpoints every step and keys every side effect, so jobs resume after crashes and outages without repeating completed work.

**Description:** StepLedger is a visual automation builder whose workflows survive service outages and server restarts. You wire blocks (Receive Order → Generate QR Pass → Send Email → Update Sheet) on a React Flow canvas. A separate worker process runs each workflow, saving every completed step to SQLite and holding a fenced lease, so a dead or stale worker can never double-commit. Before any external call, the engine stores a stable idempotency key (`runId:stepId`) and sends it with every attempt, so a retry after a crash gets back the original ticket instead of creating a new one. Built-in chaos controls take services down, kill the worker with a real SIGKILL, or crash it right after a side effect. The Studio then shows which steps were reused, retried or run for the first time, with external-world counts proving there were no duplicates. Limits are explicit: side effects are effectively-once only for services that honour idempotency keys; others are flagged for human review instead of being blindly retried.

**20-second pitch:** "Most automation tools either restart a crashed job from scratch or mark it crashed and leave it to you. StepLedger resumes from its last checkpoint and proves it. Watch me kill the worker in the middle of a ticket order: it comes back, retries only the email, and the ticket count stays at one."

**30-second architecture explanation for non-specialists:** "Think of a receipt book. Before touching the outside world, the engine writes a receipt with a unique number and gives the service the same number. After a crash it reads the book: finished receipts are skipped, open ones are re-sent with the same number, and a good service recognises the number and doesn't do the work twice. If a service can't recognise numbers, we ask a human instead of guessing."

---

## 17. Three-minute live demo script (for Round 2 / any video)

| Time | Click | Screen | Say | Claim proven |
|---|---|---|---|---|
| 0:00–0:20 | — | Studio, worker PID, counters 0 | "Two real processes: the API and a worker with its own PID. The external world starts at zero." | real separation |
| 0:20–0:50 | Email → OUTAGE_503; Run ORD-901 | steps 1–2 green, ticket QR-901-A7F; email amber retry 1/5 | "The ticket is created and checkpointed. The email is down, so it's classified retryable and backs off." | checkpoint + classification |
| 0:50–1:15 | Kill Worker; open DB Inspector | pill red; rows: 1–2 COMPLETED, 3 RETRYING | "That's a real SIGKILL, no graceful shutdown. The database still has our progress." | crash persistence |
| 1:15–1:50 | Email → HEALTHY; Start Worker | new PID; steps 1–2 cyan Reused; email retried; sheet done; 1/1/1 | "The new worker skips what's done, retries only the email, and finishes. One ticket, one email, one row." | resume without repeats |
| 1:50–2:35 | Reset; crash after side effect of Generate QR; Run ORD-902; Start Worker | worker dies after the ticket is created; recovery; violet Deduped; Tickets 1, Duplicates blocked 1 | "Worst moment: the ticket exists but we died before saving it. Same key, so the service returns the original ticket." | effectively-once with a keyed provider |
| 2:35–3:00 | Guarantees slide / `npm test` | table + green tests | "We don't claim exactly-once. Keyless providers get flagged for a human. Production path: Postgres SKIP LOCKED." | honesty + roadmap |

**If something fails live:** worker won't start → run `npm run worker` in a pre-opened terminal. UI stalls → F5 (state comes from the DB) or show the `verify.ts` output. Laptop fails → backup video. Keep backoff at 1 s / max 5 so the email is still retrying when you click Kill.

---

## 18. Judge Q&A (short honest answers)

1. **Why not Temporal/n8n/BullMQ?** Temporal is the right choice for teams with ops capacity; it's code-first and its activities are at-least-once, the same as ours. n8n's docs mark interrupted runs as crashed and retry re-processes the failed node. BullMQ is a job queue (at-least-once, and a job can run more than once) and still needs a separate checkpoint store. We target a zero-infra visual niche and make the guarantees visible.
2. **Worst-moment crash?** Demo 2 live, plus the mock log `CREATED → REPLAYED`.
3. **Provider without idempotency?** We can't know, and no one can. We mark it NEEDS_ATTENTION (T10 / Demo 3).
4. **Is the UI faking it?** PID changes in the header, the raw DB Inspector, `npm test`, `verify.ts`.
5. **Zombie worker?** `lease_epoch` fencing; T9 shows 0 rows changed.
6. **DB vs queue disagree?** They can't: one store, and each state change shares a transaction with its event.
7. **Scale?** SQLite has one writer at a time, which is fine for one host. Production uses Postgres `FOR UPDATE SKIP LOCKED` with many workers. We quote no benchmarks.
8. **Why no Redis or sandbox from the suggested stack?** Evaluated and rejected for today with reasons (dual-write risk; `node:vm` isn't a security boundary). The isolated transform node is on the Round 2 list.
9. **Branching?** Deliberately out of scope. Linear flows exercise all the recovery logic, and topological ordering is already in place.
10. **Limits?** Single node, linear flows, mock providers, clock-based lease, ~24 h key retention at real providers. State these first.

---

## 19. Key references
- Temporal error handling / activity idempotency: https://docs.temporal.io/develop/python/best-practices/error-handling · https://docs.temporal.io/activity-definition
- DBOS TypeScript: https://docs.dbos.dev/typescript/programming-guide · https://github.com/dbos-inc/dbos-transact-ts
- n8n executions (crashed status, retry behaviour): https://docs.n8n.io/build/understand-workflows/understand-executions/view-all-executions
- Node-RED crash persistence discussion: https://discourse.nodered.org/t/persistence-after-crashing/10279
- BullMQ stalled jobs / job IDs: https://docs.bullmq.io/guide/jobs/stalled · https://docs.bullmq.io/guide/jobs/job-ids
- React Flow: https://github.com/xyflow/xyflow · https://www.npmjs.com/package/@xyflow/react
- Stripe idempotent requests: https://docs.stripe.com/api/idempotent_requests · Resend idempotency keys: https://resend.com/docs/dashboard/emails/idempotency-keys
- Node.js `vm` warning: https://nodejs.org/api/vm.html
- Event page: https://clash-of-commits.devfolio.co/
