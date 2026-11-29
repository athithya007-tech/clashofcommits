---
version: 1
slug: "src-app-tsx"
primary_target: "src/App.tsx"
related_targets: []
---

# Studio (web/src/App.tsx) — Run Ledger

Scope: the Studio application, desktop ≥1280 px, verified at 1280×800. Mode: Operate. Build path: code-led. Replacement world (approved blueprint, Direction A). Round 1 pass = blueprint phases 1, 2, 4: tokens, app shell (/build, /runs, /runs/:id), Run ledger Story lens with receipt margin and Fault Lab. Zero new npm packages; backend untouched.

Audience and job: indie SaaS founders, event organizers, hackathon judges on a projector; presenter runs Demo 1 (503 + SIGKILL + recovery) and Demo 2 (crash after Generate QR). They must be able to say what was reused, retried and deduped from the screen alone.

## Direction contract

THESIS: An audit trail you can read aloud: the run is a ledger of worded entries backed by exact numbers, with receipts in the margin and the worker hand-off as a ruled break. Refuses glowing node dashboards, colour-only status and dark AI-tool chrome.

OWN-WORLD: Paper #FBFAF7, white surfaces, sunken #F3F1EC rail, 1 px rules #E6E2D9; ink #1A1917 / #57534E / #78716C; one accent ink-blue #2747A8. Outcome marks = glyph + word + contrast-checked colour (done #2F6B3F, reused #0F6A73, retried #8A5A00, deduped #5B3FA0, running #2747A8, failed #A3291F, unknown #8A2C6E). Inter + JetBrains Mono tabular-nums. Flat; two elevations only (popover, dialog).

STORY: The viewer reads the run's outcome sentence first, then each step's one-line provenance ("Reused — completed by PID A before the restart; not executed again"), sees the ruled hand-off where PID B took over, and checks the receipts in the margin: Ticket issued · 1, Duplicates blocked · 1.

FIRST VIEWPORT: 48 px header (breadcrumb left; Fault Lab, Send again, Run order right); 208 px left rail (Build, Runs, current run); main column: run header with status word, outcome sentence and a compact step chain; ledger entries below; 300 px receipt margin on the right; 30 px status bar at the bottom with worker state, PID, epoch, SIGKILL, Start and armed faults. Primary action: Run order.

FORM: Signature move: the worded ledger entry + the ruled worker hand-off + receipts in the margin. seed: none (pinned): user approval "Approve Direction A (Run Ledger — light, editorial, ink on paper, receipts in the margin)", with the blueprint (claude.ai doc "StepLedger Redesign Blueprint") specifying tokens, IA and motion.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Unresolved

- Raw lens (worker lanes, event log, DB rows), Runs table detail and Build editor upgrades are later phases (3, 5).
