import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { operationDigest, type WorkflowIdentity } from './plugin-workflow-store'

export function workflowIdentity(
  plugin: ValidDiscoveredPlugin,
  projectId: string,
  generation: string
): WorkflowIdentity {
  const { pluginKey, manifest, projectScopes } = plugin
  const installation = plugin.grantKey ?? plugin.dataNamespace ?? 'installed'
  const guard = new Int32Array(new SharedArrayBuffer(4))
  Atomics.store(guard, 0, 1)
  return {
    launchLimit: Math.max(
      0,
      Number.parseInt(process.env.QUIRKY_PLUGIN_LAUNCH_LIMIT ?? '0', 10) || 0
    ),
    projectId,
    pluginKey,
    scope: operationDigest([installation, pluginKey, projectId]),
    generation,
    guard,
    range: manifest.dataSchema,
    schema: manifest.dataSchema?.write ?? 1,
    handlers: manifest.contributes.jobs ?? [],
    checks: manifest.requires?.checks === 1,
    // Without the grant list, so a grant change cannot lose a signal.
    ...(projectScopes
      ? { waits: { owner: operationDigest([installation, pluginKey]), projects: projectScopes } }
      : {})
  }
}
