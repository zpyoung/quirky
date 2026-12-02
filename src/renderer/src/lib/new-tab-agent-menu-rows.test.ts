import { describe, expect, it } from 'vitest'
import type { TuiAgent } from '../../../shared/tui-agent'
import {
  buildNewTabAgentMenuRows,
  newBrainstormMenuRows,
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
    ['wsl', 'wsl'],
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

it('offers New brainstorm on the Chat row engine, and not where no engine can run a chat', () => {
  expect(newBrainstormMenuRows(buildNewTabAgentMenuRows(input))).toEqual([
    { kind: 'chat', engine: 'claude', brainstorm: true }
  ])
  expect(
    newBrainstormMenuRows(buildNewTabAgentMenuRows({ ...input, detectedOnHost: ['gemini'] }))
  ).toEqual([])
})
