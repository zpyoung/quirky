import type { StoryEnvironment } from '../environment'
import { agent, issueSamples, previewDecision, type Sample } from '../issue-samples'
import { formatDecisionId } from '../../../plugins/issues/src/issue-ids'
import { issuesLookDuplicate } from '../../../plugins/issues/src/issue-similarity'
import {
  ISSUE_DEFAULT_STALE_DAYS,
  ISSUE_DUPLICATE_CLOSED_WINDOW_DAYS,
  isIssueClosed,
  issueLabelColorForName,
  type DecisionDetail,
  type IssueActivity,
  type IssueActor,
  type IssueDetail,
  type IssueLabel,
  type IssueLocation,
  type IssueProjectSettings,
  type IssueRecord,
  type IssueSummary,
  type IssueTriageItem
} from '../../../plugins/issues/src/issue-types'
import type { DecisionCreateInput } from '../../../plugins/issues/src/issues-params'

const day = 86_400_000
export const dayOffset = Date.UTC(2026, 11, 29, 12)
export const human: IssueActor = { kind: 'human' }
export const ok = <T>(value: T) => ({ ok: true, value })

export function createSeededIssueLedger({
  environment,
  projectKey,
  problem,
  exportedDecision,
  pendingWorkflows
}: {
  environment: StoryEnvironment
  projectKey: string
  problem: string | null
  exportedDecision?: Omit<DecisionCreateInput, 'target'>
  pendingWorkflows: () => number
}) {
  const { data } = environment
  const target = { project: projectKey }
  const settings: IssueProjectSettings = {
    projectKey,
    prefix: 'QRK',
    staleDays: ISSUE_DEFAULT_STALE_DAYS,
    triageSeenAt: null
  }
  const issues = new Map<string, IssueDetail>()
  const decisions = new Map<string, DecisionDetail>()
  const labels = new Map<string, IssueLabel>()
  let revision = 0
  let nextIssue = 1
  let nextActivity = 1
  let nextDecision = 1

  function recordDecision(input: DecisionCreateInput) {
    const number = nextDecision++
    const decision = {
      uid: `decision-${number}`,
      id: formatDecisionId(settings.prefix, number),
      projectKey,
      number,
      title: input.title,
      status: input.status ?? 'proposed',
      supersededBy: input.supersededBy ?? null,
      context: input.context ?? '',
      decision: input.decision ?? '',
      consequences: input.consequences ?? '',
      relatedIssueIds: input.relatedIssueIds ?? [],
      filedBy: human,
      aliases: [],
      revision: 1,
      createdAt: dayOffset,
      updatedAt: dayOffset
    }
    decisions.set(decision.id, { decision, activity: [] })
    return ok({ decision, revision: ++revision })
  }

  function issueLabels(names: string[]): IssueLabel[] {
    const result = new Set<IssueLabel>()
    for (const raw of names) {
      const name = raw.trim()
      if (!name) {
        continue
      }
      const key = name.toLowerCase()
      const label = labels.get(key) ?? { name, color: issueLabelColorForName(name) }
      labels.set(key, label)
      result.add(label)
    }
    return [...result].sort((a, b) => a.name.localeCompare(b.name))
  }

  function activity(
    detail: IssueDetail,
    event: Omit<IssueActivity, 'id' | 'subjectId' | 'subjectUid'>
  ) {
    detail.activity.push({
      id: `activity-${nextActivity++}`,
      subjectId: detail.issue.id,
      subjectUid: detail.issue.uid,
      ...event
    })
  }

  function insert(fields: Sample['issue'], names: string[], at: number): IssueDetail {
    const number = nextIssue++
    const issue: IssueRecord = {
      uid: `issue-${number}`,
      id: `${settings.prefix}-${number}`,
      projectKey,
      number,
      cancelReason: null,
      description: '',
      location: null,
      filedBy: human,
      ...fields,
      labels: issueLabels(names),
      relations: [],
      linkedWork: [],
      workedBy: null,
      aliases: [],
      revision: 1,
      createdAt: at,
      updatedAt: at,
      lastTouchedAt: at
    }
    const detail: IssueDetail = { issue, activity: [] }
    activity(detail, { type: 'created', actor: issue.filedBy, at })
    issues.set(issue.id, detail)
    revision++
    return detail
  }

  if (!problem) {
    const now = dayOffset
    if (data !== 'empty') {
      recordDecision({ ...previewDecision, target, status: 'accepted' })
    }
    if (exportedDecision) {
      recordDecision({ ...exportedDecision, target })
    }
    for (const sample of issueSamples(environment)) {
      const detail = insert(sample.issue, sample.labels, now - sample.age * day)
      if (detail.issue.number === 1) {
        comment(
          detail,
          human,
          'I can reproduce this in the split view after switching to the board and back.',
          now - 5 * day
        )
        comment(
          detail,
          agent,
          'The narrow layout needs the same check. Refresh should leave the details open without moving focus.',
          now - day
        )
      }
    }
  }

  const records = () => [...issues.values()].map(({ issue }) => issue)
  function needsTriage(issue: IssueRecord, cutoff: number): boolean {
    return issue.status === 'triage' || (issue.status === 'backlog' && issue.lastTouchedAt < cutoff)
  }

  function triage(): IssueTriageItem[] {
    const cutoff = dayOffset - settings.staleDays * day
    return records()
      .filter((issue) => needsTriage(issue, cutoff))
      .map((issue) => {
        const duplicateHint = matches(issue)
          .filter((match) => match.issue.uid !== issue.uid)
          .slice(0, 3)
          .map(({ issue: { id, title, status } }) => ({ id, title, status }))
        return { issue, stale: issue.status === 'backlog', duplicateHint }
      })
  }
  function summary(): IssueSummary {
    const cutoff = dayOffset - settings.staleDays * day
    let triageCount = 0
    let openCount = 0
    for (const { issue } of issues.values()) {
      if (needsTriage(issue, cutoff)) {
        triageCount++
      }
      if (!isIssueClosed(issue.status)) {
        openCount++
      }
    }
    return {
      revision,
      perProject: [
        {
          projectKey,
          prefix: settings.prefix,
          triageCount,
          openCount,
          workflowPendingCount: pendingWorkflows()
        }
      ]
    }
  }
  function matches(candidate: { title: string; location: IssueLocation | null }) {
    const recent = dayOffset - ISSUE_DUPLICATE_CLOSED_WINDOW_DAYS * day
    return records().flatMap((issue) => {
      const possibleRegression = isIssueClosed(issue.status)
      return (!possibleRegression || issue.lastTouchedAt >= recent) &&
        issuesLookDuplicate(candidate, issue)
        ? [{ issue, possibleRegression }]
        : []
    })
  }
  function touch(detail: IssueDetail, at: number) {
    detail.issue = {
      ...detail.issue,
      revision: detail.issue.revision + 1,
      updatedAt: at,
      lastTouchedAt: at
    }
    revision++
  }
  function comment(detail: IssueDetail, actor: IssueActor, body: string, at: number) {
    activity(detail, { type: 'comment', actor, body, at })
    touch(detail, at)
    return ok({ issue: detail.issue, revision })
  }

  return {
    settings,
    issues,
    decisions,
    labels,
    revision: () => revision,
    bumpRevision: () => ++revision,
    recordDecision,
    issueLabels,
    activity,
    insert,
    records,
    triage,
    summary,
    matches,
    touch,
    comment
  }
}
