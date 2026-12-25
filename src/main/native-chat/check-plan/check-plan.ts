// Which checks a chat's changes need. It only ever picks from the repository's own list, and it
// lists what that list can't cover, so a gap never looks like a pass.

import { isSameCheckInput, type CheckInput } from '../../../packages/plugin-sdk/check-results'
import type { VerificationItem } from '../../../shared/verification-checklist'
import type { CheckSuggestion } from './check-plan-inputs'
import {
  digestOf,
  FILES_PLACEHOLDER,
  matchesAnyGlob,
  type CheckPolicy,
  type PolicyCheck
} from './check-policy'

export type ChangedPath = { path: string; deleted: boolean }

export type PlannedCheck = {
  check: PolicyCheck
  /** The files its run must name; null when they aren't known. Empty for a run that names none. */
  files: string[] | null
  suggestedBy: string[]
  /** The chat changed a file that defines this check. */
  definitionChanged: boolean
}

export type CheckPlan = { checks: PlannedCheck[]; gaps: VerificationItem[] }

type CheckPlanInput = {
  /** The list in force: the one the chat started with. */
  policy: CheckPolicy | null
  /** Whether quirky.yaml's list is still that one. */
  policyChanged: boolean
  currentPolicyDigest: string | null
  /** Null when it can't be told what changed. */
  changed: readonly ChangedPath[] | null
  input: CheckInput
  suggestions: readonly CheckSuggestion[]
}

function namesFiles({ run }: PolicyCheck): boolean {
  return run?.includes(FILES_PLACEHOLDER) === true
}

function gap(
  item: Pick<VerificationItem, 'id' | 'title' | 'kind' | 'status' | 'reason'> &
    Partial<VerificationItem>
): VerificationItem {
  return { evidence: [], ...item }
}

function isOutdated(suggestion: CheckSuggestion, plan: CheckPlanInput): boolean {
  const { input, policyDigest } = suggestion.basis
  return (
    (input !== null && !isSameCheckInput(input, plan.input)) ||
    (policyDigest !== null && policyDigest !== plan.currentPolicyDigest)
  )
}

/** The permitted check a proposal asks for: the one it names, or the one that covers its path. */
function checkFor(suggestion: CheckSuggestion, policy: CheckPolicy | null) {
  return policy?.checks.find(({ id, kind, paths }) =>
    suggestion.checkId !== null
      ? id === suggestion.checkId
      : kind === suggestion.kind &&
        suggestion.path !== null &&
        matchesAnyGlob(suggestion.path, paths)
  )
}

function suggestionGap(
  group: readonly [CheckSuggestion, ...CheckSuggestion[]],
  outdated: boolean
): VerificationItem {
  const [first] = group
  return gap({
    id: `suggested:${digestOf(suggestionSubject(first)).slice(0, 16)}`,
    title: first.title,
    kind: first.kind,
    ...(first.needsLiveFailure
      ? { status: 'unavailable', reason: 'needs_live_failure' }
      : outdated
        ? { status: 'stale', reason: 'suggestion_outdated' }
        : { status: 'unverified', reason: 'no_permitted_check' }),
    suggestedBy: sources(group)
  })
}

function suggestionSubject({ kind, checkId, path, condition }: CheckSuggestion): unknown {
  return [kind, checkId, path, condition]
}

function sources(suggestions: readonly CheckSuggestion[]): string[] {
  return [...new Set(suggestions.map(({ id }) => id))].slice(0, 8)
}

function plannedFiles(
  check: PolicyCheck,
  changed: readonly ChangedPath[] | null,
  suggested: readonly CheckSuggestion[]
): string[] | null {
  if (!namesFiles(check)) {
    return []
  }
  if (changed === null) {
    return null
  }
  const present = changed.filter(({ deleted }) => !deleted).map(({ path }) => path)
  const asked = suggested.flatMap(({ path }) => path ?? [])
  return [...new Set([...present, ...asked])]
    .filter((path) => matchesAnyGlob(path, check.paths))
    .sort()
}

export function planChecks(plan: CheckPlanInput): CheckPlan {
  const { policy, changed } = plan
  const gaps: VerificationItem[] = []
  if (plan.policyChanged || policy?.incomplete) {
    gaps.push(
      gap({
        id: 'policy:list',
        title: 'The repository’s list of checks',
        kind: 'policy',
        status: plan.policyChanged ? 'unverified' : 'unavailable',
        reason: plan.policyChanged ? 'policy_changed' : 'policy_unreadable'
      })
    )
  }

  const asked = new Map<string, CheckSuggestion[]>()
  const unplaced = new Map<string, [CheckSuggestion, ...CheckSuggestion[]]>()
  for (const suggestion of plan.suggestions) {
    const check =
      suggestion.needsLiveFailure || isOutdated(suggestion, plan)
        ? undefined
        : checkFor(suggestion, policy)
    if (check) {
      asked.set(check.id, [...(asked.get(check.id) ?? []), suggestion])
      continue
    }
    const key = JSON.stringify([suggestionSubject(suggestion), suggestion.needsLiveFailure])
    const group = unplaced.get(key)
    if (group) {
      group.push(suggestion)
    } else {
      unplaced.set(key, [suggestion])
    }
  }
  for (const group of unplaced.values()) {
    gaps.push(
      suggestionGap(
        group,
        group.every((each) => isOutdated(each, plan))
      )
    )
  }

  const checks: PlannedCheck[] = []
  for (const check of policy?.checks ?? []) {
    const suggested = asked.get(check.id) ?? []
    const touched =
      changed === null || changed.some(({ path }) => matchesAnyGlob(path, check.paths))
    if (!touched && suggested.length === 0) {
      continue
    }
    const files = plannedFiles(check, changed, suggested)
    // Every file it would name is gone, so there is nothing to run it on.
    if (namesFiles(check) && files?.length === 0) {
      continue
    }
    checks.push({
      check,
      files,
      suggestedBy: sources(suggested),
      definitionChanged: changed?.some(({ path }) => matchesAnyGlob(path, check.config)) ?? false
    })
  }

  const uncovered = (changed ?? []).filter(
    ({ path }) => !policy?.checks.some(({ paths }) => matchesAnyGlob(path, paths))
  )
  if (policy && uncovered.length > 0) {
    gaps.push(
      gap({
        id: 'policy:uncovered-files',
        title:
          uncovered.length === 1
            ? '1 changed file that no check covers'
            : `${uncovered.length} changed files that no check covers`,
        kind: 'policy',
        status: 'unverified',
        reason: 'no_permitted_check'
      })
    )
  }
  return { checks, gaps }
}

/** The planned files when the run named them all, and otherwise only what it did name. */
export function coveredFiles({ checks }: CheckPlan, checkId: string, named: string[]): string[] {
  const planned = checks.find(({ check }) => check.id === checkId)?.files
  return planned?.every((file) => named.includes(file)) ? planned : named
}
