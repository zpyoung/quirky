# Native brainstorm — tech spec

Status: Draft, written by the SDD run against the approved logic spec.
Logic spec: [logic.md](logic.md). Mock: [mock/mock.html](mock/mock.html), inventory [mock/screens.md](mock/screens.md).

Paths are repo-relative to the Quirky checkout. "Session" means a native-chat agent session (`agentSession.*`). "Brainstorm" means the feature in the logic spec.

## Architecture

A brainstorm is host state attached to one agent session. Back-links: [Conceptual model](logic.md#conceptual-model), [How data flows](logic.md#how-data-flows).

- **Shared contract.** This is `src/shared/agent-session-brainstorm/` and holds:
  - step and event schemas, ported from quirk's companion
  - two new journal item kinds, `brainstorm-step` and `brainstorm-state`
  - the capability constant
  - the event-turn envelope
  - RPC params

  Desktop, CLI, host and phone all build against this one directory.
- **Host model.** This is `src/main/native-chat/brainstorm/`. `StructuredAgentSessionBrainstorms` takes a `StructuredAgentTurnHost` (`send-agent-turn.ts`, the `Pick` of `send` and `waitForSendSettlement`), a `callerKey`, a `fence(sessionId)` getter and an `agentLaunch` port as constructor dependencies. It never imports the host class, so no import cycle forms. It, which runs on whichever process hosts the chat: the local main process, or the runtime on a `runtime:` host.
  - It owns the session folder `<worktreePath>/.quirky/brainstorms/<slug>/`.
  - It writes the two journal item kinds through `journal.appendItem`, revising in place by identity, the same way `StructuredAgentSessionVisuals` does (`src/main/native-chat/agent-session-wire/structured-agent-session-visuals.ts`).
  - It delivers owner actions to the agent as queued user turns through `sendAgentTurn` (`src/main/runtime/orchestration/send-agent-turn.ts:102`).
- **Transport to clients.** Clients use the existing journal history and subscribe stream. No new subscribe method is needed, because every visible brainstorm change is a journal item revision.
  - Mock HTML and spec text are read on demand with dedicated read methods, mirroring `agentSession.readVisual`.
- **Agent side.** The agent uses a new CLI group, `quirky brainstorm …`, which calls session-caller-only RPC methods. The agent writes its step JSON, mock HTML and spec markdown into `QUIRKY_CHAT_SCRATCH_DIR`, which lies outside the project and is writable in read-only mode, and passes the file path. The host validates the content and copies it into the session folder.
- **Skill.** Claude loads every skill in the plugin dir, Codex's `skills/extraRoots/set` and opencode's `skills.paths` take the skills root, so a sibling skill directory loads with visuals; verify on each path. The process the agent follows is a second skill, `resources/native-chat-visuals/skills/quirky-brainstorm/SKILL.md`, in the existing private plugin. It is loaded with chat visuals by the same Claude, Codex and opencode paths.
- **Gates** ([SC-15](logic.md#when-things-go-wrong)). Each agent has its own gate, keyed on the brainstorm's `readOnly` flag:
  - **Claude:** a `canUseTool` wrapper.
  - **opencode (ACP):** `onPermission`.
  - **Codex:** detection only. See the Amendment in logic.md.
- **Desktop UI.** It lives in `src/renderer/src/components/chat/brainstorm/`: step cards in the transcript, a third right-side panel kind, the header chip, the UX review and spec review views, `/brainstorm`, New brainstorm and the settings textarea.
- **Phone UI.** It lives in `mobile/src/session/brainstorm/`. It has cards and a decisions drawer, and an interactive mock frame behind a capability.

Technologies in play: zod (shared schemas), the agent-session journal, runtime RPC `defineMethod`, React and shadcn primitives (desktop), React Native (phone), and markdown rendering via the existing chat markdown renderer.

## Code references

### Create

- `src/shared/agent-session-brainstorm/brainstorm-steps.ts`: `BrainstormStep` zod schema and `validateBrainstormStep(raw: unknown): {ok: true, step} | {ok: false, error: string, field: string}`. This is a port of quirk's `htmlkit/steps.py`.
- `src/shared/agent-session-brainstorm/brainstorm-journal-items.ts`: `AgentJournalBrainstormStepItem`, `AgentJournalBrainstormStateItem`, their zod arms `BRAINSTORM_ITEM_ARMS`, and `BRAINSTORM_ITEM_KINDS` / `isBrainstormItemKind`.
- `src/shared/agent-session-brainstorm/brainstorm-events.ts`: the owner-event union, plus `formatBrainstormEventTurn(event): string` and `parseBrainstormEventTurn(text): BrainstormEvent | null`.
- `src/shared/agent-session-brainstorm/brainstorm-capability.ts`: `AGENT_SESSION_BRAINSTORM_CAPABILITY = 'agent-session.brainstorm.v1'` and `BRAINSTORM_MOBILE_INTERACTIVE_MOCK_CAPABILITY = 'agent-session.brainstorm-mock-frame.v1'`.
- `src/shared/rpc-contract/agent-session-brainstorm-params.ts`: zod params for every method in [RPC methods](#rpc-methods).
- `src/shared/agent-session-brainstorm/brainstorm-read-only-policy.ts`: `brainstormToolDecision(input): 'allow' | 'deny' | 'ask'`, shared by the Claude and ACP gates.
- `src/main/native-chat/brainstorm/brainstorm-session-store.ts`: session folder IO.
- `src/main/native-chat/brainstorm/brainstorm-host-model.ts`: `StructuredAgentSessionBrainstorms`, which appends and revises items, delivers turns and runs hand-off.
- `src/main/runtime/rpc/methods/structured-agent-session-brainstorm.ts`: method definitions.
- `src/main/runtime/rpc/methods/structured-agent-session-brainstorm-capability.ts`: the boundary downgrade for clients without the capability.
- `src/cli/specs/brainstorm.ts` and `src/cli/handlers/brainstorm.ts`: the CLI group.
- `resources/native-chat-visuals/skills/quirky-brainstorm/SKILL.md`: the ported process.
- `src/renderer/src/components/chat/brainstorm/`, which contains:
  - `BrainstormStepBlock.tsx` (dispatches by step kind)
  - `BrainstormQuestionsCard.tsx`
  - `BrainstormApproachesCard.tsx`
  - `BrainstormDesignSectionCard.tsx`
  - `BrainstormEditCard.tsx`
  - `BrainstormHandOffCard.tsx`
  - `BrainstormCollapsedStep.tsx`
  - `BrainstormPanel.tsx` (stage rail and decisions)
  - `BrainstormThread.tsx`
  - `BrainstormReadOnlyChip.tsx`
  - `BrainstormPausedBanner.tsx`
  - `BrainstormUxReviewView.tsx`
  - `BrainstormSpecReviewView.tsx`
  - `use-brainstorm.ts` (selects items for a session and wraps the client RPCs)
  - `brainstorm.css`
- `src/renderer/src/components/settings/BrainstormInstructionsSetting.tsx` and `src/renderer/src/components/settings/brainstorm-instructions-search.ts`.
- `mobile/src/session/brainstorm/`, which contains:
  - `MobileBrainstormStepCard.tsx`
  - `MobileBrainstormDecisionsDrawer.tsx`
  - `MobileBrainstormMockFrame.tsx`
  - `use-mobile-brainstorm.ts`

### Modify

- `src/shared/agent-session-journal-types.ts:373`: add `| AgentJournalBrainstormItem` to `AgentJournalItemBody`.
- `src/shared/agent-session-journal-schemas.ts:285`: spread `BRAINSTORM_ITEM_ARMS` beside the v1 arms.
- `src/shared/structured-agent-session-projection.ts`:
  - `v1ChatItemText` (~`:84-113`): add a text fallback for the brainstorm kinds, "Brainstorm: <title> — open on an updated app".
  - `pendingStructuredAgentSessionPrompt` (`:262-269`) and the `pendingPromptIds` fill (`:376-379`): treat a `brainstorm-step` item with `state: 'open'` and a step kind other than `done` as pending, so status becomes `attention`. An open `brainstorm-step` **bypasses `scope.isCurrentItem`** (`:268`; `structured-agent-session-current-work.ts:210-216`): it stays current while open across turn end, quit and restart (SC-4, SC-13). Apply the same bypass in every current-work consumer that filters prompts (`actionablePrompts` and siblings). The feed baselines silently on restore; that is acceptable because the agent only posts steps while running.
- `src/main/native-chat/agent-session-wire/structured-agent-session-turn-completion-feed.ts:121-170`: emit the `prompt` attention edge when a brainstorm step opens. This is the edge desktop needs-you (`src/renderer/src/components/native-chat/structured-attention-dispatch.ts`) and phone push (`src/main/runtime/structured-agent-session-mobile-attention.ts`) already consume. Retire the push when the step is answered, as answered prompts do (`src/main/runtime/runtime-mobile-notification-controller.ts:190`).
- `src/main/native-chat/agent-session-wire/structured-agent-session-host.ts:69,387-393`: construct `StructuredAgentSessionBrainstorms` and expose it the way `openView` is exposed.
- `src/main/runtime/rpc/methods/structured-agent-session.ts:321`: spread the brainstorm methods.
- `src/main/runtime/rpc/orchestration-session-caller.ts:74`: add the agent-side brainstorm methods to `SESSION_CALLER_ONLY_METHODS`.
- `src/main/runtime/runtime-rpc/runtime-rpc-mobile-agent-session-methods.ts:2`: add the client-side brainstorm methods. Do not add the agent-side ones.
- `src/shared/public-rpc/method-classification.ts`: the `agentSession.` prefix already classifies the methods as UNSTABLE. Mark `submit`, `confirmEdit` and `handOff` `destructive(...)`, following `respondToApproval` (~`:66`).
- `src/main/runtime/rpc/methods/structured-agent-session-gate-classification.test-fixture.ts`: list each new `agentSession.brainstorm.*` method in exactly one table.
- `src/shared/rpc-contract/rpc-params-catalog.generated.ts`: regenerate with `pnpm run generate:rpc-params-catalog`.
- The capability lists: add `AGENT_SESSION_BRAINSTORM_CAPABILITY` to all four:
  - `src/shared/remote-runtime-client-capabilities.ts:33`
  - `src/renderer/src/web/web-runtime-client-capabilities.ts:28`
  - `src/main/ipc/desktop-renderer-runtime-capabilities.ts:51`
  - `mobile/src/transport/mobile-runtime-client-capabilities.ts:39`

  Add `BRAINSTORM_MOBILE_INTERACTIVE_MOCK_CAPABILITY` only to the phone list.
- `src/main/native-chat/native-chat-visuals-skill-location.ts:42-52`: keep requiring only the visuals skill, so a missing brainstorm skill never disables visuals. Export `nativeChatBrainstormSkillPath(location): string | null`.
- `src/main/claude/claude-structured-inbound-control.ts:38,86`: wrap `canUseTool` with the brainstorm gate outside `bridgeClaudeAsk`, so the gate decides first.
- `src/main/acp/acp-structured-acquire.ts:115-123`: consult the brainstorm gate in `onPermission` before the existing full-access rule.
- `src/cli/specs/index.ts:37,69`, `src/cli/handler-group-manifest.ts:29-33` and `src/main/startup/cli-command-names`: register the `brainstorm` group.
- `src/shared/global-settings-types.ts` (near `:236-241`), `src/shared/default-global-settings.ts:146-147` and `src/main/persistence/loading-store/normalize-loaded-global-settings.ts:~138-142`: add `brainstormInstructions: string`, default `''`, normalized to `''` when not a string or longer than 8000 characters.
- `src/renderer/src/components/settings/ChatSettingsSection.tsx:91-95` and `src/renderer/src/hooks/settings-navigation-interface-sections.ts:5,63`: mount and index the instructions setting.
- `src/renderer/src/components/chat/chat-turns.ts:24-37,243-248` and `src/renderer/src/components/chat/turn/Turn.tsx:74-140`:
  - add a `brainstorm-step` `ChatBlock` variant, pushed before the root-row filter as asks are;
  - de-duplicate by identity through `revise` and `track`;
  - add the `BlockView` and `blockKey` cases.

  `brainstorm-state` items are not blocks. The panel reads them.
- `src/renderer/src/components/chat/session/ChatSession.tsx:68,226,269-294,321` and `src/renderer/src/components/chat/ChatView.tsx:34-35,268-269`:
  - add `OpenPanel` kind `'brainstorm'` with a `brainstormPanel` slot;
  - add a `review` mode that replaces the transcript column with the UX review or spec review view;
  - open the brainstorm panel automatically while a brainstorm is active.
- `src/renderer/src/components/chat/header/ChatHeader.tsx:184-200`: add a `brainstormChip?: ReactNode` prop, rendered after the status span.
- `src/renderer/src/components/chat/session/ChatSessionComposer.tsx:~140-176`: intercept a submit whose text starts with `/brainstorm ` (an idea is required) and call `agentSession.brainstorm.start` instead of sending.
- `src/renderer/src/components/chat/composer/composer-commands.ts:48-75`, `src/renderer/src/components/chat/composer/SuggestionList.tsx:54` and `src/renderer/src/components/chat/composer/Composer.tsx:256-312`: list `/brainstorm` as a host row. Choosing it fills `/brainstorm ` into the composer rather than running it.
- `src/renderer/src/components/tab-bar/QuickLaunchButton.tsx:240-289` and `src/renderer/src/lib/new-tab-agent-menu-rows.ts:16`: add a New brainstorm row per chat agent that launches a chat with `brainstormPending: true`. The chat opens in the brainstorm empty state, and its first send becomes `agentSession.brainstorm.start`.
- `mobile/src/session/use-mobile-native-chat-row-renderer.tsx:12-75` and `mobile/src/session/MobileNativeChatMessage.tsx:53`: render `brainstorm-step` items with `MobileBrainstormStepCard`, and add a decisions button to the chat header.
- `MobileBrainstormMockFrame` renders the mock with `buildNativeChatVisualDocument` (the same builder `MobileNativeChatVisualFrame` uses). Screen and state selection is a CSS rule injected after the mock HTML, not a script, because the phone shell's page policy (`script-src 'self'`) blocks every inline script in a srcdoc frame; pins are a parent-level long-press overlay. Buttons inside the mock respond on desktop only.

## Contracts & interfaces

### Session lifecycle (host) — [How data flows](logic.md#how-data-flows)

CONTRACT:
```
StructuredAgentSessionBrainstorms.start(sessionId, { idea: string, instructions: string }): Promise<{ ok: true, brainstormId, slug } | { ok: false, reason: 'already-active' | 'unwritable' | 'no-workspace' }>
StructuredAgentSessionBrainstorms.postStep(sessionId, rawStep: unknown): Promise<{ ok: true, stepId } | { ok: false, reason: 'invalid-step', error, field } | { ok: false, reason: 'no-brainstorm' | 'step-open' }>
StructuredAgentSessionBrainstorms.ownerAction(sessionId, action: BrainstormOwnerAction): Promise<{ ok: true } | { ok: false, reason: 'stale-step' | 'no-brainstorm' | 'not-open' }>
```

- **`start`:**
  - Creates the session folder.
  - Writes `session.json` and appends the `brainstorm-state` item at stage `context` with `readOnly: true`.
  - Sends the first turn: the idea, the owner's instructions, and the line "Follow the quirky-brainstorm skill", all in a `brainstorm-start` event envelope.
  - Precondition: the session has a workspace path. Folder workspaces qualify.
  - Fails `already-active` if a brainstorm on this session has not reached `done`.
- **`postStep`:**
  - Validates the step.
  - Refuses if a non-edit-card step is still open (`step-open`). An `edit-card` may open while another step is open; the interrupted step stays open.
  - Writes `steps/NNNN-<kind>.json` and appends a `brainstorm-step` item with `state: 'open'`.
  - Never sends a turn.
  - The step ids are 4-digit, zero-padded and monotonic per brainstorm.
- **`ownerAction`:**
  - Validates the action against the open step: a submit for a step that is not open fails `stale-step`.
  - Records the action to disk and revises the affected items.
  - Then queues exactly one event turn (`delivery: 'queue'`).
  - A submit marks the step `answered` and stores the answer on the item.
  - Drafts never produce a turn.
- **Turn-without-step reminder** ([SC-14](logic.md#when-things-go-wrong)):
  - On the turn-completion edge, if a brainstorm is active, no step is open and the turn item's lifecycle is not `interrupted` (`AgentJournalTurnItem`, `agent-session-journal-types.ts:261`), the host queues one `brainstorm-reminder` event turn.
  - A second consecutive such turn sets `state.stalled = true`, which renders "The agent didn't post a step" with Remind again. Remind again is the `remind` owner action.
  - Posting any step clears `stalled` and resets the counter.
- **Pause** ([SC-12](logic.md#when-things-go-wrong)):
  - When a session failure of kind `usageLimitReached`, `providerExited` or `providerStartFailed` arrives while a brainstorm is active, set `state.paused = {reason, resetsAt?}`.
  - `resume` with no agent calls the existing `agentSession.restartContinue` path, then queues a `brainstorm-resume` event turn carrying the snapshot.
  - `resume` with an agent launches a new chat through `agent.launch` (`target: existing`, same worktree, native chat surface) with a first message holding the `brainstorm-resume` envelope. It then rebinds `session.json.chatSessionId` to the new session and re-appends the current state and open step items into the new journal.
- **Hand-off** ([SC-11](logic.md#hand-off)): submitting the `hand-off` step with `{where, process}` behaves as follows.
  - `where: 'here'`: set `readOnly: false` and queue a `brainstorm-handoff` turn naming the process and the spec path.
  - `where: 'worktree'`: call `agent.launch` with `target: {kind: 'create-worktree'}`, the same agent and a native chat surface. The prompt names the absolute spec path in the original session folder and the process. After that, set `readOnly: false`, append a Handed off status, and stage `hand-off` done.
  - A folder workspace never offers `worktree`. The host refuses it with `not-open`.
  - `process` values are:
    - `sdd`: "Use the quirk:subagent-driven-development skill"
    - `executing-plans`
    - `from-spec`: "Implement from the spec"

    `sdd` and `executing-plans` are offered only when `discoverSkills({names:['subagent-driven-development'], sourceKinds:[...,'plugin']})` finds a skill whose `pluginName` is `quirk` for the chat's cwd (`src/main/skills/discovery.ts:266`).

### RPC methods — [Key decisions and why](logic.md#key-decisions-and-why)

Every method is `agentSession.brainstorm.<name>` and has `permission: 'workspace'`. Client-side methods take `{sessionId}`. Session-caller-only methods follow the view pattern exactly: params carry an `envelope` whose `sessionId` the CLI fills from `QUIRKY_AGENT_SESSION_ID`, and the handler compares it to the resolved caller (`structured-agent-session-view.ts:33-43,76`), refusing on mismatch.

Agent side (session-caller-only, not phone-allowed):

| Method | Params | Result |
|---|---|---|
| `step` | `{file: string}` (path in the scratch dir) | `{stepId}`, or error `invalid-step {error, field}` |
| `status` | `{text?: string, stage?: Stage, progress?: string, interruptible?: boolean, clear?: boolean, research?: 'ran' \| 'skipped'}` | `{ok}` |
| `decide` | `{file: string}` (a JSON array of `Decision`) | `{count}` |
| `reply` | `{threadId: string, text: string, resolve?: 'addressed' \| 'not-addressed'}` | `{ok}` |
| `mock` | `{file: string, version: number, screensFile: string, changedFile?: string}` | `{version}` |
| `spec` | `{file: string}` (markdown) | `{path}` |

Client side (phone-allowed):

| Method | Params | Result |
|---|---|---|
| `start` | `{sessionId, idea}` | `{brainstormId}` |
| `submit` | `{sessionId, stepId, answer: BrainstormAnswer}` | `{ok}` |
| `draft` | `{sessionId, stepId, draft: unknown}` (≤ 64 KiB) | `{ok}` |
| `comment` | `{sessionId, blockId, text, threadId?}` | `{threadId}` |
| `change` | `{sessionId, decisionId, to?: string, note?: string}` | `{ok}` |
| `confirmEdit` | `{sessionId, stepId, decision: 'confirm' \| 'cancel'}` | `{ok}` |
| `continue` | `{sessionId}` (Continue without the rest) | `{ok}` |
| `remind` | `{sessionId}` | `{ok}` |
| `resume` | `{sessionId, agent?: string}` | `{sessionId}`, the session that now holds the brainstorm |
| `readMock` | `{sessionId, version}` | `{html, screens}` (≤ 2 MiB) |
| `readSpec` | `{sessionId}` | `{markdown, path}` |
| `readDraft` | `{sessionId, stepId}` | `{draft \| null}` |

The rules for these methods:

- File params must resolve inside the session's scratch dir (`nativeChatScratchFolderFor`). Anything else is refused with `bad-path`.
- All mutation methods carry the existing envelope (`clientOperationId`, `expectedRuntimeFence`), as `quirky view` does in `src/cli/handlers/view.ts:136`.
- Params schemas are not `.strict()` (Rule 1 of `docs/reference/remote-wire-compatibility.md`).
- Enums read from the host use `openEnum` (Rule 4).

### Event turns — [How data flows](logic.md#how-data-flows)

The host sends every owner action to the agent as one user turn whose body is a single envelope:

REGEX: `^<brainstorm-event kind="([a-z-]+)" brainstorm="([0-9a-f-]{36})">\n([\s\S]*)\n</brainstorm-event>$`

- The inner text is JSON: `{kind, stepId?, payload}`.
- The turn carries no `from` (`AgentMessageSource` has no host arm, and adding one is a mixed-version change). The renderer recognises the turn by `parseBrainstormEventTurn(text) !== null` and shows a compact "Brainstorm: answered step 0004" row, never the raw envelope. The phone does the same.
- Kinds:
  - `brainstorm-start`
  - `submit`
  - `comment`
  - `edit-request`
  - `edit-decision`
  - `continue`
  - `brainstorm-reminder`
  - `brainstorm-resume`
  - `brainstorm-handoff`
- A chat message the owner types is sent untouched, as today. It is not wrapped.

### Read-only gate — [SC-15](logic.md#when-things-go-wrong), Amendment 2026-11-30

CONTRACT:
```
brainstormToolDecision({ tool: 'edit' | 'write' | 'bash' | 'other', path?: string, command?: string, scratchDir: string, sessionFolder: string }): 'allow' | 'deny' | 'ask'
```

- **`edit` and `write`:** allowed only when `path` is inside `scratchDir`. Otherwise `deny`, with the reason "Brainstorm is read-only until hand-off".
- **`bash`** (`$(…)`, backticks, `sed -i`, `find … -delete|-exec`, and any redirection always give `ask`):
  - `allow` when the command's first word is `quirky` followed by `brainstorm`, `skills` or `view`, or is in the read-only set:
    - `cat`, `ls`, `find`, `grep`, `rg`, `head`, `tail`, `wc`, `sed -n`
    - `git log|show|diff|status|blame|ls-files|rev-parse`
    - `pwd`, `which`, `date`, `echo`
  - The command must also contain no `>`, `>>`, `|tee`, `;rm` or `&&` that chains a non-read-only command.
  - Anything else is `ask`, which falls through to the agent's normal approval path.
- **`other`:** `ask`.

Gate placement by agent:

- **Claude:** `canUseTool` wrapper. `deny` returns the SDK's deny result with the reason. `canUseTool` is not called in `acceptEdits`, `auto` or full-access (`claude-structured-launch-resolution.ts:79-92`), so `start` on a Claude chat whose permission mode is not `ask` first sets the chat's `permissionMode` option to `ask` and restarts it through the existing same-agent restart path (`agentSession.restartContinue`, `structured-agent-session-restart-resume.ts:65`). It records the prior mode in `session.json.priorPermissionMode` and restores it the same way at hand-off. The owner sees the mode chip change to Ask; the header chip reads "Read-only until hand-off".
  - Tool mapping: Claude `Edit`, `MultiEdit`, `Write` and `NotebookEdit` map to `edit`/`write` with their `file_path`/`notebook_path`; `Bash` maps to `bash` with `command`; everything else maps to `other`.
- **ACP (opencode):** `deny` picks `reject_once` and `allow` picks `allow_once`. The gate runs before the full-access auto-allow rule. ACP tool-call `kind` maps as follows: `edit`, `delete` and `move` map to `edit` with the first location path; `execute` maps to `bash` with the command text; anything else maps to `other`.
- **Codex:** no gate. During an active read-only brainstorm, the host compares each turn's `turn-changes` item against the session folder and scratch dir. If any file outside them changed, it appends a status row "Codex changed project files during a read-only brainstorm" with the paths.

### Stage and rail ([Screens](logic.md#screens))

`Stage = 'context' | 'gray-areas' | 'questions' | 'approaches' | 'ux-review' | 'design' | 'spec' | 'hand-off'`.

- The rail shows `ux-review` only once a `mock-review` step, a `ux-review` decision or a registered mock exists, matching the companion's rule.
- `state.stage` is the stage of the newest step, or the stage from the latest `status` call.

## Data models / schemas

### Steps — `src/shared/agent-session-brainstorm/brainstorm-steps.ts` ([Behavior and scenarios](logic.md#behavior-and-scenarios))

SCHEMA (a port of quirk `skills/writing-html-artifacts/scripts/htmlkit/steps.py`):
```
Common: { v: 1, kind, stage: Stage, title: string, intro_md?: string, changed?: { summary: string, blocks: string[] } }
Id: /^[a-z0-9-]{1,40}$/

questions:      { questions: Question[1..4] }
  Question:     { id, type: 'single'|'multi'|'text', prompt, header?, recommended?: optionId, options?: Option[2..4] (absent for text), content_html?, diagram? (mermaid source) }
  Option:       { id, label, description?, preview_html? }
approaches:     { approaches: Approach[2..3] }
  Approach:     { id, title, summary_md, recommended: boolean, pros: string[], cons: string[], sources: { title, url }[] }
mock-review:    { version: number }
design-section: { index: number, total: number, sections: { id, title, body_md?, body_html?, diagram? }[1..3] }
spec-review:    { format: 'markdown', sections: { id, title, body_md }[1..] }
edit-card:      { decision_id, from: string, to: string, invalidates: { label, step_id? }[], origin: 'rail'|'chat' }
hand-off:       { choices: { id, label, description, recommended: boolean }[2..3] }   // host fills where/process choices
done:           { message_md }
```

These rules are rejected with `{error, field}`, using the same field paths as quirk:

- unknown keys and unknown kinds
- `recommended` naming a missing option
- `preview_html` over 64 KiB, and a total step over 512 KiB
- HTML in `diagram`

The sanitization rules are:

- `intro_md`, `body_md`, `summary_md` and `message_md` render through the chat markdown renderer.
- `preview_html`, `content_html` and `body_html` render only in a sandboxed `HtmlFrame` with `interactive: false` on desktop, and in the sealed frame on the phone. They are never injected into the DOM.

### Answers — `brainstorm-events.ts` ([Answering steps](logic.md#answering-steps))

SCHEMA:
```
BrainstormAnswer =
  | { kind: 'questions', answers: Record<questionId, { selected?: string[], other?: string, text?: string, skipped?: boolean }>, comment?: string }
  | { kind: 'approaches', pick: approachId, comment?: string }
  | { kind: 'mock-review', verdict: 'looks-right'|'needs-changes'|'skip', comment?: string, visited: string[] }
  | { kind: 'design-section', verdict: 'looks-right'|'needs-changes', comment?: string }
  | { kind: 'spec-review', verdict: 'sign-off'|'changes', comment?: string }
  | { kind: 'edit-card' }   // never submitted; confirmEdit is used
  | { kind: 'hand-off', where: 'worktree'|'here', process: 'sdd'|'executing-plans'|'from-spec' }
BrainstormOwnerAction =
  | { kind: 'submit', stepId, answer } | { kind: 'draft', stepId, draft } | { kind: 'comment', blockId, text, threadId? }
  | { kind: 'change', decisionId, to?, note? } | { kind: 'confirm-edit', stepId, decision } | { kind: 'continue' }
  | { kind: 'remind' } | { kind: 'resume', agent? }
```

### Journal items — `brainstorm-journal-items.ts` ([Conceptual model](logic.md#conceptual-model))

SCHEMA:
```
AgentJournalBrainstormStepItem  = { kind: 'brainstorm-step', brainstormId, stepId, step: BrainstormStep, state: 'open'|'answered'|'superseded', answer?: BrainstormAnswer, answeredAt?: string }
  identity: { provider: 'quirky', clientMessageId: `brainstorm-step:${brainstormId}:${stepId}` }
AgentJournalBrainstormStateItem = { kind: 'brainstorm-state', brainstormId, title, slug, workspaceKind: 'git'|'folder', agentHasQuirk: boolean,
  stage: Stage, stages: Stage[], readOnly: boolean, decisions: Decision[], threads: Thread[], status?: { text, stage?, progress?, interruptible, startedAt },
  research?: 'ran'|'skipped', paused?: { reason: 'usage-limit'|'exited'|'start-failed', resetsAt?: string }, stalled?: boolean,
  mocks: { version, screens: number, states: number, gaps: number }[], specPath?: string, handedOff?: { where, worktreeId?, sessionId? }, done: boolean }
  identity: { provider: 'quirky', clientMessageId: `brainstorm-state:${brainstormId}` }
Decision = { id, stage: Stage, area, label, value, status: 'confirmed'|'assumed'|'open', note? }
Thread   = { id, blockId, stepId?, messages: { from: 'owner'|'agent', text, at }[], resolution?: 'addressed'|'not-addressed' }
blockId  = `step:${stepId}:${blockKey}` | `spec:${sectionId}` | `mock:v${n}/${screen}/${state}/${pin}/x${pct}-y${pct}`
```

Both items revise in place. Only the latest revision of `brainstorm-state` matters, and readers take the newest.

### Session folder — `brainstorm-session-store.ts` ([Conceptual model](logic.md#conceptual-model), Amendment 2026-11-30)

CONFIG:
```
<worktreePath>/.quirky/brainstorms/<slug>/
  session.json        { v: 1, brainstormId, slug, chatSessionId, agent, createdAt, idea, priorPermissionMode? }
  state.json          the current AgentJournalBrainstormStateItem body (source for resume and rebind)
  steps/NNNN-<kind>.json   step + answer + state
  drafts/NNNN.json
  mocks/vN.html, mocks/vN.screens.json
  logic.md            the spec written by `spec`
```

- `slug` is the idea lowercased, with non `[a-z0-9]` runs turned into `-`, trimmed to 40 characters. A collision appends `-2`, `-3` and so on. This answers SC-1's naming question as "from the idea alone". Record that as an amendment.
- Writes go to a temp file followed by a rename. A per-brainstorm in-process mutex serializes writes, because the single host process is the only writer. Desktop and phone writes both arrive as RPCs on the host.
- On first creation, run the same `.gitignore` step as `ensureQuirkyDirIgnored` (`src/main/issue-command-file.ts:~120`), only for git workspaces.

## DO-NOT-CHANGE fences

Back-link: [In scope and out of scope](logic.md#in-scope-and-out-of-scope).


- **`resources/native-chat-visuals/skills/quirky-chat-visuals/SKILL.md` and the visuals validation in `native-chat-visuals-skill-location.ts:42-52`.** Chat visuals ship to every native chat today. Brainstorm must not become a precondition for visuals.
- **`AGENT_SESSION_V1_CHAT_ITEMS_CAPABILITY` and `V1_CHAT_ITEM_KINDS`.** Phones that already advertise v1 would receive the new kinds unfiltered and draw nothing. Brainstorm uses its own capability and kind list.
- **`ask.*` methods and the `quirky ask` schema.** These are shared with unrelated features (logic spec, approach 2 rejected). Brainstorm reuses ask UI components, not the ask registry.
- **`src/shared/native-chat-visual-shell.ts` CSP.** It is an accepted-risk policy that other visuals depend on. The phone mock frame uses it unchanged; on the phone the shell's page policy blocks the mock's scripts anyway, and `connect-src`, `frame-src` and `form-action` stay `'none'`.
- **`codexStructuredPermissionPolicy`.** Adding a read-only sandbox value changes every Codex chat. That is out of scope; Codex gets detection only.
- **`AgentSessionConversationCommand` (`clear` | `compact`).** It is a closed union validated by RPC. `/brainstorm` is composer-handled and calls `agentSession.brainstorm.start`.

## Always / Ask / Never

- **Always:**
  - validate steps on the host
  - write session files atomically
  - route every owner action through `ownerAction` so exactly one turn is queued
  - translate every new UI string with `translate('key', 'English')` and regenerate catalogs
  - use shadcn primitives and the `main.css` tokens
  - give each new phone-callable method an allowlist entry and a gate-classification entry
- **Ask (decided in this spec; change only via a logic amendment):**
  - the turn-without-step reminder count (one automatic reminder)
  - slug naming
  - the Codex detection fallback
- **Never:**
  - inject agent HTML into the renderer DOM
  - let a phone call an agent-side method
  - give a submit a default answer on a timeout
  - write into the project from the agent during `readOnly`, except through host methods
  - add Windows or Linux branches

## Cross-cutting

Back-link: [Phone](logic.md#phone), [Key decisions and why](logic.md#key-decisions-and-why).


- **Security.** Agent-supplied HTML runs only in sandboxed frames with no network. File params are confined to the scratch dir and copied, never symlinked; reads refuse symlinks, the way `native-chat-visual-file-read.ts` does. Phone methods are workspace-permission and session-bound.
- **Mixed versions.**
  - A host without the methods: clients probe `AGENT_SESSION_BRAINSTORM_CAPABILITY` through `status.get` capabilities and hide `/brainstorm` and New brainstorm.
  - A client without the capability: the boundary downgrade swaps both kinds for `{kind: 'status', text: 'Brainstorm in progress. Update the app to answer it.'}`, following `structured-agent-session-v1-items-capability.ts:27-80`.
- **Remote hosts.** Everything runs in the process that hosts the chat, so `runtime:` hosts work unchanged. `ssh:` hosts are not served by main in this fork, so there is nothing to add.
- **Observability.** Log one line per refused step (`invalid-step`, with field) and per gate deny, at the existing native-chat log level.
- **Rollback.** Everything is additive. Removing the skill directory stops new brainstorms, and existing items fall back to unknown-kind rendering.

## Testing strategy

Back-link: [Behavior and scenarios](logic.md#behavior-and-scenarios), [Screens](logic.md#screens).


Run one file at a time locally (`QUIRKY_ALLOW_LOCAL_TESTS=1 pnpm exec vitest run --config config/vitest.config.ts <file>`). The full suite runs on the PR.

- **`src/shared/agent-session-brainstorm/brainstorm-steps.test.ts`**
  - every step kind accepts its companion example
  - each rejection rule returns the right `field`
- **`brainstorm-events.test.ts`**
  - envelope round-trip
  - a non-envelope message parses to null
- **`brainstorm-read-only-policy.test.ts`**
  - the allow, deny and ask table above, including chained and redirected commands
- **`src/main/native-chat/brainstorm/brainstorm-session-store.test.ts`**
  - slug collisions
  - atomic write
  - path confinement
  - reload of `state.json`
- **`brainstorm-host-model.test.ts`**
  - start, post, submit and one queued turn
  - `step-open` refusal
  - edit-card while a step is open
  - the reminder and stall sequence
  - pause and resume rebind
  - hand-off here and worktree, with `agent.launch` stubbed
  - a folder workspace refuses worktree
- **`src/main/runtime/rpc/methods/structured-agent-session-brainstorm.test.ts`**
  - session-caller-only enforcement
  - the capability downgrade
- **Existing guards that must pass:**
  - `runtime-rpc-mobile-method-allowlist.test.ts`
  - `public-method-coverage.test.ts`
  - the gate-classification fixture
  - `cli-command-names-parity.test.ts`
  - `verify:rpc-params-catalog`
- **Renderer** (`src/renderer/src/components/chat/brainstorm/*.test.tsx`)
  - each card renders its step and submits the right `BrainstormAnswer`
  - the panel rail hides `ux-review` until it exists
  - Change opens nothing locally; it calls `change`
  - review views post pins as `comment` with the `mock:` block id
- **Phone** (`mobile/src/session/brainstorm/*.test.ts(x)`)
  - a questions card submits through `agentSession.brainstorm.submit`
  - an older capability set shows "Open on desktop" for `mock-review`
- **Gates**
  - one `canUseTool` test for deny-edit-outside-scratch
  - one ACP `onPermission` test
- **Acceptance bar.** The Screens items in logic.md are checked against the mock by the final review.

## Non-goals

- A Codex read-only sandbox, a native SDD run view, porting SDD, changes to quirk's skill, committed specs, per-project instructions, terminal-pane agents, sharing, and brain-chat entry. These are logic-spec non-goals plus the Codex fence.
- No new subscribe method. Journal revisions carry all live updates.
- No reuse of the `quirky ask` registry or `ask.*` methods.
