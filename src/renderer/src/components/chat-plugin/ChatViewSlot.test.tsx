// @vitest-environment happy-dom

import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ChatMountedSlots from './chat-mounted-slots'
import type { ChatViewModule, ChatViewProps } from './chat-view-contract'
import type * as ChatViewRegistry from './chat-view-registry'
import type { ChatViewSlot as ChatViewSlotComponent } from './ChatViewSlot'

const mocks = vi.hoisted(() => ({
  settings: {} as { chatPluginEnabled?: boolean },
  reportFailure: vi.fn(async () => undefined),
  focusRequests: [] as (number | undefined)[],
  avatarFocusRequests: new Array<number | undefined>()
}))

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: unknown) => unknown) => selector({ settings: mocks.settings })
}))

vi.mock('@/lib/react-error-boundary-reporting', () => ({
  reportReactErrorBoundaryCrash: vi.fn()
}))

vi.mock('./ChatSlotStatusSurface', () => ({
  ChatSlotStatusSurface: (props: { state: string; avatarControls?: { header: ReactNode } }) => (
    <div data-testid="status" data-state={props.state}>
      {props.avatarControls?.header}
    </div>
  ),
  ChatRollbackNotice: () => null
}))

function viewModule(label: string): ChatViewModule {
  return {
    contract: 1,
    ChatView: (props: ChatViewProps) => {
      mocks.focusRequests.push(props.focusRequest)
      mocks.avatarFocusRequests.push(props.avatar?.focusRequest)
      return (
        <div data-testid="view" data-label={label}>
          <input data-testid="composer" />
        </div>
      )
    }
  }
}

vi.mock('../chat/chat-view-entry', () => ({
  chatViewModule: {
    contract: 1,
    ChatView: (props: ChatViewProps) => {
      mocks.focusRequests.push(props.focusRequest)
      mocks.avatarFocusRequests.push(props.avatar?.focusRequest)
      return (
        <div data-testid="view" data-label="bundled">
          <input data-testid="composer" />
        </div>
      )
    }
  }
}))

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)

const TARGET = { kind: 'local' } as const
const RELEASE = { releaseId: 'release-2', version: '1.1.0' }

const baseProps = {
  tabId: 'tab-1',
  sessionId: 'session-1',
  target: TARGET,
  agent: 'claude',
  isVisible: true,
  isFocusedGroup: true
} as const

type Loaded = {
  ChatViewSlot: typeof ChatViewSlotComponent
  registry: typeof ChatViewRegistry
  slots: typeof ChatMountedSlots
}

let container: HTMLDivElement
let root: Root
let consoleError: ReturnType<typeof vi.spyOn>

async function load(options: { withBridge: boolean }): Promise<Loaded> {
  vi.resetModules()
  if (options.withBridge) {
    Reflect.set(window, 'api', { chatRelease: { reportFailure: mocks.reportFailure } })
  } else {
    Reflect.deleteProperty(window, 'api')
  }
  return {
    ChatViewSlot: (await import('./ChatViewSlot')).ChatViewSlot,
    registry: await import('./chat-view-registry'),
    slots: await import('./chat-mounted-slots')
  }
}

function render(loaded: Loaded, surface: 'tab' | 'avatar' = 'tab'): void {
  act(() => {
    root.render(<loaded.ChatViewSlot {...baseProps} surface={surface} />)
  })
}

function slotRoot(): HTMLElement {
  const element = container.querySelector<HTMLElement>('[data-chat-view-surface]')
  if (!element) {
    throw new Error('slot not rendered')
  }
  return element
}

beforeEach(() => {
  mocks.settings = {}
  mocks.reportFailure.mockClear()
  mocks.focusRequests = []
  mocks.avatarFocusRequests = []
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  consoleError.mockRestore()
  Reflect.deleteProperty(window, 'api')
})

describe('ChatViewSlot', () => {
  it('renders the bundled view and names it on the slot root when there is no release bridge', async () => {
    render(await load({ withBridge: false }))

    expect(container.querySelector('[data-testid="view"]')?.getAttribute('data-label')).toBe(
      'bundled'
    )
    expect(slotRoot().dataset.chatViewRelease).toBe('bundled')
    expect(slotRoot().dataset.chatViewVersion).toBe('1.0.0')
    expect(slotRoot().dataset.chatViewSurface).toBe('tab')
  })

  it('shows the loading state until the bundled view is resolved', async () => {
    const loaded = await load({ withBridge: true })
    render(loaded)
    expect(container.querySelector('[data-testid="status"]')?.getAttribute('data-state')).toBe(
      'loading'
    )

    act(() => loaded.registry.resolveChatViewLoading())

    expect(container.querySelector('[data-testid="status"]')).toBeNull()
    expect(container.querySelector('[data-testid="view"]')).not.toBeNull()
  })

  it('restores the bundled view after an installed release was active', async () => {
    const loaded = await load({ withBridge: true })
    loaded.registry.setActiveChatView(viewModule('installed'), RELEASE)
    render(loaded)
    expect(container.querySelector('[data-testid="view"]')?.getAttribute('data-label')).toBe(
      'installed'
    )

    act(() => loaded.registry.setBundledChatView())

    expect(container.querySelector('[data-testid="view"]')?.getAttribute('data-label')).toBe(
      'bundled'
    )
    expect(slotRoot().dataset.chatViewRelease).toBe('bundled')
  })

  it('renders the disabled state, without the view, when Chat is turned off', async () => {
    mocks.settings = { chatPluginEnabled: false }
    render(await load({ withBridge: false }))

    expect(container.querySelector('[data-testid="status"]')?.getAttribute('data-state')).toBe(
      'disabled'
    )
    expect(container.querySelector('[data-testid="view"]')).toBeNull()
  })

  it('renders an installed release and reports its render error to the release service', async () => {
    const loaded = await load({ withBridge: true })
    const failing: ChatViewModule = {
      contract: 1,
      ChatView: () => {
        throw new Error('view exploded')
      }
    }
    loaded.registry.setActiveChatView(failing, RELEASE)
    render(loaded)

    expect(slotRoot().dataset.chatViewRelease).toBe('release-2')
    expect(slotRoot().dataset.chatViewVersion).toBe('1.1.0')
    expect(container.querySelector('[data-testid="status"]')?.getAttribute('data-state')).toBe(
      'error'
    )
    expect(mocks.reportFailure).toHaveBeenCalledTimes(1)
    expect(mocks.reportFailure).toHaveBeenCalledWith('release-2', 'render-error', 'view exploded')
  })

  it('shows the error state without a report when the bundled view fails', async () => {
    const loaded = await load({ withBridge: false })
    loaded.registry.setActiveChatView(
      {
        contract: 1,
        ChatView: () => {
          throw new Error('bundled exploded')
        }
      },
      'bundled'
    )
    render(loaded)

    expect(container.querySelector('[data-testid="status"]')?.getAttribute('data-state')).toBe(
      'error'
    )
    expect(mocks.reportFailure).not.toHaveBeenCalled()
  })

  it('gives the avatar its override and tabs never', async () => {
    const loaded = await load({ withBridge: false })
    loaded.registry.setAvatarChatViewOverride({ module: viewModule('override'), release: RELEASE })

    render(loaded, 'avatar')
    expect(container.querySelector('[data-testid="view"]')?.getAttribute('data-label')).toBe(
      'override'
    )

    render(loaded, 'tab')
    expect(container.querySelector('[data-testid="view"]')?.getAttribute('data-label')).toBe(
      'bundled'
    )
  })

  it('uses the host-owned bundled renderer for stopped Avatar history, not a signed live view', async () => {
    const loaded = await load({ withBridge: false })
    loaded.registry.setAvatarChatViewOverride({
      module: viewModule('old-live-view'),
      release: RELEASE
    })
    const avatar = {
      header: <div>Avatar</div>,
      takeMessagePrefix: () => null,
      focusRequest: 3,
      readOnly: true
    }
    act(() =>
      root.render(
        <loaded.ChatViewSlot {...baseProps} surface="avatar" avatar={avatar} focusRequest={2} />
      )
    )
    expect(container.querySelector('[data-testid="view"]')?.getAttribute('data-label')).toBe(
      'bundled'
    )
    expect(slotRoot().dataset.chatViewRelease).toBe('bundled')
    expect(mocks.focusRequests.at(-1)).toBe(0)
    expect(mocks.avatarFocusRequests.at(-1)).toBe(0)
    act(() =>
      root.render(
        <loaded.ChatViewSlot
          {...baseProps}
          surface="avatar"
          avatar={{ ...avatar, readOnly: false }}
          focusRequest={2}
        />
      )
    )
    expect(container.querySelector('[data-testid="view"]')?.getAttribute('data-label')).toBe(
      'old-live-view'
    )
    expect(mocks.focusRequests.at(-1)).toBe(2)
    expect(mocks.avatarFocusRequests.at(-1)).toBe(3)
  })

  it.each(['release swap', 're-enable'] as const)(
    'withholds retained Avatar focus requests from an unfocused remount on %s',
    async (remount) => {
      const loaded = await load({ withBridge: false })
      const avatar = { header: null, takeMessagePrefix: () => null, focusRequest: 3 }
      const paint = (focused: boolean): void => {
        act(() =>
          root.render(
            <>
              <input data-testid="other-tool" />
              <loaded.ChatViewSlot
                {...baseProps}
                surface="avatar"
                avatar={avatar}
                focusRequest={2}
                isFocusedGroup={focused}
              />
            </>
          )
        )
      }
      paint(true)
      expect(mocks.focusRequests.at(-1)).toBe(2)
      expect(mocks.avatarFocusRequests.at(-1)).toBe(3)
      paint(false)
      const otherTool = container.querySelector<HTMLInputElement>('[data-testid="other-tool"]')
      otherTool?.focus()
      expect(document.activeElement).toBe(otherTool)

      mocks.focusRequests = []
      mocks.avatarFocusRequests = []
      if (remount === 'release swap') {
        act(() => loaded.registry.setActiveChatView(viewModule('next'), RELEASE))
      } else {
        mocks.settings = { chatPluginEnabled: false }
        paint(false)
        expect(container.querySelector('[data-testid="view"]')).toBeNull()
        mocks.settings = { chatPluginEnabled: true }
        paint(false)
      }
      expect(container.querySelector('[data-testid="view"]')).not.toBeNull()
      expect(mocks.focusRequests.at(-1)).toBe(0)
      expect(mocks.avatarFocusRequests.at(-1)).toBe(0)
      expect(document.activeElement).toBe(otherTool)

      paint(true)
      expect(mocks.focusRequests.at(-1)).toBe(2)
      expect(mocks.avatarFocusRequests.at(-1)).toBe(3)
    }
  )

  it('registers the mounted slot and removes it on unmount', async () => {
    const loaded = await load({ withBridge: false })
    render(loaded)

    const [slot] = loaded.slots.listMountedChatSlots()
    expect(slot).toMatchObject({ surface: 'tab', sessionId: 'session-1', target: TARGET })
    expect(slot?.hasFocus()).toBe(false)
    container.querySelector<HTMLInputElement>('[data-testid="composer"]')?.focus()
    expect(slot?.hasFocus()).toBe(true)

    act(() => root.render(null))
    expect(loaded.slots.listMountedChatSlots()).toEqual([])
  })

  it('asks the new view to focus the composer only when the slot held focus at the swap', async () => {
    const loaded = await load({ withBridge: false })
    render(loaded)
    container.querySelector<HTMLInputElement>('[data-testid="composer"]')?.focus()

    mocks.focusRequests = []
    act(() => loaded.registry.setActiveChatView(viewModule('next'), RELEASE))
    expect(mocks.focusRequests.at(-1)).toBe(1)

    mocks.focusRequests = []
    act(() =>
      loaded.registry.setActiveChatView(viewModule('after'), {
        releaseId: 'release-3',
        version: '1.2.0'
      })
    )
    expect(mocks.focusRequests.at(-1)).toBe(0)
  })
})
