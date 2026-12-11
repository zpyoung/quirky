import { mkdirSync } from 'node:fs'
import type { PluginPanelPush } from '../../shared/plugins/plugin-panel-push'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { PluginHostServiceError, type PluginServiceFetchInit } from './plugin-host-method-bindings'
import type { PluginListServiceEntry } from './plugin-list-projection'
import { PluginSecretsStore } from './plugin-secrets-store'
import { PluginServicePidLedger } from './plugin-service-pid-ledger'
import { proxyServiceFetch, type ServiceFetchResult } from './plugin-service-proxy'
import { PluginServiceRunner } from './plugin-service-runner'
import { matchServiceEnvNames } from '../../shared/plugins/plugin-service-manifest'
import { pluginDataDir } from './plugin-storage-store'

export type PluginServiceControllerOptions = {
  pluginsDataDir: string
  resolveLoginShellEnv: () => Promise<NodeJS.ProcessEnv>
  log: (pluginKey: string, level: 'info' | 'warn' | 'error', line: string) => void
  publishPush: (push: PluginPanelPush) => void
  notifyServicesChanged: (pluginKey: string, services: PluginListServiceEntry[]) => void
  ledger?: PluginServicePidLedger
}

type TrackedPlugin = {
  /** Identity of the declared services; a change replaces the runners. */
  signature: string
  runners: Map<string, PluginServiceRunner>
}

/** Reconciles approved plugins to service runners, like the worker controller does for workers. */
export class PluginServiceController {
  private readonly tracked = new Map<string, TrackedPlugin>()
  private readonly ledger: PluginServicePidLedger
  private sweepPromise: Promise<void> | null = null

  constructor(private readonly options: PluginServiceControllerOptions) {
    this.ledger =
      options.ledger ??
      new PluginServicePidLedger(options.pluginsDataDir, {
        log: (message) => console.warn(message)
      })
  }

  /** Reaps services left by a previous run; memoized, and every start waits for it. */
  sweep(): Promise<void> {
    this.sweepPromise ??= this.ledger.sweep().catch((error) => {
      console.warn(`[plugins] service pid sweep failed: ${String(error)}`)
    })
    return this.sweepPromise
  }

  /** Makes the running set match the approved plugins that declare services. */
  async reconcile(approved: readonly ValidDiscoveredPlugin[]): Promise<void> {
    await this.sweep()
    const next = new Map<string, ValidDiscoveredPlugin>()
    for (const plugin of approved) {
      if ((plugin.manifest.contributes.services ?? []).length > 0) {
        next.set(plugin.pluginKey, plugin)
      }
    }
    for (const [pluginKey, tracked] of Array.from(this.tracked)) {
      const plugin = next.get(pluginKey)
      if (plugin && this.signature(plugin) === tracked.signature) {
        continue
      }
      await this.stopPlugin(pluginKey)
    }
    for (const [pluginKey, plugin] of next) {
      if (!this.tracked.has(pluginKey)) {
        this.track(plugin)
      }
    }
  }

  private signature(plugin: ValidDiscoveredPlugin): string {
    return JSON.stringify([plugin.rootDir, plugin.manifest.contributes.services])
  }

  private track(plugin: ValidDiscoveredPlugin): void {
    const { pluginKey } = plugin
    const dataDir = pluginDataDir(this.options.pluginsDataDir, pluginKey)
    mkdirSync(dataDir, { recursive: true })
    const secrets = new PluginSecretsStore(this.options.pluginsDataDir, pluginKey)
    const runners = new Map<string, PluginServiceRunner>()
    for (const service of plugin.manifest.contributes.services ?? []) {
      const runner = new PluginServiceRunner({
        pluginKey,
        rootDir: plugin.rootDir,
        service,
        dataDir,
        resolveLoginShellEnv: this.options.resolveLoginShellEnv,
        readSecret: async (name) => {
          const result = await secrets.get(name)
          return result.ok ? result.value : null
        },
        listSecretNames: () => {
          const result = secrets.keys()
          return result.ok ? result.value : []
        },
        ledger: this.ledger,
        awaitSweep: () => this.sweep(),
        log: (level, line) => this.options.log(pluginKey, level, line),
        onChange: () => this.options.notifyServicesChanged(pluginKey, this.snapshot(pluginKey)),
        onStatus: (state, detail) =>
          this.options.publishPush({
            pluginKey,
            kind: 'service-status',
            serviceId: service.id,
            state,
            ...(detail ? { detail } : {})
          }),
        onEvent: (event) =>
          this.options.publishPush({
            pluginKey,
            kind: 'service-event',
            serviceId: service.id,
            event: event.event,
            data: event.data,
            ...(event.id !== undefined ? { id: event.id } : {})
          })
      })
      runners.set(service.id, runner)
    }
    this.tracked.set(pluginKey, { signature: this.signature(plugin), runners })
    for (const runner of runners.values()) {
      void runner.refreshPreview().catch(() => undefined)
      if (runner.contribution.start === 'startup') {
        void runner.start()
      }
    }
    this.options.notifyServicesChanged(pluginKey, this.snapshot(pluginKey))
  }

  /** Starts the plugin's `panelOpen` services; safe to call on every panel open. */
  onPanelOpened(pluginKey: string): void {
    for (const runner of this.tracked.get(pluginKey)?.runners.values() ?? []) {
      if (runner.contribution.start === 'panelOpen') {
        void runner.start()
      }
    }
  }

  async stopPlugin(pluginKey: string): Promise<void> {
    const tracked = this.tracked.get(pluginKey)
    if (!tracked) {
      return
    }
    this.tracked.delete(pluginKey)
    await Promise.all([...tracked.runners.values()].map((runner) => runner.stop()))
    this.options.notifyServicesChanged(pluginKey, [])
  }

  snapshot(pluginKey: string): PluginListServiceEntry[] {
    return [...(this.tracked.get(pluginKey)?.runners.values() ?? [])].map((runner) =>
      runner.snapshot()
    )
  }

  async restart(pluginKey: string, serviceId: string): Promise<void> {
    const runner = this.tracked.get(pluginKey)?.runners.get(serviceId)
    if (!runner) {
      throw new PluginHostServiceError('service_unavailable', `unknown service: ${serviceId}`)
    }
    await runner.restart()
  }

  /** Stores a secret named by one of the plugin's service env patterns, then restarts its services. */
  async setSecretAndRestart(pluginKey: string, name: string, value: string): Promise<void> {
    const tracked = this.tracked.get(pluginKey)
    const patterns = [...(tracked?.runners.values() ?? [])].flatMap(
      (runner) => runner.contribution.env
    )
    if (!tracked || matchServiceEnvNames(patterns, { [name]: value }).length === 0) {
      throw new PluginHostServiceError(
        'invalid_request',
        `${name} is not a declared service env name`
      )
    }
    const result = await new PluginSecretsStore(this.options.pluginsDataDir, pluginKey).set(
      name,
      value
    )
    if (!result.ok) {
      throw new Error(result.error)
    }
    if (this.tracked.get(pluginKey) !== tracked) {
      return
    }
    await Promise.all(
      [...tracked.runners.values()].map((runner) =>
        runner.snapshot().state === 'stopped' ? runner.refreshPreview() : runner.restart()
      )
    )
  }

  async fetch(
    pluginKey: string,
    serviceId: string,
    path: string,
    init: PluginServiceFetchInit | undefined
  ): Promise<ServiceFetchResult> {
    const endpoint = this.tracked.get(pluginKey)?.runners.get(serviceId)?.endpoint()
    if (!endpoint) {
      throw new PluginHostServiceError('service_unavailable', `service ${serviceId} is not running`)
    }
    return proxyServiceFetch({ endpoint, path, init })
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.tracked.keys()].map((pluginKey) => this.stopPlugin(pluginKey)))
  }
}
