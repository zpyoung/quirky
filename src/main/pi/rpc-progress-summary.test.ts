import { describe, expect, it } from 'vitest'
import {
  matchProgressEvents,
  type ProgressFinding,
  type ProgressMatchEvent
} from '../../packages/plugin-sdk/progress-matcher'
import type { JsonlRpcRecord } from '../jsonl-rpc/peer'
import { PiRpcProgressObserver } from './rpc-progress-observer'
import {
  publishTrajectoryComparisonData,
  publishTrajectoryLiveSummary,
  summarizeEvidencePages,
  summarizeProgress,
  trajectoryLivePublisher,
  type TrajectoryComparisonProjection,
  type TrajectoryLiveSummary
} from './rpc-progress-summary'

const COMMAND = 'a'.repeat(64)
const SIGNATURE = 'b'.repeat(64)

function failedCall(id: string, at: number, scope = 'scope-a'): ProgressMatchEvent {
  return {
    id,
    kind: 'command',
    scope,
    actor: 'agent',
    at,
    attempt: 'attempt-1',
    input: 'input-a',
    command: COMMAND,
    approach: null,
    outcome: 'failed',
    errorSignature: SIGNATURE,
    materialChange: false,
    checkDelta: 'unknown',
    costUsd: null,
    intent: null,
    phase: null
  }
}

function recoveredCall(id: string, at: number): ProgressMatchEvent {
  // Same input and command succeeding is the relevant success that recovers the
  // identical-failure finding; a source change on the same call would clear the
  // run first (mere change is not a recovery, exercised below).
  return {
    ...failedCall(id, at),
    outcome: 'succeeded',
    errorSignature: null,
    materialChange: false
  }
}

function changedCall(id: string, at: number): ProgressMatchEvent {
  return {
    ...failedCall(id, at),
    outcome: 'succeeded',
    errorSignature: null,
    input: 'input-b',
    materialChange: true
  }
}

const idle = {
  context: { windowTokens: null, usedTokens: null, cacheReadTokens: null, cacheWriteTokens: null },
  spend: { usd: null, unpricedMessages: true }
}

describe('summarizeProgress', () => {
  it('reports a recovered stall with its evidence and last meaningful change', () => {
    const events = [
      failedCall('e1', 10),
      failedCall('e2', 20),
      failedCall('e3', 30),
      recoveredCall('e4', 40),
      changedCall('e5', 50)
    ]
    const summary = summarizeProgress({
      events,
      result: matchProgressEvents(events),
      objective: 0,
      ...idle,
      capturedAt: 50
    })
    expect(summary.totals).toMatchObject({ calls: 5, failed: 3, recovered: 1 })
    expect(summary.findings[0]).toMatchObject({
      pattern: 'identical-failure-retry',
      status: 'recovered'
    })
    expect(summary.attempts[0]?.lastMeaningfulChangeAt).toBe(50)
    expect(summary.findings[0]?.evidenceEvents).toHaveLength(3)
    expect(summary.findings[0]?.evidenceEvents[0]).toMatchObject({ id: 'e1', outcome: 'failed' })
    expect(summary.findings[0]?.evidenceTotal).toBe(3)
    // No pricing is unknown, never zero.
    expect(summary.spend.usd).toBeNull()
    expect(summary.spend.unpricedMessages).toBe(true)
  })

  it('does not call a mere source change on the same command a recovery', () => {
    const events = [
      failedCall('e1', 10),
      failedCall('e2', 20),
      failedCall('e3', 30),
      { ...recoveredCall('e4', 40), materialChange: true }
    ]
    const summary = summarizeProgress({
      events,
      result: matchProgressEvents(events),
      objective: 0,
      ...idle,
      capturedAt: 50
    })
    expect(summary.totals).toMatchObject({ calls: 4, failed: 3, recovered: 0 })
    expect(summary.findings[0]?.status).not.toBe('recovered')
  })

  it('counts calls and failures over the full window while bounding attempts', () => {
    const events = Array.from({ length: 18 }, (_, index) =>
      failedCall(`e${index + 1}`, (index + 1) * 10, `scope-${index + 1}`)
    )
    const summary = summarizeProgress({
      events,
      result: matchProgressEvents(events),
      objective: 0,
      ...idle,
      capturedAt: 200
    })
    expect(summary.totals).toMatchObject({ calls: 18, failed: 18 })
    expect(summary.attempts).toHaveLength(16)
  })

  it('keeps an open stall redundant and partial coverage visible', () => {
    const events = [failedCall('e1', 10), failedCall('e2', 20), failedCall('e3', 30)]
    const summary = summarizeProgress({
      events,
      result: matchProgressEvents(events),
      objective: 0,
      ...idle,
      capturedAt: 50
    })
    expect(summary.totals.failed).toBe(3)
    expect(summary.totals.redundant).toBeGreaterThan(0)
    expect(summary.findings[0]?.status).toBe('open')
    expect(summary.attempts[0]?.lastMeaningfulChangeAt).toBeNull()
  })
})

describe('what counts as a call', () => {
  function frame(partial: Record<string, unknown>): JsonlRpcRecord {
    return partial as JsonlRpcRecord
  }

  it('counts a delegate once and the host notes around it never', () => {
    const observer = new PiRpcProgressObserver('session-1', { workspacePath: '/host/folder' })
    const call = { toolCallId: 'agent-1', toolName: 'Agent' }
    observer.tool(frame({ type: 'tool_execution_start', ...call, args: { description: 'x' } }), 10)
    observer.tool(
      frame({ type: 'tool_execution_end', ...call, result: { content: [], details: {} } }),
      20
    )
    observer.noteCheckpointDelta('worse', 'checkpoint-1', 30)
    observer.idle(40)
    const events = observer.events()
    const summary = summarizeProgress({
      events,
      result: matchProgressEvents(events),
      objective: 0,
      ...idle,
      capturedAt: 50
    })
    expect(events.map((event) => event.kind)).toEqual(['delegate', 'delegate', 'check', 'wait'])
    expect(summary.totals).toMatchObject({ calls: 1, failed: 0 })
  })

  it('never lets inspection calls feed retry detectors', () => {
    const observer = new PiRpcProgressObserver('session-1', { workspacePath: '/host/folder' })
    for (const toolName of ['inspect_progress', 'inspect_cost', 'find_similar_runs']) {
      for (let index = 0; index !== 3; index += 1) {
        const id = `${toolName}-call-${index}`
        observer.tool(
          frame({ type: 'tool_execution_start', toolCallId: id, toolName, args: {} }),
          index * 10
        )
        observer.tool(
          frame({
            type: 'tool_execution_end',
            toolCallId: id,
            toolName,
            isError: true,
            result: { content: [{ type: 'text', text: 'same failure' }] }
          }),
          index * 10 + 1
        )
      }
    }
    expect(observer.events()).toEqual([])
    expect(observer.findings()).toEqual([])
  })
})

describe('summarizeEvidencePages', () => {
  it('pages truncated evidence with attempt and input fingerprint, never a revision', () => {
    const events = Array.from({ length: 9 }, (_, index) =>
      failedCall(`e${index + 1}`, (index + 1) * 10)
    )
    const result = matchProgressEvents(events)
    const summary = summarizeProgress({ events, result, objective: 0, ...idle, capturedAt: 100 })
    expect(summary.findings[0]?.evidenceEvents).toHaveLength(6)
    expect(summary.findings[0]?.evidenceEvents[0]).toMatchObject({
      attempt: 'attempt-1',
      revision: null,
      inputFingerprint: 'input-a'
    })
    const pages = summarizeEvidencePages({ events, result, capturedAt: 100 })
    expect(pages.pages).toHaveLength(1)
    expect(pages.pages[0]?.evidenceTotal).toBe(9)
    expect(pages.pages[0]?.events.map((event) => event.id)).toEqual([
      'e1',
      'e2',
      'e3',
      'e4',
      'e5',
      'e6',
      'e7',
      'e8',
      'e9'
    ])
    expect(pages.pages[0]?.events[8]).toMatchObject({
      attempt: 'attempt-1',
      revision: null,
      inputFingerprint: 'input-a'
    })
    expect(pages.generation).toBe(summary.generation)
  })

  it('bounds pages and events for a deep history', () => {
    const events = Array.from({ length: 60 }, (_, index) => failedCall(`e${index + 1}`, index + 1))
    const result = matchProgressEvents(events)
    const first = result.findings[0]
    if (!first) {
      throw new Error('finding missing')
    }
    const findings: ProgressFinding[] = []
    for (const index of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      findings.push({ ...first, evidence: events.map((event) => event.id), firstIndex: index })
    }
    const deep = { ...result, findings }
    const pages = summarizeEvidencePages({ events, result: deep, capturedAt: 100 })
    expect(pages.pages.length).toBeLessThanOrEqual(8)
    let publishedEvents = 0
    for (const page of pages.pages) {
      expect(page.events.length).toBeLessThanOrEqual(48)
      publishedEvents += page.events.length
    }
    // The whole payload must survive the agent-data value cap unsliced (16 KiB), even
    // though ten findings x 60 events would serialise far beyond it without budgeting.
    expect(Buffer.byteLength(JSON.stringify(pages), 'utf8')).toBeLessThanOrEqual(16 * 1024)
    expect(publishedEvents).toBeGreaterThan(48)
    expect(publishedEvents).toBeLessThan(10 * 48)
  })

  it('publishes nothing after observation turns off even with events still present', () => {
    const events = [failedCall('e1', 10), failedCall('e2', 20), failedCall('e3', 30)]
    const result = matchProgressEvents(events)
    let enabled = true
    const seen: string[] = []
    const publish = () =>
      publishTrajectoryLiveSummary(
        {
          isEnabled: () => enabled,
          events: () => events,
          result: () => result,
          objectiveIndex: () => 0
        },
        idle,
        100,
        ({ summary, pages }) => {
          seen.push(summary === null ? 'summary-null' : 'summary')
          seen.push(pages === null ? 'pages-null' : 'pages')
        }
      )
    publish()
    enabled = false
    publish()
    expect(seen).toEqual(['summary', 'pages', 'summary-null', 'pages-null'])
  })

  it('publishes nothing while revoked-empty even when re-enabled with stale events present', () => {
    const events = [failedCall('e1', 10), failedCall('e2', 20), failedCall('e3', 30)]
    const result = matchProgressEvents(events)
    const seen: string[] = []
    publishTrajectoryLiveSummary(
      {
        isEnabled: () => true,
        isRevokedEmpty: () => true,
        events: () => events,
        result: () => result,
        objectiveIndex: () => 0
      },
      idle,
      100,
      ({ summary, pages }) => {
        seen.push(summary === null ? 'summary-null' : 'summary')
        seen.push(pages === null ? 'pages-null' : 'pages')
      }
    )
    expect(seen).toEqual(['summary-null', 'pages-null'])
  })

  it('clears pages with the summary when observation is off', () => {
    const events = [failedCall('e1', 10), failedCall('e2', 20), failedCall('e3', 30)]
    const result = matchProgressEvents(events)
    const published: (TrajectoryLiveSummary | null)[] = []
    const cleared: boolean[] = []
    publishTrajectoryLiveSummary(
      {
        isEnabled: () => false,
        events: () => events,
        result: () => result,
        objectiveIndex: () => 0
      },
      idle,
      100,
      ({ summary, pages }) => {
        published.push(summary)
        cleared.push(pages === null)
      }
    )
    expect(published).toEqual([null])
    expect(cleared).toEqual([true])
    // No snapshot (grant gone) clears the pages with the summary too, never a stale sibling.
    publishTrajectoryLiveSummary(
      {
        isEnabled: () => true,
        events: () => events,
        result: () => result,
        objectiveIndex: () => 0
      },
      null,
      100,
      ({ summary, pages }) => {
        published.push(summary)
        cleared.push(pages === null)
      }
    )
    expect(published).toEqual([null, null])
    expect(cleared).toEqual([true, true])
  })
})

describe('publishTrajectoryComparisonData', () => {
  const stored: TrajectoryComparisonProjection = {
    version: 1,
    kind: 'compare',
    generation: '0:3',
    objective: 0,
    seq: 1,
    capturedAt: 5,
    left: { run: 'run-1', attempt: 'attempt-failed' },
    right: { run: 'run-1', attempt: 'attempt-passed' },
    commonSteps: 3,
    firstDivergence: { leftIndex: 2, rightIndex: 2, leftKey: 'tool:bash', rightKey: 'edit:file' },
    leftOnly: { keys: ['tool:bash'], total: 1 },
    rightOnly: { keys: [], total: 0 },
    spend: { sharedPrefixSteps: 2, combined: [], left: [], right: [] },
    coverage: { gaps: [], leftGaps: [], rightGaps: [] }
  }
  const data = {
    summary: {
      version: 1 as const,
      capturedAt: 100,
      generation: 'current-generation',
      objective: 0,
      coverage: { complete: true, gaps: [], ending: 'running' },
      totals: { calls: 0, failed: 0, recovered: 0, redundant: 0 },
      attempts: [],
      findings: [],
      context: {
        windowTokens: null,
        usedTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null
      },
      spend: { usd: null, unpricedMessages: true }
    },
    pages: { version: 1 as const, capturedAt: 100, generation: 'current-generation', pages: [] }
  }

  it('publishes the stored projection verbatim inside its proved objective window', () => {
    const seen: (TrajectoryComparisonProjection | null)[] = []
    const kept = publishTrajectoryComparisonData(stored, data, (_key, value) => {
      seen.push(value)
    })
    expect(kept).toBe(stored)
    expect(seen).toEqual([stored])
  })

  it('drops the projection once the objective window has moved on', () => {
    const seen: (TrajectoryComparisonProjection | null)[] = []
    const moved = {
      ...data,
      summary: { ...data.summary, objective: 1, generation: '1:9' },
      pages: { ...data.pages, generation: '1:9' }
    }
    const kept = publishTrajectoryComparisonData(stored, moved, (_key, value) => {
      seen.push(value)
    })
    expect(kept).toBeNull()
    expect(seen).toEqual([null])
  })

  it('drops the projection and clears its key when live data is gone', () => {
    const seen: (TrajectoryComparisonProjection | null)[] = []
    const kept = publishTrajectoryComparisonData(stored, null, (_key, value) => {
      seen.push(value)
    })
    expect(kept).toBeNull()
    expect(seen).toEqual([null])
  })

  it('clears the key when nothing was ever projected', () => {
    const seen: (TrajectoryComparisonProjection | null)[] = []
    const kept = publishTrajectoryComparisonData(null, data, (_key, value) => {
      seen.push(value)
    })
    expect(kept).toBeNull()
    expect(seen).toEqual([null])
  })
})

describe('trajectoryLivePublisher', () => {
  function harness(state: { objective: number; enabled: boolean }) {
    const published: [string, unknown][] = []
    const result = matchProgressEvents([])
    const publisher = trajectoryLivePublisher(
      () =>
        state.enabled
          ? {
              isEnabled: () => true,
              events: () => [],
              result: () => result,
              objectiveIndex: () => state.objective,
              generation: () => `${state.objective}:7`
            }
          : null,
      () => idle,
      (key, value) => {
        published.push([key, value])
      }
    )
    const comparisons = () =>
      published
        .filter(([key]) => key === 'trajectory:comparison')
        .map(([, value]) => value as TrajectoryComparisonProjection | null)
    return { publisher, comparisons }
  }

  const projection = (seq: number): TrajectoryComparisonProjection => ({
    version: 1,
    kind: 'compare',
    generation: '0:3',
    objective: 0,
    seq,
    capturedAt: 5,
    left: { run: 'run-1', attempt: 'attempt-failed' },
    right: { run: 'run-1', attempt: 'attempt-passed' },
    commonSteps: 1,
    firstDivergence: { leftIndex: null, rightIndex: null, leftKey: null, rightKey: null },
    leftOnly: { keys: [], total: 0 },
    rightOnly: { keys: [], total: 0 },
    spend: { sharedPrefixSteps: 0, combined: [], left: [], right: [] },
    coverage: { gaps: [], leftGaps: [], rightGaps: [] }
  })

  it('publishes the latest begun query verbatim and drops it when the objective moves', () => {
    const state = { objective: 0, enabled: true }
    const { publisher, comparisons } = harness(state)
    const token = publisher.beginQuery()
    publisher.project(projection(token.seq), token, 'scope-a')
    expect(comparisons().at(-1)).toMatchObject({ generation: '0:3', seq: 0 })
    state.objective = 1
    publisher.publish()
    expect(comparisons().at(-1) ?? null).toBeNull()
  })

  it('consumes the token on first answer so a duplicate can neither republish nor clear', () => {
    const state = { objective: 0, enabled: true }
    const { publisher, comparisons } = harness(state)
    const token = publisher.beginQuery()
    publisher.project(projection(token.seq), token, 'scope-a')
    const afterFirst = comparisons().length
    publisher.project(projection(token.seq), token, 'scope-a')
    expect(comparisons()).toHaveLength(afterFirst)
    publisher.project(null, token)
    expect(comparisons()).toHaveLength(afterFirst)
    publisher.publish()
    expect(comparisons().at(-1)).toMatchObject({ seq: 0 })
  })

  it('expires an in-flight token on a null-live publish and accepts the next query after', () => {
    const state = { objective: 0, enabled: true }
    const { publisher, comparisons } = harness(state)
    const stale = publisher.beginQuery()
    state.enabled = false
    publisher.publish()
    state.enabled = true
    publisher.project(projection(stale.seq), stale, 'scope-a')
    expect(comparisons().at(-1) ?? null).toBeNull()
    const fresh = publisher.beginQuery()
    publisher.project(projection(fresh.seq), fresh, 'scope-a')
    expect(comparisons().at(-1)).toMatchObject({ seq: 1 })
  })

  it('refuses an in-flight first query interrupted by invalidation, then accepts the next', () => {
    const state = { objective: 0, enabled: true }
    const { publisher, comparisons } = harness(state)
    const first = publisher.beginQuery()
    publisher.invalidateFor('scope-a')
    publisher.project(projection(first.seq), first, 'scope-a')
    expect(comparisons()).toEqual([null])
    const second = publisher.beginQuery()
    publisher.project(projection(second.seq), second, 'scope-a')
    expect(comparisons().at(-1)).toMatchObject({ seq: 1 })
  })

  it('refuses out-of-order, stale-null and foreign-instance answers', () => {
    const state = { objective: 0, enabled: true }
    const { publisher, comparisons } = harness(state)
    const other = harness(state).publisher
    const first = publisher.beginQuery()
    const second = publisher.beginQuery()
    publisher.project(projection(second.seq), second, 'scope-a')
    publisher.project(projection(first.seq), first, 'scope-a')
    expect(comparisons().at(-1)).toMatchObject({ seq: 1 })
    publisher.project(null, first)
    expect(comparisons().at(-1)).toMatchObject({ seq: 1 })
    const foreign = other.beginQuery()
    publisher.project(projection(foreign.seq), foreign, 'scope-a')
    expect(comparisons().at(-1)).toMatchObject({ seq: 1 })
  })

  it('retains an unrelated scope and clears only its own', () => {
    const state = { objective: 0, enabled: true }
    const { publisher, comparisons } = harness(state)
    const token = publisher.beginQuery()
    publisher.project(projection(token.seq), token, 'scope-a')
    publisher.invalidateFor('scope-b')
    publisher.publish()
    expect(comparisons().at(-1)).toMatchObject({ seq: 0 })
    publisher.invalidateFor('scope-a')
    expect(comparisons().at(-1)).toBeNull()
  })
})
