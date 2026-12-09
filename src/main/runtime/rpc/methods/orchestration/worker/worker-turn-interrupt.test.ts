import { afterEach, expect, it, vi } from 'vitest'
import { createOrchestrationWorkerReleaseHarness } from './worker-release.test-support'
import { interruptWorkerTurnAndNudge } from './worker-turn-interrupt'

const h = createOrchestrationWorkerReleaseHarness()
afterEach(() => h.cleanup())

it.each(['none', 'permission-status', 'approval-at-write'] as const)(
  'writes Escape only when the exact worker is still working without a prompt (%s)',
  async (change) => {
    h.setup()
    const { dispatchId } = await h.startWorker()
    const status = vi.spyOn(h.runtime, 'getTerminalAgentStatus').mockResolvedValue({
      handle: 'term_worker',
      isRunningAgent: true,
      status: 'working'
    })
    if (change === 'permission-status') {
      status.mockResolvedValueOnce({
        handle: 'term_worker',
        isRunningAgent: true,
        status: 'working'
      })
      status.mockResolvedValue({
        handle: 'term_worker',
        isRunningAgent: true,
        status: 'permission'
      })
    }
    vi.spyOn(h.runtime, 'readLaunchedAgentForeground').mockResolvedValue('agent')
    vi.spyOn(h.runtime, 'subscribeToTerminalData').mockReturnValue(() => {})
    const held = vi
      .spyOn(h.runtime.terminalWorkerApprovals, 'hasHeldForPane')
      .mockReturnValue(false)
    const written: Array<string | undefined> = []
    vi.spyOn(h.runtime, 'sendTerminal').mockImplementation(async (handle, action, options) => {
      await options.beforeWrite?.('pty-worker')
      if (change === 'approval-at-write') {
        held.mockImplementation(
          (pane, dispatch) => pane === h.workerPaneKey && dispatch === dispatchId
        )
      }
      options.reserveWrite?.('pty-worker')
      written.push(action.text)
      return { handle, accepted: true, bytesWritten: 1 }
    })
    const nudged = h.deferred<void>()
    const nudge = vi.fn(() => nudged.resolve(undefined))
    expect(interruptWorkerTurnAndNudge({ runtime: h.runtime, dispatchId, nudge })).toBe(
      'stop requested'
    )
    await nudged.promise
    expect(written).toEqual(change === 'none' ? ['\x1b'] : [])
    expect(nudge).toHaveBeenCalledOnce()
  }
)
