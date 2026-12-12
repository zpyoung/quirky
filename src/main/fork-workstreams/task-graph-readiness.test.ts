import { describe, expect, it } from 'vitest'
import { newTaskGraphState, newTaskRecord } from './task-graph-model'
import { isMergeable } from './task-graph-readiness'
import { graphConfig, task } from './task-graph-test-fixtures'

describe('isMergeable with checkpoints active', () => {
  const local = task('L', { dependsOn: ['R'] })

  function graphWithDependency(degraded: 'remote-serial' | null) {
    const graph = newTaskGraphState()
    graph.tasks = [task('R'), local]
    graph.records = {
      R: { ...newTaskRecord(), status: 'merged', degraded },
      L: { ...newTaskRecord(), status: 'accepted' }
    }
    return graph
  }

  it('merges a dependent of a completed remote-serial task, which no checkpoint can cover', () => {
    expect(isMergeable(graphWithDependency('remote-serial'), graphConfig(), local)).toBe(true)
  })

  it('still holds a dependent whose git dependency has no closed checkpoint', () => {
    expect(isMergeable(graphWithDependency(null), graphConfig(), local)).toBe(false)
  })
})
