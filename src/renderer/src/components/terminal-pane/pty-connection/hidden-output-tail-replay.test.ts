import { Terminal } from '@xterm/headless'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PtyHiddenOutputTail } from '../../../../../shared/pty-model-restore-marker'
import { TerminalKittyKeyboardModeTracker } from '../../../../../shared/terminal-kitty-keyboard-mode-tracker'
import {
  discardTerminalOutput,
  writeTerminalOutput
} from '@/lib/pane-manager/pane-terminal-output-scheduler'
import { writeXtermParseBarrier } from '@/lib/pane-manager/xterm-parse-barrier'
import { writeHeadlessTerminal } from '../pty-connection-test-async'
import { DeferredReattachLiveDataQueue } from '../deferred-reattach-live-data-queue'
import { deliverPulledPtyModelRestoreMarkers } from '../pty-model-restore-channel'
import { isPaneReplaying, replayIntoTerminal } from '../replay-guard'
import {
  installTerminalCapabilityReplyHandlers,
  DEFAULT_DA1_RESPONSE
} from '../terminal-capability-replies'
import { TerminalStreamPosition } from '../terminal-stream-position'
import type { ConnectPanePtySession } from './connect-pane-pty-session'
import { bindForegroundOutputRefresh } from './foreground-output-refresh'
import { bindCaptureTransportOutputCallbacks } from './transport-output-callbacks'

const PTY = 'pty-1'
const EPISODE = 7
const PAINTED = 'prompt$ '
const DA1 = '\x1b[c'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  vi.restoreAllMocks()
})

function tailAt(startSeq = PAINTED.length): PtyHiddenOutputTail {
  const data = `tick${DA1}\x1b[>5u\r\n`
  return { data, startSeq, endSeq: startSeq + data.length, cols: 80, rows: 24 }
}

async function createRevealedPane() {
  const terminal = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
  const pane = { id: 1, terminal }
  const readLine = () => terminal.buffer.active.getLine(0)?.translateToString(true)
  const replayingPanesRef = { current: new Map<number, number>() }
  const startSnapshotRestore = vi.fn()
  const ackRestoreApplied = vi.fn((_ptyId: string, _episode: number) => readLine())
  const recordOrderedSeq = vi.fn()
  const kittyKeyboardModes = new TerminalKittyKeyboardModeTracker()
  const transport = { getPtyId: () => PTY }
  const reply = vi.fn((_data: string) => true)
  const replies = installTerminalCapabilityReplyHandlers({
    terminal: { cols: 80, rows: 24, element: undefined, options: {} },
    parser: terminal.parser,
    sendInput: reply,
    isReplaying: () => isPaneReplaying(replayingPanesRef, pane.id)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture provides the fields read by the restore marker, replay, and generation handlers.
  const session = {
    pane,
    transport,
    transportStreamGeneration: 0,
    deps: {
      isVisibleRef: { current: true },
      replayingPanesRef,
      paneTransportsRef: { current: new Map([[pane.id, transport]]) }
    },
    disposed: false,
    streamPosition: new TerminalStreamPosition(),
    kittyKeyboardModes,
    remoteOutputGatedPtyId: null,
    modelRestoreSubscribedPtyId: null,
    unregisterModelRestoreNeeded: null,
    hiddenOutputRestoreDeferredRetryTimer: null,
    hiddenRendererStateDirty: false,
    hiddenStartupRendererQueryPending: '',
    deferredReattachLiveData: null,
    pendingReplayData: null,
    isHiddenDeliveryGateManagedPty: () => true,
    canUseHiddenOutputSnapshot: () => true,
    isForegroundRestoreBackpressureContext: () => false,
    createProcessExitState: () => ({}),
    markHiddenOutputRestoreNeeded: startSnapshotRestore,
    writeReplayData: (data: string) => replayIntoTerminal(session.pane, replayingPanesRef, data),
    writePtyOutputToXterm: (data: string) => terminal.write(data),
    recordRendererOrderedSeq: recordOrderedSeq,
    ackHiddenOutputRestoreApplied: ackRestoreApplied
  } as unknown as ConnectPanePtySession

  bindCaptureTransportOutputCallbacks(session)
  const rebind = () => session.captureTransportOutputCallbacks(vi.fn(), null)
  rebind()
  bindForegroundOutputRefresh(session)
  session.syncHiddenRendererPtyDelivery()
  cleanups.push(() => {
    session.releaseHiddenRendererPtyDelivery()
    session.startupTiming?.finish('disposed')
    discardTerminalOutput(terminal)
    replies.dispose()
    terminal.dispose()
  })

  const { promise: painted, resolve: ackPrompt } = Promise.withResolvers<void>()
  writeTerminalOutput(terminal, PAINTED, { foreground: true, ackCredit: ackPrompt })
  await painted
  session.streamPosition.anchor(PTY, PAINTED.length)
  session.restoredSnapshotBaselinePtyId = PTY
  session.restoredSnapshotExpectedStartSeq = PAINTED.length

  return {
    session,
    terminal,
    readLine,
    reply,
    rebind,
    kittyKeyboardModes,
    startSnapshotRestore,
    ackRestoreApplied,
    recordOrderedSeq,
    settle: () => {
      const { promise, resolve } = Promise.withResolvers<void>()
      writeXtermParseBarrier(terminal, resolve)
      return promise
    },
    unhide: (hiddenTail: PtyHiddenOutputTail, markerSeq = hiddenTail.endSeq) =>
      deliverPulledPtyModelRestoreMarkers([
        { id: PTY, reason: 'unhide', markerSeq, hiddenDropEpisode: EPISODE, hiddenTail }
      ])
  }
}

describe('hidden output tail replay on reveal', () => {
  it('parses only the missing bytes without replying, then ACKs the episode', async () => {
    const view = await createRevealedPane()
    const write = vi.spyOn(view.terminal, 'write')
    const tail = tailAt()
    view.unhide(tail)
    const ackedBeforeParse = view.ackRestoreApplied.mock.calls.length > 0
    await view.settle()

    expect(ackedBeforeParse).toBe(false)
    expect(view.ackRestoreApplied.mock.calls).toEqual([[PTY, EPISODE]])
    expect(view.ackRestoreApplied).toHaveReturnedWith('prompt$ tick')
    expect(view.startSnapshotRestore).not.toHaveBeenCalled()
    expect(
      write.mock.calls.map(([data]) => data).filter((data) => typeof data === 'string')
    ).toEqual([tail.data])
    expect(view.session.streamPosition.continuesExactlyAt(PTY, tail.endSeq)).toBe(true)
    expect(view.session.restoredSnapshotExpectedStartSeq).toBe(tail.endSeq)
    expect(view.recordOrderedSeq).toHaveBeenCalledWith({ seq: tail.endSeq })
    expect(view.kittyKeyboardModes.flags).toBe(5)
    expect(view.reply).not.toHaveBeenCalled()
    await writeHeadlessTerminal(view.terminal, DA1)
    expect(view.reply.mock.calls).toEqual([[DEFAULT_DA1_RESPONSE]])
  })

  it('does not ACK bytes parsed after the same PTY id rebinds', async () => {
    const view = await createRevealedPane()
    view.unhide(tailAt())
    view.rebind()
    await view.settle()

    expect(view.readLine()).toBe('prompt$ tick')
    expect(view.ackRestoreApplied).not.toHaveBeenCalled()
  })

  it('leaves older live queries outside the replay guard while their xterm writes are pending', async () => {
    const view = await createRevealedPane()
    const tail = tailAt(PAINTED.length + DA1.length)
    view.session.streamPosition.anchor(PTY, tail.startSeq)
    const ackLiveDelivery = vi.fn()
    writeTerminalOutput(view.terminal, DA1, { foreground: true, ackCredit: ackLiveDelivery })
    view.unhide(tail)
    await view.settle()

    expect(view.reply.mock.calls).toEqual([[DEFAULT_DA1_RESPONSE]])
    expect(ackLiveDelivery).toHaveBeenCalledTimes(1)
    expect(view.startSnapshotRestore).toHaveBeenCalledTimes(1)
    expect(view.ackRestoreApplied).not.toHaveBeenCalled()
  })

  it('uses a snapshot if the tail does not cover the marker sequence', async () => {
    const view = await createRevealedPane()
    const tail = tailAt()
    view.unhide(tail, tail.endSeq + 1)
    await view.settle()

    expect(view.startSnapshotRestore).toHaveBeenCalledTimes(1)
    expect(view.ackRestoreApplied).not.toHaveBeenCalled()
    expect(view.readLine()).toBe(PAINTED.trimEnd())
  })

  type View = Awaited<ReturnType<typeof createRevealedPane>>
  it.each([
    ['there is a sequence gap', () => tailAt(PAINTED.length + 1)],
    ['the grid changed', () => ({ ...tailAt(), cols: 100 })],
    [
      'hidden stragglers made the view dirty',
      (view) => {
        view.session.hiddenRendererStateDirty = true
        return tailAt()
      }
    ],
    [
      'a reattach is deferring live data',
      (view) => {
        view.session.deferredReattachLiveData = new DeferredReattachLiveDataQueue()
        return tailAt()
      }
    ],
    [
      'a rebind invalidated the old stream position',
      (view) => {
        view.rebind()
        return tailAt()
      }
    ],
    [
      'earlier bytes are still queued',
      (view) => {
        writeTerminalOutput(view.terminal, 'pending', { foreground: false })
        return tailAt()
      }
    ]
  ] satisfies [string, (view: View) => PtyHiddenOutputTail][])(
    'uses a snapshot when %s',
    async (_reason, arrange) => {
      const view = await createRevealedPane()
      view.unhide(arrange(view))
      discardTerminalOutput(view.terminal)
      await view.settle()

      expect(view.startSnapshotRestore).toHaveBeenCalledTimes(1)
      expect(view.ackRestoreApplied).not.toHaveBeenCalled()
      expect(view.readLine()).toBe(PAINTED.trimEnd())
      expect(view.reply).not.toHaveBeenCalled()
    }
  )
})
