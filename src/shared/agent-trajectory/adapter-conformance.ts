// Checks any adapter's trajectory events against four stories every agent can act out. It knows no
// provider: hand it what the adapter returned and the signals it says it can't report.

import {
  createMemoryTrajectory,
  isTrajectoryUnknown,
  projectTrajectory,
  readTrajectoryEvent,
  TRAJECTORY_BATCH_LIMIT,
  type Known,
  type TrajectoryEvent,
  type TrajectoryGraph,
  type TrajectoryNode,
  type TrajectoryReceipt
} from '../../packages/plugin-sdk/trajectory'

export const CONFORMANCE_SIGNALS = [
  'turn-outcome',
  'tool-outcome',
  'tool-duration',
  'tool-retry',
  'edit',
  'child-outcome',
  'usage',
  'model',
  'cost'
] as const
export type ConformanceSignal = (typeof CONFORMANCE_SIGNALS)[number]

/** Outcome or `unknown`, and how many nodes ended that way. */
type Tally = Readonly<Record<string, number>>

type Expectation = { signal: ConformanceSignal; finding: string; expected: Tally }

export type ConformanceScenario = {
  name: 'success' | 'repeated-failure' | 'interruption' | 'recovery'
  /** What the agent must do for the events to be comparable. */
  story: string
  expectations: readonly Expectation[]
}

const REPORTED: Tally = { reported: 1 }

export const CONFORMANCE_SCENARIOS: readonly ConformanceScenario[] = [
  {
    name: 'success',
    story:
      'One turn reads a file, runs a command, changes one file and starts one child agent. All succeed. The last reading is delivered twice.',
    expectations: [
      { signal: 'turn-outcome', finding: 'turns', expected: { success: 1 } },
      { signal: 'tool-outcome', finding: 'calls', expected: { success: 2 } },
      { signal: 'edit', finding: 'edits', expected: { modified: 1 } },
      { signal: 'child-outcome', finding: 'children', expected: { success: 1 } },
      { signal: 'tool-duration', finding: 'durations', expected: REPORTED },
      { signal: 'usage', finding: 'input-tokens', expected: REPORTED },
      { signal: 'model', finding: 'models', expected: REPORTED },
      { signal: 'cost', finding: 'costs', expected: REPORTED }
    ]
  },
  {
    name: 'repeated-failure',
    story: 'One turn runs the same command three times. Each run fails, and then the turn fails.',
    expectations: [
      { signal: 'turn-outcome', finding: 'turns', expected: { failure: 1 } },
      { signal: 'tool-outcome', finding: 'calls', expected: { failure: 3 } },
      { signal: 'tool-retry', finding: 'linked-retries', expected: { retry: 2 } }
    ]
  },
  {
    name: 'interruption',
    story: 'One command finishes. A person stops the turn while a second command still runs.',
    expectations: [
      { signal: 'turn-outcome', finding: 'turns', expected: { cancellation: 1 } },
      { signal: 'tool-outcome', finding: 'calls', expected: { interruption: 1, success: 1 } }
    ]
  },
  {
    name: 'recovery',
    story:
      'The agent process dies in the first turn, with a command running. A reader sees that much, loses its connection and reads again after a second turn succeeded in the same conversation.',
    expectations: [
      { signal: 'turn-outcome', finding: 'turns', expected: { interruption: 1, success: 1 } },
      { signal: 'tool-outcome', finding: 'calls', expected: { interruption: 1, success: 1 } }
    ]
  }
]

type CallableSignal = Extract<ConformanceSignal, 'edit' | 'child-outcome'>

type ConformanceInput = {
  scenario: ConformanceScenario
  /** What the adapter returned for each read, in order, overlapping reads included. */
  reads: readonly (readonly unknown[])[]
  /** Signals the adapter says it can't report here. Claiming one anyway is a mismatch. */
  unsupported: readonly ConformanceSignal[]
  /** What this agent does through tool calls, so its events count each one as a call too. */
  alsoCalls?: readonly CallableSignal[]
  /** Text from the prompts, output, paths and secrets of the run. None may appear in an event. */
  privateText: readonly string[]
}

type ConformanceFinding = {
  finding: string
  signal: ConformanceSignal | null
  status: 'match' | 'mismatch' | 'unknown'
  detail: string
}

const ACCOUNTED = new Set<TrajectoryReceipt['status']>([
  'accepted',
  'revised',
  'duplicate',
  'superseded'
])

function tally(names: readonly string[]): Tally {
  const counts = new Map<string, number>()
  for (const name of [...names].sort()) {
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return Object.fromEntries(counts)
}

function outcomes(nodes: readonly TrajectoryNode[]): string[] {
  return nodes.map(({ outcome }) => (typeof outcome === 'string' ? outcome : 'unknown'))
}

function reported(values: readonly Known<unknown>[]): string[] {
  return values.some((value) => !isTrajectoryUnknown(value)) ? ['reported'] : []
}

function measure(
  signal: ConformanceSignal,
  events: readonly TrajectoryEvent[],
  graph: TrajectoryGraph
): string[] {
  const nodes = graph.attempts.flatMap((attempt) => attempt.nodes)
  const usage = events.flatMap((event) => (event.type === 'usage' ? [event] : []))
  switch (signal) {
    case 'turn-outcome':
      return outcomes(nodes.filter(({ id }) => id.startsWith('settlement:turn:')))
    case 'tool-outcome':
      return outcomes(nodes.filter(({ type }) => type === 'tool'))
    case 'child-outcome':
      return outcomes(nodes.filter(({ type }) => type === 'child'))
    case 'tool-retry':
      return nodes.flatMap(({ type, retryOf }) =>
        type === 'tool' && typeof retryOf === 'string' ? ['retry'] : []
      )
    case 'edit':
      return events.flatMap((event) =>
        event.type === 'edit' ? [isTrajectoryUnknown(event.change) ? 'unknown' : event.change] : []
      )
    case 'tool-duration':
      return reported(
        events.flatMap((event) =>
          event.type === 'tool' && event.phase === 'ended' ? [event.durationMs] : []
        )
      )
    case 'usage':
      return reported(usage.map(({ tokens }) => tokens.input))
    case 'cost':
      return reported(usage.map(({ cost }) => cost))
    case 'model':
      return reported(
        events.flatMap((event) =>
          event.type === 'usage' || event.type === 'launch' ? [event.model] : []
        )
      )
  }
}

/** The signals these events make at least one definite claim about. */
export function claimedSignals(events: readonly TrajectoryEvent[]): ConformanceSignal[] {
  const graph = projectTrajectory(events)
  return CONFORMANCE_SIGNALS.filter((signal) =>
    measure(signal, events, graph).some((name) => name !== 'unknown')
  )
}

function backwards<T>(values: readonly T[]): T[] {
  return values.map((_, index) => values[values.length - 1 - index])
}

async function deliver(reads: readonly (readonly unknown[])[]): Promise<TrajectoryReceipt[]> {
  const consumer = createMemoryTrajectory()
  const receipts: TrajectoryReceipt[] = []
  for (const read of reads) {
    for (let start = 0; start < read.length; start += TRAJECTORY_BATCH_LIMIT) {
      receipts.push(...(await consumer.accept(read.slice(start, start + TRAJECTORY_BATCH_LIMIT))))
    }
  }
  return receipts
}

/** The latest content of each event, in one order whatever order they came in. */
function latest(events: readonly TrajectoryEvent[]): TrajectoryEvent[] {
  const held = new Map<string, TrajectoryEvent>()
  for (const event of events) {
    const previous = held.get(event.id)
    if (!previous || previous.revision < event.revision) {
      held.set(event.id, event)
    }
  }
  return [...held.values()].sort((a, b) => (a.id < b.id ? -1 : 1))
}

function rule(finding: string, problems: readonly string[]): ConformanceFinding {
  return {
    finding,
    signal: null,
    status: problems.length === 0 ? 'match' : 'mismatch',
    detail: problems.slice(0, 3).join('; ')
  }
}

export async function checkAdapterConformance({
  scenario,
  reads,
  unsupported,
  alsoCalls = [],
  privateText
}: ConformanceInput): Promise<ConformanceFinding[]> {
  const values = reads.flat()
  const events = values.flatMap((value) => {
    const read = readTrajectoryEvent(value)
    return read.status === 'read' ? [read.event] : []
  })
  const inOrder = await deliver(reads)
  const reversed = await deliver(backwards(reads).map(backwards))
  const replayed = await deliver([...reads, ...reads])
  const refused = [...inOrder, ...reversed]
    .filter(({ status }) => !ACCOUNTED.has(status))
    .map(({ id, reason }) => `${id ?? 'an event'}: ${reason ?? 'refused'}`)
  const secondTime = replayed
    .slice(values.length)
    .filter(({ status }) => status !== 'duplicate' && status !== 'superseded')
    .map(({ id, status }) => `${id ?? 'an event'} was ${status} on a second delivery`)
  const current = latest(events)
  const graph = projectTrajectory(current)
  const text = JSON.stringify(values)
  const leaks = privateText.flatMap((secret, index) =>
    text.includes(JSON.stringify(secret).slice(1, -1)) ? [`private text ${index}`] : []
  )
  return [
    rule('readable-events', events.length === values.length ? [] : ['an event is malformed']),
    rule('reports-events', values.length > 0 ? [] : ['the adapter returned nothing']),
    rule('stable-identity', [...refused, ...secondTime]),
    rule('no-private-text', leaks),
    ...scenario.expectations.map(({ signal, finding, expected }): ConformanceFinding => {
      const names = measure(signal, current, graph)
      const actual = tally(names)
      const wanted = tally([
        ...expand(expected),
        ...(signal === 'tool-outcome' ? callsBehind(scenario, alsoCalls) : [])
      ])
      const detail = `expected ${JSON.stringify(wanted)}, got ${JSON.stringify(actual)}`
      if (unsupported.includes(signal)) {
        const isSilent = names.every((name) => name === 'unknown')
        return { finding, signal, status: isSilent ? 'unknown' : 'mismatch', detail }
      }
      const matches = JSON.stringify(actual) === JSON.stringify(wanted)
      return { finding, signal, status: matches ? 'match' : 'mismatch', detail }
    })
  ]
}

function expand(expected: Tally): string[] {
  return Object.entries(expected).flatMap(([name, times]) =>
    Array.from({ length: times }, () => name)
  )
}

/** Every edit and child agent in the stories succeeds, and so does the call that made it. */
function callsBehind(
  { expectations }: ConformanceScenario,
  signals: readonly CallableSignal[]
): string[] {
  return expectations
    .filter(({ signal }) => signals.some((name) => name === signal))
    .flatMap(({ expected }) => expand(expected).map(() => 'success'))
}
