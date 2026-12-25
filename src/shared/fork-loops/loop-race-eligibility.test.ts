import { describe, expect, it } from 'vitest'
import type { AdaptiveLoopConfig, CompleteObjective, LoopObjective } from './adaptive-objective'
import {
  completeObjective,
  improveObjective,
  maintainObjective,
  raceOf,
  unlabelledObjective
} from './adaptive-loop.test-fixture'
import { LoopRaceConfigSchema } from './loop-race-config'
import {
  raceRefusalFrom,
  raceRefusalText,
  raceStartRefusal,
  type RaceRefusal,
  type RaceRefusalCode,
  type RaceStartFacts
} from './loop-race-eligibility'
import type { LoopRubric } from './loop-rubric'
import type { RubricCriterion } from './rubric-assessment'

const race = raceOf(2)
const goalOf = (objective: LoopObjective): AdaptiveLoopConfig => ({
  version: 1,
  evidenceScope: 'loop',
  objective
})
const withSignals = (required: number, optional: number): CompleteObjective => ({
  kind: 'complete',
  signals: Array.from({ length: required + optional }, (_, index) => ({
    id: `check-${index}`,
    required: index < required,
    runWhen: 'every-iteration' as const,
    probe: { kind: 'command' as const, command: `check ${index}`, timeoutSeconds: 60 }
  }))
})

const READY: RaceStartFacts = {
  config: { adaptive: goalOf(completeObjective), caps: { maxCostUsd: 5 }, race },
  loopState: 'paused',
  isCurrentRevision: true,
  hasOpenRace: false,
  comparison: null,
  host: 'local',
  workspace: 'git-root',
  hasCommit: true,
  submodules: [],
  setupPolicy: 'run-by-default',
  unsavedReason: null,
  effects: [{ kind: 'commit' }],
  copy: null,
  unavailableAgents: [],
  budget: null
}
const comparison = { matchesFirstRace: true, hasOtherWaves: true, applies: false }
const PINNED = { agent: 'claude' as const, model: 'opus', effort: 'high', hint: null }

const configured = (change: Partial<RaceStartFacts['config']>): Partial<RaceStartFacts> => ({
  config: { ...READY.config, ...change }
})

describe('when a race may start', () => {
  it.each<[string, Partial<RaceStartFacts>]>([
    ['checks and only commits so far', {}],
    ['a number', configured({ adaptive: goalOf(improveObjective) })],
    ['sixteen required checks', configured({ adaptive: goalOf(withSignals(16, 4)) })],
    [
      'no cost cap and no cost share',
      configured({ caps: {}, race: raceOf(2, { workerCostUsd: null }) })
    ],
    ['a second run with the same goal and machine', { comparison }],
    [
      'workers that leave a minute for the checks',
      configured({ race: raceOf(4, { waves: 2, workerMinutes: 10, wallMinutes: 21 }) })
    ]
  ])('allows %s', (_, change) => {
    expect(raceStartRefusal({ ...READY, ...change })).toBeNull()
  })

  it.each<[RaceRefusalCode, Partial<RaceStartFacts>]>([
    ['standard-loop', configured({ adaptive: undefined })],
    ['not-set-up', configured({ race: undefined })],
    ['maintain-goal', configured({ adaptive: goalOf(maintainObjective) })],
    ['goal-needs-words', configured({ adaptive: goalOf(unlabelledObjective) })],
    ['too-many-signals', configured({ adaptive: goalOf(withSignals(17, 0)) })],
    ['concurrency', configured({ budget: { maxConcurrency: 1 } })],
    ['share-missing', configured({ race: raceOf(2, { workerCostUsd: null }) })],
    [
      'effort-needs-model',
      configured({ race: { ...raceOf(2), approaches: [PINNED, { ...PINNED, model: null }] } })
    ],
    ['loop-ended', { loopState: 'completed' }],
    ['race-open', { hasOpenRace: true }],
    ['stale-revision', { isCurrentRevision: false }],
    ['remote-host', { host: 'remote' }],
    ['folder-workspace', { workspace: 'folder' }],
    ['folder-workspace', { setupPolicy: null }],
    ['nested-folder', { workspace: 'git-subfolder' }],
    ['no-commit', { hasCommit: false }],
    ['submodules', { submodules: ['vendor/lib'] }],
    ['setup-policy-ask', { setupPolicy: 'ask' }],
    ['start-not-saved', { unsavedReason: 'video.mov is over 5 MB' }],
    ['outside-effects', { effects: [{ kind: 'commit' }, { kind: 'reported' }] }],
    [
      'time-too-short',
      configured({ race: raceOf(4, { waves: 2, workerMinutes: 10, wallMinutes: 20 }) })
    ],
    ['not-comparable', { comparison: { ...comparison, matchesFirstRace: false } }],
    ['comparison-waves', { comparison: { ...comparison, hasOtherWaves: false } }],
    ['comparison-applies', { comparison: { ...comparison, applies: true } }],
    ['copy-expired', { copy: { code: 'copy-expired', detail: '2' } }],
    ['agent-not-eligible', { unavailableAgents: [{ agent: 'codex', reason: 'signed out' }] }],
    ['iterations', { budget: 'iterations-limit' }],
    ['concurrency', { budget: 'concurrency-limit' }],
    ['no-room', { budget: 'final-check-reserve' }],
    ['no-room', { budget: 'usage-unmeasured' }]
  ])('refuses with %s', (code, change) => {
    expect(raceStartRefusal({ ...READY, ...change })?.code).toBe(code)
  })

  it('refuses a rubric goal, whose judge can not compare competing results', () => {
    const sources: RubricCriterion = {
      id: 'sources',
      name: 'Every claim names a source',
      role: 'mandatory',
      anchors: [
        { score: 0, observable: 'A claim has no source' },
        { score: 1, observable: 'Every claim has a source' }
      ],
      passAt: 1,
      evidence: ['text']
    }
    const rubric: LoopRubric = {
      rubric: { version: 1, id: 'brief', revision: 1, criteria: [sources], minimumScored: 0 },
      artifacts: [{ id: 'brief', kind: 'text', path: 'brief.md' }],
      maxSamples: 1,
      pairwise: false
    }
    const objective: CompleteObjective = {
      kind: 'complete',
      signals: [
        {
          id: 'rubric',
          required: true,
          runWhen: 'every-iteration',
          probe: { kind: 'rubric', rubric }
        }
      ]
    }
    expect(
      raceStartRefusal({ ...READY, ...configured({ adaptive: goalOf(objective) }) })?.code
    ).toBe('rubric-goal')
  })

  it('names the files, agent or limit in the way', () => {
    const textOf = (change: Partial<RaceStartFacts>) => {
      const refusal = raceStartRefusal({ ...READY, ...change })
      return refusal && raceRefusalText(refusal)
    }
    expect(textOf({ submodules: ['vendor/lib'] })).toContain('vendor/lib')
    expect(textOf({ unavailableAgents: [{ agent: 'codex', reason: 'signed out' }] })).toContain(
      'codex: signed out'
    )
    expect(textOf(configured({ budget: { maxConcurrency: 1 } }))).toContain('allows 1 at a time')
  })
})

it('needs waves of equal size', () => {
  const isValid = (workers: number, waves: number) =>
    LoopRaceConfigSchema.safeParse(raceOf(workers, { waves })).success
  expect([isValid(4, 2), isValid(3, 3), isValid(3, 1)]).toEqual([true, true, true])
  expect([isValid(3, 2), isValid(2, 4)]).toEqual([false, false])
})

describe('reading a refusal back from a message', () => {
  const texts: RaceRefusal[] = [
    { code: 'not-set-up', detail: null },
    { code: 'standard-loop', detail: null },
    { code: 'too-many-signals', detail: '8' },
    { code: 'submodules', detail: 'vendor/lib' },
    { code: 'start-not-saved', detail: 'a.bin is too large' },
    { code: 'concurrency', detail: '1' },
    { code: 'concurrency', detail: null },
    { code: 'time-too-short', detail: '40' },
    { code: 'agent-not-eligible', detail: 'codex: not signed in' },
    { code: 'stale-revision', detail: null },
    { code: 'copy-withdrawn', detail: '2' },
    { code: 'copy-unconfirmed', detail: '12' },
    { code: 'start-unmeasurable', detail: 'no number was printed' }
  ]
  it.each(texts)('finds $code with its detail', (refusal) => {
    expect(raceRefusalFrom(raceRefusalText(refusal))).toEqual(refusal)
  })

  it('leaves a message alone that is no refusal', () => {
    expect(raceRefusalFrom('The host went away')).toBeNull()
    expect(raceRefusalFrom('')).toBeNull()
  })
})
