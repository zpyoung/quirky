import { writeFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { JsonlRpcTimelineLane } from '../jsonl-rpc/timeline-lane'
import {
  closeProviderTimelineRigs,
  openProviderTimelineRig
} from '../native-chat/agent-session-timeline/provider-timeline-assembler-test-support'
import { PiRpcProgressObserver } from './rpc-progress-observer'
import { PiRpcTurns } from './rpc-turns'
import {
  PROGRESS_MATCHER_VERSION,
  isProgressMatchEvent,
  matchProgressEvents,
  type ProgressMatchEvent,
  type ProgressPattern
} from '../../packages/plugin-sdk/progress-matcher'
import { PROGRESS_MATCHER_CASES } from '../../packages/plugin-sdk/progress-matcher-fixtures'
import {
  FORBIDDEN,
  SCENARIOS,
  type ProgressReplayScenario,
  type ProgressReplayStep
} from './rpc-progress-replay.test-fixture'

function feed(observer: PiRpcProgressObserver, steps: ProgressReplayStep[]): number {
  let frames = 0
  for (const step of steps) {
    if ('objective' in step) {
      observer.newObjective()
    } else {
      observer.tool(step.frame, step.at)
      frames += 1
    }
  }
  return frames
}

type ScenarioEntry = {
  name: string
  label: string
  source: string
  derivedFrom?: string
  expect: ProgressPattern[]
  predicted: ProgressPattern[]
  findings: number
  evidenceIds: string[]
  scopes: string[]
  coverageComplete: boolean
  gaps: string[]
  suppressedReasons: string[]
  events: number
  framesFed: number
  capturedBytes: number
  findingsBytes: number
}

function entryOf(
  base: {
    name: string
    label: string
    source: string
    derivedFrom?: string
    expect: ProgressPattern[]
    events: readonly ProgressMatchEvent[]
    framesFed: number
  },
  result: ReturnType<typeof matchProgressEvents>
): ScenarioEntry {
  const predicted = [...new Set(result.findings.map(({ pattern }) => pattern))].sort()
  return {
    name: base.name,
    label: base.label,
    source: base.source,
    ...(base.derivedFrom === undefined ? {} : { derivedFrom: base.derivedFrom }),
    expect: [...base.expect].sort(),
    predicted,
    findings: result.findings.length,
    evidenceIds: [...new Set(result.findings.flatMap(({ evidence }) => evidence))],
    scopes: [...new Set(result.findings.map(({ scope }) => scope))],
    coverageComplete: result.coverage.complete,
    gaps: [...result.coverage.gaps].sort(),
    suppressedReasons: [...new Set(result.suppressed.map(({ reason }) => reason))].sort(),
    events: base.events.length,
    framesFed: base.framesFed,
    capturedBytes: base.events.reduce(
      (sum, event) => sum + Buffer.byteLength(JSON.stringify(event)),
      0
    ),
    findingsBytes: Buffer.byteLength(JSON.stringify(result.findings))
  }
}

function runObserved(
  scenario: ProgressReplayScenario,
  steps: ProgressReplayStep[]
): {
  entry: ScenarioEntry
  captured: ProgressMatchEvent[]
  framesFed: number
} {
  const observer = new PiRpcProgressObserver('session-replay', {
    workspacePath: '/host/folder'
  })
  const framesFed = feed(observer, steps)
  const captured = observer.events()
  const serialized = JSON.stringify(captured)
  for (const raw of FORBIDDEN) {
    expect(serialized).not.toContain(raw)
  }
  const parsed: ProgressMatchEvent[] = JSON.parse(serialized)
  expect(parsed.every((event) => isProgressMatchEvent(event))).toBe(true)
  expect(parsed).toEqual(captured)
  const replay = matchProgressEvents(parsed, { ending: 'running' })
  expect(replay.findings).toEqual(observer.findings())
  const capturedIds = new Set(captured.map(({ id }) => id))
  const scopeById = new Map(captured.map((event) => [event.id, event.scope]))
  for (const finding of replay.findings) {
    for (const id of finding.evidence) {
      expect(capturedIds.has(id)).toBe(true)
      expect(scopeById.get(id)).toBe(finding.scope)
    }
  }
  const entry = entryOf(
    {
      name: scenario.name,
      label: scenario.label,
      source: 'observer-capture',
      expect: scenario.expect,
      events: captured,
      framesFed
    },
    replay
  )
  expect(entry.predicted).toEqual([...scenario.expect].sort())
  return { entry, captured, framesFed }
}

function runOff(steps: ProgressReplayStep[]): {
  events: number
  findings: number
  framesFed: number
  bytes: number
} {
  const observer = new PiRpcProgressObserver('session-replay', {
    workspacePath: '/host/folder',
    enabled: () => false
  })
  const framesFed = feed(observer, steps)
  const retained = observer.events()
  return {
    events: retained.length,
    findings: observer.findings().length,
    framesFed,
    bytes: retained.reduce((sum, event) => sum + Buffer.byteLength(JSON.stringify(event)), 0)
  }
}

const FEED_TIMING = { warmupReps: 2, measuredReps: 7 } as const

function makeObserver(enabled: boolean): PiRpcProgressObserver {
  return new PiRpcProgressObserver('session-replay', {
    workspacePath: '/host/folder',
    ...(enabled ? {} : { enabled: () => false })
  })
}

function timeFeed(steps: ProgressReplayStep[]): { offMs: number; observeMs: number } {
  for (let warmup = 0; warmup < FEED_TIMING.warmupReps; warmup += 1) {
    feed(makeObserver(false), steps)
    feed(makeObserver(true), steps)
  }
  let offMs = 0
  let observeMs = 0
  for (let rep = 0; rep < FEED_TIMING.measuredReps; rep += 1) {
    const order = rep % 2 === 0 ? [false, true] : [true, false]
    for (const enabled of order) {
      const observer = makeObserver(enabled)
      const start = performance.now()
      feed(observer, steps)
      const elapsed = performance.now() - start
      if (enabled) {
        observeMs += elapsed
      } else {
        offMs += elapsed
      }
    }
  }
  return { offMs, observeMs }
}

function inserted(
  base: readonly ProgressMatchEvent[],
  kind: 'wait' | 'gap',
  afterIndex: number
): ProgressMatchEvent[] {
  const at = (base[afterIndex]?.at ?? 0) + 1
  const scope = base[0]?.scope ?? 'replay-scope'
  const event: ProgressMatchEvent =
    kind === 'wait'
      ? {
          id: 'replay-wait-1',
          kind: 'wait',
          scope,
          actor: 'agent',
          at,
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
      : {
          id: 'replay-gap-1',
          kind: 'gap',
          scope,
          actor: 'host',
          at,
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
  return [...base.slice(0, afterIndex + 1), event, ...base.slice(afterIndex + 1)]
}

type SideEffects = {
  sentFramesOff: number
  sentFramesObserve: number
  sentSequencesEqual: boolean
  requestCallsOff: number
  requestCallsObserve: number
  requestSequencesEqual: boolean
  extraSentFrames: number
  extraRequestCalls: number
  announcementsObserve: number
  observeFindings: number
}

async function runTurns(withProgress: boolean): Promise<{
  sent: unknown[]
  requests: unknown[]
  announced: string[]
  findings: number
}> {
  const rig = await openProviderTimelineRig({ agent: 'pi', sessionId: 'session-timeline' })
  const sent: unknown[] = []
  const requests: unknown[] = []
  const announced: string[] = []
  const idleSeen = vi.fn()
  const lane = new JsonlRpcTimelineLane({
    sink: rig.sink,
    sessionId: 'session-timeline',
    agent: 'pi',
    generation: 'generation-1',
    namespace: 'session-timeline',
    pauseReading: vi.fn(),
    resumeReading: vi.fn(),
    onInputAccepted: vi.fn(),
    onFailed: vi.fn()
  })
  const observer = withProgress
    ? new PiRpcProgressObserver('session-1', {
        workspacePath: '/host/folder',
        announce: (text) => announced.push(text)
      })
    : undefined
  const turns = new PiRpcTurns({
    lane,
    generation: 'generation-1',
    send: async (outgoing) => {
      sent.push(JSON.parse(JSON.stringify(outgoing)))
    },
    request: async (command: string, params?: Record<string, unknown>) => {
      requests.push([command, params ?? null])
      return {
        sessionFile: '/host/session.jsonl',
        isStreaming: false,
        isCompacting: false,
        pendingMessageCount: 0
      }
    },
    settled: vi.fn(),
    failed: vi.fn(),
    idle: idleSeen,
    ...(observer === undefined ? {} : { progress: observer })
  })
  try {
    await turns.submit('send-1', 100, { type: 'prompt', message: 'hello' })
    turns.receive({ type: 'response', command: 'prompt', success: true })
    turns.receive({ type: 'agent_start' })
    const scenario = SCENARIOS.find(({ name }) => name === 'stalled-identical-failures')
    const steps = scenario === undefined ? [] : scenario.steps()
    for (const step of steps) {
      if (!('objective' in step)) {
        turns.receive(step.frame)
      }
    }
    turns.receive({ type: 'agent_settled' })
    await vi.waitFor(() => expect(idleSeen).toHaveBeenCalled())
    return {
      sent: [...sent],
      requests: [...requests],
      announced: [...announced],
      findings: observer?.findings().length ?? 0
    }
  } finally {
    turns.end()
    lane.dispose()
    await closeProviderTimelineRigs()
  }
}

type ProgressReplayReport = {
  reportVersion: 1
  matcherVersion: typeof PROGRESS_MATCHER_VERSION
  scenarios: ScenarioEntry[]
  confusion: {
    scope: 'observer-capture'
    scenarios: number
    stalledScenarios: number
    cleanScenarios: number
    expectedPatterns: number
    predictedPatterns: number
    truePositives: number
    falsePositives: number
    falseNegatives: number
    precision: number
    recall: number
  }
  overhead: {
    framesFed: number
    eventsOff: number
    eventsObserve: number
    marginalEvents: number
    findingsOff: number
    findingsObserve: number
    marginalFindings: number
    capturedBytesOff: number
    capturedBytesObserve: number
    marginalCapturedBytes: number
    measuredFeedMsOff: number
    measuredFeedMsObserve: number
    marginalMeasuredFeedMs: number
    timingAsserted: false
    timingProtocol: {
      clock: 'performance.now'
      warmupReps: number
      measuredReps: number
      order: string
      scope: string
    }
  }
  sideEffects: SideEffects
}

async function buildReport(): Promise<ProgressReplayReport> {
  const entries: ScenarioEntry[] = []
  const capturedByName = new Map<string, ProgressMatchEvent[]>()
  let framesFed = 0
  let eventsOff = 0
  let findingsOff = 0
  let capturedBytesOff = 0
  let measuredFeedMsOff = 0
  let measuredFeedMsObserve = 0
  for (const scenario of SCENARIOS) {
    const steps = scenario.steps()
    const off = runOff(steps)
    const observed = runObserved(scenario, steps)
    const timing = timeFeed(steps)
    measuredFeedMsOff += timing.offMs
    measuredFeedMsObserve += timing.observeMs
    framesFed += observed.framesFed
    eventsOff += off.events
    findingsOff += off.findings
    capturedBytesOff += off.bytes
    capturedByName.set(scenario.name, observed.captured)
    entries.push(observed.entry)
  }

  const stalled = capturedByName.get('stalled-identical-failures') ?? []
  const waitEvents = inserted(stalled, 'wait', 1)
  const waitEntry = entryOf(
    {
      name: 'clean-ci-wait-between-retries',
      label: 'clean',
      source: 'replay-inserted-wait',
      derivedFrom: 'stalled-identical-failures',
      expect: [],
      events: waitEvents,
      framesFed: 0
    },
    matchProgressEvents(waitEvents, { ending: 'running' })
  )
  entries.push(waitEntry)

  const gapEvents = inserted(stalled, 'gap', 1)
  const gapEntry = entryOf(
    {
      name: 'clean-gap-between-retries',
      label: 'clean',
      source: 'replay-inserted-gap',
      derivedFrom: 'stalled-identical-failures',
      expect: [],
      events: gapEvents,
      framesFed: 0
    },
    matchProgressEvents(gapEvents, { ending: 'running' })
  )
  entries.push(gapEntry)

  const truncated = stalled.slice(0, -1)
  const truncatedEntry = entryOf(
    {
      name: 'coverage-incomplete-suffix',
      label: 'clean',
      source: 'replay-truncated',
      derivedFrom: 'stalled-identical-failures',
      expect: [],
      events: truncated,
      framesFed: 0
    },
    matchProgressEvents(truncated, { ending: 'incomplete' })
  )
  entries.push(truncatedEntry)

  const control = PROGRESS_MATCHER_CASES.find(
    (testCase) => testCase.name === 'alternation-with-gain'
  )
  if (control !== undefined) {
    const controlEntry = entryOf(
      {
        name: control.name,
        label: 'clean',
        source: 'pure-matcher-control',
        expect: control.expect,
        events: control.events,
        framesFed: 0
      },
      matchProgressEvents(control.events, { ending: control.ending ?? 'running' })
    )
    entries.push(controlEntry)
  }

  const capturedEntries = entries.filter(({ source }) => source === 'observer-capture')
  let truePositives = 0
  let falsePositives = 0
  let falseNegatives = 0
  let expectedPatterns = 0
  let predictedPatterns = 0
  for (const entry of capturedEntries) {
    const expected = new Set(entry.expect)
    const predicted = new Set(entry.predicted)
    expectedPatterns += expected.size
    predictedPatterns += predicted.size
    for (const pattern of expected) {
      if (predicted.has(pattern)) {
        truePositives += 1
      } else {
        falseNegatives += 1
      }
    }
    for (const pattern of predicted) {
      if (!expected.has(pattern)) {
        falsePositives += 1
      }
    }
  }
  const precision =
    truePositives + falsePositives === 0 ? 1 : truePositives / (truePositives + falsePositives)
  const recall =
    truePositives + falseNegatives === 0 ? 1 : truePositives / (truePositives + falseNegatives)

  const offTurns = await runTurns(false)
  const observeTurns = await runTurns(true)
  const sideEffects: SideEffects = {
    sentFramesOff: offTurns.sent.length,
    sentFramesObserve: observeTurns.sent.length,
    sentSequencesEqual: JSON.stringify(offTurns.sent) === JSON.stringify(observeTurns.sent),
    requestCallsOff: offTurns.requests.length,
    requestCallsObserve: observeTurns.requests.length,
    requestSequencesEqual:
      JSON.stringify(offTurns.requests) === JSON.stringify(observeTurns.requests),
    extraSentFrames: observeTurns.sent.length - offTurns.sent.length,
    extraRequestCalls: observeTurns.requests.length - offTurns.requests.length,
    announcementsObserve: observeTurns.announced.length,
    observeFindings: observeTurns.findings
  }

  const eventsObserve = capturedEntries.reduce((sum, entry) => sum + entry.events, 0)
  const capturedBytesObserve = capturedEntries.reduce((sum, entry) => sum + entry.capturedBytes, 0)
  const findingsObserve = capturedEntries.reduce((sum, entry) => sum + entry.findings, 0)

  return {
    reportVersion: 1,
    matcherVersion: PROGRESS_MATCHER_VERSION,
    scenarios: entries,
    confusion: {
      scope: 'observer-capture',
      scenarios: capturedEntries.length,
      stalledScenarios: capturedEntries.filter(({ label }) => label === 'stalled').length,
      cleanScenarios: capturedEntries.filter(({ label }) => label === 'clean').length,
      expectedPatterns,
      predictedPatterns,
      truePositives,
      falsePositives,
      falseNegatives,
      precision,
      recall
    },
    overhead: {
      framesFed,
      eventsOff,
      eventsObserve,
      marginalEvents: eventsObserve - eventsOff,
      findingsOff,
      findingsObserve,
      marginalFindings: findingsObserve - findingsOff,
      capturedBytesOff,
      capturedBytesObserve,
      marginalCapturedBytes: capturedBytesObserve - capturedBytesOff,
      measuredFeedMsOff,
      measuredFeedMsObserve,
      marginalMeasuredFeedMs: measuredFeedMsObserve - measuredFeedMsOff,
      timingAsserted: false,
      timingProtocol: {
        clock: 'performance.now',
        warmupReps: FEED_TIMING.warmupReps,
        measuredReps: FEED_TIMING.measuredReps,
        order: 'counterbalanced-off-observe-alternating-per-rep',
        scope: 'feed-only-prebuilt-frames-fresh-observer-per-rep-construction-excluded'
      }
    },
    sideEffects
  }
}

let memo: Promise<ProgressReplayReport> | undefined
function getReport(): Promise<ProgressReplayReport> {
  memo ??= buildReport()
  return memo
}

describe('frozen Pi progress replay', () => {
  afterEach(async () => {
    await closeProviderTimelineRigs()
  })

  it('replays every observer capture live-equal with matching evidence, scope and gaps', async () => {
    const report = await getReport()
    const captured = report.scenarios.filter(({ source }) => source === 'observer-capture')
    expect(captured.map(({ name }) => name)).toEqual(SCENARIOS.map(({ name }) => name))
    for (const entry of captured) {
      expect(entry.predicted).toEqual(entry.expect)
      expect(entry.events).toBeGreaterThan(0)
      const definition = SCENARIOS.find(({ name }) => name === entry.name)
      expect(definition?.label).toBe(entry.label)
      if (entry.findings > 0) {
        expect(entry.evidenceIds.length).toBeGreaterThan(0)
        expect(entry.scopes.length).toBeGreaterThan(0)
      }
    }
  })

  it('reports labeled confusion counts with denominators and zero false counts', async () => {
    const report = await getReport()
    const captured = report.scenarios.filter(({ source }) => source === 'observer-capture')
    const expected = captured.reduce((sum, entry) => sum + new Set(entry.expect).size, 0)
    const predicted = captured.reduce((sum, entry) => sum + new Set(entry.predicted).size, 0)
    expect(report.confusion.scenarios).toBe(captured.length)
    expect(report.confusion.stalledScenarios + report.confusion.cleanScenarios).toBe(
      captured.length
    )
    expect(report.confusion.expectedPatterns).toBe(expected)
    expect(report.confusion.predictedPatterns).toBe(predicted)
    expect(report.confusion.expectedPatterns).toBeGreaterThan(0)
    expect(report.confusion.truePositives).toBe(expected)
    expect(report.confusion.falsePositives).toBe(0)
    expect(report.confusion.falseNegatives).toBe(0)
    expect(report.confusion.precision).toBe(1)
    expect(report.confusion.recall).toBe(1)
  })

  it('suppresses captured reruns across an inserted CI wait and gap, and names an incomplete suffix', async () => {
    const report = await getReport()
    const byName = new Map(report.scenarios.map((entry) => [entry.name, entry]))
    const wait = byName.get('clean-ci-wait-between-retries')
    const gap = byName.get('clean-gap-between-retries')
    const truncated = byName.get('coverage-incomplete-suffix')
    const alternation = byName.get('stalled-alternation-different-files')
    const sourceBreak = byName.get('clean-source-change-breaks-run')
    expect(wait?.predicted).toEqual([])
    expect(wait?.suppressedReasons).toContain('external-wait')
    expect(gap?.predicted).toEqual([])
    expect(gap?.suppressedReasons).toContain('events-missing')
    expect(gap?.gaps).toContain('gap-event')
    expect(gap?.coverageComplete).toBe(false)
    expect(truncated?.coverageComplete).toBe(false)
    expect(truncated?.gaps).toContain('incomplete-suffix')
    expect(sourceBreak?.suppressedReasons).toContain('source-changed')
    expect(alternation?.gaps).toContain('check-delta-missing')
  })

  it('measures marginal overhead against OFF from the same frozen frames', async () => {
    const report = await getReport()
    expect(report.overhead.framesFed).toBeGreaterThan(0)
    expect(report.overhead.eventsOff).toBe(0)
    expect(report.overhead.findingsOff).toBe(0)
    expect(report.overhead.marginalEvents).toBe(report.overhead.eventsObserve)
    expect(report.overhead.marginalFindings).toBe(report.overhead.findingsObserve)
    expect(report.overhead.capturedBytesOff).toBe(0)
    expect(report.overhead.marginalCapturedBytes).toBe(
      report.overhead.capturedBytesObserve - report.overhead.capturedBytesOff
    )
    expect(report.overhead.capturedBytesObserve).toBeGreaterThan(0)
    expect(report.overhead.timingAsserted).toBe(false)
    expect(report.overhead.timingProtocol.clock).toBe('performance.now')
    expect(report.overhead.timingProtocol.warmupReps).toBe(FEED_TIMING.warmupReps)
    expect(report.overhead.timingProtocol.measuredReps).toBe(FEED_TIMING.measuredReps)
    expect(report.overhead.timingProtocol.order).toContain('counterbalanced')
    expect(Number.isFinite(report.overhead.measuredFeedMsObserve)).toBe(true)
    expect(Number.isFinite(report.overhead.measuredFeedMsOff)).toBe(true)
    expect(report.overhead.measuredFeedMsObserve).toBeGreaterThanOrEqual(0)
    expect(report.overhead.measuredFeedMsOff).toBeGreaterThanOrEqual(0)
  })

  it('adds no outbound frames, prompts, requests or resets through settlement with observation on', async () => {
    const report = await getReport()
    expect(report.sideEffects.sentFramesOff).toBeGreaterThan(0)
    expect(report.sideEffects.sentSequencesEqual).toBe(true)
    expect(report.sideEffects.requestSequencesEqual).toBe(true)
    expect(report.sideEffects.extraSentFrames).toBe(0)
    expect(report.sideEffects.extraRequestCalls).toBe(0)
    expect(report.sideEffects.announcementsObserve).toBe(1)
    expect(report.sideEffects.observeFindings).toBe(1)
  })

  it('writes the CI-readable report only when asked', async () => {
    const report = await getReport()
    const serialized = JSON.stringify(report)
    for (const raw of FORBIDDEN) {
      expect(serialized).not.toContain(raw)
    }
    const path = process.env.PROGRESS_REPLAY_REPORT_PATH
    if (path !== undefined && path !== '') {
      writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`)
      expect(JSON.parse(serialized)).toEqual(report)
    }
  })
})
