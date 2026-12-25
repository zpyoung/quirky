// What the recorded results say about each planned check, for exactly the inputs the workspace has
// now. The judging itself is the shared contract's; this only names the outcome for a person.

import type {
  CheckExpectation,
  CheckInput,
  CheckResult
} from '../../../packages/plugin-sdk/check-results'
import { isSameCheckInput } from '../../../packages/plugin-sdk/check-results'
import {
  assessRequiredChecks,
  type RequiredCheckAssessment
} from '../../../shared/required-check-assessment'
import {
  isOpenVerificationItem,
  VERIFICATION_ITEM_LIMIT,
  type VerificationChecklist,
  type VerificationItem
} from '../../../shared/verification-checklist'
import type { CheckPlan, PlannedCheck } from './check-plan'
import type { RequirementCoverage } from './check-plan-inputs'
import { digestOf, type PolicyCheck } from './check-policy'

/** A result with the pages its evidence can be read on. */
export type RecordedCheck = { result: CheckResult; urls: Record<string, string> }

export type CheckBindings = {
  member: CheckExpectation['member']
  input: CheckInput
  /** Covers the list in force and the one in the workspace now. */
  policyDigest: string
  requirementRevision: string | null
  localEnvironment: string
}

const CI_ENVIRONMENT = 'ci:provider'

/** What a run covers: the command, and the files it named. */
function runDigest({ run, ci }: PolicyCheck, files: readonly string[] | null): string | null {
  return files === null ? null : digestOf([run ?? null, ci ?? null, files])
}

/** What a result must match to count for `check` now. */
export function checkExpectation(
  { check, files }: Pick<PlannedCheck, 'check' | 'files'>,
  bindings: CheckBindings,
  attempt: number
): CheckExpectation {
  return {
    version: 1,
    checkId: check.id,
    member: bindings.member,
    input: bindings.input,
    testDigest: runDigest(check, files),
    configDigest: digestOf([check, bindings.policyDigest]),
    environment: check.ci ? CI_ENVIRONMENT : bindings.localEnvironment,
    requirementRevision: bindings.requirementRevision,
    grant: null,
    attempt
  }
}

/** Attempts are counted per input, so a late result for other inputs can't displace this one. */
export function lastAttempt(
  checkId: string,
  input: CheckInput,
  records: readonly RecordedCheck[]
): number {
  return Math.max(
    0,
    ...records
      .filter(({ result }) => result.checkId === checkId && isSameCheckInput(result.input, input))
      .map(({ result }) => result.attempt)
  )
}

type Outcome = Pick<VerificationItem, 'status' | 'reason'>

function outcomeOf(
  { check, files, definitionChanged }: PlannedCheck,
  input: CheckInput,
  { applicability, reasons }: RequiredCheckAssessment
): Outcome {
  const [reason = null, detail = null] = reasons
  if (!check.run && !check.ci) {
    return check.skip
      ? { status: 'skipped', reason: 'skipped_by_repository' }
      : { status: 'unverified', reason: 'no_permitted_check' }
  }
  if (input.kind === 'unavailable') {
    return { status: 'unavailable', reason: input.reason }
  }
  if (reason === 'missing_result') {
    return {
      status: 'unverified',
      reason: files === null ? 'changed_files_unknown' : check.ci ? 'runs_in_ci' : 'not_run'
    }
  }
  if (files === null) {
    return { status: 'unverified', reason: 'changed_files_unknown' }
  }
  if (definitionChanged) {
    return { status: 'unverified', reason: 'check_files_changed' }
  }
  switch (applicability) {
    case 'applies':
      return { status: 'passed', reason: null }
    case 'stale':
      return reasons.length === 1 && reason === 'test_changed'
        ? { status: 'unverified', reason: 'partial_run' }
        : { status: 'stale', reason }
    case 'unavailable':
      return { status: 'unavailable', reason: reason === 'status_unavailable' ? detail : reason }
    case 'not-certifying':
      switch (reason) {
        case 'status_failed':
          return { status: 'failed', reason: detail }
        case 'status_pending':
          return { status: 'pending', reason: detail }
        case 'status_canceled':
          return { status: 'canceled', reason: detail }
        case 'status_skipped':
          return { status: 'skipped', reason: detail }
        default:
          return { status: 'unverified', reason }
      }
  }
}

function newest(records: readonly RecordedCheck[]): RecordedCheck | undefined {
  return records.toSorted(
    (left, right) =>
      Date.parse(right.result.observedAt) - Date.parse(left.result.observedAt) ||
      right.result.attempt - left.result.attempt
  )[0]
}

/** Whether an earlier run on other inputs failed, which is what shows a test catches the bug. */
function failedBefore(records: readonly RecordedCheck[], input: CheckInput): boolean {
  return records.some(
    ({ result }) => result.status === 'failed' && !isSameCheckInput(result.input, input)
  )
}

function checkItem(
  planned: PlannedCheck,
  expected: CheckExpectation,
  records: readonly RecordedCheck[]
): VerificationItem {
  const { check, suggestedBy } = planned
  const own = records.filter(({ result }) => result.checkId === check.id)
  const [assessment] = assessRequiredChecks(
    [expected],
    own.map(({ result }) => result)
  )
  const outcome = assessment
    ? outcomeOf(planned, expected.input, assessment)
    : { status: 'unverified' as const, reason: 'not_run' }
  const about =
    newest(own.filter(({ result }) => isSameCheckInput(result.input, expected.input))) ??
    newest(own)
  return {
    id: `check:${check.id}`,
    title: check.title,
    kind: check.kind,
    ...(check.run ? { runner: 'local' as const } : check.ci ? { runner: 'ci' as const } : {}),
    ...outcome,
    ...(check.skip ? { note: check.skip } : {}),
    evidence: (about?.result.evidence ?? []).slice(0, 4).map(({ id }) => {
      const url = about?.urls[id]
      return { id, ...(url ? { url } : {}) }
    }),
    ...(check.kind === 'tests' && outcome.status === 'passed'
      ? {
          before: failedBefore(own, expected.input)
            ? ('failed' as const)
            : ('not-captured' as const)
        }
      : {}),
    ...(suggestedBy.length > 0 ? { suggestedBy } : {})
  }
}

const WORST_FIRST: readonly VerificationItem['status'][] = [
  'failed',
  'stale',
  'unavailable',
  'canceled',
  'unverified',
  'pending',
  'skipped',
  'passed'
]

/** A behavior is only as verified as the worst of the checks someone tied to it. */
function requirementItems(
  requirements: RequirementCoverage,
  items: readonly VerificationItem[]
): VerificationItem[] {
  if (requirements.coverage === 'none') {
    return []
  }
  return requirements.requirements.map(({ id, title, checks }) => {
    const tied = checks.map((check) => items.find((item) => item.id === `check:${check}`))
    const worst = WORST_FIRST.map((status) => tied.find((item) => item?.status === status)).find(
      (item) => item !== undefined
    )
    return {
      id: `requirement:${id}`,
      title,
      kind: 'requirement',
      evidence: [],
      ...(checks.length === 0
        ? { status: 'unverified' as const, reason: 'no_check_mapped' }
        : tied.includes(undefined)
          ? { status: 'unverified' as const, reason: 'mapped_check_missing' }
          : { status: worst?.status ?? 'unverified', reason: worst?.reason ?? null })
    }
  })
}

export type JudgedChecks = {
  checklist: VerificationChecklist
  /** What each check's result has to match, for readers that judge the results themselves. */
  expectations: CheckExpectation[]
}

function inputId(input: CheckInput): string | null {
  switch (input.kind) {
    case 'git-worktree':
      return input.head
    case 'folder-manifest':
      return input.manifest
    case 'unsaved-buffer':
      return input.buffer
    case 'unavailable':
      return null
  }
}

export function judgeChecks({
  plan,
  bindings,
  requirements,
  records,
  impactKnown,
  now
}: {
  plan: CheckPlan
  bindings: CheckBindings
  requirements: RequirementCoverage
  records: readonly RecordedCheck[]
  impactKnown: boolean
  now: number
}): JudgedChecks {
  const { input } = bindings
  const judged = plan.checks.map((planned) => {
    const attempt = Math.max(1, lastAttempt(planned.check.id, input, records))
    const expected = checkExpectation(planned, bindings, attempt)
    return { expected, item: checkItem(planned, expected, records) }
  })
  const checks = judged.map(({ item }) => item)
  const all = [...requirementItems(requirements, checks), ...plan.gaps, ...checks]
  // What is open matters most, so only what passed is left out first.
  const kept =
    all.length <= VERIFICATION_ITEM_LIMIT
      ? all
      : all
          .toSorted((a, b) => Number(isOpenVerificationItem(b)) - Number(isOpenVerificationItem(a)))
          .slice(0, VERIFICATION_ITEM_LIMIT)
  const said = {
    input: { kind: input.kind, id: inputId(input) },
    impact: impactKnown ? ('known' as const) : ('unknown' as const),
    requirements: {
      coverage: requirements.coverage,
      revision: requirements.coverage === 'none' ? null : requirements.revision
    },
    items: kept,
    omitted: all.length - kept.length,
    openCount: all.filter(isOpenVerificationItem).length
  }
  return {
    checklist: {
      version: 1,
      revision: `list:${digestOf(said).slice(0, 32)}`,
      checkedAt: now,
      ...said
    },
    expectations: judged.map(({ expected }) => expected)
  }
}
