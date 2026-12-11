import { pendingSelectionHandle, pendingSelectionWantsHandle } from './pending-session-selection'
import { useContext, useEffect, useCallback, useState } from 'react'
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
    notifyTerminalFrameWidth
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
        viewportMeasurements.forget(handle)
      }
      if (ref) {
        terminalRefs.current.set(handle, ref)
      } else {
        terminalRefs.current.delete(handle)
        queueMicrotask(() => {
          if (!terminalRefs.current.has(handle)) {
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
        if (handle === activeHandleRef.current) {
          subscribeToTerminal(handle)
        }
        return
      }
      // Why: a just-created tab can lose activeHandleRef to a lagging snapshot; honor the pending marker so its web-ready subscribe still fires.
      const isIntendedActive =
        handle === activeHandleRef.current ||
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
      viewportMeasurements
    ]
  )

  const subscribeIntendedActiveTerminal = useCallback(() => {
    const handle = pendingSelectionHandle(pendingSelectionRef.current) ?? activeHandleRef.current
    if (handle && !terminalUnsubsRef.current.has(handle)) {
      subscribeToTerminal(handle)
    }
  }, [activeHandleRef, pendingSelectionRef, subscribeToTerminal, terminalUnsubsRef])

  /** The terminal frame React Native laid out: kept in the one frame ref, then what it changed. */
  const notifyTerminalFrame = useCallback(
    (frame: TerminalFrame) => {
      // Why: notify height imperatively so dock settling re-fits the PTY without rerendering SessionScreen.
      notifyTerminalFrameHeight(Math.round(frame.height))
      // Why: the page reports a hidden frame as 0x0; it keeps the box it was laid out at.
      if (frame.width <= 0) {
        return
      }
      const previous = terminalFrameRef.current
      terminalFrameRef.current = frame
      if (!previous) {
        // Why: a ready document held back for its frame subscribes on the first layout.
        subscribeIntendedActiveTerminal()
      } else if (frame.width !== previous.width) {
        notifyTerminalFrameWidth()
      }
    },
    [
      notifyTerminalFrameHeight,
      notifyTerminalFrameWidth,
      subscribeIntendedActiveTerminal,
      terminalFrameRef
    ]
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
    handleTerminalWebReady,
    notifyTerminalFrame
  }
}

export type MobileSessionTerminalWebviewModel = MobileSessionTabSwitchingModel &
  ReturnType<typeof useMobileSessionTerminalWebview>
