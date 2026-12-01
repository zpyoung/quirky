# Switch a native chat's harness mid-session

This spec covers letting the owner move a running native chat from one harness to another (Claude to Codex, Codex to pi, and back) without starting a new chat or re-explaining the task. It's written for the owner, who signs it off, and for the agents that build it. It builds on the [native chat port](../2026-11-25-native-chat-port/logic.md), which put every native chat on the agent-session engine.

## What changes for the owner

A native chat's harness is no longer fixed when the chat starts. The composer's model chip lists every harness the chat's host can run, each with its models. Picking another one switches the chat in place. The tab, title and transcript stay, a switch row marks the boundary, and the next message goes to the new harness along with a handoff built from the chat's own history. Switching back resumes the earlier harness's own session. Rewind and fork work across the boundary. It works the same on remote hosts and on the phone.

The owner wants this for four reasons: a usage limit running out mid-task, wanting another model's strengths, moving routine work somewhere cheaper or faster, and a provider outage.

## Conceptual model

A chat stops being one harness's session and becomes a conversation that harnesses take turns driving.

1. **The chat keeps one identity for life.** Its tab, title, sidebar entry, transcript, workspace, scratch folder and visuals never change on a switch.
2. **Underneath, it holds an ordered chain of segments.** A segment is one harness's continuous stretch of the chat, with that harness's own session, model, effort, permission mode and account.
3. **Only the last segment is live.** Sending, settings, slash commands, rewind support and the usage meters come from it. Earlier segments are history that can be reopened. Switching back to a harness resumes its most recent segment, and rewinding to an old turn reopens the segment that made it.
4. **Quirky's journal is the only record every harness can read.** Each harness's own session file holds only its own view. Whenever a harness needs to catch up, Quirky builds the catch-up from the journal. It never asks the outgoing model to summarize, and it never copies one provider's session format into another.

T3 Code ships the same shape: a thread owns a sequence of provider sessions, and a transition policy picks resume or handoff.

## How data flows

**Switching.** The owner picks a harness and model on the client. The client sends the switch to the host that owns the chat. The host closes the live segment, opens a new one for the target harness, and writes a switch item to the journal. When the target harness already drove this chat, the host reopens that segment instead. No model is called yet.

**The first message.** The host builds the handoff from the journal when the owner's next message arrives. A harness that is new to the chat gets a full handoff. A harness that is coming back gets a catch-up handoff. The host sends the handoff and the message together as that harness's first turn. The journal stores the owner's text as the message and the exact handoff on the switch item, so the transcript shows only what the owner typed and the switch row can show the handoff.

**Clients.** Desktop and phone read switch items like any other journal item. A client that doesn't know switch items gets them as plain status rows.

**Remote.** The journal, handoff and scratch folder live on the host that runs the agent, as they do now. A switch can only target harnesses that host lists.

## Key decisions and why

1. **One chat with a chain of segments, not linked sessions.** Tabs, sidebar, phone, CLI, scratch folder and remote subscriptions keep pointing at one chat, so none of them has to stitch sessions together. Older clients keep showing one chat. The cost is that the engine's "one record, one agent" rule has to become segment-aware.
2. **The handoff is the journal transcript, never a model's summary.** Research found that summaries written by the outgoing model drop decisions and get re-debated, and in one reported case the summary became the new history and hid earlier messages. A verbatim transcript has no summarizer to drift.
3. **Tool calls become one line each, and reasoning never crosses.** Native tool-call formats and thinking blocks aren't portable between providers. Replaying them has broken other harnesses (mismatched tool-call ids, a model imitating tool calls as text). One line per call keeps the facts: which files changed, what ran, what failed.
4. **The handoff rides in front of the next message.** The switch itself is instant and costs nothing. It adds no extra exchange to the chat, and nothing is sent that the owner didn't type.
5. **Switching back resumes the harness's own session.** That keeps everything that harness knew, including its own tool history, and only the missed turns are sent. T3 Code and Codemux both do this.
6. **A switch never grants more access.** A permission mode the target lacks drops to the closest mode with equal or less access.
7. **Switch only between turns, or by stopping the turn.** Every shipping product refuses a switch mid-turn. Here the owner can stop and switch in one step instead of waiting.

## Behavior and scenarios

### Picking a harness

1. **SC-1: The model chip lists harnesses with their models**
   - **Given** a chat on Claude (Opus 5.5, high) on a host with Claude, Codex, pi and omp installed and signed in; Codex drove this chat earlier on gpt-6, high
   - **When** the owner opens the composer's model chip
   - **Then** the chip lists Claude (current), Codex, pi and omp; Codex's models are listed with gpt-6, high preselected and marked "last used in this chat"; pi and omp preselect their own default model
   - **Screen states:**

     | Element      | Shown                                                                               |
     | ------------ | ----------------------------------------------------------------------------------- |
     | Harness list | ✓ Claude (current), Codex, pi, omp                                                  |
     | Codex models | ✓ gpt-6, high, marked "last used in this chat"                                      |
     | Footer       | ✓ "Switches on your next message", plus a permission note when the mode will change |

2. **SC-2: Harnesses the host can't run are shown but disabled**
   - **Given** a chat on a remote host where omp isn't installed and pi is signed out
   - **When** the owner opens the model chip
   - **Then** omp shows "not installed on build-box" and pi shows "signed out, sign in in Accounts"; neither can be picked

3. **SC-3: /switch does the same from the keyboard**
   - **Given** a chat on Claude
   - **When** the owner types `/switch co` in the composer
   - **Then** the suggestion list offers `/switch codex` with its preselected model; choosing it switches exactly as picking from the chip would

4. **SC-4: A host with one harness shows no harness list**
   - **Given** a host where only Claude is installed
   - **When** the owner opens the model chip
   - **Then** the chip shows Claude's models only, as it does today

### Committing the switch

5. **SC-5: Switching an idle chat is instant and silent**
   - **Given** an idle chat on Claude in accept-edits, with 62k tokens used and 31% of the context window filled
   - **When** the owner picks Codex, gpt-6, high
   - **Then** a switch row appears at the end of the transcript; the header and chip show Codex, gpt-6, high; the usage meters restart for Codex; permission becomes ask and a note under the switch row says so; Codex is started in the background; no message is sent to any model
   - **Data before:** **Chat**: live segment Claude, Opus 5.5, accept-edits; usage 62k tokens, 31% context
   - **Walkthrough:**
     1. The owner picks Codex, gpt-6, high in the chip
     2. The host closes the Claude segment and opens a Codex segment
     3. The host writes a switch item: Claude to Codex, handoff pending
   - **Data after:** **Chat**: ✓ live segment Codex, gpt-6, high, ask; ✓ usage 0 tokens; **Switch item**: Claude to Codex, "Permission is now ask: Codex has no accept-edits"

6. **SC-6: Switching mid-turn asks once**
   - **Given** Claude is mid-turn and has written part of a reply
   - **When** the owner picks Codex
   - **Then** a dialog asks "Stop this turn and switch to Codex?"; (a) Stop and switch stops the turn, keeps the partial reply in the transcript and in the handoff, and commits the switch; (b) Cancel closes the dialog and Claude keeps working

7. **SC-7: Background work is listed and stopped on confirm**
   - **Given** Claude has two subagents and one shell command running in the background
   - **When** the owner picks Codex
   - **Then** a dialog lists what will stop ("2 subagents: audit retry call sites, write backoff tests; 1 shell: pnpm vitest --watch"); Stop and switch stops them, puts their results so far into the handoff, and commits the switch; Cancel changes nothing

8. **SC-8: A pending approval is carried over**
   - **Given** Claude is waiting for the owner's OK to run `rm -rf build && pnpm build`
   - **When** the owner picks Codex and confirms "Switch and carry it over"
   - **Then** Claude's request is cancelled; the handoff pins "Claude was waiting for your OK to run rm -rf build && pnpm build" as an open item; Codex raises it again under Codex's own permissions if it still needs it
   - **Data before:** **Claude segment**: pending approval "run rm -rf build && pnpm build"
   - **Walkthrough:**
     1. The owner picks Codex; the dialog shows the pending request
     2. The owner confirms; the host cancels Claude's request
     3. The owner sends the next message; the handoff opens with the pinned open item
   - **Data after:** **Claude segment**: ✗ approval cancelled; **Handoff**: ✓ pinned "Pending: Claude was waiting for your OK to run rm -rf build && pnpm build"

9. **SC-9: A pending question is carried over the same way**
   - **Given** Claude asked the owner "Keep the old retry limit of 3, or raise it to 5?" and is waiting
   - **When** the owner switches to Codex
   - **Then** the question is cancelled on Claude and pinned in the handoff as an open question Codex can ask again

### The first message after a switch

10. **SC-10: The handoff rides in front of the next message**
    - **Given** a chat just switched from Claude to Codex, with 42 earlier turns
    - **When** the owner sends "now add a test for the 503 retry path"
    - **Then** Codex receives the handoff followed by the owner's message; the transcript shows only the owner's message; the switch row reads "Switched Claude → Codex · handed over 42 turns (18k tokens)" and expands to the exact handoff; Codex's first reply continues the task without asking the owner to re-explain

11. **SC-11: A failed or cancelled send keeps the handoff pending**
    - **Given** a chat just switched to Codex, handoff not yet sent
    - **When** the owner's first message fails to send, or the owner stops it before Codex accepts it
    - **Then** the handoff stays pending and goes in front of the next message the owner sends

12. **SC-12: A leading native command doesn't consume the handoff**
    - **Given** a chat just switched to Codex, handoff not yet sent
    - **When** the owner's first message is a Codex native command such as `/review`
    - **Then** the command runs on its own; the handoff waits for the owner's next conversational message

13. **SC-13: A harness that can't start leaves the chat where it was**
    - **Given** a chat on Claude, and Codex isn't signed in on this host
    - **When** the owner picks Codex
    - **Then** Quirky tries to start Codex without sending it anything; it fails, so an error row says "Couldn't start Codex: not signed in on this host. The chat stays on Claude." with links to pick another harness or open Accounts; the chat stays on the Claude segment; nothing the owner typed is involved

### What a handoff contains

14. **SC-14: Pinned items come first, then the transcript**
    - **Given** a chat with an approved three-step plan (two steps done), one image attachment and a run of tool calls
    - **When** a handoff is built
    - **Then** it opens with the approved plan and its open todos, marked as agreed; then the transcript, with user and assistant text verbatim, each tool call as one line, and the image as its file path; no thinking, raw tool output or provider metadata
    - **Handoff text:**

      ```
      Agreed plan (approved):
        1. Treat 502/503/504 as retryable  [done]
        2. Jittered exponential backoff     [done]
        3. Tests for the retry path         [open]

      User: the retry loop gives up after one attempt on 503s
      Claude: Found it: shouldRetry only checks 429...
        [tool] Edited src/main/net/fetch-retry.ts (+14 -3)
        [tool] Ran pnpm vitest fetch-retry: 4 passed
      User: [image: ~/Library/Application Support/quirky/agent-session-attachments/503-trace.png]
      ```

15. **SC-15: An unapproved plan draft is pinned as not yet approved**
    - **Given** Claude is in plan mode with a drafted plan the owner hasn't approved
    - **When** the owner switches to Codex
    - **Then** the draft is pinned at the top of the handoff marked "not yet approved"; Codex starts in ask mode

16. **SC-16: A transcript too long for the target keeps the start and the recent turns**
    - **Given** a chat with 212 turns, and the target's context window fits only about 61 of them
    - **When** the owner switches to pi and sends the next message
    - **Then** the handoff holds the owner's first message, a marker "151 earlier turns omitted" with the path to a full transcript file in the chat's scratch folder, then the most recent turns verbatim; nothing is summarized; the switch row reads "handed over 61 of 212 turns"
    - **Data before:** **Chat**: 212 turns; **pi**: room for about 61 turns*
    - **Walkthrough:**
      1. The host takes the owner's first message
      2. The host fills the rest of the budget with turns from the newest backward: 60 turns fit*
      3. The host writes the full transcript to the scratch folder and inserts the marker between the two parts
    - **Data after:** **Handoff**: ✓ first message; ✓ "151 earlier turns omitted. Full transcript: (path)"; ✓ last 60 turns verbatim; **Switch row**: "61 of 212 turns"

### Switching back

17. **SC-17: Switching back resumes the harness's own session**
    - **Given** a chat that went Claude to Codex, and Codex then made 3 turns
    - **When** the owner switches back to Claude and sends "review what codex did"
    - **Then** Claude's earlier session is resumed; Claude gets a catch-up handoff with the pinned items and the 3 Codex turns only; Claude's model and effort come back to what it last used here; the switch row reads "Switched Codex → Claude · resumed Claude's session, handed over 3 Codex turns"
    - **Data before:** **Claude segment 1**: session resumable, Opus 5.5, high; **Codex segment 2**: 3 turns
    - **Walkthrough:**
      1. The owner picks Claude; the host reopens Claude's most recent segment
      2. The owner sends the message; the host builds a catch-up handoff from the turns after segment 1 ended
    - **Data after:** **Claude segment 3**: ✓ continues segment 1's session, Opus 5.5, high; **Switch row**: "resumed Claude's session, handed over 3 Codex turns"

18. **SC-18: A session that can't be resumed gets a full handoff**
    - **Given** a chat that went Claude to Codex and back, and Claude's earlier session can't be resumed (deleted, expired, its account is gone, or the catch-up wouldn't fit)
    - **When** the owner sends the first message after switching back
    - **Then** Claude starts a fresh session with a full handoff; the switch row says it started fresh

### Rewind and fork across a switch

19. **SC-19: Every turn shows which harness made it**
    - **Given** a chat that switched from Claude to Codex
    - **When** the owner looks at a turn made before the switch
    - **Then** the turn is labelled Claude with a "before switch" badge; its actions menu offers "Rewind here (back to Claude)" and "Fork from here (new Claude chat)"

20. **SC-20: Rewinding to an earlier harness's turn returns the chat to that harness**
    - **Given** a chat that went Claude to Codex, with 6 Codex turns after the switch
    - **When** the owner rewinds to the last Claude turn and confirms
    - **Then** the confirm said "The 6 Codex turns after it are removed from the chat"; the Codex turns and segment are removed; the chat is on Claude at that turn, rewound natively through Claude's session; file edits made after that turn stay on disk

21. **SC-21: Rewinding on a harness without native rewind starts it fresh**
    - **Given** a chat that went omp to Claude
    - **When** the owner rewinds to an omp turn
    - **Then** omp starts a fresh session with a full handoff up to that turn; the confirm dialog says so beforehand

22. **SC-22: Fork uses the harness that made the turn**
    - **Given** a chat that went Claude to Codex
    - **When** the owner forks from a Claude turn
    - **Then** a new chat opens on Claude, seeded with a full handoff up to that turn; forking from an omp or opencode turn uses that harness's native copy instead; fork is available on every harness, not only those with a native copy

### Settings and what carries over

23. **SC-23: Permission never escalates on a switch**
    - **Given** a chat in each of these modes
    - **When** the owner switches as shown
    - **Then** the mode lands as in the table, and a note under the switch row appears whenever it changed
    - **Permission mapping:**

      | From                | To        | Lands in      |
      | ------------------- | --------- | ------------- |
      | Claude accept-edits | Codex     | ✓ ask         |
      | Claude auto         | Codex     | ✓ auto        |
      | Codex auto          | omp (ACP) | ✓ ask         |
      | Claude full-access  | Codex     | ✓ full-access |
      | Codex ask           | Claude    | ✓ ask         |

24. **SC-24: Harness-specific toggles start at the target's defaults**
    - **Given** Claude with fast mode on
    - **When** the owner switches to Codex
    - **Then** Codex's fast mode, service tier and personality are Codex's own defaults; switching back to Claude restores fast mode on

25. **SC-25: The account is the target's default, remembered per chat**
    - **Given** two Codex accounts, with Personal as the default
    - **When** the owner switches this chat to Codex, later switches away, then back
    - **Then** Codex runs on Personal both times; if that account is removed in between, the switch back uses the current default and starts fresh with a full handoff

26. **SC-26: The chat's own things carry over untouched**
    - **Given** a chat in a folder workspace with inline visuals and a scratch folder
    - **When** the owner switches harness
    - **Then** the tab, title, transcript, workspace, launch directory, visuals, visual panel and scratch folder are unchanged; the composer's command list becomes the new harness's own

### Remote, phone and mixed versions

27. **SC-27: A remote chat switches among that host's harnesses**
    - **Given** a chat on remote host build-box
    - **When** the owner opens the model chip
    - **Then** the list is headed "Harness on build-box" and shows only build-box's harnesses; the switch, the handoff and the scratch folder all happen on build-box

28. **SC-28: The phone can switch**
    - **Given** a phone paired with mac-studio, viewing a chat on Claude
    - **When** the owner taps the harness chip
    - **Then** a sheet titled "Switch harness on mac-studio" lists the harnesses with their preselected models; picking one switches the chat exactly as on desktop

29. **SC-29: An older host doesn't offer switching**
    - **Given** a client connected to a host whose Quirky predates harness switching
    - **When** the owner opens the model chip
    - **Then** no harness list is shown; the phone shows "Update Quirky on mac-studio to switch harness in this chat"; no switch is ever sent to that host

30. **SC-30: An older client still shows the chat**
    - **Given** a desktop or phone app that predates harness switching, viewing a chat that was switched on a newer host
    - **When** it renders the transcript
    - **Then** each switch row appears as a plain status row; the chat keeps working; the harness icon may show the old harness until the client refreshes

## Screens

The signed-off mock is [mock/mock.html](mock/mock.html), with its inventory in [mock/screens.md](mock/screens.md). It is the visual target. The build follows STYLEGUIDE.md and the shadcn primitives, and never lifts mock code.

- **Composer harness picker**
  - closed: matches mock
  - open: matches mock
  - unavailable: matches mock
  - slash-command: matches mock
- **Switch confirm**
  - mid-turn: matches mock
  - background: matches mock
  - pending: matches mock
- **Chat after a switch**
  - collapsed: matches mock
  - expanded: matches mock
  - switched-back: matches mock
  - trimmed: matches mock
  - failed: matches mock
- **Rewind or fork before the switch**
  - actions: matches mock
  - confirm: matches mock
- **Phone**
  - picker: matches mock
  - older-host: matches mock

Open questions from mocked elements with no existing component:

- Remembered model hint in the picker: a new label inside SettingsChip, or a badge?
- The list of what will stop, in Switch confirm.
- The switch row: a new transcript row. ForkRow and ModeMarkerRow are the nearest existing patterns.
- The permission or mode change note under the switch row.
- The omitted-turns marker inside the expanded handoff.
- The fresh-session note in the rewind confirm.
- The phone's harness chip, harness-and-model sheet and older-host note: the mobile app's components weren't surveyed.

## In scope and out of scope

**In scope:**

- Every chat harness the host lists: Claude, Codex, pi and the ACP agents.
- Desktop, remote hosts and the phone.
- Switching back with resume, rewind and fork across a switch, and the handoff rules above.

**Out of scope:**

- **Automatic switching.** Nothing switches on its own when a usage limit hits or a provider goes down. It's captured as a deferred idea.
- **Terminal-pane agents and legacy bridge chats.** Only native chats on the agent-session engine switch. The terminal "continue in new session" handoff is unchanged.
- **Model-written handoff summaries.**
- **Translating harness config.** MCP servers, skills, hooks and system prompts stay each harness's own.
- **Cross-harness reasoning.** Thinking blocks and raw tool output never cross.
- **A chat-wide usage total across harnesses.**
- **A CLI switch command.** It's captured as a deferred idea.
- **Reverting files on rewind.** Rewind moves the conversation only, as it does today.

## Decisions Locked

**Context carry-over**

- Payload: a transcript built from the Quirky journal, fit to the target's context window.
- Tool history: one line per tool call.
- Delivery: the handoff rides in front of the next user message.
- Visibility: a collapsed switch row that expands to the exact handoff.
- Too long: keep the first message and the most recent turns verbatim, with a marker giving the path to the full transcript.
- Plans: the approved plan and open todos are pinned at the top of the handoff.
- Images: attachments are handed over as file paths.

**Chat continuity**

- Shape: one continuous chat with a switch row.
- Switch back: resume the harness's own session plus a catch-up handoff; a full handoff if the session can't be resumed.
- Older turns: rewind can cross a switch and returns the chat to that turn's harness.
- No native rewind: a fresh session on that harness, seeded with the transcript up to the turn.
- Fork: uses the harness that made the turn, and works on every harness through a handoff where no native copy exists.
- Usage: the header meters show the live segment only.

**Settings mapping**

- Model: picked in the switch menu; defaults to the harness's last model in this chat, else its own default.
- Permissions: the same mode if it exists, else the closest one with equal or less access; noted under the switch row.
- Plan mode: an unapproved draft is pinned as not yet approved, and the target starts in ask.
- Account: the target's default account, remembered for the chat.

**Trigger and timing**

- Where: the composer's model chip becomes harness plus model, with a `/switch` command.
- Mid-turn: ask once, stop and switch or cancel; the partial turn is kept.
- Pending approval or question: cancelled on the old harness and carried into the handoff as a pinned open item.
- Background work: a confirm lists what's running, stops it, and hands over results so far.

**Purpose and scope**

- Why switch: usage limits, model strengths, cost or speed, provider outages.
- Harnesses: every chat harness the host lists.
- Surfaces: remote hosts and the phone in v1.
- Success: the first reply after a switch continues the task without re-asking or redoing work.

**Approach and review**

- Approach: one chat with a chain of harness segments.
- UX review: signed off at mock v1 with no pins.

## Industry Insights

- **The shipping pattern is a new provider session seeded from the app's own transcript.** T3 Code binds each thread to provider sessions and builds a "budgeted transcript transfer" from its event log when native resume isn't possible ([T3 Code PR #2829](https://github.com/pingdotgg/t3code/pull/2829), [discussion #6795](https://github.com/pingdotgg/t3code/discussions/6795)). Codemux stores a one-shot seed delivered with the next turn, keeps it pending through failed sends and stops, and lets a leading native command bypass it ([Codemux PR #562](https://github.com/Zeus-Deus/codemux/pull/562)). 20x builds a recap from its own database and strips tool calls and reasoning ([20x PR #556](https://github.com/peakflo/20x/pull/556)).
- **Summaries written by the outgoing model are where handoffs go wrong.** A switch summary saved as a compaction boundary hid earlier history from the model ([bridge-harness #1085](https://github.com/Atharva-Kanherkar/bridge-harness/issues/1085)). Exported chat histories made the new agent "re-debate everything" ([HN](https://news.ycombinator.com/item?id=47934325)). Plans drift unless they're handed over as an explicit contract ([r/ClaudeAI](https://www.reddit.com/r/ClaudeAI/comments/1v7h42s/plan_drift_between_opus_5_planning_and_sonnet_5/)).
- **Provider-native state doesn't cross providers.** Thinking blocks are bound to model and account ([Anthropic: preserved thinking](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking)). Foreign tool-call ids and formats have hung sessions or made a model print tool calls as text ([openclaw #7107](https://github.com/openclaw/openclaw/issues/7107), [openclaw #15043](https://github.com/openclaw/openclaw/issues/15043)).
- **Every switch costs one uncached read of the whole context.** Each Claude model keeps its own prompt cache, so a switch re-reads the full history ([Claude Code: prompt caching](https://code.claude.com/docs/en/prompt-caching)). That's why switching sits between turns.
- **Resume depends on things a switch has to replay.** Claude Code's resume doesn't restore per-launch flags such as tools, MCP config and settings, and its JSONL format is internal and changes between versions ([Claude Code: sessions](https://code.claude.com/docs/en/sessions)). This supports building handoffs from Quirky's journal, not from provider files.
- **ACP standardizes resume within one agent, not moving history between agents** ([ACP v2 migration](https://agentclientprotocol.com/protocol/v2/migration), [Zed external agents](https://zed.dev/docs/ai/external-agents)).
- **Handoffs measurably help.** Handing over predecessor context cut successor agent events by 20 to 59% and prompt tokens by 42 to 63% on SWE-bench Verified ([Handoff Debt, arXiv 2606.02875](https://arxiv.org/html/2606.02875)).

## Deferred Ideas

- Automatic switch when a usage limit hits or a provider is down, suggested or automatic.
- `quirky chat switch` CLI command.
- [tech-spec] How the record, lease, provider-handle namespace check and `agentDrivesSession` become segment-aware.
- [tech-spec] The host capability name and gating for switch requests and the new journal item, plus the mobile RPC goldens it updates.
- [tech-spec] Token estimation for the handoff budget per harness.
- [tech-spec] Where the full-transcript file lives and how it's refreshed in the scratch folder.

## Glossary

- **Harness**: an agent Quirky drives in a native chat: Claude, Codex, pi, or an ACP agent such as omp, opencode or grok.
- **Segment**: one harness's continuous stretch of a chat, with its own provider session and settings.
- **Live segment**: the last segment, which receives messages and sets the chat's settings and meters.
- **Switch**: ending the live segment and starting or resuming another. It's shown in the transcript as a switch row.
- **Handoff**: the text Quirky gives a harness so it can continue. It's built from the journal and sent in front of the next message.
- **Full handoff**: the transcript from the start, trimmed to fit when needed.
- **Catch-up handoff**: only the turns a resumed harness missed, plus the pinned items.
- **Pinned items**: the approved plan, open todos, any unapproved plan draft, and any carried-over pending approval or question, placed verbatim at the top of a handoff.

## Status & amendments

**Status:** Approved · Tech spec: [tech.md](tech.md) (authored: crosses engine, wire, renderer and mobile)

**Amendments:**

- 2026-11-30: SC-13 now fails at the switch instead of on the first send. The tech spec found that a message is journaled before the agent starts, so a start failure on send couldn't keep it in the composer. The switch now starts the target harness (sending it nothing), and SC-1's footer and SC-5 say so. Approved by the owner.
