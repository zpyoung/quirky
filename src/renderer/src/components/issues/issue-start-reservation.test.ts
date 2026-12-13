import { beforeEach, describe, expect, it, vi } from 'vitest'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import { IssueStartConflictError, withIssueStartReservation } from './issue-start-reservation'

vi.mock('@/runtime/runtime-rpc-client', () => ({
  callRuntimeRpc: vi.fn(),
  runtimeEnvironmentSupportsCapability: vi.fn()
}))
vi.mock('@/store/slices/issues', () => ({
  issuesClientTarget: () => ({ kind: 'local' })
}))

const CONTEXT = {
  issueId: 'QRK-5',
  issueTarget: { project: 'project:quirky' },
  issueEnvironmentId: undefined
}

function conflict(data: Record<string, unknown>): RuntimeRpcCallError {
  return new RuntimeRpcCallError({
    id: '1',
    ok: false,
    error: { code: 'conflict', message: 'refused', data }
  })
}

beforeEach(() => {
  vi.mocked(callRuntimeRpc).mockReset()
})

describe('withIssueStartReservation', () => {
  it('reserves before launching and hands the reservation id to the launch', async () => {
    vi.mocked(callRuntimeRpc).mockResolvedValueOnce({ reservationId: 'res-1', expiresAt: 10 })
    const launch = vi.fn().mockResolvedValue(undefined)

    await withIssueStartReservation(CONTEXT, launch)

    expect(callRuntimeRpc).toHaveBeenCalledWith({ kind: 'local' }, 'issues.reserveStart', {
      id: 'QRK-5',
      target: { project: 'project:quirky' }
    })
    expect(launch).toHaveBeenCalledWith('res-1')
    expect(callRuntimeRpc).toHaveBeenCalledTimes(1)
  })

  it('releases the reservation when the launch fails and rethrows', async () => {
    vi.mocked(callRuntimeRpc)
      .mockResolvedValueOnce({ reservationId: 'res-1', expiresAt: 10 })
      .mockResolvedValueOnce(undefined)

    await expect(
      withIssueStartReservation(CONTEXT, () => Promise.reject(new Error('launch failed')))
    ).rejects.toThrow('launch failed')

    expect(callRuntimeRpc).toHaveBeenLastCalledWith({ kind: 'local' }, 'issues.releaseStart', {
      reservationId: 'res-1'
    })
  })

  it('never launches when a workflow already works the issue, and names its run', async () => {
    vi.mocked(callRuntimeRpc).mockRejectedValueOnce(
      conflict({ reason: 'workflow_running', runId: 'run-9', workflowName: 'Hot bugs' })
    )
    const launch = vi.fn()

    const failure = await withIssueStartReservation(CONTEXT, launch).catch(
      (error: unknown) => error
    )

    expect(launch).not.toHaveBeenCalled()
    expect(failure).toBeInstanceOf(IssueStartConflictError)
    expect(failure).toMatchObject({
      reason: 'workflow_running',
      runId: 'run-9',
      workflowName: 'Hot bugs'
    })
  })

  it('reports another person starting work as its own conflict', async () => {
    vi.mocked(callRuntimeRpc).mockRejectedValueOnce(conflict({ reason: 'start_in_progress' }))

    const failure = await withIssueStartReservation(CONTEXT, vi.fn()).catch(
      (error: unknown) => error
    )

    expect(failure).toMatchObject({ reason: 'start_in_progress', runId: null })
  })
})
