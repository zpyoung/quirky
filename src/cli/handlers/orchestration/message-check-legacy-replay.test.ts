import { beforeEach, expect, it, vi } from 'vitest'
import { ORCHESTRATION_WORKER_TURN_STOP_REPORTS_RUNTIME_CAPABILITY } from '../../../shared/orchestration-runtime-capabilities'
import { printResult } from '../../format'
import { ORCHESTRATION_CHECK_HANDLER } from './message-check-handler'
import { flushOrchestrationStdout } from './runtime-compatibility'

vi.mock('../../format', () => ({ printResult: vi.fn() }))
vi.mock('./runtime-compatibility', () => ({
  resolveCompatibilityCliCommand: () => 'quirky',
  flushOrchestrationStdout: vi.fn(async () => undefined)
}))

const call = vi.fn()
const delivery = 'delivery_1'
const messages = [{ id: 'msg_1', from_handle: 'term_worker', body: 'finished' }]
const onlyCheck = () =>
  ORCHESTRATION_CHECK_HANDLER['orchestration check']({
    flags: new Map([
      ['terminal', 'term_coord'],
      ['run', 'run_1']
    ]),
    client: { call } as never,
    cwd: '/repo',
    json: true
  })

beforeEach(() => {
  call.mockReset()
  vi.mocked(printResult).mockClear()
  vi.mocked(flushOrchestrationStdout).mockClear()
})

it('shows a legacy host’s batch before sending an exact non-consuming acknowledgment', async () => {
  call.mockResolvedValueOnce({ result: { deliveryId: delivery, messages, count: 1 } })
  call.mockResolvedValueOnce({ result: { capabilities: [] } })
  call.mockImplementationOnce(async () => {
    expect(printResult).toHaveBeenCalledOnce()
    expect(flushOrchestrationStdout).toHaveBeenCalledOnce()
    return { result: { acknowledged: delivery, messages: [{ id: 'msg_next' }], count: 1 } }
  })
  await onlyCheck()
  expect(call.mock.calls.map(([method]) => method)).toEqual([
    'orchestration.check',
    'status.get',
    'orchestration.check'
  ])
  expect(call).toHaveBeenLastCalledWith(
    'orchestration.check',
    expect.objectContaining({
      ack: delivery,
      ackOnly: true,
      peek: true,
      unread: false,
      run: 'run_1',
      terminal: 'term_coord'
    })
  )
  expect(printResult).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ result: expect.objectContaining({ messages }) }),
    true,
    expect.any(Function)
  )
})

it.each([true, false])(
  'does not acknowledge a modern host’s batch (receipt flag=%s)',
  async (advertised) => {
    call.mockResolvedValueOnce({
      result: {
        deliveryId: delivery,
        messages,
        count: 1,
        ...(advertised ? { deliveryAcknowledged: true } : {})
      }
    })
    call.mockResolvedValueOnce({
      result: { capabilities: [ORCHESTRATION_WORKER_TURN_STOP_REPORTS_RUNTIME_CAPABILITY] }
    })
    await onlyCheck()
    expect(call.mock.calls.map(([method]) => method)).toEqual(
      advertised ? ['orchestration.check'] : ['orchestration.check', 'status.get']
    )
    expect(flushOrchestrationStdout).not.toHaveBeenCalled()
  }
)
