// Records one chat process's activity once collection is allowed: seals what the harness reports,
// adds what only the host knows, and counts whatever reached nobody. It knows no harness.

import {
  TRAJECTORY_BATCH_LIMIT,
  type Known,
  type TrajectoryEvent,
  type TrajectoryOrigin
} from '../../packages/plugin-sdk/trajectory'
import { trajectoryKeyDigest } from '../../packages/plugin-sdk/trajectory-fingerprint'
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
import { TraceOpenTurns, type JournaledTurn } from './trace-open-turns'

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
  turns: () => JournaledTurn[]
}

export type TraceBatch = {
  epoch: string
  key: string
  lost: number
  facts: readonly TrajectoryFact[]
}

/** What this process has put under one project and key. Another key starts a trace of its own. */
type RecordedTrace = {
  project: string
  fingerprintKey: string
  epoch: string
  sequence: number
  calls: TraceOpenCalls
  turns: TraceOpenTurns
  /** Kept, so a launch that has to be sent again is the same event. */
  launch: { event: TrajectoryEvent | null; kept: boolean } | null
}

function isUnder(trace: RecordedTrace, grant: TraceCollectionGrant): boolean {
  return trace.project === grant.scope.project && trace.fingerprintKey === grant.fingerprintKey
}

/** An earlier delivery is still on its way to the consumer. */
export class TraceRecorderBusyError extends Error {}

export class TraceRecorder {
  private session: TraceSession | null = null
  /** At most one delivery waits for the consumer, so a slow one can't fill the host's memory. */
  private delivering: Promise<unknown> | null = null
  private trace: RecordedTrace | null = null
  private traces = 0
  private refused = 0
  private counted = ''

  constructor(private readonly input: TraceRecorderInput) {}

  opened(session: TraceSession): void {
    this.session = session
  }

  /** What the harness needs before it may observe anything; null while collection is not allowed. */
  async collection(): Promise<{ fingerprintKey: string } | null> {
    const grant = this.session && (await this.grant())
    return grant ? { fingerprintKey: grant.fingerprintKey } : null
  }

  /** Null when nothing may be collected, or only under another key, and then nothing was read or
   *  kept either. Repeating a batch is safe. */
  async capture(
    batch: TraceBatch,
    turnOf: (run: number) => Promise<string | null | undefined>
  ): Promise<{ lost: number } | null> {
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

  /** The agent's process is gone and the chat stored how it left everything, so whatever is still
   *  open ends here. */
  async close(): Promise<void> {
    await this.delivering
    const { session } = this
    if (session) {
      await this.settle(({ calls, turns, fingerprintKey }) => [
        ...calls.exited(session.toolCalls(), fingerprintKey),
        ...turns.exited(session.turns(), fingerprintKey)
      ])
    }
  }

  /** Null under any key but the one asked for. */
  private async grantUnder(key: string): Promise<TraceCollectionGrant | null> {
    const grant = this.session && (await this.grant())
    return grant && trajectoryKeyDigest(grant.fingerprintKey) === key ? grant : null
  }

  private async record(
    { epoch, key, lost, facts }: TraceBatch,
    turnOf: (run: number) => Promise<string | null | undefined>
  ): Promise<{ lost: number } | null> {
    if (!(await this.grantUnder(key))) {
      return null
    }
    const turns = new Map<number, Known<string | null>>()
    for (const run of new Set(facts.flatMap(({ run }) => run ?? []))) {
      turns.set(run, (await turnOf(run)) ?? { unknown: 'turn_not_known' })
    }
    // Read again after the waits above. Whoever accepts the events checks once more.
    const grant = await this.grantUnder(key)
    const { session } = this
    if (!session || !grant) {
      return null
    }
    const trace = this.traceUnder(grant)
    const attempt = this.attempt(session, grant)
    const events: TrajectoryEvent[] = []
    const details: TraceToolDetail[] = []
    const { producer, producerVersion } = this.input
    for (const fact of facts) {
      const turn = fact.run === null ? null : (turns.get(fact.run) ?? null)
      const withdrawn = trace.calls.withdrawnBy(fact)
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
    const launch = this.launch(session, grant, trace, facts)
    const unkept = await this.deliver(grant, [...launch, ...events], details)
    if (unkept === null) {
      return null
    }
    const refused = facts.length - events.length + unkept
    if (trace.launch) {
      trace.launch.kept = true
    }
    // The answer to a batch can get lost; the batch then comes again and must not count twice.
    const identity = `${epoch}:${facts[0]?.sequence ?? 0}`
    if (this.counted !== identity) {
      this.counted = identity
      this.refused += refused
    }
    for (const event of events) {
      trace.calls.seen(event)
      trace.turns.seen(event)
    }
    const settled = events.flatMap(({ type, scope }) =>
      type === 'settlement' && typeof scope.turn === 'string' ? [scope.turn] : []
    )
    if (settled.length > 0 && trace.calls.openIn(settled)) {
      await this.settle(({ calls, fingerprintKey }) =>
        calls.settled(settled, session.toolCalls(), fingerprintKey)
      )
    }
    return { lost: lost + this.refused }
  }

  private async grant(): Promise<TraceCollectionGrant | null> {
    return this.input.gate(this.input.scope)
  }

  private attempt(
    { attempt }: TraceSession,
    { scope, fingerprintKey }: TraceCollectionGrant
  ): TraceAttempt {
    return { ...scope, fingerprintKey, attempt }
  }

  private traceUnder(grant: TraceCollectionGrant): RecordedTrace {
    if (!this.trace || !isUnder(this.trace, grant)) {
      const { fingerprintKey } = grant
      this.traces += 1
      this.trace = {
        project: grant.scope.project,
        fingerprintKey,
        epoch: `${this.input.generation}.${this.traces}`,
        sequence: 0,
        calls: new TraceOpenCalls(this.input.scope.agent),
        turns: new TraceOpenTurns(),
        launch: null
      }
    }
    return this.trace
  }

  /** Writes the endings the host itself proved, unless their trace is no longer the current one. */
  private async settle(endings: (trace: RecordedTrace) => HostTraceFact[]): Promise<void> {
    let facts: HostTraceFact[] = []
    try {
      const grant = await this.grant()
      const { session, trace } = this
      if (!session || !trace || !grant || !isUnder(trace, grant)) {
        return
      }
      facts = endings(trace)
      const events = facts.flatMap((fact) => this.hostEvent(fact, session, grant, trace) ?? [])
      // After an end of collection there is no trace left to say what it misses.
      this.refused += facts.length - events.length + ((await this.deliver(grant, events, [])) ?? 0)
    } catch (error) {
      this.refused += facts.length
      this.input.log('Quirky could not record how some calls in a trace ended', error)
    }
  }

  private launch(
    session: TraceSession,
    grant: TraceCollectionGrant,
    trace: RecordedTrace,
    facts: readonly TrajectoryFact[]
  ): TrajectoryEvent[] {
    if (trace.launch) {
      const { event, kept } = trace.launch
      return event && !kept ? [event] : []
    }
    const { generation, producer } = this.input
    const { origin } = session
    const key = grant.fingerprintKey
    const from: TrajectoryOrigin = !('parentAttempt' in origin)
      ? origin
      : {
          kind: origin.kind,
          parent: {
            host: traceToken(key, grant.scope.host),
            session: traceToken(key, grant.scope.session),
            run: traceToken(key, grant.scope.session),
            attempt: traceToken(key, origin.parentAttempt)
          },
          at: { unknown: 'not_reported' }
        }
    const event = this.hostEvent(
      {
        name: `launch:${generation}`,
        revision: 1,
        sequence: 1,
        // As old as what it caused, which waited to be delivered.
        observedAt: facts.map((fact) => fact.observedAt).sort()[0] ?? new Date().toISOString(),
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
      grant,
      trace
    )
    trace.launch = { event, kept: false }
    return event ? [event] : []
  }

  private hostEvent(
    fact: HostTraceFact,
    session: TraceSession,
    grant: TraceCollectionGrant,
    trace: RecordedTrace
  ): TrajectoryEvent | null {
    trace.sequence += 1
    const { producerVersion, producer } = this.input
    return sealTraceEvent({ ...fact, sequence: trace.sequence }, this.attempt(session, grant), {
      source: 'quirky-host',
      epoch: trace.epoch,
      producer,
      producerVersion
    })
  }

  /** Hands the events over and returns how many were not kept, or null if collection has ended. */
  private async deliver(
    grant: TraceCollectionGrant,
    events: readonly TrajectoryEvent[],
    details: readonly TraceToolDetail[]
  ): Promise<number | null> {
    let refused = 0
    for (let from = 0; from < events.length; from += TRAJECTORY_BATCH_LIMIT) {
      const receipts = await grant.accept(events.slice(from, from + TRAJECTORY_BATCH_LIMIT))
      if (receipts === null) {
        return null
      }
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
