// Which tool calls and children a trace still has open, and how the host ends the ones whose own
// ending never came: with the chat's stored result, or with the exit it watched.

import type {
  Known,
  TrajectoryBody,
  TrajectoryEvent,
  TrajectoryOutcome
} from '../../packages/plugin-sdk/trajectory'
import { trajectoryCallDigest } from '../../packages/plugin-sdk/trajectory-fingerprint'
import type { AgentJournalToolCallItem } from '../../shared/agent-session-journal-types'
import { toolOutcome, type StoredCallEnd } from '../../shared/agent-trajectory/journal-events'
import type { TrajectoryFact } from '../../shared/harness-bridge/trajectory-module-contract'
import type { HostTraceFact } from './trace-event-envelope'

const REMEMBERED_CALLS = 1024

export type JournaledToolCall = StoredCallEnd & Pick<AgentJournalToolCallItem, 'callId'>
type Started = Extract<TrajectoryEvent, { phase: 'started' }>
type Ending = Pick<HostTraceFact, 'body' | 'missing' | 'recovery'>

export const PROCESS_EXITED = {
  version: 1,
  interruption: { cause: 'process_exited', effect: { unknown: 'not_observed' } }
} as const

/** Null for a call the chat stored no result for: still running, or cut off with its turn. */
function storedOutcome(call: JournaledToolCall, agent: string): Known<TrajectoryOutcome> | null {
  return call.state === 'running' || call.endedAs !== undefined ? null : toolOutcome(call, agent)
}

function endedBody(started: Started, outcome: Known<TrajectoryOutcome>): TrajectoryBody {
  return started.type === 'child'
    ? { type: 'child', phase: 'ended', child: started.child, outcome }
    : {
        type: 'tool',
        phase: 'ended',
        call: started.call,
        name: started.name,
        outcome,
        durationMs: { unknown: 'not_reported' }
      }
}

export function remember<T>(held: Map<string, T>, key: string, value: T): void {
  held.set(key, value)
  if (held.size > REMEMBERED_CALLS) {
    held.delete(held.keys().next().value ?? key)
  }
}

export class TraceOpenCalls {
  /** By span, which a start and its end share. */
  private readonly open = new Map<string, Started>()
  /** Endings the host wrote, by span. */
  private readonly hostEndings = new Map<string, string>()

  constructor(private readonly agent: string) {}

  seen(event: TrajectoryEvent): void {
    if (event.type !== 'tool' && event.type !== 'child') {
      return
    }
    if (event.phase === 'ended') {
      this.open.delete(event.span)
    } else if (!this.hostEndings.has(event.span)) {
      remember(this.open, event.span, event)
    }
  }

  openIn(turns: readonly string[]): boolean {
    return [...this.open.values()].some(({ scope }) => isIn(turns, scope.turn))
  }

  /** The host's ending that the harness's own, arriving after it, withdraws. */
  withdrawnBy({ body, span }: TrajectoryFact): string | undefined {
    return body.phase === 'ended' ? this.hostEndings.get(span) : undefined
  }

  /** A turn is over: calls the chat stored a result for have ended, whoever lost the news. */
  settled(
    turns: readonly string[],
    journaled: readonly JournaledToolCall[],
    fingerprintKey: string
  ): HostTraceFact[] {
    const stored = this.storedOutcomes(journaled, fingerprintKey)
    return [...this.open.values()].flatMap((started) => {
      const outcome = isIn(turns, started.scope.turn) ? stored(started) : undefined
      return outcome
        ? [this.end(started, { body: endedBody(started, outcome), missing: ['harness_ending'] })]
        : []
    })
  }

  exited(journaled: readonly JournaledToolCall[], fingerprintKey: string): HostTraceFact[] {
    const stored = this.storedOutcomes(journaled, fingerprintKey)
    return [...this.open.values()].map((started) => {
      const outcome = stored(started)
      return this.end(
        started,
        outcome
          ? { body: endedBody(started, outcome), missing: ['harness_ending'] }
          : {
              body: endedBody(started, 'interruption'),
              missing: ['harness_ending'],
              recovery: PROCESS_EXITED
            }
      )
    })
  }

  /** A call's ID ends with the keyed digest of the provider's, which the chat stores too. */
  private storedOutcomes(journaled: readonly JournaledToolCall[], fingerprintKey: string) {
    const outcomes = new Map(
      journaled.flatMap((call) => {
        const outcome = call.callId === undefined ? null : storedOutcome(call, this.agent)
        return outcome && call.callId !== undefined
          ? [[trajectoryCallDigest(fingerprintKey, call.callId), outcome] as const]
          : []
      })
    )
    return (started: Started) =>
      started.type === 'tool' ? outcomes.get(started.call.split('.').at(-1) ?? '') : undefined
  }

  private end(started: Started, ending: Ending): HostTraceFact {
    const { span, scope, parentSpan } = started
    const name = `host-end:${span}`
    this.open.delete(span)
    remember(this.hostEndings, span, name)
    return {
      name,
      revision: 1,
      sequence: 1,
      observedAt: new Date().toISOString(),
      branch: scope.branch ?? { unknown: 'not_reported' },
      turn: scope.turn,
      actor: 'host',
      span,
      parentSpan,
      ...ending
    }
  }
}

function isIn(turns: readonly string[], turn: unknown): boolean {
  return typeof turn === 'string' && turns.includes(turn)
}
