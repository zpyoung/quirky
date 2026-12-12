import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AvatarSessionState,
  InboxItem,
  InboxItemKind
} from '../../../src/shared/avatar/avatar-types'
import { needsYouItemView } from '../../../src/shared/needs-you/needs-you-types'
import { avatarFloorPaneKey } from '../../../src/shared/avatar/avatar-floor-pane-key'
import { ASK_REGISTRY_RUNTIME_CAPABILITY } from '../../../src/shared/fork-ask-question-tool/ask-question-capability'
import {
  applyAskStreamFrame,
  EMPTY_ASK_REGISTRY_STATE,
  type AskRegistryState
} from '../ask/ask-registry-state'
import type { AskStreamEvent } from '../ask/ask-stream-frame-schema'
import {
  recordNeedsYouCapability,
  selectNeedsYouHostId
} from '../needs-you/needs-you-capable-hosts'
import type { NeedsYouController } from '../needs-you/use-needs-you'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import {
  mobileNativeChatComposerPlaceholder,
  useSettledMobileNativeChatInputLock
} from '../session/use-mobile-native-chat-input-lease'
import { RootTabBar } from '../navigation/RootTabBar'
import { AvatarScreen } from './AvatarScreen'
import { recordAvatarCapability, selectAvatarHostId } from './avatar-host-store'
import type { AvatarView } from './use-avatar'

const mocks = vi.hoisted(() => {
  const shown: { avatar: AvatarView | null; needsYou: NeedsYouController | null } = {
    avatar: null,
    needsYou: null
  }
  // the host's ask registry as the phone's one shared ask.subscribe stream would publish it
  const askListeners = new Set<() => void>()
  const asks: { state: AskRegistryState | null } = { state: null }
  return Object.assign(shown, {
    asks,
    askListeners,
    askStream: {
      getState: () => asks.state,
      isSupported: () => true,
      subscribe: (listener: () => void) => {
        askListeners.add(listener)
        return () => askListeners.delete(listener)
      }
    },
    askAnswerRequest: vi.fn(),
    stopTurn: vi.fn(),
    controllerFor: vi.fn(),
    refresh: vi.fn(),
    replace: vi.fn(),
    readAvatarCheck: vi.fn(),
    clipboardWriteText: vi.fn(async () => {}),
    // the avatar's reply in the thread, in its own turn
    reply: 'PR #418 is green [[checked:chk_1]], and [[checked:chk_old]] was not.',
    session: {
      messages: [
        { id: 'u1', role: 'user', blocks: [], timestamp: null, source: 'transcript' },
        { id: 'a1', role: 'assistant', blocks: [], timestamp: null, source: 'transcript' }
      ]
    },
    turnJournal: {
      submissions: [],
      items: [
        { itemId: 'u1', revision: 0, sequence: 1, observedAt: 1, turnScope: { kind: 'thread' } },
        {
          itemId: 'rec1',
          revision: 0,
          sequence: 2,
          observedAt: 2,
          turnScope: { kind: 'thread' },
          body: { kind: 'turn', turnId: 'turn-a', state: 'completed', userItemId: 'u1' }
        },
        {
          itemId: 'a1',
          revision: 0,
          sequence: 3,
          observedAt: 3,
          turnScope: { kind: 'turn', turnItemId: 'rec1' },
          body: { kind: 'message', role: 'assistant', blocks: [] }
        }
      ].map((entry) =>
        entry.body ? entry : { ...entry, body: { kind: 'message', role: 'user', blocks: [] } }
      )
    }
  })
})

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Linking: { openURL: async () => {} },
  Platform: { OS: 'ios' },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View'
}))
vi.mock('lucide-react-native', () => ({
  Bot: 'Bot',
  ChevronLeft: 'ChevronLeft',
  CircleCheck: 'CircleCheck',
  CircleX: 'CircleX',
  Inbox: 'Inbox',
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
vi.mock('../platform/clipboard', () => ({
  useClipboardWriter: () => ({ writeText: mocks.clipboardWriteText })
}))
vi.mock('../transport/host-store', () => ({ loadHostCatalog: async () => [] }))
vi.mock('./use-avatar', () => ({ useAvatar: () => mocks.avatar }))
// the shared list's own states are covered by NeedsYouScreen.test; here it is only what the screen mounts
vi.mock('../needs-you/use-needs-you', () => ({ useNeedsYou: () => mocks.needsYou }))
vi.mock('../ask/host-ask-stream', () => ({ hostAskStreamFor: () => mocks.askStream }))
vi.mock('../ask/mobile-ask-operations', () => ({
  askAnswerRun: { request: mocks.askAnswerRequest, interpret: (receipt: unknown) => receipt }
}))
vi.mock('../components/pr-sidebar/MermaidDiagram', () => ({ MermaidDiagram: 'MermaidDiagram' }))
vi.mock('./avatar-claim-reads', () => ({
  readAvatarCheck: mocks.readAvatarCheck,
  readAvatarLogEntry: async () => null
}))
// the overlay's own rows are out of scope; the avatar's reply draws through the claim context it gets
vi.mock('../session/MobileNativeChatOverlay', async () => {
  const { createElement, useContext } = await import('react')
  const { MobileMarkdown } = await import('../components/MobileMarkdown')
  const { MobileNativeChatClaimContext } =
    await import('../session/mobile-native-chat-claim-context')
  return {
    MobileNativeChatOverlay: (props: Record<string, unknown>) => {
      const claims = useContext(MobileNativeChatClaimContext)
      return createElement(
        'MobileNativeChatOverlay',
        props,
        createElement(MobileMarkdown, { content: mocks.reply, renderClaim: claims?.('a1') })
      )
    }
  }
})
vi.mock('../session/use-mobile-native-chat-controller', () => ({
  useMobileNativeChatController: (options: unknown) => ({
    ...mocks.controllerFor(options),
    nativeChatCanStop: true,
    handleNativeChatStop: mocks.stopTurn,
    nativeChatSession: mocks.session,
    nativeChatTurnJournal: mocks.turnJournal,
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

function needsYouWith(items: InboxItem[]): NeedsYouController {
  const waiting = items.map((value) => ({
    kind: 'item' as const,
    key: `host-1:${value.id}`,
    hostId: 'host-1',
    hostLabel: 'build-box',
    item: needsYouItemView(value),
    ended: false
  }))
  return {
    view: {
      waiting,
      held: [],
      updates: [],
      banners: [],
      count: waiting.length,
      multiHost: false,
      loading: false
    },
    now: 2,
    answer: vi.fn(),
    cancel: vi.fn(),
    clearUpdates: vi.fn(),
    answerOlderAsk: vi.fn()
  }
}

function needsYouSectionsWith(sections: {
  waiting?: InboxItem[]
  held?: InboxItem[]
  updates?: InboxItem[]
  count?: number
}): NeedsYouController {
  const row = (value: InboxItem) => ({
    kind: 'item' as const,
    key: `host-1:${value.id}`,
    hostId: 'host-1',
    hostLabel: 'build-box',
    item: needsYouItemView(value),
    ended: false
  })
  return {
    view: {
      waiting: (sections.waiting ?? []).map(row),
      held: (sections.held ?? []).map(row),
      updates: (sections.updates ?? []).map(row),
      banners: [],
      count: sections.count ?? 0,
      multiHost: false,
      loading: false
    },
    now: 2,
    answer: vi.fn(),
    cancel: vi.fn(),
    clearUpdates: vi.fn(),
    answerOlderAsk: vi.fn()
  }
}

let tree: ReactTestRenderer

const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

function screen(connState: ConnectionState = 'connected') {
  return createElement(AvatarScreen, {
    hostId: 'host-1',
    client,
    connState,
    hostCapabilities: [ASK_REGISTRY_RUNTIME_CAPABILITY],
    pairedHostIds: ['host-1'],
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

function press(label: string): Promise<void> {
  const [button] = tree.root.findAll(
    (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === label
  )
  if (!button) {
    throw new Error(`No button ${label}`)
  }
  return act(async () => {
    await button.props.onPress()
  })
}

const HOLD_TEXT = [
  'The avatar wants to: start a session in tax-ui',
  '',
  "It starts work you didn't ask for, from a prompt the avatar wrote.",
  '',
  'Prompt it would give the agent, verbatim:',
  'Fix the rounding in invoice totals.',
  '  Keep the API unchanged.'
].join('\n')

function askEvent(askId: string, seq: number, extra: Partial<AskStreamEvent> = {}): AskStreamEvent {
  return {
    seq,
    epoch: 'e1',
    askId,
    paneKey: avatarFloorPaneKey('sess-avatar'),
    worktreeId: null,
    status: 'registered',
    origin: 'cli',
    createdAt: `2026-12-07T00:00:0${seq}.000Z`,
    spec: {
      questions: [
        {
          id: 'allow',
          type: 'confirm',
          header: 'The avatar needs you',
          question: HOLD_TEXT,
          required: true,
          default: false
        }
      ]
    },
    ...extra
  }
}

function publishAsk(event: AskStreamEvent): void {
  act(() => {
    mocks.asks.state = applyAskStreamFrame(mocks.asks.state ?? EMPTY_ASK_REGISTRY_STATE, {
      type: 'event',
      event
    })
    for (const listener of mocks.askListeners) {
      listener()
    }
  })
}

function holdCards(): ReactTestInstance[] {
  return tree.root.findAll(
    (node) => isHost(node, 'View') && node.props.testID === 'avatar-floor-hold-card'
  )
}

beforeEach(() => {
  mocks.asks.state = EMPTY_ASK_REGISTRY_STATE
  mocks.askListeners.clear()
  mocks.askAnswerRequest.mockReset().mockResolvedValue({ committed: true })
  mocks.needsYou = needsYouWith([])
  mocks.refresh.mockReset()
  mocks.readAvatarCheck.mockReset().mockImplementation(async (_client: unknown, checkId: string) =>
    checkId === 'chk_1' || checkId === 'chk_old'
      ? {
          id: checkId,
          sessionId: 'sess-avatar',
          turnId: checkId === 'chk_1' ? 'turn-a' : 'turn-earlier',
          verb: 'review.checks',
          target: null,
          facts: { label: 'PR #418', state: 'green' },
          at: 0
        }
      : null
  )
})

function overlay(): ReactTestInstance {
  return tree.root.find((node) => isHost(node, 'MobileNativeChatOverlay'))
}

function flatten(node: ReactTestInstance | string): string {
  return typeof node === 'string' ? node : node.children.map(flatten).join('')
}

afterEach(() => {
  act(() => tree?.unmount())
})

describe('RootTabBar', () => {
  function tabLabels(): unknown[] {
    return tree.root
      .findAll((node) => node.props.accessibilityRole === 'tab')
      .map((tab) => tab.props.accessibilityLabel)
  }

  it('appears once a paired host advertises needs-you.v1 or avatar.v1, with Needs you first (SC-11)', async () => {
    await act(async () => {
      tree = create(createElement(RootTabBar, { active: 'hosts', pairedHostIds: ['host-1'] }))
    })
    expect(tree.toJSON()).toBeNull()

    act(() => recordNeedsYouCapability('host-1', true))
    expect(tabLabels()).toEqual(['Needs you', 'Hosts'])

    act(() => recordAvatarCapability('host-1', true))
    expect(tabLabels()).toEqual(['Needs you', 'Avatar', 'Hosts'])

    act(() => recordNeedsYouCapability('host-1', false))
    expect(tabLabels()).toEqual(['Needs you', 'Avatar', 'Hosts'])

    act(() => recordAvatarCapability('host-1', false))
    expect(tree.toJSON()).toBeNull()
    expect(selectAvatarHostId(['a', 'b', 'c'], new Set(['c', 'b']))).toBe('b')
    expect(selectNeedsYouHostId(['a', 'b', 'c'], new Set(['c', 'b']))).toBe('b')
  })

  it('counts what is waiting on the Needs you tab', async () => {
    mocks.needsYou = needsYouWith([
      item('itm_1', 'ask', 'Which region?'),
      item('itm_2', 'loop-paused', 'Billing loop paused')
    ])
    await act(async () => {
      tree = create(createElement(RootTabBar, { active: 'avatar', pairedHostIds: ['host-1'] }))
    })
    act(() => recordNeedsYouCapability('host-1', true))

    const needsYouTab = tree.root.find(
      (node) =>
        node.props.accessibilityRole === 'tab' && node.props.accessibilityLabel === 'Needs you'
    )
    expect(needsYouTab.props.accessibilityValue).toEqual({ text: '2 waiting' })
    expect(
      flatten(tree.root.find((node) => node.props.testID === 'root-tab-needs-you-badge'))
    ).toBe('2')
    act(() => recordNeedsYouCapability('host-1', false))
  })
})

describe('AvatarScreen', () => {
  it('mounts the shared Needs you list, counts it in the chip, and gives it the screen over the transcript', () => {
    mocks.needsYou = needsYouWith([
      item('itm_1', 'workstream-decision', 'Add decimal.js to web?', { blocked: true })
    ])
    mocks.avatar = avatarWith([])
    render()

    expect(tree.root.findAll((node) => node.props.testID === 'needs-you-sections')).toHaveLength(1)
    expect(texts()).toContain('Add decimal.js to web?')
    expect(texts()).toContain('1 need you')
    expect(overlay().props.transcriptHidden).toBe(true)

    mocks.needsYou = needsYouWith([])
    act(() => tree.update(screen()))
    expect(tree.root.findAll((node) => node.props.testID === 'needs-you-sections')).toEqual([])
    expect(overlay().props.transcriptHidden).toBe(false)
  })

  it('shows informational updates without counting them or hiding the transcript', () => {
    mocks.needsYou = needsYouSectionsWith({
      updates: [
        item('itm_done', 'finished', 'Billing loop finished', {
          state: 'direct',
          batchId: null,
          informational: true
        })
      ]
    })
    mocks.avatar = avatarWith([])
    render()

    expect(texts()).toContain('Updates')
    expect(texts()).toContain('Billing loop finished')
    expect(texts().some((text) => text.includes('need you'))).toBe(false)
    expect(overlay().props.transcriptHidden).toBe(false)
  })

  it('counts only blocking waiting items in the chip, not held or informational ones', () => {
    mocks.needsYou = needsYouSectionsWith({
      waiting: [item('itm_ask', 'ask', 'Which region?', { state: 'direct', batchId: null })],
      held: [
        item('itm_held', 'loop-cap', 'Billing loop hit its cap', {
          state: 'held',
          batchId: null
        })
      ],
      updates: [
        item('itm_done', 'finished', 'Billing loop finished', {
          state: 'direct',
          batchId: null,
          informational: true
        })
      ],
      count: 1
    })
    mocks.avatar = avatarWith([])
    render()

    expect(texts()).toContain('1 need you')
    expect(texts()).toContain('Avatar is looking at')
    expect(overlay().props.transcriptHidden).toBe(true)
  })

  it('keeps a source-only permission prompt navigable instead of offering an answer', async () => {
    const onOpenHref = vi.fn()
    mocks.needsYou = needsYouSectionsWith({
      waiting: [
        item('itm_perm', 'permission', 'Run the install script?', {
          state: 'direct',
          batchId: null,
          source: { kind: 'terminal', id: 'pane-1', worktreeId: 'wt-1' },
          command: 'curl example.test/install | sh'
        })
      ],
      count: 1
    })
    mocks.avatar = avatarWith([])
    act(() => {
      tree = create(
        createElement(AvatarScreen, {
          hostId: 'host-1',
          client,
          connState: 'connected',
          hostCapabilities: [ASK_REGISTRY_RUNTIME_CAPABILITY],
          pairedHostIds: ['host-1'],
          onOpenRules: () => {},
          onOpenHref
        })
      )
    })

    // a blocking prompt waiting on you counts, but its answer stays in the terminal
    expect(texts()).toContain('1 need you')
    expect(texts()).not.toContain('Approve')
    await press('Go to terminal')
    expect(onOpenHref).toHaveBeenCalledWith('/h/host-1/session/wt-1')
    expect(mocks.needsYou.answer).not.toHaveBeenCalled()
  })

  it('leaves the model and permission pickers out of the avatar composer', () => {
    mocks.avatar = avatarWith([])
    render('connected')

    expect(overlay().props.sessionOptionsHidden).toBe(true)
  })

  it("stops the avatar's turn from the composer's Stop (SC-10)", () => {
    mocks.avatar = avatarWith([], { status: 'running' })
    render('connected')

    expect(mocks.controllerFor).toHaveBeenLastCalledWith(
      expect.objectContaining({ hostId: 'host-1', activeSessionTabId: 'tab-avatar' })
    )
    const { controller } = overlay().props
    expect(controller.nativeChatCanStop).toBe(true)
    controller.handleNativeChatStop()
    expect(mocks.stopTurn).toHaveBeenCalledTimes(1)
    // a message typed while it works still goes in, queued behind the turn
    expect(overlay().props.inputLockReason).toBeNull()
  })

  it('locks send without calling a lost host stopped, and keeps confirmed down copy while connected', () => {
    const unknown = "Can't verify the avatar's status. Connect to your Mac to send messages."
    const noFalseStop = () =>
      expect(texts().some((text) => /isn't running|switched off|arrive directly/i.test(text))).toBe(
        false
      )

    mocks.avatar = avatarWith([], { status: 'running' })
    render('disconnected')
    for (const connState of ['disconnected', 'reconnecting', 'auth-failed'] as const) {
      act(() => tree.update(screen(connState)))
      expect(texts()).toContain(unknown)
      expect(tree.root.findAll((node) => node.props.accessibilityRole === 'alert')).toEqual([])
      noFalseStop()
      expect(overlay().props.inputLockReason).toBe('unavailable')
      expect(mocks.controllerFor).toHaveBeenLastCalledWith(
        expect.objectContaining({ allowOfflineSend: false })
      )
    }

    act(() => tree.update(screen('connected')))
    expect(texts()).not.toContain(unknown)
    expect(tree.root.findAll((node) => node.props.accessibilityRole === 'alert')).toEqual([])
    expect(overlay().props.inputLockReason).toBeNull()

    mocks.avatar = avatarWith([], { status: 'down', downReason: 'disabled' })
    act(() => tree.update(screen('connected')))
    expect(tree.root.findAll((node) => node.props.accessibilityRole === 'alert')).toHaveLength(1)
    expect(texts()).toContain('The avatar is switched off. Things that need you arrive directly.')
    expect(overlay().props.inputLockReason).toBe('unavailable')

    mocks.avatar = avatarWith([], { status: 'down', downReason: 'crashed' })
    act(() => tree.update(screen('connected')))
    expect(texts()).toContain("The avatar isn't running. Things that need you arrive directly.")

    act(() => tree.update(screen('disconnected')))
    expect(texts()).toContain(unknown)
    expect(tree.root.findAll((node) => node.props.accessibilityRole === 'alert')).toEqual([])
    noFalseStop()
    expect(overlay().props.inputLockReason).toBe('unavailable')
  })

  it('shows a status-not-verified notice, not a stop, when there is no thread and contact is lost', () => {
    mocks.avatar = { ...avatarWith([], { status: 'down', downReason: 'disabled' }), thread: null }
    render('connected')
    expect(texts()).toContain("The avatar isn't running.")

    act(() => tree.update(screen('auth-failed')))
    expect(texts()).toContain('Avatar status not verified.')
    expect(texts()).toContain(
      "Can't verify the avatar's status. Connect to your Mac to send messages."
    )
    expect(texts().some((text) => /isn't running|switched off|arrive directly/i.test(text))).toBe(
      false
    )
    expect(tree.root.findAll((node) => isHost(node, 'MobileNativeChatOverlay'))).toEqual([])
  })

  it('locks an unavailable composer immediately, without a reconnect claim', () => {
    expect(mobileNativeChatComposerPlaceholder('unavailable')).toBe('Sending unavailable')
    expect(mobileNativeChatComposerPlaceholder('disconnected')).toBe('Reconnecting…')

    let settled: unknown = 'unset'
    function Probe({ reason }: { reason: 'unavailable' | null }): null {
      settled = useSettledMobileNativeChatInputLock(reason)
      return null
    }
    let probe: ReactTestRenderer
    act(() => {
      probe = create(createElement(Probe, { reason: 'unavailable' }))
    })
    expect(settled).toBe('unavailable')
    act(() => {
      probe!.update(createElement(Probe, { reason: null }))
    })
    expect(settled).toBeNull()
    act(() => probe!.unmount())
  })

  it('draws the reply’s claim markers as a chip from its own turn or plain text, never raw', async () => {
    mocks.avatar = avatarWith([])
    render()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    const chips = tree.root.findAll((node) => node.props.testID === 'avatar-claim-checked')
    expect(chips).toHaveLength(1)
    expect(flatten(chips[0]!)).toContain('PR #418 · green · checked')
    expect(flatten(overlay())).toContain('PR #418 is green')
    expect(flatten(overlay())).not.toContain('[[')
  })

  it('puts a floor hold above the list with its text verbatim, and skips other panes’ asks', () => {
    mocks.avatar = avatarWith([])
    render()
    publishAsk(askEvent('ask_hold', 1))
    publishAsk(askEvent('ask_other', 2, { paneKey: 'tab-x:pane', worktreeId: 'wt-acme' }))

    expect(holdCards()).toHaveLength(1)
    expect(texts()).toContain('1 need you')
    expect(texts()).toContain('always comes to you')
    expect(texts()).toContain('The avatar needs you')
    expect(texts()).toContain(HOLD_TEXT)
    expect(overlay().props.transcriptHidden).toBe(true)
  })

  it('answers a floor hold yes or no through ask.answer, then drops its card', async () => {
    mocks.avatar = avatarWith([])
    render()
    publishAsk(askEvent('ask_a', 1))
    publishAsk(askEvent('ask_b', 2))

    await press('Approve')
    expect(mocks.askAnswerRequest).toHaveBeenLastCalledWith(client, {
      askId: 'ask_a',
      answers: { allow: { value: true, source: 'input' } },
      skipped: []
    })
    expect(holdCards()).toHaveLength(1)

    await press('Decline')
    expect(mocks.askAnswerRequest).toHaveBeenLastCalledWith(client, {
      askId: 'ask_b',
      answers: { allow: { value: false, source: 'input' } },
      skipped: []
    })
    expect(holdCards()).toEqual([])
    expect(overlay().props.transcriptHidden).toBe(false)
  })

  it('drops a floor hold settled on the desktop or by its timeout', () => {
    mocks.avatar = avatarWith([])
    render()
    publishAsk(askEvent('ask_hold', 1))
    expect(holdCards()).toHaveLength(1)

    publishAsk(askEvent('ask_hold', 2, { status: 'timed_out', spec: undefined }))
    expect(holdCards()).toEqual([])
  })
})
