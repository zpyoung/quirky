// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../../../../shared/structured-agent-session-reducer'
import { avatarRule } from '../../avatar/avatar.test-fixture'

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  loadOlder: vi.fn(async () => undefined),
  rpc: vi.fn(async () => ({}))
}))
vi.mock('@/components/native-chat/use-structured-agent-session-read', () => ({
  useStructuredAgentSessionRead: mocks.read
}))
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: mocks.rpc }))

import { ReadOnlyAvatarSession } from './ReadOnlyAvatarSession'

const items: AgentJournalRenderItem[] = [
  {
    itemId: 'user',
    sequence: 1,
    revision: 1,
    observedAt: 1000,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'What needs me?' }] }
  },
  {
    itemId: 'reply',
    sequence: 2,
    revision: 1,
    observedAt: 1001,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [
        {
          type: 'text',
          text: 'Your last review is waiting.\n\n[Read **review**](https://example.com/review)'
        }
      ]
    }
  },
  {
    itemId: 'question',
    sequence: 3,
    revision: 1,
    observedAt: 1002,
    body: {
      kind: 'question',
      question: 'May I merge the review?',
      options: [{ id: 'yes', label: 'Merge now' }],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    }
  },
  {
    itemId: 'turn',
    sequence: 4,
    revision: 1,
    observedAt: 1003,
    body: {
      kind: 'turn',
      turnId: 'last-turn',
      userItemId: 'user',
      state: 'completed',
      outcome: 'success'
    }
  }
]

beforeEach(() => {
  mocks.rpc.mockClear()
  mocks.loadOlder.mockClear()
  mocks.read.mockReturnValue({
    state: {
      ...EMPTY_STRUCTURED_AGENT_SESSION,
      epoch: 'epoch',
      status: 'ready',
      items,
      hasOlder: true
    },
    loadingOlder: false,
    olderHistoryGeneration: 0,
    loadOlder: mocks.loadOlder
  })
})
afterEach(() => {
  cleanup()
  window.getSelection()?.removeAllRanges()
})

describe('stopped Avatar history', () => {
  it('renders the existing messages and decisions without a composer or live answer path, but permits paging history', () => {
    const { container } = render(
      <ReadOnlyAvatarSession
        tabId="avatar-tab"
        sessionId="avatar-session"
        target={{ kind: 'local' }}
        agent="claude"
        isVisible
        isFocusedGroup
        avatar={{
          header: <h2>Avatar</h2>,
          takeMessagePrefix: () => null,
          focusRequest: 0,
          readOnly: true,
          feed: {
            state: null,
            rules: {
              rules: [avatarRule({ state: 'proposed', text: 'Always ask before merging' })],
              workstreamRules: []
            },
            log: [],
            refresh: vi.fn()
          }
        }}
      />
    )
    expect(screen.getByText('What needs me?')).toBeVisible()
    expect(screen.getByText('Your last review is waiting.')).toBeVisible()
    expect(screen.getByText('May I merge the review?')).toBeVisible()
    expect(screen.getByText('Always ask before merging')).toBeVisible()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(container.querySelector('[inert]')).toBeNull()
    const confirm = screen.getByRole('button', { name: 'Make it a rule' })
    expect(confirm).toBeDisabled()
    fireEvent.click(confirm)
    fireEvent.keyDown(confirm, { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(screen.getByText('Always ask before merging')).toBeVisible()
    expect(mocks.rpc.mock.calls).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Load older messages' }))
    expect(mocks.loadOlder).toHaveBeenCalledTimes(1)
    expect(mocks.read).toHaveBeenCalledWith({
      sessionId: 'avatar-session',
      target: { kind: 'local' },
      isVisible: true,
      avatarThread: true
    })
  })

  it('leaves selection and Cmd+C events uncancelled while blocking all link activation', () => {
    render(
      <ReadOnlyAvatarSession
        tabId="avatar-tab"
        sessionId="avatar-session"
        target={{ kind: 'local' }}
        agent="claude"
        isVisible
        isFocusedGroup
        avatar={{ header: null, takeMessagePrefix: () => null, focusRequest: 0, readOnly: true }}
      />
    )
    const history = screen.getByRole('group', { name: 'Conversation history (read only)' })
    const reply = within(history).getByText('Your last review is waiting.')
    const range = document.createRange()
    range.selectNodeContents(reply)
    const selection = window.getSelection()
    if (!selection) {
      throw new Error('History text selection is unavailable')
    }
    selection.removeAllRanges()
    selection.addRange(range)
    expect(selection.rangeCount).toBe(1)
    expect(selection.getRangeAt(0).commonAncestorContainer).toBe(reply)
    expect(selection.toString()).toBe('Your last review is waiting.')

    for (const type of [
      'pointerdown',
      'pointermove',
      'pointerup',
      'mousedown',
      'mousemove',
      'mouseup',
      'dblclick'
    ]) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true })
      fireEvent(reply, event)
      expect(event.defaultPrevented).toBe(false)
    }
    expect(fireEvent.keyDown(reply, { key: 'c', code: 'KeyC', metaKey: true })).toBe(true)
    expect(fireEvent.copy(reply)).toBe(true)
    expect(selection.toString()).toBe('Your last review is waiting.')

    const link = within(history).getByRole('link', { name: 'Read review' })
    const label = within(link).getByText('review')
    expect(label).not.toBe(link)
    expect(link).toContainElement(label)
    for (const type of ['click', 'auxclick']) {
      const activate = vi.fn()
      link.addEventListener(type, activate)
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: type === 'auxclick' ? 1 : 0
      })
      fireEvent(label, event)
      expect(event.defaultPrevented).toBe(true)
      expect(activate).not.toHaveBeenCalled()
      link.removeEventListener(type, activate)
    }
    for (const key of ['Enter', ' ']) {
      expect(fireEvent.keyDown(link, { key })).toBe(false)
    }
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('keeps cached replies readable when the stopped journal cannot be reloaded', () => {
    mocks.read.mockReturnValue({
      state: { ...EMPTY_STRUCTURED_AGENT_SESSION, epoch: 'epoch', status: 'error', items },
      loadingOlder: false,
      olderHistoryGeneration: 0,
      loadOlder: mocks.loadOlder
    })
    render(
      <ReadOnlyAvatarSession
        tabId="avatar-tab"
        sessionId="avatar-session"
        target={{ kind: 'local' }}
        agent="claude"
        isVisible={false}
        isFocusedGroup={false}
        avatar={{
          header: <h2>Avatar</h2>,
          readOnly: true,
          takeMessagePrefix: () => null,
          focusRequest: 0
        }}
      />
    )
    expect(screen.getByText('Your last review is waiting.')).toBeVisible()
    expect(screen.queryByText('Could not load this chat.')).toBeNull()
    expect(mocks.read).toHaveBeenLastCalledWith({
      sessionId: 'avatar-session',
      target: { kind: 'local' },
      isVisible: false,
      avatarThread: true
    })
  })
})
