import { syncRemoteOutputCadence } from './remote-output-cadence'
import * as unhideCoverage from './hidden-unhide-snapshot-coverage'
import { isRemoteRuntimePtyId } from '../../../../../shared/remote-runtime-pty-id'
import { recordTerminalFreezeBreadcrumb } from '../terminal-freeze-breadcrumbs'
import { redactPtyIdForDiagnostics } from '../../../../../shared/pty-delivery-diagnostics'
import {
  terminalRewriteOutputRenderRefreshDecision,
  terminalRewriteOutputPrefersRenderRefresh,
  windowsEastAsianOutputPrefersRenderRefresh
} from '@/lib/pane-manager/terminal-complex-script'
import { RESET_AFTER_BYTE_GAP } from '../../../../../shared/terminal-mode-reset-profiles'
import { recordTerminalOutput } from '@/lib/pane-manager/pane-scroll'
import { ensureArabicShapingJoinerForText } from '@/lib/pane-manager/terminal-arabic-shaping-joiner'
import { registerPtyModelRestoreNeededHandler } from '../pty-model-restore-channel'
import type { PtyModelRestoreNeededEvent } from '../../../../../shared/pty-model-restore-marker'
import {
  acquireHiddenRendererPtyDeliveryClaim,
  declareRendererPtyDeliveryVisible
} from '../pty-renderer-delivery-claims'

import { HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS } from './hidden-output-restore-limits'
import { replayHiddenOutputTail } from './hidden-output-tail-replay'
import {
  bindHiddenGraphicsDelivery,
  hasHiddenGraphicsOutputGap,
  retainsHiddenGraphics
} from './hidden-graphics-delivery'
import {
  FOREGROUND_THROUGHPUT_IMMEDIATE_CHARS,
  FOREGROUND_INTERACTIVE_REDRAW_CHARS,
  FOREGROUND_INTERACTIVE_REDRAW_WINDOW_MS,
  FOREGROUND_IMMEDIATE_BUDGET_CHARS,
  consumeForegroundImmediateBudget
} from './foreground-output-budgets'
import {
  shouldWritePtyOutputForeground,
  consumeInactiveForegroundImmediateBudget
} from './foreground-output-scan'

import { terminalInputEchoAllowanceMs } from './terminal-input-echo-delay'

import type { ConnectPanePtySession } from './connect-pane-pty-session'

export function bindForegroundOutputRefresh(session: ConnectPanePtySession): void {
  // Extends the suppression window; every backpressure signal resets the timer so the deferred repaint fires once, SUPPRESS_MS after the last signal.
  session.noteHiddenOutputRestoreFloodBackpressure = function (): void {
    session.extendHiddenOutputRestoreFloodSuppression()
    const ptyId = session.transport.getPtyId()
    if (ptyId === null) {
      return
    }
    session.clearHiddenOutputRestoreFloodRepaintTimer()
    session.hiddenOutputRestoreFloodRepaintTimer = setTimeout(() => {
      session.hiddenOutputRestoreFloodRepaintTimer = null
      if (session.disposed || session.transport.getPtyId() !== ptyId) {
        return
      }
      // Why one repaint: flood-dropped bytes leave a gap the live stream can't heal; once quiet, one snapshot restore repaints from main's authoritative buffer.
      session.repaintAfterFloodWhenFollowingOutput(ptyId)
    }, HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS)
  }

  // Why: main reports dropped renderer-bound bytes out-of-band, routed per PTY by pty-model-restore-channel.ts.
  function handleModelRestoreNeededMarker(event: PtyModelRestoreNeededEvent): void {
    const ptyId = session.transport.getPtyId()
    if (
      session.disposed ||
      event.id !== ptyId ||
      session.deps.paneTransportsRef.current.get(session.pane.id) !== session.transport
    ) {
      return
    }
    const episode = typeof event.hiddenDropEpisode === 'number' ? event.hiddenDropEpisode : null
    if (
      event.reason === 'unhide' &&
      !shouldWritePtyOutputForeground(session.deps.isVisibleRef.current) &&
      retainsHiddenGraphics(session.transport, ptyId)
    ) {
      return
    }
    const previousDropEpisode = session.hiddenOutputRestoreLatestDropEpisode
    // Why: main's latch stays armed until a restore paints, so a gap it can never serve re-marks
    // on every unhide. A repeat of the disclosed episode is that same gap; any other marker may
    // be new loss and proceeds, failing toward recovery.
    const disclosed = session.hiddenOutputRestoreDisclosedGap
    if (
      episode !== null &&
      disclosed !== null &&
      disclosed.ptyId === ptyId &&
      disclosed.episode === episode
    ) {
      return
    }
    if (
      event.reason !== 'unhide' &&
      episode === null &&
      typeof event.markerSeq === 'number' &&
      session.restoredSnapshotBaselinePtyId === ptyId &&
      session.restoredSnapshotBaselineSeq !== null &&
      event.markerSeq <= session.restoredSnapshotBaselineSeq
    ) {
      return
    }
    if (episode !== null) {
      session.hiddenOutputRestoreLatestDropEpisode = episode
    }
    recordTerminalFreezeBreadcrumb('restore-marker', {
      id: redactPtyIdForDiagnostics(ptyId)
    })
    const tail = event.hiddenTail
    if (
      event.reason === 'unhide' &&
      episode !== null &&
      Number.isSafeInteger(episode) &&
      tail &&
      event.markerSeq === tail.endSeq &&
      replayHiddenOutputTail(session, ptyId, episode, tail)
    ) {
      return
    }
    // Why: dropped bytes invalidate cross-chunk carry — a partial OSC-9999 prefix spanning the gap would corrupt the next live chunk.
    session.transport.resetCrossChunkParserState?.()
    // Why gated (rc.7.perf loop): on a visible pane these markers come from our own restore starving ACKs; re-arming per marker kept the fetch loop alive all flood, so defer to one post-flood repaint.
    if (session.isForegroundRestoreBackpressureContext()) {
      unhideCoverage.handleUnhideRestoreBackpressure(session, event, previousDropEpisode)
      return
    }
    // Why the emulator too: it carries state across chunks exactly like the
    // parser does. If the gap swallowed the `ESC[22m` closing a bold run,
    // every cell written afterwards inherits it. This marker is the one point
    // where "bytes were dropped" is known, so ground the pen here rather than
    // relying on each recovery path to remember (STA-4042).
    // Why after the backpressure return and not before: under flood these
    // markers arrive continuously, and writing per marker would add work in
    // exactly the case that guard exists to damp. The flood path repaints via
    // session.buildMainModelSnapshotReplayWrites, which grounds the pen itself, so
    // nothing is lost by skipping it here.
    session.streamPosition.invalidate({ grounded: true })
    session.writePtyOutputToXterm(RESET_AFTER_BYTE_GAP, true)
    // Why: a marker during an in-flight restore means that snapshot may predate the drop, so a fresh one must follow; capture BEFORE the mark, which starts a restore synchronously on a visible pane.
    const restoreWasInFlight = session.hiddenOutputRestoreInFlight !== null
    if (event.reason === 'unhide') {
      session.markHiddenOutputRestoreNeeded()
    } else {
      session.markHiddenOutputRestoreAfterGap(ptyId)
    }
    if (restoreWasInFlight) {
      session.hiddenOutputRestoreFreshSnapshotNeeded = true
    }
  }

  function syncModelRestoreNeededSubscription(ptyId: string | null): void {
    if (session.modelRestoreSubscribedPtyId === ptyId) {
      return
    }
    session.unregisterModelRestoreNeeded?.()
    session.unregisterModelRestoreNeeded = null
    // Marker bookkeeping is per PTY stream, like the restore state itself.
    session.hiddenOutputRestoreLatestDropEpisode = null
    session.hiddenOutputRestoreDisclosedGap = null
    session.modelRestoreSubscribedPtyId = ptyId
    // Why: markers exist only for PTYs whose bytes transit local main;
    // remote-runtime transports are structurally unaffected.
    if (!ptyId || isRemoteRuntimePtyId(ptyId)) {
      return
    }
    session.unregisterModelRestoreNeeded = registerPtyModelRestoreNeededHandler(
      ptyId,
      handleModelRestoreNeededMarker
    )
  }

  session.handleRemoteOutputPauseChanged = (paused, supported, dropsReported): void => {
    const ptyId = session.transport.getPtyId()
    if (!ptyId || !isRemoteRuntimePtyId(ptyId)) {
      return
    }
    if (!paused) {
      const wasGated = session.remoteOutputGatedPtyId === ptyId
      if (wasGated) {
        session.remoteOutputGatedPtyId = null
        if (!session.mainSideEffectAuthority) {
          session.dropSideEffectFactConsumer()
        }
      }
      if (wasGated && session.hiddenOutputRestorePtyId === ptyId) {
        session.requestHiddenOutputRestoreIfNeeded()
      }
      return
    }
    if (session.remoteOutputGatedPtyId !== ptyId) {
      session.remoteOutputGatedPtyId = ptyId
    }
    if (supported && session.remoteOutputFactConsumerPtyId !== ptyId) {
      session.registerSideEffectFactConsumerForPty(ptyId, true)
      session.remoteOutputFactConsumerPtyId = ptyId
    }
    // Why: a host that reports drops lets a quiet pane reveal with zero snapshot fetches; others may have dropped anything.
    if (!(supported && dropsReported)) {
      session.markHiddenOutputRestoreNeeded()
    }
  }

  session.handleRemotePausedOutputDropped = (): void => {
    const ptyId = session.transport.getPtyId()
    if (session.disposed || !ptyId || !isRemoteRuntimePtyId(ptyId)) {
      return
    }
    // Why: the gap invalidates cross-chunk carry, exactly like a local drop marker.
    session.transport.resetCrossChunkParserState?.()
    const restoreWasInFlight = session.hiddenOutputRestoreInFlight !== null
    session.markHiddenOutputRestoreAfterGap(ptyId)
    if (restoreWasInFlight) {
      session.hiddenOutputRestoreFreshSnapshotNeeded = true
    }
  }

  const graphics = bindHiddenGraphicsDelivery(session)
  let claimRetainsGraphics = false
  let claimRetainsTail = false
  session.syncHiddenRendererPtyDelivery = (relayReplayNeeded = false): void => {
    const ptyId = session.transport.getPtyId()
    const shouldHide =
      !session.disposed && !shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)
    const canSnapshot = session.canUseHiddenOutputSnapshot(ptyId)
    // COMPAT(legacy-relay-bridge): paused panes recover from the relay screen.
    const transportGate =
      (ptyId !== null && ptyId === session.legacyRelayBridgePtyId) ||
      (isRemoteRuntimePtyId(ptyId) && canSnapshot)
    const mainGate = !transportGate && canSnapshot && session.isHiddenDeliveryGateManagedPty(ptyId)
    const retainGraphics = graphics.sync(ptyId, shouldHide, transportGate, mainGate)
    syncModelRestoreNeededSubscription(ptyId)
    syncRemoteOutputCadence(session)
    if (session.remoteOutputGatedPtyId !== null && session.remoteOutputGatedPtyId !== ptyId) {
      session.remoteOutputGatedPtyId = null
      if (!session.mainSideEffectAuthority) {
        session.dropSideEffectFactConsumer()
      }
    }
    if (
      session.hiddenDeliverySyncedPtyId !== null &&
      (session.hiddenDeliverySyncedPtyId !== ptyId || !mainGate)
    ) {
      session.releaseHiddenDeliveryClaim?.()
      session.releaseHiddenDeliveryClaim = null
      session.hiddenDeliverySyncedPtyId = null
    }
    if (transportGate) {
      if (relayReplayNeeded) {
        session.transport.setOutputPaused?.(true, true)
      } else {
        session.transport.setOutputPaused?.(shouldHide && !retainGraphics)
      }
      return
    }
    if (!ptyId || !mainGate) {
      return
    }
    const isFirstSyncForPty = session.hiddenDeliverySyncedPtyId !== ptyId
    session.hiddenDeliverySyncedPtyId = ptyId
    if (shouldHide) {
      const previous = session.releaseHiddenDeliveryClaim
      const retainTail = !hasHiddenGraphicsOutputGap(session.transport, ptyId)
      if (!previous || claimRetainsGraphics !== retainGraphics || claimRetainsTail !== retainTail) {
        session.releaseHiddenDeliveryClaim = acquireHiddenRendererPtyDeliveryClaim(
          ptyId,
          retainTail,
          retainGraphics
        )
        claimRetainsGraphics = retainGraphics
        claimRetainsTail = retainTail
        previous?.()
      }
    } else if (session.releaseHiddenDeliveryClaim) {
      session.releaseHiddenDeliveryClaim()
      session.releaseHiddenDeliveryClaim = null
    } else if (isFirstSyncForPty) {
      // Why: clear unconditionally on first sync — a stale main-side hidden bit can survive a renderer reload for daemon-backed PTYs that keep their session id.
      declareRendererPtyDeliveryVisible(ptyId)
    }
  }
  session.releaseHiddenRendererPtyDelivery = (): void => {
    graphics.release()
    session.transport.setOutputPaused?.(false)
    if (session.remoteOutputGatedPtyId !== null) {
      session.remoteOutputGatedPtyId = null
      if (!session.mainSideEffectAuthority) {
        session.dropSideEffectFactConsumer()
      }
    }
    session.releaseHiddenDeliveryClaim?.()
    session.releaseHiddenDeliveryClaim = null
    session.hiddenDeliverySyncedPtyId = null
    session.unregisterModelRestoreNeeded?.()
    session.unregisterModelRestoreNeeded = null
    session.modelRestoreSubscribedPtyId = null
  }

  session.beforeTerminalOutputWrite = function (data: string): void {
    // Why: shaping must register before xterm parses the RTL bytes that need it.
    ensureArabicShapingJoinerForText(session.pane.terminal, data)
    recordTerminalOutput(session.pane.terminal)
  }

  session.consumeForegroundImmediateBudget = function (dataLength: number): boolean {
    return consumeForegroundImmediateBudget(
      session.foregroundImmediateBudget,
      dataLength,
      FOREGROUND_IMMEDIATE_BUDGET_CHARS
    )
  }

  session.isActiveSplitPane = function (): boolean {
    if (!session.deps.isActiveRef.current) {
      return false
    }
    const activePane = session.manager.getActivePane?.() ?? null
    return activePane ? activePane.id === session.pane.id : true
  }

  session.isLatencySensitiveForegroundOutput = function (data: string): boolean {
    if (!session.isActiveSplitPane()) {
      // Why: many visible split panes each emit tiny TUI frames; a shared budget keeps them live without letting aggregate xterm work starve typing in the active pane.
      if (data.includes('\x1b[')) {
        return false
      }
      return consumeInactiveForegroundImmediateBudget(data.length)
    }
    if (data.length <= FOREGROUND_THROUGHPUT_IMMEDIATE_CHARS) {
      return session.consumeForegroundImmediateBudget(data.length)
    }
    const recentInput =
      performance.now() - session.lastInteractiveRedrawInputAt <=
      FOREGROUND_INTERACTIVE_REDRAW_WINDOW_MS + terminalInputEchoAllowanceMs(session.inputEchoDelay)
    if (
      recentInput &&
      data.length <= FOREGROUND_INTERACTIVE_REDRAW_CHARS &&
      data.includes('\x1b[')
    ) {
      return session.consumeForegroundImmediateBudget(data.length)
    }
    return false
  }

  session.containsNonAsciiOutput = function (data: string): boolean {
    for (let index = 0; index < data.length; index++) {
      if (data.charCodeAt(index) > 0x7f) {
        return true
      }
    }
    return false
  }

  function containsWindowsRewriteControl(data: string): boolean {
    return data.includes('\r') || terminalRewriteOutputPrefersRenderRefresh(data)
  }

  session.foregroundRewriteOutputPrefersRenderRefresh = function (data: string): boolean {
    const decision = terminalRewriteOutputRenderRefreshDecision(data, {
      previousChunkEndsWithCarriageReturn: session.foregroundRewriteChunkEndedWithCarriageReturn,
      previousRewriteCsiScanTail: session.foregroundRewriteCsiScanTail
    })
    session.foregroundRewriteChunkEndedWithCarriageReturn = decision.nextChunkEndsWithCarriageReturn
    session.foregroundRewriteCsiScanTail = decision.nextRewriteCsiScanTail
    return decision.prefersRenderRefresh
  }

  session.shouldForceForegroundRenderRefresh = function (data: string): {
    refresh: boolean
    inPlaceRewrite: boolean
  } {
    const rewriteOutputPrefersRenderRefresh =
      session.foregroundRewriteOutputPrefersRenderRefresh(data)
    const recentInput =
      performance.now() - session.lastInteractiveRedrawInputAt <=
      FOREGROUND_INTERACTIVE_REDRAW_WINDOW_MS + terminalInputEchoAllowanceMs(session.inputEchoDelay)
    if (session.foregroundRendererRiskOutputPrefersRenderRefresh(data)) {
      return {
        refresh: true,
        inPlaceRewrite: rewriteOutputPrefersRenderRefresh
      }
    }
    if (rewriteOutputPrefersRenderRefresh) {
      // Why: xterm's buffer is right but in-place redraw cells stay stale in the renderer until a repaint (resize fixes it).
      return { refresh: true, inPlaceRewrite: true }
    }
    if (
      windowsEastAsianOutputPrefersRenderRefresh(data, {
        isWindowsClient: session.shouldApplyWindowsRendererUnicodeRefresh,
        isNativeWindowsConpty: session.shouldApplyNativeWindowsRewriteRefresh,
        hadRecentInput: recentInput,
        maxInteractiveRedrawChars: FOREGROUND_INTERACTIVE_REDRAW_CHARS
      })
    ) {
      // Why: CJK/Korean from Microsoft Pinyin commits and native ConPTY output can leave stale wide-glyph cells in the Windows DOM renderer.
      return { refresh: true, inPlaceRewrite: false }
    }
    return {
      refresh:
        session.shouldApplyNativeWindowsRewriteRefresh &&
        session.containsNonAsciiOutput(data) &&
        containsWindowsRewriteControl(data),
      inPlaceRewrite: false
    }
  }
}
