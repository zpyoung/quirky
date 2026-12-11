import { BulkActionBar } from '../commit/bulk-action-bar'
import { SourceControlHeaderToolbar } from './header-toolbar'
import { SourceControlNotesShelf } from '../notes/notes-shelf'
import { SourceControlPanelContent } from './panel-content'
import { SourceControlPanelDialogs } from './panel-dialogs'
import type { SourceControlPanelReadyProps } from './panel-props'
import { ChangeScopeMenu } from './change-scope-menu'
import { PausedOperationRow } from './paused-operation-row'
import { openGitGraph } from '@/components/editor/git-graph/open-git-graph'
import { WorktreeScmBranchPicker } from '../../scm-branches/scm-branch-picker'

/** The panel chrome: toolbar, notes shelf, the scrolling file surface, bulk bar and dialog layer. */
export function SourceControlPanelReady(props: SourceControlPanelReadyProps) {
  const { activeWorktree, model, worktreePath, currentWorktreeId } = props
  const {
    activeGroupId,
    activeWorktreeId,
    branchLineTotal,
    branchSummary,
    bulkStagePaths,
    bulkUnstagePaths,
    clearSelection,
    compareBaseRef,
    deleteDiffComment,
    diffCommentCount,
    diffCommentsCopied,
    diffCommentsExpanded,
    diffCommentsForActive,
    filterExpanded,
    filterQuery,
    gitIdentityDisplay,
    handleBulkStage,
    handleBulkUnstage,
    handleCopyDiffComments,
    handleCreatePrHeaderClick,
    handleOpenComment,
    handleRelinkSuppressedGitHubPR,
    handleSourceControlKeyDown,
    handleToggleSourceControlViewMode,
    hostedReview,
    isCreatePrIntentInFlight,
    isCreatingPr,
    isExecutingBulk,
    manualReviewUrl,
    openHostedReviewInChecks,
    prGenerating,
    refreshBranchCompare,
    selectedKeys,
    setBaseRefDialogOpen,
    setDiffCommentsExpanded,
    setFileListScrollElement,
    setFilterExpanded,
    setFilterQuery,
    setPendingDiffCommentsClear,
    setSourceControlRoot,
    settings,
    sourceControlViewMode,
    suppressedGitHubPRState,
    visibleCreatePrHeaderAction,
    changeScope,
    conflictOperation,
    effectiveBaseRef,
    fileListScrollElement,
    gitHistoryState,
    handleResolveConflictsWithAI,
    isAbortingOperation,
    isCommitting,
    isGitHistoryVisible,
    isRemoteOperationActive,
    openConflictReview,
    pausedOperation,
    refreshGitHistory,
    repositoryHuge,
    runRemoteAction,
    setChangeScope,
    setScopeMenuOpen,
    sourceControlAiActionsVisible,
    statusReadError,
    unresolvedConflictReviewEntries
  } = model
  const conflictCount = unresolvedConflictReviewEntries.length
  const canStartBaseRebase =
    conflictOperation === 'unknown' &&
    conflictCount === 0 &&
    statusReadError === undefined &&
    !isRemoteOperationActive &&
    !isCommitting &&
    !isExecutingBulk &&
    branchSummary?.status === 'ready' &&
    Boolean(effectiveBaseRef) &&
    gitIdentityDisplay?.kind === 'branch'

  return (
    <>
      <div
        ref={setSourceControlRoot}
        className="relative flex h-full flex-col overflow-hidden"
        onKeyDown={handleSourceControlKeyDown}
      >
        <SourceControlHeaderToolbar
          filterQuery={filterQuery}
          filterExpanded={filterExpanded}
          onFilterQueryChange={(value) => {
            setFilterQuery(value)
            fileListScrollElement?.scrollTo({ top: 0 })
          }}
          onFilterExpandedChange={setFilterExpanded}
          visibleCreatePrHeaderAction={visibleCreatePrHeaderAction}
          hostedReview={hostedReview}
          isCreatePrIntentInFlight={isCreatePrIntentInFlight}
          isCreatingPr={isCreatingPr || prGenerating}
          onCreatePrHeaderClick={handleCreatePrHeaderClick}
          onOpenHostedReviewInChecks={openHostedReviewInChecks}
          suppressedGitHubPRNumber={
            suppressedGitHubPRState?.status === 'matched' ? suppressedGitHubPRState.number : null
          }
          onRelinkSuppressedGitHubPR={handleRelinkSuppressedGitHubPR}
          sourceControlViewMode={sourceControlViewMode}
          viewModeToggleDisabled={
            settings === null || typeof changeScope === 'object' || changeScope === 'history'
          }
          onToggleViewMode={handleToggleSourceControlViewMode}
          onChangeBaseRef={() => setBaseRefDialogOpen(true)}
          onRefreshBranchCompare={() => void refreshBranchCompare()}
          branchCompareRefreshDisabled={!branchSummary || branchSummary.status === 'loading'}
          diffCommentCount={diffCommentCount}
          onExpandNotes={() => setDiffCommentsExpanded(true)}
          branchSummary={branchSummary}
          branchLineTotal={branchLineTotal}
          compareBaseRef={compareBaseRef}
          headDisplay={gitIdentityDisplay}
          headControl={
            gitIdentityDisplay && (
              <WorktreeScmBranchPicker
                worktree={activeWorktree}
                label={
                  gitIdentityDisplay.kind === 'branch'
                    ? gitIdentityDisplay.branchName
                    : gitIdentityDisplay.sourceControlLabel
                }
              />
            )
          }
          manualReviewUrl={manualReviewUrl}
          onOpenGitGraph={() => openGitGraph(activeWorktree)}
          onRebaseFromBase={
            canStartBaseRebase && branchSummary?.status === 'ready'
              ? () => void runRemoteAction('rebase', { baseRef: branchSummary.baseRef })
              : undefined
          }
          scopeMenu={
            <ChangeScopeMenu
              scope={changeScope}
              onOpenChange={setScopeMenuOpen}
              onSelect={(scope) => {
                clearSelection()
                setFilterQuery('')
                fileListScrollElement?.scrollTo({ top: 0 })
                setChangeScope(scope)
              }}
              history={gitHistoryState}
              allowHistory={isGitHistoryVisible}
              onRetry={() => void refreshGitHistory()}
              onLoadMore={() => void model.loadMoreGitHistory()}
            />
          }
          pausedOperationRow={
            conflictOperation !== 'unknown' && (
              <PausedOperationRow
                operation={conflictOperation}
                unresolvedCount={conflictCount}
                canContinue={statusReadError === undefined && !repositoryHuge}
                busy={
                  pausedOperation.busy ||
                  isAbortingOperation ||
                  isExecutingBulk ||
                  isRemoteOperationActive
                }
                onReview={() =>
                  openConflictReview(
                    currentWorktreeId,
                    worktreePath,
                    unresolvedConflictReviewEntries,
                    'live-summary'
                  )
                }
                onContinue={() => void pausedOperation.run({ action: 'continue' })}
                onAbort={() => void pausedOperation.run({ action: 'abort' })}
                onResolveWithAi={
                  sourceControlAiActionsVisible ? handleResolveConflictsWithAI : undefined
                }
              />
            )
          }
        />

        {/* Why: hidden when count is 0 — notes are created from the diff view, so an empty Notes shelf here is pure chrome. */}
        {activeWorktreeId && worktreePath && diffCommentCount > 0 && (
          <SourceControlNotesShelf
            activeWorktreeId={activeWorktreeId}
            activeGroupId={activeGroupId}
            diffCommentsForActive={diffCommentsForActive}
            diffCommentCount={diffCommentCount}
            diffCommentsExpanded={diffCommentsExpanded}
            setDiffCommentsExpanded={setDiffCommentsExpanded}
            diffCommentsCopied={diffCommentsCopied}
            handleCopyDiffComments={handleCopyDiffComments}
            setPendingDiffCommentsClear={setPendingDiffCommentsClear}
            deleteDiffComment={deleteDiffComment}
            handleOpenComment={handleOpenComment}
          />
        )}

        <div
          ref={setFileListScrollElement}
          className="relative flex flex-1 flex-col overflow-auto scrollbar-sleek pt-1"
          style={{ paddingBottom: selectedKeys.size > 0 ? 50 : undefined }}
        >
          <SourceControlPanelContent {...props} />
        </div>

        {selectedKeys.size > 0 && (
          <BulkActionBar
            selectedCount={selectedKeys.size}
            stageableCount={bulkStagePaths.length}
            unstageableCount={bulkUnstagePaths.length}
            onStage={handleBulkStage}
            onUnstage={handleBulkUnstage}
            onClear={clearSelection}
            isExecuting={isExecutingBulk}
          />
        )}
      </div>

      <SourceControlPanelDialogs {...props} />
    </>
  )
}
