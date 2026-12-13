import { createHash } from 'node:crypto'
import {
  parsePluginManifest,
  qualifiedPluginKey,
  PLUGIN_MANIFEST_FILENAME
} from '../../shared/plugins/plugin-manifest'
import { PLUGIN_MANIFEST_MAX_BYTES } from './plugin-manifest-file'
import { readContainedPluginArtifactText } from './plugin-artifact-validation'
import { restoreFailedRelease, checkRelease, stopTracking, watchReleases } from './plugin-tracking'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type {
  PluginManageRequest,
  PluginManageResult
} from '../../shared/rpc-contract/plugins-params'
import { PLUGIN_COMMIT_PATTERN } from '../../shared/plugins/plugin-install-lockfile'
import { pluginStorageRoot, pluginDataDir } from './plugin-storage-store'
import {
  isInvalidDiscoveredPlugin,
  getPluginsDataDir,
  getUserPluginsDir,
  type ValidDiscoveredPlugin
} from './plugin-discovery'
import { readPluginReady } from './plugin-dev-build'
import { checkoutPluginGitSource } from './plugin-git-repository'
import { inspectPluginInstallTree } from './plugin-install-staging'
import {
  installPluginFromGit,
  installPluginFromLocalPath,
  rollbackInstalledPlugin
} from './plugin-install'
import { pluginInstallTrustError } from './plugin-install-trust'
import type { PluginService } from './plugin-service'

async function folder(path: string) {
  if (!isAbsolute(path)) {
    throw new Error('Expected an absolute path on the executing host')
  }
  const root = await realpath(path)
  const marker = await readPluginReady(root)
  const rootDir = marker ? join(root, '.quirky', 'builds', marker.hash) : root
  if (marker && (await realpath(rootDir)) !== rootDir) {
    throw new Error('Build directory contains a symbolic link')
  }
  return { root, marker, rootDir }
}

async function preview(
  service: PluginService,
  request: Extract<PluginManageRequest, { action: 'preview' }>
): Promise<PluginManageResult> {
  const { source } = request
  const stage = source.kind === 'git' ? await mkdtemp(join(tmpdir(), 'quirky-preview-')) : null
  try {
    const local = source.kind === 'folder' ? await folder(source.path) : null
    if (local && !local.marker) {
      const raw = await readContainedPluginArtifactText(
        local.root,
        PLUGIN_MANIFEST_FILENAME,
        PLUGIN_MANIFEST_MAX_BYTES
      )
      const template = JSON.parse(raw)
      if (template?.engines?.quirky === '>=__FIRST_V2_HOST__') {
        const parsed = parsePluginManifest({
          ...template,
          engines: { ...template.engines, quirky: `>=${service.options.hostVersion}` }
        })
        if (!parsed.ok || parsed.manifest.pluginApi !== 2) {
          throw new Error('Expected an API 2 project template')
        }
        const pluginKey = qualifiedPluginKey(parsed.manifest)
        const error = pluginInstallTrustError(pluginKey, { kind: 'local-path', path: local.root })
        if (error) {
          throw new Error(error)
        }
        return {
          pluginKey,
          awaitingBuild: true,
          hash: createHash('sha256').update(raw).digest('hex'),
          generation: service.findValidPlugin(pluginKey)?.generation ?? null
        }
      }
    }
    const commit =
      source.kind === 'git'
        ? await checkoutPluginGitSource({
            url: source.url,
            ref: source.ref,
            destination: stage!,
            workingDirectory: tmpdir()
          })
        : undefined
    const inspected = await inspectPluginInstallTree({
      rootDir: local?.rootDir ?? stage!,
      hostVersion: service.options.hostVersion
    })
    if (!inspected.ok) {
      throw new Error(inspected.error)
    }
    const { pluginKey, contentHash: hash } = inspected
    if (inspected.manifest.pluginApi !== 2) {
      throw new Error('Expected an API 2 release')
    }
    const error = pluginInstallTrustError(
      pluginKey,
      source.kind === 'folder' ? { kind: 'local-path', path: source.path } : source
    )
    if (error) {
      throw new Error(error)
    }
    if (local?.marker && (local.marker.hash !== hash || local.marker.pluginKey !== pluginKey)) {
      throw new Error('Invalid build marker')
    }
    return {
      pluginKey,
      hash,
      commit,
      generation: service.findValidPlugin(pluginKey)?.generation ?? null
    }
  } finally {
    if (stage) {
      await rm(stage, { recursive: true, force: true })
    }
  }
}

async function manage(
  service: PluginService,
  request: PluginManageRequest
): Promise<PluginManageResult> {
  const { options } = service
  await service.whenReady()
  if (!options.api2 || !options.isPluginSystemEnabled()) {
    throw new Error('Enable API 2 and the plugin system on this host')
  }
  if (request.action === 'preview') {
    return preview(service, request)
  }
  const { pluginKey, action } = request
  const status = () => {
    const current = service.findValidPlugin(pluginKey)
    return { pluginKey, generation: current?.generation ?? null, revision: current?.revision }
  }
  const current = service.findValidPlugin(pluginKey)
  if (action === 'purge') {
    if (
      !current ||
      current.manifest.pluginApi !== 2 ||
      service.activationState(current) !== 'disabled' ||
      request.expectedGeneration !== null ||
      request.revision !== current.revision ||
      request.fingerprint !== current.consentFingerprint ||
      !request.confirm
    ) {
      throw new Error('stale_generation')
    }
    const directory = pluginStorageRoot(
      getPluginsDataDir(options.profileDirectory ?? options.userDataPath),
      current
    )
    await service.workflows.purge(current)
    if (
      service.activationState(current) !== 'disabled' ||
      service.findValidPlugin(pluginKey) !== current
    ) {
      throw new Error('stale_generation')
    }
    await rm(pluginDataDir(directory, pluginKey), { force: true, recursive: true })
    return { pluginKey, generation: null, revision: current.revision }
  }
  if (status().generation !== request.expectedGeneration) {
    return { ...status(), conflict: true }
  }
  if (action === 'track' || action === 'untrack' || action === 'update') {
    if (!current) {
      throw new Error('Plugin unavailable')
    }
    try {
      await (action === 'untrack'
        ? stopTracking(current)
        : checkRelease(service, current, action === 'track' ? request : undefined))
    } finally {
      await service.refresh()
    }
    if (action === 'update') {
      await restoreFailedRelease(service, current)
    }
    return status()
  }
  if (action === 'proposals' || action === 'decide') {
    if (!current?.generation) {
      throw new Error('No enabled generation')
    }
    const proposals =
      action === 'proposals'
        ? await service.workflows.proposals(pluginKey, current.generation)
        : [await service.workflows.decide(pluginKey, current.generation, request)]
    return { ...status(), proposals }
  }
  const base = {
    pluginsDir: getUserPluginsDir(options.userDataPath),
    hostVersion: options.hostVersion
  }
  if (action === 'link' || action === 'unlink') {
    if (!options.setDevPluginPaths) {
      throw new Error('Development links unavailable')
    }
    const paths = options.getDevPluginPaths()
    const suspended = service
      .getDiscovered()
      .find((p) => p.isDev && p.pluginKey === pluginKey && isInvalidDiscoveredPlugin(p))
    if (action === 'link') {
      if (current?.isDev || suspended) {
        throw new Error('Unlink the existing development folder first')
      }
      if (!isAbsolute(request.path)) {
        throw new Error('Expected an absolute path on the executing host')
      }
      const path = await realpath(request.path)
      if (paths.includes(path)) {
        throw new Error('Unlink the existing development folder first')
      }
      const checked = await preview(service, {
        action: 'preview',
        source: { kind: 'folder', path }
      })
      if (
        checked.hash !== request.hash ||
        checked.pluginKey !== pluginKey ||
        checked.generation !== request.expectedGeneration
      ) {
        return { ...status(), conflict: true }
      }
      await service.development.bind(
        path,
        pluginKey,
        checked.awaitingBuild === true || Boolean(await readPluginReady(path))
      )
      if (status().generation !== request.expectedGeneration) {
        return { ...status(), conflict: true }
      }
      options.setDevPluginPaths([...paths, path])
    } else {
      const path = current?.devPath ?? suspended?.rootDir
      if (!path || !paths.includes(path)) {
        throw new Error('No development link')
      }
      options.setDevPluginPaths(paths.filter((item) => item !== path))
    }
  } else if (action === 'apply') {
    const { source } = request
    const expected = { expectedPluginKey: pluginKey, expectedHash: request.hash }
    if (source.kind === 'git' && !PLUGIN_COMMIT_PATTERN.test(source.ref)) {
      throw new Error('Expected the previewed commit')
    }
    const result =
      source.kind === 'git'
        ? await installPluginFromGit({ ...base, ...expected, ...source })
        : await installPluginFromLocalPath({
            ...base,
            ...expected,
            sourcePath: (await folder(source.path)).rootDir
          })
    if (!result.ok) {
      throw new Error(result.error)
    }
  } else if (action === 'rollback' && !current?.isDev) {
    const result = await rollbackInstalledPlugin({ ...base, pluginKey })
    if (!result.ok) {
      throw new Error(result.error)
    }
  } else if (action !== 'reload') {
    if (!current?.devPath || !current.grantKey) {
      throw new Error('No development link')
    }
    service.development.select(current, action)
  }
  await service.refresh()
  return status()
}

const queues = new WeakMap<PluginService, Promise<void>>()
export function managePlugin(
  service: PluginService,
  request: PluginManageRequest
): Promise<PluginManageResult> {
  const operation = (queues.get(service) ?? Promise.resolve()).then(() => manage(service, request))
  queues.set(
    service,
    operation.then(
      () => undefined,
      () => undefined
    )
  )
  return operation
}

export function scheduleTrackedUpdates(
  service: PluginService,
  approved: ValidDiscoveredPlugin[],
  stop?: () => void
) {
  if (!service.options.api2 || !approved.some((p) => p.tracking && !p.tracking.paused)) {
    stop?.()
    return undefined
  }
  if (stop) {
    return stop
  }
  return watchReleases(service, (pluginKey, expectedGeneration) =>
    managePlugin(service, { pluginKey, expectedGeneration, action: 'update' })
  )
}
