import type {
  DecisionDetail,
  DecisionMutationResult,
  DecisionRecord,
  IssueClaimResult,
  IssueCreateResult,
  IssueDetail,
  IssueLabel,
  IssueListResult,
  IssueMutationResult,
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
  type IssueTarget,
  type IssueTriageQuery,
  type IssueTriageSeenInput,
  type IssueUndoInput,
  type IssueUpdateInput,
  type IssueViewDeleteInput,
  type IssueViewListInput,
  type IssueViewSaveInput
} from '../../../shared/rpc-contract/issues-params'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from './runtime-rpc-client'
import { RuntimeRpcCallError } from './runtime-rpc-result'

export type { IssueTarget }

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

async function callIssues<TResult>(
  client: RuntimeClientTarget,
  method: string,
  params: unknown
): Promise<TResult> {
  if (
    client.kind === 'environment' &&
    !(await runtimeEnvironmentSupportsCapability(client.environmentId, ISSUES_RUNTIME_CAPABILITY))
  ) {
    throw new IssuesReadOnlyHostError()
  }
  try {
    return await callRuntimeRpc<TResult>(client, method, params)
  } catch (error) {
    throw mapIssuesRpcError(error)
  }
}

export function issuesList(client: RuntimeClientTarget, query: IssueListQuery) {
  return callIssues<IssueListResult>(client, ISSUES_RPC_METHOD.list, query)
}

export function issuesSummary(client: RuntimeClientTarget, query: IssueSummaryQuery) {
  return callIssues<IssueSummary>(client, ISSUES_RPC_METHOD.summary, query)
}

export function issuesGet(client: RuntimeClientTarget, ref: IssueRef) {
  return callIssues<IssueDetail>(client, ISSUES_RPC_METHOD.get, ref)
}

export function issuesTriage(client: RuntimeClientTarget, query: IssueTriageQuery) {
  return callIssues<IssueTriageResult>(client, ISSUES_RPC_METHOD.triage, query)
}

export function issuesLabelsList(client: RuntimeClientTarget, input: IssueLabelListInput) {
  return callIssues<IssueLabel[]>(client, ISSUES_RPC_METHOD.labelsList, input)
}

export function issuesViewsList(client: RuntimeClientTarget, input: IssueViewListInput) {
  return callIssues<IssueSavedView[]>(client, ISSUES_RPC_METHOD.viewsList, input)
}

export function issuesDecisionsList(client: RuntimeClientTarget, input: DecisionListInput) {
  return callIssues<DecisionRecord[]>(client, ISSUES_RPC_METHOD.decisionsList, input)
}

export function issuesDecisionsGet(client: RuntimeClientTarget, input: DecisionGetInput) {
  return callIssues<DecisionDetail>(client, ISSUES_RPC_METHOD.decisionsGet, input)
}

export function issuesSettingsGet(client: RuntimeClientTarget, input: IssueSettingsGetInput) {
  return callIssues<IssueProjectSettings>(client, ISSUES_RPC_METHOD.settingsGet, input)
}

export function issuesCreate(client: RuntimeClientTarget, input: IssueCreateInput) {
  return callIssues<IssueCreateResult>(client, ISSUES_RPC_METHOD.create, input)
}

export function issuesUpdate(client: RuntimeClientTarget, input: IssueUpdateInput) {
  return callIssues<IssueMutationResult>(client, ISSUES_RPC_METHOD.update, input)
}

export function issuesComment(client: RuntimeClientTarget, input: IssueCommentInput) {
  return callIssues<IssueMutationResult>(client, ISSUES_RPC_METHOD.comment, input)
}

export function issuesRelate(client: RuntimeClientTarget, input: IssueRelateInput) {
  return callIssues<IssueMutationResult>(client, ISSUES_RPC_METHOD.relate, input)
}

export function issuesLink(client: RuntimeClientTarget, input: IssueLinkInput) {
  return callIssues<IssueMutationResult>(client, ISSUES_RPC_METHOD.link, input)
}

export function issuesStartWork(client: RuntimeClientTarget, input: IssueStartWorkInput) {
  return callIssues<IssueMutationResult>(client, ISSUES_RPC_METHOD.startWork, input)
}

export function issuesClaim(client: RuntimeClientTarget, input: IssueClaimInput) {
  return callIssues<IssueClaimResult>(client, ISSUES_RPC_METHOD.claim, input)
}

export function issuesTriageSeen(client: RuntimeClientTarget, input: IssueTriageSeenInput) {
  return callIssues<void>(client, ISSUES_RPC_METHOD.triageSeen, input)
}

export function issuesUndo(client: RuntimeClientTarget, input: IssueUndoInput) {
  return callIssues<IssueMutationResult>(client, ISSUES_RPC_METHOD.undo, input)
}

export function issuesSettingsSet(client: RuntimeClientTarget, input: IssueSettingsInput) {
  return callIssues<IssueProjectSettings>(client, ISSUES_RPC_METHOD.settingsSet, input)
}

export function issuesLabelsSet(client: RuntimeClientTarget, input: IssueLabelSetInput) {
  return callIssues<IssueLabel>(client, ISSUES_RPC_METHOD.labelsSet, input)
}

export function issuesViewsSave(client: RuntimeClientTarget, input: IssueViewSaveInput) {
  return callIssues<IssueSavedView>(client, ISSUES_RPC_METHOD.viewsSave, input)
}

export function issuesViewsDelete(client: RuntimeClientTarget, input: IssueViewDeleteInput) {
  return callIssues<void>(client, ISSUES_RPC_METHOD.viewsDelete, input)
}

export function issuesDecisionsCreate(client: RuntimeClientTarget, input: DecisionCreateInput) {
  return callIssues<DecisionMutationResult>(client, ISSUES_RPC_METHOD.decisionsCreate, input)
}

export function issuesDecisionsUpdate(client: RuntimeClientTarget, input: DecisionUpdateInput) {
  return callIssues<DecisionMutationResult>(client, ISSUES_RPC_METHOD.decisionsUpdate, input)
}
