import React, { useCallback, useState } from 'react'
import { ListFilter, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { formatActiveFilterBadge } from '../../../../shared/workspace-view/workspace-row-filters'
import { LockedViewMenuButton } from './LockedViewMenuButton'
import { OptionsFilterCountBadge } from './options-filter-count-badge'
import { WorkspaceOptionsMenuItems } from './workspace-options-menu-items'
import { useViewFilterCount } from './workspace-views/use-view-filter-count'
import { useWorkspaceViewEditor } from './workspace-views/use-workspace-view-editor'
import type { WorkspaceViewMenu } from '../../../../shared/workspace-view/workspace-view-options'

type WorkspaceViewMenuProps = {
  preserveWorkspaceBoardOpen?: boolean
  onMenuOpenChange?: (open: boolean) => void
}

function WorkspaceViewMenuButton({
  menu,
  preserveWorkspaceBoardOpen = false,
  onMenuOpenChange
}: WorkspaceViewMenuProps & { menu: WorkspaceViewMenu }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const editor = useWorkspaceViewEditor()
  const filterCount = useViewFilterCount(editor)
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
    return <LockedViewMenuButton menu={menu} label={label} />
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
