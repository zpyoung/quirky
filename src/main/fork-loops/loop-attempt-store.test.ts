import { afterEach, expect, it } from 'vitest'
import { createLoopAttempt } from '../../shared/fork-loops/loop-attempt'
import { LoopAttemptStore } from './loop-attempt-store'
import { ENDED_LOOP_ITERATIONS_KEPT } from './loop-database'
import { closeHarnessDatabases, createHarness } from './loop-driver.test-support'

afterEach(closeHarnessDatabases)

function attemptAt(n: number) {
  return createLoopAttempt({
    loopId: 'loop-1',
    n,
    attempt: 0,
    scope: { objectiveRevision: '1', queueItemId: null, measureDefinition: '["pnpm test"]' },
    input: { identity: null, parentCheckpoint: null, restored: false, steered: false },
    claimed: { approach: 'clear the cache', hypothesis: null },
    verified: {
      observations: [],
      measurement: null,
      delta: null,
      failureSignature: null,
      treeAfter: null,
      changedPaths: null,
      inScope: null
    },
    activity: 'work',
    time: { startedAt: n, endedAt: n + 1, activeMs: 0, activeMsUnknown: true, externalWaitMs: 0 },
    cost: { micros: null, quality: 'unavailable', operationIds: [] },
    disposition: 'interrupted',
    actionTaken: null,
    evidence: []
  })
}

it('keeps every attempt after its iteration is pruned, and counts the ones left out', () => {
  const { store, database } = createHarness({ loop: { state: 'stopped' } })
  const attempts = new LoopAttemptStore(database)
  const total = ENDED_LOOP_ITERATIONS_KEPT + 3
  for (let n = 1; n <= total; n += 1) {
    store.insertIteration('loop-1', { n, attempt: 0, promptSent: 'p', startedAt: n })
    attempts.save(attemptAt(n), n)
  }
  store.pruneEndedLoopIterations()

  expect(store.listIterations('loop-1')).toHaveLength(ENDED_LOOP_ITERATIONS_KEPT)
  expect(attempts.list('loop-1', 2)).toEqual({
    attempts: [attemptAt(total - 1), attemptAt(total)],
    omitted: total - 2
  })
})
