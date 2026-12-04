# RaidLedger

**A crash-proof visual workflow engine for game automation.** Build a farming loop as a graph in the Studio,
lock it, and run it against a deterministic Clash-of-Clans-style testbed. Kill the worker with SIGKILL, kill the
server, cut the network or freeze the "emulator": the run resumes from its last checkpoint, never repeats an
irreversible action, and never spends a gem. Every claim is checked by eight machine-verifiable invariants (I1–I8).

## 1. Overview & Architecture

```mermaid
flowchart LR
  UI["Studio UI (React + React Flow)<br/>:5173"] -- "JSON + SSE" --> API
  subgraph Engine["Guardian → Express API :4000"]
    API["API · scheduler · Discord outbox"] --> SUP["Supervisor"]
    SUP --> W["Worker (graph walker, executor,<br/>screen FSM, circuit breaker)"]
    W --> QJS["QuickJS/WASM sandbox<br/>(200 ms · 16 MiB · no host globals)"]
    API --- DB[("SQLite WAL<br/>engine.db")]
    W --- DB
  end
  W --> GA["GameAdapter<br/>(pixels + taps only)"]
  GA -- "/health · /screen.png · /input/* · /ledger/:key" --> MOCK["Deterministic CoC mock :4010<br/>(mock.db, chaos faults)"]
```

- **Durability:** every step, intent and event is written in one `BEGIN IMMEDIATE` transaction; runs are leased with a
  fencing epoch, so a reclaimed run can never be advanced by a stale worker.
- **Intent → Act → Confirm:** irreversible actions (battle, train, wall) record an intent with a stable key *before* the
  tap; after a crash the engine reconciles against the game ledger or the screen instead of tapping again.
- **Vision only:** the worker sees the game through PNG frames (anchor classifier, digit OCR, dHash), as on a real device.

## 2. PS-WEB-02 Requirement → Code Proof

| Requirement | Where it lives | Proof (tests) |
|---|---|---|
| Visual workflow builder (14 node kinds, loops, validation, publish/lock) | `web/src/pages/BuildPage.tsx`, `web/src/builder/*`, `shared/graph.ts`, `shared/types.ts` | `server/test/graph.test.ts`, `web/src/builder/serialize.test.ts` |
| Crash / SIGKILL durability (worker + server) | `server/src/repo.ts`, `server/src/supervisor.ts`, `server/src/boot.ts`, `scripts/guardian.ts`, `server/src/engine/walker.ts` | `e2e-recovery.test.ts`, `e2e-chaos.test.ts`, `boot.test.ts`, `supervisor.test.ts` |
| Idempotent Intent-Act-Confirm | `server/src/engine/executor.ts` (`irreversible`, reconcile), `repo.ts` (`recordIntent`) | `executor.test.ts`, `db-repo.test.ts` |
| Pixel vision / OCR | `server/src/vision/{classify,ocr,dhash,observe,png}.ts`, `shared/game-contract.ts` | `vision.test.ts` (V-1..V-3) |
| Screen FSM + circuit breaker | `server/src/engine/fsm.ts`, `server/src/engine/breaker.ts`, `server/src/engine/nodes/match.ts` | `fsm.test.ts`, `breaker.test.ts`, `nodes.test.ts` |
| Guardrails / zero-gem lock | `shared/types.ts` (`Guardrails`, `z.literal(true)`), `executor.ts` gate checks | `executor.test.ts`, `security.test.ts` (SEC-7) |
| QuickJS sandbox (script conditions) | `server/src/sandbox/{quickjs,runner,redteam}.ts` | `sandbox.test.ts` (red team S1–S11) |
| Judge Mode + invariants I1–I8 | `scripts/judge.ts`, `scripts/verify.ts`, `server/src/invariants.ts`, `server/src/engine/chaos.ts`, `web/src/pages/LabPage.tsx` | `judge.test.ts`, `invariants.test.ts` |
| Scheduling + alerts | `server/src/scheduler.ts`, `server/src/alerts/outbox.ts`, `web/src/pages/AlertsPage.tsx` | `scheduler.test.ts`, `outbox.test.ts` |
| Security | `server/src/api.ts` (loopback bind, CORS allowlist, JSON-only mutations, zod bodies, 256 kb limit, security headers, frame-hash regex), `outbox.ts` (Discord-only webhook) | `api.test.ts`, `security.test.ts` (A-T-NOEVAL, A-T-ISO, SEC-1/7/9) |
| Accessibility | `web/src/App.tsx` (skip link, landmarks), `web/src/styles.css` (focus-visible, AA contrast), live regions in `App.tsx` / pages | manual + `npm run build -w web` |

## 3. Quickstart & Commands

Requires Node ≥ 22.13. Copy `.env.example` to `.env` if you want to change ports or add a Discord webhook.

```bash
npm install
npm run demo:fresh     # reset data, then guardian → game :4010 + API :4000 (+ worker)
npm run dev:web        # Studio UI on http://localhost:5173
npm run judge          # headless Judge Mode: chaos scenario + I1–I8, exit 0 on success
npm run verify         # I1–I8 for the newest run (exit 1 on any failure)
npm test               # server + mock test suites
npm run typecheck      # server, mock and web
```

## 4. Test & Invariant Proof

- **319+ automated tests:** ~299 server (engine, recovery e2e, sandbox red team, outbox, scheduler, security),
  16 mock game, 5 web (Vitest).
- **Durability invariants**, computed by both `GET /api/runs/:id/invariants` and `npm run verify`:

| ID | Guarantee |
|---|---|
| I1_RAIDS_ONCE | each completed raid exactly once, contiguous from 1 |
| I2_BATTLE_PER_RAID | exactly one game battle per completed raid |
| I3_NO_DUP_IRREVERSIBLE | every APPLIED intent = one game effect; no effect without an intent |
| I4_ZERO_GEMS | zero gems spent (game and engine) |
| I5_NO_REEXEC | no step completed twice |
| I6_WALLS_MATCH | engine wall upgrades = game wall upgrades |
| I7_EPOCH_MONOTONIC | lease epochs never go backwards |
| I8_NO_TAP_WHILE_OPEN | no tap while the circuit breaker is open |

## 5. Fan Content Policy Disclaimer

This is a non-commercial, educational hackathon project. It is not affiliated with, endorsed, sponsored or
specifically approved by Supercell, and Supercell is not responsible for it. "Clash of Clans" is a trademark of
Supercell. The game in `mock/` is an original, simplified stand-in rendered from our own shapes; it uses no
Supercell art, audio or code, and RaidLedger never connects to a real game or account. See
[Supercell's Fan Content Policy](https://supercell.com/en/fan-content-policy/).
