---
name: StepLedger Studio
description: A precision ledger workbench where every step is a ledger card, every handoff a sealed checkpoint, and colour means state and nothing else.
colors:
  paper: "#f7f8fa"
  panel: "#ffffff"
  inset: "#f8fafc"
  line: "#e2e8f0"
  line-strong: "#cbd5e1"
  hover: "#f1f5f9"
  ink: "#0f172a"
  ink-2: "#475569"
  ink-3: "#64748b"
  muted: "#94a3b8"
  dot-grid: "#d5dce5"
  slate: "#94a3b8"
  slate-ink: "#475569"
  slate-bg: "#f1f5f9"
  cobalt: "#2563eb"
  cobalt-ink: "#1d4ed8"
  cobalt-bg: "#eff6ff"
  emerald: "#059669"
  emerald-ink: "#047857"
  emerald-bg: "#ecfdf5"
  cyan: "#0891b2"
  cyan-ink: "#0e7490"
  cyan-bg: "#ecfeff"
  amber: "#d97706"
  amber-ink: "#b45309"
  amber-bg: "#fffbeb"
  violet: "#7c3aed"
  violet-ink: "#6d28d9"
  violet-bg: "#f5f3ff"
  crimson: "#dc2626"
  crimson-ink: "#b91c1c"
  crimson-bg: "#fef2f2"
  magenta: "#c026d3"
  magenta-ink: "#a21caf"
  magenta-bg: "#fdf4ff"
typography:
  display:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 700
    lineHeight: 1.4
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 600
    lineHeight: 1.4
  body:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1.4
  label:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.005em"
  mono:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "15px"
    fontWeight: 700
    lineHeight: 1.4
    letterSpacing: "-0.01em"
    fontFeature: "tabular-nums"
rounded:
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "10px"
  xl: "12px"
  full: "999px"
spacing:
  xs: "6px"
  sm: "10px"
  md: "14px"
  lg: "16px"
  node-gap: "44px"
components:
  ledger-card:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    width: "264px"
    padding: "0 0 0 4px"
  ledger-receipt:
    backgroundColor: "{colors.inset}"
    textColor: "{colors.ink}"
    padding: "9px 10px"
  stamp:
    backgroundColor: "{colors.emerald-bg}"
    textColor: "{colors.emerald-ink}"
    rounded: "{rounded.sm}"
    height: "25px"
    padding: "0 6px"
  button:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: "34px"
    padding: "0 12px"
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.panel}"
  button-ghost:
    textColor: "{colors.ink-2}"
  button-confirm:
    backgroundColor: "{colors.crimson-bg}"
    textColor: "{colors.crimson-ink}"
  worker-control:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    height: "38px"
  popover:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.xl}"
    padding: "16px"
    width: "320px"
  field-input:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    height: "34px"
    padding: "0 10px"
  toast:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.panel}"
    rounded: "{rounded.lg}"
    padding: "10px 16px"
---

# Design System: StepLedger Studio

## Overview

**Creative North Star: "Precision Ledger Workbench"**

A warm-paper workbench in which every workflow step is a ledger card: a white panel with a hairline border, a 5px left rail carrying the step's single most important recovery signal, a receipt band holding the output id, idempotency key and execution count, and exactly one stamp explaining where the result came from. Every handoff between steps is a sealed checkpoint on the pipe. The external world is drawn as the actual artifacts (ticket pass, email receipt, sheet row), so a presenter on a projector can prove in five seconds what was reused, retried or deduped and that the world holds exactly one of each.

The surface is quiet and exact: paper canvas (#F7F8FA) with a dot grid, white panels, 1px hairlines, and two typefaces with strict jobs (Inter for interface, JetBrains Mono with tabular numerals for IDs, PIDs, epochs, counts and logs). Colour is spent on state only. Depth is hairlines plus one soft card shadow; there are no gradients and no glows. Motion exists only where state changes: node flips, edge activation, worker online/dead, plus the running-node pulse ring.

**Key Characteristics:**
- State is carried by the left rail plus one stamp, never by a full coloured border or a pill row.
- Colour encodes state only; chrome stays slate and ink.
- Monospace tabular numerals for every identifier and counter.
- Four-region frame: 56px top bar, 46px banner row, 360px inspector, 250px bottom drawer (collapses to 40px).
- Desktop projector surface, minimum 1280px wide.

## Colors

Cool-slate neutrals on a warm paper ground, plus eight state hues, each defined as a triple: stroke (rails, borders, dots), ink (text, at least 4.5:1 on white) and tint (backgrounds).

### Primary
- **Ledger Ink** (#0f172a): primary text, the primary button fill, focus outlines, selected-node outline, the picked-edge stroke, the switch-on track, toast fill.

### Secondary (state hues; each used for state only)
- **Running Cobalt** (#2563eb / ink #1d4ed8 / tint #eff6ff): RUNNING steps, flowing edges, run status "running".
- **First-Run Emerald** (#059669 / #047857 / #ecfdf5): first-run completion, healthy worker, healthy fault mode, created requests.
- **Reused Cyan** (#0891b2 / #0e7490 / #ecfeff): steps reused from a checkpoint, the recovery banner.
- **Retry Amber** (#d97706 / #b45309 / #fffbeb): retrying and retried steps, 503 outage mode.
- **Deduped Violet** (#7c3aed / #6d28d9 / #f5f3ff): provider dedupe by idempotency key, the shield callout, replayed requests.
- **Failure Crimson** (#dc2626 / #b91c1c / #fef2f2): failed steps, dead worker, SIGKILL, permanent 400, duplicate artifacts.
- **Attention Magenta** (#c026d3 / #a21caf / #fdf4ff): NEEDS_ATTENTION (outcome unknown), slow-timeout mode.
- **Pending Slate** (#94a3b8 / #475569 / #f1f5f9): pending, idle and offline.

### Neutral
- **Warm Paper** (#f7f8fa): canvas and page ground.
- **Panel White** (#ffffff): every panel, card, drawer and popover.
- **Inset Wash** (#f8fafc): receipt band, disabled fields, key preview.
- **Hairline** (#e2e8f0) and **Strong Hairline** (#cbd5e1): 1px dividers and control borders.
- **Hover Wash** (#f1f5f9): hover fill for buttons, tabs, rows.
- **Ink 2** (#475569), **Ink 3** (#64748b), **Muted** (#94a3b8): secondary text, tertiary text, disabled and idle numerals.
- **Dot Grid** (#d5dce5): canvas dots (hard-coded in the canvas component, see below).

### Named Rules
**The State-Only Colour Rule.** A hue appears only to say what state something is in. Chrome, buttons and headings are ink and slate; a decorative accent is a defect.

**The Signal Precedence Rule.** A node shows one signal, chosen in this order: failed, attention, running, retrying, reused, deduped, retried, first run. The rail, status dot and stamp all follow that single signal.

**The Stroke-Ink-Tint Rule.** Rails, borders and dots use the stroke; text uses the ink; backgrounds use the tint. Never put stroke-weight colour on small text.

## Typography

**Display / UI Font:** Inter (variable 100-900, with system-ui, sans-serif), features cv11 and ss01
**Mono Font:** JetBrains Mono (variable 100-800, with ui-monospace, monospace), tabular-nums, letter-spacing -0.01em

**Character:** Inter carries labels and sentences at 14px base; JetBrains Mono carries anything a presenter might read aloud as an identifier. The pairing is utilitarian and projector-legible, with tight tracking on heavy weights.

### Hierarchy
- **Display** (700, 22px, 1, -0.03em, mono): the execution count on each ledger card receipt; counters in the bottom drawer use 21px.
- **Headline** (700, 15px, -0.02em): card title, receipt id, banner order, wordmark (750, 15.5px).
- **Title** (600, 14px): workflow title, popover title (650, 14.5px), pane titles (650, 13px).
- **Body** (500 to 600, 13px to 13.5px, 1.4): buttons, tabs, fields, toggles, banner copy.
- **Label** (700, 12px, -0.005em): stamps, run status, card status text; 11px / 600 for the safety label and "executions" caption.

### Named Rules
**The Mono-For-Identifiers Rule.** Output ids, idempotency keys, PIDs, epochs, counts, timestamps and log lines are always JetBrains Mono with tabular numerals; prose never is.

**The Floor Rule.** No text below 11px; artifact column labels are the smallest at 10px uppercase in SVG only.

## Layout

A fixed four-region grid sized for projection, minimum width 1280px: a 56px top bar (brand and workflow title left, segmented worker control centred, run actions right); below it the canvas column with a 46px docked run/recovery banner above the React Flow canvas; a 360px inspector on the right; a 250px bottom drawer across the full width that collapses to a 40px bar. The inspector starts collapsed below 1440px viewport width and opens when a node is clicked.

Ledger cards are 264px wide with a 44px horizontal gap, laid left to right in chain order. The canvas refits whenever its container actually resizes (ResizeObserver). When every card fits at zoom ≥ 0.9, fitView frames them all (0.06 padding, max zoom 1.3); when it would not (e.g. 1280px with the inspector open), it frames the focus step and its neighbours (three cards) at 0.9–1.1 instead of shrinking every card. Focus = selected node, else the first not-yet-completed step, else the last. Canvas zoom range 0.3 to 1.6. The canvas ground is a dot grid (gap 20, dot size 1.4). Internal rhythm is tight and ledger-like: 10px card padding, 6 to 14px gaps, 34px controls (30px small). The bottom drawer splits 35 / 65 between Chaos controls and the live External World.

## Elevation & Depth

Depth is hairlines first, shadow second. Panels sit flat on the paper, separated by 1px borders. Only a few objects lift: ledger cards (soft two-layer shadow), popovers and toasts (larger ambient shadow), and the checkpoint seal (a 1px shadow). The running node adds a pulsing ring that is a state signal, not decoration.

### Shadow Vocabulary
- **Ledger card** (`box-shadow: 0 1px 2px rgb(15 23 42 / 0.05), 0 3px 8px -4px rgb(15 23 42 / 0.10)`): resting card.
- **Running ring** (`0 0 0 0 rgb(37 99 235 / 0.32)` to `0 0 0 9px rgb(37 99 235 / 0)`, 1.8s): RUNNING card only.
- **Popover** (`0 16px 36px -12px rgb(15 23 42 / 0.22)`): the Run Order payload popover.
- **Toast** (`0 10px 28px -8px rgb(15 23 42 / 0.35)`): transient notices.
- **Seal** (`0 1px 2px rgb(15 23 42 / 0.08)`): checkpoint seal on an edge.

### Named Rules
**The Hairline-Before-Shadow Rule.** Separate regions with a 1px hairline; reach for a shadow only for objects that float or are the canvas subject.

**The No-Glow Rule.** No gradients and no glows. The only ring is the running pulse, and under reduced motion it becomes a static 3px ring.

## Shapes

Small, even radii on a rectilinear base. Cards 8px; buttons, inputs of the segmented kind and receipt tiles 8px; text fields 6px; stamps 6px; worker control 10px; popover 12px; seals, dots and the switch are fully round. The left rail is a 5px strip that follows the card's corner (8px 0 0 8px). Focus is a 2px ink outline with 2px offset. Selected nodes get a 2px ink outline at 3px offset. External World artifacts have a bespoke silhouette: ticket pass with half-circle notches at the perforation, rounded rectangles (7px) for email and sheet, dashed outline when nothing exists yet.

## Components

### Ledger Card (signature)
A 264px article: header (22px two-tone icon, 15px title, status dot plus status word), receipt band (mono output id, key tail, execution count at 22px with an "execution(s)" caption), footer (one stamp left, quiet safety label right: Pure, Idempotency-keyed or Keyless provider). The left rail and status dot take the signal colour with a 220ms colour transition; the stamp enters through `@starting-style` (opacity and 3px rise, 220ms). Rail mapping: pending slate, running cobalt, retrying amber, retried amber rail with emerald status text, failed crimson, attention magenta, reused cyan, deduped violet, first run emerald; idle uses the strong hairline. Handles are 10px, hidden until hover or connecting.

### Stamps
Height 25px, 6px radius, 1px border in the state hue, tint background, ink text, 12px / 700. Exactly one per card: Reused · 0 re-runs, Deduped · same key, Retried, First run, Retry n/max with countdown, failure class, Outcome unknown, Attempt n/max. The quiet variant (No run, Waiting) has no border or fill.

### Icons
Bespoke two-tone SVGs on a 24-unit grid with a 1.75 stroke: ink from `--icon-ink` (#334155) and accent from `--icon-accent`, which the card sets to its signal colour (muted when idle or pending). Stamp glyphs come from Lucide at 13px, stroke 2.5.

### Checkpoint Edges
2px hairline-strong pipe by default; muted (#94a3b8) once the source is COMPLETED, with a 22px round seal at the midpoint; cobalt, 2.5px and dashed (6 5) flowing at 0.7s while the target is RUNNING; ink 3px when picked. Stroke colour transitions over 220ms; the seal fades and scales in over 200ms.

### Worker Control
One segmented, hardware-style 38px frame (1px strong hairline, 10px radius): a state cell (min 232px; dot, ONLINE or DEAD word, PID and epoch in mono) tinted emerald, crimson or slate, followed by Start Worker and a crimson-ink SIGKILL segment. Colours transition over 240ms; the online dot carries a 2s heartbeat ring.

### Buttons
34px high, 8px radius, 13.5px / 600. Default: white with strong-hairline border, hover wash. Primary: ink fill, white text (hover #1e293b). Ghost: transparent, ink-2 text. Confirm: crimson tint with crimson border and ink. Disabled: inset fill, muted text. Small variant 30px. Icon buttons 30px, 8px radius.

### Fields and Toggles
34px inputs, 6px radius, strong hairline; focus is a 2px ink outline with no offset. Toggle rows are bordered 8px tiles with a 38 by 22 switch whose on-state is ink. Segmented controls (fault modes) are 30px with 8px radius and fill with the state tint plus an inset 1px state border when selected.

### Run / Recovery Banner
46px white strip under the top bar: run status chip (12px / 700, state-coloured border and tint), order id, run id, run picker, and the cyan recovery message ("Recovered by PID X: ...") which enters with a 260ms fade and 3px drop.

### Inspector and Bottom Drawer
Tabs are 13.5px / 600 with a 2px ink underline for the selected tab. Inspector holds Config and Timeline (events colour-coded by type ink; a handoff divider marks worker changes). The drawer holds Chaos and External World (counters, shield callout, three artifacts, request log) and the DB Inspector (steps table plus lease panel).

### External World Artifacts
Ticket pass, email receipt and sheet row, each 176 by 108. Tone follows count: ghost at 0 (dashed, slate), issued at 1 (emerald stamp), duplicate at 2+ (crimson stamp). A rotated stamp reads "ISSUED · n" (or SENT, WRITTEN). The ticket carries a deterministic 11 by 11 matrix seeded from the ticket id (a visual fingerprint, not a scannable code). Missing ids render as "not checkpointed", never invented.

### Motion
Confined to four places, all using `cubic-bezier(0.23, 1, 0.32, 1)`: node state flips (220ms), edge activation (stroke 220ms plus flowing dashes), worker online/dead (240ms plus heartbeat), and the running pulse. Banner, stamp, shield callout, seal and toast enter via `@starting-style`. `prefers-reduced-motion` removes the pulse, heartbeat and edge flow and reduces entrances to a 160ms fade.

## Do's and Don'ts

### Do:
- **Do** express state with the left rail, status dot and one stamp, using the stroke, ink and tint triple for that state.
- **Do** keep colour state-only; chrome stays slate and ink.
- **Do** set every id, key, PID, epoch and count in JetBrains Mono with tabular numerals.
- **Do** separate regions with 1px #e2e8f0 hairlines on white panels over #f7f8fa paper.
- **Do** render only values that come from the API; show "not checkpointed" or "unavailable" instead of inventing.
- **Do** confine motion to node flips, edge activation, worker online/dead and the running pulse, with reduced-motion fallbacks.
- **Do** keep text at 11px or above with at least 4.5:1 ink on its tint.

### Don't:
- **Don't** wrap a whole card in a state-coloured border; the 5px rail carries state.
- **Don't** add pills, floating chips or a row of badges to a card; one stamp only.
- **Don't** use gradients, glows or neon.
- **Don't** use colour decoratively or reuse a state hue for a non-state purpose.
- **Don't** use a proportional face for identifiers or a mono face for prose.
- **Don't** animate layout or add motion outside the four sanctioned places.

## Not Yet Tokenized

Hard-coded outside `:root` in the build; recorded, not repaired:
- `WorkflowCanvas.tsx` edge marker colours (#0F172A picked, #2563EB flowing, #94A3B8 checkpointed, #CBD5E1 idle) duplicate `--ink`, `--cobalt`, `--muted`, `--line-strong`.
- Canvas dot grid (#D5DCE5) and canvas ground (#F7F8FA) are props on the Background component, not `--paper`.
- `DemoArtifacts.tsx` SVG stroke and fill colours (#CBD5E1, #94A3B8, #059669, #DC2626, #047857, #B91C1C, #0F172A, #334155, #E2E8F0, #F8FAFC, #ECFDF5, #FFFFFF) mirror tokens as literals.
- `StepLedgerIcons.tsx` fallbacks (#334155, #64748B), the logomark ink (#0F172A) and the shield violets (#7C3AED, #6D28D9) and #047857 check.
- CSS literals: icon ink #334155, primary hover #1e293b, selection #dbeafe, event row divider #f1f5f9, running-ring rgb(37 99 235) and shadow rgb values.
- Observed drift: `sig-retried`, `sig-reused` and `sig-deduped` set `--sig-ink` to emerald-ink, so the "Completed" status word stays emerald while the rail takes the provenance hue. This is intentional in the build but not named by a token.
