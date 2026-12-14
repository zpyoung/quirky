import { toolRequest, toolResult, toolCatalog } from '../../shared/plugins/plugin-tools'
import { z } from 'zod'
import { projectGrants } from '../../shared/plugins/project-catalog'
import type { PluginWorkerController } from './plugin-worker-controller'
import type { PluginInvocation } from '../../shared/plugins/plugin-host-protocol'
import { PluginHostServiceError } from './plugin-host-method-bindings'
import type { ValidDiscoveredPlugin } from './plugin-discovery'

export function assertPluginWorkerCommand(plugin: ValidDiscoveredPlugin, commandId: string): void {
  const command = plugin.manifest.contributes.commands.find((entry) => entry.id === commandId)
  if (!command) {
    throw new PluginHostServiceError(
      'invalid_request',
      `plugin ${plugin.pluginKey} does not contribute command ${commandId}`
    )
  }
  // Declarative aliases are renderer-owned and must never cross the worker
  // activation boundary, even if a compromised renderer invokes IPC directly.
  if (command.action !== undefined) {
    throw new PluginHostServiceError(
      'invalid_request',
      `plugin ${plugin.pluginKey} command ${commandId} is a built-in action alias`
    )
  }
}

function deviceGrants(subject: string, pluginKey: string): string[] {
  try {
    const config = z
      .record(z.string(), z.record(z.string(), projectGrants))
      .parse(JSON.parse(process.env.QUIRKY_PLUGIN_DEVICE_SCOPES ?? '{}'))
    return config[subject]?.[pluginKey] ?? []
  } catch {
    return []
  }
}
export function scopedToolCaller(
  plugin: ValidDiscoveredPlugin,
  commandId: string,
  args: unknown,
  caller?: Pick<PluginInvocation, 'kind' | 'subject'>
): PluginInvocation | undefined {
  const tools = plugin.manifest.contributes.tools
  if (!tools) {
    return
  }
  if (commandId !== tools) {
    if (caller?.kind !== 'desktop' && caller?.kind !== 'job') {
      throw new Error('scope_denied')
    }
    return
  }
  const { projectKey } = toolRequest.parse(args)
  if (
    !caller ||
    !['desktop', 'local-cli', 'paired-device'].includes(caller.kind) ||
    !plugin.projectScopes?.includes(projectKey) ||
    (caller.kind === 'paired-device' &&
      !deviceGrants(caller.subject, plugin.pluginKey).includes(projectKey))
  ) {
    throw new Error('scope_denied')
  }
  return { ...caller, projectKeys: [projectKey] }
}

export async function invokePluginCommand(
  controller: PluginWorkerController,
  enabled: () => ValidDiscoveredPlugin | null,
  pluginKey: string,
  commandId: string,
  args?: unknown,
  caller?: Pick<PluginInvocation, 'kind' | 'subject'>
) {
  const plugin = enabled()
  if (!plugin) {
    throw new Error(`plugin ${pluginKey} is not enabled`)
  }
  assertPluginWorkerCommand(plugin, commandId)
  const scoped = scopedToolCaller(plugin, commandId, args, caller)
  const handle = await controller.ensure(plugin)
  if (!handle.commands.includes(commandId)) {
    throw new Error(`plugin ${pluginKey} registered no handler for ${commandId}`)
  }
  const authenticated = plugin.manifest.requires?.invocation
  const job = plugin.manifest.contributes.jobs?.some((item) => item.command === commandId)
  if (
    authenticated &&
    !scoped &&
    (!caller || (job ? caller.kind !== 'job' : !['desktop', 'local-cli'].includes(caller.kind)))
  ) {
    throw new Error('scope_denied')
  }
  const result =
    authenticated && caller
      ? await handle.invokeCommand(
          commandId,
          args,
          scoped ?? {
            ...caller,
            projectKeys: plugin.projectScopes ?? []
          }
        )
      : await handle.invokeCommand(commandId, args)
  const current = enabled()
  if (!current || current.generation !== plugin.generation) {
    throw new Error('plugin generation is no longer available')
  }
  if (scoped) {
    scopedToolCaller(current, commandId, args, caller)
    return toolRequest.parse(args).method === 'list'
      ? toolCatalog.parse(result)
      : toolResult.parse(result)
  }
  return result
}
