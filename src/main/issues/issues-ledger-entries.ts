import type {
  LedgerActor,
  LedgerEntry,
  LedgerEntryType,
  LedgerFilters,
  LedgerState
} from '../../shared/ledger'
import type {
  DecisionRecord,
  IssueActor,
  IssueKind,
  IssuePriority,
  IssueRecord,
  IssueStatus
} from '../../shared/issues/issue-types'

const OPEN_STATUSES: readonly IssueStatus[] = ['triage', 'backlog', 'todo', 'in_progress']

export function issueKindToLedgerType(kind: IssueKind): Exclude<LedgerEntryType, 'decision'> {
  switch (kind) {
    case 'bug':
      return 'bug'
    case 'task':
      return 'deferred'
    case 'test_gap':
      return 'test-gap'
    case 'idea':
      return 'proposal'
  }
}

export function issueStatusToLedgerState(status: IssueStatus): LedgerState {
  switch (status) {
    case 'done':
      return 'resolved'
    case 'canceled':
      return 'archived'
    case 'triage':
    case 'backlog':
    case 'todo':
    case 'in_progress':
      return 'open'
  }
}

export function ledgerStateToIssueStatuses(state: LedgerState): IssueStatus[] {
  switch (state) {
    case 'open':
      return [...OPEN_STATUSES]
    case 'resolved':
      return ['done']
    case 'archived':
      return ['canceled']
  }
}

function priorityToSeverity(priority: IssuePriority): string {
  switch (priority) {
    case 'urgent':
      return 'critical'
    case 'high':
    case 'medium':
    case 'low':
      return priority
    case 'none':
      return 'low'
  }
}

function priorityToLedgerPriority(priority: IssuePriority): string | undefined {
  switch (priority) {
    case 'urgent':
    case 'high':
      return 'high'
    case 'medium':
    case 'low':
      return priority
    case 'none':
      return undefined
  }
}

function issueActorToLedgerActor(actor: IssueActor): LedgerActor {
  switch (actor.kind) {
    case 'human':
      return { kind: 'human', model: null, providerSessionId: null }
    case 'agent':
      return {
        kind: 'agent',
        tool: actor.tool,
        model: actor.model,
        providerSessionId: actor.session.agentSessionId ?? null
      }
    case 'unknown-agent':
      return { kind: 'unknown', model: null, providerSessionId: null }
  }
}

export function locationToFile(location: IssueRecord['location']): string | undefined {
  if (!location) {
    return undefined
  }
  return location.line === undefined ? location.path : `${location.path}:${location.line}`
}

export function issueToLedgerEntry(issue: IssueRecord): LedgerEntry {
  const type = issueKindToLedgerType(issue.kind)
  const file = locationToFile(issue.location)
  const priority = priorityToLedgerPriority(issue.priority)
  return {
    id: issue.id,
    type,
    sequence: issue.number,
    revision: issue.revision,
    state: issueStatusToLedgerState(issue.status),
    reviewed: issue.status !== 'triage',
    origin: {
      ...(issue.filedBy.kind === 'human' || !issue.filedBy.worktreeId
        ? {}
        : { workspaceId: issue.filedBy.worktreeId }),
      ...(issue.filedBy.kind === 'human' || !issue.filedBy.branch
        ? {}
        : { branch: issue.filedBy.branch })
    },
    createdAt: new Date(issue.createdAt).toISOString(),
    updatedAt: new Date(issue.updatedAt).toISOString(),
    history: [],
    latestContentActor: issueActorToLedgerActor(issue.filedBy),
    content: {
      title: issue.title,
      description: issue.description,
      ...(type === 'bug' ? { severity: priorityToSeverity(issue.priority) } : {}),
      ...(type === 'deferred' && priority ? { priority } : {}),
      ...(file ? { file } : {})
    }
  }
}

function decisionStatusToLedger(status: DecisionRecord['status']): string {
  return status === 'rejected' ? 'superseded' : status
}

export function decisionToLedgerEntry(decision: DecisionRecord): LedgerEntry {
  return {
    id: decision.id,
    type: 'decision',
    sequence: decision.number,
    revision: decision.revision,
    state: 'open',
    reviewed: true,
    origin: {},
    createdAt: new Date(decision.createdAt).toISOString(),
    updatedAt: new Date(decision.updatedAt).toISOString(),
    history: [],
    latestContentActor: issueActorToLedgerActor(decision.filedBy),
    content: {
      title: decision.title,
      context: decision.context,
      decision: decision.decision,
      consequences: decision.consequences,
      status: decisionStatusToLedger(decision.status)
    }
  }
}

function normalizeWorkspace(id: string): string {
  return id.startsWith('folder:') ? id.slice('folder:'.length) : id
}

/** Ledger filters that have no Issues query equivalent, applied to the translated entries. */
export function entryMatchesLedgerFilters(
  issue: IssueRecord,
  filters: LedgerFilters | undefined
): boolean {
  if (!filters) {
    return true
  }
  if (filters.reviewed !== undefined && filters.reviewed !== (issue.status !== 'triage')) {
    return false
  }
  const filedBy = issue.filedBy
  const worktreeId = filedBy.kind === 'human' ? undefined : filedBy.worktreeId
  if (
    filters.workspaceId !== undefined &&
    (worktreeId === undefined ||
      normalizeWorkspace(worktreeId) !== normalizeWorkspace(filters.workspaceId))
  ) {
    return false
  }
  const branch = filedBy.kind === 'human' ? undefined : filedBy.branch
  return filters.branch === undefined || filters.branch === branch
}
