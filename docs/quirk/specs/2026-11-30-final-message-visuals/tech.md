# Tech spec: final message vs interim messages in native chat

**Status:** Reviewed (tech-spec reviewer, fixes applied). **Logic spec:** [logic.md](logic.md), approved 2026-11-30. The signed-off mock is in [mock/](mock/mock.html).

All paths are relative to the repo root.

## Architecture

Three units build against one pinned contract.

1. **Shared turn layout** (new, `src/shared/native-chat-turn-layout.ts`). A pure function that takes one turn's row kinds and its lifecycle, and returns each row's place, the turn's ending, whether it may fold, and the stub's counts. It also holds the footer and stub copy. It imports nothing from Node, Electron or React, because mobile's Metro and vitest resolve `src/shared` by relative path ([logic: How data flows](logic.md#how-data-flows)).
2. **Desktop** (`src/renderer/src/components/chat/`). The projection `projectChatTurns` in `chat-turns.ts` additionally emits reasoning blocks and the turn's start time. `Turn.tsx` calls the shared layout and draws a flat list: each block sits in a stable per-block frame whose classes give it rail, card or answer treatment, then a stub (when folded) and a footer. `ChatTurnList.tsx` passes "is latest" and owns the set of opened turns.
3. **Mobile** (`mobile/src/session/`). `use-mobile-native-chat-transcript-rows.ts` swaps `nativeChatTurnFold` for the shared layout. The turn status row stops being the fold toggle and moves from heading the turn to closing it as the footer; a new stub row takes over the toggle; interim assistant prose and reasoning get the rail treatment.

Provider progress updates need no journal change. Claude is launched with `thinking-display: summarized` (`src/main/claude/claude-structured-launch-flags.ts:16`), so they arrive as `role: 'reasoning'` rows (`src/main/native-chat/agent-session-journal/journal-reasoning-row.ts:10-21`), and the layout places every reasoning row on the rail. That satisfies [SC-2](logic.md#behavior-and-scenarios). This resolves the logic spec's first Deferred Idea.

## Code references

**Shared**

- Create `src/shared/native-chat-turn-layout.ts` and `src/shared/native-chat-turn-layout.test.ts`.
- Reuse `formatNativeChatDuration` from `src/shared/native-chat-turn-status.ts`, and add the new copy keys to `NATIVE_CHAT_TURN_STATUS_COPY` in that file (see Data models).
- `src/shared/native-chat-turn-fold.ts`: leave `nativeChatTurnFoldRow` and its field derivations (`outlivesTurn`, `reportsFailure`, `explainsTurn`, `rendersProse`) as they are. Mobile keeps using them to classify a row before mapping it to a layout row kind.

**Desktop**

- `src/renderer/src/components/chat/chat-turns.ts`:
  - `ChatBlock`: add `{ type: 'reasoning'; itemId: string; text: string; streaming: boolean; durationMs?: number }`.
  - `ChatTurn`: add `startedAt: number`, from `record.startedAt ?? record.requestedAt ?? turn.at`.
  - `projectChatTurns`: a root assistant-role message is handled at about line 231. Handle `role === 'reasoning'` beside it, pushing a reasoning block when the text is non-blank or the row is still streaming. Its duration is `completedAt - observedAt` when both exist.
  - `foldMarkers` keeps merging adjacent activity blocks only.
- `src/renderer/src/components/chat/turn/Turn.tsx`: `Turn` (about line 143) and `BlockView` (line 74). Replace the inline stopped and failed lines (about lines 171-190) with the new footer. For the `interrupted` ending the footer slot renders the existing `InterruptedRow` (copy, `role="status"` and icon unchanged) instead of plain footer text.
- `src/renderer/src/components/chat/turn/Prose.tsx`: add an optional `tone?: 'answer' | 'rail'` prop (default `'answer'`) that switches its root text class between `text-chat-foreground` and `text-chat-foreground-faint`, with the 150ms color transition. Nothing else in `Prose` changes.
- `src/renderer/src/components/chat/turn/ChatTurnList.tsx`: pass `isLatest` and `expanded` to `Turn`, plus a toggle. The opened-turn set lives in component state, so a reload clears it ([logic: SC-6](logic.md#behavior-and-scenarios)).
- `src/renderer/src/components/chat/turn/Activity.tsx`: renders inside the rail. Drop its own `border-l` list indent when it's in the rail, so it doesn't draw two borders.
- New components in `src/renderer/src/components/chat/turn/`:
  - `TurnBlockFrame.tsx`: the stable per-block wrapper. It takes a `place` and applies the rail classes (left border, indent, `text-chat-foreground-faint`) or none. Every block renders inside one, always, so a place change never remounts the block. Adjacent rail frames must read as one continuous left border: the frame carries its own vertical padding rather than relying on the turn's flex gap.
  - `TurnStub.tsx`: the stub button.
  - `TurnFooter.tsx`: the footer row.
  - `ReasoningRow.tsx`: a two-line clamped italic tail while streaming, then a `Thought for Ns` disclosure.

  Name each file after what it holds; never `helpers` or `utils`.

- `src/renderer/src/components/chat/turn/chat-turn-env.ts`: add `stopTurn?: () => void` for the footer's Stop. Wire it in `src/renderer/src/components/chat/ChatView.tsx` from the controller's `cancel(turnId)`, the same call `cancelAsk` uses (about line 112). Also pass `isWorking` from the controller to `ChatTurnList`, which needs it for the no-record rule.
- Running clock: `useNow` from `src/renderer/src/hooks/use-now.ts:96`, enabled only for a turn whose ending is `running` or `waiting`. Every footer duration, running or settled, comes from `describeNativeChatTurnFooter`, so the text never changes format at settle.
- Pending plans: desktop hides plan approvals (`planApprovalIds` in `chat-turns.ts`), so a plan block counts as `pending-ask` when `plan.body.status === 'waiting'` (see `panels/plan-versions.ts:67`).
- Copy keys: add every new `translate` key to `src/renderer/src/i18n/locales/en.json` under new sub-namespaces `components.chat.turn.footer.*`, `components.chat.turn.stub.*` and `components.chat.turn.reasoning.*`, so no existing key (`components.chat.turn.interruptedAfter`, `failedAfter`, `stoppedAfter`) changes meaning. Other locales fall back to English.

**Mobile**

- `mobile/src/session/use-mobile-native-chat-transcript-rows.ts`, lines 38-52 and 111-116: build the layout per turn instead of calling `nativeChatTurnFold`.
- `mobile/src/session/use-mobile-native-chat-turn-disclosure.ts`: `resolveRow` (about lines 245-290) emits `turnStatus`, `turnStatusAbove`, `turnExpanded`, `turnKey` and `foldedAway`. Add `place: NativeChatTurnPlace` and put the status on the turn's last drawn row, below it. `useScopedOpenKeys` (defined at line 71, used at line 193) stays as the opened-turn store.
- `mobile/src/session/MobileNativeChatMessage.tsx`: status placement at about lines 206-215, interim prose at the `drawnProse` path (about line 176), and reasoning at lines 150-172 and 235-262.
- `mobile/src/session/MobileNativeChatTurnStatus.tsx`: becomes the footer. It is no longer a `Pressable` toggle; it shows `describeNativeChatTurnFooter` copy and, for endings that offer Copy, a Copy control using `expo-clipboard` (already a dependency in `mobile/package.json`). It renders below the turn's last drawn row, after the live tail line. While running it shows the clock only: Stop stays on the existing live line directly above it. This is a deliberate departure from the mock's `m-live-footer` (which drew Stop in the footer), to avoid two Stop controls on a phone.
- Create `mobile/src/session/MobileNativeChatTurnStub.tsx`: the fold toggle. A `Pressable` with `accessibilityRole="button"` and `accessibilityState={{ expanded }}`, labelled with `nativeChatTurnStubLabel`, drawn in place of the turn's first rail row when the turn is folded (`resolveRow` marks that row), toggling through the existing `useScopedOpenKeys` store.
- Mobile reasoning durations for the stub: `completedAt - timestamp` on the reasoning `NativeChatMessage` (`src/shared/native-chat-types.ts:241,266`) when both exist, otherwise omitted.
- `src/shared/native-chat-turn-grouping.ts:88-100` (`nativeChatTurnBarRows`): mobile stops using its "first row" placement. Leave the function in place unless nothing calls it any more.

## Contracts & interfaces

`nativeChatTurnLayout` ([logic: Conceptual model](logic.md#conceptual-model), [Behavior and scenarios](logic.md#behavior-and-scenarios)):

CONTRACT:

```ts
export type NativeChatTurnRowKind = 'prose' | 'reasoning' | 'work' | 'card' | 'pending-ask'
export type NativeChatTurnPlace = 'rail' | 'card' | 'answer'
export type NativeChatTurnLifecycle = 'running' | 'completed' | 'stopped' | 'failed' | 'interrupted'
export type NativeChatTurnEnding =
  | 'running'
  | 'waiting'
  | 'answer'
  | 'no-reply'
  | 'stopped'
  | 'failed'
  | 'interrupted'
export type NativeChatTurnLayout = {
  places: readonly NativeChatTurnPlace[] // same length and order as rows
  ending: NativeChatTurnEnding
  foldable: boolean
  stub: { notes: number; reasoningMs: number; toolRuns: number }
}
export function nativeChatTurnLayout(input: {
  rows: readonly { kind: NativeChatTurnRowKind; durationMs?: number }[]
  lifecycle: NativeChatTurnLifecycle
}): NativeChatTurnLayout
export function nativeChatTurnFolded(input: {
  layout: NativeChatTurnLayout
  isLatest: boolean
  expanded: boolean
}): boolean
export function nativeChatTurnStubLabel(stub: NativeChatTurnLayout['stub']): string
export function nativeChatTurnLifecycle(input: {
  record: { state: 'running' } | { state: 'settled'; verdict: AgentTurnOutcome | null } | null
  isLatest: boolean
  sessionWorking: boolean
}): NativeChatTurnLifecycle
export function formatNativeChatTurnClock(seconds: number): string
export function describeNativeChatTurnFooter(input: {
  ending: NativeChatTurnEnding
  seconds: number | null
}): { key: NativeChatTurnFooterKey; duration: string | null; tone: 'muted' | 'live' | 'failure' }
```

Preconditions: `rows` belong to one turn and are in journal order. A surface omits rows that draw nothing (for example mobile's live reasoning row, which the live line discloses) before mapping to kinds.

`nativeChatTurnLifecycle` is the single verdict mapping both surfaces use ([logic: SC-10](logic.md#behavior-and-scenarios)):

- record `running` → `running`.
- settled verdict `success` or `null` → `completed`; `failure` → `failed`; `cancellation` or `superseded` → `stopped`; `interruption` or `unconfirmed` → `interrupted`. This is the mapping desktop's `endOf` (`chat-turns.ts:79-99`) already uses; mobile adopts it, replacing `settledTurnStatusKey`'s use for the footer.
- no record: `running` when `isLatest && sessionWorking`, otherwise `completed`.

`formatNativeChatTurnClock`: under a minute `12s`; then `1m 05s`; from an hour `1h 02m 05s`. Seconds and minutes after the leading unit are zero-padded to two digits. It matches desktop's `formatElapsed` below an hour.

Postconditions. These are the rules behind SC-1 to SC-9; each line is a test row.

- Call `L` the index of the last row whose kind is `reasoning` or `work`, or `-1` if there is none. Every `reasoning` and `work` row is placed `rail`. A `prose` row at an index at or before `L` is `rail`, and one after `L` is `answer`. `card` and `pending-ask` rows are always `card`. A card after `L` does not demote the prose around it.
- `ending`:
  - `running` lifecycle: `waiting` if any row is `pending-ask`, otherwise `running`.
  - `completed` lifecycle: `answer` if any row is placed `answer`, otherwise `no-reply`.
  - `stopped`, `failed` and `interrupted` map to the ending of the same name.
- `foldable` is true only when `ending === 'answer'` and at least one row is placed `rail`.
- `nativeChatTurnFolded` is `foldable && !isLatest && !expanded`.
- `stub.notes` counts `prose` rows placed `rail`. `stub.toolRuns` counts `work` rows. `stub.reasoningMs` sums the `durationMs` of `reasoning` rows.
- `nativeChatTurnStubLabel` joins only the non-zero parts with `·`, in the order notes, thought, tool runs. Examples: `3 notes · thought 8s · 3 tool runs`, `1 note · 1 tool run`.
- `describeNativeChatTurnFooter` returns:

  | Ending        | Copy                               | Tone      |
  | ------------- | ---------------------------------- | --------- |
  | `running`     | `Working · {{value0}}`             | `live`    |
  | `waiting`     | `Waiting for you · {{value0}}`     | `live`    |
  | `answer`      | `Worked for {{value0}}`            | `muted`   |
  | `no-reply`    | `Worked for {{value0}} · no reply` | `muted`   |
  | `stopped`     | `Stopped after {{value0}}`         | `muted`   |
  | `failed`      | `Failed after {{value0}}`          | `failure` |
  | `interrupted` | `Interrupted after {{value0}}`     | `muted`   |

  `duration` comes from `formatNativeChatTurnClock`. When `seconds` is `null` (the turn has no recorded duration), `duration` is `null` and the key switches to its no-time variant: `answer` → `Done`, `no-reply` → `No reply`, `stopped` → `Stopped`, `failed` → `Turn failed`, `interrupted` → `Interrupted`. `running` and `waiting` always have a clock from the turn's start, so a surface never passes `null` for them.

Invariants:

- Pure and deterministic: the same input always gives the same output, and nothing reads a clock.
- An empty `rows` gives `places: []`, and `no-reply` for a completed turn.
- Copy is offered only for `answer`, `stopped` and `interrupted` endings, and only when a row is placed `answer`. Each surface owns the clipboard call.

**Row-kind mapping.** Each surface owns this mapping, and both map the same way.

| Journal or row content                                                                                                                                                       | Kind          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| assistant prose                                                                                                                                                              | `prose`       |
| reasoning row                                                                                                                                                                | `reasoning`   |
| a run of tool calls (desktop `activity` block; mobile work-run row)                                                                                                          | `work`        |
| ask or approval whose `resolution.state` is `pending`; on desktop also a plan block whose `body.status` is `'waiting'`                                                       | `pending-ask` |
| any other block: file change, changes, test result, visual, plan, agents roster, mode, fork, status, error, resolved ask, compaction or interruption notice, background task | `card`        |

On mobile, a row whose `nativeChatTurnFoldRow` reports `outlivesTurn`, `explainsTurn` or `reportsFailure` is a `card`.

**Desktop `Turn` drawing order.** A flat list in projection order, every block inside a `TurnBlockFrame`:

- A maximal run of consecutive `rail`-placed blocks is a rail segment; it has no container element of its own.
- When the turn is folded, the stub draws immediately before the first rail block, and every rail block is hidden (not unmounted from the tree's key structure in a way that would remount the others).
- The footer follows the last block, always.

Stub: a `<button>` with `aria-expanded` and the inset focus ring from STYLEGUIDE "Chat text colour, hover and focus". Opening it shows every segment in place.

**Demotion motion.** A block whose place changes from `answer` to `rail` keeps its React key (`blockKey` in `Turn.tsx`). It transitions color and indent over 150ms, with `motion-reduce:transition-none`. Rail membership is classes on the block's `TurnBlockFrame` plus `Prose`'s `tone`, never a different parent element, so demotion doesn't remount the block or reset streaming markdown.

## Data models / schemas

SCHEMA: copy keys added to `NATIVE_CHAT_TURN_STATUS_COPY` in `src/shared/native-chat-turn-status.ts`. Mobile uses them directly; desktop uses them as `translate` fallbacks under `components.chat.turn.*`.

```ts
footerWorking: 'Working · {{value0}}'
footerDone: 'Done' / footerNoReplyNoTime: 'No reply' / footerStoppedNoTime: 'Stopped'
footerFailedNoTime: 'Turn failed' / footerInterruptedNoTime: 'Interrupted'
footerWaiting: 'Waiting for you · {{value0}}'
footerWorked: 'Worked for {{value0}}'
footerNoReply: 'Worked for {{value0}} · no reply'
footerStopped: 'Stopped after {{value0}}'
footerFailed: 'Failed after {{value0}}'
footerInterrupted: 'Interrupted after {{value0}}'
stubNotes: '{{count}} notes' / stubNote: '1 note'
stubThought: 'thought {{value0}}'
stubToolRuns: '{{count}} tool runs' / stubToolRun: '1 tool run'
copyAnswer: 'Copy' / copiedAnswer: 'Copied'
stop: 'Stop'
```

`NativeChatTurnFooterKey` is the union of the twelve `footer*` keys. Desktop maps each to `components.chat.turn.footer.<name>`; the reasoning label is `components.chat.turn.reasoning.thoughtFor` (`Thought for {{duration}}`). Existing keys stay unchanged, because other code reads them.

## DO-NOT-CHANGE fences

- **The journal schema and journal producers:** `src/shared/agent-session-journal-types.ts` and `src/main/**`. The logic spec rules out any journal or protocol change, and mixed client and server versions depend on that.
- **Existing exports of `src/shared/native-chat-turn-fold.ts`:** `nativeChatTurnFoldRow`, `NativeChatTurnFoldRow`, `nativeChatTurnAnswerRows`, `nativeChatTurnFold`. `src/renderer/src/components/native-chat/native-chat-transcript-slots.ts` and its tests import them. Add new behavior in the new module.
- **`ChatMarkdown` and `Prose`'s markdown output.** The answer renders exactly as prose does today ([logic: Key decisions](logic.md#key-decisions-and-why)). The only permitted `Prose` change is the `tone` prop above.
- **`AskRow.tsx` and the cards under `components/chat/cards/`.** Cards render unchanged. Only their placement relative to the rail and stub changes.
- **`mobile/rpc-foundation/goldens/`.** No wire shape changes, so no golden should change. If one does, the task went outside its scope.

## Always / Ask / Never

- **Always:**
  - Use STYLEGUIDE chat tokens: rail prose `text-chat-foreground-faint` at `text-sm`, answer `text-chat-foreground`, failure `text-destructive`, live `text-chat-warning`.
  - Use spacing-scale utilities.
  - Respect reduced motion.
  - Name every rendered fallback string through `translate` on desktop.
- **Always:** keep `src/shared/native-chat-turn-layout.ts` free of Node, Electron, React and DOM imports.
- **Ask, via NEEDS_CONTEXT:** any change that would need a new journal field or a new RPC.
- **Never:**
  - New color tokens, arbitrary font sizes (`text-[13px]`), or opacity-softened text.
  - `as` casts other than `as const`.
  - Platform branches.

## Cross-cutting

- **Remote and mixed versions:** render-only, so nothing to migrate and nothing to roll back beyond a revert.
- **Accessibility:** the stub is a `button` with `aria-expanded`. Rail blocks have no container, so there is no grouping label; the footer is plain text, so the log's live region announces it as new text.
- **Mobile parity:** the layout function is the single source of truth. A behavior difference between surfaces is a defect.

## Testing strategy

Local vitest is blocked by `.claude/hooks/require-sandboxed-tests.mjs`. Tasks write the tests, and PR CI runs them. Local acceptance is typecheck plus the changed-code quality check.

- `src/shared/native-chat-turn-layout.test.ts` is table-driven, with one case per postcondition line above:
  - SC-1 demotion
  - SC-4 completed answer
  - SC-7 no reply
  - SC-8 stopped, failed and interrupted
  - SC-9 waiting
  - a card between tool runs
  - consecutive trailing prose
  - empty rows
  - foldable false without a rail
  - stub label pluralization
  - the footer table
  - `nativeChatTurnLifecycle`: every verdict, plus the no-record rule for latest-and-working, latest-and-idle, and older turns
  - `formatNativeChatTurnClock`: `12s`, `1m 05s`, `1h 02m 05s`, and the `null`-seconds footer variants
- `src/renderer/src/components/chat/chat-turns.test.ts`: reasoning rows project to `reasoning` blocks, with their duration and `startedAt`.
- Mobile: update `use-mobile-native-chat-transcript-rows.test.tsx` and the `use-mobile-native-chat-turn-disclosure*.test.tsx` cases whose expectations encode fold-every-settled-turn or a status row heading the turn. The new expectations are: the latest turn is not folded, the status is on the last drawn row, and no-reply, stopped and failed turns are not folded. Don't add low-value tests (`docs/reference/test-antipatterns.md`).

## Non-goals

- Reworking the mobile live tail line. It stays as it is (including its Stop), and the footer renders after it.
- Consolidating `nativeChatTurnFold` callers or deleting `native-chat-transcript-slots.ts`.
- Fixing ledger bug-37 (the chat token lint scope). The desktop task follows the token rules by hand.
- Linting or styling of any surface beyond native chat turns.
