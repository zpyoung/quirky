import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DaemonPtyAdapter } from '../../../daemon/daemon-pty-adapter'
import { SessionNotFoundError } from '../../../daemon/daemon-errors'
import {
  createIterationObserver,
  type IterationSettlement
} from '../../../fork-loops/iteration-observer'
import { QuirkyRuntimeService } from '../../../runtime/quirky-runtime'
import { ptyIncarnationById, ptyOwnership } from '../provider/ownership-state'
import { getLocalPtyProvider, setLocalPtyProvider } from '../provider/registry'
import { attachPtyFromRuntimeController } from './operations'

const PTY_ID = 'pty2:loop-service-loss:1'
const TAB_ID = '00000000-0000-4000-8000-000000000001'
const LEAF_ID = '00000000-0000-4000-8000-000000000002'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`
const SENT_AT = 100_000
const cleanups: (() => void)[] = []

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(SENT_AT)
})

afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    cleanup()
  }
  vi.useRealTimers()
})

function setup(worktreeId: string, withWindow = false) {
  const runtime = new QuirkyRuntimeService()
  const adapter = new DaemonPtyAdapter({
    socketPath: '/unused-loop-test.socket',
    tokenPath: '/unused-loop-test.token'
  })
  const previousProvider = getLocalPtyProvider()
  setLocalPtyProvider(adapter)
  ptyOwnership.set(PTY_ID, 'local')
  ptyIncarnationById.set(PTY_ID, 'incarnation-1')
  const register = (incarnationId: string): void => {
    runtime.registerPty(PTY_ID, worktreeId, null, {
      tabId: TAB_ID,
      leafId: LEAF_ID,
      incarnationId
    })
  }
  register('incarnation-1')
  if (withWindow) {
    runtime.attachWindow(1)
    runtime.syncWindowGraph(1, {
      tabs: [{ tabId: TAB_ID, worktreeId, title: 'Loop', activeLeafId: LEAF_ID, layout: null }],
      leaves: [{ tabId: TAB_ID, worktreeId, leafId: LEAF_ID, paneRuntimeId: 1, ptyId: PTY_ID }]
    })
  }
  const sendPtyExitToRenderer = vi.fn()
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    attach: (ptyId) => attachPtyFromRuntimeController({ runtime, sendPtyExitToRenderer }, ptyId)
  })
  const handle = runtime.getTerminalHandleForPaneKey(PANE_KEY)
  if (!handle) {
    throw new Error('loop terminal handle missing')
  }
  const signal = new AbortController()
  const outcomes: IterationSettlement[] = []
  const observer = createIterationObserver({
    runtime,
    hookSource: {
      getStatusSnapshotForPane: () => [{ state: 'working', receivedAt: SENT_AT + 1 }]
    },
    inputAttribution: { userInputSince: () => false, userIdleFor: () => true }
  })
  const settled = observer
    .observeIteration({
      handle,
      paneKey: PANE_KEY,
      ptyId: PTY_ID,
      sentAt: SENT_AT,
      signal: signal.signal,
      onNeedsYou() {},
      onResumed() {}
    })
    .then((outcome) => outcomes.push(outcome))
  cleanups.push(() => {
    signal.abort()
    runtime.onPtyExit(PTY_ID, 0)
    adapter.dispose()
    setLocalPtyProvider(previousProvider)
    ptyOwnership.delete(PTY_ID)
    ptyIncarnationById.delete(PTY_ID)
  })
  return { runtime, adapter, register, outcomes, settled, sendPtyExitToRenderer }
}

describe('loop settlement after terminal service loss', () => {
  it.each([
    { workspace: 'git worktree', worktreeId: 'repo::/tmp/loop-worktree', withWindow: true },
    { workspace: 'folder', worktreeId: 'folder::/tmp/loop-folder', withWindow: true },
    { workspace: 'served worktree', worktreeId: 'repo::/tmp/loop-worktree', withWindow: false },
    { workspace: 'served folder', worktreeId: 'folder::/tmp/loop-folder', withWindow: false }
  ])('crashes a working iteration in a $workspace when reattach confirms absence', async (args) => {
    const h = setup(args.worktreeId, args.withWindow)
    const attach = vi.spyOn(h.adapter, 'attach').mockRejectedValue(new SessionNotFoundError(PTY_ID))
    await vi.advanceTimersByTimeAsync(0)

    h.runtime.notePtyEndpointLoss(PTY_ID)
    await vi.advanceTimersByTimeAsync(1_000)

    expect(attach).toHaveBeenCalledWith(PTY_ID)
    expect(h.runtime.getPtyLivenessVerdict(PTY_ID)).toEqual({ status: 'exited' })
    expect(h.outcomes).toMatchObject([{ kind: 'crashed' }])
    expect(h.sendPtyExitToRenderer).toHaveBeenCalledWith({
      id: PTY_ID,
      code: -1,
      incarnationId: 'incarnation-1'
    })
    await h.settled
  })

  it.each([new Error('connection closed'), new Error(`Session not found: ${PTY_ID}`)])(
    'does not turn an unconfirmed reattach failure into a crash: %s',
    async (error) => {
      const h = setup('folder::/tmp/loop-folder')
      vi.spyOn(h.adapter, 'attach').mockRejectedValue(error)
      await vi.advanceTimersByTimeAsync(0)

      h.runtime.notePtyEndpointLoss(PTY_ID)
      await vi.advanceTimersByTimeAsync(5_000)

      expect(h.outcomes).toEqual([])
      expect(h.runtime.getPtyLivenessVerdict(PTY_ID)).toBeNull()
      expect(ptyIncarnationById.get(PTY_ID)).toBe('incarnation-1')
      expect(h.sendPtyExitToRenderer).not.toHaveBeenCalled()
    }
  )

  it('does not retire a same-id replacement while the old reattach is in flight', async () => {
    const h = setup('folder::/tmp/loop-folder')
    let rejectAttach: (error: Error) => void = () => {
      throw new Error('reattach not started')
    }
    vi.spyOn(h.adapter, 'attach').mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectAttach = reject
        })
    )
    h.runtime.notePtyEndpointLoss(PTY_ID)
    await vi.advanceTimersByTimeAsync(0)

    ptyIncarnationById.set(PTY_ID, 'incarnation-2')
    h.register('incarnation-2')
    rejectAttach(new SessionNotFoundError(PTY_ID))
    await vi.advanceTimersByTimeAsync(1_000)

    expect(h.outcomes).toEqual([])
    expect(h.runtime.getPtyLivenessVerdict(PTY_ID)).toBeNull()
    expect(ptyIncarnationById.get(PTY_ID)).toBe('incarnation-2')
    expect(h.runtime.resolveTerminalPane(PANE_KEY).connected).toBe(true)
    expect(h.sendPtyExitToRenderer).not.toHaveBeenCalled()
  })

  it('keeps working when the existing daemon session reattaches successfully', async () => {
    const h = setup('repo::/tmp/loop-worktree')
    vi.spyOn(h.adapter, 'attach').mockResolvedValue({ id: PTY_ID, isReattach: true })

    h.runtime.notePtyEndpointLoss(PTY_ID)
    await vi.advanceTimersByTimeAsync(5_000)

    expect(h.outcomes).toEqual([])
    expect(h.runtime.resolveTerminalPane(PANE_KEY).connected).toBe(true)
    expect(ptyIncarnationById.get(PTY_ID)).toBe('incarnation-1')
    expect(h.sendPtyExitToRenderer).not.toHaveBeenCalled()
  })
})
