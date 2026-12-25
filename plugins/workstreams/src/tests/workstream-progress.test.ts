import type { Context } from '@quirky/plugin-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isCoordinatorStarting } from '../domain/coordinator-launch'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { reconcileWorkstreamCompletion } from '../domain/workstream-completion'
import { readWorkstreamProgress } from '../domain/workstream-progress'
import type { WorkstreamMember, WorkstreamSessionRecord } from '../domain/workstream-types'
import { WorkstreamsDb } from '../store/workstreams-db'

let db: WorkstreamsDb
beforeEach(() => {
  db = new WorkstreamsDb(':memory:')
})
afterEach(() => db.close())

const inspectableGit = {
  exists: true,
  kind: 'git',
  reachable: true,
  branch: 'feature/current',
  headOid: 'a'.repeat(40),
  dirty: false,
  dirtyPaths: [],
  unpushedCommits: 0,
  merged: false,
  activeSessions: 0
} as const

async function createWork() {
  const result = await new WorkstreamLifecycle(db, {}).create({
    operationId: 'create-checkout',
    projectKey: 'project:checkout',
    name: 'Checkout',
    tracker: {
      namespace: 'quirky.issues',
      projectKey: 'project:checkout',
      uid: 'issue-1',
      id: 'QRK-42',
      revision: 1
    },
    attachedWorkspaces: [
      {
        workspaceId: 'worktree:web',
        hostId: 'local',
        repoId: 'web',
        branch: 'old/web',
        label: 'Web',
        isFolder: false
      },
      {
        workspaceId: 'worktree:api',
        hostId: 'local',
        repoId: 'api',
        branch: 'old/api',
        label: 'API',
        isFolder: false
      },
      { workspaceId: 'folder:design', hostId: 'local', label: 'Design', isFolder: true }
    ]
  })
  if (result.status !== 'created') {
    throw new Error(result.reason)
  }
  return result.workstream
}

function session(
  id: string,
  member: WorkstreamMember,
  stoppedAt: string | null = null
): WorkstreamSessionRecord {
  return {
    sessionId: id,
    role: 'worker',
    memberKey: member.memberKey,
    hostId: member.hostId,
    agent: 'codex',
    model: 'test-model',
    startedAt: '2026-12-22T12:00:00Z',
    stoppedAt
  }
}

describe('Workstream progress reads', () => {
  it('reports a missing project grant without inspecting the member or its agents', async () => {
    const ws = await createWork()
    const api = ws.members[1]
    if (!api) {
      throw new Error('Missing API member')
    }
    ws.members = [api]
    ws.sessions = [session('api-worker', api)]
    const forbidden = vi.fn(async () => {
      throw new Error('Must not read an ungranted project')
    })
    const progress = await readWorkstreamProgress(
      {
        projects: {
          catalog: async () => ({
            approved: [ws.projectKey],
            projects: [{ id: 'checkout', displayName: 'Checkout', sourceRepoIds: ['web'] }],
            repos: [],
            worktrees: [],
            folders: [],
            groups: [],
            detached: []
          })
        },
        workspaces: { inspect: forbidden },
        sessions: { inspect: forbidden, list: forbidden }
      },
      ws
    )
    expect(progress.members[0]?.review.state).toBe('not-granted')
    expect(progress.sessions[0]?.state).toBe('not-granted')
    expect(progress.agentsIdle).toBe(false)
    expect(progress.completion).toBeNull()
    expect(forbidden).not.toHaveBeenCalled()
  })

  it('keeps another project unavailable to a phone without its read grant even when the plugin has access', async () => {
    const ws = await createWork()
    const api = ws.members[1]
    if (!api) {
      throw new Error('Missing API member')
    }
    ws.members = [api]
    ws.sessions = [session('api-worker', api)]
    const forbidden = vi.fn(async () => {
      throw new Error('Must not read another device scope')
    })
    const progress = await readWorkstreamProgress(
      {
        invocation: {
          kind: 'paired-device',
          subject: 'phone',
          projectKeys: [ws.projectKey],
          readProjectKeys: [ws.projectKey]
        },
        projects: {
          catalog: async () => ({
            approved: [ws.projectKey, 'project:api'],
            projects: [
              { id: 'checkout', displayName: 'Checkout', sourceRepoIds: ['web'] },
              { id: 'api', displayName: 'API', sourceRepoIds: ['api'] }
            ],
            repos: [],
            worktrees: [],
            folders: [],
            groups: [],
            detached: []
          })
        },
        workspaces: { inspect: forbidden },
        sessions: { inspect: forbidden, list: forbidden }
      },
      ws
    )
    expect(progress.members[0]?.review.state).toBe('not-granted')
    expect(progress.sessions[0]?.state).toBe('not-granted')
    expect(forbidden).not.toHaveBeenCalled()
  })

  it('infers review progress from an open review even without summaries or in-progress tasks', async () => {
    const ws = await createWork()
    const progress = await readWorkstreamProgress(
      {
        workspaces: { inspect: async () => ({ ...inspectableGit, dirtyPaths: [] }) },
        repositoryReviews: {
          inspect: async () => ({
            state: 'open',
            identity: { provider: 'gitlab', repo: 'shop/api', number: 19 },
            headSha: 'b'.repeat(40)
          })
        }
      },
      ws
    )
    expect(progress.currentStep).toBe('review-open')
  })

  it('joins each workspace and agent to its live branch review without rewriting issue or membership history', async () => {
    const ws = await createWork()
    const [web, api] = ws.members
    if (!web || !api) {
      throw new Error('Missing fixture members')
    }
    ws.sessions = [session('waiting-worker', web), session('idle-worker', api)]
    const before = structuredClone(ws)
    const progress = await readWorkstreamProgress(
      {
        workspaces: {
          async inspect(input) {
            if (input.projectKey !== ws.projectKey || input.hostId !== 'local') {
              throw new Error('Wrong workspace scope')
            }
            return input.workspaceId === 'folder:design'
              ? { ...inspectableGit, kind: 'folder', branch: null, headOid: null, dirtyPaths: [] }
              : { ...inspectableGit, dirtyPaths: [] }
          }
        },
        sessions: {
          async inspect(input) {
            if (input.projectKey !== ws.projectKey) {
              throw new Error('Wrong session scope')
            }
            return {
              found: true,
              state: input.sessionId === 'waiting-worker' ? 'waiting' : 'idle',
              waitingReason: input.sessionId === 'waiting-worker' ? 'Approve the migration' : null,
              workspaceId: input.sessionId === 'waiting-worker' ? 'worktree:web' : 'worktree:api',
              hostId: 'local'
            }
          }
        },
        repositoryReviews: {
          async inspect(input) {
            if (
              input.kind !== 'review' ||
              input.projectKey !== ws.projectKey ||
              input.branch !== 'feature/current' ||
              input.headCommit !== inspectableGit.headOid
            ) {
              return { state: 'unknown' }
            }
            return input.repoId === 'web'
              ? {
                  state: 'draft',
                  identity: { provider: 'github', repo: 'shop/web', number: 42 },
                  headSha: inspectableGit.headOid
                }
              : {
                  state: 'open',
                  identity: { provider: 'gitlab', repo: 'shop/api', number: 17 },
                  headSha: inspectableGit.headOid
                }
          }
        }
      },
      ws
    )

    expect(progress.members).toEqual([
      {
        memberKey: web.memberKey,
        workspace: 'git',
        branch: 'feature/current',
        review: { state: 'draft', identity: { provider: 'github', repo: 'shop/web', number: 42 } }
      },
      {
        memberKey: api.memberKey,
        workspace: 'git',
        branch: 'feature/current',
        review: { state: 'open', identity: { provider: 'gitlab', repo: 'shop/api', number: 17 } }
      },
      {
        memberKey: ws.members[2]?.memberKey,
        workspace: 'folder',
        branch: null,
        review: { state: 'not-applicable' }
      }
    ])
    expect(progress.sessions).toEqual([
      { sessionId: 'waiting-worker', state: 'waiting', waitingReason: 'Approve the migration' },
      { sessionId: 'idle-worker', state: 'idle', waitingReason: null }
    ])
    expect(ws).toEqual(before)
    expect(db.getWorkstream(ws.projectKey, ws.id)?.tracker?.id).toBe('QRK-42')
    expect(progress.currentStep).toBe('agents-waiting')
  })

  it('keeps remote paths off local inspection and distinguishes no review from unavailable or ended work', async () => {
    const ws = await createWork()
    const member = ws.members[0]
    const remote = ws.members[1]
    if (!member || !remote) {
      throw new Error('Missing fixture members')
    }
    remote.hostId = 'ssh:builder'
    ws.sessions = [
      session('offline', member),
      session('missing', member),
      session('stopped', member, '2026-12-22T13:00:00Z')
    ]
    const ports: Parameters<typeof readWorkstreamProgress>[0] = {
      workspaces: {
        async inspect(input) {
          if (input.workspaceId === 'folder:design') {
            return { ...inspectableGit, reachable: false, dirtyPaths: [] }
          }
          return { ...inspectableGit, dirtyPaths: [] }
        }
      },
      repositoryReviews: {
        async inspect() {
          return { state: 'none' }
        }
      },
      sessions: {
        async inspect(input) {
          if (input.sessionId === 'stopped') {
            throw new Error('Ended sessions should not be inspected')
          }
          if (input.sessionId === 'offline') {
            throw new Error('peer_offline')
          }
          return {
            found: false,
            state: 'missing',
            workspaceId: null,
            hostId: null,
            waitingReason: null
          }
        }
      }
    }
    const progress = await readWorkstreamProgress(ports, ws)
    expect(progress.members.map((item) => item.review.state)).toEqual([
      'none',
      'unavailable',
      'unavailable'
    ])
    expect(progress.members[1]?.workspace).toBe('unavailable')
    expect(progress.sessions.map((item) => item.state)).toEqual(['unavailable', 'missing', 'ended'])

    ports.repositoryReviews = {
      async inspect() {
        throw new Error('scope_denied')
      }
    }
    const denied = await readWorkstreamProgress(ports, ws)
    expect(denied.members[0]).toMatchObject({
      workspace: 'git',
      branch: 'feature/current',
      review: { state: 'not-granted' }
    })
    const olderHost = await readWorkstreamProgress({}, ws)
    expect(olderHost.members.every((item) => item.workspace === 'unavailable')).toBe(true)
    expect(olderHost.sessions[0]?.state).toBe('unavailable')
  })

  it('keeps a starting coordinator out of the worker list until its launch is saved', async () => {
    // the packaged-startup failure listed this unsaved coordinator as "Worker · claude · Idle".
    const homeId = 'quirky.workstreams:folder:checkout-cutover'
    const terminalId = 'term_b7884300-2141-4d25-a919-87fb6affc17c'
    const pendingLaunch: {
      finish?: (result: Awaited<ReturnType<Context['sessions']['launch']>>) => void
    } = {}
    const launch = vi.fn<Context['sessions']['launch']>(
      () =>
        new Promise((resolve) => {
          pendingLaunch.finish = resolve
        })
    )
    const directory = {
      sessions: [
        {
          sessionId: terminalId,
          workspaceId: homeId,
          workspaceName: 'checkout-cutover',
          agent: 'claude',
          title: 'claude',
          state: 'idle' as const,
          unavailable: null
        }
      ]
    }
    const workspaces: Context['workspaces'] = {
      createWorktree: vi.fn(),
      removeWorktree: vi.fn(),
      async createFolder() {
        return {
          status: 'created',
          workspaceId: homeId,
          hostId: 'local',
          path: '/home/checkout-cutover',
          createdFiles: []
        }
      },
      deleteFolder: vi.fn(),
      async inspect() {
        return { ...inspectableGit, kind: 'folder', branch: null, headOid: null, dirtyPaths: [] }
      },
      readFile: vi.fn(),
      writeFile: vi.fn(),
      copyFile: vi.fn(),
      createBareWorktree: vi.fn(),
      discardPreview: vi.fn(),
      discardWorktree: vi.fn()
    }
    const sessions: Context['sessions'] = {
      launch,
      stop: vi.fn(),
      async inspect() {
        return {
          found: false,
          state: 'missing',
          workspaceId: null,
          hostId: null,
          waitingReason: null
        }
      },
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
      async list() {
        return directory
      },
      send: vi.fn()
    }
    const ports = { workspaces, sessions }
    const lifecycle = new WorkstreamLifecycle(db, ports)
    const created = await lifecycle.create({
      operationId: 'create-checkout-cutover',
      projectKey: 'folder:workstreams-proof',
      name: 'Checkout Cutover',
      goal: 'Ship Workstreams plugin cleanly'
    })
    if (created.status !== 'created') {
      throw new Error(created.reason)
    }
    const read = () => {
      const ws = db.getWorkstream('folder:workstreams-proof', created.workstream.id)
      if (!ws) {
        throw new Error('Missing workstream')
      }
      return ws
    }

    expect(isCoordinatorStarting(created.workstream.id)).toBe(true)
    const starting = await reconcileWorkstreamCompletion(ports, db, read())
    expect(starting.workstream.status).toBe('active')
    expect(starting.progress.members[0]?.review.state).toBe('not-applicable')
    expect(starting.progress.sessions).toEqual([])
    expect(starting.progress.agentsIdle).toBe(false)
    expect(starting.progress.currentStep).toBe('coordinator-starting')

    pendingLaunch.finish?.({
      status: 'started',
      sessionId: terminalId,
      surface: 'terminal',
      agent: 'claude',
      model: null,
      startedAt: '2026-12-24T04:27:14.000Z'
    })
    await lifecycle.whenIdle()
    expect(isCoordinatorStarting(created.workstream.id)).toBe(false)
    const started = await reconcileWorkstreamCompletion(ports, db, read())
    expect(started.workstream.sessions).toMatchObject([
      { sessionId: terminalId, role: 'orchestrator' }
    ])
    expect(started.progress.sessions).toEqual([
      { sessionId: terminalId, state: 'idle', waitingReason: null }
    ])
    expect(started.progress.currentStep).toBeNull()
  })

  it('still lists an unregistered agent in the home folder when no coordinator is starting', async () => {
    const ws = await createWork()
    const home = ws.members[2]
    if (!home) {
      throw new Error('Missing folder member')
    }
    home.kind = 'home'
    ws.members = [home]
    const list = async () => ({
      sessions: [
        {
          sessionId: 'term_manual',
          workspaceId: home.workspaceId,
          workspaceName: 'design',
          agent: 'claude',
          title: 'claude',
          state: 'idle' as const,
          unavailable: null
        }
      ]
    })
    const ports: Parameters<typeof readWorkstreamProgress>[0] = {
      sessions: {
        async inspect() {
          throw new Error('No recorded sessions')
        },
        list
      }
    }
    expect((await readWorkstreamProgress(ports, ws)).sessions).toMatchObject([
      { sessionId: 'term_manual', role: 'worker', agent: 'claude', state: 'idle' }
    ])
    ws.orchestratorRestart = { ownerId: 'restarting', lifecycleEpoch: ws.lifecycleEpoch }
    expect((await readWorkstreamProgress(ports, ws)).sessions).toEqual([])
  })
})
