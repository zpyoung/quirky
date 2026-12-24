// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session-journal-types'
import { projectChatTurns } from '../chat/chat-turns'
import { ChatTurnList } from '../chat/turn/ChatTurnList'
import { ChatTurnEnvContext, type ChatTurnEnv } from '../chat/turn/chat-turn-env'
import { useNativeChatContextClearFloor } from '../native-chat/use-native-chat-context-clear-floor'
import { interleaveAvatarFeed } from './blocks/avatar-block-feed'
import { AvatarChatContext } from './blocks/avatar-chat-context'

const feed = { state: null, rules: null, log: [], refresh: () => {} }
const env: ChatTurnEnv = {
  sessionId: 'avatar-session',
  target: { kind: 'local' },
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

function row(sequence: number, body: AgentJournalItemBody): AgentJournalRenderItem {
  return { itemId: `row-${sequence}`, sequence, revision: 1, observedAt: 1000 + sequence, body }
}

function message(
  sequence: number,
  role: 'user' | 'assistant',
  text: string
): AgentJournalRenderItem {
  return row(sequence, { kind: 'message', role, blocks: [{ type: 'text', text }] })
}

const earlier = [
  message(1, 'user', 'Keep watching today'),
  message(2, 'assistant', 'I will watch the open jobs.'),
  row(3, {
    kind: 'turn',
    turnId: 'earlier',
    userItemId: 'row-1',
    state: 'completed',
    outcome: 'success'
  })
]
const answered = [
  ...earlier,
  message(4, 'user', 'Has Pi-Bolt started, and what is waiting?'),
  message(
    5,
    'assistant',
    'I started Pi-Bolt now. I cannot answer Runewright because its terminal has no message route.'
  ),
  row(6, {
    kind: 'turn',
    turnId: 'answer',
    userItemId: 'row-4',
    state: 'completed',
    outcome: 'success'
  })
]
const refreshed = [
  ...answered,
  row(7, {
    kind: 'status',
    text: 'Context cleared',
    contextClear: { operationId: 'refresh', afterFence: 1, clearedAt: 1007 }
  }),
  message(
    8,
    'user',
    "You are the user's avatar: their one way into everything running in Quirky.\nYour earlier context was cleared.\nStanding instructions: never merge without approval."
  ),
  message(9, 'assistant', 'Pi-Bolt is working. Runewright is waiting.'),
  row(10, {
    kind: 'turn',
    turnId: 'seed',
    userItemId: 'row-8',
    state: 'completed',
    outcome: 'success'
  })
]

function AvatarThread({ items }: { items: AgentJournalRenderItem[] }): React.JSX.Element {
  const floor = useNativeChatContextClearFloor('epoch', items, true)
  const turns = interleaveAvatarFeed(
    projectChatTurns(floor.rows, { sessionAgent: 'claude' }),
    feed,
    items
  )
  return (
    <AvatarChatContext.Provider value={feed}>
      <ChatTurnEnvContext.Provider value={env}>
        <div data-testid="thread" data-clearing={floor.clearing}>
          <ChatTurnList turns={turns} isWorking={false} />
        </div>
      </ChatTurnEnvContext.Provider>
    </AvatarChatContext.Provider>
  )
}

afterEach(cleanup)

function expectConversation(): void {
  expect(screen.getByText('Keep watching today')).toBeVisible()
  expect(screen.getByText('I will watch the open jobs.')).toBeVisible()
  expect(screen.getByText('Has Pi-Bolt started, and what is waiting?')).toBeVisible()
  expect(
    screen.getByText(
      'I started Pi-Bolt now. I cannot answer Runewright because its terminal has no message route.'
    )
  ).toBeVisible()
  expect(screen.getByText(/Avatar refreshed/)).toBeVisible()
  expect(screen.getAllByLabelText('Your message')).toHaveLength(2)
  expect(screen.queryByText(/You are the user's avatar:/)).toBeNull()
  const reply = screen.getByText('Pi-Bolt is working. Runewright is waiting.')
  expect(reply).toBeVisible()
  expect(
    screen.getByText(/Avatar refreshed/).compareDocumentPosition(reply) &
      Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy()
  expect(screen.queryByText(/No reply/)).toBeNull()
  expect(screen.getByTestId('thread')).toHaveAttribute('data-clearing', 'false')
}

describe('avatar refresh transcript', () => {
  it('keeps earlier turns and the full answer visible through a live clear and seed', () => {
    const view = render(<AvatarThread items={answered} />)
    view.rerender(<AvatarThread items={refreshed} />)
    expectConversation()
  })

  it('restores the same conversation when the journal is first opened after a refresh', () => {
    render(<AvatarThread items={refreshed} />)
    expectConversation()
  })

  it('shows a refresh reply that asks the user to paste a question into the original terminal', () => {
    const request =
      "I still haven't asked the Claude your week-goal question. If you haven't already, paste this into its terminal in wrk2-19-week-goal-service: \"When a new week starts, what happens to last week's goal, and did you leave anything unfinished? Two lines.\""
    render(
      <AvatarThread
        items={refreshed.map((item) =>
          item.itemId === 'row-9' ? message(9, 'assistant', request) : item
        )}
      />
    )
    const reply = screen.getByText(request)
    expect(reply).toBeVisible()
    expect(
      screen.getByText(/Avatar refreshed/).compareDocumentPosition(reply) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(screen.getAllByLabelText('Your message')).toHaveLength(2)
    expect(screen.queryByText(/You are the user's avatar:|No reply/)).toBeNull()
  })

  it('keeps the initial greeting without attributing the host seed to the user', () => {
    render(
      <AvatarThread
        items={[
          message(
            1,
            'user',
            "You are the user's avatar: their one way into everything running in Quirky."
          ),
          message(2, 'assistant', 'Ready to watch your jobs.'),
          row(3, {
            kind: 'turn',
            turnId: 'initial',
            userItemId: 'row-1',
            state: 'completed',
            outcome: 'success'
          })
        ]}
      />
    )
    expect(screen.getByText('Ready to watch your jobs.')).toBeVisible()
    expect(screen.queryByLabelText('Your message')).toBeNull()
    expect(screen.queryByText(/You are the user's avatar:/)).toBeNull()
  })

  it('keeps a seed-turn approval card instead of hiding a decision that still needs the user', () => {
    const approval = row(11, {
      kind: 'question',
      question: 'May I merge Runewright?',
      options: [{ id: 'yes', label: 'Merge' }],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    })
    const turns = interleaveAvatarFeed(
      projectChatTurns([...refreshed, approval], { sessionAgent: 'claude' }),
      feed,
      [...refreshed, approval]
    )
    expect(turns.flatMap((turn) => turn.blocks).filter((block) => block.type === 'ask')).toEqual([
      { type: 'ask', item: approval }
    ])
    expect(turns.map((turn) => turn.user?.itemId)).toEqual(['row-1', 'row-4', undefined])
  })

  it('does not invent an unanswered turn when a page holds only refresh maintenance', () => {
    render(
      <AvatarThread
        items={refreshed.slice(answered.length).filter((item) => item.itemId !== 'row-9')}
      />
    )
    expect(screen.queryByRole('region')).toBeNull()
    expect(screen.queryByText(/No reply|You are the user's avatar:/)).toBeNull()
  })
})
