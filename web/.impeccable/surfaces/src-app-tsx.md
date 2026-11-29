---
version: 1
slug: "src-app-tsx"
primary_target: "src/App.tsx"
related_targets: ["src/components/TopBar.tsx","src/components/StepNode.tsx","src/components/WorkflowCanvas.tsx"]
---

# Studio (web/src/App.tsx)

Scope: the single Studio screen (SPEC.md §9), desktop ≥1280 px. Mode: Operate. Build path: code-led (Operate surface).

Audience and job: the presenter drives Demo 1 and Demo 2 live while judges watch a projector; judges must read step state, PID handoff and "nothing ran twice" from the back of the room. Task: run an order, break it (kill worker, outages), restart, and see recovery proven.

Constraints: UI renders API responses only (no derived engine state); polling 500 ms run / 1000 ms worker + external world; @xyflow/react 12; Prompt 6 covers canvas, nodes, top bar; drawers, chaos controls and banner land in Prompt 7.

## Direction contract

THESIS: A ledger you can read from the back of the room. Each step is an entry whose execution count, key and provenance are the headline; the category default (a pastel flowchart with tiny status dots and a dashboard of metric cards) is refused.

OWN-WORLD: Light-neutral workbench: #F8FAFC canvas with #E2E8F0 dot grid, white panels, 1 px #E2E8F0 hairlines, ink #0F172A / #475569. Inter for UI, JetBrains Mono for keys, PIDs, epochs, counts and logs. Colour strictly encodes state (§9 palette); full borders and tints, never side bars, never gradients, never cards for chrome.

STORY: The viewer sees four steps and one worker PID; watches a step turn amber and count down; sees the PID die; sees a new PID take over, earlier steps marked Reused with "×1 executed", and leaves believing no step ran twice.

FIRST VIEWPORT: 56 px top bar: wordmark + workflow name left; worker pill (state, PID, epoch) centre-left; Kill / Start, Run Workflow (primary), Send same order again, Reset right. Below, the full-bleed canvas: four 300×132 step nodes in one row, centred, edges between; a run strip pinned top-left of the canvas (run id, order, status). Primary action: Run Workflow in the top bar.

FORM: Signature move: the execution tally, a large mono "×N" per node beside provenance badges, the proof of "nothing ran twice" set as the headline of every entry. seed: none (pinned): "lock in the visual direction from §9 of SPEC.md: crisp light-neutral developer workbench (#F8FAFC canvas, white panels, 1px #E2E8F0 hairlines, Inter + JetBrains Mono for keys/PIDs/logs), color strictly encodes state only, and zero decorative gradients or generic SaaS cards." with §9 layout as the first-surface baseline ("§9 as a baseline").

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Unresolved

- Left palette, right drawer (Config/Timeline), bottom drawer (Chaos & External World, DB Inspector), recovery banner: Prompt 7.
