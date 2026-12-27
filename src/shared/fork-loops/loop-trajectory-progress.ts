// Trajectory events as shared-matcher events, for consumers that already judge repetition,
// alternation and spend over sanitized sequences (loops, pipelines, evaluations). Advisory and
// read-only: it decides nothing, stores nothing and needs no trajectory database, so a disabled
// store or plugin simply yields no events. Only events the binding proves in-window are mapped;
// anything else is excluded behind a gap, never silently counted. Unknowns stay unknown: a
// trajectory check is the agent's own report, so `checkDelta` is `unknown` unless the binding
// joins the host's independent check for the attempt, and no gain, checkpoint or gate decision
// can be derived from the agent's report alone. A tool event names the tool, never the command
// it ran, so tool identity stays unavailable here and same-tool calls are never called
// identical. Cost is a separate usage fact and is never invented per call, so `costUsd` stays
// null rather than zero.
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
  /** The host's independent check outcome for one attempt; null leaves it unknown and unwatched. */
  attemptCheckOf?: (
    parts: TrajectoryAttemptParts
  ) => { delta: ProgressMatchEvent['checkDelta']; waiting: boolean } | null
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

function joinedCheck(
  event: TrajectoryEvent,
  binding: TrajectoryProgressBinding
): { delta: ProgressMatchEvent['checkDelta']; waiting: boolean } | null {
  const { project, host, session, run, attempt } = event.scope
  return binding.attemptCheckOf?.({ project, host, session, run, attempt }) ?? null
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
    checkDelta: joinedCheck(event, binding)?.delta ?? 'unknown',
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
  if (
    joinedCheck(event, binding)?.waiting &&
    (event.type === 'tool' || event.type === 'check' || event.type === 'edit')
  ) {
    return {
      ...base,
      kind: 'wait',
      phase: null,
      command: null,
      approach: null,
      outcome: 'unknown',
      materialChange: null,
      checkDelta: 'unknown',
      intent: null
    }
  }
  switch (event.type) {
    case 'tool': {
      if (event.phase !== 'ended') {
        return null
      }
      return {
        ...base,
        kind: 'command',
        phase: null,
        // The event names the tool, not the command it ran: identity unavailable, never inferred.
        command: null,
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

type PlacedItem = { kind: 'event'; event: TrajectoryEvent } | { kind: 'barrier'; id: string }

type LoosePlace = {
  id: string
  sourceId: string
  epoch: string
  sequence: number | null
  atText: string
  project: string | null
  host: string | null
  run: string | null
}

function stringField(value: Record<string, unknown>, key: string): string | null {
  const field = value[key]
  return typeof field === 'string' ? field : null
}

/** Identity fields a rejected input still carries, enough to place it or prove it foreign. */
function loosePlace(value: unknown): LoosePlace | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  // SAFETY: fields are read back through typeof checks below; nothing is trusted as typed.
  const record = value as Record<string, unknown>
  const id = stringField(record, 'id')
  const source = record['source']
  const scope = record['scope']
  if (
    id === null ||
    typeof source !== 'object' ||
    source === null ||
    typeof scope !== 'object' ||
    scope === null
  ) {
    return null
  }
  // SAFETY: same checked narrowing as above; every field passes stringField or typeof.
  const sourceRecord = source as Record<string, unknown>
  const scopeRecord = scope as Record<string, unknown>
  const sourceId = stringField(sourceRecord, 'id')
  const epoch = stringField(sourceRecord, 'epoch')
  if (sourceId === null || epoch === null) {
    return null
  }
  const sequence = sourceRecord['sequence']
  const observedAt = record['observedAt']
  return {
    id,
    sourceId,
    epoch,
    sequence: typeof sequence === 'number' ? sequence : null,
    atText: typeof observedAt === 'string' ? observedAt : '',
    project: stringField(scopeRecord, 'project'),
    host: stringField(scopeRecord, 'host'),
    run: stringField(scopeRecord, 'run')
  }
}

/** A barrier only where the rejected event could sit between this binding's own events. */
function relevantToBinding(place: LoosePlace, binding: TrajectoryProgressBinding): boolean {
  if (
    binding.project !== undefined &&
    place.project !== null &&
    place.project !== binding.project
  ) {
    return false
  }
  if (binding.host !== undefined && place.host !== null && place.host !== binding.host) {
    return false
  }
  if (binding.run != null && place.run !== null && place.run !== binding.run) {
    return false
  }
  return true
}

type RankedItem = PlacedItem & { seq: number | null; atText: string; sortId: string }

function keptEvents(events: readonly TrajectoryEvent[], binding: TrajectoryProgressBinding) {
  const held = new Map<string, TrajectoryEvent>()
  const barriers: LoosePlace[] = []
  let excluded = 0
  let unplaceable = false
  for (const value of events) {
    const read = readTrajectoryEvent(value)
    if (read.status !== 'read') {
      excluded += 1
      const place = loosePlace(value)
      if (place === null) {
        unplaceable = true
      } else if (relevantToBinding(place, binding)) {
        barriers.push(place)
      }
      continue
    }
    if (!inWindow(read.event, binding)) {
      excluded += 1
      const { event } = read
      barriers.push({
        id: event.id,
        sourceId: event.source.id,
        epoch: event.source.epoch,
        sequence: isTrajectoryUnknown(event.source.sequence) ? null : event.source.sequence,
        atText: isTrajectoryUnknown(event.observedAt) ? '' : event.observedAt,
        project: event.scope.project,
        host: event.scope.host,
        run: event.scope.run
      })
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
  // Rejected or out-of-window inputs that place inside a partition become barriers at
  // their ranked position instead of vanishing and inventing contiguity around them.
  const partitions = new Map<string, RankedItem[]>()
  const ranked = (
    item: PlacedItem,
    seq: number | null,
    atText: string,
    sortId: string
  ): RankedItem => ({
    ...item,
    seq,
    atText,
    sortId
  })
  for (const event of held.values()) {
    const boundary = JSON.stringify([event.source.id, event.source.epoch])
    const item = ranked(
      { kind: 'event', event },
      isTrajectoryUnknown(event.source.sequence) ? null : event.source.sequence,
      isTrajectoryUnknown(event.observedAt) ? '' : event.observedAt,
      event.id
    )
    const partition = partitions.get(boundary)
    if (partition) {
      partition.push(item)
    } else {
      partitions.set(boundary, [item])
    }
  }
  for (const place of barriers) {
    const boundary = JSON.stringify([place.sourceId, place.epoch])
    const partition = partitions.get(boundary)
    if (!partition) {
      continue
    }
    partition.push(
      ranked({ kind: 'barrier', id: place.id }, place.sequence, place.atText, place.id)
    )
  }
  const byRank = (left: RankedItem, right: RankedItem): number =>
    (left.seq ?? Number.MAX_SAFE_INTEGER) - (right.seq ?? Number.MAX_SAFE_INTEGER) ||
    (left.atText < right.atText ? -1 : left.atText > right.atText ? 1 : 0) ||
    (left.sortId < right.sortId ? -1 : left.sortId > right.sortId ? 1 : 0)
  // A partition mixing proved positions with unproved ones cannot be ordered without
  // inferring a suffix (or prefix) for the unproved items, so it fails closed: the
  // caller emits one gap and no actions from it. Independent proved partitions keep
  // their own evidence. An all-unproved partition with timestamps still orders by time.
  const poisoned = (items: RankedItem[]): boolean => {
    const hasKnown = items.some((item) => item.seq !== null)
    const hasUnknown = items.some((item) => item.seq === null)
    if (hasKnown && hasUnknown) {
      return true
    }
    return items.length > 1 && items.some((item) => item.seq === null && item.atText === '')
  }
  const ordered = [...partitions.entries()]
    .map(([boundary, items]) => ({
      boundary,
      items: items.sort(byRank),
      poisoned: poisoned(items)
    }))
    .sort((left, right) => {
      const firstOf = (items: RankedItem[]): number | null => {
        const event = items.find((item) => item.kind === 'event')?.event
        return event ? atOf(event) : null
      }
      const leftAt = firstOf(left.items)
      const rightAt = firstOf(right.items)
      if (leftAt !== rightAt) {
        return (leftAt ?? Infinity) - (rightAt ?? Infinity)
      }
      return left.boundary < right.boundary ? -1 : left.boundary > right.boundary ? 1 : 0
    })
    .map(({ boundary, items, poisoned: closed }) => ({ boundary, items, poisoned: closed }))
  return { partitions: ordered, excluded, unplaceable }
}

/**
 * In-window trajectory events as matcher events, in one deterministic order whatever the
 * delivery order was. A repeated delivery counts once, at its newest revision. Excluded,
 * incomplete or unplaceable evidence appears as a barrier gap at its ranked position (or a
 * leading gap when it cannot be placed), so a run is never claimed across it and incomplete
 * evidence never supplies a positive run. Empty input, or nothing proven in-window, yields
 * no action events.
 */
export function trajectoryProgressEvents(
  events: readonly TrajectoryEvent[],
  binding: TrajectoryProgressBinding
): ProgressMatchEvent[] {
  const { partitions, excluded, unplaceable } = keptEvents(events, binding)
  if (unplaceable) {
    // An input that cannot be placed anywhere may belong between any two kept events:
    // no contiguity is claimed, so no action event is recommended from this slice.
    return [gapEvent('trajectory-unplaceable')]
  }
  const mapped: ProgressMatchEvent[] = []
  if (excluded > 0) {
    mapped.push(gapEvent('trajectory-excluded'))
  }
  let firstPartition = true
  for (const partition of partitions) {
    if (!firstPartition) {
      const firstEvent = partition.items.find((item) => item.kind === 'event')?.event
      mapped.push(
        gapEvent(
          digest(
            `boundary:${firstEvent?.source.id ?? 'barrier'}:${firstEvent?.source.epoch ?? 'unknown'}`
          )
        )
      )
    }
    firstPartition = false
    if (partition.poisoned) {
      mapped.push(gapEvent(digest(`unorderable:${partition.boundary}`)))
      continue
    }
    for (const item of partition.items) {
      if (item.kind === 'barrier') {
        mapped.push(gapEvent(digest(`barrier:${item.id}`)))
        continue
      }
      const event = item.event
      if (isCourseChange(event)) {
        mapped.push(gapEvent(digest(`course:${event.id}`)))
        continue
      }
      if (event.coverage.status !== 'complete' || event.coverage.missing.length > 0) {
        // Incomplete evidence barriers here and contributes no action: a partial
        // record can neither supply a positive run nor be skipped over silently.
        mapped.push(gapEvent(digest(`incomplete:${event.id}`)))
        continue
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
