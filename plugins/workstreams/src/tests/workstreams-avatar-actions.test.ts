import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import plugin from '../worker'

const manifest = JSON.parse(
  readFileSync(new URL('../../quirky-plugin.json', import.meta.url), 'utf8')
)
const cleanups: (() => void)[] = []
afterEach(() => {
  plugin.dispose?.()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

it('lets the avatar discover, create, start and maintain a scoped workstream through its declared tools', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'workstreams-avatar-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const projectKey = 'project:avatar'
  const pending = Promise.withResolvers<Awaited<ReturnType<Context['sessions']['launch']>>>()
  const launch = vi.fn<Context['sessions']['launch']>(() => pending.promise)
  let sessionState: 'waiting' | 'ended' = 'waiting'
  let reviewState: 'open' | 'merged' = 'open'
  let offline = false
  const inspectSession = vi.fn<Context['sessions']['inspect']>(async (input) => {
    if (input.projectKey !== projectKey || input.sessionId !== 'coordinator-1') {
      throw new Error('Unexpected session scope')
    }
    if (offline) {
      throw new Error('peer_offline')
    }
    return {
      found: true,
      state: sessionState,
      waitingReason: sessionState === 'waiting' ? 'Approve checkout migration' : null,
      workspaceId: 'folder:home',
      hostId: 'local'
    }
  })
  const inspectWorkspace = vi.fn<Context['workspaces']['inspect']>(async (input) => {
    if (input.projectKey !== projectKey || input.hostId !== 'local') {
      throw new Error('Unexpected workspace scope')
    }
    return {
      exists: true,
      reachable: true,
      kind: input.workspaceId.startsWith('folder:') ? 'folder' : 'git',
      branch: input.workspaceId.startsWith('folder:') ? null : 'feature/checkout',
      headOid: input.workspaceId.startsWith('folder:') ? null : 'a'.repeat(40),
      dirty: false,
      dirtyPaths: [],
      unpushedCommits: 0,
      merged: false,
      activeSessions: 0
    }
  })
  const inspectReview = vi.fn<Context['repositoryReviews']['inspect']>(async (input) => {
    if (
      input.kind !== 'review' ||
      input.projectKey !== projectKey ||
      input.repoId !== 'web' ||
      input.branch !== 'feature/checkout' ||
      input.headCommit !== 'a'.repeat(40)
    ) {
      throw new Error('Unexpected review scope')
    }
    return {
      state: reviewState,
      identity: { provider: 'gitlab', repo: 'shop/web', number: 42 },
      headSha: 'a'.repeat(40)
    }
  })
  // SAFETY: this partial test context supplies every port used by the registered tools exercised below.
  const context = {
    invocation: { kind: 'avatar', subject: 'a'.repeat(64), projectKeys: [projectKey] },
    projects: {
      catalog: async () => ({
        approved: [projectKey],
        projects: [{ id: 'avatar', displayName: 'Avatar', sourceRepoIds: ['web'] }],
        repos: [{ id: 'web', projectGroupId: null }],
        worktrees: [{ id: 'worktree:web', repoId: 'web', projectId: 'avatar' }],
        folders: [{ id: 'home', name: 'Home', projectGroupId: null }],
        groups: [],
        detached: []
      })
    },
    profile: { directory: async () => ({ path: dir, generation: 'current' }) },
    workspaces: {
      inspect: inspectWorkspace,
      createFolder: async () => ({
        status: 'created',
        workspaceId: 'folder:home',
        hostId: 'local',
        path: '/home',
        createdFiles: []
      }),
      createWorktree: async (input: { repoId: string; hostId?: string; branch: string }) => ({
        status: 'created',
        workspaceId: `worktree:${input.repoId}`,
        hostId: input.hostId ?? 'local',
        branch: input.branch,
        path: '/repo'
      })
    },
    sessions: { launch, inspect: inspectSession },
    repositoryReviews: { inspect: inspectReview }
  } as unknown as Context
  const invoke = await preparePlugin(plugin, [
    ...manifest.contributes.commands.map((command: { id: string }) => command.id),
    ...manifest.contributes.provides.map((provider: { handler: string }) => provider.handler)
  ])
  const catalog = z
    .object({
      skill: z.object({ name: z.string(), instructions: z.string() }),
      tools: z.array(
        z.object({
          name: z.string(),
          description: z.string(),
          inputSchema: z.object({
            type: z.literal('object'),
            properties: z.record(z.string(), z.unknown())
          })
        })
      )
    })
    .parse(await invoke('tools.dispatch', context, { method: 'list', projectKey }))
  expect(catalog.skill.instructions).toContain('launchOrchestrator')
  const call = async (name: string, input: Record<string, unknown>) => {
    expect(manifest.requires.avatarActions).toBe(1)
    expect(manifest.contributes.avatarActions).toContain(name)
    expect(catalog.tools.some((tool: { name: string }) => tool.name === name)).toBe(true)
    return z
      .discriminatedUnion('ok', [
        z.object({ ok: z.literal(true), value: z.json() }),
        z.object({ ok: z.literal(false), code: z.string(), message: z.string() })
      ])
      .parse(await invoke('tools.dispatch', context, { method: 'call', projectKey, name, input }))
  }
  const input = {
    operationId: 'avatar-create',
    name: 'Checkout',
    goal: 'Ship checkout',
    launchOrchestrator: true,
    orchestratorAgent: 'codex',
    initialRepos: [{ repoId: 'api', hostId: 'ssh:build' }, { repoId: 'web' }],
    attachedWorkspaces: [
      { workspaceId: 'folder:design', hostId: 'local', label: 'Design', isFolder: true }
    ]
  }
  const created = await call('workstreams_create', input)
  expect(created).toMatchObject({
    ok: true,
    value: { orchestratorSessionId: null, goal: 'Ship checkout' }
  })
  expect(created).toMatchObject({
    value: {
      members: expect.arrayContaining([
        expect.objectContaining({
          workspaceId: 'worktree:api',
          hostId: 'ssh:build',
          kind: 'owned'
        }),
        expect.objectContaining({ workspaceId: 'folder:design', isFolder: true, kind: 'attached' })
      ])
    }
  })
  expect(launch.mock.calls[0]).toEqual([
    expect.objectContaining({
      projectKey,
      workspaceId: 'folder:home',
      agent: 'codex',
      prompt: 'Ship checkout'
    })
  ])
  const {
    value: { id }
  } = z.object({ value: z.object({ id: z.string() }) }).parse(created)
  const retried = await call('workstreams_create', input)
  expect(retried).toMatchObject({ value: { id, orchestratorSessionId: null } })
  expect(launch).toHaveBeenCalledTimes(1)
  expect(await call('workstreams_show', { id })).toMatchObject({
    ok: true,
    value: { status: 'active', orchestratorSessionId: null }
  })

  pending.resolve({
    status: 'started',
    sessionId: 'coordinator-1',
    surface: 'chat',
    agent: 'codex',
    model: null,
    startedAt: new Date(0).toISOString()
  })
  await pending.promise
  expect(await call('workstreams_show', { id })).toMatchObject({
    ok: true,
    value: {
      status: 'active',
      orchestratorSessionId: 'coordinator-1',
      sessions: [expect.objectContaining({ sessionId: 'coordinator-1', role: 'orchestrator' })]
    }
  })
  expect(launch).toHaveBeenCalledTimes(1)
  const waiting = await call('workstreams_show', { id })
  expect(waiting).toMatchObject({
    value: {
      progress: {
        checkedAt: expect.any(Number),
        sessions: [
          {
            sessionId: 'coordinator-1',
            state: 'waiting',
            waitingReason: 'Approve checkout migration'
          }
        ]
      }
    }
  })

  const todo = await call('workstreams_todo_add', { id, text: 'Check checkout flow' })
  expect(todo).toMatchObject({ ok: true, value: { todo: { text: 'Check checkout flow' } } })
  const {
    value: {
      todo: { id: todoId }
    }
  } = z.object({ value: z.object({ todo: z.object({ id: z.string() }) }) }).parse(todo)
  await call('workstreams_todo_update', { id, todoId, state: 'done' })
  await call('workstreams_milestone', { id, summary: 'Checkout verified' })
  await call('workstreams_summary_set', {
    id,
    stand: 'Verified',
    next: 'Ship',
    reason: 'Checks finished'
  })
  const shown = await call('workstreams_show', { id })
  expect(shown).toMatchObject({
    value: {
      todos: [{ id: todoId, state: 'done' }],
      activity: expect.arrayContaining([expect.objectContaining({ summary: 'Checkout verified' })]),
      summary: { stand: 'Verified' }
    }
  })
  sessionState = 'ended'
  reviewState = 'merged'
  const list = await call('workstreams_list', { query: 'Checkout' })
  expect(list).toMatchObject({
    ok: true,
    value: [
      {
        id,
        status: 'active',
        summary: { stand: 'Verified', next: 'Ship' },
        progress: {
          members: expect.arrayContaining([
            expect.objectContaining({
              workspace: 'git',
              branch: 'feature/checkout',
              review: {
                state: 'merged',
                identity: { provider: 'gitlab', repo: 'shop/web', number: 42 }
              }
            }),
            expect.objectContaining({ workspace: 'folder', review: { state: 'not-applicable' } }),
            expect.objectContaining({ workspace: 'unavailable', review: { state: 'unavailable' } })
          ]),
          sessions: [{ sessionId: 'coordinator-1', state: 'ended', waitingReason: null }]
        }
      }
    ]
  })
  const ended = await call('workstreams_show', { id })
  const storedRecord = z.object({ value: z.record(z.string(), z.unknown()) })
  expect(storedRecord.parse(ended).value).toEqual({
    ...storedRecord.parse(shown).value,
    progress: expect.any(Object)
  })
  expect(ended).toMatchObject({
    value: { progress: { sessions: [{ sessionId: 'coordinator-1', state: 'ended' }] } }
  })
  offline = true
  expect(await call('workstreams_list', {})).toMatchObject({
    value: [
      {
        id,
        progress: { sessions: [{ sessionId: 'coordinator-1', state: 'unavailable' }] }
      }
    ]
  })
  inspectWorkspace.mockClear()
  inspectSession.mockClear()
  inspectReview.mockClear()
  expect(await call('workstreams_list', { query: 'No matching work' })).toEqual({
    ok: true,
    value: []
  })
  expect(await call('workstreams_show', { id: 'missing' })).toMatchObject({
    ok: false,
    code: 'not_found',
    message: expect.any(String)
  })
  expect(await call('workstreams_todo_add', { id: 'missing', text: 'No target' })).toMatchObject({
    ok: false,
    code: 'not_active',
    message: expect.any(String)
  })
  await expect(
    invoke('tools.dispatch', context, {
      method: 'call',
      projectKey: 'project:other',
      name: 'workstreams_create',
      input: { name: 'Denied' }
    })
  ).rejects.toThrow('scope_denied')
  await expect(
    invoke('tools.dispatch', context, {
      method: 'call',
      projectKey: 'project:other',
      name: 'workstreams_list',
      input: {}
    })
  ).rejects.toThrow('scope_denied')
  expect(inspectWorkspace).not.toHaveBeenCalled()
  expect(inspectSession).not.toHaveBeenCalled()
  expect(inspectReview).not.toHaveBeenCalled()
})
