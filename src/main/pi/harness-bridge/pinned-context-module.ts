import type { ContextRequestReport } from '../../../shared/chat-context/chat-context'
import { PINNED_CONTEXT_CONTRACT } from '../../../shared/harness-bridge/harness-module-contracts'
import type { ChatContext } from '../../native-chat/chat-context/chat-context'
import type {
  EffectiveContext,
  KnowledgeCandidate
} from '../../native-chat/chat-context/effective-context'
import type { AgentManifestResult } from '../../../shared/harness-bridge/harness-module-contracts'
import { KNOWLEDGE_ID_PREFIX } from '../../../shared/project-knowledge/project-knowledge'
import {
  defineHostModule,
  hostEvent,
  hostRequest,
  type HostHarnessModule,
  type HostModuleCall
} from './host-module'

const { requests, events } = PINNED_CONTEXT_CONTRACT

const counted = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`

/** The chat's own words for the last request. What only people may see isn't counted here: an agent
 *  can read this row. */
function requestNote(report: ContextRequestReport, context: EffectiveContext): string | null {
  const leftOut = context.entries.filter(({ reason }) => reason === 'over-budget').length
  const tooLarge = context.entries.filter(({ reason }) => reason === 'too-large').length
  const waiting = context.entries.filter(({ reason }) => reason === 'suggested').length
  const learned = report.entries.filter(({ id }) => id.startsWith(KNOWLEDGE_ID_PREFIX)).length
  const pinned = report.entries.length - learned
  const held = [
    ...(pinned > 0 || learned === 0 ? [counted(pinned, 'pinned item')] : []),
    ...(learned > 0 ? [`${counted(learned, 'item')} of project knowledge`] : [])
  ].join(' and ')
  const sent =
    report.copies > 0
      ? `The last request held ${held}, about ${report.parts.pinned} tokens.`
      : 'The last request held no pinned items.'
  const quiet = report.copies === 0 && context.text === null && waiting + tooLarge === 0
  return quiet
    ? null
    : [
        sent,
        ...(report.stale ? ['Quirky couldn’t be asked, so they may be out of date.'] : []),
        ...(leftOut > 0 ? [`${counted(leftOut, 'item')} left out to save room.`] : []),
        ...(tooLarge > 0 ? [`${counted(tooLarge, 'required resource')} too large to send.`] : []),
        ...(waiting > 0 ? [`${counted(waiting, 'suggestion')} from the agent not sent.`] : [])
      ].join(' ')
}

/** Hands the extension each request's text, and keeps what it found in the request. */
export function pinnedContextModule(
  chatContext: ChatContext,
  manifestSource?: (call: HostModuleCall) => Promise<AgentManifestResult>
): HostHarnessModule {
  const effective = (
    { scope }: HostModuleCall,
    room: { windowTokens: number | null; conversationTokens: number | null },
    knowledge: readonly KnowledgeCandidate[] = []
  ): EffectiveContext =>
    chatContext.effective({ session: scope.session, workspace: scope.workspace }, room, knowledge)
  return defineHostModule(PINNED_CONTEXT_CONTRACT, {
    requests: {
      manifest: hostRequest(requests.manifest, async (_params, call) => {
        if (!manifestSource) {
          return { status: 'unavailable' as const }
        }
        try {
          return await manifestSource(call)
        } catch {
          return { status: 'denied' as const }
        }
      }),
      effective: hostRequest(requests.effective, async (room, call) => {
        const selected = (await call.knowledge?.selected()) ?? []
        const { text, entries, knowledge } = effective(call, room, selected)
        return {
          text,
          entries: [...entries.filter(({ included }) => included), ...knowledge].map(
            ({ id, revision }) => ({ id, revision })
          )
        }
      })
    },
    events: {
      'request-sent': hostEvent(events['request-sent'], (report, call) => {
        call.note(requestNote(report, effective(call, report)))
      }),
      manifest: hostEvent(events.manifest, (answer, call) => {
        // Only permitted items are named here: this row is readable by the agent.
        // Unavailable is silent: no provider is licensed for this chat, so there is
        // no missing-resources state to report.
        call.note(
          answer.status === 'available'
            ? answer.unresolved.length > 0
              ? `Agent resources: ${counted(answer.items.length, 'offered', 'offered')} and ${counted(answer.unresolved.length, 'required input')} unresolved.`
              : null
            : answer.status === 'denied'
              ? 'Agent resources are unavailable: Project Resources did not answer.'
              : null
        )
      })
    }
  })
}
