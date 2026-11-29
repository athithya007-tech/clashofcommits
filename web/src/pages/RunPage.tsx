import { Fragment, useMemo, useState } from 'react';
import { ArrowRight, CheckCheck, RotateCcw } from 'lucide-react';
import type { ExternalWorldResponse, GetRunResponse, RunStatus } from '../api';
import { attemptsFor, clock, durationText, handoffsOf, outcomeSentence, sentenceFor, SIGNAL_WORD, signalOf, type Attempt, type Handoff, type Signal } from '../lib/derive';
import { hrefFor, onLinkClick } from '../router';
import { StatusGlyph, StatusMark } from '../components/StatusMark';
import { ReceiptMargin } from '../components/ReceiptMargin';
import { DbInspector, EventTimeline, LensTabs, type Lens } from '../components/RunLenses';
import { STEP_ICONS } from '../components/icons/StepLedgerIcons';

const RUN_SIGNAL: Record<RunStatus, Signal> = { PENDING: 'pending', RUNNING: 'running', COMPLETED: 'done', FAILED: 'failed', NEEDS_ATTENTION: 'attention' };
const RUN_WORD: Record<RunStatus, string> = { PENDING: 'Queued', RUNNING: 'Running', COMPLETED: 'Completed', FAILED: 'Failed', NEEDS_ATTENTION: 'Needs your decision' };

export interface RunPageProps {
  view: GetRunResponse;
  world: ExternalWorldResponse | undefined;
  worldUnavailable: boolean;
  workerAlive: boolean;
  now: number;
  busy: boolean;
  faultLab: React.ReactNode;
  onResume: () => void;
  onMarkDone: (nodeId: string) => void;
}

export function RunPage(p: RunPageProps) {
  const { view } = p;
  const handoffs = useMemo(() => handoffsOf(view.events), [view.events]);
  const pids = useMemo(() => [...new Set(view.events.map((e) => e.workerPid).filter((x): x is number => x !== null))], [view.events]);
  const runSignal: Signal = view.run.status === 'RUNNING' && view.steps.some((s) => s.status === 'RETRYING') ? 'retrying' : RUN_SIGNAL[view.run.status];
  const trailing = handoffs.filter((h) => h.beforeNodeId === null);
  const [lens, setLens] = useState<Lens>('story');

  return (
    <div className="runpage">
      <div className="run-main">
        <header className="run-head">
          <div className="run-title">
            <h1 className="mono">{view.run.triggerKey}</h1>
            <StatusMark signal={runSignal} word={runSignal === 'retrying' ? 'Retrying' : RUN_WORD[view.run.status]} size={16} />
          </div>
          <p className="outcome" aria-live="polite">
            {outcomeSentence(view, p.world, p.workerAlive, p.now)}
          </p>
          <dl className="run-meta">
            <div>
              <dt>Run</dt>
              <dd className="mono">{view.run.id}</dd>
            </div>
            <div>
              <dt>Started</dt>
              <dd className="mono">{clock(view.run.startedAt ?? view.run.createdAt)}</dd>
            </div>
            <div>
              <dt>Duration</dt>
              <dd className="mono">{durationText(view, p.now)}</dd>
            </div>
            <div>
              <dt>Workers</dt>
              <dd className="mono">{pids.length ? pids.map((x) => `PID ${x}`).join(' → ') : '—'}</dd>
            </div>
          </dl>
          <StepChain view={view} />
          {view.run.status === 'FAILED' && (
            <button type="button" className="btn btn-secondary" onClick={p.onResume} disabled={p.busy}>
              <RotateCcw size={14} aria-hidden />
              Resume from the failed step
            </button>
          )}
        </header>

        <LensTabs lens={lens} onChange={setLens} eventCount={view.events.length} />
        <div className="lens-panel" role="tabpanel" id={`lens-panel-${lens}`} aria-labelledby={`lens-${lens}`}>
          {lens === 'story' && (
          <ol className="run-ledger" aria-label="Run ledger">
            {view.steps.map((step, i) => {
              const before = handoffs.filter((h) => h.beforeNodeId === step.nodeId);
              return (
                <Fragment key={step.nodeId}>
                  {before.map((h) => (
                    <HandoffRule key={`${h.fromPid}-${h.toPid}`} h={h} />
                  ))}
                  <Entry {...p} index={i} nodeId={step.nodeId} />
                </Fragment>
              );
            })}
            {trailing.map((h) => (
              <HandoffRule key={`${h.fromPid}-${h.toPid}`} h={h} />
            ))}
          </ol>
          )}
          {lens === 'timeline' && <EventTimeline events={view.events} />}
          {lens === 'database' && <DbInspector view={view} now={p.now} />}
        </div>
        {p.faultLab}
      </div>
      <ReceiptMargin world={p.world} view={view} unavailable={p.worldUnavailable} />
    </div>
  );
}

/** Compact step chain: the visual workflow, always visible on a run. */
function StepChain({ view }: { view: GetRunResponse }) {
  return (
    <nav className="chain" aria-label="Workflow steps">
      <ol>
        {view.steps.map((s, i) => {
          const Icon = STEP_ICONS[s.stepType];
          const sig = signalOf(s);
          return (
            <li key={s.nodeId} className={`chain-step mark-${sig}`}>
              {i > 0 && <span className="chain-link" aria-hidden />}
              <a href={`#entry-${s.nodeId}`} className="chain-node">
                <Icon size={16} />
                <span className="chain-label">{s.label}</span>
                <StatusGlyph signal={sig} size={14} />
                <span className="sr-only">{SIGNAL_WORD[sig]}</span>
              </a>
            </li>
          );
        })}
      </ol>
      <a className="chain-edit" href={hrefFor({ name: 'build' })} onClick={(e) => onLinkClick(e, hrefFor({ name: 'build' }))}>
        Edit in Build
        <ArrowRight size={13} aria-hidden />
      </a>
    </nav>
  );
}

function HandoffRule({ h }: { h: Handoff }) {
  return (
    <li className="handoff" role="separator" aria-label={`Worker hand-off from PID ${h.fromPid} to PID ${h.toPid}`}>
      <span>
        Worker <b className="mono">PID {h.fromPid}</b> stopped{h.selfCrash ? ' right after a side effect (Fault Lab crash point)' : ''} ·{' '}
        <b className="mono">PID {h.toPid}</b> took over{h.epoch !== null ? <span className="mono"> at epoch {h.epoch}</span> : null} · <span className="mono">{clock(h.at)}</span>
      </span>
    </li>
  );
}

function Entry(p: RunPageProps & { index: number; nodeId: string }) {
  const step = p.view.steps.find((s) => s.nodeId === p.nodeId)!;
  const attempts = attemptsFor(p.view.events, step.nodeId);
  const sig = signalOf(step);
  const sentence = sentenceFor({ step, attempts, events: p.view.events, nextWakeAt: p.view.run.nextWakeAt, now: p.now, workerAlive: p.workerAlive });
  const safety = step.stepType === 'receive_order' ? 'Pure · no external call' : step.providerIdempotent ? 'Idempotency key sent' : 'No idempotency key';

  return (
    <li id={`entry-${step.nodeId}`} className={`entry sig-${sig}${p.workerAlive ? '' : ' is-paused'}`}>
      <div className="entry-gutter">
        <span className="entry-n mono">{p.index + 1}</span>
      </div>
      <div className="entry-body">
        <div className="entry-top">
          <h3>{step.label}</h3>
          <StatusMark signal={sig} />
          <span className="entry-out mono" title={step.outputSummary ?? undefined}>
            {step.outputSummary ?? ''}
          </span>
          <span className="entry-count mono" aria-label={`${step.attempt} ${step.attempt === 1 ? 'execution' : 'executions'}`}>
            {step.attempt}×
          </span>
        </div>
        {sentence && <p className="entry-sentence">{sentence}</p>}
        <p className="entry-meta">
          <span className="mono">key {step.idempotencyKey.slice(step.idempotencyKey.lastIndexOf(':')).replace(':', '…:')}</span>
          <span>{safety}</span>
        </p>
        {sig === 'attention' && (
          <div className="decision" role="group" aria-label="Decision needed">
            <p>Check whether the {step.stepType === 'send_email' ? 'email arrived' : 'side effect exists'}, then choose:</p>
            <div className="decision-actions">
              <button type="button" className="btn btn-secondary" onClick={() => p.onMarkDone(step.nodeId)} disabled={p.busy}>
                <CheckCheck size={14} aria-hidden />
                It happened — mark as done
              </button>
              <button type="button" className="btn btn-quiet" onClick={p.onResume} disabled={p.busy}>
                <RotateCcw size={14} aria-hidden />
                It did not — send again
              </button>
            </div>
          </div>
        )}
        {attempts.length > 0 && <Attempts attempts={attempts} />}
      </div>
    </li>
  );
}

const OUTCOME_WORD: Record<Attempt['outcome'], string> = {
  open: 'in progress',
  completed: 'succeeded',
  retry: 'failed, retry scheduled',
  failed: 'failed',
  unknown: 'outcome unknown',
  crashed: 'worker stopped mid-attempt',
};

function Attempts({ attempts }: { attempts: Attempt[] }) {
  return (
    <details className="attempts" open={attempts.length > 1}>
      <summary>
        {attempts.length} attempt{attempts.length > 1 ? 's' : ''}
      </summary>
      <ol>
        {attempts.map((a) => (
          <li key={a.n} className={`attempt att-${a.outcome}`}>
            <span className="mono">#{a.n}</span>
            <span className="mono">{clock(a.at)}</span>
            <span className="mono">PID {a.pid ?? '—'}</span>
            <span>
              {a.recovered ? 'resumed after a crash, ' : ''}
              {a.outcome === 'crashed' && a.detail ? a.detail : OUTCOME_WORD[a.outcome]}
              {a.deduped ? ' — provider replayed the original (same key)' : ''}
              {a.detail && a.outcome !== 'crashed' ? ` — ${a.detail}` : ''}
            </span>
          </li>
        ))}
      </ol>
    </details>
  );
}
