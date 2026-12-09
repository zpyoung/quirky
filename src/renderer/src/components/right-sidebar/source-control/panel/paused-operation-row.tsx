import { MoreHorizontal, Sparkles, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import type { GitPausedOperationKind } from '../../../../../../shared/git-paused-operation'

const OPERATION_LABELS = {
  merge: ['Merge paused', 'Complete merge', 'Abort merge'],
  rebase: ['Rebase paused', 'Continue rebase', 'Abort rebase'],
  'cherry-pick': ['Cherry-pick paused', 'Continue cherry-pick', 'Abort cherry-pick']
} satisfies Record<GitPausedOperationKind, [string, string, string]>

export function PausedOperationRow({
  operation,
  unresolvedCount,
  canContinue,
  busy,
  onReview,
  onContinue,
  onAbort,
  onResolveWithAi
}: {
  operation: GitPausedOperationKind
  unresolvedCount: number
  canContinue: boolean
  busy: boolean
  onReview: () => void
  onContinue: () => void
  onAbort: () => void
  onResolveWithAi?: () => void
}) {
  const [label, continueLabel, abortLabel] = OPERATION_LABELS[operation]
  return (
    <div className="flex min-w-0 items-center justify-between gap-1 rounded-md border border-status-warning-border bg-status-warning-background px-2 py-1 text-status-warning-foreground">
      <div className="flex min-w-0 items-center gap-1.5" aria-live="polite">
        <TriangleAlert className="size-3.5 shrink-0" />
        <div className="min-w-0 text-xs">
          <div className="truncate font-medium">{label}</div>
          {unresolvedCount > 0 ? (
            <div className="text-2xs">{unresolvedCount} unresolved</div>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <Button
          type="button"
          size="xs"
          disabled={busy || (unresolvedCount === 0 && !canContinue)}
          onClick={unresolvedCount > 0 ? onReview : onContinue}
        >
          {unresolvedCount > 0
            ? translate(
                'auto.components.right.sidebar.SourceControl.27a50fe970',
                'Review conflicts'
              )
            : continueLabel}
        </Button>
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Paused operation actions"
                >
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>Paused operation actions</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end">
            {onResolveWithAi && (
              <DropdownMenuItem disabled={busy} onSelect={onResolveWithAi}>
                <Sparkles />
                {translate(
                  'auto.components.right.sidebar.SourceControl.f6cb48b6fe',
                  'Resolve with AI'
                )}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem disabled={busy} onSelect={onAbort}>
              {abortLabel}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}
