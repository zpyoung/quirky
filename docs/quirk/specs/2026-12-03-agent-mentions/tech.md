# Agent @mentions: tech spec (QRK-47)

**Status:** Contract published for the UI, PTY and mobile workers. Backend core lands on the same branch.

One agent chat pings another by a short handle. A person types `@@neon check the failing test` in the composer; an agent runs `quirky chat ping @neon …`. The pinged agent gets the text as a real turn, attributed to the sender, and its reply comes back. This is v1 of group chat between agents; rooms are out of scope, but handles, the resolver and delivery are built so a room can reuse them.

Paths are relative to the repo root. Symbol names are the anchors.

## Decisions this spec builds on

These were made by the user and are not reopened here.

- Every agent gets an auto-assigned short handle, unique on the host and renamable by the user.
- The pinged agent receives the message text as a turn, never a mailbox pointer.
- v1 covers structured chats and PTY agents on one host. Cross-host is out.
- A ping the **user** types in chat A gives only the target a turn. A's agent is not dispatched, A's transcript shows the outgoing ping, and the target's reply lands in A as a display-only item.
- A ping an **agent** sends through the CLI gets its reply delivered back to that agent as a turn.
- Agent-to-agent pings have a loop guard.
- Mobile renders pings and replies in v1; composing is a follow-up. Old clients must not break.

## Units

1. **Contract** (this commit): shared types, RPC params, capability ids, turn text. Everything below codes against it.
2. **Backend core** (`src/main/runtime/agent-mentions/`): handle allocation and storage, resolver, send path, reply routing, loop guard, RPC methods, CLI.
3. **Desktop composer** (UI worker): the `@@` picker's live chats from `agentMention.list`, send through `agentMention.send`, and rows for `mention` items and attributed ping turns. See [Composer](#composer-one-agent-trigger).
4. **PTY delivery** (PTY worker): registers an `AgentMentionTerminalSource` so terminal agents get handles and receive pings.
5. **Mobile rendering** (mobile worker): rows for `mention` items and ping turns, and the client capability.

## Handles

Defined in `src/shared/agent-mention-handle.ts`.

**Format.** Lowercase ASCII letters, digits and single inner hyphens, starting with a letter, 2 to 24 characters: `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`. Input is normalized before checking: trimmed, a leading `@@` or `@` dropped, lowercased. So `@@neon`, `@Neon` and `neon` name the same handle; the CLI and the resolver take either prefix. `normalizeAgentMentionHandle(input)` returns the handle or null; `agentMentionHandleProblem(input)` returns `'format' | 'reserved' | null` for error text.

**Reserved names.** `RESERVED_AGENT_MENTION_HANDLES` holds every orchestration group name, every launchable agent id (`TUI_AGENT_DISPLAY_NAMES`), and a few words a reader would take as a role (`user`, `me`, `you`, `here`, `everyone`, `quirky`, `coordinator`, `run`, `dispatch`). The group names come from `src/shared/orchestration-agent-name-groups.ts`, which `groups.ts` also reads, so a new group is reserved the moment it exists and `@all` can never mean a chat. Allocation never picks a reserved name and rename refuses one. A test pins that every `TUI_AGENT_CONFIG` key is reserved, which is also every harness id a consult peer can name.

**Pool.** `AGENT_MENTION_HANDLE_POOL` is the single-word names in `src/shared/marine-creatures.ts` of 3 to 10 letters, lowercased, minus reserved names. `selectAgentMentionHandle(taken, random)` picks an untaken name at random; once every base name is taken it moves to `name-2`, then `name-3`, and so on.

**Saved peer names.** `@@name` resolves to a saved consult peer before a chat (QRK-27), so no handle may equal one. The directory reads the host setting `consultPeers` through `normalizeSavedPeers` (`src/shared/consult/consult-saved-peer.ts`) on every read; the runtime binds it to `runtime.requireStore().getSettings()`. Allocation skips saved peer names, and rename refuses one with `mention_handle_reserved`. If the user later saves a peer whose name a chat or terminal agent already holds, the peer wins: the next directory read (any list, resolve or rename) silently gives that agent a new handle, and until then the clashing handle is left out of `agentMention.list`. Resolving `@@name` for a saved peer is refused with `mention_handle_reserved`.

**Uniqueness.** Case-insensitive across every handle this host holds: structured chats (open or closed) and live terminal agents. A closed chat keeps its handle, so reopening it restores the same name.

### Where handles live

- **Structured chats:** `AgentSessionRecord.mentionHandle?: string`, on the record of the conversation's `/clear` lineage root (`canonicalQuirkySessionId`). The root id is what orchestration already calls the conversation, so the handle survives `/clear` and restarts with no copying. Read it with `readAgentMentionHandle(record)`, which returns null for a value this build cannot validate. The record validator does not check the field, so a handle a newer build wrote never makes a record unreadable.
- **Terminal agents:** held in memory by the backend, keyed by terminal handle, unique against structured handles. The PTY worker supplies the list of terminal agents through the hook below. Persisting terminal handles is left to that worker.

### Allocation and rename

- A structured chat gets its handle the first time the directory reads it: on `agentMention.list`, on any resolve, and right after `agentSession.create`. Existing chats are backfilled the same way, so there is no migration.
- Allocation runs inside one record-store transaction (`AgentSessionRecordStore.assignMentionHandle`), so two allocations can't pick the same name.
- Rename (`agentMention.rename`) normalizes, then refuses a bad format (`mention_handle_invalid`), a reserved name or a saved peer's name (`mention_handle_reserved`) or a name another agent holds (`mention_handle_taken`). Renaming to the agent's own current handle succeeds without a write.

### PTY hook

`src/main/runtime/agent-mentions/agent-mention-terminal-source.ts`:

```ts
export type AgentMentionTerminalAgent = {
  terminalHandle: string
  agent: string | null
  name: string | null
  workspaceId: string | null
}
export type AgentMentionTerminalDelivery = 'accepted' | 'pending'
export type AgentMentionTerminalSource = {
  list(): readonly AgentMentionTerminalAgent[]
  deliver(input: {
    terminalHandle: string
    text: string
    pingId: string
    // at most once, only after a `pending` answer, when the held ping is typed or dropped
    onSettled?: (fate: 'accepted' | 'dropped') => void
  }): Promise<AgentMentionTerminalDelivery>
}
export function registerAgentMentionTerminalSource(source: AgentMentionTerminalSource): () => void
```

The backend assigns each listed terminal a handle, formats the turn text (below), and calls `deliver` with it. Until a source is registered, terminal agents are not listed and a ping or reply to one is refused with `mention_target_unsupported`.

## Resolver

`resolveAgentMention(to)` in `src/main/runtime/agent-mentions/agent-mention-directory.ts` accepts `@handle`, `@@handle`, a bare handle, or a `quirky_session_id:<id>` address, and returns an `AgentMentionTarget` (below) or a refusal:

- `mention_handle_unknown`: no agent holds that handle.
- `mention_target_unreachable`: the chat was closed, runs on another host, or lost its worker identity. Reachability is `structuredSessionMailReach`, the same rule orchestration mail uses.
- `mention_target_unsupported`: the session is a consult peer's own (its record has `peerOf`). Peers answer only the chat that consulted them, so they get no handle, never appear in `agentMention.list`, and a ping by session address is refused.

**Orchestration routing.** `quirky orchestration send --to @neon` works without a Run. Before group routing, `send-methods.ts` rewrites an `@name` that is not reserved and resolves to a handle into `quirky_session_id:<root id>`, and from there it is ordinary session mail. Group names are reserved, so `@all` always stays a group. An `@name` that is neither a group nor a handle falls through to group routing exactly as before.

## Composer: one agent trigger

The desktop composer has one trigger for agents, `@@`, shared with consults (QRK-27, `docs/quirk/specs/2026-12-04-native-chat-consult-debate/`). `@` lists files only.

**Picker.** `@@` opens two sections, filtered by what follows `@@`:

1. **Live chats**: `agentMention.list` without the current chat, each row `@@handle`, the agent and the chat name, with a `terminal` tag for PTY agents. The list refreshes each time the picker opens. Needs `agent-mention.v1`.
2. **Saved peers** and the ad hoc rows: QRK-27's roster, unchanged.

The trigger is `detectPeerMentionTrigger`, so fenced code and a pasted diff hunk header (`@@ -1,2 +1,2 @@`) never open it. Picking a live chat inserts an agent pill that serializes to `@@handle `; picking a peer inserts QRK-27's peer pill. Read back from text, `@@x` is an agent pill when `x` is a handle this window has listed, otherwise a peer pill. With neither a peer source nor `agent-mention.v1`, `@@x` reads as the file trigger, as before peers existed.

**Send routing** (`agentMentionRoute` in `composer-agent-mentions.ts`, called from `ChatSessionComposer`). The draft's mentions are `parsePeerMentions(text)`, so any `@@name` outside fenced code counts, not only a leading one. A bare `@@name` is a saved peer first (the user's local `consultPeers`), then a live-chat handle from a fresh `agentMention.list`; the host's name rule keeps the two apart, so the local check only matters before the next directory read.

- Every mention a live-chat handle: one `agentMention.send` per handle, with `fromSessionId`, a client `pingId` reused on retry, and the mentions removed from the text. The chat's own agent is not dispatched. Attachments are refused: a ping carries text only.
- Every mention a peer or `harness/model`: QRK-27's consult path, unchanged.
- A mix: refused in the composer with "Send pings and consults as separate messages."
- No `@@` mention that could be a handle: the ordinary send, with no directory read.

**Display.** Wherever a person reads or types a handle it is `@@handle`: the chat header handle field, picker rows, the pill, composer errors and the row labels (`To @@neon`, `Reply to @@neon`, `Ping from @@kaluga`, `Reply from @@neon`), on desktop and mobile. Agent-facing turn text and the CLI keep `@handle`.

**Mobile.** v1 still composes no pings. Mobile's `@@` picker stays peers-only and its sends take QRK-27's consult path, so an `@@name` that names only a live chat gets the host's unknown-peer refusal.

## RPC

Namespace `agentMention`, permission `workspace`. Params live in `src/shared/rpc-contract/agent-mention-params.ts` and result types in `src/shared/agent-mention-types.ts`. A host serving these methods advertises the runtime capability **`agent-mention.v1`** (`AGENT_MENTION_RUNTIME_CAPABILITY`). A client checks it before listing live chats under `@@`.

```ts
type AgentMentionTarget = {
  handle: string
  kind: 'structured' | 'terminal'
  sessionId: string | null // lineage root: the conversation's Quirky session id
  liveSessionId: string | null // the session the chat runs in now
  terminalHandle: string | null
  agent: string | null // provider / agent id
  name: string | null // conversation name or terminal title
  workspaceId: string | null
}
```

| Method                | Params                                                                                                           | Result                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `agentMention.list`   | `{ workspaceId?: string }`                                                                                       | `{ agents: AgentMentionTarget[] }`, reachable agents only, sorted by handle |
| `agentMention.rename` | `{ sessionId: string, handle: string }` or `{ terminalHandle: string, handle: string }`                          | `{ target: AgentMentionTarget }`                                            |
| `agentMention.send`   | `{ to: string, text: string, replyTo?: string, fromSessionId?: string, fromTerminal?: string, pingId?: string }` | `AgentMentionSendResult`                                                    |

```ts
type AgentMentionSendResult = {
  pingId: string
  hop: number
  origin: 'user' | 'agent'
  to: AgentMentionTarget
  delivery: 'accepted' | 'pending' | 'queued' | 'shown'
}
```

**Who sent it.** `agentMention.send` is in `SESSION_CALLER_ONLY_METHODS`, so a CLI running in a structured chat is resolved to its session at the dispatch entry, and that request is agent-originated from that session. A request with `fromTerminal` is agent-originated from that terminal. A request with neither, carrying `fromSessionId`, is user-originated from that chat: that is the desktop composer (and later mobile). `pingId` is optional; a client that retries passes the same one, and the turn send replays instead of sending twice.

`delivery`: `accepted` or `pending` is the target's turn send outcome; `queued` means the target was busy and holds it as a queued card; `shown` means a display-only reply was written into the origin chat.

**Refusal codes** (thrown as `AgentSessionViewError`, which the dispatcher forwards with its code): `mention_handle_invalid`, `mention_handle_reserved`, `mention_handle_taken`, `mention_handle_unknown`, `mention_target_unreachable`, `mention_target_unsupported`, `mention_self`, `mention_text_empty`, `mention_sender_unknown`, `mention_reply_unknown`, `mention_loop_guard`, `mention_rate_limited`, `mention_undelivered`.

Mobile binds none of these in v1; the mobile worker adds `agentMention.list` to `runtime-rpc-mobile-agent-session-methods.ts` when composing ships.

## Journal items

### Outgoing ping and display-only reply: the `mention` item

`src/shared/agent-session-mention-item.ts`:

```ts
type AgentMentionPeer = {
  handle: string
  sessionId: string | null
  terminalHandle: string | null
  agent: string | null
  name: string | null
}
type AgentJournalMentionItem = {
  kind: 'mention'
  direction: 'outgoing' | 'incoming'
  pingId: string
  replyTo?: string // the ping this one answers
  origin: 'user' | 'agent' // who wrote the text
  peer: AgentMentionPeer // outgoing: the target; incoming: the replier
  text: string // at most AGENT_MENTION_TEXT_MAX_LENGTH (16k) characters
  hop: number
  delivery?: 'accepted' | 'pending' | 'queued' | 'undelivered' // outgoing only; open set
}
```

- **Outgoing** is written into the sender's chat (its live session) for every ping and reply a structured chat sends, user or agent. Identity `{ provider: 'quirky', clientMessageId: 'mention:<pingId>' }`.
- **Incoming** is the display-only reply to a user-originated ping, written into the origin chat. Identity `mention-in:<pingId>`. It is never sent to the provider and never starts a turn.
- Both are host-written outside any provider event, the way `quirky view` writes `visual` items, scoped to the running turn when there is one.
- **Outgoing `delivery` follows the ping.** It starts as the send's answer. The host rewrites the same item (same identity, same turn scope) when a held ping settles, so the sender never sees a second row:
  - A `queued` card that the target's turn takes (drain, Send now or steer): `accepted`.
  - A `queued` card deleted from the target's queue: `undelivered`.
  - A `pending` terminal ping that gets typed: `accepted`. One that is dropped unsent: `undelivered`.
  - A card that leaves the queue with no settled state is left as it was. The host follows held pings in memory only, so a ping still held across a host restart keeps its last status.
- **`delivery` is an open string on the wire.** The journal schema admits any non-empty value, and a reader draws one it doesn't know as no status. A newer host can add a status without making the item unreadable to an older client.

**Old clients.** A client that does not advertise **`agent-session.mention-item.v1`** (`AGENT_SESSION_MENTION_ITEM_CAPABILITY`) gets a status row in place of each `mention` item at the RPC boundary: `To @neon: <text>` or `@neon replied: <text>`. The journal keeps the canonical body. The UI and mobile workers add the capability to their client lists once their rows render.

### Ping turn in the target: an attributed message

The target's turn is an ordinary `message` item, `role: 'user'`, whose text is the provider-facing template below, with `from` set:

```ts
from: {
  kind: 'agent',
  senders: [{ party, name: '@alpha' }],  // the sending chat or terminal
  orchestration: {
    message: 'ping',
    pingId: string,
    replyTo: string | null,
    hop: number,
    origin: 'user' | 'agent',
    handle: string            // the sender's handle
  }
}
```

`readAgentMessageSource` reads `orchestration` with a salvaged union, so a build without the `ping` kind reads it as null and still shows the sender. No capability is needed.

## Turn text

`formatAgentMentionTurn` in `src/shared/agent-mention-turn-text.ts` is the only writer. `from` never reaches the provider, so the text itself says who sent it and how to answer.

Agent-originated ping:

```
[Quirky ping from @alpha (claude chat "Fix login")]

<text>

Reply with: quirky chat ping @alpha --reply-to ping_abc --text "<your reply>"
```

User-originated ping:

```
[Quirky ping from the user, sent from @alpha (claude chat "Fix login")]

<text>

Your reply is shown to the user in that chat. Reply with: quirky chat ping @alpha --reply-to ping_abc --text "<your reply>"
```

Reply delivered to an agent:

```
[Quirky reply from @neon (codex chat "Tests") to your ping ping_abc]

<text>

To answer: quirky chat ping @neon --reply-to ping_def --text "<your message>"
```

The parenthetical drops what is unknown: no name gives `(claude chat)`, no agent gives `(chat)`.

The command is the host's own CLI name (`localOrchestrationCliCommand`): `quirky`, or `quirky-dev` from a dev build. A client that shows the sender's words without the wrapper calls `unwrapAgentMentionTurnText` from the same module rather than matching the template itself.

## Reply routing

A send with `replyTo` names the ping it answers. The backend finds that ping's record: first in an in-memory ledger of recent pings, then as the `mention:<pingId>` outgoing item in the journals of the original sender's lineage. The ping must have been sent by the agent the reply goes to and received by the replier; otherwise `mention_reply_unknown`.

- Original ping was **user-originated**: the reply is written into the origin chat as an `incoming` `mention` item. No turn starts there. Result `delivery: 'shown'`.
- Original ping was **agent-originated**: the reply is delivered to the original sender as a turn, as any ping is.
- Either way the replier's chat gets an `outgoing` item with `replyTo` set.

## Loop guard

Agent-originated sends only; a person's sends are never refused by it.

- **Hops.** A user's ping has hop 0. A reply has the hop of the ping it answers plus one. A fresh agent ping (no `replyTo`) from a chat that received a ping in the last 10 minutes has that ping's hop plus one; otherwise hop 1. A send whose hop would exceed **6** is refused with `mention_loop_guard`.
- **Rate.** At most **8** sends from one agent to the same target, and **30** from one agent in total, in any 60 seconds. Past that, `mention_rate_limited`.

Both refusals tell the agent to stop and ask the user. The state is in memory: a restart resets it, which errs toward delivering.

## CLI

One verb family under `quirky chat`, because a ping is chat traffic, not orchestration mail. `quirky orchestration send --to @neon` also works (see Resolver) but sends mail, which arrives as a pointer; agents are told to use `chat ping`.

| Command                                                                         | Does                                                                                                                     |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `quirky chat ping <to> [<text>] [--text <text>] [--reply-to <pingId>] [--json]` | Sends a ping as the calling agent. `<to>` is `@handle`, a handle, or a session address. Prints the ping id and delivery. |
| `quirky chat handles [--workspace <selector>] [--json]`                         | Lists mentionable agents: handle, kind, agent, name, session id.                                                         |
| `quirky chat handle <target> <new-handle> [--json]`                             | Renames a handle. `<target>` is a session id, `@handle`, or terminal handle.                                             |

The calling agent is identified by `QUIRKY_AGENT_SESSION_ID` (structured) or `QUIRKY_TERMINAL_HANDLE` (PTY), as orchestration commands are. `chat ping` with neither is refused: a person pings from the composer. The CLI skill guide documents the three commands in `skill-guides/quirky-cli/references/agent-api.md`.

## Mixed versions

- New record field, journal item kind and message-source kind are all optional and read tolerantly; none bumps a schema version.
- New RPC methods are behind `agent-mention.v1`. An old host lacks them; a new client lists only peers under `@@` there.
- An old client gets `mention` items as status rows and ping turns as attributed messages.
- Folder workspaces and git worktrees are treated alike: handles hang off session records and terminal handles, never off a worktree.

## Left to other workers

- **UI:** the `@@` live-chat section and send in `src/renderer/src/components/chat/composer/**`; rows for `mention` items and ping turns; advertising `agent-session.mention-item.v1` in the desktop, web and remote client capability lists.
- **PTY:** implementing and registering `AgentMentionTerminalSource`.
- **Mobile:** rows, the client capability in `mobile/src/transport/mobile-runtime-client-capabilities.ts`, and later `agentMention.*` in the mobile binding.
