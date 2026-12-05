/** QuickJS WASM script_condition node editor + inline sandbox tester. */
import { useState, type KeyboardEvent } from 'react';
import { Play } from 'lucide-react';
import { api, HttpApiError, type NodeConfig, type SandboxResult } from '../../api';

const SCRIPT_INPUT_FIELDS: readonly { path: string; hint: string }[] = [
  { path: 'input.base', hint: '{ gold, elixir, dark, collectorsFull, deadBase } | null' },
  { path: 'input.village', hint: '{ gold, elixir, dark, gems, trophies, goldStoragePct, elixirStoragePct } | null' },
  { path: 'input.army', hint: '{ percent, spellsReady } | null' },
  { path: 'input.raidIndex', hint: 'number (1..N)' },
  { path: 'input.searchAttempt', hint: 'number (1..M)' },
  { path: 'input.now', hint: 'epoch ms' },
  { path: 'input.seed', hint: 'deterministic seed' },
];

export function ScriptConditionEditor({
  config,
  onChange,
}: {
  config: Extract<NodeConfig, { kind: 'script_condition' }>;
  onChange: (next: NodeConfig) => void;
}) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<SandboxResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const updateCode = (nextCode: string) => {
    setResult(null);
    setTestError(null);
    onChange({ ...config, code: nextCode });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const el = e.currentTarget;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    updateCode(`${config.code.slice(0, start)}  ${config.code.slice(end)}`);
    window.requestAnimationFrame(() => {
      el.selectionStart = start + 2;
      el.selectionEnd = start + 2;
    });
  };

  const runTest = async () => {
    setTesting(true);
    setTestError(null);
    try {
      const res = await api.testSandbox({ code: config.code });
      setResult(res);
    } catch (err) {
      setResult(null);
      setTestError(
        err instanceof HttpApiError ? `${err.code}: ${err.message}` : 'Sandbox API unreachable (start server on :4000)',
      );
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="inspector-section">
      <label className="field">
        <span>QuickJS WASM Script (returns {`{ verdict: 'yes'|'no', reason }`})</span>
        <textarea
          className="mono script-textarea"
          rows={9}
          maxLength={4000}
          spellCheck={false}
          value={config.code}
          onKeyDown={onKeyDown}
          onChange={(e) => updateCode(e.target.value)}
        />
      </label>

      <div className="inspector-row-between">
        <span className="inspector-hint mono">{config.code.length} / 4000 chars · fail-closed</span>
        <button
          type="button"
          className="btn btn-sm"
          onClick={runTest}
          disabled={testing || config.code.trim().length === 0}
        >
          <Play size={12} aria-hidden />
          {testing ? 'Testing…' : 'Test in Sandbox'}
        </button>
      </div>

      {testError && (
        <div className="sandbox-result is-error" role="alert">
          <span className="mono">{testError}</span>
        </div>
      )}

      {result && (
        <div className={`sandbox-result${result.ok ? '' : ' is-error'}`}>
          <div className="sandbox-result-head">
            <span className={`sandbox-verdict verdict-${result.verdict}`}>
              verdict: {result.verdict.toUpperCase()}
            </span>
            <span className="mono muted">{result.durationMs.toFixed(1)} ms</span>
          </div>
          {result.reason && <div className="sandbox-reason">{result.reason}</div>}
          {result.error && (
            <div className="sandbox-err-line mono">
              {result.error.class}: {result.error.message}
            </div>
          )}
          {result.logs.length > 0 && <pre className="sandbox-logs mono">{result.logs.join('\n')}</pre>}
        </div>
      )}

      <div className="script-inputs">
        <span className="inspector-section-title">Read-only input.* context</span>
        <ul>
          {SCRIPT_INPUT_FIELDS.map((f) => (
            <li key={f.path}>
              <code className="mono">{f.path}</code>
              <span className="muted">{f.hint}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
