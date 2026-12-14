import { createHash } from 'node:crypto'
import type { z } from 'zod'
import { toolCatalog } from '../../shared/plugins/plugin-tools'
import type { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import type { PluginService } from './plugin-service'

type AvatarAction = Omit<z.infer<typeof PluginRunActionParams>, 'input'> &
  z.infer<typeof toolCatalog>['tools'][number]

type Host = Pick<
  PluginService,
  'whenReady' | 'getDiscovered' | 'findValidPlugin' | 'activationState' | 'invokeCommand'
> & { options: Pick<PluginService['options'], 'projectId'> }

function caller(sessionId: string, pluginKey: string, project: string) {
  // Keep the actual Avatar session private and unlinkable across projects and plugins.
  const subject = createHash('sha256')
    .update(JSON.stringify([pluginKey, project, sessionId]))
    .digest('hex')
  return { kind: 'avatar' as const, subject }
}

export async function listAvatarActions(host: Host, sessionId: string) {
  await host.whenReady('invocation')
  const projectKey = host.options.projectId
  if (!projectKey) {
    return []
  }
  const actions: AvatarAction[] = []
  for (const plugin of host.getDiscovered()) {
    if (
      'error' in plugin ||
      !plugin.projectScopes?.includes(projectKey) ||
      !plugin.generation ||
      host.activationState(plugin) !== 'approved'
    ) {
      continue
    }
    const { tools, avatarActions } = plugin.manifest.contributes
    if (!tools || !avatarActions) {
      continue
    }
    const { pluginKey, generation } = plugin
    try {
      const catalog = toolCatalog.parse(
        await host.invokeCommand(
          pluginKey,
          tools,
          { method: 'list', projectKey },
          caller(sessionId, pluginKey, projectKey)
        )
      )
      for (const tool of catalog.tools) {
        if (avatarActions.includes(tool.name)) {
          actions.push({ pluginKey, projectKey, generation, version: 1, ...tool })
          if (actions.length === 128) {
            return actions
          }
        }
      }
    } catch {
      // One unavailable worker must not hide the other approved contributions.
    }
  }
  return actions
}

export async function runAvatarAction(
  host: Host,
  sessionId: string,
  params: z.infer<typeof PluginRunActionParams>
) {
  await host.whenReady('invocation')
  const { pluginKey, projectKey, generation, name, input } = params
  const plugin = host.findValidPlugin(pluginKey)
  if (
    host.options.projectId !== projectKey ||
    !plugin ||
    plugin.generation !== generation ||
    host.activationState(plugin) !== 'approved' ||
    !plugin.projectScopes?.includes(projectKey) ||
    !plugin.manifest.contributes.avatarActions?.includes(name) ||
    !plugin.manifest.contributes.tools
  ) {
    throw new Error('scope_denied')
  }
  return host.invokeCommand(
    pluginKey,
    plugin.manifest.contributes.tools,
    { method: 'call', projectKey, name, input },
    caller(sessionId, pluginKey, projectKey)
  )
}
