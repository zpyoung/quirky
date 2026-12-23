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

it('lets a coordinator attach CLI worktrees and agents so the panel and avatar see their reviews and live progress', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'workstreams-cli-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const projectKey = 'project:digest'
  const memberProjectKey = 'project:service'
  const worktreeId = 'digest-service::/worktrees/days-waiting'
  let openSessions: Awaited<ReturnType<Context['sessions']['list']>>['sessions'] = []
  let directoryOffline = false
  const listSessions = vi.fn<Context['sessions']['list']>(async (input) => {
    expect([projectKey, memberProjectKey]).toContain(input.projectKey)
    if (directoryOffline) {
      throw new Error('peer_offline')
    }
    return { sessions: input.projectKey === memberProjectKey ? openSessions : [] }
  })
  const inspectSession = vi.fn<Context['sessions']['inspect']>(async (input) => {
    expect(input.projectKey).toBe(input.sessionId === 'coordinator' ? projectKey : memberProjectKey)
    return input.sessionId === 'coordinator'
      ? {
          found: true,
          state: 'idle',
          workspaceId: 'quirky.workstreams:folder:home',
          hostId: 'local',
          waitingReason: null
        }
      : { found: false, state: 'missing', workspaceId: null, hostId: null, waitingReason: null }
  })
  const inspectWorkspace = vi.fn<Context['workspaces']['inspect']>(async (input) => {
    expect(input.projectKey).toBe(input.workspaceId === worktreeId ? memberProjectKey : projectKey)
    expect(input.hostId).toBe('local')
    return {
      exists: true,
      reachable: true,
      kind: input.workspaceId === worktreeId ? 'git' : 'folder',
      branch: input.workspaceId === worktreeId ? 'days-waiting-service' : null,
      headOid: input.workspaceId === worktreeId ? 'a'.repeat(40) : null,
      dirty: false,
      dirtyPaths: [],
      unpushedCommits: 0,
      merged: false,
      activeSessions: openSessions.length
    }
  })
  const inspectReview = vi.fn<Context['repositoryReviews']['inspect']>(async (input) => {
    expect(input).toEqual({
      projectKey: memberProjectKey,
      repoId: 'digest-service',
      kind: 'review',
      branch: 'days-waiting-service',
      headCommit: 'a'.repeat(40)
    })
    return {
      state: 'open',
      identity: { provider: 'github', repo: 'owner/digest-service', number: 14 },
      headSha: 'a'.repeat(40)
    }
  })
  const launch = vi.fn<Context['sessions']['launch']>(async () => ({
    status: 'started',
    sessionId: 'coordinator',
    surface: 'chat',
    agent: 'claude',
    model: null,
    startedAt: '2026-12-23T13:00:00Z'
  }))
  // SAFETY: this fixture supplies the ports used by the plugin commands exercised here.
  const context = {
    invocation: { kind: 'local-cli', subject: 'coordinator', projectKeys: [projectKey] },
    projects: {
      catalog: async () => ({
        approved: [projectKey, memberProjectKey],
        projects: [
          { id: 'digest', displayName: 'Digest web', sourceRepoIds: ['digest-web'] },
          { id: 'service', displayName: 'Digest service', sourceRepoIds: ['digest-service'] }
        ],
        repos: [{ id: 'digest-service', projectGroupId: null }],
        worktrees: [{ id: worktreeId, repoId: 'digest-service', projectId: 'service' }],
        folders: [],
        groups: [],
        detached: []
      })
    },
    profile: { directory: async () => ({ path: dir, generation: 'current' }) },
    workspaces: {
      createFolder: async () => ({
        status: 'created',
        workspaceId: 'quirky.workstreams:folder:home',
        hostId: 'local',
        path: '/home',
        createdFiles: []
      }),
      inspect: inspectWorkspace
    },
    sessions: { launch, inspect: inspectSession, list: listSessions },
    repositoryReviews: { inspect: inspectReview }
  } as unknown as Context
  const invoke = await preparePlugin(plugin, [
    ...manifest.contributes.commands.map((command: { id: string }) => command.id),
    ...manifest.contributes.provides.map((provider: { handler: string }) => provider.handler)
  ])
  const call = (name: string, input: Record<string, unknown>) =>
    invoke('tools.dispatch', context, { method: 'call', projectKey, name, input })
  const created = await call('workstreams_create', {
    name: 'Days waiting for me',
    operationId: 'create-days-waiting'
  })
  const {
    value: { id }
  } = z.object({ value: z.object({ id: z.string() }) }).parse(created)
  const shownSchema = z.object({ value: z.object({ revision: z.number() }) })
  const revision = async () =>
    shownSchema.parse(await call('workstreams_show', { id })).value.revision
  const initial = await call('workstreams_show', { id })
  expect(initial).toMatchObject({
    value: {
      members: [expect.objectContaining({ kind: 'home', isFolder: true })],
      sessions: [expect.objectContaining({ role: 'orchestrator' })]
    }
  })
  expect(launch.mock.calls[0]?.[0].systemPrompt).toContain('workstreams_member_attach')

  // the coordinator used the CLI, not the plugin's sessions.launch port, to start these agents.
  openSessions = [
    {
      sessionId: 'worker-cli',
      workspaceId: worktreeId,
      workspaceName: 'Days waiting service',
      agent: 'codex',
      title: 'Implement days waiting',
      state: 'active',
      unavailable: null
    },
    {
      sessionId: 'other-job',
      workspaceId: 'other::/worktrees/unrelated',
      workspaceName: 'Other work',
      agent: 'claude',
      title: 'Unrelated',
      state: 'active',
      unavailable: null
    }
  ]
  const attachment = {
    id,
    workspaceId: worktreeId,
    hostId: 'local',
    label: 'Digest service',
    isFolder: false,
    repoId: 'digest-service',
    branch: 'days-waiting-service'
  }
  const staleRevision = await revision()
  expect(
    await call('workstreams_member_attach', { ...attachment, expectedRevision: staleRevision })
  ).toMatchObject({ ok: true })
  const expectedWork = {
    members: expect.arrayContaining([
      expect.objectContaining({
        workspaceId: worktreeId,
        kind: 'attached',
        repoId: 'digest-service',
        branch: 'days-waiting-service'
      })
    ]),
    sessions: expect.arrayContaining([
      expect.objectContaining({
        sessionId: 'worker-cli',
        role: 'worker',
        hostId: 'local',
        agent: 'codex'
      })
    ])
  }
  const expectedProgress = {
    members: expect.arrayContaining([
      expect.objectContaining({ workspace: 'folder', review: { state: 'not-applicable' } }),
      expect.objectContaining({
        workspace: 'git',
        branch: 'days-waiting-service',
        review: {
          state: 'open',
          identity: { provider: 'github', repo: 'owner/digest-service', number: 14 }
        }
      })
    ]),
    sessions: expect.arrayContaining([
      { sessionId: 'worker-cli', state: 'active', waitingReason: null }
    ])
  }
  expect(await call('workstreams_show', { id })).toMatchObject({
    ok: true,
    value: { ...expectedWork, progress: expectedProgress }
  })
  expect(await call('workstreams_list', {})).toMatchObject({
    ok: true,
    value: [{ id, ...expectedWork, progress: expectedProgress }]
  })
  expect(
    await invoke('panel.read', context, { projectKey, view: 'detail', workstreamId: id })
  ).toMatchObject({ workstream: expectedWork, progress: expectedProgress })
  expect(launch).toHaveBeenCalledTimes(1)

  const recorded = z
    .object({
      value: z.object({
        members: z.array(z.object({ memberKey: z.string(), workspaceId: z.string() })),
        sessions: z.array(z.object({ sessionId: z.string(), memberKey: z.string().nullable() }))
      })
    })
    .parse(await call('workstreams_show', { id })).value
  expect(recorded.sessions.find((session) => session.sessionId === 'worker-cli')?.memberKey).toBe(
    recorded.members.find((member) => member.workspaceId === worktreeId)?.memberKey
  )
  expect(recorded.sessions.some((session) => session.sessionId === 'other-job')).toBe(false)
  expect(
    await call('workstreams_member_attach', { ...attachment, expectedRevision: staleRevision })
  ).toMatchObject({ ok: false, code: 'stale_revision' })
  const currentRevision = await revision()
  expect(
    await call('workstreams_member_attach', { ...attachment, expectedRevision: currentRevision })
  ).toMatchObject({ ok: true, value: { workstream: { revision: currentRevision } } })

  openSessions.push({
    sessionId: 'reviewer-cli',
    workspaceId: worktreeId,
    workspaceName: 'Days waiting service',
    agent: 'claude',
    title: 'Review days waiting',
    state: 'waiting',
    unavailable: 'The agent is waiting for permission.'
  })
  expect(await call('workstreams_show', { id })).toMatchObject({
    value: {
      progress: {
        currentStep: 'agents-waiting',
        sessions: expect.arrayContaining([
          expect.objectContaining({
            sessionId: 'reviewer-cli',
            role: 'worker',
            agent: 'claude',
            state: 'waiting'
          })
        ])
      }
    }
  })
  expect(
    await call('workstreams_member_attach', { ...attachment, expectedRevision: await revision() })
  ).toMatchObject({ ok: true })
  const afterReviewer = await call('workstreams_show', { id })
  expect(afterReviewer).toMatchObject({
    value: {
      sessions: [
        expect.objectContaining({ role: 'orchestrator' }),
        expect.objectContaining({ sessionId: 'worker-cli' }),
        expect.objectContaining({ sessionId: 'reviewer-cli' })
      ],
      progress: {
        sessions: expect.arrayContaining([
          {
            sessionId: 'reviewer-cli',
            state: 'waiting',
            waitingReason: 'The agent is waiting for permission.'
          }
        ])
      }
    }
  })
  directoryOffline = true
  expect(await call('workstreams_show', { id })).toMatchObject({
    value: {
      progress: {
        sessions: expect.arrayContaining([
          { sessionId: 'worker-cli', state: 'unavailable', waitingReason: null }
        ])
      }
    }
  })
  directoryOffline = false

  expect(
    await call('workstreams_member_attach', {
      ...attachment,
      workspaceId: 'remote-work',
      hostId: 'ssh:builder',
      expectedRevision: await revision(),
      workers: [{ sessionId: 'remote-worker', agent: 'claude' }]
    })
  ).toMatchObject({ ok: true })
  expect(await call('workstreams_show', { id })).toMatchObject({
    value: {
      progress: {
        members: expect.arrayContaining([
          expect.objectContaining({ workspace: 'unavailable', review: { state: 'unavailable' } })
        ]),
        sessions: expect.arrayContaining([
          { sessionId: 'remote-worker', state: 'unavailable', waitingReason: null }
        ])
      }
    }
  })
  expect(inspectWorkspace.mock.calls.every(([input]) => input.workspaceId !== 'remote-work')).toBe(
    true
  )

  const beforeDenied = shownSchema.parse(await call('workstreams_show', { id }))
  await expect(
    invoke('tools.dispatch', context, {
      method: 'call',
      projectKey: 'project:other',
      name: 'workstreams_member_attach',
      input: { ...attachment, expectedRevision: await revision() }
    })
  ).rejects.toThrow('scope_denied')
  expect(shownSchema.parse(await call('workstreams_show', { id }))).toEqual(beforeDenied)
})
