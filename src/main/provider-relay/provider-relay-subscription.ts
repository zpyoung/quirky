import type {
  ProviderRelayAckWantedEvent,
  ProviderRelayAttachResult,
  ProviderRelayDataEvent,
  ProviderRelayExit,
  ProviderRelayExitEvent
} from '../daemon/daemon-provider-relay-protocol'
import { startResponsiveDeadline } from '../daemon/daemon-responsive-deadline'
import { DaemonConnectionLostError, DaemonProtocolError } from '../daemon/types'

const REPLAY_TIMEOUT_MS = 10_000

type LineKind = ProviderRelayDataEvent['event']

export type ProviderRelaySink = {
  line(event: LineKind, seq: number, line: string): void
  exit(exit: ProviderRelayExit): void
  ackWanted(seq: number): void
  disconnected(): void
}

export type ProviderRelayEvent =
  | ProviderRelayDataEvent
  | ProviderRelayAckWantedEvent
  | ProviderRelayExitEvent

export function isProviderRelayEvent(raw: unknown): raw is ProviderRelayEvent {
  if (
    typeof raw !== 'object' ||
    raw === null ||
    !('type' in raw) ||
    raw.type !== 'event' ||
    !('sessionId' in raw) ||
    typeof raw.sessionId !== 'string' ||
    !('payload' in raw) ||
    typeof raw.payload !== 'object' ||
    raw.payload === null ||
    !('event' in raw)
  ) {
    return false
  }
  const { event, payload } = raw
  switch (event) {
    case 'relayData':
    case 'relayPending':
    case 'relayInitialize':
      return (
        'seq' in payload &&
        Number.isSafeInteger(payload.seq) &&
        'line' in payload &&
        typeof payload.line === 'string' &&
        (!('more' in payload) || payload.more === true)
      )
    case 'relayAckWanted':
      return 'seq' in payload && Number.isSafeInteger(payload.seq)
    case 'relayExit':
      return (
        'code' in payload &&
        (payload.code === null || typeof payload.code === 'number') &&
        'signal' in payload &&
        (payload.signal === null || typeof payload.signal === 'string')
      )
    default:
      return false
  }
}

type Attaching = {
  deliveredThrough: number
  initializeSeen: boolean
  pendingSeen?: Set<number>
  result?: ProviderRelayAttachResult
  exit?: ProviderRelayExit
  cancelDeadline?: () => void
  resolve: (result: ProviderRelayAttachResult) => void
  reject: (error: unknown) => void
}

/** The attach reply is on the control socket; it cannot establish stream delivery by itself. */
export class ProviderRelaySubscription {
  private readonly partials = new Map<LineKind, Map<number, string[]>>()
  private attaching: Attaching | null = null
  private receiving = false
  private stopped = false

  constructor(readonly sink: ProviderRelaySink) {}

  get acceptsWrites(): boolean {
    return this.receiving
  }

  start(
    releasedThrough: number,
    request: () => Promise<ProviderRelayAttachResult>
  ): Promise<ProviderRelayAttachResult> {
    const done = Promise.withResolvers<ProviderRelayAttachResult>()
    const attaching: Attaching = {
      deliveredThrough: releasedThrough,
      initializeSeen: false,
      resolve: done.resolve,
      reject: done.reject
    }
    this.receiving = true
    this.attaching = attaching
    void request().then(
      (result) => {
        if (this.attaching !== attaching) {
          return
        }
        attaching.result = result
        this.finishAttachIfReady()
        if (this.attaching === attaching) {
          attaching.cancelDeadline = startResponsiveDeadline(REPLAY_TIMEOUT_MS, () => {
            this.stop(new DaemonProtocolError('Timed out waiting for provider relay replay'))
          })
        }
      },
      (error: unknown) => this.stop(error)
    )
    return done.promise
  }

  stop(
    error: unknown = new DaemonConnectionLostError('Provider relay subscription released')
  ): void {
    this.stopped = true
    this.receiving = false
    this.partials.clear()
    const attaching = this.attaching
    this.attaching = null
    attaching?.cancelDeadline?.()
    attaching?.reject(error)
  }

  receive(event: ProviderRelayEvent): void {
    if (!this.receiving) {
      return
    }
    switch (event.event) {
      case 'relayAckWanted':
        this.sink.ackWanted(event.payload.seq)
        return
      case 'relayExit':
        this.receiving = false
        if (this.attaching) {
          this.attaching.exit = event.payload
        } else {
          this.deliverExit(event.payload)
        }
        return
      default:
        this.receiveLine(event)
    }
  }

  private receiveLine({ event, payload: { seq, line, more } }: ProviderRelayDataEvent): void {
    let bySeq = this.partials.get(event)
    const pieces = bySeq?.get(seq)
    if (more) {
      if (!bySeq) {
        bySeq = new Map()
        this.partials.set(event, bySeq)
      }
      if (pieces) {
        pieces.push(line)
      } else {
        bySeq.set(seq, [line])
      }
      return
    }
    if (pieces) {
      bySeq?.delete(seq)
      pieces.push(line)
    }
    this.sink.line(event, seq, pieces ? pieces.join('') : line)
    const attaching = this.attaching
    if (!attaching) {
      return
    }
    switch (event) {
      case 'relayInitialize':
        attaching.initializeSeen = true
        break
      case 'relayPending': {
        const seen = (attaching.pendingSeen ??= new Set())
        seen.add(seq)
        break
      }
      case 'relayData':
        attaching.deliveredThrough = Math.max(attaching.deliveredThrough, seq)
        break
    }
    this.finishAttachIfReady()
  }

  private finishAttachIfReady(): void {
    const attaching = this.attaching
    const result = attaching?.result
    if (
      !attaching ||
      !result ||
      (result.initializeResultSent && !attaching.initializeSeen) ||
      result.replayThroughSeq >
        Math.max(attaching.deliveredThrough, result.truncatedThrough ?? 0) ||
      result.pending.some((seq) => !attaching.pendingSeen?.has(seq))
    ) {
      return
    }
    const dataPartials = this.partials.get('relayData')
    if (dataPartials) {
      for (const seq of dataPartials.keys()) {
        if (seq <= result.replayThroughSeq) {
          return
        }
      }
    }
    this.attaching = null
    attaching.cancelDeadline?.()
    attaching.resolve(result)
    if (attaching.exit) {
      this.deliverExit(attaching.exit)
    }
  }

  private deliverExit(exit: ProviderRelayExit): void {
    // A replay can finish in the same stream read as its exit.
    queueMicrotask(() => {
      if (!this.stopped) {
        this.sink.exit(exit)
      }
    })
  }
}
