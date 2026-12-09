import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from './db/orchestration-db'
import { createRootDispatch } from './db/root-dispatch-test-fixture'
import { copyHelperEscalationToRun, isDispatchReportType } from './dispatch-report-mailbox'

describe('helper reports', () => {
  let db: OrchestrationDb | undefined

  afterEach(() => {
    db?.close()
    db = undefined
  })

  function creatorMailbox(): { runId: string; mailbox: string } {
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'helpers',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab_coord:11111111-1111-4111-8111-111111111111'
    })
    const task = db.createTask({ runId: run.id, spec: 'work' })
    const creator = createRootDispatch(db, task.id, 'term_creator')
    return { runId: run.id, mailbox: `dispatch:${creator.id}` }
  }

  it("files a status copy of a helper's escalation with the Run", () => {
    const { runId, mailbox } = creatorMailbox()
    const escalation = db!.insertMessage({
      runId,
      from: 'term_helper',
      to: mailbox,
      subject: 'blocked on credentials',
      type: 'escalation'
    })

    const copy = copyHelperEscalationToRun(db!, escalation)

    expect(copy).toMatchObject({
      run_id: runId,
      to_handle: `run:${runId}`,
      from_handle: 'term_helper',
      type: 'status',
      payload: JSON.stringify({ copyOf: escalation.id })
    })
    expect(copy?.subject).toContain('blocked on credentials')
  })

  it('copies nothing else, and keeps heartbeats out of the creator mailbox', () => {
    const { runId, mailbox } = creatorMailbox()
    const status = db!.insertMessage({
      runId,
      from: 'term_helper',
      to: mailbox,
      subject: 'halfway'
    })

    expect(copyHelperEscalationToRun(db!, status)).toBeUndefined()
    expect(isDispatchReportType('heartbeat')).toBe(false)
  })
})
