import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { operationDigest, type WorkflowIdentity } from './plugin-workflow-store'

export function workflowIdentity(
  plugin: ValidDiscoveredPlugin,
  projectId: string,
  generation: string
): WorkflowIdentity {
  const { pluginKey, manifest } = plugin
  const guard = new Int32Array(new SharedArrayBuffer(4))
  Atomics.store(guard, 0, 1)
  return {
    launchLimit: Math.max(
      0,
      Number.parseInt(process.env.QUIRKY_PLUGIN_LAUNCH_LIMIT ?? '0', 10) || 0
    ),
    projectId,
    pluginKey,
    scope: operationDigest([
      plugin.grantKey ?? plugin.dataNamespace ?? 'installed',
      pluginKey,
      projectId
    ]),
    generation,
    guard,
    range: manifest.dataSchema,
    schema: manifest.dataSchema?.write ?? 1,
    handlers: manifest.contributes.jobs ?? []
  }
}
