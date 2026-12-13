# Mercury M04: managed runtime install and owner supervision

**Mercury can't be installed from this build.** `MERCURY_QUALIFIED_RELEASE` in [`mercury-qualified-release.ts`](../../src/main/mercury/mercury-qualified-release.ts) is `null`, so Settings reports "No signed Mercury release is qualified for this Quirky build yet" and Claude stays the Avatar runtime. No unsigned path exists: the install validator, the launch verifier and the manifest parser all refuse anything that isn't the signed release this build pins.

This record is for whoever pins the first signed release or changes how owners run. The qualification evidence for the gateway itself is in [`mercury-gateway-qualification.md`](./mercury-gateway-qualification.md).

## Pinning a signed release

The pin is a reviewed source constant, never a "latest" lookup. To turn Mercury on:

1. Run the signing workflow ([`mercury-runtime-release.yml`](../../.github/workflows/mercury-runtime-release.yml)) on a qualified fork build. It writes `mercury-manifest.json` (`kind: quirky-mercury-runtime`) with the signed binary's digest, team ID, identifier and notarization.
2. Set `QUALIFIED_RELEASE` to `{tag, manifest}`, where `manifest` is that detached manifest verbatim.
3. Land it with the release's evidence. `parseMercuryQualifiedRelease` drops a malformed or incoherent constant, which leaves Mercury unavailable rather than half trusted.

A release is offered only when every one of these holds on the host (`mercuryIncompatibility`): Apple silicon, Quirky at or above `minimumQuirkyBuild`, wire contract `hermes-gateway-v1`, `execution-policy-v1` required with version 1, and a profile schema range that opens Quirky's store (schema 1).

## What install and launch prove

Install downloads the archive from the fork's immutable release asset into staging. The manifest's archive digest is the authority, not the URL. Before activation it checks:

- the exact file set, sizes and digests the manifest lists
- `codesign --strict` against the pinned Developer ID team and identifier, hardened runtime, no entitlements
- the notarization ticket
- `--build-info`, run with an empty environment, reports the policy the manifest declares

A failed install keeps the previous release. Every launch rechecks the files and the local signature once per release folder per run, and again whenever the binary's inode, size or mtime changes.

## Owner lifecycle

There's at most one owner per execution host, Quirky profile, role and Bot ID, and it starts only when something acquires it. Concurrent acquires share one start, and a file lock stops two Quirky processes activating the same profile. A profile whose control socket still answers is reported in use and left untouched, because Quirky can't authenticate its pid.

An owner runs `gateway run --host 127.0.0.1 --port 0 --data-dir <profile> --require-execution-policy --host-key-stdin --parent-lifetime-stdin --parent-grace-seconds 15`. It gets its own `HOME`, `TMPDIR` and system `PATH`, and no provider credential. When `<profile>/gateway.sock` is too long to bind, the owner binds its control socket under `TMPDIR` instead, so a profile that deep gets a fresh private temp folder under the user's temp folder, which Quirky removes once that owner exits. The host key is the first stdin line and stdin stays open, so if Quirky dies the owner drains and exits by itself.

An owner is ready only when all of these hold:

- the startup record names a `127.0.0.1` port
- the private control socket, asked without the key, identifies this child's pid, profile and `ready` state
- the host key mints a ticket for that instance
- `runtime.describe` on the ticketed socket reports `execution-policy-v1` required

Liveness alone never counts. After readiness the host key goes only to the socket pinned at launch.

Lifecycle bounds (defaults in [`mercury-runtime-manager.ts`](../../src/main/mercury/mercury-runtime-manager.ts)):

| Event            | Behaviour                                                                                                   |
| ---------------- | ----------------------------------------------------------------------------------------------------------- |
| Startup          | 15 s per attempt, 2 attempts                                                                                |
| Crash loop       | 3 unexpected exits in 5 minutes stops restarts until Repair                                                 |
| Idle             | Reclaimed after 10 minutes with no holds. A closed view releases its lease, but a held turn keeps the owner |
| Upgrade, removal | Owners drain (15 s grace), then the files change. An unconfirmed stop leaves the files alone                |
| Quit             | Every owner drains within 12 s. Persisted admissions stay in the store for the next owner to reconcile      |

## Store upgrades and rollback

Each profile records the newest store schema a release opened and which release ran it (`quirky-store.json`). Before a release with a newer schema opens a store, Quirky snapshots it. A release never opens a store a newer release upgraded. If the new release can't become ready, Quirky restores the snapshot and starts the release that profile last ran, provided its manifest was kept and it can open the store.

## Rollout and migration

**Nothing moves to Mercury from this build.** A move needs four things on the host, all checked in main by [`MercuryMigrationCoordinator`](../../src/main/mercury/mercury-migration-coordinator.ts):

- the signed release this build pins, compatible with the host (see above)
- an owner approval of that exact release, the reviewed constant in [`mercury-rollout-approval.ts`](../../src/main/mercury/mercury-rollout-approval.ts). It's `null` until the owner approves a qualified release, and it names the release tag, a stage and a link to the owner's written decision. A mismatched or malformed approval counts for nothing.
- the runtime installed and verified on that host
- each profile's own API key and current consent to API charges

The stage decides who is offered the move. In `preview`, only a host whose owner turned on **Try Mercury (preview)** may choose Mercury, per profile or for everything at once. In `default`, every host is offered the migration. You can decline it, and Quirky then stops offering it. Profiles created after you migrate start on Mercury, so a new bot is blocked until it has its own key and consent. It never runs on Claude instead.

A migration run moves the Avatar and every bot as one journaled step (`mercury-migration.json`, beside the profile registry):

- A supervisor switches only when it has no turn running, queued or waiting on you. A busy one stays where it is and is reported, and so is one that is blocked or wasn't in the plan you reviewed.
- Each step is written before the next, so a run cut short by a crash or a quit comes back as interrupted. It's never finished or repeated on its own. Running the migration again continues it.
- Claude settings, Claude conversations (the Avatar's kept session, a bot's retired chats) and worker ACP configurations are never written.

Moving back to Claude needs none of the gates, so a bad upgrade can always be left. A Mercury turn still running stays on Mercury unless you choose to stop it. Turns that hadn't settled stay in that profile's store, counted in the run as ambiguous, for the next owner to reconcile; they're never replayed into Claude. The profile keeps its key, consent and store. An unreadable registry or migration record is renamed aside, never deleted, so recovery doesn't depend on reading it. A fresh registry gets a new host scope, which leaves every old store and sealed key on disk under the scope it had.

`mercuryMigration.diagnostics` returns a record you can share. It holds the Quirky version, the pinned and installed releases, a digest of the host's Mercury capabilities and required policy, the stage, the decision, per-profile digests and reason codes, each run by correlation ID, and recovery steps. It holds no key, key fingerprint, display name, prompt or path.

Making Mercury the default runtime is a separate decision from removing the Claude supervisor path. This record covers only the first. Rollback stays until the owner records the second.

## Remote hosts and mixed versions

Settings shows Mercury per execution host, under the Avatar section. A host that doesn't list the `mercury-runtime.v1` capability is shown as unable to run Mercury, so a newer client never sends `managedRuntime.*` for Mercury to an older host.

The migration follows the same rule with `mercury-migration.v1`. A host without it keeps each profile's own engine control and no migration panel, and a newer host refuses an older client's `mercuryProfiles.setEngine` to Mercury until the host joins the preview. A phone reads the migration and may decline it or move everything back to Claude. The move to Mercury itself, keys and consent stay on the computer. Folder workspaces aren't affected, because a supervisor's home and its Mercury store don't depend on a git worktree.

## Verifying changes

The unit suites in `src/main/mercury/` run on every PR. Changes under `src/main/mercury/` also run [`mercury-real-owner.yml`](../../.github/workflows/mercury-real-owner.yml) on `macos-15`. That workflow fetches the qualified #996 build named in [`qualified-unsigned-gateway.json`](../../tests/tools/mercury-real-owner/qualified-unsigned-gateway.json) by run and artifact, and checks four digests (archive, detached manifest, binary and the `mercury-build.json` record the signing workflow cites) before it runs `mercury-owner-real-gateway.test.ts` against it. The suite covers readiness, a socket path past the `sun_path` limit, parent death, one owner per identity, held work, idle reclaim, crash bounds, quit drain, the policy probe and signature refusal. It also measures startup and idle resources against the M01 scale baseline, and uploads them as `mercury-real-owner-evidence`. While the fork retains that artifact the workflow downloads it. After that, it rebuilds the pinned fork commit with the fork's reproducible build and holds it to the same digests. [`mercury-real-owner-rebuild.yml`](../../.github/workflows/mercury-real-owner-rebuild.yml) proves that rebuild on PRs that change the pin or the fetch script. That build is unsigned and test-only: the manager there gets a stand-in manifest and a digest-only verifier, and the production parser refuses its manifest (`mercury-runtime-release.test.ts`).
