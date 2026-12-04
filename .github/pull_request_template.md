## What and why

<!-- One or two sentences: the problem and the change. -->

## How it was checked

- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] `npm run build`
- [ ] New behaviour or bug fix has a regression test

## Engine rules (see CONTRIBUTING.md)

- [ ] No `await` inside `withImmediateTx`
- [ ] Side effects follow intent, then act, then confirm
- [ ] No new runtime dependencies
