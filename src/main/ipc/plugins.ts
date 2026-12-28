import { checkPanelDocument } from '../plugins/plugin-panel-preflight'
import {
  PluginGrantProjectsParams,
  PluginManageParams
} from '../../shared/rpc-contract/plugins-params'
import { managePlugin } from '../plugins/plugin-management'
import { ipcMain } from 'electron'
import { z } from 'zod'
import type { Store } from '../persistence'
import type {
  PluginPanelActionOutcome,
  PluginPanelEntry
} from '../../shared/plugins/plugin-panel-bridge'
import { getUserPluginsDir, getPluginsDataDir } from '../plugins/plugin-discovery'
import {
  installPluginFromGit,
  installPluginFromLocalPath,
  readPluginLockfile,
  removeInstalledPlugin
} from '../plugins/plugin-install'
import {
  applyPluginConsent,
  applyPluginEnablement,
  applyPluginProjectGrants,
  listPluginProjectChoices,
  normalizePluginConsentSnapshots
} from '../plugins/plugin-enablement'
import { projectGrantUpdate } from '../plugins/plugin-project-scopes'
import { setPluginConsentSnapshotReader } from '../plugins/plugin-list-projection'
import type { PluginService } from '../plugins/plugin-service'
import { bindPluginPanelOwnerLifecycle } from '../plugins/plugin-panel-owner-lifecycle'
import { isQualifiedPluginKey } from '../../shared/plugins/plugin-manifest'
import { pluginConsentRequestSchema } from '../../shared/plugins/plugin-consent-request'
import type { PluginApprovalOutcome } from '../../shared/plugins/plugin-approval'
import { pluginAgentChatTargetSchema } from '../../shared/plugins/plugin-agent-running-chat'
import { PluginDecideApprovalParams } from '../../shared/rpc-contract/plugins-params'
import {
  decidePluginApproval,
  refuseWhilePluginAgentRuns,
  runningPluginAgentChats
} from '../plugins/plugin-agent-running-chats'
import { removePluginApprovalSettings } from '../plugins/plugin-approval-settings'
import { piDurableModelAccess } from '../pi-durable/durable-model-access'
import { normalizePluginIdList } from '../../shared/plugins/plugin-consent-state'
import {
  isAllowedPluginGitUrl,
  type PluginLockfile
} from '../../shared/plugins/plugin-install-lockfile'
import {
  registerPluginMarketplaceHandlers,
  type PluginMarketplaceHandlerServices
} from './plugin-marketplaces'
import { registerPluginCaptureHandlers } from './plugin-captures'
import { registerPluginAgentSessionOpenHandler } from './plugin-agent-session-open'
import { registerPluginChatViewHandlers } from './plugin-chat-views'

export function parsePluginConsentArgs(args: unknown): z.infer<typeof pluginConsentRequestSchema> {
  return pluginConsentRequestSchema.parse(args)
}

const setEnabledArgsSchema = z.object({
  pluginKey: z.string().refine(isQualifiedPluginKey, 'invalid qualified plugin key'),
  enabled: z.boolean(),
  stopRunning: z.boolean().optional()
})

const readPanelEntryArgsSchema = z.object({
  pluginKey: z.string().min(1),
  panelId: z.string().min(1)
})

const invokeCommandArgsSchema = z.object({
  pluginKey: z.string().min(1),
  commandId: z.string().min(1),
  args: z.unknown().optional()
})

const restartServiceArgsSchema = z.object({
  pluginKey: z.string().min(1),
  serviceId: z.string().min(1)
})

const setSecretArgsSchema = z.object({
  pluginKey: z.string().min(1),
  name: z.string().min(1),
  value: z.string()
})

const installArgsSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local-path'), path: z.string().min(1) }),
  z.object({
    kind: z.literal('git'),
    url: z.string().trim().min(1).refine(isAllowedPluginGitUrl, 'git URL must use HTTPS or SSH'),
    // Why: installs must stay reproducible even when callers bypass renderer validation.
    ref: z.string().trim().min(1)
  })
])

export function parsePluginInstallArgs(args: unknown): z.infer<typeof installArgsSchema> {
  return installArgsSchema.parse(args)
}

const removeArgsSchema = z.object({
  pluginKey: z.string().refine(isQualifiedPluginKey, 'invalid qualified plugin key'),
  stopRunning: z.boolean().optional()
})
const logsArgsSchema = z.object({ pluginKey: z.string().min(1) })

// Why re-exported: moved to ../plugins/plugin-client-list so the runtime RPC can reach
// it without ipcMain. Existing importers of this path keep working.
import { listPluginsForClients } from '../plugins/plugin-client-list'

export function canRemoveInstalledPlugin(
  pluginService: PluginService,
  pluginKey: string,
  lock?: PluginLockfile
): boolean {
  return (
    lock?.plugins[pluginKey]?.source.kind !== 'bundled' &&
    pluginService.getDiscovered().some((plugin) => plugin.pluginKey === pluginKey && !plugin.isDev)
  )
}

function rendererPanelOwner(webContentsId: number): string {
  return `renderer:${webContentsId}`
}

export function registerPluginHandlers(
  store: Store,
  pluginService: PluginService,
  marketplaceServices?: PluginMarketplaceHandlerServices
): void {
  setPluginConsentSnapshotReader(() =>
    normalizePluginConsentSnapshots(store.getSettings().pluginConsentSnapshots)
  )

  store.onSettingsChanged((updates) => {
    if ('pluginSystemEnabled' in updates || 'devPluginPaths' in updates) {
      // Main owns plugin lifecycle. Renderer follow-up refreshes are UX only;
      // a crashed or remote caller must not leave old workers authoritative.
      void pluginService.refresh().catch((error) => {
        console.warn('[plugins] failed to apply plugin settings change:', error)
      })
    }
  })

  // Why: startup discovery is fire-and-forget; every handler awaits it so an
  // early renderer fetch can't observe the empty pre-discovery list.
  ipcMain.handle('plugins:list', async () => listPluginsForClients(pluginService, true))
  ipcMain.handle('plugins:listLanguagePacks', async () => {
    await pluginService.whenReady()
    return pluginService.contentPacks.languagePacks.list()
  })
  ipcMain.handle('plugins:consent', async (event, args: unknown) => {
    await pluginService.whenReady()
    const parsed = parsePluginConsentArgs(args)
    await applyPluginConsent({
      store,
      pluginService,
      pluginKey: parsed.pluginKey,
      reviewedFingerprint: parsed.reviewedFingerprint,
      decision: parsed.decision,
      originWebContentsId: event.sender.id
    })
    return listPluginsForClients(pluginService, true)
  })

  ipcMain.handle('plugins:approvals', async () => {
    await pluginService.whenReady()
    return pluginService.approvals.rows()
  })
  ipcMain.handle(
    'plugins:decideApproval',
    async (_event, args: unknown): Promise<PluginApprovalOutcome> => {
      await pluginService.whenReady()
      const decision = PluginDecideApprovalParams.parse(args)
      return { kind: 'decided', row: await decidePluginApproval(pluginService.approvals, decision) }
    }
  )
  ipcMain.handle('plugins:runningAgentChats', async (_event, args: unknown) =>
    runningPluginAgentChats(pluginAgentChatTargetSchema.parse(args))
  )

  ipcMain.handle('plugins:setEnabled', async (event, args: unknown) => {
    await pluginService.whenReady()
    const parsed = setEnabledArgsSchema.parse(args)
    if (!parsed.enabled) {
      refuseWhilePluginAgentRuns({ pluginKey: parsed.pluginKey }, parsed.stopRunning)
    }
    await applyPluginEnablement({
      store,
      pluginService,
      pluginKey: parsed.pluginKey,
      enabled: parsed.enabled,
      originWebContentsId: event.sender.id
    })
    return listPluginsForClients(pluginService, true)
  })

  ipcMain.handle('plugins:listProjectChoices', () => listPluginProjectChoices(store))
  ipcMain.handle('plugins:grantProjects', async (event, args: unknown) => {
    const parsed = PluginGrantProjectsParams.parse(args)
    await applyPluginProjectGrants({
      store,
      pluginService,
      pluginKey: parsed.pluginKey,
      projectKeys: parsed.projectKeys,
      autoGrantFuture: parsed.autoGrantFuture,
      originWebContentsId: event.sender.id
    })
    return listPluginsForClients(pluginService, true)
  })

  // Why: the renderer renders panel HTML via a sandboxed iframe srcdoc, so it
  // needs (CSP-wrapped) file contents — never a file:// path — across IPC.
  ipcMain.handle(
    'plugins:readPanelEntry',
    async (event, args: unknown): Promise<PluginPanelEntry | null> => {
      const ownerKey = rendererPanelOwner(event.sender.id)
      const ownerLease = bindPluginPanelOwnerLifecycle(event.sender, () =>
        pluginService.panels.revokeOwner(ownerKey)
      )
      await pluginService.whenReady()
      const parsed = readPanelEntryArgsSchema.parse(args)
      const entry = await pluginService.panels.open(ownerKey, parsed.pluginKey, parsed.panelId)
      if (!ownerLease.isCurrent()) {
        pluginService.panels.revokeOwner(ownerKey)
        return null
      }
      if (entry) {
        pluginService.panels.bindPreflight(ownerKey, (key, id, html, signal) =>
          checkPanelDocument(event.sender, key, id, html, signal)
        )
      }
      return entry
    }
  )

  // Panel-originated actions relayed by the renderer's postMessage bridge
  // host. Capability enforcement happens in main, never in the renderer.
  ipcMain.handle(
    'plugins:panelAction',
    async (event, args: unknown): Promise<PluginPanelActionOutcome> => {
      await pluginService.whenReady('invocation')
      return pluginService.panels.execute(rendererPanelOwner(event.sender.id), args, {
        kind: 'desktop',
        subject: 'trusted-local:desktop'
      })
    }
  )

  ipcMain.handle('plugins:invokeCommand', async (_event, args: unknown) => {
    await pluginService.whenReady('invocation')
    const parsed = invokeCommandArgsSchema.parse(args)
    return pluginService.invokeCommand(parsed.pluginKey, parsed.commandId, parsed.args, {
      kind: 'desktop',
      subject: 'trusted-local:desktop'
    })
  })

  ipcMain.handle('plugins:restartService', async (_event, args: unknown) => {
    await pluginService.whenReady()
    const parsed = restartServiceArgsSchema.parse(args)
    await pluginService.restartService(parsed.pluginKey, parsed.serviceId)
    return listPluginsForClients(pluginService, true)
  })

  ipcMain.handle('plugins:setSecret', async (_event, args: unknown) => {
    await pluginService.whenReady()
    const parsed = setSecretArgsSchema.parse(args)
    await pluginService.setServiceSecret(parsed.pluginKey, parsed.name, parsed.value)
    return listPluginsForClients(pluginService, true)
  })

  ipcMain.handle('plugins:install', async (_event, args: unknown) => {
    await pluginService.whenReady()
    const parsed = parsePluginInstallArgs(args)
    const pluginsDir = getUserPluginsDir(pluginService.options.userDataPath)
    const hostVersion = pluginService.options.hostVersion
    const result =
      parsed.kind === 'local-path'
        ? await installPluginFromLocalPath({
            pluginsDir,
            sourcePath: parsed.path,
            hostVersion
          })
        : await installPluginFromGit({
            pluginsDir,
            url: parsed.url,
            ref: parsed.ref,
            hostVersion
          })
    if (result.ok) {
      await pluginService.refresh()
    }
    return result
  })

  ipcMain.handle('plugins:remove', async (event, args: unknown) => {
    await pluginService.whenReady()
    const parsed = removeArgsSchema.parse(args)
    const pluginsDir = getUserPluginsDir(pluginService.options.userDataPath)
    const lock = await readPluginLockfile(pluginsDir)
    if (!canRemoveInstalledPlugin(pluginService, parsed.pluginKey, lock)) {
      throw new Error(`cannot remove protected or non-installed plugin ${parsed.pluginKey}`)
    }
    refuseWhilePluginAgentRuns({ pluginKey: parsed.pluginKey }, parsed.stopRunning)
    // Before the plugin goes, because a removal that fails here can be tried again.
    piDurableModelAccess(pluginService.options.userDataPath).forgetPlugin(parsed.pluginKey)
    await pluginService.removePlugin(parsed.pluginKey, () =>
      removeInstalledPlugin({
        pluginsDir,
        pluginsDataDir: getPluginsDataDir(pluginService.options.userDataPath),
        pluginKey: parsed.pluginKey
      })
    )
    // Drop the stale consent so a later reinstall re-prompts from scratch.
    const settings = store.getSettings()
    const consents = { ...settings.pluginConsents }
    delete consents[parsed.pluginKey]
    const snapshots = { ...settings.pluginConsentSnapshots }
    delete snapshots[parsed.pluginKey]
    const disabledPlugins = normalizePluginIdList(settings.disabledPlugins).filter(
      (pluginKey) => pluginKey !== parsed.pluginKey
    )
    store.updateSettings(
      {
        pluginConsents: consents,
        pluginConsentSnapshots: snapshots,
        ...projectGrantUpdate(settings, parsed.pluginKey, []),
        disabledPlugins,
        ...removePluginApprovalSettings(settings, parsed.pluginKey)
      },
      { notifyListeners: true, originWebContentsId: event.sender.id }
    )
    await pluginService.refresh()
    return listPluginsForClients(pluginService, true)
  })

  ipcMain.handle('plugins:getLogs', async (_event, args: unknown) => {
    const parsed = logsArgsSchema.parse(args)
    return pluginService.getLogs(parsed.pluginKey)
  })

  // Re-discover after settings edits (feature flag, dev paths) — the
  // renderer calls this right after updating those settings.
  ipcMain.handle('plugins:manage', async (_event, input: unknown) => {
    const request = PluginManageParams.parse(input)
    if (request.action === 'unlink') {
      refuseWhilePluginAgentRuns({ pluginKey: request.pluginKey }, request.stopRunning)
    }
    return managePlugin(pluginService, request)
  })
  ipcMain.handle('plugins:refresh', async () => {
    await pluginService.refresh()
    return listPluginsForClients(pluginService, true)
  })
  registerPluginChatViewHandlers(store, pluginService)
  registerPluginCaptureHandlers(pluginService, rendererPanelOwner)
  registerPluginAgentSessionOpenHandler(pluginService, rendererPanelOwner)
  if (marketplaceServices) {
    registerPluginMarketplaceHandlers(pluginService, marketplaceServices)
  }
}
