import { afterEach, expect, it, vi } from 'vitest'
import { reopenSettledWorker } from './worker-follow-up'
import { createOrchestrationWorkerReleaseHarness } from './worker-release.test-support'

const h = createOrchestrationWorkerReleaseHarness()
afterEach(() => h.cleanup())

function sendFollowUp(dispatchId: string) {
  return h.call('orchestration.send', {
    from: 'term_coord',
    to: `dispatch:${dispatchId}`,
    type: 'dispatch',
    subject: 'Follow-up',
    body: 'Use original history.'
  })
}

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
  await expect(sendFollowUp(original.dispatchId)).resolves.toMatchObject({
    followUpDispatchId: first?.dispatchId
  })
  expect(h.db.getAllMessagesForHandle(`dispatch:${first?.dispatchId}`)).toEqual(
    expect.arrayContaining([expect.objectContaining({ subject: 'Follow-up' })])
  )
  const authority = h.runtime.getOrchestrationDispatchAuthority('term_worker')
  if (!authority) {
    throw new Error('Test worker has no terminal authority')
  }
  vi.mocked(h.runtime.getOrchestrationDispatchAuthority).mockImplementation((handle) =>
    handle === 'term_worker' ? { ...authority, launchTokenHash: 'different-provider-launch' } : null
  )
  await expect(sendFollowUp(original.dispatchId)).rejects.toThrow(
    'not the original retained terminal'
  )
  expect(
    h.db
      .getAllMessagesForHandle(`dispatch:${first?.dispatchId}`)
      .filter((message) => message.subject === 'Follow-up')
  ).toHaveLength(1)
  expect(h.runtime.createTerminal).toHaveBeenCalledTimes(1)
  expect(vi.mocked(h.runtime.closeTerminal)).not.toHaveBeenCalled()
})

it.each(['released', 'retained across a runtime restart'] as const)(
  'does not launch a replacement or accept old Dispatch mail for a PTY worker %s',
  async (scenario) => {
    h.setup()
    const { dispatchId } = await h.startSettledWorker()
    if (scenario === 'released') {
      await expect(
        h.call('orchestration.workerRelease', { dispatch: dispatchId })
      ).resolves.toMatchObject({ state: 'released' })
    } else {
      vi.spyOn(h.runtime, 'getRuntimeId').mockReturnValue('different-runtime')
    }
    vi.mocked(h.runtime.createTerminal).mockClear()
    await expect(sendFollowUp(dispatchId)).rejects.toThrow(
      'original terminal conversation cannot be resumed'
    )
    expect(h.runtime.createTerminal).not.toHaveBeenCalled()
    expect(h.db.getInbox().some((message) => message.subject === 'Follow-up')).toBe(false)
  }
)

it('never starts fresh from an unattached attempt that recorded a launch but no terminal', async () => {
  h.setup()
  const { dispatch } = h.db.createStartingWorkerDispatch({
    taskId: h.db.createTask({ runId: h.activeRunId, spec: 'Former worker task' }).id,
    creator: { kind: 'system' },
    startOptions: { agent: 'codex' },
    maxDepth: 1
  })
  h.db.recordWorkerStage({
    dispatchId: dispatch.id,
    stage: 'terminal_creating',
    worktreeId: 'repo::worktree',
    effects: []
  })
  h.db.failWorkerStart(dispatch.id, 'terminal_create', 'No terminal was assigned')
  await expect(sendFollowUp(dispatch.id)).rejects.toThrow(
    'original terminal conversation cannot be resumed'
  )
  expect(h.runtime.createTerminal).not.toHaveBeenCalled()
  expect(h.db.getInbox().some((message) => message.subject === 'Follow-up')).toBe(false)
})

it('does not redirect old Dispatch mail to an unattached successor after a restart', async () => {
  h.setup()
  const { dispatchId } = await h.startSettledWorker()
  const { dispatch: successor } = h.db.createStartingWorkerDispatch({
    taskRunId: h.activeRunId,
    taskSpec: 'Worker follow-up',
    creator: { kind: 'system' },
    startOptions: { agent: 'codex' },
    followUpOf: dispatchId,
    maxDepth: 1
  })
  await expect(sendFollowUp(dispatchId)).rejects.toThrow('not the original retained terminal')
  expect(h.db.getAllMessagesForHandle(`dispatch:${successor.id}`)).toEqual([])
})
