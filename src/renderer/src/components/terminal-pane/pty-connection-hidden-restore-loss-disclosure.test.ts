import { describe, expect, it, vi } from 'vitest'
import { RESET_AFTER_BYTE_GAP } from '../../../../shared/terminal-mode-reset-profiles'
import { createDeferred, flushAsyncTicks } from './pty-connection-test-async'
import type { MockTransport } from './pty-connection-test-pane-fixtures'
import {
  announceMainDrop,
  BANNER_FRAGMENT,
  connectDrive,
  connectVisiblePane,
  expectDisclosedOrRecovered,
  HIDDEN_FLOOD,
  installHiddenRestoreFloodSuiteHooks,
  modelSnapshot,
  observeDisclosure,
  OVERFLOW_CHUNK,
  PTY_ID,
  type MainSnapshot,
  type PaneDrive
} from './pty-connection-test-hidden-restore-flood'

// STA-4869: when renderer delivery was withheld while hidden, reveal must either reconcile every
// retained byte exactly once or leave a durable loss banner on the pane. Never neither.
// R1 (host retry budget), R2 (permanently unavailable) and R5 (local deferred-retry exhaustion)
// end in the non-quiet abandon, whose only disclosure is a banner that is skipped when the pane
// is not foreground. R3 (pending-queue overflow) and R4 (loop iteration cap) end in the quiet
// abandon, which trades the banner for one deferred post-flood repaint that must also survive
// the pane being scrolled back or hidden when it comes due.

const { warnTerminalLifecycleAnomaly } = vi.hoisted(() => ({
  warnTerminalLifecycleAnomaly: vi.fn()
}))

// The iteration-cap warning is the only externally visible proof that R4's
// backstop fired rather than the loop finishing on its own.
vi.mock('./terminal-lifecycle-diagnostics', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  warnTerminalLifecycleAnomaly
}))

const REMOTE_PTY_ID = 'remote:env-1@@terminal-sta4869'
const LIVE_CHUNK = 'live-after-reveal\r\n'
const R1_MARKER = 'R1-LOST-7f3a'
const R2_MARKER = 'R2-LOST-91c4'
const R3_MARKER = 'R3-LOST-4d17'
const R4_MARKER = 'R4-LOST-8ba0'
const R5_MARKER = 'R5-LOST-b28e'

/** The authority's retained content — the only carrier of the dropped bytes. */
function retainedSnapshot(marker: string): MainSnapshot {
  return modelSnapshot(marker, HIDDEN_FLOOD.length + LIVE_CHUNK.length)
}

function hostAnswers(snapshot: MainSnapshot): unknown {
  return { availability: { kind: 'snapshot' }, snapshot }
}

const permanentlyUnavailable = {
  availability: { kind: 'permanently-unavailable', reason: 'exceeds-client-replay-limit' },
  snapshot: null
}

function connectHiddenRemotePane(
  configure: (transport: MockTransport) => void
): Promise<PaneDrive> {
  return connectDrive({
    ptyId: REMOTE_PTY_ID,
    deps: { isVisibleRef: { current: false } },
    configure
  })
}

function connectWithOutcome(serializeBufferOutcome: MockTransport['serializeBuffer']) {
  return connectHiddenRemotePane((transport) => {
    transport.serializeBuffer = vi.fn()
    transport.serializeBufferOutcome = serializeBufferOutcome
  })
}

/** Hidden-time bytes are dropped, then the pane is revealed with live output
 *  still streaming — the reveal path the gate's recovery loop owns. */
function floodWhileHiddenThenReveal(drive: PaneDrive): void {
  drive.deliver(HIDDEN_FLOOD, HIDDEN_FLOOD.length)
  drive.setVisible(true)
  drive.deliver(LIVE_CHUNK, HIDDEN_FLOOD.length + LIVE_CHUNK.length)
}

async function elapse(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await flushAsyncTicks(20)
}

async function revealPane(drive: PaneDrive): Promise<void> {
  drive.setVisible(true)
  const { requestTerminalBacklogRecovery } =
    await import('@/lib/pane-manager/pane-terminal-output-scheduler')
  requestTerminalBacklogRecovery(drive.pane.terminal)
  await flushAsyncTicks(20)
}

/** Long enough for every deferred repaint, re-arm cycle and retry tick. */
async function allowRecoveryWindow(): Promise<void> {
  await elapse(60_000)
}

describe('hidden-output restore loss disclosure (STA-4869)', () => {
  installHiddenRestoreFloodSuiteHooks()

  describe('R1 host retry budget exhaustion', () => {
    const retryWorthy = {
      availability: { kind: 'retry-worthy', cause: 'host-pending-output-overflowed' },
      snapshot: null
    }

    async function driveToSeventhAnswer(outcome: ReturnType<typeof vi.fn>): Promise<PaneDrive> {
      const drive = await connectWithOutcome(outcome)
      vi.useFakeTimers()
      floodWhileHiddenThenReveal(drive)
      await flushAsyncTicks(20)
      expect(outcome).toHaveBeenCalledTimes(1)
      // Each retry-worthy answer quietly re-arms one post-suppression repaint.
      for (let request = 2; request <= 6; request += 1) {
        await elapse(2_000)
        expect(outcome).toHaveBeenCalledTimes(request)
      }
      expect(drive.written()).not.toContain(BANNER_FRAGMENT)
      return drive
    }

    async function exhaustBudgetWhileHidden(outcome: ReturnType<typeof vi.fn>): Promise<PaneDrive> {
      const seventhAnswer = createDeferred<unknown>()
      const drive = await driveToSeventhAnswer(outcome)
      outcome.mockReturnValueOnce(seventhAnswer.promise)
      await elapse(2_000)
      expect(outcome).toHaveBeenCalledTimes(7)
      // The user switches tabs while the seventh request is still outstanding;
      // the restore loop keeps running across the await.
      drive.setVisible(false)
      seventhAnswer.resolve(retryWorthy)
      await flushAsyncTicks(20)
      return drive
    }

    it('[control] discloses the loss when the budget ends while the pane is visible', async () => {
      const outcome = vi.fn().mockResolvedValue(retryWorthy)
      const drive = await driveToSeventhAnswer(outcome)

      await elapse(2_000)
      outcome.mockResolvedValue(hostAnswers(retainedSnapshot(R1_MARKER)))
      await allowRecoveryWindow()

      expect(observeDisclosure(drive, R1_MARKER)).toMatchObject({ disclosedOrRecovered: true })
      drive.disposable.dispose()
    })

    it('[invariant] discloses or recovers when the budget ends while the pane is hidden', async () => {
      const outcome = vi.fn().mockResolvedValue(retryWorthy)
      const drive = await exhaustBudgetWhileHidden(outcome)

      // The host is healthy again and still holds the dropped bytes.
      outcome.mockResolvedValue(hostAnswers(retainedSnapshot(R1_MARKER)))
      const requestsBeforeReveal = outcome.mock.calls.length
      await revealPane(drive)
      await allowRecoveryWindow()

      const disclosure = observeDisclosure(drive, R1_MARKER)
      expectDisclosedOrRecovered(disclosure)
      // Whichever way the gap is closed, silence is not one of them: recovering
      // it costs a fresh request, disclosing it costs a banner.
      expect(outcome.mock.calls.length - requestsBeforeReveal).toBeGreaterThanOrEqual(
        disclosure.bannerWrites > 0 ? 0 : 1
      )
      drive.disposable.dispose()
    })

    it('[fix] heals exactly once on one fresh snapshot when the host recovered', async () => {
      const outcome = vi.fn().mockResolvedValue(retryWorthy)
      const drive = await exhaustBudgetWhileHidden(outcome)

      outcome.mockResolvedValue(hostAnswers(retainedSnapshot(R1_MARKER)))
      const requestsBeforeReveal = outcome.mock.calls.length
      await revealPane(drive)
      await allowRecoveryWindow()

      expect(observeDisclosure(drive, R1_MARKER)).toMatchObject({
        bannerWrites: 0,
        markerWrites: 1
      })
      // Reveal is the bounded retry: one fresh snapshot, not a fresh budget.
      expect(outcome.mock.calls.length - requestsBeforeReveal).toBe(1)
      drive.disposable.dispose()
    })

    it('[fix] banners once when the host is still broken at reveal', async () => {
      const outcome = vi.fn().mockResolvedValue(retryWorthy)
      const drive = await exhaustBudgetWhileHidden(outcome)
      expect(drive.written()).not.toContain(BANNER_FRAGMENT)

      const requestsBeforeReveal = outcome.mock.calls.length
      await revealPane(drive)
      await allowRecoveryWindow()

      // The spent budget abandons on the first foreground answer, so the
      // disclosure now lands where it can be read.
      expect(observeDisclosure(drive, R1_MARKER)).toMatchObject({
        bannerWrites: 1,
        markerWrites: 0
      })
      // Reveal is a bounded retry, not a fresh budget: one host request, then
      // the banner. Carrying the spent counters across the deferral is what
      // makes this hold — a reset would re-run all seven against a dead host.
      expect(outcome.mock.calls.length - requestsBeforeReveal).toBe(1)
      drive.disposable.dispose()
    })
  })

  describe('R2 permanently-unavailable answer', () => {
    it('[control] banners once when the answer lands while the pane is visible', async () => {
      const drive = await connectWithOutcome(vi.fn().mockResolvedValue(permanentlyUnavailable))
      vi.useFakeTimers()
      floodWhileHiddenThenReveal(drive)
      await flushAsyncTicks(20)
      await allowRecoveryWindow()

      expect(observeDisclosure(drive, R2_MARKER)).toMatchObject({
        bannerWrites: 1,
        disclosedOrRecovered: true
      })
      drive.disposable.dispose()
    })

    it('[invariant] discloses or recovers when the answer lands while the pane is hidden', async () => {
      const answer = createDeferred<unknown>()
      const outcome = vi.fn().mockReturnValue(answer.promise)
      const drive = await connectWithOutcome(outcome)
      vi.useFakeTimers()
      floodWhileHiddenThenReveal(drive)
      await flushAsyncTicks(20)
      expect(outcome).toHaveBeenCalledTimes(1)

      drive.setVisible(false)
      answer.resolve(permanentlyUnavailable)
      await flushAsyncTicks(20)

      outcome.mockResolvedValue(hostAnswers(retainedSnapshot(R2_MARKER)))
      await revealPane(drive)
      await allowRecoveryWindow()

      expectDisclosedOrRecovered(observeDisclosure(drive, R2_MARKER))
      drive.disposable.dispose()
    })
  })

  // SSH (quirkyd) and paired `quirky serve` panes both reveal through the host's output
  // unpause, not the local backlog recovery, so pin that path on its own.
  describe('remote output-pause reveal', () => {
    const REMOTE_MARKER = 'REMOTE-LOST-4d19'
    it.each([
      {
        host: 'modern host, permanently unavailable',
        failure: permanentlyUnavailable,
        legacy: false,
        dropsReported: false
      },
      {
        // #29253: the host reports drops, so only its drop frame arms the restore.
        host: 'drop-reporting host, permanently unavailable',
        failure: permanentlyUnavailable,
        legacy: false,
        dropsReported: true
      },
      { host: 'legacy host, no snapshot yet', failure: null, legacy: true, dropsReported: false }
    ])(
      '[invariant] restores on the unpause reveal after a restore failed while hidden ($host)',
      async ({ failure, legacy, dropsReported }) => {
        const answer = createDeferred<unknown>()
        const request = vi.fn().mockReturnValue(answer.promise)
        const drive = await connectHiddenRemotePane((transport) => {
          transport.serializeBuffer = legacy ? request : vi.fn()
          transport.serializeBufferOutcome = legacy ? undefined : request
        })
        vi.useFakeTimers()
        drive.setOutputPaused(true, dropsReported)
        if (dropsReported) {
          drive.reportPausedOutputDropped()
        }
        drive.setVisible(true)
        drive.setOutputPaused(false, dropsReported)
        await flushAsyncTicks(20)
        expect(request).toHaveBeenCalledTimes(1)

        // The user switches away before the answer lands. A drop-reporting host sends no
        // second drop frame for bytes it already reported, so the pending restore must survive.
        drive.setVisible(false)
        drive.setOutputPaused(true, dropsReported)
        answer.resolve(failure)
        await flushAsyncTicks(20)
        await allowRecoveryWindow()

        const snapshot = retainedSnapshot(REMOTE_MARKER)
        request.mockResolvedValue(legacy ? snapshot : hostAnswers(snapshot))
        drive.setVisible(true)
        drive.setOutputPaused(false, dropsReported)
        await flushAsyncTicks(20)

        expect(request).toHaveBeenCalledTimes(2)
        expect(observeDisclosure(drive, REMOTE_MARKER)).toMatchObject({
          bannerWrites: 0,
          markerWrites: 1
        })
        drive.disposable.dispose()
      }
    )
  })

  describe('R5 local deferred-retry exhaustion', () => {
    function mainHasNoSnapshot() {
      const fetch = vi.mocked(window.api.pty.getMainBufferSnapshot)
      fetch.mockResolvedValue(null)
      return fetch
    }

    // A codex startup makes the renderer skip hidden bytes locally, which is
    // the local mirror of the remote pause the other routes model.
    function connectLocalHiddenPane(): Promise<PaneDrive> {
      return connectDrive({
        deps: { isVisibleRef: { current: false }, startup: { command: 'codex' } }
      })
    }

    it('[control] banners once when the retries run out while the pane is visible', async () => {
      const fetch = mainHasNoSnapshot()
      const drive = await connectLocalHiddenPane()
      vi.useFakeTimers()
      floodWhileHiddenThenReveal(drive)
      await flushAsyncTicks(20)

      for (let attempt = 0; attempt < 3; attempt += 1) {
        await elapse(50)
      }

      expect(fetch).toHaveBeenCalledTimes(4)
      expect(observeDisclosure(drive, R5_MARKER)).toMatchObject({
        bannerWrites: 1,
        disclosedOrRecovered: true
      })
      drive.disposable.dispose()
    })

    it('[invariant] keeps recovery armed when the pane hides before the retries run out', async () => {
      const fetch = mainHasNoSnapshot()
      const drive = await connectLocalHiddenPane()
      vi.useFakeTimers()
      floodWhileHiddenThenReveal(drive)
      await flushAsyncTicks(20)

      // The pane goes background one retry into the budget.
      await elapse(50)
      drive.setVisible(false)
      await allowRecoveryWindow()

      // Main still holds the dropped bytes; reveal must spend them.
      fetch.mockResolvedValue(retainedSnapshot(R5_MARKER))
      await revealPane(drive)
      await allowRecoveryWindow()

      expectDisclosedOrRecovered(observeDisclosure(drive, R5_MARKER))
      drive.disposable.dispose()
    })
  })

  // The one banner caller the defer guard does not cover. It is reachable only from loop
  // iteration 2+, which the hidden-pause guard after the replay makes foreground-only, and it is
  // remote-only, so the re-arm budget just reset always wins and the banner call is dead. Entering
  // it with the budget already spent is not constructible: iteration 2 requires a successful
  // snapshot first, which zeroes the abandon-cycle count on the way through.
  describe('restore-loop PTY-swap arm', () => {
    it('[fix] re-arms instead of declaring a loss when the host loses snapshot capability', async () => {
      const swapMarker = 'R7-LOST-3e91'
      const answer = createDeferred<unknown>()
      const outcome = vi.fn().mockReturnValue(answer.promise)
      const drive = await connectWithOutcome(outcome)
      const { resetTerminalFreezeBreadcrumbsForTesting, getTerminalFreezeBreadcrumbs } =
        await import('./terminal-freeze-breadcrumbs')
      vi.useFakeTimers()
      floodWhileHiddenThenReveal(drive)
      await flushAsyncTicks(20)
      expect(outcome).toHaveBeenCalledTimes(1)

      // A chunk landing while the pane is momentarily background marks the
      // in-flight snapshot stale, which is what sends the loop around again.
      drive.setVisible(false)
      drive.deliver('stale-during-restore\r\n', HIDDEN_FLOOD.length + LIVE_CHUNK.length + 32)
      drive.setVisible(true)

      // The host drops snapshot support underneath the in-flight request.
      drive.transport.serializeBuffer = undefined
      resetTerminalFreezeBreadcrumbsForTesting()
      answer.resolve(hostAnswers(retainedSnapshot(swapMarker)))
      await flushAsyncTicks(20)

      expect(observeDisclosure(drive, swapMarker).bannerWrites).toBe(0)
      // Route proof: the re-arm reason names this arm, not the deadline abandon.
      expect(
        getTerminalFreezeBreadcrumbs()
          .filter((crumb) => crumb.kind === 'restore-abandon-rearm')
          .map((crumb) => crumb.detail?.reason)
      ).toEqual(['restore-pty-swapped'])
      // The gap is still grounded, and the deferred repaint keeps recovery armed.
      expect(drive.writtenChunks().some((chunk) => chunk.startsWith(RESET_AFTER_BYTE_GAP))).toBe(
        true
      )
      drive.disposable.dispose()
    })
  })

  describe('R3 pending-queue overflow', () => {
    /** Drives one restore into a 512KB queue overflow and returns once the
     *  quiet abandon has run. */
    async function overflowRestoreQueue(drive: PaneDrive) {
      const fetch = vi.mocked(window.api.pty.getMainBufferSnapshot)
      const firstSnapshot = createDeferred<MainSnapshot>()
      fetch.mockReturnValueOnce(firstSnapshot.promise)
      await announceMainDrop(64)
      await flushAsyncTicks(20)
      expect(fetch).toHaveBeenCalledTimes(1)

      // The live stream outruns fetch+replay and blows the queue cap.
      drive.deliver(OVERFLOW_CHUNK, 64 + OVERFLOW_CHUNK.length)
      drive.deliver(OVERFLOW_CHUNK, 64 + 2 * OVERFLOW_CHUNK.length)
      // Resolve inside the 750ms foreground deadline so the drain, not the
      // deadline timer, owns the abandonment.
      firstSnapshot.resolve(modelSnapshot('pre-overflow-model', 64))
      await flushAsyncTicks(20)

      // Proof the overflow arm ran: the snapshot replayed, and the queued
      // backlog was discarded rather than drained under it.
      expect(drive.written()).toContain('pre-overflow-model')
      expect(drive.written()).not.toContain('o'.repeat(1024))
      return fetch
    }

    it('[invariant] reconciles the retained bytes through the deferred post-flood repaint', async () => {
      const drive = await connectVisiblePane()
      vi.useFakeTimers()
      const fetch = await overflowRestoreQueue(drive)

      expect(drive.written()).not.toContain(BANNER_FRAGMENT)
      fetch.mockResolvedValue(modelSnapshot(R3_MARKER, 4096))
      await elapse(2_100)

      expectDisclosedOrRecovered(observeDisclosure(drive, R3_MARKER))
      drive.disposable.dispose()
    })

    it('[invariant] keeps recovery armed while the user reads scrollback', async () => {
      const { markTerminalFollowOutput, markTerminalPinnedViewport } =
        await import('@/lib/pane-manager/terminal-scroll-intent')
      const drive = await connectVisiblePane()
      const buffer = drive.pane.terminal.buffer.active
      buffer.baseY = 100
      buffer.viewportY = 42
      markTerminalPinnedViewport(drive.pane.terminal)
      vi.useFakeTimers()
      const fetch = await overflowRestoreQueue(drive)

      fetch.mockResolvedValue(modelSnapshot(R4_MARKER, 4096))
      await elapse(60_000)
      // Parked, not abandoned: the repaint must not yank the viewport, and must
      // not claim a loss it can still heal.
      expect(drive.written()).not.toContain(BANNER_FRAGMENT)
      expect(buffer.viewportY).toBe(42)

      // A background stint must not consume the parked recovery either.
      drive.setVisible(false)
      await vi.advanceTimersByTimeAsync(60_000)
      drive.setVisible(true)
      await flushAsyncTicks(20)

      buffer.viewportY = buffer.baseY
      markTerminalFollowOutput(drive.pane.terminal)
      await elapse(2_100)

      expectDisclosedOrRecovered(observeDisclosure(drive, R4_MARKER))
      drive.disposable.dispose()
    })
  })

  describe('R4 loop iteration cap', () => {
    it('[invariant] reconciles the retained bytes after the iteration backstop fires', async () => {
      const drive = await connectVisiblePane()
      vi.useFakeTimers()
      const fetch = vi.mocked(window.api.pty.getMainBufferSnapshot)
      const rounds = [0, 1, 2].map(() => createDeferred<MainSnapshot>())
      for (const round of rounds) {
        fetch.mockReturnValueOnce(round.promise)
      }
      await announceMainDrop(64)
      await flushAsyncTicks(20)

      // Each round: the pane goes background long enough for one chunk to arrive
      // with a restore in flight, which marks the in-flight snapshot stale and
      // sends the loop around again.
      for (const [index, round] of rounds.entries()) {
        expect(fetch).toHaveBeenCalledTimes(index + 1)
        drive.setVisible(false)
        drive.deliver(`stale-round-${index}\r\n`, 128 + index * 32)
        drive.setVisible(true)
        round.resolve(modelSnapshot(`round-${index}-model`, 64 + index))
        await flushAsyncTicks(20)
      }

      // The backstop cut the loop without a banner; the deferred repaint owes
      // the pane its bytes.
      expect(fetch).toHaveBeenCalledTimes(3)
      expect(warnTerminalLifecycleAnomaly).toHaveBeenCalledWith(
        'hidden output restore hit its iteration cap',
        expect.objectContaining({ ptyId: PTY_ID })
      )
      expect(drive.written()).not.toContain(BANNER_FRAGMENT)
      fetch.mockResolvedValue(modelSnapshot(R4_MARKER, 8192))
      await elapse(2_100)

      expectDisclosedOrRecovered(observeDisclosure(drive, R4_MARKER))
      drive.disposable.dispose()
    })
  })
})
