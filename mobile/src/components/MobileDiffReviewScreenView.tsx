import { useCallback, useEffect, useState } from 'react'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Text, View, type LayoutChangeEvent } from 'react-native'
import type { useMobileDiffReviewController } from '../session/use-mobile-diff-review-controller'
import { useResponsiveLayout } from '../layout/responsive-layout'
import { MobileDiffReviewBehavior } from './MobileDiffReviewBehavior'
import { MobileDiffReviewBody } from './MobileDiffReviewBody'
import { MobileDiffReviewDrawers } from './MobileDiffReviewDrawers'
import { MobileDiffReviewFileSummary } from './MobileDiffReviewFileSummary'
import { MobileDiffReviewFooter } from './MobileDiffReviewFooter'
import { MobileDiffReviewHeader } from './MobileDiffReviewHeader'
import { MobilePRSidebar } from './MobilePRSidebar'
import { RightDrawer } from './RightDrawer'
import { mobilePrSidebarStyles, PR_SIDEBAR_DOCK_WIDTH } from './pr-sidebar/mobile-pr-sidebar-styles'
import { canDockPrSidebar, resolvePresentationMode } from './mobile-pr-sidebar-presentation'
import { mobileDiffReviewStyles as styles } from './mobile-diff-review-screen-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { CommentGroupView } from './pr-sidebar/PRCommentsSection'
import { getPRCommentGroupId } from '../../../src/shared/pr-comment-groups'
import type { PRCommentCardActions } from './pr-sidebar/PRCommentCard'
import { MobilePrPolling } from './pr-sidebar/MobilePrPolling'
import { useNow } from '../hooks/use-now'

type Props = {
  hostId: string
  controller: ReturnType<typeof useMobileDiffReviewController>
  onBack: () => void
}

export function MobileDiffReviewScreenView({ hostId, controller, onBack }: Props) {
  useMobileColorScheme()
  const { isWideLayout } = useResponsiveLayout()
  const insets = useSafeAreaInsets()
  const [contentRowWidth, setContentRowWidth] = useState(0)
  const canDockSidebar = canDockPrSidebar({
    isWideLayout,
    availableWidth: contentRowWidth,
    dockWidth: PR_SIDEBAR_DOCK_WIDTH
  })
  const presentationMode = resolvePresentationMode(isWideLayout, canDockSidebar)
  // Inline-dock the sidebar only when wide and the repo is GitHub; otherwise it
  // lives in the RightDrawer overlay toggled by showPRSidebar.
  const showInlineDock = presentationMode === 'inline' && controller.prSidebarIsGithubRepo
  const gitStatus = controller.screenState.kind === 'ready' ? controller.screenState.status : null
  const github = controller.githubReview
  const commentActions: PRCommentCardActions = {
    ...github.comments,
    prRepo: github.prRepo,
    draftScope: github.draftScope
  }
  const now = useNow(60_000, github.threads.size > 0)

  // The docked sidebar has no trigger to tap, so load its PR data once it becomes
  // visible (the overlay loads on trigger press instead).
  const prSidebarKind = controller.prSidebarState.kind
  const loadPRSidebar = controller.refetchPRSidebar
  useEffect(() => {
    if (showInlineDock && prSidebarKind === 'hidden') {
      loadPRSidebar()
    }
  }, [showInlineDock, prSidebarKind, loadPRSidebar])

  const handleContentRowLayout = useCallback((event: LayoutChangeEvent) => {
    const width = Math.round(event.nativeEvent.layout.width)
    setContentRowWidth((prev) => (prev === width ? prev : width))
  }, [])

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      {controller.prSidebarState.kind === 'ready' &&
      controller.connState === 'connected' &&
      (showInlineDock || controller.showPRSidebar || controller.currentItem?.scope === 'branch') ? (
        <MobilePrPolling
          pr={controller.prSidebarState.data.pr}
          load={controller.refetchPRSidebar}
        />
      ) : null}
      <MobileDiffReviewHeader
        filter={controller.filter}
        isWideLayout={isWideLayout}
        prSidebarIsGithubRepo={controller.prSidebarIsGithubRepo}
        prSidebarCanDock={presentationMode === 'inline'}
        queueLength={controller.queue.length}
        reviewedCount={controller.reviewedCount}
        unsentCount={controller.unsentComments.length}
        worktreeLabel={controller.worktreeLabel}
        onBack={onBack}
        onOpenActions={() => controller.openSheet({ kind: 'actions' })}
        onOpenPRSidebar={controller.openPRSidebar}
        onSelectFilter={controller.selectFilter}
      />
      <View style={{ flex: 1, flexDirection: 'row' }} onLayout={handleContentRowLayout}>
        {/* Diff column keeps its full layout; in wide mode the docked sidebar sits
            beside it and each column scrolls independently. */}
        <View style={{ flex: 1, minWidth: 0 }}>
          <MobileDiffReviewBehavior
            hostId={hostId}
            client={controller.client}
            hostCapabilities={controller.hostCapabilities}
            worktreeId={controller.worktreeId}
            screenState={controller.screenState}
          />
          {controller.currentItem ? (
            <MobileDiffReviewFileSummary
              currentIndex={controller.currentIndex}
              diffState={controller.diffState}
              fileNotes={controller.fileNotes}
              filteredCount={controller.filteredQueue.length}
              item={controller.currentItem}
              staleCommentIds={controller.staleCommentIds}
              onEditNote={controller.openEditComposer}
              onJumpHunk={controller.jumpHunk}
              onJumpFile={() => controller.openSheet({ kind: 'files' })}
            />
          ) : null}
          {controller.diffState.kind === 'ready' && controller.diffState.legacyEncoding ? (
            <Text style={styles.fileMeta}>
              Read-only diff preview · {controller.diffState.legacyEncoding.toUpperCase()}
            </Text>
          ) : null}
          {github.outOfDate ? (
            <Text style={styles.fileMeta}>
              GitHub review comments will appear when the local diff matches the pull request.
            </Text>
          ) : null}
          {github.error ? <Text style={styles.actionErrorText}>{github.error}</Text> : null}
          {controller.actionError ? (
            <View style={styles.actionError}>
              <Text style={styles.actionErrorText}>{controller.actionError}</Text>
            </View>
          ) : null}
          <MobileDiffReviewBody
            activeHunkIndex={controller.activeHunkIndex}
            commentsByLine={controller.commentsByLine}
            currentItem={controller.currentItem}
            diffState={controller.diffState}
            filteredCount={controller.filteredQueue.length}
            listRef={controller.listRef}
            screenState={controller.screenState}
            initialLine={controller.initialLine}
            threads={github.threads}
            renderThread={(group) => (
              <CommentGroupView
                key={getPRCommentGroupId(group)}
                group={group}
                actions={commentActions}
                now={now}
              />
            )}
            staleCommentIds={controller.staleCommentIds}
            onAddNote={controller.openComposer}
            onEditNote={controller.openEditComposer}
            onRetry={controller.retryAction ?? undefined}
          />
          {controller.currentItem ? (
            <MobileDiffReviewFooter
              busyAction={controller.busyAction}
              item={controller.currentItem}
              onAddFileNote={() => controller.openComposer(0)}
              onDiscard={(target) => controller.openSheet({ kind: 'discard', target })}
              onGitMutation={(method, item) => void controller.runGitMutation(method, item)}
              onMarkReviewed={() => {
                if (github.viewed === undefined) {
                  void controller.markReviewed()
                } else if (controller.connState === 'connected' && !github.busy) {
                  void github.setViewed(true).then((ok) => {
                    if (ok) {
                      controller.moveFile('next')
                    }
                  })
                }
              }}
              viewed={github.viewed}
              onMarkUnviewed={github.viewed ? () => void github.setViewed(false) : undefined}
              viewingBusy={github.busy || controller.connState !== 'connected'}
              stageNext={controller.filter === 'unstaged'}
              onMoveFile={controller.moveFile}
            />
          ) : null}
        </View>
        {showInlineDock ? (
          <View style={mobilePrSidebarStyles.dockColumn}>
            <MobilePRSidebar
              state={controller.prSidebarState}
              onRetry={controller.retryPRSidebar}
              refetch={controller.refetchPRSidebar}
              client={controller.client}
              connState={controller.connState}
              worktreeId={controller.worktreeId}
              hostId={controller.hostId}
              gitBranch={controller.prSidebarBranch}
              gitStatus={gitStatus}
              headSha={controller.prSidebarHeadSha}
              bottomInset={insets.bottom}
              workspaceLabel={controller.worktreeLabel}
            />
          </View>
        ) : null}
      </View>
      <MobileDiffReviewDrawers controller={controller} />
      {presentationMode === 'overlay' ? (
        <RightDrawer
          visible={controller.showPRSidebar}
          onClose={() => controller.setShowPRSidebar(false)}
        >
          <MobilePRSidebar
            state={controller.prSidebarState}
            onRetry={controller.retryPRSidebar}
            refetch={controller.refetchPRSidebar}
            client={controller.client}
            connState={controller.connState}
            worktreeId={controller.worktreeId}
            hostId={controller.hostId}
            gitBranch={controller.prSidebarBranch}
            gitStatus={gitStatus}
            headSha={controller.prSidebarHeadSha}
            workspaceLabel={controller.worktreeLabel}
          />
        </RightDrawer>
      ) : null}
    </SafeAreaView>
  )
}
