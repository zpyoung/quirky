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
  // SAFETY: this partial test context supplies every port used by the registered tools exercised below.
  const context = {
    invocation: { kind: 'avatar', subject: 'a'.repeat(64), projectKeys: [projectKey] },
    projects: { catalog: async () => ({ approved: [projectKey] }) },
    profile: { directory: async () => ({ path: dir, generation: 'current' }) },
    workspaces: {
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
    sessions: { launch }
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
    initialRepos: [{ repoId: 'api', hostId: 'ssh:build' }],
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
})
