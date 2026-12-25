import { describe, expect, it } from 'vitest'
import { parseLoopMarkers } from './loop-markers'
import {
  LOOP_RUBRIC_FEEDBACK_MAX_CHARS,
  loopRubricFeedback,
  withoutMetCriteria
} from './loop-rubric-feedback'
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

  it('names only the missing files a criterion is judged on', () => {
    const [sources] = RUBRIC.criteria
    const rubric = { ...RUBRIC, criteria: [{ ...sources!, artifacts: ['brief'] }] }
    const missing = { kind: 'text' as const, text: null, unavailable: 'not_found' }
    const assessment = assessRubric({
      rubric,
      artifacts: [
        { id: 'brief', ...missing },
        { id: 'table', ...missing }
      ],
      samples: [],
      constraints: []
    })
    const shown = loopRubricFeedback(rubric, assessment, [
      { id: 'brief', kind: 'text', path: 'docs/brief.md' },
      { id: 'table', kind: 'text', path: 'docs/table.md' }
    ])
    expect(shown).toContain('Missing evidence: text file docs/brief.md\n')
  })

  it('names a missing screenshot, and no text file in its place', () => {
    const [, error] = RUBRIC.criteria
    const rubric = { ...RUBRIC, criteria: [error!] }
    const assessment = assessRubric({
      rubric,
      artifacts: [{ id: 'shot', kind: 'screenshot', text: null, unavailable: 'not_found' }],
      samples: [],
      constraints: []
    })
    const shown = loopRubricFeedback(rubric, assessment, [
      { id: 'brief', kind: 'text', path: 'brief.md' },
      { id: 'shot', kind: 'screenshot', path: 'shots/error.png' }
    ])
    expect(shown).toContain('Missing evidence: screenshot shots/error.png\n')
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

  it('drops whole criteria, met ones first, when the text would not fit', () => {
    const text = 'x'.repeat(900)
    const criteria = Array.from({ length: 8 }, (_, index) => ({
      ...RUBRIC.criteria[0]!,
      id: `c${index}`,
      name: `Criterion ${index}`,
      anchors: [
        { score: 0, observable: 'Nothing' },
        { score: 2, observable: `${index}${text}` }
      ]
    }))
    const rubric = { ...RUBRIC, criteria }
    const answer = (score: number) => ({ score, evidence: [{ artifactId: 'brief', quote: BRIEF }] })
    const shown =
      loopRubricFeedback(
        rubric,
        assessRubric({
          rubric,
          artifacts: [{ id: 'brief', kind: 'text', text: BRIEF, unavailable: null }],
          samples: [
            Object.fromEntries(criteria.map(({ id }, index) => [id, answer(index === 0 ? 2 : 0)]))
          ],
          constraints: []
        })
      ) ?? ''

    expect(shown.length).toBeLessThanOrEqual(LOOP_RUBRIC_FEEDBACK_MAX_CHARS)
    expect(shown).not.toContain('Criterion 0')
    expect(shown).toContain(`Met when: 1${text}\n`)
    const listed = shown.split('- Not met: ').length - 1
    expect(shown.split('\n').at(-1)).toBe(`- Not shown here: ${8 - listed} more criteria`)
  })

  it('leaves out what was met when the judgment does not count', () => {
    const text = feedback(2, 'not_found') ?? ''

    expect(text).toContain('- Met: Sources')
    expect(withoutMetCriteria(text)).not.toContain('Sources')
    expect(withoutMetCriteria(text)).toContain('- Not judged: LOOP_BLOCKED')
  })
})
