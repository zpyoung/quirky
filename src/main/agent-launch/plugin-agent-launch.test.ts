import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { AgentLaunch } from '../../shared/rpc-contract/agent-launch-params'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { resolveChatLaunchAgent } from '../runtime/rpc/methods/agent-launch-chat-engine'
import { structuredAgentRoster } from '../runtime/structured-agent-roster'
import { testPluginRegistration } from '../runtime/structured-agent-roster.test-support'
import { resolveUnlaunchedAgentIntent } from './agent-launch-any-agent-intent'
import { decideAgentLaunchMode, registeredStructuredAgents } from './agent-launch-mode'

const AGENT = 'pi-bolt-p0123456789'
const TARGET = { kind: 'existing', worktree: 'id:wt-1' }

const runtime = (settings: Record<string, unknown> = {}) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a chat launch reads only settings and the workspace scope.
  ({
    requireStore: () => ({ getSettings: () => settings }),
    showTerminalWorkspaceLaunchScope: vi.fn(async () => ({
      id: 'wt-1',
      path: '/repo',
      connectionId: null
    }))
  }) as unknown as QuirkyRuntimeService

const wire = (params: Record<string, unknown>) => AgentLaunch.parse({ target: TARGET, ...params })

beforeAll(() => structuredAgentRoster.add(testPluginRegistration(AGENT)))
afterAll(() => structuredAgentRoster.remove(AGENT))

describe('launching a plugin agent', () => {
  it('is accepted by the wire for its id shape only', () => {
    expect(wire({ agent: AGENT, surface: 'chat' })).toMatchObject({ agent: AGENT })
    expect(wire({ agent: 'chat', engine: AGENT })).toMatchObject({ agent: AGENT, surface: 'chat' })
    expect(() => wire({ agent: 'pi-bolt' })).toThrow('Unknown TUI agent')
  })

  it('refuses every terminal form and never picks another agent', async () => {
    for (const surface of [undefined, 'terminal'] as const) {
      expect(() => resolveChatLaunchAgent(wire({ agent: AGENT, surface }), runtime())).toThrow(
        'only runs as a chat'
      )
      expect(() =>
        decideAgentLaunchMode({ placement: { agent: AGENT }, ...(surface ? { surface } : {}) })
      ).toThrow('only runs as a chat')
    }
    await expect(
      resolveUnlaunchedAgentIntent(
        wire({ agent: AGENT, surface: 'chat', reuseTerminal: { handle: 'term_1' } }),
        runtime(),
        null
      )
    ).rejects.toMatchObject({ code: 'plugin_agent_chat_only' })
  })

  it('resolves to a chat of that agent', async () => {
    expect(registeredStructuredAgents()).toContain(AGENT)
    expect(decideAgentLaunchMode({ placement: { agent: AGENT }, surface: 'chat' })).toMatchObject({
      mode: 'structured'
    })
    await expect(
      resolveUnlaunchedAgentIntent(
        wire({ agent: 'chat' }),
        runtime({ newChatEngine: { agent: AGENT } }),
        null
      )
    ).resolves.toMatchObject({
      agent: AGENT,
      surface: 'chat',
      target: { kind: 'existing', worktree: 'wt-1', workspacePath: '/repo' }
    })
  })

  it('refuses the chat of an agent no plugin provides here', () => {
    expect(() =>
      decideAgentLaunchMode({
        placement: { agent: 'gone-p0123456789' },
        surface: 'chat'
      })
    ).toThrow("Chat can't start here")
  })
})
