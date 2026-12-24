import React from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import { attentionToneClassName } from './attention-tone'
import { useNeedsYouSummary } from './use-needs-you'

export function needsYouTooltip(count: number, erroredCount: number): string {
  if (erroredCount > 0) {
    return count === 1
      ? translate(
          'auto.components.sidebar.NeedsYouToggleBadge.errored_one',
          '{{count}} worktree needs attention, {{erroredCount}} errored',
          { count, erroredCount }
        )
      : translate(
          'auto.components.sidebar.NeedsYouToggleBadge.errored_other',
          '{{count}} worktrees need attention, {{erroredCount}} errored',
          { count, erroredCount }
        )
  }
  return count === 1
    ? translate(
        'auto.components.sidebar.NeedsYouToggleBadge.quiet_one',
        '{{count}} worktree needs attention',
        { count }
      )
    : translate(
        'auto.components.sidebar.NeedsYouToggleBadge.quiet_other',
        '{{count}} worktrees need attention',
        { count }
      )
}

/** The Needs you count beside the titlebar's sidebar toggle; only while the sidebar is collapsed. */
export function NeedsYouToggleBadge(): React.JSX.Element | null {
  const sidebarOpen = useAppStore((s) => s.sidebarOpen)
  const toggleSidebar = useAppStore((s) => s.toggleSidebar)
  const { count, erroredCount } = useNeedsYouSummary()
  if (sidebarOpen || count === 0) {
    return null
  }
  const label = needsYouTooltip(count, erroredCount)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="sidebar-toggle"
          aria-label={label}
          data-needs-you-toggle-badge=""
          data-tone={erroredCount > 0 ? 'red' : 'amber'}
          onClick={toggleSidebar}
        >
          <span
            className={cn(
              'inline-flex h-4 min-w-4 items-center justify-center rounded-full border px-1 text-[10px] leading-none font-medium tabular-nums',
              attentionToneClassName(erroredCount > 0 ? 'red' : 'amber')
            )}
          >
            {count}
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
