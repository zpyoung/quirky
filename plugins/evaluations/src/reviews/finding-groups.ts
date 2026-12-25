import type { ReviewRubric } from './review-plan'
import type { Finding } from './review-report'

export type KnownDefect = {
  id: string
  path: string
  line: number | null
  severity: Finding['severity']
  expected: string
  observed: string
}
/** `located` is whether the places it names exist in the reviewed code. */
export type ReportedFinding = Finding & { located: boolean }
export type FindingGroup = {
  /** Indexes into the findings, in their order. */
  members: number[]
  /** The defect that a rule can match it to, or null when a person has to decide. */
  defectId: string | null
}

const WORD = /[\p{L}\p{N}]{4,}/gu
const STEM = 5
const COMMON = new Set(
  'about after before being could does from have into only returns should that their then there these this when where which while will with without would'
    .split(' ')
    .map((word) => word.slice(0, STEM))
)
const SAME_OBJECTION = 0.5

function tellingWords(...texts: string[]): Set<string> {
  const stems = (texts.join(' ').toLowerCase().match(WORD) ?? []).map((word) => word.slice(0, STEM))
  return new Set(stems.filter((stem) => !COMMON.has(stem)))
}

const words = ({ expected, observed }: Pick<Finding, 'expected' | 'observed'>) =>
  tellingWords(expected, observed)
const shared = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  [...a].filter((word) => b.has(word)).length

function isNear(
  a: { path: string; line: number | null },
  b: { path: string; line: number | null },
  window: number
): boolean {
  return (
    a.path === b.path && a.line !== null && b.line !== null && Math.abs(a.line - b.line) <= window
  )
}

function matchDefect(
  finding: ReportedFinding,
  defects: readonly KnownDefect[],
  { lineWindow, sharedWords }: ReviewRubric
): string | null {
  const near = finding.located
    ? defects.filter((defect) => isNear(finding, defect, lineWindow))
    : []
  const [only] = near
  // Pointing at the right line for another reason is not a catch, so a person decides.
  return near.length === 1 && only && shared(words(finding), words(only)) >= sharedWords
    ? only.id
    : null
}

function isSameObjection(a: Finding, b: Finding, window: number): boolean {
  const samePlace = isNear(a, b, window) || (a.path === b.path && a.line === b.line)
  const [left, right] = [words(a), words(b)]
  const smaller = Math.min(left.size, right.size)
  return samePlace && smaller > 0 && shared(left, right) / smaller >= SAME_OBJECTION
}

/** Gathers what several reviews of one case say about the same thing, so it is judged once. */
export function groupFindings(
  findings: readonly ReportedFinding[],
  defects: readonly KnownDefect[],
  rubric: ReviewRubric
): FindingGroup[] {
  const groups: FindingGroup[] = []
  for (const [index, finding] of findings.entries()) {
    const defectId = matchDefect(finding, defects, rubric)
    const known = groups.find((group) => {
      const first = findings[group.members[0] ?? 0]
      return defectId !== null || group.defectId !== null
        ? group.defectId === defectId
        : first !== undefined && isSameObjection(first, finding, rubric.lineWindow)
    })
    if (known) {
      known.members.push(index)
    } else {
      groups.push({ members: [index], defectId })
    }
  }
  return groups
}
