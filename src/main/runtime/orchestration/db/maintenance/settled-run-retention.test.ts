import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import {
  deleteExpiredOrchestrationRows,
  EXPIRED_ROW_SWEEPS,
  listRetiredRunCandidates
} from './settled-run-retention'
import { deleteRetiredRun, retireSettledRun, type RunPartyLiveness } from './settled-run-retirement'
import { OrchestrationDbMaintenance } from './orchestration-db-maintenance'

const LONG_AGO = "'2000-01-01 00:00:00'"
const PANE_LEAF = '11111111-1111-4111-8111-111111111111'
const nobodyIsLive: RunPartyLiveness = {
  isLiveHandle: () => false,
  isLivePane: () => false,
  waitedMailboxes: () => []
}

describe('settled Run retention', () => {
  let db: OrchestrationDb | undefined

  afterEach(() => {
    db?.close()
    db = undefined
  })

  function count(sql: string, ...params: string[]): number {
    return Number(db!.db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...params)?.n)
  }

  function ageEveryTimestamp(at = LONG_AGO): void {
    const tables = db!.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((row) => String(row.name))
    for (const table of tables) {
      for (const column of db!.db.prepare(`PRAGMA table_info(${table})`).all()) {
        const name = String(column.name)
        if (name.endsWith('_at')) {
          db!.db.exec(`UPDATE ${table} SET ${name} = ${at} WHERE ${name} IS NOT NULL`)
        }
      }
    }
  }

  function createRunWithWorker(objective: string, workstreamId?: string) {
    db ??= new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective,
      coordinatorHandle: `term_${objective}`,
      coordinatorPaneKey: `tab_${objective}:${PANE_LEAF}`,
      workstreamId
    })
    const task = db.createTask({ spec: 'work', runId: run.id })
    const started = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: { topology: 'current' },
      mutationReceipt: {
        callerFingerprint: 'caller_1',
        requestId: `request_${objective}`,
        method: 'orchestration.workerStart',
        payloadHash: 'hash_1'
      }
    })
    const dispatchId = started.dispatch.id
    db.insertMessage({ runId: run.id, from: 'worker', to: `run:${run.id}`, subject: 'done' })
    db.createQuestion({ runId: run.id, dispatchId, askerHandle: 'worker', question: 'Continue?' })
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources
           (id, origin_dispatch_id, owner_dispatch_id, terminal_handle, ownership_state, release_state)
         VALUES (?, ?, ?, ?, 'released', 'released')`
      )
      .run(`resource_${objective}`, dispatchId, dispatchId, `term_worker_${objective}`)
    return { run, task, dispatchId }
  }

  function settle(runId: string): void {
    db!.db.prepare("UPDATE tasks SET status = 'completed' WHERE run_id = ?").run(runId)
    db!.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE run_id = ?").run(runId)
    db!.db
      .prepare(
        `UPDATE worker_dispatches SET state = 'succeeded'
         WHERE dispatch_id IN (SELECT id FROM dispatch_contexts WHERE run_id = ?)`
      )
      .run(runId)
    db!.db.prepare("UPDATE question_threads SET status = 'answered' WHERE run_id = ?").run(runId)
  }

  it('deletes a settled Run with every row it owns and keeps a live one', () => {
    const settled = createRunWithWorker('settled')
    const live = createRunWithWorker('live')
    settle(settled.run.id)
    ageEveryTimestamp()

    expect(listRetiredRunCandidates(db!, '', 10).candidates).toContain(settled.run.id)
    expect(deleteRetiredRun(db!, live.run.id, nobodyIsLive)).toBe(false)
    expect(deleteRetiredRun(db!, settled.run.id, nobodyIsLive)).toBe(true)

    expect(db!.getRun(settled.run.id)).toBeUndefined()
    expect(count('tasks WHERE run_id = ?', settled.run.id)).toBe(0)
    expect(count('messages WHERE run_id = ?', settled.run.id)).toBe(0)
    expect(count('question_threads WHERE run_id = ?', settled.run.id)).toBe(0)
    expect(count('run_coordinator_handles WHERE run_id = ?', settled.run.id)).toBe(0)
    for (const table of [
      'dispatch_contexts WHERE id = ?',
      'worker_dispatches WHERE dispatch_id = ?',
      'worker_terminal_resources WHERE owner_dispatch_id = ?'
    ]) {
      expect(count(table, settled.dispatchId)).toBe(0)
    }

    expect(db!.getRun(live.run.id)).toBeDefined()
    expect(db!.getTask(live.task.id)).toBeDefined()
    expect(db!.getWorkerDispatch(live.dispatchId)).toBeDefined()
    expect(count('worker_terminal_resources WHERE owner_dispatch_id = ?', live.dispatchId)).toBe(1)
  })

  it('keeps a week of history on the first pass over a database, then a day', async () => {
    const settled = createRunWithWorker('three-days-old')
    settle(settled.run.id)
    ageEveryTimestamp("datetime('now', '-3 days')")
    const maintenance = new OrchestrationDbMaintenance(db!, nobodyIsLive)
    try {
      expect(await maintenance.runNow()).toBe(true)
      expect(db!.getRun(settled.run.id)).toBeDefined()

      expect(await maintenance.runNow()).toBe(true)
      expect(db!.getRun(settled.run.id)).toBeUndefined()
    } finally {
      maintenance.stop()
    }
  })

  it("keeps a Run the runtime retains, such as a workstream liaison's", async () => {
    const liaison = createRunWithWorker('liaison')
    settle(liaison.run.id)
    ageEveryTimestamp()
    const maintenance = new OrchestrationDbMaintenance(db!, nobodyIsLive, {
      isRetainedRun: (runId) => runId === liaison.run.id
    })
    try {
      expect(await maintenance.runNow()).toBe(true)
      expect(db!.getRun(liaison.run.id)).toBeDefined()
    } finally {
      maintenance.stop()
    }
  })

  it('never retires a Run a workstream owns, however long it has been settled', () => {
    const owned = createRunWithWorker('owned', 'workstream_1')
    db!.insertMessage({
      runId: owned.run.id,
      from: 'worker',
      to: `run:${owned.run.id}`,
      subject: 'signal',
      type: 'workstream_signal'
    })
    settle(owned.run.id)
    ageEveryTimestamp()
    const messages = count('messages WHERE run_id = ?', owned.run.id)

    expect(listRetiredRunCandidates(db!, '', 10).candidates).not.toContain(owned.run.id)
    expect(deleteRetiredRun(db!, owned.run.id, nobodyIsLive)).toBe(false)

    expect(db!.getRun(owned.run.id)).toBeDefined()
    expect(count('messages WHERE run_id = ?', owned.run.id)).toBe(messages)
    expect(count('dispatch_contexts WHERE run_id = ?', owned.run.id)).toBe(1)
  })

  it('keeps a settled Run whose coordinator is still live', () => {
    const { run } = createRunWithWorker('coordinated')
    settle(run.id)
    ageEveryTimestamp()

    expect(
      deleteRetiredRun(db!, run.id, {
        ...nobodyIsLive,
        isLiveHandle: (handle) => handle === 'term_coordinated'
      })
    ).toBe(false)
    expect(db!.getRun(run.id)).toBeDefined()
  })

  it('deletes a large settled Run a bounded page at a time, its Run row last', () => {
    const { run } = createRunWithWorker('large')
    for (let n = 0; n < 400; n++) {
      db!.insertMessage({
        runId: run.id,
        from: 'term_large',
        to: `run:${run.id}`,
        subject: `m${n}`
      })
    }
    settle(run.id)
    ageEveryTimestamp()

    // A quit midway leaves the Run, with fewer settled rows, for the next pass to finish.
    const interrupted = retireSettledRun(db!, run.id, nobodyIsLive)
    for (let step = 0; step < 8; step++) {
      expect(interrupted.next().done).toBe(false)
    }
    interrupted.return(false)
    expect(db!.getRun(run.id)).toBeDefined()

    const steps = retireSettledRun(db!, run.id, nobodyIsLive)
    for (;;) {
      const step = steps.next()
      if (step.done) {
        expect(step.value).toBe(true)
        break
      }
      expect(db!.getRun(run.id)).toBeDefined()
    }
    expect(db!.getRun(run.id)).toBeUndefined()
    expect(count('messages WHERE run_id = ?', run.id)).toBe(0)
  })

  it('stops retiring a Run whose coordinator pane comes back between pages', () => {
    const { run } = createRunWithWorker('reattached')
    for (let n = 0; n < 200; n++) {
      db!.insertMessage({ runId: run.id, from: 'worker', to: `run:${run.id}`, subject: `m${n}` })
    }
    settle(run.id)
    ageEveryTimestamp()
    let paneLive = false
    const steps = retireSettledRun(db!, run.id, {
      ...nobodyIsLive,
      isLivePane: (paneKey) => paneLive && paneKey === `tab_reattached:${PANE_LEAF}`
    })
    let step = steps.next()
    while (!step.done && count('messages WHERE run_id = ?', run.id) === 201) {
      step = steps.next()
    }
    paneLive = true
    while (!step.done) {
      step = steps.next()
    }

    expect(step.value).toBe(false)
    expect(db!.getRun(run.id)).toBeDefined()
    expect(count('messages WHERE run_id = ?', run.id)).toBeGreaterThan(0)
  })

  it('keeps a Run when a message arrives between pages', () => {
    const { run } = createRunWithWorker('written')
    for (let n = 0; n < 200; n++) {
      db!.insertMessage({ runId: run.id, from: 'worker', to: `run:${run.id}`, subject: `m${n}` })
    }
    settle(run.id)
    ageEveryTimestamp()
    const steps = retireSettledRun(db!, run.id, nobodyIsLive)
    let step = steps.next()
    while (!step.done && count("worker_terminal_resources WHERE id = 'resource_written'") === 1) {
      step = steps.next()
    }
    db!.insertMessage({ runId: run.id, from: 'worker', to: `run:${run.id}`, subject: 'late' })
    while (!step.done) {
      step = steps.next()
    }

    expect(step.value).toBe(false)
    expect(db!.getRun(run.id)).toBeDefined()
    expect(count("messages WHERE run_id = ? AND subject = 'late'", run.id)).toBe(1)
  })

  it('sweeps worker rows whose Dispatch is gone and keeps those of a live Dispatch', () => {
    const live = createRunWithWorker('live_rows')
    db!.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state) VALUES ('dispatch_gone', 'succeeded')`
      )
      .run()
    ageEveryTimestamp()

    for (let sweep = 0; sweep < EXPIRED_ROW_SWEEPS; sweep++) {
      for (let after: number | null = 0; after !== null;) {
        after = deleteExpiredOrchestrationRows(db!, sweep, after, 2)
      }
    }

    expect(count("worker_dispatches WHERE dispatch_id = 'dispatch_gone'")).toBe(0)
    expect(count('worker_dispatches WHERE dispatch_id = ?', live.dispatchId)).toBe(1)
  })
})
