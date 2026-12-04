import { CheckCheck, GitMerge } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { FilterToggleRow } from '../FilterToggleRow'
import type { ActivityFiltersEditor } from '../fork-workspace-activity-window/WorkspaceActivityWindowControl'

export function WorkspaceReviewFilterRows({ editor }: { editor: ActivityFiltersEditor }) {
  const { hideCompletedReviewWorkspaces, hidePassingCheckWorkspaces } = editor.activityFilters

  return (
    <>
      <FilterToggleRow
        icon={<GitMerge className="size-3.5" />}
        label={translate(
          'auto.components.sidebar.WorkspaceReviewFilterRows.hideCompleted',
          'Hide merged/closed reviews'
        )}
        checked={hideCompletedReviewWorkspaces}
        onChange={(hide) => editor.patchActivityFilters({ hideCompletedReviewWorkspaces: hide })}
      />
      <FilterToggleRow
        icon={<CheckCheck className="size-3.5" />}
        label={translate(
          'auto.components.sidebar.WorkspaceReviewFilterRows.hidePassing',
          'Hide passing checks'
        )}
        checked={hidePassingCheckWorkspaces}
        onChange={(hide) => editor.patchActivityFilters({ hidePassingCheckWorkspaces: hide })}
      />
    </>
  )
}
