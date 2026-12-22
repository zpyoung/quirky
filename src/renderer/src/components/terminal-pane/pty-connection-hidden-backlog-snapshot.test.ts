import { describe, expect, it, vi } from 'vitest'
import {
  ABORT_TRUNCATED_CONTROL_STRING,
  buildSnapshotReplayPrologue,
  RESET_AFTER_BYTE_GAP
} from '../../../../shared/terminal-mode-reset-profiles'
import {
  createDeferred,
  flushAsyncTicks,
  renderHeadlessTerminalState
} from './pty-connection-test-async'
import { NORMAL_BUFFER_PROLOGUE } from './pty-connection-test-constants'
import { createRect } from './pty-connection-test-dom'
import {
  captureCallbackTerminalWrites,
  createPane,
  terminalWriteText,
  type MockTransport
} from './pty-connection-test-pane-fixtures'
import {
  announceMainDrop,
  connectDrive,
  HIDDEN_FLOOD,
  installHiddenRestoreSuite,
  PTY_ID,
  enableMainHiddenGate,
  type PaneDrive,
  type PaneDriveOptions
} from './pty-connection-test-hidden-restore-flood'
import { CURSOR_SHOW_SEQUENCE } from './pty-connection/foreground-output-scan'

const { presentPaneViewport } = vi.hoisted(() => ({ presentPaneViewport: vi.fn() }))

vi.mock('@/lib/pane-manager/pane-webgl-renderer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  presentPaneViewport
}))

const REMOTE_PTY_ID = 'remote:env-1@@terminal-1'

const suite = installHiddenRestoreSuite()

function connectHidden(options: PaneDriveOptions = {}): Promise<PaneDrive> {
  return connectDrive({
    ...options,
    deps: { isVisibleRef: { current: false }, ...options.deps }
  })
}

function connectHiddenRemote(configure: (transport: MockTransport) => void): Promise<PaneDrive> {
  return connectHidden({ ptyId: REMOTE_PTY_ID, configure })
}

/** Reveals with `live` arriving behind whatever the pane missed while hidden. */
function revealWithLive(drive: PaneDrive, live: string): void {
  drive.setVisible(true)
  drive.deliver(live, HIDDEN_FLOOD.length + live.length)
}

/** Overflowing the 2MB background queue is what latches the model restore. */
function floodThenReveal(drive: PaneDrive, live: string): void {
  drive.deliver(HIDDEN_FLOOD, HIDDEN_FLOOD.length)
  revealWithLive(drive, live)
}

type ModelSnapshot = {
  data: string
  cols?: number
  rows?: number
  seq?: number
  pendingDeliveryStartSeq?: number
  source?: 'renderer'
  alternateScreen?: boolean
  scrollbackAnsi?: string
  frameRestoreAnsi?: string
}

function mainSnapshot(snapshot: ModelSnapshot) {
  const fetch = vi.mocked(window.api.pty.getMainBufferSnapshot)
  fetch.mockResolvedValue({ cols: 100, rows: 30, ...snapshot })
  return fetch
}

describe('hidden backlog restore from a serialized snapshot', () => {
  it('restores overflowed hidden remote runtime output from its serialized snapshot', async () => {
    const live = 'visible remote output\r\n'
    const serializeBuffer = vi.fn().mockResolvedValue({
      data: 'remote snapshot with hidden remote output\r\n',
      cols: 120,
      rows: 40,
      seq: HIDDEN_FLOOD.length + live.length,
      source: 'headless'
    })
    const drive = await connectHiddenRemote((transport) => {
      transport.serializeBuffer = serializeBuffer
    })
    const { write } = drive.pane.terminal

    drive.deliver(HIDDEN_FLOOD, HIDDEN_FLOOD.length)
    expect(write).not.toHaveBeenCalledWith(HIDDEN_FLOOD, expect.any(Function))
    revealWithLive(drive, live)
    await flushAsyncTicks(20)

    expect(window.api.pty.getMainBufferSnapshot).not.toHaveBeenCalled()
    expect(serializeBuffer).toHaveBeenCalledWith({ scrollbackRows: 5000, repaintsPane: true })
    expect(write).not.toHaveBeenCalledWith(HIDDEN_FLOOD)
    expect(write).toHaveBeenCalledWith(
      expect.stringContaining('remote snapshot with hidden remote output'),
      expect.any(Function)
    )
    expect(presentPaneViewport).toHaveBeenCalledWith(drive.pane)
    drive.disposable.dispose()
  })

  it('preserves the painted normal buffer when a successful hidden restore has no image', async () => {
    const live = 'visible remote output\r\n'
    const serializeBufferOutcome = vi.fn().mockResolvedValue({
      availability: { kind: 'snapshot' },
      snapshot: {
        data: '',
        scrollbackAnsi: '',
        cols: 120,
        rows: 40,
        seq: HIDDEN_FLOOD.length + live.length,
        source: 'headless'
      }
    })
    const drive = await connectHiddenRemote((transport) => {
      transport.serializeBuffer = vi.fn()
      transport.serializeBufferOutcome = serializeBufferOutcome
    })
    const writeStart = drive.writtenChunks().length

    floodThenReveal(drive, live)
    await flushAsyncTicks(20)

    const restoreWrites = drive.writtenChunks().slice(writeStart)
    const paintedFrame = Array.from({ length: 8 }, (_, index) => `painted-frame-${index + 1}`).join(
      '\r\n'
    )
    const actual = await renderHeadlessTerminalState([paintedFrame, ...restoreWrites], 120, 4)
    const expected = await renderHeadlessTerminalState(
      [paintedFrame, ...restoreWrites.filter((data) => data === live)],
      120,
      4
    )
    expect(actual).toEqual(expected)
    // The imageless snapshot skips the repaint, but the gap still happened — so
    // the pen is grounded anyway, with the live-path constant since nothing
    // repaints over whatever is still running here.
    expect(restoreWrites).toContain(RESET_AFTER_BYTE_GAP)
    expect(serializeBufferOutcome).toHaveBeenCalledTimes(1)
    expect(drive.transport.serializeBuffer).not.toHaveBeenCalled()
    drive.disposable.dispose()
  })

  it.each([
    {
      name: 'defers inactive split-pane plain hidden output restore until the pane returns',
      hidesAgain: false
    },
    {
      name: 'drops a deferred inactive hidden restore when the pane is hidden again',
      hidesAgain: true
    }
  ])('$name', async ({ hidesAgain }) => {
    const { resetHiddenOutputRestoreSchedulerForTests } =
      await import('./hidden-output-restore-scheduler')
    const fetch = mainSnapshot({ data: 'inactive snapshot\r\n', seq: 64 })
    let drive: PaneDrive | null = null
    try {
      drive = await connectHidden({ paneCount: 2, activePaneId: 2 })
      floodThenReveal(drive, 'visible inactive output\r\n')
      if (hidesAgain) {
        drive.setVisible(false)
      } else {
        await flushAsyncTicks(4)
        expect(fetch).not.toHaveBeenCalled()
      }
      // Inactive split restore is frame-spaced, so wait past one scheduler tick without fake timers.
      await new Promise((resolve) => setTimeout(resolve, 30))
      await flushAsyncTicks(20)

      const { write } = drive.pane.terminal
      if (hidesAgain) {
        expect(fetch).not.toHaveBeenCalled()
        expect(write).not.toHaveBeenCalledWith(
          `${CURSOR_SHOW_SEQUENCE}inactive snapshot\r\n`,
          expect.any(Function)
        )
      } else {
        expect(fetch).toHaveBeenCalledWith(PTY_ID, { scrollbackRows: 5000 })
        expect(write).not.toHaveBeenCalledWith(HIDDEN_FLOOD)
        expect(write).toHaveBeenCalledWith(
          expect.stringContaining('inactive snapshot'),
          expect.any(Function)
        )
      }
    } finally {
      drive?.disposable.dispose()
      resetHiddenOutputRestoreSchedulerForTests()
    }
  })

  it('retries null remote snapshots for overflowed hidden runtime output', async () => {
    const serializeBuffer = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({
      data: 'remote recovered snapshot\r\n',
      cols: 120,
      rows: 40,
      seq: 80,
      source: 'headless'
    })
    const drive = await connectHiddenRemote((transport) => {
      transport.serializeBuffer = serializeBuffer
    })
    const { write } = drive.pane.terminal

    floodThenReveal(drive, 'first visible output\r\n')
    await flushAsyncTicks(20)

    expect(serializeBuffer).toHaveBeenCalledTimes(1)
    expect(write).not.toHaveBeenCalledWith(
      expect.stringContaining('Quirky skipped hidden terminal output'),
      expect.any(Function)
    )
    expect(write).not.toHaveBeenCalledWith(
      `${CURSOR_SHOW_SEQUENCE}remote recovered snapshot\r\n`,
      expect.any(Function)
    )

    await new Promise((resolve) => setTimeout(resolve, 80))
    await flushAsyncTicks(20)

    expect(serializeBuffer).toHaveBeenCalledTimes(2)
    expect(write).toHaveBeenCalledWith(
      expect.stringContaining('remote recovered snapshot'),
      expect.any(Function)
    )
    drive.disposable.dispose()
  })

  // The conditional buffer switch is the riskiest logic in the replay prologue, and the pane mock
  // is on the normal buffer everywhere else, so a stubbed `() => false` would pass otherwise.
  it('emits the alt-screen unstick when the pane is on alt and the model is not', async () => {
    const live = 'visible-after\r\n'
    mainSnapshot({ data: 'snapshot-state\r\n', seq: HIDDEN_FLOOD.length + live.length })
    const pane = createPane(1)
    // The gap ate the TUI's own `?1049l`, so the renderer is still on alt.
    pane.terminal.buffer.active.type = 'alternate'
    const drive = await connectHidden({ pane })

    floodThenReveal(drive, live)
    await flushAsyncTicks(20)

    const prologue = drive
      .writtenChunks()
      .find((data) => data.startsWith(ABORT_TRUNCATED_CONTROL_STRING))
    expect(prologue).toBeDefined()
    expect(prologue).toContain('\x1b[?1049l')
    expect(prologue).not.toBe(NORMAL_BUFFER_PROLOGUE)
    drive.disposable.dispose()
  })

  // Switch-off hidden fallback chain: the 2MB lossy cap drops the backlog, latches restore, and
  // reveal repaints from the model snapshot.
  it('restores hidden backlog overflow from the main terminal snapshot on foreground output', async () => {
    const live = 'visible-after\r\n'
    const fetch = mainSnapshot({
      data: 'snapshot-state\r\n',
      seq: HIDDEN_FLOOD.length + live.length
    })
    const drive = await connectHidden()
    const { write } = drive.pane.terminal

    drive.deliver(HIDDEN_FLOOD, HIDDEN_FLOOD.length)
    expect(write).not.toHaveBeenCalled()
    revealWithLive(drive, live)
    await flushAsyncTicks(20)

    expect(fetch).toHaveBeenCalledWith(PTY_ID, { scrollbackRows: 5000 })
    expect(drive.pane.terminal.resize).toHaveBeenCalledWith(100, 30)
    expect(write).toHaveBeenCalledWith(NORMAL_BUFFER_PROLOGUE, expect.any(Function))
    expect(write).toHaveBeenCalledWith(
      `${CURSOR_SHOW_SEQUENCE}snapshot-state\r\n`,
      expect.any(Function)
    )
    expect(write).not.toHaveBeenCalledWith(live, expect.any(Function))
    drive.disposable.dispose()
  })

  it('rebuilds normal and alternate buffers from an authoritative alternate snapshot', async () => {
    const live = 'visible-after-altscreen\r\n'
    const altFrame = 'altscreen-snapshot\r\n'
    const altReplay = `${CURSOR_SHOW_SEQUENCE}${altFrame}`
    const altPrologue = buildSnapshotReplayPrologue({
      targetAlternateScreen: true,
      paneOnAlternateScreen: false
    })
    const fetch = mainSnapshot({
      data: altFrame,
      seq: HIDDEN_FLOOD.length + live.length,
      alternateScreen: true,
      scrollbackAnsi: 'preserved-shell-history\r\n'
    })
    const drive = await connectHidden()
    const { write } = drive.pane.terminal

    drive.deliver(HIDDEN_FLOOD, HIDDEN_FLOOD.length)
    expect(write).not.toHaveBeenCalled()
    revealWithLive(drive, live)
    await flushAsyncTicks(20)

    expect(fetch).toHaveBeenCalledWith(PTY_ID, { scrollbackRows: 5000 })
    for (const expected of [
      NORMAL_BUFFER_PROLOGUE,
      'preserved-shell-history\r\n',
      altPrologue,
      altReplay
    ]) {
      expect(write).toHaveBeenCalledWith(expected, expect.any(Function))
    }
    const writes = write.mock.calls.map((call) => call[0])
    expect(writes.indexOf('preserved-shell-history\r\n')).toBeLessThan(writes.indexOf(altPrologue))
    expect(writes.indexOf(altPrologue)).toBeLessThan(writes.indexOf(altReplay))
    drive.disposable.dispose()
  })

  it('keeps a hidden-output alt frame at the capture grid below the fit floor', async () => {
    mainSnapshot({
      data: 'TOO-WIDE-ALT-FRAME',
      frameRestoreAnsi: '\x1b[?1004h\x1b[?25l',
      cols: 120,
      rows: 40,
      seq: HIDDEN_FLOOD.length + 1,
      alternateScreen: true,
      scrollbackAnsi: 'preserved history'
    })
    const pane = createPane(1)
    pane.terminal.cols = 80
    pane.terminal.rows = 24
    const writes: string[] = []
    pane.terminal.write = vi.fn((data: string | Uint8Array, callback?: () => void) => {
      writes.push(terminalWriteText(data))
      callback?.()
    })
    pane.container.getBoundingClientRect = vi.fn(() => createRect(4, 3))
    const drive = await connectHidden({ pane })
    drive.deliver(HIDDEN_FLOOD, HIDDEN_FLOOD.length)
    await announceMainDrop(HIDDEN_FLOOD.length + 1)
    drive.setVisible(true)
    const { requestTerminalBacklogRecovery } =
      await import('@/lib/pane-manager/pane-terminal-output-scheduler')
    requestTerminalBacklogRecovery(pane.terminal as never)
    await flushAsyncTicks(20)

    expect(writes.join('')).toContain('TOO-WIDE-ALT-FRAME')
    expect(writes.join('')).toContain('preserved history')
    expect(writes.filter((write) => write.includes('TOO-WIDE-ALT-FRAME'))).toHaveLength(1)
    expect(pane.terminal.resize).toHaveBeenCalledWith(120, 40)
    expect(drive.transport.resize).not.toHaveBeenCalled()
    drive.disposable.dispose()
  })

  it('drains foreground output after a renderer-sourced hidden-backlog snapshot without seq', async () => {
    const live = 'visible-after-renderer-fallback\r\n'
    mainSnapshot({ data: 'renderer-snapshot-state\r\n', source: 'renderer' })
    const drive = await connectHidden()

    floodThenReveal(drive, live)
    await flushAsyncTicks(20)

    const { write } = drive.pane.terminal
    expect(write).toHaveBeenCalledWith(
      `${CURSOR_SHOW_SEQUENCE}renderer-snapshot-state\r\n`,
      expect.any(Function)
    )
    expect(write).toHaveBeenCalledWith(live, expect.any(Function))
    drive.disposable.dispose()
  })

  it('slices abandoned pending chunks against a replay that already painted', async () => {
    const snapshot = createDeferred<ModelSnapshot & { cols: number; rows: number; seq: number }>()
    vi.mocked(window.api.pty.getMainBufferSnapshot).mockReturnValue(snapshot.promise)
    const hidden = 'hidden-codex-output\r\n'
    const coveredLive = 'LIVE_DUP_LINE\r\n'
    const coveredSeq = hidden.length + coveredLive.length
    const afterAbandon = 'AFTER_ABANDON\r\n'
    const drive = await connectHidden({ deps: { startup: { command: 'codex' } } })
    const { write } = drive.pane.terminal

    vi.useFakeTimers()
    drive.deliver(hidden, hidden.length)
    drive.setVisible(true)
    drive.deliver(coveredLive, coveredSeq)
    await flushAsyncTicks(4)

    const heldCallbacks: (() => void)[] = []
    write.mockImplementation((_data: string | Uint8Array, callback?: () => void): void => {
      if (callback) {
        heldCallbacks.push(callback)
      }
    })
    snapshot.resolve({
      data: 'SNAP_STATE\r\n',
      cols: 100,
      rows: 30,
      seq: coveredSeq,
      pendingDeliveryStartSeq: 0
    })
    await flushAsyncTicks(6)

    vi.advanceTimersByTime(750)
    await flushAsyncTicks(10)
    expect(drive.written()).not.toContain('LIVE_DUP_LINE')

    write.mockClear()
    drive.deliver(coveredLive, coveredSeq)
    await flushAsyncTicks(4)
    expect(drive.written()).not.toContain('LIVE_DUP_LINE')

    drive.deliver(afterAbandon, coveredSeq + afterAbandon.length)
    await flushAsyncTicks(4)
    expect(drive.written()).toContain('AFTER_ABANDON')

    heldCallbacks.forEach((callback) => callback())
    drive.disposable.dispose()
  })
})

// The restore task used to re-arm itself from its own `.finally`: after dispose the body exits
// immediately, so it re-armed forever and consumed ~4GB in ~12s.
describe('hidden output restore after the pane binding is disposed', () => {
  it('stops re-arming the hidden output restore once the pane binding is disposed', async () => {
    const live = 'visible-after\r\n'
    mainSnapshot({ data: 'snapshot-state\r\n', seq: HIDDEN_FLOOD.length + live.length })
    const pane = createPane(1)
    captureCallbackTerminalWrites(pane)
    // The task's `.finally` reads isVisibleRef.current on every re-arm, so read count is a
    // deterministic measure of how many times the chain cycled.
    let visibilityReads = 0
    let visible = false
    const isVisibleRef = {
      get current() {
        visibilityReads += 1
        return visible
      },
      set current(next: boolean) {
        visible = next
      }
    }
    const drive = await connectHidden({ pane, deps: { isVisibleRef } })

    floodThenReveal(drive, live)
    await flushAsyncTicks(20)

    drive.disposable.dispose()
    const readsAtDispose = visibilityReads
    await flushAsyncTicks(200)

    // A terminated chain settles in a handful of turns; the self-feeding loop grew
    // once per microtask turn and would blow past this by orders of magnitude.
    expect(visibilityReads - readsAtDispose).toBeLessThan(50)
  })
})

/** Mode/attribute rehydration only — the shape a model emulator serializes when
 *  a seed or hydration write never landed and it holds no cell content. */
const BLANK_MODEL_IMAGE = '\x1b[0m\x1b[?25h\x1b[?7h'

describe('restored snapshot baseline shortfall (STA-5179)', () => {
  async function revealPaneWithModelSnapshot(snapshot: ModelSnapshot & { seq: number }) {
    enableMainHiddenGate(suite)
    const drive = await connectDrive()
    const onPtySpawn = suite.transportOptions.at(-1)?.onPtySpawn as
      | ((ptyId: string) => void)
      | undefined
    onPtySpawn?.(PTY_ID)
    const fetch = mainSnapshot(snapshot)
    await announceMainDrop(snapshot.seq, undefined, 'pending-cap')
    await flushAsyncTicks(20)
    expect(fetch).toHaveBeenCalledTimes(1)
    drive.pane.terminal.write.mockClear()
    return drive
  }

  async function deliverAndFlush(drive: PaneDrive, data: string, seq: number): Promise<void> {
    drive.deliver(data, seq)
    await flushAsyncTicks(8)
  }

  it('recovers the backlog a blank snapshot claimed to have painted', async () => {
    // The model over-reports: seq 2_472 with no cell content behind it. Every
    // chunk carrying the missing tail sits at or below that seq, so the old
    // baseline dropped all of it as duplicates with nothing left to re-send.
    const drive = await revealPaneWithModelSnapshot({
      data: BLANK_MODEL_IMAGE,
      seq: 2_472,
      pendingDeliveryStartSeq: 2_400
    })

    await deliverAndFlush(drive, 'TAIL-INSIDE-WINDOW', 2_460)
    expect(drive.written()).toContain('TAIL-INSIDE-WINDOW')

    // Straddling the claimed baseline: the whole chunk is recovered, not sliced.
    await deliverAndFlush(drive, 'TAIL-STRADDLING', 2_475)
    expect(drive.written()).toContain('TAIL-STRADDLING')

    // An idle shell never re-sends: no further restore is needed to heal.
    await deliverAndFlush(drive, 'LIVE-AFTER-BASELINE', 2_494)
    expect(drive.written()).toContain('LIVE-AFTER-BASELINE')
  })

  it('recovers the backlog when only scrollback-less blank content was painted', async () => {
    const drive = await revealPaneWithModelSnapshot({
      data: '\x1b[H\x1b[2J',
      scrollbackAnsi: '   \r\n',
      seq: 900
    })

    await deliverAndFlush(drive, 'BLANK-WITH-WHITESPACE-SCROLLBACK', 880)
    expect(drive.written()).toContain('BLANK-WITH-WHITESPACE-SCROLLBACK')
  })

  it('still suppresses backlog duplicates behind a snapshot that painted content', async () => {
    // Regression guard for the normal path: a snapshot with real cell content
    // keeps its drop-everything baseline, so the ACK backlog stays suppressed.
    const drive = await revealPaneWithModelSnapshot({
      data: 'restored snapshot\r\n',
      seq: 2_472,
      pendingDeliveryStartSeq: 2_400
    })

    await deliverAndFlush(drive, 'COVERED-DUPLICATE', 2_460)
    expect(drive.written()).not.toContain('COVERED-DUPLICATE')

    // Only the post-baseline remainder of a straddling chunk is written.
    await deliverAndFlush(drive, 'ABCDEFGHIJKLMNOPQRSTU', 2_478)
    expect(drive.written()).toContain('PQRSTU')
    expect(drive.written()).not.toContain('ABCDEF')
  })
})
