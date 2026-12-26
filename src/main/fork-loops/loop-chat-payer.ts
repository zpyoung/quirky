import type { ChatPayer } from '../native-chat/chat-payer'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { findLoopNestedWork } from '../runtime/rpc/methods/fork-loops/service-binding'
import { noteStarted } from './loop-direct-starts'
import { nestedRefusalText } from './loop-nested-admission'
import { chatAddress, replacingChatOrigin } from './loop-nested-start'

/** What chats on this host ask of the loop that pays for them. */
export function loopChatPayer(runtime: QuirkyRuntimeService): ChatPayer {
  const loops = () => findLoopNestedWork(runtime)
  return {
    read: async (sessionId) => loops()?.readChat(sessionId),
    refusal: (sessionId) => loops()?.correctionRefusal(sessionId) ?? null,

    async startRefusal(sessionId) {
      try {
        await loops()?.readChat(sessionId)
        const refusal = loops()?.chatRefusal(sessionId)
        return refusal ? nestedRefusalText(refusal, false) : null
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        return `Loops can't be read, so no other agent starts for this chat: ${detail}`
      }
    },

    async replacedBy({ sessionId, location, provider: agent, options }, successorId) {
      const work = loops()
      const cause = work?.causeOf({
        kind: 'desktop',
        paneKey: null,
        terminalHandle: null,
        chatSessionId: sessionId
      })
      const origin = replacingChatOrigin(successorId)
      const model = options?.model ?? null
      const admission = cause && (await work?.begin({ origin, agent, model, cause }))
      if (admission?.status !== 'paid') {
        return null
      }
      const { run } = admission
      return {
        started: () => noteStarted(run, chatAddress(successorId, location.workspaceId)),
        notStarted: () => run.notStarted()
      }
    }
  }
}
