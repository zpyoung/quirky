import { defineHarnessModule } from '@quirky/plugin-sdk/harness-bridge'
import { member } from './pi-event-values'
import { PiTraceFacts } from './pi-trace-facts'
import { TraceOutbox, type TraceDeliveryStatus } from './trace-outbox'

/** What outlives a reload, so a child or an unsent fact from before it isn't lost. */
type Capture = { epoch: string; outbox: TraceOutbox; facts: PiTraceFacts | null; key: string }

function statusLine(status: TraceDeliveryStatus): string | null {
  if (!status.open) {
    return 'Activity trace: Quirky isn’t collecting'
  }
  const facts = status.lost === 1 ? '1 event' : `${status.lost} events`
  return status.lost > 0 ? `Activity trace: ${facts} lost` : null
}

/** Reports what the agent does as trajectory facts. Until Quirky says that this project's activity
 *  may be collected, it reads nothing and sends nothing. */
export const trajectory = defineHarnessModule({
  id: 'trajectory',
  start(bridge) {
    const capture = bridge.keep<Capture>(() => {
      const epoch = crypto.randomUUID()
      return { epoch, outbox: new TraceOutbox(epoch), facts: null, key: '' }
    })
    const { outbox } = capture
    /** Whether a run began, and nothing else, before Quirky said that it may be collected. */
    let startedUnseen = false
    let shownLost = 0
    const stop = () => {
      capture.facts = null
      outbox.clear()
    }
    const show = (status: TraceDeliveryStatus) => {
      if (!status.open) {
        stop()
      }
      shownLost = status.open ? status.lost : 0
      bridge.showStatus(statusLine(status))
    }
    const ask = async () => {
      const collection = await bridge.request('collection', {})
      if (!collection.open) {
        show(collection)
        return
      }
      const { fingerprintKey } = collection
      if (!capture.facts || capture.key !== fingerprintKey) {
        capture.key = fingerprintKey
        capture.facts = new PiTraceFacts(
          fingerprintKey,
          capture.epoch.slice(0, 8),
          bridge,
          (fact) => outbox.add(fact)
        )
        if (startedUnseen) {
          capture.facts.runStarted()
        }
      }
      capture.facts.readFrom(bridge)
      bridge.showStatus(null)
      outbox.connect((batch) => bridge.request('capture', batch, { timeoutMs: 10_000 }), show)
    }
    bridge.onConnected(ask)
    bridge.onTurnedOff(stop)
    bridge.on('agent_start', () => {
      if (capture.facts) {
        capture.facts.runStarted()
      } else {
        startedUnseen = true
        // Permission given while the chat is open counts from the next request on.
        ask().catch(() => {})
      }
    })
    bridge.on('agent_settled', (event, context) => {
      startedUnseen = false
      capture.facts?.runSettled(event, context)
      outbox.flush()
      if (capture.facts && outbox.dropped > shownLost) {
        show({ open: true, lost: outbox.dropped })
      }
    })
    bridge.on('message_start', (event, context) => {
      startedUnseen &&= member(event.message, 'role') !== 'assistant'
      capture.facts?.messageStarted(event, context)
    })
    bridge.on('message_update', (event) => capture.facts?.messageUpdated(event))
    bridge.on('message_end', (event) => capture.facts?.messageEnded(event))
    bridge.on('tool_execution_start', (event) => capture.facts?.toolStarted(event))
    bridge.on('tool_execution_update', (event) => capture.facts?.toolProgressed(event))
    bridge.on('tool_execution_end', (event, context) => capture.facts?.toolEnded(event, context))
    bridge.on('session_tree', () => capture.facts?.branchMoved())
    bridge.on('session_compact', (event, context) => capture.facts?.compacted(event, context))
    bridge.on('session_compact_failed', (event, context) =>
      capture.facts?.compactionFailed(event, context)
    )
  }
})
