# Chat as its own provider

This spec makes native chat a provider you pick, called **Chat**. Today chat takes over the agents instead: with Chat UI on, a Claude, Codex, pi or ACP row opens a chat in place of a terminal. The spec is written for the owner, who signs it off and uses the result every day, and for the agents that build it. It builds on the [native chat port](../2026-11-25-native-chat-port/logic.md) and doesn't change that spec's engine, journal or view.

## What changes for the owner

Chat is one row in the New tab menu, one entry on the phone, and one agent for the CLI. Every other agent row always opens that agent in a terminal, whatever Settings say. Inside a chat, you pick the engine (Claude, Codex, pi or an ACP agent) and its model in the composer before the first message. Chat tabs, sidebar status, notifications and `worktree ps` call a chat **Chat** and show the engine as detail. The Chat UI switch goes away, and anyone who had it on keeps a chat-first default.

## Conceptual model

A chat has two names:

- **Provider: Chat.** The name you see in menus, tabs, status, notifications and on the phone.
- **Engine.** Claude, Codex, pi or an ACP agent, whichever actually runs. Session records, the journal, `agentSession.*`, accounts, model catalogs, rewind and provider handles keep naming the engine, exactly as today.

One identity projection turns a chat session into what is displayed: `Chat`, with the engine and model as detail. Every reader that shows an agent's identity goes through it. Those readers are the tab bar, sidebar, notifications, running-agent lists, `worktree ps` and phone tabs. A reader that understands only engines, such as a released phone app or an older host, keeps getting the engine, because nothing on the wire changes.

The Chat UI switch, and the routing default it drove, are deleted. The per-agent Chat providers map survives as **Chat engines**. It only controls which engines Chat's picker offers.

## How data flows

**Desktop launch.** The Chat row, the new-tab shortcut with Chat as the default agent, and an empty workspace with Chat as the default all start a chat on the **New chats start on** engine and model. The engine stays editable in the composer until the first send. That send starts the structured session on the chosen engine, through the same calls a chat uses today. An agent row starts a terminal.

**Headless launch.** `agent.launch`, orchestration workers, automations and the CLI take `agent: chat` with an `engine`. They also take the existing form, an engine with `surface: chat`. Both forms resolve to the same structured launch. A launch that names an agent without asking for chat is a terminal. No settings default is consulted.

**Identity.** The projection reads a chat session's engine and model, and returns Chat plus that detail to readers that declare the new identity capability. Readers that don't declare it get the engine, as they do now.

**Remote.** A chat on a paired host runs on that host, as now. An updated desktop asks an older host for an engine chat in the form that host already understands.

## Key decisions and why

1. **Chat lives above the engine.** The alternatives were a `chat` provider id on the session record, or a registered `chat` meta-agent. Either one breaks released phones and older hosts, needs a record migration, or both. Keeping the engine as the session's identity is also how VS Code and Conductor do it: the harness is the session, and chat is the surface on top.
2. **An agent row always means a terminal.** Chat taking over agent rows was the problem this spec exists to fix. No setting can change what an agent row opens.
3. **An explicit Chat request is a demand.** When a caller asks for Chat and the launch can't be one, it's refused with the reason. A worker never silently becomes a different kind of thing than it asked for.
4. **The engine is fixed after the first send.** Model and effort stay changeable. Changing the engine mid-conversation is being designed in another worktree, which may relax this.
5. **Old clients keep working with no translation layer.** The wire doesn't change. A released phone keeps seeing chats under their engine, and can still start Claude and Codex chats.

## Behavior and scenarios

### Starting a chat

1. **SC-1: The New tab menu lists Chat once, and agent rows open terminals**
   - **Given** Claude, Codex and pi are installed, Chat UI was never on, and the default agent is Claude
   - **When** the owner opens the New tab menu in a local workspace
   - **Then** Chat is the top row, in its own group, with a hint naming the engine and model a new chat starts on. Below it, Claude, Codex and pi each open a terminal agent tab.
   - **Screen states:**

     | Row    | Shown                                        |
     | ------ | -------------------------------------------- |
     | Chat   | ✓ "Claude · Opus 5.5" hint, opens a new chat |
     | Claude | ✓ opens Claude in a terminal                 |
     | Codex  | ✓ opens Codex in a terminal                  |
     | pi     | ✓ opens pi in a terminal                     |

2. **SC-2: A new chat picks its engine in the composer, then fixes it**
   - **Given** a new Chat tab whose New chats start on is Claude, Opus 5.5
   - **When** the owner opens the composer's model picker, picks Codex and gpt-5.6-sol, and sends "review PR #742"*
   - **Then** the chat starts on Codex with gpt-5.6-sol. After the send, the engine chip shows Codex and is no longer a menu, while model and effort stay changeable.
   - **Data before:** **Chat tab**: engine Claude, model Opus 5.5, no messages
   - **Walkthrough:**
     1. The owner opens the picker and sees Engine, Model and Effort columns.
     2. The owner picks Codex. The model column lists Codex's models, and gpt-5.6-sol* is picked.
     3. The owner sends the message.
   - **Data after:** **Chat tab**: ✓ engine Codex (fixed); ✓ model gpt-5.6-sol (changeable); **Session record**: engine Codex

3. **SC-3: Chat as the default agent**
   - **Given** the default agent is Chat and New chats start on is Claude, Opus 5.5
   - **When** the owner presses the new-tab shortcut, and separately opens an empty workspace
   - **Then** both open a Chat tab on Claude, Opus 5.5

4. **SC-4: No engine available**
   - **Given** no chat-capable engine is installed, or every engine is switched off in Chat engines
   - **When** the owner opens a new Chat tab
   - **Then** the composer says no chat engine is installed here, points to installing Claude Code or Codex or to Chat engines, and Send is disabled

5. **SC-5: Where Chat can't run**
   - **Given** (a) an SSH workspace, or (b) the browser client
   - **When** the owner opens the New tab menu
   - **Then** the Chat row is visible and disabled, with (a) "Needs a Quirky host" or (b) "Not available in the browser". Agent rows still open terminals.

### Headless launches

6. **SC-6: A launch that names an agent gets a terminal**
   - **Given** a user who had Chat UI on before the update
   - **When** orchestration dispatches a worker with agent claude, or the CLI runs `quirky agent launch --agent claude`
   - **Then** a Claude terminal agent starts

7. **SC-7: Asking for Chat from the CLI**
   - **Given** a local workspace with Claude installed
   - **When** a caller runs (a) `--agent chat --engine claude`, (b) `--agent claude --surface chat`, or (c) `--agent chat` with no engine
   - **Then** (a) and (b) both start a Chat on Claude, and (c) starts a Chat on New chats start on
   - **Data before:** **New chats start on**: Codex, gpt-5.6-sol*
   - **Walkthrough:**
     1. `quirky agent launch --agent chat --engine claude`
     2. `quirky agent launch --agent claude --surface chat`
     3. `quirky agent launch --agent chat`
   - **Data after:** ✓ (a) Chat on Claude; ✓ (b) Chat on Claude; ✓ (c) Chat on Codex, gpt-5.6-sol

8. **SC-8: An explicit Chat that can't run is refused**
   - **Given** a workspace on an SSH host
   - **When** a caller runs `quirky agent launch --agent chat --engine claude`
   - **Then** nothing starts, and the caller gets an error naming the blocker. No terminal agent starts in its place.
   - **Walkthrough:**
     1. `quirky agent launch --agent chat --engine claude` in an SSH workspace
   - **Data after:** ✗ refused: Chat needs a Quirky host; no tab created

### Identity

9. **SC-9: A chat reads as Chat everywhere on an updated client**
   - **Given** a Chat on Claude, Opus 5.5, titled "fix date parser"*, that is working, and a Claude terminal agent that is idle
   - **When** the owner looks at the tab bar and the sidebar, the chat finishes, and a script runs `quirky worktree ps`
   - **Then** the chat tab shows the Chat icon with a Claude badge and the conversation name. The sidebar shows "Chat · Claude Opus 5.5". The notification reads "Chat · Claude finished". `worktree ps` reports agent chat, engine claude. The terminal agent shows as Claude everywhere.
   - **Screen states:**

     | Surface      | Chat on Claude                             | Claude terminal        |
     | ------------ | ------------------------------------------ | ---------------------- |
     | Tab          | Chat icon, Claude badge, "fix date parser" | Claude icon, "Claude"  |
     | Sidebar      | Chat · Claude Opus 5.5, working            | Claude, terminal, idle |
     | Notification | Chat · Claude finished "fix date parser"   | unchanged              |
     | worktree ps  | agent chat, engine claude                  | agent claude           |

10. **SC-10: Older readers still see the engine**
    - **Given** the same Chat on Claude
    - **When** a released phone app, or a CLI from before this change, reads status
    - **Then** it reports the chat as claude, as it does today

11. **SC-11: Continue moves a conversation between Chat and terminal**
    - **Given** a Claude terminal agent tab and a Chat tab on Claude
    - **When** the owner opens each tab's menu
    - **Then** the terminal tab offers "Continue in Chat", which opens the conversation as a Chat on Claude. The Chat tab offers "Continue in Claude terminal". Both behave as today's Continue items do.

12. **SC-12: A chat counts against its engine's account**
    - **Given** a Chat on Claude bound to the owner's work Claude account
    - **When** the chat runs turns
    - **Then** usage counts against that Claude account's meters, as a Claude chat does today

### Upgrade

13. **SC-13: Someone who had Chat UI on keeps a chat-first default**
    - **Given** Chat UI was on, the default agent was Claude, and Chat providers had pi switched off
    - **When** the owner launches the updated app for the first time
    - **Then** the default agent becomes Chat, New chats start on becomes Claude with the model Claude chats already default to, Chat engines has pi off, and a one-time toast explains the change with Open settings and Got it
    - **Data before:** **Settings**: Chat UI on; default agent Claude; Chat providers: pi off
    - **Walkthrough:**
      1. The app starts and finds Chat UI was on.
      2. Claude can run as a chat, so the default agent becomes Chat, starting on Claude.
      3. Chat providers carries over as Chat engines.
      4. The toast shows once.
    - **Data after:** **Settings**: ✓ default agent Chat; ✓ New chats start on Claude; ✓ Chat engines: pi off; ✗ no Chat UI switch
    - **Toast:**

      "Chat is now its own provider. Your default agent is now Chat on Claude, so new tabs still open chats. Claude, Codex and the other agents always open in a terminal." Buttons: Open settings, Got it.

14. **SC-14: Someone who had Chat UI on with a default that can't chat**
    - **Given** Chat UI was on and the default agent was an agent with no chat engine, such as aider*
    - **When** the owner launches the updated app for the first time
    - **Then** the default agent stays aider*, Chat appears as a row in the New tab menu, and a one-time toast explains the change with Open settings and Got it
    - **Toast:**

      "Chat is now its own provider. Pick Chat from the New tab menu. Claude, Codex and the other agents always open in a terminal." Buttons: Open settings, Got it.

15. **SC-15: Someone who never had Chat UI on sees no change in what their default opens**
    - **Given** Chat UI was off and the default agent is Codex
    - **When** the owner launches the updated app
    - **Then** the default agent stays Codex and opens a terminal, Chat appears as a row in the New tab menu, and no toast shows

16. **SC-16: Existing chats become Chat tabs**
    - **Given** open "Claude Chat" and "Codex Chat" tabs from before the update
    - **When** the owner opens the updated app
    - **Then** both show as Chat tabs with Claude and Codex badges, report as Chat in status, and resume, rewind and compact as before

### Phone and mixed versions

17. **SC-17: Updated phone starts a chat from one Chat entry**
    - **Given** the updated phone app paired with an updated desktop
    - **When** the owner opens New session
    - **Then** Chat is one entry with the engine and model hint, its composer has the engine picker, and Claude and Codex rows open terminals

18. **SC-18: Released phone app keeps starting chats**
    - **Given** a released phone app that doesn't know about Chat, paired with an updated desktop
    - **When** the owner starts a Claude chat from the phone, as they can today
    - **Then** the chat starts. The host answers the app's "may I start a chat?" question with yes wherever a chat can run, since no Chat UI switch is left to consult. The app shows the chat under Claude.

19. **SC-19: Chat on an older paired host**
    - **Given** an updated desktop paired with a host running a build from before this change, where chats already run
    - **When** the owner starts a Chat on Claude in a workspace on that host
    - **Then** the chat starts. The desktop shows it as Chat, while that host's own status and phone readers report it as Claude until the host updates.

## Screens

The signed-off mock is [mock/mock.html](mock/mock.html), with the inventory in [mock/screens.md](mock/screens.md). Each item below must match the mock.

- **New tab menu**
  - [ ] Default: matches mock
  - [ ] Chat as default agent: matches mock
  - [ ] SSH (Chat disabled with reason): matches mock
  - [ ] Loading (skipped in the mock): uses the existing check-failed row
- **New chat**
  - [ ] Picker open (engine, model, effort): matches mock
  - [ ] After send (engine fixed): matches mock
  - [ ] No engines: matches mock
  - [ ] Error (skipped in the mock): the chat view's existing error card
- **Tabs and sidebar status**
  - [ ] Default: matches mock
  - [ ] Menus (Continue in Chat, Continue in Claude terminal): matches mock
- **Settings: agents and chat**
  - [ ] Default (Chat engines, no Chat UI in Experimental): matches mock
  - [ ] Chat as default agent (New chats start on): matches mock
- **First launch after update**
  - [ ] Had Chat UI on (toast): matches mock
- **Phone: new session**
  - [ ] Default: matches mock

These mocked elements have no component in the repo yet, so each is an open question for the build:

- [ASK: Which component draws the engine hint on the Chat row? Menu rows have no trailing meta text today.]
- [ASK: Which component is the engine column in the composer picker? SettingsChip lists one agent's models only.]
- [ASK: Which component shows the fixed engine chip after the first send?]
- [ASK: Which component draws the no-engine message in the composer?]
- [ASK: Which component draws the engine badge on the Chat tab icon?]
- [ASK: Which components draw the terminal tab and the sidebar row with secondary engine text? Both use bespoke markup today.]
- [ASK: Which components draw the phone's Chat entry and agent rows in the new layout?]

## In scope and out of scope

**In scope:**

- Chat as a provider on every launch surface: desktop menus, default agent, empty workspace, CLI, orchestration, automations and phone.
- The identity projection for tabs, status, notifications, running-agent lists, `worktree ps` and phone tabs, gated by a client capability.
- The engine column in the composer's model picker.
- The New chats start on and Chat engines settings.
- Removing the Chat UI switch, with its one-time carry-over and toast.
- The renamed Continue items.
- Mixed-version behavior for released phones and older hosts.

**Out of scope:**

- Changing a chat's engine mid-conversation. It's being handled in another worktree.
- A Quirky-owned harness that calls model APIs directly. It would have to bill through an API key instead of the owner's subscription.
- Changing session records, the journal or `agentSession.*`.
- A Chat model catalog that spans engines. Each engine keeps its own.
- Opening chats in the browser client or on SSH hosts.

## Decisions Locked

**Provider shape**

- One Chat provider. The engine and model are picked inside the chat, and agent rows always open terminals.
- The provider is named Chat.
- Approach: Chat lives above the engine. Records and the wire keep the engine, and Chat is a launcher entry, a tab identity and a capability-gated status projection.

**Headless launch defaults**

- A launch that names an agent without asking for chat gets a terminal, always.
- Callers ask for chat with `--agent chat --engine <x>`. `--agent <x> --surface chat` keeps working with the same meaning.
- Chat can be the default agent, with a separate default engine and model for new chats (New chats start on).
- An explicit Chat request that can't run is refused with the blocker named. It never falls back to a terminal.

**Identity**

- Every chat tab shares one Chat icon with a small engine badge. The title is the conversation name.
- Status reports agent Chat, with the engine and model as secondary detail, in the sidebar, notifications, `worktree ps` and on the phone.
- The engine is picked in the composer's model picker, which gains an engine column.
- Changing the engine mid-chat is out of scope here, and handled in another worktree.

**Existing chats and settings**

- The Chat UI switch is removed. If it was on and the default agent can run as a chat, the default agent becomes Chat with that engine.
- Chat providers becomes Chat engines. It controls the engine picker only, and existing choices carry over.
- Existing chats show as Chat tabs on their engine. No data is migrated.
- The Continue items stay, renamed to Continue in Chat and Continue in the engine's terminal.
- A one-time toast tells someone who had Chat UI on what moved. It was approved in the mock.

**Phone, remote and older clients**

- The updated phone has one Chat entry with the engine picker in its composer. Phone agent rows open terminals.
- Released phones see chats under their engine and can still start Claude and Codex chats.
- An older paired host gets chats in the old engine-plus-chat form. Its status reports the engine until it updates.
- Where Chat can't run (SSH, browser client), the Chat row is shown disabled with the reason.

**Success and review**

- Done means a week of real use on desktop and phone with no launch opening the wrong kind of tab, and nothing on an updated client reporting a chat as its engine. Blockers are fixed forward.
- UX review: looks right at v1, with no pins.

## Industry Insights

- VS Code makes the harness a session-level choice (Copilot, Claude, Codex) and groups models under it. Changing the model never changes the harness, and harness handoffs are one-way. ([VS Code: Choose an agent harness](https://code.visualstudio.com/docs/agents/run/agent-harnesses))
- Conductor uses one harness and one model per chat tab, and has no native agent of its own. ([Conductor: Harnesses](https://www.conductor.build/docs/reference/harnesses))
- T3 Code puts the agent, model and effort in one picker in the message box. Switching agents carries a trimmed copy of the conversation. ([T3 Code agents](https://t3code.org/agents))
- Zed keeps external agents as ACP peers that own their models, auth and config, next to its built-in agent. ([Zed: External agents](https://zed.dev/docs/ai/external-agents))
- Warp runs third-party CLI agents in terminal panes and keeps them out of its own conversation threads. ([Warp: CLI agents](https://docs.warp.dev/agents/cli-agents/overview/))
- Anthropic's terms bar third-party apps from offering claude.ai login. A Quirky-owned harness calling the API would need an API key, while wrapping the unmodified Claude Code binary keeps subscription billing. ([Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), [Agent SDK with your plan](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan))
- An exported `ANTHROPIC_API_KEY` silently wins over a subscription login in Claude Code and the Agent SDK, so a chat's billing path depends on the child environment. ([Claude Code authentication](https://code.claude.com/docs/en/authentication))
- Sessions created by the SDK and `claude -p` are hidden from Claude Code's own session picker but resume by ID, which matters for Continue in Claude terminal. ([Claude Code sessions](https://code.claude.com/docs/en/sessions))

## Deferred Ideas

- [tech-spec] How does a reader declare the identity capability, and which status, `worktree ps` and mobile-tab payloads carry the engine detail?
- [tech-spec] Which callers still read `experimentalNativeChat` or `nativeChatProviders`, including the host's create-support answer for released phones, the cohort migration and the empty-workspace default, and how does each change?
- [tech-spec] Is the Chat UI carry-over a persistence migration or a first-launch check, and how does it stay one-time across a downgrade and re-upgrade?
- [tech-spec] How does `agent.launch` accept `agent: chat` with `engine` without strict-params rejection on older hosts, and does the desktop always send the old form to a host that lacks the new capability?
- [tech-spec] Does Chat need a `TuiAgent` entry for the default agent setting, or does the default-agent setting grow a separate Chat value?
- [tech-spec] Where does New chats start on live, and how does it relate to the per-engine model preferences that exist today?

## Glossary

- **Chat:** the provider. A structured chat session, whatever engine runs it.
- **Engine:** the agent that runs a chat: Claude, Codex, pi or an ACP agent. It is the session record's provider.
- **Terminal agent:** an agent started from its own row, running in a terminal tab.
- **Identity projection:** the one place that turns a chat session into what is displayed, Chat plus the engine and model.
- **New chats start on:** the engine and model a new chat opens with.
- **Chat engines:** the setting listing which engines Chat's picker offers. It replaces Chat providers.
- **Chat UI:** the removed experimental switch that made agent rows open chats.

## Status & amendments

Status: Approved (2026-11-30), signed off with the seven component gaps open for the build. Tech spec: written ([tech.md](tech.md)); gate fired because the work crosses shared, host, renderer, CLI and mobile code

**Amendments:**

- 2026-11-30: SC-14 resolved. The one-time toast shows with variant copy when the old default agent can't run as a chat. The owner didn't answer the build-time question, so its default was applied.
- 2026-11-30: People who had the Chat UI on but opened agent tabs in the terminal by default fall under "any other default". They keep a terminal default and see the `default-unchanged` toast, because people keep what their default opened.
