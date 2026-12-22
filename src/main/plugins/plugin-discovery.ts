import { serializePluginMutation } from './plugin-mutation-queue'
import { recoverPublication } from './plugin-publication-intent'
import { readTracking, trackingOrigin, type TrackingRecord } from './plugin-signed-release'
import { authorizeSource, installedNamespace } from './plugin-source-identity'
import { createHash } from 'node:crypto'
import { readdir, realpath } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { PluginDevelopmentState } from './plugin-development-state'
import { PLUGIN_CONTENT_HASH_PATTERN } from '../../shared/plugins/plugin-install-lockfile'
import {
  PLUGIN_MANIFEST_FILENAME,
  isQualifiedPluginKey,
  parsePluginManifest,
  qualifiedPluginKey,
  quirkyEngineRangeSchema,
  satisfiesQuirkyEngineRange,
  type PluginManifest
} from '../../shared/plugins/plugin-manifest'
import {
  fingerprintPluginConsent,
  hasInstructionalPluginContributions
} from '../../shared/plugins/plugin-consent-fingerprint'
import { validateDiscoveredPluginArtifacts } from './plugin-artifact-validation'
import { readPluginManifestText } from './plugin-manifest-file'
import { readPluginCurrentPointer } from './plugin-current-pointer'
import { developmentIdentity, readPluginReady, snapshotPluginBuild } from './plugin-dev-build'
import { pluginInstallTrustError } from './plugin-install-trust'
import { readPluginInstallProvenance } from './plugin-install-provenance'
import { hashPluginTree } from './plugin-content-hash'

export { PLUGIN_CURRENT_POINTER_FILENAME } from './plugin-current-pointer'

const INSTALLED_PLUGIN_DISCOVERY_CONCURRENCY = 8

const lenientEngineSchema = z
  .object({ engines: z.object({ quirky: quirkyEngineRangeSchema }) })
  .passthrough()

/**
 * Discovery over the hash-addressed install layout:
 *
 *   <userData>/plugins/<publisher>.<id>/current   ← text file naming the hash
 *   <userData>/plugins/<publisher>.<id>/<hash>/   ← immutable install tree
 *
 * plus dev-mode plugins loaded straight from arbitrary local directories.
 * Installed trees keep lazy verification. Mutable development trees need a
 * fresh revision even when neither the path nor the manifest changed.
 */

export type ValidDiscoveredPlugin = {
  /** Qualified `<publisher>.<id>` key. */
  pluginKey: string
  rootDir: string
  manifest: PluginManifest
  /** Fingerprint of the capabilities and trusted-worker execution tier. */
  consentFingerprint: string
  /** Immutable tree identity included in consent for instructional packs. */
  consentContentHash?: string | null
  /** Content hash the install dir is named by; null for dev plugins. */
  contentHash: string | null
  revision?: string
  runtimeRevision?: string
  panelRevisions?: ReadonlyMap<string, string>
  workflowPanelHashes?: ReadonlyMap<string, string>
  generation?: string
  devPath?: string
  grantKey?: string
  dataNamespace?: string
  tracking?: TrackingRecord
  projectId?: string
  projectScopes?: string[]
  grantlessFingerprint?: string
  failedRevision?: string
  reloadError?: string
  marker?: boolean
  followAfterRecovery?: boolean
  paused?: boolean
  previousRevision?: string
  isDev: boolean
}

export type InvalidDiscoveredPlugin = {
  pluginKey?: string
  rootDir: string
  error: string
  isDev: boolean
  /** Set when only an owner's project grant is missing; nothing from it may run. */
  needsProjectGrants?: { manifest: PluginManifest; contentHash: string | null }
}

export type DiscoveredPlugin = ValidDiscoveredPlugin | InvalidDiscoveredPlugin

export function isInvalidDiscoveredPlugin(
  plugin: DiscoveredPlugin
): plugin is InvalidDiscoveredPlugin {
  return 'error' in plugin
}

export function getUserPluginsDir(userDataPath: string): string {
  return join(userDataPath, 'plugins')
}

export function getPluginsDataDir(userDataPath: string): string {
  return join(userDataPath, 'plugins-data')
}

async function readManifestDir(
  rootDir: string,
  hostVersion: string,
  isDev: boolean,
  installedContentHash?: string
): Promise<DiscoveredPlugin> {
  let rawText: string
  try {
    rawText = await readPluginManifestText(rootDir)
  } catch (error) {
    return {
      rootDir,
      error:
        error instanceof Error && error.message.includes('exceeds')
          ? error.message
          : `missing ${PLUGIN_MANIFEST_FILENAME}`,
      isDev
    }
  }
  let raw: unknown
  try {
    raw = JSON.parse(rawText)
  } catch (error) {
    return {
      rootDir,
      error: `invalid JSON in ${PLUGIN_MANIFEST_FILENAME}: ${error instanceof Error ? error.message : String(error)}`,
      isDev
    }
  }
  // a newer manifest may use contributions this host cannot parse; report the engine gap first
  const engine = lenientEngineSchema.safeParse(raw)
  if (engine.success && !satisfiesQuirkyEngineRange(hostVersion, engine.data.engines.quirky)) {
    return {
      rootDir,
      error: `requires Quirky ${engine.data.engines.quirky} (this is ${hostVersion})`,
      isDev
    }
  }
  const parsed = parsePluginManifest(raw)
  if (!parsed.ok) {
    return { rootDir, error: `invalid manifest: ${parsed.error}`, isDev }
  }
  const manifest = parsed.manifest
  const pluginKey = qualifiedPluginKey(manifest)
  if (!satisfiesQuirkyEngineRange(hostVersion, manifest.engines.quirky)) {
    return {
      pluginKey,
      rootDir,
      error: `requires Quirky ${manifest.engines.quirky} (this is ${hostVersion})`,
      isDev
    }
  }
  const artifacts = await validateDiscoveredPluginArtifacts(rootDir, manifest)
  if (!artifacts.ok) {
    return {
      pluginKey,
      rootDir,
      error: `invalid declared artifact: ${artifacts.error}`,
      isDev
    }
  }
  let consentContentIdentity: string | undefined
  if (installedContentHash && hasInstructionalPluginContributions(manifest)) {
    consentContentIdentity = installedContentHash
  }
  let revision = installedContentHash
  let runtimeRevision: string | undefined
  let workflowPanelHashes: Map<string, string> | undefined
  const panelRevisions = new Map<string, string>()
  if (isDev) {
    const files = new Map<string, string>()
    const treeHash = await hashPluginTree(rootDir, { hashes: files })
    if (!treeHash.ok) {
      return { pluginKey, rootDir, error: treeHash.error, isDev }
    }
    revision = treeHash.hash
    if (hasInstructionalPluginContributions(manifest)) {
      consentContentIdentity = revision
    }
    const panels = new Set<string>()
    for (const panel of manifest.contributes.panels) {
      const path = panel.entry.replaceAll('\\', '/')
      const hash = files.get(path)
      if (hash) {
        panelRevisions.set(panel.id, hash)
      }
      if (path.endsWith('.html') && path !== manifest.main) {
        panels.add(path)
      }
    }
    if (manifest.workflowPanels) {
      workflowPanelHashes = new Map()
      for (const { entry } of manifest.workflowPanels) {
        const hash = files.get(entry)
        if (!hash) {
          return { pluginKey, rootDir, error: `missing workflow panel artifact: ${entry}`, isDev }
        }
        workflowPanelHashes.set(entry, hash)
        if (entry !== manifest.main) {
          panels.add(entry)
        }
      }
    }
    // Undeclared files can be imported dependencies of any process.
    const runtime = createHash('sha256')
    for (const [path, hash] of files) {
      if (!panels.has(path)) {
        runtime.update(JSON.stringify([path, hash]))
      }
    }
    runtimeRevision = runtime.digest('hex')
  }
  return {
    pluginKey,
    rootDir,
    manifest,
    consentFingerprint: fingerprintPluginConsent(manifest, consentContentIdentity),
    consentContentHash: consentContentIdentity ?? null,
    revision,
    runtimeRevision,
    panelRevisions,
    workflowPanelHashes,
    contentHash: null,
    isDev
  }
}

async function readInstalledPlugin(
  pluginDir: string,
  dirName: string,
  hostVersion: string
): Promise<DiscoveredPlugin> {
  let contentHash: string
  try {
    contentHash = await serializePluginMutation(dirname(pluginDir), async () => {
      await recoverPublication(pluginDir)
      return (await readPluginCurrentPointer(pluginDir)) ?? ''
    })
  } catch {
    return {
      pluginKey: dirName,
      rootDir: pluginDir,
      error: 'missing current-version pointer or unverified publication',
      isDev: false
    }
  }
  // The pointer names a sibling directory; refuse anything path-like so a
  // corrupted pointer cannot address content outside the plugin dir.
  if (!PLUGIN_CONTENT_HASH_PATTERN.test(contentHash)) {
    return {
      pluginKey: dirName,
      rootDir: pluginDir,
      error: 'corrupt current-version pointer',
      isDev: false
    }
  }
  const versionDir = join(pluginDir, contentHash)
  const discovered = await readManifestDir(versionDir, hostVersion, false, contentHash)
  if (isInvalidDiscoveredPlugin(discovered)) {
    return { ...discovered, pluginKey: dirName }
  }
  // Why: the directory name is the install key (and the uninstall target); a
  // mismatched manifest identity would let two dirs claim the same plugin.
  if (discovered.pluginKey !== dirName) {
    return {
      pluginKey: dirName,
      rootDir: versionDir,
      error: `manifest identity "${discovered.pluginKey}" does not match install directory "${dirName}"`,
      isDev: false
    }
  }
  return { ...discovered, contentHash }
}

async function readInstalledPlugins(
  pluginsDir: string,
  entries: readonly Dirent[],
  hostVersion: string
): Promise<DiscoveredPlugin[]> {
  const results = Array.from({ length: entries.length }) as DiscoveredPlugin[]
  let nextIndex = 0
  const readers = Array.from(
    { length: Math.min(INSTALLED_PLUGIN_DISCOVERY_CONCURRENCY, entries.length) },
    async () => {
      while (nextIndex < entries.length) {
        const index = nextIndex++
        const entry = entries[index]!
        results[index] = await readInstalledPlugin(
          join(pluginsDir, entry.name),
          entry.name,
          hostVersion
        )
      }
    }
  )
  await Promise.all(readers)
  return results
}

type DiscoveryOptions = {
  pluginsDir: string
  devPluginPaths: readonly string[]
  hostVersion: string
  development?: PluginDevelopmentState
  previous?: readonly DiscoveredPlugin[]
} & Parameters<typeof authorizeSource>[2]

async function readDevelopmentPlugin(
  devPath: string,
  options: DiscoveryOptions
): Promise<DiscoveredPlugin> {
  const previous = options.previous?.find(
    (p): p is ValidDiscoveredPlugin => !isInvalidDiscoveredPlugin(p) && p.devPath === devPath
  )
  const saved = await options.development?.read(devPath).catch(() => undefined)
  const linked = options.development
    ? await options.development.binding(devPath).catch(() => undefined)
    : null
  const expected = linked?.pluginKey ?? previous?.pluginKey ?? saved?.pluginKey
  const invalid = (error: string, pluginKey = expected) => ({
    rootDir: devPath,
    pluginKey,
    isDev: true,
    error
  })
  const physical = await realpath(devPath).catch(() => null)
  if (
    !physical ||
    (previous?.grantKey && previous.grantKey !== `dev.${developmentIdentity(physical)}`)
  ) {
    return invalid('development source missing or moved')
  }
  let failedRevision: string | undefined
  try {
    if (linked === undefined || (linked && physical !== devPath)) {
      return invalid('Development link changed. Unlink and review the source.')
    }
    if (saved === undefined && options.development) {
      return invalid('Invalid saved selection')
    }
    const pinned = options.development?.target(devPath, saved ?? null)
    const marker = await readPluginReady(physical)
    failedRevision = marker?.hash
    if (linked?.marker && !marker && !saved && !previous) {
      return invalid('Waiting for the first build. Run quirky plugin dev in the linked project.')
    }
    if ((linked?.marker || previous?.marker || saved?.marker) && !marker) {
      // Thrown so the running build is kept while the folder is being rebuilt.
      if (previous?.manifest.pluginApi === 2) {
        throw new Error('build marker missing')
      }
      return invalid('build marker missing')
    }
    if (expected && marker && expected !== marker.pluginKey) {
      return invalid('linked plugin identity changed')
    }
    let plugin = marker ? null : await readManifestDir(devPath, options.hostVersion, true)
    // First: an unreadable manifest names no plugin, so it can't show that the identity changed.
    if (plugin && isInvalidDiscoveredPlugin(plugin)) {
      if (previous?.manifest.pluginApi === 2) {
        throw new Error('invalid candidate')
      }
      return { ...plugin, pluginKey: expected ?? plugin.pluginKey }
    }
    if (
      linked &&
      plugin &&
      (plugin.pluginKey !== linked.pluginKey || plugin.manifest.pluginApi !== 2)
    ) {
      return invalid('linked plugin identity changed')
    }
    if (
      previous &&
      plugin &&
      (previous.pluginKey !== plugin.pluginKey ||
        previous.manifest.pluginApi !== plugin.manifest.pluginApi)
    ) {
      return invalid('linked plugin identity changed')
    }
    if (
      saved &&
      plugin &&
      (plugin.pluginKey !== saved.pluginKey || plugin.manifest.pluginApi !== 2)
    ) {
      return invalid('linked plugin identity changed')
    }
    if (!plugin || plugin.manifest.pluginApi === 2) {
      const cache =
        options.development?.cache(devPath) ??
        join(dirname(options.pluginsDir), 'plugin-dev', developmentIdentity(physical))
      // A marker written before a crash may describe a worker that never became ready.
      const recover =
        !previous && saved && !pinned && marker && marker.hash !== saved.active
          ? saved.active
          : undefined
      const retained = pinned ?? recover
      const build = retained
        ? { path: join(cache, retained), hash: retained }
        : await snapshotPluginBuild({ root: physical, cache, marker })
      failedRevision = build.hash
      plugin = await readManifestDir(build.path, options.hostVersion, true)
      if (isInvalidDiscoveredPlugin(plugin)) {
        throw new Error('invalid build')
      }
      if (
        plugin.revision !== build.hash ||
        plugin.manifest.pluginApi !== 2 ||
        (marker && marker.pluginKey !== plugin.pluginKey) ||
        (expected && expected !== plugin.pluginKey)
      ) {
        return invalid('linked build identity mismatch')
      }
      plugin.contentHash = build.hash
      plugin.marker = !!marker
      plugin.paused = !!pinned
      plugin.followAfterRecovery = !!recover
      plugin.previousRevision = saved?.active === build.hash ? saved.previous : saved?.active
    }
    plugin.devPath = devPath
    const trust = pluginInstallTrustError(plugin.pluginKey, { kind: 'local-path', path: physical })
    if (trust) {
      return invalid(trust, plugin.pluginKey)
    }
    return authorizeSource(plugin, physical, options)
  } catch {
    if (previous?.manifest.pluginApi === 2 && previous.generation) {
      const verified = await hashPluginTree(previous.rootDir)
      if (verified.ok && verified.hash === previous.revision) {
        return {
          ...previous,
          failedRevision,
          reloadError: 'Build verification failed. Check the manifest and rebuild.'
        }
      }
    }
    if (saved && options.development) {
      const cached = await readManifestDir(
        join(options.development.cache(devPath), saved.active),
        options.hostVersion,
        true
      )
      if (
        !isInvalidDiscoveredPlugin(cached) &&
        cached.manifest.pluginApi === 2 &&
        cached.revision === saved.active &&
        cached.pluginKey === saved.pluginKey
      ) {
        return authorizeSource(
          {
            ...cached,
            devPath,
            marker: saved.marker,
            paused: saved.paused,
            contentHash: saved.active,
            previousRevision: saved.previous,
            failedRevision,
            reloadError: 'Restored the last verified build.'
          },
          physical,
          options
        )
      }
    }
    return invalid('Invalid development build. Check .quirky/ready.json and quirky-plugin.json.')
  }
}

export async function discoverPlugins(options: DiscoveryOptions): Promise<DiscoveredPlugin[]> {
  const discovered: DiscoveredPlugin[] = []
  let entries: Dirent[] = []
  try {
    entries = await readdir(options.pluginsDir, { withFileTypes: true })
  } catch {
    // A missing plugins dir just means no plugins are installed yet.
  }
  const installedEntries = entries.filter(
    (entry) => entry.isDirectory() && isQualifiedPluginKey(entry.name)
  )
  // Installed manifests are independent immutable trees. Read them in
  // a bounded pool so startup latency stays low without exhausting handles.
  discovered.push(
    ...(await readInstalledPlugins(options.pluginsDir, installedEntries, options.hostVersion))
  )
  for (const [index, plugin] of discovered.entries()) {
    if (isInvalidDiscoveredPlugin(plugin) || plugin.manifest.pluginApi !== 2) {
      continue
    }
    const provenance = await readPluginInstallProvenance(
      dirname(plugin.rootDir),
      plugin.contentHash!
    )
    if (
      !provenance ||
      provenance.pluginKey !== plugin.pluginKey ||
      provenance.contentHash !== plugin.contentHash ||
      pluginInstallTrustError(plugin.pluginKey, provenance.source)
    ) {
      discovered[index] = {
        pluginKey: plugin.pluginKey,
        rootDir: plugin.rootDir,
        isDev: false,
        error: 'invalid install provenance'
      }
      continue
    }
    plugin.dataNamespace = installedNamespace(provenance.source)
    plugin.tracking = await readTracking(dirname(plugin.rootDir), provenance)
    discovered[index] = authorizeSource(
      plugin,
      plugin.tracking
        ? trackingOrigin(plugin.tracking, plugin.manifest)
        : JSON.stringify([provenance.source, plugin.contentHash]),
      options
    )
  }
  for (const devPath of options.devPluginPaths) {
    const plugin = await readDevelopmentPlugin(devPath, options)
    const index = plugin.pluginKey
      ? discovered.findIndex((p) => p.pluginKey === plugin.pluginKey)
      : -1
    if (index >= 0) {
      if (discovered[index]!.isDev) {
        discovered.push({
          rootDir: devPath,
          isDev: true,
          error: `duplicate development link for ${plugin.pluginKey}`
        })
        continue
      }
      discovered.splice(index, 1)
    }
    discovered.push(plugin)
  }
  return discovered
}
