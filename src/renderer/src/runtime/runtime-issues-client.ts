import type {
  DecisionDetail,
  DecisionMutationResult,
  DecisionRecord,
  IssueClaimResult,
  IssueCreateResult,
  IssueDetail,
  IssueKind,
  IssueLabel,
  IssueListResult,
  IssueMutationResult,
  IssuePriority,
  IssueProjectSettings,
  IssueRecord,
  IssueSavedView,
  IssueSummary,
  IssueTriageResult
} from '../../../shared/issues/issue-types'
import {
  ISSUES_RPC_METHOD,
  ISSUES_RUNTIME_CAPABILITY,
  type DecisionCreateInput,
  type DecisionGetInput,
  type DecisionListInput,
  type DecisionUpdateInput,
  type IssueClaimInput,
  type IssueCommentInput,
  type IssueCreateInput,
  type IssueLabelListInput,
  type IssueLabelSetInput,
  type IssueLinkInput,
  type IssueListQuery,
  type IssueRef,
  type IssueRelateInput,
  type IssueSettingsGetInput,
  type IssueSettingsInput,
  type IssueStartWorkInput,
  type IssueSummaryQuery,
  type IssueTriageQuery,
  type IssueTriageSeenInput,
  type IssueUndoInput,
  type IssueUpdateInput,
  type IssueViewDeleteInput,
  type IssueViewListInput,
  type IssueViewSaveInput
} from '../../../shared/rpc-contract/issues-params'
import type { LedgerEntry, LedgerTarget } from '../../../shared/ledger'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { deriveIssuePrefix } from '../../../shared/issues/issue-ids'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from './runtime-rpc-client'
import { RuntimeRpcCallError } from './runtime-rpc-result'
import { requestLedger } from './runtime-ledger-client'

/** Where an Issues request is scoped; the params module exports the schema but no type for it. */
export type IssueTarget = IssueListQuery['target']

const LEDGER_CAPABILITY = 'ledger.v1'
const HOST_MODE_TTL_MS = 60_000

export type IssuesHostMode = 'issues' | 'legacy-ledger'

/** An RPC failure from an `issues.*` method, with the wire `code` and `data` readable. */
export class IssuesRpcError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly data?: Record<string, unknown>
  ) {
    super(message)
    this.name = 'IssuesRpcError'
  }
}

/** Thrown by every mutation against a host that only has the old ledger. */
export class IssuesReadOnlyHostError extends Error {
  readonly code = 'read_only_host'
  constructor() {
    super('This host needs an update to edit issues')
    this.name = 'IssuesReadOnlyHostError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function mapIssuesRpcError(error: unknown): unknown {
  if (error instanceof RuntimeRpcCallError) {
    const data = error.response.error.data
    return new IssuesRpcError(error.code, error.message, isRecord(data) ? data : undefined)
  }
  return error
}

function isIssueRecord(value: unknown): value is IssueRecord {
  return (
    isRecord(value) &&
    typeof value.uid === 'string' &&
    typeof value.id === 'string' &&
    typeof value.revision === 'number'
  )
}

/** The issue another actor saved first, read from a `conflict` error; null for any other error. */
export function issuesConflictCurrent(error: unknown): IssueRecord | null {
  if (!(error instanceof IssuesRpcError) || error.code !== 'conflict') {
    return null
  }
  const current = error.data?.current
  return isIssueRecord(current) ? current : null
}

export function isIssuesReadOnlyHostError(error: unknown): error is IssuesReadOnlyHostError {
  return error instanceof IssuesReadOnlyHostError
}

const hostModeCache = new Map<string, { mode: IssuesHostMode; at: number }>()

export function clearIssuesHostModeCache(): void {
  hostModeCache.clear()
}

/**
 * Whether the host behind `client` serves `issues.*` (normal) or only the old ledger (read-only).
 * Throws `unavailable` when it has neither.
 */
export async function probeIssuesHostMode(client: RuntimeClientTarget): Promise<IssuesHostMode> {
  if (client.kind === 'local') {
    return 'issues'
  }
  const cached = hostModeCache.get(client.environmentId)
  if (cached && Date.now() - cached.at < HOST_MODE_TTL_MS) {
    return cached.mode
  }
  let mode: IssuesHostMode
  if (await runtimeEnvironmentSupportsCapability(client.environmentId, ISSUES_RUNTIME_CAPABILITY)) {
    mode = 'issues'
  } else if (await runtimeEnvironmentSupportsCapability(client.environmentId, LEDGER_CAPABILITY)) {
    mode = 'legacy-ledger'
  } else {
    throw new IssuesRpcError('unavailable', 'This host does not support Issues')
  }
  hostModeCache.set(client.environmentId, { mode, at: Date.now() })
  return mode
}

async function callIssues<TResult>(
  client: RuntimeClientTarget,
  method: string,
  params: unknown
): Promise<TResult> {
  try {
    return await callRuntimeRpc<TResult>(client, method, params)
  } catch (error) {
    throw mapIssuesRpcError(error)
  }
}

function environmentIdOf(client: RuntimeClientTarget): string | undefined {
  return client.kind === 'environment' ? client.environmentId : undefined
}

function stripKeyPrefix(key: string, prefix: string): string | null {
  return key.startsWith(prefix) ? key.slice(prefix.length) : null
}

function legacyLedgerTarget(target: IssueTarget): LedgerTarget | undefined {
  if (target.workspace) {
    return { workspaceId: target.workspace }
  }
  if (target.group) {
    return { owner: { tier: 'group', id: target.group } }
  }
  if (target.project) {
    const folderId = stripKeyPrefix(target.project, 'folder:')
    if (folderId) {
      return { workspaceId: folderId }
    }
    return {
      owner: { tier: 'project', id: stripKeyPrefix(target.project, 'project:') ?? target.project }
    }
  }
  return undefined
}

const LEDGER_TYPE_TO_KIND: Partial<Record<LedgerEntry['type'], IssueKind>> = {
  bug: 'bug',
  deferred: 'task',
  'test-gap': 'test_gap',
  proposal: 'idea'
}

function legacyPriority(content: Record<string, unknown>): IssuePriority {
  const raw = content.severity ?? content.priority
  if (raw === 'critical') {
    return 'urgent'
  }
  return raw === 'high' || raw === 'medium' || raw === 'low' ? raw : 'none'
}

function legacyLocation(file: unknown): IssueRecord['location'] {
  if (typeof file !== 'string' || file.length === 0) {
    return null
  }
  const colon = file.lastIndexOf(':')
  const line = colon > 0 ? Number(file.slice(colon + 1)) : Number.NaN
  return Number.isInteger(line) && line > 0 ? { path: file.slice(0, colon), line } : { path: file }
}

function legacyActor(entry: LedgerEntry): IssueRecord['filedBy'] {
  const actor = entry.latestContentActor
  if (actor.kind === 'human') {
    return { kind: 'human' }
  }
  if (actor.kind === 'agent') {
    return {
      kind: 'agent',
      tool: actor.tool ?? 'agent',
      model: actor.model,
      session: {}
    }
  }
  return { kind: 'unknown-agent' }
}

/** Maps one old-ledger entry to an issue; decisions have no issue equivalent and map to null. */
export function legacyLedgerEntryToIssue(entry: LedgerEntry, ledgerId: string): IssueRecord | null {
  const kind = LEDGER_TYPE_TO_KIND[entry.type]
  if (!kind) {
    return null
  }
  const content = entry.content
  const status =
    entry.state === 'resolved' ? 'done' : entry.state === 'archived' ? 'canceled' : 'backlog'
  const updatedAt = Date.parse(entry.updatedAt) || 0
  return {
    uid: `${ledgerId}:${entry.id}`,
    id: entry.id,
    projectKey: ledgerId,
    number: entry.sequence,
    kind,
    title: typeof content.title === 'string' ? content.title : entry.id,
    description: typeof content.description === 'string' ? content.description : '',
    status,
    cancelReason: status === 'canceled' ? 'wont_do' : null,
    priority: legacyPriority(content),
    labels: [],
    location: legacyLocation(content.file),
    relations: [],
    linkedWork: [],
    filedBy: legacyActor(entry),
    workedBy: null,
    aliases: [],
    revision: entry.revision,
    createdAt: Date.parse(entry.createdAt) || 0,
    updatedAt,
    lastTouchedAt: updatedAt
  }
}

async function legacyList(
  client: RuntimeClientTarget,
  query: IssueListQuery
): Promise<IssueListResult> {
  const response = await requestLedger(
    { operation: 'list', target: legacyLedgerTarget(query.target) },
    environmentIdOf(client)
  )
  const ledgerId = response.ledger?.ledgerId ?? ''
  const issues = (response.entries ?? [])
    .map((entry) => legacyLedgerEntryToIssue(entry, ledgerId))
    .filter((issue): issue is IssueRecord => issue !== null)
  return {
    issues,
    revision: response.ledger?.revision ?? 0,
    projectKeys: ledgerId ? [ledgerId] : []
  }
}

async function legacySummary(client: RuntimeClientTarget): Promise<IssueSummary> {
  const response = await requestLedger({ operation: 'catalog' }, environmentIdOf(client))
  const ledgers = response.ledgers ?? []
  return {
    revision: ledgers.reduce((max, ledger) => Math.max(max, ledger.revision), 0),
    perProject: ledgers.map((ledger) => ({
      projectKey: ledger.ledgerId,
      prefix: deriveIssuePrefix(ledger.owner?.id ?? ledger.ledgerId),
      triageCount: 0,
      openCount: ledger.entryCount
    })),
    lastConversion: null
  }
}

async function legacyGet(client: RuntimeClientTarget, ref: IssueRef): Promise<IssueDetail> {
  const { issues } = await legacyList(client, { target: ref.target ?? {} })
  const issue = issues.find((candidate) => candidate.id === ref.id)
  if (!issue) {
    throw new IssuesRpcError('not_found', `No issue ${ref.id}`)
  }
  return { issue, activity: [] }
}

/** Runs `native` on an Issues host and `legacy` on a ledger-only host; mutations pass no `legacy`. */
async function dispatchByHostMode<TResult>(
  client: RuntimeClientTarget,
  native: () => Promise<TResult>,
  legacy?: () => Promise<TResult> | TResult
): Promise<TResult> {
  if ((await probeIssuesHostMode(client)) === 'issues') {
    return native()
  }
  if (!legacy) {
    throw new IssuesReadOnlyHostError()
  }
  return legacy()
}

export function issuesList(client: RuntimeClientTarget, query: IssueListQuery) {
  return dispatchByHostMode(
    client,
    () => callIssues<IssueListResult>(client, ISSUES_RPC_METHOD.list, query),
    () => legacyList(client, query)
  )
}

export function issuesSummary(client: RuntimeClientTarget, query: IssueSummaryQuery) {
  return dispatchByHostMode(
    client,
    () => callIssues<IssueSummary>(client, ISSUES_RPC_METHOD.summary, query),
    () => legacySummary(client)
  )
}

export function issuesGet(client: RuntimeClientTarget, ref: IssueRef) {
  return dispatchByHostMode(
    client,
    () => callIssues<IssueDetail>(client, ISSUES_RPC_METHOD.get, ref),
    () => legacyGet(client, ref)
  )
}

export function issuesTriage(client: RuntimeClientTarget, query: IssueTriageQuery) {
  return dispatchByHostMode(
    client,
    () => callIssues<IssueTriageResult>(client, ISSUES_RPC_METHOD.triage, query),
    () => ({ items: [], changedByAgents: [] })
  )
}

export function issuesLabelsList(client: RuntimeClientTarget, input: IssueLabelListInput) {
  return dispatchByHostMode(
    client,
    () => callIssues<IssueLabel[]>(client, ISSUES_RPC_METHOD.labelsList, input),
    () => []
  )
}

export function issuesViewsList(client: RuntimeClientTarget, input: IssueViewListInput) {
  return dispatchByHostMode(
    client,
    () => callIssues<IssueSavedView[]>(client, ISSUES_RPC_METHOD.viewsList, input),
    () => []
  )
}

export function issuesDecisionsList(client: RuntimeClientTarget, input: DecisionListInput) {
  return dispatchByHostMode(
    client,
    () => callIssues<DecisionRecord[]>(client, ISSUES_RPC_METHOD.decisionsList, input),
    () => []
  )
}

export function issuesDecisionsGet(client: RuntimeClientTarget, input: DecisionGetInput) {
  return dispatchByHostMode(client, () =>
    callIssues<DecisionDetail>(client, ISSUES_RPC_METHOD.decisionsGet, input)
  )
}

export function issuesSettingsGet(client: RuntimeClientTarget, input: IssueSettingsGetInput) {
  return dispatchByHostMode(client, () =>
    callIssues<IssueProjectSettings>(client, ISSUES_RPC_METHOD.settingsGet, input)
  )
}

export function issuesCreate(client: RuntimeClientTarget, input: IssueCreateInput) {
  return dispatchByHostMode(client, () =>
    callIssues<IssueCreateResult>(client, ISSUES_RPC_METHOD.create, input)
  )
}

export function issuesUpdate(client: RuntimeClientTarget, input: IssueUpdateInput) {
  return dispatchByHostMode(client, () =>
    callIssues<IssueMutationResult>(client, ISSUES_RPC_METHOD.update, input)
  )
}

export function issuesComment(client: RuntimeClientTarget, input: IssueCommentInput) {
  return dispatchByHostMode(client, () =>
    callIssues<IssueMutationResult>(client, ISSUES_RPC_METHOD.comment, input)
  )
}

export function issuesRelate(client: RuntimeClientTarget, input: IssueRelateInput) {
  return dispatchByHostMode(client, () =>
    callIssues<IssueMutationResult>(client, ISSUES_RPC_METHOD.relate, input)
  )
}

export function issuesLink(client: RuntimeClientTarget, input: IssueLinkInput) {
  return dispatchByHostMode(client, () =>
    callIssues<IssueMutationResult>(client, ISSUES_RPC_METHOD.link, input)
  )
}

export function issuesStartWork(client: RuntimeClientTarget, input: IssueStartWorkInput) {
  return dispatchByHostMode(client, () =>
    callIssues<IssueMutationResult>(client, ISSUES_RPC_METHOD.startWork, input)
  )
}

export function issuesClaim(client: RuntimeClientTarget, input: IssueClaimInput) {
  return dispatchByHostMode(client, () =>
    callIssues<IssueClaimResult>(client, ISSUES_RPC_METHOD.claim, input)
  )
}

export function issuesTriageSeen(client: RuntimeClientTarget, input: IssueTriageSeenInput) {
  return dispatchByHostMode(client, () =>
    callIssues<void>(client, ISSUES_RPC_METHOD.triageSeen, input)
  )
}

export function issuesUndo(client: RuntimeClientTarget, input: IssueUndoInput) {
  return dispatchByHostMode(client, () =>
    callIssues<IssueMutationResult>(client, ISSUES_RPC_METHOD.undo, input)
  )
}

export function issuesSettingsSet(client: RuntimeClientTarget, input: IssueSettingsInput) {
  return dispatchByHostMode(client, () =>
    callIssues<IssueProjectSettings>(client, ISSUES_RPC_METHOD.settingsSet, input)
  )
}

export function issuesLabelsSet(client: RuntimeClientTarget, input: IssueLabelSetInput) {
  return dispatchByHostMode(client, () =>
    callIssues<IssueLabel>(client, ISSUES_RPC_METHOD.labelsSet, input)
  )
}

export function issuesViewsSave(client: RuntimeClientTarget, input: IssueViewSaveInput) {
  return dispatchByHostMode(client, () =>
    callIssues<IssueSavedView>(client, ISSUES_RPC_METHOD.viewsSave, input)
  )
}

export function issuesViewsDelete(client: RuntimeClientTarget, input: IssueViewDeleteInput) {
  return dispatchByHostMode(client, () =>
    callIssues<void>(client, ISSUES_RPC_METHOD.viewsDelete, input)
  )
}

export function issuesDecisionsCreate(client: RuntimeClientTarget, input: DecisionCreateInput) {
  return dispatchByHostMode(client, () =>
    callIssues<DecisionMutationResult>(client, ISSUES_RPC_METHOD.decisionsCreate, input)
  )
}

export function issuesDecisionsUpdate(client: RuntimeClientTarget, input: DecisionUpdateInput) {
  return dispatchByHostMode(client, () =>
    callIssues<DecisionMutationResult>(client, ISSUES_RPC_METHOD.decisionsUpdate, input)
  )
}
