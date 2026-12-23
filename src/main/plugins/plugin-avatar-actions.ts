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

/** Lists granted avatar actions; a read-only declaration guarantees that effect for its generation. */
export async function listAvatarActions(host: Host, sessionId: string) {
  await host.whenReady('invocation')
  const actions: AvatarAction[] = []
  for (const plugin of host.getDiscovered()) {
    if ('error' in plugin || !plugin.generation || host.activationState(plugin) !== 'approved') {
      continue
    }
    const { tools, avatarActions } = plugin.manifest.contributes
    if (!tools || !avatarActions) {
      continue
    }
    const { pluginKey, generation } = plugin
    for (const projectKey of new Set(plugin.projectScopes ?? [])) {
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
            actions.push({
              pluginKey,
              projectKey,
              generation,
              version: 1,
              ...tool,
              readOnly: tool.inputSchema['x-quirky-read-only'] === true
            })
          }
        }
      } catch {
        // one unavailable project must not hide the other approved contributions
      }
    }
  }
  return actions
}

/** Runs an action in its granted scope, rejecting a read-only requirement if its live declaration changed. */
export async function runAvatarAction(
  host: Host,
  sessionId: string,
  params: z.infer<typeof PluginRunActionParams>
) {
  await host.whenReady('invocation')
  const { pluginKey, projectKey, generation, name, input } = params
  const plugin = host.findValidPlugin(pluginKey)
  if (
    !plugin ||
    plugin.generation !== generation ||
    host.activationState(plugin) !== 'approved' ||
    !plugin.projectScopes?.includes(projectKey) ||
    !plugin.manifest.contributes.avatarActions?.includes(name) ||
    !plugin.manifest.contributes.tools
  ) {
    throw new Error('scope_denied')
  }
  const command = plugin.manifest.contributes.tools
  const identity = caller(sessionId, pluginKey, projectKey)
  if (params.readOnly === true) {
    const catalog = toolCatalog.parse(
      await host.invokeCommand(pluginKey, command, { method: 'list', projectKey }, identity)
    )
    const tool = catalog.tools.find((entry) => entry.name === name)
    const current = host.findValidPlugin(pluginKey)
    if (
      tool?.inputSchema['x-quirky-read-only'] !== true ||
      !current ||
      current.generation !== generation ||
      host.activationState(current) !== 'approved' ||
      !current.projectScopes?.includes(projectKey) ||
      current.manifest.contributes.tools !== command ||
      !current.manifest.contributes.avatarActions?.includes(name)
    ) {
      throw new Error('scope_denied')
    }
  }
  return host.invokeCommand(
    pluginKey,
    command,
    { method: 'call', projectKey, name, input },
    identity
  )
}
