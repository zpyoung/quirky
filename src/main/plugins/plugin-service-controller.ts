import { join } from 'node:path'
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
import { pluginDataDir, pluginStorageRoot } from './plugin-storage-store'

export type PluginServiceControllerOptions = {
  profileDataDir?: string
  pluginsDataDir: string
  resolveLoginShellEnv: () => Promise<NodeJS.ProcessEnv>
  log: (pluginKey: string, level: 'info' | 'warn' | 'error', line: string) => void
  publishPush: (push: PluginPanelPush) => void
  notifyServicesChanged: (pluginKey: string, services: PluginListServiceEntry[]) => void
  ledger?: PluginServicePidLedger
}

type TrackedPlugin = {
  /** Identity of the declared services; a change replaces the runners. */
  pluginsDataDir: string
  signature: string
  runners: Map<string, PluginServiceRunner>
}

/** Reconciles approved plugins to service runners, like the worker controller does for workers. */
export class PluginServiceController {
  private readonly retiring = new Map<string, Promise<void>>()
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
    const resume = new Map<string, Set<string>>()
    for (const [pluginKey, tracked] of Array.from(this.tracked)) {
      const plugin = next.get(pluginKey)
      if (plugin && this.signature(plugin) === tracked.signature) {
        continue
      }
      if (plugin) {
        resume.set(
          pluginKey,
          new Set(
            [...tracked.runners.values()]
              .filter((runner) => runner.wantsToRun)
              .map((runner) => runner.serviceId)
          )
        )
      }
      await this.stopPlugin(pluginKey)
    }
    for (const [pluginKey, plugin] of next) {
      if (!this.tracked.has(pluginKey)) {
        this.track(plugin, resume.get(pluginKey))
      }
    }
  }

  private signature(plugin: ValidDiscoveredPlugin): string {
    return JSON.stringify([
      plugin.rootDir,
      plugin.runtimeRevision,
      plugin.grantKey,
      plugin.manifest.contributes.services
    ])
  }

  private track(plugin: ValidDiscoveredPlugin, resume?: Set<string>): void {
    const { pluginKey } = plugin
    const tracked = this.build(plugin)
    const { runners } = tracked
    this.tracked.set(pluginKey, tracked)
    for (const runner of runners.values()) {
      void runner.refreshPreview().catch(() => undefined)
      if (runner.contribution.start === 'startup' || resume?.has(runner.serviceId)) {
        void runner.start()
      }
    }
    this.options.notifyServicesChanged(pluginKey, this.snapshot(pluginKey))
  }
  private build(plugin: ValidDiscoveredPlugin): TrackedPlugin {
    const { pluginKey } = plugin
    const pluginsDataDir =
      plugin.manifest.pluginApi === 2
        ? pluginStorageRoot(this.options.profileDataDir ?? this.options.pluginsDataDir, plugin)
        : plugin.grantKey
          ? join(this.options.pluginsDataDir, '.development', plugin.grantKey)
          : this.options.pluginsDataDir
    const dataDir = pluginDataDir(pluginsDataDir, pluginKey)
    mkdirSync(dataDir, { recursive: true })
    const secrets = new PluginSecretsStore(pluginsDataDir, pluginKey)
    const runners = new Map<string, PluginServiceRunner>()
    const current = () => this.tracked.get(pluginKey)?.runners === runners
    for (const service of plugin.manifest.contributes.services ?? []) {
      const runner = new PluginServiceRunner({
        pluginKey,
        rootDir: plugin.rootDir,
        service,
        dataDir,
        resolveLoginShellEnv: this.options.resolveLoginShellEnv,
        readSecret: (name) => {
          const result = secrets.get(name)
          return result.ok ? result.value : null
        },
        listSecretNames: () => {
          const result = secrets.keys()
          return result.ok ? result.value : []
        },
        ledger: this.ledger,
        ledgerId:
          plugin.generation && plugin.manifest.pluginApi === 2
            ? `${service.id}:${plugin.generation}`
            : undefined,
        awaitSweep: () => this.sweep(),
        log: (level, line) => this.options.log(pluginKey, level, line),
        onChange: () =>
          current() && this.options.notifyServicesChanged(pluginKey, this.snapshot(pluginKey)),
        onStatus: (state, detail) =>
          current() &&
          this.options.publishPush({
            pluginKey,
            kind: 'service-status',
            serviceId: service.id,
            state,
            ...(detail ? { detail } : {})
          }),
        onEvent: (event) =>
          current() &&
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
    return { pluginsDataDir, signature: this.signature(plugin), runners }
  }
  async prepare(plugin: ValidDiscoveredPlugin, signal: AbortSignal, restore: () => boolean) {
    const key = plugin.pluginKey
    const old = this.tracked.get(key)
    const next = this.build(plugin)
    const active = [...next.runners.values()].filter(
      (r) => r.contribution.start === 'startup' || old?.runners.get(r.serviceId)?.wantsToRun
    )
    const former = [...(old?.runners.values() ?? [])]
    const parallel =
      active.every((r) => r.contribution.prepareSafe && r.contribution.port === 'auto') &&
      former.every((r) => r.contribution.prepareSafe)
    const interrupted = parallel ? [] : former.filter((r) => r.wantsToRun)
    const stop = async (runners: PluginServiceRunner[]) => Promise.all(runners.map((r) => r.stop()))
    const cancel = () => {
      void stop(active)
    }
    let published = false
    const discard = async () => {
      signal.removeEventListener('abort', cancel)
      if (published) {
        // Routes are already detached. A slow supervisor exit must not stall the new panel.
        const draining = stop(former).then(
          () => {},
          () => this.options.log(key, 'error', 'Service shutdown failed')
        )
        this.retiring.set(key, draining)
        void draining.then(() => {
          if (this.retiring.get(key) === draining) {
            this.retiring.delete(key)
          }
        })
        return
      }
      await stop(active)
      if (this.tracked.get(key) === old && restore()) {
        await Promise.all(interrupted.map((r) => r.start()))
      }
    }
    const ready = () =>
      !signal.aborted &&
      this.tracked.get(key) === old &&
      active.every((r) => r.snapshot().state === 'running')
    try {
      await Promise.all([this.sweep(), this.retiring.get(key)])
      if (signal.aborted) {
        throw new Error('stale_generation')
      }
      signal.addEventListener('abort', cancel, { once: true })
      await stop(interrupted)
      if (signal.aborted) {
        throw new Error('stale_generation')
      }
      const deadline = setTimeout(cancel, 15000)
      try {
        await Promise.all(active.map((r) => r.start()))
      } finally {
        clearTimeout(deadline)
      }
      if (!ready()) {
        throw new Error('service_unavailable')
      }
      return {
        ready,
        discard,
        publish: () => {
          signal.removeEventListener('abort', cancel)
          this.tracked.set(key, next)
          published = true
          for (const runner of next.runners.values()) {
            void runner.refreshPreview().catch(() => undefined)
          }
        }
      }
    } catch (error) {
      await discard()
      throw error
    }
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
    await Promise.all([
      this.retiring.get(pluginKey),
      ...[...tracked.runners.values()].map((runner) => runner.stop())
    ])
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
    const result = new PluginSecretsStore(tracked.pluginsDataDir, pluginKey).set(name, value)
    if (!result.ok) {
      throw new Error(result.error)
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
    if (!/^\/(?!\/)\S*$/.test(path)) {
      throw new PluginHostServiceError('invalid_request', 'path must start with a single "/"')
    }
    const runner = this.tracked.get(pluginKey)?.runners.get(serviceId)
    const endpoint = runner?.endpoint()
    if (!endpoint) {
      throw new PluginHostServiceError('service_unavailable', `service ${serviceId} is not running`)
    }
    const result = await proxyServiceFetch({ endpoint, path, init })
    if (
      runner !== this.tracked.get(pluginKey)?.runners.get(serviceId) ||
      runner?.endpoint() !== endpoint
    ) {
      throw new PluginHostServiceError('service_unavailable', 'service changed during request')
    }
    return result
  }

  async dispose(): Promise<void> {
    await Promise.all([
      ...this.retiring.values(),
      ...[...this.tracked.keys()].map((pluginKey) => this.stopPlugin(pluginKey))
    ])
  }
}
