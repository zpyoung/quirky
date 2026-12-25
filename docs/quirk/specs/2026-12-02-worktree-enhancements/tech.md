# Worktree enhancements: tech spec

**Status:** Reviewed (one reviewer pass, fixes applied) for the SDD run on `zpyoung/quirky-worktree-redesign`. Logic spec: [logic.md](logic.md) (approved, with amendments). Mock: [mock/mock.html](mock/mock.html).

Paths are repo-relative. "Window path" is the shipped sidebar pipeline (`useWindowSidebarListModel`). "Feed path" is the build-switched one (`QUIRKY_SIDEBAR_INPUTS_IS_MAIN`), which must keep compiling and carry the new fields, but gets no new UI of its own.

## Architecture

Back-links: [How the data moves](logic.md#how-the-data-moves), [The model](logic.md#the-model).

Four layers change, and each one is owned by one plan task:

1. **Host data (main + shared + preload).** These live on the host that owns the worktree:
   - the tag catalog and the tags on each worktree
   - the archive-then-sleep behavior
   - port blocks
   - the record of why a worktree is unread

   Clients see them through optional fields on `Worktree`, `RuntimeWorktreePsSummary` and the feed's `WorkspaceRowSchema`, plus new `worktreeTag.*` RPC methods. Capability strings gate every new behavior.

2. **CLI (`src/cli`).** It calls the new RPCs and fields. Tag filtering happens on the client.
3. **Desktop renderer (`src/renderer/src`)**, in two parts:
   - **(a) Views and filters:** saved views, the tab strip, the Display and Filter menus, Tag grouping and the tag filter, the filter line, Esc, the Needs you set, and the toggle badge.
   - **(b) Cards and actions:** state shapes, tag chips, the Tags popover, context-menu items, hover details, folded-count tint, the bulk bar, the cleanup footer, and the Auto layout.
4. **Phone (`mobile/`).** Tag chips, views and a tag filter in Workspace options, and Archive in the long-press sheet.

Persistence keeps to existing patterns:

- Host-owned lists are top-level `PersistedState` keys, following `projectGroups` and `sparsePresetsByRepo`.
- Worktree facts go in `WorktreeMeta` (identity-keyed), or on `FolderWorkspace` records for folder workspaces.
- View state goes in `PersistedUIState`, following `workspaceStatuses`, and is served through `ui.get`/`ui.set`.

## Code references

### Host data (Task T1)

**Meta and rows**

- `src/shared/worktree/meta-types.ts:19`, `WorktreeMeta`: add `tags`, `unreadSource` and `portBlock` (see Data models).
- `src/shared/worktree/meta-persisted-defaults.ts:17`: add `tags: []` and `unreadSource: null` as omitted-on-save defaults.
- `src/shared/worktree/types.ts:100`, `Worktree`: add the same three fields as optional.
- `src/main/ipc/worktree-metadata-merge.ts:12`, `mergeWorktree`: project the new meta fields onto rows. Rows that skip this never receive them.
- `src/shared/folder-workspace-types.ts:19`, `FolderWorkspace`: add the same three fields. Then extend every folder allowlist:
  - `src/preload/api/worktree-api.ts:165-187`
  - `src/renderer/src/store/slices/worktrees/listing/detected-worktree-meta.ts:152-168`
  - `src/shared/rpc-contract/folder-workspace-params.ts:46-71`
  - `src/main/ipc/repos/repo-ipc-arg-schemas.ts:158`
  - `src/main/persistence/restoring-sessions/folder-workspace-operations.ts:131-152`
  - `src/shared/folder-workspaces.ts:65-129` (the loader rebuilds records field by field)
- `src/shared/runtime-worktree-contracts.ts:58`, `RuntimeWorktreePsSummary`: add optional `tags`, `portBlock`, `unreadSource`. Fill them in `src/main/runtime/runtime-worktree-ps-summaries.ts:38-86` (git rows) and `:97-136` (folder rows).
- `src/shared/sidebar-list/workspace-rows.ts:30-60` and `src/shared/sidebar-list/paired-server-rows.ts:24-57`: add the same optional fields, with readers that salvage (`.catch`) and never default an absent field to empty.

**Tag catalog**

- New `src/shared/worktree-tags/worktree-tag-types.ts`: the types and the name normalization (see Data models).
- New `src/main/persistence/loading-store/worktree-tag-persistence.ts`, modeled on `sparse-preset-persistence.ts:14-46`, and wired in `store-domain-composition.ts` (`:71`, `:139`, `:168` show the sparse-preset wiring). Its operations:
  - `listTags`
  - `createTag`
  - `updateTag(name, {newName?, color?})`
  - `deleteTag`
  - `assignTags(target, {add, remove})`

  Rename and delete rewrite the tags on every worktree meta and folder record on this host in one save.

- New `src/shared/rpc-contract/worktree-tag-params.ts`, plus new `src/main/runtime/rpc/methods/worktree-tag.ts` registered in `src/main/runtime/rpc/methods/index.ts`. Methods are `worktreeTag.list`, `.create`, `.update` and `.delete`.
  - Classify them in `src/shared/public-rpc/method-classification.ts` next to `'worktree.'`.
  - Add `worktreeTag.list` to the phone allowlist in `src/main/runtime/runtime-rpc/runtime-rpc-mobile-method-routing.ts`. FAB-188 later added `.create` and `.update`; renaming and deleting stay off the phone.
- `src/shared/rpc-contract/worktree-params.ts:116-171`, `WorktreeSet`: add `addTags?: string[]` and `removeTags?: string[]`. Implement them in `src/main/runtime/runtime-managed-worktree-metadata.ts:38` through the persistence's `assignTags`, which creates any unknown tag grey.
- Folder workspaces: `folderWorkspace.update` gets the same `addTags`/`removeTags`, through `src/main/runtime/runtime-project-group-controller.ts:266-307`.

**Archive**

- In `updateRuntimeManagedWorktreeMetadata`, when `isArchived` goes from false to true, call `sleepManagedWorktree` (`src/main/runtime/workspaces/managed-workspace-operations.ts:221`) after the meta write.
- Do the same for folder workspaces in the project-group controller update. A sleep failure is a warning in the `worktree.set` result (`RuntimeWorktreeSetResult.warnings`, `runtime-worktree-contracts.ts:20-24`), never a rollback of the flag.
- The IPC path `src/main/ipc/worktrees/metadata/register-worktree-metadata-handlers.ts:28-85` gets the same flip behavior. It must also call `notifyWorktreesChangedForRemoteClients` (remote clients only) when `isArchived` or `tags` change, as `displayName` does at `:81`. Leave the local "Do NOT notify" rule at `:78` intact, so the renderer's optimistic path is never re-notified.

**Unread source**

- Track which path raised the flag:
  - `src/renderer/src/store/slices/workspace-attention/workspace-unread-flag.ts:91-158`: `raiseWorkspaceUnreadFlag` takes a source.
  - `workspace-attention-slice.ts`: `markTerminalBell` (:81-96) passes `'bell'`, and `markAgentAttentionUnread` (:97-109) passes `'agent'`.
  - `setWorkspaceUnreadByUser` (:120-127) writes `'user'` when marking unread.
  - Host side: `src/main/runtime/sidebar-inputs/sort-stamp-records.ts:104-116`, `writeUnreadFlag`, takes the source from the event. A bell fact (`sort-stamps-producer.ts:175-176`) gives `'bell'`, and an agent transition gives `'agent'`.
- When the flag is lowered, clear the source.
- A raise never downgrades: once the source is `agent` or `user`, a later bell leaves it unchanged.

**Port blocks**

- New `src/main/ports/worktree-port-blocks.ts`. It provides `allocate(key)`, `get(key)`, `release(key)` and `isExhausted()`, over a new top-level `PersistedState.worktreePortBlocks` (`src/shared/persisted-state-types.ts`, next to `sparsePresetsByRepo` at :73).
  - Keys: the worktree's identity key (the key of `worktreeMetaByIdentity`, :88) for git worktrees, and `folder:<id>` for folder workspaces.
  - The allocation is mirrored into meta and folder `portBlock` so rows carry it.
- Allocate on create:
  - `src/main/ipc/worktree-remote.ts:1006` (`createLocalWorktree`)
  - `src/main/runtime/runtime-local-worktree-create.ts:64-220`
  - `src/main/ipc/worktrees/create/folder-workspace-creation.ts:11`
- Allocate lazily on first terminal spawn for rows that have none (the existing-worktree case).
- Release on removal:
  - `src/main/ipc/worktrees/removal/remove-registered-local-worktree.ts`
  - `remove-unregistered-worktree.ts`
  - folder workspace delete in `folder-workspace-operations.ts`
- Env injection, all through one helper `portBlockEnv(block)` (see Data models):
  - `src/main/setup-hook-env-vars.ts:14-23`: `getSetupEnvVars` gains a `portBlock` argument, and its callers pass it (`src/main/hooks.ts:212`, `src/main/runtime/runtime-local-worktree-setup.ts:63`, `src/main/ipc/worktree-remote.ts:1705`).
  - `src/main/runtime/terminal/launch/terminal-workspace-scope.ts:191-215`: `buildTerminalWorkspaceEnv` adds the block for managed worktrees and folder workspaces.
  - `src/main/runtime/structured-session-child-env.ts:103`: structured agent sessions.

**Capabilities**

- Add the following to `src/shared/worktree-runtime-capabilities.ts:44-58` (`WORKTREE_RUNTIME_CAPABILITIES`):
  - `worktree-tags.v1`
  - `worktree-archive-sleeps.v1`
  - `worktree-port-blocks.v1`
  - `workspace-unread-source.v1`
- Clients check them with `runtimeEnvironmentSupportsCapability` (`src/renderer/src/runtime/runtime-rpc-client.ts:285`). The local host always supports them. Copy the write-gate pattern in `src/renderer/src/store/slices/worktrees/metadata/worktree-meta-persist.ts:102-160`.

**Generated artifacts**

- Regenerate the params catalog with `pnpm run generate:rpc-params-catalog`, which produces `src/shared/rpc-contract/rpc-params-catalog.generated.ts`.
- `src/main/runtime/rpc/public-method-coverage.test.ts` and `src/main/runtime/mobile-rpc-allowlist.test.ts` must pass.

### CLI (Task T2)

- `src/cli/specs/worktree-set.ts:4-36`: add `tag` and `untag` (repeatable value flags) and `archive` and `unarchive` (booleans).
  - Add the booleans to `src/shared/cli-argument-boundary.ts:4-60`.
  - Model the paired-flag checks on `src/cli/handlers/worktree-unread-flag.ts:4-26`.
  - The handler is `src/cli/handlers/worktree.ts:226-255`: map the flags to `addTags`, `removeTags` and `isArchived`.
- `worktree list --tag <name>` (`src/cli/specs/core.ts:43-49`, handler `worktree.ts:115-125`) filters the returned rows on the client by name, case-insensitively.
  - Rows without a `tags` field come from an older host: exclude them, and print a stderr note in text mode.
  - Never send `tag` as an RPC param, because older hosts strip unknown params and would return every row.
- `worktree show`: special-case `portBlock` in `formatWorktreeShow` (`src/cli/workspace-format.ts:195-203`) as `ports: 41020–41029 (PORT=41020)`.
- New group `tag`:
  - spec file `src/cli/specs/tag.ts` (copy `specs/reference.ts:4-58`)
  - handler `src/cli/handlers/tag.ts`
  - group file `src/cli/tag-handler-group.ts`
  - entries in `src/cli/specs/index.ts:30,41` and `src/cli/handler-group-manifest.ts:5,23`
  - `'tag'` in `src/main/startup/cli-command-names.ts`
  - root help lines in `src/cli/root-help-text-primary.ts`
  - Commands: `tag list`, `tag create <name> [--color <c>]`, `tag color <name> <color|grey>`, `tag delete <name>`. Turn `method_not_found` into an `incompatible_runtime` error, as `callReference` does (`src/cli/handlers/reference.ts:22`).
- Skill guide: add examples to `skill-guides/quirky-cli.md:82-98` and regenerate `src/cli/bundled-skill-guides.ts`. `src/cli/specs/bundled-guide-flags.test.ts` validates the result.

### Renderer, views and filters (Task T3a)

**Persisted state**

- `src/shared/persisted-ui-state-types.ts:33` gains:
  - `savedWorkspaceViews`
  - `workspaceTagFilter`
  - `hiddenBuiltinViews`
  - `pendingTagCatalogOps`

  Each new key needs every one of these:
  - the strict zod field in `src/shared/rpc-contract/client-ui-params.ts:270`
  - read and update normalizers (`ui-state-read.ts:51`, `ui-state-update.ts:122`)
  - a default (`src/shared/constants.ts:185-215`)
  - the write baseline (`src/renderer/src/store/slices/persisted-ui-write-baseline.ts:11`) and `use-persisted-ui-writer.ts`
  - hydration (`ui-slice-hydration-actions.ts:~113`)
  - parity (`src/main/runtime/rpc/methods/ui-state-schema-parity.ts`)

  `pendingTagCatalogOps` goes in `src/shared/pairing-local-ui-fields.ts:12`.

- **Mixed-version `ui.set`.** `ui.set` is `.strict()`, so a host that doesn't know a key rejects the whole call. Any `ui.set` the renderer or phone sends to a host that hasn't advertised `worktree-tags.v1` strips `savedWorkspaceViews`, `workspaceTagFilter`, `hiddenBuiltinViews` and a `groupBy` of `'tag'` before sending. The local host always supports them. The phone never writes these keys at all.
- `worktreeCardLayout` is a global setting, not UI state. It goes through the existing settings write path beside `compactWorktreeCards`, with the same stripping rule for hosts without `worktree-tags.v1`.
- Group by `tag`: add it to every enumeration:
  - `persisted-ui-state-types.ts:48`
  - `src/shared/sidebar-list/row-types.ts:9`
  - `client-ui-params.ts:143`
  - `src/main/persistence/applying-settings/ui-selection-normalization.ts:5-17`
  - `src/renderer/src/store/slices/ui/ui-slice-contract-preferences.ts`
  - `src/shared/workspace-view/workspace-view-options.ts:21`
  - `src/renderer/src/components/sidebar/sidebar-workspace-option-items.ts:50`

  Only write `groupBy: 'tag'` to a host whose `ui.set` accepts it. The desktop's own UI state is local, so this matters only for paired or remote UI writes. Readers fall back to `'repo'` on an unknown value.

- Tag grouping: in `src/shared/sidebar-list/worktree-grouping.ts:24` (`buildOrderedGroups`) a worktree goes into one bucket per tag, plus an Untagged bucket last. Header construction is `src/shared/sidebar-list/group-sections.ts:72-132`. Occurrence keys follow the duplicate-row precedent in `src/shared/worktree-occurrence-plan.ts:107` (`${section.key}:${identity}`). `getGroupKeysForWorktree` (`worktree-group-keys.ts:39`) returns every tag key.
- Tag filter: add `tags: string[]` to `WorkspaceRowFilters` (`src/shared/workspace-view/workspace-row-filters.ts:10`), `WORKSPACE_ROW_FILTER_UI_FIELDS` (:21), and the fact reader and predicate (:56, :98). A row without a `tags` field (older host) fails a non-empty tag filter and counts toward the "hosts without tags" note.

**Menus**

- Replace `SidebarWorkspaceOptionsMenu` (`src/renderer/src/components/sidebar/SidebarWorkspaceOptionsMenu.tsx:22-90`) with two triggers in `sidebar-header-actions.tsx:82-103`:
  - `SidebarDisplayMenu`, covering the sections `show`, `group` and `arrange`, plus Card layout and Save as view.
  - `SidebarFilterMenu`, covering `filters`, the tag list and Clear filters. It shows `OptionsFilterCountBadge` (`options-filter-count-badge.tsx:6`).
- Both render through the existing `OPTION_ITEMS` table (`workspace-options-menu-items.tsx:212`), split by `WorkspaceViewSection`. No option is dropped.

**Views**

- New `src/renderer/src/components/sidebar/workspace-views/`:
  - `WorkspaceViewTabs.tsx` (the strip, mounted in `components/sidebar/index.tsx:171-209` between `SidebarHeader` and the list)
  - `SaveViewDialog.tsx`
  - `workspace-view-state.ts`, which resolves the window's effective filter, group and sort
  - `locales/` (a fork catalog registered in `src/renderer/src/i18n/fork-localization-catalogs.ts`)
- Effective state:
  - **All:** today's persisted fields. Display edits write through as today. The dot shows whenever any filter is active. Revert runs `clearSidebarFilters` (`sidebar-filter-actions.ts:128`).
  - **A saved view:** its stored state plus a per-window in-memory draft. Save writes `savedWorkspaceViews`; Revert drops the draft.
  - **Needs you:** All's group and sort with the fixed Needs-you predicate. The Display and Filter menus are disabled there, with a tooltip.
- The active view id is per window. Hold it in renderer state, and keep it across reloads in `sessionStorage` under the key `quirky.workspaceView.active`. Electron scopes `sessionStorage` to each window, so no window id is needed. Never put it in `PersistedUIState`. The phone holds its own.

**Filter line**

- New non-virtual element above the viewport in `WorktreeList.tsx` (near `:288`). It shows:
  - active filter labels from `formatActiveFilterLabel` (`workspace-row-filters.ts:188`), with ×
  - the hidden count
  - "N hidden: archived · Show"
  - the deleted-tag note
  - the older-host note
  - the view-changed actions (Save, Save as new, Revert)
- It replaces `WorkspaceActivityHiddenCountRow` (`WorktreeList.tsx:259-266`, `:374`). The imported and external inbox lines stay.

**Esc**

- Add an Escape branch to `handleContainerKeyDown` (`worktree-list/navigation/use-keyboard.ts:140-177`), keeping the existing guard. The order is:
  1. Clear the selection. Expose a clear from `useListMultiSelection` (`src/renderer/src/hooks/use-list-multi-selection.ts:26`).
  2. Clear the filters, or the view draft.
  3. Switch to All.

**Needs you set**

- New `src/renderer/src/components/sidebar/workspace-attention/needs-you.ts`, exporting `selectNeedsYouSet(state): Map<worktreeKey, {reasons: NeedsYouReason[], errored: boolean}>`. A worktree needs you when any of these hold:
  - `smartTier === 'needs-you'` (`src/shared/sidebar-list/sort-stamps.ts:9`)
  - the activity summary has a permission request or a pending ask (`worktree-agent-activity-summary.ts:75`, `pending-ask-attention.ts:59`)
  - `isUnread && unreadSource !== 'bell'`. An unknown source (an older host) counts.
  - a linked PR's cached check status is failing, from `hostedReviewCache`/`prCache` via `summarizeWorkspaceReviewChecks` (`src/shared/workspace-review-checks.ts:22`) or `derivePRCheckStatus`. No fetch.

  `errored` comes from `hasFailed`. Memoize per store snapshot, as `getWorktreeAgentActivitySummaries` does.

- Toggle badge: new `NeedsYouToggleBadge.tsx`, next to `AskPendingCountBadge` in `src/renderer/src/app-shell/TitlebarLeftControls.tsx:112`.
  - It shows only when `sidebarOpen` is false and the count is above zero.
  - Tone is red when any member errored, amber otherwise.
  - The tooltip uses `_one`/`_other` keys.
  - Clicking calls `toggleSidebar`.

### Renderer, cards and actions (Task T3b)

**State shapes**

- `src/renderer/src/components/sidebar/StatusIndicator.tsx:35-130`: give every `WorktreeStatus` (`src/renderer/src/lib/worktree-status.ts:15-24`) its own shape and an `aria-label` from `STATUS_LABELS`.
  - working: the existing spinner
  - monitoring: the existing icon with a pulse
  - permission: a filled dot in the agent-question color
  - failed: a broken ring
  - interrupted: a ring with a gap
  - done: a ring with a check
  - active: a solid dot
  - inactive: a hollow ring
  - unconfirmed: keep `AgentStateDot`
- Sleeping is a dashed ring in `WorktreeCardStatusSlot.tsx:126-141`, replacing the `Moon` glyph.
- Motion stops under `prefers-reduced-motion`.

**Tag chips**

- New `src/renderer/src/components/sidebar/worktree-tags/`:
  - `TagChip.tsx`
  - `TagChipRow.tsx`, which measures and folds into +N
  - `TagsPopover.tsx`
  - `TagSwatchRow.tsx`
  - `TagRowMenu.tsx` and `TagDeleteDialog.tsx`: each tag row in `TagsPopover` has an edit menu (Rename…, a color swatch row, Delete… with a confirm) that calls `renameTag`, `recolorTag` and `deleteTag`. The mock doesn't show it; it is a deliberate addition so SC-3 and line 30 are reachable from the desktop.
  - `use-worktree-tag-actions.ts`
  - `tag-catalog-store.ts`, a renderer slice that merges `worktreeTag.list` across hosts by normalized name
  - `locales/`
- Mount `TagChipRow` after `WorktreeTitleInlineRename` in `worktree-card-header.tsx:177`, before the right cluster.
- Folding rule: the name takes its natural width first; a chip that doesn't fit whole goes into +N.
- The `tags` card property (`src/shared/worktree/card-properties.ts:46-61`, plus defaults `:13`, `:30`) hides chips. The phone hides it too, via `phone-card-property-choices.ts` handling, which T4 owns.

**Context menu**

- `WorktreeContextMenuView.tsx` gains Tags… (opening `TagsPopover` anchored to the card) and Archive/Unarchive. Handlers go in `use-worktree-context-menu-commands.ts`.
  - Archive calls `updateWorktreeMeta({isArchived: true})`. Against a host advertising `worktree-archive-sleeps.v1` nothing else is needed. Against an older host it only writes the flag, so no sleep happens (amended SC-24).

**Hover details**

- `WorktreeCardMeta.tsx:57`: add tags, the agent state in words, last activity, and the port block through the `detailsAfter` slot. Feed `hasHoverDetails` (`worktree-card-presentation.tsx:152`).

**Folded counts**

- Children chip (`worktree-card-secondary-rows.tsx:96-134`): tone amber or red from the Needs-you set over the hidden descendants.
- Group header (`worktree-list/rows/SectionHeader.tsx:90`): an attention count badge, shown only when collapsed and above zero, in the right cluster near `:369`.
- Both use the `status-warning-*` tokens and `--agent-failed` via `color-mix` (STYLEGUIDE :61, :125).

**Bulk bar**

- New `worktree-list/bulk/WorktreeBulkBar.tsx`, rendered at the bottom of `WorktreeList.tsx` when the selection has two or more items.
- Actions: Tag (`TagsPopover` in multi mode with mixed checkboxes), Group (the existing project-group move), Status (`moveWorktreesToStatus`), Sleep (`sleepableWorktrees`), Archive, ×.

**Cleanup footer**

- Lives in `SidebarToolbar` (`components/sidebar/index.tsx:211-220`). It reads eligible candidates from the workspace-cleanup slice and opens the dialog with `openModal('workspace-cleanup')`.
- Reason sentences: new `getWorkspaceCleanupReasonSentence` in `src/renderer/src/components/workspace-cleanup/workspace-cleanup-candidate-labels.ts`, used by `workspace-cleanup-candidate-row.tsx:117`.

**Auto layout**

- New setting `worktreeCardLayout: 'detailed' | 'compact' | 'auto'` in `src/shared/global-settings-types.ts:507`. Keep `compactWorktreeCards` written as `layout === 'compact'` so older readers still see compact.
- Add Auto to `WORKSPACE_CARD_LAYOUT_CHOICES` (`workspace-view-options.ts:50`) and `WorktreeCardLayoutMenuItem` (`worktree-card-option-items.tsx:82`).
- New `worktree-list/viewport/use-auto-card-layout.ts`, returning the set of expanded worktree keys:
  - It uses row estimates from `virtual-rows.ts:67-107` (compact and detailed item heights) and the viewport height from the scroll root (`VirtualizedWorktreeViewport.tsx:~358`).
  - Priority order: selected, then Needs you, then working, then list order.
  - A card expands only while the total stays at or under the viewport height minus 24px.
  - Heights: use a measured-height cache filled from the virtualizer's `measureElement` results, keyed by worktree key and layout, and fall back to the `virtual-rows.ts` estimates for rows never measured. The fit is a pure function of (ordered keys, priorities, heights, viewport height), so it's O(rows) and unit-testable.
  - Adding a row re-runs the fit from scratch with the same priorities. That collapses exactly the lowest-priority expanded cards needed to make room, which is SC-16.
- Re-fit triggers:
  - row membership changes
  - active view or filter changes
  - collapse changes
  - a resize settling after 150ms

  It never re-fits while the pointer is over the list; it re-fits on pointerleave instead.

- `getWorktreeCardDetails` (`card-properties.ts:149`) takes a per-card compact boolean.

### Phone (Task T4)

- `mobile/src/worktree/workspace-list-types.ts:12-83`: add `tags?` and `portBlock?`. Fill them in `workspace-list-sections.ts:127-142` (`phoneRowFacts`) and in the feed builder `host-sidebar-feed-sections.ts`.
- Chips: `mobile/src/components/WorktreeListRow.tsx`, in the title `Text` row (around `:123-133`, the element that renders the display name), not the unread-bell style at `:106`. Use a measured fold or a fixed 2+N, whichever stays inside one line.
- Workspace options sheet (`mobile/src/host-screen/workspace-options-sheet.tsx`, `workspace-option-controls.tsx:281-324`):
  - a Views section that switches among All, Needs you (with its count) and saved views, from `savedWorkspaceViews` read through `ui.get`
  - a Tags filter, which needs a new `WorkspaceViewOptionKey` and control
  - the note "Touch and hold a workspace to edit its tags" (`workspace-options-copy.ts`; FAB-188 replaced "Create and edit tags on desktop")

  The phone's active view lives in local phone state (`MobileViewState`, `workspace-view-settings.ts:49-69`) and is never written to the host.

- Read schema: add the new `ui.get` fields with `salvagedOptional` (`mobile/src/host-screen/host-screen-reply-schema.ts:161+`).
- Archive: in the long-press sheet (`mobile/src/host-screen/host-screen-overlays.tsx:80-115`), add a new op `worktreeArchiveWrite` (`worktree.set {isArchived}`) in `host-screen-operations.ts`, modeled on `worktreePinWrite` (:97-105), with an optimistic caller in `use-host-worktree-actions.ts` copying `togglePin` (:99-127). Add the icon to the lucide mock in `host-screen-overlays.test.tsx`.
- Phone needs-you count: the same predicate as the desktop, computed from row facts (`smartTier`, `unread` with `unreadSource`, and `prChecks` if the row carries them). If rows lack check status, the phone counts waiting and unread only, which the spec allows ([Hosts, phone and CLI](logic.md#hosts-phone-and-cli)).

## Contracts and interfaces

Back-links: [Tags and views](logic.md#tags-and-views), [Lifecycle](logic.md#lifecycle).

- **`worktreeTag.list`** `{}` → `{tags: WorktreeTag[]}`, sorted by display name.
- **`worktreeTag.create`** `{name, color?}` → `{tag}`.
  - Error `tag_exists` if the normalized name is taken; the CLI treats this as success.
  - Error `invalid_tag_name` if the name is empty or over 40 chars after trim.
- **`worktreeTag.update`** `{name, newName?, color?}` → `{tag}`. A rename rewrites assignments in the same save. Renaming onto an existing normalized name merges the two, with the target keeping its color. Error `tag_not_found`.
- **`worktreeTag.delete`** `{name}` → `{removedFrom: number}`. Removes the tag from every assignment on this host. Deleting an unknown tag is a no-op success.
- **`worktree.set` / `folderWorkspace.update`** `addTags`/`removeTags`:
  - Names are matched by normalized name. Unknown names in `addTags` are created grey.
  - Applying is idempotent. The result row carries the final `tags`.
  - When the same name is in both lists, remove wins.
- **Archive**: `worktree.set {isArchived: true}` on a host advertising `worktree-archive-sleeps.v1` sleeps the worktree after persisting. A sleep failure returns `warnings: ['archive_sleep_failed']` with the flag kept. `isArchived: false` never wakes it.
- **Port block allocation**:
  - Blocks are 10 consecutive ports, aligned to multiples of 10 inside the host range, and never shared.
  - Allocation is idempotent per key.
  - On exhaustion, `allocate` returns null and creation adds the warning `port_range_exhausted` to the create result. Creation never fails for this.
  - `release` is called after a confirmed removal only, and the freed block can be reused.
- **Env**: when a block exists, `portBlockEnv(block)` returns exactly `{PORT, QUIRKY_PORT, CONDUCTOR_PORT}`, all set to `String(block.start)`. When there is no block it returns `{}`, and inherited values of these three keys are deleted from the spawn env so a parent's `PORT` doesn't leak in.
- **Unread source**: `unreadSource` is non-null only while `isUnread` is true. Raise precedence is `user` > `agent` > `bell`, and lower clears it.
- **Needs-you predicate**: one pure function, `needsYouReasons(facts: NeedsYouFacts) → NeedsYouReason[]`, in `src/shared/workspace-view/needs-you.ts` (shape under Data models). The desktop selector and the phone both build `NeedsYouFacts` from their own rows and call it. An empty array means the worktree doesn't need you. `checksFailing: undefined` means unknown and contributes nothing. Reason badges (SC-9) render only in the Needs you view: on the desktop card's title line after the tag chips (T3a mounts them through a `reasonBadges` prop on the card, and T3b keeps that prop), and on the phone row.
- **Pending tag catalog ops**:
  - The desktop records each rename, recolor and delete it fans out as `{op, name, newName?, color?, at}` in `pendingTagCatalogOps`.
  - When a host connects whose `worktreeTag.list` still contains the old name, the desktop replays the op there.
  - Ops older than 30 days are dropped. An op is applied at most once per host, with host ids recorded on the op.
- **Effective view state**: `resolveEffectiveWorkspaceView(windowViewId, persisted, drafts) → {filters, groupBy, sortBy, isChanged, canSave}`. On All, `canSave` is false, `isChanged` is true exactly when a filter is active, and `groupBy`/`sortBy` are always the persisted values.

## Data models / schemas

SCHEMA: `src/shared/worktree-tags/worktree-tag-types.ts`

```
WorktreeTagColor = 'red' | 'orange' | 'amber' | 'green' | 'teal' | 'blue' | 'purple' | 'pink'   // null = grey
WorktreeTag = { name: string; color: WorktreeTagColor | null; createdAt: number }
normalizeTagName(name) = name.trim().normalize('NFC').toLocaleLowerCase()   // identity key; display keeps original casing
TAG_NAME_MAX = 40
```

SCHEMA: additions to `WorktreeMeta`, `Worktree`, `FolderWorkspace`, `RuntimeWorktreePsSummary` and `WorkspaceRowSchema` (all optional on the wire; absent means the host doesn't support it, never "none")

```
tags?: string[]                                   // display names, host catalog casing, sorted
unreadSource?: 'agent' | 'user' | 'bell' | null
portBlock?: { start: number; size: 10 } | null
```

SCHEMA: `PersistedState` (host)

```
worktreeTags?: Record<normalizedName, WorktreeTag>
worktreePortBlocks?: Record<identityKeyOrFolderKey, { start: number; size: 10 }>
```

CONFIG: port range `41000`–`48999`, block size `10`, both constants in `src/main/ports/worktree-port-blocks.ts`.

SCHEMA: `PersistedUIState` additions

```
savedWorkspaceViews: SavedWorkspaceView[]          // default []
workspaceTagFilter: string[]                        // default []; normalized names
pendingTagCatalogOps: PendingTagCatalogOp[]          // default []; pairing-local
SavedWorkspaceView = { id: string; name: string /* ≤60 */; starred: boolean;
  filters: WorkspaceRowFilters & { tags: string[] }; groupBy: WorkspaceGroupBy; sortBy: WorkspaceSortBy; createdAt: number }
hiddenBuiltinViews?: Array<'needs-you'>              // Needs you hidden from the strip
```

SCHEMA: `src/shared/workspace-view/needs-you.ts`

```
NeedsYouReason = 'waiting' | 'unread' | 'checks-failing'
NeedsYouFacts = { smartTier?: 'needs-you' | 'done' | 'working'; hasPermissionRequest: boolean; hasPendingAsk: boolean;
  isUnread: boolean; unreadSource?: 'agent' | 'user' | 'bell' | null; checksFailing?: boolean; errored: boolean }
NeedsYouEntry = { reasons: NeedsYouReason[]; errored: boolean }
```

CONFIG: global setting `worktreeCardLayout: 'detailed' | 'compact' | 'auto'`, default derived from `compactWorktreeCards` on first read.

## DO-NOT-CHANGE fences

- `src/main/ipc/worktrees/removal/**` and `src/main/runtime/workspaces/workspace-removal.ts`: no change beyond the `release` call after a confirmed removal. The removal safety checks are load-bearing (the logic spec's cleanup insight).
- `workspace-cleanup` candidate rules (`src/shared/workspace-cleanup.ts:7-8`, `:244-259`): wording changes only. The 7-day and 30-day rules are the ones the logic spec cites.
- `src/shared/protocol-version.ts` `RUNTIME_PROTOCOL_VERSION`: don't bump it. New methods and optional fields don't need it (remote-wire-compatibility.md).
- Sleep semantics (`sleepManagedWorktree`, `WorkspaceSleepMenuItems`): unchanged, per the logic spec's non-goals.
- `mobile/rpc-foundation/goldens/**`: no hand edits. Re-record only with `pnpm --dir mobile run rpc:record` when a scenario genuinely changes, and confirm the scope with `rpc:diff`.
- The New Workspace composer (`components/new-workspace/**`) and the status board (`WorkspaceKanban*`): out of scope.

## Always / Ask / Never

**Always**

- Write every new wire field as optional.
- Use non-strict readers that keep absent distinct from empty.
- Gate every new client behavior on its capability, treating the local host as always supported.
- Put every new UI string through `translate` with `_one`/`_other` plurals. Fork-style feature folders get their own `locales/`, registered in `fork-localization-catalogs.ts`.
- Use tokens from `main.css`. Never use raw hex.
- Give every color an accompanying shape or label.
- Keep the feed path compiling, with the new fields carried.

**Ask** (resolve from the repo, or Tier 2)

- Whether `worktree.ps` rows can carry a check status for the phone without a new fetch. If they can't, the phone passes `checksFailing: undefined`, as the facts contract allows.

**Never**

- Send `tag` as a `worktree.list` param.
- Write `groupBy: 'tag'` to a host that hasn't advertised `worktree-tags.v1`.
- Let a bell-only unread reach the Needs-you count.
- Collapse an absent `tags` to `[]` when reading an older host.
- Hand-edit generated catalogs or goldens.

## Cross-cutting

- **Mixed versions.** Older hosts:
  - report no `tags`, `portBlock` or `unreadSource`
  - reject `worktreeTag.*` with `method_not_found` (phones may see `forbidden`; treat both as absent)
  - strip `addTags`/`removeTags` silently. The client must not offer tagging on those rows, which is the capability check.
- **Security.** Tag names are rendered as text, never HTML. The tag commands are classified with the `worktree.` legacy classification. Port env carries no secrets.
- **Migration.** None needed. All new keys default empty. Existing worktrees get port blocks lazily.
- **Rollback.** An older build ignores the new `PersistedState` and `PersistedUIState` keys (`persisted-state-types.ts:64-70` round-trips unknown keys). Port env simply stops being set.

## Testing strategy

Back-link: [Behavior and scenarios](logic.md#behavior-and-scenarios).

Add a test only where it guards a contract above. Follow `docs/reference/test-antipatterns.md`, and add no tests for their own sake.

- **T1**
  - `worktree-tag-persistence` unit tests: normalize, create, rename-merge, delete-cascade, assignment idempotence.
  - Port-block allocator: alignment, exhaustion, idempotence, release.
  - `worktree.set` archive-sleeps and `addTags` cases, extending `src/main/runtime/rpc/methods/worktree.test.ts`.
  - Unread-source precedence, extending the attention-slice tests.
  - `public-method-coverage.test.ts` and `mobile-rpc-allowlist.test.ts`.
- **T2**: extend `src/cli/index-worktree-set.test.ts` and `index-worktree-selector-resolution.test.ts`, add `src/cli/index-tag.test.ts` (copy `index-reference.test.ts`), and keep `cli-command-names-parity.test.ts` and `handler-group-manifest.test.ts` green.
- **T3a**:
  - tag grouping in `worktree-grouping` tests
  - the tag filter in `workspace-row-filters.test.ts`
  - `resolveEffectiveWorkspaceView` unit tests
  - `needsYouReasons` unit tests (the bell excluded, an unknown source counted, checks failing)
  - the ui-state schema parity checks
- **T3b**: `TagChipRow` fold logic, the Auto layout priority fit as a pure function, and the status shape map.
- **T4**: extend `workspace-list-sections.test.ts`, `workspace-options-sheet.test.tsx`, `host-screen-overlays.test.tsx` and `host-screen-reply-schema.test.ts`.
- **Acceptance per task:**
  - the scoped typecheck (`pnpm typecheck:node`, `:web`, `:cli`, or `cd mobile && pnpm typecheck`)
  - `pnpm run check:code-quality:changed`
  - `oxlint` on changed files
  - the task's own test files through the sandbox runner (`node config/scripts/run-sandboxed-test-shards.mjs --shards=1 -- <files>`)

  PR CI runs the full suite.

- **Final:** every logic-spec scenario is replayed in the real app, per AGENTS.md's Electron UI Validation. Launch it in the background with `QUIRKY_BACKGROUND_LAUNCH=1`, drive it with the `$electron` skill and Playwright CDP screenshots of the hidden renderer, and use the `tests/e2e` harness helpers for an isolated profile. Take a screenshot per scenario and match it against [Screens](logic.md#screens).

## Non-goals

These are the logic spec's [Scope and non-goals](logic.md#scope-and-non-goals) and [Deferred ideas](logic.md#deferred-ideas). Beyond them, this spec does not cover:

- a server-side tag filter on `worktree.list`
- per-window persisted views across app restarts (the active view survives reloads, not relaunches)
- a phone-side check-status fetch
