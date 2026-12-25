import { defineHarnessModule, type PiHookContext } from '@quirky/plugin-sdk/harness-bridge'
import { member, text } from './pi-event-values'
import { piRequestUsage } from './pi-usage'

const MESSAGE_TYPE = 'quirky-check-correction'
// Pi saves this even when a stop or a message of the person comes first, and it stays when this
// module is off, so the correction itself takes its place only while the agent works on it.
const NOTE = 'Quirky offered an automatic correction here. This note asks for nothing.'
// Reading the workspace again can take a while in a large repository.
const DECIDE_TIMEOUT_MS = 25_000
// Fits one message to Quirky. A request that makes more calls than this has long hit a limit.
const CALLS_SENT = 1000

const isCorrection = (message: object): boolean => member(message, 'customType') === MESSAGE_TYPE
const isAnswer = (message: unknown): message is object => member(message, 'role') === 'assistant'

/** Zero when Pi doesn't know the price. */
function costOf(message: object): number {
  const { cost } = piRequestUsage(message, 'finished')
  return 'micros' in cost ? Number(cost.micros) : 0
}

/** The first message after `index` that a person or the model wrote. */
function answeredBy(messages: readonly object[], index: number): unknown {
  return messages
    .slice(index + 1)
    .map((message) => member(message, 'role'))
    .find((role) => role === 'user' || role === 'assistant')
}

/** What each model call Pi saved cost, for the calls whose price it knows. */
function pricedCalls(session: PiHookContext['sessionManager'] | undefined) {
  return (session?.getEntries() ?? [])
    .flatMap((entry) => {
      const message = member(entry, 'message')
      const at = Date.parse(text(member(entry, 'timestamp')) ?? '')
      const costMicros = isAnswer(message) ? costOf(message) : 0
      return costMicros > 0 && at >= 0 ? [{ at, costMicros }] : []
    })
    .slice(-CALLS_SENT)
}

type Correction = {
  operationId: string
  message: string
  until: number
  costMicros: number
  /** Whether Pi's saved chat holds the message, not the note. */
  isSaved: boolean
}
type Corrections = {
  /** One Quirky allowed that the model wasn't sent yet. */
  offered: Correction | null
  /** The one the agent works on now. */
  running: Correction | null
}

/** Lets the agent correct a failed check once before a run ends. Quirky decides whether it may, so
 *  a hook that fires twice, a reload or a lost answer can't start another. */
export const checkCorrection = defineHarnessModule({
  id: 'check-correction',
  start(bridge) {
    const own = bridge.keep<Corrections>(() => ({ offered: null, running: null }))
    let session: PiHookContext['sessionManager'] | undefined
    const settle = (state: 'started' | 'overtaken' | 'not-continued') => {
      if (own.offered) {
        bridge.report('progress', { operationId: own.offered.operationId, state })
        own.running = state === 'started' ? own.offered : null
        own.offered = null
      }
    }

    bridge.on('message_end', ({ message }, { sessionManager }) => {
      session = sessionManager
      if (own.running && isAnswer(message)) {
        own.running.costMicros -= costOf(message)
      } else if (member(message, 'role') === 'user') {
        // From here on the agent works for a message, which no correction's limit may cut short.
        own.running = null
      }
    })
    // Later requests need what the model answered, whether or not this module is on by then.
    bridge.hook('turn_end', ({ entries, outcome }) => {
      const { running } = own
      const target = session?.getEntries().findLast(isCorrection)
      if (!running || running.isSaved || !target || outcome !== 'completed') {
        return undefined
      }
      running.isSaved = true
      const replacement = { content: running.message }
      return {
        entries: [...entries, { type: 'context_edit', targetId: target.id, replacement }]
      }
    })
    // A call that is under way ends first, so no edit or check is cut in half.
    bridge.on('turn_end', ({ toolResults }, context) => {
      const { running } = own
      if (!running || toolResults.length === 0 || context.hasPendingMessages?.()) {
        return
      }
      const isLate = Date.now() >= running.until
      if (isLate || running.costMicros <= 0) {
        const state = isLate ? 'time-limit' : 'cost-limit'
        bridge.report('progress', { operationId: running.operationId, state })
        own.running = null
        context.abort?.()
      }
    })
    bridge.hook('agent_before_settle', async (event, { messageWaiting }) => {
      if (event.continue || event.outcome !== 'completed') {
        return undefined
      }
      const decision = await bridge.request(
        'decide',
        { calls: pricedCalls(session) },
        { timeoutMs: DECIDE_TIMEOUT_MS }
      )
      if (decision.action === 'finish') {
        return undefined
      }
      const { operationId, message, budget } = decision
      const { workMs, costMicros } = budget
      const until = Date.now() + workMs
      own.offered = { operationId, message, until, costMicros, isSaved: false }
      if (messageWaiting()) {
        settle('overtaken')
        return undefined
      }
      bridge.showStatus('Correcting a failed check')
      const correction = {
        type: 'custom_message',
        customType: MESSAGE_TYPE,
        content: NOTE,
        display: true,
        details: { operationId }
      }
      return { entries: [...event.entries, correction], continue: true }
    })
    bridge.hook('context', ({ messages }) => {
      const last = messages.findLastIndex(isCorrection)
      const next = last === -1 ? 'assistant' : answeredBy(messages, last)
      if (next !== 'assistant') {
        settle(next === 'user' ? 'overtaken' : 'started')
      }
      const { running } = own
      return running && !running.isSaved && last !== -1
        ? { messages: messages.with(last, { ...messages[last], content: running.message }) }
        : undefined
    })
    bridge.on('agent_settled', (_event, context) => {
      settle(context.hasPendingMessages?.() ? 'overtaken' : 'not-continued')
      own.running = null
      bridge.showStatus(null)
    })
    bridge.onTurnedOff(() => {
      own.offered = null
      own.running = null
    })
  }
})
