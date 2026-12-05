/**
 * Telemetry panels for /runs/:id: Raids Ledger, Recovery Reports, Time Machine Filmstrip, and Live SSE Event Timeline.
 */
import { Radio } from 'lucide-react';
import { api, type EngineEvent, type RaidRow, type RecoveryReport } from '../../api';
import type { CapturedFrame } from './TabletViewer';

export type EventCategory = 'all' | 'steps' | 'intents' | 'vision' | 'chaos' | 'guardrails';

export function fmtCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

function fmtClock(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

export function eventMatchesCategory(ev: EngineEvent, cat: EventCategory): boolean {
  if (cat === 'all') return true;
  if (cat === 'steps') return ev.type.startsWith('STEP_') || ev.type.startsWith('RAID_') || ev.type.startsWith('RUN_') || ev.type === 'BRANCH_TAKEN' || ev.type === 'SANDBOX_EVALUATED';
  if (cat === 'intents') return ev.type.startsWith('INTENT_') || ev.type === 'RECOVERY_RESEARCH' || ev.type === 'OPERATOR_RESOLVED';
  if (cat === 'vision') return ev.type === 'SCREEN_OBSERVED' || ev.type === 'SCREEN_RECOVERY' || ev.type === 'TAP_SENT' || ev.type === 'APP_RESTARTED';
  if (cat === 'chaos') return ev.type === 'CHAOS_TRIGGERED' || ev.type === 'RECOVERY_SUMMARY' || ev.type.startsWith('WORKER_') || ev.type === 'SERVER_BOOTED' || ev.type.startsWith('BREAKER_') || ev.type.startsWith('LEASE_') || ev.type === 'RAIDS_REUSED';
  if (cat === 'guardrails') return ev.type.startsWith('GUARDRAIL_');
  return true;
}

function eventTone(type: EngineEvent['type']): 'gold' | 'emerald' | 'crimson' | 'amber' | 'cobalt' | 'elixir' {
  if (type === 'CHAOS_TRIGGERED' || type === 'WORKER_EXITED' || type === 'STEP_FAILED' || type === 'RUN_FAILED' || type === 'GUARDRAIL_BLOCKED' || type === 'GUARDRAIL_ABORTED' || type === 'STEP_BLOCKED') {
    return 'crimson';
  }
  if (type === 'RECOVERY_SUMMARY' || type === 'INTENT_RECONCILED' || type === 'RAIDS_REUSED' || type === 'RAID_COMPLETED' || type === 'RUN_COMPLETED' || type === 'STEP_COMPLETED' || type === 'BREAKER_CLOSED') {
    return 'emerald';
  }
  if (type === 'BREAKER_OPENED' || type === 'BREAKER_HALF_OPEN' || type === 'STEP_RETRY_SCHEDULED' || type === 'RUN_WAITING' || type === 'SCREEN_RECOVERY') {
    return 'amber';
  }
  if (type === 'INTENT_REPLAYED_BY_GAME' || type === 'SANDBOX_EVALUATED' || type === 'BRANCH_TAKEN') {
    return 'elixir';
  }
  if (type === 'SCREEN_OBSERVED' || type === 'TAP_SENT' || type === 'INTENT_RECORDED' || type === 'INTENT_APPLIED') {
    return 'cobalt';
  }
  return 'gold';
}

function describeEvent(ev: EngineEvent): string {
  switch (ev.type) {
    case 'SCREEN_OBSERVED':
      return `${ev.payload.screen} · conf ${ev.payload.confidence.toFixed(2)} · #${ev.payload.frameSha.slice(0, 8)}`;
    case 'TAP_SENT':
      return `target=${ev.payload.target} (${ev.payload.points}pt)${ev.payload.intentKey ? ` · key=${ev.payload.intentKey}` : ''}${ev.payload.replayed ? ' · REPLAYED' : ''}`;
    case 'SCREEN_RECOVERY':
      return `${ev.payload.from} → ${ev.payload.action} (${ev.payload.reason})`;
    case 'INTENT_RECONCILED':
      return `${ev.payload.intentKey} → ${ev.payload.verdict} via ${ev.payload.source} (${ev.payload.screen})`;
    case 'GUARDRAIL_BLOCKED':
      return `${ev.payload.rule}: ${ev.payload.detail}`;
    case 'BREAKER_OPENED':
      return `opened after ${ev.payload.failures} failures (${ev.payload.lastError})`;
    case 'RAIDS_REUSED':
      return `reused raids [${ev.payload.completedRaids.join(', ')}] → resuming raid ${ev.payload.resumingRaid}`;
    case 'RECOVERY_SUMMARY':
      return `${ev.payload.trigger} · downtime ${Math.round(ev.payload.downtimeMs)}ms · PID ${ev.payload.previous.workerPid ?? '—'}→${ev.payload.next.workerPid}`;
    default: {
      const entries = Object.entries(ev.payload).slice(0, 4);
      if (entries.length === 0) return ev.nodeId ? `node=${ev.nodeId}` : '—';
      return entries
        .map(([k, v]) => `${k}=${typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : JSON.stringify(v)}`)
        .join(' · ');
    }
  }
}

export function RaidsLedgerTable({ raids }: { raids: readonly RaidRow[] }) {
  return (
    <div className="stage-scroll-body" id="run-panel-raids" role="tabpanel" aria-labelledby="run-tab-raids">
      {raids.length === 0 ? (
        <p className="empty-state">No raid iterations started yet.</p>
      ) : (
        <table className="runs-table compact-table">
          <caption className="sr-only">Raid iterations ledger</caption>
          <thead>
            <tr>
              <th scope="col">Raid</th>
              <th scope="col">Status</th>
              <th scope="col">Skips</th>
              <th scope="col">Gold</th>
              <th scope="col">Elixir</th>
              <th scope="col">Dark</th>
              <th scope="col">Trophies</th>
              <th scope="col">Stars</th>
              <th scope="col">Walls</th>
              <th scope="col">Recovered</th>
            </tr>
          </thead>
          <tbody>
            {raids.map((r) => (
              <tr key={r.raidIndex}>
                <td className="mono">#{r.raidIndex}</td>
                <td className="mono">{r.status}</td>
                <td className="mono">{r.skips}</td>
                <td className="mono loot-gold">{fmtCompact(r.lootGold)}</td>
                <td className="mono loot-elixir">{fmtCompact(r.lootElixir)}</td>
                <td className="mono loot-dark">{fmtCompact(r.lootDark)}</td>
                <td className={`mono ${r.trophiesDelta >= 0 ? 'accent-emerald' : 'accent-crimson'}`}>
                  {r.trophiesDelta > 0 ? `+${r.trophiesDelta}` : r.trophiesDelta}
                </td>
                <td className="mono accent-gold" aria-label={`${r.stars} of 3 stars`}>
                  {'★'.repeat(r.stars)}{'☆'.repeat(Math.max(0, 3 - r.stars))}
                </td>
                <td className="mono">{r.wallsUpgraded}</td>
                <td className="mono">{r.recovered ? <span className="accent-amber">Recovered</span> : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function RecoveryReportsPanel({ reports }: { reports: readonly RecoveryReport[] }) {
  return (
    <div className="stage-scroll-body reports-stack" id="run-panel-reports" role="tabpanel" aria-labelledby="run-tab-reports">
      {reports.length === 0 ? (
        <p className="empty-state">No crash recoveries recorded for this run yet. Inject a fault in Lab to see automatic recovery proofs.</p>
      ) : (
        [...reports].reverse().map((rep) => (
          <article key={rep.id} className="report-card">
            <div className="report-card-head">
              <span className="report-trigger mono">{rep.trigger}</span>
              <span className="mono muted">
                downtime {Math.round(rep.downtimeMs)}ms · PID {rep.previous.workerPid ?? '—'} → {rep.next.workerPid} · epoch {rep.previous.epoch} → {rep.next.epoch}
              </span>
            </div>
            <pre className="report-md mono">{rep.markdown}</pre>
          </article>
        ))
      )}
    </div>
  );
}

export function FrameFilmstrip({
  capturedFrames,
  selectedFrameKey,
  onSelectFrame,
}: {
  capturedFrames: readonly CapturedFrame[];
  selectedFrameKey: string | null;
  onSelectFrame: (key: string | null) => void;
}) {
  return (
    <div className="stage-card filmstrip-card">
      <div className="stage-card-head">
        <h2>Captured Frames (Time Machine)</h2>
        <span className="mono muted">{capturedFrames.length} frames · click any frame to inspect with X-Ray</span>
      </div>
      <fieldset className="filmstrip-scroll" aria-label="Captured game frames">
        <legend className="sr-only">Captured game frames</legend>
        <button
          type="button"
          className={`frame-thumb frame-thumb-live${selectedFrameKey === null ? ' is-selected' : ''}`}
          aria-pressed={selectedFrameKey === null}
          onClick={() => onSelectFrame(null)}
        >
          <span className="frame-thumb-live-inner mono">
            <Radio size={14} aria-hidden />
            LIVE
          </span>
          <span className="frame-thumb-caption mono">Live Spectator</span>
        </button>

        {[...capturedFrames].reverse().slice(0, 40).map((f) => (
          <button
            key={f.key}
            type="button"
            className={`frame-thumb${selectedFrameKey === f.key ? ' is-selected' : ''}`}
            aria-pressed={selectedFrameKey === f.key}
            onClick={() => onSelectFrame(f.key)}
            title={`Raid ${f.step.raidIndex} · ${f.step.label} (${f.phase}) · ${f.obs?.screen ?? 'frame'}`}
          >
            <img src={api.frameUrl(f.sha)} width={128} height={72} alt={`${f.step.label} ${f.phase}`} loading="lazy" />
            <span className="frame-thumb-caption mono">
              R{f.step.raidIndex} · {f.obs?.screen ?? f.phase}
            </span>
          </button>
        ))}
      </fieldset>
    </div>
  );
}

export function EventTimelinePanel({
  filteredEvents,
  eventFilter,
  onFilterChange,
}: {
  filteredEvents: readonly EngineEvent[];
  eventFilter: EventCategory;
  onFilterChange: (cat: EventCategory) => void;
}) {
  return (
    <div className="stage-card timeline-card">
      <div className="stage-card-head">
        <div className="timeline-head-left">
          <h2>Live SSE Event Timeline</h2>
          <span className="mono muted">{filteredEvents.length} events</span>
        </div>
        <fieldset className="segmented" aria-label="Filter event types">
          <legend className="sr-only">Filter event types</legend>
          {(
            [
              ['all', 'All'],
              ['steps', 'Steps'],
              ['intents', 'Intents'],
              ['vision', 'Vision'],
              ['chaos', 'Chaos/Recovery'],
              ['guardrails', 'Guardrails'],
            ] as const
          ).map(([cat, label]) => (
            <button
              key={cat}
              type="button"
              className={eventFilter === cat ? 'is-active' : ''}
              aria-pressed={eventFilter === cat}
              onClick={() => onFilterChange(cat)}
            >
              {label}
            </button>
          ))}
        </fieldset>
      </div>

      <div className="timeline-scroll">
        {filteredEvents.length === 0 ? (
          <p className="empty-state">No events matching this filter yet.</p>
        ) : (
          <table className="events-table mono">
            <caption className="sr-only">Live SSE execution events</caption>
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Time</th>
                <th scope="col">Raid</th>
                <th scope="col">Event</th>
                <th scope="col">PID / Ep</th>
                <th scope="col">Detail</th>
              </tr>
            </thead>
            <tbody>
              {filteredEvents.slice(0, 200).map((ev) => (
                <tr key={ev.id}>
                  <td className="muted">{ev.id}</td>
                  <td className="muted">{fmtClock(ev.at)}</td>
                  <td>{ev.raidIndex ? `R${ev.raidIndex}` : '—'}</td>
                  <td>
                    <span className={`ev-badge ev-${eventTone(ev.type)}`}>{ev.type}</span>
                  </td>
                  <td className="muted">
                    {ev.workerPid ?? '—'}/{ev.epoch ?? '—'}
                  </td>
                  <td className="ev-detail">{describeEvent(ev)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
