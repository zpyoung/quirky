import { toolSourceResolver, type VerifyToolAgent } from './plugin-session-tool-scope'
import type { PluginCaller } from '../../shared/plugins/plugin-host-protocol'
import { PluginChatRegistry } from './plugin-chat-registry'
import { createPluginApprovals } from './plugin-approvals'
import { disposePluginAgents } from './plugin-agent-disposal'
import { pauseFailedRelease } from './plugin-tracking'
import { scheduleTrackedUpdates } from './plugin-management'
import { pluginStorageRoot } from './plugin-storage-store'
import type { PluginEventName } from '../../shared/plugins/plugin-manifest'
import { capabilityKinds } from '../../shared/plugins/plugin-capabilities'
import type { PluginConsentLists } from '../../shared/plugins/plugin-consent-state'
import type { PluginPanelActionOutcome } from '../../shared/plugins/plugin-panel-bridge'
import { createPluginExtensionRegistry } from '../../shared/plugins/plugin-extension-registry'
import {
  discoverPlugins,
  isInvalidDiscoveredPlugin,
  getPluginsDataDir,
  getUserPluginsDir,
  type DiscoveredPlugin,
  type ValidDiscoveredPlugin
} from './plugin-discovery'
import { PluginEventBus } from './plugin-event-bus'
import { PluginAuditLog } from './plugin-audit-log'
import { allowsPluginV2Call, executePluginHostCallRequest } from './plugin-host-call-adapter'
import { PluginContentVerifier } from './plugin-content-integrity'
import { bindPluginHostServices, type PluginRuntimeDelegate } from './plugin-host-service-bindings'
import { PluginHostServiceError, type PluginHostServices } from './plugin-host-method-bindings'
import { PluginPanelPushHub } from './plugin-panel-push-hub'
import { PluginPanelController } from './plugin-panel-controller'
import { PluginWorkerController } from './plugin-worker-controller'
import { PluginServiceController } from './plugin-service-controller'
import type { PluginListServiceEntry } from './plugin-list-projection'
import { resolveLoginShellEnvironment } from '../startup/login-shell-environment'
import { PluginServiceHousekeeping } from './plugin-service-housekeeping'
import { collectApprovedWorkerSpecs } from './plugin-worker-reconciliation'
import type { PluginRunState } from './plugin-supervisor'
import {
  pluginActivationState,
  isPluginApproved,
  snapshotPluginConsentLists
} from './plugin-activation-policy'
import { PluginContentPackRegistry } from './plugin-content-pack-registry'
import type { PluginServiceOptions, PluginHostCallOrigin } from './plugin-service-options'
import type { PluginChangeEvent } from '../../shared/plugins/plugin-change-event'
import { waitForPluginRefreshSettlement } from './plugin-refresh-settlement'
import { invokePluginCommand } from './plugin-command-invocation'
import { createProviderReader } from './plugin-provider-read'
import { deliverPluginEvent } from './plugin-event-delivery'
import { PluginDevelopmentState } from './plugin-development-state'
import { PluginReloadCoordinator } from './plugin-reload-coordinator'
import { bindWorkflows, type PluginWorkflows } from './plugin-workflows-binding'
import { PluginGenerations } from './plugin-generation'
import { PluginInstallationState } from './plugin-installation-state'

export type { PluginRuntimeDelegate } from './plugin-host-service-bindings'
export type { PluginLogLine } from './plugin-log-buffer'
export type { PluginServiceOptions } from './plugin-service-options'

export class PluginService {
  private readonly contentVerifier = new PluginContentVerifier()
  readonly chat = new PluginChatRegistry(
    () => this.approvedPlugins(),
    (plugin) => this.workerController.ensure(plugin),
    this.contentVerifier,
    () => this.whenReady('invocation').then(() => this.options.projectCatalog?.())
  )
  readonly workflows: PluginWorkflows
  readonly options: PluginServiceOptions
  readonly development: PluginDevelopmentState
  private readonly reloads = new PluginReloadCoordinator()
  private readonly generations = new PluginGenerations()
  private readonly registry = createPluginExtensionRegistry()
  private readonly eventBus = new PluginEventBus()
  private readonly audit: PluginAuditLog
  private readonly workerController: PluginWorkerController
  private readonly serviceController: PluginServiceController
  readonly contentPacks: PluginContentPackRegistry
  readonly panels: PluginPanelController
  readonly panelPush = new PluginPanelPushHub()
  private readonly changeListeners = new Set<(event: PluginChangeEvent) => void>()
  /** Which plugin agents and chat views a person allowed, for the hosts' callers and the roster. */
  readonly approvals = createPluginApprovals(this)
  /** The route for native reads: what a provider answers the host itself. */
  readonly readProvider = createProviderReader(
    () => this.whenReady('invocation'),
    (key) => this.approvedPlugin(key),
    (plugin) => this.workerController.ensure(plugin),
    async () => this.options.projectCatalog?.()
  )
  private readonly housekeeping = new PluginServiceHousekeeping()
  private runtimeDelegate: PluginRuntimeDelegate | null = null
  private initPromise: Promise<void> | null = null
  private refreshChain: Promise<void> = Promise.resolve()
  private contentPacksReady = false
  private disposed = false
  private stopTracking?: () => void
  private readonly installed = new PluginInstallationState({
    pluginsDir: () => getUserPluginsDir(this.options.userDataPath),
    deactivate: async (pluginKey) => {
      await this.serviceController.stopPlugin(pluginKey)
      await this.workerController.deactivate(pluginKey)
    },
    notifyChanged: () => this.notifyChanged(false)
  })

  constructor(options: PluginServiceOptions) {
    this.options = options
    this.workflows = bindWorkflows(
      options,
      (key, id, args, caller) => this.invokeCommand(key, id, args, caller),
      (key) => this.findValidPlugin(key),
      (plugin) => this.canStartPluginWork(plugin),
      (plugin) => this.workerController.ensure(plugin)
    )
    this.development = new PluginDevelopmentState(options.userDataPath)
    this.contentPacks = new PluginContentPackRegistry(this.contentVerifier)
    this.audit = new PluginAuditLog(getPluginsDataDir(options.userDataPath))
    this.serviceController = new PluginServiceController({
      pluginsDataDir: getPluginsDataDir(options.userDataPath),
      profileDataDir: getPluginsDataDir(options.profileDirectory ?? options.userDataPath),
      resolveLoginShellEnv:
        options.resolveLoginShellEnv ??
        (() => resolveLoginShellEnvironment({ keepCaptured: true })),
      log: (pluginKey, level, line) => this.installed.logs.append(pluginKey, level, line),
      publishPush: (push) => void this.panelPush.publish(push),
      notifyServicesChanged: (pluginKey, services) =>
        this.options.notifyServicesChanged?.(pluginKey, services)
    })
    this.panels = new PluginPanelController({
      resolveApprovedPlugin: (key) => this.approvedPlugin(key),
      contentVerifier: this.contentVerifier,
      executeHostCall: (pluginKey, method, params, caller) =>
        this.executeHostCall(pluginKey, method, params, { viaPanel: true, caller }),
      log: (pluginKey) => this.installed.captureLog(pluginKey, 'error'),
      onPanelOpened: (pluginKey) => this.serviceController.onPanelOpened(pluginKey)
    })
    this.workerController = new PluginWorkerController({
      entryPath: options.hostEntryPath ?? '',
      profileDirectory: options.profileDirectory ?? options.userDataPath,
      maxActive: options.maxActiveWorkers,
      idleReapMs: options.idleReapMs,
      workerFactory: options.workerFactory,
      registry: this.registry,
      contentVerifier: this.contentVerifier,
      capabilities: (pluginKey) => this.getGrantedCapabilities(pluginKey),
      isCurrentApproved: (plugin) => {
        const current = this.findValidPlugin(plugin.pluginKey)
        return (
          !!current &&
          (current === plugin ||
            (!!plugin.generation && current.generation === plugin.generation)) &&
          this.canStartPluginWork(current)
        )
      },
      invokeCommand: (pluginKey, commandId, args) => this.invokeCommand(pluginKey, commandId, args),
      executeHostCall: (pluginKey, method, params, scope) =>
        this.executeHostCall(pluginKey, method, params, { viaPanel: false, scope }),
      log: (pluginKey) => this.installed.logs.capture(pluginKey),
      onStateChanged: (key) => {
        const plugin = this.findValidPlugin(key)
        if (plugin?.tracking && this.workerState(key).state === 'errored') {
          void pauseFailedRelease(plugin).catch(() =>
            this.installed.logs.append(key, 'error', 'Could not persist tracking pause')
          )
          this.trackUpdates(this.approvedPlugins())
        }
        this.notifyChanged(false)
      },
      onWorkerGone: (pluginKey) => this.eventBus.clear(pluginKey)
    })
  }

  setRuntimeDelegate(delegate: PluginRuntimeDelegate | null): void {
    this.runtimeDelegate = delegate
  }

  onChanged(listener: (event: PluginChangeEvent) => void): () => void {
    this.changeListeners.add(listener)
    return () => this.changeListeners.delete(listener)
  }

  private approvedPlugin(key: string) {
    const plugin = this.findValidPlugin(key)
    return plugin && this.canStartPluginWork(plugin) ? plugin : null
  }

  private approvedPlugins() {
    return this.installed.discovered.filter(
      (plugin): plugin is ValidDiscoveredPlugin =>
        !isInvalidDiscoveredPlugin(plugin) && this.canStartPluginWork(plugin)
    )
  }
  private trackUpdates(approved: ValidDiscoveredPlugin[]): void {
    this.stopTracking = scheduleTrackedUpdates(this, approved, this.stopTracking)
  }

  private publishRevisions(): void {
    const approved = this.approvedPlugins()
    const events = this.generations.reconcile(approved)
    this.panels.reconcile()
    this.workflows.reconcile(approved)
    this.trackUpdates(approved)
    for (const event of events.length ? events : [undefined]) {
      this.notifyChanged(true, event)
    }
  }

  private notifyChanged(contentPacksChanged: boolean, change?: PluginChangeEvent): void {
    for (const listener of this.changeListeners) {
      listener(change ?? { contentPacksChanged })
    }
  }

  async initialize(): Promise<void> {
    this.initPromise ??= this.serviceController.sweep().then(async () => {
      if (this.disposed) {
        return
      }
      await this.refresh()
      if (this.development.hasPendingBuild(this.installed.discovered)) {
        await this.refresh()
      }
    })
    return this.initPromise
  }

  async whenReady(mode?: 'invocation'): Promise<void> {
    await (this.initPromise ?? Promise.resolve()).catch(() => undefined)
    if (mode === 'invocation' && this.reloads.servingPrevious) {
      return
    }
    // Client reads wait for the complete transaction so rollback-based content
    // validation cannot expose a partially activated plugin between passes.
    await waitForPluginRefreshSettlement(() => this.refreshChain)
  }

  refresh(): Promise<void> {
    // Snapshot settings at request time so a quick off→on sequence still
    // processes the off transition and revokes old workers/panel sessions.
    const signal = this.reloads.begin()
    const enabled = this.options.isPluginSystemEnabled()
    const devPaths = this.options.getDevPluginPaths()
    const consentLists = snapshotPluginConsentLists(this.options)
    const refresh = this.refreshChain.then(() =>
      this.performRefresh(enabled, devPaths, consentLists, signal)
    )
    this.refreshChain = refresh.catch(() => undefined)
    return refresh
  }

  private async performRefresh(
    enabled: boolean,
    devPaths: string[],
    consentLists: PluginConsentLists,
    signal: AbortSignal
  ): Promise<void> {
    if (this.disposed) {
      return
    }
    this.contentVerifier.clear()
    if (!enabled) {
      this.panels.revokeAll()
    }
    const next = enabled
      ? await discoverPlugins({
          pluginsDir: getUserPluginsDir(this.options.userDataPath),
          devPluginPaths: devPaths,
          projectId: this.options.projectId,
          projectGrants: this.options.projectGrants,
          previous: this.installed.discovered,
          development: this.development,
          hostVersion: this.options.hostVersion
        })
      : []
    if (this.disposed) {
      return
    }
    const commit = () => {
      this.contentPacksReady = false
      this.installed.discovered = next
    }
    if (enabled) {
      const committed = await this.reloads.prepare({
        signal,
        next,
        workers: this.workerController,
        logs: this.installed.logs,
        services: this.serviceController,
        panels: this.panels,
        development: this.development,
        migrate: (plugin, signal) => this.workflows.migrate(plugin, signal),
        commit,
        current: (key) => this.findValidPlugin(key),
        approved: (plugin) =>
          isPluginApproved(enabled, plugin, consentLists) &&
          this.activationState(plugin) === 'approved'
      })
      if (!committed || this.disposed) {
        return
      }
    } else {
      commit()
    }
    await this.contentPacks.reconcile(
      next,
      (plugin) => isPluginApproved(enabled, plugin, consentLists),
      this.options.getKeybindings?.()
    )
    this.contentPacksReady = true
    const nextSpecs = collectApprovedWorkerSpecs(next, (plugin) => this.isRuntimeApproved(plugin))
    // Notify before slow shutdown so feature-off unmounts panels immediately.
    this.publishRevisions()
    await this.workerController.reconcile(nextSpecs)
    if (this.disposed) {
      return
    }
    await this.reconcileServices()
    if (this.disposed) {
      return
    }
    await this.development.recordApproved(this.approvedPlugins())
    this.housekeeping.sync({
      enabled,
      devPaths,
      markerPaths: this.development.markerPaths(next),
      reapIdle: () => this.workerController.reapIdle(),
      refresh: () => void this.refresh()
    })
    this.notifyChanged(false)
  }

  getDiscovered(): readonly DiscoveredPlugin[] {
    return this.installed.discovered
  }

  getLogs(pluginKey: string) {
    return this.installed.logs.get(pluginKey)
  }

  findValidPlugin(pluginKey: string): ValidDiscoveredPlugin | null {
    return this.installed.findValid(pluginKey)
  }

  activationState(plugin: ValidDiscoveredPlugin) {
    return pluginActivationState(
      !this.disposed && this.options.isPluginSystemEnabled(),
      plugin,
      snapshotPluginConsentLists(this.options)
    )
  }

  private canStartPluginWork(plugin: ValidDiscoveredPlugin): boolean {
    return !this.installed.isRemoving(plugin) && this.isRuntimeApproved(plugin)
  }

  private isRuntimeApproved(plugin: ValidDiscoveredPlugin): boolean {
    return (
      this.contentPacksReady &&
      this.activationState(plugin) === 'approved' &&
      !this.contentPacks.error(plugin.pluginKey)
    )
  }

  workerState(pluginKey: string): { state: PluginRunState; restarts: number } {
    return this.workerController.state(pluginKey)
  }

  activationError(pluginKey: string): string | null {
    return this.contentPacks.error(pluginKey) ?? this.workerController.activationError(pluginKey)
  }

  /** Consented capability kinds for an approved plugin; null otherwise so
   *  callers deny uniformly (no probe-able distinction). */
  getGrantedCapabilities(pluginKey: string) {
    const plugin = this.findValidPlugin(pluginKey)
    return plugin && this.isRuntimeApproved(plugin)
      ? capabilityKinds(plugin.manifest.capabilities)
      : null
  }

  /** Host API chokepoint for both transports (worker fork IPC + panel
   *  bridge); serve RPC reuses it through the same entry points. */
  async executeHostCall(
    pluginKey: string,
    method: string,
    params: unknown,
    options: PluginHostCallOrigin
  ): Promise<PluginPanelActionOutcome> {
    const manifest = this.findValidPlugin(pluginKey)?.manifest
    if (manifest?.pluginApi === 2 && !allowsPluginV2Call(manifest, method, params, options)) {
      return {
        ok: false,
        code: 'capability_denied',
        error: 'method unavailable for this invocation'
      }
    }
    return executePluginHostCallRequest({
      pluginKey,
      request: { method, params },
      viaPanel: options.viaPanel,
      resolvePolicy: (boundPluginKey) => ({
        grantedCapabilities: this.getGrantedCapabilities(boundPluginKey),
        services: this.runtimeDelegate
          ? this.bindServices(boundPluginKey, this.runtimeDelegate, options)
          : null,
        audit: this.audit
      })
    })
  }

  private bindServices(
    pluginKey: string,
    delegate: PluginRuntimeDelegate,
    { caller, scope }: PluginHostCallOrigin
  ): PluginHostServices {
    const plugin = this.findValidPlugin(pluginKey)
    const { profileDirectory, userDataPath } = this.options
    const root =
      plugin?.manifest.pluginApi === 2 ? (profileDirectory ?? userDataPath) : userDataPath
    return {
      workflow: plugin ? this.workflows.bind(plugin, scope) : undefined,
      ...bindPluginHostServices({
        delegate,
        pluginsDataDir: pluginStorageRoot(getPluginsDataDir(root), plugin),
        subscribeEvents: (key, events) => this.eventBus.subscribe(key, events),
        ...(this.options.linkHooks ? { links: { pluginKey, hooks: this.options.linkHooks } } : {})
      }),
      invokeOwnCommand: (commandId, args) => this.invokeCommand(pluginKey, commandId, args, caller),
      publishToPanels: (topic, data) =>
        this.panelPush.publish({ pluginKey, kind: 'publish', topic, data }),
      openOwnPanel: (panelId) => this.openPanelInRenderer(pluginKey, panelId),
      serviceFetch: (serviceId, path, init) =>
        this.serviceController.fetch(pluginKey, serviceId, path, init)
    }
  }

  private openPanelInRenderer(pluginKey: string, panelId: string): boolean {
    const plugin = this.findValidPlugin(pluginKey)
    if (!plugin?.manifest.contributes.panels.some((panel) => panel.id === panelId)) {
      throw new PluginHostServiceError('invalid_request', `unknown panel: ${panelId}`)
    }
    return this.options.openPanelInRenderer?.(pluginKey, panelId) ?? false
  }

  /** Restarts one service runner immediately, keeping its backoff count. */
  async restartService(pluginKey: string, serviceId: string): Promise<void> {
    await this.serviceController.restart(pluginKey, serviceId)
  }

  /** Stores a service secret, then restarts that plugin's services. */
  async setServiceSecret(pluginKey: string, name: string, value: string): Promise<void> {
    await this.serviceController.setSecretAndRestart(pluginKey, name, value)
  }

  async invokeCommand(
    pluginKey: string,
    commandId: string,
    args?: unknown,
    caller?: PluginCaller,
    verifyAgent?: VerifyToolAgent,
    checkBot?: () => void
  ): Promise<unknown> {
    return invokePluginCommand(
      this.workerController,
      () => this.approvedPlugin(pluginKey),
      pluginKey,
      commandId,
      args,
      caller,
      verifyAgent && toolSourceResolver(this.options, verifyAgent, this.approvedPlugin.bind(this)),
      checkBot
    )
  }

  emitEvent(event: PluginEventName, payload: unknown): void {
    if (!this.options.isPluginSystemEnabled() || this.disposed) {
      return
    }
    deliverPluginEvent({
      event,
      payload,
      plugins: this.installed.discovered,
      eventBus: this.eventBus,
      workerController: this.workerController,
      isRuntimeApproved: (plugin) => this.canStartPluginWork(plugin),
      logWarning: (pluginKey) => this.installed.captureLog(pluginKey, 'warn')
    })
  }

  removePlugin(pluginKey: string, remove: () => Promise<void>): Promise<void> {
    const removal = this.refreshChain.then(() => this.installed.remove(pluginKey, remove))
    this.refreshChain = removal.catch(() => undefined)
    return removal
  }

  async deactivatePlugin(pluginKey: string): Promise<void> {
    await this.serviceController.stopPlugin(pluginKey)
    await this.workerController.deactivate(pluginKey)
    this.notifyChanged(false)
  }

  /** Reconciles live workers and client projections after consent or
   * enablement changes without re-reading plugin files or starting workers. */
  async reconcileActivationState(): Promise<void> {
    this.reloads.cancel()
    const reconcile = this.refreshChain.then(() => this.performActivationStateReconciliation())
    this.refreshChain = reconcile.catch(() => undefined)
    return reconcile
  }

  private async performActivationStateReconciliation(): Promise<void> {
    this.contentPacksReady = false
    await this.contentPacks.reconcile(
      this.installed.discovered,
      (plugin) => this.activationState(plugin) === 'approved',
      this.options.getKeybindings?.()
    )
    this.contentPacksReady = true
    const nextSpecs = collectApprovedWorkerSpecs(this.installed.discovered, (plugin) =>
      this.isRuntimeApproved(plugin)
    )
    await this.workerController.reconcile(nextSpecs)
    await this.reconcileServices()
    this.publishRevisions()
    await this.development.recordApproved(this.approvedPlugins())
  }

  private async reconcileServices(): Promise<void> {
    await this.serviceController.reconcile(this.approvedPlugins())
  }

  /** Service rows for the plugin list; empty unless the plugin is approved and declares services. */
  serviceSnapshot(pluginKey: string): PluginListServiceEntry[] {
    return this.serviceController.snapshot(pluginKey)
  }

  async dispose(): Promise<void> {
    // First: the teardown below reads as every plugin turned off, which would stop their chats.
    disposePluginAgents(this)
    this.disposed = true
    this.stopTracking?.()
    this.workflows.close()
    this.reloads.cancel()
    this.housekeeping.dispose()
    this.panels.dispose()
    await this.refreshChain.catch(() => undefined)
    await this.serviceController.dispose()
    await this.workerController.dispose()
    await this.audit.flush()
  }
}
