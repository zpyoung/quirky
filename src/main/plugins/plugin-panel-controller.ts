import type { PluginCaller as Caller } from '../../shared/plugins/plugin-host-protocol'
import { createHmac, randomBytes } from 'node:crypto'
import type {
  PluginPanelActionOutcome,
  PluginPanelEntry
} from '../../shared/plugins/plugin-panel-bridge'
import { panelActionCallSchema } from '../../shared/plugins/plugin-panel-bridge'
import {
  admitPluginPanelCall,
  createPluginPanelCallAdmission,
  type PluginPanelCallAdmission
} from '../../shared/plugins/plugin-panel-call-admission'
import { buildPluginPanelShellHtml } from '../../shared/plugins/plugin-panel-shell'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginContentVerifier } from './plugin-content-integrity'
import {
  PLUGIN_PANEL_ENTRY_MAX_BYTES,
  readContainedPluginArtifactText
} from './plugin-artifact-validation'
import { PluginPanelSessions, type PluginPanelSessionBinding } from './plugin-panel-sessions'

type PluginPanelControllerOptions = {
  resolveApprovedPlugin: (pluginKey: string) => ValidDiscoveredPlugin | null
  contentVerifier: Pick<PluginContentVerifier, 'verify'>
  executeHostCall: (
    pluginKey: string,
    method: string,
    params: unknown,
    caller?: Caller
  ) => Promise<PluginPanelActionOutcome>
  log: (pluginKey: string) => (line: string) => void
  panelAdmission?: PluginPanelCallAdmission
  /** Called on every open; callers must be idempotent. */
  onPanelOpened?: (pluginKey: string) => void
}

type LoadedPluginPanel = {
  entry: Omit<PluginPanelEntry, 'sessionToken'>
  binding: PluginPanelSessionBinding
}

export class PluginPanelController {
  private readonly checks = new Map<
    string,
    (key: string, id: string, html: string, signal: AbortSignal) => Promise<void>
  >()
  private readonly viewKey = randomBytes(32)
  private readonly sessions = new PluginPanelSessions()
  private readonly boundOwnerSignals = new WeakSet<AbortSignal>()
  private readonly panelAdmission: PluginPanelCallAdmission

  constructor(private readonly options: PluginPanelControllerOptions) {
    this.panelAdmission = options.panelAdmission ?? createPluginPanelCallAdmission()
  }

  async readEntry(pluginKey: string, panelId: string): Promise<{ html: string } | null> {
    return (await this.load(pluginKey, panelId))?.entry ?? null
  }

  async open(
    ownerKey: string,
    pluginKey: string,
    panelId: string,
    location?: 'main',
    clientApi: 1 | 2 = 2
  ): Promise<PluginPanelEntry | null> {
    const loaded = await this.load(pluginKey, panelId, location)
    if (clientApi === 1) {
      const manifest = this.options.resolveApprovedPlugin(pluginKey)?.manifest
      if (
        manifest?.pluginApi === 2 &&
        !manifest.contributes.panels.some((p) => p.id === panelId && p.clientApi === 1)
      ) {
        return null
      }
    }
    if (!loaded) {
      return null
    }
    if (location === 'main') {
      const manifest = this.options.resolveApprovedPlugin(pluginKey)?.manifest
      if (
        manifest?.pluginApi === 2 &&
        !manifest.contributes.panelCommands?.some((c) => c.access !== 'preferences')
      ) {
        return null
      }
    }
    this.options.onPanelOpened?.(pluginKey)
    return {
      ...loaded.entry,
      ...(loaded.binding.generation ? { generation: loaded.binding.generation } : {}),
      sessionToken: this.sessions.issue(ownerKey, loaded.binding)
    }
  }

  async execute(
    ownerKey: string,
    call: unknown,
    caller?: Caller
  ): Promise<PluginPanelActionOutcome> {
    const sessionToken = this.extractSessionToken(call)
    if (!sessionToken) {
      return { ok: false, code: 'invalid_request', error: 'invalid panel session' }
    }
    const binding = this.sessions.resolve(ownerKey, sessionToken)
    if (!binding) {
      return { ok: false, code: 'invalid_request', error: 'invalid panel session' }
    }
    const admissionRefusal = admitPluginPanelCall(this.panelAdmission, binding.pluginKey, call)
    if (admissionRefusal) {
      return admissionRefusal
    }
    const parsed = panelActionCallSchema.safeParse(call)
    if (!parsed.success) {
      return { ok: false, code: 'invalid_request', error: 'malformed panel action call' }
    }
    if (!this.bindingIsCurrent(binding)) {
      return { ok: false, code: 'unavailable', error: 'panel session is no longer available' }
    }
    if (ownerKey.startsWith('mobile-panel:')) {
      const manifest = this.options.resolveApprovedPlugin(binding.pluginKey)?.manifest
      const input = parsed.data.params
      if (
        manifest?.pluginApi === 2 &&
        !(
          parsed.data.action === 'commands.invoke' &&
          input &&
          typeof input === 'object' &&
          'id' in input &&
          manifest.contributes.panelCommands?.some(
            (c) => c.access !== 'preferences' && c.id === input.id
          )
        )
      ) {
        return {
          ok: false,
          code: 'capability_denied',
          error: 'This command requires a desktop client.'
        }
      }
    }
    const result = await this.options.executeHostCall(
      binding.pluginKey,
      parsed.data.action,
      parsed.data.params,
      // only a live panel session gets here, so nothing else can claim to be one
      ...(caller ? [{ ...caller, panel: true as const }] : [])
    )
    return this.isCurrent(ownerKey, sessionToken)
      ? result
      : { ok: false, code: 'unavailable', error: 'panel session is no longer available' }
  }

  isCurrent(ownerKey: string, sessionToken: string): boolean {
    const binding = this.sessions.resolve(ownerKey, sessionToken)
    return binding !== null && this.bindingIsCurrent(binding)
  }

  /** The plugin whose panel this window's session belongs to. */
  pluginOf(ownerKey: string, sessionToken: string): ValidDiscoveredPlugin | null {
    const binding = this.sessions.resolve(ownerKey, sessionToken)
    return binding && this.bindingIsCurrent(binding)
      ? this.options.resolveApprovedPlugin(binding.pluginKey)
      : null
  }

  private bindingIsCurrent(binding: PluginPanelSessionBinding): boolean {
    const plugin = this.options.resolveApprovedPlugin(binding.pluginKey)
    return (
      !!plugin &&
      plugin.projectId === binding.projectId &&
      plugin.generation === binding.generation &&
      plugin.rootDir === binding.rootDir &&
      JSON.stringify(plugin.manifest) === binding.manifestRevision &&
      plugin.manifest.contributes.panels.some((panel) => panel.id === binding.panelId)
    )
  }

  bindPreflight(
    ownerKey: string,
    check: (key: string, id: string, html: string, signal: AbortSignal) => Promise<void>
  ) {
    this.checks.set(ownerKey, check)
  }
  async preflight(
    plugin: ValidDiscoveredPlugin,
    previous: ValidDiscoveredPlugin,
    signal: AbortSignal
  ) {
    for (const { id, entry } of plugin.manifest.contributes.panels) {
      const hash = plugin.panelRevisions?.get(id)
      if (hash && hash === previous.panelRevisions?.get(id)) {
        continue
      }
      for (const [owner, check] of this.checks) {
        if (!this.sessions.forOwner(owner, plugin.pluginKey, id)) {
          continue
        }
        signal.throwIfAborted()
        const html = await readContainedPluginArtifactText(
          plugin.rootDir,
          entry,
          PLUGIN_PANEL_ENTRY_MAX_BYTES
        )
        await check(plugin.pluginKey, id, buildPluginPanelShellHtml(html), signal)
      }
    }
  }
  reconcile() {
    this.sessions.retain((binding) => this.bindingIsCurrent(binding))
  }

  revokeOwner(ownerKey: string): void {
    this.checks.delete(ownerKey)
    this.sessions.revokeOwner(ownerKey)
  }

  bindOwnerSignal(ownerKey: string, signal: AbortSignal | undefined): void {
    if (!signal || this.boundOwnerSignals.has(signal)) {
      return
    }
    this.boundOwnerSignals.add(signal)
    if (signal.aborted) {
      this.revokeOwner(ownerKey)
      return
    }
    signal.addEventListener('abort', () => this.revokeOwner(ownerKey), { once: true })
  }

  revokeAll(): void {
    this.checks.clear()
    this.sessions.clear()
    this.panelAdmission.clear()
  }

  dispose(): void {
    this.revokeAll()
  }

  private extractSessionToken(call: unknown): string | null {
    if (typeof call !== 'object' || call === null) {
      return null
    }
    try {
      const token = (call as { sessionToken?: unknown }).sessionToken
      return typeof token === 'string' && token.length >= 32 && token.length <= 128 ? token : null
    } catch {
      return null
    }
  }

  private async load(
    pluginKey: string,
    panelId: string,
    location?: 'main'
  ): Promise<LoadedPluginPanel | null> {
    const plugin = this.options.resolveApprovedPlugin(pluginKey)
    const panel = plugin?.manifest.contributes.panels.find(
      (entry) => entry.id === panelId && (location === undefined || location === entry.location)
    )
    if (!plugin || !panel) {
      return null
    }
    const log = this.options.log(pluginKey)
    try {
      await this.options.contentVerifier.verify(plugin)
      const html = buildPluginPanelShellHtml(
        await readContainedPluginArtifactText(
          plugin.rootDir,
          panel.entry,
          PLUGIN_PANEL_ENTRY_MAX_BYTES
        )
      )
      const current = this.options.resolveApprovedPlugin(pluginKey)
      if (current !== plugin || current.rootDir !== plugin.rootDir) {
        return null
      }
      const viewScope =
        plugin.manifest.pluginApi === 2
          ? createHmac('sha256', this.viewKey)
              .update(
                JSON.stringify([
                  pluginKey,
                  panelId,
                  plugin.projectId,
                  plugin.grantKey,
                  plugin.dataNamespace,
                  plugin.consentFingerprint
                ])
              )
              .digest('hex')
          : undefined
      return {
        entry: {
          html,
          ...(viewScope ? { viewScope } : {}),
          ...(plugin.manifest.capabilities.some(({ kind }) => kind === 'shell:openExternal')
            ? { opensLinks: true as const }
            : {})
        },
        binding: {
          pluginKey,
          panelId,
          projectId: plugin.projectId,
          generation: plugin.generation,
          rootDir: plugin.rootDir,
          manifestRevision: JSON.stringify(plugin.manifest)
        }
      }
    } catch (error) {
      log(
        `panel entry ${panel.entry} rejected: ${error instanceof Error ? error.message : String(error)}`
      )
      return null
    }
  }
}
