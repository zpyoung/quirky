import { expect, it, vi } from 'vitest'
import type { AgentSessionTurnCompletionEvent } from '../../../shared/agent-session-wire'
import { formatQuirkySessionAddress } from '../../../shared/quirky-session-address'
import { testQuirkySessionId } from '../../../shared/quirky-session-address-test-fixture'
import { chatWorkerTurnStopReporter } from './chat-worker-turn-stops'
import { OrchestrationDb } from './db'
import { createRootDispatch } from './db/root-dispatch-test-fixture'

it('notifies the Run of an errored chat turn once without settling the Dispatch', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.createRun({
      objective: 'work',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const task = db.createTask({ runId: run.id, spec: 'review the change' })
    const sessionId = testQuirkySessionId('d079ba92-9660-42e4-a736-8598a6343a03')
    const worker = formatQuirkySessionAddress(sessionId)
    const dispatch = createRootDispatch(db, task.id, worker)
    const notify = vi.fn()
    const report = chatWorkerTurnStopReporter({
      getDb: () => db,
      isWaitingForMail: () => false,
      notify
    })
    const failure: AgentSessionTurnCompletionEvent = {
      type: 'completion',
      completion: {
        scope: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: 'w',
          workspaceKind: 'git-worktree'
        },
        sessionId,
        turnId: 'failed-turn',
        outcome: 'failure',
        completedAt: Date.now()
      }
    }
    report(failure, () => undefined)
    report(failure, () => undefined)

    expect(db.getUnreadRunMailbox(run.id, 10)).toMatchObject([
      {
        from_handle: worker,
        type: 'escalation',
        subject: 'Worker stopped on an error without reporting'
      }
    ])
    expect(notify).toHaveBeenCalledExactlyOnceWith(`run:${run.id}`, 'escalation')
    expect(db.getActiveDispatchForTerminal(worker)?.id).toBe(dispatch.id)
  } finally {
    db.close()
  }
})
