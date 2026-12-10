import { useCallback } from 'react'
import { useAppStore } from '../../store'
import { EMPTY_LAYOUT } from './layout-serialization'
import { resolveTerminalLayoutActiveLeafId } from './terminal-layout-leaf-ids'
import { shouldIgnoreStalePanePtyLayoutBinding } from './pty-connection/pane-pty-layout-binding'
import { useExpandCollapseActions } from './expand-collapse'
import type { TerminalPaneLayoutController } from './use-terminal-pane-layout-persistence'
import { noteTerminalDockPanePtyBindingChanged } from './fork-terminal-dock/terminal-dock-controller-bridge'

export function useTerminalPaneLayoutBindings(controller: TerminalPaneLayoutController) {
  const {
    containerRef,
    expandedPaneIdRef,
    expandedStyleSnapshotRef,
    managerRef,
    paneTransportsRef,
    pendingPaneSizeRefreshFrameIdsRef,
    persistLayoutSnapshot,
    setExpandedPaneId,
    setTabLayout,
    setTabPaneExpanded,
    tabId
  } = controller
  const writePanePtyLayoutBindingForLeaf = useCallback(
    (
      leafId: string,
      ptyId: string | null,
      repairActiveLeafOnClear: boolean,
      sourcePaneId?: number
    ): void => {
      const existingLayout = useAppStore.getState().terminalLayoutsByTabId[tabId] ?? EMPTY_LAYOUT
      const { ptyIdsByLeafId: _existingPtyIdsByLeafId, ...layoutWithoutPtyBindings } =
        existingLayout
      const existingBindings = existingLayout.ptyIdsByLeafId ?? {}

      if (ptyId && sourcePaneId !== undefined) {
        const currentTransportPtyId = paneTransportsRef.current.get(sourcePaneId)?.getPtyId()
        const tabPtyId = Object.values(useAppStore.getState().tabsByWorktree)
          .flat()
          .find((tab) => tab.id === tabId)?.ptyId
        if (
          currentTransportPtyId &&
          currentTransportPtyId !== ptyId &&
          shouldIgnoreStalePanePtyLayoutBinding({
            existingPtyId: existingBindings[leafId],
            nextPtyId: ptyId,
            tabPtyId
          })
        ) {
          return
        }
      }

      if (ptyId) {
        // a new split is selected before its shell binds, so persistence kept a bound sibling
        const isManagerActiveLeaf = managerRef.current?.getActivePane()?.leafId === leafId
        setTabLayout(tabId, {
          ...layoutWithoutPtyBindings,
          ...(isManagerActiveLeaf ? { activeLeafId: leafId } : {}),
          ptyIdsByLeafId: { ...existingBindings, [leafId]: ptyId }
        })
        return
      }
      const nextBindings = { ...existingBindings }
      delete nextBindings[leafId]
      const nextLayout = {
        ...layoutWithoutPtyBindings,
        ...(Object.keys(nextBindings).length > 0 ? { ptyIdsByLeafId: nextBindings } : {})
      }
      if (
        repairActiveLeafOnClear &&
        existingLayout.activeLeafId === leafId &&
        Object.keys(nextBindings).length > 0
      ) {
        nextLayout.activeLeafId = resolveTerminalLayoutActiveLeafId({
          root: nextLayout.root,
          activeLeafId: nextLayout.activeLeafId,
          ptyIdsByLeafId: nextBindings
        })
      }
      setTabLayout(tabId, nextLayout)
    },
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Preserve the pre-split dependency contract.
    [setTabLayout, tabId]
  )
  const writePanePtyLayoutBinding = useCallback(
    (paneId: number, ptyId: string | null, repairActiveLeafOnClear: boolean): void => {
      const leafId = managerRef.current?.getLeafId(paneId)
      if (!leafId) {
        return
      }
      writePanePtyLayoutBindingForLeaf(leafId, ptyId, repairActiveLeafOnClear, paneId)
    },
    [managerRef, writePanePtyLayoutBindingForLeaf]
  )
  const syncPanePtyLayoutBinding = useCallback(
    (paneId: number, ptyId: string | null): void => {
      // Why: the write below is deduped when a reattach lands on the id the layout already
      // holds, so the dock — which reads the id off the transport during render — would never
      // re-read and would stay on the null it saw while attach was still pending.
      noteTerminalDockPanePtyBindingChanged(tabId)
      writePanePtyLayoutBinding(paneId, ptyId, false)
    },
    [tabId, writePanePtyLayoutBinding]
  )
  const syncPanePtyLayoutBindingForLeaf = useCallback(
    (leafId: string, ptyId: string | null, sourcePaneId: number): void => {
      // Why: same dedupe as the paneId path above — a reattach onto the id the layout already
      // holds writes nothing, so the dock would never re-read the transport's new id.
      noteTerminalDockPanePtyBindingChanged(tabId)
      writePanePtyLayoutBindingForLeaf(leafId, ptyId, false, sourcePaneId)
    },
    [tabId, writePanePtyLayoutBindingForLeaf]
  )
  const clearExitedPanePtyLayoutBindingForLeaf = useCallback(
    (leafId: string, exitedPtyId: string): void => {
      // Why before the binding guard: the transport has already dropped its id, so the dock
      // owes a re-read even when this leaf's stored binding was never the exited one.
      noteTerminalDockPanePtyBindingChanged(tabId)
      const existingLayout = useAppStore.getState().terminalLayoutsByTabId[tabId] ?? EMPTY_LAYOUT
      const { ptyIdsByLeafId: _existingPtyIdsByLeafId, ...layoutWithoutPtyBindings } =
        existingLayout
      const existingBindings = existingLayout.ptyIdsByLeafId ?? {}
      if (existingBindings[leafId] !== exitedPtyId) {
        return
      }
      const nextBindings = { ...existingBindings }
      delete nextBindings[leafId]
      setTabLayout(tabId, {
        ...layoutWithoutPtyBindings,
        activeLeafId: resolveTerminalLayoutActiveLeafId({
          root: existingLayout.root,
          activeLeafId: existingLayout.activeLeafId,
          ptyIdsByLeafId: nextBindings
        }),
        ...(Object.keys(nextBindings).length > 0 ? { ptyIdsByLeafId: nextBindings } : {})
      })
    },
    [setTabLayout, tabId]
  )
  const clearExitedPanePtyLayoutBinding = useCallback(
    (paneId: number, exitedPtyId: string): void => {
      // Why before the leaf lookup: the transport has already dropped its id, so the dock owes a
      // re-read even when this pane no longer resolves to a leaf.
      noteTerminalDockPanePtyBindingChanged(tabId)
      const leafId = managerRef.current?.getLeafId(paneId)
      if (!leafId) {
        return
      }
      clearExitedPanePtyLayoutBindingForLeaf(leafId, exitedPtyId)
    },
    [clearExitedPanePtyLayoutBindingForLeaf, managerRef, tabId]
  )

  const {
    setExpandedPane,
    restoreExpandedLayout,
    refreshPaneSizes,
    syncExpandedLayout,
    toggleExpandPane
  } = useExpandCollapseActions({
    expandedPaneIdRef,
    expandedStyleSnapshotRef,
    containerRef,
    managerRef,
    pendingPaneSizeRefreshFrameIdsRef,
    setExpandedPaneId,
    setTabPaneExpanded,
    tabId,
    persistLayoutSnapshot
  })

  return {
    writePanePtyLayoutBindingForLeaf,
    writePanePtyLayoutBinding,
    syncPanePtyLayoutBinding,
    syncPanePtyLayoutBindingForLeaf,
    clearExitedPanePtyLayoutBindingForLeaf,
    clearExitedPanePtyLayoutBinding,
    setExpandedPane,
    restoreExpandedLayout,
    refreshPaneSizes,
    syncExpandedLayout,
    toggleExpandPane
  }
}

export type TerminalPaneBindingController = TerminalPaneLayoutController &
  ReturnType<typeof useTerminalPaneLayoutBindings>
