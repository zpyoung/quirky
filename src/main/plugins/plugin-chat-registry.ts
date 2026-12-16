import type { ChatInput } from '../../packages/plugin-sdk/chat'
import { chatTransition, type ChatContribution } from '../../shared/plugins/chat-workflow'
import { PluginConsultRegistry } from './plugin-consult-registry'
import type { PluginContentVerifier } from './plugin-content-integrity'
import type { ProjectIdentities } from './plugin-project-scopes'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginWorkerHandle } from './plugin-host-process'

export type ChatRoute = {
  pluginKey: string
  generation: string
  revision: string
  workflow: ChatContribution
}

export type ChatRouteBinding = {
  route: ChatRoute
  source: string
  plugin: ValidDiscoveredPlugin
}

export class PluginChatRegistry {
  readonly consultExports: PluginConsultRegistry

  constructor(
    private readonly approved: () => readonly ValidDiscoveredPlugin[],
    private readonly ensure: (plugin: ValidDiscoveredPlugin) => Promise<PluginWorkerHandle>,
    private readonly contentVerifier: Pick<PluginContentVerifier, 'readWorkflowPanel'>,
    catalog: () => Promise<ProjectIdentities | undefined> = async () => undefined
  ) {
    this.consultExports = new PluginConsultRegistry(approved, ensure, catalog)
  }

  private entries() {
    const claims = new Map<string, { plugin: ValidDiscoveredPlugin; route: ChatRoute } | null>()
    for (const plugin of this.approved()) {
      const { generation, revision, pluginKey } = plugin
      if (!generation || !revision) {
        continue
      }
      for (const workflow of plugin.manifest.contributes.chatWorkflows ?? []) {
        const route = { pluginKey, generation, revision, workflow }
        const name = workflow.slashCommand
        // Never let discovery order redirect an existing composer command.
        claims.set(name, claims.has(name) ? null : { plugin, route })
      }
    }
    return Array.from(claims.values()).filter((entry) => entry !== null)
  }

  list(): ChatRoute[] {
    return this.entries()
      .map((entry) => entry.route)
      .sort((a, b) => a.workflow.slashCommand.localeCompare(b.workflow.slashCommand))
  }

  settings(pluginKey: string, workflowId: string) {
    const entry = this.entries().find(
      ({ route }) => route.pluginKey === pluginKey && route.workflow.id === workflowId
    )
    if (!entry) {
      throw new Error('scope_denied')
    }
    return this.resolve(pluginKey, workflowId, entry.plugin.projectId ?? 'global')
  }
  resolve(pluginKey: string, workflowId: string, project: string): ChatRouteBinding {
    const entry = this.entries().find(
      ({ route }) => route.pluginKey === pluginKey && route.workflow.id === workflowId
    )
    if (!entry || !project || (entry.plugin.projectId && entry.plugin.projectId !== project)) {
      throw new Error('scope_denied')
    }
    const { plugin, route } = entry
    const source = plugin.grantKey ?? plugin.dataNamespace
    if (!source) {
      throw new Error('scope_denied')
    }
    return { route, source, plugin }
  }

  readPanel(plugin: ValidDiscoveredPlugin, workflowId: string) {
    return this.contentVerifier.readWorkflowPanel(plugin, workflowId)
  }

  async transition(route: ChatRoute, project: string, input: ChatInput) {
    const check = () => {
      const current = this.resolve(route.pluginKey, route.workflow.id, project)
      if (
        current.route.generation !== route.generation ||
        current.route.revision !== route.revision ||
        current.route.workflow.schemaVersion !== input.schemaVersion
      ) {
        throw new Error('stale_generation')
      }
      return current
    }
    const binding = check()
    if (input.event.kind === 'tool') {
      const name = input.event.id
      if (!binding.route.workflow.tools.some((t) => t.id === name)) {
        throw new Error('Unknown workflow tool')
      }
    }
    const handle = await this.ensure(binding.plugin)
    check()
    const result = await handle.invokeCommand(binding.route.workflow.handler, input)
    check()
    if (!result || Buffer.byteLength(JSON.stringify(result)) > 2 * 1024 * 1024) {
      throw new Error('Invalid workflow response')
    }
    const transition = chatTransition.parse(result)
    if (transition.view.rail?.length && !binding.route.workflow.surfaces.includes('sidePanel')) {
      throw new Error('Undeclared surface')
    }
    return transition
  }
}

let installed: PluginChatRegistry | undefined
export function installChatRegistry(registry: PluginChatRegistry | undefined) {
  installed = registry
}
export function currentChatRegistry() {
  if (!installed) {
    throw new Error('No plugin service')
  }
  return installed
}
export function consultExports() {
  return installed?.consultExports
}
export function chatCatalog() {
  return installed?.list() ?? []
}
