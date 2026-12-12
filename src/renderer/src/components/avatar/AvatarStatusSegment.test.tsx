// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { AvatarDesktopData } from './use-avatar-state'
import { avatarState, inboxItem } from './avatar.test-fixture'

type MockState = {
  data: AvatarDesktopData
  setRightSidebarTab: ReturnType<typeof vi.fn>
  setRightSidebarOpen: ReturnType<typeof vi.fn>
}

const mocks = vi.hoisted((): MockState => ({
  data: { available: false, state: null, rules: null, log: [], thread: null },
  setRightSidebarTab: vi.fn(),
  setRightSidebarOpen: vi.fn()
}))

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      setRightSidebarTab: mocks.setRightSidebarTab,
      setRightSidebarOpen: mocks.setRightSidebarOpen
    })
  }
}))

vi.mock('./use-avatar-state', () => ({ useAvatarState: () => mocks.data }))

import { AvatarStatusSegment } from './AvatarStatusSegment'
import { AvatarFloatingButton } from './AvatarFloatingButton'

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
  mocks.setRightSidebarTab.mockClear()
  mocks.setRightSidebarOpen.mockClear()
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

  it('does not count informational direct updates as reaching you directly while down', () => {
    mocks.data = {
      ...mocks.data,
      state: avatarState({
        session: { status: 'down', downReason: 'crashed' },
        items: [
          inboxItem({ id: 'a', kind: 'ask', state: 'direct' }),
          inboxItem({ id: 'b', kind: 'workstream-decision', state: 'delivered-direct' }),
          // source-only blocking item: counted here, answered at its source, not in the avatar
          inboxItem({ id: 'c', kind: 'permission', state: 'direct' }),
          inboxItem({ id: 'd', kind: 'finished', state: 'direct', informational: true }),
          inboxItem({ id: 'e', kind: 'pr-ready', state: 'direct', informational: true }),
          inboxItem({ id: 'f', kind: 'loop-cap', state: 'held' })
        ]
      })
    }
    render(<AvatarStatusSegment iconOnly={false} />)

    expect(segment()?.dataset.avatarTone).toBe('down')
    expect(segment()?.textContent).toBe('Avatar stopped3')
    expect(segment()?.getAttribute('aria-label')).toContain('3 reaching you directly')
  })

  it('counts blocking waiting items from the shared items, not a stale host count', () => {
    const items = [
      inboxItem({ id: 'a', kind: 'permission', state: 'direct' }),
      inboxItem({ id: 'b', kind: 'heimdall-approval', state: 'batched', batchId: 'b1' }),
      inboxItem({ id: 'c', kind: 'loop-cap', state: 'held' }),
      inboxItem({ id: 'd', kind: 'finished', state: 'direct', informational: true })
    ]
    mocks.data = {
      ...mocks.data,
      state: { ...avatarState({ items }), needsYou: 99 }
    }
    render(<AvatarStatusSegment iconOnly={false} />)

    expect(segment()?.dataset.avatarTone).toBe('needs-you')
    expect(segment()?.textContent).toBe('2 need you')
    expect(segment()?.getAttribute('aria-label')).toContain('2 need you')
  })

  it('opens the avatar tab on click', () => {
    render(<AvatarStatusSegment iconOnly={false} />)

    act(() => segment()?.click())

    expect(mocks.setRightSidebarTab).toHaveBeenCalledWith('avatar')
    expect(mocks.setRightSidebarOpen).toHaveBeenCalledWith(true)
  })

  it('is absent when this host runs no avatar', () => {
    mocks.data = { ...mocks.data, available: false, state: null }
    render(<AvatarStatusSegment iconOnly={false} />)

    expect(segment()).toBeNull()
  })

  it('has a floating mirror with the same tone and click', () => {
    mocks.data = {
      ...mocks.data,
      state: avatarState({ items: [inboxItem({ state: 'batched' })] })
    }
    render(<AvatarFloatingButton />)

    const button = container.querySelector<HTMLButtonElement>(
      '[data-testid="avatar-floating-button"]'
    )
    expect(button?.dataset.avatarTone).toBe('needs-you')
    act(() => button?.click())
    expect(mocks.setRightSidebarTab).toHaveBeenCalledWith('avatar')
  })
})
