---
version: 1
slug: "src-app-tsx"
primary_target: "src/App.tsx"
related_targets: ["src/components/TopBar.tsx","src/components/StepNode.tsx","src/components/WorkflowCanvas.tsx","src/components/InspectorDrawer.tsx","src/components/BottomDrawer.tsx","src/components/RecoveryBanner.tsx","src/components/DemoArtifacts.tsx","src/components/CheckpointEdge.tsx"]
---

# Studio (web/src/App.tsx) — Obsidian Carbon

Scope: the single Studio screen, desktop ≥1280 px, verified at 1280×800. Mode: Operate. Build path: code-led. Replacement world for the Precision Ledger Workbench (light); all data bindings, polling and backend unchanged.

Audience and job: indie SaaS founders, event organizers and hackathon judges on a projector; the presenter runs Demo 1 and Demo 2. Read in five seconds which steps were reused, retried or deduped, which PID recovered, and that the external world holds exactly one of each artifact.

## Direction contract

THESIS: A public-launch durable-execution console: obsidian surfaces where the pipeline glows only with state, and the external world appears as crisp paper receipts on a dark tray — the one light material, so the proof is the brightest thing on screen. Refuses the light prototype look, border soup, stat-pill rows and pill fatigue.

OWN-WORLD: #09090B canvas with a faint central radial ambient and rgba(255,255,255,0.06) micro dot grid; #0E0E11 chrome; #141418 cards with an inset top specular highlight and deep shadow; rgba(255,255,255,0.08) hairlines; #FAFAFA/#A1A1AA text; Inter + JetBrains Mono tabular-nums. Luminous 400-step state hues (cyan #22D3EE, violet #A78BFA, amber #FBBF24, emerald #34D399, cobalt #60A5FA, crimson #F87171, fuchsia #E879F9) as 3px accent bars, dots and translucent tags. Paper receipts #FAFAF9 with #18181B ink.

STORY: The viewer sees one precise top bar with a recessed worker cluster (pulsing emerald PID), runs an order, watches a card's bar go amber, sees SIGKILL turn the dot crimson, a new PID take over, cyan "Reused" tags light up, and the floating HUD read "Recovered by PID X · 2 reused · 1 retried · 1 first run · 0 duplicates", while the paper ticket still says ISSUED · 1.

FIRST VIEWPORT: 52px #0E0E11 top bar: mark + StepLedger / workflow pill left; recessed #09090B worker cluster centre (dot + PID · epoch | SIGKILL | Start); white "Run Order" + ghost Duplicate, Reset and inspector toggle right. Canvas below with a floating dark-glass Run & Recovery HUD pill centred near its top and four 272px obsidian cards with checkpoint-seal edges; 360px inspector on the right; 248px bottom console (fault-injection tracks 35% | telemetry bar, paper receipts and terminal request log 65%).

FORM: Signature move: paper receipts on the dark tray + the luminous 3px state bar and emerald checkpoint seals on a dark-steel pipe. seed: none (pinned): user brief "Redesign StepLedger Studio … into a public-launch, VC-grade DevTools startup aesthetic inspired by Railway … Linear … Trigger.dev … Stripe … APPLY THIS EXACT DESIGN SYSTEM & LAYOUT OVERHAUL", with the surfaces, hexes, sizes and layout specified there.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Unresolved

- Muted text: the brief names #71717A; on #0E0E11 that is ~4.0:1 (below AA for small text). Measured in the browser; lifted only where the contrast check fails.
- Inspector below 1440px starts collapsed and opens on node click (kept from the previous build for projector legibility).
