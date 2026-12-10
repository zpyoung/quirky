import React, { useCallback, useMemo } from 'react'
import { ChevronsDownUp, ChevronsUpDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { isProjectOrPinnedSectionKey } from '../../../../shared/sidebar-list/group-keys'
import { useAppStore } from '@/store'
import { useShallow } from 'zustand/react/shallow'
import {
  useAllWorktrees,
  useProjectHostSetupProjection,
  useRepoMap,
  useWorktreeMap
} from '@/store/selectors'
import type { ProjectGroup } from '../../../../shared/project-group-types'
import type { Repo } from '../../../../shared/repo-types'
import {
  getRepoExecutionHostId,
  getSettingsFocusedExecutionHostId
} from '../../../../shared/execution-host'
import { groupIssuesPageData, projectIssuesPageData } from '../issues/issues-targets'
import { getActiveSidebarWorkspaceId } from '../../../../shared/workspace-scope'
import { getPinnedWorktreeDisplayPolicy } from '../../../../shared/sidebar-list/row-types'
import { selectWorktreeListReviewCacheInputs } from './worktree-list/listing/review-cache-inputs'
import type { VirtualizedScrollAnchor } from '@/hooks/useVirtualizedScrollAnchor'
import { SidebarWorktreeListDialogs } from './worktree-list/rows/ProjectGroupDialogs'
import { SidebarWorktreeListEmptyState } from './worktree-list/listing/EmptyState'
import { VirtualizedWorktreeViewport } from './worktree-list/viewport/VirtualizedWorktreeViewport'
import { markSidebarWorktreeActiveImmediately } from './worktree-list/rows/option-dom'
import { EMPTY_PROJECT_GROUPS } from './worktree-list/viewport/viewport-props'
import { NOOP_WORKSPACE_BOARD_DRAG_PREVIEW_CALLBACK } from './worktree-list/drag/drop-commit-context'
import { useAgentSendTargetWorktreeId } from './worktree-list/listing/use-agent-send-target'
import { useProjectGroupDialogs } from './worktree-list/rows/use-project-group-dialogs'
import { useSidebarRevealRequests } from './worktree-list/navigation/use-reveal-requests'
import { useSidebarWorktreeFilters } from './worktree-list/listing/use-filters'
import { useSidebarWorktreeSelection } from './worktree-list/navigation/use-selection'
import { useWindowSidebarListModel } from './worktree-list/listing/use-window-list-model'
import { useMainSidebarListModel } from './worktree-list/listing/use-main-list-model'
import { isPairedWebClientWindow } from '@/lib/desktop-window-chrome'
import { QUIRKY_SIDEBAR_INPUTS_IS_MAIN } from '../../../../shared/sidebar-inputs-switch'
import { useWorktreeStatusMutations } from './worktree-list/drag/use-status-mutations'
import { shouldFiltersHideAllRows } from './sidebar-empty-state-gate'
import { useWorkspaceBoardStatuses } from './use-workspace-board-statuses'
import { WorkspaceFilterLine } from './workspace-views/WorkspaceFilterLine'
import { NeedsYouEmptyState, isNeedsYouViewEmpty } from './workspace-views/NeedsYouEmptyState'
import { ALL_WORKSPACE_VIEW_ID } from '../../../../shared/workspace-view/workspace-view-ui'
import { revertWindowView, switchWorkspaceView } from './workspace-views/workspace-view-actions'
import { handleWorkspaceViewEscape } from './workspace-views/workspace-view-escape'
import { countFilterLineRows } from './workspace-views/filter-line-counts'
import { WorktreeBulkBar } from './worktree-list/bulk/WorktreeBulkBar'
import { buildWorktreeManualOrderCatalog } from './worktree-manual-order-catalog'

type WorktreeListProps = {
  scrollOffsetRef: React.MutableRefObject<number>
  scrollAnchorRef: React.MutableRefObject<VirtualizedScrollAnchor>
  workspaceBoardOpen?: boolean
  onWorktreeCardClick?: () => void
  onWorkspaceBoardDragPreviewStart?: () => void
  onWorkspaceBoardDragPreviewCommit?: () => void
  onWorkspaceBoardDragPreviewCancel?: () => void
}

// Switch point: this host's window lists main's inputs; a paired web client builds its own view.
const useSidebarListModel =
  QUIRKY_SIDEBAR_INPUTS_IS_MAIN && !isPairedWebClientWindow()
    ? useMainSidebarListModel
    : useWindowSidebarListModel

const WorktreeList = React.memo(function WorktreeList({
  scrollOffsetRef,
  scrollAnchorRef,
  workspaceBoardOpen = false,
  onWorktreeCardClick,
  onWorkspaceBoardDragPreviewStart = NOOP_WORKSPACE_BOARD_DRAG_PREVIEW_CALLBACK,
  onWorkspaceBoardDragPreviewCommit = NOOP_WORKSPACE_BOARD_DRAG_PREVIEW_CALLBACK,
  onWorkspaceBoardDragPreviewCancel = NOOP_WORKSPACE_BOARD_DRAG_PREVIEW_CALLBACK
}: WorktreeListProps) {
  // ── Granular selectors (each is a primitive or shallow-stable ref) ──
  const allWorktrees = useAllWorktrees()
  const repoMap = useRepoMap()
  const worktreeMap = useWorktreeMap()
  const repos = useAppStore((s) => s.repos)
  const worktreeLineageById = useAppStore((s) => s.worktreeLineageById)
  const workspaceLineageByChildKey = useAppStore((s) => s.workspaceLineageByChildKey)
  const detectedWorktreesByRepo = useAppStore((s) => s.detectedWorktreesByRepo)
  const activeWorktreeId = useAppStore((s) => s.activeWorktreeId)
  const activeWorkspaceExecutionHostId = useAppStore((s) => s.activeWorkspaceExecutionHostId)
  const activeWorkspaceKey = useAppStore((s) => s.activeWorkspaceKey)
  const currentSidebarWorktreeId = useMemo(
    () => getActiveSidebarWorkspaceId(activeWorkspaceKey, activeWorktreeId),
    [activeWorkspaceKey, activeWorktreeId]
  )
  const { filterState, view, hasFilters, clearFilters, revealWorkspaceFilters } =
    useSidebarWorktreeFilters()
  // Why the view's own: a saved view brings its grouping and sort, and Needs you takes All's.
  const { groupBy, sortBy } = view
  const showArchivedWorkspaces = !view.activityFilters.hideArchivedWorkspaces
  const boardStatuses = useWorkspaceBoardStatuses()
  const projectOrderBy = useAppStore((s) => s.projectOrderBy)
  const openModal = useAppStore((s) => s.openModal)
  const openSettingsPage = useAppStore((s) => s.openSettingsPage)
  const openIssuesPage = useAppStore((s) => s.openIssuesPage)
  const openSettingsTarget = useAppStore((s) => s.openSettingsTarget)
  const activeView = useAppStore((s) => s.activeView)
  const activeModal = useAppStore((s) => s.activeModal)
  const pendingRevealWorktree = useAppStore((s) => s.pendingRevealWorktree)
  const pendingRevealSidebarRow = useAppStore((s) => s.pendingRevealSidebarRow)
  const clearPendingRevealWorktreeId = useAppStore((s) => s.clearPendingRevealWorktreeId)
  const clearPendingRevealSidebarRow = useAppStore((s) => s.clearPendingRevealSidebarRow)
  const collapsedGroups = useAppStore((s) => s.collapsedGroups)
  const toggleGroup = useAppStore((s) => s.toggleCollapsedGroup)
  const setCollapsedGroups = useAppStore((s) => s.setCollapsedGroups)
  const projectGroups = useAppStore((s) => s.projectGroups ?? EMPTY_PROJECT_GROUPS)
  const folderWorkspaces = useAppStore((s) => s.folderWorkspaces)
  const settings = useAppStore((s) => s.settings)
  const cardProps = useAppStore((s) => s.worktreeCardProperties)
  const { prCache, hostedReviewCache } = useAppStore(
    useShallow((s) => selectWorktreeListReviewCacheInputs(s, groupBy, cardProps))
  )
  const pinnedDisplayPolicy = getPinnedWorktreeDisplayPolicy(settings)
  const defaultHostId = getSettingsFocusedExecutionHostId(settings)
  const projectHostSetupProjection = useProjectHostSetupProjection()
  const projectGrouping = useMemo(
    () => ({
      projects: projectHostSetupProjection.projects,
      projectHostSetups: projectHostSetupProjection.setups
    }),
    [projectHostSetupProjection]
  )

  const agentSendTargetWorktreeId = useAgentSendTargetWorktreeId()
  const manualOrderCatalog = useMemo(
    () => buildWorktreeManualOrderCatalog({ worktrees: allWorktrees, folderWorkspaces }),
    [allWorktrees, folderWorkspaces]
  )
  const {
    visibleWorktrees,
    activityHiddenCount: activityHiddenWorktreeCount,
    visibleScope,
    externalWorktreeCards,
    rowModel
  } = useSidebarListModel({
    filterState,
    sortBy,
    groupBy,
    projectOrderBy,
    pinnedDisplayPolicy,
    defaultHostId,
    workspaceStatuses: boardStatuses,
    settings,
    collapsedGroups,
    repos,
    repoMap,
    allWorktrees,
    worktreeMap,
    worktreeLineageById,
    projectGroups,
    folderWorkspaces,
    projectGrouping,
    detectedWorktreesByRepo,
    prCache,
    agentSendTargetWorktreeId
  })
  const visibleProjectRepoIdsBySection = useMemo(
    () => new Map(rowModel.occurrencePlan.sections.map(({ key, group }) => [key, group.repoIds])),
    [rowModel.occurrencePlan]
  )
  const effectiveCollapsedGroups = rowModel.effectiveCollapsedGroups
  const projectCollapseKeys = useMemo(
    () =>
      rowModel.sectionRows.flatMap((row) =>
        row.type === 'header' && isProjectOrPinnedSectionKey(row.key)
          ? [row.collapseKey ?? row.key]
          : []
      ),
    [rowModel.sectionRows]
  )
  const allProjectsCollapsed = projectCollapseKeys.every((key) => collapsedGroups.has(key))
  const toggleAllProjects = useCallback(() => {
    const current = useAppStore.getState().collapsedGroups
    setCollapsedGroups(
      new Set(
        allProjectsCollapsed
          ? [...current].filter((key) => !isProjectOrPinnedSectionKey(key))
          : [...current, ...projectCollapseKeys]
      )
    )
  }, [allProjectsCollapsed, projectCollapseKeys, setCollapsedGroups])
  const selection = useSidebarWorktreeSelection({
    sectionRows: rowModel.sectionRows,
    pinnedDisplayPolicy
  })
  const statusMutations = useWorktreeStatusMutations({
    manualOrderCatalog,
    workspaceStatuses: boardStatuses,
    sortBy
  })
  const projectGroupDialogs = useProjectGroupDialogs({ repos, repoMap, projectGroups })

  const handleEscape = useCallback(
    () =>
      handleWorkspaceViewEscape({
        selection,
        view,
        revertView: () => revertWindowView(view),
        switchToAll: () => switchWorkspaceView(ALL_WORKSPACE_VIEW_ID)
      }),
    [selection, view]
  )

  const handleImmediateWorktreeActivate = useCallback((worktreeId: string, rowKey?: string) => {
    // Why: re-rendering the virtualized sidebar on the pointer path adds visible latency; mutate the row directly and let store state reconcile after.
    markSidebarWorktreeActiveImmediately(worktreeId, rowKey)
  }, [])

  const handleCreateForRepo = useCallback(
    (projectId: string) => {
      openModal('new-workspace-composer', { initialRepoId: projectId })
    },
    [openModal]
  )
  const handleOpenRepoSettings = useCallback(
    (projectId: string, sectionId?: string) => {
      openSettingsTarget({ pane: 'repo', repoId: projectId, ...(sectionId ? { sectionId } : {}) })
      openSettingsPage()
    },
    [openSettingsPage, openSettingsTarget]
  )
  const handleOpenProjectIssues = useCallback(
    (repo: Repo) => openIssuesPage(projectIssuesPageData(repo)),
    [openIssuesPage]
  )
  const handleOpenGroupIssues = useCallback(
    (group: ProjectGroup) => openIssuesPage(groupIssuesPageData(group)),
    [openIssuesPage]
  )
  const handleOpenWorktreeVisibility = useCallback(
    (repo: Repo) => {
      openModal('worktree-visibility', { repoId: repo.id, hostId: getRepoExecutionHostId(repo) })
    },
    [openModal]
  )
  const handleRemoveProject = useCallback(
    (repo: Repo) => {
      openModal('confirm-remove-folder', {
        repoId: repo.id,
        displayName: repo.displayName,
        hostId: getRepoExecutionHostId(repo)
      })
    },
    [openModal]
  )
  const handleCreateFolderWorkspace = useCallback(
    (projectGroup: ProjectGroup) => {
      if (!projectGroup.parentPath) {
        return
      }
      openModal('new-workspace-composer', {
        initialProjectGroupId: projectGroup.id
      })
    },
    [openModal]
  )

  useSidebarRevealRequests({
    groupBy,
    renderedSidebarRowKeys: rowModel.renderedSidebarRowKeys,
    visibleWorktrees,
    visibleFolderWorkspaces: visibleScope.visibleFolderWorkspacesForRows,
    currentSidebarWorktreeId,
    currentSidebarExecutionHostId: activeWorkspaceExecutionHostId,
    worktreeMap,
    worktrees: allWorktrees,
    folderWorkspaces,
    hasFilters,
    revealWorkspaceFilters
  })
  const activityHiddenCount =
    (activityHiddenWorktreeCount ?? 0) + visibleScope.activityHiddenFolderCount
  const filterLineCounts = useMemo(
    () =>
      countFilterLineRows({
        worktrees: allWorktrees,
        folderWorkspaces,
        visibleCount: visibleWorktrees.length + visibleScope.visibleFolderWorkspacesForRows.length,
        hasFilters,
        tagFilterActive: view.filters.tags.length > 0,
        showArchived: showArchivedWorkspaces,
        activityHiddenCount
      }),
    [
      activityHiddenCount,
      allWorktrees,
      folderWorkspaces,
      hasFilters,
      showArchivedWorkspaces,
      view.filters.tags.length,
      visibleScope.visibleFolderWorkspacesForRows.length,
      visibleWorktrees.length
    ]
  )
  const filtersHideAllRows = shouldFiltersHideAllRows({
    hasFilters,
    visibleWorktreeCount: visibleWorktrees.length,
    visibleFolderWorkspaceCount: visibleScope.visibleFolderWorkspacesForRows.length,
    placeholderRepoCount: rowModel.placeholderRepoIds.size,
    importedWorktreeCardCount: externalWorktreeCards.importedWorktreesByRepo.size
  })
  // Why: when active filters hide every row, the Clear Filters empty state must win over Project Group headers.
  if (
    view.kind === 'needs-you' &&
    isNeedsYouViewEmpty(visibleWorktrees.length, visibleScope.visibleFolderWorkspacesForRows.length)
  ) {
    return <NeedsYouEmptyState />
  }
  if (rowModel.rows.length === 0 || filtersHideAllRows) {
    return (
      <>
        <WorkspaceFilterLine view={view} counts={filterLineCounts} />
        <SidebarWorktreeListEmptyState hasFilters={hasFilters} onClearFilters={clearFilters} />
      </>
    )
  }

  return (
    <>
      <SidebarWorktreeListDialogs
        dialogs={projectGroupDialogs}
        repos={repos}
        settings={settings}
        suppressExternalWorktreeInboxRepoId={
          externalWorktreeCards.suppressExternalWorktreeInboxRepoId
        }
        setSuppressExternalWorktreeInboxRepoId={
          externalWorktreeCards.setSuppressExternalWorktreeInboxRepoId
        }
        newExternalWorktreeInboxActionState={
          externalWorktreeCards.newExternalWorktreeInboxActionState
        }
        onConfirmSuppressExternalWorktreeInbox={() => {
          void externalWorktreeCards.handleConfirmSuppressExternalWorktreeInbox()
        }}
        onOpenWorktreeVisibility={handleOpenWorktreeVisibility}
      />
      <WorkspaceFilterLine view={view} counts={filterLineCounts} />
      {projectCollapseKeys.length > 0 ? (
        <div className="flex justify-end px-2">
          <Button type="button" size="xs" variant="ghost" onClick={toggleAllProjects}>
            {allProjectsCollapsed ? <ChevronsUpDown /> : <ChevronsDownUp />}
            {allProjectsCollapsed
              ? translate(
                  'auto.components.sidebar.WorktreeList.expandProjects',
                  'Expand all projects'
                )
              : translate(
                  'auto.components.sidebar.WorktreeList.collapseProjects',
                  'Collapse all projects'
                )}
          </Button>
        </div>
      ) : null}
      <VirtualizedWorktreeViewport
        // Why: status headers move during wake (inactive -> active); key only on grouping mode so row identity survives.
        key={`group:${groupBy}:host:${filterState.visibleWorkspaceHostIds?.join(',') ?? 'all'}:lineage`}
        rows={rowModel.sectionRows}
        hostOptions={rowModel.hostOptions}
        occurrencePlan={rowModel.occurrencePlan}
        visibleProjectRepoIdsBySection={visibleProjectRepoIdsBySection}
        // Why: full-page nav views aren't scoped to a worktree, so no sidebar card should look selected.
        activeWorktreeId={
          activeView === 'tasks' || activeView === 'issues' || activeView === 'ledger'
            ? null
            : currentSidebarWorktreeId
        }
        activeWorkspaceExecutionHostId={activeWorkspaceExecutionHostId}
        currentWorktreeId={currentSidebarWorktreeId}
        groupBy={groupBy}
        pinnedDisplayPolicy={pinnedDisplayPolicy}
        projectOrderBy={projectOrderBy}
        toggleGroup={toggleGroup}
        collapsedGroups={effectiveCollapsedGroups}
        handleCreateForRepo={handleCreateForRepo}
        handleOpenRepoSettings={handleOpenRepoSettings}
        handleOpenProjectIssues={handleOpenProjectIssues}
        handleOpenGroupIssues={handleOpenGroupIssues}
        handleOpenWorktreeVisibility={handleOpenWorktreeVisibility}
        handleShowImportedWorktrees={externalWorktreeCards.handleShowImportedWorktrees}
        handleKeepImportedWorktreesHidden={externalWorktreeCards.handleKeepImportedWorktreesHidden}
        importedWorktreeCardActionState={externalWorktreeCards.importedWorktreeCardActionState}
        handleOpenSuppressExternalWorktreeInbox={
          externalWorktreeCards.handleOpenSuppressExternalWorktreeInbox
        }
        newExternalWorktreeInboxActionState={
          externalWorktreeCards.newExternalWorktreeInboxActionState
        }
        handleRemoveProject={handleRemoveProject}
        handleCreateGroupFromRepo={projectGroupDialogs.handleCreateGroupFromRepo}
        handleMoveProjectToGroup={projectGroupDialogs.handleMoveProjectToGroup}
        handleRemoveProjectFromGroup={projectGroupDialogs.handleRemoveProjectFromGroup}
        handleRenameProjectGroup={projectGroupDialogs.handleRenameProjectGroup}
        handleDeleteProjectGroup={projectGroupDialogs.handleDeleteProjectGroup}
        handleCreateFolderWorkspace={handleCreateFolderWorkspace}
        activeModal={activeModal}
        pendingRevealWorktree={pendingRevealWorktree}
        pendingRevealSidebarRow={pendingRevealSidebarRow}
        clearPendingRevealWorktreeId={clearPendingRevealWorktreeId}
        clearPendingRevealSidebarRow={clearPendingRevealSidebarRow}
        agentSendTargetWorktreeId={agentSendTargetWorktreeId}
        worktrees={visibleWorktrees}
        folderWorkspaces={folderWorkspaces}
        selectedWorktreeIds={selection.selectedWorktreeIds}
        selectedWorktrees={selection.selectedWorktrees}
        onSelectionGesture={selection.updateSelectionForGesture}
        onImmediateWorktreeActivate={handleImmediateWorktreeActivate}
        onContextMenuSelect={selection.selectForContextMenu}
        repoMap={repoMap}
        defaultHostId={defaultHostId}
        worktreeMap={worktreeMap}
        worktreeLineageById={worktreeLineageById}
        workspaceLineageByChildKey={workspaceLineageByChildKey}
        allRepoIds={rowModel.allRepoIds}
        onReorderHostSections={rowModel.handleReorderHostSections}
        onHostDragActiveChange={rowModel.setHostDragActive}
        prCache={prCache}
        hostedReviewCache={hostedReviewCache}
        workspaceStatuses={boardStatuses}
        projectGrouping={projectGrouping}
        projectGroups={projectGroups}
        visibleProjectGroups={visibleScope.visibleProjectGroupsForRows}
        onMoveWorktreeToStatus={statusMutations.moveWorktreeToStatus}
        onMoveWorktreesToStatus={statusMutations.moveWorktreesToStatus}
        onMoveWorktreesToStatusAtIndex={statusMutations.moveWorktreesToStatusAtIndex}
        onPinWorktree={statusMutations.pinWorktree}
        onPinWorktrees={statusMutations.pinWorktrees}
        onDropWorktreesOnWorkspaceBoard={statusMutations.dropWorktreesOnWorkspaceBoard}
        workspaceBoardOpen={workspaceBoardOpen}
        onWorktreeCardClick={onWorktreeCardClick}
        onWorkspaceBoardDragPreviewStart={onWorkspaceBoardDragPreviewStart}
        onWorkspaceBoardDragPreviewCommit={onWorkspaceBoardDragPreviewCommit}
        onWorkspaceBoardDragPreviewCancel={onWorkspaceBoardDragPreviewCancel}
        shouldShowWorkspaceBoardDropIndicator={
          statusMutations.shouldShowWorkspaceBoardDropIndicator
        }
        onReorderWorktrees={statusMutations.reorderWorktrees}
        scrollOffsetRef={scrollOffsetRef}
        scrollAnchorRef={scrollAnchorRef}
        onEscape={handleEscape}
      />
      <WorktreeBulkBar
        worktrees={selection.selectedWorktrees}
        onClear={selection.clearSelection}
        onMoveToStatus={statusMutations.moveWorktreesToStatus}
      />
    </>
  )
})

export default WorktreeList
