import { z } from 'zod'
import { WORKFLOW_RUN_STATES } from './workflow-run-types'
import { IssueTargetSchema } from '../issues-params'

export const WORKFLOW_COMMAND = {
  list: 'workflow.list',
  get: 'workflow.get',
  validate: 'workflow.validate',
  save: 'workflow.save',
  setEnabled: 'workflow.setEnabled',
  reorder: 'workflow.reorder',
  review: 'workflow.review',
  archive: 'workflow.archive',
  restore: 'workflow.restore',
  restoreFile: 'workflow.restoreFile',
  matches: 'workflow.matches',
  preview: 'workflow.preview',
  test: 'workflow.test',
  settings: 'workflow.settings',
  runsList: 'workflow.runs.list',
  runsGet: 'workflow.runs.get',
  runsStart: 'workflow.runs.start',
  runsApprove: 'workflow.runs.approve',
  runsDismiss: 'workflow.runs.dismiss',
  runsRelease: 'workflow.runs.release',
  runsContinue: 'workflow.runs.continue',
  runsRetry: 'workflow.runs.retry',
  runsCancel: 'workflow.runs.cancel'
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

const expected = z.string().regex(/^[0-9a-f]{64}$/)
export const IssueWorkflowSettingsSchema = z.union([
  z.strictObject({}).transform(() => ({ read: true }) as const),
  z.strictObject({ expected, paused: z.literal(true) }),
  z.strictObject({ expected, paused: z.literal(false), onResume: z.enum(['start', 'dismiss']) }),
  z.strictObject({ expected, hostMaxActive: z.number().int().min(1).max(MAX_HOST_MAX_ACTIVE) })
])
export type IssueWorkflowSettings = z.infer<typeof IssueWorkflowSettingsSchema>

export const IssueWorkflowRunsListParamsSchema = z.object({
  target: IssueTargetSchema,
  states: z.array(z.enum(WORKFLOW_RUN_STATES)).optional(),
  workflow: WorkflowSlug.optional(),
  issue: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(MAX_RUNS_LIMIT).optional(),
  beforeRunId: RunId.optional(),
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
