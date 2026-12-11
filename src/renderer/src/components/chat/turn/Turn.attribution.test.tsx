// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session-journal-types'
import type { AgentMessageSource } from '../../../../../shared/agent-session-message-source'
import { formatScreenContextEnvelope } from '../../../../../shared/avatar/avatar-envelopes'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { ChatTurn } from '../chat-turns'
import { ChatTurnEnvContext, type ChatTurnEnv } from './chat-turn-env'
import { Turn } from './Turn'

vi.mock('@/components/confirmation-dialog-context', () => ({
  useConfirmationDialog: () => vi.fn()
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const env: ChatTurnEnv = {
  sessionId: 'session-1',
  target: { kind: 'local' } satisfies RuntimeClientTarget,
  roster: new Map(),
  rewind: undefined,
  answerableAskIds: new Set(),
  respond: async () => undefined,
  cancelAsk: () => {},
  markdown: { assets: undefined, onOpenLink: () => {} },
  onOpenPlan: undefined,
  onOpenVisual: undefined,
  onSendComments: undefined,
  hostServesV1ChatMethods: true
}

function messageBody(from: AgentMessageSource | undefined, text: string): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }],
    ...(from ? { from } : {})
  }
}

function turn(from: AgentMessageSource | undefined, text: string, switched: boolean): ChatTurn {
  return {
    key: 'turn-1',
    at: 0,
    startedAt: 0,
    user: {
      itemId: 'item-1',
      revision: 1,
      sequence: 1,
      observedAt: 0,
      body: messageBody(from, text)
    },
    blocks: [],
    end: null,
    agent: 'claude',
    beforeSwitch: false,
    switched,
    laterTurns: 0,
    recordRunning: false,
    turnId: null
  }
}

function avatarSource(names: (string | null)[]): AgentMessageSource {
  return {
    kind: 'agent',
    orchestration: null,
    senders: names.map((name, index) => ({
      party: { address: `agent-${index}`, terminalHandle: null, quirkySessionId: null },
      name
    }))
  }
}

function renderTurn(
  from: AgentMessageSource | undefined,
  {
    text = 'Please check the build',
    switched = false,
    avatar = false
  }: { text?: string; switched?: boolean; avatar?: boolean } = {}
): void {
  render(
    <ChatTurnEnvContext.Provider value={env}>
      <Turn
        turn={turn(from, text, switched)}
        index={0}
        isLatest={false}
        isWorking={false}
        avatar={avatar}
        expanded={false}
        onToggle={() => {}}
      />
    </ChatTurnEnvContext.Provider>
  )
}

describe('Turn user message attribution', () => {
  it('keeps the owner bubble for a message without a sender', () => {
    renderTurn(undefined)

    expect(screen.getByLabelText('Your message')).toHaveTextContent('Please check the build')
    expect(screen.queryByText(/Message from/)).toBeNull()
  })

  it('names the sender and drops the owner label for an avatar message', () => {
    renderTurn(avatarSource(['Avatar']))

    expect(screen.getByLabelText('Message from Avatar')).toHaveTextContent('Please check the build')
    expect(screen.getByText('Message from Avatar')).toBeInTheDocument()
    expect(screen.queryByLabelText('Your message')).toBeNull()
  })

  it('names an unnamed sender and counts senders beyond the shown ones', () => {
    renderTurn(avatarSource([null, 'A', 'B', 'C', 'D']))

    expect(screen.getByText('Message from an agent, A, B +2')).toBeInTheDocument()
  })
})

describe('Turn screen context', () => {
  it('shows leading context separately and copies only the exact user text', async () => {
    const writeClipboardText = vi.fn(async () => undefined)
    vi.stubGlobal('api', { ui: { writeClipboardText } })
    const envelope = formatScreenContextEnvelope({
      windowId: 'fixture-window',
      label: 'Billing workspace',
      view: 'terminal',
      worktreeId: null,
      hostId: 'local',
      tab: null,
      file: null
    })
    const text = 'Please check  the build.\nKeep <screen-context> literal.'
    renderTurn(undefined, { text: `${envelope}\n${text}`, switched: true, avatar: true })

    const transcriptTurn = screen.getByRole('region', { name: 'Turn 1' })
    const chip = within(transcriptTurn).getByTestId('avatar-context-chip')
    const bubble = within(transcriptTurn).getByLabelText('Your message')
    expect(within(chip).getByText('Billing workspace')).toBeVisible()
    expect(bubble).toBeVisible()
    expect(bubble).not.toContainElement(chip)
    expect(bubble.textContent).toBe(text)
    expect(transcriptTurn).not.toHaveTextContent('fixture-window')

    fireEvent.keyDown(within(transcriptTurn).getByRole('button', { name: 'Turn actions' }), {
      key: 'Enter'
    })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy' }))
    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith(text)
  })

  it.each([
    ['invalid JSON', '{bad}'],
    ['invalid context fields', '{"label":"Incomplete context"}']
  ])('renders a leading envelope with %s literally', (_kind, payload) => {
    const text = `<screen-context>${payload}</screen-context>\nPlease check the build`
    renderTurn(undefined, { text, avatar: true })

    expect(screen.queryByTestId('avatar-context-chip')).not.toBeInTheDocument()
    const bubble = screen.getByLabelText('Your message')
    expect(bubble).toBeVisible()
    expect(bubble.textContent).toBe(text)
  })
})
