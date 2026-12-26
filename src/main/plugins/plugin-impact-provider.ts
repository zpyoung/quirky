// The plugin that can answer a Pi chat what depends on a change.

import type { HarnessChat } from '../pi/harness-bridge/chat-capabilities'
import {
  IMPACT_QUESTIONS,
  type ImpactOperation,
  type ImpactProviderSource,
  type ImpactStanding
} from '../pi/harness-bridge/impact-provider'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { askChatPlugin, chatPluginStanding } from './plugin-chat-provider'
import type { HarnessPluginHost } from './plugin-harness-chat-scopes'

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
  const found = await chatPluginStanding(host, chat, { answers: answersImpact, isOpenToChats })
  if (found.status === 'unavailable') {
    return found
  }
  const { plugin, projectKey, generation } = found.first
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
        .filter((offer) => reads.includes(offer) && !IMPACT_QUESTIONS.some((one) => one === offer)),
      others: found.others.map((other) => other.plugin.pluginKey)
    }
  }
}

export function pluginImpactProvider(host: HarnessPluginHost): ImpactProviderSource {
  return {
    standing: (chat) => standing(host, chat),
    call: (chat, provider, operation, input) =>
      askChatPlugin(host, chat, provider, operation, input, !CHANGES_THE_INDEX.has(operation))
  }
}
