import type { Context } from '@quirky/plugin-sdk'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkstreamCoordination } from '../domain/workstream-coordination'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { WorkstreamClose } from '../domain/workstream-close'
import { recoverInterruptedOrchestratorRestarts } from '../domain/workstream-orchestrator-restart'
import { reopenWorkstreamRecord } from '../domain/workstream-membership'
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
    name: "WRK2-9: Show which days I haven't read yet",
    goal: "Show which days I haven't read yet",
    launchOrchestrator: false
  })
  if (created.status !== 'created') {
    throw new Error(created.reason)
  }
  const ws = created.workstream
  ws.homeWorkspaceId = 'quirky.workstreams:folder:wrk2-9-show-which-days-i-haven-t-read-yet'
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
    startChat: vi.fn(),
    readChat: vi.fn(),
    readReply: vi.fn(),
    continueChat: vi.fn(),
    accessSupport: vi.fn(),
    receipt: vi.fn(),
    draftLoop: vi.fn(),
    loopStart: vi.fn(),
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
    copyFile: vi.fn(),
    createBareWorktree: vi.fn(),
    discardPreview: vi.fn(),
    discardWorktree: vi.fn()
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
    code: 'stale_revision'
  })
  expect(f.sessions.launch).toHaveBeenCalledOnce()
})

it('refuses restart while a newly created WRK2-9 coordinator is still starting and records its first launch', async () => {
  const f = await fixture()
  const pending = Promise.withResolvers<Awaited<ReturnType<Context['sessions']['launch']>>>()
  vi.mocked(f.sessions.launch).mockReturnValue(pending.promise)
  vi.mocked(f.workspaces.createFolder).mockResolvedValue({
    status: 'created',
    workspaceId: 'starting-home',
    path: '/starting-home',
    hostId: 'local',
    createdFiles: []
  })
  const lifecycle = new WorkstreamLifecycle(f.db, f.ports)
  const created = await lifecycle.create({
    operationId: 'initial-launch',
    projectKey: f.ws.projectKey,
    name: f.ws.name,
    goal: f.ws.goal
  })
  if (created.status !== 'created') {
    throw new Error(created.reason)
  }
  const before = f.db.getWorkstream(f.ws.projectKey, created.workstream.id)
  expect(
    await f.coordination.restartOrchestrator({
      ...f.input,
      workstreamId: created.workstream.id,
      expectedRevision: created.workstream.revision
    })
  ).toMatchObject({ ok: false, code: 'coordinator_starting' })
  expect(f.sessions.launch).toHaveBeenCalledOnce()
  expect(f.sessions.stop).not.toHaveBeenCalled()
  expect(f.db.getWorkstream(f.ws.projectKey, created.workstream.id)).toEqual(before)
  pending.resolve({
    status: 'started',
    sessionId: 'first',
    surface: 'chat',
    agent: 'claude',
    model: null,
    startedAt: new Date().toISOString()
  })
  await lifecycle.whenIdle()
  expect(f.db.getWorkstream(f.ws.projectKey, created.workstream.id)).toMatchObject({
    status: 'active',
    orchestratorSessionId: 'first',
    sessions: [{ sessionId: 'first' }]
  })
})

it('refuses to close while the first coordinator is still starting, then stops it once it is recorded', async () => {
  const f = await fixture()
  const pending = Promise.withResolvers<Awaited<ReturnType<Context['sessions']['launch']>>>()
  vi.mocked(f.sessions.launch).mockReturnValue(pending.promise)
  vi.mocked(f.workspaces.createFolder).mockResolvedValue({
    status: 'created',
    workspaceId: 'starting-home',
    path: '/starting-home',
    hostId: 'local',
    createdFiles: []
  })
  const lifecycle = new WorkstreamLifecycle(f.db, f.ports)
  const created = await lifecycle.create({
    operationId: 'initial-launch',
    projectKey: f.ws.projectKey,
    name: f.ws.name,
    goal: f.ws.goal
  })
  if (created.status !== 'created') {
    throw new Error(created.reason)
  }
  const target = { projectKey: f.ws.projectKey, workstreamId: created.workstream.id }
  const closer = new WorkstreamClose(f.db, f.ports)
  const close = async () => {
    const preview = await closer.preview(target)
    if (!preview.ok) {
      throw new Error(preview.reason)
    }
    return closer.commit({
      ...target,
      operationId: 'close',
      previewId: preview.preview.previewId,
      removeMemberKeys: []
    })
  }
  const before = f.db.getWorkstream(target.projectKey, target.workstreamId)
  expect(await close()).toMatchObject({ status: 'refused', code: 'coordinator_starting' })
  expect(f.db.getWorkstream(target.projectKey, target.workstreamId)).toEqual(before)
  pending.resolve({
    status: 'started',
    sessionId: 'first',
    surface: 'chat',
    agent: 'claude',
    model: null,
    startedAt: new Date().toISOString()
  })
  await lifecycle.whenIdle()
  expect(await close()).toMatchObject({ status: 'archived' })
  expect(f.sessions.stop).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'first' }))
  expect(f.db.getWorkstream(target.projectKey, target.workstreamId)).toMatchObject({
    status: 'archived',
    sessions: [{ sessionId: 'first', stoppedAt: expect.any(String) }]
  })
})

it('starts the first coordinator of WRK2-32, created with launchOrchestrator false, instead of calling it still starting', async () => {
  const f = await fixture()
  vi.mocked(f.workspaces.createFolder).mockResolvedValue({
    status: 'created',
    workspaceId: 'quirky.workstreams:folder:wrk2-32-copy-a-day-s-summary-as-plain-text',
    path: '/wrk2-32-copy-a-day-s-summary-as-plain-text',
    hostId: 'local',
    createdFiles: []
  })
  // the create call the round-31 Claude sent, without its two initialRepos
  const created = await new WorkstreamLifecycle(f.db, f.ports).create({
    operationId: 'wrk2-32-create-1',
    projectKey: f.ws.projectKey,
    name: "WRK2-32: Copy a day's summary as plain text",
    goal: "WRK2-32: Copy a day's summary as plain text with one button.",
    launchOrchestrator: false,
    orchestratorAgent: 'claude'
  })
  if (created.status !== 'created') {
    throw new Error(created.reason)
  }
  expect(f.sessions.launch).not.toHaveBeenCalled()
  expect(
    await f.coordination.restartOrchestrator({
      ...f.input,
      workstreamId: created.workstream.id,
      expectedRevision: created.workstream.revision
    })
  ).toMatchObject({
    ok: true,
    sessionId: 'replacement',
    workstream: { status: 'active', orchestratorSessionId: 'replacement' }
  })
  expect(f.sessions.launch).toHaveBeenCalledOnce()
  expect(f.sessions.launch).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "WRK2-32: Copy a day's summary as plain text · Orchestrator",
      prompt: "WRK2-32: Copy a day's summary as plain text with one button."
    })
  )
})

it('leaves a remote-owned WRK2-9 unchanged and explains how to continue on its owner or replace it', async () => {
  const f = await fixture()
  f.ws.status = 'active'
  f.ws.ownerHostId = 'remote-host'
  f.db.updateWorkstreamCas(f.ws, f.ws.revision)
  expect(await f.coordination.restartOrchestrator(f.input)).toMatchObject({
    ok: false,
    code: 'coordinator_unavailable',
    reason: expect.stringContaining('Safe close preview')
  })
  expect(f.sessions.launch).not.toHaveBeenCalled()
  expect(f.sessions.stop).not.toHaveBeenCalled()
  expect(f.db.getWorkstream(f.ws.projectKey, f.ws.id)).toEqual(f.ws)
})

it.each(['ended', 'missing'] as const)(
  'restarts WRK2-9 while active when its coordinator is %s',
  async (state) => {
    const f = await fixture()
    f.ws.status = 'active'
    f.db.updateWorkstreamCas(f.ws, f.ws.revision)
    vi.mocked(f.sessions.inspect).mockResolvedValue({
      found: state === 'ended',
      state,
      workspaceId: f.ws.homeWorkspaceId,
      hostId: 'local',
      waitingReason: null
    })
    expect(await f.coordination.restartOrchestrator(f.input)).toMatchObject({
      ok: true,
      workstream: { status: 'active', orchestratorSessionId: 'replacement' }
    })
    expect(f.sessions.launch).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: "Show which days I haven't read yet" })
    )
  }
)

it.each(['active', 'idle', 'waiting', 'unavailable'] as const)(
  'leaves an active WRK2-9 coordinator alone when it is %s',
  async (state) => {
    const f = await fixture()
    f.ws.status = 'active'
    f.db.updateWorkstreamCas(f.ws, f.ws.revision)
    if (state === 'unavailable') {
      vi.mocked(f.sessions.inspect).mockRejectedValue(new Error('Host offline'))
    } else {
      vi.mocked(f.sessions.inspect).mockResolvedValue({
        found: true,
        state,
        workspaceId: f.ws.homeWorkspaceId,
        hostId: 'local',
        waitingReason: null
      })
    }
    expect(await f.coordination.restartOrchestrator(f.input)).toMatchObject({
      ok: false,
      code: 'coordinator_unavailable'
    })
    expect(f.sessions.stop).not.toHaveBeenCalled()
    expect(f.sessions.launch).not.toHaveBeenCalled()
    expect(f.db.getWorkstream(f.ws.projectKey, f.ws.id)).toEqual(f.ws)
  }
)

it.each(['active', 'stopped'] as const)(
  'replaces the sleeping coordinator of %s WRK2-9 only once its terminal is closed',
  async (status) => {
    const f = await fixture()
    f.ws.status = status
    f.db.updateWorkstreamCas(f.ws, f.ws.revision)
    if (status === 'stopped') {
      vi.mocked(f.sessions.stop).mockRejectedValueOnce(
        new Error(
          'The agent is asleep in a terminal, which Quirky could not close. Close that terminal, then try again.'
        )
      )
    }
    vi.mocked(f.sessions.inspect).mockResolvedValueOnce({
      found: true,
      state: 'ended',
      workspaceId: f.ws.homeWorkspaceId,
      hostId: 'local',
      waitingReason: null,
      asleep: true
    })
    expect(await f.coordination.restartOrchestrator(f.input)).toMatchObject({
      ok: false,
      reason: expect.stringContaining(
        `"${f.ws.name} · Orchestrator", resumes it. To replace it instead, close that terminal and restart again.`
      )
    })
    expect(f.sessions.launch).not.toHaveBeenCalled()

    const { revision, status: kept } = f.db.getWorkstream(f.ws.projectKey, f.ws.id)!
    expect(kept).toBe(status)
    expect(
      await f.coordination.restartOrchestrator({ ...f.input, expectedRevision: revision })
    ).toMatchObject({ ok: true, sessionId: 'replacement' })
  }
)

it.each([false, true])(
  'restarts reopened WRK2-9 after close, with cleared member worktrees: %s',
  async (cleared) => {
    const f = await fixture()
    const closer = new WorkstreamClose(f.db, f.ports)
    const preview = await closer.preview(f.input)
    if (!preview.ok) {
      throw new Error(preview.reason)
    }
    await closer.commit({
      ...f.input,
      operationId: 'close',
      previewId: preview.preview.previewId,
      removeMemberKeys: []
    })
    if (cleared) {
      vi.mocked(f.workspaces.inspect).mockRejectedValue(new Error('scope_denied'))
    }
    const reopened = await reopenWorkstreamRecord(f.db, f.ports, Date.now, f.input)
    if (!reopened.ok) {
      throw new Error(reopened.reason)
    }
    expect(reopened.workstream).toMatchObject({ status: 'active', orchestratorSessionId: null })
    const result = await f.coordination.restartOrchestrator({
      ...f.input,
      expectedRevision: reopened.workstream.revision
    })
    if (cleared) {
      expect(result).toMatchObject({
        ok: false,
        reason: expect.stringContaining('create a new one with the saved brief')
      })
      expect(f.sessions.launch).not.toHaveBeenCalled()
      expect(f.db.getWorkstream(f.ws.projectKey, f.ws.id)?.orchestratorRestartCount).toBe(0)
    } else {
      expect(result).toMatchObject({
        ok: true,
        workstream: { orchestratorSessionId: 'replacement' }
      })
    }
  }
)

it('restarts automatically archived WRK2-9 from its preserved home after both digest worktrees were cleared', async () => {
  const f = await fixture()
  f.ws.status = 'archived'
  f.ws.members = [
    {
      memberKey: 'home',
      kind: 'home',
      workspaceId: f.ws.homeWorkspaceId!,
      hostId: 'local',
      repoId: null,
      branch: null,
      label: f.ws.name,
      isFolder: true,
      attachedAt: Date.now(),
      createdByOpId: null
    },
    ...['workday-digest-service/wrk2-9-unread-days', 'workday-digest-web/wrk2-9-unread-days'].map(
      (workspaceId) => ({
        memberKey: workspaceId,
        kind: 'owned' as const,
        workspaceId,
        hostId: 'local',
        repoId: null,
        branch: 'wrk2-9-unread-days',
        label: workspaceId,
        isFolder: false,
        attachedAt: Date.now(),
        createdByOpId: null
      })
    )
  ]
  f.ws.activity.push({
    id: 'completed',
    kind: 'lifecycle',
    actor: 'system',
    summary: 'Work completed',
    payload: { completion: true },
    createdAt: Date.now()
  })
  f.db.updateWorkstreamCas(f.ws, f.ws.revision)
  const home = await f.workspaces.inspect({
    projectKey: f.ws.projectKey,
    workspaceId: f.ws.homeWorkspaceId!
  })
  vi.mocked(f.workspaces.inspect).mockImplementation(async ({ workspaceId }) => {
    if (workspaceId !== f.ws.homeWorkspaceId) {
      throw new Error('scope_denied')
    }
    return home
  })
  const reopened = await reopenWorkstreamRecord(f.db, f.ports, Date.now, f.input)
  if (!reopened.ok) {
    throw new Error(reopened.reason)
  }
  expect(reopened.workstream).toMatchObject({ status: 'active', orchestratorSessionId: 'old' })
  expect(
    await f.coordination.restartOrchestrator({
      ...f.input,
      expectedRevision: reopened.workstream.revision
    })
  ).toMatchObject({ ok: true, workstream: { orchestratorSessionId: 'replacement' } })
  expect(f.sessions.launch).toHaveBeenCalledWith(
    expect.objectContaining({
      workspaceId: f.ws.homeWorkspaceId,
      prompt: "Show which days I haven't read yet"
    })
  )
})

it.each(['removed', 'unreachable', 'no home'] as const)(
  'gives recovery instructions for WRK2-9 with %s workspace',
  async (state) => {
    const f = await fixture()
    f.ws.status = 'active'
    if (state === 'no home') {
      f.ws.homeWorkspaceId = null
    }
    f.db.updateWorkstreamCas(f.ws, f.ws.revision)
    const home = await f.workspaces.inspect({ projectKey: f.ws.projectKey, workspaceId: 'home' })
    vi.mocked(f.workspaces.inspect).mockResolvedValue({
      ...home,
      exists: state !== 'removed',
      reachable: state !== 'unreachable'
    })
    expect(await f.coordination.restartOrchestrator(f.input)).toMatchObject({
      ok: false,
      reason: expect.stringContaining(
        state === 'unreachable' ? 'Reconnect its host' : 'create a new'
      )
    })
    expect(f.sessions.launch).not.toHaveBeenCalled()
  }
)

it('refuses an unrecorded live coordinator after Reopen cleared its identity', async () => {
  const f = await fixture()
  f.ws.status = 'active'
  f.ws.lifecycleEpoch = 2
  f.ws.orchestratorSessionId = null
  f.ws.sessions = []
  f.db.updateWorkstreamCas(f.ws, f.ws.revision)
  vi.mocked(f.sessions.list).mockResolvedValue({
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
  expect(await f.coordination.restartOrchestrator(f.input)).toMatchObject({
    ok: false,
    code: 'coordinator_unavailable'
  })
  expect(f.sessions.stop).not.toHaveBeenCalled()
  expect(f.sessions.launch).not.toHaveBeenCalled()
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

it('refuses a close whose removal inspection overlaps restart instead of deleting under the replacement', async () => {
  const f = await fixture()
  f.ws.status = 'active'
  f.ws.members.push({
    memberKey: 'service',
    kind: 'owned',
    workspaceId: 'wrk2-9-unread-days',
    hostId: 'local',
    repoId: null,
    branch: 'wrk2-9-unread-days',
    label: 'Digest service',
    isFolder: false,
    attachedAt: Date.now(),
    createdByOpId: null
  })
  f.db.updateWorkstreamCas(f.ws, f.ws.revision)
  const home = await f.workspaces.inspect({
    projectKey: f.ws.projectKey,
    workspaceId: f.ws.homeWorkspaceId!
  })
  const safe = { ...home, kind: 'git' as const, dirty: false, unpushedCommits: 0, merged: true }
  vi.mocked(f.workspaces.inspect).mockResolvedValue(safe)
  const closer = new WorkstreamClose(f.db, f.ports)
  const preview = await closer.preview(f.input)
  if (!preview.ok) {
    throw new Error(preview.reason)
  }
  const inspecting = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<typeof safe>()
  vi.mocked(f.workspaces.inspect).mockImplementation(async ({ workspaceId }) => {
    if (workspaceId === 'wrk2-9-unread-days') {
      inspecting.resolve()
      return pending.promise
    }
    return home
  })
  const closing = closer.commit({
    ...f.input,
    operationId: 'close',
    previewId: preview.preview.previewId,
    removeMemberKeys: ['service']
  })
  await inspecting.promise
  expect(await f.coordination.restartOrchestrator(f.input)).toMatchObject({ ok: true })
  pending.resolve(safe)
  expect(await closing).toMatchObject({ status: 'refused', code: 'preview_stale' })
  expect(f.workspaces.removeWorktree).not.toHaveBeenCalled()
  expect(f.sessions.stop).not.toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: 'replacement' })
  )
  expect(f.db.getWorkstream(f.ws.projectKey, f.ws.id)).toMatchObject({
    status: 'active',
    orchestratorSessionId: 'replacement'
  })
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

async function liaisonFixture() {
  const f = await fixture()
  f.ws.status = 'active'
  f.ws.stopReason = null
  f.db.updateWorkstreamCas(f.ws, f.ws.revision)
  const agentsUp = Promise.withResolvers<void>()
  const running = new Set<string>()
  // the host keeps one session per launch operation
  vi.mocked(f.sessions.launch).mockImplementation(async ({ operationId }) => {
    await agentsUp.promise
    running.add(operationId)
    return {
      status: 'started',
      sessionId: operationId,
      surface: 'chat',
      agent: 'claude',
      model: null,
      startedAt: new Date().toISOString()
    }
  })
  vi.mocked(f.sessions.stop).mockImplementation(async ({ sessionId }) => {
    running.delete(sessionId)
    return { status: 'stopped' }
  })
  vi.mocked(f.sessions.inspect).mockImplementation(async ({ sessionId }) => ({
    found: true,
    state: running.has(sessionId) ? 'idle' : 'ended',
    workspaceId: f.ws.homeWorkspaceId,
    hostId: 'local',
    waitingReason: null
  }))
  const toggle = (enabled: boolean, operationId: string) =>
    f.coordination.setLiaisonEnabled({ ...f.input, operationId, enabled })
  const saved = () => {
    const ws = f.db.getWorkstream(f.ws.projectKey, f.ws.id)
    if (!ws) {
      throw new Error('Workstream not found.')
    }
    return ws
  }
  return { ...f, agentsUp, running, toggle, saved }
}

it.each([false, true])(
  'leaves one recorded liaison running after two overlapping enables, with a task added between them: %s',
  async (taskBetween) => {
    const f = await liaisonFixture()
    const first = f.toggle(true, 'first')
    if (taskBetween) {
      f.coordination.addTodo({ ...f.input, text: 'Keep this task' })
    }
    const second = f.toggle(true, 'second')
    f.agentsUp.resolve()
    expect(await Promise.all([first, second])).toMatchObject([{ ok: true }, { ok: true }])
    const ws = f.saved()
    expect(ws.liaisonEnabled).toBe(true)
    expect([...f.running]).toEqual([ws.liaisonSessionId])
    expect(ws.sessions.filter((session) => session.role === 'liaison')).toMatchObject([
      { sessionId: ws.liaisonSessionId, stoppedAt: null }
    ])
  }
)

it('records the liaison and its stop when tasks are added while the agent starts and stops', async () => {
  const f = await liaisonFixture()
  const enabling = f.toggle(true, 'on')
  f.coordination.addTodo({ ...f.input, text: 'Added while starting' })
  f.agentsUp.resolve()
  expect(await enabling).toMatchObject({ ok: true, workstream: { liaisonEnabled: true } })
  expect([...f.running]).toEqual([f.saved().liaisonSessionId])

  const disabling = f.toggle(false, 'off')
  f.coordination.addTodo({ ...f.input, text: 'Added while stopping' })
  expect(await disabling).toMatchObject({ ok: true })
  expect(f.running.size).toBe(0)
  expect(f.saved()).toMatchObject({
    liaisonEnabled: false,
    liaisonSessionId: null,
    todos: [{ text: 'Added while starting' }, { text: 'Added while stopping' }],
    sessions: [{ sessionId: 'old' }, { role: 'liaison', stoppedAt: expect.any(String) }]
  })
})

it('stops a late liaison when close overlaps its launch', async () => {
  const f = await liaisonFixture()
  const enabling = f.toggle(true, 'on')
  const closer = new WorkstreamClose(f.db, f.ports)
  const preview = await closer.preview(f.input)
  if (!preview.ok) {
    throw new Error(preview.reason)
  }
  await closer.commit({
    ...f.input,
    operationId: 'close',
    previewId: preview.preview.previewId,
    removeMemberKeys: []
  })
  f.agentsUp.resolve()
  expect(await enabling).toMatchObject({ ok: false, code: 'not_active' })
  expect(f.running.size).toBe(0)
  expect(f.saved()).toMatchObject({ status: 'archived', liaisonSessionId: null })
})

it('leaves the liaison off when the host refuses to start it', async () => {
  const f = await liaisonFixture()
  vi.mocked(f.sessions.launch).mockResolvedValue({
    status: 'refused',
    code: 'agent_unavailable',
    reason: 'claude is turned off in Settings.'
  })
  expect(await f.toggle(true, 'on')).toEqual({
    ok: false,
    code: 'agent_unavailable',
    reason: 'claude is turned off in Settings.'
  })
  expect(f.saved().liaisonEnabled).toBe(false)
})
