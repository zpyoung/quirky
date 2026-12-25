import type { Context } from '@quirky/plugin-sdk'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkstreamCoordination } from '../domain/workstream-coordination'
import { WorkstreamDecisions } from '../domain/workstream-decisions'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import type { WorkstreamRecord } from '../domain/workstream-types'
import { WorkstreamsScopeProvider } from '../providers/scope-provider'
import { nextScopeWorkerChecks, recordEndedScopeWorkers } from '../providers/scope-worker-endings'
import { noteWorkerStopAsked } from '../providers/scope-worker-stop'
import { WorkstreamsDb } from '../store/workstreams-db'

const PROJECT = 'project:service'
const PASS_MS = 60_000

type Answer = Awaited<ReturnType<Context['sessions']['inspect']>>
type State = Answer['state'] | 'asleep' | 'unreachable' | 'silent'

let db: WorkstreamsDb
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-01T18:00:00Z') })
  db = new WorkstreamsDb(':memory:')
})
afterEach(() => {
  db.close()
  vi.useRealTimers()
})

/** A workstream scope whose lease one consumer holds, on a host that answers what the test says. */
async function openScope() {
  const states = new Map<string, State>()
  const inspected: string[] = []
  let started = 0
  const inspect: Context['sessions']['inspect'] = async ({ sessionId }) => {
    inspected.push(sessionId)
    const state = states.get(sessionId) ?? 'active'
    if (state === 'unreachable') {
      throw new Error('peer_offline')
    }
    if (state === 'silent') {
      return new Promise(() => {})
    }
    return {
      found: state !== 'missing',
      ...(state === 'asleep' ? { state: 'ended' as const, asleep: true as const } : { state }),
      workspaceId: null,
      hostId: null,
      waitingReason: null
    }
  }
  const launch: Context['sessions']['launch'] = async ({ agent }) => {
    started += 1
    return {
      status: 'started',
      sessionId: `worker-${String(started).padStart(2, '0')}`,
      surface: 'chat',
      agent,
      model: null,
      startedAt: new Date().toISOString()
    }
  }
  const lifecycle = new WorkstreamLifecycle(db, {})
  const provider = new WorkstreamsScopeProvider(
    db,
    lifecycle,
    new WorkstreamCoordination(db, {}),
    new WorkstreamDecisions(db, {}),
    // SAFETY: a scope starts, stops and checks its workers with only these session calls.
    {
      sessions: {
        launch,
        stop: async () => ({ status: 'stopped' })
      } as unknown as Context['sessions']
    }
  )
  const created = await lifecycle.create({
    operationId: 'create',
    projectKey: PROJECT,
    name: 'Checkout',
    launchOrchestrator: false,
    liaisonEnabled: false,
    workerCap: 32,
    attachedWorkspaces: [
      { workspaceId: 'worktree:checkout', hostId: 'local', label: 'Checkout', isFolder: false }
    ]
  })
  if (created.status !== 'created') {
    throw new Error('No workstream')
  }
  const { workstream } = created
  const memberKey = workstream.members.find(({ kind }) => kind === 'attached')!.memberKey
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
  let last: string | null = null
  return {
    memberKey,
    inspected,
    states,
    async start(operationId: string): Promise<string> {
      const worker = await provider.startWorker(PROJECT, {
        ...authority,
        operationId,
        expectedEpoch: lease.lifecycleEpoch,
        expectedMembershipRevision: lease.membershipRevision,
        memberKey,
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
    release: () =>
      provider.release(PROJECT, { ...authority, operationId: 'release', outcome: 'finished' }),
    change(edit: (ws: WorkstreamRecord) => void): void {
      const ws = db.getWorkstream(PROJECT, workstream.id)!
      edit(ws)
      db.updateWorkstreamCas(ws, ws.revision)
    },
    async pass(afterMs = PASS_MS, whileAsked?: () => unknown): Promise<void> {
      vi.setSystemTime(Date.now() + afterMs)
      const checks = nextScopeWorkerChecks(db, [PROJECT], last)
      last = checks.lastSessionId
      const asked: Context['sessions']['inspect'] = async (input) => {
        const answer = await inspect(input)
        await whileAsked?.()
        return answer
      }
      await recordEndedScopeWorkers(db, { inspect: asked }, checks.workers, Date.now() + 5_000)
    },
    endings: () => provider.changes(PROJECT, { scopeId: workstream.id, limit: 100 }).events
  }
}

it('tells the consumer once, in exactly the published v1 form', async () => {
  const scope = await openScope()
  const sessionId = await scope.start('build')
  scope.states.set(sessionId, 'ended')
  for (let pass = 0; pass < 5; pass += 1) {
    await scope.pass()
  }
  expect(scope.endings()).toEqual([
    {
      eventId: expect.stringMatching(/^ev_worker-ended_[0-9a-f]{32}$/),
      cursor: '1',
      scopeId: expect.any(String),
      lifecycleEpoch: 1,
      membershipRevision: expect.any(Number),
      at: '2026-12-01T18:02:00.000Z',
      kind: 'scope.worker.ended',
      sessionId,
      memberKey: scope.memberKey,
      outcome: 'crashed',
      summary: expect.any(String)
    }
  ])
  expect(scope.inspected).toHaveLength(2)
})

it.each<{ answers: State[]; gapMs?: number }>([
  { answers: ['ended', 'idle', 'ended'] },
  { answers: ['ended', 'unreachable', 'ended'] },
  { answers: ['ended', 'asleep', 'ended'] },
  { answers: ['asleep', 'asleep', 'asleep'] },
  { answers: ['ended', 'missing', 'ended'] },
  { answers: ['missing', 'missing', 'missing'] },
  { answers: ['unreachable', 'unreachable', 'unreachable'] },
  { answers: ['ended', 'ended', 'ended'], gapMs: 1_000 }
])('does not take $answers for proof that a worker is gone', async ({ answers, gapMs }) => {
  const scope = await openScope()
  const sessionId = await scope.start('build')
  for (const answer of answers) {
    scope.states.set(sessionId, answer)
    await scope.pass(gapMs)
  }
  expect(scope.endings()).toEqual([])
})

it.each<{ what: string; end: (scope: Awaited<ReturnType<typeof openScope>>) => unknown }>([
  { what: 'its lease was released', end: (scope) => scope.release() },
  {
    what: 'it was stopped',
    end: (scope) => scope.change((ws) => (ws.sessions[0]!.stoppedAt = new Date().toISOString()))
  },
  {
    what: 'a stop was asked but not confirmed',
    end: () => noteWorkerStopAsked(db, PROJECT, 'worker-01', Date.now())
  },
  { what: 'its scope is closing', end: (scope) => scope.change((ws) => (ws.status = 'closing')) }
])('reports nothing when $what while the host was asked', async ({ end }) => {
  const scope = await openScope()
  scope.states.set(await scope.start('build'), 'ended')
  await scope.pass()
  await scope.pass(PASS_MS, () => end(scope))
  await scope.pass()
  expect(scope.endings()).toEqual([])
  expect(scope.inspected).toHaveLength(2)
})

it('checks only workers that a consumer started on this host', async () => {
  const scope = await openScope()
  const remote = await scope.start('build')
  scope.change((ws) => {
    ws.sessions[0]!.hostId = 'ssh:builder'
    ws.sessions.push({ ...ws.sessions[0]!, sessionId: 'registered-by-hand', hostId: 'local' })
  })
  scope.states.set(remote, 'ended')
  scope.states.set('registered-by-hand', 'ended')
  await scope.pass()
  await scope.pass()
  expect(scope.inspected).toEqual([])
})

it('asks about a fixed number of workers per pass, reaches all of them, and forgets the ended', async () => {
  const scope = await openScope()
  const workers: string[] = []
  for (let index = 0; index < 30; index += 1) {
    workers.push(await scope.start(`worker-${index}`))
  }
  await scope.pass()
  expect(scope.inspected).toHaveLength(16)
  await scope.pass()
  expect(new Set(scope.inspected)).toEqual(new Set(workers))

  workers.slice(1).forEach((sessionId) => scope.states.set(sessionId, 'ended'))
  for (let pass = 0; pass < 6; pass += 1) {
    await scope.pass()
  }
  expect(scope.endings()).toHaveLength(29)
  scope.inspected.length = 0
  await scope.pass()
  expect(scope.inspected).toEqual([workers[0]])
})

it('starts over for workers the host never answers about, and still hears about the others', async () => {
  const scope = await openScope()
  const workers: string[] = []
  for (let index = 0; index < 5; index += 1) {
    workers.push(await scope.start(`worker-${index}`))
  }
  const [last, ...silent] = workers.toReversed()
  const answerAll = (state: State) => silent.forEach((id) => scope.states.set(id, state))
  scope.states.set(last!, 'ended')
  answerAll('ended')
  await scope.pass()
  answerAll('silent')
  const pass = scope.pass()
  await vi.advanceTimersByTimeAsync(5_000)
  await pass
  expect(scope.endings()).toMatchObject([{ sessionId: last }])
  answerAll('ended')
  await scope.pass()
  expect(scope.endings()).toHaveLength(1)
})
