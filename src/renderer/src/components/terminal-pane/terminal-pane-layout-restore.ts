import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { useAppStore } from '@/store'
import { applyExpandedLayoutTo } from './expand-collapse'
import { replayTerminalLayout, restoreScrollbackBuffers } from './layout-serialization'
import { canReleaseReplayedScrollbackFromStore } from './replayed-scrollback-store-release'
import { resolveLeafScrollbackBuffers } from './leaf-scrollback-resolution'
import type { TerminalPaneLifecycleRefs } from './use-terminal-pane-lifecycle-refs'
import type { UseTerminalPaneLifecycleDeps } from './terminal-pane-lifecycle-types'
import type { PtyConnectionDeps } from './pty-connection-types'
import { resolveParkRevealLiveTuiLeafIds } from './park-reveal-live-tui-leaves'
import {
  mapRestoredPaneTitlesByPaneId,
  replayLayoutWithOneShotParkIntent
} from './terminal-pane-lifecycle-primitives'

export function restoreTerminalPaneLayout(args: {
  manager: PaneManager
  deps: UseTerminalPaneLifecycleDeps
  refs: TerminalPaneLifecycleRefs
  ptyDeps: PtyConnectionDeps
  inlineScrollback: Record<string, string> | undefined
}): Map<string, number> {
  const { manager, deps, refs, ptyDeps, inlineScrollback } = args
  const { initialLayoutRef, tabId, worktreeId, isActive, managerRef } = deps
  // Read before replay consumes the one-shot park intent.
  const liveAltScreenLeafIds = resolveParkRevealLiveTuiLeafIds(
    ptyDeps.mountFollowsTerminalPark,
    initialLayoutRef.current.ptyIdsByLeafId
  )
  const restoredPaneByLeafId = replayLayoutWithOneShotParkIntent(ptyDeps, () =>
    replayTerminalLayout(manager, initialLayoutRef.current, isActive)
  )
  const localOnlyBuffers = useAppStore.getState().localOnlyScrollbackByTabId[tabId]
  const restoredBuffers = resolveLeafScrollbackBuffers({
    shared: initialLayoutRef.current,
    localOnly: localOnlyBuffers
  })
  restoreScrollbackBuffers(
    manager,
    restoredBuffers,
    restoredPaneByLeafId,
    deps.replayingPanesRef,
    refs.restoredViewportBlankingPanesRef,
    liveAltScreenLeafIds
  )
  if (restoredBuffers) {
    const { buffersByLeafId: _hydrated, ...layout } = initialLayoutRef.current
    const scrollbackRefs = layout.scrollbackRefsByLeafId
    const retainedInline: Record<string, string> = {}
    for (const leafId of restoredPaneByLeafId.keys()) {
      const buffer = restoredBuffers[leafId]
      if (buffer !== undefined && scrollbackRefs?.[leafId] === undefined) {
        retainedInline[leafId] = buffer
      }
    }
    initialLayoutRef.current =
      Object.keys(retainedInline).length > 0
        ? { ...layout, buffersByLeafId: retainedInline }
        : layout
    const state = useAppStore.getState()
    if (
      canReleaseReplayedScrollbackFromStore({
        hasScrollbackRefs: Boolean(scrollbackRefs),
        worktreeId,
        repos: state.repos
      })
    ) {
      // A ref may point to older bytes than an inline capture.
      const shouldKeep = ([leafId]: [string, string]) =>
        scrollbackRefs?.[leafId] !== undefined || !restoredPaneByLeafId.has(leafId)
      if (inlineScrollback) {
        const buffersByLeafId = Object.fromEntries(
          Object.entries(inlineScrollback).filter(shouldKeep)
        )
        state.setTabLayout(
          tabId,
          Object.keys(buffersByLeafId).length > 0 ? { ...layout, buffersByLeafId } : layout
        )
      }
      if (localOnlyBuffers) {
        const remaining = Object.fromEntries(Object.entries(localOnlyBuffers).filter(shouldKeep))
        state.setTabLocalOnlyScrollback(tabId, Object.keys(remaining).length > 0 ? remaining : null)
      }
    }
  }
  const restoredTitles = mapRestoredPaneTitlesByPaneId(
    initialLayoutRef.current.titlesByLeafId,
    restoredPaneByLeafId
  )
  if (Object.keys(restoredTitles).length > 0) {
    deps.setPaneTitles((prev) => ({ ...prev, ...restoredTitles }))
    deps.paneTitlesRef.current = { ...deps.paneTitlesRef.current, ...restoredTitles }
  }
  const restoredActivePaneId =
    (initialLayoutRef.current.activeLeafId
      ? restoredPaneByLeafId.get(initialLayoutRef.current.activeLeafId)
      : null) ??
    manager.getActivePane()?.id ??
    manager.getPanes()[0]?.id ??
    null
  if (restoredActivePaneId !== null) {
    manager.setActivePane(restoredActivePaneId, { focus: isActive })
  }
  const restoredExpandedPaneId = initialLayoutRef.current.expandedLeafId
    ? (restoredPaneByLeafId.get(initialLayoutRef.current.expandedLeafId) ?? null)
    : null
  if (restoredExpandedPaneId !== null && manager.getPanes().length > 1) {
    deps.setExpandedPane(restoredExpandedPaneId)
    applyExpandedLayoutTo(restoredExpandedPaneId, {
      managerRef,
      containerRef: deps.containerRef,
      expandedStyleSnapshotRef: deps.expandedStyleSnapshotRef
    })
  } else {
    deps.setExpandedPane(null)
  }
  return restoredPaneByLeafId
}
