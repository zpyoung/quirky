import { pipelineHistorySchema } from './pipeline-history'
import { z } from 'zod'
import { AgentLaunchOptionSelectionParam } from '../rpc-contract/agent-launch-option-selection'
import type { WorkspaceKey } from '../folder-workspace-types'
import { ISSUE_KINDS } from '../issues/issue-types'
import type { WorkflowOrigin } from '../issues/workflows/workflow-run-types'
import { isWorkspaceKey } from '../workspace-scope'
import { hostUnionArms, openEnum } from '../zod-salvage'
import { liaisonSummaryVersionSchema } from './liaison-summary-schema'
import {
  decisionSchema,
  standingRuleSchema,
  workstreamLiaisonSchema
} from './workstream-decision-schema'
import {
  PIPELINE_ACTIVITY_KIND_VALUES,
  authorRecordSchema,
  pipelineRunSchema
} from './workstream-pipeline-schema'
import type {
  ActivityEntry,
  ClosePreview,
  LiaisonActivityKind,
  Member,
  OneOffRunInfo,
  OneOffStarter,
  Todo,
  TrackerRef,
  Workstream,
  WorkstreamRollup,
  WorkstreamSummary,
  WorkstreamWorkerBase
} from './workstream-types'

export const MAX_WORKSTREAM_ACTIVITY = 500
export const MIN_WORKER_CAP = 1
export const MAX_WORKER_CAP = 16
export const DEFAULT_WORKER_CAP = 4

const workspaceKeySchema = z.custom<WorkspaceKey>(
  (value) => typeof value === 'string' && isWorkspaceKey(value),
  { message: 'invalid workspace key' }
)

const isoTimestampSchema = z.string()

export const WORKSTREAM_ACTOR_VALUES = ['user', 'orchestrator', 'liaison'] as const
export const TODO_STATE_VALUES = ['open', 'in-progress', 'done'] as const
export const ORCHESTRATOR_STATE_VALUES = ['starting', 'running', 'restarting', 'stopped'] as const
export const ACTIVITY_KIND_VALUES = [
  'worktree-created',
  'worker-started',
  'worker-done',
  'todo-changed',
  'pr-opened',
  'worktree-removed',
  'member-attached',
  'member-detached',
  'orchestrator-restarted',
  'escalated',
  'escalation-settled',
  'milestone',
  'closed',
  'reopened',
  'decision-requested',
  'decision-settled',
  'decision-reopened',
  'rule-changed',
  'liaison-restarted',
  'liaison-toggled',
  ...PIPELINE_ACTIVITY_KIND_VALUES
] as const
export const LIAISON_ACTIVITY_KIND_VALUES = hostUnionArms<LiaisonActivityKind>({
  'decision-requested': true,
  'decision-settled': true,
  'decision-reopened': true,
  'rule-changed': true,
  'liaison-restarted': true,
  'liaison-toggled': true
})
export { PIPELINE_ACTIVITY_KIND_VALUES }
export const WORKSTREAM_DOC_VALUES = ['brief', 'plan', 'log'] as const

const actorSchema = openEnum(WORKSTREAM_ACTOR_VALUES, 'orchestrator')
const todoStateSchema = openEnum(TODO_STATE_VALUES, 'open')
const orchestratorStateSchema = openEnum(ORCHESTRATOR_STATE_VALUES, 'stopped')
const activityKindSchema = openEnum(ACTIVITY_KIND_VALUES, 'milestone')
const liaisonActivityKindSchema = openEnum(LIAISON_ACTIVITY_KIND_VALUES, undefined)
const pipelineActivityKindSchema = openEnum(PIPELINE_ACTIVITY_KIND_VALUES, undefined)

/** Integer 1..16; an absent value takes the default so older records keep loading. */
export const workerCapSchema = z.number().int().min(MIN_WORKER_CAP).max(MAX_WORKER_CAP)

// loose objects keep fields a newer build wrote when an older build rewrites the record
export const trackerRefSchema: z.ZodType<TrackerRef, unknown> = z.looseObject({
  provider: openEnum(['jira', 'linear', 'github', 'gitlab', 'quirky'], 'github'),
  key: z.string(),
  url: z.string(),
  title: z.string(),
  issueKind: openEnum(ISSUE_KINDS, undefined).optional()
})

export const memberSchema: z.ZodType<Member, unknown> = z.looseObject({
  hostId: z.string(),
  workspaceKey: workspaceKeySchema,
  ownership: openEnum(['owned', 'attached'], 'attached'),
  repoIdentity: z.string().nullable(),
  branch: z.string().nullable(),
  addedAt: isoTimestampSchema,
  addedBy: actorSchema
})

export const workflowOriginSchema: z.ZodType<WorkflowOrigin, unknown> = z.looseObject({
  stepKey: z.string(),
  attempt: z.number().int(),
  lineage: z.looseObject({ runId: z.string(), stepId: z.string(), depth: z.number().int() })
})

const workerBaseSchema: z.ZodType<WorkstreamWorkerBase, unknown> = z.looseObject({
  repoId: z.string(),
  baseRef: z.string()
})

export const todoSchema: z.ZodType<Todo, unknown> = z.looseObject({
  id: z.string(),
  text: z.string(),
  state: todoStateSchema,
  ownerSessionId: z.string().nullable(),
  createdBy: actorSchema,
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
  origin: workflowOriginSchema.nullable().optional().catch(undefined)
})

export const activityEntrySchema: z.ZodType<ActivityEntry, unknown> = z.looseObject({
  at: isoTimestampSchema,
  kind: activityKindSchema,
  summary: z.string(),
  subject: z.string().nullable(),
  liaisonKind: liaisonActivityKindSchema.optional().catch(undefined),
  pipelineKind: pipelineActivityKindSchema.optional().catch(undefined)
})

const homeSchema = z.looseObject({
  hostId: z.string(),
  workspaceKey: workspaceKeySchema,
  folderPath: z.string(),
  projectGroupId: z.string().optional()
})

const oneOffStarterSchema = z
  .looseObject({
    kind: openEnum(['user', 'agent', 'workflow'], 'user'),
    agentSessionId: z.string().optional(),
    label: z.string().nullable().optional(),
    workflowName: z.string().optional(),
    runId: z.string().optional()
  })
  .transform((starter): OneOffStarter => {
    if (starter.kind === 'workflow') {
      return {
        kind: 'workflow',
        workflowName: starter.workflowName ?? '',
        runId: starter.runId ?? '',
        label: starter.label ?? null
      }
    }
    if (starter.kind === 'agent') {
      return {
        kind: 'agent',
        agentSessionId: starter.agentSessionId ?? '',
        label: starter.label ?? null
      }
    }
    return { kind: 'user' }
  })

const oneOffRunInfoSchema: z.ZodType<OneOffRunInfo, unknown> = z.looseObject({
  workspaceKey: workspaceKeySchema,
  hostId: z.string(),
  workspaceLabel: z.string(),
  goal: z.string(),
  startedBy: oneOffStarterSchema,
  startedAt: isoTimestampSchema,
  outcome: openEnum(['finished', 'stopped', 'worktree-removed'], 'finished').nullable(),
  prUrl: z.string().nullable()
})

export const workstreamSchema: z.ZodType<Workstream, unknown> = z.looseObject({
  id: z.string(),
  schemaVersion: z.literal(1),
  name: z.string(),
  slug: z.string(),
  ownerHostId: z.string(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
  archivedAt: isoTimestampSchema.nullable(),
  tracker: trackerRefSchema.nullable(),
  branchBase: z.string(),
  settings: z.looseObject({
    workerCap: workerCapSchema.default(DEFAULT_WORKER_CAP),
    defaultWorkerAgent: z.string().nullable(),
    liaisonEnabled: z.boolean().default(false),
    autoApproveWorkerStarts: z.boolean().default(false),
    markReadyAfterQa: z.boolean().default(false)
  }),
  home: homeSchema,
  orchestrator: z.looseObject({
    agent: z.string(),
    model: z.string().nullable(),
    launchOverrides: AgentLaunchOptionSelectionParam.optional(),
    agentSessionId: z.string().nullable(),
    providerSessionId: z.string().nullable(),
    state: orchestratorStateSchema,
    restarts: z.array(isoTimestampSchema)
  }),
  runId: z.string(),
  members: z.array(memberSchema),
  todos: z.array(todoSchema),
  activity: z.array(activityEntrySchema).max(MAX_WORKSTREAM_ACTIVITY),
  liaison: workstreamLiaisonSchema.nullable().default(null),
  decisions: z.array(decisionSchema).default([]),
  rules: z.array(standingRuleSchema).default([]),
  liaisonSummaries: z.array(liaisonSummaryVersionSchema).default([]),
  liaisonSummarySeenVersion: z.number().int().min(0).default(0),
  lastOrchestratorReportAt: isoTimestampSchema.nullable().default(null),
  anchorRepoId: z.string().nullable().default(null),
  pipelineHistory: pipelineHistorySchema.optional(),
  pipelineRun: pipelineRunSchema.nullable().default(null),
  oneOff: oneOffRunInfoSchema.nullable().default(null),
  origin: workflowOriginSchema.nullable().optional().catch(undefined),
  workerBase: workerBaseSchema.nullable().optional().catch(undefined),
  authorship: z.record(z.string(), z.array(authorRecordSchema)).default({}),
  authorshipTrackedSince: isoTimestampSchema.nullable().default(null)
})

const countSchema = z.number().int().min(0)

export const workstreamRollupSchema: z.ZodType<WorkstreamRollup, unknown> = z.object({
  needsYou: countSchema,
  working: countSchema,
  done: countSchema,
  questions: z
    .object({
      decisions: countSchema,
      liaison: countSchema,
      orchestrator: countSchema,
      escalations: countSchema
    })
    .optional()
})

export const workstreamSummarySchema: z.ZodType<WorkstreamSummary, unknown> = z.object({
  id: z.string(),
  name: z.string(),
  tracker: trackerRefSchema.nullable(),
  archivedAt: isoTimestampSchema.nullable(),
  rollup: workstreamRollupSchema,
  liveWorkerCount: countSchema,
  home: homeSchema,
  orchestrator: z.object({
    agentSessionId: z.string().nullable(),
    state: orchestratorStateSchema
  }),
  oneOff: oneOffRunInfoSchema.nullable().default(null)
})

const evidenceCountSchema = z.union([countSchema, z.literal('unknown')])

export const closePreviewSchema: z.ZodType<ClosePreview, unknown> = z.object({
  members: z.array(
    z.object({
      member: memberSchema,
      exists: z.boolean(),
      dirtyFileCount: evidenceCountSchema,
      unpushedCommitCount: evidenceCountSchema,
      review: openEnum(['none', 'open', 'draft', 'merged', 'closed', 'unknown'], 'unknown'),
      preselectRemove: z.boolean()
    })
  )
})
