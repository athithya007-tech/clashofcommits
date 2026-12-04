import type { ReactNode } from 'react';

export function BuildPage({
  workflowId,
}: {
  workflowId: string;
  onToast: (tone: 'info' | 'error', text: string) => void;
  onHeaderSlot?: (node: ReactNode) => void;
}) {
  return (
    <div className="page">
      <div className="page-head">
        <h1>Build — {workflowId}</h1>
        <p>React Flow v12 visual workflow canvas arrives in ticket B-06.</p>
      </div>
    </div>
  );
}
