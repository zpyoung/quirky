import { isTrajectoryUnknown } from '../../../src/packages/plugin-sdk/trajectory.js'
import { nearestRank, round } from './trial-decision.mjs'
import { bySession } from './observed-traces/observed-trace-shape.mjs'

const spread = (values) => ({
  p50: nearestRank(values, 0.5),
  p95: nearestRank(values, 0.95),
  largest: Math.max(...values)
})
const share = (part, whole) => (whole.length === 0 ? null : round(part.length / whole.length))
const groupSizes = (events, keyOf) =>
  [...Map.groupBy(events, keyOf).values()].map((own) => own.length)
const mayBeUnknown = ({ observedAt, durationMs, tokens, cost, file }) =>
  [observedAt, durationMs, file, cost, ...Object.values(tokens ?? {})].filter(
    (value) => value !== undefined
  )

/** What a corpus holds, so that a synthetic one can be set beside an observed one. */
export function describeCorpus(events, batchSizes) {
  const calls = events.filter(({ type, phase }) => type === 'tool' && phase === 'started')
  const ended = events.filter(({ type, phase }) => type === 'tool' && phase === 'ended')
  const values = events.flatMap(mayBeUnknown)
  const sessions = bySession(events).map((own) => own.length)
  const types = Object.entries(Object.groupBy(events, ({ type }) => type))
  return {
    events: events.length,
    bytes: events.reduce((sum, event) => sum + Buffer.byteLength(JSON.stringify(event)), 0),
    sessions: sessions.length,
    eventsPerSession: spread(sessions),
    largestSessionShare: round(Math.max(...sessions) / events.length),
    eventsPerAttempt: spread(
      groupSizes(events, ({ scope }) => JSON.stringify([scope.session, scope.run, scope.attempt]))
    ),
    eventsPerDelivery: spread(batchSizes),
    eventBytes: spread(events.map((event) => Buffer.byteLength(JSON.stringify(event)))),
    shareOfType: Object.fromEntries(
      types
        .map(([type, own]) => [type, share(own, events)])
        .toSorted(([, left], [, right]) => right - left)
    ),
    failedCalls: share(
      ended.filter(({ outcome }) => outcome === 'failure'),
      ended
    ),
    linkedRetries: share(
      calls.filter(({ retryOf }) => typeof retryOf === 'string'),
      calls
    ),
    callsWithArguments: share(
      calls.filter(({ recovery }) => typeof recovery?.operation === 'string'),
      calls
    ),
    eventsWithContext: share(
      events.filter(({ context }) => context),
      events
    ),
    unknownValues: share(values.filter(isTrajectoryUnknown), values),
    incompleteCoverage: share(
      events.filter(({ coverage }) => coverage.status !== 'complete'),
      events
    )
  }
}
