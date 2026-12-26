import { afterEach, expect, it } from 'vitest'
import type { LoopAgentPlan } from '../../shared/fork-loops/loop-agent-plan'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { adaptiveLoop, TESTS_PASS } from './loop-budget.test-support'
import { editedLoopConfig } from './loop-config-edit'
import {
  closeHarnessDatabases,
  codeOf,
  CONFIG,
  createHarness,
  INPUT
} from './loop-service.test-support'

afterEach(closeHarnessDatabases)

const PLAN: LoopAgentPlan = { version: 1, exploration: 'new-approach', pool: [], maxChanges: 4 }
const GOAL: LoopConfig = { ...CONFIG, ...adaptiveLoop() }

it('refuses a plan it would not act on, and keeps the loop as it was', async () => {
  const { service, store, seed } = createHarness()
  const planned = { ...INPUT, config: { ...GOAL, agents: PLAN } }
  expect(await codeOf(service.create(planned))).toBe('loop_config_unsupported')
  expect(store.listLoops()).toEqual([])

  seed({ config: GOAL })
  const edited = service.edit(
    'loop-seed',
    { agents: PLAN },
    {},
    {
      kind: 'desktop',
      paneKey: null,
      terminalHandle: null
    }
  )
  expect(await codeOf(edited)).toBe('loop_config_unsupported')
  expect(store.listLoops()[0]?.config.agents).toBeUndefined()
})

it('keeps the plan through other edits, and drops it when it is removed or the goal is', () => {
  const planned = { ...GOAL, agents: PLAN }
  expect(editedLoopConfig(planned, { caps: { maxIterations: 3 } }).agents).toEqual(PLAN)
  expect(editedLoopConfig(planned, { adaptive: TESTS_PASS }).agents).toEqual(PLAN)
  expect(editedLoopConfig(planned, { agents: null }).agents).toBeUndefined()
  expect(editedLoopConfig(planned, { adaptive: null }).agents).toBeUndefined()
})
