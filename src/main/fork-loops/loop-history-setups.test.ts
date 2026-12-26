import { afterEach, describe, expect, it } from 'vitest'
import { raceOf } from '../../shared/fork-loops/adaptive-loop.test-fixture'
import type { LoopAgentPlan } from '../../shared/fork-loops/loop-agent-plan'
import { LoopConfigSchema, type LoopConfig } from '../../shared/fork-loops/loop-types'
import type { LoopRecord } from '../../shared/plugins/loop-history'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { adaptiveLoop } from './loop-budget.test-support'
import { improve } from './loop-checkpoint.test-support'
import { closeHarnessDatabases, createHarness } from './loop-driver.test-support'
import { recordOf } from './loop-history.test-support'
import { createPlannedLoop, editConfig, launchedAgents } from './loop-planned-driver.test-support'

afterEach(closeHarnessDatabases)

const OWN = { agent: 'claude', model: 'opus', effort: null, hint: null } as const
const ALONE: LoopAgentPlan = { version: 1, exploration: 'keep-going', pool: [], maxChanges: 4 }
const CRITIC: LoopAgentPlan['critic'] = {
  agent: 'claude',
  model: 'zz private model',
  artifacts: [{ id: 'diff', kind: 'diff' }],
  maxRounds: 2
}

function setupOf(config: Partial<LoopConfig>): LoopRecord {
  const h = createHarness({ config, loop: { launchOverrides: { model: 'opus' } } })
  return recordOf(h)
}

/** What tells the setups of two loops apart. */
const comparedBy = ({ policy, roles, objective }: LoopRecord) => ({ policy, roles, objective })

describe('the setup of a loop', () => {
  /** A value that differs from the plain loop's, or why the record leaves the setting out. */
  const SETTINGS: { [Name in keyof LoopConfig]-?: LoopConfig[Name] | 'not in the record' } = {
    adaptive: improve,
    agents: { ...ALONE, critic: CRITIC },
    askBeforeNext: true,
    budget: { maxResets: 1 },
    caps: { maxIterations: 9 },
    checkpoints: { version: 1, explorationIterations: 0, recovery: 'ask' },
    done: { evaluator: { condition: 'It works' } },
    handoff: { version: 1, policy: 'clean' },
    pacing: { kind: 'interval', minutes: 5, anchor: 'from-end' },
    race: raceOf(2, { approaches: [OWN, OWN] }),
    referee: { version: 1, mode: 'act' },
    resetApproval: 'ask',
    sessionPolicy: 'fresh',
    checkpointCommits: 'not in the record',
    flowQueries: 'not in the record',
    noProgress: 'not in the record',
    promptSource: 'not in the record',
    protectedPaths: 'not in the record',
    resumeAtLimitReset: 'not in the record'
  }

  it('has every setting, or leaves it out on purpose', () => {
    expect(Object.keys(SETTINGS).toSorted()).toEqual(Object.keys(LoopConfigSchema.shape).toSorted())
    for (const [name, value] of Object.entries(SETTINGS)) {
      if (value !== 'not in the record') {
        const base = name === 'done' ? {} : adaptiveLoop()
        const changed = setupOf({ ...base, [name]: value })
        expect(comparedBy(changed), name).not.toEqual(comparedBy(setupOf(base)))
      }
    }
  })

  it('differs in its limits for each way to use agents, which a plugin from before them reads', () => {
    const limitsWith = (config: Partial<LoopConfig>) => setupOf(adaptiveLoop(config)).policy.limits
    expect(limitsWith({})).toEqual([])
    expect(limitsWith({ agents: { ...ALONE, critic: CRITIC } })).toEqual(['critic-reviews'])
    expect(limitsWith({ agents: { ...ALONE, exploration: 'new-approach' } })).toEqual([
      'agent-changes'
    ])
    expect(limitsWith({ race: raceOf(2) })).toEqual(['races'])
    expect(limitsWith({ resetApproval: 'ask' })).toEqual(['reset-approval'])
  })

  it('says how agents may work, and passes on no text', () => {
    const race = raceOf(2, {
      approaches: [OWN, { ...OWN, hint: 'zz private hint' }],
      onStall: true
    })
    const record = setupOf(
      adaptiveLoop({ agents: { ...ALONE, critic: CRITIC }, race, resetApproval: 'ask' })
    )
    expect(record.policy).toMatchObject({
      agents: {
        exploration: 'keep-going',
        takesTurns: false,
        critic: { agent: 'claude', model: null }
      },
      race: { workers: 2, waves: 1, onStall: true },
      asksBeforeReset: true
    })
    expect(record.roles).toMatchObject({ worker: { model: 'opus' }, otherWorkers: false })
    expect(JSON.stringify(record)).not.toContain('zz private')
  })

  it.each<[string, Partial<LoopConfig>]>([
    ['another agent may take over', { agents: TWO_AGENTS }],
    ['agents take turns', { agents: { ...TWO_AGENTS, exploration: 'keep-going', rotateEvery: 2 } }],
    ['another model may race', { race: raceOf(2, { approaches: [OWN, { ...OWN, model: 'x' }] }) }]
  ])('names no model when %s, also before that happened', (_when, config) => {
    expect(setupOf(adaptiveLoop(config)).roles).toMatchObject({
      worker: { agent: 'claude', model: null },
      otherWorkers: true
    })
  })
})

describe('a loop whose agent changed', () => {
  const loop = { launchOverrides: { model: 'opus' } }

  it('credits no single model, and says which attempts got a new session', async () => {
    const h = createPlannedLoop({ loop, config: { caps: { maxIterations: 13 } } })
    await h.run()
    expect(launchedAgents(h)).toEqual(['claude', 'codex'])
    const record = recordOf(h)
    expect(record.policy.sessionPolicy).toBe('continue')
    const fresh = record.attempts.filter(({ sessionPolicy }) => sessionPolicy === 'fresh')
    const handles = h.prompts.map(({ handle }) => handle)
    expect(fresh.map(({ n }) => n)).toEqual([
      handles.indexOf('term-1') + 1,
      handles.indexOf('term-2') + 1
    ])

    // an ended loop forgets its oldest iterations, and with them who worked in which session
    h.store.updateLoop('loop-1', { state: 'stopped' })
    h.store.pruneEndedLoopIterations(2)
    expect(recordOf(h).attempts.map(({ sessionPolicy }) => sessionPolicy)).toEqual(
      record.attempts.map(({ sessionPolicy }, index, { length }) =>
        index === 0 || index === length - 1 ? sessionPolicy : null
      )
    )

    // the settings may no longer say so
    editConfig(h, { agents: undefined })
    expect(recordOf(h).roles).toMatchObject({
      worker: { agent: 'claude', model: null },
      otherWorkers: true
    })
  })

  it('keeps its model when only the session or the approach changed', async () => {
    const h = createPlannedLoop({
      loop,
      config: { agents: { ...ALONE, exploration: 'new-approach' } }
    })
    await h.run()
    expect(launchedAgents(h)).toEqual(['claude'])
    expect(recordOf(h).roles).toMatchObject({ worker: { model: 'opus' }, otherWorkers: false })
  })
})
