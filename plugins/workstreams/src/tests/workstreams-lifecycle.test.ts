import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@quirky/plugin-sdk'
import { WorkstreamClose } from '../domain/workstream-close'
import { WorkstreamCoordination } from '../domain/workstream-coordination'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { WorkstreamsDb } from '../store/workstreams-db'

function createFakeHostPorts() {
  const files = new Map<string, string>()
  const folders = new Set<string>()
  const branches = new Set<string>(['ws/multi-repo'])
  const worktreeOperations = new Map<string, { repoId: string; branch: string }>()
  const workspaces: Context['workspaces'] = {
    async createFolder(_input) {
      // the host keeps one folder root per plugin, whatever the project.
      if (folders.has(_input.name)) {
        return {
          status: 'refused',
          code: 'already_exists',
          reason: `Folder ${_input.name} already exists.`
        }
      }
      folders.add(_input.name)
      const wsId = `quirky.workstreams:folder:${_input.name}`
      const createdFiles: string[] = []
      for (const f of _input.seedFiles ?? []) {
        const key = `${wsId}::${f.relativePath}`
        if (!files.has(key)) {
          files.set(key, f.content)
          createdFiles.push(f.relativePath)
        }
      }
      return {
        status: 'created',
        workspaceId: wsId,
        hostId: 'local',
        path: `/home/${_input.name}`,
        createdFiles
      }
    },
    async deleteFolder() {
      return { status: 'deleted' }
    },
    async createWorktree(input) {
      // the host remembers what each operation id created, and refuses to reuse one for another worktree.
      const recorded = worktreeOperations.get(input.operationId)
      if (recorded && (recorded.repoId !== input.repoId || recorded.branch !== input.branch)) {
        return { status: 'refused', code: 'creation_failed', reason: 'Operation id already used.' }
      }
      if (!recorded && branches.has(input.branch)) {
        return { status: 'refused', code: 'branch_exists', reason: `Branch ${input.branch} exists` }
      }
      worktreeOperations.set(input.operationId, { repoId: input.repoId, branch: input.branch })
      branches.add(input.branch)
      return {
        status: 'created',
        workspaceId: `worktree:${input.repoId}:${input.branch}`,
        hostId: input.hostId ?? 'local',
        branch: input.branch,
        path: `/wt/${input.repoId}/${input.branch}`
      }
    },
    async removeWorktree() {
      return { status: 'removed' }
    },
    async inspect(input) {
      return {
        exists: true,
        kind: input.workspaceId.includes('folder') ? 'folder' : 'git',
        reachable: true,
        branch: 'ws/multi-repo-2',
        headOid: 'a'.repeat(40),
        dirty: false,
        dirtyPaths: [],
        unpushedCommits: 0,
        merged: true,
        activeSessions: 0
      }
    },
    async readFile(input) {
      const content = files.get(`${input.workspaceId}::${input.relativePath}`)
      return content === undefined
        ? { found: false }
        : { found: true, content, sha256: '1'.repeat(64) }
    },
    async writeFile(input) {
      files.set(`${input.workspaceId}::${input.relativePath}`, input.content)
      return { status: 'written', sha256: '2'.repeat(64) }
    },
    async copyFile(input) {
      const content = files.get(`${input.fromWorkspaceId}::${input.fromRelativePath}`)
      if (content === undefined) {
        return { status: 'refused', code: 'not_found', reason: 'missing' }
      }
      files.set(`${input.toWorkspaceId}::${input.toRelativePath}`, content)
      return { status: 'copied', bytes: content.length, sha256: '3'.repeat(64) }
    },
    createBareWorktree: vi.fn(),
    discardPreview: vi.fn(),
    discardWorktree: vi.fn()
  }
  return { files, workspaces }
}

function sessionPorts(launch: Context['sessions']['launch']): Context['sessions'] {
  return {
    launch,
    stop: vi.fn(),
    inspect: vi.fn(),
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
    list: vi.fn(),
    send: vi.fn()
  }
}

const startedOrchestrator = {
  status: 'started',
  sessionId: 'session-orchestrator',
  surface: 'chat',
  agent: 'claude',
  model: null,
  startedAt: '2026-12-22T00:00:00.000Z'
} as const

describe('Workstream lifecycle, multi-repo/remote membership, archive search, and reopen', () => {
  it('launches an orchestrator by default, persists its session, and does not launch again on retry', async () => {
    const db = new WorkstreamsDb(':memory:')
    const { workspaces } = createFakeHostPorts()
    const launch = vi.fn<Context['sessions']['launch']>(async () => ({
      status: 'started',
      sessionId: 'session-orchestrator',
      surface: 'chat',
      agent: 'claude',
      model: null,
      startedAt: '2026-12-22T00:00:00.000Z'
    }))
    const sessions = sessionPorts(launch)
    const lifecycle = new WorkstreamLifecycle(db, { workspaces, sessions })
    const input = {
      operationId: 'create-with-agent',
      projectKey: 'folder:p1',
      name: 'Fix checkout',
      goal: 'Resolve checkout failures',
      tracker: {
        namespace: 'quirky.issues',
        projectKey: 'folder:p1',
        uid: 'issue-1',
        id: 'QRK-42',
        revision: 1
      }
    }

    try {
      const created = await lifecycle.create(input)
      expect(created.status).toBe('created')
      if (created.status !== 'created') {
        throw new Error(created.reason)
      }
      await lifecycle.whenIdle()
      const ws = db.getWorkstream(input.projectKey, created.workstream.id)!
      expect(launch).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          projectKey: input.projectKey,
          workspaceId: ws.homeWorkspaceId,
          agent: ws.orchestratorAgent,
          prompt: input.goal,
          systemPrompt: expect.stringContaining(ws.id)
        })
      )
      const preamble = launch.mock.calls[0]?.[0].systemPrompt
      expect(preamble).toContain('quirky.issues QRK-42, project folder:p1')
      expect(preamble).toContain('Read the full issue')
      expect(preamble).toContain('update the issue to done using its current revision')
      expect(ws.orchestratorSessionId).toBe('session-orchestrator')
      expect(ws.sessions).toEqual([
        expect.objectContaining({
          sessionId: ws.orchestratorSessionId,
          role: 'orchestrator',
          memberKey: ws.members[0]?.memberKey
        })
      ])
      expect(db.getWorkstream(input.projectKey, ws.id)).toEqual(ws)
      expect(await lifecycle.create(input)).toEqual(created)
      expect(launch).toHaveBeenCalledTimes(1)

      const optedOut = await lifecycle.create({
        ...input,
        operationId: 'create-without-agent',
        launchOrchestrator: false
      })
      expect(optedOut).toMatchObject({
        status: 'created',
        workstream: { orchestratorSessionId: null, sessions: [] }
      })
      expect(launch).toHaveBeenCalledTimes(1)
    } finally {
      await lifecycle.whenIdle()
      db.close()
    }
  })

  it.each(['delivered', 'undelivered'] as const)(
    'preserves the creation receipt and edits when a slow launch finishes %s',
    async (delivery) => {
      const db = new WorkstreamsDb(':memory:')
      const { workspaces } = createFakeHostPorts()
      const pending = Promise.withResolvers<Awaited<ReturnType<Context['sessions']['launch']>>>()
      const launch = vi.fn<Context['sessions']['launch']>(() => pending.promise)
      const sessions = sessionPorts(launch)
      const lifecycle = new WorkstreamLifecycle(db, { workspaces, sessions })
      const coordination = new WorkstreamCoordination(db, {})
      const input = { operationId: 'slow-create', projectKey: 'folder:p1', name: 'Slow startup' }

      try {
        const created = await lifecycle.create(input)
        expect(created.status).toBe('created')
        if (created.status !== 'created') {
          throw new Error(created.reason)
        }
        expect(created.workstream.orchestratorSessionId).toBeNull()
        expect(db.getReceipt(input.projectKey, input.operationId)?.result).toEqual(created)
        expect(db.listWorkstreams(input.projectKey)).toEqual([created.workstream])
        expect(await lifecycle.create(input)).toEqual(created)
        expect(launch).toHaveBeenCalledTimes(1)
        coordination.addTodo({
          projectKey: input.projectKey,
          workstreamId: created.workstream.id,
          text: 'Keep working while the orchestrator starts'
        })

        pending.resolve(
          delivery === 'undelivered'
            ? { ...startedOrchestrator, surface: 'terminal', promptDelivered: false }
            : startedOrchestrator
        )
        await lifecycle.whenIdle()
        const saved = db.getWorkstream(input.projectKey, created.workstream.id)!
        expect(saved).toMatchObject({
          status: delivery === 'undelivered' ? 'stopped' : 'active',
          stopReason:
            delivery === 'undelivered'
              ? expect.stringContaining('initial job was not delivered')
              : null,
          orchestratorSessionId: startedOrchestrator.sessionId,
          todos: [{ text: 'Keep working while the orchestrator starts' }]
        })
        expect(db.findWorkspaceHolder(saved.homeWorkspaceId!)).toBe(saved.id)
        expect(sessions.send).not.toHaveBeenCalled()
        expect(sessions.stop).not.toHaveBeenCalled()
        expect(await lifecycle.create(input)).toEqual(created)
        expect(launch).toHaveBeenCalledTimes(1)
      } finally {
        pending.resolve(startedOrchestrator)
        await lifecycle.whenIdle()
        db.close()
      }
    }
  )

  it.each(['refused', 'throw', 'reject', 'undelivered'] as const)(
    'keeps creation visible and retryable when orchestrator launch is %s',
    async (failure) => {
      const db = new WorkstreamsDb(':memory:')
      const { workspaces } = createFakeHostPorts()
      const launch = vi.fn<Context['sessions']['launch']>(() => {
        if (failure === 'throw') {
          throw new Error('Launch outcome unknown: connection lost')
        }
        if (failure === 'reject') {
          return Promise.reject(new Error('Launch outcome unknown: connection lost'))
        }
        return Promise.resolve(
          failure === 'undelivered'
            ? { ...startedOrchestrator, promptDelivered: false }
            : {
                status: 'refused',
                code: 'agent_unavailable',
                reason: 'Claude is turned off in Settings.'
              }
        )
      })
      const lifecycle = new WorkstreamLifecycle(db, { workspaces, sessions: sessionPorts(launch) })
      const input = {
        operationId: 'failed-create',
        projectKey: 'project:p1',
        name: 'Failed startup'
      }
      try {
        const created = await lifecycle.create(input)
        expect(created.status).toBe('created')
        if (created.status !== 'created') {
          throw new Error(created.reason)
        }
        await lifecycle.whenIdle()
        const saved = db.getWorkstream(input.projectKey, created.workstream.id)
        expect(saved).toMatchObject({
          status: 'stopped',
          stopReason: expect.stringContaining(
            failure === 'undelivered'
              ? 'initial job was not delivered'
              : failure === 'refused'
                ? 'Claude is turned off in Settings.'
                : 'Check running sessions before restarting.'
          )
        })
        expect(db.listWorkstreams(input.projectKey)).toEqual([saved])
        expect(await lifecycle.create(input)).toEqual(created)
        expect(launch).toHaveBeenCalledTimes(1)
        if (failure === 'undelivered') {
          expect(saved?.orchestratorSessionId).toBe(startedOrchestrator.sessionId)
          expect(saved?.sessions).toEqual([
            expect.objectContaining({ sessionId: startedOrchestrator.sessionId, stoppedAt: null })
          ])
          expect(saved?.stopReason).toContain(startedOrchestrator.sessionId)
          expect(saved?.stopReason).toContain('check that session before restarting')
          expect(saved && lifecycle.toScopeSnapshot(saved).active).toBe(false)
        }
      } finally {
        await lifecycle.whenIdle()
        db.close()
      }
    }
  )

  it('records interrupted startup before disposal and ignores a result arriving after the store closes', async () => {
    const db = new WorkstreamsDb(':memory:')
    const { workspaces } = createFakeHostPorts()
    const pending = Promise.withResolvers<Awaited<ReturnType<Context['sessions']['launch']>>>()
    const lifecycle = new WorkstreamLifecycle(db, {
      workspaces,
      sessions: sessionPorts(() => pending.promise)
    })
    const created = await lifecycle.create({
      operationId: 'interrupted-create',
      projectKey: 'project:p1',
      name: 'Interrupted startup'
    })
    expect(created.status).toBe('created')
    if (created.status !== 'created') {
      throw new Error(created.reason)
    }
    lifecycle.dispose()
    expect(db.getWorkstream('project:p1', created.workstream.id)).toMatchObject({
      status: 'stopped',
      stopReason: expect.stringContaining('startup was interrupted')
    })
    db.close()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      pending.resolve(startedOrchestrator)
      await lifecycle.whenIdle()
      expect(errors).not.toHaveBeenCalled()
    } finally {
      errors.mockRestore()
    }
  })

  it('creates multi-repo + folder + remote workstream, resolves branch collisions, searches archive by doc text, and reopens at epoch 2', async () => {
    const db = new WorkstreamsDb(':memory:')
    const { files, workspaces } = createFakeHostPorts()
    const lifecycle = new WorkstreamLifecycle(db, { workspaces })
    const coord = new WorkstreamCoordination(db, { workspaces })
    const closer = new WorkstreamClose(db, { workspaces })

    const created = await lifecycle.create({
      operationId: 'op-create-1',
      projectKey: 'project:p1',
      name: 'Multi Repo',
      goal: 'Ship checkout across API and Web',
      initialRepos: [
        { repoId: 'api-repo', hostId: 'local', label: 'API' },
        { repoId: 'web-repo', hostId: 'ssh:remote-box', label: 'Web Remote' }
      ],
      attachedWorkspaces: [
        { workspaceId: 'folder:design-docs', hostId: 'local', label: 'Design Docs', isFolder: true }
      ]
    })
    expect(created.status).toBe('created')
    if (created.status !== 'created') {
      return
    }
    const ws = created.workstream
    // Home + 2 owned repos + 1 attached folder
    expect(ws.members).toHaveLength(4)
    // Branch collision on ws/multi-repo was resolved to ws/multi-repo-2
    expect(ws.members.find((m) => m.repoId === 'api-repo')?.branch).toBe('ws/multi-repo-2')
    expect(ws.members.find((m) => m.repoId === 'web-repo')?.hostId).toBe('ssh:remote-box')

    // Seed documents exist in home folder
    const brief = await coord.readDoc({
      projectKey: 'project:p1',
      workstreamId: ws.id,
      relativePath: 'brief.md'
    })
    expect(brief).toMatchObject({ found: true })

    // Write unique token to plan.md so archive search finds it by document text
    await coord.writeDoc({
      operationId: 'op-doc-1',
      projectKey: 'project:p1',
      workstreamId: ws.id,
      relativePath: 'plan.md',
      content: '# Plan\n\nImplement quantum-billing-token reconciliation.'
    })

    // Attach a file from a member workspace into workstream home docs
    const apiMember = ws.members.find((m) => m.repoId === 'api-repo')!
    files.set(`${apiMember.workspaceId}::reports/bench.txt`, 'p99=12ms')
    const attached = await coord.attachFile({
      operationId: 'op-attach-1',
      projectKey: 'project:p1',
      workstreamId: ws.id,
      fromMemberKey: apiMember.memberKey,
      fromRelativePath: 'reports/bench.txt',
      toRelativePath: 'attachments/bench.txt',
      actor: 'worker-1'
    })
    expect(attached).toMatchObject({ ok: true, bytes: 8 })

    // Safe close preview + archive (attached folder cannot be deleted)
    const previewRes = await closer.preview({ projectKey: 'project:p1', workstreamId: ws.id })
    expect(previewRes.ok).toBe(true)
    if (!previewRes.ok) {
      return
    }
    expect(
      previewRes.preview.members.find((m) => m.workspaceId === 'folder:design-docs')?.canRemove
    ).toBe(false)
    const ownedToRemove = previewRes.preview.members
      .filter((m) => m.preselectedRemove)
      .map((m) => m.memberKey)
    const closed = await closer.commit({
      operationId: 'op-close-1',
      projectKey: 'project:p1',
      workstreamId: ws.id,
      previewId: previewRes.preview.previewId,
      removeMemberKeys: ownedToRemove
    })
    expect(closed.status).toBe('archived')

    // Search archived workstream by document text
    const hits = db.listWorkstreams('project:p1', {
      includeArchived: true,
      query: 'quantum-billing-token'
    })
    expect(hits).toHaveLength(1)
    expect(hits[0]?.id).toBe(ws.id)

    // Reopen advances lifecycleEpoch to 2 and keeps orchestrator session cleared
    const reopened = await lifecycle.reopen({ projectKey: 'project:p1', workstreamId: ws.id })
    expect(reopened.ok).toBe(true)
    if (reopened.ok) {
      expect(reopened.workstream.lifecycleEpoch).toBe(2)
      expect(reopened.workstream.status).toBe('active')
      expect(reopened.workstream.orchestratorSessionId).toBeNull()
    }
    db.close()
  })

  it('keeps the reason for a repo the host refuses in the workstream and tells its coordinator', async () => {
    const db = new WorkstreamsDb(':memory:')
    const { workspaces } = createFakeHostPorts()
    const createWorktree = workspaces.createWorktree
    workspaces.createWorktree = async (input) =>
      input.repoId === 'web-repo'
        ? {
            status: 'refused',
            code: 'peer_offline',
            reason: 'Web is on another host, so worktrees cannot be created for it here.'
          }
        : createWorktree(input)
    const launch = vi.fn<Context['sessions']['launch']>(async () => startedOrchestrator)
    const lifecycle = new WorkstreamLifecycle(db, { workspaces, sessions: sessionPorts(launch) })

    try {
      const created = await lifecycle.create({
        operationId: 'partial-create',
        projectKey: 'project:p1',
        name: 'Partial',
        initialRepos: [{ repoId: 'api-repo' }, { repoId: 'web-repo', label: 'Web' }]
      })
      if (created.status !== 'created') {
        throw new Error(created.reason)
      }
      await lifecycle.whenIdle()

      const saved = db.getWorkstream('project:p1', created.workstream.id)!
      expect(saved.members.map((member) => member.repoId)).toEqual([null, 'api-repo'])
      const missing =
        'Repo Web (web-repo) was not added: Web is on another host, so worktrees cannot be created for it here.'
      for (const workstream of [created.workstream, saved]) {
        expect(workstream.activity.filter((entry) => entry.payload)).toEqual([
          expect.objectContaining({
            summary: missing,
            payload: { refusedRepoId: 'web-repo', code: 'peer_offline' }
          })
        ])
      }
      expect(launch.mock.calls[0]?.[0].systemPrompt).toContain(missing)
    } finally {
      await lifecycle.whenIdle()
      db.close()
    }
  })

  it('gives a workstream the next free name when other projects already hold its home folder', async () => {
    const db = new WorkstreamsDb(':memory:')
    const { workspaces } = createFakeHostPorts()
    const createFolder = vi.spyOn(workspaces, 'createFolder')
    const lifecycle = new WorkstreamLifecycle(db, { workspaces })
    const createIn = (projectKey: string) =>
      lifecycle.create({
        operationId: `create-${projectKey}`,
        projectKey,
        name: '重构',
        initialRepos: [{ repoId: 'api-repo' }]
      })

    try {
      expect(await createIn('project:p1')).toMatchObject({
        status: 'created',
        workstream: { slug: 'workstream' }
      })
      expect(await createIn('folder:p2')).toMatchObject({
        status: 'created',
        workstream: { slug: 'workstream-2' }
      })
      const third = await createIn('project:p3')
      expect(third).toMatchObject({
        status: 'created',
        workstream: {
          name: '重构',
          slug: 'workstream-3',
          homeWorkspaceId: 'quirky.workstreams:folder:workstream-3',
          members: [{ memberKey: 'home:workstream-3' }, { branch: 'ws/workstream-3' }]
        }
      })
      expect(await createIn('project:p3')).toEqual(third)
      const operationIds = createFolder.mock.calls.map(([call]) => call.operationId)
      expect(operationIds).toHaveLength(6)
      expect(new Set(operationIds).size).toBe(6)
    } finally {
      db.close()
    }
  })

  it.each([
    { retry: 'the same request', goal: 'Tidy up', slug: 'refactor', worktreesMade: 2 },
    { retry: 'a changed goal', goal: 'Tidy up the API', slug: 'refactor-2', worktreesMade: 3 }
  ])(
    'keeps every requested repository when an interrupted create is retried with $retry',
    async ({ goal, slug, worktreesMade }) => {
      const db = new WorkstreamsDb(':memory:')
      const { workspaces } = createFakeHostPorts()
      const { createWorktree } = workspaces
      const made = new Set<string>()
      workspaces.createWorktree = async (request) => {
        if (request.repoId === 'ungranted-repo') {
          throw new Error('scope_denied')
        }
        const result = await createWorktree(request)
        if (result.status === 'created') {
          made.add(result.workspaceId)
        }
        return result
      }
      const create = (secondRepo: string, requestGoal: string) =>
        new WorkstreamLifecycle(db, { workspaces }).create({
          operationId: 'create-refactor',
          projectKey: 'project:p1',
          name: 'Refactor',
          goal: requestGoal,
          initialRepos: [{ repoId: 'api-repo' }, { repoId: secondRepo }]
        })

      try {
        await expect(create('ungranted-repo', 'Tidy up')).rejects.toThrow('scope_denied')
        expect(db.listWorkstreams('project:p1')).toEqual([])
        const retried = await create('web-repo', goal)
        expect(retried).toMatchObject({
          status: 'created',
          workstream: {
            slug,
            homeWorkspaceId: `quirky.workstreams:folder:${slug}`,
            members: [
              { memberKey: `home:${slug}` },
              { repoId: 'api-repo', branch: `ws/${slug}` },
              { repoId: 'web-repo', branch: `ws/${slug}-2` }
            ]
          }
        })
        expect(made.size).toBe(worktreesMade)
        expect(await create('web-repo', goal)).toEqual(retried)
      } finally {
        db.close()
      }
    }
  )

  it.each([
    {
      outcome: 'still refused',
      stillRefused: true,
      members: [{ repoId: null }, { branch: 'ws/multi-repo-3' }, { branch: 'ws/multi-repo-4' }]
    },
    {
      outcome: 'accepted',
      stillRefused: false,
      members: [
        { repoId: null },
        { branch: 'ws/multi-repo-2' },
        { branch: 'ws/multi-repo-3' },
        { branch: 'ws/multi-repo-4' }
      ]
    }
  ])(
    'makes each worktree once when an interrupted create is retried and a refused repo is $outcome',
    async ({ stillRefused, members }) => {
      const db = new WorkstreamsDb(':memory:')
      const { workspaces } = createFakeHostPorts()
      const { createWorktree } = workspaces
      const made = new Set<string>()
      let interrupted = false
      workspaces.createWorktree = async (request) => {
        if (request.repoId === 'docs-repo' && !interrupted) {
          interrupted = true
          throw new Error('stale_generation')
        }
        if (
          request.repoId === 'api-repo' &&
          request.branch !== 'ws/multi-repo' &&
          (stillRefused || !interrupted)
        ) {
          return { status: 'refused', code: 'creation_failed', reason: 'Base ref is missing.' }
        }
        const result = await createWorktree(request)
        if (result.status === 'created') {
          made.add(result.workspaceId)
        }
        return result
      }
      const create = () =>
        new WorkstreamLifecycle(db, { workspaces }).create({
          operationId: 'create-multi-repo',
          projectKey: 'project:p1',
          name: 'Multi Repo',
          initialRepos: [{ repoId: 'api-repo' }, { repoId: 'web-repo' }, { repoId: 'docs-repo' }]
        })

      try {
        await expect(create()).rejects.toThrow('stale_generation')
        const retried = await create()
        if (retried.status !== 'created') {
          throw new Error(retried.reason)
        }
        expect(retried.workstream).toMatchObject({ slug: 'multi-repo', members })
        expect(made.size).toBe(members.length - 1)
        expect(
          retried.workstream.activity.filter((entry) => entry.payload).map((entry) => entry.summary)
        ).toEqual(stillRefused ? ['Repo api-repo was not added: Base ref is missing.'] : [])
        expect(await create()).toEqual(retried)
        expect(db.listWorkstreams('project:p1')).toHaveLength(1)
      } finally {
        db.close()
      }
    }
  )

  it('excludes restricted one-off scopes from normal lists and forbids expansion and reopen', () => {
    const db = new WorkstreamsDb(':memory:')
    const lifecycle = new WorkstreamLifecycle(db, {})
    const created = lifecycle.createRestrictedScope({
      operationId: 'ro-op-1',
      projectKey: 'project:p1',
      workspaceId: 'worktree:wt-solo',
      hostId: 'local',
      workspaceLabel: 'Solo Worktree',
      goal: 'Run bug-fix pipeline',
      workerLimit: 1
    })
    expect(created.status).toBe('created')
    if (created.status !== 'created') {
      return
    }
    expect(db.listWorkstreams('project:p1')).toHaveLength(0)
    expect(
      lifecycle.attachMember({
        projectKey: 'project:p1',
        workstreamId: created.workstream.id,
        expectedRevision: 1,
        workspaceId: 'worktree:wt-other',
        hostId: 'local',
        label: 'Other',
        isFolder: false
      })
    ).toMatchObject({ ok: false, code: 'expansion_forbidden' })
    db.close()
  })
})
