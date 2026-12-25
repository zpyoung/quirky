import { decisionReason } from '../evidence/evidence-records'
import type { CallFault } from '../experiments/scripted-trials.fixture'
import type { ShadowProgress, ShadowResult, ShadowReviewer, ShadowSend } from './shadow-reviewer'

type Launched = Awaited<ReturnType<ShadowReviewer['start']>>
type ShadowProgressEnd = Extract<ShadowProgress, { status: 'ended' }>
type Run = { send: ShadowSend; endsAt: number }

const hangs = <T>(): Promise<T> => new Promise(() => {})

/** Runs shadow reviews on a clock that only the test moves. */
export class ScriptedReviewer implements ShadowReviewer {
  enforcesLimits = true
  durationMs = 1000
  /** Null is unknown. */
  costMicros: number | null = 250
  quality: ShadowProgressEnd['quality'] = 'reported'
  isCostFinal = false
  verdict: 'pass' | 'block' = 'pass'
  readonly runs = new Map<string, Run>()
  readonly starts: ShadowSend[] = []
  faultOf: (call: string, index: number) => CallFault | null = () => null
  private calls = 0
  private readonly receipts = new Map<string, Launched>()

  constructor(private readonly clock: { now: number }) {}

  private async call<T>(name: string, work: () => T): Promise<T> {
    this.calls += 1
    const fault = this.faultOf(name, this.calls)
    if (fault === 'hang-before') {
      return hangs()
    }
    if (fault === 'lose-request') {
      throw new Error('request_lost')
    }
    const answer = work()
    if (fault === 'hang-after') {
      return hangs()
    }
    if (fault === 'lose-answer') {
      throw new Error('answer_lost')
    }
    return answer
  }

  private runOf(reference: string): Run {
    const run = this.runs.get(reference)
    if (!run) {
      throw new Error('run_unknown')
    }
    return run
  }

  working(): number {
    return [...this.runs.values()].filter(({ endsAt }) => this.clock.now < endsAt).length
  }

  start(send: ShadowSend) {
    return this.call('start', (): Launched => {
      this.starts.push(send)
      const saved = this.receipts.get(send.operationId)
      if (saved) {
        return saved
      }
      const reply: Launched =
        this.clock.now > send.expiresAt
          ? {
              status: 'not-started',
              reason: decisionReason('approval_expired'),
              isUnavailable: false
            }
          : { status: 'started', reference: `review-${this.runs.size + 1}` }
      this.receipts.set(send.operationId, reply)
      if (reply.status === 'started') {
        this.runs.set(reply.reference, { send, endsAt: this.clock.now + this.durationMs })
      }
      return reply
    })
  }

  find(operationId: string) {
    return this.call(
      'find',
      (): Launched => this.receipts.get(operationId) ?? { status: 'missing' }
    )
  }

  observe(reference: string) {
    return this.call('observe', (): ShadowProgress => {
      const { endsAt } = this.runOf(reference)
      return this.clock.now < endsAt
        ? { status: 'running' }
        : {
            status: 'ended',
            cost: this.costMicros === null ? null : { currency: 'USD', micros: this.costMicros },
            quality: this.costMicros === null ? 'unavailable' : this.quality,
            activeMs: 1000,
            isFinal: this.isCostFinal
          }
    })
  }

  result(reference: string) {
    return this.call('result', (): ShadowResult => {
      const { inputDigest } = this.runOf(reference).send
      const { verdict } = this
      return {
        isIsolated: true,
        candidate: { status: 'complete', verdict, inputDigest, findingKeys: [] }
      }
    })
  }

  stop(_operationId: string, reference: string) {
    return this.call('stop', () => {
      const run = this.runOf(reference)
      this.runs.set(reference, { ...run, endsAt: Math.min(run.endsAt, this.clock.now) })
      return { ended: true }
    })
  }
}
