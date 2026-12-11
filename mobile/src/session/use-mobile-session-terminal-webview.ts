import { pendingSelectionHandle, pendingSelectionWantsHandle } from './pending-session-selection'
import { useContext, useEffect, useCallback, useState, useRef } from 'react'
import {
  MobileTerminalInputSender,
  supportsOrderedTerminalInput,
  type SendMobileTerminalInput
} from '../terminal/mobile-terminal-input-sender'
import { WorkspaceServerContext } from '../transport/workspace-server-context'
import type { TerminalWebViewHandle } from '../terminal/terminal-webview-contract'
import type { TerminalFrame } from '../terminal/terminal-webview-messages'
import type { MobileSessionTabSwitchingModel } from './use-mobile-session-tab-switching'

export function useMobileSessionTerminalWebview(scope: MobileSessionTabSwitchingModel) {
  const {
    client,
    connState,
    hostCapabilities,
    hostId,
    worktreeId,
    markdownDocs,
    fileDocs,
    terminalGestureInputBucketsRef,
    terminalGestureInputQueuesRef,
    terminalGestureInputInFlightRef,
    terminalRefs,
    terminalUnsubsRef,
    leaseOnlyHandlesRef,
    initializedHandlesRef,
    terminalDiagnosticsRef,
    webReadyHandlesRef,
    activeHandleRef,
    pendingSelectionRef,
    activeSessionTab,
    unsubscribeTerminal,
    unsubscribeTerminalRef,
    subscribeToTerminal,
    nativeChatStream,
    readMarkdownTab,
    readFileTab,
    terminalFrameRef,
    terminalResumeRef,
    viewportMeasurements,
    notifyTerminalFrameHeight,
    notifyTerminalFrameWidth,
    notifyTerminalCellBoxChange,
    visibleTerminalHandles,
    visibleTerminalHandlesRef,
    showNativeChatRef,
    switchTab,
    handleTerminalTap
  } = scope
  const server = useContext(WorkspaceServerContext)
  const supportsOrdering = supportsOrderedTerminalInput(
    hostCapabilities,
    server ? (server.desktopCapabilities ?? null) : undefined
  )
  const [inputSender] = useState(() => new MobileTerminalInputSender())
  useEffect(() => {
    if (connState !== 'connected') {
      inputSender.cancelAll()
    }
  }, [connState, inputSender])
  useEffect(() => () => inputSender.cancelAll(), [client, hostId, worktreeId, inputSender])
  const sendTerminalUserInput = useCallback<SendMobileTerminalInput>(
    (rpc, params, options, admission) => {
      if (rpc !== client) {
        admission?.onAdmission?.(false)
        return Promise.resolve('refused')
      }
      return inputSender.request(rpc, params, supportsOrdering, options, admission)
    },
    [client, inputSender, supportsOrdering]
  )
  // Why: only store the ref; subscribe on web-ready to avoid the blank-terminal race (init queued before xterm.js loaded).
  const setTerminalWebViewRef = useCallback(
    (handle: string, ref: TerminalWebViewHandle | null) => {
      terminalDiagnosticsRef.current.webViewRef(handle, ref != null)
      const previous = terminalRefs.current.get(handle)
      if (previous !== ref) {
        if (previous) {
          inputSender.cancel(handle)
        }
        terminalResumeRef.current.delete(handle)
        viewportMeasurements.forgetGrid(handle)
      }
      if (ref) {
        terminalRefs.current.set(handle, ref)
      } else {
        terminalRefs.current.delete(handle)
        queueMicrotask(() => {
          if (!terminalRefs.current.has(handle)) {
            viewportMeasurements.forget(handle)
            webReadyHandlesRef.current.delete(handle)
            if (terminalUnsubsRef.current.has(handle) && !leaseOnlyHandlesRef.current.has(handle)) {
              unsubscribeTerminalRef.current(handle)
            }
          }
        })
        terminalGestureInputBucketsRef.current.delete(handle)
        terminalGestureInputQueuesRef.current.delete(handle)
        terminalGestureInputInFlightRef.current.delete(handle)
      }
    },
    [inputSender, terminalResumeRef, viewportMeasurements]
  )

  const handleTerminalWebReady = useCallback(
    (handle: string) => {
      const wasAlreadyReady = webReadyHandlesRef.current.has(handle)
      if (wasAlreadyReady) {
        terminalResumeRef.current.delete(handle)
        viewportMeasurements.invalidate(handle)
      }
      webReadyHandlesRef.current.add(handle)
      nativeChatStream.notifyWebReady(handle, wasAlreadyReady)
      terminalDiagnosticsRef.current.webViewReady(
        handle,
        wasAlreadyReady,
        handle === activeHandleRef.current
      )
      if (wasAlreadyReady && initializedHandlesRef.current.has(handle)) {
        // Why: WebView reloaded (hot reload / Android churn); old xterm buffer is gone, so resubscribe for a fresh scrollback.
        unsubscribeTerminal(handle)
        if (
          handle === activeHandleRef.current ||
          visibleTerminalHandlesRef.current.includes(handle)
        ) {
          subscribeToTerminal(handle)
        }
        return
      }
      // Why: a just-created tab can lose activeHandleRef to a lagging snapshot; honor the pending marker so its web-ready subscribe still fires.
      const isIntendedActive =
        handle === activeHandleRef.current ||
        visibleTerminalHandlesRef.current.includes(handle) ||
        pendingSelectionWantsHandle(pendingSelectionRef.current, handle)
      // Why: web-ready carried the cell box xterm laid out, so subscribeToTerminal sizes this subscribe.
      if (isIntendedActive && !terminalUnsubsRef.current.has(handle)) {
        subscribeToTerminal(handle)
      }
    },
    [
      nativeChatStream,
      subscribeToTerminal,
      terminalResumeRef,
      unsubscribeTerminal,
      viewportMeasurements,
      visibleTerminalHandlesRef
    ]
  )

  const notifyTerminalFrame = useCallback(
    (frame: TerminalFrame) => {
      if (frame.width > 0) {
        terminalFrameRef.current = frame
      }
    },
    [terminalFrameRef]
  )

  const notifyTerminalPaneFrame = useCallback(
    (handle: string, frame: TerminalFrame) => {
      const active =
        (pendingSelectionHandle(pendingSelectionRef.current) ?? activeHandleRef.current) === handle
      if (active) {
        notifyTerminalFrameHeight(Math.round(frame.height))
      }
      if (frame.width <= 0 || frame.height <= 0) {
        return
      }
      const previous = viewportMeasurements.frame(handle)
      viewportMeasurements.recordFrame(handle, frame)
      if (!active && !visibleTerminalHandlesRef.current.includes(handle)) {
        return
      }
      if (!terminalUnsubsRef.current.has(handle)) {
        subscribeToTerminal(handle)
      } else if (active && previous && frame.width !== previous.width) {
        notifyTerminalFrameWidth()
      } else if (
        !active &&
        previous &&
        (frame.width !== previous.width || frame.height !== previous.height)
      ) {
        notifyTerminalCellBoxChange(handle)
      }
    },
    [
      activeHandleRef,
      notifyTerminalFrameHeight,
      notifyTerminalFrameWidth,
      notifyTerminalCellBoxChange,
      pendingSelectionRef,
      subscribeToTerminal,
      terminalUnsubsRef,
      viewportMeasurements,
      visibleTerminalHandlesRef
    ]
  )

  const previousVisible = useRef(visibleTerminalHandles)
  useEffect(() => {
    const previouslyVisible = previousVisible.current
    previousVisible.current = visibleTerminalHandles
    const intended = pendingSelectionHandle(pendingSelectionRef.current) ?? activeHandleRef.current
    for (const handle of previouslyVisible) {
      if (
        handle !== intended &&
        !visibleTerminalHandles.includes(handle) &&
        terminalUnsubsRef.current.has(handle)
      ) {
        unsubscribeTerminal(handle)
      }
    }
    if (connState === 'connected' && visibleTerminalHandles.length === 2) {
      for (const handle of visibleTerminalHandles) {
        // A new pane's onLayout or web-ready event has precedence over its former full-size frame.
        if (previouslyVisible.includes(handle) && !terminalUnsubsRef.current.has(handle)) {
          subscribeToTerminal(handle)
        }
      }
    }
  }, [
    activeHandleRef,
    connState,
    pendingSelectionRef,
    subscribeToTerminal,
    terminalUnsubsRef,
    unsubscribeTerminal,
    visibleTerminalHandles
  ])

  const selectVisibleTerminal = useCallback(
    (handle: string): boolean => {
      if (showNativeChatRef.current || !visibleTerminalHandlesRef.current.includes(handle)) {
        return false
      }
      if (handle !== activeHandleRef.current) {
        switchTab(handle, true)
      }
      return true
    },
    [activeHandleRef, showNativeChatRef, switchTab, visibleTerminalHandlesRef]
  )

  const nextFocusFrame = useRef<ReturnType<typeof requestAnimationFrame> | null>(null)
  useEffect(
    () => () => {
      if (nextFocusFrame.current !== null) {
        cancelAnimationFrame(nextFocusFrame.current)
      }
    },
    []
  )
  const tapVisibleTerminal = useCallback(
    (handle: string) => {
      const alreadyActive = handle === activeHandleRef.current
      if (!selectVisibleTerminal(handle)) {
        return
      }
      if (nextFocusFrame.current !== null) {
        cancelAnimationFrame(nextFocusFrame.current)
        nextFocusFrame.current = null
      }
      if (alreadyActive) {
        handleTerminalTap(handle)
      } else {
        nextFocusFrame.current = requestAnimationFrame(() => {
          nextFocusFrame.current = null
          if (activeHandleRef.current === handle) {
            handleTerminalTap(handle)
          }
        })
      }
    },
    [activeHandleRef, handleTerminalTap, selectVisibleTerminal]
  )

  useEffect(() => {
    if (activeSessionTab?.type !== 'markdown') {
      return
    }
    const doc = markdownDocs.get(activeSessionTab.id)
    if (!doc) {
      void readMarkdownTab(activeSessionTab)
    }
  }, [activeSessionTab, markdownDocs, readMarkdownTab])

  useEffect(() => {
    if (activeSessionTab?.type !== 'file') {
      return
    }
    const doc = fileDocs.get(activeSessionTab.id)
    if (!doc) {
      void readFileTab(activeSessionTab)
    }
  }, [activeSessionTab, fileDocs, readFileTab])
  return {
    sendTerminalUserInput,
    supportsOrderedTerminalInput: supportsOrdering,
    setTerminalWebViewRef,
    selectVisibleTerminal,
    handleTerminalTap: tapVisibleTerminal,
    handleTerminalWebReady,
    notifyTerminalFrame,
    notifyTerminalPaneFrame
  }
}

export type MobileSessionTerminalWebviewModel = MobileSessionTabSwitchingModel &
  ReturnType<typeof useMobileSessionTerminalWebview>
