import { expect, it } from 'vitest'
import type { AdaptiveLoopConfig } from '../../../../shared/fork-loops/adaptive-objective'
import { adaptiveConfigFromDraft } from './adaptive-config-from-draft'
import {
  adaptiveDraftFrom,
  createAdaptiveDraft,
  type AdaptiveDraft,
  type RubricCriterionDraft
} from './adaptive-draft-state'

function criterion(key: string, path: string): RubricCriterionDraft {
  return {
    key,
    name: `Judges ${path}`,
    role: 'mandatory',
    passes: 'It is complete.',
    fails: 'It is not.',
    source: 'text',
    path
  }
}

it('reopens a rubric whose criteria read different files in the form that made it', () => {
  const criteria = [criterion('a', 'docs/plan.md'), criterion('b', 'docs/report.md')]
  const draft: AdaptiveDraft = {
    ...createAdaptiveDraft(),
    enabled: true,
    rubric: { kind: 'criteria', criteria }
  }
  const built = adaptiveConfigFromDraft(draft, { isQueue: false, stored: {} })
  if ('errors' in built) {
    throw new Error('the draft is complete')
  }
  expect(adaptiveDraftFrom(built.adaptive, undefined).rubric).toEqual({
    kind: 'criteria',
    criteria: criteria.map((entry, index) => ({ ...entry, key: `criterion-${index + 1}` }))
  })
})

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
  const draft = { ...adaptiveDraftFrom(adaptive, undefined), minimumChange: '8' }
  const objectiveOf = (rubric: AdaptiveDraft['rubric']) => {
    const built = adaptiveConfigFromDraft(
      { ...draft, rubric },
      { isQueue: false, stored: { adaptive } }
    )
    return 'errors' in built ? built.errors : built.adaptive.objective
  }
  if (draft.rubric.kind !== 'criteria') {
    throw new Error('the form shows a plain comparison')
  }
  const [clear] = draft.rubric.criteria

  expect(objectiveOf(draft.rubric)).toEqual({ ...adaptive.objective, minimumChange: 8 })
  expect(
    objectiveOf({ kind: 'criteria', criteria: [{ ...clear, name: 'Easy to follow' }] })
  ).toMatchObject({
    comparison: {
      pairwise: true,
      rubric: { id: 'brief', revision: 2, criteria: [{ name: 'Easy to follow' }] }
    }
  })
  expect(
    objectiveOf({ kind: 'criteria', criteria: [{ ...clear, source: 'test-report' }] })
  ).toEqual(new Set(['rubricChecks']))
  expect(objectiveOf({ kind: 'none' })).not.toHaveProperty('comparison')
})
