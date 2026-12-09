import { ImeInput } from '@/lib/ime-text-field'
import React, { useCallback, useEffect, useRef } from 'react'
import { GitPullRequestArrow, List, ListTree, Loader2, Search, X } from 'lucide-react'
import type { GitBranchCompareSummary } from '../../../../../../shared/git-diff-compare-types'
import type { GitBranchLineTotal } from '../../../../../../shared/git-status-types'
import type { SourceControlViewMode } from '../../../../../../shared/ui-chrome-types'
import type { HostedReviewInfo } from '../../../../../../shared/hosted-review'
import type { PrimaryAction } from '../../source-control-primary-action'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { PrimaryActionTooltip } from '../../source-control-primary-action-tooltip'
import { translate } from '@/i18n/i18n'
import type { WorktreeGitIdentityDisplay } from '../../../../../../shared/worktree/git-identity-display'
import { HostedReviewHeaderLink, HostedReviewIcon } from '../review/hosted-review-header-chrome'
import { SourceControlBranchContextRow } from './branch-context-row'
import { shouldShowSourceControlBranchContextChrome } from './branch-context-stats'
import { SourceControlHeaderOverflowMenu } from './header-overflow-menu'
import { SourceControlHeaderIconButton } from './header-icon-button'

type SourceControlHeaderToolbarProps = {
  filterQuery: string
  filterExpanded: boolean
  onFilterQueryChange: (value: string) => void
  onFilterExpandedChange: (expanded: boolean) => void
  visibleCreatePrHeaderAction: PrimaryAction | null
  hostedReview: HostedReviewInfo | null
  isCreatePrIntentInFlight: boolean
  isCreatingPr: boolean
  onCreatePrHeaderClick: () => void
  onOpenHostedReviewInChecks: () => void
  suppressedGitHubPRNumber: number | null
  onRelinkSuppressedGitHubPR: () => void
  sourceControlViewMode: SourceControlViewMode
  viewModeToggleDisabled: boolean
  onToggleViewMode: () => void
  onChangeBaseRef: () => void
  onRefreshBranchCompare: () => void
  branchCompareRefreshDisabled: boolean
  diffCommentCount: number
  onExpandNotes: () => void
  branchSummary: GitBranchCompareSummary | null
  compareBaseRef: string | null
  headDisplay?: WorktreeGitIdentityDisplay | null
  headControl?: React.ReactNode
  manualReviewUrl?: string | null
  branchLineTotal?: GitBranchLineTotal | null
  scopeMenu?: React.ReactNode
  onOpenGitGraph?: () => void
  pausedOperationRow?: React.ReactNode
  onRebaseFromBase?: () => void
}

function HostedReviewToolbarLink({
  review,
  onOpenHostedReviewInChecks,
  compact
}: {
  review: HostedReviewInfo
  onOpenHostedReviewInChecks: () => void
  compact?: boolean
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex min-w-0 items-center gap-1 text-[11.5px] leading-none',
        compact ? 'max-w-[72px] shrink-0' : 'flex-1'
      )}
    >
      <HostedReviewIcon review={review} className="size-3 shrink-0" />
      <HostedReviewHeaderLink
        review={review}
        onOpenHostedReviewInChecks={onOpenHostedReviewInChecks}
      />
    </div>
  )
}

function CreatePrHeaderButton({
  action,
  isCreatePrIntentInFlight,
  isCreatingPr,
  onClick
}: {
  action: PrimaryAction
  isCreatePrIntentInFlight: boolean
  isCreatingPr: boolean
  onClick: () => void
}): React.JSX.Element {
  return (
    <PrimaryActionTooltip action={action} side="bottom">
      <span className="inline-flex shrink-0">
        <Button
          type="button"
          size="xs"
          disabled={action.disabled}
          onClick={onClick}
          className="h-6 shrink-0 px-2 text-[11px]"
        >
          {isCreatePrIntentInFlight || isCreatingPr ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <GitPullRequestArrow className="size-3.5" aria-hidden="true" />
          )}
          {action.label}
        </Button>
      </span>
    </PrimaryActionTooltip>
  )
}

function SuppressedGitHubPRToolbar({
  number,
  onRelink
}: {
  number: number
  onRelink: () => void
}): React.JSX.Element {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <span className="truncate text-[11.5px] text-muted-foreground">
        {translate('sourceControl.unlinkedPr.status', 'PR #{{number}} unlinked', { number })}
      </span>
      <Button type="button" variant="outline" size="xs" onClick={onRelink} className="shrink-0">
        <GitPullRequestArrow className="size-3.5" aria-hidden="true" />
        {translate('checksPanel.unlinked.relink', 'Link PR #{{number}}', { number })}
      </Button>
    </div>
  )
}

export function SourceControlHeaderToolbar({
  filterQuery,
  filterExpanded,
  onFilterQueryChange,
  onFilterExpandedChange,
  visibleCreatePrHeaderAction,
  hostedReview,
  isCreatePrIntentInFlight,
  isCreatingPr,
  onCreatePrHeaderClick,
  onOpenHostedReviewInChecks,
  suppressedGitHubPRNumber,
  onRelinkSuppressedGitHubPR,
  sourceControlViewMode,
  viewModeToggleDisabled,
  onToggleViewMode,
  onChangeBaseRef,
  onRefreshBranchCompare,
  branchCompareRefreshDisabled,
  diffCommentCount,
  onExpandNotes,
  branchSummary,
  compareBaseRef,
  headDisplay = null,
  headControl,
  manualReviewUrl,
  branchLineTotal,
  scopeMenu,
  onOpenGitGraph,
  pausedOperationRow,
  onRebaseFromBase
}: SourceControlHeaderToolbarProps): React.JSX.Element {
  const filterInputRef = useRef<HTMLInputElement>(null)
  const normalizedFilter = filterQuery.trim()
  const filterButtonRef = useRef<HTMLButtonElement>(null)
  const restoreFilterFocus = useRef(false)

  const expandFilter = useCallback(() => {
    onFilterExpandedChange(true)
  }, [onFilterExpandedChange])

  const collapseFilter = useCallback(() => {
    restoreFilterFocus.current = true
    onFilterExpandedChange(false)
  }, [onFilterExpandedChange])

  const clearAndCollapseFilter = useCallback(() => {
    restoreFilterFocus.current = true
    onFilterQueryChange('')
    onFilterExpandedChange(false)
  }, [onFilterExpandedChange, onFilterQueryChange])

  useEffect(() => {
    if (!filterExpanded) {
      if (restoreFilterFocus.current) {
        restoreFilterFocus.current = false
        filterButtonRef.current?.focus()
      }
      return
    }
    filterInputRef.current?.focus()
    filterInputRef.current?.select()
  }, [filterExpanded])

  const filterToggleTitle = normalizedFilter
    ? translate('auto.components.right.sidebar.SourceControl.c8e4a1f902', 'Filter: {{value0}}', {
        value0: filterQuery
      })
    : translate('auto.components.right.sidebar.SourceControl.b3c8f1a902', 'Filter files by name')

  const reviewAction = hostedReview ? (
    <HostedReviewToolbarLink
      review={hostedReview}
      onOpenHostedReviewInChecks={onOpenHostedReviewInChecks}
      compact
    />
  ) : suppressedGitHubPRNumber !== null ? (
    <SuppressedGitHubPRToolbar
      number={suppressedGitHubPRNumber}
      onRelink={onRelinkSuppressedGitHubPR}
    />
  ) : visibleCreatePrHeaderAction ? (
    <CreatePrHeaderButton
      action={visibleCreatePrHeaderAction}
      isCreatePrIntentInFlight={isCreatePrIntentInFlight}
      isCreatingPr={isCreatingPr}
      onClick={onCreatePrHeaderClick}
    />
  ) : null
  const viewAsList = sourceControlViewMode === 'tree'
  return (
    <div className="flex flex-col gap-1.5 border-b border-border px-3 py-1.5">
      {pausedOperationRow}
      {shouldShowSourceControlBranchContextChrome(branchSummary, compareBaseRef, headDisplay) ? (
        <SourceControlBranchContextRow
          summary={branchSummary}
          compareBaseRef={compareBaseRef}
          headDisplay={headDisplay}
          headControl={headControl}
          manualReviewUrl={manualReviewUrl}
          branchLineTotal={branchLineTotal}
          headActions={reviewAction}
          onChangeBaseRef={onChangeBaseRef}
          onRetry={onRefreshBranchCompare}
          onRebaseFromBase={onRebaseFromBase}
        />
      ) : (
        reviewAction
      )}
      <div
        className="flex min-w-0 items-center gap-1"
        data-filter-expanded={filterExpanded ? 'true' : 'false'}
      >
        {!filterExpanded ? (
          <>
            {scopeMenu}
            <span className="flex-1" />
            <Button
              ref={filterButtonRef}
              type="button"
              variant="ghost"
              size="icon-xs"
              data-testid="source-control-filter-toggle"
              className={cn(
                'shrink-0 text-muted-foreground',
                normalizedFilter && 'bg-accent text-foreground'
              )}
              onClick={expandFilter}
              aria-label={filterToggleTitle}
              title={filterToggleTitle}
              aria-expanded={false}
            >
              <Search className="size-3.5" />
            </Button>
            <SourceControlHeaderIconButton
              icon={viewAsList ? List : ListTree}
              label={
                viewAsList
                  ? translate(
                      'auto.components.right.sidebar.SourceControl.a91f8e2b01',
                      'View as list'
                    )
                  : translate(
                      'auto.components.right.sidebar.SourceControl.b82e9f3c12',
                      'View as tree'
                    )
              }
              disabled={viewModeToggleDisabled}
              onClick={onToggleViewMode}
            />
            <SourceControlHeaderOverflowMenu
              onOpenGitGraph={onOpenGitGraph}
              onChangeBaseRef={onChangeBaseRef}
              onRefreshBranchCompare={onRefreshBranchCompare}
              branchCompareRefreshDisabled={branchCompareRefreshDisabled}
              diffCommentCount={diffCommentCount}
              onExpandNotes={onExpandNotes}
            />
          </>
        ) : (
          <>
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <ImeInput
              ref={filterInputRef}
              data-testid="source-control-filter-input"
              type="text"
              value={filterQuery}
              onChange={(event) => onFilterQueryChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  collapseFilter()
                }
              }}
              placeholder={translate(
                'auto.components.right.sidebar.SourceControl.c35baf2f1e',
                'Filter files…'
              )}
              className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
              aria-label={translate(
                'auto.components.right.sidebar.SourceControl.c35baf2f1e',
                'Filter files…'
              )}
            />
            <SourceControlHeaderIconButton
              icon={X}
              onClick={clearAndCollapseFilter}
              label={translate(
                'auto.components.right.sidebar.SourceControl.d4f8c2a901',
                'Clear and close filter'
              )}
            />
          </>
        )}
      </div>
    </div>
  )
}

export function shouldShowSourceControlCompareUnavailableCard(
  summary: GitBranchCompareSummary | null | undefined,
  hasUncommittedEntries: boolean,
  hasBranchEntries: boolean,
  hasFilter: boolean
): boolean {
  if (!summary || summary.status === 'loading' || summary.status === 'ready' || hasFilter) {
    return false
  }
  return !hasUncommittedEntries && !hasBranchEntries
}

export function getNextSourceControlViewMode(mode: SourceControlViewMode): SourceControlViewMode {
  return mode === 'list' ? 'tree' : 'list'
}
