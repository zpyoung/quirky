import type {
  TrajectoryBody,
  TrajectoryEnvelope,
  TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import type { LoopAttemptFinding } from '../fork-loops/loop-attempt-signals'
import { freezeShadowSnapshot, type ShadowRecording } from './shadow-recording'
import type { ShadowInputName, ShadowSubject } from './shadow-snapshot'

export const SUBJECT: ShadowSubject = {
  project: 'project-1',
  host: 'local',
  run: 'run-1',
  session: 'session-1',
  attempt: 'attempt-1',
  queueItem: null,
  iteration: { n: 5, attempt: 1 }
}

export const timeOf = (position: number) =>
  new Date(Date.UTC(2026, 11, 24, 10, 0, position)).toISOString()

export function trajectoryEvent(
  id: string,
  position: number,
  body: TrajectoryBody,
  envelope: Partial<TrajectoryEnvelope> = {}
): { position: number; event: TrajectoryEvent } {
  const { project, host, session, run, attempt } = SUBJECT
  return {
    position,
    event: {
      version: 1,
      id,
      revision: 1,
      source: { id: 'journal', epoch: 'epoch-1', sequence: { unknown: 'not_reported' } },
      observedAt: timeOf(position),
      scope: {
        project,
        host,
        session,
        run,
        attempt,
        objectiveRevision: 'goal-2',
        branch: null,
        turn: 'turn-1'
      },
      actor: { kind: 'host', id: null },
      span: id,
      parentSpan: null,
      provenance: { producer: 'fixture', producerVersion: '1', basis: 'observed' },
      snapshot: null,
      coverage: { status: 'complete', missing: [] },
      ...envelope,
      ...body
    }
  }
}

export const check = (
  id: string,
  position: number,
  status: 'passed' | 'failed' | 'pending',
  envelope?: Partial<TrajectoryEnvelope>
) => trajectoryEvent(id, position, { type: 'check', check: 'unit', status, evidence: [] }, envelope)

export const userAction = (
  id: string,
  position: number,
  action: 'steer' | 'stop' | 'answer' | 'deny'
) =>
  trajectoryEvent(
    id,
    position,
    { type: 'intervention', action },
    { actor: { kind: 'user', id: null } }
  )

export const turnEnd = (id: string, position: number) =>
  trajectoryEvent(id, position, { type: 'settlement', target: 'turn', outcome: 'success' })

export const usage = (id: string, position: number, cost: { micros: string } | null) =>
  trajectoryEvent(id, position, {
    type: 'usage',
    inference: id,
    model: { unknown: 'not_reported' },
    retryOf: null,
    charge: 'new',
    tokens: { input: 900, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
    cost: cost ? { currency: 'USD', quality: 'reported', ...cost } : { unknown: 'pricing_unknown' }
  })

/** As a loop reports it: approach A, then B, then A again, without a gain. */
export const ALTERNATION: LoopAttemptFinding = {
  version: 1,
  signal: 'alternation',
  scope: { objectiveRevision: 'goal-2', queueItemId: null, measureDefinition: null },
  confidence: 'high',
  evidence: {
    basis: 'tree',
    attempts: [
      { n: 3, attempt: 1 },
      { n: 4, attempt: 1 },
      { n: 5, attempt: 1 }
    ],
    reference: null,
    latest: null
  },
  minimumWindow: 3,
  missingEvidence: [],
  clearedBy: ['gain', 'steer-or-edit', 'new-approach', 'new-scope', 'new-input', 'healthy-sample'],
  olderAttemptsDropped: 0
}

const available = { supported: true, vetoes: [], estimate: { unknown: 'not_reported' } }
const NO_LIMIT = { costMicros: null, tokens: null, activeMs: null, iterations: null, resets: null }

/** Everything known, and nothing wrong. */
const QUIET_INPUTS = {
  objective: { revision: 'goal-2' },
  findings: [],
  budget: { currency: 'USD', remaining: NO_LIMIT },
  capabilities: {
    change_approach: available,
    independent_review: available,
    fresh_context: available,
    checkpoint_recovery: available
  },
  checkpoint: null,
  cooldowns: [],
  waits: [],
  steering: [],
  losses: { count: 0 }
}

export const remaining = (limits: Partial<Record<keyof typeof NO_LIMIT, unknown>>) => ({
  currency: 'USD',
  remaining: { ...NO_LIMIT, ...limits }
})

export function recordingOf(
  deliveries: ShadowRecording['deliveries'],
  inputs: Partial<Record<ShadowInputName, unknown>> = {}
): ShadowRecording {
  const recorded: ShadowRecording['inputs'][number][] = []
  const values: Partial<Record<ShadowInputName, unknown>> = { ...QUIET_INPUTS, ...inputs }
  let name: ShadowInputName
  for (name in values) {
    if (values[name] !== undefined) {
      recorded.push({ name, position: 10, value: values[name] })
    }
  }
  return { log: 'log-1', deliveries, inputs: recorded }
}

export const freezeAt = (recording: ShadowRecording, position = 20, subject = SUBJECT) =>
  freezeShadowSnapshot(recording, { position, at: timeOf(position), subject })
