import type { ReactNode } from 'react'
import { RailPageHeader } from '@/components/rail-page/RailPage'
import { useRailPageMode } from '@/components/rail-page/rail-page-mode'
import { BookOpen, MoreHorizontal, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { skillCountLabel } from './skill-display-labels'
import { SKILLS_PAGE_COLUMN } from './skills-page-column'
import { SkillsSourcesPopover } from './SkillsSourcesPopover'
import type { SkillSourceInventoryEntry } from './skill-source-inventory'

export function SkillsPageHeader({
  skillCount,
  refreshAction,
  sourceEntries,
  scannedSourceCount,
  hostLabel,
  onClose,
  deleteSupported,
  deleteUnsupportedReason,
  onStartDelete
}: {
  skillCount: number | null
  refreshAction?: ReactNode
  sourceEntries: readonly SkillSourceInventoryEntry[]
  scannedSourceCount: number
  hostLabel: string | null
  onClose: () => void
  /** False while the target is unresolved or the host predates the delete
   *  capability, so the entry disables with a reason rather than routing a
   *  request nothing on that host answers. */
  deleteSupported: boolean
  deleteUnsupportedReason: string | null
  onStartDelete: () => void
}): React.JSX.Element {
  const railPage = useRailPageMode()
  const sources =
    sourceEntries.length > 0 ? (
      <SkillsSourcesPopover entries={sourceEntries} scannedCount={scannedSourceCount} />
    ) : null
  const actions = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={translate('auto.components.skills.SkillsPage.moreActions', 'More actions')}
        >
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="pointer-events-auto block">
              <DropdownMenuItem
                variant="destructive"
                disabled={!deleteSupported}
                onSelect={onStartDelete}
              >
                <Trash2 />
                {translate('auto.components.skills.SkillsPage.deleteSkills', 'Delete skills…')}
              </DropdownMenuItem>
            </span>
          </TooltipTrigger>
          {deleteSupported || !deleteUnsupportedReason ? null : (
            <TooltipContent side="left" sideOffset={4}>
              {deleteUnsupportedReason}
            </TooltipContent>
          )}
        </Tooltip>
      </DropdownMenuContent>
    </DropdownMenu>
  )
  const title = translate('auto.components.skills.SkillsPage.f43ad6edf3', 'Skills')
  if (railPage) {
    return (
      <RailPageHeader
        title={title}
        count={skillCount}
        meta={hostLabel}
        actions={
          <>
            {refreshAction}
            {actions}
          </>
        }
      >
        {sources}
      </RailPageHeader>
    )
  }
  return (
    <header className="shrink-0 border-b border-border">
      <div className={cn(SKILLS_PAGE_COLUMN, 'flex items-center gap-2 py-3')}>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="size-7 shrink-0 rounded-full"
              onClick={onClose}
              aria-label={translate(
                'auto.components.skills.SkillsPage.closeSkills',
                'Close skills'
              )}
            >
              <X className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {translate('auto.components.skills.SkillsPage.closeTooltip', 'Close · Esc')}
          </TooltipContent>
        </Tooltip>
        <div className="mx-1 h-5 w-px bg-border/50" aria-hidden />
        <BookOpen className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-semibold">{title}</h1>
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            {skillCount != null ? (
              <span className="shrink-0">{skillCountLabel(skillCount)}</span>
            ) : null}
            {sources ? (
              <>
                <span aria-hidden>·</span>
                {sources}
              </>
            ) : null}
            {hostLabel ? (
              <>
                <span aria-hidden>·</span>
                <span className="truncate">{hostLabel}</span>
              </>
            ) : null}
          </div>
        </div>
        {actions}
      </div>
    </header>
  )
}
