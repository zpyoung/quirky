import type {
  ProviderRelayAttachResult,
  ProviderRelayExit
} from '../daemon/daemon-provider-relay-protocol'
import { startResponsiveDeadline } from '../daemon/daemon-responsive-deadline'
import type { ProviderRelaySink } from './provider-relay-channel'
import {
  proveLostProviderRelayExit,
  type StructuredProviderRelayPlacement
} from '../runtime/structured-provider-relay'
import type { StructuredAgentSessionSinkBarrier } from '../native-chat/agent-session-wire/structured-agent-session-event-sink'
import {
  AgentSessionAcquisitionExitUnprovenError,
  AgentSessionRelayAdoptionError
} from '../native-chat/agent-session-wire/structured-agent-session-acquisition-errors'

const MAX_BUFFERED_CHARS = 64 * 1024 * 1024
const MAX_BUFFERED_RECORDS = 16_384
const ACK_INTERVAL_MS = 1000
const EXIT_PROOF_MS = 5000

type ProviderRelayJournal = {
  flush(): boolean
  written(): Promise<StructuredAgentSessionSinkBarrier>
  turnId(): string | null
}

type ProviderRelayConsumer = {
  data(seq: number, line: string, replayed: boolean): void
  pending?(line: string): void
  initialize?(line: string): void
  ended(exit: ProviderRelayExit): void
  fault(error: Error): void
  release(): void
}

type BufferedRecord = { seq: number; line: string }

/** One local reader. The daemon alone owns the child and its unread output. */
export class ProviderRelayTransport {
  private readonly queue: (BufferedRecord | undefined)[] = []
  private pendingRequests?: string[]
  private head = 0
  private queuedChars = 0
  private paused = false
  private replaySettled: PromiseWithResolvers<void> | undefined
  private replayThrough = 0
  private replayReleased: boolean
  /** A kept agent stays another reader's to adopt until its replay has landed here. */
  private adopted: boolean
  private cachedInitialize?: string
  private stderr = ''
  private exit: ProviderRelayExit | undefined
  private endDelivered = false
  private disconnected = false
  private terminalFault?: Error
  private detaching = false
  private requestedClose = false
  private readonly releaseNotice = Promise.withResolvers<void>()
  private closing?: Promise<boolean>
  private lostExitProof?: Promise<boolean>
  private unbind?: () => void
  private lastWrite?: Promise<void>
  private readonly exitProof = Promise.withResolvers<boolean>()
  private journal?: ProviderRelayJournal
  private consumed = 0
  private acknowledged: number
  private acknowledgedKeepFrom: number | null | undefined = null
  private turnId: string | null = null
  private keepFrom: number | undefined
  private ackTimer?: ReturnType<typeof setTimeout>
  private ackInFlight?: Promise<void>

  constructor(
    readonly placement: StructuredProviderRelayPlacement,
    private readonly consumer: ProviderRelayConsumer
  ) {
    this.replayReleased = !placement.reattaching
    this.adopted = !placement.reattaching
    this.acknowledged = Math.max(placement.fromSeq, placement.knownReleasedThrough ?? 0)
  }

  get exited(): boolean {
    return this.exit !== undefined
  }

  /** Contact broke with an agent this reader still has to end. */
  private get lost(): boolean {
    return this.adopted && this.terminalFault !== undefined
  }

  get reachable(): boolean {
    return !this.disconnected
  }

  stderrTail(): string {
    return this.stderr
  }

  async attach(): Promise<ProviderRelayAttachResult> {
    const { channel, relayId, fromSeq, knownReleasedThrough, reattaching } = this.placement
    try {
      this.unbind = channel.bind(relayId, {
        line: this.line,
        exit: (exit) => this.observeExit(exit),
        ackWanted: () => this.ackWanted(),
        disconnected: () => this.fail(new Error('Lost contact with the provider relay'))
      })
      const result = await channel.attach(relayId, fromSeq, knownReleasedThrough)
      this.replayThrough = result.replayThroughSeq
      this.stderr = result.stderrTail
      if (reattaching) {
        if (!result.initializeResultSent || this.cachedInitialize === undefined) {
          throw new Error('The kept agent did not finish initializing')
        }
        if (result.truncatedThrough !== undefined && result.truncatedThrough > fromSeq) {
          throw new Error('The kept agent has an incomplete replay')
        }
        this.consumer.initialize?.(this.cachedInitialize)
      } else if (this.exit || result.exit) {
        throw new Error('The provider relay ended during startup')
      }
      delete this.cachedInitialize
      return result
    } catch (error) {
      this.release()
      throw reattaching
        ? new AgentSessionRelayAdoptionError(error)
        : new AgentSessionAcquisitionExitUnprovenError(error)
    }
  }

  private line: ProviderRelaySink['line'] = (kind, seq, line) => {
    if (kind === 'relayInitialize') {
      this.cachedInitialize = line
      return
    }
    const pending = kind === 'relayPending'
    if (pending && !this.placement.reattaching) {
      return
    }
    if (
      !pending &&
      this.replayReleased &&
      !this.paused &&
      !this.detaching &&
      this.queue.length === 0
    ) {
      this.deliver(seq, line)
      return
    }
    if (
      this.queuedChars + line.length > MAX_BUFFERED_CHARS ||
      this.queue.length - this.head >= MAX_BUFFERED_RECORDS
    ) {
      this.fail(new Error('Provider relay output exceeded the reader buffer'))
      return
    }
    this.queuedChars += line.length
    if (pending) {
      ;(this.pendingRequests ??= []).push(line)
    } else {
      this.queue.push({ seq, line })
    }
  }

  get closeRequested(): boolean {
    return this.requestedClose
  }

  get released(): Promise<void> {
    return this.releaseNotice.promise
  }

  private deliver(seq: number, line: string, pending = false): void {
    try {
      if (pending) {
        this.consumer.pending?.(line)
      } else {
        this.consumer.data(seq, line, seq <= this.replayThrough)
      }
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)))
    }
  }

  private drainPending(): void {
    const pending = this.pendingRequests
    delete this.pendingRequests
    if (pending) {
      for (const line of pending) {
        if (this.disconnected) {
          break
        }
        this.queuedChars -= line.length
        this.deliver(0, line, true)
      }
    }
  }

  private drain(): void {
    if (!this.replayReleased || this.detaching) {
      return
    }
    for (
      let row = this.queue[this.head];
      row && !this.paused && !this.detaching;
      row = this.queue[this.head]
    ) {
      this.queue[this.head++] = undefined
      this.queuedChars -= row.line.length
      if (row.seq > this.replayThrough) {
        this.drainPending()
      }
      if (!this.disconnected) {
        this.deliver(row.seq, row.line)
      }
    }
    if (this.head === this.queue.length) {
      this.queue.length = 0
      this.head = 0
      this.drainPending()
      this.adopted = true
      this.replaySettled?.resolve()
      this.deliverExit()
    } else if (this.head >= 1024 && this.head * 2 >= this.queue.length) {
      this.queue.splice(0, this.head)
      this.head = 0
    }
  }

  pause = (): void => {
    this.paused = true
  }

  resume = (): void => {
    this.paused = false
    this.drain()
  }

  releaseReplay = (journal?: ProviderRelayJournal): Promise<void> => {
    if (this.disconnected) {
      return Promise.reject(this.terminalFault ?? new Error('Provider relay was released'))
    }
    this.journal = journal
    this.replayReleased = true
    this.replaySettled ??= Promise.withResolvers<void>()
    this.drain()
    this.scheduleAck()
    return this.replaySettled.promise
  }

  taken = (seq: number): void => {
    const first = this.consumed + 1
    this.consumed = Math.max(this.consumed, seq)
    const turnId = this.journal?.turnId() ?? null
    if (this.turnId !== turnId) {
      this.turnId = turnId
      this.keepFrom = turnId === null ? undefined : first
    }
    this.scheduleAck()
  }

  private get owesAck(): boolean {
    return (
      this.consumed > 0 &&
      (this.consumed > this.acknowledged ||
        (this.consumed === this.acknowledged && this.keepFrom !== this.acknowledgedKeepFrom))
    )
  }

  private ackWanted(): void {
    if (!this.detaching && !this.disconnected && this.owesAck) {
      clearTimeout(this.ackTimer)
      delete this.ackTimer
      this.ack()
      this.scheduleAck()
    }
  }

  private scheduleAck(): void {
    if (
      this.ackTimer ||
      this.ackInFlight ||
      !this.journal ||
      this.disconnected ||
      this.detaching ||
      !this.owesAck
    ) {
      return
    }
    this.ackTimer = setTimeout(() => {
      delete this.ackTimer
      this.ack()
      this.scheduleAck()
    }, ACK_INTERVAL_MS)
    this.ackTimer.unref?.()
  }

  private ack(): void {
    const { journal } = this
    if (this.ackInFlight || !journal || this.disconnected || !this.owesAck || !journal.flush()) {
      return
    }
    const { channel, relayId } = this.placement
    const seq = this.consumed
    const keepFrom = this.keepFrom
    this.ackInFlight = journal
      .written()
      .then(async (flush) => {
        if (flush.ok && !this.disconnected) {
          await channel.ack(relayId, seq, keepFrom)
          this.acknowledged = seq
          this.acknowledgedKeepFrom = keepFrom
        }
      })
      .catch(() => {
        // Retain the replay if the durable write or its acknowledgement is uncertain.
      })
      .finally(() => {
        delete this.ackInFlight
        this.scheduleAck()
      })
  }

  async settleOutput(): Promise<void> {
    await this.ackInFlight
    this.ack()
    await this.ackInFlight
    this.release()
  }

  write = (line: string): Promise<void> => {
    if (this.detaching || this.disconnected || this.exit || this.requestedClose) {
      return Promise.reject(new Error('Provider relay is not writable'))
    }
    const { channel, relayId } = this.placement
    this.lastWrite = channel.write(relayId, line).catch((error: unknown) => {
      this.fail(error instanceof Error ? error : new Error(String(error)))
      throw error
    })
    return this.lastWrite
  }

  private observeExit(exit: ProviderRelayExit): void {
    this.exit ??= exit
    this.exitProof.resolve(true)
    if (this.replayReleased && !this.detaching && this.head === this.queue.length) {
      this.deliverExit()
    }
  }

  private deliverExit(): void {
    if (this.exit && !this.endDelivered) {
      this.endDelivered = true
      this.consumer.ended(this.exit)
    }
  }

  close = (): Promise<boolean> => {
    // A released reader may have left its agent running on purpose; only a lost one is still ours.
    if (this.exit || this.detaching || (this.disconnected && !this.lost)) {
      return Promise.resolve(this.exited)
    }
    this.requestedClose = true
    if (this.lost) {
      return this.proveLostExit()
    }
    this.closing ??= this.closeAttached()
      .then((proven) => proven || (this.lost ? this.proveLostExit() : false))
      .finally(() => {
        delete this.closing
      })
    return this.closing
  }

  private async closeAttached(): Promise<boolean> {
    const { channel, relayId } = this.placement
    try {
      await channel.close(relayId)
      if (this.exit || this.disconnected) {
        return this.exited
      }
      const limit = Promise.withResolvers<boolean>()
      const cancel = startResponsiveDeadline(EXIT_PROOF_MS, () => limit.resolve(false), {
        unref: true
      })
      return await Promise.race([this.exitProof.promise, limit.promise]).finally(cancel)
    } catch {
      return this.exited
    }
  }

  private proveLostExit(): Promise<boolean> {
    this.lostExitProof ??= (async () => {
      if (this.exit || (await proveLostProviderRelayExit(this.placement))) {
        this.exit ??= { code: null, signal: null }
        this.deliverExit()
      }
      return this.exited
    })().finally(() => {
      delete this.lostExitProof
    })
    return this.lostExitProof
  }

  detach = async (): Promise<boolean> => {
    if (this.detaching || this.closing || this.disconnected || this.exit) {
      return false
    }
    this.detaching = true
    const { channel, relayId, pid } = this.placement
    let sent = false
    try {
      await Promise.allSettled([this.ackInFlight, this.lastWrite])
      // Delivery is frozen: include rows written while an earlier ack was in flight.
      this.ack()
      await this.ackInFlight
      if (this.disconnected || this.closing || this.exit) {
        return false
      }
      sent = true
      await channel.detach(relayId)
      const result = await channel.list()
      return (
        result.daemonInstance === channel.daemonInstance &&
        result.relays.some(
          (relay) =>
            relay.relayId === relayId && relay.pid === pid && !relay.attached && relay.exit === null
        )
      )
    } catch {
      return false
    } finally {
      this.detaching = false
      if (sent) {
        this.release()
      } else {
        this.drain()
        this.scheduleAck()
      }
    }
  }

  fail(error: Error): void {
    if (!this.disconnected) {
      this.terminalFault = error
      this.replaySettled?.reject(error)
      this.consumer.fault(error)
      this.release()
      if (this.lost && !this.detaching) {
        void this.proveLostExit()
      }
    }
  }

  release(): void {
    if (!this.disconnected) {
      this.disconnected = true
      this.releaseNotice.resolve()
      this.replaySettled?.reject(
        this.terminalFault ?? new Error('Provider relay reader was released')
      )
      clearTimeout(this.ackTimer)
      this.exitProof.resolve(this.exited)
      this.queue.length = 0
      delete this.pendingRequests
      this.unbind?.()
      this.placement.channel.disconnect()
      this.consumer.release()
    }
  }
}
