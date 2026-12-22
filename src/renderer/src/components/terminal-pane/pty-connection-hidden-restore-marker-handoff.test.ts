import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDeferred, flushAsyncTicks } from './pty-connection-test-async'
import {
  connectDrive,
  installHiddenRestoreSuite,
  modelSnapshot,
  observeDisclosure,
  PTY_ID,
  enableMainHiddenGate,
  type MainSnapshot,
  type PaneDrive
} from './pty-connection-test-hidden-restore-flood'

// STA-4869 route R6 — the renderer channel has no latch of its own:
// dispatchPtyModelRestoreNeeded (pty-model-restore-channel.ts) drops a marker
// for which no handler is registered. A pane that releases the last hidden claim
// while retiring unhides after unregistering its handler, so a drop latch
// consumed by unmark would be spent on a marker nobody can receive. The fix
// keeps the latch armed across unhide and retires it where recovery actually
// paints the bytes — the renderer's post-apply ack.
//
// This suite drives the REAL renderer channel from behind the
// setHiddenRendererPty IPC, delivering main's marker one turn later the way
// Electron does. Main's gate is modelled by mainDropLatch below rather than
// imported — src/main is outside the renderer tsconfig project — and its two
// rules are pinned against the real module in
// src/main/ipc/pty-hidden-delivery-gate.test.ts.

const R6_MARKER = 'R6-LOST-c5e2'
const HIDDEN_CHUNK = 'hidden-agent-output\r\n'
const SNAPSHOT = modelSnapshot(R6_MARKER, 4096)

/** Main's droppedSinceHiddenPtys latch (pty-hidden-delivery-gate.ts): the first
 *  gated drop arms it, neither re-marking hidden nor unmarking clears it, and
 *  only the renderer's applied-ack (or teardown) retires it. */
const mainDropLatch = {
  hidden: false,
  dropped: false,
  markHidden(): void {
    this.hidden = true
  },
  /** @returns whether main owes the renderer a restore marker. */
  recordDrop(): boolean {
    if (this.dropped) {
      return false
    }
    this.dropped = true
    return true
  },
  /** @returns droppedWhileHidden — read, not spent. */
  unmarkHidden(): boolean {
    this.hidden = false
    return this.dropped
  },
  /** consumeHiddenRendererPtyDropMemory: the renderer painted the snapshot. */
  consumeDropMemory(): void {
    this.dropped = false
  },
  reset(): void {
    this.hidden = false
    this.dropped = false
  }
}

/** Routes the renderer's hidden-state IPC and its applied-ack into main's gate,
 *  delivering main's marker back one turn later as the IPC round trip does. */
async function wireMainGateToRendererChannel(): Promise<{
  markersDelivered: () => number
}> {
  const { _dispatchPtyModelRestoreNeededForTest } = await import('./pty-model-restore-channel')
  let markersDelivered = 0
  vi.mocked(window.api.pty.setHiddenRendererPty).mockImplementation(
    (id: string, hidden: boolean) => {
      if (hidden) {
        mainDropLatch.markHidden()
        return
      }
      if (!mainDropLatch.unmarkHidden()) {
        return
      }
      markersDelivered += 1
      // Emit-time seq advances with visible output between reveals; the episode does not.
      const markerSeq = 4096 + markersDelivered
      queueMicrotask(() => {
        _dispatchPtyModelRestoreNeededForTest({
          id,
          reason: 'unhide',
          markerSeq,
          hiddenDropEpisode: 1
        })
      })
    }
  )
  vi.mocked(window.api.pty.ackHiddenOutputRestoreApplied).mockImplementation(() => {
    mainDropLatch.consumeDropMemory()
  })
  return { markersDelivered: () => markersDelivered }
}

/** Main ingests the chunk into its model and drops the renderer copy. */
async function dropHiddenBytesInMain(): Promise<void> {
  const { _dispatchPtyModelRestoreNeededForTest } = await import('./pty-model-restore-channel')
  expect(mainDropLatch.hidden).toBe(true)
  if (mainDropLatch.recordDrop()) {
    _dispatchPtyModelRestoreNeededForTest({
      id: PTY_ID,
      reason: 'hidden-drop',
      markerSeq: 2048,
      hiddenDropEpisode: 1
    })
  }
  await flushAsyncTicks(6)
}

function connectPane(visible: boolean): Promise<PaneDrive> {
  return connectDrive({ deps: { isVisibleRef: { current: visible } } })
}

/** A retiring hidden pane whose hidden bytes main has already dropped. */
async function connectDroppedHiddenPane(): Promise<PaneDrive> {
  const drive = await connectPane(false)
  drive.deliver(HIDDEN_CHUNK, HIDDEN_CHUNK.length)
  await dropHiddenBytesInMain()
  return drive
}

async function revealAndSync(drive: PaneDrive, ticks = 20): Promise<void> {
  drive.setVisible(true)
  drive.disposable.syncProcessTracking()
  await flushAsyncTicks(ticks)
}

/** The first snapshot request stays in flight until the case resolves it. */
function holdFirstSnapshot() {
  const served = createDeferred<MainSnapshot | null>()
  const fetch = vi.mocked(window.api.pty.getMainBufferSnapshot)
  let calls = 0
  fetch.mockImplementation(async () => {
    calls += 1
    return calls === 1 ? await served.promise : SNAPSHOT
  })
  return { served, fetch }
}

describe('hidden-output restore marker handoff (STA-4869 R6)', () => {
  installHiddenRestoreSuite(enableMainHiddenGate)

  beforeEach(() => {
    mainDropLatch.reset()
    vi.mocked(window.api.pty.getMainBufferSnapshot).mockResolvedValue(SNAPSHOT)
  })

  afterEach(async () => {
    const { _resetPtyRendererDeliveryClaimsForTest } =
      await import('./pty-renderer-delivery-claims')
    _resetPtyRendererDeliveryClaimsForTest()
  })

  it('[mechanism] the renderer channel drops a marker with no registered handler and never replays it', async () => {
    const { registerPtyModelRestoreNeededHandler, _dispatchPtyModelRestoreNeededForTest } =
      await import('./pty-model-restore-channel')
    const retiringHandler = vi.fn()
    const unregister = registerPtyModelRestoreNeededHandler(PTY_ID, retiringHandler)
    unregister()

    _dispatchPtyModelRestoreNeededForTest({
      id: PTY_ID,
      reason: 'unhide',
      markerSeq: 4096
    })
    expect(retiringHandler).not.toHaveBeenCalled()

    // The replacement view registers a moment later: nothing is held for it.
    const replacementHandler = vi.fn()
    registerPtyModelRestoreNeededHandler(PTY_ID, replacementHandler)
    await flushAsyncTicks(6)
    expect(replacementHandler).not.toHaveBeenCalled()
  })

  it('[control] a revealed pane consumes the unhide marker and repaints from the model', async () => {
    const gate = await wireMainGateToRendererChannel()
    const drive = await connectDroppedHiddenPane()
    await revealAndSync(drive)

    expect(gate.markersDelivered()).toBe(1)
    expect(observeDisclosure(drive, R6_MARKER)).toMatchObject({ markerWrites: 1 })
    drive.disposable.dispose()
  })

  it('[invariant] a hidden pane that retires must not spend the drop latch on a marker nobody receives', async () => {
    const gate = await wireMainGateToRendererChannel()
    const retiring = await connectDroppedHiddenPane()
    expect(vi.mocked(window.api.pty.setHiddenRendererPty)).toHaveBeenCalledWith(PTY_ID, true, true)

    // The pane retires (tab remount / recovery): releasing the last hidden claim
    // unhides the PTY in main, which answers with the one restore marker.
    retiring.disposable.dispose()
    await flushAsyncTicks(20)
    expect(gate.markersDelivered()).toBe(1)

    // The replacement pane binds the same PTY while visible.
    const replacement = await connectPane(true)
    await revealAndSync(replacement)

    // Main still holds the dropped bytes and answers any snapshot request with
    // them, so the replacement pane owes the user either those bytes or a banner.
    const disclosure = {
      ...observeDisclosure(replacement, R6_MARKER),
      modelSnapshotRequests: vi.mocked(window.api.pty.getMainBufferSnapshot).mock.calls.length
    }
    expect(disclosure.markerWrites).toBeLessThanOrEqual(1)
    expect(
      disclosure.disclosedOrRecovered,
      `hidden output was neither reconciled nor disclosed after remount: ${JSON.stringify(disclosure)}`
    ).toBe(true)
    replacement.disposable.dispose()
  })

  it('[fix] the remount re-emits the unhide marker and the applied ack retires the latch', async () => {
    const gate = await wireMainGateToRendererChannel()
    const retiring = await connectDroppedHiddenPane()
    retiring.disposable.dispose()
    await flushAsyncTicks(20)
    expect(gate.markersDelivered()).toBe(1)

    const replacement = await connectPane(true)
    await revealAndSync(replacement)

    // The latch outlived the marker nobody received, so the remount's own unhide
    // re-emits it; the paint that heals the gap is what finally spends it.
    expect(gate.markersDelivered()).toBe(2)
    expect(window.api.pty.ackHiddenOutputRestoreApplied).toHaveBeenCalledWith(PTY_ID, 1)
    expect(observeDisclosure(replacement, R6_MARKER)).toMatchObject({ markerWrites: 1 })
    expect(mainDropLatch.dropped).toBe(false)

    // No marker storm: hide/reveal cycles after consumption ask for nothing.
    const snapshotRequests = vi.mocked(window.api.pty.getMainBufferSnapshot).mock.calls.length
    replacement.setVisible(false)
    replacement.disposable.syncProcessTracking()
    replacement.setVisible(true)
    replacement.disposable.syncProcessTracking()
    await flushAsyncTicks(20)

    expect(gate.markersDelivered()).toBe(2)
    expect(vi.mocked(window.api.pty.getMainBufferSnapshot).mock.calls.length).toBe(snapshotRequests)
    replacement.disposable.dispose()
  })

  it('[fix] acks only the drop episode its snapshot was requested for', async () => {
    const { served, fetch } = holdFirstSnapshot()
    await wireMainGateToRendererChannel()
    const drive = await connectDroppedHiddenPane()
    await revealAndSync(drive, 10)
    expect(fetch).toHaveBeenCalledTimes(1)

    // A newer episode is reported while the first snapshot is still in flight.
    const { _dispatchPtyModelRestoreNeededForTest } = await import('./pty-model-restore-channel')
    _dispatchPtyModelRestoreNeededForTest({
      id: PTY_ID,
      reason: 'hidden-drop',
      markerSeq: 8192,
      hiddenDropEpisode: 2
    })
    served.resolve(SNAPSHOT)
    await flushAsyncTicks(30)

    // The older snapshot may predate episode 2's bytes, so it can only retire episode 1.
    const acks = vi.mocked(window.api.pty.ackHiddenOutputRestoreApplied).mock.calls
    expect(acks[0]).toEqual([PTY_ID, 1])
    expect(acks.slice(1).every(([, episode]) => episode === 2)).toBe(true)
    drive.disposable.dispose()
  })

  it('[fix] a snapshot served into a disposing pane leaves the latch armed for the remount', async () => {
    // Main serializes multi-MB buffers across an IPC round trip; a tab/split
    // switch or renderer reload inside that window disposes the pane that asked.
    const { served, fetch } = holdFirstSnapshot()
    const gate = await wireMainGateToRendererChannel()
    const retiring = await connectDroppedHiddenPane()
    await revealAndSync(retiring, 10)
    expect(fetch).toHaveBeenCalledTimes(1)

    retiring.disposable.dispose()
    served.resolve(SNAPSHOT)
    await flushAsyncTicks(20)

    // Nobody painted those bytes, so main still owes the next view a marker.
    expect(window.api.pty.ackHiddenOutputRestoreApplied).not.toHaveBeenCalled()
    expect(mainDropLatch.dropped).toBe(true)

    const replacement = await connectPane(true)
    await revealAndSync(replacement)

    expect(gate.markersDelivered()).toBeGreaterThanOrEqual(2)
    expect(observeDisclosure(replacement, R6_MARKER)).toMatchObject({
      bannerWrites: 0,
      markerWrites: 1
    })
    expect(mainDropLatch.dropped).toBe(false)
    replacement.disposable.dispose()
  })

  it('[fix] a permanently refused source discloses the gap once across repeated reveals', async () => {
    // The longer-lived latch re-marks on every unhide, so without disclosed-gap
    // dedupe each reveal re-banners and re-fetches the same historical gap.
    vi.mocked(window.api.pty.getMainBufferSnapshot).mockResolvedValue(null)
    const gate = await wireMainGateToRendererChannel()
    const drive = await connectDroppedHiddenPane()

    vi.useFakeTimers()
    try {
      drive.setVisible(true)
      drive.disposable.syncProcessTracking()
      await vi.advanceTimersByTimeAsync(5_000)
      await flushAsyncTicks(20)
      expect(observeDisclosure(drive, R6_MARKER)).toMatchObject({ bannerWrites: 1 })
      const snapshotsAtDisclosure = vi.mocked(window.api.pty.getMainBufferSnapshot).mock.calls
        .length

      for (let cycle = 0; cycle < 4; cycle += 1) {
        // Ordinary visible output between reveals is not a new hidden drop.
        drive.deliver(`visible-${cycle}\r\n`, 8192 + cycle)
        drive.setVisible(false)
        drive.disposable.syncProcessTracking()
        await vi.advanceTimersByTimeAsync(1_000)
        await flushAsyncTicks(20)
        drive.setVisible(true)
        drive.disposable.syncProcessTracking()
        await vi.advanceTimersByTimeAsync(5_000)
        await flushAsyncTicks(20)
      }

      // Every reveal re-emits main's marker; none of them re-open the same gap.
      expect(gate.markersDelivered()).toBeGreaterThan(1)
      expect(observeDisclosure(drive, R6_MARKER)).toMatchObject({ bannerWrites: 1 })
      expect(vi.mocked(window.api.pty.getMainBufferSnapshot).mock.calls.length).toBe(
        snapshotsAtDisclosure
      )
    } finally {
      vi.useRealTimers()
    }
    drive.disposable.dispose()
  })
})
