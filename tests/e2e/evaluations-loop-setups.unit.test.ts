import { afterEach, expect, it } from 'vitest'
import { compareLoops } from '../../plugins/evaluations/src/loops/loop-cohorts'
import { loopRecordSchema } from '../../plugins/evaluations/src/loops/loop-record'
import { judgedLoop } from '../../plugins/evaluations/src/loops/loop-scenario.fixture'
import { TWO_AGENTS } from '../../src/main/fork-loops/loop-agent-plan.test-support'
import { adaptiveLoop } from '../../src/main/fork-loops/loop-budget.test-support'
import {
  closeHarnessDatabases,
  createHarness
} from '../../src/main/fork-loops/loop-driver.test-support'
import { recordOf } from '../../src/main/fork-loops/loop-history.test-support'
import { raceOf } from '../../src/shared/fork-loops/adaptive-loop.test-fixture'
import type { LoopAgentPlan, LoopCritic } from '../../src/shared/fork-loops/loop-agent-plan'
import type { LoopConfig } from '../../src/shared/fork-loops/loop-types'

afterEach(closeHarnessDatabases)

/** A stopped loop of the real host, as the plugin reads it. */
function loopWith(id: string, config: Partial<LoopConfig>) {
  const h = createHarness({
    config: adaptiveLoop(config),
    loop: { launchOverrides: { model: 'opus' } }
  })
  h.store.updateLoop('loop-1', { state: 'stopped', endedAt: h.state.clock })
  const summary = loopRecordSchema.parse(recordOf(h))
  return judgedLoop(id, {}, () => summary)
}

const own = { agent: 'claude', model: 'opus', effort: null, hint: null } as const
const plan: LoopAgentPlan = { version: 1, exploration: 'keep-going', pool: [], maxChanges: 4 }
const critic: LoopCritic = {
  agent: 'claude',
  model: 'opus',
  artifacts: [{ id: 'diff', kind: 'diff' }],
  maxRounds: 2
}

it('never compares a loop that used agents another way as a plain one', () => {
  const setups: Partial<LoopConfig>[] = [
    {},
    { agents: { ...plan, exploration: 'new-approach' } },
    { agents: { ...plan, critic } },
    { race: raceOf(2, { approaches: [own, own] }) },
    { resetApproval: 'ask' }
  ]
  const compared = compareLoops(
    setups.flatMap((config, index) => [
      loopWith(`${index}-a`, config),
      loopWith(`${index}-b`, config)
    ])
  )
  expect(compared.leftOut).toEqual([])
  expect(compared.groups).toHaveLength(1)
  expect(compared.groups[0]?.policies.map(({ loops }) => loops)).toEqual(setups.map(() => 2))
})

it('leaves out and counts a loop that several agents or models may have worked on', () => {
  const compared = compareLoops([
    loopWith('plain', {}),
    loopWith('rotates', { agents: TWO_AGENTS }),
    loopWith('races', { race: raceOf(2, { approaches: [own, { ...own, model: 'sonnet' }] }) })
  ])
  expect(compared.leftOut).toEqual([{ code: 'model_unknown', count: 2 }])
  expect(compared.groups.flatMap(({ policies }) => policies)).toMatchObject([
    { loops: 1, uncounted: 0 }
  ])
})
