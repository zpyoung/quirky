# macOS shadow evidence

**This is shadow only: tests run regardless of `candidate`, coverage is unchanged, and reuse is not enabled.**

The shadow is off unless the repository Actions variable `QUIRKY_MACOS_EVIDENCE_SHADOW` is `true`.

## Read the reason first

See the job summary or `evidence.json` in `ci-macos-evidence-<job>-<attempt>`. Artifacts upload only after success and last two days; a summary alone doesn't prove tests passed.

- `inputs unchanged` (`candidate=true`): digest and runner identity match.
- `inputs changed`: runner identity or tracked inputs differ.
- `no previous run`: no qualifying proof found.
- `unsupported run context`, `unreadable runner identity`, `checkout does not match the event commit`, `unreadable tracked tree`: current inputs couldn't be measured.
- `unusable previous run`, `unreadable previous evidence`, `untrusted previous evidence`: proof rejected.
- `evidence not written`: no artifact.

The digest excludes only non-executable Markdown under `docs/`.

Proof must come from the latest earlier run on the same PR, with successful tests completed within 24 hours; after that it expires. Manual dispatch never uses prior results. Reruns, forks, newer failures or cancellations, expired artifacts, and lookup or download errors can yield `no previous run`.

## Runners must be allocated first

Actual runner image and tool versions are unknowable before allocation, so this cannot justify skipping allocation.

## First validations had no proof

At `3877eca92b`, updater `50889266408`, helper `50889266598` and Mercury `50889266626` all reported `no previous run`, with the same runner image and digest.

## A docs-only commit still matched nothing

Commit `6278fe078b` changed only docs, but main had advanced with #1163 and #1164. All three jobs correctly rejected the previous proof as `inputs changed`: helper `50892966464`, Mercury `50892966442` and updater `50892966515`. Each spent 8 seconds recording and uploading evidence.

## A stable base matched all three jobs

At `6fb140e803`, a docs-only revision on a stable base, inputs were unchanged and all three jobs matched their previous runner identities and prior IDs: helper run `50895394188`, Mercury `50895394093` and updater `50895394167`. All tests still ran and passed.

## Removing the variable turns diagnostics off

Remove `QUIRKY_MACOS_EVIDENCE_SHADOW`. No code revert is needed.

## PR 5 remains no-go

There is no skip policy: the historical estimate found no matches, the live controls aren't usual pushes, and the shadow added 8 seconds per job. No coverage changes ship.

Enabling reuse in a future rollout would require zero unexplained shadow misses, net savings after lookup, full runs for a 1-in-10 sample, and the other [go criteria](evidence.md#coverage-and-go-criteria).

A stored-run estimate (December 17–21, PRs #1160 and #1161) found 34 eligible job runs, at most 87.7 runner-minutes, with no unchanged inputs. It neither proves a saving nor counts live shadow matches, and it didn't compare runner or tool identity. Its comparisons were:

- 3 actual merge trees
- 6 path-by-path reconstructions
- 25 head-only proxies, which can't see base movement
