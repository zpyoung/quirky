import { isTrajectoryUnknown } from '../../../../src/packages/plugin-sdk/trajectory.js'

const publicWord = (value) =>
  typeof value !== 'string' ? null : value.startsWith('fp:') ? 'private' : value
/** Why a value is unknown is left out, because no workload tells one reason from another. */
const known = (value) => (isTrajectoryUnknown(value) ? 'unknown' : publicWord(value))

/** What the stores and the reference tell events apart by. */
const kindOf = (event) =>
  [
    event.type,
    event.phase,
    publicWord(event.name ?? event.check),
    known(event.outcome ?? event.status),
    event.retryOf ? (isTrajectoryUnknown(event.retryOf) ? 'unproven retry' : 'retry') : null,
    event.origin && event.origin.kind !== 'new' ? event.origin.kind : null,
    event.action,
    event.target,
    typeof event.recovery?.operation === 'string' ? 'operation' : null,
    event.recovery?.replay ? 'replayed' : null,
    event.type === 'edit' && typeof event.file !== 'string' ? 'without file' : null,
    event.coverage.status === 'complete' ? null : event.coverage.status
  ]
    .filter(Boolean)
    .join(' ')

/** Names each fingerprint that an event has of what stood in the context. Never the fingerprint itself. */
const fingerprintsOf = ({ context }) => [
  ...(context?.request?.segments ?? []).flatMap(({ part, loose }) => [
    part,
    ...(loose === undefined ? [] : [`loose ${part}`])
  ]),
  ...(typeof context?.request?.shared?.with === 'string' ? ['shared conversation'] : []),
  ...(context?.request?.evicted ?? []).map(() => 'evicted output'),
  ...['output', 'source', 'revision'].flatMap((name) =>
    typeof context?.result?.[name] === 'string' ? [`${context.result.kind} ${name}`] : []
  )
]

function countNames(names) {
  const counts = {}
  for (const name of names) {
    counts[name] = (counts[name] ?? 0) + 1
  }
  return Object.fromEntries(Object.entries(counts).toSorted(([a], [b]) => (a < b ? -1 : 1)))
}

/** The newest revision of each event, in the order the store reads them back. */
export function storedEvents(batches) {
  const held = new Map()
  for (const event of batches.flat()) {
    held.delete(event.id)
    held.set(event.id, event)
  }
  return [...held.values()]
}

export function bySession(events) {
  const sessions = new Map()
  for (const event of events) {
    const { session } = event.scope
    sessions.set(session, [...(sessions.get(session) ?? []), event])
  }
  return [...sessions.values()]
}

/** What a chat's trace holds, by kind. The same script gives the same shape in every capture. */
export function traceShape({ workspaceKind, chats, batches }) {
  return {
    workspaceKind,
    chats: bySession(storedEvents(batches)).map((events, index) => ({
      name: chats[index]?.name ?? 'unexpected',
      attempts: new Set(events.map(({ scope }) => scope.attempt)).size,
      events: events.length,
      kinds: countNames(events.map(kindOf)),
      fingerprints: countNames(events.flatMap(fingerprintsOf))
    }))
  }
}
