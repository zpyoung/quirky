# Consult and debate with peer models in native chat

This spec lets a native chat's agent ask other harness and model pairs for input, and lets the owner run a short, bounded debate between the chat's agent and one of them. It's written for the owner, who signs it off, and for the agents that build it. It builds on [switching a chat's harness](../2026-11-30-switch-chat-harness/logic.md), which made the journal the record every harness can read. Role-pipeline loops (review, validate, fix) are a separate idea, filed as QRK-24.

## What changes for the owner

A native chat can now pull other models into the conversation without leaving it.

- The chat's agent can ask a peer for a second opinion when it hits a hard part.
- The owner can do the same by typing `@@neon` or `@@fable` in the composer.
- `/debate @@neon 3 <topic>` makes the chat's agent and neon argue a design for three rounds and then agree on a summary.

Peer replies appear in the chat as attributed cards. Peers never edit files.

The owner wants this for three things:

- having Claude Code Opus and omp neon refine a design together
- pinging a stronger model such as Fable for the tricky part of a task
- getting reviews from a different vendor without copying context between apps

## Conceptual model

1. **A chat has one lead.** The lead is the chat's own agent. It's the only participant that edits files and the one the owner talks to.
2. **A peer is another harness and model, running as its own native chat session.** There is one session per chat and peer, on the same host as the chat. It's read-only and runs with nobody watching. Follow-up consults reuse it, so the peer remembers earlier questions in this chat.
3. **A consult is one question to one or more peers.** It fans out in parallel. Each reply lands in the lead's chat as a peer card holding the peer's verbatim answer.
4. **A debate is a bounded exchange between the lead and one peer.** It runs a set number of rounds and ends with a summary the peer checks.
5. **Disagreement stays visible.** When the lead and a peer still disagree, an Open marker stays in the chat until the owner resolves it. The guarantee Quirky can enforce is that the peer's own words are always on screen. How the lead weighs them is an instruction to the lead.
6. **Peers are leaves.** Only the lead and the owner start consults. Quirky refuses a consult that comes from a peer session.

## How data flows

**A lead-started consult.** The lead runs `quirky consult <peer...> "<brief>"` in its shell. The host finds or starts each peer's session and sends it the brief. The command then waits for the replies in chunks, the way `quirky ask` waits for an answer. Each reply goes into the lead's journal as a peer card, and its text comes back to the lead as the command's output. The lead never sees the peer's tool activity, only its final reply.

**An owner-started consult.** The owner sends a message containing `@@peer`. The host sends the peer the owner's message plus the chat's messages so far, trimmed to a budget and with tool calls dropped. When the replies land, the lead takes a turn with the owner's message and the replies in hand.

**A debate.** The host alternates turns between the lead and the peer, sending each the other's latest turn verbatim. It stops after the last round, asks the lead for a summary and asks the peer to check it.

**Clients.** Desktop and phone read peer cards, round markers and Open markers from the journal like any other item. A client that doesn't know them shows plain fallback rows.

**Hosts.** Peer sessions, their journals and their scratch folders live on the host that runs the chat. A peer can only use a harness installed and signed in on that host.

## Key decisions and why

1. **Peers are real sessions, not one-shot runs.** A real session gives the peer memory for follow-ups, a tab the owner can open to see what it read, and "close the tab to start fresh", all without extra machinery. One-shot runs would have to replay the history on every follow-up. One report measured a resumed Codex call at about 160 times the cost of a fresh one.
2. **The lead reaches peers through the `quirky` CLI, not an injected tool.** Every structured harness that can run a shell command can use it. Quirky has no tool injection today, harness support for injected MCP tools is uneven, and tool-call timeouts are shorter than a consult. A chunked wait already works for `quirky ask`.
3. **Peers are read-only, blocked before the write.** Two agents editing one workspace collide. A blocked write leaves nothing to clean up afterwards.
4. **Nothing a peer does waits on a human.** Nobody watches a peer session, so any prompt would hang the lead's consult.
5. **The verbatim reply is always shown.** Research found that multi-model discussion often settles on a wrong answer through sycophancy, and that summaries drop dissenting points. Showing the peer's own words, and keeping disagreements as Open markers, is the part the app can guarantee.
6. **Consults are budgeted, not prompted.** A permission prompt on every consult would make "ask Fable for the tricky part" unusable in long turns. A per-message cap stops a confused lead from draining three vendors' quotas.
7. **Debates are bounded.** Debates that run until the models agree tend to converge on wrong answers and have no cost ceiling. A round limit plus a checked summary gives a clear end.
8. **Each reply records exactly who wrote it.** Aliases like "Fable" move to new models over time. Recording the exact model and harness version on each card is cheap now and impossible to backfill.

## Behavior and scenarios

### Saved peers and the @@ picker

1. **SC-1: Typing @@ lists saved peers and ad hoc options**
   - **Given** saved peers neon (omp, neon-2, high) and sol (omp, sol-1, xhigh), with omp, Claude Code and Codex installed on the chat's host
   - **When** the owner types `@@s` in the composer
   - **Then** the picker lists sol first under "Saved peers", then neon, then "Ad hoc on this host" rows for omp, claude and codex; a single `@` still opens the file picker
   - **Screen states:**

     | Element           | Shown                                               |
     | ----------------- | --------------------------------------------------- |
     | Saved peers group | ✓ sol (omp · sol-1 · xhigh) highlighted, neon below |
     | Ad hoc group      | ✓ omp/, claude/ (pick a model)                      |

2. **SC-2: An ad hoc peer works without saving**
   - **Given** no saved peer for Codex
   - **When** the owner sends `@@codex/gpt-6 is this retry loop bounded?`
   - **Then** a Codex peer on gpt-6 is consulted exactly like a saved peer; nothing is added to Settings > Peers

3. **SC-3: A peer whose harness isn't on the chat's host is shown but disabled**
   - **Given** a saved peer fable (Claude Code) and a chat whose host doesn't have Claude Code installed
   - **When** the owner types `@@`
   - **Then** fable is listed greyed out with "Claude Code isn't installed on this host" and can't be picked; the lead also gets a "not available" error if it tries `quirky consult fable`

4. **SC-4: No saved peers**
   - **Given** Settings > Peers is empty
   - **When** the owner types `@@`
   - **Then** the picker shows "No saved peers yet · save one in Settings" above the ad hoc rows

5. **SC-5: Saving a peer**
   - **Given** Settings > Peers
   - **When** the owner adds a peer named neon with harness omp, model neon-2, effort high
   - **Then** `@@neon` and `quirky consult neon` work from every native chat on any host where omp is installed; on other hosts neon shows as "not installed here"

### Lead-started consults

6. **SC-6: The lead consults two peers and answers their points**
   - **Given** a chat led by Claude Code (Opus) fixing the reattach quarantine, with saved peers neon and fable
   - **When** the lead runs `quirky consult neon fable "Is setting the quarantine flag before swapPty() safe? See src/main/pty/reattach.ts"`
   - **Then** both peers run in parallel; each reply appears as its own card in finish order; the lead's next message names which points it accepts and which it rejects, and why
   - **Data before:** **Lead chat**: 2 messages; **neon session**: none; **fable session**: none
   - **Walkthrough:**
     1. The lead runs the consult; Quirky starts a neon session and a fable session on the chat's host
     2. Each peer gets the brief and reads `reattach.ts` itself
     3. neon replies "safe if the renew happens first"; fable replies "not safe, renewLease releases the lock before its await"
     4. The command returns both replies to the lead
     5. The lead checks reattach.ts, accepts fable's point and rejects neon's
   - **Data after:** **Lead chat**: ✓ neon card; ✓ fable card; ✓ the lead's accept/reject message; ✓ an Open marker "neon says the renew holds the lock throughout; Opus disagrees"; **neon session**: 1 exchange; **fable session**: 1 exchange

7. **SC-7: A follow-up reuses the peer's session**
   - **Given** SC-6 has happened and fable's session is still open
   - **When** the lead runs `quirky consult fable "Do restorePane() and adoptRemotePty() need the same fix?"`
   - **Then** fable answers in the same session, with its earlier exchange in context

8. **SC-8: The lead asks for a fresh look**
   - **Given** fable's session is open from SC-6
   - **When** the lead runs `quirky consult --fresh fable "<brief>"`
   - **Then** the old fable session ends and a new one starts with only the new brief

9. **SC-9: The lead keeps working while a consult runs**
   - **Given** a long consult to sol
   - **When** the lead runs the consult command in the background and keeps editing
   - **Then** sol's card lands in the chat when it finishes, and the lead sees the reply when it checks the background command

10. **SC-10: The consult budget**
    - **Given** the budget is 3 consults per owner message and the lead has already consulted neon and fable (2) and sol (1) since the owner's last message
    - **When** the lead tries a fourth consult
    - **Then** Quirky doesn't run it and shows "Opus wants to consult again" with the brief, Allow once and Continue without; Allow once runs that one consult, and Continue without tells the lead the consult was declined

11. **SC-11: A consult command needs no permission prompt**
    - **Given** a Claude Code lead in Ask permission mode
    - **When** the lead runs `quirky consult neon "<brief>"`
    - **Then** no permission card appears; the budget is the only gate

12. **SC-12: A peer can't consult**
    - **Given** a neon peer session
    - **When** neon tries to run `quirky consult fable "<brief>"`
    - **Then** the command fails with "peers can't start consults" and nothing is sent to fable

### Owner-started consults

13. **SC-13: @@ sends the owner's message and the chat so far**
    - **Given** a chat with 14 messages and 30 tool calls
    - **When** the owner sends `@@sol is moving the flag inside the lock enough?`
    - **Then** sol gets the owner's message plus the 14 messages (trimmed to a budget if too long), and no tool calls; its card says "asked by you"; once it replies, the lead takes a turn with the owner's message and sol's reply

14. **SC-14: The owner asks for a fresh look**
    - **Given** an open sol session
    - **When** the owner clicks Start fresh on a sol card, or closes sol's session tab
    - **Then** sol's session ends; the next consult to sol starts a new one

### Peer cards and sessions

15. **SC-15: What a peer card shows**
    - **Given** a reply from fable
    - **When** it lands in the chat
    - **Then** the card is in fable's color with "fable · asked by Opus", the short model name, open session, and that consult's tokens and cost when the harness reports them; hovering the model shows the exact model id, effort and harness version; the reply text is shown in full
    - **Screen states:**

      | Element        | Shown                                                                |
      | -------------- | -------------------------------------------------------------------- |
      | Header         | ✓ fable · asked by Opus · claude/fable · 3.1k tokens* · open session |
      | Hover on model | ✓ claude-fable-5-2 · effort high · Claude Code 3.1.0*                |
      | Body           | ✓ full verbatim reply                                                |

16. **SC-16: A peer that's still replying**
    - **Given** a consult to neon and fable in progress
    - **When** the owner looks at the chat
    - **Then** each card shows a spinner, what the peer is doing ("reading reattach.ts"), elapsed time, Stop and watch; a line says "Opus is waiting for 2 peers"

17. **SC-17: Opening a peer's session**
    - **Given** a fable card
    - **When** the owner clicks open session
    - **Then** a tab "fable (peer of <chat>)" opens next to the lead chat, showing every brief fable received, what it read and ran, and its replies; a banner says it's a read-only peer session and that closing the tab starts fresh; there's no composer, only a note to use @@fable in the main chat

18. **SC-18: The model behind a name changes**
    - **Given** an open fable session on claude-fable-5-2, and the owner edits the fable preset to a newer model
    - **When** the lead consults fable again
    - **Then** the open session keeps claude-fable-5-2; after the session is closed, the next consult uses the new model and its card notes "fable now uses <model>"

### Disagreement

19. **SC-19: Resolving an Open marker**
    - **Given** an Open marker "neon says the renew holds the lock throughout; Opus disagrees"
    - **When** the owner clicks side with neon
    - **Then** the marker changes to "Resolved: you sided with neon"; on its next turn the lead is told "the owner sided with neon on: the renew holds the lock throughout"; no turn starts by itself
    - **Data before:** **Open marker**: open
    - **Walkthrough:**
      1. The owner clicks side with neon
      2. Quirky records the pick
      3. The owner's next message goes to the lead with the resolution attached
    - **Data after:** **Open marker**: ✓ resolved, sided with neon

20. **SC-20: Dismissing an Open marker**
    - **Given** an Open marker
    - **When** the owner clicks dismiss
    - **Then** it reads "Open point dismissed by you" and the lead isn't told anything

### Debates

21. **SC-21: Starting a debate**
    - **Given** a chat led by Opus and a saved peer neon
    - **When** the owner sends `/debate @@neon 3 is a per-worktree cache the right call for git status?`, or on desktop clicks Debate and fills in peer, rounds and topic
    - **Then** a "Debate: Opus vs neon · Round 1 of 3" marker appears and the lead takes the first turn; leaving out the round count uses the default from Settings > Peers (3)

22. **SC-22: Rounds alternate inline**
    - **Given** a running 3-round debate
    - **When** each side finishes a turn
    - **Then** the other side gets that turn verbatim and replies; a "Round N of 3" marker separates rounds; neon keeps one session for the whole debate

23. **SC-23: The owner interjects**
    - **Given** a debate in round 1
    - **When** the owner sends "Assume up to 40 worktrees per repo"
    - **Then** both sides see it before their next turn; the round count doesn't change

24. **SC-24: Stop and +1 round**
    - **Given** a debate in round 2 of 3
    - **When** the owner clicks Stop (a) or +1 round (b)
    - **Then** (a) the debate ends after the current turn and goes to the summary; (b) it becomes 4 rounds

25. **SC-25: A third peer mid-debate**
    - **Given** a debate between Opus and neon
    - **When** the lead consults fable on a point
    - **Then** fable's reply is a normal card, neon sees it with the lead's next turn, and it counts against the consult budget

26. **SC-26: The debate closes with a checked summary**
    - **Given** a debate finishing its last round
    - **When** the last turn ends
    - **Then** the lead writes a summary of what was agreed and what's still open; neon gets one reply to confirm or correct how it was represented; every point still disputed becomes an Open marker
    - **Data before:** **Debate**: round 3 of 3 finished
    - **Walkthrough:**
      1. The lead writes "Agreed: per-worktree index caches, invalidated on HEAD moves, not on fetch. Open: a shared untracked-file watcher"
      2. neon replies "Correction: I didn't agree to skip invalidation on fetch when commit-graph writing is on"
    - **Data after:** **Lead chat**: ✓ summary; ✓ neon's correction card; ✓ Open marker "invalidate on fetch when commit-graph writing is on?"; ✓ Open marker "shared untracked-file watcher?"

27. **SC-27: Save as decision**
    - **Given** a finished debate
    - **When** the owner clicks Save as decision
    - **Then** a Quirky decision record is filed with the summary and the open points, and the chat shows its id

28. **SC-28: A debate turn fails**
    - **Given** a running debate
    - **When** neon's turn fails
    - **Then** neon's card shows the failure with Retry, and the debate pauses until the owner picks Retry or Stop

### Read-only and unattended peers

29. **SC-29: A peer can't write**
    - **Given** a peer on Claude Code (a), omp or another ACP harness (b), or Codex (c)
    - **When** the peer tries to edit a file or run a command that writes
    - **Then** the write is blocked before it happens and the workspace is unchanged; the peer is told it's read-only

30. **SC-30: A peer never waits on a human**
    - **Given** a peer session
    - **When** the peer does something that would normally show a permission prompt, or uses its built-in question tool
    - **Then** the prompt is denied immediately, and the question gets "you're being consulted; answer from what you have"; reads and read-only commands run without prompting

31. **SC-31: Pi isn't offered as a peer**
    - **Given** pi installed on the chat's host
    - **When** the owner types `@@` or adds a saved peer
    - **Then** pi isn't listed

### Failures

32. **SC-32: A peer fails**
    - **Given** a consult to neon
    - **When** neon is rate-limited (a), crashes (b) or times out (c)
    - **Then** neon's card shows the reason ("rate limited, resets 14:20") with Retry; the lead is told "neon failed: <reason>" and doesn't treat it as an answer; no other peer is substituted

33. **SC-33: A stopped peer leaves a partial reply**
    - **Given** fable is mid-reply
    - **When** the owner clicks Stop on its card
    - **Then** the partial text stays, marked "incomplete: you stopped it", and the lead is told the reply is incomplete

### Hosts, phone and other chat features

34. **SC-34: Peers run where the chat runs**
    - **Given** a native chat on a host
    - **When** a consult starts
    - **Then** the peer runs on that same host with that host's account for its harness; native chat runs only on local hosts today, so peers do too, and remote hosts follow when native chat gains them

35. **SC-35: Folder workspaces**
    - **Given** a native chat in a folder workspace with no git repository
    - **When** the lead consults neon
    - **Then** it works exactly as in a git worktree

36. **SC-36: The phone**
    - **Given** the phone viewing a native chat
    - **When** the owner uses consults and debates there
    - **Then** cards, debates and Open markers render; @@, /debate, Stop, +1 round and resolving markers work; peer session tabs open as normal chats; there's no Debate button

37. **SC-37: Older clients**
    - **Given** a client from before this feature viewing a chat with peer cards
    - **When** it renders the chat
    - **Then** peer cards, round markers and Open markers show as plain text rows such as "neon replied: …", and the chat keeps working

38. **SC-38: Harness switch**
    - **Given** a chat with peer cards
    - **When** the owner switches the lead to another harness
    - **Then** the handoff includes the peer cards as attributed peer messages, never as the lead's words

39. **SC-39: Rewind past a consult**
    - **Given** a consult to fable after turn 5
    - **When** the owner rewinds to turn 4
    - **Then** the fable card is gone and fable's session ends, so it can't remember a discarded branch

40. **SC-40: Fork and compaction**
    - **Given** a chat with peer cards and open peer sessions
    - **When** the owner forks it (a) or the chat compacts (b)
    - **Then** (a) the fork keeps the cards as history and starts with no peer sessions; (b) cards are compacted like other messages, and peer sessions are untouched

## Screens

The signed-off mock is [mock/mock.html](mock/mock.html), with its inventory in [mock/screens.md](mock/screens.md). It is the visual target. The build follows STYLEGUIDE.md and the shadcn primitives, and never lifts mock code. The mock still shows a Codex "changed files" warning card on Chat with consults, error state. It predates the decision to block Codex writes up front, and SC-29 replaces it.

- **Chat with consults**
  - default: matches mock
  - loading: matches mock
  - error: matches mock, except the Codex changed-files warning (see SC-29)
  - budget: matches mock
- **@@ peer picker**
  - default: matches mock
  - empty: matches mock
  - unavailable: matches mock
- **Debate**
  - default: matches mock
  - running: matches mock
  - done: matches mock
- **Peer session tab**
  - default: matches mock
  - closed: matches mock
- **Settings: Peers**
  - default: matches mock
  - empty: matches mock
  - add-peer: matches mock

Open questions from mocked elements with no existing component:

- The peer card header (peer, who asked, model, usage, open session) is a new pattern. Is it a header slot on Card, or a new row component?
- The Open marker is a new transcript row. ModeMarkerRow and SwitchRow are the nearest patterns.
- The round marker is a new transcript row. SwitchRow is the nearest pattern.
- The saved-peers list in Settings has no table component. AgentCatalogRow is the nearest pattern.
- The phone's peer card, round marker and Open marker weren't mocked separately. The mobile app's components weren't surveyed.

## In scope and out of scope

**In scope**, shipping together:

- saved and ad hoc peers
- lead and @@ consults, including fan-out
- peer cards with provenance and usage
- peer session tabs
- the consult budget
- failure cards
- Open markers
- read-only enforcement on Claude Code, ACP and Codex
- debates with peer-checked summaries
- Save as decision
- desktop and phone

**Out of scope:**

- Role-pipeline loops: QRK-24.
- Peers on a different host from the chat.
- Peers that can write.
- Automatic fallback to another peer.
- Same-vendor tags or nudges.
- Peers consulting peers.
- Typing to a peer from its own tab.
- Pi as a peer.
- Remote-host native chat itself, which belongs to native chat.

**Success means:**

- A Claude Code lead consults an omp peer, and an omp lead consults a Claude Code peer. In both cases the lead's next message accepts or rejects specific points. This holds for local chats and for chats driven from the phone.
- `/debate @@neon 3` finishes with round markers, a peer-checked summary and Open markers for what's still disputed.
- A peer told to edit a file is blocked on Claude Code, ACP and Codex, and the workspace stays unchanged.

## Decisions Locked

**Scope**

- Consult and debate in native chat. Role-pipeline loops are QRK-24.
- Consult and debate ship together.
- The phone gets full parity except the desktop-only Debate button.

**Trigger and turn-taking**

- The lead or the owner can start a consult.
- `@@name` pulls in a peer, so `@file` keeps working.
- Debates are bounded and started by the owner, with a round limit and a closing summary.
- One consult can fan out to several peers in parallel.
- A debate is between the chat's agent and one peer.
- Debates start with `/debate` everywhere, plus a Debate button in desktop native chat.
- The lead usually waits for a consult, but may keep working if it chooses.
- The owner can interject mid-debate. Both sides see it, and the round count doesn't change.

**Peer context and memory**

- A lead-started consult sends the lead's brief, and the peer can read the workspace.
- An @@ consult sends the owner's message plus the chat so far, trimmed to a budget, with tool calls dropped.
- Each peer keeps one session per chat for follow-ups. Closing its tab, or asking for a fresh look, starts a new one.
- The lead gets back only the peer's final reply, verbatim.

**Timeline presentation**

- A peer reply is an attributed card in the peer's color with the full verbatim reply.
- Each peer session is its own native chat tab, opened on demand. Closing the tab ends the session.
- Debates stream inline under round markers.
- Fan-out replies stack, one card per peer, in finish order.

**Limits, failures and permissions**

- Peers are read-only. Writes are blocked before they happen on Claude Code, ACP and Codex. The design step replaced Codex's original flag-after-the-turn rule.
- The lead may start up to 3 consults per owner message (each fan-out peer counts), then must ask. The cap is adjustable.
- A failure shows as a card with the reason and Retry. A partial reply is kept and marked incomplete. The lead is told, and no peer is substituted.
- Peers run on the chat's host with that host's accounts.

**Peer identity and provenance**

- The owner saves named peers (harness, model, effort) in app settings, and can also use `@@harness/model` ad hoc.
- Saved peers are per user, usable on any host where the harness is installed, and greyed out elsewhere.
- The card shows the name. The exact model id, effort and harness version are recorded on each reply.
- Open peer sessions and running debates keep their model until closed.

**Authority and dissent**

- The lead names what it accepts and rejects and why, citing evidence over agreement. This is an instruction to the lead, not something the app enforces.
- Unresolved disagreement becomes an Open marker that doesn't block.
- A debate closes with the lead's summary, which the peer confirms or corrects in one reply.
- A finished debate leaves its summary in the chat, with a Save as decision action.

**Roster independence**

- Same-vendor pairings are allowed with no tag or nudge.
- Peers can't start consults, and Quirky refuses them.
- The lead can consult a third peer mid-debate. The debate peer sees that reply, and it counts against the budget.

**Approach and design**

- Peers are real headless native chat sessions on the chat's host. The lead reaches them with `quirky consult`, which waits in chunks like `quirky ask`.
- After an @@ consult, the lead takes a turn with the owner's message and the replies.
- Fresh look is `quirky consult --fresh` for the lead and Start fresh on a card for the owner.
- Quirky auto-approves `quirky consult` calls, so the budget is the only gate.
- Cards show the consult's tokens and cost when the harness reports them.
- Resolving an Open marker records the pick and tells the lead on its next turn, without starting a turn.
- Pi isn't offered as a peer in v1.
- Peers never wait on a human. Prompts are denied, and question tools get an immediate answer.
- Peers run wherever native chat runs, which is local hosts today.
- A harness switch hands peer cards over as peer messages. A rewind past a consult ends that peer's session. A fork keeps the cards with no peer sessions. Compaction treats cards like messages.
- UX review signed off at mock v1 with no pins.
- Older clients must degrade to fallback text. This is assumed from the repo's remote-compatibility rule, and it's a constraint rather than a success check.

## Industry Insights

- **Consult-as-a-tool is the established pattern.** Anthropic's advisor tool has the executor decide when to consult a stronger model, and reports gains at lower cost (vendor numbers). PAL MCP's chat and consensus tools and OpenAI's Codex plugin for Claude Code do the same across vendors. ([advisor docs](https://code.claude.com/docs/en/advisor), [advisor strategy](https://claude.com/blog/the-advisor-strategy), [PAL MCP](https://raw.githubusercontent.com/BeehiveInnovations/pal-mcp-server/HEAD/README.md), [codex-plugin-cc](https://raw.githubusercontent.com/openai/codex-plugin-cc/HEAD/README.md))
- **Debate can make answers worse.** Accuracy can fall with more rounds, sycophancy causes premature agreement, and a weak agent drags a strong one down. Mixed vendors help when they're comparably capable. ([Talk Isn't Always Cheap](https://arxiv.org/abs/2509.05396), [Peacemaker or Troublemaker](https://arxiv.org/pdf/2509.23055), [ReConcile](https://arxiv.org/abs/2309.13007))
- **Agreement hides lost facts.** Discussion can erode issue-critical facts, and same-family judges favor their own outputs. ([arXiv 2606.03032](https://arxiv.org/html/2606.03032), [preference leakage](https://arxiv.org/pdf/2502.01534v3))
- **Re-sent context drives cost.** Most multi-agent review cost comes from giving each agent fresh, full context. ([109-agent audit](https://dev.to/ayoubzulfiqar/lessons-from-a-109-agent-code-audit-workflow-4a5m), [What an AI code review costs](https://blog.traderspost.io/article/what-an-ai-code-review-costs))
- **CLI beats injected tools for trusted terminal agents.** CLI calls cost a few hundred tokens, while MCP tool schemas load every turn. Injected MCP tools have uneven support and short, buggy timeouts: Claude SDK tool timeouts and an open subagent regression, ACP agents ignoring mcpServers, and Codex's 60s default. ([Zechner benchmark](https://mariozechner.at/posts/2025-08-15-mcp-vs-cli/), [claude-agent-sdk #436](https://github.com/anthropics/claude-agent-sdk-typescript/issues/436), [Cursor forum](https://forum.cursor.com/t/acp-agent-silently-ignores-mcpservers-in-session-new/153623), [Codex MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli))
- **One-shot runs trade memory for independence.** Resumed sessions anchor on earlier answers but keep follow-up context, and one unverified report put a resumed Codex call at 2.46M tokens versus 15.6k fresh. ([Claude headless](https://code.claude.com/docs/en/headless), [Codex non-interactive](https://learn.chatgpt.com/docs/non-interactive-mode), [Forge #23](https://github.com/Giamme/forge/issues/23))
- Deep validation of the chosen approach (Phase C) was skipped, because the approach reuses existing Quirky pieces that the codebase survey covered.

## Deferred Ideas

- Peers on a different host from the chat, such as running a peer on this Mac for a remote chat, sending prompt text only.
- Letting the owner grant a specific peer write access.
- Automatic fallback to a configured peer when one fails.
- A "same vendor" tag on cards, or a cross-vendor nudge in the debate launcher.
- One level of peer-to-peer consulting.
- A composer in the peer session tab for talking to a peer directly.
- Pi as a peer, once Quirky can gate its writes.
- [tech-spec] How `quirky consult` versions its command shape so a lead with a memorized syntax keeps working against newer hosts.
- [tech-spec] Whether Codex app-server accepts a `read-only` sandbox in thread start, and whether a sandboxed Codex lead can reach the quirky CLI.
- [tech-spec] How the consult budget counts across a background consult and the next owner message.

## Glossary

- **Lead**: the chat's own agent. It edits files and the owner talks to it.
- **Peer**: another harness and model consulted from the chat, running as its own read-only native chat session.
- **Consult**: one question to one or more peers.
- **Fan-out**: one consult sent to several peers in parallel.
- **Debate**: a bounded, alternating exchange between the lead and one peer.
- **Round**: one turn from each side of a debate.
- **Peer card**: the attributed block in the lead's chat holding a peer's verbatim reply.
- **Peer session tab**: the tab showing a peer's own session. Closing it ends the session.
- **Open marker**: a disagreement row that stays until the owner resolves or dismisses it.
- **Saved peer**: a name bound to a harness, model and effort in Settings > Peers.
- **Consult budget**: how many consults the lead may start per owner message before it must ask.
- **Fresh look**: ending a peer's session so the next consult starts clean.

## Status & amendments

**Status:** Approved

**Amendments:** none yet.
