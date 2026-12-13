import { randomUUID } from 'node:crypto'
import {
  isInvalidDiscoveredPlugin,
  type DiscoveredPlugin,
  type ValidDiscoveredPlugin
} from './plugin-discovery'
import type { PluginWorkerController } from './plugin-worker-controller'

type Prepared = Awaited<ReturnType<PluginWorkerController['prepare']>>

export class PluginReloadCoordinator {
  private controller?: AbortController
  private preparing = false

  get servingPrevious(): boolean {
    return this.preparing && this.controller?.signal.aborted === false
  }

  begin(): AbortSignal {
    this.cancel()
    this.controller = new AbortController()
    return this.controller.signal
  }

  cancel(): void {
    this.controller?.abort()
  }

  async prepare(input: {
    next: DiscoveredPlugin[]
    signal: AbortSignal
    workers: PluginWorkerController
    migrate?: (plugin: ValidDiscoveredPlugin, signal: AbortSignal) => Promise<void>
    commit: () => void
    current: (key: string) => ValidDiscoveredPlugin | null
    approved: (plugin: ValidDiscoveredPlugin) => boolean
  }): Promise<boolean> {
    const { next, signal, current, approved } = input
    const candidates: {
      candidate: Prepared
      plugin: ValidDiscoveredPlugin
      previous: ValidDiscoveredPlugin
      index: number
    }[] = []
    const reject = (
      index: number,
      previous: ValidDiscoveredPlugin,
      plugin: ValidDiscoveredPlugin
    ) => {
      next[index] = {
        ...previous,
        failedRevision: plugin.revision,
        reloadError: 'Worker preparation failed. Check the command handlers and rebuild.'
      }
    }
    this.preparing = true
    try {
      for (const [index, plugin] of next.entries()) {
        if (signal.aborted) {
          return false
        }
        if (
          isInvalidDiscoveredPlugin(plugin) ||
          plugin.manifest.pluginApi !== 2 ||
          !plugin.manifest.main ||
          !approved(plugin)
        ) {
          continue
        }
        const previous = current(plugin.pluginKey)
        if (
          !previous?.generation ||
          previous.manifest.pluginApi !== 2 ||
          previous.revision === plugin.revision ||
          previous.grantKey !== plugin.grantKey ||
          !approved(previous)
        ) {
          continue
        }
        const fallback = { min: 1, max: 1, write: 1 }
        const from = previous.manifest.dataSchema ?? fallback
        const to = plugin.manifest.dataSchema ?? fallback
        if (
          from.min > to.write ||
          from.max < to.write ||
          to.min > from.write ||
          to.max < from.write
        ) {
          next[index] = {
            ...previous,
            failedRevision: plugin.revision,
            reloadError: 'Incompatible data schema. Back up and migrate offline.'
          }
          continue
        }
        if (candidates.length >= 2) {
          next[index] = {
            ...previous,
            failedRevision: plugin.revision,
            reloadError: 'Worker slots busy. Reload to retry.'
          }
          continue
        }
        plugin.generation = randomUUID()
        try {
          const candidate = await input.workers.prepare(plugin, signal)
          try {
            await input.migrate?.(plugin, signal)
            candidates.push({ candidate, plugin, previous, index })
          } catch {
            await candidate.discard()
            next[index] = {
              ...previous,
              failedRevision: plugin.revision,
              reloadError: 'Schema change refused. Check compatibility and quota.'
            }
          }
        } catch {
          reject(index, previous, plugin)
        }
      }
      if (signal.aborted) {
        return false
      }
      this.preparing = false
      for (const { candidate, plugin, previous, index } of candidates) {
        if (!approved(plugin) || current(plugin.pluginKey) !== previous || !candidate.publish()) {
          reject(index, previous, plugin)
        }
      }
      input.commit()
      return true
    } finally {
      this.preparing = false
      await Promise.all(candidates.map(({ candidate }) => candidate.discard()))
    }
  }
}
