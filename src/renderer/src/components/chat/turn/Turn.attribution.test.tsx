// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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
  text = 'Please check the build',
  switched = false
): void {
  render(
    <ChatTurnEnvContext.Provider value={env}>
      <Turn
        turn={turn(from, text, switched)}
        index={0}
        isLatest={false}
        isWorking={false}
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
  it('shows the context as a chip and leaves it out of copied text', async () => {
    const writeClipboardText = vi.fn(async () => undefined)
    vi.stubGlobal('api', { ui: { writeClipboardText } })
    const envelope = formatScreenContextEnvelope({
      windowId: 'window-1',
      label: 'Billing workspace',
      view: 'terminal',
      worktreeId: null,
      hostId: 'local',
      tab: null,
      file: null
    })
    renderTurn(undefined, `${envelope}\nPlease check the build`, true)

    expect(screen.getByTestId('avatar-context-chip')).toHaveTextContent('Billing workspace')
    expect(screen.getByLabelText('Your message')).toHaveTextContent(/^Please check the build$/)
    fireEvent.keyDown(screen.getByRole('button', { name: 'Turn actions' }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy' }))
    expect(writeClipboardText).toHaveBeenCalledWith('Please check the build')
  })

  it('keeps a malformed envelope visible as ordinary message text', () => {
    renderTurn(undefined, '<screen-context>{bad}</screen-context>\nPlease check the build')

    expect(screen.queryByTestId('avatar-context-chip')).toBeNull()
    expect(screen.getByLabelText('Your message')).toHaveTextContent(
      '<screen-context>{bad}</screen-context> Please check the build'
    )
  })
})
