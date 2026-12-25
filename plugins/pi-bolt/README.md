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

| Module           | What it does                                                                                                                                                                                      | Access        |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `run-summary`    | Counts each run's tool calls and shows the chat's totals.                                                                                                                                         | Reads         |
| `check-plan`     | Shows how many checks are open, and names the test files a run wrote so Quirky can plan a check for them.                                                                                         | Reads         |
| `trajectory`     | Observes tool calls, model requests and children for an activity trace. Quirky [collects none yet](../../docs/readme/plugin-sdk.md#capture-from-pi-bolt), so for now it only asks whether it may. | Reads         |
| `pinned-context` | Adds what you pin to each request, and checks what was sent.                                                                                                                                      | Makes changes |

The checklist itself is a row Quirky writes in every chat whose repository lists
[checks](../../docs/site/content/docs/model/quirky-yaml.mdx#checks), so it stays when `check-plan` is
off or the chat uses another agent.

Choose **Review** on **Modules inside Pi-Bolt** in Settings → Plugins. On a server with no window,
run this there:

```sh
quirky plugin approve quirky.pi-bolt --extension pi-bolt --module run-summary
quirky plugin approve quirky.pi-bolt --extension pi-bolt --off
```

A module runs only on a Pi-Bolt version that Quirky tested on the same kind of computer. On any
other version it stays off and the chat says so. **Allow untested versions** (`--allow-untested`)
lets modules that only read run there anyway, and the chat keeps saying that the version is
untested. Quirky has tested Linux on x64 so far, not macOS, so `pinned-context`, which makes changes,
doesn't run on a Mac yet.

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
