// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  journalRow,
  replyRow,
  userRow
} from '../../native-chat/use-structured-agent-session-fake-host.test-support'
import { projectChatTurns } from '../chat-turns'
import { ChatDeliveryNoticesContext } from './chat-delivery-error'
import { ChatTurnList } from './ChatTurnList'
import { ChatTurnEnvContext, type ChatTurnEnv } from './chat-turn-env'

const env: ChatTurnEnv = {
  sessionId: 'session',
  target: { kind: 'local' },
  roster: new Map(),
  rewind: undefined,
  answerableAskIds: new Set(),
  respond: async () => null,
  cancelAsk: () => {},
  markdown: { assets: undefined, onOpenLink: () => {} },
  onOpenPlan: undefined,
  onOpenVisual: undefined,
  onSendComments: undefined,
  hostServesV1ChatMethods: false
}

const toolRow = journalRow('c1', 2, {
  kind: 'tool-call',
  name: 'Read',
  input: { file_path: '/a.ts' },
  callId: 'call-1',
  state: 'completed'
})

function list(isWorking = false) {
  const turns = projectChatTurns(
    [
      userRow('u1', 1, 'first question'),
      toolRow,
      replyRow('a1', 3, 'first answer'),
      userRow('u2', 4, 'second question'),
      replyRow('a2', 5, 'second answer')
    ],
    { sessionAgent: 'claude' }
  )
  return (
    <TooltipProvider>
      <ChatTurnEnvContext.Provider value={env}>
        <ChatTurnList turns={turns} isWorking={isWorking} />
      </ChatTurnEnvContext.Provider>
    </TooltipProvider>
  )
}

const SENDING_NOTICES = new Map([['u1', { sending: true as const }]])

describe('ChatTurnList', () => {
  afterEach(cleanup)

  it('draws the turns oldest first in one log', () => {
    render(list())

    const log = screen.getByRole('log', { name: 'Chat' })
    const turns = log.querySelectorAll('[data-turn-key]')
    expect([...turns].map((turn) => turn.getAttribute('aria-label'))).toEqual(['Turn 1', 'Turn 2'])
    expect(turns[0]).toHaveTextContent('first question')
    expect(turns[0]).toHaveTextContent('first answer')
    expect(turns[1]).toHaveTextContent('second answer')
  })

  it('keeps No reply and says nothing more under a message still being sent', () => {
    const turns = projectChatTurns([userRow('u1', 1, 'on its way')], { sessionAgent: 'claude' })
    render(
      <ChatDeliveryNoticesContext.Provider value={SENDING_NOTICES}>
        <ChatTurnEnvContext.Provider value={env}>
          <ChatTurnList turns={turns} isWorking={false} />
        </ChatTurnEnvContext.Provider>
      </ChatDeliveryNoticesContext.Provider>
    )

    expect(screen.getByRole('log')).toHaveTextContent('No reply')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says No reply only where somebody asked', () => {
    const turns = projectChatTurns(
      [
        journalRow('s1', 1, { kind: 'status', text: 'Modules are off.' }),
        userRow('u1', 2, 'unanswered')
      ],
      { sessionAgent: 'claude' }
    )
    render(
      <ChatTurnEnvContext.Provider value={env}>
        <ChatTurnList turns={turns} isWorking={false} />
      </ChatTurnEnvContext.Provider>
    )

    const [before, asked] = screen.getByRole('log').querySelectorAll('[data-turn-key]')
    expect(before).toHaveTextContent('Modules are off.')
    expect(before).not.toHaveTextContent('No reply')
    expect(asked).toHaveTextContent('No reply')
  })

  it('folds an earlier turn’s work, opens it on the stub and closes it on a remount', () => {
    const { unmount } = render(list())
    const stub = () => screen.getByRole('button', { expanded: false })
    fireEvent.click(stub())
    expect(screen.getByRole('button', { expanded: true })).toBeInTheDocument()

    unmount()
    render(list())
    expect(stub()).toBeInTheDocument()
  })
})
