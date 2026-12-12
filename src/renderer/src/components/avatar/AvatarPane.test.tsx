// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AvatarChatMount, ChatSessionProps } from '@/components/chat/session/ChatSession'
import type { AvatarDesktopData } from './use-avatar-state'
import { avatarRule, avatarState, inboxItem, logEntry } from './avatar.test-fixture'

const THREAD = {
  sessionId: 'avatar-session',
  tabId: 'avatar-tab',
  worktreeId: 'folder:avatar-home'
}

type ChatProps = Partial<Pick<ChatSessionProps, 'groupId'>> &
  Omit<ChatSessionProps, 'groupId' | 'avatar'> & { avatar: AvatarChatMount }

type MockState = {
  state: Record<string, unknown>
  data: AvatarDesktopData
  chats: ChatProps[]
  chatHasTurns: boolean
  setAvatarEnabled: ReturnType<typeof vi.fn>
  refreshAvatarState: ReturnType<typeof vi.fn>
  callRuntimeRpc: ReturnType<typeof vi.fn>
}

const mocks = vi.hoisted((): MockState => ({
  state: {},
  data: { available: false, state: null, rules: null, log: [], thread: null },
  chats: [],
  // the chat mock draws the transcript's empty state only when a test says it has no turns
  chatHasTurns: true,
  setAvatarEnabled: vi.fn(async () => undefined),
  refreshAvatarState: vi.fn(async () => undefined),
  callRuntimeRpc: vi.fn(async () => ({}))
}))

vi.mock('@/store', () => {
  const useAppStore = (selector: (state: Record<string, unknown>) => unknown) =>
    selector(mocks.state)
  useAppStore.getState = () => mocks.state
  return { useAppStore }
})

vi.mock('./use-avatar-state', () => ({
  useAvatarState: () => mocks.data,
  setAvatarEnabled: mocks.setAvatarEnabled,
  refreshAvatarState: mocks.refreshAvatarState
}))

vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: mocks.callRuntimeRpc }))

vi.mock('../needs-you/NeedsYouList', () => ({
  NeedsYouList: () => <div data-testid="needs-you-list" />
}))

vi.mock('@/components/chat/session/ChatSession', () => ({
  ChatSession: (props: ChatProps) => {
    mocks.chats.push(props)
    return (
      <div data-testid="chat-session">
        {props.avatar.header}
        {mocks.chatHasTurns ? null : props.avatar.emptyState}
        {props.avatar.aboveComposer}
      </div>
    )
  }
}))

import AvatarPane from './AvatarPane'

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)

let container: HTMLDivElement
let root: Root

function baseStore(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    settings: {
      avatar: { enabled: true, engine: { agent: 'claude', model: null }, fallback: null }
    },
    rateLimits: { claude: { session: { usedPercent: 42, resetsAt: Date.UTC(2026, 11, 5, 18) } } },
    activeView: 'terminal',
    activeWorktreeId: 'wt-billing',
    activeWorkspaceExecutionHostId: 'local',
    activeTabId: null,
    activeTabType: 'terminal',
    activeFileId: null,
    openFiles: [],
    getKnownWorktreeById: (id: string) =>
      id === 'wt-billing' ? { displayName: 'refactor-invoices', repoId: 'r1' } : undefined,
    repos: [
      { id: 'r1', displayName: 'billing-api' },
      { id: 'r2', displayName: 'web' }
    ],
    workstreamsById: { ws1: { archivedAt: null } },
    unifiedTabsByWorktree: {},
    groupsByWorktree: {},
    activeGroupIdByWorktree: {},
    runtimeEnvironments: [{ id: 'devbox', name: 'devbox' }],
    openWorkstreamDashboard: vi.fn(),
    setActiveView: vi.fn(),
    setRightSidebarTab: vi.fn(),
    setRightSidebarOpen: vi.fn(),
    openSettingsPage: vi.fn(),
    ...overrides
  }
}

function render(sidebarOpen = true): void {
  act(() => {
    root.render(<AvatarPane sidebarOpen={sidebarOpen} />)
  })
}

function pane(): HTMLElement {
  const element = container.querySelector<HTMLElement>('[data-testid="avatar-pane"]')
  if (!element) {
    throw new Error('pane not rendered')
  }
  return element
}

function lastChatProps(): ChatProps {
  const props = mocks.chats.at(-1)
  if (!props) {
    throw new Error('chat not mounted')
  }
  return props
}

beforeEach(() => {
  mocks.state = baseStore()
  mocks.data = { available: true, state: avatarState(), rules: null, log: [], thread: THREAD }
  mocks.chatHasTurns = true
  mocks.chats = []
  mocks.setAvatarEnabled.mockClear()
  mocks.refreshAvatarState.mockClear()
  mocks.callRuntimeRpc.mockClear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('AvatarPane', () => {
  it('default: mounts the chat for the sidebar with the header, usage and screen-context chip', () => {
    render()

    expect(pane().dataset.avatarPaneState).toBe('default')
    const props = lastChatProps()
    expect(props).toMatchObject({
      sessionId: 'avatar-session',
      tabId: 'avatar-tab',
      isFocusedGroup: false,
      isVisible: true
    })
    expect(props).not.toHaveProperty('groupId')
    const header = container.querySelector('[data-testid="avatar-pane-header"]')?.textContent
    expect(header).toContain('Claude')
    expect(header).toContain('42% used')
    expect(header).toContain('resets')
    expect(header).toContain('Rules (0)')
    expect(container.querySelector('[data-testid="avatar-context-chip"]')?.textContent).toContain(
      'refactor-invoices · billing-api'
    )
    expect(props.avatar.feed).toMatchObject({ state: mocks.data.state, rules: null, log: [] })
    // the chat's turn projection keys on the feed, so an unrelated re-render must keep it
    render()
    expect(lastChatProps().avatar.feed).toBe(props.avatar.feed)
  })

  it('the Rules link counts rules in force, not suggestions or removed rules', () => {
    mocks.data = {
      ...mocks.data,
      rules: {
        rules: [
          avatarRule(),
          avatarRule({ id: 'arule_suggested', state: 'proposed', createdBy: 'avatar' }),
          avatarRule({ id: 'arule_gone', state: 'removed' })
        ],
        workstreamRules: [
          {
            workstreamId: 'ws1',
            rules: [
              {
                id: 'rule_1',
                text: 'No new dependencies without asking',
                createdBy: 'user',
                fromDecisionId: null,
                createdAt: '2026-12-02T12:00:00.000Z',
                removedAt: null
              }
            ]
          }
        ]
      }
    }
    render()

    expect(container.querySelector('[data-testid="avatar-pane-header"]')?.textContent).toContain(
      'Rules (2)'
    )
  })

  it('stays hidden while the home workspace reveals the same tab, and focuses when the sidebar opens', () => {
    mocks.state = baseStore({
      activeWorktreeId: THREAD.worktreeId,
      groupsByWorktree: { [THREAD.worktreeId]: [{ id: 'g1', activeTabId: THREAD.tabId }] },
      activeGroupIdByWorktree: { [THREAD.worktreeId]: 'g1' }
    })
    render()
    expect(lastChatProps().isVisible).toBe(false)

    mocks.state = baseStore()
    render(false)
    const closed = lastChatProps().avatar
    render(true)
    const opened = lastChatProps().avatar
    expect(lastChatProps().isVisible).toBe(true)
    expect(opened.focusRequest).toBeGreaterThan(closed.focusRequest)
  })

  it('needs you: any batched item puts the pane in its needs-you state', () => {
    mocks.data = {
      ...mocks.data,
      state: avatarState({ items: [inboxItem({ state: 'batched', batchId: 'b1' })] })
    }
    render()

    expect(pane().dataset.avatarPaneState).toBe('needs-you')
    expect(container.querySelector('[data-testid="chat-session"]')).not.toBeNull()
  })

  it('counts blocking waiting items from the shared items, not informational or held ones', () => {
    mocks.chatHasTurns = false
    const items = [
      inboxItem({ id: 'itm_direct_ask', kind: 'ask', state: 'direct' }),
      inboxItem({
        id: 'itm_delivered_decision',
        kind: 'workstream-decision',
        state: 'delivered-direct'
      }),
      inboxItem({
        id: 'itm_batched_approval',
        kind: 'heimdall-approval',
        state: 'batched',
        batchId: 'b1'
      }),
      inboxItem({ id: 'itm_permission', kind: 'permission', state: 'direct' }),
      inboxItem({ id: 'itm_held', kind: 'loop-cap', state: 'held' }),
      inboxItem({
        id: 'itm_finished',
        kind: 'finished',
        state: 'direct',
        informational: true
      })
    ]
    // the pane derives the count from the shared items, so a stale host count is ignored
    mocks.data = { ...mocks.data, state: { ...avatarState({ items }), needsYou: 99 } }
    render()

    expect(container.querySelector('[data-testid="avatar-empty-status"]')?.textContent).toBe(
      'Right now: 2 projects, 1 workstream running, 4 waiting on you.'
    )
    // every newly visible item stays in the feed the chat reads its claims from
    const feed = lastChatProps().avatar.feed
    if (!feed || !feed.state) {
      throw new Error('avatar feed state not mounted')
    }
    expect(feed.state.items.map((item) => item.id)).toEqual(items.map((item) => item.id))

    mocks.data = {
      ...mocks.data,
      state: {
        ...avatarState({
          items: [
            inboxItem({ id: 'itm_held', kind: 'loop-cap', state: 'held' }),
            inboxItem({
              id: 'itm_finished',
              kind: 'finished',
              state: 'direct',
              informational: true
            })
          ]
        }),
        needsYou: 99
      }
    }
    render()
    expect(container.querySelector('[data-testid="avatar-empty-status"]')?.textContent).toBe(
      'Right now: 2 projects, 1 workstream running, nothing waiting on you.'
    )
  })

  it('refreshed: a context refresh in the log puts the pane in its refreshed state', () => {
    mocks.data = {
      ...mocks.data,
      log: [logEntry({ kind: 'refreshed', body: { reason: 'context-full' } })]
    }
    render()

    expect(pane().dataset.avatarPaneState).toBe('refreshed')
  })

  it('down: banner with Restart, the shared Needs you list, a disabled composer and no chat', async () => {
    mocks.data = {
      ...mocks.data,
      thread: null,
      state: avatarState({ session: { status: 'down', downReason: 'crashed' } })
    }
    render()

    expect(pane().dataset.avatarPaneState).toBe('down')
    expect(container.querySelector('[data-testid="chat-session"]')).toBeNull()
    expect(container.querySelector('[data-testid="avatar-pane-header"]')?.textContent).toContain(
      'stopped'
    )
    const banner = container.querySelector('[data-testid="avatar-down-banner"]')
    expect(banner?.textContent).toContain("The avatar isn't running")
    expect(banner?.querySelector('[data-testid="needs-you-list"]')).not.toBeNull()
    expect(container.querySelector('textarea')?.disabled).toBe(true)

    const restart = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Restart'
    )
    await act(async () => restart?.click())
    expect(mocks.setAvatarEnabled).toHaveBeenCalledWith(true)
  })

  it('down while switched off offers Turn on', () => {
    mocks.data = {
      ...mocks.data,
      thread: null,
      state: avatarState({ session: { status: 'down', downReason: 'disabled' } })
    }
    render()

    const buttons = [...container.querySelectorAll('button')].map((button) => button.textContent)
    expect(buttons).toContain('Turn on')
  })

  it('empty: a chat with no turns greets you with a status line', () => {
    mocks.chatHasTurns = false
    render()

    expect(container.querySelector('[data-testid="avatar-empty-state"]')?.textContent).toContain(
      "I'm your way into everything running in Quirky"
    )
    expect(container.querySelector('[data-testid="avatar-empty-status"]')?.textContent).toBe(
      'Right now: 2 projects, 1 workstream running, nothing waiting on you.'
    )
  })
})
