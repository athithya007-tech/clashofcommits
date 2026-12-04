/**
 * Clash Tablet Device Bezel, live/snapshot screen viewer, Vision X-Ray SVG overlay,
 * and live OCR telemetry readout for /runs/:id.
 */
import { Eye, EyeOff, Radio } from 'lucide-react';
import {
  BUTTONS,
  FRAME_H,
  FRAME_W,
  GLYPH_ADVANCE,
  GLYPH_H,
  INDICATORS,
  OCR_REGIONS,
  PALETTE,
  SCREEN_ANCHORS,
  type ClassifiedScreen,
} from '../../../../shared/game-contract';
import { api, type Observation, type StepView, type SystemStatus } from '../../api';

export interface CapturedFrame {
  key: string;
  sha: string;
  phase: 'before' | 'after';
  step: StepView;
  obs: Observation | null;
}

export interface TabletViewerProps {
  selectedFrame: CapturedFrame | null;
  activeObservation: Observation | null;
  screenTick: number;
  screenOffline: boolean;
  xrayOn: boolean;
  system: SystemStatus | null | undefined;
  onReturnToLive: () => void;
  onToggleXray: () => void;
  onScreenLoad: () => void;
  onScreenError: () => void;
}

export function TabletViewer({
  selectedFrame,
  activeObservation,
  screenTick,
  screenOffline,
  xrayOn,
  system,
  onReturnToLive,
  onToggleXray,
  onScreenLoad,
  onScreenError,
}: TabletViewerProps) {
  const imgSrc = selectedFrame ? api.frameUrl(selectedFrame.sha) : api.gameScreenUrl(screenTick);

  return (
    <div className="stage-card tablet-panel">
      <div className="stage-card-head">
        <div className="tablet-head-left">
          {selectedFrame ? (
            <>
              <span className="mode-pill mode-snapshot mono">
                SNAPSHOT · R{selectedFrame.step.raidIndex} {selectedFrame.step.label} ({selectedFrame.phase})
              </span>
              <button type="button" className="btn btn-sm btn-quiet" onClick={onReturnToLive}>
                Return to Live
              </button>
            </>
          ) : (
            <span className="mode-pill mode-live mono">
              <Radio size={12} aria-hidden />
              LIVE GAME SCREEN
            </span>
          )}
        </div>

        <button
          type="button"
          className={`btn btn-sm${xrayOn ? ' btn-xray-on' : ''}`}
          onClick={onToggleXray}
          aria-pressed={xrayOn}
        >
          {xrayOn ? <Eye size={13} aria-hidden /> : <EyeOff size={13} aria-hidden />}
          Vision X-Ray {xrayOn ? 'ON' : 'OFF'}
        </button>
      </div>

      <div className="tablet-bezel">
        <div className="tablet-camera" aria-hidden />
        <div className="tablet-viewport">
          {!selectedFrame && screenOffline ? (
            <div className="screen-offline-card">
              <span className="mono">GAME OFFLINE (HTTP 503)</span>
              <p className="muted">Circuit breaker is protecting taps until /health recovers.</p>
            </div>
          ) : (
            <img
              src={imgSrc}
              width={FRAME_W}
              height={FRAME_H}
              alt={selectedFrame ? `Captured game frame ${selectedFrame.sha.slice(0, 8)}` : `Live game screen: ${activeObservation?.screen ?? 'connecting'}`}
              className="tablet-screen-img"
              onLoad={onScreenLoad}
              onError={() => {
                if (!selectedFrame) onScreenError();
              }}
            />
          )}

          {xrayOn && activeObservation && activeObservation.screen !== 'UNKNOWN' && (
            <VisionXRayOverlay observation={activeObservation} />
          )}
        </div>
        <div className="tablet-footer-bar">
          <span className="mono muted">
            {activeObservation
              ? `Classified ${activeObservation.screen} · conf ${activeObservation.confidence.toFixed(2)}`
              : 'Waiting for first screen observation…'}
          </span>
          <span className="mono muted">
            Breaker: <strong className={system?.breaker?.state === 'OPEN' ? 'accent-amber' : 'accent-emerald'}>{system?.breaker?.state ?? 'CLOSED'}</strong>
          </span>
        </div>
      </div>

      {/* Live OCR Telemetry Readout */}
      <div className="ocr-readout">
        <div className="ocr-readout-head">
          <span className="inspector-section-title">Engine Vision Telemetry</span>
          <span className="muted">The engine reads these exact pixels.</span>
        </div>
        {activeObservation ? (
          <div className="ocr-chips">
            {Object.entries(activeObservation.values).map(([region, val]) => (
              <span key={region} className="ocr-chip mono">
                <span className="muted">{region}</span>
                <strong>{val.toLocaleString()}</strong>
              </span>
            ))}
            {activeObservation.collectorsFull !== null && (
              <span className="ocr-chip mono">
                <span className="muted">collectorsFull</span>
                <strong className="loot-elixir">{activeObservation.collectorsFull}/3</strong>
              </span>
            )}
            {activeObservation.spellsReady !== null && (
              <span className="ocr-chip mono">
                <span className="muted">spellsReady</span>
                <strong className={activeObservation.spellsReady ? 'accent-emerald' : 'accent-amber'}>
                  {activeObservation.spellsReady ? 'YES' : 'NO'}
                </strong>
              </span>
            )}
            {activeObservation.trophySign !== null && (
              <span className="ocr-chip mono">
                <span className="muted">trophySign</span>
                <strong className={activeObservation.trophySign === '+' ? 'accent-emerald' : 'accent-crimson'}>
                  {activeObservation.trophySign}
                </strong>
              </span>
            )}
            {Object.keys(activeObservation.values).length === 0 &&
              activeObservation.collectorsFull === null &&
              activeObservation.spellsReady === null && (
                <span className="muted mono">No OCR numeric fields on {activeObservation.screen}</span>
              )}
          </div>
        ) : (
          <p className="muted mono">Awaiting SCREEN_OBSERVED event…</p>
        )}
      </div>
    </div>
  );
}

function VisionXRayOverlay({ observation }: { observation: Observation }) {
  if (observation.screen === 'UNKNOWN') return null;
  const screen: ClassifiedScreen = observation.screen;
  const anchors = SCREEN_ANCHORS[screen];
  const ocrRegions = Object.entries(OCR_REGIONS).filter(([, r]) => r.screen === screen);
  const indicators = Object.entries(INDICATORS).filter(([, ind]) => ind.screen === screen);
  const buttons = Object.entries(BUTTONS).filter(([, b]) => b.screens.includes(screen));

  return (
    <svg
      className="xray-svg"
      viewBox={`0 0 ${FRAME_W} ${FRAME_H}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      focusable="false"
    >
      {/* Interactive buttons & deploy field */}
      {buttons.map(([btnId, spec]) => {
        const stroke =
          spec.policy === 'FORBIDDEN'
            ? '#ef4444'
            : spec.policy === 'IRREVERSIBLE'
              ? '#f59e0b'
              : '#60a5fa';
        const fill =
          spec.policy === 'FORBIDDEN'
            ? 'rgba(239, 68, 68, 0.16)'
            : spec.policy === 'IRREVERSIBLE'
              ? 'rgba(245, 158, 11, 0.10)'
              : 'rgba(96, 165, 250, 0.08)';
        return (
          <g key={btnId}>
            <rect
              x={spec.rect.x}
              y={spec.rect.y}
              width={spec.rect.w}
              height={spec.rect.h}
              fill={fill}
              stroke={stroke}
              strokeWidth={2}
              strokeDasharray={spec.policy === 'FORBIDDEN' ? '6 3' : '5 4'}
            />
            <rect
              x={spec.rect.x}
              y={Math.max(0, spec.rect.y - 16)}
              width={Math.min(spec.rect.w + 48, btnId.length * 7 + 16)}
              height={16}
              fill="rgba(15, 17, 21, 0.88)"
            />
            <text
              x={spec.rect.x + 4}
              y={Math.max(12, spec.rect.y - 4)}
              fill={stroke}
              fontSize="11"
              fontFamily="JetBrains Mono, monospace"
              fontWeight="700"
            >
              {spec.policy === 'FORBIDDEN' ? `✕ ${btnId}` : btnId}
            </text>
          </g>
        );
      })}

      {/* OCR regions + live read values */}
      {ocrRegions.map(([regionId, reg]) => {
        const w = reg.maxDigits * GLYPH_ADVANCE;
        const val = observation.values[regionId];
        const label = val !== undefined ? `${regionId}=${val.toLocaleString()}` : regionId;
        const labelY = reg.y > 22 ? reg.y - 4 : reg.y + GLYPH_H + 13;
        return (
          <g key={regionId}>
            <rect
              x={reg.x - 2}
              y={reg.y - 2}
              width={w + 4}
              height={GLYPH_H + 4}
              fill="rgba(234, 179, 8, 0.10)"
              stroke="#facc15"
              strokeWidth={1.8}
            />
            <rect
              x={reg.x - 2}
              y={labelY - 12}
              width={label.length * 6.8 + 10}
              height={15}
              fill="rgba(15, 17, 21, 0.92)"
            />
            <text
              x={reg.x + 2}
              y={labelY}
              fill="#facc15"
              fontSize="11"
              fontFamily="JetBrains Mono, monospace"
              fontWeight="700"
            >
              {label}
            </text>
          </g>
        );
      })}

      {/* Indicators */}
      {indicators.map(([indId, ind]) => {
        const { x, y } = ind.point;
        return (
          <g key={indId}>
            <polygon
              points={`${x},${y - 9} ${x + 9},${y} ${x},${y + 9} ${x - 9},${y}`}
              fill="rgba(217, 70, 239, 0.25)"
              stroke="#e879f9"
              strokeWidth={2}
            />
            <text
              x={x + 12}
              y={y + 4}
              fill="#e879f9"
              fontSize="10.5"
              fontFamily="JetBrains Mono, monospace"
              fontWeight="700"
            >
              {indId}
            </text>
          </g>
        );
      })}

      {/* Screen anchors (5x5 sampled points) */}
      {anchors.map((a, idx) => (
        <g key={`${a.x}-${a.y}-${idx}`}>
          <circle
            cx={a.x}
            cy={a.y}
            r={9}
            fill="rgba(34, 197, 94, 0.18)"
            stroke="#4ade80"
            strokeWidth={2}
          />
          <circle cx={a.x} cy={a.y} r={3} fill={PALETTE[a.color]} stroke="#0f1115" strokeWidth={1} />
        </g>
      ))}
    </svg>
  );
}
