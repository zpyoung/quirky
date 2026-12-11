# Native Chat

Native Chat is a host-owned agent conversation. Desktop and phone read a durable journal and send typed requests to the runtime that owns it. The desktop chat does not mirror a terminal or send keystrokes. The terminal dock shares the composer UI, but writes to a PTY instead.

## 1. Locate the implementation

| Concern                         | Start here                                                                                                                                                                                                                      |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop tab and file drop       | [`NativeChatView`](../../src/renderer/src/components/native-chat/NativeChatView.tsx), [`StructuredAgentSessionPaneOverlayLayer`](../../src/renderer/src/components/native-chat/StructuredAgentSessionPaneOverlayLayer.tsx)      |
| Desktop controller and renderer | [`ChatSession`](../../src/renderer/src/components/chat/session/ChatSession.tsx), [`ChatView`](../../src/renderer/src/components/chat/ChatView.tsx)                                                                              |
| Phone controller                | [`useMobileStructuredAgentSession`](../../mobile/src/session/use-mobile-structured-agent-session.ts)                                                                                                                            |
| RPC and wire                    | [`structured-agent-session.ts`](../../src/main/runtime/rpc/methods/structured-agent-session.ts), [`agent-session-wire.ts`](../../src/shared/agent-session-wire.ts)                                                              |
| Session host and adapters       | [`StructuredAgentSessionHost`](../../src/main/native-chat/agent-session-wire/structured-agent-session-host.ts), [`structured-agent-runtime-registrations.ts`](../../src/main/runtime/structured-agent-runtime-registrations.ts) |
| Durable identity and journal    | [`agent-session-record.ts`](../../src/shared/agent-session-record.ts), [`journal-store.ts`](../../src/main/native-chat/agent-session-journal/journal-store.ts)                                                                  |

## 2. Launch and ownership

The host advertises which harnesses can open a chat and which capabilities each client can use. New conversations open through the structured launch path. Adopting a provider conversation is separate: the host must prove the account, conversation and workspace, and ensure another writer is not still running. For a supported adoption the host imports the provider transcript before publishing the chat. Subsequent live turns come from the adapter, not from watching that transcript.

A Quirky session ID identifies the conversation. The provider's thread or conversation ID identifies one native session; it can change after `/clear`, a provider replacement, or a harness switch. The durable record pins the execution host and workspace (folder or Git worktree), account, launch directory and provider handle chain. A lease fences writes to the current owner. Use the durable session and its live fence rather than inferring identity from `cwd`, a terminal tab, or a provider identifier.

The runtime that holds the workspace owns the provider process, journal, and attachment files. A connected desktop or phone reads and writes through that runtime's RPCs. For a workspace on another runtime, do not read the desktop's local disk or assume it owns the chat. Gate optional requests by the connected host's advertised capabilities: clients and hosts update independently.

Both native `agy` and managed Antigravity ACP use an isolated chat home and an explicit login. Shell API keys, Google Cloud credentials and the terminal keyring do not choose a chat's account (QRK-D16).

## 3. Conversation data

```mermaid
flowchart LR
  UI[Desktop ChatSession or phone controller] -->|typed mutation| Host[Owning session host]
  Host -->|accept and order| Journal[Durable session journal]
  Host -->|dispatch| Adapter[Provider adapter]
  Adapter -->|normalized events| Journal
  Journal -->|history pages and live updates| UI
```

The journal is the UI's source of truth. Items have stable identities and revisions; a tool result updates its call using the provider's call ID, not proximity in the transcript. Turn records own lifecycle and timing. A send submission records its handoff and settlement separately from the turn and its messages. An epoch marks a replacement of the visible history, such as a rewind. A page cursor belongs to that epoch; a client must not merge an old page into a new one.

[`useStructuredAgentSessionTransport`](../../src/renderer/src/components/native-chat/use-structured-agent-session-transport.ts) supplies the desktop controller with history and live updates. The shared reducer in [`structured-agent-session-reducer.ts`](../../src/shared/structured-agent-session-reducer.ts) applies them. The desktop uses [`projectChatTurns`](../../src/renderer/src/components/chat/chat-turns.ts) to group its journal items; the phone uses [`projectStructuredAgentSessionMessages`](../../src/shared/structured-agent-session-message-projection.ts) for its transcript. Keep provider protocol metadata out of prose and status rows unless it conveys something the reader needs.

## 4. Sending and answering

[`ChatSessionComposer`](../../src/renderer/src/components/chat/session/ChatSessionComposer.tsx) integrates the conversation controls with the shared CodeMirror [`Composer`](../../src/renderer/src/components/chat/composer/Composer.tsx). A normal prompt calls `agentSession.send`. Attachments are references to files the owning runtime admitted; a known path alone does not authorize a download. Slash commands, approval responses and question answers use their own typed paths when supported.

Acceptance means the host recorded the submission or the queued draft; it does not mean the provider saw or answered it. Queue cards retain their accepted body and execution choices. A retry must use the same operation identity if it is retrying the same request; a new press is a new action. The host serializes conversation writes and reconciles the provider's later handoff, turn, and settlement events. Keep drafts visible when the outcome is unknown rather than silently sending them again.

`agentSession.options` exposes the host's known choices and evidence about the current values. `agentSession.setOption` changes the owned session; new-chat defaults are separate from a launched chat's settings. The host captures applicable model, effort, and interaction settings when it admits a message so later picker changes do not rewrite what a queued message will run with. A permission choice affects launches, not just a displayed label.

## 5. Desktop rendering

`NativeChatView` wraps `ChatSession` in a pane file-drop surface. `ChatSession` owns the structured controller, composer and panels. `ChatView` draws that state; it does not open a second transcript pipeline or select between renderer runtimes.

| Component                                | Role                                                                                   |
| ---------------------------------------- | -------------------------------------------------------------------------------------- |
| `ChatHeader`                             | Title, harness and model, status, context use, and host-supported actions.             |
| `ChatTurnList` and `Turn`                | Oldest-first turns, with the reader's expansion state kept outside the journal.        |
| `Activity` and `ReasoningRow`            | Tool groups and reasoning. Details fold without changing journal order.                |
| `AskRow`                                 | Pending or settled approval and question cards. Only actionable asks offer a response. |
| `ChangesCard`, `AgentsCard`, `PlanPanel` | File changes, subagents, and plan versions.                                            |
| `ChatMarkdown`                           | Prose, code, math, Mermaid, file and image references.                                 |
| `ChatFindBar`                            | Search within the transcript.                                                          |

A user message opens a conversational turn. Fork provenance is conversation metadata, not a synthetic first turn. Older history prepends by cursor; `ChatView` preserves the viewport's distance from the bottom after the older page lands. Streaming content pins to the tail only while the reader is near the bottom.

The transcript, composer and dock strips share the `--chat-content-max-width` column token in [`main.css`](../../src/renderer/src/assets/main.css) (`46rem`). It is not a user preference. Use the existing chat tokens and [style guide](../STYLEGUIDE.md), not new surface or shadow colors.

## 6. Rewind, forks, and reopening

The session record and journal survive closing a view. The host can restore a readable journal without starting a provider. Starting or resuming a native child requires verified ownership and a supported adapter; a durable transcript by itself is not proof the child is still running.

Rewind changes Quirky's conversation. File rewind is separate and requires a compatible checkpoint; a dirty editor can prevent applying it. Undo restores Quirky's prior view of the conversation and, when offered, the files affected by that rewind. It does not rewind or reconstruct the provider's original native history.

In the same open view, Redo reapplies the same cut after Undo if the restored journal has not changed. A file redo asks before restoring the original checkpoint again and still allows an Undo of the new operation. Mobile offers conversation-only rewind, Undo, and Redo. Codex's native rollback and Claude's provider fork are not reversed by these controls; a restored or redone Quirky chat starts a fresh provider context from the visible transcript. Portable rewind uses that same boundary without asking the provider to rewrite its history.

A fork either adopts a provider copy or starts a new chat seeded from a completed journal prefix. Provenance identifies the source chat. The new chat does not inherit Full access. A harness switch keeps history in the same chat and starts a new provider segment under host control.

## 7. Terminal dock and provider transcripts

The terminal dock is an input surface for an existing terminal. [`TerminalDockComposer`](../../src/renderer/src/components/terminal-pane/fork-terminal-dock/TerminalDockComposer.tsx) mounts `Composer` in `terminal` mode. [`submitToTerminalAgent`](../../src/renderer/src/components/terminal-pane/fork-terminal-dock/terminal-dock-submit.ts) resolves a live PTY and calls the [`native-chat-runtime-send.ts`](../../src/renderer/src/components/native-chat/native-chat-runtime-send.ts) façade. Its serialized body, clear, verified write, and outcome code lives in [`native-chat/pty-send/`](../../src/renderer/src/components/native-chat/pty-send/). Input quarantine and a changed PTY can defer a dock draft; neither applies as a PTY operation in a structured chat.

The dock's settings are `experimentalTerminalDock` and `dockTerminalComposerByDefault`. `TerminalPaneDockMount` mounts it in the terminal pane's reserved slot; it is not another chat renderer. It stays separate from the structured chat overlay.

The provider-file decoders and watcher still have consumers, including conversation import and provider history. They do not drive `NativeChatView`. When adding a harness, register its runtime definition and adapter first. Add transcript admission and decoding only if the host can safely adopt its provider history; adding a decoder does not make a live structured chat.
