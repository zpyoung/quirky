import { DISMISS_REASON_CHARS } from '../../shared/fork-loops/loop-finding'
import type { CommandHandler } from '../dispatch'
import { getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime/types'
import { formatLoopAgents } from './agent-format'
import { loopAgentRaceRequests } from './loop-agent-race-requests'

export const LOOP_AGENT_HANDLERS: Record<string, CommandHandler> = {
  'loop agents': async (context) => {
    const loopId = getRequiredStringFlag(context.flags, 'loop-id')
    const response = await loopAgentRaceRequests(context).agents(loopId)
    printResult(response, context.json, (report) => formatLoopAgents(report, loopId))
  },
  'loop dismiss-finding': async (context) => {
    const { flags, json } = context
    const loopId = getRequiredStringFlag(flags, 'loop-id')
    const findingId = getRequiredStringFlag(flags, 'finding-id')
    const reason = getRequiredStringFlag(flags, 'reason').trim()
    if (reason === '' || reason.length > DISMISS_REASON_CHARS) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--reason must say why, in at most ${DISMISS_REASON_CHARS} characters`
      )
    }
    const response = await loopAgentRaceRequests(context).dismissFinding({
      loopId,
      findingId,
      reason
    })
    printResult(response, json, ({ summary }) =>
      [
        `Dismissed finding ${findingId}.`,
        summary.openFindings === 0
          ? 'The critic has no other open findings.'
          : `Still open: ${summary.openFindings}. See them with: quirky loop agents ${loopId}`
      ].join(' ')
    )
  }
}
