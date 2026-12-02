import React, { useCallback, useMemo, useState } from 'react'
import { ListFilter, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { useShallow } from 'zustand/react/shallow'
import {
  countActiveWorkspaceFilters,
  formatActiveFilterBadge
} from '../../../../shared/workspace-view/workspace-row-filters'
import { selectSidebarFilterState } from './sidebar-filter-actions'
import { getForkOnlyFilterCount } from './fork-workspace-activity-window/workspace-filter-chrome'
import { OptionsFilterCountBadge } from './options-filter-count-badge'
import { WorkspaceOptionsMenuItems } from './workspace-options-menu-items'
import {
  useWorkspaceViewEditor,
  type WorkspaceViewEditor
} from './workspace-views/use-workspace-view-editor'
import type { WorkspaceViewMenu } from '../../../../shared/workspace-view/workspace-view-options'

type WorkspaceViewMenuProps = {
  preserveWorkspaceBoardOpen?: boolean
  onMenuOpenChange?: (open: boolean) => void
}

function disabledTooltip(): string {
  return translate(
    'auto.components.sidebar.SidebarWorkspaceViewMenus.needsYouFixed',
    'Needs you is built in. Switch to All or a saved view to change this.'
  )
}

/** The Filter button's active count, from the filters the window is showing. */
function useFilterMenuCount(editor: WorkspaceViewEditor): number {
  const filterState = useAppStore(useShallow(selectSidebarFilterState))
  const repos = useAppStore((s) => s.repos)
  return useMemo(
    () =>
      editor.disabled
        ? 0
        : countActiveWorkspaceFilters(
            editor.filters,
            repos.map((repo) => repo.id)
          ) + getForkOnlyFilterCount(filterState),
    [editor.disabled, editor.filters, filterState, repos]
  )
}

function WorkspaceViewMenuButton({
  menu,
  preserveWorkspaceBoardOpen = false,
  onMenuOpenChange
}: WorkspaceViewMenuProps & { menu: WorkspaceViewMenu }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const editor = useWorkspaceViewEditor()
  const filterCount = useFilterMenuCount(editor)
  const isFilter = menu === 'filter'
  const label = isFilter
    ? filterCount > 0
      ? translate(
          'auto.components.sidebar.SidebarFilterMenu.activeLabel',
          'Filter ({{value0}} active)',
          { value0: formatActiveFilterBadge(filterCount) }
        )
      : translate('auto.components.sidebar.SidebarFilterMenu.label', 'Filter')
    : translate('auto.components.sidebar.SidebarDisplayMenu.label', 'Display')

  const handleOpenChange = useCallback(
    (next: boolean) => {
      setOpen(next)
      onMenuOpenChange?.(next)
    },
    [onMenuOpenChange]
  )

  if (editor.disabled) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex" data-view-menu-disabled={menu}>
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              disabled
              className="relative text-muted-foreground"
              aria-label={label}
            >
              {isFilter ? (
                <ListFilter className="size-3.5" strokeWidth={2.25} />
              ) : (
                <SlidersHorizontal className="size-3.5" strokeWidth={2.25} />
              )}
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {disabledTooltip()}
        </TooltipContent>
      </Tooltip>
    )
  }

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={handleOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              className="relative text-muted-foreground"
              aria-label={label}
              data-view-menu-trigger={menu}
              data-workspace-board-preserve-open={preserveWorkspaceBoardOpen ? '' : undefined}
            >
              {isFilter ? (
                <ListFilter className="size-3.5" strokeWidth={2.25} />
              ) : (
                <SlidersHorizontal className="size-3.5" strokeWidth={2.25} />
              )}
              {isFilter ? <OptionsFilterCountBadge count={filterCount} /> : null}
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        side="right"
        align="start"
        sideOffset={8}
        className="w-72 pb-2"
        data-workspace-board-preserve-open={preserveWorkspaceBoardOpen ? '' : undefined}
      >
        <WorkspaceOptionsMenuItems
          menu={menu}
          editor={editor}
          preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export const SidebarDisplayMenu = React.memo(function SidebarDisplayMenu(
  props: WorkspaceViewMenuProps
) {
  return <WorkspaceViewMenuButton {...props} menu="display" />
})

export const SidebarFilterMenu = React.memo(function SidebarFilterMenu(
  props: WorkspaceViewMenuProps
) {
  return <WorkspaceViewMenuButton {...props} menu="filter" />
})
