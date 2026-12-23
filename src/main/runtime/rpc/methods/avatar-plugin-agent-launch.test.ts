import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { AgentLaunch } from '../../../../shared/rpc-contract/agent-launch-params'
import { findAvatarVerb } from '../../../../shared/avatar/avatar-verbs'
import {
  BILLING_WORKTREE,
  FOLDER_WORKTREE,
  REMOTE_HOST,
  SESSION_ID,
  createGateHarness,
  inboxTurn,
  userTurn
} from '../../../avatar/avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID } from '../../../avatar/avatar-rpc-port'
import { structuredAgentRoster } from '../../structured-agent-roster'
import { TEST_PI_AGENT, testPluginRegistration } from '../../structured-agent-roster.test-support'
import { methodNamed, rpcContext, runtimeStub } from './agent-launch.test-fixture'
import { STRUCTURED_AGENT_SESSION_AGENTS_METHODS } from './structured-agent-session-agents'

const createSession = vi.fn(async (_args: Record<string, unknown>) => ({
  ok: true as const,
  value: { sessionId: 'sess-plugin', fence: 1 }
}))
const sendPrompt = vi.fn(async (_args: Record<string, unknown>) => 'message-1')

vi.mock('./structured-agent-session-create', () => ({
  createStructuredAgentSessionForWorktree: (args: Record<string, unknown>) => createSession(args)
}))
vi.mock('./agent-launch-structured-prompt', () => ({
  commitStructuredAgentSessionLaunchPrompt: (args: Record<string, unknown>) => sendPrompt(args)
}))

const { AGENT_LAUNCH_METHODS } = await import('./agent-launch')
const launch = methodNamed(AGENT_LAUNCH_METHODS, 'agent.launch')
const [agents] = STRUCTURED_AGENT_SESSION_AGENTS_METHODS

beforeAll(() => structuredAgentRoster.add(testPluginRegistration()))
afterAll(() => structuredAgentRoster.remove(TEST_PI_AGENT))
beforeEach(() => {
  createSession.mockClear()
  sendPrompt.mockClear()
})

function connectLaunch(harness: ReturnType<typeof createGateHarness>, host = AVATAR_LOCAL_HOST_ID) {
  const runtime = runtimeStub()
  const context = rpcContext(runtime, { caller: { kind: 'avatar', sessionId: SESSION_ID } })
  harness.rpc.on(host, 'worktree.ps', () => ({
    worktrees: [
      { worktreeId: BILLING_WORKTREE, workspaceKind: 'worktree', agents: [] },
      { worktreeId: FOLDER_WORKTREE, workspaceKind: 'folder-workspace', agents: [] }
    ]
  }))
  harness.rpc.on(host, 'agentSession.agents', (params) =>
    agents.handler(agents.params.parse(params), context)
  )
  harness.rpc.on(host, 'agent.launch', (params) =>
    launch.handler(launch.params.parse(params), context)
  )
  return runtime
}

const AgentRows = z.object({
  agents: z.array(z.object({ agent: z.string(), displayName: z.string().optional() }))
})

describe('the avatar launching a plugin agent', () => {
  it.each([BILLING_WORKTREE, FOLDER_WORKTREE])(
    'discovers the registered ID and starts its chat with the prompt in %s',
    async (worktree) => {
      const harness = createGateHarness(
        userTurn('Have Pi-Bolt build the plan', { screenWorktreeId: worktree })
      )
      const runtime = connectLaunch(harness)
      const found = await harness.gate.invoke(SESSION_ID, {
        verb: 'verbs.find',
        args: { need: 'available plugin agents' }
      })
      expect(found.result).toMatchObject({
        verbs: expect.arrayContaining([expect.objectContaining({ name: 'agent.available' })])
      })
      const listed = await harness.gate.invoke(SESSION_ID, { verb: 'agent.available', args: {} })
      const plugin = AgentRows.parse(listed.result).agents.find(
        (row) => row.displayName === 'Pi-Bolt'
      )
      expect(plugin?.agent).toBe(TEST_PI_AGENT)
      if (!plugin) {
        throw new Error('Pi-Bolt was not listed')
      }

      const started = await harness.gate.invoke(SESSION_ID, {
        verb: 'agent.launch',
        args: {
          worktree,
          agent: plugin.agent,
          prompt: 'Build the group chat from the committed plan.'
        }
      })

      expect(started.result).toMatchObject({
        worktreeId: worktree,
        outcome: { kind: 'structured' }
      })
      expect(createSession).toHaveBeenCalledWith(
        expect.objectContaining({
          agent: plugin.agent,
          worktree: `id:${worktree}`,
          activate: false
        })
      )
      expect(sendPrompt).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'sess-plugin',
          text: 'Build the group chat from the committed plan.'
        })
      )
      expect(runtime.createTerminal).not.toHaveBeenCalled()
      expect(harness.floor.holds).toEqual([])
    }
  )

  it('keeps a declined inbox launch behind the existing floor', async () => {
    const harness = createGateHarness(inboxTurn([]))
    connectLaunch(harness)
    harness.floor.outcome = 'declined'

    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'agent.launch',
        args: { worktree: BILLING_WORKTREE, agent: TEST_PI_AGENT, prompt: 'Build the plan.' }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })

    expect(harness.floor.holds[0]?.reasons).toContain('inbox-starts-work')
    expect(harness.floor.holds[0]?.prompts).toEqual(['Build the plan.'])
    expect(createSession).not.toHaveBeenCalled()
  })

  it('does not start a second agent in a busy folder when its hold is declined', async () => {
    const harness = createGateHarness(
      userTurn('Start Pi-Bolt', { screenWorktreeId: FOLDER_WORKTREE })
    )
    connectLaunch(harness)
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.ps', () => ({
      worktrees: [
        {
          worktreeId: FOLDER_WORKTREE,
          workspaceKind: 'folder-workspace',
          agents: [{ state: 'working' }]
        }
      ]
    }))
    harness.floor.outcome = 'declined'

    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'agent.launch',
        args: { worktree: FOLDER_WORKTREE, agent: TEST_PI_AGENT, prompt: 'Build the plan.' }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(harness.floor.holds[0]?.reasons).toEqual(['busy-folder'])
    expect(createSession).not.toHaveBeenCalled()
  })

  it('routes discovery and launch to the paired host that owns the workspace', async () => {
    const harness = createGateHarness(userTurn('Start Pi-Bolt in billing-api'))
    const runtime = connectLaunch(harness, REMOTE_HOST)
    await harness.gate.invoke(SESSION_ID, { verb: 'agent.available', args: {}, host: REMOTE_HOST })
    await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.launch',
      args: {
        worktree: BILLING_WORKTREE,
        agent: TEST_PI_AGENT,
        surface: 'chat',
        prompt: 'Build the plan.'
      },
      host: REMOTE_HOST
    })

    expect(
      harness.rpc.calls.filter((call) =>
        ['agentSession.agents', 'agent.launch'].includes(call.method)
      )
    ).toMatchObject([{ hostId: REMOTE_HOST }, { hostId: REMOTE_HOST }])
    expect(createSession).toHaveBeenCalledWith(expect.objectContaining({ agent: TEST_PI_AGENT }))
    expect(runtime.createTerminal).not.toHaveBeenCalled()
  })

  it('does not turn an explicit terminal request into a chat', async () => {
    const harness = createGateHarness(
      userTurn('Start Pi-Bolt', { screenWorktreeId: BILLING_WORKTREE })
    )
    const runtime = connectLaunch(harness)
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'agent.launch',
        args: {
          worktree: BILLING_WORKTREE,
          agent: TEST_PI_AGENT,
          surface: 'terminal',
          prompt: 'Build the plan.'
        }
      })
    ).rejects.toThrow('only runs as a chat')
    expect(createSession).not.toHaveBeenCalled()
    expect(runtime.createTerminal).not.toHaveBeenCalled()
  })

  it('does not substitute a built-in agent for an unregistered plugin', async () => {
    const harness = createGateHarness(
      userTurn('Start the plugin agent', { screenWorktreeId: BILLING_WORKTREE })
    )
    const runtime = connectLaunch(harness)
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'agent.launch',
        args: { worktree: BILLING_WORKTREE, agent: 'gone-pabcdef0123', prompt: 'Build the plan.' }
      })
    ).rejects.toThrow("Chat can't start here")
    expect(createSession).not.toHaveBeenCalled()
    expect(runtime.createTerminal).not.toHaveBeenCalled()
  })

  it('preserves built-in terminal defaults and accepts explicit chat engines', () => {
    const verb = findAvatarVerb('agent.launch')
    if (verb?.binding !== 'rpc') {
      throw new Error('Missing agent.launch verb')
    }
    const wire = (args: Record<string, unknown>) => {
      const prepared = verb.prepare(
        { worktree: BILLING_WORKTREE, prompt: 'Build the plan.', ...args },
        AVATAR_LOCAL_HOST_ID
      )
      if (!prepared.ok) {
        throw prepared.error
      }
      return AgentLaunch.parse(prepared.call.params)
    }
    expect(wire({ agent: 'claude' }).surface).toBeUndefined()
    expect(wire({ agent: 'claude', surface: 'chat' }).surface).toBe('chat')
    expect(wire({ agent: 'chat', engine: TEST_PI_AGENT })).toMatchObject({
      agent: TEST_PI_AGENT,
      surface: 'chat'
    })
  })
})
