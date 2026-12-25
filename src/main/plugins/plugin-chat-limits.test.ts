import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session-journal-types'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session-mutation-envelope'
import { claudeProviderHandle } from '../../shared/agent-session-provider-handle-encoding'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import {
  sessionReadChatResult,
  sessionStartChatResult,
  type SessionReadChatResult
} from '../../shared/plugins/session-chats'
import {
  HOST_TEST_NOW,
  hostTestMessage,
  hostTestOperationId
} from '../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { StructuredAgentSessionHostDeps } from '../native-chat/agent-session-wire/structured-agent-session-host-types'
import {
  createRestTestRig,
  IDLE_MS,
  REST_TEST_CALLER,
  sweepOnce,
  type RestTestRig
} from '../native-chat/agent-session-wire/structured-agent-session-rest-test-rig'
import { rotateStructuredAgentSessionHostInstanceForTests } from '../native-chat/agent-session-wire/structured-agent-session-queued-pause'
import { AgentSessionRecoveryCapsule } from '../runtime/agent-session-recovery-capsule'
import { createLimitedChatEndings } from '../runtime/limited-chat-ending'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import { pluginSessionRuntime } from './plugin-session-runtime'
import { dispatchScopedSessionOperation, type SessionOperationMethod } from './plugin-sessions'
import { sessionsOwner } from './plugin-sessions-owner'
import { authorizeSource } from './plugin-source-identity'

const WORKTREE = 'repo-a::/work/a'
const MODEL = 'claude-opus-4-5'
const CLAUDE_SESSION = '5348c19f-6a54-4c2e-9c68-9c2b1a3d4e5f'

function plugin(limitsChats = true): ValidDiscoveredPlugin {
  const pluginKey = 'lab.evaluations'
  const authorized = authorizeSource(
    {
      pluginKey,
      manifest: pluginManifestSchema.parse({
        manifestVersion: 1,
        pluginApi: 2,
        publisher: 'lab',
        id: 'evaluations',
        name: 'evaluations',
        version: '1.0.0',
        engines: { quirky: '>=1.0.0' },
        main: 'worker.mjs',
        requires: {
          commands: 1,
          invocation: 1,
          projects: 1,
          sessions: 1,
          'sessions.chats': 1,
          ...(limitsChats ? { 'sessions.limits': 1 } : {})
        },
        capabilities: [{ kind: 'projects:read' }, { kind: 'sessions:manage' }],
        contributes: { commands: [{ id: 'run', title: 'Run' }] }
      }),
      rootDir: '/tmp/lab',
      generation: 'gen-1',
      contentHash: null,
      consentFingerprint: '',
      isDev: false
    },
    'installed',
    { projectId: 'project:a', projectGrants: { [pluginKey]: ['project:a'] } }
  )
  if ('error' in authorized) {
    throw new Error(authorized.error)
  }
  return authorized
}

const catalog = async () => ({
  projects: [{ id: 'a', displayName: 'a', sourceRepoIds: ['repo-a'] }],
  groups: [],
  folders: [],
  worktrees: [{ id: WORKTREE, repoId: 'repo-a', projectId: 'a' }],
  repos: [{ id: 'repo-a', projectGroupId: null }]
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the owner reads only these store members on the paths under test.
const store = {
  getSettings: () => ({ disabledTuiAgents: [] }),
  getFolderWorkspaces: () => [],
  getAllWorktreeMeta: () => ({})
} as never

let rig: RestTestRig
let owner: ReturnType<typeof sessionsOwner>
let detachForRestart: ReturnType<typeof vi.fn<() => Promise<boolean>>>

function hostDeps() {
  return {
    chatLimits: createLimitedChatEndings(getStructuredAgentSessionHost),
    recoveryCapsule: new AgentSessionRecoveryCapsule(rig.root)
  }
}

function startOwner(): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a chat's start and read use only these runtime members.
  const runtime = {
    ensureStructuredAgentSessionHost: async () => {},
    resolveAgentDetectionHost: async () => ({ kind: 'local' }),
    resolveStructuredAgentSessionCreateIntent: async (input: {
      envelope: object
      worktree: string
      agent: string
      options?: object
    }) => ({
      envelope: input.envelope,
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: input.worktree.replace(/^id:/, ''),
        workspaceKind: 'git-worktree'
      },
      provider: input.agent,
      agent: input.agent,
      accountHome:
        input.agent === 'claude'
          ? { variable: 'CLAUDE_CONFIG_DIR', path: '/host/.claude' }
          : { variable: 'CODEX_HOME', path: '/host/.codex' },
      options: { ...input.options },
      runtimeKind: 'native'
    }),
    resolveStructuredAgentSessionLocalWorkspacePath: async () => null,
    refreshStructuredConversationTabTitle: () => {},
    forgetStructuredSessionMail: () => {},
    retireStructuredAgentSessionTabFromSnapshot: () => {}
  } as never
  owner = sessionsOwner(store, runtime, rig.root, pluginSessionRuntime(runtime))
}

async function install(deps: Partial<StructuredAgentSessionHostDeps> = {}): Promise<void> {
  setStructuredAgentSessionHost(await rig.restart({ ...hostDeps(), ...deps }))
  Object.assign(rig.host.deps.adapter, {
    detachForRestart,
    rewindSupport: () => ({ supported: true })
  })
  startOwner()
}

/** A new app over what the old one left. `quit: false` is a crash: the old one saved nothing more. */
async function restart({
  quit = true,
  ...deps
}: { quit?: boolean } & Partial<StructuredAgentSessionHostDeps> = {}): Promise<void> {
  if (!quit) {
    vi.spyOn(rig.host, 'flushAllStreamedEvents').mockResolvedValue()
  }
  rotateStructuredAgentSessionHostInstanceForTests()
  await install(deps)
}

beforeEach(async () => {
  vi.useFakeTimers({ now: HOST_TEST_NOW, toFake: ['Date'] })
  detachForRestart = vi.fn(async () => true)
  rig = await createRestTestRig({ idleSweep: { intervalMs: 3_600_000 } })
  const { acquire } = rig.adapter
  const codex = acquire.getMockImplementation()
  acquire.mockImplementation(async (input) => {
    const acquired = await codex!(input)
    return input.identity.agent === 'claude' && acquired.link
      ? {
          ...acquired,
          link: {
            ...acquired.link,
            handle: claudeProviderHandle(CLAUDE_SESSION, null),
            origin: rig.store.getRecord(input.identity.sessionId)?.providerHandleChain.length
              ? ('resumed' as const)
              : ('created' as const)
          }
        }
      : acquired
  })
  await install()
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig.dispose()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function dispatch(method: SessionOperationMethod, input: object, who = plugin()) {
  return dispatchScopedSessionOperation(
    who,
    method,
    input,
    catalog,
    owner,
    new PluginExecutionLeaseRegistry(),
    () => {}
  )
}

const CHAT = {
  operationId: 'trial-1',
  projectKey: 'project:a',
  workspaceId: WORKTREE,
  agent: 'claude',
  model: MODEL,
  prompt: 'Fix it'
}

async function start(overrides: object) {
  return sessionStartChatResult.parse(
    await dispatch('sessions.startChat', { ...CHAT, ...overrides })
  )
}

/** A limited chat whose agent has taken its prompt. */
async function running(limits: object | undefined, overrides = {}): Promise<string> {
  const result = await start({ limits, ...overrides })
  if (result.status !== 'started') {
    throw new Error(result.reason)
  }
  await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalled())
  return result.sessionId
}

async function read(sessionId: string): Promise<Extract<SessionReadChatResult, { found: true }>> {
  const result = sessionReadChatResult.parse(
    await dispatch('sessions.readChat', { projectKey: 'project:a', sessionId })
  )
  if (!result.found) {
    throw new Error('Expected the chat to be found')
  }
  return result
}

const events = () => rig.adapter.acquire.mock.calls.at(-1)?.[0].events
const budgets = () => rig.adapter.acquire.mock.calls.map(([input]) => input.maxBudgetUsd)

async function turn(sessionId: string, turnId: string, facts: object = {}): Promise<void> {
  events()?.appendItem(
    { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: turnId },
    { kind: 'turn', turnId, state: 'completed', startedAt: 1, completedAt: 2, ...facts },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await rig.host.flushStreamedEvents(sessionId)
}

const costs = (usd: number) => ({
  contextUsage: { sessionCost: { usd, capturedAt: 2, quality: 'estimated' } }
})

function envelope(sessionId: string, method: string, fields: object) {
  return {
    sessionId,
    clientOperationId: hostTestOperationId(),
    expectedRuntimeFence: rig.store.getRecord(sessionId)?.lease.runtimeFence ?? null,
    payloadFingerprint: computeAgentSessionPayloadFingerprint({
      method,
      sessionId,
      fields: { ...fields }
    })
  }
}

/** A person writes in the chat. */
function write(sessionId: string, text: string, options?: Record<string, string>) {
  const body = hostTestMessage(text)
  const fields = { body, ...(options ? { options } : {}) }
  return rig.host.send(REST_TEST_CALLER, {
    ...fields,
    envelope: envelope(sessionId, 'agentSession.send', fields)
  })
}

async function rest(sessionId: string): Promise<void> {
  rig.clock.now += IDLE_MS + 1
  await sweepOnce(rig.host)
  await vi.waitFor(async () => expect((await read(sessionId)).state).toBe('ended'))
}

/** The message was given up for the limit, and no agent was started for it. */
async function expectRefusedStart(sessionId: string, text: string): Promise<void> {
  const starts = rig.adapter.acquire.mock.calls.length
  await write(sessionId, text)
  await vi.waitFor(async () => {
    const { submissions } = await rig.host.journalSnapshot(sessionId)
    expect(submissions.at(-1)).toMatchObject({
      dispatchState: 'rejected',
      rejection: { kind: 'chatLimitReached' }
    })
  })
  expect(rig.adapter.acquire).toHaveBeenCalledTimes(starts)
}

describe('starting a chat with limits', () => {
  it('needs its own contract', async () => {
    const input = { ...CHAT, limits: { activeMs: 60_000 } }
    await expect(dispatch('sessions.startChat', input, plugin(false))).rejects.toThrow(
      'unsupported_contract'
    )
    expect(rig.store.listRecords()).toEqual([])
  })

  it.each([
    {
      name: 'an agent whose cost it cannot limit',
      chat: { agent: 'codex', model: 'gpt-5' },
      code: 'limit_unsupported',
      reason: "Quirky can't limit what Codex spends. It can only limit the time."
    },
    { name: 'an unnamed model', chat: { model: undefined }, code: 'model_unpriced' },
    {
      name: 'a model without a price',
      chat: { model: 'claude-future-99' },
      code: 'model_unpriced'
    }
  ])('refuses a cost limit for $name and starts nothing', async ({ chat, code, reason }) => {
    expect(await start({ ...chat, limits: { costMicros: 1_000_000 } })).toMatchObject({
      status: 'refused',
      code,
      ...(reason ? { reason } : {})
    })
    expect(rig.store.listRecords()).toEqual([])
  })

  it.each([
    { name: 'a shorter time', limits: { activeMs: 30_000 } },
    { name: 'a cost limit too', limits: { activeMs: 60_000, costMicros: 1_000_000 } },
    { name: 'no limit', limits: undefined }
  ])('refuses a repeat that asks for $name, which the chat would not keep', async ({ limits }) => {
    const first = { limits: { activeMs: 60_000 } }
    const sessionId = await running(first.limits)

    expect(await start({ limits })).toMatchObject({ status: 'refused', code: 'launch_failed' })
    expect(await start(first)).toMatchObject({ status: 'started', sessionId })
    expect(rig.store.listRecords()).toHaveLength(1)
  })

  it('limits the time of any agent', async () => {
    const sessionId = await running({ activeMs: 60_000 }, { agent: 'codex', model: 'gpt-5' })

    expect((await read(sessionId)).limits).toEqual({
      costMicros: null,
      costEnforcement: 'none',
      deadlineAt: HOST_TEST_NOW + 60_000,
      endedBy: null,
      overrunMicros: null
    })
  })
})

describe('the cost limit', () => {
  it('gives each process only what is left, also after the count began again', async () => {
    const sessionId = await running({ costMicros: 1_000_000 })
    await turn(sessionId, 'turn-1', costs(0.5))
    await turn(sessionId, 'turn-2', costs(0.2))
    expect(await read(sessionId)).toMatchObject({
      cost: { micros: 700_000, quality: 'estimated', isComplete: true },
      limits: { costMicros: 1_000_000, costEnforcement: 'between-replies', overrunMicros: 0 }
    })
    await rest(sessionId)

    await write(sessionId, 'Go on')

    await vi.waitFor(() => expect(rig.adapter.acquire).toHaveBeenCalledTimes(2))
    expect(budgets()).toEqual([1, 0.3])
  })

  it.each([
    { name: 'past the limit', usd: 1.25, overrunMicros: 250_000 },
    {
      name: 'before the limit, as a lower budget of the person makes it',
      usd: 0.9,
      overrunMicros: 0
    }
  ])('ends the chat for good when the agent stops for its budget $name', async (spent) => {
    const sessionId = await running({ costMicros: 1_000_000 })
    await turn(sessionId, 'turn-1', { state: 'failed', ...costs(spent.usd) })

    events()?.budgetSpent?.()

    await vi.waitFor(async () =>
      expect(await read(sessionId)).toMatchObject({
        state: 'ended',
        agentEnded: true,
        limits: { endedBy: 'cost', overrunMicros: spent.overrunMicros }
      })
    )
    await expectRefusedStart(sessionId, 'Go on')
  })

  it('starts nothing once a turn ended without telling its cost', async () => {
    const sessionId = await running({ costMicros: 1_000_000 })
    await turn(sessionId, 'turn-1', costs(0.5))
    await turn(sessionId, 'turn-2')
    expect((await read(sessionId)).limits).toMatchObject({ overrunMicros: null })
    await rest(sessionId)

    await expectRefusedStart(sessionId, 'Go on')
  })

  it('starts nothing once the limit is spent, also when the agent never said so', async () => {
    const sessionId = await running({ costMicros: 1_000_000 })
    await turn(sessionId, 'turn-1', costs(1.1))
    await rest(sessionId)

    await expectRefusedStart(sessionId, 'Go on')
  })

  it('starts nothing after a crash before the agent answered a message', async () => {
    rig.adapter.dispatch.mockResolvedValue({ state: 'admitted' })
    const sessionId = await running({ costMicros: 1_000_000 })
    await restart({ quit: false })
    await vi.waitFor(async () => expect((await read(sessionId)).state).toBe('ended'))

    await expectRefusedStart(sessionId, 'Go on')
  })
})

describe('the time limit', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      now: HOST_TEST_NOW,
      toFake: ['Date', 'setTimeout', 'clearTimeout']
    })
  })

  const startTurn = (sessionId: string) =>
    turn(sessionId, 'turn-1', { state: 'running', completedAt: undefined })

  it('stops the agent at its deadline, counted from the request, for good', async () => {
    const sessionId = await running({ activeMs: 60_000 })
    await startTurn(sessionId)
    const { deadlineAt } = (await read(sessionId)).limits!
    await vi.advanceTimersByTimeAsync(deadlineAt! - Date.now() - 1)
    expect(await read(sessionId)).toMatchObject({ state: 'working', limits: { endedBy: null } })

    await vi.advanceTimersByTimeAsync(1)

    await vi.waitFor(async () =>
      expect(await read(sessionId)).toMatchObject({ state: 'ended', limits: { endedBy: 'time' } })
    )
    await expectRefusedStart(sessionId, 'Go on')
  })

  it('stops an agent that finished before its deadline without calling its work cut short', async () => {
    const sessionId = await running({ activeMs: 60_000 })
    await turn(sessionId, 'turn-1', costs(0.5))
    expect((await read(sessionId)).state).toBe('idle')

    await vi.advanceTimersByTimeAsync(60_000)

    await vi.waitFor(async () =>
      expect(await read(sessionId)).toMatchObject({ state: 'ended', limits: { endedBy: null } })
    )
    await expectRefusedStart(sessionId, 'Go on')
  })

  it('stops the agent soon after a sleep that the deadline fell in', async () => {
    const sessionId = await running({ activeMs: 3_600_000 })
    await startTurn(sessionId)
    vi.setSystemTime(HOST_TEST_NOW + 3_700_000)

    await vi.advanceTimersByTimeAsync(30_000)

    await vi.waitFor(async () =>
      expect(await read(sessionId)).toMatchObject({ state: 'ended', limits: { endedBy: 'time' } })
    )
  })

  it('stops an agent that waits for a person at the deadline', async () => {
    const sessionId = await running({ activeMs: 60_000 })
    await startTurn(sessionId)
    events()?.appendItem(
      { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: 'approval-1' },
      {
        kind: 'approval',
        title: 'Run it?',
        detail: null,
        options: [{ id: 'yes', label: 'Yes' }],
        resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
      },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await rig.host.flushStreamedEvents(sessionId)
    expect((await read(sessionId)).state).toBe('waiting')

    await vi.advanceTimersByTimeAsync(60_000)

    await vi.waitFor(async () =>
      expect(await read(sessionId)).toMatchObject({ state: 'ended', limits: { endedBy: 'time' } })
    )
  })

  it('stops an agent that is still starting at the deadline', async () => {
    rig.adapter.acquire.mockImplementation(
      ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
    )
    const result = await start({ limits: { activeMs: 60_000 } })
    const sessionId = result.status === 'started' ? result.sessionId : ''
    await vi.waitFor(() => expect(rig.adapter.acquire).toHaveBeenCalledOnce())

    await vi.advanceTimersByTimeAsync(60_000)

    await vi.waitFor(async () =>
      expect(await read(sessionId)).toMatchObject({ state: 'ended', limits: { endedBy: 'time' } })
    )
    expect(rig.adapter.acquire).toHaveBeenCalledOnce()
  })

  it('stops an agent again until it is proven gone, and never calls it ended before', async () => {
    rig.adapter.closeSession.mockResolvedValue(false)
    const sessionId = await running({ activeMs: 60_000 })
    await startTurn(sessionId)
    await vi.advanceTimersByTimeAsync(60_000)
    await vi.waitFor(() => expect(rig.adapter.closeSession).toHaveBeenCalled())
    expect(rig.store.getRecord(sessionId)?.launchBounds?.endedBy).toBe('time')
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() =>
      expect(rig.adapter.closeSession.mock.calls.length).toBeGreaterThanOrEqual(2)
    )
    expect(await read(sessionId)).toMatchObject({ agentEnded: false })
    expect((await read(sessionId)).state).not.toBe('ended')

    rig.adapter.closeSession.mockResolvedValue(true)
    await vi.advanceTimersByTimeAsync(20_000)

    await vi.waitFor(async () => expect((await read(sessionId)).state).toBe('ended'))
  })

  it.each([
    { name: 'the deadline has passed', now: HOST_TEST_NOW + 61_000, endedBy: 'time' },
    { name: 'time is left', now: HOST_TEST_NOW + 1_000, endedBy: 'app-closed' }
  ])('stops an agent that outlived a crash when $name', async ({ now, endedBy }) => {
    const sessionId = await running({ activeMs: 60_000 })
    await startTurn(sessionId)
    vi.setSystemTime(now)
    let isAlive = true
    const stopOwnerProcess = vi.fn(() => {
      isAlive = false
    })

    await restart({
      quit: false,
      stopOwnerProcess,
      probeOwner: async () =>
        isAlive
          ? { outcome: 'identity-matched', matchedOn: ['process-start-time'] }
          : { outcome: 'pid-absent' }
    })

    await vi.waitFor(async () =>
      expect(await read(sessionId)).toMatchObject({ state: 'ended', limits: { endedBy } })
    )
    expect(stopOwnerProcess).toHaveBeenCalledWith(4242, 'SIGTERM')
    expect(rig.adapter.acquire).toHaveBeenCalledOnce()
  })

  it('leaves a chat alone that a person goes on with while another one is being stopped', async () => {
    const outlived = await running({ activeMs: 600_000 })
    await startTurn(outlived)
    const rested = await running({ activeMs: 600_000 }, { operationId: 'trial-2' })
    await turn(rested, 'turn-2', costs(0.5))
    await rest(rested)
    let isAlive = true
    const stopping = Promise.withResolvers<void>()
    const stopOwnerProcess = vi.fn()
    await restart({
      quit: false,
      stopOwnerProcess,
      probeOwner: async ({ sessionId }) => {
        if (sessionId === outlived && stopOwnerProcess.mock.calls.length > 0) {
          await stopping.promise
        }
        return sessionId === outlived && isAlive
          ? { outcome: 'identity-matched', matchedOn: ['process-start-time'] }
          : { outcome: 'pid-absent' }
      }
    })
    await vi.waitFor(() => expect(stopOwnerProcess).toHaveBeenCalled())
    await write(rested, 'Go on')
    await vi.waitFor(() => expect(rig.adapter.acquire).toHaveBeenCalledTimes(3))
    await vi.waitFor(() => expect(rig.host.loadedSessionIds()).toContain(rested))

    isAlive = false
    stopping.resolve()

    await vi.waitFor(async () =>
      expect(await read(outlived)).toMatchObject({
        state: 'ended',
        limits: { endedBy: 'app-closed' }
      })
    )
    expect(await read(rested)).toMatchObject({ agentEnded: false, limits: { endedBy: null } })
  })
})

describe('quitting', () => {
  const workingTurn = async (limits: object | undefined) => {
    const sessionId = await running(limits)
    await turn(sessionId, 'turn-1', { state: 'running', completedAt: undefined })
    return sessionId
  }

  it.each([
    { name: 'leaves a chat without limits working', limits: undefined, detached: 1 },
    { name: 'stops a chat with a limit', limits: { activeMs: 600_000 }, detached: 0 }
  ])('$name in the background service', async ({ limits, detached }) => {
    const { acquire } = rig.adapter
    const direct = acquire.getMockImplementation()
    acquire.mockImplementation(async (input) => {
      const acquired = await direct!(input)
      const relay = { protocolVersion: 1, daemonInstance: 'daemon-1', relayId: 'relay-1' }
      return { ...acquired, process: { ...acquired.process, relay } }
    })
    await workingTurn(limits)

    await rig.host.flushAllStreamedEvents()

    expect(detachForRestart).toHaveBeenCalledTimes(detached)
  })

  it.each([
    { name: 'offers to continue a chat without limits', limits: undefined, offers: 1 },
    { name: 'never offers one with a limit', limits: { activeMs: 600_000 }, offers: 0 }
  ])('$name', async ({ limits, offers }) => {
    await workingTurn(limits)

    await restart()

    expect(await rig.host.restartResume.list()).toHaveLength(offers)
  })

  const quitInTurn = async () => {
    const sessionId = await workingTurn({ activeMs: 600_000 })
    await restart()
    return sessionId
  }

  it('ends a limited chat in the middle of its turn and says why', async () => {
    const sessionId = await quitInTurn()

    expect(await read(sessionId)).toMatchObject({
      state: 'ended',
      agentEnded: true,
      limits: { endedBy: 'app-closed' }
    })
    expect(rig.adapter.acquire).toHaveBeenCalledOnce()
  })

  it('lets a person go on while time is left', async () => {
    const sessionId = await quitInTurn()

    await write(sessionId, 'Go on')

    await vi.waitFor(() => expect(rig.adapter.acquire).toHaveBeenCalledTimes(2))
    expect((await read(sessionId)).limits).toMatchObject({ endedBy: null })
  })

  it('does not call a chat ended by the app when its work was done', async () => {
    const sessionId = await running({ activeMs: 600_000 })
    await turn(sessionId, 'turn-1', costs(0.5))
    await restart()

    expect((await read(sessionId)).limits).toMatchObject({ endedBy: null })
  })
})

describe('changes that would escape a limit', () => {
  it('refuses /clear, another model, a rewind and another agent', async () => {
    const sessionId = await running({ costMicros: 1_000_000 })
    await turn(sessionId, 'turn-1', costs(0.5))
    const limited = { ok: false, refusal: { details: { reason: 'limitedChat' } } }

    expect(
      await rig.host.conversationCommand(REST_TEST_CALLER, {
        command: 'clear',
        envelope: envelope(sessionId, 'agentSession.conversationCommand', { command: 'clear' })
      })
    ).toMatchObject(limited)
    const model = { key: 'model', value: 'claude-haiku-4-5' }
    expect(
      await rig.host.setOption(REST_TEST_CALLER, {
        ...model,
        envelope: envelope(sessionId, 'agentSession.setOption', model)
      })
    ).toMatchObject(limited)
    expect(await write(sessionId, 'Go on', { model: model.value })).toMatchObject(limited)
    const target = { itemId: 'item-1', expectedEpoch: 'epoch-1' }
    expect(
      await rig.host.rewind(REST_TEST_CALLER, {
        ...target,
        envelope: envelope(sessionId, 'agentSession.rewind', target)
      })
    ).toMatchObject({ ok: false, refusal: { details: { rewindReason: 'unsupported' } } })
    const change = { agent: 'codex', interrupt: 'none', carryPrompts: false } as const
    expect(
      await rig.host.switchHarness(
        REST_TEST_CALLER,
        { ...change, envelope: envelope(sessionId, 'agentSession.switchHarness', change) },
        {
          resolveAccountHome: async () => ({ variable: 'CODEX_HOME', path: '/host/.codex' }),
          accountHomeResolves: async () => true
        }
      )
    ).toMatchObject({ status: 'refused' })
    expect(rig.store.getRecord(sessionId)).toMatchObject({
      provider: 'claude',
      options: { model: MODEL }
    })
  })
})
