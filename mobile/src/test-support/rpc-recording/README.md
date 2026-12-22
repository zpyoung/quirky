# Main RPC recordings

Test infrastructure only. Each scenario in `mobile/rpc-foundation/pilot-scenarios.json` drives real
product modules through a mount adapter against a scripted transport, and the observations are
compared byte for byte with `mobile/rpc-foundation/goldens/`. A refactor that moves no golden kept
the same sender calls, settlements, state and effects.

## Commands

```sh
QUIRKY_BACKGROUND_LAUNCH=1 pnpm --dir mobile test src/test-support/rpc-recording  # replay
pnpm --dir mobile rpc:record                    # re-record every golden
pnpm --dir mobile rpc:record <golden-id> ...    # only these (ids as a failure prints them)
pnpm --dir mobile rpc:record --prune            # also delete goldens the manifest no longer derives
pnpm --dir mobile rpc:diff [<base>]             # what moved since <base> (default: merge base with origin/main)
```

`rpc:diff HEAD` shows only uncommitted moves. Recording is deterministic and carries no header, so
unchanged behaviour re-records to the same bytes. Without `--prune`, a stale golden keeps
`derived-goldens.test.ts` failing.

## Working with the recordings

- **Refactor.** Run the suite; no golden should move.
- **Behaviour change.** Change the product, read each failure, `rpc:record`, commit, and say why the
  goldens moved in the pull request.
- **New scenario.** Add it to `pilot-scenarios.json`; the suite names each missing golden and the
  command that records it.
- **Recorder change.** Re-record; the diff is what the recorder now observes differently.
- **Review.** The Mobile Checks job summary's "RPC recording changes" section is `rpc:diff` against
  the base.
- **Merge conflict in a golden.** Never hand-merge. Take the incoming side
  (`git checkout origin/main -- mobile/rpc-foundation/goldens`), finish merging product code and
  scenarios, `rpc:record`, then check `rpc:diff origin/main` lists only your branch's moves.
- **Red main.** `Mobile tests on main` replays every merge; whoever merged last re-records.
- **Moved call site.** A rewrite that breaks an anchor in `mutants/operation-mutations.ts` must
  re-anchor the same defect, not delete the mutant.
- **Moved subscribe.** Payload names are `<method>#<n>`, so reordering sends can make a scenario fail
  with `Missing subscription payload`.

A change under `src/shared/` or to the root lockfile can move a golden, so Mobile Checks runs on
those too.

## Adding a mount adapter

- Adapters live one module per domain under `adapters/`, each registered in
  `adapters/mounted-operation-modules.ts`. `adapter-seam.test.ts` requires every file there to be
  registered, so shared fixtures and mount utilities go one level up.
- Load product modules inside the mount or the hook render, never while building the table
  (`adapter-load-deferral.test.ts`).
- Mount the real hook or function; do not reconstruct acceptance or lifecycle logic. A module-private
  export is exposed by the adapter's own `exposes`. The one shared exposure is
  `hostClientContextExposure`, and `adapter-seam.test.ts` refuses inline copies.
- Every recording file must be reachable from the drivers in `recording-drivers.ts`, and none may
  import or name `mutants/` (`mutants/mutant-seam.test.ts`).
- Anything a send depends on (tokens, viewports, ids, options) should be a scenario argument. A value
  the adapter holds as a constant can never be tested empty. A scope-callback stub may reject when
  the scenario says so.

### Module loading and native substitutes

The loader transpiles real source with the automatic JSX runtime and resolves task barrels lazily.
An unlisted native import or member throws. Substitutes are listed only once a recording reads them:
add one together with that recording, because a silent stand-in can swallow the send behind it.

`screenMount` mounts a component, and `projectMountedScreen` records its primitives, copy, labels,
or the crash. A screen that throws is a recording, not a suite failure. View packages come from
`screen-native-substitutes.ts`; their elements are inert, so no callback is invoked and an inert list
never calls `renderItem` (read its data with `renderedElementProps`). `useFocusEffect` behaves as
`useEffect`, so blur is never recorded.

A scenario may declare `deviceStore` (async storage) and `deviceState.notificationTray`
(`expo-notifications`). Undeclared, both stay refused. Reads answer only from the declaration; writes
are recorded as effects and never feed back.

## Scenario steps

```json
{"action":"mount","id":"mount"}
{"action":"query","id":"old-query","args":{"query":"old"}}
{"advance":120}
{"complete":"files.searchPaths#1","params":{"worktree":"id:A","query":"old","limit":16},"reply":{"ok":false,"error":{"code":"method_not_found","message":"Unknown method"}}}
{"bind":"old-inventory","request":"files.list#1","params":{"worktree":"id:A"}}
{"checkpoint":"pending"}
{"complete":"old-inventory","params":{"worktree":"id:A"},"reply":{"ok":true,"result":{"files":[]}}}
{"frame":"runtime.clientEvents.subscribe#1","params":null,"reply":{"ok":true,"streaming":true,"result":{"type":"ready","subscriptionId":"sub-1"}}}
```

- `{"$undefined":true}` means explicit undefined; absence stays absence.
- `complete` and `frame` assert params. Concurrent requests of one method need a `bind`.
- A `frame` carries a whole host response for payload `<method>#<n>`: `ready`, a data event, `end` or
  a refusal. Ending a stream takes the `end` event as a streaming frame, then the unary reply that
  closes it. A later non-streaming frame fails the scenario.
- A listener that throws on a frame is recorded as `stream-listener-crash`. Missing payloads, params
  mismatches and closed streams still fail the suite.

## Determinism and time

Timers advance only through `advance`; a zero-time drain after each step flushes due timers, promises
and React work. Date, performance, `Math.random`, Web Crypto and transport ids are seeded. The
scheduler pays React's one lazy `Math.random()` draw before seeding, so a recording is the same alone
or after others. Each scenario is recorded `RPC_FOUNDATION_DETERMINISM_RUNS` times (at least 2) and
compared with itself.

Settlements carry `startedAt` and `settledAt` in virtual milliseconds, so a changed deadline or
debounce moves a golden. A threshold the product only checks when prompted (such as the cache TTL in
`use-host-repo-metadata.ts`) is visible only if a scenario probes on both sides of it.

## Golden format (version 6)

A file holds `goldenFormatVersion`, `operation`, `family`, `namedDeltas`, the value pool and the
recording. Replay passes only if the file is exactly the text `rpc:record` would write. A failure
names the checkpoint, field, JSON path and both values, and prints the re-record command.
`rpc:diff` also reads older versions.

- Observation entries are stored once under `values`, keyed by 12 hex of sha256 over their
  sorted-key JSON. `golden-value-pool.ts` declares how each field interns.
- Checkpoints hold sender calls, payloads, settlements, state and effects. Only object keys are
  sorted; array and effect order stay observable.
- Sender calls, payloads and effects share one `ordinal` counter (`write-ordinal.ts`), so a reorder
  between the lists moves a golden.
- Sender args have three slots; absent, undefined and null are distinct `$rpc` tags, and literal
  objects containing `$rpc` are escaped.
- Errors record category, message, `isRpcDeliveryUnknown`, `code` and `cause`, never stacks.
- Generated variants record the checkpoints shared before their divergence once, in a
  `<base>.prelude` scenario in the same golden.

### Automatic observations

- **`cleanup` checkpoint:** added when dispose, transport teardown or the final flush observes
  anything. `state` is captured before dispose.
- **`streams-registered-at-teardown`:** streams the registry still holds after cleanup and a drain.
  `cancelled: true` is a closed stream still waiting for its subscription id.
- **`reply-salvage`:** elements or members a checked reader dropped (`salvage-observation.ts`).
- **Unhandled rejections:** captured as effects. No golden has one, so
  `unhandled-recording.test.ts` pins the capture.

## Reply matrix

Every family runs the partitions in `reply-matrix.ts` at every reply its base scenario scripts, one
golden per site. Frames are sites too, with the two transport rejections left out. Replies scripted
after the varied one are marked `optional`.

The `normal` partition replays the first recorded success for that request. A site with none fails
until it gets a fulfilled scenario or an entry, with a reason, in
`REPLY_MATRIX_NORMAL_RESULT_INVENTORY`.

The matrix varies the reply envelope, not the shape of rows inside a result, and it scripts the
sender port, so it claims nothing about malformed-frame validation.

## Other checks

- **Mutants** (`mutants/`): one anchored source edit per adapter family must change visible state,
  which shows `state()` observes the real output. Each anchor must match exactly once.
  `probe-hole-witness.test.ts` keeps scenarios that close a known hole load-bearing.
- **B seeds:** b1-b3 are defects from an unmerged refactor. Set `RPC_FOUNDATION_REFERENCE_ROOT` to an
  archived `bcba08b3e4` tree to check them against it; CI does not.
- **Request params:** `recorded-request-params.test.ts` parses every recorded request with the current
  host's own params schema. It does not check scripted replies against real host results.
- **Bridge parity:** `rpc-recording-through-bridge.test.ts` replays the goldens through the page
  bridge (`bridged-parity/`); `RPC_FOUNDATION_BRIDGE=0` skips it.
- **Subscription coverage:** `mobile/src/transport/rpc-subscription-inventory.ts` lists which
  `client.subscribe` sites are recorded.
- **Live probe:** `mobile/rpc-foundation/live-probe/` drives a real socket and is opt-in, because its
  patch edits the product tree.

Not covered: native storage, transport skew, and the holes below.

## Known-open holes

Each is a mutation of product source that no golden catches, and closing one needs new adapter
capability or a caller that reads the result.

- `use-host-repo-metadata.ts`: deleting `setCachedRepos(...)` survives, because no recording runs the
  fetch and its cache reader in one mount.
- `use-pr-bot-author-overrides.ts`: forcing the `sourceClientRef.current !== client` guard to `false`
  survives, because no mount replaces the client object.
- `mobile-session-write-operations.ts`: swapping the display-mode acceptance policy survives, because
  the toggle reads no verdict.
- `use-mobile-session-startup.ts`: deleting the attached-terminal guard in the 1800 ms timer survives,
  because no scenario can attach a terminal between mount and timer.

A refused refresh is also handled unevenly: `use-mobile-tasks-runtime-hydration.tsx` publishes `{}`
and wipes the task settings, while the other settings readers keep their data.
`settings-task-hydration-refuse-after-data.json` records that behaviour.
