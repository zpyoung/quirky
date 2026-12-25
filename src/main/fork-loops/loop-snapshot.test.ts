import { afterEach, describe, expect, it } from 'vitest'
import { adaptiveLoop } from './loop-budget.test-support'
import { closeHarnessDatabases, createHarness } from './loop-driver.test-support'
import { finishedIterationOf, loopSnapshotOf } from './loop-snapshot'

afterEach(closeHarnessDatabases)

const QUESTION = `Use GITHUB_TOKEN=hunter2 here? ${'It is needed by the deploy step. '.repeat(8)}Yes or no?`

function askedBy(config: Parameters<typeof adaptiveLoop>[0]) {
  const h = createHarness({ config, loop: { state: 'paused', pauseReason: 'agent-decide' } })
  const row = h.store.insertIteration('loop-1', {
    n: 1,
    attempt: 0,
    promptSent: 'go',
    startedAt: 1,
    endedAt: 2,
    endReason: 'settled',
    markers: [{ kind: 'decide', text: QUESTION }]
  })
  return {
    snapshot: loopSnapshotOf(h.row(), { store: h.store, driver: undefined }),
    iteration: finishedIterationOf(row, undefined, h.row().config)
  }
}

describe("a question in the agent's own words", () => {
  it('keeps its end but not its secret on an adaptive loop', () => {
    const { snapshot, iteration } = askedBy(adaptiveLoop())
    for (const text of [snapshot.pendingQuestion?.text, iteration?.markers[0]?.text]) {
      expect(text).not.toContain('hunter2')
      expect(text).toMatch(/^Use GITHUB_TOKEN=.*Yes or no\?$/)
    }
  })

  it('is shown as written on a Standard loop', () => {
    const { snapshot, iteration } = askedBy({})
    expect(snapshot.pendingQuestion?.text).toBe(QUESTION)
    expect(iteration?.markers[0]?.text).toBe(QUESTION)
  })
})
