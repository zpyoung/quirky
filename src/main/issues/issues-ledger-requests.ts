import { IssuesError } from '../../shared/issues/issues-error'
import {
  LedgerError,
  type LedgerEntry,
  type LedgerRequest,
  type LedgerResponse,
  type LedgerState,
  type LedgerTarget
} from '../../shared/ledger'
import { DECISION_STATUSES } from '../../shared/ledger-validation-primitives'
import type { IssueActor, IssueRecord, IssueStatus } from '../../shared/issues/issue-types'
import type { IssueUpdateInput } from '../../shared/rpc-contract/issues-params'
import type { IssueTarget } from './issue-project-resolution'
import {
  decisionToLedgerEntry,
  entryMatchesLedgerFilters,
  issueToLedgerEntry,
  ledgerStateToIssueStatuses
} from './issues-ledger-entries'
import {
  ledgerDescription,
  ledgerLocation,
  ledgerPriority,
  ledgerTypeToKind,
  textField
} from './issues-ledger-mapping'
import type { IssuesService } from './issues-service'

export const UNSUPPORTED_MESSAGE = 'Update Quirky to use Issues for this action'
const LIST_LIMIT = 2000
const STATE_TO_STATUS: Record<LedgerState, { status: IssueStatus; cancelReason?: 'wont_do' }> = {
  open: { status: 'backlog' },
  resolved: { status: 'done' },
  archived: { status: 'canceled', cancelReason: 'wont_do' }
}

/** Builds an old-shape response for the target's ledger summary plus the operation's payload. */
export type LedgerResponder = (
  target: IssueTarget,
  extra: Partial<LedgerResponse>
) => Promise<LedgerResponse>

export function issueTarget(target: LedgerTarget | undefined): IssueTarget {
  if (target?.ledgerId) {
    return { project: target.ledgerId }
  }
  if (target?.owner) {
    return target.owner.tier === 'group' ? { group: target.owner.id } : { project: target.owner.id }
  }
  if (target?.workspaceId) {
    return { workspace: target.workspaceId }
  }
  throw new LedgerError('owner-required', 'A workspace target is required')
}

export function requireId(request: LedgerRequest): string {
  if (!request.id) {
    throw new LedgerError('invalid-request', `${request.operation} requires id`)
  }
  return request.id
}

function isDecisionStatus(value: unknown): value is (typeof DECISION_STATUSES)[number] {
  return DECISION_STATUSES.some((status) => status === value)
}

function contentToLocation(content: Record<string, unknown>): string | undefined {
  const location = ledgerLocation(content)
  if (!location) {
    return undefined
  }
  return location.line === undefined ? location.path : `${location.path}:${location.line}`
}

export async function fileEntry(
  request: LedgerRequest,
  actor: IssueActor,
  service: IssuesService,
  respond: LedgerResponder
): Promise<LedgerResponse> {
  const target = issueTarget(request.target)
  const content = request.content ?? {}
  if (request.type === 'decision') {
    const status = textField(content, 'status')
    const created = await service.createDecision(
      {
        target,
        title: textField(content, 'title'),
        context: textField(content, 'context'),
        decision: textField(content, 'decision'),
        consequences: textField(content, 'consequences'),
        ...(status === 'proposed' || status === 'accepted' ? { status } : {})
      },
      actor
    )
    return respond(target, { entry: decisionToLedgerEntry(created.decision), matches: [] })
  }
  if (!request.type) {
    throw new LedgerError('invalid-request', 'file requires type')
  }
  const location = contentToLocation(content)
  const result = await service.create(
    {
      target,
      kind: ledgerTypeToKind(request.type),
      title: textField(content, 'title'),
      description: ledgerDescription({ content }),
      priority: ledgerPriority(content),
      ...(location ? { location } : {}),
      notDuplicate: false
    },
    actor
  )
  if (result.kind === 'duplicates') {
    return respond(target, { matches: result.matches.map((m) => issueToLedgerEntry(m.issue)) })
  }
  return respond(target, {
    entry: issueToLedgerEntry(result.issue),
    matches: result.similar.map(issueToLedgerEntry)
  })
}

export async function listEntries(
  request: LedgerRequest,
  service: IssuesService,
  respond: LedgerResponder
): Promise<LedgerResponse> {
  const target = issueTarget(request.target)
  const filters = request.filters
  const entries: LedgerEntry[] = []
  if (filters?.type !== 'decision') {
    const { issues } = await service.list({
      target,
      limit: LIST_LIMIT,
      ...(filters?.state ? { status: ledgerStateToIssueStatuses(filters.state) } : {}),
      ...(filters?.type ? { kind: [ledgerTypeToKind(filters.type)] } : {})
    })
    const stale = filters?.stale === undefined ? null : await staleIssueIds(service, target)
    entries.push(
      ...issues
        .filter((issue) => entryMatchesLedgerFilters(issue, filters))
        .filter((issue) => stale === null || stale.has(issue.id) === filters?.stale)
        .map(issueToLedgerEntry)
    )
  }
  if (!filters?.type || filters.type === 'decision') {
    entries.push(
      ...(await service.listDecisions({ target }))
        .map(decisionToLedgerEntry)
        .filter((entry) => !filters?.state || entry.state === filters.state)
    )
  }
  return respond(target, { entries })
}

async function staleIssueIds(service: IssuesService, target: IssueTarget): Promise<Set<string>> {
  const { items } = await service.triage({ target })
  return new Set(items.filter((item) => item.stale).map((item) => item.issue.id))
}

async function findIssueOrNull(
  service: IssuesService,
  id: string,
  target: IssueTarget
): Promise<IssueRecord | null> {
  try {
    return (await service.get({ id, target })).issue
  } catch (error) {
    if (error instanceof IssuesError && error.code === 'not_found') {
      return null
    }
    throw error
  }
}

export async function showEntry(
  service: IssuesService,
  id: string,
  target: IssueTarget
): Promise<LedgerEntry> {
  const issue = await findIssueOrNull(service, id, target)
  if (issue) {
    return issueToLedgerEntry(issue)
  }
  return decisionToLedgerEntry((await service.getDecision({ id, target })).decision)
}

export async function editEntry(
  request: LedgerRequest,
  actor: IssueActor,
  service: IssuesService,
  target: IssueTarget
): Promise<LedgerEntry> {
  const id = requireId(request)
  const content = request.content ?? {}
  const issue = await findIssueOrNull(service, id, target)
  if (!issue) {
    const { decision } = await service.updateDecision(
      {
        id,
        target,
        ifRevision: request.ifRevision,
        ...(typeof content.title === 'string' ? { title: content.title } : {}),
        ...(isDecisionStatus(content.status) ? { status: content.status } : {}),
        ...(typeof content.context === 'string' ? { context: content.context } : {}),
        ...(typeof content.decision === 'string' ? { decision: content.decision } : {}),
        ...(typeof content.consequences === 'string' ? { consequences: content.consequences } : {})
      },
      actor
    )
    return decisionToLedgerEntry(decision)
  }
  const hasPriority = 'severity' in content || 'priority' in content
  const location = contentToLocation(content)
  const updated = await service.update(
    {
      id,
      target,
      ifRevision: request.ifRevision,
      ...(typeof content.title === 'string' ? { title: content.title } : {}),
      ...(typeof content.description === 'string' ? { description: content.description } : {}),
      ...(hasPriority ? { priority: ledgerPriority(content) } : {}),
      ...(location ? { location } : {})
    },
    actor
  )
  return issueToLedgerEntry(updated.issue)
}

/** What one bulk selection resolves to; `update` is null when the issue is already in the wanted state. */
export type PlannedEntryChange = { issue: IssueRecord; update: IssueUpdateInput | null }

export async function planStateChange(
  service: IssuesService,
  target: IssueTarget,
  selection: { id: string; revision?: number },
  state: LedgerState
): Promise<PlannedEntryChange> {
  const issue = await findIssueOrNull(service, selection.id, target)
  if (!issue) {
    throw new LedgerError('unsupported', UNSUPPORTED_MESSAGE)
  }
  const wanted = ledgerStateToIssueStatuses(state)
  if (wanted.includes(issue.status) && (state !== 'open' || issue.status !== 'triage')) {
    return { issue, update: null }
  }
  const next = STATE_TO_STATUS[state]
  return {
    issue,
    update: {
      id: issue.id,
      target,
      ifRevision: selection.revision,
      status: next.status,
      ...(next.cancelReason ? { cancelReason: next.cancelReason } : {})
    }
  }
}

export async function planApprove(
  service: IssuesService,
  target: IssueTarget,
  selection: { id: string; revision: number }
): Promise<PlannedEntryChange> {
  const issue = await findIssueOrNull(service, selection.id, target)
  if (!issue) {
    throw new LedgerError('conflict', 'Bulk selection is stale', { id: selection.id })
  }
  if (issue.status !== 'triage') {
    return { issue, update: null }
  }
  return {
    issue,
    update: { id: issue.id, target, ifRevision: selection.revision, status: 'backlog' }
  }
}

/**
 * Commits every planned change in one transaction, so a stale selection rejects the whole batch.
 * Entries come back in plan order; a repeated id is applied once.
 */
export async function applyPlannedChanges(
  service: IssuesService,
  actor: IssueActor,
  planned: PlannedEntryChange[]
): Promise<LedgerEntry[]> {
  const seen = new Set<string>()
  const updates: IssueUpdateInput[] = []
  for (const { issue, update } of planned) {
    if (update && !seen.has(issue.uid)) {
      seen.add(issue.uid)
      updates.push(update)
    }
  }
  const updated = new Map<string, IssueRecord>()
  for (const issue of await service.updateMany(updates, actor)) {
    updated.set(issue.uid, issue)
  }
  return planned.map(({ issue }) => issueToLedgerEntry(updated.get(issue.uid) ?? issue))
}

export async function setEntryState(
  service: IssuesService,
  actor: IssueActor,
  target: IssueTarget,
  selection: { id: string; revision?: number },
  state: LedgerState
): Promise<LedgerEntry> {
  const [entry] = await applyPlannedChanges(service, actor, [
    await planStateChange(service, target, selection, state)
  ])
  return entry
}
