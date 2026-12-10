import { avatarFloorPaneKey } from '../../shared/avatar/avatar-floor-pane-key'
import { parseHoldKey } from '../../shared/avatar/avatar-hold-keys'
import { purgeStructuredClaudeTranscripts } from '../ai-vault/structured-claude-transcript-purge'
import { getAvatarHold } from '../avatar/avatar-hold'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { BOT_ASK_REQUEST_ID_PREFIX } from './bot-asks'

/** The caller has suspended new turns and revoked the channel role before entering this purge. */
export async function purgeBotChannelSession(
  runtime: QuirkyRuntimeService,
  sessionId: string
): Promise<void> {
  await runtime.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  const hold = getAvatarHold()
  if (!host || !hold) {
    throw new Error('The host chat or attention store is unavailable for purge.')
  }
  const paneKey = avatarFloorPaneKey(sessionId)
  await host.purgeConversation(sessionId, async () => {
    const askIds = runtime.getAskServices().registry.purgeAsks({ paneKey })
    hold.purgeItems((item) => {
      const key = parseHoldKey(item.source.originalHoldKey ?? item.holdKey)
      if (key?.kind === 'chat-prompt') {
        return key.sessionId === sessionId
      }
      return (
        (key?.kind === 'approval' || key?.kind === 'ask') &&
        (item.origin?.paneKey === paneKey || askIds.has(key.askId))
      )
    })
    await purgeStructuredClaudeTranscripts(host.deps.store, sessionId)
  })
}

export function purgeBotChannelItemAsks(runtime: QuirkyRuntimeService, itemId: string): void {
  const hold = getAvatarHold()
  if (!hold) {
    throw new Error('The host attention store is unavailable for purge.')
  }
  const askIds = runtime.getAskServices().registry.purgeAsks({
    requestIdPrefix: `${BOT_ASK_REQUEST_ID_PREFIX}${itemId}:`
  })
  hold.purgeItems((item) => {
    const key = parseHoldKey(item.source.originalHoldKey ?? item.holdKey)
    return key?.kind === 'ask' && (item.source.botItemId === itemId || askIds.has(key.askId))
  })
}
