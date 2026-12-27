// Trajectory events as shared-matcher events, for consumers that already judge repetition,
// alternation and spend over sanitized sequences (loops, pipelines, evaluations). Advisory and
// read-only: it decides nothing, stores nothing and needs no trajectory database, so a disabled
// store or plugin simply yields no events. Only events the binding proves in-window are mapped;
// anything else is excluded behind a gap, never silently counted. Unknowns stay unknown: a
// trajectory check is the agent's own report, so `checkDelta` is always `unknown` here and no
// gain, checkpoint or gate decision can be derived from it. Cost is a separate usage fact and is
// never invented per call, so `costUsd` stays null rather than zero.
import {
  isTrajectoryUnknown,
  readTrajectoryEvent,
  type TrajectoryEvent,
  type Known,
  type TrajectoryOutcome
} from '../../packages/plugin-sdk/trajectory'
import {
  matchProgressEvents,
  type ProgressMatchActor,
  type ProgressMatchEvent,
  type ProgressMatcherOptions,
  type ProgressMatchResult
} from '../../packages/plugin-sdk/progress-matcher'
import { sha256 } from '../sha256'
import { loopMatcherScope } from './loop-progress-matcher'

/** The attempt a trajectory event belongs to, as a host names it for its own records. */
export type TrajectoryAttemptParts = {
  project: string
  host: string
  session: string
  run: string
  attempt: string
}

export type TrajectoryProgressBinding = {
  /** Matcher scope the caller derived for this window; never taken from an event. */
  scope: string
  project?: string
  host?: string
  run?: string | null
  /** When set, only events proving this objective revision are in-window. */
  objectiveRevision?: string | null
  /** Names a trajectory attempt in the caller's own attempt terms; unmapped attempts stay opaque. */
  attemptOf?: (parts: TrajectoryAttemptParts) => string | null
}

/** The binding one loop objective/queue window reads trajectory evidence under. */
export function loopTrajectoryBinding(
  loopId: string,
  objectiveRevision: string,
  queueItemId: string | null,
  extra: Omit<TrajectoryProgressBinding, 'scope'> = {}
): TrajectoryProgressBinding {
  return {
    ...extra,
    scope: loopMatcherScope(loopId, objectiveRevision, queueItemId),
    objectiveRevision
  }
}

const TOKENISH = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/

function digest(value: string): string {
  return Array.from(sha256(new TextEncoder().encode(value)), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')
}

function gapEvent(id: string): ProgressMatchEvent {
  return {
    id,
    kind: 'gap',
    scope: 'unknown',
    actor: 'host',
    at: null,
    attempt: null,
    input: null,
    command: null,
    approach: null,
    outcome: 'unknown',
    errorSignature: null,
    materialChange: null,
    checkDelta: 'unknown',
    costUsd: null,
    intent: null,
    phase: null
  }
}

function atOf(event: TrajectoryEvent): number | null {
  if (isTrajectoryUnknown(event.observedAt)) {
    return null
  }
  const parsed = Date.parse(event.observedAt)
  return Number.isFinite(parsed) ? parsed : null
}

function attemptToken(event: TrajectoryEvent, binding: TrajectoryProgressBinding): string {
  const { project, host, session, run, attempt } = event.scope
  const mapped = binding.attemptOf?.({ project, host, session, run, attempt })
  return mapped && TOKENISH.test(mapped) ? mapped : digest(`${run}\n${attempt}`)
}

function actorOf(event: TrajectoryEvent): ProgressMatchActor {
  switch (event.actor.kind) {
    case 'user':
      return 'user'
    case 'subagent':
      return 'child'
    case 'host':
    case 'unknown':
      return 'host'
    default:
      return 'agent'
  }
}

function outcomeOf(outcome: Known<TrajectoryOutcome>): ProgressMatchEvent['outcome'] {
  if (isTrajectoryUnknown(outcome)) {
    return 'unknown'
  }
  return outcome === 'success' ? 'succeeded' : outcome === 'failure' ? 'failed' : 'unknown'
}

function snapshotDigest(event: TrajectoryEvent): string | null {
  const { snapshot } = event
  if (isTrajectoryUnknown(snapshot) || snapshot === null) {
    return null
  }
  return digest(`snapshot:${snapshot.id}:${snapshot.digest ?? ''}`)
}

function inWindow(event: TrajectoryEvent, binding: TrajectoryProgressBinding): boolean {
  const { scope } = event
  if (binding.project !== undefined && scope.project !== binding.project) {
    return false
  }
  if (binding.host !== undefined && scope.host !== binding.host) {
    return false
  }
  if (binding.run != null && scope.run !== binding.run) {
    return false
  }
  if (binding.objectiveRevision != null) {
    return (
      !isTrajectoryUnknown(scope.objectiveRevision) &&
      scope.objectiveRevision === binding.objectiveRevision
    )
  }
  return true
}

function baseOf(
  event: TrajectoryEvent,
  binding: TrajectoryProgressBinding
): Omit<ProgressMatchEvent, 'kind' | 'phase'> {
  return {
    id: event.id,
    scope: binding.scope,
    actor: actorOf(event),
    at: atOf(event),
    attempt: attemptToken(event, binding),
    input: snapshotDigest(event),
    command: null,
    approach: null,
    outcome: 'unknown',
    errorSignature: null,
    materialChange: null,
    checkDelta: 'unknown',
    costUsd: null,
    intent: null
  }
}

function isCourseChange(event: TrajectoryEvent): boolean {
  if (event.type === 'compaction') {
    return true
  }
  return (
    event.type === 'intervention' &&
    (event.action === 'steer' || event.action === 'stop' || event.action === 'override')
  )
}

/** The matcher event one kept trajectory event proves, or null when it proves no action. */
function mappedEvent(
  event: TrajectoryEvent,
  binding: TrajectoryProgressBinding
): ProgressMatchEvent | null {
  const base = baseOf(event, binding)
  switch (event.type) {
    case 'tool': {
      if (event.phase !== 'ended') {
        return null
      }
      return {
        ...base,
        kind: 'command',
        phase: null,
        command: isTrajectoryUnknown(event.name) ? null : digest(`tool:${event.name}`),
        outcome: outcomeOf(event.outcome)
      }
    }
    case 'check': {
      const status = event.status
      return {
        ...base,
        kind: 'check',
        phase: null,
        command: digest(`check:${event.check}`),
        outcome: status === 'passed' ? 'succeeded' : status === 'failed' ? 'failed' : 'unknown'
      }
    }
    case 'edit': {
      const file = isTrajectoryUnknown(event.file) ? null : event.file
      return {
        ...base,
        kind: 'edit',
        phase: null,
        command: file === null ? null : digest(`edit:${file}`),
        approach: file === null ? null : digest(`file:${file}`),
        materialChange: true
      }
    }
    case 'child': {
      const child = isTrajectoryUnknown(event.child) ? null : event.child
      const command = child === null ? null : digest(`child:${child.run}:${child.attempt}`)
      return event.phase === 'started'
        ? { ...base, kind: 'delegate', phase: 'start', command }
        : {
            ...base,
            kind: 'delegate',
            phase: 'complete',
            command,
            outcome: outcomeOf(event.outcome)
          }
    }
    default:
      return null
  }
}

function keptEvents(events: readonly TrajectoryEvent[], binding: TrajectoryProgressBinding) {
  const held = new Map<string, TrajectoryEvent>()
  let excluded = 0
  for (const value of events) {
    const read = readTrajectoryEvent(value)
    if (read.status !== 'read' || !inWindow(read.event, binding)) {
      excluded += 1
      continue
    }
    const { event } = read
    const key = JSON.stringify([event.scope.project, event.scope.host, event.id])
    const current = held.get(key)
    if (!current || event.revision > current.revision) {
      held.set(key, event)
    }
  }
  // Order is proved only inside one source and epoch: counters restart per source, so
  // raw sequences from different sources or epochs claim no relation. Each partition is
  // ordered by the summarizer's rank (sequence, then observed time, then id); the caller
  // inserts a gap between partitions so no run is ever joined across an unproved boundary.
  const partitions = new Map<string, TrajectoryEvent[]>()
  for (const event of held.values()) {
    const boundary = JSON.stringify([event.source.id, event.source.epoch])
    const partition = partitions.get(boundary)
    if (partition) {
      partition.push(event)
    } else {
      partitions.set(boundary, [event])
    }
  }
  const byRank = (left: TrajectoryEvent, right: TrajectoryEvent): number => {
    const leftSeq = isTrajectoryUnknown(left.source.sequence)
      ? Number.MAX_SAFE_INTEGER
      : left.source.sequence
    const rightSeq = isTrajectoryUnknown(right.source.sequence)
      ? Number.MAX_SAFE_INTEGER
      : right.source.sequence
    if (leftSeq !== rightSeq) {
      return leftSeq - rightSeq
    }
    const leftAt = isTrajectoryUnknown(left.observedAt) ? '' : left.observedAt
    const rightAt = isTrajectoryUnknown(right.observedAt) ? '' : right.observedAt
    if (leftAt !== rightAt) {
      return leftAt < rightAt ? -1 : 1
    }
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
  }
  const ordered = [...partitions.entries()]
    .map(([boundary, events]) => ({ boundary, events: events.sort(byRank) }))
    .sort((left, right) => {
      const leftAt = left.events[0] ? atOf(left.events[0]) : null
      const rightAt = right.events[0] ? atOf(right.events[0]) : null
      if (leftAt !== rightAt) {
        return (leftAt ?? Infinity) - (rightAt ?? Infinity)
      }
      return left.boundary < right.boundary ? -1 : left.boundary > right.boundary ? 1 : 0
    })
    .map(({ events }) => events)
  return { partitions: ordered, excluded }
}

/**
 * In-window trajectory events as matcher events, in one deterministic order whatever the
 * delivery order was. A repeated delivery counts once, at its newest revision. Excluded or
 * incomplete evidence appears as a leading or course-change gap, so a run is never claimed
 * across it. Empty input, or nothing proven in-window, yields no action events.
 */
export function trajectoryProgressEvents(
  events: readonly TrajectoryEvent[],
  binding: TrajectoryProgressBinding
): ProgressMatchEvent[] {
  const { partitions, excluded } = keptEvents(events, binding)
  const mapped: ProgressMatchEvent[] = []
  if (excluded > 0) {
    mapped.push(gapEvent('trajectory-excluded'))
  }
  let gappedAttempt: string | null = null
  let firstPartition = true
  for (const partition of partitions) {
    if (!firstPartition) {
      mapped.push(
        gapEvent(digest(`boundary:${partition[0].source.id}:${partition[0].source.epoch}`))
      )
      gappedAttempt = null
    }
    firstPartition = false
    for (const event of partition) {
      if (isCourseChange(event)) {
        mapped.push(gapEvent(digest(`course:${event.id}`)))
        gappedAttempt = null
        continue
      }
      const attempt = attemptToken(event, binding)
      const incomplete = event.coverage.status !== 'complete' || event.coverage.missing.length > 0
      if (incomplete && gappedAttempt !== attempt) {
        mapped.push(gapEvent(digest(`incomplete:${event.id}`)))
        gappedAttempt = attempt
      }
      const step = mappedEvent(event, binding)
      if (step) {
        mapped.push(step)
      }
    }
  }
  return mapped
}

/** Advisory matcher findings over in-window trajectory evidence. Decides nothing. */
export function trajectoryProgressFindings(
  events: readonly TrajectoryEvent[],
  binding: TrajectoryProgressBinding,
  options?: ProgressMatcherOptions
): ProgressMatchResult {
  return matchProgressEvents(trajectoryProgressEvents(events, binding), {
    ending: 'running',
    ...options
  })
}
