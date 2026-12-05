/** 12×12 troop deploy zone pattern editor for deploy_pattern nodes. */
import { PATTERN_GRID, patternCellToPoint } from '../../../../shared/game-contract';
import type { NodeConfig } from '../../api';
import { PERIMETER_PRESET, pointToCellKey } from './helpers';

export function DeployPatternEditor({
  config,
  onChange,
}: {
  config: Extract<NodeConfig, { kind: 'deploy_pattern' }>;
  onChange: (next: NodeConfig) => void;
}) {
  const activeSet = new Set(config.points.map(pointToCellKey));

  const toggleCell = (col: number, row: number) => {
    const key = `${col}:${row}`;
    if (activeSet.has(key)) {
      const nextPts = config.points.filter((p) => pointToCellKey(p) !== key);
      onChange({ ...config, points: nextPts });
    } else {
      if (config.points.length >= 40) return;
      onChange({ ...config, points: [...config.points, patternCellToPoint(col, row)] });
    }
  };

  return (
    <div className="inspector-section">
      <label className="field">
        <span>Pattern name</span>
        <input
          type="text"
          name="patternName"
          autoComplete="off"
          maxLength={40}
          value={config.patternName}
          onChange={(e) => onChange({ ...config, patternName: e.target.value })}
        />
      </label>

      <div className="inspector-row-between">
        <span className="inspector-section-title">
          Drop zone (12×12) · <span className="mono">{config.points.length} / 40</span>
        </span>
        <div className="deploy-actions">
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={() => onChange({ ...config, points: PERIMETER_PRESET })}
          >
            Perimeter
          </button>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={() => onChange({ ...config, points: [] })}
            disabled={config.points.length === 0}
          >
            Clear
          </button>
        </div>
      </div>

      <fieldset className="deploy-grid" aria-label="12 by 12 troop deploy pattern grid">
        <legend className="sr-only">12 by 12 troop deploy pattern grid</legend>
        {Array.from({ length: PATTERN_GRID * PATTERN_GRID }, (_, idx) => {
          const row = Math.floor(idx / PATTERN_GRID);
          const col = idx % PATTERN_GRID;
          const key = `${col}:${row}`;
          const isActive = activeSet.has(key);
          const dist = Math.abs(col - 5.5) + Math.abs(row - 5.5);
          const isBaseCore = dist <= 3.5;
          const isBaseRing = dist > 3.5 && dist <= 5;
          return (
            <button
              key={key}
              type="button"
              className={`deploy-cell${isBaseCore ? ' is-core' : isBaseRing ? ' is-ring' : ''}${isActive ? ' is-active' : ''}`}
              onClick={() => toggleCell(col, row)}
              aria-pressed={isActive}
              aria-label={`Cell col ${col + 1}, row ${row + 1}${isActive ? ' (deploy point)' : ''}`}
              title={`(${col + 1}, ${row + 1})`}
            />
          );
        })}
      </fieldset>

      <p className={config.points.length === 0 ? 'inspector-warn' : 'inspector-hint'}>
        {config.points.length === 0
          ? 'Add at least 1 deploy point (max 40).'
          : 'Click cells around the diamond base silhouette to toggle troop taps. Mapped to field 300..779 × 100..499.'}
      </p>
    </div>
  );
}
