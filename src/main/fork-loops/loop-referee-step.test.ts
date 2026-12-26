import { afterEach, describe, expect, it } from 'vitest'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { adaptiveLoop, budgetOf } from './loop-budget.test-support'
import {
  closeHarnessDatabases,
  createHarness,
  FAIL,
  type Harness
} from './loop-driver.test-support'
import {
  createPlannedLoop,
  launchedAgents,
  type PlannedLoop
} from './loop-planned-driver.test-support'
import {
  createRaceWorld,
  FILES,
  LOOP,
  removeCheckpointDirectories,
  scores,
  scoring
} from './loop-race.test-support'
import { PERSON, serve } from './loop-racing-service.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

const FOLLOWS = { noProgress: false, referee: { version: 1, mode: 'act' } } as const

/** Each turn claims the next of `approaches`, over and over. */
function claiming(h: Pick<Harness, 'steps' | 'state'>, approaches: string[], turns = 20): void {
  for (let turn = 0; turn < turns; turn += 1) {
    h.steps.push(() => ({
      kind: 'settled',
      settledAt: h.state.clock,
      lastAssistantMessage: `LOOP_APPROACH: ${approaches[turn % approaches.length]}\nLOOP_HYPOTHESIS: none`
    }))
  }
}

function followingLoop(config: Partial<LoopConfig> = {}): PlannedLoop {
  const h = createPlannedLoop({ config: { ...FOLLOWS, ...config } })
  claiming(h, ['Rewrite the parser'])
  return h
}

const changes = (h: PlannedLoop): string[] =>
  h.services.agents
    .changes('loop-1')
    .map(({ step, toMember, state }) => `${step} ${toMember} ${state}`)

/** What was advised, and what a veto made of it. */
const advised = (h: Harness): string[] =>
  (h.deps.referee?.records.list('loop-1') ?? []).flatMap(({ record }) =>
    record.recommendation && record.recommendation.action !== 'continue'
      ? [`${record.recommendation.action} ${record.veto?.reason ?? 'taken'}`]
      : []
  )

describe('a loop that acts on advice and has a plan', () => {
  it('takes the simplest step its plan allows each time, and charges a fresh start once', async () => {
    const h = followingLoop({ caps: { maxIterations: 12 } })
    await h.run()
    expect(changes(h)).toEqual(['reset main done', 'new-approach main done', 'rotate second done'])
    expect(launchedAgents(h)).toEqual(['claude', 'codex'])
    // one for the fresh session and one for the second agent's
    expect(budgetOf(h).resets.used).toBe(2)
    expect(advised(h).find((advice) => advice.endsWith('taken'))).toBe('reset taken')
  })

  it('leaves the fresh start to an adaptive handoff, which pays for it alone', async () => {
    const h = followingLoop({
      handoff: { version: 1, policy: 'adaptive' },
      caps: { maxIterations: 4 }
    })
    await h.run()
    expect(advised(h)).toContain('reset taken')
    expect(changes(h)).toEqual([])
    expect(budgetOf(h).resets.used).toBe(1)
  })

  it('never brings in another agent that the plan does not name', async () => {
    const h = followingLoop({
      sessionPolicy: 'fresh',
      agents: { ...TWO_AGENTS, exploration: 'new-approach', pool: [] },
      caps: { maxIterations: 20 }
    })
    await h.run()
    expect(changes(h)).toEqual(['new-approach main done'])
    expect(new Set(launchedAgents(h))).toEqual(new Set(['claude']))
    expect(h.row()).toMatchObject({
      state: 'paused',
      pauseReason: 'no-progress',
      pauseDetail: 'approaches-tried'
    })
  })

  it('takes no step when its plan says to keep going', async () => {
    const h = followingLoop({
      agents: { ...TWO_AGENTS, exploration: 'keep-going' },
      caps: { maxIterations: 6 }
    })
    await h.run()
    expect(changes(h)).toEqual([])
    expect(new Set(advised(h))).toEqual(new Set(['reset unsupported_action']))
    expect(h.row().pauseReason).toBe('cap-iterations')
  })
})

it('gets the same advice without a plan, whatever its agent says it tried', async () => {
  const record = async (approaches: string[]) => {
    const h = createHarness({
      paid: true,
      tree: () => 'same',
      checks: Array(6).fill(FAIL),
      config: adaptiveLoop({ ...FOLLOWS, caps: { maxIterations: 6 } })
    })
    claiming(h, approaches)
    await h.run()
    return h.deps.referee?.records.list('loop-1')
  }
  const claimed = await record(['Rewrite the parser', 'Cache the tokens'])
  expect(claimed).toEqual(await record(['']))
  expect(claimed?.at(-1)?.record).toMatchObject({
    recommendation: { action: 'reset' },
    veto: { reason: 'unsupported_action' }
  })
})

it('races when two approaches take turns and the loop may race', async () => {
  const world = createRaceWorld({
    files: FILES,
    scripts: [scores(98), scores(120)],
    race: { onStall: true },
    config: { adaptive: scoring, ...FOLLOWS }
  })
  const h = serve(world)
  claiming(h, ['Rewrite the parser', 'Cache the tokens'])
  await h.service.resume(LOOP, {}, PERSON)
  await h.until(() => h.row().state === 'paused')

  expect(advised(h)).toEqual(['explore taken'])
  expect(h.raceStore.list(LOOP)).toMatchObject([{ trigger: 'stall', state: 'kept' }])
  expect(h.row()).toMatchObject({
    pauseReason: 'no-progress',
    pauseDetail: expect.stringContaining('alternating approaches')
  })
})
