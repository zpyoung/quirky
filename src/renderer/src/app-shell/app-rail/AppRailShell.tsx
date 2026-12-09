import type { ReactNode } from 'react'
import { isPluginPanelTabKey } from '../../../../shared/plugins/plugin-tab-key'
import { AppRails } from './AppRails'
import { DockFrame } from './DockFrame'
import {
  dockGroups,
  DOCK_SLOTS,
  isPageHidden,
  resolveDockOpen,
  toolApplies,
  type DockSlot,
  type DockToolId,
  type DockWorkspace,
  type RailPageId
} from './dock-layout'
import { dockLayoutStore, useDockLayout } from './dock-layout-store'
import type { RailPageItem, RailToolItem } from './rail-items'

type AppRailShellProps = {
  workspace: DockWorkspace
  tools: readonly RailToolItem[]
  pages: readonly RailPageItem[]
  activePage: RailPageId | null
  pageOpen: boolean
  onBackToWorkspace: () => void
  onSelectRailPage: (id: RailPageId) => void
  onOpenToolPage: (id: DockToolId) => void
  configureShortcut: (id: DockToolId) => void
  renderTool: (id: DockToolId, visible: boolean) => ReactNode
  windowBar: ReactNode
  center: ReactNode
  page: ReactNode
  account: ReactNode
}

export function AppRailShell({
  workspace,
  tools,
  pages,
  activePage,
  pageOpen,
  onBackToWorkspace,
  onSelectRailPage,
  onOpenToolPage,
  configureShortcut,
  renderTool,
  windowBar,
  center,
  page,
  account
}: AppRailShellProps) {
  const layout = useDockLayout()
  const plugins = tools.map(({ id }) => id).filter(isPluginPanelTabKey)
  const placements = dockGroups(layout, plugins)
  const toolById = new Map(tools.map((tool) => [tool.id, tool]))
  const groups: Record<DockSlot, RailToolItem[]> = {
    'left-top': [],
    'left-bottom': [],
    'right-top': [],
    'right-bottom': [],
    'bottom-left': [],
    'bottom-right': []
  }
  const hiddenTools: RailToolItem[] = []
  const available = new Set<DockToolId>()
  for (const slot of DOCK_SLOTS) {
    for (const id of placements[slot]) {
      const tool = toolById.get(id)
      if (!tool || !toolApplies(id, workspace)) {
        continue
      }
      if (layout.hiddenTools.includes(id)) {
        hiddenTools.push(tool)
      } else {
        groups[slot].push(tool)
        available.add(id)
      }
    }
  }
  const open = resolveDockOpen(layout, placements, available)
  const visiblePages: RailPageItem[] = []
  const hiddenPages: RailPageItem[] = []
  for (const item of pages) {
    const list = isPageHidden(layout, item.id) ? hiddenPages : visiblePages
    list.push(item)
  }
  const dispatch = dockLayoutStore.dispatch
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-sidebar" data-app-rail-shell="">
      {windowBar}
      <AppRails
        groups={groups}
        open={open}
        visiblePages={visiblePages}
        hiddenPages={hiddenPages}
        hiddenTools={hiddenTools}
        activePage={activePage}
        pageOpen={pageOpen}
        dispatch={dispatch}
        selectTool={(id, slot) => {
          if (pageOpen) {
            onBackToWorkspace()
            dispatch({ type: 'open', id })
          } else if (open[slot] === id) {
            dispatch({ type: 'close', slot })
          } else {
            dispatch({ type: 'open', id })
          }
        }}
        selectPage={(id) => (id === activePage ? onBackToWorkspace() : onSelectRailPage(id))}
        configureShortcut={configureShortcut}
        account={account}
      >
        <DockFrame
          sizes={layout.sizes}
          open={open}
          items={tools}
          dispatch={dispatch}
          renderTool={renderTool}
          openAsPage={onOpenToolPage}
          center={center}
          page={page}
          pageOpen={pageOpen}
        />
      </AppRails>
    </div>
  )
}
