# macOS terminal permissions across updates

Read this before changing how the packaged macOS terminal daemon is launched, copied or cleaned
up, or before treating a missing executable as a permission denial. Background: issue
[#13921](https://github.com/stablyai/orca/issues/13921); the signed native evidence is in PR #25848.

## Why a signed copy started by launchd

A daemon forked from the app runs as `Quirky Helper` and macOS charges its privacy access to the app
at its original path. While an update replaces that path, a daemon that first touches a protected
file is denied, and the denial persists after the new bundle arrives even though System Settings
still shows the grant. A missing executable alone does not cause it: a daemon that already read
protected files keeps working after its old executable is deleted.

So a packaged macOS GUI app starts its daemon from a private copy that the updater never touches:

- Each packaged macOS app ships `Contents/Helpers/Quirky Agents.app` (about 124 MiB). It contains
  the pinned Node from `src/shared/node-runtime-pin.ts`, the daemon JS, node-pty and the native
  Rust terminal host. Both executables retain the `quirky-terminal-host` name in their existing
  locations. `config/scripts/macos-terminal-host-bundle.cjs` builds and signs it in `afterPack`
  and boots it through one PTY round trip. Release signing preserves the nested signature and
  includes the helper in the enclosing app's notarization.
- `macos-daemon-bundle.ts` keeps one copy per helper build, named by the helper's CDHash, at
  `userData/daemon-host/macos/terminal-host-<cdhash>/app.noindex/Quirky Agents.app`. It reads the
  helper from the bundle the running main process executes from, never the updater's replacement.
  A present copy is reused as is. Otherwise the helper is cloned into a `.staging-<pid>-*` sibling,
  checked against the running app's signing requirement with the Agents identifier substituted,
  and published with one `rename`. A legacy `Quirky Terminal Host.app` copy stays at its original
  path and retains the desktop's signing identity. An app without a usable signed helper falls
  back to the fork.
- `macos-daemon-launchd.ts` runs the copy's Node on the copy's `daemon-entry.js` as a
  non-persistent launchd job, independent of the UI process's replaceable path. The label is
  fixed per profile and protocol (`com.zpyoung.quirky.terminal.<profile hash>.v<protocol>`).
  Before bootstrap a stopped job with that label is booted out.
  A running job gets a bounded wait for shutdown and launchd retirement;
  a job still running afterward gets the retired-service recovery below for this protocol's label
  only, and stays fatal unless that recovery releases it; an unreadable job is fatal. `--entry-path` stays the installed
  app's entry, which the replacement preflight compares. The job file is 0600 and deleted right
  after bootstrap, because the environment may hold credentials. It sets
  `AssociatedBundleIdentifiers` to the running desktop's bundle ID, which is how a launchd job
  not installed through SMAppService names the app it belongs to for Local Network access.
  Readiness is the normal authenticated handshake, fenced by the launch nonce.

Node servers, SSH hosts, unpackaged builds, Linux and Windows keep the fork launcher. Adopting an
existing daemon never copies.

Only Developer ID builds exercise the helper path in practice. An ad hoc app requirement is tied
to the desktop's code hash rather than a signed app ID, so local ad hoc builds fall back to the fork.

## Quirky Agents privacy grants

Agents uses `<desktop bundle ID>.agents`. Builds with distinct desktop IDs get distinct helper
IDs; updates to the same install keep its ID. The desktop's grants don't transfer to the new
helper identity. macOS may ask for protected folder access again, and users who need Full Disk
Access for newly started terminals must add `Contents/Helpers/Quirky Agents.app` from the
installed Quirky bundle to Full Disk Access. Running daemons from before the rename keep their
original identity and grants.

This follows the Electrobun fork's [signing order](https://github.com/zpyoung/electrobun/blob/v2.0.5-quirky.2/docs/src/content/docs/electrobun/guides/code-signing.mdx)
without changing the [desktop update identity](https://github.com/zpyoung/electrobun/blob/v2.0.5-quirky.2/docs/src/content/docs/electrobun/guides/updates.mdx).
The current desktop still uses electron-builder. If packaging moves to Hutch, derive the ID
from the effective wrapper's `CFBundleIdentifier` before it is signed, not from an artifact name
or an added channel suffix.

## macOS floor

The helper's Node declares `LC_BUILD_VERSION minos 13.5`, which is also the helper's
`LSMinimumSystemVersion` and `NODE_RUNTIME_DARWIN_MINIMUM_OS`. Packaging fails if a Node pin bump
changes it. Below 13.5 the launcher returns before copying and the fork runs, so those Macs keep the
pre-#25848 behaviour; Quirky itself still supports macOS 12.0.

## First launch

macOS takes about 1 s the first time a binary runs from a new path, so the first daemon of each
build starts that much slower; later daemons reuse the copy and pay nothing. During that first exec
the daemon's `/usr/bin/login` preflight can time out, and that one shell is spawned directly.

## Security

The helper is a signed "run any JS as Quirky" binary: it honours `NODE_OPTIONS` and any script path,
and Electron's fuses do not apply to it. Quirky's own binary already allows the same, because its
RunAsNode fuse is enabled, so the helper adds no new exposure.

## Fallback states

`launchMacDaemonFromStableBundle` returns null, and the launcher forks, only when no job from the
attempt can still claim the endpoint. It logs one `[daemon] macOS terminal host fallback reason=<…>`
line with `MacStableLaunchFallbackReason`: `prepare-failed` (helper, copy, signature or job file),
`deadline`, `bootstrap-refused` (launchd refused the job and it is absent), `exited-before-ready`
(the job stopped before answering), or `endpoint-taken` (another daemon owns the endpoint, which
the fork path then adopts normally). After `bootstrap-refused` or `exited-before-ready` the copy is
deleted if unused, so the next launch re-copies it. A timed-out bootstrap, or a job still running or
unreadable, throws: forking beside it could split the endpoint.

The stable attempt must hand off by `MAC_STABLE_LAUNCH_HANDOFF_MS` after the launch starts, so the
fork's own readiness wait and adapter install still fit the 60 s startup PTY gate. Preparation
shares one abort signal that ends early enough for bootstrap and the job's readiness wait to fit
too. A fallback after the handoff deadline throws instead of forking a daemon that would arrive
after the app has moved to local PTYs.

## Cleanup rule

After publishing or reusing the current copy, each launch starts one background collection (one at
a time per process). It deletes every other entry under `daemon-host/macos/`, older copies and
crashed staging dirs, once `lsof +D` over it reports no process. `lsof +D` exits 1 even when it
lists users, so only empty stdout counts as unused; any timeout, stderr, truncated output or other
exit code keeps the copy. Nothing else can run a non-current copy: only this app launches daemons,
and only from the current copy. Staging dirs named with this process's pid are skipped, since they
may still be copying.

## LaunchServices and Spotlight

The helper declares no links, documents or types, and sets `LSUIElement`. Copies sit in a
`.noindex` folder, which Spotlight skips, and Quirky never registers them. Starting the daemon through
launchd leaves no record, but another process running the copy's executable directly can make
macOS register it, so retirement runs `lsregister -u` on the bundle before deleting it.

Terminal processes' responsible process is the helper, and macOS Local Network privacy maps a
responsible process to an app by its main executable's `LC_UUID` (TN3179). Stock Node's UUID is
shared by every install of that Node build, so with it Quirky's terminals and any other program on
that Node shared Local Network decisions in both directions, and LAN access was blocked while System
Settings showed Quirky allowed.

The old helper shared Quirky's ID and therefore had to share the desktop's UUID to avoid replacing
the cached UUID for that ID. Agents has its own ID and UUID, derived from that ID, its executable
name and CPU type. It stays stable across releases without colliding with the desktop or another
install's helper. Do not register copies explicitly (`lsregister -f` or `LSRegisterURL`).

## Rollback

To turn this off, make `launchMacDaemonFromStableBundle` (`macos-daemon-launchd.ts`) return `null`
right after its platform checks: every launch then takes the fork path. Copy-launched daemons that
are still running are adopted as usual. Copies are only deleted by the collection, so keep it running
there (`retireOtherMacDaemonCopies(root, '')`) until no copy-launched daemon can remain; each copy
keeps about 124 MiB.

## Existing sessions and status

RPC and signal shutdown share a five-second process-exit deadline, armed before terminal teardown.
A stalled teardown must not leave the endpoint retired while the launchd job stays alive forever.

An explicit, untargeted Restart also recovers signed-helper jobs left by older builds after they
retired their PID record and endpoint but failed to exit. Recovery uses exact launchd labels and
arguments for this profile, ignores newer protocols, and preserves live or unreadable endpoints
and services still publishing a PID record. It verifies descendant exits before killing the old
root and releasing its label. A failed recovery is logged without blocking the current daemon's
restart. A launch runs the same recovery only for the current protocol's label, and only once that
label still blocks bootstrap after the retirement wait (#29361); otherwise the label refused every
new terminal until a manual Restart. Node/SSH hosts do not perform GUI-service recovery.

Running old daemons keep their terminals; settings reports app and terminal-host Full Disk Access
separately, and a denied terminal is recovered by closing it or restarting the daemon. The packaging
hook also gives the main bundle and every Helper the Desktop, Documents and Downloads descriptions,
because the fork fallback still hosts terminals in `Quirky Helper`.
