/**
 * Left 240px drag-and-drop node palette (PRD §9.3).
 * HTML5 drag sets `application/raidledger-kind`; clicking adds at viewport centre.
 */
import type { DragEvent } from 'react';
import type { NodeKind } from '../api';
import { NODE_SPECS, PALETTE_GROUPS } from './nodeSpecs';
import { nodeKindIcon } from './RaidNode';

export interface PaletteProps {
  onAddNode: (kind: NodeKind) => void;
}

export function Palette({ onAddNode }: PaletteProps) {
  const onDragStart = (e: DragEvent<HTMLButtonElement>, kind: NodeKind) => {
    e.dataTransfer.setData('application/raidledger-kind', kind);
    e.dataTransfer.effectAllowed = 'move';
  };

  return (
    <aside className="builder-palette" aria-label="Node palette">
      <div className="palette-head">
        <h2>Blocks</h2>
        <span className="muted">Drag or click</span>
      </div>

      <div className="palette-scroll">
        {PALETTE_GROUPS.map(({ group, kinds }) => (
          <section key={group} className="palette-group">
            <h3 className="palette-group-title">{group}</h3>
            <div className="palette-list">
              {kinds.map((kind) => {
                const spec = NODE_SPECS[kind];
                return (
                  <button
                    key={kind}
                    type="button"
                    draggable
                    onDragStart={(e) => onDragStart(e, kind)}
                    onClick={() => onAddNode(kind)}
                    className="palette-item"
                    title={`Drag onto canvas or click to add ${spec.label}`}
                  >
                    <span className={`raid-node-icon accent-${spec.accent}`}>
                      {nodeKindIcon(kind, 14)}
                    </span>
                    <div className="palette-item-body">
                      <div className="palette-item-top">
                        <span className="palette-item-label">{spec.label}</span>
                        <span className={`raid-class-chip class-${spec.actionClass.toLowerCase()}`}>
                          {spec.actionClass}
                        </span>
                      </div>
                      <span className="palette-item-desc">{spec.description}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </aside>
  );
}
