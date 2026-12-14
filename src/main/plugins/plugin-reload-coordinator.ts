import type { PluginLogBuffer } from './plugin-log-buffer'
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
    logs: PluginLogBuffer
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
      report: (errorCode?: string) => void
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
        const started = performance.now()
        const phases: Record<string, number> = {}
        const report = (errorCode?: string) => {
          input.logs.append(
            plugin.pluginKey,
            errorCode ? 'warn' : 'info',
            JSON.stringify({
              action: 'reload',
              outcome: errorCode ? 'rejected' : 'published',
              errorCode,
              origin: plugin.isDev ? 'linked' : plugin.tracking ? 'tracked' : 'installed',
              active: previous.revision?.slice(0, 12),
              candidate: plugin.revision?.slice(0, 12),
              generation: plugin.generation,
              pending: input.workers.pending(plugin.pluginKey),
              phases,
              elapsed: Math.round(performance.now() - started)
            })
          )
        }
        let failed: string | undefined
        const phase = async <T>(name: string, run: () => Promise<T> | undefined) => {
          const start = performance.now()
          try {
            if (signal.aborted || !approved(plugin)) {
              throw new Error('stale_generation')
            }
            return await run()
          } catch (error) {
            failed ??= name
            throw error
          } finally {
            phases[name] = Math.round(performance.now() - start)
          }
        }
        let candidate: Prepared | undefined
        let services: Awaited<ReturnType<PluginServiceController['prepare']>> | undefined
        const prepareServices = async () => {
          if (!input.services) {
            throw new Error('service_unavailable')
          }
          services = await input.services.prepare(
            plugin,
            signal,
            () => current(previous.pluginKey) === previous && approved(previous)
          )
        }
        const declared = plugin.manifest.contributes.services
        const parallel =
          declared?.length &&
          !plugin.manifest.requires?.records &&
          declared.every((s) => s.prepareSafe && s.port === 'auto') &&
          (previous.manifest.contributes.services ?? []).every((s) => s.prepareSafe)
        try {
          const results = await Promise.allSettled([
            phase('worker', async () => {
              if (plugin.manifest.main) {
                candidate = await input.workers.prepare(plugin, signal)
              }
            }),
            phase('panel', () => input.panels?.preflight(plugin, previous, signal)),
            parallel && phase('service', prepareServices)
          ])
          if (results.some((result) => result.status === 'rejected')) {
            throw new Error('prepare_failed')
          }
          await phase('schema', () => input.migrate?.(plugin, signal))
          if (declared?.length && !parallel) {
            await phase('service', prepareServices)
          }
          const selection = await phase('selection', () =>
            input.development?.prepareSelection(plugin)
          )
          candidates.push({ candidate, services, plugin, previous, index, selection, report })
        } catch {
          report(signal.aborted ? 'stale_generation' : failed)
          await Promise.all([services?.discard(), candidate?.discard()])
          if (failed === 'worker') {
            reject(index, previous, plugin)
          } else {
            next[index] = {
              ...previous,
              failedRevision: plugin.revision,
              reloadError: 'Preparation failed. Check the panel, service health, schema and quota.'
            }
          }
        }
      }
      if (signal.aborted) {
        for (const item of candidates) {
          item.report('stale_generation')
        }
        return false
      }
      this.preparing = false
      for (const {
        selection,
        candidate,
        services,
        plugin,
        previous,
        index,
        report
      } of candidates) {
        if (
          !approved(plugin) ||
          current(plugin.pluginKey) !== previous ||
          (services && !services.ready()) ||
          (candidate ? !candidate.publish(selection?.publish) : selection && !selection.publish())
        ) {
          reject(index, previous, plugin)
          report('publication_failed')
        } else {
          services?.publish()
          report()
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
