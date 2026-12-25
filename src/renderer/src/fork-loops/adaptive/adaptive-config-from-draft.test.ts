import { expect, it } from 'vitest'
import type { AdaptiveLoopConfig } from '../../../../shared/fork-loops/adaptive-objective'
import type { LoopRubric } from '../../../../shared/fork-loops/loop-rubric'
import { adaptiveConfigFromDraft } from './adaptive-config-from-draft'
import { adaptiveDraftFrom, createAdaptiveDraft, type AdaptiveDraft } from './adaptive-draft-state'
import { rubricDraftOfCriteria } from './rubric-draft'

it('keeps, edits and removes the comparison of an Improve goal', () => {
  const adaptive: AdaptiveLoopConfig = {
    version: 1,
    evidenceScope: 'loop',
    objective: {
      kind: 'improve',
      metric: { command: 'bench', timeoutSeconds: 60, unit: 'ms' },
      direction: 'decrease',
      minimumChange: 5,
      comparison: {
        rubric: {
          version: 1,
          id: 'brief',
          revision: 1,
          criteria: [
            {
              id: 'clear',
              name: 'Clear',
              role: 'mandatory',
              anchors: [
                { score: 0, observable: 'Unclear' },
                { score: 1, observable: 'Clear' }
              ],
              passAt: 1,
              evidence: ['text']
            }
          ],
          minimumScored: 0
        },
        artifacts: [{ id: 'brief', kind: 'text', path: 'brief.md' }],
        maxSamples: 1,
        pairwise: true
      }
    }
  }
  const draft = { ...adaptiveDraftFrom(adaptive, {}), minimumChange: '8' }
  const objectiveOf = (rubric: AdaptiveDraft['rubric']) => {
    const built = adaptiveConfigFromDraft(
      { ...draft, rubric },
      { isQueue: false, stored: { adaptive } }
    )
    return 'errors' in built ? built.errors : built.adaptive.objective
  }
  if (draft.rubric.kind !== 'criteria') {
    throw new Error('the form shows a comparison')
  }
  const [clear] = draft.rubric.criteria

  expect(objectiveOf(draft.rubric)).toEqual({ ...adaptive.objective, minimumChange: 8 })
  expect(objectiveOf(rubricDraftOfCriteria([{ ...clear, name: 'Easy to follow' }]))).toMatchObject({
    comparison: {
      pairwise: true,
      rubric: { id: 'brief', revision: 2, criteria: [{ name: 'Easy to follow' }] }
    }
  })
  const [brief] = clear.evidence
  expect(
    objectiveOf(
      rubricDraftOfCriteria([{ ...clear, evidence: [{ ...brief, source: 'test-report' }] }])
    )
  ).toEqual(new Set(['rubricChecks']))
  expect(objectiveOf({ kind: 'none' })).not.toHaveProperty('comparison')
})

it('keeps a rubric whole when the loop gets another kind of goal', () => {
  const rubric: LoopRubric = {
    rubric: {
      version: 1,
      id: 'brief',
      revision: 4,
      criteria: [
        {
          id: 'clear',
          name: 'Clear',
          role: 'mandatory',
          anchors: [0, 5, 10].map((score) => ({ score, observable: `Looks like ${score}` })),
          passAt: 5,
          evidence: ['diff']
        }
      ],
      minimumScored: 0
    },
    requirements: 'Explain the change',
    artifacts: [{ id: 'changes', kind: 'diff' }],
    maxSamples: 3,
    pairwise: false
  }
  const adaptive: AdaptiveLoopConfig = {
    version: 1,
    evidenceScope: 'loop',
    objective: {
      kind: 'complete',
      signals: [
        {
          id: 'quality',
          required: true,
          runWhen: 'every-iteration',
          probe: { kind: 'rubric', rubric }
        }
      ]
    }
  }
  const draft = { ...adaptiveDraftFrom(adaptive, {}), ...improve }
  expect(adaptiveConfigFromDraft(draft, { isQueue: false, stored: { adaptive } })).toHaveProperty(
    'adaptive.objective.comparison',
    { ...rubric, pairwise: true }
  )
})

const measured = { metricCommand: 'bench', metricUnit: 'ms' }
const improve = { ...measured, goal: 'improve', minimumChange: '5' } as const
const maintain = { ...measured, goal: 'maintain', healthyMax: '200' } as const

it.each<[string, Partial<AdaptiveDraft>, string[]]>([
  ['an empty Complete goal', {}, ['checks']],
  ['an empty Improve goal', { goal: 'improve' }, ['metricCommand', 'metricUnit', 'minimumChange']],
  ['a long unit', { ...improve, metricUnit: 'm'.repeat(41) }, ['metricUnit']],
  ['no agreeing reading', { ...improve, confirmReadings: '0' }, ['confirmReadings']],
  ['too many readings', { ...improve, confirmReadings: '11' }, ['confirmReadings']],
  ['half a reading', { ...improve, confirmReadings: '1.5' }, ['confirmReadings']],
  ['a change of nothing', { ...improve, minimumChange: '0' }, ['minimumChange']],
  ['a change without end', { ...improve, minimumChange: 'Infinity' }, ['minimumChange']],
  ['a target in words', { ...improve, target: 'fast' }, ['target']],
  ['a watch without bounds', { ...maintain, healthyMax: '' }, ['healthy']],
  ['bounds the wrong way round', { ...maintain, healthyMin: '300' }, ['healthy']],
  ['a bound in words', { ...maintain, healthyMin: 'low' }, ['healthy']],
  ['a watch that never samples', { ...maintain, sampleEveryMinutes: '' }, ['sampleEveryMinutes']],
  [
    'a sample every half minute',
    { ...maintain, sampleEveryMinutes: '0.5' },
    ['sampleEveryMinutes']
  ],
  ['too many healthy samples', { ...maintain, recoverySamples: '101' }, ['recoverySamples']],
  [
    'reserves that keep nothing back',
    { ...improve, finalCheckCostUsd: '0', finalCheckMinutes: '-1' },
    ['finalCheckCostUsd', 'finalCheckMinutes']
  ],
  [
    'every wrong field at once',
    { ...maintain, metricUnit: '', healthyMax: 'x', recoverySamples: '0', finalCheckMinutes: 'x' },
    ['metricUnit', 'healthy', 'recoverySamples', 'finalCheckMinutes']
  ]
])('marks the fields of %s', (_name, fields, expected) => {
  const built = adaptiveConfigFromDraft(
    { ...createAdaptiveDraft(), enabled: true, ...fields },
    { isQueue: false, stored: {} }
  )
  expect('errors' in built && [...built.errors].toSorted()).toEqual(expected.toSorted())
})
