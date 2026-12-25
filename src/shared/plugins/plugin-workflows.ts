import { botHandoffLineage } from '../bots/bot-handoff'
import {
  agentUsageChangesParams,
  agentUsageChangesResult,
  agentUsageSessionParams,
  agentUsageSessionResult
} from './agent-usage'
import {
  executionSnapshotRunParams,
  executionSnapshotRunResult,
  executionSnapshotStateParams,
  executionSnapshotStateResult
} from './execution-snapshots'
import { liveResourceMethods } from './live-resources'
import { resourceCatalogMethods } from './resource-catalog'
import { resourceViewMethods } from './resource-views'
import { hostMethod as method } from './host-method-definition'
import { workspaceSourceMethods } from './workspace-source-methods'
import {
  executionLeaseAcquireParams,
  executionLeaseAcquireResult,
  executionLeaseReleaseParams,
  executionLeaseReleaseResult,
  executionLeaseStatusParams,
  executionLeaseStatusResult,
  executionLeaseUpdateParams,
  executionLeaseUpdateResult
} from './execution-leases'
import {
  ownerApprovalChangesParams,
  ownerApprovalEitherChangesResult,
  ownerApprovalAcknowledgeParams,
  ownerApprovalAcknowledgeResult,
  ownerApprovalSubmitParams,
  ownerApprovalSubmitResult,
  ownerApprovalWithdrawParams,
  ownerApprovalWithdrawResult
} from './owner-approvals'
import {
  sessionAgentsParams,
  sessionAgentsResult,
  sessionInspectParams,
  sessionInspectResult,
  sessionLaunchParams,
  sessionLaunchResult,
  sessionListParams,
  sessionListResult,
  sessionSendParams,
  sessionSendResult,
  sessionSetTitleParams,
  sessionSetTitleResult,
  sessionStopParams,
  sessionStopResult
} from './session-operations'
import {
  workspaceDiscardParams,
  workspaceDiscardPreviewParams,
  workspaceDiscardPreviewResult,
  workspaceDiscardResult
} from './workspace-discard'
import {
  workspaceCopyFileParams,
  workspaceCopyFileResult,
  workspaceCreateFolderParams,
  workspaceCreateFolderResult,
  workspaceCreateWorktreeParams,
  workspaceCreateWorktreeResult,
  workspaceDeleteFolderParams,
  workspaceDeleteFolderResult,
  workspaceInspectParams,
  workspaceInspectResult,
  workspaceReadFileParams,
  workspaceReadFileResult,
  workspaceRemoveWorktreeParams,
  workspaceRemoveWorktreeResult,
  workspaceWriteFileParams,
  workspaceWriteFileResult
} from './workspace-operations'
import * as checks from './plugin-check-contract'
import { sessionAccessSupportParams, sessionAccessSupportResult } from './session-access'
import { sessionContinueChatParams, sessionContinueChatResult } from './session-continuation'
import {
  sessionReadChatParams,
  sessionReadChatResult,
  sessionStartChatParams,
  sessionStartChatResult
} from './session-chats'
import { sessionChildMethods } from './session-children'
import { repositoryQuery, repositoryResult } from './repository-reviews'
import { projectCatalog, projectScope } from './project-catalog'
import {
  documentSchema,
  jobSignalParams,
  jobSignalResult,
  jobWaitParams,
  jobWaitResult
} from './plugin-job-contract'
import { z } from 'zod'
import { jobCheckpoint, jobSchema, lease } from './plugin-job'
import { workflowKey } from './workflow-key'

export { jobSchema, lease, type PluginJob } from './plugin-job'
export { workflowKey } from './workflow-key'

const revision = z.number().int().nonnegative()
const version = revision.min(1)
const limit = z.number().int().min(1).max(100).default(25)
const key = { collection: workflowKey, id: workflowKey }
const feature = z.strictObject({ ...key, revision: version, schema: version, value: z.json() })
export const writeBatch = z
  .array(z.strictObject({ ...key, expectedRevision: revision, schema: version, value: z.json() }))
  .min(1)
  .max(100)
const idempotency = { operationId: workflowKey }
export const completionSchema = z.strictObject({
  eventId: workflowKey,
  session: workflowKey,
  projectId: z.string().max(256),
  cursor: workflowKey,
  completedAt: revision
})
export type Completion = z.infer<typeof completionSchema>
const session = z.strictObject({
  session: workflowKey,
  state: z.enum(['running', 'completed', 'unavailable']),
  summary: z.string().max(8192).optional()
})
const page = { cursor: workflowKey.optional(), limit }
export const verifyRequest = z.strictObject({
  consumer: workflowKey,
  projectKey: projectScope,
  name: workflowKey,
  version,
  authority: z.string().regex(/^[a-f0-9]{64}$/)
})
export const requestSchema = z.strictObject({
  pluginKey: workflowKey,
  name: workflowKey,
  version,
  projectKey: projectScope,
  input: documentSchema
})
export const availabilityQuery = requestSchema.omit({ input: true })
export const availabilityResult = z.discriminatedUnion('available', [
  z.strictObject({ available: z.literal(true) }),
  z.strictObject({ available: z.literal(false), reason: z.enum(['not_enabled', 'incompatible']) })
])
export const responseSchema = z.discriminatedUnion('available', [
  z.strictObject({ available: z.literal(false), reason: z.enum(['not_enabled', 'incompatible']) }),
  z.strictObject({ available: z.literal(true), result: documentSchema })
])
export const projectAlert = z.strictObject({
  ...idempotency,
  lease,
  projectKey: projectScope,
  to: z
    .array(z.enum(['desktop', 'mobile']))
    .min(1)
    .max(2),
  title: z.string().trim().min(1).max(160),
  body: z.string().max(1024)
})
const botId = z.string().min(1).max(256)
export const botProject = z.strictObject({ projectKey: projectScope })
const botJob = botProject.extend({ lease })
export const botAction = z.discriminatedUnion('action', [
  botJob.extend({ action: z.literal('find'), key: workflowKey }),
  botJob.extend({ action: z.literal('status'), itemId: botId }),
  botJob.extend({ action: z.literal('resume'), itemId: botId }),
  botJob.extend({
    action: z.literal('send'),
    key: workflowKey,
    attempt: version,
    botId,
    title: z.string().min(1).max(512),
    text: z.string().min(1).max(65536),
    lineage: botHandoffLineage
  })
])
const botItem = z.strictObject({
  itemId: botId,
  botId,
  number: version,
  attempt: version,
  delivered: z.boolean(),
  status: z.enum(['working', 'done', 'canceled', 'capped'])
})
export const workflowMethods = [
  method(
    'botItems.list',
    'botItems:send',
    false,
    botProject,
    z.array(z.strictObject({ id: botId, name: z.string().max(512) })).max(100)
  ),
  method('botItems.execute', 'botItems:send', true, botAction, botItem.nullable()),
  method(
    'projectAlerts.send',
    'projectAlerts:send',
    true,
    projectAlert,
    z.strictObject({ delivered: z.boolean() })
  ),
  method('availability.check', 'requests:send', false, availabilityQuery, availabilityResult),
  method('requests.verify', 'requests:verify', false, verifyRequest, z.boolean()),
  method('requests.send', 'requests:send', true, requestSchema, responseSchema),
  method(
    'executionSnapshots.readState',
    'executionSnapshots:run',
    false,
    executionSnapshotStateParams,
    executionSnapshotStateResult
  ),
  method(
    'executionSnapshots.run',
    'executionSnapshots:run',
    true,
    executionSnapshotRunParams,
    executionSnapshotRunResult
  ),
  ...workspaceSourceMethods,
  ...[...liveResourceMethods, ...resourceCatalogMethods].map(
    ({ name, capability, params, result }) => method(name, capability, false, params, result)
  ),
  ...resourceViewMethods.map(({ name, capability, mutation, params, result }) =>
    method(name, capability, mutation, params, result)
  ),
  method(
    'agentUsage.changes',
    'agentUsage:read',
    false,
    agentUsageChangesParams,
    agentUsageChangesResult
  ),
  method(
    'agentUsage.session',
    'agentUsage:read',
    false,
    agentUsageSessionParams,
    agentUsageSessionResult
  ),
  method(
    'workspaces.createWorktree',
    'workspaces:manage',
    true,
    workspaceCreateWorktreeParams,
    workspaceCreateWorktreeResult
  ),
  method(
    'workspaces.removeWorktree',
    'workspaces:manage',
    true,
    workspaceRemoveWorktreeParams,
    workspaceRemoveWorktreeResult
  ),
  method(
    'workspaces.createBareWorktree',
    'workspaces:manage',
    true,
    workspaceCreateWorktreeParams,
    workspaceCreateWorktreeResult
  ),
  method(
    'workspaces.discardPreview',
    'workspaces:manage',
    false,
    workspaceDiscardPreviewParams,
    workspaceDiscardPreviewResult
  ),
  method(
    'workspaces.discardWorktree',
    'workspaces:manage',
    true,
    workspaceDiscardParams,
    workspaceDiscardResult
  ),
  method(
    'workspaces.createFolder',
    'workspaces:manage',
    true,
    workspaceCreateFolderParams,
    workspaceCreateFolderResult
  ),
  method(
    'workspaces.deleteFolder',
    'workspaces:manage',
    true,
    workspaceDeleteFolderParams,
    workspaceDeleteFolderResult
  ),
  method(
    'workspaces.inspect',
    'workspaces:manage',
    false,
    workspaceInspectParams,
    workspaceInspectResult
  ),
  method(
    'workspaces.readFile',
    'workspaces:manage',
    false,
    workspaceReadFileParams,
    workspaceReadFileResult
  ),
  method(
    'workspaces.writeFile',
    'workspaces:manage',
    true,
    workspaceWriteFileParams,
    workspaceWriteFileResult
  ),
  method(
    'workspaces.copyFile',
    'workspaces:manage',
    true,
    workspaceCopyFileParams,
    workspaceCopyFileResult
  ),
  method('sessions.launch', 'sessions:manage', true, sessionLaunchParams, sessionLaunchResult),
  method('sessions.stop', 'sessions:manage', true, sessionStopParams, sessionStopResult),
  method('sessions.inspect', 'sessions:manage', false, sessionInspectParams, sessionInspectResult),
  method(
    'sessions.setTitle',
    'sessions:manage',
    false,
    sessionSetTitleParams,
    sessionSetTitleResult
  ),
  method('sessions.agents', 'sessions:manage', false, sessionAgentsParams, sessionAgentsResult),
  method('sessions.list', 'sessions:manage', false, sessionListParams, sessionListResult),
  method('sessions.send', 'sessions:manage', true, sessionSendParams, sessionSendResult),
  method(
    'sessions.startChat',
    'sessions:manage',
    true,
    sessionStartChatParams,
    sessionStartChatResult
  ),
  method(
    'sessions.continueChat',
    'sessions:manage',
    true,
    sessionContinueChatParams,
    sessionContinueChatResult
  ),
  method(
    'sessions.readChat',
    'sessions:manage',
    false,
    sessionReadChatParams,
    sessionReadChatResult
  ),
  method(
    'sessions.accessSupport',
    'sessions:manage',
    false,
    sessionAccessSupportParams,
    sessionAccessSupportResult
  ),
  ...sessionChildMethods.map(({ name, mutation, params, result }) =>
    method(name, 'sessions:manage', mutation, params, result)
  ),
  method(
    'executionLeases.acquire',
    'executionLeases:own',
    true,
    executionLeaseAcquireParams,
    executionLeaseAcquireResult
  ),
  method(
    'executionLeases.update',
    'executionLeases:own',
    false,
    executionLeaseUpdateParams,
    executionLeaseUpdateResult
  ),
  method(
    'executionLeases.release',
    'executionLeases:own',
    false,
    executionLeaseReleaseParams,
    executionLeaseReleaseResult
  ),
  method(
    'executionLeases.status',
    'executionLeases:own',
    false,
    executionLeaseStatusParams,
    executionLeaseStatusResult
  ),
  method(
    'ownerApprovals.submit',
    'ownerApprovals:request',
    true,
    ownerApprovalSubmitParams,
    ownerApprovalSubmitResult
  ),
  method(
    'ownerApprovals.withdraw',
    'ownerApprovals:request',
    false,
    ownerApprovalWithdrawParams,
    ownerApprovalWithdrawResult
  ),
  method(
    'ownerApprovals.changes',
    'ownerApprovals:request',
    false,
    ownerApprovalChangesParams,
    ownerApprovalEitherChangesResult
  ),
  method(
    'ownerApprovals.acknowledge',
    'ownerApprovals:request',
    true,
    ownerApprovalAcknowledgeParams,
    ownerApprovalAcknowledgeResult
  ),
  method(
    'repositoryReviews.inspect',
    'pullRequests:read',
    false,
    repositoryQuery,
    repositoryResult
  ),
  method('projects.catalog', 'projects:read', false, z.strictObject({}), projectCatalog),
  method(
    'profile.directory',
    'profile:own',
    false,
    z.strictObject({}),
    z.strictObject({ path: z.string().min(1), generation: z.string().min(1) })
  ),
  method('records.get', 'records:own', false, z.strictObject(key), feature.nullable()),
  method(
    'records.list',
    'records:own',
    false,
    z.strictObject({ collection: workflowKey, ...page }),
    z.strictObject({ items: z.array(feature).max(100), cursor: workflowKey.nullable() })
  ),
  method(
    'records.commit',
    'records:own',
    true,
    z.strictObject({ writes: writeBatch, lease: lease.optional() }),
    z.strictObject({ revisions: z.array(version).max(100) })
  ),
  method(
    'jobs.enqueue',
    'jobs:own',
    true,
    z.strictObject({
      ...idempotency,
      handler: workflowKey,
      version,
      checkpoint: z.json(),
      dueAt: revision
    }),
    jobSchema
  ),
  method(
    'jobs.verify',
    'jobs:own',
    false,
    z.strictObject({ lease }),
    z.strictObject({ expiresAt: revision })
  ),
  method('jobs.checkpoint', 'jobs:own', true, jobCheckpoint, jobSchema),
  method('jobs.cancel', 'jobs:own', true, z.strictObject({ jobId: z.uuid() }), jobSchema),
  method('jobs.wait', 'jobs:own', true, jobWaitParams, jobWaitResult),
  method('jobs.signal', 'jobs:own', true, jobSignalParams, jobSignalResult),
  method('checks.wait', 'pullRequests:read', true, checks.checkWaitParams, checks.checkWaitResult),
  method('checks.control', 'jobs:own', true, checks.checkControlParams, checks.checkControlResult),
  method('checks.status', 'jobs:own', false, checks.checkStatusParams, checks.checkStatusResult),
  method(
    'agents.completed',
    'agents:read',
    false,
    z.strictObject({ ...page, projectKey: projectScope.optional() }),
    z.strictObject({ items: z.array(completionSchema).max(100), cursor: workflowKey.nullable() })
  ),
  method(
    'agents.inspect',
    'agents:read',
    false,
    z.strictObject({ projectKey: projectScope.optional(), session: workflowKey }),
    session
  ),
  method(
    'agents.start',
    'agents:launch',
    true,
    z.strictObject({
      ...idempotency,
      projectKey: projectScope.optional(),
      lease,
      source: workflowKey,
      prompt: z.string().min(1).max(4096)
    }),
    session
  ),
  method(
    'agents.message',
    'agents:message',
    true,
    z.strictObject({
      ...idempotency,
      projectKey: projectScope.optional(),
      lease,
      session: workflowKey,
      prompt: z.string().min(1).max(4096)
    }),
    session
  ),
  method(
    'plugins.call',
    'plugins:call',
    false,
    z.strictObject({ pluginKey: workflowKey, name: workflowKey, version, input: z.json() }),
    z.json()
  )
]
