import type { Context } from '@quirky/plugin-sdk'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { WorkstreamCoordination } from '../domain/workstream-coordination'
import { WorkstreamDecisions } from '../domain/workstream-decisions'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import type { WorkstreamRecord } from '../domain/workstream-types'
import { WorkstreamsScopeProvider } from '../providers/scope-provider'
import { ScopeWorkerObservationProvider } from '../providers/scope-worker-observation'
import { WorkstreamsDb } from '../store/workstreams-db'

const PROJECT = 'project:service'

type InspectAnswer = Awaited<ReturnType<Context['sessions']['inspect']>>

let db: WorkstreamsDb
beforeEach(() => {
  db = new WorkstreamsDb(':memory:')
})
afterEach(() => {
  db.close()
})

/** A leased scope with one attached member, whose host sessions answer as the test sets them. */
async function openScope() {
  const inspected: string[] = []
  const stopped: string[] = []
  const cancelled: string[] = []
  const states = new Map<string, Partial<InspectAnswer>>()
  const activity = new Map<string, Record<string, unknown>>()
  const sent: { sessionId: string; prompt: string }[] = []
  let started = 0
  let withCancelTurn = false
  let cancelRefused = false
  const sessions = {
    launch: async ({ agent }: { agent: string }) => {
      started += 1
      return {
        status: 'started' as const,
        sessionId: `worker-${String(started).padStart(2, '0')}`,
        surface: 'chat' as const,
        agent,
        model: null,
        startedAt: new Date().toISOString()
      }
    },
    stop: async ({ sessionId }: { sessionId: string }) => {
      stopped.push(sessionId)
      return { status: 'stopped' as const }
    },
    send: async ({ sessionId, prompt }: { sessionId: string; prompt: string }) => {
      sent.push({ sessionId, prompt })
      return { status: 'sent' as const }
    },
    inspect: async ({ sessionId }: { sessionId: string }): Promise<InspectAnswer> => {
      inspected.push(sessionId)
      const answer = states.get(sessionId)
      const result = {
        found: answer?.found ?? true,
        state: answer?.state ?? 'active',
        workspaceId: answer?.workspaceId ?? null,
        hostId: answer?.hostId ?? 'local',
        waitingReason: answer?.waitingReason ?? null,
        ...(answer?.asleep ? { asleep: true as const } : {}),
        ...activity.get(sessionId)
      }
      // SAFETY: activity extras stand in for turnControl inspect fields the SDK type
      // does not name yet; the provider under test reads them by name.
      return result as InspectAnswer
    }
  }
  const lifecycle = new WorkstreamLifecycle(db, {})
  const provider = new WorkstreamsScopeProvider(
    db,
    lifecycle,
    new WorkstreamCoordination(db, {}),
    new WorkstreamDecisions(db, {}),
    // SAFETY: the scope starts and observes workers with only these session calls.
    { sessions: sessions as unknown as Context['sessions'] }
  )
  const created = await lifecycle.create({
    operationId: 'create',
    projectKey: PROJECT,
    name: 'Checkout',
    launchOrchestrator: false,
    liaisonEnabled: false,
    workerCap: 32,
    attachedWorkspaces: [
      { workspaceId: 'worktree:checkout', hostId: 'local', label: 'Checkout', isFolder: false },
      { workspaceId: 'worktree:docs', hostId: 'local', label: 'Docs', isFolder: false }
    ]
  })
  if (created.status !== 'created') {
    throw new Error('No workstream')
  }
  const { workstream } = created
  const members = workstream.members.filter(({ kind }) => kind === 'attached')
  const memberKey = members[0]!.memberKey
  const otherMemberKey = members[1]!.memberKey
  const acquired = await provider.acquire(PROJECT, 'lab.consumer', {
    mode: 'attach',
    operationId: 'acquire',
    scopeId: workstream.id,
    expectedEpoch: workstream.lifecycleEpoch,
    expectedMembershipRevision: workstream.membershipRevision
  })
  if (acquired.status !== 'acquired') {
    throw new Error(acquired.reason)
  }
  const { lease } = acquired
  const authority = { leaseId: lease.leaseId, token: lease.token, scopeId: workstream.id }
  const observation = new ScopeWorkerObservationProvider(db, {
    // SAFETY: observation uses the same fake host sessions as the scope above, plus a
    // turn-cancel the test switches on to stand in for a newer host.
    sessions: {
      ...sessions,
      get cancelTurn() {
        if (!withCancelTurn) {
          return undefined
        }
        return async ({ sessionId }: { sessionId: string }) => {
          if (cancelRefused) {
            return {
              status: 'refused' as const,
              code: 'turn_mismatch',
              reason: 'Another turn is current.'
            }
          }
          cancelled.push(sessionId)
          return { status: 'cancelled' as const, turnId: null }
        }
      }
    } as unknown as Context['sessions']
  })
  let interruptSeq = 0
  return {
    memberKey,
    otherMemberKey,
    inspected,
    stopped,
    cancelled,
    states,
    lease,
    authority,
    setCancelTurn(value: boolean) {
      withCancelTurn = value
    },
    setCancelRefused(value: boolean) {
      cancelRefused = value
    },
    setActivity(sessionId: string, fields: Record<string, unknown>) {
      activity.set(sessionId, fields)
    },
    sent,
    async start(operationId: string, forMember = memberKey): Promise<string> {
      const worker = await provider.startWorker(PROJECT, {
        ...authority,
        operationId,
        expectedEpoch: lease.lifecycleEpoch,
        expectedMembershipRevision: lease.membershipRevision,
        memberKey: forMember,
        hostId: 'local',
        role: 'work',
        agent: 'claude',
        prompt: 'Fix it'
      })
      if (worker.status !== 'started') {
        throw new Error(worker.reason)
      }
      return worker.sessionId
    },
    change(edit: (ws: WorkstreamRecord) => unknown): void {
      const ws = db.getWorkstream(PROJECT, workstream.id)!
      edit(ws)
      db.updateWorkstreamCas(ws, ws.revision)
    },
    observe(sessionId: string, overrides: Record<string, unknown> = {}) {
      return observation.observe(PROJECT, {
        ...authority,
        expectedEpoch: lease.lifecycleEpoch,
        memberKey,
        sessionId,
        ...overrides
      })
    },
    interrupt(
      sessionId: string,
      mode: 'cancel-turn' | 'stop-session',
      overrides: Record<string, unknown> = {}
    ) {
      interruptSeq += 1
      return observation.interrupt(PROJECT, {
        ...authority,
        operationId: overrides.operationId ?? `interrupt-${interruptSeq}`,
        expectedEpoch: lease.lifecycleEpoch,
        memberKey,
        sessionId,
        mode,
        ...overrides
      })
    },
    answer(sessionId: string, prompt: string, overrides: Record<string, unknown> = {}) {
      return observation.answer(PROJECT, {
        ...authority,
        operationId: overrides.operationId ?? `answer-${sessionId}`,
        expectedEpoch: lease.lifecycleEpoch,
        memberKey,
        sessionId,
        prompt,
        ...overrides
      })
    },
    events: () => provider.changes(PROJECT, { scopeId: workstream.id, limit: 100 }).events
  }
}

it('observes a working, waiting and ended worker without ending it itself', async () => {
  const scope = await openScope()
  const sessionId = await scope.start('build')
  await expect(scope.observe(sessionId)).resolves.toMatchObject({
    status: 'observed',
    state: 'working',
    alive: true,
    sessionId,
    memberKey: scope.memberKey
  })
  scope.states.set(sessionId, { state: 'waiting', waitingReason: 'Which file?' })
  await expect(scope.observe(sessionId)).resolves.toMatchObject({
    status: 'observed',
    state: 'attention',
    pendingPrompt: { question: 'Which file?', options: [] }
  })
  scope.states.set(sessionId, { state: 'ended' })
  await expect(scope.observe(sessionId)).resolves.toMatchObject({
    status: 'observed',
    state: 'ended',
    alive: false
  })
  // observation alone never publishes the ended proof; the endings checker owns that.
  expect(scope.events()).toEqual([])
})

it('reads a sleeping terminal as idle and alive, not as ended', async () => {
  const scope = await openScope()
  const sessionId = await scope.start('build')
  scope.states.set(sessionId, { state: 'ended', asleep: true })
  await expect(scope.observe(sessionId)).resolves.toMatchObject({
    status: 'observed',
    state: 'idle',
    alive: true,
    asleep: true
  })
})

it.each<{
  what: string
  overrides?: Record<string, unknown>
  code: string
  otherMember?: boolean
  sessionId?: string
}>([
  { what: 'a wrong lease token', overrides: { token: 'wrong-token' }, code: 'scope_denied' },
  { what: 'a stale epoch', overrides: { expectedEpoch: 99 }, code: 'epoch_mismatch' },
  { what: 'another member', overrides: {}, code: 'scope_denied', otherMember: true },
  { what: 'an unrecorded session', sessionId: 'worker-99', code: 'not_found' }
])(
  'refuses observation with $what and never asks the host',
  async ({ overrides = {}, code, otherMember, sessionId }) => {
    const scope = await openScope()
    const started = await scope.start('build')
    const answer = otherMember
      ? await scope.observe(started, { memberKey: scope.otherMemberKey })
      : await scope.observe(sessionId ?? started, overrides)
    expect(answer).toMatchObject({ status: 'refused', code })
    expect(scope.inspected).toEqual([])
  }
)

it('answers unavailable, never ended, for a worker this host cannot see', async () => {
  const scope = await openScope()
  const remote = await scope.start('remote')
  scope.change((ws) => {
    ws.sessions.find((s) => s.sessionId === remote)!.hostId = 'ssh:builder'
  })
  await expect(scope.observe(remote)).resolves.toMatchObject({ status: 'unavailable' })
  const local = await scope.start('local')
  scope.states.set(local, { found: false, state: 'missing' })
  await expect(scope.observe(local)).resolves.toMatchObject({ status: 'unavailable' })
  expect(scope.inspected).toEqual([local])
})

it('stops a session once per operation and never asks twice for a stopped worker', async () => {
  const scope = await openScope()
  const sessionId = await scope.start('build')
  await expect(
    scope.interrupt(sessionId, 'stop-session', { operationId: 'stop-1' })
  ).resolves.toEqual({
    status: 'interrupted',
    operationId: 'stop-1',
    sessionId,
    effect: 'session-stopped'
  })
  await expect(
    scope.interrupt(sessionId, 'stop-session', { operationId: 'stop-1' })
  ).resolves.toMatchObject({ status: 'interrupted', operationId: 'stop-1' })
  await expect(scope.interrupt(sessionId, 'stop-session')).resolves.toMatchObject({
    status: 'already-ended',
    sessionId
  })
  expect(scope.stopped).toEqual([sessionId])
})

it('refuses a turn cancel the host cannot do, without stopping the session', async () => {
  const scope = await openScope()
  const sessionId = await scope.start('build')
  await expect(scope.interrupt(sessionId, 'cancel-turn')).resolves.toMatchObject({
    status: 'refused',
    code: 'unsupported'
  })
  expect(scope.stopped).toEqual([])
  expect(scope.cancelled).toEqual([])
})

it('cancels a turn when the host sessions port offers it', async () => {
  const scope = await openScope()
  scope.setCancelTurn(true)
  const sessionId = await scope.start('build')
  await expect(scope.interrupt(sessionId, 'cancel-turn')).resolves.toMatchObject({
    status: 'interrupted',
    effect: 'turn-cancelled'
  })
  expect(scope.cancelled).toEqual([sessionId])
  expect(scope.stopped).toEqual([])
})

it('refuses an operation id reused with different input, before any host ask', async () => {
  const scope = await openScope()
  const sessionId = await scope.start('build')
  await scope.interrupt(sessionId, 'stop-session', { operationId: 'stop-1' })
  const again = await scope.interrupt(sessionId, 'cancel-turn', { operationId: 'stop-1' })
  expect(again).toMatchObject({ status: 'refused', code: 'scope_denied' })
  expect(scope.stopped).toEqual([sessionId])
  expect(scope.cancelled).toEqual([])
})

it("refuses to interrupt another member's worker and does not ask the host", async () => {
  const scope = await openScope()
  const sessionId = await scope.start('build')
  const answer = await scope.interrupt(sessionId, 'stop-session', {
    memberKey: scope.otherMemberKey
  })
  expect(answer).toMatchObject({ status: 'refused', code: 'scope_denied' })
  expect(scope.stopped).toEqual([])
})

it('leaves the operation retryable when the host does not confirm a stop', async () => {
  const scope = await openScope()
  const sessionId = await scope.start('build')
  const failing = new ScopeWorkerObservationProvider(db, {
    // SAFETY: only inspect and stop are exercised here; the rest of the sessions port
    // is never called by the observation provider.
    sessions: {
      inspect: async () => ({
        found: true,
        state: 'active',
        workspaceId: null,
        hostId: 'local',
        waitingReason: null
      }),
      stop: async () => {
        throw new Error('host silent')
      }
    } as unknown as Context['sessions']
  })
  const first = await failing.interrupt(PROJECT, {
    ...scope.authority,
    operationId: 'stop-retry',
    expectedEpoch: scope.lease.lifecycleEpoch,
    memberKey: scope.memberKey,
    sessionId,
    mode: 'stop-session'
  })
  expect(first).toMatchObject({ status: 'refused', code: 'unconfirmed' })
  const second = await scope.interrupt(sessionId, 'stop-session', { operationId: 'stop-retry' })
  expect(second).toMatchObject({ status: 'interrupted', operationId: 'stop-retry' })
  expect(scope.stopped).toEqual([sessionId])
})
it('maps a refused turn cancel to unconfirmed and leaves the session running', async () => {
  const scope = await openScope()
  scope.setCancelTurn(true)
  scope.setCancelRefused(true)
  const sessionId = await scope.start('build')
  await expect(scope.interrupt(sessionId, 'cancel-turn')).resolves.toMatchObject({
    status: 'refused',
    code: 'unconfirmed'
  })
  expect(scope.stopped).toEqual([])
  expect(scope.cancelled).toEqual([])
})

it('refuses observation and interrupt for a worker started under another lease', async () => {
  const scope = await openScope()
  const sessionId = await scope.start('build')
  scope.change((ws) => {
    ws.sessions.find((s) => s.sessionId === sessionId)!.leaseId = 'another-lease'
  })
  await expect(scope.observe(sessionId)).resolves.toMatchObject({
    status: 'refused',
    code: 'scope_denied'
  })
  await expect(scope.interrupt(sessionId, 'stop-session')).resolves.toMatchObject({
    status: 'refused',
    code: 'scope_denied'
  })
  expect(scope.stopped).toEqual([])
  scope.change((ws) => {
    ws.sessions.find((s) => s.sessionId === sessionId)!.leaseId = scope.lease.leaseId
  })
  await expect(scope.observe(sessionId)).resolves.toMatchObject({
    status: 'observed',
    state: 'working'
  })
})

it('passes turnControl inspect activity through to the observed result', async () => {
  const scope = await openScope()
  const sessionId = await scope.start('build')
  scope.setActivity(sessionId, {
    lastActivityAt: '2023-11-14T22:13:20.000Z',
    hasCompletedTurn: true,
    turnId: 'turn-9',
    toolCalls: [{ name: 'Bash', state: 'completed' }]
  })
  await expect(scope.observe(sessionId)).resolves.toMatchObject({
    status: 'observed',
    lastActivityAt: 1_700_000_000_000,
    hasCompletedTurn: true,
    turnId: 'turn-9',
    toolCalls: [{ callId: 'turn-9:0', tool: 'Bash', state: 'completed', exitCode: null }]
  })
})

it("sends an answer once per operation and refuses another member's worker", async () => {
  const scope = await openScope()
  const sessionId = await scope.start('build')
  await expect(scope.answer(sessionId, 'alpha.ts', { operationId: 'answer-1' })).resolves.toEqual({
    status: 'sent',
    operationId: 'answer-1',
    sessionId
  })
  await expect(
    scope.answer(sessionId, 'alpha.ts', { operationId: 'answer-1' })
  ).resolves.toMatchObject({
    status: 'already-sent',
    operationId: 'answer-1'
  })
  expect(scope.sent).toEqual([{ sessionId, prompt: 'alpha.ts' }])
  const refused = await scope.answer(sessionId, 'beta.ts', { memberKey: scope.otherMemberKey })
  expect(refused).toMatchObject({ status: 'refused', code: 'scope_denied' })
  expect(scope.sent).toHaveLength(1)
})
