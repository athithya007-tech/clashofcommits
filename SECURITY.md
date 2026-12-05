# Security

RaidLedger runs user-written scripts, drives a game client and can kill its own processes on request. This page says what it protects, where the trust boundaries are, and which code enforces each control.

## Reporting a vulnerability

Report it privately through **GitHub > Security > Report a vulnerability** on this repository. Do not open a public issue. Include the affected route or file, the steps to reproduce it against a local `npm run demo`, and what you observed. You should get an answer within a week.

## Trust boundaries

| Boundary | Who is on the other side | What stops them |
| --- | --- | --- |
| Browser to API | Any web page the operator happens to visit | Host allowlist, CORS allowlist, Origin check on writes, JSON-only writes |
| Public port (`npm start`) | Anyone on the internet | Same-origin check, destructive routes gated by `DEMO_CONTROLS`, CSP on every page |
| Script node to engine | The workflow author's JavaScript | QuickJS WASM sandbox with no host functions |
| Engine to Discord | Whoever sets the webhook URL | Prefix-pinned webhook URL, stored server-side and returned masked |
| Worker to game | The worker process | Worker calls only worker-facing game endpoints |

## Controls

**Network exposure**
- The API and the game bind to `127.0.0.1` by default (`BIND_HOST`).
- `npm start` is the only process that listens publicly, and it proxies `/api` to loopback ([scripts/start.ts](scripts/start.ts)).

**HTTP layer** ([server/src/security.ts](server/src/security.ts))
- **Host allowlist:** requests whose `Host` is not loopback or listed in `ALLOWED_HOSTS` get `421`. This blocks DNS-rebinding attacks from a hostile page.
- **CORS and Origin:** CORS admits only the Studio origins. A write that carries any other `Origin` gets `403`.
- **JSON-only writes:** non-JSON writes get `415`, which forces a CORS preflight on cross-site callers. Request bodies are capped at 256 KB.
- **Validation:** every request body is checked against a zod schema from [shared/types.ts](shared/types.ts).
- **Rate limits:** each client gets a fixed window of `RATE_LIMIT_WRITES` writes and `RATE_LIMIT_DESTRUCTIVE` kill, reset and chaos calls per minute. Excess calls get `429` with `Retry-After`.
- **Headers:** responses carry `Content-Security-Policy: default-src 'none'`, `X-Frame-Options: DENY`, `nosniff`, `no-referrer` and a restrictive `Permissions-Policy`.

**Public proxy** ([scripts/start.ts](scripts/start.ts))
- A cross-origin write is refused before it reaches the API.
- Routes that kill processes, wipe data or inject faults answer `403` unless `DEMO_CONTROLS=public`. The hosted demo sets it on purpose so visitors can pull the plug ([render.yaml](render.yaml)).
- Static files are confined to `web/dist` with a path-traversal guard.
- Every page is served with a strict CSP: `script-src 'self'`, no plugins, no framing.

**User code** ([server/src/sandbox](server/src/sandbox))
- Scripts run in QuickJS compiled to WASM: no host functions, a fresh module per evaluation, a 16 MiB runtime limit, a 256 KiB stack and a 200 ms deadline.
- Test runs from the API happen in a child process that is killed at 2 s.
- The red-team suite (`/api/sandbox/redteam`) shows each escape attempt failing.
- There is no `eval`, `new Function` or `node:vm` anywhere in `server/`, `mock/` or `shared/`, and a test greps the sources to keep it that way.

**Data integrity**
- Guardrails are frozen per run, as a snapshot plus a content hash. No endpoint can change them, and the gem lock is the type `z.literal(true)`.
- Frame lookups accept only a 64-character hex hash, so a path cannot be smuggled in.
- The UI never renders server strings as HTML.

**Supply chain**
- Dependencies are pinned in a committed lockfile.
- CI runs `npm audit --omit=dev --audit-level=high` on every push.
- CodeQL scans weekly and on every PR.
- Dependabot proposes updates.

## Out of scope

- **No user accounts:** RaidLedger is a single-operator tool, so anyone who can reach the API can operate it. Keep it on loopback, or put it behind your own authentication before you expose it.
- **The bundled game is a testbed:** the mock game in `mock/` is deliberately crashable, and its `/admin` routes exist to inject faults.

Each control above has a regression test under `server/test/`: `security.test.ts`, `http-guards.test.ts`, `sandbox.test.ts` and `outbox.test.ts`.
