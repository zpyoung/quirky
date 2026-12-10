import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime-pty-id'
import { useEffect, useRef } from 'react'
import { syncPaneOutputCadences } from './terminal-pane-lifecycle-primitives'
import {
  FOCUS_TERMINAL_PANE_EVENT,
  PASTE_TERMINAL_TEXT_EVENT,
  TOGGLE_TERMINAL_PANE_EXPAND_EVENT,
  type FocusTerminalPaneDetail,
  type PasteTerminalTextDetail
} from '@/constants/terminal'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { PtyTransport } from './pty-transport-types'
import type { IDisposable } from '@xterm/xterm'
import { handleFocusTerminalPaneDetail } from './focus-terminal-pane-event'
import { surfaceStaleAgentRow } from './stale-agent-row'
import { useAppStore } from '@/store'
import { useTerminalScrollVisibilityMemory } from './use-terminal-scroll-visibility-memory'
import { useTerminalContainerFitSync } from './use-terminal-container-fit-sync'
import { handleTerminalProgrammaticTextPaste } from './terminal-programmatic-text-paste'
import { registerDictationTerminalTarget } from '@/components/dictation/dictation-insertion-target'
import { AGENT_PROMPT_POST_PASTE_SUBMIT_DELAY_MS } from '../../../../shared/agent-prompt-injection'
import {
  hideTerminalVisibility,
  resumeTerminalVisibility,
  type TerminalHiddenReason
} from './terminal-visibility-resume'
import { useTerminalWindowWakeRecovery } from './use-terminal-window-wake-recovery'
import {
  releaseRendererPtyVisibilityClaim,
  setRendererPtyVisibilityClaim
} from './pty-renderer-delivery-claims'
import {
  forgetHiddenWorktreeSurface,
  noteWorktreeSurfaceVisibility
} from '@/lib/pane-manager/hidden-worktree-webgl-budget'
import { activePaneIsCoveredByNativeChat } from './native-chat-covered-pane'

type UseTerminalPaneGlobalEffectsArgs = {
  tabId: string
  cwd?: string
  isActive: boolean
  isVisible: boolean
  isChatViewMode?: boolean
  isWorktreeActive?: boolean
  isSyncFitEnabled: boolean
  /** Keep WebGL attached in a laid-out hidden host so a likely reveal skips context and atlas setup. */
  warmRendererWhileHidden?: boolean
  paneCount: number
  managerRef: React.RefObject<PaneManager | null>
  terminalManager: PaneManager | null
  containerRef: React.RefObject<HTMLDivElement | null>
  paneTransportsRef: React.RefObject<Map<number, PtyTransport>>
  panePtyBindingsRef?: React.RefObject<Map<number, IDisposable>>
  isActiveRef: React.RefObject<boolean>
  isVisibleRef: React.RefObject<boolean>
  toggleExpandPane: (paneId: number) => void
}

function reportRendererPtyVisibility(
  paneTransports: ReadonlyMap<number, PtyTransport>,
  visible: boolean
): void {
  for (const transport of paneTransports.values()) {
    const ptyId = transport.getPtyId()
    if (!ptyId || isRemoteRuntimePtyId(ptyId)) {
      // Why: remote-runtime PTYs use a relay path outside main's local
      // renderer-visibility registry, so reporting them here is misleading.
      continue
    }
    setRendererPtyVisibilityClaim(transport, ptyId, visible)
  }
}

export function useTerminalPaneGlobalEffects({
  tabId,
  isActive,
  isVisible,
  isChatViewMode = false,
  isWorktreeActive = isVisible,
  isSyncFitEnabled,
  warmRendererWhileHidden = false,
  paneCount,
  managerRef,
  terminalManager,
  containerRef,
  paneTransportsRef,
  panePtyBindingsRef,
  isActiveRef,
  isVisibleRef,
  toggleExpandPane
}: UseTerminalPaneGlobalEffectsArgs): void {
  // Starts true so the first render with isVisible=false triggers a
  // suspendRendering(). Background worktrees that mount hidden would
  // otherwise leak WebGL contexts — openTerminal() unconditionally creates
  // one — and exhaust Chromium's ~8-context budget across worktrees.
  const wasVisibleRef = useRef(true)
  const wasWorktreeActiveRef = useRef(isWorktreeActive)
  const hasCompletedVisibleResumeRef = useRef(false)
  const renderingSuspendedByVisibilityRef = useRef(false)
  const hiddenReasonRef = useRef<TerminalHiddenReason | null>(null)
  const warmedWhileHiddenRef = useRef(false)
  const rendererVisible = isVisible && isWorktreeActive
  // Why: the active pane can rebind to a new PTY (deferred reattach / eager
  // adopt) or switch active leaf without isActive/isVisible/isWorktreeActive
  // flipping. Derive the active leaf's live PTY reactively from the same
  // leaf→PTY binding the reattach path writes, so the active-renderer-pty report
  // below re-fires on rebind — otherwise main keeps the stale id and the live
  // PTY loses its interactive reserve.
  const activeLeafPtyId = useAppStore((state) => {
    const layout = state.terminalLayoutsByTabId[tabId]
    const activeLeafId = layout?.activeLeafId
    return activeLeafId ? (layout.ptyIdsByLeafId?.[activeLeafId] ?? null) : null
  })
  const {
    captureViewportPositions,
    withSuppressedScrollTracking,
    applyPendingFollowOutputRequests,
    scheduleFollowOutputIfNeeded
  } = useTerminalScrollVisibilityMemory({
    managerRef,
    terminalManager,
    isVisibleRef,
    visibleResumeCompleteRef: wasVisibleRef,
    paneCount
  })
  useTerminalContainerFitSync({
    isVisible: Boolean(terminalManager) && rendererVisible,
    isSyncFitEnabled: Boolean(terminalManager) && isSyncFitEnabled,
    managerRef,
    containerRef
  })
  useTerminalWindowWakeRecovery({
    tabId,
    isVisible: rendererVisible,
    isChatViewMode,
    managerRef,
    isActiveRef,
    isVisibleRef,
    panePtyBindingsRef
  })

  useEffect(() => {
    if (terminalManager && panePtyBindingsRef) {
      syncPaneOutputCadences(panePtyBindingsRef.current)
    }
  }, [isActive, panePtyBindingsRef, terminalManager])

  useEffect(() => {
    if (!terminalManager) {
      return
    }
    const paneTransports = paneTransportsRef.current
    reportRendererPtyVisibility(paneTransports, rendererVisible)
    return () => {
      for (const transport of paneTransports.values()) {
        releaseRendererPtyVisibilityClaim(transport)
      }
    }
  }, [rendererVisible, paneTransportsRef, terminalManager])

  useEffect(() => {
    wasVisibleRef.current = true
    hasCompletedVisibleResumeRef.current = false
    renderingSuspendedByVisibilityRef.current = false
    hiddenReasonRef.current = null
    warmedWhileHiddenRef.current = false
  }, [terminalManager])

  useEffect(() => {
    const manager = terminalManager
    if (!manager) {
      return
    }
    manager.setAtlasRecoveryVisible?.(rendererVisible)
    // Why: the active worktree stays warm; hidden ones release GPU backing after 30s.
    const container = containerRef.current
    container?.toggleAttribute('data-worktree-surface-hidden', !isWorktreeActive)
    noteWorktreeSurfaceVisibility(container, isWorktreeActive)
    const wasVisible = wasVisibleRef.current
    const wasWorktreeActive = wasWorktreeActiveRef.current
    isActiveRef.current = isActive
    isVisibleRef.current = rendererVisible
    if (rendererVisible) {
      const shouldUseLightTabResume =
        isWorktreeActive &&
        hasCompletedVisibleResumeRef.current &&
        !renderingSuspendedByVisibilityRef.current &&
        (wasVisible || hiddenReasonRef.current === 'tab')
      resumeTerminalVisibility({
        manager,
        tabId,
        isActive,
        // Why: chat mode is tab-wide, but only the chat leaf's xterm is covered;
        // a split terminal leaf that is active must still regain focus on reveal.
        isChatViewMode: isChatViewMode && activePaneIsCoveredByNativeChat(manager),
        wasVisible,
        shouldUseLightTabResume,
        captureViewportPositions,
        withSuppressedScrollTracking
      })
      renderingSuspendedByVisibilityRef.current = false
      wasVisibleRef.current = true
      wasWorktreeActiveRef.current = isWorktreeActive
      hasCompletedVisibleResumeRef.current = true
      hiddenReasonRef.current = null
      warmedWhileHiddenRef.current = false
      applyPendingFollowOutputRequests()
      return
    }
    if (warmRendererWhileHidden && isWorktreeActive === false) {
      if (wasVisible) {
        captureViewportPositions(false)
      }
      manager.resumeRendering()
      warmedWhileHiddenRef.current = true
      renderingSuspendedByVisibilityRef.current = false
      hiddenReasonRef.current = 'surface'
      wasVisibleRef.current = false
      wasWorktreeActiveRef.current = isWorktreeActive
      return
    }
    if (warmedWhileHiddenRef.current) {
      // Warm-up ended without a reveal; release the context like any hidden worktree.
      warmedWhileHiddenRef.current = false
      manager.suspendRendering()
      renderingSuspendedByVisibilityRef.current = true
      hiddenReasonRef.current = 'surface'
      wasVisibleRef.current = false
      wasWorktreeActiveRef.current = isWorktreeActive
      return
    }
    const hiddenState = hideTerminalVisibility({
      manager,
      wasVisible,
      wasWorktreeActive,
      isWorktreeActive,
      hasCompletedVisibleResume: hasCompletedVisibleResumeRef.current,
      captureViewportPositions
    })
    renderingSuspendedByVisibilityRef.current = hiddenState.renderingSuspended
    hiddenReasonRef.current = hiddenState.hiddenReason

    wasVisibleRef.current = false
    wasWorktreeActiveRef.current = isWorktreeActive
    return () => {
      if (container && !container.isConnected) {
        forgetHiddenWorktreeSurface(container)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isActive,
    isChatViewMode,
    isWorktreeActive,
    rendererVisible,
    terminalManager,
    warmRendererWhileHidden
  ])

  useEffect(() => {
    const ptyId =
      terminalManager && isActive && isVisible && isWorktreeActive ? activeLeafPtyId : null
    if (!ptyId || isRemoteRuntimePtyId(ptyId)) {
      return
    }
    // Why: main uses this as a scheduler hint only, so the foreground pane's
    // renderer output gets first chance at the bounded ACK reserve. The cleanup
    // reports the old PTY inactive before the effect re-runs for a rebind.
    window.api.pty.setActiveRendererPty?.(ptyId, true)
    return () => window.api.pty.setActiveRendererPty?.(ptyId, false)
  }, [isActive, isVisible, isWorktreeActive, activeLeafPtyId, terminalManager])

  useEffect(() => {
    const onToggleExpand = (event: Event): void => {
      const detail = (event as CustomEvent<{ tabId?: string }>).detail
      if (!detail?.tabId || detail.tabId !== tabId) {
        return
      }
      const manager = managerRef.current
      if (!manager) {
        return
      }
      const panes = manager.getPanes()
      if (panes.length < 2) {
        return
      }
      const pane = manager.getActivePane() ?? panes[0]
      if (!pane) {
        return
      }
      toggleExpandPane(pane.id)
    }
    window.addEventListener(TOGGLE_TERMINAL_PANE_EXPAND_EVENT, onToggleExpand)
    return () => window.removeEventListener(TOGGLE_TERMINAL_PANE_EXPAND_EVENT, onToggleExpand)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId])

  useEffect(() => {
    const onFocusPane = (event: Event): void => {
      const detail = (event as CustomEvent<FocusTerminalPaneDetail | undefined>).detail
      handleFocusTerminalPaneDetail(detail, {
        tabId,
        manager: managerRef.current,
        acknowledgeAgents: (paneKeys) => useAppStore.getState().acknowledgeAgents(paneKeys),
        surfaceStaleAgentRow,
        scrollToBottomIfOutputSinceLastView: scheduleFollowOutputIfNeeded
      })
    }
    window.addEventListener(FOCUS_TERMINAL_PANE_EVENT, onFocusPane)
    return () => window.removeEventListener(FOCUS_TERMINAL_PANE_EVENT, onFocusPane)
  }, [tabId, managerRef, scheduleFollowOutputIfNeeded])

  useEffect(() => {
    const onPasteText = (event: Event): void => {
      const detail = (event as CustomEvent<PasteTerminalTextDetail | undefined>).detail
      handleTerminalProgrammaticTextPaste({
        detail,
        tabId,
        getManager: () => managerRef.current,
        getPaneTransports: () => paneTransportsRef.current
      })
    }
    window.addEventListener(PASTE_TERMINAL_TEXT_EVENT, onPasteText)
    return () => window.removeEventListener(PASTE_TERMINAL_TEXT_EVENT, onPasteText)
  }, [tabId, managerRef, paneTransportsRef])

  // Dictation finishes into the pane it started in, even if this tab was switched away meanwhile.
  useEffect(
    () =>
      registerDictationTerminalTarget(tabId, {
        insert: (text, paneId) =>
          handleTerminalProgrammaticTextPaste({
            detail: { tabId, text, paneId },
            tabId,
            getManager: () => managerRef.current,
            getPaneTransports: () => paneTransportsRef.current,
            // A hidden tab's terminal must not take focus from where the user went.
            focusAfterPaste: () => isActiveRef.current
          }),
        pressEnter: async (paneId, stillQueued) => {
          // Like an agent prompt paste: the TUI must see the bracketed paste end before Enter.
          await new Promise((resolve) =>
            window.setTimeout(resolve, AGENT_PROMPT_POST_PASTE_SUBMIT_DELAY_MS)
          )
          if (!stillQueued()) {
            return
          }
          managerRef.current
            ?.getPanes()
            .find((pane) => pane.id === paneId)
            ?.terminal.input('\r')
        }
      }),
    [isActiveRef, managerRef, paneTransportsRef, tabId]
  )
}
