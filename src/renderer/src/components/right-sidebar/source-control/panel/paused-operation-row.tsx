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
import type { GitConflictOperation } from '../../../../../../shared/git-status-types'
import { pausedOperationCopy } from '../sync/paused-operation-copy'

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
  operation: Exclude<GitConflictOperation, 'unknown'>
  unresolvedCount: number
  canContinue: boolean
  busy: boolean
  onReview: () => void
  onContinue: () => void
  onAbort: () => void
  onResolveWithAi?: () => void
}) {
  const copy =
    operation === 'bisect' || operation === 'sequencer' ? null : pausedOperationCopy(operation)
  const reviewLabel = translate('scmPaused.reviewConflicts', 'Review conflicts')
  const menuLabel = translate('scmPaused.actions', 'Paused operation actions')
  const label =
    copy?.label ??
    (operation === 'bisect'
      ? translate('scmPaused.bisectInProgress', 'Bisect in progress')
      : translate('scmPaused.sequencerInProgress', 'Git sequence in progress'))
  const hint =
    operation === 'bisect'
      ? translate('scmPaused.bisectHint', 'Run git bisect reset in the terminal to end the bisect.')
      : operation === 'sequencer'
        ? translate(
            'scmPaused.sequencerHint',
            'Run git status in the terminal for the continue or abort command.'
          )
        : null
  return (
    <div className="flex min-w-0 items-center justify-between gap-1 rounded-md border border-status-warning-border bg-status-warning-background px-2 py-1 text-status-warning-foreground">
      <div className="flex min-w-0 items-center gap-1.5" aria-live="polite">
        <TriangleAlert className="size-3.5 shrink-0" />
        <div className="min-w-0 text-xs">
          <div className="truncate font-medium">{label}</div>
          {unresolvedCount > 0 ? (
            <div className="text-2xs">
              {translate('scmPaused.unresolvedCount', '{{total}} unresolved', {
                total: unresolvedCount
              })}
            </div>
          ) : null}
          {hint && <div className="text-2xs">{hint}</div>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {(unresolvedCount > 0 || copy) && (
          <Button
            type="button"
            size="xs"
            disabled={busy || (unresolvedCount === 0 && !canContinue)}
            onClick={unresolvedCount > 0 ? onReview : onContinue}
          >
            {unresolvedCount > 0 ? reviewLabel : copy?.continueLabel}
          </Button>
        )}
        {copy && (
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="ghost" size="icon-xs" aria-label={menuLabel}>
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>{menuLabel}</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end">
              {onResolveWithAi && (
                <DropdownMenuItem disabled={busy} onSelect={onResolveWithAi}>
                  <Sparkles />
                  {translate('scmPaused.resolveWithAi', 'Resolve with AI')}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem disabled={busy} onSelect={onAbort}>
                {copy.abortLabel}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  )
}
