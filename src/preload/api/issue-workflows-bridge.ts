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
} from '../../shared/issues/workflows/workflow-run-types'
import type { WorkflowProblem } from '../../shared/issues/workflows/workflow-types'
import {
  ISSUE_WORKFLOWS_RPC_METHOD as METHOD,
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
} from '../../shared/rpc-contract/issue-workflows-params'
import { runtimeApi } from './runtime-bridge'

async function call<TResult>(method: string, params: unknown): Promise<TResult> {
  const response = await runtimeApi.call({ method, params })
  if (!response.ok) {
    throw Object.assign(new Error(response.error.message), {
      code: response.error.code,
      data: response.error.data
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: IPC boundary; response.result is unknown and each bridge method names the result type of the issues.workflows.* RPC it calls.
  return response.result as TResult
}

/** Typed calls to this window's own runtime; paired hosts go through the renderer's runtime client. */
export type IssueWorkflowsApi = {
  list: (params: IssueWorkflowListParams) => Promise<{
    workflows: WorkflowSummary[]
    settings: WorkflowHostSettings
  }>
  get: (params: IssueWorkflowGetParams) => Promise<{ workflow: WorkflowDetail }>
  validate: (params: IssueWorkflowValidateParams) => Promise<{ problems: WorkflowProblem[] }>
  save: (params: IssueWorkflowSaveParams) => Promise<SaveWorkflowResult>
  setEnabled: (params: IssueWorkflowSetEnabledParams) => Promise<SaveWorkflowResult>
  reorder: (params: IssueWorkflowReorderParams) => Promise<{ workflows: WorkflowSummary[] }>
  review: (params: IssueWorkflowReviewParams) => Promise<{ workflow: WorkflowDetail }>
  archive: (params: IssueWorkflowRefParams) => Promise<SaveWorkflowResult>
  restore: (params: IssueWorkflowRefParams) => Promise<SaveWorkflowResult>
  restoreFile: (params: IssueWorkflowRefParams) => Promise<{ workflow: WorkflowDetail }>
  matches: (
    params: IssueWorkflowMatchesParams
  ) => Promise<{ workflowRev: number; issues: string[] }>
  preview: (params: IssueWorkflowPreviewParams) => Promise<{
    workflowRev: number
    items: WorkflowRunPreview[]
    capSummary: CapSummary
  }>
  test: (params: IssueWorkflowTestParams) => Promise<WorkflowDryRun>
  settingsSet: (params: IssueWorkflowSettingsSetParams) => Promise<{
    settings: WorkflowHostSettings
  }>
  runsList: (params: IssueWorkflowRunsListParams) => Promise<{
    runs: WorkflowRunSummary[]
    recent: WorkflowEvent[]
  }>
  runsGet: (params: IssueWorkflowRunsGetParams) => Promise<{ run: WorkflowRunDetail }>
  runsStart: (params: IssueWorkflowRunsStartParams) => Promise<{ runs: WorkflowRunSummary[] }>
  runsApprove: (params: IssueWorkflowRunsApproveParams) => Promise<{ run: WorkflowRunDetail }>
  runsDismiss: (params: IssueWorkflowRunsDismissParams) => Promise<{ run: WorkflowRunDetail }>
  runsRelease: (params: IssueWorkflowRunsReleaseParams) => Promise<{ run: WorkflowRunDetail }>
  runsContinue: (params: IssueWorkflowRunsContinueParams) => Promise<{ run: WorkflowRunDetail }>
  runsRetry: (params: IssueWorkflowRunsRetryParams) => Promise<{ run: WorkflowRunDetail }>
  runsCancel: (params: IssueWorkflowRunsCancelParams) => Promise<{
    run: WorkflowRunDetail
    continuing: ContinuingWork[]
  }>
}

export const issueWorkflowsApi: IssueWorkflowsApi = {
  list: (params) => call(METHOD.list, params),
  get: (params) => call(METHOD.get, params),
  validate: (params) => call(METHOD.validate, params),
  save: (params) => call(METHOD.save, params),
  setEnabled: (params) => call(METHOD.setEnabled, params),
  reorder: (params) => call(METHOD.reorder, params),
  review: (params) => call(METHOD.review, params),
  archive: (params) => call(METHOD.archive, params),
  restore: (params) => call(METHOD.restore, params),
  restoreFile: (params) => call(METHOD.restoreFile, params),
  matches: (params) => call(METHOD.matches, params),
  preview: (params) => call(METHOD.preview, params),
  test: (params) => call(METHOD.test, params),
  settingsSet: (params) => call(METHOD.settingsSet, params),
  runsList: (params) => call(METHOD.runsList, params),
  runsGet: (params) => call(METHOD.runsGet, params),
  runsStart: (params) => call(METHOD.runsStart, params),
  runsApprove: (params) => call(METHOD.runsApprove, params),
  runsDismiss: (params) => call(METHOD.runsDismiss, params),
  runsRelease: (params) => call(METHOD.runsRelease, params),
  runsContinue: (params) => call(METHOD.runsContinue, params),
  runsRetry: (params) => call(METHOD.runsRetry, params),
  runsCancel: (params) => call(METHOD.runsCancel, params)
}
