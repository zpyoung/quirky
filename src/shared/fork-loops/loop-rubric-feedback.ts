import type {
  CriterionResult,
  RubricAssessment,
  RubricCriterion,
  RubricDefinition
} from './rubric-assessment'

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

/** A file the user chose as evidence. */
type RubricEvidenceFile = { id: string; kind: 'text' | 'screenshot'; path: string }

function absentEvidence(
  result: CriterionResult | undefined,
  files: readonly RubricEvidenceFile[]
): string[] {
  return (result?.missingEvidence ?? [])
    .filter(({ code }) => code === 'not_found')
    .map(({ kind, artifactId }) => {
      const wanted = files.filter(
        (file) => file.kind === kind && (artifactId === undefined || artifactId === file.id)
      )
      return wanted.length > 0
        ? `${EVIDENCE_NAMES[kind]} ${wanted.map(({ path }) => oneLine(path)).join(', ')}`
        : EVIDENCE_NAMES[kind]
    })
}

const HEADING = 'How your last work was judged:'
// observations keep only the last 4,000 characters, so a longer text would lose its start
export const LOOP_RUBRIC_FEEDBACK_MAX_CHARS = 3_900
const OMISSION_CHARS = 60

function criterionText(
  { name, role, anchors, passAt }: RubricCriterion,
  result: CriterionResult | undefined,
  files: readonly RubricEvidenceFile[]
): string {
  const status = result?.status ?? 'unknown'
  const absent = absentEvidence(result, files)
  const target = anchors.find(({ score }) => score === passAt)?.observable
  // no line starts with rubric text, because an echoed one could parse as a loop marker
  return [
    `- ${STATUS_NAMES[status]}: ${oneLine(name)} (${ROLE_NAMES[role]})`,
    ...(absent.length > 0 ? [`  Missing evidence: ${absent.join(', ')}`] : []),
    ...(status !== 'pass' && target ? [`  Met when: ${oneLine(target)}`] : [])
  ].join('\n')
}

/**
 * The only text about a judgment that a worker may see: criterion names, statuses, missing evidence
 * and the public anchors. It leaves out the assessor's rationale, citations and scores, so the
 * worker can't write to please the assessor. Null when no criterion that counts is open. What
 * doesn't fit is left out whole, open criteria last, and counted.
 */
export function loopRubricFeedback(
  rubric: RubricDefinition,
  assessment: RubricAssessment,
  files: readonly RubricEvidenceFile[] = []
): string | null {
  const results = new Map(assessment.criteria.map((result) => [result.id, result]))
  const entries = rubric.criteria.map((criterion) => {
    const result = results.get(criterion.id)
    return {
      isOpen: criterion.role !== 'preference' && result?.status !== 'pass',
      text: criterionText(criterion, result, files)
    }
  })
  if (assessment.outcome === 'pass' || !entries.some(({ isOpen }) => isOpen)) {
    return null
  }
  const whole = [HEADING, ...entries.map(({ text }) => text)].join('\n')
  if (whole.length <= LOOP_RUBRIC_FEEDBACK_MAX_CHARS) {
    return whole
  }
  const shown = [HEADING]
  let room = LOOP_RUBRIC_FEEDBACK_MAX_CHARS - HEADING.length - OMISSION_CHARS
  for (const { text } of [...entries].sort((a, b) => Number(b.isOpen) - Number(a.isOpen))) {
    room -= text.length + 1
    if (room < 0) {
      break
    }
    shown.push(text)
  }
  return [...shown, `- Not shown here: ${entries.length - shown.length + 1} more criteria`].join(
    '\n'
  )
}

/** Feedback for a judgment that doesn't count, where a met criterion would read as progress. */
export function withoutMetCriteria(feedback: string): string {
  return feedback
    .split('\n')
    .filter((line) => !line.startsWith(`- ${STATUS_NAMES.pass}: `))
    .join('\n')
}
