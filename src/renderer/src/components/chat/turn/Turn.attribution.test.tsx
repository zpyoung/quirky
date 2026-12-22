// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session-journal-types'
import type { AgentMessageSource } from '../../../../../shared/agent-session-message-source'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { ChatTurn } from '../chat-turns'
import { ChatTurnEnvContext, type ChatTurnEnv } from './chat-turn-env'
import { Turn } from './Turn'

afterEach(cleanup)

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

function messageBody(from: AgentMessageSource | undefined): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Please check the build' }],
    ...(from ? { from } : {})
  }
}

function turn(from: AgentMessageSource | undefined): ChatTurn {
  return {
    key: 'turn-1',
    at: 0,
    startedAt: 0,
    user: { itemId: 'item-1', revision: 1, sequence: 1, observedAt: 0, body: messageBody(from) },
    blocks: [],
    end: null,
    agent: 'claude',
    beforeSwitch: false,
    switched: false,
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

function renderTurn(from: AgentMessageSource | undefined): void {
  render(
    <ChatTurnEnvContext.Provider value={env}>
      <Turn
        turn={turn(from)}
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

describe('a turn the agent started', () => {
  it('says the agent continued on its own', () => {
    render(
      <ChatTurnEnvContext.Provider value={env}>
        <Turn
          turn={{ ...turn(undefined), user: null, startedByAgent: true }}
          index={1}
          isLatest
          isWorking={false}
          expanded={false}
          onToggle={() => {}}
        />
      </ChatTurnEnvContext.Provider>
    )

    expect(screen.getByText('Claude continued on its own')).toBeInTheDocument()
  })
})
