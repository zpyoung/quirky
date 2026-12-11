import { z } from 'zod'
import {
  ISSUE_ATTACHMENT_CHUNK_BASE64_CHARS,
  ISSUE_ATTACHMENT_MAX_BYTES,
  ISSUE_ATTACHMENT_MAX_PER_ISSUE
} from '../issues/issue-attachments'
import { isValidBase64 } from './clipboard-params'
import {
  DECISION_STATUSES,
  ISSUE_CANCEL_REASONS,
  ISSUE_KINDS,
  ISSUE_LABEL_COLORS,
  ISSUE_PRIORITIES,
  ISSUE_RELATION_KINDS,
  ISSUE_STATUSES
} from '../issues/issue-types'

export const ISSUES_RUNTIME_CAPABILITY = 'issues.v1'
export const ISSUES_CHANGED_IPC_CHANNEL = 'issues:changed'
export type IssuesChangedPayload = { projectKeys: string[]; revision: number }

export const ISSUES_ATTACHMENT_RPC_METHOD = {
  start: 'issues.attachments.start',
  append: 'issues.attachments.append',
  abort: 'issues.attachments.abort',
  commit: 'issues.attachments.commit',
  read: 'issues.attachments.read',
  remove: 'issues.attachments.remove'
} as const
export const ISSUES_RPC_METHOD = {
  list: 'issues.list',
  get: 'issues.get',
  create: 'issues.create',
  update: 'issues.update',
  comment: 'issues.comment',
  relate: 'issues.relate',
  link: 'issues.link',
  startWork: 'issues.startWork',
  claim: 'issues.claim',
  triage: 'issues.triage',
  triageSeen: 'issues.triageSeen',
  undo: 'issues.undo',
  summary: 'issues.summary',
  settingsGet: 'issues.settings.get',
  settingsSet: 'issues.settings.set',
  labelsList: 'issues.labels.list',
  labelsSet: 'issues.labels.set',
  viewsList: 'issues.views.list',
  viewsSave: 'issues.views.save',
  viewsDelete: 'issues.views.delete',
  decisionsList: 'issues.decisions.list',
  decisionsGet: 'issues.decisions.get',
  decisionsCreate: 'issues.decisions.create',
  decisionsUpdate: 'issues.decisions.update'
} as const

const MAX_TITLE_LENGTH = 300
const MAX_COMMENT_LENGTH = 20000
const MAX_VIEW_NAME_LENGTH = 80
const MAX_LIST_LIMIT = 2000
const MAX_STALE_DAYS = 3650
const LOCATION_LINE_PATTERN = /^[1-9]\d*$/

const IssueIdString = z.string().min(1, 'id is required')
const IssueKindSchema = z.enum(ISSUE_KINDS)
const IssueStatusSchema = z.enum(ISSUE_STATUSES)
const IssueCancelReasonSchema = z.enum(ISSUE_CANCEL_REASONS)
const IssuePrioritySchema = z.enum(ISSUE_PRIORITIES)
const IssueRelationKindSchema = z.enum(ISSUE_RELATION_KINDS)
const DecisionStatusSchema = z.enum(DECISION_STATUSES)
const IssueLabelColorSchema = z.enum(ISSUE_LABEL_COLORS)
const IssueTitleString = z.string().min(1).max(MAX_TITLE_LENGTH)

const IssueLocationString = z.string().refine((value) => {
  const colon = value.lastIndexOf(':')
  if (colon === -1) {
    return value.length > 0
  }
  return colon > 0 && LOCATION_LINE_PATTERN.test(value.slice(colon + 1))
}, 'location must be "path" or "path:line" with a positive line')

export const IssueSessionRefSchema = z.object({
  terminalHandle: z.string().optional(),
  paneKey: z.string().optional(),
  agentSessionId: z.string().optional(),
  worktreeId: z.string().optional()
})

export const IssueLinkedWorkSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('worktree'),
    worktreeId: z.string().min(1),
    name: z.string(),
    branch: z.string().optional()
  }),
  z.object({
    kind: z.literal('pr'),
    provider: z.literal('github'),
    number: z.number().int().positive(),
    url: z.string().min(1),
    title: z.string(),
    state: z.enum(['open', 'closed', 'merged', 'draft']),
    checks: z.enum(['success', 'failure', 'pending', 'none']).optional(),
    via: z.enum(['started', 'branch', 'title', 'body'])
  }),
  z.object({
    kind: z.literal('session'),
    session: IssueSessionRefSchema,
    label: z.string()
  })
])

export const IssueTargetSchema = z
  .object({
    workspace: z.string().min(1).optional(),
    project: z.string().min(1).optional(),
    group: z.string().min(1).optional()
  })
  .refine(
    (target) =>
      [target.workspace, target.project, target.group].filter((v) => v !== undefined).length <= 1,
    'Pass at most one of workspace, project or group'
  )
export type IssueTarget = z.infer<typeof IssueTargetSchema>

export const IssueListQuerySchema = z.object({
  target: IssueTargetSchema,
  status: z.array(IssueStatusSchema).optional(),
  kind: z.array(IssueKindSchema).optional(),
  priority: z.array(IssuePrioritySchema).optional(),
  label: z.array(z.string()).optional(),
  filedBy: z.array(z.enum(['human', 'agent'])).optional(),
  worktreeId: z.string().optional(),
  text: z.string().optional(),
  readyOnly: z.boolean().optional(),
  limit: z.number().int().min(1).max(MAX_LIST_LIMIT).optional()
})
export type IssueListQuery = z.infer<typeof IssueListQuerySchema>

export const IssueRefSchema = z.object({
  id: IssueIdString,
  target: IssueTargetSchema.optional()
})
export type IssueRef = z.infer<typeof IssueRefSchema>

const IssueAttachmentId = z.uuid()
const IssueAttachmentIds = z.array(IssueAttachmentId).min(1).max(ISSUE_ATTACHMENT_MAX_PER_ISSUE)
const IssueAttachmentOffset = z.number().int().nonnegative().max(ISSUE_ATTACHMENT_MAX_BYTES)

export const IssueAttachmentStartSchema = z
  .object({
    target: IssueTargetSchema,
    name: z.string().min(1).max(512),
    byteLength: IssueAttachmentOffset
  })
  .strict()
export type IssueAttachmentStart = z.infer<typeof IssueAttachmentStartSchema>

export const IssueAttachmentAppendSchema = z
  .object({
    attachmentId: IssueAttachmentId,
    offset: IssueAttachmentOffset,
    contentBase64: z.string().min(4).max(ISSUE_ATTACHMENT_CHUNK_BASE64_CHARS).refine(isValidBase64)
  })
  .strict()
export type IssueAttachmentAppend = z.infer<typeof IssueAttachmentAppendSchema>

export const IssueAttachmentAbortSchema = z.object({ attachmentId: IssueAttachmentId }).strict()
export const IssueAttachmentCommitSchema = IssueRefSchema.extend({
  attachmentIds: IssueAttachmentIds
}).strict()
export type IssueAttachmentCommit = z.infer<typeof IssueAttachmentCommitSchema>
export const IssueAttachmentRemoveSchema = IssueRefSchema.extend({
  attachmentId: IssueAttachmentId
}).strict()
export type IssueAttachmentRemove = z.infer<typeof IssueAttachmentRemoveSchema>
export const IssueAttachmentReadSchema = IssueAttachmentRemoveSchema.extend({
  offset: IssueAttachmentOffset
}).strict()
export type IssueAttachmentRead = z.infer<typeof IssueAttachmentReadSchema>

export const IssueCreateInputSchema = z.object({
  target: IssueTargetSchema,
  kind: IssueKindSchema,
  title: IssueTitleString,
  description: z.string().optional(),
  priority: IssuePrioritySchema.optional(),
  labels: z.array(z.string()).optional(),
  location: IssueLocationString.optional(),
  notDuplicate: z.boolean().optional(),
  status: z.enum(['backlog', 'todo']).optional(),
  attachmentIds: IssueAttachmentIds.optional()
})
export type IssueCreateInput = z.infer<typeof IssueCreateInputSchema>

export const IssueUpdateInputSchema = z.object({
  id: IssueIdString,
  target: IssueTargetSchema.optional(),
  ifRevision: z.number().int().optional(),
  title: IssueTitleString.optional(),
  description: z.string().optional(),
  kind: IssueKindSchema.optional(),
  priority: IssuePrioritySchema.optional(),
  labels: z.array(z.string()).optional(),
  location: IssueLocationString.nullable().optional(),
  status: IssueStatusSchema.optional(),
  cancelReason: IssueCancelReasonSchema.optional(),
  keep: z.boolean().optional()
})
export type IssueUpdateInput = z.infer<typeof IssueUpdateInputSchema>

export const IssueCommentInputSchema = z.object({
  id: IssueIdString,
  target: IssueTargetSchema.optional(),
  body: z.string().min(1).max(MAX_COMMENT_LENGTH)
})
export type IssueCommentInput = z.infer<typeof IssueCommentInputSchema>

export const IssueRelateInputSchema = z.object({
  id: IssueIdString,
  target: IssueTargetSchema.optional(),
  relation: IssueRelationKindSchema,
  otherId: z.string().min(1),
  remove: z.boolean().optional()
})
export type IssueRelateInput = z.infer<typeof IssueRelateInputSchema>

export const IssueLinkInputSchema = z.object({
  id: IssueIdString,
  target: IssueTargetSchema.optional(),
  work: IssueLinkedWorkSchema,
  remove: z.boolean().optional()
})
export type IssueLinkInput = z.infer<typeof IssueLinkInputSchema>

export const IssueStartWorkInputSchema = z.object({
  id: IssueIdString,
  target: IssueTargetSchema.optional(),
  ifRevision: z.number().int().optional(),
  agent: z.string().min(1),
  session: IssueSessionRefSchema,
  sessionLabel: z.string(),
  worktree: z
    .object({
      worktreeId: z.string().min(1),
      name: z.string(),
      branch: z.string().optional()
    })
    .optional()
})
export type IssueStartWorkInput = z.infer<typeof IssueStartWorkInputSchema>

export const IssueClaimInputSchema = z.object({ target: IssueTargetSchema })
export type IssueClaimInput = z.infer<typeof IssueClaimInputSchema>

export const IssueTriageQuerySchema = z.object({ target: IssueTargetSchema })
export type IssueTriageQuery = z.infer<typeof IssueTriageQuerySchema>

export const IssueTriageSeenInputSchema = z.object({ target: IssueTargetSchema })
export type IssueTriageSeenInput = z.infer<typeof IssueTriageSeenInputSchema>

export const IssueUndoInputSchema = z.object({ activityId: z.string().min(1) })
export type IssueUndoInput = z.infer<typeof IssueUndoInputSchema>

export const IssueSummaryQuerySchema = z.object({ target: IssueTargetSchema })
export type IssueSummaryQuery = z.infer<typeof IssueSummaryQuerySchema>

export const IssueSettingsGetInputSchema = z.object({ projectKey: z.string().min(1) })
export type IssueSettingsGetInput = z.infer<typeof IssueSettingsGetInputSchema>

export const IssueSettingsInputSchema = z.object({
  projectKey: z.string().min(1),
  prefix: z
    .string()
    .regex(/^[A-Z][A-Z0-9]{1,5}$/, 'prefix must be 2-6 uppercase letters or digits')
    .optional(),
  staleDays: z.number().int().min(1).max(MAX_STALE_DAYS).optional()
})
export type IssueSettingsInput = z.infer<typeof IssueSettingsInputSchema>

export const IssueLabelListInputSchema = z.object({ target: IssueTargetSchema })
export type IssueLabelListInput = z.infer<typeof IssueLabelListInputSchema>

export const IssueLabelSetInputSchema = z.object({
  target: IssueTargetSchema,
  name: z.string().min(1),
  color: IssueLabelColorSchema
})
export type IssueLabelSetInput = z.infer<typeof IssueLabelSetInputSchema>

export const IssueViewListInputSchema = z.object({ target: IssueTargetSchema })
export type IssueViewListInput = z.infer<typeof IssueViewListInputSchema>

export const IssueViewSaveInputSchema = z.object({
  target: IssueTargetSchema,
  id: z.string().min(1).optional(),
  name: z.string().min(1).max(MAX_VIEW_NAME_LENGTH),
  filter: IssueListQuerySchema.omit({ target: true, limit: true })
})
export type IssueViewSaveInput = z.infer<typeof IssueViewSaveInputSchema>

export const IssueViewDeleteInputSchema = z.object({ id: z.string().min(1) })
export type IssueViewDeleteInput = z.infer<typeof IssueViewDeleteInputSchema>

export const DecisionListInputSchema = z.object({ target: IssueTargetSchema })
export type DecisionListInput = z.infer<typeof DecisionListInputSchema>

export const DecisionGetInputSchema = z.object({
  id: IssueIdString,
  target: IssueTargetSchema.optional()
})
export type DecisionGetInput = z.infer<typeof DecisionGetInputSchema>

export const DecisionCreateInputSchema = z.object({
  target: IssueTargetSchema,
  title: IssueTitleString,
  context: z.string().optional(),
  decision: z.string().optional(),
  consequences: z.string().optional(),
  status: DecisionStatusSchema.optional(),
  supersededBy: z.string().min(1).optional(),
  relatedIssueIds: z.array(z.string()).optional()
})
export type DecisionCreateInput = z.infer<typeof DecisionCreateInputSchema>

export const DecisionUpdateInputSchema = z.object({
  id: IssueIdString,
  target: IssueTargetSchema.optional(),
  ifRevision: z.number().int().optional(),
  title: IssueTitleString.optional(),
  status: DecisionStatusSchema.optional(),
  supersededBy: z.string().min(1).nullable().optional(),
  context: z.string().optional(),
  decision: z.string().optional(),
  consequences: z.string().optional(),
  relatedIssueIds: z.array(z.string()).optional()
})
export type DecisionUpdateInput = z.infer<typeof DecisionUpdateInputSchema>
