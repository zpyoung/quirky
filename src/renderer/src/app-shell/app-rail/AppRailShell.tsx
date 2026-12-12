import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { isPluginPanelTabKey } from '../../../../shared/plugins/plugin-tab-key'
import { AppRails } from './AppRails'
import { DockFrame } from './DockFrame'
import {
  dockGroups,
  dockHome,
  DOCK_SLOTS,
  isPageHidden,
  resolveDockOpen,
  toolApplies,
  type DockSlot,
  type DockOpenTools,
  type DockToolId,
  type DockWorkspace,
  type RailPageId
} from './dock-layout'
import { dockLayoutStore, useDockLayout } from './dock-layout-store'
import type { RailPageItem, RailToolItem } from './rail-items'
import { RailToolShortcut, useRailShortcuts } from './RailToolShortcut'

type AppRailShellProps = {
  workspace: DockWorkspace
  tools: readonly RailToolItem[]
  pages: readonly RailPageItem[]
  activePage: RailPageId | null
  pageOpen: boolean
  onBackToWorkspace: () => void
  onSelectRailPage: (id: RailPageId) => void
  onOpenToolPage: (id: DockToolId) => void
  onVisibleToolsChange: (open: DockOpenTools | null) => void
  renderTool: (id: DockToolId, visible: boolean) => ReactNode
  windowBar: (open: DockOpenTools, toggleTool: (id: DockToolId) => boolean) => ReactNode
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
  onVisibleToolsChange,
  renderTool,
  windowBar,
  center,
  page,
  account
}: AppRailShellProps) {
  const layout = useDockLayout()
  const [shortcutTool, setShortcutTool] = useState<DockToolId | null>(null)
  const pendingDockFocus = useRef<{
    frame: number
    onFocusIn: (event: FocusEvent) => void
  } | null>(null)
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

  useLayoutEffect(() => {
    onVisibleToolsChange(pageOpen ? null : open)
  }, [onVisibleToolsChange, open, pageOpen])

  function cancelPendingDockFocus(): void {
    const pending = pendingDockFocus.current
    if (!pending) {
      return
    }
    pendingDockFocus.current = null
    cancelAnimationFrame(pending.frame)
    document.removeEventListener('focusin', pending.onFocusIn, true)
  }

  function toggleTool(id: DockToolId): boolean {
    const tool = toolById.get(id)
    if (!tool || !toolApplies(id, workspace)) {
      return false
    }
    const slot = dockHome(layout, id)
    cancelPendingDockFocus()
    if (pageOpen) {
      onBackToWorkspace()
    } else if (open[slot] === id) {
      dispatch({ type: 'close', slot })
      return true
    }
    dispatch({ type: 'open', id })
    const opener = document.activeElement
    let focusMoved = false
    const onFocusIn = (event: FocusEvent): void => {
      if (event.target !== opener) {
        focusMoved = true
      }
    }
    document.addEventListener('focusin', onFocusIn, true)
    const pending = { frame: 0, onFocusIn }
    pending.frame = requestAnimationFrame(() => {
      document.removeEventListener('focusin', onFocusIn, true)
      if (pendingDockFocus.current !== pending || focusMoved) {
        return
      }
      pendingDockFocus.current = null
      const active = document.activeElement
      if (active instanceof HTMLElement && active !== document.body && active !== opener) {
        return
      }
      document
        .querySelector<HTMLElement>(`[data-dock-tool="${id}"]`)
        ?.focus({ preventScroll: true })
    })
    pendingDockFocus.current = pending
    return true
  }

  useRailShortcuts(toggleTool)
  const shortcutItem = shortcutTool ? toolById.get(shortcutTool) : undefined
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-sidebar" data-app-rail-shell="">
      {windowBar(open, toggleTool)}
      <AppRails
        groups={groups}
        open={open}
        visiblePages={visiblePages}
        hiddenPages={hiddenPages}
        hiddenTools={hiddenTools}
        activePage={activePage}
        pageOpen={pageOpen}
        dispatch={dispatch}
        selectTool={toggleTool}
        selectPage={(id) => (id === activePage ? onBackToWorkspace() : onSelectRailPage(id))}
        configureShortcut={setShortcutTool}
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
      {shortcutItem ? (
        <RailToolShortcut
          key={shortcutItem.id}
          item={shortcutItem}
          close={() => setShortcutTool(null)}
        />
      ) : null}
    </div>
  )
}
