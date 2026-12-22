import { isRemoteRuntimePtyId } from '../../../../../shared/remote-runtime-pty-id'
import { streamDeliveryOf } from '../terminal-stream-position'
import { takeCurrentTerminalDeliveryCredit } from '@/lib/pane-manager/terminal-delivery-credit'
import { writeTerminalOutput } from '@/lib/pane-manager/pane-terminal-output-scheduler'
import { RESET_TERMINAL_CURSOR_STYLE } from '../../../../../shared/terminal-mode-reset-profiles'
import { shouldWritePtyOutputForeground } from './foreground-output-scan'
import { containsHiddenStartupRendererQuery } from './hidden-startup-renderer-query'
import { retainsHiddenGraphics } from './hidden-graphics-delivery'
import {
  collectDiscardedBacklogQueries,
  salvageDiscardedDeliveryQueries
} from './hidden-startup-renderer-query-write'
import { noteTerminalOutputAfterInput } from './terminal-input-echo-delay'

import type { ConnectPanePtySession } from './connect-pane-pty-session'

/** The xterm write path for PTY output, including the queued agent-idle mode reset. */
export function bindWritePtyOutputToXterm(session: ConnectPanePtySession): void {
  session.writePtyOutputToXterm = function (
    data: string,
    foreground: boolean,
    opts?: { hiddenStartupRendererQuery?: boolean; liveStartupBatch?: boolean }
  ): void {
    const ptyId = session.transport.getPtyId()
    const generation = session.transportStreamGeneration
    // Why: every application byte funnels through here, so it's the one place the kitty keyboard mirror observes the pane's protocol negotiation.
    session.kittyKeyboardModes.scan(data)
    // Why before classification: this chunk may be the echo that calibrates its own window.
    if (data.length > 0) {
      noteTerminalOutputAfterInput(session.inputEchoDelay, performance.now())
    }
    if (foreground) {
      session.resetHiddenOutputRestoreIfPtyChanged()
    }
    const parseHiddenStartupOutput =
      !foreground &&
      !retainsHiddenGraphics(session.transport, ptyId) &&
      session.canUseHiddenOutputSnapshot(ptyId) &&
      session.shouldSnapshotHiddenCodexOutput &&
      (opts?.hiddenStartupRendererQuery === true || containsHiddenStartupRendererQuery(data))
    const foregroundOutput = foreground || parseHiddenStartupOutput
    if (foreground) {
      session.scheduleForegroundGridDriftCheck()
    }
    const foregroundRenderRefreshNeeded =
      foregroundOutput && session.shouldForceForegroundRenderRefresh(data)
    const startupWrite =
      opts?.liveStartupBatch && data.length > 0 ? session.startupTiming?.firstWrite() : undefined
    const onParsed = startupWrite?.onParsed
    writeTerminalOutput(session.pane.terminal, data, {
      foreground: foregroundOutput,
      beforeWrite: startupWrite
        ? (chunk) => {
            session.beforeTerminalOutputWrite?.(chunk)
            startupWrite.beforeWrite()
          }
        : session.beforeTerminalOutputWrite,
      ...(onParsed ? { onParsed } : {}),
      // Why: every scheduler write claims one child so a split delivery is credited only after all children parse or discard.
      ackCredit: takeCurrentTerminalDeliveryCredit() ?? undefined,
      onBacklogReplaced: (chunks, startIndex, firstDrop) => {
        if (
          session.disposed ||
          ptyId !== session.transport.getPtyId() ||
          generation !== session.transportStreamGeneration
        ) {
          return
        }
        session.streamPosition.invalidate({ grounded: true })
        if (!firstDrop) {
          return
        }
        if (session.markHiddenOutputRestoreAfterGap(ptyId, generation)) {
          session.salvageRendererQueriesFromDiscardedRestoreData(
            collectDiscardedBacklogQueries(chunks, startIndex)
          )
        } else {
          for (let index = startIndex; index < chunks.length; index++) {
            session.respondToDiscardedPixelSizeQueries(chunks[index].data)
          }
        }
      },
      latencySensitive:
        !foreground || parseHiddenStartupOutput
          ? true
          : session.isLatencySensitiveForegroundOutput(data),
      forceForegroundRefresh: foregroundRenderRefreshNeeded,
      // Why: xterm already queued a WebGL frame parsing this chunk; merge the repair into it instead of rendering the grid twice.
      shouldRefreshForegroundSynchronously: session.shouldRefreshForegroundSynchronously
    })
  }

  session.admitStreamBytes = (data, delivered, options) => {
    const ptyId = session.transport.getPtyId()
    if (!ptyId) {
      return data
    }
    // remote-runtime seq counts frames, not chars, so it cannot locate a delivery in the stream
    const delivery = streamDeliveryOf(data, delivered, {
      seqCountsChars: !isRemoteRuntimePtyId(ptyId)
    })
    const admitted = session.streamPosition.admit(ptyId, data, delivery)
    if (admitted !== null) {
      session.skippedQueryCarry = null
      return admitted
    }
    // skipped bytes are lost until a snapshot repaints them; drains own that for their restore, live skips
    // ask for one, deferring to the post-flood repaint during a flood (a restore per skip is the fetch loop)
    if (options?.repairsOwnSkips !== true) {
      if (session.isForegroundRestoreBackpressureContext()) {
        session.noteHiddenOutputRestoreFloodBackpressure()
      } else if (
        !session.hiddenOutputRestoreNeeded &&
        session.hiddenOutputRestoreInFlight === null
      ) {
        session.markHiddenOutputRestoreAfterGap(ptyId)
      }
    }
    // a skipped delivery still answers its queries, including one split from the previous skip
    salvageDiscardedDeliveryQueries(session, ptyId, data, delivery.startSeq, delivery.endSeq)
    return null
  }

  // recovery bytes (the drop sentinel's salvaged queries and mode releases) are not stream bytes:
  // they write as-is and leave xterm's parser somewhere the stream never was
  session.admitRecoveryBytes = (data) => {
    if (data) {
      session.streamPosition.invalidate()
    }
    return data
  }

  session.queueAgentIdleTerminalModeReset = (): void => {
    if (session.disposed) {
      return
    }
    session.writePtyOutputToXterm(
      RESET_TERMINAL_CURSOR_STYLE,
      shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)
    )
  }
}
