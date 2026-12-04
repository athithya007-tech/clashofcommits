# RaidLedger

**Unbreakable Clash of Clans Visual Raid Automation Engine**

> *Sense before every act. One atomic commit per step. Kill anything.*

RaidLedger is a local-first, n8n-style visual workflow engine for Clash of Clans farming routines built to survive process kills, engine restarts, network cuts, and unexpected game popups without ever duplicating an irreversible action or spending a single gem.

Players drag workflow blocks (`Verify Army` → `Search` → `Loot Condition` → `Deploy Pattern` → `Return & Retrain` → `Wall Dump` → `Loop ×10`), lock the graph and guardrails into an immutable, content-hashed version, and queue it. Every step is checkpointed atomically in SQLite WAL, and every tap is verified against live screen pixels before it is sent.

---

## Problem & Core Guarantees (L1–L5 Survival)

Traditional farming bots click blind and die silently on `"Connection Lost"`, reload popups, or process restarts—re-running finished raids, double-training troops, or tapping through gem confirmation prompts. RaidLedger is engineered to survive five kill levels with **zero duplicate battles, trains, or wall upgrades** and **`0` gems spent**:

| Kill Level | Fault / Chaos Action | Survival Mechanism | Proof Shown |
|---|---|---|---|
| **L1 — Worker death** | `SIGKILL` on the worker PID | Supervisor auto-respawns the worker (1 s); lease TTL (4 s) expires and a new worker reclaims at `lease_epoch + 1`. Stale workers are fenced on every write. | New worker PID, `epoch + 1`, `LEASE_RECLAIMED`, Recovery Report |
| **L2 — Server / engine restart** | `SIGKILL` on the API/server PID (or full Ctrl+C restart of `npm run demo`) | **Guardian** (`scripts/guardian.ts`) restarts the server with backoff (0.5 s → 5 s). Orphaned workers self-terminate on IPC disconnect. Boot recovery releases stale leases; `npm run demo` **never** wipes `data/`. | New server PID, `bootCount + 1`, `SERVER_BOOTED`, `RAIDS_REUSED` |
| **L3 — Power loss** | Hard host crash | SQLite WAL with `synchronous=FULL` fsyncs every committed transaction before acknowledging a step. | Run resumes from exact persisted cursor on next `npm run demo` |
| **L4 — Network cut** | `NETWORK_DOWN` (503 / timeout) or game disconnect | Circuit breaker opens after 3 `TRANSIENT_NETWORK` errors, putting the run into `WAITING (NETWORK)` with its **retry budget frozen** and **zero taps sent** while probing `/health` with jittered backoff. | Breaker `OPEN → HALF_OPEN → CLOSED`, `0 taps while offline` |
| **L5 — Game UI faults** | `CONNECTION_LOST`, `RELOAD_POPUP`, `EMULATOR_FREEZE`, `GEM_POPUP_TRAP`, `LOW_LOOT_STREAK` | Screen FSM playbook dismisses popups, dHash detects frozen frames and calls `/device/restart-app`, `GEM_CONFIRM` is hard-blocked (`GEM_CANCEL` tapped), and skip/trophy guardrails abort safely. | Time Machine before/after frames, `GUARDRAIL_BLOCKED`, `gemsSpent = 0` |

---

## Architecture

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

> **Strict isolation contract:** The worker learns game state **only** from `GET /screen.png` pixels (plus `GET /ledger/:key` during reconciliation) and sends taps via `POST /input/*`. Worker-side code never reads game state from `/admin/` (enforced statically by test `A-T-ISO`).

---

## Key Technical Pillars

1. **Single-File Atomic Durability (`data/engine.db`)**
   - Queue (`workflow_runs`), lease & monotonic `lease_epoch` fencing, durable cursor (`cursor_node_id`, `raid_index`, `search_attempt`, `consecutive_skips`), step checkpoints, `action_intents`, `execution_events`, and Discord `webhook_deliveries` all commit in **one** SQLite `BEGIN IMMEDIATE` transaction (`journal_mode=WAL`, `synchronous=FULL`).
   - Every fenced write verifies `lease_owner = me AND lease_epoch = myEpoch`, preventing split-brain zombie workers.

2. **Intent → Act → Confirm Reconciliation Protocol**
   - Every step has a deterministic `stepKey = ${runId}/r${raidIndex}/s${searchAttempt}/${nodeId}`.
   - Every irreversible game action (`BATTLE_START`, `TRAIN`, `WALL_UPGRADE`) is persisted in `action_intents` with `intentKey = ${runId}/r${raidIndex}/s${searchAttempt}/${nodeId}/a${n}` **before** the tap is sent (and forwarded in the `Idempotency-Key` HTTP header).
   - If the worker or server dies between tapping and checkpointing, the next worker reconciles the open `INTENT` against the live screen and `GET /ledger/:key` (`APPLIED`, `NOT_APPLIED`, or `AMBIGUOUS`) instead of tapping blind.

3. **Pixel-Only Vision (`server/src/vision/`)**
   - **Anchor Classifier:** Samples 5×5 mean RGB patches (±24 per channel) over reserved sRGB anchor pads across 9 screens (popups evaluated first).
   - **Bitmap Digit OCR:** Decodes 14 HUD/loot/result regions from crisp 3×5 (6×6 px cell, 24 px advance) integer bitmap glyphs.
   - **Freeze Detection:** Computes 64-bit dHash on each frame; identical hashes across ≥1.5 s while expecting progress trigger `POST /device/restart-app`.

4. **QuickJS-in-WASM Sandbox & Unbypassable Guardrail Gate**
   - Custom `script_condition` nodes run inside a fresh **QuickJS WebAssembly** instance (`quickjs-emscripten-core@0.32.0` + `@jitl/quickjs-wasmfile-release-sync@0.32.0`) with **zero host globals**, a **200 ms** interrupt deadline, **16 MiB** runtime memory cap (inside a **64 MiB** WASM ceiling), and **256 KiB** max stack size. Errors fail closed to `no`.
   - Every tap passes through `ActionExecutor`, enforcing run-snapshotted guardrails: locked `zeroGemSpend`, locked `requireScreenAssertion`, `minTrophyFloor`, `maxRaids`, `maxConsecutiveSkips`, `maxRunMinutes`, `maxTapsPerSecond`, and forbidden-target blocking (`GEM_CONFIRM`, `BATTLE_SURRENDER`).

5. **8 Cross-Checked Invariants (`npm run verify`)**
   - Cross-checks `data/engine.db` directly against the game testbed's independent `data/mock.db` via `/admin/evidence`:
     - `I1_RAIDS_ONCE` — completed raids are unique and contiguous from `1`
     - `I2_BATTLE_PER_RAID` — exactly 1 game battle per completed raid
     - `I3_NO_DUP_IRREVERSIBLE` — 1:1 mapping between `APPLIED` intents and game effects
     - `I4_ZERO_GEMS` — game `gemsSpent == 0` and engine Σ `gems_spent == 0`
     - `I5_NO_REEXEC` — ≤ 1 `STEP_COMPLETED` transition per `step_key`
     - `I6_WALLS_MATCH` — engine `walls_upgraded` equals game wall upgrades
     - `I7_EPOCH_MONOTONIC` — `lease_epoch` is non-decreasing across event order
     - `I8_NO_TAP_WHILE_OPEN` — `0` `TAP_SENT` events while the circuit breaker is `OPEN`

---

## Quickstart & Commands

**Prerequisites:** Node.js **22.13+** (see `.nvmrc`).

```bash
npm ci
npm run demo:fresh   # terminal 1: resets data/, starts Guardian (game :4010 + server :4000 + worker)
npm run dev:web      # terminal 2: starts RaidLedger Studio on http://localhost:5173
```

| Command | Description |
|---|---|
| `npm ci` | Clean install of exact pinned dependencies across `server`, `mock`, and `web` |
| `npm run demo:fresh` | Runs `scripts/reset.ts` then starts Guardian (`scripts/guardian.ts`) on `:4010` + `:4000` |
| `npm run demo` | Starts Guardian without resetting `data/` (resumes interrupted runs from SQLite WAL) |
| `npm run dev:web` | Starts RaidLedger Studio Vite dev server on `:5173` |
| `npm run dev` | Runs `demo` + `dev:web` concurrently in one terminal |
| `npm run reset` | Deletes `data/engine.db*`, `data/mock.db*`, `data/frames/*` and seeds `shared/templates/*.json` |
| `npm run judge` | Runs the full headless Judge Mode crash + network-cut scenario and verifies all 8 invariants |
| `npm run verify` | Audits `data/engine.db` vs game `/admin/evidence` against `I1`–`I8` (exit code `0` = all pass) |
| `npm test` | Runs Vitest suites across `server` and `mock` |
| `npm run typecheck` | Runs strict TypeScript checks across `server`, `mock`, and `web` |

### Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `API_PORT` | `4000` | Server HTTP/SSE port |
| `MOCK_PORT` | `4010` | Game testbed HTTP port |
| `MOCK_URL` | `http://127.0.0.1:4010` | Game testbed URL used by the worker & API proxy |
| `DATA_DIR` | `<repo>/data` | Runtime directory for `engine.db`, `mock.db`, `frames/`, `guardian.json` |
| `DEMO_PACE` | `fast` | Game timer speed: `fast` (demo) or `normal` |
| `GAME_ADAPTER` | `mock` | Adapter backend (`mock`; optional `adb` stretch adapter) |
| `DISCORD_WEBHOOK_URL` | *(unset)* | Optional Discord webhook URL (if unset, alerts stay in `LOCAL_ONLY` inspector) |
| `BIND_HOST` | `127.0.0.1` | Bind address (`0.0.0.0` for two-laptop game testbed mode only) |

---

## 3-Minute Demo & Judge Mode Walkthrough

1. **Build & Lock (`0:00–0:55`)** — Open `/build/dead-base-farmer` (Template T1: *Dead-Base Farmer ×10*). Inspect the Loot Condition (`gold+elixir > 800k & dead base`), 12×12 Deploy Pattern grid, and locked Guardrails (`zeroGemSpend`, `requireScreenAssertion`), then click **Lock & Queue** to freeze an immutable hashed version and start the run.
2. **Live Execution (`0:55–1:25`)** — Watch the Run Board light up over SSE alongside the live spectator PNG stream. Low-loot bases take the `no → Click Next` loop; matching dead bases deploy, harvest loot, retrain, and dump excess gold into walls.
3. **Judge Mode Chaos (`1:25–2:15`)** — In `/lab`, trigger **Judge Mode** (or run `npm run judge` headlessly). At the worst possible window—Raid #4 `deploy_pattern`, **after** the battle tap is accepted by the game and **before** the engine checkpoints—the engine triggers an 8 s `NETWORK_DOWN` and `SIGKILL`s the server process:
   - Guardian restarts the server (`boot #2`); the orphaned worker exits and a new worker reclaims at `epoch + 1`, logging `RAIDS_REUSED [1,2,3]`.
   - The circuit breaker opens (`0 taps while offline`) until the network recovers, the Screen FSM dismisses `CONNECTION_LOST`, and `reconcile()` confirms the battle `APPLIED` via `LEDGER`—harvesting the result without re-deploying and finishing Raids 5–10.
4. **Proof & Isolation (`2:15–3:00`)** — Check the Invariants panel (`8/8 ✓`), run `npm run verify` in a terminal, scrub Time Machine to the red `SIGKILL` cut to inspect before/after PNG frames with OCR boxes, and run the 11-attack QuickJS **Red-Team** suite (`S1`–`S11`, worker PID unchanged).

---

## Architecture FAQ

**Why SQLite WAL instead of Postgres + Redis/BullMQ?**
Queue, lease, cursor, step checkpoint, event log, and alert outbox commit inside **one** SQLite `BEGIN IMMEDIATE` transaction—eliminating the crash window between a Redis ack and a Postgres write. With `journal_mode=WAL` and `synchronous=FULL`, committed steps survive hard kills and power loss with zero external daemon to manage. All SQL lives behind `server/src/repo.ts`, so swapping to Postgres (`FOR UPDATE SKIP LOCKED`) is isolated to a single module.

**What happens if the engine crashes between the tap and the checkpoint?**
Before any irreversible tap, the worker commits an `action_intents` row (`status = 'INTENT'`) with a deterministic `intentKey`. On recovery, the new worker never taps blind—it reads the live screen and queries `GET /ledger/:key` to resolve the intent as `APPLIED` (harvest result, no re-tap), `NOT_APPLIED` (retry safely with the same `Idempotency-Key`), or `AMBIGUOUS` (halt in `NEEDS_ATTENTION` for operator resolution).

**Why QuickJS-in-WASM instead of `isolated-vm`?**
`isolated-vm` is a native C++ V8 addon requiring platform toolchains on Windows and had a critical sandbox-escape advisory in 2026 (GHSA-864f-rcv7-6rh4). QuickJS compiled to WebAssembly runs cleanly on any OS with zero native build, a strict WASM memory boundary, zero host functions, a 200 ms interrupt deadline, and a verified 256 KiB stack ceiling.

**Why a deterministic mock game testbed instead of live Clash of Clans?**
Supercell's Terms of Service prohibit bots and automation software and enforce permanent bans on bot accounts. A live game also depends on external internet servers, making mid-raid network-cut tests non-reproducible. Our testbed serves real 960×540 PNG frames and accepts pixel taps behind the `GameAdapter` interface, so the engine's pixel-only vision and recovery guarantees are tested deterministically.
