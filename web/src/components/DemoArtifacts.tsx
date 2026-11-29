/**
 * Live External World artifacts. Every value comes from an API response:
 *   counts, ticketIds, duplicatesBlocked  ← GET /api/external-world?orderId=
 *   emailId / rowId                        ← the run's step outputs (GET /api/runs/:id)
 *   recipient, event                       ← the run's trigger input (GET /api/runs/:id)
 * When the external world has an effect the engine has not checkpointed yet (crash window),
 * the artifact says so rather than inventing an id.
 */
import type { ExternalWorldResponse, GetRunResponse } from '../api';
import { IdempotencyShield } from './icons/StepLedgerIcons';

const W = 176;
const PAPER = '#FFFFFF';
const GHOST = '#B9B2A5';
const EDGE = '#D6D0C4';
const H = 108;

type Tone = 'ghost' | 'issued' | 'dup';
const toneOf = (n: number): Tone => (n === 0 ? 'ghost' : n === 1 ? 'issued' : 'dup');
const STAMP: Record<Tone, { stroke: string; ink: string }> = {
  ghost: { stroke: '#CFC9BC', ink: '#78716C' },
  issued: { stroke: '#059669', ink: '#047857' },
  dup: { stroke: '#DC2626', ink: '#B91C1C' },
};

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/** FNV-1a → mulberry32: a deterministic bit stream per ticketId (a visual fingerprint, not a scannable QR). */
function bits(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const N = 11;
const finder = (r: number, c: number) => {
  const inBox = (r0: number, c0: number) => r >= r0 && r < r0 + 3 && c >= c0 && c < c0 + 3;
  return inBox(0, 0) || inBox(0, N - 3) || inBox(N - 3, 0);
};

function QrMatrix({ id, x, y, cell }: { id: string; x: number; y: number; cell: number }) {
  const next = bits(id);
  const cells: React.JSX.Element[] = [];
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      if (finder(r, c)) continue;
      const nearFinder = (r < 4 && (c < 4 || c > N - 5)) || (r > N - 5 && c < 4);
      if (!nearFinder && next() < 0.5) cells.push(<rect key={`${r}-${c}`} x={x + c * cell} y={y + r * cell} width={cell} height={cell} />);
    }
  }
  const box = (r: number, c: number) => (
    <g key={`f${r}${c}`}>
      <rect x={x + c * cell + 0.75} y={y + r * cell + 0.75} width={cell * 3 - 1.5} height={cell * 3 - 1.5} fill="none" stroke="#18181B" strokeWidth={1.5} />
      <rect x={x + (c + 1) * cell} y={y + (r + 1) * cell} width={cell} height={cell} />
    </g>
  );
  return (
    <g fill="#18181B">
      {cells}
      {box(0, 0)}
      {box(0, N - 3)}
      {box(N - 3, 0)}
    </g>
  );
}

function Stamp({ x, y, label, count, rotate = 0 }: { x: number; y: number; label: string; count: number; rotate?: number }) {
  const t = STAMP[toneOf(count)];
  const text = `${label} · ${count}`;
  const w = text.length * 6.6 + 12;
  return (
    <g transform={`translate(${x} ${y}) rotate(${rotate})`}>
      <rect x={-w / 2} y={-9} width={w} height={18} rx={3} fill={count === 0 ? 'none' : PAPER} stroke={t.stroke} strokeWidth={1.5} />
      <text x={0} y={4} textAnchor="middle" className="art-stamp" fill={t.ink}>
        {text}
      </text>
    </g>
  );
}

// ---------------------------------------------------------------------------

export function TicketPass({ count, ticketId, eventName, orderId }: { count: number; ticketId?: string; eventName?: string; orderId?: string }) {
  const tone = toneOf(count);
  const stubX = 124;
  // Outline with half-circle notches top and bottom at the perforation.
  const r = 6;
  const d = `M8 1 H${stubX - r} A${r} ${r} 0 0 0 ${stubX + r} 1 H${W - 8} Q${W - 1} 1 ${W - 1} 8 V${H - 8} Q${W - 1} ${H - 1} ${W - 8} ${H - 1} H${stubX + r} A${r} ${r} 0 0 0 ${stubX - r} ${H - 1} H8 Q1 ${H - 1} 1 ${H - 8} V8 Q1 1 8 1 Z`;
  return (
    <figure className={`artifact art-${tone}`} aria-label={tone === 'ghost' ? 'No ticket issued' : `Ticket ${ticketId ?? ''} issued ${count} time(s)`}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img">
        <path d={d} fill={tone === 'ghost' ? 'none' : PAPER} stroke={tone === 'ghost' ? GHOST : EDGE} strokeWidth={1.25} strokeDasharray={tone === 'ghost' ? '4 3' : undefined} />
        <line x1={stubX} y1={10} x2={stubX} y2={H - 10} stroke={tone === 'ghost' ? GHOST : '#D6D3D1'} strokeWidth={1.25} strokeDasharray="2 3" />
        {tone === 'ghost' ? (
          <>
            <rect x={12} y={14} width={44} height={44} rx={3} fill="none" stroke={GHOST} strokeDasharray="3 3" />
            <text x={12} y={80} className="art-muted">No ticket issued</text>
          </>
        ) : (
          <>
            {ticketId ? <QrMatrix id={ticketId} x={12} y={12} cell={4} /> : null}
            <text x={64} y={24} className="art-label">Ticket</text>
            <text x={64} y={40} className="art-meta">{orderId ? clip(orderId, 8) : ''}</text>
            <text x={12} y={76} className="art-id">{ticketId ? clip(ticketId, 13) : '—'}</text>
            <text x={12} y={94} className="art-muted">{clip(eventName ?? '', 17)}</text>
          </>
        )}
        <Stamp x={stubX + (W - stubX) / 2} y={H / 2} label="ISSUED" count={count} rotate={-90} />
      </svg>
    </figure>
  );
}

export function EmailReceipt({ count, emailId, to }: { count: number; emailId?: string; to?: string }) {
  const tone = toneOf(count);
  return (
    <figure className={`artifact art-${tone}`} aria-label={tone === 'ghost' ? 'No email sent' : `Email ${emailId ?? ''} sent ${count} time(s)`}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img">
        <rect x={1} y={1} width={W - 2} height={H - 2} rx={7} fill={tone === 'ghost' ? 'none' : PAPER} stroke={tone === 'ghost' ? GHOST : EDGE} strokeWidth={1.25} strokeDasharray={tone === 'ghost' ? '4 3' : undefined} />
        <g stroke={tone === 'ghost' ? GHOST : '#44403C'} strokeWidth={1.75} fill="none" strokeLinecap="round" strokeLinejoin="round">
          <rect x={12} y={12} width={30} height={21} rx={3} />
          <path d="M13.5 14l13.5 9.5 13.5-9.5" />
        </g>
        {tone === 'ghost' ? (
          <text x={12} y={62} className="art-muted">No email sent</text>
        ) : (
          <>
            <text x={50} y={22} className="art-label">Email</text>
            <text x={50} y={38} className={emailId ? 'art-id' : 'art-muted'}>{emailId ? clip(emailId, 13) : 'not checkpointed'}</text>
            <text x={12} y={60} className="art-muted">
              <tspan className="art-meta">to </tspan>
              <tspan dx={2}>{clip(to ?? '', 21)}</tspan>
            </text>
          </>
        )}
        <Stamp x={W / 2} y={H - 20} label="SENT" count={count} />
      </svg>
    </figure>
  );
}

export function SheetRow({ count, rowId, ticketId }: { count: number; rowId?: string; ticketId?: string }) {
  const tone = toneOf(count);
  const gx = 10;
  const gw = W - 20;
  return (
    <figure className={`artifact art-${tone}`} aria-label={tone === 'ghost' ? 'No sheet row written' : `Sheet row ${rowId ?? ''} written ${count} time(s)`}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img">
        <rect x={1} y={1} width={W - 2} height={H - 2} rx={7} fill={tone === 'ghost' ? 'none' : PAPER} stroke={tone === 'ghost' ? GHOST : EDGE} strokeWidth={1.25} strokeDasharray={tone === 'ghost' ? '4 3' : undefined} />
        {/* existing ledger rows (structure only) */}
        <g stroke={tone === 'ghost' ? GHOST : '#E7E5E4'} strokeWidth={1}>
          <rect x={gx} y={10} width={gw} height={42} fill={tone === 'ghost' ? 'none' : '#F5F5F4'} />
          <line x1={gx} y1={24} x2={gx + gw} y2={24} />
          <line x1={gx} y1={38} x2={gx + gw} y2={38} />
          <line x1={gx + 80} y1={10} x2={gx + 80} y2={52} />
        </g>
        <text x={gx + 5} y={20.5} className="art-col">row</text>
        <text x={gx + 85} y={20.5} className="art-col">ticket</text>
        {tone === 'ghost' ? (
          <>
            <rect x={gx} y={56} width={gw} height={18} rx={2} fill="none" stroke={GHOST} strokeDasharray="3 3" />
            <text x={gx + 5} y={68.5} className="art-muted">No row written</text>
          </>
        ) : (
          <>
            <rect x={gx} y={56} width={gw} height={18} rx={2} fill="#ECFDF5" stroke="#059669" strokeWidth={1.25} />
            <text x={gx + 5} y={68.5} className="art-cell">{rowId ? clip(rowId, 11) : 'pending'}</text>
            <text x={gx + 85} y={68.5} className="art-cell">{ticketId ? clip(ticketId, 11) : '—'}</text>
          </>
        )}
        <Stamp x={W / 2} y={H - 16} label="WRITTEN" count={count} />
      </svg>
    </figure>
  );
}

/** Inline shield badge on the "Duplicates blocked" metric (rendered only when duplicatesBlocked > 0). */
export function ShieldCallout({ blocked }: { blocked: number }) {
  return (
    <span className="shield-badge" role="status" title={`${blocked} duplicate request(s) replayed by the provider with the same idempotency key`}>
      <IdempotencyShield size={15} />
      Same key replayed
    </span>
  );
}

/** Pull artifact ids from the API responses. */
export function artifactProps(world: ExternalWorldResponse | undefined, view: GetRunResponse | null) {
  const step = (id: string) => view?.steps.find((s) => s.nodeId === id);
  const done = (id: string) => (step(id)?.status === 'COMPLETED' ? step(id)?.outputSummary ?? undefined : undefined);
  const input = view?.run.input ?? {};
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  return {
    ticket: { count: world?.tickets ?? 0, ticketId: world?.ticketIds?.[0], eventName: str(input.eventName), orderId: view?.run.triggerKey },
    email: { count: world?.emails ?? 0, emailId: done('send_email'), to: str(input.buyerEmail) },
    sheet: { count: world?.sheetRows ?? 0, rowId: done('update_sheet'), ticketId: world?.ticketIds?.[0] },
  };
}
