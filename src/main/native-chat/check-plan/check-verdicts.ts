// What the recorded results say about each planned check, for exactly the inputs the workspace has
// now. The judging itself is the shared contract's; this only names the outcome for a person.

import type {
  CheckExpectation,
  CheckInput,
  CheckResult
} from '../../../packages/plugin-sdk/check-results'
import { assessCheckResult, isSameCheckInput } from '../../../packages/plugin-sdk/check-results'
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

export type RecordedCheck = {
  result: CheckResult
  /** The files the run named. */
  files: string[]
  /** The pages its evidence can be read on. */
  urls: Record<string, string>
  /** When the record first said this: CI's answer is read again and again. */
  since?: string
  /** The provider run this CI result came from, when CI named one; the attempt binding of a watch. */
  ciRun?: { runId: string | null; checkRunId: string | null }
}

/** A check that fails on the workspace's present contents, with the result that says so. */
export type StandingFailure<Recorded extends RecordedCheck = RecordedCheck> = {
  check: PolicyCheck
  files: string[]
  recorded: Recorded
}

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
  bindings: CheckBindings
): Omit<CheckExpectation, 'attempt'> {
  return {
    version: 1,
    checkId: check.id,
    member: bindings.member,
    input: bindings.input,
    testDigest: runDigest(check, files),
    configDigest: digestOf([check, bindings.policyDigest]),
    environment: check.ci ? CI_ENVIRONMENT : bindings.localEnvironment,
    requirementRevision: bindings.requirementRevision,
    grant: null
  }
}

/** Attempts are counted per input and files, so a late result for other inputs, or a run on fewer
 *  files, can't displace this one. */
export function lastAttempt(
  run: Pick<CheckExpectation, 'checkId' | 'input' | 'testDigest'>,
  records: readonly RecordedCheck[]
): number {
  return Math.max(
    0,
    ...records
      .filter(
        ({ result }) =>
          result.checkId === run.checkId &&
          result.testDigest === run.testDigest &&
          isSameCheckInput(result.input, run.input)
      )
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
      return reasons.every((each) => each === 'test_changed' || each === 'attempt_superseded') &&
        reason === 'test_changed'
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

function newest<Recorded extends RecordedCheck>(
  records: readonly Recorded[]
): Recorded | undefined {
  return records.toSorted(
    (left, right) =>
      Date.parse(right.result.observedAt) - Date.parse(left.result.observedAt) ||
      right.result.attempt - left.result.attempt
  )[0]
}

/** Whether a run on other inputs failed before `pass`, which is what shows a test catches the bug. */
function failedBefore(records: readonly RecordedCheck[], pass: RecordedCheck): boolean {
  return records.some(
    ({ result }) =>
      result.status === 'failed' &&
      !isSameCheckInput(result.input, pass.result.input) &&
      Date.parse(result.observedAt) < Date.parse(pass.result.observedAt)
  )
}

/** The newest run on each of `files`; the newest of all where runs name none. */
function newestPerFile<Recorded extends RecordedCheck>(
  files: readonly string[],
  ended: readonly Recorded[]
): Recorded[] {
  const latest =
    files.length === 0
      ? [newest(ended)]
      : files.map((file) => newest(ended.filter((run) => run.files.includes(file))))
  return latest.flatMap((run) => run ?? [])
}

/** The failure on a needed file that no later pass covers, whichever files each run named. */
function standingFailure<Recorded extends RecordedCheck>(
  { files }: PlannedCheck,
  expected: CheckExpectation,
  own: readonly Recorded[]
): Recorded | undefined {
  if (files === null) {
    return undefined
  }
  const ended = own.filter(({ result }) => {
    const { testDigest, attempt, status } = result
    return (
      (status === 'passed' || status === 'failed') &&
      ['applies', 'not-certifying'].includes(
        assessCheckResult(result, { ...expected, testDigest, attempt }).applicability
      )
    )
  })
  return newest(newestPerFile(files, ended).filter(({ result }) => result.status === 'failed'))
}

function judgeCheck<Recorded extends RecordedCheck>(
  planned: PlannedCheck,
  binding: Omit<CheckExpectation, 'attempt'>,
  records: readonly Recorded[]
): {
  expected: CheckExpectation
  item: VerificationItem
  /** When the passing run was first observed by the host; null when it cannot be told. */
  passedAt: number | null
  failure: StandingFailure<Recorded> | null
} {
  const { check, suggestedBy } = planned
  const own = records.filter(({ result }) => result.checkId === check.id)
  const results = own.map(({ result }) => result)
  let expected = { ...binding, attempt: Math.max(1, lastAttempt(binding, own)) }
  let [assessment] = assessRequiredChecks([expected], results)
  const failure = standingFailure(planned, expected, own)
  if (failure && assessment?.applicability === 'applies') {
    // A later failure on some of the files withdraws the full pass, for every reader of the results.
    expected = { ...expected, attempt: expected.attempt + 1 }
    ;[assessment] = assessRequiredChecks([expected], results)
  }
  const judged = assessment
    ? outcomeOf(planned, expected.input, assessment)
    : { status: 'unverified' as const, reason: 'not_run' }
  const failed = failure && !planned.definitionChanged && judged.status !== 'pending'
  const outcome = failed ? { status: 'failed' as const, reason: failure.result.reason } : judged
  const pass =
    outcome.status === 'passed'
      ? newest(
          own.filter(
            ({ result }) => assessCheckResult(result, expected).applicability === 'applies'
          )
        )
      : undefined
  const about =
    (failed ? failure : pass) ??
    newest(own.filter(({ result }) => isSameCheckInput(result.input, expected.input))) ??
    newest(own)
  const passedAt =
    outcome.status === 'passed' && pass ? Date.parse(pass.since ?? pass.result.observedAt) : null
  const item: VerificationItem = {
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
    ...(check.kind === 'tests' && pass
      ? { before: failedBefore(own, pass) ? ('failed' as const) : ('not-captured' as const) }
      : {}),
    ...(suggestedBy.length > 0 ? { suggestedBy } : {})
  }
  return {
    expected,
    item,
    passedAt: passedAt !== null && Number.isFinite(passedAt) ? passedAt : null,
    failure:
      outcome.status === 'failed' && about
        ? { check, files: planned.files ?? about.files, recorded: about }
        : null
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

export type JudgedChecks<Recorded extends RecordedCheck = RecordedCheck> = {
  checklist: VerificationChecklist
  failures: StandingFailure<Recorded>[]
  /** What each check's result has to match, for readers that judge the results themselves. */
  expectations: CheckExpectation[]
  /** Per passed item, when its passing run was first observed by the host (epoch ms). Items
   *  whose pass time cannot be told are absent, never stamped with the reading time. */
  passedAt: Record<string, number>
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

export function judgeChecks<Recorded extends RecordedCheck>({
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
  records: readonly Recorded[]
  impactKnown: boolean
  now: number
}): JudgedChecks<Recorded> {
  const { input } = bindings
  const judged = plan.checks.map((planned) =>
    judgeCheck(planned, checkExpectation(planned, bindings), records)
  )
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
  const passedAt: Record<string, number> = {}
  for (const { item, passedAt: at } of judged) {
    if (item.status === 'passed' && at !== null) {
      passedAt[item.id] = at
    }
  }
  if (requirements.coverage !== 'none') {
    for (const requirement of requirements.requirements) {
      const item = checks.find((each) => each.id === `requirement:${requirement.id}`)
      if (item?.status !== 'passed') {
        continue
      }
      const tied = requirement.checks.map((checkId) => passedAt[`check:${checkId}`])
      if (tied.length > 0 && tied.every((at) => at !== undefined)) {
        passedAt[item.id] = Math.min(...tied)
      }
    }
  }
  return {
    checklist: {
      version: 1,
      revision: `list:${digestOf(said).slice(0, 32)}`,
      checkedAt: now,
      ...said
    },
    failures: judged.flatMap(({ failure }) => failure ?? []),
    expectations: judged.map(({ expected }) => expected),
    passedAt
  }
}

/** `input` names the files it ended on when they are the present ones, as a checklist names them. */
export type LastCheckEnd = { passed: boolean; at: number; input: string | null }

/** How a check ended on `present`, which an Undo can take back to older files, or else its last end
 *  on any files. On one input, a failure on a file stands until a later run on that file passes. */
export function lastCheckEnd(
  checkId: string,
  present: CheckInput | null,
  records: readonly RecordedCheck[],
  countsPasses = true
): LastCheckEnd | null {
  const ended = records.filter(
    ({ result }) =>
      result.checkId === checkId &&
      (result.status === 'failed' || (result.status === 'passed' && countsPasses))
  )
  const input = present && inputId(present)
  const here =
    present && input !== null
      ? ended.filter(({ result }) => isSameCheckInput(result.input, present))
      : []
  const latest = newestPerFile([...new Set(here.flatMap(({ files }) => files))], here)
  const last =
    newest(latest.filter(({ result }) => result.status === 'failed')) ??
    newest(latest) ??
    newest(ended)
  return last
    ? {
        passed: last.result.status === 'passed',
        // CI is read again and again, and saying the same isn't news.
        at: Date.parse(last.since ?? last.result.observedAt),
        input: here.length > 0 ? input : null
      }
    : null
}
