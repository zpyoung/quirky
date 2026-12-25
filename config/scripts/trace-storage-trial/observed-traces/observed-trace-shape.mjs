import { isTrajectoryUnknown } from '../../../../src/packages/plugin-sdk/trajectory.js'

/** Fingerprints differ in every capture, so only what a public name or a closed word says is kept. */
const publicWord = (value) =>
  typeof value !== 'string' ? null : value.startsWith('fp:') ? 'private' : value
const said = (value) =>
  value === undefined || value === null
    ? null
    : isTrajectoryUnknown(value)
      ? `unknown:${value.unknown.startsWith('other_') ? 'other' : value.unknown}`
      : typeof value === 'string'
        ? value.startsWith('fp:')
          ? 'set'
          : value
        : 'set'

const kindOf = (event) =>
  [
    event.type,
    event.phase,
    publicWord(event.name ?? event.check),
    said(event.outcome ?? event.status),
    event.retryOf ? `retry=${said(event.retryOf)}` : null,
    event.origin && event.origin.kind !== 'new' ? event.origin.kind : null,
    event.action,
    event.target,
    event.recovery ? 'recovery' : null,
    event.coverage.status === 'complete' ? null : event.coverage.status
  ]
    .filter(Boolean)
    .join(' ')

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
    chats: bySession(storedEvents(batches)).map((events, index) => {
      const kinds = {}
      for (const event of events) {
        kinds[kindOf(event)] = (kinds[kindOf(event)] ?? 0) + 1
      }
      return {
        name: chats[index].name,
        attempts: new Set(events.map(({ scope }) => scope.attempt)).size,
        events: events.length,
        kinds: Object.fromEntries(Object.entries(kinds).toSorted(([a], [b]) => (a < b ? -1 : 1)))
      }
    })
  }
}
