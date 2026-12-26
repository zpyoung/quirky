// The plugin tools a Pi chat may be shown: the declared reads of plugins granted to the chat's own
// project or folder. Listing and reading both go through the checks every plugin action goes through.

import { z } from 'zod'
import { toolResult } from '../../shared/plugins/plugin-tools'
import { answerFromToolResult } from '../pi/harness-bridge/capability-answer'
import type {
  HarnessCapabilitySource,
  HarnessCapabilitySources
} from '../pi/harness-bridge/chat-capabilities'
import { listAvatarActions, runAvatarAction } from './plugin-avatar-actions'
import { readableScopes, refusedReason, type HarnessPluginHost } from './plugin-harness-chat-scopes'
import { pluginImpactProvider } from './plugin-impact-provider'
import { pluginOwnershipSource } from './plugin-ownership-source'
import type { PluginServiceOptions } from './plugin-service-options'

/** Names an action and the version of the plugin that listed it. The project isn't in it. */
const capabilityId = z.tuple([z.string(), z.string(), z.string()])

/** What a Pi chat gets from this host: the plugins' reads, the language servers that plugins
 *  lease too, which are there whether or not a plugin is on, and whether its activity is collected. */
export function pluginHarnessSources(
  host: HarnessPluginHost & {
    options: Pick<PluginServiceOptions, 'languageServers' | 'sourceSnapshots' | 'chatTraces'>
  }
): HarnessCapabilitySources {
  const { languageServers: servers, sourceSnapshots: workspaces, chatTraces: traces } = host.options
  return {
    plugins: pluginHarnessCapabilities(host),
    impact: pluginImpactProvider(host),
    ownership: pluginOwnershipSource(host),
    ...(servers && workspaces ? { languages: { servers, workspaces } } : {}),
    ...(traces ? { traces } : {})
  }
}

export function pluginHarnessCapabilities(host: HarnessPluginHost): HarnessCapabilitySource {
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
        return { kind: 'refused', reason: refusedReason(error) }
      }
    }
  }
}
