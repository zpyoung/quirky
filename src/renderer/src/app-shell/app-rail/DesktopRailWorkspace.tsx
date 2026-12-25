import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useAppStore } from '@/store'
import { useActiveRepo } from '@/store/selectors'
import { useVisibleWorktreeDiffComments } from '@/components/diff-comments/use-visible-worktree-diff-comments'
import { usePluginPanelBadges } from '@/components/right-sidebar/use-plugin-panel-badges'
import { isPluginPanelTabKey } from '../../../../shared/plugins/plugin-tab-key'
import { navigatePluginPanel } from '@/lib/plugin-panel-navigation'
import { useNeedsYouAvailable } from '@/components/needs-you/needs-you-activity-item'
import { useNeedsYouCount } from '@/components/needs-you/use-needs-you-view'
import { SidebarSettingsHelpMenu } from '@/components/sidebar/SidebarSettingsHelpMenu'
import { usePluginPanels, usePluginPanelsStore } from '@/store/plugin-panels'
import { resolvePluginPanelIcon } from '@/components/right-sidebar/plugin-panel-activity-items'
import {
  getPortsPanelOwnerKey,
  portsPanelHostForOwnerKey,
  portsPanelForwardTargetId
} from '@/components/right-sidebar/ports-panel-host'
import { hasVisibleOverlay } from '@/lib/visible-overlay'
import type { VirtualizedScrollAnchor } from '@/hooks/useVirtualizedScrollAnchor'
import type { TopLevelView } from '../../../../shared/ui-chrome-types'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'
import { isFolderRepo } from '../../../../shared/repo-kind'
import { AppRailShell } from './AppRailShell'
import { DockToolContent } from './DockToolContent'
import { RailWindowBar } from './RailWindowBar'
import { getBuiltinRailPages, getBuiltinRailTools } from './rail-items'
import {
  closeDesktopRailPage,
  openDesktopRailPage,
  publishDesktopDockSlots,
  selectDesktopRailPage,
  selectedRailPage,
  useDesktopDockRoutes
} from './desktop-dock-navigation'

export function DesktopRailWorkspace({
  activeView,
  center,
  page
}: {
  activeView: TopLevelView
  center: ReactNode
  page: ReactNode
}) {
  const { i18n } = useTranslation()
  useDesktopDockRoutes()
  const pluginPage = useAppStore((state) => state.activePluginPage)
  const activeWorktreeId = useAppStore((state) => state.activeWorktreeId)
  const activeRepo = useActiveRepo()
  const notes = useVisibleWorktreeDiffComments(activeWorktreeId).comments.length > 0
  const ssh = useAppStore((state) => {
    const host = portsPanelHostForOwnerKey(getPortsPanelOwnerKey(state, activeWorktreeId))
    return (
      host.kind === 'direct-ssh' ||
      host.kind === 'host-scoped' ||
      portsPanelForwardTargetId(host, state.runtimeEnvironments) !== null
    )
  })
  const pluginEnabled = useAppStore((state) => state.settings?.pluginSystemEnabled === true)
  const panels = usePluginPanels()
  const needsYouCount = useNeedsYouCount()
  const needsYouAvailable = useNeedsYouAvailable()
  const installed = usePluginPanelsStore((s) => s.plugins)
  const dockPanels = useMemo(
    () =>
      pluginEnabled
        ? panels.filter(
            (panel) => panel.dock || (panel.location !== 'main' && panel.location !== 'page')
          )
        : [],
    [pluginEnabled, panels]
  )
  const badges = usePluginPanelBadges(dockPanels, installed)
  const panelErrors = usePluginPanelsStore((s) => s.panelErrors)
  const scrollOffsetRef = useRef(0)
  const scrollAnchorRef = useRef<VirtualizedScrollAnchor | null>(null)
  const pageOpen = activeView !== 'terminal'
  const activePage = selectedRailPage(activeView, pluginPage)
  const aggregate = parseWorkspaceKey(activeWorktreeId ?? '')?.type === 'folder'
  const kind = !activeWorktreeId
    ? 'none'
    : aggregate || (activeRepo && isFolderRepo(activeRepo))
      ? 'folder'
      : 'git'
  const tools = useMemo(() => {
    const builtin = getBuiltinRailTools()
      .filter(({ id }) => id !== 'needs-you' || needsYouAvailable)
      .map((item) => {
        if (item.id === 'needs-you') {
          item.badge = needsYouCount
        }
        return item
      })
    for (const panel of dockPanels) {
      const badge = badges?.[panel.tabKey]
      builtin.push({
        id: panel.tabKey,
        label: panel.title,
        icon: resolvePluginPanelIcon(panel.icon),
        canOpenAsPage: panel.dock,
        badge: badge?.badgeCount,
        badgeLabel: badge?.badgeLabel,
        failed: panelErrors[panel.tabKey] === true
      })
    }
    return builtin
    // Labels use translate(), so the language invalidates the resolved strings.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [i18n.language, badges, panelErrors, needsYouAvailable, needsYouCount, dockPanels])
  const pages = getBuiltinRailPages()
  if (pluginEnabled) {
    for (const panel of panels) {
      if (panel.location === 'page') {
        pages.push({
          id: panel.tabKey,
          label: panel.title,
          icon: resolvePluginPanelIcon(panel.icon)
        })
      }
    }
  }

  useEffect(() => {
    if (!pageOpen) {
      return
    }
    const escape = (event: KeyboardEvent): void => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !event.isComposing &&
        !hasVisibleOverlay()
      ) {
        event.preventDefault()
        closeDesktopRailPage()
      }
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [pageOpen])

  return (
    <AppRailShell
      workspace={{ kind, ssh, aggregate, notes }}
      tools={tools}
      pages={pages}
      activePage={activePage}
      pageOpen={pageOpen}
      onBackToWorkspace={closeDesktopRailPage}
      onSelectRailPage={selectDesktopRailPage}
      onOpenToolPage={(id) => {
        const state = useAppStore.getState()
        if (isPluginPanelTabKey(id)) {
          const target = badges?.[id]?.open
          if (target) {
            navigatePluginPanel(
              { tabId: `page:${id}`, generation: target.generation },
              { slotId: target.slotId, projectKey: target.projectKey }
            )
          }
          openDesktopRailPage(id)
        } else if (id === 'heimdall') {
          state.openHeimdallPage()
        }
      }}
      onVisibleToolsChange={publishDesktopDockSlots}
      renderTool={(id, visible) => (
        <DockToolContent
          id={id}
          visible={visible}
          target={badges?.[id]?.open}
          scrollOffsetRef={scrollOffsetRef}
          scrollAnchorRef={scrollAnchorRef}
        />
      )}
      windowBar={(open, toggleTool) => (
        <RailWindowBar
          pageOpen={pageOpen}
          returnToWorkspace={closeDesktopRailPage}
          needsYouOpen={!pageOpen && Object.values(open).includes('needs-you')}
          toggleNeedsYou={() => toggleTool('needs-you')}
        />
      )}
      center={center}
      page={page}
      account={<SidebarSettingsHelpMenu rail />}
    />
  )
}
