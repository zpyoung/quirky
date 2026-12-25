import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { parsePluginManifest } from '../../shared/plugins/plugin-manifest'
import { authorizeSource } from './plugin-source-identity'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import { dispatchScopedSessionOperation, type SessionOperationMethod } from './plugin-sessions'
import { sessionsOwner } from './plugin-sessions-owner'
import { toolSourceResolver } from './plugin-session-tool-scope'
import { verifiedToolSource } from './plugin-tool-source'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../shared/constants'
import type { PluginSessionRuntime } from './plugin-session-runtime'
import { operationKey } from './plugin-operation-file'

const PLUGIN_KEY = 'quirky.probe'
const WORKTREE_A = 'repo-a::/work/a'
const WORKTREE_B = 'repo-b::/work/b'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function profile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-sessions-'))
  tempDirs.push(dir)
  return dir
}

function plugin(directory = true): ValidDiscoveredPlugin {
  const parsed = parsePluginManifest({
    manifestVersion: 1,
    pluginApi: 2,
    publisher: 'quirky',
    id: 'probe',
    name: 'Probe',
    version: '1.0.0',
    engines: { quirky: '>=1.0.0' },
    main: 'worker.mjs',
    requires: {
      commands: 1,
      invocation: 1,
      projects: 1,
      sessions: 1,
      ...(directory ? { 'sessions.directory': 1 } : {})
    },
    capabilities: [{ kind: 'projects:read' }, { kind: 'sessions:manage' }],
    contributes: { commands: [{ id: 'probe.run', title: 'Probe' }] }
  })
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  const authorized = authorizeSource(
    {
      pluginKey: PLUGIN_KEY,
      manifest: parsed.manifest,
      rootDir: '/tmp/probe',
      generation: 'gen-1',
      contentHash: 'b'.repeat(64),
      consentFingerprint: 'd'.repeat(64),
      isDev: false
    },
    'installed',
    { projectId: 'project:a', projectGrants: { [PLUGIN_KEY]: ['project:a', 'project:b'] } }
  )
  if ('error' in authorized) {
    throw new Error(authorized.error)
  }
  return authorized
}

const catalog = async () => ({
  projects: ['a', 'b'].map((id) => ({ id, displayName: id, sourceRepoIds: [`repo-${id}`] })),
  groups: [],
  folders: [],
  worktrees: [
    { id: WORKTREE_A, repoId: 'repo-a', projectId: 'a' },
    { id: WORKTREE_B, repoId: 'repo-b', projectId: 'b' }
  ],
  repos: [
    { id: 'repo-a', projectGroupId: null },
    { id: 'repo-b', projectGroupId: null }
  ]
})

function fakeHost() {
  const call = vi.fn<PluginSessionRuntime['call']>(async (method) => {
    if (method === 'agent.launchReplay') {
      return {
        ok: true,
        result: {
          outcome: { kind: 'structured', sessionId: 'chat-new', handle: 'tab-new' },
          worktreeId: WORKTREE_A,
          receipt: { mode: 'structured', preferred: 'structured', reason: 'requested', detail: '.' }
        }
      }
    }
    return method === 'terminal.list'
      ? { ok: true, result: { terminals: [] } }
      : { ok: false, code: 'unexpected', message: method }
  })
  const host: PluginSessionRuntime = {
    call,
    chats: async () => [
      {
        sessionId: 'chat-b',
        workspaceId: WORKTREE_B,
        agent: 'claude',
        name: 'Other project',
        open: true,
        running: false,
        state: 'idle'
      }
    ],
    unservedReason: async (key) => (key === WORKTREE_B ? 'On an SSH host.' : null),
    paneHandle: () => null,
    isAsleep: () => false,
    renameChat: async () => {},
    stopChat: async () => {},
    launchOutcome: async () => ({ status: 'unknown' })
  }
  return { host, call }
}

// SAFETY: the owner reads only these store members on the paths under test.
const store = {
  getSettings: () => ({ disabledTuiAgents: [] }),
  getFolderWorkspaces: () => [],
  getAllWorktreeMeta: () => ({})
} as never
// SAFETY: the injected host replaces every runtime use.
const runtime = {} as never

function dispatch(
  subject: ValidDiscoveredPlugin,
  owner: ReturnType<typeof sessionsOwner>,
  method: SessionOperationMethod,
  input: unknown
) {
  return dispatchScopedSessionOperation(
    subject,
    method,
    input,
    catalog,
    owner,
    new PluginExecutionLeaseRegistry(),
    () => {}
  )
}

const launch = {
  operationId: 'op-1',
  projectKey: 'project:a',
  workspaceId: WORKTREE_A,
  agent: 'claude',
  prompt: 'Fix it'
}

describe('plugin sessions', () => {
  it('starts one agent per operation, across a restart', async () => {
    const directory = profile()
    const { host, call } = fakeHost()
    const first = sessionsOwner(store, runtime, directory, host)

    const [one, two] = await Promise.all([
      dispatch(plugin(), first, 'sessions.launch', launch),
      dispatch(plugin(), first, 'sessions.launch', launch)
    ])
    const restarted = await dispatch(
      plugin(),
      sessionsOwner(store, runtime, directory, host),
      'sessions.launch',
      launch
    )

    expect(one).toMatchObject({ status: 'started', sessionId: 'chat-new', surface: 'chat' })
    expect(two).toEqual(one)
    expect(restarted).toEqual(one)
    expect(call).toHaveBeenCalledTimes(1)
    expect(call).toHaveBeenCalledWith(
      'agent.launchReplay',
      expect.objectContaining({
        target: { kind: 'existing', worktree: `id:${WORKTREE_A}` },
        prompt: { text: 'Fix it', delivery: 'submit' }
      })
    )
  })

  it('replays an unknown launch with its original operation after a host restart', async () => {
    const directory = profile()
    const { host, call } = fakeHost()
    const original = call.getMockImplementation()!
    call.mockImplementationOnce(async () => ({
      ok: false,
      code: 'agent_session_operation_unknown',
      message: 'The launch may have completed.'
    }))
    const first = sessionsOwner(store, runtime, directory, host)
    await expect(dispatch(plugin(), first, 'sessions.launch', launch)).rejects.toThrow(
      'Launch outcome unknown'
    )
    const restarted = sessionsOwner(store, runtime, directory, host)
    call.mockImplementation(original)
    expect(await dispatch(plugin(), restarted, 'sessions.launch', launch)).toMatchObject({
      status: 'started',
      sessionId: 'chat-new'
    })
    expect(call.mock.calls[1]).toEqual(call.mock.calls[0])
  })

  it('allows an independent launch in the same workspace while another operation is in flight', async () => {
    const { host, call } = fakeHost()
    const entered = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const original = call.getMockImplementation()!
    call.mockImplementationOnce(async (...args) => {
      entered.resolve()
      await finish.promise
      return original(...args)
    })
    const owner = sessionsOwner(store, runtime, profile(), host)
    const first = dispatch(plugin(), owner, 'sessions.launch', launch)
    try {
      await entered.promise
      expect(
        await dispatch(plugin(), owner, 'sessions.launch', { ...launch, operationId: 'second' })
      ).toMatchObject({ status: 'started' })
      expect(call).toHaveBeenCalledTimes(2)
    } finally {
      finish.resolve()
      await first
    }
  })

  it('does not block a new operation on a leftover row from an older refused launch', async () => {
    const directory = profile()
    writeFileSync(
      join(directory, 'plugin-sessions.json'),
      JSON.stringify({
        [operationKey(PLUGIN_KEY, launch.projectKey, launch.operationId)]: {
          pluginKey: PLUGIN_KEY,
          projectKey: launch.projectKey,
          workspaceId: launch.workspaceId,
          hostId: 'local',
          launchId: 'old-refused-launch'
        }
      })
    )
    const { host, call } = fakeHost()
    expect(
      await dispatch(plugin(), sessionsOwner(store, runtime, directory, host), 'sessions.launch', {
        ...launch,
        operationId: 'replacement'
      })
    ).toMatchObject({ status: 'started', sessionId: 'chat-new' })
    expect(call).toHaveBeenCalledTimes(1)
    expect(call).toHaveBeenCalledWith(
      'agent.launchReplay',
      expect.objectContaining({ operationId: expect.not.stringMatching(/^old-refused-launch$/) })
    )
  })

  it('allows a new operation after the host definitively refuses to launch', async () => {
    const directory = profile()
    const { host, call } = fakeHost()
    call.mockImplementationOnce(async () => ({
      ok: false,
      code: 'agent_unavailable',
      message: 'The agent could not be started.'
    }))
    const first = sessionsOwner(store, runtime, directory, host)
    expect(await dispatch(plugin(), first, 'sessions.launch', launch)).toMatchObject({
      status: 'refused',
      code: 'launch_failed'
    })
    expect(JSON.parse(readFileSync(join(directory, 'plugin-sessions.json'), 'utf8'))).toEqual({})
    expect(
      await dispatch(plugin(), sessionsOwner(store, runtime, directory, host), 'sessions.launch', {
        ...launch,
        operationId: 'replacement'
      })
    ).toMatchObject({ status: 'started', sessionId: 'chat-new' })
  })

  it('keeps custody of a cross-project stage worker with its requesting workstream across restart', async () => {
    const directory = profile()
    const { host, call } = fakeHost()
    host.unservedReason = async () => null
    host.chats = async () => [
      {
        sessionId: 'chat-new',
        workspaceId: WORKTREE_B,
        agent: 'claude',
        name: 'Stage worker',
        open: true,
        running: false,
        state: 'idle'
      }
    ]
    host.stopChat = vi.fn(async () => {})
    const params = { ...launch, workspaceId: `worktree:${WORKTREE_B}` }
    const subject = plugin()
    const launchWorker = (owner: ReturnType<typeof sessionsOwner>) =>
      dispatchScopedSessionOperation(
        subject,
        'sessions.launch',
        params,
        catalog,
        owner,
        new PluginExecutionLeaseRegistry(),
        () => {},
        async (query) => ({ ...query, projectKey: 'project:b' })
      )
    const first = await launchWorker(sessionsOwner(store, runtime, directory, host))
    const restarted = sessionsOwner(store, runtime, directory, host)
    expect(await launchWorker(restarted)).toEqual(first)
    expect(call).toHaveBeenCalledExactlyOnceWith(
      'agent.launchReplay',
      expect.objectContaining({ target: { kind: 'existing', worktree: `id:${WORKTREE_B}` } })
    )
    expect(
      await dispatch(subject, restarted, 'sessions.inspect', {
        projectKey: 'project:a',
        sessionId: 'chat-new'
      })
    ).toMatchObject({ found: true, state: 'idle', workspaceId: params.workspaceId })
    expect(
      await dispatch(subject, restarted, 'sessions.stop', {
        projectKey: 'project:a',
        sessionId: 'chat-new',
        operationId: 'stop-stage'
      })
    ).toEqual({ status: 'stopped' })
    expect(host.stopChat).toHaveBeenCalledExactlyOnceWith('chat-new')
  })

  it('reuses the launch id after a lost reply', async () => {
    const directory = profile()
    const { host, call } = fakeHost()
    call.mockRejectedValueOnce(new Error('connection lost'))

    await expect(
      dispatch(plugin(), sessionsOwner(store, runtime, directory, host), 'sessions.launch', launch)
    ).rejects.toThrow('connection lost')
    await dispatch(
      plugin(),
      sessionsOwner(store, runtime, directory, host),
      'sessions.launch',
      launch
    )

    expect(call.mock.calls[1]?.[1]).toEqual(call.mock.calls[0]?.[1])
  })

  it.each(['project:a', 'folder:notes'])(
    'binds a plugin-folder terminal to its launch project %s, not another approved project',
    async (projectKey) => {
      const directory = profile()
      const workspaceId = `${PLUGIN_KEY}:folder:home`
      mkdirSync(join(directory, 'plugin-workspaces', PLUGIN_KEY, 'home'), { recursive: true })
      const terminal = {
        agent: 'claude',
        terminalHandle: 'term-orchestrator',
        paneKey: 'tab-orchestrator:leaf-orchestrator',
        processIncarnation: 'live-process',
        sessionId: `pty_agent_${'a'.repeat(64)}`,
        worktreeId: FLOATING_TERMINAL_WORKTREE_ID
      }
      const { host, call } = fakeHost()
      call.mockResolvedValueOnce({
        ok: true,
        result: {
          outcome: { kind: 'terminal', handle: terminal.terminalHandle, paneKey: terminal.paneKey },
          worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
          receipt: { mode: 'terminal', preferred: 'terminal', reason: 'requested', detail: '.' }
        }
      })
      call.mockResolvedValueOnce({
        ok: true,
        result: {
          terminals: [
            {
              handle: terminal.terminalHandle,
              quirkySessionId: terminal.sessionId,
              worktreeId: terminal.worktreeId,
              worktreePath: join(directory, 'plugin-workspaces', PLUGIN_KEY, 'home'),
              title: null,
              writable: true
            }
          ]
        }
      })
      const started = await sessionsOwner(store, runtime, directory, host).launch(PLUGIN_KEY, {
        ...launch,
        projectKey,
        workspaceId
      })
      expect(started.status).toBe('started')
      const target: ValidDiscoveredPlugin = {
        ...plugin(),
        projectScopes: [projectKey, 'project:b'],
        manifest: {
          ...plugin().manifest,
          requires: { ...plugin().manifest.requires, toolSource: 1 },
          capabilities: [...plugin().manifest.capabilities, { kind: 'toolSource:read' }]
        }
      }
      let approved = true
      let agent = terminal
      const resolver = toolSourceResolver(
        { userDataPath: directory, projectCatalog: catalog },
        () => agent,
        (owner) =>
          approved && owner === PLUGIN_KEY ? { ...plugin(), projectScopes: [projectKey] } : null
      )
      const source = await verifiedToolSource(target, projectKey, resolver)
      expect(source).toEqual({
        agent: 'claude',
        session: expect.stringMatching(/^[a-f0-9]{64}$/),
        workspace: `folder:${workspaceId}`
      })
      agent = { ...terminal, terminalHandle: 'recovered-terminal' }
      expect(await verifiedToolSource(target, projectKey, resolver)).toMatchObject({
        agent: 'claude',
        workspace: `folder:${workspaceId}`
      })
      agent = terminal
      await expect(verifiedToolSource(target, 'project:b', resolver)).rejects.toThrow(
        'scope_denied'
      )
      approved = false
      await expect(verifiedToolSource(target, projectKey, resolver)).rejects.toThrow('scope_denied')
      approved = true
      for (const changed of [
        { terminalHandle: 'unrelated-terminal', sessionId: 'unrelated-session' },
        { sessionId: 'replacement-in-same-pane' },
        { paneKey: 'another-pane' },
        { agent: 'codex' }
      ]) {
        agent = { ...terminal, ...changed }
        await expect(verifiedToolSource(target, projectKey, resolver)).rejects.toThrow(
          'scope_denied'
        )
      }
      agent = terminal
      await expect(
        verifiedToolSource(target, projectKey, {
          ...resolver,
          ownedWorkspace: async (key, caller) => {
            const owned = await resolver.ownedWorkspace?.(key, caller)
            agent = { ...terminal, processIncarnation: 'replaced' }
            return owned
          }
        })
      ).rejects.toThrow('scope_denied')
    }
  )

  it('refuses to send into another project the plugin also holds', async () => {
    const { host, call } = fakeHost()
    const owner = sessionsOwner(store, runtime, profile(), host)

    const sent = await dispatch(plugin(), owner, 'sessions.send', {
      operationId: 'op-2',
      projectKey: 'project:a',
      sessionId: 'chat-b',
      prompt: 'hello'
    })

    expect(sent).toMatchObject({ status: 'refused', code: 'not_found' })
    expect(call.mock.calls.map(([method]) => method)).not.toContain('agent.send')
  })

  it('reports an agent that never got its prompt as started, also on replay', async () => {
    const { host, call } = fakeHost()
    call.mockResolvedValueOnce({
      ok: true,
      result: {
        outcome: { kind: 'structured', sessionId: 'chat-new', handle: 'tab-new' },
        worktreeId: WORKTREE_A,
        receipt: { mode: 'structured', preferred: 'structured', reason: 'requested', detail: '.' },
        prompt: { delivery: 'submit', outcome: 'not-delivered' }
      }
    })
    const owner = sessionsOwner(store, runtime, profile(), host)

    const first = await dispatch(plugin(), owner, 'sessions.launch', launch)

    expect(first).toMatchObject({ status: 'started', promptDelivered: false })
    expect(await dispatch(plugin(), owner, 'sessions.launch', launch)).toEqual(first)
    expect(call).toHaveBeenCalledTimes(1)
  })

  it('refuses an SSH workspace before anything starts', async () => {
    const { host, call } = fakeHost()
    const owner = sessionsOwner(store, runtime, profile(), host)

    const launched = await dispatch(plugin(), owner, 'sessions.launch', {
      ...launch,
      projectKey: 'project:b',
      workspaceId: WORKTREE_B
    })

    expect(launched).toMatchObject({ status: 'refused', code: 'peer_offline' })
    await expect(
      dispatch(plugin(), owner, 'sessions.agents', { projectKey: 'project:b' })
    ).rejects.toThrow('On an SSH host.')
    expect(call).not.toHaveBeenCalled()
  })

  it('refuses the directory without sessions.directory@1', async () => {
    const owner = sessionsOwner(store, runtime, profile(), fakeHost().host)

    await expect(
      dispatch(plugin(false), owner, 'sessions.list', { projectKey: 'project:a' })
    ).rejects.toThrow('unsupported_contract')
  })

  it('replays a recorded launch past the worker cap, and only with the same settings', async () => {
    const { host, call } = fakeHost()
    const owner = sessionsOwner(store, runtime, profile(), host)
    const subject = plugin()
    const leases = new PluginExecutionLeaseRegistry()
    leases.acquire(subject.pluginKey, subject.generation ?? '', {
      operationId: 'lease-op',
      leaseId: 'lease-1',
      projectKey: 'project:a',
      allowedWorkspaceIds: [WORKTREE_A],
      maxConcurrentWorkers: 1,
      allowExpansion: false,
      ttlMs: 60_000
    })
    const send = (patch: Partial<typeof launch> & { model?: string } = {}) =>
      dispatchScopedSessionOperation(
        subject,
        'sessions.launch',
        { ...launch, leaseId: 'lease-1', ...patch },
        catalog,
        owner,
        leases,
        () => {}
      )

    const first = await send()

    expect(await send()).toEqual(first)
    expect(await send({ operationId: 'op-2' })).toMatchObject({ code: 'worker_cap_reached' })
    for (const changed of [{ agent: 'codex' }, { model: 'other' }]) {
      expect(await send(changed)).toMatchObject({ status: 'refused', code: 'launch_failed' })
    }
    expect(call).toHaveBeenCalledTimes(1)
  })

  it('asks for a chat whose tab is already hidden to be closed, and passes on a failure', async () => {
    const directory = profile()
    const { host } = fakeHost()
    // a close still running has hidden the tab and not yet proved the exit.
    host.chats = async () => [
      {
        sessionId: 'chat-new',
        workspaceId: WORKTREE_A,
        agent: 'claude',
        name: null,
        open: false,
        running: false,
        state: 'idle'
      }
    ]
    host.stopChat = async () => {
      throw new Error('The session is still attached.')
    }
    const owner = sessionsOwner(store, runtime, directory, host)
    await dispatch(plugin(), owner, 'sessions.launch', launch)

    await expect(
      dispatch(plugin(), owner, 'sessions.stop', {
        operationId: 'stop-1',
        projectKey: 'project:a',
        sessionId: 'chat-new'
      })
    ).rejects.toThrow('still attached')
  })

  it('calls a chat ended once its tab was closed, though its host still holds it', async () => {
    const { host } = fakeHost()
    host.chats = async () => [
      {
        sessionId: 'chat-new',
        workspaceId: WORKTREE_A,
        agent: 'claude',
        name: null,
        open: false,
        running: true,
        state: 'idle'
      }
    ]
    const owner = sessionsOwner(store, runtime, profile(), host)
    await dispatch(plugin(), owner, 'sessions.launch', launch)

    const target = { projectKey: 'project:a', sessionId: 'chat-new' }
    expect(await dispatch(plugin(), owner, 'sessions.inspect', target)).toMatchObject({
      state: 'ended'
    })
    expect(await dispatch(plugin(), owner, 'sessions.list', { projectKey: 'project:a' })).toEqual({
      sessions: []
    })
  })

  it('takes no terminal as stopped while the process listing cannot be read', async () => {
    const directory = profile()
    const { host, call } = fakeHost()
    call.mockImplementation(async (method, params) => {
      if (method === 'agent.launchReplay') {
        return {
          ok: true,
          result: {
            outcome: { kind: 'terminal', handle: 'term-1' },
            worktreeId: WORKTREE_A,
            receipt: { mode: 'terminal', preferred: 'terminal', reason: 'requested', detail: '.' }
          }
        }
      }
      return z.object({ requireFreshPtyLiveness: z.boolean().optional() }).parse(params)
        .requireFreshPtyLiveness
        ? { ok: false, code: 'runtime_error', message: 'terminal_liveness_unavailable' }
        : { ok: true, result: { terminals: [] } }
    })
    const owner = sessionsOwner(store, runtime, directory, host)
    await dispatch(plugin(), owner, 'sessions.launch', launch)

    await expect(
      dispatch(plugin(), owner, 'sessions.stop', {
        operationId: 'stop-1',
        projectKey: 'project:a',
        sessionId: 'term-1'
      })
    ).rejects.toThrow('terminal_liveness_unavailable')
  })

  it.each([
    { name: 'reads again when another listing overtakes the fresh one', overtaken: 1 },
    { name: 'fails when no fresh one can be read', overtaken: Infinity }
  ])('lists sessions beside an unconfirmed folder launch: $name', async ({ overtaken }) => {
    const directory = profile()
    const workspaceId = `${PLUGIN_KEY}:folder:home`
    mkdirSync(join(directory, 'plugin-workspaces', PLUGIN_KEY, 'home'), { recursive: true })
    const { host, call } = fakeHost()
    let failures = 0
    call.mockImplementation(async (method, params) => {
      if (method === 'agent.launchReplay') {
        return { ok: false, code: 'agent_session_operation_unknown', message: 'Not confirmed.' }
      }
      const { requireFreshPtyLiveness: fresh } = z
        .object({ requireFreshPtyLiveness: z.boolean().optional() })
        .parse(params)
      if (fresh && failures < overtaken) {
        failures += 1
        return { ok: false, code: 'runtime_error', message: 'terminal_liveness_unavailable' }
      }
      return { ok: true, result: { terminals: [] } }
    })
    const owner = sessionsOwner(store, runtime, directory, host)
    const list = () => dispatch(plugin(), owner, 'sessions.list', { projectKey: 'project:a' })
    await expect(list()).resolves.toMatchObject({ sessions: [] })
    expect(failures).toBe(0)
    await expect(
      dispatch(plugin(), owner, 'sessions.launch', { ...launch, workspaceId })
    ).rejects.toThrow('Launch outcome unknown')

    await (overtaken === 1
      ? expect(list()).resolves.toMatchObject({ sessions: [] })
      : expect(list()).rejects.toThrow('terminal_liveness_unavailable'))
  })

  it.each([
    { became: 'failed', outcome: { status: 'failed' as const }, sessions: [] },
    {
      became: 'started',
      outcome: {
        status: 'started' as const,
        recordedAt: 1,
        launch: {
          outcome: { kind: 'terminal' as const, handle: 'term-1' },
          worktreeId: WORKTREE_A,
          receipt: {
            mode: 'terminal' as const,
            preferred: 'terminal' as const,
            reason: 'requested' as const,
            detail: '.'
          }
        }
      },
      sessions: [{ sessionId: 'term-1', state: 'active', unavailable: null }]
    }
  ])(
    'lists sessions as usual once a lost folder launch is known to have $became',
    async ({ outcome, sessions }) => {
      const directory = profile()
      const { host, call } = fakeHost()
      host.launchOutcome = async () => outcome
      call.mockImplementation(async (method, params) => {
        if (method === 'agent.launchReplay') {
          return { ok: false, code: 'agent_session_operation_unknown', message: 'Not confirmed.' }
        }
        if (method === 'terminal.agentStatus') {
          return {
            ok: true,
            result: { agentStatus: { isRunningAgent: true, status: 'working' } }
          }
        }
        return z.object({ requireFreshPtyLiveness: z.boolean().optional() }).parse(params)
          .requireFreshPtyLiveness
          ? { ok: false, code: 'runtime_error', message: 'terminal_liveness_unavailable' }
          : {
              ok: true,
              result: {
                terminals: sessions.map(({ sessionId }) => ({
                  handle: sessionId,
                  quirkySessionId: sessionId,
                  worktreeId: 'floating',
                  worktreePath: '/',
                  title: 'Claude',
                  writable: true
                }))
              }
            }
      })
      const owner = sessionsOwner(store, runtime, directory, host)
      const workspaceId = `${PLUGIN_KEY}:folder:home`
      mkdirSync(join(directory, 'plugin-workspaces', PLUGIN_KEY, 'home'), { recursive: true })
      await expect(
        dispatch(plugin(), owner, 'sessions.launch', { ...launch, workspaceId })
      ).rejects.toThrow('Launch outcome unknown')

      await expect(
        dispatch(plugin(), owner, 'sessions.list', { projectKey: 'project:a' })
      ).resolves.toMatchObject({ sessions })
    }
  )

  it.each([
    { left: 'still runs', survives: true },
    { left: 'has gone', survives: false }
  ])(
    'settles a close that ended no process by whether that process $left',
    async ({ survives }) => {
      const { host, call } = fakeHost()
      const terminal = {
        handle: 'term-1',
        tabId: 'tab-1',
        worktreeId: WORKTREE_A,
        worktreePath: '/work/a',
        title: 'Claude',
        writable: true
      }
      let terminals = [terminal]
      call.mockImplementation(async (method) => {
        if (method === 'agent.launchReplay') {
          return {
            ok: true,
            result: {
              outcome: { kind: 'terminal', handle: 'term-1' },
              worktreeId: WORKTREE_A,
              receipt: { mode: 'terminal', preferred: 'terminal', reason: 'requested', detail: '.' }
            }
          }
        }
        if (method === 'terminal.close') {
          // the tab is gone either way; a surviving process stays listed without one.
          terminals = survives ? [{ ...terminal, tabId: 'pty:pty-1' }] : []
          return {
            ok: true,
            result: {
              close: {
                handle: 'term-1',
                tabId: 'tab-1',
                ptyKilled: false,
                ptyStopVerdict: 'unverifiable',
                ptyStopReason: 'the kill timed out'
              }
            }
          }
        }
        return { ok: true, result: { terminals } }
      })
      const owner = sessionsOwner(store, runtime, profile(), host)
      await dispatch(plugin(), owner, 'sessions.launch', launch)

      const stopping = dispatch(plugin(), owner, 'sessions.stop', {
        operationId: 'stop-1',
        projectKey: 'project:a',
        sessionId: 'term-1'
      })

      await (survives
        ? expect(stopping).rejects.toThrow('could not be confirmed stopped: the kill timed out.')
        : expect(stopping).resolves.toEqual({ status: 'stopped' }))
    }
  )
})
