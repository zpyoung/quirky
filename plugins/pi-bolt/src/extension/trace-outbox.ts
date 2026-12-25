import {
  HarnessBridgeError,
  type HarnessModuleMessages,
  type TrajectoryFact
} from '@quirky/plugin-sdk/harness-bridge'

type Capture = HarnessModuleMessages['trajectory']['requests']['capture']
type Batch = Omit<Capture['params'], 'key'>
export type TraceDelivery = (batch: Batch) => Promise<Capture['result']>
/** `lost` counts every fact of this process that reached nobody. */
export type TraceDeliveryStatus = { open: false } | { open: true; lost: number }

const BATCH = 32
const CAPACITY = 512
const FLUSH_DELAY_MS = 100
const RETRY_DELAYS_MS = [250, 1000, 4000, 15_000]
// The same batch may well be taken after one of these.
const PASSING_ERRORS = ['busy', 'expired', 'cancelled', 'failed']

/** Waiting to send must not keep the agent's process alive. */
function letExit(timer: { unref(): unknown } | number): void {
  if (typeof timer === 'object') {
    timer.unref()
  }
}

function later(work: () => void, delayMs: number) {
  const timer = setTimeout(work, delayMs)
  letExit(timer)
  return timer
}

/** Facts on their way to Quirky. Adding one never waits; past its capacity the oldest is lost and
 *  counted, and the hole it leaves in the sequence says so to whoever reads the trace. */
export class TraceOutbox {
  /** By name, so a newer revision takes the place of one that hasn't left yet. */
  private readonly waiting = new Map<string, TrajectoryFact>()
  /** Sent, and sent again unchanged until Quirky answers. */
  private sending: TrajectoryFact[] | null = null
  private inFlight = false
  private sequence = 0
  private failures = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private deliver: TraceDelivery | null = null
  private onStatus: (status: TraceDeliveryStatus) => void = () => {}

  constructor(
    private readonly epoch: string,
    private lost = 0
  ) {}

  connect(deliver: TraceDelivery, onStatus: (status: TraceDeliveryStatus) => void): void {
    this.deliver = deliver
    this.onStatus = onStatus
    this.failures = 0
    this.flush()
  }

  /** Facts dropped here, also while Quirky can't be told. */
  get dropped(): number {
    return this.lost
  }

  add(fact: Omit<TrajectoryFact, 'sequence'>): void {
    const held = this.waiting.get(fact.name)
    if (!held) {
      this.sequence += 1
    }
    this.waiting.set(fact.name, { ...fact, sequence: held?.sequence ?? this.sequence })
    const [oldest] = this.waiting.keys()
    if (this.waiting.size > CAPACITY && oldest !== undefined) {
      this.waiting.delete(oldest)
      this.lost += 1
    }
    this.timer ??= later(() => this.flush(), FLUSH_DELAY_MS)
  }

  /** Forgets everything unsent, as when collection stops. */
  clear(): void {
    this.lost += this.waiting.size + (this.sending?.length ?? 0)
    this.waiting.clear()
    this.sending = null
    clearTimeout(this.timer)
    this.timer = undefined
  }

  flush(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.inFlight && this.deliver) {
      void this.send(this.deliver)
    }
  }

  private async send(deliver: TraceDelivery): Promise<void> {
    this.sending ??= this.takeBatch()
    const facts = this.sending
    if (!facts) {
      return
    }
    this.inFlight = true
    let status: TraceDeliveryStatus | null = null
    let retryAfterMs = 0
    try {
      status = await deliver({ epoch: this.epoch, lost: this.lost, facts })
      this.failures = 0
    } catch (error) {
      const code = error instanceof HarnessBridgeError ? error.code : 'failed'
      if (code === 'disconnected') {
        // `connect` runs again once Quirky is back.
        this.deliver = this.deliver === deliver ? null : this.deliver
      } else if (PASSING_ERRORS.includes(code)) {
        retryAfterMs = RETRY_DELAYS_MS[this.failures] ?? RETRY_DELAYS_MS.at(-1) ?? 0
        this.failures += 1
      } else if (this.sending === facts) {
        this.lost += facts.length
        this.sending = null
      }
    }
    this.inFlight = false
    if (status) {
      if (!status.open) {
        this.clear()
      } else if (this.sending === facts) {
        this.sending = null
      }
      this.onStatus(status)
    }
    if (retryAfterMs > 0) {
      clearTimeout(this.timer)
      this.timer = later(() => this.flush(), retryAfterMs)
    } else {
      this.flush()
    }
  }

  private takeBatch(): TrajectoryFact[] | null {
    const batch = [...this.waiting.values()].slice(0, BATCH)
    for (const { name } of batch) {
      this.waiting.delete(name)
    }
    return batch.length > 0 ? batch : null
  }
}
