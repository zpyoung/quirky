// Finds the plugin that can answer a Pi chat what depends on a change, from the manifests of the
// plugins the chat is granted, and asks it through the checks every plugin action goes through.

import { z } from 'zod'
import { toolResult } from '../../shared/plugins/plugin-tools'
import type { HarnessChat } from '../pi/harness-bridge/chat-capabilities'
import {
  IMPACT_QUESTIONS,
  type ImpactOperation,
  type ImpactProviderSource,
  type ImpactStanding
} from '../pi/harness-bridge/impact-provider'
import { runAvatarAction } from './plugin-avatar-actions'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { readableScopes, refusedReason, type HarnessPluginHost } from './plugin-harness-chat-scopes'

type Manifest = ValidDiscoveredPlugin['manifest']

const QUESTION_VERSION = 1
const NEEDED: readonly ImpactOperation[] = ['index_status', 'read_module', ...IMPACT_QUESTIONS]
const CHANGES_THE_INDEX: ReadonlySet<ImpactOperation> = new Set(['refresh_index', 'cancel_refresh'])

function answersImpact({ contributes: { provides = [] } }: Manifest): boolean {
  return IMPACT_QUESTIONS.every((question) =>
    provides.some(({ name, version }) => name === question && version === QUESTION_VERSION)
  )
}

/** Whether chats may ask it at all, which versions before 1.1.0 didn't allow. */
function isOpenToChats({ contributes }: Manifest): boolean {
  const { avatarActions = [], avatarReadActions = [] } = contributes
  return (
    avatarActions.includes('refresh_index') &&
    NEEDED.every((operation) => avatarReadActions.includes(operation))
  )
}

async function standing(host: HarnessPluginHost, chat: HarnessChat): Promise<ImpactStanding> {
  const scopes = await readableScopes(host, chat)
  const discovered = host.getDiscovered()
  const ready = discovered
    .flatMap((plugin) =>
      'error' in plugin || !answersImpact(plugin.manifest) || !isOpenToChats(plugin.manifest)
        ? []
        : [{ plugin, projectKey: scopes.get(plugin.pluginKey) }]
    )
    .toSorted((a, b) => (a.plugin.pluginKey < b.plugin.pluginKey ? -1 : 1))
  const usable = ready.flatMap(({ plugin, projectKey }) =>
    projectKey && plugin.generation ? [{ plugin, projectKey, generation: plugin.generation }] : []
  )
  const [first, ...others] = usable
  if (first) {
    const { plugin, projectKey, generation } = first
    const { name, contributes } = plugin.manifest
    const reads = contributes.avatarReadActions ?? []
    return {
      status: 'ready',
      provider: {
        pluginKey: plugin.pluginKey,
        name,
        generation,
        projectKey,
        offers: (contributes.provides ?? [])
          .map((provided) => provided.name)
          .filter(
            (offer) => reads.includes(offer) && !IMPACT_QUESTIONS.some((one) => one === offer)
          ),
        others: others.map((other) => other.plugin.pluginKey)
      }
    }
  }
  if (ready.some(({ plugin }) => host.activationState(plugin) === 'approved')) {
    return { status: 'unavailable', reason: 'not-granted' }
  }
  if (ready.length > 0) {
    return { status: 'unavailable', reason: 'not-enabled' }
  }
  const manifests = discovered.flatMap((plugin) =>
    'error' in plugin ? (plugin.needsProjectGrants?.manifest ?? []) : plugin.manifest
  )
  const known = manifests.filter(answersImpact)
  return {
    status: 'unavailable',
    reason: known.some(isOpenToChats)
      ? 'not-granted'
      : known.length > 0
        ? 'outdated'
        : 'no-provider'
  }
}

export function pluginImpactProvider(host: HarnessPluginHost): ImpactProviderSource {
  return {
    standing: (chat) => standing(host, chat),
    call: async (chat, { pluginKey, generation, projectKey }, operation, input) => {
      if ((await readableScopes(host, chat)).get(pluginKey) !== projectKey) {
        return { status: 'gone', reason: 'not-granted' }
      }
      try {
        const answer = toolResult.parse(
          await runAvatarAction(host, chat.session, {
            version: 1,
            pluginKey,
            projectKey,
            generation,
            name: operation,
            input: z.record(z.string(), z.json()).parse(input),
            readOnly: !CHANGES_THE_INDEX.has(operation)
          })
        )
        return answer.ok
          ? { status: 'ok', value: answer.value }
          : { status: 'failed', code: answer.code }
      } catch (error) {
        const reason = refusedReason(error)
        return reason === 'failed'
          ? { status: 'failed', code: 'plugin_failed' }
          : { status: 'gone', reason }
      }
    }
  }
}
