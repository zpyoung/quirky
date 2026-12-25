import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { LaunchReply } from '../experiments/trial-ports'
import type { ProposalWork, WorkProgress, WorkRequest } from './proposal-work-ports'

/** What happens to one call. `hang` is a step whose process died: its answer never comes. */
export type WorkFault = 'lose-request' | 'lose-answer' | 'hang-before' | 'hang-after'

type Run = { reference: string; isEnded: boolean; chargedMicros: number | null }

const hangs = <T>(): Promise<T> => new Promise(() => {})

/** Keeps the promises of `ProposalWork` on a clock that only the test moves. */
export class ScriptedWork implements ProposalWork {
  now = 20_000
  /** Every start request that arrived, repeats included. */
  readonly arrived: WorkRequest[] = []
  readonly stops: string[] = []
  readonly runs = new Map<string, Run>()
  faultOf: (call: string) => WorkFault | null = () => null
  refusal: DecisionReason | null = null
  isUnavailable = false
  private readonly receipts = new Map<string, LaunchReply>()

  private async call<T>(name: string, act: () => T): Promise<T> {
    const fault = this.faultOf(name)
    if (fault === 'hang-before') {
      return hangs()
    }
    if (fault === 'lose-request') {
      throw new Error('request_lost')
    }
    const answer = act()
    if (fault === 'hang-after') {
      return hangs()
    }
    if (fault === 'lose-answer') {
      throw new Error('answer_lost')
    }
    return answer
  }

  private accept(request: WorkRequest): LaunchReply {
    this.arrived.push(request)
    const { operationId, expiresAt } = request
    const saved = this.receipts.get(operationId)
    if (saved) {
      return saved
    }
    if (this.isUnavailable) {
      const reason = decisionReason('work_unavailable')
      return { status: 'not-started', reason, isUnavailable: true }
    }
    const reason = this.now > expiresAt ? decisionReason('approval_expired') : this.refusal
    const reply: LaunchReply = reason
      ? { status: 'not-started', reason, isUnavailable: false }
      : { status: 'started', reference: `work-${this.runs.size + 1}` }
    this.receipts.set(operationId, reply)
    if (reply.status === 'started') {
      this.runs.set(reply.reference, {
        reference: reply.reference,
        isEnded: false,
        chargedMicros: null
      })
    }
    return reply
  }

  end(reference: string, chargedMicros: number | null): void {
    this.runs.set(reference, { reference, isEnded: true, chargedMicros })
  }

  start(request: WorkRequest): Promise<LaunchReply> {
    return this.call('start', () => this.accept(request))
  }

  find(operationId: string): Promise<LaunchReply | { status: 'missing' }> {
    return this.call('find', () => this.receipts.get(operationId) ?? { status: 'missing' })
  }

  observe(reference: string): Promise<WorkProgress> {
    return this.call('observe', () => {
      const run = this.runs.get(reference)
      return !run
        ? { status: 'unknown' }
        : run.isEnded
          ? { status: 'ended', chargedMicros: run.chargedMicros }
          : { status: 'running' }
    })
  }

  stop(operationId: string, reference: string): Promise<void> {
    return this.call('stop', () => {
      this.stops.push(operationId)
      if (!this.runs.get(reference)?.isEnded) {
        this.end(reference, 50)
      }
    })
  }
}
