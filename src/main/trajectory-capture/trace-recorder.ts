// Records one chat process's activity once collection is allowed: seals what the harness reports,
// adds what only the host knows, and counts whatever reached nobody. It knows no harness.

import {
  TRAJECTORY_BATCH_LIMIT,
  type Known,
  type TrajectoryEvent,
  type TrajectoryOrigin
} from '../../packages/plugin-sdk/trajectory'
import type { TrajectoryFact } from '../../shared/harness-bridge/trajectory-module-contract'
import type {
  TraceCollectionGate,
  TraceCollectionGrant,
  TraceCollectionScope,
  TraceToolDetail
} from './trace-collection-gate'
import {
  isHarnessFact,
  sealTraceEvent,
  traceEventId,
  traceToken,
  type HostTraceFact,
  type TraceAttempt
} from './trace-event-envelope'
import { TraceOpenCalls, type JournaledToolCall } from './trace-open-calls'

export type TraceOrigin =
  | { kind: 'new' | 'resume' }
  | { kind: 'fork' | 'reset'; parentAttempt: string }

export type TraceRecorderInput = {
  scope: TraceCollectionScope
  /** This process of the agent. */
  generation: string
  /** The agent program, which both names the harness's source and its version. */
  producer: string
  producerVersion: string | null
  gate: TraceCollectionGate
  log: (message: string, error?: unknown) => void
}

export type TraceSession = {
  attempt: string
  origin: TraceOrigin
  /** The chat's stored tool calls, newest last. */
  toolCalls: () => JournaledToolCall[]
}

export type TraceBatch = { epoch: string; lost: number; facts: readonly TrajectoryFact[] }

/** An earlier delivery is still on its way to the consumer. */
export class TraceRecorderBusyError extends Error {}

export class TraceRecorder {
  private session: TraceSession | null = null
  /** At most one delivery waits for the consumer, so a slow one can't fill the host's memory. */
  private delivering: Promise<unknown> | null = null
  private readonly calls = new TraceOpenCalls()
  /** Kept, so a launch that has to be sent again is the same event. */
  private launched: { project: string; event: TrajectoryEvent | null; kept: boolean } | null = null
  private sequence = 0
  private refused = 0
  private counted = ''

  constructor(private readonly input: TraceRecorderInput) {}

  opened(session: TraceSession): void {
    this.session = session
  }

  /** What the harness needs before it may observe anything; null while collection is not allowed. */
  collection(): { fingerprintKey: string } | null {
    const grant = this.session && this.grant()
    return grant ? { fingerprintKey: grant.fingerprintKey } : null
  }

  /** Null when nothing may be collected, and then nothing was read or kept either. Repeating a
   *  batch is safe. */
  async capture(
    batch: TraceBatch,
    turnOf: (run: number) => Promise<string | null | undefined>
  ): Promise<{ lost: number } | null> {
    if (!this.collection()) {
      return null
    }
    if (this.delivering) {
      throw new TraceRecorderBusyError()
    }
    const work = this.record(batch, turnOf)
    this.delivering = work.catch(() => {})
    try {
      return await work
    } finally {
      this.delivering = null
    }
  }

  /** The agent's process is gone, so whatever is still open ends here. */
  async close(): Promise<void> {
    await this.delivering
    const { session } = this
    if (!session || !this.grant()) {
      return
    }
    await this.settle((key) => this.calls.exited(session.toolCalls(), key))
  }

  private async record(
    { epoch, lost, facts }: TraceBatch,
    turnOf: (run: number) => Promise<string | null | undefined>
  ): Promise<{ lost: number } | null> {
    const turns = new Map<number, Known<string | null>>()
    for (const run of new Set(facts.flatMap(({ run }) => run ?? []))) {
      turns.set(run, (await turnOf(run)) ?? { unknown: 'turn_not_known' })
    }
    // Read after the last wait above, so nothing is delivered on a grant already withdrawn.
    const { session } = this
    const grant = this.grant()
    if (!session || !grant) {
      return null
    }
    const attempt = this.attempt(session, grant)
    const events: TrajectoryEvent[] = []
    const details: TraceToolDetail[] = []
    const { producer, producerVersion } = this.input
    for (const fact of facts) {
      const turn = fact.run === null ? null : (turns.get(fact.run) ?? null)
      const withdrawn = this.calls.withdrawnBy(fact)
      const recovery = withdrawn && {
        version: 1 as const,
        reconciliation: { supersedes: [traceEventId(attempt, withdrawn)], receipt: null }
      }
      const event = isHarnessFact(fact)
        ? sealTraceEvent({ ...fact, turn, ...(recovery ? { recovery } : {}) }, attempt, {
            source: `${producer}-extension`,
            epoch,
            producer,
            producerVersion
          })
        : null
      if (event) {
        events.push(event)
        if (fact.tool) {
          details.push({ event: event.id, ...fact.tool })
        }
      }
    }
    const launch = this.launch(session, grant)
    const refused =
      facts.length - events.length + (await this.deliver(grant, [...launch, ...events], details))
    if (this.launched) {
      this.launched.kept = true
    }
    // The answer to a batch can get lost; the batch then comes again and must not count twice.
    const identity = `${epoch}:${facts[0]?.sequence ?? 0}`
    if (this.counted !== identity) {
      this.counted = identity
      this.refused += refused
    }
    for (const event of events) {
      this.calls.seen(event)
    }
    const settled = events.flatMap(({ type, scope }) =>
      type === 'settlement' && typeof scope.turn === 'string' ? [scope.turn] : []
    )
    if (settled.length > 0 && this.calls.openIn(settled)) {
      await this.settle((key) => this.calls.settled(settled, session.toolCalls(), key))
    }
    return { lost: lost + this.refused }
  }

  private grant(): TraceCollectionGrant | null {
    return this.input.gate(this.input.scope)
  }

  private attempt(
    { attempt }: TraceSession,
    { project, fingerprintKey }: TraceCollectionGrant
  ): TraceAttempt {
    const { host, session } = this.input.scope
    return { project, fingerprintKey, host, session, attempt }
  }

  /** Writes the endings the host itself proved. */
  private async settle(endings: (fingerprintKey: string) => HostTraceFact[]): Promise<void> {
    const { session } = this
    const grant = this.grant()
    if (!session || !grant) {
      return
    }
    const facts = endings(grant.fingerprintKey)
    const events = facts.flatMap((fact) => this.hostEvent(fact, session, grant) ?? [])
    try {
      this.refused += facts.length - events.length + (await this.deliver(grant, events, []))
    } catch (error) {
      this.refused += facts.length
      this.input.log('Quirky could not record how some calls in a trace ended', error)
    }
  }

  private launch(session: TraceSession, grant: TraceCollectionGrant): TrajectoryEvent[] {
    if (this.launched?.project === grant.project) {
      const { event, kept } = this.launched
      return event && !kept ? [event] : []
    }
    const { generation, producer, scope } = this.input
    const { origin } = session
    const key = grant.fingerprintKey
    const from: TrajectoryOrigin = !('parentAttempt' in origin)
      ? origin
      : {
          kind: origin.kind,
          parent: {
            host: traceToken(key, scope.host),
            session: traceToken(key, scope.session),
            run: traceToken(key, scope.session),
            attempt: traceToken(key, origin.parentAttempt)
          },
          at: { unknown: 'not_reported' }
        }
    const event = this.hostEvent(
      {
        name: `launch:${generation}`,
        revision: 1,
        sequence: 1,
        observedAt: new Date().toISOString(),
        turn: null,
        branch: { unknown: 'not_reported' },
        actor: 'host',
        span: `launch-${generation}`,
        parentSpan: null,
        missing: [],
        body: {
          type: 'launch',
          agent: producer,
          model: { unknown: 'reported_per_request' },
          origin: from
        }
      },
      session,
      grant
    )
    this.launched = { project: grant.project, event, kept: false }
    return event ? [event] : []
  }

  private hostEvent(
    fact: HostTraceFact,
    session: TraceSession,
    grant: TraceCollectionGrant
  ): TrajectoryEvent | null {
    this.sequence += 1
    const { generation, producerVersion, producer } = this.input
    return sealTraceEvent({ ...fact, sequence: this.sequence }, this.attempt(session, grant), {
      source: 'quirky-host',
      epoch: generation,
      producer,
      producerVersion
    })
  }

  /** Hands the events over and returns how many the consumer did not keep. */
  private async deliver(
    grant: TraceCollectionGrant,
    events: readonly TrajectoryEvent[],
    details: readonly TraceToolDetail[]
  ): Promise<number> {
    let refused = 0
    for (let from = 0; from < events.length; from += TRAJECTORY_BATCH_LIMIT) {
      const receipts = await grant.consumer.accept(
        events.slice(from, from + TRAJECTORY_BATCH_LIMIT)
      )
      refused += receipts.filter(
        ({ status }) => status === 'dropped' || status === 'rejected'
      ).length
    }
    if (details.length > 0) {
      grant.recordToolDetails?.(details)
    }
    return refused
  }
}
