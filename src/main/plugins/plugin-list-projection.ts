import type { PluginSlot, PluginPanelContribution } from '../../shared/plugins/plugin-manifest'
import {
  PLUGIN_CAPABILITY_DESCRIPTIONS,
  type PluginCapabilityKind
} from '../../shared/plugins/plugin-capabilities'
import { needsReconsent } from '../../shared/plugins/plugin-consent-state'
import { pluginPanelTabKey } from '../../shared/plugins/plugin-manifest'
import type { PluginLockfile } from '../../shared/plugins/plugin-install-lockfile'
import { isInvalidDiscoveredPlugin, type ValidDiscoveredPlugin } from './plugin-discovery'
import { isCaptureRoute } from '../../shared/plugins/capture-draft'
import type { PluginService } from './plugin-service'
import { listPluginVmRecipeCommands } from '../../shared/plugins/plugin-vm-recipe-artifact'
import type { PluginCommandRegistration } from './plugin-command-registry'
import { pluginListProvenance } from './plugin-list-provenance'
import { invalidPluginListEntry, ungrantedPluginListEntry } from './plugin-list-inert-entry'
import type { PluginConsentSnapshot } from '../../shared/global-settings-types'
import type { PluginServiceContribution } from '../../shared/plugins/plugin-service-manifest'
import { mapWithConcurrency } from '../../shared/map-with-concurrency'

const PLUGIN_LIST_PROJECTION_CONCURRENCY = 4

// Why: PluginService options carry no settings reader for snapshots, so the
// composition root that owns the store injects one instead.
let readConsentSnapshots: () => Record<string, PluginConsentSnapshot> = () => ({})

export function setPluginConsentSnapshotReader(
  reader: () => Record<string, PluginConsentSnapshot>
): void {
  readConsentSnapshots = reader
}

/**
 * Wire projection of installed plugins for the renderer and serve RPC.
 * `invalid` = unreadable/failed manifest; `pending` = awaiting (re-)consent;
 * `idle` = enabled with no worker running (lazy); `restarting` = waiting for
 * supervised backoff; `errored` = crashed past the budget or failed to activate.
 */

export type PluginListPanelEntry = {
  clientApi?: 1
  badge?: PluginPanelContribution['badge']
  dock?: true
  id: string
  title: string
  icon?: string
  tabKey: `plugin:${string}`
  location: 'sidebar' | 'main' | 'page'
}

export type PluginListServiceEntry = {
  id: string
  command: string
  args: string[]
  resolvedCommand: string | null
  env: { name: string; source: 'shell' | 'secret' | 'unset'; pattern: string }[]
  state: 'stopped' | 'starting' | 'running' | 'restarting' | 'failed'
  consecutiveFailures: number
  nextRetryAt: number | null
  lastError: string | null
  stderrTail: string[]
}

export type PluginListStatus =
  | 'running'
  | 'restarting'
  | 'idle'
  | 'pending'
  | 'disabled'
  | 'errored'
  | 'invalid'

/** Present while this desktop can offer the plugin something to save. */
export type PluginCaptureReviewEntry = {
  panel: string
  title: string
  translations?: PluginSlot['translations']
  /** The plugins whose records it reviews. */
  recordsFrom: string[]
}

export type PluginListEntry = {
  pluginKey: string
  /** Opaque identity of the exact capabilities and worker tier shown for review. */
  consentFingerprint: string | null
  /** What the user last approved; null when never approved or approved before snapshots existed. */
  consentSnapshot: PluginConsentSnapshot | null
  name: string
  version: string
  publisher: string
  description?: string
  status: PluginListStatus
  needsReconsent: boolean
  error?: string
  pluginApi?: 1 | 2
  tools?: string
  mobileReadable?: boolean
  isDev: boolean
  generation?: string
  previousRevision?: string
  paused?: boolean
  developmentFolder?: string
  slots?: PluginSlot[]
  captureReview?: PluginCaptureReviewEntry
  projectScopes?: string[]
  /** The plugin stays inert until the owner grants it projects. */
  needsProjectGrants?: boolean
  /** Present for plugins that use projects; `fixed` means the environment decides. */
  projectAccess?: { fixed: boolean; autoGrantFuture?: boolean }
  projectId?: string
  tracking?: { url: string; branch: string; publicKey: string; paused: boolean; commit: string }
  failedRevision?: string
  reloadError?: string
  revision?: string
  official: boolean
  bundled: boolean
  capabilities: { kind: PluginCapabilityKind; description: string }[]
  panels: PluginListPanelEntry[]
  commands: {
    id: string
    title: string
    context: 'global' | 'worktree'
    handler: PluginCommandRegistration['handler']
    keybindings: { key: string; when: 'global' | 'worktree' }[]
  }[]
  /** Filled by the service supervisor; shape pinned by the services projection schema. */
  services: PluginListServiceEntry[]
  hasWorker: boolean
  vmRecipes: {
    id: string
    name: string
    description?: string
    commands: { phase: 'create' | 'suspend' | 'resume' | 'destroy'; command: string }[]
  }[]
  restarts: number
  source?: {
    kind: 'local-path' | 'git' | 'marketplace' | 'bundled'
    reference: string
    resolvedCommit: string | null
    contentHash: string
    marketplace?: { reference: string; resolvedCommit: string }
  }
}

/** Declared services stand in until the supervisor tracks them, so a plugin
 *  awaiting consent can still show what it would run. */
function projectServices(
  declared: readonly PluginServiceContribution[],
  live: () => PluginListServiceEntry[]
): PluginListServiceEntry[] {
  if (declared.length === 0) {
    return []
  }
  const tracked = live()
  if (tracked.length > 0) {
    return tracked
  }
  return declared.map((entry) => ({
    id: entry.id,
    command: entry.command,
    args: entry.args,
    resolvedCommand: null,
    env: entry.env.map((pattern) => ({ name: pattern, source: 'unset', pattern })),
    state: 'stopped',
    consecutiveFailures: 0,
    nextRetryAt: null,
    lastError: null,
    stderrTail: []
  }))
}

/** `readable` is whether its commands can run. Only this desktop shows sidebar items. */
function projectSlots(slots: PluginSlot[] | undefined, readable: boolean, localSettings: boolean) {
  return slots?.map(({ sidebar, search, ...slot }) => ({
    ...slot,
    ...(sidebar && readable && localSettings ? { sidebar } : {}),
    ...(search && readable ? { search } : {})
  }))
}

function projectCaptureReview({
  manifest
}: ValidDiscoveredPlugin): { captureReview: PluginCaptureReviewEntry } | Record<string, never> {
  const { captureReview, requests = [] } = manifest.contributes
  return captureReview
    ? {
        captureReview: {
          ...captureReview,
          recordsFrom: requests.filter(isCaptureRoute).map((route) => route.pluginKey)
        }
      }
    : {}
}

export async function buildPluginList(
  service: PluginService,
  lock: PluginLockfile,
  localSettings = false
): Promise<PluginListEntry[]> {
  const consents = {
    pluginConsents: service.options.getPluginConsents(),
    disabledPlugins: service.options.getDisabledPlugins()
  }
  const consentSnapshots = readConsentSnapshots()
  return mapWithConcurrency(
    service.getDiscovered(),
    PLUGIN_LIST_PROJECTION_CONCURRENCY,
    async (plugin, index): Promise<PluginListEntry> => {
      const projectAccess = (pluginKey: string) => {
        if (!localSettings) {
          return {}
        }
        const fixed = !!service.options.environmentProjectGrants?.[pluginKey]
        return {
          projectAccess: {
            fixed,
            ...(service.options.autoGrantFuture
              ? { autoGrantFuture: !fixed && service.options.autoGrantFuture(pluginKey) }
              : {})
          }
        }
      }
      if (isInvalidDiscoveredPlugin(plugin)) {
        const { needsProjectGrants: pending, pluginKey, isDev } = plugin
        if (!pending || !pluginKey) {
          return invalidPluginListEntry(plugin, index)
        }
        return {
          ...ungrantedPluginListEntry(pluginKey, pending.manifest, isDev),
          ...pluginListProvenance(lock, pluginKey, isDev, pending.contentHash),
          ...projectAccess(pluginKey)
        }
      }
      const activation = service.activationState(plugin)
      const worker = service.workerState(plugin.pluginKey)
      const activationError = service.activationError(plugin.pluginKey)
      let status: PluginListStatus
      if (activation === 'disabled') {
        status = 'disabled'
      } else if (activation === 'pending') {
        status = 'pending'
      } else if (worker.state === 'errored' || activationError) {
        status = 'errored'
      } else if (worker.state === 'restarting') {
        status = 'restarting'
      } else {
        status = worker.state === 'running' ? 'running' : 'idle'
      }
      return {
        pluginKey: plugin.pluginKey,
        consentFingerprint: plugin.consentFingerprint,
        consentSnapshot: consentSnapshots[plugin.grantKey ?? plugin.pluginKey] ?? null,
        name: plugin.manifest.name,
        version: plugin.manifest.version,
        publisher: plugin.manifest.publisher,
        ...(plugin.manifest.description ? { description: plugin.manifest.description } : {}),
        status,
        needsReconsent: needsReconsent(
          plugin.grantKey ?? plugin.pluginKey,
          plugin.consentFingerprint,
          consents
        ),
        ...(status === 'errored'
          ? { error: activationError ?? 'plugin worker crashed repeatedly' }
          : {}),
        isDev: plugin.isDev,
        ...(plugin.manifest.pluginApi === 2
          ? {
              pluginApi: plugin.manifest.pluginApi,
              mobileReadable: !!plugin.manifest.contributes.panelCommands?.some(
                (c) => c.access !== 'preferences'
              )
            }
          : {}),
        ...(activation === 'approved' && plugin.manifest.contributes.tools
          ? { tools: plugin.manifest.contributes.tools }
          : {}),
        revision: plugin.revision,
        previousRevision: plugin.previousRevision,
        paused: plugin.paused,
        ...(localSettings && plugin.devPath ? { developmentFolder: plugin.devPath } : {}),
        slots: projectSlots(
          plugin.manifest.contributes.slots,
          activation === 'approved' && status !== 'errored' && !!plugin.projectScopes?.length,
          localSettings
        ),
        ...(localSettings && service.options.captures && activation === 'approved'
          ? projectCaptureReview(plugin)
          : {}),
        projectId: plugin.projectId,
        ...(localSettings && plugin.projectScopes ? { projectScopes: plugin.projectScopes } : {}),
        tracking: plugin.tracking,
        failedRevision: plugin.failedRevision,
        reloadError: plugin.reloadError,
        generation: activation === 'approved' ? plugin.generation : undefined,
        ...pluginListProvenance(lock, plugin.pluginKey, plugin.isDev, plugin.contentHash),
        ...(plugin.projectScopes ? projectAccess(plugin.pluginKey) : {}),
        capabilities: plugin.manifest.capabilities.map((capability) => ({
          kind: capability.kind,
          description:
            plugin.manifest.pluginApi === 2 && capability.kind === 'events:subscribe'
              ? plugin.manifest.contributes.events.some((e) => e.on === 'pullRequest.observed')
                ? 'Receive pull request updates for approved projects'
                : plugin.manifest.contributes.events.some((e) => e.on === 'agent.session.completed')
                  ? 'Receive completed agent session references for approved projects'
                  : 'Receive changes to pipeline runs for the approved project'
              : PLUGIN_CAPABILITY_DESCRIPTIONS[capability.kind]
        })),
        panels: plugin.manifest.contributes.panels.map((panel) => ({
          ...(panel.dock ? { dock: panel.dock } : {}),
          ...(panel.badge ? { badge: panel.badge } : {}),
          ...(panel.clientApi ? { clientApi: panel.clientApi } : {}),
          id: panel.id,
          title: panel.title,
          ...(panel.icon ? { icon: panel.icon } : {}),
          location: panel.location ?? 'sidebar',
          tabKey: pluginPanelTabKey(plugin.pluginKey, panel.id)
        })),
        commands: service.contentPacks.commands.preview(plugin.pluginKey).map((command) => ({
          id: command.id,
          title: command.title,
          context: command.context,
          handler: command.handler,
          keybindings: command.keybindings
        })),
        services: projectServices(plugin.manifest.contributes.services ?? [], () =>
          service.serviceSnapshot(plugin.pluginKey)
        ),
        hasWorker: Boolean(plugin.manifest.main),
        vmRecipes: service.contentPacks.vmRecipes.preview(plugin.pluginKey).map(({ recipe }) => ({
          id: recipe.id,
          name: recipe.name,
          ...(recipe.description ? { description: recipe.description } : {}),
          commands: listPluginVmRecipeCommands(recipe)
        })),
        restarts: worker.restarts
      }
    }
  )
}
