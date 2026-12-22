import { z } from 'zod'
import {
  AgentCliUpdateCheckResultSchema,
  AgentCliUpdateRunResultSchema
} from '../../../src/shared/rpc-contract/agent-cli-update-results'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import { rpcResultOrThrow } from '../transport/rpc-operation'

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

export const desktopAppUpdateStatus = rpcResultOrThrow({
  name: 'updater.mobile-app-status',
  method: 'updater.getStatus',
  read: rpcResultVariant('desktop-app-updater-snapshot', appSnapshot)
})
export const desktopAppUpdateCheck = rpcResultOrThrow({
  name: 'updater.mobile-app-check',
  method: 'updater.check',
  read: rpcResultVariant('desktop-app-updater-snapshot', appSnapshot)
})
export const desktopAppUpdateDownload = rpcResultOrThrow({
  name: 'updater.mobile-app-download',
  method: 'updater.download',
  read: rpcResultVariant('desktop-app-updater-snapshot', appSnapshot)
})
export const desktopAppUpdateInstall = rpcResultOrThrow({
  name: 'updater.mobile-app-install',
  method: 'updater.install',
  read: rpcResultVariant('desktop-app-updater-install', appInstall)
})
export const desktopAgentUpdatesCheck = rpcResultOrThrow({
  name: 'agentCliUpdate.mobile-check',
  method: 'agentCliUpdate.check',
  read: rpcResultVariant('desktop-agent-updates', AgentCliUpdateCheckResultSchema)
})
export const desktopAgentUpdateRun = rpcResultOrThrow({
  name: 'agentCliUpdate.mobile-update',
  method: 'agentCliUpdate.run',
  read: rpcResultVariant('desktop-agent-update-result', AgentCliUpdateRunResultSchema)
})
export const desktopManagedServersList = rpcResultOrThrow({
  name: 'managedServer.mobile-list',
  method: 'managedServer.list',
  read: rpcResultVariant('desktop-managed-servers', serverList)
})
export const desktopManagedServerStatus = rpcResultOrThrow({
  name: 'managedServer.mobile-status',
  method: 'managedServer.status',
  read: rpcResultVariant('desktop-managed-server-status', serverStatus)
})
export const desktopManagedServerUpdate = rpcResultOrThrow({
  name: 'managedServer.mobile-update',
  method: 'managedServer.update',
  read: rpcResultVariant('desktop-managed-server-update', serverUpdate)
})

export type MobileAppUpdateSnapshot = z.infer<typeof appSnapshot>
export type MobileManagedServerStatus = z.infer<typeof serverStatus>
