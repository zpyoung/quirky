import { expect, it } from 'vitest'
import { formatQuirkySessionAddress, isQuirkySessionId } from '../../shared/quirky-session-address'
import { OrchestrationDb } from '../runtime/orchestration/db'
import { reconcileLifecycleMessage } from '../runtime/orchestration/lifecycle-reconciliation'
import { workstreamWorkerExitReported } from './workstream-worker-exit-report'

it('recognizes a helper report delivered only to its creator, without hiding a later unreported exit', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const sessionId = 'claude_01234567_89ab_4cde_8123_456789abcdef'
    if (!isQuirkySessionId(sessionId)) {
      throw new Error('Expected a native chat session ID')
    }
    const address = formatQuirkySessionAddress(sessionId)
    const runId = db.createRun({
      objective: 'workstream',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    }).id
    const creatorTask = db.createTask({ runId, spec: 'lead' })
    const creator = db.createDispatchContext({
      taskId: creatorTask.id,
      assigneeHandle: 'term_lead',
      creator: { kind: 'system' },
      maxDepth: 3
    })
    const startHelper = () => {
      const task = db.createTask({ runId, spec: 'helper' })
      const { dispatch } = db.createStartingWorkerDispatch({
        taskId: task.id,
        creator: { kind: 'terminal', handle: 'term_lead' },
        maxDepth: 3,
        startOptions: {}
      })
      db.prepareStartingWorkerAuthority({
        dispatchId: dispatch.id,
        handle: address,
        paneKey: null,
        processIncarnation: null,
        worktreeId: 'repo::helper',
        setupState: 'not_applicable',
        effects: []
      })
      db.markWorkerDispatchReady(dispatch.id)
      return { taskId: task.id, dispatchId: dispatch.id }
    }
    const first = startHelper()
    const message = db.insertMessage({
      from: address,
      to: `dispatch:${creator.id}`,
      type: 'worker_done',
      subject: 'Helper finished',
      payload: JSON.stringify({ ...first, outcome: 'succeeded' }),
      runId
    })
    const exit = { runId, sessionId, exitedAt: Date.parse(message.created_at) }

    expect(reconcileLifecycleMessage(db, message)).toMatchObject({ action: 'completed' })
    expect(workstreamWorkerExitReported(db, exit)).toBe(true)

    startHelper()
    expect(workstreamWorkerExitReported(db, exit)).toBe(false)
  } finally {
    db.close()
  }
})
