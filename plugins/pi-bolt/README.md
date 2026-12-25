# Pi-Bolt (`quirky.pi-bolt`)

Adds [Pi-Bolt](https://github.com/opensec-git/Pi-Bolt), a compiled build of the Pi coding
agent, as a chat agent in Quirky, with its own chat view. The view is the built-in conversation
plus a strip showing what Pi's extensions report. The plugin has no worker.

## Install Pi-Bolt first

The plugin doesn't include the program. Install it and sign in on each computer that will
run chats:

```sh
brew install opensec-git/tap/pi-bolt
pi-bolt   # then use /login
```

Versions 1.5.0 up to, but not including, 2.0.0 are supported.

## Add the plugin

The chat view is built from `src/`, so build the plugin before you link it. Put a copy of the
plugin SDK in `sdk/` (`quirky plugin create` writes one into a new project), then run these in
this folder:

```sh
npm ci --ignore-scripts
quirky plugin dev   # builds, and rebuilds when you edit
```

Turn on the plugin system in Settings → Plugins, then link this folder with
`quirky plugin link`, or install a release made with `quirky plugin pack`. Choose **Review** on
the Pi-Bolt agent and allow it. On a server with no window, run
`quirky plugin approve quirky.pi-bolt` there instead.

**Pi-Bolt runs with full access.** It runs tools without asking first, and it shares your Pi
folder (`~/.pi/agent`): sign-ins, settings, extensions and sessions.

The chat view is approved separately, on the computer that shows the chat, because **it runs as
part of the Quirky app**. Until you allow it, Pi-Bolt chats use Quirky's built-in view.

## Modules inside Pi-Bolt

The plugin also brings an extension that Quirky can load into Pi-Bolt. Its modules are all off
until you turn them on, and the agent works the same without them:

| Module           | What it does                                                             | Access                      |
| ---------------- | ------------------------------------------------------------------------ | --------------------------- |
| `run-summary`    | Counts each run's tool calls and shows the chat's totals.                | Reads                       |
| `tool-selection` | [Shows the model only the tools a task needs](#choose-tools-for-a-task). | Changes what the model gets |

Choose **Review** on **Modules inside Pi-Bolt** in Settings → Plugins. On a server with no window,
run this there:

```sh
quirky plugin approve quirky.pi-bolt --extension pi-bolt --module run-summary
quirky plugin approve quirky.pi-bolt --extension pi-bolt --off
```

A module runs only on a Pi-Bolt version that Quirky tested on the same kind of computer. On any
other version it stays off and the chat says so. **Allow untested versions** (`--allow-untested`)
lets modules that only read run there anyway, and the chat keeps saying that the version is
untested. Quirky has tested Linux on x64 so far, not macOS.

A module that changes something never runs on an untested version, whatever you allow.

### Choose tools for a task

With `tool-selection` on, type one of these in a Pi-Bolt chat. The answer shows in the status strip of
Pi-Bolt's chat view; Quirky's built-in view and the phone don't show it:

| Command                    | Tools the model is shown                                                    |
| -------------------------- | --------------------------------------------------------------------------- |
| `/quirky-tools explore`    | `read`, `grep`, `find`                                                      |
| `/quirky-tools edit`       | `read`, `grep`, `find`, `edit`, `write`                                     |
| `/quirky-tools verify`     | `read`, `grep`, `bash`                                                      |
| `/quirky-tools review`     | `read`, `grep`, `find`, and `bash` in a git worktree                        |
| `/quirky-tools all`        | Everything the chat started with, which is also what you get until you pick |
| `/quirky-tools pin <tool>` | Keeps that tool in every task; `unpin` undoes it                            |
| `/quirky-tools`            | Changes nothing and says what is held back, added and pinned                |

The model also gets `quirky_find_tools`. It brings back a tool that is held back, and it adds reads
that plugins declare and that you granted to the chat's own project or folder. When its words match
nothing, it names what there is, so the model can ask by name. It never adds a tool that makes
changes: it only names it.

A grant you give or take back counts from your next message. Quirky also checks it again on every
call, so a tool found earlier stops working when you take the grant back. A pinned tool comes back
when you grant it again. If a plugin doesn't answer, the chat keeps the tools it had from it.

**This isn't a permission.** A tool that is held back still runs if the model calls it by name.
Tools you or another extension turned on are never held back, and none is replaced: if a name is
already taken, the chat says so.

Pick a task before you start, not in the middle. Measured on the requests themselves, with a local
stand-in for the model, exploring, verifying and reviewing sent about 28% fewer bytes and editing
3% fewer. But each change in the middle of a chat makes the provider read the tools, the prompt and
the messages again: a chat that explored, edited and then verified had more than twice as many
bytes that a prompt cache couldn't reuse. Finding a tool that is held back costs as much: an edit
that then had to find `bash` sent 37 to 49% more bytes, about twice as many of them not reusable,
and 76 to 88% more when the first search missed. With no task picked, the extra tool adds about 5%.
Whether a model picks better or worse with fewer tools isn't measured. The numbers are in
[`tool-selection-measurements`](../../config/scripts/pi-bolt-probe/tool-selection-measurements).

Your own Pi installation, settings and extensions aren't changed: Quirky names its extension only
when it starts a chat. [Agent extensions](../../docs/readme/plugin-sdk.md#agent-extensions)
explains approval, the connection to Quirky and how to add a module.

[Agent harnesses](../../docs/readme/plugin-sdk.md#agent-harnesses) and
[Chat views](../../docs/readme/plugin-sdk.md#chat-views) explain approval, server limits and
where plugin agents are offered.

## Publish a release

Pack it with the `quirky` command of the oldest released Quirky it should run on. `quirky plugin pack`
writes that version into `engines.quirky`, so an older Quirky asks for an update instead of failing on
a manifest it can't read. Quirky 2026.1224.0 and earlier can't read the `extension` field, and a build
from source still carries the last release's number, so don't publish what one of those packed.

## Test the plugin

With `sdk/` in place:

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
quirky plugin pack --json > release.json
node --test release.test.mjs
```
