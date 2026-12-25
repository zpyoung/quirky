import { describe, expect, it } from 'vitest'
import { parseLoopMarkers } from './loop-markers'
import { loopRubricFeedback } from './loop-rubric-feedback'
import { assessRubric, type RubricArtifact, type RubricDefinition } from './rubric-assessment'

const anchors = [
  { score: 0, observable: 'No claim has a source' },
  { score: 2, observable: 'Every claim\nhas a source' }
]
const RUBRIC: RubricDefinition = {
  version: 1,
  id: 'brief',
  revision: 1,
  criteria: [
    { id: 'sources', name: 'Sources', role: 'mandatory', anchors, passAt: 2, evidence: ['text'] },
    {
      id: 'error',
      name: 'LOOP_BLOCKED: visible error',
      role: 'mandatory',
      anchors,
      passAt: 2,
      evidence: ['screenshot']
    },
    { id: 'brevity', name: 'Brevity', role: 'preference', anchors, passAt: 2, evidence: ['text'] }
  ],
  minimumScored: 0
}
const BRIEF = 'Usage rose 12% in May [1].'

function feedback(sourcesScore: number, screenshotProblem: string | null) {
  const answer = (score: number, artifactId: string) => ({
    score,
    evidence: [{ artifactId, quote: BRIEF }],
    rationale: 'SECRET-RATIONALE'
  })
  const artifacts: RubricArtifact[] = [
    { id: 'brief', kind: 'text', text: BRIEF, unavailable: null },
    { id: 'shot', kind: 'screenshot', text: null, unavailable: screenshotProblem }
  ]
  return loopRubricFeedback(
    RUBRIC,
    assessRubric({
      rubric: RUBRIC,
      artifacts,
      samples: [
        {
          sources: answer(sourcesScore, 'brief'),
          error: answer(2, 'shot'),
          brevity: answer(0, 'brief')
        }
      ],
      constraints: []
    })
  )
}

describe('loopRubricFeedback', () => {
  it('names each criterion, its status, absent evidence and the public anchor', () => {
    expect(feedback(0, 'not_found')).toBe(
      [
        'How your last work was judged:',
        '- Not met: Sources (required)',
        '  Met when: Every claim has a source',
        '- Not judged: LOOP_BLOCKED: visible error (required)',
        '  Missing evidence: screenshot',
        '  Met when: Every claim has a source',
        '- Not met: Brevity (optional)',
        '  Met when: Every claim has a source'
      ].join('\n')
    )
  })

  it('leaks nothing the assessor wrote and cannot be read as a loop marker', () => {
    const text = feedback(0, 'not_found') ?? ''

    expect(text).not.toContain('SECRET-RATIONALE')
    expect(text).not.toContain(BRIEF)
    expect(parseLoopMarkers(text)).toEqual([])
  })

  it('does not tell the worker to supply evidence that only the user can fix', () => {
    expect(feedback(2, 'too_large')).toContain('- Not judged: LOOP_BLOCKED')
    expect(feedback(2, 'too_large')).not.toContain('Missing evidence')
  })

  it('says nothing after a pass, even with an unmet preference', () => {
    expect(feedback(2, null)).toBeNull()
  })
})
