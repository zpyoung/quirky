// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as QueueMoveClient from '@/runtime/structured-agent-session-queue-move-client'
import type { QueuedMessageCard } from '@/components/native-chat/structured-agent-session-queued-cards'
import { formatAgentMentionTurn } from '../../../../../shared/agent-mention-turn-text'
import { formatScreenContextEnvelope } from '../../../../../shared/avatar/avatar-envelopes'
import { QueuedList } from './QueuedList'
import type { ComposerQueue, ComposerQueueMove } from './composer-types'

const mocks = vi.hoisted(() => ({
  capability: vi.fn(),
  move: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('@/runtime/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: mocks.capability
}))
vi.mock('@/runtime/structured-agent-session-queue-move-client', async (importOriginal) => ({
  ...(await importOriginal<typeof QueueMoveClient>()),
  moveStructuredAgentSessionQueuedMessage: mocks.move
}))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))

const REORDER = /Reorder queued message/

const card = (messageId: string, text: string): QueuedMessageCard => ({
  messageId,
  position: 1,
  text,
  state: 'waiting',
  hold: 'turn'
})

function queueOf(overrides: Partial<ComposerQueue> = {}): ComposerQueue {
  return {
    cards: [card('a', 'first'), card('b', 'second')],
    queueCapable: true,
    clearCapable: true,
    pause: null,
    resume: vi.fn(),
    clear: vi.fn(),
    queuePending: null,
    pending: () => null,
    steer: vi.fn(),
    remove: vi.fn(),
    editCapable: true,
    editor: undefined,
    edit: vi.fn(),
    steerFirst: () => false,
    ...overrides
  }
}

const move: ComposerQueueMove = { target: { kind: 'local' }, sessionId: 'session-1', fence: 3 }

function rowTexts(): string[] {
  return within(screen.getByRole('list', { name: 'Queued messages' }))
    .getAllByRole('listitem')
    .map((row) => row.querySelector('p')?.textContent ?? '')
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.capability.mockReturnValue('supported')
  mocks.move.mockResolvedValue({ ok: true })
})

afterEach(cleanup)

describe('QueuedList reorder', () => {
  it('offers no drag handle when the host does not serve queuedMessageMove', () => {
    mocks.capability.mockReturnValue('unsupported')
    render(<QueuedList queue={queueOf()} working move={move} />)
    expect(screen.queryAllByLabelText(REORDER)).toHaveLength(0)
    expect(
      screen.getAllByRole('listitem').some((row) => row.getAttribute('draggable') === 'true')
    ).toBe(false)
  })

  it('offers no drag handle until the host has answered', () => {
    mocks.capability.mockReturnValue('unknown')
    render(<QueuedList queue={queueOf()} working move={move} />)
    expect(screen.queryAllByLabelText(REORDER)).toHaveLength(0)
  })

  it('offers no drag handle without a session to move in', () => {
    render(<QueuedList queue={queueOf()} working />)
    expect(screen.queryAllByLabelText(REORDER)).toHaveLength(0)
  })

  it('offers a handle on every row when the host serves it, and moves with the arrow keys', async () => {
    render(<QueuedList queue={queueOf()} working move={move} />)
    const handles = screen.getAllByLabelText(REORDER)
    expect(handles).toHaveLength(2)
    fireEvent.keyDown(handles[0]!, { key: 'ArrowDown' })
    await act(async () => {})
    expect(mocks.move).toHaveBeenCalledWith({ ...move, messageId: 'a', toIndex: 1 })
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('says why and leaves the order alone when the host refuses a move', async () => {
    mocks.move.mockResolvedValue({ ok: false, reason: 'sending' })
    render(<QueuedList queue={queueOf()} working move={move} />)
    fireEvent.keyDown(screen.getAllByLabelText(REORDER)[1]!, { key: 'ArrowUp' })
    await act(async () => {})
    expect(mocks.toastError).toHaveBeenCalledWith('That message is already being sent.')
    expect(rowTexts()).toEqual(['first', 'second'])
  })

  it('does not move the first row up or the last row down', async () => {
    render(<QueuedList queue={queueOf()} working move={move} />)
    const handles = screen.getAllByLabelText(REORDER)
    fireEvent.keyDown(handles[0]!, { key: 'ArrowUp' })
    fireEvent.keyDown(handles[1]!, { key: 'ArrowDown' })
    await act(async () => {})
    expect(mocks.move).not.toHaveBeenCalled()
  })
})

describe('QueuedList actions', () => {
  it('steers, edits and deletes through the session controller', () => {
    const queue = queueOf({ cards: [card('a', 'first')] })
    render(<QueuedList queue={queue} working />)
    fireEvent.click(screen.getByRole('button', { name: 'Steer now' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit queued message' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete queued message' }))
    expect(queue.steer).toHaveBeenCalledWith('a')
    expect(queue.edit).toHaveBeenCalledWith('a')
    expect(queue.remove).toHaveBeenCalledWith('a')
  })

  it("offers no Edit on a decision's accepted answer", () => {
    const answer: QueuedMessageCard = { ...card('v', 'Ship it'), answersView: true }
    render(<QueuedList queue={queueOf({ cards: [answer] })} working />)
    expect(screen.queryByRole('button', { name: 'Edit queued message' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Delete queued message' })).toBeTruthy()
  })

  it('renders nothing for an empty queue', () => {
    const { container } = render(<QueuedList queue={queueOf({ cards: [] })} working />)
    expect(container.textContent).toBe('')
  })
})

describe('QueuedList avatar context', () => {
  it('shows the person’s words in the row and tooltip without changing the queued message', () => {
    const envelope = formatScreenContextEnvelope({
      windowId: 'window-1',
      label: 'Folder workspace',
      view: 'terminal',
      worktreeId: 'folder-1',
      hostId: 'remote-host',
      tab: null,
      file: null
    })
    const text = "Wait, don't start a second one"
    const queued = card('avatar', `${envelope}\n${text}`)
    render(<QueuedList queue={queueOf({ cards: [queued] })} working />)

    const preview = screen.getByText(text)
    expect(preview.title).toBe(text)
    expect(screen.getByRole('listitem').textContent).not.toContain('screen-context')
    expect(queued.text).toBe(`${envelope}\n${text}`)
  })

  it('keeps text that resembles a malformed context envelope visible', () => {
    const text = '<screen-context>not context</screen-context> keep these words'
    render(<QueuedList queue={queueOf({ cards: [card('literal', text)] })} working />)

    expect(screen.getByText(text).title).toBe(text)
  })
})

describe('QueuedList ping card', () => {
  const wrapped = formatAgentMentionTurn({
    sender: { handle: 'alpha', agent: 'claude', name: null, kind: 'structured' },
    origin: 'agent',
    pingId: 'ping_abcdefgh',
    replyTo: null,
    text: 'check the failing test'
  })
  const pingCard: QueuedMessageCard = {
    ...card('p', wrapped),
    from: {
      kind: 'agent',
      senders: [],
      orchestration: {
        message: 'ping',
        pingId: 'ping_abcdefgh',
        replyTo: null,
        hop: 1,
        origin: 'agent',
        handle: 'alpha'
      }
    }
  }

  it('names the sender and shows only their words', () => {
    render(<QueuedList queue={queueOf({ cards: [pingCard] })} working />)
    const row = screen.getByRole('listitem')
    expect(row.textContent).toContain('Ping from @@alpha')
    expect(row.textContent).toContain('check the failing test')
    expect(row.textContent).not.toContain('Quirky ping from')
    expect(row.textContent).not.toContain('Reply with')
  })

  // its wrapper must go with it, so the card can be removed but never edited
  it('offers Delete but no Edit', () => {
    render(<QueuedList queue={queueOf({ cards: [pingCard] })} working />)
    expect(screen.queryByRole('button', { name: 'Edit queued message' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Delete queued message' })).toBeTruthy()
  })
})
