import { defineHarnessModule } from '@quirky/plugin-sdk/harness-bridge'
import { trajectoryKeyDigest } from '@quirky/plugin-sdk/trajectory-fingerprint'
import { member } from './pi-event-values'
import { PiTraceFacts } from './pi-trace-facts'
import { TraceOutbox, type TraceDeliveryStatus } from './trace-outbox'

/** What outlives a reload, so a child or an unsent fact from before it isn't lost. `facts` also
 *  outlives a pause, for the calls and children that were open when it began. */
type Capture = { open: boolean; key: string; facts: PiTraceFacts | null; outbox: TraceOutbox }

const NOT_COLLECTING = 'Activity trace: Quirky isn’t collecting'

function lossLine(lost: number): string | null {
  const facts = lost === 1 ? '1 event' : `${lost} events`
  return lost > 0 ? `Activity trace: ${facts} lost` : null
}

/** Reports what the agent does as trajectory facts. Until Quirky says that this project's activity
 *  may be collected, it reads nothing and sends nothing. */
export const trajectory = defineHarnessModule({
  id: 'trajectory',
  start(bridge) {
    const capture = bridge.keep<Capture>(() => ({
      open: false,
      key: '',
      facts: null,
      outbox: new TraceOutbox(crypto.randomUUID())
    }))
    // The Pi from before a reload answers no more, and a run can start before Quirky is back.
    capture.facts?.readFrom(bridge)
    let inTurn = false
    /** Whether some of the turn went by unobserved. */
    let missed = false
    let timesOff = 0
    let shownLost = 0
    const observing = () => (capture.open ? capture.facts : null)
    const stop = () => {
      capture.open = false
      capture.facts?.paused()
      capture.outbox.clear()
      missed ||= inTurn
    }
    /** Another key is another trace, which must share nothing with the one before. */
    const begin = (key: string, contextVersion: number | undefined) => {
      if (capture.open) {
        stop()
      }
      const epoch = crypto.randomUUID()
      const outbox = new TraceOutbox(epoch, capture.outbox.dropped)
      const facts = new PiTraceFacts(
        key,
        epoch.slice(0, 8),
        bridge,
        (fact) => outbox.add(fact),
        // An older Quirky refuses an event with a field it doesn't know.
        { withContext: contextVersion === 1 }
      )
      Object.assign(capture, { key, outbox, facts })
      return facts
    }
    const show = (status: TraceDeliveryStatus) => {
      if (status.open) {
        shownLost = status.lost
        bridge.showStatus(lossLine(status.lost))
        return
      }
      // Either permission is gone or the key was replaced, and only asking again tells which.
      stop()
      ask().catch(() => bridge.showStatus(NOT_COLLECTING))
    }
    const ask = async () => {
      const before = timesOff
      const collection = await bridge.request('collection', {})
      if (timesOff !== before) {
        return
      }
      if (!collection.open) {
        stop()
        bridge.showStatus(NOT_COLLECTING)
        return
      }
      const { fingerprintKey, contextVersion } = collection
      const known = capture.key === fingerprintKey ? capture.facts : null
      const facts = known ?? begin(fingerprintKey, contextVersion)
      if (!capture.open) {
        capture.open = true
        if (inTurn) {
          facts.runStarted(missed)
        }
      }
      bridge.showStatus(null)
      shownLost = 0
      const { outbox } = capture
      const key = trajectoryKeyDigest(fingerprintKey)
      outbox.connect(
        (batch) => bridge.request('capture', { ...batch, key }, { timeoutMs: 10_000 }),
        (status) => outbox === capture.outbox && show(status)
      )
    }
    bridge.onConnected(ask)
    bridge.onTurnedOff(() => {
      timesOff += 1
      stop()
    })
    bridge.on('agent_start', () => {
      inTurn = true
      if (capture.open) {
        capture.facts?.runStarted(missed)
      } else {
        // Permission given while the chat is open counts from the next request on.
        ask().catch(() => {})
      }
    })
    bridge.on('agent_settled', (event, context) => {
      const facts = observing()
      facts?.runSettled(event, context)
      inTurn = false
      missed = false
      const { outbox } = capture
      outbox.flush()
      if (facts && outbox.dropped > shownLost) {
        show({ open: true, lost: outbox.dropped })
      }
    })
    bridge.on('context', (event) => observing()?.conversationChosen(event))
    bridge.on('before_provider_request', (event) => observing()?.requestSending(event))
    bridge.on('message_start', (event, context) => {
      if (member(event.message, 'role') === 'assistant') {
        inTurn = true
        missed ||= !capture.open
      }
      observing()?.messageStarted(event, context)
    })
    bridge.on('message_update', (event) => observing()?.messageUpdated(event))
    bridge.on('message_end', (event) => observing()?.messageEnded(event))
    bridge.on('tool_execution_start', (event, context) => observing()?.toolStarted(event, context))
    bridge.on('tool_execution_update', (event) => observing()?.toolProgressed(event))
    bridge.on('tool_execution_end', (event, context) => observing()?.toolEnded(event, context))
    bridge.on('session_tree', () => observing()?.branchMoved())
    bridge.on('session_compact', (event, context) => observing()?.compacted(event, context))
    bridge.on('session_compact_failed', (event, context) =>
      observing()?.compactionFailed(event, context)
    )
  }
})
