import { afterEach, expect, it, vi } from 'vitest'
import { readStageWaitStatus } from './stage-wait-status'

afterEach(() => {
  vi.useRealTimers()
})

it('gives up on a status that does not come back', async () => {
  vi.useFakeTimers()
  const decisionStatus = vi.fn(() => new Promise<never>(() => {}))
  const wait = readStageWaitStatus(
    { decisionStatus },
    {
      projectKey: 'folder:notes',
      scopeId: 'scope',
      status: 'running',
      currentStageId: 'discovery',
      stages: { discovery: { decisions: [{ state: 'pending', correlationId: 'corr_1' }] } }
    }
  )

  await vi.advanceTimersByTimeAsync(2_000)

  await expect(wait).resolves.toEqual({
    state: 'unreadable',
    correlationId: 'corr_1',
    reason: 'unreachable'
  })
  expect(decisionStatus).toHaveBeenCalledOnce()
})
