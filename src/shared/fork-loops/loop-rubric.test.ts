import { describe, expect, it } from 'vitest'
import { LoopRubricSchema, type LoopRubric } from './loop-rubric'

const criterion = {
  id: 'sources',
  name: 'Every claim names a source',
  role: 'mandatory' as const,
  anchors: [
    { score: 0, observable: 'No sources' },
    { score: 1, observable: 'A source for every claim' }
  ],
  passAt: 1,
  evidence: ['text' as const]
}
const RUBRIC: LoopRubric = {
  rubric: { version: 1, id: 'brief', revision: 1, criteria: [criterion], minimumScored: 0 },
  artifacts: [{ id: 'brief', kind: 'text', path: 'docs/brief.md' }],
  maxSamples: 1,
  pairwise: false
}

function problems(value: unknown) {
  const parsed = LoopRubricSchema.safeParse(value)
  return parsed.success ? [] : parsed.error.issues.map(({ path }) => path.join('.'))
}

describe('LoopRubricSchema', () => {
  it.each<[string, unknown, string]>([
    [
      'a lowest-anchor pass',
      { ...RUBRIC, rubric: { ...RUBRIC.rubric, criteria: [{ ...criterion, passAt: 0 }] } },
      'rubric.criteria.0.passAt'
    ],
    [
      'a rubric nothing can fail',
      {
        ...RUBRIC,
        rubric: { ...RUBRIC.rubric, criteria: [{ ...criterion, role: 'preference' }] }
      },
      'rubric'
    ],
    [
      'duplicate criteria',
      { ...RUBRIC, rubric: { ...RUBRIC.rubric, criteria: [criterion, criterion] } },
      'rubric.criteria'
    ],
    [
      'duplicate artifacts',
      { ...RUBRIC, artifacts: [...RUBRIC.artifacts, { id: 'brief', kind: 'diff' }] },
      'artifacts'
    ],
    [
      'evidence that no artifact supplies',
      { ...RUBRIC, artifacts: [{ id: 'changes', kind: 'diff' }] },
      'rubric.criteria.0.evidence'
    ],
    [
      'a path outside the workspace',
      { ...RUBRIC, artifacts: [{ id: 'brief', kind: 'text', path: '../secrets.txt' }] },
      'artifacts.0.path'
    ],
    [
      'a criterion judged on an artifact that is not selected',
      {
        ...RUBRIC,
        rubric: { ...RUBRIC.rubric, criteria: [{ ...criterion, artifacts: ['brief', 'table'] }] }
      },
      'rubric.criteria.0.artifacts'
    ],
    [
      'a criterion judged on an artifact of a kind it does not ask for',
      {
        ...RUBRIC,
        rubric: { ...RUBRIC.rubric, criteria: [{ ...criterion, artifacts: ['changes'] }] },
        artifacts: [...RUBRIC.artifacts, { id: 'changes', kind: 'diff' }]
      },
      'rubric.criteria.0.artifacts'
    ],
    [
      'a criterion whose own artifacts leave out a kind it asks for',
      {
        ...RUBRIC,
        rubric: {
          ...RUBRIC.rubric,
          criteria: [{ ...criterion, evidence: ['text', 'diff'], artifacts: ['brief'] }]
        },
        artifacts: [...RUBRIC.artifacts, { id: 'changes', kind: 'diff' }]
      },
      'rubric.criteria.0.evidence'
    ],
    ['two samples', { ...RUBRIC, maxSamples: 2 }, 'maxSamples'],
    ['blank requirements', { ...RUBRIC, requirements: ' ' }, 'requirements'],
    ['an unknown field', { ...RUBRIC, reference: 'hidden answer' }, '']
  ])('refuses %s', (_name, value, path) => {
    expect(problems(value)).toEqual([path])
  })

  it('refuses a worker-written file as a test report', () => {
    expect(
      problems({
        ...RUBRIC,
        artifacts: [...RUBRIC.artifacts, { id: 'report', kind: 'test-report', path: 'report.txt' }]
      })
    ).toEqual(['artifacts.1'])
  })

  it('counts bytes, not characters, against the 32 KiB limit', () => {
    expect(problems({ ...RUBRIC, requirements: 'x'.repeat(30_000) })).toEqual([])
    expect(problems({ ...RUBRIC, requirements: '\u{1F600}'.repeat(8_200) })).toEqual([''])
  })
})
