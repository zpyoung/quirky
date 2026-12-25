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

/** Shown with the tag filter. */
export const WORKSPACE_TAGS_EDIT_NOTE = 'Touch and hold a workspace to edit its tags'

/** Shown under Auto: the other layouts are shared with the desktop, this one is not. */
export const PHONE_AUTO_CARD_LAYOUT_NOTE =
  'On this phone only. Shows details on your top workspaces while the list fits.'

/** Why: the desktop owes a rename or delete to every server, and only it remembers what is owed. */
export const TAG_RENAME_DESKTOP_NOTE = 'Rename or delete tags on desktop.'
export const TAG_STILL_SENDING_NOTE = 'Saving'
export const TAG_EDITS_OFFLINE_NOTE =
  'Not connected. Changes save on reconnect if the app stays open.'

/** A view name field and its save, worded as the desktop's dialog. */
export const SAVE_VIEW_TITLE = 'Save view'
export const SAVE_VIEW_NOTE =
  'Saves the filters, grouping and sort showing now. Card layout stays as it is.'
export const SAVE_AS_NEW_VIEW_LABEL = 'Save as new view'
export const REVERT_VIEW_LABEL = 'Revert changes'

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
