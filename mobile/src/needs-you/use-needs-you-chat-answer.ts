import { useCallback, useEffect } from 'react'
import { holdKeyOf } from '../../../src/shared/avatar/avatar-hold-keys'
import type { RpcClient } from '../transport/rpc-client'
import { needsYouHostFeedFor } from './needs-you-host-feed'
import { answerNeedsYouItem, type NeedsYouAnswer } from './needs-you-operations'

type ChatAnswerTarget = { itemId: string; expectedRevision: number }
export type NeedsYouChatAnswer = (
  target: ChatAnswerTarget,
  answer: NeedsYouAnswer
) => Promise<'accepted' | 'rejected'>

/** The same host/client and exact journal revision as the card that rendered the reply controls. */
export function useNeedsYouChatAnswer(
  client: RpcClient | null,
  enabled: boolean,
  sessionId: string | null,
  epoch: string | null,
  onError: (message: string) => void
): NeedsYouChatAnswer | null {
  const feed = enabled && client ? needsYouHostFeedFor(client) : null
  useEffect(() => feed?.subscribe(() => {}), [feed])

  const send = useCallback(
    async ({ itemId, expectedRevision }: ChatAnswerTarget, answer: NeedsYouAnswer) => {
      const state = feed?.getState()
      if (
        !client ||
        !sessionId ||
        !epoch ||
        state?.connection !== 'connected' ||
        state.support !== 'ledger' ||
        !state.loaded ||
        !state.chatPrompts
      ) {
        onError('Needs you is still syncing with this host. Try again when it reconnects.')
        return 'rejected' as const
      }
      const holdKey = holdKeyOf({ kind: 'chat-prompt', sessionId, promptId: itemId })
      const waiting = state.items.find(
        (item) =>
          item.kind === 'chat-prompt' &&
          item.holdKey === holdKey &&
          item.source.chatPrompt?.epoch === epoch &&
          item.source.chatPrompt.revision === expectedRevision
      )
      if (!waiting) {
        onError('That request is no longer waiting, or its update has not arrived yet.')
        return 'rejected' as const
      }
      const result = await answerNeedsYouItem(client, waiting.id, answer)
      if (result.kind === 'done') {
        return 'accepted' as const
      }
      onError(
        result.kind === 'failed'
          ? result.message
          : result.kind === 'already-resolved'
            ? 'That request was already answered or withdrawn.'
            : 'This host could not take the answer in Needs you.'
      )
      return 'rejected' as const
    },
    [client, epoch, feed, onError, sessionId]
  )
  return enabled ? send : null
}
