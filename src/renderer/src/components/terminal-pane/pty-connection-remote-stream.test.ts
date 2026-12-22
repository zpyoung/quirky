/**
 * STA-4593 incident: typing into a visible remote Codex pane produced no
 * visible output until the user switched workspaces away and back. The host
 * DROPS output while a stream is paused yet keeps accepting input, and every
 * hide→show cycle heals the pane with an unconditional snapshot repaint —
 * which is why the switch "fixed" it and why nothing ever logged an error.
 *
 * Invariant under test: a VISIBLE pane must never be left with a paused output
 * intent. The pause bit must be re-derived from live visibility whenever the
 * chance to sync it was missed.
 *
 * Causal boundary: syncHiddenRendererPtyDelivery issues setOutputPaused only
 * when canUseHiddenOutputSnapshot(ptyId) — which requires
 * transport.getPtyId() === ptyId. During a stream rebind getPtyId() is
 * transiently null, so a reveal that lands in that window is a silent no-op:
 * desiredOutputPaused stays true, the transport replays it verbatim onto the
 * recovered stream, the host drops all output, and the stall watchdog never
 * arms on a paused stream. Nothing re-derives the bit on onConnect or
 * onStreamRecovered.
 *
 * Fake visibility flips drive the real connectPanePty binding.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  connectSuitePane,
  installPaneConnectionSuite,
  queueCapturingTransport
} from './pty-connection-pane-suite-fixture'
import { flushAsyncTicks, renderHeadlessBuffer } from './pty-connection-test-async'
import { createPane, terminalWriteText } from './pty-connection-test-pane-fixtures'
import { buildActiveRuntimeEnvironmentState } from './pty-connection-test-store-fixtures'

const REMOTE_PTY_ID = 'remote:env-1@@terminal-1'

const suite = installPaneConnectionSuite()

const HOST_COLS = 143
const HOST_ROWS = 12
const PANE_COLS = 120
const PANE_ROWS = 40

// A serialized TUI frame the way @xterm/addon-serialize emits one: newline-fed
// rows plus a trailing absolute CUP. Both are grid-relative.
const HOST_FRAME = `\x1b[?1049h\x1b[2J\x1b[H${Array.from(
  { length: HOST_ROWS },
  (_unused, index) => `host row ${index + 1}`
).join('\r\n')}\x1b[${HOST_ROWS};3H`

async function connectRemotePane() {
  suite.state = buildActiveRuntimeEnvironmentState(suite.state, 'env-1')
  const { transport, callbacks } = queueCapturingTransport(suite, REMOTE_PTY_ID, {
    id: REMOTE_PTY_ID,
    replay: ''
  })

  const pane = createPane(1)
  pane.terminal.cols = PANE_COLS
  pane.terminal.rows = PANE_ROWS
  const operations: { kind: 'resize' | 'write'; value: string }[] = []
  pane.terminal.write = vi.fn((data: string | Uint8Array, callback?: () => void) => {
    operations.push({ kind: 'write', value: terminalWriteText(data) })
    callback?.()
  })
  pane.terminal.resize = vi.fn((cols: number, rows: number) => {
    operations.push({ kind: 'resize', value: `${cols}x${rows}` })
    pane.terminal.cols = cols
    pane.terminal.rows = rows
  })
  pane.fitAddon.proposeDimensions = vi.fn(() => ({ cols: PANE_COLS, rows: PANE_ROWS }))
  pane.fitAddon.fit = vi.fn(() => {
    pane.terminal.resize(PANE_COLS, PANE_ROWS)
  })

  const binding = await connectSuitePane(suite, {}, pane)
  await flushAsyncTicks(6)
  transport.resize.mockClear()

  return {
    operations,
    pane,
    transport,
    replay: (data: string, meta?: { snapshotCols: number; snapshotRows: number }) =>
      callbacks().onReplayData?.(data, meta),
    dispose: () => binding.dispose()
  }
}

describe('pushed remote snapshot replay grid', () => {
  it('replays at the host grid and then pushes the pane grid back to the PTY', async () => {
    const session = await connectRemotePane()

    session.replay(HOST_FRAME, { snapshotCols: HOST_COLS, snapshotRows: HOST_ROWS })
    await flushAsyncTicks(20)

    const frameWriteIndex = session.operations.findIndex(
      (operation) => operation.kind === 'write' && operation.value === HOST_FRAME
    )
    const sourceResizeIndex = session.operations.findIndex(
      (operation) => operation.kind === 'resize' && operation.value === `${HOST_COLS}x${HOST_ROWS}`
    )
    expect(sourceResizeIndex).toBeGreaterThanOrEqual(0)
    expect(frameWriteIndex).toBeGreaterThan(sourceResizeIndex)
    // Why the PTY push matters: the pane must not be left driving the host at
    // the replay geometry once the destination fit has run.
    expect(session.transport.resize).toHaveBeenCalledWith(PANE_COLS, PANE_ROWS)
    expect(session.transport.resize).not.toHaveBeenCalledWith(HOST_COLS, HOST_ROWS)
    session.dispose()
  })

  it('keeps the pane grid when the host published no snapshot dimensions', async () => {
    const session = await connectRemotePane()

    session.replay(HOST_FRAME)
    await flushAsyncTicks(20)

    expect(session.pane.terminal.resize).not.toHaveBeenCalledWith(HOST_COLS, HOST_ROWS)
    session.dispose()
  })

  it('only reproduces the host frame when it is parsed at the host grid', async () => {
    const atHostGrid = await renderHeadlessBuffer([HOST_FRAME], HOST_COLS, HOST_ROWS)
    const atPaneGrid = await renderHeadlessBuffer([HOST_FRAME], PANE_COLS, HOST_ROWS - 4)

    // Why this is the user-visible failure: the alternate screen has no
    // scrollback, so rows scrolled off by a shorter grid are gone for good and
    // an idle TUI never repaints them.
    expect(atHostGrid.filter((line) => line.startsWith('host row'))).toHaveLength(HOST_ROWS)
    expect(atPaneGrid.filter((line) => line.startsWith('host row')).length).toBeLessThan(HOST_ROWS)
    expect(atPaneGrid).not.toContain('host row 1')
  })
})

async function connectVisibleRemotePane() {
  const { transport, callbacks } = queueCapturingTransport(suite, REMOTE_PTY_ID)
  const setOutputPaused = vi.fn((_paused: boolean) => true)
  transport.setOutputPaused = setOutputPaused
  transport.serializeBuffer = vi.fn()
  const isVisibleRef = { current: true }
  const binding = await connectSuitePane(suite, { isVisibleRef })
  await flushAsyncTicks(6)
  expect(transport.connect).toHaveBeenCalled()
  const pauseCalls = (): boolean[] => setOutputPaused.mock.calls.map(([paused]) => paused)
  /** Flips pane visibility and lets the binding sync it to the transport. */
  const setVisible = (visible: boolean): void => {
    isVisibleRef.current = visible
    binding.syncProcessTracking()
  }
  return { transport, binding, callbacks, pauseCalls, setVisible }
}

describe('remote pane output pause vs visibility', () => {
  it('control: a hide/show cycle with a stable stream ends unpaused', async () => {
    const { binding, pauseCalls, setVisible } = await connectVisibleRemotePane()

    setVisible(false)
    expect(pauseCalls().at(-1)).toBe(true)
    setVisible(true)

    expect(pauseCalls().at(-1)).toBe(false)
    binding.dispose()
  })

  it('red: a reveal that lands mid-rebind must still end with the visible pane unpaused', async () => {
    const { transport, binding, callbacks, pauseCalls, setVisible } =
      await connectVisibleRemotePane()

    // Hide the pane: the transport is asked to pause host output.
    setVisible(false)
    expect(pauseCalls().at(-1)).toBe(true)

    // The stream drops and a resubscribe is in flight: the transport has no
    // bound PTY id during the rebind window.
    transport.getPtyId.mockImplementation(() => null)

    // The user switches back while the rebind is in flight. The sync cannot
    // reach the host right now — the defect is that nothing ever retries it.
    setVisible(true)

    // The rebind completes: the transport re-derives the same pane and reports
    // the recovered stream. Production replays desiredOutputPaused onto the new
    // stream verbatim, so unless this moment re-derives pause-from-visibility,
    // the host keeps dropping every byte for a pane the user is looking at —
    // while its input keeps being accepted, and the paused stream never arms
    // the stall watchdog.
    transport.getPtyId.mockImplementation(() => REMOTE_PTY_ID)
    callbacks().onStreamRecovered?.()
    callbacks().onConnect?.()
    await flushAsyncTicks(6)

    expect(
      pauseCalls().at(-1),
      `a visible pane was left output-paused after a mid-rebind reveal (setOutputPaused calls: ${JSON.stringify(pauseCalls())})`
    ).toBe(false)
    binding.dispose()
  })

  it('red: a content-bearing recovery fires only onConnect, which must re-derive the pause bit alone', async () => {
    const { transport, binding, callbacks, pauseCalls, setVisible } =
      await connectVisibleRemotePane()

    setVisible(false)
    expect(pauseCalls().at(-1)).toBe(true)

    transport.getPtyId.mockImplementation(() => null)
    setVisible(true)

    // When the recovery subscribe's push snapshot carried content — the common
    // case — the transport fires ONLY onConnect (onStreamRecovered is gated on
    // an empty snapshot). onConnect must therefore re-derive the bit by itself.
    transport.getPtyId.mockImplementation(() => REMOTE_PTY_ID)
    callbacks().onConnect?.()
    await flushAsyncTicks(6)

    expect(
      pauseCalls().at(-1),
      `onConnect alone did not unpause a visible pane (setOutputPaused calls: ${JSON.stringify(pauseCalls())})`
    ).toBe(false)
    binding.dispose()
  })
})
