import { canonicalJson } from './trajectory-canonical-json.js'
import { isTrajectoryUnknown } from './trajectory-event.js'

const PHASED = ['tool', 'child']
const EXECUTED = ['tool', 'child', 'usage']
const unknown = (reason) => ({ unknown: reason })
const keyOf = (...parts) => JSON.stringify(parts)
const attemptKey = ({ project, host, run, attempt }) => keyOf(project, host, run, attempt)

function byText(read) {
  return (left, right) => {
    const [a, b] = [read(left), read(right)]
    return a < b ? -1 : a > b ? 1 : 0
  }
}

const sorted = (values) => [...new Set(values)].sort()

function grouped(values, key) {
  const groups = new Map()
  for (const value of values) {
    const name = key(value)
    const group = groups.get(name)
    if (group) {
      group.push(value)
    } else {
      groups.set(name, [value])
    }
  }
  return groups
}

/** One answer whatever the delivery order: the only known value, else an explicit unknown. */
function agreed(values, { missing, conflict }) {
  const distinct = new Map(values.map((value) => [canonicalJson(value), value]))
  const certain = [...distinct.values()].filter((value) => !isTrajectoryUnknown(value))
  if (certain.length > 0) {
    return certain.length === 1 ? certain[0] : unknown(conflict)
  }
  return distinct.size > 0 ? distinct.get([...distinct.keys()].sort()[0]) : unknown(missing)
}

function recoveryOf(event) {
  return event.recovery && !isTrajectoryUnknown(event.recovery) ? event.recovery : {}
}

// `charge` still says so when the recovery block is absent or of a newer version.
const isReplay = (event) =>
  recoveryOf(event).replay !== undefined || (event.type === 'usage' && event.charge === 'replayed')
const isLinked = (origin) => origin.kind !== 'new' && origin.kind !== 'resume'

function nodeId(event) {
  switch (event.type) {
    case 'tool':
      return `tool:${event.call}`
    case 'usage':
      return `usage:${event.inference}`
    case 'task':
      return `task:${event.task}`
    case 'child':
      return `child:${event.span}`
    case 'settlement':
      return event.target === 'turn'
        ? `settlement:turn:${event.scope.turn}`
        : `settlement:${event.target}`
    default:
      return `${event.type}:${event.id}`
  }
}

/** Keeps every content sent under the latest revision, so a contradiction shows as a conflict. */
function latestRevisions(events) {
  const latest = new Map()
  for (const event of events) {
    const key = keyOf(event.scope.project, event.scope.host, event.id)
    const held = latest.get(key)
    if (!held || held[0].revision < event.revision) {
      latest.set(key, [event])
    } else if (held[0].revision === event.revision) {
      held.push(event)
    }
  }
  return latest
}

function nodeOutcome(type, events) {
  const reportsOutcome = PHASED.includes(type) || type === 'compaction' || type === 'settlement'
  if (!reportsOutcome) {
    return null
  }
  const endings = PHASED.includes(type) ? events.filter(({ phase }) => phase === 'ended') : events
  const superseded = new Set(
    endings.flatMap((event) => recoveryOf(event).reconciliation?.supersedes ?? [])
  )
  const standing = endings.filter(({ id }) => !superseded.has(id))
  const firsthand = standing.filter((event) => !isReplay(event))
  return agreed(
    (firsthand.length > 0 ? firsthand : standing).map((event) => event.outcome),
    {
      // Endings that withdraw each other still ended the call.
      missing: endings.length > 0 ? 'conflicting_outcomes' : 'missing_close',
      conflict: 'conflicting_outcomes'
    }
  )
}

function nodeRetry(type, events) {
  if (type !== 'tool' && type !== 'usage') {
    return null
  }
  const retries = events
    .filter((event) => event.type === 'usage' || event.phase === 'started')
    .map(({ retryOf }) => (typeof retryOf === 'string' ? `${type}:${retryOf}` : retryOf))
  return agreed(retries, { missing: 'missing_start', conflict: 'conflicting_retries' })
}

function buildNode(id, events, nodesBySpan) {
  const { type } = events[0]
  const firsthand = events.filter((event) => !isReplay(event))
  const defining = firsthand.length > 0 ? firsthand : events
  const parents = defining.flatMap(({ parentSpan }) =>
    typeof parentSpan === 'string'
      ? [...(nodesBySpan.get(parentSpan) ?? [unknown('missing_parent')])]
      : [parentSpan]
  )
  return {
    id,
    type,
    parent: agreed(parents, { missing: 'missing_parent', conflict: 'conflicting_parents' }),
    retryOf: nodeRetry(type, defining),
    outcome: nodeOutcome(type, events),
    charge:
      type === 'usage'
        ? agreed(
            defining.map((event) => event.charge),
            { missing: 'missing_charge', conflict: 'conflicting_charges' }
          )
        : null,
    signals: sorted(events.flatMap((event) => recoveryOf(event).signal?.id ?? [])),
    events: sorted(firsthand.map((event) => event.id)),
    replays: sorted(events.filter(isReplay).map((event) => event.id))
  }
}

/** Producers can contradict each other; a consumer walking parents must still terminate. */
function breakCycles(nodes) {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const settled = new Set()
  const cyclic = []
  for (const start of nodes) {
    const path = new Map()
    let node = start
    while (node && !settled.has(node) && !path.has(node)) {
      path.set(node, path.size)
      node = byId.get(node.parent)
    }
    if (path.has(node)) {
      cyclic.push(...[...path.keys()].slice(path.get(node)))
    }
    for (const visited of path.keys()) {
      settled.add(visited)
    }
  }
  for (const node of cyclic) {
    node.parent = unknown('cyclic_parent')
  }
}

/** A replay whose original isn't held, neither by ID nor as this node's own event. */
function lacksOriginal(replay, events, hasOriginal) {
  return (
    isReplay(replay) &&
    !hasOriginal(replay) &&
    !events.some((event) => !isReplay(event) && event.phase === replay.phase)
  )
}

function nodeGaps(node, events, hasOriginal) {
  const reasons = [node.parent, node.retryOf, node.outcome, node.charge].flatMap((value) =>
    isTrajectoryUnknown(value) ? [value.unknown] : []
  )
  if (
    node.type === 'child' &&
    node.events.length > 0 &&
    !events.some(({ phase }) => phase === 'started')
  ) {
    reasons.push('missing_start')
  }
  if (events.some((event) => event.coverage.status !== 'complete')) {
    reasons.push('partial_coverage')
  }
  if (events.some((event) => isTrajectoryUnknown(event.recovery))) {
    reasons.push('unsupported_recovery')
  }
  if (events.some((event) => lacksOriginal(event, events, hasOriginal))) {
    reasons.push('missing_original')
  }
  return sorted(reasons).map((reason) => ({ reason, node: node.id }))
}

function buildAttempt(events, hasOriginal, attempts) {
  const { project, host, run, attempt } = events[0].scope
  const groups = grouped(events, nodeId)
  const nodesBySpan = new Map()
  for (const event of events) {
    const nodes = nodesBySpan.get(event.span) ?? new Set()
    nodesBySpan.set(event.span, nodes.add(nodeId(event)))
  }
  const nodes = [...groups]
    .map(([id, group]) => buildNode(id, group, nodesBySpan))
    .sort(byText(({ id }) => id))
  breakCycles(nodes)
  const origin = agreed(
    events.flatMap((event) =>
      event.type === 'launch' && event.origin.kind !== 'resume' ? [event.origin] : []
    ),
    { missing: 'missing_launch', conflict: 'conflicting_origins' }
  )
  const settlement = nodes.find(({ id }) => id === 'settlement:attempt')
  const outcome = settlement ? settlement.outcome : unknown('missing_settlement')
  const gaps = nodes.flatMap((node) => nodeGaps(node, groups.get(node.id), hasOriginal))
  const attemptReasons = [origin, outcome].flatMap((value) =>
    isTrajectoryUnknown(value) && !(settlement && value === outcome) ? [value.unknown] : []
  )
  if (
    !isTrajectoryUnknown(origin) &&
    isLinked(origin) &&
    !attempts.has(attemptKey({ ...origin.parent, project }))
  ) {
    attemptReasons.push('missing_parent_attempt')
  }
  return {
    project,
    host,
    run,
    attempt,
    sessions: sorted(events.map(({ scope }) => scope.session)),
    origin,
    outcome,
    nodes,
    gaps: [...sorted(attemptReasons).map((reason) => ({ reason, node: null })), ...gaps]
  }
}

function buildOperation(events) {
  const { project, host } = events[0].scope
  const executions = new Map(
    events
      .filter((event) => EXECUTED.includes(event.type) && !isReplay(event))
      .map((event) => {
        const { run, attempt } = event.scope
        const node = nodeId(event)
        return [keyOf(run, attempt, node), { run, attempt, node }]
      })
  )
  return {
    project,
    host,
    operation: events[0].recovery.operation,
    executions: [...executions].sort(byText(([key]) => key)).map(([, execution]) => execution),
    replays: sorted(events.filter(isReplay).map((event) => event.id))
  }
}

export function projectTrajectory(events) {
  const latest = latestRevisions(events)
  const held = [...latest.values()].flat()
  const attempts = grouped(held, ({ scope }) => attemptKey(scope))
  const hasOriginal = (event) => {
    const original = recoveryOf(event).replay?.of
    return latest.has(keyOf(event.scope.project, event.scope.host, original))
  }
  const operations = grouped(
    held.filter((event) => recoveryOf(event).operation !== undefined),
    ({ scope, recovery }) => keyOf(scope.project, scope.host, recovery.operation)
  )
  return {
    attempts: [...attempts]
      .sort(byText(([key]) => key))
      .map(([, group]) => buildAttempt(group, hasOriginal, attempts)),
    operations: [...operations]
      .sort(byText(([key]) => key))
      .map(([, group]) => buildOperation(group))
  }
}
