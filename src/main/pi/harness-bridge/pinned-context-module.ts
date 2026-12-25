import type { ContextRequestReport } from '../../../shared/chat-context/chat-context'
import { PINNED_CONTEXT_CONTRACT } from '../../../shared/harness-bridge/harness-module-contracts'
import type { ChatContext } from '../../native-chat/chat-context/chat-context'
import type { EffectiveContext } from '../../native-chat/chat-context/effective-context'
import {
  defineHostModule,
  hostEvent,
  hostRequest,
  type HostHarnessModule,
  type HostModuleCall
} from './host-module'

const { requests, events } = PINNED_CONTEXT_CONTRACT

const counted = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`

/** The chat's own words for the last request. What only people may see isn't counted here: an agent
 *  can read this row. */
function requestNote(report: ContextRequestReport, context: EffectiveContext): string | null {
  const leftOut = context.entries.filter(({ reason }) => reason === 'over-budget').length
  const tooLarge = context.entries.filter(({ reason }) => reason === 'too-large').length
  const waiting = context.entries.filter(({ reason }) => reason === 'suggested').length
  const sent =
    report.copies > 0
      ? `The last request held ${counted(report.entries.length, 'pinned item')}, about ${report.parts.pinned} tokens.`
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
export function pinnedContextModule(chatContext: ChatContext): HostHarnessModule {
  const effective = (
    { scope }: HostModuleCall,
    room: { windowTokens: number | null; conversationTokens: number | null }
  ): EffectiveContext =>
    chatContext.effective({ session: scope.session, workspace: scope.workspace }, room)
  return defineHostModule(PINNED_CONTEXT_CONTRACT, {
    requests: {
      effective: hostRequest(requests.effective, (room, call) => {
        const { text, entries } = effective(call, room)
        return {
          text,
          entries: entries
            .filter(({ included }) => included)
            .map(({ id, revision }) => ({ id, revision }))
        }
      })
    },
    events: {
      'request-sent': hostEvent(events['request-sent'], (report, call) => {
        call.note(requestNote(report, effective(call, report)))
      })
    }
  })
}
