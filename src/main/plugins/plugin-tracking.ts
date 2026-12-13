import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { PluginService } from './plugin-service'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { getUserPluginsDir, isInvalidDiscoveredPlugin } from './plugin-discovery'
import { readPluginInstallProvenance } from './plugin-install-provenance'
import { runPluginGit } from './plugin-git-repository'
import { inspectPluginInstallTree, installStagedPluginTree } from './plugin-install-staging'
import { publishPluginInstall } from './plugin-install-publication'
import { serializePluginMutation } from './plugin-install'
import { readPluginCurrentPointer } from './plugin-current-pointer'
import {
  readTracking,
  verifyRelease,
  writeTracking,
  releaseIdentity,
  releasePermissions
} from './plugin-signed-release'

type Choice = { branch: string; publicKey: string }
export async function checkRelease(
  service: PluginService,
  plugin: ValidDiscoveredPlugin,
  choice?: Choice
) {
  const { pluginKey, tracking, contentHash } = plugin
  if (service.workerState(pluginKey).state === 'errored') {
    throw new Error('Worker failed repeatedly. Roll back or pin a verified release.')
  }
  if (
    plugin.isDev ||
    plugin.manifest.pluginApi !== 2 ||
    !contentHash ||
    !plugin.generation ||
    service.activationState(plugin) !== 'approved'
  ) {
    throw new Error('Expected an approved API 2 Git install')
  }
  const target = choice ?? tracking
  if (!target) {
    throw new Error('No tracked branch')
  }
  const { branch, publicKey } = target
  const dir = dirname(plugin.rootDir)
  const previous = await readPluginInstallProvenance(dir, contentHash)
  if (!previous?.resolvedCommit || previous.source.kind !== 'git') {
    throw new Error('Missing Git provenance')
  }
  const url = previous.source.url
  const commit = previous.resolvedCommit
  releaseIdentity.parse({ pluginKey, url, branch, commit, hash: contentHash })
  const stagingDir = await mkdtemp(join(tmpdir(), 'quirky-verify-'))
  const git = (...args: string[]) => runPluginGit(args, stagingDir)
  const assertCurrent = async () => {
    if (
      (await readPluginCurrentPointer(dir)) !== contentHash ||
      service.findValidPlugin(pluginKey)?.generation !== plugin.generation ||
      service.workerState(pluginKey).state === 'errored' ||
      service.activationState(plugin) !== 'approved'
    ) {
      throw new Error('stale_generation')
    }
  }
  try {
    await git('init', '--quiet')
    await git('check-ref-format', '--branch', branch)
    await git('remote', 'add', 'origin', url)
    await git(
      'fetch',
      '--quiet',
      '--no-tags',
      '--depth=256',
      'origin',
      `refs/heads/${branch}:refs/remotes/origin/tracked`,
      'refs/notes/quirky-releases:refs/notes/quirky-releases'
    )
    const head = await git('rev-parse', 'refs/remotes/origin/tracked')
    if (choice && head !== commit) {
      throw new Error('Pin the current branch head before enabling tracking')
    }
    await git('merge-base', '--is-ancestor', commit, head)
    const signature = await git('notes', '--ref=quirky-releases', 'show', head)
    await git('checkout', '--quiet', '--detach', head)
    const hostVersion = service.options.hostVersion
    const checked = await inspectPluginInstallTree({
      rootDir: stagingDir,
      hostVersion,
      expectedPluginKey: pluginKey
    })
    if (!checked.ok) {
      throw new Error(checked.error)
    }
    const release = verifyRelease({
      url,
      branch,
      publicKey,
      signature,
      commit: head,
      pluginKey,
      hash: checked.contentHash,
      paused: false
    })
    if (releasePermissions(checked.manifest) !== releasePermissions(plugin.manifest)) {
      throw new Error('New permissions or migrations require a pinned install')
    }
    const pluginsDir = getUserPluginsDir(service.options.userDataPath)
    await serializePluginMutation(pluginsDir, async () => {
      await assertCurrent()
      if (head !== commit) {
        if (release.hash === contentHash) {
          throw new Error('New commit repeats the previous tree')
        }
        const result = await installStagedPluginTree({
          pluginsDir,
          hostVersion,
          stagingDir,
          source: { kind: 'git', url, ref: branch },
          expectedPluginKey: pluginKey,
          expectedHash: release.hash,
          resolvedCommit: head,
          beforePublish: assertCurrent
        })
        if (!result.ok) {
          throw new Error(result.error)
        }
      }
      await writeTracking(dir, release)
    })
  } catch (error) {
    if (tracking && !choice) {
      await assertCurrent()
      await writeTracking(dir, { ...tracking, paused: true })
    }
    throw error
  } finally {
    await rm(stagingDir, { recursive: true, force: true })
  }
}
// A refused live switch must not turn into an implicit activation after restart.
export async function restoreFailedRelease(
  service: PluginService,
  previous: ValidDiscoveredPlugin
) {
  const { pluginKey, contentHash, tracking } = previous
  const active = service.findValidPlugin(pluginKey)
  if (
    !tracking ||
    !contentHash ||
    !active?.failedRevision ||
    active.generation !== previous.generation
  ) {
    return
  }
  const pluginsDir = getUserPluginsDir(service.options.userDataPath)
  const pluginDir = dirname(previous.rootDir)
  await serializePluginMutation(pluginsDir, async () => {
    if ((await readPluginCurrentPointer(pluginDir)) !== active.failedRevision) {
      throw new Error('stale_generation')
    }
    const entry = await readPluginInstallProvenance(pluginDir, contentHash)
    const inspection = await inspectPluginInstallTree({
      rootDir: previous.rootDir,
      hostVersion: service.options.hostVersion,
      expectedPluginKey: pluginKey
    })
    if (
      !entry ||
      entry.pluginKey !== pluginKey ||
      entry.contentHash !== contentHash ||
      !inspection.ok ||
      inspection.contentHash !== contentHash
    ) {
      throw new Error('Rollback integrity check failed')
    }
    const paused = { ...tracking, paused: true }
    await publishPluginInstall({ pluginsDir, pluginDir, entry, manifest: inspection.manifest })
    await writeTracking(pluginDir, paused)
    active.tracking = paused
  })
  throw new Error(active.reloadError ?? 'Tracked release failed to activate')
}

export async function pauseFailedRelease(
  plugin: Pick<ValidDiscoveredPlugin, 'rootDir' | 'tracking'>
) {
  const { tracking } = plugin
  if (!tracking || tracking.paused) {
    return
  }
  const paused = { ...tracking, paused: true }
  plugin.tracking = paused
  const dir = dirname(plugin.rootDir)
  await serializePluginMutation(dirname(dir), async () => {
    if ((await readPluginCurrentPointer(dir)) !== tracking.hash) {
      return
    }
    const pin = await readPluginInstallProvenance(dir, tracking.hash)
    if (pin && (await readTracking(dir, pin))?.signature === tracking.signature) {
      await writeTracking(dir, paused)
    }
  })
}

export async function stopTracking(plugin: ValidDiscoveredPlugin) {
  if (plugin.isDev || !plugin.tracking) {
    throw new Error('Not tracking')
  }
  const dir = dirname(plugin.rootDir)
  await serializePluginMutation(dirname(dir), async () => {
    if ((await readPluginCurrentPointer(dir)) !== plugin.contentHash) {
      throw new Error('stale_generation')
    }
    await writeTracking(dir, null)
  })
}
export function watchReleases(
  service: PluginService,
  refresh: (pluginKey: string, generation: string) => Promise<unknown>
) {
  let stopped = false
  let timer: ReturnType<typeof setTimeout>
  function schedule() {
    timer = setTimeout(() => void poll(), 270000 + Math.random() * 60000)
    timer.unref()
  }
  async function poll() {
    try {
      for (const plugin of service.getDiscovered()) {
        if (stopped) {
          return
        }
        if (
          !isInvalidDiscoveredPlugin(plugin) &&
          plugin.tracking &&
          !plugin.tracking.paused &&
          service.workerState(plugin.pluginKey).state !== 'errored' &&
          plugin.generation &&
          service.activationState(plugin) === 'approved'
        ) {
          await refresh(plugin.pluginKey, plugin.generation).catch(() => undefined)
        }
      }
    } finally {
      if (!stopped) {
        schedule()
      }
    }
  }
  schedule()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
