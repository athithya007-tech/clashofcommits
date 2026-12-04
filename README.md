<div align="center">

<img src="docs/assets/banner.svg" alt="RaidLedger — Raid Day: 10 raids queued, raid 4 auto-recovered after a connection loss, 0 gems spent" width="100%"/>

# RaidLedger

### The unbreakable, n8n-style visual raid automation engine for Clash of Clans–style farming

**Build the raid loop on a canvas. Lock it. Pull the plug mid-raid. It finishes the job and never spends a gem.**

[![Problem](https://img.shields.io/badge/Track-Web%20%26%20Applications-f2a90f?style=for-the-badge)](#-the-problem)
[![Tests](https://img.shields.io/badge/tests-321%20passing-5ea814?style=for-the-badge)](#-proof-tests--invariants)
[![Invariants](https://img.shields.io/badge/invariants-I1%E2%80%93I8%20green-5ea814?style=for-the-badge)](#-proof-tests--invariants)
[![Gems](https://img.shields.io/badge/gems%20spent-0%20(locked)-1fae4a?style=for-the-badge)](#-safety--isolation-20)

![Node](https://img.shields.io/badge/Node-22-339933?logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![React Flow](https://img.shields.io/badge/React%20Flow-12-FF0072)
![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?logo=sqlite&logoColor=white)
![QuickJS](https://img.shields.io/badge/QuickJS-WASM%20sandbox-b11ec6)
![SSE](https://img.shields.io/badge/live-SSE-2f9be0)

[The problem](#-the-problem) ·
[Raid #4 story](#-the-judging-scenario-raid-4-walkthrough) ·
[Judging criteria](#-how-raidledger-scores-against-the-judging-criteria) ·
[Architecture](#-architecture) ·
[Quickstart](#-quickstart) ·
[Judge Mode](#-judge-mode--try-to-break-it) ·
[Proof](#-proof-tests--invariants)

</div>

---

## 🏰 The Problem

> **Web & Applications: *Unbreakable Clash of Clans Visual Raid Automation Engine***
>
> Farming resources, running back-to-back raids, retraining armies and keeping builders busy while offline is
> repetitive. Click-macros and fragile scripts **break the moment the game disconnects**, shows a *Connection Lost*
> or *Reload* popup, finds a low-loot base, or the host/emulator restarts. They either die silently or **click
> blindly, wasting troops and trophies**. Players need an **n8n-style visual workflow engine** to design, lock in
> and queue multi-raid routines that **recover automatically** and run reliably while they are offline.

**Evaluation:** *judges cut connections and restart the engine in the middle of a raid queue.*

RaidLedger was built around that test. Every step is a durable checkpoint, every irreversible tap is an
idempotent intent, and every recovery is checked by eight invariants you can run yourself.

---

## ⚔️ The Judging Scenario: Raid #4 Walkthrough

The player wires the six blocks from the problem statement before going offline. The **Dead-Base Farmer ×10**
template ships with exactly this graph:

```mermaid
flowchart LR
  A["🛡️ Verify Army<br/>& Spells"] --> B["🔍 Search<br/>for Match"]
  B --> C{"💰 Gold + Elixir > 800k<br/>& Dead Base?"}
  C -- No --> N["⏭️ Click Next"] --> C
  C -- Yes --> D["⚔️ Deploy Saved<br/>Pattern"]
  D --> E["🏠 Return Home<br/>& Retrain"]
  E --> W["🧱 Dump Loot<br/>into Walls"]
  W --> L{"🔁 Loop<br/>10 raids"}
  L -- next raid --> A
```

**What happens when the network drops and the server is killed during Raid #4:**

| t | Event | What RaidLedger does |
|---|---|---|
| Raids 1–3 | ✅ Completed | Each step committed to SQLite (WAL, `synchronous=FULL`) *before* the next one starts |
| Raid 4 · Deploy | 📝 Intent recorded | `r4/deploy` intent key written **before** the tap is sent |
| Raid 4 | ⚡ **Wi-Fi drops** | Circuit breaker opens → run goes `WAITING/NETWORK` → **zero taps while offline** (I8) |
| Raid 4 | 💀 **Server SIGKILLed** | Guardian restarts the API; boot recovery reclaims the lease with a higher **fencing epoch** |
| Raid 4 | 🔎 Reconcile | Asks the game ledger / reads the screen: *did that battle happen?* → `APPLIED` → **not re-deployed** |
| Raid 4 | 🪟 *Reload* popup | Screen FSM classifies the frame, taps **Reload**, re-asserts the expected screen |
| Raids 4–10 | ▶️ Resume | Raids 1–3 are **reused, not replayed**; the run finishes 10/10 |
| End | 🧾 Recovery Report | `I1–I8` all green, 0 gems, one battle per raid, Discord alert sent |

---

## 🏆 How RaidLedger Scores Against the Judging Criteria

### 💥 Crash & Disconnect Survival (35%)

| Failure the judges can cause | Survival mechanism | Code |
|---|---|---|
| Kill the **worker** (SIGKILL) | Lease + heartbeat; supervisor respawns; run reclaimed with `lease_epoch + 1` | `server/src/supervisor.ts`, `server/src/repo.ts` (`claimRun`) |
| Kill the **server** | Guardian process restarts it; boot recovery requeues orphaned runs | `scripts/guardian.ts`, `server/src/boot.ts` |
| **Network drop** | Per-run circuit breaker, jittered `/health` probes, half-open check; step re-runs at the *same* attempt | `server/src/engine/breaker.ts` |
| **Connection Lost / Reload** popups, app freeze | Pixel screen FSM with a recovery table; frozen-frame detection → app restart | `server/src/engine/fsm.ts` |
| Crash **between tap and checkpoint** | Intent → Act → Confirm: stable intent keys reconciled via ledger or screen, never re-tapped | `server/src/engine/executor.ts` |
| Stale worker after takeover | Every write is **fenced** by lease epoch inside one `BEGIN IMMEDIATE` transaction | `server/src/repo.ts` |
| Schedule due while offline | Durable cron: fires **exactly once** on recovery (dedupe key) | `server/src/scheduler.ts` |

### 🧩 Visual Builder & Raid Logic (25%)

- **n8n-style canvas** built on React Flow: drag from a palette of **14 node kinds** (`trigger`, `read_village`,
  `verify_army`, `train_army`, `search_match`, `condition`, `script_condition`, `click_next`, `deploy_pattern`,
  `return_home`, `wall_dump`, `delay`, `loop`, `notify`).
- **Conditional branches** on loot, dead base, trophies, army readiness and storage caps, plus **multi-raid loops**,
  **delays** and **saved deployment patterns**.
- **Lock & Queue** publishes an immutable, content-hashed version; runs execute that frozen snapshot.
- **Scheduling** with cron and a next-3-fires preview; live validation shared by the server and the UI.
- Code: `web/src/pages/BuildPage.tsx`, `web/src/builder/*`, `shared/graph.ts`, `shared/templates/`

### 🛡️ Safety & Isolation (20%)

| Guardrail | Default | Enforcement |
|---|---|---|
| **Zero-gem lock** | always on (`z.literal(true)`) | Gem popups are cancelled; any gem spend aborts the run |
| Screen assertion before every tap | always on | No blind clicks: the executor taps only on the expected screen |
| Max raids | 10 (1–25) | Loop guard |
| Min trophy floor | 1800 | Checked before every search and deploy |
| Max consecutive skips | 15 | Prevents endless *Next* loops |
| Max taps/sec · max run minutes | 5 · 60 | Rate limiter · run deadline |

**Script sandbox:** user loot and targeting snippets run in **QuickJS compiled to WebAssembly**, with a fresh module
per evaluation, a **200 ms** deadline, a **16 MiB** heap, a **256 KiB** stack and **no host globals** (no `require`, `fetch`,
`process`, timers or engine handles). Faulty scripts **fail closed** (`verdict = no`) and never crash the engine.
An **11-case red team** covers infinite loops, memory bombs, recursion, prototype pollution and constructor
escapes, and runs in CI and from the Lab page. → `server/src/sandbox/*`

### 🔬 Debugging, Logs & Templates (20%)

- **Live Run Board:** the node graph lights up running, retried, paused and blocked steps over SSE (with `Last-Event-ID` replay).
- **Step-by-step replay** with before/after **screenshots** and a **Vision X-Ray** overlay of what the classifier and OCR saw.
- **Raid-by-raid ledger** of loot, trophies, stars, skips and walls, plus recovered-raid badges.
- **Recovery Reports**: an incident card per outage (downtime, reused raids, reconciled intents, popups handled).
- **Fault Lab and Judge Mode** in the UI; **Discord webhook alerts** with retries, backoff and rate-limit handling.
- Code: `web/src/pages/{RunPage,RunsPage,LabPage,AlertsPage}.tsx`, `server/src/alerts/outbox.ts`

---

## 🗺️ Architecture

```mermaid
flowchart LR
  UI["🖥️ Studio UI<br/>React + React Flow · :5173"] -- "REST + SSE" --> API
  subgraph ENGINE["🛡️ Guardian → Express API :4000"]
    API["API · Scheduler · Discord Outbox"] --> SUP["Supervisor"]
    SUP --> W["⚙️ Worker<br/>Walker · Executor · FSM · Breaker"]
    W --> QJS["🧪 QuickJS / WASM sandbox"]
    API --- DB[("🗄️ SQLite WAL · engine.db")]
    W --- DB
  end
  W --> GA["🎮 GameAdapter<br/>pixels + taps only"]
  GA -- "/health · /screen.png · /input/* · /ledger/:key" --> GAME["🏰 Deterministic raid testbed :4010<br/>chaos: network drop · popups · freeze"]
```

<details>
<summary><b>Intent → Act → Confirm (why an irreversible tap can never happen twice)</b></summary>

```mermaid
sequenceDiagram
  participant W as Worker
  participant DB as engine.db
  participant G as Game
  W->>DB: INSERT intent r4/deploy (INTENT)
  W->>G: POST /input/battle {intentKey}
  Note over W: 💀 crash here
  W->>DB: (new worker, epoch+1) find open intent
  W->>G: GET /ledger/r4/deploy
  G-->>W: applied ✔
  W->>DB: intent APPLIED (source LEDGER) — no second tap
```
</details>

<details>
<summary><b>Why this stack instead of the suggested one</b></summary>

| Suggested | We chose | Why |
|---|---|---|
| PostgreSQL + Redis/BullMQ | **SQLite WAL** + fenced leases | One crash-safe file and atomic step + event commits; nothing extra for judges to install or kill |
| isolated-vm | **QuickJS → WASM** | No native addon; hard memory, stack and time limits; zero host surface |
| ADB + OpenCV/Tesseract on an emulator | **Deterministic testbed** served as PNG frames + taps, with a pure-TS classifier, OCR and dHash | Reproducible chaos for judging; same contract as a device (`GameAdapter`), so an ADB adapter can drop in |
| WebSockets | **SSE** with replay | One-way live updates that resume after reconnect |
</details>

---

## 🚀 Quickstart

> Requires **Node ≥ 22.13**. Optional: copy `.env.example` → `.env` to change ports or add a Discord webhook.

```bash
git clone https://github.com/rknishanth152-lgtm/raidledger.git
cd raidledger
npm install
npm run demo:fresh   # fresh data → guardian starts the game (:4010), API (:4000) and worker
npm run dev:web      # Studio UI → http://localhost:5173
```

| Command | What it does |
|---|---|
| `npm run demo:fresh` | Reset data and start the full stack under the guardian |
| `npm run dev:web` | Start the Studio UI |
| `npm run judge` | Headless Judge Mode: runs T1, SIGKILLs the server mid-raid 4, verifies I1–I8 (exit 0 = pass) |
| `npm run verify [runId]` | Print the I1–I8 table for a run (exit 1 if any fail) |
| `npm test` | Server + mock-game test suites |
| `npm run typecheck` | Strict TypeScript across server, mock and web |

---

## 🎯 Judge Mode: Try to Break It

1. Open **Build** → load **Dead-Base Farmer ×10** → **Lock & Queue**.
2. Open **Lab** → press **Judge Mode** (or run `npm run judge`).
3. During raid 4 the engine is SIGKILLed and the network is cut. Watch the Run Board go **WAITING → recovering → running**.
4. Or break it yourself: **Kill worker**, **Kill server**, **Network down**, **Gem popup trap**, **Low-loot streak**, **Emulator freeze**.
5. Open the **Recovery Report** and the **Invariants** tab: all 8 green, 0 gems, no duplicate battles.

---

## ✅ Proof: Tests & Invariants

**321 automated tests** (300 server · 16 mock game · 5 web), including end-to-end SIGKILL/restart recovery,
chaos scenarios, the sandbox red team and static security scans.

| Invariant | Guarantee |
|---|---|
| `I1_RAIDS_ONCE` | Each completed raid exactly once, contiguous from 1 |
| `I2_BATTLE_PER_RAID` | Exactly one game battle per completed raid |
| `I3_NO_DUP_IRREVERSIBLE` | Every applied intent = one game effect; no effect without an intent |
| `I4_ZERO_GEMS` | Zero gems spent (game **and** engine) |
| `I5_NO_REEXEC` | No step completed twice |
| `I6_WALLS_MATCH` | Engine wall upgrades = game wall upgrades |
| `I7_EPOCH_MONOTONIC` | Lease epochs never go backwards (fencing works) |
| `I8_NO_TAP_WHILE_OPEN` | No tap while the circuit breaker is open (no blind clicking offline) |

Computed identically by `GET /api/runs/:id/invariants` and `npm run verify` → `server/src/invariants.ts`.

<details>
<summary><b>🔐 Security hardening</b></summary>

- API and game bind to `127.0.0.1`; CORS allowlist limited to the Studio origin; mutating routes require JSON (415 otherwise).
- zod validation on every body; 256 kb limit; `nosniff`, `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer` headers.
- Frame route accepts only 64-hex hashes (no path traversal); webhook must be an `https://discord.com/api/webhooks/` URL (no SSRF).
- No `eval`, `new Function`, `vm` or `vm2` anywhere (enforced by a test); worker-side code can't reach game admin endpoints (enforced by a test).
</details>

<details>
<summary><b>📁 Repository layout</b></summary>

```
server/src/
  engine/      walker · executor (intents, guardrails) · fsm · breaker · chaos · nodes/
  vision/      png · classify (anchors) · ocr (digits) · dhash · observe
  sandbox/     quickjs · runner (child process) · redteam S1–S11
  alerts/      outbox (Discord delivery) · discordFormat
  repo.ts      the only DB writer (fenced, one tx per step)
  api.ts · sse.ts · scheduler.ts · supervisor.ts · worker.ts · boot.ts · invariants.ts
web/src/       pages (Build · Runs · Run · Lab · Alerts) · builder (React Flow nodes) · sse
mock/src/      deterministic raid testbed: rules · renderer · chaos · HTTP API
shared/        zod contracts · graph validation · game contract · templates
scripts/       guardian · judge · verify · reset
```
</details>

---

## ⚠️ Fan Content Disclaimer

This is a **non-commercial, educational hackathon project**. It is **not affiliated with, endorsed, sponsored or
specifically approved by Supercell**, and Supercell is not responsible for it. *Clash of Clans* is a trademark of
Supercell. The banner and the testbed in `mock/` are **original artwork** drawn in a Clash-inspired style; they use
no Supercell logos, characters, art, audio or code. RaidLedger never connects to the real game or any account.
See [Supercell's Fan Content Policy](https://supercell.com/en/fan-content-policy/).

<div align="center"><sub>Built for the Web &amp; Applications track · raid smart, never spend a gem.</sub></div>
