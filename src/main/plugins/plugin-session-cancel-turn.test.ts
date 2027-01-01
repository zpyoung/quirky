import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentJournalSnapshot } from '../../shared/agent-session-journal-types'
import { operationKey } from './plugin-operation-file'
import { chatActivityFromSnapshot } from './plugin-session-activity'
import { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import {
  catalog,
  fakeSessionHost,
  PLUGIN_KEY,
  PROJECT,
  reviewedStartPlugin,
  WORKTREE
} from './plugin-reviewed-starts.test-support'
import { dispatchScopedSessionOperation, type SessionOperationMethod } from './plugin-sessions'
import { sessionsOwner } from './plugin-sessions-owner'

const CHAT = 'chat-1'

let directory: string
let grants: string[]
let fake: ReturnType<typeof fakeSessionHost>
let cancelAnswer: { cancelled: boolean; turnId?: string }
let terminalAccepted: boolean

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'plugin-session-cancel-turn-'))
  grants = [PROJECT]
  fake = fakeSessionHost()
  cancelAnswer = { cancelled: true, turnId: 'turn-1' }
  terminalAccepted = true
  const answer = fake.call.getMockImplementation()!
  fake.call.mockImplementation(async (method, ...rest) => {
    if (method === 'agentSession.cancel') {
      return { ok: true, result: cancelAnswer }
    }
    if (method === 'terminal.send') {
      return { ok: true, result: { send: { accepted: terminalAccepted } } }
    }
    if (method === 'terminal.list') {
      return {
        ok: true,
        result: {
          terminals: [
            {
              handle: 'tab-9',
              tabId: 'tab-9',
              quirkySessionId: 'term-1',
              worktreeId: WORKTREE,
              worktreePath: '/work/a',
              title: 'Claude',
              paneTitle: 'Claude',
              writable: true
            }
          ]
        }
      }
    }
    return answer(method, ...rest)
  })
  const chats = fake.host.chats
  fake.host.chats = async () =>
    (await chats()).map((chat) => ({ ...chat, running: true, runtimeFence: 3 }))
})

afterEach(() => rmSync(directory, { recursive: true, force: true }))

const store = {
  getSettings: () => ({ disabledTuiAgents: [], agentDefaultArgs: { claude: '' } }),
  getFolderWorkspaces: () => [],
  getAllWorktreeMeta: () => ({}),
  getRepos: () => [],
  getProjectGroups: () => []
} as never

function startHost(subject = reviewedStartPlugin()) {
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
    launch: () =>
      call('sessions.launch', {
        operationId: 'launch-1',
        projectKey: PROJECT,
        workspaceId: WORKTREE,
        agent: 'claude',
        prompt: 'Fix it'
      }),
    cancelTurn: (input: Record<string, unknown>) => call('sessions.cancelTurn', input),
    inspect: (sessionId: string) => call('sessions.inspect', { projectKey: PROJECT, sessionId })
  }
}

const cancelCalls = () =>
  fake.call.mock.calls.filter(([method]) => method === 'agentSession.cancel')
const sendCalls = () => fake.call.mock.calls.filter(([method]) => method === 'terminal.send')

function saveTerminalRow() {
  const row = {
    pluginKey: PLUGIN_KEY,
    projectKey: PROJECT,
    workspaceId: WORKTREE,
    hostId: 'local',
    launchId: 'launch-9',
    session: {
      sessionId: 'term-1',
      surface: 'terminal',
      agent: 'claude',
      model: null,
      startedAt: new Date().toISOString(),
      handle: 'tab-9',
      paneKey: null
    }
  }
  writeFileSync(
    join(directory, 'plugin-sessions.json'),
    JSON.stringify({ [operationKey(PLUGIN_KEY, PROJECT, 'seed-9')]: row })
  )
}

describe('sessions.cancelTurn on a chat', () => {
  it('cancels the in-flight turn with the record fence and preserves the chat', async () => {
    const host = startHost()
    await host.launch()

    const result = await host.cancelTurn({
      operationId: 'cancel-1',
      projectKey: PROJECT,
      sessionId: CHAT
    })

    expect(result).toEqual({ status: 'cancelled', turnId: 'turn-1' })
    expect(cancelCalls()).toHaveLength(1)
    const params = cancelCalls()[0][1] as { envelope: Record<string, unknown>; turnId?: string }
    expect(params.envelope).toMatchObject({
      sessionId: CHAT,
      expectedRuntimeFence: 3
    })
    expect(params.turnId).toBeUndefined()
    // The chat was not stopped: no close call went out.
    expect(fake.call.mock.calls.filter(([method]) => method === 'agentSession.close')).toEqual([])
  })

  it('answers a repeat of the same operation without cancelling again', async () => {
    const host = startHost()
    await host.launch()
    const input = { operationId: 'cancel-1', projectKey: PROJECT, sessionId: CHAT }

    expect(await host.cancelTurn(input)).toEqual({ status: 'cancelled', turnId: 'turn-1' })
    cancelAnswer = { cancelled: false }
    expect(await host.cancelTurn(input)).toEqual({ status: 'cancelled', turnId: 'turn-1' })
    expect(cancelCalls()).toHaveLength(1)
  })

  it('refuses a fenced turn that is not current, leaving it running', async () => {
    const host = startHost()
    await host.launch()
    cancelAnswer = { cancelled: false }

    const result = await host.cancelTurn({
      operationId: 'cancel-2',
      projectKey: PROJECT,
      sessionId: CHAT,
      turnId: 'turn-other'
    })

    expect(result).toMatchObject({ status: 'refused', code: 'turn_mismatch' })
    expect(cancelCalls()[0][1]).toMatchObject({ turnId: 'turn-other' })
  })

  it('refuses not_active when no turn is in flight', async () => {
    const host = startHost()
    await host.launch()
    cancelAnswer = { cancelled: false }

    expect(
      await host.cancelTurn({ operationId: 'cancel-3', projectKey: PROJECT, sessionId: CHAT })
    ).toMatchObject({ status: 'refused', code: 'not_active' })
  })

  it('refuses a session this plugin did not launch', async () => {
    const host = startHost()
    await host.launch()

    expect(
      await host.cancelTurn({ operationId: 'cancel-4', projectKey: PROJECT, sessionId: 'chat-x' })
    ).toMatchObject({ status: 'refused', code: 'not_found' })
    expect(cancelCalls()).toEqual([])
  })

  it('refuses scope_denied after the grant is withdrawn, without calling the host', async () => {
    const host = startHost()
    await host.launch()
    grants = []

    expect(
      await host.cancelTurn({ operationId: 'cancel-5', projectKey: PROJECT, sessionId: CHAT })
    ).toMatchObject({ status: 'refused', code: 'scope_denied' })
    expect(cancelCalls()).toEqual([])
  })
})

describe('sessions.cancelTurn on a terminal', () => {
  it('interrupts the terminal turn and preserves the session', async () => {
    saveTerminalRow()
    const result = await startHost().cancelTurn({
      operationId: 'cancel-t1',
      projectKey: PROJECT,
      sessionId: 'term-1'
    })

    expect(result).toEqual({ status: 'cancelled', turnId: null })
    expect(sendCalls()).toHaveLength(1)
    expect(sendCalls()[0][1]).toMatchObject({ terminal: 'tab-9', interrupt: true })
  })

  it('refuses a turn fence on a terminal without interrupting', async () => {
    saveTerminalRow()
    const result = await startHost().cancelTurn({
      operationId: 'cancel-t2',
      projectKey: PROJECT,
      sessionId: 'term-1',
      turnId: 'turn-1'
    })

    expect(result).toMatchObject({ status: 'refused', code: 'turn_mismatch' })
    expect(sendCalls()).toEqual([])
  })

  it('refuses cancel_failed when the terminal does not accept the interrupt', async () => {
    saveTerminalRow()
    terminalAccepted = false

    const result = await startHost().cancelTurn({
      operationId: 'cancel-t3',
      projectKey: PROJECT,
      sessionId: 'term-1'
    })

    expect(result).toMatchObject({ status: 'refused', code: 'cancel_failed' })
  })
})

describe('one interrupt per operation', () => {
  const input = { operationId: 'cancel-t4', projectKey: PROJECT, sessionId: 'term-1' }

  it('sends one interrupt for calls made at the same time', async () => {
    saveTerminalRow()
    const host = startHost()

    const results = await Promise.all([host.cancelTurn(input), host.cancelTurn(input)])

    expect(results).toEqual([
      { status: 'cancelled', turnId: null },
      { status: 'cancelled', turnId: null }
    ])
    expect(sendCalls()).toHaveLength(1)
  })

  it('never interrupts again after losing the first answer', async () => {
    saveTerminalRow()
    const answer = fake.call.getMockImplementation()!
    fake.call.mockImplementation(async (method, ...rest) => {
      if (method === 'terminal.send') {
        throw new Error('connection lost')
      }
      return answer(method, ...rest)
    })
    await expect(startHost().cancelTurn(input)).rejects.toThrow('connection lost')

    expect(await startHost().cancelTurn(input)).toMatchObject({
      status: 'refused',
      code: 'cancel_failed'
    })
    expect(sendCalls()).toHaveLength(1)
  })
})

describe('sessions.inspect activity', () => {
  it('merges chat activity when the host can read it', async () => {
    const host = startHost()
    await host.launch()
    fake.host.chatActivity = async () => ({
      lastActivityAt: '2026-01-01T00:00:00.000Z',
      hasCompletedTurn: true,
      turnId: 'turn-9',
      toolCalls: [{ name: 'Bash', state: 'failed', signature: 'abc123' }]
    })

    const result = await host.inspect(CHAT)

    expect(result).toMatchObject({
      found: true,
      lastActivityAt: '2026-01-01T00:00:00.000Z',
      hasCompletedTurn: true,
      turnId: 'turn-9',
      toolCalls: [{ name: 'Bash', state: 'failed', signature: 'abc123' }]
    })
  })

  it('omits activity fields when the host cannot read them', async () => {
    const host = startHost()
    await host.launch()

    const result = await host.inspect(CHAT)

    expect(result).toMatchObject({ found: true })
    expect(result).not.toHaveProperty('toolCalls')
    expect(result).not.toHaveProperty('lastActivityAt')
  })
})

describe('chatActivityFromSnapshot', () => {
  const item = (itemId: string, sequence: number, observedAt: number, body: unknown) => ({
    itemId,
    revision: 1,
    sequence,
    observedAt,
    body
  })

  it('reports the running turn, last activity and only signatures for failures', () => {
    const snapshot: AgentJournalSnapshot = {
      sessionId: CHAT,
      cursor: { epoch: 'e', sequence: 4 },
      submissions: [],
      items: [
        item('i1', 1, 1000, { kind: 'message', role: 'user', blocks: [] }),
        item('i2', 2, 2000, { kind: 'turn', turnId: 'turn-1', state: 'running' }),
        item('i3', 3, 3000, {
          kind: 'tool-call',
          name: 'Bash',
          input: { command: 'secret-command' },
          callId: 'c1',
          state: 'failed',
          exitCode: 2,
          output: { head: 'secret output', byteLength: 13, digest: 'digest-1', truncated: false }
        }),
        item('i4', 4, 4000, {
          kind: 'tool-call',
          name: 'Read',
          input: {},
          state: 'completed'
        })
      ]
    } as AgentJournalSnapshot

    const activity = chatActivityFromSnapshot(snapshot)

    expect(activity.lastActivityAt).toBe(new Date(4000).toISOString())
    expect(activity.hasCompletedTurn).toBe(false)
    expect(activity.turnId).toBe('turn-1')
    expect(activity.toolCalls).toHaveLength(2)
    expect(activity.toolCalls[0]).toMatchObject({
      name: 'Bash',
      state: 'failed',
      callId: 'c1',
      exitCode: 2
    })
    expect(activity.toolCalls[0].signature).toMatch(/^[0-9a-f]{16}$/)
    expect(JSON.stringify(activity.toolCalls)).not.toContain('secret')
    expect(activity.toolCalls[1]).toEqual({ name: 'Read', state: 'completed' })
  })

  it('marks a completed turn and keeps its id when nothing runs', () => {
    const snapshot: AgentJournalSnapshot = {
      sessionId: CHAT,
      cursor: { epoch: 'e', sequence: 2 },
      submissions: [],
      items: [
        item('i1', 1, 1000, { kind: 'turn', turnId: 'turn-0', state: 'completed' }),
        item('i2', 2, 2000, { kind: 'tool-call', name: 'Read', input: {}, state: 'completed' })
      ]
    } as AgentJournalSnapshot

    const activity = chatActivityFromSnapshot(snapshot)

    expect(activity.hasCompletedTurn).toBe(true)
    expect(activity.turnId).toBe('turn-0')
    // The tool call after the completed turn item belongs to that turn.
    expect(activity.toolCalls).toEqual([{ name: 'Read', state: 'completed' }])
  })
})
