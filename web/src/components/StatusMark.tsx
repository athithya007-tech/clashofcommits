import { CheckCircle2, Circle, CircleHelp, LoaderCircle, Repeat2, RotateCcw, ShieldCheck, Timer, XCircle } from 'lucide-react';
import { SIGNAL_WORD, type Signal } from '../lib/derive';

const GLYPH: Record<Signal, typeof Circle> = {
  idle: Circle,
  pending: Circle,
  running: LoaderCircle,
  retrying: Timer,
  failed: XCircle,
  attention: CircleHelp,
  reused: RotateCcw,
  deduped: ShieldCheck,
  retried: Repeat2,
  done: CheckCircle2,
};

/** Outcome = glyph + word + colour. Colour is never the only carrier. */
export function StatusMark({ signal, word, size = 15 }: { signal: Signal; word?: string; size?: number }) {
  const Icon = GLYPH[signal];
  return (
    <span className={`mark mark-${signal}`}>
      <Icon size={size} strokeWidth={2} aria-hidden />
      <span>{word ?? SIGNAL_WORD[signal]}</span>
    </span>
  );
}

export function StatusGlyph({ signal, size = 16 }: { signal: Signal; size?: number }) {
  const Icon = GLYPH[signal];
  return (
    <span className={`glyph mark-${signal}`} aria-hidden>
      <Icon size={size} strokeWidth={2} />
    </span>
  );
}
