// Turns a sanitized fact into a trajectory event: whose it is, where it came from and an ID that
// every delivery of the fact shares.

import {
  readTrajectoryEvent,
  type Known,
  type TrajectoryBody,
  type TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import { trajectoryFingerprint } from '../../packages/plugin-sdk/trajectory-fingerprint'
import { plainToken } from '../../shared/agent-trajectory/trajectory-token'
import type { TrajectoryFact } from '../../shared/harness-bridge/trajectory-module-contract'

/** One continuous history of one agent: its chat, and the agent's own session as the attempt. */
export type TraceAttempt = {
  project: string
  fingerprintKey: string
  host: string
  session: string
  attempt: string
}

export type TraceProducer = {
  source: string
  epoch: string
  producer: string
  producerVersion: string | null
}

/** What a harness may say about itself; the host writes launches. */
const HARNESS_FACTS = ['usage', 'tool', 'child', 'edit', 'compaction', 'intervention', 'settlement']

/** An ID the event format has no room for travels as its fingerprint. */
export function traceToken(key: string, value: string): string {
  return plainToken(value) ?? trajectoryFingerprint(key, 'identifier', value)
}

export function traceEventId(attempt: TraceAttempt, name: string): string {
  const { fingerprintKey, host, session, attempt: id } = attempt
  return trajectoryFingerprint(fingerprintKey, 'event', JSON.stringify([host, session, id, name]))
}

export type HostTraceFact = Omit<TrajectoryFact, 'actor' | 'body' | 'run' | 'tool'> & {
  actor: 'agent' | 'unknown' | 'host'
  body: TrajectoryBody
  turn: Known<string | null>
  recovery?: TrajectoryEvent['recovery']
}

/** Null for a fact the event format does not allow. */
export function sealTraceEvent(
  fact: Omit<HostTraceFact, 'body'> & { body: Record<string, unknown> },
  attempt: TraceAttempt,
  { source, epoch, producer, producerVersion }: TraceProducer
): TrajectoryEvent | null {
  const { fingerprintKey: key, project, host, session } = attempt
  const read = readTrajectoryEvent({
    ...fact.body,
    version: 1,
    id: traceEventId(attempt, fact.name),
    revision: fact.revision,
    source: { id: source, epoch, sequence: fact.sequence },
    observedAt: fact.observedAt,
    scope: {
      project,
      host: traceToken(key, host),
      objectiveRevision: { unknown: 'not_reported' },
      session: traceToken(key, session),
      run: traceToken(key, session),
      attempt: traceToken(key, attempt.attempt),
      branch: fact.branch,
      turn: typeof fact.turn === 'string' ? traceToken(key, fact.turn) : fact.turn
    },
    actor: { kind: fact.actor, id: null },
    span: fact.span,
    parentSpan: fact.parentSpan,
    provenance: {
      producer,
      producerVersion:
        producerVersion === null ? { unknown: 'not_reported' } : traceToken(key, producerVersion),
      basis: 'observed'
    },
    snapshot: { unknown: 'not_captured' },
    coverage: {
      status: fact.missing.length === 0 ? 'complete' : 'partial',
      missing: fact.missing
    },
    ...(fact.recovery ? { recovery: fact.recovery } : {})
  })
  return read.status === 'read' ? read.event : null
}

export function isHarnessFact({ body }: TrajectoryFact): boolean {
  return typeof body.type === 'string' && HARNESS_FACTS.includes(body.type)
}
