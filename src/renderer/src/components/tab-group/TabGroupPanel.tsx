import { Bot } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useWorkspacePaneProjection } from './workspace-pane-projection'
import { useCallback, useMemo } from 'react'
import { useDroppable } from '@dnd-kit/core'
import { useAppStore } from '../../store'
import TabBar from '../tab-bar/TabBar'

import { TabBarQuickCommandsButton } from '../tab-bar/TabBarQuickCommandsButton'
import { TabGroupPaneActionsMenu } from './TabGroupPaneActionsMenu'
import { useTabGroupWorkspaceModel } from './useTabGroupWorkspaceModel'
import { closeTerminalTab } from '../terminal/terminal-tab-actions'
import { resolveGroupTabFromVisibleId } from './tab-group-visible-id'
import { getTabPaneBodyDroppableId, type HoveredTabInsertion } from './useTabDragSplit'
import { tabGroupBodyAnchorName } from './tab-group-body-anchor'
import { registerTabGroupBody } from './tab-group-body-geometry'
import { observeTabGroupBodyGridSize } from '@/runtime/sync-runtime-graph'
import type { TabGroup } from '../../../../shared/tab-types'
import type { ClientHostedBrowserRow } from '../../../../shared/client-hosted-browser-rows'
import { useClientHostedBrowserRows } from '@/lib/pane-manager/client-hosted-browser-row-state'
import { resolveClientHostedBrowserRowStripGroupId } from '../tab-bar/client-hosted-browser-row-strip-placement'
import { useEditorGroupFileDropOwner } from '../editor/use-editor-group-file-drop-owner'
import { cn } from '@/lib/utils'
import { PluginMainTab } from '../plugin-tab/PluginMainTab'
import { RuntimePluginMainTab } from '../plugin-tab/RuntimePluginMainTab'
import { RUNTIME_PLUGIN_TAB_PREFIX } from '../../../../shared/plugins/plugin-tab-key'
import { isFocusKeepingPress } from '@/lib/focus-keeping-press'
import { TabGroupEditorSlot } from './TabGroupEditorSlot'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import { getFloatingTerminalDragSurface } from '../floating-terminal/floating-terminal-panel-drag-target'

const EMPTY_GROUPS: readonly TabGroup[] = []
const EMPTY_CLIENT_HOSTED_ROWS: readonly ClientHostedBrowserRow[] = []

export default function TabGroupPanel({
  groupId,
  worktreeId,
  isVisible,
  isFocused,
  hasSplitGroups,
  markdownAnnotationsEnabled = true,
  touchesRightEdge,
  touchesLeftEdge,
  touchesBottomEdge = false,
  suppressLeftBorder = false,
  suppressRightBorder = false,
  suppressBottomBorder = false,
  reservedRightWidth,
  reserveClosedExplorerToggleSpace,
  reserveCollapsedSidebarHeaderSpace,
  isTabDragActive = false,
  hoveredTabInsertion = null
}: {
  groupId: string
  worktreeId: string
  isVisible: boolean
  isFocused: boolean
  hasSplitGroups: boolean
  reservedRightWidth?: number
  /** Off for scratch workspaces (the floating panel) whose markdown is not a review surface. */
  markdownAnnotationsEnabled?: boolean
  touchesRightEdge: boolean
  touchesLeftEdge: boolean
  touchesBottomEdge?: boolean
  suppressLeftBorder?: boolean
  suppressRightBorder?: boolean
  suppressBottomBorder?: boolean
  reserveClosedExplorerToggleSpace: boolean
  reserveCollapsedSidebarHeaderSpace: boolean
  isTabDragActive?: boolean
  hoveredTabInsertion?: HoveredTabInsertion | null
}): React.JSX.Element {
  const floating = worktreeId === FLOATING_TERMINAL_WORKTREE_ID
  const rightSidebarOpen = useAppStore(
    (state) => state.desktopDockSlots !== undefined || state.rightSidebarOpen
  )
  const sidebarOpen = useAppStore(
    (state) => state.desktopDockSlots !== undefined || state.sidebarOpen
  )
  const model = useTabGroupWorkspaceModel({ groupId, worktreeId })
  const projection = useWorkspacePaneProjection(worktreeId)
  const ownsAvatar = projection?.avatarGroupId === groupId
  const avatarSelected = ownsAvatar && projection?.avatarSelected === true
  const showTools = projection?.toolsEnabled !== false
  const {
    activeTab: storedActiveTab,
    agentSessionItems,
    browserItems,
    commands,
    editorItems,
    tabBarOrder,
    terminalTabs
  } = model
  const activeTab = avatarSelected || !showTools ? null : storedActiveTab
  // Why: one strip owns the worktree's client-hosted rows, or every split repeats them.
  const ownsClientHostedRows = useAppStore(
    (state) =>
      resolveClientHostedBrowserRowStripGroupId(
        state.groupsByWorktree[worktreeId] ?? EMPTY_GROUPS
      ) === groupId
  )
  const worktreeClientHostedRows = useClientHostedBrowserRows(worktreeId)
  const clientHostedRows = ownsClientHostedRows
    ? worktreeClientHostedRows
    : EMPTY_CLIENT_HOSTED_ROWS
  const { setNodeRef: setBodyDropRef } = useDroppable({
    id: getTabPaneBodyDroppableId(groupId),
    data: {
      kind: 'pane-body',
      groupId,
      worktreeId
    },
    disabled: !isTabDragActive
  })
  const setBodyRef = useCallback(
    (node: HTMLDivElement | null) => {
      setBodyDropRef(node)
      if (!node) {
        return undefined
      }
      const unregisterBody = registerTabGroupBody(groupId, node)
      const stopGridSizeReport = observeTabGroupBodyGridSize(node)
      return () => {
        unregisterBody()
        stopGridSizeReport()
        setBodyDropRef(null)
      }
    },
    [groupId, setBodyDropRef]
  )
  const attachEditorFileDropOwner = useEditorGroupFileDropOwner({ worktreeId, groupId })
  // Why: per-group anchor-name lets the worktree-level overlay position panes via CSS anchor positioning, so moving a tab between groups re-targets the anchor instead of remounting xterm (loses alt-screen TUI state) or reloading `<webview>`.
  const bodyAnchorName = tabGroupBodyAnchorName(groupId)
  // Why: memoize so a fresh style object each render doesn't break downstream memoization keyed on referential equality.
  const bodyAnchorStyle = useMemo(
    () => ({ anchorName: bodyAnchorName }) as React.CSSProperties,
    [bodyAnchorName]
  )

  const tabBar = (
    <TabBar
      fixedLeadingTab={
        ownsAvatar ? (
          <button
            type="button"
            role="tab"
            data-testid="avatar-workspace-tab"
            aria-selected={avatarSelected}
            className={cn(
              'flex h-full shrink-0 items-center gap-1.5 rounded-md px-3 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
              avatarSelected
                ? 'bg-accent text-accent-foreground'
                : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
            )}
            onClick={projection?.selectAvatar}
          >
            <Bot className="size-3.5" />
            {translate('components.avatar.header.name', 'Avatar')}
          </button>
        ) : undefined
      }
      creationDisabled={!showTools}
      hideToolTabs={!showTools}
      tabs={showTools ? terminalTabs : []}
      activeTabId={
        activeTab?.contentType === 'terminal'
          ? activeTab.entityId
          : activeTab?.contentType === 'agent-session'
            ? activeTab.id
            : null
      }
      groupId={groupId}
      onCloseSplitPane={hasSplitGroups && !ownsAvatar ? commands.closeGroup : undefined}
      worktreeId={worktreeId}
      expandedPaneByTabId={model.expandedPaneByTabId}
      onActivate={commands.activateTerminal}
      onClose={(terminalId) => {
        const item = resolveGroupTabFromVisibleId(model.groupTabs, terminalId)
        if (item?.contentType === 'terminal' || item?.contentType === 'agent-session') {
          commands.closeItem(item.id)
          return
        }
        // Why: agent quick-launch can briefly desync unified/runtime tab ids before the host snapshot lands, so still route close through the shared helper.
        closeTerminalTab(terminalId, { reason: 'user' })
      }}
      onCloseOthers={(visibleId) => {
        // Why: TabBar emits entityId for terminals/browsers but unifiedTabId for editors; match both so the menu works on every tab kind.
        const item = resolveGroupTabFromVisibleId(model.groupTabs, visibleId)
        if (item) {
          commands.closeOthers(item.id)
        }
      }}
      onCloseToRight={(visibleId) => {
        const item = resolveGroupTabFromVisibleId(model.groupTabs, visibleId)
        if (item) {
          commands.closeToRight(item.id)
        }
      }}
      onCloseToLeft={(visibleId) => {
        const item = resolveGroupTabFromVisibleId(model.groupTabs, visibleId)
        if (item) {
          commands.closeToLeft(item.id)
        }
      }}
      onNewTerminalTab={commands.newTerminalTab}
      onNewBrowserTab={commands.newBrowserTab}
      onNewSimulatorTab={commands.newSimulatorTab}
      onOpenEntry={floating ? undefined : commands.openEntry}
      onOpenFileTab={commands.openFileTab}
      newTabMenuOrder={floating ? 'markdown-first' : undefined}
      onNewFileTab={commands.newFileTab}
      onSetCustomTitle={commands.setTabCustomTitle}
      onSetTabColor={commands.setTabColor}
      onTogglePaneExpand={commands.toggleTerminalPaneExpand}
      editorFiles={showTools ? editorItems : []}
      browserTabs={showTools ? browserItems : []}
      clientHostedBrowserRows={showTools && !avatarSelected ? clientHostedRows : []}
      groupActiveTabId={activeTab?.id ?? null}
      agentSessionTabs={showTools ? agentSessionItems : []}
      activeFileId={
        activeTab?.contentType === 'terminal' ||
        activeTab?.contentType === 'agent-session' ||
        activeTab?.contentType === 'browser' ||
        activeTab?.contentType === 'simulator' ||
        activeTab?.contentType === 'plugin'
          ? null
          : activeTab?.id
      }
      activeBrowserTabId={activeTab?.contentType === 'browser' ? activeTab.entityId : null}
      activeSimulatorTabId={activeTab?.contentType === 'simulator' ? activeTab.id : null}
      activePluginTabId={activeTab?.contentType === 'plugin' ? activeTab.id : null}
      activeTabType={
        activeTab?.contentType === 'terminal'
          ? 'terminal'
          : activeTab?.contentType === 'agent-session'
            ? 'agent-session'
            : activeTab?.contentType === 'browser'
              ? 'browser'
              : activeTab?.contentType === 'simulator'
                ? 'simulator'
                : activeTab?.contentType === 'plugin'
                  ? 'plugin'
                  : 'editor'
      }
      onActivateFile={commands.activateEditor}
      onCloseFile={commands.closeItem}
      onActivateBrowserTab={commands.activateBrowser}
      onActivateAgentSession={commands.activateAgentSession}
      onCloseBrowserTab={(browserTabId) => {
        const item = model.groupTabs.find(
          (candidate) => candidate.entityId === browserTabId && candidate.contentType === 'browser'
        )
        if (item) {
          commands.closeItem(item.id)
        }
      }}
      onDuplicateBrowserTab={commands.duplicateBrowserTab}
      onCloseAllFiles={commands.closeAllEditorTabsInGroup}
      onMakePreviewFilePermanent={(_fileId, tabId) => {
        if (!tabId) {
          return
        }
        const item = model.groupTabs.find((candidate) => candidate.id === tabId)
        if (!item) {
          return
        }
        commands.makePreviewFilePermanent(item.entityId, item.id)
      }}
      onPinFile={(_fileId, tabId) => {
        if (!tabId) {
          return
        }
        const item = model.groupTabs.find((candidate) => candidate.id === tabId)
        if (!item) {
          return
        }
        commands.pinFile(item.entityId, item.id)
      }}
      tabBarOrder={tabBarOrder}
      hoveredTabInsertion={hoveredTabInsertion}
    />
  )

  // Why: only width changes the toolbar footprint; focusing a pane must never reflow its tabs.
  const actionChromeClassName = cn(
    'ml-1.5 flex shrink-0 items-center gap-0.5 transition-opacity duration-150',
    !isFocused && 'opacity-50 hover:opacity-100 focus-within:opacity-100'
  )
  return (
    <div
      // Why: vertical borders stay `border-border` so the focus highlight (--accent ~#f5f5f5 in light) doesn't paint a near-white strip by the resize handle; only the bottom border changes on focus.
      // Why: unfocused split groups dim subtly so the focused one reads as selected; only when hasSplitGroups since a lone group has nothing to contrast against.
      className={`group/tab-group relative flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden${
        hasSplitGroups
          ? // Why: skip border-l/border-r on edge-touching groups; the split-layout wrapper and right sidebar already paint borders at those seams (double line otherwise).
            ` ${
              touchesLeftEdge || suppressLeftBorder ? '' : 'border-l'
            } ${touchesRightEdge || suppressRightBorder ? '' : 'border-r'} ${
              touchesBottomEdge || suppressBottomBorder ? '' : 'border-b'
            } border-border ${
              isFocused && !touchesBottomEdge && !suppressBottomBorder ? 'border-b-accent' : ''
            } rounded-md ${isFocused ? '' : 'opacity-95'}`
          : ''
      }`}
      onPointerDown={(event) => {
        // Why: a focus-keeping press (a tab's close X) must not make this pane active before it closes.
        if (
          !isFocusKeepingPress(event.target) &&
          !(floating && getFloatingTerminalDragSurface(event.target))
        ) {
          commands.focusGroup()
        }
      }}
      // Why: keyboard/AT focus can enter a split group without a pointer event, so sync group focus to DOM focus for global shortcuts.
      onFocusCapture={commands.focusGroup}
    >
      {/* Why: each split group needs its own tab row because multiple groups can show at once but the titlebar has only one shared center slot. */}
      {!floating || isVisible ? (
        <div
          className="@container/tab-strip h-[32px] shrink-0 border-b border-border bg-card"
          data-tab-group-strip-id={groupId}
          data-tab-group-focused={isFocused}
          data-terminal-focus-release-surface={floating ? undefined : 'true'}
          data-floating-terminal-shortcut-surface={floating ? '' : undefined}
          data-worktree-id={worktreeId}
        >
          <div className="flex h-full items-stretch pr-1.5">
            {/* Why: Electron drag hit-test respects no-drag only on DOM descendants, not z-index siblings, so this no-drag spacer keeps the collapsed left-sidebar's floating toggle clickable. */}
            {reserveCollapsedSidebarHeaderSpace && !sidebarOpen ? (
              <div
                className="shrink-0"
                style={
                  {
                    width: 'var(--collapsed-sidebar-header-width)',
                    WebkitAppRegion: 'no-drag'
                  } as React.CSSProperties
                }
              />
            ) : null}
            <div className="min-w-0 flex-1 h-full">{tabBar}</div>
            <div
              className={actionChromeClassName}
              style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
            >
              {!floating ? (
                <TabBarQuickCommandsButton
                  worktreeId={worktreeId}
                  groupId={groupId}
                  isFocused={isFocused}
                />
              ) : null}
              {hasSplitGroups && !ownsAvatar ? (
                <TabGroupPaneActionsMenu isFocused={isFocused} onCloseGroup={commands.closeGroup} />
              ) : null}
            </div>
            {/* Why: Electron drag hit-test respects no-drag only on DOM descendants, not z-index siblings, so this no-drag spacer keeps the floating right-sidebar toggle + window controls clickable. */}
            {reservedRightWidth !== undefined ? (
              <div className="shrink-0" style={{ width: reservedRightWidth }} />
            ) : reserveClosedExplorerToggleSpace && !rightSidebarOpen ? (
              <div
                className="shrink-0"
                style={
                  {
                    width: 'calc(40px + var(--window-controls-width, 0px))',
                    WebkitAppRegion: 'no-drag'
                  } as React.CSSProperties
                }
              />
            ) : null}
          </div>
        </div>
      ) : (
        <div className="h-8 shrink-0" />
      )}

      <div
        ref={setBodyRef}
        data-tab-group-body-id={groupId}
        data-worktree-id={worktreeId}
        className="relative flex-1 min-h-0 overflow-hidden"
        style={bodyAnchorStyle}
      >
        {/* Why: empty anchor so the agent-sessions tour reads as a terminal-area tip, not toolbar chrome. */}
        {isFocused ? (
          <div
            className="pointer-events-none absolute inset-x-0 top-1/4 h-px"
            data-contextual-tour-target="workspace-agent-terminal-tip"
          />
        ) : null}
        {activeTab &&
          activeTab.contentType !== 'terminal' &&
          activeTab.contentType !== 'agent-session' &&
          activeTab.contentType !== 'browser' &&
          activeTab.contentType !== 'simulator' &&
          activeTab.contentType !== 'plugin' && (
            <TabGroupEditorSlot
              activeFileId={activeTab.entityId}
              activeViewStateId={activeTab.id}
              isVisible={isVisible}
              isFocused={isFocused}
              markdownAnnotationsEnabled={markdownAnnotationsEnabled}
              attachEditorFileDropOwner={attachEditorFileDropOwner}
            />
          )}

        {/* Why: every plugin tab in the group stays mounted so switching tabs never reloads its frame. */}
        {model.groupTabs
          .filter((tab) => showTools && tab.contentType === 'plugin')
          .map((tab) => (
            <div
              key={tab.id}
              className={cn(
                'absolute inset-0 flex min-h-0 min-w-0',
                (!showTools || tab.id !== activeTab?.id || !isVisible) && 'hidden'
              )}
            >
              {tab.entityId.startsWith(RUNTIME_PLUGIN_TAB_PREFIX) ? (
                <RuntimePluginMainTab
                  tabKey={tab.entityId}
                  tabId={tab.id}
                  hostId={tab.executionHostId}
                />
              ) : (
                <PluginMainTab tabKey={tab.entityId} tabId={tab.id} />
              )}
            </div>
          ))}

        {/* Why: terminal/browser/simulator/structured-chat panes render at the worktree level; tab activation only changes overlay visibility and never remounts a live surface. */}
      </div>
    </div>
  )
}
