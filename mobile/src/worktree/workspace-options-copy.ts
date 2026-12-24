import type { NeedsYouReason } from '../../../src/shared/workspace-view/needs-you'
import {
  formatActiveFilterBadge,
  formatActiveFilterLabel
} from '../../../src/shared/workspace-view/workspace-row-filters'

/** The desktop's name for the control that opens these options, and for the options themselves. */
export const WORKSPACE_OPTIONS_TITLE = 'Workspace options'

/** The chip's corner badge, capped as on the desktop; null with no active filter. */
export function workspaceOptionsBadgeText(activeFilterCount: number): string | null {
  return activeFilterCount > 0 ? formatActiveFilterBadge(activeFilterCount) : null
}

/** The desktop trigger's accessibility label, word for word. */
export function workspaceOptionsAccessibilityLabel(activeFilterCount: number): string {
  return activeFilterCount > 0
    ? `${WORKSPACE_OPTIONS_TITLE} (${formatActiveFilterLabel(activeFilterCount)} active)`
    : WORKSPACE_OPTIONS_TITLE
}

// Why: the host may be headless, so the note can't promise a desktop sidebar.
export const WORKSPACE_VIEW_SHARED_NOTE = 'Synced across your devices'

/** Shown with the tag filter: the phone reads tags and filters by them, nothing more. */
export const WORKSPACE_TAGS_DESKTOP_NOTE = 'Create and edit tags on desktop'

export const NEEDS_YOU_REASON_LABELS: Record<NeedsYouReason, string> = {
  waiting: 'Waiting on you',
  unread: 'Unread',
  'checks-failing': 'Checks failing'
}

export const WORKSPACE_VIEWS_LABEL = 'Views'
export const ALL_VIEW_LABEL = 'All'
export const NEEDS_YOU_VIEW_LABEL = 'Attention'
export const NOTHING_NEEDS_YOU_TEXT = 'Nothing needs attention'
export const SHOW_ALL_WORKTREES_LABEL = 'Show all worktrees'
