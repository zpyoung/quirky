import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import { listQuietDispatches, recordDispatchHeartbeatInterval } from './dispatch-heartbeat-interval'

const MINUTE = 60_000

describe('dispatch heartbeat intervals', () => {
  let db: OrchestrationDb | undefined

  afterEach(() => {
    db?.close()
    db = undefined
  })

  // A worker dispatched 20 minutes ago that never sent a heartbeat.
  function quietFor20Minutes(): { runId: string; dispatchId: string } {
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'quiet',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab_coord:11111111-1111-4111-8111-111111111111'
    })
    const task = db.createTask({ runId: run.id, spec: 'work' })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    db.db
      .prepare('UPDATE dispatch_contexts SET dispatched_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 20 * MINUTE).toISOString(), dispatch.id)
    return { runId: run.id, dispatchId: dispatch.id }
  }

  function quietIds(runId: string, currentMinutes: number | null): string[] {
    return listQuietDispatches(db!, { runId, currentMinutes, missedHeartbeats: 3 }).map(
      (dispatch) => dispatch.id
    )
  }

  it('judges a worker by the interval it was briefed with, not the current setting', () => {
    const { runId, dispatchId } = quietFor20Minutes()
    recordDispatchHeartbeatInterval(db!, dispatchId, 10)

    expect(quietIds(runId, 5)).toEqual([])
    expect(quietIds(runId, null)).toEqual([])

    db!.db
      .prepare('UPDATE dispatch_contexts SET dispatched_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 40 * MINUTE).toISOString(), dispatchId)
    expect(listQuietDispatches(db!, { runId, currentMinutes: null, missedHeartbeats: 3 })).toEqual([
      expect.objectContaining({ id: dispatchId, quietMinutes: 30 })
    ])
  })

  it('never reports a worker briefed with heartbeats off', () => {
    const { runId, dispatchId } = quietFor20Minutes()
    recordDispatchHeartbeatInterval(db!, dispatchId, null)

    expect(quietIds(runId, 1)).toEqual([])
  })

  it('falls back to the current setting for a worker briefed before intervals were recorded', () => {
    const { runId, dispatchId } = quietFor20Minutes()

    expect(quietIds(runId, 5)).toEqual([dispatchId])
    expect(quietIds(runId, null)).toEqual([])
  })

  it('forgets the interval with its Dispatch', () => {
    const { dispatchId } = quietFor20Minutes()
    recordDispatchHeartbeatInterval(db!, dispatchId, 10)
    db!.db.prepare('DELETE FROM dispatch_contexts WHERE id = ?').run(dispatchId)

    expect(db!.db.prepare('SELECT COUNT(*) AS n FROM dispatch_heartbeat_intervals').get()?.n).toBe(
      0
    )
  })
})
