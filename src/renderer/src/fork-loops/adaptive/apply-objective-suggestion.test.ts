import { expect, it } from 'vitest'
import { maintainObjective } from '../../../../shared/fork-loops/adaptive-loop.test-fixture'
import type { LoopSetupDraft } from '../LoopSetupAdvancedFields'
import { createAgentPlanDraft } from './agent-plan-draft'
import { createAdaptiveDraft, type AdaptiveDraft } from './adaptive-draft-state'
import { createRaceDraft, enableRaceDraft } from './race-draft'
import { applyObjectiveSuggestion, type ObjectiveSuggestion } from './apply-objective-suggestion'

const suggestion: ObjectiveSuggestion = {
  ok: true,
  adaptive: {
    version: 1,
    evidenceScope: 'loop',
    objective: { ...maintainObjective, sampleEveryMinutes: 1 }
  },
  caps: { maxIterations: 500, maxActiveMinutes: 30 },
  notSuggested: []
}

function setup(adaptive: Partial<AdaptiveDraft>): LoopSetupDraft {
  return {
    name: '',
    agent: null,
    preset: 'until-done',
    prompt: 'Keep latency low',
    repeatQueue: false,
    queueItems: [],
    intervalMinutes: '30',
    anchor: 'from-end',
    sessionPolicy: 'continue',
    maxIterations: '10',
    maxActiveMinutes: '',
    maxCostUsd: '',
    checkCommand: '',
    checkTimeoutSeconds: '300',
    checkRunWhen: 'every-iteration',
    evaluatorCondition: '',
    protectedPaths: '',
    handoffPolicy: 'session',
    handoffFiles: '',
    handoffCopies: [],
    noProgress: true,
    checkpointCommits: false,
    askBeforeNext: false,
    resumeAtLimitReset: false,
    referee: 'off',
    adaptive: { ...createAdaptiveDraft(), enabled: true, ...adaptive }
  }
}

it('fills an empty goal and limit, and never raises a limit that is set', () => {
  const { patch, kept } = applyObjectiveSuggestion(setup({}), suggestion, true)
  expect(patch.adaptive).toMatchObject({ goal: 'maintain', metricCommand: 'node latency.mjs' })
  expect(patch.maxActiveMinutes).toBe('30')
  expect(patch).not.toHaveProperty('maxIterations')
  expect(kept).toEqual(['maxIterations'])
})

it('keeps a goal type the user chose when the suggestion has another one', () => {
  const { patch, kept } = applyObjectiveSuggestion(setup({ goal: 'improve' }), suggestion, true)
  expect(patch.adaptive).toMatchObject({ goal: 'improve', metricCommand: '' })
  expect(kept).toContain('goal')
})

it('keeps a sampling interval the user chose before asking', () => {
  const { patch } = applyObjectiveSuggestion(setup({ sampleEveryMinutes: '15' }), suggestion, true)
  expect(patch.adaptive?.sampleEveryMinutes).toBe('15')
})

it('keeps the exploration level, agents and critic the user set up', () => {
  const agents = { ...createAgentPlanDraft(), exploration: 'new-approach' as const }
  const { patch } = applyObjectiveSuggestion(setup({ agents }), suggestion, true)
  expect(patch.adaptive).toMatchObject({ goal: 'maintain', agents })
})

it('leaves the competing approaches a person set up as they are', () => {
  const race = enableRaceDraft(createRaceDraft(), { agent: 'claude' })
  const { patch } = applyObjectiveSuggestion(setup({ race }), suggestion, true)
  expect(patch.adaptive?.race).toEqual(race)
})

it('keeps the recovery, reset approval and budget limits a person set up', () => {
  const chosen = {
    keepOutputs: 'score.txt',
    recovery: 'ask',
    worseIterations: '1',
    asksBeforeReset: true,
    maxResets: '2',
    maxConcurrency: '3'
  } as const
  const { patch } = applyObjectiveSuggestion(setup(chosen), suggestion, true)
  expect(patch.adaptive).toMatchObject({ goal: 'maintain', ...chosen })
})
