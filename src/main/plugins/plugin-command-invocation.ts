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
  const handle = await controller.ensure(plugin)
  if (!handle.commands.includes(commandId)) {
    throw new Error(`plugin ${pluginKey} registered no handler for ${commandId}`)
  }
  const authenticated = plugin.manifest.requires?.invocation
  const job = plugin.manifest.contributes.jobs?.some((item) => item.command === commandId)
  if (
    authenticated &&
    (!caller || (job ? caller.kind !== 'job' : !['desktop', 'local-cli'].includes(caller.kind)))
  ) {
    throw new Error('scope_denied')
  }
  const result =
    authenticated && caller
      ? await handle.invokeCommand(commandId, args, {
          ...caller,
          projectKeys: plugin.projectScopes ?? []
        })
      : await handle.invokeCommand(commandId, args)
  const current = enabled()
  if (!current || current.generation !== plugin.generation) {
    throw new Error('plugin generation is no longer available')
  }
  return result
}
