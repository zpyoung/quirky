import { z } from 'zod'
import {
  AgentCliUpdateCheckResultSchema,
  AgentCliUpdateRunResultSchema
} from '../../../src/shared/rpc-contract/agent-cli-update-results'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'

const appSnapshot = z.object({
  appVersion: z.string(),
  support: z.object({ automatic: z.boolean() }),
  status: z.object({
    state: z.string(),
    version: z.string().optional(),
    percent: z.number().finite().optional(),
    message: z.string().optional(),
    installing: z.boolean().optional(),
    retryAction: z.string().optional()
  })
})
const appInstall = z.object({ accepted: z.literal(true), targetVersion: z.string() })
const serverList = z.object({ servers: z.array(z.object({ id: z.string(), name: z.string() })) })
const serverStatus = z.object({
  environmentId: z.string(),
  activeVersion: z.string().nullable(),
  activeAppVersion: z.string().nullish(),
  availableUpdate: z.string().nullish(),
  deferredUpdate: z.object({ reason: z.string() }).nullish()
})
const serverUpdate = z.object({
  outcome: z.enum(['created', 'updated', 'already-current', 'deferred']),
  activeVersion: z.string().optional(),
  reason: z.string().optional()
})

export const desktopAppUpdateStatus = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'updater.mobile-app-status',
    method: 'updater.getStatus',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('desktop-app-updater-snapshot', appSnapshot)
  })
)
export const desktopAppUpdateCheck = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'updater.mobile-app-check',
    method: 'updater.check',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('desktop-app-updater-snapshot', appSnapshot)
  })
)
export const desktopAppUpdateDownload = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'updater.mobile-app-download',
    method: 'updater.download',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('desktop-app-updater-snapshot', appSnapshot)
  })
)
export const desktopAppUpdateInstall = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'updater.mobile-app-install',
    method: 'updater.install',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('desktop-app-updater-install', appInstall)
  })
)
export const desktopAgentUpdatesCheck = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agentCliUpdate.mobile-check',
    method: 'agentCliUpdate.check',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('desktop-agent-updates', AgentCliUpdateCheckResultSchema)
  })
)
export const desktopAgentUpdateRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agentCliUpdate.mobile-update',
    method: 'agentCliUpdate.run',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('desktop-agent-update-result', AgentCliUpdateRunResultSchema)
  })
)
export const desktopManagedServersList = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'managedServer.mobile-list',
    method: 'managedServer.list',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('desktop-managed-servers', serverList)
  })
)
export const desktopManagedServerStatus = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'managedServer.mobile-status',
    method: 'managedServer.status',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('desktop-managed-server-status', serverStatus)
  })
)
export const desktopManagedServerUpdate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'managedServer.mobile-update',
    method: 'managedServer.update',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('desktop-managed-server-update', serverUpdate)
  })
)

export type MobileAppUpdateSnapshot = z.infer<typeof appSnapshot>
export type MobileManagedServerStatus = z.infer<typeof serverStatus>
