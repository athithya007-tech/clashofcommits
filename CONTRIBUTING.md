# Contributing

## Setup

Use Node 22 (see `.nvmrc`), then:

```bash
npm ci
npm run demo:fresh   # game :4010 + API :4000 + worker, from a clean database
npm run dev:web      # Studio on :5173, in a second terminal
```

## Before you open a pull request

CI runs these on every push and every pull request, so run them locally first:

```bash
npm run typecheck    # strict TypeScript, no unused locals or parameters
npm test             # server, mock and web suites
npm run build        # production Studio bundle
```

## Where things live

| Path | Holds |
| --- | --- |
| `shared/` | zod contracts and graph validation used by every package. Change a contract here first. |
| `server/src/repo/` | All engine SQL, split by concern. Each state change and its events go in one `withImmediateTx`. |
| `server/src/engine/` | Run execution: walker, executor, node handlers, chaos. |
| `server/src/sandbox/` | QuickJS isolation for user scripts. |
| `server/src/security.ts` | HTTP guards: headers, Host, Origin, rate limits. |
| `mock/` | The deterministic game testbed. |
| `web/` | The Studio (React + React Flow). |
| `scripts/` | Launchers, reset, verification and judge tooling. |

## Rules that keep the engine correct

- **Never `await` inside `withImmediateTx`.** A transaction must not span a network call.
- **Lease-holder writes re-check owner and epoch inside the transaction.** A fenced worker must write nothing.
- **Side effects follow intent, then act, then confirm.** Record the intent before the action and confirm it after, so a crash never repeats or loses a raid.
- **No `eval`, `new Function` or `node:vm`.** User code runs only in the QuickJS sandbox, and a test enforces this.
- **No new runtime dependencies without discussion.** Every dependency widens the supply chain.
- **Bug fixes come with a regression test.**

## Security issues

Do not open a public issue. Follow [SECURITY.md](SECURITY.md).
