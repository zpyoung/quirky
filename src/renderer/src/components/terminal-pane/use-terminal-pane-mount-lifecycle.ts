import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useAppStore, type AppState } from '@/store'
import { sanitizeTerminalLayoutPaneTitles } from '../../../../shared/terminal-pane-title-sanitization'
import { EMPTY_LAYOUT } from './layout-serialization'
import {
  hydrateTerminalMountScrollback,
  type TerminalMountScrollbackReads
} from './terminal-mount-scrollback'
import { getCachedTerminalTabForWorktree } from './terminal-tab-lookup'
import { PaneManager } from '@/lib/pane-manager/pane-manager'
import { configureTerminalOutputBacklogCap } from '@/lib/pane-manager/pane-terminal-output-scheduler'
import { scheduleRuntimeGraphSync } from '@/runtime/sync-runtime-graph'
import { e2eConfig } from '@/lib/e2e-config'
import { useTerminalParkMountIntent } from './use-terminal-park-mount-intent'
import { prepareTerminalPaneMount } from './terminal-pane-mount-preparation'
import { createTerminalPaneManagerOptions } from './terminal-pane-manager-options'
import { restoreTerminalPaneLayout } from './terminal-pane-layout-restore'
import { runTerminalPaneBootstrapSplits } from './terminal-pane-mount-bootstrap'
import { runBootstrapSplitInMain } from './terminal-pane-bootstrap-split-in-main'
import { QUIRKY_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/layout-owner-switch'
import { installTerminalPaneMountEvents } from './terminal-pane-mount-events'
import { cleanupTerminalPaneMount } from './terminal-pane-mount-cleanup'
import type { UseTerminalPaneLifecycleDeps } from './terminal-pane-lifecycle-types'
import type { TerminalPaneLifecycleRefs } from './use-terminal-pane-lifecycle-refs'

/** Mounts the PaneManager and wires pane creation, close, and split events. */
export function useTerminalPaneMountLifecycle(
  deps: UseTerminalPaneLifecycleDeps,
  refs: TerminalPaneLifecycleRefs
): PaneManager | null {
  const mountFollowsTerminalPark = useTerminalParkMountIntent(deps.tabId)
  configureTerminalOutputBacklogCap(deps.settings?.terminalScrollbackRows)

  const latest = useRef(deps)
  const [mount, setMount] = useState<{
    tabId: string
    worktreeId: string
    cwd: string | undefined
    manager: PaneManager | null
    failure?: { error: unknown }
  } | null>(null)
  useLayoutEffect(() => {
    if (latest.current.tabId !== deps.tabId || latest.current.worktreeId !== deps.worktreeId) {
      deps.initialLayoutRef.current = EMPTY_LAYOUT
    }
    latest.current = deps
  })

  useEffect(() => {
    const { tabId, worktreeId, cwd } = deps
    const container = deps.containerRef.current
    if (!container) {
      return
    }
    const tabAtStart = getCachedTerminalTabForWorktree(
      useAppStore.getState().tabsByWorktree,
      worktreeId,
      tabId
    )
    if (!tabAtStart) {
      return
    }
    const generation = tabAtStart.generation
    let live = true
    let dispose: (() => void) | undefined
    const getCurrentTab = (state: AppState) => {
      const current = latest.current
      if (
        !live ||
        current.tabId !== tabId ||
        current.worktreeId !== worktreeId ||
        current.cwd !== cwd ||
        current.containerRef.current !== container
      ) {
        return null
      }
      const tab = getCachedTerminalTabForWorktree(state.tabsByWorktree, worktreeId, tabId)
      return tab?.generation === generation ? tab : null
    }
    const pending = hydrateTerminalMountScrollback(
      `${worktreeId}\0${tabId}\0${generation}`,
      () => {
        const state = useAppStore.getState()
        return getCurrentTab(state)
          ? {
              layout: state.terminalLayoutsByTabId[tabId] ?? EMPTY_LAYOUT,
              localOnly: state.localOnlyScrollbackByTabId[tabId]
            }
          : null
      },
      ({ layout, localOnly }, snapshots) => {
        const tab = getCurrentTab(useAppStore.getState())
        if (!tab) {
          return
        }
        const current = latest.current
        const retained = current.initialLayoutRef.current
        let failed: Set<string> | undefined
        if (snapshots) {
          for (const [ref, result] of snapshots) {
            if (result !== null && typeof result === 'object') {
              failed ??= new Set()
              failed.add(ref)
            }
          }
        }
        current.failedScrollbackRefs.current = failed
        current.initialLayoutRef.current = sanitizeTerminalLayoutPaneTitles(layout, tab)
        dispose = mountTerminalPane(
          current,
          refs,
          mountFollowsTerminalPark,
          retained,
          localOnly,
          snapshots
        )
        setMount({ tabId, worktreeId, cwd, manager: current.managerRef.current })
      }
    )
    if (pending) {
      setMount(null)
    }
    void pending?.catch((error) => {
      if (getCurrentTab(useAppStore.getState())) {
        setMount({ tabId, worktreeId, cwd, manager: null, failure: { error } })
      }
    })
    return () => {
      live = false
      dispose?.()
    }
    // Only the resource identity remounts; hydration commits with the latest preferences.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [deps.tabId, deps.worktreeId, deps.cwd])

  if (
    mount?.tabId !== deps.tabId ||
    mount.worktreeId !== deps.worktreeId ||
    mount.cwd !== deps.cwd
  ) {
    return null
  }
  if (mount.failure) {
    throw mount.failure.error
  }
  return mount.manager
}

function mountTerminalPane(
  deps: UseTerminalPaneLifecycleDeps,
  refs: TerminalPaneLifecycleRefs,
  mountFollowsTerminalPark: boolean,
  retained: UseTerminalPaneLifecycleDeps['initialLayoutRef']['current'],
  localOnly: Record<string, string> | undefined,
  snapshots: TerminalMountScrollbackReads | undefined
): (() => void) | undefined {
  const preparation = prepareTerminalPaneMount(
    deps,
    refs,
    mountFollowsTerminalPark,
    retained,
    localOnly,
    snapshots
  )
  if (!preparation) {
    return
  }
  const {
    container,
    deferredSplitHandoffs,
    expandedStyleSnapshots,
    ptyDeps,
    unregisterRuntimeTab
  } = preparation
  let shouldPersistLayout = false
  const releaseWebviewDragPassthrough: { current: (() => void) | null } = {
    current: null
  }
  const queueResizeAll = preparation.queueResizeAll
  const managerContext = {
    deps,
    refs,
    ptyDeps,
    deferredSplitHandoffs,
    // Keep the raw startup object for identity checks against the store's queued command.
    // `ptyDeps.startup` is consumed/mutated during bootstrap.
    startup: deps.startup,
    defaultTabCwd: preparation.defaultTabCwd,
    startupCwd: preparation.startupCwd,
    worktreePath: preparation.worktreePath,
    terminalHomePath: preparation.terminalHomePath,
    wslDistro: preparation.wslDistro,
    linkDeps: preparation.linkDeps,
    fileOpenLinkHint: preparation.fileOpenLinkHint,
    getPaneLinkCwd: preparation.getPaneLinkCwd,
    getUrlOpenLinkHint: preparation.getUrlOpenLinkHint,
    getHttpLinkSourceOwnerForPane: preparation.getHttpLinkSourceOwnerForPane,
    getHttpLinkActionDestinations: preparation.getHttpLinkActionDestinations,
    getLinkActionContext: preparation.getLinkActionContext,
    canOpenOwnedBrowserForPane: preparation.canOpenOwnedBrowserForPane,
    queueResizeAll,
    syncPaneCount: preparation.syncPaneCount,
    syncPaneLayoutRevision: preparation.syncPaneLayoutRevision,
    syncCanExpandState: preparation.syncCanExpandState,
    applyAppearance: preparation.applyAppearance,
    requestOpenLinksInAppPreference: deps.requestOpenLinksInAppPreference,
    onShowSessionRestoredBanner: deps.onShowSessionRestoredBanner,
    releaseWebviewDragPassthrough: releaseWebviewDragPassthrough,
    shouldPersistLayout: () => shouldPersistLayout,
    osc7UncHost: preparation.osc7UncHost
  }
  const manager = new PaneManager(container, createTerminalPaneManagerOptions(managerContext))
  deps.managerRef.current = manager
  if (e2eConfig.exposeStore) {
    window.__paneManagers = window.__paneManagers ?? new Map()
    window.__paneManagers.set(deps.tabId, manager)
  }
  restoreTerminalPaneLayout({
    manager,
    deps,
    refs,
    ptyDeps,
    inlineScrollback: preparation.inlineScrollback
  })
  const issueCommandSplit = deps.consumeTabIssueCommandSplit(deps.tabId)
  // Switch point: main writes a startup split and starts its command; its frame draws the pane.
  if (QUIRKY_LAYOUT_OWNER_IS_MAIN) {
    runBootstrapSplitInMain({
      manager,
      worktreeId: deps.worktreeId,
      tabId: deps.tabId,
      ptyDeps,
      issueCommandSplit,
      isActive: deps.isActive
    })
  } else {
    runTerminalPaneBootstrapSplits({
      manager,
      ptyDeps,
      issueCommandSplit,
      isActive: deps.isActive
    })
  }
  shouldPersistLayout = true
  preparation.syncCanExpandState()
  preparation.syncPaneCount()
  preparation.applyAppearance(manager)
  queueResizeAll(deps.isActive)
  deps.persistLayoutSnapshot()
  scheduleRuntimeGraphSync()
  const removeMountEvents = installTerminalPaneMountEvents({
    manager,
    deps: {
      tabId: deps.tabId,
      worktreeId: deps.worktreeId,
      isActive: deps.isActive,
      managerRef: deps.managerRef,
      showPaneTitle: deps.showPaneTitle,
      persistLayoutSnapshot: deps.persistLayoutSnapshot,
      syncCanExpandState: preparation.syncCanExpandState,
      queueResizeAll,
      detachPaneToNewTab: deps.detachPaneToNewTab
    },
    ptyDeps
  })
  return () => {
    removeMountEvents()
    cleanupTerminalPaneMount({
      manager,
      deps,
      refs,
      deferredSplitHandoffs,
      expandedStyleSnapshots,
      unregisterRuntimeTab,
      cancelResize: preparation.cancelResizeAll
    })
    releaseWebviewDragPassthrough.current?.()
    releaseWebviewDragPassthrough.current = null
  }
}
