/**
 * Bespoke StepLedger SVGs. 24-unit grid, 1.75 stroke, two tones:
 *   ink    = var(--icon-ink)    (slate; structure)
 *   accent = var(--icon-accent) (set by the node from its state colour; the "event" in the glyph)
 * Accent fills are tints of the accent, never decoration of their own.
 */
import type { SVGProps } from 'react';
import type { StepType } from '../../api';

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

const base = (size: number, rest: SVGProps<SVGSVGElement>) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  strokeWidth: 1.75,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
  focusable: false,
  ...rest,
});

const INK = 'var(--icon-ink, #D4D4D8)';
const ACCENT = 'var(--icon-accent, #A1A1AA)';

/** Logomark: stacked ledger lines, the last one closed by a sealed checkpoint notch. */
export function StepLedgerMark({ size = 26, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)} viewBox="0 0 26 26" strokeWidth={2}>
      <rect x="1" y="1" width="24" height="24" rx="6.5" fill="#FAFAFA" stroke="none" />
      <path d="M6.5 8h13M6.5 12.5h9M6.5 17h4.5" stroke="#09090B" />
      <circle cx="17" cy="17" r="3.9" fill="#09090B" stroke="none" />
      <path d="M15.3 17.1l1.2 1.2 2.3-2.5" stroke="#FAFAFA" strokeWidth={1.75} />
    </svg>
  );
}

/** Receive Order: an order receipt with a torn edge and an intake stamp. */
export function ReceiveOrderIcon({ size = 22, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <path d="M5.5 3h13v17.5l-2.17-1.5-2.16 1.5L12 19l-2.17 1.5L7.67 19 5.5 20.5z" stroke={INK} />
      <path d="M8.5 7.5h7M8.5 11h4" stroke={INK} />
      <circle cx="14.6" cy="14.9" r="2.6" fill={ACCENT} fillOpacity={0.18} stroke={ACCENT} />
      <path d="M13.6 14.9l.75.75 1.45-1.5" stroke={ACCENT} strokeWidth={1.5} />
    </svg>
  );
}

/** Generate QR Pass: a notched ticket stub with QR finder squares and a perforation. */
export function GenerateQrIcon({ size = 22, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <path
        d="M3 7.5A2 2 0 0 1 5 5.5h14a2 2 0 0 1 2 2v2.25a2.25 2.25 0 0 0 0 4.5v2.25a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2.25a2.25 2.25 0 0 0 0-4.5z"
        stroke={INK}
      />
      <path d="M15.5 6.5v11" stroke={INK} strokeDasharray="1.6 1.9" strokeWidth={1.5} />
      <rect x="6" y="8.25" width="3" height="3" rx="0.6" fill={ACCENT} fillOpacity={0.22} stroke={ACCENT} strokeWidth={1.5} />
      <rect x="10.5" y="8.25" width="3" height="3" rx="0.6" fill={ACCENT} fillOpacity={0.22} stroke={ACCENT} strokeWidth={1.5} />
      <rect x="6" y="12.75" width="3" height="3" rx="0.6" fill={ACCENT} fillOpacity={0.22} stroke={ACCENT} strokeWidth={1.5} />
      <path d="M11.25 13.5h.01M12.75 15h.01" stroke={ACCENT} strokeWidth={2} />
    </svg>
  );
}

/** Send Email: a dispatched envelope closed by a check seal. */
export function SendEmailIcon({ size = 22, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <rect x="2.75" y="5.5" width="15.5" height="11.5" rx="2" stroke={INK} />
      <path d="M3.5 6.75l7 5.25 7-5.25" stroke={INK} />
      <circle cx="18" cy="16.75" r="3.75" fill="var(--icon-well, #1C1C22)" stroke="none" />
      <circle cx="18" cy="16.75" r="3.25" fill={ACCENT} fillOpacity={0.2} stroke={ACCENT} />
      <path d="M16.6 16.8l.95.95 1.85-1.95" stroke={ACCENT} strokeWidth={1.5} />
    </svg>
  );
}

/** Update Sheet: a structured ledger grid with one appended row. */
export function UpdateSheetIcon({ size = 22, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <rect x="3" y="3.5" width="18" height="12" rx="2" stroke={INK} />
      <path d="M3 7.5h18M3 11.5h18M9 3.5v12" stroke={INK} />
      <rect x="3" y="17.5" width="18" height="3.25" rx="1.2" fill={ACCENT} fillOpacity={0.2} stroke={ACCENT} />
      <path d="M9 17.5v3.25" stroke={ACCENT} />
    </svg>
  );
}

export const STEP_ICONS: Record<StepType, (p: IconProps) => React.JSX.Element> = {
  receive_order: ReceiveOrderIcon,
  generate_qr: GenerateQrIcon,
  send_email: SendEmailIcon,
  update_sheet: UpdateSheetIcon,
};

/** Idempotency shield: shown only when the provider replayed a request (duplicatesBlocked > 0). */
export function IdempotencyShield({ size = 22, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <path d="M12 2.75l7.25 2.75v5.6c0 4.6-3.05 8.3-7.25 10.15C7.8 19.4 4.75 15.7 4.75 11.1V5.5z" fill="#A78BFA" fillOpacity={0.14} stroke="#A78BFA" />
      <path d="M8.75 11.75l2.25 2.25 4.25-4.5" stroke="#C4B5FD" strokeWidth={2} />
    </svg>
  );
}

/** Small checkpoint seal used on edges. */
export function CheckpointSeal({ size = 14, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)} viewBox="0 0 14 14" strokeWidth={2}>
      <path d="M3.6 7.2l2.2 2.2 4.6-4.8" stroke="#34D399" />
    </svg>
  );
}
