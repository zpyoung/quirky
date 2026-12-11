import { describe, expect, it } from 'vitest'
import { readRemovalConditions } from './avatar-removal-conditions'
import { AVATAR_LOCAL_HOST_ID, type AvatarRpcPort } from './avatar-rpc-port'

function portAnswering(answer: () => unknown): AvatarRpcPort {
  return {
    call: async () => answer(),
    isPairedHost: () => false,
    pairedHostIds: () => []
  }
}

function workerRow(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    dispatchId: 'dispatch-1',
    taskId: 'task-1',
    runId: 'run-1',
    workerState: 'running',
    dispatchStatus: 'dispatched',
    agentTerminalHandle: 'term-1',
    terminalState: 'active',
    resource: null,
    projection: { liveness: { verdict: 'live', observedAt: 1, source: 'agent_status' } },
    ...overrides
  }
}

async function stoppedFor(rows: Record<string, unknown>[]): Promise<boolean | undefined> {
  const facts = await readRemovalConditions(
    portAnswering(() => ({ workers: rows })),
    AVATAR_LOCAL_HOST_ID,
    'orchestration.abandon',
    { dispatch: 'dispatch-1' },
    { id: 'dispatch-1', worktreeId: null }
  )
  return facts.stopped
}

describe('the stopped condition of orchestration.abandon', () => {
  it('holds for a worker whose terminal is reclaimable or released', async () => {
    expect(await stoppedFor([workerRow({ terminalState: 'reclaimable' })])).toBe(true)
    expect(await stoppedFor([workerRow({ terminalState: 'released' })])).toBe(true)
  })

  it('holds for a worker that settled', async () => {
    expect(
      await stoppedFor([workerRow({ workerState: 'stopped', terminalState: 'retained' })])
    ).toBe(true)
  })

  it('does not hold for a worker that is still running, whatever its liveness object says', async () => {
    expect(await stoppedFor([workerRow({})])).toBe(false)
    expect(
      await stoppedFor([
        workerRow({
          projection: { liveness: { verdict: 'exited', source: 'worker_stop' } }
        })
      ])
    ).toBe(false)
  })

  it('reads the worker among others by its dispatch id', async () => {
    expect(
      await stoppedFor([
        workerRow({ dispatchId: 'other', terminalState: 'released' }),
        workerRow({})
      ])
    ).toBe(false)
  })

  it('never holds when the worker is missing or the list cannot be read', async () => {
    expect(await stoppedFor([])).not.toBe(true)
    expect(await stoppedFor([{ dispatchId: 'dispatch-1', terminalState: 7 }])).not.toBe(true)
    const failing = await readRemovalConditions(
      portAnswering(() => {
        throw new Error('host unreachable')
      }),
      AVATAR_LOCAL_HOST_ID,
      'orchestration.abandon',
      { dispatch: 'dispatch-1' },
      { id: 'dispatch-1', worktreeId: null }
    )
    expect(failing).toEqual({})
  })
})

describe('watcher removal conditions', () => {
  it.each([
    { enabled: true, terminalAtMs: null, disarmed: false, finished: false },
    { enabled: false, terminalAtMs: null, disarmed: true, finished: false },
    { enabled: false, terminalAtMs: 123, disarmed: true, finished: true }
  ])('reads current enrollment state, not older ledger rows: %j', async (row) => {
    const { enabled, terminalAtMs, disarmed, finished } = row
    const facts = await readRemovalConditions(
      portAnswering(() => ({
        watcher: { entry: { enrollment: { enabled, terminalAtMs } } },
        ledger: { entries: [{ kind: 'terminal' }] }
      })),
      AVATAR_LOCAL_HOST_ID,
      'heimdall.remove',
      {},
      { id: 'watcher-1', worktreeId: null }
    )

    expect(facts).toEqual({ disarmed, finished })
  })
})
