import { z } from 'zod'
import { WORKFLOW_RUN_STATES } from '../issues/workflows/workflow-run-types'
import { IssueTargetSchema } from './issues-params'

export const ISSUE_WORKFLOWS_RPC_METHOD = {
  list: 'issues.workflows.list',
  get: 'issues.workflows.get',
  validate: 'issues.workflows.validate',
  save: 'issues.workflows.save',
  setEnabled: 'issues.workflows.setEnabled',
  reorder: 'issues.workflows.reorder',
  review: 'issues.workflows.review',
  archive: 'issues.workflows.archive',
  restore: 'issues.workflows.restore',
  restoreFile: 'issues.workflows.restoreFile',
  matches: 'issues.workflows.matches',
  preview: 'issues.workflows.preview',
  test: 'issues.workflows.test',
  settingsSet: 'issues.workflows.settings.set',
  runsList: 'issues.workflows.runs.list',
  runsGet: 'issues.workflows.runs.get',
  runsStart: 'issues.workflows.runs.start',
  runsApprove: 'issues.workflows.runs.approve',
  runsDismiss: 'issues.workflows.runs.dismiss',
  runsRelease: 'issues.workflows.runs.release',
  runsContinue: 'issues.workflows.runs.continue',
  runsRetry: 'issues.workflows.runs.retry',
  runsCancel: 'issues.workflows.runs.cancel'
} as const

const MAX_WORKFLOW_YAML_LENGTH = 200_000
const MAX_HOST_MAX_ACTIVE = 100
const MAX_RUNS_LIMIT = 500

const WorkflowSlug = z.string().min(1)
const WorkflowYamlText = z.string().max(MAX_WORKFLOW_YAML_LENGTH)
const RunId = z.string().min(1)
const WorkflowRevision = z.number().int().min(1)

export const IssueWorkflowListParamsSchema = z.object({
  target: IssueTargetSchema,
  archived: z.boolean().optional()
})
export type IssueWorkflowListParams = z.infer<typeof IssueWorkflowListParamsSchema>

export const IssueWorkflowGetParamsSchema = z.object({
  target: IssueTargetSchema,
  workflow: WorkflowSlug,
  rev: WorkflowRevision.optional()
})
export type IssueWorkflowGetParams = z.infer<typeof IssueWorkflowGetParamsSchema>

export const IssueWorkflowValidateParamsSchema = z.object({
  target: IssueTargetSchema,
  workflow: WorkflowSlug.optional(),
  yaml: WorkflowYamlText
})
export type IssueWorkflowValidateParams = z.infer<typeof IssueWorkflowValidateParamsSchema>

export const IssueWorkflowSaveParamsSchema = z.object({
  target: IssueTargetSchema,
  workflow: WorkflowSlug.optional(),
  yaml: WorkflowYamlText,
  ifRevision: z.number().int().optional()
})
export type IssueWorkflowSaveParams = z.infer<typeof IssueWorkflowSaveParamsSchema>

export const IssueWorkflowSetEnabledParamsSchema = z.object({
  target: IssueTargetSchema,
  workflow: WorkflowSlug,
  enabled: z.boolean()
})
export type IssueWorkflowSetEnabledParams = z.infer<typeof IssueWorkflowSetEnabledParamsSchema>

export const IssueWorkflowReorderParamsSchema = z.object({
  target: IssueTargetSchema,
  workflows: z.array(WorkflowSlug)
})
export type IssueWorkflowReorderParams = z.infer<typeof IssueWorkflowReorderParamsSchema>

export const IssueWorkflowReviewParamsSchema = z.object({
  target: IssueTargetSchema,
  workflow: WorkflowSlug,
  rev: WorkflowRevision,
  contentHash: z.string().min(1),
  decision: z.enum(['accept', 'reject'])
})
export type IssueWorkflowReviewParams = z.infer<typeof IssueWorkflowReviewParamsSchema>

/** Shared by archive, restore and restoreFile. */
export const IssueWorkflowRefParamsSchema = z.object({
  target: IssueTargetSchema,
  workflow: WorkflowSlug
})
export type IssueWorkflowRefParams = z.infer<typeof IssueWorkflowRefParamsSchema>

export const IssueWorkflowMatchesParamsSchema = IssueWorkflowRefParamsSchema
export type IssueWorkflowMatchesParams = IssueWorkflowRefParams

export const IssueWorkflowPreviewParamsSchema = z.object({
  target: IssueTargetSchema,
  workflow: WorkflowSlug,
  issues: z.array(z.string().min(1))
})
export type IssueWorkflowPreviewParams = z.infer<typeof IssueWorkflowPreviewParamsSchema>

export const IssueWorkflowTestParamsSchema = z.object({
  target: IssueTargetSchema,
  workflow: WorkflowSlug,
  yaml: WorkflowYamlText.optional(),
  issue: z.string().min(1),
  assume: z.record(z.string(), z.string()).optional()
})
export type IssueWorkflowTestParams = z.infer<typeof IssueWorkflowTestParamsSchema>

export const IssueWorkflowSettingsSetParamsSchema = z
  .object({
    paused: z.boolean().optional(),
    onResume: z.enum(['start', 'dismiss']).optional(),
    hostMaxActive: z.number().int().min(1).max(MAX_HOST_MAX_ACTIVE).optional()
  })
  .refine(
    (params) => params.paused !== false || params.onResume !== undefined,
    'onResume is required when unpausing'
  )
export type IssueWorkflowSettingsSetParams = z.infer<typeof IssueWorkflowSettingsSetParamsSchema>

export const IssueWorkflowRunsListParamsSchema = z.object({
  target: IssueTargetSchema,
  states: z.array(z.enum(WORKFLOW_RUN_STATES)).optional(),
  workflow: WorkflowSlug.optional(),
  issue: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(MAX_RUNS_LIMIT).optional(),
  beforeEventId: z.number().int().optional()
})
export type IssueWorkflowRunsListParams = z.infer<typeof IssueWorkflowRunsListParamsSchema>

export const IssueWorkflowRunsGetParamsSchema = z.object({ runId: RunId })
export type IssueWorkflowRunsGetParams = z.infer<typeof IssueWorkflowRunsGetParamsSchema>

export const IssueWorkflowRunsStartParamsSchema = z.object({
  target: IssueTargetSchema,
  workflow: WorkflowSlug,
  workflowRev: WorkflowRevision,
  items: z
    .array(
      z.object({
        issue: z.string().min(1),
        stepId: z.string().min(1).nullable(),
        planHash: z.string().min(1).nullable()
      })
    )
    .min(1)
})
export type IssueWorkflowRunsStartParams = z.infer<typeof IssueWorkflowRunsStartParamsSchema>

export const IssueWorkflowRunsApproveParamsSchema = z.object({ offerId: z.string().min(1) })
export type IssueWorkflowRunsApproveParams = z.infer<typeof IssueWorkflowRunsApproveParamsSchema>

export const IssueWorkflowRunsDismissParamsSchema = z.object({
  runId: RunId,
  offerId: z.string().min(1).optional()
})
export type IssueWorkflowRunsDismissParams = z.infer<typeof IssueWorkflowRunsDismissParamsSchema>

export const IssueWorkflowRunsReleaseParamsSchema = z.object({
  runId: RunId,
  mode: z.enum(['now', 'against-base'])
})
export type IssueWorkflowRunsReleaseParams = z.infer<typeof IssueWorkflowRunsReleaseParamsSchema>

export const IssueWorkflowRunsContinueParamsSchema = z.object({
  runId: RunId,
  stepId: z.string().min(1)
})
export type IssueWorkflowRunsContinueParams = z.infer<typeof IssueWorkflowRunsContinueParamsSchema>

export const IssueWorkflowRunsRetryParamsSchema = z.object({
  runId: RunId,
  stepId: z.string().min(1).optional()
})
export type IssueWorkflowRunsRetryParams = z.infer<typeof IssueWorkflowRunsRetryParamsSchema>

export const IssueWorkflowRunsCancelParamsSchema = z.object({ runId: RunId })
export type IssueWorkflowRunsCancelParams = z.infer<typeof IssueWorkflowRunsCancelParamsSchema>
