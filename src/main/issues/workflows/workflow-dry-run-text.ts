import type { IssueMatchFacts } from '../../../shared/issues/workflows/workflow-run-types'
import { matchesCriteria } from '../../../shared/issues/workflows/workflow-trigger-match'
import type { IssueCriteria, WorkflowStep } from '../../../shared/issues/workflows/workflow-types'

/** 1st, 2nd, 3rd, 4th. */
export function ordinal(position: number): string {
  const lastTwo = position % 100
  if (lastTwo >= 11 && lastTwo <= 13) {
    return `${position}th`
  }
  const suffix = ['th', 'st', 'nd', 'rd'][position % 10] ?? 'th'
  return `${position}${suffix}`
}

function describeCriteria(
  criteria: IssueCriteria,
  facts: IssueMatchFacts
): { text: string; ok: boolean }[] {
  const parts: { text: string; ok: boolean }[] = []
  const check = (text: string, only: IssueCriteria): void => {
    parts.push({ text, ok: matchesCriteria(only, facts) })
  }
  if (criteria.kind) {
    check(`kind is ${criteria.kind.join(' or ')}`, { kind: criteria.kind })
  }
  if (criteria.priority) {
    check(`priority is ${criteria.priority.join(' or ')}`, { priority: criteria.priority })
  }
  if (criteria.status) {
    check(`status is ${criteria.status.join(' or ')}`, { status: criteria.status })
  }
  if (criteria.labelsAny) {
    check(`labelled ${criteria.labelsAny.join(' or ')}`, { labelsAny: criteria.labelsAny })
  }
  if (criteria.labelsAll) {
    check(`labelled ${criteria.labelsAll.join(' and ')}`, { labelsAll: criteria.labelsAll })
  }
  if (criteria.labelsNone) {
    check(`not labelled ${criteria.labelsNone.join(' or ')}`, { labelsNone: criteria.labelsNone })
  }
  if (criteria.filedBy) {
    check(`filed by ${criteria.filedBy.join(' or ')}`, { filedBy: criteria.filedBy })
  }
  if (criteria.location !== undefined) {
    check(`location matches ${criteria.location}`, { location: criteria.location })
  }
  return parts
}

/** Each criterion of a condition with whether the issue meets it, then the branch taken. */
export function explainCondition(
  criteria: IssueCriteria,
  facts: IssueMatchFacts,
  yes: boolean
): string {
  const parts = describeCriteria(criteria, facts)
  const reasons =
    parts.length === 0
      ? 'no criteria'
      : parts.map((part) => `${part.text}: ${part.ok ? 'yes' : 'no'}`).join('; ')
  return `${reasons} → ${yes ? 'Yes' : 'No'}`
}

/** What a wait step waits for, as the Test panel words it. */
export function describeWait(step: Extract<WorkflowStep, { type: 'wait' }>): string {
  switch (step.for) {
    case 'pr_merged':
      return `the pull request to merge, up to ${step.timeout}`
    case 'branch_merged':
      return `the branch to merge, up to ${step.timeout}`
    case 'approval':
      return `your approval, up to ${step.timeout}`
    case 'days':
      return `${step.days ?? 0} days`
  }
}

/** What an issue action step does to the issue, as the Test panel words it. */
export function describeIssueAction(step: Extract<WorkflowStep, { type: 'issue_action' }>): string {
  const parts: string[] = []
  if (step.comment !== undefined) {
    parts.push('comments on the issue')
  }
  if (step.set) {
    const changes = Object.entries(step.set)
      .filter(([, value]) => value !== undefined)
      .map(
        ([field, value]) => `${field} ${Array.isArray(value) ? value.join(', ') : String(value)}`
      )
    parts.push(`changes ${changes.join('; ')}`)
  }
  if (step.file) {
    parts.push(`files a ${step.file.kind} issue "${step.file.title}"`)
  }
  if (step.relate) {
    parts.push('relates the two issues')
  }
  return parts.length > 0 ? parts.join(', ') : 'does nothing to the issue'
}
