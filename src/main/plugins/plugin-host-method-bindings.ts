import type { RunSessionTarget } from '../../shared/plugins/plugin-host-api'
import { workflowMethods } from '../../shared/plugins/plugin-workflows'
import type { PluginPipelineRuns } from './plugin-pipeline-runs'
import {
  browserFocusTabParams,
  browserOpenTabParams,
  commandsInvokeParams,
  runListParams,
  runGetParams,
  runSessionParams,
  getPluginHostMethodSpec,
  panelsOpenParams,
  panelsPublishParams,
  projectSetHiddenParams,
  serviceFetchParams,
  shellOpenExternalParams,
  PLUGIN_HOST_API_V0,
  PLUGIN_TERMINAL_ID_MAX_LENGTH,
  PLUGIN_WORKSPACE_LABEL_MAX_LENGTH,
  PLUGIN_WORKSPACE_TERMINAL_LIMIT,
  type PluginHostMethodSpec
} from '../../shared/plugins/plugin-host-api'
import type { PluginEventName } from '../../shared/plugins/plugin-manifest'

export type PluginWorktreeContext = {
  worktreeId: string
  branch: string
  displayName: string
}

/** Services bound over runtime services alone; the per-plugin own-plugin
 *  services are added by the caller that knows the plugin identity. */
export type PluginHostRuntimeServices = Omit<
  PluginHostServices,
  'invokeOwnCommand' | 'publishToPanels' | 'openOwnPanel'
>

/** Structural service surface the facade delegates to. Desktop main binds it
 *  over runtime services; relay policy and conformance tests bind fakes. */
export type PluginHostServices = {
  workflow?: (method: string, input: unknown) => Promise<unknown>
  pipelineRuns?: PluginPipelineRuns
  resolveSession?: (runId: string, sessionId: string) => Promise<RunSessionTarget | null>
  resolveActiveWorktreeContext(): Promise<PluginWorktreeContext | null>
  listWorktreeTerminals(worktreeId: string): Promise<{ id: string }[]>
  setProjectHidden?(projectId: string, hidden: boolean): Promise<{ hidden: boolean }>
  sendTerminalText(
    terminalId: string,
    action: { text: string; enter: boolean }
  ): Promise<{ accepted: boolean }>
  dispatchPluginNotification(input: {
    pluginId: string
    title: string
    body?: string
  }): Promise<{ delivered: boolean }>
  storage: {
    get(pluginId: string, key: string): unknown
    set(pluginId: string, key: string, value: unknown): { ok: true } | { ok: false; error: string }
    delete(pluginId: string, key: string): void
    keys(pluginId: string): string[]
  }
  secrets: {
    get(
      pluginId: string,
      key: string
    ): { ok: true; value: string | null } | { ok: false; error: string }
    set(pluginId: string, key: string, value: string): { ok: true } | { ok: false; error: string }
    delete(pluginId: string, key: string): void
  }
  settings: {
    getAll(pluginId: string): Record<string, unknown>
    set(pluginId: string, key: string, value: unknown): { ok: true } | { ok: false; error: string }
  }
  subscribeEvents(pluginId: string, events: PluginEventName[]): PluginEventName[]
  invokeOwnCommand(commandId: string, args: unknown): Promise<unknown>
  /** Returns the number of listeners the push reached. */
  publishToPanels(topic: string, data: unknown): number
  /** False when no window can show the panel (headless). */
  openOwnPanel(panelId: string): boolean
  /** Absent services make the matching host method answer `unavailable`.
   *  Failures that map to a typed panel error code throw PluginHostServiceError. */
  serviceFetch?(
    serviceId: string,
    path: string,
    init: PluginServiceFetchInit | undefined
  ): Promise<{ status: number; headers: Record<string, string>; body: string }>
  openBrowserTab?(url: string, activate: boolean): Promise<{ tabId: string }>
  focusBrowserTab?(tabId: string): Promise<{ focused: boolean }>
  openExternal?(url: string): Promise<void>
}

export type PluginServiceFetchInit = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  headers?: Record<string, string>
  body?: string
}

/** Thrown by a host service to surface a typed error code to the plugin. */
export class PluginHostServiceError extends Error {
  constructor(
    readonly code: PluginHostServiceErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'PluginHostServiceError'
  }
}

export type PluginHostServiceErrorCode =
  | 'service_unavailable'
  | 'service_timeout'
  | 'payload_too_large'
  | 'url_not_allowed'
  | 'invalid_request'
  | 'unavailable'

export type BoundPluginHostMethod = {
  spec: PluginHostMethodSpec
  handler: (
    params: unknown,
    ctx: { pluginId: string; services: PluginHostServices }
  ) => Promise<unknown>
}

function definePluginMethod(
  name: string,
  handler: BoundPluginHostMethod['handler']
): [string, BoundPluginHostMethod] {
  const spec = getPluginHostMethodSpec(name)
  if (!spec) {
    throw new Error(`no host API spec for method ${name}`)
  }
  return [name, { spec, handler }]
}

const HANDLERS = new Map<string, BoundPluginHostMethod>([
  ...workflowMethods.map((entry) =>
    definePluginMethod(entry.name, async (params, { services }) => {
      if (!services.workflow) {
        throw new PluginHostServiceError('unavailable', 'Workflow unavailable')
      }
      return services.workflow(entry.name, params)
    })
  ),
  definePluginMethod('pipelines.runs.session', async (params, { services }) => {
    const { runId, sessionId } = runSessionParams.parse(params)
    const resolved = await services.resolveSession?.(runId, sessionId)
    if (!resolved) {
      throw new PluginHostServiceError('unavailable', 'Session unavailable')
    }
    return resolved
  }),
  definePluginMethod('pipelines.runs.list', async (params, { services }) => {
    if (!services.pipelineRuns) {
      throw new PluginHostServiceError('unavailable', 'no approved project')
    }
    return services.pipelineRuns.list(runListParams.parse(params))
  }),
  definePluginMethod('pipelines.runs.get', async (params, { services }) => {
    if (!services.pipelineRuns) {
      throw new PluginHostServiceError('unavailable', 'no approved project')
    }
    return services.pipelineRuns.get(runGetParams.parse(params))
  }),
  definePluginMethod('workspace.readContext', async (_params, { services }) => {
    const context = await services.resolveActiveWorktreeContext()
    if (!context) {
      return null
    }
    // a remote host may be unreachable; its workspace context still exists, so omit only its terminals
    const terminals = await services.listWorktreeTerminals(context.worktreeId).catch(() => [])
    // Why: Quirky worktree ids embed provider paths, so the public projection
    // must select safe fields instead of spreading the internal context.
    return {
      branch: context.branch.slice(0, PLUGIN_WORKSPACE_LABEL_MAX_LENGTH),
      displayName: context.displayName.slice(0, PLUGIN_WORKSPACE_LABEL_MAX_LENGTH),
      terminals: terminals
        .filter(
          (terminal) =>
            terminal.id.length > 0 && terminal.id.length <= PLUGIN_TERMINAL_ID_MAX_LENGTH
        )
        .slice(0, PLUGIN_WORKSPACE_TERMINAL_LIMIT)
        .map((terminal) => ({ id: terminal.id }))
    }
  }),
  definePluginMethod('project.setHidden', async (params, { services }) => {
    const { projectId, hidden } = projectSetHiddenParams.parse(params)
    if (!services.setProjectHidden) {
      throw new PluginHostServiceError('unavailable', 'project visibility is not available')
    }
    return services.setProjectHidden(projectId, hidden)
  }),
  definePluginMethod('terminal.sendText', async (params, { services }) => {
    const { terminalId, text, enter } = params as {
      terminalId: string
      text: string
      enter: boolean
    }
    const context = await services.resolveActiveWorktreeContext()
    if (!context) {
      throw new Error('no active worktree is available for terminal input')
    }
    // Why: terminal handles are provider-owned and can outlive focus changes;
    // re-list the resolved worktree immediately before routing plugin input.
    const terminals = await services.listWorktreeTerminals(context.worktreeId)
    if (!terminals.some((terminal) => terminal.id === terminalId)) {
      throw new Error('terminal is outside the active worktree')
    }
    const result = await services.sendTerminalText(terminalId, { text, enter })
    return { accepted: result.accepted }
  }),
  definePluginMethod('notifications.show', async (params, { pluginId, services }) => {
    const { title, body } = params as { title: string; body?: string }
    return services.dispatchPluginNotification({ pluginId, title, body })
  }),
  definePluginMethod('storage.get', async (params, { pluginId, services }) => {
    const { key } = params as { key: string }
    return { value: services.storage.get(pluginId, key) ?? null }
  }),
  definePluginMethod('storage.set', async (params, { pluginId, services }) => {
    const { key, value } = params as { key: string; value: unknown }
    const result = services.storage.set(pluginId, key, value)
    if (!result.ok) {
      throw new Error(result.error)
    }
    return { ok: true }
  }),
  definePluginMethod('storage.delete', async (params, { pluginId, services }) => {
    const { key } = params as { key: string }
    services.storage.delete(pluginId, key)
    return { ok: true }
  }),
  definePluginMethod('storage.keys', async (_params, { pluginId, services }) => {
    return { keys: services.storage.keys(pluginId) }
  }),
  definePluginMethod('secrets.get', async (params, { pluginId, services }) => {
    const { key } = params as { key: string }
    const result = services.secrets.get(pluginId, key)
    if (!result.ok) {
      throw new Error(result.error)
    }
    return { value: result.value }
  }),
  definePluginMethod('secrets.set', async (params, { pluginId, services }) => {
    const { key, value } = params as { key: string; value: string }
    const result = services.secrets.set(pluginId, key, value)
    if (!result.ok) {
      throw new Error(result.error)
    }
    return { ok: true }
  }),
  definePluginMethod('secrets.delete', async (params, { pluginId, services }) => {
    const { key } = params as { key: string }
    services.secrets.delete(pluginId, key)
    return { ok: true }
  }),
  definePluginMethod('settings.get', async (_params, { pluginId, services }) => {
    return { settings: services.settings.getAll(pluginId) }
  }),
  definePluginMethod('settings.set', async (params, { pluginId, services }) => {
    const { key, value } = params as { key: string; value: unknown }
    const result = services.settings.set(pluginId, key, value)
    if (!result.ok) {
      throw new Error(result.error)
    }
    return { ok: true }
  }),
  definePluginMethod('events.subscribe', async (params, { pluginId, services }) => {
    const { events } = params as { events: PluginEventName[] }
    return { subscribed: services.subscribeEvents(pluginId, events) }
  }),
  definePluginMethod('commands.invoke', async (params, { services }) => {
    const { id, args } = commandsInvokeParams.parse(params)
    return { result: await services.invokeOwnCommand(id, args) }
  }),
  definePluginMethod('panels.publish', async (params, { services }) => {
    const { topic, data } = panelsPublishParams.parse(params)
    return { delivered: services.publishToPanels(topic, data) }
  }),
  definePluginMethod('panels.open', async (params, { services }) => {
    const { panelId } = panelsOpenParams.parse(params)
    return { opened: services.openOwnPanel(panelId) }
  }),
  definePluginMethod('service.fetch', async (params, { services }) => {
    const { serviceId, path, init } = serviceFetchParams.parse(params)
    if (!services.serviceFetch) {
      throw new PluginHostServiceError('unavailable', 'plugin services are not available')
    }
    return services.serviceFetch(serviceId, path, init)
  }),
  definePluginMethod('browser.openTab', async (params, { services }) => {
    const { url, activate } = browserOpenTabParams.parse(params)
    if (!services.openBrowserTab) {
      throw new PluginHostServiceError('unavailable', 'browser tabs are not available')
    }
    return services.openBrowserTab(url, activate ?? true)
  }),
  definePluginMethod('browser.focusTab', async (params, { services }) => {
    const { tabId } = browserFocusTabParams.parse(params)
    if (!services.focusBrowserTab) {
      throw new PluginHostServiceError('unavailable', 'browser tabs are not available')
    }
    return services.focusBrowserTab(tabId)
  }),
  definePluginMethod('shell.openExternal', async (params, { services }) => {
    const { url } = shellOpenExternalParams.parse(params)
    if (!services.openExternal) {
      throw new PluginHostServiceError('unavailable', 'opening external links is not available')
    }
    await services.openExternal(url)
    return { opened: true }
  })
])

// Why: adding a facade schema without a binding must fail at module load,
// before a plugin can observe transport-specific behavior.
if (HANDLERS.size !== PLUGIN_HOST_API_V0.length) {
  throw new Error('plugin host API spec table and handler bindings are out of sync')
}

export function getBoundPluginHostMethod(name: string): BoundPluginHostMethod | null {
  return HANDLERS.get(name) ?? null
}
