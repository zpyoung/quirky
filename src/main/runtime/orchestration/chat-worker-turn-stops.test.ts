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

function turnEnded(
  sessionId: ReturnType<typeof testQuirkySessionId>,
  outcome: 'failure' | 'cancellation'
): AgentSessionTurnCompletionEvent {
  return {
    type: 'completion',
    completion: {
      scope: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: 'w',
        workspaceKind: 'git-worktree'
      },
      sessionId,
      turnId: `${outcome}-turn`,
      outcome,
      completedAt: Date.now()
    }
  }
}

function startWorker(db: OrchestrationDb, objective: string, sessionUuid: string) {
  const run = db.createRun({ objective, coordinatorHandle: null, coordinatorPaneKey: null })
  const task = db.createTask({ runId: run.id, spec: `${objective} task` })
  const sessionId = testQuirkySessionId(sessionUuid)
  createRootDispatch(db, task.id, formatQuirkySessionAddress(sessionId))
  return { run, sessionId }
}

it('stays quiet for a stopped turn and for a chat that holds no Dispatch', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const worker = startWorker(db, 'work', 'd079ba92-9660-42e4-a736-8598a6343a03')
    const stranger = testQuirkySessionId('0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d')
    const notify = vi.fn()
    const report = chatWorkerTurnStopReporter({
      getDb: () => db,
      isWaitingForMail: () => false,
      notify
    })

    report(turnEnded(worker.sessionId, 'cancellation'), () => undefined)
    report(turnEnded(stranger, 'failure'), () => undefined)

    expect(db.getUnreadRunMailbox(worker.run.id, 10)).toEqual([])
    expect(notify).not.toHaveBeenCalled()
  } finally {
    db.close()
  }
})

it('alerts only the Run that owns the errored worker', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const first = startWorker(db, 'first', 'd079ba92-9660-42e4-a736-8598a6343a03')
    const second = startWorker(db, 'second', '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d')
    const notify = vi.fn()
    const report = chatWorkerTurnStopReporter({
      getDb: () => db,
      isWaitingForMail: () => false,
      notify
    })

    report(turnEnded(first.sessionId, 'failure'), () => undefined)

    expect(db.getUnreadRunMailbox(first.run.id, 10)).toHaveLength(1)
    expect(db.getUnreadRunMailbox(second.run.id, 10)).toEqual([])
    expect(notify).toHaveBeenCalledExactlyOnceWith(`run:${first.run.id}`, 'escalation')
  } finally {
    db.close()
  }
})
