import { memo, Suspense, useCallback, useEffect, useRef } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { lazyWithRetry as lazy } from '@/lib/lazy-with-retry'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import { selectWorkstreamHasDashboard } from '@/fork-workstreams/workstream-selectors'
import Sidebar from '../components/Sidebar'
import RightSidebar from '../components/right-sidebar'
import { RecoverableRenderErrorBoundary } from '../components/error-boundaries/RecoverableRenderErrorBoundary'
import { IssueQuickCreateDialog } from '../components/issues/IssueQuickCreateDialog'
import { IssueStartWorkDialog } from '../components/issues/IssueStartWorkDialog'
import { IssuesTriageBadgeRetainer } from '../components/issues/IssuesTriageBadgeRetainer'
import { FloatingTerminalToggleButton } from '../components/floating-terminal/FloatingTerminalToggleButton'
import { AvatarFloatingButton } from '../components/avatar/AvatarFloatingButton'
import { WorkstreamBreadcrumb } from '../components/fork-workstreams/WorkstreamBreadcrumb'
import { openWorkstreamOrchestrator } from '../components/fork-workstreams/WorkstreamsSidebarSection'
import { TerminalWorkbenchContainer } from '../components/TerminalWorkbenchContainer'
import type { VirtualizedScrollAnchor } from '../hooks/useVirtualizedScrollAnchor'
import { TitlebarLeftControls } from './TitlebarLeftControls'
import { RightSidebarToggle, TitlebarMainStrip } from './TitlebarMainStrip'
import type { AppChromeLayout } from './use-app-chrome-layout'
import type { FloatingWorkspacePanelState } from './use-floating-workspace-panel'
import { isPairedWebClientWindow } from '@/lib/desktop-window-chrome'
import { DesktopRailWorkspace } from './app-rail/DesktopRailWorkspace'
import { closeDesktopRailPage } from './app-rail/desktop-dock-navigation'
import { RailPageModeProvider } from '@/components/rail-page/rail-page-mode'
import { RailPageBand, RailPageHeader } from '@/components/rail-page/RailPage'

// Skips the shell render each workspace switch causes; its props only change on toggle.
const MemoFloatingTerminalToggleButton = memo(FloatingTerminalToggleButton)

const Landing = lazy(() => import('../components/Landing'))
const WorktreeCreationPanel = lazy(
  () => import('../components/worktree-creation/WorktreeCreationPanel')
)
const TaskPage = lazy(() => import('../components/task-page/TaskPage'))
const AutomationsPage = lazy(() => import('../components/automations/AutomationsPage'))
const HeimdallPage = lazy(() => import('../fork-heimdall/HeimdallPage'))
const Settings = lazy(() => import('../components/settings/Settings'))
const SkillsPage = lazy(() => import('../components/skills/SkillsPage'))
const WorkspaceSpacePage = lazy(() => import('../components/workspace-space/WorkspaceSpacePage'))
const MobilePage = lazy(() => import('../components/mobile/MobilePage'))
const WorkstreamArchivePage = lazy(
  () => import('../components/fork-workstreams/WorkstreamArchivePage')
)
const WorkstreamDashboardPage = lazy(
  () => import('../components/fork-workstreams/dashboard/WorkstreamDashboardPage')
)
const IssuesPage = lazy(() => import('../components/issues/IssuesPage'))
const AvatarRulesView = lazy(() => import('../components/avatar/AvatarRulesView'))
const ArtifactsPage = lazy(() => import('../components/artifacts/ArtifactsPage'))
const PluginsPage = lazy(() => import('../components/rail-page/PluginsPage'))
const PluginPanel = lazy(() => import('../components/right-sidebar/PluginPanel'))
const Terminal = lazy(() => import('../components/Terminal'))

type WorktreeSidebarScrollRefs = {
  scrollOffsetRef: React.MutableRefObject<number>
  scrollAnchorRef: React.MutableRefObject<VirtualizedScrollAnchor>
}

function WorktreeSidebar({
  layout,
  scrollRefs
}: {
  layout: AppChromeLayout
  scrollRefs: WorktreeSidebarScrollRefs
}): React.JSX.Element {
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="sidebar.worktrees"
      surface="sidebar"
      resetKey={layout.activeView}
      title={translate('auto.App.1468601e7b', 'The workspace list hit an error.')}
      description={
        layout.leftTitlebarChromeLayout.shouldMount
          ? translate(
              'auto.App.bdc71dddc9',
              'The active workspace remains open. Retry the list or switch views.'
            )
          : translate(
              'auto.App.cba0fafda5',
              'The active page remains open. Retry the list or switch views.'
            )
      }
    >
      <Sidebar
        worktreeScrollOffsetRef={scrollRefs.scrollOffsetRef}
        worktreeScrollAnchorRef={scrollRefs.scrollAnchorRef}
      />
    </RecoverableRenderErrorBoundary>
  )
}

/** Shows the dashboard while its workstream's host supports it; otherwise opens the orchestrator chat. */
function WorkstreamDashboardRoute(): React.JSX.Element | null {
  const workstream = useAppStore((s) =>
    s.activeWorkstreamDashboardId ? s.workstreamsById[s.activeWorkstreamDashboardId] : undefined
  )
  const hasDashboard = useAppStore((s) =>
    s.activeWorkstreamDashboardId
      ? selectWorkstreamHasDashboard(s, s.activeWorkstreamDashboardId)
      : false
  )
  const setActiveView = useAppStore((s) => s.setActiveView)
  const setRightSidebarOpen = useAppStore((s) => s.setRightSidebarOpen)
  const setRightSidebarTab = useAppStore((s) => s.setRightSidebarTab)
  const hostCannotServeDashboard =
    workstream !== undefined && workstream.archivedAt === null && !hasDashboard

  useEffect(() => {
    if (workstream && hostCannotServeDashboard) {
      setActiveView('terminal')
      openWorkstreamOrchestrator(workstream, { setRightSidebarOpen, setRightSidebarTab })
    }
  }, [workstream, hostCannotServeDashboard, setActiveView, setRightSidebarOpen, setRightSidebarTab])

  return hostCannotServeDashboard ? null : <WorkstreamDashboardPage />
}

function BackToDock() {
  return (
    <Button size="xs" variant="ghost" onClick={closeDesktopRailPage}>
      <ArrowLeft />
      {translate('fork.heimdall.page.back', 'Back')}
    </Button>
  )
}

function ActivePage({
  layout,
  rail = false
}: {
  layout: AppChromeLayout
  rail?: boolean
}): React.JSX.Element {
  const { activeView, hasActiveWorktree, activePendingCreationId, creationLayoutActive } = layout
  const issuesPageData = useAppStore((s) => s.issuesPageData)
  const activePluginPage = useAppStore((s) => s.activePluginPage)
  const pluginTitle = usePluginPanelsStore((s) => {
    if (activeView === 'plugin-page' && activePluginPage) {
      for (const plugin of s.plugins) {
        const panel = plugin.panels.find(({ tabKey }) => tabKey === activePluginPage)
        if (panel) {
          return panel.title
        }
      }
    }
    return null
  })
  return (
    <>
      {activeView === 'settings' ? <Settings /> : null}
      {activeView === 'skills' ? <SkillsPage /> : null}
      {activeView === 'tasks' ? <TaskPage /> : null}
      {activeView === 'automations' ? <AutomationsPage /> : null}
      {activeView === 'artifacts' ? <ArtifactsPage /> : null}
      {activeView === 'plugins' ? <PluginsPage onClose={closeDesktopRailPage} /> : null}
      {activeView === 'plugin-page' && activePluginPage ? (
        <>
          {rail ? (
            <RailPageHeader
              title={pluginTitle ?? translate('appRail.pages.plugins', 'Plugins')}
              actions={<BackToDock />}
            />
          ) : null}
          <PluginPanel key={activePluginPage} tabKey={activePluginPage} />
        </>
      ) : null}
      {activeView === 'heimdall' ? <HeimdallPage /> : null}
      {activeView === 'space' ? <WorkspaceSpacePage /> : null}
      {activeView === 'mobile' ? <MobilePage /> : null}
      {/* Why: a persisted 'ledger' view predates Issues and opens the same page. */}
      {activeView === 'issues' || activeView === 'ledger' ? (
        <>
          {rail ? (
            <RailPageBand>
              <BackToDock />
            </RailPageBand>
          ) : null}
          <IssuesPage {...issuesPageData} />
        </>
      ) : null}
      {activeView === 'workstreams-archive' ? <WorkstreamArchivePage /> : null}
      {activeView === 'workstream-dashboard' ? <WorkstreamDashboardRoute /> : null}
      {activeView === 'avatar-rules' ? <AvatarRulesView /> : null}
      {activeView === 'terminal' && creationLayoutActive && activePendingCreationId ? (
        <WorktreeCreationPanel
          creationId={activePendingCreationId}
          reserveCollapsedSidebarHeaderSpace={!rail && layout.leftTitlebarChromeLayout.isFloating}
        />
      ) : null}
      {activeView === 'terminal' && !hasActiveWorktree && !creationLayoutActive ? (
        <Landing />
      ) : null}
    </>
  )
}

function TerminalSurface({ layout }: { layout: AppChromeLayout }) {
  return layout.shouldMountTerminalWorkbench ? (
    <TerminalWorkbenchContainer isVisible={layout.terminalWorkbenchVisible}>
      <Suspense fallback={null}>
        <RecoverableRenderErrorBoundary
          boundaryId="terminal.workbench"
          surface="terminal-workbench"
          resetKey="terminal"
          title={translate('auto.App.5a9519aef0', 'The workspace workbench hit an error.')}
          description={translate(
            'auto.App.98d4ea2823',
            'Terminal, browser, or editor rendering failed in this workspace. Retry to remount it.'
          )}
        >
          <Terminal />
        </RecoverableRenderErrorBoundary>
      </Suspense>
    </TerminalWorkbenchContainer>
  ) : null
}

function PageSurface({ layout, rail }: { layout: AppChromeLayout; rail: boolean }) {
  return (
    <Suspense fallback={null}>
      <RecoverableRenderErrorBoundary
        boundaryId={`page.${layout.activeView}`}
        surface="page"
        resetKey={layout.activeView}
        title={translate('auto.App.b7a714db1e', 'This page hit an error.')}
        description={translate(
          'auto.App.03a14f6b5b',
          'Retry the page or navigate to another Quirky surface.'
        )}
      >
        <RailPageModeProvider value={rail}>
          <ActivePage layout={layout} rail={rail} />
        </RailPageModeProvider>
      </RecoverableRenderErrorBoundary>
    </Suspense>
  )
}

/** The left sidebar + titlebar + page/workbench content area + right sidebar. */
export function AppWorkspaceShell(props: {
  layout: AppChromeLayout
  floatingWorkspace: FloatingWorkspacePanelState
}): React.JSX.Element {
  const { layout, floatingWorkspace } = props
  const titlebarLeftControls = <TitlebarLeftControls layout={layout} />
  const titlebarMainStrip = <TitlebarMainStrip layout={layout} />
  // Why: keep virtualized scroll memory above the sidebar's workspace/landing remount so the left list doesn't restart at scrollTop 0.
  const scrollOffsetRef = useRef(0)
  const scrollAnchorRef = useRef<VirtualizedScrollAnchor>(null)
  const sidebarScrollRefs = { scrollOffsetRef, scrollAnchorRef }
  const statusBarVisible = useAppStore((s) => s.statusBarVisible)
  const { setOpenWithFocus } = floatingWorkspace
  const toggleFloatingWorkspace = useCallback(
    () => setOpenWithFocus((open) => !open),
    [setOpenWithFocus]
  )
  const desktop = !isPairedWebClientWindow()
  const floatingToggle = floatingWorkspace.showToggleButton ? (
    <MemoFloatingTerminalToggleButton
      open={floatingWorkspace.open}
      onToggle={toggleFloatingWorkspace}
    />
  ) : null

  return (
    // Why: workspace activation is a hot path; activeWorktreeId in reset keys would remount whole surfaces during wake.
    <RecoverableRenderErrorBoundary
      boundaryId="app.workspace-shell"
      surface="workspace-shell"
      resetKey={layout.activeView}
      title={translate('auto.App.df1d56bf87', 'The workspace shell hit an error.')}
      description={translate(
        'auto.App.8504ddf267',
        'The app is still running. Retry the shell or use the menu to report the crash details.'
      )}
    >
      <div className="flex flex-row flex-1 min-h-0 overflow-hidden">
        <IssuesTriageBadgeRetainer />
        <IssueQuickCreateDialog />
        <IssueStartWorkDialog />
        {desktop ? (
          <DesktopRailWorkspace
            activeView={layout.activeView}
            center={
              <div
                data-app-page-column=""
                className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
              >
                {layout.workspaceChromeActive ? <WorkstreamBreadcrumb /> : null}
                <TerminalSurface layout={layout} />
                {layout.activeView === 'terminal' ? <PageSurface layout={layout} rail /> : null}
              </div>
            }
            page={<PageSurface layout={layout} rail />}
          />
        ) : (
          <>
            {/* Why: keep the non-workspace titlebar inside this left+center wrapper so it doesn't span over the right-sidebar column. */}
            <div className="flex flex-col flex-1 min-w-0 min-h-0">
              {/* Why: workspace view drops the full-width titlebar so tab groups extend to the top; settings/landing/tasks keep it. */}
              {!layout.leftTitlebarChromeLayout.shouldMount ? (
                <div className="titlebar">
                  <div className="flex items-center shrink-0 mr-2">{titlebarLeftControls}</div>
                  {titlebarMainStrip}
                </div>
              ) : null}
              <div className="flex flex-row flex-1 min-h-0 overflow-hidden">
                {layout.showSidebar ? (
                  layout.leftTitlebarChromeLayout.shouldMount ? (
                    /* Why: when the sidebar is collapsed, take this titlebar-height header out of flex layout so the terminal/editor reclaim the left edge. */
                    <div
                      className={`flex min-h-0 flex-col shrink-0${layout.sidebarOpen ? '' : ' relative w-0 overflow-visible'}`}
                    >
                      <div
                        // Why: floating titlebar-left occludes the center column's border-l seam; border-r restores that line, w-max sizes it to its own controls.
                        className={`titlebar-left${
                          layout.leftTitlebarChromeLayout.isFloating
                            ? ' titlebar-left-floating absolute top-0 left-0 z-10 w-max border-r border-border'
                            : ''
                        }`}
                        style={{
                          // Why: custom sidebar appearances are scoped to the sidebar root; mirror those vars onto the header in the same left-column panel.
                          ...(layout.sidebarOpen ? layout.leftSidebarStyle : undefined),
                          // Why: size from the wrapper's live width so the header tracks in-flight drag resizes (persisted to Zustand only on mouseup).
                          width: layout.sidebarOpen ? '100%' : undefined
                        }}
                      >
                        {titlebarLeftControls}
                      </div>
                      {/* Why: flex-1/min-h-0 slot needed under the fixed 36px header, else the sidebar collapses to content height and loses its scroll viewport. */}
                      <div className="flex min-h-0 flex-1">
                        <WorktreeSidebar layout={layout} scrollRefs={sidebarScrollRefs} />
                      </div>
                    </div>
                  ) : (
                    <WorktreeSidebar layout={layout} scrollRefs={sidebarScrollRefs} />
                  )
                ) : null}
                <div className="flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden">
                  {/* Why: automations own their page header; the stacked titlebar would be an empty 36px stripe. */}
                  {layout.stackedSidebarOpen && layout.activeView !== 'automations' ? (
                    <div className="titlebar">{titlebarMainStrip}</div>
                  ) : null}
                  {/* Why: the titlebar strip is absent in the default layout, so the breadcrumb sits above the workbench in every layout. */}
                  {layout.workspaceChromeActive ? <WorkstreamBreadcrumb /> : null}
                  <div className="relative flex flex-1 min-w-0 min-h-0 overflow-hidden">
                    {/* Why: match the RightSidebar header's 36px/top-0 so the toggle's vertical center is identical open vs closed — else the icon jitters. */}
                    {layout.workspaceChromeActive && !layout.rightSidebarOpen && (
                      <div
                        className="absolute top-0 z-10 flex items-center h-[36px]"
                        style={
                          {
                            // Why: --window-controls-width keeps the toggle clear of the fixed window-controls overlay (138px on custom chrome, 0px otherwise); no internal spacer — one would cover the pane-actions Ellipsis button with an unclickable div.
                            right: 'var(--window-controls-width)',
                            WebkitAppRegion: 'no-drag'
                          } as React.CSSProperties
                        }
                      >
                        {layout.showRightSidebarControls ? <RightSidebarToggle /> : null}
                      </div>
                    )}
                    <div data-app-page-column="" className="flex flex-1 min-w-0 min-h-0 flex-col">
                      <TerminalSurface layout={layout} />
                      <PageSurface layout={layout} rail={false} />
                    </div>
                    {statusBarVisible ? null : <AvatarFloatingButton />}
                  </div>
                </div>
              </div>
            </div>
            {/* Why: keep the shell mounted for layout stability (heavy panels disconnect while closed); unmount on the distraction-free tasks view. */}
            {layout.showRightSidebarControls ? (
              <RecoverableRenderErrorBoundary
                boundaryId="right-sidebar"
                surface="right-sidebar"
                resetKey={
                  layout.rightSidebarTab === 'explorer'
                    ? `${layout.rightSidebarTab}:${layout.rightSidebarExplorerView}`
                    : layout.rightSidebarTab
                }
                title={translate('auto.App.ed6b168d00', 'The right sidebar hit an error.')}
                description={translate(
                  'auto.App.8d1e160ed1',
                  'Retry the sidebar or switch tabs to reload this surface.'
                )}
              >
                <RightSidebar />
              </RecoverableRenderErrorBoundary>
            ) : null}
          </>
        )}
        {/* Outside the page column so the trigger stacks above either right sidebar. */}
        {floatingToggle}
      </div>
    </RecoverableRenderErrorBoundary>
  )
}
