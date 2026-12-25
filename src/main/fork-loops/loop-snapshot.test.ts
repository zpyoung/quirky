import { afterEach, describe, expect, it } from 'vitest'
import { LoopRaceSummarySchema } from '../../shared/fork-loops/loop-race'
import { LoopSnapshotSchema } from '../../shared/fork-loops/loop-types'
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
    snapshot: loopSnapshotOf({
      loop: h.row(),
      store: h.store,
      driver: undefined,
      warnings: undefined
    }),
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

it('shows who works and how the race stands only once there is something to show', () => {
  const h = createHarness({ config: adaptiveLoop() })
  const base = { loop: h.row(), store: h.store, driver: undefined, warnings: undefined }
  const race = { id: 'race-1', revision: 1, state: 'running', workers: { total: 2, working: 1 } }
  const plain = loopSnapshotOf(base)
  expect([Object.hasOwn(plain, 'agents'), Object.hasOwn(plain, 'race')]).toEqual([false, false])
  const shown = loopSnapshotOf({ ...base, race: LoopRaceSummarySchema.parse(race) })
  expect(shown.race).toEqual(race)
  expect(LoopSnapshotSchema.safeParse(shown).success).toBe(true)
})

it('shows the model and effort chosen for an adaptive loop, and nothing else of how it starts', () => {
  const launchOverrides = {
    model: 'opus',
    optionValues: { effort: 'high', permissionMode: 'plan' },
    agentArgs: '--token hunter2'
  }
  const shown = (config: Parameters<typeof adaptiveLoop>[0]) => {
    const h = createHarness({ config, loop: { launchOverrides } })
    return loopSnapshotOf({ loop: h.row(), store: h.store, driver: undefined, warnings: undefined })
  }
  const adaptive = shown(adaptiveLoop())
  expect(adaptive.ownAgent).toEqual({ model: 'opus', effort: 'high' })
  expect(JSON.stringify(adaptive)).not.toContain('hunter2')
  expect(LoopSnapshotSchema.safeParse(adaptive).success).toBe(true)
  expect(shown({})).not.toHaveProperty('ownAgent')
})

it('names every file that kept a worse result from being restored', () => {
  const paths = Array.from({ length: 8 }, (_, index) => `src/components/settings/panel-${index}.ts`)
  const pauseDetail = `1 iteration(s) ended worse than checkpoint 2, but nothing was restored: ${paths
    .map((path) => `${path}: it was also changed outside the loop`)
    .join('; ')}`
  const h = createHarness({
    config: adaptiveLoop(),
    loop: { state: 'paused', pauseReason: 'checkpoint-recovery', pauseDetail }
  })
  const { pauseDetail: shown } = loopSnapshotOf({
    loop: h.row(),
    store: h.store,
    driver: undefined,
    warnings: undefined
  })
  expect(shown).toBe(pauseDetail)
})
