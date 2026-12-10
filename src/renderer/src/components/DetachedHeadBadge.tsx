import React from 'react'
import { GitCommitHorizontal, ScanFace } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { WorktreeGitIdentityDisplay } from '../../../shared/worktree/git-identity-display'

type DetachedHeadDisplay = Extract<WorktreeGitIdentityDisplay, { kind: 'detached' }>

type DetachedHeadBadgeProps = {
  display: DetachedHeadDisplay
  variant?: 'icon' | 'badge'
  side?: React.ComponentProps<typeof TooltipContent>['side']
  className?: string
  tabIndex?: number
}

export function DetachedHeadBadge({
  display,
  variant = 'badge',
  side = 'right',
  className,
  tabIndex
}: DetachedHeadBadgeProps): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {variant === 'icon' ? (
          <span
            role="img"
            aria-label={display.tooltip}
            tabIndex={tabIndex}
            className={cn(
              'inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground',
              className
            )}
          >
            <ScanFace className="size-3.5" aria-hidden />
          </span>
        ) : (
          <Badge
            variant="outline"
            aria-label={display.tooltip}
            tabIndex={tabIndex}
            className={cn(
              'h-[18px] shrink-0 gap-1 rounded px-1.5 text-[10px] font-medium leading-none',
              'border-[color:color-mix(in_srgb,var(--git-decoration-modified)_30%,transparent)] bg-[color:color-mix(in_srgb,var(--git-decoration-modified)_8%,transparent)] text-[color:var(--git-decoration-modified)]',
              className
            )}
          >
            <GitCommitHorizontal className="size-2.5" />
            <span className="min-w-0 truncate">{display.sourceControlLabel}</span>
          </Badge>
        )}
      </TooltipTrigger>
      <TooltipContent side={side} sideOffset={8}>
        {display.tooltip}
      </TooltipContent>
    </Tooltip>
  )
}
