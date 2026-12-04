import type { SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

/** RaidLedger tactical crest: charcoal shield tile with ruled ledger lines and gold checkpoint seal. */
export function StepLedgerMark({ size = 24, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 26 26"
      fill="none"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable={false}
      {...rest}
    >
      <rect x="1" y="1" width="24" height="24" rx="6" fill="#212630" stroke="#715910" strokeWidth={1.4} />
      <path d="M6.5 8h13M6.5 12.5h9M6.5 17h4.5" stroke="#F5F2EB" />
      <circle cx="17.2" cy="17.2" r="4.1" fill="#EAB308" stroke="none" />
      <path d="M15.4 17.3l1.2 1.2 2.4-2.6" stroke="#11141A" strokeWidth={1.9} />
    </svg>
  );
}
