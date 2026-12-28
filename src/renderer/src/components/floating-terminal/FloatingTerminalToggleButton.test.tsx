import type * as ReactI18nextModule from 'react-i18next'
import type { AvatarStateResult } from '../../../../shared/rpc-contract/avatar-params'
import { avatarState, inboxItem } from '../avatar/avatar.test-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_TRIGGER_POSITION_STORAGE_KEY } from './floating-terminal-trigger-position'

type EffectCallback = () => void | (() => void)

type ReactElementLike = {
  type: unknown
  props: Record<string, unknown>
}

const hookRuntime = vi.hoisted(() => ({
  // SAFETY: these empty arrays are populated only by the matching mocked React hook.
  effects: [] as EffectCallback[],
  // SAFETY: only layout-effect callbacks are pushed into this array.
  layoutEffects: [] as EffectCallback[],
  index: 0,
  // SAFETY: hook slots intentionally hold heterogeneous values.
  values: [] as unknown[]
}))

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react') // eslint-disable-line @typescript-eslint/consistent-type-imports -- vi.importActual requires inline import()
  return {
    ...actual,
    useCallback: <T,>(callback: T) => callback,
    useEffect: (effect: EffectCallback) => {
      hookRuntime.effects.push(effect)
    },
    useLayoutEffect: (effect: EffectCallback) => {
      hookRuntime.layoutEffects.push(effect)
    },
    useRef: <T,>(initialValue: T) => {
      const index = hookRuntime.index
      hookRuntime.index += 1
      if (hookRuntime.values[index] === undefined) {
        hookRuntime.values[index] = { current: initialValue }
      }
      // SAFETY: this slot was initialized by this useRef invocation and retains its shape.
      return hookRuntime.values[index] as { current: T }
    },
    useState: <T,>(initialValue: T | (() => T)) => {
      const index = hookRuntime.index
      hookRuntime.index += 1
      if (hookRuntime.values[index] === undefined) {
        // SAFETY: React useState interprets a function initializer as a no-argument factory.
        hookRuntime.values[index] =
          typeof initialValue === 'function' ? (initialValue as () => T)() : initialValue
      }
      const setValue = (nextValue: T | ((current: T) => T)): void => {
        // SAFETY: the slot and updater share the type from this useState invocation.
        hookRuntime.values[index] =
          typeof nextValue === 'function'
            ? (nextValue as (current: T) => T)(hookRuntime.values[index] as T)
            : nextValue
      }
      // SAFETY: this hook initialized the slot with T and only accepts T updaters.
      return [hookRuntime.values[index] as T, setValue] as const
    }
  }
})

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18nextModule>()),
  useTranslation: () => ({})
}))

vi.mock('lucide-react', () => ({
  Bot: function Bot() {
    return null
  },
  PanelsTopLeft: function PanelsTopLeft() {
    return null
  }
}))

vi.mock('@/components/ui/button', () => ({
  Button: function Button() {
    return null
  }
}))

vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: function Tooltip(props: { children?: unknown }) {
    return props.children
  },
  TooltipContent: function TooltipContent(props: { children?: unknown }) {
    return props.children
  },
  TooltipTrigger: function TooltipTrigger(props: { children?: unknown }) {
    return props.children
  }
}))

vi.mock('@/hooks/useShortcutLabel', () => ({
  useShortcutKeyDetails: () => ({ keys: ['Cmd', '`'], doubleTap: false })
}))

vi.mock('./FloatingTerminalIconContextMenu', () => ({
  FloatingTerminalIconContextMenu: function FloatingTerminalIconContextMenu(props: {
    children?: unknown
  }) {
    return props.children
  }
}))

const storeState = vi.hoisted(
  (): {
    hasFloatingUnread: boolean
    avatarEnabled: boolean
    avatarState: AvatarStateResult | null
    openAvatar: ReturnType<typeof vi.fn>
  } => ({
    hasFloatingUnread: false,
    avatarEnabled: false,
    avatarState: null,
    openAvatar: vi.fn()
  })
)
vi.mock('../avatar/avatar-workspace', () => ({
  useAvatarWorkspaceEnabled: () => storeState.avatarEnabled
}))
vi.mock('../avatar/use-avatar-state', () => ({
  useAvatarState: () => ({ state: storeState.avatarState })
}))
vi.mock('../avatar/open-avatar-tab', () => ({ openAvatarTab: storeState.openAvatar }))

vi.mock('@/store', () => ({
  useAppStore: <T,>(selector: (state: typeof storeState) => T): T => selector(storeState)
}))

// The real selector is covered in store/selectors.test.ts; here it just reads
// the mocked flag so the dot's show/hide logic can be exercised in isolation.
vi.mock('@/store/selectors', () => ({
  selectFloatingWorkspaceHasUnread: (state: typeof storeState): boolean => state.hasFloatingUnread
}))

function visit(node: unknown, cb: (node: ReactElementLike) => void): void {
  if (node == null || typeof node === 'string' || typeof node === 'number') {
    return
  }
  if (Array.isArray(node)) {
    node.forEach((entry) => visit(entry, cb))
    return
  }
  // SAFETY: only JSX from this component is visited; props is checked before use.
  const element = node as ReactElementLike
  if (!element.props) {
    return
  }
  cb(element)
  visit(element.props.children, cb)
}

function findByProp(node: unknown, propName: string): ReactElementLike {
  let found: ReactElementLike | null = null
  visit(node, (entry) => {
    if (entry.props[propName]) {
      found = entry
    }
  })
  if (!found) {
    throw new Error(`${propName} not found`)
  }
  return found
}

function hasProp(node: unknown, propName: string): boolean {
  let found = false
  visit(node, (entry) => {
    if (entry.props[propName]) {
      found = true
    }
  })
  return found
}

function runEffects(): void {
  const layoutEffects = hookRuntime.layoutEffects.splice(0)
  for (const effect of layoutEffects) {
    effect()
  }
  const effects = hookRuntime.effects.splice(0)
  for (const effect of effects) {
    effect()
  }
}

async function renderToggle(open = false, onToggle = vi.fn()): Promise<unknown> {
  hookRuntime.index = 0
  const { FloatingTerminalToggleButton } = await import('./FloatingTerminalToggleButton')
  return FloatingTerminalToggleButton({ open, onToggle })
}

function getToggleStylePosition(element: unknown): { left: number; top: number } {
  const container = findByProp(element, 'currentLocation')
  // SAFETY: the launcher container sets left/top to numeric positions.
  const style = container.props.style as Record<string, number>
  return { left: style.left, top: style.top }
}

function getToggleButton(element: unknown): ReactElementLike {
  return findByProp(element, 'data-floating-terminal-toggle')
}

function getMockedLocalStorage(): {
  getItem: ReturnType<typeof vi.fn>
  setItem: ReturnType<typeof vi.fn>
} {
  // SAFETY: each test installs these exact vi.fn storage methods on window.
  return window.localStorage as unknown as {
    getItem: ReturnType<typeof vi.fn>
    setItem: ReturnType<typeof vi.fn>
  }
}

function setViewport(width: number, height: number): void {
  // SAFETY: every test installs a mutable window stub with numeric dimensions.
  const viewport = window as unknown as { innerHeight: number; innerWidth: number }
  viewport.innerWidth = width
  viewport.innerHeight = height
}

describe('FloatingTerminalToggleButton positioning', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    hookRuntime.effects = []
    hookRuntime.layoutEffects = []
    hookRuntime.index = 0
    hookRuntime.values = []
    storeState.avatarEnabled = false
    storeState.avatarState = null
    const localStorage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn()
    }
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      innerHeight: 800,
      innerWidth: 1200,
      localStorage,
      removeEventListener: vi.fn()
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('restores an anchored right-bottom placement after a skinny viewport clamp', async () => {
    getMockedLocalStorage().getItem.mockImplementation((key: string) =>
      key === FLOATING_TERMINAL_TRIGGER_POSITION_STORAGE_KEY
        ? '{"anchorX":"right","anchorY":"bottom","offsetX":48,"offsetY":80}'
        : null
    )
    setViewport(260, 220)

    let element = await renderToggle()
    expect(getToggleStylePosition(element)).toEqual({ left: 176, top: 104 })

    setViewport(1200, 800)
    runEffects()
    element = await renderToggle()

    expect(getToggleStylePosition(element)).toEqual({ left: 1116, top: 684 })
    expect(getMockedLocalStorage().setItem).not.toHaveBeenCalled()
  })

  it('previews drag movement without writing storage until pointer end', async () => {
    let element = await renderToggle()
    const button = getToggleButton(element)

    // SAFETY: the launcher Button supplies the pointer handler exercised by this event stub.
    ;(button.props.onPointerDown as (event: unknown) => void)({
      button: 0,
      clientX: 0,
      clientY: 0,
      currentTarget: { setPointerCapture: vi.fn() },
      pointerId: 1
    })
    // SAFETY: the launcher Button supplies the pointer handler exercised by this event stub.
    ;(button.props.onPointerMove as (event: unknown) => void)({
      clientX: -100,
      clientY: -100,
      pointerId: 1
    })

    element = await renderToggle()
    expect(getToggleStylePosition(element)).toEqual({ left: 1040, top: 592 })
    expect(getMockedLocalStorage().setItem).not.toHaveBeenCalled()

    const movedButton = getToggleButton(element)
    // SAFETY: the launcher Button supplies the pointer handler exercised by this event stub.
    ;(movedButton.props.onPointerUp as (event: unknown) => void)({ pointerId: 1 })

    expect(getMockedLocalStorage().setItem).toHaveBeenCalledWith(
      FLOATING_TERMINAL_TRIGGER_POSITION_STORAGE_KEY,
      '{"anchorX":"right","anchorY":"bottom","offsetX":124,"offsetY":172}'
    )
  })
})

describe('FloatingTerminalToggleButton attention dot', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    hookRuntime.effects = []
    hookRuntime.layoutEffects = []
    hookRuntime.index = 0
    hookRuntime.values = []
    storeState.hasFloatingUnread = false
    storeState.avatarEnabled = false
    storeState.avatarState = null
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      innerHeight: 800,
      innerWidth: 1200,
      localStorage: { getItem: vi.fn(() => null), setItem: vi.fn() },
      removeEventListener: vi.fn()
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders the attention dot when closed with pending floating activity', async () => {
    storeState.hasFloatingUnread = true
    const element = await renderToggle(false)
    expect(hasProp(element, 'data-floating-terminal-attention')).toBe(true)
  })

  it('hides the dot when the panel is open even with pending activity', async () => {
    storeState.hasFloatingUnread = true
    const element = await renderToggle(true)
    expect(hasProp(element, 'data-floating-terminal-attention')).toBe(false)
  })

  it('hides the dot when there is no pending activity', async () => {
    storeState.hasFloatingUnread = false
    const element = await renderToggle(false)
    expect(hasProp(element, 'data-floating-terminal-attention')).toBe(false)
  })
})

describe('FloatingTerminalToggleButton Avatar launcher', () => {
  beforeEach(() => {
    hookRuntime.effects = []
    hookRuntime.layoutEffects = []
    hookRuntime.index = 0
    hookRuntime.values = []
    storeState.openAvatar.mockClear()
    storeState.avatarEnabled = true
    storeState.avatarState = avatarState({ items: [inboxItem({ state: 'batched' })] })
    storeState.hasFloatingUnread = false
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      innerHeight: 800,
      innerWidth: 1200,
      localStorage: { getItem: vi.fn(() => null), setItem: vi.fn() },
      removeEventListener: vi.fn()
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows Avatar attention and opens chat rather than minimizing an already-open tool', async () => {
    const toggle = vi.fn()
    const element = await renderToggle(true, toggle)
    const button = getToggleButton(element)
    expect(button.props['data-avatar-tone']).toBe('needs-you')
    expect(button.props['aria-label']).toBe('1 need you. Click to open the avatar.')
    const badge = findByProp(element, 'data-testid')
    expect(badge.props.children).toBe(1)
    const click = button.props.onClick
    if (typeof click !== 'function') {
      throw new Error('Expected a launcher click handler')
    }
    click({})
    expect(storeState.openAvatar).toHaveBeenCalledTimes(1)
    expect(toggle).not.toHaveBeenCalled()
  })

  it('resumes tool toggle behavior while Avatar is disabled', async () => {
    storeState.avatarEnabled = false
    const toggle = vi.fn()
    const element = await renderToggle(false, toggle)
    const click = getToggleButton(element).props.onClick
    if (typeof click !== 'function') {
      throw new Error('Expected a launcher click handler')
    }
    click({})
    expect(toggle).toHaveBeenCalledTimes(1)
    expect(storeState.openAvatar).not.toHaveBeenCalled()
  })
})
