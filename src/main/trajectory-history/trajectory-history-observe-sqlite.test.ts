// Real SQLite Observe parity (FAB-71 cross-component acceptance): events ingested into a real
// TraceObservationService (SQLite control and event stores in a temp directory) are collected
// through observeHistorySource and must answer identically to the portable TrajectoryStore
// source seeded with the same collected events. Scoped bounded paging, cancellation, revocation
// between pages, deletion and expiry all go through the SQLite collector here; arrays supplied
// as Observe (trajectory-history-service.test) do not prove this path.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createMemoryTrajectory,
  TRAJECTORY_CAPABILITIES,
  type TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import { TRACE_LIMITS } from '../../shared/trace-observation'
import {
  checkEvent,
  editEvent,
  launchEvent,
  settlementEvent,
  toolPair,
  usageEvent,
  type FixtureScope
} from '../../shared/trajectory-history-fixture'
import {
  ALPHA,
  ALPHA_WORKSPACE,
  BETA,
  BETA_WORKSPACE,
  TRACE_CATALOG
} from '../trace-observation/trace-observation-test-fixture'
import {
  TraceObservationService,
  type TraceSessionCaller
} from '../trace-observation/trace-observation-service'
import {
  TrajectoryHistoryService,
  observeHistorySource,
  trajectoryStoreHistorySource,
  type TrajectoryCollectResult,
  type TrajectoryHistoryCaller
} from './trajectory-history-service'
import { trajectoryHistory } from '../../../plugins/pi-bolt/src/extension/trajectory-history'
import type {
  HarnessModuleBridge,
  HarnessTool,
  HarnessToolCall
} from '../../packages/plugin-sdk/harness-bridge'
import { matchProgressEvents } from '../../packages/plugin-sdk/progress-matcher'
import { trajectoryHistoryModule } from '../pi/harness-bridge/trajectory-history-module'
import type { HostModuleCall } from '../pi/harness-bridge/host-module'
import {
  trajectoryLivePublisher,
  type TrajectoryComparisonProjection
} from '../pi/rpc-progress-summary'

const DAY_MS = 24 * 60 * 60_000
const ENABLE_AT = Date.parse('2026-12-24T09:00:00.000Z')
const INGEST_AT = Date.parse('2026-12-24T10:10:00.000Z')

const personCaller: TrajectoryHistoryCaller = { kind: 'person', project: ALPHA, agent: 'pi' }
const sessionACaller: TrajectoryHistoryCaller = {
  kind: 'session',
  sessionId: 'session-a',
  bridgeProved: true
}

function verifiedAttempt(
  prefix: string,
  attempt: string,
  session: string,
  usages = 1
): TrajectoryEvent[] {
  const at: FixtureScope = { run: 'run-1', attempt, session }
  const events: TrajectoryEvent[] = [launchEvent(`${prefix}-launch`, 1, at)]
  for (let index = 0; index !== usages; index += 1) {
    events.push(usageEvent(`${prefix}-usage-${index}`, 2 + index, at, { micros: '1000' }))
  }
  const base = 2 + usages
  events.push(
    ...toolPair(`${prefix}-bash`, base, at, `${prefix}-call`, 'bash', 'failure'),
    editEvent(`${prefix}-edit`, base + 2, at, 'component-a'),
    checkEvent(`${prefix}-check`, base + 3, at, 'passed'),
    settlementEvent(`${prefix}-settled`, base + 4, at, 'success')
  )
  return events
}

function failedAttempt(prefix: string, attempt: string, session: string): TrajectoryEvent[] {
  const at: FixtureScope = { run: 'run-1', attempt, session }
  return [
    launchEvent(`${prefix}-launch`, 1, at),
    usageEvent(`${prefix}-usage`, 2, at),
    ...toolPair(`${prefix}-bash`, 3, at, `${prefix}-call`, 'bash', 'failure'),
    settlementEvent(`${prefix}-settled`, 5, at, 'failure')
  ]
}

/** A later passing check with no intervention between failure and check: never a recovery. */
function misleadingAttempt(prefix: string, attempt: string, session: string): TrajectoryEvent[] {
  const at: FixtureScope = { run: 'run-1', attempt, session }
  return [
    launchEvent(`${prefix}-launch`, 1, at),
    usageEvent(`${prefix}-usage`, 2, at),
    ...toolPair(`${prefix}-bash`, 3, at, `${prefix}-call`, 'bash', 'failure'),
    checkEvent(`${prefix}-check`, 5, at, 'passed'),
    settlementEvent(`${prefix}-settled`, 6, at, 'success')
  ]
}

function unrelatedAttempt(prefix: string, attempt: string, session: string): TrajectoryEvent[] {
  const at: FixtureScope = { run: 'run-1', attempt, session }
  return [
    launchEvent(`${prefix}-launch`, 1, at),
    usageEvent(`${prefix}-usage`, 2, at),
    ...toolPair(`${prefix}-read`, 3, at, `${prefix}-call`, 'read', 'success'),
    checkEvent(`${prefix}-check`, 5, at, 'passed'),
    settlementEvent(`${prefix}-settled`, 6, at, 'success')
  ]
}

let root: string
let now: number
let service: TraceObservationService
const records = new Map<string, TraceSessionCaller['record']>()

function recordOf(sessionId: string, workspaceId: string): TraceSessionCaller['record'] {
  const record: TraceSessionCaller['record'] = {
    sessionId,
    provider: 'pi',
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId,
      workspaceKind: 'git-worktree'
    }
  }
  records.set(sessionId, record)
  return record
}

function callerOf(sessionId: string): TraceSessionCaller {
  const record = records.get(sessionId)
  if (!record) {
    throw new Error(`no record for ${sessionId}`)
  }
  return { record, holdsProof: true }
}

const enableProject = (project: string) =>
  service.enable({
    project,
    agent: 'pi',
    workspaces: null,
    branches: null,
    holdouts: [],
    exportTo: [],
    limits: { maxAgeDays: 1, maxBytes: TRACE_LIMITS.maxBytes.default }
  })

/** Ingests fixture events under the real collection scope handles a chat is given. */
async function ingestAs(sessionId: string, events: TrajectoryEvent[]): Promise<void> {
  const caller = callerOf(sessionId)
  const { collection, scope } = await service.openCollection(caller, TRAJECTORY_CAPABILITIES)
  const rewritten = events.map((event) => ({
    ...event,
    scope: { ...event.scope, project: scope.project, host: scope.host, session: scope.session }
  }))
  await service.ingest(caller, collection, rewritten)
}

let observedService: TrajectoryHistoryService
let portableService: TrajectoryHistoryService
let collected: Extract<TrajectoryCollectResult, { status: 'ok' }>
let verifiedRef: { run: string; attempt: string }
let failedRef: { run: string; attempt: string }
let misleadingRef: { run: string; attempt: string }
let otherVerifiedRef: { run: string; attempt: string }
let betaAttempt: string

async function collectAndSeed(): Promise<void> {
  const source = observeHistorySource(service, (sessionId) => records.get(sessionId) ?? null)
  const result = await source(sessionACaller, new AbortController().signal)
  if (result.status !== 'ok') {
    throw new Error(`expected collection, got ${result.reason}`)
  }
  collected = result
  const memory = createMemoryTrajectory()
  await memory.accept(collected.events)
  observedService = new TrajectoryHistoryService({ collect: source, timeoutMs: 5000 })
  portableService = new TrajectoryHistoryService({
    collect: trajectoryStoreHistorySource(memory, collected.project, collected.host),
    timeoutMs: 5000
  })
  const groups = new Map<string, TrajectoryEvent[]>()
  for (const event of collected.events) {
    const key = `${event.scope.session}|${event.scope.attempt}`
    groups.set(key, [...(groups.get(key) ?? []), event])
  }
  const hasToolFailure = (events: TrajectoryEvent[]) =>
    events.some((e) => e.type === 'tool' && e.phase === 'ended' && e.outcome === 'failure')
  const hasPassedCheck = (events: TrajectoryEvent[]) =>
    events.some((e) => e.type === 'check' && e.status === 'passed')
  const hasEdit = (events: TrajectoryEvent[]) => events.some((e) => e.type === 'edit')
  const refOf = (events: TrajectoryEvent[]) => ({
    run: events[0]?.scope.run ?? '',
    attempt: events[0]?.scope.attempt ?? ''
  })
  const own = [...groups.values()].filter(
    (events) => events[0]?.scope.session === collected.sessionHandle
  )
  const verified = own.find(
    (events) => hasEdit(events) && hasPassedCheck(events) && hasToolFailure(events)
  )
  const failed = own.find(
    (events) => hasToolFailure(events) && !hasEdit(events) && !hasPassedCheck(events)
  )
  const misleading = own.find(
    (events) => hasToolFailure(events) && hasPassedCheck(events) && !hasEdit(events)
  )
  const otherVerified = [...groups.values()].find(
    (events) =>
      events[0]?.scope.session !== collected.sessionHandle &&
      hasEdit(events) &&
      hasPassedCheck(events) &&
      hasToolFailure(events)
  )
  if (!verified || !failed || !misleading || !otherVerified) {
    throw new Error('fixture groups not found in collected events')
  }
  verifiedRef = refOf(verified)
  failedRef = refOf(failed)
  misleadingRef = refOf(misleading)
  otherVerifiedRef = refOf(otherVerified)
}

async function walkTimeline(
  history: TrajectoryHistoryService,
  caller: TrajectoryHistoryCaller,
  limit: number
): Promise<{ refs: { run: string; attempt: string }[]; pages: number[] }> {
  const refs: { run: string; attempt: string }[] = []
  const pages: number[] = []
  let cursor: string | null = null
  for (;;) {
    const page = await history.timeline(caller, { limit, cursor })
    if (page.status !== 'ok') {
      throw new Error(`timeline page unavailable: ${page.reason}`)
    }
    pages.push(page.value.attempts.length)
    refs.push(
      ...page.value.attempts.map((attempt) => ({
        run: attempt.ref.run,
        attempt: attempt.ref.attempt
      }))
    )
    if (!page.value.more) {
      expect(page.value.cursor).toBeNull()
      break
    }
    cursor = page.value.cursor
  }
  return { refs, pages }
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'quirky-trajectory-observe-'))
  now = ENABLE_AT
  records.clear()
  recordOf('session-a', ALPHA_WORKSPACE)
  recordOf('session-b', ALPHA_WORKSPACE)
  recordOf('session-c', BETA_WORKSPACE)
  service = new TraceObservationService({
    directory: join(root, 'trace-observation'),
    hostId: async () => 'host-raw-id',
    consentHost: async () => 'host-raw-id',
    catalog: async () => TRACE_CATALOG,
    now: () => now
  })
  await service.start()
  await enableProject(ALPHA)
  await enableProject(BETA)
  now = INGEST_AT
  await ingestAs('session-a', [
    ...verifiedAttempt('va', 'attempt-verified-a', 'session-a'),
    ...failedAttempt('fa', 'attempt-failed-a', 'session-a'),
    ...misleadingAttempt('ma', 'attempt-misleading-a', 'session-a'),
    ...unrelatedAttempt('ua', 'attempt-unrelated-a', 'session-a')
  ])
  await ingestAs('session-b', [...verifiedAttempt('vb', 'attempt-verified-b', 'session-b', 3)])
  await ingestAs('session-c', [...verifiedAttempt('vc', 'attempt-verified-c', 'session-c')])
  const beta = await service.collectedAsPerson(BETA, 'pi')
  betaAttempt = beta.events[0]?.scope.attempt ?? ''
  await collectAndSeed()
})

afterEach(() => {
  service.stop()
  rmSync(root, { recursive: true, force: true })
})

describe('real SQLite Observe collector parity with the portable source', () => {
  it('collects the alpha collection through SQLite and nothing from the beta project', async () => {
    expect(collected.events.length).toBeGreaterThan(0)
    expect(collected.events.every((event) => event.scope.project === collected.project)).toBe(true)
    expect(collected.events.some((event) => event.scope.attempt === betaAttempt)).toBe(false)
    expect(betaAttempt).not.toBe('')
  })

  it('gives identical scoped bounded paging from Observe and the portable store', async () => {
    const fromObserve = await walkTimeline(observedService, personCaller, 2)
    const fromPortable = await walkTimeline(portableService, personCaller, 2)
    expect(fromObserve.pages).toEqual([2, 2, 1])
    expect(fromObserve.refs).toHaveLength(5)
    expect(new Set(fromObserve.refs.map((ref) => ref.attempt)).size).toBe(5)
    expect(fromPortable.refs).toEqual(fromObserve.refs)
    const firstObserve = await observedService.timeline(personCaller, { limit: 2 })
    const firstPortable = await portableService.timeline(personCaller, { limit: 2 })
    expect(firstPortable).toEqual(firstObserve)
    const clamped = await observedService.timeline(personCaller, { limit: 999 })
    expect(clamped.status).toBe('ok')
    if (clamped.status === 'ok') {
      expect(clamped.value.totalAttempts).toBe(5)
      expect(clamped.value.more).toBe(false)
    }
  })

  it('gives identical comparison, similar, cohort and person cost answers', async () => {
    const compareArgs = [personCaller, failedRef, verifiedRef] as const
    const comparedObserve = await observedService.compare(...compareArgs)
    expect(comparedObserve.status).toBe('ok')
    if (comparedObserve.status === 'ok') {
      expect(comparedObserve.value.commonSteps).toBeGreaterThan(0)
      expect(comparedObserve.value.firstDivergence.leftKey).not.toBeNull()
      expect(comparedObserve.value.firstDivergence.rightKey).not.toBeNull()
    }
    expect(await portableService.compare(...compareArgs)).toEqual(comparedObserve)
    expect(await portableService.similar(personCaller, { failureTool: 'bash' })).toEqual(
      await observedService.similar(personCaller, { failureTool: 'bash' })
    )
    expect(await portableService.cohort(personCaller, 'tool')).toEqual(
      await observedService.cohort(personCaller, 'tool')
    )
    const personCostObserve = await observedService.cost(personCaller)
    expect(personCostObserve.status).toBe('ok')
    if (personCostObserve.status === 'ok') {
      expect(personCostObserve.spend.requests).toBe(7)
    }
    expect(await portableService.cost(personCaller)).toEqual(personCostObserve)
  })

  it('scopes session cost to the caller and excludes the caller from its own similar results', async () => {
    const ownCost = await observedService.cost(sessionACaller)
    expect(ownCost.status).toBe('ok')
    if (ownCost.status === 'ok') {
      expect(ownCost.spend.requests).toBe(4)
    }
    const similar = await observedService.similar(sessionACaller, { failureTool: 'bash' })
    expect(similar.status).toBe('ok')
    if (similar.status === 'ok') {
      const ownAttempts = collected.events
        .filter((event) => event.scope.session === collected.sessionHandle)
        .map((event) => event.scope.attempt)
      for (const match of similar.value.matches) {
        expect(ownAttempts).not.toContain(match.ref.attempt)
      }
      expect(similar.value.matches.map((match) => match.ref.attempt)).toContain(
        collected.events.find((event) => event.scope.session !== collected.sessionHandle)?.scope
          .attempt
      )
    }
  })

  it('answers cancelled for a pre-aborted signal on both sources and mid-walk', async () => {
    const aborted = AbortSignal.abort()
    for (const history of [observedService, portableService]) {
      const result = await history.timeline(personCaller, { limit: 2, signal: aborted })
      expect(result.status).toBe('unavailable')
      if (result.status === 'unavailable') {
        expect(result.reason).toBe('cancelled')
      }
    }
    const controller = new AbortController()
    const first = await observedService.timeline(personCaller, { limit: 2 })
    if (first.status !== 'ok' || !first.value.cursor) {
      throw new Error('expected first page with cursor')
    }
    controller.abort()
    const second = await observedService.timeline(personCaller, {
      limit: 2,
      cursor: first.value.cursor,
      signal: controller.signal
    })
    expect(second.status).toBe('unavailable')
    if (second.status === 'unavailable') {
      expect(second.reason).toBe('cancelled')
    }
  })

  it('refuses the next page after collection stops, and the old cursor after re-enable', async () => {
    // The session caller, not a person: a stopped grant's history stays readable by a
    // person, but the chat's own bridge path ends with collection.
    const first = await observedService.timeline(sessionACaller, { limit: 2 })
    if (first.status !== 'ok' || !first.value.cursor) {
      throw new Error('expected first page with cursor')
    }
    const cursor = first.value.cursor
    await service.stopCollecting(ALPHA, 'pi')
    const revokedPage = await observedService.timeline(sessionACaller, { limit: 2, cursor })
    expect(revokedPage.status).toBe('unavailable')
    if (revokedPage.status === 'unavailable') {
      expect(revokedPage.reason).toBe('history_disabled')
    }
    await enableProject(ALPHA)
    const afterReEnable = await observedService.timeline(sessionACaller, { limit: 2, cursor })
    expect(afterReEnable.status).toBe('unavailable')
    if (afterReEnable.status === 'unavailable') {
      expect(afterReEnable.reason).toBe('invalid_cursor')
    }
  })

  it('answers a real zero after erasure, distinct from unavailable, with no stale recovery', async () => {
    await service.erase(ALPHA, 'pi')
    const timeline = await observedService.timeline(personCaller, {})
    expect(timeline.status).toBe('ok')
    if (timeline.status === 'ok') {
      expect(timeline.value.totalAttempts).toBe(0)
    }
    const recoveries = await observedService.recoveries(personCaller, { failureTool: 'bash' })
    expect(recoveries.status).toBe('ok')
    if (recoveries.status === 'ok') {
      expect(recoveries.value.matches).toEqual([])
      expect(recoveries.value.insufficientEvidence).toBe(true)
    }
    expect(JSON.stringify(recoveries)).not.toContain(verifiedRef.attempt)
  })

  it('returns no stale history after the retention limit passes', async () => {
    now = INGEST_AT + 2 * DAY_MS
    const timeline = await observedService.timeline(personCaller, {})
    expect(timeline.status).toBe('ok')
    if (timeline.status === 'ok') {
      expect(timeline.value.totalAttempts).toBe(0)
    }
    const recoveries = await observedService.recoveries(personCaller, { failureTool: 'bash' })
    expect(recoveries.status).toBe('ok')
    if (recoveries.status === 'ok') {
      expect(recoveries.value.matches).toEqual([])
      expect(recoveries.value.insufficientEvidence).toBe(true)
    }
  })

  it('answers unavailable, not zero, when the Observe store is stopped', async () => {
    service.stop()
    const result = await observedService.timeline(personCaller, {})
    expect(result.status).toBe('unavailable')
    if (result.status === 'unavailable') {
      expect(result.reason).toBe('history_disabled')
    }
  })
})

describe('managed tools over the real SQLite Observe store', () => {
  const liveSummary = {
    version: 1 as const,
    capturedAt: 1,
    generation: '0:7',
    objective: 0,
    coverage: { complete: true, gaps: [], ending: 'running' },
    totals: { calls: 1, failed: 0, recovered: 0, redundant: 0 },
    attempts: [],
    findings: [],
    context: {
      windowTokens: null,
      usedTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null
    },
    spend: { usd: null, unpricedMessages: true }
  }

  function managedTools() {
    const published: [string, unknown][] = []
    const publisher = trajectoryLivePublisher(
      () => ({
        isEnabled: () => true,
        events: () => [],
        result: () => matchProgressEvents([]),
        objectiveIndex: () => 0,
        generation: () => '0:7'
      }),
      () => ({
        context: {
          windowTokens: null,
          usedTokens: null,
          cacheReadTokens: null,
          cacheWriteTokens: null
        },
        spend: { usd: null, unpricedMessages: true }
      }),
      (key, value) => {
        published.push([key, value])
      }
    )
    const history = new TrajectoryHistoryService({
      collect: observeHistorySource(service, (sessionId) => records.get(sessionId) ?? null),
      timeoutMs: 5000
    })
    const module = trajectoryHistoryModule({
      live: () => liveSummary,
      history: () => history,
      beginQuery: (_sessionId) => publisher.beginQuery(),
      project: (_sessionId, projection, token, scope) => publisher.project(projection, token, scope)
    })
    // SAFETY: only the fields the handlers read (scope, signal) are real.
    const call = {
      scope: { host: 'host-1', workspace: 'ws-1', session: 'session-b', generation: 'gen-1' },
      signal: new AbortController().signal
    } as unknown as HostModuleCall
    const requests = module.requests as unknown as Record<
      string,
      (params: unknown, call: HostModuleCall) => Promise<unknown>
    >
    const tools: HarnessTool[] = []
    const bridge = {
      offerTool: (tool: HarnessTool) => tools.push(tool),
      showStatus: () => {},
      request: async (name: string, params: unknown) => {
        const handler = requests[name]
        if (!handler) {
          throw new Error(`no host request ${name}`)
        }
        return handler(params, call)
      }
    } as unknown as HarnessModuleBridge<'trajectory-history'>
    trajectoryHistory.start(bridge)
    const toolCall: HarnessToolCall = {
      toolCallId: 'managed-test-call',
      signal: call.signal,
      earlierCalls: () => []
    }
    const toolOf = (name: string) => {
      const tool = tools.find((entry) => entry.name === name)
      if (!tool) {
        throw new Error(`tool missing ${name}`)
      }
      return tool
    }
    const comparisons = () =>
      published.filter(([key]) => key === 'trajectory:comparison').map(([, value]) => value)
    return { publisher, toolOf, comparisons, call: toolCall }
  }

  const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)

  const matchesOf = (
    details: unknown
  ): { ref: { run: string; attempt: string }; recovery: string | null; score: number }[] => {
    if (!isRecord(details) || !Array.isArray(details.matches)) {
      throw new Error('matches missing from tool details')
    }
    return details.matches.map((entry) => {
      if (!isRecord(entry) || !isRecord(entry.ref)) {
        throw new Error('match ref missing from tool details')
      }
      const { run, attempt } = entry.ref
      if (typeof run !== 'string' || typeof attempt !== 'string') {
        throw new Error('match ref handles missing from tool details')
      }
      if (entry.recovery !== null && typeof entry.recovery !== 'string') {
        throw new Error('match recovery missing from tool details')
      }
      if (typeof entry.score !== 'number') {
        throw new Error('match score missing from tool details')
      }
      return { ref: { run, attempt }, recovery: entry.recovery, score: entry.score }
    })
  }

  const isCompareProjection = (value: unknown): value is TrajectoryComparisonProjection =>
    isRecord(value) &&
    value.kind === 'compare' &&
    isRecord(value.left) &&
    isRecord(value.right) &&
    typeof value.left.run === 'string' &&
    typeof value.left.attempt === 'string' &&
    typeof value.right.run === 'string' &&
    typeof value.right.attempt === 'string' &&
    typeof value.seq === 'number' &&
    typeof value.commonSteps === 'number'

  const compareExact = (
    toolOf: (name: string) => HarnessTool,
    toolCall: HarnessToolCall,
    left: { run: string; attempt: string },
    right: { run: string; attempt: string }
  ) =>
    toolOf('compare_runs').execute(
      {
        leftRun: left.run,
        leftAttempt: left.attempt,
        rightRun: right.run,
        rightAttempt: right.attempt
      },
      toolCall
    )

  it('serves exact failed, verified and misleading controls through the managed tools', async () => {
    const { toolOf, comparisons, call } = managedTools()
    expect(misleadingRef.attempt).not.toBe(failedRef.attempt)
    expect(misleadingRef.attempt).not.toBe(verifiedRef.attempt)
    expect(otherVerifiedRef.attempt).not.toBe(verifiedRef.attempt)
    for (const ref of [verifiedRef, failedRef, misleadingRef, otherVerifiedRef]) {
      expect(ref.run).toMatch(/^fp:/)
      expect(ref.attempt).toMatch(/^fp:/)
    }
    const recoveries = await toolOf('find_recoveries').execute({ failureTool: 'bash' }, call)
    const recovered = matchesOf(recoveries.details)
    expect(recovered.map((match) => match.ref)).toEqual([verifiedRef])
    expect(recovered.map((match) => match.ref.attempt)).not.toContain(misleadingRef.attempt)
    expect(recovered.map((match) => match.ref.attempt)).not.toContain(failedRef.attempt)
    const similar = await toolOf('find_similar_runs').execute({ failureTool: 'bash' }, call)
    const similarMatches = matchesOf(similar.details)
    const verifiedMatch = similarMatches.find((m) => m.ref.attempt === verifiedRef.attempt)
    expect(verifiedMatch?.recovery).toBe('verified')
    expect(similarMatches.map((m) => m.ref.attempt)).not.toContain(otherVerifiedRef.attempt)
    const unedited = similarMatches.filter(
      (m) => m.ref.attempt === failedRef.attempt || m.ref.attempt === misleadingRef.attempt
    )
    expect(unedited).toHaveLength(1)
    expect([failedRef.attempt, misleadingRef.attempt]).toContain(unedited[0]?.ref.attempt)
    expect(unedited[0]?.recovery).toBe('no-intervention')
    const uneditedScore = unedited[0]?.score
    if (verifiedMatch?.score === undefined || uneditedScore === undefined) {
      throw new Error('similar scores missing for outrank assertion')
    }
    expect(verifiedMatch.score).toBeGreaterThan(uneditedScore)
    const compared = await compareExact(toolOf, call, failedRef, verifiedRef)
    expect(compared.isError).toBeFalsy()
    expect(compared.text).toContain('Compared by bounded alignment')
    expect(compared.text).toContain('First divergence at left')
    const details = compared.details
    if (
      !isRecord(details) ||
      typeof details.commonSteps !== 'number' ||
      !isRecord(details.firstDivergence)
    ) {
      throw new Error('compare details missing divergence fields')
    }
    expect(compared.text).toContain(
      `Compared by bounded alignment: ${details.commonSteps} common steps.`
    )
    expect(compared.text).toContain(
      `First divergence at left ${String(details.firstDivergence.leftIndex ?? 'end')} (${String(details.firstDivergence.leftKey ?? 'nothing')})`
    )
    const comparedAgain = await compareExact(toolOf, call, failedRef, verifiedRef)
    expect(comparedAgain.text).toBe(compared.text)
    expect(comparedAgain.details).toEqual(compared.details)
    const projected = comparisons().at(-1)
    if (!isCompareProjection(projected)) {
      throw new Error('projected comparison missing')
    }
    expect(projected.kind).toBe('compare')
    if (projected.kind !== 'compare') {
      throw new Error('projected comparison kind missing')
    }
    expect(projected.left).toEqual(failedRef)
    expect(projected.right).toEqual(verifiedRef)
    expect(projected.objective).toBe(0)
    expect(projected.generation).toBe('0:7')
    const misleadingCompared = await compareExact(toolOf, call, failedRef, misleadingRef)
    expect(misleadingCompared.isError).toBeFalsy()
    const misleadingProjected = comparisons().at(-1)
    if (!isCompareProjection(misleadingProjected)) {
      throw new Error('projected misleading comparison missing')
    }
    if (misleadingProjected.kind !== 'compare') {
      throw new Error('projected misleading comparison kind missing')
    }
    expect(misleadingProjected.left).toEqual(failedRef)
    expect(misleadingProjected.right).toEqual(misleadingRef)
    const reverseCompared = await compareExact(toolOf, call, misleadingRef, failedRef)
    expect(reverseCompared.isError).toBeFalsy()
    const reverseProjected = comparisons().at(-1)
    if (!isCompareProjection(reverseProjected)) {
      throw new Error('projected reverse comparison missing')
    }
    if (reverseProjected.kind !== 'compare') {
      throw new Error('projected reverse comparison kind missing')
    }
    expect(reverseProjected.left).toEqual(misleadingRef)
    expect(reverseProjected.right).toEqual(failedRef)
  })

  it('invalidates the projection the moment collection stops, with no further tool call', async () => {
    const { publisher, toolOf, comparisons, call } = managedTools()
    service.onGrantChange((change) => publisher.invalidateFor(change.project))
    await compareExact(toolOf, call, failedRef, verifiedRef)
    expect(comparisons().at(-1)).toMatchObject({ kind: 'compare' })
    await service.stopCollecting(BETA, 'pi')
    expect(comparisons().at(-1)).toMatchObject({ kind: 'compare' })
    await service.stopCollecting(ALPHA, 'pi')
    expect(comparisons().at(-1)).toBeNull()
    const after = await toolOf('find_recoveries').execute({ failureTool: 'bash' }, call)
    expect(after.text).toContain('unavailable')
  })

  it('does not revive a projection across erase or re-enable rotation', async () => {
    const { publisher, toolOf, comparisons, call } = managedTools()
    service.onGrantChange((change) => publisher.invalidateFor(change.project))
    await compareExact(toolOf, call, failedRef, verifiedRef)
    expect(comparisons().at(-1)).toMatchObject({ kind: 'compare' })
    await service.erase(ALPHA, 'pi')
    expect(comparisons().at(-1)).toBeNull()
    publisher.publish()
    expect(comparisons().at(-1)).toBeNull()
    await enableProject(ALPHA)
    const rotated = await compareExact(toolOf, call, failedRef, verifiedRef)
    expect(rotated.isError).toBeTruthy()
    expect(rotated.text).toMatch(/^Comparison is unavailable \([a-z_]+\)\.$/)
    expect(comparisons().at(-1)).toBeNull()
  })

  it('invalidates bound projections on service shutdown', async () => {
    const { publisher, toolOf, comparisons, call } = managedTools()
    service.onGrantChange((change) => publisher.invalidateFor(change.project))
    await compareExact(toolOf, call, failedRef, verifiedRef)
    expect(comparisons().at(-1)).toMatchObject({ kind: 'compare' })
    service.stop()
    expect(comparisons().at(-1)).toBeNull()
  })

  it('refuses an in-flight answer that arrives after collection stops', async () => {
    const { publisher, toolOf, comparisons, call } = managedTools()
    service.onGrantChange((change) => publisher.invalidateFor(change.project))
    await compareExact(toolOf, call, failedRef, verifiedRef)
    const served = comparisons().at(-1)
    if (!isCompareProjection(served)) {
      throw new Error('served comparison missing')
    }
    const inFlight = publisher.beginQuery()
    await service.stopCollecting(ALPHA, 'pi')
    expect(comparisons().at(-1)).toBeNull()
    const countAfterStop = comparisons().length
    publisher.project(served, inFlight, 'scope-any')
    expect(comparisons()).toHaveLength(countAfterStop)
    expect(comparisons().at(-1)).toBeNull()
  })
})
