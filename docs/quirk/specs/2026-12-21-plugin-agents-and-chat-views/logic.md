# Let plugins add agents and chat views

A plugin should be able to add an agent you can chat with like the built-in ones, and to draw that agent's chats its own way. The first one is [Pi-Bolt](https://github.com/opensec-git/Pi-Bolt), a compiled fork of Pi. Its chat view needs room for Pi extensions, multi-agent chats, planning, pipelines and better subagent views. This spec builds what those features need. Each feature gets its own spec later.

## Conceptual model

A plugin can add an agent, a chat view or both. Each has its own approval and works without the other.

- **A plugin agent** is a program Quirky runs. The plugin's manifest describes it and names one of Quirky's own drivers to speak to it. The plugin ships no code for this part.
- **A plugin chat view** is code that draws chat tabs in the Quirky window. It is built on a versioned kit, `chat-view@1`.

Quirky owns the chat. It starts the program, saves the history, handles questions and approvals, and serves the phone. So a Pi-Bolt chat still opens when its view fails or its plugin is off, and the built-in view can always draw it.

## Data flow

The host lists its built-in agents and the agents its approved plugins declare. When you start a chat, the chosen driver runs the program and turns its messages into Quirky's chat history. Every view reads that history: built-in, plugin and phone.

Some of what an agent sends has no place in the history, such as extension status or a tool's structured details. The driver saves it with the chat as **agent data**: named entries that a newer value replaces. Quirky doesn't interpret them. The built-in view and the phone ignore entries they don't know, and a plugin view can read them.

View code travels separately. It comes only from plugins installed on the desktop that shows the chat. A remote host never sends view code.

## Key decisions and rationale

**Plugins describe agents and don't ship drivers.** Quirky already has a Pi RPC driver, and an ACP driver that runs several agents from a launch description. A declaration is enough for Pi-Bolt, and it keeps third-party code out of the host. Pi-Bolt uses Pi RPC because ACP can't add a message to a running turn.

**Views use a kit, not a copy of Chat.** The built-in chat is about 27,000 lines tied to Quirky's internals. A copy would give the same control, but any Quirky update could break it. Add-ons inside the built-in chat would be simpler, but can't support a planning board or a multi-agent layout. The kit costs more up front, and Quirky has to keep it stable.

**A plugin view is trusted app code.** It shares Quirky's window and React so it can reuse Quirky's pieces. Nothing sandboxes it. Your approval is the only barrier between it and everything Quirky can do, so the approval is separate, explicit and tied to the exact code. This [amends the December 15 Chat spec](../2026-12-15-native-chat-plugin/logic.md#status--amendments), which allowed only official releases.

**The Pi driver must change.** It treats a turn the agent starts itself as an error, and it drops most structured data. Both changes also affect regular Pi chats.

### The agent declaration

The declaration holds the agent's name and icon, driver, command and arguments, how to read its version, the supported version range, and an install command. The command is a program on your PATH or a file bundled in the plugin. Plugins are limited to 50 MB, so a large program such as Pi-Bolt has to be installed separately. The driver adds its own arguments, such as `--mode rpc`, and the approval shows the full command. The version rule must say which number to read, because `pi-bolt --version` prints Pi-Bolt's version and Pi's.

A Pi RPC agent uses `~/.pi/agent`, so Pi-Bolt shares Pi's sign-ins, settings, extensions and sessions.

### Permissions

The Pi driver has no approval mode, so Pi-Bolt always runs with full access and Quirky says so. ACP agents keep the permission modes Quirky already gives them.

### The view kit

- **Hooks** load data and run actions: chat items and older history, send, queue, stop, answer, model and options, subagents, and agent data.
- **Pieces** only draw what they are given: timeline, timeline item, composer, approval and question cards, subagent list, and header. The built-in Chat uses the same pieces, so fixes reach both.

A view can use, wrap or replace any piece. It must accept item types it doesn't know, and the kit's timeline item draws those by default. Quirky supplies React.

Version 1 only gains things. A breaking change becomes `chat-view@2`, and version 1 keeps working beside it for at least 90 days. Quirky promises nothing about code a view reaches outside the kit.

Version 1 covers the core conversation: every item type in the timeline, the composer, approvals and questions, model and options, subagents, and agent data. Find, fork, rewind, plan and visual panels, workflow controls and background tasks stay in the built-in view, one click away in the View menu. Later kit updates can add them.

The **starter view** is example code that rebuilds that core conversation from the kit. Pi-Bolt's view begins as a copy of it plus an extension status strip.

## Behavior and scenarios

1. **SC-1: Approve an agent**
   - **Given** an installed plugin that declares an agent, **when** you review it, **then** you see the exact command, its arguments, the file it resolves to and what access it has. The agent isn't offered until you allow it. Quirky asks again if the command, arguments, file location or a bundled program's contents change. Updating a program you installed yourself doesn't ask again.
   - **Data before:** **Pi-Bolt agent**: approved for `pi-bolt --mode rpc`.
   - **Walkthrough:**
     1. You run `brew upgrade pi-bolt`. The command and location stay the same.
     2. A plugin update adds an argument to the command.
   - **Data after:** **Pi-Bolt agent**: ✓ still approved after step 1; ✗ off after step 2 until you allow the new command.

2. **SC-2: Start a chat**
   - **Given** an approved agent, **when** you start a chat, switch a chat's agent in either direction, or use the `quirky chat` command, **then** it is listed with a plugin tag and the models it reports. Consult and debate leave it out, because they only accept agents proven to stay read-only. Terminal launch menus leave it out too. Other plugins can't start chats with it in this version.

3. **SC-3: The program is missing or the wrong version**
   - **Given** an approved agent, **when** a chat starts and its program is missing or outside the supported range, **then** the chat doesn't start, and you see the reason and the plugin's install command. Quirky never runs that command. An existing chat stays readable.
   - **Data before:** **Pi-Bolt agent**: supports 1.4.0* up to 2.0.0*. **Program**: prints "Pi-Bolt 0.9.2*, Pi 1.10.0*".
   - **Walkthrough:**
     1. Quirky reads the Pi-Bolt number, 0.9.2*, not Pi's.
     2. It is below 1.4.0*.
   - **Data after:** **Chat**: ✗ not started; the install command is shown.

4. **SC-4: Work in the built-in view**
   - **Given** a Pi-Bolt chat with no custom view, **when** you use it, **then** you can send, add to a running turn, stop, answer questions, restart Quirky and continue the same conversation.

5. **SC-5: The agent starts a turn itself**
   - **Given** an idle chat, **when** the agent begins a turn nobody asked for, **then** it shows as a normal turn labelled as started by the agent, and the chat stays connected. This applies to regular Pi too.
   - **Data before:** **Chat**: idle; one background subagent running.
   - **Walkthrough:**
     1. The subagent finishes and Pi-Bolt starts a turn.
     2. Quirky labels the turn "Pi-Bolt continued on its own".
   - **Data after:** **Chat**: ✓ connected, with the new turn in its history.

6. **SC-6: Agent data arrives**
   - **Given** a Pi RPC agent, **when** it sends extension status, a text widget, a notice, tool details or a custom message, **then** Quirky saves it with the chat under a name, and a newer value replaces the older one. An entry over the size limit is cut off and marked, and the chat continues. Subagent transcripts load only while a view asks for them. ACP agents send no agent data in this version.
   - **Data before:** **Agent data "todo"**: "1 of 5 done"*.
   - **Walkthrough:**
     1. Pi-Bolt sends "2 of 5 done"* under the same name.
     2. Quirky replaces the saved value. A view that shows it updates.
   - **Data after:** **Agent data "todo"**: ✓ "2 of 5 done"*, one entry.

7. **SC-7: Approve a view**
   - **Given** a plugin with a chat view, **when** you review it, **then** Quirky says it runs as app code with full access and needs a checkbox before you can allow it. Declining leaves the agent working in the built-in view. An installed plugin asks again whenever its view code changes. A folder you linked yourself asks once.

8. **SC-8: Choose a view**
   - **Given** an approved view, **when** you open Settings, **then** you can pick a view for each agent, and the plugin's own agent uses the plugin's view by default. The View menu in a chat changes that chat only. Avatar, phones and the browser client keep their own views.

9. **SC-9: A view can't load**
   - **Given** a chosen view, **when** it isn't approved, needs a different kit version, asks for a part this Quirky lacks or bundles its own React, **then** it never runs. The chat uses the built-in view and says why.

10. **SC-10: A view crashes or freezes**
    - **Given** a running view, **when** it crashes, **then** that chat moves to the built-in view with a notice and a retry, and keeps the unsent message, scroll position and running turn. When it freezes or takes down the window, Quirky restarts the window with that view off and says why. If several plugin views were open, all of them go off, because Quirky can't tell which one froze.
    - **Data before:** **Chat**: Pi-Bolt view; unsent "Try the clock fix"*; turn running.
    - **Walkthrough:**
      1. The view throws an error while drawing.
      2. Quirky draws the same chat in the built-in view.
    - **Data after:** **Chat**: ✓ built-in view; ✓ unsent message kept; ✓ turn still running.

11. **SC-11: The plugin is turned off or removed**
    - **Given** chats that use a plugin agent, **when** you turn off or remove the plugin, **then** Quirky asks first if a turn is running and stops it once you agree. The chats stay readable in the built-in view. You can turn the plugin back on, or continue a chat with another agent. Nothing is deleted.

12. **SC-12: Remote hosts**
    - **Given** a paired host, **when** you start a chat there, **then** its own approved plugin agents are offered and run on that host. You approve an agent there by running `quirky plugin approve` on that host. It shows what the dialog shows and asks you to confirm. If the host is running the desktop app, the approval waits in the app instead, even if its window is closed. A paired desktop or phone can't approve one. The desktop supplies the view, or uses the built-in one if it has none. Chats never move between hosts. This works the same in folder workspaces and git worktrees.

13. **SC-13: Phones and older clients**
    - **Given** a phone or desktop with this release, **when** it connects, **then** it shows the agent's name, with a generic icon if it can't show the real one. A phone can read, send, answer, stop and start chats in its own view. Apps released earlier can't change: those that support extra agents show the agent's id and a letter icon, older phones show "Update to view", and older paired desktops don't list the chat.

14. **SC-14: Two plugins use the same agent id**
    - **Given** two plugins that both declare `pi-bolt`, **when** both are approved, **then** both work, because an agent's full name includes its plugin's name.

## Screens

[Approved mock](mock/mock.html) · [Screen inventory](mock/screens.md) · [Review record](mock/review.json)

The mock settles flow and wording. Quirky's style guide settles the look. Names, versions and models in it are samples.

| Screen | State | Acceptance |
|---|---|---|
| Allow the agent | default | Matches mock: exact command, location and full-access warning. No version: finding it would run the program before you approve it |
| Allow the agent | command-changed | Matches mock: shows the new and old command |
| Allow the agent | error | Matches mock: says the choice wasn't saved and why |
| Allow the chat view | default | Matches mock: Allow stays off until the box is checked |
| Allow the chat view | error | Matches mock: names the kit version mismatch |
| Choose the agent | default | Matches mock: plugin tag and reported models |
| Choose the agent | loading | Matches mock: says it is asking for models |
| Choose the agent | empty | Matches mock: explains how to sign in |
| Choose the agent | not-installed | Matches mock: shows the install command |
| Choose the agent | wrong-version | Matches mock: shows both versions and the update command |
| Choose the agent | remote-host | Matches mock: lists that host's agents |
| Pi-Bolt in the built-in view | default | Matches mock: labels a turn the agent started |
| Pi-Bolt in the built-in view | working | Matches mock: accepts a message mid-turn and offers Stop |
| Pi-Bolt in the built-in view | empty | Matches mock |
| Pi-Bolt in the built-in view | loading | Matches mock |
| Pi-Bolt in the built-in view | view-failed | Matches mock: names the view and offers a retry |
| Pi-Bolt in the built-in view | plugin-off | Matches mock: readable, with two ways to continue |
| Pi-Bolt in the built-in view | error | Matches mock: the next message restarts the agent |
| Pi-Bolt's own view | default | Matches mock: live status strip and View menu |
| Pi-Bolt's own view | empty | Matches mock |
| Pi-Bolt's own view | loading | Matches mock |
| Choose a view per agent | default | Matches mock: Pi-Bolt defaults to its own view |
| Choose a view per agent | empty | Matches mock: says no plugin adds a view |
| Choose a view per agent | error | Matches mock: says why the view isn't used |
| Phone | default | Matches mock: native chat with an answerable question |
| Phone | new-chat | Matches mock: Pi-Bolt can be chosen |
| Phone | old-client | Matches mock: asks for an update |

## Proof and milestones

**Milestone 1: Pi-Bolt in the built-in view.** It can ship on its own. It is done when SC-1 to SC-6 and SC-11 to SC-14 hold with the real `pi-bolt` program, and regular Pi chats still work.

The first task is to run the real program against the driver. Everything here about Pi-Bolt comes from its docs and source, and the self-started turn problem is confirmed only in Quirky's code. A failing test for it comes before the fix.

**Milestone 2: Pi-Bolt's own view.** It is done when SC-7 to SC-10 hold, the status strip shows live data, and Claude, Codex and Pi chats are unchanged.

## Scope and non-goals

In scope: plugin agents on the Pi RPC and ACP drivers, the Pi driver changes, the kit, the starter view, per-agent view choice, and the Pi-Bolt plugin.

Not in scope:

- Pi extension UI beyond the status strip, multi-agent chats, planning and tasks, pipelines, and richer subagent views
- Plugins that ship their own driver
- Plugin agents in consult and debate, or started by other plugins
- Find, fork, rewind, plan and visual panels, workflow controls and background tasks in the kit
- Terminal tabs for plugin agents
- Custom views in Avatar, phones or the browser client
- Agent data from ACP agents
- A store listing or review process for app-code views
- Changes to Pi-Bolt itself

## Open questions

None.

## Decisions Locked

### Scope and proof

- One spec covers both contracts, and the agent ships first in the built-in view.
- Pi-Bolt is the first consumer.
- The first release is proven by Pi-Bolt working end to end, then its own view drawing the same chat with a visible change.

### Trust

- Any plugin can supply a view for chat tabs after a separate app-code approval. This amends the December 15 rule.
- Avatar and the signed Chat release channel still accept only official releases.
- The agent approval names the exact command, and changes ask again.
- Installed view code asks again when it changes. A linked folder asks once.
- A failed view falls back to the built-in view.

### Agents

- The manifest declares the agent and a built-in driver.
- The program can be installed by you or bundled.
- Models come from the running agent.
- The plugin declares a version command and range.
- Pi-Bolt shares Pi's folder.
- Self-started turns are normal, labelled turns.

### Integration

- Plugin agents are offered for new chats, agent switching both ways and `quirky chat`, on desktop and phone. Consult, debate and other plugins leave them out.
- They are chat only, with no terminal tabs.
- Chats stay readable when the plugin is off or removed.

### Views

- Views are built from a versioned kit plus a starter view. Version 1 covers the core conversation.
- You choose a view per agent, and the View menu changes one chat.
- Kit version 1 lasts at least 90 days beside version 2.
- The first visible change is the extension status strip.
- Turning off Chat in Plugins turns off custom views too. Plugin recovery mode always uses the built-in view.
- The install command box and the label on self-started turns use existing Card and transcript row styles. The status strip stays inside Pi-Bolt's view.

### Remote and mobile

- An agent runs on any host that has its plugin and program. `quirky plugin approve` approves it on that host.
- Only the desktop's own plugins supply views.
- Phones have full use in their native chat.
- Apps with this release show the name. Earlier apps keep their current behavior.
- UX review: approved mock v1, all seven screens, no open pins.

## Industry Insights

- Other editors run third-party agents as separate processes and draw the UI themselves. [ACP](https://agentclientprotocol.com/protocol/overview) works this way, so a custom view goes further than the tools surveyed.
- ACP calls permission requests advisory and leaves enforcement to the agent ([ACP security](https://agentclientprotocol.com/protocol/v1/security.md)). The approval has to say so plainly.
- MCP guidance says one-click local servers must show the exact command before approval ([MCP security](https://modelcontextprotocol.io/specification/2025-11-25/basic/security_best_practices)). SC-1 follows it.
- Message formats break chat kits most often, as in [AI SDK 5](https://ai-sdk.dev/docs/migration-guides/migration-guide-5-0). The kit exposes Quirky's own items.
- [Stream Chat v15](https://getstream.io/chat/docs/sdk/react/release-guides/upgrade-to-v15/) had to split data loading out of its large components. The kit's pieces don't load data.
- Grafana puts [versions in extension names](https://grafana.com/developers/plugin-tools/how-to-guides/ui-extensions/versioning-extensions) so old and new can run together.
- Plugins that bundled React's JSX runtime failed to load after [Grafana moved to React 19](https://grafana.com/developers/plugin-tools/migration-guides/update-from-grafana-versions/migrate-12_x-to-13_x).
- OpenCode users asked for [persistent plugin UI](https://github.com/anomalyco/opencode/issues/28902) when small add-on points weren't enough.

The research found no measured breakage rates and little first-hand community reporting.

## Deferred Ideas

- Pi extension UI: opt in to Pi-Bolt's richer extension views.
- Multi-agent chats: build on Quirky's consult and debate.
- Planning and tasks: read the todo extension's tool details.
- Pipelines: Pi-Bolt probably has to send progress first.
- Subagent views: use Quirky's existing subagent items and Pi-Bolt's transcripts.
- [tech-spec] Exact manifest, capability and contract names. `contributes.agents` is taken by instruction packs.
- [tech-spec] How one contract name supports two major versions. The host accepts one today.
- [tech-spec] Every place that accepts only built-in agent ids, including `structured-worker-authority.ts`, which treats an unknown agent as Claude.
- [tech-spec] Agent data format, size limits and journal compatibility with older clients.
- [tech-spec] How the view loader reuses the Chat release loader and its recovery from a frozen window.
- [tech-spec] What happens when a terminal Pi and a Pi-Bolt chat open the same saved session.

## Glossary

- **Plugin agent:** An agent declared by a plugin.
- **Driver:** The part of Quirky that speaks an agent's protocol.
- **Chat view:** Code that draws a chat tab.
- **View kit:** `chat-view@1`, the hooks and pieces a view is built from.
- **Starter view:** Example view built from the kit.
- **Agent data:** Named entries an agent sends that Quirky saves but doesn't interpret.
- **Host:** The local or paired Quirky that runs the agent and owns the chat.
- **App code:** Code that runs in Quirky's window with the app's full access.

## Status & amendments

Status: Approved 2026-12-21, including mock v1. Tech spec: [tech.md](tech.md), required because the work spans sessions and crosses the host, desktop, phone and plugin SDK.

**Amendments:**

- **2026-12-21, remote approval (SC-12).** Quirky had no way to approve a plugin on another host. The owner chose a command run on that host.
- **2026-12-21, where agents are offered (SC-2).** Consult and debate accept only agents proven to stay read-only, and Pi-Bolt has full access. Other plugins can't start any agent chat today. The owner chose to leave both out.
- **2026-12-21, starter view.** The kit covers the core conversation, not every feature of today's Chat. The View menu covers the rest.
- **2026-12-21, earlier apps (SC-13).** Released apps can't show a plugin agent's name. The owner accepted their current behavior.
- **2026-12-21, approving on a Mac with the app (SC-12).** The host can't tell an agent's shell from the owner's, so when the desktop app is running the command leaves the approval to the app, even with its window closed. Only a server host takes the decision in the terminal.
- **2026-12-21, no version in the approval dialog (Screens).** The mock shows the program's version. Reading it means running the program, so it can't come before approval.
- **2026-12-21, limits found in the code.** Plugins are capped at 50 MB, so Pi-Bolt can't be bundled. A freeze turns off every open plugin view, because the cause can't be told apart.
