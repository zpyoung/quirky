import React from 'react'
import { X } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { useHostSupportsViewActivityFilters } from '@/store/slices/ui/ui-update-host-compat'
import { isWorkspaceViewActivityFiltersActive } from '../../../../../shared/fork-workspace-view-filters/workspace-view-activity-filters'
import {
  activeWorkspaceRowFilterKeys,
  type WorkspaceRowFilters
} from '../../../../../shared/workspace-view/workspace-row-filters'
import { normalizeTagName } from '../../../../../shared/worktree-tags/worktree-tag-types'
import { useMergedTagCatalog } from '../worktree-tags/tag-catalog-store'
import {
  clearOneWindowViewFilter as clearOneFilter,
  revertWindowView,
  saveWindowViewChanges,
  setWindowViewDraft
} from './workspace-view-actions'
import { useSaveViewDialogStore } from './use-save-view-dialog'
import { useWorkspaceViewEditor } from './use-workspace-view-editor'
import type { WindowWorkspaceView } from './workspace-view-state'

export type WorkspaceFilterLineCounts = {
  /** Rows the active filters hide, archived ones aside. */
  hiddenByFilters: number
  /** Archived rows hidden while Hide › Archived is on. */
  hiddenArchived: number
  /** Rows hidden by the activity window. */
  hiddenByActivityWindow: number
  /** Rows a tag filter skipped because their host reports no tags. */
  hostsWithoutTags: number
}

function FilterLineAction({
  onClick,
  disabled = false,
  children
}: {
  onClick: () => void
  disabled?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="rounded px-1 font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 disabled:hover:no-underline"
    >
      {children}
    </button>
  )
}

export function nonTagFilterLabel(key: keyof WorkspaceRowFilters): string {
  const section = 'auto.components.sidebar.SidebarWorkspaceFilterSection'
  switch (key) {
    case 'hideSleepingWorkspaces':
      return translate(`${section}.ed1611b65b`, 'Hide sleeping')
    case 'alwaysShowDefaultBranchWorkspace':
      return translate(
        'auto.components.sidebar.WorkspaceFilterLine.defaultBranchNotKept',
        'Default branch not kept'
      )
    case 'hideDefaultBranchWorkspace':
      return translate(`${section}.c3fa13dc2e`, 'Hide default branch')
    case 'hideAutomationGeneratedWorkspaces':
      return translate(`${section}.automationCreated`, 'Hide automation-created')
    case 'hideCliCreatedWorkspaces':
      return translate(`${section}.cliCreated`, 'Hide CLI-created')
    case 'hideDetachedHeadWorkspaces':
      return translate(`${section}.detachedHead`, 'Hide detached HEAD')
    case 'hideWorkspacesFromOtherDevices':
      return translate(`${section}.otherClients`, 'Hide other-client workspaces')
    case 'filterRepoIds':
      return translate('auto.components.sidebar.WorkspaceFilterLine.projects', 'Selected projects')
    case 'visibleHostIds':
      return translate('auto.components.sidebar.WorkspaceFilterLine.hosts', 'Selected hosts')
    case 'tags':
      return translate('auto.components.sidebar.WorkspaceFilterLine.tags', 'Tags')
  }
}

function removeTagFilter(view: WindowWorkspaceView, tagKey: string): void {
  const tags = view.filters.tags.filter((tag) => normalizeTagName(tag) !== tagKey)
  if (view.kind === 'saved') {
    setWindowViewDraft(view.viewId, {
      filters: { ...view.filters, tags },
      activityFilters: view.activityFilters,
      groupBy: view.groupBy,
      sortBy: view.sortBy
    })
    return
  }
  useAppStore.getState().setWorkspaceTagFilter(tags)
}

/**
 * The muted line above the list: what is filtered and how many rows that hides, what archived
 * and older hosts leave out, and, on a changed saved view, Save, Save as new and Revert.
 */
export function WorkspaceFilterLine({
  view,
  counts
}: {
  view: WindowWorkspaceView
  counts: WorkspaceFilterLineCounts
}): React.JSX.Element | null {
  const catalog = useMergedTagCatalog()
  const { patchActivityFilters } = useWorkspaceViewEditor()
  const openSaveDialog = useSaveViewDialogStore((s) => s.setOpen)
  const hostSupportsViewActivityFilters = useHostSupportsViewActivityFilters()
  if (view.kind === 'needs-you') {
    return null
  }
  const tagNameByKey = new Map(catalog.map((tag) => [tag.key, tag.name]))
  const filterKeys = activeWorkspaceRowFilterKeys(view.filters)
  const otherFilterKeys = filterKeys.filter((key) => key !== 'tags')
  const hasFilters = filterKeys.length > 0
  const activityFiltersLocked = !hostSupportsViewActivityFilters && view.kind === 'saved'
  const showArchived = !view.activityFilters.hideArchivedWorkspaces
  const hasAnyFilter = hasFilters || isWorkspaceViewActivityFiltersActive(view.activityFilters)
  const lines: React.ReactNode[] = []

  if (hasFilters) {
    lines.push(
      <div key="filters" className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <span>
          {translate('auto.components.sidebar.WorkspaceFilterLine.filtered', 'Filtered:')}
        </span>
        {view.filters.tags.map((tag) => {
          const key = normalizeTagName(tag)
          const name = tagNameByKey.get(key) ?? tag
          return (
            <button
              key={key}
              type="button"
              data-filter-chip="tag"
              aria-label={translate(
                'auto.components.sidebar.WorkspaceFilterLine.removeTag',
                'Remove tag filter {{name}}',
                { name }
              )}
              onClick={() => removeTagFilter(view, key)}
              className="inline-flex items-center gap-0.5 rounded-[4px] border border-border bg-muted px-1 text-[11px] text-foreground hover:bg-accent"
            >
              {translate('auto.components.sidebar.WorkspaceFilterLine.tagChip', 'tag: {{name}}', {
                name
              })}
              <X className="size-3" aria-hidden />
            </button>
          )
        })}
        {otherFilterKeys.map((key) => {
          const label = nonTagFilterLabel(key)
          return (
            <button
              key={key}
              type="button"
              data-filter-chip="other"
              data-filter-key={key}
              aria-label={translate(
                'auto.components.sidebar.WorkspaceFilterLine.removeFilter',
                'Remove filter {{name}}',
                { name: label }
              )}
              onClick={() => clearOneFilter(view, key)}
              className="inline-flex items-center gap-0.5 rounded-[4px] border border-border bg-muted px-1 text-[11px] text-foreground hover:bg-accent"
            >
              {label}
              <X className="size-3" aria-hidden />
            </button>
          )
        })}
        {counts.hiddenByFilters > 0 ? (
          <span>
            {translate('auto.components.sidebar.WorkspaceFilterLine.hidden', '· {{count}} hidden', {
              count: counts.hiddenByFilters
            })}
          </span>
        ) : null}
      </div>
    )
  }
  if (view.deletedTags.length > 0) {
    lines.push(
      <div key="deleted" data-filter-note="deleted-tag">
        {view.deletedTags.length === 1
          ? translate(
              'auto.components.sidebar.WorkspaceFilterLine.deletedTag_one',
              'The tag {{names}} no longer exists.',
              { names: view.deletedTags.join(', ') }
            )
          : translate(
              'auto.components.sidebar.WorkspaceFilterLine.deletedTag_other',
              'The tags {{names}} no longer exist.',
              { names: view.deletedTags.join(', ') }
            )}
      </div>
    )
  }
  if (counts.hostsWithoutTags > 0 && view.filters.tags.length > 0) {
    lines.push(
      <div key="older-host" data-filter-note="older-host">
        {translate(
          'auto.components.sidebar.WorkspaceFilterLine.olderHost',
          'Some hosts don’t support tags, so the tag filter skips their workspaces.'
        )}
      </div>
    )
  }
  if (counts.hiddenArchived > 0 && !showArchived) {
    lines.push(
      <div key="archived" data-filter-note="archived" className="flex items-center gap-1">
        <span>
          {translate(
            'auto.components.sidebar.WorkspaceFilterLine.archivedHidden',
            '{{count}} hidden: archived ·',
            { count: counts.hiddenArchived }
          )}
        </span>
        <FilterLineAction
          disabled={activityFiltersLocked}
          onClick={() => patchActivityFilters({ hideArchivedWorkspaces: false })}
        >
          {translate('auto.components.sidebar.WorkspaceFilterLine.show', 'Show')}
        </FilterLineAction>
      </div>
    )
  } else if (showArchived) {
    lines.push(
      <div key="archived-shown" data-filter-note="archived" className="flex items-center gap-1">
        <span>
          {translate(
            'auto.components.sidebar.WorkspaceFilterLine.archivedShown',
            'Showing archived ·'
          )}
        </span>
        <FilterLineAction
          disabled={activityFiltersLocked}
          onClick={() => patchActivityFilters({ hideArchivedWorkspaces: true })}
        >
          {translate('auto.components.sidebar.WorkspaceFilterLine.hide', 'Hide')}
        </FilterLineAction>
      </div>
    )
  }
  if (counts.hiddenByActivityWindow > 0) {
    lines.push(
      <div key="activity" data-filter-note="activity-window" className="flex items-center gap-1">
        <button
          type="button"
          disabled={activityFiltersLocked}
          onClick={() => patchActivityFilters({ activityWindow: 'all' })}
          className="text-left enabled:hover:text-foreground"
        >
          {translate(
            'auto.components.sidebar.WorkspaceActivityHiddenCountRow.hidden',
            '{{count}} workspaces hidden by activity window',
            { count: counts.hiddenByActivityWindow }
          )}
        </button>
      </div>
    )
  }
  if (view.kind === 'saved' && view.isChanged) {
    lines.push(
      <div key="changed" data-filter-note="changed" className="flex flex-wrap items-center gap-1">
        <span>
          {translate('auto.components.sidebar.WorkspaceFilterLine.changed', 'View changed ·')}
        </span>
        <FilterLineAction onClick={() => saveWindowViewChanges(view)}>
          {translate('auto.components.sidebar.WorkspaceFilterLine.saveChanges', 'Save')}
        </FilterLineAction>
        <FilterLineAction onClick={() => openSaveDialog(true)}>
          {translate('auto.components.sidebar.WorkspaceFilterLine.saveAsNew', 'Save as new')}
        </FilterLineAction>
        <FilterLineAction onClick={() => revertWindowView(view)}>
          {translate('auto.components.sidebar.WorkspaceFilterLine.revert', 'Revert')}
        </FilterLineAction>
      </div>
    )
  } else if (view.kind === 'all' && hasAnyFilter) {
    lines.push(
      <div
        key="all-actions"
        data-filter-note="all-actions"
        className="flex flex-wrap items-center gap-1"
      >
        <FilterLineAction onClick={() => openSaveDialog(true)}>
          {translate('auto.components.sidebar.WorkspaceFilterLine.saveAsNew', 'Save as new')}
        </FilterLineAction>
        <FilterLineAction onClick={() => revertWindowView(view)}>
          {translate('auto.components.sidebar.WorkspaceFilterLine.revert', 'Revert')}
        </FilterLineAction>
      </div>
    )
  }
  if (lines.length === 0) {
    return null
  }
  return (
    <div
      data-workspace-filter-line=""
      className="flex shrink-0 flex-col gap-1 px-3 py-1.5 text-[11px] leading-4 text-muted-foreground"
    >
      {lines}
    </div>
  )
}
