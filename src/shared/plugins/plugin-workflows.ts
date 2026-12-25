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
import * as loopHistory from './loop-history'
import {
  ownerApprovalChangesParams,
  ownerApprovalChangesResult,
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
import { repositoryQuery, repositoryResult } from './repository-reviews'
import { projectCatalog, projectScope } from './project-catalog'
import { z } from 'zod'
import type { PluginCapabilityKind } from './plugin-capabilities'

export const workflowKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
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
export const lease = z.strictObject({ jobId: z.uuid(), token: z.uuid() })
const checkpoint = z.strictObject({
  lease,
  checkpoint: z.json(),
  status: z.enum(['queued', 'done', 'paused']),
  dueAt: revision.optional()
})
export const jobSchema = z.strictObject({
  jobId: z.uuid(),
  handler: workflowKey,
  version,
  status: z.enum(['queued', 'running', 'paused', 'done', 'cancelled']),
  attempts: revision,
  checkpoint: z.json(),
  dueAt: revision
})
export type PluginJob = z.infer<typeof jobSchema>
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
function method(
  name: string,
  capability: PluginCapabilityKind,
  mutation: boolean,
  params: z.ZodType,
  result: z.ZodType
) {
  return {
    name,
    capability,
    mutation,
    params,
    result,
    since: '2.0',
    scope: 'host-project' as const,
    panel: false
  }
}
const documentSchema = z
  .record(z.string(), z.json())
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= 65536,
    'payload_too_large'
  )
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
  method('loopHistory.list', 'loopHistory:read', false, loopHistory.listQuery, loopHistory.page),
  method('loopHistory.read', 'loopHistory:read', false, loopHistory.readQuery, loopHistory.record),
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
    ownerApprovalChangesResult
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
  method('jobs.checkpoint', 'jobs:own', true, checkpoint, jobSchema),
  method('jobs.cancel', 'jobs:own', true, z.strictObject({ jobId: z.uuid() }), jobSchema),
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
export const workflowCapabilities = {
  'botItems:send':
    'Send work to explicitly authorized bots, start bot chats and check the status of items created by this plugin',
  'projectAlerts:send':
    'Display project notifications on this desktop and paired devices with access to the project',
  'editorLocation:read':
    'Receive the active file’s relative path and line when you run an editor command in an approved local project',
  'toolSource:read':
    'Identify the agent, session, workspace, branch and commit that called a tool in an approved project',
  'executionSnapshots:run':
    'Inspect workspaces and run bounded commands in isolated temporary snapshots for approved projects',
  'agentUsage:read': 'Read session usage and cost metrics for approved projects',
  'loopHistory:read':
    'Read what loops did, how they ended, which agent and model they used and what they cost in approved projects, including loops that ran earlier',
  'workspaces:manage':
    'Create, inspect, read/write scoped files, and remove owned workspaces in approved projects',
  'sessions:manage':
    'Launch, list, message, title, inspect, and stop agent sessions within approved project workspaces',
  'executionLeases:own':
    'Acquire host-enforced workspace boundary and worker-limit execution leases in approved projects',
  'ownerApprovals:request':
    'Submit owner approval and decision requests with desktop and paired phone delivery in approved projects',
  'pullRequests:read': 'Read pull requests, branch heads and commit ancestry in approved projects',
  'requests:verify': 'Verify the current grant of a plugin requesting an action',
  'requests:send':
    'Send declared requests, including changes, to approved plugins in shared projects',
  'projects:read':
    'Read identities and workspace membership for explicitly granted projects and folders',
  'profile:own':
    'Use persistent private data shared by approved installations and development links of this plugin',
  'records:own': 'Read and write private project records',
  'jobs:own': 'Schedule background work on this host',
  'agents:read':
    'Read completed sessions and inspect this plugin’s sessions in the approved project',
  'agents:launch': 'Start agent reviews in the approved project. Provider charges may apply.',
  'agents:message': 'Send instructions to agent sessions started by this plugin',
  'plugins:call': 'Call approved read-only exports of other plugins'
}
