import {
  normalizePluginConsents,
  normalizePluginIdList
} from '../../shared/plugins/plugin-consent-state'
import type { Store } from '../persistence'
import type { PluginService } from './plugin-service'
import type { PluginConsentRequest } from '../../shared/plugins/plugin-consent-request'
import type { PluginConsentSnapshot } from '../../shared/global-settings-types'
import type { PluginManifest } from '../../shared/plugins/plugin-manifest'
import { verifyInstructionalPluginContent } from './plugin-instructional-content-integrity'
import { serializePluginMutation } from './plugin-mutation-queue'
import {
  futureProjectExclusions,
  normalizeProjectGrants,
  projectGrantUpdate
} from './plugin-project-scopes'
import { projectGrants } from '../../shared/plugins/project-catalog'

/**
 * Single write path for consent + enablement. Consent is recorded as
 * (qualified key → consent fingerprint) — never a bare id — so a capability
 * expansion or addition of trusted Node code requires re-consent. The desktop
 * IPC handlers and the headless RPC methods both route through here.
 */

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readConsentSnapshot(entry: unknown): PluginConsentSnapshot | null {
  if (!isRecord(entry)) {
    return null
  }
  const { capabilities, services } = entry
  if (!isStringArray(capabilities) || !Array.isArray(services)) {
    return null
  }
  const readServices: PluginConsentSnapshot['services'] = []
  for (const service of services) {
    if (!isRecord(service)) {
      return null
    }
    const { id, command, args, env } = service
    if (
      typeof id !== 'string' ||
      typeof command !== 'string' ||
      !isStringArray(args) ||
      !isStringArray(env)
    ) {
      return null
    }
    readServices.push({ id, command, args, env })
  }
  return { capabilities, services: readServices }
}

/** Reads back stored snapshots, dropping anything malformed. */
export function normalizePluginConsentSnapshots(
  value: unknown
): Record<string, PluginConsentSnapshot> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {}
  }
  const snapshots: Record<string, PluginConsentSnapshot> = {}
  for (const [key, entry] of Object.entries(value)) {
    const snapshot = readConsentSnapshot(entry)
    if (snapshot) {
      snapshots[key] = snapshot
    }
  }
  return snapshots
}

/** The capabilities and service launch details the user is approving right now. */
export function buildPluginConsentSnapshot(manifest: PluginManifest): PluginConsentSnapshot {
  return {
    capabilities: manifest.capabilities.map((capability) => capability.kind),
    services: (manifest.contributes.services ?? []).map((service) => ({
      id: service.id,
      command: service.command,
      args: [...service.args],
      env: [...service.env]
    }))
  }
}

/** Records the user's consent-dialog answer. Approving stores the CURRENT
 *  consent fingerprint and clears any disable; declining disables so the plugin
 *  never re-prompts on later launches. */
export async function applyPluginConsent(input: {
  store: Store
  pluginService: PluginService
  pluginKey: PluginConsentRequest['pluginKey']
  reviewedFingerprint: PluginConsentRequest['reviewedFingerprint']
  decision: PluginConsentRequest['decision']
  originWebContentsId?: number
}): Promise<void> {
  const { store, pluginService, pluginKey } = input
  const plugin = pluginService.findValidPlugin(pluginKey)
  if (!plugin) {
    throw new Error(`cannot record consent for unknown plugin ${pluginKey}`)
  }
  // Why: a same-key install can change while the dialog is open; never apply a
  // decision to capabilities or a worker trust tier the user did not review.
  if (input.decision === 'approve' && plugin.consentFingerprint !== input.reviewedFingerprint) {
    throw new Error(`plugin ${pluginKey} changed since its permissions were reviewed`)
  }
  if (input.decision === 'approve') {
    // Why: IPC and serve callers can bypass the renderer dialog, so main must
    // prove every instructional byte is still reviewable before enabling it.
    await verifyInstructionalPluginContent(plugin)
  }
  const settings = store.getSettings()
  const disabled = new Set(normalizePluginIdList(settings.disabledPlugins))
  const consents = normalizePluginConsents(settings.pluginConsents)
  const snapshots = normalizePluginConsentSnapshots(settings.pluginConsentSnapshots)
  if (input.decision === 'approve') {
    consents[plugin.grantKey ?? pluginKey] = plugin.consentFingerprint
    snapshots[plugin.grantKey ?? pluginKey] = buildPluginConsentSnapshot(plugin.manifest)
    disabled.delete(pluginKey)
  } else {
    disabled.add(pluginKey)
  }
  store.updateSettings(
    {
      disabledPlugins: [...disabled],
      pluginConsents: consents,
      pluginConsentSnapshots: snapshots
    },
    { notifyListeners: true, originWebContentsId: input.originWebContentsId }
  )
  await pluginService.reconcileActivationState()
}

/** Enables/disables an already-consented plugin. Enabling never bypasses
 *  consent: with missing or stale consent the plugin stays pending and the
 *  caller must run the consent flow instead. */
export async function applyPluginEnablement(input: {
  store: Store
  pluginService: PluginService
  pluginKey: string
  enabled: boolean
  originWebContentsId?: number
}): Promise<void> {
  const { store, pluginService, pluginKey, enabled } = input
  if (!pluginService.findValidPlugin(pluginKey)) {
    throw new Error(`cannot change enablement for unknown plugin ${pluginKey}`)
  }
  const settings = store.getSettings()
  const disabled = new Set(normalizePluginIdList(settings.disabledPlugins))
  if (enabled) {
    disabled.delete(pluginKey)
  } else {
    disabled.add(pluginKey)
  }
  store.updateSettings(
    { disabledPlugins: [...disabled] },
    { notifyListeners: true, originWebContentsId: input.originWebContentsId }
  )
  await pluginService.reconcileActivationState()
}

/** The local projects and folder workspaces an owner can grant to a plugin. */
export function listPluginProjectChoices(store: Store) {
  return [
    ...store.getProjects().map((project) => ({
      key: `project:${project.id}`,
      kind: 'project' as const,
      name: project.displayName
    })),
    ...store.getFolderWorkspaces().map((folder) => ({
      key: `folder:${folder.id}`,
      kind: 'folder' as const,
      name: folder.name
    }))
  ]
}

type ProjectGrantsInput = {
  store: Store
  pluginService: PluginService
  pluginKey: string
  projectKeys: string[]
  autoGrantFuture?: boolean
  originWebContentsId?: number
}

/**
 * Replaces one plugin's project grants on the owner's behalf. Consent carries over only when the
 * owner had approved the plugin as it stood and the grants are the sole thing that changed.
 */
export function applyPluginProjectGrants(input: ProjectGrantsInput): Promise<void> {
  return serializePluginMutation('plugin-project-grants', async () => {
    await input.pluginService.whenReady()
    await replaceProjectGrants(input)
  })
}

export function grantNewProjects(store: Store, pluginService: PluginService): Promise<void> {
  return serializePluginMutation('plugin-project-grants', async () => {
    await pluginService.whenReady()
    const plugins = Object.keys(store.getSettings().pluginFutureProjectExclusions ?? {})
    if (!plugins.length) {
      return
    }
    const choices = listPluginProjectChoices(store).map((choice) => choice.key)
    for (const pluginKey of plugins) {
      if (
        pluginService.options.environmentProjectGrants?.[pluginKey] ||
        !pluginService.findValidPlugin(pluginKey)?.projectScopes
      ) {
        continue
      }
      const settings = store.getSettings()
      const excluded = futureProjectExclusions(settings, pluginKey)
      const held = projectGrants.safeParse(settings.pluginProjectGrants[pluginKey]).data
      if (!excluded || !held) {
        continue
      }
      const known = new Set([...held, ...excluded])
      const added = choices.filter((key) => !known.has(key))
      if (!added.length) {
        continue
      }
      const projectKeys = [...held, ...added]
      if (!projectGrants.safeParse(projectKeys).success) {
        console.warn(
          `[plugins] Cannot extend project grants for ${pluginKey}: invalid project or grant limit exceeded`
        )
        continue
      }
      await replaceProjectGrants({ store, pluginService, pluginKey, projectKeys }, excluded)
    }
  })
}

async function replaceProjectGrants(
  input: ProjectGrantsInput,
  automaticExclusions?: string[]
): Promise<void> {
  const { store, pluginService, pluginKey, originWebContentsId } = input
  if (pluginService.options.environmentProjectGrants?.[pluginKey]) {
    throw new Error(
      `project access for ${pluginKey} is fixed by QUIRKY_PLUGIN_PROJECT_SCOPES on this host`
    )
  }
  const discovered = pluginService.getDiscovered().find((entry) => entry.pluginKey === pluginKey)
  const usesProjects =
    discovered && ('error' in discovered ? discovered.needsProjectGrants : discovered.projectScopes)
  if (!usesProjects) {
    throw new Error(`plugin ${pluginKey} is unknown or does not use project access`)
  }
  const grants = normalizeProjectGrants(store.getSettings().pluginProjectGrants)
  const keys = [...new Set(projectGrants.parse(input.projectKeys))].sort()
  const choices = listPluginProjectChoices(store).map((choice) => choice.key)
  const known = new Set([...choices, ...(grants[pluginKey] ?? [])])
  const unknown = keys.filter((key) => !known.has(key))
  if (unknown.length > 0) {
    throw new Error(`unknown project on this host: ${unknown.join(', ')}`)
  }
  const current = pluginService.findValidPlugin(pluginKey)
  const consentKey = current?.grantKey ?? pluginKey
  const reviewed =
    current &&
    normalizePluginConsents(store.getSettings().pluginConsents)[consentKey] ===
      current.consentFingerprint
      ? current
      : null

  const previous = futureProjectExclusions(store.getSettings(), pluginKey)
  const excluded =
    automaticExclusions ??
    ((input.autoGrantFuture ?? !!previous)
      ? [...new Set([...known, ...(previous ?? [])])].filter((key) => !keys.includes(key))
      : undefined)
  store.updateSettings(projectGrantUpdate(store.getSettings(), pluginKey, keys, excluded), {
    notifyListeners: true,
    originWebContentsId
  })
  await pluginService.refresh()
  await pluginService.whenReady()

  const next = pluginService.findValidPlugin(pluginKey)
  if (
    !reviewed ||
    !next ||
    (next.grantKey ?? pluginKey) !== consentKey ||
    next.grantlessFingerprint !== reviewed.grantlessFingerprint ||
    JSON.stringify(next.projectScopes) !== JSON.stringify(keys)
  ) {
    return
  }
  await verifyInstructionalPluginContent(next)
  const consents = normalizePluginConsents(store.getSettings().pluginConsents)
  if (consents[consentKey] !== reviewed.consentFingerprint) {
    return
  }
  store.updateSettings(
    { pluginConsents: { ...consents, [consentKey]: next.consentFingerprint } },
    { notifyListeners: true, originWebContentsId }
  )
  await pluginService.reconcileActivationState()
}
