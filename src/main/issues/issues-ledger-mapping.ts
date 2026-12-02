import type {
  LedgerActor,
  LedgerEntry,
  LedgerEntryType,
  LedgerOrigin,
  LedgerState
} from '../../shared/ledger'
import type {
  IssueActor,
  IssueCancelReason,
  IssueKind,
  IssueLocation,
  IssuePriority,
  IssueStatus
} from '../../shared/issues/issue-types'
import type { ActivityDraft } from './issues-activity'

const LABELED_FIELDS: readonly { key: string; label: string }[] = [
  { key: 'why_deferred', label: 'Why deferred' },
  { key: 'reason_skipped', label: 'Reason skipped' },
  { key: 'context', label: 'Context' },
  { key: 'recommendation', label: 'Recommendation' },
  { key: 'decision', label: 'Decision' },
  { key: 'consequences', label: 'Consequences' }
]

export function ledgerTypeToKind(type: Exclude<LedgerEntryType, 'decision'>): IssueKind {
  switch (type) {
    case 'bug':
      return 'bug'
    case 'deferred':
      return 'task'
    case 'test-gap':
      return 'test_gap'
    case 'proposal':
      return 'idea'
  }
}

export function ledgerStateToStatus(state: LedgerState): {
  status: IssueStatus
  cancelReason: IssueCancelReason | null
} {
  switch (state) {
    case 'open':
      return { status: 'backlog', cancelReason: null }
    case 'resolved':
      return { status: 'done', cancelReason: null }
    case 'archived':
      return { status: 'canceled', cancelReason: 'wont_do' }
  }
}

export function textField(content: Record<string, unknown>, key: string): string {
  const value = content[key]
  return typeof value === 'string' ? value : ''
}

export function ledgerPriority(content: Record<string, unknown>): IssuePriority {
  const level = textField(content, 'severity') || textField(content, 'priority')
  switch (level) {
    case 'critical':
      return 'urgent'
    case 'high':
      return 'high'
    case 'medium':
      return 'medium'
    case 'low':
      return 'low'
    default:
      return 'none'
  }
}

/** Accepts a `path:line` string or a structured location, taking its path and line. */
export function ledgerLocation(content: Record<string, unknown>): IssueLocation | null {
  const value = content.file ?? content.file_under_test
  if (typeof value === 'string') {
    const colon = value.lastIndexOf(':')
    const line = colon > 0 ? Number(value.slice(colon + 1)) : Number.NaN
    if (Number.isInteger(line) && line > 0) {
      return { path: value.slice(0, colon), line }
    }
    return value.length > 0 ? { path: value } : null
  }
  if (typeof value === 'object' && value !== null && 'path' in value) {
    const path = value.path
    const line = 'line' in value ? value.line : undefined
    if (typeof path === 'string' && path.length > 0) {
      return typeof line === 'number' && Number.isInteger(line) && line > 0
        ? { path, line }
        : { path }
    }
  }
  return null
}

export function ledgerActorToIssueActor(actor: LedgerActor, origin: LedgerOrigin): IssueActor {
  const workspace = {
    ...(origin.workspaceId ? { worktreeId: origin.workspaceId } : {}),
    ...(origin.branch ? { branch: origin.branch } : {})
  }
  switch (actor.kind) {
    case 'human':
      return { kind: 'human' }
    case 'agent':
      return {
        kind: 'agent',
        tool: actor.tool ?? 'unknown',
        model: actor.model,
        session: actor.providerSessionId ? { agentSessionId: actor.providerSessionId } : {},
        ...workspace
      }
    case 'import':
      return actor.initiator
        ? ledgerActorToIssueActor(actor.initiator, origin)
        : { kind: 'unknown-agent', ...workspace }
    case 'unknown':
      return { kind: 'unknown-agent', ...workspace }
  }
}

/** The entry's description followed by a labeled paragraph for each other non-empty text field. */
export function ledgerDescription(entry: Pick<LedgerEntry, 'content'>): string {
  const paragraphs = [textField(entry.content, 'description')]
  for (const { key, label } of LABELED_FIELDS) {
    const text = textField(entry.content, key)
    if (text.trim().length > 0) {
      paragraphs.push(`**${label}:** ${text}`)
    }
  }
  return paragraphs.filter((paragraph) => paragraph.trim().length > 0).join('\n\n')
}

export function ledgerFiledBy(entry: LedgerEntry): IssueActor {
  const first = [...entry.history].sort((a, b) => a.revision - b.revision)[0]
  return ledgerActorToIssueActor(first?.actor ?? entry.latestContentActor, entry.origin)
}

function changedValue(
  snapshot: { content: Record<string, unknown>; state: LedgerState; reviewed: boolean } | null,
  field: string
): unknown {
  if (!snapshot) {
    return null
  }
  if (field === 'state') {
    return ledgerStateToStatus(snapshot.state).status
  }
  if (field === 'reviewed') {
    return snapshot.reviewed
  }
  return snapshot.content[field] ?? null
}

/** One activity draft per ledger history item, keeping its timestamp and actor kind. */
export function ledgerHistoryActivity(entry: LedgerEntry, subjectUid: string): ActivityDraft[] {
  return entry.history.map((change) => {
    const from: Record<string, unknown> = {}
    const to: Record<string, unknown> = {}
    for (const field of change.changedFields) {
      const key = field === 'state' ? 'status' : field
      from[key] = changedValue(change.before, field)
      to[key] = changedValue(change.after, field)
    }
    return {
      subjectUid,
      actor: ledgerActorToIssueActor(change.actor, entry.origin),
      type: change.before === null ? 'created' : 'edit',
      at: isoToMs(change.at),
      ...(change.before === null ? {} : { from }),
      to
    }
  })
}

export function isoToMs(iso: string): number {
  return Date.parse(iso)
}
