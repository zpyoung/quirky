import { afterEach, expect, it, vi } from 'vitest'
import { reopenSettledWorker } from './worker-follow-up'
import { createOrchestrationWorkerReleaseHarness } from './worker-release.test-support'

const h = createOrchestrationWorkerReleaseHarness()
afterEach(() => h.cleanup())

it('concurrent follow-up sends reuse one retained worker without reopening its completed Task', async () => {
  h.setup()
  const original = await h.startSettledWorker()
  await h.call('orchestration.workerKeepOpen', { paneKey: h.workerPaneKey, keep: true })
  const request = { runtime: h.runtime, from: 'term_coord', dispatchId: original.dispatchId }
  const [first, second] = await Promise.all([
    reopenSettledWorker(request),
    reopenSettledWorker(request)
  ])
  expect(first?.dispatchId).not.toBe(original.dispatchId)
  expect(second).toEqual(first)
  expect(h.db.getTask(original.taskId)?.status).toBe('completed')
  expect(h.db.getWorkerTerminalResourceByOwner(original.dispatchId)).toBeUndefined()
  expect(h.db.getWorkerTerminalResourceByOwner(first!.dispatchId)).toMatchObject({
    terminal_handle: 'term_worker',
    retained_reason: 'user_kept'
  })
  expect(h.runtime.createTerminal).toHaveBeenCalledTimes(1)
  expect(vi.mocked(h.runtime.closeTerminal)).not.toHaveBeenCalled()
})
