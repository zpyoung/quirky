# Plugin platform qualification (API 2)

What current CI shows against the original API 2 release gates (FAB-209, GitHub #1022), and
what it doesn't. Recorded 2026-12-24 for PR #1401, head `2138dc9e`. The issue is not closed
by this page.

[PR #1046](https://github.com/zpyoung/quirky/pull/1046) is historical: it measured
`dc377935` with the opt-in that [#1048](https://github.com/zpyoung/quirky/pull/1048) removed,
and Pipelines and Workstreams have since moved into plugins.

## Open gaps

- **Pilot A has no run against a live pipeline.** `packaged-plugin-pilots.spec.ts` installs no
  `quirky.pipelines` provider, so Run History returns an empty `degraded` list. `liveRunId` is
  the literal `ws_pilot` and `sessionId` the literal `session_pilot`; the logged `runId` is
  `null` (runs 51634404468 and 51634404482).
- **The paired "reads Run History" tests read no run.** The phone test opens the panel and
  checks that `history.save` is denied. The desktop test checks the panel heading before and
  after a host restart.
- **No old application is ever launched** against a new plugin, host or client.
- **No folder project** is exercised by the plugin end-to-end tests.
- **The panel timing target is not reliably met** on the CI Mac. See [Timing](#timing).
- **Plugin host changes don't trigger the packaged Mac job.** The path filter in
  [`macos-packaged-startup.yml`](../../.github/workflows/macos-packaged-startup.yml) lists the
  packaged specs but not `src/main/plugins/**` or `src/shared/plugins/**`.

## Runs

All succeeded. A successful run is not proof a scenario ran, so the rows below come from the
spec or test source plus the run log.

| Key    | Run                                                                       | What it executes                                                                                  |
| ------ | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Pilots | [51634404468](https://github.com/zpyoung/quirky/actions/runs/51634404468) | Six plugin specs, 12 tests passed. Linux, unpackaged.                                             |
| Mac    | [51634404482](https://github.com/zpyoung/quirky/actions/runs/51634404482) | Packaged ad hoc arm64 app on a virtual Apple M1: swap, pilots, Issues, Pipelines and Workstreams. |
| Kit    | [51634404228](https://github.com/zpyoung/quirky/actions/runs/51634404228) | SDK pack, example and `plugins/*` tests, API 1 parser check, publication interrupts. Linux.       |
| Unit   | [51634404699](https://github.com/zpyoung/quirky/actions/runs/51634404699) | `src/**` tests in Linux shards, plus a Darwin job (job 159601839418).                             |

`plugin-service-runner.integration.test.ts` is skipped on Linux; its 7 tests ran in the Darwin job.

## Release gates

Status is **covered**, **partly covered** or **no current evidence**.

| ID  | Status         | Evidence (run)                                                                                                                                                                                                                              | Missing                                                                                                                                                  |
| --- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T01 | Partly covered | Kit compiles the manifest parser from `6110134a`: it accepts `hello-quirky` (API 1) and refuses the built API 2 releases. `plugin-demo.spec.ts` runs `hello-quirky` on the new host (Pilots).                                               | Only the old parser runs, never an old host.                                                                                                             |
| T02 | Covered        | `plugin-demo.spec.ts` changes worker, imported module and panel (Pilots). `plugin-service-runner.integration.test.ts` changes service bytes (Unit, Darwin). Duplicate builds: `plugin-service-reconciliation.test.ts` (Unit, fake workers). | "Zero new processes" for a duplicate build is counted with fake workers; with real processes only for services.                                          |
| T03 | Covered        | `plugin-reload-coordinator.test.ts` holds B, requests C, then rejects a corrupt successor (Unit). The swap spec rejects 20 bad builds (Pilots, Mac).                                                                                        | The B and C ordering uses fake workers.                                                                                                                  |
| T04 | Partly covered | Same reload test: approval revoked during prepare, old panel token dead. `plugin-service-reconciliation.test.ts`: a permission increase returns to pending (Unit).                                                                          | No test sends a delayed push after revocation.                                                                                                           |
| T05 | Partly covered | `#1012` in [`pipeline-engine.test.ts`](../../plugins/pipelines/src/engine/pipeline-engine.test.ts): a held gate result is discarded after a same-stage-ID switch (Kit).                                                                     | No plugin reload while the gate is held. Duplicate launch and the original session aren't asserted.                                                      |
| T06 | Partly covered | Worker readiness: reload test and swap spec. Automatic and fixed port failure and restore: service runner integration test (Unit, Darwin).                                                                                                  | No panel handshake failure test. No test of an exclusive service that can't be restored reporting unavailable.                                           |
| T07 | Covered        | `config/scripts/probe-plugin-publication.cjs` exits after intent, pointer, lockfile and route, reopens, keeps the additive migration and refuses the old schema (Kit). `plugin-publication-intent.test.ts` (Unit).                          | Linux only. Uses `process.exit`, not a kill signal.                                                                                                      |
| T08 | Partly covered | `plugin-reload-coordinator.test.ts`: shadow, refused second link, moved source, unlink, separate consent and storage root (Unit).                                                                                                           | Secret non-inheritance isn't asserted.                                                                                                                   |
| T09 | Partly covered | `packaged-plugin-pilots.spec.ts`: pinned ref, offline update, other signer, restart, rollback (Pilots, Mac). The remote is a local URL rewrite.                                                                                             | "No repository build script runs" isn't asserted.                                                                                                        |
| T10 | Partly covered | `headless-runtime-plugin-panel.spec.ts`: paired desktop, a protocol-level phone client and a host restart (Pilots). `plugins.test.ts`: a client without `plugins.catalog.v2` gets the reduced catalog (Unit).                               | Folder project, the mobile app, mismatched builds, project data on the paired client. Not run packaged or on macOS.                                      |
| T11 | Partly covered | `plugins/pipelines/src/history/run-history.test.ts`: redaction, cumulative cost without double counting, late sample replay (Kit).                                                                                                          | The $0.20 accounting fixture, partial coverage from an unmetered attempt, and retry, switch, archived one-off, plugin stop or host restart mid-delivery. |
| T12 | Partly covered | `plugin-follow-up-review.spec.ts`: rebuild during the agent review, two concurrent approvals, one Issue (Pilots). `plugin-workflow-store.test.ts`: an uncertain launch isn't dispatched twice (Unit).                                       | No reload during the Issue write itself. "Reconnect" is a second runtime client.                                                                         |
| T13 | Partly covered | `packaged-plugin-swap.spec.ts`: 100 swaps and 20 rejections, idle peer keeps its PID, old tokens fail, PIDs gone after disable (Pilots, Mac). `plugin-panel-sessions.test.ts` rotates 1,030 bindings (Unit).                                | Listeners, sessions and routes aren't counted. Rejected candidates' processes aren't tracked, and leaks are checked only after disable.                  |

The files without a directory above are in `src/main/plugins/`, `tests/e2e/` or, for
`plugins.test.ts`, `src/main/runtime/rpc/methods/`.

## Pilots

| Pilot         | Status         | Evidence (run)                                                                                                                                                                                                                                             | Missing                                                                                                                                 |
| ------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| A Run History | Partly covered | `packaged-plugin-pilots.spec.ts` (Pilots, Mac): two checkouts on one unchanged binary, live edit, bad edit, recovery, identical release installed from Git on a second profile, update and rollback. `examples/plugins/run-history/test.mjs` (Kit).        | A live pipeline, run and session identity across reload, and a second machine (both profiles share one runner).                         |
| B Follow-ups  | Partly covered | `plugin-follow-up-review.spec.ts` with a stub agent and the Issues plugin, and `plugin-demo.spec.ts` for the slot, disable and data purge (Pilots). `examples/plugins/follow-ups/test.mjs` (Kit). The Mac pilots spec only checks that its queue is empty. | The review flow packaged or on macOS, a closed panel plus reconnect from another client, and the Avatar read of `reminders` end to end. |

`packaged-pipelines.spec.ts` (Mac) reloads the Pipelines plugin on a packaged app. It belongs to
that extraction, runs no Run History and is not evidence for Pilot A.

## Peer versions

| Pairing                                             | Exercised                                                             |
| --------------------------------------------------- | --------------------------------------------------------------------- |
| New headless host, paired desktop of the same build | Yes (Pilots, Linux)                                                   |
| New headless host, protocol-level phone, same build | Yes (Pilots, Linux). The mobile app isn't run.                        |
| Same packaged build on author and consumer profiles | Yes (Mac)                                                             |
| `6110134a` manifest parser, new releases            | Parser only (Kit)                                                     |
| New host, older paired desktop                      | Simulated only: the capability is omitted in `plugins.test.ts` (Unit) |
| New host, older phone app                           | No                                                                    |
| New desktop or phone, older host                    | No                                                                    |
| Older host app opening a profile with API 2 plugins | No. Partial checks only, below.                                       |

The cross-version wire job (job 159602724502) loads a saved plugin tab with an older release's
session code in `workspace-session-owner-downgrade.unit.test.ts`, and the publication probe
refuses an older data schema (Kit). No current run crosses the plugin panel or management RPCs
between releases.

## Timing

**The panel target (p95 at most 1,000 ms) is not reliably met on this runner.** Whether to
accept that or change the budget is the owner's decision, and neither has been made.

40 successful packaged Mac runs, 2026-12-23 23:24Z to 2026-12-24 17:27Z, runs 51463091053 to
51634404482, across different commits. Each reports 100 swaps and 20 rejected edits on
"Apple M1 (Virtual)". This is not the named physical reference Mac the budget asks for. Figures
come from each run's `plugin-swaps` artifact, which expires after 14 days.

| Per-run p95           | Target     | Min | Median | Max   | Runs over |
| --------------------- | ---------- | --- | ------ | ----- | --------- |
| Build (reported only) | none       | 75  | 122    | 188   |           |
| Interactive panel     | ≤ 1,000 ms | 585 | 943    | 1,152 | 10 of 40  |
| Replacement worker    | ≤ 2,000 ms | 423 | 640    | 815   | 0         |
| Healthy service       | ≤ 5,000 ms | 440 | 678    | 851   | 0         |

Pooled over 4,000 swaps, panel p95 is 975 ms and p99 is 1,217 ms. For context only, the Linux
unpackaged run 51634404468 reported panel 576, worker 378 and service 413 ms.

### What the figures measure

From [`packaged-plugin-swap.spec.ts`](../../tests/e2e/packaged-plugin-swap.spec.ts). The clock
starts when the build returns, just after it writes the completion marker. Each figure is
cumulative from there.

- **Published** (in the samples): the plugin list shows the new revision, polled every 25 ms.
  It includes the 40 ms watcher debounce for a linked build
  ([`plugin-dev-watcher.ts`](../../src/main/plugins/plugin-dev-watcher.ts)).
- **Worker:** then the replacement worker answers a command.
- **Service:** then a new panel session is opened and the service answers through it.
- **Panel:** then a button in the panel is clicked and its effect observed. The panel is the
  entry loaded into a test-made sandboxed iframe, not the app's own panel tab.

The worker is at least 2 MiB (mostly one string literal), the panel is exactly 1 MiB (mostly
padding) and there is one idle peer, matching the budget's sizes. The spec records p95 and
**does not assert any budget**.

### Where the time goes

| Step, pooled over 4,000 swaps | p50 ms | p95 ms | Mean in swaps over 1 s (153) | Mean in the rest |
| ----------------------------- | ------ | ------ | ---------------------------- | ---------------- |
| Marker to published           | 470    | 647    | 740                          | 465              |
| Published to worker answer    | 13     | 29     | 27                           | 15               |
| Worker to service answer      | 27     | 63     | 62                           | 30               |
| Service to interactive panel  | 195    | 296    | 331                          | 199              |

Publication dominates, followed by loading and clicking the panel. Inside publication, the
host's own reload log (the last 41 or so reloads of each run, 1,640 in all) shows p50 / p95 of
195 / 274 ms for the switch, with service preparation 192 / 265 and worker preparation
151 / 238 running in parallel and panel preflight 7 / 26. Subtracting that and the 40 ms
debounce from publication leaves roughly 235 ms at p50 that nothing times separately: watcher
delivery, rediscovery and hashing, and notification. That split is inferred, not measured.

### What would close it

Any one of these, chosen by the owner:

1. Name the reference Mac and run the swap spec there with a packaged build.
2. Accept the observed virtual-runner figures, or change the target, and record the decision.
3. Keep the target and shorten publication, after timing its unlogged part.
