import { useCallback } from 'react'
import { isTerminalOscLinkRanges } from '../../../src/shared/terminal-osc-link-ranges'
import * as nativeChatTerminalStream from './mobile-native-chat-terminal-stream'
import {
  createMobileTerminalStreamLifetime,
  subscribeMobileTerminalSafely
} from './mobile-terminal-stream-subscribe'
import { mobileTerminalSnapshotByteBudget } from './terminal-snapshot-byte-budget'
import {
  readTerminalViewportDims,
  runTerminalViewportFitPass
} from './mobile-terminal-viewport-resubscribe'
import { updateTerminalCwdFromStreamEvent } from './mobile-session-route-helpers'
import type { MobileSessionTerminalSubscriptionFoundationModel } from './use-mobile-session-terminal-subscription-foundation'
import {
  MobileTerminalResumeProof,
  readMobileTerminalResumeOffer
} from './mobile-terminal-resume-proof'

/** Derived from constants, so it is read once rather than on every subscribe. */
const snapshotByteBudget = mobileTerminalSnapshotByteBudget()

export function useMobileSessionTerminalSubscription(
  scope: MobileSessionTerminalSubscriptionFoundationModel
) {
  const {
    client,
    clientId,
    setTerminalModes,
    terminalCwdRef,
    viewportMeasurements,
    terminalUnsubsRef,
    subscribingHandlesRef,
    leaseOnlyHandlesRef,
    initializedHandlesRef,
    terminalDiagnosticsRef,
    viewportResubscribeBudgetRef,
    webReadyHandlesRef,
    activeHandleRef,
    pendingMobileReopenRef,
    terminalResumeRef,
    markTerminalReopen,
    subscribeSeqRef,
    layoutSeqRef,
    terminalFrameRef,
    scheduleDelayedAction,
    showToast,
    markNativeChatInputLeaseReady,
    showNativeChatRef,
    getTerminalRef,
    unsubscribeTerminal,
    unsubscribeTerminalRef,
    signalTerminalInventoryRecovery
  } = scope
  const subscribeToTerminal = useCallback(
    (handle: string): boolean => {
      const diagnostics = terminalDiagnosticsRef.current
      const logSkippedGate = (reason: string) =>
        diagnostics.streamSkipped(handle, reason, handle === activeHandleRef.current)
      if (!client) {
        logSkippedGate('no-client')
        return false
      }
      if (clientId === null) {
        logSkippedGate('no-client-identity')
        return false
      }
      if (terminalUnsubsRef.current.has(handle)) {
        logSkippedGate('already-subscribed')
        return false
      }
      if (subscribingHandlesRef.current.has(handle)) {
        logSkippedGate('subscribe-in-flight')
        return false
      }
      const covered = nativeChatTerminalStream.isTerminalCoveredByNativeChat(
        showNativeChatRef.current,
        activeHandleRef.current,
        handle
      )
      // Why: a native-chat-covered terminal has no mounted webview, so only gate on the webview when not covered.
      if (!covered) {
        const ref = getTerminalRef(handle)
        if (!ref) {
          logSkippedGate('no-webview-ref')
          return false
        }
        if (!webReadyHandlesRef.current.has(handle)) {
          logSkippedGate('webview-not-ready')
          return false
        }
        const frame = terminalFrameRef.current
        if (!viewportMeasurements.fresh(handle)) {
          // Why: the frame's first layout subscribes it; going now would miss the dims (page web-ready precedes it).
          if (!frame) {
            logSkippedGate('frame-not-laid-out')
            return false
          }
          // Why: sized from the box the ready document reported, the host serializes the snapshot at the phone's size.
          const dims = ref.fitDimensions(frame)
          diagnostics.viewportMeasured(handle, dims, frame.height)
          if (dims) {
            viewportMeasurements.record(handle, dims)
          }
        }
      }

      subscribingHandlesRef.current.add(handle)
      if (covered) {
        leaseOnlyHandlesRef.current.add(handle)
      } else {
        leaseOnlyHandlesRef.current.delete(handle)
      }
      const seq = (subscribeSeqRef.current.get(handle) ?? 0) + 1
      subscribeSeqRef.current.set(handle, seq)
      const viewport = viewportMeasurements.fresh(handle) ?? null
      diagnostics.streamArmed(handle, seq, viewport)
      const sentViewport = nativeChatTerminalStream.mobileNativeChatSubscribeViewport(
        covered,
        viewport
      )
      const pendingReopen = pendingMobileReopenRef.current
      const mobileReopenId =
        sentViewport && handle === activeHandleRef.current && pendingReopen?.handle === handle
          ? pendingReopen.id
          : undefined
      const document = !covered ? getTerminalRef(handle) : undefined
      const tracksOutput = Boolean(sentViewport && document?.writeWithParseAck)
      const resume = tracksOutput
        ? terminalResumeRef.current.get(handle)?.request(document)
        : undefined
      let offer: ReturnType<typeof readMobileTerminalResumeOffer> = null
      let streamId: number | undefined
      if (!covered) {
        terminalResumeRef.current.delete(handle)
      }

      const lifetime = createMobileTerminalStreamLifetime({
        isSubscriptionCurrent: () => subscribeSeqRef.current.get(handle) === seq,
        currentTerminal: () => getTerminalRef(handle),
        scheduleDelayedAction,
        onEnd: () => {
          unsubscribeTerminalRef.current(handle)
          signalTerminalInventoryRecovery()
        }
      })

      const adoptDisplayMode = (displayMode: unknown) => {
        if (displayMode !== 'auto' && displayMode !== 'phone' && displayMode !== 'desktop') {
          return
        }
        // Reuse mode Map on no-op frames so every stream pass cannot rerender the route.
        setTerminalModes((prev) =>
          prev.get(handle) === displayMode ? prev : new Map(prev).set(handle, displayMode)
        )
      }

      // Why: viewport is embedded in the subscribe params so the server auto-fits before serializing scrollback (no focus→safeFit race).
      const stopStream = subscribeMobileTerminalSafely(
        client,
        {
          terminal: handle,
          client: { id: clientId, type: 'mobile' as const },
          viewport: sentViewport,
          ...(mobileReopenId ? { mobileReopenId } : {}),
          ...(resume ? { resume } : {}),
          capabilities: {
            ...nativeChatTerminalStream.mobileNativeChatTerminalCapabilities(covered),
            ...(tracksOutput ? { mobileOutputResume: 1 } : {})
          },
          // Undefined on a phone, where no per-message cap exists; omitted rather than sent as
          // undefined so an older host sees the params it has always seen.
          ...(snapshotByteBudget === undefined ? {} : { snapshotByteBudget })
        },
        (result, deferAck) => {
          if (!lifetime.isCurrent()) {
            return
          }
          const data = result as Record<string, unknown>
          diagnostics.firstStreamEvent(handle, seq, data.type)
          if (data.type === 'end' || data.type === 'error') {
            lifetime.end()
            return
          }
          if (data.type === 'subscribed') {
            if (!covered) {
              const nextId = typeof data.streamId === 'number' ? data.streamId : undefined
              if (streamId !== undefined && streamId !== nextId) {
                initializedHandlesRef.current.delete(handle)
              }
              streamId = nextId
              terminalResumeRef.current.delete(handle)
              offer = readMobileTerminalResumeOffer(data)
              if (data.resumed === true) {
                if (
                  !resume ||
                  offer?.seq !== resume.seq ||
                  !document ||
                  getTerminalRef(handle) !== document
                ) {
                  // A receipt for a document that disappeared cannot apply; recover with a snapshot.
                  lifetime.end()
                  return
                }
                const proof = new MobileTerminalResumeProof(document, offer)
                proof.painted()
                terminalResumeRef.current.set(handle, proof)
                initializedHandlesRef.current.add(handle)
                adoptDisplayMode(data.displayMode)
              }
            }
            if (mobileReopenId && pendingMobileReopenRef.current?.id === mobileReopenId) {
              pendingMobileReopenRef.current = null
            }
            markNativeChatInputLeaseReady(handle)
            return
          }
          // Why: keep the subscription as the input-floor lease but don't mutate covered xterm state; return-to-terminal resubscribes.
          if (
            nativeChatTerminalStream.isTerminalCoveredByNativeChat(
              showNativeChatRef.current,
              activeHandleRef.current,
              handle
            )
          ) {
            return
          }
          // Why: drop `resized` events older than the seen seq (superseded layout); scrollback always resets the mark, else reconnect blanks the terminal.
          const eventSeq = typeof data.seq === 'number' ? data.seq : null
          if (eventSeq != null && data.type === 'resized') {
            const last = layoutSeqRef.current.get(handle)
            if (last != null && eventSeq < last && last - eventSeq <= 20) {
              console.log('[fit][session] DROP-stale-seq', {
                handle: handle.slice(-8),
                type: data.type,
                eventSeq,
                lastSeq: last,
                cols: data.cols,
                rows: data.rows,
                displayMode: data.displayMode
              })
              return
            }
            layoutSeqRef.current.set(handle, eventSeq)
          } else if (eventSeq != null && data.type === 'scrollback') {
            layoutSeqRef.current.set(handle, eventSeq)
          }
          if (data.type === 'scrollback') {
            diagnostics.streamScrollback(handle, seq, eventSeq, data)
            if (initializedHandlesRef.current.has(handle)) {
              return
            }
            updateTerminalCwdFromStreamEvent(handle, data, terminalCwdRef.current)
            const { hostCols, hostRows } = readTerminalViewportDims(data)
            // Why: absent host dims must not be coerced into a comparable size — 80x24
            // never equals a phone viewport and armed a zero-delay resubscribe loop (STA-3337).
            const measured = viewportMeasurements.fresh(handle)
            const cols = hostCols ?? measured?.cols ?? 80
            const rows = hostRows ?? measured?.rows ?? 24
            const initialData = typeof data.serialized === 'string' ? data.serialized : ''
            const oscLinks = isTerminalOscLinkRanges(data.oscLinks) ? data.oscLinks : undefined
            const ref = getTerminalRef(handle)
            // Why: only mark initialized once init() reaches the WebView, else later scrollback is dropped and the terminal stays blank.
            if (!ref) {
              console.log('[fit][session] scrollback DROPPED — no terminal ref', {
                handle: handle.slice(-8),
                cols,
                rows
              })
              return
            }
            const frame = terminalFrameRef.current
            const kittyFlags = data.kittyKeyboardFlags
            ref.init({ cols, rows, initialData, preserveScroll: true, oscLinks, kittyFlags, frame })
            initializedHandlesRef.current.add(handle)
            if (offer && ref === document) {
              const proof = new MobileTerminalResumeProof(ref, offer)
              terminalResumeRef.current.set(handle, proof)
              void ref
                .awaitReady()
                .then(() => {
                  if (lifetime.isCurrent()) {
                    proof.painted()
                  }
                })
                .catch(() => {
                  if (terminalResumeRef.current.get(handle) === proof) {
                    terminalResumeRef.current.delete(handle)
                  }
                })
            }
            adoptDisplayMode(data.displayMode)
            // Why: cold-start refit — init()'s fit can run against a transient scrollWidth, so re-fire against a settled DOM.
            lifetime.scheduleSettledFit(ref)
            // Why: a subscribe without a viewport (no reported cell box) measures after init and
            // resubscribes so the server can phone-fit — bounded per handle so a
            // non-converging host degrades visibly instead of hot-looping (STA-3337).
            runTerminalViewportFitPass({
              handle,
              seq,
              hostCols,
              hostRows,
              displayMode:
                (!sentViewport && pendingMobileReopenRef.current?.handle === handle) ||
                typeof data.displayMode !== 'string'
                  ? null
                  : data.displayMode,
              sentViewport: sentViewport ?? null,
              budget: viewportResubscribeBudgetRef.current,
              diagnostics,
              viewportMeasurements,
              subscribeSeqRef,
              terminalUnsubsRef,
              terminalFrameRef,
              getTerminalRef,
              unsubscribeTerminal,
              subscribeToTerminal,
              scheduleDelayedAction,
              showToast
            })
          } else if (data.type === 'metadata') {
            updateTerminalCwdFromStreamEvent(handle, data, terminalCwdRef.current)
          } else if (data.type === 'data') {
            updateTerminalCwdFromStreamEvent(handle, data, terminalCwdRef.current)
            // Why: missing ref is the likely cause of "blank but input works" — writes dropped after mid-flight unmount or scrollback never landed.
            const dataRef = getTerminalRef(handle)
            if (!dataRef) {
              console.log('[fit][session] data DROPPED — no terminal ref', {
                handle: handle.slice(-8),
                chunkLen: typeof data.chunk === 'string' ? data.chunk.length : 0,
                initialized: initializedHandlesRef.current.has(handle)
              })
              return
            }
            if (!initializedHandlesRef.current.has(handle)) {
              console.log('[fit][session] data RECEIVED before scrollback', {
                handle: handle.slice(-8),
                chunkLen: typeof data.chunk === 'string' ? data.chunk.length : 0
              })
            }
            if (typeof data.chunk === 'string') {
              const proof = terminalResumeRef.current.get(handle)
              const parsed =
                proof?.terminal === dataRef
                  ? proof.receipt(data.sourceSeq, data.chunk.length)
                  : undefined
              if (dataRef.writeWithParseAck && (parsed || deferAck)) {
                const bridgeAck = deferAck?.()
                dataRef.writeWithParseAck(data.chunk, (didParse) => {
                  parsed?.(didParse)
                  bridgeAck?.()
                })
              } else {
                dataRef.write(data.chunk)
              }
            }
          } else if (data.type === 'resized') {
            terminalResumeRef.current.delete(handle)
            updateTerminalCwdFromStreamEvent(handle, data, terminalCwdRef.current)
            // Server resize: reinit xterm on a full-buffer snapshot (width reflow rewraps scrollback), else just resize geometry.
            const viewport = viewportMeasurements.fresh(handle) ?? null
            const [cols, rows] = viewportResubscribeBudgetRef.current.observeResize(
              handle,
              data,
              viewport
            )
            const serialized = typeof data.serialized === 'string' ? data.serialized : null
            diagnostics.streamResized(handle, seq, eventSeq, data, getTerminalRef(handle) != null)
            const oscLinks = isTerminalOscLinkRanges(data.oscLinks) ? data.oscLinks : undefined
            if (serialized != null) {
              getTerminalRef(handle)?.init({
                cols,
                rows,
                initialData: serialized,
                preserveScroll: true,
                oscLinks,
                kittyFlags: data.kittyKeyboardFlags,
                frame: terminalFrameRef.current
              })
            } else {
              getTerminalRef(handle)?.resize(cols, rows, terminalFrameRef.current)
            }
            adoptDisplayMode(data.displayMode)
            lifetime.scheduleSettledFit(getTerminalRef(handle))
          }
        },
        lifetime.end
      )

      const unsub = lifetime.wrapUnsubscribe(stopStream)
      if (lifetime.isCurrent()) {
        terminalUnsubsRef.current.set(handle, unsub)
      } else {
        unsub()
      }
      subscribingHandlesRef.current.delete(handle)
      return true
    },
    [
      client,
      clientId,
      getTerminalRef,
      markNativeChatInputLeaseReady,
      pendingMobileReopenRef,
      scheduleDelayedAction,
      showToast,
      signalTerminalInventoryRecovery,
      terminalResumeRef,
      viewportMeasurements
    ]
  )
  const reopenActiveTerminal = useCallback(
    (handle: string, id: string) => {
      if (handle !== activeHandleRef.current) {
        return
      }
      markTerminalReopen(handle, id)
      if (terminalUnsubsRef.current.has(handle) || subscribingHandlesRef.current.has(handle)) {
        unsubscribeTerminal(handle)
      }
      subscribeToTerminal(handle)
    },
    [
      activeHandleRef,
      markTerminalReopen,
      subscribeToTerminal,
      subscribingHandlesRef,
      terminalUnsubsRef,
      unsubscribeTerminal
    ]
  )
  return {
    subscribeToTerminal,
    reopenActiveTerminal
  }
}

export type MobileSessionTerminalSubscriptionModel =
  MobileSessionTerminalSubscriptionFoundationModel &
    ReturnType<typeof useMobileSessionTerminalSubscription>
