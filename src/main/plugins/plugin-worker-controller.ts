import {
  capabilityKinds,
  type PluginCapabilityKind
} from '../../shared/plugins/plugin-capabilities'
import type { PluginEventName } from '../../shared/plugins/plugin-manifest'
import {
  PLUGIN_COMMAND_EXTENSION_POINT,
  type PluginExtensionRegistry
} from '../../shared/plugins/plugin-extension-registry'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { resolveContainedPluginArtifact } from './plugin-artifact-validation'
import type { PluginContentVerifier } from './plugin-content-integrity'
import {
  PluginWorkerManager,
  type PluginWorkerFactory,
  type PluginWorkerManagerOptions,
  type PluginWorkerSpawnSpec
} from './plugin-worker-manager'
import { PluginProfileSetup } from './plugin-profile-setup'
import { buildPluginWorkerSpawnSpec, pluginWorkerSpawnSpecsEqual } from './plugin-worker-spawn-spec'
import type { PluginWorkerHandle } from './plugin-host-process'
import type { PluginRunState } from './plugin-supervisor'

export type PluginWorkerControllerOptions = {
  entryPath: string
  profileDirectory: string
  maxActive?: number
  idleReapMs?: number
  workerFactory?: PluginWorkerFactory
  registry: PluginExtensionRegistry
  contentVerifier: PluginContentVerifier
  capabilities: (pluginKey: string) => readonly PluginCapabilityKind[] | null
  isCurrentApproved: (plugin: ValidDiscoveredPlugin) => boolean
  invokeCommand: (pluginKey: string, commandId: string, args: unknown) => Promise<unknown>
  executeHostCall: PluginWorkerManagerOptions['executeHostCall']
  log: (pluginKey: string) => (level: 'info' | 'warn' | 'error', line: string) => void
  onStateChanged: (pluginKey: string) => void
  onWorkerGone: (pluginKey: string) => void
}

class PluginActivationChangedError extends Error {}

export class PluginWorkerController {
  private readonly manager: PluginWorkerManager
  private readonly profileSetup: PluginProfileSetup
  private readonly activationErrors = new Map<string, string>()
  private readonly registeredSpecs = new Map<string, PluginWorkerSpawnSpec>()

  constructor(private readonly options: PluginWorkerControllerOptions) {
    this.profileSetup = new PluginProfileSetup(options.profileDirectory, options.log)
    this.manager = new PluginWorkerManager({
      entryPath: options.entryPath,
      maxActive: options.maxActive,
      idleReapMs: options.idleReapMs,
      workerFactory: options.workerFactory,
      executeHostCall: options.executeHostCall,
      log: options.log,
      onWorkerStateChange: options.onStateChanged,
      onWorkerGone: options.onWorkerGone
    })
  }

  state(pluginKey: string): { state: PluginRunState; restarts: number } {
    return {
      state: this.manager.runState(pluginKey),
      restarts: this.manager.restartCount(pluginKey)
    }
  }

  pending(pluginKey: string): number {
    return this.manager.pending(pluginKey)
  }

  activationError(pluginKey: string): string | null {
    return this.activationErrors.get(pluginKey) ?? null
  }

  async prepare(plugin: ValidDiscoveredPlugin, signal: AbortSignal) {
    await this.options.contentVerifier.verify(plugin)
    // a cancelled reload stops waiting but leaves the shared setup run alive
    await Promise.race([
      this.profileSetup.run(plugin),
      new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
    ])
    signal.throwIfAborted()
    const spec = buildPluginWorkerSpawnSpec(plugin, capabilityKinds(plugin.manifest.capabilities))
    const candidate = await this.manager.prepare(spec, signal)
    return {
      discard: candidate.discard,
      publish: (select?: () => boolean) => {
        if (!candidate.publish(select)) {
          return false
        }
        this.activationErrors.delete(plugin.pluginKey)
        this.registerCommands(plugin, spec, spec.prepare!.commands)
        return true
      }
    }
  }

  async ensure(plugin: ValidDiscoveredPlugin): Promise<PluginWorkerHandle> {
    if (!plugin.manifest.main) {
      throw new Error(`plugin ${plugin.pluginKey} has no worker entry`)
    }
    try {
      this.assertCurrentApproved(plugin)
      await this.options.contentVerifier.verify(plugin)
      await resolveContainedPluginArtifact(plugin.rootDir, plugin.manifest.main)
      this.assertCurrentApproved(plugin)
      // every command passes through here, so only a stopped worker counts as an activation
      if (this.manager.runState(plugin.pluginKey) === 'inactive') {
        await this.profileSetup.run(plugin)
        this.assertCurrentApproved(plugin)
      }
      const capabilities = this.options.capabilities(plugin.pluginKey)
      if (!capabilities) {
        throw new PluginActivationChangedError(`plugin ${plugin.pluginKey} is no longer approved`)
      }
      const spec = buildPluginWorkerSpawnSpec(plugin, capabilities)
      const handle = await this.manager.ensureActive(spec, () => this.assertCurrentApproved(plugin))
      if (!this.options.isCurrentApproved(plugin)) {
        if (this.manager.trackedSpecs().get(plugin.pluginKey) === spec) {
          await this.manager.deactivate(plugin.pluginKey)
        }
        throw new PluginActivationChangedError(
          `plugin ${plugin.pluginKey} changed or was disabled during activation`
        )
      }
      const declaredCommands = new Set(
        plugin.manifest.contributes.commands
          .filter((command) => !command.action && !command.openPanel)
          .map((command) => command.id)
      )
      for (const route of plugin.manifest.contributes.chatWorkflows ?? []) {
        declaredCommands.add(route.handler)
      }
      for (const route of plugin.manifest.contributes.provides ?? []) {
        declaredCommands.add(route.handler)
      }
      for (const resource of plugin.manifest.contributes.liveResources ?? []) {
        declaredCommands.add(resource.handler)
      }
      const undeclaredCommand = handle.commands.find((command) => !declaredCommands.has(command))
      if (undeclaredCommand) {
        await this.manager.deactivate(plugin.pluginKey)
        throw new Error(
          `plugin ${plugin.pluginKey} registered undeclared command ${undeclaredCommand}`
        )
      }
      const recovered = this.activationErrors.delete(plugin.pluginKey)
      this.registerCommands(plugin, spec, handle.commands)
      if (recovered) {
        this.options.onStateChanged(plugin.pluginKey)
      }
      return handle
    } catch (error) {
      if (error instanceof PluginActivationChangedError) {
        throw error
      }
      this.activationErrors.set(
        plugin.pluginKey,
        error instanceof Error ? error.message : String(error)
      )
      this.options.onStateChanged(plugin.pluginKey)
      throw error
    }
  }

  private assertCurrentApproved(plugin: ValidDiscoveredPlugin): void {
    if (!this.options.isCurrentApproved(plugin)) {
      throw new PluginActivationChangedError(
        `plugin ${plugin.pluginKey} changed or is no longer approved`
      )
    }
  }

  async reconcile(nextSpecs: ReadonlyMap<string, PluginWorkerSpawnSpec>): Promise<void> {
    const current = new Map([...this.registeredSpecs, ...this.manager.trackedSpecs()])
    for (const [pluginKey, spec] of current) {
      const next = nextSpecs.get(pluginKey)
      if (next && pluginWorkerSpawnSpecsEqual(spec, next)) {
        continue
      }
      this.options.registry.clearPlugin(pluginKey)
      this.registeredSpecs.delete(pluginKey)
      this.activationErrors.delete(pluginKey)
      await this.manager.deactivate(pluginKey)
    }
  }

  async deactivate(pluginKey: string): Promise<void> {
    this.options.registry.clearPlugin(pluginKey)
    this.registeredSpecs.delete(pluginKey)
    this.activationErrors.delete(pluginKey)
    await this.manager.deactivate(pluginKey)
  }

  reapIdle(): void {
    this.manager.reapIdle()
  }

  deliverEventIfRunning(pluginKey: string, event: PluginEventName, payload: unknown): void {
    this.manager.deliverEventIfRunning(pluginKey, event, payload)
  }

  async dispose(): Promise<void> {
    await Promise.all([this.profileSetup.dispose(), this.manager.disposeAll()])
  }

  private registerCommands(
    plugin: ValidDiscoveredPlugin,
    spec: PluginWorkerSpawnSpec,
    commands: readonly string[]
  ): void {
    this.options.registry.clearPlugin(plugin.pluginKey)
    for (const commandId of commands) {
      if (
        spec.prepare?.workflows?.includes(commandId) ||
        plugin.manifest.contributes.commands.some((c) => c.id === commandId && c.internal) ||
        plugin.manifest.contributes.tools === commandId ||
        plugin.manifest.contributes.provides?.some((p) => p.handler === commandId) ||
        plugin.manifest.contributes.liveResources?.some((r) => r.handler === commandId) ||
        plugin.manifest.contributes.jobs?.some((j) => j.command === commandId)
      ) {
        continue
      }
      this.options.registry.register(
        PLUGIN_COMMAND_EXTENSION_POINT,
        plugin.pluginKey,
        {
          commandId,
          invoke: (args) => this.options.invokeCommand(plugin.pluginKey, commandId, args)
        },
        commandId
      )
    }
    this.registeredSpecs.set(plugin.pluginKey, spec)
  }
}
