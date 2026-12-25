import type { Context } from '@quirky/plugin-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CoordinatorLaunch } from '../contracts/resource-start-v1'
import { WorkstreamCoordination } from '../domain/workstream-coordination'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import {
  ResourceStartProvider,
  type PendingResourceStarts
} from '../providers/resource-start-provider'
import { WorkstreamsWorkStartProvider } from '../providers/work-start-provider'
import { WorkstreamsDb } from '../store/workstreams-db'

type Launched = Awaited<ReturnType<Context['sessions']['launch']>>

const projectKey = 'folder:notes'
const digest = '1'.repeat(64)
const operationId = `start:${digest}`
const request = {
  operationId,
  title: 'Compare the two exports',
  prompt: 'Compare the two exports and report what differs.',
  coordinator: { agent: 'claude', permissionMode: 'ask' },
  workerLimit: 2,
  source: {
    namespace: 'quirky.project-resources',
    startId: 'start-1',
    digest,
    resources: ['res_1', 'res_2']
  },
  approval: { subject: 'owner', digest, expiresAt: 200 }
}
const agentStarted = {
  status: 'started',
  sessionId: 'session-1',
  surface: 'terminal',
  agent: 'claude',
  model: null,
  startedAt: '2026-12-25T00:00:00.000Z'
} satisfies Launched

const open: WorkstreamsDb[] = []
afterEach(() => {
  for (const db of open.splice(0)) {
    db.close()
  }
})

/** One Workstreams store. Each `worker()` is a process of its own, with nothing pending. */
function workstreams(launchAgent: () => Promise<Launched> = async () => agentStarted) {
  const db = new WorkstreamsDb(':memory:')
  open.push(db)
  const clock = { now: 100 }
  const launch = vi.fn<Context['sessions']['launch']>(launchAgent)
  const createFolder = vi.fn<Context['workspaces']['createFolder']>(async ({ name }) => ({
    status: 'created',
    workspaceId: `quirky.workstreams:folder:${name}`,
    hostId: 'local',
    path: `/home/${name}`,
    createdFiles: []
  }))
  const worker = () => {
    const lifecycle = new WorkstreamLifecycle(
      db,
      {
        // SAFETY: creating without repos only calls createFolder.
        workspaces: { createFolder } as unknown as Context['workspaces'],
        // SAFETY: creating only calls launch.
        sessions: { launch } as unknown as Context['sessions']
      },
      () => clock.now
    )
    const pending: PendingResourceStarts = new Map()
    const starts = new ResourceStartProvider(db, lifecycle, pending, () => clock.now)
    return {
      lifecycle,
      pending,
      create: (patch: object = {}) => starts.create(projectKey, { ...request, ...patch }),
      read: (id = operationId) => starts.operationsGet(projectKey, { operationId: id })
    }
  }
  return { db, clock, launch, createFolder, worker }
}

const onlyWorkstream = (db: WorkstreamsDb) => {
  const [ws, ...others] = db.listWorkstreams(projectKey)
  expect(others).toEqual([])
  return ws!
}

describe('Workstreams started from saved resources', () => {
  it('creates one without a tracker and starts its coordinator as reviewed', async () => {
    const host = workstreams()
    const worker = host.worker()
    await worker.create()
    await worker.lifecycle.whenIdle()
    expect(onlyWorkstream(host.db)).toMatchObject({
      name: request.title,
      goal: request.prompt,
      tracker: null,
      workerCap: 2
    })
    expect(host.launch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        agent: 'claude',
        prompt: request.prompt,
        reviewed: { surface: 'terminal', permissionMode: 'ask' }
      })
    )
  })

  it.each<[string, () => Promise<Launched>, CoordinatorLaunch]>([
    [
      'started',
      async () => agentStarted,
      { state: 'confirmed', sessionId: 'session-1', promptDelivered: true }
    ],
    [
      'started without its instructions',
      async () => ({ ...agentStarted, promptDelivered: false }),
      { state: 'confirmed', sessionId: 'session-1', promptDelivered: false }
    ],
    [
      'refused',
      async () => ({ status: 'refused', code: 'agent_unavailable', reason: 'claude is off.' }),
      { state: 'refused', reason: 'agent_unavailable' }
    ],
    [
      'started, but the answer was lost',
      async () => {
        throw new Error('Launch outcome unknown: reply lost')
      },
      { state: 'unknown' }
    ]
  ])('reports a coordinator that %s, and never starts a second', async (_name, answer, launch) => {
    const answered = Promise.withResolvers<void>()
    const host = workstreams(() => answered.promise.then(answer))
    const worker = host.worker()
    const created = await worker.create()
    expect(created).toEqual({
      state: 'committed',
      workstreamId: onlyWorkstream(host.db).id,
      name: request.title,
      launch: { state: 'pending' }
    })
    expect(worker.read()).toEqual(created)

    answered.resolve()
    await worker.lifecycle.whenIdle()
    const settled = { ...created, launch }
    expect(worker.read()).toEqual(settled)
    expect(await worker.create()).toEqual(settled)
    expect(await host.worker().create()).toEqual(settled)
    expect(host.launch).toHaveBeenCalledTimes(1)
    expect(host.createFolder).toHaveBeenCalledTimes(1)
  })

  it('keeps the launch answer when the Workstream changed before it arrived', async () => {
    const answered = Promise.withResolvers<Launched>()
    const host = workstreams(() => answered.promise)
    const worker = host.worker()
    await worker.create()
    const ws = onlyWorkstream(host.db)
    const changed = { ...ws, lifecycleEpoch: ws.lifecycleEpoch + 1, revision: ws.revision + 1 }
    expect(host.db.updateWorkstreamCas(changed, ws.revision)).toBe(true)
    answered.resolve(agentStarted)
    await worker.lifecycle.whenIdle()

    expect(onlyWorkstream(host.db).orchestratorSessionId).toBeNull()
    expect(worker.read()).toMatchObject({
      state: 'committed',
      launch: { state: 'confirmed', sessionId: 'session-1' }
    })
  })

  it('claims nothing about a coordinator whose worker was replaced while it started', async () => {
    const answered = Promise.withResolvers<Launched>()
    const host = workstreams(() => answered.promise)
    const worker = host.worker()
    await worker.create()
    worker.lifecycle.dispose()
    expect(onlyWorkstream(host.db).status).toBe('stopped')
    expect(host.worker().read()).toMatchObject({
      state: 'committed',
      launch: { state: 'unknown' }
    })
    answered.resolve(agentStarted)
    await worker.lifecycle.whenIdle()
  })

  it('joins parallel calls into one Workstream, and refuses one with other contents', async () => {
    const host = workstreams()
    const folder = Promise.withResolvers<void>()
    const createFolder = host.createFolder.getMockImplementation()!
    host.createFolder.mockImplementation((input) => folder.promise.then(() => createFolder(input)))
    const worker = host.worker()
    const first = worker.create()
    const second = worker.create()
    await expect(worker.create({ title: 'Something else' })).rejects.toThrow('operation_reused')
    expect(worker.read()).toEqual({ state: 'pending' })

    folder.resolve()
    expect(await second).toEqual(await first)
    await worker.lifecycle.whenIdle()
    expect(onlyWorkstream(host.db).name).toBe(request.title)
    expect(host.createFolder).toHaveBeenCalledTimes(1)
    expect(host.launch).toHaveBeenCalledTimes(1)
    expect(worker.pending.size).toBe(0)
  })

  it('refuses a replay with other contents and keeps what the first one did', async () => {
    const host = workstreams()
    const worker = host.worker()
    await worker.create()
    await worker.lifecycle.whenIdle()
    const before = worker.read()
    await expect(
      worker.create({ coordinator: { agent: 'claude', permissionMode: 'full-access' } })
    ).rejects.toThrow('operation_reused')
    expect(worker.read()).toEqual(before)
    expect(host.launch).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['source', { source: { ...request.source, digest: '2'.repeat(64) } }],
    ['approval', { approval: { ...request.approval, digest: '2'.repeat(64) } }],
    ['operation', { operationId: `start:${'2'.repeat(64)}` }]
  ])('does nothing when the %s names another draft', async (_name, patch) => {
    const host = workstreams()
    const worker = host.worker()
    await expect(worker.create(patch)).rejects.toThrow('must name the same draft')
    expect(worker.read()).toEqual({ state: 'missing' })
    expect(host.createFolder).not.toHaveBeenCalled()
  })

  it('reads as unknown, and is not tried again, when creating ended without an answer', async () => {
    const host = workstreams()
    host.createFolder.mockRejectedValueOnce(new Error('host went away'))
    await expect(host.worker().create()).rejects.toThrow('host went away')

    const replacement = host.worker()
    expect(replacement.read()).toEqual({ state: 'unknown' })
    expect(await replacement.create()).toEqual({ state: 'unknown' })
    expect(host.createFolder).toHaveBeenCalledTimes(1)
    expect(host.launch).not.toHaveBeenCalled()
  })

  it('refuses an expired approval for good', async () => {
    const host = workstreams()
    host.clock.now = request.approval.expiresAt
    const worker = host.worker()
    expect(await worker.create()).toEqual({ state: 'refused' })
    host.clock.now = 100
    expect(await worker.create()).toEqual({ state: 'refused' })
    expect(worker.read()).toEqual({ state: 'refused' })
    expect(host.createFolder).not.toHaveBeenCalled()
  })

  it('refuses when the host refused the home folder', async () => {
    const host = workstreams()
    host.createFolder.mockResolvedValueOnce({
      status: 'refused',
      code: 'scope_denied',
      reason: 'No access.'
    })
    const worker = host.worker()
    expect(await worker.create()).toEqual({ state: 'refused' })
    expect(worker.read()).toEqual({ state: 'refused' })
    expect(host.launch).not.toHaveBeenCalled()
  })

  it('keeps its operations and those of Issues out of each other’s reach', async () => {
    const host = workstreams()
    const worker = host.worker()
    const issues = new WorkstreamsWorkStartProvider(
      host.db,
      worker.lifecycle,
      new WorkstreamCoordination(host.db, {}),
      () => host.clock.now
    )
    const started = await issues.workCreate(projectKey, {
      operationId: 'issue-start',
      workspace: 'folder:notes',
      brief: 'Fix the export',
      tracker: { namespace: 'quirky.issues', projectKey, uid: 'uid-1', id: 'QRK-1', revision: 1 }
    })
    expect(started.status).toBe('committed')
    await worker.create()

    expect(worker.read('issue-start')).toEqual({ state: 'missing' })
    for (const id of [operationId, `res:${operationId}`]) {
      expect(issues.operationsGet(projectKey, { operationId: id }).status).toBe('missing')
    }
    await worker.lifecycle.whenIdle()
  })
})
