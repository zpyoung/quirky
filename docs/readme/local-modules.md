# Develop with local modules

Use one installed desktop build on your Mac to try source edits from several local worktrees. An
override replaces a source file wherever the desktop renderer imports it. Files you haven't
selected still come from the installed build, even if your checkout has edits to them.

Every save is classified into a route, from a silent in-place refresh up to an isolated build, and
the guide below says which route each kind of edit takes, what that route resets, and who approves
it. Start with [How a save becomes a plan](#how-a-save-becomes-a-plan) if you only need to know
why a change didn't apply by itself.

## Enable local development

Open **Settings → Developer → Local modules** and choose **Enable local development**, or run
`quirky dev mode on`. The Settings page says the same thing in both directions: enabling or
disabling reloads the desktop windows, and the host checks for unsaved work first. A native
dialog then asks you to confirm with **Enable and Reload** or **Disable and Reload**. The open
windows switch renderers once without restarting the app. Attaching an override never triggers
that switch.

Launch with the flag instead and you skip the reload. Quit the app first, then:

```sh
open -a Quirky --args --local-modules
```

That opts the new launch into local development before any window has live work to protect.
`--no-local-modules` does the opposite for that launch, and Quirky refuses to enable local
development until you restart without it.

### Why a mode switch can be refused

Switching renderers reloads each desktop window, so anything that only exists in the current
page disappears. The host asks every open window about that before it shows the confirmation
dialog, and again after you confirm, once window state has been checkpointed for the reload.
If a window reports a blocker at either check, the switch stops, no window reloads, and you
get the reasons. Input is held only during that short checkpoint, not while you are deciding
in the dialog.

In the main window, live work blocks the switch. Park or close live terminals and let pending
terminal launches finish, because a running shell and anything it spawned live in the old
renderer. Finish or park active agent sessions, including ones with a send still going out.
Close browser tabs, since reloading would discard the live page contents. The same check also
stops for unsaved editor changes and editor drafts, window preferences that have not finished
saving, unsaved settings, and drafts it cannot checkpoint safely: an inline editor or composer
with text in it, a new workspace draft, an unsaved commit message, or a chat draft or launch
prompt that has not saved yet. An open dialog, text composition in progress, and workspace or
UI state that is not ready to save block the switch too. Auxiliary windows run a shorter check
(they mirror the workspace rather than owning it), but an open dialog, active text composition,
a Dashboard terminal preview in a popout, or a running Space scan can still hold one up.

So if you hit a refusal, read it as a list of what to park, finish, save, or close, then retry.
Saving compatible edits while you stay in local development mode is a different path. Those
saves apply in place and never reload the window, so live terminals, agent sessions, and
browser tabs keep running through them.

Use the CLI that came with the desktop build. If `quirky` isn't on your path in an external
terminal, enable **Shell command** under **Settings → General**.

## Attach two worktrees

Run these from the respective worktree roots:

```sh
# Worktree A
quirky dev preview ./src/renderer/src/components/sidebar/SidebarFilter.tsx
quirky dev attach ./src/renderer/src/components/sidebar/SidebarFilter.tsx

# Worktree B
quirky dev attach ./src/renderer/src/components/sidebar/FilterToggleRow.tsx
quirky dev status --json
```

Review each native approval prompt. It grants the running profile permission to execute trusted
application code from the selected paths. Anyone who can write those files can change what runs
with access to your app data, including on future saves. Approve only folders whose writers you
trust. Neither the CLI nor the Settings page can grant approval, and grants don't survive restart.

With at least two repositories added, open the Workspace board's filter and type a project query.
In A, append ` (A)` after the translated **Projects** heading. In B, append ` (B)` after `{label}`.
Save both files. The two edits can appear in the same open menu without clearing the search. The
row also changes in Workspace options because both menus import the same module.

Select a file, a directory subtree, or a quoted glob. Without `--root`, paths are relative to the
current directory inside the enclosing checkout. Pass `--root` to select another local folder,
including a non-Git folder with the same `src/` layout. Paths are then relative to that root:

```sh
quirky dev preview 'src/renderer/src/components/settings/**/*.tsx' --root "$HOME/src/quirky-settings"
```

In **Local modules**, enter a **Source root** and **Module selection**, then choose **Preview
selection**. Review the matches, affected importers and conflicts before choosing **Request
approval**. A directory or glob also covers future matching files.

The CLI looks for the active profile by default. Pass `--instance desktop-<pid>` to target a
specific desktop instance running under your macOS account, including one from another profile.
If several instances match, the CLI won't dispatch the command until you choose one.

## How a save becomes a plan

Compatible edits apply on their own, and everything else waits as a staged plan until you pick a
route and approve it natively. After each build the installed app compares your changed modules
with what is live and sorts every connected set of changes into one route. The cheapest route that
is safe wins, and the plan's route is the most disruptive of its groups.

| Route                                      | Taken when                                                                                                                                                                    | What it resets                                                                                                           | Approval                                          |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| Refresh in place                           | A renderer component or helper changes and nothing it reaches runs at startup                                                                                                 | Nothing. Live terminals, agent sessions and browser tabs keep running, and component state is preserved                  | None                                              |
| Remount (**Apply with reset** in Settings) | A component's hook signature changed, so React cannot keep its state                                                                                                          | State inside the listed views, including unsaved drafts there                                                            | Reset state                                       |
| Replace service                            | The change is a worker the installed host routes (see [services](#know-what-stays-in-the-host))                                                                               | Requests in flight to the old worker finish on it; new requests use the new one                                          | None for pure services, otherwise privileged code |
| Reload windows                             | The change reaches a module that runs at startup, or one that also loads through a loader variant such as `?worker`                                                           | The whole document of each affected window: store, terminals, agent sessions, editor models, drafts and browser contents | Reset state and reload windows                    |
| Isolated build                             | The change is outside the renderer (main, preload, CLI, mobile, native, web), a worker the host doesn't route, or startup code a window boot can't evaluate from local source | Nothing in the running app; it builds and launches a separate app                                                        | Privileged code                                   |
| Blocked                                    | The modules can't be linked, for example a missing export or an unresolved dependency                                                                                         | Nothing applies; the binding shows a diagnostic with the import chain                                                    | Not applicable, fix the source and save again     |

The default automatic policy applies compatible changes only. A plan is automatic when every group
is a refresh, or a service replacement where every service is pure, meaning its worker needs no
host resources. Both services the installed app routes today are pure, so editing them applies on
save. When a binding mixes compatible and incompatible edits, the compatible groups publish right
away and the rest are staged, so one risky file never holds back its neighbours.

A group lists the import chain that forced its route (the shortest one first, then every other
blocking chain), the window entries it affects (main, pop-out, space), the state at risk and the
other routes proven safe for it. `remount` can fall back to reload windows or an isolated build,
and the other two can fall back to an isolated build. Keeping the current version is always
allowed. A staged plan appears as `plan` in `quirky dev status --json` and in the binding's row in
Settings. A newer save replaces it with a fresh plan.

Hook changes are the usual cause of a remount, and a module with top-level effects is the usual
cause of a reload. When you can't tell why a file got its route, use `quirky dev explain`.

## Inspect and apply plans from the CLI

`quirky dev explain` answers "what would happen if I edit this file" before you edit it, and `plan`
and `apply` drive a staged change. None of them can approve anything: the CLI only requests, and
the desktop app shows its own native prompt for the consent the plan lists.

```sh
# what route does an edit to this file take?
quirky dev explain ./src/renderer/src/components/sidebar/SidebarFilter.tsx

# the exact plan staged for a binding, including its plan ID
quirky dev plan <binding-id> --json

# apply it through its own route, or through a less disruptive one it lists
quirky dev apply <plan-id>
quirky dev apply <plan-id> --route reload-windows
```

`explain` reports the module's target process, its classification in the installed build with the
source line that caused it, how many modules import it, the route a compatible edit takes, the
shortest chain that forced that route, and the window entries that evaluate it. It also works for
host-only paths that a selection can't cover, so you can check a main-process file before you try
to override it. Without `--root`, the path is relative to the current directory.

`apply` takes the 64-character plan ID from `plan` or `status`. `--route` must be the plan's own
route or one of the alternatives every deciding group allows, otherwise the command says which
routes remain. The host checks the affected windows for unsaved work before the prompt and again
after it, and refuses with the blockers if a window can't release its state. A route the installed
build can't run yet is reported as unavailable and leaves the current version in place.

## Choose a route in Settings

Open **Settings → Developer → Local modules** and find the plan panel under the binding. It lists
each group with its reason, import chains, affected windows, services, state that may be lost and
the approvals needed. The buttons are the choices:

- **Keep current** hides the panel and applies nothing, so the running version stays. A newer save
  brings a new plan.
- **Apply with reset** takes the remount route.
- **Reload affected windows** takes the reload route.
- **Open isolated build** takes the isolated build route.
- **Replace service** appears for a worker plan that is not automatic.

Only routes the plan proves safe are offered. Choosing one sends the same `apply` request the CLI
sends, and the host shows a native dialog titled **Apply Local Module Change** with the route as
the confirm button and **Keep Current** as the default. The dialog names the reasons, the windows
and what can reset. Source trust is a separate prompt, so approving a folder never approves
disruption.

### Stale approvals

An approval belongs to one exact plan, and any change to its inputs voids it. The plan ID hashes
the installed build, the graph revision, every source digest and grant epoch, and the groups
themselves. The host recomputes the plan before the prompt, after you answer and again before it
commits. If bytes, ownership, dependencies, affected windows or state moved in between, or another
local module change was published, the apply is refused with a message such as `Plan <id> is
stale` and the reason. Run `quirky dev plan <binding-id>` or reopen Settings for the current plan
and approve that instead. Nothing from the old approval carries over.

## Write an override

A module has one owner. When A imports a module selected from B, A gets B's version. Otherwise it
gets the installed dependency, not A's unselected copy. Include new helpers in your selection and
import them from a reachable module. The app uses its installed package dependencies and compiler;
it won't load the checkout's `node_modules` or build config. Read the importer chain in a missing
export or package diagnostic to decide what else to bind or whether to update the app.

Worktrees can be on different commits. The installed build checks imports and required host
capabilities before applying edits, but you still need to check that the versions behave correctly
together. Keep top-level code free of subscriptions and writes. Compatible edits applied by a
save stay inside the mode you are already in. They swap the module in place without reloading
the window, so live terminals, agent sessions, and browser tabs are not disturbed, and
compatible component edits can preserve React state. Changing a component's hooks produces a
remount plan, and touching a module that runs at startup produces a reload plan. Neither applies
until you approve it. Style changes can reach other views through shared CSS. A named Tailwind
utility such as `@utility local-title` ships with its stylesheet, even when a different worktree
supplies the component that uses it. Functional definitions such as `@utility tab-*` require a rebuild.

### Keep stateful actions behind an installed owner

Try attaching [`terminal-quick-command-actions.ts`](../../src/renderer/src/store/slices/terminal-quick-command-actions.ts)
and editing the save-error message. The installed [quick-command slice](../../src/renderer/src/store/slices/terminal-quick-command-hosts.ts)
keeps the Zustand store, queues and revision counters. Attach the actions file, not the slice.
New calls use the new implementation; a pending save finishes through the same queue and isn't
replayed on the new version.

The same split holds for other stateful areas. Attach the replaceable actions file, never the
installed owner next to it:

- `settings-actions.ts` for settings updates.
- `worktrees-actions.ts` for worktree lookups.
- `tabs-actions.ts` for tab labels, colors and pins.
- `terminals-actions.ts` for terminal tab and pane titles.
- `editor-actions.ts` for the right sidebar.

All five live in `src/renderer/src/store/slices/`. Each installed owner keeps the store handles
and counters and registers the actions file by its repo-relative ID, as the quick-command slice
does.

For a new lifecycle, wire it into the installed build first. The owner calls
`createLocalModuleLifecycle(owner, localModuleLifecycle)`, registers the runtime once using
`registerState` with the implementation's repo-relative ID, and exposes stable actions via `bind`.
The replaceable file exports `localModuleLifecycle`. For example, an action module alongside the
quick-command actions could transfer a counter like this:

```ts
import type { LocalModuleLifecycle } from '../../../../shared/local-modules/lifecycle'

export const localModuleLifecycle: LocalModuleLifecycle<{ increment: () => number }, number> = {
  stateVersion: 1,
  decodeState(transfer) {
    if (transfer === undefined) {
      return 0
    }
    if (typeof transfer.value !== 'number') {
      throw new Error('Expected counter state')
    }
    return transfer.value
  },
  prepare(initialCount) {
    let count = initialCount
    return {
      actions: {
        increment: () => {
          count += 1
          return count
        }
      },
      snapshot: () => count
    }
  }
}
```

Keep the installed action names and `stateVersion`. Decode and migrate compatible snapshots without
side effects. In `prepare`, register cleanup immediately with `own(cleanup)` for any resource you
acquire. Return the whole promise from an async action so cleanup waits for in-flight calls. Use
`lease.isCurrent()` to fence revision-local results, not to skip settling a write. Detaching passes
current compatible state back to the installed implementation instead of restoring startup state.

### Know what stays in the host

Only backend workers explicitly routed by the installed host can be swapped, and the table of
routed services in [`services.ts`](../../src/shared/local-modules/services.ts) is the whole list.
Two are routed today, `fonts.list.v1` and `git.status.parse.v1`, and both are pure, so a save
applies automatically. The
[font-list worker](../../src/main/local-modules/font-list.worker.ts) exports only
`run(values: string[]): string[] | Promise<string[]>` with no runtime imports. New font requests
use the new worker; in-flight requests drain on the old one without replay. A worker the table
doesn't list can't be replaced in place, so it plans an isolated build. Preload, native bindings,
privileged IPC registration and Electron startup changes require a host build, which the isolated
build route provides without touching the installed app.

Local overrides can work with remote data, but their source and compiled code stay on the Mac.
If your change needs an RPC capability, declare its existing advertised name as a literal export,
for example `export const localModuleRequires = ['terminal.quick-commands.v1']`. An older or
unreachable server that can't supply it blocks the update for that window. Switching servers
rechecks the requirements. Attached Chat overrides use bundled Chat until detached, then restore
the signed provider selection. Paired web and mobile clients don't receive local overrides.

## Try main, preload, web and native changes in an isolated build

An isolated build is the route for any change the running app can't take, and it never changes the
running app. Quirky builds a second app from a baseline checkout plus your approved files, gives
it its own identity and profile, and launches it beside the installed one. The apply reports
success once the build finishes and the new app has been launched. Quit that app when you're done.

Local module code runs as trusted code with your user permissions in this app too. The build script
prints a warning to that effect: build untrusted code in a disposable VM, not here.

The baseline must match the installed build exactly:

- A Git checkout has to sit at the commit the installed app was built from, with no modified
  tracked file outside the files you selected. Create a separate worktree at that commit rather
  than reusing a working checkout. The desktop app uses the first approved source root, so that
  root needs to be at the installed commit. Otherwise the apply is refused and says so.
- A folder that isn't a Git checkout needs a per-file sha256 manifest of the installed sources
  (`--digest-manifest` on the script).
- The script runs from `config/scripts/local-modules-isolated-build.mjs` inside the baseline, so a
  baseline from a release that predates isolated builds is refused.

Before building, the script rereads every approved file and refuses if its bytes no longer match the
approved digest or if the path is a symlink. Save the file again and apply the new plan if that
happens. The output goes to `~/.quirky-builds/<first 12 characters of the plan ID>`, which must sit
outside Application Support and outside the baseline, and short enough for the profile's sockets.
Builds that run longer than 20 minutes are stopped.

The launched app is **Quirky Local Build**, with its own bundle ID ending in `.localbuild`, its own
profile directory under the output folder, its own ports and a trimmed environment with no
inherited `QUIRKY_*` state. It reports itself to the CLI as an isolated instance, which the
[local CLI build](#use-a-local-cli-build) check relies on.

### Dependency changes

If your overlay replaces the root `package.json` or `pnpm-lock.yaml`, the script compares them
with the installed release and refuses unless every change passes this policy:

- An added package must be pinned to an exact version and approved by `name` or `name@version`.
  The desktop app approves none by default, so additions are refused unless a plan carries an
  approval.
- Install scripts, native code and build toolchain changes (Vite, electron-vite, Rolldown,
  TypeScript, Oxc, electron-builder and similar) are never allowed. That includes changed
  lifecycle scripts and additions to `pnpm.onlyBuiltDependencies`.
- React, React DOM, Scheduler, Zustand and Electron must stay on the installed version and resolve
  once. No package may resolve to several versions in the new lockfile.

Revert both files if you didn't mean to change dependencies. The refusal lists each reason.

## Try a web client change

Changes under `src/renderer/src/web/` take the isolated build route, and a developer web session
serves the result without touching paired clients. The session is built to be hard to reach by
anything but you:

- The server binds only to `127.0.0.1` on an ephemeral port, and `localhost` isn't accepted as an
  origin. A request whose `Host` header isn't that exact origin is refused.
- Entry takes a one-time token in the URL. It is spent on first use or after a minute, and it
  becomes an `HttpOnly`, `SameSite=Strict` cookie that expires with the session. Open the entry URL
  in a temporary browser profile so nothing outlives it.
- The page lives on its own origin, with a Content-Security-Policy that allows scripts and styles
  only from itself and connections only to itself and the one host endpoint the session was paired
  with. Only `GET` and `HEAD` are served, and only from the built bundle.
- Paired web clients never reach it and it never shares their server. The session ends after 15
  minutes at most, or sooner if the plan goes stale or the app shuts down.
- If the host can't supply a capability your web code declares, only that session is refused, and
  the message names what is missing.

The route is implemented in `src/main/local-modules/dev-web/`. It builds the isolated source
with the web bundle and serves it without launching the desktop app.

## Try a mobile change on a development client

Mobile edits don't go through the desktop plan. Metro redirects selected files, in a development
client that can't be mistaken for the store build.

- Set `QUIRKY_MOBILE_LOCAL_MODULES_MANIFEST` to a manifest file when you start Metro. Each entry
  carries a repo-relative `id`, an absolute `root` and the file's sha256 `digest`. Metro fails
  loudly if any entry is rejected, and when it first resolves a file it fails if the bytes don't
  match the digest or the file escapes its root, instead of falling back silently to the installed
  copy.
- Only JS and TS files under `mobile/app`, `mobile/src` and `mobile/modules/*/src` can be
  overridden. `node_modules`, absolute paths and traversal are refused.
- Set `QUIRKY_MOBILE_VARIANT=local-dev` when you build the client. That produces **Quirky Local
  Dev** with its own bundle ID and package name (a `.localdev` suffix), its own URL scheme, its own
  runtime version, no update channel and no Google services file. A production update can't reach
  it, and its bundle can't reach production.
- Native sources (Swift, Kotlin, Objective-C, Java, C and C++, podspecs, Gradle and Xcode project
  files, anything under `ios/` or `android/`) are rejected with a native-rebuild message. Only a
  new development binary picks those up, so build and install one.

CI proves these properties with a real `expo export` in `mobile/local-modules/ci-export-proof.mjs`.

## Use a local CLI build

A local CLI build lets you run a changed `quirky` against an isolated instance without replacing
the installed command. It is always pinned to one instance and never lands on your `PATH`.

The build is described by a manifest with a build ID (a hash of the overlay digests and the installed
version), the protocols it speaks and a required `targetInstance`. Its wrapper is written to
`<output>/bin/quirky-local-<first 12 characters of the build ID>`. The writer refuses to touch the
installed CLI, any directory on `PATH`, or a file it didn't create.

Every command first checks the host with a read-only status call, and refuses if:

- `--instance` is given and differs from the build's target instance, or the host is some other
  instance.
- The host speaks a protocol the build doesn't.
- The host isn't an isolated development instance and you didn't name it with `--instance`. Naming
  it explicitly is how you deliberately aim a local build at another host.

Use the installed `quirky` for recovery. Commands without a manifest behave exactly as before.

### Build one

An isolated build produces the local CLI for you when the approved overlay changes anything under
`src/cli/`. Pass `--cli` to build it for any other overlay:

```sh
node config/scripts/local-modules-isolated-build.mjs --baseline <checkout> --overlay <overlay.json> \
  --out <dir> --plan <planId> --installed-commit <sha> --cli [--installed-cli <path>]
```

After the app build, the script compiles the CLI inside the materialized source (it runs
`config/scripts/build-cli.mjs` directly, because `pnpm run build:cli` also links a global command),
then writes `<out>/bin/quirky-local-<first 12 characters of the build ID>` and its manifest next to
it. The manifest records the baseline's version as `installedVersion`, the approved overlay IDs and
digests, and a `targetInstance` derived from the build's profile directory. The script prints the
wrapper's path as `cliPath` and saves it in `isolated-build.json`.

- The wrapper isn't on your `PATH` and the installed `quirky` is never replaced. Pass
  `--installed-cli` so the script can also refuse an output directory beside it.
- The wrapper needs a Node binary. When the script runs under the app's own binary, it looks for
  `node` on `PATH` and refuses if there is none.
- The script carries its own copy of the wrapper writer, because it can't import TypeScript at
  runtime. A test holds it to the same build ID, wrapper and refusals as
  `src/cli/local-build/wrapper-materializer.ts`.

## Reload windows safely

The reload route is guarded so a bad edit leaves you with a working window. Before anything
changes, the host checks every window that evaluates the affected entries with the same checklist
the mode switch uses, and refuses with the blockers if any window holds live work (a remount only
checks for unsaved input, because it keeps the document). Then it checkpoints those windows and
holds their input, publishes the revision with boot entries that admit the protected modules for
the next boot, and reloads only the affected windows. Windows of other entries are left alone.

Each reloaded window has 20 seconds to report the new revision as active. If one reports an error,
doesn't answer in time or vetoes the unload, the host rolls the binding back to the last good
revision and recovers each unconfirmed window once, loading the stock renderer if it has to. It
never reloads a window a second time. A window you closed meanwhile isn't waited for.

The installed build must carry a boot factory for every protected module a change reaches. If one
doesn't, the plan is an isolated build instead of a reload, and the reason names the module.

## Roll back or recover

`quirky dev status --json` reports binding IDs, active and pending revisions, diagnostics and the
revision each window has applied. If a command loses its response, check status before retrying.
A failed build leaves the last good code running. Fix the source and save again; unrelated bindings
can keep updating.

- `quirky dev rollback <id>` restores the previous good version and pauses the binding. Saves don't
  apply again until `quirky dev resume <id>` rebuilds from disk. Rollback doesn't undo data writes.
- `quirky dev detach <id>` removes one binding. If another binding needs it, detach that dependent
  first or use `quirky dev detach <id> --cascade` to remove them together.
- A reload that goes wrong rolls itself back, as described in
  [Reload windows safely](#reload-windows-safely).
- Selections can't overlap. To replace a binding, use **Replace source** in Settings or pass
  `--replace <id> --expected-revision <revision>` to `attach`, using `result.status.revision` from
  `status --json`. Review the new source in the native approval prompt.

Use `quirky dev reset` or **Reset local modules** in Settings to restore installed modules without
leaving local development mode. **Disable local development** (`quirky dev mode off`) switches back
to the stock renderer, and it goes through the same unsaved-work check as enabling, so a refusal
there means the same park, finish, save, or close list applies. Disabling also clears the source
bindings and their approvals.

If the renderer is stuck, use the native **View → Reset Local Modules…** menu and choose
**Reset and Load Stock**. That is the recovery path, not a normal switch: it clears approvals and
loads the installed renderer without the mode-switch check, so it can discard unsaved renderer
work. If you can't use the menu, quit and relaunch with
`open -a Quirky --args --no-local-modules` to keep local development off for that launch.

## Keep source coverage honest

Every protected startup module must either be a window entry point or carry a written reason, so a
new file can't silently become something only a reload can apply. CI builds the module graph,
writes a coverage inventory and fails on drift. It runs
`config/scripts/local-modules-inventory.ts` in the module experiment job of the
packaged startup workflow, so don't run it on this Mac.

The inventory classifies each graph module by the cheapest route a compatible edit takes. It also
counts sources the graph doesn't hold: store slices, IPC routes, worker entries and worker
construction sites, web entries, mobile, CLI and native files. These findings fail the gate:

- A protected root with no entry point and no exception. The entry points are `main.tsx`,
  `popout.tsx` and `space.tsx` in the renderer and `web/main.tsx`.
- An exception that labels a root `refresh` or `remount` when its computed route is more
  disruptive.
- A store slice, IPC route, worker entry or worker site that the previous inventory had and this
  one doesn't, because a route was lost.

An exception that matches no root only warns, and you should remove it.

Prefer making the module live-capable over adding an exception, usually by moving its effects
behind an installed owner as in [Keep stateful actions](#keep-stateful-actions-behind-an-installed-owner).
When a root has to stay, add an entry to
[`config/local-modules-coverage-exceptions.json`](../../config/local-modules-coverage-exceptions.json).
Name exactly one of `id` or `glob`, give the `route` it really takes, and write a justification of
at least 20 characters that says what the module does and why that rules out a live swap:

```json
{
  "id": "src/renderer/src/app-shell/AppBackgroundServices.tsx",
  "route": "reload-windows",
  "justification": "Effectful module initialization: the module runs top-level side effects when imported, so an edit reloads the windows that evaluate it."
}
```

Use the route the gate computes, not the one you'd like. Reviewers read the justification, so a
specific reason (a top-level subscription, a native `Worker` built with `new URL()`) is better than
a repeated template.
