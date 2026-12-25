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

| Module             | What it does                                                                                                                                                                                      | Access        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `run-summary`      | Counts each run's tool calls and shows the chat's totals.                                                                                                                                         | Reads         |
| `check-plan`       | Shows how many checks are open, and names the test files a run wrote so Quirky can plan a check for them.                                                                                         | Reads         |
| `check-correction` | [Sends the agent back once](#correct-a-failed-check) when a check it ran failed.                                                                                                                  | Makes changes |
| `trajectory`       | Observes tool calls, model requests and children for an activity trace. Quirky [collects none yet](../../docs/readme/plugin-sdk.md#capture-from-pi-bolt), so for now it only asks whether it may. | Reads         |
| `pinned-context`   | Adds what you pin to each request, and checks what was sent.                                                                                                                                      | Makes changes |
| `tool-selection`   | [Shows the model only the tools a task needs](#choose-tools-for-a-task).                                                                                                                          | Makes changes |
| `present`          | Gives the agent a `present` tool that shows a short report with tables and numbers.                                                                                                               | Makes changes |

The checklist itself is a row Quirky writes in every chat whose repository lists
[checks](../../docs/site/content/docs/model/quirky-yaml.mdx#checks), so it stays when `check-plan` is
off or the chat uses another agent.

`present` changes no files, but it adds a tool to what the model is sent. If another of your extensions has a tool named `present` when the
agent starts on a message, that one stays and this one isn't added. Pi doesn't tell Quirky about a
tool that is added later: it stays hidden until you turn `present` off and the chat starts again.

Choose **Review** on **Modules inside Pi-Bolt** in Settings → Plugins. On a server with no window,
run this there:

```sh
quirky plugin approve quirky.pi-bolt --extension pi-bolt --module run-summary
quirky plugin approve quirky.pi-bolt --extension pi-bolt --off
```

A module runs only on a Pi-Bolt version that Quirky tested on the same kind of computer. On any
other version it stays off and the chat says so. **Allow untested versions** (`--allow-untested`)
lets modules that only read run there anyway, and the chat keeps saying that the version is
untested. Quirky has tested Linux on x64 so far, not macOS, so the modules that make changes don't
run on a Mac yet: a module that changes something never runs on an untested version, whatever you allow.

### Pinned context

**Context** in a chat's header holds the chat's goal, your pins and what the last request held:

- A pin applies to this chat, to every chat in the workspace, or until the goal changes. A new goal
  replaces the old one, along with the pins that belonged to it. A fork starts with copies,
  and changing one copy leaves the other alone.
- Pins come after Pi-Bolt's own instructions and your project's `AGENTS.md`. Required ones are sent even
  when they're over the limit; optional ones wait for room, and the sheet says which.
- What an agent pins, with `quirky rpc agentSession.contextChange`, is a suggestion until you choose
  **Pin it**.
- **Last request** is read from the request Pi-Bolt was about to send. Token counts are estimates. Your own
  extensions run after the check and can still change the request.
- Text that looks like a password or key is refused, and so is a link with a user name in it. Pins are
  stored on the computer that runs the chat, not in Pi's session files.

On a phone, a line in the chat says how many pins the last request held.

### Correct a failed check

With `check-correction` on, Quirky reads the checklist as the agent is about to stop. If a check that ran
for your message fails, the agent gets one message with the failure, its location, the expected
outcome and the evidence, and continues once. The checklist then says how that went. It counts as
passed only if the failed checks pass on the final files and no other check fails.

- Each of your messages gets at most one correction. Quirky stores it before the agent hears of it, so
  a reload, a second device or a restart can't start another. If the answer gets lost, Quirky doesn't send it again.
- Your stop, or a message you send, comes before a correction.
- The agent doesn't wait for a check that is still running or that only CI runs.
- Quirky starts none if the same check already failed on the same files, or once your message took 30
  minutes of work or cost $5. Runs the agent opened itself since your message count too.
- A correction that reaches one of these limits ends before its next model call, and the checklist says
  so. A model call or command that is under way finishes first, so it can go past the limit. The cost
  covers the chat's own model calls, not those of subagents, and is unlimited when Pi doesn't know the
  model's price.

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
Tools you or another extension turned on are never held back, nor is `present`, and none is
replaced: if a name is already taken, the chat says so.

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
