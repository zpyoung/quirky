import React from 'react'
import { ListFilter, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import type { WorkspaceViewMenu } from '../../../../shared/workspace-view/workspace-view-options'

/** The Display or Filter button while Attention shows, which takes no edits. */
export function LockedViewMenuButton({
  menu,
  label,
  tooltipSide = 'bottom'
}: {
  menu: WorkspaceViewMenu
  label: string
  tooltipSide?: React.ComponentProps<typeof TooltipContent>['side']
}): React.JSX.Element {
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
            {menu === 'filter' ? (
              <ListFilter className="size-3.5" strokeWidth={2.25} />
            ) : (
              <SlidersHorizontal className="size-3.5" strokeWidth={2.25} />
            )}
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent side={tooltipSide} sideOffset={6}>
        {translate(
          'auto.components.sidebar.SidebarWorkspaceViewMenus.needsYouFixed',
          'Attention is built in. Switch to All or a saved view to change this.'
        )}
      </TooltipContent>
    </Tooltip>
  )
}
