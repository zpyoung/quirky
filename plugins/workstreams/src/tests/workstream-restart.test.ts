import type { Context } from '@quirky/plugin-sdk'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkstreamCoordination } from '../domain/workstream-coordination'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { WorkstreamClose } from '../domain/workstream-close'
import { recoverInterruptedOrchestratorRestarts } from '../domain/workstream-orchestrator-restart'
import { WorkstreamsDb } from '../store/workstreams-db'

const databases: WorkstreamsDb[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

async function fixture() {
  const db = new WorkstreamsDb(':memory:')
  databases.push(db)
  const created = await new WorkstreamLifecycle(db, {}).create({
    operationId: 'create',
    projectKey: 'folder:project',
    name: 'Weekly summary',
    goal: 'Copy my week as plain text.',
    launchOrchestrator: false
  })
  if (created.status !== 'created') {
    throw new Error(created.reason)
  }
  const ws = created.workstream
  ws.homeWorkspaceId = 'quirky.workstreams:folder:weekly-summary'
  ws.status = 'stopped'
  ws.stopReason = 'The agent never received its job.'
  ws.orchestratorSessionId = 'old'
  ws.sessions.push({
    sessionId: 'old',
    role: 'orchestrator',
    memberKey: null,
    hostId: 'local',
    agent: 'claude',
    model: null,
    startedAt: new Date().toISOString(),
    stoppedAt: null
  })
  ws.revision += 1
  db.updateWorkstreamCas(ws, ws.revision - 1)
  const sessions: Context['sessions'] = {
    launch: vi.fn(async () => ({
      status: 'started' as const,
      sessionId: 'replacement',
      surface: 'chat' as const,
      agent: 'claude',
      model: null,
      startedAt: new Date().toISOString()
    })),
    stop: vi.fn(async () => ({ status: 'stopped' as const })),
    inspect: vi.fn(async () => ({
      found: true,
      state: 'ended' as const,
      workspaceId: ws.homeWorkspaceId,
      hostId: 'local',
      waitingReason: null
    })),
    list: vi.fn(async () => ({ sessions: [] })),
    setTitle: vi.fn(),
    agents: vi.fn(),
    send: vi.fn()
  }
  const workspaces: Context['workspaces'] = {
    inspect: vi.fn(async () => ({
      exists: true,
      reachable: true,
      kind: 'folder' as const,
      branch: null,
      headOid: null,
      dirty: null,
      dirtyPaths: [],
      unpushedCommits: null,
      merged: null,
      activeSessions: 0
    })),
    createFolder: vi.fn(),
    deleteFolder: vi.fn(),
    createWorktree: vi.fn(),
    removeWorktree: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    copyFile: vi.fn()
  }
  const ports = { sessions, workspaces }
  const coordination = new WorkstreamCoordination(db, ports)
  const input = {
    projectKey: ws.projectKey,
    workstreamId: ws.id,
    expectedRevision: ws.revision,
    operationId: 'restart'
  }
  return { db, ws, sessions, workspaces, ports, coordination, input }
}

it('stops the old coordinator, delivers the saved goal, records its replacement and preserves edits during startup', async () => {
  const f = await fixture()
  const order: string[] = []
  vi.mocked(f.sessions.stop).mockImplementation(async () => {
    order.push('stop')
    return { status: 'stopped' }
  })
  vi.mocked(f.sessions.launch).mockImplementation(async (params) => {
    order.push('launch')
    expect(params.prompt).toBe(f.ws.goal)
    expect(params.systemPrompt).toContain(f.ws.id)
    f.coordination.addTodo({ ...f.input, text: 'Keep this task' })
    return {
      status: 'started',
      sessionId: 'new',
      surface: 'terminal',
      agent: 'claude',
      model: null,
      startedAt: new Date().toISOString()
    }
  })
  expect(await f.coordination.restartOrchestrator(f.input)).toMatchObject({
    ok: true,
    sessionId: 'new',
    workstream: {
      status: 'active',
      stopReason: null,
      orchestratorRestartCount: 1,
      todos: [{ text: 'Keep this task' }],
      sessions: [
        { sessionId: 'old', stoppedAt: expect.any(String) },
        { sessionId: 'new', stoppedAt: null }
      ]
    }
  })
  expect(order).toEqual(['stop', 'launch'])
  expect(await f.coordination.restartOrchestrator(f.input)).toMatchObject({
    ok: false,
    code: 'not_stopped'
  })
  expect(f.sessions.launch).toHaveBeenCalledOnce()
})

it('finds and stops an orphan coordinator when the earlier launch returned no session identity', async () => {
  const f = await fixture()
  f.ws.orchestratorSessionId = null
  f.ws.sessions = []
  f.db.updateWorkstreamCas(f.ws, f.ws.revision)
  vi.mocked(f.sessions.list).mockResolvedValueOnce({
    sessions: [
      {
        sessionId: 'orphan',
        workspaceId: f.ws.homeWorkspaceId!,
        workspaceName: f.ws.name,
        title: `${f.ws.name} · Orchestrator`,
        agent: 'claude',
        state: 'idle',
        unavailable: null
      }
    ]
  })
  expect(await f.coordination.restartOrchestrator(f.input)).toMatchObject({ ok: true })
  expect(f.sessions.stop).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'orphan' }))
})

it.each([
  'directory unavailable',
  'workspace unreachable',
  'still running',
  'unidentified session'
])('does not launch when the old agent cannot be ruled out: %s', async (failure) => {
  const f = await fixture()
  if (failure === 'directory unavailable') {
    vi.mocked(f.sessions.list).mockRejectedValue(new Error('Host offline'))
  } else if (failure === 'workspace unreachable') {
    vi.mocked(f.workspaces.inspect).mockResolvedValue({
      exists: true,
      reachable: false,
      kind: 'folder',
      branch: null,
      headOid: null,
      dirty: null,
      dirtyPaths: [],
      unpushedCommits: null,
      merged: null,
      activeSessions: 0
    })
  } else if (failure === 'still running') {
    vi.mocked(f.sessions.inspect).mockResolvedValue({
      found: true,
      state: 'active',
      workspaceId: f.ws.homeWorkspaceId,
      hostId: 'local',
      waitingReason: null
    })
  } else {
    vi.mocked(f.workspaces.inspect).mockResolvedValue({
      exists: true,
      reachable: true,
      kind: 'folder',
      branch: null,
      headOid: null,
      dirty: null,
      dirtyPaths: [],
      unpushedCommits: null,
      merged: null,
      activeSessions: 1
    })
  }
  expect(await f.coordination.restartOrchestrator(f.input)).toMatchObject({
    ok: false,
    code: 'restart_failed'
  })
  expect(f.sessions.launch).not.toHaveBeenCalled()
  expect(f.db.getWorkstream(f.ws.projectKey, f.ws.id)).toMatchObject({
    status: 'stopped',
    stopReason: expect.any(String),
    orchestratorRestartCount: 0
  })
})

it('refuses a matching-title session that remains listed after stop reports it missing', async () => {
  const f = await fixture()
  vi.mocked(f.sessions.list).mockResolvedValue({
    sessions: [
      {
        sessionId: 'unowned',
        workspaceId: f.ws.homeWorkspaceId!,
        workspaceName: f.ws.name,
        title: `${f.ws.name} · Orchestrator`,
        agent: 'claude',
        state: 'idle',
        unavailable: null
      }
    ]
  })
  vi.mocked(f.sessions.stop).mockResolvedValue({ status: 'not_found' })
  vi.mocked(f.sessions.inspect).mockResolvedValue({
    found: false,
    state: 'missing',
    workspaceId: null,
    hostId: null,
    waitingReason: null
  })
  expect(await f.coordination.restartOrchestrator(f.input)).toMatchObject({
    ok: false,
    code: 'restart_failed'
  })
  expect(f.sessions.launch).not.toHaveBeenCalled()
})

it('recovers a restart interrupted by worker replacement and checks the old agent again', async () => {
  const f = await fixture()
  f.ws.status = 'active'
  f.ws.orchestratorRestart = { ownerId: 'previous-worker', lifecycleEpoch: f.ws.lifecycleEpoch }
  f.db.updateWorkstreamCas(f.ws, f.ws.revision)
  recoverInterruptedOrchestratorRestarts(f.db, [f.ws.projectKey])
  const recovered = f.db.getWorkstream(f.ws.projectKey, f.ws.id)!
  expect(recovered).toMatchObject({
    status: 'stopped',
    orchestratorRestart: null,
    stopReason: expect.stringContaining('app stopped while restarting')
  })
  expect(
    await f.coordination.restartOrchestrator({ ...f.input, expectedRevision: recovered.revision })
  ).toMatchObject({ ok: true })
  expect(f.sessions.stop).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'old' }))
})

it('serializes panel and avatar restart attempts across service instances', async () => {
  const f = await fixture()
  const pending = Promise.withResolvers<Awaited<ReturnType<Context['sessions']['list']>>>()
  vi.mocked(f.sessions.list).mockReturnValue(pending.promise)
  const first = f.coordination.restartOrchestrator(f.input)
  const second = new WorkstreamCoordination(f.db, f.ports)
  expect(await second.restartOrchestrator({ ...f.input, operationId: 'other' })).toMatchObject({
    ok: false,
    code: 'not_stopped'
  })
  pending.resolve({ sessions: [] })
  expect(await first).toMatchObject({ ok: true })
  expect(f.sessions.launch).toHaveBeenCalledOnce()
})

it('keeps an undelivered replacement stopped and caps repeated failed launches', async () => {
  const f = await fixture()
  vi.mocked(f.sessions.launch).mockResolvedValue({
    status: 'started',
    sessionId: 'undelivered',
    surface: 'terminal',
    agent: 'claude',
    model: null,
    startedAt: new Date().toISOString(),
    promptDelivered: false
  })
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = f.db.getWorkstream(f.ws.projectKey, f.ws.id)!
    expect(
      await f.coordination.restartOrchestrator({
        ...f.input,
        expectedRevision: current.revision,
        operationId: `retry-${attempt}`
      })
    ).toMatchObject({
      ok: false,
      code: 'restart_failed',
      reason: expect.stringContaining('initial job was not delivered')
    })
  }
  const current = f.db.getWorkstream(f.ws.projectKey, f.ws.id)!
  expect(current).toMatchObject({
    status: 'stopped',
    orchestratorSessionId: 'undelivered',
    orchestratorRestartCount: 3
  })
  expect(
    await f.coordination.restartOrchestrator({ ...f.input, expectedRevision: current.revision })
  ).toMatchObject({ ok: false, code: 'restart_cap_reached' })
  expect(f.sessions.launch).toHaveBeenCalledTimes(3)
})

it('stops a late replacement when close overlaps its launch', async () => {
  const f = await fixture()
  const started = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<Awaited<ReturnType<Context['sessions']['launch']>>>()
  vi.mocked(f.sessions.launch).mockImplementation(() => {
    started.resolve()
    return pending.promise
  })
  const restarting = f.coordination.restartOrchestrator(f.input)
  await started.promise
  const closer = new WorkstreamClose(f.db, f.ports)
  const preview = await closer.preview(f.input)
  if (!preview.ok) {
    throw new Error(preview.reason)
  }
  expect(
    await closer.commit({
      ...f.input,
      operationId: 'close',
      previewId: preview.preview.previewId,
      removeMemberKeys: []
    })
  ).toMatchObject({ status: 'archived' })
  pending.resolve({
    status: 'started',
    sessionId: 'late',
    surface: 'chat',
    agent: 'claude',
    model: null,
    startedAt: new Date().toISOString()
  })
  expect(await restarting).toMatchObject({ ok: false, code: 'not_active' })
  expect(f.sessions.stop).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'late' }))
  expect(f.db.getWorkstream(f.ws.projectKey, f.ws.id)?.status).toBe('archived')
})
