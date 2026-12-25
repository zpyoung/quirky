import { defineHarnessModule } from '@quirky/plugin-sdk/harness-bridge'
import { member } from './pi-event-values'
import { piRequestUsage } from './pi-usage'

const MESSAGE_TYPE = 'quirky-check-correction'
// Reading the workspace again can take a while in a large repository.
const DECIDE_TIMEOUT_MS = 25_000

const isCorrection = (message: object): boolean => member(message, 'customType') === MESSAGE_TYPE

/** The first message after `index` that a person or the model wrote. */
function answeredBy(messages: readonly object[], index: number): unknown {
  return messages
    .slice(index + 1)
    .map((message) => member(message, 'role'))
    .find((role) => role === 'user' || role === 'assistant')
}

/** Lets the agent correct a failed check once before a run ends. Quirky decides whether it may, so
 *  a hook that fires twice, a reload or a lost answer can't start another. */
export const checkCorrection = defineHarnessModule({
  id: 'check-correction',
  start(bridge) {
    const own = bridge.keep<{ offered: string | null; costMicros: number | null }>(() => ({
      offered: null,
      costMicros: null
    }))
    const settle = (event: 'started' | 'withdrawn') => {
      if (own.offered !== null) {
        bridge.report(event, { operationId: own.offered })
        own.offered = null
      }
    }

    bridge.on('before_agent_start', () => {
      own.costMicros = null
    })
    bridge.on('message_end', ({ message }) => {
      const { cost } = piRequestUsage(message, 'finished')
      if (member(message, 'role') === 'assistant' && 'micros' in cost) {
        own.costMicros = (own.costMicros ?? 0) + Number(cost.micros)
      }
    })
    bridge.hook('agent_before_settle', async (event, { messageWaiting }) => {
      if (event.continue || event.outcome !== 'completed') {
        return undefined
      }
      const decision = await bridge.request(
        'decide',
        { costMicros: own.costMicros },
        { timeoutMs: DECIDE_TIMEOUT_MS }
      )
      if (decision.action === 'finish') {
        return undefined
      }
      const { operationId, message: content } = decision
      own.offered = operationId
      if (messageWaiting()) {
        settle('withdrawn')
        return undefined
      }
      bridge.showStatus('Correcting a failed check')
      const correction = {
        type: 'custom_message',
        customType: MESSAGE_TYPE,
        content,
        display: true,
        details: { operationId }
      }
      return { entries: [...event.entries, correction], continue: true }
    })
    // Pi keeps the message even when a stop or a message of the person came first. Theirs counts.
    bridge.hook('context', ({ messages }) => {
      const kept = messages.filter(
        (message, index) => !isCorrection(message) || answeredBy(messages, index) !== 'user'
      )
      if (kept.some((message, index) => isCorrection(message) && !answeredBy(kept, index))) {
        settle('started')
      }
      return kept.length === messages.length ? undefined : { messages: kept }
    })
    bridge.on('agent_settled', () => {
      settle('withdrawn')
      bridge.showStatus(null)
    })
    bridge.onTurnedOff(() => {
      own.offered = null
    })
  }
})
