// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { AvatarDesktopData } from './use-avatar-state'
import { avatarState, inboxItem } from './avatar.test-fixture'

type MockState = {
  data: AvatarDesktopData
  enabled: boolean
  requestFocus: ReturnType<typeof vi.fn>
  setPanelOpen: ReturnType<typeof vi.fn>
}

const mocks = vi.hoisted((): MockState => ({
  data: { available: false, state: null, rules: null, log: [], thread: null },
  enabled: true,
  requestFocus: vi.fn(),
  setPanelOpen: vi.fn()
}))

vi.mock('@/store', () => {
  const state = {
    setFloatingWorkspacePanelOpen: mocks.setPanelOpen,
    settings: null,
    updateSettings: vi.fn(),
    tabsByWorktree: {},
    unreadTerminalTabs: {},
    unreadAgentCompletionPanes: {}
  }
  return {
    useAppStore: Object.assign(<T,>(selector: (value: typeof state) => T) => selector(state), {
      getState: () => state
    })
  }
})
vi.mock('@/hooks/useShortcutLabel', () => ({
  useShortcutKeyDetails: () => ({ keys: [], doubleTap: false })
}))

vi.mock('./use-avatar-state', () => ({ useAvatarState: () => mocks.data }))
vi.mock('./avatar-workspace', () => ({
  useAvatarWorkspaceEnabled: () => mocks.enabled && mocks.data.available,
  requestAvatarWorkspaceFocus: mocks.requestFocus
}))

import { AvatarStatusSegment } from './AvatarStatusSegment'
import { FloatingTerminalToggleButton } from '../floating-terminal/FloatingTerminalToggleButton'

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)

let container: HTMLDivElement
let root: Root

function render(node: React.ReactNode): void {
  act(() => {
    root.render(<TooltipProvider>{node}</TooltipProvider>)
  })
}

function segment(): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>('[data-testid="avatar-status-segment"]')
}

beforeEach(() => {
  mocks.data = { available: true, state: avatarState(), rules: null, log: [], thread: null }
  mocks.enabled = true
  mocks.requestFocus.mockClear()
  mocks.setPanelOpen.mockClear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('AvatarStatusSegment', () => {
  it('shows an amber count of what needs you', () => {
    mocks.data = {
      ...mocks.data,
      state: avatarState({
        items: [
          inboxItem({ id: 'a', state: 'batched' }),
          inboxItem({ id: 'b', state: 'batched' }),
          inboxItem({ id: 'c', state: 'batched' })
        ]
      })
    }
    render(<AvatarStatusSegment iconOnly />)

    expect(segment()?.dataset.avatarTone).toBe('needs-you')
    const count = container.querySelector('[data-testid="avatar-status-count"]')
    expect(count?.textContent).toBe('3')
    expect(count?.className).toContain('text-agent-question-text')
  })

  it('turns red when the avatar is down, counting what reaches you directly', () => {
    mocks.data = {
      ...mocks.data,
      state: avatarState({
        session: { status: 'down', downReason: 'crashed' },
        items: [inboxItem({ id: 'a', state: 'direct' }), inboxItem({ id: 'b', state: 'direct' })]
      })
    }
    render(<AvatarStatusSegment iconOnly={false} />)

    expect(segment()?.dataset.avatarTone).toBe('down')
    expect(segment()?.textContent).toBe('Avatar stopped2')
    expect(segment()?.querySelector('svg')?.getAttribute('class')).toContain('text-agent-failed')
  })

  it('opens the avatar tab on click', () => {
    render(<AvatarStatusSegment iconOnly={false} />)

    act(() => segment()?.click())

    expect(mocks.requestFocus).toHaveBeenCalledTimes(1)
    expect(mocks.setPanelOpen).toHaveBeenCalledWith(true)
  })

  it('is absent when this host runs no avatar', () => {
    mocks.data = { ...mocks.data, available: false, state: null }
    render(<AvatarStatusSegment iconOnly={false} />)

    expect(segment()).toBeNull()
  })

  it('hides disabled Avatar without hiding tools through a sidebar route', () => {
    mocks.enabled = false
    render(<AvatarStatusSegment iconOnly={false} />)
    expect(segment()).toBeNull()
    expect(mocks.setPanelOpen).not.toHaveBeenCalled()
  })

  it('stays reachable while the initial conversation state is loading', () => {
    mocks.data = { ...mocks.data, state: null }
    render(<AvatarStatusSegment iconOnly={false} />)
    expect(segment()?.textContent).toBe('Avatar')
    act(() => segment()?.click())
    expect(mocks.requestFocus).toHaveBeenCalledTimes(1)
    expect(mocks.setPanelOpen).toHaveBeenCalledWith(true)
  })

  it('has a floating mirror with the same tone and click', () => {
    mocks.data = {
      ...mocks.data,
      state: avatarState({ items: [inboxItem({ state: 'batched' })] })
    }
    render(<FloatingTerminalToggleButton open={false} onToggle={vi.fn()} />)

    const button = container.querySelector<HTMLButtonElement>('[data-floating-terminal-toggle]')
    expect(button?.dataset.avatarTone).toBe('needs-you')
    act(() => button?.click())
    expect(mocks.requestFocus).toHaveBeenCalledTimes(1)
  })
})
