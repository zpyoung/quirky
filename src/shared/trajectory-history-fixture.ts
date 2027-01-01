// Builders for trajectory history tests: valid sanitized events with no raw text anywhere.

import type { CheckStatus } from '../packages/plugin-sdk/check-results'
import type { TrajectoryEvent, TrajectoryOutcome } from '../packages/plugin-sdk/trajectory'

export type FixtureScope = {
  project?: string
  host?: string
  session?: string
  run: string
  attempt: string
  branch?: string | null
  objectiveRevision?: string | null
  turn?: string | null
}

export const FIXTURE_SCOPE = { project: 'project-1', host: 'host-1' } as const

function scopeOf(partial: FixtureScope): TrajectoryEvent['scope'] {
  return {
    project: partial.project ?? FIXTURE_SCOPE.project,
    host: partial.host ?? FIXTURE_SCOPE.host,
    objectiveRevision:
      partial.objectiveRevision === undefined ? 'rev-1' : partial.objectiveRevision,
    session: partial.session ?? 'session-1',
    run: partial.run,
    attempt: partial.attempt,
    branch: partial.branch === undefined ? 'main' : partial.branch,
    turn: partial.turn === undefined ? 'turn-1' : partial.turn
  }
}

function envelope(
  id: string,
  sequence: number,
  scope: FixtureScope,
  span: string
): Pick<
  TrajectoryEvent,
  | 'version'
  | 'id'
  | 'revision'
  | 'source'
  | 'observedAt'
  | 'scope'
  | 'actor'
  | 'span'
  | 'parentSpan'
  | 'provenance'
  | 'snapshot'
  | 'coverage'
> {
  return {
    version: 1,
    id,
    revision: 1,
    source: { id: 'fixture', epoch: 'epoch-1', sequence },
    observedAt: new Date(Date.UTC(2026, 11, 24, 10, 0, 0) + sequence * 1000).toISOString(),
    scope: scopeOf(scope),
    actor: { kind: 'agent', id: 'main' },
    span,
    parentSpan: null,
    provenance: { producer: 'fixture', producerVersion: '1', basis: 'observed' },
    snapshot: null,
    coverage: { status: 'complete', missing: [] }
  }
}

export function launchEvent(id: string, sequence: number, scope: FixtureScope): TrajectoryEvent {
  return {
    ...envelope(id, sequence, scope, `launch-${id}`),
    type: 'launch',
    agent: 'fixture-agent',
    model: { provider: 'test', id: 'model-a' },
    origin: { kind: 'new' }
  }
}

export function usageEvent(
  id: string,
  sequence: number,
  scope: FixtureScope,
  options: {
    modelId?: string
    micros?: string
    inference?: string
    charge?: { unknown: string }
  } = {}
): TrajectoryEvent {
  return {
    ...envelope(id, sequence, scope, options.inference ?? `inference-${id}`),
    type: 'usage',
    inference: options.inference ?? `inference-${id}`,
    model: { provider: 'test', id: options.modelId ?? 'model-a' },
    retryOf: null,
    charge: options.charge ?? 'new',
    tokens: {
      input: 100,
      output: 10,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: { unknown: 'not_reported' }
    },
    cost: { currency: 'USD', micros: options.micros ?? '1000', quality: 'estimated' }
  }
}

export function toolStartedEvent(
  id: string,
  sequence: number,
  scope: FixtureScope,
  call: string,
  name: string
): TrajectoryEvent {
  return {
    ...envelope(id, sequence, scope, call),
    type: 'tool',
    phase: 'started',
    call,
    name,
    retryOf: null
  }
}

export function toolEndedEvent(
  id: string,
  sequence: number,
  scope: FixtureScope,
  call: string,
  name: string,
  outcome: TrajectoryOutcome
): TrajectoryEvent {
  return {
    ...envelope(id, sequence, scope, call),
    type: 'tool',
    phase: 'ended',
    call,
    name,
    outcome,
    durationMs: 10
  }
}

export function toolPair(
  prefix: string,
  sequence: number,
  scope: FixtureScope,
  call: string,
  name: string,
  outcome: TrajectoryOutcome
): TrajectoryEvent[] {
  return [
    toolStartedEvent(`${prefix}-start`, sequence, scope, call, name),
    toolEndedEvent(`${prefix}-end`, sequence + 1, scope, call, name, outcome)
  ]
}

export function editEvent(
  id: string,
  sequence: number,
  scope: FixtureScope,
  file: string
): TrajectoryEvent {
  return {
    ...envelope(id, sequence, scope, `edit-${id}`),
    type: 'edit',
    file,
    change: 'modified',
    addedLines: 1,
    removedLines: 0
  }
}

export function checkEvent(
  id: string,
  sequence: number,
  scope: FixtureScope,
  status: CheckStatus,
  name = 'test'
): TrajectoryEvent {
  return {
    ...envelope(id, sequence, scope, `check-${id}`),
    type: 'check',
    check: name,
    status,
    evidence: status === 'passed' ? [{ id: `evidence-${id}`, digest: null }] : []
  }
}

export function settlementEvent(
  id: string,
  sequence: number,
  scope: FixtureScope,
  outcome: TrajectoryOutcome
): TrajectoryEvent {
  return {
    ...envelope(id, sequence, scope, `settled-${id}`),
    type: 'settlement',
    target: 'attempt',
    outcome
  }
}

export function childEndedEvent(
  id: string,
  sequence: number,
  scope: FixtureScope,
  childAttempt: string,
  outcome: TrajectoryOutcome
): TrajectoryEvent {
  return {
    ...envelope(id, sequence, scope, `child-${id}`),
    type: 'child',
    phase: 'ended',
    child: {
      host: FIXTURE_SCOPE.host,
      session: scope.session ?? 'session-1',
      run: scope.run,
      attempt: childAttempt
    },
    outcome
  }
}
