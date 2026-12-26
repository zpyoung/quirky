import {
  OWNERSHIP_ACTIONS,
  OWNERSHIP_READS,
  type OwnershipAction,
  type OwnershipSource
} from '../native-chat/change-ownership/ownership-source'
import { askChatPlugin, chatPluginStanding } from './plugin-chat-provider'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { HarnessPluginHost } from './plugin-harness-chat-scopes'

type Manifest = ValidDiscoveredPlugin['manifest']

/** Answers can hold a chat's work open, so no other plugin may give them by declaring the names. */
const isOwnership = ({ publisher, id }: Manifest): boolean =>
  publisher === 'quirky' && id === 'ownership'

/** Versions before 1.1.0 didn't let a chat ask. */
const isOpenToChats = ({ contributes }: Manifest): boolean =>
  OWNERSHIP_ACTIONS.every((action) => contributes.avatarActions?.includes(action)) &&
  OWNERSHIP_READS.every((action) => contributes.avatarReadActions?.includes(action))

const READS: ReadonlySet<OwnershipAction> = new Set(OWNERSHIP_READS)

export function pluginOwnershipSource(host: HarnessPluginHost): OwnershipSource {
  return {
    standing: async (chat) => {
      const found = await chatPluginStanding(host, chat, { answers: isOwnership, isOpenToChats })
      return found.status === 'unavailable'
        ? found
        : {
            status: 'ready',
            plugin: {
              pluginKey: found.first.plugin.pluginKey,
              generation: found.first.generation,
              projectKey: found.first.projectKey
            }
          }
    },
    call: (chat, plugin, action, input) =>
      askChatPlugin(host, chat, plugin, action, input, READS.has(action))
  }
}
