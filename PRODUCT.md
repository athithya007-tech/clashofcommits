# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Hackathon judges** (Clash of Commits, IEEE RAS VIT Chennai, PS-WEB-02) evaluating innovation, technical depth, impact and execution, mostly by watching a live demo projected on a screen during Round 2, and through screenshots in the Round 1 deck.
- **Ops builders** at event organizers, small e-commerce and indie SaaS teams who handle money or tickets and cannot run a Temporal cluster. Their job: wire a fulfilment workflow and trust that an outage or a crash will not strand a buyer or send a duplicate.

## Product Purpose

StepLedger is a local-first visual workflow engine. It checkpoints every step in SQLite and sends every side effect with a stable idempotency key. When the worker is killed mid-run it resumes, and shows, with database counts, exactly which steps were reused, which were retried, and that nothing ran twice. Success is a viewer believing that claim from evidence on screen, not from narration.

## Positioning

The combination: a visual builder + automatic step-level resume + idempotency keys + built-in fault injection that exercises the real engine + an evidence panel that proves no duplicates. Durable execution itself is not new (Temporal, DBOS, Inngest, Restate, Hatchet do it at scale, code-first); StepLedger does not claim nobody else does this. It never claims "exactly-once": the guarantee is effectively-once only for providers that honour idempotency keys; keyless providers are flagged NEEDS_ATTENTION for a human.

## Operating Context

- Three local processes plus a browser: Studio (Vite, :5173), API + supervisor (:4000), killable worker (own PID), mock external services (:4010, own mock.db). No infrastructure.
- Signature demos (SPEC.md §10): Demo 1 email outage + worker SIGKILL + resume; Demo 2 crash right after the ticket side effect, before the checkpoint; Demo 3 keyless provider → outcome unknown.
- The Studio is operated live by the presenter while judges watch; it must stay truthful through kills, restarts and F5.

## Capabilities and Constraints

- The UI renders only API responses and derives no engine state (SPEC.md §6–§7 are immutable contracts). Provenance is computed server-side.
- Polling, not SSE: run view every 500 ms while active; worker status and external world every 1000 ms, including while the worker is dead.
- Linear four-step workflow in the MVP: Receive Order → Generate QR Pass → Send Email → Update Sheet.
- Terminology: step statuses PENDING, RUNNING, RETRYING, COMPLETED, FAILED, NEEDS_ATTENTION; provenance FIRST_RUN, REUSED_FROM_CHECKPOINT, RETRIED, DEDUPED_BY_PROVIDER; idempotency key `{runId}:{nodeId}`; lease epoch; worker PID.
- Desktop ≥ 1280 px. Dark mode, themes and drag-and-drop polish are out of scope before submission.

## Brand Commitments

- Name: StepLedger.
- Binding visual direction (confirmed by the user, from SPEC.md §9): a crisp light-neutral developer workbench. `#F8FAFC` canvas, white panels, 1 px `#E2E8F0` hairlines, Inter for UI, JetBrains Mono for keys, PIDs and logs. Colour strictly encodes state only. Zero decorative gradients, zero generic SaaS cards. §9's sizes and layout details are a baseline that may be refined; the palette, faces and state-only colour rule are not.
- Voice: honest and exact. Say what is guaranteed and what is not; no hype.

## Evidence on Hand

- Working engine with a passing reliability suite (`npm test`, T1–T12, real processes) and `scripts/verify.ts`.
- All on-screen data comes from the running engine and mock; there are no customers, testimonials or benchmarks, and none may be invented.

## Product Principles

1. Show, don't claim: every reliability statement on screen is backed by a count, a PID or a database row.
2. Honest unknowns beat confident guesses: uncertainty is a first-class, visible state.
3. The database is the truth: the UI can be refreshed or killed at any moment and must restore exactly from the API.
4. Readable from the back of the room: state must be legible at a glance on a projector.

## Accessibility & Inclusion

State is never conveyed by colour alone: every status also has a text label or glyph (colour encodes state, text names it).
