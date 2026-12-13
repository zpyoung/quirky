import type { PluginDevelopmentState } from './plugin-development-state'
import type { PluginPanelController } from './plugin-panel-controller'
import { randomUUID } from 'node:crypto'
import {
  isInvalidDiscoveredPlugin,
  type DiscoveredPlugin,
  type ValidDiscoveredPlugin
} from './plugin-discovery'
import type { PluginServiceController } from './plugin-service-controller'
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
    development?: PluginDevelopmentState
    panels?: PluginPanelController
    services?: PluginServiceController
    migrate?: (plugin: ValidDiscoveredPlugin, signal: AbortSignal) => Promise<void>
    commit: () => void
    current: (key: string) => ValidDiscoveredPlugin | null
    approved: (plugin: ValidDiscoveredPlugin) => boolean
  }): Promise<boolean> {
    const { next, signal, current, approved } = input
    const candidates: {
      selection?: Awaited<ReturnType<PluginDevelopmentState['prepareSelection']>>
      candidate?: Prepared
      services?: Awaited<ReturnType<PluginServiceController['prepare']>>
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
          const candidate = plugin.manifest.main
            ? await input.workers.prepare(plugin, signal)
            : undefined
          let services: Awaited<ReturnType<PluginServiceController['prepare']>> | undefined
          try {
            await input.panels?.preflight(plugin, previous, signal)
            await input.migrate?.(plugin, signal)
            if (plugin.manifest.contributes.services?.length) {
              if (!approved(plugin) || !input.services) {
                throw new Error('stale_generation')
              }
              services = await input.services.prepare(
                plugin,
                signal,
                () => current(previous.pluginKey) === previous && approved(previous)
              )
            }
            const selection = await input.development?.prepareSelection(plugin)
            candidates.push({ candidate, services, plugin, previous, index, selection })
          } catch {
            await services?.discard()
            await candidate?.discard()
            next[index] = {
              ...previous,
              failedRevision: plugin.revision,
              reloadError: 'Preparation failed. Check the panel, service health, schema and quota.'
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
      for (const { selection, candidate, services, plugin, previous, index } of candidates) {
        if (
          !approved(plugin) ||
          current(plugin.pluginKey) !== previous ||
          (services && !services.ready()) ||
          (candidate ? !candidate.publish(selection?.publish) : selection && !selection.publish())
        ) {
          reject(index, previous, plugin)
        } else {
          services?.publish()
        }
      }
      input.commit()
      return true
    } finally {
      this.preparing = false
      await Promise.all(
        candidates.flatMap(({ candidate, services, selection }) => [
          candidate?.discard(),
          services?.discard(),
          selection?.discard()
        ])
      )
    }
  }
}
