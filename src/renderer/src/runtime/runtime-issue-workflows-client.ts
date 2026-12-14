import { ISSUE_WORKFLOWS_RUNTIME_CAPABILITY } from '../../../shared/issues/workflows/workflow-capability'
import type {
  CapSummary,
  ContinuingWork,
  SaveWorkflowResult,
  WorkflowDetail,
  WorkflowDryRun,
  WorkflowEvent,
  WorkflowHostSettings,
  WorkflowRunDetail,
  WorkflowRunPreview,
  WorkflowRunSummary,
  WorkflowSummary
} from '../../../shared/issues/workflows/workflow-run-types'
import type { WorkflowProblem } from '../../../shared/issues/workflows/workflow-types'
import {
  ISSUE_WORKFLOWS_RPC_METHOD,
  type IssueWorkflowGetParams,
  type IssueWorkflowListParams,
  type IssueWorkflowMatchesParams,
  type IssueWorkflowPreviewParams,
  type IssueWorkflowRefParams,
  type IssueWorkflowReorderParams,
  type IssueWorkflowReviewParams,
  type IssueWorkflowRunsApproveParams,
  type IssueWorkflowRunsCancelParams,
  type IssueWorkflowRunsContinueParams,
  type IssueWorkflowRunsDismissParams,
  type IssueWorkflowRunsGetParams,
  type IssueWorkflowRunsListParams,
  type IssueWorkflowRunsReleaseParams,
  type IssueWorkflowRunsRetryParams,
  type IssueWorkflowRunsStartParams,
  type IssueWorkflowSaveParams,
  type IssueWorkflowSetEnabledParams,
  type IssueWorkflowSettingsSetParams,
  type IssueWorkflowTestParams,
  type IssueWorkflowValidateParams
} from '../../../shared/rpc-contract/issue-workflows-params'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from './runtime-rpc-client'
import { RuntimeRpcCallError } from './runtime-rpc-result'

const SUPPORT_TTL_MS = 60_000

/** An RPC failure from an `issues.workflows.*` method, with the wire `code` and `data` readable. */
export class IssueWorkflowsRpcError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly data?: Record<string, unknown>
  ) {
    super(message)
    this.name = 'IssueWorkflowsRpcError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function mapRpcError(error: unknown): unknown {
  if (error instanceof RuntimeRpcCallError) {
    const data = error.response.error.data
    return new IssueWorkflowsRpcError(error.code, error.message, isRecord(data) ? data : undefined)
  }
  return error
}

/** The wire reason a conflict carries (`proposal_changed`, `preview_stale`), or null for any other error. */
export function issueWorkflowsConflictReason(error: unknown): string | null {
  if (!(error instanceof IssueWorkflowsRpcError) || error.code !== 'conflict') {
    return null
  }
  const reason = error.data?.reason
  return typeof reason === 'string' ? reason : null
}

const supportCache = new Map<string, { supported: boolean; at: number }>()

export function clearIssueWorkflowsSupportCache(): void {
  supportCache.clear()
}

/**
 * Whether the host behind `client` serves `issues.workflows.*`. This build's own runtime always
 * does; a paired host is asked for the capability, and an older host never gets a call.
 */
export async function issueWorkflowsSupported(client: RuntimeClientTarget): Promise<boolean> {
  if (client.kind === 'local') {
    return true
  }
  const cached = supportCache.get(client.environmentId)
  if (cached && Date.now() - cached.at < SUPPORT_TTL_MS) {
    return cached.supported
  }
  const supported = await runtimeEnvironmentSupportsCapability(
    client.environmentId,
    ISSUE_WORKFLOWS_RUNTIME_CAPABILITY
  )
  supportCache.set(client.environmentId, { supported, at: Date.now() })
  return supported
}

async function call<TResult>(
  client: RuntimeClientTarget,
  method: string,
  params: unknown
): Promise<TResult> {
  try {
    return await callRuntimeRpc<TResult>(client, method, params)
  } catch (error) {
    throw mapRpcError(error)
  }
}

export type IssueWorkflowsListResult = {
  workflows: WorkflowSummary[]
  settings: WorkflowHostSettings
}
export type IssueWorkflowsRunsListResult = { runs: WorkflowRunSummary[]; recent: WorkflowEvent[] }
export type IssueWorkflowsMatchesResult = { workflowRev: number; issues: string[] }
export type IssueWorkflowsPreviewResult = {
  workflowRev: number
  items: WorkflowRunPreview[]
  capSummary: CapSummary
}

const METHOD = ISSUE_WORKFLOWS_RPC_METHOD

export function issueWorkflowsList(client: RuntimeClientTarget, params: IssueWorkflowListParams) {
  return call<IssueWorkflowsListResult>(client, METHOD.list, params)
}

export function issueWorkflowsGet(client: RuntimeClientTarget, params: IssueWorkflowGetParams) {
  return call<{ workflow: WorkflowDetail }>(client, METHOD.get, params)
}

export function issueWorkflowsValidate(
  client: RuntimeClientTarget,
  params: IssueWorkflowValidateParams
) {
  return call<{ problems: WorkflowProblem[] }>(client, METHOD.validate, params)
}

export function issueWorkflowsSave(client: RuntimeClientTarget, params: IssueWorkflowSaveParams) {
  return call<SaveWorkflowResult>(client, METHOD.save, params)
}

export function issueWorkflowsSetEnabled(
  client: RuntimeClientTarget,
  params: IssueWorkflowSetEnabledParams
) {
  return call<SaveWorkflowResult>(client, METHOD.setEnabled, params)
}

export function issueWorkflowsReorder(
  client: RuntimeClientTarget,
  params: IssueWorkflowReorderParams
) {
  return call<{ workflows: WorkflowSummary[] }>(client, METHOD.reorder, params)
}

export function issueWorkflowsReview(
  client: RuntimeClientTarget,
  params: IssueWorkflowReviewParams
) {
  return call<{ workflow: WorkflowDetail }>(client, METHOD.review, params)
}

export function issueWorkflowsArchive(client: RuntimeClientTarget, params: IssueWorkflowRefParams) {
  return call<SaveWorkflowResult>(client, METHOD.archive, params)
}

export function issueWorkflowsRestore(client: RuntimeClientTarget, params: IssueWorkflowRefParams) {
  return call<SaveWorkflowResult>(client, METHOD.restore, params)
}

export function issueWorkflowsRestoreFile(
  client: RuntimeClientTarget,
  params: IssueWorkflowRefParams
) {
  return call<{ workflow: WorkflowDetail }>(client, METHOD.restoreFile, params)
}

export function issueWorkflowsMatches(
  client: RuntimeClientTarget,
  params: IssueWorkflowMatchesParams
) {
  return call<IssueWorkflowsMatchesResult>(client, METHOD.matches, params)
}

export function issueWorkflowsPreview(
  client: RuntimeClientTarget,
  params: IssueWorkflowPreviewParams
) {
  return call<IssueWorkflowsPreviewResult>(client, METHOD.preview, params)
}

export function issueWorkflowsTest(client: RuntimeClientTarget, params: IssueWorkflowTestParams) {
  return call<WorkflowDryRun>(client, METHOD.test, params)
}

export function issueWorkflowsSettingsSet(
  client: RuntimeClientTarget,
  params: IssueWorkflowSettingsSetParams
) {
  return call<{ settings: WorkflowHostSettings }>(client, METHOD.settingsSet, params)
}

export function issueWorkflowsRunsList(
  client: RuntimeClientTarget,
  params: IssueWorkflowRunsListParams
) {
  return call<IssueWorkflowsRunsListResult>(client, METHOD.runsList, params)
}

export function issueWorkflowsRunsGet(
  client: RuntimeClientTarget,
  params: IssueWorkflowRunsGetParams
) {
  return call<{ run: WorkflowRunDetail }>(client, METHOD.runsGet, params)
}

export function issueWorkflowsRunsStart(
  client: RuntimeClientTarget,
  params: IssueWorkflowRunsStartParams
) {
  return call<{ runs: WorkflowRunSummary[] }>(client, METHOD.runsStart, params)
}

export function issueWorkflowsRunsApprove(
  client: RuntimeClientTarget,
  params: IssueWorkflowRunsApproveParams
) {
  return call<{ run: WorkflowRunDetail }>(client, METHOD.runsApprove, params)
}

export function issueWorkflowsRunsDismiss(
  client: RuntimeClientTarget,
  params: IssueWorkflowRunsDismissParams
) {
  return call<{ run: WorkflowRunDetail }>(client, METHOD.runsDismiss, params)
}

export function issueWorkflowsRunsRelease(
  client: RuntimeClientTarget,
  params: IssueWorkflowRunsReleaseParams
) {
  return call<{ run: WorkflowRunDetail }>(client, METHOD.runsRelease, params)
}

export function issueWorkflowsRunsContinue(
  client: RuntimeClientTarget,
  params: IssueWorkflowRunsContinueParams
) {
  return call<{ run: WorkflowRunDetail }>(client, METHOD.runsContinue, params)
}

export function issueWorkflowsRunsRetry(
  client: RuntimeClientTarget,
  params: IssueWorkflowRunsRetryParams
) {
  return call<{ run: WorkflowRunDetail }>(client, METHOD.runsRetry, params)
}

export function issueWorkflowsRunsCancel(
  client: RuntimeClientTarget,
  params: IssueWorkflowRunsCancelParams
) {
  return call<{ run: WorkflowRunDetail; continuing: ContinuingWork[] }>(
    client,
    METHOD.runsCancel,
    params
  )
}
