import { z } from 'zod'
import {
  decisionReason,
  decisionReasonSchema,
  type DecisionReason
} from '../evidence/evidence-records'
import { fixtureResult } from './experiment-fixtures'
import type { FrozenPlan } from './experiment-plan'
import {
  trialSendSchema,
  type LaunchReply,
  type TrialLauncher,
  type TrialProgress,
  type TrialScorer,
  type TrialSend
} from './trial-ports'
import type { TrialResult } from './trial-result'
import type { PlannedTrial } from './trial-schedule'

type Run = {
  reference: string
  trial: PlannedTrial
  startedAt: number
  endsAt: number
  isStopped: boolean
}

/** What happens to one call. `hang` is a step whose process died: its answer never comes. */
export type CallFault = 'lose-request' | 'lose-answer' | 'hang-before' | 'hang-after'

type TrialScript = {
  durationMs?: number
  /** Null is unknown. */
  costMicros?: number | null
  isCostEstimated?: boolean
  currency?: string
  /** False when the launcher can't say how long an ended trial took. */
  isTimeKnown?: boolean
  /** True when the launcher says no better reading will come. */
  isUsageFinal?: boolean
  result?: Partial<TrialResult>
}

const hangs = <T>(): Promise<T> => new Promise(() => {})

const launchReplySchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('started'), reference: z.string() }),
  z.strictObject({
    status: z.literal('not-started'),
    reason: decisionReasonSchema,
    isUnavailable: z.boolean()
  }),
  z.strictObject({ status: z.literal('unknown') })
])

const snapshotSchema = z.strictObject({
  version: z.literal(1),
  now: z.number(),
  starts: z.array(z.string()),
  stops: z.array(z.string()),
  mostAtOnce: z.number(),
  receipts: z.array(z.tuple([z.string(), launchReplySchema])),
  runs: z.array(
    z.tuple([
      z.string(),
      z.strictObject({
        reference: z.string(),
        trial: trialSendSchema.shape.trial,
        startedAt: z.number(),
        endsAt: z.number(),
        isStopped: z.boolean()
      })
    ])
  )
})

export type ScriptedTrialsSnapshot = {
  version: 1
  now: number
  starts: string[]
  stops: string[]
  mostAtOnce: number
  receipts: [string, LaunchReply][]
  runs: [string, Run][]
}

/** Runs trials on a clock that only the test moves. Every result is simulated. */
export class ScriptedTrials implements TrialLauncher, TrialScorer {
  readonly nature = 'simulated'
  /** Declared, though a script can break it. */
  readonly enforcesLimits = true
  now = 1_000_000
  isScorerReady = true
  /** Stops are accepted, but the agent stays. */
  ignoresStops = false
  /** Every start request that arrived, repeats included. */
  readonly starts: string[] = []
  readonly stops: string[] = []
  readonly runs = new Map<string, Run>()
  mostAtOnce = 0
  /** Asked before every call, with its name and place in line. */
  faultOf: (call: string, index: number) => CallFault | null = () => null
  /** A saved refusal. */
  refusalOf: (send: TrialSend) => DecisionReason | null = () => null
  isUnavailable = false
  scriptOf: (trial: PlannedTrial) => TrialScript = () => ({})
  private calls = 0
  private readonly receipts = new Map<string, LaunchReply>()

  constructor(readonly frozen: FrozenPlan) {}

  /** The provider's saved receipts and runs, as plain JSON a restarted process could keep. */
  snapshot(): ScriptedTrialsSnapshot {
    const receipts: ScriptedTrialsSnapshot['receipts'] = []
    for (const [operationId, reply] of this.receipts) {
      receipts.push([operationId, structuredClone(reply)])
    }
    const runs: ScriptedTrialsSnapshot['runs'] = []
    for (const [operationId, run] of this.runs) {
      runs.push([operationId, structuredClone(run)])
    }
    return {
      version: 1,
      now: this.now,
      starts: [...this.starts],
      stops: [...this.stops],
      mostAtOnce: this.mostAtOnce,
      receipts,
      runs
    }
  }

  /** A fresh instance over a provider's saved receipts: nothing survives but what was saved. */
  static afterRestart(frozen: FrozenPlan, saved: unknown): ScriptedTrials {
    const snapshot = snapshotSchema.parse(saved)
    const trials = new ScriptedTrials(frozen)
    trials.now = snapshot.now
    trials.starts.push(...snapshot.starts)
    trials.stops.push(...snapshot.stops)
    trials.mostAtOnce = snapshot.mostAtOnce
    for (const [operationId, reply] of snapshot.receipts) {
      trials.receipts.set(operationId, reply)
    }
    for (const [operationId, run] of snapshot.runs) {
      trials.runs.set(operationId, run)
    }
    return trials
  }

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

  private progressOf({ trial, startedAt, endsAt, isStopped }: Run): TrialProgress {
    const {
      costMicros = 100,
      isCostEstimated = false,
      currency = 'USD',
      isTimeKnown = true,
      isUsageFinal = false
    } = this.scriptOf(trial)
    const cost = costMicros === null ? null : { currency, micros: costMicros }
    if (!isStopped && this.now < endsAt) {
      return { status: 'running', startedAt, cost }
    }
    return {
      status: 'ended',
      cost,
      quality: costMicros === null ? 'unavailable' : isCostEstimated ? 'estimated' : 'reported',
      activeMs: isTimeKnown ? Math.min(this.now, endsAt) - startedAt : null,
      isFinal: isUsageFinal
    }
  }

  private runOf(reference: string): Run {
    const run = [...this.runs.values()].find((entry) => entry.reference === reference)
    if (!run) {
      throw new Error('run_unknown')
    }
    return run
  }

  working(): Run[] {
    return [...this.runs.values()].filter((run) => this.progressOf(run).status === 'running')
  }

  /** What a request does whenever it arrives, however late. */
  deliver(send: TrialSend): LaunchReply {
    this.starts.push(send.operationId)
    const saved = this.receipts.get(send.operationId)
    if (saved) {
      return saved
    }
    if (this.isUnavailable) {
      return {
        status: 'not-started',
        reason: decisionReason('launcher_unavailable'),
        isUnavailable: true
      }
    }
    const refusal =
      this.now > send.expiresAt ? decisionReason('approval_expired') : this.refusalOf(send)
    const reply: LaunchReply = refusal
      ? { status: 'not-started', reason: refusal, isUnavailable: false }
      : { status: 'started', reference: `run-${this.runs.size + 1}` }
    this.receipts.set(send.operationId, reply)
    if (reply.status === 'started') {
      const { durationMs = 50 } = this.scriptOf(send.trial)
      this.runs.set(send.operationId, {
        reference: reply.reference,
        trial: send.trial,
        startedAt: this.now,
        endsAt: this.now + durationMs,
        isStopped: false
      })
      this.mostAtOnce = Math.max(this.mostAtOnce, this.working().length)
    }
    return reply
  }

  start(send: TrialSend): Promise<LaunchReply> {
    return this.call('start', () => this.deliver(send))
  }

  find(operationId: string): Promise<LaunchReply | { status: 'missing' }> {
    return this.call('find', () => this.receipts.get(operationId) ?? { status: 'missing' })
  }

  observe(reference: string): Promise<TrialProgress> {
    return this.call('observe', () => this.progressOf(this.runOf(reference)))
  }

  stop(operationId: string, reference: string): Promise<{ ended: boolean }> {
    return this.call('stop', () => {
      this.stops.push(operationId)
      const run = this.runOf(reference)
      if (!this.ignoresStops && !run.isStopped && this.now < run.endsAt) {
        run.isStopped = true
        run.endsAt = this.now
      }
      return { ended: !this.ignoresStops }
    })
  }

  score(trial: PlannedTrial): Promise<TrialResult | null> {
    return this.call('score', () =>
      this.isScorerReady
        ? fixtureResult(this.frozen, trial, {
            finishedAt: this.now,
            ...this.scriptOf(trial).result
          })
        : null
    )
  }
}
