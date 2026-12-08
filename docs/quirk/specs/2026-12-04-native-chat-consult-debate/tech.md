# Consult and debate: tech spec

**Status:** Draft. Authored because the work crosses the engine, CLI, wire, renderer and mobile.
**Logic spec:** [logic.md](logic.md). It owns behavior and the reasons for it. This document owns where the code goes and what must hold.

## Overview

This document maps the consult and debate feature onto the codebase: where each unit goes, the contracts and shapes that units share, what must not change, and how it is tested. Behavior, scenarios and the reasons for them are in the logic spec.

All paths are relative to the repo root. Line numbers come from the codebase survey on 2026-12-04 and drift, so search by symbol name first.

## Architecture

Back-links: [How data flows](logic.md#how-data-flows), [Key decisions and why](logic.md#key-decisions-and-why).

A peer is an ordinary structured agent session whose record carries a `peerOf` block. The host owns every consult. The lead reaches it through the `quirky consult` CLI. The owner reaches it through `agentSession.consult.*` RPCs from desktop and phone. Peer replies, debate rounds and Open markers are new journal item kinds in the **lead's** journal. Peers' own journals hold their own turns as usual.

| Unit                                  | Location (new unless marked)                                                                    | Depends on                                                           |
| ------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Shared types and grammar              | `src/shared/consult/`                                                                           | none                                                                 |
| RPC params                            | `src/shared/rpc-contract/consult-params.ts`                                                     | shared types                                                         |
| Consult service (host)                | `src/main/native-chat/consult/`                                                                 | structured host, journal, settings, issues service                   |
| Peer read-only enforcement            | Claude, ACP and Codex launch and permission code (existing files, listed below)                 | `peerOf` on the record                                               |
| Lead auto-approve of `quirky consult` | same permission seams, lead side                                                                | `src/shared/agent-session-brainstorm/brainstorm-read-only-policy.ts` |
| RPC methods and downgrade projector   | `src/main/runtime/rpc/methods/structured-agent-session-consult*.ts`                             | consult service                                                      |
| CLI                                   | `src/cli/consult/`                                                                              | RPC params                                                           |
| Lead skill                            | `resources/native-chat-visuals/skills/quirky-consult/SKILL.md`                                  | CLI                                                                  |
| Settings                              | global settings types, persistence, `R/settings/` (where `R/` is `src/renderer/src/components`) | shared types                                                         |
| Desktop UI                            | `R/chat/**`                                                                                     | wire, RPC                                                            |
| Phone UI                              | `mobile/src/session/**`                                                                         | wire, RPC                                                            |

Key technologies: zod schemas with `openEnum` salvage (`src/shared/zod-salvage.ts`), the agent-session journal (upsert by item identity), the Claude Agent SDK 0.3.284 (`tools`, `settingSources`, `strictMcpConfig`), the Codex app-server (`thread/start` sandbox), and ACP `session/request_permission`.

## Data models

Every shape below is shared by more than one unit. The path given is the file that holds it.

### Saved peers and settings

Back-link: [Saved peers and the @@ picker](logic.md#saved-peers-and-the--picker).

`SCHEMA:` `src/shared/consult/consult-saved-peer.ts`

```
SavedPeer = { id: string (uuid); name: string; agent: StructuredAgentId; model: string;
              effort: string | null; color: PeerColorToken | null }
PeerColorToken = 'peer-1' | ... | 'peer-8'        // openEnum when read from settings
PeerRef = { kind: 'saved'; peerId: string } | { kind: 'ad-hoc'; agent: StructuredAgentId; model: string; effort: string | null }
ResolvedPeer = { key: string; name: string; agent; model; effort; color: PeerColorToken; saved: boolean }
```

- `key` is `saved:<peerId>` or `ad-hoc:<agent>/<model>`. It is the identity of "one session per chat and peer".
- An ad hoc peer's `name` is `<agent>/<model>`. Its color is a deterministic hash of `key` over the 8 tokens.
- Peer names match `REGEX:` `^[a-z0-9][a-z0-9_-]{0,31}$`. On create and rename they must not equal any harness id. The shared source is the keys of `TUI_AGENT_CONFIG` (`src/shared/tui-agent-config.ts:356`, checked with `isTuiAgent` at :363), which main and shared code can import. The renderer's `getAgentCatalog()` is not importable from `src/shared`.

`CONFIG:` new keys in `GlobalSettings` (`src/shared/global-settings-types.ts`), defaults in `src/shared/default-global-settings.ts`:

```
consultPeers: SavedPeer[]            default []
consultBudgetPerMessage: number      default 3, integer 1..20
debateDefaultRounds: number          default 3, integer 1..10
```

### Peer eligibility

Back-link: [Read-only and unattended peers](logic.md#read-only-and-unattended-peers) (SC-31).

`SCHEMA:` `src/shared/consult/consult-peer-eligibility.ts`

```
PEER_ELIGIBLE_AGENTS: ReadonlySet<StructuredAgentId> = { 'claude', 'codex', 'omp', 'antigravity' }   // plus each ACP id that passes verification
isPeerEligibleAgent(agent): boolean
```

opencode, opencode2 and grok are added only after the ACP verification test passes for them. antigravity passed it for every model tool call; its workspace hooks and MCP servers run unasked, an accepted caveat (logic.md SC-29). pi is never added.

### `peerOf` on the session record

Back-links: [Conceptual model](logic.md#conceptual-model), SC-7, SC-8, SC-14, SC-18.

`SCHEMA:` an optional field on `AgentSessionRecord` (`src/shared/agent-session-record.ts`). The type lives in `src/shared/consult/consult-peer-record.ts`.

```
AgentSessionPeerOf = {
  leadSessionId: string
  peerKey: string                    // ResolvedPeer.key
  peer: { name; agent; model; effort; color; harnessVersion: string | null }   // snapshot at creation
  lastContextItemId: string | null   // newest lead journal item already sent to this peer (catch-up cursor)
  retiredAt: number | null           // set by Start fresh, rewind, fork exclusion; a retired peer is never reused
}
```

- It is written atomically at creation through `AgentSessionFoundingSeed` (`src/main/runtime/agent-session-reservation-admission.ts:54`). Widen that `Pick<AgentSessionRecord, ...>` to include `peerOf`, and make the reservation-admission path that persists the seed write it. `debate` isn't seeded: it's set later with `AgentSessionRecordStore.mutate`.
- Stored form: `src/shared/agent-session-record-stored-form.ts` and `src/main/runtime/agent-session-record-rows.ts`. The field is optional, so the record schema version doesn't change.

### Debate state on the lead record

Back-link: [Debates](logic.md#debates).

`SCHEMA:` an optional field on `AgentSessionRecord`, type in `src/shared/consult/consult-debate-state.ts`

```
AgentSessionDebate = { debateId: string; peerKey: string; topic: string; round: number; rounds: number;
                       phase: 'lead-turn' | 'peer-turn' | 'summary' | 'check' | 'paused';
                       wrapUp: boolean; startedAt: number }
```

This is the authoritative debate state. The debate-round journal item mirrors it for display, the same way `pendingHandoff` relates to the switch item. It is cleared when the debate ends.

### Journal items in the lead's journal

Back-links: [Peer cards and sessions](logic.md#peer-cards-and-sessions), [Disagreement](logic.md#disagreement), [Debates](logic.md#debates), [Failures](logic.md#failures); SC-6, SC-15, SC-16, SC-19, SC-21 to SC-28, SC-32, SC-33.

`SCHEMA:` `src/shared/consult/consult-journal-items.ts`. Copy the shape of `src/shared/agent-session-brainstorm/brainstorm-journal-items.ts`: arms array, `isConsultItemKind`, and a downgrade-text function per kind. Every state field is an `openEnum`.

```
AgentJournalPeerCardItem = { kind: 'peer-card'; consultId; peerSessionId; peer: AgentSessionPeerOf['peer'];
  askedBy: 'lead' | 'owner'; askedByLabel?: string;   // the lead's short model name ("Opus"), stamped by the host; absent from older hosts and on owner consults
  brief: string; debate: { debateId; round: number; check: boolean } | null;
  state: 'running' | 'replied' | 'failed' | 'incomplete';
  activity: string | null; reply: string | null;
  failure: { reason: 'rate-limited' | 'crashed' | 'timed-out' | 'context-limit' | 'unavailable' | 'stopped'; detail: string; resetsAt: number | null } | null;
  usage: { inputTokens: number; outputTokens: number; costUsd: number | null } | null;
  modelChangedFrom: string | null;   // SC-18: set on the first card after a fresh session whose model differs from the previous session for the same saved peer
  startedAt: number; finishedAt: number | null }

AgentJournalDebateRoundItem = { kind: 'debate-round'; debateId; peerName; topic; round: number; rounds: number;
  state: 'running' | 'wrapping-up' | 'paused' | 'finished' | 'stopped';
  summaryItemId: string | null; decision: { state: 'available' | 'unavailable' | 'saved'; decisionId: string | null; reason: string | null } }

AgentJournalOpenPointItem = { kind: 'open-point'; openPointId; peerName; text: string;
  source: 'lead' | 'owner' | 'debate-check'; sourceItemId: string | null;
  state: 'open' | 'sided-lead' | 'sided-peer' | 'dismissed'; resolvedAt: number | null; deliveredToLead: boolean }
```

`CONFIG:` downgrade text, used for clients without the capability and by `v1ChatItemText`:

```
peer-card     running: "<peer> is replying…"   replied: "<peer> replied: <reply, first 300 chars>"   failed: "<peer> failed: <detail>"   incomplete: "<peer> replied (incomplete): <reply, first 300 chars>"
debate-round  "Debate with <peer> · round <round> of <rounds> (<state>)"
open-point    open: "Open: <text>"   sided-lead: "Resolved: sided with the lead on <text>"   sided-peer: "Resolved: sided with <peer> on <text>"   dismissed: "Dismissed: <text>"
```

`CONTRACT:` item identities. Each one is revised in place by re-appending the same identity.

```
peer card      { provider: 'quirky', clientMessageId: `consult:${consultId}:${peerKey}` }
debate round   { provider: 'quirky', clientMessageId: `debate:${debateId}:round:${round}` }
open point     { provider: 'quirky', clientMessageId: `open-point:${openPointId}` }
```

Add the three arms to `KnownItemBody` (`src/shared/agent-session-journal-schemas.ts:227`) and the TS types to `AgentJournalItemBody` (`src/shared/agent-session-journal-types.ts:376`). Don't add a journal row kind.

### Capability

Back-link: [Hosts, phone and other chat features](logic.md#hosts-phone-and-other-chat-features) (SC-37).

`CONFIG:` `src/shared/consult/consult-capability.ts`

```
AGENT_SESSION_CONSULT_ITEMS_CAPABILITY = 'agent-session.consult-items.v1'    // client-declared, never a host capability
AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY = 'agent-session.consult.v1'        // host capability: serves agentSession.consult.*
```

- The client capability is declared in `src/shared/remote-runtime-client-capabilities.ts`, `src/renderer/src/web/web-runtime-client-capabilities.ts`, `src/main/ipc/desktop-renderer-runtime-capabilities.ts` and `mobile/src/transport/mobile-runtime-client-capabilities.ts`.
- The host capability is added to `AGENT_SESSION_RUNTIME_CAPABILITIES` (`src/shared/agent-session-runtime-capabilities.ts`).

### `@@` mention grammar

Back-links: [Saved peers and the @@ picker](logic.md#saved-peers-and-the--picker), [Owner-started consults](logic.md#owner-started-consults) (SC-1, SC-2, SC-13).

`CONTRACT:` `src/shared/consult/consult-peer-mention.ts`. These are pure functions used by desktop, phone and host.

```
detectPeerMentionTrigger(text: string, caret: number): { query: string; from: number; to: number } | null
parsePeerMentions(text: string): { mentions: Array<{ token: string; from: number; to: number }>; body: string }
```

`REGEX:` a mention token, which must start the text or follow whitespace:

```
(?<=^|\s)@@([a-z0-9][a-z0-9_-]{0,31}(?:/[A-Za-z0-9._:-]*[A-Za-z0-9])?)(?=[\s,;:!?.)]|$)
```

- Tokens inside fenced code blocks (` ``` ` regions) are never mentions.
- A line that starts with `@@ -` and matches a unified diff hunk header is never a mention. The regex already requires a name character after `@@`, which covers the space in `@@ -12,4 +12,6 @@`.
- `@@` takes precedence over the single-`@` file trigger.

### Debate check reply format

Back-link: [Debates](logic.md#debates) (SC-26).

`CONTRACT:` `src/shared/consult/consult-debate-check-reply.ts`

```
parseDebateCheckReply(text: string): { kind: 'confirm' } | { kind: 'disputes'; points: string[] } | { kind: 'unparsed' }
```

`REGEX:` read the first non-empty line, trimmed, case-insensitive. `^CONFIRM\.?$` means confirm. Otherwise every line matching `^DISPUTE:\s*(.+)$` is one point. If neither form is found, the result is `unparsed`. The peer's check brief tells it this format exactly.

### Consult RPC and CLI envelopes

Back-links: [Lead-started consults](logic.md#lead-started-consults), [Failures](logic.md#failures) (SC-6 to SC-12, SC-32).

`SCHEMA:` `src/shared/rpc-contract/consult-params.ts`. Model it on `src/shared/rpc-contract/agent-session-brainstorm-params.ts`, and keep it not `.strict()`.

- **Mutating methods** take `envelope: MutationEnvelope` in addition to `leadSessionId`. These are `start`, `openPoint`, `ownerSend`, `retry`, `stopPeer`, `startFresh`, `markOpen`, `resolve`, `continueToLead`, `debate.start`, `debate.control` and `debate.saveDecision`.
- **Reads** take no envelope. These are `wait` and `roster`.
- `requestId` on `start` is the envelope's idempotency key, so it is dropped as a separate field.
- `PeerRefOrName = PeerRef | { kind: 'name'; name: string }` is defined in `src/shared/consult/consult-saved-peer.ts`. A name resolves against saved peers first, then the `harness/model` form.

`SCHEMA:` method shapes (mutating methods also carry `envelope`):

```
agentSession.consult.start      { leadSessionId; peers: PeerRefOrName[]; brief: string; fresh?: boolean; effort?: string }
                                 -> { consultId } | refused { reason: 'peer-unknown' | 'peer-unavailable' | 'peer-ineligible' | 'caller-is-peer' }
                                 // start never blocks: when the budget is exceeded it mints consultId, posts the budget question, and returns at once
agentSession.consult.wait       { consultId; chunkMs? } -> ConsultEnvelope
agentSession.consult.openPoint  { leadSessionId; peer: string; text: string } -> { openPointId }
agentSession.consult.ownerSend  { leadSessionId; text: string; images?: ...same as a normal send } -> { consultId }
agentSession.consult.retry      { leadSessionId; consultId; peerKey } -> { ok: true }
agentSession.consult.stopPeer   { leadSessionId; consultId; peerKey } -> { ok: true }
agentSession.consult.startFresh { leadSessionId; peerKey } -> { ok: true }
agentSession.consult.markOpen   { leadSessionId; peerCardItemId; text?: string } -> { openPointId }
agentSession.consult.resolve    { leadSessionId; openPointId; resolution: 'sided-lead' | 'sided-peer' | 'dismissed' } -> { ok: true }
agentSession.consult.continueToLead { leadSessionId; consultId } -> { ok: true }
agentSession.consult.debate.start   { leadSessionId; peer: PeerRefOrName; rounds?: number; topic: string } -> { debateId }
agentSession.consult.debate.control { leadSessionId; debateId; action: 'wrap-up' | 'stop' | 'add-round' } -> { ok: true }
agentSession.consult.debate.saveDecision { leadSessionId; debateId; title; context; decision; consequences } -> { decisionId }
agentSession.consult.roster     { leadSessionId } -> { peers: Array<ResolvedPeer & { unavailableReason: string | null }> }

ConsultEnvelope = { status: 'pending'; consultId; instruction: `quirky consult wait --id ${consultId}` }
                | { status: 'done'; consultId; replies: Array<{ peer: string; state: 'replied' | 'failed' | 'incomplete'; reply: string | null; failure: string | null }> }
                | { status: 'declined'; consultId; reason: 'budget-declined' }   // only from consult.wait, after the owner picks Continue without
```

## Code references by area

### Shared contracts

Back-link: [Conceptual model](logic.md#conceptual-model).

- Create the files under `src/shared/consult/` listed in Data models. Each name says what it holds. Don't create a `consult-utils` or `consult-helpers` file.
- `src/shared/structured-agent-session-projection.ts:88`, `v1ChatItemText`: add cases `peer-card`, `debate-round` and `open-point` that call the downgrade-text functions. The switch is exhaustive, so the compiler enforces it.
- `src/shared/public-rpc/method-classification.ts`: `agentSession.` defaults to UNSTABLE, so no new namespace entry is needed. Classify `agentSession.consult.debate.saveDecision` as `destructive` only if review asks. Default is unstable.

### Engine: consult service

Back-links: [How data flows](logic.md#how-data-flows), [Lead-started consults](logic.md#lead-started-consults), [Owner-started consults](logic.md#owner-started-consults).

New directory `src/main/native-chat/consult/`. One responsibility per file:

| File                                 | Owns                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `consult-service.ts`                 | The host-side entry point the RPC methods call. Holds in-flight consults keyed by `consultId` and serializes per lead session.                                                                                                                                                                                                                                   |
| `peer-session-registry.ts`           | Finds the live (non-retired) peer record for `(leadSessionId, peerKey)` by scanning `AgentSessionRecordStore.listRecords()`, creates one, retires one.                                                                                                                                                                                                           |
| `peer-turn-runner.ts`                | Sends one brief to a peer session, waits for its turn to finish, and returns the final assistant text plus usage.                                                                                                                                                                                                                                                |
| `consult-context-builder.ts`         | Builds what a peer receives: the lead's brief, or the owner's message plus chat context or catch-up.                                                                                                                                                                                                                                                             |
| `consult-budget.ts`                  | Counts lead-started consults per owner message and asks when the next one would exceed the cap. A consult counts against the owner message that was newest when it **started**, so a background consult finishing later never charges the next message. Failed peers and Retries are refunded or free. An owner interjection during a debate starts a new count. |
| `host-question-prompts.ts`           | A host-owned pending-question registry, so Quirky can post a question item and await its answer.                                                                                                                                                                                                                                                                 |
| `debate-runner.ts`                   | Drives the round loop, wrap up, stop, add round, summary and check from `AgentSessionDebate`.                                                                                                                                                                                                                                                                    |
| `consult-journal-writer.ts`          | Appends and revises peer-card, debate-round and open-point items in the lead journal.                                                                                                                                                                                                                                                                            |
| `consult-lead-delivery.ts`           | Attaches consult results and resolved Open markers to the lead's next delivered message.                                                                                                                                                                                                                                                                         |
| `consult-session-lifecycle-hooks.ts` | Rewind, fork, harness-switch and tab-close reactions.                                                                                                                                                                                                                                                                                                            |

Existing code these build on:

- Creating a peer session:
  - Call `createStructuredAgentSessionForWorktree` (`src/main/runtime/rpc/methods/structured-agent-session-create.ts:277`) with `activate: false`, `atRest: true`, and `options: { model, effort, permissionMode: 'ask' }`. The caller key is `consult:<leadSessionId>`. Add two new arguments:
    - `foundingSeed?: AgentSessionFoundingSeed`, forwarded into the at-rest record creation. Today the function accepts no seed, and the non-at-rest `host.attach` path can't carry one, so peers must use `atRest: true`. The first brief starts the agent.
    - `publishTab: false`, which makes `PreparedStructuredAgentSessionCreate.tab` null (line 44), so no tab is published (lines 214 and 238).
  - `commitAgentSessionFounding` (`src/main/runtime/agent-session-founding-admission.ts:21`) unconditionally calls `setAgentSessionTabVisibility(..., true)` at line 75. Skip that call when `request.foundingSeed?.peerOf` is set, so the at-rest create doesn't make a visible tab entry.
  - Use the lead's worktree selector. Folder workspaces resolve through `resolveStructuredAgentSessionLocation` (`src/main/runtime/session-tabs/structured-session-create-support.ts:84`).
  - Use `createStructuredWorkerSession` (`src/main/runtime/rpc/methods/orchestration-structured-worker-session.ts:82`) as the template for envelope and fence handling. Don't reuse its worker identity.
- Sending a brief: `sendAgentTurn` (`src/main/runtime/orchestration/send-agent-turn.ts:102`) with `delivery: 'queue'` and `body.from = { kind: 'agent', senders: [{ party: <lead party>, name: <lead label> }], orchestration: null }` (`src/shared/agent-session-message-source.ts`). If `OrchestrationPartyIdentity` can't name a non-orchestration session without a pane key, add an optional `consultLead` sender field instead. Don't widen `kind`.
- Waiting for the turn: before sending, subscribe to **both** of these:
  - `host.subscribeTurnCompletions({ id, emit })`, for turns with a recorded outcome.
  - `host.subscribe({ id, sessionId, emit })`, watching the `turn` lifecycle item (`AgentJournalTurnLifecycle`, `src/shared/agent-session-journal-types.ts:273`) for the sent message's turn.

  The completion feed suppresses turns with no outcome (`structured-agent-session-turn-completion-feed.ts:213-217`), so it alone would hang until the timeout. Resolve on whichever arrives first:
  - a completion event, or
  - the lifecycle item reaching a non-running state (`isRunningAgentJournalTurn` false, `src/shared/agent-session-turn-record.ts:30`).

  Then read the snapshot. An absent outcome is classified by the failure mapping below.

- Live activity (SC-16): from the same `host.subscribe` stream, take the newest root `tool-call` item of the running turn and render it as one line ("reading <target>", reusing the verb/target formatting of `toolLine` in `handoff-builder.ts:288`).
  - Re-append the peer card with that `activity`, at most once per second per card.
  - Set `activity` to null when the turn ends.
  - The "Opus is waiting for N peers" line isn't stored. Desktop and phone derive it from the count of `peer-card` items in state `running` within the current lead turn.
- Reading the final reply: `host.journalSnapshot(sessionId)`. Take the newest root `message` item with `role: 'assistant'` inside that turn, and join its text blocks. There's no existing helper, so this goes in `peer-turn-runner.ts`.
- Usage: read `AgentJournalTurnLifecycle.contextUsage` (`src/shared/agent-session-journal-types.ts:295`; shape in `src/shared/agent-session-context-usage.ts`) after the turn ends, and tolerate it being absent. Map it to `usage` by the kind of `used`:
  - **`estimate`:** `inputTokens = inputTokens + cacheCreationInputTokens + cacheReadInputTokens`, and `outputTokens = outputTokens`.
  - **`report`:** `inputTokens = usedTokens`, and `outputTokens = 0`. The card shows only the total for this kind.
  - **`unknown`, or `contextUsage` absent:** `usage = null`.

  `costUsd` stays null unless a harness reports cost. The context-limit heuristic compares this same `inputTokens` against `window`, and when `window` is absent the heuristic never fires.

- Cancelling: `host.cancel(caller, { envelope, turnId })` (`structured-agent-session-host-mutations.ts:125`).
- Timeouts: `CONFIG:` `CONSULT_PEER_TURN_TIMEOUT_MS = 15 * 60_000`, in `src/shared/consult/consult-limits.ts`. A peer turn that hasn't completed by then is cancelled and recorded as `timed-out`. The same limit applies to each debate turn. The CLI's chunked wait is independent of it: `consult.wait` returns `pending` at each chunk until the consult reaches `done`.
- Failure mapping, in `peer-turn-runner.ts`. It reads the completion's `outcome` (`AgentJournalTurnOutcome`, `src/shared/agent-turn-outcome.ts`) and the turn's status-row `failure` fact (`AgentSessionFailureFactSchema`, `src/shared/agent-session-failure-fact-schema.ts`; kinds in `src/shared/agent-session-failure.ts`):
  - **rate-limited:** a failure fact of kind `usageLimitReached`. `resetsAt` comes from its usage limit via `readAgentSessionUsageLimit` (`src/shared/agent-session-usage-limit.ts`).
  - **context-limit:** outcome `failure`, and the turn's last `contextUsage` reports used tokens at 95% or more of `window`. There's no dedicated failure kind today, so this is a heuristic. The card shows the Start fresh hint.
  - **crashed:** any other `failure` outcome, or a child exit observed without an outcome.
  - **timed-out:** the timeout above.
  - **stopped:** a `cancellation` that the consult service itself requested for Stop or rewind. That card is `incomplete` if it has partial text.
  - **unavailable:** creation or acquisition refused, for example a harness that isn't installed or is signed out.
  - **Unknown outcome:** an absent outcome with a final assistant message is treated as `replied`, and an absent outcome with none is treated as `crashed`.
- Ending a peer child (Start fresh, rewind): `closeStructuredAgentSessionChild` (`src/main/runtime/structured-agent-session-close.ts:50`), then set `peerOf.retiredAt`.
- Context for `@@`: call `buildHarnessHandoff` (`src/main/native-chat/harness-switch/handoff-builder.ts:79`) on lead items pre-filtered to drop `tool-call`, `turn-changes` and `test-result` bodies. Use `kind: 'full'` for a new peer session, or `kind: 'catch-up'` with `sinceItemId: peerOf.lastContextItemId`. Budget is `harnessHandoffBudgetTokens(peer.agent, peer.model)` (`harness-switch-handoff-delivery.ts:53`). Update `lastContextItemId` after each send.
- Delivering results to the lead after an owner consult: send a lead turn whose journal body is the owner's text and whose delivered body has the peer replies ahead of the words. This is the `attachHarnessHandoff` pattern (`src/main/native-chat/harness-switch/harness-switch-handoff-delivery.ts:241`), called from `src/main/native-chat/agent-session-wire/structured-agent-session-handover.ts:168`. Add a sibling `attachConsultContext` call at the same point. It also carries resolved, undelivered Open markers (SC-19), then sets `deliveredToLead: true`.
- Host-initiated question for the budget (SC-10):
  1. Append a `question` item (shape `AgentJournalQuestionItem`, `src/shared/agent-session-journal-types.ts:250`) with option ids `allow` (labelled "Allow once" for one peer, "Allow all" for a fan-out; one option either way, since the whole call is blocked or allowed together) and `continue-without`, scoped to the lead's active turn and live fence.
  2. Register a deferred promise in `host-question-prompts.ts`.
  3. Route the item through `performPrompt` (`structured-agent-session-turns-prompt.ts:92`) with an early branch before `ctx.adapter.answerPrompt`. When the item id is host-owned, resolve the deferred promise inside `commit()`. The pattern is `PiRpcDialogCallbacks` (`src/main/pi/rpc-dialog-callbacks.ts`).
  4. Cancel and Stop resolve as `continue-without`.
- Owner `@@` and `/debate` arrive while the lead is busy: they queue. `agentSession.consult.ownerSend` and `debate.start` wait for the lead to be idle (`host.isWorking`) in the consult service's per-lead queue before acting.

### Engine: read-only peers

Back-links: [Read-only and unattended peers](logic.md#read-only-and-unattended-peers), [Key decisions and why](logic.md#key-decisions-and-why) item 3.

All enforcement keys on `record.peerOf` being present and not retired.

- **Launch permission:** `structuredAgentSessionLaunchPermission` (`src/main/native-chat/agent-session-wire/structured-agent-session-launch-permission.ts:36`) returns `'ask'` for a peer, whatever the user picked. `structured-agent-session-option-intent.ts:78` refuses a `permissionMode` change on a peer record.
- **Claude Code:**
  - Widen `ClaudeStructuredSdkOptions` (`src/main/claude/claude-structured-launch-resolution.ts:47`) to include `tools`, `strictMcpConfig` and `mcpServers`.
  - In the options assembly (about lines 276-300), a peer branch applied **last** sets `CONFIG:` `tools: ['Read','Grep','Glob']`, `settingSources: []`, `strictMcpConfig: true`, `mcpServers: {}`, and omits `plugins` and `additionalDirectories`.
  - Don't touch the global `OWNED_FLAGS` (`claude-structured-launch-args.ts:4`). Normal chats rely on user `--settings`, `--mcp-config` and `--plugin-dir` arguments, and on `claude-structured-spawn-options.ts:76-80` detecting `--settings`. Instead, the peer branch ignores the user's configured agent arguments entirely (`configured.extraArgs` and `launchArgs`), so nothing can re-add tools.
  - `claudeStructuredSpawnOptions` (`claude-structured-spawn-options.ts:49`) must not re-add `settings` beyond `fastMode` for peers.
  - As a backstop, add a `gatePeerReadOnly(sessionId, inner)` wrapper outside `gateBrainstormReadOnly` at `claude-structured-inbound-control.ts:135`. It allows `Read`, `Grep` and `Glob` and denies everything else, including `AskUserQuestion`, with the SC-30 message.
- **ACP:**
  - In `onPermission` (`src/main/acp/acp-structured-acquire.ts:123`), a peer gate runs before the brainstorm gate. It maps the request to `peerToolDecision`, answers allow with the first `allow_once` option, answers deny with `reject_once` (or `cancelled` when there is none), and never calls `prompts.handle`.
  - In `onRequest` (line 162), a peer answers question-style requests (dialect `request`) immediately with the SC-30 message, or with `reply(null)` where the dialect has no free text.
  - Full-access auto-yes (line 131) never applies to peers.
- **Shared policy:**
  - In `src/shared/agent-session-brainstorm/brainstorm-read-only-policy.ts`, export the existing `readOnlyBash`.
  - Add `peerToolDecision(input: { tool: 'read' | 'search' | 'edit' | 'write' | 'bash' | 'other'; command?: string }): 'allow' | 'deny'`. Reads and searches are allowed. Bash is allowed only when `readOnlyBash` is true **and** no segment of `shellSegments(command)` starts with `quirky` or a path ending in `/quirky` (`readOnlyBash` itself admits `quirky view`, `quirky brainstorm` and `quirky skills` segments through `QUIRKY_READ_GROUPS`). Everything else is denied.
  - Keep it in this file, because it shares the private parser.
- **Codex:**
  - Add a fourth arm to the policy union in `src/main/codex/codex-structured-permission-policy.ts`: `CONFIG:` `{ approvalPolicy: 'never', sandbox: 'read-only', approvalsReviewer: <same as ask> }`.
  - `codex-structured-launch-resolution.ts:117` picks it for peer records.
  - In `deliverCodexServerRequest` (`codex-structured-provider-events.ts:62`), a peer pre-step answers `item/commandExecution/requestApproval` with `decline` and `item/tool/requestUserInput` with the SC-30 text. Use `bridgeCodexUserInput` (`src/main/fork-ask-question-tool/native-bridge/codex-native-ask-bridge.ts:101`) as the template.
- **Peers can't consult (SC-12):** the RPC handlers refuse when `ctx.orchestrationCaller` resolves to a session whose record has `peerOf`. Separately, `peerToolDecision` denies any `quirky` command, so a Claude or ACP peer can't even run it.

### Engine: lead auto-approve of `quirky consult`

Back-link: [Lead-started consults](logic.md#lead-started-consults) (SC-11).

- Add `isStandaloneQuirkyConsult(command: string): boolean` to `brainstorm-read-only-policy.ts`. It is true only when all of these hold:
  - `shellSegments(command)` returns exactly one segment.
  - The raw string has no `;`, `|`, `&`, newline, `$`, backtick, `(`, `)`, `<` or `>` outside quotes.
  - Its words start with `quirky consult`.
- Wire it in three places, each only for non-peer sessions:
  - **Claude:** a lead wrapper in the `canUseTool` chain for tool `Bash`.
  - **ACP:** in `onPermission`, before `prompts.handle`, answer `allow_once`.
  - **Codex:** a pre-step in `deliverCodexServerRequest` (`src/main/codex/codex-structured-provider-events.ts:64`), placed next to `bridgeCodexUserInput` and before `disposeCodexServerRequest`. It answers `item/commandExecution/requestApproval` directly with `session.connection.respond(request.id, { decision: 'accept' })` and returns `{ accepted: true }`.
    - No prompt is registered, so no card is journaled. `prepareCodexPromptAnswer` and `answerCodexPrompt` can't be used, because they need a registered `CodexPendingPrompt`.
    - The peer decline pre-step in the read-only section uses the same direct-respond shape, with `{ decision: 'decline' }`.

### RPC methods

Back-links: [Lead-started consults](logic.md#lead-started-consults), [Debates](logic.md#debates).

- **Methods:** `src/main/runtime/rpc/methods/structured-agent-session-consult.ts` defines the methods in the Data models list with `defineMethod` (`src/main/runtime/rpc/core.ts`). Spread them into the `structured-agent-session.ts` aggregate, next to brainstorm at about line 71.
  - Add each to `structured-agent-session-gate-classification.test-fixture.ts`.
  - Add the owner-facing ones to the mobile allowlist (`src/main/runtime/runtime-rpc/runtime-rpc-mobile-agent-session-methods.ts:22`).
- **Caller identity:** add `agentSession.consult.start`, `.wait` and `.openPoint` to `sendsSessionEvidence` (`src/cli/runtime/client.ts:59`) and to `SESSION_CALLER_ONLY_METHODS` (`src/main/runtime/rpc/orchestration-session-caller.ts:~75`).
  - `start` and `openPoint` require the caller to be `leadSessionId`.
  - `wait` requires the caller to be the lead that started the consult.
  - The owner-facing methods refuse agent callers with `hasUserTransportProvenance`, as `ask.answer` does (`src/main/runtime/rpc/methods/fork-ask-question-tool/ask.ts:150`).
- **Downgrade:** `src/main/runtime/rpc/methods/structured-agent-session-consult-item-capability.ts`.
  - Copy `structured-agent-session-switch-item-capability.ts`: `readsConsultItems(ctx)`, `projectConsultItemHistory` and `projectConsultItemEvent`. It rewrites the three kinds to `{ kind: 'status', text, tone: 'muted' }` for clients without the capability.
  - Compose it into both the `agentSession.history` and `agentSession.subscribe` chains in `structured-agent-session.ts` (about lines 242-305), and into `agentSession.item`.
- **Params catalog:** regenerate after adding methods (Testing strategy has the command).

### CLI

Back-links: [Lead-started consults](logic.md#lead-started-consults) (SC-6 to SC-12).

- **Files:** `src/cli/consult/specs.ts` exports `CONSULT_COMMAND_SPECS`, and `src/cli/consult/handlers.ts` exports `CONSULT_HANDLERS`. Copy `src/cli/fork-ask-question-tool/`.
  - Register a manifest group `{ name: 'consult', keys: ['consult', 'consult wait', 'consult open-point'] }` in `src/cli/handler-group-manifest.ts`.
  - Spread the specs into `src/cli/specs/index.ts`.
  - Add help lines to `src/cli/root-help-text-primary.ts` and `command-scoped-flag-help.ts`.
- `CONTRACT:` the commands.

```
quirky consult <peer>... <brief> [--fresh] [--effort <e>] [--chunk-ms <ms>]
quirky consult wait --id <consultId> [--chunk-ms <ms>]
quirky consult open-point <peer> <point>
```

- **Positionals:** `<peer>` names are every positional that resolves to a saved peer name or a `harness/model` form. The first positional that resolves to neither starts `<brief>`, and the brief is all remaining positionals joined by spaces.
  - `--fresh` is in `booleanFlags`.
  - The default chunk is `ASK_DEFAULT_CHUNK_MS` (`src/shared/fork-ask-question-tool/ask-question-schema.ts:111`).
- **Output:** bare JSON on stdout, like `quirky ask`. First `{ "status": "started", "consultId" }`, then a `ConsultEnvelope`.
  - Exit code is 0 for every envelope status.
  - Errors throw `RuntimeClientError` mapped by `EXIT_CODE` (`src/shared/public-rpc/error-contract.ts:17`): unknown peer is `not_found` (3), unavailable or ineligible peer is `unavailable` (6), caller-is-peer is `unauthorized` (6), and a host without `AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY` is `incompatible_runtime`.
- **Retries:** reuse `callWithTransportRetry` and the `runtime_busy` backoff from `src/cli/fork-ask-question-tool/ask-cli-wait.ts`. Reuse the same `requestId` on retry, so `start` is idempotent. SIGINT and SIGTERM stop the consult's running peers (`ask-cli-interrupt.ts` is the pattern).
- **Imports:** `config/tsconfig.cli.json` pulls only `src/cli` and `src/shared`. The CLI imports nothing from `src/main`.
- **Versioning the command shape:** the CLI checks `AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY` (`agent-session.consult.v1`) from `status.get` before calling.
  - A later incompatible change to the RPC shape adds `agent-session.consult.v2`. The host keeps serving v1 methods for older CLIs.
  - The command syntax in this document is frozen. New flags are additive and optional, so a lead with the memorized syntax keeps working.

### Lead skill

Back-link: [Key decisions and why](logic.md#key-decisions-and-why) item 2.

- Add `resources/native-chat-visuals/skills/quirky-consult/SKILL.md`, modeled on `resources/native-chat-visuals/skills/quirky-brainstorm/SKILL.md`. It teaches four things:
  - when to consult
  - writing a self-contained brief that names files
  - running the command in the background to keep working
  - naming accepted and rejected points, and filing `open-point`
- List it in `src/shared/quirkyd-artifacts.ts:177-181`. Delivery is automatic through `src/main/native-chat/native-chat-visuals-delivery.ts`.
- **Peers get no visuals and no shared skills.** In each launch resolution, short-circuit `basis.visuals()` and `basis.sharedSkills(...)` for peer records, so `visuals` is null and there's no shared skill root, skill env or plugin dir:
  - **Claude:** `src/main/claude/claude-structured-launch-resolution.ts:326`.
  - **Codex:** `src/main/codex/codex-structured-launch-resolution.ts:97-99`. This also keeps peers out of `withCodexVisualsThreadConfig`'s writable roots and the `QUIRKY_CHAT_SCRATCH_DIR` command env (`codex-structured-visuals.ts:147-153`, `codex-structured-session-start.ts:93-96`).
  - **ACP:** `src/main/acp/acp-structured-launch-resolution.ts:238-295`, including `loadAcpVisualsSkill`'s `pluginDirs` and `skill.env`.

  Skipping only `withNativeChatVisualsEnv` isn't enough.

### Engine: debate

Back-link: [Debates](logic.md#debates).

- `debate-runner.ts` advances `AgentSessionDebate` with `AgentSessionRecordStore.mutate`. The phases run in order:
  1. Lead turn: a lead send whose delivered body carries the debate instruction (round N of M, topic, the peer's latest turn, no file edits).
  2. Peer turn: the brief carries the lead's latest turn, plus every peer card from other peers that the lead consulted since the peer's previous turn (SC-25), plus any owner interjection.
  3. Repeat until the round limit.
  4. Summary: lead.
  5. Check: peer, with the format brief.
- After the check, `parseDebateCheckReply` produces Open markers from disputes. `unparsed` produces none.
- **Controls:**
  - Wrap up sets `wrapUp`, and the next phase boundary jumps to summary.
  - Stop cancels the active turn (`host.cancel`), sets the round item `stopped`, and clears the state.
  - Add round increments `rounds`.
- **Interjection:** an owner message during a debate goes into the per-lead queue. Both sides receive it ahead of their next brief.
- **Save as decision:** call `issuesService.createDecision(input, actor)` in process (`src/main/issues/issues-service.ts:314`; `src/main/issues/issues-ledger-requests.ts:85` is the precedent) with the target `{ workspace: <lead worktree> }`.
  - Before showing the button, resolve availability with the exported `resolveProjectKey({ workspace: <lead worktree id or folder id> }, catalog)` (`src/main/issues/issue-project-resolution.ts:47`).
    - It throws `IssuesError`. Treat codes `not_found` ("Workspace has no project" or "not live") and `ambiguous` as `decision.state = 'unavailable'`, with the error's message as `reason`.
    - Folder workspaces always resolve to a `folder:<id>` key, so they are available. The unavailable case in practice is a git worktree with no project or an ambiguous one.
  - After saving, set `decision.state = 'saved'` and the `decisionId`. A second save is refused.

### Engine: lifecycle hooks

Back-link: [Hosts, phone and other chat features](logic.md#hosts-phone-and-other-chat-features).

- **Rewind (SC-39):**
  - Before `host.rewind`, the consult service cancels in-flight consults and any debate for that lead. Rewind is refused today while the chat is busy, so the cancel must finish first.
  - After a successful rewind (`rewindStructuredAgentSession`, `src/main/native-chat/agent-session-wire/structured-agent-session-rewind.ts:49`), retire every peer whose cards were cut, meaning any card with `sequence` greater than the cut item's.
- **Fork (SC-40):**
  - `forkStructuredAgentSession` (`src/main/runtime/rpc/methods/structured-agent-session-fork.ts:281`) must not copy `debate` into the fork's founding seed. Copy the `pendingHandoff` handling at line 220.
  - Peers are found by `leadSessionId`, so the fork has none.
  - In the native-copy branch (`ports.canCopy(record)`, line 296), the fork seeds only `[forkOpeningItem]` (line 302) and imports the provider's native transcript. That would drop every consult item, so append the source journal's `peer-card`, `debate-round` and `open-point` items up to `fromItemId` to `openingItems`, after the fork opening item. They keep their bodies but take new identities scoped to the fork. The non-copy branch already replays journal items and needs no change.
- **Harness switch (SC-38):** in `handoff-builder.ts` `transcriptRows` (lines 179-203):
  - Add a `peer-card` branch rendering `<peer name> (peer) replied: <reply>`.
  - Ignore debate-round items.
  - Add an `Open points (unresolved):` block to `renderPinnedSection` (line 136), fed from open-point items in state `open`. This needs a new `pinned.openPoints` field on `HarnessHandoffInput`.
  - Peer records are keyed by lead session id, so they survive the switch.
- **Compaction (SC-40):** nothing to do. Journal items aren't touched by `runStructuredCompaction`.
- **Peer records stay out of other session surfaces:** filter records with `peerOf` out of each of these. Without this, a peer could gain a tab through a side door, and the tests must cover each:
  - `host.listSessionTabs()` (`src/main/native-chat/agent-session-wire/structured-agent-session-host-tabs.ts:84`)
  - the status feed behind `agentSession.subscribeStatus` (`host.subscribeStatus`, `structured-agent-session-host.ts:552`)
  - the readable-session restorer
  - the sidebar session lists

  Restart reconcile (`structured-agent-session-restart-reconcile.ts`) must **not** skip peers. It settles their leases like any record.

- **Peer tab close (SC-14, SC-17):** add a peer branch to `closeStructuredAgentSessionTab` (`src/main/runtime/session-tabs/structured-session-tab-close.ts:40`).
  - When the record has a non-retired `peerOf`, it hides the tab (`setSessionTabVisibility(false)`) and retires the snapshot tab **without** calling `host.close`.
  - Today `host.close` (lines 60-62) stops the child, so closing a peer tab would cut short a running peer turn.
  - The consult service never treats a hidden tab as retired.

### Desktop UI

Back-links: [Screens](logic.md#screens), [Peer cards and sessions](logic.md#peer-cards-and-sessions).

- **Composer `@@`:**
  - `R/chat/composer/editor/triggers.ts:11` `detectTrigger` calls `detectPeerMentionTrigger` first and returns a new trigger kind `'@@'`. Widen `Trigger.kind` in `editor/types.ts:3`.
  - Add a `peer` pill kind to `Pill` (`editor/types.ts:8`) and match it before the file branch in `pills.ts:87`.
  - Add a `peer` source to `Suggestion` (`SuggestionList.tsx:19`). Each row carries a `disabledReason`, and the list gets a hint slot for "No saved peers yet".
  - The new hook `R/chat/composer/use-peer-suggestions.ts` reads `agentSession.consult.roster`.
- **Submit:** in `R/chat/session/ChatSessionComposer.tsx:271-303`, intercept like brainstorm (lines 284-290).
  - A draft with peer mentions goes to `agentSession.consult.ownerSend`.
  - A draft parsed by `parseDebateCommand` goes to `debate.start`.
- **`/debate`:**
  - Add a host command to `composerCommandsFor` (`composer-commands.ts:63`), gated by `AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY` through `useStructuredAgentSessionHostCapability`.
  - Add `parseDebateCommand(text)`, modeled on `brainstormIdeaFrom` (line 109).
  - The Debate button goes in `Composer.tsx` between the ModeChip and the flex spacer (about lines 556-557), behind a new `ComposerProps` field. The sheet uses `@/components/ui/sheet`.
- **Transcript:**
  - Add block types `peer-card`, `debate-round` and `open-point` to `ChatBlock` (`R/chat/chat-turns.ts:25`), and project them with `revise`/`track` keyed by item identity (the switch branch at about line 369 is the model).
  - Handle the new types in `Turn.tsx` `BlockView`, `blockKey` and `rowKindOf`. An open point in state `open` is `pending-ask`.
  - Handle them in `src/renderer/src/components/fork-workstreams/workstream-activity-interleave.ts:~61`.
  - **New rows:**
    - `R/chat/turn/PeerCardRow.tsx` uses `Card` with its `header` slot (`R/chat/cards/Card.tsx:7`), the tooltip for provenance, and a failed state modeled on `ErrorRow.tsx`.
    - `DebateRoundRow.tsx` is modeled on `ModeMarkerRow.tsx`.
    - `OpenPointRow.tsx` uses `ModeMarkerRow` as the base, with `AskRow`'s resolved one-liner.
  - Actions go through `ChatTurnEnv` (`R/chat/turn/chat-turn-env.ts`).
- **Peer tab:**
  - Open it with `openStructuredAgentSessionProvisionalTab` (`src/renderer/src/lib/structured-agent-session-launch-surface.ts:140`) with `afterTabId` set to the lead tab and the label "<peer> (peer of <chat>)", after `agentSession.reveal` (`src/main/runtime/rpc/methods/structured-agent-session-reveal.ts`).
  - **How a tab learns it's a peer:** expose `peer: { leadSessionId, name } | null` on the `agentSession.options` result, which every opened tab reads (the mobile structured session hook does too).
    - `AgentSessionAttachResult` isn't enough, because a revealed tab never calls create or attach.
    - Older hosts omit the field, which means not a peer.
  - **Peer composer slot:** `ChatSession.tsx:437` passes, in place of `ChatSessionComposer`, a small `PeerSessionFooter` that renders `NativeChatPromptSlotNotices` with the peer notice. Omitting the composer would otherwise also drop the notices slot it hosts (`ChatSessionComposer.tsx:330`).
  - The notice is a `NativeChatComposerNotice` with a Start fresh `action`. Add a `peer` notice kind in `src/renderer/src/components/native-chat/native-chat-composer-notice.ts:15`.
  - Add an optional `label` parameter to `openStructuredAgentSessionProvisionalTab` for the "<peer> (peer of <chat>)" title.
  - Gate `composerReady` and `useNativeChatComposerRevealFocus` (lines 217-226).
- **Colors:** add `--peer-1` through `--peer-8` to `src/renderer/src/assets/main.css`, with light and dark values, plus a "Peer colors" section in `docs/STYLEGUIDE.md`. They must not reuse the `--tool-*` hues.
  - Contrast-test them like `graphite-token-contrast.test.ts`.
  - Color is never the only marker: the card always shows the peer's name.
- **Settings > Peers:** these four registration points are all required:
  1. `src/renderer/src/lib/settings-navigation-types.ts`
  2. `src/renderer/src/hooks/settings-navigation-capability-sections.ts` (after `orchestration`)
  3. `R/settings/settings-capability-section-renderers.tsx`
  4. `R/settings/settings-page-renderer.tsx:132`

  Within the pane:
  - The pane is `R/settings/PeersPane.tsx`. The list editor follows `QuickCommandsPane.tsx` and `QuickCommandsList.tsx`, and the numbers use `NumberField` like `OrchestrationPane.tsx:166`.
  - The harness and model picker comes from a session-free hook extracted from `use-composer-harness-switch.ts`, the roster plus catalog half (`useSwitchableHarnesses`, `listedModels`/`loadHostCatalog`).

### Persistence of settings

Back-link: [Saved peers and the @@ picker](logic.md#saved-peers-and-the--picker), [Lead-started consults](logic.md#lead-started-consults) (SC-5, SC-10).

- Normalize the new keys:
  - On load: `src/main/persistence/loading-store/normalize-loaded-global-settings.ts`, following `terminalQuickCommands` at line 144.
  - On write: `src/main/persistence/applying-settings/settings-update.ts`, following `terminalQuickCommands` at about line 108 and `nestedWorkerMaxDepth` at line 78.
  - The normalizer, `normalizeSavedPeers`, lives in `src/shared/consult/consult-saved-peer.ts`. It drops entries whose name fails the syntax regex, duplicate names, ineligible agents and unknown colors.
  - It **doesn't** drop a peer whose name now collides with a harness id. The collision check (`isTuiAgent(name)`) runs only on create and rename in Settings > Peers.
  - A saved peer that collides after an upgrade stays usable as `@@name`, and Settings shows a "rename this peer" notice on its row (SC-5).
- **Renderer-writable only:** `consultBudgetPerMessage` and `consultPeers`, as with `nestedWorkerMaxDepth` (`src/shared/global-settings-types.ts:290-293`). The mechanism is omission: leave both keys **out of** the `SettingsUpdate` zod schema (`src/shared/rpc-contract/client-settings-params.ts:88`), so an agent can't raise its own cap or add peers through `quirky settings update`. `debateDefaultRounds` may go in the schema.
- **Phone access:** project the three keys to clients in `src/main/runtime/runtime-client-settings.ts` and `runtime-client-settings-shape.ts`, the `settings.get` projection, so the phone reads saved peers.

### Phone

Back-link: [Hosts, phone and other chat features](logic.md#hosts-phone-and-other-chat-features) (SC-36).

- **Autocomplete:** add a `'peer'` `AutocompleteKind` to `mobile/src/session/mobile-native-chat-autocomplete.ts:5`. Detect it with `detectPeerMentionTrigger` before the `@` file check.
  - Menu rows go in `mobile-native-chat-composer-menu.ts` and `MobileNativeChatComposerMenu.tsx`.
  - Roster rows reuse `useMobileHarnessSwitchRoster` and `defaultModelLabel` for the ad hoc entries.
- **`/debate`:** add it to the shared slash registry (`structuredSessionSlashCommands`, `src/shared/structured-agent-session-composer`), so desktop and phone list it.
  - Sends that parse as `@@` or `/debate` route to the consult RPCs in the structured send path, `mobile/src/session/use-mobile-structured-send-with-outcome.ts`, with command parsing in `mobile/src/session/mobile-structured-composer-command.ts`. The `use-mobile-native-chat-message-send.ts` and `mobile-native-chat-send-classification.ts` hooks serve terminal chats and must not be used.
- **Rows:** follow the skill-use precedent.
  - A selector `mobile/src/session/mobile-native-chat-consult-items.ts`.
  - Rows `MobileNativeChatPeerCardRow.tsx`, `MobileNativeChatDebateRoundRow.tsx` and `MobileNativeChatOpenPointRow.tsx`, wired through `use-mobile-native-chat-row-renderer.tsx:49-82` and `MobileNativeChatMessage.tsx`.
  - Tapping the model badge opens provenance in `MobileNativeChatMessageActionsSheet.tsx`.
- **Debate controls:** a strip like `MobileNativeChatPromptStrip.tsx` with Wrap up, Stop and +1 round.
- **Peer tab:** a normal structured tab whose composer is hidden when the attach result reports `peerOf`. Copy the composer-lock handling covered by `MobileNativeChatView.composer-lock.test.ts`.
- **Colors:** mobile theme equivalents of the 8 peer colors go in `mobile/src/theme/mobile-theme`.
- **Settings:** Settings > Peers isn't built on the phone.

## Decisions Locked coverage

Back-link: [Decisions Locked](logic.md#decisions-locked). Each locked area is implemented by the following sections:

- **Scope:**
  - Desktop UI
  - Phone
  - Non-goals
- **Trigger and turn-taking:**
  - `@@` mention grammar
  - Engine: consult service
  - Engine: debate
  - Desktop UI
- **Peer context and memory:**
  - `consult-context-builder.ts` in Engine: consult service
  - `peerOf.lastContextItemId`
  - Peer tab close
- **Timeline presentation:**
  - Journal items in the lead's journal
  - Desktop UI
  - Phone
- **Limits, failures and permissions:**
  - Engine: read-only peers
  - `consult-budget.ts`
  - Failure mapping
  - Peer eligibility
- **Peer identity and provenance:**
  - Saved peers and settings
  - `peerOf.peer` snapshot
  - `modelChangedFrom`
- **Authority and dissent:**
  - `open-point` items
  - Debate check reply format
  - Engine: debate
- **Roster independence:**
  - Peers can't consult
  - `peerToolDecision`
  - The debate peer brief carries third-peer cards
- **Approach and design:**
  - Architecture
  - Engine: lead auto-approve
  - Engine: lifecycle hooks
  - Capability

## DO-NOT-CHANGE fences

- **Journal row kinds** (`KNOWN_ROW_KINDS`, `src/main/native-chat/agent-session-journal/journal-row-schema.ts:387`). An unknown row kind makes older builds refuse to open the chat. New content rides `kind: 'item'` rows only.
- **The three existing Codex policy presets** and their comment in `codex-structured-permission-policy.ts`. They encode the deliberate choice not to override a user's `sandbox_mode` for normal chats. The read-only arm is peer-only.
- **Brainstorm read-only behavior** (`brainstormToolDecision`, `QUIRKY_READ_GROUPS`). Brainstorm sessions must keep returning `ask` for unlisted bash, so the owner can approve. Only the new `peerToolDecision` maps to deny. Exporting `readOnlyBash` must not change its result.
- **`ask.*` RPC methods and the `quirky ask` CLI.** Consult copies their patterns but must not change their wire shapes, because older CLIs and agents depend on them.
- **Existing handoff-builder output** for message, tool and switch rows. Harness-switch handoffs already in flight and their tests depend on the exact text. Only add branches.
- **`AgentSessionRecord` schema version** (`src/shared/agent-session-record.ts:49`). `peerOf` and `debate` are optional fields. A version bump would break reading records written by older builds.

## Always / Ask / Never

**Always:**

- Key peer behavior on `record.peerOf`, read fresh from the store at each decision point. Never cache it in a closure that outlives a Start fresh.
- Write consult items with the identities in Data models and revise them by re-appending.
- Gate every new client-visible item behind `AGENT_SESSION_CONSULT_ITEMS_CAPABILITY`, through the RPC-boundary projector.
- Use `openEnum` for every state field the clients read.
- Refuse consult RPCs from peer callers on the host, not only in the CLI.
- Route `@@` detection through `src/shared/consult/consult-peer-mention.ts` on desktop, phone and host.

**Ask:**

- If `OrchestrationPartyIdentity` can't name the lead without orchestration state, propose the `from` field change before making it.
- If the Codex app-server rejects `sandbox: 'read-only'` in `thread/start`, stop. That is a feasibility escalation against SC-29.
- If omp's ACP permission traffic doesn't cover every write and command, stop. That is a release gate in SC-31.
- If a Codex lead under its `workspace-write` sandbox can't reach the Quirky runtime socket to run `quirky consult`, stop and escalate. Verify it with the real-CLI Codex test before building the Codex lead path, since the `quirky ask` path from Codex leads is the precedent to check.
- How to present per-consult cost when no harness reports it. The default is to show tokens only.

**Never:**

- Never give a peer session a visible tab at creation.
- Never let a peer prompt wait for a human. Every peer permission or question path answers immediately.
- Never auto-approve a `quirky consult` command that fails `isStandaloneQuirkyConsult`.
- Never import `src/main` from `src/cli`.
- Never add Windows or Linux branches.

## Cross-cutting

- **Security:**
  - Read-only enforcement is layered for Claude: tool allowlist, isolated settings, no MCP, plus the `canUseTool` backstop. Enterprise managed settings still load under `settingSources: []`, and the backstop covers them.
  - Auto-approval is limited to one exact command shape.
  - The budget and saved peers can't be changed by agents.
- **Observability:** log each consult start and finish with `consultId`, lead session id, peer key, outcome and duration, at the same level as harness-switch logs. Don't log briefs or replies.
- **Migration:** none. Every new field and setting is optional with a default.
- **Rollback:** an older build keeps the new items readable and draws nothing (unknown body kinds). A peer record opened by an older build looks like an ordinary chat with no tab. That's acceptable.
- **Remote and mixed versions:** an older host lacks `AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY`. The composer hides `/debate` and `@@`, and the CLI exits `incompatible_runtime`.

## Testing strategy

Back-link: [In scope and out of scope](logic.md#in-scope-and-out-of-scope) (Success means).

Run one file at a time, after `pnpm run build:packages`:

`COMMAND:` `QUIRKY_ALLOW_LOCAL_TESTS=1 pnpm exec vitest run --config config/vitest.config.ts <file>`

`COMMAND:` `pnpm run generate:rpc-params-catalog`, then `pnpm run verify:rpc-params-catalog`

`COMMAND:` `pnpm run verify:bundled-skill-guides`, `pnpm run verify:skill-bundle-manifest`, then `pnpm run check:code-quality:changed`. The new skill and the CLI help strings also touch the localization catalogs that lint checks.

| Test file                                                                               | Must cover                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/consult/consult-peer-mention.test.ts`                                       | Saved and ad hoc tokens, trailing punctuation (`@@neon,` and `@@neon?`), start-of-line and after-whitespace only, fenced code exclusion, the diff hunk header `@@ -12,4 +12,6 @@` never matching, precedence over `@` |
| `src/shared/consult/consult-debate-check-reply.test.ts`                                 | Confirm, multiple disputes, unparsed                                                                                                                                                                                  |
| `src/shared/consult/consult-saved-peer.test.ts`                                         | Name rules, reserved harness names, normalization drops invalid entries                                                                                                                                               |
| `src/shared/agent-session-brainstorm/brainstorm-read-only-policy.test.ts` (extend)      | `peerToolDecision` deny for unlisted bash and any `quirky` command; `isStandaloneQuirkyConsult` rejects chaining, pipes, redirection, `$`, backticks and subshells; brainstorm results unchanged                      |
| `src/main/native-chat/consult/consult-service.test.ts`                                  | Fan-out in finish order; follow-up reuse; `--fresh` retires; failure doesn't consume budget; Retry re-runs one peer; caller-is-peer refused                                                                           |
| `src/main/native-chat/consult/consult-budget.test.ts`                                   | Cap per owner message, fan-out blocked whole, host question allow and continue-without, interjection resets                                                                                                           |
| `src/main/native-chat/consult/debate-runner.test.ts`                                    | Rounds alternate; interjection reaches both sides; wrap up, stop and add round; check reply disputes become Open markers                                                                                              |
| `src/main/native-chat/consult/consult-context-builder.test.ts`                          | Tool calls dropped; catch-up from `lastContextItemId`                                                                                                                                                                 |
| `src/main/native-chat/consult/consult-session-lifecycle-hooks.test.ts`                  | Rewind retires cut peers; fork has no peers or debate; tab close keeps the peer; peer records excluded from saved listings, restore and reconcile                                                                     |
| `src/main/native-chat/consult/peer-turn-runner.test.ts`                                 | Each failure mapping (rate-limited with resetsAt, context-limit heuristic, crashed, timed-out, stopped, unavailable, unknown outcome)                                                                                 |
| `src/main/claude/claude-structured-launch-resolution.test.ts` (extend)                  | Peer options set `tools`, `settingSources: []`, `strictMcpConfig`, and no plugins; configured args can't override                                                                                                     |
| `src/main/claude/claude-structured-inbound-control.test.ts` (extend)                    | The peer backstop denies everything but Read, Grep and Glob; lead auto-approve of a standalone consult                                                                                                                |
| `src/main/acp/acp-structured-acquire.test.ts` (extend)                                  | The peer gate never calls `prompts.handle`; full-access never applies to peers                                                                                                                                        |
| `src/main/codex/codex-structured-real-cli-permissions.test.ts` (extend, real CLI, CI)   | `sandbox: 'read-only'` accepted, and a write blocked before it happens                                                                                                                                                |
| ACP real-CLI verification for omp (new, CI)                                             | Every edit and shell command from omp arrives as `session/request_permission`. This is the release gate                                                                                                               |
| `src/main/runtime/rpc/methods/structured-agent-session-consult-item-capability.test.ts` | Downgrade to status for clients without the capability, across history, subscribe and item                                                                                                                            |
| `tests/e2e/cross-version-wire/cross-version-agent-session-wire.unit.test.ts` (extend)   | Old client capability list derived from baseline; new items downgrade                                                                                                                                                 |
| `src/main/native-chat/harness-switch/handoff-builder.test.ts` (extend)                  | Peer card rows attributed to the peer; open points pinned; existing output unchanged                                                                                                                                  |
| `R/chat/chat-turns.test.ts` (extend)                                                    | The three block types, revision in place, open point as pending-ask                                                                                                                                                   |
| `mobile/src/session/mobile-native-chat-autocomplete.test.ts` (extend)                   | `@@` trigger and diff-header exclusion on the phone                                                                                                                                                                   |

Acceptance bar: the three Success items in the logic spec pass on CI, every scenario SC-1 to SC-40 has a covering test or a recorded manual check, and the Screens acceptance items match the mock as amended.

## Non-goals

- Role-pipeline loops (QRK-24) and anything in the logic spec's out-of-scope list.
- Running native chat or peers on remote hosts. Peers inherit native chat's local-only support.
- A peer composer, peer-to-peer consults, or write-capable peers.
- Per-consult currency cost from harnesses that don't report it.
- Changing orchestration workers, the brainstorm feature or `quirky ask`.
