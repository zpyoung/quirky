# Native chat message redesign technical spec

Draft for the engineers implementing and reviewing desktop, mobile and host changes. Use this plan to decide which layer owns each change and what must pass before each slice lands. The [logic spec](logic.md#behavior-and-scenarios) owns SC-1 through SC-21. The [v3 mock](mock/mock.html) and [screen inventory](mock/screens.md) own the visual states.

## Share the transcript decisions before changing either client

Keep the existing readers. Desktop builds `ChatTurn[]` directly from journal items in [chat-turns.ts](../../../../src/renderer/src/components/chat/chat-turns.ts). Phone groups projected `NativeChatMessage` rows in [use-mobile-native-chat-transcript-rows.ts](../../../../mobile/src/session/use-mobile-native-chat-transcript-rows.ts). Sharing the current phone rows as-is would lose desktop cards. Sharing the desktop blocks as-is would lose the phone's page boundaries and reading position.

Extend [native-chat-work-run.ts](../../../../src/shared/native-chat-work-run.ts) in `src/shared` with a pure planner. Each client supplies ordered entries with stable source references. The planner returns rows and step keys so native views can retrieve their own content without copying tool output. Keep React, DOM nodes, native views and network reads out of the planner.

1. Preserve host turn attribution, producer scope and journal order. Desktop expands each activity into individual calls after revision deduplication. On phone, retain the source item IDs, positions and timing through projection, before `foldToolMessages` can combine prose and calls. Split mixed rows into their original ordered parts. Keep existing tool pairing and suppression of duplicate subagent summaries. Carry skill and prompt items through even when the message projection would discard them.
2. Classify entries as bubbles, steps, cards, notices or invisible items. Emit one bubble per prose block, including adjacent blocks. Preserve genuine block boundaries when extracting text, joining streaming revisions of the same block in place. A visible non-step, a turn change or a producer change closes a run. Invisible entries contribute nothing. Replace the current minimum of two members and one call with any nonempty sequence of thoughts, calls, skill uses or answered approvals.
3. Return ordered rows with their source keys, run summaries, visible step keys and disclosure state. Compute stamp and unread anchors on the resulting order. Use one shared formatter with translation callbacks, plural rules and supplied local time zone. Keep the current turn lifecycle, provider attribution, actions and footer. Remove whole-turn hiding via `TurnStub` and the phone turn fold for this transcript, since either can hide prose or a failure.

Key a step by session, journal epoch, turn, producer, item ID and stable part ordinal where needed. Fall back to the existing message and tool identities on legacy rows. Key a run by its first step. When prepending a page or resolving a prompt joins runs, transfer manual state by overlapping member keys, with the most recent action winning. Keep the reader's visible member and pixel offset stable. Recompute affected turns on revision or pagination. Tick only visible live clocks.

Retire the desktop `native-chat-transcript-work-runs.ts` and `native-chat-row-height-estimate.ts` path with its unused slot consumers once the applicable pairing and anchoring cases move to shared tests. Check imports from subagent sections before deleting any exports. The live desktop list renders turns directly. Keep the phone's measured heights and update `mobile-native-chat-page-heights.ts` for the new rows.

## Slice 1 gives each message a bubble and each pause a time

Build on `ChatView → ChatTurnList → Turn` and `MobileNativeChatMessage`. Keep the accessible turn label and turn key when removing the visible numbered separator. In `UserMessage`, `Prose` and `TurnBlockFrame`, use content width capped at the column. Keep attachments, selection, copy, reply, rewind and fork actions reachable. Let parsed code blocks, tables, diffs and visuals request full column width, with horizontal overflow confined to the content. Preserve specialized consult, debate, review and changes cards. Render switch, restart and compaction notices centered. Keep `ErrorRow` distinct.

Add `ChatTimeStamp` and `MobileChatTimeStamp`. Compare consecutive known turn starts in display order. Include the date on the first turn and local calendar changes. Otherwise show only the time when the gap is at least 30 minutes. Skip missing times. At a page boundary, recompute the first visible stamp when the previous turn loads. Never sort by clock.

### Connect the live chat to appearance settings

`ChatView` uses `data-chat-view` and `--chat-content-max-width`, but it doesn't apply the resolved appearance settings. Bind `resolveNativeChatAppearanceSettings` at the live root and apply the existing `.native-chat-appearance` scope in [main.css](../../../../src/renderer/src/assets/main.css). Map text size, code size, contrast and width to the chat variables consumed by transcript and composer. Respect terminal matching and propagate the same scope into portals. Verify computed styles change with each control.

Follow the [style guide](../../../STYLEGUIDE.md) for spacing, typography, focus and contrast. Use the existing teal accent tint for the owner, a neutral surface for agent prose, chat foreground tiers for text and chat code surfaces for output. Map the same roles to native theme values. Keep notices readable in both schemes and give disclosures accessible names and expanded state.

## Slice 2 replaces tool groups with work runs

Rebuild `Activity` and `MobileNativeChatToolRun` around the shared plan. Reuse reasoning and skill rows, existing command previews, bounded output and item-detail loading. Draw one hook and a disclosure for each run, then one rail in source order. Keep the button separate from step actions.

### Record observed tool intervals once on the execution host

Extend `NativeChatToolMetadata` and both tool arms in `agent-session-journal-schemas.ts` with optional `timing?: { startedAt: number, completedAt?: number }` in epoch milliseconds. Keep existing `durationMs` and `exitCode`. Stamp the first live running event and the first matching terminal event at host receipt. Preserve the start across revisions and carry the completed interval through replay, bounded snapshots, item detail and mobile projection. Use the journal item identity scoped to its producer, since call IDs may repeat.

Feed that path from Claude's `claude-structured-item-translation.ts`, Codex's `codex-structured-item-translation.ts`, pi's `rpc-messages.ts` and ACP's `acp-tool-timeline.ts`. Preserve Codex's measured duration from `toolExecutionMetadata`. Prefer a valid provider duration, then a complete nonnegative host interval. Reuse `formatToolDuration` with a fractional-seconds formatter for short calls. For thoughts use `observedAt` and message `completedAt`. History imports, crash recovery and terminal-only events supply no invented endpoints. Older clients can ignore timing. No journal rewrite is required.

Measure a run from the earliest start to the latest end, so parallel calls count wall time once. For older journals use the first member's observation and the recorded boundary that closes the run, either the next visible separator's observation or the turn's observed completion. This measures the span to the boundary, including any intervening silence. [journal-item-fold.ts](../../../../src/main/native-chat/agent-session-journal/journal-item-fold.ts) preserves the first observation on revisions, so the last call's observation cannot prove when it finished. Use only comparable clocks. For a partial interval, use the same boundary rule for the whole run so an untimed trailing call cannot disappear from its duration. If a boundary is missing, reversed or unverified, show counts alone even in SC-8. Never allocate a turn duration among runs.

### Choose what opens from the current state

Store manual open and closed overrides in the open chat on each client, above individual rows so unmounting a row preserves them. Clear them on chat close or session replacement. Apply these rules together.

- A live turn keeps its runs live until settlement. Show a spinner, elapsed time from a known start and completed counts. By default show only the latest active step and any failures. A running thought shows its last two lines. Never repeat a finished step as current. Use a host clock reference for remote elapsed time or omit elapsed when unavailable.
- On settlement, immediately apply Compact or Detailed to untouched runs. Compact folds successes. Detailed lists every step with successful outputs closed. Manual toggles override the default through settlement and preference changes.
- Always expose failed steps and their output, even on manual collapse. Use `agentJournalToolCallLifecycle`, explicit result errors and nonzero exit codes. Preserve interrupted and unverifiable labels. Show an exit code only when supplied. “Show N more steps” counts only omitted members and restores chronological order.
- Derive counts and distinct category dots from the same steps. Replace the fuzzy classifier in `activity-summary.ts` with [the shared tool map](../../../../src/shared/fork-native-chat-coloring/native-chat-tool-category.ts). Map read, write, exec, search and net to their matching `--tool-*` tokens and glyphs. Unknown calls count as other tools and stay neutral without a glyph. Count commands by call, distinct edited files by known path and edits without paths as operations. Count thoughts, skills and permission decisions separately. Keep permission decisions separate from command outcomes.

### Store Work detail on the host that serves the chat

Add optional `workDetail?: 'compact' | 'detailed'` to `NativeChatAppearanceSettings`. Normalize absent or invalid values to Compact, omit the default on write and preserve unknown sibling keys. Add the control to `AppearanceChatSection` through `writeNativeChatAppearance`. Keep disclosure overrides out of settings.

Expose the field through the host's `settings.get` client projection and permitted `settings.update` patch schema. Update mobile's validated settings reader and RPC fixtures. Read on connection, chat open and reconnect, keyed by runtime. Route a remote desktop change to the paired host and merge only the changed preference. Respect settings-write permission. An older host without this field gets local defaults or the client's saved choice. Never send an unsupported patch or claim cross-device sync before the host confirms it.

## Slice 3 anchors tasks and answers where they started

Emit one task card per owning turn at its first spawn. Extend `AgentsCard`, `SubagentRow` and the mobile subagent group with background task rows. Join updates by stable agent or task ID, using explicit spawn linkage to suppress duplicate tool representations. Preserve the original anchor when later tasks join. Keep terminal results from the journal after the live roster clears. Show “merged” only when the task source confirms a merge.

Derive `BackgroundTasksStrip` and its phone equivalent from the same roster across turns. Count a waiting task once in the running total and once in the needs-you subset. Selecting a task opens its existing detail or pending prompt. Remove the strip when the active count reaches zero.

Render pending questions and approvals only in `ChatQuestionBand` and the mobile prompt surface above the composer. Preserve queue order, plan-specific approval handling and the existing host compare-and-set. Keep pending controls until the host accepts a resolution. On a competing answer, render the winning revision. On failure keep retry available.

Use the original prompt ID and producer to place the receipt. An approval becomes an allowed or denied step in its own scope, including a subagent's work. An answered question ends a run. Reuse `AskRow` and `nativeChatReceiptAnswers` with structured answers first and packed answers for older hosts. Show numbered options, all selected checks and free text. Cancelled prompts retain their cancellation state. Never infer denial from cancellation.

## Slice 4 makes hidden work searchable and tracks the last reply read

### Search the loaded transcript independently of disclosure

Extend `use-chat-find-matches.ts` on desktop. Its visible DOM search skips hidden elements. Keep DOM ranges for ordinary content and exclude step containers from that pass. Build one ordered list of matches from those ranges and each step's displayed text model, including collapsed commands, thoughts, skills, decisions and available output. Use identical text normalization for indexing and highlighting. Cache by step and revision. Count a step once whether open or closed.

Identify the active hit by source key, field and occurrence. Temporarily expand its run and step, wait for layout, resolve the range across highlighted spans, then scroll and highlight with the existing find geometry. Restore prior disclosure on navigation or close unless the reader toggled it. Preserve the active hit on stream updates when possible. Search loaded content only. Keep truncation and explicit detail loading visible, and refresh matches when detail arrives. Phone has no find UI.

### Persist visible replies separately from notification acknowledgements

SC-16 needs a durable host read position. [agentSession.acknowledgeAttention](../../../../src/main/runtime/rpc/methods/structured-agent-session-turn-completion-stream.ts) passes an observed cursor to [retireStructuredAttention](../../../../src/main/runtime/runtime-mobile-notification-controller.ts), which retires deliveries. The completion stream has no replay. Neither answers which reply was visible in a resting chat. A subscription cursor can cover four replies while the owner has read two.

Add capability-gated `agentSession.readPosition` and `agentSession.markRead` methods on the owning runtime, available for stored sessions without launching an agent. Reuse session read authorization, local IPC and remote RPC routing, preload types and mobile validation. Store one durable position per owner and session in host session metadata outside the journal. Both methods take a session ID. The read returns a nullable position. The write also takes the candidate position, shaped as `{ epoch, itemId, position: AgentJournalPosition }`. Use `agentJournalItemPosition` and `compareAgentJournalPositions` to preserve order within batches. Treat multiple prose blocks in one item as one reply and observe the last block. Validate against the session's root assistant replies. Atomically advance by journal order within an epoch, ignore stale retries and invalidate on epoch replacement or session deletion. Return the accepted position. Keep notification acknowledgement unchanged.

1. On open, read the saved position before enabling writes. Anchor `ChatUnreadDivider` and `MobileChatUnreadDivider` immediately before the first later assistant reply, after any stamp. Keep that anchor for the visit. Draw the wave decoratively with an accessible “New” label using the unread token.
2. If the boundary predates the loaded window, have the host include the first later reply ID in the read response. Place the line when that reply loads, preserving scroll position. Never label a page edge as the first unread reply without evidence. With no saved position, establish a baseline from observed replies without marking imported history new. Older hosts omit the divider.
3. Advance only through contiguous settled replies the foreground reader has viewed. Observe the reply end in the unobscured viewport, including the end of a tall bubble. Ignore hidden tabs, backgrounded phones and programmatic jumps over gaps. Coalesce updates and flush on departure. Retry on reconnect only for the same session and epoch. Reopening reads the host position again.

### Recognize chips in parsed prose

Generalize [remark-path-candidates.ts](../../../../src/renderer/src/components/chat/markdown/remark-path-candidates.ts) into a shared text scanner called from the desktop Markdown tree and phone's `MobileMarkdown` inline renderer. Return nonoverlapping spans with original text and typed targets. Skip links, definitions, URLs, email addresses, math, fenced code and ordinary inline code. Keep the existing whole-inline-path exception for SC-17, extending it to verified filenames such as `logic.md`. Preserve line and column suffixes. Leave copied text and Markdown sanitization intact.

Resolve project issue keys through Quirky issues, explicit PR numbers through the repo PR view, unique 7–40 character hex revisions through commit diff and verified workspace paths through the editor. Use existing target openers on each client and the owning host for remote lookups. Batch distinct candidates per message and ignore stale responses after a workspace switch. Keep unresolved, ambiguous or inaccessible targets as text. In folder workspaces allow supported issue and file actions and omit repository-only actions. Never construct shell commands from prose.

[ASK: Should bare #770 open a PR?] Pending the owner's answer, require an explicit PR prefix because the number could refer to a GitHub issue.

### Keep quotes and full-size content tied to the original message

Use `readNativeChatReply` and the existing reply payload on both clients. Clamp the saved excerpt above the owner's bubble to three lines even when the source has paged out. Preserve the current send path.

Give each wide block a labelled expand button. Reuse its renderer and source in a shadcn `Dialog` or native modal, preserving visual isolation, copy actions and independent scrolling. Escape or native back dismisses and returns focus to the trigger. Keep inline content mounted without starting a second interactive visual session.

## Verify each slice against the same recorded session

Run checks in CI. Use one sanitized QRK-53-style journal with deterministic clocks, parallel calls, a failed step, a pending prompt and enough turns to page. Compare ordered keys and summaries from both adapters before comparing screenshots. Each slice needs the following evidence.

1. SC-1–3 and SC-19. Check adjacent prose, mixed content, exactly 30 minutes, midnight, missing timestamps, page prepends and appearance changes. Check narrow phone width and both desktop themes.
2. SC-4–11 and SC-20–21. Replay running, revised, terminal and recovered calls from all four engines. Include an old journal, old client decoding, overlapping calls, manual collapse with multiple failures, a live thought settling and settings round trips across devices.
3. SC-12–14. Resolve a subagent permission from another client, race two answers, cancel one prompt and finish the last task. Check final card persistence after reopening and absence of duplicate receipts.
4. SC-15–18 and SC-2. Find a folded-only hit, cycle and close without changing counts. Read two of four replies on phone, restart the host at rest, verify the desktop line above reply three, then read through and reopen. Cover stale writes, equal-sequence replies, epoch reset, remote and folder targets, quoted sends, copy and focus restoration.

Update affected selectors in `tests/e2e`, including reply, compaction, subagent and phone attention coverage. Extend mobile reading-place and transcript-row tests. Dispatch `e2e.yml` on the branch for the affected specs and capture hidden-renderer CDP screenshots. Require native mobile CI captures for finished and live phone states as well. Compare the long session against every [screen state](mock/screens.md), including desktop Find and appearance settings. Keep app launches and UI tests off the development Mac.
