export const ISSUE_KINDS = ['bug', 'task', 'test_gap', 'idea'] as const
export type IssueKind = (typeof ISSUE_KINDS)[number]

export const ISSUE_STATUSES = [
  'triage',
  'backlog',
  'todo',
  'in_progress',
  'done',
  'canceled'
] as const
export type IssueStatus = (typeof ISSUE_STATUSES)[number]

export const ISSUE_CANCEL_REASONS = [
  'wont_do',
  'duplicate',
  'already_fixed',
  'cannot_reproduce'
] as const
export type IssueCancelReason = (typeof ISSUE_CANCEL_REASONS)[number]

/** Rank order, urgent first. */
export const ISSUE_PRIORITIES = ['urgent', 'high', 'medium', 'low', 'none'] as const
export type IssuePriority = (typeof ISSUE_PRIORITIES)[number]

export const ISSUE_RELATION_KINDS = ['duplicate_of', 'related', 'blocks'] as const
export type IssueRelationKind = (typeof ISSUE_RELATION_KINDS)[number]

export const DECISION_STATUSES = ['proposed', 'accepted', 'rejected', 'superseded'] as const
export type DecisionStatus = (typeof DECISION_STATUSES)[number]

export const ISSUE_LABEL_COLORS = [
  'gray',
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'blue',
  'purple'
] as const
export type IssueLabelColor = (typeof ISSUE_LABEL_COLORS)[number]

export const ISSUE_DEFAULT_STALE_DAYS = 90
export const ISSUE_DUPLICATE_CLOSED_WINDOW_DAYS = 30

export type IssueLocation = { path: string; line?: number }
export type IssueSessionRef = {
  terminalHandle?: string
  paneKey?: string
  agentSessionId?: string
  worktreeId?: string
}
export type IssueActor =
  | { kind: 'human' }
  | {
      kind: 'agent'
      tool: string
      model: string | null
      session: IssueSessionRef
      worktreeId?: string
      branch?: string
      commit?: string
    }
  | { kind: 'unknown-agent'; worktreeId?: string; branch?: string; commit?: string }

export type IssueLabel = { name: string; color: IssueLabelColor }
export type IssueRelation = {
  kind: IssueRelationKind
  /** display id */
  otherId: string
  direction: 'out' | 'in'
}
export type IssueLinkedWork =
  | { kind: 'worktree'; worktreeId: string; name: string; branch?: string }
  | {
      kind: 'pr'
      provider: 'github'
      number: number
      url: string
      title: string
      state: 'open' | 'closed' | 'merged' | 'draft'
      checks?: 'success' | 'failure' | 'pending' | 'none'
      via: 'started' | 'branch' | 'title' | 'body'
    }
  | { kind: 'session'; session: IssueSessionRef; label: string }

export type IssueRecord = {
  /** immutable */
  uid: string
  /** display id, QRK-42 */
  id: string
  projectKey: string
  number: number
  kind: IssueKind
  title: string
  /** markdown; '' when absent */
  description: string
  status: IssueStatus
  cancelReason: IssueCancelReason | null
  priority: IssuePriority
  labels: IssueLabel[]
  location: IssueLocation | null
  relations: IssueRelation[]
  linkedWork: IssueLinkedWork[]
  filedBy: IssueActor
  workedBy: IssueActor | null
  /** e.g. ['bug-12', 'QRK-7' after a prefix change] */
  aliases: string[]
  /** per issue, starts at 1 */
  revision: number
  /** epoch ms */
  createdAt: number
  updatedAt: number
  lastTouchedAt: number
}
export type IssueActivity = {
  id: string
  subjectUid: string
  subjectId: string
  at: number
  actor: IssueActor
  type:
    | 'created'
    | 'converted'
    | 'comment'
    | 'status'
    | 'edit'
    | 'relation'
    | 'link'
    | 'claim'
    | 'undo'
    | 'workflow'
  /** comment markdown; for `workflow`, the event's summary sentence */
  body?: string
  /** changed fields only */
  from?: Record<string, unknown>
  to?: Record<string, unknown>
}
export type IssueDetail = { issue: IssueRecord; activity: IssueActivity[] }
export type DecisionRecord = {
  uid: string
  id: string
  projectKey: string
  number: number
  title: string
  status: DecisionStatus
  /** display id */
  supersededBy: string | null
  context: string
  decision: string
  consequences: string
  relatedIssueIds: string[]
  filedBy: IssueActor
  aliases: string[]
  revision: number
  createdAt: number
  updatedAt: number
}
export type DecisionDetail = { decision: DecisionRecord; activity: IssueActivity[] }
export type IssueProjectSettings = {
  projectKey: string
  prefix: string
  staleDays: number
  triageSeenAt: number | null
}

/** Mirrors IssueListQuery minus target and limit; kept local so shared types do not import the params file. */
export type IssueSavedViewFilter = {
  status?: IssueStatus[]
  kind?: IssueKind[]
  priority?: IssuePriority[]
  label?: string[]
  filedBy?: ('human' | 'agent')[]
  worktreeId?: string
  text?: string
  readyOnly?: boolean
}
export type IssueSavedView = {
  id: string
  projectKey: string
  name: string
  filter: IssueSavedViewFilter
  createdAt: number
}
export type IssueTriageItem = {
  issue: IssueRecord
  stale: boolean
  duplicateHint: { id: string; title: string; status: IssueStatus }[]
}
export type IssueTriageResult = {
  items: IssueTriageItem[]
  changedByAgents: { activity: IssueActivity; issue: IssueRecord }[]
}
export type LedgerConversionSummary = {
  at: number
  converted: number
  skipped: number
  fromGroup: { issueId: string; groupName: string }[]
  unplaced: { ledgerId: string; entryId: string | null; reason: string }[]
  aliasCollisions: { alias: string; storedAs: string }[]
}
export type IssueSummary = {
  revision: number
  perProject: {
    projectKey: string
    prefix: string
    triageCount: number
    openCount: number
    /** Open workflow approvals plus proposed revisions; absent when the host predates workflows. */
    workflowPendingCount?: number
  }[]
  lastConversion: LedgerConversionSummary | null
}
export type IssuesErrorCode =
  | 'not_found'
  | 'ambiguous'
  | 'conflict'
  | 'invalid_argument'
  | 'unavailable'
export type IssueListResult = { issues: IssueRecord[]; revision: number; projectKeys: string[] }
export type IssueCreateResult =
  | { kind: 'created'; issue: IssueRecord; similar: IssueRecord[]; hint?: string }
  | { kind: 'duplicates'; matches: { issue: IssueRecord; possibleRegression: boolean }[] }
export type IssueMutationResult = { issue: IssueRecord; revision: number }
export type DecisionMutationResult = { decision: DecisionRecord; revision: number }
export type IssueClaimResult = { issue: IssueRecord | null; revision: number }
export type IssueStartReservation = { reservationId: string; expiresAt: number }

export function issuePriorityRank(priority: IssuePriority): number {
  return ISSUE_PRIORITIES.indexOf(priority)
}

export function isIssueClosed(status: IssueStatus): boolean {
  return status === 'done' || status === 'canceled'
}

export function issueLabelColorForName(name: string): IssueLabelColor {
  const normalized = name.trim().toLowerCase()
  let hash = 0
  for (let i = 0; i < normalized.length; i++) {
    hash = (Math.imul(hash, 31) + normalized.charCodeAt(i)) >>> 0
  }
  return ISSUE_LABEL_COLORS[hash % ISSUE_LABEL_COLORS.length]
}
