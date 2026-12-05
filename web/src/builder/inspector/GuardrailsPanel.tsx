/** Workflow Guardrails Inspector panel (when no canvas node is selected). */
import { Lock, Shield } from 'lucide-react';
import type { Guardrails } from '../../api';
import { clampInt } from './helpers';

export interface GuardrailsPanelProps {
  guardrails: Guardrails;
  onChange: (next: Guardrails) => void;
}

export function GuardrailsPanel({ guardrails, onChange }: GuardrailsPanelProps) {
  return (
    <aside className="builder-inspector" aria-label="Workflow guardrails">
      <div className="inspector-head">
        <div className="inspector-head-title">
          <span className="raid-node-icon accent-gold">
            <Shield size={15} aria-hidden />
          </span>
          <div className="inspector-head-meta">
            <h2>Guardrails</h2>
            <span className="muted">Enforced before every tap</span>
          </div>
        </div>
      </div>

      <div className="inspector-scroll">
        <div className="locked-guardrails">
          <div className="locked-row">
            <Lock size={14} className="locked-icon" aria-hidden />
            <div className="locked-body">
              <div className="locked-title">Zero gem spend: always on</div>
              <div className="muted">Gem delta must stay 0; GEM_CONFIRM is hard-blocked.</div>
            </div>
          </div>
          <div className="locked-row">
            <Lock size={14} className="locked-icon" aria-hidden />
            <div className="locked-body">
              <div className="locked-title">Screen check before every tap: always on</div>
              <div className="muted">Worker senses and verifies screen anchors before acting.</div>
            </div>
          </div>
        </div>

        <div className="inspector-divider" />

        <div className="inspector-section">
          <label className="field">
            <span>Max raids (1–25)</span>
            <input
              type="number"
              className="mono"
              min={1}
              max={25}
              value={guardrails.maxRaids}
              onChange={(e) =>
                onChange({ ...guardrails, maxRaids: clampInt(e.target.value, 1, 25, guardrails.maxRaids) })
              }
            />
          </label>

          <label className="field">
            <span>Min trophy floor (0–6000)</span>
            <input
              type="number"
              className="mono"
              min={0}
              max={6000}
              step={50}
              value={guardrails.minTrophyFloor}
              onChange={(e) =>
                onChange({
                  ...guardrails,
                  minTrophyFloor: clampInt(e.target.value, 0, 6000, guardrails.minTrophyFloor),
                })
              }
            />
          </label>

          <label className="field">
            <span>Max consecutive skips (1–50)</span>
            <input
              type="number"
              className="mono"
              min={1}
              max={50}
              value={guardrails.maxConsecutiveSkips}
              onChange={(e) =>
                onChange({
                  ...guardrails,
                  maxConsecutiveSkips: clampInt(e.target.value, 1, 50, guardrails.maxConsecutiveSkips),
                })
              }
            />
          </label>

          <div className="field-row">
            <label className="field">
              <span>Max run minutes</span>
              <input
                type="number"
                className="mono"
                min={1}
                max={240}
                value={guardrails.maxRunMinutes}
                onChange={(e) =>
                  onChange({
                    ...guardrails,
                    maxRunMinutes: clampInt(e.target.value, 1, 240, guardrails.maxRunMinutes),
                  })
                }
              />
            </label>
            <label className="field">
              <span>Max taps / sec</span>
              <input
                type="number"
                className="mono"
                min={1}
                max={10}
                value={guardrails.maxTapsPerSecond}
                onChange={(e) =>
                  onChange({
                    ...guardrails,
                    maxTapsPerSecond: clampInt(e.target.value, 1, 10, guardrails.maxTapsPerSecond),
                  })
                }
              />
            </label>
          </div>
        </div>
      </div>

      <div className="inspector-foot">
        <span className="muted">Select any block on the canvas to edit its parameters.</span>
      </div>
    </aside>
  );
}
