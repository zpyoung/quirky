import type { Context } from '@quirky/plugin-sdk'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkstreamCoordination } from '../domain/workstream-coordination'
import { WorkstreamDecisions } from '../domain/workstream-decisions'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { WorkstreamsScopeProvider } from '../providers/scope-provider'
import { WorkstreamsDb } from '../store/workstreams-db'

const PROJECT = 'project:service'
const MINUTE = 60_000

let now: number
let db: WorkstreamsDb
beforeEach(() => {
  now = Date.parse('2026-12-01T18:00:00Z')
  db = new WorkstreamsDb(':memory:')
})
afterEach(() => db.close())

/** Follows the host registry: an expired lease is gone, and only a held one lets a worker start. */
function fakeHost() {
  let expiresAt = 0
  const snapshot = (input: { projectKey: string; leaseId: string }) => ({
    leaseId: input.leaseId,
    projectKey: input.projectKey,
    active: true,
    allowedWorkspaceIds: ['worktree:wt-1'],
    maxConcurrentWorkers: 1,
    activeWorkers: 0,
    allowExpansion: false,
    expiresAt
  })
  const executionLeases: Context['executionLeases'] = {
    acquire: async (input) => {
      expiresAt = now + input.ttlMs
      return { status: 'acquired', lease: snapshot(input) }
    },
    update: async (input) => {
      if (expiresAt <= now) {
        return { status: 'refused', code: 'not_found', reason: 'Not active.' }
      }
      expiresAt = now + input.ttlMs
      return { status: 'updated', lease: snapshot(input) }
    },
    release: async () => {
      const released = expiresAt > now
      expiresAt = 0
      return { released }
    },
    status: async (input) => ({ lease: expiresAt > now ? snapshot(input) : null })
  }
  const launch = vi.fn<Context['sessions']['launch']>(async (input) =>
    expiresAt > now
      ? {
          status: 'started',
          sessionId: input.operationId,
          surface: 'chat',
          agent: input.agent,
          model: null,
          startedAt: new Date(now).toISOString()
        }
      : { status: 'refused', code: 'lease_denied', reason: 'Execution lease is missing.' }
  )
  const stop = vi.fn<Context['sessions']['stop']>(async () => ({ status: 'stopped' }))
  return { executionLeases, launch, stop }
}

function openScope(host = fakeHost()) {
  const lifecycle = new WorkstreamLifecycle(db, {}, () => now)
  const provider = new WorkstreamsScopeProvider(
    db,
    lifecycle,
    new WorkstreamCoordination(db, {}),
    new WorkstreamDecisions(db, {}, () => now),
    {
      executionLeases: host.executionLeases,
      // SAFETY: starting stage workers uses only these two session calls.
      sessions: { launch: host.launch, stop: host.stop } as unknown as Context['sessions']
    },
    () => now
  )
  return { host, lifecycle, provider }
}

async function acquire(provider: WorkstreamsScopeProvider, input: Record<string, unknown>) {
  const acquired = await provider.acquire(PROJECT, 'quirky.pipelines', input)
  if (acquired.status !== 'acquired') {
    throw new Error(acquired.reason)
  }
  const { lease, snapshot } = acquired
  const authority = {
    leaseId: lease.leaseId,
    token: lease.token,
    scopeId: snapshot.scopeId,
    expectedEpoch: snapshot.lifecycleEpoch
  }
  return {
    scopeId: snapshot.scopeId,
    report: (operationId: string) =>
      provider.report(PROJECT, {
        ...authority,
        operationId,
        kind: 'pipeline-stopped',
        summary: 'Stopped'
      }),
    startWorker: (operationId: string) =>
      provider.startWorker(PROJECT, {
        ...authority,
        operationId,
        expectedMembershipRevision: snapshot.membershipRevision,
        memberKey: snapshot.members[0]!.memberKey,
        hostId: 'local',
        role: 'work',
        agent: 'claude',
        prompt: 'Write the tech spec',
        interactive: false
      }),
    requestDecision: (operationId: string) =>
      provider.requestDecision(PROJECT, {
        ...authority,
        operationId,
        correlationId: operationId,
        kind: 'gate-approval',
        floor: 'required-stage',
        title: 'Approve stage?',
        body: 'Ready for review.',
        options: [{ id: 'approve', label: 'Approve' }]
      }),
    renew: (consumer = 'quirky.pipelines') =>
      provider.renew(PROJECT, consumer, {
        leaseId: lease.leaseId,
        token: lease.token,
        scopeId: snapshot.scopeId
      }),
    release: () =>
      provider.release(PROJECT, {
        leaseId: lease.leaseId,
        token: lease.token,
        scopeId: snapshot.scopeId,
        operationId: 'stop-run',
        outcome: 'stopped'
      })
  }
}

const oneOff = {
  mode: 'restricted-one-off',
  operationId: 'start-run',
  workspaceId: 'worktree:wt-1',
  hostId: 'local',
  workspaceLabel: 'Digest',
  goal: 'Fix the digest',
  workerLimit: 1
}

it('keeps a run able to start agents and ask for approval more than an hour after its last use', async () => {
  const { provider } = openScope()
  const run = await acquire(provider, oneOff)

  now += 12 * 60 * MINUTE
  expect(await run.startWorker('tech-spec')).toMatchObject({ status: 'started' })
  now += 61 * MINUTE
  expect(await run.requestDecision('approve-spec')).toMatchObject({ status: 'filed' })

  await run.release()
  expect(await run.startWorker('after-stop')).toMatchObject({
    status: 'refused',
    code: 'scope_inactive'
  })
})

it('starts no agent and holds no host lease when the run is stopped while its lease is taken again', async () => {
  const { host, provider } = openScope()
  const run = await acquire(provider, oneOff)
  now += 61 * MINUTE
  const update = host.executionLeases.update
  host.executionLeases.update = async (input) => {
    await run.release()
    return update(input)
  }

  expect(await run.startWorker('tech-spec')).toMatchObject({ status: 'refused' })
  expect(host.launch).not.toHaveBeenCalled()
  expect(await host.executionLeases.release({ projectKey: PROJECT, leaseId: 'any' })).toEqual({
    released: false
  })
})

it('renews the host lease for the plugin that holds it, but not once the run is stopped meanwhile', async () => {
  const { host, provider } = openScope()
  const run = await acquire(provider, oneOff)
  now += 61 * MINUTE
  expect(await run.renew('lab.scope-consumer')).toMatchObject({ status: 'refused' })
  expect(await run.renew()).toMatchObject({
    status: 'renewed',
    lease: { expiresAt: now + 60 * MINUTE }
  })

  const update = host.executionLeases.update
  host.executionLeases.update = async (input) => {
    const updated = await update(input)
    expect(updated.status).toBe('updated')
    await run.release()
    return updated
  }
  expect(await run.renew()).toMatchObject({ status: 'refused', code: 'scope_inactive' })
})

it('starts no agent and keeps no host lease when the host lease is taken again before the stop hears back', async () => {
  const { host, provider } = openScope()
  const run = await acquire(provider, oneOff)
  const { release, update } = host.executionLeases
  const hostReleased = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<void>()
  let releasing: ReturnType<typeof run.release> | undefined
  host.executionLeases.release = async (input) => {
    host.executionLeases.release = release
    const result = await release(input)
    hostReleased.resolve()
    await reply.promise
    return result
  }
  host.executionLeases.update = async (input) => {
    releasing = run.release()
    await hostReleased.promise
    return update(input)
  }

  expect(await run.startWorker('tech-spec')).toMatchObject({ status: 'refused' })
  reply.resolve()
  expect(await releasing).toMatchObject({ status: 'released' })
  expect(host.launch).not.toHaveBeenCalled()
  expect(await host.executionLeases.release({ projectKey: PROJECT, leaseId: 'any' })).toEqual({
    released: false
  })
})

it('stops an agent whose launch finishes after its run was stopped', async () => {
  const { host, provider } = openScope()
  const run = await acquire(provider, oneOff)
  const launch = host.launch.getMockImplementation()!
  host.launch.mockImplementationOnce(async (input) => {
    const started = await launch(input)
    await run.release()
    return started
  })

  expect(await run.startWorker('tech-spec')).toMatchObject({
    status: 'refused',
    code: 'scope_inactive'
  })
  expect(host.stop).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ sessionId: 'scope-worker:tech-spec' })
  )
})

it('stops an agent that was bound while the scope was being reported on or released', async () => {
  const { host, provider } = openScope()
  const run = await acquire(provider, oneOff)
  const launch = host.launch.getMockImplementation()!
  host.launch.mockImplementationOnce(async (input) => {
    expect(run.report('during-launch')).toMatchObject({ status: 'recorded' })
    return launch(input)
  })
  expect(await run.startWorker('tech-spec')).toMatchObject({ status: 'started' })
  host.stop.mockImplementationOnce(async () => {
    const ws = db.getWorkstream(PROJECT, run.scopeId)!
    const { revision } = ws
    ws.sessions.push({ ...ws.sessions[0]!, sessionId: 'scope-worker:build' })
    ws.revision += 1
    db.updateWorkstreamCas(ws, revision)
    return { status: 'stopped' }
  })

  expect(await run.release()).toMatchObject({ status: 'released' })
  expect(host.stop).toHaveBeenLastCalledWith(
    expect.objectContaining({ sessionId: 'scope-worker:build' })
  )
  expect(db.getWorkstream(PROJECT, run.scopeId)?.sessions).toMatchObject([
    { sessionId: 'scope-worker:tech-spec', stoppedAt: expect.any(String) },
    { sessionId: 'scope-worker:build', stoppedAt: expect.any(String) }
  ])
})

it('keeps the lease of a run whose agent could not be stopped until a retry stops it', async () => {
  const { host, provider } = openScope()
  const run = await acquire(provider, oneOff)
  await run.startWorker('tech-spec')
  const takeOver = (operationId: string) =>
    provider.acquire(PROJECT, 'quirky.pipelines', {
      mode: 'attach',
      operationId,
      scopeId: run.scopeId,
      expectedEpoch: 1,
      expectedMembershipRevision: 1
    })
  for (const attempt of ['first', 'second']) {
    now += 50 * MINUTE
    host.stop.mockRejectedValueOnce(new Error('host offline'))
    expect(await run.release()).toMatchObject({ status: 'refused', code: 'peer_unreachable' })
    now += 50 * MINUTE
    expect(await takeOver(attempt)).toMatchObject({ status: 'refused', code: 'already_leased' })
  }

  now += 120 * MINUTE
  expect(await run.release()).toMatchObject({ status: 'released' })
  expect(host.stop).toHaveBeenCalledTimes(3)
  expect(await takeOver('after-stop')).toMatchObject({ status: 'refused', code: 'scope_inactive' })
})

it('drops the host lease on the retry when the first stop could not reach the host', async () => {
  const { host, provider } = openScope()
  const run = await acquire(provider, oneOff)
  const { release } = host.executionLeases
  host.executionLeases.release = async () => {
    host.executionLeases.release = release
    throw new Error('host offline')
  }
  await expect(run.release()).rejects.toThrow('host offline')
  expect(await run.release()).toMatchObject({ status: 'already_released' })
  expect(await host.executionLeases.status({ projectKey: PROJECT, leaseId: 'any' })).toEqual({
    lease: null
  })
})

it('frees an abandoned scope after an hour and never gives it back once a newer run holds it', async () => {
  const { lifecycle, provider } = openScope()
  const created = await lifecycle.create({
    operationId: 'create',
    projectKey: PROJECT,
    name: 'Digest'
  })
  if (created.status !== 'created') {
    throw new Error(created.reason)
  }
  const attach = (operationId: string) => ({
    mode: 'attach',
    operationId,
    scopeId: created.workstream.id,
    expectedEpoch: created.workstream.lifecycleEpoch,
    expectedMembershipRevision: created.workstream.membershipRevision
  })
  const abandoned = await acquire(provider, attach('first'))
  now += 61 * MINUTE
  const current = await acquire(provider, attach('second'))
  const refused = { status: 'refused', code: 'scope_inactive' }
  expect(await abandoned.requestDecision('stale')).toMatchObject(refused)

  now += 61 * MINUTE
  expect(await abandoned.requestDecision('stale-again')).toMatchObject(refused)
  expect(await current.requestDecision('approve')).toMatchObject({ status: 'filed' })
})
