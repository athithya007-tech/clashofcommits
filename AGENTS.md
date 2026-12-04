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
