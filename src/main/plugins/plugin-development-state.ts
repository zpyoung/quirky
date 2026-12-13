import { lstat, readFile, readdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { isQualifiedPluginKey } from '../../shared/plugins/plugin-tab-key'
import { writePluginFileAtomically } from './plugin-atomic-file-write'
import { developmentIdentity } from './plugin-dev-build'
import {
  isInvalidDiscoveredPlugin,
  type DiscoveredPlugin,
  type ValidDiscoveredPlugin
} from './plugin-discovery'

const hash = z.string().regex(/^[0-9a-f]{64}$/)
const selection = z.strictObject({
  pluginKey: z.string().refine(isQualifiedPluginKey),
  active: hash,
  previous: hash.optional(),
  paused: z.boolean(),
  marker: z.boolean(),
  generation: z.uuid()
})
type Selection = z.infer<typeof selection>

export class PluginDevelopmentState {
  private readonly requests = new Map<string, 'pause' | 'resume' | 'rollback'>()
  constructor(private readonly profile: string) {}

  markerPaths(plugins: readonly DiscoveredPlugin[]) {
    return plugins.flatMap((plugin) =>
      !isInvalidDiscoveredPlugin(plugin) && plugin.devPath && plugin.marker ? [plugin.devPath] : []
    )
  }

  hasPendingBuild(plugins: readonly DiscoveredPlugin[]) {
    return plugins.some(
      (plugin) => !isInvalidDiscoveredPlugin(plugin) && plugin.followAfterRecovery
    )
  }

  cache(root: string) {
    return join(this.profile, 'plugin-dev', developmentIdentity(root))
  }

  async read(root: string): Promise<Selection | null> {
    const path = join(this.cache(root), 'active.json')
    try {
      const stat = await lstat(path)
      if (!stat.isFile() || stat.size > 2048) {
        throw new Error('Invalid development selection')
      }
      return selection.parse(JSON.parse(await readFile(path, 'utf8')))
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return null
      }
      throw error
    }
  }

  select(plugin: ValidDiscoveredPlugin, action: 'rollback' | 'pause' | 'resume') {
    if (!plugin.devPath || plugin.manifest.pluginApi !== 2 || !plugin.generation) {
      throw new Error('No active API 2 build')
    }
    if (action === 'rollback' && !plugin.previousRevision) {
      throw new Error('No prior development build')
    }
    this.requests.set(plugin.devPath, action)
  }

  target(path: string, saved: Selection | null) {
    const request = this.requests.get(path)
    if (request === 'resume') {
      return undefined
    }
    if (request === 'rollback') {
      return saved?.previous
    }
    return request === 'pause' || saved?.paused ? saved?.active : undefined
  }

  async recordApproved(
    plugins: readonly DiscoveredPlugin[],
    approved: (plugin: ValidDiscoveredPlugin) => boolean
  ) {
    for (const plugin of plugins) {
      if (!isInvalidDiscoveredPlugin(plugin) && approved(plugin)) {
        await this.record(plugin).catch(() => {
          plugin.reloadError = 'Failed to save development selection'
        })
      }
    }
  }

  private async record(plugin: ValidDiscoveredPlugin) {
    const { devPath, generation, revision, pluginKey } = plugin
    if (
      !devPath ||
      !generation ||
      !revision ||
      plugin.manifest.pluginApi !== 2 ||
      plugin.reloadError
    ) {
      return
    }
    const cache = dirname(plugin.rootDir)
    const path = join(cache, 'active.json')
    const state: Selection = {
      pluginKey,
      generation,
      active: revision,
      previous: plugin.previousRevision,
      paused: !!plugin.paused,
      marker: !!plugin.marker
    }
    await writePluginFileAtomically(path, JSON.stringify(state), { mode: 0o600 })
    this.requests.delete(devPath)
    for (const entry of await readdir(cache)) {
      if (entry !== state.active && entry !== state.previous && hash.safeParse(entry).success) {
        await rm(join(cache, entry), { recursive: true, force: true })
      }
    }
  }
}
