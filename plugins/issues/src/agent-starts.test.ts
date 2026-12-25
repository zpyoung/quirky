import type { SessionsContext, WorkspacesContext } from '@quirky/plugin-sdk'
import { describe, expect, it, vi } from 'vitest'
import { pendingAgentStarts, uncertainStartRequest } from './agent-start-records'
import { releaseAgentStart, startAgent } from './agent-starts'
import { buildIssueStartPrompt } from './issue-start-prompt'
import { IssueStore } from './issue-store'
import { fixtureCatalog, HUMAN, memoryStore, QUIRKY_KEY } from './issues-fixtures'
import { IssuesService } from './issues-service'
import { digest } from './profile.mjs'
import { refreshSessions, withLiveMarker, withLiveMarkers, withRowMarkers } from './live-markers'

const unused = () => Promise.reject(new Error('unused'))

function fakeHost() {
  const launch = vi.fn<SessionsContext['launch']>(async () => ({
    status: 'started',
    sessionId: 'session-1',
    surface: 'terminal',
    agent: 'claude',
    model: null,
    startedAt: '2026-12-21T00:00:00.000Z'
  }))
  const send = vi.fn<SessionsContext['send']>(async () => ({ status: 'sent' }))
  const inspect = vi.fn<SessionsContext['inspect']>(unused)
  const createWorktree = vi.fn<WorkspacesContext['createWorktree']>(async (input) => ({
    status: 'created',
    workspaceId: `${input.repoId}::/work/${input.branch}`,
    hostId: 'local',
    branch: input.branch,
    path: `/work/${input.branch}`
  }))
  const list = vi.fn<SessionsContext['list']>(async () => ({
    sessions: [
      {
        sessionId: 'open-1',
        workspaceId: 'repo-quirky::/work/quirky',
        workspaceName: 'quirky',
        agent: 'codex',
        title: 'Codex',
        state: 'idle',
        unavailable: null
      }
    ]
  }))
  const sessions: SessionsContext = {
    launch,
    send,
    inspect,
    stop: unused,
    setTitle: unused,
    startChat: unused,
    readChat: unused,
    readReply: unused,
    continueChat: unused,
    accessSupport: unused,
    receipt: unused,
    draftLoop: unused,
    loopStart: unused,
    agents: async () => ({ agents: [{ id: 'claude', label: 'Claude', isDefault: true }] }),
    list
  }
  const workspaces: WorkspacesContext = {
    createWorktree,
    removeWorktree: unused,
    createFolder: unused,
    deleteFolder: unused,
    inspect: unused,
    readFile: unused,
    writeFile: unused,
    copyFile: unused,
    createBareWorktree: unused,
    discardPreview: unused,
    discardWorktree: unused
  }
  const contracts = { sessions: 1, 'sessions.directory': 1, workspaces: 1 }
  return {
    context: { sessions, workspaces, contracts },
    launch,
    send,
    inspect,
    list,
    createWorktree
  }
}

async function setup(projectKey = QUIRKY_KEY) {
  const store = new IssueStore(memoryStore(), () => {})
  const catalog = fixtureCatalog()
  const service = new IssuesService({
    db: store,
    catalog: () => catalog,
    approved: () => new Set([projectKey])
  })
  const created = await service.create(
    { target: { project: projectKey }, title: 'Lock leak', kind: 'bug', status: 'todo' },
    HUMAN
  )
  if (created.kind !== 'created') {
    throw new Error('Expected an issue')
  }
  const { uid, id, revision } = created.issue
  const request = { projectKey, uid, revision, operationId: 'op-1', prompt: 'Fix it' }
  return { store, catalog, service, id, request }
}

describe('agent starts', () => {
  it.each([
    { mode: 'worktree', extra: {}, key: QUIRKY_KEY, worktrees: 1, launches: 1, sends: 0 },
    { mode: 'folder', extra: {}, key: 'folder:f-notes', worktrees: 0, launches: 1, sends: 0 },
    {
      mode: 'session',
      extra: { sessionId: 'open-1' },
      key: QUIRKY_KEY,
      worktrees: 0,
      launches: 0,
      sends: 1
    }
  ])('keeps a rewritten $mode prompt bound to its issue and starts exactly once', async (row) => {
    const host = fakeHost()
    const { store, catalog, service, id, request } = await setup(row.key)
    const input = { ...request, mode: row.mode, ...row.extra }

    const first = await startAgent(store, host.context, catalog, input)
    const again = await startAgent(store, host.context, catalog, input)

    expect(first.status).toBe('applied')
    expect(again.status).toBe('applied')
    expect(host.createWorktree).toHaveBeenCalledTimes(row.worktrees)
    expect(host.launch).toHaveBeenCalledTimes(row.launches)
    expect(host.send).toHaveBeenCalledTimes(row.sends)
    const dispatched = row.sends ? host.send.mock.calls[0]?.[0] : host.launch.mock.calls[0]?.[0]
    expect(dispatched?.prompt).toContain("Quirky's built-in Issues plugin (quirky.issues)")
    expect(dispatched?.prompt).toContain(`Issue: ${id}\nProject: ${row.key}`)
    expect(dispatched?.prompt).toContain(
      `quirky plugin tools quirky.issues --project '${row.key}' --json`
    )
    expect(dispatched?.prompt).toContain(
      `quirky plugin call quirky.issues show --project '${row.key}' --input '${JSON.stringify({ id })}' --json`
    )
    expect(dispatched?.prompt).toContain('current revision as ifRevision')
    expect(dispatched?.prompt).toContain(
      "Do not inspect the user's browser, open tabs or other accounts"
    )
    expect(dispatched?.prompt).toContain('do not search another tracker or bypass project access')
    expect(dispatched?.prompt).toMatch(/Owner's instructions:\nFix it$/)
    if (row.launches) {
      // Left out so the host picks chat or terminal from the owner's default.
      expect(host.launch.mock.calls[0]?.[0]).not.toHaveProperty('interactive')
    }
    const { issue } = await service.get({ id })
    expect(issue.status).toBe('in_progress')
    expect(issue.linkedWork.filter((work) => work.kind === 'session')).toHaveLength(1)
  })

  it('refuses an oversized combined prompt without starting work or keeping a reservation', async () => {
    const host = fakeHost()
    const { store, catalog, service, id, request } = await setup()

    const result = await startAgent(store, host.context, catalog, {
      ...request,
      mode: 'worktree',
      prompt: 'x'.repeat(65_536)
    })

    expect(result).toMatchObject({ status: 'refused', code: 'invalid_argument' })
    expect(host.createWorktree).not.toHaveBeenCalled()
    expect(host.launch).not.toHaveBeenCalled()
    expect(host.send).not.toHaveBeenCalled()
    expect((await service.get({ id })).issue.status).toBe('todo')
    await expect(service.reserveStart({ id }, HUMAN)).resolves.toHaveProperty('reservationId')
  })

  it.each(
    (['folder', 'session'] as const).flatMap((mode) => [64, 65_536].map((size) => ({ mode, size })))
  )(
    'reconciles a legacy $mode prompt of $size characters without freeing its reservation',
    async ({ mode, size }) => {
      const host = fakeHost()
      const { store, catalog, service, id, request } = await setup('folder:f-notes')
      const input = { ...request, mode, sessionId: 'open-1', prompt: 'x'.repeat(size) }
      const { reservationId } = await service.reserveStart({ id }, HUMAN)
      store
        .connection()
        .prepare(
          `INSERT INTO agent_starts
             (project_key, operation, digest, issue_uid, request, status, attempt, reservation,
              agent, workspace_id, updated_at)
           VALUES (?,?,?,?,?,'uncertain',1,?,'codex','f-notes',?)`
        )
        .run(
          request.projectKey,
          request.operationId,
          digest(JSON.stringify(['agent', request.projectKey, request.operationId])),
          request.uid,
          JSON.stringify(input),
          reservationId,
          Date.now()
        )
      host.launch.mockRejectedValueOnce(new Error('reply lost'))
      host.send.mockRejectedValueOnce(new Error('reply lost'))

      expect((await startAgent(store, host.context, catalog, input)).status).toBe('uncertain')
      await expect(service.reserveStart({ id }, HUMAN)).rejects.toMatchObject({
        details: { reason: 'start_in_progress' }
      })
      expect((await startAgent(store, host.context, catalog, input)).status).toBe('applied')
      const calls = mode === 'session' ? host.send.mock.calls : host.launch.mock.calls
      expect(calls).toHaveLength(2)
      expect(calls[0]?.[0].prompt).toBe(input.prompt)
      expect(calls[1]?.[0]).toEqual(calls[0]?.[0])
      expect(host.createWorktree).not.toHaveBeenCalled()
      store.close()
    }
  )

  it('replays the saved prompt after a lost launch and an issue prefix change', async () => {
    const host = fakeHost()
    const { store, catalog, service, id, request } = await setup()
    host.launch.mockRejectedValueOnce(new Error('reply lost'))
    const input = { ...request, mode: 'worktree' }

    expect((await startAgent(store, host.context, catalog, input)).status).toBe('uncertain')
    const pending = pendingAgentStarts(store.connection(), QUIRKY_KEY)
    expect(pending).toHaveLength(1)
    const retry = uncertainStartRequest(store.connection(), QUIRKY_KEY, pending[0]?.digest ?? '')
    expect(retry).toEqual(input)
    await expect(service.reserveStart({ id }, HUMAN)).rejects.toMatchObject({
      message:
        "The last start of this issue isn't confirmed yet. Press Check outcome in Reviews, or release the issue there if no agent is running.",
      details: { reason: 'start_in_progress' }
    })
    await service.setSettings({ projectKey: QUIRKY_KEY, prefix: 'QK' }, HUMAN)
    expect((await service.get({ id })).issue.id).toBe('QK-1')

    expect((await startAgent(store, host.context, catalog, retry)).status).toBe('applied')
    expect(host.createWorktree).toHaveBeenCalledTimes(1)
    const [lost, retried] = host.launch.mock.calls
    expect(retried?.[0].operationId).toBe(lost?.[0].operationId)
    expect(retried?.[0].prompt).toBe(lost?.[0].prompt)
  })

  it('frees the issue after a refused launch and reuses the worktree next time', async () => {
    const host = fakeHost()
    const { store, catalog, service, id, request } = await setup()
    host.launch.mockResolvedValueOnce({
      status: 'refused',
      code: 'agent_unavailable',
      reason: 'Not installed'
    })

    const refusal = await startAgent(store, host.context, catalog, {
      ...request,
      mode: 'worktree'
    })

    expect(refusal).toMatchObject({ status: 'refused', code: 'agent_unavailable' })
    expect(refusal).toHaveProperty('reason', expect.stringContaining('worktree'))
    const { reservationId } = await service.reserveStart({ id }, HUMAN)
    await service.releaseStart({ reservationId })

    const worktreeId = host.launch.mock.calls[0]?.[0].workspaceId ?? ''
    catalog.worktrees.push({ ...catalog.worktrees[0], id: worktreeId })
    const next = await startAgent(store, host.context, catalog, {
      ...request,
      operationId: 'op-2',
      mode: 'worktree'
    })

    expect(next.status).toBe('applied')
    expect(host.createWorktree).toHaveBeenCalledTimes(1)
  })

  it('uses new host ids after a refusal, and the same ones while the outcome is unknown', async () => {
    const host = fakeHost()
    const { store, catalog, request } = await setup()
    host.createWorktree.mockResolvedValueOnce({
      status: 'refused',
      code: 'branch_exists',
      reason: 'Branch taken'
    })
    host.createWorktree.mockRejectedValueOnce(new Error('reply lost'))
    const start = (name: string) =>
      startAgent(store, host.context, catalog, { ...request, mode: 'worktree', name })

    expect((await start('taken')).status).toBe('refused')
    expect((await start('fresh')).status).toBe('uncertain')
    expect((await start('fresh')).status).toBe('applied')

    const [refusedCall, lost, retried] = host.createWorktree.mock.calls.map((call) => call[0])
    expect(lost?.operationId).not.toBe(refusedCall?.operationId)
    expect(retried).toEqual(lost)
    expect(retried?.branch).toBe('fresh')
  })

  it('applies a start whose prompt never arrived, and says so again on replay', async () => {
    const host = fakeHost()
    const { store, catalog, service, id, request } = await setup()
    host.launch.mockResolvedValueOnce({
      status: 'started',
      sessionId: 'session-1',
      surface: 'chat',
      agent: 'claude',
      model: null,
      startedAt: '2026-12-21T00:00:00.000Z',
      promptDelivered: false
    })
    const input = { ...request, mode: 'worktree' }

    const first = await startAgent(store, host.context, catalog, input)
    const replay = await startAgent(store, host.context, catalog, input)

    const notice = expect.stringContaining('did not receive the prompt')
    expect(first).toMatchObject({ status: 'applied', notice })
    expect(replay).toMatchObject({ status: 'applied', notice })
    const { issue } = await service.get({ id })
    expect(issue.linkedWork.some((work) => work.kind === 'session')).toBe(true)
  })

  it('lets the owner release an unconfirmed start, but not while it runs', async () => {
    const host = fakeHost()
    const { store, catalog, service, id, request } = await setup()
    const input = { ...request, mode: 'worktree' }
    host.launch.mockImplementationOnce(async () => {
      expect(() => releaseAgentStart(store, input)).toThrow('still running')
      throw new Error('reply lost')
    })
    await startAgent(store, host.context, catalog, input)

    expect(releaseAgentStart(store, input)).toMatchObject({ code: 'canceled' })

    expect(await startAgent(store, host.context, catalog, input)).toMatchObject({
      status: 'refused',
      code: 'canceled'
    })
    expect(host.launch).toHaveBeenCalledTimes(1)
    const { activity } = await service.get({ id })
    expect(activity.at(-1)?.body).toContain('no agent is running')
    const { issue } = await service.get({ id })
    expect(buildIssueStartPrompt(issue, activity)).not.toContain('no agent is running')
    await expect(service.reserveStart({ id }, HUMAN)).resolves.toHaveProperty('reservationId')
  })

  it.each([QUIRKY_KEY, 'folder:f-notes'])(
    'shows a trust wait and its resolution in detail and inbox markers for %s',
    async (projectKey) => {
      const host = fakeHost()
      const { store, catalog, service, id, request } = await setup(projectKey)
      await startAgent(store, host.context, catalog, {
        ...request,
        mode: projectKey.startsWith('folder:') ? 'folder' : 'worktree',
        agent: 'codex'
      })
      const { issue } = await service.get({ id })
      const revision = store.revision()
      const session = {
        sessionId: 'session-1',
        workspaceId: 'remote-workspace',
        workspaceName: 'Issue work',
        agent: 'codex',
        title: 'Codex',
        state: 'waiting' as const,
        unavailable: 'The agent is waiting for permission.'
      }
      host.list.mockResolvedValue({ sessions: [session] })
      const markers = () => withLiveMarkers(store.connection(), host.context, [issue])

      expect((await markers())[0].live).toEqual({
        kind: 'agent',
        agent: 'codex',
        state: 'waiting'
      })
      const rows = await withRowMarkers(store.connection(), host.context, [{ uid: issue.uid }])
      expect(rows[0].live).toEqual({ kind: 'agent', agent: 'codex', state: 'waiting' })

      host.list.mockResolvedValue({
        sessions: [{ ...session, state: 'active', unavailable: null }]
      })
      expect((await markers())[0].live).toEqual({ kind: 'agent', agent: 'codex', state: 'active' })
      host.list.mockRejectedValueOnce(new Error('peer offline'))
      expect((await markers())[0].live).toEqual({ kind: 'agent', agent: 'codex', state: 'unknown' })
      host.list.mockResolvedValue({ sessions: [] })
      expect((await markers())[0].live).toEqual({ kind: 'agent', agent: 'codex', state: 'unknown' })
      expect(store.revision()).toBe(revision)
      store.close()
    }
  )

  it('uses one directory read for a page and works without the directory on older hosts', async () => {
    const host = fakeHost()
    const { store, catalog, service, id, request } = await setup()
    await startAgent(store, host.context, catalog, {
      ...request,
      mode: 'session',
      sessionId: 'open-1'
    })
    const { issue } = await service.get({ id })
    host.list.mockClear()
    const marked = await withLiveMarkers(store.connection(), host.context, [issue, issue])
    expect(marked.map((row) => row.live)).toEqual([
      { kind: 'agent', agent: 'codex', state: 'idle' },
      { kind: 'agent', agent: 'codex', state: 'idle' }
    ])
    expect(host.list).toHaveBeenCalledTimes(1)
    host.list.mockClear()
    const legacy = { ...host.context, contracts: { sessions: 1 } }
    expect((await withLiveMarkers(store.connection(), legacy, [issue]))[0].live).toEqual({
      kind: 'agent',
      agent: 'codex',
      state: 'unknown'
    })
    expect(host.list).not.toHaveBeenCalled()
    store.close()
  })

  it('clears the marker when the session ends, and not when it sleeps or the host fails to answer', async () => {
    const host = fakeHost()
    const { store, catalog, service, id, request } = await setup()
    await startAgent(store, host.context, catalog, { ...request, mode: 'worktree' })
    const marker = async () =>
      withLiveMarker(store.connection(), (await service.get({ id })).issue).live

    expect(await marker()).toEqual({ kind: 'agent', agent: 'claude', state: 'unknown' })
    host.inspect.mockRejectedValueOnce(new Error('offline'))
    expect(await refreshSessions(store, host.context, QUIRKY_KEY)).toBe(1)
    expect(await marker()).toEqual({ kind: 'agent', agent: 'claude', state: 'unknown' })

    const ended = {
      found: true,
      state: 'ended' as const,
      workspaceId: null,
      hostId: null,
      waitingReason: null
    }
    host.inspect.mockResolvedValueOnce({ ...ended, asleep: true })
    await refreshSessions(store, host.context, QUIRKY_KEY)
    expect(await marker()).toEqual({ kind: 'agent', agent: 'claude', state: 'unknown' })

    host.inspect.mockResolvedValueOnce(ended)
    await refreshSessions(store, host.context, QUIRKY_KEY)
    expect(await marker()).toBeNull()
  })
})
