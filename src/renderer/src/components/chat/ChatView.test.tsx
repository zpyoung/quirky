// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  AGENT_SESSION_TURN_BEHAVIOR_RUNTIME_CAPABILITY,
  AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY
} from '../../../../shared/agent-session-runtime-capabilities'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import type * as StructuredClient from '@/runtime/structured-agent-session-client'
import {
  readChatReadingPosition,
  saveChatReadingPosition
} from '../native-chat/native-chat-reading-position-store'
import {
  approvalRow,
  fakeHost,
  journalRow,
  replyRow,
  userRow
} from '../native-chat/use-structured-agent-session-fake-host.test-support'
import {
  resetStructuredAgentSessionSendsForTests,
  sendStructuredAgentSessionMessage
} from '../native-chat/structured-agent-session-message-sender'
import type { StructuredPromptItem } from '../native-chat/use-structured-agent-session'
import { ChatView, type ChatViewController, type ChatViewProps } from './ChatView'

vi.mock('@/runtime/structured-agent-session-client', async (importOriginal) => {
  const actual = await importOriginal<typeof StructuredClient>()
  const fake = await import('../native-chat/use-structured-agent-session-fake-host.test-support')
  return { ...actual, ...fake.fakeStructuredSessionClient() }
})

const SURFACE = { subscribe: () => () => {}, getSnapshot: () => [] }

function controller(overrides: Record<string, unknown> = {}): ChatViewController {
  const value = {
    journalItems: [userRow('u1', 1, 'the question'), replyRow('a1', 2, 'the answer')],
    prompts: [],
    send: vi.fn(() => true),
    respond: vi.fn(async () => null),
    cancel: vi.fn(async () => null),
    turnId: null,
    rewind: { surface: undefined },
    subagentRoster: new Map(),
    messages: [],
    submissions: [],
    epoch: 'epoch-1',
    backgroundTasks: {},
    status: 'ready',
    hasOlder: false,
    loadingOlder: false,
    loadOlder: vi.fn(async () => 'applied'),
    olderHistoryGeneration: 0,
    isWorking: false,
    workingStartedAt: null,
    contextUsage: null,
    optionSurface: SURFACE,
    ...overrides
  }
  // SAFETY: ChatView reads only the fields above.
  return value as unknown as ChatViewController
}

function view(value: ChatViewController, props: Partial<ChatViewProps> = {}) {
  return (
    <TooltipProvider>
      <ChatView
        controller={value}
        sessionId={props.sessionId ?? 'session'}
        agent="codex"
        target={{ kind: 'local' }}
        {...props}
      />
    </TooltipProvider>
  )
}

function scroller(container: HTMLElement): HTMLElement {
  const element = container.querySelector<HTMLElement>('[data-native-chat-scroll]')
  if (!element) {
    throw new Error('no transcript')
  }
  return element
}

function sizeOf(element: HTMLElement, scrollHeight: number, clientHeight: number): void {
  Object.defineProperty(element, 'scrollHeight', { value: scrollHeight, configurable: true })
  Object.defineProperty(element, 'clientHeight', { value: clientHeight, configurable: true })
}

describe('ChatView', () => {
  beforeEach(() => {
    localStorage.clear()
    fakeHost.start({})
  })
  afterEach(() => {
    cleanup()
    resetStructuredAgentSessionSendsForTests()
  })

  it('draws the header, the turns and the composer it was given', () => {
    const { container } = render(
      view(controller(), { composer: <div>the composer</div>, headerTitle: 'My chat' })
    )

    expect(screen.getByRole('heading', { name: 'My chat' })).toBeInTheDocument()
    expect(container.querySelector('[data-chat-header-agent]')).toHaveTextContent('Codex')
    expect(screen.getByRole('status')).toHaveTextContent('Done')
    expect(screen.getByRole('log')).toHaveTextContent('the question')
    expect(screen.getByRole('log')).toHaveTextContent('the answer')
    expect(screen.getByText('the composer')).toBeInTheDocument()
    expect(container.querySelector('[data-chat-view]')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Load older messages' })).toBeNull()
  })

  it('draws the failed read, the empty state and a given header', () => {
    render(
      view(controller({ journalItems: [], status: 'error' }), {
        header: <div>given header</div>,
        emptyState: <p>nothing yet</p>
      })
    )

    expect(screen.getByRole('alert')).toHaveTextContent('Could not load this chat.')
    expect(screen.getByText('nothing yet')).toBeInTheDocument()
    expect(screen.getByText('given header')).toBeInTheDocument()
    expect(screen.queryByRole('heading')).toBeNull()
  })

  it('pages back and keeps the rows where the reader was looking', () => {
    const loadOlder = vi.fn(async () => 'applied')
    const { container, rerender } = render(view(controller({ hasOlder: true, loadOlder })))
    const element = scroller(container)
    sizeOf(element, 1000, 200)
    element.scrollTop = 100

    fireEvent.click(screen.getByRole('button', { name: 'Load older messages' }))
    expect(loadOlder).toHaveBeenCalledTimes(1)

    rerender(view(controller({ hasOlder: true, loadOlder, loadingOlder: true })))
    expect(screen.getByRole('button', { name: 'Loading older messages' })).toBeDisabled()

    sizeOf(element, 1600, 200)
    rerender(view(controller({ olderHistoryGeneration: 1 })))
    expect(element.scrollTop).toBe(700)
  })

  it('stays at the bottom as rows arrive, until the reader scrolls up', () => {
    const { container, rerender } = render(view(controller()))
    const element = scroller(container)
    sizeOf(element, 500, 200)

    rerender(view(controller({ journalItems: [userRow('u1', 1, 'more')] })))
    expect(element.scrollTop).toBe(500)

    element.scrollTop = 10
    fireEvent.scroll(element)
    sizeOf(element, 900, 200)
    rerender(view(controller({ journalItems: [userRow('u1', 1, 'even more')] })))
    expect(element.scrollTop).toBe(10)
  })

  it('keeps following after a layout-only scroll event leaves more content below', () => {
    const items = [userRow('u1', 1, 'the question'), replyRow('a1', 2, 'the answer')]
    const { container, rerender } = render(view(controller({ journalItems: items })))
    const element = scroller(container)
    sizeOf(element, 500, 200)
    rerender(view(controller({ journalItems: [...items] })))
    expect(element.scrollTop).toBe(500)

    sizeOf(element, 900, 100)
    fireEvent.scroll(element)
    sizeOf(element, 1000, 100)
    rerender(view(controller({ journalItems: [...items, replyRow('a2', 3, 'more news')] })))

    expect(element.scrollTop).toBe(1000)
  })

  it('brings this client’s send and its reply into view after following stopped', () => {
    const items = [userRow('u1', 1, 'the question'), replyRow('a1', 2, 'the answer')]
    const { container, rerender } = render(view(controller({ journalItems: items })))
    const element = scroller(container)
    sizeOf(element, 500, 200)
    rerender(view(controller({ journalItems: [...items] })))
    element.scrollTop = 100
    fireEvent.scroll(element)

    const news = [...items, replyRow('a2', 3, 'two pull requests are ready')]
    sizeOf(element, 900, 200)
    rerender(view(controller({ journalItems: news })))
    expect(element.scrollTop).toBe(100)

    act(() => {
      expect(
        sendStructuredAgentSessionMessage({
          sessionId: 'session',
          target: { kind: 'local' },
          text: 'merge them'
        })
      ).not.toBeNull()
    })
    expect(element.scrollTop).toBe(900)

    const sent = [...news, userRow('u2', 4, 'merge them')]
    sizeOf(element, 1100, 200)
    rerender(view(controller({ journalItems: sent })))
    expect(element.scrollTop).toBe(1100)

    sizeOf(element, 1400, 200)
    rerender(
      view(controller({ journalItems: [...sent, replyRow('a3', 5, 'the merge was refused')] }))
    )
    expect(element.scrollTop).toBe(1400)
  })

  it('does not resume following for history, host wakes, other clients or agent input', () => {
    const answer = replyRow('a1', 3, 'the answer')
    const { container, rerender } = render(view(controller({ journalItems: [answer] })))
    const element = scroller(container)
    sizeOf(element, 500, 200)
    rerender(view(controller({ journalItems: [answer] })))
    element.scrollTop = 100
    fireEvent.scroll(element)

    const history = [userRow('u1', 1, 'an older question'), answer]
    sizeOf(element, 900, 200)
    rerender(view(controller({ journalItems: history, olderHistoryGeneration: 1 })))
    expect(element.scrollTop).toBe(100)

    const agentInput = journalRow('agent-input', 4, {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'an agent update' }],
      from: { kind: 'agent', senders: [], orchestration: null }
    })
    const childInput = { ...userRow('child-input', 5, 'a worker task'), agentId: 'child' }
    const recovered = {
      ...userRow('recovered', 6, 'a recovered question'),
      recovered: true as const
    }
    const wake = userRow('wake', 7, '<inbox-batch>new work</inbox-batch>')
    sizeOf(element, 1200, 200)
    rerender(
      view(controller({ journalItems: [...history, agentInput, childInput, recovered, wake] }))
    )
    expect(element.scrollTop).toBe(100)

    act(() => {
      expect(
        sendStructuredAgentSessionMessage({
          sessionId: 'another-session',
          target: { kind: 'local' },
          text: 'a message in another chat'
        })
      ).not.toBeNull()
    })
    const otherClient = userRow('other-client', 8, 'a message from another device')
    sizeOf(element, 1400, 200)
    rerender(
      view(
        controller({
          journalItems: [...history, agentInput, childInput, recovered, wake, otherClient]
        })
      )
    )
    expect(element.scrollTop).toBe(100)
  })

  it('returns to the saved reading position and saves where the reader leaves', () => {
    saveChatReadingPosition('session', { atBottom: false, anchorItemId: 'u1', offsetPx: -40 })
    const { container, unmount } = render(view(controller()))
    const element = scroller(container)
    expect(element.scrollTop).toBe(40)

    sizeOf(element, 1000, 200)
    element.getBoundingClientRect = () => new DOMRect(0, 0, 100, 200)
    const anchor = element.querySelector<HTMLElement>('[data-chat-reply-item="a1"]')!
    element.querySelector<HTMLElement>('[data-chat-reply-item="u1"]')!.getBoundingClientRect = () =>
      new DOMRect(0, -30, 100, 20)
    anchor.getBoundingClientRect = () => new DOMRect(0, -5, 100, 50)
    fireEvent.scroll(element)
    unmount()

    expect(readChatReadingPosition('session')).toEqual({
      atBottom: false,
      anchorItemId: 'a1',
      offsetPx: -5
    })
  })

  it('has the newest changes compared, past a turn that only changed files git ignores', async () => {
    fakeHost.start({
      capabilities: [
        AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY,
        AGENT_SESSION_TURN_BEHAVIOR_RUNTIME_CAPABILITY
      ]
    })
    const review = { commandRan: false, otherWriters: [], reverted: [] }
    render(
      view(
        controller({
          journalItems: [
            userRow('u1', 1, 'go'),
            journalRow('c1', 2, {
              kind: 'turn-changes',
              turnId: 'listed',
              source: 'git-tree',
              fromTree: 'a'.repeat(40),
              toTree: 'b'.repeat(40),
              files: [{ path: 'src/retry.ts', status: 'modified' }],
              review
            }),
            journalRow('c2', 3, {
              kind: 'turn-changes',
              turnId: 'ignored',
              source: 'edit-tools',
              files: [{ path: 'build/out.js', status: 'modified' }],
              review: { ...review, unlisted: true }
            })
          ]
        })
      )
    )

    await waitFor(() => expect(fakeHost.calls('agentSession.turnBehavior')).not.toEqual([]))
    expect(
      fakeHost.calls('agentSession.turnBehavior').map(({ turnId, start }) => ({ turnId, start }))
    ).toEqual([{ turnId: 'listed', start: true }])
  })

  it('answers an approval in the turn and a question beside the composer', () => {
    const approval = approvalRow('ask-1', 3)
    const question: AgentJournalRenderItem = {
      ...approvalRow('ask-2', 4),
      body: {
        kind: 'question',
        question: 'Which one?',
        options: [{ id: 'left', label: 'Left' }],
        resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
      }
    }
    const respond = vi.fn(async () => null)
    const items = [userRow('u1', 1, 'go'), approval, question]
    const { container } = render(
      view(
        controller({
          journalItems: items,
          // SAFETY: both rows are prompts.
          prompts: [approval, question] as StructuredPromptItem[],
          respond
        })
      )
    )

    expect(screen.getByRole('status')).toHaveTextContent('Waiting on you')
    expect(container.querySelector('[data-chat-prompt-band]')).toHaveTextContent('Which one?')
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
    expect(respond).toHaveBeenCalledWith(approval, { kind: 'option', optionId: 'allow' })
  })
})
