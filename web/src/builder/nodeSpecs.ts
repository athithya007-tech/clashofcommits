/**
 * Complete catalogue of all 14 RaidLedger node kinds for the visual Builder (PRD §5.3 & §9.3).
 * Output handles are kept strictly synchronized with shared/graph.ts OUTPUT_HANDLES.
 */
import type { Guardrails, Metric, NodeConfig, NodeKind } from '../api';

export type PaletteGroup = 'Flow' | 'Game' | 'Logic';
export type ActionClassLabel = 'CONTROL' | 'OBSERVE' | 'NAVIGATE' | 'IRREVERSIBLE' | 'PURE' | 'OUTBOX';
export type NodeAccent = 'gold' | 'emerald' | 'cobalt' | 'elixir' | 'crimson' | 'dark-elixir' | 'amber';

export interface OutputHandleSpec {
  id: string;
  label: string;
}

export interface NodeSpec {
  kind: NodeKind;
  group: PaletteGroup;
  label: string;
  description: string;
  actionClass: ActionClassLabel;
  accent: NodeAccent;
  hasInput: boolean;
  outputs: readonly OutputHandleSpec[];
  defaultConfig: () => NodeConfig;
  summarize: (config: NodeConfig) => string;
}

export const METRIC_OPTIONS: readonly { value: Metric; label: string }[] = [
  { value: 'base.goldPlusElixir', label: 'Base Gold + Elixir' },
  { value: 'base.gold', label: 'Base Gold' },
  { value: 'base.elixir', label: 'Base Elixir' },
  { value: 'base.dark', label: 'Base Dark Elixir' },
  { value: 'base.collectorsFull', label: 'Collectors Full (0–3)' },
  { value: 'village.gold', label: 'Village Gold' },
  { value: 'village.elixir', label: 'Village Elixir' },
  { value: 'village.dark', label: 'Village Dark Elixir' },
  { value: 'village.trophies', label: 'Village Trophies' },
  { value: 'village.goldStoragePct', label: 'Gold Storage %' },
  { value: 'village.elixirStoragePct', label: 'Elixir Storage %' },
  { value: 'army.percent', label: 'Army Ready %' },
  { value: 'raidIndex', label: 'Raid Index' },
  { value: 'searchAttempt', label: 'Search Attempt' },
];

export const DEFAULT_GUARDRAILS: Guardrails = {
  zeroGemSpend: true,
  maxRaids: 10,
  minTrophyFloor: 1800,
  maxConsecutiveSkips: 15,
  maxRunMinutes: 60,
  requireScreenAssertion: true,
  maxTapsPerSecond: 5,
};

function fmtK(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

export const NODE_SPECS: Record<NodeKind, NodeSpec> = {
  trigger: {
    kind: 'trigger',
    group: 'Flow',
    label: 'Start',
    description: 'Entry point for manual or cron-scheduled runs.',
    actionClass: 'CONTROL',
    accent: 'gold',
    hasInput: false,
    outputs: [{ id: 'out', label: '' }],
    defaultConfig: () => ({ kind: 'trigger' }),
    summarize: () => 'Manual or cron trigger',
  },
  loop: {
    kind: 'loop',
    group: 'Flow',
    label: 'Loop for N Raids',
    description: 'Repeat raid body up to N times (capped by maxRaids).',
    actionClass: 'CONTROL',
    accent: 'gold',
    hasInput: true,
    outputs: [
      { id: 'loop', label: 'Loop' },
      { id: 'done', label: 'Done' },
    ],
    defaultConfig: () => ({ kind: 'loop', count: 10 }),
    summarize: (c) => (c.kind === 'loop' ? `Repeat ×${c.count} raids` : ''),
  },
  delay: {
    kind: 'delay',
    group: 'Flow',
    label: 'Delay',
    description: 'Durable wall-clock timer that survives server kills.',
    actionClass: 'CONTROL',
    accent: 'amber',
    hasInput: true,
    outputs: [{ id: 'out', label: '' }],
    defaultConfig: () => ({ kind: 'delay', ms: 3000, jitterMs: 500 }),
    summarize: (c) => (c.kind === 'delay' ? `${(c.ms / 1000).toFixed(1)}s ± ${c.jitterMs}ms` : ''),
  },
  notify: {
    kind: 'notify',
    group: 'Flow',
    label: 'Notify (Discord)',
    description: 'Enqueue transactional webhook embed alert.',
    actionClass: 'OUTBOX',
    accent: 'dark-elixir',
    hasInput: true,
    outputs: [{ id: 'out', label: '' }],
    defaultConfig: () => ({ kind: 'notify', title: 'Farming run complete', message: 'Raids finished cleanly.' }),
    summarize: (c) => (c.kind === 'notify' ? c.title : ''),
  },
  read_village: {
    kind: 'read_village',
    group: 'Game',
    label: 'Read Village',
    description: 'Ensure HOME and OCR gold, elixir, dark, gems & trophies.',
    actionClass: 'OBSERVE',
    accent: 'cobalt',
    hasInput: true,
    outputs: [{ id: 'out', label: '' }],
    defaultConfig: () => ({ kind: 'read_village' }),
    summarize: () => 'OCR HOME HUD bar',
  },
  verify_army: {
    kind: 'verify_army',
    group: 'Game',
    label: 'Verify Army & Spells',
    description: 'Open ARMY, check 100% troops & spell indicator.',
    actionClass: 'NAVIGATE',
    accent: 'emerald',
    hasInput: true,
    outputs: [
      { id: 'ready', label: 'Ready' },
      { id: 'not_ready', label: 'Not ready' },
    ],
    defaultConfig: () => ({ kind: 'verify_army', requireSpells: true, waitForReadyMs: 15_000 }),
    summarize: (c) =>
      c.kind === 'verify_army'
        ? `${c.requireSpells ? 'Army + Spells' : 'Army only'} · wait ${Math.round(c.waitForReadyMs / 1000)}s`
        : '',
  },
  train_army: {
    kind: 'train_army',
    group: 'Game',
    label: 'Train Army',
    description: 'Irreversible TRAIN intent; auto-cancels gem trap.',
    actionClass: 'IRREVERSIBLE',
    accent: 'crimson',
    hasInput: true,
    outputs: [{ id: 'out', label: '' }],
    defaultConfig: () => ({ kind: 'train_army', waitUntilReady: true, timeoutMs: 15_000 }),
    summarize: (c) =>
      c.kind === 'train_army' ? (c.waitUntilReady ? `Train & wait (${Math.round(c.timeoutMs / 1000)}s)` : 'Train async') : '',
  },
  search_match: {
    kind: 'search_match',
    group: 'Game',
    label: 'Search for Match',
    description: 'Tap ATTACK, wait for MATCH_FOUND, OCR enemy loot.',
    actionClass: 'NAVIGATE',
    accent: 'cobalt',
    hasInput: true,
    outputs: [{ id: 'out', label: '' }],
    defaultConfig: () => ({ kind: 'search_match' }),
    summarize: () => 'Find base + OCR loot',
  },
  click_next: {
    kind: 'click_next',
    group: 'Game',
    label: 'Click Next',
    description: 'Skip base (checked by skip cap) and return to Search.',
    actionClass: 'NAVIGATE',
    accent: 'cobalt',
    hasInput: true,
    outputs: [{ id: 'out', label: '' }],
    defaultConfig: () => ({ kind: 'click_next' }),
    summarize: () => 'Skip → loop to Search',
  },
  deploy_pattern: {
    kind: 'deploy_pattern',
    group: 'Game',
    label: 'Deploy Saved Pattern',
    description: 'Irreversible BATTLE_START with idempotency key.',
    actionClass: 'IRREVERSIBLE',
    accent: 'crimson',
    hasInput: true,
    outputs: [{ id: 'out', label: '' }],
    defaultConfig: () => ({
      kind: 'deploy_pattern',
      patternName: 'Perimeter Barch',
      points: [
        { u: 0.0417, v: 0.2917 },
        { u: 0.0417, v: 0.5417 },
        { u: 0.0417, v: 0.7917 },
        { u: 0.2917, v: 0.0417 },
        { u: 0.5417, v: 0.0417 },
        { u: 0.7917, v: 0.0417 },
      ],
    }),
    summarize: (c) => (c.kind === 'deploy_pattern' ? `${c.patternName || 'Pattern'} · ${c.points.length} pts` : ''),
  },
  return_home: {
    kind: 'return_home',
    group: 'Game',
    label: 'Return Home & Retrain',
    description: 'Exit battle summary, read village, optionally retrain.',
    actionClass: 'NAVIGATE',
    accent: 'emerald',
    hasInput: true,
    outputs: [{ id: 'out', label: '' }],
    defaultConfig: () => ({ kind: 'return_home', retrain: true }),
    summarize: (c) => (c.kind === 'return_home' ? (c.retrain ? 'Return + queue retrain' : 'Return only') : ''),
  },
  wall_dump: {
    kind: 'wall_dump',
    group: 'Game',
    label: 'Dump Loot into Walls',
    description: 'Spend excess gold on walls with per-wall intents.',
    actionClass: 'IRREVERSIBLE',
    accent: 'crimson',
    hasInput: true,
    outputs: [{ id: 'out', label: '' }],
    defaultConfig: () => ({ kind: 'wall_dump', keepGoldAbove: 1_000_000, maxWalls: 3 }),
    summarize: (c) =>
      c.kind === 'wall_dump' ? `Keep ≥ ${fmtK(c.keepGoldAbove)} · max ${c.maxWalls}` : '',
  },
  condition: {
    kind: 'condition',
    group: 'Logic',
    label: 'Loot Condition',
    description: 'Branch Yes/No on OCR loot rules and dead-base flag.',
    actionClass: 'PURE',
    accent: 'elixir',
    hasInput: true,
    outputs: [
      { id: 'yes', label: 'Yes' },
      { id: 'no', label: 'No' },
    ],
    defaultConfig: () => ({
      kind: 'condition',
      mode: 'all',
      rules: [{ metric: 'base.goldPlusElixir', op: '>', value: 800_000 }],
      requireDeadBase: true,
    }),
    summarize: (c) => {
      if (c.kind !== 'condition') return '';
      const first = c.rules[0];
      const ruleText = first ? `${first.metric.replace(/^base\./, '')} ${first.op} ${fmtK(first.value)}` : 'No rules';
      const extra = c.rules.length > 1 ? ` (+${c.rules.length - 1})` : '';
      return `${ruleText}${extra}${c.requireDeadBase ? ' · Dead' : ''}`;
    },
  },
  script_condition: {
    kind: 'script_condition',
    group: 'Logic',
    label: 'Custom Script',
    description: 'Sandboxed QuickJS WASM verdict (fail-closed to No).',
    actionClass: 'PURE',
    accent: 'elixir',
    hasInput: true,
    outputs: [
      { id: 'yes', label: 'Yes' },
      { id: 'no', label: 'No' },
    ],
    defaultConfig: () => ({
      kind: 'script_condition',
      code: `const loot = (input.base?.gold ?? 0) + (input.base?.elixir ?? 0);\nreturn { verdict: loot > 750000 ? 'yes' : 'no', reason: 'loot=' + loot };`,
    }),
    summarize: () => 'QuickJS WASM · 200ms cap',
  },
};

export const PALETTE_GROUPS: readonly { group: PaletteGroup; kinds: readonly NodeKind[] }[] = [
  { group: 'Flow', kinds: ['trigger', 'loop', 'delay', 'notify'] },
  {
    group: 'Game',
    kinds: [
      'read_village',
      'verify_army',
      'train_army',
      'search_match',
      'click_next',
      'deploy_pattern',
      'return_home',
      'wall_dump',
    ],
  },
  { group: 'Logic', kinds: ['condition', 'script_condition'] },
];
