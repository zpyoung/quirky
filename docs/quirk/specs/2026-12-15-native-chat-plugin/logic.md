# Ship desktop Chat independently of Quirky

Quirky owners should be able to update the transcript and composer in desktop tabs and Avatar, then roll back, without replacing the desktop app or its paired server. The first desktop release establishes that boundary. Subsequent UI releases must prove they can use it without costing the owner a conversation, draft or decision.

## Conceptual model

Quirky runs the conversation. The official Chat plugin presents it. The plugin ships with the desktop app and shares its React tree so it can reuse focus handling, keyboard shortcuts and embedded controls. It has the trust of application code. A signature establishes provenance, not isolation.

| Owner                | Responsibility                                                                                                                      |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Desktop Quirky       | Tabs, host selection, saved drafts, reading position, plugin verification, activation and recovery                                  |
| Session host         | Agent execution, conversation journal, permissions, pending decisions and authoritative results                                     |
| Official Chat plugin | Transcript, composer, model controls, chat actions and presentation of supported workflow cards                                     |
| Avatar               | Thread identity, header, activity, screen context, visibility and queue-only follow-ups                                             |
| Workflow plugins     | Their own steps, instructions and actions through the [existing workflow contract](../../../readme/plugin-sdk.md#chat-workflows-v1) |

## How a turn travels

The desktop selects a workspace and its owning host. Chat opens the existing conversation or asks Quirky to start a new one. The host checks what the caller may do, records accepted work and sends updates to attached clients. The desktop plugin displays those updates. The phone uses its own native view of the same session.

Avatar supplies the shared view with its own controls and behavior. The owner can clear screen context before sending. While Avatar is working, a follow-up waits instead of redirecting the active turn. Showing its workspace tab hides the sidebar copy. Changing the view never starts a new thread.

Quirky retains drafts outside the replaceable view. On reconnect, the host settles what was sent or answered. The view restores unsent work separately, so reopening a conversation cannot replay a message, approval or launch.

## Key decisions and release criteria

The [plugin SDK](../../../readme/plugin-sdk.md) lets plugins manage sessions and contribute workflows. Neither capability supplies a full desktop chat client. The new trusted view belongs to the desktop, not the selected server’s panel catalog. A paired host needs no Chat UI installation.

Only verified official releases can fill this role. A plugin ID, ordinary plugin approval, linked folder, arbitrary Git checkout or remote catalog entry is insufficient. The host still enforces access and owner decisions. Sharing a window means a bad release can disrupt the whole window, so recovery must work without a responsive Chat module.

Replace the built-in desktop view only when both conditions hold:

- Match the existing look, feel and supported behavior, including keyboard and accessibility, streaming and paging, drafts, attachments, skills, model controls, agent switching, approvals, workflows, visuals, peer consults, plans, forks and rewind. Preserve supported local and paired paths in folders and worktrees. Preserve terminal behavior.
- With the desktop and server builds held fixed, update the visible transcript and composer in tabs and Avatar, then roll back. Demonstrate continuity across a phone decision, an unsent draft, a broken update and a cold restart. Show that an alternate test view can serve Avatar without changing Chat tabs or duplicating the session.

## Behavior and scenarios

1. **SC-1: Open a conversation after upgrading**
   - **Given** a compatible local or paired chat, **when** the owner upgrades and reopens it, **then** the bundled plugin restores its tab, handle, history, reading position and draft. Local Chat can start offline. An explicit disable choice or recovery mode takes precedence.
   - **Data before:** **Paired chat**: `@@neon` on `studio`, one thread. **Draft**: “Compare both totals” with `basket.png`.
   - **Walkthrough:**
     1. The owner reopens the tab. Quirky attaches to the thread on `studio`.
     2. Chat restores the saved position and the original desktop’s draft without sending it.
   - **Data after:** **Paired chat**: same thread and handle. **Draft**: same text and attachment, unsent.

2. **SC-2: Reconcile a disconnect**
   - **Given** a send whose outcome is unknown or a pending owner question, **when** the desktop reconnects, **then** keep the last settled transcript visible, check the host before offering a retry and show each accepted result once. A pending request remains answerable from eligible clients until one answer wins.
   - **Data before:** **Comparison request**: accepted remotely, desktop disconnected before acknowledgement. **Approval**: pending.
   - **Walkthrough:**
     1. The owner approves on the phone. The host records the answer.
     2. The desktop reconnects and reads both outcomes.
   - **Data after:** **Comparison request**: one accepted turn. **Approval**: approved on phone, no second prompt.

3. **SC-3: Restore incomplete input**
   - **Given** an unavailable draft attachment, **when** the draft returns, **then** preserve its text, identify the missing file and block sending until the owner reattaches or removes it.
   - **Data before:** **Draft**: “Check this basket” with unavailable `basket.png`.
   - **Walkthrough:**
     1. Chat restores the text and names the missing file.
     2. The owner removes the reference.
   - **Data after:** **Draft**: text intact, no attachment, ready but unsent.

4. **SC-4: Substitute Avatar’s view**
   - **Given** a working Avatar, **when** Quirky supplies an alternate first-party view instead of the default Chat plugin, **then** the thread, draft, controls, context and queueing rules still apply. Ordinary tabs do not switch views.
   - **Data before:** **Avatar**: working, `checkout.ts` selected for the next send. **Chat tab**: official view.
   - **Walkthrough:**
     1. Quirky switches the sidebar to the test view. The owner clears the context and queues “Tell me when it finishes.”
     2. The owner reveals the same thread in its workspace. The sidebar copy hides.
   - **Data after:** **Avatar**: original turn uninterrupted, one queued follow-up without screen context. **Chat tab**: official view.

5. **SC-5: Disable Chat during a turn**
   - **Given** an active conversation, **when** the owner disables Chat, **then** retain status, available owner actions, Stop for running work and a way back to Plugins. Keep phone access and host prompts available. Offer no substitute composer. A new Chat request never silently launches a terminal.
   - **Data before:** **Chat**: enabled. **Agent**: working on `studio`.
   - **Walkthrough:**
     1. The owner disables Chat, then chooses New Chat. Quirky offers recovery or a separate terminal.
     2. The owner re-enables Chat rather than starting a terminal.
   - **Data after:** **Chat**: original thread and draft restored. **Agent**: same session, no extra launch.

6. **SC-6: Use different host and desktop versions**
   - **Given** an older paired server, **when** the plugin asks what it supports, **then** keep supported actions available. Never transfer the conversation to a different host.
   - **Host responses:**

     | Host support                               | Desktop result                                                            |
     | ------------------------------------------ | ------------------------------------------------------------------------- |
     | Ordinary Chat works, a new action does not | Keep the conversation usable and explain which action requires an update. |
     | Cannot safely operate the session          | Show status and recovery. Do not send.                                    |
     | Host has not answered                      | Show a pending check, not a refusal.                                      |

7. **SC-7: Activate a compatible release**
   - **Given** a verified compatible update, **when** an affected turn or decision is open, **then** wait until affected turns and decisions settle. Preserve focus, reading position and unsent work across the switch.
   - **Data before:** **Desktop Chat**: release 1.1*. **Avatar**: working. **Workflow**: awaiting an answer.
   - **Walkthrough:**
     1. Quirky verifies release 1.2*. Avatar finishes, but the question stays open on the old view.
     2. The owner answers on the phone. Quirky confirms the result and waits for resulting work to settle before switching.
   - **Data after:** **Desktop Chat**: release 1.2* in both views. **Avatar**: same thread. **Workflow**: answered once.

8. **SC-8: Recover from a bad update**
   - **Given** an unverified or incompatible candidate, **when** Quirky checks it, **then** reject it before use. If a verified candidate fails during activation, restore the last working approved version if still allowed and compatible. Recover outside the affected window if necessary, without repeatedly launching a failed build. If no safe version exists, show recovery controls.
   - **Data before:** **Chat release**: working 1.1*, candidate 1.2*. **Session**: saved draft and one accepted send.
   - **Walkthrough:**
     1. The verified candidate fails to open the window cleanly. Quirky excludes it from automatic retry.
     2. Quirky restores the allowed previous release and reloads the affected window if needed.
   - **Data after:** **Chat release**: 1.1* active, including after restart. **Session**: draft readable, one accepted send.

## Screens

[Approved interactive mock](mock/mock.html) · [Screen inventory](mock/screens.md) · [Review record](mock/review.json)

The mock defines recovery and interaction states. The existing desktop design remains the visual reference for the full Chat experience.

| Screen          | State        | Acceptance                                                                          |
| --------------- | ------------ | ----------------------------------------------------------------------------------- |
| Chat tab        | default      | Show the same handle, history, resolved phone decision and restored composer.       |
| Chat tab        | empty        | Offer a first message in the selected workspace.                                    |
| Chat tab        | loading      | Retain settled content and draft while reconnecting.                                |
| Chat tab        | error        | Explain why Chat failed and offer retry or Plugins.                                 |
| Chat tab        | disabled     | Show status, plugin settings and Stop while working.                                |
| Chat tab        | rollback     | Identify the restored release and preserve the draft.                               |
| Chat tab        | missing-file | Name the file and require removal or reattachment.                                  |
| Avatar sidebar  | default      | Show context and queue follow-ups while busy.                                       |
| Avatar sidebar  | empty        | Explain that nothing needs attention and allow a first message.                     |
| Avatar sidebar  | loading      | Identify the thread being opened.                                                   |
| Avatar sidebar  | error        | Distinguish an unavailable Avatar from a disabled plugin and offer agent recovery.  |
| Avatar sidebar  | disabled     | Retain Avatar controls without a composer.                                          |
| Chat in Plugins | default      | Identify the official version, scope, enable state and update action.               |
| Chat in Plugins | loading      | Show verification while the working release stays available.                        |
| Chat in Plugins | error        | Offer safe window recovery with an eligible previous release.                       |
| New Chat        | default      | Start Chat when available, otherwise offer settings or an explicit terminal choice. |
| New Chat        | loading      | Check support on the selected host before launching.                                |
| New Chat        | error        | Explain incompatibility without starting a different session automatically.         |

## Scope and non-goals

This replaces the desktop conversation view and its delivery mechanism. It does not move agent execution, replace the phone client, introduce a second production Avatar interface, open a third-party chat marketplace or change the workflow API. Features needing new host capabilities still require a host release.

## Decisions Locked

### Ownership

- The plugin owns the complete desktop Chat experience.
- Desktop tabs and Avatar use the same plugin by default. Phone stays native.
- Compatible views can present existing workflows independently of the official client.
- Quirky can substitute an Avatar-specific view without exposing a user preference.
- Disabled Avatar chat retains status and controls, not a second composer.

### Continuity and recovery

- Continue existing conversations in place.
- Restore text and recoverable attachment references.
- Keep outstanding requests and accept each answer once.
- Disabling the plugin leaves a status tab and does not stop the agent.
- Explicit Chat requests offer recovery or an explicit terminal choice when unavailable.
- Restore the last working eligible release after a failed activation.

### Delivery

- Prove independent updates and rollback on unchanged app and server builds.
- Use a trusted first-party module in the desktop window.
- Only verified official Chat releases qualify.
- Bundle Chat by default and respect existing disable choices.
- Use the desktop installation for every compatible host.
- Gate unsupported actions individually on older hosts.
- Activate between turns after pending decisions settle.
- Require full desktop parity before replacement.
- UX review: approved mock v1, all four screens, no open pins.

## Industry Insights

- [Electron context isolation](https://www.electronjs.org/docs/latest/tutorial/context-isolation) separates preload code from the page. It does not separate two components sharing the same page. Treat Chat releases as app code.
- [VS Code webview persistence](https://code.visualstudio.com/api/extension-guides/webview#persistence) illustrates the state transfer required by isolated views. Sharing the tree reduces integration work, but Quirky must still retain recoverable state outside the view.
- [React’s duplicate-runtime guidance](https://react.dev/warnings/invalid-hook-call-warning) makes compatibility a condition of independent delivery. A valid signature alone cannot establish it.
- [React error boundaries](https://react.dev/reference/react/Component#catching-rendering-errors-with-an-error-boundary) handle rendering failures. [Electron renderer termination](https://www.electronjs.org/docs/latest/api/structures/render-process-gone-details) is a separate failure, so rollback cannot depend on the failed window.

## Deferred Ideas

No additional product features. The technical design owns these implementation choices:

- [tech-spec] Define the shared view contract, compatible runtime versions and how Avatar supplies an alternate view.
- [tech-spec] Define how Quirky verifies and activates an immutable release, detects failed activation and restores a known working version outside the affected window.
- [tech-spec] Define draft durability, downgrade compatibility and reconciliation across desktop and host versions.

## Glossary

- **Session host:** Local or paired Quirky runtime that owns the agent and conversation.
- **Journal:** The host’s durable record of conversation events and decisions.
- **View:** The replaceable interface attached to a session, not the running agent.
- **Turn:** Work the agent performs in response to a message, including waits for owner input.

## Status & amendments

Status: Approved 2026-12-15, including mock v1. Tech spec: [tech.md](tech.md), required because the work crosses the renderer, main-process and build subsystems.

### Amendments

- **2026-12-15, plugin switch.** Chat doesn't depend on the plugin system's master switch or plugin consent. It always appears in Plugins as an official built-in row. Its own enable toggle is the only explicit disable choice. Plugin recovery mode (`QUIRKY_PLUGIN_RECOVERY=1`) keeps Chat on the release bundled with the desktop app.
- **2026-12-15, trust root.** Official releases are verified against Ed25519 public keys that the desktop app ships. Production builds ship no key until the owner provisions a signing key, so they stay on the bundled release. Test builds accept a test key. The publishing location is decided before the first public update.
- **2026-12-15, first implementation run.** It builds the whole first-release boundary: the view contract and Chat slot, the release channel with activation and rollback, and a separately built Chat release proven to update and roll back on unchanged desktop and server builds. The bundled release is compiled from today's chat source, so desktop Chat behaves as it does now. Production builds use only that release until the parity criterion is met and a signing key is provisioned.
- **2026-12-15, lost sends (SC-2).** Only a resend of the same message waits for the host check, and for at most 30 seconds. A different message sends at once, so a send whose fate is unknown never freezes the chat. Hosts that can prove a send's outcome answer an identical resend from their record instead.
- **2026-12-21, plugin views in chat tabs.** Any plugin can supply a view for chat tabs once the owner approves it as app code. This replaces "Only verified official Chat releases qualify" for chat tabs only. Avatar and the signed Chat release channel still accept only verified official releases. Details: [Let plugins add agents and chat views](../2026-12-21-plugin-agents-and-chat-views/logic.md).
