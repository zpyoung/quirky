import React from 'react'
import { Bell, GitBranch } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useWorktreeHasHeldBrowserPrompt } from '@/components/browser-pane/browser-page-prompt-held-state'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { getWorktreeStatusLabel, type WorktreeStatus } from '@/lib/worktree-status'
import { useHeimdallGlyph, withHeimdallGlyph } from '@/fork-heimdall/heimdall-status-lane-glyph'
import { useLoopGlyph, withLoopGlyph } from '@/fork-loops/loop-status-glyph'
import { FilledBellIcon } from './WorktreeCardHelpers'
import StatusIndicator from './StatusIndicator'
import { StatusRingGlyph } from './StatusRingGlyph'
import { useWorktreeActivityStatus } from './use-worktree-activity-status'
import { useIsSleepingWorktree } from './use-worktree-sleep-state'
import {
  getCardReviewChecksStatus,
  type WorktreeCardPrDisplay
} from '../../../../shared/sidebar-list/worktree-card-pr-display'
import { getReviewLabel, ReviewIcon } from './worktree-review-helpers'
import type { WorkspaceReviewChecksSummary } from '../../../../shared/workspace-review-checks'
import {
  WorkspaceReviewChecksIndicator,
  workspaceReviewChecksLabel
} from './WorkspaceReviewChecksIndicator'

type WorktreeCardStatusSlotProps = {
  worktreeId: string
  showStatus: boolean
  showUnreadAction: boolean
  isUnread: boolean
  unreadTooltip: string
  onToggleUnread: React.MouseEventHandler<HTMLButtonElement>
  onPointerDown: React.PointerEventHandler<HTMLButtonElement>
  prDisplay?: WorktreeCardPrDisplay | null
  reviewChecks?: WorkspaceReviewChecksSummary
  newCardStyle?: boolean
  hasBranchIdentity?: boolean
  branchIdentityLabel?: string
  className?: string
}

const QUIET_REVIEW_REPLACEABLE_STATUSES = new Set<WorktreeStatus>(['active', 'done', 'inactive'])
// Why: a missing review display can also mean provider state is unavailable,
// so the passive label names the identity cue without claiming no review exists.
function getDefaultBranchIdentityLabel(): string {
  return translate('auto.components.sidebar.WorktreeCardStatusSlot.branchIdentity', 'Branch')
}
function getSleepingStatusLabel(): string {
  return translate('auto.components.sidebar.WorktreeCardStatusSlot.sleeping', 'Sleeping')
}
// Why: branch-style SVGs are optically left-heavy; this keeps them aligned with
// the centered activity dots in the shared status column.
const compactReviewAndBranchStatusIconClassName = 'size-[13px] translate-x-px'
const branchStatusIconClassName = `${compactReviewAndBranchStatusIconClassName} text-muted-foreground/70`
// Why no faint tint here: the sleeping row is dimmed as a whole, so the glyph
// keeps full muted-foreground and dims with everything around it.
const sleepingStatusIconClassName = 'size-[13px] text-muted-foreground'

// The ring keeps the alert readable over the status glyph without widening the lane.
function WorktreeStatusAlertDot({
  classic,
  pendingPrompt,
  unread = false
}: {
  classic: boolean
  pendingPrompt: boolean
  unread?: boolean
}): React.JSX.Element {
  return (
    <span
      data-worktree-unread-alert={unread ? '' : undefined}
      data-worktree-prompt-badge={pendingPrompt ? '' : undefined}
      className={cn(
        'pointer-events-none absolute size-1.5 rounded-full ring-2 ring-sidebar',
        classic ? 'right-0 top-0' : 'left-0 top-1/2 -translate-y-1/2',
        pendingPrompt ? 'bg-status-warning' : 'bg-agent-question'
      )}
      aria-hidden="true"
    />
  )
}

function getReviewStatusLabel(review: WorktreeCardPrDisplay): string {
  const label = getReviewLabel(review)
  if (review.state === 'merged') {
    return `${label}: Merged`
  }
  if (review.state === 'closed') {
    return `${label}: Closed`
  }
  if (review.state === 'draft') {
    return `${label}: Draft`
  }
  const status = getCardReviewChecksStatus(review)
  if (status === 'cancelled') {
    return `${label} checks: ${translate('auto.components.editor.CheckRunDetailsPanel.91a4c7e2b0', 'Cancelled')}`
  }
  if (status === 'failure') {
    return `${label} checks: Failed`
  }
  if (status === 'pending') {
    return `${label} checks: Pending`
  }
  if (status === 'success') {
    return `${label} checks: Passing`
  }
  return `${label}: Open`
}

export function WorktreeCardStatusSlot({
  worktreeId,
  showStatus,
  showUnreadAction,
  isUnread,
  unreadTooltip,
  onToggleUnread,
  onPointerDown,
  prDisplay = null,
  reviewChecks,
  newCardStyle = false,
  hasBranchIdentity = false,
  branchIdentityLabel,
  className
}: WorktreeCardStatusSlotProps): React.JSX.Element | null {
  const collectionChecks = reviewChecks && reviewChecks.total > 1 ? reviewChecks : undefined
  const status = useWorktreeActivityStatus(worktreeId)
  const isSleeping = useIsSleepingWorktree(worktreeId)
  const hasHeldBrowserPrompt = useWorktreeHasHeldBrowserPrompt(worktreeId)
  const pendingPromptLabel = hasHeldBrowserPrompt
    ? translate('browserTab.pendingPrompt', 'Page is waiting for a response')
    : null
  const statusLabel = getWorktreeStatusLabel(status) || status
  // Why: sleep must stay distinct from awake completion; a sleeping workspace
  // never collapses into branch/PR, even when retained done rows keep its
  // status at 'done'. Attention states keep their own glyphs by construction.
  const canShowSleepingStatus =
    showStatus && isSleeping && QUIET_REVIEW_REPLACEABLE_STATUSES.has(status)
  const canShowReviewStatus =
    newCardStyle &&
    showStatus &&
    (prDisplay !== null || Boolean(collectionChecks)) &&
    !canShowSleepingStatus &&
    QUIET_REVIEW_REPLACEABLE_STATUSES.has(status)
  const canShowBranchStatus =
    newCardStyle &&
    showStatus &&
    hasBranchIdentity &&
    prDisplay === null &&
    !collectionChecks &&
    !canShowSleepingStatus &&
    QUIET_REVIEW_REPLACEABLE_STATUSES.has(status)
  const passiveStatusLabel = canShowSleepingStatus
    ? getSleepingStatusLabel()
    : canShowReviewStatus && collectionChecks
      ? workspaceReviewChecksLabel(collectionChecks)
      : canShowReviewStatus && prDisplay
        ? getReviewStatusLabel(prDisplay)
        : canShowBranchStatus
          ? (branchIdentityLabel ?? getDefaultBranchIdentityLabel())
          : statusLabel
  const statusWithUnread =
    newCardStyle && isUnread ? `${passiveStatusLabel} · Unread` : passiveStatusLabel
  const passiveStatusAnnouncement = pendingPromptLabel
    ? `${statusWithUnread} · ${pendingPromptLabel}`
    : statusWithUnread
  // Why: working and permission already own the new-card status lane, but
  // unread state should still surface to assistive technology and reappear afterward.
  const statusOutranksUnread = showStatus && (status === 'working' || status === 'permission')
  const showNewCardUnreadAlert = newCardStyle && isUnread && !statusOutranksUnread
  const reviewStatusIconClassName = compactReviewAndBranchStatusIconClassName
  const branchStatusIcon = <GitBranch className={branchStatusIconClassName} aria-hidden="true" />
  const heimdallGlyph = useHeimdallGlyph(worktreeId, status, passiveStatusAnnouncement, className)
  const loopGlyph = useLoopGlyph(worktreeId, status, passiveStatusAnnouncement, className)
  const sleepingStatusIcon = (
    <StatusRingGlyph
      pattern="dashed"
      data-sleeping-ring=""
      className={sleepingStatusIconClassName}
    />
  )
  const passiveStatus = canShowSleepingStatus ? (
    <span className={cn('inline-flex size-5 items-center justify-center p-0.5', className)}>
      {sleepingStatusIcon}
      <span className="sr-only">{passiveStatusAnnouncement}</span>
    </span>
  ) : canShowReviewStatus && (collectionChecks || prDisplay) ? (
    <span className={cn('inline-flex size-5 items-center justify-center p-0.5', className)}>
      {collectionChecks ? (
        <WorkspaceReviewChecksIndicator
          summary={collectionChecks}
          className={reviewStatusIconClassName}
        />
      ) : prDisplay ? (
        <ReviewIcon review={prDisplay} className={reviewStatusIconClassName} variant="generic" />
      ) : null}
      <span className="sr-only">{passiveStatusAnnouncement}</span>
    </span>
  ) : canShowBranchStatus ? (
    <span className={cn('inline-flex size-5 items-center justify-center p-0.5', className)}>
      {branchStatusIcon}
      <span className="sr-only">{passiveStatusAnnouncement}</span>
    </span>
  ) : newCardStyle && showStatus ? (
    <>
      <span className={cn('inline-flex size-5 items-center justify-center', className)}>
        <StatusIndicator status={status} aria-hidden="true" tooltipSide="right" />
      </span>
      <span className="sr-only">{passiveStatusAnnouncement}</span>
    </>
  ) : (
    <>
      <StatusIndicator
        status={status}
        aria-hidden="true"
        className={className}
        tooltipSide="right"
      />
      <span className="sr-only">{passiveStatusAnnouncement}</span>
    </>
  )

  const unreadActionEnabled = showUnreadAction && !newCardStyle

  if (!showStatus && !unreadActionEnabled) {
    return null
  }

  if (!unreadActionEnabled) {
    const statusGlyph = loopGlyph ?? heimdallGlyph ?? passiveStatus
    if (!showNewCardUnreadAlert && !hasHeldBrowserPrompt) {
      return statusGlyph
    }
    return (
      <span
        data-worktree-status-lane-unread={showNewCardUnreadAlert ? '' : undefined}
        className={cn(
          'relative inline-flex shrink-0 items-center justify-center',
          newCardStyle ? 'size-5' : 'size-4'
        )}
      >
        {statusGlyph}
        <WorktreeStatusAlertDot
          classic={!newCardStyle}
          unread={showNewCardUnreadAlert}
          pendingPrompt={hasHeldBrowserPrompt}
        />
      </span>
    )
  }

  const actionLabel = isUnread ? 'Mark as read' : 'Mark as unread'
  const showsUnreadBell = isUnread && !statusOutranksUnread
  const statusHint = showStatus && !showsUnreadBell ? `${passiveStatusLabel} · ` : ''
  const promptHint = pendingPromptLabel ? `${pendingPromptLabel} · ` : ''
  const tooltip = `${statusHint}${promptHint}${unreadTooltip}`
  const statusAnnouncement = showStatus ? passiveStatusAnnouncement : pendingPromptLabel

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            data-workspace-board-preserve-open=""
            onPointerDown={onPointerDown}
            onClick={onToggleUnread}
            className={cn(
              'group/unread relative flex size-4 cursor-pointer items-center justify-center rounded transition-all',
              'hover:bg-accent/80 active:scale-95',
              'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
              className
            )}
            aria-label={actionLabel}
          >
            {showsUnreadBell ? (
              <FilledBellIcon className="size-[13px] text-agent-question drop-shadow-sm" />
            ) : showStatus && canShowSleepingStatus ? (
              <>
                {loopGlyph ?? heimdallGlyph ?? sleepingStatusIcon}
                <Bell className="absolute size-3 text-muted-foreground/40 opacity-0 transition-opacity group-hover/unread:opacity-100 group-focus-within/unread:opacity-100" />
              </>
            ) : showStatus ? (
              <>
                {withLoopGlyph(loopGlyph, withHeimdallGlyph(heimdallGlyph, status))}
                <Bell className="absolute size-3 text-muted-foreground/40 opacity-0 transition-opacity group-hover/unread:opacity-100 group-focus-within/unread:opacity-100" />
              </>
            ) : (
              <Bell className="size-3 text-muted-foreground/40 can-hover:opacity-0 transition-opacity group-hover:opacity-100 group-hover/unread:opacity-100 group-focus-within/unread:opacity-100" />
            )}
            {hasHeldBrowserPrompt && <WorktreeStatusAlertDot classic pendingPrompt />}
          </button>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={8}>
          <span>{tooltip}</span>
        </TooltipContent>
      </Tooltip>
      {statusAnnouncement && <span className="sr-only">{statusAnnouncement}</span>}
    </>
  )
}
