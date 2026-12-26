import { DISMISS_REASON_CHARS } from '../../shared/fork-loops/loop-finding'
import { LOOPS_CHANNELS } from '../../shared/fork-loops/api'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { CommandHandler } from '../dispatch'
import { getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime/types'
import { formatLoopAgents } from './agent-format'
import { loopAgentRaceRequests } from './loop-agent-race-requests'

export const LOOP_AGENT_HANDLERS: Record<string, CommandHandler> = {
  'loop agents': async (context) => {
    const { client, flags, json } = context
    const loopId = getRequiredStringFlag(flags, 'loop-id')
    const response = await loopAgentRaceRequests(context).agents(loopId)
    const loop = json
      ? undefined
      : (await client.call<LoopSnapshot>(LOOPS_CHANNELS.get, { loopId })).result
    printResult(response, json, (report) =>
      formatLoopAgents(report, loopId, loop?.objective?.revision ?? 1)
    )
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
