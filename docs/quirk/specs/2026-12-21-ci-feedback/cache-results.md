# CI cache trial results

**Add no extra archive or pnpm store restores, and keep transform reuse opt-in.** The archive trials showed no reliable critical-path gain, and the pnpm store trial was slower. Transform reuse was faster in one cross-push trial, which is too little evidence to increase cache storage.

## Decisions

| Cache                        | Result                               | Decision                      |
| ---------------------------- | ------------------------------------ | ----------------------------- |
| Pinned Node archive          | Job 29 s shorter                     | Don't add                     |
| Cargo downloads              | Job 20 s longer                      | Don't add                     |
| Precompiled Rust targets     | Release key omits image, SDK, flags  | Discard                       |
| Builder + Electron downloads | Job 9 s shorter; duplicates Electron | Don't add                     |
| Vitest transforms            | 60 s shorter on push B               | Keep opt-in; no added storage |
| Mixed pnpm store             | Setup 77 s longer on exact hit       | Don't add                     |

## Archive restores showed no reliable gain

PR 3 trials ran on commit `62590101de`. All passed, with one sample each. "Build" is the startup ad-hoc build step.

| Trial and run                                                                                | Restore | Build | Whole job |
| -------------------------------------------------------------------------------------------- | ------- | ----- | --------- |
| [Control 50887149921](https://github.com/zpyoung/quirky/actions/runs/50887149921)            | None    | 393 s | 846 s     |
| [Pinned Node 50887156283](https://github.com/zpyoung/quirky/actions/runs/50887156283)        | 1 s     | 392 s | 817 s     |
| [Cargo downloads 50887161976](https://github.com/zpyoung/quirky/actions/runs/50887161976)    | 2 s     | 411 s | 866 s     |
| [Builder + Electron 50887166704](https://github.com/zpyoung/quirky/actions/runs/50887166704) | 6 s     | 385 s | 837 s     |

The job already restores Electron separately, along with an ABI-specific verified `node-pty` cache, so the combined archive duplicates Electron.

## A warm pnpm store made setup slower

**Don't add the mixed store, or a scoped fallback for it.** Both runs used `f70ab0021c7`. Root + mobile setup took 66 s in the [control](https://github.com/zpyoung/quirky/actions/runs/50891373578) and 143 s in the [store trial](https://github.com/zpyoung/quirky/actions/runs/50891378624), despite an exact cache hit. The timing covers the normal installer, which does more than pnpm work.

A separate replay applied the key formula to an earlier root lockfile alone, then an earlier mobile lockfile alone, against `main`'s cache inventory. Both changed keys missed. The older mobile lockfile still allowed the legacy root-only fallback; the changed root didn't. No live install ran on edited lockfiles.

## Transforms were reused across pushes

The [#1164](https://github.com/zpyoung/quirky/pull/1164) trial ran [50885693374](https://github.com/zpyoung/quirky/actions/runs/50885693374), then [50889004226](https://github.com/zpyoung/quirky/actions/runs/50889004226). All 14 shards started cold, then all 14 validated an exact cross-push restore. Discovery and assignments were identical, and the changed test was transformed and passed.

| Push B   | First shard start to last finish | Runner time |
| -------- | -------------------------------- | ----------- |
| Control  | 510 s                            | 5,951 s     |
| Restored | 450 s                            | 5,251 s     |

## Storage needs broader evidence

The branch's entries took 1,277,289,805 compressed bytes. Trial entries have been removed.

Seven older entries, including three on `main`, disappeared from the API inventory during the seed run. **This doesn't prove eviction.** The [baseline](./evidence.md#cache-costs) already had cache usage near the 10 GB limit.
