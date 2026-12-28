// @vitest-environment happy-dom

import React, { type ReactNode, act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionContinuationRequest } from '@/lib/agent-session-continuation'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'

const mocks = vi.hoisted(() => ({
  detectAgents: vi.fn(),
  launchContinuation: vi.fn(),
  settings: {
    defaultTuiAgent: 'codex',
    disabledTuiAgents: [] as string[],
    defaultAgentOpensChat: false,
    newChatEngine: undefined as { agent: string } | undefined
  }
}))

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: unknown) => unknown) => selector({ settings: mocks.settings })
}))
vi.mock('@/lib/launch-agent-session-continuation', () => ({
  detectAgentSessionContinuationAgents: mocks.detectAgents,
  launchAgentSessionContinuation: mocks.launchContinuation
}))
vi.mock('@/lib/launch-chat-in-new-tab', () => ({
  launchChatInNewTab: vi.fn(),
  chatLaunchRefusalText: (reason: string) => `refused:${reason}`
}))
vi.mock('@/lib/agent-catalog', () => ({
  getAgentCatalog: () => [{ id: 'codex', label: 'Codex' }],
  getAgentLabel: () => 'Codex'
}))
vi.mock('@/components/agent/AgentLaunchPicker', () => ({
  default: ({
    value,
    allowBlankTerminal,
    allowPiBolt,
    onValueChange
  }: {
    value: { agent: string | null }
    allowBlankTerminal?: boolean
    allowPiBolt?: boolean
    onValueChange?: (pick: { agent: string; engine?: string }) => void
  }) =>
    React.createElement(
      'div',
      {
        'data-agent': value.agent ?? '',
        'data-allow-blank': String(allowBlankTerminal === true),
        'data-allow-pi-bolt': String(allowPiBolt === true)
      },
      React.createElement(
        'button',
        {
          onClick: () => onValueChange?.({ agent: 'chat', engine: PI_BOLT_AGENT_ID })
        },
        'Pick Pi-Bolt'
      )
    )
}))
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
    open ? React.createElement('div', null, children) : null,
  DialogContent: ({ children }: { children?: ReactNode }) =>
    React.createElement('div', null, children),
  DialogDescription: ({ children }: { children?: ReactNode }) =>
    React.createElement('p', null, children),
  DialogFooter: ({ children }: { children?: ReactNode }) =>
    React.createElement('footer', null, children),
  DialogHeader: ({ children }: { children?: ReactNode }) =>
    React.createElement('header', null, children),
  DialogTitle: ({ children }: { children?: ReactNode }) => React.createElement('h2', null, children)
}))
vi.mock('@/components/ui/select', () => ({
  Select: ({ children }: { children?: ReactNode }) => React.createElement('div', null, children),
  SelectContent: ({ children }: { children?: ReactNode }) =>
    React.createElement('div', null, children),
  SelectItem: ({ children }: { children?: ReactNode }) =>
    React.createElement('div', null, children),
  SelectTrigger: ({ children }: { children?: ReactNode }) =>
    React.createElement('button', null, children),
  SelectValue: () => React.createElement('span')
}))

import { AgentSessionContinuationDialog } from './AgentSessionContinuationDialog'

function request(worktreeId: string): AgentSessionContinuationRequest {
  return {
    source: { capturedText: 'previous session', sourceAgent: 'codex' },
    worktreeId,
    workspacePath: '/repo',
    launchSource: 'sidebar'
  }
}

describe('AgentSessionContinuationDialog', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    vi.clearAllMocks()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('clears a prior detection failure while detecting a new request', async () => {
    let resolveSecond: (agents: ['codex']) => void = () => {}
    mocks.detectAgents.mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(
      new Promise<['codex']>((resolve) => {
        resolveSecond = resolve
      })
    )

    await act(async () => {
      root.render(
        <AgentSessionContinuationDialog open request={request('wt-1')} onOpenChange={vi.fn()} />
      )
    })
    await vi.waitFor(() => expect(container.textContent).toContain('Could not detect Agents'))

    act(() => {
      root.render(
        <AgentSessionContinuationDialog open request={request('wt-2')} onOpenChange={vi.fn()} />
      )
    })
    expect(container.textContent).toContain('Detecting Agents')
    expect(container.textContent).not.toContain('Could not detect Agents')

    await act(async () => resolveSecond(['codex']))
    await vi.waitFor(() => expect(container.querySelector('[data-agent="codex"]')).not.toBeNull())
    // Why: continuing a chat needs an agent to resume it into.
    expect(container.querySelector('[data-allow-blank="false"]')).not.toBeNull()
    expect(container.querySelector('[data-allow-pi-bolt="true"]')).not.toBeNull()
  })

  it('starts a Pi-Bolt handoff through the chat pick even with no detected TUI agents', async () => {
    const onOpenChange = vi.fn()
    mocks.detectAgents.mockResolvedValue([])
    mocks.launchContinuation.mockResolvedValue(true)

    await act(async () => {
      root.render(
        <AgentSessionContinuationDialog
          open
          request={request('wt-1')}
          onOpenChange={onOpenChange}
        />
      )
    })
    await vi.waitFor(() =>
      expect(container.textContent).toContain('No enabled Agents were detected')
    )

    const pickButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Pick Pi-Bolt')
    )
    await act(async () => pickButton?.click())

    const startButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Start New Session')
    )
    expect(startButton?.disabled).toBe(false)
    await act(async () => startButton?.click())
    await vi.waitFor(() => expect(mocks.launchContinuation).toHaveBeenCalled())
    expect(mocks.launchContinuation).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: 'chat',
        engine: PI_BOLT_AGENT_ID,
        prompt: expect.any(String)
      })
    )
    await vi.waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it('preselects Pi-Bolt when it is the default chat engine', async () => {
    mocks.settings.defaultAgentOpensChat = true
    mocks.settings.newChatEngine = { agent: PI_BOLT_AGENT_ID }
    mocks.detectAgents.mockResolvedValue(['codex'])

    await act(async () => {
      root.render(
        <AgentSessionContinuationDialog open request={request('wt-1')} onOpenChange={vi.fn()} />
      )
    })

    await vi.waitFor(() => expect(container.querySelector('[data-agent="chat"]')).not.toBeNull())
    mocks.settings.defaultAgentOpensChat = false
    mocks.settings.newChatEngine = undefined
  })

  it('blocks a Pi-Bolt start that names a subdirectory and shows the unsupported message', async () => {
    mocks.detectAgents.mockResolvedValue(['codex'])
    const subdirRequest = { ...request('wt-1'), initialCwd: '/repo/packages/app' }

    await act(async () => {
      root.render(
        <AgentSessionContinuationDialog open request={subdirRequest} onOpenChange={vi.fn()} />
      )
    })
    await vi.waitFor(() => expect(container.querySelector('[data-agent="codex"]')).not.toBeNull())

    const pickButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Pick Pi-Bolt')
    )
    await act(async () => pickButton?.click())

    expect(container.textContent).toContain('refused:custom-start-directory')
    const startButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Start New Session')
    )
    expect(startButton?.disabled).toBe(true)
    expect(mocks.launchContinuation).not.toHaveBeenCalled()
  })
})
