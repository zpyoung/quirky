// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AvatarChatMount, ChatSessionProps } from '@/components/chat/session/ChatSession'
import type * as AvatarStateModule from './use-avatar-state'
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

vi.mock('./use-avatar-state', async (importOriginal) => ({
  ...(await importOriginal<typeof AvatarStateModule>()),
  useAvatarState: () => mocks.data,
  setAvatarEnabled: mocks.setAvatarEnabled,
  refreshAvatarState: mocks.refreshAvatarState
}))

vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: mocks.callRuntimeRpc }))

vi.mock('../needs-you/NeedsYouList', () => ({
  NeedsYouList: () => <div data-testid="needs-you-list" />
}))

vi.mock('@/components/chat-plugin/ChatSlotStatusSurface', () => ({
  ChatSlotStatusSurface: ({
    state,
    avatarControls
  }: {
    state: string
    avatarControls?: { header: React.ReactNode }
  }) => (
    <div data-testid="chat-status" data-state={state}>
      {avatarControls?.header}
    </div>
  ),
  ChatRollbackNotice: () => null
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
    unifiedTabsByWorktree: {},
    groupsByWorktree: {},
    activeGroupIdByWorktree: {},
    runtimeEnvironments: [{ id: 'devbox', name: 'devbox' }],
    setActiveView: vi.fn(),
    setRightSidebarTab: vi.fn(),
    setRightSidebarOpen: vi.fn(),
    openSettingsPage: vi.fn(),
    ...overrides
  }
}

function render(visible = true, focused = true): void {
  act(() => {
    root.render(<AvatarPane visible={visible} focused={focused} />)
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
  it('default: mounts the pinned chat with the header, usage and screen-context chip', () => {
    render()

    expect(pane().dataset.avatarPaneState).toBe('default')
    const props = lastChatProps()
    expect(props).toMatchObject({
      sessionId: 'avatar-session',
      tabId: 'avatar-tab',
      isFocusedGroup: true,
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

  it('keeps the avatar header above the disabled state when Chat is turned off', () => {
    mocks.state = baseStore({
      settings: {
        chatPluginEnabled: false,
        avatar: { enabled: true, engine: { agent: 'claude', model: null }, fallback: null }
      }
    })
    render()

    expect(container.querySelector('[data-testid="chat-session"]')).toBeNull()
    const status = container.querySelector('[data-testid="chat-status"]')
    expect(status?.getAttribute('data-state')).toBe('disabled')
    expect(status?.querySelector('[data-testid="avatar-pane-header"]')).not.toBeNull()
  })

  it('the Rules link counts rules in force, not suggestions or removed rules', () => {
    mocks.data = {
      ...mocks.data,
      rules: {
        rules: [
          avatarRule(),
          avatarRule({ id: 'arule_2', state: 'active' }),
          avatarRule({ id: 'arule_suggested', state: 'proposed', createdBy: 'avatar' }),
          avatarRule({ id: 'arule_gone', state: 'removed' })
        ],
        workstreamRules: []
      }
    }
    render()

    expect(container.querySelector('[data-testid="avatar-pane-header"]')?.textContent).toContain(
      'Rules (2)'
    )
  })

  it('focuses only on reveal or focus transfer, never on polling or a visible sibling', () => {
    render(false, false)
    const hiddenRequest = lastChatProps().avatar.focusRequest
    render(true, false)
    expect(lastChatProps()).toMatchObject({ isVisible: true, isFocusedGroup: false })
    expect(lastChatProps().avatar.focusRequest).toBe(hiddenRequest)

    render(true, true)
    const revealedRequest = lastChatProps().avatar.focusRequest
    expect(revealedRequest).toBeGreaterThan(hiddenRequest)
    mocks.data = { ...mocks.data, state: avatarState() }
    render(true, true)
    expect(lastChatProps().avatar.focusRequest).toBe(revealedRequest)
    render(true, false)
    render(true, true)
    expect(lastChatProps().avatar.focusRequest).toBeGreaterThan(revealedRequest)
  })

  it('the workspace host owns visibility, even when the underlying workspace selects the backing tab', () => {
    mocks.state = baseStore({
      activeWorktreeId: THREAD.worktreeId,
      groupsByWorktree: { [THREAD.worktreeId]: [{ id: 'g1', activeTabId: THREAD.tabId }] },
      activeGroupIdByWorktree: { [THREAD.worktreeId]: 'g1' }
    })
    render()
    expect(lastChatProps().isVisible).toBe(true)
    render(false)
    expect(lastChatProps().isVisible).toBe(false)
  })

  it('keeps the stopped conversation mounted read-only with recovery and a disabled composer', () => {
    render()
    mocks.data = {
      ...mocks.data,
      state: avatarState({ session: { status: 'down', downReason: 'crashed' } })
    }
    render()
    expect(lastChatProps()).toMatchObject({
      sessionId: THREAD.sessionId,
      avatar: { readOnly: true }
    })
    expect(container.querySelector('[data-testid="avatar-down-banner"]')?.textContent).toContain(
      'Restart'
    )
    expect(container.querySelector('[data-testid="needs-you-list"]')).toBeNull()
    expect(container.querySelector('textarea')?.disabled).toBe(true)
    expect(container.querySelector('[data-testid="avatar-context-chip"]')).toBeNull()

    mocks.data = { ...mocks.data, state: avatarState() }
    render()
    expect(lastChatProps().avatar.readOnly).toBe(false)
    expect(container.querySelector('[data-testid="avatar-down-banner"]')).toBeNull()
  })

  it('pauses the same history when contact is lost and offers a read retry without claiming the runtime exited', () => {
    mocks.data = { ...mocks.data, readError: 'Connection dropped' }
    render()
    expect(lastChatProps().avatar.readOnly).toBe(true)
    expect(container.querySelector('[data-testid="avatar-pane-header"]')?.textContent).toContain(
      'connection unavailable'
    )
    expect(container.querySelector('[data-testid="avatar-down-banner"]')?.textContent).toContain(
      'Connection dropped'
    )
    const retry = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Retry'
    )
    if (!retry) {
      throw new Error('Missing connection recovery action')
    }
    act(() => retry.click())
    expect(mocks.refreshAvatarState).toHaveBeenCalledTimes(1)
    expect(mocks.setAvatarEnabled).not.toHaveBeenCalled()
  })

  it('names remote context without moving the local conversation destination', () => {
    mocks.state = baseStore({ activeWorkspaceExecutionHostId: 'runtime:devbox' })
    render()
    expect(container.querySelector('[data-testid="avatar-context-chip"]')?.textContent).toContain(
      'devbox / refactor-invoices'
    )
    expect(lastChatProps().target).toEqual({ kind: 'local' })
    expect(lastChatProps().sessionId).toBe(THREAD.sessionId)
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

  it('refreshed: a context refresh in the log puts the pane in its refreshed state', () => {
    mocks.data = {
      ...mocks.data,
      log: [logEntry({ kind: 'refreshed', body: { reason: 'context-full' } })]
    }
    render()

    expect(pane().dataset.avatarPaneState).toBe('refreshed')
  })

  it('down: banner with Restart, the shared Needs you list, a disabled composer and no chat', () => {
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
    act(() => restart?.click())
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
      'Right now: 2 projects, nothing waiting on you.'
    )
  })
})
