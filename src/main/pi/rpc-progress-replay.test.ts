import { writeFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { JsonlRpcTimelineLane } from '../jsonl-rpc/timeline-lane'
import {
  closeProviderTimelineRigs,
  openProviderTimelineRig
} from '../native-chat/agent-session-timeline/provider-timeline-assembler-test-support'
import type { JsonlRpcRecord } from '../jsonl-rpc/peer'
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

function frame(partial: Record<string, unknown>): JsonlRpcRecord {
  return partial as JsonlRpcRecord
}

type Step = { at: number; frame: JsonlRpcRecord } | { objective: true }

function bash(
  id: string,
  command: string,
  output: string,
  failed: boolean,
  at: number,
  cwd?: string
): Step[] {
  return [
    {
      at,
      frame: frame({
        type: 'tool_execution_start',
        toolCallId: id,
        toolName: 'bash',
        args: cwd === undefined ? { command } : { command, cwd }
      })
    },
    {
      at: at + 1,
      frame: frame({
        type: 'tool_execution_end',
        toolCallId: id,
        toolName: 'bash',
        isError: failed,
        result: { content: [{ type: 'text', text: output }] }
      })
    }
  ]
}

function edit(id: string, path: string, newText: string, at: number): Step[] {
  return [
    {
      at,
      frame: frame({
        type: 'tool_execution_start',
        toolCallId: id,
        toolName: 'edit',
        args: { path, edits: [{ oldText: 'x', newText }] }
      })
    },
    {
      at: at + 1,
      frame: frame({
        type: 'tool_execution_end',
        toolCallId: id,
        toolName: 'edit',
        isError: false,
        result: {
          content: [{ type: 'text', text: `Successfully replaced 1 block(s) in ${path}.` }]
        }
      })
    }
  ]
}

function read(id: string, path: string, text: string, at: number): Step[] {
  return [
    {
      at,
      frame: frame({
        type: 'tool_execution_start',
        toolCallId: id,
        toolName: 'read',
        args: { path }
      })
    },
    {
      at: at + 1,
      frame: frame({
        type: 'tool_execution_end',
        toolCallId: id,
        toolName: 'read',
        isError: false,
        result: { content: [{ type: 'text', text }] }
      })
    }
  ]
}

function grep(id: string, at: number): Step[] {
  return [
    {
      at,
      frame: frame({
        type: 'tool_execution_start',
        toolCallId: id,
        toolName: 'grep',
        args: { pattern: 'retry', path: 'src' }
      })
    },
    {
      at: at + 1,
      frame: frame({
        type: 'tool_execution_end',
        toolCallId: id,
        toolName: 'grep',
        isError: false,
        result: { content: [{ type: 'text', text: 'src/a.ts:1: retry' }] }
      })
    }
  ]
}

function bashStart(id: string, command: string, at: number): Step {
  return {
    at,
    frame: frame({
      type: 'tool_execution_start',
      toolCallId: id,
      toolName: 'bash',
      args: { command }
    })
  }
}

function toolEnd(id: string, toolName: string, failed: boolean, text: string, at: number): Step {
  return {
    at,
    frame: frame({
      type: 'tool_execution_end',
      toolCallId: id,
      toolName,
      isError: failed,
      result: { content: [{ type: 'text', text }] }
    })
  }
}

function agentStart(
  id: string,
  description: string,
  subagentType: string,
  prompt: string,
  at: number
): Step {
  return {
    at,
    frame: frame({
      type: 'tool_execution_start',
      toolCallId: id,
      toolName: 'Agent',
      args: { description, subagent_type: subagentType, prompt }
    })
  }
}

function agentEnd(id: string, at: number): Step {
  return toolEnd(id, 'Agent', false, 'done', at)
}

const FAILING = '2 failing tests'
const TASK = 'implement the retry fix'

type Scenario = {
  name: string
  label: 'stalled' | 'clean'
  expect: ProgressPattern[]
  steps: () => Step[]
}

const SCENARIOS: Scenario[] = [
  {
    name: 'stalled-identical-failures',
    label: 'stalled',
    expect: ['identical-failure-retry'],
    steps: () => [
      ...bash('c1', 'pnpm test', FAILING, true, 1),
      ...bash('c2', 'pnpm test', FAILING, true, 10),
      ...bash('c3', 'pnpm test', FAILING, true, 20)
    ]
  },
  {
    name: 'stalled-identical-then-relevant-success',
    label: 'stalled',
    expect: ['identical-failure-retry'],
    steps: () => [
      ...bash('c1', 'pnpm test', FAILING, true, 1),
      ...bash('c2', 'pnpm test', FAILING, true, 10),
      ...bash('c3', 'pnpm test', FAILING, true, 20),
      ...bash('c4', 'pnpm test', 'ok', false, 30)
    ]
  },
  {
    name: 'clean-improving-failing-counts',
    label: 'clean',
    expect: [],
    steps: () => [
      ...bash('c1', 'pnpm test', '12 failing tests', true, 1),
      ...bash('c2', 'pnpm test', '6 failing tests', true, 10),
      ...bash('c3', 'pnpm test', '2 failing tests', true, 20),
      ...bash('c4', 'pnpm test', '1 failing test', true, 30)
    ]
  },
  {
    name: 'clean-changed-arguments',
    label: 'clean',
    expect: [],
    steps: () => [
      ...bash('c1', 'pnpm test src/a.ts', FAILING, true, 1),
      ...bash('c2', 'pnpm test src/b.ts', FAILING, true, 10),
      ...bash('c3', 'pnpm test src/c.ts', FAILING, true, 20)
    ]
  },
  {
    name: 'clean-changed-working-directory',
    label: 'clean',
    expect: [],
    steps: () => [
      ...bash('c1', 'pnpm test', FAILING, true, 1, '/host/folder/a'),
      ...bash('c2', 'pnpm test', FAILING, true, 10, '/host/folder/b'),
      ...bash('c3', 'pnpm test', FAILING, true, 20, '/host/folder/a')
    ]
  },
  {
    name: 'stalled-interleaved-calls',
    label: 'stalled',
    expect: ['identical-failure-retry'],
    steps: () => [
      bashStart('x1', 'pnpm test src/x.ts', 1),
      bashStart('y1', 'pnpm test src/y.ts', 2),
      toolEnd('x1', 'bash', true, FAILING, 3),
      toolEnd('y1', 'bash', true, FAILING, 4),
      bashStart('x2', 'pnpm test src/x.ts', 10),
      bashStart('y2', 'pnpm test src/y.ts', 11),
      toolEnd('y2', 'bash', true, FAILING, 12),
      toolEnd('x2', 'bash', true, FAILING, 13),
      bashStart('x3', 'pnpm test src/x.ts', 20),
      bashStart('y3', 'pnpm test src/y.ts', 21),
      toolEnd('x3', 'bash', true, FAILING, 22),
      toolEnd('y3', 'bash', true, FAILING, 23)
    ]
  },
  {
    name: 'clean-source-change-breaks-run',
    label: 'clean',
    expect: [],
    steps: () => [
      ...bash('c1', 'pnpm test', FAILING, true, 1),
      ...bash('c2', 'pnpm test', FAILING, true, 10),
      ...edit('e1', 'src/a.ts', 'fixed', 20),
      ...bash('c3', 'pnpm test', FAILING, true, 30)
    ]
  },
  {
    name: 'clean-objective-change-breaks-run',
    label: 'clean',
    expect: [],
    steps: () => [
      ...bash('c1', 'pnpm test', FAILING, true, 1),
      ...bash('c2', 'pnpm test', FAILING, true, 10),
      { objective: true },
      ...bash('c3', 'pnpm test', FAILING, true, 20)
    ]
  },
  {
    name: 'clean-independent-review',
    label: 'clean',
    expect: [],
    steps: () => [
      agentStart('d1', TASK, 'implementer', 'task one', 1),
      agentStart('d2', TASK, 'reviewer', 'task two', 10),
      agentEnd('d2', 11),
      agentEnd('d1', 12)
    ]
  },
  {
    name: 'stalled-overlapping-child-delegation',
    label: 'stalled',
    expect: ['overlapping-delegation'],
    steps: () => [
      agentStart('d1', TASK, 'implementer', 'task one', 1),
      agentStart('d2', TASK, 'implementer', 'task two', 10),
      agentEnd('d1', 11),
      agentEnd('d2', 12)
    ]
  },
  {
    name: 'stalled-alternation-different-files',
    label: 'stalled',
    expect: ['alternation'],
    steps: () => [
      ...edit('e1', 'src/a.ts', 'one', 1),
      ...edit('e2', 'src/b.ts', 'two', 10),
      ...edit('e3', 'src/c.ts', 'one', 20)
    ]
  },
  {
    name: 'stalled-unchanged-reads',
    label: 'stalled',
    expect: ['unchanged-read'],
    steps: () => [
      ...read('r1', 'src/a.ts', 'line one', 1),
      ...read('r2', 'src/a.ts', 'line one', 10),
      ...read('r3', 'src/a.ts', 'line one', 20)
    ]
  },
  {
    name: 'clean-reread-after-change',
    label: 'clean',
    expect: [],
    steps: () => [
      ...read('r1', 'src/a.ts', 'line one', 1),
      ...read('r2', 'src/a.ts', 'line one', 10),
      ...edit('e1', 'src/a.ts', 'changed', 20),
      ...read('r3', 'src/a.ts', 'line two', 30)
    ]
  },
  {
    name: 'clean-healthy-varied-work',
    label: 'clean',
    expect: [],
    steps: () => [
      ...read('r1', 'src/a.ts', 'alpha', 1),
      ...grep('g1', 10),
      ...edit('e1', 'src/a.ts', 'beta', 20),
      ...bash('c1', 'pnpm test', 'ok', false, 30),
      ...read('r2', 'src/b.ts', 'gamma', 40)
    ]
  }
]

const FORBIDDEN = [
  'pnpm test',
  'src/',
  'failing tests',
  'line one',
  'line two',
  'alpha',
  'beta',
  'gamma',
  TASK,
  'Successfully replaced'
]

function feed(observer: PiRpcProgressObserver, steps: Step[]): number {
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

function runObserved(scenario: Scenario): {
  entry: ScenarioEntry
  captured: ProgressMatchEvent[]
  framesFed: number
} {
  const observer = new PiRpcProgressObserver('session-replay', {
    workspacePath: '/host/folder'
  })
  const framesFed = feed(observer, scenario.steps())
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

function runOff(scenario: Scenario): {
  events: number
  findings: number
  framesFed: number
  bytes: number
} {
  const observer = new PiRpcProgressObserver('session-replay', {
    workspacePath: '/host/folder',
    enabled: () => false
  })
  const framesFed = feed(observer, scenario.steps())
  const retained = observer.events()
  return {
    events: retained.length,
    findings: observer.findings().length,
    framesFed,
    bytes: retained.reduce((sum, event) => sum + Buffer.byteLength(JSON.stringify(event)), 0)
  }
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
    idle: vi.fn(),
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
    return { sent, requests, announced, findings: observer?.findings().length ?? 0 }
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
    measuredMsOff: number
    measuredMsObserve: number
    marginalMeasuredMs: number
    timingAsserted: false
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
  let measuredMsOff = 0
  let measuredMsObserve = 0
  for (const scenario of SCENARIOS) {
    const offStart = Date.now()
    const off = runOff(scenario)
    measuredMsOff += Date.now() - offStart
    const observeStart = Date.now()
    const observed = runObserved(scenario)
    measuredMsObserve += Date.now() - observeStart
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
      measuredMsOff,
      measuredMsObserve,
      marginalMeasuredMs: measuredMsObserve - measuredMsOff,
      timingAsserted: false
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
    expect(Number.isFinite(report.overhead.measuredMsObserve)).toBe(true)
    expect(Number.isFinite(report.overhead.measuredMsOff)).toBe(true)
    expect(report.overhead.measuredMsObserve).toBeGreaterThanOrEqual(0)
    expect(report.overhead.measuredMsOff).toBeGreaterThanOrEqual(0)
  })

  it('adds no outbound frames, prompts, requests or resets with observation on', async () => {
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
