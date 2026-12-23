import { createHash } from 'node:crypto'
import type { z } from 'zod'
import { toolCatalog } from '../../shared/plugins/plugin-tools'
import type { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import type { PluginService } from './plugin-service'
import { deviceGrants } from './plugin-device-grants'

type PairedReader = { kind: 'paired-device'; subject: string }

function allowsProject(reader: PairedReader | undefined, pluginKey: string, projectKey: string) {
  return !reader || deviceGrants(reader.subject, pluginKey).includes(projectKey)
}

type AvatarAction = Omit<z.infer<typeof PluginRunActionParams>, 'input'> &
  z.infer<typeof toolCatalog>['tools'][number] & { createSummary?: string; statusSummary?: string }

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

/** Lists approved project actions; paired devices receive only declared reads in their grants. */
export async function listAvatarActions(host: Host, sessionId: string, reader?: PairedReader) {
  await host.whenReady('invocation')
  const selectedProject = host.options.projectId
  const reads: (AvatarAction & { readOnly: boolean })[] = []
  const actions: (AvatarAction & { readOnly: boolean })[] = []
  for (const plugin of host.getDiscovered()) {
    if (
      'error' in plugin ||
      !plugin.projectScopes?.length ||
      (selectedProject && !plugin.projectScopes.includes(selectedProject)) ||
      !plugin.generation ||
      host.activationState(plugin) !== 'approved'
    ) {
      continue
    }
    const { tools, avatarActions, avatarReadActions = [] } = plugin.manifest.contributes
    if (!tools || !avatarActions) {
      continue
    }
    const { pluginKey, generation } = plugin
    const projects = selectedProject ? [selectedProject] : plugin.projectScopes
    for (const projectKey of new Set(projects)) {
      if (!allowsProject(reader, pluginKey, projectKey)) {
        continue
      }
      try {
        const catalog = toolCatalog.parse(
          await host.invokeCommand(
            pluginKey,
            tools,
            { method: 'list', projectKey },
            reader ?? caller(sessionId, pluginKey, projectKey)
          )
        )
        for (const tool of catalog.tools) {
          if (
            avatarActions.includes(tool.name) &&
            (!reader || avatarReadActions.includes(tool.name))
          ) {
            const creation = plugin.manifest.contributes.avatarCreateActions?.find(
              ({ name }) => name === tool.name
            )
            const status = plugin.manifest.contributes.avatarStatusActions?.find(
              ({ name }) => name === tool.name
            )
            const action = {
              pluginKey,
              projectKey,
              generation,
              version: 1 as const,
              ...tool,
              readOnly: avatarReadActions.includes(tool.name),
              ...(creation === undefined ? {} : { createSummary: creation.summary }),
              ...(status === undefined ? {} : { statusSummary: status.summary })
            }
            if (action.readOnly) {
              reads.push(action)
            } else if (actions.length < 128) {
              actions.push(action)
            }
          }
        }
      } catch {
        // an unavailable project must not hide the other approved contributions
      }
    }
  }
  // declared reads must remain discoverable even when mutations fill the budget
  return [...reads, ...actions.slice(0, Math.max(0, 128 - reads.length))]
}

/** Invokes an approved project action; read-only calls require a reviewed read declaration. */
export async function runAvatarAction(
  host: Host,
  sessionId: string,
  params: z.infer<typeof PluginRunActionParams>,
  reader?: PairedReader
) {
  await host.whenReady('invocation')
  const { pluginKey, projectKey, generation, name, input, readOnly = false } = params
  const plugin = host.findValidPlugin(pluginKey)
  if (
    (host.options.projectId && host.options.projectId !== projectKey) ||
    !allowsProject(reader, pluginKey, projectKey) ||
    (reader && !readOnly) ||
    !plugin ||
    (readOnly && !plugin.manifest.contributes.avatarReadActions?.includes(name)) ||
    host.activationState(plugin) !== 'approved' ||
    !plugin.projectScopes?.includes(projectKey) ||
    !plugin.manifest.contributes.avatarActions?.includes(name) ||
    !plugin.manifest.contributes.tools
  ) {
    throw new Error('scope_denied')
  }
  if (plugin.generation !== generation) {
    throw new Error(
      'stale_generation: No action ran. Call plugins.listActions again on this same host, then retry using the newly listed action, generation and input schema. If the action is no longer listed, do not retry.'
    )
  }
  return host.invokeCommand(
    pluginKey,
    plugin.manifest.contributes.tools,
    { method: 'call', projectKey, name, input },
    reader ?? caller(sessionId, pluginKey, projectKey)
  )
}
