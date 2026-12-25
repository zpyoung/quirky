import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionStart } from '../../shared/plugins/session-operations'
import { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import { operationKey } from './plugin-operation-file'
import { dispatchReviewedStart } from './plugin-reviewed-starts'
import {
  catalog,
  CHAT_LAUNCH,
  fakeSessionHost,
  PLUGIN_KEY,
  PROJECT,
  reviewedStartPlugin,
  WORKTREE
} from './plugin-reviewed-starts.test-support'
import type { LaunchRow } from './plugin-session-launches'
import { dispatchScopedSessionOperation, type SessionOperationMethod } from './plugin-sessions'
import { sessionsOwner } from './plugin-sessions-owner'

const OPERATION = { projectKey: PROJECT, operationId: 'op-1' }
const LAUNCH = { ...OPERATION, workspaceId: WORKTREE, agent: 'claude', prompt: 'Fix it' }
const KEY = operationKey(PLUGIN_KEY, PROJECT, OPERATION.operationId)

let directory: string
let grants: string[]
let settings: object
let fake: ReturnType<typeof fakeSessionHost>

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'plugin-session-receipt-'))
  grants = [PROJECT]
  settings = { disabledTuiAgents: [], agentDefaultArgs: { claude: '' } }
  fake = fakeSessionHost()
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

// SAFETY: the owner reads only these store members on the paths under test.
const store = {
  getSettings: () => settings,
  getFolderWorkspaces: () => [],
  getAllWorktreeMeta: () => ({})
} as never

/** A host started on the same profile. Calling it again is a restart. */
function startHost(subject = reviewedStartPlugin()) {
  // SAFETY: the injected host replaces every runtime use.
  const owner = sessionsOwner(store, {} as never, directory, fake.host)
  const projectGrants = () => ({ [PLUGIN_KEY]: grants })
  const call = (method: SessionOperationMethod, input: unknown) =>
    dispatchScopedSessionOperation(
      subject,
      method,
      input,
      catalog,
      owner,
      new PluginExecutionLeaseRegistry(),
      () => {},
      undefined,
      projectGrants
    )
  return {
    launch: (patch: { reviewed?: SessionStart; interactive?: boolean } = {}) =>
      call('sessions.launch', { ...LAUNCH, ...patch }),
    agents: () => call('sessions.agents', { projectKey: PROJECT, workspaceId: WORKTREE }),
    inspect: (sessionId: string) => call('sessions.inspect', { projectKey: PROJECT, sessionId }),
    stop: (sessionId: string) => call('sessions.stop', { ...OPERATION, sessionId }),
    receipt: () =>
      dispatchReviewedStart(
        subject,
        'sessions.receipt',
        OPERATION,
        { catalog, sessions: owner, projectGrants },
        () => {}
      )
  }
}

const launchFile = () => join(directory, 'plugin-sessions.json')

function saveRow(patch: Partial<LaunchRow> = {}) {
  const row: LaunchRow = {
    pluginKey: PLUGIN_KEY,
    projectKey: PROJECT,
    workspaceId: WORKTREE,
    hostId: 'local',
    launchId: 'launch-1',
    ...patch
  }
  writeFileSync(launchFile(), JSON.stringify({ [KEY]: row }))
}

const launchCalls = () => fake.call.mock.calls.filter(([method]) => method === 'agent.launchReplay')

/** The plugin loses the project once its agent has started. */
function withdrawDuringLaunch() {
  const answer = fake.call.getMockImplementation()!
  fake.call.mockImplementation(async (...args) => {
    const result = await answer(...args)
    if (args[0] === 'agent.launchReplay') {
      grants = []
    }
    return result
  })
}

describe('sessions.receipt', () => {
  it('names a recorded session after a restart, and never launches', async () => {
    const first = startHost()
    expect(await first.receipt()).toEqual({ state: 'missing' })
    await first.launch()

    expect(await startHost().receipt()).toEqual({
      state: 'started',
      sessionId: 'chat-1',
      surface: 'chat',
      agent: 'claude',
      startedAt: expect.any(String),
      prompt: 'unconfirmed'
    })
    expect(launchCalls()).toHaveLength(1)
  })

  it('is pending until the launch has settled', async () => {
    const entered = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const answer = fake.call.getMockImplementation()!
    fake.call.mockImplementationOnce(async (...args) => {
      entered.resolve()
      await finish.promise
      return answer(...args)
    })
    const host = startHost()
    const launched = host.launch()
    try {
      await entered.promise
      expect(await host.receipt()).toEqual({ state: 'pending' })
    } finally {
      finish.resolve()
      await launched
    }
    expect(await host.receipt()).toMatchObject({ state: 'started' })
  })

  it('stays pending while the agent of a plugin that lost access is stopped', async () => {
    withdrawDuringLaunch()
    const host = startHost()
    const during: unknown[] = []
    fake.host.stopChat = async () => {
      grants = [PROJECT]
      during.push(await host.receipt())
    }

    await expect(host.launch()).rejects.toThrow('scope_denied')

    expect(during).toEqual([{ state: 'pending' }])
    expect(await host.receipt()).toEqual({ state: 'stopped' })
  })

  it('reads the host ledger when the launch reply was lost', async () => {
    saveRow()
    const host = startHost()
    expect(await host.receipt()).toEqual({ state: 'unknown' })

    fake.outcomes.set('launch-1', { status: 'failed' })
    expect(await host.receipt()).toEqual({ state: 'missing' })

    fake.outcomes.set('launch-1', { status: 'started', launch: CHAT_LAUNCH, recordedAt: 1000 })
    expect(await host.receipt()).toEqual({
      state: 'started',
      sessionId: 'chat-1',
      surface: 'chat',
      agent: 'claude',
      startedAt: '1970-01-01T00:00:01.000Z',
      prompt: 'unconfirmed'
    })

    fake.launchOutcome.mockRejectedValueOnce(new Error('ledger closed'))
    expect(await host.receipt()).toEqual({ state: 'unknown' })
    expect(launchCalls()).toEqual([])
  })

  it('looks at and stops a session whose launch reply was lost, once the ledger names it', async () => {
    saveRow()
    const stopChat = vi.spyOn(fake.host, 'stopChat')
    const host = startHost()
    expect(await host.inspect('chat-1')).toMatchObject({ found: false, state: 'missing' })
    expect(await host.stop('chat-1')).toEqual({ status: 'not_found' })

    fake.outcomes.set('launch-1', { status: 'started', launch: CHAT_LAUNCH, recordedAt: 1000 })
    expect(await host.inspect('chat-2')).toMatchObject({ found: false })
    expect(await host.inspect('chat-1')).toMatchObject({
      found: true,
      state: 'idle',
      workspaceId: WORKTREE
    })
    expect(await host.stop('chat-1')).toEqual({ status: 'stopped' })
    expect(stopChat).toHaveBeenCalledExactlyOnceWith('chat-1')
    expect(launchCalls()).toEqual([])
  })

  describe('a terminal whose launch reply was lost', () => {
    const launch = {
      ...CHAT_LAUNCH,
      outcome: { kind: 'terminal' as const, handle: 'term-1' }
    }

    beforeEach(() => {
      saveRow()
      fake.outcomes.set('launch-1', { status: 'started', launch, recordedAt: 0 })
    })

    /** Answers one look at the terminals with the agent in it. */
    const listOnce = () =>
      fake.call.mockResolvedValueOnce({
        ok: true,
        result: {
          terminals: [
            {
              handle: 'term-1',
              quirkySessionId: 'session-1',
              worktreeId: WORKTREE,
              worktreePath: '/work/a',
              title: null,
              writable: true,
              agentIdentity: 'codex'
            }
          ]
        }
      })

    it('keeps its lasting id once the terminal is gone, also after a restart', async () => {
      listOnce()
      expect(await startHost().receipt()).toMatchObject({
        sessionId: 'session-1',
        surface: 'terminal',
        agent: 'codex'
      })

      const host = startHost()
      expect(await host.receipt()).toMatchObject({ sessionId: 'session-1', agent: null })
      expect(await host.inspect('session-1')).toMatchObject({ found: true, state: 'ended' })
      expect(await host.stop('session-1')).toEqual({ status: 'stopped' })
    })

    it('keeps its handle as its id when it was asked for before the terminal was listed', async () => {
      const host = startHost()
      expect(await host.receipt()).toMatchObject({ sessionId: 'term-1', agent: null })

      listOnce()
      expect(await host.receipt()).toMatchObject({ sessionId: 'term-1', agent: 'codex' })
      expect(await host.inspect('term-1')).toMatchObject({ found: true })
    })

    it('keeps its id when the launch is sent again', async () => {
      listOnce()
      const host = startHost()
      expect(await host.receipt()).toMatchObject({ sessionId: 'session-1' })

      const answer = fake.call.getMockImplementation()!
      fake.call.mockImplementation(async (...args) =>
        args[0] === 'agent.launchReplay' ? { ok: true, result: launch } : answer(...args)
      )
      expect(await host.launch()).toMatchObject({ status: 'started', sessionId: 'session-1' })
    })
  })

  it.each([
    [{ outcome: 'journaled', messageId: 'm-1' }, 'sent'],
    [{ outcome: 'handed-to-terminal' }, 'sent'],
    [{ outcome: 'not-delivered' }, 'missed'],
    [{ outcome: 'unconfirmed' }, 'unconfirmed']
  ] as const)('reports a prompt recorded as %o', async (disposal, prompt) => {
    saveRow()
    fake.outcomes.set('launch-1', {
      status: 'started',
      launch: { ...CHAT_LAUNCH, prompt: { delivery: 'submit', ...disposal } },
      recordedAt: 0
    })

    expect(await startHost().receipt()).toMatchObject({ state: 'started', prompt })
  })

  it('remembers a stopped agent across a restart until the operation launches again', async () => {
    withdrawDuringLaunch()
    const stopChat = vi.spyOn(fake.host, 'stopChat')
    await expect(startHost().launch()).rejects.toThrow('scope_denied')
    expect(stopChat).toHaveBeenCalledExactlyOnceWith('chat-1')

    fake = fakeSessionHost()
    grants = [PROJECT]
    const restarted = startHost()
    expect(await restarted.receipt()).toEqual({ state: 'stopped' })

    await restarted.launch()
    expect(await restarted.receipt()).toMatchObject({ state: 'started' })
  })

  it('stays started when the agent could not be stopped', async () => {
    withdrawDuringLaunch()
    fake.host.stopChat = async () => {
      throw new Error('still running')
    }
    const host = startHost()
    await expect(host.launch()).rejects.toThrow('still running')

    grants = [PROJECT]
    expect(await host.receipt()).toMatchObject({ state: 'started', sessionId: 'chat-1' })
  })

  it('answers nothing once the project is withdrawn, even while it reads', async () => {
    saveRow()
    fake.launchOutcome.mockImplementationOnce(async () => {
      grants = []
      return { status: 'started', launch: CHAT_LAUNCH, recordedAt: 0 }
    })
    const host = startHost()
    await expect(host.receipt()).rejects.toThrow('scope_denied')
    await expect(host.receipt()).rejects.toThrow('scope_denied')
    expect(fake.launchOutcome).toHaveBeenCalledTimes(1)
  })
})

describe('reviewed launches', () => {
  it.each<[SessionStart, object]>([
    [
      { surface: 'chat', permissionMode: 'ask' },
      { surface: 'chat', sessionOptions: { permissionMode: 'ask' } }
    ],
    [
      { surface: 'terminal', permissionMode: 'ask' },
      { surface: 'terminal', sessionOptions: { permissionMode: 'ask' } }
    ],
    [
      { surface: 'terminal', permissionMode: 'plan' },
      { surface: 'terminal', sessionOptions: { permissionMode: 'plan' } }
    ]
  ])('starts exactly as reviewed: %o', async (reviewed, wire) => {
    expect(await startHost().launch({ reviewed })).toMatchObject({ status: 'started' })
    expect(launchCalls()).toEqual([['agent.launchReplay', expect.objectContaining(wire)]])
  })

  it('names no surface or permission when nothing was reviewed', async () => {
    await startHost().launch()
    const [[, wire]] = launchCalls()
    expect(wire).not.toHaveProperty('surface')
    expect(wire).not.toHaveProperty('sessionOptions')
  })

  it('refuses permissions that changed after the review before it records anything', async () => {
    const reviewed: SessionStart = { surface: 'terminal', permissionMode: 'ask' }
    settings = { disabledTuiAgents: [], agentDefaultArgs: {} }
    const host = startHost()

    expect(await host.launch({ reviewed })).toMatchObject({
      status: 'refused',
      code: 'agent_unavailable'
    })
    expect(await host.receipt()).toEqual({ state: 'missing' })
    expect(() => readFileSync(launchFile())).toThrow('ENOENT')
    expect(launchCalls()).toEqual([])
  })

  it('replays a launch it recorded, whatever the permissions became since', async () => {
    const reviewed: SessionStart = { surface: 'terminal', permissionMode: 'ask' }
    const started = await startHost().launch({ reviewed })
    settings = { disabledTuiAgents: [], agentDefaultArgs: {} }

    expect(await startHost().launch({ reviewed })).toEqual(started)
    expect(launchCalls()).toHaveLength(1)
  })

  it('rejects a reviewed chat that must also run in a terminal', async () => {
    const reviewed: SessionStart = { surface: 'chat', permissionMode: 'ask' }
    await expect(startHost().launch({ reviewed, interactive: true })).rejects.toThrow(
      'An interactive session runs in a terminal'
    )
  })
})

describe('sessions.agents starts', () => {
  const agent = { id: 'claude', label: 'Claude', isDefault: true }

  it('lists the ways an agent starts, with a chat only where one opens', async () => {
    const terminals = [
      { surface: 'terminal', permissionMode: 'ask' },
      { surface: 'terminal', permissionMode: 'plan' }
    ]
    expect(await startHost().agents()).toEqual({
      agents: [{ ...agent, starts: [{ surface: 'chat', permissionMode: 'ask' }, ...terminals] }]
    })

    const answer = fake.call.getMockImplementation()!
    fake.call.mockImplementation(async (method, ...rest) =>
      method === 'agentSession.createSupport'
        ? { ok: true, result: { supported: false } }
        : answer(method, ...rest)
    )
    expect(await startHost().agents()).toEqual({ agents: [{ ...agent, starts: terminals }] })
  })

  it('answers a plugin without the contract as before', async () => {
    expect(await startHost(reviewedStartPlugin({ contract: false })).agents()).toEqual({
      agents: [agent]
    })
    expect(fake.call.mock.calls.map(([method]) => method)).toEqual(['preflight.detectAgents'])
  })
})
