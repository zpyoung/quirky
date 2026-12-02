import type {
  DecisionDetail,
  DecisionMutationResult,
  DecisionRecord,
  IssueActivity,
  IssueActor,
  IssueClaimResult,
  IssueCreateResult,
  IssueDetail,
  IssueKind,
  IssueListResult,
  IssueMutationResult,
  IssuePriority,
  IssueRecord,
  IssueStatus,
  IssueTriageResult
} from '../../shared/issues/issue-types'

const STATUS_LABEL: Record<IssueStatus, string> = {
  triage: 'Triage',
  backlog: 'Backlog',
  todo: 'Todo',
  in_progress: 'In Progress',
  done: 'Done',
  canceled: 'Canceled'
}

const KIND_LABEL: Record<IssueKind, string> = {
  bug: 'Bug',
  task: 'Task',
  test_gap: 'Test gap',
  idea: 'Idea'
}

const PRIORITY_MARK: Record<IssuePriority, string> = {
  urgent: '!!!',
  high: '!!',
  medium: '!',
  low: '.',
  none: '-'
}

function actorLabel(actor: IssueActor): string {
  switch (actor.kind) {
    case 'human':
      return 'human'
    case 'agent':
      return actor.model ? `${actor.tool} (${actor.model})` : actor.tool
    case 'unknown-agent':
      return 'agent'
  }
}

function labelSuffix(issue: IssueRecord): string {
  return issue.labels.length > 0 ? `  (${issue.labels.map((label) => label.name).join(', ')})` : ''
}

/** `QRK-42  [In Progress] !! Bug  Title  (labels)` */
export function formatIssueLine(issue: IssueRecord): string {
  return `${issue.id}  [${STATUS_LABEL[issue.status]}] ${PRIORITY_MARK[issue.priority]} ${KIND_LABEL[issue.kind]}  ${issue.title}${labelSuffix(issue)}`
}

export function formatIssueList(result: IssueListResult): string {
  return result.issues.length > 0 ? result.issues.map(formatIssueLine).join('\n') : 'No issues'
}

function formatLocation(issue: IssueRecord): string | null {
  if (!issue.location) {
    return null
  }
  return issue.location.line === undefined
    ? issue.location.path
    : `${issue.location.path}:${issue.location.line}`
}

function formatActivity(entry: IssueActivity): string {
  const when = new Date(entry.at).toISOString()
  const detail = entry.body ? `: ${entry.body}` : ''
  return `  ${when}  ${actorLabel(entry.actor)}  ${entry.type}${detail}`
}

export function formatIssueDetail(detail: IssueDetail): string {
  const { issue } = detail
  const lines = [formatIssueLine(issue), `revision ${issue.revision}`]
  const location = formatLocation(issue)
  if (location) {
    lines.push(`location: ${location}`)
  }
  if (issue.cancelReason) {
    lines.push(`cancel reason: ${issue.cancelReason}`)
  }
  lines.push(`filed by: ${actorLabel(issue.filedBy)}`)
  if (issue.workedBy) {
    lines.push(`worked by: ${actorLabel(issue.workedBy)}`)
  }
  for (const relation of issue.relations) {
    const arrow = relation.direction === 'out' ? relation.kind : `${relation.kind} (incoming)`
    lines.push(`${arrow}: ${relation.otherId}`)
  }
  for (const work of issue.linkedWork) {
    if (work.kind === 'pr') {
      lines.push(`PR #${work.number} [${work.state}] ${work.url}`)
    } else if (work.kind === 'worktree') {
      lines.push(`worktree: ${work.name}${work.branch ? ` (${work.branch})` : ''}`)
    } else {
      lines.push(`session: ${work.label}`)
    }
  }
  if (issue.description) {
    lines.push('', issue.description)
  }
  const activity = detail.activity.map(formatActivity)
  lines.push('', 'activity:', ...(activity.length > 0 ? activity : ['  (none)']))
  return lines.join('\n')
}

export function formatCreateResult(result: IssueCreateResult): string {
  if (result.kind === 'created') {
    const similar =
      result.similar.length > 0
        ? `\nSimilar issues:\n${result.similar.map((issue) => `  ${formatIssueLine(issue)}`).join('\n')}`
        : ''
    return `Filed ${formatIssueLine(result.issue)}${similar}`
  }
  const rows = result.matches.map(
    ({ issue, possibleRegression }) =>
      `  ${formatIssueLine(issue)}${possibleRegression ? '  (closed recently: possible regression)' : ''}`
  )
  const first = result.matches[0]?.issue.id ?? '<id>'
  return [
    'Similar issues exist, so nothing was filed:',
    ...rows,
    '',
    `To add context to one, run: quirky issue comment ${first} --body "<what you found>"`,
    'If yours is a different problem, file it again with --not-duplicate.'
  ].join('\n')
}

export function formatMutation(result: IssueMutationResult): string {
  return `Updated ${formatIssueLine(result.issue)}`
}

export function formatClaim(result: IssueClaimResult, claimed: boolean): string {
  if (!result.issue) {
    return 'No ready issue'
  }
  const verb = claimed ? 'Claimed' : 'Next ready issue:'
  return `${verb} ${formatIssueLine(result.issue)}`
}

export function formatTriage(result: IssueTriageResult): string {
  const items = result.items.map((item) => {
    const hints = item.duplicateHint.map((hint) => `${hint.id} ${hint.title}`).join('; ')
    return `${formatIssueLine(item.issue)}${item.stale ? '  [stale]' : ''}${hints ? `\n    maybe duplicate of: ${hints}` : ''}`
  })
  const changed = result.changedByAgents.map(
    ({ activity, issue }) => `  ${issue.id}  ${issue.title}  by ${actorLabel(activity.actor)}`
  )
  return [
    `Triage (${items.length})`,
    ...(items.length > 0 ? items : ['  nothing waiting']),
    '',
    `Changed by agents (${changed.length})`,
    ...(changed.length > 0 ? changed : ['  nothing'])
  ].join('\n')
}

function formatDecisionLine(decision: DecisionRecord): string {
  return `${decision.id}  [${decision.status}]  ${decision.title}`
}

export function formatDecisionList(decisions: DecisionRecord[]): string {
  return decisions.length > 0 ? decisions.map(formatDecisionLine).join('\n') : 'No decisions'
}

export function formatDecisionDetail(detail: DecisionDetail): string {
  const { decision } = detail
  const lines = [formatDecisionLine(decision), `revision ${decision.revision}`]
  if (decision.supersededBy) {
    lines.push(`superseded by: ${decision.supersededBy}`)
  }
  for (const [heading, text] of [
    ['Context', decision.context],
    ['Decision', decision.decision],
    ['Consequences', decision.consequences]
  ] as const) {
    if (text) {
      lines.push('', `${heading}:`, text)
    }
  }
  const activity = detail.activity.map(formatActivity)
  lines.push('', 'activity:', ...(activity.length > 0 ? activity : ['  (none)']))
  return lines.join('\n')
}

export function formatDecisionMutation(result: DecisionMutationResult): string {
  return `Saved ${formatDecisionLine(result.decision)}`
}
