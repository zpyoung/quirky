import { z } from 'zod'
import { workflowKey } from '../../shared/plugins/plugin-workflows'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginWorkerController } from './plugin-worker-controller'

export function canReadExport(plugin: ValidDiscoveredPlugin, project: string, consumer: string) {
  return plugin.projectScopes
    ? consumer === 'avatar' && plugin.projectScopes.includes(project)
    : plugin.projectId === project
}
type Export = NonNullable<ValidDiscoveredPlugin['manifest']['contributes']['exports']>[number]
export async function readPluginExport(
  plugin: ValidDiscoveredPlugin,
  project: string,
  item: Export,
  input: unknown,
  ensure: PluginWorkerController['ensure'] | undefined,
  invoke: (target: string, command: string, args: unknown) => Promise<unknown>
) {
  const params =
    item.input === 'empty'
      ? z.strictObject({}).parse(input)
      : z.strictObject({ id: workflowKey }).parse(input)
  // An export grants access to a single selected workspace, even on a multi-project worker.
  if (plugin.projectScopes && !ensure) {
    throw new Error('scope_denied')
  }
  const value =
    plugin.projectScopes && ensure
      ? await (
          await ensure(plugin)
        ).invokeCommand(item.command, params, {
          kind: 'avatar',
          subject: 'avatar',
          projectKeys: [project]
        })
      : await invoke(plugin.pluginKey, item.command, params)
  if (Buffer.byteLength(JSON.stringify(value ?? null)) > 65536) {
    throw new Error('payload_too_large')
  }
  const results = {
    'status-list': z.array(z.strictObject({ id: workflowKey, status: workflowKey })).max(100),
    text: z.string().max(16384),
    number: z.number()
  }
  return results[item.output].parse(value)
}
