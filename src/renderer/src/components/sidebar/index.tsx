import React, { useEffect, useMemo } from 'react'
import { useAppStore } from '@/store'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useSidebarResize } from '@/hooks/useSidebarResize'
import SidebarHeader from './SidebarHeader'
import SidebarNav from './SidebarNav'
import SetupScriptPromptCard from './SetupScriptPromptCard'
import WorktreeList from './WorktreeList'
import SidebarToolbar from './SidebarToolbar'
import WorkspaceKanbanDrawer from './WorkspaceKanbanDrawer'
import type { VirtualizedScrollAnchor } from '@/hooks/useVirtualizedScrollAnchor'
import { cn } from '@/lib/utils'
import { FolderPlus, Loader2 } from 'lucide-react'
import { ActivityThreadCollapseContext } from '@/components/activity/activity-thread-collapse-context'
import { useSidebarProjectDrop } from './useSidebarProjectDrop'
import { useWorkspaceBoardPanel } from './useWorkspaceBoardPanel'
import { useWorkspaceRevealBodyRedirect } from './use-workspace-reveal-body-redirect'
import { resolveLeftSidebarStyleVariables } from '@/lib/left-sidebar-appearance'
import { lazyWithRetry } from '@/lib/lazy-with-retry'
import { LocalGitToolchainScanBanner } from './LocalGitToolchainScanBanner'
import { SeveredTerminalDaemonBanner } from './SeveredTerminalDaemonBanner'
import { StalledTerminalDaemonBanner } from './StalledTerminalDaemonBanner'
import BotsSidebarSection from '@/components/bots/BotsSidebarSection'
import { PluginSidebarSections } from './PluginSidebarSections'
import { WorkspaceViewTabs } from './workspace-views/WorkspaceViewTabs'
import { WindowSaveViewDialog } from './workspace-views/WindowSaveViewDialog'
import { useTagCatalogSync } from './worktree-tags/tag-catalog-store'
import { HiddenProjectsSection } from './HiddenProjectsSection'

// Why lazy: the Agents list pulls the whole activity pipeline (virtualizer, markdown
// previews, thread derivation); users on the workspace view should not load or render any of it.
const SidebarAgentsList = lazyWithRetry(() => import('./SidebarAgentsList'))

const WorktreeMetaDialog = lazyWithRetry(() => import('./WorktreeMetaDialog'))
const RemoveFolderDialog = lazyWithRetry(() => import('./RemoveFolderDialog'))
const SleepTwinWorkspaceDialog = lazyWithRetry(() => import('./SleepTwinWorkspaceDialog'))
const WorktreeVisibilityDialog = lazyWithRetry(() => import('./WorktreeVisibilityDialog'))
const ForgetSshWorkspaceDialog = lazyWithRetry(() => import('./ForgetSshWorkspaceDialog'))
const AgentDashboardSidebarHost = lazyWithRetry(() => import('./AgentDashboardSidebarHost'))
const AgentDashboardSidebarEntry = lazyWithRetry(() => import('./AgentDashboardSidebarEntry'))

const MIN_WIDTH = 220
const MAX_WIDTH = 500
// Why: straddle the sidebar/terminal seam so the divider sits on the border-l
// instead of leaving a blank strip between the hover target and the edge.
export const WORKTREE_SIDEBAR_RESIZE_HANDLE_CLASS_NAME =
  'group absolute -right-1.5 top-0 z-10 flex h-full w-3 cursor-col-resize items-stretch justify-center'
export const WORKTREE_SIDEBAR_RESIZE_HANDLE_LINE_CLASS_NAME =
  'h-full w-px bg-transparent transition-colors group-hover:bg-ring/50 group-active:bg-ring'

type SidebarProps = {
  worktreeScrollOffsetRef: React.MutableRefObject<number>
  worktreeScrollAnchorRef: React.MutableRefObject<VirtualizedScrollAnchor>
  docked?: boolean
}

function Sidebar({
  worktreeScrollOffsetRef,
  worktreeScrollAnchorRef,
  docked = false
}: SidebarProps): React.JSX.Element {
  useTagCatalogSync()
  const legacySidebarOpen = useAppStore((s) => s.sidebarOpen)
  const sidebarOpen = docked || legacySidebarOpen
  const sidebarWidth = useAppStore((s) => s.sidebarWidth)
  const setSidebarWidth = useAppStore((s) => s.setSidebarWidth)
  const repos = useAppStore((s) => s.repos)
  const startupWorktreeRefreshCompleted = useAppStore((s) => s.startupWorktreeRefreshCompleted)
  const settings = useAppStore((s) => s.settings)
  const sidebarBody = useAppStore((s) => s.sidebarBody ?? 'workspaces')
  const showAgentDashboard = settings?.experimentalAgentDashboardPopout === true
  const agentDashboardDrawerOpen = useAppStore((s) => s.agentDashboardDrawerOpen)
  const setAgentDashboardDrawerOpen = useAppStore((s) => s.setAgentDashboardDrawerOpen)
  const agentReadFilter = useAppStore((s) => s.agentsReadFilter)
  const setAgentReadFilter = useAppStore((s) => s.setAgentsReadFilter)
  const agentGroupBy = useAppStore((s) => s.agentsGroupBy)
  const setAgentGroupBy = useAppStore((s) => s.setAgentsGroupBy)
  const [agentQuery, setAgentQuery] = React.useState('')
  const [agentOptionsTarget, setAgentOptionsTarget] = React.useState<HTMLDivElement | null>(null)
  const agentsScrollTopRef = React.useRef(0)
  // Held here so collapsed groups (and the layout the saved scrollTop assumes)
  // survive the Agents list unmounting on sidebar body switches.
  const [agentsCollapsedGroupKeys, setAgentsCollapsedGroupKeys] = React.useState<
    ReadonlySet<string>
  >(() => new Set())
  const agentsCollapseState = useMemo(
    () => ({
      collapsedGroupKeys: agentsCollapsedGroupKeys,
      onToggleGroupCollapse: (groupKey: string) =>
        setAgentsCollapsedGroupKeys((prev) => {
          const next = new Set(prev)
          if (next.has(groupKey)) {
            next.delete(groupKey)
          } else {
            next.add(groupKey)
          }
          return next
        })
    }),
    [agentsCollapsedGroupKeys]
  )
  const fetchAllWorktrees = useAppStore((s) => s.fetchAllWorktrees)
  const activeModal = useAppStore((s) => s.activeModal)
  const statusBarVisible = useAppStore((s) => s.statusBarVisible)
  const leftSidebarStyle = useMemo(() => resolveLeftSidebarStyleVariables(settings), [settings]) as
    | React.CSSProperties
    | undefined
  const { dropOwnerRef, dropHandlers, affordance } = useSidebarProjectDrop()
  const {
    workspaceBoardOpen,
    workspaceBoardRenderedOpen,
    workspaceBoardDragPreviewOpen,
    workspaceBoardMenuOpen,
    toggleWorkspaceBoard,
    handleWorkspaceBoardOpenChange,
    setWorkspaceBoardMenuOpen,
    closeWorkspaceBoard,
    previewWorkspaceBoardFromDrag,
    solidifyWorkspaceBoardFromDrag,
    cancelWorkspaceBoardDragPreview
  } = useWorkspaceBoardPanel()

  const setLiveSidebarWidth = React.useCallback((width: number) => {
    document.documentElement.style.setProperty('--workspace-sidebar-live-width', `${width}px`)
  }, [])

  const repoCount = repos.length
  const previousRepoCountRef = React.useRef(repoCount)
  useEffect(() => {
    const repoCountChanged = previousRepoCountRef.current !== repoCount
    previousRepoCountRef.current = repoCount
    // Why: App owns the initial all-host scan; partial startup catalogs must not trigger broad scans or stale-state purges.
    if (startupWorktreeRefreshCompleted && repoCountChanged && repoCount > 0) {
      void fetchAllWorktrees()
    }
  }, [repoCount, startupWorktreeRefreshCompleted, fetchAllWorktrees])

  useEffect(() => {
    if (!sidebarOpen && workspaceBoardRenderedOpen) {
      closeWorkspaceBoard()
    }
  }, [closeWorkspaceBoard, sidebarOpen, workspaceBoardRenderedOpen])

  useEffect(() => {
    if (!showAgentDashboard && agentDashboardDrawerOpen) {
      setAgentDashboardDrawerOpen(false)
    }
  }, [agentDashboardDrawerOpen, setAgentDashboardDrawerOpen, showAgentDashboard])

  const { containerRef, onResizeStart, isResizing } = useSidebarResize<HTMLDivElement>({
    isOpen: !docked && sidebarOpen,
    width: sidebarWidth,
    minWidth: MIN_WIDTH,
    maxWidth: MAX_WIDTH,
    deltaSign: 1,
    setWidth: setSidebarWidth,
    onDraftWidthChange: setLiveSidebarWidth
  })

  useWorkspaceRevealBodyRedirect(sidebarOpen && sidebarBody === 'agents')
  // A collapsed sidebar takes no drops.
  const sidebarRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      containerRef.current = docked ? null : node
      dropOwnerRef(sidebarOpen ? node : null)
    },
    [containerRef, docked, dropOwnerRef, sidebarOpen]
  )

  return (
    <TooltipProvider delayDuration={400}>
      <div
        ref={sidebarRef}
        className={cn(
          'relative min-h-0 flex flex-col overflow-hidden scrollbar-sleek-parent',
          docked ? 'flex-1' : 'flex-shrink-0 bg-worktree-sidebar'
        )}
        style={leftSidebarStyle}
        {...dropHandlers}
      >
        {sidebarOpen && (
          <>
            {/* Fixed controls */}
            {docked ? null : <SidebarNav />}
            {/* the rail replaces the nav list but has no destination for the dashboard drawer */}
            {docked && showAgentDashboard ? (
              <React.Suspense fallback={null}>
                <AgentDashboardSidebarEntry />
              </React.Suspense>
            ) : null}
            {sidebarBody !== 'agents' ? (
              <>
                <BotsSidebarSection />
                <PluginSidebarSections />
              </>
            ) : null}
            <SidebarHeader
              onWorkspaceBoardMenuOpenChange={setWorkspaceBoardMenuOpen}
              activityOptionsTarget={setAgentOptionsTarget}
            />
            {sidebarBody === 'agents' ? null : <WorkspaceViewTabs />}
            <SeveredTerminalDaemonBanner />
            <StalledTerminalDaemonBanner />
            {sidebarBody === 'agents' ? (
              <React.Suspense fallback={<div className="min-h-0 flex-1" />}>
                <ActivityThreadCollapseContext.Provider value={agentsCollapseState}>
                  <SidebarAgentsList
                    readFilter={agentReadFilter}
                    setReadFilter={setAgentReadFilter}
                    groupBy={agentGroupBy}
                    setGroupBy={setAgentGroupBy}
                    query={agentQuery}
                    setQuery={setAgentQuery}
                    optionsTarget={agentOptionsTarget}
                    scrollTopRef={agentsScrollTopRef}
                  />
                </ActivityThreadCollapseContext.Provider>
              </React.Suspense>
            ) : (
              <>
                <LocalGitToolchainScanBanner />
                <WorktreeList
                  scrollOffsetRef={worktreeScrollOffsetRef}
                  scrollAnchorRef={worktreeScrollAnchorRef}
                  workspaceBoardOpen={workspaceBoardOpen}
                  onWorktreeCardClick={closeWorkspaceBoard}
                  onWorkspaceBoardDragPreviewStart={previewWorkspaceBoardFromDrag}
                  onWorkspaceBoardDragPreviewCommit={solidifyWorkspaceBoardFromDrag}
                  onWorkspaceBoardDragPreviewCancel={cancelWorkspaceBoardDragPreview}
                />
                <HiddenProjectsSection repos={repos} />
              </>
            )}

            <SetupScriptPromptCard />

            <div className="relative shrink-0">
              {/* Fixed bottom toolbar */}
              <SidebarToolbar
                workspaceBoardOpen={workspaceBoardOpen}
                workspaceBoardDragPreviewOpen={workspaceBoardDragPreviewOpen}
                hideAccount={docked}
                onWorkspaceBoardToggle={toggleWorkspaceBoard}
              />
            </div>
          </>
        )}

        {sidebarOpen && affordance.visible ? (
          <div
            className={cn(
              'pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center gap-1.5 rounded-md border bg-worktree-sidebar-accent/95 px-4 text-center text-worktree-sidebar-accent-foreground shadow-xs',
              affordance.tone === 'blocked'
                ? 'border-destructive/70'
                : 'border-worktree-sidebar-ring/70'
            )}
          >
            {affordance.tone === 'busy' ? (
              <Loader2 className="size-5 animate-spin text-muted-foreground" />
            ) : (
              <FolderPlus className="size-5 text-muted-foreground" />
            )}
            <div className="text-sm font-medium">{affordance.label}</div>
            <div className="text-xs text-muted-foreground">{affordance.description}</div>
          </div>
        ) : null}

        {/* Resize handle */}
        {!docked && sidebarOpen && (
          <div
            data-sidebar-resize-handle=""
            className={cn(WORKTREE_SIDEBAR_RESIZE_HANDLE_CLASS_NAME, isResizing && 'bg-ring/10')}
            onMouseDown={onResizeStart}
          >
            <div
              className={cn(
                WORKTREE_SIDEBAR_RESIZE_HANDLE_LINE_CLASS_NAME,
                isResizing && 'bg-ring'
              )}
            />
          </div>
        )}
      </div>

      {/* Dialogs render outside sidebar to avoid clipping. Lazy-load them only
      for the modal that needs their flow-specific hooks and UI. */}
      <React.Suspense fallback={null}>
        {activeModal === 'edit-meta' ? <WorktreeMetaDialog /> : null}
        {activeModal === 'confirm-remove-folder' ? <RemoveFolderDialog /> : null}
        {activeModal === 'confirm-sleep-twin' ? <SleepTwinWorkspaceDialog /> : null}
        {activeModal === 'worktree-visibility' ? <WorktreeVisibilityDialog /> : null}
        {activeModal === 'forget-ssh-workspace' ? <ForgetSshWorkspaceDialog /> : null}
      </React.Suspense>
      {sidebarOpen ? <WindowSaveViewDialog /> : null}
      {sidebarOpen ? (
        <WorkspaceKanbanDrawer
          leftSidebarStyle={leftSidebarStyle}
          open={workspaceBoardRenderedOpen}
          statusBarVisible={statusBarVisible}
          dragPreview={workspaceBoardDragPreviewOpen}
          preserveOpenForMenu={workspaceBoardMenuOpen}
          onOpenChange={handleWorkspaceBoardOpenChange}
          onMenuOpenChange={setWorkspaceBoardMenuOpen}
        />
      ) : null}
      {showAgentDashboard ? (
        <React.Suspense fallback={null}>
          <AgentDashboardSidebarHost
            sidebarOpen={sidebarOpen}
            workspaceBoardOpen={workspaceBoardOpen}
            closeWorkspaceBoard={closeWorkspaceBoard}
            leftSidebarStyle={leftSidebarStyle}
            statusBarVisible={statusBarVisible}
          />
        </React.Suspense>
      ) : null}
    </TooltipProvider>
  )
}

export default React.memo(Sidebar)
