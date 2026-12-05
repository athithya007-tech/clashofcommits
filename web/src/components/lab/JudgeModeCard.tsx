/** Hero Judge Mode L1–L5 Chaos Proof card for Chaos Fault Lab. */
import { ArrowUpRight, CheckCircle2, Gavel, Play, XCircle } from 'lucide-react';
import type { InvariantResult, RunDetail, RunSummary } from '../../api';
import { StatusMark } from '../StatusMark';
import { runStatusToUi } from '../../lib/derive';
import { onLinkClick } from '../../router';

export interface JudgeModeCardProps {
  activeRun?: RunSummary | null;
  busyKey: string | null;
  trackedHref: string | null;
  judgeFlagId: number | null;
  judgeDetail: RunDetail | null;
  judgeInvariants: InvariantResult[];
  onRunJudgeMode: (launchIfIdle: boolean) => void;
}

export function JudgeModeCard({
  activeRun,
  busyKey,
  trackedHref,
  judgeFlagId,
  judgeDetail,
  judgeInvariants,
  onRunJudgeMode,
}: JudgeModeCardProps) {
  return (
    <section className="judge-card">
      <div className="judge-card-head">
        <div className="judge-title-row">
          <span className="raid-node-icon accent-gold">
            <Gavel size={16} aria-hidden />
          </span>
          <div>
            <h2>Judge Mode — Full L1–L5 Chaos Proof</h2>
            <p className="muted">
              Arms <code className="mono">JUDGE_FULL</code> on Raid 4 <code className="mono">deploy_pattern</code>{' '}
              (kills worker + drops network 8s + kills server mid-battle), then proves all 8 invariants pass with 0
              duplicates &amp; 0 gems spent.
            </p>
          </div>
        </div>

        <div className="judge-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busyKey !== null}
            onClick={() => onRunJudgeMode(true)}
          >
            <Play size={14} aria-hidden />
            {busyKey === 'judge-launch' ? 'Launching…' : activeRun ? 'Arm Judge on Active Run' : 'Run Judge Mode'}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busyKey !== null}
            onClick={() => onRunJudgeMode(false)}
          >
            Arm Flag Only
          </button>
          {trackedHref && (
            <a className="btn btn-sm" href={trackedHref} onClick={(e) => onLinkClick(e, trackedHref)}>
              Open Live Run
              <ArrowUpRight size={13} aria-hidden />
            </a>
          )}
        </div>
      </div>

      {(judgeDetail || judgeFlagId !== null) && (
        <div className="judge-live-body">
          <div className="judge-meta-row mono">
            {judgeFlagId !== null && <span className="ev-badge ev-crimson">JUDGE FLAG #{judgeFlagId} ARMED</span>}
            {judgeDetail && (
              <>
                <StatusMark state={runStatusToUi(judgeDetail.run.status)} />
                <span>
                  Run <strong>{judgeDetail.run.id}</strong>
                </span>
                <span>
                  Raids{' '}
                  <strong>
                    {judgeDetail.run.raidsCompleted}/{judgeDetail.run.maxRaids}
                  </strong>
                </span>
                <span className="accent-amber">Recoveries: {judgeDetail.run.recoveries}</span>
                <span className={judgeDetail.run.duplicates === 0 ? 'accent-emerald' : 'accent-crimson'}>
                  Duplicates: {judgeDetail.run.duplicates}
                </span>
                <span className={judgeDetail.run.gemsSpent === 0 ? 'accent-emerald' : 'accent-crimson'}>
                  Gems: {judgeDetail.run.gemsSpent}
                </span>
              </>
            )}
          </div>

          {judgeInvariants.length > 0 && (
            <div className="invariants-pills">
              {judgeInvariants.map((inv) => (
                <span
                  key={inv.id}
                  className={`inv-pill mono ${inv.pass ? 'is-pass' : 'is-fail'}`}
                  title={`${inv.label}\nExpected: ${JSON.stringify(inv.expected)}\nActual: ${JSON.stringify(inv.actual)}`}
                >
                  {inv.pass ? <CheckCircle2 size={12} aria-hidden /> : <XCircle size={12} aria-hidden />}
                  {inv.id}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
