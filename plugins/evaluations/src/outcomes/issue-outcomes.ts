import { z } from 'zod'
import { DAY_MS } from '../overview/run-overview'
import type { ObservedCost } from '../pipeline-run-client'
import type { ObservedRun } from '../store/run-observations'
import type { OutcomeRecords } from './outcome-ledger'
import type { OutcomeCharge, OutcomeObservation, TrackedPullRequest } from './outcome-rows'
import { isLiveCharge, PROBLEM_FACTS, type OutcomeRule, type ProblemFact } from './outcome-rule'
import { isLive, type Attribution } from './work-attribution'

export type OutcomeState = 'confirmed' | 'failed' | 'pending' | 'unknown'
export type OutcomeReason =
  | 'stayed-fixed'
  | ProblemFact
  | 'abandoned'
  | 'closed-unmerged'
  | 'checks-failed'
  | 'review-rejected'
  | 'running'
  | 'review-open'
  | 'in-window'
  | 'nothing-delivered'
  | 'delivery-unknown'
  | 'checks-unknown'
  | 'review-unknown'
  | 'follow-up-missing'

/** How far the work got, whatever happened to it afterwards. */
export type DeliveryProgress =
  | 'not-started'
  | 'interrupted'
  | 'working'
  | 'finished'
  | 'verified'
  | 'delivered'
  | 'unknown'

/** One thing that was paid for. Totals add each ID once, however many issues share it. */
export type Charge = { id: string; at: number | null; kind: string; cost: ObservedCost }

export type PullRequestOutcome = {
  key: string
  url: string | null
  title: string | null
  firstSeenAt: number | null
  state: 'open' | 'draft' | 'closed' | 'merged' | null
  mergedAt: number | null
  checks: 'success' | 'failure' | 'pending' | 'neutral' | null
}

type Verdict = 'passed' | 'failed' | 'unknown'

export type IssueOutcome = {
  key: string
  id: string
  namespace: string
  state: OutcomeState
  reason: OutcomeReason
  progress: DeliveryProgress
  checks: Verdict
  review: Verdict
  problems: ProblemFact[]
  /** A problem after the window. It doesn't change the outcome for this window. */
  laterProblem: boolean
  /** The first problem in the window. */
  problemAt: number | null
  firstDeliveredAt: number | null
  /** Runs whose reviews say something about the first delivery. */
  firstDeliveryRunIds: readonly string[]
  /** The last delivery that counts. */
  deliveredAt: number | null
  /** When it was abandoned or its last pull request was closed. Null for a delivered issue. */
  givenUpAt: number | null
  windowEndsAt: number | null
  followedUpAt: number | null
  /** Runs that count, oldest first. */
  runs: ObservedRun[]
  /** Loops that a person linked to it. Whatever came of it may be their work. */
  loops: number
  /** Work after the window. It is shown, but it isn't part of what this delivery cost. */
  laterRuns: number
  laterCharges: Charge[]
  experimentRuns: ObservedRun[]
  /** Runs without a worker have nothing to charge for, so their missing cost isn't a gap. */
  runsWithoutWorker: number
  pullRequests: PullRequestOutcome[]
  charges: Charge[]
  experimentCharges: Charge[]
  minutes: number | null
  taskClass: string | null
  risk: string | null
  startedAt: number | null
}

const pullRequestState = z.enum(['open', 'draft', 'closed', 'merged'])
const checksState = z.enum(['success', 'failure', 'pending', 'neutral'])
const reviewDetail = z.object({
  stageId: z.string(),
  member: z.string(),
  commit: z.string().nullable(),
  round: z.number().nullable(),
  independent: z.boolean()
})

export const isProblem = (fact: string): fact is ProblemFact =>
  PROBLEM_FACTS.some((problem) => problem === fact)
const earliest = (times: number[]): number | null => (times.length > 0 ? Math.min(...times) : null)
export const chargeCost = ({ currency, micros }: OutcomeCharge): ObservedCost => ({
  currency,
  micros,
  quality: micros === null ? 'unavailable' : 'reported'
})

export const hadNoWorker = (facts: readonly OutcomeObservation[]): boolean =>
  facts.findLast(({ fact }) => fact === 'worker')?.value === 'none'

/** Nothing for a run that no agent ever started in, unless Pipelines gives it a cost all the same. */
export function runCharge(run: ObservedRun, facts: readonly OutcomeObservation[]): Charge[] {
  return run.cost.micros === null && hadNoWorker(facts)
    ? []
    : [
        {
          id: `run:${run.runId}`,
          at: run.startedMs,
          kind: 'run',
          // It may still spend more, so its cost so far is not all of it.
          cost: run.status === 'running' ? { ...run.cost, quality: 'partial' } : run.cost
        }
      ]
}

/** What was charged to the issues themselves. A charge that is part of a run's own cost is left out. */
export function operationCharges(
  { charges, runChargeIds }: Pick<OutcomeRecords, 'charges' | 'runChargeIds'>,
  issueKeys: readonly string[]
) {
  return charges
    .filter(
      ({ issueKey, operationId }) => issueKeys.includes(issueKey) && !runChargeIds.has(operationId)
    )
    .map((charge) => ({
      id: `operation:${charge.operationId}`,
      at: charge.occurredAt,
      kind: charge.kind,
      cost: chargeCost(charge)
    }))
}

/** Null when nobody recorded any. */
export function humanMinutes(facts: readonly OutcomeObservation[]): number | null {
  const recorded = facts.filter(({ fact }) => fact === 'human-minutes')
  return recorded.length === 0 ? null : recorded.reduce((sum, { value }) => sum + Number(value), 0)
}

type SubjectFacts = ReadonlyMap<string, readonly OutcomeObservation[]>

export function factsBySubject(observations: readonly OutcomeObservation[]): SubjectFacts {
  const subjects = new Map<string, OutcomeObservation[]>()
  for (const observation of observations) {
    const key = `${observation.subject.kind}\0${observation.subject.key}`
    const known = subjects.get(key)
    if (known) {
      known.push(observation)
    } else {
      subjects.set(key, [observation])
    }
  }
  return subjects
}

export function pullRequestOutcome(
  key: string,
  pr: TrackedPullRequest | undefined,
  facts: readonly OutcomeObservation[]
): PullRequestOutcome {
  const states = facts.filter(({ fact }) => fact === 'state')
  const mergedAt = earliest(
    states.filter(({ value }) => value === 'merged').map(({ occurredAt }) => occurredAt)
  )
  const state = pullRequestState.safeParse(states.at(-1)?.value)
  const checks = checksState.safeParse(facts.findLast(({ fact }) => fact === 'checks')?.value)
  return {
    key,
    url: pr?.url ?? null,
    title: pr?.title ?? null,
    firstSeenAt: pr?.firstSeenAt ?? null,
    // A late or repeated message can't undo a merge.
    state: mergedAt === null ? (state.data ?? null) : 'merged',
    mergedAt,
    checks: checks.data ?? null
  }
}

/** The verdicts on the last commit that each stage reviewed. Only an independent pass is a pass. */
function reviewVerdict(
  runs: readonly ObservedRun[],
  facts: SubjectFacts,
  manual: readonly OutcomeObservation[]
): Verdict {
  const reviews = runs
    .map((run) => (facts.get(`run\0${run.runId}`) ?? []).filter(({ fact }) => fact === 'review'))
    .findLast((found) => found.length > 0)
  const said = manual.findLast(({ fact }) => fact === 'review')
  const last = reviews?.at(-1)
  if (said && (!last || said.occurredAt >= last.occurredAt)) {
    return said.value === 'passed' ? 'passed' : 'failed'
  }
  const latest = new Map<string, { subject: string; passed: boolean[] }>()
  for (const review of reviews ?? []) {
    const { stageId, member, commit, round, independent } = reviewDetail.parse(
      JSON.parse(review.detail ?? '{}')
    )
    const place = JSON.stringify([stageId, member])
    const subject = commit ?? `round ${round}`
    const known = latest.get(place)
    const passed = review.value === 'passed'
    const kept = known?.subject === subject ? known.passed : []
    latest.set(place, { subject, passed: passed && !independent ? kept : [...kept, passed] })
  }
  const verdicts = [...latest.values()].flatMap(({ passed }) => passed)
  if (verdicts.includes(false)) {
    return 'failed'
  }
  return verdicts.length > 0 ? 'passed' : 'unknown'
}

function deliveryProgress(
  runs: readonly ObservedRun[],
  facts: SubjectFacts,
  delivered: boolean
): DeliveryProgress {
  if (delivered) {
    return 'delivered'
  }
  const latest = (run: ObservedRun, name: string) =>
    (facts.get(`run\0${run.runId}`) ?? []).findLast(({ fact }) => fact === name)?.value
  const completed = runs.filter(({ status }) => status === 'completed')
  if (completed.some((run) => latest(run, 'verification') === 'verified')) {
    return 'verified'
  }
  const workers = runs.map((run) => latest(run, 'worker'))
  if (workers.includes('started')) {
    return runs.some(({ status }) => status === 'running')
      ? 'working'
      : completed.length > 0
        ? 'finished'
        : 'interrupted'
  }
  return workers.length > 0 && workers.every((worker) => worker === 'none')
    ? 'not-started'
    : 'unknown'
}

function settle(input: {
  rule: OutcomeRule
  now: number
  runs: readonly ObservedRun[]
  pullRequests: readonly PullRequestOutcome[]
  abandoned: boolean
  windowEndsAt: number | null
  problems: readonly ProblemFact[]
  checks: Verdict
  review: Verdict
  followedUpAt: number | null
}): { state: OutcomeState; reason: OutcomeReason } {
  const { rule, now, runs, pullRequests, windowEndsAt } = input
  const isOpen = ({ state }: PullRequestOutcome) => state === 'open' || state === 'draft'
  if (windowEndsAt === null) {
    if (input.abandoned) {
      return { state: 'failed', reason: 'abandoned' }
    }
    if (runs.some(({ status }) => status === 'running')) {
      return { state: 'pending', reason: 'running' }
    }
    if (pullRequests.some(isOpen)) {
      return { state: 'pending', reason: 'review-open' }
    }
    if (pullRequests.length === 0) {
      return { state: 'unknown', reason: 'nothing-delivered' }
    }
    return pullRequests.every(({ state }) => state === 'closed')
      ? { state: 'failed', reason: 'closed-unmerged' }
      : { state: 'unknown', reason: 'delivery-unknown' }
  }
  const [problem] = input.problems
  if (problem) {
    return { state: 'failed', reason: problem }
  }
  if (rule.requireChecks && input.checks === 'failed') {
    return { state: 'failed', reason: 'checks-failed' }
  }
  if (rule.requireReview && input.review === 'failed') {
    return { state: 'failed', reason: 'review-rejected' }
  }
  if (pullRequests.some((pr) => isOpen(pr) && (pr.firstSeenAt ?? 0) <= windowEndsAt)) {
    return { state: 'pending', reason: 'review-open' }
  }
  if (now < windowEndsAt) {
    return { state: 'pending', reason: 'in-window' }
  }
  if (rule.requireChecks && input.checks === 'unknown') {
    return { state: 'unknown', reason: 'checks-unknown' }
  }
  if (rule.requireReview && input.review === 'unknown') {
    return { state: 'unknown', reason: 'review-unknown' }
  }
  return input.followedUpAt === null
    ? { state: 'unknown', reason: 'follow-up-missing' }
    : { state: 'confirmed', reason: 'stayed-fixed' }
}

/** The window starts again when another part of the same issue is delivered inside it. */
function lastDelivery(deliveries: readonly number[], windowMs: number): number | null {
  let last: number | null = null
  for (const at of deliveries) {
    if (last === null || at <= last + windowMs) {
      last = at
    }
  }
  return last
}

const REOPENED_STATUSES = new Set(['triage', 'backlog', 'todo', 'in_progress'])

/**
 * When the tracker showed the issue open again after it had been done. A late check counts from when
 * it was due, but not from before someone looked and found the issue in order.
 */
export function reopenedAt(facts: readonly OutcomeObservation[]): number[] {
  let done = false
  const times: number[] = []
  const looks = facts.filter(({ fact }) => fact === 'follow-up-clear')
  for (const { fact, value, occurredAt, recordedAt } of facts) {
    if (fact !== 'issue-status') {
      continue
    }
    if (done && REOPENED_STATUSES.has(value)) {
      const looked = looks.filter((look) => look.occurredAt <= recordedAt)
      times.push(Math.max(occurredAt, ...looked.map((look) => look.occurredAt)))
    }
    done = value === 'done'
  }
  return times
}

/** Works out what became of each issue that had live work, under one rule at one moment. */
export function issueOutcomes(
  records: OutcomeRecords,
  { runsOfIssue, issuesOfPullRequest, pullRequestsOfRun }: Attribution,
  rule: OutcomeRule,
  now: number,
  /** Linked loops by issue. An issue in here has an outcome even without a run. */
  loopsByIssue: ReadonlyMap<string, readonly unknown[]> = new Map()
): IssueOutcome[] {
  const facts = factsBySubject(records.observations)
  const knownPullRequests = new Map(records.pullRequests.map((pr) => [pr.key, pr]))
  const windowMs = rule.windowDays * DAY_MS
  return records.issues.flatMap((issue): IssueOutcome[] => {
    const all = (runsOfIssue.get(issue.key) ?? []).toSorted(
      (a, b) =>
        (a.startedMs ?? Infinity) - (b.startedMs ?? Infinity) || a.runId.localeCompare(b.runId)
    )
    const live = all.filter(isLive)
    if (live.length === 0 && !loopsByIssue.has(issue.key)) {
      return []
    }
    const loops = loopsByIssue.get(issue.key)?.length ?? 0
    const own = facts.get(`issue\0${issue.key}`) ?? []
    const pullRequests = [...issuesOfPullRequest]
      .filter(([, issues]) => issues.has(issue.key))
      .map(([key]) =>
        pullRequestOutcome(key, knownPullRequests.get(key), facts.get(`pull-request\0${key}`) ?? [])
      )
    const merged = pullRequests.flatMap((pr) =>
      pr.mergedAt === null ? [] : [{ at: pr.mergedAt, checks: pr.checks }]
    )
    // Work without a pull request, such as a folder workspace, is delivered when a person says so.
    const accepted = own
      .filter(({ fact }) => fact === 'delivered')
      .map(({ occurredAt }) => ({ at: occurredAt, checks: null }))
    const deliveries = [...merged, ...accepted].sort((a, b) => a.at - b.at)
    const firstAt = deliveries[0]?.at ?? null
    const deliveredAt = lastDelivery(
      deliveries.map(({ at }) => at),
      windowMs
    )
    const windowEndsAt = deliveredAt === null ? null : deliveredAt + windowMs
    const inWindow = (at: number | null) =>
      windowEndsAt === null || at === null || at <= windowEndsAt

    const troubles = [
      ...own.map((item) => ({ fact: item.fact, at: item.occurredAt })),
      ...pullRequests
        .filter(({ mergedAt }) => mergedAt !== null)
        .flatMap(({ key }) => facts.get(`pull-request\0${key}`) ?? [])
        .map((item) => ({ fact: item.fact, at: item.occurredAt })),
      ...reopenedAt(own).map((at) => ({ fact: 'reopened', at }))
    ].filter(({ at }) => firstAt !== null && at >= firstAt)
    const found = troubles.flatMap(({ fact, at }) =>
      isProblem(fact) && inWindow(at) ? [{ fact, at }] : []
    )
    const problems = found.map(({ fact }) => fact)

    const runs = live.filter((run) => inWindow(run.startedMs))
    const saidChecks = own.findLast(({ fact }) => fact === 'checks')?.value
    const checkResults = deliveries
      .filter(({ at }) => inWindow(at))
      .map(({ checks }) => (checks === 'success' || checks === 'failure' ? checks : saidChecks))
    const checks = checkResults.includes('failure')
      ? 'failed'
      : checkResults.length > 0 && checkResults.every((result) => result === 'success')
        ? 'passed'
        : 'unknown'
    // A review of an earlier attempt says nothing about the one that was delivered.
    const reviewedFor = (merged: readonly PullRequestOutcome[]) => {
      const deliverer = runs.findLastIndex(({ runId }) =>
        merged.some(({ key }) => pullRequestsOfRun.get(runId)?.has(key))
      )
      return runs.slice(Math.max(0, deliverer))
    }
    const mergedPullRequests = pullRequests.filter(({ mergedAt }) => mergedAt !== null)
    const review = reviewVerdict(reviewedFor(mergedPullRequests), facts, own)
    const followedUpAt =
      windowEndsAt === null
        ? null
        : earliest(
            own
              .filter(
                ({ fact, occurredAt }) => fact === 'follow-up-clear' && occurredAt >= windowEndsAt
              )
              .map(({ occurredAt }) => occurredAt)
          )

    const factsOf = ({ runId }: ObservedRun) => facts.get(`run\0${runId}`) ?? []
    const extra = operationCharges(records, [issue.key])
    const loopCharges = Array.from({ length: loops }, (_, index) => ({
      id: `loop:${issue.key}:${index}`,
      at: null,
      kind: 'loop',
      cost: { currency: null, micros: null, quality: 'unavailable' as const }
    }))
    const liveCharges: Charge[] = [
      ...live.flatMap((run) => runCharge(run, factsOf(run))),
      ...loopCharges,
      ...extra.filter((charge) => isLiveCharge(charge.kind))
    ]
    const experimentRuns = all.filter((run) => !isLive(run))
    const abandonedAt = own.findLast(({ fact }) => fact === 'abandoned')?.occurredAt ?? null
    const closedAt = pullRequests.flatMap(
      ({ key }) =>
        (facts.get(`pull-request\0${key}`) ?? []).findLast(
          ({ fact, value }) => fact === 'state' && value === 'closed'
        )?.occurredAt ?? []
    )
    return [
      {
        key: issue.key,
        id: issue.id,
        namespace: issue.namespace,
        ...settle({
          rule,
          now,
          runs,
          pullRequests,
          abandoned: abandonedAt !== null,
          windowEndsAt,
          problems,
          checks,
          review,
          followedUpAt
        }),
        progress: deliveryProgress(runs, facts, deliveredAt !== null),
        checks,
        review,
        problems: [...new Set(problems)],
        laterProblem: troubles.some(({ fact, at }) => isProblem(fact) && !inWindow(at)),
        problemAt: earliest(found.map(({ at }) => at)),
        firstDeliveredAt: firstAt,
        firstDeliveryRunIds: reviewedFor(
          mergedPullRequests.filter(({ mergedAt }) => mergedAt === firstAt)
        ).map(({ runId }) => runId),
        deliveredAt,
        givenUpAt:
          firstAt !== null ? null : (abandonedAt ?? closedAt.toSorted((a, b) => b - a)[0] ?? null),
        windowEndsAt,
        followedUpAt,
        runs,
        loops,
        laterRuns: live.length - runs.length,
        laterCharges: liveCharges.filter(({ at }) => !inWindow(at)),
        experimentRuns,
        runsWithoutWorker: runs.filter((run) => runCharge(run, factsOf(run)).length === 0).length,
        pullRequests,
        charges: liveCharges.filter(({ at }) => inWindow(at)),
        experimentCharges: [
          ...experimentRuns.map((run) => ({
            id: `run:${run.runId}`,
            at: run.startedMs,
            kind: run.purpose ?? 'experiment',
            cost: run.cost
          })),
          ...extra.filter((charge) => !isLiveCharge(charge.kind))
        ],
        minutes: humanMinutes(own),
        taskClass: own.findLast(({ fact }) => fact === 'task-class')?.value ?? null,
        risk: own.findLast(({ fact }) => fact === 'risk')?.value ?? null,
        startedAt: live[0]?.startedMs ?? null
      }
    ]
  })
}
