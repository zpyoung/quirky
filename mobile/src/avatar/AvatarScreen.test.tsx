import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AvatarSessionState,
  InboxItem,
  InboxItemKind
} from '../../../src/shared/avatar/avatar-types'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import { RootTabBar } from '../navigation/RootTabBar'
import { AvatarScreen } from './AvatarScreen'
import { recordAvatarCapability, selectAvatarHostId } from './avatar-host-store'
import type { AvatarView } from './use-avatar'

const mocks = vi.hoisted(() => {
  const shown: { avatar: AvatarView | null } = { avatar: null }
  return Object.assign(shown, {
    answerAvatarItem: vi.fn(),
    refresh: vi.fn(),
    replace: vi.fn()
  })
})

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View'
}))
vi.mock('lucide-react-native', () => ({
  ListChecks: 'ListChecks',
  MessageCircle: 'MessageCircle',
  Monitor: 'Monitor',
  X: 'X'
}))
vi.mock('expo-router', () => ({ useRouter: () => ({ replace: mocks.replace }) }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {} }
}))
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))
vi.mock('../platform/haptics', () => ({ triggerError: () => {}, triggerSelection: () => {} }))
vi.mock('../platform/keyboard-occlusion', () => ({
  useSoftKeyboard: () => ({ height: 0, visible: false })
}))
vi.mock('../transport/host-store', () => ({ loadHostCatalog: async () => [] }))
vi.mock('./use-avatar', () => ({
  useAvatar: () => mocks.avatar,
  answerAvatarItem: mocks.answerAvatarItem
}))
vi.mock('../fork-workstreams/use-workstreams', () => ({ useWorkstreams: () => [] }))
vi.mock('../session/MobileNativeChatOverlay', () => ({
  MobileNativeChatOverlay: 'MobileNativeChatOverlay'
}))
vi.mock('../session/use-mobile-native-chat-controller', () => ({
  useMobileNativeChatController: () => ({
    nativeChatAgent: 'claude',
    nativeChatCommandRefusalCauses: null,
    nativeChatSessionOptions: null,
    nativeChatSkillCatalogRef: { current: undefined },
    handleNativeChatSendWithOutcome: async () => 'accepted',
    readSeededLaunchDraft: () => null
  })
}))
vi.mock('../session/use-mobile-native-chat-send-error', () => ({
  useMobileNativeChatSendError: () => ({
    message: null,
    show: () => {},
    clear: () => {},
    keepWhile: () => {},
    bannerMountedRef: { current: false }
  })
}))
vi.mock('../session/use-mobile-native-chat-file-attachments', () => ({
  useMobileNativeChatFileAttachments: () => ({ files: [], removeFiles: () => {} })
}))
vi.mock('../session/use-mobile-native-chat-image-attachments', () => ({
  useMobileNativeChatImageAttachments: () => ({ sendNativeChat: async () => true })
}))
vi.mock('../session/use-mobile-native-chat-structured-composer', () => ({
  useMobileNativeChatStructuredComposer: () => null
}))
vi.mock('../session/use-mobile-send-completion-generation', () => ({
  useMobileSendCompletionGeneration: () => () => 0
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answering is mocked above, so the screen only passes this client through.
const client = { sendRequest: vi.fn() } as unknown as RpcClient

function session(overrides: Partial<AvatarSessionState> = {}): AvatarSessionState {
  return {
    status: 'running',
    downReason: null,
    sessionId: 'sess-avatar',
    providerSessionId: null,
    tabId: 'tab-avatar',
    homeWorkspaceKey: 'folder:/avatar',
    engine: 'claude',
    fallbackUntil: null,
    restarts: [],
    turnOriginsByTurnId: {},
    pendingWakes: {},
    updatedAt: 1,
    ...overrides
  }
}

function item(id: string, kind: InboxItemKind, text: string, extra: Partial<InboxItem> = {}) {
  const value: InboxItem = {
    id,
    kind,
    source: { kind: 'loop', id: `src-${id}` },
    originalText: text,
    floor: null,
    blocked: false,
    informational: false,
    holdKey: `loop:${id}:paused`,
    directNotice: null,
    hostId: 'local',
    remoteItemId: null,
    summary: null,
    deadlineAt: 0,
    state: 'batched',
    batchId: 'abat_1',
    settledBy: null,
    createdAt: 1,
    updatedAt: 1,
    ...extra
  }
  return value
}

function avatarWith(items: InboxItem[], overrides: Partial<AvatarSessionState> = {}): AvatarView {
  return {
    availability: 'ready',
    state: { session: session(overrides), needsYou: items.length, items },
    thread: { sessionId: 'sess-avatar', tabId: 'tab-avatar', worktreeId: 'folder:/avatar' },
    refresh: mocks.refresh
  }
}

let tree: ReactTestRenderer

const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

function screen(connState: ConnectionState = 'connected') {
  return createElement(AvatarScreen, {
    hostId: 'host-1',
    client,
    connState,
    hostCapabilities: [],
    onOpenRules: () => {},
    onOpenHref: () => {}
  })
}

function render(connState: ConnectionState = 'connected'): void {
  act(() => {
    tree = create(screen(connState))
  })
}

function texts(): string[] {
  return tree.root
    .findAll((node) => isHost(node, 'Text'))
    .flatMap((node) => {
      const children: unknown = node.props.children
      return typeof children === 'string' ? [children] : []
    })
}

function cards(): ReactTestInstance[] {
  return tree.root.findAll(
    (node) => isHost(node, 'View') && node.props.testID === 'avatar-needs-you-card'
  )
}

function press(label: string): Promise<void> {
  const button = tree.root.find(
    (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === label
  )
  return act(async () => {
    await button.props.onPress()
  })
}

beforeEach(() => {
  mocks.answerAvatarItem.mockReset()
  mocks.refresh.mockReset()
})

afterEach(() => {
  act(() => tree?.unmount())
})

describe('RootTabBar', () => {
  it('appears only once a paired host advertises avatar.v1, with Avatar first (SC-16)', async () => {
    await act(async () => {
      tree = create(createElement(RootTabBar, { active: 'hosts', pairedHostIds: ['host-1'] }))
    })
    expect(tree.toJSON()).toBeNull()

    act(() => recordAvatarCapability('host-1', true))
    const tabs = tree.root.findAll((node) => node.props.accessibilityRole === 'tab')
    expect(tabs.map((tab) => tab.props.accessibilityLabel)).toEqual(['Avatar', 'Hosts'])
    expect(selectAvatarHostId(['a', 'b', 'c'], new Set(['c', 'b']))).toBe('b')

    act(() => recordAvatarCapability('host-1', false))
    expect(tree.toJSON()).toBeNull()
  })
})

describe('AvatarScreen', () => {
  it('shows what needs you one card at a time, and remote decisions open on their host', () => {
    mocks.avatar = avatarWith([
      item('itm_1', 'loop-paused', 'Billing loop paused'),
      item('itm_held', 'ask', 'Still with the avatar', { state: 'held' }),
      item('itm_2', 'workstream-decision', 'Add decimal.js to web?', {
        hostId: 'runtime:build-box',
        source: { kind: 'workstream', id: 'dec_1', worktreeId: 'wt-acme' }
      }),
      item('itm_3', 'ask', 'Which region?', { state: 'direct' })
    ])
    render()

    expect(cards()).toHaveLength(1)
    expect(texts()).toContain('1 of 3')
    expect(texts()).toContain('Billing loop paused')
    expect(texts()).not.toContain('Still with the avatar')

    act(() =>
      tree.root.find((node) => node.props.accessibilityLabel === 'Next item').props.onPress()
    )
    expect(cards()).toHaveLength(1)
    expect(texts()).toContain('2 of 3')
    expect(texts()).toContain('Add decimal.js to web?')
    const openOnHost = tree.root.findAll(
      (node) =>
        isHost(node, 'Pressable') &&
        typeof node.props.accessibilityLabel === 'string' &&
        node.props.accessibilityLabel.startsWith('Open on ')
    )
    expect(openOnHost).toHaveLength(1)
    expect(tree.root.findAll((node) => node.props.accessibilityLabel === 'Your answer')).toEqual([])
  })

  it('clears an answered card, and one answered on the desktop once avatar.state drops it (SC-15)', async () => {
    const paused = item('itm_1', 'loop-paused', 'Billing loop paused')
    const capped = item('itm_2', 'loop-cap', 'Billing loop hit its cap', { updatedAt: 2 })
    mocks.avatar = avatarWith([paused, capped])
    mocks.answerAvatarItem.mockResolvedValue({ kind: 'answered', item: paused })
    render()

    await press('Resume')
    expect(mocks.answerAvatarItem).toHaveBeenCalledWith(client, {
      itemId: 'itm_1',
      optionId: 'resume'
    })
    expect(mocks.refresh).toHaveBeenCalled()
    expect(texts()).not.toContain('Billing loop paused')
    expect(texts()).toContain('Billing loop hit its cap')

    // the desktop answered the cap; the next poll no longer carries it
    mocks.avatar = avatarWith([paused])
    act(() => tree.update(screen()))
    expect(cards()).toEqual([])
  })

  it('shows the down banner and locks the composer while the host is unreachable', () => {
    mocks.avatar = avatarWith([])
    render('reconnecting')

    expect(tree.root.findAll((node) => node.props.accessibilityRole === 'alert')).toHaveLength(1)
    expect(texts().some((text) => text.startsWith("The avatar isn't running"))).toBe(true)
    const overlay = tree.root.find((node) => isHost(node, 'MobileNativeChatOverlay'))
    expect(overlay.props.inputLockReason).toBe('disconnected')

    act(() => tree.update(screen('connected')))
    expect(tree.root.findAll((node) => node.props.accessibilityRole === 'alert')).toEqual([])
    expect(
      tree.root.find((node) => isHost(node, 'MobileNativeChatOverlay')).props.inputLockReason
    ).toBeNull()

    mocks.avatar = avatarWith([], { status: 'down', downReason: 'crashed' })
    act(() => tree.update(screen('connected')))
    expect(tree.root.findAll((node) => node.props.accessibilityRole === 'alert')).toHaveLength(1)
  })
})
