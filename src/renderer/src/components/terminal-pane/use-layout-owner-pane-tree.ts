import { useEffect, useRef, useState } from 'react'
import { isWebClientLocation } from '@/lib/web-client-location'
import { useAppStore } from '@/store'
import { pairedServerMirrors } from '@/runtime/paired-server-workspace'
import {
  isTabPaneTreeHeld,
  onTabPaneTreeRedraw,
  requestTabPaneTreeRedraw
} from '@/runtime/layout-owner-pane-intents'
import { isHostAuthoritativeLayout } from './terminal-live-layout-reconciliation'
import { reconcileMountedPanesToLayout } from './terminal-pane-frame-reconciliation'
import type { TerminalPaneMountedController } from './use-terminal-pane-lifecycle-stage'

/**
 * The mounted local tab follows main's pane tree, which frames write to the
 * store. A paired server's tab keeps the host-authoritative reconciler; a tab the window's own
 * command holds waits for that command's answer.
 */
export function useLayoutOwnerPaneTree(controller: TerminalPaneMountedController): void {
  const {
    closePaneLocally,
    expandedPaneIdRef,
    isolatedPaneKey,
    persistLayoutSnapshot,
    restoredLayout,
    setPaneLayoutRevision,
    tabId,
    terminalManager,
    worktreeId
  } = controller
  const [redraws, setRedraws] = useState(0)
  useEffect(
    () =>
      onTabPaneTreeRedraw((redrawnTabId) => {
        if (redrawnTabId === tabId) {
          setRedraws((count) => count + 1)
        }
      }),
    [tabId]
  )
  const zoomed = restoredLayout.expandedLeafId != null || isolatedPaneKey !== null
  const wasZoomed = useRef(zoomed)
  useEffect(() => {
    // Collapsing writes the window's pre-zoom tree to the store; main's comes back from frames.
    if (wasZoomed.current && !zoomed) {
      requestTabPaneTreeRedraw(tabId)
    }
    wasZoomed.current = zoomed
  }, [zoomed, tabId])
  useEffect(() => {
    const manager = terminalManager
    if (
      !manager ||
      isTabPaneTreeHeld(tabId) ||
      // By host kind, as frames decide it: a paired-server tab may not have bound a remote PTY yet.
      pairedServerMirrors(useAppStore.getState())(worktreeId) ||
      isHostAuthoritativeLayout({
        isWebClient: isWebClientLocation(),
        ptyIdsByLeafId: restoredLayout.ptyIdsByLeafId
      })
    ) {
      return
    }
    const changed = reconcileMountedPanesToLayout({
      tabId,
      manager,
      layout: restoredLayout,
      closePane: (paneId, leafId, kind) => {
        if (kind === 'user') {
          closePaneLocally(paneId, leafId, 'user')
        } else {
          // An exited pane closes as the window's exit path closes it: no user-close clean-up.
          manager.closePane(paneId)
        }
      },
      isExpanded: expandedPaneIdRef.current !== null || zoomed,
      // pane title overlays are placed from a measurement this revision re-runs
      onGeometryApplied: () => setPaneLayoutRevision((revision) => revision + 1)
    })
    if (changed) {
      persistLayoutSnapshot()
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Refs and stable callbacks.
  }, [restoredLayout, redraws, zoomed, tabId, terminalManager, worktreeId])
}
