# Security Architecture & Threat Model

RaidLedger runs user-written JavaScript, automates a simulated Clash of Clans testbed, and supports deliberate crash-injection proofs. This document defines its trust boundaries, intentional high-privilege operations, defense-in-depth controls, and vulnerability reporting process.

## Reporting a Vulnerability

Report security issues privately through **GitHub > Security > Report a vulnerability** on this repository. Do not open a public issue. Include the affected route or file, minimal reproduction steps against a local `npm run demo`, and observed impact.

## Intentional High-Privilege Boundaries

To fulfill the PS-WEB-02 L1–L5 crash durability and fault-tolerance requirements safely:

1. **OS Process Spawning (`child_process.spawn` with `shell: false`)**
   - [scripts/guardian.ts](scripts/guardian.ts) and [server/src/supervisor.ts](server/src/supervisor.ts) spawn child processes using explicit argument arrays (`process.execPath`, `['--import', tsxImport(), scriptPath]`) with `shell: false` — never user-controlled shell strings.
   - [server/src/sandbox/runner.ts](server/src/sandbox/runner.ts) executes custom user scripts inside a short-lived child process with a stripped environment allowlist (`minimalChildEnv`), bounded stdin/stdout (64 KiB / 32 KiB), a hard `2000 ms` OS `SIGKILL` watchdog, and a fresh QuickJS-WASM module per evaluation (16 MiB heap, 256 KiB stack, 200 ms interrupt deadline, zero host functions).
2. **Fault Injection & Process-Kill Endpoints**
   - `/api/server/kill`, `/api/worker/kill`, `/api/worker/stop`, `/api/demo/reset`, `/api/chaos/*`, `/api/judge`, and `/api/game/*` exist solely to demonstrate live L1–L5 recovery from mid-raid crashes.
   - On loopback local runs they are rate-limited; on public deployments ([scripts/start.ts](scripts/start.ts) & [render.yaml](render.yaml)), `DEMO_CONTROLS` defaults to `locked` (`403 DEMO_CONTROLS_DISABLED`), and `RAIDLEDGER_ADMIN_TOKEN` provides optional constant-time auth protection across all sensitive admin and alert-settings routes.

## Trust Boundaries

| Boundary | Threat Surface | Enforced Controls |
| --- | --- | --- |
| Browser → API (`:4000`) | DNS rebinding, CSRF, XSS, framing, DoS | Loopback `127.0.0.1` bind, `hostGuard`, `originGuard`, JSON-only `415`, `adminTokenGuard`, tiered `rateLimit`, strict CSP/CORP/COOP |
| Public Proxy (`scripts/start.ts`) | Arbitrary internet traffic on `0.0.0.0:$PORT` | Same-origin write enforcement, `DEMO_CONTROLS=locked` default, static `web/dist` lookup map (no path traversal), `x-forwarded-for` client keying |
| Script Node → Engine | Infinite loops, memory bombs, prototype/host escape | QuickJS compiled to WebAssembly (`quickjs-emscripten-core`), isolated child process, no `eval`/`new Function`/`node:vm`/`vm2` |
| Server → Mock Game (`:4010`) | SSRF via `MOCK_URL`, unauthenticated `/admin/*` | `validateMockUrl` (`http:`/`https:`, no credentials, loopback allowlist unless `ALLOW_REMOTE_MOCK=1`), worker code isolation (A-T-ISO) |
| Server → SQLite (`engine.db`) | SQL injection, transaction lock contention, stale worker corruption | 100% static parameterized SQL (`db.prepare` with `?` placeholders only), fenced `lease_epoch` checks inside `BEGIN IMMEDIATE` |
| Outbox → Discord | SSRF via arbitrary webhook URLs, secret leakage | Prefix allowlist (`https://discord.com/api/webhooks/` & `discordapp.com`), server-side storage, masked API responses |

## Defense-in-Depth Controls

- **Network & Proxy Hardening ([server/src/security.ts](server/src/security.ts), [scripts/start.ts](scripts/start.ts)):**
  - `BIND_HOST` defaults to `127.0.0.1` for API (`:4000`) and Mock (`:4010`).
  - `hostGuard` blocks DNS-rebinding (`421 MISDIRECTED_HOST`) unless Host matches loopback or `ALLOWED_HOSTS`.
  - `originGuard` rejects foreign cross-origin state changes (`403 FORBIDDEN_ORIGIN`); CORS permits Studio origins only.
  - Non-JSON mutating requests (`POST`/`PUT`/`PATCH`/`DELETE`) return `415 UNSUPPORTED_MEDIA_TYPE`; payloads exceeding `256kb` return `413`.
  - `adminTokenGuard`: when `RAIDLEDGER_ADMIN_TOKEN` is set, verifies `X-Admin-Token` or `Authorization: Bearer` via SHA-256 + `crypto.timingSafeEqual`.
- **Rate Limits & Stream Caps ([server/src/sse.ts](server/src/sse.ts)):**
  - `RATE_LIMIT_WRITES` (600/min), `RATE_LIMIT_DESTRUCTIVE` (60/min), `RATE_LIMIT_EXPENSIVE` (60/min for `/api/sandbox/*` and `POST /api/runs`), `RATE_LIMIT_SSE` (60/min), plus `/admin/*` rate limiting in [mock/src/server.ts](mock/src/server.ts).
  - `DEFAULT_MAX_SSE_CLIENTS` (`MAX_SSE_CLIENTS=50`) caps concurrent open streams and responds `429 TOO_MANY_STREAMS`.
  - Proxy forwards `x-forwarded-for` so loopback proxy rate limits still isolate individual client IPs.
- **Headers & CSP:**
  - API & Mock send `Content-Security-Policy: default-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin`, and `Cross-Origin-Resource-Policy: same-origin`.
  - Static UI proxy adds strict script/connect/object/frame CSP (`style-src 'self' 'unsafe-inline'` required strictly for React Flow runtime inline node positioning).
- **Input Validation & Sanitized Errors ([server/src/routes/](server/src/routes/), [shared/types.ts](shared/types.ts)):**
  - Every request body, route parameter (`64`-hex frame SHA, positive integer flag IDs), and query parameter (`workflowId`, `after`, `limit`) is strictly validated with Zod or regex/integer guards before reaching SQLite or upstream proxies.
  - Unhandled `500` and upstream `502` / `400` responses return generic error envelopes with zero stack traces, SQL errors, or internal `mockUrl` exposure.

## Supply-Chain & Local Hygiene

- Dependencies are pinned in `package-lock.json` and audited via `npm audit --omit=dev`.
- Runtime configuration uses environment variables documented in [.env.example](.env.example); `.env`, `.db*`, `data/`, `.agents/`, and `skills-lock.json` are excluded in [.gitignore](.gitignore).
- Automated static and runtime security tests run in `server/test/security.test.ts`, `server/test/http-guards.test.ts`, `server/test/sandbox.test.ts`, `server/test/start-proxy.test.ts`, `server/test/api.test.ts`, and `mock/test/server.test.ts`.
