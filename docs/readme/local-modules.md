# Develop with local modules

Use one installed desktop build on your Mac to try source edits from several local worktrees. An
override replaces a source file wherever the desktop renderer imports it. Files you haven't
selected still come from the installed build, even if your checkout has edits to them.

## Enable local development

Open **Settings → Developer → Local modules** and choose **Enable local development**, or run
`quirky dev mode on`. Save any drafts before confirming the switch. The open windows switch
renderers once without restarting the app. Attaching an override never triggers that switch.

To start directly in local development mode, quit the app and launch it with:

```sh
open -a Quirky --args --local-modules
```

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
together. Keep top-level code free of subscriptions and writes. Compatible component edits can
preserve React state; changing hooks or touching an unsafe initialization path can block the swap
instead of reloading the window. Style changes can reach other views through shared CSS.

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
to the stock renderer. If the renderer is stuck, use the native **View → Reset Local Modules…**
menu and choose **Reset and Load Stock**. This can discard unsaved renderer work. If you can't use
the menu, quit and relaunch with `open -a Quirky --args --no-local-modules` to keep local development
off for that launch.
