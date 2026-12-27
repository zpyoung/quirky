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
import {
  agentManifestResult,
  type AgentManifestResult
} from '../../shared/harness-bridge/harness-module-contracts'
import { withTimeout } from '../../shared/promise-timeout-fallback'
import { folderWorkspaceKey } from '../../shared/workspace-scope'
import { approvedCatalog, holdsProjectGrant } from './plugin-project-scopes'
import type { PluginService } from './plugin-service'
import { pluginImpactProvider } from './plugin-impact-provider'
import { pluginOwnershipSource } from './plugin-ownership-source'
import type { PluginServiceOptions } from './plugin-service-options'

/** Names an action and the version of the plugin that listed it. The project isn't in it. */
const capabilityId = z.tuple([z.string(), z.string(), z.string()])

/** What a Pi chat gets from this host: the plugins' reads, the language servers that plugins
 *  lease too, which are there whether or not a plugin is on, and whether its activity is collected. */
const MANIFEST_PROVIDER = 'quirky.project-resources'
const MANIFEST_TIMEOUT_MS = 5_000
/** The shape a governed provider answers in: a checked {ok, value} envelope, never bare. */
const manifestAnswerSchema = z.object({
  ok: z.literal(true),
  value: z.object({
    manifest: z.object({
      unresolved: z.array(z.object({ resourceId: z.string(), reason: z.string() }))
    }),
    agentManifest: z.array(z.unknown()),
    checkedAt: z.number().optional()
  })
})
const unavailable = (): AgentManifestResult => ({ status: 'unavailable' })
const denied = (): AgentManifestResult => ({ status: 'denied' })

/** The chat's agent-facing manifest from Project Resources, resolved fresh per ask. Every
 *  failure — plugin off, not granted, workspace unknown, older plugin — is explicit. */
async function agentManifestOf(
  host: HarnessPluginHost & Pick<PluginService, 'providers'>,
  chat: { workspace: string; workspaceKind: string; session: string }
): Promise<AgentManifestResult> {
  let projectKey: string | null = null
  try {
    await host.whenReady('invocation')
    const plugin = host.findValidPlugin(MANIFEST_PROVIDER)
    const identities = await host.options.projectCatalog?.()
    if (!plugin || !identities || host.activationState(plugin) !== 'approved') {
      return unavailable()
    }
    projectKey =
      (plugin.projectScopes ?? []).find((key) => {
        if (!holdsProjectGrant(plugin, key, host.options.projectGrants)) {
          return false
        }
        const { folders, worktrees } = approvedCatalog(identities, [key])
        return chat.workspaceKind === 'folder'
          ? folders.some(({ id }) => folderWorkspaceKey(id) === chat.workspace)
          : worktrees.some(({ id }) => id === chat.workspace)
      }) ?? null
    if (!projectKey) {
      return unavailable()
    }
    const answer = await withTimeout(
      host.providers.read(
        {
          pluginKey: MANIFEST_PROVIDER,
          workspace: chat.workspace,
          name: 'agentManifest',
          version: 1,
          input: { workspaceId: chat.workspace, taskId: chat.session }
        },
        { kind: 'desktop', subject: 'pi-bolt' }
      ),
      MANIFEST_TIMEOUT_MS,
      null
    )
    if (!answer?.available) {
      // The provider is licensed, approved and granted for this chat, so a failed
      // first read is a refusal to verify, never an absence to fall back from.
      return denied()
    }
    // A governed provider that answered nonsense has not verified anything.
    const decoded = manifestAnswerSchema.safeParse(answer.result)
    if (!decoded.success) {
      return denied()
    }
    const result = decoded.data.value
    return agentManifestResult.parse({
      status: 'available',
      items: result.agentManifest,
      unresolved: result.manifest.unresolved,
      checkedAt: result.checkedAt ?? 0
    })
  } catch {
    return projectKey ? denied() : unavailable()
  }
}

export function pluginHarnessSources(
  host: HarnessPluginHost &
    Pick<PluginService, 'providers'> & {
      options: Pick<PluginServiceOptions, 'languageServers' | 'sourceSnapshots' | 'chatTraces'>
    }
): HarnessCapabilitySources {
  const { languageServers: servers, sourceSnapshots: workspaces, chatTraces: traces } = host.options
  return {
    plugins: pluginHarnessCapabilities(host),
    agentManifest: (chat) => agentManifestOf(host, chat),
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
