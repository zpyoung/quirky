import { QuirkyRuntimeWithCloseHeadlessMobileTerminalTab } from './headless-terminal-tab-close'
import type { WorkspaceSessionState } from '../../../shared/workspace-session-state-types'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../shared/runtime-session-contracts'
import type { RuntimeMobileSessionSnapshotTab } from '../../../shared/runtime-mobile-session-tab-contracts'
import type {
  TerminalLayoutSnapshot,
  TerminalPaneLayoutNode
} from '../../../shared/terminal-tab-types'
import { cloneTerminalLayoutSnapshot } from '../mobile-session-layout-projection'
import { sameStringRecord, terminalLayoutNodeEqual } from '../../../shared/terminal-layout-equality'
import {
  terminalDockPatchFragment,
  type TerminalDockPropsPatch
} from '../fork-terminal-dock/terminal-dock-session-tab-props'
import {
  liveTerminalDockPaneKeysForTab,
  mintUnifiedTabsForTerminalDock
} from '../fork-terminal-dock/terminal-dock-headless-persistence'

type HeadlessPaneLayoutEdit = {
  tabId: string
  root: TerminalPaneLayoutNode | null
  expandedLeafId: string | null
  chatLeafId?: string | null
  titlesByLeafId?: Record<string, string>
}

// Why: a remounted client pane re-sends the layout it was given; an unchanged write must not
// persist or republish the workspace to every paired client.
function paneLayoutEditIsNoOp(
  layout: Pick<TerminalLayoutSnapshot, 'root' | 'expandedLeafId' | 'chatLeafId' | 'titlesByLeafId'>,
  edit: HeadlessPaneLayoutEdit
): boolean {
  return (
    terminalLayoutNodeEqual(edit.root ?? layout.root, layout.root) &&
    (layout.expandedLeafId ?? null) === edit.expandedLeafId &&
    (edit.chatLeafId === undefined || (layout.chatLeafId ?? null) === (edit.chatLeafId ?? null)) &&
    (!edit.titlesByLeafId || sameStringRecord(layout.titlesByLeafId, edit.titlesByLeafId))
  )
}

export abstract class RuntimeHeadlessTabProperties extends QuirkyRuntimeWithCloseHeadlessMobileTerminalTab {
  protected persistHeadlessSessionTabProps(
    worktreeId: string,
    tabId: string,
    props: {
      color?: string | null
      isPinned?: boolean
      viewMode?: 'terminal' | 'chat'
      terminalDock?: TerminalDockPropsPatch
    }
  ): void {
    const session = this.getWorkspaceSessionForWorktree(worktreeId)
    if (!session || !this.store?.setWorkspaceSession) {
      return
    }
    const livePaneKeys = props.terminalDock
      ? liveTerminalDockPaneKeysForTab(this.ptysById.values(), tabId)
      : undefined
    const tabs = session.tabsByWorktree[worktreeId]
    const nextSession: WorkspaceSessionState = { ...session }
    let changed = false
    if (tabs?.some((tab) => tab.id === tabId)) {
      changed = true
      nextSession.tabsByWorktree = {
        ...session.tabsByWorktree,
        [worktreeId]: tabs.map((tab) =>
          tab.id === tabId
            ? {
                ...tab,
                ...(props.color !== undefined ? { color: props.color } : {}),
                ...(props.isPinned !== undefined ? { isPinned: props.isPinned } : {}),
                ...(props.viewMode !== undefined ? { viewMode: props.viewMode } : {})
              }
            : tab
        )
      }
    }

    const unifiedTabs = session.unifiedTabs?.[worktreeId]
    // A browser row is named by its page; a window keys the tab's props by the saved tab.
    const unifiedId = this.serveBrowserTabs.unifiedTabId(worktreeId, tabId)
    const hasUnifiedTab = unifiedTabs?.some(
      (tab) => tab.id === unifiedId || tab.entityId === unifiedId
    )
    const dockMintedTabs = hasUnifiedTab
      ? undefined
      : mintUnifiedTabsForTerminalDock({
          legacyTab: tabs?.find((tab) => tab.id === tabId),
          unifiedTabs,
          worktreeId,
          props,
          dockPatch: props.terminalDock,
          livePaneKeys
        })
    if (hasUnifiedTab || dockMintedTabs) {
      changed = true
      nextSession.unifiedTabs = {
        ...session.unifiedTabs,
        [worktreeId]:
          dockMintedTabs ??
          (unifiedTabs ?? []).map((tab) =>
            tab.id === unifiedId || tab.entityId === unifiedId
              ? {
                  ...tab,
                  ...(props.color !== undefined ? { color: props.color } : {}),
                  ...(props.isPinned !== undefined ? { isPinned: props.isPinned } : {}),
                  ...terminalDockPatchFragment(
                    tab.terminalDockByPaneKey,
                    props.terminalDock,
                    livePaneKeys
                  )
                }
              : tab
          )
      }
    }

    if (!changed) {
      return
    }
    this.setWorkspaceSessionForWorktree(worktreeId, nextSession)
  }

  protected applyHeadlessSessionTabPropsToSnapshot(
    worktreeId: string,
    tabId: string,
    props: {
      title?: string
      customTitle?: string | null
      color?: string | null
      isPinned?: boolean
      viewMode?: 'terminal' | 'chat'
      terminalDock?: TerminalDockPropsPatch
    }
  ): void {
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    if (!snapshot) {
      return
    }
    const livePaneKeys = props.terminalDock
      ? liveTerminalDockPaneKeysForTab(this.ptysById.values(), tabId)
      : undefined
    let changed = false
    const tabs = snapshot.tabs.map((tab) => {
      if (this.getMobileSessionTopLevelTabId(tab) !== tabId) {
        return tab
      }
      changed = true
      return {
        ...tab,
        ...(props.title !== undefined ? { title: props.title } : {}),
        ...(props.customTitle !== undefined && tab.type === 'terminal'
          ? { customTitle: props.customTitle }
          : {}),
        ...(props.color !== undefined ? { color: props.color } : {}),
        ...(props.isPinned !== undefined ? { isPinned: props.isPinned } : {}),
        ...(props.viewMode !== undefined ? { viewMode: props.viewMode } : {}),
        ...(tab.type === 'terminal'
          ? terminalDockPatchFragment(tab.terminalDockByPaneKey, props.terminalDock, livePaneKeys)
          : {})
      }
    })
    if (!changed) {
      return
    }
    const nextSnapshot: RuntimeMobileSessionTabsSnapshot = {
      ...snapshot,
      // a new epoch retires the publisher, so an attached window keeps its own
      publicationEpoch: this.getAvailableAuthoritativeWindow()
        ? snapshot.publicationEpoch
        : `headless:${Date.now().toString(36)}`,
      snapshotVersion: snapshot.snapshotVersion + 1,
      tabs
    }
    this.storeMobileSessionSnapshot(worktreeId, nextSnapshot)
    this.emitMobileSessionTabsSnapshot(nextSnapshot)
  }

  protected getMobileSessionTopLevelTabId(tab: RuntimeMobileSessionSnapshotTab): string {
    return tab.type === 'terminal' ? tab.parentTabId : tab.id
  }

  // Merge the client's pane structure into the persisted tab layout. PTY
  // bindings and active leaf stay host-owned; only ratios/expand/titles change.
  // terminalLayoutsByTabId is keyed by tab id (worktree-independent).
  protected persistHeadlessTerminalPaneLayout(
    worktreeId: string,
    args: HeadlessPaneLayoutEdit
  ): TerminalLayoutSnapshot | undefined {
    const session = this.getWorkspaceSessionForWorktree(worktreeId)
    if (!session || !this.store?.setWorkspaceSession) {
      return undefined
    }
    const existing = session.terminalLayoutsByTabId?.[args.tabId]
    if (!existing) {
      return undefined
    }
    if (paneLayoutEditIsNoOp(existing, args)) {
      return existing
    }
    const candidate = {
      ...session,
      terminalLayoutsByTabId: {
        ...session.terminalLayoutsByTabId,
        [args.tabId]: {
          ...cloneTerminalLayoutSnapshot(existing),
          root: args.root ?? existing.root,
          expandedLeafId: args.expandedLeafId,
          ...(args.chatLeafId !== undefined ? { chatLeafId: args.chatLeafId ?? undefined } : {}),
          ...(args.titlesByLeafId ? { titlesByLeafId: args.titlesByLeafId } : {})
        }
      }
    }
    this.setWorkspaceSessionForWorktree(worktreeId, candidate)
    // Why: persistence may reject stale membership while accepting its metadata; publish only that rebased layout.
    return (
      this.getWorkspaceSessionForWorktree(worktreeId)?.terminalLayoutsByTabId[args.tabId] ??
      candidate.terminalLayoutsByTabId[args.tabId]
    )
  }

  protected applyHeadlessTerminalPaneLayoutToSnapshot(
    worktreeId: string,
    args: HeadlessPaneLayoutEdit
  ): void {
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    if (!snapshot) {
      return
    }
    let changed = false
    const tabs = snapshot.tabs.map((tab) => {
      if (
        tab.type !== 'terminal' ||
        tab.parentTabId !== args.tabId ||
        !tab.parentLayout ||
        paneLayoutEditIsNoOp(tab.parentLayout, args)
      ) {
        return tab
      }
      changed = true
      return {
        ...tab,
        parentLayout: {
          ...tab.parentLayout,
          root: args.root ?? tab.parentLayout.root,
          expandedLeafId: args.expandedLeafId,
          ...(args.chatLeafId !== undefined ? { chatLeafId: args.chatLeafId ?? undefined } : {}),
          ...(args.titlesByLeafId ? { titlesByLeafId: args.titlesByLeafId } : {})
        }
      }
    })
    if (!changed) {
      return
    }
    const nextSnapshot: RuntimeMobileSessionTabsSnapshot = {
      ...snapshot,
      publicationEpoch: `headless:${Date.now().toString(36)}`,
      snapshotVersion: snapshot.snapshotVersion + 1,
      tabs
    }
    this.storeMobileSessionSnapshot(worktreeId, nextSnapshot)
    this.emitMobileSessionTabsSnapshot(nextSnapshot)
  }
}
