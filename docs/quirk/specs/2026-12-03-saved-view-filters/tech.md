# Tech spec: saved views remember every filter

**Status:** Built. The older-host hook contract was revised during review. Known gaps are QRK-20 and QRK-23. Logic spec: [logic.md](logic.md).

Paths are repo-relative. In the tables, `SB/` means `src/renderer/src/components/sidebar/`, `WV/` means `SB/workspace-views/`, `FA/` means `SB/fork-workspace-activity-window/`, and `FR/` means `SB/fork-workspace-review-filters/`.

## Architecture

Justified by [Conceptual model](logic.md#conceptual-model) and [Data flow](logic.md#data-flow).

- **Shared model.** A saved view (`SavedWorkspaceView`, `src/shared/workspace-view/workspace-view-ui.ts`) gains one field, `activityFilters`, of the new type `WorkspaceViewActivityFilters`. That type and every helper for it live in a new fork module, `src/shared/fork-workspace-view-filters/workspace-view-activity-filters.ts`, so the upstream-shared `WorkspaceRowFilters`, its evaluator `buildWorkspaceRowPredicate`, and the phone's fact reader stay untouched.
- **View resolution.** `resolveEffectiveWorkspaceView` (`src/shared/workspace-view/effective-workspace-view.ts`) resolves `activityFilters` next to `filters`, `groupBy` and `sortBy`. `WorkspaceViewState` and therefore `WorkspaceViewDraft` gain `activityFilters`.
- **Renderer.** `useWindowWorkspaceView` (`WV/workspace-view-state.ts`) builds All's `activityFilters` from the store (activity window, custom days, the two review flags) and the window store (`showArchived`). `useWindowFilterState` lays the resolved `activityFilters` over the sidebar filter state, so the list hooks read the view's values instead of global ones. The editor (`WV/use-workspace-view-editor.ts`) gains `patchActivityFilters`. Every Filter-menu control and the filter line write through the editor.
- **Non-React consumers.** A new synchronous resolver reproduces `useWindowFilterState` from `getState()` reads. The builder callers and the `sidebarHasActiveFilters` gates use it.
- **Host.** `ui.set` keeps a stored view's `activityFilters` when an incoming view with the same id omits the key, which is what an older client sends. A new runtime capability tells paired clients the host can store the field.
- **Phone.** No code change. It normalizes saved views through the shared normalizer, so it keeps the field, and it already applies `filters.hideSleepingWorkspaces`.

## Data models

Justified by [Conceptual model](logic.md#conceptual-model) and [Decisions Locked](logic.md#decisions-locked).

SCHEMA: `src/shared/fork-workspace-view-filters/workspace-view-activity-filters.ts`

```
export type WorkspaceViewActivityFilters = {
  activityWindow: WorkspaceActivityWindow        // 'all'|'live-only'|'today'|'week'|'month'|'custom'
  activityCustomDays: number                     // isValidWorkspaceActivityCustomDays
  hideCompletedReviewWorkspaces: boolean
  hidePassingCheckWorkspaces: boolean
  hideArchivedWorkspaces: boolean
}
export const DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS: WorkspaceViewActivityFilters =
  { activityWindow: 'all', activityCustomDays: DEFAULT_WORKSPACE_ACTIVITY_CUSTOM_DAYS,
    hideCompletedReviewWorkspaces: false, hidePassingCheckWorkspaces: false, hideArchivedWorkspaces: true }
export const WorkspaceViewActivityFiltersParam   // zod object, .strict(), all five keys required
```

SCHEMA: changes in `src/shared/workspace-view/workspace-view-ui.ts`

```
SavedWorkspaceView        += activityFilters?: WorkspaceViewActivityFilters  // optional in the type so existing fixtures compile; normalizeSavedWorkspaceViews always fills it
SavedWorkspaceViewParam   += activityFilters: WorkspaceViewActivityFiltersParam.optional()
```

SCHEMA: change in `src/shared/workspace-view/effective-workspace-view.ts`

```
WorkspaceViewState += activityFilters: WorkspaceViewActivityFilters
PersistedWorkspaceViewInputs = Omit<WorkspaceViewState, 'activityFilters'> & { activityFilters?: WorkspaceViewActivityFilters; savedViews }
```

The phone calls `resolveEffectiveWorkspaceView` without `activityFilters`. When it's absent, All resolves to `DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS`. A saved view whose `activityFilters` is absent resolves through `normalizeWorkspaceViewActivityFilters(undefined, saved.filters.hideSleepingWorkspaces)`.

CONFIG: `src/shared/worktree-runtime-capabilities.ts`

```
export const WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY = 'workspace-view-activity-filters.v1' as const
```

Listed in `WORKTREE_RUNTIME_CAPABILITIES`, next to `WORKTREE_TAGS_RUNTIME_CAPABILITY` (line ~67).

## Contracts

### Shared helpers (`workspace-view-activity-filters.ts`)

Justified by [SC-6](logic.md#behavior-and-scenarios) and [Key decisions](logic.md#key-decisions-and-rationale).

CONTRACT:

```
normalizeWorkspaceViewActivityFilters(value: unknown, legacyHideSleeping: boolean): WorkspaceViewActivityFilters
syncHideSleepingToActivityWindow<F extends { hideSleepingWorkspaces: boolean }>(filters: F, activity: WorkspaceViewActivityFilters): F
workspaceViewActivityFiltersDiffer(a, b): boolean
isWorkspaceViewActivityFiltersActive(a): boolean
countActiveWorkspaceViewActivityFilters(a): number
preserveSavedViewActivityFilters(incoming: unknown, stored: unknown): unknown
omitSavedViewActivityFilters(views: readonly unknown[]): unknown[]
```

- `normalizeWorkspaceViewActivityFilters` takes a missing or non-object `value` as the defaults, with `activityWindow: legacyHideSleeping ? 'live-only' : 'all'`. Each malformed field falls back to its default on its own. `activityCustomDays` keeps any value that `isValidWorkspaceActivityCustomDays` accepts, otherwise the default.
- `syncHideSleepingToActivityWindow` returns `filters` with `hideSleepingWorkspaces === (activity.activityWindow === 'live-only')`. The activity window owns Live only. The normalizer and every write path apply this, so a stored conflict resolves in favor of the window.
- `workspaceViewActivityFiltersDiffer` compares all five fields. It compares `activityCustomDays` only when both sides are `'custom'`.
- `isWorkspaceViewActivityFiltersActive` is `differ(a, DEFAULT)`, except that `activityWindow === 'live-only'` alone doesn't count. The row filter `hideSleepingWorkspaces` already counts it.
- `countActiveWorkspaceViewActivityFilters` is the Filter badge's addend:
  - 1 for a window other than `all` and `live-only`
  - plus 1 for each review flag that is on
  - `hideArchivedWorkspaces` never counts

  It matches today's `getForkOnlyFilterCount` (`FA/workspace-filter-chrome.ts:42`).

- `preserveSavedViewActivityFilters` runs on raw, unnormalized arrays. For each incoming view object with no own `activityFilters` key, it copies `activityFilters` from the stored view with the same `id`, if that view has one. A non-array input is returned unchanged.
- `omitSavedViewActivityFilters` returns a copy of each view object without `activityFilters`. Entries that aren't objects pass through.

`normalizeSavedWorkspaceViews` (`workspace-view-ui.ts:~204`) sets the following, and stays the only normalizer for desktop, main and mobile:

```
activityFilters = normalizeWorkspaceViewActivityFilters(entry.activityFilters, filters.hideSleepingWorkspaces)
filters         = syncHideSleepingToActivityWindow(filters, activityFilters)
```

### Older-host trimming

Justified by [SC-11](logic.md#behavior-and-scenarios).

CONTRACT:

```
omitUiFieldsUnsupportedByOlderHost<T extends object>(update: T, hostSupportsTags: boolean,
  hostSupportsViewActivityFilters = true): Partial<T>
```

When `hostSupportsViewActivityFilters` is false and `update.savedWorkspaceViews` is an array, the result carries `omitSavedViewActivityFilters(update.savedWorkspaceViews)`. Tag trimming is unchanged, and it runs first: a host without tags support drops `savedWorkspaceViews` entirely.

Callers:

- `src/renderer/src/store/slices/ui/ui-update-host-compat.ts` probes both capabilities through `runtimeEnvironmentSupportsCapability`.
- `mobile/src/host-screen/use-host-view-settings.ts:~158` passes `hostCapabilities.includes(WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY)`.

### Host preservation

Justified by [SC-12](logic.md#behavior-and-scenarios).

`src/main/persistence/applying-settings/ui-state-update.ts:199-201` becomes:

```
normalizeSavedWorkspaceViews(
  preserveSavedViewActivityFilters(sanitizedUpdates.savedWorkspaceViews, operations.state.ui?.savedWorkspaceViews)
  ?? operations.state.ui?.savedWorkspaceViews)
```

Invariant: a desktop or paired client at this version always sends `activityFilters` on every view. So an absent key means an older writer, never a deliberate reset.

Accepted edge: an older client that changes only a view's hide-sleeping row sends no group. The host copies the stored group, and the normalizer re-syncs hide-sleeping to the stored window, so the window wins and that edit is lost. Leave it as is.

### View resolution

Justified by [Conceptual model](logic.md#conceptual-model), [SC-5](logic.md#behavior-and-scenarios) and [SC-7](logic.md#behavior-and-scenarios).

`resolveEffectiveWorkspaceView` (`effective-workspace-view.ts:50`) keeps its signature. `PersistedWorkspaceViewInputs` already extends `WorkspaceViewState`, so it gains `activityFilters`. Per view kind:

| Kind      | `activityFilters`                                 | `isChanged`                                                                                                                                                                                                                          |
| --------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| needs-you | `DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS`         | false, as today                                                                                                                                                                                                                      |
| all       | `persisted.activityFilters`                       | row-filter keys active (today's rule) OR `isWorkspaceViewActivityFiltersActive(persisted.activityFilters)`. Show archived alone counts, so All offers Save as view for it. That's intended, per SC-5's "any filter in either group". |
| saved     | `draft?.activityFilters ?? saved.activityFilters` | `viewStatesDiffer` adds `workspaceViewActivityFiltersDiffer`                                                                                                                                                                         |

`canSave` is unchanged.

### Renderer view state

Justified by [SC-1](logic.md#behavior-and-scenarios) through [SC-4](logic.md#behavior-and-scenarios).

- `WV/workspace-view-state.ts`:
  - `useWindowWorkspaceView` builds `persisted.activityFilters` from `state.workspaceActivityWindow`, `state.workspaceActivityCustomDays`, `state.hideCompletedReviewWorkspaces`, `state.hidePassingCheckWorkspaces` and `!windowStore.showArchived`. It uses `hydrateWorkspaceActivityWindow` (`src/shared/fork-workspace-activity-window/workspace-activity-window.ts`) for missing values.
  - `applyViewFiltersToFilterState` gains a second overlay. It sets `workspaceActivityWindow`, `workspaceActivityCustomDays`, `hideCompletedReviewWorkspaces` and `hidePassingCheckWorkspaces` from `activityFilters`. These keys already ride on the sidebar filter state through `selectForkFilterChromeState` (`FA/workspace-filter-chrome.ts:54`, spread at `SB/sidebar-filter-actions.ts:77`).
  - `useWindowFilterState` sets `showArchivedWorkspaces = !view.activityFilters.hideArchivedWorkspaces` and drops its direct `showArchived` read. On All it overlays only `activityFilters`, which equal the store values.
- `FA/use-workspace-activity-filter.ts`: `useWorkspaceActivityFilter(source?: Pick<SidebarFilterState-with-fork, 'workspaceActivityWindow'|'workspaceActivityCustomDays'>)`. With `source`, the window and custom days come from it. Everything else (visit stamps, selection, `now`) still comes from the store. Without it, behavior is as today.
- `FR/use-workspace-review-filter.ts`: `useWorkspaceReviewFilter(source?)` follows the same pattern for the two review flags. The caches stay store-sourced, and they're non-null only when a flag in effect is on.
- Callers pass the window filter state:
  - `SB/worktree-list/listing/use-visible-worktrees.ts:58-59` passes `filterState`.
  - `SB/worktree-list/listing/use-host-visible-scope.ts:40` passes `filterState`, and skips `filterFolderWorkspacesForActivityScope` when `filterState.onlyWorktreeKeys != null` (SC-7, folders).
  - `SB/WorktreeList.tsx:92` reads `showArchived` from the view (`!view.activityFilters.hideArchivedWorkspaces`), not the window store.
- `WV/use-workspace-view-editor.ts`: `WorkspaceViewEditor` gains `activityFilters: WorkspaceViewActivityFilters` and `patchActivityFilters(patch: Partial<WorkspaceViewActivityFilters>): void`.
  - **saved:** sets a draft whose `activityFilters` is merged with the patch and whose `filters` is `syncHideSleepingToActivityWindow(view.filters, merged)`.
  - **all:** maps the patch to `setWorkspaceActivityWindow`, `setWorkspaceActivityCustomDays`, `setHideCompletedReviewWorkspaces`, `setHidePassingCheckWorkspaces` and `windowStore.setShowArchived(!hideArchivedWorkspaces)`. The activity slice setters already keep `showSleepingWorkspaces` in sync (`store/slices/fork-workspace-activity-window/workspace-activity-window-state.ts:50-81`).
  - **needs-you:** no-op.
  - Every existing `setWindowViewDraft` call in the editor carries `activityFilters: view.activityFilters`.
- `WV/workspace-view-actions.ts`:
  - `saveWindowViewAsNew` and `saveWindowViewChanges` write `activityFilters: view.activityFilters` and `filters: syncHideSleepingToActivityWindow(view.filters, view.activityFilters)`.
  - `clearWindowViewFilters`:
    - **saved:** the draft gets `NO_WORKSPACE_ROW_FILTERS` plus `DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS`.
    - **all:** after `clearSidebarFilters`, it also calls `setShowArchived(false)`.
  - `clearOneWindowViewFilter` and `revertWindowView` carry `activityFilters` through the drafts they write.
  - Accepted functions widen from `Pick<WindowWorkspaceView, 'kind'|'viewId'|'filters'|'groupBy'|'sortBy'>` to include `'activityFilters'`.

### Filter-menu controls

Justified by [SC-2](logic.md#behavior-and-scenarios), [SC-3](logic.md#behavior-and-scenarios), [SC-8](logic.md#behavior-and-scenarios) and [SC-11](logic.md#behavior-and-scenarios).

| Control                                                         | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FA/WorkspaceActivityWindowControl.tsx`                         | Takes `editor: WorkspaceViewEditor`. Reads `editor.activityFilters` and writes `editor.patchActivityFilters`. Keep the custom-days draft text and validation. `SB/SidebarFilter.tsx:184` (legacy menu) passes an editor or keeps a store-bound wrapper. Pick whichever keeps the legacy menu's behavior.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `FA/WorkspaceActivityOptionRow.tsx`                             | Forwards `editor` to the control. It already receives `editor` through the row-component map in `SB/workspace-options-menu-items.tsx` (`hideSleepingWorkspaces: WorkspaceActivityOptionRow`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `FR/WorkspaceReviewFilterRows.tsx`                              | Takes `editor`, same pattern. Mount sites: `SB/workspace-options-menu-items.tsx:259` and `SB/SidebarFilter.tsx:203`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `ArchivedFilterRow` (`SB/workspace-options-menu-items.tsx:307`) | Takes `editor`. `checked = editor.activityFilters.hideArchivedWorkspaces`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `ClearFiltersRow` (`:320`)                                      | `hasFilters` = row-filter keys active OR `isWorkspaceViewActivityFiltersActive(editor.activityFilters)`. Stop reading the global fork state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `useFilterMenuCount` (`SB/SidebarWorkspaceViewMenus.tsx:40`)    | Uses `countActiveWorkspaceViewActivityFilters(editor.activityFilters)` in place of `getForkOnlyFilterCount(filterState)`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `WV/WorkspaceFilterLine.tsx`                                    | The `setShowArchived` calls (the hidden-archived and showing-archived lines) and the `setWorkspaceActivityWindow('all')` reset (the activity-hidden line) go through `patchActivityFilters`. The `showArchived` read comes from the view. `hasFilters` for Save as new on All includes `isWorkspaceViewActivityFiltersActive`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Older-host note                                                 | New hook `useHostSupportsViewActivityFilters(): boolean` in `src/renderer/src/store/slices/ui/ui-update-host-compat.ts`. It returns true for a desktop window (not `isPairedWebClientWindow()`). For a paired client, the answer belongs to the active environment id, and the hook probes again when that id changes. It shows true while a probe is pending. The menu and the save path decide support the same way: a cached positive is reused, a cached negative goes back to `runtimeEnvironmentSupportsCapability` to refresh, and a failed probe reuses the environment's last confirmed answer, counting as unsupported only if there is none. When it's false and `editor.view.kind === 'saved'`, the three controls and the archived row are disabled, and the menu shows "Update the host to save these filters in a view". Add i18n keys the way neighboring strings do. |

### Non-React consumers

Justified by [SC-9](logic.md#behavior-and-scenarios).

CONTRACT: new file `WV/workspace-view-window-resolution.ts`

```
resolveWindowWorkspaceViewFromState(state: AppState): EffectiveWorkspaceView & { persisted: WorkspaceViewState }
resolveWindowSidebarFilterStateFromState(state: AppState):
  SidebarFilterState-with-fork & { onlyWorktreeKeys: ReadonlySet<string> | null; showArchivedWorkspaces: boolean }
```

These read `useWorkspaceViewWindowStore.getState()` and give the same result `useWindowWorkspaceView` plus `useWindowFilterState` would give for the same snapshot. The deleted-tag sweep is skipped, so tags pass through, which is what the hooks do before the tag catalog loads.

Callers:

- `SB/visible-worktree-options-from-state.ts:21`: `buildVisibleWorktreeOptionsFromState` reads its filter fields, `workspaceActivity` and `workspaceReview` inputs, `showArchivedWorkspaces` and `onlyWorktreeKeys` from `resolveWindowSidebarFilterStateFromState(state)`. Non-filter inputs stay as they are. The four callers inherit this:
  - `visible-worktrees.ts:106`
  - `worktree-filter-visibility.ts:33`
  - `child-workspaces-toggle-target.ts:96`
  - `attention/hidden-workspace-notification-mute.ts:32`
- `src/renderer/src/attention/hidden-workspace-notification-mute.ts:27` and `src/renderer/src/lib/worktree-jump-navigation.ts:14` gate on the window view's active filters, not on `sidebarHasActiveFilters(state)` over the globals.
- `hidden-workspace-notification-mute.ts:19-57` keeps lifting `filterRepoIds`, `workspaceHostScope` and `visibleWorkspaceHostIds`. Its doc comment explains why: lineage parents and same-id rows on other hosts must still notify. Every other filter comes from the resolved window state: kind toggles, sleeping and activity window, tags, review flags and archived. Its gate at `:27` asks whether any of those non-lifted filters is active in the window view.
- `SB/worktree-list/listing/use-filters.ts:187` (`hasFilters`) needs no change, because it reads the overlaid filter state.

## DO-NOT-CHANGE fences

- **`src/shared/workspace-view/workspace-row-filters.ts`** (`WorkspaceRowFilters`, `NO_WORKSPACE_ROW_FILTERS`, `buildWorkspaceRowPredicate`, `WORKSPACE_ROW_FILTER_UI_FIELDS`). Shared with the phone and server evaluators and with upstream. The new group must not enter this type.
- **`src/shared/pairing-local-ui-fields.ts` and its census test.** The All view's activity and review settings stay pairing-local. Saved views stay shared.
- **`SB/compute-visible-worktrees.ts:58-62`.** The Needs-you exemption that strips `workspaceActivity` and `workspaceReview` for worktrees is already correct.
- **`mobile/**`, except the one `use-host-view-settings.ts` call-site argument.** The phone needs no other change. Its tests (`mobile/src/worktree/workspace-view-settings.test.ts`, `workspace-options-desktop-parity.test.ts`) must pass unchanged.
- **Activity slice setters** (`store/slices/fork-workspace-activity-window/workspace-activity-window-state.ts`). Their live-only memory and `showSleepingWorkspaces` sync are relied on by the All path.

## Always / Ask / Never

- **Always:**
  - Write `activityFilters` on every saved-view write from the renderer.
  - Run `syncHideSleepingToActivityWindow` on every saved-view write and draft.
  - Read the effective values through the editor or the resolved view, never through `useAppStore` in a control.
- **Ask:** before changing any signature in the DO-NOT-CHANGE regions, or adding phone UI.
- **Never:**
  - Treat a missing `activityFilters` as "reset to defaults" on the host.
  - Snapshot global settings into existing views.
  - Add platform branches.

## Cross-cutting

Justified by SC-11 to SC-13 in [Behavior and scenarios](logic.md#behavior-and-scenarios).

- **Mixed versions.** These cases are covered by host preservation, the new capability and the normalizer:
  - newer client to older host
  - older client to newer host
  - downgrade
- **Migration.** None. Normalize-on-read derives the group.
- **Rollback.** Older builds drop the key on load, which is accepted in the logic spec.
- **Remote and folder workspaces.** Folder workspaces follow the view's activity window through `use-host-visible-scope.ts`. Review flags never apply to them.

## Testing strategy

Run one file at a time:

COMMAND: `QUIRKY_ALLOW_LOCAL_TESTS=1 pnpm exec vitest run --config config/vitest.config.ts <file>`

Run `pnpm run build:packages` once first.

| File                                                                                   | Must cover                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/fork-workspace-view-filters/workspace-view-activity-filters.test.ts` (new) | Legacy derivation both ways, per-field fallback, sleeping sync with a stored conflict, differ ignores custom days unless both sides are custom, badge count, and preserve/omit on raw arrays (absent key copied by id, present key kept, unknown id untouched) |
| `src/shared/workspace-view/workspace-view-ui.test.ts`                                  | The normalizer fills `activityFilters`, the strict param accepts and omits it, and the older-host trim strips it per view without touching other keys                                                                                                          |
| `src/shared/workspace-view/effective-workspace-view.test.ts`                           | All is Changed for a time window alone, Needs you gets defaults, and a saved draft of `activityFilters` marks it Changed                                                                                                                                       |
| `src/main/persistence/applying-settings/ui-state-workspace-views.test.ts`              | An incoming view without the key keeps the stored group, and an incoming view with it replaces the group                                                                                                                                                       |
| `WV/workspace-view-actions.test.ts`                                                    | Save as new from All moves the group and resets All. Clear and revert carry the group.                                                                                                                                                                         |
| `src/renderer/src/attention/hidden-workspace-notification-mute.test.ts`                | A saved view's hide-automation toggle, or a time window, mutes a hidden workspace while the globals are empty. The project and host lift still holds.                                                                                                          |
| `SB/worktree-filter-visibility.test.ts`                                                | A saved view's project filter reports the row hidden while the globals are empty                                                                                                                                                                               |
| `src/renderer/src/store/slices/ui/ui-update-host-compat.test.ts` (new or existing)     | A paired client whose host lacks the capability gets `useHostSupportsViewActivityFilters() === false`, and `savedWorkspaceViews` sent to it carries no `activityFilters`                                                                                       |
| `src/shared/protocol-version-published-capabilities.test.ts`                           | Update if it pins the list                                                                                                                                                                                                                                     |

Typecheck one project at a time, in sequence:

COMMAND: `pnpm typecheck:web`

COMMAND: `pnpm typecheck:node`

## Non-goals

- Phone UI.
- Evaluating time windows and review flags on the phone.
- Display settings in views.
- The kanban drawer's visible-ids hook (`SB/use-visible-workspace-kanban-worktree-ids.ts`), which reads global state today. It gets filed as an issue, not changed here.
