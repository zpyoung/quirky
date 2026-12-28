import { describe, expect, it } from 'vitest'
import type { TuiAgent } from '../../../shared/tui-agent'
import { PI_BOLT_AGENT_ID } from '../../../shared/plugins/pi-bolt-agent-id'
import {
  buildNewTabAgentMenuRows,
  newWorkflowMenuRows,
  type HostChatAnswer
} from './new-tab-agent-menu-rows'

const disabledTuiAgents: TuiAgent[] = ['pi']
const input = {
  settings: { disabledTuiAgents },
  detectedOnHost: ['claude', 'gemini'] as const,
  chatAgents: ['claude', 'codex', 'pi'] as const,
  hostChatAnswer: (): HostChatAnswer => 'yes'
}

describe('the Chat row', () => {
  it('is one row, first, and every installed agent follows it as a terminal row', () => {
    expect(buildNewTabAgentMenuRows(input)).toEqual([
      { kind: 'chat', engine: 'claude' },
      { kind: 'terminal', agent: 'claude' },
      { kind: 'terminal', agent: 'gemini' }
    ])
  })

  it('names the engine and model New chats start on when that engine can run here', () => {
    expect(
      buildNewTabAgentMenuRows({
        ...input,
        settings: { ...input.settings, newChatEngine: { agent: 'codex', model: 'gpt-5.6-sol' } },
        detectedOnHost: ['claude', 'codex']
      })
    ).toEqual([
      { kind: 'chat', engine: 'codex', model: 'gpt-5.6-sol' },
      { kind: 'terminal', agent: 'claude' },
      { kind: 'terminal', agent: 'codex' }
    ])
  })

  it('falls back to the first runnable engine when New chats start on is not installed here', () => {
    expect(
      buildNewTabAgentMenuRows({
        ...input,
        settings: { ...input.settings, newChatEngine: { agent: 'codex', model: 'gpt-5.6-sol' } }
      })[0]
    ).toEqual({ kind: 'chat', engine: 'claude' })
  })

  it('skips an engine the owner switched off in Chat engines, though its terminal row stays', () => {
    expect(
      buildNewTabAgentMenuRows({
        ...input,
        settings: { ...input.settings, nativeChatProviders: { claude: false } },
        detectedOnHost: ['claude', 'codex']
      })
    ).toEqual([
      { kind: 'chat', engine: 'codex' },
      { kind: 'terminal', agent: 'claude' },
      { kind: 'terminal', agent: 'codex' }
    ])
  })

  it('stays, with no engine, when nothing installed can run a chat', () => {
    expect(buildNewTabAgentMenuRows({ ...input, detectedOnHost: ['gemini'] }).slice(0, 2)).toEqual([
      { kind: 'chat', engine: null },
      { kind: 'terminal', agent: 'gemini' }
    ])
  })

  it('hides no terminal row behind a chat engine the host does not list', () => {
    expect(
      buildNewTabAgentMenuRows({
        ...input,
        detectedOnHost: ['claude', 'opencode'],
        chatAgents: ['claude', 'opencode'],
        hostChatAnswer: (agent) => (agent === 'opencode' ? 'not-on-host' : 'yes')
      })
    ).toEqual([
      { kind: 'chat', engine: 'claude' },
      { kind: 'terminal', agent: 'claude' },
      { kind: 'terminal', agent: 'opencode' }
    ])
  })
})

describe('where Chat cannot run', () => {
  it.each([
    ['ssh', 'ssh'],
    ['no-chats', 'not-on-host'],
    ['not-yet-known', 'check-failed']
  ] as const)('shows the Chat row disabled for a %s host answer', (answer, reason) => {
    expect(buildNewTabAgentMenuRows({ ...input, hostChatAnswer: () => answer })).toEqual([
      { kind: 'chat-unavailable', reason },
      { kind: 'terminal', agent: 'claude' },
      { kind: 'terminal', agent: 'gemini' }
    ])
  })

  it('shows the Chat row disabled in the browser client', () => {
    expect(buildNewTabAgentMenuRows({ ...input, isBrowserClient: true })[0]).toEqual({
      kind: 'chat-unavailable',
      reason: 'browser'
    })
  })

  it('reports a failed agent inventory as a failed check, not an empty one', () => {
    expect(buildNewTabAgentMenuRows({ ...input, detectedOnHost: null })).toEqual([
      { kind: 'chat-unavailable', reason: 'check-failed' }
    ])
  })
})

it('offers New workflow on the Chat row engine, and not where no engine can run a chat', () => {
  expect(newWorkflowMenuRows(buildNewTabAgentMenuRows(input))).toEqual([
    { kind: 'chat', engine: 'claude' }
  ])
  expect(
    newWorkflowMenuRows(buildNewTabAgentMenuRows({ ...input, detectedOnHost: ['gemini'] }))
  ).toEqual([])
})

it('offers Pi-Bolt directly without replacing the Chat or workflow default', () => {
  const rows = buildNewTabAgentMenuRows({
    ...input,
    detectedOnHost: ['claude'],
    chatAgents: ['claude', PI_BOLT_AGENT_ID]
  })
  expect(rows).toEqual([
    { kind: 'chat', engine: 'claude' },
    { kind: 'chat', engine: PI_BOLT_AGENT_ID, direct: true },
    { kind: 'terminal', agent: 'claude' }
  ])
  expect(newWorkflowMenuRows(rows)).toEqual([{ kind: 'chat', engine: 'claude' }])
  expect(
    buildNewTabAgentMenuRows({
      ...input,
      detectedOnHost: [],
      chatAgents: [PI_BOLT_AGENT_ID],
      settings: { nativeChatProviders: { [PI_BOLT_AGENT_ID]: false } }
    })
  ).toEqual([{ kind: 'chat', engine: null }])
})

describe("a plugin's agent", () => {
  const PLUGIN = 'pi-bolt-p0123456789'

  it('takes the Chat row when New chats start on it, and never gets a terminal row', () => {
    expect(
      buildNewTabAgentMenuRows({
        ...input,
        settings: { newChatEngine: { agent: PLUGIN } },
        detectedOnHost: ['claude'],
        chatAgents: ['claude', PLUGIN]
      })
    ).toEqual([
      { kind: 'chat', engine: PLUGIN },
      { kind: 'terminal', agent: 'claude' }
    ])
  })

  it('needs no installed program here, only a host that can run it', () => {
    const rows = (answer: HostChatAnswer) =>
      buildNewTabAgentMenuRows({
        ...input,
        settings: {},
        detectedOnHost: [],
        chatAgents: [PLUGIN],
        hostChatAnswer: (agent) => (agent === PLUGIN ? answer : 'yes')
      })

    expect(rows('yes')).toEqual([{ kind: 'chat', engine: PLUGIN }])
    expect(rows('not-on-host')).toEqual([{ kind: 'chat', engine: null }])
  })
})
