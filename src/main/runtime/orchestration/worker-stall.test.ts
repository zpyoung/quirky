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
    start(inTool = false) {
      watch.observe('worker', () =>
        progress === null
          ? null
          : {
              db,
              target: { kind: 'local', dispatch },
              handle: 'worker',
              turnKey: 'turn-1',
              progress,
              inTool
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

  it('distinguishes quiet tool work from an unreadable transcript', async () => {
    vi.useFakeTimers()
    const h = fixture()
    try {
      h.start(true)
      await vi.advanceTimersByTimeAsync(19 * MINUTE)
      expect(listStalledWorkers(h.db, h.run.id)).toEqual([])
      h.setProgress(null)
      await vi.advanceTimersByTimeAsync(5 * MINUTE)
      expect(listStalledWorkers(h.db, h.run.id)).toEqual([])
      h.setProgress(2)
      await vi.advanceTimersByTimeAsync(20 * MINUTE + 30_000)
      expect(listStalledWorkers(h.db, h.run.id)).toMatchObject([{ dispatchId: h.dispatch.id }])
    } finally {
      h.stop()
    }
  })
})
