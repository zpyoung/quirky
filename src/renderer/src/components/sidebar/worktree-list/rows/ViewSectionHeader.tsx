import React from 'react'
import { Ellipsis } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import type { GroupHeaderRow } from '../../../../../../shared/sidebar-list/row-types'
import type { ViewSectionProblem } from '../../../../../../shared/workspace-view/workspace-view-sections'
import { REPO_HEADER_ACTION_BUTTON_CLASS } from '../../repo-header-action-button-class'
import {
  removeViewSection,
  switchWorkspaceView
} from '../../workspace-views/workspace-view-actions'
import {
  handleRepoHeaderActionPointerDown,
  stopRepoHeaderKeyboardToggle,
  stopRepoHeaderMenuEvent
} from './header-event-guards'

type ViewSection = NonNullable<GroupHeaderRow['viewSection']>

function viewSectionNoteText(problem: ViewSectionProblem | null, count: number): string | null {
  if (problem?.kind === 'view-deleted') {
    return translate('auto.components.sidebar.ViewSectionHeader.viewDeleted', 'View deleted')
  }
  if (problem?.kind === 'tags-deleted') {
    const names = problem.tags.join(', ')
    return problem.tags.length === 1
      ? translate(
          'auto.components.sidebar.ViewSectionHeader.tagsDeleted_one',
          'Tag deleted: {{names}}',
          { names }
        )
      : translate(
          'auto.components.sidebar.ViewSectionHeader.tagsDeleted_other',
          'Tags deleted: {{names}}',
          { names }
        )
  }
  return count === 0
    ? translate('auto.components.sidebar.ViewSectionHeader.noMatches', 'No matches')
    : null
}

/** Says why a saved view's section is empty or matches less than it was set up to. */
export function ViewSectionNote({
  viewSection,
  count
}: {
  viewSection: ViewSection
  count: number
}): React.JSX.Element | null {
  const note = viewSectionNoteText(viewSection.problem, count)
  return note ? (
    <span
      className="min-w-0 shrink truncate text-[11px] text-muted-foreground"
      data-view-section-note=""
    >
      {note}
    </span>
  ) : null
}

export function ViewSectionHeaderMenu({
  viewSection,
  label
}: {
  viewSection: ViewSection
  label: string
}): React.JSX.Element {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className={REPO_HEADER_ACTION_BUTTON_CLASS}
          data-repo-header-action=""
          aria-label={translate(
            'auto.components.sidebar.ViewSectionHeader.actions',
            'Section actions for {{name}}',
            { name: label }
          )}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={stopRepoHeaderKeyboardToggle}
          onPointerDown={handleRepoHeaderActionPointerDown}
        >
          <Ellipsis className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        side="bottom"
        sideOffset={6}
        // Why: Radix portals bubble through the header, which would toggle the section.
        onPointerDown={stopRepoHeaderMenuEvent}
        onMouseDown={stopRepoHeaderMenuEvent}
        onPointerUp={stopRepoHeaderMenuEvent}
        onMouseUp={stopRepoHeaderMenuEvent}
        onClick={stopRepoHeaderMenuEvent}
        onKeyDown={stopRepoHeaderMenuEvent}
      >
        {viewSection.problem?.kind === 'view-deleted' ? null : (
          <DropdownMenuItem onSelect={() => switchWorkspaceView(viewSection.viewId)}>
            {translate('auto.components.sidebar.ViewSectionHeader.openView', 'Open view')}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => removeViewSection(viewSection.viewId)}>
          {translate('auto.components.sidebar.ViewSectionHeader.remove', 'Remove section')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
