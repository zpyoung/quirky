import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from './db'
import { createRootDispatch } from './db/root-dispatch-test-fixture'
import { listStalledWorkers, WorkerStallWatch } from './worker-stall'

const MINUTE = 60_000

function fixture() {
  const db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'Workstream run',
    workstreamId: 'ws1',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const task = db.createTask({ spec: 'Work', runId: run.id })
  const dispatch = createRootDispatch(db, task.id, 'worker')
  const watch = new WorkerStallWatch({
    getDb: () => db,
    notify: () => {},
    isWaitingForMail: () => false
  })
  let progress: number | null = 1
  return {
    db,
    run,
    dispatch,
    start() {
      watch.observe('worker', () =>
        progress === null
          ? null
          : {
              db,
              target: { kind: 'local', dispatch },
              handle: 'worker',
              turnKey: 'turn-1',
              progress
            }
      )
    },
    setProgress(value: number | null) {
      progress = value
    },
    stop() {
      watch.observe('worker', null)
      db.close()
    }
  }
}

afterEach(() => vi.useRealTimers())

describe('worker transcript stall', () => {
  it('requires ten minutes of proven quiet and clears when the transcript advances', async () => {
    vi.useFakeTimers()
    const h = fixture()
    try {
      h.start()
      await vi.advanceTimersByTimeAsync(9 * MINUTE)
      expect(listStalledWorkers(h.db, h.run.id)).toEqual([])
      await vi.advanceTimersByTimeAsync(MINUTE)
      expect(listStalledWorkers(h.db, h.run.id)).toMatchObject([
        { dispatchId: h.dispatch.id, handle: 'worker', quietMinutes: 10 }
      ])
      h.setProgress(2)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(listStalledWorkers(h.db, h.run.id)).toEqual([])
    } finally {
      h.stop()
    }
  })

  it('starts a new quiet window after protected work or an unreadable sample', async () => {
    vi.useFakeTimers()
    const h = fixture()
    try {
      h.start()
      await vi.advanceTimersByTimeAsync(9 * MINUTE)
      h.setProgress(null)
      await vi.advanceTimersByTimeAsync(25 * MINUTE)
      expect(listStalledWorkers(h.db, h.run.id)).toEqual([])
      h.setProgress(1)
      await vi.advanceTimersByTimeAsync(10 * MINUTE)
      expect(listStalledWorkers(h.db, h.run.id)).toEqual([])
      await vi.advanceTimersByTimeAsync(30_000)
      expect(listStalledWorkers(h.db, h.run.id)).toMatchObject([{ dispatchId: h.dispatch.id }])
    } finally {
      h.stop()
    }
  })
})
