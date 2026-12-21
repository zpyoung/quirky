# Develop with local modules

Use one installed desktop build on your Mac to try source edits from several local worktrees. An
override replaces a source file wherever the desktop renderer imports it. Files you haven't
selected still come from the installed build, even if your checkout has edits to them.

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
compatible component edits can preserve React state. Changing hooks or touching an unsafe
initialization path can block that swap instead of reloading the window. Style changes can
reach other views through shared CSS. A named Tailwind utility such as `@utility local-title`
ships with its stylesheet, even when a different worktree supplies the component that uses it.
Functional definitions such as `@utility tab-*` require a rebuild.

### Keep stateful actions behind an installed owner

Try attaching [`terminal-quick-command-actions.ts`](../../src/renderer/src/store/slices/terminal-quick-command-actions.ts)
and editing the save-error message. The installed [quick-command slice](../../src/renderer/src/store/slices/terminal-quick-command-hosts.ts)
keeps the Zustand store, queues and revision counters. Attach the actions file, not the slice.
New calls use the new implementation; a pending save finishes through the same queue and isn't
replayed on the new version.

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

Only backend workers explicitly routed by the installed host can be swapped. The
[font-list worker](../../src/main/local-modules/font-list.worker.ts) exports only
`run(values: string[]): string[] | Promise<string[]>` with no runtime imports. New font requests
use the new worker; in-flight requests drain on the old one without replay. Preload, native
bindings, privileged IPC registration and Electron startup changes require a host build.

Local overrides can work with remote data, but their source and compiled code stay on the Mac.
If your change needs an RPC capability, declare its existing advertised name as a literal export,
for example `export const localModuleRequires = ['terminal.quick-commands.v1']`. An older or
unreachable server that can't supply it blocks the update for that window. Switching servers
rechecks the requirements. Attached Chat overrides use bundled Chat until detached, then restore
the signed provider selection. Paired web and mobile clients don't receive local overrides.

## Roll back or recover

`quirky dev status --json` reports binding IDs, active and pending revisions, diagnostics and the
revision each window has applied. If a command loses its response, check status before retrying.
A failed build leaves the last good code running. Fix the source and save again; unrelated bindings
can keep updating.

- `quirky dev rollback <id>` restores the previous good version and pauses the binding. Saves don't
  apply again until `quirky dev resume <id>` rebuilds from disk. Rollback doesn't undo data writes.
- `quirky dev detach <id>` removes one binding. If another binding needs it, detach that dependent
  first or use `quirky dev detach <id> --cascade` to remove them together.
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
