import type { ExternalWorldResponse, GetRunResponse } from '../api';
import { artifactProps, EmailReceipt, SheetRow, TicketPass } from './DemoArtifacts';
import { IdempotencyShield } from './icons/StepLedgerIcons';

/** The margin: what exists in the external world for this order, as receipts, straight from /api/external-world. */
export function ReceiptMargin({ world, view, unavailable }: { world: ExternalWorldResponse | undefined; view: GetRunResponse; unavailable: boolean }) {
  const art = artifactProps(world, view);
  const dups = world ? Math.max(0, world.tickets - 1) + Math.max(0, world.emails - 1) + Math.max(0, world.sheetRows - 1) : null;
  return (
    <aside className="margin" aria-label="External world for this order">
      <h2 className="margin-title">External world</h2>
      {unavailable ? (
        <p className="margin-note">Mock services unreachable — receipts unavailable.</p>
      ) : (
        <p className="margin-note">
          What the services actually hold for <span className="mono">{view.run.triggerKey}</span>.{' '}
          {dups === null ? '' : dups === 0 ? 'No duplicate side effects.' : `${dups} duplicate side ${dups === 1 ? 'effect' : 'effects'}.`}
        </p>
      )}
      {world && world.duplicatesBlocked > 0 && (
        <p className="blocked">
          <IdempotencyShield size={16} />
          <span>
            <b className="mono">{world.duplicatesBlocked}</b> duplicate request{world.duplicatesBlocked > 1 ? 's' : ''} blocked — the provider replayed the original for the same key.
          </span>
        </p>
      )}
      <div className="receipts">
        <TicketPass {...art.ticket} />
        <EmailReceipt {...art.email} />
        <SheetRow {...art.sheet} />
      </div>
      {world?.recent && world.recent.length > 0 && (
        <>
          <h3 className="margin-sub">Provider log</h3>
          <ol className="req-log">
            {world.recent.slice(0, 6).map((r) => (
              <li key={r.seq} className={`req req-${r.outcome.toLowerCase()}`} title={`${r.service} · ${r.idempotencyKey ?? 'no Idempotency-Key header'}`}>
                <span className="req-outcome mono">{r.outcome}</span>
                <span className="req-key mono">{r.idempotencyKey ? `…${r.idempotencyKey.slice(r.idempotencyKey.lastIndexOf(':'))}` : 'no key'}</span>
              </li>
            ))}
          </ol>
        </>
      )}
    </aside>
  );
}
