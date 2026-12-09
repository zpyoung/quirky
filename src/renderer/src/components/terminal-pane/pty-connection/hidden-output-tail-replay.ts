import type { PtyHiddenOutputTail } from '../../../../../shared/pty-model-restore-marker'
import { recordTerminalOutput } from '@/lib/pane-manager/pane-scroll'
import { hasInFlightTerminalOutputAckCredits } from '@/lib/pane-manager/pane-terminal-output-ack-credit'
import { queuedByTerminal } from '@/lib/pane-manager/pane-terminal-output-queue-registry'
import { presentPaneViewport } from '@/lib/pane-manager/pane-viewport-present'
import { isTerminalWritePipelineCertifiedDead } from '@/lib/pane-manager/terminal-write-pipeline-health'
import { isXtermInstanceDisposed } from '@/lib/pane-manager/xterm-instance-disposed'
import { writeXtermParseBarrier } from '../../../../../shared/xterm-parse-barrier'
import { runGuardedWriteCompletionStep } from '@/lib/pane-manager/xterm-write-callback-guard'
import { isPaneReplaying } from '../replay-guard'
import { observeTerminalBracketedPasteModeOutput } from '../terminal-bracketed-paste'
import type { ConnectPanePtySession } from './connect-pane-pty-session'
import { hasHiddenGraphicsOutputGap } from './hidden-graphics-delivery'
import { shouldWritePtyOutputForeground } from './foreground-output-scan'

/** Extends a mounted view in place, or leaves the episode to snapshot recovery. */
export function replayHiddenOutputTail(
  session: ConnectPanePtySession,
  ptyId: string,
  hiddenDropEpisode: number,
  tail: PtyHiddenOutputTail
): boolean {
  const { pane } = session
  const { terminal } = pane
  if (
    typeof tail.data !== 'string' ||
    !Number.isSafeInteger(tail.startSeq) ||
    !Number.isSafeInteger(tail.endSeq) ||
    tail.startSeq < 0 ||
    tail.endSeq - tail.startSeq !== tail.data.length ||
    terminal.cols !== tail.cols ||
    terminal.rows !== tail.rows ||
    !session.streamPosition.continuesExactlyAt(ptyId, tail.startSeq) ||
    !session.isHiddenDeliveryGateManagedPty(ptyId) ||
    !shouldWritePtyOutputForeground(session.deps.isVisibleRef.current) ||
    session.hiddenOutputRestoreNeeded ||
    session.hiddenOutputRestoreInFlight !== null ||
    session.hiddenOutputRestoreScheduled ||
    session.hiddenOutputRestoreRetryDeferred ||
    session.hiddenOutputRestoreUnhideSeq !== null ||
    session.hiddenOutputRestorePendingChunks.length > 0 ||
    session.hiddenOutputRestorePendingOverflow ||
    session.isForegroundRestoreBackpressureContext() ||
    session.hiddenRendererStateDirty ||
    session.hiddenStartupRendererQueryPending ||
    hasHiddenGraphicsOutputGap(session.transport, ptyId) ||
    session.skippedQueryCarry !== null ||
    session.deferredReattachLiveData !== null ||
    session.pendingReplayData !== null ||
    isPaneReplaying(session.deps.replayingPanesRef, pane.id) ||
    isTerminalWritePipelineCertifiedDead(terminal) ||
    isXtermInstanceDisposed(terminal) ||
    // Older live queries must parse outside the replay guard, even if already queued in xterm.
    queuedByTerminal.has(terminal) ||
    hasInFlightTerminalOutputAckCredits(terminal)
  ) {
    return false
  }

  const streamGeneration = session.transportStreamGeneration
  session.transport.resetCrossChunkParserState?.()
  if (tail.data) {
    session.hasReceivedPtyOutput = true
    session.kittyKeyboardModes.scan(tail.data)
    observeTerminalBracketedPasteModeOutput(terminal, tail.data)
    // Main already answered queries in the tail; parsing them must not reply again.
    session.writeReplayData(tail.data)
    if (isTerminalWritePipelineCertifiedDead(terminal)) {
      return false
    }
    recordTerminalOutput(terminal)
    session.streamPosition.anchor(ptyId, tail.endSeq)
    session.recordRendererOrderedSeq({ seq: tail.endSeq })
    if (
      session.restoredSnapshotBaselinePtyId === ptyId &&
      session.restoredSnapshotExpectedStartSeq !== null
    ) {
      // The next live chunk follows the tail, not the previous snapshot's last live byte.
      session.restoredSnapshotExpectedStartSeq = Math.max(
        session.restoredSnapshotExpectedStartSeq,
        tail.endSeq
      )
    }
  }

  try {
    writeXtermParseBarrier(terminal, () => {
      runGuardedWriteCompletionStep('hidden-output-tail-ack', () => {
        if (
          session.disposed ||
          session.transportStreamGeneration !== streamGeneration ||
          session.transport.getPtyId() !== ptyId ||
          session.deps.paneTransportsRef.current.get(pane.id) !== session.transport ||
          isTerminalWritePipelineCertifiedDead(terminal) ||
          isXtermInstanceDisposed(terminal)
        ) {
          return
        }
        if (session.deps.isVisibleRef.current && pane.container) {
          presentPaneViewport(pane)
        }
        session.ackHiddenOutputRestoreApplied(ptyId, hiddenDropEpisode)
      })
    })
  } catch {
    return false
  }
  return true
}
