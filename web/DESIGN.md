---
name: RaidLedger Studio
description: Clash Tactical War-Room — a dark slate and warm charcoal automation IDE with Clash resource accents, hairline stone borders, tabular telemetry, and glyph+word+colour state marks.
colors:
  bg-void: "#0f1115"
  bg-base: "#14171d"
  bg-panel: "#1a1e26"
  bg-elevated: "#212630"
  bg-inset: "#11141a"
  border: "#2a303c"
  border-strong: "#3b4354"
  ink: "#f5f2eb"
  ink-2: "#b4b0a8"
  ink-3: "#8a867e"
  gold: "#eab308"
  gold-ink: "#facc15"
  gold-tint: "#2a2411"
  elixir: "#d946ef"
  elixir-ink: "#e879f9"
  elixir-tint: "#2b1530"
  dark-elixir: "#8b5cf6"
  dark-elixir-ink: "#a78bfa"
  dark-elixir-tint: "#1e1833"
  emerald: "#22c55e"
  emerald-ink: "#4ade80"
  emerald-tint: "#11281b"
  crimson: "#ef4444"
  crimson-ink: "#f87171"
  crimson-tint: "#2d1417"
  amber: "#f59e0b"
  amber-ink: "#fbbf24"
  amber-tint: "#2b200f"
  teal: "#14b8a6"
  teal-ink: "#2dd4bf"
  teal-tint: "#102826"
  cobalt: "#3b82f6"
  cobalt-ink: "#60a5fa"
  cobalt-tint: "#142238"
typography:
  display:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 650
    lineHeight: 1.35
    letterSpacing: "-0.015em"
  body:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "13.5px"
    fontWeight: 500
    lineHeight: 1.45
  label:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "11.5px"
    fontWeight: 650
    lineHeight: 1.2
  mono:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "12.5px"
    fontWeight: 500
    lineHeight: 1.4
    fontFeature: "tabular-nums"
rounded:
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "10px"
  full: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
---

# Design System: RaidLedger Studio — Clash Tactical War-Room

## Creative North Star
An elite Clash of Clans tactical automation IDE built on warm charcoal and dark slate stone surfaces (`#0F1115` → `#14171D` → `#1A1E26`), framed by crisp 1px stone and muted-gold hairlines, with authentic Clash resource hues reserved strictly for semantic meaning:

- **Gold (`#EAB308` / `#FACC15`)**: primary tactical action (**Lock & Queue**), active focus/selection, loot & loop control.
- **Elixir (`#D946EF` / `#E879F9`)**: conditional logic (`condition`, `script_condition`) and game-replayed idempotency hits.
- **Dark Elixir (`#8B5CF6` / `#A78BFA`)**: operator attention (`NEEDS_ATTENTION`) and reconciliation markers.
- **Emerald (`#22C55E` / `#4ADE80`)**: verified army, completed steps, online worker/game health, closed breaker.
- **Crimson (`#EF4444` / `#F87171`)**: irreversible game actions (`BATTLE_START`, `TRAIN`, `WALL_UPGRADE`), validation errors, guardrail blocks, failed/dead states.
- **Amber (`#F59E0B` / `#FBBF24`)**: waiting (delay/network) and retrying states.
- **Teal (`#14B8A6` / `#2DD4BF`)**: reused checkpoint provenance.
- **Cobalt (`#3B82F6` / `#60A5FA`)**: navigation/search game actions.

## Hard Craft Rules
1. **No AI-slop chrome**: zero gradients, zero glassmorphism/backdrop-blur, zero neon outer glows, zero nested card clutter, zero one-sided accent bars on rounded boxes.
2. **Status = glyph + word + colour**: every status chip renders a distinct glyph, readable word, and semantic colour token (`≥ 4.5:1` contrast).
3. **Typography**: self-hosted `Inter` for UI labels and copy; `JetBrains Mono` with `tabular-nums` for IDs, PIDs, epochs, hashes, counts, coordinates, cron expressions, and scripts.
4. **Two elevations only**: flat 1px stone hairlines for layout panes; soft offset shadow (`0 12px 32px -12px rgba(0,0,0,0.65)`) only for floating popovers, modals, and toasts.
5. **Accessible & Calm Motion**: visible `#EAB308` focus rings on all interactive elements, `aria-live="polite"` on telemetry and outcome summaries, `≤ 200 ms` `transform`/`opacity` transitions, nothing animates during canvas drag, full `prefers-reduced-motion` support.
