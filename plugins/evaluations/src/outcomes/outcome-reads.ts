import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type { WithProjectDb } from '../dataset/dataset-commands'
import {
  DAY_MS,
  PERIOD_DAYS,
  runDurationMs,
  totalCost,
  type OverviewFilter
} from '../overview/run-overview'
import type { EvaluationsDb } from '../store/evaluations-db'
import { readVerification, verificationViews } from '../verification/verification-reads'
import { issueOutcomes, type IssueOutcome } from './issue-outcomes'
import { revisionOf } from './outcome-report'
import { reportFor } from './stored-outcome-report'

const ISSUE_PAGE = 25
const UNSETTLED_LIMIT = 25
const RULES_SHOWN = 10
const RECORDS_SHOWN = 50

const projectKey = z.string().min(1)
const time = z.number().int().nonnegative()
const outcomeState = z.enum(['confirmed', 'failed', 'pending', 'unknown'])
const readInput = z.discriminatedUnion('view', [
  z.strictObject({
    projectKey,
    view: z.literal('report'),
    from: time.nullable().default(null),
    to: time.nullable().default(null),
    state: outcomeState.nullable().default(null),
    offset: z.number().int().nonnegative().default(0)
  }),
  z.strictObject({ projectKey, view: z.literal('issue'), issueKey: z.string().min(1).max(700) }),
  ...verificationViews
])

/** The outcomes part of the Overview, for the issues that its filters select. */
export function outcomeOverview(
  db: EvaluationsDb,
  project: string,
  filter: OverviewFilter,
  now: number
) {
  const { rules, tracking, built } = reportFor(
    db,
    project,
    {
      from: filter.period ? now - PERIOD_DAYS[filter.period] * DAY_MS : null,
      to: null,
      pipelineId: filter.pipelineId,
      definitionKey: filter.definitionKey
    },
    now
  )
  return {
    tracking: tracking.on,
    rule: rules[0] ? { version: rules[0].version, ...rules[0].rule } : null,
    report: built?.report ?? null
  }
}

function issueRow(issue: IssueOutcome) {
  return {
    key: issue.key,
    id: issue.id,
    namespace: issue.namespace,
    state: issue.state,
    reason: issue.reason,
    progress: issue.progress,
    laterProblem: issue.laterProblem,
    attempts: issue.runs.length,
    deliveredAt: issue.deliveredAt,
    windowEndsAt: issue.windowEndsAt,
    startedAt: issue.startedAt,
    taskClass: issue.taskClass,
    risk: issue.risk
  }
}

function readReport(
  db: EvaluationsDb,
  {
    projectKey: project,
    from,
    to,
    state,
    offset
  }: Extract<z.infer<typeof readInput>, { view: 'report' }>,
  canManage: boolean
) {
  const { ledger, rules, tracking, built } = reportFor(db, project, { from, to }, Date.now())
  const issues = (built?.issues ?? []).filter((issue) => state === null || issue.state === state)
  const unsettled = built?.attribution.unsettled ?? []
  const ids = new Map(ledger.issues().map((issue) => [issue.key, issue.id]))
  const unlinked = (built?.attribution.unlinkedRuns ?? []).filter(
    ({ purpose }) => purpose === null || purpose === 'unknown' || purpose === 'delivery'
  )
  return {
    canManage,
    tracking,
    rules: rules.slice(0, RULES_SHOWN),
    report: built?.report ?? null,
    issues: issues
      .toReversed()
      .slice(offset, offset + ISSUE_PAGE)
      .map(issueRow),
    matching: issues.length,
    pageSize: ISSUE_PAGE,
    offset,
    unsettled: unsettled
      .slice(0, UNSETTLED_LIMIT)
      .map(({ from: pullRequestKey, to: issueKey, evidence, source }) => ({
        pullRequestKey,
        issueKey,
        issueId: ids.get(issueKey) ?? issueKey,
        evidence,
        source
      })),
    unsettledCount: unsettled.length,
    unlinkedRuns: unlinked.slice(0, UNSETTLED_LIMIT).map((run) => ({
      runId: run.runId,
      pipelineName: run.pipelineName,
      status: run.status,
      startedAt: run.startedAt,
      cost: run.cost
    })),
    unlinkedCount: unlinked.length
  }
}

function readIssue(db: EvaluationsDb, project: string, issueKey: string, canManage: boolean) {
  const now = Date.now()
  const {
    ledger,
    observations,
    records: stored,
    loopsByIssue,
    rules,
    built
  } = reportFor(db, project, { from: null, to: null }, now)
  const known = ledger.issues().find((item) => item.key === issueKey)
  const isWanted = ({ key }: IssueOutcome) => key === issueKey
  // Without a run it isn't in the report, but a person still records here what became of a loop.
  const issue =
    built &&
    (built.issues.find(isWanted) ??
      issueOutcomes(
        stored,
        built.attribution,
        rules[0].rule,
        now,
        new Map([[issueKey, loopsByIssue.get(issueKey) ?? []]])
      ).find(isWanted))
  if (!known || !issue) {
    return { canManage, issue: null }
  }
  const runIds = new Set([...issue.runs, ...issue.experimentRuns].map((run) => run.runId))
  const pullRequests = new Set(issue.pullRequests.map((pr) => pr.key))
  const records = ledger
    .observations({ retracted: true })
    .filter(
      ({ subject }) =>
        (subject.kind === 'issue' && subject.key === issueKey) ||
        (subject.kind === 'run' && runIds.has(subject.key)) ||
        (subject.kind === 'pull-request' && pullRequests.has(subject.key))
    )
  const stages = issue.runs.flatMap((run) => observations.stages(project, run.runId))
  const sessions = stages.flatMap((stage) => stage.sessions)
  const run = (item: IssueOutcome['runs'][number]) => ({
    runId: item.runId,
    pipelineName: item.pipelineName,
    status: item.status,
    purpose: item.purpose,
    definition: { revision: item.definition.revision, digest: item.definition.digest },
    startedAt: item.startedAt,
    durationMs: runDurationMs(item),
    cost: item.cost
  })
  const links = ledger.linkHistory(issueKey)
  return {
    canManage,
    ruleVersion: rules[0]?.version ?? null,
    issue: {
      ...issueRow(issue),
      checks: issue.checks,
      review: issue.review,
      problems: issue.problems,
      followedUpAt: issue.followedUpAt,
      severalRevisions: revisionOf(issue) === null,
      minutes: issue.minutes,
      later: {
        runs: issue.laterRuns,
        cost: totalCost(issue.laterCharges.map(({ cost }) => cost))
      },
      cost: totalCost(issue.charges.map(({ cost }) => cost)),
      experimentCost: totalCost(issue.experimentCharges.map(({ cost }) => cost)),
      pullRequests: issue.pullRequests,
      runs: issue.runs.slice(-RECORDS_SHOWN).map(run),
      experimentRuns: issue.experimentRuns.slice(-RECORDS_SHOWN).map(run),
      sessions: ['work', 'fix', 'check'].map((role) => ({
        role,
        count: sessions.filter((session) => session.role === role).length
      }))
    },
    charges: ledger.chargeHistory(issueKey).slice(-RECORDS_SHOWN),
    checkpoints: ledger
      .checkpoints()
      .filter(({ pullRequestKey }) => pullRequests.has(pullRequestKey)),
    links: links.slice(-RECORDS_SHOWN),
    records: records.slice(-RECORDS_SHOWN),
    earlierRecords: Math.max(0, records.length - RECORDS_SHOWN)
  }
}

export function readOutcomes(context: Context, rawInput: unknown, withProjectDb: WithProjectDb) {
  const input = readInput.parse(rawInput)
  if (input.view === 'verification' || input.view === 'objection') {
    return readVerification(context, input, withProjectDb)
  }
  const canManage = context.invocation?.kind === 'desktop'
  return withProjectDb(input.projectKey, (db) =>
    input.view === 'report'
      ? readReport(db, input, canManage)
      : readIssue(db, input.projectKey, input.issueKey, canManage)
  )
}
