/** Condition rule editor + simple scalar/info parameter editors for Inspector nodes. */
import { Plus, X } from 'lucide-react';
import type { Guardrails, Metric, NodeConfig, Rule } from '../../api';
import { METRIC_OPTIONS, type NodeSpec } from '../nodeSpecs';
import { clampInt } from './helpers';

const RULE_OPS: readonly Rule['op'][] = ['>', '>=', '<', '<=', '=='];

function ConditionEditor({
  config,
  onChange,
}: {
  config: Extract<NodeConfig, { kind: 'condition' }>;
  onChange: (next: NodeConfig) => void;
}) {
  const updateRule = (idx: number, patch: Partial<Rule>) => {
    const nextRules = config.rules.map((r, i) => (i === idx ? { ...r, ...patch } : r));
    onChange({ ...config, rules: nextRules });
  };

  const removeRule = (idx: number) => {
    onChange({ ...config, rules: config.rules.filter((_, i) => i !== idx) });
  };

  const addRule = () => {
    if (config.rules.length >= 8) return;
    onChange({
      ...config,
      rules: [...config.rules, { metric: 'base.goldPlusElixir', op: '>', value: 500_000 }],
    });
  };

  const seenCounts = new Map<string, number>();

  return (
    <div className="inspector-section">
      <div className="inspector-row-between">
        <span className="inspector-section-title">Match mode</span>
        <fieldset className="segmented" aria-label="Condition match mode">
          <legend className="sr-only">Condition match mode</legend>
          <button
            type="button"
            className={config.mode === 'all' ? 'is-active' : ''}
            aria-pressed={config.mode === 'all'}
            onClick={() => onChange({ ...config, mode: 'all' })}
          >
            All (AND)
          </button>
          <button
            type="button"
            className={config.mode === 'any' ? 'is-active' : ''}
            aria-pressed={config.mode === 'any'}
            onClick={() => onChange({ ...config, mode: 'any' })}
          >
            Any (OR)
          </button>
        </fieldset>
      </div>

      <div className="rules-list">
        {config.rules.map((rule, idx) => {
          const baseKey = `${rule.metric}:${rule.op}:${rule.value}`;
          const count = (seenCounts.get(baseKey) ?? 0) + 1;
          seenCounts.set(baseKey, count);
          const ruleKey = `${baseKey}#${count}`;
          return (
            <div key={ruleKey} className="rule-row">
              <select
                aria-label={`Rule ${idx + 1} metric`}
                value={rule.metric}
                onChange={(e) => updateRule(idx, { metric: e.target.value as Metric })}
              >
                {METRIC_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <select
                aria-label={`Rule ${idx + 1} operator`}
                className="rule-op mono"
                value={rule.op}
                onChange={(e) => updateRule(idx, { op: e.target.value as Rule['op'] })}
              >
                {RULE_OPS.map((op) => (
                  <option key={op} value={op}>
                    {op}
                  </option>
                ))}
              </select>
              <input
                type="number"
                aria-label={`Rule ${idx + 1} threshold`}
                className="rule-val mono"
                value={rule.value}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  updateRule(idx, { value: Number.isFinite(v) ? v : 0 });
                }}
              />
              <button
                type="button"
                className="btn btn-sm btn-quiet rule-del"
                onClick={() => removeRule(idx)}
                aria-label={`Remove rule ${idx + 1}`}
                title="Remove rule"
              >
                <X size={13} aria-hidden />
              </button>
            </div>
          );
        })}
        {config.rules.length === 0 && (
          <p className="inspector-hint">No numeric rules. Add a rule or require dead base.</p>
        )}
      </div>

      <button type="button" className="btn btn-sm" onClick={addRule} disabled={config.rules.length >= 8}>
        <Plus size={13} aria-hidden />
        Add rule ({config.rules.length}/8)
      </button>

      <label className="check-row">
        <input
          type="checkbox"
          checked={config.requireDeadBase}
          onChange={(e) => onChange({ ...config, requireDeadBase: e.target.checked })}
        />
        <span>Require dead base (collectors full ≥ 2)</span>
      </label>
    </div>
  );
}

export function SimpleNodeConfigEditor({
  config,
  spec,
  guardrails,
  onChange,
}: {
  config: NodeConfig;
  spec: NodeSpec;
  guardrails: Guardrails;
  onChange: (next: NodeConfig) => void;
}) {
  switch (config.kind) {
    case 'condition':
      return <ConditionEditor config={config} onChange={onChange} />;
    case 'verify_army':
      return (
        <div className="inspector-section">
          <label className="check-row">
            <input
              type="checkbox"
              checked={config.requireSpells}
              onChange={(e) => onChange({ ...config, requireSpells: e.target.checked })}
            />
            <span>Require spells ready</span>
          </label>
          <label className="field">
            <span>Wait for ready (ms)</span>
            <input
              type="number"
              className="mono"
              min={0}
              max={120_000}
              step={1000}
              value={config.waitForReadyMs}
              onChange={(e) =>
                onChange({ ...config, waitForReadyMs: clampInt(e.target.value, 0, 120_000, config.waitForReadyMs) })
              }
            />
          </label>
        </div>
      );
    case 'train_army':
      return (
        <div className="inspector-section">
          <label className="check-row">
            <input
              type="checkbox"
              checked={config.waitUntilReady}
              onChange={(e) => onChange({ ...config, waitUntilReady: e.target.checked })}
            />
            <span>Wait until army reaches 100%</span>
          </label>
          <label className="field">
            <span>Timeout (ms)</span>
            <input
              type="number"
              className="mono"
              min={1000}
              max={120_000}
              step={1000}
              value={config.timeoutMs}
              onChange={(e) =>
                onChange({ ...config, timeoutMs: clampInt(e.target.value, 1000, 120_000, config.timeoutMs) })
              }
            />
          </label>
        </div>
      );
    case 'return_home':
      return (
        <div className="inspector-section">
          <label className="check-row">
            <input
              type="checkbox"
              checked={config.retrain}
              onChange={(e) => onChange({ ...config, retrain: e.target.checked })}
            />
            <span>Queue army retrain after returning home</span>
          </label>
        </div>
      );
    case 'wall_dump':
      return (
        <div className="inspector-section">
          <label className="field">
            <span>Keep gold above</span>
            <input
              type="number"
              className="mono"
              min={0}
              max={8_000_000}
              step={100_000}
              value={config.keepGoldAbove}
              onChange={(e) =>
                onChange({
                  ...config,
                  keepGoldAbove: clampInt(e.target.value, 0, 8_000_000, config.keepGoldAbove),
                })
              }
            />
          </label>
          <label className="field">
            <span>Max walls per raid (1–20)</span>
            <input
              type="number"
              className="mono"
              min={1}
              max={20}
              value={config.maxWalls}
              onChange={(e) => onChange({ ...config, maxWalls: clampInt(e.target.value, 1, 20, config.maxWalls) })}
            />
          </label>
          <p className="inspector-hint">Each wall upgrade costs 500,000 gold and writes its own action intent.</p>
        </div>
      );
    case 'delay':
      return (
        <div className="inspector-section">
          <div className="field-row">
            <label className="field">
              <span>Duration (ms)</span>
              <input
                type="number"
                className="mono"
                min={0}
                max={3_600_000}
                step={500}
                value={config.ms}
                onChange={(e) => onChange({ ...config, ms: clampInt(e.target.value, 0, 3_600_000, config.ms) })}
              />
            </label>
            <label className="field">
              <span>Jitter (ms)</span>
              <input
                type="number"
                className="mono"
                min={0}
                max={60_000}
                step={100}
                value={config.jitterMs}
                onChange={(e) => onChange({ ...config, jitterMs: clampInt(e.target.value, 0, 60_000, config.jitterMs) })}
              />
            </label>
          </div>
          <p className="inspector-hint">Wake deadline is persisted in SQLite; kills or restarts never reset the timer.</p>
        </div>
      );
    case 'loop':
      return (
        <div className="inspector-section">
          <label className="field">
            <span>Raid count (1–{guardrails.maxRaids})</span>
            <input
              type="number"
              className="mono"
              min={1}
              max={25}
              value={config.count}
              onChange={(e) => onChange({ ...config, count: clampInt(e.target.value, 1, 25, config.count) })}
            />
          </label>
          <p className={config.count > guardrails.maxRaids ? 'inspector-warn' : 'inspector-hint'}>
            {config.count > guardrails.maxRaids
              ? `Exceeds Max raids guardrail (${guardrails.maxRaids}). Lower count or raise the guardrail.`
              : `Capped by the Max raids guardrail (${guardrails.maxRaids}). Connect "Loop" back into the raid body.`}
          </p>
        </div>
      );
    case 'notify':
      return (
        <div className="inspector-section">
          <label className="field">
            <span>Alert title</span>
            <input
              type="text"
              name="notifyTitle"
              autoComplete="off"
              maxLength={120}
              value={config.title}
              onChange={(e) => onChange({ ...config, title: e.target.value })}
            />
          </label>
          <label className="field">
            <span>Message</span>
            <textarea
              rows={3}
              maxLength={500}
              value={config.message}
              onChange={(e) => onChange({ ...config, message: e.target.value })}
            />
          </label>
          <p className="inspector-hint">Enqueued transactionally in the Discord webhook outbox with dedupe key.</p>
        </div>
      );
    default:
      return (
        <div className="inspector-info-box">
          <p>{spec.description}</p>
          <p className="inspector-hint">No additional parameters required for this block.</p>
        </div>
      );
  }
}
