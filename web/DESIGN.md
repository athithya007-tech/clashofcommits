---
name: StepLedger Studio
description: A light-neutral developer workbench where every workflow step reads as a ledger entry, and colour means state and nothing else.
colors:
  canvas: "#f8fafc"
  panel: "#ffffff"
  line: "#e2e8f0"
  line-strong: "#cbd5e1"
  ink: "#0f172a"
  ink-2: "#475569"
  ink-3: "#64748b"
  muted-ink: "#94a3b8"
  hover-wash: "#f1f5f9"
  ink-hover: "#1e293b"
  selection-wash: "#dbeafe"
  st-pending: "#94a3b8"
  st-pending-ink: "#475569"
  st-pending-bg: "#f1f5f9"
  st-running: "#2563eb"
  st-running-ink: "#1d4ed8"
  st-running-bg: "#eff6ff"
  st-completed: "#059669"
  st-completed-ink: "#047857"
  st-completed-bg: "#ecfdf5"
  st-reused: "#0891b2"
  st-reused-ink: "#0e7490"
  st-reused-bg: "#ecfeff"
  st-retrying: "#d97706"
  st-retrying-ink: "#b45309"
  st-retrying-bg: "#fffbeb"
  st-deduped: "#7c3aed"
  st-deduped-ink: "#6d28d9"
  st-deduped-bg: "#f5f3ff"
  st-failed: "#dc2626"
  st-failed-ink: "#b91c1c"
  st-failed-bg: "#fef2f2"
  st-attention: "#c026d3"
  st-attention-ink: "#a21caf"
  st-attention-bg: "#fdf4ff"
typography:
  wordmark:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "19px"
    fontWeight: 700
    letterSpacing: "-0.025em"
  tally:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "38px"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "-0.04em"
    fontFeature: "tnum"
  title:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 650
    letterSpacing: "-0.015em"
  fact:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "16px"
    fontWeight: 600
    letterSpacing: "-0.01em"
    fontFeature: "tnum"
  body:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.4
    fontFeature: "'cv11', 'ss01'"
  button:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 600
  label:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 700
  pill:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 700
  note:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "14.5px"
    fontWeight: 700
  placeholder:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 500
  caption:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "13.5px"
    fontWeight: 400
  micro:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 600
  mono:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    letterSpacing: "-0.01em"
    fontFeature: "tnum"
rounded:
  focus: "4px"
  field: "6px"
  control: "8px"
  strip: "10px"
  node: "12px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "12px"
  xl: "16px"
  node-gap: "40px"
components:
  top-bar:
    backgroundColor: "{colors.panel}"
    height: "60px"
    padding: "0 16px"
  button:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    typography: "{typography.button}"
    rounded: "{rounded.control}"
    height: "36px"
    padding: "0 11px"
  button-hover:
    backgroundColor: "{colors.hover-wash}"
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.panel}"
    typography: "{typography.button}"
    rounded: "{rounded.control}"
    height: "36px"
    padding: "0 11px"
  button-primary-hover:
    backgroundColor: "{colors.ink-hover}"
  button-danger:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "36px"
  button-danger-hover:
    backgroundColor: "{colors.st-failed-bg}"
    textColor: "{colors.st-failed-ink}"
  button-quiet:
    textColor: "{colors.ink-2}"
    rounded: "{rounded.control}"
    height: "36px"
  button-sm:
    height: "30px"
    padding: "0 10px"
  field-input:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    typography: "{typography.mono}"
    rounded: "{rounded.field}"
    height: "38px"
    padding: "0 10px"
  worker-pill-online:
    backgroundColor: "{colors.st-completed-bg}"
    textColor: "{colors.st-completed-ink}"
    rounded: "{rounded.pill}"
    height: "36px"
    padding: "0 14px"
  worker-pill-dead:
    backgroundColor: "{colors.st-failed-bg}"
    textColor: "{colors.st-failed-ink}"
    rounded: "{rounded.pill}"
    height: "36px"
    padding: "0 14px"
  run-strip:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.strip}"
    padding: "8px 12px 8px 8px"
  run-status-running:
    backgroundColor: "{colors.st-running-bg}"
    textColor: "{colors.st-running-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.field}"
    padding: "4px 10px"
  step-node:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.node}"
    width: "316px"
  step-node-head:
    height: "72px"
    padding: "0 10px 0 14px"
  step-node-body:
    height: "66px"
    padding: "0 14px"
  step-node-running:
    backgroundColor: "{colors.st-running-bg}"
  step-node-retrying:
    backgroundColor: "{colors.st-retrying-bg}"
  step-node-failed:
    backgroundColor: "{colors.st-failed-bg}"
  step-node-attention:
    backgroundColor: "{colors.st-attention-bg}"
  status-pill:
    backgroundColor: "{colors.panel}"
    typography: "{typography.pill}"
    rounded: "{rounded.pill}"
    height: "28px"
    padding: "0 9px"
  badge-reused:
    backgroundColor: "{colors.st-reused-bg}"
    textColor: "{colors.st-reused-ink}"
    typography: "{typography.pill}"
    rounded: "{rounded.field}"
    height: "28px"
    padding: "0 9px"
  badge-retried:
    backgroundColor: "{colors.st-retrying-bg}"
    textColor: "{colors.st-retrying-ink}"
    rounded: "{rounded.field}"
    height: "28px"
    padding: "0 9px"
  badge-deduped:
    backgroundColor: "{colors.st-deduped-bg}"
    textColor: "{colors.st-deduped-ink}"
    rounded: "{rounded.field}"
    height: "28px"
    padding: "0 9px"
  badge-first:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.st-completed-ink}"
    rounded: "{rounded.field}"
    height: "28px"
    padding: "0 9px"
  popover:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.node}"
    width: "340px"
    padding: "16px"
  toast:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.panel}"
    rounded: "{rounded.strip}"
    padding: "11px 16px"
  toast-error:
    backgroundColor: "{colors.st-failed-ink}"
---

# Design System: StepLedger Studio

## Overview

**Creative North Star: "The Back-of-Room Ledger"** (working name, pending the user's confirmation)

StepLedger Studio is a crisp, light-neutral developer workbench built to be read from the back of a room on a projector. Each workflow step is a ledger entry: its execution count, idempotency key and provenance are the headline, set large enough to read at a distance. The surface is a cool off-white canvas with a faint dot grid, white panels, and 1px slate hairlines; everything else is quiet so that state can speak.

Colour is a data channel, not decoration. Neutrals (a slate family from near-white to near-black ink) carry all chrome, and eight state hues (pending, running, completed, reused, retrying, deduped, failed, needs attention) appear only where the engine reports that state. Each state has three values: a stroke for borders and edges, a darker text-safe ink for small text on white (at least 4.5:1), and a pale tint for fills. Density is moderate and deliberate: one top bar, one full-bleed canvas, nodes in a single left-to-right row.

The world rejects the category default: a pastel flowchart with tiny status dots and a dashboard of metric cards. No decorative gradients, no generic SaaS cards for chrome, no side-stripe accents.

**Key Characteristics:**
- Light-neutral workbench: `#F8FAFC` canvas, white panels, 1px `#E2E8F0` hairlines (user-pinned brand commitment).
- Colour strictly encodes engine state; chrome is slate neutrals plus ink.
- Every state colour ships as stroke, ink and tint; text never uses the stroke.
- Inter for interface, JetBrains Mono with tabular numerals for real machine data only.
- The execution tally (a large mono "×N") is the signature element of every step.
- Flat at rest; shadow only on floating layers and the running node's breathing ring.

## Colors

A cool slate neutral family carries the whole interface; eight saturated state hues appear only as engine state.

### Primary
- **Ledger Ink** (`ink`): the primary voice. Body text, step labels, tallies, the primary button fill, toasts, the focus ring and selected-node outline. The primary action is ink, not a state hue, because no state colour may stand in for brand.

### Neutral
- **Workbench Canvas** (`canvas`): app background, the canvas behind the dot grid, disabled-button fill, unknown worker pill fill.
- **Panel White** (`panel`): top bar, run strip, popover, step nodes at rest, status pills, controls.
- **Hairline** (`line`): every 1px divider and container border: top-bar bottom edge, run strip, popover, canvas controls.
- **Strong Hairline** (`line-strong`): default button border, field border, idle node border, idle edges, dot grid, scrollbars, handles, the "/" brand separator.
- **Secondary Ink** (`ink-2`): workflow name, quiet buttons, field labels, empty and loading text, inline step icons, note details.
- **Tertiary Ink** (`ink-3`): sublabels, keys, run ids, tally labels, fact placeholders, button hints; also the hover border of default buttons.
- **Muted Ink** (`muted-ink`): disabled button text and the idle or pending tally numeral.
- **Hover Wash** (`hover-wash`): hover fill of default and quiet buttons.
- **Ink Hover** (`ink-hover`): hover fill of the primary button.
- **Selection Wash** (`selection-wash`): text selection background.

Not yet tokenized: `muted-ink`, `hover-wash`, `ink-hover` and `selection-wash` are written as hex literals in styles.css (`#94a3b8`, `#f1f5f9`, `#1e293b`, `#dbeafe`) rather than custom properties. The edge and dot-grid colours are also hex literals in WorkflowCanvas.tsx (`#CBD5E1`, `#059669`, `#2563EB`, `#0F172A`, `#F8FAFC`). The values above match the source; they should become variables when the source is next touched.

### State palette
Each state is a triple: **stroke** (borders, edges, rings), **ink** (text, text-safe on white), **tint** (fills).
- **Pending Slate** (`st-pending` / `st-pending-ink` / `st-pending-bg`): steps not yet started; node border goes dashed.
- **Running Blue** (`st-running` / `st-running-ink` / `st-running-bg`): the step executing now, its incoming edge, and the breathing ring.
- **Completed Emerald** (`st-completed` / `st-completed-ink` / `st-completed-bg`): finished steps, traversed edges, worker online, First run badge, valid connection handle.
- **Reused Cyan** (`st-reused` / `st-reused-ink` / `st-reused-bg`): Reused from checkpoint badge.
- **Retrying Amber** (`st-retrying` / `st-retrying-ink` / `st-retrying-bg`): retrying node, countdown note, Retried badge.
- **Deduped Violet** (`st-deduped` / `st-deduped-ink` / `st-deduped-bg`): Deduped by provider badge.
- **Failed Red** (`st-failed` / `st-failed-ink` / `st-failed-bg`): failed node, worker dead, run errors, error toast, reset confirmation, and Kill Worker on hover only.
- **Attention Fuchsia** (`st-attention` / `st-attention-ink` / `st-attention-bg`): needs-attention node and run status.

### Named Rules
**The State-Only Colour Rule.** A hue other than slate appears only where the engine reports that state. Brand, emphasis, navigation and decoration use ink and neutrals. If a coloured element cannot be traced to a run, step, provenance or worker state, it is wrong. The one exception is a destructive button's hover, which previews the failed state it would cause.

**The Stroke-Ink-Tint Rule.** Borders and edges take the stroke, text takes the ink, fills take the tint. Never set small text in a stroke value; the inks exist because several strokes fail 4.5:1 on white.

**The Full-Border Rule.** State is drawn as a full border (1.5px on pills and badges, 2px on nodes) plus an optional tint. Never a side bar, never a gradient.

## Typography

**Display Font:** none; the wordmark is Inter 700.
**Body Font:** Inter (with system-ui, sans-serif), self-hosted variable WOFF2, `font-feature-settings: 'cv11', 'ss01'`.
**Label/Mono Font:** JetBrains Mono (with ui-monospace, monospace), self-hosted variable WOFF2, always tabular numerals.

**Character:** a neutral, legible grotesk for the interface paired with a precise monospace for everything a machine produced. The pairing reads as an instrument panel: humans speak in Inter, the engine speaks in Mono.

### Hierarchy
- **Tally** (Mono 700, 38px, line-height 1, -0.04em): the "×N" execution count on each step. The largest type on screen by design.
- **Wordmark** (700, 19px, -0.025em): "StepLedger" in the top bar.
- **Title** (650, 17px, -0.015em): step labels on their own line, with a 17px inline icon, single line with ellipsis.
- **Fact** (Mono 600, 16px): a step's real output summary; the run's order key in the run strip sits at 700, 16px.
- **Body** (400, 15px, line-height 1.4): root size; workflow name (500; 600 when shown in the run strip), worker pill (600), toasts (500), run strip text.
- **Placeholder** (Inter 500, 15px, `ink-3`): stand-in text where no machine value exists yet ("Not started", "No output yet", "max N attempts").
- **Note** (700, 14.5px): a step's state note in the node's ink; its detail line is 13px `ink-2`.
- **Pill** (700, 14px): step status pills and provenance badges.
- **Button** (600, 14px; 13px on small buttons): all button labels.
- **Label** (700, 13px, 0.02em): run status; field labels are 13px 500.
- **Caption** (13.5px): step sublabel and idempotency key (key in mono).
- **Micro** (600, 13px): the "executions" label under the tally.

### Named Rules
**The Machine-Facts-in-Mono Rule.** Keys, PIDs, epochs, run ids, counts, real outputs and error strings are JetBrains Mono with tabular numerals. Human labels, actions and placeholders standing in for missing data are Inter. Never set a placeholder in mono.

**The Tally Headline Rule.** The execution count is the headline of every step entry and stays the largest numeral on the screen. Nothing else on a node may outsize it.

**The Projector Floor Rule.** On a step node no text drops below 13px; sublabels and keys sit at 13.5px, pills and badges at 14px.

## Layout

A single desktop Studio screen with a hard floor of 1280px wide; the page itself never scrolls (`body` overflow hidden). A CSS grid splits it into a 60px top bar and a full-bleed canvas that fills the rest of the viewport. (The direction contract's 56px top bar was a baseline; the build is 60px.)

The top bar is one flex row (16px side padding, 12px gaps): wordmark, "/" separator and workflow name at left; the worker pill; worker actions; then run actions pushed right, with Run Workflow as the primary. Button groups use 6px gaps.

Responsive behaviour, all above the 1280px floor:
- **Below 1600px:** the "/" separator and workflow name leave the top bar, and the workflow name appears in the run strip instead (15px 600 `ink-2`), so it is moved, never truncated.
- **At 1440px and below:** button hints (the "SIGKILL" tag) hide, and long labels swap to short ones ("Send same order again" becomes "Resend order").

The canvas is a React Flow surface on `canvas` with a dot grid (22px gap, 1.6px dots, `line-strong`). Steps sit in one left-to-right row, 316px wide with 40px between them, fitted to the view with 3% padding and a maximum zoom of 1.25. The run strip pins to the canvas's top-left; zoom controls pin bottom-left; toasts centre at the bottom, 24px up, at most 720px wide.

Spacing rhythm is small and even: 4, 6, 8, 12 and 16px, with node interiors on 10 to 14px padding.

## Elevation & Depth

The system is flat at rest. Depth comes from tone (white panels on the off-white canvas) and 1px hairlines, not shadows. Shadows are reserved for layers that float above the workbench and for the one live signal.

### Shadow Vocabulary
- **Popover lift** (`box-shadow: 0 12px 32px -8px rgb(15 23 42 / 0.18), 0 2px 6px rgb(15 23 42 / 0.06)`): the Run Workflow payload popover.
- **Toast lift** (`box-shadow: 0 10px 28px -8px rgb(15 23 42 / 0.35)`): toasts.
- **Running ring** (keyframes from `0 0 0 0 rgb(37 99 235 / 0.35)` to `0 0 0 12px rgb(37 99 235 / 0)`, 1.6s, infinite): the running step's breathing halo. Under reduced motion it becomes a static `0 0 0 4px rgb(37 99 235 / 0.25)`.

### Named Rules
**The Hairline-at-Rest Rule.** Panels, nodes, strips and controls carry a border and no shadow. A shadow means the element floats (popover, toast) or is live (the running ring). Canvas controls have their library shadow removed for this reason.

**The One Breath Rule.** Only the node executing right now breathes. Supporting motion is limited to the running status spinner, the running edge's dash animation, a 180-200ms pop-in for popover and toast, and 160-260ms colour transitions on `cubic-bezier(0.16, 1, 0.3, 1)`. All loops stop under `prefers-reduced-motion`.

## Shapes

Gently rounded, never soft. Corners step with the size of the object: 4px on focus rings, 6px on fields, badges, run status and the run selector, 8px on buttons and canvas controls, 10px on the run strip and toasts, 12px on step nodes and the popover. Fully rounded (999px) pills mark live status: the worker pill and step status pills. Borders are 1px hairlines for chrome, 1.5px for state pills and badges, and 2px for node outlines, where pending turns dashed. Focus is a 2px ink outline offset 2px (offset 0 on fields); a selected node gets a 2px ink outline offset 3px.

## Components

### Buttons
Restrained and solid: white with a strong hairline by default, ink for the one primary.
- **Shape:** gently rounded (8px), 36px tall, 11px side padding, 7px icon gap, 16px Lucide icons.
- **Default:** panel fill, ink text, `line-strong` border. Hover: `hover-wash` fill, `ink-3` border. Active: 1px downward nudge.
- **Primary:** ink fill and border, white text; hover `ink-hover`. One per surface: Run Workflow (and Run inside its popover).
- **Danger:** looks exactly like a default button at rest. Only on hover does it take the failed triple (`st-failed-ink` text, `st-failed-bg` fill, `st-failed` border). Carries a small mono hint (12px, 500, `ink-3`), e.g. "SIGKILL", hidden at 1440px and below.
- **Quiet:** transparent, `ink-2` text; hover gains `hover-wash` and a hairline. A destructive quiet button (Reset) arms itself on first click, turning to the failed triple with "Click again…" text for 3 seconds.
- **Small:** 30px tall, 10px padding, 13px text; used inside nodes and the run strip.
- **Disabled:** `muted-ink` text, hairline border, canvas fill, not-allowed cursor.
- **Long and short labels:** a button may carry both; the short one shows at 1440px and below.

### Status pills and badges
- **Worker pill:** 36px fully rounded, 1.5px border, 600 weight, a 10px current-colour dot, mono PID and epoch separated by 45%-opacity dots. Online uses the completed triple, dead the failed triple, unknown `ink-2` on canvas.
- **Step status pill:** 28px fully rounded, 14px 700, 14px icon; white fill, the node's stroke as border and its ink as text.
- **Provenance badges:** 28px, 6px corners, 1.5px border, 14px 700, 13px icon, the full state triple: Reused (cyan), Retried (amber), Deduped (violet). First run is completed ink on white with a lightened emerald border.
- **Run status:** 6px corners, 1.5px border, 13px 700, 0.02em tracking, state triple.

### Inputs / Fields
- **Style:** 38px tall, 6px corners, `line-strong` border, white fill, 14px mono value, labels above at 13px 500 `ink-2`.
- **Focus:** 2px ink outline at offset 0 and an ink border.

### Navigation
- **Top bar:** 60px, panel fill, hairline bottom border, layered above the canvas. Wordmark in ink, workflow name in `ink-2` (moves to the run strip below 1600px).
- **Run strip:** a white strip with hairline border and 10px corners at the canvas's top-left: workflow name (below 1600px), run status, order key (mono 700 16px), a mono run selector or run id, and run errors in `st-failed-ink`.

### Popover and toasts
- **Popover:** 340px, 16px padding, 12px gaps, hairline border, 12px corners, popover lift, opens 8px below its anchor. Title 15px 600. Actions right-aligned.
- **Toast:** ink fill, white 15px 500 text, 10px corners, toast lift; errors fill with `st-failed-ink`.

### Step node (signature component)
The ledger entry. 316px wide, white, 12px corners, 2px border in the state stroke (idle uses `line-strong`; pending is dashed). Running, retrying, failed and attention nodes take their state tint as fill; running also breathes.
- **Head (72px):** the label on its own line with an inline 17px `ink-2` step icon (no icon box); beneath it a meta row with the sublabel (13.5px `ink-3`) at left and the status pill at right.
- **Body (66px):** the tally ("×N" mono 38px, muted when idle or pending) with its 13px label, beside the output summary (mono 16px 600, real data only, otherwise an Inter 15px 500 `ink-3` placeholder) and short key (mono 13.5px `ink-3`).
- **Foot:** state note in the node's ink at 14.5px 700 with a 13px `ink-2` detail line (retry countdown, error class, or the attention prompt with small Retry anyway / Mark done buttons), or provenance badges.
- Internal dividers are 1px, mixing 30% of the state stroke into the hairline. Connection handles (12px, white, `line-strong` border) appear only on hover and are pinned 107px from the top, level with the tally row, so a taller retrying or attention node never bends its edges.

### Edges
Straight lines between pinned handles. Idle edges are `line-strong` at 2px; traversed edges are `st-completed` at 2.5px; the edge into a running step is `st-running` at 2.5px and animated; a selected edge is ink at 3px. Closed 18px arrowheads match the stroke.

## Do's and Don'ts

### Do:
- **Do** keep the canvas `#F8FAFC`, panels white and dividers 1px `#E2E8F0`; these are pinned.
- **Do** colour an element only from the state palette that matches its engine state, using stroke for borders, ink for text and tint for fills.
- **Do** set every key, PID, epoch, count, real output and error in JetBrains Mono with tabular numerals.
- **Do** keep the execution tally the largest numeral on every step.
- **Do** make the primary action ink (`#0F172A`), one per surface.
- **Do** show state with full borders and tints: 1.5px on pills and badges, 2px on nodes, dashed for pending.
- **Do** keep destructive buttons neutral at rest and reveal red only on hover.
- **Do** move or shorten content at narrower widths instead of truncating it.
- **Do** honour `prefers-reduced-motion` by stopping every loop and leaving a static cue.

### Don't:
- **Don't** use a state hue for branding, emphasis, links or decoration.
- **Don't** set small text in a state stroke colour; use its ink.
- **Don't** set placeholders or human labels in mono.
- **Don't** drop step-node text below 13px.
- **Don't** use decorative gradients anywhere.
- **Don't** wrap chrome in generic SaaS cards or build dashboards of metric cards.
- **Don't** use side-stripe accent borders to mark state.
- **Don't** add shadows to resting panels, nodes or strips.
- **Don't** animate anything idle; only the running step breathes.
