import type { CriterionResult, RubricAssessment, RubricDefinition } from './rubric-assessment'

const STATUS_NAMES = { pass: 'Met', fail: 'Not met', unknown: 'Not judged' } as const
const ROLE_NAMES = { mandatory: 'required', scored: 'scored', preference: 'optional' } as const
const EVIDENCE_NAMES = {
  text: 'text file',
  diff: 'diff',
  'test-report': 'check output',
  screenshot: 'screenshot'
} as const

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function absentEvidence(result: CriterionResult | undefined): string[] {
  return (result?.missingEvidence ?? [])
    .filter(({ code }) => code === 'not_found')
    .map(({ kind }) => EVIDENCE_NAMES[kind])
}

/**
 * The only text about a judgment that a worker may see: criterion names, statuses, missing evidence
 * and the public anchors. It leaves out the assessor's rationale, citations and scores, so the
 * worker can't write to please the assessor. Null when no criterion that counts is open.
 */
export function loopRubricFeedback(
  rubric: RubricDefinition,
  assessment: RubricAssessment
): string | null {
  const results = new Map(assessment.criteria.map((result) => [result.id, result]))
  const hasOpenCriterion = rubric.criteria.some(
    ({ id, role }) => role !== 'preference' && results.get(id)?.status !== 'pass'
  )
  if (assessment.outcome === 'pass' || !hasOpenCriterion) {
    return null
  }
  // no line starts with rubric text, because an echoed one could parse as a loop marker
  const lines = rubric.criteria.flatMap(({ id, name, role, anchors, passAt }) => {
    const result = results.get(id)
    const status = result?.status ?? 'unknown'
    const absent = absentEvidence(result)
    const target = anchors.find(({ score }) => score === passAt)?.observable
    return [
      `- ${STATUS_NAMES[status]}: ${oneLine(name)} (${ROLE_NAMES[role]})`,
      ...(absent.length > 0 ? [`  Missing evidence: ${absent.join(', ')}`] : []),
      ...(status !== 'pass' && target ? [`  Met when: ${oneLine(target)}`] : [])
    ]
  })
  return ['How your last work was judged:', ...lines].join('\n')
}
