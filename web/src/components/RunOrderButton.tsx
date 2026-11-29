import { useEffect, useRef, useState } from 'react';
import { Play } from 'lucide-react';
import type { OrderInput } from '../api';

export const DEFAULT_ORDER: OrderInput = { orderId: 'ORD-901', buyerEmail: 'ananya@example.com', eventName: 'Clash of Commits' };

/** Primary action: opens the trigger-payload popover (native form; Esc and outside-click close it). */
export function RunOrderButton({ initial, disabled, onRun }: { initial: OrderInput | null; disabled: boolean; onRun: (i: OrderInput) => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => wrap.current && !wrap.current.contains(e.target as Node) && setOpen(false);
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  return (
    <div className="popover-anchor" ref={wrap}>
      <button type="button" className="btn btn-primary" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="dialog" disabled={disabled}>
        <Play size={14} strokeWidth={2.25} aria-hidden />
        Run order
      </button>
      {open && (
        <RunForm
          initial={initial ?? DEFAULT_ORDER}
          onCancel={() => setOpen(false)}
          onSubmit={(i) => {
            setOpen(false);
            onRun(i);
          }}
        />
      )}
    </div>
  );
}

function RunForm({ initial, onSubmit, onCancel }: { initial: OrderInput; onSubmit: (i: OrderInput) => void; onCancel: () => void }) {
  const [v, setV] = useState(initial);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    first.current?.select();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCancel();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const field = (k: keyof OrderInput, label: string, type = 'text') => (
    <label className="field">
      <span>{label}</span>
      <input ref={k === 'orderId' ? first : undefined} className="mono" type={type} value={v[k]} required onChange={(e) => setV({ ...v, [k]: e.target.value })} />
    </label>
  );

  return (
    <form
      className="popover"
      role="dialog"
      aria-label="Run order"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ orderId: v.orderId.trim(), buyerEmail: v.buyerEmail.trim(), eventName: v.eventName.trim() });
      }}
    >
      <p className="popover-title">Trigger payload</p>
      {field('orderId', 'Order ID (trigger key)')}
      {field('buyerEmail', 'Buyer email', 'email')}
      {field('eventName', 'Event')}
      <div className="popover-actions">
        <button type="button" className="btn btn-quiet" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary">
          <Play size={14} strokeWidth={2.25} aria-hidden />
          Run
        </button>
      </div>
    </form>
  );
}
