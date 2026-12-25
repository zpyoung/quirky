import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  projectTrajectory,
  readTrajectoryEvent,
  type TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import { TRAJECTORY_SCENARIOS } from '../../packages/plugin-sdk/trajectory-fixtures'
import { toolOutcome } from '../../shared/agent-trajectory/journal-events'
import { createTraceSanitizer, traceFingerprint } from './trace-event-sanitizer'

const HANDLES = { project: 'fp:project', host: 'fp:host', session: 'fp:session' }
// One marker for each shape of free text or number that the contract lets through.
const MARKERS = [
  'leakmarker_secret',
  'sk-ant-leakmarker',
  'deadbeef'.repeat(8),
  '2026-12-24T10:00:00.123987654Z',
  4111111111111111
]
const LEAKS = ['leakmarker', 'deadbeef', '987654', '4111111111111111']

const sanitizer = () => createTraceSanitizer(randomBytes(32), HANDLES)

/** Gives each event the handles its own session would get, as a run can span sessions. */
function sessionSanitizer(): (event: TrajectoryEvent) => TrajectoryEvent {
  const key = randomBytes(32)
  return (event) =>
    createTraceSanitizer(key, {
      project: traceFingerprint(key, event.scope.project),
      host: traceFingerprint(key, event.scope.host),
      session: traceFingerprint(key, event.scope.session)
    })(event)
}

type Leaf = { path: string; replace: (marker: unknown) => unknown }

function leaves(value: unknown, path = '', rebuild = (next: unknown): unknown => next): Leaf[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) =>
      leaves(item, `${path}[]`, (next) => rebuild(value.with(index, next)))
    )
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, item]) =>
      leaves(item, `${path}.${key}`, (next) => rebuild({ ...value, [key]: next }))
    )
  }
  return [{ path, replace: rebuild }]
}

/** What the graph says about outcomes, without the names. Attempts are listed by name, so by facts here. */
function graphFacts(events: TrajectoryEvent[]) {
  const attempts = projectTrajectory(events).attempts.map(({ origin, outcome, nodes, gaps }) => ({
    origin: origin && 'kind' in origin ? origin.kind : origin,
    outcome,
    nodes: nodes
      .map((node) => [
        node.type,
        node.outcome,
        node.charge,
        node.parent === null,
        node.retryOf === null,
        node.events.length
      ])
      .map((node) => JSON.stringify(node))
      .toSorted(),
    gaps: gaps.map(({ reason }) => reason).toSorted()
  }))
  return attempts.map((attempt) => JSON.stringify(attempt)).toSorted()
}

describe('trace event sanitizer', () => {
  it('drops a marker from every field of the contract that can carry one', () => {
    const sanitize = sanitizer()
    const marked = new Set<string>()
    const leaked: string[] = []
    const reported = TRAJECTORY_SCENARIOS.flatMap(({ deliveries }) => deliveries)
    const unreported = reported.flatMap((event) =>
      event.type === 'edit' ? [{ ...event, change: { unknown: 'not_reported' } }] : []
    )
    for (const event of [...reported, ...unreported]) {
      for (const { path, replace } of leaves(event)) {
        for (const marker of MARKERS) {
          const read = readTrajectoryEvent(replace(marker))
          // The revision orders deliveries, so it can't be changed or dropped.
          if (read.status !== 'read' || path === '.revision') {
            continue
          }
          marked.add(path)
          const text = JSON.stringify(sanitize(read.event))
          if (LEAKS.some((leak) => text.includes(leak))) {
            leaked.push(`${event.type}${path}`)
          }
        }
      }
    }
    expect(leaked).toEqual([])
    expect([...marked]).toEqual(
      expect.arrayContaining([
        '.name',
        '.change.unknown',
        '.scope.branch',
        '.observedAt',
        '.coverage.missing[]'
      ])
    )
  })

  it('says in words that a failure or a repeat was not proven', () => {
    const calls = TRAJECTORY_SCENARIOS.flatMap(({ deliveries }) => deliveries).filter(
      (event) => event.type === 'tool'
    )
    const started = calls.find(({ phase }) => phase === 'started')
    const ended = calls.find(({ phase }) => phase === 'ended')
    const failed = toolOutcome({ name: 'bash', state: 'failed' }, 'claude')
    expect(failed).toEqual({ unknown: 'failure_unproven' })

    for (const [call, fact] of [
      [started, { retryOf: { unknown: 'repeat_not_proven' } }],
      [ended, { outcome: failed }]
    ] as const) {
      const read = readTrajectoryEvent({ ...call, ...fact })
      expect(read.status === 'read' && sanitizer()(read.event)).toMatchObject(fact)
    }
  })

  it.each(TRAJECTORY_SCENARIOS)('keeps the graph of $name', ({ deliveries }) => {
    const sanitize = sessionSanitizer()
    const sanitized = deliveries.map(sanitize)

    expect(sanitized.map((event) => readTrajectoryEvent(event).status)).toEqual(
      deliveries.map(() => 'read')
    )
    expect(graphFacts(sanitized)).toEqual(graphFacts(deliveries))
  })

  it('matches equal values inside one collection only', () => {
    const event = TRAJECTORY_SCENARIOS[0]!.deliveries[0]!
    const first = sanitizer()

    expect(first(event)).toEqual(first(structuredClone(event)))
    expect(sanitizer()(event).id).not.toBe(first(event).id)
  })
})
