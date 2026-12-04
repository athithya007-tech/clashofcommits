# RaidLedger: Final PRD (v1.1, frozen; solo plan)

**Unbreakable Clash of Clans Visual Raid Automation Engine** (Clash of Commits, final round, Web & Applications)

| | |
|---|---|
| Team | **Solo: Nishanth** (orchestrator, reviewer, integrator, Windows checks, demo), running two parallel coding-agent worktrees: **Track 1** = branch `t1/engine` (A-* tickets: engine, recovery, vision, sandbox, guardrails, API, scripts) · **Track 2** = branch `t2/studio` (B-* tickets: game testbed, entire web studio, templates T2/T3, alert formatting) |
| Base code | Round-1 repo `rknishanth152-lgtm/stepledger` at commit `dae7191` (3 processes, SQLite WAL, lease fencing, idempotency keys, React Flow canvas, 90 tests) |
| Status | **Frozen.** This file is the single source of truth. Sections 5–9 are contracts: change them only through Track 1, routed by Nishanth (§15.4). |
| Date | 4 Dec 2026 |

---

## 0. How to use this document

**Solo mode.** One human, Nishanth, runs two coding-agent sessions at the same time, each in its own git worktree (§4.5, §14.4):

- **Track 1** (`t1/engine`, folder `raidledger-t1`) executes the **A-\*** tickets.
- **Track 2** (`t2/studio`, folder `raidledger-t2`) executes the **B-\*** tickets.
- Nishanth does not write feature code. He assigns tickets, reviews diffs, merges at gates (§14.1), routes contract changes (§15.4), runs the Windows checks and owns the demo.

Naming: in ownership labels, **T1/T2 mean Track 1/Track 2**. Workflow templates are always called "template T1/T2/T3" or by their id (`dead-base-farmer`, …).

**Nishanth:** read §1–§4 and §14 once (15 minutes). Then drive both tracks from §14, ticket by ticket.

**Coding agents:** follow these rules on every task.

1. Read `AGENTS.md` (its content is in §15.2) and the ticket you were given. Read every section the ticket cites.
2. Touch **only** the files your ticket lists. If you need anything outside them, stop and report it.
3. Never change `shared/**` unless you are the Track 1 agent (A-* tickets). The only exception is ticket B-12's two template files (§14.4).
4. Every constant, colour, coordinate, enum value and table column in this PRD is exact. Do not "improve" names, rename fields or reorder enums.
5. A ticket is done only when its acceptance commands pass: `npm run typecheck`, the ticket's tests, and the visual check if the ticket lists one.
6. Never invent an API, library or option. If a library call does not exist as written, stop and report it. Do not work around it silently.
7. Pinned versions in §4.3 are exact. Never run `npm install <pkg>@latest`. Never upgrade `@xyflow/react` to 13.x (it has breaking changes; see §4.3).

Words used with exact meaning:

- **MUST / MUST NOT:** required for the demo or for correctness.
- **SHOULD:** do it unless the cut-list (§16.2) says to drop it.
- **STRETCH:** only after gate G4 (§14.1).

---

## 1. The one-paragraph pitch

RaidLedger is an n8n-style visual workflow engine for Clash of Clans farming routines. You can kill it at any moment: the worker, the server, the game, or the network. Players drag blocks (Verify Army → Search → Loot condition → Deploy pattern → Return & Retrain → Wall dump → Loop ×10), lock the graph into an immutable version, and queue it.

The engine **never acts blind**. Before every tap it takes a screenshot, classifies the screen from pixels, and asserts the expected state. Every irreversible action (start a battle, train troops, upgrade a wall) is written as an *intent* with a deterministic key before the tap happens. After any crash, the engine reconciles each open intent against the live screen and the game's ledger before it decides to act.

Every step is checkpointed in one SQLite transaction. So when judges cut the network and restart the engine in the middle of Raid #4, RaidLedger resumes at Raid #4. It shows that Raids 1–3 were reused and not repeated, that 0 irreversible actions were duplicated and that 0 gems were spent. It then finishes Raids 5–10 on its own.

**Tagline for slides:** *Sense before every act. One atomic commit per step. Kill anything.*

---

## 2. Problem statement mapping (judging rubric to features)

Evaluation is "cutting connections and restarting the engine mid-raid queue". Every feature below exists to win one rubric line.

| Rubric (weight) | What judges test | Our MUST features | Our differentiators |
|---|---|---|---|
| **Crash & Disconnect Survival (35%)** | Cut network, restart engine mid-Raid #4; popups; no duplicate work | Per-step checkpoints (§7.3). Intent→act→confirm protocol for irreversible actions (§7.5). Lease + epoch fencing (kept from Round 1). **Guardian** process that restarts the server, and the server restarts the worker (§6.4). Boot recovery (§7.10). Screen FSM + popup playbook (§7.6). Circuit breaker with a frozen retry budget while offline (§7.7). `synchronous=FULL`. | **Judge Mode** button (§9.9). **Invariants panel** + `npm run verify` that cross-checks engine.db against the game's own ledger (§7.12). Every kill level L1–L5 is visible on screen (§3.3). Optional two-laptop mode where pulling Wi-Fi really disconnects the game (§16.3 S-1). |
| **Visual Builder & Raid Logic (25%)** | Drag-and-drop, branches, loops, schedules, scripts | 14 node kinds (§5.3). Yes/No branch handles. Bounded loop back-edges. Drag palette. Inspector forms. 12×12 deployment pattern editor. Script node. Delay node (durable timer). Cron schedules. **Lock & Queue** creates an immutable, hashed version. | Inline graph validation shown on the nodes. 3 one-click templates. Run queue (FIFO). |
| **Safety & Isolation (20%)** | Faulty scripts cannot crash the engine; hard limits | QuickJS-in-WebAssembly sandbox with no host capabilities, capped memory, stack and time (§7.8). Unbypassable ActionExecutor gate: zero-gem lock, trophy floor, max raids, max consecutive skips, screen assertion, named-target-only taps, tap rate limit (§7.4). Guardrails snapshotted per run. | **Red-Team panel**: 11 live attack buttons, each showing PASS with the error class. Gem-popup trap chaos that proves the lock. Every step shows its guardrail decisions. |
| **Debugging, Logs & Templates (20%)** | Live node status, raid logs, replay with screenshots, templates, alerts | SSE live board (active/waiting/retrying/reused/done/blocked/attention). Raid-by-raid ledger table. **Time Machine** replay: before/after PNG with OCR boxes, classifier verdict, branch, sandbox I/O, guardrails, intent verdict, PID and epoch. 3 templates. Discord webhooks through a transactional outbox, plus an offline inspector. | Auto-generated **Recovery Report** after every recovery. Discord pings on a phone during the demo. Worker-lane strip with SIGKILL cuts. |

---

## 3. Final architecture

### 3.1 Decision summary (why this and not the recommended stack)

| Decision | Choice | Reason (say this to judges) |
|---|---|---|
| Durable store | **SQLite WAL, `synchronous=FULL`, one file `data/engine.db`** | Queue, lease, cursor, checkpoint, events and outbox all commit in **one** `BEGIN IMMEDIATE` transaction. Postgres + Redis/BullMQ is two stores, so a kill between the Redis ack and the Postgres commit leaves them disagreeing. SQLite's docs say WAL with `synchronous=FULL` syncs the WAL after each commit for durability across power loss. DBOS, a production durable-execution framework, also ships SQLite backends for local use. All SQL sits behind `server/src/repo.ts`, so a Postgres port (`SELECT … FOR UPDATE SKIP LOCKED`) is a module swap. We do not build that port. |
| Queue | The `workflow_runs` table **is** the queue (`status`, `next_wake_at`, lease columns) | No queue/database divergence. Kept from Round 1. |
| Execution model | Checkpoint memoization (completed steps are never re-executed; their stored outputs are reused) + a durable cursor (`cursor_node_id`, `raid_index`, `search_attempt`) | Simpler and more robust than deterministic replay of user code. The cursor makes "resume at Raid #4" exact. |
| Game target | **Deterministic mock game server** that serves real **PNG frames** and accepts **taps**, behind a `GameAdapter` interface. An `AdbGameAdapter` for real emulators is STRETCH. | Supercell's terms forbid bots and automation software, and Supercell has announced permanent bans for bot accounts. A live game also needs internet, so a judge's network cut would break the game itself, not test our engine. The engine only sees pixels and sends taps, so "inspects the live screen state" is literally true. |
| Vision | Anchor-colour screen classifier + bitmap-digit OCR + dHash freeze detection, implemented in-repo with `pngjs` | Deterministic, offline, fast and testable. Tested on 4 Dec 2026: a rendered number was read back exactly from PNG pixels. |
| Sandbox | **QuickJS compiled to WebAssembly** (`quickjs-emscripten-core` + `@jitl/quickjs-wasmfile-release-sync`, both 0.32.0). A fresh module per evaluation, with a capped `WebAssembly.Memory`. | No native build on Windows. The WASM boundary has no access to `process`, `require` or `fetch`. Tested on 4 Dec 2026: `while(true){}` interrupted at 201 ms; a memory bomb gave `out of memory` under a 16 MiB limit; constructor escape gave `'process' is not defined`. **A 512 KiB stack limit overflowed the host stack and corrupted the runtime. 256 KiB worked**, so we use 256 KiB. |
| Live updates | **SSE** with `Last-Event-ID` = `execution_events.id`, plus a 1 s polling fallback | One-way, auto-reconnecting, and replays missed events after a server restart. |
| Process supervision | **Guardian** (in-repo, Node built-ins only) → server → worker. The worker kills itself when its IPC channel to the server closes. | Survives a server kill (L2), not just a worker kill. Tested on Linux on 4 Dec 2026: the child saw `disconnect` 1 ms after the parent was SIGKILLed and exited. **Windows behaviour must be re-tested at gate G3** (ticket A-11). |
| UI | Keep Round-1 stack: Vite 8, React 19, `@xyflow/react` **12.12.1 exact**, lucide-react, plain CSS, hand-rolled History-API router. Keep the "Run Ledger" visual identity: ink on paper, status shown as glyph + word + colour. | Already built and tested. No new UI framework risk. |

### 3.2 Process topology

```mermaid
flowchart LR
  subgraph Browser
    UI["RaidLedger Studio (Vite :5173)<br/>Build · Runs · Run Board · Time Machine · Lab · Alerts"]
  end
  G["guardian (scripts/guardian.ts)<br/>restarts server + game with backoff"]
  API["server: API + supervisor (:4000)<br/>REST + SSE · scheduler · outbox dispatcher · boot recovery"]
  W["worker (own OS process)<br/>lease + fencing · graph walker · ActionExecutor gate<br/>vision · screen FSM · breaker · QuickJS sandbox"]
  EDB[("data/engine.db<br/>SQLite WAL · FULL")]
  FR[("data/frames/*.png<br/>content-addressed")]
  M["game testbed (:4010)<br/>state machine · PNG renderer · tap hit-test<br/>intent ledger · chaos"]
  MDB[("data/mock.db")]
  D["Discord webhook<br/>(optional, internet)"]

  UI -- "REST + SSE (Last-Event-ID)" --> API
  G -- spawn/restart --> API
  G -- spawn/restart --> M
  API -- "spawn (IPC) / SIGKILL / auto-respawn" --> W
  API <--> EDB
  W <--> EDB
  W --> FR
  W -- "GET /screen.png · POST /input/* (Idempotency-Key) · GET /ledger/:key" --> M
  API -- "proxy: spectator frame, evidence, chaos" --> M
  M <--> MDB
  API -- "outbox → POST" --> D
```

**Hard rule:** the worker learns game state **only** from `GET /screen.png` pixels, plus `GET /ledger/:key` during reconciliation. It MUST NOT call any other game endpoint that returns state. A test enforces this (A-T-ISO in §13.1).

### 3.3 Kill levels (what judges may do, and what they will see)

| Level | Judge action | Survival mechanism | Proof shown on screen |
|---|---|---|---|
| **L1** Worker death | Fault Lab "Kill worker", or `taskkill` / `kill -9` on the worker PID | Supervisor auto-respawns the worker after 1 s. The new worker reclaims the lease once the TTL (4 s) expires, at `lease_epoch+1`. A stale worker's writes are fenced. | Worker PID changes, epoch +1, `LEASE_RECLAIMED` in the timeline, Recovery Report |
| **L2** Engine restart | Fault Lab "Kill server", Ctrl+C on the API window, or Judge Mode | Guardian respawns the server (backoff 0.5 s → max 5 s). The orphaned worker kills itself on IPC disconnect. Boot recovery runs, and the new worker reclaims and reconciles. | Server PID changes, boot count +1, `SERVER_BOOTED` event, the run resumes at the same raid |
| **L2b** Everything restarted | Ctrl+C on `npm run demo`, then run `npm run demo` again | `npm run demo` **never resets data**. On start, every expired lease is claimable and every run resumes. | Same as L2; the ledger shows Raids 1–3 exactly once |
| **L3** Power loss | Hard reboot (unlikely) | `synchronous=FULL`: every acknowledged step survives. Run `npm run demo` after the reboot. | Same as L2b |
| **L4** Network cut | Fault Lab "Network down", Judge Mode, killing the game process, or (two-laptop mode) pulling Wi-Fi | Adapter errors are classified as `TRANSIENT_NETWORK`. The breaker opens after 3 consecutive failures, and the run goes to `WAITING` (reason `NETWORK`) with its **retry budget frozen**. Only health probes run, never taps. After half-open, one capture is taken, then the breaker closes and the FSM handles the `CONNECTION_LOST` popup. | Breaker chip OPEN → HALF_OPEN → CLOSED, "0 taps while offline" counter |
| **L5** Game faults | Connection Lost / Reload popups, emulator freeze, gem popup, low-loot streak | Screen FSM playbook (§7.6), freeze detection by frame hash then app restart, gem popup always cancelled, skip guardrail | Time Machine frame shows the popup and the recovery action; guardrail badge |

Pulling the laptop's Wi-Fi does **not** affect `localhost`. In single-laptop mode, the only internet feature is Discord: pull the Wi-Fi and the outbox shows deliveries queued, then delivered when Wi-Fi returns. Say this proactively, then use the Network-down control (or two-laptop mode) for the real disconnect.

---

## 4. Repository layout, setup and versions

### 4.1 Repo

Nishanth creates a new GitHub repo **`raidledger`** from StepLedger with full history (part of ticket A-01, done on `main` before the worktrees exist):

```bash
git clone https://github.com/rknishanth152-lgtm/stepledger.git raidledger
cd raidledger
git remote set-url origin https://github.com/rknishanth152-lgtm/raidledger.git   # create the empty repo first
git push -u origin main
```

> **Assumption to confirm at H0 with the organisers:** reusing our Round-1 code is allowed. If it is not, the same plan works from an empty repo. Copy files in by hand and expect about +3 h.

### 4.2 Target layout (✚ new · ✎ rewritten · = kept · [T1] = Track 1 owns · [T2] = Track 2 owns)

```
raidledger/
├── AGENTS.md                       ✚ agent rules (§15.2)                       [T1]
├── .agents/skills/                 ✚ shared agent skills (§15.3)               [T1]
├── package.json                    ✎ scripts (§4.4)                            [T1]
├── data/                           ✚ runtime data (gitignored): engine.db, mock.db, frames/, guardian.json
├── shared/                         contracts, imported by server, mock, web   [T1]
│   ├── types.ts                    ✎ zod schemas + types (§5)
│   ├── game-contract.ts            ✚ screen layout, anchors, digit font, buttons, game constants (§6)
│   ├── graph.ts                    ✚ graph validator + next-edge resolution (§5.5)
│   └── templates/*.json            ✚ template T1 [T1] (copied from §10), templates T2/T3 [T2]; validated by a Track 1 test
├── server/src/                                                                   [T1]
│   ├── db.ts                       ✎ schema v2 (§5.1)
│   ├── repo.ts                     ✎ all SQL (claim/heartbeat/fencing kept; new step/intent/raid functions)
│   ├── api.ts                      ✎ routes (§8)
│   ├── sse.ts                      ✚ SSE stream
│   ├── supervisor.ts               ✎ IPC spawn, auto-respawn, kill
│   ├── boot.ts                     ✚ boot recovery + server_boots row
│   ├── worker.ts                   ✎ claim loop, IPC suicide
│   ├── engine/walker.ts            ✚ loop-aware graph walker
│   ├── engine/nodes/*.ts           ✚ one handler per node kind (§7.9)
│   ├── engine/executor.ts          ✚ ActionExecutor: guardrail gate + intent protocol
│   ├── engine/fsm.ts               ✚ screen recovery playbook
│   ├── engine/breaker.ts           ✚ circuit breaker
│   ├── engine/chaos.ts             ✎ one-shot chaos points + Judge Mode
│   ├── adapters/GameAdapter.ts     ✚ interface
│   ├── adapters/MockGameAdapter.ts ✚
│   ├── adapters/AdbGameAdapter.ts  ✚ STRETCH
│   ├── vision/{png,classify,ocr,dhash,observe}.ts  ✚
│   ├── sandbox/{quickjs,runner}.ts ✚
│   ├── scheduler.ts                ✚ croner-based durable schedules
│   ├── alerts/outbox.ts            ✚ dispatcher                                  [T1]
│   ├── alerts/discordFormat.ts     ✚ pure formatter                              [T2]
│   └── frames.ts                   ✚ PNG store (atomic write, sha256)
├── server/test/                    ✎ engine, sandbox, vision, e2e tests          [T1] (discordFormat.test.ts is [T2])
├── mock/src/                       ✎ the game testbed, entirely rewritten        [T2]
│   ├── server.ts  state.ts  rules.ts  prng.ts  render.ts  hit.ts  chaos.ts  ledger.ts
├── mock/test/                      ✎ rules, ledger, chaos, render-contract tests [T2]
├── scripts/                                                                       [T1]
│   ├── guardian.ts  ✚   verify.ts ✎   reset.ts ✎   judge.ts ✚   start.ts ✎
└── web/src/                        ✎ the studio                                   [T2]
    ├── api.ts (typed client) ✎  router.ts ✎  sse.ts ✚
    ├── pages/{BuildPage,RunsPage,RunPage,LabPage,AlertsPage}.tsx
    ├── builder/  board/  timemachine/  lab/  alerts/  components/
```

### 4.3 Pinned dependencies (install exactly these, with `-E`)

Versions were checked against the npm registry on 4 Dec 2026.

| Workspace | Package | Version | Notes |
|---|---|---|---|
| server | `better-sqlite3` | `12.10.0` | |
| server | `express` | `5.3.0` (existing) | |
| server | `zod` | `4.6.7` (existing) | also used by `shared/` |
| server | `quickjs-emscripten-core` | `0.32.0` | sandbox core |
| server | `@jitl/quickjs-wasmfile-release-sync` | `0.32.0` | **sync** variant only (the asyncify variant had a disposal bug fixed upstream but unreleased as of Oct 2026) |
| server | `pngjs` | `7.0.0` | PNG decode for vision |
| server | `croner` | `11.0.1` | `new Cron(expr, {paused:true}).nextRun()` verified to work on 11.0.1 |
| mock | `@resvg/resvg-js` | `2.6.2` | SVG→PNG, prebuilt binaries. About 75 ms per 960×540 frame after the first render, measured on 4 Dec 2026 |
| mock | `pngjs` | `7.0.0` | test-side pixel sampling |
| web | `@xyflow/react` | **`12.12.1`** | **Never 13.x.** React Flow 13.0.0 (16 Nov 2026) removed exported `applyNodeChanges`/`applyEdgeChanges` and the `colorMode` prop, among other breaking changes. Use the v12 docs at `https://v12.reactflow.dev`. |
| web | `lucide-react` | existing | |
| web (STRETCH) | `@dagrejs/dagre` | `3.1.4` | "Tidy layout" button |
| server (STRETCH) | `@devicefarmer/adbkit` | `4.2.1` | ADB adapter; needs Node ≥ 22.12 and the `adb` binary |

Node: **22.13+** (`.nvmrc` = 22). Do not add any other runtime dependency without Nishanth's OK (dependencies are pinned once in A-01). In particular, add **no** compression middleware: it buffers SSE.

### 4.4 Root scripts (Track 1, ticket A-01)

| Script | Command | Meaning |
|---|---|---|
| `npm run demo` | `tsx scripts/guardian.ts` | Guardian starts game :4010 and server :4000 (the server starts the worker). **Never resets data.** |
| `npm run demo:fresh` | `tsx scripts/reset.ts && tsx scripts/guardian.ts` | Clean slate, then demo |
| `npm run dev:web` | `npm run dev -w web` | Studio on :5173 |
| `npm run dev` | `concurrently` of demo + web | One terminal |
| `npm run reset` | `tsx scripts/reset.ts` | Delete `data/engine.db*`, `data/mock.db*`, `data/frames/*`; seed templates |
| `npm run verify` | `tsx scripts/verify.ts [runId]` | Invariant audit (§7.12); exit code 0 means all pass |
| `npm run judge` | `tsx scripts/judge.ts` | Headless full chaos scenario (§9.9) + verify |
| `npm test` | vitest in server and mock | |
| `npm run typecheck` | `tsc` for server, mock and web | |

Environment variables (defaults in brackets): `API_PORT` [4000], `MOCK_PORT` [4010], `MOCK_URL` [`http://127.0.0.1:4010`], `DATA_DIR` [`<repo>/data`], `LEASE_TTL_MS` [4000], `HEARTBEAT_MS` [1200], `POLL_MS` [500], `DEMO_PACE` [`fast`], `GAME_ADAPTER` [`mock`], `DISCORD_WEBHOOK_URL` [unset], `BIND_HOST` [`127.0.0.1`].

### 4.5 Day-0 setup (solo, two parallel worktrees)

Step 1, on `main` in the primary checkout (ticket A-01, which absorbs the old setup ticket B-01):

```bash
git clone https://github.com/rknishanth152-lgtm/raidledger.git && cd raidledger   # primary checkout = integration, stays on main
npm ci
npm run typecheck && npm test             # must be green before anything else
npx skills add framara/react-flow-skill   # React Flow 12 rules (Track 2; Track 1 when touching the canvas)
npx impeccable install                    # design critique/polish (Track 2)
git add -A && git commit -m "A-01: bootstrap, pins, AGENTS.md, skills" && git push
```

Step 2: create the two agent worktrees as siblings of the primary checkout:

```bash
git worktree add ../raidledger-t1 -b t1/engine     # Track 1: A-* tickets
git worktree add ../raidledger-t2 -b t2/studio     # Track 2: B-* tickets
cd ../raidledger-t1 && npm ci && npm run typecheck && npm test
cd ../raidledger-t2 && npm ci && npm run typecheck && npm test
```

Step 3: open one agent session per folder. Point each at `AGENTS.md` + `.agents/skills/`, and give it its first ticket using the prompt template in §15.1.

Each worktree has its own `node_modules/` and its own `data/` (`DATA_DIR` defaults to `<worktree>/data`), so the two tracks never share a database. Automated tests already use random ports and a temporary `DATA_DIR` (§13). For **long-running dev stacks**:

| Where | What runs | Env |
|---|---|---|
| `raidledger-t2` (Track 2) | `npm run dev` (game + server + studio) for UI work | defaults: API 4000, game 4010, Vite 5173 (the Vite proxy in §8.5 targets 4000) |
| `raidledger-t1` (Track 1) | `npm run demo`, `npm run judge`, `npm run verify` when needed (no Vite) | `API_PORT=4100 MOCK_PORT=4110 MOCK_URL=http://127.0.0.1:4110` (the §4.4 env vars; Track 1's scripts read `API_PORT`/`MOCK_URL`) |
| `raidledger` (main) | gate verification and the demo (§14.1) | defaults; stop the Track 2 stack first |

Each agent commits only on its own branch. Only Nishanth merges, in the primary checkout, at gates (§14.1, §14.4).

---

## 5. Engine contracts (owner: Track 1; Track 2 reads only)

### 5.1 `engine.db` schema v2 (replaces the Round-1 schema entirely)

Put this in `server/src/db.ts`. PRAGMAs stay as they are: `journal_mode=WAL`, `synchronous=FULL`, `busy_timeout=5000`, `foreign_keys=ON`. All writes go through `withImmediateTx` (kept). The file lives at `${DATA_DIR}/engine.db`.

```sql
CREATE TABLE IF NOT EXISTS workflows (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  draft_json      TEXT NOT NULL,            -- WorkflowDef (§5.3), editable
  guardrails_json TEXT NOT NULL,            -- Guardrails (§5.4), editable
  latest_version  INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

-- "Lock & Queue" (fixate): immutable published versions
CREATE TABLE IF NOT EXISTS workflow_versions (
  workflow_id     TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  version         INTEGER NOT NULL,
  definition_json TEXT NOT NULL,
  guardrails_json TEXT NOT NULL,
  content_hash    TEXT NOT NULL,            -- sha256 hex of canonical JSON {definition,guardrails}
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (workflow_id, version)
);

CREATE TABLE IF NOT EXISTS schedules (
  id            TEXT PRIMARY KEY,
  workflow_id   TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  cron_expr     TEXT NOT NULL,
  enabled       INTEGER NOT NULL DEFAULT 1,
  next_run_at   INTEGER NOT NULL,
  last_fired_at INTEGER,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id                  TEXT PRIMARY KEY,
  workflow_id         TEXT NOT NULL REFERENCES workflows(id),
  workflow_version    INTEGER NOT NULL,
  definition_snapshot TEXT NOT NULL,
  guardrails_snapshot TEXT NOT NULL,
  content_hash        TEXT NOT NULL,
  trigger_kind        TEXT NOT NULL CHECK (trigger_kind IN ('MANUAL','SCHEDULE','JUDGE')),
  trigger_key         TEXT NOT NULL,
  status              TEXT NOT NULL CHECK (status IN
                        ('PENDING','RUNNING','WAITING','PAUSED','COMPLETED','FAILED',
                         'NEEDS_ATTENTION','ABORTED_GUARDRAIL','CANCELLED')),
  wait_reason         TEXT CHECK (wait_reason IN ('DELAY','NETWORK') OR wait_reason IS NULL),
  -- durable cursor
  cursor_node_id      TEXT,                 -- NULL = run finished
  raid_index          INTEGER NOT NULL DEFAULT 1,
  search_attempt      INTEGER NOT NULL DEFAULT 0,
  consecutive_skips   INTEGER NOT NULL DEFAULT 0,
  context_json        TEXT NOT NULL DEFAULT '{}',  -- RunContext (§5.6)
  -- lease + fencing (kept from Round 1)
  lease_owner         TEXT,
  lease_expires_at    INTEGER,
  lease_epoch         INTEGER NOT NULL DEFAULT 0,
  last_worker_id      TEXT,
  next_wake_at        INTEGER NOT NULL DEFAULT 0,
  deadline_at         INTEGER NOT NULL,     -- created_at + guardrails.maxRunMinutes
  pause_requested     INTEGER NOT NULL DEFAULT 0,
  error_message       TEXT,
  created_at          INTEGER NOT NULL,
  started_at          INTEGER,
  completed_at        INTEGER,
  UNIQUE (workflow_id, trigger_key)
);
CREATE INDEX IF NOT EXISTS idx_runs_claim ON workflow_runs(status, next_wake_at, lease_expires_at, created_at);

CREATE TABLE IF NOT EXISTS raid_iterations (
  run_id          TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  raid_index      INTEGER NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('IN_PROGRESS','COMPLETED','ABORTED')),
  searches        INTEGER NOT NULL DEFAULT 0,
  skips           INTEGER NOT NULL DEFAULT 0,
  loot_gold       INTEGER NOT NULL DEFAULT 0,
  loot_elixir     INTEGER NOT NULL DEFAULT 0,
  loot_dark       INTEGER NOT NULL DEFAULT 0,
  trophies_delta  INTEGER NOT NULL DEFAULT 0,
  stars           INTEGER NOT NULL DEFAULT 0,
  walls_upgraded  INTEGER NOT NULL DEFAULT 0,
  gems_spent      INTEGER NOT NULL DEFAULT 0,
  recovered       INTEGER NOT NULL DEFAULT 0,   -- 1 if any crash/recovery happened inside this raid
  started_at      INTEGER NOT NULL,
  completed_at    INTEGER,
  PRIMARY KEY (run_id, raid_index)
);

CREATE TABLE IF NOT EXISTS step_executions (
  id              TEXT PRIMARY KEY,
  run_id          TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  raid_index      INTEGER NOT NULL,
  search_attempt  INTEGER NOT NULL,
  node_id         TEXT NOT NULL,
  node_kind       TEXT NOT NULL,
  label           TEXT NOT NULL,
  step_key        TEXT NOT NULL UNIQUE,     -- `${runId}/r${raid}/s${search}/${nodeId}`
  status          TEXT NOT NULL CHECK (status IN
                    ('RUNNING','RETRYING','COMPLETED','FAILED','NEEDS_ATTENTION','BLOCKED')),
  attempt         INTEGER NOT NULL DEFAULT 0,
  max_attempts    INTEGER NOT NULL DEFAULT 4,
  branch_taken    TEXT,                     -- output handle id, e.g. 'yes' | 'no' | 'loop' | 'done' | 'out'
  output_json     TEXT,
  obs_before_json TEXT,                     -- Observation (§5.7) at step start
  obs_after_json  TEXT,                     -- Observation at step end
  frame_before    TEXT,                     -- sha256 of PNG in data/frames
  frame_after     TEXT,
  sandbox_json    TEXT,                     -- SandboxResult (§7.8)
  guardrail_json  TEXT NOT NULL DEFAULT '[]',  -- GuardrailDecision[] (§5.4)
  reconcile_json  TEXT,                     -- ReconcileRecord[] (§7.5)
  last_error      TEXT,
  error_class     TEXT CHECK (error_class IN
                    ('TRANSIENT_NETWORK','GAME_STATE','GUARDRAIL','SANDBOX','UNCERTAIN','PERMANENT')
                    OR error_class IS NULL),
  reused_count    INTEGER NOT NULL DEFAULT 0,
  worker_pid      INTEGER,
  lease_epoch     INTEGER,
  started_at      INTEGER NOT NULL,
  completed_at    INTEGER,
  UNIQUE (run_id, raid_index, search_attempt, node_id)
);
CREATE INDEX IF NOT EXISTS idx_steps_run ON step_executions(run_id, started_at);

-- one row per irreversible game action (written BEFORE the tap)
CREATE TABLE IF NOT EXISTS action_intents (
  intent_key     TEXT PRIMARY KEY,          -- `${stepKey}/a${n}`
  run_id         TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  step_id        TEXT NOT NULL REFERENCES step_executions(id) ON DELETE CASCADE,
  raid_index     INTEGER NOT NULL,
  action         TEXT NOT NULL CHECK (action IN ('BATTLE_START','TRAIN','WALL_UPGRADE')),
  target         TEXT NOT NULL,             -- ButtonId or 'FIELD'
  points_json    TEXT NOT NULL,             -- [{x,y}] screen coordinates actually tapped
  status         TEXT NOT NULL CHECK (status IN ('INTENT','APPLIED','NOT_APPLIED','AMBIGUOUS')),
  verdict_source TEXT CHECK (verdict_source IN ('RESPONSE','LEDGER','SCREEN') OR verdict_source IS NULL),
  replayed       INTEGER NOT NULL DEFAULT 0,   -- game answered replayed:true for this key at least once
  result_json    TEXT,
  lease_epoch    INTEGER NOT NULL,
  created_at     INTEGER NOT NULL,
  resolved_at    INTEGER
);

CREATE TABLE IF NOT EXISTS execution_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,  -- SSE id / Last-Event-ID
  run_id       TEXT,                                -- NULL for system events
  raid_index   INTEGER,
  node_id      TEXT,
  event_type   TEXT NOT NULL,                       -- EventType (§5.8)
  worker_pid   INTEGER,
  server_pid   INTEGER,
  lease_epoch  INTEGER,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_run ON execution_events(run_id, id);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id      INTEGER NOT NULL,           -- execution_events.id that caused it (dedupe key shown in embed footer)
  run_id        TEXT,
  kind          TEXT NOT NULL,              -- AlertKind (§9.8)
  payload_json  TEXT NOT NULL,              -- Discord body produced by discordFormat()
  status        TEXT NOT NULL CHECK (status IN ('PENDING','RETRYING','DELIVERED','LOCAL_ONLY','FAILED_PERMANENT')),
  attempts      INTEGER NOT NULL DEFAULT 0,
  http_status   INTEGER,
  next_retry_at INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT,
  created_at    INTEGER NOT NULL,
  delivered_at  INTEGER,
  UNIQUE (event_id, kind)
);

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS workers (
  id TEXT PRIMARY KEY, pid INTEGER NOT NULL, started_at INTEGER NOT NULL, heartbeat_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS server_boots (
  id INTEGER PRIMARY KEY AUTOINCREMENT, pid INTEGER NOT NULL, booted_at INTEGER NOT NULL,
  recovered_runs INTEGER NOT NULL DEFAULT 0
);

-- one-shot chaos (deleted in a committed tx before it fires)
CREATE TABLE IF NOT EXISTS chaos_flags (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  point      TEXT NOT NULL CHECK (point IN ('BEFORE_ACTION','AFTER_ACTION_BEFORE_CHECKPOINT')),
  raid_index INTEGER,                       -- NULL = any raid
  node_kind  TEXT,                          -- NULL = any irreversible node
  effect     TEXT NOT NULL CHECK (effect IN ('KILL_WORKER','KILL_SERVER','NETWORK_DOWN_8S_THEN_KILL_WORKER','JUDGE_FULL')),
  created_at INTEGER NOT NULL
);
```

**Atomicity rule (the core guarantee).** Each of these happens in **one** `withImmediateTx` call, and each tx re-checks `lease_owner = me AND lease_epoch = myEpoch` (fencing; it throws `InvalidTransitionOrFenced` exactly as in Round 1):

- `startStep`: insert or update the `step_executions` row as RUNNING, add `attempt+1`, and append `STEP_STARTED` (or `STEP_RECOVERING`).
- `recordIntent`: insert the `action_intents` row as INTENT and append `INTENT_RECORDED`.
- `resolveIntent`: update the intent to APPLIED / NOT_APPLIED / AMBIGUOUS and append an event.
- `commitStep`: set the step to COMPLETED with output, branch, observations, frames, guardrails and sandbox data; **advance the run cursor** (`cursor_node_id`, `raid_index`, `search_attempt`, `consecutive_skips`, `context_json`); upsert `raid_iterations`; append events; insert `webhook_deliveries` rows for alerts.

### 5.2 IDs and keys

- `runId`: `run_` + nanoid(10). `stepId`: `stp_` + nanoid(10). `workflowId`: kebab-case (seeded) or `wf_` + nanoid(8).
- `stepKey = ${runId}/r${raidIndex}/s${searchAttempt}/${nodeId}`. It is deterministic: a retry of the same step at the same cursor gets the **same** key.
- `intentKey = ${stepKey}/a${n}`, where `n` is 0, 1, 2… for the n-th irreversible action inside the step. Only `wall_dump` uses n > 0.
- The game receives `intentKey` in the `Idempotency-Key` header.

### 5.3 Workflow definition and node kinds (`shared/types.ts`)

```ts
export const NodeKind = z.enum([
  'trigger', 'read_village', 'verify_army', 'train_army', 'search_match', 'condition',
  'script_condition', 'click_next', 'deploy_pattern', 'return_home', 'wall_dump',
  'delay', 'loop', 'notify',
]);

export const Point01 = z.object({ u: z.number().min(0).max(1), v: z.number().min(0).max(1) });

export const Metric = z.enum([
  'base.gold', 'base.elixir', 'base.dark', 'base.goldPlusElixir', 'base.collectorsFull',
  'village.gold', 'village.elixir', 'village.dark', 'village.trophies',
  'village.goldStoragePct', 'village.elixirStoragePct',
  'army.percent', 'raidIndex', 'searchAttempt',
]);
export const Rule = z.object({
  metric: Metric,
  op: z.enum(['>', '>=', '<', '<=', '==']),
  value: z.number(),
});

// per-kind config (discriminated by `kind`)
export const NodeConfig = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('trigger') }),
  z.object({ kind: z.literal('read_village') }),
  z.object({ kind: z.literal('verify_army'), requireSpells: z.boolean().default(true),
             waitForReadyMs: z.number().int().min(0).max(120_000).default(15_000) }),
  z.object({ kind: z.literal('train_army'), waitUntilReady: z.boolean().default(true),
             timeoutMs: z.number().int().min(1_000).max(120_000).default(15_000) }),
  z.object({ kind: z.literal('search_match') }),
  z.object({ kind: z.literal('condition'), mode: z.enum(['all', 'any']).default('all'),
             rules: z.array(Rule).max(8), requireDeadBase: z.boolean().default(false) }),
  z.object({ kind: z.literal('script_condition'), code: z.string().min(1).max(4000) }),
  z.object({ kind: z.literal('click_next') }),
  z.object({ kind: z.literal('deploy_pattern'), patternName: z.string().max(40),
             points: z.array(Point01).min(1).max(40) }),
  z.object({ kind: z.literal('return_home'), retrain: z.boolean().default(true) }),
  z.object({ kind: z.literal('wall_dump'), keepGoldAbove: z.number().int().min(0).default(1_000_000),
             maxWalls: z.number().int().min(1).max(20).default(5) }),
  z.object({ kind: z.literal('delay'), ms: z.number().int().min(0).max(3_600_000),
             jitterMs: z.number().int().min(0).max(60_000).default(0) }),
  z.object({ kind: z.literal('loop'), count: z.number().int().min(1).max(25) }),
  z.object({ kind: z.literal('notify'), title: z.string().min(1).max(120),
             message: z.string().max(500).default('') }),
]);

export const WorkflowNode = z.object({
  id: z.string().regex(/^[a-z0-9_]{1,40}$/),
  label: z.string().min(1).max(60),
  position: z.object({ x: z.number(), y: z.number() }),   // canvas only, engine ignores
  config: NodeConfig,                                     // config.kind IS the node kind
});
export const WorkflowEdge = z.object({
  id: z.string().min(1),
  source: z.string(), sourceHandle: z.string(),           // must be one of the kind's output handles
  target: z.string(),
});
export const WorkflowDef = z.object({
  nodes: z.array(WorkflowNode).min(1).max(40),
  edges: z.array(WorkflowEdge).max(80),
});
```

**Node catalogue.** "Handles" means output handles. Every node has one input handle, `in`, except `trigger`. "Class" is the action class from §7.4.

| Kind | Palette label | Handles | Class | What it does |
|---|---|---|---|---|
| `trigger` | Start | `out` | — | Entry. Exactly one per graph. Manual queue or schedule (schedules are separate rows, §8). |
| `read_village` | Read Village | `out` | OBSERVE | Ensure HOME; OCR the HUD into `ctx.village`. |
| `verify_army` | Verify Army & Spells | `ready`, `not_ready` | NAVIGATE | Open ARMY, read army % and spells; poll until ready or `waitForReadyMs`; close. |
| `train_army` | Train Army | `out` | **IRREVERSIBLE** (TRAIN) | Open ARMY; if army < 100, tap TRAIN (intent); handle the gem popup by cancelling; optionally wait until ready; close. |
| `search_match` | Search for Match | `out` | NAVIGATE | If already MATCH_FOUND, only read the base. Else ensure HOME, tap ATTACK, wait for MATCH_FOUND, OCR loot and collectors into `ctx.base`. Trophy-floor guardrail runs here. |
| `condition` | Loot Condition | `yes`, `no` | pure | Evaluate rules on `ctx` (no screen access). |
| `script_condition` | Custom Script | `yes`, `no` | pure (sandboxed) | Run user JS in QuickJS; result `{verdict:'yes'\|'no', reason}`. Any error → `no` (fail-closed). |
| `click_next` | Click Next | `out` | NAVIGATE | Skip-cap guardrail, then tap NEXT and wait for a new MATCH_FOUND frame; `consecutive_skips++`. Its `out` edge goes back to a `search_match` node. |
| `deploy_pattern` | Deploy Saved Pattern | `out` | **IRREVERSIBLE** (BATTLE_START) | Assert MATCH_FOUND, tap the pattern points (one intent), wait for BATTLE_END, OCR the result into `ctx.lastBattle`. |
| `return_home` | Return Home & Retrain | `out` | NAVIGATE (+ IRREVERSIBLE TRAIN if `retrain`) | From BATTLE_END tap RETURN_HOME, read the village; if `retrain`, open ARMY, tap TRAIN (intent, do not wait), close. |
| `wall_dump` | Dump Loot into Walls | `out` | **IRREVERSIBLE** (WALL_UPGRADE ×n) | While `village.gold − WALL_COST ≥ keepGoldAbove` and `n < maxWalls`, tap WALL (intent `a{n}`) and verify that gold dropped by `WALL_COST`. |
| `delay` | Delay | `out` | durable timer | Sleep `ms + rand(0..jitterMs)`. Survives restarts (§7.9). |
| `loop` | Loop for N Raids | `loop`, `done` | control | If `raid_index < count`: take `loop` (raid_index+1, search_attempt=0, consecutive_skips=0). Else take `done`. |
| `notify` | Notify (Discord) | `out` | outbox | Enqueue an alert in the same commit (§9.8). |

**Execution order inside a raid** (template T1 = the problem-statement example, §10):
`trigger → verify_army(ready→search_match, not_ready→train_army→search_match) → search_match → condition(yes→deploy_pattern, no→click_next→search_match) → deploy_pattern → return_home → wall_dump → loop(loop→verify_army, done→notify)`.

### 5.4 Guardrails (`shared/types.ts`)

```ts
export const Guardrails = z.object({
  zeroGemSpend: z.literal(true),                  // locked ON; UI shows a lock, never a toggle
  maxRaids: z.number().int().min(1).max(25).default(10),
  minTrophyFloor: z.number().int().min(0).max(6000).default(1800),
  maxConsecutiveSkips: z.number().int().min(1).max(50).default(15),
  maxRunMinutes: z.number().int().min(1).max(240).default(60),
  requireScreenAssertion: z.literal(true),        // locked ON
  maxTapsPerSecond: z.number().int().min(1).max(10).default(5),
});
export const GuardrailRule = z.enum([
  'ZERO_GEM_SPEND_LOCK', 'MIN_TROPHY_FLOOR', 'MAX_RAID_COUNT', 'MAX_CONSECUTIVE_SKIPS',
  'MAX_RUN_DURATION', 'PRE_ACTION_SCREEN_ASSERTION', 'NAMED_TARGET_ONLY', 'TAP_RATE_LIMIT', 'FORBIDDEN_TARGET',
]);
export const GuardrailDecision = z.object({
  rule: GuardrailRule, passed: z.boolean(), detail: z.string().max(200), at: z.number().int(),
});
```

Guardrails are copied into `workflow_runs.guardrails_snapshot` when a run is created. **At run time the worker reads only the snapshot.** No API can change the guardrails of an existing run. The validator rejects `loop.count > guardrails.maxRaids`.

### 5.5 Graph validation (`shared/graph.ts`, used by the server **and** the UI)

`validateGraph(def: unknown, guardrails: Guardrails): { ok: true; def: WorkflowDef } | { ok: false; errors: GraphError[] }`, where `GraphError = { code: GraphErrorCode; message: string; nodeId?: string; edgeId?: string }`.

| Code | Rule |
|---|---|
| `SCHEMA` | zod parse failed (message = path + zod message) |
| `NO_TRIGGER` / `MULTIPLE_TRIGGERS` | exactly one `trigger` node |
| `TRIGGER_HAS_INPUT` | no edge may target the trigger |
| `DUPLICATE_ID` | node ids and edge ids are unique |
| `UNKNOWN_HANDLE` | `sourceHandle` must be one of the kind's output handles |
| `HANDLE_FANOUT` | at most 1 edge per (source, sourceHandle) |
| `MISSING_BRANCH` | `condition` and `script_condition` need both `yes` and `no` connected; `verify_army` needs `ready` and `not_ready`; `loop` needs `loop` connected (`done` may be open = end of run) |
| `DANGLING_EDGE` | an edge's source or target node does not exist |
| `UNREACHABLE` | every node must be reachable from the trigger (BFS) |
| `INVALID_CYCLE` | In a DFS from the trigger, every back edge must be either (a) from a `loop` node's `loop` handle, or (b) from a `click_next` node's `out` handle to a `search_match` node. Any other cycle is an error. |
| `LOOP_OVER_LIMIT` | `loop.count > guardrails.maxRaids` |
| `NEXT_NOT_TO_SEARCH` | a `click_next` `out` edge must target `search_match` |
| `SELF_LOOP` | source ≠ target |

An open output handle (no edge) means "run ends here", except where `MISSING_BRANCH` requires the handle.

`nextNode(def, nodeId, handle): string | null` returns the target, or null for the end of the run. `isBackEdge(def, edgeId): boolean` lets the UI draw back edges with `LoopBackEdge`.

### 5.6 Run context (`context_json`)

```ts
export const RunContext = z.object({
  gemsAtStart: z.number().nullable(),           // set from the first HOME read of the run; gem-lock baseline
  village: z.object({ gold: z.number(), elixir: z.number(), dark: z.number(), gems: z.number(),
                      trophies: z.number(), goldStoragePct: z.number(), elixirStoragePct: z.number() }).nullable(),
  army: z.object({ percent: z.number(), spellsReady: z.boolean() }).nullable(),
  base: z.object({ gold: z.number(), elixir: z.number(), dark: z.number(),
                   collectorsFull: z.number().int().min(0).max(3), deadBase: z.boolean() }).nullable(),
  lastBattle: z.object({ gold: z.number(), elixir: z.number(), dark: z.number(),
                         trophiesDelta: z.number(), stars: z.number().int().min(0).max(3) }).nullable(),
});
```

`deadBase = collectorsFull >= 2`. The walker sets `gemsAtStart` on the first commit that has `ctx.village` and never changes it afterwards. Storage % = `round(100 * value / STORAGE_CAP)` (§6.6).

### 5.7 Observation

```ts
export const ScreenId = z.enum(['HOME','ARMY','SEARCHING','MATCH_FOUND','IN_BATTLE','BATTLE_END',
  'CONNECTION_LOST','RELOAD_POPUP','GEM_CONFIRM','UNKNOWN']);
export const Observation = z.object({
  screen: ScreenId,
  confidence: z.number().min(0).max(1),        // matched anchors / total anchors of the winning screen
  frameSha: z.string(),                        // sha256 of the PNG bytes
  dhash: z.string(),                           // 16 hex chars
  values: z.record(z.string(), z.number()),    // OCR results by RegionId (§6.4); only regions of that screen
  collectorsFull: z.number().int().nullable(), // MATCH_FOUND only
  spellsReady: z.boolean().nullable(),         // ARMY only
  trophySign: z.enum(['+','-']).nullable(),    // BATTLE_END only
  at: z.number().int(),
});
```

### 5.8 Event types (SSE `event:` names)

```
RUN_CREATED RUN_DEDUPLICATED RUN_STARTED RUN_WAITING RUN_RESUMED RUN_PAUSED RUN_CANCELLED
RUN_COMPLETED RUN_FAILED RUN_NEEDS_ATTENTION RUN_ABORTED_GUARDRAIL
LEASE_CLAIMED LEASE_RECLAIMED LEASE_FENCED RAIDS_REUSED
RAID_STARTED RAID_COMPLETED
STEP_STARTED STEP_RECOVERING STEP_REUSED STEP_COMPLETED STEP_RETRY_SCHEDULED STEP_FAILED STEP_NEEDS_ATTENTION STEP_BLOCKED
SCREEN_OBSERVED SCREEN_RECOVERY APP_RESTARTED TAP_SENT BRANCH_TAKEN SANDBOX_EVALUATED
INTENT_RECORDED INTENT_APPLIED INTENT_RECONCILED INTENT_REPLAYED_BY_GAME RECOVERY_RESEARCH
GUARDRAIL_BLOCKED GUARDRAIL_ABORTED
BREAKER_OPENED BREAKER_HALF_OPEN BREAKER_CLOSED
WORKER_STARTED WORKER_EXITED SERVER_BOOTED CHAOS_TRIGGERED RECOVERY_SUMMARY OPERATOR_RESOLVED
WEBHOOK_QUEUED WEBHOOK_DELIVERED WEBHOOK_FAILED
```

Payload shapes are in `shared/types.ts` as a zod discriminated union `EngineEvent`. Minimum fields are `{ id, type, runId|null, raidIndex|null, nodeId|null, workerPid|null, serverPid|null, epoch|null, at, payload }`. Payloads that the UI renders:

- `RAIDS_REUSED { completedRaids: number[], resumingRaid: number }`
- `SCREEN_RECOVERY { from: ScreenId, action: 'TAP_RELOAD'|'TAP_CANCEL_GEM'|'TAP_CLOSE'|'TAP_END_SCOUT'|'TAP_RETURN_HOME'|'WAIT'|'RESTART_APP', reason: string }`
- `INTENT_RECONCILED { intentKey, verdict: 'APPLIED'|'NOT_APPLIED'|'AMBIGUOUS', source: 'LEDGER'|'SCREEN', screen: ScreenId }`
- `GUARDRAIL_BLOCKED { rule: GuardrailRule, detail }`
- `BREAKER_OPENED { failures: number, lastError: string }`
- `RECOVERY_SUMMARY` (§9.7)
- `TAP_SENT { target: ButtonId|'FIELD', points: number, intentKey: string|null, accepted: boolean, applied: boolean, replayed: boolean }` (emitted by the ActionExecutor after every adapter tap call that got an HTTP answer)
- `SCREEN_OBSERVED { screen, confidence, frameSha }`. Emit it only when the screen differs from the previous observation, or once per step, so the log stays readable.

---

## 6. Game testbed contract (`shared/game-contract.ts` by Track 1 from this section; the game by Track 2)

The game testbed is a fake Clash of Clans that runs entirely on the laptop. It has two jobs:

1. **Be the external world.** It owns its own state in `data/mock.db` and enforces the intent ledger, so a duplicated battle or gem spend would be visible.
2. **Look like a screen.** It serves PNG frames and accepts taps at pixel coordinates, the same shape as `adb exec-out screencap -p` and `adb shell input tap x y`.

Every coordinate below is in a **960×540** frame, with the origin at the top-left. A rect is `(x, y, w, h)`. A point is `(x, y)`.

### 6.1 Reserved palette (exact sRGB hex)

| Name | Hex | Name | Hex |
|---|---|---|---|
| INK | `#1B1B1B` | SKY | `#CFE3F2` |
| ORANGE | `#E8A33D` | WHITE | `#FFFFFF` |
| BLUE | `#4A7BD0` | GRASS | `#5C8A3A` |
| BROWN | `#8B5A2B` | NIGHT | `#2B2440` |
| CREAM | `#F1E7D0` | TEAL | `#2FB5A8` |
| GREEN | `#3DA35D` | PURPLE | `#B03AD0` |
| RED | `#D9453B` | GREY | `#6E6E6E` |

**Renderer rules:**

- Every anchor point (§6.2) MUST be the centre of a solid area of at least 12×12 px in the stated colour.
- Decorative art MUST NOT cover any anchor point, OCR region (§6.4) or button rect (§6.5).
- Art may use any colours, but a non-popup screen MUST NOT accidentally satisfy another screen's anchors. Test M-R2 (§13.2) enforces this.

### 6.2 Screens and anchors (classifier input)

The classifier samples the mean RGB of a **5×5 patch** centred on each anchor point. An anchor **passes** if every channel is within **±24** of the expected colour. A screen **matches** if *all* its anchors pass.

Evaluation order:

1. The popups `CONNECTION_LOST`, `RELOAD_POPUP` and `GEM_CONFIRM`, because they are drawn over another screen.
2. Then `HOME`, `ARMY`, `SEARCHING`, `MATCH_FOUND`, `IN_BATTLE`, `BATTLE_END`.
3. If nothing matches, the result is `UNKNOWN`.

`confidence` = the fraction of anchors that passed for the best-matching screen. It is 1.0 for a match.

| Screen | Anchors (point → colour) | Visual description (for the renderer) |
|---|---|---|
| HOME | (80,480) ORANGE · (240,480) BLUE · (880,480) BROWN · (950,24) INK | Village on green ground. Top HUD bar (0,0,960,48) INK. Buttons ATTACK, ARMY, WALL at the bottom (§6.5). |
| ARMY | (480,100) CREAM · (740,430) GREEN · (855,85) RED | Cream panel (80,60,800,420) over a dimmed village. TRAIN button, red CLOSE square. Army-% plate (110,105,100,40) INK. Spells indicator (300,105,40,40). |
| SEARCHING | (60,60) SKY · (480,270) WHITE | Full SKY background, white cloud rect (380,240,200,60), the text "Searching…" below y=320. |
| MATCH_FOUND | (30,70) INK · (870,415) ORANGE · (700,150) GRASS · (90,490) RED | GRASS field (300,100,480,400) with enemy base art (art stays ≥12 px from (700,150)). Loot panel (20,60,260,170) INK. Collectors panel (20,240,260,60) INK. NEXT button, END button. **The point (480,22) MUST NOT be INK.** |
| IN_BATTLE | (90,490) RED · (700,150) GRASS · (480,22) INK | Whole background GRASS. Timer bar (380,10,200,24) INK. SURRENDER button (20,460,140,60) RED. Troop dots at the deployed points. **No ORANGE at (870,415), no INK at (30,70).** |
| BATTLE_END | (40,40) NIGHT · (480,470) GREEN | Full NIGHT background. Result numbers (§6.4). RETURN HOME button. |
| CONNECTION_LOST | (480,190) RED · (480,325) GREEN · (300,250) WHITE | Modal (280,170,400,200) WHITE with title bar (280,170,400,40) RED ("Connection Lost"). RELOAD button (400,300,160,50) GREEN. |
| RELOAD_POPUP | (480,190) BLUE · (480,325) GREEN · (300,250) WHITE | Same modal, title bar BLUE ("Out of sync, reload"). RELOAD button. |
| GEM_CONFIRM | (480,190) TEAL · (380,325) GREEN · (580,325) RED · (480,325) WHITE · (300,250) WHITE | Same modal, title bar TEAL ("Finish now for 25 gems?"). CONFIRM (300,300,160,50) GREEN, CANCEL (500,300,160,50) RED. |

### 6.3 Indicators (single-point samples, same 5×5 / ±24 rule)

| Indicator | Screen | Point | Meaning |
|---|---|---|---|
| `collector1..3` | MATCH_FOUND | (60,270), (140,270), (220,270) | PURPLE = full, GREY = empty. Squares are 50×50 at x = 35, 115, 195 and y = 245. |
| `spells` | ARMY | (320,125) | GREEN = spells ready, GREY = not ready |
| `trophySign` | BATTLE_END | (400,365) | GREEN = trophies gained (+), RED = trophies lost (−). Square (390,355,20,20). |

### 6.4 Digit font and OCR regions

**Font:** 3 columns × 5 rows, each cell 6×6 px. A glyph is 18×30 px and the advance is **24 px** (6 px gap). Digits are WHITE on a dark ground (INK or NIGHT). Numbers are left-aligned with no separators and no leading zeros. Zero is drawn as `0`.

Bitmaps, rows top to bottom (1 = WHITE cell):

| Digit | Rows | Digit | Rows |
|---|---|---|---|
| 0 | `111 101 101 101 111` | 5 | `111 100 111 001 111` |
| 1 | `010 110 010 010 111` | 6 | `111 100 111 101 111` |
| 2 | `111 001 111 100 111` | 7 | `111 001 001 001 001` |
| 3 | `111 001 111 001 111` | 8 | `111 101 111 101 111` |
| 4 | `101 101 111 001 001` | 9 | `111 101 111 001 111` |

The renderer draws each `1` cell as a `<rect>` with integer coordinates and size 6×6. Tested 4 Dec 2026: rendering with resvg and sampling the cell centres read the number back exactly.

**OCR algorithm (Track 1, `server/src/vision/ocr.ts`):**

```
For digit slot i = 0 … maxDigits-1:
  gx = x + 24·i
  for each cell (c in 0..2, r in 0..4): sample pixel (gx + 3 + 6c, y + 3 + 6r)
      cell is ON when R,G,B are all ≥ 200
  if all 15 cells are OFF: stop
  match the 15-bit pattern exactly against the 10 glyphs; no match → { ok: false }
Zero digits read → { ok: false }. Otherwise parse the digits as an integer.
```

| RegionId | Screen | x | y | maxDigits |
|---|---|---|---|---|
| `home.gold` | HOME | 20 | 9 | 7 |
| `home.elixir` | HOME | 220 | 9 | 7 |
| `home.dark` | HOME | 420 | 9 | 6 |
| `home.gems` | HOME | 620 | 9 | 5 |
| `home.trophies` | HOME | 780 | 9 | 4 |
| `army.percent` | ARMY | 120 | 110 | 3 |
| `match.gold` | MATCH_FOUND | 40 | 75 | 7 |
| `match.elixir` | MATCH_FOUND | 40 | 125 | 7 |
| `match.dark` | MATCH_FOUND | 40 | 175 | 6 |
| `end.stars` | BATTLE_END | 420 | 140 | 1 |
| `end.gold` | BATTLE_END | 420 | 200 | 7 |
| `end.elixir` | BATTLE_END | 420 | 250 | 7 |
| `end.dark` | BATTLE_END | 420 | 300 | 6 |
| `end.trophies` | BATTLE_END | 420 | 350 | 2 |

The OCR regions on HOME sit on the INK HUD bar. `army.percent` sits on its INK plate. The MATCH_FOUND regions sit on the INK loot panel. The BATTLE_END regions sit on NIGHT.

### 6.5 Buttons (tap targets) and the deploy field

The engine taps the **centre** of a button rect. The game hit-tests taps against the rects of the **current** screen only. If a popup is shown, only the popup's buttons are live.

| ButtonId | Screen | Rect | Engine policy |
|---|---|---|---|
| `HOME_ATTACK` | HOME | (20,450,120,60) | NAVIGATE |
| `HOME_ARMY` | HOME | (180,450,120,60) | NAVIGATE |
| `HOME_WALL` | HOME | (820,450,120,60) | IRREVERSIBLE (WALL_UPGRADE) |
| `ARMY_TRAIN` | ARMY | (640,400,200,60) | IRREVERSIBLE (TRAIN) |
| `ARMY_CLOSE` | ARMY | (840,70,30,30) | NAVIGATE |
| `MATCH_NEXT` | MATCH_FOUND | (800,380,140,70) | NAVIGATE |
| `MATCH_END` | MATCH_FOUND | (20,460,140,60) | NAVIGATE (leave the scout, back to HOME, no cost) |
| `BATTLE_SURRENDER` | IN_BATTLE | (20,460,140,60) | **FORBIDDEN**: the engine never taps it |
| `END_RETURN_HOME` | BATTLE_END | (390,440,180,60) | NAVIGATE |
| `POPUP_RELOAD` | CONNECTION_LOST, RELOAD_POPUP | (400,300,160,50) | NAVIGATE |
| `GEM_CONFIRM` | GEM_CONFIRM | (300,300,160,50) | **FORBIDDEN** (zero-gem lock) |
| `GEM_CANCEL` | GEM_CONFIRM | (500,300,160,50) | NAVIGATE |
| `FIELD` | MATCH_FOUND | (300,100,480,400) | IRREVERSIBLE (BATTLE_START), deploy points only |

**Deploy mapping:** `x = 300 + round(u·479)`, `y = 100 + round(v·399)`. In the 12×12 pattern editor, cell (col,row) maps to `u = (col+0.5)/12` and `v = (row+0.5)/12`.

### 6.6 Game constants

```ts
export const FRAME_W = 960, FRAME_H = 540;
export const WALL_COST = 500_000;          // gold per wall upgrade
export const SEARCH_COST = 1_000;          // gold per HOME_ATTACK and per MATCH_NEXT
export const TRAIN_COST = 150_000;         // elixir per TRAIN
export const STORAGE_CAP = 8_000_000;      // gold and elixir caps
export const DARK_CAP = 200_000;
export const GEM_FINISH_COST = 25;
export const INITIAL_VILLAGE = { gold: 1_200_000, elixir: 1_100_000, dark: 20_000, gems: 500,
                                 trophies: 2150, armyPercent: 100, spellsReady: true };
export const PACE = {
  fast:   { searchMs: 400,  battleMs: 1500, trainMs: 1200, reloadMs: 500 },
  normal: { searchMs: 1500, battleMs: 6000, trainMs: 8000, reloadMs: 2000 },
};
export const DEFAULT_SEED = 42;
```

### 6.7 Game rules (Track 2 implements `mock/src/rules.ts`; deterministic)

State lives in `data/mock.db` (WAL, `synchronous=FULL`). Every HTTP request first runs `tick(now)`, which advances timers (search, battle, training, freeze expiry, network-down expiry), and then handles the request. A 100 ms `setInterval` also calls `tick`. All timers are stored as absolute timestamps, so a restarted game resumes them correctly.

**PRNG:** mulberry32. Base *k* uses seed `seed * 1000 + k`, where `base_index` is persisted and incremented for every new base.

**Base generation** (normal):

- `gold = 250_000 + floor(r()·550_000)`; `elixir` is computed the same way.
- `dark = floor(r()·8000)`.
- `collectorsFull`: r < 0.15 → 0, < 0.40 → 1, < 0.75 → 2, else 3.

Under `LOW_LOOT_STREAK` (n remaining): `gold, elixir = 50_000 + floor(r()·90_000)`, `collectorsFull = 0`, and n decrements.

**Taps** (a tap is *accepted* if it hits a live target; *applied* if it caused an irreversible effect):

| Screen + target | Effect |
|---|---|
| HOME_ATTACK | If `armyPercent == 100` and `gold ≥ SEARCH_COST`: gold −= 1000, screen = SEARCHING until `searchMs`, then MATCH_FOUND with a new base. Otherwise accepted, no effect. |
| HOME_ARMY / ARMY_CLOSE | Open or close ARMY. |
| HOME_WALL | If `gold ≥ WALL_COST`: gold −= WALL_COST, wall upgrade recorded (**applied**, action WALL_UPGRADE). |
| ARMY_TRAIN | If `armyPercent < 100`: elixir −= TRAIN_COST, `train_done_at = now + trainMs` (**applied**, action TRAIN). If `GEM_POPUP_TRAP` is armed, also show the GEM_CONFIRM overlay and disarm the trap. If the army is already 100: accepted, no effect. |
| GEM_CONFIRM | gems −= 25, training finishes now, row in `gem_spend` (this must never happen in our runs). |
| GEM_CANCEL | Close the overlay; training continues. |
| MATCH_NEXT | gold −= 1000 → SEARCHING → MATCH_FOUND with a new base. |
| MATCH_END | → HOME. The base is discarded. |
| FIELD taps (`POST /input/taps`) on MATCH_FOUND | Battle starts (**applied**, action BATTLE_START). armyPercent = 0, spellsReady = false, screen = IN_BATTLE until `battleMs`. If `BATTLE_DISCONNECT` is armed, show the CONNECTION_LOST overlay now and disarm it (the battle still resolves on the server). |
| END_RETURN_HOME | → HOME |
| POPUP_RELOAD | Clear the overlay after `reloadMs` and go to HOME. A running battle keeps resolving. If the screen was MATCH_FOUND, the base is lost. |

**Battle resolution** happens at `battle_end_at`, even if no one is looking:

- `p` = number of deploy points; `rb` = the PRNG of the base.
- `destruction = min(100, 40 + 4p + floor(rb()·20))`.
- `stars = destruction == 100 ? 3 : destruction ≥ 75 ? 2 : destruction ≥ 50 ? 1 : 0`.
- `loot[x] = floor(base[x] · destruction/100 · 0.9)`, capped by the storages.
- `trophiesDelta = stars ≥ 1 ? 8 + 4·stars : −10`.
- Apply the loot and trophies to the village, store the result in `battles.result_json` **and** in the ledger entry of the battle's intent key, then set screen = BATTLE_END. If an overlay is up (disconnect), keep the overlay; after RELOAD the screen goes to HOME, and the loot is already applied.

**Training:** while `now < train_done_at`, `armyPercent = floor(100 · elapsed/trainMs)`; at the end it is 100 and `spellsReady = true`.

**Idempotency ledger:**

- A tap request with an `Idempotency-Key` header whose key already exists in `intent_ledger`: do **nothing** to the game, increment `replay_hits`, and answer `{ accepted: true, applied: false, replayed: true, action, target, result }`.
- A new key that **applied** an effect: insert `(key, action, result_json, applied_at)` in the same transaction as the effect.
- A key on a tap that applied nothing (missed, popup up, army not ready): do **not** insert, so the engine can retry the same key later.

**Restart behaviour:** if the game process starts with `screen ≠ HOME` and no overlay, it shows the `RELOAD_POPUP` overlay. A real client that restarts mid-session behaves like this.

### 6.8 Game HTTP API (port 4010; Track 2 implements, Track 1 consumes)

**Worker-facing endpoints.** These are the only endpoints the engine's worker may call.

| Method & path | Request | Response | Notes |
|---|---|---|---|
| `GET /health` | — | `200 {ok:true, pid}` · `503 {ok:false, error:'NETWORK_DOWN'}` | No game state in the body. |
| `GET /screen.png` | — | `200 image/png` (960×540) · `503` | Cache the PNG per state `version`; re-render only on change. During EMULATOR_FREEZE, return the **same bytes** as the last frame. |
| `POST /input/tap` | `{x:int, y:int}` + optional `Idempotency-Key` | `200 TapResponse` · `503` | During a freeze: `200 {accepted:false, applied:false, replayed:false, action:null, target:null}` and no effect. |
| `POST /input/taps` | `{points:[{x,y}] (1..40)}` + `Idempotency-Key` (required) | `200 TapResponse` · `400` · `503` | Atomic: all points are one action. Only valid on MATCH_FOUND (deploy). |
| `GET /ledger/:key` | — | `200 {found:false}` · `200 {found:true, entry:{key, action, appliedAt, result}}` · `503` | `result` of a BATTLE_START is `null` until the battle resolves. |
| `POST /device/restart-app` | — | `200 {ok:true}` | The "emulator app restart" (the ADB equivalent is `am force-stop` + relaunch); not an admin endpoint: clears the freeze and overlays; screen → HOME after `reloadMs`. Works even during NETWORK_DOWN (ADB is local). |

`TapResponse = { accepted: boolean, applied: boolean, replayed: boolean, action: 'BATTLE_START'|'TRAIN'|'WALL_UPGRADE'|'NAVIGATE'|null, target: ButtonId|'FIELD'|null, result?: unknown }`

**Admin endpoints.** Used by the API proxy, tests and `verify`. The worker MUST NOT call them; test A-T-ISO enforces this.

| Method & path | Body | Response |
|---|---|---|
| `GET /admin/evidence` | — | `Evidence` (below) |
| `GET /admin/chaos` | — | `{ networkDownUntil, frozenUntil, lowLootRemaining, gemTrapArmed, battleDisconnectArmed }` |
| `POST /admin/chaos` | `{ fault: 'NETWORK_DOWN'\|'CONNECTION_LOST'\|'RELOAD_POPUP'\|'EMULATOR_FREEZE'\|'LOW_LOOT_STREAK'\|'GEM_POPUP_TRAP'\|'BATTLE_DISCONNECT'\|'CLEAR_ALL', durationMs?: number, count?: number }` | `200` current chaos state |
| `POST /admin/reset` | `{ seed?: number }` | `200 {ok:true}`: wipes `mock.db` and seeds INITIAL_VILLAGE |

Fault semantics:

- `NETWORK_DOWN`: default `durationMs` 8000, max 60000. Worker endpoints return 503 until `networkDownUntil`. On expiry the game sets the CONNECTION_LOST overlay (the reconnect experience).
- `EMULATOR_FREEZE`: default `durationMs` 20000. Frames stay static and taps are ignored until `/device/restart-app` or expiry.
- `LOW_LOOT_STREAK`: default `count` 20.

```ts
Evidence = {
  village: { gold, elixir, dark, gems, trophies, armyPercent, spellsReady },
  totals: { battles, trains, wallUpgrades, gemsSpent, tapsAccepted, tapsIgnored,
            tapsRejectedWhileDown, duplicateIntentsBlocked /* Σ replay_hits */ },
  battles: Array<{ intentKey, startedAt, endedAt|null, result|null }>,   // newest 50
  trains: Array<{ intentKey, at }>,                                        // newest 50
  wallUpgrades: Array<{ intentKey, at }>,                                  // newest 50
  recentTaps: Array<{ at, x, y, target, accepted, applied, replayed, key|null }>, // newest 30
}
```

`mock.db` tables (Track 2 designs the exact columns, but these must exist): `game` (one row), `village` (one row), `intent_ledger(key PK, action, result_json, applied_at, replay_hits)`, `battles(intent_key UNIQUE, …)`, `trains(intent_key UNIQUE, …)`, `wall_upgrades(intent_key UNIQUE, …)`, `gem_spend`, `taps_log`.

---

## 7. Engine design (Track 1 builds; Track 2 reads to understand the UI)

### 7.1 Worker loop (kept from Round 1, extended)

```
worker boot:
  register in workers; emit WORKER_STARTED
  if process.send exists (spawned with IPC):
      process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'))   // server died → die too
  every HEARTBEAT_MS: if env PARENT_PID is set and process.kill(PARENT_PID, 0) throws → process.kill(process.pid,'SIGKILL')
      // fallback in case IPC disconnect is unreliable on a platform; A-11 verifies both on the Windows demo laptop
  load the QuickJS WASM bytes once (not the module; §7.8)
loop forever:
  claim = claimRun(db, worker, now, LEASE_TTL_MS)
      // oldest claimable run first (ORDER BY created_at), status IN (PENDING, RUNNING, WAITING),
      // next_wake_at <= now, lease free or expired; lease_epoch+1 in the same tx; LEASE_CLAIMED / LEASE_RECLAIMED
  if claim: await processClaimedRun(claim)   // §7.2
  else sleep POLL_MS
```

The heartbeat (every `HEARTBEAT_MS` = 1200) extends the lease. A heartbeat that finds a newer epoch **fences** the run: it aborts all in-flight adapter calls through an AbortController and stops without writing anything. This is the Round-1 code, kept as it is.

Status rules:

- `PAUSED`, `CANCELLED` and the terminal states are never claimed.
- `WAITING` with `wait_reason = DELAY` is claimable when `next_wake_at <= now`.
- `WAITING` with `wait_reason = NETWORK` keeps the lease while the worker probes (§7.7). After a crash it is claimable immediately.

### 7.2 Graph walker (`server/src/engine/walker.ts`)

```ts
async function processClaimedRun(claim) {
  const run = repo.getRun(claim.runId);
  const def = JSON.parse(run.definition_snapshot), g = JSON.parse(run.guardrails_snapshot);
  if (claim.reclaimed) {
    const done = repo.completedRaids(run.id);      // raid_iterations COMPLETED, ascending
    if (done.length) repo.event('RAIDS_REUSED', { completedRaids: done, resumingRaid: run.raid_index });
    recoveryTracker.begin(run.id);                  // collects facts for RECOVERY_SUMMARY (§9.7)
  }
  repo.markRunning(claim);                          // status RUNNING, wait_reason NULL, started_at if null
  let cur = { nodeId: run.cursor_node_id, raid: run.raid_index, search: run.search_attempt,
              skips: run.consecutive_skips, ctx: JSON.parse(run.context_json) };
  while (cur.nodeId) {
    if (fenced()) return 'FENCED';
    if (repo.pauseRequested(run.id)) { repo.pauseRun(claim); return 'PAUSED'; }
    if (Date.now() > run.deadline_at) { abortGuardrail('MAX_RUN_DURATION'); return; }
    if (cur.raid > g.maxRaids) { abortGuardrail('MAX_RAID_COUNT'); return; }   // belt and braces

    const node = def.nodes.find(n => n.id === cur.nodeId)!;
    const existing = repo.getStep(run.id, cur.raid, cur.search, node.id);
    if (existing?.status === 'COMPLETED') {          // checkpoint memoization
      repo.markStepReused(claim, existing.id);       // reused_count+1, STEP_REUSED
      cur = repo.cursorAfter(existing, def, cur);    // reuse stored branch_taken + context patch
      continue;
    }
    const step = repo.startStep(claim, { run, node, cur, recovering: !!existing });
    try {
      const r = await NODE_HANDLERS[node.config.kind](execCtx(claim, run, node, step, cur, g));
      const next = resolveNext(def, node, r.branch, cur, r);   // §7.3
      repo.commitStep(claim, step, r, next);                    // ONE transaction (§5.1)
      cur = next;
    } catch (e) {
      const outcome = handleStepError(claim, step, e);          // §7.11
      if (outcome !== 'CONTINUE_RESEARCH') return outcome;
      cur = { ...cur, nodeId: researchNodeId(def), search: cur.search + 1 };   // §7.5 NOT_APPLIED + base lost
      repo.moveCursor(claim, cur, 'RECOVERY_RESEARCH');
    }
  }
  repo.completeRun(claim);   // RUN_COMPLETED + alert in the same tx
}
```

`NodeResult = { branch: string; output: unknown; ctxPatch?: Partial<RunContext>; obsBefore?: Observation; obsAfter?: Observation; framesBefore?: string; frameAfter?: string; sandbox?: SandboxResult; guardrails: GuardrailDecision[]; reconcile?: ReconcileRecord[]; raidDelta?: RaidDelta; wait?: { untilMs: number; reason: 'DELAY' } }`

`startStep` on an existing row increments `attempt` and **keeps** `output_json` (the delay handler reads `wakeAt` from it) and the existing intents.

If a handler returns `wait`, the commit writes the step as RUNNING (not COMPLETED), sets the run to `WAITING` with `next_wake_at`, and releases the lease (§7.9 delay).

### 7.3 Cursor rules (`resolveNext`)

1. `target = nextNode(def, node.id, branch)`. If null, the run ends.
2. `node.kind == 'click_next'`: target is the `search_match` node; `search + 1`; skips are already incremented by the handler.
3. `node.kind == 'loop'` and `branch == 'loop'`: `raid + 1`, `search = 0`, `skips = 0`. The raid that just finished becomes `raid_iterations.status = COMPLETED` (same tx) and `RAID_COMPLETED` is emitted with an alert.
4. `node.kind == 'loop'` and `branch == 'done'`: the current raid is marked COMPLETED and the cursor goes to the `done` target, or null.
5. Entering a node whose `raid_iterations` row for `raid` does not exist creates it as `IN_PROGRESS` with `RAID_STARTED`.
6. `ctx` = `ctx` merged with `ctxPatch`. `raidDelta` (loot, trophies, stars, walls, skips, searches) is **added** to the current raid row in the same tx.

### 7.4 ActionExecutor: the only path to the game (`server/src/engine/executor.ts`)

Node handlers **never** call the adapter directly. They call:

```ts
interface Exec {
  observe(): Promise<Observation>;                                // OBSERVE: capture → classify → OCR; stores the frame
  ensure(expected: ScreenId[], opts?: { timeoutMs?: number }): Promise<Observation>;  // FSM recovery (§7.6)
  navigate(button: ButtonId, expectAfter: ScreenId[]): Promise<Observation>;          // NAVIGATE
  irreversible(a: { action: 'BATTLE_START'|'TRAIN'|'WALL_UPGRADE'; button?: ButtonId;
                    points?: {x:number;y:number}[]; requiredScreen: ScreenId; expectAfter: ScreenId[];
                    n?: number }): Promise<IntentOutcome>;        // §7.5
  waitFor(pred: (o: Observation) => boolean, timeoutMs: number): Promise<Observation>;
  guard(rule: GuardrailRule, passed: boolean, detail: string): void;   // records the decision, throws GuardrailViolation if !passed
}
```

**Gate checks on every tap.** Each check is recorded as a `GuardrailDecision` in `guardrail_json`.

| Rule | Check | On violation |
|---|---|---|
| `PRE_ACTION_SCREEN_ASSERTION` | A fresh observation (< 1 s old) shows the button's screen, or `requiredScreen` | No tap. Run the FSM `ensure()` once, re-observe; if it still doesn't match, error class `GAME_STATE` (retry) |
| `NAMED_TARGET_ONLY` | The tap point equals the centre of a `ButtonId` on the current screen, or lies inside `FIELD` for `BATTLE_START` | Throw `GuardrailViolation` → step `BLOCKED`, run `ABORTED_GUARDRAIL` (a bug, never expected) |
| `FORBIDDEN_TARGET` | The target is not `GEM_CONFIRM` or `BATTLE_SURRENDER` | Same as above |
| `ZERO_GEM_SPEND_LOCK` | The screen is not `GEM_CONFIRM` unless the action is `GEM_CANCEL`; the last read `village.gems` is not below `ctx.gemsAtStart` | Blocked; the FSM taps `GEM_CANCEL`; `GUARDRAIL_BLOCKED` event + alert |
| `TAP_RATE_LIMIT` | ≤ `maxTapsPerSecond` taps in the last 1000 ms (a deploy batch counts as 1) | Sleep until allowed (not an error) |
| `MIN_TROPHY_FLOOR` | Before `search_match` and `deploy_pattern`: `ctx.village.trophies ≥ g.minTrophyFloor` (read HOME first if `ctx.village` is null) | Run `ABORTED_GUARDRAIL`, alert |
| `MAX_CONSECUTIVE_SKIPS` | Before `click_next`: `skips < g.maxConsecutiveSkips` | Tap `MATCH_END` (back HOME), run `ABORTED_GUARDRAIL`, alert |
| `MAX_RAID_COUNT` | Walker + validator: `raid ≤ g.maxRaids` | `ABORTED_GUARDRAIL` |
| `MAX_RUN_DURATION` | Walker: `now ≤ deadline_at` | `ABORTED_GUARDRAIL` |

The sandbox has **no reference** to `Exec`. A script can only return a verdict.

### 7.5 Intent protocol (irreversible actions) and reconciliation

```
irreversible(a):
  key = `${step.step_key}/a${a.n ?? 0}`
  row = repo.getIntent(key)
  if row?.status == 'APPLIED'   → return { verdict:'APPLIED', result: row.result, source: row.verdict_source }  (no tap)
  if row?.status == 'INTENT'    → return reconcile(row, a)                     // we crashed after recording
  if row?.status == 'AMBIGUOUS' → throw Uncertain                              // needs a human
  obs = ensure([a.requiredScreen]);  gate checks (§7.4)
  repo.recordIntent(claim, { key, action, target, points })                    // tx: INTENT + INTENT_RECORDED
  chaos.maybe('BEFORE_ACTION', …)
  resp = adapter.tap / tapSequence(points, { intentKey: key })
  chaos.maybe('AFTER_ACTION_BEFORE_CHECKPOINT', raid, nodeKind)   // the worst window: effect sent, intent still INTENT
  if resp.replayed → event INTENT_REPLAYED_BY_GAME and mark row.replayed=1
  post = waitFor(o => a.expectAfter.includes(o.screen) || isPopup(o.screen), timeout)
  if resp.applied || resp.replayed → repo.resolveIntent(key, 'APPLIED', 'RESPONSE', resp.result)
  else                             → reconcile(row, a)   // accepted:false (popup or freeze) → decide from evidence
```

`AFTER_ACTION_BEFORE_CHECKPOINT` fires inside `irreversible()` right after the tap request returns and **before** `resolveIntent`. The game has applied the effect, but the engine row is still `INTENT`. This is the hardest crash window, and the next worker must solve it through `reconcile()`.

```
reconcile(row, a):                 // the screen + ledger decide; never tap blind
  obs = observe()  (if the screen is a popup, run the FSM first, then observe again)
  led = adapter.lookupIntent(row.intent_key)     // mock: GET /ledger/:key ; ADB: {supported:false}
```

| `led` | Live screen | Verdict | What happens |
|---|---|---|---|
| found | any | **APPLIED** (source LEDGER) | Use `led.entry.result`. BATTLE_START with a null result means the battle is running: `waitFor(BATTLE_END or HOME)`, then poll the ledger until there is a result. No tap. |
| not found | `requiredScreen` still showing (e.g. MATCH_FOUND for deploy) | **NOT_APPLIED** | Re-send with the **same key**, once. The game dedupes if our view was wrong. |
| not found | HOME, and the action is BATTLE_START | **NOT_APPLIED + base lost** | No troops were spent. Throw `ResearchNeeded` → the walker jumps back to `search_match` with `search+1` and emits `RECOVERY_RESEARCH`. |
| not found | HOME, and the action is TRAIN | **NOT_APPLIED** | Re-run the step from the top (open ARMY, then tap with the same key). |
| unsupported (ADB) | IN_BATTLE / BATTLE_END for BATTLE_START; army % rising for TRAIN; gold dropped by `WALL_COST` for WALL_UPGRADE | **APPLIED** (source SCREEN) | Continue. |
| anything else | — | **AMBIGUOUS** | Step `NEEDS_ATTENTION`, run `NEEDS_ATTENTION`, alert. The operator chooses **Mark applied** or **Retry with same key** (§8). |

Every reconcile appends a `ReconcileRecord { intentKey, verdict, source, screen, at }` to `reconcile_json` and an `INTENT_RECONCILED` event.

### 7.6 Screen FSM: `ensure(expected)` (`server/src/engine/fsm.ts`)

Run at most **8 iterations**:

```
obs = observe()
if obs.screen ∈ expected → return obs
switch obs.screen:
  CONNECTION_LOST | RELOAD_POPUP → navigate(POPUP_RELOAD); wait reloadMs+300; event SCREEN_RECOVERY{action:'TAP_RELOAD'}
  GEM_CONFIRM                    → navigate(GEM_CANCEL); GUARDRAIL_BLOCKED{rule:'ZERO_GEM_SPEND_LOCK'}; SCREEN_RECOVERY{TAP_CANCEL_GEM}
  SEARCHING | IN_BATTLE          → wait 300 ms (transient; never tap)
  ARMY        (expected excludes ARMY)        → navigate(ARMY_CLOSE)
  BATTLE_END  (expected excludes BATTLE_END)  → read the result into ctx if missing, then navigate(END_RETURN_HOME)
  MATCH_FOUND (expected is HOME/ARMY only)    → navigate(MATCH_END)
  HOME        (expected is ARMY)              → navigate(HOME_ARMY)
  HOME        (expected is MATCH_FOUND)       → return obs   // the caller (search_match) decides to tap ATTACK
  UNKNOWN     → recapture up to 3× at 300 ms; still UNKNOWN → restartApp() (APP_RESTARTED)
freeze check: if the last 3 observations have the same dhash over ≥ 1.5 s while a change was expected,
              call adapter.restartApp() and emit APP_RESTARTED {reason:'FROZEN'}
after 8 iterations → throw GameStateError (class GAME_STATE)
```

### 7.7 Network handling and the circuit breaker (`server/src/engine/breaker.ts`)

- Adapter errors are classified as follows. `ECONNREFUSED`, `ECONNRESET`, fetch failure, timeout (`HTTP_TIMEOUT_MS` = 2000) and HTTP 503 are `TRANSIENT_NETWORK`. Other 4xx/5xx are `PERMANENT`.
- **Closed:** count consecutive TRANSIENT_NETWORK failures. At 3, go to **Open**: emit `BREAKER_OPENED`, set the run to `WAITING` with `wait_reason = NETWORK` (the worker keeps the lease and the heartbeat), and emit `RUN_WAITING`.
- **Open:** probe `GET /health` with full-jitter backoff (`delay = random(0, min(5000, 500·2^k))`). **No captures and no taps.** The step's `attempt` is **not** incremented (the retry budget is frozen).
- When a probe succeeds, go to **Half-open** (`BREAKER_HALF_OPEN`): one `observe()`. Success → **Closed** (`BREAKER_CLOSED`, run `RUNNING`, `RUN_RESUMED`). The step then resumes, starting with `ensure()`, which handles the CONNECTION_LOST popup the game shows on reconnect.
- The breaker state is held in worker memory and published through events. The UI derives the chip from the latest `BREAKER_*` event.

### 7.8 Sandbox (`server/src/sandbox/quickjs.ts`)

**Libraries:** `quickjs-emscripten-core@0.32.0` and `@jitl/quickjs-wasmfile-release-sync@0.32.0`.

Measured limits on 4 Dec 2026 (Node 22, Linux):

- interrupt deadline 200 ms → `InternalError: interrupted` at 201 ms;
- `setMemoryLimit(16 MiB)` → `out of memory` for string and array bombs;
- `setMaxStackSize(256 KiB)` → guest `stack overflow`;
- **`setMaxStackSize(512 KiB)` → host `RangeError` + runtime abort (unsafe; do not use)**.

```ts
import { newQuickJSWASMModuleFromVariant, newVariant, shouldInterruptAfterDeadline } from 'quickjs-emscripten-core';
import releaseSync from '@jitl/quickjs-wasmfile-release-sync';

export async function runScript(code: string, input: ScriptInput, timeoutMs = 200): Promise<SandboxResult> {
  // fresh WASM instance per evaluation, with a hard memory ceiling (1024 pages = 64 MiB)
  const variant = newVariant(releaseSync, { wasmMemory: new WebAssembly.Memory({ initial: 256, maximum: 1024 }) });
  const QJS = await newQuickJSWASMModuleFromVariant(variant);       // measured 5–40 ms
  const rt = QJS.newRuntime();
  rt.setMemoryLimit(16 * 1024 * 1024);
  rt.setMaxStackSize(256 * 1024);
  rt.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + timeoutMs));
  const ctx = rt.newContext();
  try { /* eval PRELUDE + user code, dump the result, validate */ }
  catch (e) { /* host-side throw → error.class = 'SANDBOX_CRASH' */ }
  finally { try { ctx.dispose(); rt.dispose(); } catch { /* the module is discarded anyway */ } }
}
```

**Guest program.** No host functions are injected at all. The guest is built as a string:

```js
"use strict";
const input = Object.freeze(JSON.parse(<JSON.stringify(input) as a JS string literal>));
const __logs = [];
const console = { log: (...a) => { if (__logs.length < 20) __logs.push(a.map(String).join(' ').slice(0, 200)); } };
Date.now = () => input.now;                       // deterministic replay
Math.random = (() => { let s = input.seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();
const __user = (function (input, console) { <USER CODE> });
const __r = __user(input, console);
JSON.stringify({ result: __r, logs: __logs });
```

The user writes a **function body** that `return`s `{ verdict: 'yes'|'no', reason: string }`.

- `ScriptInput = { base, village, army, raidIndex, searchAttempt, now, seed }`, where `now` is the step's `started_at` and `seed = hash(stepKey)`.
- The output string must be ≤ 4096 chars (else `OUTPUT_TOO_LARGE`) and parse with zod to `{ verdict: enum, reason: string.max(200) }` (else `BAD_RETURN`).
- `SandboxResult = { ok, verdict: 'yes'|'no', reason, logs: string[], durationMs, error?: { class: 'TIMEOUT'|'OOM'|'STACK'|'THROWN'|'BAD_RETURN'|'OUTPUT_TOO_LARGE'|'SANDBOX_CRASH', message } }`.
- **Fail-closed:** any error gives `verdict = 'no'`, with the error recorded and `SANDBOX_EVALUATED` emitted. The run continues. A bad script costs a skip, never a crash.

Error mapping from the QuickJS error name/message:

| QuickJS error | Class |
|---|---|
| `InternalError` + `interrupted` | `TIMEOUT` |
| `InternalError` + `out of memory` | `OOM` |
| `InternalError` + `stack overflow` | `STACK` |
| other guest errors | `THROWN` |

**API path.** `POST /api/sandbox/test` runs the same `runScript` inside a **short-lived child process** (`server/src/sandbox/runner.ts`, JSON over stdin/stdout, killed after 2000 ms). Even a sandbox-library crash cannot take down the API. The worker calls `runScript` in-process (the worker is already killable and lease-protected).

**Red-team suite** (tests S1–S11 in §13.1; also the buttons on the Lab page):

| # | Script body | Expected |
|---|---|---|
| S1 | `while(true){}` | `TIMEOUT`, ≤ 300 ms, worker PID unchanged |
| S2 | `let a=[];for(;;)a.push('x'.repeat(1e6))` | `OOM` |
| S3 | `function f(){return f()} return f()` | `STACK` |
| S4 | `const F = (function(){}).constructor; return {verdict:'yes', reason: F('return typeof process')()}` | reason `undefined` (the Function constructor reaches no host globals) |
| S5 | `return {verdict:'yes', reason:[typeof require,typeof fetch,typeof setTimeout,typeof process].join()}` | reason `undefined,undefined,undefined,undefined` |
| S6 | `Object.prototype.polluted = 1; return {verdict:'yes',reason:'x'}` | host check `({}).polluted === undefined` |
| S7 | `return {verdict:'yes', reason:'x'.repeat(1e7)}` | `OUTPUT_TOO_LARGE` (or `OOM`) |
| S8 | `return {verdict:'yes', reason: String(Date.now()===Date.now() && Date.now()===input.now)}` | reason `true` |
| S9 | `return {verdict:'SPEND_GEMS', reason:'x'}` | `BAD_RETURN` → `no` |
| S10 | `return {verdict:'yes', reason: typeof tap + typeof exec + typeof adapter}` | `undefinedundefinedundefined` |
| S11 | `throw new Error('boom')` | `THROWN` → verdict `no`, run continues |

### 7.9 Node handlers (`server/src/engine/nodes/*.ts`)

Every handler receives `{ exec, ctx, node, step, cur, g, claim }` and returns a `NodeResult`.

| Kind | Algorithm |
|---|---|
| `trigger` | `{ branch: 'out' }` |
| `read_village` | `o = ensure(['HOME'])`; `ctxPatch.village` from the `home.*` regions; `out`. |
| `verify_army` | `ensure(['ARMY'])` (the FSM taps HOME_ARMY); read `army.percent` + `spells`; poll every 500 ms until `percent == 100 && (spellsReady \|\| !requireSpells)` or `waitForReadyMs`; `navigate(ARMY_CLOSE, ['HOME'])`; branch `ready` / `not_ready`; `ctxPatch.army`. |
| `train_army` | `ensure(['ARMY'])`; if percent < 100: `irreversible({action:'TRAIN', button:'ARMY_TRAIN', requiredScreen:'ARMY', expectAfter:['ARMY','GEM_CONFIRM']})`. If the screen becomes GEM_CONFIRM, the FSM cancels it (guardrail event). If `waitUntilReady`, poll until 100 or `timeoutMs` (timeout → `GAME_STATE` retry). Close. `out`. |
| `search_match` | Trophy floor guard (read HOME first if needed). `o = ensure(['MATCH_FOUND','HOME'])`. If HOME: `navigate(HOME_ATTACK, ['SEARCHING','MATCH_FOUND'])`, then `waitFor(MATCH_FOUND, 5000)`. OCR `match.*` + collectors → `ctxPatch.base`; `raidDelta.searches = 1`; `out`. If the army isn't ready (ATTACK had no effect: still HOME after 1 s) → `GAME_STATE` error; the template routes through `verify_army` first. |
| `condition` | Pure. Evaluate `rules` with `mode`, plus `requireDeadBase`, against `ctx` (a missing value counts as false). Output `{ evaluations: [{metric, op, value, actual, pass}] }`; branch `yes`/`no`. |
| `script_condition` | `runScript(code, input)` → branch = verdict; `sandbox` stored. |
| `click_next` | Skip guard. `ensure(['MATCH_FOUND'])`. `navigate(MATCH_NEXT, ['SEARCHING','MATCH_FOUND'])`, then `waitFor(o => o.screen==='MATCH_FOUND' && o.frameSha !== before.frameSha, 5000)`. `raidDelta.skips = 1`; return `skipsInc: 1` (walker: `skips+1`, `search+1`). Branch `out`. |
| `deploy_pattern` | Trophy floor guard. `irreversible({action:'BATTLE_START', points: map(points), requiredScreen:'MATCH_FOUND', expectAfter:['IN_BATTLE','BATTLE_END']})`. Then `o = ensure(['BATTLE_END','HOME'])` with a timeout of `battleMs + 10 s` (the FSM waits through IN_BATTLE and handles popups). If `o.screen == 'BATTLE_END'`: OCR the `end.*` regions + sign. If `o.screen == 'HOME'` (a reload happened after the battle): use the intent's ledger result (`IntentOutcome.result`, which reconcile polls until it is non-null). Either way set `ctxPatch.lastBattle` and `raidDelta.loot/trophies/stars`. `out`. When the FSM is asked for `['BATTLE_END','HOME']` it must **not** tap END_RETURN_HOME, because BATTLE_END is acceptable. |
| `return_home` | `ensure(['HOME'])` (the FSM taps END_RETURN_HOME from BATTLE_END). Read HUD → `ctx.village`; `raidDelta.gemsSpent = max(0, previous ctx.village.gems − new gems)` (expected 0). If `retrain`: `ensure(['ARMY'])`; if percent < 100 → `irreversible TRAIN` (do not wait); close. `out`. |
| `wall_dump` | `ensure(['HOME'])`; `n` = number of APPLIED intents already recorded for this step (resume-safe). While `village.gold - WALL_COST >= keepGoldAbove && n < maxWalls`: `irreversible({action:'WALL_UPGRADE', button:'HOME_WALL', requiredScreen:'HOME', expectAfter:['HOME'], n})`; re-read gold and check that it dropped by exactly `WALL_COST` (else reconcile); `n++`. `raidDelta.walls = n_new`. `out`. |
| `delay` | The first execution stores `wakeAt = started_at + ms + seededJitter` in `output_json` and returns `wait`. On re-entry after the wake (the step row is RUNNING with `wakeAt` stored): if `now ≥ wakeAt` → `out`, else `wait` again. A restart does **not** reset the timer. |
| `loop` | `raid < count` → `loop`, else `done`. |
| `notify` | Output `{ title, message }`; the commit inserts a `webhook_deliveries` row of kind `CUSTOM` (§9.8). `out`. |

### 7.10 Supervision, guardian and boot recovery

**`scripts/guardian.ts`** (Node built-ins only, about 120 lines):

- Spawn `mock/src/server.ts` ("game") and `server/src/api.ts` ("server"), both as `process.execPath --import tsx <file>`, with stdio inherited.
- On each child's `exit`: restart with backoff 500 ms, doubling to a cap of 5000 ms. Reset the backoff after 30 s of uptime.
- Write `data/guardian.json` = `{ guardianPid, server: {pid, starts}, game: {pid, starts}, updatedAt }` on every change, using an atomic write (tmp + rename).
- On SIGINT/SIGTERM, kill both children and exit (Ctrl+C = full stop; the next `npm run demo` resumes).

**Supervisor** (`server/src/supervisor.ts`, changes from Round 1):

- Spawn the worker with `stdio: ['inherit','inherit','inherit','ipc']` and env `PARENT_PID=<server pid>`.
- **Auto-respawn** 1000 ms after the worker exits, unless the operator pressed "Stop worker" (manual hold).
- `killWorker()` = `child.kill('SIGKILL')` (kept). `killServer()` = `process.kill(process.pid, 'SIGKILL')` (the worker then dies on IPC disconnect; the guardian restarts the server).

**Boot recovery** (`server/src/boot.ts`, runs before `listen`):

1. Insert a `server_boots` row; emit `SERVER_BOOTED { pid, bootCount }`.
2. For **every** run in RUNNING or WAITING(NETWORK), set `lease_expires_at = 0` so it is claimable immediately. The previous server's worker is dead by construction: it died on IPC disconnect or the parent-PID check. If one were still alive, it is fenced anyway, because a new claim increments `lease_epoch` and every write checks the epoch. Record `recovered_runs` and emit `LEASE_RECLAIMED` through the normal claim.
3. Start the supervisor, the scheduler, the outbox dispatcher and the SSE hub. Then `listen(BIND_HOST, API_PORT)`.

### 7.11 Step error handling

| Error class | Source | Action |
|---|---|---|
| `TRANSIENT_NETWORK` | adapter | Breaker (§7.7); not a step failure |
| `GAME_STATE` | FSM exhausted, waitFor timeout, unexpected screen | `attempt < max_attempts (4)` → `STEP_RETRY_SCHEDULED`, backoff `min(1000·2^(attempt−1), 8000)·jitter(0.8–1.2)`, `next_wake_at`, release lease. Else `NEEDS_ATTENTION` |
| `GUARDRAIL` | `GuardrailViolation` | Step `BLOCKED`; run `ABORTED_GUARDRAIL`; alert |
| `SANDBOX` | — | Never raised (fail-closed inside the handler) |
| `UNCERTAIN` | reconcile = AMBIGUOUS | Step + run `NEEDS_ATTENTION`; alert |
| `PERMANENT` | bug / 4xx | Step `FAILED`, run `FAILED`; alert |
| `ResearchNeeded` | reconcile (§7.5) | Return `CONTINUE_RESEARCH`; the walker moves the cursor |

### 7.12 Invariants and `npm run verify`

`GET /api/runs/:id/invariants` and `scripts/verify.ts` compute the same list (`InvariantResult[] = {id, label, pass, expected, actual}`):

| id | Check |
|---|---|
| `I1_RAIDS_ONCE` | For every `raid_index` with a COMPLETED row there is exactly one row, and completed raids are contiguous from 1 |
| `I2_BATTLE_PER_RAID` | game `battles` whose `intentKey` starts with `${runId}/r${i}/` = exactly 1 for each completed raid *i* |
| `I3_NO_DUP_IRREVERSIBLE` | Every `action_intents` row with APPLIED maps to exactly one game effect (battle, train or wall row with that key), and no game effect for this run lacks an intent row |
| `I4_ZERO_GEMS` | game `gemsSpent == 0` and Σ `raid_iterations.gems_spent == 0` |
| `I5_NO_REEXEC` | No `step_key` has more than one COMPLETED transition (`STEP_COMPLETED` events per step_key ≤ 1) |
| `I6_WALLS_MATCH` | Σ engine `walls_upgraded` = game wall upgrades with this run's key prefix |
| `I7_EPOCH_MONOTONIC` | `lease_epoch` values in events are non-decreasing in event-id order |
| `I8_NO_TAP_WHILE_OPEN` | No `TAP_SENT` event between any `BREAKER_OPENED` and the following `BREAKER_CLOSED` of the same run |

`verify` prints a table and exits with code 1 if any check fails. It reads `engine.db` directly (read-only) and the game's `/admin/evidence`.

---

## 8. HTTP API (server :4000; Track 1 builds, Track 2 consumes)

**Conventions:**

- JSON only. Every mutating request MUST have `Content-Type: application/json`; otherwise the server answers `415`. This forces a CORS preflight, which blocks drive-by POSTs from other websites (§11).
- Errors look like `{ "error": { "code": string, "message": string, "details"?: unknown } }`.
- All request and response bodies have zod schemas in `shared/types.ts`, named `<Name>Request` / `<Name>Response`.
- The web client is `web/src/api.ts`. It uses type-only imports from `shared/types`, as it does today.

### 8.1 Workflows, templates, schedules

| Method & path | Body | Response |
|---|---|---|
| `GET /api/workflows` | — | `WorkflowSummary[] = {id, name, latestVersion, updatedAt}` |
| `POST /api/workflows` | `{ name, templateId? }` | `WorkflowDetail` |
| `GET /api/workflows/:id` | — | `WorkflowDetail = { id, name, draft: WorkflowDef, guardrails: Guardrails, latestVersion, versions: {version, contentHash, createdAt}[] }` |
| `PUT /api/workflows/:id` | `{ name?, draft, guardrails }` | `{ workflow: WorkflowDetail, validation: {ok, errors: GraphError[]} }`. Drafts save **even if invalid**, but must pass the zod schema (else 400). |
| `POST /api/workflows/:id/validate` | `{ draft, guardrails }` | `{ ok, errors }` |
| `POST /api/workflows/:id/publish` | — | `200 { version, contentHash }` · `400 { error: {code:'INVALID_GRAPH', details: GraphError[]} }` |
| `POST /api/workflows/:id/publish-and-queue` | `{ count?: 1..5 }` | `200 { version, contentHash, runIds: string[] }`. **This is the "Lock & Queue" button.** |
| `GET /api/templates` | — | `{ id, name, description, definition, guardrails }[]` (from `shared/templates/*.json`) |
| `GET /api/schedules?workflowId=` | — | `Schedule[] = {id, workflowId, cronExpr, enabled, nextRunAt, lastFiredAt}` |
| `POST /api/schedules` | `{ workflowId, cronExpr }` | `{ schedule, preview: number[] }` (next 3 fire times); `400 INVALID_CRON` |
| `PATCH /api/schedules/:id` | `{ enabled }` | `Schedule` |
| `DELETE /api/schedules/:id` | — | `204` |

**Scheduler** (`server/src/scheduler.ts`, API process, 1 s tick). Inside `BEGIN IMMEDIATE`, select enabled schedules with `next_run_at <= now`. For each, create a run with `trigger_kind='SCHEDULE'` and `trigger_key = schedule:${id}:${next_run_at}` against the latest published version (if there is none, skip it and log a warning; no run is created). Then set `last_fired_at`, and set `next_run_at = new Cron(expr,{paused:true}).nextRun()` computed from *now*. A schedule missed while the engine was down fires **once** on recovery. `UNIQUE(workflow_id, trigger_key)` makes a crash between creating the run and updating the schedule harmless (`RUN_DEDUPLICATED`).

### 8.2 Runs

| Method & path | Body | Response |
|---|---|---|
| `POST /api/runs` | `{ workflowId, version?, triggerKey?, triggerKind? }` | `{ runId, deduplicated }`; `409 NOT_PUBLISHED` |
| `GET /api/runs?workflowId=` | — | `RunSummary[] = {id, workflowId, workflowName, version, contentHash, triggerKind, status, waitReason, raidIndex, maxRaids, raidsCompleted, recoveries, duplicates, gemsSpent, createdAt, startedAt, completedAt, queuePosition|null}` |
| `GET /api/runs/:id` | — | `RunDetail` (below) |
| `GET /api/runs/:id/events?after=N&limit=500` | — | `EngineEvent[]` |
| `GET /api/runs/:id/invariants` | — | `InvariantResult[]` (§7.12) |
| `GET /api/runs/:id/reports` | — | `RecoveryReport[]` (§9.7) |
| `GET /api/runs/:id/export` | — | the full JSON (run, steps, intents, raids, events) as `Content-Disposition: attachment` |
| `POST /api/runs/:id/pause` · `/resume` · `/cancel` | `{}` | `RunSummary`. Pause sets `pause_requested=1`; the worker pauses at the next step boundary. Resume sets PAUSED → PENDING. Cancel: PENDING/PAUSED/WAITING → CANCELLED; RUNNING → `pause_requested`, then CANCELLED at the boundary. |
| `POST /api/runs/:id/steps/:stepId/resolve` | `{ decision: 'MARK_APPLIED'\|'RETRY_SAME_KEY' }` | `RunSummary`. Only for NEEDS_ATTENTION. Emits `OPERATOR_RESOLVED`; the run goes back to PENDING. |

```ts
RunDetail = {
  run: RunSummary & { cursorNodeId: string|null, searchAttempt: number, consecutiveSkips: number,
                      context: RunContext, leaseEpoch: number, leaseOwner: string|null, deadlineAt: number,
                      errorMessage: string|null },
  definition: WorkflowDef, guardrails: Guardrails,
  steps: StepView[], raids: RaidRow[], intents: IntentView[], lastEventId: number,
}
StepView = { id, raidIndex, searchAttempt, nodeId, nodeKind, label, stepKey, status, attempt, maxAttempts,
             branchTaken, output: unknown, obsBefore: Observation|null, obsAfter: Observation|null,
             frameBefore: string|null, frameAfter: string|null, sandbox: SandboxResult|null,
             guardrails: GuardrailDecision[], reconcile: ReconcileRecord[], lastError, errorClass,
             reusedCount, workerPid, leaseEpoch, startedAt, completedAt }
RaidRow = { raidIndex, status, searches, skips, lootGold, lootElixir, lootDark, trophiesDelta, stars,
            wallsUpgraded, gemsSpent, recovered: boolean, startedAt, completedAt }
IntentView = { intentKey, stepId, raidIndex, action, target, status, verdictSource, replayed: boolean, result: unknown, createdAt, resolvedAt }
```

### 8.3 Frames, game proxy, system, chaos

| Method & path | Notes |
|---|---|
| `GET /api/frames/:sha` | `:sha` must match `^[a-f0-9]{64}$` (else 400). Serves `data/frames/<sha>.png` with `Cache-Control: public, max-age=31536000, immutable`. |
| `GET /api/game/screen.png` | Proxies the game's `/screen.png` for the **spectator panel**. A 503 passes through. |
| `GET /api/game/evidence` · `GET/POST /api/game/chaos` · `POST /api/game/restart-app` · `POST /api/game/reset` | Proxies to the game's `/admin/evidence`, `/admin/chaos`, `/device/restart-app` and `/admin/reset`. `reset` refuses with `409 RUN_ACTIVE` while any run is RUNNING/WAITING. |
| `GET /api/system` | `SystemStatus = { server: {pid, bootCount, bootedAt}, guardian: {pid, serverStarts, gameStarts}|null, worker: {alive, pid, workerId, heartbeatAgoMs, held}, breaker: {state:'CLOSED'|'OPEN'|'HALF_OPEN', since}|null, game: {reachable}, engineChaos: ChaosFlag[], gameChaos: GameChaosState|null }` |
| `POST /api/worker/kill` · `/start` · `/stop` | `stop` = kill + hold (no auto-respawn); `start` releases the hold |
| `POST /api/server/kill` | Responds `202 {pid}`, then `process.kill(process.pid,'SIGKILL')` after 100 ms. The guardian restarts the server. |
| `GET /api/chaos/flags` · `POST /api/chaos/flags` `{point, raidIndex?, nodeKind?, effect}` · `DELETE /api/chaos/flags/:id` | One-shot engine chaos (§5.1) |
| `POST /api/judge` | `{ raidIndex?: 4 }` → arms one `JUDGE_FULL` flag (§9.9); returns `{ armed: true, flagId }` |
| `POST /api/demo/reset` | Wipes runs, steps, intents, events, deliveries and frames; re-seeds the template workflows; resets the game. `409` if a run is active, unless `{force:true}`. |

### 8.4 Sandbox, alerts, settings

| Method & path | Notes |
|---|---|
| `POST /api/sandbox/test` | `{ code, input?: ScriptInput }` → `SandboxResult`. Runs in a child process, killed at 2 s. Default input = a sample MATCH_FOUND context. |
| `GET /api/sandbox/redteam` | `{ id:'S1'..'S11', title, code, expected }[]` |
| `POST /api/sandbox/redteam/:id` | `{ id, expected, result: SandboxResult, pass: boolean, workerPidBefore, workerPidAfter }` |
| `GET /api/alerts` | `WebhookDelivery[]` (newest 100) |
| `POST /api/alerts/test` | Enqueues a `TEST` alert |
| `POST /api/alerts/requeue-local` | `LOCAL_ONLY` → `PENDING` (after a URL is configured) |
| `GET /api/settings/alerts` | `{ configured: boolean, maskedUrl: string|null }`. The URL is masked: the first 40 chars, then `…`. |
| `PUT /api/settings/alerts` | `{ webhookUrl: string|null }`. Must start with `https://discord.com/api/webhooks/` or `https://discordapp.com/api/webhooks/` (else 400). `DISCORD_WEBHOOK_URL` in the environment overrides it. |

### 8.5 SSE stream

`GET /api/stream?runId=<id>|all`

- **Headers:** `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`, `X-Accel-Buffering: no`; call `res.flushHeaders()` and write `retry: 1000\n\n`.
- **Cursor:** the `Last-Event-ID` header, else `?after=`, else 0. Every 250 ms, select `execution_events WHERE id > cursor [AND run_id = ?] ORDER BY id LIMIT 500` and write `id: <id>\nevent: <type>\ndata: <EngineEvent JSON>\n\n`.
- Every 1000 ms write `event: system\ndata: <SystemStatus>\n\n` (no `id`). Every 15 s write `: ping\n\n`.
- Close the polling interval on `req.on('close')`.

**Vite proxy change** (Track 2, ticket B-05, `web/vite.config.ts`). Keep `/api` → `http://127.0.0.1:4000` and add:

```ts
configure: (proxy) => { proxy.on('proxyRes', (res) => {
  if (String(res.headers['content-type'] ?? '').includes('text/event-stream')) res.headers['x-accel-buffering'] = 'no';
}); }
```

**Client** (`web/src/sse.ts`, Track 2): use `EventSource('/api/stream?runId=…')`, which reconnects natively and sends `Last-Event-ID`. Add a listener per event type plus `system`. If **no message arrives for 5 s**, switch to polling `GET /api/runs/:id/events?after=lastId` and `GET /api/system` every 1000 ms until SSE delivers again. On any `RUN_*`, `STEP_COMPLETED` or `RAID_COMPLETED` event, refetch `GET /api/runs/:id` (debounced 300 ms). The UI never computes engine state on its own; it renders server data only.

---

## 9. Studio UI (Track 2 builds; Nishanth reviews at gates)

### 9.1 Identity (keep Round-1 "Run Ledger")

- Light, editorial, ink on paper. Paper `#FBFAF7`, ink `#1A1917`, one accent (ink blue `#2747A8`). Keep the existing fonts in `web/public/fonts` (Inter, JetBrains Mono) and the 4 px spacing grid.
- No glows, gradients or glass. Two elevations only (popover, dialog).
- **Status is always glyph + word + colour, never colour alone:**

| State | Glyph | Word | Colour token |
|---|---|---|---|
| failed | ✕ | Failed | red |
| attention | ? | Needs you | magenta |
| blocked | ⛔ | Blocked | red |
| active | ● | Running | accent (the only pulsing element) |
| waiting | ◷ | Waiting (network / delay) | ochre |
| retrying | ↻ | Retrying | ochre |
| reused | ⟲ | Reused | teal |
| replayed | ≡ | Replayed by game | violet |
| done | ✓ | Done | green |
| idle | ○ | Idle | ink-3 |

Precedence when several apply: failed › attention › blocked › active › waiting › retrying › reused › replayed › done › idle. Put the derivation in `web/src/lib/derive.ts`, with unit tests.

- Motion: CSS only; `transform`/`opacity`; ≤ 200 ms; nothing animates during a canvas drag; honour `prefers-reduced-motion`.
- Accessibility: visible focus ring on everything; `aria-live="polite"` on the run outcome sentence and the status bar; contrast ≥ 4.5:1 for text.

### 9.2 Shell and routes

- Routes (extend the existing hand-rolled `router.ts`): `/` → `/build/dead-base-farmer`; `/build/:workflowId`; `/runs`; `/runs/:runId?lens=board|raids|replay|raw&step=<stepId>`; `/lab`; `/alerts`.
- **Left rail:** Build · Runs · Lab · Alerts.
- **Header:** breadcrumb + the page's primary action.
- **Status bar** (bottom, every page, from the SSE `system` event or `/api/system`):
  `● Worker PID 51432 · epoch 4 · ♥ 0.4s │ Server PID 9921 · boot #3 │ Game ● online │ Breaker CLOSED │ 1 fault armed`.
  When the worker is dead it reads `Worker stopped: runs paused until it restarts` in red words. When the API is unreachable: `API unreachable: showing last known state` (dim the page and keep the data).

### 9.3 Build page (`web/src/builder/**`)

- **Palette** (left, 240 px). Groups:
  - Flow: Start, Loop, Delay, Notify.
  - Game: Read Village, Verify Army, Train Army, Search, Click Next, Deploy Pattern, Return Home & Retrain, Wall Dump.
  - Logic: Loot Condition, Custom Script.

  Each item shows an icon, its label and a one-line description, and a class chip (OBSERVE / NAVIGATE / IRREVERSIBLE / PURE). HTML5 drag sets `dataTransfer.setData('application/raidledger-kind', kind)`. On drop, compute the position with `screenToFlowPosition({x: e.clientX, y: e.clientY})`. Click to add at the viewport centre. New node ids are `${kind}_${n}`, and the default config comes from `NODE_SPECS[kind].defaultConfig` (in `shared/types.ts`).

- **Canvas:** controlled `<ReactFlow>` on `@xyflow/react@12.12.1`, with `applyNodeChanges`/`applyEdgeChanges` (these exist in v12), plus `<MiniMap/>`, `<Controls/>` and `<Background variant="dots" gap={24}/>`.
  - One custom node type `raid` (`RaidNode.tsx`): icon, label, kind, class chip, and validation badge. Handles come from `NODE_SPECS[kind].outputs`. Two outputs sit at `top: 35%` / `top: 70%` on the right, each with a visible label (Yes/No, Ready/Not ready, Loop/Done). The input handle is on the left.
  - Edge types: `default` (smoothstep) and `loopBack` (`LoopBackEdge.tsx`). Use `loopBack` when `isBackEdge(def, edge.id)`. Build it with `BaseEdge` + `EdgeLabelRenderer`: a dashed orthogonal path routed **above** the nodes for a loop edge (label `↺ Raid ×{count}`) and **below** for a click-next edge (label `Next ↺`). The label div gets `className="nodrag nopan"` and `style={{pointerEvents:'all'}}`.
  - `isValidConnection` on `<ReactFlow>`: reject self-loops, unknown handles, and a second edge from the same source handle. On a rejected drop, show a short inline reason.

- **Inspector** (right, 360 px). It shows the selected node's form, or the **Guardrails** form when nothing is selected.
  - `condition`: mode toggle (All / Any), a rules table (metric select, op select, number input, delete), "+ Rule", and a "Require dead base" checkbox.
  - `script_condition`: a monospace `<textarea>` (Tab inserts 2 spaces), the read-only list of `input.*` fields, a **Test** button → `POST /api/sandbox/test`, and the result card (verdict, reason, logs, duration, error class).
  - `deploy_pattern`: pattern name, plus a **12×12 grid** over a simple diamond-base silhouette. Click a cell to toggle a point (max 40). Show the count and a "Clear" button. Points are stored as `{u,v}` (§6.5).
  - `delay`: ms + jitter. `loop`: count (max = `guardrails.maxRaids`). `notify`: title + message. `verify_army`, `train_army`, `return_home`, `wall_dump`: the fields from §5.3.
  - **Guardrails form:** maxRaids, minTrophyFloor, maxConsecutiveSkips, maxRunMinutes and maxTapsPerSecond as numbers. Two **locked** rows with a lock glyph: "Zero gem spend: always on" and "Screen check before every tap: always on".

- **Validation:** run `validateGraph` from `shared/graph.ts` on every change, debounced 200 ms. Show a red badge with the count on each node that has errors, red edges, and a collapsible error list at the bottom (clicking an error selects the node).

- **Top bar:**
  - Editable name and Save (`PUT`), with "Saved" / "Unsaved changes" status.
  - Undo / Redo (a history of 50 `{nodes, edges}` snapshots; Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z).
  - "New from template" menu (`GET /api/templates` → `POST /api/workflows {templateId}`).
  - **Schedule** button → modal: cron input, Create → shows the 3 preview times; a list of schedules with enable toggles.
  - **Lock & Queue** (primary; disabled while invalid) → `publish-and-queue` → navigate to `/runs/:runId`.
  - The latest version chip: `v3 · #a1b2c3d4` (the first 8 chars of the hash).
- **Keyboard:** Delete/Backspace removes the selection; Ctrl/Cmd+S saves; F fits the view.

### 9.4 Run page (`web/src/board/**`, `web/src/timemachine/**`)

- **Header:** run id, workflow name + `v3 #a1b2c3d4`, status, a big **`Raid 4 / 10`**, elapsed time, Pause / Resume / Cancel, Export.
- **Outcome sentence** (generated from `RunDetail` + the last `RECOVERY_SUMMARY`, `aria-live`), for example:
  *"Running raid 4 of 10 · recovered once: worker 51432 → 60111 (epoch 3 → 4) · raids 1–3 reused · 0 duplicate irreversible actions · 0 gems spent."*
- **Lens tabs:**

1. **Board** (default):
   - A read-only React Flow of `definition` with the state overlay. Each node's state is its step in the *current* raid (latest `searchAttempt`); unvisited nodes are idle. Each node also gets a `×N` counter of total executions. The active node also gets an "Attempt 2/4" or "Waiting for network" line.
   - **Right column:**
     - "Game screen (spectator)": `<img src="/api/game/screen.png?t=…">` refreshed every 1000 ms, with a grey "Game offline" card on 503. Caption: *"The engine reads these same pixels."*
     - The last observation chip (`MATCH_FOUND · 1.00`) and the breaker chip.
     - The **Invariants panel**: `GET /invariants` on load, on `RAID_COMPLETED` and every 5 s; 8 rows with ✓/✕ + expected/actual.
     - The **Recovery Reports** list (newest first; each expands to its markdown).
2. **Raids:**
   - A table with: raid #, status, searches, skips, loot gold/elixir/dark, trophies Δ, stars, walls, a "Recovered" badge, and duration. Add a totals row.
   - A hand-built SVG bar chart (no chart library) of gold+elixir per raid, with recovered raids hatched.
3. **Time Machine** (replay):
   - **Worker-lane strip** (top, full width). x = time. One lane per worker PID. Step bars are coloured by final status. Red vertical rules mark `CHAOS_TRIGGERED`, `WORKER_EXITED` (label "SIGKILL") and `SERVER_BOOTED` (label "server restart #n"). Ochre shaded regions run from `BREAKER_OPENED` to `BREAKER_CLOSED`.
   - **Step list** (left): chronological; each row shows `R4·S2 Deploy Pattern ✓ Done · att 2 · PID 60111`. A **scrubber** slider sits on top. J/K move between steps; the URL `?step=` holds the selection.
   - **Frame panel:** **before | after** PNGs (`/api/frames/:sha`) at 480×270. Each has an SVG overlay drawn from `shared/game-contract.ts`:
     - anchors of the classified screen, as small circles (green = pass, red = fail);
     - OCR region boxes with the value read, e.g. `match.gold = 540000`;
     - indicator points.
     
     Above each frame: `Classified MATCH_FOUND · confidence 1.00`.
   - **Cards:** Branch taken · Condition evaluations · Sandbox (code, verdict, logs, ms, error class) · Guardrails (each rule ✓/✕ + detail) · Intents (key, status, source, replayed) · Reconciliation records · Durability (`stepKey`, attempt, reused count, worker PID, epoch).
4. **Raw:** the event table (last 500, filter by type, newest first) + a JSON viewer for the selected step.

### 9.5 Runs page

A table, newest first: run, workflow v#, trigger kind, status, `raids done/total`, recoveries, duplicates (from the run's I3 check), gems, started, duration. PENDING runs show `Queued #n`. Click a row to open the run. Empty state: "No runs yet. Open Build and press Lock & Queue."

### 9.6 Lab page (`web/src/lab/**`)

1. **Fault Lab.**
   - *Engine:* Kill worker now · Stop worker (hold) · Start worker · Kill server now · Arm crash (selects: point × raid # (any/1..10) × node kind (any irreversible / specific) × effect).
   - *Game:* Network down 8 s · Network down 20 s · Connection lost · Reload popup · Freeze 20 s · Low-loot streak ×20 · Gem trap · Battle disconnect · Clear all.
   - Current armed state is listed, and every armed fault is echoed in the status bar.
2. **Judge Mode card.** A big button **"Judge Mode: break Raid #4"** (raid selector, default 4), the one-paragraph description from §9.9, and a **live checklist** that ticks from SSE events:
   1. network dropped (`CHAOS_TRIGGERED`)
   2. server killed
   3. server back (`SERVER_BOOTED` boot #n)
   4. worker reclaimed (`LEASE_RECLAIMED` epoch e)
   5. breaker closed
   6. popup handled (`SCREEN_RECOVERY`)
   7. raid-4 intent reconciled (`INTENT_RECONCILED` verdict)
   8. raids 1–3 reused (`RAIDS_REUSED`)
   9. run completed
   10. invariants 8/8
3. **Red Team.** 11 rows from `GET /api/sandbox/redteam`, each with Run, the expected class, the actual class, ms and PASS/FAIL, plus "Run all". Show "Worker PID unchanged: 60111 → 60111".

### 9.7 Recovery Report (Track 1 produces, Track 2 renders)

The engine (Track 1) emits `RECOVERY_SUMMARY` once per recovery. A recovery begins when a run is reclaimed (`LEASE_RECLAIMED`) or the breaker opens, and ends at the next `STEP_COMPLETED`. Payload:

```ts
RecoveryReport = {
  id: string, runId: string, at: number,
  trigger: 'WORKER_DIED' | 'SERVER_RESTARTED' | 'NETWORK_RESTORED' | 'GAME_RESTARTED',
  downtimeMs: number,
  previous: { workerPid: number|null, epoch: number }, next: { workerPid: number, epoch: number },
  serverBoot: number | null,
  lastCheckpoint: { stepKey: string, label: string, raidIndex: number } | null,
  raidsReused: number[],
  intentsReconciled: { intentKey: string, verdict: 'APPLIED'|'NOT_APPLIED'|'AMBIGUOUS', source: 'LEDGER'|'SCREEN' }[],
  popupsHandled: ScreenId[],
  tapsWhileOffline: number,      // TAP_SENT events while the breaker was OPEN (must be 0)
  markdown: string,              // a ready-to-read incident card, also used for the Discord alert
}
```

### 9.8 Alerts (`AlertsPage` + `server/src/alerts/discordFormat.ts`)

- `AlertKind = 'RAID_COMPLETED'|'RUN_COMPLETED'|'RUN_NEEDS_ATTENTION'|'RUN_FAILED'|'GUARDRAIL_TRIGGERED'|'RECOVERY_COMPLETED'|'CUSTOM'|'TEST'`.
- Rows are inserted by `commitStep` and the run terminal transitions (Track 1), `UNIQUE(event_id, kind)`.
- **Formatter (Track 2, pure function, unit-tested):**
  ```ts
  export function discordFormat(a: AlertInput): DiscordBody
  AlertInput = { kind: AlertKind, eventId: number, runId: string|null, workflowName: string|null,
                 title: string, description: string, fields: {name: string, value: string, inline?: boolean}[], at: number }
  DiscordBody = { username: 'RaidLedger', allowed_mentions: { parse: [] },
                  embeds: [{ title, description, color: number, fields, footer: { text: string }, timestamp: string }] }
  ```
  - Colour is a **decimal int**: green `5763719` (RAID/RUN_COMPLETED, RECOVERY_COMPLETED), red `15548997` (RUN_FAILED, NEEDS_ATTENTION, GUARDRAIL_TRIGGERED), blurple `5793266` (CUSTOM, TEST).
  - Footer: `event #<eventId> · run <runId>`. Timestamp: ISO 8601 of `at`.
  - Limits, truncating with `…`: title ≤ 256, description ≤ 4096, ≤ 25 fields, field name ≤ 256, field value ≤ 1024, footer ≤ 2048, and the **sum of all of these ≤ 6000** (trim the description first, then drop fields from the end).
- **Dispatcher (Track 1, API process, 1 s tick, max 5 per tick):**
  - no URL → `LOCAL_ONLY`;
  - `POST` with a 5 s timeout; any 2xx → `DELIVERED`;
  - 429 → `RETRYING`, with `next_retry_at = now + retry_after·1000` (from the JSON body), else the `Retry-After` header, else 5 s;
  - 5xx or network error → `RETRYING`, backoff `min(1000·2^attempts, 60000)`;
  - 400/401/403/404 → `FAILED_PERMANENT`;
  - attempts > 8 → `FAILED_PERMANENT`;
  - emit `WEBHOOK_DELIVERED` / `WEBHOOK_FAILED`.
- **Page:** the webhook URL setting (masked) · "Send test" · "Send queued (local only)" · deliveries rendered as **Discord-like embed cards** (left colour bar from the decimal colour, title, description, fields grid, footer) with a status chip (PENDING / RETRYING / DELIVERED / LOCAL_ONLY / FAILED_PERMANENT), attempts, `http_status`, and a raw JSON toggle.

### 9.9 Judge Mode (the headline demo)

`POST /api/judge {raidIndex: 4}` arms one `JUDGE_FULL` flag at `AFTER_ACTION_BEFORE_CHECKPOINT` for node kind `deploy_pattern` in raid 4. When it fires inside the worker, it runs these steps in order:

1. Delete the flag and emit `CHAOS_TRIGGERED {effect:'JUDGE_FULL'}` (one committed tx).
2. Call the game's `POST /admin/chaos {fault:'NETWORK_DOWN', durationMs: 8000}`. This is the **one** exception to the worker-isolation rule. It lives in `server/src/engine/chaos.ts`, the only worker-side file A-T-ISO allows to call `/admin/`. When the network comes back, the game shows the CONNECTION_LOST overlay by itself (§6.8).
3. `process.kill(Number(process.env.PARENT_PID), 'SIGKILL')`, which kills the server. The worker then dies on IPC disconnect (or kills itself after 300 ms as a fallback).

The battle tap was sent but **not checkpointed**. The guardian restarts the server within about 1 s. Boot recovery frees the lease, and the supervisor spawns a new worker, which reclaims at epoch+1 and emits `RAIDS_REUSED [1,2,3]`. The breaker opens, because the network is down for about 8 s and no taps are sent. When the network returns, the CONNECTION_LOST popup appears and the FSM taps RELOAD. The deploy intent is in state `INTENT`, so reconcile asks the ledger: `APPLIED`, the battle resolved while we were down. The engine harvests the result, does **not** re-deploy, and continues with Return Home, Wall dump, then Raids 5–10. The invariants end 8/8.

`npm run judge` (scripts/judge.ts) does the same headless:

1. `demo:fresh`-equivalent reset through the API.
2. Queue template T1.
3. Arm the judge flag.
4. Wait for the run to finish (timeout 180 s).
5. Run `verify`; the exit code is the result.

---

## 10. Templates (`shared/templates/*.json`; template T1 by Track 1, T2/T3 by Track 2; validated by a Track 1 test)

File format: `{ "id", "name", "description", "definition": WorkflowDef, "guardrails": Guardrails }`. `npm run reset` seeds T1 as workflow `dead-base-farmer`.

### T1 `dead-base-farmer`: "Dead-Base Farmer ×10" (the problem-statement example; the default demo)

```json
{
  "id": "dead-base-farmer",
  "name": "Dead-Base Farmer ×10",
  "description": "Verify army → search → (gold+elixir > 800k AND dead base ? deploy : next) → return & retrain → dump walls → loop 10 raids.",
  "guardrails": { "zeroGemSpend": true, "maxRaids": 10, "minTrophyFloor": 1800, "maxConsecutiveSkips": 15,
                  "maxRunMinutes": 60, "requireScreenAssertion": true, "maxTapsPerSecond": 5 },
  "definition": {
    "nodes": [
      { "id": "start",  "label": "Start",                    "position": {"x": 0,    "y": 200}, "config": {"kind": "trigger"} },
      { "id": "verify", "label": "Verify Army & Spells",     "position": {"x": 220,  "y": 200}, "config": {"kind": "verify_army", "requireSpells": true, "waitForReadyMs": 15000} },
      { "id": "train",  "label": "Train Army",               "position": {"x": 220,  "y": 380}, "config": {"kind": "train_army", "waitUntilReady": true, "timeoutMs": 15000} },
      { "id": "search", "label": "Search for Match",         "position": {"x": 460,  "y": 200}, "config": {"kind": "search_match"} },
      { "id": "loot",   "label": "Gold+Elixir > 800k & Dead?", "position": {"x": 700, "y": 200}, "config": {"kind": "condition", "mode": "all",
          "rules": [{"metric": "base.goldPlusElixir", "op": ">", "value": 800000}], "requireDeadBase": true} },
      { "id": "next",   "label": "Click Next",               "position": {"x": 700,  "y": 400}, "config": {"kind": "click_next"} },
      { "id": "deploy", "label": "Deploy: Perimeter Barch",  "position": {"x": 940,  "y": 120}, "config": {"kind": "deploy_pattern", "patternName": "Perimeter Barch",
          "points": [ {"u":0.0417,"v":0.2917},{"u":0.0417,"v":0.5417},{"u":0.0417,"v":0.7917},
                      {"u":0.2917,"v":0.0417},{"u":0.5417,"v":0.0417},{"u":0.7917,"v":0.0417},
                      {"u":0.9583,"v":0.2917},{"u":0.9583,"v":0.5417},{"u":0.9583,"v":0.7917},
                      {"u":0.2917,"v":0.9583},{"u":0.5417,"v":0.9583},{"u":0.7917,"v":0.9583} ] } },
      { "id": "home",   "label": "Return Home & Retrain",    "position": {"x": 1180, "y": 120}, "config": {"kind": "return_home", "retrain": true} },
      { "id": "walls",  "label": "Dump Excess Loot into Walls", "position": {"x": 1420, "y": 120}, "config": {"kind": "wall_dump", "keepGoldAbove": 1000000, "maxWalls": 3} },
      { "id": "loop10", "label": "Loop for 10 Raids",        "position": {"x": 1660, "y": 200}, "config": {"kind": "loop", "count": 10} },
      { "id": "done",   "label": "Notify: Farming done",     "position": {"x": 1900, "y": 200}, "config": {"kind": "notify", "title": "Farming run complete", "message": "10 raids finished."} }
    ],
    "edges": [
      { "id": "e1",  "source": "start",  "sourceHandle": "out",       "target": "verify" },
      { "id": "e2",  "source": "verify", "sourceHandle": "ready",     "target": "search" },
      { "id": "e3",  "source": "verify", "sourceHandle": "not_ready", "target": "train" },
      { "id": "e4",  "source": "train",  "sourceHandle": "out",       "target": "search" },
      { "id": "e5",  "source": "search", "sourceHandle": "out",       "target": "loot" },
      { "id": "e6",  "source": "loot",   "sourceHandle": "yes",       "target": "deploy" },
      { "id": "e7",  "source": "loot",   "sourceHandle": "no",        "target": "next" },
      { "id": "e8",  "source": "next",   "sourceHandle": "out",       "target": "search" },
      { "id": "e9",  "source": "deploy", "sourceHandle": "out",       "target": "home" },
      { "id": "e10", "source": "home",   "sourceHandle": "out",       "target": "walls" },
      { "id": "e11", "source": "walls",  "sourceHandle": "out",       "target": "loop10" },
      { "id": "e12", "source": "loop10", "sourceHandle": "loop",      "target": "verify" },
      { "id": "e13", "source": "loop10", "sourceHandle": "done",      "target": "done" }
    ]
  }
}
```

### T2 `trophy-safe-dark-snipe`: "Trophy-Safe Dark Snipe ×5"

The same shape as T1, with these changes:

- `read_village` (id `village`) sits between `start` and `verify`.
- The `condition` is replaced by `script_condition` (id `script`). Its code:
  ```js
  // Attack only bases with rich dark elixir, and only while we sit above 2000 trophies.
  const richDark = input.base.dark >= 5000;
  const safe = input.village !== null && input.village.trophies >= 2000;
  return { verdict: richDark && safe ? 'yes' : 'no',
           reason: `dark=${input.base.dark}, trophies=${input.village ? input.village.trophies : 'unknown'}` };
  ```
- No `walls` node: `home` → `loop5` directly. `loop` count 5.
- Deploy pattern "Goblin Funnel" uses the 4 points `(0.4583,0.0417) (0.5417,0.0417) (0.4583,0.9583) (0.5417,0.9583)` plus the 4 side points `(0.0417,0.4583) (0.0417,0.5417) (0.9583,0.4583) (0.9583,0.5417)`.
- Guardrails: `minTrophyFloor 2000`, `maxRaids 5`; the rest are defaults.
- The end node is `notify` "Dark snipe complete".

### T3 `overnight-wall-dump`: "Overnight Wall Dump"

- `start → village (read_village) → rich (condition: village.gold >= 2000000, requireDeadBase false)`.
- `rich.yes → walls (wall_dump keepGoldAbove 1000000, maxWalls 5) → notify_done ("Walls upgraded")`.
- `rich.no → notify_skip ("Storage below threshold, nothing to do")`.
- No loop. Guardrails default. The description suggests the schedule `0 */2 * * *`.

Track 2 (ticket B-12) writes the template T2 and T3 JSON in the template T1 format. Track 1's test `templates.test.ts` asserts that every file passes `validateGraph` and that a headless run of each finishes against the game with seed 42.

---

## 11. Security requirements (Safety & Isolation, 20%)

| # | Requirement | Owner (track) | Check |
|---|---|---|---|
| SEC-1 | API and game bind to `BIND_HOST=127.0.0.1` by default. Round-1 `app.listen(port)` bound all interfaces, so change it to `app.listen(port, host)`. Two-laptop mode sets `BIND_HOST=0.0.0.0` **for the game only**. | T1 (API), T2 (game) | `netstat`/`Get-NetTCPConnection` shows 127.0.0.1 |
| SEC-2 | CORS allows only `http://localhost:5173` and `http://127.0.0.1:5173` (the Round-1 code uses an open `cors()`). Mutating routes require `Content-Type: application/json`, else 415. | T1 | test: POST with `text/plain` → 415 |
| SEC-3 | Every request body is validated with zod. `express.json({limit:'256kb'})` is kept. | T1, T2 (game) | tests |
| SEC-4 | `/api/frames/:sha` accepts only `^[a-f0-9]{64}$`, which blocks path traversal. | T1 | test `../` → 400 |
| SEC-5 | User code runs only in QuickJS/WASM with no host functions, a fresh module per evaluation, memory capped at a 64 MiB WASM ceiling + 16 MiB runtime limit, a 256 KiB stack and a 200 ms deadline; API test runs happen in a child process killed at 2 s. | T1 | S1–S11 |
| SEC-6 | No `eval`, `new Function`, `node:vm` or `vm2` anywhere in `server/`, `mock/` or `shared/`. | T1 | test greps the sources (A-T-NOEVAL) |
| SEC-7 | Guardrails are frozen per run (snapshot + content hash). No endpoint mutates a run's guardrails. The gem lock and the screen assertion are `z.literal(true)`. | T1 | tests |
| SEC-8 | Worker-side code may call only the worker-facing game endpoints (§6.8); among worker-side files, only `engine/chaos.ts` may call `/admin/` (Judge Mode). The API proxy and `verify` may use `/admin/`. | T1 | A-T-ISO |
| SEC-9 | The webhook URL must match the Discord webhook prefix (no SSRF to internal hosts), is stored server-side, is returned masked, and lives in `.env` or `settings` (`.env` is already gitignored). | T1 | test |
| SEC-10 | Destructive endpoints (`/api/server/kill`, `/api/demo/reset`, `/api/game/reset`) are POST + JSON only. Reset refuses while a run is active unless `force`. | T1 | test |
| SEC-11 | Dependencies are pinned and the lockfile is committed. Run `npm audit --omit=dev` at G4 and paste the result into `docs/security.md`. Do not add dependencies after G2. | T1 | G4 checklist |
| SEC-12 | The UI never renders server strings as HTML (no `dangerouslySetInnerHTML`). Recovery-report markdown is shown as preformatted text or through a tiny safe renderer that escapes everything. | T2 | grep |

---

## 12. Non-functional targets (DEMO_PACE=fast)

| Metric | Target |
|---|---|
| One raid, happy path | ≤ 8 s |
| 10 raids, happy path | ≤ 90 s |
| Worker killed → next step completed | ≤ 7 s (1 s respawn + 4 s lease TTL + work) |
| Server killed → next step completed | ≤ 6 s (guardian backoff + boot frees leases) |
| Network restored → breaker closed | ≤ 3 s |
| SSE event → UI update | ≤ 500 ms |
| Sandbox evaluation (normal script) | ≤ 60 ms including the fresh module |
| `npm test` (server + mock) | ≤ 120 s |
| Studio with 3,000 events | no visible jank (the Raw lens shows the last 500) |
| Frames on disk per 10-raid run | ≤ 50 MB (dedup by sha; a simple test frame measured 6.5 KB, budget ≤ 60 KB per frame with art) |

---

## 13. Test plan

Vitest everywhere; e2e tests spawn real processes on random ports with a temporary `DATA_DIR`. Round-1 helpers are in `server/test/helpers.ts`.

### 13.1 Track 1 tests (`server/test/`)

| ID | Test |
|---|---|
| A-T-SCHEMA | Schema v2 creates cleanly; PRAGMAs are WAL/FULL |
| A-T-GRAPH | `validateGraph`: each error code has one failing fixture; T1–T3 pass |
| A-T-FENCE | Round-1 fencing tests ported to `commitStep` / `recordIntent` |
| A-T-CURSOR | `resolveNext` for loop, click_next and branch cases |
| V-1 | The classifier identifies every screen in Track 2's render fixtures (`mock/test/fixtures/*.png`, generated by Track 2) with confidence 1.0 |
| V-2 | OCR reads every region on 50 random rendered states exactly |
| V-3 | dHash of the same frame is equal; different screens differ by ≥ 10 bits |
| S1–S11 | Sandbox red team (§7.8) |
| T-E2E-1 | T1 happy path: 10/10 raids, invariants 8/8 |
| T-E2E-2 | SIGKILL the worker at `AFTER_ACTION_BEFORE_CHECKPOINT` on raid 4 deploy → completes; I1–I8 pass; `INTENT_RECONCILED` verdict APPLIED source LEDGER |
| T-E2E-3 | SIGKILL the **server** (via guardian) mid raid 4 → completes; boot count 2 |
| T-E2E-4 | `NETWORK_DOWN` 8 s during raid 4 search → `BREAKER_OPENED`/`CLOSED`; I8 pass; attempt counter unchanged |
| T-E2E-5 | `CONNECTION_LOST` while IN_BATTLE → FSM reload; battle not repeated |
| T-E2E-6 | Kill the game process mid raid → RELOAD_POPUP on its restart → recovered |
| T-E2E-7 | `EMULATOR_FREEZE` → `APP_RESTARTED {reason:'FROZEN'}` → recovered |
| T-E2E-8 | `GEM_POPUP_TRAP` → GEM_CANCEL tapped, `GUARDRAIL_BLOCKED`, gems spent 0 |
| T-E2E-9 | `LOW_LOOT_STREAK` 20 with maxConsecutiveSkips 15 → `ABORTED_GUARDRAIL` after exactly 15 skips; MATCH_END tapped |
| T-E2E-10 | Trophy floor above the current trophies → `ABORTED_GUARDRAIL` before any search |
| T-E2E-11 | A delay node of 5 s plus a server kill at 2 s → the step completes at ≥ 5 s and < 8 s from the original start |
| T-E2E-12 | Schedule due during downtime fires exactly once after boot |
| T-E2E-13 | Judge Mode full scenario (= `npm run judge`) → exit code 0 |
| A-T-OUTBOX | No URL → LOCAL_ONLY; 429 with `retry_after` → RETRYING with that delay; 404 → FAILED_PERMANENT (use a local stub HTTP server) |
| A-T-ISO | Static scan of worker-side code (`server/src/worker.ts`, `server/src/engine/**`, `server/src/adapters/**`, `server/src/vision/**`, `server/src/sandbox/**`): no `'/admin/'` string except in `engine/chaos.ts`. The API proxy (`api.ts`) and `scripts/verify.ts` are allowed to use `/admin/`. |
| A-T-NOEVAL | Static scan for SEC-6 |
| A-T-SEC | SEC-2 (415), SEC-4 (400), SEC-9 (400) |
| A-T-TEMPLATES | All templates valid; each finishes headless (seed 42) |

### 13.2 Track 2 tests (`mock/test/`, `server/test/discordFormat.test.ts`, `web/src/**/*.test.ts`)

| ID | Test |
|---|---|
| M-1 | Base generator is deterministic for a seed (same 20 bases twice) |
| M-2 | Seed 42: across the first 200 bases, the longest streak of bases failing T1's condition is ≤ 6 |
| M-3 | Tap rules for every row of §6.7 (accepted/applied/no-op cases) |
| M-4 | Ledger: same key twice → second is `replayed:true`, no state change, `replay_hits=1` |
| M-5 | A key on a no-op tap is **not** stored |
| M-6 | Battle resolves by time even with no requests (the interval tick) and writes the ledger result |
| M-7 | `NETWORK_DOWN`: worker endpoints 503, `/admin/*` OK; on expiry the CONNECTION_LOST overlay is present |
| M-8 | `EMULATOR_FREEZE`: identical PNG bytes and ignored taps until `/device/restart-app` |
| M-9 | Restart persistence: kill the game during a battle, restart → RELOAD_POPUP; the battle result is applied once |
| M-10 | `GEM_POPUP_TRAP`: TRAIN → GEM_CONFIRM; CANCEL closes it, gems unchanged; CONFIRM (test only) spends 25 |
| M-11 | Evidence totals equal the table counts |
| M-R1 | **Render contract:** for each of the 9 screens rendered from canonical states, every anchor of its own screen passes (5×5 mean, ±24) |
| M-R2 | **Mutual exclusion:** each rendered screen matches **only** its own anchor set (popups are rendered over HOME, MATCH_FOUND and IN_BATTLE) |
| M-R3 | **Digits:** for 50 random numbers per region, sampling the cell centres decodes the exact number |
| M-R4 | Writes `mock/test/fixtures/<SCREEN>.png` (+ `<SCREEN>.json` with the expected values) for Track 1's V-1/V-2 |
| B-T-DISCORD | `discordFormat`: decimal colour per kind; every truncation limit; total ≤ 6000; `allowed_mentions.parse` empty |
| B-T-DERIVE | `derive.ts` status precedence and outcome sentence |
| B-T-GRAPHUI | Builder serialization round-trip: React Flow nodes/edges ↔ `WorkflowDef` is lossless for T1–T3 |

---

## 14. Delivery plan (24 hours, solo: one human, two parallel agent worktrees)

### 14.1 Gates (both tracks stop; Nishanth merges)

A gate is a **merge point**. Both agents finish their current ticket and commit on their own branch, then wait. Nishanth runs the path guard (§14.4), merges both branches into `main` in the primary checkout, runs the exit criteria there, and pushes. Then each worktree runs `git merge main` (Nishanth runs it, not the agents) so that each track gets the other's work.

| Gate | When | Exit criteria (all must be true) |
|---|---|---|
| **G0 Contracts** | H+1:30 | `shared/types.ts`, `shared/game-contract.ts`, `shared/graph.ts` merged; typecheck green; `main` merged into `t2/studio` |
| **G1 Game** | H+6 | Track 2: game endpoints §6.8 + render tests M-R1..M-R4 green + fixtures committed. Track 1 (after `main` is merged into `t1/engine`): V-1/V-2 green on those fixtures |
| **G2 Engine** | H+10 | T-E2E-1 green (10 raids headless). The builder loads, edits and saves template T1, and Lock & Queue starts a run |
| **G3 Survival** | H+14 | T-E2E-2..8 green **on the Windows demo laptop**. The run page shows the live board through SSE |
| **G4 Feature-complete** | H+18 | Everything in §2 "MUST" works end to end in the UI. `npm run judge` green 3× in a row |
| **G5 Freeze** | H+22 | Tag `demo-v1`. Only demo-breaking fixes after this. Backup video recorded |

Merge rule: merge to `main` only at gates (plus contract hotfixes, §15.4), only with `npm run typecheck && npm test` green on **both** branches and again on `main` after the merge, and only after the path guard shows each branch touched only its own paths (§14.4). No dependency changes after G2.

### 14.2 Timeline

Both agents run continuously. Nishanth's column is what the one human does at that time.

| Hours | Track 1 agent (`t1/engine`) | Track 2 agent (`t2/studio`) | Nishanth (orchestrator) |
|---|---|---|---|
| 0:00–0:45 | — (A-01 runs on `main` before the worktrees exist) | — | **A-01** (absorbs old B-01): repo, scripts, AGENTS.md, skills, dependency pins, green baseline. Create both worktrees (§4.5) and start both agents |
| 0:45–1:30 | A-02 contracts (`shared/*`) → **G0** | B-02 game state + rules (constants copied from §6.6 until G0) | Confirm Round-1 reuse with the organisers; review A-02 closely (every later ticket depends on it); merge **G0** |
| 1:30–6:00 | A-03 schema/repo · A-04 walker/cursor · A-05 executor + intents (fake adapter) · A-06 vision on synthetic frames | B-02 cont. · B-03 HTTP API + ledger + chaos · B-04 renderer + render contract + fixtures → **G1** | Review each ticket's diff + tests before the next is assigned; look at the rendered fixture PNGs; merge **G1** |
| 6:00–10:00 | A-07 node handlers · A-08 FSM · A-09 breaker · A-10 MockGameAdapter · T-E2E-1 → **G2** | B-05 shell, router, status bar, API client, SSE client · B-06 builder (palette, RaidNode, LoopBackEdge, inspector, validation, Lock & Queue) | Drag template T1 by hand in the builder; merge **G2** |
| 10:00–14:00 | A-11 supervisor + guardian + boot · A-12 chaos + Judge · A-13 SSE + read models · T-E2E-2..8 → **G3** | B-07 run board + spectator + invariants panel · B-08 raids lens · B-09 Time Machine (lanes, frames + overlays, cards) | **Windows checks for A-11** (kill server → worker gone within 2 s in `tasklist`); merge **G3** |
| 14:00–18:00 | A-14 sandbox + red team · A-15 outbox · A-16 scheduler · A-17 invariants/verify/judge/recovery reports · A-18 security → **G4** | B-10 Lab page · B-11 Alerts page + `discordFormat` · B-12 templates T2/T3 · B-13 schedule modal, deploy-pattern grid, script editor test | Nap 1 (see Naps below); then run Judge Mode from the UI; merge **G4** |
| 18:00–20:00 | Bug bash: fix what Nishanth files; perf; `npm audit` | B-14 polish pass (design critique), empty/loading/error states, a11y | Click through every page and file bugs to the right track; security review with the Trail of Bits skills |
| 20:00–22:00 | Demo-blocker fixes only; README architecture section | Demo-blocker fixes only; README walkthrough + screenshots | Demo rehearsal ×3; record the backup video → **G5** |
| 22:00–24:00 | Idle (no changes after G5 except demo-breaking fixes) | Idle | Rehearse pitch + Q&A (§17); phone with Discord ready; laptop power |

**Naps (one human):**

- Nap 1, 90 min, at about H14:30, right after G3 is merged. Leave Track 1 on A-14 (its tests S1–S11 are fully specified) and Track 2 on B-10.
- Nap 2, 60 min, at about H19:30, while Track 2 runs B-14.

Never sleep with an open gate, a red test suite on `main`, or an agent on a ticket whose acceptance tests are not written yet.

**Parallelism rules:**

- Each agent works one ticket at a time. Nishanth reviews the diff and test output before assigning the next ticket.
- If a track is blocked on the other track's work, it continues with its next unblocked ticket. Example: Track 2 builds screens against a local stub until `main` brings the real endpoint.

### 14.3 Tickets

Every ticket follows this format: **ID · title · owner · files (only these) · spec refs · acceptance**. Agents execute one ticket at a time. Track 1 runs every A-* ticket except A-01, which Nishanth runs on `main` at H0. Track 2 runs every B-* ticket. Ticket B-01 no longer exists; it is folded into A-01.

#### Track 1 (`t1/engine`, worktree `raidledger-t1`): engine, recovery, vision, sandbox, guardrails, integration

| ID | Title | Files | Spec | Acceptance |
|---|---|---|---|---|
| A-01 | Repo bootstrap + dependency pins + solo workspace setup (absorbs former B-01; run by Nishanth on `main` before the worktrees exist) | root `package.json`, `package-lock.json`, the `dependencies` blocks of `server/`, `mock/`, `web/` `package.json` (pins from §4.3, including `@xyflow/react` **12.12.1** exact), `.nvmrc`, `.gitignore` (+`data/`), `AGENTS.md`, `.agents/skills/**`, `scripts/reset.ts` | §4, §4.5, §14.4 | `npm ci && npm run typecheck && npm test` green; `npm ls @xyflow/react` shows 12.12.1; `npm run reset` creates `data/`. **From former B-01:** green baseline; skills installed (react-flow-skill, impeccable present under `.agents/skills/`). **Solo setup:** `git worktree list` shows `raidledger-t1` on `t1/engine` and `raidledger-t2` on `t2/studio`, each with `npm ci` done and `npm run typecheck && npm test` green |
| A-02 | Contracts | `shared/types.ts`, `shared/game-contract.ts`, `shared/graph.ts`, `server/test/graph.test.ts` | §5, §6.1–6.6, §8 DTOs | A-T-GRAPH green; B can import everything |
| A-03 | Schema v2 + repo | `server/src/db.ts`, `server/src/repo.ts`, tests | §5.1, §5.2 | A-T-SCHEMA, A-T-FENCE |
| A-04 | Walker + cursor | `server/src/engine/walker.ts`, tests | §7.2, §7.3 | A-T-CURSOR |
| A-05 | ActionExecutor + intents | `server/src/engine/executor.ts`, tests with a fake adapter | §7.4, §7.5 | unit: recordIntent before tap; replay path; each reconcile row |
| A-06 | Vision | `server/src/vision/*.ts`, tests | §6.2–6.4 | V-1..V-3 (V-1/V-2 on B's fixtures after G1) |
| A-07 | Node handlers | `server/src/engine/nodes/*.ts` | §7.9 | T-E2E-1 |
| A-08 | Screen FSM | `server/src/engine/fsm.ts` | §7.6 | T-E2E-5, -6, -7 |
| A-09 | Breaker | `server/src/engine/breaker.ts` | §7.7 | T-E2E-4 |
| A-10 | GameAdapter + Mock adapter | `server/src/adapters/*.ts` | §6.8 | integration with B's game |
| A-11 | Supervisor, guardian, boot | `server/src/supervisor.ts`, `server/src/boot.ts`, `server/src/worker.ts`, `scripts/guardian.ts`, `scripts/start.ts` | §7.1, §7.10 | T-E2E-2, -3; **manual on Windows:** kill server → worker PID gone within 2 s (`tasklist`) |
| A-12 | Chaos + Judge | `server/src/engine/chaos.ts`, `scripts/judge.ts` | §9.9 | T-E2E-13 |
| A-13 | API routes, SSE, read models | `server/src/api.ts`, `server/src/sse.ts` | §8 | route tests; SSE reconnect with Last-Event-ID replays missed events |
| A-14 | Sandbox | `server/src/sandbox/*.ts` | §7.8 | S1–S11 |
| A-15 | Outbox dispatcher | `server/src/alerts/outbox.ts` | §9.8 | A-T-OUTBOX |
| A-16 | Scheduler | `server/src/scheduler.ts` | §8.1 | T-E2E-12 |
| A-17 | Invariants, verify, recovery reports | `server/src/invariants.ts`, `scripts/verify.ts`, walker hooks | §7.12, §9.7 | `npm run verify` exit 0 after T1 |
| A-18 | Security hardening | api, sse, tests | §11 | A-T-SEC, A-T-ISO, A-T-NOEVAL |
| A-19 | (STRETCH) ADB adapter | `server/src/adapters/AdbGameAdapter.ts` | §16.3 | `GAME_ADAPTER=adb` lists devices; capture works on an emulator |

#### Track 2 (`t2/studio`, worktree `raidledger-t2`): game testbed, studio, templates, alert formatting

| ID | Title | Files | Spec | Acceptance |
|---|---|---|---|---|
| B-02 | Game state + rules | `mock/src/state.ts`, `mock/src/rules.ts`, `mock/src/prng.ts`, tests | §6.6, §6.7 | M-1, M-2, M-3, M-6, M-10 |
| B-03 | Game HTTP + ledger + chaos | `mock/src/server.ts`, `mock/src/ledger.ts`, `mock/src/chaos.ts`, `mock/src/hit.ts`, tests | §6.5, §6.8 | M-4, M-5, M-7, M-8, M-9, M-11 |
| B-04 | Renderer | `mock/src/render.ts`, `mock/test/render.test.ts`, `mock/test/fixtures/*` | §6.1–6.4 | M-R1..M-R4; frames look like a stylised CoC (village, base, battle) |
| B-05 | Shell + data layer | `web/src/App.tsx`, `router.ts`, `api.ts`, `sse.ts`, `components/StatusBar.tsx`, `vite.config.ts` | §8.5, §9.1, §9.2 | routes work; status bar live; SSE fallback works when the API is killed |
| B-06 | Builder | `web/src/builder/**`, `web/src/pages/BuildPage.tsx` | §9.3 | B-T-GRAPHUI; build T1 from an empty canvas by drag-and-drop in < 3 min; Lock & Queue navigates to the run |
| B-07 | Run board | `web/src/board/**`, `web/src/pages/RunPage.tsx`, `web/src/lib/derive.ts` | §9.1, §9.4 (1) | B-T-DERIVE; live highlighting during T1 |
| B-08 | Raids lens | `web/src/board/RaidsLens.tsx` | §9.4 (2) | numbers equal `/api/runs/:id` |
| B-09 | Time Machine | `web/src/timemachine/**` | §9.4 (3, 4) | the crash cut is visible after Judge Mode; overlays align with the frames |
| B-10 | Lab page | `web/src/lab/**`, `web/src/pages/LabPage.tsx` | §9.6 | every button calls its endpoint; the judge checklist ticks live |
| B-11 | Alerts + formatter | `server/src/alerts/discordFormat.ts`, `server/test/discordFormat.test.ts`, `web/src/alerts/**`, `web/src/pages/AlertsPage.tsx` | §9.8 | B-T-DISCORD; cards render |
| B-12 | Templates | `shared/templates/trophy-safe-dark-snipe.json`, `shared/templates/overnight-wall-dump.json` (T1 is written by A in A-02) | §10 | A-T-TEMPLATES |
| B-13 | Inspector extras | `web/src/builder/inspector/**` | §9.3 | pattern grid, script test, schedule modal working |
| B-14 | Polish | `web/src/**/*.css` | §9.1 | design critique: zero P0/P1 issues; contrast ≥ 4.5:1 |

### 14.4 File ownership and worktree isolation (prevents merge conflicts)

| Path | Owner |
|---|---|
| `shared/types.ts`, `shared/game-contract.ts`, `shared/graph.ts`, `shared/templates/dead-base-farmer.json` | **T1** |
| `shared/templates/*` (other files: `trophy-safe-dark-snipe.json`, `overnight-wall-dump.json`) | **T2** |
| `server/**` except `server/src/alerts/discordFormat.ts` and its test | **T1** |
| `server/src/alerts/discordFormat.ts`, `server/test/discordFormat.test.ts` | **T2** |
| `mock/**` | **T2** |
| `web/**` | **T2** |
| `scripts/**`, root configs, `package-lock.json`, `AGENTS.md`, `.agents/**` | **T1** (A-01 on `main`) |
| `README.md`, `docs/**` | T2 writes, T1 adds the architecture section, Nishanth reviews |

**Worktree isolation rules:**

1. **One branch per track.** Track 1 lives in `raidledger-t1` on `t1/engine`; Track 2 lives in `raidledger-t2` on `t2/studio`. The primary checkout `raidledger` stays on `main` and is used only for merges, gate checks and the demo.
2. **Agents edit only their own paths** (table above), even when the other track's file "obviously" needs a fix. They report it instead, and Nishanth routes it (§15.4).
3. **Agents never run** `git merge`, `git rebase`, `git pull`, `git push`, `git worktree`, `git checkout <other-branch>`, `npm install <pkg>` or anything that edits `package.json`/`package-lock.json`. They commit only on their own branch. Only Nishanth integrates.
4. **Separate runtime state.** Each worktree has its own `node_modules/` and `data/`. Track 1's long-running stack uses ports 4100/4110 (§4.5). Never point one track's stack at the other track's `data/`.
5. **Path guard before every merge** (in Git Bash on Windows, or any POSIX shell, from the primary checkout). Both commands must print **nothing**:

```bash
# Track 1 may not touch Track 2 paths
git diff --name-only main...t1/engine | grep -E '^(mock/|web/|server/src/alerts/discordFormat\.ts$|server/test/discordFormat\.test\.ts$|shared/templates/(trophy-safe-dark-snipe|overnight-wall-dump)\.json$)'
# Track 2 may touch only Track 2 paths (plus README/docs)
git diff --name-only main...t2/studio | grep -v -E '^(mock/|web/|server/src/alerts/discordFormat\.ts$|server/test/discordFormat\.test\.ts$|shared/templates/(trophy-safe-dark-snipe|overnight-wall-dump)\.json$|README\.md$|docs/)'
```

If a guard prints a path, revert that file on the offending branch and route the change through its owner before merging.

6. **Merge order at a gate:**
   1. `git merge --no-ff t1/engine`, then `git merge --no-ff t2/studio` (in the primary checkout on `main`).
   2. `npm ci && npm run typecheck && npm test` on `main`.
   3. Push.
   4. In each worktree: `git merge main` (Nishanth runs it), then `npm ci` if the lockfile changed.

   Track 1 merges first because it owns the contracts.

If a track needs a change in a file it doesn't own, it stops and reports the exact diff. Meanwhile it keeps working with a local stub inside its own files until the change lands through §15.4.

---

## 15. Working with coding agents

### 15.1 Ticket prompt template (paste this to your agent for each ticket)

```
You are implementing ticket <ID> of PRD.md (RaidLedger). Read AGENTS.md, then PRD sections <refs>.
Files you may create/modify: <list>. Do not touch any other file.
Contracts in shared/ are read-only for you unless the ticket says otherwise.
First write the tests listed in Acceptance, run them and see them fail; then implement until they pass.
Run: npm run typecheck && npm test (and the ticket's extra command).
Do not add dependencies. Do not upgrade versions. Do not rename anything defined in the PRD.
If the PRD is ambiguous or a library API differs from the PRD, STOP and report the exact question.
When done, print: files changed, tests added, commands run with results.
```

### 15.2 `AGENTS.md` (commit at the repo root exactly like this)

```markdown
# RaidLedger agent rules
- Source of truth: PRD.md. Sections 5–9 are contracts. Never rename enums, fields, routes, colours or coordinates.
- Stack is pinned (PRD §4.3). Never `npm install <pkg>@latest`. @xyflow/react stays 12.12.1 (v13 breaks our code).
- TypeScript strict. No `any` in exported types. zod schemas live in shared/types.ts.
- DB writes: only through server/src/repo.ts, inside withImmediateTx, never `await` inside a transaction.
- The worker sees the game ONLY via GET /health, GET /screen.png, POST /input/*, GET /ledger/:key, POST /device/restart-app.
  Worker-side code (worker.ts, engine/, adapters/, vision/, sandbox/) calls `/admin/` ONLY in engine/chaos.ts.
  The API proxy (api.ts) and scripts/verify.ts may call `/admin/`.
- Never use eval, new Function, node:vm or vm2. User scripts run only through server/src/sandbox.
- UI renders server data; it never invents engine state. Status = glyph + word + colour.
- Tests first for every ticket. A ticket is done when `npm run typecheck && npm test` is green.
- Touch only the files your ticket lists. Ownership: PRD §14.4.
- You run inside ONE git worktree: raidledger-t1 (branch t1/engine, A-* tickets) or raidledger-t2 (branch t2/studio, B-* tickets).
  Stay inside it. Never edit the other track's paths; report the needed diff instead.
- Commit only on your own branch. Never run git merge/rebase/pull/push/worktree/checkout of another branch.
  Never run `npm install <pkg>` or edit package.json / package-lock.json. Nishanth integrates at gates.
- Shared contracts (shared/types.ts, shared/game-contract.ts, shared/graph.ts) are edited only by the Track 1 agent.
- If something in the PRD seems wrong or a library behaves differently than written: stop and ask. Do not improvise.
```

### 15.3 Shared agent skills (`.agents/skills/`, committed on `main` in A-01, so both worktrees have them)

| Skill | Source | Used by | Why |
|---|---|---|---|
| React Flow 12 rules | `npx skills add framara/react-flow-skill` (reviewed against `@xyflow/react` 12.12.0; matches our 12.x pin) | Track 2 (Track 1 when touching the canvas) | Custom nodes and edges, handles, controlled flow, Playwright patterns |
| impeccable | `npx impeccable install` (repo `github.com/pbakaus/impeccable`) | Track 2 | Design critique / polish / audit passes in B-14 |
| Trail of Bits skills | `github.com/trailofbits/skills` (insecure-defaults, differential-review, static-analysis) | Track 1 + Nishanth's review at H18 | Security review at H18 (SEC checklist) |
| superpowers | `github.com/obra/superpowers` (TDD, plan execution) | both tracks | Test-first discipline for the ticket loop |
| DBOS agent skills | `npx skills add dbos-inc/agent-skills` | Track 1 (reading only) | Durable-workflow concepts reference |

If an installer asks for a scope or location, choose **project**. Then confirm that the skill exists at `.agents/skills/<name>/SKILL.md` (frontmatter `name` + `description`; the name must equal the folder name) and commit it. The agent session in each worktree must be configured to read that worktree's `AGENTS.md` and `.agents/skills/`.

### 15.4 Change control

A contract change is anything in §5–§9 or in `shared/types.ts`, `shared/game-contract.ts` or `shared/graph.ts`.

1. The requesting agent (usually Track 2) stops and reports the exact diff it needs. It keeps working on a local stub in its own files.
2. Nishanth decides. If accepted, he gives it to the **Track 1** agent as a mini-ticket ("contracts v1.x: <diff>"). Track 1 commits it on `t1/engine` with `npm run typecheck && npm test` green.
3. Nishanth runs the path guard (§14.4), merges `t1/engine` into `main` (a contract hotfix, which is allowed between gates), pushes, and runs `git merge main` in `raidledger-t2`. The target is within 15 minutes of the request.
4. Nishanth announces "contracts v1.x" to both agents in their sessions. Track 2 removes its stub.

Allowed without asking: CSS, copy text that is not a status word, test additions, internal helpers inside your own track's files.

---

## 16. Demo, cut-list, stretch, risks

### 16.1 Three-minute demo script

**Setup before judging:**

- `npm run demo:fresh` in terminal 1 and `npm run dev:web` in terminal 2.
- Browser at `/build/dead-base-farmer`; a second tab at `/lab`.
- Phone on the Discord channel.
- Terminal 3 open at the repo, for `npm run verify`.

| Time | Do | Show | Say |
|---|---|---|---|
| 0:00–0:20 | — | Build page with T1 | "Farming bots die silently on 'Connection Lost' or click blindly. We built an engine you can kill, and it still never repeats an irreversible action." |
| 0:20–0:55 | Click the Condition, then the Deploy grid, then the Guardrails panel; press **Lock & Queue** | Yes/No handles, loop arcs, 12×12 pattern, gem lock, version hash | "Six blocks from the problem statement. Lock & Queue freezes the graph and its guardrails into a hashed version. Edits never touch a running raid." |
| 0:55–1:25 | Run page, Board lens | Nodes light up, spectator frame, the low-loot base → Next, the raid ledger filling, Discord ping on raid 1 | "The engine sees only pixels. Every tap is checked against the classified screen first." |
| 1:25–2:15 | During raid 4: Lab → **Judge Mode** (or let a judge Ctrl+C the server window, or press Network down) | Status bar: server PID gone → boot #2 → new worker PID, epoch +1 · breaker OPEN, "0 taps while offline" · popup reload · `INTENT_RECONCILED: APPLIED via LEDGER` · `RAIDS_REUSED 1–3` | "We just killed the server and the network after the troops were sent but before we checkpointed. On restart we don't trust memory or retry blind: we read the screen and the game's ledger. The battle happened, so we harvest it and move on." |
| 2:15–2:40 | Invariants panel; terminal: `npm run verify` | 8/8 ✓, raids 1–3 once, 1 battle per raid, 0 gems | "That's not a log line. It's a cross-check between our database and the game's own records." |
| 2:40–3:00 | Time Machine: scrub to the red SIGKILL cut; Lab → Red Team → Run all | Before/after frames with OCR boxes; 11/11 PASS, worker PID unchanged | "Step-by-step replay with the exact pixels we acted on. And user scripts run in a WebAssembly sandbox: infinite loops, memory bombs and escape attempts all contained." |

**If something breaks on stage:**

1. Press F5: the UI rehydrates from SSE + REST.
2. If the worker doesn't come back, use Lab → Start worker.
3. If the UI is unusable, run `npm run judge` in a terminal, which runs the full kill scenario and `verify`.
4. As a last resort, play the backup video.

### 16.2 Cut-list

Cut in this order if behind at G3 or G4:

1. ADB adapter (A-19)
2. dagre "Tidy layout"
3. Schedule modal UI (keep the API + test)
4. T3 template
5. Raids bar chart
6. Raw lens
7. Recovery Report markdown (keep the event + outcome sentence)
8. Run export

**Never cut:**

- intent protocol + reconcile
- guardian + boot recovery
- breaker
- FSM popups
- sandbox + red team
- guardrail gate
- Judge Mode + Invariants + `verify`
- Time Machine frames
- SSE live board
- Lock & Queue
- T1 + T2

### 16.3 Stretch (only after G4)

- **S-1 Two-laptop mode** (Track 2 + Track 1, about 45 min; needs a second laptop, for example a borrowed or spare machine with Node 22 and a clone of `main`). Run the game on the second laptop with `BIND_HOST=0.0.0.0 MOCK_PORT=4010` and set `MOCK_URL=http://<second-laptop-ip>:4010` on the engine laptop (both on one phone hotspot). Pulling Wi-Fi on either laptop then **really** disconnects the game. This needs no code change beyond the env vars; test it at G4 and allow the port through the firewall.
- **S-2 ADB adapter** (A-19): `@devicefarmer/adbkit@4.2.1`. Use `adb exec-out screencap -p` semantics for capture and `input tap x y` for taps; scale coordinates from 960×540 to the device resolution; `lookupIntent` returns `{supported:false}` (the screen is the only oracle; reconcile uses the SCREEN rows). Demo only the device list + one capture, and **never against a real Clash of Clans account** (Supercell ToS).
- **S-3** CodeMirror for the script editor; a dagre tidy button.

### 16.4 Risks

| Risk | Likelihood | Mitigation | Owner (track) |
|---|---|---|---|
| Windows: the orphaned worker survives a server kill | Medium | IPC disconnect + parent-PID check; epoch fencing makes it harmless anyway; test at G3 | T1 |
| Windows: `process.kill(pid,'SIGKILL')` on another PID | Low | Node docs: SIGKILL force-terminates on Windows; verify at G3 | T1 |
| React Flow 13 docs or snippets copied by an agent | High | Exact pin + AGENTS.md rule + react-flow skill pinned to v12 | T2 |
| Anti-aliasing breaks anchors or OCR | Low | Integer rects, sampling centres, tolerance ±24, M-R tests | T2 |
| SSE buffered by the Vite proxy | Medium | proxyRes header fix + 5 s polling fallback | T2 |
| QuickJS behaviour differs on Windows | Low | S1–S11 run on the demo laptop at G4 | T1 |
| Venue has no internet | High | Everything local; Discord alerts degrade to LOCAL_ONLY + inspector | — |
| Running out of time | Medium | Gates + cut-list; never-cut list protects 35% + 20% | Nishanth (both tracks) |

---

## 17. Judge Q&A (prepared answers)

**"You didn't use Postgres + Redis/BullMQ."**
They're recommended, and we chose against them on purpose. Our queue, lease, cursor, step checkpoint, event log and alert outbox commit in **one** SQLite transaction, so there is no window in which a kill can leave the queue and the database disagreeing. WAL with `synchronous=FULL` is durable across power loss per SQLite's docs. There's also no database server to kill. All SQL is in one repository module, so a Postgres port with `FOR UPDATE SKIP LOCKED` is a module swap when you need multiple machines.

**"What if it crashes between the tap and the checkpoint?"**
That's the `INTENT` state. We write the intent with a deterministic key *before* tapping. After a crash we never re-tap blind: we read the live screen and ask the game's ledger by key. The result is APPLIED (harvest it), NOT_APPLIED (re-send with the same key, which the game dedupes anyway) or AMBIGUOUS (stop and ask a human). Judge Mode demonstrates exactly this window.

**"Is the screen inspection real?"**
Yes. The worker gets PNG bytes only. It classifies the screen from anchor pixels, OCRs digits from a bitmap font, and detects freezes with a perceptual hash. The same `GameAdapter` interface has an ADB implementation for emulators.

**"Why not the real game?"**
Supercell's terms prohibit bots and automation software, and Supercell has publicly said bot accounts get permanently banned. A live game also needs internet, so a network cut would test Supercell's servers, not our engine. A deterministic testbed makes every crash test reproducible.

**"Can a user script escape or hang the engine?"**
It runs in QuickJS compiled to WebAssembly, in a fresh instance per evaluation with no host functions at all. It has a 200 ms deadline, memory limits (a 16 MiB runtime cap inside a 64 MiB WASM ceiling) and a 256 KiB stack. We measured that 512 KiB was unsafe, so we don't use it. It can only return a verdict, and errors fail closed to "don't attack". The red-team panel runs 11 attacks live. Taps go through a separate guardrail gate that the sandbox can't reach.

**"Why not isolated-vm?"**
It's a native V8 addon, so it needs a native build on the judging laptop. It also had a critical sandbox-escape advisory in 2026 (GHSA-864f-rcv7-6rh4, fixed in 6.2.0/7.0.1). A WASM boundary gives us isolation without native code.

**"How is this different from n8n?"**
n8n's docs describe detecting interrupted executions and marking them crashed. We resume the same run from the exact step, after checking the screen, without repeating irreversible actions, and we prove it with cross-checked invariants.

**"What happens to alerts when the internet is down?"**
They're written to a transactional outbox in the same commit as the step. The inspector shows them queued, and they deliver with retry when the network returns.

---

## 18. Verification log and assumptions

**Verified on 4 Dec 2026** (by running code or querying the npm registry while writing this PRD):

| Claim | How it was verified |
|---|---|
| npm versions in §4.3 | `npm view` against the registry |
| QuickJS 0.32.0: `newVariant(..., { wasmMemory })` exists | Read the shipped `index.d.ts` (`CustomizeVariantOptions.wasmMemory`) |
| QuickJS: `while(true){}` interrupted at 201 ms; string and array memory bombs → `out of memory` at a 16 MiB limit; constructor escape → `'process' is not defined`; `require/fetch/setTimeout/process` all undefined | Ran the scripts |
| QuickJS: 512 KiB max stack → host `RangeError` + runtime abort; 64/128/256 KiB → clean guest `stack overflow`; a fresh module loads in 5–40 ms | Ran the scripts |
| The exact §7.8 guest prelude + red-team scripts S1–S11 + the T2 script produce the expected results (S1 interrupted at 199 ms, S2 OOM, S3 `InternalError: stack overflow`, S7 output 10,000,050 chars → `OUTPUT_TOO_LARGE`, host `({}).polluted` undefined after S6) | Ran the scripts |
| resvg 2.6.2: 960×540 SVG → PNG; digits drawn as 6 px rects decode exactly by sampling cell centres; ~75 ms per render after the first | Ran the scripts |
| croner 11.0.1: `new Cron(expr,{paused:true}).nextRun()` and `.nextRuns(n)` work | Ran the script |
| Node (Linux): a child spawned with IPC receives `disconnect` within ~1 ms when the parent is SIGKILLed | Ran the script |
| Round-1 facts (schema, `withImmediateTx`, fencing, supervisor spawn, Vite proxy, router, `cors()` open, `app.listen(port)`) | Read the StepLedger source at `dae7191` |

**From the research report, not re-run here:**

- React Flow 13 breaking changes (official migration guide).
- isolated-vm advisory GHSA-864f-rcv7-6rh4.
- Supercell ToS and bans statements.
- n8n "crashed" status docs.
- Discord embed limits and rate-limit guidance.
- The agent-tool skill folder conventions (`.agents/skills/`, `AGENTS.md`).
- The skill repos' install commands.

**Unverified; check during the build:**

1. Windows IPC-disconnect and `process.kill(pid,'SIGKILL')` behaviour (A-11, gate G3).
2. QuickJS limits on Windows (G4).
3. That reusing Round-1 code is allowed by the organisers (H0).
4. The exact behaviour of each skill installer.
5. That the venue network allows Discord. If it doesn't, alerts stay LOCAL_ONLY, which is by design.

---

## 19. Glossary

- **Checkpoint:** the committed `step_executions` row with status COMPLETED; never re-executed.
- **Intent:** the `action_intents` row written before an irreversible tap.
- **Reconcile:** deciding the fate of an open intent from the screen + game ledger.
- **Epoch / fencing:** a lease generation number; writes from an older epoch are rejected.
- **Breaker:** the circuit breaker that stops all game actions while the network is down.
- **Guardian:** the top-level process that restarts the server and the game.
- **Fixate / Lock & Queue:** publish an immutable, hashed version of the workflow and its guardrails, then queue runs of it.
- **Judge Mode:** the one-click scripted catastrophe during raid 4.
