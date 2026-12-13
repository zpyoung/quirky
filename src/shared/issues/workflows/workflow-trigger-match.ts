import { matchesLocationGlob } from './workflow-location-glob'
import type { IssueMatchFacts } from './workflow-run-types'
import type { IssueCriteria, WorkflowTrigger } from './workflow-types'

const DAY_MS = 86_400_000

function anyLabel(wanted: string[], held: ReadonlySet<string>): boolean {
  return wanted.some((label) => held.has(label.toLowerCase()))
}

/** True when every criterion that is set holds for the facts; an empty criteria set matches everything. */
export function matchesCriteria(criteria: IssueCriteria, facts: IssueMatchFacts): boolean {
  if (criteria.kind && !criteria.kind.includes(facts.kind)) {
    return false
  }
  if (criteria.priority && !criteria.priority.includes(facts.priority)) {
    return false
  }
  if (criteria.status && !criteria.status.includes(facts.status)) {
    return false
  }
  if (criteria.filedBy && !criteria.filedBy.includes(facts.filedBy)) {
    return false
  }
  const labels = new Set(facts.labels.map((label) => label.toLowerCase()))
  if (criteria.labelsAny && !anyLabel(criteria.labelsAny, labels)) {
    return false
  }
  if (criteria.labelsAll && !criteria.labelsAll.every((label) => labels.has(label.toLowerCase()))) {
    return false
  }
  if (criteria.labelsNone && anyLabel(criteria.labelsNone, labels)) {
    return false
  }
  if (criteria.location !== undefined) {
    return facts.locationPath !== null && matchesLocationGlob(criteria.location, facts.locationPath)
  }
  return true
}

/**
 * Whether an issue matches a trigger at `now`: its criteria, plus each time condition that is
 * set. Whether automation-filed issues are accepted is a separate check made by detection.
 */
export function matchesTrigger(
  trigger: WorkflowTrigger,
  facts: IssueMatchFacts,
  now: number
): boolean {
  if (!matchesCriteria(trigger.match, facts)) {
    return false
  }
  if (trigger.untouchedDays !== undefined) {
    if (now - facts.lastExternalTouchAt < trigger.untouchedDays * DAY_MS) {
      return false
    }
  }
  if (trigger.inStatusDays !== undefined) {
    if (now - facts.statusChangedAt < trigger.inStatusDays * DAY_MS) {
      return false
    }
  }
  return true
}
