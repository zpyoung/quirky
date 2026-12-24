import { Check, Ellipsis, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { DOCK_SLOTS } from './dock-layout'
import { railItemAriaLabel, type RailPageItem, type RailToolItem } from './rail-items'
import type { RailsProps } from './AppRails'

export function RailMore({
  foldedTools,
  foldedPages,
  hiddenTools,
  hiddenPages,
  visiblePages,
  activePage,
  open,
  groups,
  dispatch,
  selectTool,
  selectPage
}: Pick<
  RailsProps,
  | 'hiddenTools'
  | 'hiddenPages'
  | 'visiblePages'
  | 'activePage'
  | 'open'
  | 'groups'
  | 'dispatch'
  | 'selectTool'
  | 'selectPage'
> & {
  foldedTools: readonly RailToolItem[]
  foldedPages: readonly RailPageItem[]
}) {
  const hasFolded = foldedTools.length > 0 || foldedPages.length > 0
  const allTools = DOCK_SLOTS.flatMap((slot) => groups[slot])
  // a tool that is folded or hidden has no button of its own to show its failure
  const failed = [...foldedTools, ...hiddenTools].some((tool) => tool.failed)
  const label = railItemAriaLabel({
    icon: Ellipsis,
    label: translate('appRail.more', 'More'),
    failed
  })
  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="relative text-muted-foreground"
              aria-label={label}
            >
              <Ellipsis />
              {hasFolded || failed ? (
                <span
                  className={cn(
                    'absolute right-1 top-1 size-1.5 rounded-full',
                    failed ? 'bg-destructive' : 'bg-primary'
                  )}
                  data-rail-folded-dot=""
                />
              ) : null}
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="right">{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="right" align="start" sideOffset={6} className="min-w-52">
        {hasFolded ? (
          <>
            <DropdownMenuLabel>
              {translate('appRail.folded', 'Folded (window too short)')}
            </DropdownMenuLabel>
            {foldedPages.map(({ id, icon: Icon, label: itemLabel }) => (
              <DropdownMenuItem
                key={`page-${id}`}
                aria-current={activePage === id ? 'page' : undefined}
                onSelect={() => selectPage(id)}
              >
                <Icon />
                {itemLabel}
                {activePage === id ? <Check className="ml-auto" /> : null}
              </DropdownMenuItem>
            ))}
            {foldedTools.map(({ id, icon: Icon, label: itemLabel }) => {
              const slot = DOCK_SLOTS.find((candidate) =>
                groups[candidate].some((item) => item.id === id)
              )
              return slot ? (
                <DropdownMenuItem key={`tool-${id}`} onSelect={() => selectTool(id, slot)}>
                  <Icon />
                  {itemLabel}
                  {open[slot] === id ? <Check className="ml-auto" /> : null}
                </DropdownMenuItem>
              ) : null
            })}
            <DropdownMenuSeparator />
          </>
        ) : null}
        {hiddenTools.length > 0 || hiddenPages.length > 0 ? (
          <>
            <DropdownMenuLabel>{translate('appRail.hidden', 'Hidden')}</DropdownMenuLabel>
            {hiddenTools.map(({ id, icon: Icon, label: itemLabel }) => (
              <DropdownMenuCheckboxItem
                key={`tool-${id}`}
                checked={false}
                onCheckedChange={() => dispatch({ type: 'tool-visibility', id, hidden: false })}
              >
                <Icon className="size-3.5" />
                {itemLabel}
              </DropdownMenuCheckboxItem>
            ))}
            {hiddenPages.map(({ id, icon: Icon, label: itemLabel }) => (
              <DropdownMenuCheckboxItem
                key={`page-${id}`}
                checked={false}
                onCheckedChange={() => dispatch({ type: 'page-visibility', id, hidden: false })}
              >
                <Icon className="size-3.5" />
                {itemLabel}
              </DropdownMenuCheckboxItem>
            ))}
            <DropdownMenuSeparator />
          </>
        ) : null}
        {allTools.length > 0 ? (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              {translate('appRail.showTools', 'Show tools')}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {allTools.map(({ id, label: itemLabel }) => (
                <DropdownMenuCheckboxItem
                  key={id}
                  checked
                  onCheckedChange={() => dispatch({ type: 'tool-visibility', id, hidden: true })}
                >
                  {itemLabel}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ) : null}
        {visiblePages.length > 0 ? (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              {translate('appRail.showPages', 'Show pages')}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {visiblePages.map(({ id, label: itemLabel }) => (
                <DropdownMenuCheckboxItem
                  key={id}
                  checked
                  onCheckedChange={() => dispatch({ type: 'page-visibility', id, hidden: true })}
                >
                  {itemLabel}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => dispatch({ type: 'reset' })}>
          <RotateCcw />
          {translate('appRail.reset', 'Reset layout')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
