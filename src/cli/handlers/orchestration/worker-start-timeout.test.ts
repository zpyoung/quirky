import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { printResult } from '../../format'
import { RuntimeClientError, RuntimeRpcFailureError } from '../../runtime-client'
import { ORCHESTRATION_WORKER_LAUNCH_HANDLER } from './worker-launch-handler'

vi.mock('../../format', () => ({ printResult: vi.fn() }))

const call = vi.fn()
const request = '44444444-4444-4444-8444-444444444444'
const receipt = {
  taskId: 'task_1',
  dispatchId: 'ctx_1',
  state: 'ready',
  mutation: { requestId: request, replayed: false },
  hostAddedField: 'preserved'
}

function timeout(requestId: string | undefined = request) {
  return new RuntimeClientError('runtime_timeout', 'The reply was lost.', {
    orchestrationRequestId: requestId,
    originalCommand: ['quirky', 'orchestration', 'worker-start', '--task', 'task_1']
  })
}

function workerStart(flags: [string, string | boolean][] = []) {
  return ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
    flags: new Map([['task', 'task_1'], ['from', 'term_coord'], ['on', 'worker-peer'], ...flags]),
    client: { call, environmentSelector: 'run-home', isRemote: true } as never,
    cwd: '/repo',
    json: true
  })
}

const initialExit = process.exitCode

beforeEach(() => {
  call.mockReset()
  vi.mocked(printResult).mockClear()
  process.exitCode = undefined
})

afterEach(() => {
  process.exitCode = initialExit
})

describe('worker-start lost reply', () => {
  it.each(['ready', 'failed'] as const)(
    'returns the exact completed %s receipt without another start',
    async (state) => {
      const recorded = { ...receipt, state }
      call.mockRejectedValueOnce(timeout()).mockResolvedValueOnce({
        id: 'read',
        ok: true,
        _meta: { runtimeId: 'home' },
        result: {
          requestId: request,
          method: 'orchestration.workerStart',
          state: 'completed',
          receipt: recorded
        }
      })
      await workerStart([['full', true]])
      expect(call.mock.calls.map(([method]) => method)).toEqual([
        'orchestration.workerStart',
        'orchestration.requestShow'
      ])
      expect(call).toHaveBeenLastCalledWith(
        'orchestration.requestShow',
        { request },
        { timeoutMs: 5_000 }
      )
      expect(printResult).toHaveBeenCalledWith(
        expect.objectContaining({ result: recorded }),
        true,
        expect.any(Function)
      )
      expect(process.exitCode).toBe(state === 'failed' ? 1 : undefined)
    }
  )

  it('reports the accepted pending Dispatch and preserves the original failure envelope', async () => {
    call
      .mockRejectedValueOnce(
        new RuntimeRpcFailureError({
          id: 'write',
          ok: false,
          _meta: { runtimeId: 'home' },
          error: {
            code: 'runtime_timeout',
            message: 'The reply was lost.',
            data: { orchestrationRequestId: request }
          }
        })
      )
      .mockResolvedValueOnce({
        result: {
          requestId: request,
          method: 'orchestration.workerStart',
          state: 'pending',
          receipt: { accepted: { dispatchId: receipt.dispatchId } }
        }
      })
    await expect(workerStart()).rejects.toMatchObject({
      message: expect.stringContaining('Quirky accepted worker ctx_1'),
      response: { id: 'write', _meta: { runtimeId: 'home' } },
      data: {
        orchestrationRequestId: request,
        dispatchId: receipt.dispatchId,
        recovery: {
          disposition: 'in_progress',
          queryCommand: [
            expect.any(String),
            'orchestration',
            'worker-show',
            '--dispatch',
            receipt.dispatchId,
            '--environment',
            'run-home',
            '--json'
          ]
        }
      }
    })
    expect(call.mock.calls.map(([method]) => method)).toEqual([
      'orchestration.workerStart',
      'orchestration.requestShow'
    ])
    expect(printResult).not.toHaveBeenCalled()
  })

  it.each([
    { requestId: 'elsewhere' },
    { method: 'orchestration.workerStop' },
    { state: 'absent' },
    { state: 'pending', receipt: { accepted: true } },
    { receipt: { ...receipt, taskId: '' } },
    { receipt: { ...receipt, mutation: { requestId: 'elsewhere' } } }
  ])('keeps the original uncertainty for an unusable lookup: %j', async (overrides) => {
    call.mockRejectedValueOnce(timeout()).mockResolvedValueOnce({
      result: {
        requestId: request,
        method: 'orchestration.workerStart',
        state: 'completed',
        receipt,
        ...overrides
      }
    })
    await expect(workerStart()).rejects.toMatchObject({
      code: 'runtime_timeout',
      data: { recovery: { disposition: 'outcome_unknown' } }
    })
    expect(call.mock.calls.map(([method]) => method)).toEqual([
      'orchestration.workerStart',
      'orchestration.requestShow'
    ])
    expect(printResult).not.toHaveBeenCalled()
  })

  it.each([
    'without a registered request ID',
    'during explicit retry',
    'after a definite refusal'
  ] as const)('does not query or resend %s', async (scenario) => {
    const error =
      scenario === 'without a registered request ID'
        ? timeout('')
        : scenario === 'after a definite refusal'
          ? new RuntimeClientError('task_not_found', 'No task.', {
              orchestrationRequestId: request
            })
          : timeout()
    call.mockRejectedValueOnce(error)
    await expect(
      workerStart(scenario === 'during explicit retry' ? [['retry-request', request]] : [])
    ).rejects.toMatchObject({ code: error.code })
    expect(call.mock.calls.map(([method]) => method)).toEqual(['orchestration.workerStart'])
  })

  it('keeps the original timeout when the read-only lookup fails', async () => {
    call
      .mockRejectedValueOnce(timeout())
      .mockRejectedValueOnce(new RuntimeClientError('method_not_found', 'Old host'))
    await expect(workerStart()).rejects.toMatchObject({
      code: 'runtime_timeout',
      message: expect.stringContaining('The reply was lost.')
    })
    expect(call.mock.calls.map(([method]) => method)).toEqual([
      'orchestration.workerStart',
      'orchestration.requestShow'
    ])
  })
})
