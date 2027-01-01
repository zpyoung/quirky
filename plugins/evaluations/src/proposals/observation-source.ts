import { canonicalDigest } from '../evidence/canonical-digest'
import {
  configurationRefSchema,
  MIXED_COHORT_VALUE,
  tokenSchema
} from '../evidence/evidence-records'
import type { IssueOutcome } from '../outcomes/issue-outcomes'
import { runDurationMs } from '../overview/run-overview'
import type { EvaluationsDb } from '../store/evaluations-db'
import { interventionsIn, type ObservedRun } from '../store/run-observations'
import { loadVerification } from '../verification/verification-reads'
import { detectPatterns, type PatternAttempt } from './pattern-detectors'
import type { AnalysisSnapshot, RunObservation } from './run-observation'
import { familyGroupingOf, familyMapOf } from './task-families'

/** Runs that Pipelines added since then may be missing. */
const FRESH_MS = 3_600_000
const MINUTE_MS = 60_000

type Verification = ReturnType<typeof loadVerification>
type Built = NonNullable<Verification['built']>
type Started = { run: ObservedRun; attempt: number; startedAt: number }

const idOf = (kind: string, value: unknown): string =>
  `${kind}_${canonicalDigest(kind, value).slice(0, 40)}`

const tokenOf = (kind: string, text: string): string =>
  tokenSchema.safeParse(text).success ? text : idOf(kind, text)

/** Issues that share a run count as one task, or that run and its cost would count twice. */
function tasksOf(issues: readonly IssueOutcome[]): IssueOutcome[][] {
  const tasks: { runs: Set<string>; issues: IssueOutcome[] }[] = []
  for (const issue of issues) {
    const task = { runs: new Set(issue.runs.map(({ runId }) => runId)), issues: [issue] }
    const isShared = (runId: string) => task.runs.has(runId)
    for (const other of tasks.filter(({ runs }) => [...runs].some(isShared))) {
      other.runs.forEach((runId) => task.runs.add(runId))
      task.issues.unshift(...other.issues)
      tasks.splice(tasks.indexOf(other), 1)
    }
    tasks.push(task)
  }
  return tasks.map((task) => task.issues)
}

/** A run without a start comes first and is left out, so that its missing number shows. */
function attemptsOf(issues: readonly IssueOutcome[]): Started[] {
  const runs = new Map(issues.flatMap((issue) => issue.runs.map((run) => [run.runId, run])))
  return [...runs.values()]
    .toSorted(
      (left, right) =>
        (left.startedMs ?? -Infinity) - (right.startedMs ?? -Infinity) ||
        left.runId.localeCompare(right.runId)
    )
    .flatMap((run, index) =>
      run.startedMs === null ? [] : [{ run, attempt: index + 1, startedAt: run.startedMs }]
    )
}

function shared(values: readonly (string | null)[]): string | null {
  const [first = null, ...others] = new Set(values)
  return others.length === 0 ? first : values.includes(null) ? null : MIXED_COHORT_VALUE
}

const earliest = (times: readonly number[]): number | null =>
  times.length > 0 ? Math.min(...times) : null

/** The first delivery of these issues, and what counts as a review of it. */
function deliveryOf(issues: readonly IssueOutcome[], { records }: Verification) {
  const keys = new Set(issues.map(({ key }) => key))
  const deliveredAt = earliest(issues.flatMap(({ firstDeliveredAt }) => firstDeliveredAt ?? []))
  return {
    deliveredAt,
    deliveryRunIds: new Set(
      issues
        .filter(({ firstDeliveredAt }) => firstDeliveredAt === deliveredAt)
        .flatMap(({ firstDeliveryRunIds }) => firstDeliveryRunIds)
    ),
    reviewedAt: records.observations
      .filter(
        ({ subject, fact, value }) =>
          subject.kind === 'issue' &&
          keys.has(subject.key) &&
          fact === 'review' &&
          value === 'passed'
      )
      .map(({ occurredAt }) => occurredAt)
  }
}

type Outcome = RunObservation['outcome']

/** One failed issue fails the task. It succeeded only when every issue in it did. */
function outcomeOf(issues: readonly IssueOutcome[]): Outcome {
  if (issues.some(({ loops }) => loops > 0)) {
    return { status: 'unknown', observedAt: null }
  }
  const states = issues.map(({ state }) => state)
  const failed = issues.filter(({ state }) => state === 'failed')
  if (failed.length > 0) {
    const known = failed.flatMap(
      ({ problemAt, firstDeliveredAt, givenUpAt }) =>
        problemAt ?? firstDeliveredAt ?? givenUpAt ?? []
    )
    return { status: 'failed', observedAt: earliest(known) }
  }
  if (states.every((state) => state === 'confirmed')) {
    const known = issues.flatMap(({ windowEndsAt, followedUpAt }) => [windowEndsAt, followedUpAt])
    return { status: 'succeeded', observedAt: Math.max(...known.map((at) => at ?? 0)) }
  }
  return { status: states.includes('pending') ? 'pending' : 'unknown', observedAt: null }
}

/** Every model that worked on a run, because the record of a run names only its sessions. */
function modelOf(stages: ReturnType<Verification['stagesOf']>): string | null {
  const models = new Set(stages.flatMap(({ sessions }) => sessions.map(({ model }) => model)))
  models.delete(null)
  const names = [...models].map((model) => model?.replace(/[^A-Za-z0-9._-]+/g, '-')).toSorted()
  return names.length === 0 ? null : tokenOf('models', names.join(':'))
}

function costOf({
  status,
  cost: { currency, micros, quality }
}: ObservedRun): RunObservation['cost'] {
  const amount = currency === 'USD' && micros !== null ? Number(micros) : -1
  if (quality === 'unavailable' || !Number.isSafeInteger(amount) || amount < 0) {
    return { micros: null, quality: 'unavailable' }
  }
  return { micros: amount, quality: status === 'running' ? 'partial' : quality }
}

function minutesOf(issues: readonly IssueOutcome[]): number | null {
  return issues.reduce<number | null>(
    (sum, { minutes }) => (sum === null || minutes === null ? null : sum + minutes),
    0
  )
}

/**
 * A recorded family counts only when every issue of the task is in it. Anything else may be
 * related to anything, so the task stays ungrouped and counts with all the others.
 */
function familyOf(
  issues: readonly IssueOutcome[],
  families: ReadonlyMap<string, string>
): string | null {
  const [recorded = null, ...others] = new Set(issues.map(({ key }) => families.get(key) ?? null))
  return others.length === 0 ? recorded : null
}

function observeTask(
  projectKey: string,
  issues: readonly IssueOutcome[],
  stored: Verification,
  built: Built,
  isChecked: ReadonlySet<string>,
  families: ReadonlyMap<string, string>
): RunObservation[] {
  const outcome = outcomeOf(issues)
  const minutes = minutesOf(issues)
  const taskId = idOf('issue', issues.map(({ key }) => key).toSorted())
  const familyId = familyOf(issues, families)
  const attempts = attemptsOf(issues).map((entry) => {
    const { run, startedAt } = entry
    const stages = stored.stagesOf(run.runId)
    const decidedAt = interventionsIn(stages).map(({ at }) => Date.parse(at))
    const durationMs = runDurationMs(run)
    const pattern: PatternAttempt = {
      runId: run.runId,
      startedAt,
      endedAt: durationMs === null ? null : startedAt + durationMs,
      costMicros: costOf(run).micros,
      isRead:
        decidedAt.every((at) => !Number.isNaN(at)) &&
        run.status !== 'running' &&
        run.detailState === 'loaded' &&
        !run.detailTruncated &&
        isChecked.has(run.runId),
      decidedAt: decidedAt.filter((at) => !Number.isNaN(at))
    }
    return { ...entry, stages, durationMs, pattern }
  })
  const runs = new Set(attempts.map(({ run }) => run.runId))
  const visits = built.attribution.visits.filter(({ runId }) => runs.has(runId))
  const lookedStages = new Set(visits.map(({ runId, stageId }) => `${runId}\n${stageId}`))
  const quietStages = attempts.flatMap(({ run, stages }) =>
    stages.flatMap((stage) => {
      const at = stage.finishedAt === null ? null : Date.parse(stage.finishedAt)
      return at !== null &&
        !Number.isNaN(at) &&
        stage.sessions.length === 0 &&
        !lookedStages.has(`${run.runId}\n${stage.stageId}`)
        ? [{ runId: run.runId, at }]
        : []
    })
  )
  const signals = detectPatterns({
    attempts: attempts.map(({ pattern }) => pattern),
    looks: visits.map((visit) => ({ ...visit, input: visit.input })),
    ...deliveryOf(issues, stored),
    isSettled: outcome.status === 'succeeded' || outcome.status === 'failed',
    overridden: built.attribution.objections.flatMap((objection) => {
      if (
        objection.dismissed !== 'overridden' ||
        objection.runId === null ||
        !runs.has(objection.runId)
      ) {
        return []
      }
      const at = earliest(objection.reports.map(({ at }) => at))
      return at === null ? [] : [{ runId: objection.runId, at }]
    }),
    problemAt: earliest(issues.flatMap(({ problemAt }) => problemAt ?? [])),
    humanMs: minutes === null ? null : minutes * MINUTE_MS,
    quietStages,
    finishedStageRuns: attempts
      .filter(({ stages }) => stages.some(({ finishedAt }) => finishedAt !== null))
      .map(({ run }) => run.runId)
  })
  return attempts.map(({ run, attempt, startedAt, stages, durationMs, pattern }, index) => {
    const isLast = index === attempts.length - 1
    const endedAt = run.finishedMs === null ? null : Math.max(startedAt, run.finishedMs)
    const { id, revision, digest } = run.definition
    const configuration = configurationRefSchema.safeParse({
      definition: { id, revision, digest },
      contextPolicy: null
    })
    const observationId = idOf('observation', run.runId)
    return {
      observationId,
      runId: tokenOf('run', run.runId),
      taskId,
      familyId,
      attempt,
      cohort: {
        projectKey,
        taskClass: shared(issues.map(({ taskClass }) => taskClass)),
        risk: shared(issues.map(({ risk }) => risk))
      },
      inputRevision: configuration.data ?? null,
      component: null,
      complexity: null,
      model: modelOf(stages),
      toolVersion: null,
      harnessRevision: null,
      startedAt,
      endedAt,
      outcome: isLast || outcome.status === 'pending' ? outcome : { ...outcome, status: 'unknown' },
      signals: signals[index],
      cost: costOf(run),
      durationMs,
      humanMs: minutes === null ? null : isLast ? minutes * MINUTE_MS : 0,
      coverage: pattern.isRead ? 'complete' : 'partial',
      evidence: {
        id: observationId,
        digest: null,
        quality: 'reported',
        partition: 'live',
        nature: 'measured',
        origin: 'independent',
        observedAt: endedAt ?? startedAt
      }
    }
  })
}

/**
 * Every live run of an issue, from what is already stored. Experiments are left out, and so are
 * runs without an issue. Null without a rule that says what a success is.
 */
export function observeProject(
  db: EvaluationsDb,
  projectKey: string,
  now: number
): AnalysisSnapshot | null {
  const stored = loadVerification(db, projectKey, { from: null, to: null }, now)
  const { built, observations, tracking } = stored
  if (built === null) {
    return null
  }
  const isChecked = new Set(
    stored.verificationReads.flatMap(({ runId, coverage }) =>
      coverage === 'complete' ? [runId] : []
    )
  )
  const feed = observations.observation(projectKey)
  const isWhole =
    feed.observing &&
    feed.provider_state === 'ok' &&
    !feed.list_pending &&
    now - (feed.synced_at ?? 0) <= FRESH_MS &&
    observations.unresolvedRuns(projectKey) === 0
  const tasks = tasksOf(built.issues)
  const families = familyMapOf(db, projectKey)
  const grouping = familyGroupingOf(db, projectKey)
  const assignedTasks = tasks.filter((issues) => familyOf(issues, families) !== null).length
  return {
    version: 1,
    asOf: now,
    observations: tasks.flatMap((issues) =>
      observeTask(projectKey, issues, stored, built, isChecked, families)
    ),
    sources: [
      { id: 'pipelines.runs', coverage: isWhole ? 'complete' : 'partial' },
      { id: 'outcomes', coverage: tracking.on ? 'complete' : 'partial' }
    ],
    ...(grouping
      ? { familyGrouping: { ...grouping, assignedTasks, totalTasks: tasks.length } }
      : {})
  }
}
