# Native chat picker redesign: tech spec

**Status:** Reviewed, authored at SDD preflight (gate: crosses the desktop / mobile / shared boundary and touches well over 3 files).
**Logic spec:** [logic.md](logic.md). The signed-off mock is [mock/mock.html](mock/mock.html); it is the visual target wherever this document and the logic spec are silent. Rebuild it in the project's stack, never lift mock code.

## Architecture

Three units, one shared and two platform renderers ([Conceptual model](logic.md#conceptual-model)):

1. **Picker rules** (new, pure, `src/shared/native-chat-picker-rules.ts`). Takes the session option snapshot (`SessionOptionDescriptor[]`, `src/shared/native-chat-session-options.ts`) and returns what the pickers show: the top model list and More group, effort presentation and short labels, the ordered mode rows, the Shift+Tab cycle, chip labels, per-control captions, effort carry-over, and command-argument matching. No React, no renderer or Node imports, so mobile can import it by relative path (`mobile/metro.config.js` already watches `src/shared`).
2. **Desktop renderer** (`src/renderer/src/components/chat/composer/`). The single `SettingsChip` becomes a **model chip** (model popover) and a **mode chip** (mode popover), both inside `Composer.tsx`'s toolbar (`data-composer-toolbar`). Uses shadcn `Popover`, `Button`, `ToggleGroup` (`variant="segmented"`), `Switch`, `Tooltip`, `Collapsible` from `src/renderer/src/components/ui/`.
3. **Mobile renderer** (`mobile/src/session/`). The single `ModelPill` becomes a **model pill** (model drawer) and a **mode pill** (mode drawer), both in `BottomDrawer`.

Settings writes keep going through the existing surfaces. No host, RPC, or saved-settings change ([Data flow](logic.md#data-flow)).

## Code references

Desktop (all under `src/renderer/src/components/chat/composer/` unless stated):

- `SettingsChip.tsx` — today's chip; `SettingsSection = 'model' | 'effort' | 'permissionMode'` (`:19`), section focus effect (`:50-58`), plan switch (`:85-103`), `OptionGroup` (`:117`). Replace with `ModelChip.tsx` and `ModeChip.tsx` (delete `SettingsChip.tsx` and move its test).
- `settings-options.ts` — `PLAN_MODE_VALUE = 'plan'` (`:9`), `settingDescriptors` (filters `action` descriptors out, `:14-27`), `visibleChoices` (hides plan, `:29`), `planModeActive`, `modeAfterPlan`, `settingsSummary`, `disabledReasonText`. Logic moves into the shared rules module; keep only what is still renderer-specific.
- `Composer.tsx` — `togglePlan` (`:156-179`), `cycleMode` (`:181-199`, skips `full-access` and `plan`), `openSettings` (`:251-254`), local command availability (`:256-268`), `choose` (`:293-313`), toolbar render (`:452-466`), `submit` (`:207`, Enter sends the text as a message), `onCycleMode` wiring (`:431`).
- `composer-commands.ts:48-75` — `LocalCommandName = 'model' | 'effort' | 'mode' | 'plan' | 'stop'`.
- `SuggestionList.tsx:54-72` — `slashSuggestions` for local commands.
- `composer-types.ts:37-40` — `ComposerSettings { surface: SessionOptionsSurface; setOption(id, value): Promise<boolean> }`; `planModeAvailable` prop (`:85`).
- `src/renderer/src/components/chat/session/ChatSessionComposer.tsx:102` — `planModeAvailable` comes from `useHostStructuredAgent(...).capabilities.planMode`; `settings` built from `controller.optionSurface` / `controller.setStructuredOption` (`~:110`).
- `src/renderer/src/components/native-chat/use-structured-agent-session-options.ts` — `setStructuredOption` (`:236-273`), `sendStructuredOption` (`:131-216`, commits the answer then re-reads options), `invokeAction` stub (`:291`).

Mobile (all under `mobile/src/session/`):

- `MobileNativeChatSessionOptionPickers.tsx` — one `ModelPill` (`:162`), `BottomDrawer` (`:178`), drawer pages keyed by descriptor id (`:114`), home page model rows / effort segments / `OptionRows` (`:211-230`), lock rules (`busy`, `locked`, `:117-119`; permission uses only `busy`).
- `MobileNativeChatSessionOptionRows.tsx` — `ModelPill` (`:20-63`), `SessionOptionCaption`, `DescriptorRows`, marker captions (`:133`).
- `MobileNativeChatSessionOptionSegments.tsx` — `showsSessionOptionAsSegments` (`:15-23`, `MAX_SEGMENTS = 5`).
- `mobile-native-chat-session-option-labels.ts` — pill labels and `mobileSessionOptionDisabledReason`.
- `MobileNativeChatComposer.tsx:107-116, :254` — owns picker presentation state and mounts the pickers.
- `use-mobile-native-chat-session-options.ts` — terminal-backed `setOption` (`:183-257`); on a model change it deletes `record.valuesByModel[value]` (`:246-250`).
- `use-mobile-structured-agent-options.ts` — structured `setOption` via `agentSession.setOption` (`~:230`).

Shared:

- `src/shared/native-chat-session-options.ts` — `SessionOptionDescriptor`, `sessionOptionDispatchUnconfirmed`, `sessionOptionValueMarker`, `isDefaultServiceTier`.
- `src/shared/agent-chat-permission-mode.ts` — `AGENT_CHAT_PERMISSION_MODES`, `AGENT_CHAT_PERMISSION_MODE_ICON_NAMES`, `AGENT_CHAT_PERMISSION_MODE_OPTION_ID = 'permissionMode'`.
- `src/shared/structured-agent-session-composer.ts:162-224` — `dispatchStructuredAgentSessionComposerCommand`, which already matches a `/model` or `/effort` argument against choice value or label. Its choice lookup must call the new shared matcher so there is one matcher.

## Contracts & interfaces

All in `src/shared/native-chat-picker-rules.ts`. Every function is pure and total over any snapshot (missing descriptors return empty or null, never throw).

CONTRACT:

```
pickerModelList(snapshot): { top: SessionOptionSelectChoice[]; more: SessionOptionSelectChoice[]; current: string | null }
effortPresentation(descriptor): 'segmented' | 'rows'
effortShortLabel(choice): string
carryEffort(prior: { value: string; label: string } | null, snapshot): EffortCarry
pickerModeRows(snapshot, planModeAvailable: boolean): PickerModeRow[]
nextCycledMode(snapshot, planModeAvailable: boolean): string | null
modelChipLabel(snapshot): string | null
modeChipLabel(snapshot): { label: string; iconName: string; warning: boolean } | null
settingCaption(descriptor): string | null
matchPickerCommandArgument(snapshot, command: 'model' | 'effort' | 'mode', argument: string, planModeAvailable: boolean): { value: string } | { error: string }
disabledReasonText(reason)   // moved from settings-options.ts unchanged
```

- **`pickerModelList`** ([SC-1](logic.md#model-list)–SC-4). Reads the `model` select. A model's family key is its label up to the first digit, trimmed and lowercased; a label with no digit is its own family. `top` holds the first choice of each family in the agent's order, then the current model appended if it is not already there. `more` holds the rest in the agent's order. When the model select has 6 or fewer choices, `top` is all of them and `more` is empty. `current` is the selected value.
- **`effortPresentation`** (SC-6). `'segmented'` when the descriptor is a select with 2–5 choices and no `action`; otherwise `'rows'`. Mirrors mobile's `showsSessionOptionAsSegments`, which should call it.
- **`effortShortLabel`** (SC-6). By value: `minimal`→`Min`, `low`→`Low`, `medium`→`Med`, `high`→`High`, `xhigh`→`XHigh`, `max`→`Max`; any other value keeps its label.
- **`carryEffort`** (SC-7–SC-10). Called once the snapshot reports the newly picked model.
  - The effort ladder is `minimal < low < medium < high < xhigh < max`. A prior value that is not on the ladder and not offered by the new model resolves to the lowest offered level.
  - `target`: the prior value if the new effort select offers it; otherwise the highest offered level not above the prior; otherwise the lowest offered level.
  - Returns `{ write: string | null; notice: string | null }`. `write` is `target` when it differs from the reported current effort, else null. `notice` is `Effort is <target label> for <model label>` when `target` differs from the prior value, else null.
  - `prior` null, or no effort select under the new model: `{ write: null, notice: null }`.
- **`pickerModeRows`** (SC-13, SC-14). Reads the `permissionMode` select and returns its choices in the order `plan, ask, accept-edits, auto, full-access`, then any other choice in agent order. `plan` is included only when `planModeAvailable` and the select offers it. Each row is `{ value, label, description?, iconName, warning, checked }`; `warning` is true only for `full-access` (unknown values get `false`). The plan value constant `PICKER_PLAN_MODE_VALUE = 'plan'` lives in the rules module (moved from `settings-options.ts:9`), because `AgentChatPermissionMode` has no plan and is fenced. Icon lookup is by value: the shared permission icon names, then `plan`→`ClipboardList`, then `Hand` for unknown values.
- **`nextCycledMode`** (SC-16). The row after the current one in `pickerModeRows` order, skipping `full-access`, wrapping around. If the current mode is not in the cycle (including `full-access`), the result is the first cycle entry. Null when the mode select is missing or not settable, or the cycle has fewer than two entries.
- **`modelChipLabel`**. `<model label> · <effortShortLabel>`; just the model label without an effort; just the effort label without a model; `Settings` when there is neither but the model popover still has extras or command rows; null only when the model popover would be empty. Extras never appear in the label (SC-11).
- **`modeChipLabel`**. The checked mode row's label and icon, `warning` for `full-access` (SC-15). Null when `pickerModeRows` is empty.
- **`settingCaption`** (SC-17, SC-18). For a descriptor that is not settable: `disabledReasonText(disabledReason)`. Otherwise `Sent, not confirmed` when `sessionOptionDispatchUnconfirmed`, `Not reported` when `sessionOptionValueMarker` is `unreported`, else null.
- **`matchPickerCommandArgument`** (SC-21). Case-insensitive. Exact value or label match first, then (for `model` only) an argument equal to a family key picks that family's choice in `pickerModelList(...).top`. For `mode`, `plan` matches only when `planModeAvailable`. A miss returns `{ error }` with the copy `No <effort|model|mode> called '<argument>'` plus ` for <model label>` when command is `effort`.

- **`dispatchStructuredAgentSessionComposerCommand`** uses only the matcher's `{ value }` result, passes `planModeAvailable: false`, and keeps its own error strings and `accepted` semantics, so its existing tests keep passing. Family matching therefore also applies to its `/model` lookup.

Platform obligations ([Behavior & scenarios](logic.md#behavior--scenarios)):

- **Carry-over flow** (both platforms, both lanes). Before writing a new model, remember the current effort `{value, label}`. On the first snapshot whose `model.currentValue` equals the picked value, call `carryEffort`; write `write` if non-null; show `notice` under the effort control. After the effort write settles, on every later snapshot until the picker closes or the user picks an effort, compare the reported effort `r` with `prior.value`: the notice is `Effort is <label of r> for <model label>` when they differ, else none (SC-10). The notice clears on the next effort pick or when the picker closes (SC-9). The effort write goes through the normal `setOption`, so it is remembered for that model by the existing `apply-picks` path. On mobile's terminal lane, the effort write happens after the model write instead of relying on the cleared `valuesByModel[value]`.
- **Commands** (desktop, SC-20–SC-21). `Composer.tsx` owns `{ open chip: 'model' | 'mode' | null, focused control: 'model' | 'effort' | 'mode' | null, notice: string | null }` and passes it to both chips (replacing `SettingsSection`). Picking a bare `/model`, `/effort` or `/mode` suggestion in `choose` (`:293`) opens the matching chip focused on that control. Add the argument intercept at the top of `submit` (`:207`), before the draft is sent: `/model <arg>`, `/effort <arg>` or `/mode <arg>` in a chat with settings is resolved through `matchPickerCommandArgument` and never sent as a message. A match writes the value (a model write runs the carry-over flow); a miss opens the matching chip with the error as its notice. Remove `'plan'` from `LocalCommandName` and `localCommands()` in `composer-commands.ts`, and delete `togglePlan` and the `/plan` branch in `choose` (Plan is a mode).
- **Shift+Tab** (desktop) reaches the composer through `onCycleMode` (`Composer.tsx:431`). Rewrite `cycleMode` (`:181`) to call `nextCycledMode`; keep its `Permission modes are not available right now.` notice when it returns null. Mobile has no Shift+Tab.
- **Extras** (SC-11). Descriptors other than `model`, `effort` and `permissionMode`, without `action`, render under effort: booleans as `Switch`, selects as rows. They never affect `modelChipLabel`.
- **Desktop presentation** (SC-3, SC-5, SC-17, SC-19, SC-22). More models uses `Collapsible` with the row label `More models (n)` / `Fewer models`. Model, mode and effort descriptions use `Tooltip`. A locked control is dimmed with `settingCaption` under it, in both popovers. On a narrow toolbar the mode chip goes icon-only first (container query or `ResizeObserver` on `data-composer-toolbar`), then the model label truncates; full names stay in the chip's tooltip and `aria-label`. Escape closes a popover and returns focus to its chip.
- **Mobile captions.** Mobile keeps its row-level `Default` marker; every other caption comes from `settingCaption`.
- **Command rows** (SC-12). Descriptors with an `action` render as rows at the end of the model picker. Desktop calls `surface.invokeAction(id)`; mobile keeps its existing `onAgentPicker` behavior.
- **Locking.** Keep each platform's current rules (mobile: model and effort lock while working; mode locks only while a pick is pending).

## Data models / schemas

SCHEMA: (`src/shared/native-chat-picker-rules.ts`)

```
type PickerModeRow = { value: string; label: string; description?: string; iconName: string; warning: boolean; checked: boolean }
type EffortCarry = { write: string | null; notice: string | null }
```

No persisted shape changes. `PersistedNativeChatSessionOptions` and every RPC shape stay as they are.

## DO-NOT-CHANGE fences

All fences protect the client-only approach in [Key decisions](logic.md#key-decisions).

- `src/shared/native-chat-session-options.ts` types and `src/shared/agent-chat-permission-mode.ts` values — saved in chat records and settings ("never rename a value"); mixed client/host versions read them.
- Host and main-process option handling (`src/main/**`, `src/shared/structured-agent-session-option*.ts`, `src/shared/native-chat-session-option-state.ts`, `src/shared/native-chat-session-option-defaults.ts`) — the approach is client-only so mixed versions keep working.
- `use-structured-agent-session-options.ts` write path (`setStructuredOption`, `sendStructuredOption`) — the composer calls it; changing its semantics affects launches and automations outside this scope.
- The Settings page default model/effort/mode UI — out of scope ([Scope & non-goals](logic.md#scope--non-goals)).

## Always / Ask / Never

- **Always:** use the tokens in `src/renderer/src/assets/main.css` (warning: `text-status-warning`, `bg-status-warning-background`) and shadcn primitives per `docs/STYLEGUIDE.md`; wrap user-facing renderer strings in `translate(key, default)`; label every interactive control for screen readers (`role="radio"` / `aria-checked` within `role="radiogroup"`, chip `aria-label` naming the full setting); keep the popover keyboard model from [SC-22](logic.md#toolbar-and-commands).
- **Ask (Tier 2):** any change that would need a host, RPC, or saved-settings change; any departure from the mock beyond a one-line note.
- **Never:** reach `full-access` through Shift+Tab; change a value silently after a model switch; add favorites, search, or new keyboard shortcuts; add Windows/Linux branches.

## Cross-cutting

See [Data flow](logic.md#data-flow).

- **Remote and mixed versions.** Carry-over is two ordinary option writes, so an older host sees nothing new. A host that refuses the effort write is handled by SC-10.
- **Folder workspaces.** Nothing here depends on git.
- **Mobile formatting.** Format mobile files with `cd mobile && pnpm exec oxfmt <files>`; the root pre-commit hook reformats them differently.

## Testing strategy

- `src/shared/native-chat-picker-rules.test.ts` (new): one case per contract bullet above, including the 11-model Claude list, the promoted older model, ≤6 models, labels without digits, each carry-over branch (kept, nearest lower, lowest, no effort select), mode ordering with and without plan, Codex's three modes, the cycle skipping `full-access`, each caption, and command matching (value, label, family, plan unavailable, miss copy).
- Desktop: `ModelChip.test.tsx` and `ModeChip.test.tsx` (replacing `SettingsChip.test.tsx`), and new `Composer.test.tsx` cases for Shift+Tab, bare and argument commands, and the carry-over notice.
- Mobile: update `MobileNativeChatSessionOptionPickers.test.ts` for the two pills and drawers; cover carry-over in the structured and terminal option hooks' tests.
- `src/shared/structured-agent-session-composer.test.ts` keeps passing after its lookup calls the shared matcher.
- Acceptance bar: targeted test files plus scoped typechecks and `pnpm run check:code-quality:changed`; the full suite runs on PR CI.

## Non-goals

- Mobile slash commands: mobile keeps its current `/model` handling; argument commands are desktop only (the logic spec's mobile scenario, SC-23, covers pills, lists, rules, captions and notice).
- Wiring `dispatchStructuredAgentSessionComposerCommand` into the composer; only its choice lookup changes.
- Host-side effort carry-over, favorites, search, Settings page defaults.
