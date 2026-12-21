# macOS shadow evidence

**This is shadow only: tests run regardless of `candidate`, coverage is unchanged, and reuse is not enabled.**

## Read the reason first

See the job summary or `evidence.json` in `ci-macos-evidence-<job>-<attempt>`. Artifacts upload only after success and last two days; a summary alone doesn't prove tests passed.

- `inputs unchanged` (`candidate=true`): digest and runner identity match.
- `inputs changed`: runner identity or tracked inputs differ.
- `no previous run`: no qualifying proof found.
- `unsupported run context`, `unreadable runner identity`, `checkout does not match the event commit`, `unreadable tracked tree`: current inputs couldn't be measured.
- `unusable previous run`, `unreadable previous evidence`, `untrusted previous evidence`: proof rejected.
- `evidence not written`: no artifact.

The digest excludes only non-executable Markdown under `docs/`.

Proof must come from the latest earlier run on the same PR, with successful tests completed within 24 hours. Reruns, forks, newer failures or cancellations, expired artifacts, and lookup or download errors can yield `no previous run`.

## Runners must be allocated first

Actual runner image and tool versions are unknowable before allocation, so this cannot justify skipping allocation.

## First validations had no proof

At `3877eca92b`, updater `50889266408`, helper `50889266598` and Mercury `50889266626` all reported `no previous run`, with the same runner image and digest.

## Roll back by reverting

Revert `3877eca92b`. Existing tests remain.

## PR 5 remains no-go

Enabling reuse requires zero unexplained shadow misses, net savings after lookup, and the other [go criteria](evidence.md#coverage-and-go-criteria).
