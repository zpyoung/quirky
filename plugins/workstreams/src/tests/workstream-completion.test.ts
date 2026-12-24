import type { Context } from '@quirky/plugin-sdk'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkstreamClose } from '../domain/workstream-close'
import { reconcileWorkstreamCompletion } from '../domain/workstream-completion'
import { WorkstreamCoordination } from '../domain/workstream-coordination'
import { WorkstreamDecisions } from '../domain/workstream-decisions'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { acquireScopeLease } from '../providers/scope-lease-ops'
import { WorkstreamsDb } from '../store/workstreams-db'
import { handlePanelRead } from '../worker-panel'
import { dispatchWorkstreamTool } from '../worker-tools'

let db: WorkstreamsDb
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-23T18:00:00Z'))
  db = new WorkstreamsDb(':memory:')
})
afterEach(() => {
  db.close()
  vi.useRealTimers()
})

async function setup(folderOnly = false) {
  const lifecycle = new WorkstreamLifecycle(db, {})
  const created = await lifecycle.create({
    operationId: 'create',
    projectKey: 'project:shop',
    name: 'Days waiting for me',
    attachedWorkspaces: [
      { workspaceId: 'folder:home', hostId: 'local', label: 'Home', isFolder: true },
      ...(folderOnly
        ? []
        : [
            {
              workspaceId: 'worktree:web',
              hostId: 'local',
              repoId: 'web',
              branch: 'ws/days-waiting',
              label: 'Web',
              isFolder: false
            }
          ])
    ]
  })
  if (created.status !== 'created') {
    throw new Error(created.reason)
  }
  const ws = created.workstream
  const home = ws.members[0]
  if (!home) {
    throw new Error('Missing home')
  }
  home.kind = 'home'
  ws.sessions = [
    {
      sessionId: 'coordinator',
      role: 'orchestrator',
      memberKey: home.memberKey,
      hostId: 'local',
      agent: 'claude',
      model: null,
      startedAt: new Date(0).toISOString(),
      stoppedAt: null
    }
  ]
  ws.orchestratorSessionId = 'coordinator'
  db.updateWorkstreamCas(ws, ws.revision)
  const coordination = new WorkstreamCoordination(db, {})
  coordination.setSummary({
    projectKey: ws.projectKey,
    workstreamId: ws.id,
    stand: 'The web worker is building the button.',
    next: 'Merge both PRs when green.',
    reason: 'reported',
    actor: 'coordinator'
  })
  vi.advanceTimersByTime(1000)
  const head = 'a'.repeat(40)
  const inspectWorkspace = vi.fn<Context['workspaces']['inspect']>(async (input) => ({
    exists: true,
    reachable: true,
    kind: input.workspaceId.startsWith('folder:') ? 'folder' : 'git',
    branch: input.workspaceId.startsWith('folder:') ? null : 'ws/days-waiting',
    headOid: input.workspaceId.startsWith('folder:') ? null : head,
    dirty: false,
    dirtyPaths: [],
    unpushedCommits: 0,
    merged: true,
    activeSessions: 0
  }))
  const inspectSession = vi.fn<Context['sessions']['inspect']>(async () => ({
    found: true,
    state: 'idle',
    waitingReason: null,
    workspaceId: 'folder:home',
    hostId: 'local'
  }))
  const listSessions = vi.fn<Context['sessions']['list']>(async () => ({ sessions: [] }))
  const inspectReview = vi.fn<Context['repositoryReviews']['inspect']>(async () => ({
    state: 'merged',
    identity: { provider: 'gitlab', repo: 'shop/web', number: 15 },
    headSha: head
  }))
  const stop = vi.fn()
  const remove = vi.fn()
  const context = {
    workspaces: { inspect: inspectWorkspace, removeWorktree: remove },
    sessions: { inspect: inspectSession, list: listSessions, stop },
    repositoryReviews: { inspect: inspectReview }
  }
  const read = () => {
    const current = db.getWorkstream(ws.projectKey, ws.id)
    if (!current) {
      throw new Error('Missing workstream')
    }
    return current
  }
  const reconcile = () => reconcileWorkstreamCompletion(context, db, read())
  const addTask = (done = true) => {
    const result = coordination.addTodo({
      projectKey: ws.projectKey,
      workstreamId: ws.id,
      text: 'Merge when green: service first, then web'
    })
    if (!result.ok) {
      throw new Error(result.reason)
    }
    if (done) {
      coordination.updateTodo({
        projectKey: ws.projectKey,
        workstreamId: ws.id,
        todoId: result.todo.id,
        state: 'done'
      })
    }
    return result.todo.id
  }
  return {
    ws,
    lifecycle,
    coordination,
    context,
    read,
    reconcile,
    addTask,
    inspectWorkspace,
    inspectSession,
    listSessions,
    inspectReview,
    stop,
    remove
  }
}

it('archives merged work, replaces a report older than completed tasks, and preserves files, agents and claims', async () => {
  const f = await setup()
  f.addTask()
  const before = f.read()
  const result = await f.reconcile()
  expect(result.workstream).toMatchObject({
    status: 'archived',
    summary: {
      stand: 'Completed: all tracked tasks are done.',
      next: 'No remaining tracked work.'
    },
    members: before.members,
    sessions: before.sessions,
    orchestratorSessionId: 'coordinator'
  })
  expect(result.workstream.activity.at(-1)?.payload?.previousSummary).toEqual(before.summary)
  expect(db.findWorkspaceHolder('worktree:web')).toBe(f.ws.id)
  expect(db.listScopeEvents(f.ws.projectKey).events).toEqual([])
  expect(f.stop).not.toHaveBeenCalled()
  expect(f.remove).not.toHaveBeenCalled()
  const revision = result.workstream.revision
  expect((await f.reconcile()).workstream.revision).toBe(revision)
})

it.each([0, 1000])(
  'preserves a final report made at or after the last task update (%i ms)',
  async (delay) => {
    const f = await setup(true)
    f.addTask()
    vi.advanceTimersByTime(delay)
    f.coordination.setSummary({
      projectKey: f.ws.projectKey,
      workstreamId: f.ws.id,
      stand: 'WRK2-8 is merged in both repos.',
      next: 'Pull both repos and restart the digest service to see it.',
      risks: 'Restart interrupts the running digest.',
      reason: 'final_report',
      actor: 'coordinator'
    })
    const summary = f.read().summary
    const result = await f.reconcile()
    expect(result.workstream.status).toBe('archived')
    expect(result.workstream.summary).toEqual(summary)
    expect(result.workstream.activity.at(-1)).toMatchObject({
      summary: 'Completed: all tracked tasks are done.',
      payload: { basis: 'tasks-done' }
    })
  }
)

it('preserves a report when merged reviews have no timestamp to prove it stale', async () => {
  const f = await setup()
  const summary = f.read().summary
  expect((await f.reconcile()).workstream).toMatchObject({ status: 'archived', summary })
})

it.each([false, true])(
  'accepts a merged local HEAD with no upstream (tasks: %s)',
  async (withTasks) => {
    const f = await setup()
    if (withTasks) {
      f.addTask()
    }
    const inspect = f.inspectWorkspace.getMockImplementation()
    if (!inspect) {
      throw new Error('Missing workspace inspector')
    }
    f.inspectWorkspace.mockImplementation(async (input) => ({
      ...(await inspect(input)),
      unpushedCommits: null
    }))
    expect((await f.reconcile()).workstream.status).toBe('archived')
  }
)

it('keeps delayed task and summary updates from reviving completed work', async () => {
  const f = await setup(true)
  const todoId = f.addTask()
  await f.reconcile()
  expect(
    f.coordination.updateTodo({
      projectKey: f.ws.projectKey,
      workstreamId: f.ws.id,
      todoId,
      state: 'open'
    })
  ).toMatchObject({ ok: false, code: 'not_active' })
  expect(
    f.coordination.setSummary({
      projectKey: f.ws.projectKey,
      workstreamId: f.ws.id,
      stand: 'Still building',
      next: 'Merge',
      reason: 'late_report',
      actor: 'coordinator'
    })
  ).toMatchObject({ ok: false, code: 'not_active' })
  expect(f.read()).toMatchObject({
    status: 'archived',
    summary: { reason: 'automatic_completion' },
    todos: [{ state: 'done' }]
  })
})

it('recognizes completed folder work from tasks, but never from an idle coordinator alone', async () => {
  const f = await setup(true)
  expect((await f.reconcile()).workstream.status).toBe('active')
  f.addTask()
  expect((await f.reconcile()).workstream).toMatchObject({
    status: 'archived',
    summary: { stand: 'Completed: all tracked tasks are done.' }
  })
})

it.each(['open', 'draft', 'closed', 'none', 'unknown'])(
  'does not hide a %s review even when all tasks are done',
  async (state) => {
    const f = await setup()
    f.addTask()
    f.inspectReview.mockImplementation(async () => {
      if (state === 'none' || state === 'unknown') {
        return { state }
      }
      if (state === 'open' || state === 'draft' || state === 'closed') {
        return {
          state,
          identity: { provider: 'github', repo: 'shop/web', number: 15 },
          headSha: 'a'.repeat(40)
        }
      }
      throw new Error('Unexpected review state')
    })
    expect((await f.reconcile()).workstream.status).toBe('active')
  }
)

it.each(['active', 'waiting', 'unavailable'])(
  'does not infer completion from a %s session',
  async (state) => {
    const f = await setup()
    f.inspectSession.mockImplementation(async () => {
      if (state === 'unavailable') {
        throw new Error('peer_offline')
      }
      if (state !== 'active' && state !== 'waiting') {
        throw new Error('Unexpected session state')
      }
      return {
        found: true,
        state,
        workspaceId: null,
        hostId: null,
        waitingReason: null
      }
    })
    expect((await f.reconcile()).workstream.status).toBe('active')
  }
)

it.each(['gone', 'unavailable', 'directory-failed', 'directory-full', 'live-worker'] as const)(
  'reconciles all six completed tasks with an idle coordinator and two closed workers: %s',
  async (evidence) => {
    const f = await setup()
    const current = f.read()
    await f.lifecycle.attachMember({
      projectKey: current.projectKey,
      workstreamId: current.id,
      expectedRevision: current.revision,
      workspaceId: 'worktree:service',
      repoId: 'service',
      hostId: 'local',
      label: 'Service',
      isFolder: false
    })
    for (let index = 0; index < 6; index += 1) {
      f.addTask()
    }
    const withWorkers = f.read()
    for (const member of withWorkers.members.filter((member) => !member.isFolder)) {
      withWorkers.sessions.push({
        sessionId: `worker-${member.memberKey}`,
        role: 'worker',
        memberKey: member.memberKey,
        hostId: 'local',
        agent: 'claude',
        model: null,
        startedAt: new Date(0).toISOString(),
        stoppedAt: null
      })
    }
    db.updateWorkstreamCas(withWorkers, withWorkers.revision)
    f.inspectReview.mockImplementation(async (input) => ({
      state: 'merged',
      identity: {
        provider: 'github',
        repo: `shop/${input.repoId}`,
        number: input.repoId === 'web' ? 24 : 22
      },
      headSha: 'a'.repeat(40)
    }))
    const inspect = f.inspectSession.getMockImplementation()
    if (!inspect) {
      throw new Error('Missing session inspector')
    }
    f.inspectSession.mockImplementation(async (input) => {
      if (input.sessionId === 'coordinator') {
        return inspect(input)
      }
      if (evidence === 'unavailable') {
        throw new Error('peer_offline')
      }
      return {
        found: false,
        state: 'missing',
        workspaceId: null,
        hostId: null,
        waitingReason: null
      }
    })
    const directoryWorker = {
      sessionId: 'unregistered-worker',
      workspaceId: 'worktree:web',
      workspaceName: 'Web',
      agent: 'claude',
      title: 'Build',
      state: 'active',
      unavailable: null
    } as const
    if (evidence === 'directory-failed') {
      f.listSessions.mockRejectedValue(new Error('peer_offline'))
    } else if (evidence === 'directory-full') {
      f.listSessions.mockResolvedValue({
        sessions: Array.from({ length: 200 }, (_, index) => ({
          ...directoryWorker,
          sessionId: `unrelated-${index}`,
          workspaceId: 'worktree:unrelated',
          state: 'idle'
        }))
      })
    } else if (evidence === 'live-worker') {
      f.listSessions.mockResolvedValue({ sessions: [directoryWorker] })
    }
    const result = await f.reconcile()
    expect(result.workstream.todos).toHaveLength(6)
    expect(result.workstream.todos.every((todo) => todo.state === 'done')).toBe(true)
    expect(result.progress.members.map((member) => member.review.state)).toEqual([
      'not-applicable',
      'merged',
      'merged'
    ])
    expect(result.progress.sessions.slice(0, 3).map((session) => session.state)).toEqual([
      'idle',
      evidence === 'unavailable' || evidence === 'directory-failed' ? 'unavailable' : 'missing',
      evidence === 'unavailable' || evidence === 'directory-failed' ? 'unavailable' : 'missing'
    ])
    expect(result.progress.agentsIdle).toBe(evidence === 'gone')
    expect(result.workstream.status).toBe(evidence === 'gone' ? 'archived' : 'active')
    expect(result.progress.completion?.basis ?? null).toBe(
      evidence === 'gone' ? 'tasks-done' : null
    )
  }
)

it('keeps unregistered live workers and failed directory reads from being mistaken for quiet work', async () => {
  const f = await setup()
  f.listSessions.mockResolvedValue({
    sessions: [
      {
        sessionId: 'worker',
        workspaceId: 'worktree:web',
        workspaceName: 'Web',
        agent: 'codex',
        title: 'Build',
        state: 'active',
        unavailable: null
      }
    ]
  })
  expect(await f.reconcile()).toMatchObject({
    workstream: { status: 'active' },
    progress: { agentsIdle: false }
  })
  f.listSessions.mockRejectedValue(new Error('peer_offline'))
  expect(await f.reconcile()).toMatchObject({
    workstream: { status: 'active' },
    progress: { agentsIdle: false }
  })
  expect(
    (
      await reconcileWorkstreamCompletion(
        { ...f.context, sessions: { inspect: f.inspectSession } },
        db,
        f.read()
      )
    ).workstream.status
  ).toBe('active')
})

it('reports an ended coordinator as quiet despite unfinished tasks and one unavailable member review', async () => {
  const f = await setup()
  const current = f.read()
  current.name = 'Bring today up to date'
  const coordinator = current.sessions[0]
  if (!coordinator) {
    throw new Error('Missing coordinator')
  }
  coordinator.stoppedAt = new Date().toISOString()
  db.updateWorkstreamCas(current, current.revision)
  await f.lifecycle.attachMember({
    projectKey: f.ws.projectKey,
    workstreamId: f.ws.id,
    expectedRevision: current.revision,
    workspaceId: 'worktree:service',
    repoId: 'service',
    hostId: 'local',
    label: 'Service',
    isFolder: false
  })
  f.addTask()
  f.addTask()
  const inProgress = f.addTask(false)
  f.coordination.updateTodo({
    projectKey: f.ws.projectKey,
    workstreamId: f.ws.id,
    todoId: inProgress,
    state: 'in-progress'
  })
  f.addTask(false)
  f.addTask(false)
  f.inspectReview.mockImplementation(async (input) =>
    input.repoId === 'service'
      ? {
          state: 'merged',
          identity: { provider: 'github', repo: 'shop/service', number: 13 },
          headSha: 'a'.repeat(40)
        }
      : { state: 'unknown' }
  )
  const result = await f.reconcile()
  expect(result.workstream.status).toBe('active')
  expect(result.workstream.todos.map((todo) => todo.state)).toEqual([
    'done',
    'done',
    'in-progress',
    'open',
    'open'
  ])
  expect(result.progress).toMatchObject({
    agentsIdle: true,
    completion: null,
    sessions: [{ sessionId: 'coordinator', state: 'ended' }],
    members: [
      { workspace: 'folder' },
      { review: { state: 'unavailable' } },
      { review: { state: 'merged', identity: { number: 13 } } }
    ]
  })
})

it('requires fresh matching review HEAD, known local members, and completed tasks', async () => {
  const f = await setup()
  const taskId = f.addTask(false)
  expect((await f.reconcile()).workstream.status).toBe('active')
  f.coordination.updateTodo({
    projectKey: f.ws.projectKey,
    workstreamId: f.ws.id,
    todoId: taskId,
    state: 'done'
  })
  f.inspectReview.mockResolvedValue({
    state: 'merged',
    identity: { provider: 'github', repo: 'shop/web', number: 15 },
    headSha: 'b'.repeat(40)
  })
  expect((await f.reconcile()).workstream.status).toBe('active')
  f.inspectReview.mockRejectedValue(new Error('scope_denied'))
  expect((await f.reconcile()).workstream.status).toBe('active')
  f.inspectReview.mockResolvedValue({
    state: 'merged',
    identity: { provider: 'github', repo: 'shop/web', number: 15 },
    headSha: 'a'.repeat(40)
  })
  const current = f.read()
  const remote = current.members[1]
  if (!remote) {
    throw new Error('Missing web member')
  }
  remote.hostId = 'ssh:builder'
  db.updateWorkstreamCas(current, current.revision)
  expect((await f.reconcile()).workstream.status).toBe('active')
})

it.each([{ dirty: true }, { unpushedCommits: 1 }, { reachable: false }, { exists: false }])(
  'does not hide unfinished or unknown workspace evidence: %j',
  async (changed) => {
    const f = await setup()
    const inspect = f.inspectWorkspace.getMockImplementation()
    if (!inspect) {
      throw new Error('Missing workspace inspector')
    }
    f.inspectWorkspace.mockImplementation(async (input) => ({
      ...(await inspect(input)),
      ...(input.workspaceId === 'worktree:web' ? changed : {})
    }))
    expect((await f.reconcile()).workstream.status).toBe('active')
  }
)

it('does not archive across a concurrent task edit, pending decision, or active consumer lease', async () => {
  const f = await setup()
  f.inspectReview.mockImplementationOnce(async () => {
    f.addTask(false)
    return {
      state: 'merged',
      identity: { provider: 'github', repo: 'shop/web', number: 15 },
      headSha: 'a'.repeat(40)
    }
  })
  expect((await f.reconcile()).workstream.status).toBe('active')
  const task = f.read().todos[0]
  if (!task) {
    throw new Error('Missing task')
  }
  f.coordination.updateTodo({
    projectKey: f.ws.projectKey,
    workstreamId: f.ws.id,
    todoId: task.id,
    state: 'done'
  })
  const decisions = new WorkstreamDecisions(db, {})
  const requested = await decisions.requestDecision({
    operationId: 'question',
    projectKey: f.ws.projectKey,
    workstreamId: f.ws.id,
    question: 'Ship it?',
    requestedBy: 'worker'
  })
  expect((await f.reconcile()).workstream.status).toBe('active')
  if (!requested.ok) {
    throw new Error(requested.reason)
  }
  decisions.settleDecision({
    projectKey: f.ws.projectKey,
    workstreamId: f.ws.id,
    decisionId: requested.decision.id,
    actor: 'owner',
    role: 'owner',
    text: 'Yes'
  })
  const current = f.read()
  const leased = await acquireScopeLease(
    db,
    f.lifecycle,
    undefined,
    Date.now,
    current.projectKey,
    'quirky.pipelines',
    {
      operationId: 'lease',
      mode: 'attach',
      scopeId: current.id,
      expectedEpoch: current.lifecycleEpoch,
      expectedMembershipRevision: current.membershipRevision
    }
  )
  expect(leased.status).toBe('acquired')
  expect((await f.reconcile()).workstream.status).toBe('active')
})

it.each([false, true])(
  'keeps completed work active until a refused answer delivery succeeds (folder only: %s)',
  async (folderOnly) => {
    const f = await setup(folderOnly)
    f.addTask()
    const send = vi.fn<Context['sessions']['send']>(async () => ({
      status: 'refused',
      code: 'peer_offline',
      reason: 'Host is offline'
    }))
    const decisions = new WorkstreamDecisions(db, { sessions: { send } })
    const requested = await decisions.requestDecision({
      operationId: 'final-question',
      projectKey: f.ws.projectKey,
      workstreamId: f.ws.id,
      question: 'Generate last week before reporting back?',
      requestedBy: 'coordinator'
    })
    if (!requested.ok) {
      throw new Error(requested.reason)
    }
    expect(
      await decisions.settleDecision({
        projectKey: f.ws.projectKey,
        workstreamId: f.ws.id,
        decisionId: requested.decision.id,
        actor: 'owner',
        role: 'owner',
        text: 'Yes'
      })
    ).toMatchObject({ ok: true, decision: { state: 'settled' } })
    const pending = await f.reconcile()
    expect(pending.progress.completion).not.toBeNull()
    expect(pending.workstream.status).toBe('active')
    await decisions.deliverSettlements(f.ws.projectKey)
    expect((await f.reconcile()).workstream.status).toBe('active')
    send.mockResolvedValue({ status: 'sent' })
    await decisions.deliverSettlements(f.ws.projectKey)
    expect(send).toHaveBeenCalledTimes(3)
    expect(send.mock.calls[2]?.[0]).toEqual(send.mock.calls[0]?.[0])
    expect((await f.reconcile()).workstream.status).toBe('archived')
  }
)

it('does not immediately rearchive an explicit reopen until tracked work changes', async () => {
  const f = await setup(true)
  const todoId = f.addTask()
  await f.reconcile()
  expect(
    (await f.lifecycle.reopen({ projectKey: f.ws.projectKey, workstreamId: f.ws.id })).ok
  ).toBe(true)
  expect((await f.reconcile()).workstream).toMatchObject({
    status: 'active',
    orchestratorSessionId: 'coordinator',
    summary: { reason: 'owner_reopened' }
  })
  f.coordination.updateTodo({
    projectKey: f.ws.projectKey,
    workstreamId: f.ws.id,
    todoId,
    state: 'open'
  })
  expect((await f.reconcile()).workstream.status).toBe('active')
  vi.advanceTimersByTime(1000)
  f.coordination.updateTodo({
    projectKey: f.ws.projectKey,
    workstreamId: f.ws.id,
    todoId,
    state: 'done'
  })
  expect((await f.reconcile()).workstream.status).toBe('archived')
})

it('withdraws an approval requested while completion was being recognized', async () => {
  const f = await setup()
  const withdraw = vi.fn<Context['ownerApprovals']['withdraw']>(async () => ({ withdrawn: true }))
  const decisions = new WorkstreamDecisions(db, {
    ownerApprovals: {
      submit: async (input) => {
        await f.reconcile()
        return { status: 'pending', approvalId: 'approval', correlationId: input.correlationId }
      },
      withdraw,
      changes: async () => ({ items: [], cursor: null })
    }
  })
  const request = () =>
    decisions.requestDecision({
      operationId: 'racing-decision',
      projectKey: f.ws.projectKey,
      workstreamId: f.ws.id,
      question: 'Ship it?',
      requestedBy: 'coordinator'
    })
  const result = await request()
  expect(result).toMatchObject({ ok: false, code: 'not_active' })
  expect(withdraw).toHaveBeenCalledOnce()
  expect(f.read()).toMatchObject({ status: 'archived', decisions: [] })
  expect(await request()).toEqual(result)
})

it('refuses a scope lease that finishes acquiring after automatic completion', async () => {
  const f = await setup()
  const current = f.read()
  const release = vi.fn<Context['executionLeases']['release']>(async () => ({ released: true }))
  const result = await acquireScopeLease(
    db,
    f.lifecycle,
    {
      acquire: async (input) => {
        await f.reconcile()
        return {
          status: 'acquired',
          lease: {
            leaseId: input.leaseId,
            projectKey: input.projectKey,
            active: true,
            allowedWorkspaceIds: input.allowedWorkspaceIds,
            maxConcurrentWorkers: input.maxConcurrentWorkers,
            activeWorkers: 0,
            allowExpansion: false,
            expiresAt: Date.now() + 60_000
          }
        }
      },
      release,
      status: async () => ({ lease: null }),
      update: async () => ({ status: 'refused', code: 'not_found', reason: 'Not found' })
    },
    Date.now,
    current.projectKey,
    'quirky.pipelines',
    {
      operationId: 'racing-lease',
      mode: 'attach',
      scopeId: current.id,
      expectedEpoch: current.lifecycleEpoch,
      expectedMembershipRevision: current.membershipRevision
    }
  )
  expect(result).toMatchObject({ status: 'refused', code: 'scope_inactive' })
  expect(release).toHaveBeenCalledOnce()
  expect(db.getActiveLeaseForScope(current.id, Date.now())).toBeNull()
})

it('keeps overview reads off live checks and picks up detail reconciliation on Refresh', async () => {
  const f = await setup()
  f.addTask()
  const services = {
    db,
    lifecycle: f.lifecycle,
    coordination: f.coordination,
    decisions: new WorkstreamDecisions(db, {}),
    closer: new WorkstreamClose(db, {})
  }
  // SAFETY: panel and tool reads only use the progress ports provided by this fixture.
  const context = f.context as unknown as Context
  const input = { projectKey: f.ws.projectKey, view: 'overview', includeArchived: true }
  expect(await handlePanelRead(context, input, services, async () => {})).toMatchObject({
    active: [{ id: f.ws.id, status: 'active' }],
    archived: []
  })
  expect(f.inspectWorkspace).not.toHaveBeenCalled()
  expect(f.inspectReview).not.toHaveBeenCalled()
  expect(f.inspectSession).not.toHaveBeenCalled()
  expect(f.listSessions).not.toHaveBeenCalled()
  expect(
    await handlePanelRead(
      context,
      { ...input, view: 'detail', workstreamId: f.ws.id },
      services,
      async () => {}
    )
  ).toMatchObject({
    workstream: { id: f.ws.id, status: 'archived' }
  })
  expect(await handlePanelRead(context, input, services, async () => {})).toMatchObject({
    active: [],
    archived: [{ id: f.ws.id, status: 'archived' }]
  })
  expect(
    await dispatchWorkstreamTool(
      context,
      { method: 'call', projectKey: f.ws.projectKey, name: 'workstreams_list' },
      services,
      async () => {}
    )
  ).toMatchObject({ ok: true, value: [] })
  expect(
    await dispatchWorkstreamTool(
      context,
      {
        method: 'call',
        projectKey: f.ws.projectKey,
        name: 'workstreams_show',
        input: { id: f.ws.id }
      },
      services,
      async () => {}
    )
  ).toMatchObject({
    ok: true,
    value: { status: 'archived', summary: { stand: 'Completed: all tracked tasks are done.' } }
  })
})
