import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushAsyncTicks, createDeferred } from './pty-connection-test-async'
import {
  announceMainDrop,
  BANNER_FRAGMENT,
  connectVisiblePane,
  installHiddenRestoreFloodSuiteHooks,
  modelSnapshot,
  OVERFLOW_CHUNK,
  PTY_ID,
  type MainSnapshot,
  type PaneDrive
} from './pty-connection-test-hidden-restore-flood'

type FetchedSnapshot = Omit<MainSnapshot, 'seq'> & { seq?: number }

const openDrives: PaneDrive[] = []

async function openRestorePane() {
  const drive = await connectVisiblePane()
  openDrives.push(drive)
  vi.useFakeTimers()
  return { drive, fetch: vi.mocked(window.api.pty.getMainBufferSnapshot) }
}

/** A visible pane whose first model snapshot is held until the case resolves it. */
async function holdFirstSnapshot(later?: MainSnapshot) {
  const { drive, fetch } = await openRestorePane()
  const first = createDeferred<FetchedSnapshot | null>()
  fetch.mockReturnValueOnce(first.promise)
  if (later) {
    fetch.mockResolvedValue(later)
  }
  const ack = vi.mocked(window.api.pty.ackHiddenOutputRestoreApplied)
  return { drive, fetch, first, ack }
}

async function elapse(ms: number, ticks = 30): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await flushAsyncTicks(ticks)
}

async function deliverLive(drive: PaneDrive, live: string, coveredSeq: number): Promise<void> {
  drive.deliver(live, coveredSeq + live.length)
  await flushAsyncTicks(10)
}

/** No screen clear reached xterm after `writeCount`. */
function expectNoRepaintSince(drive: PaneDrive, writeCount: number): void {
  expect(drive.writtenChunks().slice(writeCount).join('')).not.toContain('\x1b[2J')
}

function hideDeliverReveal(drive: PaneDrive, data: string, seq: number): void {
  drive.setVisible(false)
  drive.deliver(data, seq)
  drive.setVisible(true)
}

// An unhide marker during an in-flight restore is retired by that snapshot when it covers the
// marker's seq; otherwise it falls back to the deferred quiet repaint or a retry, and a task
// retired by timeout, PTY swap or dispose must not consume what its successor owes the pane.
describe('hidden-output restore unhide (STA-4869)', () => {
  installHiddenRestoreFloodSuiteHooks()

  afterEach(() => openDrives.splice(0).forEach((drive) => drive.disposable.dispose()))

  it('acknowledges a first-seen unhide episode before newer live output avoids another replay', async () => {
    const {
      drive,
      fetch: getMainBufferSnapshot,
      first,
      ack: ackRestore
    } = await holdFirstSnapshot(modelSnapshot('ACKNOWLEDGED_CAPTURE', 128))
    await announceMainDrop(64, undefined, 'pending-cap')
    await announceMainDrop(64, 1, 'unhide')
    first.resolve(modelSnapshot('FIRST_CAPTURE', 128))
    await flushAsyncTicks(40)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(1)
    expect(ackRestore.mock.calls).toEqual([[PTY_ID, undefined]])
    await elapse(2_100, 40)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
    expect(ackRestore.mock.calls).toEqual([
      [PTY_ID, undefined],
      [PTY_ID, 1]
    ])
    const live = 'LIVE_IMAGE_AFTER_ACK_WINDOW\r\n'
    await deliverLive(drive, live, 128)
    expect(drive.written()).toContain(live)
    const writesBeforeQuietReveal = drive.writtenChunks().length
    await elapse(2_100, 40)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
    expect(ackRestore).toHaveBeenCalledTimes(2)
    expectNoRepaintSince(drive, writesBeforeQuietReveal)
  })

  it('keeps the unhide requirement until a repeatedly stale snapshot finally covers it', async () => {
    const { drive, fetch: getMainBufferSnapshot } = await openRestorePane()
    const first = createDeferred<MainSnapshot>()
    getMainBufferSnapshot
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(modelSnapshot('SECOND_STALE_CAPTURE', 128))
      .mockResolvedValueOnce(modelSnapshot('THIRD_COVERING_CAPTURE', 512))
    await announceMainDrop(64, 1)
    await announceMainDrop(256, 1, 'unhide')
    first.resolve(modelSnapshot('FIRST_STALE_CAPTURE', 128))
    await flushAsyncTicks(100)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(3)
    expect(drive.written()).toContain('THIRD_COVERING_CAPTURE')
    expect(drive.written()).not.toContain(BANNER_FRAGMENT)
  })

  it.each([undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'does not treat snapshot sequence %s as covering the pending unhide',
    async (seq) => {
      const {
        drive,
        fetch: getMainBufferSnapshot,
        first
      } = await holdFirstSnapshot(modelSnapshot('FINITE_COVERING_CAPTURE', 512))
      await announceMainDrop(64, 1)
      await announceMainDrop(256, 1, 'unhide')
      first.resolve({ ...modelSnapshot('UNPROVEN_CAPTURE', 128), seq })
      await flushAsyncTicks(70)
      expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
      expect(drive.written()).toContain('FINITE_COVERING_CAPTURE')
    }
  )

  it('consumes a covered unhide marker received after the response while its replay is parsing', async () => {
    const { drive, fetch: getMainBufferSnapshot } = await openRestorePane()
    getMainBufferSnapshot.mockResolvedValue(modelSnapshot('REPLAY_PARSING', 128))
    const pendingParses: (() => void)[] = []
    const originalWrite = drive.pane.terminal.write.getMockImplementation()
    drive.pane.terminal.write.mockImplementation((data, callback) => {
      if ((data.length === 0 || callback?.name === 'runParsedSteps') && callback) {
        pendingParses.push(callback)
      }
    })
    const finishParsing = async (): Promise<void> => {
      for (let round = 0; round < 10; round += 1) {
        while (pendingParses.length > 0) {
          pendingParses.shift()?.()
        }
        await flushAsyncTicks(10)
      }
    }
    try {
      await announceMainDrop(64, 1)
      await flushAsyncTicks(20)
      expect(drive.written()).toContain('REPLAY_PARSING')
      expect(window.api.pty.ackHiddenOutputRestoreApplied).not.toHaveBeenCalled()
      await announceMainDrop(128, 1, 'unhide')
      await finishParsing()
      expect(window.api.pty.ackHiddenOutputRestoreApplied).toHaveBeenCalledWith(PTY_ID, 1)
      const live = 'LIVE_AFTER_PARSED_REPLAY\r\n'
      drive.deliver(live, 128 + live.length)
      await finishParsing()
      const beforeTimer = drive.writtenChunks().length

      await vi.advanceTimersByTimeAsync(2_100)
      await finishParsing()
      expect.soft(getMainBufferSnapshot).toHaveBeenCalledTimes(1)
      expectNoRepaintSince(drive, beforeTimer)
    } finally {
      if (originalWrite) {
        drive.pane.terminal.write.mockImplementation(originalWrite)
      }
      drive.disposable.dispose()
    }
  })

  it('does not clear newer live output for an unhide marker the successful snapshot covered', async () => {
    const {
      drive,
      fetch: getMainBufferSnapshot,
      first
    } = await holdFirstSnapshot(modelSnapshot('UNNECESSARY_SECOND_REPLAY', 256))
    await announceMainDrop(64, 1)
    await announceMainDrop(64, 1, 'unhide')
    first.resolve(modelSnapshot('COVERED_DROP', 128))
    await flushAsyncTicks(30)
    expect(window.api.pty.ackHiddenOutputRestoreApplied).toHaveBeenCalledWith(PTY_ID, 1)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(1)

    const live = 'LIVE_AFTER_SUCCESS\r\n'
    await deliverLive(drive, live, 128)
    expect(drive.written()).toContain(live)
    const beforeTimer = drive.writtenChunks().length
    await elapse(2_100)

    expect.soft(getMainBufferSnapshot).toHaveBeenCalledTimes(1)
    expectNoRepaintSince(drive, beforeTimer)
  })

  it.each(['pending-cap', 'delivery-heal'] as const)(
    'keeps a %s marker gated right after a covering unhide restore completes',
    async (reason) => {
      const {
        drive,
        fetch: getMainBufferSnapshot,
        first
      } = await holdFirstSnapshot(modelSnapshot('POST_FLOOD_REPAINT', 512))
      await announceMainDrop(64, 1)
      await announceMainDrop(64, 1, 'unhide')
      first.resolve(modelSnapshot('COVERED_DROP', 128))
      await flushAsyncTicks(30)
      expect(getMainBufferSnapshot).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(500)
      await announceMainDrop(256, undefined, reason)
      await flushAsyncTicks(30)
      expect(getMainBufferSnapshot).toHaveBeenCalledTimes(1)

      await elapse(2_100)
      expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
      expect(drive.written()).toContain('POST_FLOOD_REPAINT')
    }
  )

  it.each([
    { loss: 'a newer episode', markerSeq: 256, episode: 2 },
    {
      loss: 'a repeatedly reported newer episode',
      markerSeq: 256,
      episode: 2,
      repeat: true
    },
    {
      loss: 'a sequence-less repeat after a sequenced marker',
      markerSeq: 256,
      episode: 1,
      fallback: 'unhide'
    },
    {
      loss: 'a pending cap after a sequenced marker',
      markerSeq: 256,
      episode: 1,
      fallback: 'pending-cap'
    },
    {
      loss: 'covered bytes in a newly reported episode',
      markerSeq: 64,
      episode: 2
    },
    {
      loss: 'covered bytes without an episode',
      markerSeq: 64,
      episode: undefined
    },
    { loss: 'newer bytes in the same episode', markerSeq: 256, episode: 1 },
    { loss: 'an episode-less marker', markerSeq: 256, episode: undefined },
    { loss: 'a sequence-less marker', markerSeq: undefined, episode: 1 }
  ])('still repaints $loss reported while the older snapshot was fetching', async (scenario) => {
    const { markerSeq, episode } = scenario
    const {
      drive,
      fetch: getMainBufferSnapshot,
      first
    } = await holdFirstSnapshot(modelSnapshot('NEW_EPISODE_RECOVERED', 512))
    await announceMainDrop(64, 1)
    await announceMainDrop(markerSeq, episode, 'unhide')
    if ('repeat' in scenario && scenario.repeat) {
      await announceMainDrop(markerSeq, episode, 'unhide')
    }
    if ('fallback' in scenario && scenario.fallback === 'unhide') {
      await announceMainDrop(undefined, episode, 'unhide')
    } else if ('fallback' in scenario && scenario.fallback === 'pending-cap') {
      await announceMainDrop(undefined, undefined, 'pending-cap')
    }
    first.resolve(modelSnapshot('ONLY_OLD_EPISODE_COVERED', 128))
    await flushAsyncTicks(30)
    expect(window.api.pty.ackHiddenOutputRestoreApplied).toHaveBeenCalledWith(PTY_ID, 1)

    const repairAlreadyPainted = getMainBufferSnapshot.mock.calls.length === 2
    const live = 'LIVE_AFTER_COVERING_REPAIR\r\n'
    if (repairAlreadyPainted) {
      await deliverLive(drive, live, 512)
    }
    const writesBeforeTimer = drive.writtenChunks().length

    await elapse(2_100)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
    if (repairAlreadyPainted) {
      expectNoRepaintSince(drive, writesBeforeTimer)
    }
    expect(drive.written()).toContain('NEW_EPISODE_RECOVERED')
    if (episode !== undefined) {
      expect(window.api.pty.ackHiddenOutputRestoreApplied).toHaveBeenCalledWith(PTY_ID, episode)
    }
  })

  it('does not leave a parked repaint after a repeated episode is repaired', async () => {
    const { markTerminalFollowOutput, markTerminalPinnedViewport } =
      await import('@/lib/pane-manager/terminal-scroll-intent')
    const {
      drive,
      fetch: getMainBufferSnapshot,
      first
    } = await holdFirstSnapshot(modelSnapshot('PARKED_EPISODE_RECOVERED', 512))
    await announceMainDrop(64, 1)
    drive.pane.terminal.buffer.active.baseY = 100
    drive.pane.terminal.buffer.active.viewportY = 42
    markTerminalPinnedViewport(drive.pane.terminal)
    await announceMainDrop(256, 2, 'unhide')
    await elapse(2_100, 20)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(1)
    await announceMainDrop(256, 2, 'unhide')
    first.resolve(modelSnapshot('PRE_EPISODE_CAPTURE', 128))
    await flushAsyncTicks(50)
    const repairAlreadyPainted = getMainBufferSnapshot.mock.calls.length === 2
    if (repairAlreadyPainted) {
      const live = 'LIVE_AFTER_PARKED_REPAIR\r\n'
      await deliverLive(drive, live, 512)
    }
    const writesBeforeFollowing = drive.writtenChunks().length
    drive.pane.terminal.buffer.active.viewportY = drive.pane.terminal.buffer.active.baseY
    markTerminalFollowOutput(drive.pane.terminal)
    await elapse(2_100, 50)
    expect.soft(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
    if (repairAlreadyPainted) {
      expectNoRepaintSince(drive, writesBeforeFollowing)
    }
  })

  it('keeps the deferred repaint when pending live bytes overflow before the snapshot drains', async () => {
    const {
      drive,
      fetch: getMainBufferSnapshot,
      first
    } = await holdFirstSnapshot(modelSnapshot('OVERFLOW_RECOVERED', 1_000_000))
    await announceMainDrop(64, 1)
    await announceMainDrop(64, 1)
    drive.deliver(OVERFLOW_CHUNK, 64 + OVERFLOW_CHUNK.length)
    first.resolve(modelSnapshot('PRE_OVERFLOW_ONLY', 128))
    await flushAsyncTicks(30)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(1)

    await elapse(2_100)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
    expect(drive.written()).toContain('OVERFLOW_RECOVERED')
    expect(drive.written()).not.toContain(BANNER_FRAGMENT)
  })

  it('keeps the existing repaint behavior for a pending-cap marker', async () => {
    const {
      drive,
      fetch: getMainBufferSnapshot,
      first
    } = await holdFirstSnapshot(modelSnapshot('PENDING_CAP_RECOVERED', 512))
    await announceMainDrop(64, 1)
    await announceMainDrop(64, undefined, 'pending-cap')
    first.resolve(modelSnapshot('EARLIER_CAPTURE', 128))
    await flushAsyncTicks(30)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(1)

    await elapse(2_100)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
    expect(drive.written()).toContain('PENDING_CAP_RECOVERED')
  })

  it('fetches a fresh snapshot when hidden bytes arrived during the first fetch', async () => {
    const { drive, fetch: getMainBufferSnapshot } = await openRestorePane()
    const first = createDeferred<MainSnapshot>()
    const second = createDeferred<MainSnapshot>()
    getMainBufferSnapshot.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await announceMainDrop(64, 1)
    await announceMainDrop(64, 1)
    hideDeliverReveal(drive, 'HIDDEN_AFTER_CAPTURE\r\n', 256)
    first.resolve(modelSnapshot('FIRST_CAPTURE', 128))
    await flushAsyncTicks(30)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(2_100)
    second.resolve(modelSnapshot('FRESH_CAPTURE', 512))
    await flushAsyncTicks(30)
    expect(drive.written()).toContain('FRESH_CAPTURE')
    expect(drive.written()).not.toContain(BANNER_FRAGMENT)
  })

  it.each(['reject', 'unavailable'] as const)(
    'keeps recovery pending after the first snapshot is %s',
    async (failure) => {
      const {
        drive,
        fetch: getMainBufferSnapshot,
        first
      } = await holdFirstSnapshot(modelSnapshot('RECOVERED_AFTER_REFUSAL', 512))
      await announceMainDrop(64, 1)
      await announceMainDrop(64, 1, 'unhide')
      if (failure === 'reject') {
        first.reject(new Error('snapshot unavailable'))
      } else {
        first.resolve(null)
      }
      await flushAsyncTicks(30)
      expect(getMainBufferSnapshot).toHaveBeenCalledTimes(1)
      expect(window.api.pty.ackHiddenOutputRestoreApplied).not.toHaveBeenCalled()

      await elapse(75)
      expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
      expect(drive.written()).toContain('RECOVERED_AFTER_REFUSAL')
      expect(window.api.pty.ackHiddenOutputRestoreApplied).toHaveBeenCalledWith(PTY_ID, 1)
      expect(drive.written()).not.toContain(BANNER_FRAGMENT)
    }
  )

  it('ignores a timed-out task without consuming the next restore request', async () => {
    const { drive, fetch: getMainBufferSnapshot } = await openRestorePane()
    const first = createDeferred<MainSnapshot>()
    const second = createDeferred<MainSnapshot>()
    getMainBufferSnapshot.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await announceMainDrop(64, 1)
    await announceMainDrop(64, 1, 'unhide')
    const waitingLive = 'LIVE_HELD_FOR_TIMEOUT\r\n'
    drive.deliver(waitingLive, 64 + waitingLive.length)
    await elapse(800)
    expect(drive.written()).toContain(waitingLive)

    await announceMainDrop(256, 2)
    await elapse(2_100)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
    first.resolve(modelSnapshot('STALE_TIMED_OUT_CAPTURE', 128))
    await flushAsyncTicks(30)
    second.resolve(modelSnapshot('RECOVERED_AFTER_TIMEOUT', 512))
    await flushAsyncTicks(30)
    await elapse(2_100)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
    expect(drive.written()).not.toContain('STALE_TIMED_OUT_CAPTURE')
    expect(drive.written()).toContain('RECOVERED_AFTER_TIMEOUT')
    expect(window.api.pty.ackHiddenOutputRestoreApplied).toHaveBeenCalledWith(PTY_ID, 2)
  })

  it('recovers a successor unhide with one quiet repaint, not a retired-task requirement too', async () => {
    const { drive, fetch: getMainBufferSnapshot } = await openRestorePane()
    const oldPtySnapshot = createDeferred<MainSnapshot>()
    const newPtySnapshot = createDeferred<MainSnapshot>()
    getMainBufferSnapshot
      .mockReturnValueOnce(oldPtySnapshot.promise)
      .mockReturnValueOnce(newPtySnapshot.promise)
      .mockResolvedValue(modelSnapshot('SECOND_SUCCESSOR_REPLAY', 1024))
    await announceMainDrop(64, 1)
    await announceMainDrop(64, 1, 'unhide')
    drive.transport.getPtyId.mockReturnValue('successor-pty')
    hideDeliverReveal(drive, 'NEW_PTY_OUTPUT\r\n', 32)
    await announceMainDrop(32, 2, 'hidden-drop', 'successor-pty')
    await announceMainDrop(512, 2, 'unhide', 'successor-pty')

    oldPtySnapshot.resolve(modelSnapshot('RETIRED_PTY_CAPTURE', 2048))
    await flushAsyncTicks(30)
    await elapse(2_100)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
    // Seq below the marker: only a recorded unhide requirement would force a second replay.
    newPtySnapshot.resolve(modelSnapshot('SUCCESSOR_QUIET_REPAINT', 128))
    await flushAsyncTicks(30)
    await elapse(2_100)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
    const written = drive.written()
    expect(written).not.toContain('RETIRED_PTY_CAPTURE')
    expect(written).toContain('SUCCESSOR_QUIET_REPAINT')
    expect(written).not.toContain('SECOND_SUCCESSOR_REPLAY')
    expect(window.api.pty.ackHiddenOutputRestoreApplied).not.toHaveBeenCalledWith(PTY_ID, 1)
    expect(window.api.pty.ackHiddenOutputRestoreApplied).toHaveBeenCalledWith('successor-pty', 2)
  })

  it('recovers an unhide-only successor while a retired PTY snapshot is pending', async () => {
    const { drive, fetch: getMainBufferSnapshot } = await openRestorePane()
    const oldPtySnapshot = createDeferred<MainSnapshot>()
    getMainBufferSnapshot
      .mockReturnValueOnce(oldPtySnapshot.promise)
      .mockResolvedValue(modelSnapshot('SUCCESSOR_UNHIDE_RECOVERED', 1024))
    await announceMainDrop(64, 1)
    drive.transport.getPtyId.mockReturnValue('successor-pty')
    hideDeliverReveal(drive, 'NEW_PTY_OUTPUT\r\n', 32)
    await announceMainDrop(512, 2, 'unhide', 'successor-pty')

    oldPtySnapshot.resolve(modelSnapshot('RETIRED_PTY_CAPTURE', 2048))
    await flushAsyncTicks(30)
    await elapse(2_100)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
    expect(drive.written()).not.toContain('RETIRED_PTY_CAPTURE')
    expect(drive.written()).toContain('SUCCESSOR_UNHIDE_RECOVERED')
    expect(window.api.pty.ackHiddenOutputRestoreApplied).not.toHaveBeenCalledWith(PTY_ID, 1)
    expect(window.api.pty.ackHiddenOutputRestoreApplied).toHaveBeenCalledWith('successor-pty', 2)
  })

  it('cannot replay or acknowledge an unhide after its pane is disposed', async () => {
    const { drive, fetch: getMainBufferSnapshot, first } = await holdFirstSnapshot()
    await announceMainDrop(64, 1)
    await announceMainDrop(64, 1, 'unhide')
    drive.disposable.dispose()
    const writesBeforeDisposal = drive.writtenChunks().slice()
    first.resolve(modelSnapshot('DISPOSED_PANE_CAPTURE', 128))
    await flushAsyncTicks(30)
    await elapse(2_100)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(1)
    expect(drive.writtenChunks()).toEqual(writesBeforeDisposal)
    expect(window.api.pty.ackHiddenOutputRestoreApplied).not.toHaveBeenCalled()
  })
})
