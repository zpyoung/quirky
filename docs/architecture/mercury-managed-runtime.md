# Mercury M04: managed runtime install and owner supervision

**This build pins signed Mercury 0.3.1.** `MERCURY_QUALIFIED_RELEASE` in [`mercury-qualified-release.ts`](../../src/main/mercury/mercury-qualified-release.ts) is the fork release [quirky-mercury-0.3.1-9e6366c81e76](https://github.com/zpyoung/mercury-hermes-rust-rewrite/releases/tag/quirky-mercury-0.3.1-9e6366c81e76), built from fork commit `9e6366c`, signed by team `89BDXMGPG6` and notarized. Settings offers it on Apple silicon Macs and reports "Mercury runs only on Apple silicon Macs" everywhere else. Installing it doesn’t switch an existing Avatar from Claude or grant permission to spend. No unsigned path exists: the install validator, the launch verifier and the manifest parser all refuse anything that isn't the signed release this build pins.

This record is for whoever pins the next signed release or changes how owners run. The qualification evidence for the gateway itself is in [`mercury-gateway-qualification.md`](./mercury-gateway-qualification.md).

## Pinning a signed release

The pin is a reviewed source constant, never a "latest" lookup. To turn Mercury on:

1. Run the signing workflow ([`mercury-runtime-release.yml`](../../.github/workflows/mercury-runtime-release.yml)) on a qualified fork build. It writes `mercury-manifest.json` (`kind: quirky-mercury-runtime`) with the signed binary's digest, team ID, identifier and notarization.
2. Set `QUALIFIED_RELEASE` to `{tag, manifest}`, where `manifest` is that detached manifest verbatim.
3. Land it with the release's evidence. `parseMercuryQualifiedRelease` drops a malformed or incoherent constant, which leaves Mercury unavailable rather than half trusted.

A release is offered only when every one of these holds on the host (`mercuryIncompatibility`):

- Apple silicon
- Quirky at or above `minimumQuirkyBuild`
- wire contract `hermes-gateway-v1`
- `execution-policy-v1` required, with version 1
- `unsupportedCapabilities` lists all nine refusals in `MERCURY_REFUSED_CAPABILITIES`: the seven Python and plugin-update paths, plus `reliquary_memory` and `unmetered_skill_drafting`, which call models outside a granted turn. Extra refusals are allowed, since they only narrow the build.
- a profile schema range that opens Quirky's store (schema 1)

## What install and launch prove

Install downloads the archive from the fork's immutable release asset into staging. The manifest's archive digest is the authority, not the URL. Before activation it checks:

- the exact file set, sizes and digests the manifest lists
- `codesign --strict` against the pinned Developer ID team and identifier, hardened runtime, no entitlements
- the notarization ticket
- `--build-info`, run with an empty environment, reports the policy and exactly the refused capabilities the manifest declares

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

Readiness also records what the owner offers, as `lease.runtime` (`negotiateMercuryRuntime`). It keeps only the capabilities in `MERCURY_RUNTIME_CAPABILITIES`, and only when their `runtime.describe` member agrees. `mcp-session-binding-v1` needs `mcp_session_binding` at version 1 with its headers, and `quirky-spend-grant-v1` needs `budget` at version 1 in `off` or `hard` mode. Unknown names, and known names with a contradicting member, land in `ignored` and are never used. So an older owner just offers less, and a newer one can't get Quirky to rely on behaviour it hasn't qualified.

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

## Changing Avatar’s Mercury provider

Open Avatar settings on the computer running Avatar. Install Mercury 0.3.1 to choose among [all 12 connections](../quirk/specs/2026-12-15-avatar-mercury-providers/logic.md#one-active-connection-per-avatar). Hosts running 0.3.0 keep their Anthropic connection until updated. Bot settings don’t change.

Choose a provider and explicitly select an existing account, sign in or supply its key. For a custom endpoint, enter the URL and how it bills. Pick a model or enter its exact ID if the route is known. Review the destination before confirming. Switching waits until Avatar is idle and starts a fresh chat unless you choose to share history. Review held messages before sending them to the new destination.

Each connection keeps its own credentials until disconnected. If sign-in expires, reconnect and retry the message yourself. If the provider reports a quota limit, Avatar stops on that account rather than switching to a paid fallback.

## Remote hosts and mixed versions

Settings shows Mercury per execution host, under the Avatar section. A host that doesn't list the `mercury-runtime.v1` capability is shown as unable to run Mercury, so a newer client never sends `managedRuntime.*` for Mercury to an older host.

The migration follows the same rule with `mercury-migration.v1`. A host without it keeps each profile's own engine control and no migration panel, and a newer host refuses an older client's `mercuryProfiles.setEngine` to Mercury until the host joins the preview. A phone reads the migration and may decline it or move everything back to Claude. The move to Mercury itself, keys and consent stay on the computer. Folder workspaces aren't affected, because a supervisor's home and its Mercury store don't depend on a git worktree.

## Verifying changes

The unit suites in `src/main/mercury/` run on every PR. [`mercury-real-owner.yml`](../../.github/workflows/mercury-real-owner.yml) also runs the real-owner suites on one Apple silicon runner when Mercury or its dependencies change. Each build has a pin in [`tests/tools/mercury-real-owner/`](../../tests/tools/mercury-real-owner/) naming its fork run and artifact. [`fetch-qualified-gateway.sh`](../../tests/tools/mercury-real-owner/fetch-qualified-gateway.sh) fetches each build once and checks four digests: the archive, detached manifest, binary and the `mercury-build.json` record the signing workflow cites.

`mercury-owner-real-gateway.test.ts` runs in isolation against the legacy and combined builds, one run each. It checks the refusals and capabilities in each pin, and covers:

- readiness and the negotiated capabilities
- a socket path past the `sun_path` limit
- parent death
- through the manager, for a build with all nine refusals: one owner per identity, held work, idle reclaim and crash bounds. A build missing any must instead be refused with `refused-capabilities` before anything launches.
- quit drain
- the policy and refusal probe, and signature refusal

Each supervision run measures startup and idle resources against the M01 scale baseline. The workflow keeps those measurements, the per-build hashes and tested commits, the two supervision reports and the integration report for 90 days as `mercury-real-owner-evidence`.

[`mercury-real-owner-rebuild.yml`](../../.github/workflows/mercury-real-owner-rebuild.yml) independently rebuilds the legacy and combined pins from source. It checks the same digests and uploads them as `mercury-rebuild-digests-<generation>`, so an artifact and a rebuild can be compared byte for byte.

`combined` (`combined-unsigned-gateway.json`, fork `9e6366c`) has all nine refusals and is the build used for signing. The workflow requires its retained artifact and never substitutes a rebuild. Its pin declares `managerLifecycle: true`, so its run must prove the manager lifecycle. A pin's `managerLifecycle` has to match whether its build has every refusal, so no pin can skip that proof or claim it falsely.

`legacy` (`qualified-unsigned-gateway.json`, fork `3ad0896`) stays as a passing case for consumers of that pin. It runs in `auto` mode, which rebuilds once its artifact expires. It lacks `reliquary_memory` and `unmetered_skill_drafting`, so it could never be installed even if signed, and its run proves only the direct owner and the manager's refusal. Manager lifecycle proof comes from the combined build. Every pinned build is unsigned and test-only: the manager there gets a stand-in manifest and a digest-only verifier, and the production parser refuses its manifest (`mercury-runtime-release.test.ts`).

The same workflow runs the session, profile, tool, memory and skill suites against the combined build through the manager. They use `testManifest` from [`mercury-real-gateway-inputs.ts`](../../src/main/mercury/__fixtures__/mercury-real-gateway-inputs.ts), so they don't depend on which signed release Quirky pins. The [tool suite](./mercury-quirky-tools.md#verifying-changes) also checks direct launches and manager refusal on the legacy and paired builds. The paired build (`paired-session-binding-gateway.json`) requires its retained artifact. Each real integration suite must report at least one case and pass every case.

### The signed release

[`mercury-signed-install.yml`](../../.github/workflows/mercury-signed-install.yml) runs on pull requests that change the signed release pin or harness, and on manual dispatch. It runs on `macos-15` with read-only contents and no secrets. It runs `mercury-signed-release.test.ts` with `MERCURY_SIGNED_LANE=1` and fails unless every case ran and passed. Elsewhere the file skips.

The harness is `installSignedMercury()` in `src/main/mercury/__fixtures__/mercury-signed-install.ts`. It installs the pinned release from its public fork release assets through the product installer, the same path Settings takes, then verifies it as a launch would. `SIGNED_EXPECTATIONS` holds what Quirky requires of any signed build, taken from Quirky's own constants rather than from the build. Suites that need the signed binary call the harness. They never use a pin file, the fetch script or a stand-in manifest.

The cases are:

- install, notarization included, and the release's own `mercury-manifest.json` asset equal to the constant
- refusal of an archive altered in transit, and of an installed binary changed after install
- an owner with every capability Quirky negotiates
- a store reopening on its remembered signed manifest when nothing is pinned, and refusing to reopen without one
- a failed upgrade that leaves the working install, the profile's data and its store record unchanged
- refusal, before any launch, of the signed manifest with one of the nine refusals removed
- startup and idle use held to the M01 scale baseline (`results.json`): an Avatar and five active Bots holding work open, two racing Avatar starts sharing one owner, twenty dormant profiles with no process, and released Bots reclaimed while the held Avatar keeps running

They upload their evidence as `mercury-signed-install-evidence`.

Only one signed release exists so far. The failed upgrade therefore uses the pinned release relabelled with the next patch version and altered in transit, and the evidence says so. Rollback between two signed releases stays unverified until a second one is published.
