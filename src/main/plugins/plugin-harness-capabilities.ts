// The plugin tools a Pi chat may be shown: the declared reads of plugins granted to the chat's own
// project or folder. Listing and reading both go through the checks every plugin action goes through.

import { z } from 'zod'
import type { InvokeAnswer } from '../../shared/harness-bridge/tool-selection-contract'
import { toolResult } from '../../shared/plugins/plugin-tools'
import { folderWorkspaceKey } from '../../shared/workspace-scope'
import { answerFromToolResult } from '../pi/harness-bridge/capability-answer'
import type {
  HarnessCapabilitySource,
  HarnessCapabilitySources,
  HarnessChat
} from '../pi/harness-bridge/chat-capabilities'
import { listAvatarActions, runAvatarAction, type PluginActionHost } from './plugin-avatar-actions'
import { approvedCatalog } from './plugin-project-scopes'
import type { PluginServiceOptions } from './plugin-service-options'

type Host = Omit<PluginActionHost, 'options'> & {
  options: Pick<PluginServiceOptions, 'projectId' | 'projectCatalog'>
}

/** Names an action and the version of the plugin that listed it. The project isn't in it. */
const capabilityId = z.tuple([z.string(), z.string(), z.string()])

/** The granted project or folder the chat's workspace belongs to now, for each plugin that reads. */
async function readableScopes(
  host: Host,
  { workspace, workspaceKind }: HarnessChat
): Promise<Map<string, string>> {
  await host.whenReady('invocation')
  const scopes = new Map<string, string>()
  const identities = await host.options.projectCatalog?.()
  if (!identities) {
    return scopes
  }
  for (const plugin of host.getDiscovered()) {
    if (
      'error' in plugin ||
      !plugin.manifest.contributes.avatarReadActions?.length ||
      host.activationState(plugin) !== 'approved'
    ) {
      continue
    }
    const scope = plugin.projectScopes?.find((key) => {
      const { folders, worktrees } = approvedCatalog(identities, [key])
      return workspaceKind === 'folder'
        ? folders.some(({ id }) => folderWorkspaceKey(id) === workspace)
        : worktrees.some(({ id }) => id === workspace)
    })
    if (scope) {
      scopes.set(plugin.pluginKey, scope)
    }
  }
  return scopes
}

function refusal(error: unknown): InvokeAnswer {
  const reason = error instanceof Error ? error.message : ''
  if (/^stale_generation\b|generation is no longer available/.test(reason)) {
    return { kind: 'refused', reason: 'changed' }
  }
  if (/^scope_denied\b|is not enabled$/.test(reason)) {
    return { kind: 'refused', reason: 'not-granted' }
  }
  console.warn('[plugin-harness-capabilities] a plugin could not answer a chat', error)
  return { kind: 'refused', reason: 'failed' }
}

/** What a Pi chat gets from this host: the plugins' reads, the language servers that plugins
 *  lease too, which are there whether or not a plugin is on, and whether its activity is collected. */
export function pluginHarnessSources(
  host: Host & {
    options: Pick<PluginServiceOptions, 'languageServers' | 'sourceSnapshots' | 'chatTraces'>
  }
): HarnessCapabilitySources {
  const { languageServers: servers, sourceSnapshots: workspaces, chatTraces: traces } = host.options
  return {
    plugins: pluginHarnessCapabilities(host),
    ...(servers && workspaces ? { languages: { servers, workspaces } } : {}),
    ...(traces ? { traces } : {})
  }
}

export function pluginHarnessCapabilities(host: Host): HarnessCapabilitySource {
  return {
    findable: async (chat) => (await readableScopes(host, chat)).size > 0,
    list: async (chat) => {
      const scopes = await readableScopes(host, chat)
      const listed = await Promise.all(
        [...new Set(scopes.values())].map((scope) =>
          listAvatarActions(host, chat.session, undefined, scope)
        )
      )
      const actions = listed
        .flat()
        .filter(({ pluginKey, projectKey }) => scopes.get(pluginKey) === projectKey)
      return {
        capabilities: actions.map(
          ({ pluginKey, generation, name, description, inputSchema, readOnly }) => ({
            id: JSON.stringify([pluginKey, generation, name]),
            group: pluginKey.slice(pluginKey.indexOf('.') + 1),
            name,
            description,
            inputSchema,
            access: readOnly ? ('read' as const) : ('write' as const)
          })
        ),
        // Each of these declares reads, so one that listed none didn't answer.
        complete: [...scopes.keys()].every((key) =>
          actions.some(({ pluginKey, readOnly }) => pluginKey === key && readOnly)
        )
      }
    },
    read: async (chat, id, input) => {
      const [pluginKey, generation, name] = capabilityId.parse(JSON.parse(id))
      const projectKey = (await readableScopes(host, chat)).get(pluginKey)
      if (!projectKey) {
        return { kind: 'refused', reason: 'not-granted' }
      }
      try {
        const answer = await runAvatarAction(host, chat.session, {
          version: 1,
          pluginKey,
          projectKey,
          generation,
          name,
          input: z.record(z.string(), z.json()).parse(input),
          readOnly: true
        })
        return answerFromToolResult(toolResult.parse(answer))
      } catch (error) {
        return refusal(error)
      }
    }
  }
}
