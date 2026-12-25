import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../shared/constants'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session-journal-types'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session-mutation-envelope'
import { AgentSessionRefusalError, refuse } from '../../shared/agent-session-wire-refusals'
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
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import {
  createRestTestRig,
  IDLE_MS,
  REST_TEST_CALLER,
  sweepOnce,
  type RestTestRig
} from '../native-chat/agent-session-wire/structured-agent-session-rest-test-rig'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import { pluginSessionRuntime, type PluginSessionRuntime } from './plugin-session-runtime'
import { dispatchScopedSessionOperation, type SessionOperationMethod } from './plugin-sessions'
import { sessionsOwner } from './plugin-sessions-owner'
import { authorizeSource } from './plugin-source-identity'

const WORKTREE = 'repo-a::/work/a'
const THREAD = 'thread-1'

/** Lists none of the chat contracts it uses. */
function plugin(id = 'evaluations', usesSessions = true): ValidDiscoveredPlugin {
  const pluginKey = `lab.${id}`
  const authorized = authorizeSource(
    {
      pluginKey,
      manifest: pluginManifestSchema.parse({
        manifestVersion: 1,
        pluginApi: 2,
        publisher: 'lab',
        id,
        name: id,
        version: '1.0.0',
        engines: { quirky: '>=1.0.0' },
        main: 'worker.mjs',
        requires: {
          commands: 1,
          invocation: 1,
          projects: 1,
          ...(usesSessions ? { sessions: 1, 'sessions.directory': 1 } : {})
        },
        capabilities: [
          { kind: 'projects:read' },
          ...(usesSessions ? [{ kind: 'sessions:manage' }] : [])
        ],
        contributes: { commands: [{ id: 'run', title: 'Run' }] }
      }),
      rootDir: '/tmp/lab',
      generation: 'gen-1',
      contentHash: null,
      consentFingerprint: '',
      isDev: false
    },
    'installed',
    { projectId: 'project:a', projectGrants: { [pluginKey]: ['project:a', 'project:b'] } }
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
  worktrees: [{ id: WORKTREE, repoId: 'repo-a', projectId: 'a' }],
  repos: ['repo-a', 'repo-b'].map((id) => ({ id, projectGroupId: null }))
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the owner reads only these store members on the paths under test.
const store = {
  getSettings: () => ({ disabledTuiAgents: ['claude'] }),
  getFolderWorkspaces: () => [],
  getAllWorktreeMeta: () => ({})
} as never

let rig: RestTestRig
let owner: ReturnType<typeof sessionsOwner>
const otherCalls = vi.fn<PluginSessionRuntime['call']>()
const resolveIntent = vi.fn()

/** A host process over the same profile: a second one is what a restart leaves. */
function startOwner(): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a chat's start, read and stop use only these runtime members.
  const runtime = {
    ensureStructuredAgentSessionHost: async () => {},
    resolveAgentDetectionHost: async () => ({ kind: 'local' }),
    resolveStructuredAgentSessionCreateIntent: resolveIntent,
    resolveStructuredAgentSessionLocalWorkspacePath: async () => null,
    refreshStructuredConversationTabTitle: () => {},
    forgetStructuredSessionMail: () => {},
    retireStructuredAgentSessionTabFromSnapshot: () => {}
  } as never
  owner = sessionsOwner(store, runtime, rig.root, {
    ...pluginSessionRuntime(runtime),
    call: otherCalls
  })
}

async function restart(): Promise<void> {
  setStructuredAgentSessionHost(await rig.restart())
  startOwner()
}

beforeEach(async () => {
  // Starting a chat mints an operation id from the wall clock; the rig's host reads a fixed one.
  vi.useFakeTimers({ now: HOST_TEST_NOW, toFake: ['Date'] })
  rig = await createRestTestRig({ idleSweep: { intervalMs: 3_600_000 } })
  setStructuredAgentSessionHost(rig.host)
  otherCalls.mockReset().mockResolvedValue({ ok: true, result: { terminals: [] } })
  resolveIntent.mockReset().mockImplementation(async (input) => ({
    envelope: input.envelope,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: String(input.worktree).replace(/^id:/, ''),
      workspaceKind: 'git-worktree'
    },
    provider: input.agent,
    agent: input.agent,
    accountHome: { variable: 'CODEX_HOME', path: '/host/.codex' },
    // The person's own choice for this agent's new chats.
    options: { model: 'gpt-saved', permissionMode: 'ask' },
    runtimeKind: 'native',
    ...(input.hostLaunchDirectory ? { hostLaunchDirectory: input.hostLaunchDirectory } : {})
  }))
  startOwner()
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig.dispose()
  vi.useRealTimers()
})

const CHAT = {
  operationId: 'trial-1',
  projectKey: 'project:a',
  workspaceId: WORKTREE,
  agent: 'codex',
  prompt: 'Fix it'
}

function dispatch(method: SessionOperationMethod, input: object, who = plugin(), check = () => {}) {
  return dispatchScopedSessionOperation(
    who,
    method,
    input,
    catalog,
    owner,
    new PluginExecutionLeaseRegistry(),
    check
  )
}

async function start(overrides = {}) {
  return sessionStartChatResult.parse(
    await dispatch('sessions.startChat', { ...CHAT, ...overrides })
  )
}

async function started(overrides = {}) {
  const result = await start(overrides)
  if (result.status !== 'started') {
    throw new Error(result.reason)
  }
  return result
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

const promptTaken = () => vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalled())

/** What the running agent reports about a turn. */
async function turn(sessionId: string, turnId: string, facts: object): Promise<void> {
  rig.adapter.acquire.mock.calls
    .at(-1)?.[0]
    .events?.appendItem(
      { provider: 'codex', threadId: THREAD, turnId, ordinal: 1 },
      { kind: 'turn', turnId, state: 'completed', startedAt: 1, completedAt: 2, ...facts },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await rig.host.flushStreamedEvents(sessionId)
}

const costs = (usd: number) => ({ contextUsage: { sessionCost: { usd, capturedAt: 2 } } })

describe('sessions.startChat', () => {
  it('starts one chat without a tab, however often it is asked and also after a restart', async () => {
    const [first, second] = await Promise.all([started(), started()])
    await promptTaken()
    expect(second).toEqual(first)
    expect(first).toMatchObject({ agent: 'codex', model: null })
    expect(first).not.toHaveProperty('promptDelivered')

    await restart()
    expect(await started()).toEqual(first)
    expect(rig.store.listRecords()).toHaveLength(1)
    expect(rig.adapter.dispatch).toHaveBeenCalledOnce()
    expect(rig.store.getVisibleSessionTabIndex()).toEqual({ present: true, sessionIds: [] })
  })

  it.each([
    { name: 'another agent', other: { agent: 'claude' } },
    { name: 'another model', other: { model: 'gpt-5' } },
    { name: 'another prompt', other: { prompt: 'Fix something else' } },
    { name: 'another system prompt', other: { systemPrompt: 'Be brief.' } }
  ])('refuses a repeat that asks for $name', async ({ other }) => {
    const first = await started()

    expect(await start(other)).toMatchObject({ status: 'refused', code: 'operation_reused' })
    expect(await started()).toEqual(first)
    expect(rig.store.listRecords()).toHaveLength(1)
  })

  it('finds the chat of a start whose answer was lost, whatever agent the repeat names', async () => {
    const first = await started()
    await promptTaken()
    const file = join(rig.root, 'plugin-sessions.json')
    const [[key, row]] = Object.entries<object>(JSON.parse(readFileSync(file, 'utf8')))
    writeFileSync(file, JSON.stringify({ [key]: { ...row, session: undefined } }))

    await restart()
    expect(await started({ agent: 'claude' })).toEqual(first)
    expect(rig.store.listRecords()).toHaveLength(1)
  })

  it('says that a prompt was never delivered when the host stopped before handing it over', async () => {
    const agentStart = Promise.withResolvers<never>()
    rig.adapter.acquire.mockImplementation(() => agentStart.promise)
    const { sessionId } = await started()
    await vi.waitFor(() => expect(rig.adapter.acquire).toHaveBeenCalled())
    expect(await read(sessionId)).toMatchObject({ state: 'starting', agentEnded: false })
    agentStart.reject(new Error('The host stopped.'))

    await restart()
    expect(await started()).toMatchObject({ sessionId, promptDelivered: false })
    expect(rig.adapter.dispatch).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'an agent without chats', agent: 'aider' },
    { name: 'a host that refuses the agent', agent: 'codex', refusal: 'hostUnsupported' as const }
  ])('refuses $name and starts no terminal instead', async ({ agent, refusal }) => {
    if (refusal) {
      resolveIntent.mockRejectedValue(
        new AgentSessionRefusalError(
          refuse('structured_agent_session_unsupported', { reason: refusal }, 'No.')
        )
      )
    }

    expect(await start({ agent })).toMatchObject({ status: 'refused', code: 'chat_unsupported' })
    expect(otherCalls).not.toHaveBeenCalled()
    expect(rig.store.listRecords()).toEqual([])
  })

  it('starts nothing for a prompt that the agent would run as its own command', async () => {
    expect(await start({ prompt: ' /config verbose=true' })).toMatchObject({
      status: 'refused',
      code: 'launch_failed'
    })
    expect(rig.adapter.acquire).not.toHaveBeenCalled()
  })

  it('refuses an agent that the person turned off', async () => {
    expect(await start({ agent: 'claude' })).toMatchObject({ code: 'agent_unavailable' })
  })

  it('keeps the permission mode that the person chose, which no plugin can name', async () => {
    await expect(start({ permissionMode: 'full-access' })).rejects.toThrow()

    const { sessionId } = await started({ model: 'gpt-asked' })

    expect(await read(sessionId)).toMatchObject({ permissionMode: 'ask', model: 'gpt-asked' })
  })

  it('takes no reviewed start, which would name a permission mode or a terminal', async () => {
    const reviewed = { surface: 'terminal', permissionMode: 'full-access' }
    await expect(start({ reviewed })).rejects.toThrow('reviewed')
    expect(rig.store.listRecords()).toEqual([])
  })

  it('has a receipt, and is stopped but not forgotten when access was lost', async () => {
    const operation = {
      pluginKey: 'lab.evaluations',
      projectKey: 'project:a',
      operationId: 'trial-1'
    }
    const receipt = () => owner.receipts?.read(operation)
    const losesAccess = dispatch('sessions.startChat', CHAT, plugin(), () => {
      if (rig.store.listRecords().length > 0) {
        throw new Error('scope_denied')
      }
    })
    expect(await receipt()).toEqual({ state: 'pending' })
    await expect(losesAccess).rejects.toThrow('scope_denied')
    await restart()
    expect(await receipt()).toEqual({ state: 'stopped' })

    const { sessionId } = await started()
    expect(rig.store.listRecords()).toEqual([expect.objectContaining({ sessionId })])
    expect(await read(sessionId)).toMatchObject({ state: 'ended' })
    expect(await receipt()).toEqual({ state: 'stopped' })
  })

  it('leaves the first chat running when a repeat loses access', async () => {
    const { sessionId } = await started()
    await promptTaken()
    await turn(sessionId, 'turn-1', { state: 'running', completedAt: undefined })
    let isRevoked = false
    const { startChat } = owner
    vi.spyOn(owner, 'startChat').mockImplementationOnce(async (...asked) => {
      const answered = await startChat(...asked)
      isRevoked = true
      return answered
    })
    const losesAccess = () => {
      if (isRevoked) {
        throw new Error('scope_denied')
      }
    }
    await expect(dispatch('sessions.startChat', CHAT, plugin(), losesAccess)).rejects.toThrow(
      'scope_denied'
    )

    expect(await read(sessionId)).toMatchObject({ state: 'working', agentEnded: false })
    expect(await started()).toMatchObject({ sessionId })
  })

  it('works in a folder the plugin owns', async () => {
    const workspaceId = 'lab.evaluations:folder:trial'
    expect(await start({ workspaceId })).toMatchObject({ code: 'workspace_not_found' })
    const folder = join(rig.root, 'plugin-workspaces', 'lab.evaluations', 'trial')
    mkdirSync(folder, { recursive: true })

    const { sessionId } = await started({ workspaceId })

    expect(rig.store.getRecord(sessionId)).toMatchObject({
      launchDirectory: folder,
      location: { workspaceId: FLOATING_TERMINAL_WORKTREE_ID }
    })
  })

  it("keeps an operation's chat and terminal apart", async () => {
    await started()
    expect(await dispatch('sessions.launch', CHAT)).toMatchObject({
      status: 'refused',
      code: 'launch_failed'
    })
    expect(otherCalls).not.toHaveBeenCalled()
  })

  it('needs `sessions` in the manifest', async () => {
    const without = plugin('evaluations', false)
    await expect(dispatch('sessions.startChat', CHAT, without)).rejects.toThrow(
      'unsupported_contract'
    )
    await expect(
      dispatch('sessions.readChat', { projectKey: 'project:a', sessionId: 'x' }, without)
    ).rejects.toThrow('unsupported_contract')
  })
})

describe('sessions.readChat', () => {
  it('finds only a chat that this plugin started in this project', async () => {
    const { sessionId } = await started()
    const other = { projectKey: 'project:a', sessionId }

    expect(await dispatch('sessions.readChat', other, plugin('other'))).toEqual({ found: false })
    expect(await dispatch('sessions.readChat', { ...other, projectKey: 'project:b' })).toEqual({
      found: false
    })
    expect(await read(sessionId)).toMatchObject({ found: true })
  })

  it('leaves a question for the person', async () => {
    const { sessionId } = await started()
    await promptTaken()
    rig.adapter.acquire.mock.calls.at(-1)?.[0].events?.appendItem(
      { provider: 'codex', threadId: THREAD, turnId: 'turn-1', ordinal: 2 },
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

    expect(await read(sessionId)).toMatchObject({ state: 'waiting', agentEnded: false })
    expect(await read(sessionId)).toMatchObject({ state: 'waiting' })
  })

  it('tells when someone else wrote in the chat', async () => {
    const { sessionId } = await started()
    await promptTaken()
    expect((await read(sessionId)).hasOtherMessages).toBe(false)

    const body = hostTestMessage('and this')
    const sent = await rig.host.send(REST_TEST_CALLER, {
      body,
      envelope: {
        sessionId,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: rig.store.getRecord(sessionId)?.lease.runtimeFence ?? null,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.send',
          sessionId,
          fields: { body }
        })
      }
    })
    expect(sent).toMatchObject({ ok: true })
    expect((await read(sessionId)).hasOtherMessages).toBe(true)
  })

  it("adds up the chat's cost, and calls it complete only at rest with no cost missing", async () => {
    const { sessionId } = await started()
    await promptTaken()
    expect((await read(sessionId)).cost).toEqual({
      micros: null,
      currency: null,
      quality: 'unavailable',
      isComplete: false
    })

    await turn(sessionId, 'turn-1', costs(0.5))
    // A total below the last one is a count that began again.
    await turn(sessionId, 'turn-2', costs(0.2))
    expect((await read(sessionId)).cost).toEqual({
      micros: 700_000,
      currency: 'USD',
      quality: 'reported',
      isComplete: true
    })

    await turn(sessionId, 'turn-3', { state: 'running', completedAt: undefined })
    expect(await read(sessionId)).toMatchObject({
      state: 'working',
      cost: { micros: 700_000, isComplete: false }
    })

    await turn(sessionId, 'turn-3', { state: 'interrupted', completedAt: 9, ...costs(0.3) })
    expect((await read(sessionId)).cost).toMatchObject({ micros: 800_000, isComplete: false })
  })

  it('says that the agent ended only once its process is gone', async () => {
    const { sessionId } = await started()
    await promptTaken()
    await turn(sessionId, 'turn-1', costs(0.5))
    const target = { projectKey: 'project:a', sessionId }

    expect(await read(sessionId)).toMatchObject({
      state: 'idle',
      agentEnded: false,
      endedAt: null
    })
    // Without a tab it is still an open session of this plugin.
    expect(await dispatch('sessions.inspect', target)).toMatchObject({ state: 'idle' })
    expect(await dispatch('sessions.list', { projectKey: 'project:a' })).toMatchObject({
      sessions: [{ sessionId }]
    })

    rig.clock.now += IDLE_MS + 1
    await sweepOnce(rig.host)
    await vi.waitFor(async () =>
      expect(await read(sessionId)).toMatchObject({
        state: 'ended',
        agentEnded: true,
        endedAt: expect.any(String),
        cost: { isComplete: true }
      })
    )
    expect(await dispatch('sessions.inspect', target)).toMatchObject({ state: 'ended' })
    expect(await dispatch('sessions.list', { projectKey: 'project:a' })).toEqual({ sessions: [] })

    await restart()
    expect(await read(sessionId)).toMatchObject({ state: 'ended', cost: { micros: 500_000 } })
  })

  it('has ended once its agent is gone, though its last reply asked something', async () => {
    const { sessionId } = await started()
    await promptTaken()
    await turn(sessionId, 'turn-1', { state: 'running', completedAt: undefined })
    rig.adapter.acquire.mock.calls.at(-1)?.[0].events?.appendItem(
      { provider: 'codex', threadId: THREAD, turnId: 'turn-1', ordinal: 0 },
      {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'Fixed. Should I also add a test?' }]
      },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await turn(sessionId, 'turn-1', { outcome: 'success', ...costs(0.5) })
    const target = { projectKey: 'project:a', sessionId }
    expect(await read(sessionId)).toMatchObject({
      state: 'waiting',
      agentEnded: false,
      cost: { isComplete: true }
    })

    rig.clock.now += IDLE_MS + 1
    await sweepOnce(rig.host)

    await vi.waitFor(async () =>
      expect(await read(sessionId)).toMatchObject({ state: 'ended', agentEnded: true })
    )
    expect(await dispatch('sessions.inspect', target)).toMatchObject({ state: 'ended' })
  })

  it('has ended, with its prompt given up, when the agent could not start', async () => {
    rig.adapter.acquire.mockRejectedValue(new Error('No such program.'))
    const { sessionId } = await started()

    await vi.waitFor(async () => expect((await read(sessionId)).state).toBe('ended'))
    expect(await started()).toMatchObject({ sessionId, promptDelivered: false })
  })

  it('has ended once the plugin stops it', async () => {
    const { sessionId } = await started()
    await promptTaken()
    const target = { projectKey: 'project:a', sessionId }

    expect(await dispatch('sessions.stop', { ...target, operationId: 'stop-1' })).toEqual({
      status: 'stopped'
    })
    expect(await read(sessionId)).toMatchObject({ state: 'ended', agentEnded: true })
    expect(rig.store.getVisibleSessionTabIndex().sessionIds).toEqual([])
  })
})
