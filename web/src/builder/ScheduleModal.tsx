/**
 * Cron Schedules modal dialog for BuildPage, with accessible focus management,
 * Tab focus trapping, focus restoration on close, and Escape / backdrop dismissal.
 */
import { useEffect, useRef, useState } from 'react';
import { Trash2, X } from 'lucide-react';
import { api, HttpApiError, type Schedule } from '../api';

const CRON_PRESETS: readonly { label: string; expr: string }[] = [
  { label: 'Every 15 min', expr: '*/15 * * * *' },
  { label: 'Hourly', expr: '0 * * * *' },
  { label: 'Every 4 hours', expr: '0 */4 * * *' },
  { label: 'Daily 02:00', expr: '0 2 * * *' },
];

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function fmtTime(ms: number | null): string {
  if (!ms) return 'Never';
  return new Date(ms).toLocaleString();
}

export function ScheduleModal({
  workflowId,
  onClose,
  onToast,
}: {
  workflowId: string;
  onClose: () => void;
  onToast: (tone: 'info' | 'error', text: string) => void;
}) {
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [cronExpr, setCronExpr] = useState('0 */4 * * *');
  const [preview, setPreview] = useState<number[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    window.requestAnimationFrame(() => {
      if (inputRef.current) inputRef.current.focus();
      else dialogRef.current?.focus();
    });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = [...dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)];
        if (focusables.length === 0) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      previouslyFocused?.focus?.();
    };
  }, [onClose]);

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    api
      .listSchedules(workflowId, ac.signal)
      .then((rows) => {
        if (!ac.signal.aborted) {
          setSchedules(rows);
          setError(null);
        }
      })
      .catch(() => {
        if (!ac.signal.aborted) setError('Could not load schedules (API offline).');
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false);
      });
    return () => ac.abort();
  }, [workflowId]);

  const handleCreate = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.createSchedule({ workflowId, cronExpr: cronExpr.trim() });
      setSchedules((prev) => [res.schedule, ...prev]);
      setPreview(res.preview);
      onToast('info', `Schedule created (${res.schedule.cronExpr})`);
    } catch (err) {
      setError(err instanceof HttpApiError ? `${err.code}: ${err.message}` : 'Failed to create schedule.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggle = async (s: Schedule) => {
    try {
      const updated = await api.updateSchedule(s.id, { enabled: !s.enabled });
      setSchedules((prev) => prev.map((x) => (x.id === s.id ? updated : x)));
    } catch (err) {
      setError(err instanceof HttpApiError ? err.message : 'Failed to update schedule.');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteSchedule(id);
      setSchedules((prev) => prev.filter((x) => x.id !== id));
    } catch (err) {
      setError(err instanceof HttpApiError ? err.message : 'Failed to delete schedule.');
    }
  };

  return (
    <div className="modal-backdrop">
      <button
        type="button"
        className="modal-backdrop-btn"
        aria-label="Close schedules dialog"
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        ref={dialogRef}
        className="modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="schedule-modal-title"
        tabIndex={-1}
      >
        <div className="modal-head">
          <div>
            <h2 id="schedule-modal-title">Cron Schedules</h2>
            <p className="muted">Runs against the latest locked version of {workflowId}.</p>
          </div>
          <button type="button" className="btn btn-sm btn-quiet" onClick={onClose} aria-label="Close">
            <X size={15} aria-hidden />
          </button>
        </div>

        <div className="modal-body">
          <form
            className="cron-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!submitting && cronExpr.trim().length > 0) void handleCreate();
            }}
          >
            <label className="field">
              <span>Cron expression (5-field)</span>
              <div className="cron-input-row">
                <input
                  ref={inputRef}
                  type="text"
                  name="cronExpr"
                  autoComplete="off"
                  spellCheck={false}
                  className="mono"
                  value={cronExpr}
                  onChange={(e) => setCronExpr(e.target.value)}
                  placeholder="0 */4 * * *"
                />
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={submitting || cronExpr.trim().length === 0}
                >
                  {submitting ? 'Adding…' : 'Create'}
                </button>
              </div>
            </label>

            <div className="cron-presets">
              {CRON_PRESETS.map((p) => (
                <button
                  key={p.expr}
                  type="button"
                  className="btn btn-sm btn-quiet"
                  onClick={() => setCronExpr(p.expr)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </form>

          {error && (
            <div className="inspector-errors" role="alert">
              {error}
            </div>
          )}

          {preview.length > 0 && (
            <div className="cron-preview">
              <span className="inspector-section-title">Next 3 fire times</span>
              <ol className="mono">
                {preview.slice(0, 3).map((ts) => (
                  <li key={ts}>{fmtTime(ts)}</li>
                ))}
              </ol>
            </div>
          )}

          <div className="schedule-list-section">
            <span className="inspector-section-title">Active schedules ({schedules.length})</span>
            {loading ? (
              <p className="muted">Loading schedules…</p>
            ) : schedules.length === 0 ? (
              <p className="muted">No schedules configured for this workflow yet.</p>
            ) : (
              <ul className="schedule-list">
                {schedules.map((s) => (
                  <li key={s.id} className="schedule-row">
                    <div className="schedule-row-info">
                      <span className="mono schedule-expr">{s.cronExpr}</span>
                      <span className="muted">
                        Next: <span className="mono">{fmtTime(s.nextRunAt)}</span> · Last:{' '}
                        <span className="mono">{fmtTime(s.lastFiredAt)}</span>
                      </span>
                    </div>
                    <div className="schedule-row-actions">
                      <label className="check-row">
                        <input
                          type="checkbox"
                          checked={s.enabled}
                          onChange={() => void handleToggle(s)}
                        />
                        <span>{s.enabled ? 'Enabled' : 'Paused'}</span>
                      </label>
                      <button
                        type="button"
                        className="btn btn-sm btn-quiet"
                        onClick={() => void handleDelete(s.id)}
                        aria-label={`Delete schedule ${s.cronExpr}`}
                      >
                        <Trash2 size={13} aria-hidden />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
