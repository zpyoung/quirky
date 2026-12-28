import { liveResourceTarget, resourceCursor } from '../plugins/live-resources'
import { requestSchema } from '../plugins/plugin-workflows'
import { projectGrants, projectScope } from '../plugins/project-catalog'
import { workflowKey } from '../plugins/workflow-key'
import { toolName, toolRequest } from '../plugins/plugin-tools'
import { z } from 'zod'
import { isQualifiedPluginKey } from '../plugins/plugin-tab-key'
import { isPluginManifestId } from '../plugins/plugin-id-format'
import { mobilePluginActions, panelSessionTokenSchema } from '../plugins/plugin-panel-session-wire'
import { pluginApprovalDecisionSchema } from '../plugins/plugin-approval'
import {
  pluginAgentModelApprovalSchema,
  pluginAgentModelRemovalSchema,
  pluginAgentModelsRequestSchema
} from '../plugins/plugin-agent-model'
import { pluginConsentRequestSchema } from '../plugins/plugin-consent-request'

/** Stops the turns a plugin's agents are running; without it such a change is refused. */
const stopRunning = z.boolean().optional()
/** A worktree or folder workspace, for a client that doesn't know its project. */
const workspace = z.string().min(1).max(4096)

export const MobilePluginPanelClose = z.strictObject({ handle: z.uuid() })
export const MobilePluginPanelRead = MobilePluginPanelClose.extend({
  offset: z.number().int().nonnegative()
})
export const MobilePluginPanelOpen = MobilePluginPanelClose.extend({
  pluginKey: z.string().max(180).refine(isQualifiedPluginKey),
  panelId: z.string().max(64).refine(isPluginManifestId)
})
export const MobilePluginPanelAction = MobilePluginPanelClose.extend({
  sessionToken: panelSessionTokenSchema,
  action: z.enum(mobilePluginActions),
  params: z.unknown().optional()
})

/** Loose, so a newer client can add to them. The host proves who is asking by itself. */
export const PluginLiveResourceReleaseParams = z.object({
  /** The client's own ID for one view. It stays the same when the view subscribes again. */
  handle: z.uuid()
})
export const PluginLiveResourceSubscribeParams = PluginLiveResourceReleaseParams.extend({
  /** The `liveResources` contract versions that this client can apply. */
  contracts: z.array(z.number().int().positive()).min(1).max(8),
  /** The schema versions that this client can show. The host picks the newest one it may send. */
  schemas: z.array(z.number().int().positive()).min(1).max(64),
  /** The plugin whose declared read and project grants the view relies on. */
  reader: z.string().max(180).refine(isQualifiedPluginKey),
  projectKey: projectScope.optional(),
  workspace: workspace.optional(),
  resource: liveResourceTarget,
  /** Where the held view is, and the grant its last frame carried. */
  resume: z.object({ cursor: resourceCursor, grant: z.string().min(1).max(128) }).optional()
}).refine(({ projectKey, workspace }) => projectKey ?? workspace, 'needs a project or a workspace')
export type PluginLiveResourceSubscribeRequest = z.infer<typeof PluginLiveResourceSubscribeParams>
export const PluginLiveResourceAcknowledgeParams = z.object({
  stream: z.uuid(),
  /** The last frame applied, or 0 before the first. Repeating it keeps the stream alive. */
  sequence: z.number().int().nonnegative()
})

const resourceViewTarget = {
  projectKey: projectScope.optional(),
  /** A worktree or folder workspace, for a client that doesn't know its project. */
  workspace: z.string().min(1).max(4096).optional()
}
const hasTarget = ({ projectKey, workspace }: { projectKey?: string; workspace?: string }) =>
  Boolean(projectKey ?? workspace)
const NEEDS_TARGET = 'needs a project or a workspace'
const viewRevision = z.number().int().positive()

/** Loose, so a newer client can add to them. */
export const PluginResourceViewListParams = z
  .object(resourceViewTarget)
  .refine(hasTarget, NEEDS_TARGET)
export const PluginResourceViewOpenParams = z
  .object({
    ...resourceViewTarget,
    viewId: workflowKey,
    /** Opens what waits for review instead of what was saved. */
    proposal: z.boolean().default(false)
  })
  .refine(hasTarget, NEEDS_TARGET)
export const PluginResourceViewDecideParams = z
  .object({
    ...resourceViewTarget,
    viewId: workflowKey,
    token: z.string().min(1).max(256),
    decision: z.enum(['save', 'decline'])
  })
  .refine(hasTarget, NEEDS_TARGET)
export type PluginResourceViewDecision = z.infer<typeof PluginResourceViewDecideParams>
export const PluginResourceViewChangeParams = z
  .object({
    ...resourceViewTarget,
    viewId: workflowKey,
    /** The revision that the owner was looking at. */
    revision: viewRevision,
    /** The earlier revision to bring back. Without it, the view is removed. */
    restore: viewRevision.optional()
  })
  .refine(hasTarget, NEEDS_TARGET)
export type PluginResourceViewChange = z.infer<typeof PluginResourceViewChangeParams>

export const PluginReadExportParams = z.strictObject({
  pluginKey: z.string().max(180).refine(isQualifiedPluginKey),
  name: z.string().min(1).max(128),
  version: z.number().int().positive(),
  input: z.union([z.strictObject({}), z.strictObject({ id: z.string().min(1).max(128) })])
})

export const PluginReadProviderParams = requestSchema
  .extend({
    pluginKey: z.string().max(180).refine(isQualifiedPluginKey),
    projectKey: projectScope.optional(),
    workspace: workspace.optional()
  })
  .refine(
    (request) => (request.projectKey === undefined) !== (request.workspace === undefined),
    'needs either a project or a workspace'
  )

export const PluginActionRequest = z.strictObject({
  pluginKey: z.string().max(180).refine(isQualifiedPluginKey),
  generation: z.uuid(),
  projectKey: projectScope,
  version: z.literal(1),
  name: toolName,
  readOnly: z.boolean().optional(),
  input: z.record(z.string(), z.json())
})

export const PluginRunActionParams = PluginActionRequest.extend({
  /** Set by the avatar's gate once you approved the whole change; the avatar can't send it. */
  reviewed: z.literal(true).optional()
})

export const PluginSetEnabledParams = z.object({
  pluginKey: z.string().refine(isQualifiedPluginKey, 'invalid qualified plugin key'),
  enabled: z.boolean(),
  stopRunning
})

export const PluginSystemParams = z.strictObject({ turnOn: z.literal(true).optional() })

export const PluginGrantProjectsParams = z.strictObject({
  pluginKey: z.string().refine(isQualifiedPluginKey, 'invalid qualified plugin key'),
  projectKeys: projectGrants,
  autoGrantFuture: z.boolean().optional()
})

export const PluginConsentParams = pluginConsentRequestSchema.extend({ stopRunning })

/** A caller that knows no extension rows doesn't get them: it would offer to allow something it
 *  can't describe. */
export const PluginApprovalsParams = z.object({ extensions: z.boolean().optional() }).optional()
export const PluginDecideApprovalParams = pluginApprovalDecisionSchema.extend({ stopRunning })

export const PluginAgentModelsParams = pluginAgentModelsRequestSchema
export const PluginApproveAgentModelParams = pluginAgentModelApprovalSchema
export const PluginRemoveAgentModelParams = pluginAgentModelRemovalSchema

export const PluginReadPanelEntryParams = z.object({
  pluginKey: z.string().min(1),
  panelId: z.string().min(1)
})

export const PluginToolsParams = z.strictObject({
  pluginKey: z.string().min(1),
  generation: z.string().min(1),
  request: toolRequest
})

export const PluginInvokeCommandParams = z.object({
  pluginKey: z.string().min(1),
  commandId: z.string().min(1),
  args: z.unknown().optional()
})

export const PluginsPanelActionParams = z.unknown()

export const PluginPanelPushSubscribeParams = z.object({ pluginKey: z.string().min(1) })

export const PluginRestartServiceParams = z.object({
  pluginKey: z.string().min(1),
  serviceId: z.string().min(1)
})

export const PluginSetSecretParams = z.object({
  pluginKey: z.string().min(1),
  name: z.string().min(1),
  value: z.string()
})

const pluginKey = z.string().refine(isQualifiedPluginKey)
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const source = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('folder'), path: z.string().min(1).max(32768) }),
  z.strictObject({
    kind: z.literal('git'),
    url: z.string().min(1).max(32768),
    ref: z.string().min(1).max(4096)
  })
])
const target = { pluginKey, expectedGeneration: z.uuid().nullable() }
export const PluginManageParams = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('preview'), source }),
  z.strictObject({
    action: z.literal('track'),
    ...target,
    branch: z.string().min(1).max(128),
    publicKey: z.string().length(60).base64()
  }),
  z.strictObject({ action: z.enum(['untrack', 'update']), ...target }),
  z.strictObject({
    action: z.literal('purge'),
    ...target,
    fingerprint: z.string().min(1).max(512),
    revision: digest,
    confirm: z.literal(true)
  }),
  z.strictObject({ action: z.literal('apply'), ...target, source, hash: digest }),
  z.strictObject({
    action: z.literal('link'),
    ...target,
    path: z.string().min(1).max(32768),
    hash: digest
  }),
  z.strictObject({ action: z.literal('unlink'), ...target, stopRunning }),
  z.strictObject({ action: z.enum(['reload', 'rollback', 'pause', 'resume']), ...target })
])
export type PluginManageRequest = z.infer<typeof PluginManageParams>
export type PluginManageResult = {
  pluginKey: string
  generation: string | null
  revision?: string
  hash?: string
  commit?: string
  awaitingBuild?: boolean
  conflict?: boolean
}
