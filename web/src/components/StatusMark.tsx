/**
 * Glyph + word + colour status chip (PRD §9.1). Never colour alone.
 */
import { STATUS_META, type UiStatus } from '../lib/derive';

export function StatusMark({ state, label }: { state: UiStatus; label?: string }) {
  const meta = STATUS_META[state];
  return (
    <span className={`mark mark-${meta.tone}`}>
      <span className={`glyph${state === 'active' ? ' is-pulse' : ''}`} aria-hidden>
        {meta.glyph}
      </span>
      <span>{label ?? meta.word}</span>
    </span>
  );
}
